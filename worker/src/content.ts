import { Env } from './types';
import { getPostById, readKind, readPostPage } from './db';
import {
    limitStr,
    parseLocalDateTimeMs,
    getAppTz,
    safeUrl,
    sanitizeHtml,
} from './security';

export const THEME_IDS = [
    'liquid-glass',
    'sakura-milk',
    'ocean-breeze',
    'minimal-paper',
    'matcha-forest',
    'cyber-aurora',
] as const;

export function sanitizeThemePreset(val: unknown): string {
    const v = String(val ?? '').trim();
    return (THEME_IDS as readonly string[]).includes(v) ? v : 'liquid-glass';
}

export function defaultHomeLayout() {
    return [
        { id: 'about', enabled: true, span: 2, title: '关于我' },
        { id: 'vrc', enabled: true, span: 1, title: 'VRChat' },
        { id: 'photos', enabled: true, span: 3, title: '照片' },
        { id: 'posts', enabled: false, span: 3, title: '最新动态' },
        { id: 'links', enabled: true, span: 1, title: '在别处找到我' },
        { id: 'contact', enabled: true, span: 2, title: '联系我' },
    ];
}

export function sanitizeHomeLayout(raw: unknown) {
    const defaults = defaultHomeLayout();
    if (!Array.isArray(raw)) return defaults;
    const defMap = new Map(defaults.map((item) => [item.id, item]));
    const out: Array<{ id: string; enabled: boolean; span: number; title: string }> = [];
    const seen = new Set<string>();

    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const id = String(rec.id ?? '').trim();
        const def = defMap.get(id);
        if (!def || seen.has(id)) continue;
        seen.add(id);
        const span = Number(rec.span);
        const title = limitStr(rec.title ?? '', 30);
        out.push({
            id,
            enabled: 'enabled' in rec ? Boolean(rec.enabled) : def.enabled,
            span: Number.isFinite(span) ? Math.max(1, Math.min(3, Math.trunc(span))) : def.span,
            title: title || def.title,
        });
    }
    for (const def of defaults) {
        if (!seen.has(def.id)) out.push({ ...def });
    }
    return out;
}

export function defaultModuleSwitches() {
    return {
        photowall: true,
        community: true,
        contact: true,
        quick_note: true,
        intro_animation: true,
        friends: true,
        language_switcher: true,
    };
}

export function sanitizeLang(val: unknown): 'zh-CN' | 'en' | 'ja' {
    const v = String(val ?? '').trim();
    if (v === 'en' || v === 'ja') return v;
    return 'zh-CN';
}

export function sanitizeModuleSwitches(raw: unknown) {
    const def = defaultModuleSwitches();
    if (!raw || typeof raw !== 'object') return def;
    const rec = raw as Record<string, unknown>;
    const out: Record<string, boolean> = { ...def };
    for (const k of Object.keys(def)) {
        if (k in rec) out[k] = Boolean(rec[k]);
    }
    return out as typeof def;
}

