import { AdminConfig, Env, LH_APP_VERSION } from '../types';
import {
    checkRateLimit,
    initializeStore,
    isInstalled,
    logOperation,
    readKind,
} from '../db';
import {
    clearLoginAttempts,
    clearSessionCookieHeader,
    createSessionCookieHeader,
    getActiveSession,
    getClientIpAddress,
    hashPassword,
    issuePreCsrfCookie,
    recordLoginFailure,
    reserveLoginAttempt,
    revokeSession,
    verifyLoginPassword,
    verifyPreCsrf,
} from '../auth';
import {
    defaultContent,
    getPublicContent,
    getPublicPost,
    normalizeContent,
} from '../content';
import {
    adminPageCsp,
    BodyReadError,
    escapeHtml,
    htmlResponse,
    jsonResponse,
    limitStr,
    PUBLIC_PAGE_CSP,
    randomHex,
    readFormBody,
    readJsonBody,
    redirectResponse,
    timingSafeEqual,
    verifyOrigin,
} from '../security';
import { DASHBOARD_TEMPLATE } from '../generated/dashboard-template';
import { DEMO_SEED } from '../generated/demo-seed';
import { isShareableImage, resolveAbsoluteShareImage } from './public-meta';

const AUTH_BODY_MAX_BYTES = 64 * 1024;
const ADMIN_USERNAME = /^[a-zA-Z0-9_.-]{3,40}$/;

async function seedDatabase(env: Env, siteName: string, username: string, password: string, importDemo: boolean): Promise<AdminConfig | null> {
    const cleanSite = limitStr(siteName, 60) || 'XiGua_Ohh';
    const baseContent = importDemo && DEMO_SEED.content && typeof DEMO_SEED.content === 'object'
        ? normalizeContent({ ...(DEMO_SEED.content as Record<string, unknown>), site_name: cleanSite })
        : normalizeContent({ ...defaultContent(), site_name: cleanSite });

    const admin: AdminConfig = {
        username,
        password_hash: await hashPassword(password),
        session_version: crypto.randomUUID().replace(/-/g, ''),
        smtp: {
            enabled: false,
            provider: 'resend',
            host: '',
            port: 465,
            encryption: 'ssl',
            username: '',
            password: '',
            from_name: cleanSite,
            from_email: '',
        },
    };
    const claimed = await initializeStore(env, [
        ['content', baseContent],
        ['posts', importDemo && Array.isArray(DEMO_SEED.posts) ? DEMO_SEED.posts : []],
        ['photos', importDemo && Array.isArray(DEMO_SEED.photos) ? DEMO_SEED.photos : []],
        ['carousel', importDemo && DEMO_SEED.carousel && typeof DEMO_SEED.carousel === 'object'
            ? DEMO_SEED.carousel
            : { enabled: false, source: 'all', album_ids: [], node_keys: [], photo_keys: [], interval: 6, order: 'wall' }],
        ['favorability', importDemo && Array.isArray(DEMO_SEED.favorability) ? DEMO_SEED.favorability : []],
        ['wall', importDemo && Array.isArray(DEMO_SEED.wall) ? DEMO_SEED.wall : []],
        ['guest_messages', []],
        ['messages', []],
        ['music', {}],
        ['stats', {}],
        ['operation_logs', []],
        ['admin', admin],
    ]);
    return claimed ? admin : null;
}

export async function ensureEnvBootstrapped(env: Env): Promise<boolean> {
    if (await isInstalled(env)) return true;
    const u = String(env.ADMIN_USERNAME || '').trim();
    const p = String(env.ADMIN_PASSWORD || '');
    if (ADMIN_USERNAME.test(u) && p.length >= 8 && p.length <= 1024) {
        await seedDatabase(env, 'XiGua_Ohh', u, p, true);
        return true;
    }
    return false;
}

