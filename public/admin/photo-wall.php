<?php
declare(strict_types=1);

require_once __DIR__ . '/../../app/bootstrap.php';
require_once LH_APP_DIR . '/media.php';

class PhotoVersionConflict extends RuntimeException {}

function lh_pw_version(array $albums): string
{
    return hash('sha256', lh_encode_json($albums));
}

function lh_pw_collect_local_paths(array $albums): array
{
    $paths = [];
    foreach ($albums as $album) {
        if (!is_array($album)) {
            continue;
        }
        foreach ((array) ($album['photos'] ?? []) as $ph) {
            if (is_array($ph)) {
                foreach (['url', 'thumbnail', 'preview_url'] as $k) {
                    if (!empty($ph[$k]) && is_string($ph[$k]) && strpos($ph[$k], 'uploads/photo_wall/') === 0) {
                        $paths[$ph[$k]] = true;
                    }
                }
            }
        }
        foreach ((array) ($album['timeline'] ?? []) as $node) {
            if (!is_array($node)) {
                continue;
            }
            foreach ((array) ($node['photos'] ?? []) as $ph) {
                if (is_array($ph)) {
                    foreach (['url', 'thumbnail', 'preview_url'] as $k) {
                        if (!empty($ph[$k]) && is_string($ph[$k]) && strpos($ph[$k], 'uploads/photo_wall/') === 0) {
                            $paths[$ph[$k]] = true;
                        }
                    }
                }
            }
        }
    }
    return $paths;
}

function lh_pw_collect_snapshot_paths(): array
{
    $paths = [];
    foreach (lh_versions('photos', null, true) as $meta) {
        $ver = lh_version((string) ($meta['id'] ?? ''));
        if ($ver['kind'] !== 'photos' || !is_array($ver['data'] ?? null)) {
            throw new RuntimeException('照片墙历史引用不完整。');
        }
        $paths += lh_pw_collect_local_paths($ver['data']);
    }
    return $paths;
}

try {
    $method = (string) ($_SERVER['REQUEST_METHOD'] ?? 'GET');
    if ($method === 'GET') {
        if (empty(lh_public_content()['module_switches']['photowall']) && !lh_is_logged_in()) {
            lh_json_response(['success' => false, 'message' => '照片墙暂未开启。'], 404);
        }
        $albums = lh_read('photos');
        if (!array_is_list($albums)) {
            throw new RuntimeException('相册格式无效。');
        }
        lh_json_response(['success' => true, 'data' => $albums, 'version' => lh_pw_version($albums)]);
    }
    if ($method !== 'POST') {
        lh_json_response(['success' => false, 'message' => 'Method not allowed.'], 405);
    }

    $action = (string) ($_POST['action'] ?? 'save');
    if ($action === 'upload') {
        lh_require_admin_write();
        $files = $_FILES['images'] ?? null;
        if (!is_array($files) || !isset($files['name']) || !is_array($files['name'])) {
            lh_json_response(['success' => false, 'message' => '请选择要上传的图片。'], 422);
        }
        $processed = lh_upload_photo_wall_batch($files, $_FILES['previews'] ?? null, $_FILES['thumbs'] ?? null);
        if (empty($processed['photos'])) {
            $firstWarn = (string) ($processed['warnings'][0] ?? '');
            $errMsg = $firstWarn !== '' ? $firstWarn : '没有成功上传的图片，请确认格式为 JPG/PNG/GIF/WebP 且大小未超过服务器限制。';
            lh_json_response(['success' => false, 'message' => $errMsg, 'warnings' => $processed['warnings']], 422);
        }
        lh_append_log('upload_photos', '上传了 ' . count($processed['photos']) . ' 张照片墙图片');
        lh_json_response(['success' => true, 'data' => $processed['photos'], 'warnings' => $processed['warnings']]);
    }

    $body = lh_read_json_body(2 * 1024 * 1024, static function ($raw): void {
        lh_assert_album_lists($raw->albums ?? null);
    });
    lh_require_admin_write($body);

    if (!isset($body['albums']) || !is_array($body['albums'])) {
        lh_json_response(['success' => false, 'message' => '相册数据格式有误。'], 422);
    }
    $version = $body['version'] ?? '';
    if (!is_string($version) || $version === '') {
        throw new PhotoVersionConflict('请先重新读取相册，再提交更改。');
    }
    $clean = lh_sanitize_albums($body['albums']);

    // 版本比较与写入共用文件锁或数据库事务，拒绝过期页面整批覆盖。
    lh_update('photos', static function (array $previous) use ($clean, $version): array {
        if (!hash_equals(lh_pw_version($previous), $version)) {
            throw new PhotoVersionConflict('相册已在其他窗口更新。草稿仍在本页，请另开窗口读取最新版后合并。');
        }
        return $clean;
    }, true, '保存照片墙');
    $newPaths = lh_pw_collect_local_paths($clean);

    // 仅清理既不被当前相册引用、也不被任意有效历史快照引用的过期文件（2 小时内的临时未保存文件保留）
    try {
        $keepPaths = $newPaths + lh_pw_collect_snapshot_paths();
        if (lh_read('photos') !== $clean) $keepPaths = null;
    } catch (Throwable $e) {
        $keepPaths = null;
        error_log('[LiquidHome] Photo cleanup skipped.');
    }
    $cutoff = time() - 7200;
    foreach ($keepPaths === null ? [] : ['', '/thumbs', '/previews'] as $sub) {
        foreach (glob(LH_UPLOADS_DIR . '/photo_wall' . $sub . '/photo_*.*') ?: [] as $diskFile) {
            $rel = 'uploads/photo_wall' . $sub . '/' . basename($diskFile);
            $modified = @filemtime($diskFile);
            if (!isset($keepPaths[$rel]) && $modified !== false && $modified < $cutoff) {
                @unlink($diskFile);
            }
        }
    }

    lh_append_log('save_photo_wall', '更新照片墙（共 ' . count($clean) . ' 本相册）');
    lh_json_response(['success' => true, 'message' => '照片墙已保存。', 'data' => $clean, 'version' => lh_pw_version($clean)]);
} catch (PhotoVersionConflict $e) {
    lh_json_response(['success' => false, 'message' => $e->getMessage()], 409);
} catch (InvalidArgumentException $e) {
    lh_json_response(['success' => false, 'message' => $e->getMessage()], 422);
} catch (Throwable $e) {
    lh_json_response(['success' => false, 'message' => '照片墙操作失败，请检查目录权限。'], 503);
}
