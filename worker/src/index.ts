import { Env } from './types';
import { BodyReadError, getAppTz, jsonResponse, postMediaName, postMediaUrl, sanitizeHtml, withSecurityHeaders } from './security';
import { getActiveSession } from './auth';
import { getAdminContent, isPostPublishedNow } from './content';
import { getPostMediaCandidates } from './db';
import {
    handleDashboardPage,
    handleInstallPage,
    handleLoginPage,
    handleLogoutPage,
    handleStandalonePostPage,
} from './routes/admin-pages';
import { handleApiRoute } from './routes/api';
import {
    handleCommunity,
    handleContentHistory,
    handleFavorability,
    handleGuestMessages,
    handleHomeCarousel,
    handleMusicLibrary,
    handleNeteaseAdmin,
    handleNeteasePublic,
    handlePhotoWall,
    handlePrivateMedia,
    handlePublicContent,
    handleSaveBackground,
    handleSignedImgProxy,
} from './routes/modules';
import { handleVrcIngest, handleVrcStatus } from './routes/vrc';
import { handleUpdater } from './routes/updater';
import { handleDynamicManifest, handlePublicHtmlPage } from './routes/public-meta';

const UPLOAD_EXT_MIME: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    wav: 'audio/wav',
    flac: 'audio/flac',
    m4a: 'audio/mp4',
};

async function servePostMedia(req: Request, env: Env, file: string): Promise<Response> {
    const headers = new Headers({
        'Cache-Control': 'private, no-store, max-age=0',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
    });
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response('Method Not Allowed', { status: 405, headers });
    }
    if (!file || postMediaName(file) !== file) return new Response('Not Found', { status: 404, headers });
    const session = await getActiveSession(req, env);
    if (!session) {
        const content = await getAdminContent(env);
        const posts = content.posts_enabled ? await getPostMediaCandidates(env.DB, file) : [];
        const tz = getAppTz(env);
        const src = `src="${postMediaUrl(file)}"`;
        const visible = Array.isArray(posts) && posts.some((post) => {
            if (!post || !isPostPublishedNow(post, tz)) return false;
            if (postMediaName(String(post.cover || '')) === file) return true;
            const body = String(post.content || '');
            if (!body.includes(file)) return false;
            return (sanitizeHtml(body).match(/<img\b[^>]*>/g) || []).some((tag) => tag.includes(' ' + src));
        });
        if (!visible) return new Response('Not Found', { status: 404, headers });
    }

    const dir = file.toLowerCase().startsWith('cover_') ? 'post_covers' : 'post_images';
    const read = (key: string) => req.method === 'HEAD' ? env.MEDIA.head(key) : env.MEDIA.get(key);
    const obj = (await read(`private/${dir}/${file}`)) ?? (await read(`uploads/${dir}/${file}`));
    if (!obj) return new Response('Not Found', { status: 404, headers });
    headers.set('Content-Type', UPLOAD_EXT_MIME[file.split('.').pop()!.toLowerCase()]);
    headers.set('Content-Length', String(obj.size));
    return new Response(req.method === 'GET' ? (obj as R2ObjectBody).body : null, { headers });
}