function renderInstallPage(opts: {
    csrf: string;
    nonce: string;
    errorMsg: string;
    siteName: string;
    username: string;
}): string {
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>初始化安装 · LiquidHome Serverless</title>
    <link rel="icon" href="../assets/app-icon.svg" type="image/svg+xml">
    <script nonce="${opts.nonce}">(function(r){try{var d=localStorage.getItem('gScheme')==='dark';r.setAttribute('data-g-scheme',d?'dark':'light');}catch(e){r.setAttribute('data-g-scheme','light');}})(document.documentElement);</script>
    <link rel="stylesheet" href="../style/glass-tokens.css?v=20261208-1">
    <link rel="stylesheet" href="../style/admin-glass.css?v=20261208-1">
</head>
<body>
    <div class="lh-bg" aria-hidden="true"></div>
    <main class="lh-auth-shell">
        <section class="lh-glass lh-auth-card" style="max-width:540px;">
            <div class="lh-auth-top">
                <a class="lh-brand-pill" href="../index.html">
                    <img src="../assets/avatar-default.svg" alt="LiquidHome">
                    <span>LiquidHome · Cloudflare</span>
                </a>
                <button type="button" class="lh-btn lh-btn-sm" id="schemeToggle">切换明暗</button>
            </div>
            <h1 class="lh-auth-title">无服务器一键初始化</h1>
            <p class="lh-auth-sub">已自动绑定 Cloudflare D1 数据库与 R2 存储桶，设置后台账号密码即可开箱使用。</p>
            ${opts.errorMsg ? `<div class="lh-alert lh-alert-err" role="alert">${escapeHtml(opts.errorMsg)}</div>` : ''}
            <form method="post" action="install.php">
                <input type="hidden" name="csrf_token" value="${escapeHtml(opts.csrf)}">
                <div class="lh-field">
                    <label for="installToken">安装口令（环境变量 INSTALL_TOKEN）</label>
                    <input class="lh-input" id="installToken" name="install_token" type="password" required placeholder="请输入部署时配置的 INSTALL_TOKEN">
                </div>
                <div class="lh-field">
                    <label for="siteName">站点名称</label>
                    <input class="lh-input" id="siteName" name="site_name" type="text" maxlength="60" value="${escapeHtml(opts.siteName)}" required>
                </div>
                <div class="lh-grid-2">
                    <div class="lh-field">
                        <label for="admUser">管理员账号（3–40 位字母数字）</label>
                        <input class="lh-input" id="admUser" name="username" type="text" maxlength="40" value="${escapeHtml(opts.username)}" required>
                    </div>
                    <div class="lh-field">
                        <label for="admPass">管理员密码（至少 8 位）</label>
                        <input class="lh-input" id="admPass" name="password" type="password" minlength="8" required>
                    </div>
                </div>
                <div class="lh-field">
                    <label for="admPass2">确认管理员密码</label>
                    <input class="lh-input" id="admPass2" name="password_confirm" type="password" minlength="8" required>
                </div>
                <div class="lh-row" style="margin:14px 0 18px;">
                    <label class="lh-switch"><input type="checkbox" name="import_demo" value="1" checked><span>导入开源示例内容（推荐，可随时在后台修改）</span></label>
                </div>
                <div class="lh-row" style="justify-content:space-between;">
                    <a class="lh-btn" href="../index.html">查看前台</a>
                    <button type="submit" class="lh-btn lh-btn-primary">完成初始化并进入后台</button>
                </div>
            </form>
        </section>
    </main>
    <script nonce="${opts.nonce}">
    document.getElementById('schemeToggle').addEventListener('click', function () {
        var root = document.documentElement;
        var next = root.getAttribute('data-g-scheme') === 'dark' ? 'light' : 'dark';
        root.setAttribute('data-g-scheme', next);
        try { localStorage.setItem('gScheme', next); } catch (e) {}
    });
    </script>
</body>
</html>`;
}

function renderLoginPage(opts: {
    csrf: string;
    nonce: string;
    siteName: string;
    avatarSrc: string;
    errorMsg: string;
}): string {
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>登录后台 - ${escapeHtml(opts.siteName)}</title>
    <link rel="icon" href="../assets/app-icon.svg" type="image/svg+xml">
    <script nonce="${opts.nonce}">(function(r){try{var d=localStorage.getItem('gScheme')==='dark';r.setAttribute('data-g-scheme',d?'dark':'light');var th=localStorage.getItem('gSiteTheme');if(th&&th!=='liquid-glass')r.setAttribute('data-g-theme',th);}catch(e){r.setAttribute('data-g-scheme','light');}})(document.documentElement);</script>
    <link rel="stylesheet" href="../style/glass-tokens.css?v=20261208-1">
    <link rel="stylesheet" href="../style/admin-glass.css?v=20261208-1">
</head>
<body>
    <div class="lh-bg" aria-hidden="true"></div>
    <main class="lh-auth-shell">
        <section class="lh-glass lh-auth-card">
            <div class="lh-auth-top">
                <a class="lh-brand-pill" href="../index.html">
                    <img src="${escapeHtml(opts.avatarSrc)}" alt="${escapeHtml(opts.siteName)}">
                    <span>${escapeHtml(opts.siteName)}</span>
                </a>
                <button type="button" class="lh-btn lh-btn-sm" id="schemeToggle">切换明暗</button>
            </div>
            <h1 class="lh-auth-title">管理控制台</h1>
            <p class="lh-auth-sub">Cloudflare 无服务器版 · 同步前台 Liquid Glass 体验</p>
            ${opts.errorMsg ? `<div class="lh-alert lh-alert-err" role="alert">${escapeHtml(opts.errorMsg)}</div>` : ''}
            <form method="post" action="index.php">
                <input type="hidden" name="csrf_token" value="${escapeHtml(opts.csrf)}">
                <div class="lh-field">
                    <label for="loginUser">管理员账号</label>
                    <input class="lh-input" id="loginUser" name="username" type="text" autocomplete="username" required autofocus>
                </div>
                <div class="lh-field">
                    <label for="loginPass">登录密码</label>
                    <input class="lh-input" id="loginPass" name="password" type="password" autocomplete="current-password" required>
                </div>
                <div class="lh-row" style="margin-top: 20px; justify-content: space-between;">
                    <a class="lh-btn" href="../index.html">返回前台</a>
                    <button type="submit" class="lh-btn lh-btn-primary">立即登录</button>
                </div>
            </form>
        </section>
    </main>
    <script nonce="${opts.nonce}">
    document.getElementById('schemeToggle').addEventListener('click', function () {
        var root = document.documentElement;
        var next = root.getAttribute('data-g-scheme') === 'dark' ? 'light' : 'dark';
        root.setAttribute('data-g-scheme', next);
        try { localStorage.setItem('gScheme', next); } catch (e) {}
    });
    </script>
</body>
</html>`;
}

