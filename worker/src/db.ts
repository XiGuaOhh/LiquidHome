import {
    ALLOWED_SNAPSHOT_KINDS,
    BACKUP_KINDS,
    SnapshotKind,
    Env,
} from './types';
import type { PostItem } from './content';
import { validAlbumLists } from './photos';
import {
    compactUtcStamp,
    formatLocalDateTime,
    getAppTz,
    limitStr,
    postMediaName,
    randomHex,
    sha256Hex,
} from './security';

const initializedDbs = new WeakSet<D1Database>();

export async function ensureSchema(db: D1Database): Promise<void> {
    if (initializedDbs.has(db)) return;
    await db.batch([
        db.prepare(`CREATE TABLE IF NOT EXISTS lh_store (
            kind TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )`),
        db.prepare(`CREATE TABLE IF NOT EXISTS lh_posts (
            id TEXT PRIMARY KEY,
            sort_order INTEGER NOT NULL,
            payload TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_lh_posts_order ON lh_posts (sort_order ASC, id ASC)`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_lh_posts_public ON lh_posts (
            json_extract(payload, '$.published'), coalesce(json_extract(payload, '$.pinned'), 0) DESC,
            coalesce(json_extract(payload, '$.created_at'), '') DESC, sort_order, id, json_extract(payload, '$.scheduled_at')
        ) WHERE json_valid(payload)`),
        // 旧库首次建表时标记尚未编入图片索引的文章，保存或恢复时在同一事务内替换标记。
        db.prepare(`CREATE TABLE IF NOT EXISTS lh_post_media AS SELECT id AS post_id, '' AS file FROM lh_posts
            WHERE instr(lower(payload), 'cover_') OR instr(lower(payload), 'pimg_')`),
        db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_lh_post_file ON lh_post_media (file, post_id)'),
        db.prepare('CREATE INDEX IF NOT EXISTS idx_lh_post_media_owner ON lh_post_media (post_id)'),
        db.prepare(`CREATE TABLE IF NOT EXISTS lh_history (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            created_at TEXT NOT NULL,
            created_unix REAL NOT NULL,
            label TEXT NOT NULL,
            checksum TEXT NOT NULL,
            payload TEXT NOT NULL,
            bytes INTEGER NOT NULL DEFAULT 0
        )`),
        db.prepare(`CREATE INDEX IF NOT EXISTS idx_lh_history_kind_unix ON lh_history (kind, created_unix)`),
        db.prepare('CREATE TABLE IF NOT EXISTS lh_history_purge (id TEXT PRIMARY KEY)'),
        db.prepare('CREATE TABLE IF NOT EXISTS lh_media_purge (key TEXT PRIMARY KEY, version TEXT NOT NULL, due INTEGER NOT NULL)'),
        db.prepare(`CREATE TABLE IF NOT EXISTS lh_backups (
            filename TEXT PRIMARY KEY,
            created_at TEXT NOT NULL,
            size INTEGER NOT NULL,
            payload TEXT NOT NULL
        )`),
        db.prepare('CREATE TABLE IF NOT EXISTS lh_backup_purge (filename TEXT PRIMARY KEY)'),
        db.prepare(`CREATE TABLE IF NOT EXISTS lh_rate_limits (
            action TEXT NOT NULL,
            key TEXT NOT NULL,
            count INTEGER NOT NULL,
            expires INTEGER NOT NULL,
            PRIMARY KEY (action, key)
        )`),
        db.prepare('CREATE INDEX IF NOT EXISTS idx_lh_rate_limits_expires ON lh_rate_limits (expires)'),
        db.prepare(`CREATE TABLE IF NOT EXISTS lh_nonces (
            scope TEXT NOT NULL,
            nonce TEXT NOT NULL,
            expires INTEGER NOT NULL,
            PRIMARY KEY (scope, nonce)
        )`),
        db.prepare('CREATE INDEX IF NOT EXISTS idx_lh_nonces_expires ON lh_nonces (expires)'),
    ]);
    initializedDbs.add(db);
}

const HISTORY_INLINE_MAX_BYTES = 256 * 1024;
const MAX_HISTORY_BYTES = 20 * 1024 * 1024;
const MAX_SINGLE_POST_BYTES = 1500 * 1024;
const SNAPSHOT_ID_RE = new RegExp(`^\\d{14}_(?:${ALLOWED_SNAPSHOT_KINDS.join('|')})_[a-f0-9]{12}$`);

function historyObjectKey(id: string): string {
    return `private/history/${id}.json`;
}

export async function purgeHistoryObjects(db: D1Database, media?: R2Bucket): Promise<void> {
    if (!media) return;
    try {
        const { results } = await db.prepare('SELECT id FROM lh_history_purge LIMIT 50').all<{ id: string }>();
        if (!results.length) return;
        await media.delete(results.map(({ id }) => historyObjectKey(id)));
        const placeholders = results.map(() => '?').join(', ');
        await db.prepare(`DELETE FROM lh_history_purge WHERE id IN (${placeholders})`)
            .bind(...results.map(({ id }) => id)).run();
    } catch {
        // 清理失败保留队列记录，等待后续快照操作重试
        console.error('[LiquidHome Worker] History object cleanup will be retried.');
    }
}

function encodePostPayload(post: PostItem): string {
    const encoded = JSON.stringify(post);
    if (new TextEncoder().encode(encoded).byteLength > MAX_SINGLE_POST_BYTES) {
        throw new Error('单篇文章内容过大，超过 1.5 MB 限制。');
    }
    return encoded;
}

async function migrateLegacyPostsIfNeeded(db: D1Database): Promise<PostItem[] | null> {
    const legacy = await db.prepare('SELECT payload FROM lh_store WHERE kind = ? AND NOT EXISTS (SELECT 1 FROM lh_posts)').bind('posts').first<{ payload: string }>();
    if (!legacy || typeof legacy.payload !== 'string') return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(legacy.payload);
    } catch {
        return null;
    }
    if (!Array.isArray(parsed)) return null;
    const list = deduplicatePosts(parsed);
    const now = new Date().toISOString();
    // 两个请求同时读到旧数据时，后提交者不得清空已经迁移、甚至已被编辑的新表。
    // 旧记录是事务内的迁移标记。只要标记已被前一请求删除，下面的 INSERT 全部不执行。
    const results = await db.batch([
        ...insertPostStatements(db, list, now, undefined, true),
        ...mediaStatements(db, list, 'migrate'),
        db.prepare("DELETE FROM lh_store WHERE kind = 'posts'"),
    ]);
    return results.at(-1)?.meta.changes ? list : readPosts(db);
}

export async function readPosts(db: D1Database): Promise<PostItem[]> {
    await ensureSchema(db);
    const res = await db.prepare(`SELECT p.payload, m.file AS pending FROM lh_posts p
        LEFT JOIN lh_post_media m ON m.post_id = p.id AND m.file = '' ORDER BY p.sort_order, p.id`)
        .all<{ payload: string; pending: string | null }>();
    const rows = res.results || [];
    if (rows.length > 0) {
        const out: PostItem[] = [];
        const pending: PostItem[] = [];
        for (const r of rows) {
            if (typeof r.payload !== 'string') continue;
            try {
                const parsed = JSON.parse(r.payload) as PostItem;
                if (parsed && typeof parsed === 'object') {
                    out.push(parsed);
                    if (r.pending === '') pending.push(parsed);
                }
            } catch {
                // 跳过单行损坏数据
            }
        }
        await indexLegacyMedia(db, pending);
        return out;
    }
    const migrated = await migrateLegacyPostsIfNeeded(db);
    return migrated ?? [];
}

export async function getPostById(db: D1Database, id: string): Promise<PostItem | null> {
    if (!id) return null;
    await ensureSchema(db);
    const row = await db.prepare('SELECT payload FROM lh_posts WHERE id = ?').bind(id).first<{ payload: string }>();
    if (row && typeof row.payload === 'string') {
        try {
            return JSON.parse(row.payload) as PostItem;
        } catch {
            return null;
        }
    }
    const legacy = await migrateLegacyPostsIfNeeded(db);
    return legacy?.find((p) => p.id === id) || null;
}

export async function getPostMediaCandidates(db: D1Database, file: string): Promise<PostItem[]> {
    await ensureSchema(db);
    await migrateLegacyPostsIfNeeded(db);
    const rows = await db.prepare(`SELECT p.payload, m.file FROM lh_post_media AS m JOIN lh_posts AS p ON p.id = m.post_id
        WHERE m.file IN (?, '') AND (m.file <> '' OR instr(p.payload, ?) > 0) AND json_valid(p.payload)`)
        .bind(file, file).all<{ payload: string; file: string }>();
    const candidates = rows.results.map(row => JSON.parse(row.payload) as PostItem);
    await indexLegacyMedia(db, candidates.filter((_, i) => rows.results[i].file === ''));
    return candidates;
}

// 先通过覆盖索引筛选可见 ID。定时发布与详情共用应用时区，不能让数据库按 UTC 猜测。
export async function readPostPage(db: D1Database, offset: number, limit: number, isVisible: (post: PostItem) => boolean) {
    await ensureSchema(db);
    await migrateLegacyPostsIfNeeded(db);
    const ids: string[] = [];
    let skipped = 0;
    let fetched = 0;
    // 首次仅取本页所需条数。若排除定时文章，最多再补读两次元数据，限制查询次数。
    for (const take of [offset + limit, Math.max(32, limit), -1]) {
        const rows = await db.prepare(`SELECT id, json_extract(payload, '$.scheduled_at') AS scheduled_at FROM lh_posts
            WHERE json_valid(payload) AND json_extract(payload, '$.published') = 1
            ORDER BY coalesce(json_extract(payload, '$.pinned'), 0) DESC,
                coalesce(json_extract(payload, '$.created_at'), '') DESC, sort_order, id LIMIT ? OFFSET ?`)
            .bind(take, fetched).all<{ id: string; scheduled_at?: string }>();
        for (const row of rows.results) {
            if (!isVisible({ ...row, published: true, title: '' })) continue;
            if (skipped++ < offset) continue;
            ids.push(row.id);
            if (ids.length >= limit) break;
        }
        if (ids.length >= limit || rows.results.length < take) break;
        fetched += rows.results.length;
    }
    if (!ids.length) return [];
    const rows = await db.prepare(`SELECT p.payload FROM json_each(?) AS page JOIN lh_posts AS p ON p.id = page.value
        ORDER BY page.key`).bind(JSON.stringify(ids)).all<{ payload: string }>();
    // 并发修改时再次验证真正返回的记录，避免公开刚转为草稿的内容。
    return rows.results.map(row => JSON.parse(row.payload) as PostItem).filter(isVisible);
}

function deduplicatePosts(posts: unknown): PostItem[] {
    const arr = Array.isArray(posts)
        ? posts.filter((p): p is PostItem => Boolean(p && typeof p === 'object' && typeof (p as PostItem).id === 'string' && (p as PostItem).id))
        : [];
    const seen = new Set<string>();
    const unique: PostItem[] = [];
    for (const p of arr) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        unique.push(p);
    }
    return unique;
}

// 所有分块属于同一次 D1 batch 事务。按 UTF-8 字节限制每个绑定参数，
// 不按每 50 篇提交，因此失败可以原样重试，且不会留下跨请求的暂存数据。
function jsonChunks<T>(items: T[], encode: (item: T) => string): { start: number; json: string }[] {
    const chunks: { start: number; json: string }[] = [];
    const encoder = new TextEncoder();
    let start = 0;
    let rows: string[] = [];
    let bytes = 2;
    items.forEach((item, index) => {
        const row = encode(item);
        const size = encoder.encode(row).byteLength + 1;
        if (rows.length && bytes + size > 1700 * 1024) {
            chunks.push({ start, json: '[' + rows.join(',') + ']' });
            start = index;
            rows = [];
            bytes = 2;
        }
        rows.push(row);
        bytes += size;
    });
    if (rows.length) chunks.push({ start, json: '[' + rows.join(',') + ']' });
    return chunks;
}

const LEGACY_POSTS_PRESENT = "EXISTS (SELECT 1 FROM lh_store WHERE kind = 'posts')";

function mediaStatements(db: D1Database, posts: PostItem[], mode: 'write' | 'migrate' | 'index' = 'write'): D1PreparedStatement[] {
    // 此索引只生成候选集。公开请求仍需验证发布时间和净化后的实际 img/封面引用。
    const refs: [string, string][] = [];
    for (const post of posts) {
        const files = new Set(String(post.content || '').match(/(?:cover|pimg)_[a-f0-9]+\.(?:jpe?g|png|gif|webp)/gi) || []);
        const cover = postMediaName(String(post.cover || ''));
        if (cover) files.add(cover);
        for (const file of files) refs.push([post.id, file]);
    }
    const condition = mode === 'migrate' ? LEGACY_POSTS_PRESENT : mode === 'index'
        ? "EXISTS (SELECT 1 FROM lh_post_media WHERE post_id = json_extract(value, '$[0]') AND file = '')"
        : 'true';
    return jsonChunks(refs, pair => JSON.stringify(pair)).map(({ json }) =>
        db.prepare(`INSERT INTO lh_post_media (post_id, file)
            SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?) WHERE ${condition}`).bind(json)
    );
}

async function indexLegacyMedia(db: D1Database, pending: PostItem[]): Promise<void> {
    if (!pending.length) return;
    // 若并发保存已移除待索引标记，旧内容不得覆盖新的图片关系。
    try {
        await db.batch([
            ...mediaStatements(db, pending, 'index'),
            ...jsonChunks(pending, p => JSON.stringify(p.id)).map(({ json }) =>
                db.prepare("DELETE FROM lh_post_media WHERE file = '' AND post_id IN (SELECT value FROM json_each(?))").bind(json)
            ),
        ]);
    } catch {
        // 老库回填不是正常读取的前置条件，事务失败保留标记供下一次访问重试。
        console.error('[LiquidHome Worker] Legacy media indexing will be retried.');
    }
}

function removePostMediaStatements(db: D1Database, posts: PostItem[]): D1PreparedStatement[] {
    return jsonChunks(posts, p => JSON.stringify(p.id)).map(({ json }) =>
        db.prepare('DELETE FROM lh_post_media WHERE post_id IN (SELECT value FROM json_each(?))').bind(json)
    );
}

function insertPostStatements(db: D1Database, posts: PostItem[], now: string, firstOrder?: number, migrating = false): D1PreparedStatement[] {
    // json_each.key 是分块内的原始下标。增量恢复保留已有记录的顺序，新文章按快照顺序放到最前。
    const upsert = firstOrder !== undefined ? 'ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at' : '';
    return jsonChunks(posts, encodePostPayload).map(({ start, json }) =>
        db.prepare(`INSERT INTO lh_posts (id, sort_order, payload, updated_at)
            SELECT json_extract(value, '$.id'), ? + key, value, ? FROM json_each(?)
            WHERE ${migrating ? LEGACY_POSTS_PRESENT : 'true'} ${upsert}`)
            .bind((firstOrder ?? 0) + start, now, json)
    );
}

function replacePostStatements(db: D1Database, posts: unknown, now: string): D1PreparedStatement[] {
    const unique = deduplicatePosts(posts);
    return [
        db.prepare('DELETE FROM lh_posts'),
        db.prepare('DELETE FROM lh_store WHERE kind = ?').bind('posts'),
        db.prepare('DELETE FROM lh_post_media'),
        ...insertPostStatements(db, unique, now),
        ...mediaStatements(db, unique),
    ];
}

export async function readKind<T>(db: D1Database, kind: string, fallback: T): Promise<T> {
    await ensureSchema(db);
    if (kind === 'posts') {
        return (await readPosts(db)) as unknown as T;
    }
    const row = await db.prepare('SELECT payload FROM lh_store WHERE kind = ?').bind(kind).first<{ payload: string }>();
    if (!row) return fallback;
    try {
        const value = JSON.parse(row.payload);
        if (kind === 'photos' && !validAlbumLists(value)) throw new Error('照片墙数据格式无效。');
        return value as T;
    } catch {
        if (kind === 'photos') throw new Error('照片墙数据格式无效。');
        return fallback;
    }
}

function storeUpsert(db: D1Database, kind: string, value: unknown, now: string): D1PreparedStatement {
    return db
        .prepare('INSERT INTO lh_store (kind, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(kind) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at')
        .bind(kind, JSON.stringify(value), now);
}

export async function writeKind(db: D1Database, kind: string, value: unknown): Promise<void> {
    await ensureSchema(db);
    const now = new Date().toISOString();
    if (kind === 'posts') {
        await db.batch(replacePostStatements(db, value, now));
        return;
    }
    await storeUpsert(db, kind, value, now).run();
}

function storeStatements(db: D1Database, entries: ReadonlyArray<readonly [string, unknown]>, now: string): D1PreparedStatement[] {
    return entries.flatMap(([kind, value]) => kind === 'posts'
        ? replacePostStatements(db, value, now)
        : [storeUpsert(db, kind, value, now)]);
}

export async function writeKindsAtomic(db: D1Database, entries: ReadonlyArray<readonly [string, unknown]>): Promise<void> {
    await ensureSchema(db);
    if (!entries.length) return;
    await db.batch(storeStatements(db, entries, new Date().toISOString()));
}

export async function initializeStore(env: Env, entries: ReadonlyArray<readonly [string, unknown]>): Promise<boolean> {
    await ensureSchema(env.DB);
    const now = new Date().toISOString();
    const marker = JSON.stringify({ installed_at: now, runtime: 'cloudflare' });
    try {
        // 主键唯一约束保证只有一个并发安装器提交；D1 冲突或任意失败时整批自动回滚。
        await env.DB.batch([
            env.DB.prepare('INSERT INTO lh_store (kind, payload, updated_at) VALUES (?, ?, ?)').bind('_installed', marker, now),
            ...storeStatements(env.DB, entries, now),
        ]);
        return true;
    } catch (error) {
        if (await isInstalled(env)) return false;
        throw error;
    }
}

export interface PostsDeltaSnapshot {
    __lh_snapshot_mode: 'posts_delta';
    action: string;
    posts: PostItem[];
}

export function isPostsDeltaSnapshot(data: unknown): data is PostsDeltaSnapshot {
    return Boolean(
        data &&
        typeof data === 'object' &&
        !Array.isArray(data) &&
        (data as PostsDeltaSnapshot).__lh_snapshot_mode === 'posts_delta' &&
        Array.isArray((data as PostsDeltaSnapshot).posts)
    );
}

async function insertPostsSnapshotSafe(
    env: Env,
    prevPosts: PostItem[],
    affectedPosts: PostItem[],
    action: string,
    label: string,
    throwOnError = false
): Promise<void> {
    const enc = new TextEncoder();
    const fullBytes = enc.encode(JSON.stringify(prevPosts)).byteLength;
    if (fullBytes <= MAX_HISTORY_BYTES) {
        await insertSnapshot(env, 'posts', prevPosts, label, action === 'restore_backup');
        return;
    }
    if (!affectedPosts.length) {
        return;
    }
    const maxChunkBytes = MAX_HISTORY_BYTES - 2 * 1024 * 1024;
    const chunks: PostItem[][] = [];
    let currentChunk: PostItem[] = [];
    let approxBytes = 128;

    for (const p of affectedPosts) {
        const size = enc.encode(JSON.stringify(p)).byteLength + 4;
        if (size > maxChunkBytes) {
            continue;
        }
        if (currentChunk.length > 0 && approxBytes + size > maxChunkBytes) {
            chunks.push(currentChunk);
            currentChunk = [];
            approxBytes = 128;
        }
        currentChunk.push(p);
        approxBytes += size;
    }
    if (currentChunk.length > 0) {
        chunks.push(currentChunk);
    }
    if (!chunks.length) {
        return;
    }
    for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const delta: PostsDeltaSnapshot = {
            __lh_snapshot_mode: 'posts_delta',
            action,
            posts: chunk,
        };
        const chunkLabel = chunks.length > 1
            ? `${label}（增量分块 ${i + 1}/${chunks.length}）`
            : `${label}（增量）`;
        try {
            await insertSnapshot(env, 'posts', delta, chunkLabel, action === 'restore_backup');
        } catch (error) {
            if (throwOnError) {
                throw error;
            }
            // 总量超限时优先保障管理员日常编辑/删除可用，不因快照失败造成死锁
        }
    }
}

export async function snapshotKindBeforeRestore(
    env: Env,
    kind: string,
    current: unknown,
    label = '恢复内容 JSON 备份前'
): Promise<void> {
    if (kind === 'posts' && Array.isArray(current)) {
        await insertPostsSnapshotSafe(env, current as PostItem[], current as PostItem[], 'restore_backup', label, true);
        return;
    }
    await insertSnapshot(env, kind, current, label, true);
}

export async function upsertPost(env: Env, post: PostItem, snapshotLabel = '保存文章前'): Promise<PostItem> {
    await ensureSchema(env.DB);
    const encoded = encodePostPayload(post);
    const prevPosts = await readPosts(env.DB);
    const existing = prevPosts.find((p) => p && p.id === post.id);
    if (existing || prevPosts.length > 0) {
        const changed = existing ? [existing] : [];
        await insertPostsSnapshotSafe(env, prevPosts, changed, 'upsert', snapshotLabel);
    }
    const now = new Date().toISOString();
    await env.DB.batch([
        env.DB.prepare(`INSERT INTO lh_posts (id, sort_order, payload, updated_at)
            VALUES (?, (SELECT coalesce(min(sort_order) - 1, 0) FROM lh_posts), ?, ?)
            ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`)
            .bind(post.id, encoded, now),
        ...removePostMediaStatements(env.DB, [post]),
        ...mediaStatements(env.DB, [post]),
    ]);
    return post;
}

export async function deletePostById(env: Env, id: string, snapshotLabel = '删除文章前'): Promise<boolean> {
    await ensureSchema(env.DB);
    const prevPosts = await readPosts(env.DB);
    const target = prevPosts.find((p) => p && p.id === id);
    if (!target) return false;
    await insertPostsSnapshotSafe(env, prevPosts, [target], 'delete', snapshotLabel);
    await env.DB.batch([
        env.DB.prepare('DELETE FROM lh_posts WHERE id = ?').bind(id),
        ...removePostMediaStatements(env.DB, [target]),
    ]);
    return true;
}

export async function togglePostPin(env: Env, id: string): Promise<boolean> {
    await ensureSchema(env.DB);
    const existing = await getPostById(env.DB, id);
    if (!existing) return false;
    const updated: PostItem = { ...existing, pinned: !existing.pinned };
    const encoded = encodePostPayload(updated);
    await env.DB.prepare('UPDATE lh_posts SET payload = ?, updated_at = ? WHERE id = ?')
        .bind(encoded, new Date().toISOString(), id).run();
    return true;
}

export async function batchUpdatePostsStatus(
    env: Env,
    ids: Set<string>,
    published: boolean,
    snapshotLabel = '批量更新文章状态前'
): Promise<void> {
    if (!ids.size) return;
    await ensureSchema(env.DB);
    const prevPosts = await readPosts(env.DB);
    const targets = prevPosts.filter((p) => p && ids.has(p.id));
    if (!targets.length) return;
    await insertPostsSnapshotSafe(env, prevPosts, targets, 'batch_status', snapshotLabel);
    const now = new Date().toISOString();
    for (const post of targets) encodePostPayload({ ...post, published });
    await env.DB.batch(jsonChunks(targets, (p) => JSON.stringify(p.id)).map(({ json }) =>
        env.DB.prepare(`UPDATE lh_posts SET payload = json_set(payload, '$.published', json(?)), updated_at = ?
            WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(published), now, json)
    ));
}

