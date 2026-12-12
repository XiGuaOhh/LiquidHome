<?php
declare(strict_types=1);

// Only run the isolated copy created by recovery-regression.mjs.
if (PHP_SAPI !== 'cli' || !str_starts_with(basename(__DIR__), '.lh-test-')
    || realpath(sys_get_temp_dir()) !== __DIR__ || !is_dir(__DIR__ . '/storage')
    || realpath((string) getenv('STORAGE_DIR')) !== realpath(__DIR__ . '/storage')) {
    exit(1);
}
require __DIR__ . '/app/bootstrap.php';
require LH_APP_DIR . '/updater.php';

function checkResult(bool $ok, string $label): void
{
    if (!$ok) throw new RuntimeException('FAIL ' . $label);
}

checkResult(realpath(LH_STORAGE_DIR) === realpath(__DIR__ . '/storage')
    && lh_storage_driver() === 'file', 'isolated storage');

// Deterministic ties in the filename timestamp, with reverse-sorted suffixes.
for ($i = 0; $i < 43; $i++) {
    foreach (['guest_messages', 'messages'] as $kind) {
        $id = sprintf('20260101000000_%s_%012x', $kind, 99 - $i);
        lh_atomic_write(lh_history_dir() . '/' . $id . '.json', [
            'id' => $id, 'kind' => $kind, 'label' => (string) $i, 'created_at' => '2026-01-01T00:00:00Z',
            'created_unix' => 1767225600 + $i / 1000, 'data' => [$i], 'checksum' => hash('sha256', lh_encode_json([$i])),
        ]);
        lh_prune_history($kind);
    }
}
foreach (['messages', 'guest_messages'] as $kind) {
    $ids = array_column(lh_versions($kind, null), 'id');
    checkResult(array_map(fn($id) => lh_version($id)['data'][0], $ids) === range(42, 3), 'F04 ' . $kind);
    $latest = lh_snapshot($kind, [43]);
    $retained = array_column(lh_versions($kind, null), 'id');
    checkResult($retained === array_merge([$latest], array_slice($ids, 0, 39)), 'F04 new snapshot ' . $kind);
}

// A failed rename on item 2 makes the already written item 1 unwritable as well.
function failSecondWriteAndUndo(string $first, string $second, callable $operation): RuntimeException
{
    mkdir($second);
    $blocked = false;
    set_error_handler(static function ($level, $message) use ($first, $second, &$blocked): bool {
        if (!$blocked && str_contains($message, 'rename(') && str_contains($message, basename($second))) {
            $blocked = true;
            unlink($first);
            mkdir($first);
        }
        return true;
    });
    try {
        $operation();
    } catch (RuntimeException $error) {
        checkResult($blocked, 'S04 second failure injection');
        return $error;
    } finally {
        restore_error_handler();
        rmdir($second);
        if ($blocked) rmdir($first);
    }
    throw new RuntimeException('FAIL expected rollback failure');
}

lh_atomic_write(lh_storage_path('content'), ['site_name' => 'before']);
$error = failSecondWriteAndUndo(lh_storage_path('content'), lh_storage_path('posts'),
    fn() => lh_file_restore_kinds_atomic(['content' => ['site_name' => 'after'], 'posts' => [['id' => 'new']]]));
$history = lh_versions('content');
checkResult($error instanceof LhIncompleteRestore && str_contains($error->getMessage(), 'content')
    && count($history) === 1 && str_contains($error->getMessage(), $history[0]['id'])
    && lh_version($history[0]['id'])['data']['site_name'] === 'before', 'S04 content recovery materials');

