#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const EXAMPLE_DIR = path.join(ROOT, 'storage.example');
const OUT_DIR = path.resolve(ROOT, process.argv[2] || 'dist-demo');

function rmrf(target) {
    fs.rmSync(target, { recursive: true, force: true });
}

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

function copyTree(src, dst) {
    ensureDir(dst);
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        if (entry.name.startsWith('.') || entry.name === 'uploads' || entry.name === 'sw.js' || entry.isSymbolicLink()) {
            continue;
        }
        if (src === path.join(PUBLIC_DIR, 'admin') && entry.name.endsWith('.php')) {
            continue;
        }
        const sPath = path.join(src, entry.name);
        const dPath = path.join(dst, entry.name);
        if (entry.isDirectory()) {
            copyTree(sPath, dPath);
        } else if (src === PUBLIC_DIR && (entry.name === 'post.php' || entry.name === 'index.php')) {
            continue;
        } else {
            fs.copyFileSync(sPath, dPath);
        }
    }
}

function injectHeadScript(html, scriptSrc) {
    return html.replace(/<head([^>]*)>/i, `<head$1>\n    <script src="${scriptSrc}"></script>`);
}

function buildDemoData(outDemoDataDir) {
    ensureDir(outDemoDataDir);
    const files = fs.readdirSync(EXAMPLE_DIR).filter((f) => f.endsWith('.json'));
    for (const f of files) {
        const raw = fs.readFileSync(path.join(EXAMPLE_DIR, f), 'utf8');
        if (f === 'content.json') {
            const content = JSON.parse(raw);
            content.default_lang = content.default_lang || 'zh-CN';
            content.contact = Object.assign({ show_qq: true, show_wechat: true, show_email: true, show_github: true }, content.contact || {});
            content.music_player = Object.assign({ enabled: true, mode: 'list', autoplay: false, default_volume: 30, playlist: [] }, content.music_player || {});
            content.module_switches = Object.assign({ friends: true, language_switcher: true }, content.module_switches || {});
            content.projects = Array.isArray(content.projects) ? content.projects.map((p) => Object.assign({ enabled: true }, p)) : [];
            content.projects.unshift({
                title: '在线后台演示',
                desc: '直接进入 Liquid Glass 后台沙盒体验',
                icon: 'blog',
                link: 'admin/dashboard.html',
                enabled: true,
            });
            fs.writeFileSync(path.join(outDemoDataDir, f), JSON.stringify(content, null, 2), 'utf8');
        } else {
            fs.writeFileSync(path.join(outDemoDataDir, f), raw, 'utf8');
        }
    }
}

function buildStaticPostHtml() {
    let html = fs.readFileSync(path.join(PUBLIC_DIR, 'post.php'), 'utf8');
    html = html.replace(/^<\?php[\s\S]*?\?>\s*/i, '');
    html = html
        .replace(/<\?=\s*\$shareMetaHtml\s*\?>/g, [
            '<meta name="description" content="XiGua_Ohh · LiquidHome 在线演示文章">',
            '    <meta property="og:title" content="文章阅读">',
            '    <meta property="og:description" content="XiGua_Ohh · LiquidHome 在线演示文章">',
            '    <meta property="og:type" content="article">',
        ].join('\n'))
        .replace(/<\?=\s*\$faviconHtml\s*\?>/g, [
            '<link rel="icon" href="assets/avatar-default.svg" type="image/svg+xml">',
            '    <link rel="manifest" href="manifest.webmanifest">',
            '    <link rel="apple-touch-icon" href="assets/app-icon.svg">',
        ].join('\n'))
        .replace(/<\?=\s*\$escape\(lh_limit_str\(\$description,\s*160\)\)\s*\?>/g, 'XiGua_Ohh · LiquidHome 在线演示文章')
        .replace(/<\?=\s*\$escape\(\$title\)\s*\?>/g, '文章阅读')
        .replace(/<\?=\s*\$escape\(\$siteName\)\s*\?>/g, 'XiGua_Ohh')
        .replace("<?= $introAnimEnabled ? '' : ' data-intro-off=\"1\"' ?>", '')
        .replace(/<\?=\s*\$escape\(\$post\['created_at'\]\s*\?\?\s*''\)\s*\?>[\s\S]*?\?>/g, '')
        .replace(/<\?php\s+if\s*\(\$post\):\s*\?>[\s\S]*?<\?php\s+endif;\s*\?>/g, '<div id="standalonePostContent" data-post-id=""><p class="feature-empty">正在读取帖子…</p></div>');
    html = injectHeadScript(html, 'demo-mock.js?v=20261212-1');
    fs.writeFileSync(path.join(OUT_DIR, 'post.html'), html, 'utf8');
}