async function servePublicUpload(req: Request, env: Env, pathname: string): Promise<Response> {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        return new Response('Method Not Allowed', { status: 405 });
    }
    const rel = pathname.replace(/^\/+/, '');
    if (rel.includes('..') || !/^uploads\/[a-zA-Z0-9._/-]+\.(jpe?g|png|gif|webp|mp3|ogg|wav|flac|m4a)$/i.test(rel)) {
        return new Response('Not Found', { status: 404 });
    }
    const m = /\.([a-z0-9]+)$/i.exec(rel);
    const mime = (m && UPLOAD_EXT_MIME[m[1].toLowerCase()]) || 'application/octet-stream';

    if (req.method === 'HEAD') {
        const head = await env.MEDIA.head(rel);
        if (!head) return new Response('Not Found', { status: 404 });
        return new Response(null, {
            status: 200,
            headers: {
                'Content-Type': mime,
                'Content-Length': String(head.size),
                'Cache-Control': 'public, max-age=31536000, immutable',
                'X-Content-Type-Options': 'nosniff',
                'X-Frame-Options': 'DENY',
                'Content-Security-Policy': "default-src 'none'; sandbox",
            },
        });
    }

    const obj = await env.MEDIA.get(rel);
    if (!obj) return new Response('Not Found', { status: 404 });
    const etag = `"${obj.httpEtag.replace(/"/g, '')}"`;
    if (req.headers.get('If-None-Match') === etag) {
        return new Response(null, { status: 304, headers: { ETag: etag } });
    }
    return new Response(obj.body, {
        status: 200,
        headers: {
            'Content-Type': obj.httpMetadata?.contentType || mime,
            'Cache-Control': 'public, max-age=31536000, immutable',
            ETag: etag,
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Content-Security-Policy': "default-src 'none'; sandbox",
        },
    });
}

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        const url = new URL(request.url);
        const path = url.pathname;

        try {
            if (path === '/' || path === '/index.html') {
                return await handlePublicHtmlPage(request, env, '/index.html');
            }
            if (
                path === '/posts.html'
                || path === '/photowall.html'
                || path === '/favorability.html'
                || path === '/community.html'
                || path === '/contact.html'
            ) {
                return await handlePublicHtmlPage(request, env, path);
            }
            if (path === '/manifest.webmanifest') {
                return await handleDynamicManifest(request, env);
            }
            if (path === '/index.php') {
                return Response.redirect(new URL('/index.html' + url.search, url).toString(), 302);
            }
            if (path === '/post.php') {
                return await handleStandalonePostPage(request, env);
            }
            if (path.startsWith('/uploads/')) {
                if (/^\/uploads\/post_(?:covers|images)\//i.test(path)) {
                    return await servePostMedia(request, env, postMediaName(path.slice(1)));
                }
                return await servePublicUpload(request, env, path);
            }

            if (path === '/admin' || path === '/admin/') {
                return Response.redirect(new URL('/admin/index.php', url).toString(), 302);
            }

            if (path.startsWith('/admin/')) {
                switch (path) {
                    case '/admin/install.php':
                        return await handleInstallPage(request, env);
                    case '/admin/index.php':
                        return await handleLoginPage(request, env);
                    case '/admin/dashboard.php':
                        return await handleDashboardPage(request, env);
                    case '/admin/logout.php':
                        return await handleLogoutPage(request, env);
                    case '/admin/api.php':
                        return await handleApiRoute(request, env);
                    case '/admin/public-content.php':
                        return await handlePublicContent(request, env);
                    case '/admin/photo-wall.php':
                        return await handlePhotoWall(request, env);
                    case '/admin/save-background.php':
                        return await handleSaveBackground(request, env);
                    case '/admin/home-carousel.php':
                        return await handleHomeCarousel(request, env);
                    case '/admin/community.php':
                        return await handleCommunity(request, env);
                    case '/admin/guest-messages.php':
                        return await handleGuestMessages(request, env);
                    case '/admin/favorability.php':
                        return await handleFavorability(request, env);
                    case '/admin/music-library.php':
                        return await handleMusicLibrary(request, env);
                    case '/admin/netease.php':
                        return await handleNeteaseAdmin(request, env);
                    case '/admin/netease-public.php':
                        return await handleNeteasePublic(request, env);
                    case '/admin/content-history.php':
                        return await handleContentHistory(request, env);
                    case '/admin/private-media.php':
                        return await handlePrivateMedia(request, env);
                    case '/admin/post-media.php':
                        return await servePostMedia(request, env, url.searchParams.get('file') || '');
                    case '/admin/img.php':
                        return await handleSignedImgProxy(request, env);
                    case '/admin/vrc-status.php':
                        return await handleVrcStatus(request, env);
                    case '/admin/vrc-ingest.php':
                        return await handleVrcIngest(request, env);
                    case '/admin/updater.php':
                        return await handleUpdater(request, env);
                    default:
                        return withSecurityHeaders(await env.ASSETS.fetch(request));
                }
            }

            return withSecurityHeaders(await env.ASSETS.fetch(request));
        } catch (err) {
            if (err instanceof BodyReadError) {
                return jsonResponse({ success: false, message: err.message }, err.status);
            }
            console.error('[LiquidHome Worker Error]', err);
            if (path.startsWith('/admin/') && path.endsWith('.php')) {
                return jsonResponse({ success: false, message: '服务端处理异常，请稍后重试。' }, 500);
            }
            return new Response('Internal Server Error', { status: 500 });
        }
    },
};
