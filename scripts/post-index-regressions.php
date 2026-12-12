<?php
declare(strict_types=1);

// Run only from the copied PHP suite. The bootstrap in that copy checks every resolved path.
if (PHP_SAPI !== 'cli' || !str_starts_with(basename(__DIR__), '.lh-test-') || realpath((string) getenv('LH_TEST_ROOT')) !== __DIR__) {
    throw new RuntimeException('Use scripts/ci-e2e.mjs in its isolated sandbox.');
}
require __DIR__ . '/app/bootstrap.php';

function check_post_result(bool $ok, string $label): void
{
    if (!$ok) throw new RuntimeException('Post regression failed: ' . $label);
}

$driver = lh_storage_driver();
check_post_result(in_array($driver, ['file', 'sqlite'], true), 'test driver');
check_post_result(realpath(LH_STORAGE_DIR) === __DIR__ . DIRECTORY_SEPARATOR . 'post-index-' . $driver, 'test storage');
if ($driver === 'sqlite') {
    lh_db_init_schema(lh_db_pdo(), 'sqlite', 'lh_');
}
$cache = LH_STORAGE_DIR . '/.posts-index-v1.json';
$bytes = null;
foreach ([10, 1000, 5000] as $count) {
    $posts = [];
    for ($i = 0; $i < $count; ++$i) {
        $posts[] = [
            'id' => 'post_' . $i, 'title' => '文章 ' . $i, 'published' => true,
            'content' => '<p>第一段 &amp; 中文</p><script>private</script>',
        ];
    }
    $posts[0]['cover'] = 'admin/post-media.php?file=cover_affe.jpg';
    $posts[1]['content'] = '<img src="admin/post-media.php?file=pimg_cafe.png">';
    lh_update('posts', static fn() => $posts);
    $page = lh_public_posts(4);
    check_post_result(count($page) === 4 && !isset($page[0]['content']), 'bounded summary');
    check_post_result($page[0]['subtitle'] === '第一段 & 中文', 'decoded text excerpt');
    check_post_result(count(lh_read_json_file($cache)['records']) === $count, 'index completeness');
    check_post_result($page === lh_public_posts(4), 'warm page');
    check_post_result(lh_public_post('post_' . ($count - 1))['title'] === '文章 ' . ($count - 1), 'last post');
    check_post_result(lh_public_post('missing') === null, 'miss');
    check_post_result(lh_indexed_posts(null, 'pimg_cafe.png') === [$posts[1]], 'inline image');
    check_post_result(lh_indexed_posts(null, 'cover_affe.jpg') === [$posts[0]], 'cover');
    $size = strlen(json_encode($page, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
    $bytes ??= $size;
    check_post_result($size === $bytes, 'constant-size page');
    echo "$driver $count posts: $size bytes for four summaries\n";
}

$oldCache = file_get_contents($cache);
$posts[0]['published'] = false;
$posts[1]['scheduled_at'] = '2099-12-31 12:00:00';
$posts[4]['pinned'] = true;
$posts[4]['subtitle'] = '自定义的摘要';
lh_update('posts', static fn() => $posts);
check_post_result(lh_public_posts(2)[0]['subtitle'] === '自定义的摘要', 'explicit excerpt');
// A late concurrent reader writes a complete, but already stale, index.
lh_atomic_write_raw($cache, $oldCache);
check_post_result(lh_public_post('post_0') === null && lh_public_post('post_1') === null, 'stale index');
check_post_result(lh_indexed_posts(null, 'cover_affe.jpg') === [], 'stale cover');
check_post_result(lh_indexed_posts(null, 'pimg_cafe.png') === [], 'scheduled image');
check_post_result(array_column(lh_public_posts(2, 1), 'id') === ['post_2', 'post_3'], 'pagination and pin');
lh_atomic_write_raw($cache, '{');
check_post_result(lh_public_post('post_4')['subtitle'] === '自定义的摘要', 'corrupt cache');
if ($driver === 'file') {
    lh_atomic_write_raw(lh_storage_path('posts'), json_encode($posts));
    check_post_result(lh_public_post('post_4')['subtitle'] === '自定义的摘要', 'legacy compact JSON');
}
