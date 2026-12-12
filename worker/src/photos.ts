import { randomHex, safeUrl } from './security';

export interface PhotoItem {
    id?: string;
    url: string;
    caption?: string;
    thumbnail?: string;
    preview_url?: string;
}

interface PhotoGroup {
    id: string;
    title: string;
    date: string;
    description: string;
    photos: PhotoItem[];
}

export interface AlbumItem extends PhotoGroup {
    timeline: PhotoGroup[];
}

export function validAlbumLists(value: unknown): value is AlbumItem[] {
    const group = (g: any) => g && typeof g === 'object' && !Array.isArray(g)
        && (g.photos === undefined || (Array.isArray(g.photos)
            && g.photos.every((p: PhotoItem) => typeof p?.url === 'string' && p.url.trim())));
    return Array.isArray(value) && value.every(a => group(a)
        && (a.timeline === undefined || (Array.isArray(a.timeline) && a.timeline.every(group))));
}

function entries(value: unknown, limit: number, label: string): Record<string, unknown>[] {
    if (!Array.isArray(value) || value.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
        throw new Error(`${label}格式无效。`);
    }
    if (value.length > limit) throw new Error(`${label}数量不能超过 ${limit}。`);
    return value;
}

function text(value: unknown, limit: number): string {
    const s = String(value ?? '');
    if (Array.from(s).length > limit) throw new Error(`相册字段长度超过 ${limit} 个字符，无法保存。`);
    return s;
}

function identifier(value: unknown, prefix: string): string {
    if (!value && prefix) return `${prefix}_${randomHex(6)}`;
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,120}$/.test(value)) throw new Error('无效的相册、节点或照片 ID。');
    return value;
}

function photo(p: Record<string, unknown>): PhotoItem {
    const item: PhotoItem = { url: '', caption: text(p.caption, 200) };
    if (p.id) item.id = identifier(p.id, '');
    for (const field of ['url', 'thumbnail', 'preview_url'] as const) {
        if (field !== 'url' && !p[field]) continue;
        const url = safeUrl(p[field], true);
        if (!url) throw new Error('包含无效的照片地址。');
        item[field] = url;
    }
    return item;
}

function groups(value: unknown, timeline: true): AlbumItem[];
function groups(value: unknown, timeline: false): PhotoGroup[];
function groups(value: unknown, timeline: boolean): PhotoGroup[] {
    const ids = new Set<string>();
    return entries(value, 5000, timeline ? '相册' : '时间线节点').map((row) => {
        const id = identifier(row.id, timeline ? 'album' : 'node');
        if (ids.has(id)) throw new Error('相册或节点 ID 重复。');
        ids.add(id);
        const title = text(row.title, 120);
        if (!title.trim()) throw new Error('相册或节点标题不能为空。');
        const group = {
            id, title, date: text(row.date, 40), description: text(row.description, 500),
            photos: entries(row.photos === undefined ? [] : row.photos, 50000, '照片').map(photo),
        };
        return timeline ? { ...group, timeline: groups(row.timeline === undefined ? [] : row.timeline, false) } : group;
    });
}

// 相册保存、备份恢复、历史恢复使用同一个校验器。为 D1 的行元数据预留空间。
export function sanitizeAlbums(value: unknown): AlbumItem[] {
    const albums = groups(value, true);
    if (new TextEncoder().encode(JSON.stringify(albums)).length > 1_999_000) {
        throw new Error('相册数据超过 1,999,000 字节存储上限，未写入。');
    }
    return albums;
}