export async function batchDeletePosts(env: Env, ids: Set<string>, snapshotLabel = '批量删除文章前'): Promise<void> {
    if (!ids.size) return;
    await ensureSchema(env.DB);
    const prevPosts = await readPosts(env.DB);
    const targets = prevPosts.filter((p) => p && ids.has(p.id));
    if (!targets.length) return;
    await insertPostsSnapshotSafe(env, prevPosts, targets, 'batch_delete', snapshotLabel);
    const deletes = jsonChunks(targets, (p) => JSON.stringify(p.id)).map(({ json }) =>
        env.DB.prepare('DELETE FROM lh_posts WHERE id IN (SELECT value FROM json_each(?))').bind(json)
    );
    await env.DB.batch([...deletes, ...removePostMediaStatements(env.DB, targets)]);
}

export async function replaceAllPosts(env: Env, posts: PostItem[], snapshotLabel = '恢复历史版本前'): Promise<void> {
    await ensureSchema(env.DB);
    const prevPosts = await readPosts(env.DB);
    if (prevPosts.length > 0 && JSON.stringify(prevPosts) !== JSON.stringify(posts)) {
        const nextById = new Map(posts.map((p) => [p.id, JSON.stringify(p)]));
        const changed = prevPosts.filter((p) => nextById.get(p.id) !== JSON.stringify(p));
        await insertPostsSnapshotSafe(env, prevPosts, changed, 'replace_all', snapshotLabel);
    }
    await writeKind(env.DB, 'posts', posts);
}

