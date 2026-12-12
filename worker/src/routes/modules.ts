import { ALLOWED_SNAPSHOT_KINDS, Env, SnapshotKind } from '../types';
import {
    checkRateLimit,
    cleanupOrphanedContentMedia,
    createCheckpoint,
    getAppSecret,
    getHistoryEntry,
    isPostsDeltaSnapshot,
    listHistory,
    logOperation,
    mergeRestoredPosts,
    readKind,
    replaceAllPosts,
    updateKind,
    writeKind,
} from '../db';
import { getClientIpAddress, requireAdmin, requireAdminWrite } from '../auth';
import {
    defaultFavorabilityRules,
    getAdminContent,
    getMusicTracks,
    getPublicContent,
    getPublicPost,
    getPublicPostPage,
    getPublicPosts,
    PostItem,
    sanitizeFavorabilityRules,
} from '../content';
import {
    b64UrlDecodeBytes,
    b64UrlEncode,
    decodeBase64DataUrl,
    detectImageType,
    formatLocalDate,
    formatLocalDateTime,
    getAppTz,
    hmacSha256Hex,
    hmacSha256Raw,
    isHttpsRequest,
    jsonResponse,
    limitStr,
    parseCookies,
    randomHex,
    readBoundedBody,
    readFormBody,
    readJsonBody,
    safeUrl,
    sha256Hex,
    stripImageMetadata,
    timingSafeEqual,
    validateExternalUrl,
    verifyOrigin,
} from '../security';
import { favorabilityName, sanitizeRestoredKind } from '../restore';
import { type AlbumItem, type PhotoItem, sanitizeAlbums } from '../photos';

// ==================== Shared Types ====================

interface CarouselSettings {
    enabled: boolean;
    source: 'all' | 'albums' | 'nodes' | 'photos';
    album_ids: string[];
    node_keys: string[];
    photo_keys: string[];
    interval: number;
    order: 'wall' | 'random';
}

// ==================== 1. public-content.php ====================

async function buildCarouselCatalog(env: Env) {
    const albums = await readKind<AlbumItem[]>(env.DB, 'photos', []);
    const outNodes: Array<{ key: string; album_id: string; album_title: string; title: string; date: string; count: number; photo_count: number }> = [];
    const outAlbums: Array<{ id: string; title: string; date: string; count: number; photo_count: number; nodes: typeof outNodes }> = [];
    const outPhotos: Array<{
        key: string;
        url: string;
        preview_url: string;
        thumbnail: string;
        caption: string;
        album_id: string;
        album_title: string;
        node_key: string;
        node_title: string;
        link: string;
    }> = [];

    for (const alb of Array.isArray(albums) ? albums : []) {
        if (!alb || typeof alb !== 'object') continue;
        const albId = String(alb.id || '');
        const albTitle = String(alb.title || '');
        let pIdx = 0;
        let albPhotoCount = 0;
        const nodes: typeof outNodes = [];
        const addPhoto = async (ph: PhotoItem, nodeKey: string, nodeTitle: string) => {
            const curIdx = pIdx++;
            if (!ph || !ph.url) return;
            const url = safeUrl(ph.url, true, false);
            if (!url) return;
            const key = await sha256Hex(url);
            const preview = safeUrl(ph.preview_url || '', true, false) || url;
            const anchor = ph.id ? `&photo_id=${encodeURIComponent(ph.id)}` : '';
            albPhotoCount++;
            outPhotos.push({
                key,
                url,
                preview_url: preview,
                thumbnail: safeUrl(ph.thumbnail || '', true, false) || preview,
                caption: String(ph.caption || ''),
                album_id: albId,
                album_title: albTitle,
                node_key: nodeKey,
                node_title: nodeTitle,
                link: `photowall.html?album=${encodeURIComponent(albId)}&photo=${curIdx}${anchor}`,
            });
        };

        const tl = Array.isArray(alb.timeline) ? alb.timeline : [];
        for (let ni = 0; ni < tl.length; ni++) {
            const node = tl[ni];
            if (!node || typeof node !== 'object') continue;
            const nKey = await sha256Hex(`${albId}|${node.id || `node_${ni}`}`);
            const nTitle = String(node.title || '');
            const before = albPhotoCount;
            for (const ph of Array.isArray(node.photos) ? node.photos : []) {
                await addPhoto(ph, nKey, nTitle);
            }
            nodes.push({
                key: nKey,
                album_id: albId,
                album_title: albTitle,
                title: nTitle,
                date: String(node.date || ''),
                count: albPhotoCount - before,
                photo_count: albPhotoCount - before,
            });
        }
        outNodes.push(...nodes);
        for (const ph of Array.isArray(alb.photos) ? alb.photos : []) {
            await addPhoto(ph, '', '未归档照片');
        }
        outAlbums.push({ id: albId, title: albTitle, date: String(alb.date || ''), count: albPhotoCount, photo_count: albPhotoCount, nodes });
    }
    return { albums: outAlbums, nodes: outNodes, photos: outPhotos };
}

function defaultCarouselSettings(): CarouselSettings {
    return { enabled: false, source: 'all', album_ids: [], node_keys: [], photo_keys: [], interval: 6, order: 'wall' };
}

async function getCarouselPublic(env: Env) {
    const raw = await readKind<Partial<CarouselSettings>>(env.DB, 'carousel', {});
    const def = defaultCarouselSettings();
    const s: CarouselSettings = { ...def, ...raw };
    if (!s.enabled) return { enabled: false, photos: [], interval: s.interval || 6, order: s.order || 'wall' };

    const catalog = await buildCarouselCatalog(env);
    const albSet = new Set(s.album_ids || []);
    const nodeSet = new Set(s.node_keys || []);
    const photoSet = new Set(s.photo_keys || []);
    const seenKeys = new Set<string>();
    const photos: Array<Omit<(typeof catalog.photos)[number], 'node_key'>> = [];

    for (const p of catalog.photos) {
        if (seenKeys.has(p.key)) continue;
        let match = false;
        if (s.source === 'all') match = true;
        else if (s.source === 'albums') match = albSet.has(p.album_id);
        else if (s.source === 'nodes') match = Boolean(p.node_key && nodeSet.has(p.node_key));
        else if (s.source === 'photos') match = photoSet.has(p.key);
        if (!match) continue;
        seenKeys.add(p.key);
        const { node_key: _drop, ...pub } = p;
        photos.push(pub);
    }
    return {
        enabled: true,
        photos,
        interval: Math.max(3, Math.min(30, Number(s.interval) || 6)),
        order: s.order === 'random' ? 'random' : 'wall',
    };
}

export async function handlePublicContent(req: Request, env: Env): Promise<Response> {
    if (req.method !== 'GET') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
    const url = new URL(req.url);
    const action = url.searchParams.get('action') || 'index';

    if (action === 'music') return jsonResponse({ success: true, data: await getMusicTracks(env, false) });

    const content = await getPublicContent(env);
    if (action === 'carousel') {
        if (!content.module_switches.photowall) return jsonResponse({ success: false, message: '照片墙暂未开启。' }, 404);
        return jsonResponse({ success: true, data: await getCarouselPublic(env) });
    }
    if (action === 'posts') {
        if (!content.posts_enabled) return jsonResponse({ success: false, message: '帖子栏目暂未开启。' }, 403);
        if (url.searchParams.get('summary') === '1') {
            const limit = url.searchParams.get('limit') ?? '20';
            const offset = url.searchParams.get('offset') ?? '0';
            if (!/^\d{1,2}$/.test(limit) || +limit < 1 || +limit > 50 || !/^\d{1,8}$/.test(offset)) {
                return jsonResponse({ success: false, message: '分页参数无效。' }, 422);
            }
            return jsonResponse({ success: true, data: await getPublicPostPage(env, +offset, +limit) });
        }
        return jsonResponse({ success: true, data: await getPublicPosts(env) });
    }
    if (action === 'post') {
        const id = url.searchParams.get('id') || '';
        if (!content.posts_enabled) return jsonResponse({ success: false, message: '帖子栏目暂未开启。' }, 404);
        const found = await getPublicPost(env, id);
        if (!found) return jsonResponse({ success: false, message: '帖子不存在或尚未公开。' }, 404);
        return jsonResponse({ success: true, data: found });
    }
    if (action === 'index') {
        const posts = content.posts_enabled ? await getPublicPosts(env) : [];
        const rawAlbums = content.module_switches.photowall ? await readKind<AlbumItem[]>(env.DB, 'photos', []) : [];
        const albums = (Array.isArray(rawAlbums) ? rawAlbums : []).map((a) => ({
            id: a.id,
            title: a.title,
            description: a.description,
            date: a.date,
            photos: a.photos,
            timeline: a.timeline,
        }));
        return jsonResponse({ success: true, data: { posts, albums } });
    }
    return jsonResponse({ success: false, message: 'Unknown action.' }, 400);
}

// ==================== 2. photo-wall.php ====================