export async function handleInstallPage(req: Request, env: Env): Promise<Response> {
    if (await ensureEnvBootstrapped(env)) {
        return redirectResponse('index.php');
    }
    const installToken = (env.INSTALL_TOKEN || '').trim();
    if (installToken.length < 16) {
        return jsonResponse({ success: false, message: '网页初始化尚未启用。请在 Cloudflare 配置安装密钥 INSTALL_TOKEN，再刷新此页。' }, 503);
    }
    const nonce = randomHex(16);
    const { token: csrf, setCookie } = await issuePreCsrfCookie(req, env);
    const headers = new Headers({ 'Content-Security-Policy': adminPageCsp(nonce) });
    if (setCookie) headers.append('Set-Cookie', setCookie);

    if (req.method === 'POST') {
        const url = new URL(req.url);
        const action = url.searchParams.get('action') || '';
        const ip = getClientIpAddress(req);

        if (action === 'test_db') {
            try {
                verifyOrigin(req);
                if (!(await checkRateLimit(env.DB, 'install_test_db', ip, 15, 60))) {
                    return jsonResponse({ success: false, message: '操作过于频繁，请稍后再试。' }, 429);
                }
                const body = await readJsonBody(req, AUTH_BODY_MAX_BYTES);
                const suppliedCsrf = req.headers.get('X-CSRF-Token') || String(body.csrf_token || '');
                if (!(await verifyPreCsrf(req, env, suppliedCsrf))) {
                    return jsonResponse({ success: false, message: '安全令牌无效，请刷新页面。' }, 403);
                }
                if (!timingSafeEqual(String(body.install_token || '').trim(), installToken)) {
                    return jsonResponse({ success: false, message: '安装口令不正确。' }, 422);
                }
                return jsonResponse({ success: true, message: 'Cloudflare D1 数据库与 R2 存储桶已自动连接并就绪！' });
            } catch (e) {
                if (e instanceof BodyReadError) return jsonResponse({ success: false, message: e.message }, e.status);
                return jsonResponse({ success: false, message: (e as Error).message }, 422);
            }
        }

        let siteName = 'XiGua_Ohh';
        let username = 'admin';
        let errorMsg = '';
        let errorStatus = 422;
        try {
            verifyOrigin(req);
            if (!(await checkRateLimit(env.DB, 'install_submit', ip, 10, 300))) {
                errorStatus = 429;
                throw new Error('操作过于频繁，请稍后再试。');
            }
            const fd = await readFormBody(req, AUTH_BODY_MAX_BYTES);
            const submittedCsrf = String(fd.get('csrf_token') || req.headers.get('X-CSRF-Token') || '');
            if (!(await verifyPreCsrf(req, env, submittedCsrf))) {
                throw new Error('安全令牌无效，请刷新页面。');
            }
            if (!timingSafeEqual(String(fd.get('install_token') || '').trim(), installToken)) {
                throw new Error('安装口令不正确，请核对环境变量 INSTALL_TOKEN。');
            }
            siteName = limitStr(fd.get('site_name') || 'XiGua_Ohh', 60) || 'XiGua_Ohh';
            username = String(fd.get('username') || '').trim();
            const password = String(fd.get('password') || '');
            const passwordConfirm = String(fd.get('password_confirm') || '');
            const importDemo = fd.get('import_demo') !== null && fd.get('import_demo') !== '0';

            if (!ADMIN_USERNAME.test(username)) {
                throw new Error('管理员账号需为 3–40 位字母、数字或 _.- 组合。');
            }
            if (password.length < 8 || password.length > 1024) {
                throw new Error('管理员密码长度需在 8–1024 个字符间。');
            }
            if (password !== passwordConfirm) {
                throw new Error('两次输入的管理员密码不一致。');
            }

            const admin = await seedDatabase(env, siteName, username, password, importDemo);
            if (!admin) return redirectResponse('index.php');
            await logOperation(env, ip, username, 'install', '完成 Cloudflare Serverless 初始化安装', 'ok');
            const { cookieHeader } = await createSessionCookieHeader(req, env, admin.username, admin.session_version);
            return redirectResponse('dashboard.php', 302, { 'Set-Cookie': cookieHeader });
        } catch (e) {
            errorMsg = (e as Error).message;
            if (e instanceof BodyReadError) errorStatus = e.status;
        }
        return htmlResponse(renderInstallPage({ csrf, nonce, errorMsg, siteName, username }), errorStatus, headers);
    }

    return htmlResponse(renderInstallPage({
        csrf,
        nonce,
        errorMsg: '',
        siteName: 'XiGua_Ohh',
        username: 'admin',
    }), 200, headers);
}

