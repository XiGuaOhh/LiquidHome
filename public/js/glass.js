/* LiquidHome · Liquid Glass front end
 * Flowing WebGL background, glass navigation with a liquid selection bubble, a glass
 * player bar with a full-screen music space and library, stacked notifications,
 * a first-visit intro where cursors assemble the page, and the home page content.
 * Motion uses springs that start from the on-screen value, keep velocity
 * and can be interrupted. Data comes from the existing public endpoints. */
(function () {
    'use strict';
    if (window.GlassUI) return;

    var root = document.documentElement;
    var motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    var fineQuery = window.matchMedia('(hover: hover) and (pointer: fine)');
    var mobileQuery = window.matchMedia('(max-width: 720px)');
    function reduced() { return motionQuery.matches; }
    function $(sel, ctx) { return (ctx || document).querySelector(sel); }
    function $$(sel, ctx) { return Array.prototype.slice.call((ctx || document).querySelectorAll(sel)); }
    function store(key, value) {
        try {
            if (value === undefined) return localStorage.getItem(key);
            if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
        } catch (error) { return null; }
        return value;
    }
    function esc(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function safeUrl(value, images) {
        if (window.SiteLibrary && window.SiteLibrary.safeUrl) return window.SiteLibrary.safeUrl(value, images);
        try { var url = new URL(String(value || ''), location.href); return /^https?:$/.test(url.protocol) ? url.href : ''; } catch (e) { return ''; }
    }
    function getJson(url, options) {
        return fetch(url, Object.assign({ credentials: 'same-origin', cache: 'no-store' }, options || {}))
            .then(function (response) { return response.text(); })
            .then(function (text) { return JSON.parse(text.replace(/^﻿/, '')); });
    }
    function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
    function icon(paths, cls) { return '<svg class="' + (cls == null ? 'g-ico' : cls) + '" viewBox="0 0 24 24" aria-hidden="true">' + paths + '</svg>'; }
    function isHome() { return !!document.getElementById('gTitle'); }

    /* ------------------------------------------------------------ springs
     * Damping ratio (1 = no overshoot) and response (seconds), as Apple describes them. */
    function Spring(opts) {
        this.x = this.target = opts.from || 0;
        this.v = 0;
        this.eps = opts.eps || 0.01;
        this.onUpdate = opts.onUpdate;
        this.onRest = null;
        this.raf = 0;
        this.last = 0;
        this.config(opts.response || 0.4, opts.damping == null ? 1 : opts.damping);
        var self = this;
        this.tick = function (now) { self.step(now); };
    }
    Spring.prototype.config = function (response, damping) {
        this.k = Math.pow(2 * Math.PI / response, 2);
        this.c = 4 * Math.PI * damping / response;
        return this;
    };
    Spring.prototype.stop = function () { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; return this; };
    Spring.prototype.set = function (x) { this.stop(); this.x = this.target = x; this.v = 0; this.onUpdate(x); return this; };
    Spring.prototype.to = function (target, velocity, onRest) {
        this.target = target;
        if (velocity != null && isFinite(velocity)) this.v = velocity;
        this.onRest = onRest || null;
        if (reduced()) { var done = this.onRest; this.set(target); this.onRest = null; if (done) done(); return this; }
        if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame(this.tick); }
        return this;
    };
    Spring.prototype.step = function (now) {
        var dt = Math.min(0.064, Math.max(0, now - this.last) / 1000);
        this.last = now;
        var n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
        for (var i = 0; i < n; i++) {
            var a = -this.k * (this.x - this.target) - this.c * this.v;
            this.v += a * h;
            this.x += this.v * h;
        }
        if (Math.abs(this.v) < this.eps * 8 && Math.abs(this.x - this.target) < this.eps) {
            this.x = this.target; this.v = 0; this.raf = 0;
            this.onUpdate(this.x);
            var done = this.onRest; this.onRest = null;
            if (done) done();
            return;
        }
        this.onUpdate(this.x);
        this.raf = requestAnimationFrame(this.tick);
    };
    function Tracker() { this.points = []; }
    Tracker.prototype.add = function (x, y) {
        var t = performance.now();
        this.points.push({ x: x, y: y, t: t });
        while (this.points.length > 2 && t - this.points[0].t > 100) this.points.shift();
    };
    Tracker.prototype.velocity = function () {
        var p = this.points, now = performance.now();
        if (p.length < 2 || now - p[p.length - 1].t > 90) return { x: 0, y: 0 };
        var a = p[0], b = p[p.length - 1], dt = Math.max(0.012, (b.t - a.t) / 1000);
        return { x: clamp((b.x - a.x) / dt, -6000, 6000), y: clamp((b.y - a.y) / dt, -6000, 6000) };
    };
    // Where a flick would come to rest (scroll-like exponential deceleration).
    function project(velocity) { var d = 0.998; return (velocity / 1000) * d / (1 - d); }

    /* ------------------------------------------------------------ icons */
    var I = {
        note: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
        check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
        info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5v.5"/>',
        sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>',
        moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>',
        auto: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17Z" fill="currentColor"/>',
        speaker: '<path d="M11 5 6.5 9H3.5v6h3L11 19z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/>',
        library: '<path d="M4 6h11M4 12h11M4 18h7"/><path d="M19 15V5l2 1"/><circle cx="17" cy="16" r="2"/>',
        globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
        group: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>',
        arrow: '<path d="M7 17 17 7M9 7h8v8"/>',
        qq: '<path d="M8 17c-1.8.7-3 2-3.3 3.5 1.8.4 3.4.2 4.7-.6 1.7.75 3.5.75 5.2 0 1.3.8 2.9 1 4.7.6-.3-1.5-1.5-2.8-3.3-3.5.8-1.45 1.2-3.15 1.2-5.1C17.2 6.9 15.1 3 12 3S6.8 6.9 6.8 11.9c0 1.95.4 3.65 1.2 5.1Z"/>',
        mail: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m4 7.5 8 5.5 8-5.5"/>',
        wechat: '<path d="M14 15.5c-1.15.65-2.5 1-4 1-4.4 0-8-2.75-8-6.15S5.6 4.2 10 4.2s8 2.75 8 6.15c0 .55-.1 1.1-.3 1.6"/><path d="M15.5 10.5c3.6 0 6.5 2.25 6.5 5s-2.9 5-6.5 5c-.95 0-1.85-.15-2.65-.45L9.5 22l.8-2.5C9.5 18.65 9 17.65 9 16.5c0-3.3 2.9-6 6.5-6Z"/>',
        github: '<path d="M15 22v-3.9c.04-1-.35-1.75-1.05-2.25 3.45-.4 7.05-1.7 7.05-7.75A6 6 0 0 0 19.4 4c.15-.4.65-2-.15-4 0 0-1.3-.4-4.25 1.6A14.8 14.8 0 0 0 7 1.6C4.05-.4 2.75 0 2.75 0c-.8 2-.3 3.6-.15 4A6 6 0 0 0 1 8.1c0 6.05 3.6 7.35 7.05 7.75-.55.4-.9 1-1.05 1.75-.95.45-3.35 1.25-4.85-1.4 0 0-.9-1.65-2.6-1.75"/><path d="M9 22v-3.9"/>'
    };
    var PLAY = '<path d="M7.5 4.8v14.4a.8.8 0 0 0 1.2.7l11.6-7.2a.8.8 0 0 0 0-1.4L8.7 4.1a.8.8 0 0 0-1.2.7Z"/>';
    var PAUSE = '<rect x="6" y="4.5" width="4.2" height="15" rx="1.2"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.2"/>';
    var PREV = '<path d="M11.5 12 20 6.2v11.6zM3.5 12 12 6.2v11.6z"/>';
    var NEXT = '<path d="M12.5 12 4 6.2v11.6zM20.5 12 12 6.2v11.6z"/>';
    var WAVE = '<span class="g-wave is-paused" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>';
    var PLATFORM = {
        bilibili: ['#fb7299', '<path d="m9 3 3 3 3-3"/><rect x="3" y="6" width="18" height="14" rx="3"/><path d="M8 12v3M16 12v3"/>'],
        douyin: ['#1c1c1e', '<path d="M14 4v10.2a4.5 4.5 0 1 1-3.7-4.43"/><path d="M14 4c1.15 2.75 3.05 4.35 6 4.6"/>'],
        xianyu: ['#ffe14d', '<path d="M4 12c2.1-4.4 5.25-6.6 9.45-6.6 2.7 0 4.88 1.08 6.55 3.25-1.8 5.3-5.1 8.35-9.9 9.15L4 12Z"/><circle cx="15.8" cy="9.7" r="1"/><path d="M5 17c2.1.2 4-.35 5.7-1.65"/>'],
        github: ['#24292f', I.github],
        gitee: ['#c71d23', '<path d="M12 2a10 10 0 1 0 10 10v-1h-9v4h5a6 6 0 1 1-1.75-6.25"/>'],
        x: ['#14171a', '<path d="M4 4l16 16M20 4 4 20"/>'],
        weibo: ['#e6162d', '<path d="M18.5 11.5c2.3 1.15 2.65 3.4.8 5.35-2.55 2.7-8.15 3.55-12.25 1.85-3.5-1.45-4.45-4.35-2.1-6.55 1.15-1.1 2.8-1.75 4.45-2.1.75-.15 1.1-.45.8-1.25-.5-1.35.55-2.95 2.35-3.75 2.25-1 5.05-.65 5.65.85.35.9-.05 1.8-1.05 2.7"/><circle cx="10.5" cy="14.2" r="2.1"/>'],
        zhihu: ['#0084ff', '<path d="M3 4h8M7 4v4.5M3 9h8M7 9c0 4-1.4 7.15-4.2 9.45M7 12l4 5"/><path d="M14 5h7v12h-4l-3 3V5Z"/>'],
        xiaohongshu: ['#ff2442', '<path d="M5 4v6c0 4 2.3 7 7 9 4.7-2 7-5 7-9V4"/><path d="M8 8h8M8 12h8M10 4v12M14 4v12"/>'],
        youtube: ['#ff0033', '<path d="M21.6 7.2a2.9 2.9 0 0 0-2-2C17.8 4.7 12 4.7 12 4.7s-5.8 0-7.6.5a2.9 2.9 0 0 0-2 2A30 30 0 0 0 2 12a30 30 0 0 0 .4 4.8 2.9 2.9 0 0 0 2 2c1.8.5 7.6.5 7.6.5s5.8 0 7.6-.5a2.9 2.9 0 0 0 2-2A30 30 0 0 0 22 12a30 30 0 0 0-.4-4.8Z"/><path d="m10 15.5 5-3.5-5-3.5v7Z"/>'],
        twitch: ['#9146ff', '<path d="M4 3h17v12l-5 5h-4l-3 3v-3H4V3Z"/><path d="M12 8v4M16 8v4"/>'],
        discord: ['#5865f2', '<path d="M7.5 6.2A14 14 0 0 1 12 5.5a14 14 0 0 1 4.5.7c2 3 2.65 5.95 2.35 8.85-1.4 1.1-2.8 1.75-4.2 2.1l-1-1.35c.7-.25 1.35-.6 1.95-1.05-2.4 1.1-4.8 1.1-7.2 0 .6.45 1.25.8 1.95 1.05l-1 1.35c-1.4-.35-2.8-1-4.2-2.1-.3-2.9.35-5.85 2.35-8.85Z"/><circle cx="9.5" cy="11.5" r="1"/><circle cx="14.5" cy="11.5" r="1"/>'],
        qq: ['#12b7f5', I.qq],
        wechat: ['#07c160', I.wechat],
        telegram: ['#229ed9', '<path d="m21 4-3.2 16-5.15-3.7-2.7 2.6.4-4.65L18 7.3l-9.4 5.9L4 11.7 21 4Z"/>'],
        steam: ['#1b2838', '<circle cx="15.5" cy="8.5" r="4"/><circle cx="15.5" cy="8.5" r="1.7"/><circle cx="7" cy="17" r="3"/><path d="m9.7 15.8 3.2-3.7M2.5 13.5l2.1.9"/>'],
        vrchat: ['#1778ff', '<rect x="3" y="6" width="18" height="12" rx="3"/><path d="m7.5 10 2.5 4.5 2.5-4.5M14.5 10h2.2a1.3 1.3 0 0 1 0 2.6h-2.2V10Zm0 2.6 2.5 2"/>'],
        instagram: ['#e1306c', '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r=".9"/>'],
        netease: ['#e60026', '<circle cx="12" cy="12" r="9"/><path d="M13 7.5v6.2a2.3 2.3 0 1 1-1.6-2.2V8.8l3.6-1"/>'],
        spotify: ['#1db954', '<circle cx="12" cy="12" r="9"/><path d="M7.5 9.8c3.2-.9 6.5-.6 9.3.8M8.2 13c2.6-.7 5.3-.5 7.6.7M8.9 16c2-.5 4-.3 5.8.6"/>'],
        qqmusic: ['#12b76a', '<circle cx="12" cy="12" r="9"/><path d="M13.5 7v7a2.5 2.5 0 1 1-2-2.45V8.3l4.5-.9"/>'],
        pixiv: ['#0096fa', '<path d="M8 5v14M8 6.5h4.8a4.2 4.2 0 0 1 0 8.4H8"/>'],
        afdian: ['#946ce6', '<path d="M12 20.5s-7-4.5-7-9.8A4.2 4.2 0 0 1 12 7.8a4.2 4.2 0 0 1 7 2.9c0 5.3-7 9.8-7 9.8Z"/>'],
        linkedin: ['#0a66c2', '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M7.5 10.5V17M7.5 7.5v.1M11.5 17v-6.5m0 2a2.5 2.5 0 0 1 5 0V17"/>'],
        email: ['#4c6cf5', I.mail],
        blog: ['#6366f1', '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5Z"/><path d="M8 7h8M8 11h8M8 15h5"/>'],
        rss: ['#f26522', '<circle cx="6" cy="18" r="1.5"/><path d="M4.5 11.5a8 8 0 0 1 8 8M4.5 6.5a13 13 0 0 1 13 13"/>'],
        link: ['', '<path d="M10 14a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"/><path d="M14 10a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"/>']
    };
    function inferPlatform(url) {
        var value = String(url || '').toLowerCase();
        var rules = [
            [/bilibili\.com|b23\.tv/, 'bilibili'],
            [/douyin\.com|iesdouyin\.com/, 'douyin'],
            [/goofish\.com|2\.taobao\.com|m\.tb\.cn/, 'xianyu'],
            [/github\.com/, 'github'],
            [/gitee\.com/, 'gitee'],
            [/(?:^|\/\/)(?:www\.)?(?:twitter\.com|x\.com)\//, 'x'],
            [/weibo\.com/, 'weibo'],
            [/zhihu\.com/, 'zhihu'],
            [/xiaohongshu\.com|xhslink\.com/, 'xiaohongshu'],
            [/youtube\.com|youtu\.be/, 'youtube'],
            [/twitch\.tv/, 'twitch'],
            [/discord\.com|discord\.gg/, 'discord'],
            [/qm\.qq\.com/, 'qq'],
            [/t\.me|telegram\.me/, 'telegram'],
            [/steampowered\.com|steamcommunity\.com/, 'steam'],
            [/vrchat\.com/, 'vrchat'],
            [/instagram\.com/, 'instagram'],
            [/music\.163\.com/, 'netease'],
            [/open\.spotify\.com|spotify\.com/, 'spotify'],
            [/y\.qq\.com/, 'qqmusic'],
            [/pixiv\.net/, 'pixiv'],
            [/afdian\.(?:com|net)/, 'afdian'],
            [/linkedin\.com/, 'linkedin'],
            [/^mailto:/, 'email'],
            [/\/(?:feed|rss)(?:\.xml)?$/, 'rss']
        ];
        for (var i = 0; i < rules.length; i++) if (rules[i][0].test(value)) return rules[i][1];
        return 'link';
    }

    /* ------------------------------------------------------------ appearance & theme presets */
    var THEME_META = [
        { id: 'liquid-glass',  name: '液态玻璃', desc: '经典粉紫流光',   dot: 'linear-gradient(135deg,#aa9ef2,#d92b55)' },
        { id: 'sakura-milk',   name: '樱雪奶霜', desc: '柔樱蜜桃粉彩',   dot: 'linear-gradient(135deg,#ffd2e4,#e64980)' },
        { id: 'ocean-breeze',  name: '晴空海盐', desc: '冰川晴空蔚蓝',   dot: 'linear-gradient(135deg,#a6e1fa,#0284c7)' },
        { id: 'minimal-paper', name: '极简白纸', desc: '克制杂志纸面',   dot: 'linear-gradient(135deg,#f6f6f3,#4f46e5)' },
        { id: 'matcha-forest', name: '森系抹茶', desc: '鼠尾草治愈绿',   dot: 'linear-gradient(135deg,#c6e6cb,#2f855a)' },
        { id: 'cyber-aurora',  name: '极光赛博', desc: '电光极光霓虹',   dot: 'linear-gradient(135deg,#22d3ee,#6366f1)' }
    ];
    var THEME_IDS = THEME_META.map(function (m) { return m.id; });
    function safeThemeId(val) {
        var v = String(val || '').trim().toLowerCase();
        return THEME_IDS.indexOf(v) !== -1 ? v : 'liquid-glass';
    }
    // Light unless the visitor picked dark; the system setting is not followed.
    function scheme() { return store('gScheme') === 'dark' ? 'dark' : 'light'; }
    function isDark() { return scheme() === 'dark'; }
    function activeTheme() {
        var s = settings || {};
        if (s.allow_visitor_theme) {
            var picked = store('gThemePreset');
            if (picked && THEME_IDS.indexOf(picked) !== -1) return picked;
        }
        if (s.theme_preset) return safeThemeId(s.theme_preset);
        var attr = root.getAttribute('data-g-theme');
        if (attr && THEME_IDS.indexOf(attr) !== -1) return attr;
        return safeThemeId(store('gSiteTheme'));
    }
    function syncThemeColor() {
        var meta = $('meta[name="theme-color"]');
        if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.appendChild(meta); }
        var th = activeTheme();
        var lightMap = { 'sakura-milk': '#ffeef5', 'ocean-breeze': '#d7effc', 'minimal-paper': '#f6f6f3', 'matcha-forest': '#e5f0e2', 'cyber-aurora': '#dcf5fb' };
        var darkMap = { 'sakura-milk': '#1d0c18', 'ocean-breeze': '#071422', 'minimal-paper': '#0d0e14', 'matcha-forest': '#0b1912', 'cyber-aurora': '#060919' };
        meta.content = isDark() ? (darkMap[th] || '#0d0c22') : (lightMap[th] || '#ddd8f4');
    }
    function setScheme(value) {
        value = value === 'dark' ? 'dark' : 'light';
        function apply() {
            store('gScheme', value === 'dark' ? 'dark' : null);
            root.setAttribute('data-g-scheme', value);
            syncThemeColor();
            document.dispatchEvent(new CustomEvent('gappearance'));
        }
        // Cross-fade light and dark instead of jumping
        if (document.startViewTransition && !reduced()) {
            root.classList.add('g-vt-theme');
            try {
                var vt = document.startViewTransition(apply);
                vt.ready.catch(function () {});
                vt.finished.catch(function () {}).then(function () { root.classList.remove('g-vt-theme'); });
                return;
            }
            catch (e) { root.classList.remove('g-vt-theme'); }
        }
        root.classList.add('g-theming');
        apply();
        setTimeout(function () { root.classList.remove('g-theming'); }, 600);
    }

    /* ------------------------------------------------------------ flowing background (WebGL)
     * Rendered at a quarter of the screen size and scaled up: the gradient is soft,
     * so this looks the same and costs almost nothing. 30 fps, paused when hidden. */
    var THEME_PALETTES = {
        'liquid-glass': {
            light: [[0.663, 0.612, 0.949], [0.706, 0.863, 0.957], [0.937, 0.922, 0.969], [0.957, 0.910, 0.945], [0.655, 0.694, 0.871], [1, 1, 1]],
            dark: [[0.27, 0.18, 0.68], [0.08, 0.32, 0.70], [0.03, 0.035, 0.10], [0.40, 0.14, 0.50], [0.025, 0.07, 0.18], [0.20, 0.28, 0.70]]
        },
        'sakura-milk': {
            light: [[0.996, 0.824, 0.894], [0.996, 0.914, 0.839], [1.0, 0.969, 0.980], [0.969, 0.835, 0.918], [0.988, 0.910, 0.949], [1, 1, 1]],
            dark: [[0.48, 0.14, 0.32], [0.41, 0.16, 0.40], [0.09, 0.04, 0.08], [0.55, 0.19, 0.36], [0.11, 0.05, 0.10], [0.45, 0.20, 0.38]]
        },
        'ocean-breeze': {
            light: [[0.651, 0.882, 0.980], [0.722, 0.949, 0.902], [0.937, 0.973, 0.992], [0.816, 0.918, 0.988], [0.745, 0.847, 0.965], [1, 1, 1]],
            dark: [[0.05, 0.29, 0.47], [0.05, 0.35, 0.41], [0.02, 0.06, 0.11], [0.08, 0.24, 0.44], [0.03, 0.08, 0.15], [0.12, 0.44, 0.66]]
        },
        'minimal-paper': {
            light: [[0.955, 0.955, 0.945], [0.935, 0.940, 0.955], [0.972, 0.972, 0.962], [0.948, 0.945, 0.938], [0.942, 0.942, 0.932], [1, 1, 1]],
            dark: [[0.08, 0.09, 0.13], [0.09, 0.11, 0.16], [0.05, 0.055, 0.08], [0.07, 0.08, 0.11], [0.055, 0.06, 0.09], [0.14, 0.16, 0.25]]
        },
        'matcha-forest': {
            light: [[0.776, 0.902, 0.796], [0.925, 0.890, 0.769], [0.957, 0.961, 0.933], [0.847, 0.929, 0.835], [0.878, 0.922, 0.863], [1, 1, 1]],
            dark: [[0.11, 0.30, 0.20], [0.23, 0.27, 0.13], [0.03, 0.07, 0.05], [0.14, 0.32, 0.22], [0.04, 0.09, 0.07], [0.20, 0.42, 0.28]]
        },
        'cyber-aurora': {
            light: [[0.533, 0.910, 0.961], [0.788, 0.655, 1.0], [0.933, 0.949, 1.0], [0.600, 0.776, 0.973], [0.863, 0.902, 0.984], [1, 1, 1]],
            dark: [[0.06, 0.30, 0.42], [0.29, 0.12, 0.48], [0.02, 0.03, 0.09], [0.05, 0.24, 0.35], [0.03, 0.05, 0.13], [0.13, 0.56, 0.68]]
        }
    };
    function currentPalette() {
        var pack = THEME_PALETTES[activeTheme()] || THEME_PALETTES['liquid-glass'];
        return isDark() ? pack.dark : pack.light;
    }
    var FRAG = [
        'precision mediump float;',
        'uniform vec2 r; uniform float t; uniform vec3 a; uniform vec3 b; uniform vec3 c; uniform vec3 d; uniform vec3 e; uniform vec3 h;',
        'float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }',
        'void main(){',
        '  vec2 uv = gl_FragCoord.xy / r; float asp = r.x / r.y; vec2 p = vec2(uv.x * asp, uv.y); float s = t * 0.07;',
        '  float w = sin(p.x * 1.7 + s * 2.1) * 0.10 + sin(p.x * 3.3 - s * 1.4 + uv.y * 2.0) * 0.045;',
        '  float y = uv.y + w;',
        '  vec3 col = mix(e, c, smoothstep(0.0, 0.52, y));',
        '  col = mix(col, a, smoothstep(0.5, 1.05, y + 0.12 * sin(p.x * 1.3 - s * 1.2)));',
        '  float bb = 1.0 - smoothstep(0.0, 0.8, distance(p, vec2(asp * (0.82 + 0.06 * sin(s * 1.1)), 0.86 + 0.06 * cos(s * 0.9))));',
        '  col = mix(col, b, bb * 0.85);',
        '  float dd = 1.0 - smoothstep(0.0, 0.6, distance(p, vec2(asp * (0.28 + 0.1 * cos(s * 0.8)), 0.42 + 0.08 * sin(s * 1.3))));',
        '  col = mix(col, d, dd * 0.45);',
        '  float band = exp(-pow((y - 0.40 - 0.05 * sin(p.x * 2.0 + s * 1.7)) * 8.0, 2.0));',
        '  col = mix(col, h, band * 0.2);',
        '  float band2 = exp(-pow((y - 0.16 - 0.04 * sin(p.x * 2.6 - s * 1.2)) * 6.0, 2.0));',
        '  col = mix(col, b, band2 * 0.32);',
        '  col += (hash(gl_FragCoord.xy + fract(t)) - 0.5) / 255.0;',
        '  gl_FragColor = vec4(col, 1.0);',
        '}'
    ].join('\n');
    function background() {
        if (document.getElementById('gBg')) return;
        var wrap = document.createElement('div');
        wrap.className = 'g-bg'; wrap.id = 'gBg'; wrap.setAttribute('aria-hidden', 'true');
        var canvas = document.createElement('canvas');
        wrap.appendChild(canvas);
        document.body.insertBefore(wrap, document.body.firstChild);
        var gl = null;
        try { gl = canvas.getContext('webgl', { antialias: false, depth: false, stencil: false, alpha: false, powerPreference: 'low-power' }); } catch (e) {}
        if (!gl) return;
        function shader(type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; }
        var vs = shader(gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}');
        var fs = shader(gl.FRAGMENT_SHADER, FRAG);
        if (!vs || !fs) return;
        var prog = gl.createProgram();
        gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
        gl.useProgram(prog);
        var buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
        var loc = gl.getAttribLocation(prog, 'p');
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
        var U = {}; ['r', 't', 'a', 'b', 'c', 'd', 'e', 'h'].forEach(function (n) { U[n] = gl.getUniformLocation(prog, n); });
        var colors = currentPalette().map(function (c) { return c.slice(); });
        var from = null, to = null, mixStart = 0;
        var raf = 0, last = 0, start = performance.now(), live = false, lost = false;
        // Sized from the layer itself, which is as tall as the screen with the browser bars hidden,
        // so a phone's address bar sliding in and out no longer resizes (and clears) the canvas.
        function resize() {
            var w = Math.max(2, Math.round((wrap.clientWidth || window.innerWidth) / 4)), hgt = Math.max(2, Math.round((wrap.clientHeight || window.innerHeight) / 4));
            if (canvas.width === w && canvas.height === hgt) return false;
            canvas.width = w; canvas.height = hgt; gl.viewport(0, 0, w, hgt);
            return true;
        }
        function draw(now) {
            if (to) {
                var k = clamp((now - mixStart) / 900, 0, 1), e = 1 - Math.pow(1 - k, 3);
                colors = from.map(function (c, i) { return c.map(function (v, j) { return v + (to[i][j] - v) * e; }); });
                if (k >= 1) to = null;
            }
            gl.uniform2f(U.r, canvas.width, canvas.height);
            gl.uniform1f(U.t, reduced() ? 18 : (now - start) / 1000);
            ['a', 'b', 'c', 'd', 'e', 'h'].forEach(function (n, i) { gl.uniform3fv(U[n], colors[i]); });
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            if (!live) { live = true; wrap.classList.add('is-live'); }
        }
        // Phones redraw less often (the flow is slow, so 10 fps still looks smooth), and nothing
        // redraws while the page is scrolling, so the glass layers above never have to re-blur a
        // moving background mid-scroll.
        var interval = fineQuery.matches ? 32 : 100, lastScroll = 0;
        window.addEventListener('scroll', function () { lastScroll = performance.now(); }, { passive: true });
        function frame(now) {
            raf = 0;
            if (lost || document.hidden || root.classList.contains('g-bg-image')) return;
            if (now - last >= interval && now - lastScroll > 220) { last = now; draw(now); }
            if (!reduced() || to) raf = requestAnimationFrame(frame);
        }
        // Resizing a canvas wipes it to black. Paint the new size straight away, in the same task,
        // so the wiped canvas never reaches the screen (it used to flash black while resizing).
        function kick() {
            if (resize() && live && !lost && !document.hidden && !root.classList.contains('g-bg-image')) draw(performance.now());
            if (!raf && !lost) raf = requestAnimationFrame(frame);
        }
        window.addEventListener('resize', kick);
        document.addEventListener('visibilitychange', function () { if (!document.hidden) kick(); });
        document.addEventListener('gappearance', function () {
            from = colors.map(function (c) { return c.slice(); });
            to = currentPalette();
            mixStart = performance.now();
            kick();
        });
        canvas.addEventListener('webglcontextlost', function (e) { e.preventDefault(); lost = true; wrap.classList.remove('is-live'); });
        motionQuery.addEventListener('change', kick);
        document.addEventListener('gbgmode', kick);
        kick();
    }

    /* ------------------------------------------------------------ liquid glass (refraction)
     * Same technique as Inspira UI's LiquidGlass (after jh3y): an SVG displacement map
     * bends whatever sits behind the element near its edges. All colours bend together: the
     * original bent red, green and blue by different amounts, and any sharp dark shape passing
     * underneath (the big title, body text) came out with rainbow fringes.
     * Bars that content scrolls under are also frosted (`frost`, a blur applied before the bend,
     * and `soften`, which flattens the contrast of what is behind), so their own labels stay
     * readable whatever passes below.
     * backdrop-filter: url() only works in Chromium; other browsers keep frosted glass. */
    var UA = navigator.userAgent || '';
    // Mouse-driven screens only: on phones and tablets the displacement filter is re-run for every
    // frame of scrolling, which is what made them stutter. They keep plain frosted glass.
    var liquidOK = /Chrome\/|Chromium\//.test(UA) && !/Firefox\//.test(UA) && fineQuery.matches && !window.matchMedia('(prefers-reduced-transparency: reduce)').matches;
    var liquidSvg = null, liquidCount = 0;
    function liquidMap(w, h, r, o) {
        var b = Math.min(w, h) * (o.border * 0.5);
        var svg = '<svg viewBox="0 0 ' + w + ' ' + h + '" xmlns="http://www.w3.org/2000/svg"><defs>' +
            '<linearGradient id="r" x1="100%" y1="0%" x2="0%" y2="0%"><stop offset="0%" stop-color="#0000"/><stop offset="100%" stop-color="red"/></linearGradient>' +
            '<linearGradient id="b" x1="0%" y1="0%" x2="0%" y2="100%"><stop offset="0%" stop-color="#0000"/><stop offset="100%" stop-color="blue"/></linearGradient></defs>' +
            '<rect x="0" y="0" width="' + w + '" height="' + h + '" fill="black"/>' +
            '<rect x="0" y="0" width="' + w + '" height="' + h + '" rx="' + r + '" fill="url(#r)"/>' +
            '<rect x="0" y="0" width="' + w + '" height="' + h + '" rx="' + r + '" fill="url(#b)" style="mix-blend-mode:difference"/>' +
            '<rect x="' + b + '" y="' + b + '" width="' + (w - b * 2) + '" height="' + (h - b * 2) + '" rx="' + r + '" fill="hsl(0 0% ' + o.lightness + '% / ' + o.alpha + ')" style="filter:blur(' + o.blur + 'px)"/></svg>';
        return 'data:image/svg+xml,' + encodeURIComponent(svg);
    }
    function liquid(el, opts) {
        if (!liquidOK || !el) return null;
        if (el.__liquid) return el.__liquid;
        opts = Object.assign({ border: 0.07, lightness: 50, alpha: 0.93, blur: 11, scale: 180, frost: 0, soften: 0, radius: null, extra: 'saturate(1.6) brightness(1.04)' }, opts || {});
        var NS = 'http://www.w3.org/2000/svg';
        if (!liquidSvg) {
            liquidSvg = document.createElementNS(NS, 'svg');
            liquidSvg.setAttribute('aria-hidden', 'true');
            liquidSvg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
            document.body.appendChild(liquidSvg);
        }
        var id = 'gLiquid' + (++liquidCount);
        var filter = document.createElementNS(NS, 'filter');
        filter.setAttribute('id', id);
        filter.setAttribute('color-interpolation-filters', 'sRGB');
        filter.innerHTML = '<feImage x="0" y="0" width="100%" height="100%" result="map"/>' +
            '<feDisplacementMap in="SourceGraphic" in2="map" xChannelSelector="R" yChannelSelector="B"/>';
        liquidSvg.appendChild(filter);
        var fe = filter.querySelector('feImage'), bend = filter.querySelector('feDisplacementMap');
        var state = { w: 0, h: 0, timer: 0 };
        function update() {
            var w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
            if (!w || !h || (w === state.w && h === state.h)) return;
            state.w = w; state.h = h;
            var r = opts.radius != null ? opts.radius : parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
            r = Math.min(r, w / 2, h / 2);
            var uri = liquidMap(w, h, r, opts);
            fe.setAttribute('href', uri);
            fe.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', uri);
            // Small pieces get a gentler bend so their edges stay readable.
            bend.setAttribute('scale', String(-Math.min(opts.scale, Math.max(50, Math.min(w, h) * 1.8))));
        }
        update();
        var value = (opts.frost ? 'blur(' + opts.frost + 'px) ' : '') + (opts.soften ? 'contrast(' + opts.soften + ') ' : '') +
            'url(#' + id + ')' + (opts.extra ? ' ' + opts.extra : '');
        el.style.setProperty('backdrop-filter', value);
        el.style.setProperty('-webkit-backdrop-filter', value);
        el.classList.add('is-liquid');
        var ro = 'ResizeObserver' in window ? new ResizeObserver(function () { clearTimeout(state.timer); state.timer = setTimeout(update, 140); }) : null;
        if (ro) ro.observe(el);
        el.__liquid = {
            update: update,
            destroy: function () {
                if (ro) ro.disconnect();
                clearTimeout(state.timer);
                filter.remove();
                el.style.removeProperty('backdrop-filter');
                el.style.removeProperty('-webkit-backdrop-filter');
                el.classList.remove('is-liquid');
                delete el.__liquid;
            }
        };
        return el.__liquid;
    }
    if (liquidOK) root.classList.add('g-liquid');

    /* ------------------------------------------------------------ notifications */
    var toastBox = null;
    function flipChildren(box, change) {
        var items = Array.prototype.slice.call(box.children);
        var first = items.map(function (el) { return el.getBoundingClientRect().top; });
        change();
        if (reduced()) return;
        items.forEach(function (el, i) {
            if (!el.isConnected) return;
            var dy = first[i] - el.getBoundingClientRect().top;
            if (Math.abs(dy) > 0.5) el.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], { duration: 520, easing: 'cubic-bezier(.22,1,.36,1)' });
        });
    }
    function toast(title, ok) {
        if (!toastBox) {
            toastBox = document.createElement('div');
            toastBox.className = 'g-toasts';
            toastBox.setAttribute('aria-live', 'polite');
            document.body.appendChild(toastBox);
        }
        var item = document.createElement('div');
        item.className = 'g-toast';
        item.innerHTML = '<span class="g-toast-icon' + (ok ? ' is-ok' : '') + '">' + icon(ok ? I.check : I.info, '') + '</span><div><small>' + esc(SITE_NAME) + '</small><b>' + esc(title) + '</b></div><time>现在</time>';
        flipChildren(toastBox, function () { toastBox.insertBefore(item, toastBox.firstChild); });
        while (toastBox.children.length > 3) dismiss(toastBox.lastElementChild, true);
        setTimeout(function () { dismiss(item); }, 2600);
    }
    function dismiss(item, now) {
        if (!item) return;
        if (now) { item.remove(); return; }
        if (item.dataset.out || !item.isConnected) return;
        item.dataset.out = '1';
        item.classList.add('is-out');
        setTimeout(function () { if (item.isConnected) flipChildren(toastBox, function () { item.remove(); }); }, 430);
    }

    /* ------------------------------------------------------------ shared music state */
    var music = { subs: [], last: null, raf: 0 };
    function mEl(id) { return document.getElementById(id); }
    function musicInfo() {
        var audio = mEl('musicAudio'), cover = mEl('musicCover'), player = mEl('musicPlayer');
        var title = ((mEl('musicTitle') || {}).textContent || '').trim();
        var artist = ((mEl('musicArtist') || {}).textContent || '').trim();
        var coverOk = cover && cover.getAttribute('src') && cover.complete && cover.naturalWidth > 0;
        return {
            available: !!(player && player.style.display !== 'none'),
            started: !!title && title !== '点击播放',
            title: title && title !== '点击播放' ? title : '听首歌吧', artist: artist && artist !== '随机音乐' ? artist : '',
            cover: coverOk ? cover.currentSrc || cover.src : '',
            playing: !!(audio && !audio.paused && !audio.ended),
            time: audio ? audio.currentTime || 0 : 0,
            duration: audio && isFinite(audio.duration) ? audio.duration : 0
        };
    }
    function onMusic(fn) { music.subs.push(fn); fn(music.last || musicInfo()); }
    function musicNotify() {
        if (music.raf) return;
        music.raf = requestAnimationFrame(function () {
            music.raf = 0;
            music.last = musicInfo();
            music.subs.forEach(function (fn) { fn(music.last); });
            waves(music.last);
        });
    }
    function bindMusic() {
        var audio = mEl('musicAudio');
        var shell = mEl('musicPlayer');
        if (!audio || !shell || shell.dataset.gBound) return;
        shell.dataset.gBound = '1';
        ['play', 'pause', 'ended', 'loadedmetadata', 'durationchange', 'emptied', 'timeupdate', 'seeked'].forEach(function (name) { shell.addEventListener(name, musicNotify, true); });
        ['musicTitle', 'musicArtist'].forEach(function (id) { var node = mEl(id); if (node) new MutationObserver(musicNotify).observe(node, { childList: true, characterData: true, subtree: true }); });
        var cover = mEl('musicCover');
        if (cover) { cover.addEventListener('load', musicNotify); cover.addEventListener('error', musicNotify); }
        var player = mEl('musicPlayer');
        if (player) new MutationObserver(musicNotify).observe(player, { attributes: true, attributeFilter: ['style'] });
        ['sitemusicready', 'sitemusicchange', 'sitemusicplaylistchange'].forEach(function (name) { document.addEventListener(name, musicNotify); });
    }
    function fmt(seconds) { seconds = Math.max(0, Math.floor(seconds || 0)); return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'); }
    function musicCommand(name) {
        if (name === 'library') { openLibrary(); return; }
        if (!window.SiteMusicPlayer) { toast('播放器还在加载，请稍等'); return; }
        var button = mEl({ toggle: 'musicPlay', prev: 'musicPrev', next: 'musicNext' }[name]);
        if (button) button.click();
    }
    function openLibrary() { openSpace('recent'); }
    // Own listeners with stopPropagation, so music-tools' "outside click" never sees these clicks.
    function bindMusicButtons(scope) {
        $$('[data-music]', scope).forEach(function (button) {
            if (button.dataset.gBound) return;
            button.dataset.gBound = '1';
            button.addEventListener('click', function (event) { event.stopPropagation(); musicCommand(button.dataset.music); });
        });
    }
    function bindSeek(input) {
        if (!input || input.dataset.gBound) return;
        input.dataset.gBound = '1';
        input.addEventListener('input', function () {
            input.dataset.dragging = '1';
            input.style.setProperty('--v', (input.value / 10) + '%');
            var info = music.last || musicInfo();
            var row = input.closest('.g-scrub');
            if (row && info.duration) row.firstElementChild.textContent = fmt(input.value / 1000 * info.duration);
        });
        input.addEventListener('change', function () {
            var info = music.last || musicInfo();
            if (window.SiteMusicPlayer && info.duration) window.SiteMusicPlayer.seek(input.value / 1000 * info.duration);
            delete input.dataset.dragging;
        });
    }
    function setCover(node, src) {
        var key = src || 'none';
        if (!node || node.dataset.key === key) return;
        node.dataset.key = key;
        node.innerHTML = src ? '<img alt="" src="' + esc(src) + '">' : icon(I.note, '');
    }
    function setPlayIcons(scope, playing) {
        $$('[data-play-icon]', scope).forEach(function (svg) {
            var want = playing ? 'pause' : 'play';
            if (svg.dataset.state === want) return;
            svg.dataset.state = want;
            svg.innerHTML = playing ? PAUSE : PLAY;
            svg.parentElement.setAttribute('aria-label', playing ? '暂停' : '播放');
        });
    }
    var waveRaf = 0, waveLast = 0;
    function waves(info) {
        var nodes = $$('.g-wave');
        if (!info.playing) { nodes.forEach(function (w) { w.classList.add('is-paused'); w.classList.remove('is-idle'); }); return; }
        var live = !!(window.__audioAnalyserState && window.__audioAnalyserState.analyser) && !reduced();
        nodes.forEach(function (w) { w.classList.remove('is-paused'); w.classList.toggle('is-idle', !live); });
        if (live && !waveRaf) waveRaf = requestAnimationFrame(waveFrame);
    }
    function waveFrame(now) {
        waveRaf = 0;
        var info = music.last, state = window.__audioAnalyserState;
        if (!info || !info.playing || document.hidden || !state || !state.analyser || reduced()) { if (info) waves(info); return; }
        if (now - waveLast > 33) {
            waveLast = now;
            state.analyser.getByteFrequencyData(state.data);
            var data = state.data, bands = [[1, 3], [3, 7], [7, 14], [14, 26], [26, 44]];
            var levels = bands.map(function (b) {
                var sum = 0, end = Math.min(b[1], data.length);
                for (var i = b[0]; i < end; i++) sum += data[i];
                return (0.18 + 0.82 * Math.pow(sum / Math.max(1, end - b[0]) / 255, 1.3)).toFixed(3);
            });
            $$('.g-wave').forEach(function (w) { Array.prototype.forEach.call(w.children, function (bar, i) { bar.style.setProperty('--lv', levels[i]); }); });
        }
        waveRaf = requestAnimationFrame(waveFrame);
    }

    /* ------------------------------------------------------------ player bar, music space, library
     * A glass bar at the bottom drives the original (hidden) player. The cover or title opens
     * a full-screen "music space": an endless field of song cards over the blurred cover, sharp
     * in the middle and blurred towards the edges. Clicking a card plays it and shows it as a
     * spinning record. The library panel lists favourites, recently played and the playlist. */
    var bar = null, space = null;
    var FAV_KEY = 'siteMusicFavorites', RECENT_KEY = 'gMusicRecent';
    var I2 = {
        heart: '<path d="M12 20s-7.5-4.6-7.5-10.2A4.2 4.2 0 0 1 12 7.3a4.2 4.2 0 0 1 7.5 2.5C19.5 15.4 12 20 12 20Z"/>',
        history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.4"/><path d="M3.5 3.8v4.6h4.6M12 7.5V12l3 2"/>',
        close: '<path d="M6 6l12 12M18 6 6 18"/>',
        search: '<circle cx="10.5" cy="10.5" r="6"/><path d="m15.5 15.5 4.5 4.5"/>',
        music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
        trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
        chevron: '<path d="m9 5 7 7-7 7"/>'
    };
    function songs() { return window.SiteMusicPlayer ? window.SiteMusicPlayer.playlist() : []; }
    function nowIndex() { return window.SiteMusicPlayer ? window.SiteMusicPlayer.current().index : -1; }
    function nowSong() { return window.SiteMusicPlayer ? window.SiteMusicPlayer.current().song : null; }
    function favs() { var v = window.SiteLibrary ? window.SiteLibrary.read(FAV_KEY, []) : []; return Array.isArray(v) ? v : []; }
    function isFav(song) { return !!song && favs().indexOf(song.url) !== -1; }
    function toggleFav(song) {
        if (!song || !window.SiteLibrary) return;
        var list = favs(), at = list.indexOf(song.url);
        if (at === -1) list.push(song.url); else list.splice(at, 1);
        window.SiteLibrary.write(FAV_KEY, list.slice(-500));
        toast(at === -1 ? '已收藏《' + song.name + '》' : '已取消收藏', at === -1);
        document.dispatchEvent(new CustomEvent('gmusicfav'));
    }
    function recents() { try { var v = JSON.parse(store(RECENT_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
    function pushRecent(song) {
        if (!song || !song.url) return;
        var list = recents().filter(function (r) { return r.url !== song.url; });
        list.unshift({ url: song.url, name: song.name, artist: song.artist, cover: song.cover, t: Date.now() });
        store(RECENT_KEY, JSON.stringify(list.slice(0, 50)));
        document.dispatchEvent(new CustomEvent('gmusicrecent'));
    }
    // Netease covers are huge; ask their CDN for a small square instead.
    function thumb(src, size) {
        if (!src) return '';
        if (/music\.126\.net/.test(src)) return src.replace(/\?.*$/, '') + '?param=' + size + 'y' + size;
        return src;
    }
    function ago(t) {
        var s = (Date.now() - t) / 1000;
        if (s < 60) return '刚刚';
        if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
        if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
        return Math.floor(s / 86400) + ' 天前';
    }
    function coverHtml(src, size) { return src ? '<img alt="" loading="lazy" decoding="async" src="' + esc(thumb(src, size)) + '">' : icon(I.note, ''); }
    function ctlButtons(i) {
        var data = i == null ? '' : ' data-i="' + i + '"';
        return '<button class="g-ctl" type="button" data-act="prev" aria-label="上一首"><svg viewBox="0 0 24 24" aria-hidden="true">' + PREV + '</svg></button>' +
            '<button class="g-ctl is-main" type="button" data-act="play"' + data + ' aria-label="播放"><svg viewBox="0 0 24 24" aria-hidden="true" data-play-icon>' + PLAY + '</svg></button>' +
            '<button class="g-ctl" type="button" data-act="next" aria-label="下一首"><svg viewBox="0 0 24 24" aria-hidden="true">' + NEXT + '</svg></button>' +
            '<button class="g-ctl g-heart" type="button" data-act="fav"' + data + ' aria-label="收藏" aria-pressed="false">' + icon(I2.heart, '') + '</button>';
    }
    function playIndex(i) {
        if (!window.SiteMusicPlayer) { toast('播放器还在加载，请稍等'); return; }
        if (i === nowIndex()) { musicCommand('toggle'); return; }
        window.SiteMusicPlayer.select(i);
    }
    function handleAct(button) {
        var act = button.dataset.act, i = button.dataset.i != null ? Number(button.dataset.i) : null;
        if (act === 'prev' || act === 'next') musicCommand(act);
        else if (act === 'play') { if (i == null || i === nowIndex()) musicCommand('toggle'); else playIndex(i); }
        else if (act === 'fav') toggleFav(i == null ? nowSong() : songs()[i]);
        else if (act === 'library') openSpace('recent');
        // The bar opens the music space with the library on the main playlist, and closes it again.
        else if (act === 'open') { if (space && space.open) closeSpace(); else openSpace('all'); }
    }

    function buildBar() {
        if (bar) return;
        var el = document.createElement('div');
        el.className = 'g-bar is-off';
        el.id = 'gBar';
        el.setAttribute('role', 'region');
        el.setAttribute('aria-label', '音乐播放器');
        el.innerHTML =
            '<button class="g-bar-cover" type="button" data-act="open" aria-label="打开音乐空间"><span data-cover>' + icon(I.note, '') + '</span></button>' +
            '<div class="g-bar-main">' +
                '<button class="g-bar-meta" type="button" data-act="open" aria-label="打开音乐空间"><b data-title>听首歌吧</b><small data-artist>点这里打开音乐空间</small></button>' +
                '<span class="g-bar-time"><span data-cur>0:00</span> / <span data-dur>0:00</span></span>' +
                '<input class="g-range g-bar-seek" type="range" min="0" max="1000" value="0" aria-label="播放进度" data-seek>' +
            '</div>' +
            '<div class="g-bar-ctl">' + ctlButtons() +
                '<button class="g-ctl g-bar-lib" type="button" data-act="library" aria-label="最近播放与曲库">' + icon(I2.history, '') + '</button>' +
            '</div>';
        document.body.appendChild(el);
        bar = { el: el, key: '' };
        el.addEventListener('click', function (e) {
            var b = e.target.closest('[data-act]');
            if (b) { e.stopPropagation(); handleAct(b); }
        });
        bindSeek($('[data-seek]', el));
        var audio = mEl('musicAudio');
        if (audio) mEl('musicPlayer').addEventListener('play', function () { pushRecent(nowSong()); }, true);
        onMusic(paintBar);
        document.addEventListener('gmusicfav', function () { paintBar(music.last || musicInfo()); });
        liquid(el, { radius: 24, scale: 60, frost: 12, extra: 'saturate(1.5)' });
    }
    function paintBar(info) {
        if (!bar) return;
        var el = bar.el;
        el.classList.toggle('is-off', !info.available);
        var key = info.title + '|' + info.artist + '|' + info.cover;
        if (key !== bar.key) {
            bar.key = key;
            $('[data-title]', el).textContent = info.title;
            $('[data-artist]', el).textContent = info.started ? (info.artist || '正在播放') : '点这里打开音乐空间';
            setCover($('[data-cover]', el), info.cover);
        }
        setPlayIcons(el, info.playing);
        var fav = $('[data-act="fav"]', el), on = isFav(nowSong());
        fav.setAttribute('aria-pressed', String(on));
        fav.setAttribute('aria-label', on ? '取消收藏' : '收藏');
        var seek = $('[data-seek]', el);
        if (!seek.dataset.dragging) {
            var pct = info.duration ? info.time / info.duration * 1000 : 0;
            seek.value = String(Math.round(pct));
            seek.style.setProperty('--v', (pct / 10) + '%');
            $('[data-cur]', el).textContent = fmt(info.time);
        }
        $('[data-dur]', el).textContent = fmt(info.duration);
    }

    /* The music space: an endless field of song cards seen through a soft fisheye. Cards in
     * the middle are full size and sharp; towards the edges they shrink, tilt away, fade and
     * blur. Drag or scroll to look around; clicking a card plays it and opens the record panel. */
    var SLOT_STRIDE = 7;
    function hash(n) { var x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }
    function mod(a, n) { return ((a % n) + n) % n; }
    function spaceGrid() { return mobileQuery.matches ? { dx: 150, dy: 206, w: 132 } : { dx: 204, dy: 254, w: 172 }; }
    function slotSong(c, r, n) { return mod(c + r * SLOT_STRIDE, n); }
    function slotPos(c, r, g) {
        return {
            x: c * g.dx + (mod(r, 2) ? g.dx / 2 : 0) + (hash(c * 31.7 + r * 91.3) - 0.5) * g.dx * 0.16,
            y: r * g.dy + (hash(c * 17.1 - r * 7.7 + 5) - 0.5) * g.dy * 0.14
        };
    }
    function smooth(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
    function buildSpace() {
        if (space) return space;
        var el = document.createElement('div');
        el.className = 'g-space';
        el.id = 'gSpace';
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        el.setAttribute('aria-label', '音乐空间');
        el.hidden = true;
        el.innerHTML =
            '<div class="g-space-bg" aria-hidden="true"><img alt="" data-bg></div>' +
            '<div class="g-space-stage" data-stage><div class="g-space-field" data-field></div></div>' +
            '<div class="g-space-dim" aria-hidden="true"></div>' +
            '<p class="g-space-hint">拖动或滚动浏览 · 点卡片播放</p>' +
            '<div class="g-space-tools">' +
                '<button class="g-space-btn" type="button" data-libtoggle aria-label="曲库" aria-expanded="false">' + icon(I2.music, '') + '</button>' +
            '</div>' +
            '<section class="g-focus" data-focus aria-label="正在播放" hidden>' +
                '<div class="g-vinyl" aria-hidden="true"><span class="g-vinyl-art" data-fcover></span></div>' +
                '<div class="g-focus-main">' +
                    '<button class="g-focus-close" type="button" data-fclose aria-label="收起">' + icon(I2.close, '') + '</button>' +
                    '<b class="g-focus-title" data-ftitle></b>' +
                    '<small class="g-focus-artist" data-fartist></small>' +
                    '<p class="g-focus-lyric" data-lyric></p>' +
                    '<div class="g-focus-time"><span data-fcur>0:00</span> / <span data-fdur>0:00</span></div>' +
                    '<input class="g-range g-focus-seek" type="range" min="0" max="1000" value="0" aria-label="播放进度" data-fseek>' +
                    '<div class="g-focus-ctl">' + ctlButtons() + '</div>' +
                '</div>' +
            '</section>' +
            '<aside class="g-lib" data-lib aria-label="曲库">' +
                '<header class="g-lib-top"><span>' + icon(I2.music, '') + 'LIBRARY</span><button type="button" data-libclose aria-label="收起曲库">' + icon(I2.close, '') + '</button></header>' +
                '<label class="g-lib-search">' + icon(I2.search, '') + '<span class="g-sr">搜索歌曲</span><input type="search" placeholder="搜索曲名或作者…" autocomplete="off" data-q></label>' +
                '<div class="g-lib-tabs" role="tablist" aria-label="曲库分类">' +
                    '<button type="button" role="tab" data-tab="all">' + icon(I2.music, '') + '<span data-alltab>歌单</span></button>' +
                    '<button type="button" role="tab" data-tab="fav">' + icon(I2.heart, '') + '<span>收藏</span></button>' +
                    '<button type="button" role="tab" data-tab="recent">' + icon(I2.history, '') + '<span>最近</span></button>' +
                '</div>' +
                '<label class="g-lib-album" data-albumrow hidden><span>歌单</span><select data-album aria-label="切换歌单"></select></label>' +
                '<div class="g-lib-head"><span data-libtitle></span><button type="button" data-clear>' + icon(I2.trash, '') + '清空</button></div>' +
                '<div class="g-lib-list" data-list></div>' +
                '<label class="g-lib-vol">' + icon(I.speaker, '') + '<span class="g-sr">音量</span><input class="g-range" type="range" min="0" max="100" value="30" data-volume></label>' +
            '</aside>';
        document.body.appendChild(el);
        space = {
            el: el, field: $('[data-field]', el), stage: $('[data-stage]', el), lib: $('[data-lib]', el), focus: $('[data-focus]', el),
            open: false, focusOpen: false, tab: 'all', cards: new Map(), g: spaceGrid(), raf: 0, curIdx: -2, playKey: '',
            lyrics: {}, lyricLines: [], lyricIdx: -1
        };
        function schedule() { if (!space.raf) space.raf = requestAnimationFrame(function () { space.raf = 0; placeCards(); }); }
        space.camX = new Spring({ from: 0, response: 0.7, damping: 0.92, eps: 0.3, onUpdate: schedule });
        space.camY = new Spring({ from: 0, response: 0.7, damping: 0.92, eps: 0.3, onUpdate: schedule });
        // Sideways shift of the whole lens while the library panel is open.
        space.offX = new Spring({ from: 0, response: 0.55, damping: 1, eps: 0.3, onUpdate: schedule });
        space.schedule = schedule;

        el.addEventListener('click', function (e) {
            var b = e.target.closest('[data-act]');
            if (b) { e.stopPropagation(); handleAct(b); return; }
            if (e.target.closest('[data-fclose]')) { closeFocus(); return; }
            if (e.target.closest('[data-libtoggle]')) { setLib(!el.classList.contains('lib-open')); return; }
            if (e.target.closest('[data-libclose]')) { setLib(false); return; }
            var tab = e.target.closest('[data-tab]');
            if (tab) { space.tab = tab.dataset.tab; renderLib(); return; }
            if (e.target.closest('[data-clear]')) {
                if (space.tab === 'recent') { store(RECENT_KEY, null); renderLib(); toast('已清空最近播放', true); }
                return;
            }
            var row = e.target.closest('[data-row]');
            if (row) { pickSong(Number(row.dataset.row)); return; }
        });
        $('[data-q]', el).addEventListener('input', renderLib);
        $('[data-album]', el).addEventListener('change', function () {
            var select = this;
            select.disabled = true;
            window.SiteMusicPlayer.selectAlbum(select.value).finally(function () { select.disabled = false; });
        });
        var vol = $('[data-volume]', el);
        vol.addEventListener('input', function () {
            vol.style.setProperty('--v', vol.value + '%');
            var source = mEl('musicVolume');
            if (source) { source.value = vol.value; source.dispatchEvent(new Event('input', { bubbles: true })); }
        });
        bindSeek($('[data-fseek]', el));
        bindStage();
        onMusic(paintSpace);
        ['sitemusicplaylistchange', 'gmusicfav', 'gmusicrecent'].forEach(function (n) {
            document.addEventListener(n, function () {
                if (!space.open) return;
                if (n === 'sitemusicplaylistchange') { clearCards(); placeCards(); }
                paintCards(); renderLib(); paintFocus(music.last || musicInfo());
            });
        });
        window.addEventListener('resize', function () { if (space.open) { space.g = spaceGrid(); clearCards(); placeCards(); } });
        document.addEventListener('sitemusiclyrics', loadLyrics);
        document.addEventListener('sitemusicchange', loadLyrics);
        var audio = mEl('musicAudio');
        if (audio) mEl('musicPlayer').addEventListener('timeupdate', paintLyric, true);
        return space;
    }
    function setLib(on) {
        space.el.classList.toggle('lib-open', on);
        $('[data-libtoggle]', space.el).setAttribute('aria-expanded', String(on));
        var shift = on && !mobileQuery.matches ? -(space.lib.offsetWidth + 24) / 2 : 0;
        if (space.open) space.offX.to(shift); else space.offX.set(shift);
        if (on) renderLib();
    }
    function cardHtml(i, s) {
        return '<div class="g-scard-in">' +
            '<div class="g-scard-cover">' + coverHtml(s.cover, 300) + '</div>' +
            '<div class="g-scard-info"><b>' + esc(s.name) + '</b><small>' + esc(s.artist || '') + '</small>' + WAVE + '</div>' +
            '<div class="g-scard-ctl">' + ctlButtons(i) + '</div>' +
        '</div>';
    }
    function clearCards() { space.cards.forEach(function (c) { c.el.remove(); }); space.cards.clear(); }
    // Lay out every slot near the view through the lens. Slots that leave the view are dropped,
    // new ones are created as they come in, so the field never ends.
    function placeCards() {
        if (!space || !space.open) return;
        var list = songs(), n = list.length, g = space.g;
        if (!n) { clearCards(); return; }
        var vw = space.stage.clientWidth || window.innerWidth, vh = space.stage.clientHeight || window.innerHeight;
        var ox = space.offX.x;
        var rx = Math.max(240, vw * 0.5 + ox), ry = Math.max(260, vh * 0.5), K = 1.3, NMAX = 1.85;
        var camX = space.camX.x, camY = space.camY.x, favList = favs();
        var c0 = Math.round(camX / g.dx), r0 = Math.round(camY / g.dy);
        var cr = Math.ceil(NMAX * rx / g.dx) + 1, rr = Math.ceil(NMAX * ry / g.dy) + 1;
        var seen = {}, cur = nowIndex(), entering = space.el.classList.contains('is-entering');
        for (var r = r0 - rr; r <= r0 + rr; r++) {
            for (var c = c0 - cr; c <= c0 + cr; c++) {
                var p = slotPos(c, r, g), x = p.x - camX, y = p.y - camY;
                var nx = x / rx, ny = y / ry, d = Math.sqrt(nx * nx + ny * ny);
                if (d > NMAX) continue;
                // Fisheye: distances are squeezed by tanh, so far cards bunch up near the edge.
                var f = d < 1e-4 ? 1 : K * Math.tanh(d / K) / d;
                var sx = x * f + ox, sy = y * f;
                var key = c + ',' + r, card = space.cards.get(key);
                seen[key] = true;
                if (!card) {
                    var i = slotSong(c, r, n), node = document.createElement('div');
                    node.className = 'g-scard';
                    node.dataset.card = String(i);
                    node.innerHTML = cardHtml(i, list[i]);
                    if (entering) node.style.setProperty('--n', d.toFixed(2));
                    space.field.appendChild(node);
                    card = { el: node, i: i, blur: -1 };
                    space.cards.set(key, card);
                    paintCard(card, cur, favList);
                }
                var scale = 1.04 - 0.6 * smooth(0.2, 1.65, d);
                var blur = d < 0.74 ? 0 : d < 0.98 ? 1 : d < 1.22 ? 2 : 3;
                var rotY = clamp(sx / rx, -1, 1) * 20, rotX = -clamp(sy / ry, -1, 1) * 16;
                card.el.style.transform = 'translate3d(' + sx.toFixed(1) + 'px,' + sy.toFixed(1) + 'px,0) perspective(900px) rotateY(' + rotY.toFixed(1) + 'deg) rotateX(' + rotX.toFixed(1) + 'deg) scale(' + scale.toFixed(3) + ')';
                card.el.style.opacity = (1 - 0.6 * smooth(0.45, 1.75, d)).toFixed(3);
                card.el.style.zIndex = String(1000 - Math.round(d * 300));
                if (blur !== card.blur) { card.blur = blur; card.el.dataset.blur = String(blur); }
            }
        }
        space.cards.forEach(function (card, key) { if (!seen[key]) { card.el.remove(); space.cards.delete(key); } });
    }
    function paintCard(card, cur, favList) {
        var s = songs()[card.i], playing = (music.last || musicInfo()).playing;
        card.el.classList.toggle('is-current', card.i === cur);
        var heart = $('[data-act="fav"]', card.el);
        if (heart) heart.setAttribute('aria-pressed', String(!!s && favList.indexOf(s.url) !== -1));
        setPlayIcons(card.el, card.i === cur && playing);
    }
    function paintCards() {
        var cur = nowIndex(), favList = favs();
        space.cards.forEach(function (card) { paintCard(card, cur, favList); });
        if (music.last) waves(music.last);
    }
    // The nearest slot to the view that holds song i.
    function nearestSlot(i) {
        var n = songs().length, g = space.g, best = null;
        if (!n || i < 0) return null;
        var c0 = Math.round(space.camX.x / g.dx), r0 = Math.round(space.camY.x / g.dy);
        for (var r = r0 - 3; r <= r0 + 3; r++) {
            var c = c0 + mod(i - slotSong(c0, r, n), n);
            [c, c - n].forEach(function (cc) {
                var p = slotPos(cc, r, g), dist = Math.hypot((p.x - space.camX.x) / g.dx, (p.y - space.camY.x) / g.dy);
                if (!best || dist < best.dist) best = { x: p.x, y: p.y, dist: dist };
            });
        }
        return best;
    }
    function centerOn(i, animate) {
        var p = nearestSlot(i);
        if (!p) return;
        if (animate) { space.camX.config(0.7, 0.92).to(p.x); space.camY.config(0.7, 0.92).to(p.y); }
        else { space.camX.set(p.x); space.camY.set(p.y); }
    }
    // A card (or library row) was picked: play it, glide it to the middle, show the record.
    function pickSong(i) {
        if (i !== nowIndex()) playIndex(i);
        else if (!(music.last || musicInfo()).playing) musicCommand('toggle');
        space.curIdx = i;
        centerOn(i, true);
        openFocus();
    }
    function openFocus() {
        if (space.focusOpen) return;
        space.focusOpen = true;
        space.focus.hidden = false;
        paintFocus(music.last || musicInfo());
        paintLyric(true);
        void space.focus.offsetWidth;
        space.el.classList.add('focus-open');
    }
    function closeFocus() {
        if (!space || !space.focusOpen) return;
        space.focusOpen = false;
        space.el.classList.remove('focus-open');
        setTimeout(function () { if (!space.focusOpen) space.focus.hidden = true; }, 380);
    }
    function paintFocus(info) {
        if (!space || !space.focusOpen) return;
        var f = space.focus, s = nowSong();
        $('[data-ftitle]', f).textContent = s ? s.name : info.title;
        $('[data-fartist]', f).textContent = s ? (s.artist || '') : info.artist;
        setCover($('[data-fcover]', f), s && s.cover ? thumb(s.cover, 400) : info.cover);
        f.classList.toggle('is-playing', !!info.playing);
        setPlayIcons(f, info.playing);
        var heart = $('[data-act="fav"]', f), on = isFav(s);
        heart.setAttribute('aria-pressed', String(on));
        heart.setAttribute('aria-label', on ? '取消收藏' : '收藏');
        var seek = $('[data-fseek]', f);
        if (!seek.dataset.dragging) {
            var pct = info.duration ? info.time / info.duration * 1000 : 0;
            seek.value = String(Math.round(pct));
            seek.style.setProperty('--v', (pct / 10) + '%');
            $('[data-fcur]', f).textContent = fmt(info.time);
        }
        $('[data-fdur]', f).textContent = fmt(info.duration);
    }
    function bindStage() {
        var stage = space.stage, drag = null, suppress = false;
        stage.addEventListener('pointerdown', function (e) {
            if (e.target.closest('button') || (e.pointerType === 'mouse' && e.button !== 0)) return;
            space.camX.stop(); space.camY.stop();
            drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, cx: space.camX.x, cy: space.camY.x, live: false, track: new Tracker() };
            drag.track.add(e.clientX, e.clientY);
        });
        stage.addEventListener('pointermove', function (e) {
            if (!drag || e.pointerId !== drag.id) return;
            var dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
            if (!drag.live) {
                if (Math.hypot(dx, dy) < 6) return;
                drag.live = true;
                stage.classList.add('is-dragging');
                try { stage.setPointerCapture(e.pointerId); } catch (err) {}
            }
            drag.track.add(e.clientX, e.clientY);
            space.camX.set(drag.cx - dx);
            space.camY.set(drag.cy - dy);
        });
        function end(e) {
            if (!drag || e.pointerId !== drag.id) return;
            var d = drag; drag = null;
            stage.classList.remove('is-dragging');
            if (!d.live) {
                var card = e.target.closest && e.target.closest('[data-card]');
                if (card) pickSong(Number(card.dataset.card));
                else closeFocus();
                return;
            }
            suppress = true; setTimeout(function () { suppress = false; }, 0);
            var v = d.track.velocity();
            space.camX.config(0.8, 1).to(space.camX.x - project(v.x), -v.x);
            space.camY.config(0.8, 1).to(space.camY.x - project(v.y), -v.y);
        }
        stage.addEventListener('pointerup', end);
        stage.addEventListener('pointercancel', end);
        stage.addEventListener('click', function (e) { if (suppress) { e.preventDefault(); e.stopPropagation(); } }, true);
        stage.addEventListener('wheel', function (e) {
            e.preventDefault();
            space.camX.set(space.camX.x + (e.shiftKey ? e.deltaY : e.deltaX));
            space.camY.set(space.camY.x + (e.shiftKey ? 0 : e.deltaY));
        }, { passive: false });
    }
    function paintSpace(info) {
        if (!space || !space.open) return;
        var bg = $('[data-bg]', space.el), src = info.cover ? thumb(info.cover, 600) : '';
        if (bg.dataset.src !== src) {
            bg.dataset.src = src;
            if (src) { bg.classList.remove('is-on'); bg.onload = function () { bg.classList.add('is-on'); }; bg.src = src; }
            else { bg.removeAttribute('src'); bg.classList.remove('is-on'); }
        }
        paintFocus(info);
        var cur = nowIndex(), key = cur + '|' + info.playing;
        if (key === space.playKey) return;
        space.playKey = key;
        paintCards();
        // Another song started (next / previous / the bar): bring one of its cards to the middle.
        if (cur !== space.curIdx) { space.curIdx = cur; if (cur >= 0) centerOn(cur, true); }
        if (space.el.classList.contains('lib-open')) renderLib();
    }
    function renderLib() {
        if (!space) return;
        var el = space.el, q = ($('[data-q]', el).value || '').trim().toLowerCase(), list = songs(), cur = nowIndex();
        $$('[data-tab]', el).forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === space.tab)); });
        var byUrl = {};
        list.forEach(function (s, i) { byUrl[s.url] = i; });
        var rows = [];
        if (space.tab === 'fav') favs().slice().reverse().forEach(function (url) { if (byUrl[url] != null) rows.push({ i: byUrl[url], s: list[byUrl[url]] }); });
        else if (space.tab === 'recent') recents().forEach(function (r) { if (byUrl[r.url] != null) rows.push({ i: byUrl[r.url], s: list[byUrl[r.url]], t: r.t }); });
        else list.forEach(function (s, i) { rows.push({ i: i, s: s }); });
        if (q) rows = rows.filter(function (r) { return (r.s.name + ' ' + (r.s.artist || '')).toLowerCase().indexOf(q) !== -1; });
        // The first tab is the playlist that is playing, named after it ("我喜欢的音乐" from NetEase,
        // or "原有歌单" when the local songs are in use).
        var player = window.SiteMusicPlayer, albumId = player && player.album ? player.album() : '';
        var album = (player && player.albums ? player.albums() : []).filter(function (a) { return a.id === albumId; })[0];
        var albumName = album ? album.name : albumId === 'local' ? '原有歌单' : '全部歌曲';
        $('[data-alltab]', el).textContent = albumName;
        var titles = { fav: '我的收藏', recent: '最近播放', all: albumName };
        $('[data-libtitle]', el).innerHTML = icon(space.tab === 'fav' ? I2.heart : space.tab === 'recent' ? I2.history : I2.music, '') + esc(titles[space.tab]) + '（' + rows.length + '）';
        $('[data-clear]', el).hidden = space.tab !== 'recent' || !rows.length;
        var albums = window.SiteMusicPlayer && window.SiteMusicPlayer.albums ? window.SiteMusicPlayer.albums() : [];
        var albumRow = $('[data-albumrow]', el);
        albumRow.hidden = space.tab !== 'all' || albums.length < 2;
        if (!albumRow.hidden) {
            var select = $('[data-album]', el), currentAlbum = window.SiteMusicPlayer.album();
            if (select.dataset.key !== albums.map(function (a) { return a.id; }).join()) {
                select.dataset.key = albums.map(function (a) { return a.id; }).join();
                select.innerHTML = albums.map(function (a) { return '<option value="' + esc(a.id) + '">' + esc(a.name) + '</option>'; }).join('');
            }
            select.value = currentAlbum;
        }
        var html = rows.slice(0, 300).map(function (r) {
            var meta = esc(r.s.artist || '') + (r.t ? ' · ' + ago(r.t) : '');
            return '<button type="button" class="g-lib-row' + (r.i === cur ? ' is-current' : '') + '" data-row="' + r.i + '">' +
                '<span class="g-lib-cover">' + coverHtml(r.s.cover, 96) + (r.i === cur ? WAVE : '') + '</span>' +
                '<span class="g-lib-text"><b>' + esc(r.s.name) + '</b><small>' + meta + '</small></span></button>';
        }).join('');
        var empty = { fav: '还没有收藏的歌，点卡片上的爱心就能收藏。', recent: '还没有播放记录。', all: q ? '没有找到这首歌。' : '歌单暂时为空。' };
        $('[data-list]', el).innerHTML = html || '<p class="g-lib-empty">' + empty[space.tab] + '</p>';
        if (music.last) waves(music.last);
    }
    function loadLyrics() {
        if (!space) return;
        var s = nowSong();
        space.lyricLines = [];
        space.lyricIdx = -1;
        var text = s && (s.lyrics || space.lyrics[s.url]) || '';
        if (text && window.MusicTools && window.MusicTools.parseLrc) space.lyricLines = window.MusicTools.parseLrc(text);
        paintLyric(true);
        if (!space.lyricsLoaded) {
            space.lyricsLoaded = true;
            getJson('admin/public-content.php?action=music').then(function (r) {
                (r && r.data || []).forEach(function (song) { if (song.lyrics) space.lyrics[song.url] = song.lyrics; });
                if (space.lyricLines.length === 0) loadLyrics();
            }).catch(function () {});
        }
    }
    function paintLyric(force) {
        if (!space || !space.open || !space.focusOpen) return;
        var box = $('[data-lyric]', space.el), audio = mEl('musicAudio'), lines = space.lyricLines, idx = -1;
        if (lines.length && audio) for (var i = 0; i < lines.length && lines[i].time <= audio.currentTime; i++) idx = i;
        if (idx === space.lyricIdx && force !== true) return;
        space.lyricIdx = idx;
        box.classList.remove('is-in');
        void box.offsetWidth;
        box.textContent = idx >= 0 ? lines[idx].text : '';
        box.classList.add('is-in');
    }
    function openSpace(tab) {
        if (!window.SiteMusicPlayer) { toast('播放器还在加载，请稍等'); return; }
        buildSpace();
        if (tab) space.tab = tab;
        if (space.open) { if (tab) setLib(true); return; }
        space.open = true;
        space.lastFocus = document.activeElement;
        space.el.hidden = false;
        space.g = spaceGrid();
        root.classList.add('g-space-open');
        space.el.classList.add('is-entering');
        setLib(!!tab);
        var cur = nowIndex();
        space.curIdx = cur;
        var p = slotPos(cur < 0 ? 0 : cur, 0, space.g);
        space.camX.set(p.x); space.camY.set(p.y);
        clearCards();
        placeCards();
        var vol = $('[data-volume]', space.el), source = mEl('musicVolume');
        if (source) { vol.value = source.value; vol.style.setProperty('--v', source.value + '%'); }
        space.playKey = '';
        paintSpace(music.last || musicInfo());
        loadLyrics();
        void space.el.offsetWidth;
        space.el.classList.add('is-open');
        setTimeout(function () { space.el.classList.remove('is-entering'); }, 1100);
        setTimeout(function () { var c = $('[data-libtoggle]', space.el); if (c && space.open) c.focus({ preventScroll: true }); }, 60);
        syncBarToggle();
    }
    // The bar's cover and title open the space and, while it is open, close it.
    function syncBarToggle() {
        if (!bar) return;
        var open = !!(space && space.open);
        $$('[data-act="open"]', bar.el).forEach(function (b) {
            b.setAttribute('aria-label', open ? '关闭音乐空间' : '打开音乐空间');
            b.setAttribute('aria-expanded', String(open));
        });
    }
    function closeSpace() {
        if (!space || !space.open) return;
        space.open = false;
        closeFocus();
        space.camX.stop(); space.camY.stop();
        space.el.classList.remove('is-open');
        root.classList.remove('g-space-open');
        setTimeout(function () { if (!space.open) { space.el.hidden = true; clearCards(); } }, 450);
        if (space.lastFocus && space.lastFocus.focus) space.lastFocus.focus({ preventScroll: true });
        syncBarToggle();
    }
    // Escape steps back one layer: record panel, then library, then the space itself.
    function spaceEscape() {
        if (!space || !space.open) return;
        if (space.focusOpen) closeFocus();
        else if (space.el.classList.contains('lib-open')) setLib(false);
        else closeSpace();
    }
    // Kept for older call sites (page changes).
    function closePlayer() { closeSpace(); }

    /* ------------------------------------------------------------ VRChat status (shared) */
    var vrc = { data: undefined, timer: 0, subs: [], pending: false };
    var STATUS = { active: '在线', 'join-me': '欢迎加入', 'ask-me': '可以问我', busy: '请勿打扰', offline: '离线' };
    // The status comes from a program on the PC that reports every few seconds while it runs.
    // When its reports stop (sync_state "stale": the program or the PC is off), the last report
    // says nothing about now, so the site shows offline instead of repeating "在线".
    function vrcState(d) {
        if (!d || !d.configured || !d.available || !d.profile) return { key: 'unknown', label: '暂时连不上', desc: '', world: '', sync: 'none' };
        var sync = d.stale || d.sync_state === 'stale' ? 'stale' : d.sync_state === 'delayed' ? 'delayed' : 'fresh';
        if (sync === 'stale') return { key: 'offline', label: STATUS.offline, desc: '', world: '', sync: sync };
        var key = String(d.profile.status || '').toLowerCase().replace(/\s+/g, '-');
        if (!STATUS[key]) key = 'unknown';
        return { key: key, label: STATUS[key] || '状态未知', desc: d.profile.status_description || '', world: d.profile.world_label || '', sync: sync };
    }
    function vrcDisplayLabel(st, disp) {
        var custom = (disp && disp.show_status_desc === false) ? '' : String(st.desc || '').trim();
        if (custom && st.key !== 'offline' && st.key !== 'unknown') return custom;
        return st.label;
    }
    function vrcSyncText(d, st) {
        if (st.sync === 'fresh') return '实时';
        if (st.sync === 'delayed') return '同步稍慢';
        var age = d && typeof d.age_seconds === 'number' ? d.age_seconds : null;
        if (st.sync !== 'stale' || age === null) return '未同步';
        return age < 3600 ? Math.max(1, Math.floor(age / 60)) + ' 分钟前同步' : age < 86400 ? Math.floor(age / 3600) + ' 小时前同步' : Math.floor(age / 86400) + ' 天前同步';
    }
    // "今日在线" only counts if the last report was made today (local time).
    function vrcToday(d) {
        var p = d && d.profile, at = d && d.updated_at ? new Date(d.updated_at) : null;
        if (!p || !at || isNaN(at)) return 0;
        return at.toDateString() === new Date().toDateString() ? p.today_seconds : 0;
    }
    function onVrc(fn) { vrc.subs.push(fn); if (vrc.data !== undefined) fn(vrc.data); }
    function loadVrc() {
        clearTimeout(vrc.timer);
        if (document.hidden) { vrc.pending = true; return; }
        getJson('admin/vrc-status.php').then(function (r) { vrc.data = r && r.data ? r.data : null; })
            .catch(function () { vrc.data = null; })
            .then(function () {
                vrc.subs.forEach(function (fn) { fn(vrc.data); });
                var wait = clamp(Number(vrc.data && vrc.data.refresh_after_seconds) || 30, 15, 120);
                vrc.timer = setTimeout(loadVrc, (isHome() ? wait : Math.max(wait, 60)) * 1000);
            });
    }
    document.addEventListener('visibilitychange', function () {
        if (!document.hidden && vrc.pending) { vrc.pending = false; loadVrc(); }
        if (!document.hidden && music.last) waves(music.last);
    });

    /* ------------------------------------------------------------ site content */
    var site = { avatar: 'assets/avatar-default.svg' };
    // One request per page load, shared with global-shell.js (which loads the music player after it).
    function contentPromise() {
        if (window.__globalSiteContent) return Promise.resolve(window.__globalSiteContent);
        if (!window.__siteContentPromise) {
            window.__siteContentPromise = getJson('admin/api.php?action=get_content').then(function (r) {
                var c = (r && r.data ? r.data : r) || {};
                window.__globalSiteContent = c;
                return c;
            });
        }
        return window.__siteContentPromise;
    }

    /* ------------------------------------------------------------ admin settings (站点设置)
     * What the admin panel controls on this design: the hero's title and the small line above
     * it, the line under it, the site background (flowing gradient or an uploaded picture),
     * posts on/off and the confirm step before opening a link. The last copy is kept in
     * localStorage so a reload can build the page with it straight away. */
    var SETTINGS_KEY = 'gSiteSettings', SITE_NAME = 'LiquidHome';
    var SETTING_KEYS = ['site_name', 'title_prefix', 'title',
        'accent_color', 'theme_preset', 'allow_visitor_theme', 'default_lang', 'icp_text', 'icp_url', 'announcement', 'vrc_public',
        'bg_mode', 'bg_image', 'bg_blur', 'bg_opacity', 'bg_updated_at', 'posts_enabled', 'favorability_enabled',
        'project_link_confirm', 'home_layout', 'module_switches'];
    var settings = (function () { try { var v = JSON.parse(store(SETTINGS_KEY) || 'null'); return v && typeof v === 'object' ? v : null; } catch (e) { return null; } })();
    var pendingHero = false;
    function getHomeLayoutItem(id) {
        var list = settings && Array.isArray(settings.home_layout) ? settings.home_layout : null;
        if (!list) return null;
        for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
        return null;
    }
    function isBlockEnabled(id) {
        if (id === 'vrc' && settings && settings.vrc_public === false) return false;
        if (id === 'posts' && settings && settings.posts_enabled === false) return false;
        var item = getHomeLayoutItem(id);
        if (item) return item.enabled !== false;
        return id === 'posts' ? false : true;
    }
    function takeSettings(c) {
        if (!c || typeof c !== 'object') return;
        var next = {};
        SETTING_KEYS.forEach(function (k) { if (k in c) next[k] = c[k]; });
        var changed = JSON.stringify(next) !== JSON.stringify(settings);
        settings = next;
        if (window.SiteI18n && 'default_lang' in c) window.SiteI18n.syncDefaultLang(c.default_lang);
        if (!changed) return;
        store(SETTINGS_KEY, JSON.stringify(next));
        applySettings();
    }
    function applyThemePreset() {
        var th = activeTheme();
        var prev = root.getAttribute('data-g-theme');
        if (th === 'liquid-glass') root.removeAttribute('data-g-theme');
        else root.setAttribute('data-g-theme', th);
        store('gSiteTheme', th === 'liquid-glass' ? null : th);
        syncThemeColor();
        syncThemePicker();
        if (prev !== (th === 'liquid-glass' ? null : th)) {
            document.dispatchEvent(new CustomEvent('gappearance'));
        }
    }
    function setVisitorTheme(id) {
        var th = safeThemeId(id);
        store('gThemePreset', th);
        applyThemePreset();
        var meta = THEME_META.find(function (m) { return m.id === th; });
        toast('主题：' + (meta ? meta.name : th), true);
    }
    function syncThemePicker() {
        var wrap = document.getElementById('gThemePickerWrap');
        if (!wrap) return;
        var allow = !!(settings && settings.allow_visitor_theme);
        wrap.hidden = !allow;
        if (!allow) {
            var pop = $('.g-theme-popover', wrap);
            if (pop) pop.classList.remove('is-open');
            return;
        }
        var cur = activeTheme();
        $$('.g-theme-opt', wrap).forEach(function (btn) {
            btn.classList.toggle('is-active', btn.dataset.themeId === cur);
        });
    }
    function syncLangPicker() {
        var wrap = document.getElementById('gLangPickerWrap');
        if (!wrap) return;
        var ms = settings && settings.module_switches && typeof settings.module_switches === 'object' ? settings.module_switches : {};
        var allow = ms.language_switcher !== false && !!window.SiteI18n;
        wrap.hidden = !allow;
        if (!allow) {
            var pop = $('.g-theme-popover', wrap);
            if (pop) pop.classList.remove('is-open');
            return;
        }
        window.SiteI18n.applyDom(wrap);
    }
    function applyThemeBrandSetting() {
        var s = settings || {};
        if (s.site_name) {
            SITE_NAME = String(s.site_name).trim() || 'LiquidHome';
            $$('.xh-nav-brand-text').forEach(function (el) { el.textContent = SITE_NAME; });
            $$('.lh-footer-copy').forEach(function (el) { el.textContent = '© 2026 ' + SITE_NAME; });
            if (isHome() && document.title.indexOf(' - ') === -1) document.title = SITE_NAME;
            else if (document.title.indexOf(' - ') !== -1) document.title = document.title.replace(/\s-\s[^-]+$/, ' - ' + SITE_NAME);
        }
        var curTheme = activeTheme();
        var adminTheme = safeThemeId(s.theme_preset);
        var hex = String(s.accent_color || '').trim();
        // Only apply custom admin accent override when visitor is viewing the admin-selected preset
        if (/^#[0-9a-f]{6}$/i.test(hex) && curTheme === adminTheme && !(curTheme !== 'liquid-glass' && hex.toLowerCase() === '#d92b55')) {
            var r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
            root.style.setProperty('--g-accent', hex);
            root.style.setProperty('--g-accent-solid', hex);
            root.style.setProperty('--g-accent-rgb', r + ', ' + g + ', ' + b);
        } else {
            root.style.removeProperty('--g-accent');
            root.style.removeProperty('--g-accent-solid');
            root.style.removeProperty('--g-accent-rgb');
        }
        var icpText = String(s.icp_text || '').trim();
        var icpUrl = safeUrl(s.icp_url || '');
        $$('.lh-icp-slot').forEach(function (slot) {
            slot.innerHTML = '';
            if (!icpText) { slot.textContent = 'Powered by LiquidHome · by XiGua_Ohh'; return; }
            if (icpUrl) {
                var a = document.createElement('a');
                a.href = icpUrl; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = icpText;
                slot.appendChild(a);
            } else {
                slot.textContent = icpText;
            }
        });
    }
    function introAnimationEnabled() {
        return !(settings && settings.module_switches && settings.module_switches.intro_animation === false);
    }
    function applyModuleSwitches() {
        var s = settings || {};
        var ms = (s.module_switches && typeof s.module_switches === 'object') ? s.module_switches : {};
        var introOn = introAnimationEnabled();
        store('gIntroOff', introOn ? null : '1');
        root.classList.toggle('g-intro-off', !introOn);
        if (!introOn) {
            if (typeof skipBuild === 'function') skipBuild();
            else endIntro();
            if (buildIO) { buildIO.disconnect(); buildIO = null; }
            $$('.g-unbuilt').forEach(function (el) { el.classList.remove('g-unbuilt'); el.style.removeProperty('clip-path'); });
        }
        var flags = {
            'posts.html': s.posts_enabled !== false,
            'photowall.html': ms.photowall !== false,
            'favorability.html': s.favorability_enabled !== false,
            'community.html': ms.community !== false,
            'contact.html': ms.contact !== false
        };
        Object.keys(flags).forEach(function (href) {
            var on = flags[href];
            $$('.xh-nav-link[href="' + href + '"]').forEach(function (a) {
                if (!on) a.style.setProperty('display', 'none', 'important');
                else a.style.removeProperty('display');
            });
        });
        root.classList.toggle('g-posts-off', !flags['posts.html']);
        root.classList.toggle('g-quick-note-off', ms.quick_note === false);
        var heroPhotoBtn = $('.g-actions a[href="photowall.html"]');
        if (heroPhotoBtn) heroPhotoBtn.hidden = !flags['photowall.html'];
        var heroWallBtn = $('.g-actions a[href="community.html"]');
        if (heroWallBtn) heroWallBtn.hidden = !flags['community.html'];
        var note = $('.g-posts-note');
        if (!flags['posts.html'] && $('.posts-grid') && !note) {
            note = document.createElement('p');
            note.className = 'g-posts-note g-glass';
            note.textContent = '帖子暂时关闭了，过段时间再来看看吧。';
            $('.posts-grid').insertAdjacentElement('beforebegin', note);
        } else if (flags['posts.html'] && note) note.remove();
        syncLangPicker();
        if (window.SiteI18n) window.SiteI18n.applyDom(document);
        placeHl(null, true);
    }
    function applySettings() {
        if (!settings) return;
        applyThemePreset();
        applyThemeBrandSetting();
        applyBackgroundSetting();
        applyModuleSwitches();
        if (isHome()) { applyHeroSetting(); applyHomeLayout(); }
        syncLangPicker();
    }
    function heroTexts() {
        var s = settings || {};
        function txt(v) { return String(v == null ? '' : v).trim(); }
        return {
            kicker: txt(s.title_prefix),
            title: txt(s.title) || SITE_NAME
        };
    }
    function applyRibbonSetting() {
        var ribbon = $('#gRibbon'), ann = (settings && settings.announcement) || {};
        if (!ribbon) return;
        ribbon.hidden = !(ann.enabled && ann.text);
        var txtEl = $('#gRibbonText');
        if (txtEl) txtEl.textContent = ann.text || '';
        var link = safeUrl(ann.link);
        if (link) ribbon.href = link; else ribbon.removeAttribute('href');
    }
    function applyHeroSetting() {
        var title = $('#gTitle');
        if (!title || !settings) return;
        // Mid-build the pieces are out of place; swap the words in once the page is assembled.
        if (intro && !intro.done) { pendingHero = true; return; }
        applyRibbonSetting();
        var t = heroTexts(), kicker = $('#gKicker');
        if (kicker) { kicker.textContent = t.kicker; kicker.hidden = !t.kicker; }
        if (title.getAttribute('data-text') !== t.title) {
            title.setAttribute('data-text', t.title);
            delete title.dataset.gSplit;
            heroTitle();
        }
    }
    // 背景设置: 默认 = the flowing gradient; 图片 = the uploaded picture, blurred and shaded by the admin values.
    function applyBackgroundSetting() {
        var s = settings || {}, wrap = document.getElementById('gBg');
        var url = s.bg_mode === 'image' ? safeUrl(String(s.bg_image || ''), true) : '';
        if (!wrap) return;
        var layer = $('.g-bg-photo', wrap);
        if (!url) {
            root.classList.remove('g-bg-image');
            if (layer) layer.remove();
            document.dispatchEvent(new CustomEvent('gbgmode'));
            return;
        }
        var src = url + (url.indexOf('?') === -1 ? '?' : '&') + 'u=' + encodeURIComponent(String(s.bg_updated_at || ''));
        if (!layer) { layer = document.createElement('div'); layer.className = 'g-bg-photo'; wrap.appendChild(layer); }
        layer.style.setProperty('--bg-blur', clamp(Number(s.bg_blur) || 0, 0, 30) + 'px');
        layer.style.setProperty('--bg-shade', String(clamp(isFinite(Number(s.bg_opacity)) ? Number(s.bg_opacity) : 40, 0, 100) / 100));
        if (layer.dataset.src === src) return;
        layer.dataset.src = src;
        var img = new Image();
        img.onload = function () {
            if (layer.dataset.src !== src) return;
            layer.style.setProperty('--bg-url', 'url("' + src.replace(/"/g, '%22') + '")');
            layer.classList.add('is-on');
            root.classList.add('g-bg-image');
            document.dispatchEvent(new CustomEvent('gbgmode'));
        };
        img.onerror = function () { if (layer.dataset.src === src) { layer.remove(); root.classList.remove('g-bg-image'); } };
        img.src = src;
    }
    // 栏目开关由 applyModuleSwitches() 统一接管（保留此空白函数名防止旧引用报错）
    function applyPostsSetting() { applyModuleSwitches(); }
    // 项目链接跳转确认: ask before leaving the site from the links card.
    function confirmLink(link) {
        var href = link.href, label = (($('b', link) || {}).textContent || '').trim(), host = '';
        try { host = new URL(href).hostname.replace(/^www\./, ''); } catch (e) {}
        var back = document.activeElement;
        var box = document.createElement('div');
        box.className = 'g-confirm';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        box.setAttribute('aria-labelledby', 'gConfirmTitle');
        box.innerHTML = '<div class="g-confirm-card g-glass"><b id="gConfirmTitle">要离开本站吗？</b>' +
            '<p>即将打开' + (label ? '「' + esc(label) + '」' : '外部链接') + (host ? '<small>' + esc(host) + '</small>' : '') + '</p>' +
            '<div class="g-confirm-actions"><button type="button" class="g-btn" data-no>取消</button><button type="button" class="g-btn g-btn-primary" data-yes>打开</button></div></div>';
        document.body.appendChild(box);
        void box.offsetWidth;
        box.classList.add('is-open');
        function close() {
            document.removeEventListener('keydown', onKey, true);
            box.classList.remove('is-open');
            setTimeout(function () { box.remove(); }, 260);
            if (back && back.focus) back.focus({ preventScroll: true });
        }
        function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
        document.addEventListener('keydown', onKey, true);
        box.addEventListener('click', function (e) {
            if (e.target.closest('[data-yes]')) { window.open(href, '_blank', 'noopener,noreferrer'); close(); }
            else if (e.target.closest('[data-no]') || !e.target.closest('.g-confirm-card')) close();
        });
        $('[data-yes]', box).focus({ preventScroll: true });
    }

    /* ------------------------------------------------------------ navigation */
    var nav = { hl: null, L: null, R: null, placed: false };
    function enhanceNav() {
        var inner = $('.xh-top-nav-inner');
        if (!inner) return;
        if (!inner.dataset.g) {
            inner.dataset.g = '1';
            var brand = $('.xh-nav-brand', inner);
            if (brand && !$('.g-brand-avatar', brand)) brand.insertAdjacentHTML('afterbegin', '<img class="g-brand-avatar" alt="" src="' + esc(site.avatar) + '">');
            if (brand && !$('.g-nav-sep', inner)) brand.insertAdjacentHTML('afterend', '<span class="g-nav-sep" aria-hidden="true"></span>');
            var links = $('.xh-nav-links', inner);
            if (links && !$('.g-nav-hl', links)) {
                var hl = document.createElement('span');
                hl.className = 'g-nav-hl';
                hl.setAttribute('aria-hidden', 'true');
                links.insertBefore(hl, links.firstChild);
                nav.hl = hl;
                function paint() { hl.style.transform = 'translateX(' + nav.L.x.toFixed(2) + 'px)'; hl.style.width = Math.max(0, nav.R.x - nav.L.x).toFixed(2) + 'px'; }
                nav.L = new Spring({ from: 0, response: 0.42, damping: 0.86, eps: 0.2, onUpdate: paint });
                nav.R = new Spring({ from: 0, response: 0.42, damping: 0.86, eps: 0.2, onUpdate: paint });
            }
            var tools = document.createElement('div');
            tools.className = 'g-tools';

            var pickerWrap = document.createElement('div');
            pickerWrap.className = 'g-theme-wrap';
            pickerWrap.id = 'gThemePickerWrap';
            pickerWrap.hidden = !(settings && settings.allow_visitor_theme);
            var pickerBtn = document.createElement('button');
            pickerBtn.type = 'button'; pickerBtn.className = 'g-icon-btn'; pickerBtn.id = 'gThemePickerBtn';
            pickerBtn.setAttribute('aria-label', '切换主题风格');
            pickerBtn.setAttribute('aria-expanded', 'false');
            pickerBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z"/></svg>';
            var popover = document.createElement('div');
            popover.className = 'g-theme-popover';
            popover.setAttribute('role', 'menu');
            popover.innerHTML = '<div class="g-theme-popover-title">选择界面主题</div>' + THEME_META.map(function (m) {
                return '<button type="button" class="g-theme-opt" data-theme-id="' + esc(m.id) + '" role="menuitem"><span class="g-theme-dot" style="background:' + m.dot + '"></span><span>' + esc(m.name) + '</span><small>' + esc(m.desc) + '</small></button>';
            }).join('');
            pickerBtn.addEventListener('click', function (ev) {
                ev.stopPropagation();
                var open = !popover.classList.contains('is-open');
                popover.classList.toggle('is-open', open);
                pickerBtn.setAttribute('aria-expanded', String(open));
            });
            popover.addEventListener('click', function (ev) {
                var opt = ev.target.closest && ev.target.closest('.g-theme-opt');
                if (!opt) return;
                setVisitorTheme(opt.dataset.themeId);
                popover.classList.remove('is-open');
                pickerBtn.setAttribute('aria-expanded', 'false');
            });
            document.addEventListener('click', function (ev) {
                if (!pickerWrap.contains(ev.target)) {
                    popover.classList.remove('is-open');
                    pickerBtn.setAttribute('aria-expanded', 'false');
                }
            });
            pickerWrap.append(pickerBtn, popover);
            tools.appendChild(pickerWrap);

            if (window.SiteI18n) {
                var langWrap = document.createElement('div');
                langWrap.className = 'g-theme-wrap';
                langWrap.id = 'gLangPickerWrap';
                var langBtn = document.createElement('button');
                langBtn.type = 'button'; langBtn.className = 'g-icon-btn g-lang-btn'; langBtn.id = 'gLangPickerBtn';
                langBtn.setAttribute('aria-label', '切换界面语言');
                langBtn.setAttribute('aria-expanded', 'false');
                langBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg><span class="g-lang-code">中</span>';
                var langPop = document.createElement('div');
                langPop.className = 'g-theme-popover';
                langPop.setAttribute('role', 'menu');
                langPop.innerHTML = '<div class="g-theme-popover-title" data-i18n-key="lang_title">选择界面语言</div>' + window.SiteI18n.LANGS.map(function (m) {
                    return '<button type="button" class="g-theme-opt g-lang-opt" data-lang-id="' + esc(m.id) + '" role="menuitem"><span class="g-lang-badge">' + esc(m.short) + '</span><span>' + esc(m.name) + '</span><small>' + esc(m.desc) + '</small></button>';
                }).join('');
                langBtn.addEventListener('click', function (ev) {
                    ev.stopPropagation();
                    var open = !langPop.classList.contains('is-open');
                    popover.classList.remove('is-open');
                    pickerBtn.setAttribute('aria-expanded', 'false');
                    langPop.classList.toggle('is-open', open);
                    langBtn.setAttribute('aria-expanded', String(open));
                });
                langPop.addEventListener('click', function (ev) {
                    var opt = ev.target.closest && ev.target.closest('.g-lang-opt');
                    if (!opt) return;
                    window.SiteI18n.setLang(opt.dataset.langId, true);
                    langPop.classList.remove('is-open');
                    langBtn.setAttribute('aria-expanded', 'false');
                    toast(window.SiteI18n.t('lang_switched'), true);
                });
                document.addEventListener('click', function (ev) {
                    if (!langWrap.contains(ev.target)) {
                        langPop.classList.remove('is-open');
                        langBtn.setAttribute('aria-expanded', 'false');
                    }
                });
                langWrap.append(langBtn, langPop);
                tools.appendChild(langWrap);
                syncLangPicker();
            }

            var theme = document.createElement('button');
            theme.type = 'button'; theme.id = 'gTheme'; theme.className = 'g-icon-btn';
            theme.addEventListener('click', function () {
                var next = scheme() === 'dark' ? 'light' : 'dark';
                setScheme(next);
                toast(next === 'dark' ? '外观：深色' : '外观：浅色', true);
            });
            tools.appendChild(theme);
            inner.appendChild(tools);
            document.addEventListener('gappearance', function () { syncThemeButton(); syncThemePicker(); applyThemeBrandSetting(); });
            document.addEventListener('sitelangchange', function () {
                syncLangPicker();
                if (window.__globalSiteContent && isHome()) renderContact(window.__globalSiteContent.contact);
                placeHl(null, true);
            });
            syncThemeButton();
            syncThemePicker();
            window.addEventListener('resize', function () { placeHl(null, true); });
            // Move the bubble the moment a link is pressed, before the page arrives.
            document.addEventListener('click', function (e) {
                var link = e.target.closest && e.target.closest('.xh-nav-link');
                if (link && !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey) placeHl(link);
            }, true);
        }
        var search = document.getElementById('siteSearchToggle'), linksBox = $('.xh-nav-links', inner);
        if (search && linksBox && search.nextElementSibling !== linksBox) {
            search.removeAttribute('title');
            search.setAttribute('aria-label', '搜索全站（Ctrl / ⌘ + K）');
            var label = search.querySelector('span');
            if (label) label.textContent = '搜索';
            inner.insertBefore(search, linksBox);
        }
        navLiquid();
        var fav = $('.xh-nav-link[href="favorability.html"]', inner);
        if (fav && fav.textContent.trim() !== '好感度') { fav.textContent = '好感度'; fav.setAttribute('aria-label', '好感度查询'); }
        placeHl(null, !nav.placed);
    }
    function navLiquid() {
        var inner = $('.xh-top-nav-inner');
        if (!inner) return;
        var want = liquidOK && !mobileQuery.matches;
        if (want && !inner.__liquid) liquid(inner, { radius: 999, scale: 60, frost: 18, soften: 0.72, extra: 'saturate(1.7) brightness(1.1)' });
        else if (!want && inner.__liquid) inner.__liquid.destroy();
    }
    mobileQuery.addEventListener('change', navLiquid);
    function syncThemeButton() {
        var b = document.getElementById('gTheme');
        if (!b) return;
        var dark = scheme() === 'dark';
        b.innerHTML = icon(dark ? I.moon : I.sun, '');
        b.setAttribute('aria-label', '切换外观，当前：' + (dark ? '深色' : '浅色'));
        b.title = b.getAttribute('aria-label');
    }
    // The selection bubble stretches toward its target: the leading edge moves first.
    function placeHl(target, instant) {
        if (!nav.hl) return;
        var link = target || $('.xh-nav-link.is-active');
        if (!link || mobileQuery.matches) { nav.hl.classList.remove('is-on'); return; }
        var lx = link.offsetLeft, rx = lx + link.offsetWidth;
        if (instant || !nav.placed || reduced()) { nav.L.set(lx); nav.R.set(rx); nav.placed = true; }
        else if (lx > nav.L.x) { nav.R.config(0.3, 0.8).to(rx); nav.L.config(0.5, 0.9).to(lx); }
        else { nav.L.config(0.3, 0.8).to(lx); nav.R.config(0.5, 0.9).to(rx); }
        nav.hl.classList.add('is-on');
    }

    /* ------------------------------------------------------------ search: sliding selection bar */
    var srch = { box: null, idx: 0, hl: null, T: null, B: null, mo: null };
    function searchWatch() {
        var results = $('.site-search-results');
        if (!results || results === srch.box) return;
        srch.box = results;
        var hl = srch.hl = document.createElement('span');
        hl.className = 'g-search-hl';
        hl.setAttribute('aria-hidden', 'true');
        function paint() { hl.style.transform = 'translateY(' + srch.T.x.toFixed(2) + 'px)'; hl.style.height = Math.max(0, srch.B.x - srch.T.x).toFixed(2) + 'px'; }
        srch.T = new Spring({ from: 0, response: 0.36, damping: 0.86, eps: 0.2, onUpdate: paint });
        srch.B = new Spring({ from: 0, response: 0.36, damping: 0.86, eps: 0.2, onUpdate: paint });
        srch.mo = new MutationObserver(function () {
            if (hl.parentElement !== results) results.insertBefore(hl, results.firstChild);
            srch.idx = 0;
            searchPlace(true);
        });
        srch.mo.observe(results, { childList: true });
        results.insertBefore(hl, results.firstChild);
        results.addEventListener('pointermove', function (e) {
            var item = e.target.closest('.site-search-result');
            if (!item) return;
            var list = $$('.site-search-result', results), i = list.indexOf(item);
            if (i !== srch.idx) { srch.idx = i; searchPlace(false); }
        });
        searchPlace(true);
    }
    function searchPlace(instant) {
        if (!srch.box) return;
        var list = $$('.site-search-result', srch.box);
        if (!list.length) { srch.hl.classList.remove('is-on'); return; }
        srch.idx = clamp(srch.idx, 0, list.length - 1);
        var item = list[srch.idx], top = item.offsetTop, bottom = top + item.offsetHeight;
        list.forEach(function (el, i) { el.classList.toggle('is-current', i === srch.idx); });
        if (instant || reduced()) { srch.T.set(top); srch.B.set(bottom); }
        else if (top > srch.T.x) { srch.B.config(0.26, 0.8).to(bottom); srch.T.config(0.44, 0.9).to(top); }
        else { srch.T.config(0.26, 0.8).to(top); srch.B.config(0.44, 0.9).to(bottom); }
        srch.hl.classList.add('is-on');
        if (!instant) item.scrollIntoView({ block: 'nearest' });
    }
    function searchKeys(e) {
        var input = e.target;
        if (!input || !input.closest || !input.closest('.site-search-input')) return;
        searchWatch();
        var list = srch.box ? $$('.site-search-result', srch.box) : [];
        if (!list.length) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); srch.idx += e.key === 'ArrowDown' ? 1 : -1; searchPlace(false); }
        else if (e.key === 'Enter') { e.preventDefault(); list[clamp(srch.idx, 0, list.length - 1)].click(); }
    }

    /* ------------------------------------------------------------ reveal on scroll */
    var revealIO = null;
    function reveal(scope) {
        var nodes = $$('[data-g-reveal]:not(.is-in)', scope);
        if (!('IntersectionObserver' in window)) { nodes.forEach(function (n) { n.classList.add('is-in'); }); return; }
        if (!revealIO) {
            revealIO = new IntersectionObserver(function (entries) {
                entries.forEach(function (entry) {
                    if (!entry.isIntersecting) return;
                    entry.target.classList.add('is-in');
                    revealIO.unobserve(entry.target);
                });
            }, { rootMargin: '0px 0px -6% 0px', threshold: 0.01 });
        }
        nodes.forEach(function (n) { revealIO.observe(n); });
    }
    function splitTitle(node) {
        if (!node || node.dataset.gSplit || node.children.length) return;
        var text = node.textContent.trim();
        if (!text) return;
        node.dataset.gSplit = '1';
        node.setAttribute('aria-label', text);
        node.innerHTML = '<span aria-hidden="true">' + Array.from(text).map(function (ch, i) { return '<span class="g-ch" style="--i:' + i + '">' + (ch === ' ' ? '&nbsp;' : esc(ch)) + '</span>'; }).join('') + '</span>';
    }

    /* ------------------------------------------------------------ copy */
    function copyText(text, label) {
        function done() { toast('已复制' + (label ? ' ' + label : ''), true); }
        function fallback() {
            var area = document.createElement('textarea');
            area.value = text; area.setAttribute('readonly', ''); area.style.cssText = 'position:fixed;left:-9999px;top:0';
            document.body.appendChild(area); area.select();
            try { document.execCommand('copy'); done(); } catch (e) { toast('复制失败，请手动选择'); }
            area.remove();
        }
        if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, fallback); else fallback();
    }

    /* ============================================================ HOME */
    var home = { alive: false, cleanups: [] };
    function on(target, type, fn, opts) { target.addEventListener(type, fn, opts); home.cleanups.push(function () { target.removeEventListener(type, fn, opts); }); }
    function stopHome() { home.alive = false; home.cleanups.splice(0).forEach(function (fn) { try { fn(); } catch (e) {} }); }

    function heroTitle() {
        var title = $('#gTitle');
        if (!title || title.dataset.gSplit) return;
        var text = title.getAttribute('data-text') || title.textContent.trim();
        title.dataset.gSplit = '1';
        title.setAttribute('aria-label', text);
        title.innerHTML = '<span class="g-title-text" aria-hidden="true">' + Array.from(text).map(function (ch, i) {
            return '<span class="g-ch" style="--i:' + i + '">' + esc(ch) + '</span>';
        }).join('') + '</span>';
    }

    /* 关于我 is free text typed in the admin. It is laid out from its own shape, with nothing to
     * mark up: blank lines split it into sections; a short first line without punctuation is the
     * section's label; a line of short items joined by "/" (or 、 |) is a row of tags; every other
     * line stays a paragraph. Text that fits none of this simply shows as paragraphs. */
    function introTags(line) {
        if (line.length > 48 || /https?:|[，。！？!?；;：:]/.test(line)) return null;
        var parts = line.split(/\s*[\/|｜、]\s*/);
        if (parts.length < 2 || parts.length > 8) return null;
        for (var i = 0; i < parts.length; i++) if (!parts[i] || Array.from(parts[i]).length > 10 || /^[\d.\-]+$/.test(parts[i])) return null;
        return parts;
    }
    function renderIntro(text) {
        var box = $('#gIntro');
        if (!box) return;
        var blocks = [[]];
        String(text || '').replace(/\r/g, '').split('\n').forEach(function (line) {
            line = line.trim();
            if (line) blocks[blocks.length - 1].push(line);
            else if (blocks[blocks.length - 1].length) blocks.push([]);
        });
        blocks = blocks.filter(function (b) { return b.length; });
        if (!blocks.length) blocks = [['这个人很神秘，什么都没写。']];
        var n = 0;
        function delay() { return ' style="--i:' + Math.min(n++, 24) + '"'; }
        box.innerHTML = blocks.map(function (block) {
            var html = '', start = 0, first = block[0];
            if (block.length > 1 && Array.from(first).length <= 10 && !/[，。！？!?,.；;：:\/|｜、]/.test(first)) {
                html += '<h3 class="g-about-label"' + delay() + '>' + esc(first) + '</h3>';
                start = 1;
            }
            for (var i = start; i < block.length; i++) {
                var tags = introTags(block[i]);
                html += tags
                    ? '<p class="g-about-tags"' + delay() + '>' + tags.map(function (t) { return '<span class="g-tag">' + esc(t) + '</span>'; }).join('') + '</p>'
                    : '<p' + delay() + '>' + esc(block[i]) + '</p>';
            }
            return '<section class="g-about-block">' + html + '</section>';
        }).join('');
    }
    function formatBioInline(line) {
        var re = /(\*\*[^*]+?\*\*|==[^=]+?==|\[[^\]\n]+\]\([^\s)]+\)|https?:\/\/[^\s<>"'\u3000]+)/g;
        var out = '';
        var last = 0;
        var m;
        var trailRe = /[.,;:!?)\]\}，。；！？）】》]+$/;
        var relRe = /^(?:\/)?[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*(?:[?#][^\s]*)?$/;
        while ((m = re.exec(line)) !== null) {
            if (m.index > last) out += esc(line.slice(last, m.index));
            var tok = m[0];
            if (tok.indexOf('**') === 0) {
                out += '<strong>' + esc(tok.slice(2, -2)) + '</strong>';
            } else if (tok.indexOf('==') === 0) {
                out += '<mark class="g-bio-hl">' + esc(tok.slice(2, -2)) + '</mark>';
            } else if (tok.charAt(0) === '[') {
                var sep = tok.indexOf('](');
                var label = tok.slice(1, sep);
                var rawUrl = tok.slice(sep + 2, -1).trim();
                if (/^https?:\/\//i.test(rawUrl)) {
                    var u1 = safeUrl(rawUrl, false);
                    out += u1 ? '<a href="' + esc(u1) + '" target="_blank" rel="noopener noreferrer">' + esc(label) + '</a>' : esc(tok);
                } else if (relRe.test(rawUrl) && rawUrl.indexOf('..') === -1 && safeUrl(rawUrl, false)) {
                    out += '<a href="' + esc(rawUrl) + '">' + esc(label) + '</a>';
                } else {
                    out += esc(tok);
                }
            } else {
                var clean = tok.replace(trailRe, '');
                var trailing = tok.slice(clean.length);
                var u2 = safeUrl(clean, false);
                out += (u2 ? '<a href="' + esc(u2) + '" target="_blank" rel="noopener noreferrer">' + esc(clean) + '</a>' : esc(clean)) + esc(trailing);
            }
            last = m.index + tok.length;
        }
        if (last < line.length) out += esc(line.slice(last));
        return out;
    }
    function formatBioParagraphs(text) {
        var lines = String(text || '').replace(/\r/g, '').split('\n');
        var html = lines.map(function (l) { return l.trim(); }).filter(Boolean)
            .map(function (l) { return '<p>' + formatBioInline(l) + '</p>'; }).join('');
        return html || '<p></p>';
    }
    function renderIntroBlocks(blocks, fallbackText) {
        var box = $('#gIntro');
        if (!box) return;
        var active = Array.isArray(blocks) ? blocks.filter(function (b) { return b && b.enabled !== false; }) : [];
        if (!active.length) {
            box.classList.remove('g-bio-blocks');
            renderIntro(fallbackText);
            return;
        }
        box.classList.add('g-bio-blocks');
        box.innerHTML = active.map(function (b) {
            var titleHtml = b.title ? '<h3 class="g-bio-title">' + esc(b.title) + '</h3>' : '';
            var body = '';
            if (b.type === 'text') {
                body = '<div class="g-bio-text">' + formatBioParagraphs(b.content) + '</div>';
            } else if (b.type === 'tags') {
                var tone = ['accent', 'blue', 'green', 'amber', 'neutral'].indexOf(b.tone) !== -1 ? b.tone : 'accent';
                var items = Array.isArray(b.items) ? b.items : [];
                body = '<div class="g-bio-tags">' + items.map(function (t) {
                    return '<span class="g-bio-tag tone-' + tone + '">' + esc(t) + '</span>';
                }).join('') + '</div>';
            } else if (b.type === 'kv') {
                var kvs = Array.isArray(b.items) ? b.items : [];
                body = '<div class="g-bio-kv">' + kvs.map(function (kv) {
                    return '<div class="g-bio-kv-item"><small>' + esc(kv.label || '') + '</small><b>' + esc(kv.value || '') + '</b></div>';
                }).join('') + '</div>';
            } else if (b.type === 'quote') {
                body = '<blockquote class="g-bio-quote"><p>' + esc(b.content || '') + '</p>' +
                    (b.author ? '<footer>— ' + esc(b.author) + '</footer>' : '') + '</blockquote>';
            } else if (b.type === 'stats') {
                var sts = Array.isArray(b.items) ? b.items : [];
                body = '<div class="g-bio-stats">' + sts.map(function (st) {
                    var pct = typeof st.percent === 'number' ? clamp(st.percent, 0, 100) : null;
                    return '<div class="g-bio-stat"><div class="g-bio-stat-head"><span>' + esc(st.label || '') + '</span><strong>' + esc(st.value || '') + '</strong></div>' +
                        (pct !== null ? '<div class="g-bio-bar"><i style="width:' + pct + '%"></i></div>' : '') + '</div>';
                }).join('') + '</div>';
            } else if (b.type === 'callout') {
                var cTone = ['accent', 'info', 'warn'].indexOf(b.tone) !== -1 ? b.tone : 'accent';
                var ico = cTone === 'warn' ? '⚠️' : (cTone === 'info' ? '💡' : '✨');
                body = '<div class="g-bio-callout tone-' + cTone + '"><span class="g-bio-callout-ico" aria-hidden="true">' + ico + '</span>' +
                    '<div class="g-bio-callout-body">' + (b.title ? '<strong>' + esc(b.title) + '</strong>' : '') + formatBioParagraphs(b.content) + '</div></div>';
                titleHtml = '';
            }
            if (!body) return '';
            return '<section class="g-bio-block">' + titleHtml + body + '</section>';
        }).join('');
    }
    var homePostsLoaded = false;
    function loadHomePosts() {
        var box = $('#gHomePosts'), card = $('#gHomePostsCard');
        if (!box || !card) return;
        if (!isBlockEnabled('posts')) { card.hidden = true; return; }
        if (homePostsLoaded) return;
        homePostsLoaded = true;
        getJson('admin/public-content.php?action=posts&summary=1&limit=4').then(function (res) {
            if (!home.alive) return;
            var posts = res && res.success && Array.isArray(res.data) ? res.data : [];
            if (!posts.length || !isBlockEnabled('posts')) { card.hidden = true; return; }
            posts.sort(function (a, b) {
                if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
                return (Date.parse(String(b.created_at || '').replace(' ', 'T')) || 0) - (Date.parse(String(a.created_at || '').replace(' ', 'T')) || 0);
            });
            window.__lhPostsCache = posts;
            box.innerHTML = posts.slice(0, 4).map(function (p) {
                var cat = p.category || (p.post_type === 'moment' ? '轻动态' : p.post_type === 'note' ? '笔记' : '文章');
                var sub = p.subtitle || String(p.content || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
                return '<button type="button" class="g-home-post-item" data-home-post-id="' + esc(p.id) + '">' +
                    '<div class="g-home-post-top"><span class="g-home-post-cat">' + esc(cat) + '</span><span>' + esc(String(p.created_at || '').slice(0, 10)) + '</span></div>' +
                    '<b>' + esc(p.title || '无标题') + '</b>' +
                    (sub ? '<p>' + esc(sub) + '</p>' : '') +
                    '</button>';
            }).join('');
            $$('[data-home-post-id]', box).forEach(function (btn) {
                btn.addEventListener('click', function () {
                    var pid = btn.getAttribute('data-home-post-id');
                    var found = posts.find(function (x) { return String(x.id) === String(pid); });
                    if (found && window.PostTools && window.PostTools.open) {
                        window.PostTools.open(found);
                    } else {
                        var entry = window.__lhDemoMockInstalled ? 'post.html' : 'post.php';
                        location.href = entry + '?id=' + encodeURIComponent(pid);
                    }
                });
            });
            card.hidden = false;
            reveal();
        }).catch(function () { if (card) card.hidden = true; });
    }
    function applyHomeLayout() {
        var grid = $('.g-grid');
        if (!grid) return;
        var list = (settings && Array.isArray(settings.home_layout) && settings.home_layout.length)
            ? settings.home_layout
            : [
                { id: 'about', enabled: true, span: 2, title: '关于我' },
                { id: 'vrc', enabled: true, span: 1, title: 'VRChat' },
                { id: 'photos', enabled: true, span: 3, title: '照片' },
                { id: 'posts', enabled: false, span: 3, title: '最新动态' },
                { id: 'links', enabled: true, span: 1, title: '在别处找到我' },
                { id: 'contact', enabled: true, span: 2, title: '联系我' }
            ];
        list.forEach(function (item, idx) {
            if (!item || !item.id) return;
            var card = $('[data-home-block="' + item.id + '"]', grid);
            if (!card) return;
            card.style.order = String(idx + 1);
            if (item.span === 1 || item.span === 2 || item.span === 3) {
                card.setAttribute('data-span', String(item.span));
            }
            var h2 = $('.g-card-head h2', card);
            if (h2 && item.title) h2.textContent = item.title;
            var on = isBlockEnabled(item.id);
            if (item.id === 'about' || item.id === 'contact' || item.id === 'vrc') {
                card.hidden = !on;
            } else if (!on) {
                card.hidden = true;
            }
        });
        if (isBlockEnabled('posts')) loadHomePosts();
    }
    function renderLinks(projects) {
        var list = $('#gLinks');
        if (!list) return;
        var ms = (settings && settings.module_switches && typeof settings.module_switches === 'object') ? settings.module_switches : {};
        if (ms.friends === false) {
            var cardOff = list.closest('.g-card');
            if (cardOff) cardOff.hidden = true;
            list.innerHTML = '';
            return;
        }
        var items = (Array.isArray(projects) ? projects : []).filter(function (item) {
            return item && item.enabled !== false;
        }).map(function (item) {
            var href = safeUrl(item && item.link);
            if (!href) return '';
            var platform = String(item.icon || '').toLowerCase();
            if (!platform || platform === 'auto' || !PLATFORM[platform]) platform = inferPlatform(href);
            var p = PLATFORM[platform] || PLATFORM.link, host = '';
            try { host = new URL(href).hostname.replace(/^www\./, ''); } catch (e) {}
            return '<li><a class="g-link" data-platform="' + esc(platform) + '" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' +
                '<span class="g-link-icon" style="' + (p[0] ? '--brand:' + p[0] : '') + '">' + icon(p[1], '') + '</span>' +
                '<div><b>' + esc(item.title || host) + '</b><small>' + esc(item.desc || host) + '</small></div>' + icon(I.arrow, 'g-ico g-go') + '</a></li>';
        }).filter(Boolean);
        var card = list.closest('.g-card');
        if (card) card.hidden = !items.length || !isBlockEnabled('links');
        list.innerHTML = items.join('');
    }
    function renderContact(contact) {
        var box = $('#gContact');
        if (!box) return;
        contact = contact || {};
        var tr = function (k, fb) { return window.SiteI18n ? window.SiteI18n.t(k, fb) : fb; };
        var rows = [];
        function row(path, label, value, action, color) { rows.push('<div class="g-contact-row"><span class="g-contact-ico" style="--c:' + color + '">' + icon(path, '') + '</span><div><small>' + esc(label) + '</small><b>' + value + '</b></div>' + (action || '') + '</div>'); }
        function copyBtn(value, label) { return '<button class="g-mini" type="button" data-copy="' + esc(value) + '" data-copy-label="' + esc(label) + '">' + esc(tr('copy', '复制')) + '</button>'; }
        if (contact.show_qq !== false && contact.qq) row(I.qq, 'QQ', esc(contact.qq), copyBtn(contact.qq, 'QQ'), 'linear-gradient(180deg,#4fc8ff,#12a3f0)');
        if (contact.show_email !== false && contact.email) row(I.mail, tr('email', '邮箱'), esc(contact.email), copyBtn(contact.email, tr('email', '邮箱')), 'linear-gradient(180deg,#7aa7ff,#4c6cf5)');
        if (contact.show_wechat !== false && contact.wechat) row(I.wechat, tr('wechat', '微信'), esc(contact.wechat), /不告诉|保密|私聊/.test(contact.wechat) ? '' : copyBtn(contact.wechat, tr('wechat', '微信')), 'linear-gradient(180deg,#3fdc7d,#07b55a)');
        if (contact.show_github !== false && contact.github) {
            var gh = /^https?:/i.test(contact.github) ? safeUrl(contact.github) : 'https://github.com/' + encodeURIComponent(String(contact.github).replace(/^@/, ''));
            if (gh) row(I.github, 'GitHub', esc(String(contact.github).replace(/^https?:\/\/(www\.)?github\.com\//i, '')), '<a class="g-mini" href="' + esc(gh) + '" target="_blank" rel="noopener noreferrer">' + esc(tr('open', '打开')) + '</a>', 'linear-gradient(180deg,#4a4f57,#24292f)');
        }
        var ms = (settings && settings.module_switches && typeof settings.module_switches === 'object') ? settings.module_switches : {};
        if (ms.community !== false) {
            rows.push('<div class="g-contact-cta"><span>' + esc(tr('wall_cta_hint', '想说点什么？留言墙每条我都会看。')) + '</span><a class="g-btn g-btn-primary g-btn-sm" href="community.html" data-global-navigation>' + esc(tr('go_wall', '去留言墙')) + '</a></div>');
        }
        box.innerHTML = rows.join('');
    }
    function renderContent(c) {
        if (!c || !home.alive) return;
        takeSettings(c);
        var avatar = c.avatar && safeUrl(c.avatar, true);
        if (avatar) { var img = $('#gAvatar'); if (img && img.src !== avatar) img.src = avatar; }
        renderIntroBlocks(c.intro_blocks, c.intro);
        renderLinks(c.projects);
        renderContact(c.contact);
        applyHomeLayout();
        var ribbon = $('#gRibbon'), ann = c.announcement || {};
        if (ribbon) {
            ribbon.hidden = !(ann.enabled && ann.text);
            $('#gRibbonText').textContent = ann.text || '';
            var link = safeUrl(ann.link);
            if (link) ribbon.href = link; else ribbon.removeAttribute('href');
        }
        reveal();
    }

    // Numbers roll up to their value, like a counter.
    function rollTime(el, seconds) {
        if (!el) return;
        seconds = Math.max(0, Number(seconds) || 0);
        var to = Math.floor(seconds / 60), from = Number(el.dataset.mins || 0);
        el.dataset.mins = String(to);
        function show(m) {
            var h = Math.floor(m / 60), mm = m % 60;
            el.innerHTML = seconds < 60 ? (seconds > 0 ? '不到 1<span>分钟</span>' : '—') : (h ? h + '<span>小时</span>' + mm + '<span>分</span>' : mm + '<span>分钟</span>');
        }
        if (reduced() || from === to) { show(to); return; }
        var start = performance.now(), dur = 900;
        (function frame(now) {
            var k = clamp((now - start) / dur, 0, 1), e = 1 - Math.pow(1 - k, 3);
            show(Math.round(from + (to - from) * e));
            if (k < 1 && el.isConnected) requestAnimationFrame(frame);
        })(start);
    }
    function fmtDurationShort(seconds) {
        seconds = Math.max(0, Number(seconds) || 0);
        if (seconds < 60) return seconds > 0 ? '不到 1 分钟' : '0 分钟';
        var m = Math.floor(seconds / 60), h = Math.floor(m / 60), mm = m % 60;
        return h ? h + ' 小时' + (mm ? ' ' + mm + ' 分' : '') : mm + ' 分钟';
    }
    function openVrcModal(d) {
        if (!d || !d.configured || !d.available || !d.profile) return;
        var st = vrcState(d), p = d.profile || {}, disp = d.display || {};
        var displayLabel = vrcDisplayLabel(st, disp);
        var usedCustom = displayLabel !== st.label;
        if (disp.show_profile_card === false && disp.show_heatmap === false) return;
        var existing = $('#gVrcModal');
        if (existing) existing.remove();

        var back = document.activeElement;
        var box = document.createElement('div');
        box.id = 'gVrcModal';
        box.className = 'g-confirm g-vrc-modal';
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        box.setAttribute('aria-labelledby', 'gVrcModalTitle');

        var coverHtml = (disp.show_profile_card !== false && p.cover_url && safeUrl(p.cover_url, true))
            ? '<div class="g-vrc-cover"><img src="' + esc(p.cover_url) + '" alt=""></div>'
            : '';
        var avatar = (p.avatar_url && safeUrl(p.avatar_url, true)) || site.avatar;
        var badgesHtml = (disp.show_profile_card !== false && Array.isArray(p.badges) && p.badges.length)
            ? '<div class="g-vrc-sec"><h4>徽章</h4><div class="g-vrc-chips">' + p.badges.map(function (b) {
                return '<span class="g-vrc-chip"><img src="' + esc(b.image) + '" alt="">' + esc(b.name) + '</span>';
            }).join('') + '</div></div>'
            : '';
        var groupsHtml = (disp.show_profile_card !== false && Array.isArray(p.groups) && p.groups.length)
            ? '<div class="g-vrc-sec"><h4>代表群组</h4><div class="g-vrc-chips">' + p.groups.map(function (g) {
                return '<span class="g-vrc-chip"><img src="' + esc(g.icon) + '" alt="">' + esc(g.name) + '</span>';
            }).join('') + '</div></div>'
            : '';
        var bioHtml = (disp.show_profile_card !== false && p.bio)
            ? '<div class="g-vrc-sec"><h4>个人签名</h4><p class="g-vrc-bio">' + esc(p.bio) + '</p></div>'
            : '';

        var heatHtml = '';
        if (disp.show_heatmap !== false && Array.isArray(d.heatmap) && d.heatmap.length) {
            var cells = d.heatmap.map(function (day) {
                var sec = Number(day.seconds) || 0;
                var lvl = sec <= 0 ? 0 : sec < 3600 ? 1 : sec < 10800 ? 2 : sec < 21600 ? 3 : 4;
                return '<span class="g-heat-cell lv-' + lvl + '" title="' + esc(day.date + ' · ' + fmtDurationShort(sec)) + '"></span>';
            }).join('');
            var worldsHtml = Array.isArray(d.top_worlds) && d.top_worlds.length
                ? '<ul class="g-vrc-worlds">' + d.top_worlds.map(function (w, i) {
                    return '<li><span><b>#' + (i + 1) + '</b> ' + esc(w.name) + '</span><small>' + esc(w.visits + ' 次 · ' + fmtDurationShort(w.seconds)) + '</small></li>';
                }).join('') + '</ul>'
                : '<p class="g-vrc-empty">暂无公开世界足迹统计</p>';
            heatHtml = '<div class="g-vrc-sec"><div class="g-vrc-sec-head"><h4>近 30 天在线热力图</h4><small>近 7 天累计 ' + esc(fmtDurationShort(d.week_seconds)) + '</small></div>' +
                '<div class="g-vrc-heatmap">' + cells + '</div></div>' +
                '<div class="g-vrc-sec"><h4>常去公开世界 Top 3</h4>' + worldsHtml + '</div>';
        }

        box.innerHTML =
            '<div class="g-confirm-card g-vrc-dialog g-glass">' +
                coverHtml +
                '<button type="button" class="g-vrc-close" aria-label="关闭名片">×</button>' +
                '<div class="g-vrc-head">' +
                    '<img class="g-vrc-avatar" src="' + esc(avatar) + '" alt="">' +
                    '<div class="g-vrc-title">' +
                        '<h3 id="gVrcModalTitle">' + esc(p.display_name || 'VRChat 玩家') + '</h3>' +
                        '<div class="g-vrc-sub">' +
                            '<span class="g-vrc-pill" data-state="' + esc(st.key) + '"><span class="g-dot"></span>' + esc(displayLabel) + '</span>' +
                            (p.pronouns ? '<span>' + esc(p.pronouns) + '</span>' : '') +
                            (p.joined_date ? '<span>加入于 ' + esc(p.joined_date) + '</span>' : '') +
                        '</div>' +
                    '</div>' +
                '</div>' +
                (!usedCustom && disp.show_status_desc !== false && st.desc ? '<p class="g-vrc-status-line">“' + esc(st.desc) + '”</p>' : '') +
                bioHtml + badgesHtml + groupsHtml + heatHtml +
            '</div>';
        document.body.appendChild(box);
        void box.offsetWidth;
        box.classList.add('is-open');
        function close() {
            document.removeEventListener('keydown', onKey, true);
            box.classList.remove('is-open');
            setTimeout(function () { box.remove(); }, 240);
            if (back && back.focus) back.focus({ preventScroll: true });
        }
        function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }
        document.addEventListener('keydown', onKey, true);
        box.addEventListener('click', function (e) {
            if (e.target.closest('.g-vrc-close') || !e.target.closest('.g-vrc-dialog')) close();
        });
        $('.g-vrc-close', box).focus({ preventScroll: true });
    }

    function renderVrcHome(d) {
        var pubOff = !isBlockEnabled('vrc');
        var st = vrcState(d), p = d && d.profile || {}, disp = (d && d.display) || {};
        var displayLabel = vrcDisplayLabel(st, disp);
        var usedCustom = displayLabel !== st.label;
        var me = $('#gMeStatus');
        var joinGlow = !pubOff && st.key === 'join-me' && disp.join_me_glow !== false;
        var mePill = $('.g-me');
        if (mePill) mePill.classList.toggle('is-join-me', joinGlow);
        if (me) {
            me.hidden = pubOff;
            if (!pubOff) {
                me.setAttribute('data-state', st.key);
                var worldText = (disp.show_world !== false && st.world) ? ' <em>· ' + esc(st.world) + '</em>' : '';
                $('#gMeText').innerHTML = st.key === 'unknown' ? 'VRChat 暂时连不上' : 'VRChat ' + esc(displayLabel) + worldText;
            }
        }
        var card = $('#gStatus');
        if (!card) return;
        card.hidden = pubOff;
        if (pubOff) return;

        card.setAttribute('data-state', st.key);
        card.setAttribute('data-sync', st.sync);
        card.classList.toggle('is-join-me', joinGlow);
        var live = $('.g-live', card);
        if (live) live.textContent = vrcSyncText(d, st);
        var stateEl = $('#gState');
        stateEl.textContent = displayLabel;
        var stateWrap = $('.g-status-state', card);
        if (stateWrap) stateWrap.classList.toggle('is-long', Array.from(displayLabel).length > 6);

        var showDur = disp.show_duration !== false;
        var away = !showDur || st.key === 'offline' || st.key === 'unknown', today = vrcToday(d);
        card.classList.toggle('is-away', away);
        var mins = Math.floor((Number(today) || 0) / 60);
        var played = mins >= 60 ? Math.floor(mins / 60) + ' 小时' + (mins % 60 ? ' ' + (mins % 60) + ' 分' : '') : mins + ' 分钟';
        var descText = (!usedCustom && disp.show_status_desc !== false && st.desc)
            ? '“' + st.desc + '”'
            : (joinGlow && !usedCustom)
                ? '欢迎来找我玩！'
                : (st.key === 'offline' && showDur ? (mins >= 1 ? '今天玩了 ' + played : '现在不在 VRChat 里') : '');
        $('#gDesc').textContent = descText;
        rollTime($('#gToday'), showDur ? today : 0);
        rollTime($('#gSession'), (!showDur || st.sync === 'stale') ? 0 : p.session_seconds);
        var world = $('#gWorldTag'), group = $('#gGroupTag'), groupName = (disp.show_profile_card !== false && p.groups && p.groups[0] && p.groups[0].name) || '';
        world.hidden = !(disp.show_world !== false && st.world); $('#gWorld').textContent = st.world || '';
        group.hidden = !groupName; $('#gGroup').textContent = groupName;

        var canOpenDetail = !!(d && d.configured && d.available && (disp.show_profile_card !== false || disp.show_heatmap !== false));
        card.classList.toggle('is-clickable', canOpenDetail);
        if (canOpenDetail) {
            card.setAttribute('role', 'button');
            card.tabIndex = 0;
            card.setAttribute('aria-label', '点击查看 VRChat 完整名片与近 30 天足迹');
        } else {
            card.removeAttribute('role');
            card.removeAttribute('tabindex');
            card.removeAttribute('aria-label');
        }
        var moreTip = $('.g-vrc-more-hint', card);
        if (canOpenDetail && !moreTip) {
            card.insertAdjacentHTML('beforeend', '<div class="g-vrc-more-hint">点击查看名片与近 30 天足迹 ↗</div>');
        } else if (!canOpenDetail && moreTip) {
            moreTip.remove();
        }
        if (!card.dataset.vrcClickReady) {
            card.dataset.vrcClickReady = '1';
            card.addEventListener('click', function () {
                if (card.classList.contains('is-clickable') && vrc.data) openVrcModal(vrc.data);
            });
            card.addEventListener('keydown', function (e) {
                if ((e.key === 'Enter' || e.key === ' ') && card.classList.contains('is-clickable') && vrc.data) {
                    e.preventDefault();
                    openVrcModal(vrc.data);
                }
            });
        }
    }

    /* Photo strip: drag with the mouse, flick to throw, settle on a photo */
    function photoStrip() {
        var strip = $('#gStrip');
        if (!strip) return;
        var card = strip.closest('.g-card');
        var drag = null, suppress = false;
        var spring = new Spring({ from: 0, response: 0.5, damping: 1, eps: 0.5, onUpdate: function (v) { strip.scrollLeft = v; } });
        home.cleanups.push(function () { spring.stop(); });
        function stops() { return $$('.g-shot', strip).map(function (s) { return s.offsetLeft - strip.offsetLeft - 6; }); }
        function settle(target, velocity) {
            var max = strip.scrollWidth - strip.clientWidth;
            var list = stops(), best = clamp(target, 0, max);
            list.forEach(function (s) { if (Math.abs(s - target) < Math.abs(best - target)) best = s; });
            best = clamp(best, 0, max);
            strip.classList.add('is-dragging');
            spring.x = strip.scrollLeft;
            spring.to(best, velocity, function () { strip.classList.remove('is-dragging'); });
        }
        // 照片轮播「每张停留」: the strip moves on by itself and holds off while someone is using it.
        var autoTimer = 0, holdUntil = 0;
        home.cleanups.push(function () { clearTimeout(autoTimer); });
        function autoAdvance(seconds) {
            var every = clamp(Number(seconds) || 6, 3, 30) * 1000;
            function hold() { holdUntil = performance.now() + every * 2; }
            function tick() {
                autoTimer = setTimeout(tick, every);
                if (!home.alive || reduced() || document.hidden || drag || performance.now() < holdUntil || strip.matches(':hover, :focus-within')) return;
                var r = strip.getBoundingClientRect();
                if (r.bottom < 0 || r.top > window.innerHeight) return;
                var max = strip.scrollWidth - strip.clientWidth;
                if (max <= 4) return;
                var step = (($('.g-shot', strip) || {}).offsetWidth || 220) + 14;
                settle(strip.scrollLeft >= max - 4 ? 0 : strip.scrollLeft + step, 0);
            }
            clearTimeout(autoTimer);
            autoTimer = setTimeout(tick, every);
            ['pointerdown', 'wheel', 'touchstart', 'keydown'].forEach(function (t) { on(strip, t, hold, { passive: true }); });
            $$('[data-strip]', card).forEach(function (btn) { on(btn, 'click', hold); });
        }
        on(strip, 'pointerdown', function (e) {
            if (e.pointerType !== 'mouse' || e.button !== 0) return;
            spring.stop();
            drag = { x0: e.clientX, s0: strip.scrollLeft, live: false, id: e.pointerId, track: new Tracker() };
            drag.track.add(e.clientX, 0);
        });
        on(strip, 'pointermove', function (e) {
            if (!drag || e.pointerId !== drag.id) return;
            var dx = e.clientX - drag.x0;
            if (!drag.live) { if (Math.abs(dx) < 6) return; drag.live = true; strip.classList.add('is-dragging'); try { strip.setPointerCapture(e.pointerId); } catch (err) {} }
            drag.track.add(e.clientX, 0);
            strip.scrollLeft = drag.s0 - dx;
        });
        function end(e) {
            if (!drag || e.pointerId !== drag.id) return;
            var d = drag; drag = null;
            if (!d.live) return;
            suppress = true; setTimeout(function () { suppress = false; }, 0);
            var v = -d.track.velocity().x;
            settle(strip.scrollLeft + project(v), v);
        }
        on(strip, 'pointerup', end);
        on(strip, 'pointercancel', end);
        on(strip, 'click', function (e) { if (suppress) { e.preventDefault(); e.stopPropagation(); } }, true);
        on(strip, 'dragstart', function (e) { e.preventDefault(); });
        $$('[data-strip]', card).forEach(function (btn) {
            on(btn, 'click', function () {
                var step = (($('.g-shot', strip) || {}).offsetWidth || 220) + 14;
                settle(strip.scrollLeft + Number(btn.dataset.strip) * step * 2, 0);
            });
        });
        function pick(photo) {
            var need = 260 * Math.min(window.devicePixelRatio || 1, 2);
            var thumb = photo.thumbnail && photo.thumbnail !== photo.url ? photo.thumbnail : (window.PhotoThumbnails || {})[photo.url];
            if (thumb && need <= 1000 && safeUrl(thumb, true)) return thumb;
            return photo.preview_url || photo.url;
        }
        function meaningful(caption) { caption = String(caption || '').trim(); return caption && !/^(photo_[a-f0-9]+|[a-f0-9]{24,}|\d{8,})$/i.test(caption) ? caption : ''; }
        getJson('admin/public-content.php?action=carousel').then(function (result) {
            if (!home.alive) return;
            var data = result && result.data || {};
            var photos = (Array.isArray(data.photos) ? data.photos : []).filter(function (p) { return p && safeUrl(p.url, true) && /^photowall\.html\?album=/.test(p.link); });
            if (!isBlockEnabled('photos') || !data.enabled || !photos.length) { card.hidden = true; return; }
            card.hidden = false;
            if (data.order === 'random') for (var i = photos.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = photos[i]; photos[i] = photos[j]; photos[j] = t; }
            strip.innerHTML = photos.slice(0, 16).map(function (p) {
                var label = meaningful(p.caption) || p.node_title || p.album_title || '照片';
                return '<a class="g-shot" href="' + esc(p.link) + '" data-global-navigation draggable="false" aria-label="在照片墙查看：' + esc(label) + '">' +
                    '<img src="' + esc(pick(p)) + '" alt="" loading="lazy" decoding="async" draggable="false"><figcaption>' + esc(label) + '</figcaption></a>';
            }).join('');
            autoAdvance(data.interval);
        }).catch(function () {
            if (home.alive) strip.innerHTML = '<p class="g-empty">照片暂时读不到，可以直接去照片墙看看。</p>';
        });
    }

    var siteCallsDone = false;
    function siteCalls() {
        if (siteCallsDone) return;
        siteCallsDone = true;
        fetch('admin/api.php?action=track_visit', { method: 'POST', credentials: 'same-origin' }).catch(function () {});
    }
    function homeInit() {
        if (!isHome()) return;
        stopHome();
        home.alive = true;
        homePostsLoaded = false;
        applyHeroSetting();
        applyHomeLayout();
        heroTitle();
        liquid($('.g-me'), { radius: 999 });
        $$('.g-actions .g-btn:not(.g-btn-primary)').forEach(function (b) { liquid(b, { radius: 999 }); });
        photoStrip();
        contentPromise().then(renderContent).catch(function () { renderIntro(''); });
        if (vrc.data !== undefined) renderVrcHome(vrc.data);
        siteCalls();
        reveal();
    }

    /* ------------------------------------------------------------ page transitions */
    // The old page blurs out, the new one floats in. The nav and player are never
    // snapshotted, so their glass keeps refracting and the selection bubble keeps moving.
    function transition(swap) {
        var cur = document.querySelector('.page-shell, .container');
        if (!cur || reduced()) { swap(); return Promise.resolve(); }
        cur.classList.add('g-leave');
        return new Promise(function (resolve, reject) {
            setTimeout(function () {
                queueBuild();
                try { swap(); } catch (e) { cur.classList.remove('g-leave'); endIntro(); reject(e); return; }
                cur.classList.remove('g-leave');
                resolve();
            }, 170);
        });
    }

    /* ------------------------------------------------------------ build-up intro (every page load)
     * The page is assembled live, like a shared design file: named cursors drag small
     * pieces in from off-screen, draw frames for panels (a selection box showing its
     * size) and pull out text boxes that then get typed in. Cards further down are drawn
     * the same way when they scroll into view. Moving between pages replays a quicker
     * build. Scrolling does not stop it (cursors and frames follow the page); a click, a tap
     * or a key other than the scrolling keys skips it. */
    var CURSORS = ['#ff4f8b', '#7b61ff', '#ff9f1c', '#1a9bff', '#20b67a'];
    var CURSOR_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 3 19 11.2l-6.4 1.7-3 6.6L4.5 3Z" fill="currentColor" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>';
    var BOXES = '.g-posts-bar, .page-search, .wall-compose, .feature-dialog-head, .comms-card, .migrated-section-heading, .favorability-console, .standalone-post';
    var INNER = 'h1, h2, h3, label, p, input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea, select, button, .favorability-mark, .favorability-result';
    var intro = null, buildIO = null, cursorSeq = 0, introGuard = 0;
    function rnd(seed) { var x = Math.sin(seed * 91.7 + 13.3) * 43758.5453; return x - Math.floor(x); }
    function easeInOut(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
    function easeOut(t) { return 1 - Math.pow(1 - t, 3); }
    function easeBack(t) { var c = 1.3; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); }
    function pause(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    // Frame-by-frame tween; it resolves at once when the build is skipped.
    function tween(ms, ease, step, alive) {
        return new Promise(function (resolve) {
            var t0 = performance.now();
            (function frame(now) {
                if (!alive()) { resolve(); return; }
                var k = clamp((now - t0) / ms, 0, 1);
                step(ease(k));
                if (k < 1) requestAnimationFrame(frame); else resolve();
            })(t0);
        });
    }
    function makeCursor(n, x, y, abs) {
        var color = CURSORS[n % CURSORS.length];
        var el = document.createElement('div');
        el.className = 'g-cursor' + (abs ? ' is-abs' : '');
        el.style.setProperty('--c', color);
        el.innerHTML = CURSOR_SVG;
        document.body.appendChild(el);
        var c = { el: el, color: color, x: x, y: y, abs: !!abs, queue: [] };
        placeCursor(c, x, y);
        return c;
    }
    function placeCursor(c, x, y) { c.x = x; c.y = y; c.el.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)'; }
    function inFixed(el) {
        for (var p = el; p && p !== document.body; p = p.parentElement) if (getComputedStyle(p).position === 'fixed') return true;
        return false;
    }
    // Where a piece is right now, in its cursor's coordinates (page coordinates for cursors drawn on
    // the page, screen coordinates otherwise). It is read on every frame, so cursors and frames stay
    // on their piece while the page scrolls and while late content (a post count, a loaded list)
    // moves things around.
    function liveBox(s, c) {
        var r = s.el.getBoundingClientRect(), ax = c && c.abs ? window.scrollX : 0, ay = c && c.abs ? window.scrollY : 0;
        return { x: r.left + ax, y: r.top + ay, w: r.width, h: r.height, cx: r.left + r.width / 2 + ax, cy: r.top + r.height / 2 + ay };
    }
    // Glide toward a target that may move on the way (target() is asked again every frame).
    function glideTo(c, target, alive, k) {
        var x0 = c.x, y0 = c.y, p = target(), ms = clamp(240 + Math.hypot(p[0] - x0, p[1] - y0) * 0.42, 280, 680) * (k || 1);
        return tween(ms, easeInOut, function (t) { var q = target(); placeCursor(c, x0 + (q[0] - x0) * t, y0 + (q[1] - y0) * t); }, alive);
    }
    function glide(c, x, y, alive, k) { return glideTo(c, function () { return [x, y]; }, alive, k); }
    // Where a piece waits before it is dragged in: completely past one edge, its tilted outline
    // included. The grab point sits just outside the screen, where the cursor reaches out to it.
    function offscreenStart(s, seed) {
        var vw = window.innerWidth, vh = window.innerHeight, spread = (rnd(seed) - 0.5) * Math.min(vw, vh) * 0.45;
        var a = Math.abs(s.rot) * Math.PI / 180;
        var ex = (s.w * Math.cos(a) + s.h * Math.sin(a)) / 2, ey = (s.w * Math.sin(a) + s.h * Math.cos(a)) / 2;
        var gap = Math.max(96, Math.round(Math.min(vw, vh) * 0.14)), reach = 18, x, y;
        if (s.edge === 'top' || s.edge === 'bottom') {
            x = clamp(s.fx + spread, ex + 24, Math.max(ex + 24, vw - ex - 24));
            y = s.edge === 'top' ? -ey - gap : vh + ey + gap;
            return { x: x, y: y, gx: x, gy: s.edge === 'top' ? -reach : vh + reach };
        }
        y = clamp(s.fy + spread, ey + 24, Math.max(ey + 24, vh - ey - 24));
        x = s.edge === 'left' ? -ex - gap : vw + ex + gap;
        return { x: x, y: y, gx: s.edge === 'left' ? -reach : vw + reach, gy: y };
    }
    function syncDragStart(s) {
        var el = s.el;
        el.style.transform = '';
        var r = el.getBoundingClientRect();
        s.w = r.width; s.h = r.height; s.left = r.left; s.top = r.top;
        s.fx = r.left + r.width / 2; s.fy = r.top + r.height / 2;
        var st = offscreenStart(s, s.seed || 3);
        s.dx = st.x - s.fx; s.dy = st.y - s.fy; s.gx = st.gx; s.gy = st.gy;
        el.style.transform = 'translate(' + s.dx.toFixed(1) + 'px,' + s.dy.toFixed(1) + 'px) rotate(' + s.rot.toFixed(1) + 'deg)';
    }

    // Pieces are measured where they will finally sit. A container still sliding in (the scroll
    // reveal on the posts card, a page entrance) is moved to its end first; otherwise every frame
    // drawn inside it lands off by the distance it still had to travel (22 px on the posts page).
    function settle(el) {
        var p;
        for (p = el; p && p !== document.body; p = p.parentElement) if (p.hasAttribute('data-g-reveal')) p.classList.add('is-in');
        for (p = el; p && p !== document.body && p.getAnimations; p = p.parentElement) {
            p.getAnimations().forEach(function (a) {
                try { if (a.effect && a.effect.getComputedTiming().endTime !== Infinity) a.finish(); } catch (e) {}
            });
        }
    }
    /* Each piece is put in its starting state before the first frame shows it. */
    function prepStep(s, i) {
        var el = s.el;
        s.doneP = new Promise(function (resolve) { s.resolveDone = resolve; });
        el.style.transition = 'none';
        if (el.hasAttribute('data-g-reveal')) el.classList.add('is-in');
        var r = el.getBoundingClientRect();
        s.w = r.width; s.h = r.height; s.left = r.left; s.top = r.top;
        s.fx = r.left + r.width / 2; s.fy = r.top + r.height / 2;
        s.fixed = !s.abs && inFixed(el);
        if (s.type === 'drag') {
            s.seed = i + 3;
            s.rot = (rnd(i + 57) * 2 - 1) * (s.letter ? 22 : s.big ? 3 : 9);
            var st = offscreenStart(s, s.seed);
            s.dx = st.x - s.fx; s.dy = st.y - s.fy; s.gx = st.gx; s.gy = st.gy;
            el.classList.add('g-drag-wait');
            el.style.transform = 'translate(' + s.dx.toFixed(1) + 'px,' + s.dy.toFixed(1) + 'px) rotate(' + s.rot.toFixed(1) + 'deg)';
            return;
        }
        s.radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
        el.style.setProperty('clip-path', 'inset(0 100% 100% 0 round ' + s.radius + 'px)', 'important');
        if (s.type === 'text') {
            s.html = el.innerHTML;
            s.full = el.textContent.trim();
            el.dataset.gTyping = '1';
            // Keep the box at its final size while it fills up, so a centred line doesn't shrink
            // away from its frame.
            el.style.minHeight = s.h + 'px';
            el.style.minWidth = s.w + 'px';
        }
    }
    function finishStep(s) {
        if (s.done || s.w === undefined) return;
        s.done = true;
        s.resolveDone();
        var el = s.el;
        if (s.frame) { var f = s.frame; f.classList.add('is-out'); setTimeout(function () { f.remove(); }, 420); }
        el.classList.remove('g-grabbed', 'g-drag-wait');
        el.style.transform = '';
        el.style.removeProperty('clip-path');
        if (s.type === 'text') {
            if (el.dataset.gText) el.textContent = el.dataset.gText; else el.innerHTML = s.html;
            delete el.dataset.gTyping;
            delete el.dataset.gText;
            el.style.minHeight = '';
            el.style.minWidth = '';
        }
        void el.offsetWidth;
        el.style.transition = '';
    }
    function frameFor(s, c) {
        // A frame around a piece in the page lives in page coordinates, so it scrolls with it.
        var f = document.createElement('div');
        f.className = 'g-frame' + (s.fixed ? '' : ' is-abs') + (s.type === 'text' ? ' is-text' : '');
        f.style.setProperty('--c', c.color);
        f.style.borderRadius = Math.min(s.radius, 24) + 'px';
        f.innerHTML = '<i class="tl"></i><i class="tr"></i><i class="bl"></i><i class="br"></i><span class="g-frame-size"></span>';
        document.body.appendChild(f);
        s.frame = f;
        placeFrame(s);
        return f;
    }
    // Put the frame's corner on the piece's current corner; returns the piece's current box.
    function placeFrame(s) {
        var r = s.el.getBoundingClientRect(), page = !s.fixed;
        s.frame.style.left = (r.left + (page ? window.scrollX : 0)).toFixed(1) + 'px';
        s.frame.style.top = (r.top + (page ? window.scrollY : 0)).toFixed(1) + 'px';
        return r;
    }
    /* One build action, done by one cursor. */
    function doStep(c, s, alive) {
        var k = s.k || 1;
        if (s.type === 'drag') {
            // 按当前实时布局校准屏外起始位置，避免公告条展开或异步字体加载后元件漏入视口
            syncDragStart(s);
            // The grab point, relative to the piece's centre; the cursor keeps hold of it.
            var ox = s.gx - (s.fx + s.dx), oy = s.gy - (s.fy + s.dy);
            var grip = function () { var b = liveBox(s, c); return [b.cx + ox, b.cy + oy]; };
            return glideTo(c, grip, alive, k).then(function () {
                if (!alive()) return;
                s.el.classList.remove('g-drag-wait');
                c.el.classList.add('is-down');
                s.el.style.setProperty('--grab', c.color);
                s.el.classList.add('g-grabbed');
                return pause(80 * k);
            }).then(function () {
                if (!alive()) return;
                var ms = clamp(380 + Math.hypot(s.dx, s.dy) * 0.38, 460, 820) * k;
                return tween(ms, easeBack, function (t) {
                    var dx = s.dx * (1 - t), dy = s.dy * (1 - t);
                    s.el.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px) rotate(' + (s.rot * (1 - t)).toFixed(2) + 'deg)';
                    var g = grip();
                    placeCursor(c, g[0], g[1]);
                }, alive);
            }).then(function () { c.el.classList.remove('is-down'); finishStep(s); });
        }
        // Press at the top-left corner and drag out a frame; the panel shows inside it.
        return glideTo(c, function () { var b = liveBox(s, c); return [b.x, b.y]; }, alive, k).then(function () {
            if (!alive()) return;
            c.el.classList.add('is-down');
            frameFor(s, c);
            var size = s.frame.querySelector('.g-frame-size');
            var ms = (s.type === 'text' ? 440 : clamp(440 + (s.w + s.h) * 0.32, 520, 900)) * k;
            return tween(ms, easeOut, function (t) {
                var r = placeFrame(s), W = r.width, H = r.height, w = W * t, h = H * t, b = liveBox(s, c);
                s.frame.style.width = w.toFixed(1) + 'px';
                s.frame.style.height = h.toFixed(1) + 'px';
                size.textContent = Math.round(w) + ' × ' + Math.round(h);
                s.el.style.setProperty('clip-path', 'inset(0 ' + (W - w).toFixed(1) + 'px ' + (H - h).toFixed(1) + 'px 0 round ' + s.radius + 'px)', 'important');
                placeCursor(c, b.x + w, b.y + h);
            }, alive);
        }).then(function () {
            if (!alive()) return;
            c.el.classList.remove('is-down');
            if (s.type !== 'text') return pause(140 * k);
            // A text box: a caret in the cursor's colour types the words in.
            s.el.style.removeProperty('clip-path');
            var caret = '<span class="g-caret" style="--c:' + c.color + '"></span>', n = 0;
            s.el.innerHTML = caret;
            glideTo(c, function () { var b = liveBox(s, c); return [b.x + Math.min(b.w - 10, 40), b.y + b.h + 6]; }, alive, k);
            return new Promise(function (resolve) {
                (function type() {
                    if (!alive()) { resolve(); return; }
                    if (s.frame) placeFrame(s);
                    var chars = Array.from(s.el.dataset.gText || s.full);
                    n++;
                    s.el.innerHTML = esc(chars.slice(0, n).join('')) + caret;
                    if (n < chars.length) setTimeout(type, Math.min(38, 1500 / chars.length) * k);
                    else setTimeout(resolve, 260 * k);
                })();
            });
        }).then(function () { finishStep(s); });
    }
    function introPlan(quick) {
        var steps = [], k = quick ? 0.5 : 1;
        function add(el, type, extra) {
            if (!el || el.closest('[hidden]')) return;
            var r = el.getBoundingClientRect();
            if (!r.width || !r.height || r.bottom <= 0 || r.top >= window.innerHeight) return;
            var step = Object.assign({ el: el, type: type, k: k }, extra || {});
            steps.push(step);
            return step;
        }
        // Inside a panel: headings, labels and short lines are typed into text boxes; fields,
        // buttons and sub-panels are drawn as frames. Each waits for the frame it sits in.
        function inner(box, boxStep) {
            var made = [];
            $$(INNER, box).forEach(function (el) {
                if (made.length >= 10) return;
                var text = /^(H1|H2|H3|LABEL|P)$/.test(el.tagName);
                if (text && (el.querySelector('input, select, textarea, button') || !el.textContent.trim() || el.textContent.trim().length > 40)) return;
                var parent = boxStep;
                for (var j = made.length - 1; j >= 0; j--) if (made[j].el.contains(el)) { parent = made[j]; break; }
                var step = add(el, text ? 'text' : 'box', { parent: parent });
                if (step) made.push(step);
            });
        }
        var edges = ['top', 'left', 'right', 'bottom', 'top', 'right', 'left'];
        if (!quick) add($('.xh-top-nav-inner'), 'drag', { edge: 'top', big: true });
        if (isHome()) {
            add($('.g-me'), 'drag', { edge: 'left' });
            add($('#gKicker'), 'text');
            $$('#gTitle .g-ch').forEach(function (ch, i) { add(ch, 'drag', { edge: edges[i % edges.length], letter: true }); });
            $$('.g-actions .g-btn').forEach(function (b, i) { add(b, 'drag', { edge: i ? 'right' : 'left' }); });
            $$('.g-grid > .g-card').forEach(function (card) { add(card, 'box'); });
        } else {
            add($('.page-eyebrow'), 'drag', { edge: 'left' });
            $$('.page-title .g-ch').forEach(function (ch, i) { add(ch, 'drag', { edge: edges[i % edges.length], letter: true }); });
            add($('.page-lead'), 'text');
            $$(BOXES).forEach(function (el) { var step = add(el, 'box'); if (step) inner(el, step); });
        }
        if (!quick) add($('#gBar:not(.is-off)'), 'drag', { edge: 'bottom', big: true });
        return steps;
    }
    function runIntro() {
        clearTimeout(introGuard);
        if (!root.classList.contains('g-intro')) return;
        // Reduced motion, disabled by admin, or a tab opened in the background: just show the page.
        if (reduced() || document.hidden || !introAnimationEnabled()) { endIntro(); return; }
        var quick = root.classList.contains('g-intro-quick');
        // The full build plays on the first page load of the day. After that the page's own early
        // script asks for the quick one (it reads this same key before anything is drawn).
        if (!quick) store('gBuildDay', new Date().toDateString());
        if (intro && !intro.done) { finishIntro(); root.classList.add('g-intro'); if (quick) root.classList.add('g-intro-quick'); }
        buildOnScroll();
        var steps = introPlan(quick);
        if (!steps.length) { endIntro(); return; }
        var me = intro = { steps: steps, cursors: [], done: false };
        steps.forEach(function (s) { settle(s.el); });
        steps.forEach(prepStep);
        root.classList.add('g-intro-ready');
        var vw = window.innerWidth, vh = window.innerHeight;
        // The quick build keeps every cursor and has them work twice as fast.
        var count = Math.min(mobileQuery.matches ? 3 : 5, steps.length);
        for (var i = 0; i < count; i++) {
            var edge = (i + cursorSeq) % 4;
            me.cursors.push(makeCursor(i + cursorSeq, edge === 1 ? vw + 30 : edge === 3 ? -30 : rnd(i + 5) * vw, edge === 0 ? -30 : edge === 2 ? vh + 30 : rnd(i + 9) * vh));
        }
        cursorSeq += count;
        steps.forEach(function (s, n) { me.cursors[n % count].queue.push(s); });
        var skip = document.createElement('button');
        skip.type = 'button';
        skip.className = 'g-intro-skip';
        skip.textContent = '跳过搭建';
        document.body.appendChild(skip);
        me.skip = skip;
        // Scrolling keeps the build going: the wheel, touch swipes and the scrolling keys are ignored.
        // A mouse press skips at once; on touch screens a tap (a click without a swipe) does.
        me.onSkip = function (e) {
            if (e.type === 'keydown' && /^(Tab|Shift|Control|Alt|Meta|CapsLock|Arrow\w+|Page\w+|Home|End| |Spacebar)$/.test(e.key)) return;
            if (e.type === 'pointerdown' && (e.pointerType !== 'mouse' || e.button !== 0)) return;
            skipBuild();
        };
        window.addEventListener('pointerdown', me.onSkip, true);
        window.addEventListener('click', me.onSkip, true);
        window.addEventListener('keydown', me.onSkip, true);
        // Background tabs throttle timers, so a build left running there would crawl: finish it.
        me.onHide = function () { if (document.hidden) finishIntro(); };
        document.addEventListener('visibilitychange', me.onHide);
        function alive() { return !me.done; }
        Promise.all(me.cursors.map(function (c, n) {
            return pause((quick ? 40 : 120) + n * (quick ? 60 : 110)).then(function () {
                return c.queue.reduce(function (chain, s) {
                    return chain.then(function () { return s.parent && !s.parent.done ? s.parent.doneP : null; })
                        .then(function () { return alive() ? doStep(c, s, alive) : null; });
                }, Promise.resolve());
            });
        })).then(function () {
            if (!alive()) return;
            return Promise.all(me.cursors.map(function (c, n) {
                c.el.classList.add('is-leaving');
                return glide(c, n % 2 ? window.innerWidth + 60 : -60, c.y + (rnd(n + 77) - 0.5) * 200, alive, quick ? 0.7 : 1);
            }));
        }).then(function () { if (intro === me) finishIntro(); });
    }
    function finishIntro() {
        var me = intro;
        if (me && !me.done) {
            me.done = true;
            me.steps.forEach(finishStep);
            me.cursors.forEach(function (c) { c.el.remove(); });
            if (me.skip) me.skip.remove();
            window.removeEventListener('pointerdown', me.onSkip, true);
            window.removeEventListener('click', me.onSkip, true);
            window.removeEventListener('keydown', me.onSkip, true);
            document.removeEventListener('visibilitychange', me.onHide);
        }
        endIntro();
    }
    // Pieces keep their entrance animations switched off afterwards (g-built), so they don't replay.
    function endIntro() {
        clearTimeout(introGuard);
        root.classList.remove('g-intro', 'g-intro-ready', 'g-intro-quick');
        root.classList.add('g-built');
        if (pendingHero) { pendingHero = false; applyHeroSetting(); }
    }
    // A page swapped in by global-nav.js: hide its pieces until globalpagechange runs the quick build.
    function queueBuild() {
        if (reduced() || !introAnimationEnabled()) return false;
        if (intro && !intro.done) finishIntro();
        root.classList.add('g-intro', 'g-intro-quick');
        clearTimeout(introGuard);
        introGuard = setTimeout(endIntro, 5000);
        return true;
    }

    /* Things drawn as they come into view: home cards below the fold, and on every page the
     * items of lists that fill in on their own (posts, albums, messages, replies), including
     * items that arrive while the page is still loading. */
    var LISTS = '.posts-grid, .album-grid, .wall-feed, .replies-list';
    var drawing = [], drawEpoch = 0;
    function buildOnScroll() {
        if (!introAnimationEnabled() || !('IntersectionObserver' in window)) return;
        if (buildIO) { buildIO.disconnect(); buildIO = null; }
        var marked = [], mo = null, io;
        function take(el) {
            if (el.dataset.gItem || el.hidden || !el.getClientRects().length) return;
            el.dataset.gItem = '1';
            el.classList.add('g-unbuilt', 'g-item');
            marked.push(el);
            io.observe(el);
        }
        io = buildIO = new IntersectionObserver(function (entries) {
            var n = 0, epoch = drawEpoch;
            entries.forEach(function (entry) {
                if (!entry.isIntersecting) return;
                io.unobserve(entry.target);
                var el = entry.target;
                // A row of items coming in together is drawn one after another, not all at once.
                setTimeout(function () {
                    if (!el.isConnected) return;
                    if (epoch !== drawEpoch) el.classList.remove('g-unbuilt'); else drawCard(el);
                }, n++ * 140);
            });
        }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
        if (isHome()) $$('.g-grid > .g-card').forEach(function (c) { if (c.getBoundingClientRect().top >= window.innerHeight - 4) take(c); });
        var lists = $$(LISTS);
        lists.forEach(function (list) { Array.prototype.forEach.call(list.children, take); });
        if (lists.length && 'MutationObserver' in window) {
            mo = new MutationObserver(function (records) {
                records.forEach(function (r) { Array.prototype.forEach.call(r.addedNodes, function (node) { if (node.nodeType === 1) take(node); }); });
            });
            lists.forEach(function (list) { mo.observe(list, { childList: true }); });
            setTimeout(function () { if (mo) { mo.disconnect(); mo = null; } }, 8000);
        }
        home.cleanups.push(function () {
            io.disconnect();
            if (mo) { mo.disconnect(); mo = null; }
            if (buildIO === io) buildIO = null;
            marked.forEach(function (el) { el.classList.remove('g-unbuilt'); el.style.removeProperty('clip-path'); });
        });
    }
    function drawCard(card) {
        var s = { el: card, type: 'box', abs: true, k: 0.85 };
        settle(card);
        prepStep(s, cursorSeq);
        card.classList.remove('g-unbuilt');
        var sx = window.scrollX, sy = window.scrollY;
        s.left += sx; s.top += sy; s.fx += sx; s.fy += sy;
        var c = makeCursor(cursorSeq++, clamp(s.left - 50, 10, window.innerWidth - 40), s.top + Math.min(s.h * 0.6, 160), true);
        var job = { s: s, c: c };
        drawing.push(job);
        function alive() { return card.isConnected && !s.done; }
        doStep(c, s, alive).then(function () {
            finishStep(s);
            c.el.classList.add('is-leaving');
            return glide(c, clamp(s.left + s.w + 30, 10, window.innerWidth - 30), s.top + Math.min(s.h, 200) + 30, function () { return c.el.isConnected; }, 0.8);
        }).then(function () { c.el.remove(); drawing.splice(drawing.indexOf(job) >>> 0, 1); });
    }
    // Skipping finishes the intro and anything being drawn right now; later items still draw on scroll.
    function skipBuild() {
        drawEpoch++;
        drawing.splice(0).forEach(function (job) { finishStep(job.s); job.c.el.remove(); });
        finishIntro();
    }

    /* ------------------------------------------------------------ wiring */
    function pageInit() {
        enhanceNav();
        applySettings();
        if (isHome()) homeInit();
        else {
            stopHome();
            splitTitle($('.page-title'));
            reveal();
        }
    }
    function bindGlobal() {
        document.addEventListener('click', function (e) {
            var copy = e.target.closest('[data-copy]');
            if (copy) { e.preventDefault(); copyText(copy.getAttribute('data-copy'), copy.getAttribute('data-copy-label')); return; }
            var ext = e.target.closest('a.g-link');
            if (ext && settings && settings.project_link_confirm && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); confirmLink(ext); return; }
            if (e.target.closest('[data-g-search]')) { var s = document.getElementById('siteSearchToggle'); if (s) s.click(); }
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') spaceEscape();
        });
        document.addEventListener('keydown', searchKeys, true);
        document.addEventListener('input', function (e) { if (e.target.closest && e.target.closest('.site-search-input')) searchWatch(); }, true);
        document.addEventListener('globalpagebeforechange', function () { stopHome(); closeSpace(); if (intro && !intro.done) finishIntro(); });
        document.addEventListener('globalpagechange', function () { pageInit(); runIntro(); });
        onVrc(renderVrcHome);
        contentPromise().then(function (c) {
            var avatar = c && c.avatar && safeUrl(c.avatar, true);
            if (!avatar) return;
            site.avatar = avatar;
            $$('.g-brand-avatar').forEach(function (img) { img.src = avatar; });
        }).catch(function () {});
    }

    var started = false;
    function start() {
        if (started) return;
        started = true;
        root.setAttribute('data-g-scheme', scheme());
        applyThemePreset();
        applyThemeBrandSetting();
        applyModuleSwitches();
        background();
        buildBar();
        bindMusic();
        bindGlobal();
        loadVrc();
        pageInit();
        musicNotify();
        // With no saved copy of the settings yet (first visit), give the real ones a moment to
        // arrive, so the page isn't built with the default title and then changed under you.
        var go = function () { if (!go.done) { go.done = true; runIntro(); } };
        var waitFirst = !settings;
        contentPromise().then(takeSettings).catch(function () {}).then(function () { if (waitFirst) go(); });
        if (waitFirst) setTimeout(go, 800); else go();
    }

    window.GlassUI = { toast: toast, setScheme: setScheme, setThemePreset: setVisitorTheme, Spring: Spring };
    window.SiteTransition = transition;
    // Wait for DOMContentLoaded so top-nav.js and site-search.js have set up the nav first.
    if (document.readyState === 'complete') start();
    else { document.addEventListener('DOMContentLoaded', start); window.addEventListener('load', start); }
})();
