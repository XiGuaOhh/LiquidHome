(function () {
    'use strict';

    const csrfMeta = document.querySelector('meta[name="csrf-token"]');
    const csrfToken = csrfMeta ? csrfMeta.getAttribute('content') || '' : '';

    const state = {
        content: null,
        introBlocks: [],
        homeLayout: [],
        themePreset: 'liquid-glass',
        posts: [],
        albums: [],
        albumsDirty: false,
        albumsVersion: '',
        albumsLoadId: 0,
        albumsSaving: false,
        albumsUploading: 0,
        albumOpen: new Set([0]),
        carousel: null,
        wall: [],
        messages: [],
        guest: [],
        favorability: [],
        favSelected: new Set(),
        favRules: null,
        vrcAdmin: null,
        vrcPendingSelected: new Set(),
        tracks: [],
        netease: null,
        history: [],
        backups: [],
        logs: [],
        bgFile: null,
        qrTimer: null,
        uploadMaxBytes: 10 * 1024 * 1024,
        postMaxBytes: 32 * 1024 * 1024,
        uploadMaxLabel: '10 MB',
        maxFileUploads: 20,
    };

    function fmtBytes(bytes) {
        if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
        if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
        return `${Math.round(bytes / 1024)} KB`;
    }

    async function encodeCanvasFile(bmp, w, h, mime, quality, origName) {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(bmp, 0, 0, w, h);
        const targetMime = mime === 'image/png' ? 'image/webp' : (mime === 'image/webp' ? 'image/webp' : 'image/jpeg');
        const ext = targetMime === 'image/webp' ? 'webp' : 'jpg';
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, targetMime, quality));
        if (!blob || blob.size <= 0) return null;
        const baseName = String(origName || 'image').replace(/\.[^.]+$/, '');
        return new File([blob], `${baseName}.${ext}`, { type: targetMime });
    }

    async function prepareImageForUpload(file, bizMaxBytes, maxEdge = 3200) {
        if (!file) throw new Error('请选择图片文件');
        const mime = String(file.type || '').toLowerCase();
        if (!/^image\/(jpeg|png|gif|webp)$/.test(mime)) {
            throw new Error(`「${file.name}」格式不受支持，仅支持 JPG、PNG、GIF、WebP 图片。`);
        }
        const srvLimit = state.uploadMaxBytes || bizMaxBytes;
        const hardLimit = Math.min(bizMaxBytes, Math.max(512 * 1024, Math.floor(srvLimit * 0.88)));
        if (file.size <= hardLimit) {
            return { file, compressed: false, origSize: file.size, finalSize: file.size };
        }
        if (mime === 'image/gif') {
            throw new Error(`GIF 动图「${file.name}」(${fmtBytes(file.size)}) 超过当前上传上限 (${fmtBytes(hardLimit)})，请压缩后重试或调大服务器上传限制。`);
        }
        if (typeof createImageBitmap !== 'function') {
            throw new Error(`「${file.name}」(${fmtBytes(file.size)}) 超过上限 (${fmtBytes(hardLimit)})，且当前浏览器不支持自动压缩。`);
        }
        const bmp = await createImageBitmap(file);
        try {
            const origMax = Math.max(bmp.width, bmp.height) || 1;
            const steps = [
                [Math.min(origMax, maxEdge), 0.88],
                [Math.min(origMax, 2400), 0.82],
                [Math.min(origMax, 1920), 0.76],
                [Math.min(origMax, 1600), 0.68],
                [Math.min(origMax, 1280), 0.60],
            ];
            let best = null;
            for (const [edge, quality] of steps) {
                const scale = Math.min(1, edge / origMax);
                const w = Math.max(1, Math.round(bmp.width * scale));
                const h = Math.max(1, Math.round(bmp.height * scale));
                const cand = await encodeCanvasFile(bmp, w, h, mime, quality, file.name);
                if (cand && (!best || cand.size < best.size)) best = cand;
                if (cand && cand.size <= hardLimit) {
                    return { file: cand, compressed: true, origSize: file.size, finalSize: cand.size };
                }
            }
            if (best && best.size <= hardLimit) {
                return { file: best, compressed: true, origSize: file.size, finalSize: best.size };
            }
            throw new Error(`「${file.name}」(${fmtBytes(file.size)}) 即使自动压缩后仍超过限制 (${fmtBytes(hardLimit)})，请更换小尺寸图片或调大服务器限制。`);
        } finally {
            bmp.close?.();
        }
    }

    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

    function esc(value) {
        return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
        }[ch]));
    }

    function toast(message, isErr = false) {
        const wrap = $('#lhToastWrap');
        if (!wrap) return;
        const el = document.createElement('div');
        el.className = 'lh-toast' + (isErr ? ' is-err' : '');
        el.textContent = message;
        wrap.appendChild(el);
        setTimeout(() => { el.remove(); }, 3200);
    }

    async function request(url, options = {}) {
        const opts = Object.assign({ credentials: 'same-origin', cache: 'no-store' }, options);
        const headers = Object.assign({}, opts.headers || {});
        if (opts.method && opts.method.toUpperCase() !== 'GET') {
            headers['X-CSRF-Token'] = csrfToken;
        }
        if (opts.json !== undefined) {
            headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(opts.json);
            delete opts.json;
        }
        opts.headers = headers;

        const res = await fetch(url, opts);
        let data;
        try {
            data = await res.json();
        } catch (e) {
            throw new Error('服务器响应格式无效（HTTP ' + res.status + '）');
        }
        if (!res.ok || !data || data.success === false) {
            throw new Error((data && data.message) || ('请求失败（HTTP ' + res.status + '）'));
        }
        return data;
    }

    function openModal(title, htmlContent, wide = false) {
        $('#lhModalTitle').textContent = title;
        const modal = $('.lh-modal');
        if (modal) modal.classList.toggle('lh-modal-wide', !!wide);
        const body = $('#lhModalBody');
        body.innerHTML = htmlContent;
        $('#lhModalBackdrop').hidden = false;
        return body;
    }

    function closeModal() {
        $('#lhModalBackdrop').hidden = true;
        const modal = $('.lh-modal');
        if (modal) modal.classList.remove('lh-modal-wide');
        $('#lhModalBody').innerHTML = '';
    }

    function mediaPreviewUrl(relOrAbs) {
        const s = String(relOrAbs || '').trim();
        if (!s) return '';
        if (/^https?:\/\//i.test(s)) return s;
        return '../' + s.replace(/^\/+/, '');
    }

    // ---------- 主题切换与导航 ----------
    function initChrome() {
        $('#schemeBtn').addEventListener('click', () => {
            const root = document.documentElement;
            const next = root.getAttribute('data-g-scheme') === 'dark' ? 'light' : 'dark';
            root.setAttribute('data-g-scheme', next);
            try { localStorage.setItem('gScheme', next); } catch (e) {}
        });

        const sidebar = $('#lhSidebar');
        $('#mobileMenuBtn').addEventListener('click', () => {
            sidebar.classList.toggle('is-open');
        });

        const titles = {
            overview: '概览与统计',
            site: '站点与外观',
            posts: '帖子管理',
            photos: '照片墙管理',
            interactions: '互动与好感度',
            media: '音乐与状态联动',
            smtp: '邮件通知',
            security: '数据与安全',
        };

        $('#lhNav').addEventListener('click', (e) => {
            const btn = e.target.closest('[data-section]');
            if (!btn) return;
            const sec = btn.getAttribute('data-section');
            $$('.lh-nav-item').forEach((n) => n.classList.toggle('is-active', n === btn));
            $$('[data-pane]').forEach((p) => { p.hidden = p.getAttribute('data-pane') !== sec; });
            $('#topbarTitle').textContent = titles[sec] || '管理控制台';
            sidebar.classList.remove('is-open');
            loadSection(sec);
        });

        $$('[data-subtabs]').forEach((bar) => {
            bar.addEventListener('click', (e) => {
                const tab = e.target.closest('[data-subtab]');
                if (!tab) return;
                const target = tab.getAttribute('data-subtab');
                const section = bar.closest('.lh-section');
                $$('[data-subtab]', bar).forEach((t) => t.classList.toggle('is-active', t === tab));
                $$('[data-subpane]', section).forEach((p) => {
                    p.hidden = p.getAttribute('data-subpane') !== target;
                });
            });
        });

        $('#lhModalClose').addEventListener('click', closeModal);
        $('#lhModalBackdrop').addEventListener('click', (e) => {
            if (e.target === $('#lhModalBackdrop')) closeModal();
        });
    }

    async function loadSection(sec) {
        try {
            if (sec === 'overview') await loadOverview();
            else if (sec === 'site') await loadSiteAndCarousel();
            else if (sec === 'posts') await loadPosts();
            else if (sec === 'photos') await loadPhotos();
            else if (sec === 'interactions') await loadInteractions();
            else if (sec === 'media') await loadMediaAndStatus();
            else if (sec === 'smtp') await loadSmtp();
            else if (sec === 'security') await loadSecurity();
        } catch (err) {
            toast(err.message, true);
        }
    }

    // ---------- 1. 概览 ----------
    async function loadOverview() {
        const res = await request('api.php?action=get_overview');
        const d = res.data;
        $('#statToday').textContent = `${d.today_pv} / ${d.today_uv}`;
        $('#statTotal').textContent = `累计 PV ${d.total_pv} · UV ${d.total_uv}`;
        $('#statPosts').textContent = `${d.counts.posts} 篇`;
        $('#statAlbums').textContent = `相册 ${d.counts.albums} 组`;
        $('#statWall').textContent = String(d.counts.pending_wall);
        const unreadAll = d.counts.unread_msg + d.counts.unread_guest;
        $('#statUnread').textContent = `${d.counts.unread_msg} / ${d.counts.unread_guest}`;

        const badge = $('#badgeInteract');
        const totalTodo = d.counts.pending_wall + unreadAll;
        badge.textContent = String(totalTodo);
        badge.hidden = totalTodo <= 0;

        const series = d.series_14d || [];
        const maxPv = Math.max(1, ...series.map((s) => s.pv));
        const chart = $('#pvChart');
        if (!series.length) {
            chart.innerHTML = '<div class="lh-empty" style="width:100%;">暂无访客统计数据</div>';
        } else {
            chart.innerHTML = series.map((s) => {
                const pct = Math.max(6, Math.round((s.pv / maxPv) * 100));
                return `<div class="lh-chart-col" title="${esc(s.date)}：PV ${s.pv} / UV ${s.uv}">
                    <div class="lh-chart-bar" style="height:${pct}%"></div>
                    <span class="lh-chart-lbl">${esc(s.date.slice(5))}</span>
                </div>`;
            }).join('');
        }

        const env = d.env || {};
        if (Number.isFinite(Number(env.upload_max_bytes)) && Number(env.upload_max_bytes) > 0) {
            state.uploadMaxBytes = Number(env.upload_max_bytes);
        }
        if (Number.isFinite(Number(env.post_max_bytes)) && Number(env.post_max_bytes) > 0) {
            state.postMaxBytes = Number(env.post_max_bytes);
        }
        if (env.upload_max_label) {
            state.uploadMaxLabel = String(env.upload_max_label);
        }
        if (Number.isFinite(Number(env.max_file_uploads)) && Number(env.max_file_uploads) >= 3) {
            state.maxFileUploads = Number(env.max_file_uploads);
        }
        const isCf = env.runtime === 'cloudflare';
        const uploadLow = !isCf && state.uploadMaxBytes < (4 * 1024 * 1024);
        const uploadHint = isCf
            ? `单图上限 ${state.uploadMaxLabel}（超限自动压缩）`
            : `${state.uploadMaxLabel}${uploadLow ? ' · 已启用自动压缩，建议 php.ini 调大到 20M' : '（超限自动压缩）'}`;
        const driverLabels = {
            mysql: 'MySQL / MariaDB',
            sqlite: 'SQLite 3',
            file: '本地隔离 JSON 文件',
            'cloudflare-d1': 'Cloudflare D1 (SQLite)',
        };
        const items = isCf
            ? [
                ['运行环境', 'Cloudflare Workers (Serverless)', true],
                ['程序版本', env.app_version || '2.0.0-cf', true],
                ['数据库引擎', driverLabels[env.storage_driver] || 'Cloudflare D1', true],
                ['媒体存储', 'Cloudflare R2 对象存储', true],
                ['前端缩略图/去 EXIF', '浏览器端 WebP 预处理已就绪', true],
                ['单图上传限制', uploadHint, true],
                ['发信通道', 'Resend HTTP 邮件 API', true],
                ['VRChat Bridge', d.vrc_secret_configured ? '已配置密钥' : '未配置密钥', true],
            ]
            : [
                ['PHP 版本', env.php_version || '--', true],
                ['存储引擎', driverLabels[env.storage_driver] || env.storage_driver || '本地文件', true],
                ['数据隔离 (storage/)', env.storage_isolated ? '已隔离于 Web 根外' : '警告：在 Web 根内', !!env.storage_isolated],
                ['storage/ 可写', env.storage_writable ? '正常' : '不可写', !!env.storage_writable],
                ['uploads/ 可写', env.uploads_writable ? '正常' : '不可写', !!env.uploads_writable],
                ['单图上传限制', uploadHint, !uploadLow],
                ['GD 缩略图扩展', env.gd_enabled ? (env.webp_enabled ? '支持 WebP' : '支持 PNG') : '未开启', !!env.gd_enabled],
                ['OpenSSL 扩展', env.openssl_enabled ? '正常' : '未开启', !!env.openssl_enabled],
                ['Mbstring / Fileinfo', (env.mbstring_enabled && env.fileinfo_enabled) ? '正常' : '部分缺失', !!(env.mbstring_enabled && env.fileinfo_enabled)],
                ['VRChat Bridge', d.vrc_secret_configured ? '已配置密钥' : '未配置密钥', true],
            ];
        $('#envChecks').innerHTML = items.map(([label, val, ok]) =>
            `<div class="lh-env-item"><span>${esc(label)}</span><span class="lh-badge ${ok ? 'lh-badge-ok' : 'lh-badge-warn'}">${esc(val)}</span></div>`
        ).join('');
    }

    // ---------- 2. 站点与外观 ----------
    async function loadSiteAndCarousel() {
        const [contentRes, carRes] = await Promise.all([
            request('api.php?action=get_admin_content'),
            request('home-carousel.php'),
        ]);
        const c = contentRes.data;
        state.content = c;
        state.carousel = carRes.data;

        $('#sbSiteName').textContent = c.site_name || 'LiquidHome';
        if (c.avatar) {
            const av = mediaPreviewUrl(c.avatar);
            $('#sbAvatar').src = av;
            $('#avatarPreview').src = av;
        }

        $('#cSiteName').value = c.site_name || '';
        $('#cTitlePrefix').value = c.title_prefix || '';
        $('#cTitle').value = c.title || '';
        $('#cIntro').value = c.intro || '';
        state.introBlocks = Array.isArray(c.intro_blocks) ? structuredClone(c.intro_blocks) : [];
        renderBioBlocks();

        $('#cIcpText').value = c.icp_text || '';
        $('#cIcpUrl').value = c.icp_url || '';
        $('#cAnnounceEnabled').checked = !!(c.announcement && c.announcement.enabled);
        $('#cAnnounceText').value = (c.announcement && c.announcement.text) || '';
        $('#cAnnounceLink').value = (c.announcement && c.announcement.link) || '';

        state.homeLayout = Array.isArray(c.home_layout) && c.home_layout.length
            ? structuredClone(c.home_layout)
            : structuredClone(DEFAULT_HOME_LAYOUT);
        renderHomeLayoutList();

        const ms = (c.module_switches && typeof c.module_switches === 'object') ? c.module_switches : {};
        $('#cPostsEnabled').checked = c.posts_enabled !== false;
        $('#mPhotowallEnabled').checked = ms.photowall !== false;
        if ($('#cFavPublic')) $('#cFavPublic').checked = c.favorability_enabled !== false;
        $('#mCommunityEnabled').checked = ms.community !== false;
        $('#mContactEnabled').checked = ms.contact !== false;
        if ($('#cVrcPublic')) $('#cVrcPublic').checked = c.vrc_public !== false;
        $('#mQuickNoteEnabled').checked = ms.quick_note !== false;
        if ($('#mIntroAnimationEnabled')) $('#mIntroAnimationEnabled').checked = ms.intro_animation !== false;
        if ($('#mFriendsEnabled')) $('#mFriendsEnabled').checked = ms.friends !== false;
        if ($('#projSectionEnabled')) $('#projSectionEnabled').checked = ms.friends !== false;
        if ($('#mLangSwitcherEnabled')) $('#mLangSwitcherEnabled').checked = ms.language_switcher !== false;
        if ($('#cDefaultLang')) $('#cDefaultLang').value = c.default_lang || 'zh-CN';
        $('#cLinkConfirm').checked = c.project_link_confirm !== false;

        state.themePreset = THEME_PRESETS.some((t) => t.id === c.theme_preset) ? c.theme_preset : 'liquid-glass';
        applyAdminThemePreview(state.themePreset, true);
        renderThemePresetGrid();
        if ($('#cAllowVisitorTheme')) $('#cAllowVisitorTheme').checked = !!c.allow_visitor_theme;
        $('#cAccentColor').value = /^#[0-9a-f]{6}$/i.test(c.accent_color || '') ? c.accent_color : '#d92b55';
        $('#bgMode').value = c.bg_mode === 'image' ? 'image' : 'default';
        $('#bgImageUrl').value = c.bg_image || '';
        $('#bgBlur').value = c.bg_blur ?? 8;
        $('#bgBlurVal').textContent = $('#bgBlur').value;
        $('#bgOpacity').value = c.bg_opacity ?? 72;
        $('#bgOpacityVal').textContent = $('#bgOpacity').value;

        $('#ctQq').value = (c.contact && c.contact.qq) || '';
        $('#ctWechat').value = (c.contact && c.contact.wechat) || '';
        $('#ctEmail').value = (c.contact && c.contact.email) || '';
        $('#ctGithub').value = (c.contact && c.contact.github) || '';
        if ($('#ctShowQq')) $('#ctShowQq').checked = !c.contact || c.contact.show_qq !== false;
        if ($('#ctShowWechat')) $('#ctShowWechat').checked = !c.contact || c.contact.show_wechat !== false;
        if ($('#ctShowEmail')) $('#ctShowEmail').checked = !c.contact || c.contact.show_email !== false;
        if ($('#ctShowGithub')) $('#ctShowGithub').checked = !c.contact || c.contact.show_github !== false;
        renderProjects(c.projects || []);

        const settings = carRes.data.settings;
        const catalog = carRes.data.catalog;
        $('#carEnabled').checked = !!settings.enabled;
        $('#carSource').value = settings.source === 'albums' ? 'albums' : 'all';
        $('#carInterval').value = settings.interval || 6;
        $('#carOrder').value = settings.order === 'random' ? 'random' : 'wall';
        $('#carAlbumPickWrap').hidden = $('#carSource').value !== 'albums';
        const picked = new Set(settings.album_ids || []);
        $('#carAlbumChecks').innerHTML = (catalog.albums || []).length
            ? catalog.albums.map((a) => `<label class="lh-switch"><input type="checkbox" class="car-album-cb" value="${esc(a.id)}" ${picked.has(a.id) ? 'checked' : ''}><span>${esc(a.title)} (${a.count})</span></label>`).join('')
            : '<span style="color:var(--g-text-2);font-size:13px;">请先在「照片墙管理」中添加相册</span>';
    }

    const THEME_PRESETS = [
        { id: 'liquid-glass',  name: '液态玻璃（经典）', desc: '粉紫天蓝通透流光玻璃', accent: '#d92b55', swatch: 'linear-gradient(135deg,#aa9ef2,#b3dbf3 60%,#d92b55)' },
        { id: 'sakura-milk',   name: '樱雪奶霜',         desc: '柔樱蜜桃圆润二次元风', accent: '#e64980', swatch: 'linear-gradient(135deg,#ffd2e4,#ffe9d6 60%,#e64980)' },
        { id: 'ocean-breeze',  name: '晴空海盐',         desc: '冰川蔚蓝清爽质感',     accent: '#0284c7', swatch: 'linear-gradient(135deg,#a6e1fa,#b8f2e6 60%,#0284c7)' },
        { id: 'minimal-paper', name: '极简白纸',         desc: 'Notion / Apple 杂志极简', accent: '#4f46e5', swatch: 'linear-gradient(135deg,#f6f6f3,#e5e7eb 60%,#4f46e5)' },
        { id: 'matcha-forest', name: '森系抹茶',         desc: '鼠尾草绿燕麦米白治愈', accent: '#2f855a', swatch: 'linear-gradient(135deg,#c6e6cb,#ece3c4 60%,#2f855a)' },
        { id: 'cyber-aurora',  name: '极光赛博',         desc: '极光紫青霓虹微光描边', accent: '#0891b2', swatch: 'linear-gradient(135deg,#22d3ee,#818cf8 60%,#0f172a)' },
    ];

    const DEFAULT_HOME_LAYOUT = [
        { id: 'about',   enabled: true,  span: 2, title: '关于我' },
        { id: 'vrc',     enabled: true,  span: 1, title: 'VRChat' },
        { id: 'photos',  enabled: true,  span: 3, title: '照片' },
        { id: 'posts',   enabled: false, span: 3, title: '最新动态' },
        { id: 'links',   enabled: true,  span: 1, title: '在别处找到我' },
        { id: 'contact', enabled: true,  span: 2, title: '联系我' },
    ];
    const LAYOUT_LABELS = {
        about: '关于我',
        vrc: 'VRChat 状态',
        photos: '照片轮播',
        posts: '最新动态',
        links: '在别处找到我',
        contact: '联系我',
    };
    const BIO_TYPE_LABELS = {
        text: '富文本段落',
        tags: '彩韵标签组',
        kv: '属性资料卡',
        quote: '语录 / 座右铭',
        stats: '数值 / 进度条',
        callout: '须知 / 提示卡',
    };

    function applyAdminThemePreview(presetId, syncStorage = false) {
        const root = document.documentElement;
        if (!presetId || presetId === 'liquid-glass') root.removeAttribute('data-g-theme');
        else root.setAttribute('data-g-theme', presetId);
        if (syncStorage) {
            try {
                if (!presetId || presetId === 'liquid-glass') localStorage.removeItem('gSiteTheme');
                else localStorage.setItem('gSiteTheme', presetId);
            } catch (e) {}
        }
    }

    function renderThemePresetGrid() {
        const grid = $('#themePresetGrid');
        if (!grid) return;
        grid.innerHTML = THEME_PRESETS.map((t) => `
            <button type="button" class="lh-theme-card ${state.themePreset === t.id ? 'is-active' : ''}" data-theme-preset="${esc(t.id)}">
                <div class="lh-theme-swatch" style="background:${t.swatch};"></div>
                <strong>${esc(t.name)}</strong>
                <span>${esc(t.desc)}</span>
            </button>
        `).join('');
    }

    function makeDefaultBioBlock(type) {
        const id = 'bio_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
        if (type === 'tags') return { id, type: 'tags', enabled: true, title: '标签与爱好', tone: 'accent', items: ['示例标签 A', '示例标签 B'] };
        if (type === 'kv') return { id, type: 'kv', enabled: true, title: '基本档案', items: [{ label: '常用称呼 / ID', value: '' }, { label: '活跃时段', value: '' }] };
        if (type === 'quote') return { id, type: 'quote', enabled: true, title: '', content: '写下一句喜欢的签名或座右铭…', author: '' };
        if (type === 'stats') return { id, type: 'stats', enabled: true, title: '个人偏好指标', items: [{ label: '示例项目', value: '85%', percent: 85 }] };
        if (type === 'callout') return { id, type: 'callout', enabled: true, title: '访客小提示', tone: 'info', content: '这里适合放访客须知、好感度说明或置顶提醒。' };
        return { id, type: 'text', enabled: true, title: '', content: '' };
    }

    function splitPlainIntroToBlocks(rawText) {
        const blocks = [[]];
        String(rawText || '').replace(/\r/g, '').split('\n').forEach((line) => {
            const t = line.trim();
            if (t) blocks[blocks.length - 1].push(t);
            else if (blocks[blocks.length - 1].length) blocks.push([]);
        });
        const nonEmpty = blocks.filter((b) => b.length);
        const result = [];
        nonEmpty.forEach((grp, idx) => {
            const id = 'bio_split_' + (idx + 1) + '_' + Date.now().toString(36).slice(-3);
            let title = '';
            let start = 0;
            const first = grp[0];
            if (grp.length > 1 && Array.from(first).length <= 12 && !/[，。！？!?,.；;：:\/|｜、=]/.test(first)) {
                title = first;
                start = 1;
            }
            const rest = grp.slice(start);
            const tagLineRe = /^[^：:，。！？!?；;]{1,48}$/;
            if (rest.length === 1 && tagLineRe.test(rest[0]) && /\s*[\/|｜、]\s*/.test(rest[0])) {
                const items = rest[0].split(/\s*[\/|｜、]\s*/).map((s) => s.trim()).filter(Boolean).slice(0, 24);
                if (items.length >= 2 && items.length <= 8) {
                    result.push({ id, type: 'tags', enabled: true, title, tone: 'accent', items });
                    return;
                }
            }
            const joined = rest.join('\n');
            if ((title + joined).includes('好感度') || rest.filter((l) => l.includes('=')).length >= 2) {
                result.push({ id, type: 'callout', enabled: true, title: title || '访客须知', tone: 'info', content: joined });
                return;
            }
            const kvLines = rest.filter((l) => /^[^：:]{1,20}[：:].{1,60}$/.test(l));
            if (rest.length >= 2 && kvLines.length === rest.length) {
                result.push({
                    id,
                    type: 'kv',
                    enabled: true,
                    title: title || '基本信息',
                    items: rest.map((l) => {
                        const m = l.match(/^([^：:]+)[：:]\s*(.+)$/);
                        return { label: m ? m[1].trim() : '', value: m ? m[2].trim() : l };
                    }),
                });
                return;
            }
            result.push({ id, type: 'text', enabled: true, title, content: joined });
        });
        return result;
    }

    function renderBioBlocks() {
        const list = $('#bioBlocksList');
        const hint = $('#bioModeHint');
        if (!list) return;
        const blocks = state.introBlocks || [];
        if (hint) {
            hint.textContent = blocks.length
                ? `当前已配置 ${blocks.length} 个积木块（前台优先展示积木内容）`
                : '当前尚未添加积木块，前台按下方「纯文本个人简介」渲染';
        }
        if (!blocks.length) {
            list.innerHTML = '<div class="lh-empty">还没有积木块，点击上方按钮添加，或点右上角「从下方纯文本一键拆分」即可秒转换！</div>';
            return;
        }
        list.innerHTML = blocks.map((b, i) => {
            const typeName = BIO_TYPE_LABELS[b.type] || b.type;
            let bodyHtml = '';
            if (b.type === 'text') {
                bodyHtml = `<textarea class="lh-textarea bio-field" data-bio-k="content" rows="3" placeholder="支持换行、**加粗**、==高亮==、[链接文字](https://...) 与裸网址自动可点">${esc(b.content || '')}</textarea>`;
            } else if (b.type === 'tags') {
                const tone = b.tone || 'accent';
                bodyHtml = `
                    <div class="lh-grid-2">
                        <div class="lh-field" style="margin:0;"><label>标签列表（用逗号或 / 分隔）</label><input class="lh-input bio-tags-input" value="${esc((b.items || []).join(', '))}" placeholder="例：MTF, 猫猫控, VRChat"></div>
                        <div class="lh-field" style="margin:0;"><label>胶囊配色</label>
                            <select class="lh-select bio-field" data-bio-k="tone">
                                <option value="accent" ${tone === 'accent' ? 'selected' : ''}>主题强调色</option>
                                <option value="blue" ${tone === 'blue' ? 'selected' : ''}>晴空蓝</option>
                                <option value="green" ${tone === 'green' ? 'selected' : ''}>青草绿</option>
                                <option value="amber" ${tone === 'amber' ? 'selected' : ''}>暖琥珀</option>
                                <option value="neutral" ${tone === 'neutral' ? 'selected' : ''}>极简中性灰</option>
                            </select>
                        </div>
                    </div>`;
            } else if (b.type === 'kv') {
                const items = Array.isArray(b.items) ? b.items : [];
                bodyHtml = `
                    <div class="lh-bio-sublist">
                        ${items.map((kv, ki) => `
                            <div class="lh-bio-subrow" data-sub-idx="${ki}">
                                <input class="lh-input bio-kv-k" placeholder="标签（如：擅长方向）" value="${esc(kv.label || '')}">
                                <input class="lh-input bio-kv-v" placeholder="内容（如：前端设计）" value="${esc(kv.value || '')}">
                                <button type="button" class="lh-btn lh-btn-sm lh-btn-danger bio-sub-del">删</button>
                            </div>
                        `).join('')}
                    </div>
                    <div><button type="button" class="lh-btn lh-btn-sm bio-sub-add">+ 添加一行资料</button></div>`;
            } else if (b.type === 'quote') {
                bodyHtml = `
                    <div class="lh-grid-2">
                        <input class="lh-input bio-field" data-bio-k="content" placeholder="签名或语录正文" value="${esc(b.content || '')}">
                        <input class="lh-input bio-field" data-bio-k="author" placeholder="出处/署名（可选）" value="${esc(b.author || '')}">
                    </div>`;
            } else if (b.type === 'stats') {
                const items = Array.isArray(b.items) ? b.items : [];
                bodyHtml = `
                    <div class="lh-bio-sublist">
                        ${items.map((st, si) => `
                            <div class="lh-bio-subrow is-stats" data-sub-idx="${si}">
                                <input class="lh-input bio-st-k" placeholder="指标名" value="${esc(st.label || '')}">
                                <input class="lh-input bio-st-v" placeholder="显示值（如 99%）" value="${esc(st.value || '')}">
                                <input class="lh-input bio-st-p" type="number" min="0" max="100" placeholder="进度0-100" value="${st.percent != null ? esc(st.percent) : ''}">
                                <button type="button" class="lh-btn lh-btn-sm lh-btn-danger bio-sub-del">删</button>
                            </div>
                        `).join('')}
                    </div>
                    <div><button type="button" class="lh-btn lh-btn-sm bio-sub-add">+ 添加一条数值</button></div>`;
            } else if (b.type === 'callout') {
                const tone = b.tone || 'accent';
                bodyHtml = `
                    <div class="lh-row" style="margin-bottom:6px;">
                        <select class="lh-select bio-field" data-bio-k="tone" style="width:160px;">
                            <option value="accent" ${tone === 'accent' ? 'selected' : ''}>主题高亮样式 ✨</option>
                            <option value="info" ${tone === 'info' ? 'selected' : ''}>柔和提示样式 💡</option>
                            <option value="warn" ${tone === 'warn' ? 'selected' : ''}>醒目提醒样式 ⚠️</option>
                        </select>
                    </div>
                    <textarea class="lh-textarea bio-field" data-bio-k="content" rows="3" placeholder="须知/规则内容，支持换行与链接">${esc(b.content || '')}</textarea>`;
            }
            return `
                <div class="lh-bio-item ${b.enabled === false ? 'is-disabled' : ''}" data-bio-idx="${i}">
                    <div class="lh-bio-head">
                        <label class="lh-switch"><input type="checkbox" class="bio-enable" ${b.enabled !== false ? 'checked' : ''}><span>启用</span></label>
                        <span class="lh-badge lh-badge-accent">${esc(typeName)}</span>
                        <input class="lh-input bio-field" data-bio-k="title" placeholder="模块小标题（可选）" value="${esc(b.title || '')}" style="flex:1;min-width:140px;">
                        <button type="button" class="lh-btn lh-btn-sm bio-up" ${i === 0 ? 'disabled' : ''}>↑</button>
                        <button type="button" class="lh-btn lh-btn-sm bio-down" ${i === blocks.length - 1 ? 'disabled' : ''}>↓</button>
                        <button type="button" class="lh-btn lh-btn-sm lh-btn-danger bio-del">删除</button>
                    </div>
                    ${bodyHtml}
                </div>
            `;
        }).join('');
    }

    function renderHomeLayoutList() {
        const list = $('#homeLayoutList');
        if (!list) return;
        const rows = state.homeLayout || [];
        list.innerHTML = rows.map((row, idx) => `
            <div class="lh-layout-row" data-layout-idx="${idx}">
                <label class="lh-switch"><input type="checkbox" class="hl-enable" ${row.enabled !== false ? 'checked' : ''}><span>显示</span></label>
                <span class="lh-badge">${esc(LAYOUT_LABELS[row.id] || row.id)}</span>
                <input class="lh-input hl-title" maxlength="40" value="${esc(row.title || LAYOUT_LABELS[row.id] || '')}" placeholder="前台卡片标题">
                <select class="lh-select hl-span">
                    <option value="1" ${Number(row.span) === 1 ? 'selected' : ''}>占 1 栏（窄卡）</option>
                    <option value="2" ${Number(row.span) === 2 ? 'selected' : ''}>占 2 栏（中宽）</option>
                    <option value="3" ${Number(row.span) === 3 ? 'selected' : ''}>占 3 栏（通栏）</option>
                </select>
                <div class="lh-row" style="gap:6px;">
                    <button type="button" class="lh-btn lh-btn-sm hl-up" ${idx === 0 ? 'disabled' : ''}>↑</button>
                    <button type="button" class="lh-btn lh-btn-sm hl-down" ${idx === rows.length - 1 ? 'disabled' : ''}>↓</button>
                </div>
            </div>
        `).join('');
    }

    const LINK_PLATFORMS = [
        { id: 'auto', name: '自动识别（按链接匹配）', color: '#6366f1', svg: '<path d="M10 14a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"/><path d="M14 10a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"/>' },
        { id: 'bilibili', name: '哔哩哔哩 Bilibili', color: '#fb7299', svg: '<path d="m9 3 3 3 3-3"/><rect x="3" y="6" width="18" height="14" rx="3"/><path d="M8 12v3M16 12v3"/>' },
        { id: 'douyin', name: '抖音 Douyin', color: '#1c1c1e', svg: '<path d="M14 4v10.2a4.5 4.5 0 1 1-3.7-4.43"/><path d="M14 4c1.15 2.75 3.05 4.35 6 4.6"/>' },
        { id: 'github', name: 'GitHub', color: '#24292f', svg: '<path d="M15 22v-3.9c.04-1-.35-1.75-1.05-2.25 3.45-.4 7.05-1.7 7.05-7.75A6 6 0 0 0 19.4 4c.15-.4.65-2-.15-4 0 0-1.3-.4-4.25 1.6A14.8 14.8 0 0 0 7 1.6C4.05-.4 2.75 0 2.75 0c-.8 2-.3 3.6-.15 4A6 6 0 0 0 1 8.1c0 6.05 3.6 7.35 7.05 7.75-.55.4-.9 1-1.05 1.75-.95.45-3.35 1.25-4.85-1.4 0 0-.9-1.65-2.6-1.75"/><path d="M9 22v-3.9"/>' },
        { id: 'gitee', name: 'Gitee 码云', color: '#c71d23', svg: '<path d="M12 2a10 10 0 1 0 10 10v-1h-9v4h5a6 6 0 1 1-1.75-6.25"/>' },
        { id: 'x', name: 'X / Twitter', color: '#14171a', svg: '<path d="M4 4l16 16M20 4 4 20"/>' },
        { id: 'weibo', name: '微博 Weibo', color: '#e6162d', svg: '<path d="M18.5 11.5c2.3 1.15 2.65 3.4.8 5.35-2.55 2.7-8.15 3.55-12.25 1.85-3.5-1.45-4.45-4.35-2.1-6.55 1.15-1.1 2.8-1.75 4.45-2.1.75-.15 1.1-.45.8-1.25-.5-1.35.55-2.95 2.35-3.75 2.25-1 5.05-.65 5.65.85.35.9-.05 1.8-1.05 2.7"/><circle cx="10.5" cy="14.2" r="2.1"/>' },
        { id: 'zhihu', name: '知乎 Zhihu', color: '#0084ff', svg: '<path d="M3 4h8M7 4v4.5M3 9h8M7 9c0 4-1.4 7.15-4.2 9.45M7 12l4 5"/><path d="M14 5h7v12h-4l-3 3V5Z"/>' },
        { id: 'xiaohongshu', name: '小红书', color: '#ff2442', svg: '<path d="M5 4v6c0 4 2.3 7 7 9 4.7-2 7-5 7-9V4"/><path d="M8 8h8M8 12h8M10 4v12M14 4v12"/>' },
        { id: 'youtube', name: 'YouTube', color: '#ff0033', svg: '<path d="M21.6 7.2a2.9 2.9 0 0 0-2-2C17.8 4.7 12 4.7 12 4.7s-5.8 0-7.6.5a2.9 2.9 0 0 0-2 2A30 30 0 0 0 2 12a30 30 0 0 0 .4 4.8 2.9 2.9 0 0 0 2 2c1.8.5 7.6.5 7.6.5s5.8 0 7.6-.5a2.9 2.9 0 0 0 2-2A30 30 0 0 0 22 12a30 30 0 0 0-.4-4.8Z"/><path d="m10 15.5 5-3.5-5-3.5v7Z"/>' },
        { id: 'twitch', name: 'Twitch', color: '#9146ff', svg: '<path d="M4 3h17v12l-5 5h-4l-3 3v-3H4V3Z"/><path d="M12 8v4M16 8v4"/>' },
        { id: 'discord', name: 'Discord', color: '#5865f2', svg: '<path d="M7.5 6.2A14 14 0 0 1 12 5.5a14 14 0 0 1 4.5.7c2 3 2.65 5.95 2.35 8.85-1.4 1.1-2.8 1.75-4.2 2.1l-1-1.35c.7-.25 1.35-.6 1.95-1.05-2.4 1.1-4.8 1.1-7.2 0 .6.45 1.25.8 1.95 1.05l-1 1.35c-1.4-.35-2.8-1-4.2-2.1-.3-2.9.35-5.85 2.35-8.85Z"/><circle cx="9.5" cy="11.5" r="1"/><circle cx="14.5" cy="11.5" r="1"/>' },
        { id: 'vrchat', name: 'VRChat', color: '#1778ff', svg: '<rect x="3" y="6" width="18" height="12" rx="3"/><path d="m7.5 10 2.5 4.5 2.5-4.5M14.5 10h2.2a1.3 1.3 0 0 1 0 2.6h-2.2V10Zm0 2.6 2.5 2"/>' },
        { id: 'qq', name: 'QQ / 群聊', color: '#12b7f5', svg: '<path d="M12 3c-3.4 0-5.6 2.5-5.6 5.9v1.5c-1.1 1-1.9 2.4-1.9 3.7 0 .9.5 1.3 1.2.9.4-.2.8-.6 1.1-1.1.5 1.3 1.5 2.3 2.8 2.8-.8.4-1.5 1.1-1.5 1.8 0 .8 1.5 1.2 3.9 1.2s3.9-.4 3.9-1.2c0-.7-.7-1.4-1.5-1.8 1.3-.5 2.3-1.5 2.8-2.8.3.5.7.9 1.1 1.1.7.4 1.2 0 1.2-.9 0-1.3-.8-2.7-1.9-3.7V8.9C17.6 5.5 15.4 3 12 3Z"/>' },
        { id: 'wechat', name: '微信 / 公众号', color: '#07c160', svg: '<path d="M14 15.5c-1.15.65-2.5 1-4 1-4.4 0-8-2.75-8-6.15S5.6 4.2 10 4.2s8 2.75 8 6.15c0 .55-.1 1.1-.3 1.6"/><path d="M15.5 10.5c3.6 0 6.5 2.25 6.5 5s-2.9 5-6.5 5c-.95 0-1.85-.15-2.65-.45L9.5 22l.8-2.5C9.5 18.65 9 17.65 9 16.5c0-3.3 2.9-6 6.5-6Z"/>' },
        { id: 'telegram', name: 'Telegram', color: '#229ed9', svg: '<path d="m21 4-3.2 16-5.15-3.7-2.7 2.6.4-4.65L18 7.3l-9.4 5.9L4 11.7 21 4Z"/>' },
        { id: 'steam', name: 'Steam', color: '#1b2838', svg: '<circle cx="15.5" cy="8.5" r="4"/><circle cx="15.5" cy="8.5" r="1.7"/><circle cx="7" cy="17" r="3"/><path d="m9.7 15.8 3.2-3.7M2.5 13.5l2.1.9"/>' },
        { id: 'instagram', name: 'Instagram', color: '#e1306c', svg: '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".9"/>' },
        { id: 'netease', name: '网易云音乐', color: '#e60026', svg: '<circle cx="12" cy="12" r="9"/><path d="M13 7.5v6.2a2.3 2.3 0 1 1-1.6-2.2V8.8l3.6-1"/>' },
        { id: 'spotify', name: 'Spotify', color: '#1db954', svg: '<circle cx="12" cy="12" r="9"/><path d="M7.5 9.8c3.2-.9 6.5-.6 9.3.8M8.2 13c2.6-.7 5.3-.5 7.6.7M8.9 16c2-.5 4-.3 5.8.6"/>' },
        { id: 'qqmusic', name: 'QQ音乐', color: '#12b76a', svg: '<circle cx="12" cy="12" r="9"/><path d="M13.5 7v7a2.5 2.5 0 1 1-2-2.45V8.3l4.5-.9"/>' },
        { id: 'pixiv', name: 'Pixiv', color: '#0096fa', svg: '<path d="M8 5v14M8 6.5h4.8a4.2 4.2 0 0 1 0 8.4H8"/>' },
        { id: 'afdian', name: '爱发电', color: '#946ce6', svg: '<path d="M12 20.5s-7-4.5-7-9.8A4.2 4.2 0 0 1 12 7.8a4.2 4.2 0 0 1 7 2.9c0 5.3-7 9.8-7 9.8Z"/>' },
        { id: 'xianyu', name: '闲鱼', color: '#eab308', svg: '<path d="M4 12c2.1-4.4 5.25-6.6 9.45-6.6 2.7 0 4.88 1.08 6.55 3.25-1.8 5.3-5.1 8.35-9.9 9.15L4 12Z"/><circle cx="15.8" cy="9.7" r="1"/><path d="M5 17c2.1.2 4-.35 5.7-1.65"/>' },
        { id: 'linkedin', name: 'LinkedIn', color: '#0a66c2', svg: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M7.5 10.5V17M7.5 7.5v.1M11.5 17v-6.5m0 2a2.5 2.5 0 0 1 5 0V17"/>' },
        { id: 'email', name: '邮箱 Email', color: '#4c6cf5', svg: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7.5 8 5.5 8-5.5"/>' },
        { id: 'blog', name: '博客 / 主页', color: '#6366f1', svg: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5Z"/><path d="M8 7h8M8 11h8M8 15h5"/>' },
        { id: 'rss', name: 'RSS 订阅', color: '#f26522', svg: '<circle cx="6" cy="18" r="1.5"/><path d="M4.5 11.5a8 8 0 0 1 8 8M4.5 6.5a13 13 0 0 1 13 13"/>' },
        { id: 'link', name: '通用网页链接', color: '#64748b', svg: '<path d="M10 14a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"/><path d="M14 10a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"/>' },
    ];
    const LINK_PLATFORM_MAP = new Map(LINK_PLATFORMS.map((p) => [p.id, p]));
    function inferLinkPlatform(url) {
        const value = String(url || '').toLowerCase();
        const rules = [
            [/bilibili\.com|b23\.tv/, 'bilibili'], [/douyin\.com|iesdouyin\.com/, 'douyin'],
            [/goofish\.com|2\.taobao\.com|m\.tb\.cn/, 'xianyu'], [/github\.com/, 'github'],
            [/gitee\.com/, 'gitee'], [/(?:^|\/\/)(?:www\.)?(?:twitter\.com|x\.com)\//, 'x'],
            [/weibo\.com/, 'weibo'], [/zhihu\.com/, 'zhihu'],
            [/xiaohongshu\.com|xhslink\.com/, 'xiaohongshu'], [/youtube\.com|youtu\.be/, 'youtube'],
            [/twitch\.tv/, 'twitch'], [/discord\.com|discord\.gg/, 'discord'],
            [/qm\.qq\.com/, 'qq'], [/t\.me|telegram\.me/, 'telegram'],
            [/steampowered\.com|steamcommunity\.com/, 'steam'], [/vrchat\.com/, 'vrchat'],
            [/instagram\.com/, 'instagram'], [/music\.163\.com/, 'netease'],
            [/open\.spotify\.com|spotify\.com/, 'spotify'], [/y\.qq\.com/, 'qqmusic'],
            [/pixiv\.net/, 'pixiv'], [/afdian\.(?:com|net)/, 'afdian'],
            [/linkedin\.com/, 'linkedin'], [/^mailto:/, 'email'],
            [/\/(?:feed|rss)(?:\.xml)?$/, 'rss'],
        ];
        for (const [re, key] of rules) if (re.test(value)) return key;
        return 'link';
    }
    function resolvePlatformMeta(iconVal, url) {
        const key = String(iconVal || '').toLowerCase();
        const resolved = (!key || key === 'auto' || !LINK_PLATFORM_MAP.has(key)) ? inferLinkPlatform(url) : key;
        return LINK_PLATFORM_MAP.get(resolved) || LINK_PLATFORM_MAP.get('link');
    }

    function renderProjects(list) {
        const wrap = $('#projectsList');
        if (!list.length) {
            wrap.innerHTML = '<div class="lh-empty">暂无友链卡片，点击右上角添加</div>';
            return;
        }
        wrap.innerHTML = list.map((p, i) => {
            const rawIcon = String(p.icon || 'auto').toLowerCase();
            const selIcon = LINK_PLATFORM_MAP.has(rawIcon) ? rawIcon : 'auto';
            const preview = resolvePlatformMeta(selIcon, p.link);
            const isOn = p.enabled !== false;
            const optionsHtml = LINK_PLATFORMS.map((pl) =>
                `<option value="${esc(pl.id)}" ${pl.id === selIcon ? 'selected' : ''}>${esc(pl.name)}</option>`
            ).join('');
            return `
            <div class="lh-item" data-proj-idx="${i}">
                <div class="lh-item-body lh-grid-2">
                    <input class="lh-input proj-title" placeholder="名称" value="${esc(p.title)}">
                    <input class="lh-input proj-link" placeholder="https://..." value="${esc(p.link)}">
                    <input class="lh-input proj-desc" placeholder="简短描述" value="${esc(p.desc)}">
                    <div class="lh-proj-icon-pick">
                        <span class="lh-proj-icon-preview" style="--brand:${esc(preview.color)}"><svg viewBox="0 0 24 24">${preview.svg}</svg></span>
                        <select class="lh-select proj-icon" aria-label="选择平台图标">${optionsHtml}</select>
                    </div>
                </div>
                <div class="lh-row" style="gap:8px;flex-shrink:0;">
                    <label class="lh-switch"><input type="checkbox" class="proj-enabled" ${isOn ? 'checked' : ''}><span>显示</span></label>
                    <button type="button" class="lh-btn lh-btn-sm lh-btn-danger proj-del">删除</button>
                </div>
            </div>`;
        }).join('');
    }

    function bindSiteEvents() {
        $('#bioAddToolbar')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-bio-add]');
            if (!btn) return;
            state.introBlocks.push(makeDefaultBioBlock(btn.getAttribute('data-bio-add')));
            renderBioBlocks();
        });
        $('#splitPlainIntroBtn')?.addEventListener('click', () => {
            const txt = $('#cIntro').value.trim();
            if (!txt) return toast('下方纯文本个人简介为空', true);
            if (state.introBlocks.length && !confirm('当前已有积木块，确认用纯文本重新拆分替换吗？')) return;
            state.introBlocks = splitPlainIntroToBlocks(txt);
            renderBioBlocks();
            toast(`已智能拆分为 ${state.introBlocks.length} 个积木块，请确认后保存`);
        });
        $('#clearBioBlocksBtn')?.addEventListener('click', () => {
            if (!state.introBlocks.length) return;
            if (!confirm('确定清空全部积木块并切回纯文本个人简介吗？')) return;
            state.introBlocks = [];
            renderBioBlocks();
            toast('已清空积木，请点击下方「保存基础信息与简介」生效');
        });
        $('#bioBlocksList')?.addEventListener('input', (e) => {
            const card = e.target.closest('[data-bio-idx]');
            if (!card) return;
            const b = state.introBlocks[Number(card.dataset.bioIdx)];
            if (!b) return;
            if (e.target.classList.contains('bio-field')) {
                b[e.target.dataset.bioK] = e.target.value;
            } else if (e.target.classList.contains('bio-tags-input')) {
                b.items = e.target.value.split(/[,，\/|｜、]/).map((s) => s.trim()).filter(Boolean).slice(0, 24);
            } else {
                const sub = e.target.closest('[data-sub-idx]');
                if (!sub || !Array.isArray(b.items)) return;
                const row = b.items[Number(sub.dataset.subIdx)];
                if (!row) return;
                if (e.target.classList.contains('bio-kv-k') || e.target.classList.contains('bio-st-k')) row.label = e.target.value;
                if (e.target.classList.contains('bio-kv-v') || e.target.classList.contains('bio-st-v')) row.value = e.target.value;
                if (e.target.classList.contains('bio-st-p')) {
                    const v = e.target.value.trim();
                    row.percent = v === '' ? null : Math.max(0, Math.min(100, Number(v) || 0));
                }
            }
        });
        $('#bioBlocksList')?.addEventListener('change', (e) => {
            const card = e.target.closest('[data-bio-idx]');
            if (!card) return;
            const b = state.introBlocks[Number(card.dataset.bioIdx)];
            if (!b) return;
            if (e.target.classList.contains('bio-enable')) {
                b.enabled = e.target.checked;
                card.classList.toggle('is-disabled', !b.enabled);
            } else if (e.target.classList.contains('bio-field')) {
                b[e.target.dataset.bioK] = e.target.value;
            }
        });
        $('#bioBlocksList')?.addEventListener('click', (e) => {
            const card = e.target.closest('[data-bio-idx]');
            if (!card) return;
            const idx = Number(card.dataset.bioIdx);
            const b = state.introBlocks[idx];
            if (!b) return;
            if (e.target.classList.contains('bio-up') && idx > 0) {
                [state.introBlocks[idx - 1], state.introBlocks[idx]] = [state.introBlocks[idx], state.introBlocks[idx - 1]];
                renderBioBlocks();
            } else if (e.target.classList.contains('bio-down') && idx < state.introBlocks.length - 1) {
                [state.introBlocks[idx + 1], state.introBlocks[idx]] = [state.introBlocks[idx], state.introBlocks[idx + 1]];
                renderBioBlocks();
            } else if (e.target.classList.contains('bio-del')) {
                state.introBlocks.splice(idx, 1);
                renderBioBlocks();
            } else if (e.target.classList.contains('bio-sub-add')) {
                b.items = Array.isArray(b.items) ? b.items : [];
                b.items.push(b.type === 'stats' ? { label: '', value: '', percent: 80 } : { label: '', value: '' });
                renderBioBlocks();
            } else if (e.target.classList.contains('bio-sub-del')) {
                const sub = e.target.closest('[data-sub-idx]');
                if (sub && Array.isArray(b.items)) {
                    b.items.splice(Number(sub.dataset.subIdx), 1);
                    renderBioBlocks();
                }
            }
        });

        $('#homeLayoutList')?.addEventListener('change', (e) => {
            const rowEl = e.target.closest('[data-layout-idx]');
            if (!rowEl) return;
            const item = state.homeLayout[Number(rowEl.dataset.layoutIdx)];
            if (!item) return;
            if (e.target.classList.contains('hl-enable')) item.enabled = e.target.checked;
            else if (e.target.classList.contains('hl-span')) item.span = Number(e.target.value) || 1;
            else if (e.target.classList.contains('hl-title')) item.title = e.target.value.trim();
        });
        $('#homeLayoutList')?.addEventListener('input', (e) => {
            const rowEl = e.target.closest('[data-layout-idx]');
            if (!rowEl || !e.target.classList.contains('hl-title')) return;
            const item = state.homeLayout[Number(rowEl.dataset.layoutIdx)];
            if (item) item.title = e.target.value.trim();
        });
        $('#homeLayoutList')?.addEventListener('click', (e) => {
            const rowEl = e.target.closest('[data-layout-idx]');
            if (!rowEl) return;
            const idx = Number(rowEl.dataset.layoutIdx);
            if (e.target.classList.contains('hl-up') && idx > 0) {
                [state.homeLayout[idx - 1], state.homeLayout[idx]] = [state.homeLayout[idx], state.homeLayout[idx - 1]];
                renderHomeLayoutList();
            } else if (e.target.classList.contains('hl-down') && idx < state.homeLayout.length - 1) {
                [state.homeLayout[idx + 1], state.homeLayout[idx]] = [state.homeLayout[idx], state.homeLayout[idx + 1]];
                renderHomeLayoutList();
            }
        });
        $('#resetHomeLayoutBtn')?.addEventListener('click', () => {
            state.homeLayout = structuredClone(DEFAULT_HOME_LAYOUT);
            renderHomeLayoutList();
            toast('已恢复默认布局，记得点击「保存布局与栏目开关」');
        });
        $('#saveSiteLayoutBtn')?.addEventListener('click', async () => {
            try {
                await request('api.php?action=save_content', {
                    method: 'POST',
                    json: {
                        home_layout: state.homeLayout,
                        posts_enabled: $('#cPostsEnabled').checked,
                        project_link_confirm: $('#cLinkConfirm').checked,
                        vrc_public: $('#cVrcPublic') ? $('#cVrcPublic').checked : true,
                        favorability_enabled: $('#cFavPublic') ? $('#cFavPublic').checked : true,
                        module_switches: {
                            photowall: $('#mPhotowallEnabled').checked,
                            community: $('#mCommunityEnabled').checked,
                            contact: $('#mContactEnabled').checked,
                            quick_note: $('#mQuickNoteEnabled').checked,
                            intro_animation: $('#mIntroAnimationEnabled') ? $('#mIntroAnimationEnabled').checked : true,
                            friends: $('#mFriendsEnabled') ? $('#mFriendsEnabled').checked : true,
                            language_switcher: $('#mLangSwitcherEnabled') ? $('#mLangSwitcherEnabled').checked : true,
                        },
                        default_lang: $('#cDefaultLang') ? $('#cDefaultLang').value : 'zh-CN',
                    },
                });
                toast('首页布局与栏目开关已保存');
                await loadSiteAndCarousel();
            } catch (e) { toast(e.message, true); }
        });

        $('#themePresetGrid')?.addEventListener('click', (e) => {
            const card = e.target.closest('[data-theme-preset]');
            if (!card) return;
            const id = card.getAttribute('data-theme-preset');
            state.themePreset = id;
            applyAdminThemePreview(id, false);
            const meta = THEME_PRESETS.find((t) => t.id === id);
            if (meta) $('#cAccentColor').value = meta.accent;
            renderThemePresetGrid();
        });

        $('#bgBlur').addEventListener('input', () => { $('#bgBlurVal').textContent = $('#bgBlur').value; });
        $('#bgOpacity').addEventListener('input', () => { $('#bgOpacityVal').textContent = $('#bgOpacity').value; });
        $('#carSource').addEventListener('change', () => {
            $('#carAlbumPickWrap').hidden = $('#carSource').value !== 'albums';
        });

        $('#saveSiteBaseBtn').addEventListener('click', async () => {
            try {
                await request('api.php?action=save_content', {
                    method: 'POST',
                    json: {
                        site_name: $('#cSiteName').value.trim(),
                        title_prefix: $('#cTitlePrefix').value.trim(),
                        title: $('#cTitle').value.trim(),
                        intro: $('#cIntro').value,
                        intro_blocks: state.introBlocks,
                        icp_text: $('#cIcpText').value.trim(),
                        icp_url: $('#cIcpUrl').value.trim(),
                        announcement: {
                            enabled: $('#cAnnounceEnabled').checked,
                            text: $('#cAnnounceText').value.trim(),
                            link: $('#cAnnounceLink').value.trim(),
                        },
                    },
                });
                toast('站点基础信息与简介已保存');
                await loadSiteAndCarousel();
            } catch (e) { toast(e.message, true); }
        });

        $('#uploadAvatarBtn').addEventListener('click', () => $('#avatarFile').click());
        $('#avatarFile').addEventListener('change', async () => {
            const rawFile = $('#avatarFile').files[0];
            if (!rawFile) return;
            try {
                const prep = await prepareImageForUpload(rawFile, 5 * 1024 * 1024, 1024);
                const fd = new FormData();
                fd.append('avatar', prep.file);
                fd.append('csrf_token', csrfToken);
                const res = await request('api.php?action=upload_avatar', { method: 'POST', body: fd });
                const av = mediaPreviewUrl(res.data.avatar);
                $('#avatarPreview').src = av;
                $('#sbAvatar').src = av;
                toast(prep.compressed ? `头像已自动压缩 (${fmtBytes(prep.origSize)} → ${fmtBytes(prep.finalSize)}) 并更新` : '头像已更新');
            } catch (e) { toast(e.message, true); }
            $('#avatarFile').value = '';
        });

        $('#resetAvatarBtn').addEventListener('click', async () => {
            try {
                const res = await request('api.php?action=delete_avatar', { method: 'POST', json: {} });
                const av = mediaPreviewUrl(res.data.avatar);
                $('#avatarPreview').src = av;
                $('#sbAvatar').src = av;
                toast('已恢复默认头像');
            } catch (e) { toast(e.message, true); }
        });

        $('#pickBgFileBtn').addEventListener('click', () => $('#bgFile').click());
        $('#bgFile').addEventListener('change', () => {
            state.bgFile = $('#bgFile').files[0] || null;
            $('#bgFileName').textContent = state.bgFile ? state.bgFile.name : '';
            if (state.bgFile) $('#bgMode').value = 'image';
        });

        $('#saveBgBtn').addEventListener('click', async () => {
            try {
                await request('api.php?action=save_content', {
                    method: 'POST',
                    json: {
                        theme_preset: state.themePreset,
                        allow_visitor_theme: $('#cAllowVisitorTheme') ? $('#cAllowVisitorTheme').checked : false,
                        accent_color: $('#cAccentColor').value,
                    },
                });
                applyAdminThemePreview(state.themePreset, true);
                const fd = new FormData();
                fd.append('csrf_token', csrfToken);
                fd.append('mode', $('#bgMode').value);
                fd.append('blur', $('#bgBlur').value);
                fd.append('opacity', $('#bgOpacity').value);
                if (state.bgFile) {
                    const prepBg = await prepareImageForUpload(state.bgFile, 10 * 1024 * 1024, 2560);
                    fd.append('image', prepBg.file);
                } else {
                    fd.append('image_url', $('#bgImageUrl').value.trim());
                }

                const res = await request('save-background.php', { method: 'POST', body: fd });
                state.bgFile = null;
                $('#bgFileName').textContent = '';
                $('#bgImageUrl').value = res.data.bg_image || '';
                toast('背景与主题色已保存');
            } catch (e) { toast(e.message, true); }
        });

        $('#resetBgBtn').addEventListener('click', async () => {
            try {
                await request('api.php?action=delete_bg', { method: 'POST', json: {} });
                $('#bgMode').value = 'default';
                $('#bgImageUrl').value = '';
                toast('已切回默认流动渐变背景');
            } catch (e) { toast(e.message, true); }
        });

        $('#mFriendsEnabled')?.addEventListener('change', () => {
            if ($('#projSectionEnabled')) $('#projSectionEnabled').checked = $('#mFriendsEnabled').checked;
        });
        $('#projSectionEnabled')?.addEventListener('change', () => {
            if ($('#mFriendsEnabled')) $('#mFriendsEnabled').checked = $('#projSectionEnabled').checked;
        });

        $('#addProjectBtn').addEventListener('click', () => {
            const current = collectProjects(true);
            current.push({ title: '', desc: '', icon: 'auto', link: 'https://', enabled: true });
            renderProjects(current);
        });
        const updateProjPreview = (row) => {
            const box = $('.lh-proj-icon-preview', row);
            if (!box) return;
            const meta = resolvePlatformMeta($('.proj-icon', row)?.value, $('.proj-link', row)?.value);
            box.style.setProperty('--brand', meta.color);
            box.innerHTML = `<svg viewBox="0 0 24 24">${meta.svg}</svg>`;
        };
        $('#projectsList').addEventListener('change', (e) => {
            const row = e.target.closest('[data-proj-idx]');
            if (row && (e.target.classList.contains('proj-icon') || e.target.classList.contains('proj-link'))) {
                updateProjPreview(row);
            }
        });
        $('#projectsList').addEventListener('input', (e) => {
            const row = e.target.closest('[data-proj-idx]');
            if (row && e.target.classList.contains('proj-link')) updateProjPreview(row);
        });
        $('#projectsList').addEventListener('click', (e) => {
            if (!e.target.classList.contains('proj-del')) return;
            e.target.closest('[data-proj-idx]').remove();
        });
        $('#saveProjectsBtn').addEventListener('click', async () => {
            try {
                const friendsOn = $('#projSectionEnabled') ? $('#projSectionEnabled').checked : true;
                const prevMs = (state.content && state.content.module_switches) || {};
                await request('api.php?action=save_content', {
                    method: 'POST',
                    json: {
                        projects: collectProjects(),
                        module_switches: { ...prevMs, friends: friendsOn },
                        contact: {
                            qq: $('#ctQq').value.trim(),
                            wechat: $('#ctWechat').value.trim(),
                            email: $('#ctEmail').value.trim(),
                            github: $('#ctGithub').value.trim(),
                            show_qq: $('#ctShowQq') ? $('#ctShowQq').checked : true,
                            show_wechat: $('#ctShowWechat') ? $('#ctShowWechat').checked : true,
                            show_email: $('#ctShowEmail') ? $('#ctShowEmail').checked : true,
                            show_github: $('#ctShowGithub') ? $('#ctShowGithub').checked : true,
                        },
                    },
                });
                if ($('#mFriendsEnabled')) $('#mFriendsEnabled').checked = friendsOn;
                toast('友链与联系方式已保存');
            } catch (e) { toast(e.message, true); }
        });

        $('#saveCarouselBtn').addEventListener('click', async () => {
            try {
                const albumIds = $$('.car-album-cb:checked').map((el) => el.value);
                await request('home-carousel.php', {
                    method: 'POST',
                    json: {
                        enabled: $('#carEnabled').checked,
                        source: $('#carSource').value,
                        interval: parseInt($('#carInterval').value, 10) || 6,
                        order: $('#carOrder').value,
                        album_ids: albumIds,
                        node_keys: [],
                        photo_keys: [],
                    },
                });
                toast('首页轮播设置已保存');
            } catch (e) { toast(e.message, true); }
        });
    }

    function collectProjects(includeEmpty = false) {
        const list = $$('[data-proj-idx]', $('#projectsList')).map((row) => ({
            title: $('.proj-title', row).value.trim(),
            link: $('.proj-link', row).value.trim(),
            desc: $('.proj-desc', row).value.trim(),
            icon: $('.proj-icon', row).value.trim() || 'auto',
            enabled: $('.proj-enabled', row) ? $('.proj-enabled', row).checked : true,
        }));
        return includeEmpty ? list : list.filter((p) => p.title && p.link);
    }

    // ---------- 3. 帖子管理 ----------
    async function loadPosts() {
        const res = await request('api.php?action=get_all_posts');
        state.posts = res.data || [];
        renderPosts();
    }

    function renderPosts() {
        const q = ($('#postSearchInput').value || '').trim().toLowerCase();
        const filtered = state.posts.filter((p) => {
            if (!q) return true;
            return (p.title || '').toLowerCase().includes(q) || (p.tags || []).join(',').toLowerCase().includes(q);
        });
        const wrap = $('#postsList');
        if (!filtered.length) {
            wrap.innerHTML = '<div class="lh-empty">暂无匹配的帖子</div>';
            return;
        }
        wrap.innerHTML = filtered.map((p) => {
            const typeName = p.post_type === 'moment' ? '轻动态' : p.post_type === 'note' ? '笔记' : '长文';
            return `
            <div class="lh-item" data-post-id="${esc(p.id)}">
                <label class="lh-row" style="align-items:flex-start;">
                    <input type="checkbox" class="post-cb" value="${esc(p.id)}" style="margin-top:4px;">
                    <div class="lh-item-body">
                        <div class="lh-item-title">
                            ${p.pinned ? '<span class="lh-badge lh-badge-accent">置顶</span> ' : ''}
                            ${p.published ? '<span class="lh-badge lh-badge-ok">已发布</span>' : '<span class="lh-badge lh-badge-warn">草稿</span>'}
                            <span class="lh-badge">${typeName}</span>
                            ${p.category ? `<span class="lh-badge">${esc(p.category)}</span>` : ''}
                            ${esc(p.title)}
                        </div>
                        <div class="lh-item-meta">
                            <span>${esc(p.created_at || '')}</span>
                            ${(p.tags || []).length ? `<span>标签：${esc(p.tags.join(' / '))}</span>` : ''}
                            ${p.scheduled_at ? `<span>定时：${esc(p.scheduled_at)}</span>` : ''}
                        </div>
                    </div>
                </label>
                <div class="lh-item-actions">
                    <button type="button" class="lh-btn lh-btn-sm post-pin">${p.pinned ? '取消置顶' : '置顶'}</button>
                    <button type="button" class="lh-btn lh-btn-sm post-edit">编辑</button>
                    <button type="button" class="lh-btn lh-btn-sm lh-btn-danger post-del">删除</button>
                </div>
            </div>
        `;
        }).join('');
    }

    function safeBlogUrl(u, allowImages = false) {
        const s = String(u || '').trim();
        const postMedia = /^(?:(?:uploads|private)\/post_(?:covers|images)\/|admin\/post-media\.php\?file=)((?:cover|pimg)_[a-f0-9]+\.(?:jpe?g|png|gif|webp))$/i.exec(s);
        if (allowImages && postMedia) {
            return `admin/post-media.php?file=${postMedia[1]}`;
        }
        if (/^(?:uploads|assets)\/[a-zA-Z0-9_./-]+\.(?:jpe?g|png|gif|webp|svg)$/i.test(s) && !s.includes('..')) {
            if (s.toLowerCase().startsWith('uploads/') && /\.svg$/i.test(s)) return '';
            return s;
        }
        if (allowImages && /^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(s)) return s;
        return /^https?:\/\/[^\s<>"']+$/i.test(s) ? s : '';
    }

    function inlineMd(text) {
        let s = esc(text);
        const codeTokens = [];
        s = s.replace(/`([^`]+)`/g, (_, code) => {
            const idx = codeTokens.length;
            codeTokens.push(`<code>${code}</code>`);
            return `@@CODE_${idx}@@`;
        });
        s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, alt, url) => {
            const clean = safeBlogUrl(url, true);
            return clean ? `<img src="${esc(clean)}" alt="${alt}">` : esc(url);
        });
        s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
            const clean = safeBlogUrl(url, false);
            return clean ? `<a href="${esc(clean)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
        });
        s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
        s = s.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>');
        s = s.replace(/@@CODE_(\d+)@@/g, (_, idx) => codeTokens[Number(idx)] || '');
        return s;
    }

    function markdownToHtml(md) {
        const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
        const out = [];
        let i = 0;
        while (i < lines.length) {
            const line = lines[i];
            if (!line.trim()) { i++; continue; }
            const fence = line.match(/^```([^\s`]*)\s*$/);
            if (fence) {
                const lang = fence[1] ? ` class="language-${esc(fence[1].replace(/[^a-z0-9_-]/gi, ''))}"` : '';
                const buf = [];
                i++;
                while (i < lines.length && !/^```\s*$/.test(lines[i])) { buf.push(esc(lines[i])); i++; }
                i++;
                out.push(`<pre><code${lang}>${buf.join('\n')}</code></pre>`);
                continue;
            }
            if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
            const heading = line.match(/^(#{1,4})\s+(.+)$/);
            if (heading) {
                const lvl = Math.min(4, heading[1].length);
                out.push(`<h${lvl}>${inlineMd(heading[2].trim())}</h${lvl}>`);
                i++; continue;
            }
            if (/^:::tip\b/i.test(line)) {
                const buf = [];
                i++;
                while (i < lines.length && !/^:::\s*$/.test(lines[i])) {
                    if (lines[i].trim()) buf.push(`<p>${inlineMd(lines[i])}</p>`);
                    i++;
                }
                i++;
                out.push(`<div class="lh-callout">${buf.join('') || '<p>提示</p>'}</div>`);
                continue;
            }
            if (/^>\s?/.test(line)) {
                const buf = [];
                while (i < lines.length && /^>\s?/.test(lines[i])) {
                    const txt = lines[i].replace(/^>\s?/, '');
                    if (txt.trim()) buf.push(`<p>${inlineMd(txt)}</p>`);
                    i++;
                }
                out.push(`<blockquote>${buf.join('')}</blockquote>`);
                continue;
            }
            if (/^[-*+]\s+/.test(line)) {
                const items = [];
                while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
                    let itemTxt = lines[i].replace(/^[-*+]\s+/, '');
                    itemTxt = itemTxt.replace(/^\[x\]\s+/i, '☑ ').replace(/^\[\s\]\s+/, '☐ ');
                    items.push(`<li>${inlineMd(itemTxt)}</li>`);
                    i++;
                }
                out.push(`<ul>${items.join('')}</ul>`);
                continue;
            }
            if (/^\d+\.\s+/.test(line)) {
                const items = [];
                while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
                    items.push(`<li>${inlineMd(lines[i].replace(/^\d+\.\s+/, ''))}</li>`);
                    i++;
                }
                out.push(`<ol>${items.join('')}</ol>`);
                continue;
            }
            if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
                const splitRow = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
                const heads = splitRow(line);
                i += 2;
                const rows = [];
                while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
                    rows.push(splitRow(lines[i]));
                    i++;
                }
                out.push(
                    `<table><thead><tr>${heads.map((h) => `<th>${inlineMd(h)}</th>`).join('')}</tr></thead>` +
                    `<tbody>${rows.map((r) => `<tr>${heads.map((_, ci) => `<td>${inlineMd(r[ci] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`
                );
                continue;
            }
            const pBuf = [];
            while (
                i < lines.length && lines[i].trim() &&
                !/^(#{1,4}\s+|```|>\s?|[-*+]\s+|\d+\.\s+|:::|(\*{3,}|-{3,}|_{3,})\s*$)/.test(lines[i])
            ) {
                pBuf.push(inlineMd(lines[i].trim()));
                i++;
            }
            out.push(`<p>${pBuf.join('<br>')}</p>`);
        }
        return out.join('\n');
    }

    function previewHtmlForAdmin(html) {
        if (!window.SiteLibrary) return '';
        return window.SiteLibrary.safeHtml(html).replace(/(<img\b[^>]*\bsrc=")((?:uploads\/|admin\/post-media\.php\?file=)[^"]+)/gi, '$1../$2');
    }

    function openPostEditor(post = null) {
        const isEdit = !!(post && post.id);
        const defaultFormat = isEdit ? (post.format === 'markdown' ? 'markdown' : 'html') : 'markdown';
        const p = Object.assign({
            id: '', title: '', subtitle: '', category: '', post_type: 'article',
            format: defaultFormat, content_md: '', content: '', cover: '', tags: [],
            published: true, pinned: false, scheduled_at: '', novel_mode: false, chars_per_page: 1800
        }, post || {});
        const categories = Array.from(new Set(state.posts.map((x) => x.category).filter(Boolean)));
        const body = openModal(p.id ? '编辑文章 / 动态' : '撰写新文章', `
            <div class="lh-grid-2">
                <div class="lh-field"><label>标题</label><input class="lh-input" id="epTitle" value="${esc(p.title)}" placeholder="输入一个清晰的标题"></div>
                <div class="lh-grid-2">
                    <div class="lh-field">
                        <label>内容形态</label>
                        <select class="lh-select" id="epType">
                            <option value="article" ${p.post_type === 'article' ? 'selected' : ''}>长文文章</option>
                            <option value="moment" ${p.post_type === 'moment' ? 'selected' : ''}>轻动态（列表直出）</option>
                            <option value="note" ${p.post_type === 'note' ? 'selected' : ''}>随手笔记</option>
                        </select>
                    </div>
                    <div class="lh-field">
                        <label>博客分类</label>
                        <input class="lh-input" id="epCategory" list="epCatOptions" value="${esc(p.category || '')}" placeholder="如：技术、日常">
                        <datalist id="epCatOptions">${categories.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
                    </div>
                </div>
            </div>
            <div class="lh-field"><label>摘要 / 副标题（留空则自动截取正文前段）</label><input class="lh-input" id="epSub" value="${esc(p.subtitle || '')}"></div>
            <div class="lh-grid-3">
                <div class="lh-field"><label>标签（英文逗号分隔）</label><input class="lh-input" id="epTags" value="${esc((p.tags || []).join(', '))}"></div>
                <div class="lh-field"><label>定时发布（可选，如 2026-12-31 20:00）</label><input class="lh-input" id="epSched" value="${esc(p.scheduled_at || '')}"></div>
                <div class="lh-field">
                    <label>封面图（可填链接或上传）</label>
                    <div class="lh-row" style="flex-wrap:nowrap;">
                        <input class="lh-input" id="epCover" value="${esc(p.cover || '')}" style="flex:1;min-width:0;">
                        <input type="file" id="epCoverFile" accept="image/jpeg,image/png,image/gif,image/webp" hidden>
                        <button type="button" class="lh-btn lh-btn-sm" id="epUploadCoverBtn">上传</button>
                    </div>
                </div>
            </div>
            <div class="lh-md-bar">
                <div class="lh-md-tools" id="epMdTools">
                    <button type="button" data-md="h2" title="二级标题">H2</button>
                    <button type="button" data-md="h3" title="三级标题">H3</button>
                    <button type="button" data-md="bold" title="加粗"><b>B</b></button>
                    <button type="button" data-md="italic" title="斜体"><i>I</i></button>
                    <button type="button" data-md="strike" title="删除线"><s>S</s></button>
                    <button type="button" data-md="quote" title="引用">&gt; 引用</button>
                    <button type="button" data-md="code" title="行内代码">` + "`代码`" + `</button>
                    <button type="button" data-md="codeblock" title="代码块">代码块</button>
                    <button type="button" data-md="ul" title="无序列表">• 列表</button>
                    <button type="button" data-md="todo" title="任务清单">☑ 任务</button>
                    <button type="button" data-md="callout" title="高亮提示框">💡 提示</button>
                    <button type="button" data-md="hr" title="分割线">―</button>
                    <button type="button" data-md="link" title="超链接">🔗 链接</button>
                    <button type="button" id="epInsertImgBtn" title="上传图片并插入正文">🖼 插图</button>
                    <input type="file" id="epBodyImgFile" accept="image/jpeg,image/png,image/gif,image/webp" multiple hidden>
                </div>
                <div class="lh-row" style="gap:6px;">
                    <select class="lh-select" id="epFormat" style="width:auto;padding:5px 10px;font-size:12.5px;">
                        <option value="markdown" ${p.format === 'markdown' ? 'selected' : ''}>Markdown 写作</option>
                        <option value="html" ${p.format === 'html' ? 'selected' : ''}>HTML 源码</option>
                    </select>
                    <select class="lh-select" id="epViewMode" style="width:auto;padding:5px 10px;font-size:12.5px;">
                        <option value="split">分屏预览</option>
                        <option value="edit">仅编辑</option>
                        <option value="preview">仅预览</option>
                    </select>
                </div>
            </div>
            <div class="lh-editor-split" id="epSplit">
                <div class="lh-editor-pane">
                    <textarea class="lh-textarea lh-editor-textarea" id="epContent" placeholder="支持 Markdown 语法，或直接拖拽 / 粘贴截图上传插图..."></textarea>
                </div>
                <div class="lh-editor-preview" id="epPreview"></div>
            </div>
            <div class="lh-row" style="justify-content:space-between;margin:10px 0 14px;">
                <span id="epStats" style="font-size:12.5px;color:var(--g-text-2);">0 字 · 约 1 分钟阅读</span>
                <div class="lh-row" style="gap:14px;">
                    <label class="lh-switch"><input type="checkbox" id="epPub" ${p.published ? 'checked' : ''}><span>公开发布</span></label>
                    <label class="lh-switch"><input type="checkbox" id="epPin" ${p.pinned ? 'checked' : ''}><span>置顶</span></label>
                    <label class="lh-switch"><input type="checkbox" id="epNovel" ${p.novel_mode ? 'checked' : ''}><span>小说分页</span></label>
                    <label class="lh-row" style="gap:6px;font-size:13px;"><span>每页字数</span><input class="lh-input" type="number" id="epChars" min="300" max="10000" step="100" value="${esc(p.chars_per_page || 1800)}" style="width:86px;padding:6px 8px;"></label>
                </div>
            </div>
            <div class="lh-row" style="justify-content:flex-end;">
                <button type="button" class="lh-btn lh-btn-primary" id="epSaveBtn">保存帖子</button>
            </div>
        `, true);

        const ta = $('#epContent', body);
        // HTML 解析会吞掉 textarea 的首个换行，直接赋值保留原稿。
        ta.value = p.format === 'markdown' ? (p.content_md || '') : (p.content || '');
        const fmtSel = $('#epFormat', body);
        const viewSel = $('#epViewMode', body);
        const split = $('#epSplit', body);
        const preview = $('#epPreview', body);
        const statsEl = $('#epStats', body);

        const renderPreview = () => {
            const raw = ta.value;
            const fmt = fmtSel.value;
            const html = fmt === 'markdown' ? markdownToHtml(raw) : raw;
            preview.innerHTML = previewHtmlForAdmin(html) || '<p style="color:var(--g-text-3);">预览区：在左侧输入内容后实时显示效果</p>';
            const text = window.SiteLibrary ? window.SiteLibrary.text(html) : '';
            const chars = Array.from(text.replace(/\s+/g, '')).length;
            statsEl.textContent = `${chars} 字 · 约 ${Math.max(1, Math.ceil(chars / 350))} 分钟阅读`;
            $('#epMdTools', body).style.opacity = fmt === 'markdown' ? '1' : '.45';
        };

        const insertAtCursor = (before, after = '', placeholder = '') => {
            const start = ta.selectionStart ?? ta.value.length;
            const end = ta.selectionEnd ?? start;
            const selected = ta.value.slice(start, end) || placeholder;
            const insert = before + selected + after;
            ta.value = ta.value.slice(0, start) + insert + ta.value.slice(end);
            const curStart = start + before.length;
            ta.focus();
            ta.setSelectionRange(curStart, curStart + selected.length);
            renderPreview();
        };

        const uploadInlineImages = async (files) => {
            for (const rawFile of Array.from(files || []).slice(0, 6)) {
                try {
                    const prep = await prepareImageForUpload(rawFile, 8 * 1024 * 1024, 2400);
                    const fd = new FormData();
                    fd.append('image', prep.file);
                    fd.append('csrf_token', csrfToken);
                    const res = await request('api.php?action=upload_post_image', { method: 'POST', body: fd });
                    const url = res.data.url;
                    if (fmtSel.value === 'markdown') {
                        insertAtCursor(`\n![图片](${url})\n`, '');
                    } else {
                        insertAtCursor(`\n<p><img src="${url}" alt="图片"></p>\n`, '');
                    }
                    toast(prep.compressed ? `插图已自动压缩 (${fmtBytes(prep.origSize)} → ${fmtBytes(prep.finalSize)}) 并插入` : '正文插图已插入');
                } catch (err) { toast(err.message, true); }
            }
        };

        ta.addEventListener('input', renderPreview);
        fmtSel.addEventListener('change', renderPreview);
        viewSel.addEventListener('change', () => {
            split.className = 'lh-editor-split' + (viewSel.value === 'edit' ? ' mode-edit' : viewSel.value === 'preview' ? ' mode-preview' : '');
        });
        ta.addEventListener('paste', (e) => {
            const files = e.clipboardData && e.clipboardData.files;
            if (files && files.length && Array.from(files).some((f) => f.type.startsWith('image/'))) {
                e.preventDefault();
                uploadInlineImages(files);
            }
        });
        ta.addEventListener('dragover', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) e.preventDefault(); });
        ta.addEventListener('drop', (e) => {
            const files = e.dataTransfer && e.dataTransfer.files;
            if (files && files.length) { e.preventDefault(); uploadInlineImages(files); }
        });

        $('#epMdTools', body).addEventListener('click', (e) => {
            const btn = e.target.closest('[data-md]');
            if (!btn) return;
            const kind = btn.getAttribute('data-md');
            if (kind === 'h2') insertAtCursor('\n## ', '\n', '小节标题');
            else if (kind === 'h3') insertAtCursor('\n### ', '\n', '子标题');
            else if (kind === 'bold') insertAtCursor('**', '**', '加粗文字');
            else if (kind === 'italic') insertAtCursor('*', '*', '斜体文字');
            else if (kind === 'strike') insertAtCursor('~~', '~~', '删除内容');
            else if (kind === 'quote') insertAtCursor('\n> ', '\n', '引用内容');
            else if (kind === 'code') insertAtCursor('`', '`', 'code');
            else if (kind === 'codeblock') insertAtCursor('\n```\n', '\n```\n', '// 代码片段');
            else if (kind === 'ul') insertAtCursor('\n- ', '\n', '列表项');
            else if (kind === 'todo') insertAtCursor('\n- [ ] ', '\n', '待办事项');
            else if (kind === 'callout') insertAtCursor('\n:::tip\n', '\n:::\n', '补充一段提醒说明');
            else if (kind === 'hr') insertAtCursor('\n---\n', '');
            else if (kind === 'link') insertAtCursor('[', '](https://example.com)', '链接文字');
        });

        $('#epInsertImgBtn', body).addEventListener('click', () => $('#epBodyImgFile', body).click());
        $('#epBodyImgFile', body).addEventListener('change', (e) => {
            uploadInlineImages(e.target.files);
            e.target.value = '';
        });

        renderPreview();

        $('#epUploadCoverBtn', body).addEventListener('click', () => $('#epCoverFile', body).click());
        $('#epCoverFile', body).addEventListener('change', async () => {
            const rawFile = $('#epCoverFile', body).files[0];
            if (!rawFile) return;
            try {
                const prep = await prepareImageForUpload(rawFile, 8 * 1024 * 1024, 2400);
                const fd = new FormData();
                fd.append('cover', prep.file);
                fd.append('csrf_token', csrfToken);
                const res = await request('api.php?action=upload_post_cover', { method: 'POST', body: fd });
                $('#epCover', body).value = res.data.url;
                toast(prep.compressed ? `封面已自动压缩 (${fmtBytes(prep.origSize)} → ${fmtBytes(prep.finalSize)}) 并上传` : '封面已上传');
            } catch (e) { toast(e.message, true); }
            $('#epCoverFile', body).value = '';
        });

        $('#epSaveBtn', body).addEventListener('click', async () => {
            const fmt = fmtSel.value;
            const rawText = ta.value;
            if (fmt === 'markdown' && Array.from(rawText).length > 200000) {
                return toast('Markdown 原文最多 200,000 个字符。草稿已保留，请删减后再保存。', true);
            }
            const compiledHtml = fmt === 'markdown' ? markdownToHtml(rawText) : rawText;
            try {
                const json = {
                    id: p.id,
                    title: $('#epTitle', body).value.trim(),
                    subtitle: $('#epSub', body).value.trim(),
                    category: $('#epCategory', body).value.trim(),
                    post_type: $('#epType', body).value,
                    format: fmt,
                    content_md: fmt === 'markdown' ? rawText : '',
                    content: compiledHtml,
                    cover: $('#epCover', body).value.trim(),
                    tags: $('#epTags', body).value.split(',').map((s) => s.trim()).filter(Boolean),
                    scheduled_at: $('#epSched', body).value.trim(),
                    published: $('#epPub', body).checked,
                    pinned: $('#epPin', body).checked,
                    novel_mode: $('#epNovel', body).checked,
                    chars_per_page: Math.max(300, Math.min(10000, Number($('#epChars', body).value) || 1800)),
                };
                if (new TextEncoder().encode(JSON.stringify(json)).length > 1500 * 1024) {
                    return toast('单篇文章（含原文和 HTML）不能超过 1,500 KiB。草稿已保留。', true);
                }
                await request('api.php?action=save_post', { method: 'POST', json });
                closeModal();
                toast('帖子已保存');
                await loadPosts();
            } catch (e) { toast(e.message, true); }
        });
    }

    function bindPostEvents() {
        $('#postSearchInput').addEventListener('input', renderPosts);
        $('#newPostBtn').addEventListener('click', () => openPostEditor());

        $('#postsList').addEventListener('click', async (e) => {
            const item = e.target.closest('[data-post-id]');
            if (!item) return;
            const id = item.getAttribute('data-post-id');
            const post = state.posts.find((p) => p.id === id);
            try {
                if (e.target.classList.contains('post-edit') && post) {
                    openPostEditor(post);
                } else if (e.target.classList.contains('post-pin')) {
                    await request('api.php?action=toggle_pin', { method: 'POST', json: { id } });
                    await loadPosts();
                } else if (e.target.classList.contains('post-del')) {
                    if (!confirm('确定要删除这篇帖子吗？')) return;
                    await request('api.php?action=delete_post', { method: 'POST', json: { id } });
                    toast('帖子已删除');
                    await loadPosts();
                }
            } catch (err) { toast(err.message, true); }
        });

        const getSelectedIds = () => $$('.post-cb:checked', $('#postsList')).map((cb) => cb.value);
        $('#batchPublishBtn').addEventListener('click', async () => {
            const ids = getSelectedIds();
            if (!ids.length) return toast('请先勾选帖子', true);
            try {
                await request('api.php?action=batch_update_posts_status', { method: 'POST', json: { ids, published: true } });
                toast('已批量发布');
                await loadPosts();
            } catch (err) { toast(err.message, true); }
        });
        $('#batchDraftBtn').addEventListener('click', async () => {
            const ids = getSelectedIds();
            if (!ids.length) return toast('请先勾选帖子', true);
            try {
                await request('api.php?action=batch_update_posts_status', { method: 'POST', json: { ids, published: false } });
                toast('已批量设为草稿');
                await loadPosts();
            } catch (err) { toast(err.message, true); }
        });
        $('#batchDeletePostBtn').addEventListener('click', async () => {
            const ids = getSelectedIds();
            if (!ids.length || !confirm(`确定删除选中的 ${ids.length} 篇帖子吗？`)) return;
            try {
                await request('api.php?action=batch_delete_posts', { method: 'POST', json: { ids } });
                toast('已批量删除');
                await loadPosts();
            } catch (err) { toast(err.message, true); }
        });
    }

    // ---------- 4. 照片墙 ----------
    function setAlbumsDirty(flag) {
        state.albumsDirty = !!flag;
        const badge = $('#albumsDirtyBadge');
        const btn = $('#saveAlbumsBtn');
        if (badge) badge.hidden = !state.albumsDirty;
        if (btn) btn.classList.toggle('lh-btn-dirty', state.albumsDirty);
    }

    function isRawPhotoName(caption) {
        return /^(photo_[a-f0-9]+|[a-f0-9]{24,}|\d{8,})$/i.test(String(caption || '').trim());
    }

    function albumAllPhotos(album) {
        const direct = Array.isArray(album.photos) ? album.photos : [];
        const tl = (Array.isArray(album.timeline) ? album.timeline : []).reduce((acc, n) => acc.concat(Array.isArray(n.photos) ? n.photos : []), []);
        return direct.concat(tl);
    }

    function genClientId(prefix) {
        const bytes = new Uint8Array(6);
        if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
            window.crypto.getRandomValues(bytes);
        } else {
            for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        }
        return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    }

    function ensureAlbumIds(albums) {
        const usedAlbumIds = new Set();
        return (Array.isArray(albums) ? albums : []).map((alb) => {
            const copy = alb && typeof alb === 'object' ? { ...alb } : { title: '相册', photos: [], timeline: [] };
            let albId = typeof copy.id === 'string' ? copy.id.replace(/[^a-zA-Z0-9_-]/g, '') : '';
            while (!albId || usedAlbumIds.has(albId)) albId = genClientId('album');
            usedAlbumIds.add(albId);
            copy.id = albId;
            const usedNodeIds = new Set();
            copy.timeline = (Array.isArray(copy.timeline) ? copy.timeline : []).map((node) => {
                const nCopy = node && typeof node === 'object' ? { ...node } : { title: '节点', photos: [] };
                let nodeId = typeof nCopy.id === 'string' ? nCopy.id.replace(/[^a-zA-Z0-9_-]/g, '') : '';
                while (!nodeId || usedNodeIds.has(nodeId)) nodeId = genClientId('node');
                usedNodeIds.add(nodeId);
                nCopy.id = nodeId;
                return nCopy;
            });
            return copy;
        });
    }

    function canEditAlbums() {
        return !!state.albumsVersion && !state.albumsSaving;
    }

    function updateAlbumControls() {
        const locked = !canEditAlbums();
        $('#newAlbumBtn').disabled = locked;
        $('#toggleAlbumsBtn').disabled = locked;
        $('#saveAlbumsBtn').disabled = locked || state.albumsUploading > 0;
        $('#albumsWrap').inert = locked;
    }

    function applyAlbums(res) {
        const validGroup = (g) => g && typeof g === 'object' && !Array.isArray(g)
            && (!('photos' in g) || (Array.isArray(g.photos) && g.photos.every((p) => p && typeof p.url === 'string' && p.url.trim())));
        if (!res.version || typeof res.version !== 'string' || !Array.isArray(res.data)
            || !res.data.every((a) => validGroup(a) && (!('timeline' in a) || (Array.isArray(a.timeline) && a.timeline.every(validGroup))))) {
            throw new Error('相册数据不完整，请重新读取。');
        }
        state.albums = ensureAlbumIds(res.data);
        if (state.albums.length && state.albumOpen.size === 0) state.albumOpen.add(0);
        renderAlbums();
        state.albumsVersion = res.version;
        setAlbumsDirty(false);
    }

    async function loadPhotos() {
        if (state.albumsDirty || state.albumsSaving || state.albumsUploading) return;
        const loadId = ++state.albumsLoadId;
        state.albumsVersion = '';
        updateAlbumControls();
        const wrap = $('#albumsWrap');
        wrap.textContent = '正在读取相册…';
        try {
            const res = await request('photo-wall.php');
            if (loadId !== state.albumsLoadId || state.albumsDirty) return;
            applyAlbums(res);
        } catch (err) {
            if (loadId !== state.albumsLoadId || state.albumsDirty) return;
            wrap.textContent = '相册读取失败，已暂停编辑。请重新进入照片墙重试。';
            throw err;
        } finally {
            updateAlbumControls();
        }
    }

    function renderPhotoTile(ph, pi, canMove, isNode = false) {
        const rawHint = isRawPhotoName(ph.caption);
        const delCls = isNode ? 'node-ph-del-btn' : 'ph-del-btn';
        const capCls = isNode ? 'node-ph-caption' : 'ph-caption';
        const idxAttr = isNode ? `data-node-photo-idx="${pi}"` : `data-photo-idx="${pi}"`;
        return `
            <div class="lh-photo-card" ${idxAttr}>
                <div class="lh-photo-thumb-wrap">
                    <img class="ph-zoom-img" data-full-url="${esc(ph.preview_url || ph.url)}" src="${esc(mediaPreviewUrl(ph.thumbnail || ph.url))}" alt="${esc(ph.caption || '')}">
                    <div class="lh-photo-overlay">
                        <button type="button" class="ph-move-left" title="左移">←</button>
                        <button type="button" class="ph-move-right" title="右移">→</button>
                        <button type="button" class="is-del ${delCls}" title="删除">×</button>
                    </div>
                </div>
                <input class="lh-input ${capCls}" style="padding:6px 10px;font-size:12.5px;" placeholder="${rawHint ? '自动隐藏文件名 · 可改说明' : '照片说明（可留空）'}" value="${esc(ph.caption || '')}">
                ${canMove ? '<select class="lh-select lh-photo-move" aria-label="移动到其他分组"><option value="">移动到...</option></select>' : ''}
            </div>
        `;
    }

    function renderAlbums() {
        const wrap = $('#albumsWrap');
        if (!state.albums.length) {
            wrap.innerHTML = '<div class="lh-empty">暂无相册，点击「+ 新建相册」开始创建</div>';
            return;
        }
        const toggleBtn = $('#toggleAlbumsBtn');
        const allOpen = state.albums.every((_, i) => state.albumOpen.has(i));
        if (toggleBtn) toggleBtn.textContent = allOpen ? '全部折叠' : '全部展开';

        wrap.innerHTML = state.albums.map((album, ai) => {
            const allPhotos = albumAllPhotos(album);
            const coverPh = allPhotos[0];
            const nodes = Array.isArray(album.timeline) ? album.timeline : [];
            const directPhotos = Array.isArray(album.photos) ? album.photos : [];
            const isOpen = state.albumOpen.has(ai);

            return `
            <div class="lh-card lh-album-card ${isOpen ? '' : 'is-collapsed'}" data-album-idx="${ai}" data-album-id="${esc(album.id)}">
                <div class="lh-album-head" data-toggle-album="${ai}">
                    <div class="lh-album-summary">
                        ${coverPh ? `<img class="lh-album-thumb" src="${esc(mediaPreviewUrl(coverPh.thumbnail || coverPh.url))}" alt="">` : '<div class="lh-album-thumb-empty">空</div>'}
                        <div style="min-width:0;">
                            <div class="lh-row" style="gap:8px;">
                                <strong style="font-size:15px;">${esc(album.title || '未命名相册')}</strong>
                                ${album.date ? `<span class="lh-badge">${esc(album.date)}</span>` : ''}
                                <span class="lh-badge lh-badge-accent">${allPhotos.length} 张</span>
                                <span class="lh-badge">${nodes.length} 节点</span>
                            </div>
                            ${album.description ? `<div style="font-size:12.5px;color:var(--g-text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(album.description)}</div>` : ''}
                        </div>
                    </div>
                    <div class="lh-row lh-album-actions">
                        <button type="button" class="lh-btn lh-btn-sm alb-up-btn" ${ai === 0 ? 'disabled' : ''} title="上移相册">↑</button>
                        <button type="button" class="lh-btn lh-btn-sm alb-down-btn" ${ai === state.albums.length - 1 ? 'disabled' : ''} title="下移相册">↓</button>
                        <button type="button" class="lh-btn lh-btn-sm alb-clean-cap-btn" title="将相机编号/哈希文件名说明清空">清理杂乱图注</button>
                        <button type="button" class="lh-btn lh-btn-sm alb-toggle-btn">${isOpen ? '收起' : '展开管理'}</button>
                        <button type="button" class="lh-btn lh-btn-sm lh-btn-danger alb-del-btn">删除相册</button>
                    </div>
                </div>
                <div class="lh-album-body">
                    <div class="lh-grid-3">
                        <div class="lh-field" style="margin:0;"><label>相册标题</label><input class="lh-input alb-title" placeholder="相册标题" value="${esc(album.title)}"></div>
                        <div class="lh-field" style="margin:0;"><label>相册日期</label><input class="lh-input alb-date" placeholder="例如 2026.12" value="${esc(album.date || '')}"></div>
                        <div class="lh-field" style="margin:0;"><label>相册简介</label><input class="lh-input alb-desc" placeholder="相册简介（可选）" value="${esc(album.description || '')}"></div>
                    </div>

                    <div class="lh-row" style="justify-content:space-between;">
                        <strong style="font-size:14px;">时间线节点（${nodes.length} 个）</strong>
                        <button type="button" class="lh-btn lh-btn-sm lh-btn-primary alb-add-node">+ 添加时间线节点</button>
                    </div>

                    ${nodes.map((node, ni) => `
                        <div class="lh-node-card" data-node-idx="${ni}" data-node-id="${esc(node.id)}">
                            <div class="lh-row" style="justify-content:space-between;">
                                <div class="lh-grid-3" style="flex:1;">
                                    <input class="lh-input node-title" placeholder="节点标题（如 Day 1）" value="${esc(node.title || '')}">
                                    <input class="lh-input node-date" placeholder="节点日期" value="${esc(node.date || '')}">
                                    <input class="lh-input node-desc" placeholder="节点描述（可选）" value="${esc(node.description || '')}">
                                </div>
                                <div class="lh-row">
                                    <span class="lh-badge">${(node.photos || []).length} 张</span>
                                    <button type="button" class="lh-btn lh-btn-sm node-up-btn" ${ni === 0 ? 'disabled' : ''} title="上移节点">↑</button>
                                    <button type="button" class="lh-btn lh-btn-sm node-down-btn" ${ni === nodes.length - 1 ? 'disabled' : ''} title="下移节点">↓</button>
                                    <button type="button" class="lh-btn lh-btn-sm lh-btn-danger node-del-btn">删节点</button>
                                </div>
                            </div>
                            <label class="lh-dropzone node-dropzone">
                                <span>拖拽多张图片到这里，或点击上传到此时间线节点（单次最多 8 张）</span>
                                <span class="lh-btn lh-btn-sm">+ 选择照片</span>
                                <input type="file" class="node-upload-input" accept="image/jpeg,image/png,image/gif,image/webp" multiple hidden>
                            </label>
                            ${(node.photos || []).length ? `
                                <div class="lh-photo-grid">
                                    ${(node.photos || []).map((ph, pi) => renderPhotoTile(ph, pi, true, true)).join('')}
                                </div>
                            ` : ''}
                        </div>
                    `).join('')}

                    <div style="border-top:1px solid var(--g-hair);padding-top:12px;">
                        <div class="lh-row" style="justify-content:space-between;margin-bottom:10px;">
                            <span style="font-size:13px;color:var(--g-text-2);">未归档直属照片（${directPhotos.length} 张，前台排在时间线下方）</span>
                            <div>
                                <input type="file" class="alb-upload-input" accept="image/jpeg,image/png,image/gif,image/webp" multiple hidden>
                                <button type="button" class="lh-btn lh-btn-sm alb-upload-btn">+ 上传到直属区</button>
                            </div>
                        </div>
                        ${directPhotos.length ? `
                            <div class="lh-photo-grid">
                                ${directPhotos.map((ph, pi) => renderPhotoTile(ph, pi, nodes.length > 0)).join('')}
                            </div>
                        ` : ''}
                    </div>
                </div>
            </div>
        `;
        }).join('');
    }

    function bindPhotoEvents() {
        updateAlbumControls();
        window.addEventListener('beforeunload', (event) => {
            if (!state.albumsDirty && !state.albumsUploading) return;
            event.preventDefault();
            event.returnValue = true;
        });
        $('#newAlbumBtn').addEventListener('click', () => {
            if (!canEditAlbums()) return;
            state.albums.unshift({ id: genClientId('album'), title: '新相册', date: '', description: '', photos: [], timeline: [] });
            const shifted = new Set([0]);
            state.albumOpen.forEach((idx) => shifted.add(idx + 1));
            state.albumOpen = shifted;
            setAlbumsDirty(true);
            renderAlbums();
        });

        $('#toggleAlbumsBtn').addEventListener('click', () => {
            if (!canEditAlbums()) return;
            const allOpen = state.albums.length && state.albums.every((_, i) => state.albumOpen.has(i));
            state.albumOpen = allOpen ? new Set() : new Set(state.albums.map((_, i) => i));
            renderAlbums();
        });

        const makeWebpVariant = async (file, maxDim, quality) => {
            if (/gif/i.test(file.type || '') || typeof createImageBitmap !== 'function') return null;
            try {
                const bmp = await createImageBitmap(file);
                const maxSide = Math.max(bmp.width, bmp.height);
                if (!maxSide) { bmp.close?.(); return null; }
                const scale = Math.min(1, maxDim / maxSide);
                const w = Math.max(1, Math.round(bmp.width * scale));
                const h = Math.max(1, Math.round(bmp.height * scale));
                const canvas = document.createElement('canvas');
                canvas.width = w;
                canvas.height = h;
                const ctx = canvas.getContext('2d');
                if (!ctx) { bmp.close?.(); return null; }
                ctx.drawImage(bmp, 0, 0, w, h);
                bmp.close?.();
                const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality));
                return blob && blob.size > 0 ? new File([blob], `${file.name.replace(/\.[^.]+$/, '')}.webp`, { type: 'image/webp' }) : null;
            } catch {
                return null;
            }
        };

        const uploadBatchToTarget = async (files, albumId, nodeId = null) => {
            if (!canEditAlbums()) return;
            state.albumsUploading++;
            updateAlbumControls();
            try {
                await uploadPhotos(files, albumId, nodeId);
            } finally {
                state.albumsUploading--;
                updateAlbumControls();
            }
        };
        const uploadPhotos = async (files, albumId, nodeId) => {
            const rawList = Array.from(files || []);
            if (!rawList.length) return;
            const preparedItems = [];
            let compressedCount = 0;
            for (const rawFile of rawList.slice(0, 8)) {
                try {
                    const prep = await prepareImageForUpload(rawFile, 12 * 1024 * 1024, 3200);
                    if (prep.compressed) compressedCount++;
                    const f = prep.file;
                    const th = await makeWebpVariant(f, 800, 0.84);
                    const pv = await makeWebpVariant(f, 2400, 0.88);
                    const estBytes = f.size + (th ? th.size : 0) + (pv ? pv.size : 0) + 4096;
                    preparedItems.push({ file: f, th, pv, estBytes });
                } catch (err) {
                    toast(err.message, true);
                }
            }
            if (!preparedItems.length) return;

            const batchBudget = Math.max(1024 * 1024, Math.floor((state.postMaxBytes || (32 * 1024 * 1024)) * 0.78));
            // 每张照片提交 3 个文件部件（images[] + thumbs[] + previews[]），必须同时受 PHP max_file_uploads 限制
            const maxFilesPerBatch = Math.max(1, Math.floor((state.maxFileUploads || 20) / 3));
            const chunks = [];
            let curChunk = [];
            let curBytes = 0;
            for (const item of preparedItems) {
                if (curChunk.length && (curChunk.length >= maxFilesPerBatch || (curBytes + item.estBytes > batchBudget))) {
                    chunks.push(curChunk);
                    curChunk = [];
                    curBytes = 0;
                }
                curChunk.push(item);
                curBytes += item.estBytes;
            }
            if (curChunk.length) chunks.push(curChunk);

            const uploadedAll = [];
            const allWarnings = [];
            for (const chunk of chunks) {
                const fd = new FormData();
                fd.append('action', 'upload');
                fd.append('csrf_token', csrfToken);
                for (const item of chunk) {
                    fd.append('images[]', item.file);
                    fd.append('thumbs[]', item.th || new Blob(), item.th ? item.th.name : 'empty');
                    fd.append('previews[]', item.pv || new Blob(), item.pv ? item.pv.name : 'empty');
                }
                try {
                    const res = await request('photo-wall.php', { method: 'POST', body: fd });
                    if (Array.isArray(res.data)) uploadedAll.push(...res.data);
                    if (Array.isArray(res.warnings) && res.warnings.length) allWarnings.push(...res.warnings);
                } catch (err) {
                    allWarnings.push(err.message);
                }
            }
            const missingCount = preparedItems.length - uploadedAll.length;
            if (!uploadedAll.length) {
                toast(allWarnings[0] || '照片上传失败，未能写入任何图片', true);
                return;
            }
            const targetAlbum = state.albums.find((a) => a && a.id === albumId);
            if (!targetAlbum) {
                toast('上传已完成，但原目标相册已被删除，未写入其他相册', true);
                return;
            }
            if (nodeId !== null) {
                const targetNode = (Array.isArray(targetAlbum.timeline) ? targetAlbum.timeline : []).find((n) => n && n.id === nodeId);
                if (!targetNode) {
                    toast('上传已完成，但原时间线节点已被删除，未写入其他节点', true);
                    return;
                }
                targetNode.photos = (targetNode.photos || []).concat(uploadedAll);
            } else {
                targetAlbum.photos = (targetAlbum.photos || []).concat(uploadedAll);
            }
            setAlbumsDirty(true);
            renderAlbums();
            const zipHint = compressedCount ? `（其中 ${compressedCount} 张超限大图已自动压缩）` : '';
            if (missingCount > 0 || allWarnings.length) {
                const detail = allWarnings.slice(0, 2).join('；');
                toast(`成功上传 ${uploadedAll.length}/${preparedItems.length} 张，另有 ${Math.max(missingCount, allWarnings.length)} 张漏传或被跳过${detail ? `：${detail}` : ''}。请点击「保存全部相册更改」保存已上传图片`, true);
            } else {
                toast(`已上传 ${uploadedAll.length} 张照片${zipHint}，请点击「保存全部相册更改」生效`);
            }
        };

        $('#albumsWrap').addEventListener('click', (e) => {
            if (!canEditAlbums()) return;
            const zoomImg = e.target.closest('.ph-zoom-img');
            if (zoomImg) {
                const url = zoomImg.getAttribute('data-full-url') || zoomImg.src;
                openModal('照片预览', `<div style="text-align:center;"><img src="${esc(mediaPreviewUrl(url))}" alt="照片预览" style="max-width:100%;max-height:72vh;border-radius:14px;"></div>`);
                return;
            }
            const albCard = e.target.closest('[data-album-idx]');
            if (!albCard) return;
            const ai = parseInt(albCard.getAttribute('data-album-idx'), 10);

            if (e.target.closest('[data-toggle-album]') && !e.target.closest('.lh-album-actions')) {
                if (state.albumOpen.has(ai)) state.albumOpen.delete(ai); else state.albumOpen.add(ai);
                renderAlbums();
                return;
            }
            if (e.target.classList.contains('alb-toggle-btn')) {
                if (state.albumOpen.has(ai)) state.albumOpen.delete(ai); else state.albumOpen.add(ai);
                renderAlbums();
            } else if (e.target.classList.contains('alb-up-btn') && ai > 0) {
                const tmp = state.albums[ai - 1]; state.albums[ai - 1] = state.albums[ai]; state.albums[ai] = tmp;
                state.albumOpen = new Set([ai - 1]);
                setAlbumsDirty(true);
                renderAlbums();
            } else if (e.target.classList.contains('alb-down-btn') && ai < state.albums.length - 1) {
                const tmp = state.albums[ai + 1]; state.albums[ai + 1] = state.albums[ai]; state.albums[ai] = tmp;
                state.albumOpen = new Set([ai + 1]);
                setAlbumsDirty(true);
                renderAlbums();
            } else if (e.target.classList.contains('alb-clean-cap-btn')) {
                let cleared = 0;
                const cleanList = (arr) => (arr || []).forEach((ph) => { if (isRawPhotoName(ph.caption)) { ph.caption = ''; cleared++; } });
                cleanList(state.albums[ai].photos);
                (state.albums[ai].timeline || []).forEach((n) => cleanList(n.photos));
                if (cleared) setAlbumsDirty(true);
                renderAlbums();
                toast(cleared ? `已清理 ${cleared} 条默认文件名图注` : '当前相册没有杂乱文件名图注');
            } else if (e.target.classList.contains('alb-del-btn')) {
                if (!confirm('确定删除整个相册？')) return;
                state.albums.splice(ai, 1);
                state.albumOpen.delete(ai);
                setAlbumsDirty(true);
                renderAlbums();
            } else if (e.target.classList.contains('alb-upload-btn')) {
                $('.alb-upload-input', albCard).click();
            } else if (e.target.classList.contains('ph-del-btn')) {
                const pi = parseInt(e.target.closest('[data-photo-idx]').getAttribute('data-photo-idx'), 10);
                state.albums[ai].photos.splice(pi, 1);
                setAlbumsDirty(true);
                renderAlbums();
            } else if (e.target.classList.contains('alb-add-node')) {
                state.albums[ai].timeline = state.albums[ai].timeline || [];
                state.albums[ai].timeline.push({ id: genClientId('node'), title: '新节点', date: '', description: '', photos: [] });
                setAlbumsDirty(true);
                renderAlbums();
            } else if (e.target.classList.contains('node-up-btn')) {
                const ni = parseInt(e.target.closest('[data-node-idx]').getAttribute('data-node-idx'), 10);
                if (ni > 0) {
                    const tl = state.albums[ai].timeline;
                    const tmp = tl[ni - 1]; tl[ni - 1] = tl[ni]; tl[ni] = tmp;
                    setAlbumsDirty(true);
                    renderAlbums();
                }
            } else if (e.target.classList.contains('node-down-btn')) {
                const ni = parseInt(e.target.closest('[data-node-idx]').getAttribute('data-node-idx'), 10);
                const tl = state.albums[ai].timeline;
                if (ni < tl.length - 1) {
                    const tmp = tl[ni + 1]; tl[ni + 1] = tl[ni]; tl[ni] = tmp;
                    setAlbumsDirty(true);
                    renderAlbums();
                }
            } else if (e.target.classList.contains('node-del-btn')) {
                const ni = parseInt(e.target.closest('[data-node-idx]').getAttribute('data-node-idx'), 10);
                if (!confirm('确定删除该时间线节点及其照片记录？')) return;
                state.albums[ai].timeline.splice(ni, 1);
                setAlbumsDirty(true);
                renderAlbums();
            } else if (e.target.classList.contains('node-ph-del-btn')) {
                const nodeCard = e.target.closest('[data-node-idx]');
                const ni = parseInt(nodeCard.getAttribute('data-node-idx'), 10);
                const pi = parseInt(e.target.closest('[data-node-photo-idx]').getAttribute('data-node-photo-idx'), 10);
                state.albums[ai].timeline[ni].photos.splice(pi, 1);
                setAlbumsDirty(true);
                renderAlbums();
            } else if (e.target.classList.contains('ph-move-left') || e.target.classList.contains('ph-move-right')) {
                const dir = e.target.classList.contains('ph-move-left') ? -1 : 1;
                const nodeCard = e.target.closest('[data-node-idx]');
                let arr, pi;
                if (nodeCard) {
                    const ni = parseInt(nodeCard.getAttribute('data-node-idx'), 10);
                    arr = state.albums[ai].timeline[ni].photos;
                    pi = parseInt(e.target.closest('[data-node-photo-idx]').getAttribute('data-node-photo-idx'), 10);
                } else {
                    arr = state.albums[ai].photos;
                    pi = parseInt(e.target.closest('[data-photo-idx]').getAttribute('data-photo-idx'), 10);
                }
                const target = pi + dir;
                if (arr && target >= 0 && target < arr.length) {
                    const tmp = arr[target]; arr[target] = arr[pi]; arr[pi] = tmp;
                    setAlbumsDirty(true);
                    renderAlbums();
                }
            }
        });

        $('#albumsWrap').addEventListener('input', (e) => {
            if (!canEditAlbums()) return;
            const albCard = e.target.closest('[data-album-idx]');
            if (!albCard) return;
            const ai = parseInt(albCard.getAttribute('data-album-idx'), 10);
            if (e.target.classList.contains('alb-title')) state.albums[ai].title = e.target.value;
            if (e.target.classList.contains('alb-date')) state.albums[ai].date = e.target.value;
            if (e.target.classList.contains('alb-desc')) state.albums[ai].description = e.target.value;
            if (e.target.classList.contains('ph-caption')) {
                const pi = parseInt(e.target.closest('[data-photo-idx]').getAttribute('data-photo-idx'), 10);
                state.albums[ai].photos[pi].caption = e.target.value;
            }
            const nodeCard = e.target.closest('[data-node-idx]');
            if (nodeCard) {
                const ni = parseInt(nodeCard.getAttribute('data-node-idx'), 10);
                const node = state.albums[ai].timeline[ni];
                if (e.target.classList.contains('node-title')) node.title = e.target.value;
                if (e.target.classList.contains('node-date')) node.date = e.target.value;
                if (e.target.classList.contains('node-desc')) node.description = e.target.value;
                if (e.target.classList.contains('node-ph-caption')) {
                    const pi = parseInt(e.target.closest('[data-node-photo-idx]').getAttribute('data-node-photo-idx'), 10);
                    node.photos[pi].caption = e.target.value;
                }
            }
            setAlbumsDirty(true);
        });

        $('#albumsWrap').addEventListener('dragover', (e) => {
            const dz = e.target.closest('.node-dropzone');
            if (!dz) return;
            e.preventDefault();
            dz.classList.add('is-over');
        });
        $('#albumsWrap').addEventListener('dragleave', (e) => {
            const dz = e.target.closest('.node-dropzone');
            if (dz) dz.classList.remove('is-over');
        });
        $('#albumsWrap').addEventListener('drop', (e) => {
            if (!canEditAlbums()) return;
            const dz = e.target.closest('.node-dropzone');
            if (!dz) return;
            e.preventDefault();
            dz.classList.remove('is-over');
            const ai = parseInt(dz.closest('[data-album-idx]').getAttribute('data-album-idx'), 10);
            const ni = parseInt(dz.closest('[data-node-idx]').getAttribute('data-node-idx'), 10);
            const albumId = state.albums[ai]?.id || '';
            const nodeId = state.albums[ai]?.timeline?.[ni]?.id ?? null;
            if (!albumId || !nodeId) return;
            uploadBatchToTarget(e.dataTransfer && e.dataTransfer.files, albumId, nodeId);
        });

        // 等下拉框首次打开再生成目标，避免大型相册构造「照片数 × 节点数」个选项。
        function preparePhotoMove({ target }) {
            if (!canEditAlbums() || !target.classList.contains('lh-photo-move') || target.options.length > 1) return;
            const album = state.albums[Number(target.closest('[data-album-idx]').dataset.albumIdx)];
            const current = target.closest('[data-node-idx]')?.dataset.nodeIdx;
            album.timeline.forEach((node, index) => {
                if (current !== String(index)) target.add(new Option('→ ' + (node.title || '节点 ' + (index + 1)), 'node:' + index));
            });
            if (current !== undefined) target.add(new Option('→ 未归档照片', 'direct'));
        }
        $('#albumsWrap').addEventListener('focusin', preparePhotoMove);
        $('#albumsWrap').addEventListener('pointerdown', preparePhotoMove);

        $('#albumsWrap').addEventListener('change', async (e) => {
            if (!canEditAlbums()) return;
            const albCard = e.target.closest('[data-album-idx]');
            if (!albCard) return;
            const ai = parseInt(albCard.getAttribute('data-album-idx'), 10);

            if (e.target.classList.contains('lh-photo-move')) {
                const dest = e.target.value;
                if (!dest) return;
                const nodeCard = e.target.closest('[data-node-idx]');
                let photoObj;
                if (nodeCard) {
                    const ni = parseInt(nodeCard.getAttribute('data-node-idx'), 10);
                    const pi = parseInt(e.target.closest('[data-node-photo-idx]').getAttribute('data-node-photo-idx'), 10);
                    photoObj = state.albums[ai].timeline[ni].photos.splice(pi, 1)[0];
                } else {
                    const pi = parseInt(e.target.closest('[data-photo-idx]').getAttribute('data-photo-idx'), 10);
                    photoObj = state.albums[ai].photos.splice(pi, 1)[0];
                }
                if (photoObj) {
                    if (dest === 'direct') {
                        state.albums[ai].photos = (state.albums[ai].photos || []).concat([photoObj]);
                    } else if (dest.startsWith('node:')) {
                        const targetNi = parseInt(dest.slice(5), 10);
                        state.albums[ai].timeline[targetNi].photos = (state.albums[ai].timeline[targetNi].photos || []).concat([photoObj]);
                    }
                    setAlbumsDirty(true);
                    renderAlbums();
                }
                return;
            }

            const isAlb = e.target.classList.contains('alb-upload-input');
            const isNode = e.target.classList.contains('node-upload-input');
            if (!isAlb && !isNode) return;
            const ni = isNode ? parseInt(e.target.closest('[data-node-idx]').getAttribute('data-node-idx'), 10) : null;
            const albumId = state.albums[ai]?.id || '';
            const nodeId = isNode ? (state.albums[ai]?.timeline?.[ni]?.id ?? null) : null;
            if (!albumId || (isNode && !nodeId)) return;
            await uploadBatchToTarget(e.target.files, albumId, nodeId);
            e.target.value = '';
        });

        $('#saveAlbumsBtn').addEventListener('click', async () => {
            if (!canEditAlbums() || state.albumsUploading) return;
            state.albumsSaving = true;
            updateAlbumControls();
            try {
                const res = await request('photo-wall.php', {
                    method: 'POST', json: { version: state.albumsVersion, albums: state.albums },
                });
                applyAlbums(res);
                toast('照片墙已保存');
            } catch (err) {
                toast(err.message, true);
            } finally {
                state.albumsSaving = false;
                updateAlbumControls();
            }
        });
    }

    // ---------- 5. 互动与好感度 ----------
    async function loadInteractions() {
        const [wRes, mRes, gRes, fRes, vRes] = await Promise.all([
            request('community.php?action=admin'),
            request('api.php?action=get_messages'),
            request('guest-messages.php?action=list'),
            request('favorability.php?action=list'),
            request('api.php?action=get_vrc_admin').catch(() => ({ data: null })),
        ]);
        state.wall = wRes.data || [];
        state.messages = mRes.data || [];
        state.guest = gRes.data || [];
        state.favorability = fRes.data || [];
        state.favRules = fRes.rules || defaultFavRules();
        state.vrcAdmin = vRes && vRes.data ? vRes.data : state.vrcAdmin;
        const existingUsers = new Set(state.favorability.map((f) => f.username));
        state.favSelected.forEach((u) => { if (!existingUsers.has(u)) state.favSelected.delete(u); });

        renderWall();
        renderMessages();
        renderGuest();
        renderFavorability();
        renderFavRules();
        renderFavVrcPendingHint();
    }

    function renderFavVrcPendingHint() {
        const hint = $('#favVrcPendingHint');
        const txt = $('#favVrcPendingText');
        if (!hint || !txt) return;
        const pending = (state.vrcAdmin && Array.isArray(state.vrcAdmin.pending_friends)) ? state.vrcAdmin.pending_friends : [];
        if (!pending.length) {
            hint.hidden = true;
            return;
        }
        hint.hidden = false;
        txt.textContent = `VRChat 云端监控同步到了 ${pending.length} 位尚未录入的新好友`;
    }

    function defaultFavRules() {
        return {
            tiers: [
                { min: 90, label: '特别在意', message: '特别珍视的挚友！' },
                { min: 80, label: '关系很好', message: '关系很好的朋友，相处时留下了许多开心回忆' },
                { min: 70, label: '相处愉快', message: '会认真记住名字的好朋友' },
                { min: 60, label: '颇有好感', message: '熟悉感正在一点点累积' },
                { min: 40, label: '普通朋友', message: '认识的普通朋友' },
                { min: 0, label: '慢慢了解', message: '还在慢慢了解与熟悉中' },
            ],
            unknown_label: '未知',
            unknown_message: '暂未公开具体好感度数值',
            not_found_title: '没有找到记录',
            not_found_message: '这个名字暂时不在公开名单中，可能尚未录入或同步。',
        };
    }

    function filteredFavorability() {
        const q = ($('#favSearchInput') ? $('#favSearchInput').value : '').trim().toLowerCase();
        const range = $('#favRangeFilter') ? $('#favRangeFilter').value : 'all';
        return state.favorability.filter((f) => {
            if (q && !(f.username || '').toLowerCase().includes(q)) return false;
            const s = Number(f.score);
            if (range === 'unknown') return s < 0;
            if (range === 'high') return s >= 80;
            if (range === 'mid') return s >= 60 && s < 80;
            if (range === 'low') return s >= 0 && s < 60;
            return true;
        });
    }

    function updateFavSelectionUi(filtered) {
        const badge = $('#favSelectedCount');
        if (badge) badge.textContent = `已选 ${state.favSelected.size} 项`;
        const selAll = $('#favSelectAll');
        if (selAll) {
            selAll.checked = filtered.length > 0 && filtered.every((f) => state.favSelected.has(f.username));
        }
    }

    function renderFavRules() {
        const rules = state.favRules || defaultFavRules();
        const wrap = $('#favRulesTiers');
        if (!wrap) return;
        const tiers = Array.isArray(rules.tiers) ? rules.tiers : [];
        wrap.innerHTML = tiers.length ? tiers.map((t, i) => `
            <div class="lh-rule-row" data-rule-idx="${i}">
                <input class="lh-input rule-min" type="number" min="0" max="100" value="${esc(t.min)}" title="最低分数阈值 (0-100)">
                <input class="lh-input rule-label" maxlength="30" placeholder="状态标签（如 特别在意）" value="${esc(t.label || '')}">
                <input class="lh-input rule-msg" maxlength="200" placeholder="查询到该分数段时展示的寄语" value="${esc(t.message || '')}">
                <button type="button" class="lh-btn lh-btn-sm lh-btn-danger rule-del">删除</button>
            </div>
        `).join('') : '<div class="lh-empty">暂无分数段规则，点击「+ 添加分数段」创建</div>';

        if ($('#favRuleUnkLabel')) $('#favRuleUnkLabel').value = rules.unknown_label || '';
        if ($('#favRuleUnkMsg')) $('#favRuleUnkMsg').value = rules.unknown_message || '';
        if ($('#favRuleNfTitle')) $('#favRuleNfTitle').value = rules.not_found_title || '';
        if ($('#favRuleNfMsg')) $('#favRuleNfMsg').value = rules.not_found_message || '';
    }

    function renderWall() {
        const filter = $('#wallFilter').value;
        const list = state.wall.filter((item) => {
            if (filter === 'all') return !item.deleted;
            if (filter === 'private') return item.visibility === 'private' && !item.deleted;
            return !item.deleted && item.status === filter && (filter !== 'approved' || item.visibility === 'public');
        });
        const wrap = $('#wallList');
        if (!list.length) { wrap.innerHTML = '<div class="lh-empty">当前筛选条件下暂无留言</div>'; return; }
        wrap.innerHTML = list.map((item) => `
            <div class="lh-item" data-wall-id="${esc(item.id)}">
                <div class="lh-item-body">
                    <div class="lh-item-title">
                        ${esc(item.name || '匿名访客')}
                        <span class="lh-badge">${item.visibility === 'public' ? '公开' : '私密'}</span>
                        <span class="lh-badge">${esc(item.status)}</span>
                        ${item.pinned ? '<span class="lh-badge lh-badge-accent">置顶</span>' : ''}
                    </div>
                    <p style="margin:6px 0;white-space:pre-wrap;">${esc(item.message)}</p>
                    <div class="lh-item-meta"><span>${esc(item.time)}</span>${item.reply ? `<span>站长回复：${esc(item.reply)}</span>` : ''}</div>
                </div>
                <div class="lh-item-actions">
                    ${item.visibility === 'public' && item.status !== 'approved' ? '<button type="button" class="lh-btn lh-btn-sm lh-btn-primary wall-approve">通过公开</button>' : ''}
                    ${item.status !== 'rejected' ? '<button type="button" class="lh-btn lh-btn-sm wall-reject">隐藏</button>' : ''}
                    <button type="button" class="lh-btn lh-btn-sm wall-pin">${item.pinned ? '取消置顶' : '置顶'}</button>
                    <button type="button" class="lh-btn lh-btn-sm wall-reply">回复</button>
                    <button type="button" class="lh-btn lh-btn-sm lh-btn-danger wall-del">移除</button>
                </div>
            </div>
        `).join('');
    }

    function renderMessages() {
        const wrap = $('#messagesList');
        if (!state.messages.length) { wrap.innerHTML = '<div class="lh-empty">暂无联系页私信</div>'; return; }
        wrap.innerHTML = state.messages.map((m) => {
            const msgImgUrl = (m.image && /^msg_[a-f0-9]+\.(?:jpe?g|png|gif|webp)$/i.test(m.image))
                ? 'private-media.php?file=' + encodeURIComponent(m.image)
                : '';
            return `
            <div class="lh-item" data-msg-id="${esc(m.id)}">
                <div class="lh-item-body">
                    <div class="lh-item-title">${esc(m.name || '匿名')} ${m.read ? '' : '<span class="lh-badge lh-badge-accent">未读</span>'}</div>
                    <p style="margin:6px 0;white-space:pre-wrap;">${esc(m.message)}</p>
                    ${msgImgUrl ? `<div style="margin:8px 0;"><a href="${esc(msgImgUrl)}" target="_blank" rel="noopener noreferrer"><img src="${esc(msgImgUrl)}" alt="私信附件图片" style="max-width:180px;max-height:140px;border-radius:10px;border:1px solid var(--lh-border);object-fit:cover;"></a></div>` : ''}
                    <div class="lh-item-meta"><span>联系方式：${esc(m.contact || '无')}</span><span>${esc(m.time || '')}</span></div>
                    ${m.reply ? `<div class="lh-alert lh-alert-ok" style="margin-top:8px;margin-bottom:0;">已回复：${esc(m.reply)}</div>` : ''}
                </div>
                <div class="lh-item-actions">
                    ${!m.read ? '<button type="button" class="lh-btn lh-btn-sm msg-read">已读</button>' : ''}
                    <button type="button" class="lh-btn lh-btn-sm lh-btn-primary msg-reply">回复</button>
                    <button type="button" class="lh-btn lh-btn-sm lh-btn-danger msg-del">删除</button>
                </div>
            </div>
        `;
        }).join('');
    }

    function renderGuest() {
        const wrap = $('#guestList');
        if (!state.guest.length) { wrap.innerHTML = '<div class="lh-empty">暂无右下角访客留言</div>'; return; }
        wrap.innerHTML = state.guest.map((g) => `
            <div class="lh-item" data-guest-id="${esc(g.id)}">
                <div class="lh-item-body">
                    <div class="lh-item-title">${g.read ? '' : '<span class="lh-badge lh-badge-accent">未读</span> '}${esc(g.time || '')}</div>
                    <p style="margin:6px 0;white-space:pre-wrap;">${esc(g.message)}</p>
                </div>
                <div class="lh-item-actions">
                    ${!g.read ? '<button type="button" class="lh-btn lh-btn-sm guest-read">标记已读</button>' : ''}
                    <button type="button" class="lh-btn lh-btn-sm lh-btn-danger guest-del">删除</button>
                </div>
            </div>
        `).join('');
    }

    function renderFavorability() {
        const wrap = $('#favList');
        const filtered = filteredFavorability();
        updateFavSelectionUi(filtered);
        if (!filtered.length) { wrap.innerHTML = '<div class="lh-empty">暂无匹配的好感度记录</div>'; return; }
        wrap.innerHTML = filtered.map((f) => `
            <div class="lh-item" data-fav-user="${esc(f.username)}">
                <label class="lh-row" style="align-items:center;gap:12px;flex:1;min-width:0;cursor:pointer;">
                    <input type="checkbox" class="fav-cb" value="${esc(f.username)}" ${state.favSelected.has(f.username) ? 'checked' : ''}>
                    <div class="lh-item-body">
                        <div class="lh-item-title">${esc(f.username)} · <span class="lh-badge lh-badge-accent">${f.score < 0 ? '未知' : f.score + ' 分'}</span></div>
                        <div class="lh-item-meta"><span>更新时间：${esc(f.update_date || '')}</span></div>
                    </div>
                </label>
                <div class="lh-item-actions">
                    <button type="button" class="lh-btn lh-btn-sm fav-edit">编辑</button>
                    <button type="button" class="lh-btn lh-btn-sm lh-btn-danger fav-del">删除</button>
                </div>
            </div>
        `).join('');
    }

    function bindInteractionEvents() {
        $('#wallFilter').addEventListener('change', renderWall);
        $('#wallList').addEventListener('click', async (e) => {
            const row = e.target.closest('[data-wall-id]');
            if (!row) return;
            const id = row.getAttribute('data-wall-id');
            try {
                if (e.target.classList.contains('wall-approve')) {
                    await request('community.php?action=moderate', { method: 'POST', json: { id, status: 'approved' } });
                } else if (e.target.classList.contains('wall-reject')) {
                    await request('community.php?action=moderate', { method: 'POST', json: { id, status: 'rejected' } });
                } else if (e.target.classList.contains('wall-pin')) {
                    const current = state.wall.find((w) => w.id === id);
                    await request('community.php?action=moderate', { method: 'POST', json: { id, pinned: !(current && current.pinned) } });
                } else if (e.target.classList.contains('wall-del')) {
                    if (!confirm('确定移除这条留言？')) return;
                    await request('community.php?action=moderate', { method: 'POST', json: { id, deleted: true } });
                } else if (e.target.classList.contains('wall-reply')) {
                    const reply = prompt('输入站长回复内容：');
                    if (reply === null) return;
                    await request('community.php?action=moderate', { method: 'POST', json: { id, reply } });
                } else {
                    return;
                }
                toast('留言状态已更新');
                await loadInteractions();
            } catch (err) { toast(err.message, true); }
        });

        $('#messagesList').addEventListener('click', async (e) => {
            const row = e.target.closest('[data-msg-id]');
            if (!row) return;
            const id = row.getAttribute('data-msg-id');
            try {
                if (e.target.classList.contains('msg-read')) {
                    await request('api.php?action=mark_read', { method: 'POST', json: { id } });
                    await loadInteractions();
                } else if (e.target.classList.contains('msg-del')) {
                    if (!confirm('确定删除该消息？')) return;
                    await request('api.php?action=delete_message', { method: 'POST', json: { id } });
                    await loadInteractions();
                } else if (e.target.classList.contains('msg-reply')) {
                    const body = openModal('回复联系消息', `
                        <div class="lh-field"><label>回复内容</label><textarea class="lh-textarea" id="mrText" rows="5"></textarea></div>
                        <div class="lh-row" style="margin-bottom:14px;">
                            <label class="lh-switch"><input type="checkbox" id="mrMail" checked><span>若对方留了邮箱则发送邮件通知</span></label>
                            <label class="lh-switch"><input type="checkbox" id="mrPub"><span>公开展示在联系页回复区</span></label>
                        </div>
                        <button type="button" class="lh-btn lh-btn-primary" id="mrSendBtn">提交回复</button>
                    `);
                    $('#mrSendBtn', body).addEventListener('click', async () => {
                        try {
                            const res = await request('api.php?action=reply_message', {
                                method: 'POST',
                                json: { id, reply: $('#mrText', body).value, send_email: $('#mrMail', body).checked, public_reply: $('#mrPub', body).checked },
                            });
                            closeModal();
                            toast(res.message);
                            await loadInteractions();
                        } catch (err) { toast(err.message, true); }
                    });
                }
            } catch (err) { toast(err.message, true); }
        });

        $('#guestList').addEventListener('click', async (e) => {
            const row = e.target.closest('[data-guest-id]');
            if (!row) return;
            const id = row.getAttribute('data-guest-id');
            try {
                if (e.target.classList.contains('guest-read')) {
                    await request('guest-messages.php?action=read', { method: 'POST', json: { id } });
                } else if (e.target.classList.contains('guest-del')) {
                    if (!confirm('确定删除这条访客留言？')) return;
                    await request('guest-messages.php?action=delete', { method: 'POST', json: { id } });
                } else { return; }
                toast('已更新');
                await loadInteractions();
            } catch (err) { toast(err.message, true); }
        });

        const openFavModal = (rec = null) => {
            const r = rec || { username: '', score: 60, update_date: new Date().toISOString().slice(0, 10) };
            const body = openModal(rec ? '编辑好感度' : '新增好感度记录', `
                <div class="lh-field"><label>用户名</label><input class="lh-input" id="favUser" value="${esc(r.username)}"></div>
                <div class="lh-grid-2">
                    <div class="lh-field"><label>好感度（0–100，填 -1 表示未知）</label><input class="lh-input" id="favScore" type="number" min="-1" max="100" value="${esc(r.score)}"></div>
                    <div class="lh-field"><label>更新日期</label><input class="lh-input" id="favDate" value="${esc(r.update_date || '')}"></div>
                </div>
                <button type="button" class="lh-btn lh-btn-primary" id="favSaveBtn">保存记录</button>
            `);
            $('#favSaveBtn', body).addEventListener('click', async () => {
                try {
                    await request('favorability.php?action=save', {
                        method: 'POST',
                        json: {
                            original_username: rec ? rec.username : '',
                            username: $('#favUser', body).value.trim(),
                            score: parseInt($('#favScore', body).value, 10),
                            update_date: $('#favDate', body).value.trim(),
                        },
                    });
                    closeModal();
                    toast('好感度记录已保存');
                    await loadInteractions();
                } catch (err) { toast(err.message, true); }
            });
        };

        $('#addFavBtn').addEventListener('click', () => openFavModal());
        $('#favSearchInput').addEventListener('input', renderFavorability);
        $('#favRangeFilter').addEventListener('change', renderFavorability);
        $('#favSelectAll').addEventListener('change', (e) => {
            const filtered = filteredFavorability();
            if (e.target.checked) filtered.forEach((f) => state.favSelected.add(f.username));
            else filtered.forEach((f) => state.favSelected.delete(f.username));
            renderFavorability();
        });
        $('#favBatchDelBtn').addEventListener('click', async () => {
            const usernames = Array.from(state.favSelected);
            if (!usernames.length) return toast('请先勾选要删除的好感度记录', true);
            if (!confirm(`确定批量删除选中的 ${usernames.length} 条记录？此操作会自动留存快照。`)) return;
            try {
                const res = await request('favorability.php?action=batch_delete', { method: 'POST', json: { usernames } });
                state.favSelected.clear();
                toast(`已批量删除 ${res.deleted ?? usernames.length} 条记录`);
                await loadInteractions();
            } catch (err) { toast(err.message, true); }
        });
        $('#favBatchScoreBtn').addEventListener('click', () => {
            const usernames = Array.from(state.favSelected);
            if (!usernames.length) return toast('请先勾选要修改的好感度记录', true);
            const body = openModal(`批量修改 ${usernames.length} 条记录的分数`, `
                <div class="lh-grid-2">
                    <div class="lh-field"><label>目标好感度（0–100，-1 表示未知）</label><input class="lh-input" id="favBatchScore" type="number" min="-1" max="100" value="80"></div>
                    <div class="lh-field"><label>更新日期</label><input class="lh-input" id="favBatchDate" value="${esc(new Date().toISOString().slice(0, 10))}"></div>
                </div>
                <button type="button" class="lh-btn lh-btn-primary" id="favBatchSaveBtn">确认批量修改</button>
            `);
            $('#favBatchSaveBtn', body).addEventListener('click', async () => {
                try {
                    const res = await request('favorability.php?action=batch_update', {
                        method: 'POST',
                        json: {
                            usernames,
                            score: parseInt($('#favBatchScore', body).value, 10),
                            update_date: $('#favBatchDate', body).value.trim(),
                        },
                    });
                    closeModal();
                    toast(`已更新 ${res.updated ?? usernames.length} 条记录`);
                    await loadInteractions();
                } catch (err) { toast(err.message, true); }
            });
        });

        $('#favList').addEventListener('change', (e) => {
            if (!e.target.classList.contains('fav-cb')) return;
            const u = e.target.value;
            if (e.target.checked) state.favSelected.add(u); else state.favSelected.delete(u);
            updateFavSelectionUi(filteredFavorability());
        });

        $('#favList').addEventListener('click', async (e) => {
            const row = e.target.closest('[data-fav-user]');
            if (!row) return;
            const username = row.getAttribute('data-fav-user');
            const rec = state.favorability.find((f) => f.username === username);
            try {
                if (e.target.classList.contains('fav-edit') && rec) openFavModal(rec);
                else if (e.target.classList.contains('fav-del')) {
                    if (!confirm(`确定删除 ${username} 的记录？`)) return;
                    await request('favorability.php?action=delete', { method: 'POST', json: { username } });
                    state.favSelected.delete(username);
                    toast('记录已删除');
                    await loadInteractions();
                }
            } catch (err) { toast(err.message, true); }
        });

        const goVrcBtn = $('#favGoVrcPendingBtn');
        if (goVrcBtn) {
            goVrcBtn.addEventListener('click', () => {
                const mediaNav = $('.lh-nav-item[data-section="media"]');
                if (mediaNav) mediaNav.click();
                const vrcTab = $('[data-subtab="med-vrc"]');
                if (vrcTab) vrcTab.click();
            });
        }
        $('#addFavTierBtn').addEventListener('click', () => {
            state.favRules = state.favRules || defaultFavRules();
            state.favRules.tiers.push({ min: 50, label: '新分段', message: '' });
            renderFavRules();
        });
        $('#resetFavRulesBtn').addEventListener('click', () => {
            if (!confirm('确认恢复为默认分段文案？（点击「保存寄语规则」后生效）')) return;
            state.favRules = defaultFavRules();
            renderFavRules();
        });
        $('#favRulesTiers').addEventListener('input', (e) => {
            const row = e.target.closest('[data-rule-idx]');
            if (!row || !state.favRules) return;
            const idx = parseInt(row.getAttribute('data-rule-idx'), 10);
            const t = state.favRules.tiers[idx];
            if (!t) return;
            if (e.target.classList.contains('rule-min')) t.min = parseInt(e.target.value, 10) || 0;
            if (e.target.classList.contains('rule-label')) t.label = e.target.value;
            if (e.target.classList.contains('rule-msg')) t.message = e.target.value;
        });
        $('#favRulesTiers').addEventListener('click', (e) => {
            if (!e.target.classList.contains('rule-del') || !state.favRules) return;
            const idx = parseInt(e.target.closest('[data-rule-idx]').getAttribute('data-rule-idx'), 10);
            state.favRules.tiers.splice(idx, 1);
            renderFavRules();
        });
        $('#saveFavRulesBtn').addEventListener('click', async () => {
            const rules = Object.assign({}, state.favRules || defaultFavRules(), {
                unknown_label: $('#favRuleUnkLabel').value.trim(),
                unknown_message: $('#favRuleUnkMsg').value.trim(),
                not_found_title: $('#favRuleNfTitle').value.trim(),
                not_found_message: $('#favRuleNfMsg').value.trim(),
            });
            try {
                const res = await request('favorability.php?action=save_rules', { method: 'POST', json: { rules } });
                state.favRules = res.data;
                renderFavRules();
                toast('好感度自定义寄语已保存');
            } catch (err) { toast(err.message, true); }
        });
    }

    // ---------- 6. 音乐与状态联动 ----------
    async function loadMediaAndStatus() {
        const [contentRes, musicRes, ncRes, vrcAdminRes] = await Promise.all([
            request('api.php?action=get_admin_content'),
            request('music-library.php'),
            request('netease.php'),
            request('api.php?action=get_vrc_admin'),
        ]);
        state.content = contentRes.data;
        state.tracks = musicRes.data || [];
        state.netease = ncRes.data;
        state.vrcAdmin = vrcAdminRes.data;

        const mp = (state.content && state.content.music_player) || {};
        $('#mpEnabled').checked = mp.enabled !== false;
        if ($('#mpAutoplay')) $('#mpAutoplay').checked = !!mp.autoplay;
        const defVol = Math.max(0, Math.min(100, Number.isFinite(Number(mp.default_volume)) ? Math.trunc(Number(mp.default_volume)) : 30));
        if ($('#mpDefaultVolume')) $('#mpDefaultVolume').value = String(defVol);
        if ($('#mpDefaultVolumeVal')) $('#mpDefaultVolumeVal').textContent = String(defVol);
        $('#mpMode').value = mp.mode || 'list';
        renderPlaylist(mp.playlist || []);
        renderLyricsSelect();
        renderNetease(ncRes.data);
        renderVrcAdmin();
    }

    function renderVrcAdmin() {
        const va = state.vrcAdmin || {};
        const v = va.status || {};
        const set = va.vrc_settings || {};
        const stBox = $('#vrcCurrentStatus');
        if (stBox) {
            stBox.textContent = v.configured
                ? `已配置 · 同步状态：${v.sync_state} · 显示名称：${(v.profile && v.profile.display_name) || '暂无'}${va.updated_at ? ' · 最近推送：' + va.updated_at : ''}`
                : '当前未检测到 VRChat Bridge 推送记录。';
        }
        const alertSt = va.alert_state || {};
        const banner = $('#vrcAlertBanner');
        if (banner) {
            banner.hidden = !alertSt.active;
            if (alertSt.active && $('#vrcAlertText')) {
                $('#vrcAlertText').textContent = `告警 [${alertSt.type || 'sync_error'}]：${alertSt.message || '同步异常'}（${alertSt.at || ''}）`;
            }
        }
        if ($('#vrcSetPublic')) $('#vrcSetPublic').checked = va.vrc_public !== false;
        if ($('#vrcSetStealth')) $('#vrcSetStealth').checked = !!set.stealth_mode;
        if ($('#vrcSetWorld')) $('#vrcSetWorld').checked = set.show_world !== false;
        if ($('#vrcSetHidePrivate')) $('#vrcSetHidePrivate').checked = set.hide_private_world !== false;
        if ($('#vrcSetPrivateLabel')) $('#vrcSetPrivateLabel').value = set.private_world_label || '私密空间';
        if ($('#vrcSetDesc')) $('#vrcSetDesc').checked = set.show_status_desc !== false;
        if ($('#vrcSetDuration')) $('#vrcSetDuration').checked = set.show_duration !== false;
        if ($('#vrcSetHeatmap')) $('#vrcSetHeatmap').checked = set.show_heatmap !== false;
        if ($('#vrcSetProfileCard')) $('#vrcSetProfileCard').checked = set.show_profile_card !== false;
        if ($('#vrcSetJoinGlow')) $('#vrcSetJoinGlow').checked = set.join_me_glow !== false;
        if ($('#vrcSetFriendSync')) $('#vrcSetFriendSync').checked = !!set.friend_sync_enabled;
        if ($('#vrcSetAlertEmail')) $('#vrcSetAlertEmail').checked = !!set.alert_email_enabled;
        if ($('#vrcSetAlertEmailTo')) $('#vrcSetAlertEmailTo').value = set.alert_email_to || '';

        const pending = Array.isArray(va.pending_friends) ? va.pending_friends : [];
        const validSet = new Set(pending.map((f) => f.display_name));
        state.vrcPendingSelected.forEach((n) => { if (!validSet.has(n)) state.vrcPendingSelected.delete(n); });
        if ($('#vrcPendingCount')) $('#vrcPendingCount').textContent = `${pending.length} 人待整理` + (va.ignored_count ? `（已忽略 ${va.ignored_count} 人）` : '');
        if ($('#vrcPendingSelectAll')) $('#vrcPendingSelectAll').checked = pending.length > 0 && pending.every((f) => state.vrcPendingSelected.has(f.display_name));
        const wrap = $('#vrcPendingList');
        if (wrap) {
            wrap.innerHTML = pending.length ? pending.map((f) => `
                <div class="lh-item" data-vrc-friend="${esc(f.display_name)}">
                    <label class="lh-row" style="align-items:center;gap:12px;flex:1;min-width:0;cursor:pointer;">
                        <input type="checkbox" class="vrc-pf-cb" value="${esc(f.display_name)}" ${state.vrcPendingSelected.has(f.display_name) ? 'checked' : ''}>
                        <div class="lh-item-body">
                            <div class="lh-item-title">${esc(f.display_name)}</div>
                            <div class="lh-item-meta"><span>发现于：${esc((f.seen_at || '').slice(0, 19).replace('T', ' '))}</span></div>
                        </div>
                    </label>
                    <div class="lh-item-actions">
                        <button type="button" class="lh-btn lh-btn-sm lh-btn-primary vrc-pf-import">导入好感度</button>
                        <button type="button" class="lh-btn lh-btn-sm lh-btn-danger vrc-pf-ignore">忽略</button>
                    </div>
                </div>
            `).join('') : '<div class="lh-empty">暂无待整理的 VRChat 新好友</div>';
        }
    }

    function renderPlaylist(list) {
        const wrap = $('#playlistWrap');
        if (!list.length) {
            wrap.innerHTML = '<div class="lh-empty">暂无本地歌曲，点击「+ 添加歌曲」填写音频直链即可</div>';
            return;
        }
        wrap.innerHTML = list.map((s, i) => `
            <div class="lh-item" data-track-idx="${i}">
                <div class="lh-item-body lh-grid-2">
                    <input class="lh-input tr-name" placeholder="歌名" value="${esc(s.name)}">
                    <input class="lh-input tr-artist" placeholder="歌手" value="${esc(s.artist)}">
                    <input class="lh-input tr-url" placeholder="音频 URL (https:// 或 uploads/...)" value="${esc(s.url)}">
                    <input class="lh-input tr-cover" placeholder="封面 URL（可选）" value="${esc(s.cover || '')}">
                </div>
                <button type="button" class="lh-btn lh-btn-sm lh-btn-danger tr-del">移除</button>
            </div>
        `).join('');
    }

    function renderLyricsSelect() {
        const sel = $('#lyricsSongSelect');
        if (!state.tracks.length) {
            sel.innerHTML = '<option value="">请先添加并保存歌曲</option>';
            $('#lyricsText').value = '';
            return;
        }
        sel.innerHTML = state.tracks.map((t) => `<option value="${esc(t.url)}">${esc(t.name)} - ${esc(t.artist)}</option>`).join('');
        $('#lyricsText').value = state.tracks[0].lyrics || '';
    }

    function renderNetease(nc) {
        $('#ncEndpoint').value = nc.endpoint || '';
        $('#ncStatusBox').textContent = nc.connected
            ? `已绑定账号：${nc.profile.name}（共 ${nc.catalog.length} 个歌单）`
            : '尚未绑定网易云账号';
        $('#ncEnabled').checked = !!nc.enabled;
        if ($('#ncUseCookieForTracks')) $('#ncUseCookieForTracks').checked = !!nc.use_cookie_for_tracks;
        const selected = new Set(nc.selected || []);
        const wrap = $('#ncCatalogList');
        if (!(nc.catalog || []).length) {
            wrap.innerHTML = '<div class="lh-empty">绑定账号后点击「刷新歌单」加载歌单列表</div>';
            return;
        }
        wrap.innerHTML = nc.catalog.map((pl) => `
            <label class="lh-item" style="cursor:${pl.private ? 'not-allowed' : 'pointer'};opacity:${pl.private ? '.65' : '1'};">
                <span class="lh-row"><input type="checkbox" class="nc-pl-cb" value="${esc(pl.id)}" ${pl.private ? 'disabled' : ''} ${(selected.has(pl.id) && !pl.private) ? 'checked' : ''}><strong>${esc(pl.name)}</strong>${pl.private ? '<span class="lh-badge lh-badge-warn">私密歌单·已保护</span>' : ''}</span>
                <span class="lh-badge">${pl.count} 首</span>
            </label>
        `).join('');
    }

    function bindMediaEvents() {
        $('#addTrackBtn').addEventListener('click', () => {
            const list = $$('[data-track-idx]', $('#playlistWrap')).map((r) => ({
                name: $('.tr-name', r).value.trim(),
                artist: $('.tr-artist', r).value.trim(),
                url: $('.tr-url', r).value.trim(),
                cover: $('.tr-cover', r).value.trim(),
            }));
            list.push({ name: '', artist: '', url: '', cover: '' });
            renderPlaylist(list);
        });
        $('#playlistWrap').addEventListener('click', (e) => {
            if (e.target.classList.contains('tr-del')) e.target.closest('[data-track-idx]').remove();
        });
        $('#mpDefaultVolume')?.addEventListener('input', () => {
            if ($('#mpDefaultVolumeVal')) $('#mpDefaultVolumeVal').textContent = $('#mpDefaultVolume').value;
        });
        $('#savePlaylistBtn').addEventListener('click', async () => {
            const playlist = $$('[data-track-idx]', $('#playlistWrap')).map((r) => ({
                name: $('.tr-name', r).value.trim() || '未知歌曲',
                artist: $('.tr-artist', r).value.trim() || '未知歌手',
                url: $('.tr-url', r).value.trim(),
                cover: $('.tr-cover', r).value.trim(),
            })).filter((s) => s.url);
            try {
                await request('api.php?action=save_content', {
                    method: 'POST',
                    json: {
                        music_player: {
                            enabled: $('#mpEnabled').checked,
                            mode: $('#mpMode').value,
                            autoplay: $('#mpAutoplay') ? $('#mpAutoplay').checked : false,
                            default_volume: $('#mpDefaultVolume') ? (parseInt($('#mpDefaultVolume').value, 10) || 0) : 30,
                            playlist,
                        },
                    },
                });
                toast('歌单与播放设置已保存');
                await loadMediaAndStatus();
            } catch (e) { toast(e.message, true); }
        });

        $('#lyricsSongSelect').addEventListener('change', () => {
            const found = state.tracks.find((t) => t.url === $('#lyricsSongSelect').value);
            $('#lyricsText').value = found ? (found.lyrics || '') : '';
        });
        $('#importLrcBtn').addEventListener('click', () => $('#lrcFile').click());
        $('#lrcFile').addEventListener('change', async () => {
            const f = $('#lrcFile').files[0];
            if (!f) return;
            $('#lyricsText').value = await f.text();
            $('#lrcFile').value = '';
        });
        $('#saveLyricsBtn').addEventListener('click', async () => {
            try {
                await request('music-library.php', {
                    method: 'POST',
                    json: { url: $('#lyricsSongSelect').value, lyrics: $('#lyricsText').value },
                });
                toast('歌词已保存');
            } catch (e) { toast(e.message, true); }
        });

        $('#ncSaveEndpointBtn').addEventListener('click', async () => {
            try {
                const res = await request('netease.php', { method: 'POST', json: { action: 'service', endpoint: $('#ncEndpoint').value.trim() } });
                renderNetease(res.data);
                toast(res.message);
            } catch (e) { toast(e.message, true); }
        });
        $('#ncQrBtn').addEventListener('click', async () => {
            try {
                clearInterval(state.qrTimer);
                const res = await request('netease.php', { method: 'POST', json: { action: 'qr_start' } });
                $('#ncQrWrap').hidden = false;
                $('#ncQrImg').src = res.data.image;
                $('#ncQrState').textContent = res.message;
                state.qrTimer = setInterval(async () => {
                    try {
                        const chk = await request('netease.php', { method: 'POST', json: { action: 'qr_check' } });
                        $('#ncQrState').textContent = chk.message;
                        if (chk.data.status === 'connected') {
                            clearInterval(state.qrTimer);
                            $('#ncQrWrap').hidden = true;
                            renderNetease(chk.data.settings);
                            toast('网易云账号绑定成功');
                        } else if (chk.data.status === 'expired') {
                            clearInterval(state.qrTimer);
                        }
                    } catch (err) { clearInterval(state.qrTimer); }
                }, 2500);
            } catch (e) { toast(e.message, true); }
        });
        $('#ncRefreshBtn').addEventListener('click', async () => {
            try {
                const res = await request('netease.php', { method: 'POST', json: { action: 'refresh' } });
                renderNetease(res.data);
                toast(res.message);
            } catch (e) { toast(e.message, true); }
        });
        $('#ncDisconnectBtn').addEventListener('click', async () => {
            if (!confirm('确认解除网易云绑定？')) return;
            try {
                const res = await request('netease.php', { method: 'POST', json: { action: 'disconnect' } });
                renderNetease(res.data);
                toast(res.message);
            } catch (e) { toast(e.message, true); }
        });
        $('#ncPublishBtn').addEventListener('click', async () => {
            try {
                const selected = $$('.nc-pl-cb:checked').map((cb) => cb.value);
                const res = await request('netease.php', {
                    method: 'POST',
                    json: {
                        action: 'publish',
                        enabled: $('#ncEnabled').checked,
                        use_cookie_for_tracks: Boolean($('#ncUseCookieForTracks') && $('#ncUseCookieForTracks').checked),
                        selected,
                    },
                });
                renderNetease(res.data);
                toast(res.message);
            } catch (e) { toast(e.message, true); }
        });

        $('#genVrcSecretBtn').addEventListener('click', () => {
            const arr = new Uint8Array(32);
            crypto.getRandomValues(arr);
            $('#vrcSecretInput').value = Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
        });
        $('#saveVrcSecretBtn').addEventListener('click', async () => {
            try {
                const res = await request('api.php?action=save_vrc_secret', { method: 'POST', json: { secret: $('#vrcSecretInput').value.trim() } });
                toast(res.message);
                await loadMediaAndStatus();
            } catch (e) { toast(e.message, true); }
        });

        $('#saveVrcSettingsBtn').addEventListener('click', async () => {
            const vrcPublic = $('#vrcSetPublic').checked;
            const vrcSettings = {
                stealth_mode: $('#vrcSetStealth').checked,
                show_world: $('#vrcSetWorld').checked,
                hide_private_world: $('#vrcSetHidePrivate').checked,
                private_world_label: $('#vrcSetPrivateLabel').value.trim() || '私密空间',
                show_status_desc: $('#vrcSetDesc').checked,
                show_duration: $('#vrcSetDuration').checked,
                show_heatmap: $('#vrcSetHeatmap').checked,
                show_profile_card: $('#vrcSetProfileCard').checked,
                join_me_glow: $('#vrcSetJoinGlow').checked,
                friend_sync_enabled: $('#vrcSetFriendSync').checked,
                alert_email_enabled: $('#vrcSetAlertEmail').checked,
                alert_email_to: $('#vrcSetAlertEmailTo').value.trim(),
            };
            try {
                await request('api.php?action=save_content', {
                    method: 'POST',
                    json: { vrc_public: vrcPublic, vrc_settings: vrcSettings },
                });
                if ($('#cVrcPublic')) $('#cVrcPublic').checked = vrcPublic;
                toast('VRChat 展示与联动开关已保存');
                await loadMediaAndStatus();
            } catch (e) { toast(e.message, true); }
        });

        const runVrcPendingOp = async (payload) => {
            const res = await request('api.php?action=vrc_pending_action', { method: 'POST', json: payload });
            toast(res.message || '操作已完成');
            await loadMediaAndStatus();
        };

        if ($('#vrcClearAlertBtn')) {
            $('#vrcClearAlertBtn').addEventListener('click', () => runVrcPendingOp({ op: 'clear_alert' }).catch((e) => toast(e.message, true)));
        }
        if ($('#vrcResetIgnoredBtn')) {
            $('#vrcResetIgnoredBtn').addEventListener('click', async () => {
                if (!confirm('确认重置已忽略好友名单？后续同步会重新检测这些好友。')) return;
                runVrcPendingOp({ op: 'clear_ignored' }).catch((e) => toast(e.message, true));
            });
        }
        if ($('#vrcPendingSelectAll')) {
            $('#vrcPendingSelectAll').addEventListener('change', (e) => {
                const list = (state.vrcAdmin && state.vrcAdmin.pending_friends) || [];
                if (e.target.checked) list.forEach((f) => state.vrcPendingSelected.add(f.display_name));
                else list.forEach((f) => state.vrcPendingSelected.delete(f.display_name));
                renderVrcAdmin();
            });
        }
        if ($('#vrcPendingList')) {
            $('#vrcPendingList').addEventListener('change', (e) => {
                if (!e.target.classList.contains('vrc-pf-cb')) return;
                if (e.target.checked) state.vrcPendingSelected.add(e.target.value);
                else state.vrcPendingSelected.delete(e.target.value);
            });
            $('#vrcPendingList').addEventListener('click', (e) => {
                const row = e.target.closest('[data-vrc-friend]');
                if (!row) return;
                const name = row.getAttribute('data-vrc-friend');
                const score = parseInt($('#vrcPendingScore') ? $('#vrcPendingScore').value : '-1', 10);
                if (e.target.classList.contains('vrc-pf-import')) {
                    runVrcPendingOp({ op: 'import', names: [name], score: Number.isFinite(score) ? score : -1 }).catch((err) => toast(err.message, true));
                } else if (e.target.classList.contains('vrc-pf-ignore')) {
                    runVrcPendingOp({ op: 'ignore', names: [name] }).catch((err) => toast(err.message, true));
                }
            });
        }
        if ($('#vrcPendingImportBtn')) {
            $('#vrcPendingImportBtn').addEventListener('click', () => {
                const names = Array.from(state.vrcPendingSelected);
                if (!names.length) return toast('请先勾选要导入的好友', true);
                const score = parseInt($('#vrcPendingScore') ? $('#vrcPendingScore').value : '-1', 10);
                runVrcPendingOp({ op: 'import', names, score: Number.isFinite(score) ? score : -1 }).catch((err) => toast(err.message, true));
            });
        }
        if ($('#vrcPendingIgnoreBtn')) {
            $('#vrcPendingIgnoreBtn').addEventListener('click', () => {
                const names = Array.from(state.vrcPendingSelected);
                if (!names.length) return toast('请先勾选要忽略的好友', true);
                runVrcPendingOp({ op: 'ignore', names }).catch((err) => toast(err.message, true));
            });
        }
    }

    // ---------- 7. SMTP / Resend 邮件通知 ----------
    async function loadSmtp() {
        const res = await request('api.php?action=get_smtp');
        const s = res.data;
        const isCf = s.runtime === 'cloudflare' || s.provider === 'resend';
        state.mailRuntime = isCf ? 'cloudflare' : 'php';
        if ($('#cfMailAlert')) $('#cfMailAlert').hidden = !isCf;
        $$('[data-smtp-only]').forEach((el) => { el.hidden = isCf; });
        if ($('#smtpCardTitle')) $('#smtpCardTitle').textContent = isCf ? 'Resend 邮件通知配置' : 'SMTP 发信配置';
        if ($('#smtpCardDesc')) {
            $('#smtpCardDesc').innerHTML = isCf
                ? '密钥不会在接口明文回传；也支持在 Cloudflare Worker 环境变量中通过 <code>RESEND_API_KEY</code> 与 <code>RESEND_FROM_EMAIL</code> 注入。'
                : '密码不会在接口明文回传；也支持在部署环境的 <code>.env</code> 中通过 <code>SMTP_*</code> 变量注入。';
        }
        if ($('#smtpPassLabel')) $('#smtpPassLabel').textContent = isCf ? 'Resend API Key（留空不修改）' : '授权码 / 密码（留空不修改）';
        if ($('#smtpTestTo')) $('#smtpTestTo').placeholder = isCf ? '测试收件邮箱（必填或留空发到发件邮箱）' : '测试收件箱（留空只测握手登录）';

        $('#smtpEnabled').checked = !!s.enabled;
        $('#smtpHost').value = s.host || '';
        $('#smtpPort').value = s.port || 465;
        $('#smtpEnc').value = s.encryption || 'ssl';
        $('#smtpUser').value = s.username || '';
        $('#smtpPass').value = '';
        $('#smtpPass').placeholder = s.has_password
            ? '已保存（留空则保持不变）'
            : (isCf ? 're_xxxxxxxxxxxxxxxx' : '输入授权码或密码');
        $('#smtpFromName').value = s.from_name || '';
        $('#smtpFromEmail').value = s.from_email || '';
    }

    function bindSmtpEvents() {
        $('#saveSmtpBtn').addEventListener('click', async () => {
            try {
                await request('api.php?action=save_smtp', {
                    method: 'POST',
                    json: {
                        enabled: $('#smtpEnabled').checked,
                        provider: state.mailRuntime === 'cloudflare' ? 'resend' : 'smtp',
                        host: $('#smtpHost').value.trim(),
                        port: parseInt($('#smtpPort').value, 10) || 465,
                        encryption: $('#smtpEnc').value,
                        username: $('#smtpUser').value.trim(),
                        password: $('#smtpPass').value,
                        from_name: $('#smtpFromName').value.trim(),
                        from_email: $('#smtpFromEmail').value.trim(),
                    },
                });
                toast(state.mailRuntime === 'cloudflare' ? 'Resend 配置已保存' : 'SMTP 配置已保存');
                await loadSmtp();
            } catch (e) { toast(e.message, true); }
        });
        $('#testSmtpBtn').addEventListener('click', async () => {
            try {
                const res = await request('api.php?action=test_smtp', { method: 'POST', json: { to: $('#smtpTestTo').value.trim() } });
                toast(res.message);
            } catch (e) { toast(e.message, true); }
        });
    }

    // ---------- 8. 数据与安全 ----------
    const updaterState = {
        status: null,
        check: null,
        deployRuns: [],
        pollTimer: null,
    };

    function safeGithubUrl(url) {
        const s = String(url || '').trim();
        return /^https:\/\/github\.com\/[a-zA-Z0-9_.\-\/=?&#]+$/.test(s) ? s : '';
    }

    function renderUpdaterStatus() {
        const st = updaterState.status;
        if (!st) return;

        const isCf = st.runtime === 'cloudflare';
        $('#updaterEnvSummary').innerHTML = `当前版本：<strong>v${esc(st.current_version || '1.5.7')}</strong> &nbsp;|&nbsp; 运行模式：<strong>${isCf ? 'Cloudflare 无服务器模式' : 'PHP 服务器模式'}</strong> &nbsp;|&nbsp; 上游仓库：<code>${esc(st.upstream_repo || 'XiGuaOhh/LiquidHome')}</code>`;

        $('#updaterCfBox').hidden = !isCf;
        $('#updaterPhpBox').hidden = isCf;

        if (isCf) {
            const repoBadge = st.github_repo
                ? (st.github_repo_valid ? `<code>${esc(st.github_repo)}</code>` : `<span style="color:#b91c1c;">格式无效：${esc(st.github_repo)}</span>`)
                : '未配置 <code>GITHUB_REPO</code>';
            const tokenBadge = st.has_github_token ? '已配置 <code>GITHUB_UPDATE_TOKEN</code>' : '未配置 <code>GITHUB_UPDATE_TOKEN</code>';
            $('#updaterCfConfigHint').innerHTML = `当前部署仓库：${repoBadge} &nbsp;|&nbsp; 授权令牌：${tokenBadge}<br>`
                + (st.cf_one_click_ready
                    ? '✅ 云端一键同步与自动部署已就绪。更新过程仅刷新代码与静态资源，<b>D1 数据库与 R2 文件完整保留</b>。'
                    : 'ℹ️ 如需直接在此点击按钮自动同步 Fork 并重部署，请在 Cloudflare Worker 环境变量中配置 <code>GITHUB_REPO</code> 与 <code>GITHUB_UPDATE_TOKEN</code>（并在你的 GitHub 仓库配置 <code>CLOUDFLARE_API_TOKEN</code>），详见 <code>docs/cloudflare-deploy.md</code>；未配置时也可直接去 GitHub 仓库点击 Sync fork。');
            $('#triggerCfUpdateBtn').disabled = !st.cf_one_click_ready;
            $('#refreshDeployStatusBtn').disabled = !st.cf_one_click_ready;
            renderCfDeployRuns();
        } else {
            const enabledText = st.web_updater_enabled ? '✅ 已开启 (ENABLE_WEB_UPDATER=true)' : '🔒 已锁定 (需在 .env / 环境变量设置 ENABLE_WEB_UPDATER=true)';
            const writeText = st.writable_ok ? '✅ 目录可写' : '⚠️ app/ 或 public/ 或 storage/ 不可写';
            const zipText = st.zip_extension_ok ? '✅ ZipArchive 可用' : '⚠️ 缺少 php-zip 扩展';
            const layoutText = st.flat_layout ? '扁平部署目录' : '标准分离目录';
            $('#updaterPhpConfigHint').innerHTML = `Web 写入开关：${enabledText} &nbsp;|&nbsp; 目录权限：${writeText} &nbsp;|&nbsp; 压缩支持：${zipText}（${layoutText}）<br>更新会自动跳过并保护 <code>.env</code>、<code>.htaccess</code>、<code>storage/</code>、<code>uploads/</code>，并先行创建代码快照以便回滚。`;
            const canWrite = Boolean(st.web_updater_enabled && st.writable_ok && st.zip_extension_ok);
            $('#applyPhpReleaseBtn').disabled = !canWrite;
            $('#uploadPhpZipBtn').disabled = !canWrite;
            const backups = Array.isArray(st.backups) ? st.backups : [];
            $('#phpUpdaterBackupsList').innerHTML = backups.length
                ? backups.map((b) => `
                    <div class="lh-item" data-upd-bk="${esc(b.id)}">
                        <div class="lh-item-body">
                            <div class="lh-item-title">${esc(b.id)}（原版本 v${esc(b.version || '')}）</div>
                            <div class="lh-item-meta"><span>${esc(b.created_at || '')}</span><span>${Number(b.file_count || 0)} 个文件</span><span>${esc(b.note || '')}</span></div>
                        </div>
                        <div class="lh-item-actions">
                            <button type="button" class="lh-btn lh-btn-sm upd-rollback-btn"${st.web_updater_enabled && st.writable_ok ? '' : ' disabled'}>回滚到此版本</button>
                        </div>
                    </div>
                `).join('')
                : '<div class="lh-empty">暂无更新前程序备份记录</div>';
        }
    }

    function renderUpdaterCheckResult() {
        const chk = updaterState.check;
        if (!chk) return;
        const banner = $('#updaterAdvisoryBanner');
        const pendingBox = $('#updaterPendingList');
        const safeLink = safeGithubUrl(chk.html_url);
        const safeCompare = safeGithubUrl(chk.compare_url);
        const linkHtml = safeLink ? `<a href="${esc(safeLink)}" target="_blank" rel="noopener noreferrer">在 GitHub 查看 ↗</a>` : '';
        const compareHtml = safeCompare ? `<a href="${esc(safeCompare)}" target="_blank" rel="noopener noreferrer">对比源码差异 ↗</a>` : '';

        if (chk.advisory) {
            const lvl = chk.update_level || 'normal';
            const styleMap = {
                security: 'background:rgba(220,38,38,.12);border:1px solid rgba(220,38,38,.38);color:#991b1b;',
                important: 'background:rgba(217,119,6,.12);border:1px solid rgba(217,119,6,.36);color:#92400e;',
                normal: 'background:rgba(37,99,235,.10);border:1px solid rgba(37,99,235,.28);color:#1e40af;',
            };
            banner.setAttribute('style', `${styleMap[lvl] || styleMap.normal}padding:10px 14px;border-radius:12px;margin-bottom:12px;font-size:13px;line-height:1.6;font-weight:600;`);
            banner.textContent = chk.advisory;
            banner.hidden = false;
        } else {
            banner.hidden = true;
            banner.textContent = '';
        }

        if (chk.source === 'main-branch') {
            $('#updaterCheckTitle').innerHTML = `当前跟踪上游 main 分支（最新提交：<code>${esc(chk.commit_short || '')}</code>）`;
            $('#updaterCheckMeta').innerHTML = `<span>本地版本：v${esc(chk.current_version || '')}</span><span>提交时间：${esc(chk.published_at || '')}</span>${linkHtml ? `<span>${linkHtml}</span>` : ''}`;
            $('#updaterCheckNotes').textContent = chk.release_notes || '上游尚未发布正式 Release Tag；如使用 Cloudflare 模式，可直接点击下方按钮同步 main 分支最新改进。';
            pendingBox.innerHTML = '';
            return;
        }
        const badge = chk.has_update
            ? `<span style="color:#15803d;font-weight:600;">发现新版本 ${esc(chk.tag_name || chk.latest_version || '')}</span>`
            : chk.partial ? '<span>发布记录不完整，尚未确认最新版本</span>'
            : `<span style="color:#4b5563;">当前已是最新正式版本（${esc(chk.tag_name || '')}）</span>`;
        $('#updaterCheckTitle').innerHTML = `${badge} — ${esc(chk.release_name || '')}`;
        $('#updaterCheckMeta').innerHTML = `<span>当前：v${esc(chk.current_version || '')}</span><span>发布时间：${esc(chk.published_at || '')}</span><span>完整性校验：${chk.has_checksum ? '✅ SHA256SUMS.txt' : '无'}</span>${compareHtml ? `<span>${compareHtml}</span>` : ''}${linkHtml ? `<span>${linkHtml}</span>` : ''}`;

        const pending = Array.isArray(chk.pending_releases) ? chk.pending_releases : [];
        if (chk.has_update && pending.length > 0) {
            $('#updaterCheckNotes').textContent = chk.partial
                ? `仅列出已读取的 ${pending.length} 个版本。其余版本的改动与风险请核对上游发布页。`
                : `从当前 v${chk.current_version || ''} 升级到 ${chk.tag_name || ''} 共包含以下 ${pending.length} 个版本的改动报告：`;
            const tagBadge = {
                security: '<span style="display:inline-block;padding:1px 7px;border-radius:999px;background:#fee2e2;color:#b91c1c;font-size:11px;font-weight:700;">安全修复</span>',
                important: '<span style="display:inline-block;padding:1px 7px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:11px;font-weight:700;">重要更新</span>',
                normal: '<span style="display:inline-block;padding:1px 7px;border-radius:999px;background:#e0e7ff;color:#3730a3;font-size:11px;font-weight:700;">常规更新</span>',
            };
            pendingBox.innerHTML = pending.map((rel) => {
                const relUrl = safeGithubUrl(rel.html_url);
                return `
                    <div style="padding:10px 12px;border-radius:12px;background:rgba(255,255,255,.35);border:1px solid rgba(15,23,42,.1);">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
                            <strong style="font-size:13.5px;">${esc(rel.name || rel.tag_name || '')} ${tagBadge[rel.level] || tagBadge.normal}</strong>
                            <span class="lh-muted" style="font-size:12px;">${esc(rel.published_at || '')}${relUrl ? ` · <a href="${esc(relUrl)}" target="_blank" rel="noopener noreferrer">详情 ↗</a>` : ''}</span>
                        </div>
                        <div style="white-space:pre-wrap;font-size:12.5px;line-height:1.6;">${esc(rel.notes || '无详细文字说明')}</div>
                    </div>
                `;
            }).join('');
        } else {
            $('#updaterCheckNotes').textContent = chk.release_notes || '无额外更新说明。';
            pendingBox.innerHTML = '';
        }
    }

    function renderCfDeployRuns() {
        const box = $('#cfDeployRunsList');
        if (!box) return;
        const st = updaterState.status;
        if (!st || !st.cf_one_click_ready) {
            box.innerHTML = '<div class="lh-empty">配置 GITHUB_REPO 与 GITHUB_UPDATE_TOKEN 后可在此实时查看 GitHub Actions 部署进度</div>';
            return;
        }
        const runs = Array.isArray(updaterState.deployRuns) ? updaterState.deployRuns : [];
        if (!runs.length) {
            box.innerHTML = '<div class="lh-empty">暂无最近工作流运行记录，可点击「刷新部署工作流进度」获取</div>';
            return;
        }
        box.innerHTML = runs.map((r) => {
            const safeLink = safeGithubUrl(r.html_url);
            const deployStepDone = r.deploy_step_conclusion === 'success';
            const deployStepSkipped = r.deploy_step_conclusion === 'skipped';
            const stateLabel = r.status === 'completed'
                ? (deployStepSkipped
                    ? '⚠️ 未实际部署（部署步骤已跳过）'
                    : (r.conclusion === 'success' && (!r.deploy_step_conclusion || deployStepDone)
                        ? '✅ 部署成功'
                        : `❌ 结束 (${esc(r.deploy_step_conclusion || r.conclusion || 'unknown')})`))
                : `⏳ 进行中 (${esc(r.status || 'queued')})`;
            return `
                <div class="lh-item">
                    <div class="lh-item-body">
                        <div class="lh-item-title">${stateLabel} — 提交 <code>${esc(r.head_sha || '')}</code>（${esc(r.event || '')}）</div>
                        <div class="lh-item-meta"><span>触发：${esc(r.created_at || '')}</span><span>更新：${esc(r.updated_at || '')}</span>${safeLink ? `<a href="${esc(safeLink)}" target="_blank" rel="noopener noreferrer">查看日志 ↗</a>` : ''}</div>
                    </div>
                </div>
            `;
        }).join('');
    }

    async function loadUpdaterStatus() {
        const res = await request('updater.php?action=status');
        updaterState.status = res.data || null;
        renderUpdaterStatus();
        if (updaterState.status && updaterState.status.cf_one_click_ready) {
            loadDeployRuns().catch(() => {});
        }
    }

    async function loadDeployRuns(runId = '') {
        const qs = runId ? `updater.php?action=deploy_status&run_id=${encodeURIComponent(String(runId))}` : 'updater.php?action=deploy_status';
        const res = await request(qs);
        if (res.data && Array.isArray(res.data.runs)) {
            updaterState.deployRuns = res.data.runs;
            if (res.data.tracked_run) {
                const idx = updaterState.deployRuns.findIndex((x) => String(x.id) === String(res.data.tracked_run.id));
                if (idx >= 0) updaterState.deployRuns[idx] = res.data.tracked_run;
            }
            renderCfDeployRuns();
        }
        return res.data || { runs: [], tracked_run: null };
    }

    function stopDeployPolling() {
        if (updaterState.pollTimer) {
            clearInterval(updaterState.pollTimer);
            updaterState.pollTimer = null;
        }
    }

    function startDeployPolling(workflowRunId = 0, prevRunId = 0, dispatchedAt = '') {
        stopDeployPolling();
        let attempts = 0;
        const lockedRunId = workflowRunId ? String(workflowRunId) : '';
        let targetRunId = lockedRunId;
        updaterState.pollTimer = setInterval(async () => {
            attempts++;
            try {
                const data = await loadDeployRuns(targetRunId);
                const runs = Array.isArray(data.runs) ? data.runs : [];
                if (!targetRunId) {
                    const matched = runs.find((r) => {
                        if (r.event !== 'workflow_dispatch') return false;
                        if (prevRunId && Number(r.id) > Number(prevRunId)) return true;
                        if (dispatchedAt && r.created_at) {
                            return Date.parse(r.created_at) >= (Date.parse(dispatchedAt) - 10000);
                        }
                        return false;
                    });
                    if (matched && matched.id) {
                        targetRunId = String(matched.id);
                    }
                }
                const tracked = targetRunId
                    ? ((data.tracked_run && String(data.tracked_run.id) === targetRunId)
                        ? data.tracked_run
                        : runs.find((r) => String(r.id) === targetRunId))
                    : null;
                if (tracked && tracked.status === 'completed') {
                    stopDeployPolling();
                    if (tracked.deploy_step_conclusion === 'skipped') {
                        toast('工作流已运行结束，但 Deploy Worker with Wrangler 步骤被跳过，请检查 Actions Secret 是否已配置 CLOUDFLARE_API_TOKEN。', true);
                    } else if (tracked.conclusion === 'success' && tracked.deploy_step_conclusion === 'success') {
                        toast('Cloudflare 云端自动部署已实际完成！刷新页面即可生效。');
                    } else {
                        toast(`部署工作流未成功完成（${tracked.deploy_step_conclusion || tracked.conclusion || 'unknown'}），请查看 GitHub Actions 日志。`, true);
                    }
                    return;
                }
            } catch {}
            if (attempts >= 36) {
                stopDeployPolling();
                toast('部署轮询已超时，请点击「刷新部署工作流进度」或前往 GitHub Actions 查看结果。', true);
            }
        }, 5000);
    }

    async function loadSecurity() {
        const [hRes, bRes, lRes, uRes] = await Promise.all([
            request('content-history.php?action=list'),
            request('api.php?action=list_backups'),
            request('api.php?action=get_operation_logs'),
            request('updater.php?action=status').catch(() => ({ data: null })),
        ]);
        state.history = hRes.data || [];
        state.backups = bRes.data || [];
        state.logs = lRes.data || [];
        if (uRes && uRes.data) {
            updaterState.status = uRes.data;
            renderUpdaterStatus();
            if (updaterState.status.cf_one_click_ready) {
                loadDeployRuns().catch(() => {});
            }
        }

        $('#historyList').innerHTML = state.history.length
            ? state.history.map((h) => `
                <div class="lh-item" data-ver-id="${esc(h.id)}">
                    <div class="lh-item-body">
                        <div class="lh-item-title">${esc(h.kind)} · ${esc(h.label)}</div>
                        <div class="lh-item-meta"><span>${esc(h.created_at)}</span><span>${(h.bytes / 1024).toFixed(1)} KB</span></div>
                    </div>
                    <div class="lh-item-actions">
                        <a class="lh-btn lh-btn-sm" href="content-history.php?action=download&id=${encodeURIComponent(h.id)}">下载</a>
                        <button type="button" class="lh-btn lh-btn-sm lh-btn-primary ver-restore">恢复此版本</button>
                    </div>
                </div>
            `).join('')
            : '<div class="lh-empty">暂无历史快照</div>';

        $('#backupsList').innerHTML = state.backups.length
            ? state.backups.map((b) => `
                <div class="lh-item" data-bk-file="${esc(b.filename)}">
                    <div class="lh-item-body">
                        <div class="lh-item-title">${esc(b.filename)}</div>
                        <div class="lh-item-meta"><span>${esc(b.created_at)}</span><span>${(b.size / 1024).toFixed(1)} KB</span></div>
                    </div>
                    <div class="lh-item-actions">
                        <a class="lh-btn lh-btn-sm" href="api.php?action=download_backup&file=${encodeURIComponent(b.filename)}">下载</a>
                        <button type="button" class="lh-btn lh-btn-sm lh-btn-primary bk-restore">从此备份恢复</button>
                        <button type="button" class="lh-btn lh-btn-sm lh-btn-danger bk-del">删除</button>
                    </div>
                </div>
            `).join('')
            : '<div class="lh-empty">暂无整站备份</div>';

        $('#logsList').innerHTML = state.logs.length
            ? state.logs.slice(0, 100).map((l) => `
                <div class="lh-item">
                    <div class="lh-item-body">
                        <div class="lh-item-title">
                            <span class="lh-badge ${l.result === 'failed' ? 'lh-badge-danger' : 'lh-badge-ok'}">${esc(l.action)}</span>
                            ${esc(l.detail)}
                        </div>
                        <div class="lh-item-meta"><span>${esc(l.time)}</span><span>操作者：${esc(l.user)}</span><span>IP：${esc(l.ip)}</span></div>
                    </div>
                </div>
            `).join('')
            : '<div class="lh-empty">暂无操作日志</div>';
    }

    function bindSecurityEvents() {
        $('#checkpointBtn').addEventListener('click', async () => {
            try {
                const res = await request('content-history.php?action=checkpoint', { method: 'POST', json: {} });
                toast(res.message);
                await loadSecurity();
            } catch (e) { toast(e.message, true); }
        });
        $('#historyList').addEventListener('click', async (e) => {
            if (!e.target.classList.contains('ver-restore')) return;
            const id = e.target.closest('[data-ver-id]').getAttribute('data-ver-id');
            if (!confirm('确认恢复此历史版本？当前内容将自动另存一份快照。')) return;
            try {
                const res = await request('content-history.php?action=restore', { method: 'POST', json: { id } });
                toast(res.message);
                await loadSecurity();
            } catch (err) { toast(err.message, true); }
        });

        $('#createBackupBtn').addEventListener('click', async () => {
            try {
                await request('api.php?action=export_backup', { method: 'POST', json: {} });
                toast('整站备份已生成');
                await loadSecurity();
            } catch (e) { toast(e.message, true); }
        });
        $('#uploadRestoreBtn').addEventListener('click', () => $('#restoreFileInput').click());
        $('#restoreFileInput').addEventListener('change', async () => {
            const f = $('#restoreFileInput').files[0];
            if (!f || !confirm('确认使用上传的 JSON 备份文件覆盖当前站点数据？')) return;
            const fd = new FormData();
            fd.append('backup', f);
            fd.append('csrf_token', csrfToken);
            try {
                const res = await request('api.php?action=restore_backup', { method: 'POST', body: fd });
                toast(res.message);
                await loadSecurity();
            } catch (e) { toast(e.message, true); }
            $('#restoreFileInput').value = '';
        });
        $('#backupsList').addEventListener('click', async (e) => {
            const row = e.target.closest('[data-bk-file]');
            if (!row) return;
            const file = row.getAttribute('data-bk-file');
            try {
                if (e.target.classList.contains('bk-restore')) {
                    if (!confirm('确认从该备份恢复数据？')) return;
                    const fd = new FormData();
                    fd.append('file', file);
                    fd.append('csrf_token', csrfToken);
                    const res = await request('api.php?action=restore_backup', { method: 'POST', body: fd });
                    toast(res.message);
                    await loadSecurity();
                } else if (e.target.classList.contains('bk-del')) {
                    if (!confirm('确定删除该备份文件？')) return;
                    await request('api.php?action=delete_backup', { method: 'POST', json: { file } });
                    toast('备份已删除');
                    await loadSecurity();
                }
            } catch (err) { toast(err.message, true); }
        });

        $('#clearLogsBtn').addEventListener('click', async () => {
            if (!confirm('确认清空全部操作审计日志？')) return;
            try {
                await request('api.php?action=clear_operation_logs', { method: 'POST', json: {} });
                toast('操作日志已清空');
                await loadSecurity();
            } catch (e) { toast(e.message, true); }
        });

        $('#changePassBtn').addEventListener('click', async () => {
            const oldPassword = $('#oldPassInput').value;
            const newPassword = $('#newPassInput').value;
            const confirmPass = $('#confirmPassInput').value;
            if (newPassword !== confirmPass) return toast('两次输入的新密码不一致', true);
            try {
                const res = await request('api.php?action=change_password', {
                    method: 'POST',
                    json: { old_password: oldPassword, new_password: newPassword },
                });
                $('#oldPassInput').value = '';
                $('#newPassInput').value = '';
                $('#confirmPassInput').value = '';
                toast(res.message);
            } catch (e) { toast(e.message, true); }
        });

        $('#refreshUpdaterBtn').addEventListener('click', () => {
            loadUpdaterStatus().then(() => toast('更新器状态已刷新')).catch((e) => toast(e.message, true));
        });
        $('#updaterQuickBackupBtn').addEventListener('click', async () => {
            const btn = $('#updaterQuickBackupBtn');
            btn.disabled = true;
            btn.textContent = '备份生成中...';
            try {
                const res = await request('api.php?action=export_backup', {
                    method: 'POST',
                    json: { note: '在线更新前内容备份' },
                });
                const fn = res.data?.filename || '';
                const safeFile = /^[a-zA-Z0-9_.-]+$/.test(fn) ? fn : '';
                $('#updaterQuickBackupHint').innerHTML = safeFile
                    ? `✅ 已生成内容 JSON 备份（不含媒体文件）<code>${esc(safeFile)}</code> —— <a href="api.php?action=download_backup&file=${encodeURIComponent(safeFile)}" target="_blank" rel="noopener noreferrer">点击立即下载到本地 ↗</a>`
                    : '✅ 已生成内容 JSON 备份（可在「内容 JSON 备份与恢复」中下载）。';
                toast('更新前内容 JSON 备份已生成');
                loadSecurity().catch(() => {});
            } catch (e) {
                toast(e.message, true);
            } finally {
                btn.disabled = false;
                btn.textContent = '一键生成内容 JSON 备份';
            }
        });
        $('#checkUpdateBtn').addEventListener('click', async () => {
            const btn = $('#checkUpdateBtn');
            btn.disabled = true;
            btn.textContent = '检查中...';
            $('#updaterAdvisoryBanner').hidden = true;
            $('#updaterCheckTitle').innerHTML = '正在连接上游检查最新版本与变更报告...';
            $('#updaterCheckMeta').innerHTML = '';
            $('#updaterCheckNotes').textContent = '';
            $('#updaterPendingList').innerHTML = '';
            try {
                const res = await request('updater.php?action=check');
                updaterState.check = res.data || null;
                renderUpdaterCheckResult();
                toast('已完成上游版本检查');
            } catch (e) {
                $('#updaterAdvisoryBanner').hidden = true;
                $('#updaterCheckTitle').innerHTML = `<span style="color:#b91c1c;font-weight:600;">检查失败：${esc(e.message || '请求异常')}</span>`;
                $('#updaterCheckMeta').innerHTML = '';
                $('#updaterCheckNotes').textContent = '若提示 GitHub API 请求达到限额，在 Worker 中配置 GITHUB_UPDATE_TOKEN 后即可解除匿名限流。';
                $('#updaterPendingList').innerHTML = '';
                toast(e.message, true);
            } finally {
                btn.disabled = false;
                btn.textContent = '检查最新版本';
            }
        });
        $('#triggerCfUpdateBtn').addEventListener('click', async () => {
            const currentPassword = $('#updaterPassInput').value;
            if (!currentPassword) return toast('请先输入当前管理员密码进行身份确认', true);
            if (!confirm('确认同步上游仓库并触发 Cloudflare 重新构建部署？')) return;
            const btn = $('#triggerCfUpdateBtn');
            btn.disabled = true;
            try {
                const res = await request('updater.php?action=trigger_cf_update', {
                    method: 'POST',
                    json: { current_password: currentPassword },
                });
                $('#updaterPassInput').value = '';
                toast(res.message);
                await loadDeployRuns(res.data?.workflow_run_id || '').catch(() => {});
                startDeployPolling(res.data?.workflow_run_id || 0, res.data?.prev_run_id || 0, res.data?.dispatched_at || '');
            } catch (e) {
                toast(e.message, true);
            } finally {
                btn.disabled = !(updaterState.status && updaterState.status.cf_one_click_ready);
            }
        });
        $('#refreshDeployStatusBtn').addEventListener('click', () => {
            loadDeployRuns().then(() => toast('部署工作流状态已更新')).catch((e) => toast(e.message, true));
        });
        $('#applyPhpReleaseBtn').addEventListener('click', async () => {
            const currentPassword = $('#updaterPassInput').value;
            if (!currentPassword) return toast('请先输入当前管理员密码进行身份确认', true);
            if (!confirm('确认从 GitHub Release 拉取最新更新包并覆盖程序文件？（.env/storage/uploads 将自动保留，并在更新前自动备份当前代码）')) return;
            const btn = $('#applyPhpReleaseBtn');
            btn.disabled = true;
            try {
                const res = await request('updater.php?action=apply_release', {
                    method: 'POST',
                    json: { current_password: currentPassword },
                });
                $('#updaterPassInput').value = '';
                toast(res.message);
                await loadUpdaterStatus();
            } catch (e) {
                toast(e.message, true);
            } finally {
                renderUpdaterStatus();
            }
        });
        $('#uploadPhpZipBtn').addEventListener('click', () => {
            if (!$('#updaterPassInput').value) {
                toast('请先填写当前管理员密码后再选择更新包', true);
                return;
            }
            $('#phpUpdateZipInput').click();
        });
        $('#phpUpdateZipInput').addEventListener('change', async () => {
            const f = $('#phpUpdateZipInput').files[0];
            if (!f) return;
            const currentPassword = $('#updaterPassInput').value;
            if (!currentPassword) {
                $('#phpUpdateZipInput').value = '';
                return toast('请先输入当前管理员密码', true);
            }
            if (!confirm(`确认使用上传的更新包 "${f.name}" 更新当前站点程序文件？`)) {
                $('#phpUpdateZipInput').value = '';
                return;
            }
            const fd = new FormData();
            fd.append('package', f);
            fd.append('current_password', currentPassword);
            fd.append('csrf_token', csrfToken);
            try {
                const res = await request('updater.php?action=apply_zip', { method: 'POST', body: fd });
                $('#updaterPassInput').value = '';
                toast(res.message);
                await loadUpdaterStatus();
            } catch (e) {
                toast(e.message, true);
            }
            $('#phpUpdateZipInput').value = '';
        });
        $('#phpUpdaterBackupsList').addEventListener('click', async (e) => {
            if (!e.target.classList.contains('upd-rollback-btn')) return;
            const row = e.target.closest('[data-upd-bk]');
            if (!row) return;
            const backupId = row.getAttribute('data-upd-bk');
            const currentPassword = $('#updaterPassInput').value;
            if (!currentPassword) return toast('请先输入当前管理员密码进行身份确认', true);
            if (!confirm(`确认回滚程序文件到备份 ${backupId}？`)) return;
            try {
                const res = await request('updater.php?action=rollback', {
                    method: 'POST',
                    json: { backup_id: backupId, current_password: currentPassword },
                });
                $('#updaterPassInput').value = '';
                toast(res.message);
                await loadUpdaterStatus();
            } catch (err) {
                toast(err.message, true);
            }
        });
    }

    document.addEventListener('DOMContentLoaded', () => {
        initChrome();
        bindSiteEvents();
        bindPostEvents();
        bindPhotoEvents();
        bindInteractionEvents();
        bindMediaEvents();
        bindSmtpEvents();
        bindSecurityEvents();
        loadOverview().catch((e) => toast(e.message, true));
    });
})();
