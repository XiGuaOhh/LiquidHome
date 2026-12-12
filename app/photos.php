<?php
declare(strict_types=1);

// PHP 的关联数组解码会把 {} 和 [] 都变成 []，校验过后才能转换。
function lh_assert_album_lists(mixed $albums): void
{
    if (!is_array($albums)) {
        throw new InvalidArgumentException('相册列表格式无效。');
    }
    $checkGroup = static function ($group): void {
        if (!$group instanceof stdClass || (property_exists($group, 'photos') && !is_array($group->photos))) {
            throw new InvalidArgumentException('相册或照片列表格式无效。');
        }
        foreach ($group->photos ?? [] as $photo) {
            if (!$photo instanceof stdClass || !is_string($photo->url ?? null) || trim($photo->url) === '') {
                throw new InvalidArgumentException('照片格式无效。');
            }
        }
    };
    foreach ($albums as $album) {
        $checkGroup($album);
        if (property_exists($album, 'timeline') && !is_array($album->timeline)) {
            throw new InvalidArgumentException('相册时间线格式无效。');
        }
        foreach ($album->timeline ?? [] as $node) $checkGroup($node);
    }
}

function lh_decode_stored_albums(string $raw): array
{
    try {
        lh_assert_album_lists(json_decode($raw));
    } catch (InvalidArgumentException $e) {
        throw new RuntimeException('照片墙存储数据格式无效。', 0, $e);
    }
    return json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
}

// 保存、备份恢复与历史恢复共用同一套校验，整批拒绝，避免只写入部分相册。
function lh_photo_list($rows, int $limit, string $name): array
{
    if (!is_array($rows) || !array_is_list($rows)) {
        throw new InvalidArgumentException($name . '格式无效。');
    }
    if (count($rows) > $limit) {
        throw new InvalidArgumentException($name . '数量不能超过 ' . $limit . '。');
    }
    return $rows;
}

function lh_photo_text($value, int $limit): string
{
    if (!is_scalar($value) || lh_strlen((string) $value) > $limit) {
        throw new InvalidArgumentException('相册字段格式无效或长度超过 ' . $limit . ' 个字符。');
    }
    return (string) $value;
}

function lh_photo_id($value, string $prefix = ''): string
{
    if (($value === '' || $value === null) && $prefix !== '') {
        return $prefix . '_' . bin2hex(random_bytes(6));
    }
    if (!is_string($value) || !preg_match('/^[a-zA-Z0-9_-]{1,120}$/D', $value)) {
        throw new InvalidArgumentException('无效的相册、节点或照片 ID。');
    }
    return $value;
}

function lh_photo_items($value): array
{
    $photos = [];
    foreach (lh_photo_list($value, 50000, '照片') as $row) {
        if (!is_array($row)) {
            throw new InvalidArgumentException('照片格式无效。');
        }
        $item = ['caption' => lh_photo_text($row['caption'] ?? '', 200)];
        if (isset($row['id']) && $row['id'] !== '') {
            $item['id'] = lh_photo_id($row['id']);
        }
        foreach (['url', 'thumbnail', 'preview_url'] as $field) {
            if ($field !== 'url' && ($row[$field] ?? '') === '') continue;
            $url = is_string($row[$field] ?? null) ? lh_safe_url($row[$field], true) : '';
            if ($url === '') {
                throw new InvalidArgumentException('包含无效的照片地址。');
            }
            $item[$field] = $url;
        }
        $photos[] = $item;
    }
    return $photos;
}

function lh_photo_groups($value, bool $albums): array
{
    $ids = [];
    $groups = [];
    foreach (lh_photo_list($value, 5000, $albums ? '相册' : '时间线节点') as $row) {
        if (!is_array($row)) {
            throw new InvalidArgumentException('相册或节点格式无效。');
        }
        $id = lh_photo_id($row['id'] ?? null, $albums ? 'album' : 'node');
        if (isset($ids[$id])) {
            throw new InvalidArgumentException('相册或节点 ID 重复。');
        }
        $ids[$id] = true;
        $title = lh_photo_text($row['title'] ?? '', 120);
        if (trim($title) === '') {
            throw new InvalidArgumentException('相册或节点标题不能为空。');
        }
        $group = [
            'id' => $id,
            'title' => $title,
            'date' => lh_photo_text($row['date'] ?? '', 40),
            'description' => lh_photo_text($row['description'] ?? '', 500),
            'photos' => lh_photo_items(array_key_exists('photos', $row) ? $row['photos'] : []),
        ];
        if ($albums) {
            $group['timeline'] = lh_photo_groups(array_key_exists('timeline', $row) ? $row['timeline'] : [], false);
        }
        $groups[] = $group;
    }
    return $groups;
}

function lh_sanitize_albums(array $value): array
{
    $albums = lh_photo_groups($value, true);
    $encoded = json_encode($albums, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_LINE_TERMINATORS | JSON_THROW_ON_ERROR);
    if (strlen($encoded) > 1999000) {
        throw new InvalidArgumentException('相册数据超过 1,999,000 字节存储上限，未写入。');
    }
    return $albums;
}
