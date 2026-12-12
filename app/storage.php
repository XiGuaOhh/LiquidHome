<?php
declare(strict_types=1);

/**
 * 隔离式存储与版本快照引擎
 * 所有敏感 JSON、密钥、锁文件与历史快照均存储在 Web 根目录之外的 storage/
 */

function lh_storage_files(): array
{
    return [
        'admin'          => 'admin.json',
        'content'        => 'content.json',
        'posts'          => 'posts.json',
        'photos'         => 'photo_wall.json',
        'wall'           => 'community_wall.json',
        'guest_messages' => 'guest_messages.json',
        'messages'       => 'messages.json',
        'favorability'   => 'favorability.json',
        'music'          => 'music_library.json',
        'carousel'       => 'home_carousel.json',
        'stats'          => 'stats.json',
        'operation_logs' => 'operation_logs.json',
        'limits'         => 'feature_limits.json',
        'vrc_status'     => 'vrc_status.json',
        'netease'        => 'netease.json',
    ];
}

function lh_ensure_dir(string $dir, int $mode = 0750): void
{
    if (!is_dir($dir) && !@mkdir($dir, $mode, true) && !is_dir($dir)) {
        throw new RuntimeException('存储目录不可写：' . basename($dir));
    }
}

function lh_storage_path(string $kind): string
{
    $map = lh_storage_files();
    if (!isset($map[$kind])) {
        throw new InvalidArgumentException('不支持的数据类型。');
    }
    return LH_STORAGE_DIR . '/' . $map[$kind];
}

function lh_encode_json(array $value): string
{
    $json = json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
    if ($json === false) {
        throw new RuntimeException('JSON 数据编码失败。');
    }
    return $json;
}

function lh_read_json_file(string $path, array $default = []): array
{
    if (!is_file($path)) {
        if ($path === lh_storage_path('photos') && (file_exists($path) || is_link($path) || is_file(lh_install_lock_path()))) {
            throw new RuntimeException('无法读取照片墙文件。');
        }
        return $default;
    }
    $raw = @file_get_contents($path);
    if ($raw === false) {
        throw new RuntimeException('无法读取数据文件：' . basename($path));
    }
    $clean = preg_replace('/^\xEF\xBB\xBF/', '', $raw) ?? $raw;
    if ($path === lh_storage_path('photos')) return lh_decode_stored_albums($clean);
    if (trim($clean) === '') {
        return $default;
    }
    $decoded = json_decode($clean, true);
    if (!is_array($decoded)) {
        throw new RuntimeException('数据文件格式无效：' . basename($path));
    }
    return $decoded;
}

function lh_storage_driver(): string
{
    $cfg = lh_db_config();
    return in_array($cfg['driver'] ?? '', ['mysql', 'sqlite', 'file'], true) ? (string) $cfg['driver'] : 'file';
}

function lh_install_lock_path(): string
{
    return LH_STORAGE_DIR . '/install.lock';
}

function lh_read(string $kind, array $default = []): array
{
    if (lh_storage_driver() !== 'file') {
        lh_storage_path($kind);
        return lh_db_read_kind($kind, $default);
    }
    return lh_read_json_file(lh_storage_path($kind), $default);
}

function lh_atomic_write_raw(string $path, string $raw, int $mode = 0600): void
{
    lh_ensure_dir(dirname($path), 0750);
    $temp = $path . '.' . bin2hex(random_bytes(8)) . '.tmp';
    try {
        if (@file_put_contents($temp, $raw, LOCK_EX) !== strlen($raw) || !@rename($temp, $path)) {
            throw new RuntimeException('写入数据文件失败，请检查 storage 目录权限。');
        }
        @chmod($path, $mode);
    } finally {
        if (is_file($temp)) {
            @unlink($temp);
        }
    }
}

function lh_atomic_write(string $path, array $value, int $mode = 0600): void
{
    lh_atomic_write_raw($path, lh_encode_json($value), $mode);
}

function lh_snapshot_kinds(): array
{
    return ['posts', 'photos', 'content', 'wall', 'music', 'carousel', 'favorability', 'messages', 'guest_messages'];
}

