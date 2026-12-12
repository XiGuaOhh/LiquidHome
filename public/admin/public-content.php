<?php
declare(strict_types=1);

require_once __DIR__ . '/../../app/bootstrap.php';
require_once LH_APP_DIR . '/carousel.php';

try {
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
        lh_json_response(['success' => false, 'message' => 'Method not allowed.'], 405);
    }
    $action = (string) ($_GET['action'] ?? 'index');
    if ($action === 'carousel') {
        if (empty(lh_public_content()['module_switches']['photowall'])) {
            lh_json_response(['success' => false, 'message' => '照片墙暂未开启。'], 404);
        }
        lh_json_response(['success' => true, 'data' => lh_carousel_public()]);
    }
    if ($action === 'music') {
        lh_json_response(['success' => true, 'data' => lh_music_tracks()]);
    }
    $content = lh_public_content();
    $postsEnabled = !empty($content['posts_enabled']);
    if ($action === 'post') {
        if (!$postsEnabled) {
            lh_json_response(['success' => false, 'message' => '帖子栏目暂未开启。'], 404);
        }
        $targetId = (string) ($_GET['id'] ?? '');
        $post = lh_public_post($targetId);
        if ($post) lh_json_response(['success' => true, 'data' => $post]);
        lh_json_response(['success' => false, 'message' => '帖子不存在或尚未公开。'], 404);
    }
    if ($action === 'posts') {
        if (!$postsEnabled) {
            lh_json_response(['success' => false, 'message' => '帖子栏目暂未开启。'], 403);
        }
        if (($_GET['summary'] ?? '') === '1') {
            $limit = (string) ($_GET['limit'] ?? '20');
            $offset = (string) ($_GET['offset'] ?? '0');
            if (!preg_match('/^\d{1,2}$/D', $limit) || (int) $limit < 1 || (int) $limit > 50 || !preg_match('/^\d{1,8}$/D', $offset)) {
                lh_json_response(['success' => false, 'message' => '分页参数无效。'], 422);
            }
            lh_json_response(['success' => true, 'data' => lh_public_posts((int) $limit, (int) $offset)]);
        }
        lh_json_response(['success' => true, 'data' => lh_public_posts()]);
    }
    if ($action !== 'index') {
        lh_json_response(['success' => false, 'message' => 'Unknown action.'], 400);
    }
    $posts = $postsEnabled ? lh_public_posts() : [];
    $photoAlbums = !empty($content['module_switches']['photowall']) ? lh_read('photos') : [];
    $albums = array_map(static function (array $album): array {
        return array_intersect_key($album, array_flip(['id', 'title', 'description', 'date', 'photos', 'timeline']));
    }, array_filter($photoAlbums, 'is_array'));

    lh_json_response(['success' => true, 'data' => ['posts' => $posts, 'albums' => array_values($albums)]]);
} catch (Throwable $e) {
    lh_json_response(['success' => false, 'message' => '公开内容暂时无法读取，请稍后重试。'], 503);
}
