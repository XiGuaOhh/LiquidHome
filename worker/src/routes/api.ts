import { AdminConfig, ALLOWED_SNAPSHOT_KINDS, BACKUP_KINDS, Env, LH_APP_VERSION } from '../types';
import {
    batchDeletePosts,
    batchUpdatePostsStatus,
    checkRateLimit,
    cleanupOrphanedContentMedia,
    deleteBackup,
    deletePostById,
    exportFullBackup,
    getAppSecret,
    getBackupPayload,
    getPostById,
    insertSnapshot,
    listBackups,
    logOperation,
    readKind,
    snapshotKindBeforeRestore,
    purgeHistoryObjects,
    togglePostPin,
    updateKind,
    upsertPost,
    writeKind,
    writeKindsAtomic,
} from '../db';
import {
    createSessionCookieHeader,
    getClientIpAddress,
    hashPassword,
    requireAdmin,
    requireAdminWrite,
    verifyPassword,
} from '../auth';
import {
    applyContentSettings,
    getAdminContent,
    getPublicContent,
    normalizeContent,
    PostItem,
    sanitizeVrcSettings,
} from '../content';
import { getMailConfig, isMailReady, sendMail } from '../mail';
import {
    BodyReadError,
    decodeBase64DataUrl,
    detectImageType,
    formatLocalDate,
    formatLocalDateTime,
    getAppTz,
    hmacSha256Hex,
    jsonResponse,
    limitStr,
    randomHex,
    postMediaUrl,
    readFormBody,
    readJsonBody,
    safeUrl,
    sanitizeHtml,
    sha256Hex,
    stripImageMetadata,
    timingSafeEqual,
    verifyOrigin,
} from '../security';
import { markdownSource, postTags, sanitizeRestoredKind } from '../restore';
import { buildVrcPublicStatus, getVrcIngestSecret, VrcStoredState } from './vrc';

interface MsgItem {
    id: string;
    name: string;
    contact: string;
    message: string;
    image: string;
    time: string;
    read: boolean;
    reply: string;
    reply_time: string;
    public_reply: boolean;
}

interface VisitStatsDay {
    pv?: number;
    uv_hashes?: string[];
    uv_count?: number;
}

function uniqueVisitors(record: VisitStatsDay | undefined): number {
    return record?.uv_count ?? (Array.isArray(record?.uv_hashes) ? record.uv_hashes.length : 0);
}