export async function handleLoginPage(req: Request, env: Env): Promise<Response> {
    if (!(await ensureEnvBootstrapped(env))) {
        return redirectResponse('install.php');
    }
    const existing = await getActiveSession(req, env);
    if (existing) {
        return redirectResponse('dashboard.php');
    }

    const nonce = randomHex(16);
    const { token: csrf, setCookie } = await issuePreCsrfCookie(req, env);
    const headers = new Headers({ 'Content-Security-Policy': adminPageCsp(nonce) });
    if (setCookie) headers.append('Set-Cookie', setCookie);

    const content = await getPublicContent(env);
    const siteName = String(content.site_name || 'XiGua_Ohh');
    const avatar = String(content.avatar || 'assets/avatar-default.svg');
    const avatarSrc = /^https?:\/\//i.test(avatar) ? avatar : '../' + avatar.replace(/^\/+/, '');
    let errorMsg = '';
    let errorStatus = 401;

    if (req.method === 'POST') {
        const isAjax = (req.headers.get('Accept') || '').toLowerCase().includes('application/json');
        const ip = getClientIpAddress(req);
        try {
            verifyOrigin(req);
            const fd = await readFormBody(req, AUTH_BODY_MAX_BYTES);
            const submittedCsrf = String(fd.get('csrf_token') || req.headers.get('X-CSRF-Token') || '');
            if (!(await verifyPreCsrf(req, env, submittedCsrf))) {
                throw new Error('安全令牌已失效，请刷新页面后重试。');
            }
            const username = String(fd.get('username') || '').trim();
            const password = String(fd.get('password') || '');
            if (!username || !password) {
                throw new Error('请输入管理员账号与密码。');
            }
            if (!ADMIN_USERNAME.test(username)) {
                throw new Error('管理员账号或密码错误。');
            }
            if (!(await reserveLoginAttempt(env, ip, username))) {
                errorStatus = 429;
                throw new Error('登录失败次数过多，请 15 分钟后再试。');
            }
            const admin = await readKind<AdminConfig | null>(env.DB, 'admin', null);
            const validPassword = await verifyLoginPassword(password, admin);
            if (!admin || !timingSafeEqual(admin.username, username) || !validPassword) {
                await recordLoginFailure(env, ip, username);
                throw new Error('管理员账号或密码错误。');
            }
            await clearLoginAttempts(env, ip, username);
            await logOperation(env, ip, username, 'login', '管理员登录成功', 'ok');
            const { cookieHeader } = await createSessionCookieHeader(req, env, admin.username, admin.session_version);
            if (isAjax) {
                return jsonResponse({ success: true, redirect: 'dashboard.php' }, 200, { 'Set-Cookie': cookieHeader });
            }
            return redirectResponse('dashboard.php', 302, { 'Set-Cookie': cookieHeader });
        } catch (e) {
            errorMsg = (e as Error).message;
            if (e instanceof BodyReadError) errorStatus = e.status;
            if (isAjax) {
                return jsonResponse({ success: false, message: errorMsg }, errorStatus);
            }
        }
    }

    return htmlResponse(renderLoginPage({ csrf, nonce, siteName, avatarSrc, errorMsg }), errorMsg ? errorStatus : 200, headers);
}

