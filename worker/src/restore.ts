import { applyContentSettings, defaultContent, type PostItem } from './content';
import { sanitizeAlbums } from './photos';
import { limitStr, safeUrl, sanitizeHtml } from './security';

const hash = /^[a-f0-9]{64}$/i;
const id = /^[a-zA-Z0-9_-]{1,120}$/;
const day = /^\d{4}-\d{2}-\d{2}$/;
const reactions = ['heart', 'hug', 'sparkles'] as const;
const MAX_SINGLE_POST_BYTES = 1500 * 1024;
const textEncoder = new TextEncoder();

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function rows(value: unknown, limit: number, label = '数据条目'): Record<string, unknown>[] {
    if (!Array.isArray(value)) throw new Error('备份中列表格式无效，已中止恢复。');
    if (value.length > limit) {
        throw new Error(`备份中 ${label} 数量 (${value.length}) 超过允许上限 (${limit})，已中止恢复以防截断丢数据。`);
    }
    return value.filter((row) => row && typeof row === 'object' && !Array.isArray(row));
}

function tokens(value: unknown, pattern: RegExp, limit: number, label = '标识列表'): string[] {
    if (!Array.isArray(value)) return [];
    if (value.length > limit) {
        throw new Error(`备份中 ${label} 数量 (${value.length}) 超过允许上限 (${limit})，已中止恢复以防截断丢数据。`);
    }
    return [...new Set(value.filter((v): v is string => typeof v === 'string' && pattern.test(v)))];
}

function number(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
    return Math.max(min, Math.min(max, Math.trunc(Number(value) || 0)));
}

export function markdownSource(value: unknown): string {
    if (typeof value !== 'string' || Array.from(value).length > 200000) {
        throw new Error('Markdown 原文必须是文字，最多 200,000 个字符。');
    }
    return value;
}

export function postTags(value: unknown): string[] {
    if (!Array.isArray(value) || value.length > 50) throw new Error('文章标签必须为列表，最多 50 项。');
    const tags = new Set<string>();
    for (const raw of value) {
        if (typeof raw !== 'string' || Array.from(raw.trim()).length > 30) throw new Error('每个文章标签最多 30 个字符。');
        if (raw.trim()) tags.add(raw.trim());
    }
    return [...tags];
}

export function favorabilityName(value: unknown): string {
    const name = String(value ?? '').trim();
    return Array.from(name).length <= 100 ? name : '';
}