function lh_version_kind(string $id): ?string
{
    $pattern = '/^\d{14}_(' . implode('|', lh_snapshot_kinds()) . ')_[a-f0-9]{12}$/D';
    return preg_match($pattern, $id, $match) === 1 ? $match[1] : null;
}

function lh_is_valid_version_id(string $id): bool
{
    return lh_version_kind($id) !== null;
}

function lh_update(string $kind, callable $mutator, bool $snapshot = false, string $snapshotLabel = '内容修改前'): array
{
    lh_storage_path($kind);
    if (lh_storage_driver() !== 'file') {
        return lh_db_update_kind($kind, $mutator, $snapshot, $snapshotLabel);
    }

    return lh_update_local_file(lh_storage_path($kind), $kind, $mutator, $snapshot, $snapshotLabel);
}

/** 安装限流和待清理列表始终使用私有本地文件，不依赖站点数据库。 */
function lh_update_local_file(string $path, string $kind, callable $mutator, bool $snapshot = false, string $snapshotLabel = '内容修改前'): array
{
    lh_ensure_dir(LH_STORAGE_DIR, 0750);
    $lockDir = LH_STORAGE_DIR . '/.locks';
    lh_ensure_dir($lockDir, 0750);

    $lockFile = $lockDir . '/' . $kind . '.lock';
    $lock = @fopen($lockFile, 'c');
    if (!$lock || !@flock($lock, LOCK_EX)) {
        if ($lock) {
            fclose($lock);
        }
        throw new RuntimeException('数据正在被其他请求修改，请稍后重试。');
    }

    try {
        $previous = lh_read_json_file($path);
        $next = $mutator($previous);
        if (!is_array($next)) {
            throw new RuntimeException('数据更新器返回了无效格式。');
        }
        if ($next !== $previous || !is_file($path)) {
            if ($snapshot && is_file($path) && in_array($kind, lh_snapshot_kinds(), true)) {
                lh_snapshot($kind, $previous, $snapshotLabel);
            }
            lh_atomic_write($path, $next, 0600);
        }
        return $next;
    } finally {
        @flock($lock, LOCK_UN);
        @fclose($lock);
    }
}

final class LhIncompleteRestore extends RuntimeException {}