async function cleanupAlbumMedia(env: Env, saved: AlbumItem[]): Promise<void> {
    const candidates = new Map<string, string>();
    const cutoff = Date.now() - 2 * 3600 * 1000;
    let cursor: string | undefined;
    do {
        const page = await env.MEDIA.list({ prefix: 'uploads/photo_wall/', cursor });
        for (const obj of page.objects) {
            if (obj.uploaded.getTime() < cutoff) candidates.set(obj.key, obj.version);
        }
        cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    if (!candidates.size) return;
    const keep = (ph: PhotoItem) => {
        for (const key of [ph.url, ph.thumbnail, ph.preview_url]) if (key) candidates.delete(key);
    };
    const protect = (albums: AlbumItem[]) => {
        for (const album of albums) {
            (album.photos || []).forEach(keep);
            (album.timeline || []).forEach((node) => (node.photos || []).forEach(keep));
        }
    };
    protect(saved);
    if (!candidates.size) return;
    const rows = await env.DB.prepare("SELECT id FROM lh_history WHERE kind = 'photos'").all<{ id: string }>();
    for (const row of rows.results) {
        const snap = await getHistoryEntry(env, row.id);
        if (!snap || snap.kind !== 'photos' || !Array.isArray(snap.data)
            || await sha256Hex(JSON.stringify(snap.data)) !== snap.checksum) return;
        protect(snap.data as AlbumItem[]);
        if (!candidates.size) return;
    }
    const current = await readKind<AlbumItem[] | null>(env.DB, 'photos', null);
    if (JSON.stringify(current) !== JSON.stringify(saved)) return;
    for (const [key, version] of candidates) {
        const latest = await env.MEDIA.head(key);
        if (latest && latest.version === version) await env.MEDIA.delete(key);
    }
}

export async function handlePhotoWall(req: Request, env: Env): Promise<Response> {
    if (req.method === 'GET') {
        if (!(await getPublicContent(env)).module_switches.photowall) {
            const auth = await requireAdmin(req, env);
            if (!auth.ok) return jsonResponse({ success: false, message: '照片墙暂未开启。' }, 404);
        }
        const albums = await readKind<AlbumItem[] | null>(env.DB, 'photos', null);
        if (!Array.isArray(albums)) return jsonResponse({ success: false, message: '相册格式无效。' }, 503);
        return jsonResponse({ success: true, data: albums, version: await sha256Hex(JSON.stringify(albums)) });
    }
    if (req.method !== 'POST') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);

    const ct = (req.headers.get('Content-Type') || '').toLowerCase();
    if (ct.includes('multipart/form-data')) {
        const session = await requireAdmin(req, env);
        if (!session.ok) return session.response;
        const fd = await readFormBody(req, 48 * 1024 * 1024);
        const auth = await requireAdminWrite(req, env, String(fd.get('csrf_token') || ''));
        if (!auth.ok) return auth.response;

        const imgFiles = fd.getAll('images[]').length ? fd.getAll('images[]') : fd.getAll('images');
        const thumbFiles = fd.getAll('thumbs[]').length ? fd.getAll('thumbs[]') : fd.getAll('thumbs');
        const previewFiles = fd.getAll('previews[]').length ? fd.getAll('previews[]') : fd.getAll('previews');

        if (!imgFiles.length) return jsonResponse({ success: false, message: '请选择要上传的图片。' }, 422);

        const uploaded: PhotoItem[] = [];
        const warnings: string[] = [];

        for (let i = 0; i < Math.min(8, imgFiles.length); i++) {
            const entry = imgFiles[i];
            if (!entry || typeof entry === 'string') continue;
            const bytes = new Uint8Array(await entry.arrayBuffer());
            if (bytes.length === 0 || bytes.length > 12 * 1024 * 1024) {
                warnings.push(`第 ${i + 1} 张图片大小超限（最大 12MB）。`);
                continue;
            }
            const det = detectImageType(bytes);
            if (!det) {
                warnings.push(`第 ${i + 1} 张图片格式不支持（仅 JPG/PNG/GIF/WebP）。`);
                continue;
            }
            const id = randomHex(10);
            const origKey = `uploads/photo_wall/photo_${id}.${det.ext}`;
            await env.MEDIA.put(origKey, stripImageMetadata(bytes, det.mime), {
                httpMetadata: { contentType: det.mime },
            });

            const item: PhotoItem = { id: `photo_${id}`, url: origKey, caption: '' };

            const thEntry = thumbFiles[i];
            if (thEntry && typeof thEntry !== 'string') {
                const tb = new Uint8Array(await thEntry.arrayBuffer());
                const tDet = tb.length > 0 && tb.length <= 2 * 1024 * 1024 ? detectImageType(tb) : null;
                if (tDet) {
                    const thKey = `uploads/photo_wall/thumbs/photo_${id}.${tDet.ext}`;
                    await env.MEDIA.put(thKey, stripImageMetadata(tb, tDet.mime), { httpMetadata: { contentType: tDet.mime } });
                    item.thumbnail = thKey;
                }
            }

            const pvEntry = previewFiles[i];
            if (pvEntry && typeof pvEntry !== 'string' && det.ext !== 'gif') {
                const pb = new Uint8Array(await pvEntry.arrayBuffer());
                const pDet = pb.length > 0 && pb.length <= 5 * 1024 * 1024 ? detectImageType(pb) : null;
                if (pDet && pb.length < bytes.length) {
                    const pvKey = `uploads/photo_wall/previews/photo_${id}.${pDet.ext}`;
                    await env.MEDIA.put(pvKey, stripImageMetadata(pb, pDet.mime), { httpMetadata: { contentType: pDet.mime } });
                    item.preview_url = pvKey;
                }
            }
            uploaded.push(item);
        }

        if (!uploaded.length) {
            return jsonResponse({ success: false, message: warnings[0] || '上传失败。', warnings }, 422);
        }
        await logOperation(env, getClientIpAddress(req), auth.session.username, 'photo_wall_upload', `上传 ${uploaded.length} 张照片`, 'ok');
        return jsonResponse({ success: true, data: uploaded, warnings });
    }

    const body = await readJsonBody(req, 2 * 1024 * 1024);
    const auth = await requireAdminWrite(req, env, String(body.csrf_token || ''));
    if (!auth.ok) return auth.response;

    if (!body.version || typeof body.version !== 'string') {
        return jsonResponse({ success: false, message: '请先重新读取相册，再提交更改。' }, 409);
    }
    let cleanAlbums: AlbumItem[];
    try {
        cleanAlbums = sanitizeAlbums(body.albums);
    } catch (err) {
        return jsonResponse({ success: false, message: (err as Error).message }, 422);
    }

    const conflict = new Error('相册已在其他窗口更新。草稿仍在本页，请另开窗口读取最新版后合并。');
    try {
        // updateKind 会在 D1 并发写冲突后重读并再次执行版本检查。
        await updateKind<AlbumItem[] | null>(env.DB, 'photos', null, async (previous) => {
            if (!previous || await sha256Hex(JSON.stringify(previous)) !== body.version) throw conflict;
            return cleanAlbums;
        }, true, '保存照片墙前', env.MEDIA);
    } catch (error) {
        if (error === conflict) return jsonResponse({ success: false, message: conflict.message }, 409);
        throw error;
    }

    // 清理失败不改变已经提交的保存结果。引用不完整时保留全部候选文件。
    await cleanupAlbumMedia(env, cleanAlbums).catch(() => {
        console.warn('[LiquidHome Worker] Photo cleanup skipped.');
    });

    await logOperation(env, getClientIpAddress(req), auth.session.username, 'save_photo_wall', `${cleanAlbums.length} 本相册`, 'ok');
    return jsonResponse({ success: true, message: '照片墙已保存。', data: cleanAlbums, version: await sha256Hex(JSON.stringify(cleanAlbums)) });
}

// ==================== 3. save-background.php ====================

