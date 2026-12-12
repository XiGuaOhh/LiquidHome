import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { bundleWorker } from './worker-test-utils.mjs';

const app = await bundleWorker(...['db', 'auth', 'content', 'routes/api', 'routes/modules'].map(name => 'worker/src/' + name + '.ts'));

// Mimic D1's transactional batch and per-invocation limit. Count returned rows separately
// from D1 calls, so a single unbounded all() cannot pass the public-page checks.
const sqlite = new DatabaseSync(':memory:');
let calls, rows;
function reset() { calls = rows = 0; }
function count() { assert.ok(++calls <= 50, 'D1 request budget exceeded'); }
function database() {
    return {
        prepare(sql) {
            let params = [];
            return {
                bind(...args) { params = args; return this; },
                execute() { return { meta: sqlite.prepare(sql).run(...params) }; },
                async run() { count(); return this.execute(); },
                async all() {
                    count();
                    const results = sqlite.prepare(sql).all(...params);
                    rows += results.length;
                    return { results };
                },
                async first() {
                    count();
                    const result = sqlite.prepare(sql).get(...params);
                    if (result) rows++;
                    return result ?? null;
                },
            };
        },
        async batch(statements) {
            count();
            sqlite.exec('BEGIN');
            try {
                const result = statements.map(stmt => stmt.execute());
                sqlite.exec('COMMIT');
                return result;
            } catch (error) {
                sqlite.exec('ROLLBACK');
                throw error;
            }
        },
    };
}
const env = {
    DB: database(),
    MEDIA: { async put() { return {}; }, async delete() {} },
    APP_SECRET: randomBytes(32).toString('hex'),
};
const posts = n => Array.from({ length: n }, (_, i) => ({
    id: 'post_' + i, title: '文章 ' + i, published: true, content: '<p>第一段 &amp; 中文</p><script>private</script>',
}));
reset();
// Pre-index installations already have normalized rows and an older lh_store layout may still need migration.
sqlite.exec('CREATE TABLE lh_posts (id TEXT PRIMARY KEY, sort_order INTEGER NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL)');
const legacy = { ...posts(1)[0], cover: 'uploads/post_covers/cover_aa.jpg', content: '<img src="admin/post-media.php?file=pimg_bb.png">' };
sqlite.prepare('INSERT INTO lh_posts VALUES (?, 0, ?, ?)').run(legacy.id, JSON.stringify(legacy), '');
await app.ensureSchema(env.DB);
assert.deepEqual(await app.getPostMediaCandidates(env.DB, 'cover_aa.jpg'), [legacy]);
assert.deepEqual(await app.getPostMediaCandidates(env.DB, 'pimg_bb.png'), [legacy]);
assert.deepEqual(sqlite.prepare('SELECT file FROM lh_post_media ORDER BY file').all().map(row => row.file), ['cover_aa.jpg', 'pimg_bb.png']);
assert.deepEqual(await app.readPosts(env.DB), [legacy]);
await app.deletePostById(env, legacy.id);
assert.equal((await app.getPostMediaCandidates(env.DB, 'cover_aa.jpg')).length, 0);
sqlite.prepare("INSERT INTO lh_store VALUES ('posts', ?, '')").run(JSON.stringify([legacy]));
assert.deepEqual(await app.getPostMediaCandidates(env.DB, 'pimg_bb.png'), [legacy]);
assert.equal(sqlite.prepare("SELECT * FROM lh_store WHERE kind='posts'").get(), undefined);
assert.deepEqual(await app.readPosts(env.DB), [legacy]);