function lh_file_restore_kinds_atomic(array $staged, string $snapshotLabel = '恢复内容备份前自动快照'): void
{
    if (!$staged) {
        return;
    }

    lh_ensure_dir(LH_STORAGE_DIR, 0750);
    $lockDir = LH_STORAGE_DIR . '/.locks';
    lh_ensure_dir($lockDir, 0750);

    $encodedMap = [];
    foreach ($staged as $kind => $payload) {
        lh_storage_path((string) $kind);
        if (!is_array($payload)) {
            throw new RuntimeException('恢复数据格式无效：' . (string) $kind);
        }
        $encodedMap[$kind] = lh_encode_json($payload);
    }

    $kinds = array_keys($staged);
    sort($kinds, SORT_STRING);
    $lockPaths = array_merge([$lockDir . '/_restore.lock'], array_map(static fn(string $k): string => $lockDir . '/' . $k . '.lock', $kinds));
    $locks = [];

    try {
        foreach ($lockPaths as $lp) {
            $h = @fopen($lp, 'c');
            if (!$h || !@flock($h, LOCK_EX)) {
                if ($h) {
                    @fclose($h);
                }
                throw new RuntimeException('数据正在被其他请求修改，请稍后重试。');
            }
            $locks[] = $h;
        }

        $baselines = [];
        foreach ($staged as $kind => $payload) {
            $path = lh_storage_path((string) $kind);
            $existed = is_file($path);
            $raw = null;
            $previous = [];
            if ($existed) {
                $raw = @file_get_contents($path);
                if ($raw === false) {
                    throw new RuntimeException('无法读取恢复前的数据文件：' . basename($path));
                }
                $previous = lh_read_json_file($path);
            }
            $baselines[$kind] = [
                'path'     => $path,
                'existed'  => $existed,
                'raw'      => $raw,
                'previous' => $previous,
            ];
        }

        $written = [];
        $createdSnapshots = [];
        $snapshotKinds = [];
        try {
            foreach ($staged as $kind => $payload) {
                $base = $baselines[$kind];
                if ($payload === $base['previous'] && $base['existed']) {
                    continue;
                }
                if ($base['existed'] && in_array((string) $kind, lh_snapshot_kinds(), true)) {
                    $createdSnapshots[] = lh_snapshot((string) $kind, $base['previous'], $snapshotLabel, true);
                    $snapshotKinds[] = (string) $kind;
                }
                lh_atomic_write_raw($base['path'], $encodedMap[$kind], 0600);
                $written[] = (string) $kind;
            }
        } catch (Throwable $e) {
            $failed = [];
            foreach (array_reverse($written) as $kind) {
                $base = $baselines[$kind];
                try {
                    if ($base['existed'] && is_string($base['raw'])) {
                        lh_atomic_write_raw($base['path'], $base['raw'], 0600);
                    } elseif (file_exists($base['path']) && !@unlink($base['path'])) {
                        throw new RuntimeException('无法移除新建文件。');
                    }
                } catch (Throwable $undoError) {
                    $failed[] = $kind;
                    error_log('[LiquidHome restore] ' . $kind . ': ' . $undoError->getMessage());
                }
            }
            if ($failed) {
                $materials = $createdSnapshots
                    ? '请保留 history/ 中的快照（' . implode('、', $createdSnapshots) . '），修复磁盘空间或权限后用历史版本恢复。'
                    : '请修复磁盘空间或权限后，按恢复前的备份核对文件。';
                throw new LhIncompleteRestore('恢复中断，以下栏目未能撤销：' . implode('、', $failed) . '。' . $materials, 0, $e);
            }
            foreach ($createdSnapshots as $sid) {
                @unlink(lh_history_dir() . '/' . $sid . '.json');
            }
            throw $e;
        }

        // 仅在全部栏目写入完成后才淘汰旧历史快照，避免中途失败导致既有快照被误删
        foreach (array_unique($snapshotKinds) as $pruneKind) {
            lh_prune_history($pruneKind);
        }
    } finally {
        foreach (array_reverse($locks) as $h) {
            @flock($h, LOCK_UN);
            @fclose($h);
        }
    }
}
function lh_secret(): string
{
    static $cached = null;
    if ($cached !== null) {
        return $cached;
    }
    $envKey = trim((string) (getenv('APP_SECRET') ?: ''));
    if (strlen($envKey) >= 32) {
        $cached = $envKey;
        return $cached;
    }

    if (lh_storage_driver() !== 'file') {
        $stored = lh_db_update_kind('_secret', static function (array $cur): array {
            if (empty($cur['key']) || strlen((string) $cur['key']) < 32) {
                $cur['key'] = bin2hex(random_bytes(32));
            }
            return $cur;
        });
        $cached = (string) $stored['key'];
        return $cached;
    }

    lh_ensure_dir(LH_STORAGE_DIR, 0750);
    $path = LH_STORAGE_DIR . '/.secret.key';
    $handle = @fopen($path, 'c+');
    if (!$handle || !@flock($handle, LOCK_EX)) {
        if ($handle) {
            fclose($handle);
        }
        throw new RuntimeException('无法初始化应用安全密钥。');
    }
    try {
        $secret = trim((string) stream_get_contents($handle));
        if (strlen($secret) < 32) {
            $secret = bin2hex(random_bytes(32));
            rewind($handle);
            ftruncate($handle, 0);
            fwrite($handle, $secret);
            fflush($handle);
            @chmod($path, 0600);
        }
        $cached = $secret;
        return $cached;
    } finally {
        @flock($handle, LOCK_UN);
        @fclose($handle);
    }
}

/**
 * 内容历史版本目录（始终位于 storage/history/，绝对隔离于 Web 根目录）
 */
function lh_history_dir(): string
{
    $dir = LH_STORAGE_DIR . '/history';
    lh_ensure_dir($dir, 0750);
    return $dir;
}

function lh_history_file_ids(?string $kind, bool $strict): array
{
    $entries = @scandir(lh_history_dir());
    if ($entries === false && $strict) {
        throw new RuntimeException('无法读取历史版本目录。');
    }
    $ids = [];
    foreach ($entries ?: [] as $entry) {
        if (!str_ends_with($entry, '.json')) continue;
        $id = basename($entry, '.json');
        $idKind = lh_version_kind($id);
        if ($idKind !== null && ($kind === null || $kind === '' || $kind === $idKind)) {
            $ids[] = $id;
        }
    }
    return $ids;
}