export async function handleDashboardPage(req: Request, env: Env): Promise<Response> {
    if (!(await ensureEnvBootstrapped(env))) {
        return redirectResponse('install.php');
    }
    const session = await getActiveSession(req, env);
    if (!session) {
        return redirectResponse('index.php');
    }
    const content = await getPublicContent(env);
    const siteName = String(content.site_name || 'XiGua_Ohh');
    const avatar = String(content.avatar || 'assets/avatar-default.svg');
    const avatarSrc = /^https?:\/\//i.test(avatar) ? avatar : '../' + avatar.replace(/^\/+/, '');

    const nonce = randomHex(16);
    const html = DASHBOARD_TEMPLATE
        .split('__LH_CSP_NONCE__').join(nonce)
        .split('__LH_CSRF__').join(escapeHtml(session.csrf))
        .split('__LH_SITE_NAME__').join(escapeHtml(siteName))
        .split('__LH_AVATAR_SRC__').join(escapeHtml(avatarSrc))
        .split('__LH_ADMIN_USER__').join(escapeHtml(session.username))
        .split('__LH_APP_VERSION__').join(escapeHtml(LH_APP_VERSION));

    return htmlResponse(html, 200, { 'Content-Security-Policy': adminPageCsp(nonce) });
}

export async function handleLogoutPage(req: Request, env: Env): Promise<Response> {
    if (req.method !== 'POST') {
        return redirectResponse('index.php');
    }
    const isAjax = (req.headers.get('Accept') || '').toLowerCase().includes('application/json');
    try {
        verifyOrigin(req);
    } catch (e) {
        return jsonResponse({ success: false, message: (e as Error).message }, 403);
    }
    const session = await getActiveSession(req, env);
    if (session) {
        let token = req.headers.get('X-CSRF-Token') || '';
        try {
            if (!token) {
                const ct = (req.headers.get('Content-Type') || '').toLowerCase();
                if (ct.includes('application/x-www-form-urlencoded') || ct.includes('multipart/form-data')) {
                    const fd = await readFormBody(req, AUTH_BODY_MAX_BYTES);
                    token = String(fd.get('csrf_token') || '');
                } else {
                    const body = await readJsonBody(req, AUTH_BODY_MAX_BYTES);
                    token = String(body.csrf_token || '');
                }
            }
        } catch (e) {
            if (e instanceof BodyReadError) return jsonResponse({ success: false, message: e.message }, e.status);
            throw e;
        }
        if (!token || !timingSafeEqual(token, session.csrf)) {
            return jsonResponse({ success: false, message: '安全令牌无效或已过期，请刷新后台页面。' }, 403);
        }
        await revokeSession(env, session);
        await logOperation(env, getClientIpAddress(req), session.username, 'logout', '退出后台登录', 'ok');
    }
    const headers = { 'Set-Cookie': clearSessionCookieHeader(req) };
    if (isAjax) {
        return jsonResponse({ success: true, message: '已退出登录。' }, 200, headers);
    }
    return redirectResponse('index.php', 302, headers);
}