// Simulate a second request completing migration and unpublishing the row just before the first transaction.
await app.writeKind(env.DB, 'posts', []);
sqlite.prepare("INSERT INTO lh_store VALUES ('posts', ?, '')").run(JSON.stringify([legacy]));
const batchBeforeRace = env.DB.batch;
env.DB.batch = async statements => {
    env.DB.batch = batchBeforeRace;
    await app.writeKind(env.DB, 'posts', [{ ...legacy, published: false, cover: '' }]);
    return batchBeforeRace(statements);
};
assert.equal(await app.getPublicPost(env, legacy.id), null);
assert.equal((await app.getPostMediaCandidates(env.DB, 'cover_aa.jpg')).length, 0);
assert.equal((await app.getPostById(env.DB, legacy.id)).published, false);
const batch = posts(51);
const ids = new Set(batch.map(p => p.id));
for (const [operation, change] of [
    ['INSERT', () => app.mergeRestoredPosts(env, batch)],
    ['UPDATE', () => app.batchUpdatePostsStatus(env, ids, false)],
    ['DELETE', () => app.batchDeletePosts(env, ids)],
]) {
    reset();
    const before = operation === 'INSERT' ? [posts(1)[0], { id: 'other', title: 'untouched' }] : batch;
    await app.writeKind(env.DB, 'posts', before);
    sqlite.exec(`CREATE TRIGGER fail BEFORE ${operation} ON lh_posts WHEN ${operation === 'DELETE' ? 'OLD' : 'NEW'}.id='post_50'
        BEGIN SELECT RAISE(ABORT, 'last row failed'); END;`);
    await assert.rejects(change, /last row failed/);
    assert.deepEqual(await app.readPosts(env.DB), before);
    sqlite.exec('DROP TRIGGER fail');
    await change();
    const result = await app.readPosts(env.DB);
    if (operation === 'INSERT') {
        assert.equal(result.length, batch.length + 1);
        assert.equal(result.at(-1).id, 'other');
        assert.deepEqual(result.slice(0, 50), batch.slice(1));
    } else if (operation === 'UPDATE') {
        assert.deepEqual(result, batch.map(post => ({ ...post, published: false })));
    } else assert.deepEqual(result, []);
}

// Exercise the actual restore route, including auth, all nine history kinds, purge and logging.
reset();
const origin = 'http://127.0.0.1';
const data = { posts: posts(5001), content: {}, photos: [], wall: [], guest_messages: [],
    messages: [], favorability: [], music: {}, carousel: {}, stats: {} };
const existing = { ...data, posts: [batch[0]], content: { site_name: 'before' } };
await app.initializeStore(env, [...Object.entries(existing), ['admin', { username: 'tester', session_version: 'v1' }]]);
delete env.APP_SECRET; // Exercise the D1-backed secret lookup on both auth checks.
const { cookieHeader, csrf } = await app.createSessionCookieHeader(new Request(origin), env, 'tester', 'v1');
const headers = { origin, Cookie: cookieHeader.split(';')[0], 'X-CSRF-Token': csrf };
const checksum = createHash('sha256').update(JSON.stringify(data)).digest('hex');
const body = new FormData();
body.set('backup', new Blob([JSON.stringify({ format: 'liquidhome-backup-v1', checksum, data })]), 'local.json');
async function restore() {
    reset();
    env.DB = database(); // Force a cold schema check.
    const req = new Request(origin + '/admin/api.php?action=restore_backup', { method: 'POST', headers, body });
    return app.handleApiRoute(req, env);
}
// The authenticated photo editor must never expose or accept a writable fallback for damaged storage.
const albumUrl = origin + '/admin/photo-wall.php';
const version = createHash('sha256').update('[]').digest('hex');
const putAlbums = () => app.handlePhotoWall(new Request(albumUrl, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ version, albums: [] }),
}), env);
for (const raw of ['', '{', 'null', '{}', '[{"photos":{}}]']) {
    reset();
    sqlite.prepare("UPDATE lh_store SET payload = ? WHERE kind = 'photos'").run(raw);
    await assert.rejects(app.handlePhotoWall(new Request(albumUrl), env), /照片墙/);
    await assert.rejects(putAlbums(), /照片墙/);
    assert.equal(sqlite.prepare("SELECT payload FROM lh_store WHERE kind = 'photos'").get().payload, raw);
}
reset();
sqlite.exec("DELETE FROM lh_store WHERE kind = 'photos'");
assert.equal((await app.handlePhotoWall(new Request(albumUrl), env)).status, 503);
assert.equal((await putAlbums()).status, 409);
await app.writeKind(env.DB, 'photos', []);
// Commit another tab's edit between version comparison and the D1 conditional write.
const beforePhotoWrite = env.DB.batch;
env.DB.batch = async statements => {
    env.DB.batch = beforePhotoWrite;
    await app.writeKind(env.DB, 'photos', [{ id: 'concurrent', title: 'keep', photos: [] }]);
    return beforePhotoWrite(statements);
};
const conflicting = new Request(albumUrl, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ version, albums: [{ id: 'mine', title: 'test' }] }) });
assert.equal((await app.handlePhotoWall(conflicting, env)).status, 409);
assert.equal((await app.readKind(env.DB, 'photos', []))[0].id, 'concurrent');
assert.equal(sqlite.prepare("SELECT count(*) AS n FROM lh_history WHERE kind = 'photos'").get().n, 0);
console.log('[PASS] F02 D1 photo corruption and interleaved conditional write');
sqlite.exec("CREATE TRIGGER interrupt BEFORE INSERT ON lh_posts WHEN NEW.id='post_5000' BEGIN SELECT RAISE(ABORT, 'interrupted'); END;");
assert.equal((await (await restore()).json()).success, false);
assert.deepEqual(await app.readPosts(env.DB), existing.posts);
assert.deepEqual(await app.readKind(env.DB, 'content', {}), existing.content);
sqlite.exec('DROP TRIGGER interrupt');
sqlite.exec("INSERT INTO lh_history_purge VALUES ('20260101000000_posts_111111111111')");
const restored = await restore();
assert.equal(restored.status, 200, await restored.text());
console.log('5,001-post full restore including cold start and auth: %d D1 calls', calls);
assert.deepEqual((await app.readPosts(env.DB)).map(p => p.id), data.posts.map(p => p.id));