export async function mergeRestoredPosts(env: Env, deltaPosts: PostItem[], snapshotLabel = '恢复增量快照前'): Promise<void> {
    await ensureSchema(env.DB);
    const unique = deduplicatePosts(deltaPosts);
    if (!unique.length) return;
    const prevPosts = await readPosts(env.DB);
    const prevMap = new Map(prevPosts.map((p) => [p.id, p]));
    const affectedPrev = unique.map((p) => prevMap.get(p.id)).filter((p): p is PostItem => Boolean(p));
    if (affectedPrev.length > 0 || prevPosts.length > 0) {
        await insertPostsSnapshotSafe(env, prevPosts, affectedPrev, 'merge_restore', snapshotLabel);
    }
    const now = new Date().toISOString();
    const minRow = await env.DB.prepare('SELECT MIN(sort_order) AS min_order FROM lh_posts').first<{ min_order: number | null }>();
    const firstOrder = (minRow?.min_order ?? 0) - unique.length;
    await env.DB.batch([
        ...insertPostStatements(env.DB, unique, now, firstOrder),
        ...removePostMediaStatements(env.DB, unique),
        ...mediaStatements(env.DB, unique),
    ]);
}

interface PreparedSnapshot {
    id: string;
    insert: D1PreparedStatement;
    purgeMark: D1PreparedStatement;
    prune: D1PreparedStatement;
    r2Key: string | null;
}

