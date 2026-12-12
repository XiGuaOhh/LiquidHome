<?php
declare(strict_types=1);

/**
 * PHP 的既有格式是单份 posts JSON。索引只保存可见性、排序、图片候选和原文的字节范围。
 * 以原文摘要校验版本，兼容并发替换、回滚、手工换文件以及同一秒内多次修改。
 */
function lh_build_post_index(string $raw, array $posts): array
{
    $records = [];
    $media = [];
    $cursor = 0;
    $canonical = true;
    foreach ($posts as $key => $post) {
        if (!is_array($post) || empty($post['published']) || !isset($post['id'])) {
            continue;
        }
        $id = (string) $post['id'];
        $row = array_intersect_key($post, array_flip(['published', 'scheduled_at', 'created_at', 'pinned']));
        $row['key'] = $key;
        // 移除独立数组包装的 "[\n" 与 "\n]"，保留元素原有缩进和转义。
        $encoded = substr(lh_encode_json([$post]), 2, -2);
        $position = $canonical ? strpos($raw, $encoded, $cursor) : false;
        if ($position === false) {
            // 兼容手工压缩、修改缩进等旧 JSON。仅使用当次解码结果，不缓存失效的偏移。
            $canonical = false;
        } else {
            $row['start'] = $position;
            $row['length'] = strlen($encoded);
            $cursor = $position + $row['length'];
        }
        $records[$id] = $row;
        preg_match_all('~(?:cover|pimg)_[a-f0-9]+\.(?:jpe?g|png|gif|webp)~i', (string) ($post['content'] ?? ''), $files);
        $files[0][] = lh_post_media_name((string) ($post['cover'] ?? ''));
        foreach (array_unique($files[0]) as $file) {
            if ($file !== '') $media[$file][] = $id;
        }
    }
    uasort($records, 'lh_post_order');
    return compact('records', 'media', 'canonical');
}

function lh_indexed_posts(?string $id = null, ?string $file = null, int $offset = 0, int $limit = 0): array
{
    if (lh_storage_driver() === 'file') {
        $path = lh_storage_path('posts');
        if (!is_file($path)) return [];
        // 在同一个文件句柄上校验和读取，防止原子替换后把旧版偏移套到新版正文。
        $stream = @fopen($path, 'rb');
        if (!$stream) throw new RuntimeException('无法读取文章文件。');
        $context = hash_init('sha256');
        if (hash_update_stream($context, $stream) !== fstat($stream)['size']) {
            throw new RuntimeException('文章文件读取不完整。');
        }
        $digest = hash_final($context);
    } else {
        $raw = lh_db_read_payload('posts') ?? '';
        if ($raw === '') return [];
        $digest = hash('sha256', $raw);
    }
    $cache = LH_STORAGE_DIR . '/.posts-index-v1.json';
    $index = json_decode((string) @file_get_contents($cache), true);
    if (($index['digest'] ?? '') !== $digest || !is_array($index['records'] ?? null) || !is_array($index['media'] ?? null)) {
        $raw ??= stream_get_contents($stream, -1, 0);
        if ($raw === false) throw new RuntimeException('无法读取文章文件。');
        if (trim($raw) === '') return [];
        $posts = json_decode(preg_replace('/^\xEF\xBB\xBF/', '', $raw) ?? $raw, true, 512, JSON_THROW_ON_ERROR);
        if (!is_array($posts)) throw new RuntimeException('文章格式无效。');
        $index = lh_build_post_index($raw, $posts);
        if ($index['canonical']) {
            try {
                lh_atomic_write($cache, ['digest' => $digest] + $index);
            } catch (RuntimeException $e) {
                // 只读部署也应能用本次内存索引正常访问。
            }
        }
    }
    $ids = $id !== null ? [$id] : ($file !== null ? ($index['media'][$file] ?? []) : array_keys($index['records']));
    $found = [];
    foreach ($ids as $candidate) {
        $meta = $index['records'][$candidate] ?? null;
        if (!$meta || !lh_post_is_public($meta)) continue;
        if ($offset > 0) {
            --$offset;
            continue;
        }
        if (isset($posts)) {
            $post = $posts[$meta['key']];
        } else {
            $slice = isset($stream)
                ? stream_get_contents($stream, $meta['length'], $meta['start'])
                : substr($raw, $meta['start'], $meta['length']);
            if ($slice === false) throw new RuntimeException('无法读取指定文章。');
            $post = json_decode($slice, true, 512, JSON_THROW_ON_ERROR);
        }
        if (!is_array($post) || ($post['id'] ?? null) !== (string) $candidate || !lh_post_is_public($post)) continue;
        $found[] = $post;
        if ($limit && count($found) === $limit) break;
    }
    return $found;
}
