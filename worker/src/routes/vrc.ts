import { AdminConfig, Env } from '../types';
import { checkRateLimit, claimReplayNonce, readKind, updateKind } from '../db';
import {
    defaultVrcSettings,
    getAdminContent,
    sanitizeVrcSettings,
} from '../content';
import {
    BodyReadError,
    formatLocalDate,
    getAppTz,
    getClientIp,
    hmacSha256Hex,
    jsonResponse,
    limitStr,
    readBoundedBody,
    safeUrl,
    timingSafeEqual,
} from '../security';
import { getMailConfig, isMailReady, sendMail } from '../mail';

export interface VrcStoredState {
    configured?: boolean;
    updated_at?: string;
    ttl_seconds?: number;
    status?: string;
    status_description?: string;
    world_label?: string;
    instance_privacy?: string;
    session_seconds?: number | null;
    today_seconds?: number | null;
    _raw_bridge_today?: number;
    _raw_bridge_day?: string;
    _bridge_closed_day?: string;
    daily_history?: Record<string, number>;
    world_stats?: Record<string, { visits: number; seconds: number }>;
    profile?: {
        display_name?: string;
        bio?: string;
        pronouns?: string;
        joined_date?: string;
        avatar_url?: string;
        cover_url?: string;
        badges?: Array<{ name: string; image: string }>;
        groups?: Array<{ name: string; icon: string }>;
    };
    _world_stats_policy?: number;
    _pending_friends?: Array<{ display_name: string; vrc_id: string; seen_at: string }>;
    _ignored_friends?: string[];
    _alert_state?: {
        active: boolean;
        type: string;
        message: string;
        at: string;
        last_sent?: Record<string, number>;
    };
}

function isPublicWorld(privacy: string): boolean {
    return privacy === 'public' || privacy === 'group_public';
}

function filteredWorldStats(src: VrcStoredState | null): NonNullable<VrcStoredState['world_stats']> {
    // Legacy aggregates lack the privacy classification of individual visits.
    return src?._world_stats_policy === 2 ? (src.world_stats || {}) : {};
}

export async function getVrcIngestSecret(env: Env): Promise<string> {
    const fromEnv = String(env.VRC_INGEST_SECRET || '').trim();
    if (fromEnv.length >= 32) return fromEnv;
    const adm = await readKind<AdminConfig | null>(env.DB, 'admin', null);
    const fromAdm = String(adm?.vrc_ingest_secret || '').trim();
    return fromAdm.length >= 32 ? fromAdm : '';
}

