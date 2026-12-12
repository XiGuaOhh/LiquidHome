import assert from 'node:assert/strict';
import { checkPublicPosts } from './post-e2e.mjs';
import { checkBridge } from './bridge-e2e.mjs';
import { checkEditor } from './editor-e2e.mjs';
import { checkBackup, exchangeBackup } from './backup-e2e.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { testSandbox, getFreePort } from './test-env.mjs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const WRANGLER_BIN = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

const sandbox = testSandbox();
const local = { cwd: ROOT, env: sandbox.env, windowsHide: true };
// Build an offline config in the sandbox. Do not import .dev.vars, remote bindings, secrets or build hooks.
const { config, error } = ts.readConfigFile(path.join(ROOT, 'wrangler.jsonc'), ts.sys.readFile);
if (error) throw new Error('Cannot read wrangler.jsonc');
const localConfig = path.join(sandbox.dir, 'wrangler.json');
fs.writeFileSync(localConfig, JSON.stringify({
    name: 'lh-local-test', main: 'src/index.ts',
    compatibility_date: config.compatibility_date, compatibility_flags: config.compatibility_flags,
    assets: { ...config.assets, directory: 'assets' },
    d1_databases: [{ binding: 'DB', database_name: 'lh-test' }],
    r2_buckets: [{ binding: 'MEDIA', bucket_name: 'lh-test' }],
    vars: { APP_TIMEZONE: 'Asia/Shanghai', APP_SECRET: crypto.randomBytes(32).toString('hex') },
}));

class CookieClient {
    constructor(baseUrl) {
        this.baseUrl = baseUrl;
        this.cookies = new Map();
    }
    storeCookies(headers) {
        const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
        for (const raw of list) {
            const pair = raw.split(';', 1)[0];
            const eq = pair.indexOf('=');
            if (eq > 0) {
                const name = pair.slice(0, eq).trim();
                const val = pair.slice(eq + 1).trim();
                if (val === '' || /Max-Age=0/i.test(raw)) {
                    this.cookies.delete(name);
                } else {
                    this.cookies.set(name, val);
                }
            }
        }
    }
    cookieHeader() {
        return Array.from(this.cookies.entries())
            .map(([k, v]) => `${k}=${v}`)
            .join('; ');
    }
    async request(method, reqPath, opts = {}) {
        const url = new URL(reqPath, this.baseUrl);
        const headers = new Headers(opts.headers || {});
        if (!headers.has('Origin')) headers.set('Origin', this.baseUrl);
        if (!headers.has('Host')) headers.set('Host', url.host);
        const ck = this.cookieHeader();
        if (ck && !headers.has('Cookie')) headers.set('Cookie', ck);

        let body = opts.body;
        if (opts.json !== undefined) {
            headers.set('Content-Type', 'application/json');
            body = JSON.stringify(opts.json);
        } else if (opts.form !== undefined) {
            const params = new URLSearchParams(opts.form);
            headers.set('Content-Type', 'application/x-www-form-urlencoded');
            body = params.toString();
        }

        const res = await fetch(url.toString(), {
            method,
            headers,
            body,
            redirect: 'manual',
        });
        this.storeCookies(res.headers);
        const buf = Buffer.from(await res.arrayBuffer());
        const txt = buf.toString('utf8');
        return {
            status: res.status,
            headers: res.headers,
            buffer: buf,
            text: () => txt,
            json: () => JSON.parse(txt),
        };
    }
}

// 构造含虚假 EXIF (APP1) 段的真实合法 1x1 最小 JPEG 与合法 1x1 PNG
function buildJpegWithFakeExif() {
    const fakeExifText = Buffer.from('Exif\0\0SECRET_GPS_COORD_39.9N_116.4E', 'ascii');
    const app1Len = fakeExifText.length + 2;
    const app1 = Buffer.concat([
        Buffer.from([0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff]),
        fakeExifText,
    ]);
    // 最小有效 JPEG 帧（SOI + APP0 + APP1 + SOF0/DQT/DHT/SOS + EOI 结构，仅用于上传检测与 EXIF 段剥离测试）
    const sofAndBody = Buffer.from([
        0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    ]);
    const tail = Buffer.from([
        0xff, 0xdb, 0x00, 0x43, 0x00, ...Array(64).fill(1),
        0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
        0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x7f,
        0xff, 0xd9,
    ]);
    return Buffer.concat([Buffer.from([0xff, 0xd8]), sofAndBody, app1, tail]);
}

const TINY_PNG = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
);

async function waitForReady(baseUrl, child, getStderr, marker) {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) {
            throw new Error(`wrangler dev exited prematurely (${child.exitCode}):\n${getStderr()}`);
        }
        try {
            const res = await fetch(baseUrl + '/test-ready.txt', { redirect: 'manual' });
            if (res.status === 200 && await res.text() === marker) return;
        } catch {}
        await new Promise((r) => setTimeout(r, 350));
    }
    throw new Error(`Timed out waiting for wrangler dev.\n${getStderr()}`);
}