function lh_prune_history(string $kind): void
{
    if (lh_storage_driver() !== 'file' || !in_array($kind, lh_snapshot_kinds(), true)) {
        return;
    }
    $ids = lh_history_file_ids($kind, false);
    if (count($ids) <= 40) return;
    $dir = lh_history_dir();
    $times = [];
    foreach ($ids as $id) {
        // 快照头先写时间和校验和。裁剪只需头部，避免每次保存都解析 40 份全文。
        $path = $dir . '/' . $id . '.json';
        $head = @file_get_contents($path, false, null, 0, 2048);
        if ($head === false) return;
        $end = strpos($head, ",\n    \"data\":");
        $meta = $end === false ? null : json_decode(substr($head, 0, $end) . '}', true);
        if (!is_array($meta)) {
            try {
                $meta = lh_read_json_file($path);
            } catch (Throwable $e) {
                return; // 无法确定顺序时保留所有快照
            }
        }
        if (($meta['id'] ?? null) !== $id || ($meta['kind'] ?? null) !== $kind) return;
        $time = $meta['created_unix'] ?? strtotime((string) ($meta['created_at'] ?? ''));
        if (!is_numeric($time)) return;
        $times[$id] = (float) $time;
    }
    arsort($times, SORT_NUMERIC);
    foreach (array_slice(array_keys($times), 40) as $id) {
        @unlink($dir . '/' . $id . '.json');
    }
}

function lh_snapshot(string $kind, array $data, string $label = '内容修改前', bool $deferPrune = false): string
{
    if (!in_array($kind, lh_snapshot_kinds(), true)) {
        throw new InvalidArgumentException('不支持为该类型创建内容快照。');
    }
    lh_storage_path($kind);
    if (lh_storage_driver() !== 'file') {
        $tables = lh_db_tables();
        return lh_db_insert_snapshot(lh_db_pdo(), lh_storage_driver(), $tables['history'], $kind, $data, $label);
    }
    $id = gmdate('YmdHis') . '_' . $kind . '_' . bin2hex(random_bytes(6));
    $path = lh_history_dir() . '/' . $id . '.json';
    lh_atomic_write($path, [
        'id'           => $id,
        'kind'         => $kind,
        'created_at'   => gmdate('c'),
        'created_unix' => microtime(true),
        'label'        => lh_limit_str($label, 100),
        'checksum'     => hash('sha256', lh_encode_json($data)),
        'data'         => $data,
    ], 0600);

    // 每个分类最多保留最近 40 个快照，原子恢复阶段延后至写入全部成功后统一裁剪
    if (!$deferPrune) {
        lh_prune_history($kind);
    }
    return $id;
}

function lh_versions(?string $kind = null, ?int $limit = 100, bool $strict = false): array
{
    if (lh_storage_driver() !== 'file') {
        return lh_db_list_versions($kind, $limit);
    }
    $output = [];
    $dir = lh_history_dir();
    foreach (lh_history_file_ids($kind, $strict) as $id) {
        $path = $dir . '/' . $id . '.json';
        try {
            $v = lh_read_json_file($path);
            if (!isset($v['kind'], $v['created_at'], $v['checksum']) || $v['kind'] !== lh_version_kind($id)) {
                if ($strict) {
                    throw new RuntimeException('历史版本信息不完整。');
                }
                continue;
            }
            $output[] = [
                'id'           => $id,
                'kind'         => (string) $v['kind'],
                'created_at'   => (string) $v['created_at'],
                'label'        => (string) ($v['label'] ?? '历史快照'),
                'checksum'     => (string) $v['checksum'],
                'bytes'        => (int) @filesize($path),
                'created_unix' => (float) ($v['created_unix'] ?? strtotime((string) $v['created_at'])),
            ];
        } catch (Throwable $e) {
            if ($strict) {
                throw $e;
            }
            // 忽略损坏的单个历史文件
        }
    }
    usort($output, static function (array $a, array $b): int {
        return ($b['created_unix'] <=> $a['created_unix']) ?: strcmp($b['id'], $a['id']);
    });
    if ($limit !== null && $limit > 0 && count($output) > $limit) {
        return array_slice($output, 0, $limit);
    }
    return $output;
}