export async function handleSaveBackground(req: Request, env: Env): Promise<Response> {
    if (req.method !== 'POST') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
    const session = await requireAdmin(req, env);
    if (!session.ok) return session.response;
    const fd = await readFormBody(req, 11 * 1024 * 1024);
    const auth = await requireAdminWrite(req, env, String(fd.get('csrf_token') || ''));
    if (!auth.ok) return auth.response;

    const prev = await getAdminContent(env);
    const mode = fd.get('mode') === 'image' ? 'image' : 'default';
    const blur = fd.has('blur') ? Math.max(0, Math.min(30, Math.trunc(Number(fd.get('blur')) || 0))) : prev.bg_blur;
    const opacity = fd.has('opacity') ? Math.max(0, Math.min(100, Math.trunc(Number(fd.get('opacity')) || 72))) : prev.bg_opacity;

    let bgImage = prev.bg_image || '';
    let newUploadedKey = '';

    const fileEntry = fd.get('image');
    if (fileEntry && typeof fileEntry !== 'string' && fileEntry.size > 0) {
        const bytes = new Uint8Array(await fileEntry.arrayBuffer());
        if (bytes.length > 10 * 1024 * 1024) {
            return jsonResponse({ success: false, message: '背景图大小不能超过 10MB。' }, 422);
        }
        const det = detectImageType(bytes);
        if (!det) return jsonResponse({ success: false, message: '仅支持 JPG/PNG/GIF/WebP 图片。' }, 422);
        newUploadedKey = `uploads/backgrounds/bg_${randomHex(8)}.${det.ext}`;
        const uploaded = await env.MEDIA.put(newUploadedKey, stripImageMetadata(bytes, det.mime), {
            onlyIf: { etagDoesNotMatch: '*' },
            httpMetadata: { contentType: det.mime },
        });
        if (!uploaded) throw new Error('背景图片文件名冲突，请重试。');
        bgImage = newUploadedKey;
    } else if (fd.has('image_url')) {
        const rawUrl = String(fd.get('image_url') || '').trim();
        bgImage = rawUrl ? safeUrl(rawUrl, true, false) : '';
        if (rawUrl && !bgImage) {
            return jsonResponse({ success: false, message: '背景图片地址不合法。' }, 422);
        }
    }

    if (mode === 'image' && !bgImage) {
        return jsonResponse({ success: false, message: '请先上传背景图或填写背景图片 URL。' }, 422);
    }

    const oldBg = prev.bg_image || '';
    if (mode === 'default') bgImage = '';

    prev.bg_mode = mode;
    prev.bg_image = bgImage;
    prev.bg_blur = blur;
    prev.bg_opacity = opacity;
    prev.bg_updated_at = Math.floor(Date.now() / 1000);

    await updateKind(env.DB, 'content', prev, (current) => ({
        ...current,
        bg_mode: prev.bg_mode,
        bg_image: prev.bg_image,
        bg_blur: prev.bg_blur,
        bg_opacity: prev.bg_opacity,
        bg_updated_at: prev.bg_updated_at,
    }), true, '更新背景设置前', env.MEDIA);
    await cleanupOrphanedContentMedia(env, 'uploads/backgrounds/', oldBg && oldBg !== bgImage ? oldBg : '');
    return jsonResponse({
        success: true,
        message: '前台背景设置已保存。',
        data: {
            bg_mode: prev.bg_mode,
            bg_image: prev.bg_image,
            bg_blur: prev.bg_blur,
            bg_opacity: prev.bg_opacity,
            bg_updated_at: prev.bg_updated_at,
        },
    });
}

// ==================== 4. home-carousel.php ====================

export async function handleHomeCarousel(req: Request, env: Env): Promise<Response> {
    if (req.method === 'GET') {
        const auth = await requireAdmin(req, env);
        if (!auth.ok) return auth.response;
        const stored = await readKind<Partial<CarouselSettings>>(env.DB, 'carousel', {});
        return jsonResponse({
            success: true,
            data: {
                settings: { ...defaultCarouselSettings(), ...stored },
                catalog: await buildCarouselCatalog(env),
            },
        });
    }
    if (req.method !== 'POST') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
    const body = await readJsonBody(req, 1024 * 1024);
    const auth = await requireAdminWrite(req, env, String(body.csrf_token || ''));
    if (!auth.ok) return auth.response;

    const source = ['all', 'albums', 'nodes', 'photos'].includes(String(body.source)) ? (body.source as CarouselSettings['source']) : 'all';
    const order = body.order === 'random' ? 'random' : 'wall';
    const interval = Math.max(3, Math.min(30, Math.trunc(Number(body.interval) || 6)));
    const catalog = await buildCarouselCatalog(env);
    const validAlb = new Set(catalog.albums.map((a) => a.id));
    const validNode = new Set(catalog.nodes.map((n) => n.key));
    const validPhoto = new Set(catalog.photos.map((p) => p.key));

    const next: CarouselSettings = {
        enabled: Boolean(body.enabled),
        source,
        album_ids: (Array.isArray(body.album_ids) ? body.album_ids : []).slice(0, 5000).map(String).filter((x) => validAlb.has(x)),
        node_keys: (Array.isArray(body.node_keys) ? body.node_keys : []).slice(0, 5000).map(String).filter((x) => validNode.has(x)),
        photo_keys: (Array.isArray(body.photo_keys) ? body.photo_keys : []).slice(0, 5000).map(String).filter((x) => validPhoto.has(x)),
        interval,
        order,
    };

    if (next.enabled && next.source !== 'all') {
        const countMatch =
            next.source === 'albums'
                ? catalog.photos.filter((p) => next.album_ids.includes(p.album_id)).length
                : next.source === 'nodes'
                    ? catalog.photos.filter((p) => next.node_keys.includes(p.node_key)).length
                    : next.photo_keys.length;
        if (countMatch === 0) {
            return jsonResponse({ success: false, message: '所选轮播范围当前没有任何可用照片。' }, 422);
        }
    }

    await updateKind(env.DB, 'carousel', defaultCarouselSettings(), () => next, true, '更新首页轮播前', env.MEDIA);
    return jsonResponse({ success: true, message: '首页轮播已保存。', data: next });
}

// ==================== 5. community.php ====================

interface WallItem {
    id: string;
    name: string;
    message: string;
    time: string;
    visibility: 'public' | 'private';
    status: 'pending' | 'approved' | 'rejected';
    reply: string;
    pinned: boolean;
    deleted?: boolean;
    reactions: { heart: number; hug: number; sparkles: number };
    votes?: Record<string, string[]>;
}

function projectWallPublic(item: WallItem, voterKey: string) {
    const my = voterKey && item.votes && Array.isArray(item.votes[voterKey]) ? item.votes[voterKey] : [];
    return {
        id: item.id,
        name: item.name,
        message: item.message,
        time: item.time,
        reply: item.reply || '',
        pinned: Boolean(item.pinned),
        reactions: {
            heart: Number(item.reactions?.heart || 0),
            hug: Number(item.reactions?.hug || 0),
            sparkles: Number(item.reactions?.sparkles || 0),
        },
        my_reactions: my,
    };
}

