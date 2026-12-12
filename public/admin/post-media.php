<?php
declare(strict_types=1);

require_once __DIR__ . '/../../app/bootstrap.php';

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method !== 'GET' && $method !== 'HEAD') {
    http_response_code(405);
    exit;
}

$input = $_GET['file'] ?? '';
$file = is_string($input) ? lh_post_media_name($input) : '';
header('Cache-Control: private, no-store, max-age=0');
if ($file === '' || $file !== $input) {
    http_response_code(404);
    exit;
}
$authorized = isset($_COOKIE['LH_ADMIN_SID']) && lh_is_logged_in();
$content = $authorized ? [] : lh_admin_content();
if (!$authorized && !empty($content['posts_enabled'])) {
    $url = preg_quote(lh_post_media_url($file), '~');
    foreach (lh_indexed_posts(null, $file) as $post) {
        $body = (string) ($post['content'] ?? '');
        if (lh_post_media_name((string) ($post['cover'] ?? '')) === $file
            || (str_contains($body, $file)
                && preg_match('~<img\b[^>]*\ssrc="' . $url . '"~i', lh_sanitize_html($body)))) {
            $authorized = true;
            break;
        }
    }
}

if (!$authorized) {
    http_response_code(404);
    exit;
}

$subdir = str_starts_with(strtolower($file), 'cover_') ? 'post_covers' : 'post_images';
foreach ([LH_STORAGE_DIR . '/private_uploads/' . $subdir, LH_UPLOADS_DIR . '/' . $subdir] as $directory) {
    $path = $directory . '/' . $file;
    if (!is_file($path) || is_link($path) || !is_readable($path)) {
        continue;
    }
    $mime = match (strtolower(pathinfo($file, PATHINFO_EXTENSION))) {
        'jpg', 'jpeg' => 'image/jpeg',
        'png' => 'image/png',
        'gif' => 'image/gif',
        'webp' => 'image/webp',
    };
    header('Content-Type: ' . $mime);
    header('Content-Length: ' . filesize($path));
    header("Content-Security-Policy: default-src 'none'; sandbox");
    if ($method === 'GET') {
        readfile($path);
    }
    exit;
}

http_response_code(404);