export function buildVrcPublicStatus(
    rawSource: VrcStoredState | null,
    rawSettings: Record<string, unknown>,
    tz: string,
    hasSecret = false
) {
    const s = sanitizeVrcSettings(rawSettings);
    const nowSec = Math.floor(Date.now() / 1000);
    const src = rawSource && typeof rawSource === 'object' && Object.keys(rawSource).length > 0 ? rawSource : null;
    const ttl = Math.max(20, Math.min(86400, Math.trunc(Number(src?.ttl_seconds || 20))));
    const staleAfter = Math.min(86400, Math.max(60, ttl * 3));
    const pollSec = Math.max(10, Math.min(30, Math.floor(ttl / 2)));

    let syncState = hasSecret ? 'unavailable' : 'unconfigured';
    let ageSec: number | null = null;
    let updatedAt = '';

    if (src && src.updated_at) {
        const parsedMs = Date.parse(src.updated_at);
        if (Number.isFinite(parsedMs)) {
            const tsSec = Math.floor(parsedMs / 1000);
            if (tsSec <= nowSec + 5) {
                ageSec = Math.max(0, nowSec - tsSec);
                updatedAt = new Date(parsedMs).toISOString();
            }
        }
    }

    const stealth = Boolean(s.stealth_mode);
    if (src) {
        if (stealth) {
            syncState = 'fresh';
            ageSec = 0;
        } else if (ageSec === null || ageSec > staleAfter) {
            syncState = 'stale';
        } else if (ageSec > ttl) {
            syncState = 'delayed';
        } else {
            syncState = 'fresh';
        }
    }

    const configured = Boolean(src || hasSecret);
    const rawStatus = String(src?.status || 'offline');
    const status = stealth ? 'offline' : (syncState === 'stale' ? 'offline' : rawStatus);
    const live = !stealth && status !== 'offline' && status !== 'unknown' && syncState !== 'stale' && Boolean(src);

    let worldLabel = '';
    if (live && s.show_world) {
        const priv = String(src?.instance_privacy || '');
        if (isPublicWorld(priv)) {
            worldLabel = String(src?.world_label || '');
        } else if (s.hide_private_world) {
            worldLabel = s.private_world_label || '私密空间';
        }
    }

    const statusDesc = live && s.show_status_desc ? String(src?.status_description || '') : '';
    const sessionSec = live && s.show_duration && typeof src?.session_seconds === 'number' ? src.session_seconds : null;

    const todayKey = formatLocalDate(Date.now(), tz);
    const hist = src?.daily_history && typeof src.daily_history === 'object' ? src.daily_history : {};
    const histToday = Math.max(0, Math.trunc(Number(hist[todayKey] || 0)));
    const storedToday = src?._raw_bridge_day && src._raw_bridge_day !== todayKey
        ? 0 : Math.max(0, Math.trunc(Number(src?.today_seconds || 0)));
    const todaySeconds = !stealth && s.show_duration && src ? Math.max(histToday, storedToday) : null;

    const heatmap: Array<{ date: string; seconds: number }> = [];
    let weekSeconds = 0;
    const topWorlds: Array<{ name: string; visits: number; seconds: number }> = [];
    const showHeatmap = !stealth && Boolean(s.show_heatmap);
    if (configured && showHeatmap) {
        for (let d = 29; d >= 0; d--) {
            const dk = formatLocalDate(Date.now() - d * 86400 * 1000, tz);
            const sec = Math.max(0, Math.trunc(Number(hist[dk] || 0)));
            heatmap.push({ date: dk, seconds: sec });
            if (d < 7) weekSeconds += sec;
        }
        const ws = filteredWorldStats(src);
        const arr = Object.entries(ws).map(([name, val]) => ({
            name,
            visits: Math.max(0, Math.trunc(Number(val?.visits || 0))),
            seconds: Math.max(0, Math.trunc(Number(val?.seconds || 0))),
        }));
        arr.sort((a, b) => b.seconds - a.seconds || b.visits - a.visits);
        topWorlds.push(...arr.slice(0, 3));
    }

    const p = src?.profile || {};
    const showCard = Boolean(s.show_profile_card);

    return {
        configured,
        available: configured && syncState !== 'stale' && syncState !== 'unconfigured',
        sync_state: syncState,
        server_time: new Date(nowSec * 1000).toISOString(),
        updated_at: stealth ? '' : updatedAt,
        age_seconds: ageSec,
        ttl_seconds: ttl,
        next_refresh_at: new Date((nowSec + pollSec) * 1000).toISOString(),
        poll_interval_seconds: pollSec,
        status,
        status_description: statusDesc,
        world_label: worldLabel,
        heatmap,
        week_seconds: weekSeconds,
        top_worlds: topWorlds,
        profile: {
            status,
            status_description: statusDesc,
            world_label: worldLabel,
            display_name: String(p.display_name || 'VRChat User'),
            bio: showCard ? String(p.bio || '') : '',
            pronouns: showCard ? String(p.pronouns || '') : '',
            joined_date: showCard ? String(p.joined_date || '') : '',
            avatar_url: String(p.avatar_url || ''),
            cover_url: showCard ? String(p.cover_url || '') : '',
            badges: showCard && Array.isArray(p.badges) ? p.badges : [],
            groups: showCard && Array.isArray(p.groups) ? p.groups : [],
            session_seconds: sessionSec,
            today_seconds: todaySeconds,
        },
        display: {
            show_world: Boolean(s.show_world),
            show_status_desc: Boolean(s.show_status_desc),
            show_duration: Boolean(s.show_duration),
            show_heatmap: showHeatmap,
            show_profile_card: showCard,
            join_me_glow: Boolean(s.join_me_glow),
        },
    };
}