export async function handleCommunity(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const action = url.searchParams.get('action') || 'list';
    const isPublic = (req.method === 'GET' && action === 'list') || (req.method === 'POST' && (action === 'submit' || action === 'react'));
    if (isPublic && !(await getPublicContent(env)).module_switches.community) {
        return jsonResponse({ success: false, message: '留言墙暂未开启。' }, 404);
    }
    const cookies = parseCookies(req);
    const secret = await getAppSecret(env);
    let visitor = cookies.site_wall_visitor || '';
    let newCookieHeader = '';
    if (!/^[a-f0-9]{64}$/.test(visitor)) {
        visitor = randomHex(32);
        const secure = isHttpsRequest(req) ? '; Secure' : '';
        newCookieHeader = `site_wall_visitor=${visitor}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}`;
    }
    const wallToken = await hmacSha256Hex(`wall|${visitor}`, secret);
    const voterKey = await hmacSha256Hex(visitor, secret);

    if (action === 'list' && req.method === 'GET') {
        const list = await readKind<WallItem[]>(env.DB, 'wall', []);
        const visible = (Array.isArray(list) ? list : [])
            .filter((w) => w && w.visibility === 'public' && w.status === 'approved' && !w.deleted)
            .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(b.time || '').localeCompare(String(a.time || '')))
            .slice(0, 100)
            .map((w) => projectWallPublic(w, voterKey));
        return jsonResponse(
            { success: true, token: wallToken, data: visible },
            200,
            newCookieHeader ? { 'Set-Cookie': newCookieHeader } : undefined
        );
    }

    if (action === 'admin' && req.method === 'GET') {
        const auth = await requireAdmin(req, env);
        if (!auth.ok) return auth.response;
        const list = await readKind<WallItem[]>(env.DB, 'wall', []);
        const clean = (Array.isArray(list) ? list : [])
            .filter((w) => w && !w.deleted)
            .slice()
            .reverse()
            .map(({ votes: _drop, ...rest }) => rest);
        return jsonResponse({ success: true, data: clean });
    }

    if (req.method !== 'POST') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);

    const ip = getClientIpAddress(req);
    const body = await readJsonBody(req, 16 * 1024);

    if (action === 'submit' || action === 'react') {
        try {
            verifyOrigin(req);
        } catch (e) {
            return jsonResponse({ success: false, message: (e as Error).message }, 422);
        }
        const suppliedToken = req.headers.get('X-Wall-Token') || '';
        if (!/^[a-f0-9]{64}$/.test(cookies.site_wall_visitor || '') || !timingSafeEqual(suppliedToken, wallToken)) {
            return jsonResponse({ success: false, message: '留言会话令牌无效，请刷新页面重试。' }, 403);
        }

        if (action === 'submit') {
            if (!(await checkRateLimit(env.DB, 'wall_submit', ip, 5, 120))) {
                return jsonResponse({ success: false, message: '操作过于频繁，请稍后再试。' }, 429);
            }
            if (String(body.website || '').trim() !== '') {
                return jsonResponse({ success: false, message: '提交失败。' }, 422);
            }
            const message = limitStr(body.message || '', 1000);
            if (!message) return jsonResponse({ success: false, message: '留言内容不能为空。' }, 422);
            const name = limitStr(body.name || '', 50) || '匿名访客';
            const visibility = body.public === true ? 'public' : 'private';

            const item: WallItem = {
                id: `wall_${randomHex(12)}`,
                name,
                message,
                time: new Date().toISOString(),
                visibility,
                status: 'pending',
                reply: '',
                pinned: false,
                reactions: { heart: 0, hug: 0, sparkles: 0 },
                votes: {},
            };
            let accepted = false;
            await updateKind<WallItem[]>(env.DB, 'wall', [], (list) => {
                const existing = Array.isArray(list) ? list : [];
                let next = [...existing, item];
                if (next.length > 5000 || new TextEncoder().encode(JSON.stringify(next)).length > 1536 * 1024) {
                    next = [...existing.filter((entry) => !entry?.deleted), item];
                }
                accepted = next.length <= 5000 && new TextEncoder().encode(JSON.stringify(next)).length <= 1536 * 1024;
                return accepted ? next : existing;
            });
            if (!accepted) return jsonResponse({ success: false, message: '留言墙存储暂满，请稍后重试。' }, 429);
            return jsonResponse({
                success: true,
                message: visibility === 'public' ? '留言已提交，审核通过后会显示在墙上。' : '私密留言已提交，仅站长可见。',
            });
        }

        if (!(await checkRateLimit(env.DB, 'wall_react', ip, 60, 60))) {
            return jsonResponse({ success: false, message: '操作过于频繁，请稍后再试。' }, 429);
        }
        const id = String(body.id || '');
        const emoji = String(body.emoji || '');
        if (!['heart', 'hug', 'sparkles'].includes(emoji)) {
            return jsonResponse({ success: false, message: '不支持的表情类型。' }, 422);
        }
        let target: WallItem | null = null;
        let full = false;
        await updateKind<WallItem[]>(
            env.DB,
            'wall',
            [],
            (list) => {
                target = null;
                full = false;
                const existing = Array.isArray(list) ? list : [];
                const next = existing.map((w) => {
                    if (!w || w.id !== id || w.visibility !== 'public' || w.status !== 'approved' || w.deleted) return w;
                    const votes = { ...(w.votes || {}) };
                    const curArr = Array.isArray(votes[voterKey]) ? [...votes[voterKey]] : [];
                    const idx = curArr.indexOf(emoji);
                    const reactions = { ...(w.reactions || { heart: 0, hug: 0, sparkles: 0 }) };
                    if (idx >= 0) {
                        curArr.splice(idx, 1);
                        reactions[emoji as 'heart' | 'hug' | 'sparkles'] = Math.max(0, Number(reactions[emoji as 'heart' | 'hug' | 'sparkles'] || 0) - 1);
                    } else {
                        if (!votes[voterKey] && Object.keys(votes).length >= 1000) {
                            full = true;
                            return w;
                        }
                        curArr.push(emoji);
                        reactions[emoji as 'heart' | 'hug' | 'sparkles'] = Number(reactions[emoji as 'heart' | 'hug' | 'sparkles'] || 0) + 1;
                    }
                    if (curArr.length) votes[voterKey] = curArr;
                    else delete votes[voterKey];
                    target = { ...w, reactions, votes };
                    return target;
                });
                const bytes = new TextEncoder();
                const size = target ? bytes.encode(JSON.stringify(next)).length : 0;
                if (size > 1536 * 1024 && size >= bytes.encode(JSON.stringify(existing)).length) {
                    full = true;
                    return existing;
                }
                return next;
            },
            false
        );
        if (full) return jsonResponse({ success: false, message: '留言互动存储暂满。' }, 429);
        if (!target) return jsonResponse({ success: false, message: '留言不存在或不可见。' }, 422);
        return jsonResponse({ success: true, data: projectWallPublic(target, voterKey) });
    }

    if (action === 'moderate') {
        const auth = await requireAdminWrite(req, env, String(body.csrf_token || ''));
        if (!auth.ok) return auth.response;
        const id = String(body.id || '');
        if (!id) return jsonResponse({ success: false, message: '缺少留言 ID。' }, 422);
        let errorMsg = '';
        let found = false;
        await updateKind<WallItem[]>(
            env.DB,
            'wall',
            [],
            (list) => {
                found = false;
                errorMsg = '';
                const existing = Array.isArray(list) ? list : [];
                const targetItem = existing.find((w) => w && w.id === id);
                if (!targetItem) return existing;
                found = true;
                if (body.deleted === true) {
                    return existing.filter((w) => w && w.id !== id);
                }
                return existing.map((w) => {
                    if (!w || w.id !== id) return w;
                    const next = { ...w };
                    if (typeof body.status === 'string' && ['pending', 'approved', 'rejected'].includes(body.status)) {
                        if (body.status === 'approved' && w.visibility !== 'public') {
                            errorMsg = '私密留言不允许直接公开上架。';
                            return w;
                        }
                        next.status = body.status as WallItem['status'];
                    }
                    if (typeof body.reply === 'string') next.reply = limitStr(body.reply, 1000);
                    if (typeof body.pinned === 'boolean') next.pinned = body.pinned;
                    if (typeof body.deleted === 'boolean') next.deleted = body.deleted;
                    return next;
                });
            },
            true,
            '审核留言墙前',
            env.MEDIA
        );
        if (!found) return jsonResponse({ success: false, message: '留言不存在。' }, 404);
        if (errorMsg) return jsonResponse({ success: false, message: errorMsg }, 422);
        return jsonResponse({ success: true, message: '留言审核已保存。' });
    }

    return jsonResponse({ success: false, message: 'Unknown action.' }, 400);
}

// ==================== 6. guest-messages.php ====================

interface GuestMsgItem {
    id: string;
    message: string;
    time: string;
    read: boolean;
}

export async function handleGuestMessages(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const action = url.searchParams.get('action') || 'list';
    const tz = getAppTz(env);

    if (action === 'list' && req.method === 'GET') {
        const auth = await requireAdmin(req, env);
        if (!auth.ok) return auth.response;
        const list = await readKind<GuestMsgItem[]>(env.DB, 'guest_messages', []);
        const sorted = (Array.isArray(list) ? [...list] : []).sort((a, b) => String(b?.time || '').localeCompare(String(a?.time || '')));
        return jsonResponse({ success: true, data: sorted });
    }
    if (req.method !== 'POST') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);

    if (action === 'save' && !(await getPublicContent(env)).module_switches.quick_note) {
        return jsonResponse({ success: false, message: '快捷留言暂未开启。' }, 404);
    }
    const body = await readJsonBody(req, 16 * 1024);

    if (action === 'save') {
        try {
            verifyOrigin(req);
        } catch (e) {
            return jsonResponse({ success: false, message: (e as Error).message }, 422);
        }
        const ip = getClientIpAddress(req);
        if (!(await checkRateLimit(env.DB, 'guest_message', ip, 5, 60))) {
            return jsonResponse({ success: false, message: '操作过于频繁，请稍后再试。' }, 429);
        }
        if (body.website != null && (typeof body.website !== 'string' || body.website.trim() !== '')) {
            return jsonResponse({ success: false, message: '提交未通过验证。' }, 422);
        }
        const message = limitStr(body.message || '', 1000);
        if (!message) return jsonResponse({ success: false, message: '留言内容不能为空。' }, 400);
        const item: GuestMsgItem = {
            id: `guest_${randomHex(8)}`,
            message,
            time: formatLocalDateTime(Date.now(), tz),
            read: false,
        };
        let accepted = false;
        await updateKind<GuestMsgItem[]>(env.DB, 'guest_messages', [], (list) => {
            const existing = Array.isArray(list) ? list : [];
            const next = [item, ...existing].slice(0, 500);
            accepted = new TextEncoder().encode(JSON.stringify(next)).length <= 1536 * 1024;
            return accepted ? next : existing;
        });
        if (!accepted) return jsonResponse({ success: false, message: '快捷留言存储暂满，请稍后重试。' }, 429);
        return jsonResponse({ success: true, message: '留言已发送。' });
    }

    const auth = await requireAdminWrite(req, env, String(body.csrf_token || ''));
    if (!auth.ok) return auth.response;
    const id = String(body.id || '').trim();
    if (!id) return jsonResponse({ success: false, message: '缺少留言 ID。' }, 400);

    if (action === 'read') {
        let found = false;
        await updateKind<GuestMsgItem[]>(
            env.DB,
            'guest_messages',
            [],
            (list) => {
                found = false;
                return (Array.isArray(list) ? list : []).map((g) => {
                    if (g && g.id === id) {
                        found = true;
                        return { ...g, read: true };
                    }
                    return g;
                });
            },
            false
        );
        if (!found) return jsonResponse({ success: false, message: '留言不存在。' }, 404);
        return jsonResponse({ success: true, message: '已标记为已读。' });
    }
    if (action === 'delete') {
        let found = false;
        await updateKind<GuestMsgItem[]>(
            env.DB,
            'guest_messages',
            [],
            (list) => {
                found = false;
                return (Array.isArray(list) ? list : []).filter((g) => {
                    if (g && g.id === id) {
                        found = true;
                        return false;
                    }
                    return true;
                });
            },
            false
        );
        if (!found) return jsonResponse({ success: false, message: '留言不存在。' }, 404);
        return jsonResponse({ success: true, message: '留言已删除。' });
    }
    return jsonResponse({ success: false, message: 'Unknown action.' }, 400);
}

// ==================== 7. favorability.php ====================

interface FavRecord {
    username: string;
    score: number;
    update_date: string;
}

