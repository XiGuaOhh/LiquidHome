'use strict';
var CACHE = 'liquidhome-public-v1.5.7-20261212-1';
var PREFIX = 'liquidhome-public-';
var BASE = self.registration.scope;
var SHELL = [
    'index.html', 'posts.html', 'photowall.html', 'contact.html', 'favorability.html', 'community.html', 'offline.html',
    'manifest.webmanifest', 'assets/app-icon.svg', 'assets/avatar-default.svg', 
    'style/favorability.css?v=3',
    'style/word.css?v=4', 'style/new.css?v=2', 'style/pages.css?v=20261207-1',
    'style/netease-player.css?v=20261012-4', 'style/music-player.css?v=6', 'style/experience.css?v=20261006-3', 'style/features.css?v=20261207-4',
    'js/theme-boot.js?v=20261208-1', 'js/site-experience.js?v=20261006-2', 'js/site-library.js?v=20261212-1', 'js/site-search.js?v=20261008',
    'js/post-tools.js?v=20261212-1', 'js/community.js?v=20261008', 'js/pwa.js?v=20261013-3', 'js/i18n.js?v=20261209-1',
    'style/glass-tokens.css?v=20261208-1', 'style/glass.css?v=20261209-3', 'js/glass.js?v=20261212-1',

    'js/global-shell.js?v=20261212-1', 'js/global-nav.js?v=20261107-2',
    'js/music-player.js?v=20261212-1', 'js/music-tools.js?v=20261212-1', 'js/pages.js?v=20261212-1',
    'js/page-content.js?v=20261209-1', 'js/top-nav.js?v=20261006', 
    'js/favorability.js?v=20261212-1'
];
function relative(url) { return url.pathname.slice(new URL(BASE).pathname.length); }
function allowed(url) {
    if (url.origin !== self.location.origin || !url.href.startsWith(BASE)) return false;
    var path = relative(url);
    if (/^(?:index|posts|photowall|contact|favorability|community|offline)\.html$/.test(path)) return true;
    if (path === '') return true;
    if (/^(?:js|style|assets)\/[^?#]+\.(?:js|css|svg|png|jpg|webp|woff2)$/.test(path)) return true;
    return path === 'manifest.webmanifest' || /\.woff2$/.test(path) && !path.includes('/');
}
async function remember(request, response) {
    if (!response || !response.ok || response.redirected || response.type === 'opaque') return;
    var length = Number(response.headers.get('Content-Length') || 0);
    if (length > 5 * 1024 * 1024) return;
    var cache = await caches.open(CACHE);
    await cache.put(request, response.clone());
    var keys = await cache.keys();
    if (keys.length > 180) {
        var pinned = new Set(SHELL.map(function (path) { return new URL(path, BASE).href; }));
        var removable = keys.filter(function (key) { return !pinned.has(key.url); });
        await Promise.all(removable.slice(0, Math.max(0, keys.length - 180)).map(function (key) { return cache.delete(key); }));
    }
}
self.addEventListener('install', function (event) {
    event.waitUntil((async function () {
        var cache = await caches.open(CACHE);
        await Promise.all(SHELL.map(async function (path) {
            var controller = new AbortController();
            var timer = setTimeout(function () { controller.abort(); }, 6000);
            try { var response = await fetch(new URL(path, BASE), { cache: 'reload', signal: controller.signal }); if (response.ok && !response.redirected) await cache.put(new URL(path, BASE), response); }
            catch (error) {}
            finally { clearTimeout(timer); }
        }));
        // Take over as soon as the new files are saved, instead of waiting for every tab of the
        // site to be closed: an update shows on the visitor's next page load.
        await self.skipWaiting();
    })());
});
self.addEventListener('activate', function (event) {
    event.waitUntil((async function () {
        var keys = await caches.keys();
        await Promise.all(keys.filter(function (key) { return key.startsWith(PREFIX) && key !== CACHE; }).map(function (key) { return caches.delete(key); }));
        await self.clients.claim();
    })());
});
self.addEventListener('message', function (event) { if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting(); });
self.addEventListener('fetch', function (event) {
    if (event.request.method !== 'GET') return;
    var url = new URL(event.request.url);
    if (!allowed(url)) return;
    var path = relative(url);
    var dynamic = path.endsWith('.html') || path === '';
    var refresh = Promise.resolve();
    var responseTask = (async function () {
        var cached = await caches.match(event.request, { cacheName: CACHE });
        // The home page "/" is saved as index.html.
        if (!cached && path === '') cached = await caches.match(new URL('index.html', BASE), { cacheName: CACHE });
        if (!dynamic && cached) {
            refresh = fetch(event.request).then(function (response) { return remember(event.request, response); }).catch(function () {});
            return cached;
        }
        // A slow answer is only cut short when a saved copy can be shown instead. With nothing
        // saved, keep waiting: someone on a slow connection is not offline, and used to get the
        // "暂时没有连接到网络" page whenever the server took more than 4.5 s.
        var controller = new AbortController();
        var timer = cached ? setTimeout(function () { controller.abort(); }, 4500) : 0;
        // Pages are always checked against the server ("no-cache" = ask whether it changed; an
        // unchanged page comes back as a tiny 304). The server sends no caching rules, so browsers
        // guessed, and kept showing a page from before an update for up to a day.
        var page = dynamic;
        try {
            var response = await fetch(event.request, page ? { cache: 'no-cache', signal: controller.signal } : { signal: controller.signal });
            clearTimeout(timer);
            if (response.status === 404 || response.status === 410) { var cache = await caches.open(CACHE); await cache.delete(event.request); }
            else await remember(event.request, response).catch(function () {});
            return response;
        } catch (error) {
            clearTimeout(timer);
            if (cached) return cached;
            if (event.request.mode === 'navigate') return await caches.match(new URL('offline.html', BASE)) || Response.error();
            return new Response(JSON.stringify({ success: false, message: '当前离线，这项内容尚未缓存。' }), { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
        }
    })();
    event.respondWith(responseTask);
    // Register the lifetime promise while dispatching the event, including background refreshes.
    event.waitUntil(responseTask.then(function () { return refresh; }).catch(function () {}));
});