export function sanitizeIntroBlocks(raw: unknown) {
    if (!Array.isArray(raw)) return [];
    const allowedTypes = new Set(['text', 'tags', 'kv', 'quote', 'stats', 'callout']);
    const allowedTagTones = new Set(['accent', 'blue', 'green', 'amber', 'neutral']);
    const out: Array<Record<string, unknown>> = [];

    for (const b of raw) {
        if (!b || typeof b !== 'object') continue;
        const blk = b as Record<string, unknown>;
        const type = String(blk.type ?? '').trim();
        if (!allowedTypes.has(type)) continue;
        const rawId = String(blk.id ?? '').replace(/[^a-zA-Z0-9_-]/g, '');
        const clean: Record<string, unknown> = {
            id: limitStr(rawId || `blk_${out.length + 1}`, 32),
            type,
            enabled: 'enabled' in blk ? Boolean(blk.enabled) : true,
            title: limitStr(blk.title ?? '', 60),
        };

        if (type === 'text') {
            clean.content = limitStr(blk.content ?? '', 1500);
        } else if (type === 'tags') {
            const tone = String(blk.tone ?? 'accent');
            clean.tone = allowedTagTones.has(tone) ? tone : 'accent';
            const items: string[] = [];
            if (Array.isArray(blk.items)) {
                for (const t of blk.items) {
                    const s = limitStr(t, 30);
                    if (s) items.push(s);
                    if (items.length >= 24) break;
                }
            }
            clean.items = items;
        } else if (type === 'kv') {
            const items: Array<{ label: string; value: string }> = [];
            if (Array.isArray(blk.items)) {
                for (const it of blk.items) {
                    if (!it || typeof it !== 'object') continue;
                    const r = it as Record<string, unknown>;
                    const k = limitStr(r.label ?? '', 30);
                    const v = limitStr(r.value ?? '', 80);
                    if (k || v) items.push({ label: k, value: v });
                    if (items.length >= 16) break;
                }
            }
            clean.items = items;
        } else if (type === 'quote') {
            clean.content = limitStr(blk.content ?? '', 400);
            clean.author = limitStr(blk.author ?? '', 60);
        } else if (type === 'stats') {
            const items: Array<{ label: string; value: string; percent: number | null }> = [];
            if (Array.isArray(blk.items)) {
                for (const it of blk.items) {
                    if (!it || typeof it !== 'object') continue;
                    const r = it as Record<string, unknown>;
                    const label = limitStr(r.label ?? '', 30);
                    const val = limitStr(r.value ?? '', 30);
                    const pct = (r.percent === null || r.percent === '' || r.percent === undefined)
                        ? null
                        : Math.max(0, Math.min(100, Math.trunc(Number(r.percent) || 0)));
                    if (label || val) items.push({ label, value: val, percent: pct });
                    if (items.length >= 12) break;
                }
            }
            clean.items = items;
        } else if (type === 'callout') {
            const tone = String(blk.tone ?? 'accent');
            clean.tone = (tone === 'accent' || tone === 'info' || tone === 'warn') ? tone : 'accent';
            clean.content = limitStr(blk.content ?? '', 1000);
        }

        out.push(clean);
        if (out.length >= 24) break;
    }
    return out;
}

export function defaultVrcSettings() {
    return {
        stealth_mode: false,
        show_world: true,
        hide_private_world: true,
        private_world_label: '私密空间',
        show_status_desc: true,
        show_duration: true,
        show_heatmap: true,
        show_profile_card: true,
        join_me_glow: true,
        friend_sync_enabled: false,
        alert_email_enabled: false,
        alert_email_to: '',
    };
}

export function sanitizeVrcSettings(raw: unknown) {
    const def = defaultVrcSettings();
    if (!raw || typeof raw !== 'object') return def;
    const r = raw as Record<string, unknown>;
    const bools = [
        'stealth_mode', 'show_world', 'hide_private_world',
        'show_status_desc', 'show_duration', 'show_heatmap',
        'show_profile_card', 'join_me_glow', 'friend_sync_enabled', 'alert_email_enabled',
    ] as const;
    const out: Record<string, unknown> = { ...def };
    for (const k of bools) {
        if (k in r) out[k] = Boolean(r[k]);
    }
    if ('private_world_label' in r) {
        out.private_world_label = limitStr(r.private_world_label, 40) || '私密空间';
    }
    if ('alert_email_to' in r) {
        const email = limitStr(r.alert_email_to, 120);
        out.alert_email_to = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
    }
    return out as typeof def;
}

export function defaultFavorabilityRules() {
    return {
        tiers: [
            { min: 90, label: '特别在意', message: '特别珍视的挚友！' },
            { min: 80, label: '关系很好', message: '关系很好的朋友，相处时留下了许多开心回忆' },
            { min: 70, label: '相处愉快', message: '会认真记住名字的好朋友' },
            { min: 60, label: '颇有好感', message: '熟悉感正在一点点积累' },
            { min: 40, label: '普通朋友', message: '记得见过面，欢迎多聊聊' },
            { min: 0, label: '慢慢了解', message: '还在慢慢熟悉中' },
        ],
        unknown_label: '未知',
        unknown_message: '暂未公开具体好感度数值',
        not_found_title: '没有找到记录',
        not_found_message: '这个名字暂时不在公开名单中，可能尚未录入或同步。',
    };
}

export function sanitizeFavorabilityRules(raw: unknown) {
    const def = defaultFavorabilityRules();
    if (!raw || typeof raw !== 'object') return def;
    const r = raw as Record<string, unknown>;
    const out = { ...def, tiers: [...def.tiers] };
    if (Array.isArray(r.tiers)) {
        const tiers: Array<{ min: number; label: string; message: string }> = [];
        for (const item of r.tiers) {
            if (!item || typeof item !== 'object') continue;
            const t = item as Record<string, unknown>;
            const min = Math.max(0, Math.min(100, Math.trunc(Number(t.min) || 0)));
            const label = limitStr(t.label ?? '', 24);
            const message = limitStr(t.message ?? '', 120);
            if (!label) continue;
            tiers.push({ min, label, message });
            if (tiers.length >= 12) break;
        }
        tiers.sort((a, b) => b.min - a.min);
        if (tiers.length > 0) out.tiers = tiers;
    }
    for (const k of ['unknown_label', 'unknown_message', 'not_found_title', 'not_found_message'] as const) {
        if (typeof r[k] === 'string' && r[k].trim()) {
            out[k] = limitStr(r[k], k.endsWith('_message') ? 160 : 40);
        }
    }
    return out;
}