$backupId = 'backup_20260101_000000_1234abcd';
$backup = lh_updater_backups_dir() . '/' . $backupId;
$files = [['area' => 'public', 'rel' => 'one.txt'], ['area' => 'public', 'rel' => 'two.txt']];
lh_atomic_write($backup . '/manifest.json', ['files' => $files]);
foreach ($files as $file) lh_atomic_write_raw($backup . '/files/public/' . $file['rel'], 'target');
lh_atomic_write_raw(LH_PUBLIC_DIR . '/one.txt', 'original');
$error = failSecondWriteAndUndo(LH_PUBLIC_DIR . '/one.txt', LH_PUBLIC_DIR . '/two.txt', fn() => lh_updater_rollback($backupId));
$originals = glob(lh_updater_backups_dir() . '/undo_*/public/one.txt');
checkResult(str_contains($error->getMessage(), 'public/one.txt') && str_contains($error->getMessage(), '未能撤销')
    && count($originals) === 1 && file_get_contents($originals[0]) === 'original'
    && is_file($backup . '/manifest.json'), 'S04 rollback preimage');

function expireJobs(): void
{
    $path = LH_STORAGE_DIR . '/media_purge.json';
    lh_atomic_write($path, array_map(fn($job) => ['after' => 1] + $job, lh_read_json_file($path)));
}

function mediaChecks(string $driver): void
{
    $paths = array_map(fn($i) => 'uploads/avatars/avatar_' . sprintf('%016x', $i) . '.png', range(1, 5));
    [$old, $fresh, $unused, $changed, $current] = $paths;
    foreach ($paths as $path) lh_atomic_write_raw(LH_PUBLIC_DIR . '/' . $path, 'test bytes');
    lh_update('content', fn() => ['avatar' => $current]);
    $id = lh_snapshot('content', ['avatar' => $old]);
    foreach ([$old, $unused, $changed, $current] as $path) lh_cleanup_orphaned_content_media('avatars', $path);
    checkResult(is_file(LH_PUBLIC_DIR . '/' . $unused), 'S03 grace period');
    lh_atomic_write_raw(LH_PUBLIC_DIR . '/' . $changed, 'new bytes');
    expireJobs();
    if ($driver === 'file') {
        $snapshot = lh_history_dir() . '/' . $id . '.json';
        $copy = file_get_contents($snapshot);
        lh_atomic_write_raw($snapshot, '{');
        lh_cleanup_orphaned_content_media('avatars');
        checkResult(is_file(LH_PUBLIC_DIR . '/' . $unused), 'S03 malformed history blocks all deletions');
        lh_atomic_write_raw($snapshot, $copy);
    }
    lh_cleanup_orphaned_content_media('avatars');
    foreach ([$old, $fresh, $changed, $current] as $path) {
        checkResult(is_file(LH_PUBLIC_DIR . '/' . $path), 'S03 protected image ' . $driver . ' ' . $path);
    }
    checkResult(!is_file(LH_PUBLIC_DIR . '/' . $unused), 'S03 expired unreferenced image ' . $driver);
}
mediaChecks('file');
lh_db_write_config(['driver' => 'sqlite', 'sqlite' => LH_STORAGE_DIR . '/local.sqlite', 'prefix' => 'lh_']);
lh_db_init_schema(lh_db_pdo(), 'sqlite', 'lh_');
mediaChecks('sqlite');

foreach ([false, true] as $failure) {
    $pages = json_decode(file_get_contents(__DIR__ . '/releases.json'), true, 512, JSON_THROW_ON_ERROR);
    $result = lh_updater_check_remote(static function ($url) use ($pages, $failure) {
        parse_str(parse_url($url, PHP_URL_QUERY), $query);
        $page = (int) $query['page'];
        if ($page === 2 && $failure) throw new RuntimeException('simulated interruption');
        return ['status' => 200, 'body' => json_encode($pages[$page - 1] ?? [])];
    });
    checkResult($result['partial'] === $failure && $result['skipped_count'] === ($failure ? 10 : 11)
        && $result['update_level'] === ($failure ? 'normal' : 'security'), 'F15 PHP history range');
}
echo "[PASS] PHP S03 S04 F04 F15\n";
