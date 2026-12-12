<?php
declare(strict_types=1);
require_once __DIR__ . '/../app/bootstrap.php';
$post = null;
$siteName = 'LiquidHome';
$introAnimEnabled = true;
$siteContent = [];
try {
    $siteContent = lh_public_content();
    $siteName = trim((string) ($siteContent['site_name'] ?? '')) ?: 'LiquidHome';
    $introAnimEnabled = ($siteContent['module_switches']['intro_animation'] ?? true) !== false;
    if (!empty($siteContent['posts_enabled'])) {
        $post = lh_public_post((string) ($_GET['id'] ?? ''));
    }
} catch (Throwable $error) {}
if (!$post) http_response_code(404);
$escape = static function ($value): string { return lh_escape((string) $value); };
$title = $post['title'] ?? '帖子暂不可用';
$description = $post ? lh_limit_str($post['subtitle'] !== '' ? $post['subtitle'] : $title, 160) : '这篇帖子不存在或尚未公开。';
$origin = lh_request_origin();
$avatarRaw = trim((string) ($siteContent['avatar'] ?? ''));
$coverRaw = trim((string) ($post['cover'] ?? ''));
$shareImage = lh_abs_media_url(
    lh_is_shareable_image($coverRaw) ? $coverRaw : (lh_is_shareable_image($avatarRaw) ? $avatarRaw : 'assets/app-icon.svg'),
    $origin
);
$faviconUrl = lh_is_shareable_image($avatarRaw) ? lh_abs_media_url($avatarRaw, $origin) : '';
$canonicalPath = '/post.php' . ($post ? ('?id=' . rawurlencode((string) $post['id'])) : '');
$canonicalUrl = $origin !== '' ? ($origin . $canonicalPath) : $canonicalPath;
$shareMetaHtml = implode("\n", [
    '<meta name="description" content="' . $escape($description) . '">',
    '    <meta itemprop="name" content="' . $escape($title) . '">',
    '    <meta itemprop="description" content="' . $escape($description) . '">',
    '    <meta itemprop="image" content="' . $escape($shareImage) . '">',
    '    <meta property="og:title" content="' . $escape($title) . '">',
    '    <meta property="og:description" content="' . $escape($description) . '">',
    '    <meta property="og:type" content="article">',
    '    <meta property="og:url" content="' . $escape($canonicalUrl) . '">',
    '    <meta property="og:image" content="' . $escape($shareImage) . '">',
    '    <meta name="twitter:card" content="summary">',
    '    <meta name="twitter:title" content="' . $escape($title) . '">',
    '    <meta name="twitter:description" content="' . $escape($description) . '">',
    '    <meta name="twitter:image" content="' . $escape($shareImage) . '">',
]);
$faviconHtml = $faviconUrl !== ''
    ? '<link rel="icon" href="' . $escape($faviconUrl) . '">' . "\n    " . '<link rel="manifest" href="manifest.webmanifest">' . "\n    " . '<link rel="apple-touch-icon" href="' . $escape($faviconUrl) . '">'
    : '<link rel="icon" href="assets/avatar-default.svg" type="image/svg+xml">' . "\n    " . '<link rel="manifest" href="manifest.webmanifest">' . "\n    " . '<link rel="apple-touch-icon" href="assets/app-icon.svg">';
header('Cache-Control: no-cache');
header("Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https: blob:; connect-src 'self'; font-src 'self' data:; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
?>
<!DOCTYPE html>
<html lang="zh-CN"<?= $introAnimEnabled ? '' : ' data-intro-off="1"' ?>>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
    <?= $shareMetaHtml ?>
    <meta name="color-scheme" content="light">
    <meta name="theme-color" content="#ddd8f4">
    <script src="js/theme-boot.js?v=20261208-1"></script>
    <title><?= $escape($title) ?> - <?= $escape($siteName) ?></title>
    <?= $faviconHtml ?>
    <link rel="stylesheet" href="style/word.css?v=4">
    <link rel="stylesheet" href="style/new.css?v=2">
    
    <link rel="stylesheet" href="style/pages.css?v=20261207-1">
    <link rel="stylesheet" href="style/music-player.css?v=6">
    <link rel="stylesheet" href="style/experience.css?v=20261006-3">
    <link rel="stylesheet" href="style/features.css?v=20261207-4"><link rel="stylesheet" href="style/netease-player.css?v=20261012-4">
    <script src="js/site-experience.js?v=20261006-2" defer></script>
    <script src="js/site-library.js?v=20261212-1" defer></script>
    <script src="js/site-search.js?v=20261008" defer></script>
    <script src="js/post-tools.js?v=20261212-1" defer></script>
    <script src="js/community.js?v=20261008" defer></script>
    <script src="js/pwa.js?v=20261013-3" defer></script>

    <link rel="stylesheet" href="style/glass-tokens.css?v=20261208-1">
    <link rel="stylesheet" href="style/glass.css?v=20261209-3">
    <script src="js/i18n.js?v=20261209-1" defer></script>
    <script src="js/glass.js?v=20261212-1" defer></script>
</head>
<body class="inner-page">
    <a class="skip-link" id="skipLink" href="#pageContent">跳到主要内容</a>
    <header class="xh-top-nav is-scrolled" id="topNav"><div class="xh-top-nav-inner">
        <a class="xh-nav-brand" href="index.html" aria-label="返回首页"><span class="xh-nav-brand-text"><?= $escape($siteName) ?></span></a>
        <button class="xh-nav-toggle" id="topNavToggle" type="button" aria-expanded="false" aria-controls="topNavLinks" aria-label="打开导航菜单"><span></span><span></span><span></span></button>
        <nav class="xh-nav-links" id="topNavLinks" aria-label="主导航"><a class="xh-nav-link" href="index.html">首页</a><a class="xh-nav-link is-active" href="posts.html">帖子</a><a class="xh-nav-link" href="photowall.html">照片墙</a><a class="xh-nav-link" href="favorability.html">好感度查询</a><a class="xh-nav-link" href="community.html">留言墙</a><a class="xh-nav-link" href="contact.html">联系</a></nav>
    </div></header>
    <main class="page-shell" id="pageContent">
        <article class="standalone-post feature-surface" data-has-ssr-title="1">
            <div class="standalone-post-nav"><a class="post-back-pill" href="posts.html">← 返回帖子列表</a></div>
            <h1 class="standalone-post-ssr-title"><?= $escape($title) ?></h1>
            <p class="standalone-post-meta"><?= $escape($post['created_at'] ?? '') ?><?= $description ? ' · ' . $escape($description) : '' ?></p>
            <?php if ($post): ?>
            <div id="standalonePostContent" data-post-id="<?= $escape($post['id']) ?>"><p class="feature-empty">正在读取帖子…</p></div>
            <?php else: ?><p class="feature-empty">帖子不存在、尚未公开或已被移除。</p><?php endif; ?>
            <div class="standalone-post-nav" style="margin-top:26px;margin-bottom:0;"><a class="post-back-pill" href="posts.html">← 返回全部帖子</a></div>
        </article>
        <footer class="site-footer"><span class="lh-icp-slot">Powered by LiquidHome · by XiGua_Ohh</span></footer>
    </main><script src="js/top-nav.js?v=20261006" defer></script>
    <script src="js/global-shell.js?v=20261212-1" defer></script><script src="js/music-tools.js?v=20261212-1" defer></script><script src="js/global-nav.js?v=20261107-2" defer></script>
</body>
</html>