export function defaultContent() {
    return {
        site_name: 'XiGua_Ohh',
        title_prefix: '欢迎来到',
        title: 'XiGua_Ohh 的主页',
        intro: '欢迎来到基于 Liquid Glass 设计的开源个人主页。\n分享日常动态、照片墙、音乐，以及实时在线状态。',
        intro_blocks: [] as Array<Record<string, unknown>>,
        avatar: 'assets/avatar-default.svg',
        accent_color: '#d92b55',
        theme_preset: 'liquid-glass',
        allow_visitor_theme: false,
        icp_text: 'Powered by LiquidHome · by XiGua_Ohh',
        icp_url: 'https://github.com/XiGuaOhh/LiquidHome',
        projects: [] as Array<{ title: string; desc: string; icon: string; link: string; enabled?: boolean }>,
        contact: {
            qq: '',
            wechat: '',
            email: '',
            github: 'https://github.com/XiGuaOhh',
            show_qq: true,
            show_wechat: true,
            show_email: true,
            show_github: true,
        },
        music_player: {
            enabled: true,
            mode: 'list',
            autoplay: false,
            default_volume: 30,
            playlist: [] as Array<{ name: string; artist: string; url: string; cover: string }>,
        },
        default_lang: 'zh-CN' as 'zh-CN' | 'en' | 'ja',
        bg_mode: 'default',
        bg_image: '',
        bg_blur: 8,
        bg_opacity: 72,
        bg_updated_at: 0,
        announcement: {
            enabled: false,
            text: '',
            link: '',
        },
        gradient_colors: ['#aa9ef2', '#b3dbf3', '#a9b3df'],
        gradient_animate: true,
        posts_enabled: true,
        project_link_confirm: true,
        vrc_public: false,
        vrc_settings: defaultVrcSettings(),
        favorability_enabled: false,
        favorability_rules: defaultFavorabilityRules(),
        home_layout: defaultHomeLayout(),
        module_switches: defaultModuleSwitches(),
    };
}

export function normalizeContent(stored: Record<string, unknown> | null | undefined) {
    const def = defaultContent();
    const s = stored && typeof stored === 'object' ? stored : {};
    const content: Record<string, unknown> = {
        ...def,
        ...s,
        contact: { ...def.contact, ...(typeof s.contact === 'object' && s.contact ? s.contact : {}) },
        music_player: { ...def.music_player, ...(typeof s.music_player === 'object' && s.music_player ? s.music_player : {}) },
        announcement: { ...def.announcement, ...(typeof s.announcement === 'object' && s.announcement ? s.announcement : {}) },
        vrc_settings: sanitizeVrcSettings(s.vrc_settings),
        favorability_rules: sanitizeFavorabilityRules(s.favorability_rules),
        theme_preset: sanitizeThemePreset(s.theme_preset ?? def.theme_preset),
        default_lang: sanitizeLang(s.default_lang ?? def.default_lang),
        allow_visitor_theme: 'allow_visitor_theme' in s ? Boolean(s.allow_visitor_theme) : def.allow_visitor_theme,
        intro_blocks: sanitizeIntroBlocks(s.intro_blocks),
        module_switches: sanitizeModuleSwitches(s.module_switches),
    };
    const ct = content.contact as typeof def.contact;
    ct.show_qq = 'show_qq' in ct ? Boolean(ct.show_qq) : true;
    ct.show_wechat = 'show_wechat' in ct ? Boolean(ct.show_wechat) : true;
    ct.show_email = 'show_email' in ct ? Boolean(ct.show_email) : true;
    ct.show_github = 'show_github' in ct ? Boolean(ct.show_github) : true;
    const mpNorm = content.music_player as typeof def.music_player;
    mpNorm.autoplay = Boolean(mpNorm.autoplay);
    mpNorm.default_volume = Math.max(0, Math.min(100, Math.trunc(Number(mpNorm.default_volume ?? 30) || 0)));
    if (!Number.isFinite(Number(mpNorm.default_volume))) mpNorm.default_volume = 30;
    content.projects = (Array.isArray(content.projects) ? content.projects : []).map((p) => ({
        ...p,
        enabled: p && typeof p === 'object' && 'enabled' in p ? Boolean(p.enabled) : true,
    }));
    const homeLayout = sanitizeHomeLayout(s.home_layout);
    const vrcPub = Boolean(content.vrc_public);
    if (!('home_layout' in s)) {
        for (const blk of homeLayout) {
            if (blk.id === 'vrc') blk.enabled = vrcPub;
        }
    }
    content.home_layout = homeLayout;
    // 移除历史废弃字段
    delete content.subtitle_prefix;
    delete content.subtitle_name;
    delete content.pixel_text;
    delete content.pixel_mode;
    return content as ReturnType<typeof defaultContent>;
}