async function startWorker(installToken) {
    const tmpPersist = fs.mkdtempSync(path.join(sandbox.dir, 'lh-cf-e2e-'));
    const marker = crypto.randomBytes(16).toString('hex');
    fs.writeFileSync(path.join(sandbox.dir, 'assets', 'test-ready.txt'), marker);
    const port = await getFreePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    let stderrBuf = '';
    const wranglerProc = spawn(
        process.execPath,
        [
            WRANGLER_BIN,
            'dev',
            '--local', '--config', localConfig,
            '--ip',
            '127.0.0.1',
            '--port',
            String(port),
            '--persist-to',
            tmpPersist,
            '--var',
            `INSTALL_TOKEN:${installToken}`,
            '--var',
            'ADMIN_USERNAME:',
            '--var',
            'ADMIN_PASSWORD:',
            '--log-level',
            'error',
        ],
        { env: sandbox.env, cwd: sandbox.dir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    wranglerProc.stdout.on('data', (c) => { stderrBuf += c.toString(); });
    wranglerProc.stderr.on('data', (c) => { stderrBuf += c.toString(); });

    const stop = async () => {
        if (wranglerProc.exitCode === null) {
            if (process.platform === 'win32') {
                execFileSync('taskkill', ['/PID', String(wranglerProc.pid), '/T', '/F'], { ...local, stdio: 'ignore' });
            } else wranglerProc.kill();
        }
        await new Promise((r) => setTimeout(r, 400));
        try { fs.rmSync(tmpPersist, { recursive: true, force: true }); } catch {}
    };
    try {
        await waitForReady(baseUrl, wranglerProc, () => stderrBuf, marker);
        return { baseUrl, stop };
    } catch (error) {
        await stop();
        throw error;
    }
}

async function main() {
    console.log('[cf-e2e] Preparing CF assets & running TypeScript check...');
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-cf-assets.mjs')], { ...local, stdio: 'inherit' });
    execFileSync(process.execPath, [path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit'], { ...local, stdio: 'inherit' });

    // Keep Wrangler's watched tree and caches private even during parallel development.
    fs.cpSync(path.join(ROOT, 'worker/src'), path.join(sandbox.dir, 'src'), { recursive: true });
    fs.cpSync(path.join(ROOT, '.cf-assets'), path.join(sandbox.dir, 'assets'), { recursive: true });
    const unconfigured = await startWorker('');
    try {
        const client = new CookieClient(unconfigured.baseUrl);
        const install = await client.request('GET', '/admin/install.php');
        assert.equal(install.status, 503, 'Unconfigured public installation must be unavailable');
        assert.equal(install.headers.get('Set-Cookie'), null);
        assert.equal((await client.request('POST', '/admin/install.php', { form: {} })).status, 503);
    } finally {
        await unconfigured.stop();
    }

    const installToken = crypto.randomBytes(24).toString('hex');
    const { baseUrl, stop } = await startWorker(installToken);
    try {
        console.log(`[cf-e2e] wrangler dev ready at ${baseUrl}`);

        const admin = new CookieClient(baseUrl);
        const anon = new CookieClient(baseUrl);

        // 0. 静态资源及安全隔离检查
        const rootRes = await anon.request('GET', '/');
        assert.equal(rootRes.status, 200);
        const rootCsp = rootRes.headers.get('Content-Security-Policy') || '';
        assert.ok(rootCsp.includes("script-src 'self'") && !/script-src[^;]*'unsafe-inline'/.test(rootCsp), 'Root HTML must enforce strict script-src CSP');
        assert.ok(!/<script(?![^>]*\bsrc=)/i.test(rootRes.text()), 'Root HTML must not contain inline scripts');

        const homeRes = await anon.request('GET', '/index.html');
        assert.equal(homeRes.status, 200);
        assert.equal(homeRes.headers.get('X-Content-Type-Options'), 'nosniff');
        const homeCsp = homeRes.headers.get('Content-Security-Policy') || '';
        assert.ok(homeCsp.includes("script-src 'self'") && !/script-src[^;]*'unsafe-inline'/.test(homeCsp), 'Public HTML must enforce strict script-src CSP');
        assert.ok(!/<script(?![^>]*\bsrc=)/i.test(homeRes.text()), 'Public HTML must not contain inline scripts');
        assert.ok(homeRes.text().includes('LiquidHome'));
        assert.ok(!homeRes.text().split('</head>')[0].includes('XiGua_Ohh'), 'Static index.html head must not hardcode author nickname');
        assert.ok(homeRes.text().includes('<span class="xh-nav-brand-text">LiquidHome</span>'), 'Static index.html nav brand must be neutral');

        // 未安装时进入登录页必须重定向安装页，且未安装 API 返回 503
        const preLogin = await admin.request('GET', '/admin/index.php');
        assert.equal(preLogin.status, 302);
        assert.equal(preLogin.headers.get('Location'), 'install.php');
        const preApi = await anon.request('GET', '/admin/api.php?action=get_overview');
        assert.equal(preApi.status, 503);

        // 1. 安装流程与 INSTALL_TOKEN 校验
        const instGet = await admin.request('GET', '/admin/install.php');
        assert.equal(instGet.status, 200);
        const instCsrfMatch = /name="csrf_token" value="([a-f0-9]+)"/.exec(instGet.text());
        assert.ok(instCsrfMatch, 'install.php must render csrf_token');
        const instCsrf = instCsrfMatch[1];

        const tokenlessInstall = await admin.request('POST', '/admin/install.php', { form: { csrf_token: instCsrf } });
        assert.equal(tokenlessInstall.status, 422);
        assert.match(tokenlessInstall.text(), /安装口令不正确/);
        const tokenlessPrecheck = await admin.request('POST', '/admin/install.php?action=test_db', { json: { csrf_token: instCsrf } });
        assert.equal(tokenlessPrecheck.status, 422);
        assert.equal(tokenlessPrecheck.json().success, false);

        const badInst = await admin.request('POST', '/admin/install.php', {
            form: {
                csrf_token: instCsrf,
                install_token: 'wrong_token',
                site_name: 'CloudSite',
                username: 'cfadmin',
                password: 'CfPassword!2026',
                password_confirm: 'CfPassword!2026',
                import_demo: '1',
            },
        });
        assert.equal(badInst.status, 422);

        const okInst = await admin.request('POST', '/admin/install.php', {
            form: {
                csrf_token: instCsrf,
                install_token: installToken,
                site_name: 'CloudSite',
                username: 'cfadmin',
                password: 'CfPassword!2026',
                password_confirm: 'CfPassword!2026',
                import_demo: '1',
            },
        });
        assert.equal(okInst.status, 302);
        assert.equal(okInst.headers.get('Location'), 'dashboard.php');

        // 复访 install.php 已被锁定跳转
        assert.equal((await admin.request('GET', '/admin/install.php')).status, 302);

        // 2. Dashboard 与运行环境检测 + 改密使旧会话失效
        const dashRes = await admin.request('GET', '/admin/dashboard.php');
        assert.equal(dashRes.status, 200);
        const csrf = /<meta name="csrf-token" content="([a-f0-9]+)"/.exec(dashRes.text())?.[1] || '';
        assert.ok(csrf.length >= 32, 'Dashboard must emit valid CSRF meta tag');

        await exchangeBackup(admin, csrf);

        const ovRes = (await admin.request('GET', '/admin/api.php?action=get_overview')).json();
        assert.equal(ovRes.success, true);
        assert.equal(ovRes.data.env.runtime, 'cloudflare');
        assert.equal(ovRes.data.env.storage_driver, 'cloudflare-d1');
        assert.equal(ovRes.data.env.upload_max_bytes, 12 * 1024 * 1024);

        const loginClient = new CookieClient(baseUrl);
        const login = await loginClient.request('GET', '/admin/index.php');
        const loginCsrf = /name="csrf_token" value="([a-f0-9]+)"/.exec(login.text())?.[1];
        assert.ok(loginCsrf);
        const credentials = { csrf_token: loginCsrf, username: 'cfadmin', password: 'CfPassword!2026' };
        assert.equal((await loginClient.request('POST', '/admin/index.php', { form: credentials })).status, 302);
        const loggedInDashboard = await loginClient.request('GET', '/admin/dashboard.php');
        const logoutCsrf = /<meta name="csrf-token" content="([a-f0-9]+)"/.exec(loggedInDashboard.text())?.[1];
        assert.ok(logoutCsrf);
        const signedSessionBeforeLogout = loginClient.cookieHeader();
        assert.equal((await loginClient.request('POST', '/admin/logout.php', {
            headers: { 'Accept': 'application/json', 'X-CSRF-Token': logoutCsrf },
        })).status, 200);
        const retiredSession = await loginClient.request('GET', '/admin/api.php?action=get_overview', {
            headers: { 'Cookie': signedSessionBeforeLogout },
        });
        assert.equal(retiredSession.status, 401, 'Server must reject a signed session after logout');
        assert.equal((await admin.request('GET', '/admin/api.php?action=get_overview')).status, 200);

        for (let attempt = 0; attempt < 2; attempt++) {
            assert.equal((await loginClient.request('POST', '/admin/index.php', {
                form: { ...credentials, password: 'OrdinaryIncorrectPassword' },
            })).status, 401);
        }
        assert.equal((await loginClient.request('POST', '/admin/index.php', { form: credentials })).status, 302);
        const clearedDash = await loginClient.request('GET', '/admin/dashboard.php');
        const clearedCsrf = /<meta name="csrf-token" content="([a-f0-9]+)"/.exec(clearedDash.text())?.[1];
        assert.ok(clearedCsrf);
        assert.equal((await loginClient.request('POST', '/admin/logout.php', {
            headers: { 'Accept': 'application/json', 'X-CSRF-Token': clearedCsrf },
        })).status, 200);

        for (let attempt = 0; attempt < 8; attempt++) {
            assert.equal((await loginClient.request('POST', '/admin/index.php', {
                form: { ...credentials, password: 'OrdinaryIncorrectPassword' },
            })).status, 401);
        }
        assert.equal((await loginClient.request('POST', '/admin/index.php', { form: credentials })).status, 429);
        console.log('[cf-e2e] Worker setup, login limit and logout checks passed.');
        if (process.argv.includes('--auth-only')) return;

        // 3. 站点配置、主题、简介积木块、开场动画开关保存与公开脱敏
        const saveContentRes = await admin.request('POST', '/admin/api.php?action=save_content', {
            json: {
                site_name: 'CF_Site',
                theme_preset: 'cyber-aurora',
                allow_visitor_theme: true,
                default_lang: 'ja',
                favorability_enabled: true,
                vrc_public: true,
                contact: { qq: '77778888', email: 'cf@example.com', show_qq: false, show_email: true },
                projects: [
                    { title: 'VRCWorld', desc: 'vr', icon: 'vrchat', link: 'https://vrchat.com', enabled: true },
                    { title: 'DisabledLink', desc: 'no', icon: 'x', link: 'https://x.com/test', enabled: false },
                ],
                music_player: { enabled: true, mode: 'list', autoplay: false, default_volume: 30, playlist: [] },
                announcement: { enabled: false, text: 'SecretDraft', link: 'posts.html' },
                vrc_settings: { stealth_mode: false, hide_private_world: true, private_world_label: 'SecretRoom', alert_email_to: 'private@test.dev' },
                intro_blocks: [{ id: 'b1', type: 'tags', enabled: true, title: '标签', tone: 'accent', items: ['Cloudflare', 'Workers'] }],
                home_layout: [{ id: 'posts', enabled: true, span: 2, title: '最新动态' }, { id: 'about', enabled: true, span: 3, title: '关于' }],
                module_switches: { photowall: true, community: true, contact: true, quick_note: false, intro_animation: false, friends: true, language_switcher: true },
            },
            headers: { 'X-CSRF-Token': csrf },
        });
        assert.equal(saveContentRes.status, 200);

        const pubC = (await anon.request('GET', '/admin/api.php?action=get_content')).json().data;
        assert.equal(pubC.site_name, 'CF_Site');
        assert.equal(pubC.theme_preset, 'cyber-aurora');
        assert.equal(pubC.default_lang, 'ja');
        assert.equal(pubC.music_player.autoplay, false);
        assert.equal(pubC.music_player.default_volume, 30);
        assert.equal(pubC.contact.qq, '');
        assert.equal(pubC.contact.email, 'cf@example.com');
        assert.equal(pubC.projects.length, 1);
        assert.equal(pubC.projects[0].title, 'VRCWorld');
        assert.equal(pubC.announcement.text, '', 'Disabled announcement must not leak publicly');
        assert.equal('stealth_mode' in pubC.vrc_settings, false, 'Private VRC settings must be stripped');
        assert.equal(pubC.module_switches.intro_animation, false);
        assert.equal(pubC.module_switches.friends, true);
        assert.equal(pubC.module_switches.language_switcher, true);
        const admC = (await admin.request('GET', '/admin/api.php?action=get_admin_content')).json().data;
        assert.equal(admC.contact.qq, '77778888');
        assert.equal(admC.projects.length, 2);
        assert.equal((await anon.request('POST', '/admin/guest-messages.php?action=save', { json: { message: 'Quick note' } })).status, 404);
        assert.equal((await admin.request('POST', '/admin/api.php?action=save_content', {
            json: { module_switches: { photowall: false, community: false, contact: false, quick_note: true } }, headers: { 'X-CSRF-Token': csrf },
        })).status, 200);
        assert.equal((await anon.request('GET', '/admin/community.php?action=list')).status, 404);
        assert.equal((await admin.request('GET', '/admin/community.php?action=admin')).status, 200);
        assert.equal((await anon.request('GET', '/admin/photo-wall.php')).status, 404);
        assert.equal((await admin.request('GET', '/admin/photo-wall.php')).status, 200);
        assert.deepEqual((await anon.request('GET', '/admin/public-content.php?action=index')).json().data.albums, []);
        assert.equal((await anon.request('GET', '/admin/public-content.php?action=carousel')).status, 404);
        assert.equal((await anon.request('GET', '/admin/api.php?action=get_replies')).status, 404);
        assert.equal((await anon.request('POST', '/admin/api.php?action=save_message', { json: { message: 'Contact note' } })).status, 404);
        assert.equal((await anon.request('POST', '/admin/guest-messages.php?action=save', { json: { message: 'Quick note', website: 'example.com' } })).status, 422);
        assert.equal((await anon.request('POST', '/admin/guest-messages.php?action=save', { json: { message: 'Quick note', website: '' } })).status, 200);
        assert.equal((await admin.request('POST', '/admin/api.php?action=save_content', {
            json: { module_switches: { photowall: true, community: true, contact: true, quick_note: false } }, headers: { 'X-CSRF-Token': csrf },
        })).status, 200);

        // 4. R2 图片上传 + EXIF 剥离 + SVG 拒绝 + 草稿封面隔离 + /post.php SSR
        const jpegWithExif = buildJpegWithFakeExif();
        const fdCover = new FormData();
        fdCover.append('cover', new Blob([jpegWithExif], { type: 'image/jpeg' }), 'cover.jpg');
        fdCover.append('csrf_token', csrf);
        const covRes = (await admin.request('POST', '/admin/api.php?action=upload_post_cover', { body: fdCover })).json();
        assert.equal(covRes.success, true);
        const coverRel = covRes.data.url;
        assert.ok(coverRel.startsWith('admin/post-media.php?file=cover_'));
        assert.equal((await anon.request('GET', '/' + coverRel)).status, 404);
        assert.equal((await admin.request('GET', '/' + coverRel)).status, 200);
        const scheduled = await admin.request('POST', '/admin/api.php?action=save_post', {
            json: { id: 'cf_post_1', title: 'Scheduled Post', cover: coverRel, published: true, scheduled_at: '2099-01-01 00:00:00' },
            headers: { 'X-CSRF-Token': csrf },
        });
        assert.equal(scheduled.status, 200);
        assert.equal((await anon.request('GET', '/' + coverRel)).status, 404);

        // 保存为草稿后封面继续保留在私有 R2 存储。
        const draftRes = (await admin.request('POST', '/admin/api.php?action=save_post', {
            json: {
                id: 'cf_post_1',
                title: 'Serverless Test Post',
                format: 'html',
                content: '<p>Hello <script>alert(1)</script><strong>Workers</strong></p>',
                cover: coverRel,
                published: false,
            },
            headers: { 'X-CSRF-Token': csrf },
        })).json();
        assert.equal(draftRes.success, true);
        assert.ok(!draftRes.data.content.includes('<script>'));
        assert.equal((await anon.request('GET', '/' + coverRel)).status, 404, 'Draft cover must be isolated from public R2 path');
        assert.equal((await anon.request('GET', '/post.php?id=cf_post_1')).status, 404, 'Draft post SSR must return 404');

        // 发布文章后，媒体接口公开封面，并返回沙盒头和剥离元数据后的图片。
        await admin.request('POST', '/admin/api.php?action=batch_update_posts_status', {
            json: { ids: ['cf_post_1'], published: true },
            headers: { 'X-CSRF-Token': csrf },
        });
        const pubImgRes = await anon.request('GET', '/' + coverRel);
        assert.equal(pubImgRes.status, 200);
        assert.equal(pubImgRes.headers.get('X-Content-Type-Options'), 'nosniff');
        assert.ok((pubImgRes.headers.get('Content-Security-Policy') || '').includes('sandbox'));
        assert.ok(!pubImgRes.buffer.includes(Buffer.from('SECRET_GPS_COORD')), 'JPEG EXIF/APP1 metadata must be stripped');

        // SSR post.php 验证 200、严格 CSP 且带有 data-intro-off="1" 标记
        const ssrPost = await anon.request('GET', '/post.php?id=cf_post_1');
        assert.equal(ssrPost.status, 200);
        const ssrCsp = ssrPost.headers.get('Content-Security-Policy') || '';
        assert.ok(ssrCsp.includes("script-src 'self'") && !/script-src[^;]*'unsafe-inline'/.test(ssrCsp), 'SSR post.php must enforce strict script-src CSP');
        assert.ok(!/<script(?![^>]*\bsrc=)/i.test(ssrPost.text()), 'SSR post.php must not contain inline scripts');
        assert.ok(ssrPost.text().includes('Serverless Test Post'));
        assert.ok(ssrPost.text().includes('<span class="xh-nav-brand-text">CF_Site</span>') && !ssrPost.text().split('</head>')[0].includes('XiGua_Ohh'), 'SSR post.php must render configured site_name');
        assert.ok(ssrPost.text().includes('itemprop="name"') && ssrPost.text().includes(`content="${baseUrl}/${coverRel}"`), 'SSR post.php must inject absolute cover image for QQ/OG crawlers');
        assert.ok(ssrPost.text().includes('data-intro-off="1"'), 'SSR post.php must respect intro_animation=false');

        // 恶意 SVG 伪装成头像上传必须被 422 拒绝
        const fdSvg = new FormData();
        fdSvg.append('avatar', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], { type: 'image/png' }), 'bad.png');
        fdSvg.append('csrf_token', csrf);
        assert.equal((await admin.request('POST', '/admin/api.php?action=upload_avatar', { body: fdSvg })).status, 422);

        await checkEditor(admin, csrf);

        await checkPublicPosts(anon, 'cf_post_1', 'Hello Workers');

        // 5. 照片墙上传 + 保存 + 删除后回滚保留 R2 文件 + 轮播
        const fdPw = new FormData();
        fdPw.append('action', 'upload');
        fdPw.append('csrf_token', csrf);
        fdPw.append('images[]', new Blob([TINY_PNG], { type: 'image/png' }), 'pic.png');
        const pwUp = (await admin.request('POST', '/admin/photo-wall.php', { body: fdPw })).json();
        assert.equal(pwUp.success, true);
        assert.equal(pwUp.data.length, 1);
        await admin.request('POST', '/admin/photo-wall.php', {
            json: { version: (await admin.request('GET', '/admin/photo-wall.php')).json().version, albums: [{ id: 'alb1', title: 'R2相册', date: '2026-12-08', description: '', photos: pwUp.data, timeline: [] }] },
            headers: { 'X-CSRF-Token': csrf },
        });
        assert.equal((await anon.request('GET', '/' + pwUp.data[0].url)).status, 200);
        await admin.request('POST', '/admin/photo-wall.php', {
            json: { version: (await admin.request('GET', '/admin/photo-wall.php')).json().version, albums: [{ id: 'alb1', title: 'R2相册', date: '2026-12-08', description: '', photos: [], timeline: [] }] },
            headers: { 'X-CSRF-Token': csrf },
        });
        const cfPwHist = (await admin.request('GET', '/admin/content-history.php?action=list')).json().data;
        const cfPwSnap = cfPwHist.find((h) => h.kind === 'photos');
        assert.ok(cfPwSnap);
        assert.equal((await admin.request('POST', '/admin/content-history.php?action=restore', {
            json: { id: cfPwSnap.id }, headers: { 'X-CSRF-Token': csrf },
        })).status, 200);
        assert.equal((await anon.request('GET', '/' + pwUp.data[0].url)).status, 200, 'Photo wall rollback must not hit deleted R2 objects');

        // 6. 留言墙 + 联系私密图 + 悄悄话 + 好感度
        const wallInit = (await anon.request('GET', '/admin/community.php?action=list')).json();
        assert.ok(wallInit.token);
        const wallSub = (await anon.request('POST', '/admin/community.php?action=submit', {
            json: { name: 'CFVisitor', message: 'Hello D1!', public: true },
            headers: { 'X-Wall-Token': wallInit.token },
        })).json();
        assert.equal(wallSub.success, true);
        const wallAdmList = (await admin.request('GET', '/admin/community.php?action=admin')).json().data;
        const wallId = wallAdmList.find((item) => item.message === 'Hello D1!')?.id;
        assert.ok(wallId);
        await admin.request('POST', '/admin/community.php?action=moderate', {
            json: { id: wallId, status: 'approved', reply: 'Welcome' },
            headers: { 'X-CSRF-Token': csrf },
        });
        const wallPublic = (await anon.request('GET', '/admin/community.php?action=list')).json().data;
        assert.equal(wallPublic.find((item) => item.id === wallId)?.reply, 'Welcome');
        assert.equal((await admin.request('POST', '/admin/community.php?action=moderate', {
            json: { id: wallId, deleted: true },
            headers: { 'X-CSRF-Token': csrf },
        })).status, 200);
        const wallPublicAfterDel = (await anon.request('GET', '/admin/community.php?action=list')).json().data;
        const wallAdmAfterDel = (await admin.request('GET', '/admin/community.php?action=admin')).json().data;
        assert.ok(!wallPublicAfterDel.some((item) => item.id === wallId), 'Deleted wall entry must disappear from public list');
        assert.ok(!wallAdmAfterDel.some((item) => item.id === wallId), 'Deleted wall entry must disappear from admin list');

        const msgSave = (await anon.request('POST', '/admin/api.php?action=save_message', {
            json: { name: 'Alice', contact: 'alice@example.com', message: 'Private pic', image: `data:image/png;base64,${TINY_PNG.toString('base64')}` },
        })).json();
        assert.equal(msgSave.success, true);
        const admMsgs = (await admin.request('GET', '/admin/api.php?action=get_messages')).json().data;
        const privImgName = admMsgs[0].image;
        assert.ok(privImgName.startsWith('msg_'));
        assert.equal((await anon.request('GET', `/admin/private-media.php?file=${privImgName}`)).status, 401);
        assert.equal((await admin.request('GET', `/admin/private-media.php?file=${privImgName}`)).status, 200);

        await admin.request('POST', '/admin/favorability.php?action=save', {
            json: { username: 'VrcPal', score: 92 },
            headers: { 'X-CSRF-Token': csrf },
        });
        const favQ = (await anon.request('GET', '/admin/favorability.php?action=query&username=vrcpal')).json();
        assert.equal(favQ.found, true);
        assert.equal(favQ.data.score, 92);

        await checkBackup(admin, csrf, 'workers');

        // 7. VRChat Bridge HMAC + 防重放 + 私密房脱敏
        const vrcSecret = 'cf_vrc_secret_1234567890abcdef1234567890abcdef';
        await admin.request('POST', '/admin/api.php?action=save_vrc_secret', {
            json: { secret: vrcSecret },
            headers: { 'X-CSRF-Token': csrf },
        });
        const ts = String(Math.floor(Date.now() / 1000));
        const nonce = crypto.randomBytes(16).toString('hex');
        const vrcBody = JSON.stringify({
            display_name: 'CloudVRC',
            status: 'join me',
            instance_privacy: 'friends_plus',
            world_label: 'TopSecretInstance',
            today_seconds: 1200,
        });
        const signatureInput = `LH-VRC-2\nPOST\n/admin/vrc-ingest.php\nstatus\n${ts}\n${nonce}\n${vrcBody}`;
        const vrcSig = crypto.createHmac('sha256', vrcSecret).update(signatureInput).digest('hex');
        const vrcHeaders = { 'Content-Type': 'application/json', 'X-VRC-Timestamp': ts, 'X-VRC-Nonce': nonce, 'X-VRC-Signature': vrcSig };
        assert.equal((await anon.request('POST', '/admin/vrc-ingest.php', {
            body: vrcBody,
            headers: vrcHeaders,
        })).status, 200);
        assert.equal((await anon.request('POST', '/admin/vrc-ingest.php', {
            body: vrcBody,
            headers: vrcHeaders,
        })).status, 409, 'Replayed VRC request must return 409');
        const vrcPub = (await anon.request('GET', '/admin/vrc-status.php')).json().data;
        assert.equal(vrcPub.world_label, 'SecretRoom', 'Private world must be masked');
        assert.equal(vrcPub.profile.world_label, 'SecretRoom');
        assert.deepEqual(vrcPub.top_worlds, []);

        await checkBridge(admin, anon, csrf, vrcSecret);

        // 8. Resend 邮件配置保存
        await admin.request('POST', '/admin/api.php?action=save_smtp', {
            json: { enabled: true, provider: 'resend', password: 're_test_key_hidden', from_name: 'CF', from_email: 'hi@example.com' },
            headers: { 'X-CSRF-Token': csrf },
        });
        const mailRes = (await admin.request('GET', '/admin/api.php?action=get_smtp')).json().data;
        assert.equal(mailRes.provider, 'resend');
        assert.equal(mailRes.has_password, true);
        assert.ok(!JSON.stringify(mailRes).includes('re_test_key_hidden'));

        // 9. 备份导出与下载 + 修改密码验证
        const bkRes = (await admin.request('POST', '/admin/api.php?action=export_backup', {
            json: { note: 'cf_e2e' },
            headers: { 'X-CSRF-Token': csrf },
        })).json();
        assert.equal(bkRes.success, true);
        const dlRes = await admin.request('GET', `/admin/api.php?action=download_backup&file=${bkRes.data.filename}`);
        assert.equal(dlRes.status, 200);
        assert.equal(dlRes.json().format, 'liquidhome-backup-v1');
        const { checksum, ...withoutChecksum } = dlRes.json();
        assert.match(checksum, /^[a-f0-9]{64}$/);
        const missingChecksum = new FormData();
        missingChecksum.append('backup', new Blob([JSON.stringify(withoutChecksum)], { type: 'application/json' }), 'backup.json');
        missingChecksum.append('csrf_token', csrf);
        assert.equal((await admin.request('POST', '/admin/api.php?action=restore_backup', { body: missingChecksum })).status, 422);
        const restore = new FormData();
        restore.append('file', bkRes.data.filename);
        restore.append('csrf_token', csrf);
        assert.equal((await admin.request('POST', '/admin/api.php?action=restore_backup', { body: restore })).status, 200);

        // 10. Issue 1 (lh_posts 分表 + >256KB R2 大快照) & Issue 4 (messages/guest_messages 快照全链路)
        const bigPad = 'BigPostBlock_'.repeat(13000); // ~169 KB
        assert.equal((await admin.request('POST', '/admin/api.php?action=save_post', {
            json: { id: 'cf_big_1', title: 'Big Post 1', format: 'markdown', content_md: bigPad + 'V1', content: `<p>${bigPad}V1</p>`, published: true },
            headers: { 'X-CSRF-Token': csrf },
        })).status, 200);
        assert.equal((await admin.request('POST', '/admin/api.php?action=save_post', {
            json: { id: 'cf_big_2', title: 'Big Post 2', format: 'markdown', content_md: bigPad + 'V1', content: `<p>${bigPad}V1</p>`, published: true },
            headers: { 'X-CSRF-Token': csrf },
        })).status, 200);
        assert.equal((await admin.request('POST', '/admin/api.php?action=save_post', {
            json: { id: 'cf_big_1', title: 'Big Post 1 Updated', format: 'markdown', content_md: 'ShortV2', content: '<p>ShortV2</p>', published: true },
            headers: { 'X-CSRF-Token': csrf },
        })).status, 200);
        const allPostsCf = (await admin.request('GET', '/admin/api.php?action=get_all_posts')).json().data;
        assert.ok(allPostsCf.some((p) => p.id === 'cf_big_1') && allPostsCf.some((p) => p.id === 'cf_big_2'));

        const histListBig = (await admin.request('GET', '/admin/content-history.php?action=list')).json().data;
        const bigPostSnap = histListBig.find((h) => h.kind === 'posts' && h.bytes > 256 * 1024);
        assert.ok(bigPostSnap, 'Large posts snapshot >256 KB must be recorded');
        assert.equal((await admin.request('GET', `/admin/content-history.php?action=preview&id=${bigPostSnap.id}`)).status, 200);
        const bigDl = await admin.request('GET', `/admin/content-history.php?action=download&id=${bigPostSnap.id}`);
        assert.equal(bigDl.status, 200);
        assert.equal((await admin.request('POST', '/admin/content-history.php?action=restore', {
            json: { id: bigPostSnap.id }, headers: { 'X-CSRF-Token': csrf },
        })).status, 200);
        const restoredBig1 = (await admin.request('GET', '/admin/api.php?action=get_post&id=cf_big_1')).json().data;
        assert.ok(restoredBig1.content_md.endsWith('V1') && restoredBig1.content_md.length > 160000);

        await admin.request('POST', '/admin/api.php?action=save_content', {
            json: { module_switches: { quick_note: true, contact: true, photowall: true } },
            headers: { 'X-CSRF-Token': csrf },
        });
        assert.equal((await anon.request('POST', '/admin/guest-messages.php?action=save', {
            json: { message: 'CfSnapGuest', website: '' },
        })).status, 200);
        const bkRes2 = (await admin.request('POST', '/admin/api.php?action=export_backup', {
            json: { note: 'cf_msg_snap' }, headers: { 'X-CSRF-Token': csrf },
        })).json();
        const restore2 = new FormData();
        restore2.append('file', bkRes2.data.filename);
        restore2.append('csrf_token', csrf);
        assert.equal((await admin.request('POST', '/admin/api.php?action=restore_backup', { body: restore2 })).status, 200);
        const histMsgs = (await admin.request('GET', '/admin/content-history.php?action=list')).json().data;
        const cfMsgSnap = histMsgs.find((h) => h.kind === 'messages');
        const cfGuestSnap = histMsgs.find((h) => h.kind === 'guest_messages');
        assert.ok(cfMsgSnap && cfGuestSnap, 'CF backup restore must emit listable messages & guest_messages snapshots');
        for (const snap of [cfMsgSnap, cfGuestSnap]) {
            assert.equal((await admin.request('GET', `/admin/content-history.php?action=preview&id=${snap.id}`)).status, 200);
            assert.equal((await admin.request('GET', `/admin/content-history.php?action=download&id=${snap.id}`)).status, 200);
            assert.equal((await admin.request('POST', '/admin/content-history.php?action=restore', {
                json: { id: snap.id }, headers: { 'X-CSRF-Token': csrf },
            })).status, 200);
        }

        // 11. 在线更新端点安全与配置状态验证
        assert.equal((await anon.request('GET', '/admin/updater.php?action=status')).status, 401);
        const cfUpdStatus = await admin.request('GET', '/admin/updater.php?action=status');
        assert.equal(cfUpdStatus.status, 200);
        assert.equal(cfUpdStatus.json().data.runtime, 'cloudflare');
        assert.equal(cfUpdStatus.json().data.current_version, '1.5.7');
        assert.equal(cfUpdStatus.json().data.cf_one_click_ready, false);
        assert.equal((await admin.request('POST', '/admin/updater.php?action=trigger_cf_update', {
            json: { current_password: 'WrongPassword!' },
            headers: { 'X-CSRF-Token': csrf },
        })).status, 401);
        assert.equal((await admin.request('POST', '/admin/updater.php?action=trigger_cf_update', {
            json: { current_password: 'CfPassword!2026' },
            headers: { 'X-CSRF-Token': csrf },
        })).status, 422);

        // 12. 85 篇文章暂存原子恢复 & >20 MiB 文章总量下增量快照与删除不死锁测试
        const tplBackup = (await admin.request('GET', `/admin/api.php?action=download_backup&file=${bkRes2.data.filename}`)).json();
        const posts85 = Array.from({ length: 85 }, (_, i) => ({
            id: `cf_batch85_${i}`,
            title: `Batch85 Post ${i}`,
            format: 'markdown',
            content_md: `Batch content #${i}`,
            content: `<p>Batch content #${i}</p>`,
            published: true,
        }));
        tplBackup.data.posts = posts85;
        const batch85Bundle = {
            format: 'liquidhome-backup-v1',
            created_at: new Date().toISOString(),
            note: 'batch85_atomic_test',
            checksum: crypto.createHash('sha256').update(JSON.stringify(tplBackup.data)).digest('hex'),
            data: tplBackup.data,
        };
        const fd85 = new FormData();
        fd85.append('backup', new Blob([JSON.stringify(batch85Bundle)], { type: 'application/json' }), 'backup85.json');
        fd85.append('csrf_token', csrf);
        assert.equal((await admin.request('POST', '/admin/api.php?action=restore_backup', { body: fd85 })).status, 200);
        const restored85 = (await admin.request('GET', '/admin/api.php?action=get_all_posts')).json().data;
        assert.equal(restored85.length, 85, 'All 85 staged posts must be atomically restored');

        const megaChunk = 'M'.repeat(1200000); // format: 'html', 单篇 ~1.20 MB (<1.5 MiB 单篇上限)，19 篇 ~22.8 MB (>20 MiB 快照上限)
        for (let i = 0; i < 19; i++) {
            assert.equal((await admin.request('POST', '/admin/api.php?action=save_post', {
                json: {
                    id: `cf_mega_${i}`,
                    title: `Mega Post ${i}`,
                    format: 'html',
                    content: `<p>${megaChunk}</p>`,
                    published: true,
                },
                headers: { 'X-CSRF-Token': csrf },
            })).status, 200, `Failed saving mega post ${i}`);
        }
        assert.equal((await admin.request('POST', '/admin/api.php?action=delete_post', {
            json: { id: 'cf_mega_18' },
            headers: { 'X-CSRF-Token': csrf },
        })).status, 200, 'Deleting post when total posts > 20 MiB must not deadlock');
        const postDelList = (await admin.request('GET', '/admin/api.php?action=get_all_posts')).json().data;
        assert.ok(!postDelList.some((p) => p.id === 'cf_mega_18') && postDelList.some((p) => p.id === 'cf_mega_0'));

        const histAfterMega = (await admin.request('GET', '/admin/content-history.php?action=list')).json().data;
        const deltaSnap = histAfterMega.find((h) => h.kind === 'posts' && h.label.includes('增量'));
        assert.ok(deltaSnap, 'Over-20MiB post delete must emit an incremental posts_delta snapshot');
        const prevDelta = (await admin.request('GET', `/admin/content-history.php?action=preview&id=${deltaSnap.id}`)).json().data;
        assert.match(prevDelta.summary, /增量/);
        assert.equal((await admin.request('POST', '/admin/content-history.php?action=restore', {
            json: { id: deltaSnap.id }, headers: { 'X-CSRF-Token': csrf },
        })).status, 200);
        const postDeltaRestore = (await admin.request('GET', '/admin/api.php?action=get_all_posts')).json().data;
        const restoredMega = postDeltaRestore.find((p) => p.id === 'cf_mega_18');
        assert.ok(restoredMega && postDeltaRestore.some((p) => p.id === 'cf_mega_0'), 'Restoring delta snapshot must restore deleted post while keeping existing posts');
        assert.equal(restoredMega.content, `<p>${megaChunk}</p>`, 'Long post content >400KB must preserve full text without silent truncation');

        // 13. 超 20 MiB 文章现状下恢复有效旧备份（分块生成 posts_delta） & 超 1.5 MiB 单篇拒绝校验
        const fd85Again = new FormData();
        fd85Again.append('backup', new Blob([JSON.stringify(batch85Bundle)], { type: 'application/json' }), 'backup85_over20m.json');
        fd85Again.append('csrf_token', csrf);
        assert.equal((await admin.request('POST', '/admin/api.php?action=restore_backup', { body: fd85Again })).status, 200, 'Valid backup restore must succeed even when current posts exceed 20 MiB');
        const restored85AfterMega = (await admin.request('GET', '/admin/api.php?action=get_all_posts')).json().data;
        assert.equal(restored85AfterMega.length, 85);
        const histChunked = (await admin.request('GET', '/admin/content-history.php?action=list')).json().data;
        assert.ok(histChunked.some((h) => h.kind === 'posts' && h.label.includes('增量分块')), 'Restoring over >20 MiB posts must emit chunked posts_delta snapshots');

        const oversizeHtml = 'Z'.repeat(1700000); // > 1.5 MiB
        tplBackup.data.posts = [{ id: 'cf_too_big', title: 'Too Big', format: 'html', content: `<p>${oversizeHtml}</p>`, published: true }];
        const oversizeBundle = {
            format: 'liquidhome-backup-v1',
            created_at: new Date().toISOString(),
            checksum: crypto.createHash('sha256').update(JSON.stringify(tplBackup.data)).digest('hex'),
            data: tplBackup.data,
        };
        const fdOversize = new FormData();
        fdOversize.append('backup', new Blob([JSON.stringify(oversizeBundle)], { type: 'application/json' }), 'oversize.json');
        fdOversize.append('csrf_token', csrf);
        assert.equal((await admin.request('POST', '/admin/api.php?action=restore_backup', { body: fdOversize })).status, 422, 'Backup containing a post exceeding 1.5 MiB must be rejected instead of silently truncated');

        // 14. 5,001 篇短文恢复无静默截断 & 更换头像后旧头像被存活历史快照保留
        const posts5001 = Array.from({ length: 5001 }, (_, i) => ({
            id: `cf_p5001_${i}`,
            title: `P${i}`,
            format: 'html',
            content: `<p>${i}</p>`,
            published: true,
        }));
        tplBackup.data.posts = posts5001;
        const bundle5001 = {
            format: 'liquidhome-backup-v1',
            created_at: new Date().toISOString(),
            checksum: crypto.createHash('sha256').update(JSON.stringify(tplBackup.data)).digest('hex'),
            data: tplBackup.data,
        };
        const fd5001 = new FormData();
        fd5001.append('backup', new Blob([JSON.stringify(bundle5001)], { type: 'application/json' }), 'backup5001.json');
        fd5001.append('csrf_token', csrf);
        assert.equal((await admin.request('POST', '/admin/api.php?action=restore_backup', { body: fd5001 })).status, 200, 'Restoring 5,001 short posts must succeed without truncation');
        const restored5001 = (await admin.request('GET', '/admin/api.php?action=get_all_posts')).json().data;
        assert.equal(restored5001.length, 5001, 'All 5,001 restored posts must be preserved without truncating to 5,000');

        const fdCfAv1 = new FormData();
        fdCfAv1.append('avatar', new Blob([TINY_PNG], { type: 'image/png' }), 'cf_av1.png');
        fdCfAv1.append('csrf_token', csrf);
        const cfAv1 = (await admin.request('POST', '/admin/api.php?action=upload_avatar', { body: fdCfAv1 })).json().data.avatar;
        const fdCfAv2 = new FormData();
        fdCfAv2.append('avatar', new Blob([TINY_PNG], { type: 'image/png' }), 'cf_av2.png');
        fdCfAv2.append('csrf_token', csrf);
        const cfAv2 = (await admin.request('POST', '/admin/api.php?action=upload_avatar', { body: fdCfAv2 })).json().data.avatar;
        assert.notEqual(cfAv2, cfAv1);
        assert.equal((await anon.request('GET', '/' + cfAv1)).status, 200, 'CF old avatar referenced by surviving content snapshot must not be deleted');
        const cfHistAv = (await admin.request('GET', '/admin/content-history.php?action=list')).json().data;
        const cfAvSnap = cfHistAv.find((h) => h.kind === 'content' && h.label.includes('更换头像前'));
        assert.ok(cfAvSnap);
        assert.equal((await admin.request('POST', '/admin/content-history.php?action=restore', {
            json: { id: cfAvSnap.id }, headers: { 'X-CSRF-Token': csrf },
        })).status, 200);
        assert.equal((await anon.request('GET', '/admin/api.php?action=get_content')).json().data.avatar, cfAv1);
        assert.equal((await anon.request('GET', '/' + cfAv1)).status, 200);

        // 动态社交分享 Meta & PWA Manifest 验证（无 JS 爬虫可见）
        assert.equal((await admin.request('POST', '/admin/api.php?action=save_content', {
            json: { site_name: 'CF_Share_Site', intro: 'Share Meta Intro $1 & <safe>' },
            headers: { 'X-CSRF-Token': csrf },
        })).status, 200);
        for (const p of ['/', '/index.html', '/posts.html']) {
            const pageRes = await anon.request('GET', p);
            assert.equal(pageRes.status, 200);
            const html = pageRes.text();
            const headHtml = html.split('</head>')[0];
            assert.ok(headHtml.includes('CF_Share_Site'), `${p} head must inject configured site_name`);
            assert.ok(html.includes('<span class="xh-nav-brand-text">CF_Share_Site</span>'), `${p} nav brand must inject configured site_name`);
            assert.ok(!headHtml.includes('XiGua_Ohh'), `${p} head must not leak author nickname`);
            assert.ok(html.includes(`content="${baseUrl}/${cfAv1}"`), `${p} must inject absolute avatar share image URL`);
            assert.ok(html.includes(`href="${baseUrl}/${cfAv1}"`), `${p} must update icon href to uploaded raster avatar`);
        }
        const homeHtml = (await anon.request('GET', '/')).text();
        assert.ok(homeHtml.includes('Share Meta Intro $1 &amp; &lt;safe&gt;'), 'Home meta description must safely escape HTML and preserve $1');
        const manifestRes = await anon.request('GET', '/manifest.webmanifest');
        assert.equal(manifestRes.status, 200);
        const manifestJson = manifestRes.json();
        assert.equal(manifestJson.name, 'CF_Share_Site');
        assert.equal(manifestJson.icons[0].src, cfAv1);

        console.log('[cf-e2e] ALL CLOUDFLARE WORKERS + D1 + R2 E2E SUITES PASSED!');
    } finally {
        await stop();
    }
}

main().finally(sandbox.cleanup).catch((err) => {
    console.error('[cf-e2e] FAILED:', err);
    process.exit(1);
});