export async function handleFavorability(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const tz = getAppTz(env);

    if (req.method === 'GET') {
        const action = url.searchParams.get('action') || 'query';
        const content = await getAdminContent(env);
        const rules = content.favorability_rules || defaultFavorabilityRules();

        if (action === 'query') {
            if (!content.favorability_enabled) {
                return jsonResponse({ success: false, message: '好感度公开查询暂未开启。' }, 403);
            }
            const ip = getClientIpAddress(req);
            if (!(await checkRateLimit(env.DB, 'favorability_query', ip, 30, 60))) {
                return jsonResponse({ success: false, message: '操作过于频繁，请稍后再试。' }, 429);
            }
            const q = favorabilityName(url.searchParams.get('username')).toLowerCase();
            if (!q) return jsonResponse({ success: true, found: false, rules });
            const list = await readKind<FavRecord[]>(env.DB, 'favorability', []);
            const found = (Array.isArray(list) ? list : []).find((f) => f && String(f.username || '').toLowerCase() === q);
            if (!found) return jsonResponse({ success: true, found: false, rules });
            return jsonResponse({
                success: true,
                found: true,
                data: { username: found.username, score: found.score, update_date: found.update_date },
                rules,
            });
        }

        const auth = await requireAdmin(req, env);
        if (!auth.ok) return auth.response;
        if (action === 'rules') return jsonResponse({ success: true, data: rules });
        if (action === 'list') {
            const list = await readKind<FavRecord[]>(env.DB, 'favorability', []);
            return jsonResponse({ success: true, data: Array.isArray(list) ? list : [], rules });
        }
        return jsonResponse({ success: false, message: 'Unknown action.' }, 400);
    }

    if (req.method !== 'POST') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
    const body = await readJsonBody(req, 1024 * 1024);
    const auth = await requireAdminWrite(req, env, String(body.csrf_token || ''));
    if (!auth.ok) return auth.response;

    const action = url.searchParams.get('action') || String(body.action || 'save');
    const today = formatLocalDate(Date.now(), tz);

    if (action === 'save_rules') {
        const cleanRules = sanitizeFavorabilityRules(body.rules && typeof body.rules === 'object' ? body.rules : body);
        await updateKind(env.DB, 'content', {}, (current) => ({ ...current, favorability_rules: cleanRules }), true, '修改好感度寄语前', env.MEDIA);
        return jsonResponse({ success: true, message: '好感度分段寄语已保存。', data: cleanRules });
    }

    if (action === 'batch_delete') {
        const names = (Array.isArray(body.usernames) ? body.usernames : []).slice(0, 500).map((n) => String(n).toLowerCase());
        if (!names.length) return jsonResponse({ success: false, message: '请先选择要删除的记录。' }, 422);
        const targetSet = new Set(names);
        let deleted = 0;
        const updated = await updateKind<FavRecord[]>(
            env.DB,
            'favorability',
            [],
            (list) => {
                deleted = 0;
                return (Array.isArray(list) ? list : []).filter((f) => {
                    if (f && targetSet.has(String(f.username || '').toLowerCase())) {
                        deleted++;
                        return false;
                    }
                    return true;
                });
            },
            true,
            '批量删除好感度记录前',
            env.MEDIA
        );
        return jsonResponse({ success: true, deleted, data: updated });
    }

    if (action === 'batch_update') {
        const names = (Array.isArray(body.usernames) ? body.usernames : []).slice(0, 500).map((n) => String(n).toLowerCase());
        if (!names.length) return jsonResponse({ success: false, message: '请先选择要更新的记录。' }, 422);
        const score = Math.max(-1, Math.min(100, Math.trunc(Number(body.score ?? 60))));
        const date = limitStr(body.update_date || today, 30) || today;
        const targetSet = new Set(names);
        let updatedCount = 0;
        const updated = await updateKind<FavRecord[]>(
            env.DB,
            'favorability',
            [],
            (list) => {
                updatedCount = 0;
                return (Array.isArray(list) ? list : []).map((f) => {
                    if (f && targetSet.has(String(f.username || '').toLowerCase())) {
                        updatedCount++;
                        return { ...f, score, update_date: date };
                    }
                    return f;
                });
            },
            true,
            '批量修改好感度前',
            env.MEDIA
        );
        return jsonResponse({ success: true, updated: updatedCount, data: updated });
    }

    if (action === 'save') {
        const username = favorabilityName(body.username);
        if (!username) return jsonResponse({ success: false, message: '用户名不能为空或超过 100 个字符。' }, 422);
        const score = Math.max(-1, Math.min(100, Math.trunc(Number(body.score ?? 60))));
        const date = limitStr(body.update_date || today, 30) || today;
        const orig = favorabilityName(body.original_username);
        if (!orig && String(body.original_username ?? '').trim()) {
            return jsonResponse({ success: false, message: '原用户名超过 100 个字符。' }, 422);
        }

        let conflict = false;
        const updated = await updateKind<FavRecord[]>(
            env.DB,
            'favorability',
            [],
            (list) => {
                conflict = false;
                const arr = Array.isArray(list) ? [...list] : [];
                const uLower = username.toLowerCase();
                const origLower = orig.toLowerCase();
                const dupIdx = arr.findIndex((f) => String(f?.username || '').toLowerCase() === uLower);
                if (orig) {
                    const origIdx = arr.findIndex((f) => String(f?.username || '').toLowerCase() === origLower);
                    if (dupIdx >= 0 && uLower !== origLower) {
                        conflict = true;
                        return arr;
                    }
                    if (origIdx >= 0) {
                        arr[origIdx] = { username, score, update_date: date };
                        return arr;
                    }
                }
                if (dupIdx >= 0) arr[dupIdx] = { username, score, update_date: date };
                else arr.unshift({ username, score, update_date: date });
                return arr;
            },
            true,
            '保存好感度记录前',
            env.MEDIA
        );
        if (conflict) return jsonResponse({ success: false, message: '目标用户名已存在。' }, 422);
        return jsonResponse({ success: true, data: updated });
    }

    if (action === 'delete') {
        const username = favorabilityName(body.username).toLowerCase();
        let found = false;
        const updated = await updateKind<FavRecord[]>(
            env.DB,
            'favorability',
            [],
            (list) => {
                found = false;
                return (Array.isArray(list) ? list : []).filter((f) => {
                    if (f && String(f.username || '').toLowerCase() === username) {
                        found = true;
                        return false;
                    }
                    return true;
                });
            },
            true,
            '删除好感度记录前',
            env.MEDIA
        );
        if (!found) return jsonResponse({ success: false, message: '记录不存在。' }, 422);
        return jsonResponse({ success: true, data: updated });
    }

    return jsonResponse({ success: false, message: 'Unknown action.' }, 400);
}

// ==================== 8. music-library.php ====================

export async function handleMusicLibrary(req: Request, env: Env): Promise<Response> {
    if (req.method === 'GET') {
        const auth = await requireAdmin(req, env);
        if (!auth.ok) return auth.response;
        return jsonResponse({ success: true, data: await getMusicTracks(env, true) });
    }
    if (req.method !== 'POST') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
    const body = await readJsonBody(req, 256 * 1024);
    const auth = await requireAdminWrite(req, env, String(body.csrf_token || ''));
    if (!auth.ok) return auth.response;

    const targetUrl = safeUrl(body.url, true, false);
    const tracks = await getMusicTracks(env, true);
    if (!targetUrl || !tracks.some((t) => t.url === targetUrl)) {
        return jsonResponse({ success: false, message: '目标歌曲不在当前歌单中。' }, 422);
    }
    const lyrics = limitStr(body.lyrics || '', 30000);
    await updateKind<Record<string, { lyrics: string; updated_at: string }>>(
        env.DB,
        'music',
        {},
        (m) => ({ ...(m || {}), [targetUrl]: { lyrics, updated_at: new Date().toISOString() } }),
        true,
        '保存歌词前',
        env.MEDIA
    );
    return jsonResponse({ success: true, message: '歌词已保存。' });
}

// ==================== 9. netease.php & netease-public.php ====================

interface NeteaseCatalogItem {
    id: string;
    name: string;
    cover: string;
    count: number;
    private: boolean;
    favorite: boolean;
}

interface NeteaseTrackItem {
    id: string;
    provider: 'netease';
    name: string;
    artist: string;
    cover: string;
    url: string;
    link: string;
}

interface NeteaseState {
    endpoint: string;
    revision: string;
    cookie?: string;
    profile?: { id: string; name: string; avatar: string } | null;
    enabled: boolean;
    use_cookie_for_tracks?: boolean;
    selected: string[];
    catalog: NeteaseCatalogItem[];
    tracks: Record<string, { fetched_at: number; playlist: string; tracks: NeteaseTrackItem[]; truncated: boolean }>;
    synced_at?: string;
}

function defaultNeteaseState(): NeteaseState {
    return { endpoint: '', revision: '', cookie: '', profile: null, enabled: false, use_cookie_for_tracks: false, selected: [], catalog: [], tracks: {}, synced_at: '' };
}