export function sanitizeRestoredKind(kind: string, value: unknown): unknown {
    const body = record(value);
    if (value === null || typeof value !== 'object') {
        throw new Error('备份包含无效的栏目数据。');
    }
    switch (kind) {
        case 'content':
            return applyContentSettings(defaultContent(), body);
        case 'posts': {
            const posts = rows(value, 50000, '文章');
            if (!Array.isArray(value) || posts.length !== value.length) throw new Error('备份中的文章记录格式无效。');
            const seen = new Set<string>();
            return posts.map((p): PostItem => {
                if (typeof p.id !== 'string' || !id.test(p.id) || seen.has(p.id)) throw new Error('备份中的文章 ID 无效或重复，已中止恢复。');
                seen.add(p.id);
                const format = p.format === 'markdown' ? 'markdown' : 'html';
                const rawMd = format === 'markdown' ? markdownSource(p.content_md ?? '') : '';
                const rawContent = String(p.content ?? '');
                if (textEncoder.encode(rawContent).byteLength > MAX_SINGLE_POST_BYTES * 2) {
                    throw new Error('备份中的单篇文章 HTML 内容过大，超过允许上限。');
                }
                const item: PostItem = {
                    id: String(p.id), title: limitStr(p.title, 150), subtitle: limitStr(p.subtitle, 250),
                    category: limitStr(p.category, 40) || '默认',
                    post_type: ['article', 'moment', 'note'].includes(String(p.post_type)) ? String(p.post_type) : 'article',
                    format,
                    content_md: rawMd,
                    content: sanitizeHtml(rawContent),
                    cover: safeUrl(p.cover, true), tags: postTags(p.tags ?? []),
                    published: p.published === true, pinned: p.pinned === true, novel_mode: p.novel_mode === true,
                    chars_per_page: number(p.chars_per_page || 1800, 300, 10000),
                    scheduled_at: limitStr(p.scheduled_at, 40), created_at: limitStr(p.created_at, 40), updated_at: limitStr(p.updated_at, 40),
                };
                if (textEncoder.encode(JSON.stringify(item)).byteLength > MAX_SINGLE_POST_BYTES) {
                    throw new Error(`备份中的文章 "${item.title || item.id}" 体积超过 1.5 MB 限制。`);
                }
                return item;
            });
        }
        case 'photos':
            return sanitizeAlbums(value);
        case 'carousel':
            return {
                enabled: body.enabled === true, source: ['albums', 'nodes', 'photos'].includes(String(body.source)) ? body.source : 'all',
                album_ids: tokens(body.album_ids, id, 50000, '轮播相册列表'), node_keys: tokens(body.node_keys, hash, 50000, '轮播节点列表'),
                photo_keys: tokens(body.photo_keys, hash, 50000, '轮播照片列表'), interval: number(body.interval || 6, 3, 60),
                order: body.order === 'random' ? 'random' : 'wall',
            };
        case 'music': {
            const entries = Object.entries(body);
            if (entries.length > 10000) {
                throw new Error(`备份中音乐歌词条目 (${entries.length}) 超过允许上限 (10000)。`);
            }
            return Object.fromEntries(entries.flatMap(([url, note]) => {
                const safe = safeUrl(url, true);
                return safe ? [[safe, { lyrics: limitStr(record(note).lyrics, 30000), updated_at: limitStr(record(note).updated_at, 40) }]] : [];
            }));
        }
        case 'favorability': {
            const names = new Set<string>();
            return rows(value, 50000, '好感度记录').map((r) => {
                const username = favorabilityName(r.username);
                const key = username.toLowerCase();
                if (!username || names.has(key)) throw new Error('好感度用户名为空、重复或超过 100 个字符，已中止恢复。');
                names.add(key);
                return { username, score: number(r.score ?? -1, -1, 100), update_date: limitStr(r.update_date, 40) };
            });
        }
        case 'guest_messages':
            return rows(value, 10000, '访客快捷留言').map((m) => ({
                id: limitStr(m.id, 120), message: limitStr(m.message, 2000), time: limitStr(m.time, 40), read: m.read === true,
            }));
        case 'messages':
            return rows(value, 10000, '站内留言').map((m) => ({
                id: limitStr(m.id, 120), name: limitStr(m.name, 50), contact: limitStr(m.contact, 254),
                message: limitStr(m.message, 2000), time: limitStr(m.time, 40), read: m.read === true,
                reply: limitStr(m.reply, 2000), reply_time: limitStr(m.reply_time, 40), public_reply: m.public_reply === true,
                image: typeof m.image === 'string' && /^msg_[a-f0-9]+\.(?:jpe?g|png|gif|webp)$/i.test(m.image) ? m.image : '',
            }));
        case 'wall':
            return rows(value, 50000, '留言墙消息').map((w) => {
                const rawVotes = Object.entries(record(w.votes));
                if (rawVotes.length > 10000) {
                    throw new Error(`备份中留言点赞记录 (${rawVotes.length}) 超过上限 (10000)。`);
                }
                const cleanVotes = Object.fromEntries(rawVotes
                    .filter(([key]) => hash.test(key))
                    .map(([key, votes]): [string, string[]] => [key, tokens(votes, /^(heart|hug|sparkles)$/, 3, '表情投票')])
                    .filter(([, votes]) => votes.length > 0));
                const voteCounts: Record<string, number> = { heart: 0, hug: 0, sparkles: 0 };
                for (const list of Object.values(cleanVotes)) {
                    for (const emoji of list) voteCounts[emoji] = (voteCounts[emoji] || 0) + 1;
                }
                const hasReactions = Boolean(w.reactions && typeof w.reactions === 'object' && !Array.isArray(w.reactions));
                const rawReactions = record(w.reactions);
                return {
                    id: limitStr(w.id, 120), name: limitStr(w.name, 50), message: limitStr(w.message, 1000),
                    time: limitStr(w.time, 40), pinned: w.pinned === true, deleted: w.deleted === true,
                    visibility: w.visibility === 'public' ? 'public' : 'private',
                    status: ['approved', 'rejected'].includes(String(w.status)) ? w.status : 'pending',
                    reply: limitStr(w.reply, 1000),
                    reactions: Object.fromEntries(reactions.map((emoji) => [
                        emoji,
                        hasReactions ? Math.max(number(rawReactions[emoji]), voteCounts[emoji]) : voteCounts[emoji],
                    ])),
                    votes: cleanVotes,
                };
            });
        case 'stats':
            return Object.fromEntries(Object.entries(body).filter(([date]) => day.test(date)).sort().slice(-3650).map(([date, entry]) => {
                const stat = record(entry);
                const uv = tokens(stat.uv_hashes ?? stat.uv, hash, 50000, '访客哈希');
                return [date, { pv: number(stat.pv), uv_count: Math.max(uv.length, number(stat.uv_count)), ...(uv.length ? { uv_hashes: uv } : {}) }];
            }));
        default:
            throw new Error('备份包含不支持的栏目。');
    }
}