export function applyContentSettings(base: ReturnType<typeof defaultContent>, b: Record<string, unknown>): typeof base {
    if (typeof b.site_name === 'string') base.site_name = limitStr(b.site_name, 60) || base.site_name;
    if (typeof b.title_prefix === 'string') base.title_prefix = limitStr(b.title_prefix, 60);
    if (typeof b.title === 'string') base.title = limitStr(b.title, 100) || base.title;
    if (typeof b.icp_text === 'string') base.icp_text = limitStr(b.icp_text, 120);
    if (typeof b.intro === 'string') base.intro = limitStr(b.intro, 4000);
    if (Array.isArray(b.intro_blocks)) base.intro_blocks = sanitizeIntroBlocks(b.intro_blocks);
    if (typeof b.accent_color === 'string' && /^#[0-9a-fA-F]{6}$/.test(b.accent_color.trim())) {
        base.accent_color = b.accent_color.trim();
    }
    if (typeof b.theme_preset === 'string') base.theme_preset = sanitizeThemePreset(b.theme_preset);
    if ('default_lang' in b) base.default_lang = sanitizeLang(b.default_lang);
    if ('allow_visitor_theme' in b) base.allow_visitor_theme = Boolean(b.allow_visitor_theme);
    if (b.module_switches && typeof b.module_switches === 'object') {
        base.module_switches = sanitizeModuleSwitches({ ...base.module_switches, ...(b.module_switches as Record<string, unknown>) });
    }
    if (Array.isArray(b.home_layout)) {
        base.home_layout = sanitizeHomeLayout(b.home_layout);
        if (!('vrc_public' in b)) {
            const vrcBlock = base.home_layout.find((x) => x.id === 'vrc');
            if (vrcBlock) base.vrc_public = Boolean(vrcBlock.enabled);
        }
    }
    if ('icp_url' in b) base.icp_url = safeUrl(b.icp_url, false, false);
    if ('posts_enabled' in b) base.posts_enabled = Boolean(b.posts_enabled);
    if ('project_link_confirm' in b) base.project_link_confirm = Boolean(b.project_link_confirm);
    if ('vrc_public' in b) {
        base.vrc_public = Boolean(b.vrc_public);
        for (const blk of base.home_layout) {
            if (blk.id === 'vrc') blk.enabled = base.vrc_public;
        }
    }
    if (b.vrc_settings && typeof b.vrc_settings === 'object') {
        base.vrc_settings = sanitizeVrcSettings({ ...base.vrc_settings, ...(b.vrc_settings as Record<string, unknown>) });
    }
    if ('favorability_enabled' in b) base.favorability_enabled = Boolean(b.favorability_enabled);
    if ('gradient_animate' in b) base.gradient_animate = Boolean(b.gradient_animate);
    if (Array.isArray(b.gradient_colors)) {
        const cols = b.gradient_colors
            .map((c) => String(c || '').trim())
            .filter((c) => /^#[0-9a-fA-F]{6}$/.test(c))
            .slice(0, 4);
        if (cols.length >= 2) base.gradient_colors = cols;
    }
    if (b.announcement && typeof b.announcement === 'object') {
        const a = b.announcement as Record<string, unknown>;
        base.announcement = {
            enabled: Boolean(a.enabled),
            text: limitStr(a.text || '', 200),
            link: safeUrl(a.link, false, true),
        };
    }
    if (Array.isArray(b.projects)) {
        base.projects = b.projects.slice(0, 50).flatMap((p) => {
            if (!p || typeof p !== 'object') return [];
            const r = p as Record<string, unknown>;
            const title = limitStr(r.title || '', 80);
            const link = safeUrl(r.link, false, true);
            if (!title || !link) return [];
            return [{
                title,
                desc: limitStr(r.desc || '', 160),
                icon: limitStr(r.icon || 'link', 30) || 'link',
                link,
                enabled: 'enabled' in r ? Boolean(r.enabled) : true,
            }];
        });
    }
    if (b.contact && typeof b.contact === 'object') {
        const ctObj = b.contact as Record<string, unknown>;
        base.contact = {
            qq: 'qq' in ctObj ? limitStr(ctObj.qq || '', 40) : base.contact.qq,
            wechat: 'wechat' in ctObj ? limitStr(ctObj.wechat || '', 60) : base.contact.wechat,
            email: 'email' in ctObj ? limitStr(ctObj.email || '', 120) : base.contact.email,
            github: 'github' in ctObj ? limitStr(ctObj.github || '', 160) : base.contact.github,
            show_qq: 'show_qq' in ctObj ? Boolean(ctObj.show_qq) : base.contact.show_qq,
            show_wechat: 'show_wechat' in ctObj ? Boolean(ctObj.show_wechat) : base.contact.show_wechat,
            show_email: 'show_email' in ctObj ? Boolean(ctObj.show_email) : base.contact.show_email,
            show_github: 'show_github' in ctObj ? Boolean(ctObj.show_github) : base.contact.show_github,
        };
    }
    if (b.music_player && typeof b.music_player === 'object') {
        const mp = b.music_player as Record<string, unknown>;
        const mode = ['list', 'random', 'single'].includes(String(mp.mode)) ? String(mp.mode) : base.music_player.mode;
        const rawVol = 'default_volume' in mp && mp.default_volume !== '' && mp.default_volume !== null
            ? Number(mp.default_volume)
            : Number(base.music_player.default_volume ?? 30);
        const default_volume = Number.isFinite(rawVol) ? Math.max(0, Math.min(100, Math.trunc(rawVol))) : 30;
        const playlist = Array.isArray(mp.playlist)
            ? mp.playlist.slice(0, 200).flatMap((s) => {
                  if (!s || typeof s !== 'object') return [];
                  const sr = s as Record<string, unknown>;
                  const sUrl = safeUrl(sr.url, true, false);
                  if (!sUrl) return [];
                  return [{
                      name: limitStr(sr.name || '未知歌曲', 120) || '未知歌曲',
                      artist: limitStr(sr.artist || '未知歌手', 120) || '未知歌手',
                      url: sUrl,
                      cover: safeUrl(sr.cover, true, false),
                  }];
              })
            : base.music_player.playlist;
        base.music_player = {
            enabled: 'enabled' in mp ? Boolean(mp.enabled) : base.music_player.enabled,
            mode,
            autoplay: 'autoplay' in mp ? Boolean(mp.autoplay) : Boolean(base.music_player.autoplay),
            default_volume,
            playlist,
        };
    }
    if ('bg_blur' in b) base.bg_blur = Math.max(0, Math.min(30, Math.trunc(Number(b.bg_blur) || 0)));
    if ('bg_opacity' in b) base.bg_opacity = Math.max(0, Math.min(100, Math.trunc(Number(b.bg_opacity) || 72)));

    if ('avatar' in b) base.avatar = safeUrl(b.avatar, true) || 'assets/avatar-default.svg';
    if ('bg_image' in b) base.bg_image = safeUrl(b.bg_image, true);
    if ('bg_updated_at' in b) base.bg_updated_at = Math.max(0, Math.trunc(Number(b.bg_updated_at) || 0));
    if (b.bg_mode === 'default' || b.bg_mode === 'image') base.bg_mode = b.bg_mode;
    if (b.favorability_rules && typeof b.favorability_rules === 'object') {
        base.favorability_rules = sanitizeFavorabilityRules(b.favorability_rules);
    }
    return base;
}

export async function getAdminContent(env: Env) {
    const stored = await readKind<Record<string, unknown>>(env.DB, 'content', {});
    return normalizeContent(stored);
}

export async function getPublicContent(env: Env) {
    const content = await getAdminContent(env);
    if (!content.announcement?.enabled) {
        content.announcement = { enabled: false, text: '', link: '' };
    }
    if (!content.music_player?.enabled) {
        content.music_player = {
            ...(content.music_player || { enabled: false, mode: 'list', autoplay: false, default_volume: 30 }),
            playlist: [],
        };
    }
    if (!content.contact.show_qq) content.contact.qq = '';
    if (!content.contact.show_wechat) content.contact.wechat = '';
    if (!content.contact.show_email) content.contact.email = '';
    if (!content.contact.show_github) content.contact.github = '';
    if (!content.module_switches.friends) {
        content.projects = [];
    } else {
        content.projects = (Array.isArray(content.projects) ? content.projects : []).filter((p) => p && p.enabled !== false);
    }
    const vrc = content.vrc_settings;
    // 严格剥离私密/告警/脱敏配置，仅保留前台展示布尔项
    (content as Record<string, unknown>).vrc_settings = {
        show_world: Boolean(vrc.show_world),
        show_status_desc: Boolean(vrc.show_status_desc),
        show_duration: Boolean(vrc.show_duration),
        show_heatmap: Boolean(vrc.show_heatmap),
        show_profile_card: Boolean(vrc.show_profile_card),
        join_me_glow: Boolean(vrc.join_me_glow),
    };
    return content;
}

export interface PostItem {
    id: string;
    title: string;
    subtitle?: string;
    category?: string;
    post_type?: string;
    format?: string;
    content_md?: string;
    content?: string;
    cover?: string;
    created_at?: string;
    updated_at?: string;
    published?: boolean;
    pinned?: boolean;
    tags?: string[];
    novel_mode?: boolean;
    chars_per_page?: number;
    scheduled_at?: string;
}

export function isPostPublishedNow(post: PostItem, tz: string, nowMs = Date.now()): boolean {
    if (!post.published) return false;
    const sched = String(post.scheduled_at || '').trim();
    if (!sched) return true;
    const ts = parseLocalDateTimeMs(sched, tz);
    if (ts === null) return false;
    return ts <= nowMs;
}

function publicPost(p: PostItem) {
    const content = sanitizeHtml(p.content || '');
    // sanitizeHtml 仅保留安全标签并将文字中的五种保留字符转义。分享标签由输出层重新转义。
    const subtitle = String(p.subtitle || '').trim() || limitStr(content
        .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'), 160);
    return {
        id: String(p.id || ''),
        title: String(p.title || ''),
        subtitle,
        category: String(p.category || '默认'),
        post_type: String(p.post_type || 'article'),
        content,
        cover: safeUrl(p.cover, true),
        created_at: String(p.created_at || ''),
        updated_at: String(p.updated_at || ''),
        pinned: Boolean(p.pinned),
        tags: Array.isArray(p.tags) ? p.tags : [],
        novel_mode: Boolean(p.novel_mode),
        chars_per_page: Number(p.chars_per_page || 1800),
    };
}

export async function getPublicPost(env: Env, id: string) {
    const post = await getPostById(env.DB, id);
    return post && isPostPublishedNow(post, getAppTz(env)) ? publicPost(post) : null;
}

export async function getPublicPostPage(env: Env, offset: number, limit: number) {
    const tz = getAppTz(env);
    const now = Date.now();
    const posts = await readPostPage(env.DB, offset, limit, p => isPostPublishedNow(p, tz, now));
    return posts.map(p => {
        const { content: _body, ...summary } = publicPost(p);
        return summary;
    });
}

export async function getPublicPosts(env: Env) {
    const posts = await readKind<PostItem[]>(env.DB, 'posts', []);
    const tz = getAppTz(env);
    const now = Date.now();
    const list = (Array.isArray(posts) ? posts : []).filter((p) => p && isPostPublishedNow(p, tz, now));
    list.sort((a, b) => {
        const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
        if (pinDiff !== 0) return pinDiff;
        return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
    return list.map(publicPost);
}

export async function getMusicTracks(env: Env, includeAll = false) {
    const c = await getAdminContent(env);
    const lyricsMap = await readKind<Record<string, { lyrics?: string }>>(env.DB, 'music', {});
    if (!includeAll && !c.music_player.enabled) return [];
    const playlist = Array.isArray(c.music_player.playlist) ? c.music_player.playlist : [];
    const seen = new Set<string>();
    const out: Array<{ url: string; name: string; artist: string; cover: string; lyrics: string }> = [];
    for (const s of playlist) {
        if (!s || typeof s !== 'object') continue;
        const url = safeUrl(s.url, true, false);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        out.push({
            url,
            name: String(s.name || '未知歌曲'),
            artist: String(s.artist || '未知歌手'),
            cover: safeUrl(s.cover, true, false),
            lyrics: String(lyricsMap?.[url]?.lyrics || ''),
        });
    }
    return out;
}
