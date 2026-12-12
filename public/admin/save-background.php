<?php
declare(strict_types=1);

/**
 * 前台背景设置与图片上传接口
 * - 禁止将 data:image/ Base64 写入 JSON
 * - 上传到 public/uploads/backgrounds/ 并将已替换的旧背景交由延迟清理
 */

require_once __DIR__ . '/../../app/bootstrap.php';
require_once LH_APP_DIR . '/media.php';

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    lh_json_response(['success' => false, 'message' => 'Method not allowed.'], 405);
}

$uploadedRel = '';
try {
    lh_require_admin_write();
    $mode = strtolower(trim((string) ($_POST['mode'] ?? 'default')));
    if (!in_array($mode, ['default', 'image'], true)) {
        $mode = 'default';
    }

    $imagePath = '';
    if ($mode === 'image') {
        $upload = $_FILES['image'] ?? null;
        if (is_array($upload) && (int) ($upload['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE) {
            $uploadedRel = lh_save_single_upload($upload, 'backgrounds', 'bg', 10 * 1024 * 1024);
            $imagePath = $uploadedRel;
        } else {
            $rawUrl = trim((string) ($_POST['image_url'] ?? ''));
            if ($rawUrl !== '') {
                $cleanUrl = lh_safe_url($rawUrl, true);
                if ($cleanUrl === '') {
                    throw new InvalidArgumentException('图片地址无效，请填写有效的 http(s) 图片链接或上传本地图片。');
                }
                $imagePath = $cleanUrl;
            }
        }
    }

    $oldBg = '';
    $content = lh_update('content', static function (array $current) use ($mode, $imagePath, &$oldBg): array {
        $prevBg = (string) ($current['bg_image'] ?? '');
        $selected = $imagePath !== '' ? $imagePath : $prevBg;
        if ($mode === 'image' && $selected === '') {
            throw new InvalidArgumentException('请上传背景图片或填写有效的图片地址。');
        }
        $nextBg = $mode === 'image' ? $selected : '';
        if ($prevBg !== '' && $prevBg !== $nextBg) {
            $oldBg = $prevBg;
        }
        $current['bg_mode'] = $mode;
        $current['bg_image'] = $nextBg;
        $current['bg_blur'] = max(0, min(30, (int) ($_POST['blur'] ?? ($current['bg_blur'] ?? 8))));
        $current['bg_opacity'] = max(0, min(100, (int) ($_POST['opacity'] ?? ($current['bg_opacity'] ?? 72))));
        $current['bg_updated_at'] = time();
        return $current;
    }, true, '修改前台背景设置');

    $uploadedRel = ''; // 已提交的图片不能在后续记日志失败时被删除
    lh_cleanup_orphaned_content_media('backgrounds', $oldBg);
    lh_append_log('save_background', $mode === 'image' ? '更新前台背景图' : '切回默认流动背景');

    lh_json_response([
        'success' => true,
        'message' => '前台背景设置已保存。',
        'data'    => [
            'bg_mode'       => $content['bg_mode'],
            'bg_image'      => $content['bg_image'],
            'bg_blur'       => $content['bg_blur'],
            'bg_opacity'    => $content['bg_opacity'],
            'bg_updated_at' => $content['bg_updated_at'],
        ],
    ]);
} catch (InvalidArgumentException $e) {
    if ($uploadedRel !== '') {
        lh_cleanup_orphaned_content_media('backgrounds', $uploadedRel);
    }
    lh_json_response(['success' => false, 'message' => $e->getMessage()], 422);
} catch (Throwable $e) {
    if ($uploadedRel !== '') {
        lh_cleanup_orphaned_content_media('backgrounds', $uploadedRel);
    }
    lh_json_response(['success' => false, 'message' => '背景保存失败，请检查存储与上传目录权限。'], 503);
}