function buildStaticAdminPages() {
    const outAdmin = path.join(OUT_DIR, 'admin');
    ensureDir(outAdmin);

    // 1. admin/dashboard.html
    let dash = fs.readFileSync(path.join(PUBLIC_DIR, 'admin', 'dashboard.php'), 'utf8');
    dash = dash.replace(/^<\?php[\s\S]*?\?>\s*/i, '');
    dash = dash
        .replace(/<\?=\s*lh_escape\(\$csrf\)\s*\?>/g, 'demo-csrf-token')
        .replace(/ nonce="<\?=\s*lh_escape\(\$pageNonce\)\s*\?>"/g, '')
        .replace(/<\?=\s*lh_escape\(\$siteName\)\s*\?>/g, 'XiGua_Ohh')
        .replace(/<\?=\s*lh_escape\(\$avatarSrc\)\s*\?>/g, '../assets/avatar-default.svg')
        .replace(/<\?=\s*lh_escape\(\$adminUser\)\s*\?>/g, 'demo_admin')
        .replace(/<\?=\s*lh_escape\(LH_APP_VERSION\)\s*\?>/g, '1.1.0-demo')
        .replace(
            /<form method="post" action="logout\.php"[\s\S]*?<\/form>/i,
            '<a class="lh-btn lh-btn-sm lh-btn-danger" style="width:100%;" href="../index.html">退出演示</a>'
        )
        .replace(
            '<div class="lh-topbar-actions">',
            '<div class="lh-topbar-actions"><span class="lh-badge lh-badge-accent">沙盒演示模式 · 改动仅存在当前浏览器</span><button type="button" class="lh-btn lh-btn-sm" id="lhDemoResetBtn">重置演示数据</button>'
        );
    for (const id of [
        'uploadAvatarBtn', 'resetAvatarBtn', 'resetBgBtn', 'saveVrcSecretBtn', 'saveSmtpBtn', 'testSmtpBtn',
        'checkpointBtn', 'uploadRestoreBtn', 'createBackupBtn', 'updaterQuickBackupBtn', 'changePassBtn',
        'ncSaveEndpointBtn', 'ncQrBtn', 'ncRefreshBtn', 'ncDisconnectBtn', 'ncPublishBtn', 'saveLyricsBtn',
    ]) {
        dash = dash.replace(`id="${id}"`, `id="${id}" disabled title="演示环境暂不支持此操作"`);
    }
    dash = injectHeadScript(dash, '../demo-mock.js?v=20261212-1');
    fs.writeFileSync(path.join(outAdmin, 'dashboard.html'), dash, 'utf8');

    // 2. admin/index.html -> 一键演示登录页
    const loginHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>后台演示入口 - XiGua_Ohh · LiquidHome</title>
    <link rel="icon" href="../assets/app-icon.svg" type="image/svg+xml">
    <script src="../demo-mock.js?v=20261212-1"></script>
    <script>(function(r){try{var d=localStorage.getItem('gScheme')==='dark';r.setAttribute('data-g-scheme',d?'dark':'light');}catch(e){r.setAttribute('data-g-scheme','light');}})(document.documentElement);</script>
    <link rel="stylesheet" href="../style/glass-tokens.css?v=20261208-1">
    <link rel="stylesheet" href="../style/admin-glass.css?v=20261208-1">
</head>
<body>
    <div class="lh-bg" aria-hidden="true"></div>
    <main class="lh-auth-shell">
        <section class="lh-glass lh-auth-card">
            <div class="lh-auth-top">
                <a class="lh-brand-pill" href="../index.html"><img src="../assets/avatar-default.svg" alt="XiGua_Ohh"><span>XiGua_Ohh</span></a>
                <button type="button" class="lh-btn lh-btn-sm" id="schemeToggle">切换明暗</button>
            </div>
            <h1 class="lh-auth-title">在线演示后台</h1>
            <p class="lh-auth-sub">GitHub Pages 沙盒模式已预置演示账号，点击下方按钮即可直接进入控制台体验全部功能（所有修改仅保存于你的浏览器本地）。</p>
            <div class="lh-field"><label>演示账号</label><input class="lh-input" value="demo_admin" readonly></div>
            <div class="lh-field"><label>演示密码</label><input class="lh-input" type="password" value="DemoPass!2026" readonly></div>
            <div class="lh-row" style="margin-top:20px;justify-content:space-between;">
                <a class="lh-btn" href="../index.html">返回前台</a>
                <a class="lh-btn lh-btn-primary" href="dashboard.html">一键免密进入控制台 →</a>
            </div>
        </section>
    </main>
    <script>
    document.getElementById('schemeToggle').addEventListener('click', function () {
        var r = document.documentElement;
        var next = r.getAttribute('data-g-scheme') === 'dark' ? 'light' : 'dark';
        r.setAttribute('data-g-scheme', next);
        try { localStorage.setItem('gScheme', next); } catch (e) {}
    });
    </script>
</body>
</html>`;
    fs.writeFileSync(path.join(outAdmin, 'index.html'), loginHtml, 'utf8');
    fs.writeFileSync(path.join(outAdmin, 'install.html'), `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta http-equiv="refresh" content="0;url=dashboard.html"><script>location.replace('dashboard.html');</script></head><body><a href="dashboard.html">进入演示控制台</a></body></html>`, 'utf8');
}

function buildDemoMockJs() {
    const mockCode = String.raw`(function () {
    'use strict';
    if (window.__lhDemoMockInstalled) return;
    window.__lhDemoMockInstalled = true;

    const STORE_PREFIX = 'lh_demo_v4_';
    const isAdminPage = /\/admin\/(?:[^/]*)$/.test(location.pathname);
    const BASE_PREFIX = isAdminPage ? '../' : '';

    // 禁用演示站 Service Worker 注册，避免 GitHub Pages 子路径缓存干扰
    try {
        if (navigator.serviceWorker && navigator.serviceWorker.register) {
            navigator.serviceWorker.register = function () { return Promise.resolve({ scope: './' }); };
        }
    } catch (e) {}

    // 把站内 post.php 与 admin/index.php 链接透明指向静态演示页
    document.addEventListener('click', function (e) {
        const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        if (!a) return;
        const href = a.getAttribute('href') || '';
        if (href.indexOf('post.php') !== -1) {
            a.setAttribute('href', href.replace('post.php', 'post.html'));
        } else if (href === 'admin/index.php' || href === './admin/index.php') {
            a.setAttribute('href', 'admin/index.html');
        } else if (href === 'index.php') {
            a.setAttribute('href', 'index.html');
        }
    }, true);

    // post.html 动态初始化 data-post-id
    document.addEventListener('DOMContentLoaded', function () {
        const sp = document.getElementById('standalonePostContent');
        if (sp && !sp.getAttribute('data-post-id')) {
            const id = new URLSearchParams(location.search).get('id') || 'post_welcome_demo';
            sp.setAttribute('data-post-id', id);
        }
        const resetBtn = document.getElementById('lhDemoResetBtn');
        if (resetBtn) {
            resetBtn.addEventListener('click', function () {
                Object.keys(localStorage).forEach(function (k) {
                    if (k.startsWith(STORE_PREFIX)) localStorage.removeItem(k);
                });
                location.reload();
            });
        }
    });

    const DEFAULTS = {
        content: null,
        posts: null,
        photos: null,
        wall: null,
        guest_messages: null,
        favorability: null,
        carousel: null,
        messages: [],
        music: {},
        logs: [
            { id: 'log_demo_1', time: '2026-12-06 12:00:00', ip: '127.0.0.1', user: 'demo_admin', action: 'install', detail: '初始化在线沙盒演示环境', result: 'success' }
        ],
        vrc_status: {
            configured: true,
            available: true,
            updated_at: new Date().toISOString(),
            server_time: new Date().toISOString(),
            age_seconds: 5,
            ttl_seconds: 120,
            stale_after_seconds: 360,
            refresh_after_seconds: 15,
            next_refresh_at: new Date(Date.now() + 15000).toISOString(),
            sync_state: 'fresh',
            stale: false,
            profile: {
                display_name: 'XiGua_Ohh',
                status: 'join me',
                status_description: 'LiquidHome 开源作者演示 · 欢迎来玩',
                avatar_url: 'assets/avatar-default.svg',
                bio: 'LiquidHome 开源项目作者 XiGua_Ohh · 云端容器每 120 秒低频同步演示',
                pronouns: 'they/them',
                cover_url: '',
                joined_date: '2024-06-01',
                badges: [{ name: 'Early Supporter', image: 'assets/app-icon.svg' }],
                groups: [{ name: 'LiquidHome by XiGua_Ohh', icon: 'assets/app-icon.svg' }],
                world_label: 'Liquid Glass Lounge',
                session_seconds: 2520,
                today_seconds: 7680
            },
            heatmap: Array.from({ length: 30 }, (_, i) => ({
                date: new Date(Date.now() - (29 - i) * 86400000).toISOString().slice(0, 10),
                seconds: ((i * 37) % 5) * 3200
            })),
            week_seconds: 46800,
            top_worlds: [
                { name: 'Liquid Glass Lounge', visits: 12, seconds: 28400 },
                { name: 'Starlight Rooftop', visits: 5, seconds: 11200 },
                { name: 'Cozy Rain Cafe', visits: 3, seconds: 6400 }
            ],
            display: { show_world: true, show_status_desc: true, show_duration: true, show_heatmap: true, show_profile_card: true, join_me_glow: true },
            _pending_friends: [
                { display_name: 'DemoNewFriend_A', vrc_id: 'usr_demo_1', seen_at: new Date().toISOString() },
                { display_name: 'DemoNewFriend_B', vrc_id: 'usr_demo_2', seen_at: new Date().toISOString() }
            ],
            message: ''
        }
    };

    const seedMap = {
        content: 'demo-data/content.json',
        posts: 'demo-data/posts.json',
        photos: 'demo-data/photo_wall.json',
        wall: 'demo-data/community_wall.json',
        guest_messages: 'demo-data/guest_messages.json',
        favorability: 'demo-data/favorability.json',
        carousel: 'demo-data/home_carousel.json'
    };

    const rawFetch = window.fetch.bind(window);
    const seedPromises = {};

    async function getStore(key) {
        const raw = localStorage.getItem(STORE_PREFIX + key);
        if (raw !== null) {
            try { return JSON.parse(raw); } catch (e) {}
        }
        if (seedMap[key]) {
            if (!seedPromises[key]) {
                seedPromises[key] = rawFetch(BASE_PREFIX + seedMap[key])
                    .then((r) => r.json())
                    .catch(() => (DEFAULTS[key] || []));
            }
            const loaded = await seedPromises[key];
            setStore(key, loaded);
            return structuredClone(loaded);
        }
        const fb = structuredClone(DEFAULTS[key] ?? []);
        setStore(key, fb);
        return fb;
    }

    function setStore(key, val) {
        localStorage.setItem(STORE_PREFIX + key, JSON.stringify(val));
        return val;
    }

    function jsonRes(obj, status = 200) {
        return new Response(JSON.stringify(obj), {
            status,
            headers: { 'Content-Type': 'application/json; charset=utf-8' }
        });
    }

    async function readJsonBody(init) {
        if (!init || !init.body) return {};
        if (typeof init.body === 'string') {
            try { return JSON.parse(init.body); } catch (e) { return {}; }
        }
        return {};
    }

    function sanitizeHtmlBasic(html) {
        const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
        doc.querySelectorAll('script,style,iframe,object,embed,svg,math,form').forEach((n) => n.remove());
        doc.body.querySelectorAll('*').forEach((el) => {
            Array.from(el.attributes).forEach((attr) => {
                if (/^on/i.test(attr.name) || ((attr.name === 'href' || attr.name === 'src') && /^\s*javascript:/i.test(attr.value))) {
                    el.removeAttribute(attr.name);
                }
            });
        });
        return doc.body.innerHTML;
    }

    async function handleMock(urlStr, init) {
        const u = new URL(urlStr, location.href);
        const unsupported = () => jsonRes({ success: false, message: '演示环境暂不支持此操作。' }, 501);
        const ep = u.pathname.split('/').pop();
        const action = u.searchParams.get('action') || '';
        const method = ((init && init.method) || 'GET').toUpperCase();
        const body = method === 'POST' ? await readJsonBody(init) : {};

        if (ep === 'vrc-status.php') {
            const c = await getStore('content');
            const vrc = await getStore('vrc_status');
            if (c.vrc_public === false) return jsonRes({ success: true, data: { configured: false, available: false, profile: null } });
            const vs = c.vrc_settings || {};
            const out = structuredClone(vrc);
            delete out._pending_friends;
            out.display = {
                show_world: vs.show_world !== false,
                show_status_desc: vs.show_status_desc !== false,
                show_duration: vs.show_duration !== false,
                show_heatmap: vs.show_heatmap !== false,
                show_profile_card: vs.show_profile_card !== false,
                join_me_glow: vs.join_me_glow !== false
            };
            if (vs.stealth_mode && out.profile) {
                out.profile.status = 'offline';
                out.profile.world_label = '';
                out.profile.status_description = '';
                out.profile.session_seconds = null;
            }
            if (!out.display.show_heatmap) { out.heatmap = []; out.top_worlds = []; out.week_seconds = 0; }
            return jsonRes({ success: true, data: out });
        }

        if (ep === 'public-content.php') {
            const posts = (await getStore('posts')).filter((p) => p && p.published);
            if (action === 'posts') return jsonRes({ success: true, data: posts });
            if (action === 'post') {
                const id = u.searchParams.get('id') || '';
                const found = posts.find((p) => p.id === id);
                return found ? jsonRes({ success: true, data: found }) : jsonRes({ success: false, message: '帖子不存在' }, 404);
            }
            if (action === 'carousel') {
                const settings = await getStore('carousel');
                const albums = await getStore('photos');
                const photos = [];
                albums.forEach((a) => {
                    let index = 0;
                    const add = (p, node_title) => photos.push({
                        key: p.url, url: p.url, preview_url: p.preview_url || p.url, thumbnail: p.thumbnail || p.url,
                        caption: p.caption || '', album_id: a.id, album_title: a.title, node_title,
                        link: 'photowall.html?album=' + encodeURIComponent(a.id) + '&photo=' + index++
                            + (p.id ? '&photo_id=' + encodeURIComponent(p.id) : '')
                    });
                    (a.timeline || []).forEach((n) => (n.photos || []).forEach((p) => add(p, n.title)));
                    (a.photos || []).forEach((p) => add(p, '未归档照片'));
                });
                return jsonRes({ success: true, data: { enabled: !!settings.enabled, photos, interval: settings.interval || 6, order: settings.order || 'wall' } });
            }
            if (action === 'music') {
                const c = await getStore('content');
                return jsonRes({ success: true, data: (c.music_player && c.music_player.playlist) || [] });
            }
            return jsonRes({ success: true, data: { posts, albums: await getStore('photos') } });
        }

        if (ep === 'photo-wall.php') {
            const data = await getStore('photos');
            const version = JSON.stringify(data);
            if (method === 'GET') return jsonRes({ success: true, data, version });
            if (body && Array.isArray(body.albums)) {
                if (version !== body.version) return jsonRes({ success: false, message: '其他窗口已更新相册，请保留草稿并合并。' }, 409);
                setStore('photos', body.albums);
                return jsonRes({ success: true, message: '演示相册已保存至本地浏览器', data: body.albums, version: JSON.stringify(body.albums) });
            }
            return jsonRes({ success: true, data: [{ url: 'assets/demo-photo-1.svg', thumbnail: 'assets/demo-photo-1.svg', caption: '沙盒示例图片' }], warnings: [] });
        }

        if (ep === 'home-carousel.php') {
            if (method === 'GET') {
                const albums = await getStore('photos');
                const items = albums.map((a) => ({ id: a.id, title: a.title, count: (a.photos || []).length
                    + (a.timeline || []).reduce((n, node) => n + (node.photos || []).length, 0), nodes: [] }));
                return jsonRes({ success: true, data: { settings: await getStore('carousel'), catalog: { albums: items, photos: [] } } });
            }
            setStore('carousel', body);
            return jsonRes({ success: true, message: '轮播设置已保存至本地浏览器', data: body });
        }

        if (ep === 'favorability.php') {
            const list = await getStore('favorability');
            const c = await getStore('content');
            const rules = c.favorability_rules || { tiers: [], unknown_label: '未知', unknown_message: '暂未公开具体好感度数值', not_found_title: '没有找到记录', not_found_message: '这个名字暂时不在公开名单中，可能尚未录入或同步。' };
            if (method === 'GET') {
                if (action === 'list') return jsonRes({ success: true, data: list, rules });
                if (action === 'rules') return jsonRes({ success: true, data: rules });
                const q = (u.searchParams.get('username') || '').trim().toLowerCase();
                const hit = list.find((r) => String(r.username || '').toLowerCase() === q);
                return hit ? jsonRes({ success: true, found: true, data: hit, rules }) : jsonRes({ success: true, found: false, rules });
            }
            if (action === 'save_rules') {
                c.favorability_rules = body.rules || body;
                setStore('content', c);
                return jsonRes({ success: true, message: '好感度分段寄语已保存（本地演示）', data: c.favorability_rules });
            }
            if (action === 'batch_delete') {
                const targets = new Set((body.usernames || []).map((x) => String(x).trim().toLowerCase()));
                const next = list.filter((r) => !targets.has(String(r.username || '').toLowerCase()));
                setStore('favorability', next);
                return jsonRes({ success: true, deleted: list.length - next.length, data: next });
            }
            if (action === 'batch_update') {
                const targets = new Set((body.usernames || []).map((x) => String(x).trim().toLowerCase()));
                let updated = 0;
                const next = list.map((r) => {
                    if (targets.has(String(r.username || '').toLowerCase())) {
                        updated++;
                        return { username: r.username, score: Number(body.score), update_date: body.update_date || '2026-12-07' };
                    }
                    return r;
                });
                setStore('favorability', next);
                return jsonRes({ success: true, updated, data: next });
            }
            if (action === 'save') {
                const rec = { username: body.username, score: Number(body.score), update_date: body.update_date || '2026-12-07' };
                const next = list.filter((r) => r.username !== (body.original_username || body.username));
                next.push(rec);
                setStore('favorability', next);
                return jsonRes({ success: true, data: next });
            }
            if (action === 'delete') {
                const next = list.filter((r) => r.username !== body.username);
                setStore('favorability', next);
                return jsonRes({ success: true, data: next });
            }
        }

        if (ep === 'community.php') {
            const wall = await getStore('wall');
            if (method === 'GET') {
                if (action === 'admin') return jsonRes({ success: true, data: wall.filter((w) => !w.deleted).slice().reverse() });
                const pubWall = wall
                    .filter((w) => w.visibility === 'public' && w.status === 'approved' && !w.deleted)
                    .map((w) => Object.assign({}, w, {
                        reactions: w.reactions || { heart: 0, hug: 0, sparkles: 0 },
                        my_reactions: Array.isArray(w.my_reactions) ? w.my_reactions : []
                    }));
                return jsonRes({ success: true, token: 'demo-wall-token', data: pubWall });
            }
            if (action === 'submit') {
                wall.push({
                    id: 'wall_' + Date.now(), name: body.name || '匿名访客', message: body.message || '',
                    time: new Date().toISOString(), visibility: body.public ? 'public' : 'private',
                    status: body.public ? 'approved' : 'pending', reply: '', pinned: false, reactions: { heart: 0, hug: 0, sparkles: 0 }, my_reactions: []
                });
                setStore('wall', wall);
                return jsonRes({ success: true, message: body.public ? '演示模式下已自动公开展示在留言墙。' : '私密留言已保存至本地浏览器。' });
            }
            if (action === 'react') {
                const target = wall.find((w) => w.id === body.id);
                if (target) {
                    target.reactions = target.reactions || { heart: 0, hug: 0, sparkles: 0 };
                    target.my_reactions = target.my_reactions || [];
                    const idx = target.my_reactions.indexOf(body.emoji);
                    if (idx >= 0) { target.my_reactions.splice(idx, 1); target.reactions[body.emoji] = Math.max(0, (target.reactions[body.emoji] || 1) - 1); }
                    else { target.my_reactions.push(body.emoji); target.reactions[body.emoji] = (target.reactions[body.emoji] || 0) + 1; }
                    setStore('wall', wall);
                }
                return jsonRes({ success: true, data: target || {} });
            }
            if (action === 'moderate') {
                const idx = wall.findIndex((w) => w.id === body.id);
                if (idx >= 0) {
                    if (body.deleted === true) wall.splice(idx, 1);
                    else Object.assign(wall[idx], body);
                }
                setStore('wall', wall);
                return jsonRes({ success: true, message: '留言审核状态已更新' });
            }
        }

        if (ep === 'guest-messages.php') {
            const gs = await getStore('guest_messages');
            if (action === 'list') return jsonRes({ success: true, data: gs });
            if (action === 'save') {
                gs.unshift({ id: 'guest_' + Date.now(), message: body.message || '', time: new Date().toISOString().slice(0, 19).replace('T', ' '), read: false });
                setStore('guest_messages', gs);
                return jsonRes({ success: true, message: '留言已发送（本地演示）' });
            }
            if (action === 'read') {
                const g = gs.find((x) => x.id === body.id); if (g) g.read = true;
                setStore('guest_messages', gs);
                return jsonRes({ success: true, message: '已标记为已读' });
            }
            if (action === 'delete') {
                setStore('guest_messages', gs.filter((x) => x.id !== body.id));
                return jsonRes({ success: true, message: '留言已删除' });
            }
        }

        if (ep === 'music-library.php') {
            if (method === 'GET') {
                const c = await getStore('content');
                return jsonRes({ success: true, data: (c.music_player && c.music_player.playlist) || [] });
            }
            return unsupported();
        }

        if (ep === 'netease-public.php') return jsonRes({ success: true, data: { enabled: false, playlists: [] } });
        if (ep === 'netease.php') return method === 'GET' ? jsonRes({ success: true, data: { endpoint: '', connected: false, profile: null, enabled: false, use_cookie_for_tracks: false, selected: [], catalog: [], synced_at: '' }, message: '演示环境未连接外部网易云服务' }) : unsupported();
        if (ep === 'content-history.php') {
            if (action === 'list') return jsonRes({ success: true, data: [], storage: { temporary: true, message: '演示环境不提供快照。' } });
            return unsupported();
        }
        if (ep === 'save-background.php') return jsonRes({ success: true, message: '演示环境背景已模拟保存', data: { bg_mode: 'default', bg_image: '' } });
        if (ep === 'private-media.php') return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#2d213c"/><text x="60" y="45" fill="#efbdff" font-size="12" text-anchor="middle">Demo Image</text></svg>', { status: 200, headers: { 'Content-Type': 'image/svg+xml' } });
        if (ep === 'logout.php') return jsonRes({ success: true, message: '已退出演示后台' });
        if (ep === 'updater.php') {
            if (action === 'status') {
                return jsonRes({
                    success: true,
                    data: {
                        runtime: 'cloudflare',
                        current_version: '1.5.7',
                        upstream_repo: 'XiGuaOhh/LiquidHome',
                        github_repo: 'demo-user/LiquidHome',
                        github_repo_valid: true,
                        has_github_token: true,
                        deploy_workflow: 'deploy-cloudflare.yml',
                        cf_one_click_ready: true,
                        web_updater_enabled: false,
                        writable_ok: false,
                        zip_extension_ok: false,
                        can_rollback: false,
                        backups: []
                    }
                });
            }
            if (action === 'check') {
                return jsonRes({
                    success: true,
                    data: {
                        source: 'release',
                        upstream_repo: 'XiGuaOhh/LiquidHome',
                        current_version: '1.5.7',
                        latest_version: '1.5.7',
                        tag_name: 'v1.5.7',
                        release_name: 'LiquidHome v1.5.7（静态演示）',
                        release_notes: '包含 Round 7 数据无损恢复、PHP 回滚事务回撤与历史头像/背景保护等全部修复。',
                        published_at: '2026-12-09T00:00:00Z',
                        html_url: 'https://github.com/XiGuaOhh/LiquidHome/releases',
                        has_checksum: true,
                        has_update: false,
                        update_level: 'important',
                        advisory: '',
                        backup_recommended: false,
                        skipped_count: 0,
                        compare_url: '',
                        pending_releases: []
                    }
                });
            }
            if (action === 'deploy_status') {
                return jsonRes({
                    success: true,
                    data: {
                        configured: true,
                        github_repo: 'demo-user/LiquidHome',
                        deploy_workflow: 'deploy-cloudflare.yml',
                        actions_url: 'https://github.com/XiGuaOhh/LiquidHome/actions',
                        runs: [
                            { id: 1001, status: 'completed', conclusion: 'success', deploy_step_status: 'completed', deploy_step_conclusion: 'success', event: 'workflow_dispatch', head_sha: '141d550', created_at: '2026-12-09T00:00:00Z', updated_at: '2026-12-09T00:01:20Z', html_url: 'https://github.com/XiGuaOhh/LiquidHome/actions' }
                        ],
                        tracked_run: { id: 1001, status: 'completed', conclusion: 'success', deploy_step_status: 'completed', deploy_step_conclusion: 'success' }
                    }
                });
            }
            if (action === 'trigger_cf_update') return jsonRes({ success: true, message: '演示环境已模拟触发同步与 Cloudflare 部署', data: { workflow_run_id: 1001 } });
            return unsupported();
        }

        if (ep === 'api.php') {
            if (action === 'get_content' || action === 'get_admin_content') return jsonRes({ success: true, data: await getStore('content') });
            if (action === 'track_visit') return jsonRes({ success: true });
            if (action === 'save_message') {
                const msgs = await getStore('messages');
                msgs.unshift({ id: 'msg_' + Date.now(), name: body.name || '访客', contact: body.email || '', message: body.message || '', time: new Date().toISOString().slice(0, 19).replace('T', ' '), read: false, reply: '', public_reply: false });
                setStore('messages', msgs);
                return jsonRes({ success: true, message: '消息已发送（沙盒演示）' });
            }
            if (action === 'get_replies') {
                const msgs = (await getStore('messages')).filter((m) => m.reply && m.public_reply);
                return jsonRes({ success: true, data: msgs });
            }
            if (action === 'get_overview') {
                const posts = await getStore('posts');
                const albums = await getStore('photos');
                const wall = await getStore('wall');
                const gs = await getStore('guest_messages');
                const msgs = await getStore('messages');
                return jsonRes({
                    success: true,
                    data: {
                        today_pv: 42, today_uv: 18, total_pv: 1280, total_uv: 460,
                        series_14d: [
                            { date: '2026-12-01', pv: 64, uv: 25 }, { date: '2026-12-02', pv: 82, uv: 31 },
                            { date: '2026-12-03', pv: 59, uv: 22 }, { date: '2026-12-04', pv: 95, uv: 38 },
                            { date: '2026-12-05', pv: 112, uv: 44 }, { date: '2026-12-06', pv: 42, uv: 18 }
                        ],
                        counts: {
                            posts: posts.length, albums: albums.length,
                            pending_wall: wall.filter((w) => w.status === 'pending' && !w.deleted).length,
                            unread_guest: gs.filter((g) => !g.read).length,
                            unread_msg: msgs.filter((m) => !m.read).length
                        },
                        env: {
                            php_version: 'Static Demo (Browser)',
                            storage_driver: 'file',
                            storage_isolated: true, storage_writable: true, uploads_writable: true,
                            gd_enabled: true, webp_enabled: true, openssl_enabled: true,
                            mbstring_enabled: true, fileinfo_enabled: true,
                            upload_max_bytes: 12 * 1024 * 1024,
                            post_max_bytes: 32 * 1024 * 1024,
                            upload_max_label: '12 MB'
                        },
                        vrc_secret_configured: true
                    }
                });
            }
            if (action === 'save_content') {
                const c = Object.assign(await getStore('content'), body);
                setStore('content', c);
                return jsonRes({ success: true, message: '设置已保存到本地浏览器', data: c });
            }
            if (action === 'get_all_posts') return jsonRes({ success: true, data: await getStore('posts') });
            if (action === 'batch_update_posts_status' || action === 'batch_delete_posts') {
                const deleting = action === 'batch_delete_posts';
                const ids = new Set(Array.isArray(body.ids) ? body.ids : []);
                if (method !== 'POST' || !ids.size || (!deleting && typeof body.published !== 'boolean')) {
                    return jsonRes({ success: false, message: '请检查所选帖子及操作。' }, 422);
                }
                const posts = await getStore('posts');
                if (!posts.some((p) => ids.has(p.id))) return jsonRes({ success: false, message: '帖子不存在。' }, 404);
                const next = deleting ? posts.filter((p) => !ids.has(p.id)) :
                    posts.map((p) => ids.has(p.id) ? { ...p, published: body.published } : p);
                setStore('posts', next);
                return jsonRes({ success: true, message: '批量更改已保存至本地浏览器。' });
            }
            if (action === 'upload_post_image' || action === 'upload_post_cover') {
                return jsonRes({ success: true, message: '演示图片已模拟插入', data: { url: 'assets/demo-cover.svg' } });
            }
            if (action === 'save_post') {
                const posts = await getStore('posts');
                const rawId = typeof body.id === 'string' ? body.id.trim() : '';
                const postId = rawId || ('post_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6));
                const rec = Object.assign(
                    { created_at: '2026-12-06 12:00:00' },
                    body,
                    { id: postId, content: sanitizeHtmlBasic(body.content || '') }
                );
                const idx = posts.findIndex((p) => p.id === rec.id);
                if (idx >= 0) posts[idx] = rec; else posts.unshift(rec);
                setStore('posts', posts);
                return jsonRes({ success: true, message: '帖子已保存到本地浏览器', data: rec });
            }
            if (action === 'delete_post') {
                setStore('posts', (await getStore('posts')).filter((p) => p.id !== body.id));
                return jsonRes({ success: true, message: '帖子已删除' });
            }
            if (action === 'toggle_pin') {
                const posts = await getStore('posts');
                const p = posts.find((x) => x.id === body.id); if (p) p.pinned = !p.pinned;
                setStore('posts', posts);
                return jsonRes({ success: true, message: '置顶状态已更新' });
            }
            if (action === 'get_messages') return jsonRes({ success: true, data: await getStore('messages') });
            if (action === 'mark_read' || action === 'reply_message') {
                const messages = await getStore('messages');
                const msg = messages.find((m) => m.id === body.id);
                if (!msg) return jsonRes({ success: false, message: '消息不存在。' }, 404);
                msg.read = true;
                if (action === 'reply_message') Object.assign(msg, { reply: body.reply, public_reply: !!body.public_reply });
                setStore('messages', messages);
                return jsonRes({ success: true, message: '已保存至本地浏览器，演示环境不会发信。' });
            }
            if (action === 'delete_message') {
                setStore('messages', (await getStore('messages')).filter((m) => m.id !== body.id));
                return jsonRes({ success: true, message: '消息已删除' });
            }
            if (action === 'get_vrc_admin') {
                const c = await getStore('content');
                const vrc = await getStore('vrc_status');
                const vs = c.vrc_settings || { stealth_mode: false, show_world: true, hide_private_world: true, private_world_label: '私密空间', show_status_desc: true, show_duration: true, show_heatmap: true, show_profile_card: true, join_me_glow: true, friend_sync_enabled: false, alert_email_enabled: false, alert_email_to: '' };
                return jsonRes({
                    success: true,
                    data: {
                        vrc_public: c.vrc_public !== false,
                        vrc_settings: vs,
                        status: vrc,
                        updated_at: vrc.updated_at || '',
                        alert_state: { active: false },
                        pending_friends: Array.isArray(vrc._pending_friends) ? vrc._pending_friends : [],
                        ignored_count: 0,
                        secret_configured: true,
                        smtp_ready: false
                    }
                });
            }
            if (action === 'vrc_pending_action') {
                const vrc = await getStore('vrc_status');
                const favs = await getStore('favorability');
                const names = new Set((body.names || []).map((x) => String(x).toLowerCase()));
                if (body.op === 'import') {
                    (body.names || []).forEach((n) => {
                        if (!favs.some((f) => String(f.username).toLowerCase() === String(n).toLowerCase())) {
                            favs.push({ username: n, score: Number(body.score ?? -1), update_date: '2026-12-07' });
                        }
                    });
                    setStore('favorability', favs);
                }
                vrc._pending_friends = (vrc._pending_friends || []).filter((f) => !names.has(String(f.display_name).toLowerCase()));
                setStore('vrc_status', vrc);
                return jsonRes({ success: true, message: '演示队列操作已完成' });
            }
            if (action === 'get_smtp') return jsonRes({ success: true, data: { enabled: false, host: '', port: 465, encryption: 'ssl', username: '', from_name: 'LiquidHome', from_email: '', has_password: false } });
            if (action === 'get_operation_logs') return jsonRes({ success: true, data: await getStore('logs') });
            if (action === 'clear_operation_logs') return jsonRes({ success: true, data: setStore('logs', []) });
            if (action === 'list_backups') return jsonRes({ success: true, data: [] });
            return unsupported();
        }

        return unsupported();
    }

    window.fetch = function (resource, init) {
        const urlStr = typeof resource === 'string' ? resource : (resource && resource.url) || '';
        try {
            const parsed = new URL(urlStr, location.href);
            if (parsed.origin === location.origin && /(?:^|\/)admin\/[a-z0-9_-]+\.php$/i.test(parsed.pathname)) {
                return handleMock(parsed.href, init).catch(() => jsonRes({ success: false, message: '演示操作失败，请检查浏览器存储权限和剩余空间。' }, 500));
            }
        } catch (e) {}
        return rawFetch(resource, init);
    };
})();
`;
    fs.writeFileSync(path.join(OUT_DIR, 'demo-mock.js'), mockCode, 'utf8');
}

function injectMockIntoRootHtmls() {
    const htmls = fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('.html') && f !== 'post.html');
    for (const f of htmls) {
        const p = path.join(OUT_DIR, f);
        let html = fs.readFileSync(p, 'utf8');
        html = injectHeadScript(html, 'demo-mock.js?v=20261212-1');
        fs.writeFileSync(p, html, 'utf8');
    }
}

const relOut = path.relative(ROOT, OUT_DIR);
const topSegment = relOut.split(path.sep)[0];
const protectedDirs = new Set(['app', 'public', 'storage', 'storage.example', 'deploy', 'docs', 'scripts', '.git', '.github']);
if (!relOut || relOut.startsWith('..') || path.isAbsolute(relOut) || protectedDirs.has(topSegment)) {
    throw new Error(`Refusing to overwrite non-build output directory: ${OUT_DIR}`);
}
rmrf(OUT_DIR);
ensureDir(OUT_DIR);
copyTree(PUBLIC_DIR, OUT_DIR);
buildDemoData(path.join(OUT_DIR, 'demo-data'));
buildDemoMockJs();
injectMockIntoRootHtmls();
buildStaticPostHtml();
buildStaticAdminPages();
fs.writeFileSync(path.join(OUT_DIR, '.nojekyll'), '', 'utf8');
console.log('Static demo built at:', OUT_DIR);
