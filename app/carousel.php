<?php
declare(strict_types=1);

/**
 * 首页照片轮播设置与目录投影
 */

function lh_carousel_defaults(): array
{
    return [
        'enabled'   => false,
        'source'    => 'all',
        'album_ids' => [],
        'node_keys' => [],
        'photo_keys'=> [],
        'interval'  => 6,
        'order'     => 'wall',
    ];
}

function lh_carousel_settings(): array
{
    return array_replace(lh_carousel_defaults(), lh_read('carousel'));
}

function lh_carousel_image_url($value): string
{
    if (!is_string($value)) {
        return '';
    }
    return lh_safe_url($value, true);
}

function lh_carousel_catalog(): array
{
    $albums = [];
    $photos = [];

    foreach (lh_read('photos') as $albumIndex => $album) {
        if (!is_array($album)) {
            continue;
        }
        $id = (string) ($album['id'] ?? 'album_' . $albumIndex);
        $title = lh_limit_str((string) ($album['title'] ?? '未命名相册'), 100);
        $nodes = [];
        $photoIndex = 0;
        $total = 0;

        $append = static function ($items, string $nodeKey, string $nodeTitle) use (&$photos, &$photoIndex, &$total, $id, $title): int {
            $count = 0;
            foreach ((array) $items as $photo) {
                $index = $photoIndex++;
                if (!is_array($photo) || ($url = lh_carousel_image_url($photo['url'] ?? '')) === '') {
                    continue;
                }
                $preview = lh_carousel_image_url($photo['preview_url'] ?? '') ?: $url;
                $thumb = lh_carousel_image_url($photo['thumbnail'] ?? '') ?: $preview;
                $photos[] = [
                    'key'         => hash('sha256', $url),
                    'url'         => $url,
                    'preview_url' => $preview,
                    'thumbnail'   => $thumb,
                    'caption'     => lh_limit_str((string) ($photo['caption'] ?? ''), 200),
                    'album_id'    => $id,
                    'album_title' => $title,
                    'node_key'    => $nodeKey,
                    'node_title'  => $nodeTitle,
                    'link'        => 'photowall.html?album=' . rawurlencode($id) . '&photo=' . $index
                        . (isset($photo['id']) ? '&photo_id=' . rawurlencode((string) $photo['id']) : ''),
                ];
                $total++;
                $count++;
            }
            return $count;
        };

        foreach ((array) ($album['timeline'] ?? []) as $nodeIndex => $node) {
            if (!is_array($node)) {
                continue;
            }
            $nodeKey = hash('sha256', $id . '|' . (string) ($node['id'] ?? 'node_' . $nodeIndex));
            $nodeTitle = lh_limit_str((string) ($node['title'] ?? '未命名节点'), 100);
            $count = $append($node['photos'] ?? [], $nodeKey, $nodeTitle);
            $nodes[] = [
                'key'   => $nodeKey,
                'title' => $nodeTitle,
                'date'  => lh_limit_str((string) ($node['date'] ?? ''), 30),
                'count' => $count,
            ];
        }
        $append($album['photos'] ?? [], '', '未归档照片');
        $albums[] = ['id' => $id, 'title' => $title, 'count' => $total, 'nodes' => $nodes];
    }

    return ['albums' => $albums, 'photos' => $photos];
}

function lh_carousel_public(?array $settings = null, ?array $catalog = null): array
{
    $settings = $settings ?? lh_carousel_settings();
    if (empty($settings['enabled'])) {
        return ['enabled' => false, 'photos' => [], 'interval' => 6, 'order' => 'wall'];
    }
    $catalog = $catalog ?? lh_carousel_catalog();
    $output = [];
    $seen = [];
    $source = (string) ($settings['source'] ?? 'all');

    foreach ($catalog['photos'] as $photo) {
        $chosen = $source === 'all'
            || ($source === 'albums' && in_array($photo['album_id'], (array) ($settings['album_ids'] ?? []), true))
            || ($source === 'nodes' && in_array($photo['node_key'], (array) ($settings['node_keys'] ?? []), true))
            || ($source === 'photos' && in_array($photo['key'], (array) ($settings['photo_keys'] ?? []), true));
        if (!$chosen || isset($seen[$photo['key']])) {
            continue;
        }
        $seen[$photo['key']] = true;
        unset($photo['node_key']);
        $output[] = $photo;
    }

    return [
        'enabled'  => true,
        'photos'   => $output,
        'interval' => max(3, min(30, (int) ($settings['interval'] ?? 6))),
        'order'    => ($settings['order'] ?? '') === 'random' ? 'random' : 'wall',
    ];
}

function lh_carousel_validate(array $body, array $catalog): array
{
    if (
        !isset($body['enabled']) || !is_bool($body['enabled']) ||
        !in_array($body['source'] ?? '', ['all', 'albums', 'nodes', 'photos'], true) ||
        !is_int($body['interval'] ?? null) || $body['interval'] < 3 || $body['interval'] > 30 ||
        !in_array($body['order'] ?? '', ['wall', 'random'], true)
    ) {
        throw new InvalidArgumentException('请检查轮播开关、范围和切换间隔（3–30 秒）。');
    }

    $known = [
        'album_ids'  => array_column($catalog['albums'], 'id'),
        'node_keys'  => [],
        'photo_keys' => array_column($catalog['photos'], 'key'),
    ];
    foreach ($catalog['albums'] as $album) {
        $known['node_keys'] = array_merge($known['node_keys'], array_column($album['nodes'], 'key'));
    }

    $next = [
        'enabled'  => $body['enabled'],
        'source'   => $body['source'],
        'interval' => $body['interval'],
        'order'    => $body['order'],
    ];

    foreach ($known as $field => $validValues) {
        if (!is_array($body[$field] ?? null) || count($body[$field]) > 5000) {
            throw new InvalidArgumentException('所选图片范围格式无效。');
        }
        $selected = [];
        foreach ($body[$field] as $key) {
            if (!is_string($key) || !in_array($key, $validValues, true)) {
                throw new InvalidArgumentException('所选相册或照片已不存在，请刷新后重试。');
            }
            if (!in_array($key, $selected, true)) {
                $selected[] = $key;
            }
        }
        $next[$field] = $selected;
    }

    if ($next['enabled'] && $next['source'] !== 'all' && !lh_carousel_public($next, $catalog)['photos']) {
        throw new InvalidArgumentException('请至少选择一张照片，或先关闭首页轮播。');
    }
    return $next;
}