export async function handleStandalonePostPage(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const id = url.searchParams.get('id') || '';
    const siteContent = await getPublicContent(env);
    const siteName = String(siteContent.site_name || '').trim() || 'LiquidHome';
    const introAnimEnabled = (siteContent.module_switches?.intro_animation ?? true) !== false;
    const post = siteContent.posts_enabled ? await getPublicPost(env, id) : null;
    const title = post?.title || '帖子暂不可用';
    const description = post ? limitStr(post.subtitle || title, 160) : '这篇帖子不存在或尚未公开。';
    const status = post ? 200 : 404;
    const avatarRaw = String(siteContent.avatar || '').trim();
    const coverRaw = post && typeof post.cover === 'string' ? post.cover.trim() : '';
    const shareImage = resolveAbsoluteShareImage(
        isShareableImage(coverRaw) ? coverRaw : (isShareableImage(avatarRaw) ? avatarRaw : 'assets/app-icon.svg'),
        url.origin
    );
    const faviconUrl = isShareableImage(avatarRaw) ? resolveAbsoluteShareImage(avatarRaw, url.origin) : '';
    const canonicalUrl = `${url.origin}/post.php${post ? `?id=${encodeURIComponent(post.id)}` : ''}`;

    const html = `<!DOCTYPE html>
<html lang="zh-CN"${introAnimEnabled ? '' : ' data-intro-off="1"'}>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
    <meta name="description" content="${escapeHtml(description)}">
    <meta itemprop="name" content="${escapeHtml(title)}">
    <meta itemprop="description" content="${escapeHtml(description)}">
    <meta itemprop="image" content="${escapeHtml(shareImage)}">
    <meta property="og:title" content="${escapeHtml(title)}">
    <meta property="og:description" content="${escapeHtml(description)}">
    <meta property="og:type" content="article">
    <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
    <meta property="og:image" content="${escapeHtml(shareImage)}">
    <meta name="twitter:card" content="summary">
    <meta name="twitter:title" content="${escapeHtml(title)}">
    <meta name="twitter:description" content="${escapeHtml(description)}">
    <meta name="twitter:image" content="${escapeHtml(shareImage)}">
    <meta name="color-scheme" content="light">
    <meta name="theme-color" content="#ddd8f4">
    <script src="js/theme-boot.js?v=20261208-1"></script>
    <title>${escapeHtml(title)} - ${escapeHtml(siteName)}</title>
    ${faviconUrl ? `<link rel="icon" href="${escapeHtml(faviconUrl)}">` : '<link rel="icon" href="assets/avatar-default.svg" type="image/svg+xml">'}
    <link rel="manifest" href="manifest.webmanifest">
    ${faviconUrl ? `<link rel="apple-touch-icon" href="${escapeHtml(faviconUrl)}">` : '<link rel="apple-touch-icon" href="assets/app-icon.svg">'}
    <link rel="stylesheet" href="style/word.css?v=4">
    <link rel="stylesheet" href="style/new.css?v=2">
    <link rel="stylesheet" href="style/pages.css?v=20261207-1">
    <link rel="stylesheet" href="style/music-player.css?v=6">
    <link rel="stylesheet" href="style/experience.css?v=20261006-3">
    <link rel="stylesheet" href="style/features.css?v=20261207-4"><link rel="stylesheet" href="style/netease-player.css?v=20261012-4">
    <script src="js/site-experience.js?v=20261006-2" defer></script>
    <script src="js/site-library.js?v=20261212-1" defer></script>
    <script src="js/site-search.js?v=20261008" defer></script>
    <script src="js/post-tools.js?v=20261212-1" defer></script>
    <script src="js/community.js?v=20261008" defer></script>
    <script src="js/pwa.js?v=20261013-3" defer></script>
    <link rel="stylesheet" href="style/glass-tokens.css?v=20261208-1">
    <link rel="stylesheet" href="style/glass.css?v=20261209-3">
    <script src="js/i18n.js?v=20261209-1" defer></script>
    <script src="js/glass.js?v=20261212-1" defer></script>
</head>
<body class="inner-page">
    <a class="skip-link" id="skipLink" href="#pageContent">跳到主要内容</a>
    <header class="xh-top-nav is-scrolled" id="topNav"><div class="xh-top-nav-inner">
        <a class="xh-nav-brand" href="index.html" aria-label="返回首页"><span class="xh-nav-brand-text">${escapeHtml(siteName)}</span></a>
        <button class="xh-nav-toggle" id="topNavToggle" type="button" aria-expanded="false" aria-controls="topNavLinks" aria-label="打开导航菜单"><span></span><span></span><span></span></button>
        <nav class="xh-nav-links" id="topNavLinks" aria-label="主导航"><a class="xh-nav-link" href="index.html">首页</a><a class="xh-nav-link is-active" href="posts.html">帖子</a><a class="xh-nav-link" href="photowall.html">照片墙</a><a class="xh-nav-link" href="favorability.html">好感度查询</a><a class="xh-nav-link" href="community.html">留言墙</a><a class="xh-nav-link" href="contact.html">联系</a></nav>
    </div></header>
    <main class="page-shell" id="pageContent">
        <article class="standalone-post feature-surface" data-has-ssr-title="1">
            <div class="standalone-post-nav"><a class="post-back-pill" href="posts.html">← 返回帖子列表</a></div>
            <h1 class="standalone-post-ssr-title">${escapeHtml(title)}</h1>
            <p class="standalone-post-meta">${escapeHtml(post?.created_at || '')}${description ? ' · ' + escapeHtml(description) : ''}</p>
            ${post ? `<div id="standalonePostContent" data-post-id="${escapeHtml(post.id)}"><p class="feature-empty">正在读取帖子…</p></div>` : '<p class="feature-empty">帖子不存在、尚未公开或已被移除。</p>'}
            <div class="standalone-post-nav" style="margin-top:26px;margin-bottom:0;"><a class="post-back-pill" href="posts.html">← 返回全部帖子</a></div>
        </article>
        <footer class="site-footer"><span class="lh-icp-slot">Powered by LiquidHome · by XiGua_Ohh</span></footer>
    </main><script src="js/top-nav.js?v=20261006" defer></script>
    <script src="js/global-shell.js?v=20261212-1" defer></script><script src="js/music-tools.js?v=20261212-1" defer></script><script src="js/global-nav.js?v=20261107-2" defer></script>
</body>
</html>`;

    return htmlResponse(html, status, { 'Cache-Control': 'no-cache', 'Content-Security-Policy': PUBLIC_PAGE_CSP });
}