function ncSafeMediaUrl(raw: unknown): string {
    const s = String(raw || '').trim();
    if (!s) return '';
    try {
        const u = new URL(s.replace(/^http:\/\//i, 'https://'));
        if (u.protocol === 'https:' && /(?:^|\.)music\.(?:126\.net|163\.com)$/i.test(u.hostname)) {
            return u.toString();
        }
    } catch {}
    return '';
}

function ncAdminView(s: NeteaseState) {
    return {
        endpoint: s.endpoint || '',
        connected: Boolean(s.cookie && s.profile),
        profile: s.profile || null,
        enabled: Boolean(s.enabled),
        use_cookie_for_tracks: Boolean(s.use_cookie_for_tracks),
        selected: Array.isArray(s.selected) ? s.selected : [],
        catalog: Array.isArray(s.catalog) ? s.catalog : [],
        synced_at: s.synced_at || '',
    };
}

const NC_ALLOWED_ROUTES = new Set([
    'login/status',
    'login/qr/key',
    'login/qr/create',
    'login/qr/check',
    'user/playlist',
    'playlist/track/all',
    'song/url/v1',
    'lyric',
]);

async function callNeteaseApi(
    env: Env,
    endpoint: string,
    route: string,
    params: Record<string, string | number | boolean>,
    cookie = ''
): Promise<Record<string, unknown>> {
    if (!NC_ALLOWED_ROUTES.has(route)) throw new Error('不允许的网易云接口路由。');
    const allowPrivate = String(env.ALLOW_PRIVATE_NETEASE_ENDPOINT || '').toLowerCase() === 'true';
    const url = new URL(`${validateExternalUrl(endpoint, allowPrivate)}/${route}`);
    if (url.protocol !== 'https:' && (cookie || route.startsWith('login/qr/'))) {
        throw new Error('网易云账号绑定和凭据请求必须使用 HTTPS。');
    }
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(url.toString(), { headers, redirect: 'manual', signal: AbortSignal.timeout(10000) });
    if (res.status >= 300 && res.status < 400) {
        if (res.body) void res.body.cancel().catch(() => {});
        throw new Error(`出于安全限制，网易云接口不允许重定向 (${res.status})。`);
    }
    if (!res.ok) {
        if (res.body) void res.body.cancel().catch(() => {});
        throw new Error(`网易云服务响应异常 (${res.status})。`);
    }
    let value: unknown;
    try {
        const bytes = await readBoundedBody(res, 6 * 1024 * 1024);
        value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
        throw new Error('网易云服务响应无效、过大或已超时。');
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('网易云服务响应格式无效。');
    return value as Record<string, unknown>;
}

class NeteaseRevisionError extends Error {
    constructor() {
        super('网易云设置已变更，请刷新后重试。');
    }
}

function updateNeteaseRevision(env: Env, prior: NeteaseState, update: (current: NeteaseState) => NeteaseState): Promise<NeteaseState> {
    return updateKind(env.DB, 'netease', defaultNeteaseState(), (current) => {
        if (current.revision !== prior.revision) throw new NeteaseRevisionError();
        return update(current);
    });
}

export async function handleNeteaseAdmin(req: Request, env: Env): Promise<Response> {
    if (req.method === 'GET') {
        const auth = await requireAdmin(req, env);
        if (!auth.ok) return auth.response;
        const st = await readKind<NeteaseState>(env.DB, 'netease', defaultNeteaseState());
        return jsonResponse({ success: true, data: ncAdminView(st) });
    }
    if (req.method !== 'POST') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
    const body = await readJsonBody(req, 16 * 1024);
    const auth = await requireAdminWrite(req, env, String(body.csrf_token || ''));
    if (!auth.ok) return auth.response;

    const action = String(body.action || '');
    const allowPrivate = String(env.ALLOW_PRIVATE_NETEASE_ENDPOINT || '').toLowerCase() === 'true';
    const st = await readKind<NeteaseState>(env.DB, 'netease', defaultNeteaseState());
    const secret = await getAppSecret(env);

    try {
        if (action === 'service') {
            const ep = validateExternalUrl(String(body.endpoint || ''), allowPrivate);
            await callNeteaseApi(env, ep, 'login/status', { timestamp: Date.now() });
            const next = await updateNeteaseRevision(env, st, (current) => ep === current.endpoint
                ? current
                : { ...defaultNeteaseState(), endpoint: ep, revision: randomHex(8) });
            return jsonResponse({ success: true, data: ncAdminView(next), message: '网易云服务地址已保存并校验连通。' });
        }

        if (!st.endpoint) return jsonResponse({ success: false, message: '请先配置并保存网易云 API 服务地址。' }, 422);

        if (action === 'qr_start') {
            const keyRes = await callNeteaseApi(env, st.endpoint, 'login/qr/key', { timestamp: Date.now() });
            const unikey = String((keyRes.data as Record<string, unknown> | undefined)?.unikey || '');
            if (!/^[a-zA-Z0-9_-]{8,160}$/.test(unikey)) throw new Error('未能获取二维码 key。');
            const qrRes = await callNeteaseApi(env, st.endpoint, 'login/qr/create', { key: unikey, qrimg: 1, timestamp: Date.now() });
            const qrImg = String((qrRes.data as Record<string, unknown> | undefined)?.qrimg || '');
            const decoded = qrImg.length <= 150_000 && /^data:image\/png;base64,[a-zA-Z0-9+/=]+$/.test(qrImg)
                ? decodeBase64DataUrl(qrImg) : null;
            if (!decoded || detectImageType(decoded.bytes)?.mime !== 'image/png' || decoded.bytes.length < 33
                || new TextDecoder().decode(decoded.bytes.subarray(12, 16)) !== 'IHDR') {
                throw new Error('未能生成有效的 PNG 扫码登录二维码。');
            }
            const dimensions = new DataView(decoded.bytes.buffer, decoded.bytes.byteOffset, decoded.bytes.byteLength);
            const width = dimensions.getUint32(16);
            const height = dimensions.getUint32(20);
            if (width < 1 || height < 1 || width > 1024 || height > 1024) throw new Error('扫码登录二维码尺寸无效。');

            const qrPayload = b64UrlEncode(JSON.stringify({ k: unikey, exp: Math.floor(Date.now() / 1000) + 180, rev: st.revision }));
            const qrSig = await hmacSha256Hex(`ncqr|${qrPayload}`, secret);
            const secure = isHttpsRequest(req) ? '; Secure' : '';
            return jsonResponse(
                { success: true, data: { image: qrImg, expires_in: 180 }, message: '请使用网易云音乐 App 扫码登录' },
                200,
                { 'Set-Cookie': `LH_NC_QR=${qrPayload}.${qrSig}; Path=/admin/; Max-Age=200; HttpOnly; SameSite=Lax${secure}` }
            );
        }

        if (action === 'qr_check') {
            const rawQr = parseCookies(req).LH_NC_QR || '';
            const dot = rawQr.indexOf('.');
            if (dot <= 0) return jsonResponse({ success: true, data: { status: 'expired' }, message: '二维码已过期，请重新生成。' });
            const p64 = rawQr.slice(0, dot);
            const sig = rawQr.slice(dot + 1);
            if (!timingSafeEqual(sig, await hmacSha256Hex(`ncqr|${p64}`, secret))) {
                return jsonResponse({ success: true, data: { status: 'expired' }, message: '二维码状态无效，请重新生成。' });
            }
            const rawBytes = b64UrlDecodeBytes(p64);
            const qrState = rawBytes ? (JSON.parse(new TextDecoder().decode(rawBytes)) as { k: string; exp: number; rev: string }) : null;
            if (!qrState || qrState.exp <= Math.floor(Date.now() / 1000) || qrState.rev !== st.revision) {
                return jsonResponse({ success: true, data: { status: 'expired' }, message: '二维码已过期，请重新生成。' });
            }

            const chk = await callNeteaseApi(env, st.endpoint, 'login/qr/check', { key: qrState.k, timestamp: Date.now() });
            const code = Number(chk.code || 0);
            if (code === 800) return jsonResponse({ success: true, data: { status: 'expired' }, message: '二维码已过期，请重新生成。' });
            if (code === 801) return jsonResponse({ success: true, data: { status: 'waiting' }, message: '等待手机扫码…' });
            if (code === 802) return jsonResponse({ success: true, data: { status: 'confirm' }, message: '已扫码，请在手机上确认登录…' });
            if (code === 803 && typeof chk.cookie === 'string' && chk.cookie.length > 0 && chk.cookie.length <= 12_000) {
                const cookie = chk.cookie;
                const statusRes = await callNeteaseApi(env, st.endpoint, 'login/status', { timestamp: Date.now() }, cookie);
                const prof = ((statusRes.data as Record<string, unknown> | undefined)?.profile || {}) as Record<string, unknown>;
                const next = await updateNeteaseRevision(env, st, (current) => ({
                    ...defaultNeteaseState(),
                    endpoint: current.endpoint,
                    cookie,
                    profile: {
                        id: String(prof.userId || ''),
                        name: limitStr(prof.nickname || '网易云用户', 60),
                        avatar: ncSafeMediaUrl(prof.avatarUrl),
                    },
                    revision: randomHex(8),
                    synced_at: new Date().toISOString(),
                }));
                return jsonResponse(
                    { success: true, data: { status: 'connected', settings: ncAdminView(next) }, message: '绑定成功！' },
                    200,
                    { 'Set-Cookie': 'LH_NC_QR=; Path=/admin/; Max-Age=0; HttpOnly; SameSite=Lax' }
                );
            }
            return jsonResponse({ success: true, data: { status: 'waiting' }, message: String(chk.message || '等待扫码') });
        }

        if (action === 'refresh') {
            if (!st.cookie) return jsonResponse({ success: false, message: '尚未绑定网易云账号。' }, 422);
            const statusRes = await callNeteaseApi(env, st.endpoint, 'login/status', { timestamp: Date.now() }, st.cookie);
            const prof = ((statusRes.data as Record<string, unknown> | undefined)?.profile || {}) as Record<string, unknown>;
            const uid = String(prof.userId || st.profile?.id || '');
            if (!uid) return jsonResponse({ success: false, message: '登录状态已失效，请重新扫码。' }, 422);

            const plRes = await callNeteaseApi(env, st.endpoint, 'user/playlist', { uid, limit: 1000, offset: 0, timestamp: Date.now() }, st.cookie);
            const rawList = Array.isArray(plRes.playlist) ? plRes.playlist : [];
            const catalog: NeteaseCatalogItem[] = rawList.slice(0, 1000).map((pl: Record<string, unknown>, idx: number) => ({
                id: String(pl.id || ''),
                name: limitStr(pl.name || '未命名歌单', 100),
                cover: ncSafeMediaUrl(pl.coverImgUrl),
                count: Number(pl.trackCount || 0),
                private: Number(pl.privacy || 0) !== 0,
                favorite: idx === 0 && Number(pl.specialType || 0) === 5,
            }));
            const validIds = new Set(catalog.filter((c) => !c.private).map((c) => c.id));
            const next = await updateNeteaseRevision(env, st, (current) => ({
                ...current,
                profile: { id: uid, name: limitStr(prof.nickname || '网易云用户', 60), avatar: ncSafeMediaUrl(prof.avatarUrl) },
                catalog,
                selected: (current.selected || []).filter((id) => validIds.has(id)),
                tracks: {},
                revision: randomHex(8),
                synced_at: new Date().toISOString(),
            }));
            return jsonResponse({ success: true, data: ncAdminView(next), message: `已同步 ${catalog.length} 个歌单。` });
        }

        if (action === 'publish') {
            const enabled = Boolean(body.enabled);
            const catMap = new Map((st.catalog || []).map((c) => [c.id, c]));
            const selected = (Array.isArray(body.selected) ? body.selected : [])
                .slice(0, 50)
                .map(String)
                .filter((id) => {
                    const c = catMap.get(id);
                    return Boolean(c && !c.private);
                });
            if (enabled) {
                const content = await getAdminContent(env);
                if (!content.music_player.enabled) {
                    return jsonResponse({ success: false, message: '请先在音乐配置中启用播放器。' }, 422);
                }
                if (!st.cookie) return jsonResponse({ success: false, message: '请先扫码绑定网易云账号。' }, 422);
                if (!selected.length) return jsonResponse({ success: false, message: '请至少勾选 1 个公开歌单。' }, 422);
            }
            const useCookieForTracks = typeof body.use_cookie_for_tracks === 'boolean'
                ? body.use_cookie_for_tracks
                : Boolean(st.use_cookie_for_tracks);
            const next = await updateNeteaseRevision(env, st, (current) => ({
                ...current, enabled, use_cookie_for_tracks: useCookieForTracks, selected, tracks: {}, revision: randomHex(8),
            }));
            return jsonResponse({ success: true, data: ncAdminView(next), message: '网易云歌单展示设置已保存。' });
        }

        if (action === 'disconnect') {
            const next = await updateNeteaseRevision(env, st, (current) => ({
                ...defaultNeteaseState(), endpoint: current.endpoint, revision: randomHex(8),
            }));
            return jsonResponse({ success: true, data: ncAdminView(next), message: '已解除网易云绑定。' });
        }

        return jsonResponse({ success: false, message: 'Unknown action.' }, 400);
    } catch (e) {
        return jsonResponse({ success: false, message: (e as Error).message || '网易云服务调用失败。' }, e instanceof NeteaseRevisionError ? 409 : 503);
    }
}

export async function handleNeteasePublic(req: Request, env: Env): Promise<Response> {
    if (req.method !== 'GET') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
    const url = new URL(req.url);
    const action = url.searchParams.get('action') || 'catalog';
    const content = await getPublicContent(env);
    const st = await readKind<NeteaseState>(env.DB, 'netease', defaultNeteaseState());
    const catMap = new Map((st.catalog || []).map((c) => [c.id, c]));
    const selectedPub = (st.selected || []).filter((id) => {
        const c = catMap.get(id);
        return Boolean(c && !c.private);
    });
    const available = Boolean(content.music_player.enabled && st.enabled && st.cookie && selectedPub.length > 0 && st.endpoint);

    if (action === 'catalog') {
        if (!available) return jsonResponse({ success: true, data: { enabled: false, playlists: [] } });
        const playlists = selectedPub.map((id) => {
            const c = catMap.get(id)!;
            return { id: c.id, name: c.favorite ? '我喜欢的音乐' : c.name, count: c.count };
        });
        return jsonResponse({ success: true, data: { enabled: true, playlists } });
    }

    if (!available) return jsonResponse({ success: false, message: '网易云歌单未开启。' }, 404);
    const ip = getClientIpAddress(req);

    if (action === 'playlist') {
        const id = url.searchParams.get('id') || '';
        if (!/^\d+$/.test(id) || !selectedPub.includes(id)) {
            return jsonResponse({ success: false, message: '歌单不存在或未公开。' }, 404);
        }
        const nowSec = Math.floor(Date.now() / 1000);
        const cached = st.tracks?.[id];
        if (cached && nowSec - cached.fetched_at < 900) {
            return jsonResponse({ success: true, data: { playlist: cached.playlist, tracks: cached.tracks, truncated: cached.truncated } });
        }
        if (!(await checkRateLimit(env.DB, 'netease_upstream', ip, 45, 60))) {
            if (cached) return jsonResponse({ success: true, data: { playlist: cached.playlist, tracks: cached.tracks, truncated: cached.truncated, stale: true } });
            return jsonResponse({ success: false, message: '请求过于频繁。' }, 429);
        }
        try {
            const res = await callNeteaseApi(env, st.endpoint, 'playlist/track/all', { id, limit: 200, offset: 0 }, st.cookie || '');
            const songs = Array.isArray(res.songs) ? res.songs : [];
            const tracks: NeteaseTrackItem[] = songs.slice(0, 200).map((s: Record<string, unknown>) => {
                const sid = String(s.id || '');
                const artists = Array.isArray(s.ar) ? s.ar.map((a: Record<string, unknown>) => String(a?.name || '')).filter(Boolean).join(' / ') : '未知歌手';
                const cover = ncSafeMediaUrl((s.al as Record<string, unknown> | undefined)?.picUrl);
                return {
                    id: sid,
                    provider: 'netease',
                    name: String(s.name || '未知歌曲'),
                    artist: artists || '未知歌手',
                    cover,
                    url: `admin/netease-public.php?action=track&id=${encodeURIComponent(sid)}`,
                    link: `https://music.163.com/#/song?id=${encodeURIComponent(sid)}`,
                };
            });
            const plName = catMap.get(id)?.favorite ? '我喜欢的音乐' : (catMap.get(id)?.name || '歌单');
            const entry = { fetched_at: nowSec, playlist: plName, tracks, truncated: songs.length >= 200 };
            await updateNeteaseRevision(env, st, (prev) => ({
                ...prev,
                tracks: { ...(prev.tracks || {}), [id]: entry },
            }));
            return jsonResponse({ success: true, data: { playlist: entry.playlist, tracks: entry.tracks, truncated: entry.truncated } });
        } catch (e) {
            const latest = await readKind<NeteaseState>(env.DB, 'netease', defaultNeteaseState());
            if (e instanceof NeteaseRevisionError || latest.revision !== st.revision) {
                return jsonResponse({ success: false, message: '网易云设置已变更，请刷新后重试。' }, 409);
            }
            if (cached) {
                return jsonResponse({ success: true, data: { playlist: cached.playlist, tracks: cached.tracks, truncated: cached.truncated, stale: true } });
            }
            return jsonResponse({ success: false, message: (e as Error).message }, 503);
        }
    }

    if (action === 'track') {
        const id = url.searchParams.get('id') || '';
        if (!/^\d+$/.test(id)) return jsonResponse({ success: false, message: '歌曲 ID 无效。' }, 404);
        const isAllowedTrack = selectedPub.some((pid) => st.tracks?.[pid]?.tracks?.some((t) => t.id === id));
        if (!isAllowedTrack) return jsonResponse({ success: false, message: '歌曲不在已公开歌单中。' }, 404);
        if (!(await checkRateLimit(env.DB, 'netease_upstream', ip, 60, 60))) {
            return jsonResponse({ success: false, message: '请求过于频繁。' }, 429);
        }
        try {
            const trackCookie = st.use_cookie_for_tracks === true ? (st.cookie || '') : '';
            const [uRes, lRes] = await Promise.all([
                callNeteaseApi(env, st.endpoint, 'song/url/v1', { id, level: 'standard', unblock: 'false' }, trackCookie),
                callNeteaseApi(env, st.endpoint, 'lyric', { id }).catch(() => null),
            ]);
            const latest = await readKind<NeteaseState>(env.DB, 'netease', defaultNeteaseState());
            if (latest.revision !== st.revision) {
                return jsonResponse({ success: false, message: '网易云设置已变更，请刷新后重试。' }, 409);
            }
            const uItem = Array.isArray(uRes.data) ? (uRes.data[0] as Record<string, unknown> | undefined) : undefined;
            const songUrl = ncSafeMediaUrl(uItem?.url);
            if (!songUrl) {
                return jsonResponse({
                    success: false,
                    code: 'TRACK_UNAVAILABLE',
                    message: '该曲目暂不提供可播直链（可能需 VIP 或无版权）。',
                }, 422);
            }
            const lyrics = String((lRes?.lrc as Record<string, unknown> | undefined)?.lyric || '');
            const trial = Boolean(uItem?.freeTrialInfo);
            return jsonResponse({ success: true, data: { url: songUrl, lyrics, trial } });
        } catch (e) {
            return jsonResponse({ success: false, message: (e as Error).message }, 503);
        }
    }

    return jsonResponse({ success: false, message: 'Unknown action.' }, 400);
}

// ==================== 10. content-history.php ====================

export async function handleContentHistory(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const action = url.searchParams.get('action') || 'list';

    if (req.method === 'GET') {
        const auth = await requireAdmin(req, env);
        if (!auth.ok) return auth.response;

        if (action === 'list') {
            return jsonResponse({
                success: true,
                data: await listHistory(env.DB),
                storage: { temporary: false, message: '' },
            });
        }
        const id = url.searchParams.get('id') || '';
        const entry = await getHistoryEntry(env, id);
        if (!entry) return jsonResponse({ success: false, message: '快照不存在或参数无效。' }, 404);

        if (action === 'download') {
            return new Response(JSON.stringify(entry, null, 2), {
                status: 200,
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Content-Disposition': `attachment; filename="${entry.id}.json"`,
                    'Cache-Control': 'no-store, max-age=0',
                    'X-Content-Type-Options': 'nosniff',
                },
            });
        }
        if (action === 'preview') {
            const current = await readKind<unknown>(env.DB, entry.kind, {});
            const deltaSnap = entry.kind === 'posts' && isPostsDeltaSnapshot(entry.data) ? entry.data : null;
            const isDelta = Boolean(deltaSnap);
            const snapPayload = deltaSnap ? deltaSnap.posts : entry.data;
            const countEntries = (v: unknown) => (Array.isArray(v) ? v.length : (v && typeof v === 'object' ? Object.keys(v).length : 0));
            const titles = Array.isArray(snapPayload)
                ? snapPayload
                      .slice(0, 20)
                      .map((x: Record<string, unknown>) => String(x?.title || x?.name || x?.username || x?.message || x?.id || '').slice(0, 80))
                      .filter(Boolean)
                : [];
            return jsonResponse({
                success: true,
                data: {
                    id: entry.id,
                    kind: entry.kind,
                    created_at: entry.created_at,
                    label: entry.label,
                    entries: countEntries(snapPayload),
                    current_entries: countEntries(current),
                    summary: `${entry.kind}${isDelta ? ' 增量' : ''} (${countEntries(snapPayload)} 项)`,
                    current_summary: `${entry.kind} (${countEntries(current)} 项)`,
                    titles,
                },
            });
        }
        return jsonResponse({ success: false, message: 'Unknown action.' }, 400);
    }

    if (req.method !== 'POST') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
    const body = await req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const auth = await requireAdminWrite(req, env, String(body.csrf_token || ''));
    if (!auth.ok) return auth.response;

    if (action === 'checkpoint') {
        const checkpoint = await createCheckpoint(env, '手动保存检查点');
        const { created, unchanged, skipped } = checkpoint;
        const message = skipped.length
            ? `已保存 ${created.length} 项，${unchanged.length} 项无变化。${skipped.map(k => k === 'posts' ? '文章' : k).join('、')}超过 20 MiB，本次未创建检查点。`
            : created.length ? `已保存 ${created.length} 项变更检查点。` : '当前各板块均与最新快照一致，无需重复保存。';
        return jsonResponse({ success: !skipped.length, data: created, checkpoint, message });
    }
    if (action === 'restore') {
        const id = String(body.id || '');
        const entry = await getHistoryEntry(env, id);
        if (!entry || !(ALLOWED_SNAPSHOT_KINDS as readonly string[]).includes(entry.kind)) {
            return jsonResponse({ success: false, message: '目标快照不存在。' }, 404);
        }
        const sum = await sha256Hex(JSON.stringify(entry.data));
        if (!timingSafeEqual(sum, entry.checksum)) {
            return jsonResponse({ success: false, message: '快照校验失败，无法恢复。' }, 422);
        }
        const deltaSnap = entry.kind === 'posts' && isPostsDeltaSnapshot(entry.data) ? entry.data : null;
        const isDelta = Boolean(deltaSnap);
        let sanitized: unknown;
        try {
            sanitized = sanitizeRestoredKind(entry.kind, deltaSnap ? deltaSnap.posts : entry.data);
        } catch (error) {
            return jsonResponse({ success: false, message: (error as Error).message }, 422);
        }
        if (entry.kind === 'posts') {
            if (isDelta) {
                await mergeRestoredPosts(env, sanitized as PostItem[], '恢复增量快照前');
            } else {
                await replaceAllPosts(env, sanitized as PostItem[], '恢复历史版本前');
            }
        } else {
            await updateKind<unknown>(env.DB, entry.kind, null, () => sanitized, true, '恢复历史版本前', env.MEDIA);
        }
        return jsonResponse({
            success: true,
            message: isDelta ? '增量文章快照已合并恢复（原有其余文章已保留）。' : '版本已恢复，恢复前的内容已自动保留为快照。',
        });
    }
    return jsonResponse({ success: false, message: 'Unknown action.' }, 400);
}

// ==================== 11. private-media.php & img.php ====================

const EXT_TO_MIME: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
};

export async function handlePrivateMedia(req: Request, env: Env): Promise<Response> {
    if (req.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
    const auth = await requireAdmin(req, env);
    if (!auth.ok) return new Response('Unauthorized', { status: 401 });
    const file = new URL(req.url).searchParams.get('file') || '';
    const m = /^msg_[a-f0-9]+\.(jpe?g|png|gif|webp)$/i.exec(file);
    if (!m) return new Response('Not Found', { status: 404 });
    const obj = await env.MEDIA.get(`private/msg_images/${file}`);
    if (!obj) return new Response('Not Found', { status: 404 });
    const mime = obj.httpMetadata?.contentType || EXT_TO_MIME[m[1].toLowerCase()] || 'application/octet-stream';
    return new Response(obj.body, {
        status: 200,
        headers: {
            'Content-Type': mime,
            'Cache-Control': 'private, no-store, max-age=0',
            'X-Content-Type-Options': 'nosniff',
        },
    });
}

export async function handleSignedImgProxy(req: Request, env: Env): Promise<Response> {
    if (req.method !== 'GET') return new Response('Method Not Allowed', { status: 405 });
    const t = new URL(req.url).searchParams.get('t') || '';
    const dot = t.indexOf('.');
    if (dot <= 0) return new Response('Not Found', { status: 404 });
    const p64 = t.slice(0, dot);
    const sig64 = t.slice(dot + 1);
    const sigBytes = b64UrlDecodeBytes(sig64);
    if (!sigBytes) return new Response('Not Found', { status: 404 });
    const expectedRaw = await hmacSha256Raw(p64, await getAppSecret(env));
    if (sigBytes.length !== expectedRaw.length || !timingSafeEqual(b64UrlEncode(sigBytes), b64UrlEncode(expectedRaw))) {
        return new Response('Not Found', { status: 404 });
    }
    const payloadBytes = b64UrlDecodeBytes(p64);
    if (!payloadBytes) return new Response('Not Found', { status: 404 });
    let payload: { path?: string; exp?: number };
    try {
        payload = JSON.parse(new TextDecoder().decode(payloadBytes));
    } catch {
        return new Response('Not Found', { status: 404 });
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const rel = String(payload.path || '');
    const exp = Number(payload.exp || 0);
    const m = /^(uploads|assets)\/[a-zA-Z0-9._/-]+\.(jpe?g|png|gif|webp)$/i.exec(rel);
    if (!m || rel.includes('..') || exp <= nowSec) {
        return new Response('Not Found', { status: 404 });
    }

    const maxAge = Math.min(86400, exp - nowSec);
    if (m[1] === 'assets') {
        const assetUrl = new URL(`/${rel}`, req.url);
        const assetRes = await env.ASSETS.fetch(assetUrl.toString());
        if (!assetRes.ok) return new Response('Not Found', { status: 404 });
        const headers = new Headers(assetRes.headers);
        headers.set('Cache-Control', `public, max-age=${maxAge}, immutable`);
        headers.set('X-Content-Type-Options', 'nosniff');
        return new Response(assetRes.body, { status: 200, headers });
    }

    const obj = await env.MEDIA.get(rel);
    if (!obj) return new Response('Not Found', { status: 404 });
    const etag = `"${obj.httpEtag.replace(/"/g, '')}"`;
    if (req.headers.get('If-None-Match') === etag) {
        return new Response(null, { status: 304, headers: { ETag: etag } });
    }
    const mime = obj.httpMetadata?.contentType || EXT_TO_MIME[m[2].toLowerCase()] || 'application/octet-stream';
    return new Response(obj.body, {
        status: 200,
        headers: {
            'Content-Type': mime,
            'Cache-Control': `public, max-age=${maxAge}, immutable`,
            ETag: etag,
            'X-Content-Type-Options': 'nosniff',
        },
    });
}