async function prepareSnapshot(
    db: D1Database,
    kind: string,
    payload: unknown,
    label: string,
    expectedPayload?: string,
    media?: R2Bucket
): Promise<PreparedSnapshot> {
    const id = `${compactUtcStamp()}_${kind}_${randomHex(6)}`;
    const createdAt = new Date().toISOString();
    const createdUnix = Date.now() / 1000;
    const encoded = JSON.stringify(payload);
    const encodedBytes = new TextEncoder().encode(encoded);
    if (encodedBytes.byteLength > MAX_HISTORY_BYTES) {
        throw new Error('历史快照体积超过 20 MiB 上限。');
    }
    const checksum = await sha256Hex(encoded);
    const cleanLabel = limitStr(label || '内容修改前', 80);

    let r2Key: string | null = null;
    let storedPayload = encoded;
    if (media && (kind === 'posts' || encodedBytes.byteLength > HISTORY_INLINE_MAX_BYTES)) {
        r2Key = historyObjectKey(id);
        const putRes = await media.put(r2Key, encodedBytes, {
            onlyIf: { etagDoesNotMatch: '*' },
            httpMetadata: { contentType: 'application/json; charset=utf-8' },
        });
        if (!putRes) {
            throw new Error('历史快照对象名冲突，请重试。');
        }
        storedPayload = '';
    }

    const fields = [id, kind, createdAt, createdUnix, cleanLabel, checksum, storedPayload, encodedBytes.byteLength];
    const insert = expectedPayload === undefined
        ? db.prepare(`INSERT INTO lh_history (id, kind, created_at, created_unix, label, checksum, payload, bytes)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(...fields)
        : db.prepare(`INSERT INTO lh_history (id, kind, created_at, created_unix, label, checksum, payload, bytes)
            SELECT ?, ?, ?, ?, ?, ?, ?, ? FROM lh_store WHERE kind = ? AND payload = ?`).bind(...fields, kind, expectedPayload);
    const overflow = 'SELECT id FROM lh_history WHERE kind = ? ORDER BY created_unix DESC, id DESC LIMIT -1 OFFSET 40';
    const purgeMark = db.prepare(`INSERT OR IGNORE INTO lh_history_purge (id)
        SELECT id FROM lh_history WHERE payload = '' AND id IN (${overflow})
        AND EXISTS (SELECT 1 FROM lh_history WHERE id = ?)`).bind(kind, id);
    const prune = db.prepare(`DELETE FROM lh_history WHERE id IN (${overflow})
        AND EXISTS (SELECT 1 FROM lh_history WHERE id = ?)`).bind(kind, id);
    return { id, insert, purgeMark, prune, r2Key };
}

export async function insertSnapshot(env: Env, kind: string, payload: unknown, label: string, deferPurge = false): Promise<string> {
    if (!(ALLOWED_SNAPSHOT_KINDS as readonly string[]).includes(kind)) {
        throw new Error('不支持为该栏目创建历史快照。');
    }
    await ensureSchema(env.DB);
    const { id, insert, purgeMark, prune, r2Key } = await prepareSnapshot(env.DB, kind, payload, label, undefined, env.MEDIA);
    try {
        await env.DB.batch([insert, purgeMark, prune]);
    } catch (error) {
        if (r2Key) {
            const saved = await env.DB.prepare('SELECT id FROM lh_history WHERE id = ?').bind(id).first().catch(() => undefined);
            if (saved === null) await env.MEDIA.delete(r2Key).catch(() => undefined);
        }
        throw error;
    }
    if (!deferPurge) await purgeHistoryObjects(env.DB, env.MEDIA);
    return id;
}

export async function updateKind<T>(
    db: D1Database,
    kind: string,
    fallback: T,
    mutator: (prev: T) => T | Promise<T>,
    snapshot = false,
    snapshotLabel = '内容修改前',
    media?: R2Bucket
): Promise<T> {
    await ensureSchema(db);
    const canSnapshot = snapshot && (ALLOWED_SNAPSHOT_KINDS as readonly string[]).includes(kind);
    for (let attempt = 0; attempt < 5; attempt++) {
        const row = await db.prepare('SELECT payload FROM lh_store WHERE kind = ?').bind(kind).first<{ payload: string }>();
        let prev = fallback;
        if (row) {
            try {
                prev = JSON.parse(row.payload) as T;
                if (kind === 'photos' && !validAlbumLists(prev)) throw new Error('照片墙数据格式无效。');
            } catch {
                if (kind === 'photos') throw new Error('照片墙数据格式无效。');
                prev = fallback;
            }
        }
        // 并发写入冲突时会使用最新提交值重跑 mutator。
        const next = await mutator(structuredClone(prev));
        const nextJson = JSON.stringify(next);
        const now = new Date().toISOString();
        if (row && nextJson === JSON.stringify(prev)) return next;

        let result: D1Result;
        if (!row) {
            result = await db.prepare('INSERT INTO lh_store (kind, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(kind) DO NOTHING')
                .bind(kind, nextJson, now).run();
        } else {
            const write = db.prepare('UPDATE lh_store SET payload = ?, updated_at = ? WHERE kind = ? AND payload = ?')
                .bind(nextJson, now, kind, row.payload);
            if (canSnapshot) {
                const prepared = await prepareSnapshot(db, kind, prev, snapshotLabel, row.payload, media);
                try {
                    [, result] = await db.batch([prepared.insert, write, prepared.purgeMark, prepared.prune]);
                } catch (error) {
                    if (prepared.r2Key && media) {
                        const saved = await db.prepare('SELECT id FROM lh_history WHERE id = ?').bind(prepared.id).first().catch(() => undefined);
                        if (saved === null) await media.delete(prepared.r2Key).catch(() => undefined);
                    }
                    throw error;
                }
                if ((result.meta.changes ?? 0) === 0 && prepared.r2Key && media) {
                    await media.delete(prepared.r2Key).catch(() => undefined);
                }
            } else {
                result = await write.run();
            }
        }
        if ((result.meta.changes ?? 0) > 0) {
            if (canSnapshot) await purgeHistoryObjects(db, media);
            return next;
        }
    }
    throw new Error('数据正在更新，请稍后重试。');
}

export async function getAppSecret(env: Env): Promise<string> {
    const fromEnv = (env.APP_SECRET || '').trim();
    if (fromEnv.length >= 32) return fromEnv;
    const stored = await updateKind(env.DB, '_secret', { secret: '', created_at: '' }, (prev) => {
        if (typeof prev?.secret === 'string' && prev.secret.length >= 32) return prev;
        return { secret: randomHex(32), created_at: new Date().toISOString() };
    });
    return stored.secret;
}

export async function isInstalled(env: Env): Promise<boolean> {
    const marker = await readKind<{ installed_at?: string } | null>(env.DB, '_installed', null);
    if (marker && marker.installed_at) return true;
    const adm = await readKind<{ password_hash?: string } | null>(env.DB, 'admin', null);
    return Boolean(adm && adm.password_hash);
}

export async function checkRateLimit(
    db: D1Database,
    action: string,
    key: string,
    limit: number,
    windowSec: number
): Promise<boolean> {
    return reserveRateLimits(db, [{ action, key, limit }], windowSec);
}

type RateLimitKey = { action: string; key: string };

export async function reserveRateLimits(db: D1Database, keys: Array<RateLimitKey & { limit: number }>, windowSec: number): Promise<boolean> {
    await ensureSchema(db);
    if (!keys.length) return true;
    const now = Math.floor(Date.now() / 1000);
    const values = keys.map(() => '(?, ?, ?)').join(', ');
    const result = await db.prepare(`WITH requested(action, key, cap) AS (VALUES ${values})
        INSERT INTO lh_rate_limits (action, key, count, expires)
        SELECT action, key, 1, ? FROM requested
        WHERE NOT EXISTS (
            SELECT 1 FROM lh_rate_limits current
            JOIN requested r ON current.action = r.action AND current.key = r.key
            WHERE current.expires > ? AND current.count >= r.cap
        ) ON CONFLICT(action, key) DO UPDATE SET
            count = CASE WHEN lh_rate_limits.expires <= ? THEN 1 ELSE lh_rate_limits.count + 1 END,
            expires = CASE WHEN lh_rate_limits.expires <= ? THEN excluded.expires ELSE lh_rate_limits.expires END`)
        .bind(...keys.flatMap(({ action, key, limit }) => [action, key, limit]), now + windowSec, now, now, now).run();
    if (Math.random() < 1 / 16) {
        await db.prepare(`DELETE FROM lh_rate_limits WHERE rowid IN (
            SELECT rowid FROM lh_rate_limits WHERE expires <= ? ORDER BY expires LIMIT 128
        )`).bind(now).run().catch(() => undefined);
    }
    return (result.meta.changes ?? 0) === keys.length;
}

export async function clearRateLimits(db: D1Database, keys: RateLimitKey[]): Promise<void> {
    await ensureSchema(db);
    if (!keys.length) return;
    await db.batch(
        keys.map(({ action, key }) =>
            db.prepare('DELETE FROM lh_rate_limits WHERE action = ? AND key = ?').bind(action, key)
        )
    );
}

export async function claimReplayNonce(db: D1Database, scope: string, nonce: string, expiresAt: number): Promise<boolean> {
    await ensureSchema(db);
    const now = Math.floor(Date.now() / 1000);
    if (expiresAt <= now) return false;
    const result = await db.prepare(`INSERT INTO lh_nonces (scope, nonce, expires) VALUES (?, ?, ?)
        ON CONFLICT(scope, nonce) DO UPDATE SET expires = excluded.expires WHERE lh_nonces.expires <= ?`)
        .bind(scope, nonce, expiresAt, now).run();
    if (Math.random() < 1 / 16) {
        await db.prepare(`DELETE FROM lh_nonces WHERE rowid IN (
            SELECT rowid FROM lh_nonces WHERE expires <= ? ORDER BY expires LIMIT 128
        )`).bind(now).run().catch(() => undefined);
    }
    return (result.meta.changes ?? 0) > 0;
}

export async function hasActiveNonce(db: D1Database, scope: string, nonce: string): Promise<boolean> {
    await ensureSchema(db);
    const row = await db.prepare('SELECT 1 FROM lh_nonces WHERE scope = ? AND nonce = ? AND expires > ?')
        .bind(scope, nonce, Math.floor(Date.now() / 1000)).first();
    return row !== null;
}

export interface OpLogItem {
    id: string;
    time: string;
    ip: string;
    user: string;
    action: string;
    detail: string;
    result: string;
}

export async function logOperation(
    env: Env,
    ip: string,
    user: string,
    action: string,
    detail: string,
    result: 'ok' | 'failed' = 'ok'
): Promise<void> {
    const tz = getAppTz(env);
    await updateKind<OpLogItem[]>(
        env.DB,
        'operation_logs',
        [],
        (logs) => {
            const list = Array.isArray(logs) ? logs : [];
            list.unshift({
                id: randomHex(8),
                time: formatLocalDateTime(Date.now(), tz),
                ip: limitStr(ip, 64),
                user: limitStr(user || 'system', 40),
                action: limitStr(action, 40),
                detail: limitStr(detail, 200),
                result,
            });
            return list.slice(0, 500);
        },
        false
    );
}

export async function listHistory(db: D1Database): Promise<Array<{
    id: string;
    kind: string;
    created_at: string;
    label: string;
    checksum: string;
    bytes: number;
    created_unix: number;
}>> {
    await ensureSchema(db);
    const res = await db
        .prepare('SELECT id, kind, created_at, created_unix, label, checksum, bytes FROM lh_history ORDER BY created_unix DESC LIMIT 100')
        .all<{
            id: string;
            kind: string;
            created_at: string;
            created_unix: number;
            label: string;
            checksum: string;
            bytes: number;
        }>();
    return res.results || [];
}

export async function getHistoryEntry(env: Env, id: string): Promise<{
    id: string;
    kind: SnapshotKind;
    created_at: string;
    created_unix: number;
    label: string;
    checksum: string;
    bytes: number;
    data: unknown;
} | null> {
    if (!SNAPSHOT_ID_RE.test(id)) {
        return null;
    }
    await ensureSchema(env.DB);
    const row = await env.DB
        .prepare('SELECT id, kind, created_at, created_unix, label, checksum, payload, bytes FROM lh_history WHERE id = ?')
        .bind(id)
        .first<{
            id: string;
            kind: SnapshotKind;
            created_at: string;
            created_unix: number;
            label: string;
            checksum: string;
            payload: string;
            bytes: number;
        }>();
    if (!row) return null;
    let rawPayload = row.payload;
    if (!rawPayload) {
        const object = await env.MEDIA.get(historyObjectKey(row.id));
        if (!object || object.size > MAX_HISTORY_BYTES) return null;
        rawPayload = await object.text();
    }
    let data: unknown;
    try {
        data = JSON.parse(rawPayload);
    } catch {
        return null;
    }
    return {
        id: row.id,
        kind: row.kind,
        created_at: row.created_at,
        created_unix: row.created_unix,
        label: row.label,
        checksum: row.checksum,
        bytes: row.bytes,
        data,
    };
}

export async function createCheckpoint(env: Env, label = '手动保存检查点') {
    const kinds: SnapshotKind[] = ['posts', 'photos', 'content', 'carousel', 'favorability'];
    const created: string[] = [];
    const unchanged: SnapshotKind[] = [];
    const skipped: SnapshotKind[] = [];
    for (const k of kinds) {
        if (!ALLOWED_SNAPSHOT_KINDS.includes(k)) continue;
        const current = await readKind<unknown>(env.DB, k, k === 'content' || k === 'carousel' ? {} : []);
        const encoded = JSON.stringify(current);
        if (new TextEncoder().encode(encoded).byteLength > MAX_HISTORY_BYTES) {
            skipped.push(k);
            continue;
        }
        const checksum = await sha256Hex(encoded);
        const latest = await env.DB
            .prepare('SELECT checksum FROM lh_history WHERE kind = ? ORDER BY created_unix DESC LIMIT 1')
            .bind(k)
            .first<{ checksum: string }>();
        if (latest && latest.checksum === checksum) {
            unchanged.push(k);
            continue;
        }
        const id = await insertSnapshot(env, k, current, label);
        created.push(id);
    }
    return { created, unchanged, skipped };
}

const MAX_BACKUP_BYTES = 20 * 1024 * 1024;
const BACKUP_FILENAME = /^backup_\d{8}_\d{6}_[a-f0-9]{8}\.json$/;

const CONTENT_MEDIA_KEY = /^uploads\/(?:avatars\/avatar|backgrounds\/bg)_[a-f0-9]{16}\.(?:jpe?g|png|webp|gif)$/;
const MEDIA_GRACE_MS = 24 * 60 * 60 * 1000;

type ContentMediaJob = { key: string; version: string; due: number };
type ContentVersion = { id: string; checksum: string; payload: string };

async function contentMediaSources(db: D1Database) {
    // 在同一事务中读取当前配置和所有存活的快照；不按页数或总数截断。
    const [current, history] = await db.batch<ContentVersion>([
        db.prepare("SELECT payload FROM lh_store WHERE kind = 'content'"),
        db.prepare("SELECT id, checksum, payload FROM lh_history WHERE kind = 'content' ORDER BY id"),
    ]);
    if (!current.results[0]?.payload || !history.results) throw new Error('无法读取当前配置或历史快照。');
    return { current: current.results[0].payload, history: history.results };
}

async function purgeContentMedia(env: Env, jobs: ContentMediaJob[], now: number): Promise<void> {
    const sources = await contentMediaSources(env.DB);
    const keep = new Set<string>();
    function collect(raw: string) {
        const data = JSON.parse(raw);
        if (!data || typeof data !== 'object' || Array.isArray(data) || !Object.keys(data).length) {
            throw new Error('配置格式无效。');
        }
        const json = JSON.stringify(data);
        for (const { key } of jobs) {
            if (json.includes(key)) keep.add(key);
        }
    }
    collect(sources.current);
    for (const row of sources.history) {
        if (!SNAPSHOT_ID_RE.test(row.id)) return;
        let raw = row.payload;
        if (!raw) {
            const object = await env.MEDIA.get(historyObjectKey(row.id));
            if (!object || object.size > MAX_HISTORY_BYTES) return;
            raw = await object.text();
        }
        if (!raw || await sha256Hex(raw) !== row.checksum) return;
        collect(raw);
    }

    const done: D1PreparedStatement[] = [];
    const remove: string[] = [];
    for (const { key, version, due } of jobs) {
        if (!CONTENT_MEDIA_KEY.test(key) || !version) continue;
        if (keep.has(key)) {
            done.push(env.DB.prepare('UPDATE lh_media_purge SET due = ? WHERE key = ? AND version = ? AND due = ?')
                .bind(now + MEDIA_GRACE_MS, key, version, due));
            continue;
        }
        // 上传路径随机生成，写入时禁止覆盖。即使同名对象被外部替换，也要放弃旧任务。
        if ((await env.MEDIA.head(key))?.version === version) remove.push(key);
        done.push(env.DB.prepare('DELETE FROM lh_media_purge WHERE key = ? AND version = ? AND due = ?')
            .bind(key, version, due));
    }
    if (remove.length) {
        // 读取 R2 期间若发生并发写入或快照轮替，整批延期。
        const latest = await contentMediaSources(env.DB);
        if (latest.current !== sources.current || latest.history.length !== sources.history.length
            || latest.history.some((row, i) => row.id !== sources.history[i].id || row.checksum !== sources.history[i].checksum)) return;
        await env.MEDIA.delete(remove);
    }
    if (done.length) await env.DB.batch(done);
}

export async function cleanupOrphanedContentMedia(
    env: Env,
    prefix: 'uploads/avatars/' | 'uploads/backgrounds/',
    candidateKey = ''
): Promise<void> {
    try {
        await ensureSchema(env.DB);
        const now = Date.now();
        // 仅排队处理被替换的旧对象，不能将尚未写入配置的新上传当作孤儿。
        if (candidateKey.startsWith(prefix) && CONTENT_MEDIA_KEY.test(candidateKey)) {
            const object = await env.MEDIA.head(candidateKey);
            if (object?.version) {
                await env.DB.prepare('INSERT OR REPLACE INTO lh_media_purge (key, version, due) VALUES (?, ?, ?)')
                    .bind(candidateKey, object.version, now + MEDIA_GRACE_MS).run();
            }
        }
        const { results } = await env.DB.prepare('SELECT key, version, due FROM lh_media_purge WHERE due <= ? ORDER BY due LIMIT 8')
            .bind(now).all<ContentMediaJob>();
        if (results.length) await purgeContentMedia(env, results, now);
    } catch {
        // 清理失败不能破坏已提交的更新。保留任务，在下次图片操作时重试。
        console.error('[LiquidHome Worker] Content media cleanup deferred.');
    }
}

function backupObjectKey(filename: string): string {
    return `private/backups/${filename}`;
}

async function purgeBackupObjects(env: Env): Promise<void> {
    try {
        const { results } = await env.DB.prepare('SELECT filename FROM lh_backup_purge LIMIT 50').all<{ filename: string }>();
        if (results.length === 0) return;
        await env.MEDIA.delete(results.map(({ filename }) => backupObjectKey(filename)));
        const parameters = results.map(() => '?').join(', ');
        await env.DB.prepare(`DELETE FROM lh_backup_purge WHERE filename IN (${parameters})`)
            .bind(...results.map(({ filename }) => filename)).run();
    } catch {
        // The queue retains entries so a later backup operation can retry deletion.
        console.error('[LiquidHome Worker] Backup object cleanup will be retried.');
    }
}

export async function exportFullBackup(env: Env, note = '后台手动备份'): Promise<{
    filename: string;
    created_at: string;
    size: number;
}> {
    const db = env.DB;
    await ensureSchema(db);
    const data: Record<string, unknown> = {};
    for (const k of BACKUP_KINDS) {
        data[k] = await readKind<unknown>(db, k, k === 'content' || k === 'carousel' || k === 'music' || k === 'stats' ? {} : []);
    }
    const createdAt = new Date().toISOString();
    const checksum = await sha256Hex(JSON.stringify(data));
    const bundle = {
        format: 'liquidhome-backup-v1',
        source: 'workers',
        format_version: 1,
        created_at: createdAt,
        note: limitStr(note || '后台手动备份', 100),
        checksum,
        data,
    };
    const payload = new TextEncoder().encode(JSON.stringify(bundle));
    if (payload.byteLength > MAX_BACKUP_BYTES) throw new Error('整站备份超过 20 MiB 上限。');
    const stamp = compactUtcStamp();
    const filename = `backup_${stamp.slice(0, 8)}_${stamp.slice(8, 14)}_${randomHex(4)}.json`;
    const key = backupObjectKey(filename);
    const object = await env.MEDIA.put(key, payload, {
        onlyIf: { etagDoesNotMatch: '*' },
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
    if (!object) throw new Error('备份文件名已存在，请重试。');
    try {
        // An empty payload denotes a private R2 backup. Existing JSON in D1 remains readable.
        const overflow = 'SELECT filename FROM lh_backups ORDER BY filename DESC LIMIT -1 OFFSET 20';
        await db.batch([
            db.prepare('INSERT INTO lh_backups (filename, created_at, size, payload) VALUES (?, ?, ?, ?)')
                .bind(filename, createdAt, payload.byteLength, ''),
            db.prepare(`INSERT OR IGNORE INTO lh_backup_purge (filename)
                SELECT filename FROM lh_backups WHERE payload = '' AND filename IN (${overflow})`),
            db.prepare(`DELETE FROM lh_backups WHERE filename IN (${overflow})`),
        ]);
    } catch (error) {
        const saved = await db.prepare('SELECT filename FROM lh_backups WHERE filename = ?').bind(filename).first().catch(() => undefined);
        if (saved === null) await env.MEDIA.delete(key).catch(() => undefined);
        throw error;
    }

    await purgeBackupObjects(env);
    return { filename, created_at: createdAt, size: payload.byteLength };
}

export async function listBackups(db: D1Database): Promise<Array<{ filename: string; size: number; created_at: string }>> {
    await ensureSchema(db);
    const res = await db
        .prepare('SELECT filename, size, created_at FROM lh_backups ORDER BY filename DESC')
        .all<{ filename: string; size: number; created_at: string }>();
    return res.results || [];
}

export async function getBackupPayload(env: Env, filename: string): Promise<string | null> {
    if (!BACKUP_FILENAME.test(filename)) return null;
    await ensureSchema(env.DB);
    const row = await env.DB.prepare('SELECT payload FROM lh_backups WHERE filename = ?').bind(filename).first<{ payload: string }>();
    if (!row) return null;
    if (row.payload) return row.payload;
    const object = await env.MEDIA.get(backupObjectKey(filename));
    if (!object || object.size > MAX_BACKUP_BYTES) return null;
    return object.text();
}

export async function deleteBackup(env: Env, filename: string): Promise<boolean> {
    if (!BACKUP_FILENAME.test(filename)) return false;
    await ensureSchema(env.DB);
    const [, result] = await env.DB.batch([
        env.DB.prepare(`INSERT OR IGNORE INTO lh_backup_purge (filename)
            SELECT filename FROM lh_backups WHERE filename = ? AND payload = ''`).bind(filename),
        env.DB.prepare('DELETE FROM lh_backups WHERE filename = ?').bind(filename),
    ]);
    await purgeBackupObjects(env);
    return (result.meta.changes ?? 0) > 0;
}