function lh_version(string $id): array
{
    if (lh_storage_driver() !== 'file') {
        return lh_db_get_version($id);
    }
    if (!lh_is_valid_version_id($id)) {
        throw new InvalidArgumentException('版本编号格式无效。');
    }
    $path = lh_history_dir() . '/' . $id . '.json';
    if (!is_file($path)) {
        throw new InvalidArgumentException('找不到指定的历史版本。');
    }
    $value = lh_read_json_file($path);
    if (
        ($value['id'] ?? '') !== $id ||
        !is_array($value['data'] ?? null) ||
        !hash_equals((string) ($value['checksum'] ?? ''), hash('sha256', lh_encode_json($value['data'])))
    ) {
        throw new RuntimeException('版本完整性校验失败，无法恢复。');
    }
    lh_storage_path((string) ($value['kind'] ?? ''));
    return $value;
}

function lh_private_uploads_dir(string $subDir = 'msg_images'): string
{
    $subDir = trim(preg_replace('/[^a-zA-Z0-9_-]/', '', $subDir) ?: 'msg_images');
    lh_protect_storage_dir();
    $dir = LH_STORAGE_DIR . '/private_uploads/' . $subDir;
    lh_ensure_dir($dir, 0750);
    return $dir;
}

function lh_delete_private_upload(string $filename, string $subDir = 'msg_images'): void
{
    $name = basename(trim($filename));
    if ($name === '' || !preg_match('/^[a-zA-Z0-9_-]+\.(?:jpe?g|png|gif|webp)$/i', $name)) {
        return;
    }
    $path = lh_private_uploads_dir($subDir) . '/' . $name;
    if (is_file($path)) {
        @unlink($path);
    }
}

function lh_is_installed(): bool
{
    // 只要安装锁或数据库配置存在，即锁定安装入口，防止数据库短暂故障时被误判为未安装
    if (is_file(lh_install_lock_path()) || is_file(lh_db_config_path())) {
        return true;
    }
    if (lh_storage_driver() === 'file') {
        $path = lh_storage_path('admin');
        if (!is_file($path)) {
            return false;
        }
        try {
            $admin = lh_read_json_file($path);
            return !empty($admin['username']) && !empty($admin['password_hash']);
        } catch (Throwable $e) {
            return false;
        }
    }
    return false;
}

function lh_seed_demo_data(bool $importDemo): void
{
    lh_protect_storage_dir();
    lh_ensure_dir(LH_UPLOADS_DIR, 0755);

    $emptyMap = [
        'posts'          => [],
        'photos'         => [],
        'wall'           => [],
        'guest_messages' => [],
        'messages'       => [],
        'favorability'   => [],
        'music'          => [],
        'carousel'       => ['enabled' => false, 'source' => 'all', 'album_ids' => [], 'node_keys' => [], 'photo_keys' => [], 'interval' => 6, 'order' => 'wall'],
        'stats'          => [],
        'operation_logs' => [],
        'limits'         => [],
        'vrc_status'     => ['configured' => false, 'available' => false, 'updated_at' => '', 'ttl_seconds' => 20, 'profile' => null, 'message' => ''],
    ];

    foreach ($emptyMap as $kind => $fallback) {
        $existing = lh_read($kind);
        if (!empty($existing)) {
            continue;
        }
        $exampleFile = LH_EXAMPLE_STORAGE_DIR . '/' . lh_storage_files()[$kind];
        $payload = ($importDemo && is_file($exampleFile)) ? lh_read_json_file($exampleFile, $fallback) : $fallback;
        lh_update($kind, static fn(): array => $payload);
    }

    $existingContent = lh_read('content');
    if (empty($existingContent)) {
        $exampleContent = LH_EXAMPLE_STORAGE_DIR . '/content.json';
        $payload = ($importDemo && is_file($exampleContent))
            ? lh_merge_content_defaults(lh_default_content(), lh_read_json_file($exampleContent, lh_default_content()))
            : lh_default_content();
        lh_update('content', static fn(): array => $payload);
    }
}