export async function handleVrcStatus(req: Request, env: Env): Promise<Response> {
    if (req.method !== 'GET') {
        return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
    }
    const tz = getAppTz(env);
    const content = await getAdminContent(env);
    if (!content.vrc_public) {
        return jsonResponse({
            success: true,
            data: buildVrcPublicStatus(null, defaultVrcSettings(), tz, false),
        });
    }
    const stored = await readKind<VrcStoredState | null>(env.DB, 'vrc_status', null);
    const hasSecret = (await getVrcIngestSecret(env)).length >= 32;
    return jsonResponse({
        success: true,
        data: buildVrcPublicStatus(stored, content.vrc_settings, tz, hasSecret),
    });
}

export async function handleVrcIngest(req: Request, env: Env): Promise<Response> {
    if (req.method !== 'POST') {
        return jsonResponse({ success: false, message: 'Method Not Allowed' }, 405);
    }
    const ip = getClientIp(req);
    if (!(await checkRateLimit(env.DB, 'vrc_ingest', ip, 90, 60))) {
        return jsonResponse({ success: false, message: '操作过于频繁，请稍后再试。' }, 429);
    }

    const secret = await getVrcIngestSecret(env);
    if (secret.length < 32) {
        return jsonResponse({ success: false, message: 'VRChat ingest secret not configured.' }, 503);
    }

    const url = new URL(req.url);
    const action = url.searchParams.get('action') || 'status';
    if (!['status', 'sync_friends', 'alert', 'import_history'].includes(action)) {
        return jsonResponse({ success: false, message: 'Unsupported action.' }, 400);
    }

    const tsHeader = req.headers.get('X-VRC-Timestamp') || '';
    const nonce = req.headers.get('X-VRC-Nonce') || '';
    const sigHeader = req.headers.get('X-VRC-Signature') || '';
    if (!/^[1-9][0-9]{0,10}$/.test(tsHeader) || !/^[a-f0-9]{32}$/.test(nonce)
        || !/^[a-f0-9]{64}$/.test(sigHeader)) {
        return jsonResponse({ success: false, message: 'Invalid request signature.' }, 401);
    }
    const tsSec = Number(tsHeader);
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - tsSec) > 300) {
        return jsonResponse({ success: false, message: 'Invalid request signature.' }, 401);
    }
    const maxBytes = action === 'sync_friends' ? 262144 : action === 'import_history' ? 65536 : 16384;
    let rawBody: Uint8Array<ArrayBuffer>;
    try {
        rawBody = await readBoundedBody(req, maxBytes);
        if (rawBody.byteLength === 0) {
            return jsonResponse({ success: false, message: 'Invalid payload size.' }, 413);
        }
    } catch (err) {
        if (!(err instanceof BodyReadError)) throw err;
        return jsonResponse({ success: false, message: err.message }, err.status);
    }
    const prefix = new TextEncoder().encode(`LH-VRC-2\nPOST\n${url.pathname}\n${action}\n${tsHeader}\n${nonce}\n`);
    const signed = new Uint8Array(prefix.byteLength + rawBody.byteLength);
    signed.set(prefix);
    signed.set(rawBody, prefix.byteLength);
    const expectedSig = await hmacSha256Hex(signed, secret);
    if (!timingSafeEqual(sigHeader, expectedSig)) {
        return jsonResponse({ success: false, message: 'Invalid request signature.' }, 401);
    }

    let input: Record<string, unknown>;
    try {
        input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody)) as Record<string, unknown>;
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    } catch {
        return jsonResponse({ success: false, message: 'Invalid JSON body.' }, 400);
    }

    const tz = getAppTz(env);
    if (!(await claimReplayNonce(env.DB, 'vrc', nonce, tsSec + 301))) {
        return jsonResponse({ success: false, message: 'Replay request rejected.' }, 409);
    }

    if (action === 'sync_friends') {
        const content = await getAdminContent(env);
        const friendsEnabled = Boolean(content.vrc_settings.friend_sync_enabled);
        const favList = await readKind<Array<{ username?: string }>>(env.DB, 'favorability', []);
        const knownNames = new Set((Array.isArray(favList) ? favList : []).map((f) => String(f?.username || '').toLowerCase()).filter(Boolean));
        let added = 0;
        let pendingCount = 0;
        await updateKind<VrcStoredState>(env.DB, 'vrc_status', {}, (prev) => {
            if (!friendsEnabled) return prev;
            const ignored = new Set((prev._ignored_friends || []).map((x) => x.toLowerCase()));
            const pending = Array.isArray(prev._pending_friends) ? [...prev._pending_friends] : [];
            const pendingSet = new Set(pending.map((p) => String(p.display_name || '').toLowerCase()));
            const incoming = Array.isArray(input.friends) ? input.friends.slice(0, 1500) : [];
            const nowIso = new Date().toISOString();
            for (const f of incoming) {
                if (!f || typeof f !== 'object') continue;
                const rec = f as Record<string, unknown>;
                const name = limitStr(rec.display_name || '', 100);
                const lower = name.toLowerCase();
                if (!name || knownNames.has(lower) || ignored.has(lower) || pendingSet.has(lower)) continue;
                pendingSet.add(lower);
                pending.push({
                    display_name: name,
                    vrc_id: limitStr(rec.id || '', 64),
                    seen_at: nowIso,
                });
                added++;
                if (pending.length >= 500) break;
            }
            prev._pending_friends = pending.slice(0, 500);
            pendingCount = prev._pending_friends.length;
            return prev;
        });
        if (!friendsEnabled) {
            return jsonResponse({ success: true, skipped: true, message: 'Friend sync disabled by admin.' });
        }
        return jsonResponse({ success: true, added, pending_count: pendingCount });
    }

    if (action === 'alert') {
        const typeRaw = String(input.type || 'sync_error');
        const type = ['auth_expired', 'sync_error', 'recovered'].includes(typeRaw) ? typeRaw : 'sync_error';
        const msg = limitStr(input.message || '', 240);
        const content = await getAdminContent(env);
        const admin = await readKind<AdminConfig | null>(env.DB, 'admin', null);

        let shouldEmail = false;
        await updateKind<VrcStoredState>(env.DB, 'vrc_status', {}, (prev) => {
            const prevAlert = prev._alert_state || { active: false, type: '', message: '', at: '', last_sent: {} };
            const lastSentMap = { ...(prevAlert.last_sent || {}) };
            const lastAt = Number(lastSentMap[type] || 0);
            if (type !== 'recovered' && content.vrc_settings.alert_email_enabled && nowSec - lastAt >= 43200) {
                shouldEmail = true;
                lastSentMap[type] = nowSec;
            }
            prev._alert_state = {
                active: type !== 'recovered',
                type,
                message: msg,
                at: new Date().toISOString(),
                last_sent: lastSentMap,
            };
            return prev;
        });

        let emailed = false;
        if (shouldEmail) {
            const mailCfg = getMailConfig(env, admin);
            const recipient =
                content.vrc_settings.alert_email_to ||
                mailCfg.fromEmail ||
                content.contact.email ||
                '';
            if (isMailReady(mailCfg) && recipient) {
                const res = await sendMail(
                    mailCfg,
                    recipient,
                    `[${content.site_name}] VRChat 同步告警：${type}`,
                    `告警类型：${type}\n详情：${msg || '未知异常'}\n触发时间：${formatLocalDate(Date.now(), tz)}\n`
                );
                emailed = res.ok;
            }
        }
        return jsonResponse({ success: true, emailed });
    }

    if (action === 'import_history') {
        const mode = input.mode === 'replace' ? 'replace' : 'merge';
        const minDay = formatLocalDate(Date.now() - 90 * 86400 * 1000, tz);
        const maxDay = formatLocalDate(Date.now() + 86400 * 1000, tz);
        const todayKey = formatLocalDate(Date.now(), tz);
        let daysImported = 0;
        let worldsImported = 0;
        let daysTotal = 0;
        let worldsTotal = 0;

        await updateKind<VrcStoredState>(env.DB, 'vrc_status', {}, (prev) => {
            const hist: Record<string, number> = mode === 'replace' ? {} : { ...(prev.daily_history || {}) };
            const inHist = input.daily_history && typeof input.daily_history === 'object' ? (input.daily_history as Record<string, unknown>) : {};
            for (const [day, val] of Object.entries(inHist)) {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < minDay || day > maxDay) continue;
                const sec = Math.max(0, Math.min(86400, Math.trunc(Number(val) || 0)));
                hist[day] = mode === 'replace' ? sec : Math.max(Number(hist[day] || 0), sec);
                daysImported++;
            }
            const keepAfter = formatLocalDate(Date.now() - 60 * 86400 * 1000, tz);
            for (const k of Object.keys(hist)) {
                if (k < keepAfter) delete hist[k];
            }
            prev.daily_history = hist;

            const ws = new Map(Object.entries(mode === 'replace' ? {} : filteredWorldStats(prev)));
            const inWs = input.world_stats && typeof input.world_stats === 'object' ? (input.world_stats as Record<string, unknown>) : {};
            for (const [wNameRaw, rawVal] of Object.entries(inWs).slice(0, 50)) {
                const wName = limitStr(wNameRaw, 120);
                if (!wName || !rawVal || typeof rawVal !== 'object') continue;
                const r = rawVal as Record<string, unknown>;
                const visits = Math.max(0, Math.min(100000, Math.trunc(Number(r.visits) || 0)));
                const secs = Math.max(0, Math.min(86400000, Math.trunc(Number(r.seconds) || 0)));
                const cur = ws.get(wName) || { visits: 0, seconds: 0 };
                ws.set(wName, { visits: Math.max(cur.visits, visits), seconds: Math.max(cur.seconds, secs) });
                worldsImported++;
            }
            const sortedWs = Array.from(ws).sort((a, b) => b[1].seconds - a[1].seconds).slice(0, 30);
            prev.world_stats = Object.fromEntries(sortedWs);
            prev._world_stats_policy = 2;
            if (!prev.profile) prev.profile = {};
            const todayHist = Number(hist[todayKey] || 0);
            const curToday = Number(prev.today_seconds || 0);
            prev.today_seconds = mode === 'replace' ? Math.max(curToday, todayHist) : Math.max(curToday, todayHist);
            daysTotal = Object.keys(prev.daily_history).length;
            worldsTotal = Object.keys(prev.world_stats).length;
            return prev;
        });

        return jsonResponse({
            success: true,
            mode,
            days_imported: daysImported,
            worlds_imported: worldsImported,
            days_total: daysTotal,
            worlds_total: worldsTotal,
        });
    }

    // 默认 action=status
    const allowedStatuses = new Set(['active', 'join me', 'ask me', 'busy', 'offline']);
    const allowedPriv = new Set(['public', 'group_public', 'friends_plus', 'friends', 'invite_plus', 'invite', 'private', 'offline', '']);
    const status = allowedStatuses.has(String(input.status || '')) ? String(input.status) : 'offline';
    const priv = allowedPriv.has(String(input.instance_privacy || '')) ? String(input.instance_privacy) : '';
    const avatarUrl = input.avatar_url ? safeUrl(input.avatar_url, false, false) : '';
    const coverUrl = input.cover_url ? safeUrl(input.cover_url, false, false) : '';
    if ((input.avatar_url && !avatarUrl) || (input.cover_url && !coverUrl)) {
        return jsonResponse({ success: false, message: 'Invalid profile image URL.' }, 422);
    }

    const ttlSeconds = Math.max(10, Math.min(86400, Math.trunc(Number(input.ttl_seconds || 20))));
    const sessionSeconds = Math.max(0, Math.min(864000, Math.trunc(Number(input.session_seconds || 0))));
    const gapLimit = Math.max(600, Math.min(3600, Math.trunc(Number(input.poll_interval_seconds) || 120)) * 2);
    const previousDay = input.previous_day as { date?: string; seconds?: number; delta?: number } | undefined;
    const bridgeToday = Math.max(0, Math.min(86400, Math.trunc(Number(input.today_seconds || 0))));
    const worldLabel = isPublicWorld(priv) ? limitStr(input.world_label || '', 120) : '';

    const badges = Array.isArray(input.badges)
        ? input.badges.slice(0, 6).flatMap((b) => {
              if (!b || typeof b !== 'object') return [];
              const r = b as Record<string, unknown>;
              const img = safeUrl(r.image, false, false);
              const name = limitStr(r.name || '', 60);
              return (name || img) ? [{ name, image: img }] : [];
          })
        : [];
    const groups = Array.isArray(input.groups)
        ? input.groups.slice(0, 4).flatMap((g) => {
              if (!g || typeof g !== 'object') return [];
              const r = g as Record<string, unknown>;
              const icon = safeUrl(r.icon, false, false);
              const name = limitStr(r.name || '', 60);
              return name ? [{ name, icon }] : [];
          })
        : [];

    await updateKind<VrcStoredState>(env.DB, 'vrc_status', {}, (prev) => {
        const todayKey = formatLocalDate(Date.now(), tz);
        const hist = { ...(prev.daily_history || {}) };
        const yesterday = new Date(Date.parse(todayKey + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
        let closedDay = prev._bridge_closed_day;
        let closingDelta = 0;
        if (previousDay?.date === yesterday && closedDay !== yesterday) {
            closingDelta = Math.min(gapLimit, Math.max(0, Math.trunc(Number(previousDay.delta) || 0)));
            hist[yesterday] = Math.min(86400, Math.max((hist[yesterday] || 0) + closingDelta, Math.trunc(Number(previousDay.seconds) || 0)));
            closedDay = yesterday;
        }
        const prevRawDay = prev._raw_bridge_day || '';
        const prevRawToday = prevRawDay === todayKey ? Number(prev._raw_bridge_today || 0) : 0;
        const delta = bridgeToday >= prevRawToday
            ? Math.min(gapLimit, bridgeToday - prevRawToday)
            : Math.min(gapLimit, bridgeToday);
        const existingHistToday = Number(hist[todayKey] || 0);
        const prevEffectiveToday = prevRawDay === todayKey ? Number(prev.today_seconds || 0) : 0;
        const effectiveToday = Math.min(86400, Math.max(existingHistToday + delta, prevEffectiveToday + delta, bridgeToday));
        hist[todayKey] = effectiveToday;
        const keepAfter = formatLocalDate(Date.now() - 60 * 86400 * 1000, tz);
        for (const k of Object.keys(hist)) {
            if (k < keepAfter) delete hist[k];
        }

        const ws = new Map(Object.entries(filteredWorldStats(prev)));
        if (status !== 'offline' && worldLabel !== '') {
            const cur = ws.get(worldLabel) || { visits: 0, seconds: 0 };
            const changedWorld = prev.world_label !== worldLabel || prev.status === 'offline';
            ws.set(worldLabel, {
                visits: cur.visits + (changedWorld ? 1 : 0),
                seconds: cur.seconds + Math.min(gapLimit, delta + closingDelta),
            });
        }
        const sortedWs = Array.from(ws).sort((a, b) => b[1].seconds - a[1].seconds).slice(0, 30);

        const nextAlert = prev._alert_state?.active
            ? { ...prev._alert_state, active: false, type: 'recovered', message: 'Status heartbeat recovered', at: new Date().toISOString() }
            : prev._alert_state;

        return {
            configured: true,
            updated_at: new Date().toISOString(),
            ttl_seconds: ttlSeconds,
            status,
            status_description: limitStr(input.status_description || '', 180),
            world_label: worldLabel,
            instance_privacy: priv,
            session_seconds: sessionSeconds,
            today_seconds: effectiveToday,
            _raw_bridge_today: bridgeToday,
            _raw_bridge_day: todayKey,
            _bridge_closed_day: closedDay,
            daily_history: hist,
            world_stats: Object.fromEntries(sortedWs),
            _world_stats_policy: 2,
            profile: {
                display_name: limitStr(input.display_name || 'VRChat User', 80) || 'VRChat User',
                bio: limitStr(input.bio || '', 1200),
                pronouns: limitStr(input.pronouns || '', 60),
                joined_date: limitStr(input.joined_date || '', 30),
                avatar_url: avatarUrl,
                cover_url: coverUrl,
                badges,
                groups,
            },
            _pending_friends: prev._pending_friends || [],
            _ignored_friends: prev._ignored_friends || [],
            _alert_state: nextAlert,
        };
    });

    const content = await getAdminContent(env);
    return jsonResponse({ success: true, friend_sync_enabled: Boolean(content.vrc_settings.friend_sync_enabled) });
}