for (const n of [10, 1000, 5000]) {
    reset();
    const items = posts(n);
    items[0].cover = 'admin/post-media.php?file=cover_affe.jpg';
    items[1].content = '<img src="admin/post-media.php?file=pimg_cafe.png">';
    await app.writeKind(env.DB, 'posts', items);
    reset();
    const page = await app.getPublicPostPage(env, 0, 4);
    assert.equal(page.length, 4);
    assert.ok(page.every(p => !('content' in p)));
    assert.equal(page[0].subtitle, '第一段 & 中文');
    assert.equal(rows, 8); // Four ordering/schedule keys and four articles.
    const bytes = Buffer.byteLength(JSON.stringify(page));
    reset();
    assert.equal((await app.getPublicPost(env, 'post_4')).id, 'post_4');
    assert.equal(await app.getPublicPost(env, 'missing'), null);
    assert.equal(rows, 1);
    reset();
    assert.equal((await app.getPostMediaCandidates(env.DB, 'pimg_cafe.png'))[0].id, 'post_1');
    assert.equal(rows, 1);
    console.log('%d posts: page=%d bytes, 8 rows; detail=1 row, image=1 row', n, bytes);
}
reset();
const items = posts(8);
items[0].scheduled_at = '2099-12-31 23:59:59';
items[1].published = false;
items[4].pinned = true;
items[4].subtitle = '自定义摘要';
items[4].cover = 'admin/post-media.php?file=cover_affe.jpg';
await app.writeKind(env.DB, 'posts', items);
assert.equal(await app.getPublicPost(env, items[0].id), null);
assert.equal(await app.getPublicPost(env, items[1].id), null);
assert.equal((await app.getPublicPostPage(env, 0, 2))[0].subtitle, '自定义摘要');
assert.deepEqual((await app.getPublicPostPage(env, 1, 2)).map(p => p.id), ['post_2', 'post_3']);
assert.equal((await app.getPostMediaCandidates(env.DB, 'cover_affe.jpg')).length, 1);
await app.mergeRestoredPosts(env, [{ ...items[4], cover: '' }]);
assert.equal((await app.getPostMediaCandidates(env.DB, 'cover_affe.jpg')).length, 0);

reset();
await app.createCheckpoint(env);
const unchanged = await app.createCheckpoint(env);
assert.equal(unchanged.unchanged.length, 5);
reset();
await app.writeKind(env.DB, 'posts', posts(21).map(p => ({ ...p, content: 'x'.repeat(1024 * 1024) })));
const checkpoint = await app.handleContentHistory(new Request(origin + '/admin/content-history.php?action=checkpoint', {
    method: 'POST', headers, body: '{}',
}), env);
const result = await checkpoint.json();
assert.equal(result.success, false);
assert.deepEqual(result.checkpoint.skipped, ['posts']);
assert.deepEqual(result.checkpoint.created, []);
assert.equal(result.checkpoint.unchanged.length, 4);
assert.match(result.message, /文章超过 20 MiB/);
assert.doesNotMatch(result.message, /均与最新快照一致/);
sqlite.close();
console.log('[PASS] Worker post transactions, quotas, indexed reads, excerpts and checkpoint status');