export async function handleApiRoute(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const ct = (req.headers.get('Content-Type') || '').toLowerCase();
    let formData: FormData | null = null;
    let jsonBody: Record<string, unknown> | null = null;

    let action = url.searchParams.get('action') || '';
    if (req.method === 'POST') {
        try {
            if (ct.includes('multipart/form-data') || ct.includes('application/x-www-form-urlencoded')) {
                const auth = await requireAdmin(req, env);
                if (!auth.ok) return auth.response;
                formData = await readFormBody(req, 21 * 1024 * 1024);
                if (!action) action = String(formData.get('action') || '');
            } else {
                jsonBody = await readJsonBody(req, action === 'track_visit' ? 1024 : 3 * 1024 * 1024);
                if (!action && typeof jsonBody.action === 'string') action = jsonBody.action;
            }
        } catch (error) {
            if (error instanceof BodyReadError) return jsonResponse({ success: false, message: error.message }, error.status);
            throw error;
        }
    }

    const tz = getAppTz(env);
    const ip = getClientIpAddress(req);

    // 1. 公开只读 / 写入接口
    if (action === 'get_content') {
        if (req.method !== 'GET') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
        return jsonResponse({ success: true, data: await getPublicContent(env) });
    }

    if (action === 'get_replies') {
        if (req.method !== 'GET') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
        if (!(await getPublicContent(env)).module_switches.contact) {
            return jsonResponse({ success: false, message: '联系功能暂未开启。' }, 404);
        }
        const msgs = await readKind<MsgItem[]>(env.DB, 'messages', []);
        const replies = (Array.isArray(msgs) ? msgs : [])
            .filter((m) => m && m.reply && m.public_reply)
            .slice(0, 30)
            .map((m) => ({
                id: String(m.id || ''),
                name: '站长精选回复',
                message_preview: '',
                reply_preview: limitStr(m.reply, 300),
                reply_time: String(m.reply_time || ''),
            }));
        return jsonResponse({ success: true, data: replies });
    }

    if (action === 'track_visit') {
        if (req.method !== 'POST') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
        if (!(await checkRateLimit(env.DB, 'track_visit', ip, 60, 60))) {
            return jsonResponse({ success: false, message: '操作过于频繁，请稍后再试。' }, 429);
        }
        const today = formatLocalDate(Date.now(), tz);
        const ua = (req.headers.get('User-Agent') || '').slice(0, 120);
        const secret = await getAppSecret(env);
        const visitorHash = await hmacSha256Hex(`${today}|${ip}|${ua}`, secret);
        const keepAfter = formatLocalDate(Date.now() - 90 * 86400 * 1000, tz);

        await updateKind<Record<string, VisitStatsDay>>(
            env.DB,
            'stats',
            {},
            (stats) => {
                const next: Record<string, VisitStatsDay> = {};
                for (const [d, v] of Object.entries(stats || {})) {
                    if (d >= keepAfter && d < today && v && typeof v === 'object') {
                        next[d] = { pv: Number(v.pv || 0), uv_count: uniqueVisitors(v) };
                    }
                }
                const dayRec = stats?.[today];
                const hashes = Array.isArray(dayRec?.uv_hashes) ? [...dayRec.uv_hashes] : [];
                const previous = hashes.length;
                if (hashes.length < 15_000 && !hashes.includes(visitorHash)) {
                    hashes.push(visitorHash);
                }
                next[today] = { pv: Number(dayRec?.pv || 0) + 1, uv_hashes: hashes, uv_count: uniqueVisitors(dayRec) + hashes.length - previous };
                return next;
            },
            false
        );
        return jsonResponse({ success: true });
    }

    if (action === 'save_message') {
        if (req.method !== 'POST') return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
        if (!(await getPublicContent(env)).module_switches.contact) {
            return jsonResponse({ success: false, message: '联系功能暂未开启。' }, 404);
        }
        try {
            verifyOrigin(req);
        } catch (e) {
            return jsonResponse({ success: false, message: (e as Error).message }, 422);
        }
        if (!(await checkRateLimit(env.DB, 'save_message', ip, 6, 120))) {
            return jsonResponse({ success: false, message: '操作过于频繁，请稍后再试。' }, 429);
        }
        const b = jsonBody || {};
        if (String(b.website || '').trim() !== '') {
            return jsonResponse({ success: false, message: '发送失败。' }, 422);
        }
        const message = limitStr(b.message || '', 2000);
        if (!message) {
            return jsonResponse({ success: false, message: '留言内容不能为空。' }, 422);
        }
        const name = limitStr(b.name || '', 50) || '匿名访客';
        const contact = limitStr(b.email || b.contact || '', 254);

        let imageFile = '';
        if (typeof b.image === 'string' && b.image.trim()) {
            const decoded = decodeBase64DataUrl(b.image);
            if (!decoded || decoded.bytes.length > 2 * 1024 * 1024) {
                return jsonResponse({ success: false, message: '图片格式无效或超过 2MB 限制。' }, 422);
            }
            const detected = detectImageType(decoded.bytes);
            if (!detected) {
                return jsonResponse({ success: false, message: '仅支持 JPG/PNG/GIF/WebP 图片。' }, 422);
            }
            const listed = await env.MEDIA.list({ prefix: 'private/msg_images/' });
            if (listed.objects.length >= 300) {
                return jsonResponse({ success: false, message: '站内图片缓存已达上限，请直接发送文字或稍后再试。' }, 429);
            }
            const cleanBytes = stripImageMetadata(decoded.bytes, detected.mime);
            imageFile = `msg_${randomHex(8)}.${detected.ext}`;
            await env.MEDIA.put(`private/msg_images/${imageFile}`, cleanBytes, {
                httpMetadata: { contentType: detected.mime },
            });
        }

        const item: MsgItem = {
            id: `msg_${randomHex(8)}`,
            name,
            contact,
            message,
            image: imageFile,
            time: formatLocalDateTime(Date.now(), tz),
            read: false,
            reply: '',
            reply_time: '',
            public_reply: false,
        };

        let droppedImages: string[] = [];
        let accepted = false;
        try {
            await updateKind<MsgItem[]>(env.DB, 'messages', [], (list) => {
                const existing = Array.isArray(list) ? list : [];
                const next = [item, ...existing].slice(0, 1000);
                const imagesWithinLimit = !imageFile || next.filter((message) => message?.image).length <= 300;
                accepted = imagesWithinLimit && new TextEncoder().encode(JSON.stringify(next)).length <= 1536 * 1024;
                droppedImages = accepted ? existing.slice(999).map((old) => old?.image).filter(Boolean) : [];
                return accepted ? next : existing;
            });
        } catch (error) {
            if (imageFile) await env.MEDIA.delete(`private/msg_images/${imageFile}`).catch(() => {});
            throw error;
        }
        if (!accepted) {
            if (imageFile) await env.MEDIA.delete(`private/msg_images/${imageFile}`);
            return jsonResponse({ success: false, message: '私信存储暂满，请稍后重试。' }, 429);
        }
        for (const f of droppedImages) {
            if (/^msg_[a-f0-9]+\.(?:jpe?g|png|gif|webp)$/i.test(f)) {
                await env.MEDIA.delete(`private/msg_images/${f}`);
            }
        }
        return jsonResponse({ success: true, message: '消息已发送，感谢你的联系！' });
    }

    // 2. 管理员只读 GET 接口
    const adminGetActions = new Set([
        'get_overview',
        'get_admin_content',
        'get_stats',
        'get_all_posts',
        'get_post',
        'get_messages',
        'get_smtp',
        'get_operation_logs',
        'get_vrc_admin',
        'list_backups',
        'download_backup',
    ]);

    if (req.method === 'GET') {
        if (!adminGetActions.has(action)) {
            return jsonResponse({ success: false, message: 'Unknown action.' }, 400);
        }
        const auth = await requireAdmin(req, env);
        if (!auth.ok) return auth.response;

        if (action === 'get_overview') {
            const [stats, posts, photos, wall, guest, msgs, vrcSecret] = await Promise.all([
                readKind<Record<string, VisitStatsDay>>(env.DB, 'stats', {}),
                readKind<PostItem[]>(env.DB, 'posts', []),
                readKind<unknown[]>(env.DB, 'photos', []),
                readKind<Array<{ status?: string; deleted?: boolean }>>(env.DB, 'wall', []),
                readKind<Array<{ read?: boolean }>>(env.DB, 'guest_messages', []),
                readKind<MsgItem[]>(env.DB, 'messages', []),
                getVrcIngestSecret(env),
            ]);
            const todayKey = formatLocalDate(Date.now(), tz);
            let totalPv = 0;
            let totalUv = 0;
            for (const v of Object.values(stats || {})) {
                totalPv += Number(v?.pv || 0);
                totalUv += uniqueVisitors(v);
            }
            const todayRec = stats?.[todayKey] || { pv: 0, uv_hashes: [] };
            const series14d: Array<{ date: string; pv: number; uv: number }> = [];
            for (let d = 13; d >= 0; d--) {
                const dk = formatLocalDate(Date.now() - d * 86400 * 1000, tz);
                const r = stats?.[dk] || { pv: 0, uv_hashes: [] };
                series14d.push({
                    date: dk,
                    pv: Number(r.pv || 0),
                    uv: uniqueVisitors(r),
                });
            }
            return jsonResponse({
                success: true,
                data: {
                    today_pv: Number(todayRec.pv || 0),
                    today_uv: uniqueVisitors(todayRec),
                    total_pv: totalPv,
                    total_uv: totalUv,
                    series_14d: series14d,
                    counts: {
                        posts: Array.isArray(posts) ? posts.length : 0,
                        albums: Array.isArray(photos) ? photos.length : 0,
                        pending_wall: (Array.isArray(wall) ? wall : []).filter((w) => w && w.status === 'pending' && !w.deleted).length,
                        unread_guest: (Array.isArray(guest) ? guest : []).filter((g) => g && !g.read).length,
                        unread_msg: (Array.isArray(msgs) ? msgs : []).filter((m) => m && !m.read).length,
                    },
                    env: {
                        runtime: 'cloudflare',
                        php_version: 'Workers Edge Runtime',
                        app_version: LH_APP_VERSION,
                        storage_driver: 'cloudflare-d1',
                        gd_enabled: true,
                        webp_enabled: true,
                        openssl_enabled: true,
                        mbstring_enabled: true,
                        fileinfo_enabled: true,
                        storage_writable: true,
                        uploads_writable: true,
                        storage_isolated: true,
                        upload_max_bytes: 12 * 1024 * 1024,
                        post_max_bytes: 32 * 1024 * 1024,
                        upload_max_label: '12 MB',
                        max_file_uploads: 30,
                    },
                    vrc_secret_configured: vrcSecret.length >= 32,
                },
            });
        }

        if (action === 'get_admin_content') {
            return jsonResponse({ success: true, data: await getAdminContent(env) });
        }

        if (action === 'get_stats') {
            const stats = await readKind<Record<string, VisitStatsDay>>(env.DB, 'stats', {});
            const arr = Object.entries(stats || {})
                .map(([date, v]) => ({
                    date,
                    pv: Number(v?.pv || 0),
                    uv: uniqueVisitors(v),
                }))
                .sort((a, b) => a.date.localeCompare(b.date));
            return jsonResponse({ success: true, data: arr });
        }

        if (action === 'get_all_posts') {
            const posts = await readKind<PostItem[]>(env.DB, 'posts', []);
            const sorted = (Array.isArray(posts) ? [...posts] : []).sort((a, b) => {
                const pinDiff = (b?.pinned ? 1 : 0) - (a?.pinned ? 1 : 0);
                if (pinDiff !== 0) return pinDiff;
                return String(b?.created_at || '').localeCompare(String(a?.created_at || ''));
            });
            return jsonResponse({ success: true, data: sorted });
        }

        if (action === 'get_post') {
            const id = url.searchParams.get('id') || '';
            const found = await getPostById(env.DB, id);
            if (!found) return jsonResponse({ success: false, message: '帖子不存在。' }, 404);
            return jsonResponse({ success: true, data: found });
        }

        if (action === 'get_messages') {
            const msgs = await readKind<MsgItem[]>(env.DB, 'messages', []);
            return jsonResponse({ success: true, data: Array.isArray(msgs) ? msgs : [] });
        }

        if (action === 'get_smtp') {
            const mail = getMailConfig(env, auth.session.admin);
            return jsonResponse({
                success: true,
                data: {
                    runtime: 'cloudflare',
                    provider: 'resend',
                    enabled: mail.enabled,
                    host: 'api.resend.com',
                    port: 443,
                    encryption: 'https',
                    username: '',
                    from_name: mail.fromName,
                    from_email: mail.fromEmail,
                    has_password: mail.hasPassword,
                },
            });
        }

        if (action === 'get_operation_logs') {
            const logs = await readKind<unknown[]>(env.DB, 'operation_logs', []);
            return jsonResponse({ success: true, data: Array.isArray(logs) ? logs : [] });
        }

        if (action === 'get_vrc_admin') {
            const [content, vrcState, favList, vrcSecret] = await Promise.all([
                getAdminContent(env),
                readKind<VrcStoredState | null>(env.DB, 'vrc_status', null),
                readKind<Array<{ username?: string }>>(env.DB, 'favorability', []),
                getVrcIngestSecret(env),
            ]);
            const knownNames = new Set((Array.isArray(favList) ? favList : []).map((f) => String(f?.username || '').toLowerCase()));
            const rawPending = Array.isArray(vrcState?._pending_friends) ? vrcState!._pending_friends! : [];
            const pending = rawPending.filter((p) => p?.display_name && !knownNames.has(p.display_name.toLowerCase()));
            const mailCfg = getMailConfig(env, auth.session.admin);
            return jsonResponse({
                success: true,
                data: {
                    vrc_public: content.vrc_public,
                    vrc_settings: content.vrc_settings,
                    status: buildVrcPublicStatus(vrcState, content.vrc_settings, tz, vrcSecret.length >= 32),
                    updated_at: vrcState?.updated_at || '',
                    alert_state: vrcState?._alert_state || { active: false, type: '', message: '', at: '' },
                    pending_friends: pending,
                    ignored_count: Array.isArray(vrcState?._ignored_friends) ? vrcState!._ignored_friends!.length : 0,
                    secret_configured: vrcSecret.length >= 32,
                    smtp_ready: isMailReady(mailCfg),
                },
            });
        }

        if (action === 'list_backups') {
            return jsonResponse({ success: true, data: await listBackups(env.DB) });
        }

        if (action === 'download_backup') {
            const file = url.searchParams.get('file') || '';
            if (!/^backup_\d{8}_\d{6}_[a-f0-9]{8}\.json$/.test(file)) {
                return jsonResponse({ success: false, message: '备份文件名格式无效。' }, 400);
            }
            const payload = await getBackupPayload(env, file);
            if (!payload) return jsonResponse({ success: false, message: '备份文件不存在。' }, 404);
            return new Response(payload, {
                status: 200,
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    'Content-Disposition': `attachment; filename="${file}"`,
                    'Cache-Control': 'no-store, max-age=0',
                    'X-Content-Type-Options': 'nosniff',
                },
            });
        }
    }

    if (req.method !== 'POST') {
        return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
    }

    // 3. 管理员写操作
    const csrfFromBody = formData ? String(formData.get('csrf_token') || '') : String(jsonBody?.csrf_token || '');
    const writeAuth = await requireAdminWrite(req, env, csrfFromBody);
    if (!writeAuth.ok) return writeAuth.response;
    const { session } = writeAuth;

    const readImageFile = async (field: string, maxBytes: number) => {
        const entry = formData?.get(field);
        if (!entry || typeof entry === 'string') {
            throw new Error('请选择要上传的图片文件。');
        }
        const buf = new Uint8Array(await entry.arrayBuffer());
        if (buf.length === 0 || buf.length > maxBytes) {
            throw new Error(`图片大小需在 1B – ${Math.round(maxBytes / (1024 * 1024))}MB 之间。`);
        }
        const detected = detectImageType(buf);
        if (!detected) {
            throw new Error('仅支持 JPG、PNG、GIF、WebP 图片格式（禁止 SVG）。');
        }
        return { bytes: stripImageMetadata(buf, detected.mime), ...detected };
    };

    try {
        if (action === 'save_content') {
            const b = jsonBody || {};
            let oldBackground = '';
            const saved = await updateKind(
                env.DB, 'content', {}, (current) => {
                    const base = normalizeContent(current);
                    oldBackground = '';
                    // Media changes use their dedicated authenticated handlers.
                    const { avatar, bg_image, bg_updated_at, favorability_rules, ...settings } = b;
                    applyContentSettings(base, settings);
                    if (b.bg_mode === 'default') {
                        oldBackground = base.bg_image;
                        base.bg_image = '';
                        base.bg_updated_at = Math.floor(Date.now() / 1000);
                    }
                    return base;
                }, true, '保存站点设置前', env.MEDIA
            );
            await cleanupOrphanedContentMedia(env, 'uploads/backgrounds/', oldBackground);
            await logOperation(env, ip, session.username, 'save_content', '更新站点设置', 'ok');
            return jsonResponse({ success: true, message: '站点设置已保存。', data: saved });
        }

        if (action === 'upload_avatar') {
            const img = await readImageFile('avatar', 5 * 1024 * 1024);
            const relPath = `uploads/avatars/avatar_${randomHex(8)}.${img.ext}`;
            const uploaded = await env.MEDIA.put(relPath, img.bytes, {
                onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: img.mime },
            });
            if (!uploaded) throw new Error('头像文件名冲突，请重试。');
            let oldAvatar = '';
            await updateKind(
                env.DB,
                'content',
                await getAdminContent(env),
                (current) => {
                    oldAvatar = typeof current?.avatar === 'string' ? current.avatar : '';
                    return { ...current, avatar: relPath };
                },
                true,
                '更换头像前',
                env.MEDIA
            );
            await cleanupOrphanedContentMedia(env, 'uploads/avatars/', oldAvatar);
            await logOperation(env, ip, session.username, 'upload_avatar', relPath, 'ok');
            return jsonResponse({ success: true, message: '头像已更新。', data: { avatar: relPath } });
        }

        if (action === 'delete_avatar') {
            let oldAvatar = '';
            await updateKind(
                env.DB,
                'content',
                await getAdminContent(env),
                (current) => {
                    oldAvatar = typeof current?.avatar === 'string' ? current.avatar : '';
                    return { ...current, avatar: 'assets/avatar-default.svg' };
                },
                true,
                '恢复默认头像前',
                env.MEDIA
            );
            await cleanupOrphanedContentMedia(env, 'uploads/avatars/', oldAvatar);
            await logOperation(env, ip, session.username, 'delete_avatar', '恢复默认头像', 'ok');
            return jsonResponse({ success: true, message: '已恢复默认头像。', data: { avatar: 'assets/avatar-default.svg' } });
        }

        if (action === 'delete_bg') {
            let oldBg = '';
            await updateKind(
                env.DB,
                'content',
                await getAdminContent(env),
                (current) => {
                    oldBg = typeof current?.bg_image === 'string' ? current.bg_image : '';
                    return {
                        ...current,
                        bg_mode: 'default',
                        bg_image: '',
                        bg_updated_at: Math.floor(Date.now() / 1000),
                    };
                },
                true,
                '恢复默认背景前',
                env.MEDIA
            );
            await cleanupOrphanedContentMedia(env, 'uploads/backgrounds/', oldBg);
            await logOperation(env, ip, session.username, 'delete_bg', '恢复默认背景', 'ok');
            return jsonResponse({ success: true, message: '已恢复默认背景。' });
        }

        if (action === 'upload_post_cover') {
            const img = await readImageFile('cover', 8 * 1024 * 1024);
            const name = `cover_${randomHex(8)}.${img.ext}`;
            const relPath = postMediaUrl(name);
            await env.MEDIA.put(`private/post_covers/${name}`, img.bytes, { httpMetadata: { contentType: img.mime } });
            await logOperation(env, ip, session.username, 'upload_post_cover', relPath, 'ok');
            return jsonResponse({ success: true, message: '封面图上传成功。', data: { url: relPath } });
        }

        if (action === 'upload_post_image') {
            const img = await readImageFile('image', 8 * 1024 * 1024);
            const name = `pimg_${randomHex(8)}.${img.ext}`;
            const relPath = postMediaUrl(name);
            await env.MEDIA.put(`private/post_images/${name}`, img.bytes, { httpMetadata: { contentType: img.mime } });
            await logOperation(env, ip, session.username, 'upload_post_image', relPath, 'ok');
            return jsonResponse({ success: true, message: '插图上传成功。', data: { url: relPath } });
        }

        if (action === 'save_post') {
            const b = jsonBody || {};
            const title = limitStr(b.title || '', 150);
            if (!title) return jsonResponse({ success: false, message: '文章标题不能为空。' }, 422);
            const id = b.id == null || b.id === '' ? 'post_' + randomHex(6) : b.id;
            if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(id)) throw new Error('文章 ID 无效。');
            const nowStr = formatLocalDateTime(Date.now(), tz);
            const format = b.format === 'markdown' ? 'markdown' : 'html';
            const postType = ['article', 'moment', 'note'].includes(String(b.post_type)) ? String(b.post_type) : 'article';
            const tags = postTags(b.tags ?? []);
            const coverRaw = safeUrl(b.cover, true, false);
            const existingPost = await getPostById(env.DB, id);
            const savedPost: PostItem = {
                id,
                title,
                subtitle: limitStr(b.subtitle || '', 250),
                category: limitStr(b.category || '默认', 40) || '默认',
                post_type: postType,
                format,
                content_md: format === 'markdown' ? markdownSource(b.content_md ?? '') : '',
                content: sanitizeHtml(b.content || ''),
                cover: coverRaw,
                created_at: existingPost?.created_at || nowStr,
                updated_at: nowStr,
                published: Boolean(b.published),
                pinned: Boolean(b.pinned),
                tags,
                novel_mode: Boolean(b.novel_mode),
                chars_per_page: Math.max(300, Math.min(10000, Math.trunc(Number(b.chars_per_page || 1800)))),
                scheduled_at: limitStr(b.scheduled_at || '', 40),
            };
            await upsertPost(env, savedPost, '保存文章前');

            await logOperation(env, ip, session.username, 'save_post', `${title} (${id})`, 'ok');
            return jsonResponse({ success: true, message: '帖子已保存。', data: savedPost });
        }

        if (action === 'delete_post') {
            const id = String(jsonBody?.id || '');
            const found = await deletePostById(env, id, '删除文章前');
            if (!found) return jsonResponse({ success: false, message: '帖子不存在。' }, 404);
            await logOperation(env, ip, session.username, 'delete_post', id, 'ok');
            return jsonResponse({ success: true, message: '帖子已删除。' });
        }

        if (action === 'toggle_pin') {
            const id = String(jsonBody?.id || '');
            const found = await togglePostPin(env, id);
            if (!found) return jsonResponse({ success: false, message: '帖子不存在。' }, 404);
            return jsonResponse({ success: true, message: '置顶状态已更新。' });
        }

        if (action === 'batch_update_posts_status') {
            const ids = new Set(Array.isArray(jsonBody?.ids) ? jsonBody!.ids.map(String) : []);
            const published = Boolean(jsonBody?.published);
            await batchUpdatePostsStatus(env, ids, published, '批量更新文章状态前');
            return jsonResponse({ success: true, message: '批量状态更新完成。' });
        }

        if (action === 'batch_delete_posts') {
            const ids = new Set(Array.isArray(jsonBody?.ids) ? jsonBody!.ids.map(String) : []);
            await batchDeletePosts(env, ids, '批量删除文章前');
            return jsonResponse({ success: true, message: '已批量删除所选帖子。' });
        }

        if (action === 'mark_read') {
            const id = String(jsonBody?.id || '');
            await updateKind<MsgItem[]>(
                env.DB,
                'messages',
                [],
                (list) => (Array.isArray(list) ? list : []).map((m) => (m && m.id === id ? { ...m, read: true } : m)),
                false
            );
            return jsonResponse({ success: true, message: '已标记为已读。' });
        }

        if (action === 'delete_message') {
            const id = String(jsonBody?.id || '');
            let imgToDelete = '';
            await updateKind<MsgItem[]>(
                env.DB,
                'messages',
                [],
                (list) =>
                    (Array.isArray(list) ? list : []).filter((m) => {
                        if (m && m.id === id) {
                            imgToDelete = String(m.image || '');
                            return false;
                        }
                        return true;
                    }),
                false
            );
            if (/^msg_[a-f0-9]+\.(?:jpe?g|png|gif|webp)$/i.test(imgToDelete)) {
                await env.MEDIA.delete(`private/msg_images/${imgToDelete}`);
            }
            return jsonResponse({ success: true, message: '消息已删除。' });
        }

        if (action === 'reply_message') {
            const b = jsonBody || {};
            const id = String(b.id || '');
            const reply = limitStr(b.reply || '', 2000);
            if (!reply) return jsonResponse({ success: false, message: '回复内容不能为空。' }, 422);
            let targetMsg: MsgItem | null = null;
            await updateKind<MsgItem[]>(
                env.DB,
                'messages',
                [],
                (list) =>
                    (Array.isArray(list) ? list : []).map((m) => {
                        if (m && m.id === id) {
                            targetMsg = {
                                ...m,
                                reply,
                                reply_time: formatLocalDateTime(Date.now(), tz),
                                read: true,
                                public_reply: Boolean(b.public_reply),
                            };
                            return targetMsg;
                        }
                        return m;
                    }),
                false
            );
            if (!targetMsg) return jsonResponse({ success: false, message: '留言不存在。' }, 404);
            let suffix = '';
            const tm = targetMsg as MsgItem;
            if (b.send_email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(tm.contact || '')) {
                const mailCfg = getMailConfig(env, session.admin);
                if (!isMailReady(mailCfg)) {
                    suffix = '（邮件服务未启用或未配置 Resend API Key，未发邮件）';
                } else {
                    const site = await getAdminContent(env);
                    const res = await sendMail(
                        mailCfg,
                        tm.contact,
                        `[${site.site_name}] 站长回复了你的联系留言`,
                        `你在「${site.site_name}」的留言收到新回复：\n\n${reply}\n`
                    );
                    suffix = res.ok ? '，并已发送邮件通知' : `（发信失败：${res.error}）`;
                }
            }
            return jsonResponse({ success: true, message: `回复已保存${suffix}` });
        }

        if (action === 'save_smtp') {
            const b = jsonBody || {};
            await updateKind<AdminConfig>(
                env.DB,
                'admin',
                session.admin,
                (adm) => {
                    const prevSmtp = adm.smtp || {};
                    const suppliedPass = String(b.password || '').trim();
                    return {
                        ...adm,
                        smtp: {
                            enabled: Boolean(b.enabled),
                            provider: 'resend',
                            host: 'api.resend.com',
                            port: 443,
                            encryption: 'https',
                            username: '',
                            password: suppliedPass !== '' ? suppliedPass : (prevSmtp.password || ''),
                            from_name: limitStr(b.from_name || '', 80),
                            from_email: limitStr(b.from_email || '', 120),
                        },
                    };
                },
                false
            );
            return jsonResponse({ success: true, message: 'Resend 邮件配置已保存。' });
        }

        if (action === 'test_smtp') {
            const mailCfg = getMailConfig(env, session.admin);
            if (!mailCfg.apiKey) {
                return jsonResponse({ success: false, message: '请先填写并保存 Resend API Key。' }, 422);
            }
            const to = limitStr(jsonBody?.to || '', 120) || mailCfg.fromEmail;
            if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
                return jsonResponse({ success: false, message: '请填写有效的测试收件邮箱（且配置发件人邮箱）。' }, 422);
            }
            const res = await sendMail(
                { ...mailCfg, enabled: true },
                to,
                '[LiquidHome] Serverless 邮件连通测试',
                `这是一封通过 Cloudflare Workers + Resend API 发出的测试邮件，发送时间：${formatLocalDateTime(Date.now(), tz)}`
            );
            if (!res.ok) return jsonResponse({ success: false, message: res.error }, 422);
            return jsonResponse({ success: true, message: `测试邮件已成功发送至 ${to}！` });
        }

        if (action === 'export_backup') {
            const note = limitStr(jsonBody?.note || '后台手动备份', 100);
            const data = await exportFullBackup(env, note);
            await logOperation(env, ip, session.username, 'export_backup', data.filename, 'ok');
            return jsonResponse({ success: true, message: '备份已生成。', data });
        }

        if (action === 'restore_backup') {
            let rawJson = '';
            const uploaded = formData?.get('backup');
            const existingFile = String(formData?.get('file') || '').trim();
            if (uploaded && typeof uploaded !== 'string') {
                if (uploaded.size > 20 * 1024 * 1024) {
                    return jsonResponse({ success: false, message: '备份文件过大（最大 20MB）。' }, 422);
                }
                rawJson = await uploaded.text();
            } else if (existingFile) {
                rawJson = (await getBackupPayload(env, existingFile)) || '';
                if (!rawJson) return jsonResponse({ success: false, message: '指定的备份文件不存在。' }, 422);
            } else {
                return jsonResponse({ success: false, message: '请上传备份文件或选择已有备份。' }, 422);
            }

            let parsed: { format?: string; format_version?: number; checksum?: string; data?: Record<string, unknown> };
            try {
                parsed = JSON.parse(rawJson);
            } catch {
                return jsonResponse({ success: false, message: '备份文件 JSON 解析失败。' }, 422);
            }
            if (!parsed || parsed.format !== 'liquidhome-backup-v1' || (parsed.format_version ?? 1) !== 1 || !parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
                return jsonResponse({ success: false, message: '不支持的备份文件格式。' }, 422);
            }
            // Older v1 bundles did not declare a source. Verify before normalizing any fields.
            if (typeof parsed.checksum !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.checksum)) {
                return jsonResponse({ success: false, message: '备份缺少有效校验和。' }, 422);
            }
            if (!timingSafeEqual(parsed.checksum, await sha256Hex(JSON.stringify(parsed.data)))) {
                const phpJson = JSON.stringify(parsed.data, null, 4)
                    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
                if (!timingSafeEqual(parsed.checksum, await sha256Hex(phpJson))) {
                    return jsonResponse({ success: false, message: '备份校验和不匹配，请检查文件完整性及来源版本。' }, 422);
                }
            }

            const staged: Array<[string, unknown]> = [];
            try {
                for (const kind of BACKUP_KINDS) {
                    if (Object.hasOwn(parsed.data, kind)) staged.push([kind, sanitizeRestoredKind(kind, parsed.data[kind])]);
                }
            } catch (error) {
                return jsonResponse({ success: false, message: (error as Error).message }, 422);
            }
            if (!staged.length) return jsonResponse({ success: false, message: '备份中没有可恢复的数据。' }, 422);
            for (const [kind] of staged) {
                if (!(ALLOWED_SNAPSHOT_KINDS as readonly string[]).includes(kind)) continue;
                const current = await readKind<unknown>(env.DB, kind, null);
                if (current !== null) {
                    await snapshotKindBeforeRestore(env, kind, current, '恢复内容 JSON 备份前');
                }
            }
            await writeKindsAtomic(env.DB, staged);
            // 整站恢复只清理一次队列，避免按栏目消耗 D1 查询额度。
            await purgeHistoryObjects(env.DB, env.MEDIA);
            await logOperation(env, ip, session.username, 'restore_backup', existingFile || 'uploaded', 'ok');
            return jsonResponse({ success: true, message: '备份已恢复，恢复前的数据已自动存入历史快照。' });
        }

        if (action === 'delete_backup') {
            const file = String(jsonBody?.file || '');
            if (!(await deleteBackup(env, file))) {
                return jsonResponse({ success: false, message: '备份文件名无效或不存在。' }, 422);
            }
            return jsonResponse({ success: true, message: '备份文件已删除。' });
        }

        if (action === 'clear_operation_logs') {
            await writeKind(env.DB, 'operation_logs', []);
            await logOperation(env, ip, session.username, 'clear_logs', '清空操作审计日志', 'ok');
            return jsonResponse({ success: true, message: '操作日志已清空。' });
        }

        if (action === 'change_password') {
            const oldPass = String(jsonBody?.old_password || '');
            const newPass = String(jsonBody?.new_password || '');
            if (!oldPass || oldPass.length > 1024) {
                return jsonResponse({ success: false, message: '请输入当前密码。' }, 422);
            }
            if (newPass.length < 8 || newPass.length > 1024) {
                return jsonResponse({ success: false, message: '新密码长度需在 8–1024 个字符之间。' }, 422);
            }
            const ok = await verifyPassword(oldPass, session.admin.password_hash);
            if (!ok) {
                await logOperation(env, ip, session.username, 'change_password', '当前密码校验失败', 'failed');
                return jsonResponse({ success: false, message: '当前密码不正确。' }, 422);
            }
            const newVer = randomHex(16);
            const newHash = await hashPassword(newPass);
            await updateKind<AdminConfig>(
                env.DB,
                'admin',
                session.admin,
                (adm) => ({ ...adm, password_hash: newHash, session_version: newVer }),
                false
            );
            const { cookieHeader } = await createSessionCookieHeader(req, env, session.username, newVer, session.csrf);
            await logOperation(env, ip, session.username, 'change_password', '修改管理员密码', 'ok');
            return jsonResponse({ success: true, message: '密码已修改。' }, 200, { 'Set-Cookie': cookieHeader });
        }

        if (action === 'save_vrc_secret') {
            const secret = String(jsonBody?.secret || '').trim();
            if (secret !== '' && secret.length < 32) {
                return jsonResponse({ success: false, message: '密钥长度至少需要 32 个字符（留空可关闭配置）。' }, 422);
            }
            await updateKind<AdminConfig>(
                env.DB,
                'admin',
                session.admin,
                (adm) => ({ ...adm, vrc_ingest_secret: secret }),
                false
            );
            if (secret === '') {
                await writeKind(env.DB, 'vrc_status', {});
            }
            await logOperation(env, ip, session.username, 'save_vrc_secret', secret ? '更新 VRChat Bridge 密钥' : '清空 VRChat Bridge 密钥', 'ok');
            return jsonResponse({ success: true, message: 'VRChat Bridge 密钥设置已保存。' });
        }

        if (action === 'vrc_pending_action') {
            const op = String(jsonBody?.op || '');
            if (op === 'clear_alert') {
                await updateKind<VrcStoredState>(env.DB, 'vrc_status', {}, (prev) => {
                    if (prev._alert_state) prev._alert_state.active = false;
                    return prev;
                });
                return jsonResponse({ success: true, message: '告警提示已清除。' });
            }
            if (op === 'clear_ignored') {
                await updateKind<VrcStoredState>(env.DB, 'vrc_status', {}, (prev) => {
                    prev._ignored_friends = [];
                    return prev;
                });
                return jsonResponse({ success: true, message: '已重置忽略好友名单。' });
            }
            if (op === 'import' || op === 'ignore') {
                const names = (Array.isArray(jsonBody?.names) ? jsonBody!.names : [])
                    .slice(0, 500)
                    .map((n) => limitStr(n, 100))
                    .filter(Boolean);
                if (!names.length) return jsonResponse({ success: false, message: '请先选择要操作的好友。' }, 422);
                const targetSet = new Set(names.map((n) => n.toLowerCase()));

                if (op === 'import') {
                    const score = Math.max(-1, Math.min(100, Math.trunc(Number(jsonBody?.score ?? -1))));
                    const today = formatLocalDate(Date.now(), tz);
                    let imported = 0;
                    await updateKind<Array<{ username: string; score: number; update_date: string }>>(
                        env.DB,
                        'favorability',
                        [],
                        (favs) => {
                            const list = Array.isArray(favs) ? [...favs] : [];
                            const existing = new Set(list.map((f) => String(f?.username || '').toLowerCase()));
                            for (const n of names) {
                                if (existing.has(n.toLowerCase())) continue;
                                existing.add(n.toLowerCase());
                                list.push({ username: n, score, update_date: today });
                                imported++;
                            }
                            return list;
                        },
                        true,
                        '从 VRChat 导入好友前',
                        env.MEDIA
                    );
                    await updateKind<VrcStoredState>(env.DB, 'vrc_status', {}, (prev) => {
                        prev._pending_friends = (prev._pending_friends || []).filter(
                            (f) => !targetSet.has(String(f.display_name || '').toLowerCase())
                        );
                        return prev;
                    });
                    return jsonResponse({ success: true, imported, message: `已导入 ${imported} 位好友到好感度名单。` });
                }

                await updateKind<VrcStoredState>(env.DB, 'vrc_status', {}, (prev) => {
                    const ignored = new Set((prev._ignored_friends || []).map((x) => x.toLowerCase()));
                    const nextIgnored = [...(prev._ignored_friends || [])];
                    for (const n of names) {
                        if (!ignored.has(n.toLowerCase())) {
                            ignored.add(n.toLowerCase());
                            nextIgnored.push(n);
                        }
                    }
                    prev._ignored_friends = nextIgnored.slice(0, 2000);
                    prev._pending_friends = (prev._pending_friends || []).filter(
                        (f) => !targetSet.has(String(f.display_name || '').toLowerCase())
                    );
                    return prev;
                });
                return jsonResponse({ success: true, message: '已加入忽略名单。' });
            }
            return jsonResponse({ success: false, message: 'Unsupported operation.' }, 400);
        }

        return jsonResponse({ success: false, message: 'Unknown action.' }, 400);
    } catch (e) {
        return jsonResponse({ success: false, message: (e as Error).message || '操作失败。' }, 422);
    }
}
