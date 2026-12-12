#!/usr/bin/env node
import assert from 'node:assert/strict';
import { checkPublicPosts } from './post-e2e.mjs';
import { checkBridge } from './bridge-e2e.mjs';
import { checkEditor } from './editor-e2e.mjs';
import { checkBackup, exchangeBackup } from './backup-e2e.mjs';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { testSandbox, getFreePort } from './test-env.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function resolvePhpBinary() {
    if (process.env.PHP_BINARY && path.isAbsolute(process.env.PHP_BINARY)) return process.env.PHP_BINARY;
    for (const folder of process.env.PATH.split(path.delimiter)) {
        const binary = path.join(folder, process.platform === 'win32' ? 'php.exe' : 'php');
        if (fs.existsSync(binary)) return binary;
    }
    if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
        const pkgDir = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
        if (fs.existsSync(pkgDir)) {
            for (const d of fs.readdirSync(pkgDir)) {
                if (d.startsWith('PHP.PHP.8.')) {
                    const cand = path.join(pkgDir, d, 'php.exe');
                    if (fs.existsSync(cand)) return cand;
                }
            }
        }
    }
    throw new Error('Cannot locate PHP CLI binary.');
}

const PHP_BIN = resolvePhpBinary();
const PORT = await getFreePort();
const BASE = `http://127.0.0.1:${PORT}`;

const sandbox = testSandbox();
const SANDBOX_ROOT = sandbox.dir;
const PUBLIC_DIR = path.join(SANDBOX_ROOT, 'public');
const STORAGE_DIR = path.join(SANDBOX_ROOT, 'storage');
const UPLOADS_DIR = path.join(PUBLIC_DIR, 'uploads');

const phpEnv = {
    ...sandbox.env, STORAGE_DIR, LH_TEST_STORAGE: STORAGE_DIR, LH_TEST_ROOT: SANDBOX_ROOT,
    APP_SECRET: crypto.randomBytes(32).toString('hex'),
};
const phpOpts = { cwd: SANDBOX_ROOT, env: phpEnv, encoding: 'utf8', windowsHide: true };
const phpPaths = ['session.save_path', 'sys_temp_dir', 'upload_tmp_dir'].flatMap(k => ['-d', k + '=' + SANDBOX_ROOT]);
if (process.platform === 'win32') {
    // Use only the extensions bundled with this CLI. Nested proc_open calls inherit the same ini.
    phpEnv.PHPRC = path.join(SANDBOX_ROOT, 'php.ini');
    phpEnv.PHP_INI_SCAN_DIR = path.join(SANDBOX_ROOT, 'ini.d');
    fs.mkdirSync(phpEnv.PHP_INI_SCAN_DIR);
    fs.writeFileSync(phpEnv.PHPRC, [
        'extension_dir="' + path.join(path.dirname(PHP_BIN), 'ext') + '"',
        ...['mbstring', 'exif', 'gd', 'fileinfo', 'openssl', 'pdo_sqlite', 'zip'].map(ext => 'extension=' + ext),
        'post_max_size=32M', 'upload_max_filesize=24M',
    ].join('\n'));
}

function copyDirFiltered(src, dst, skipNames = new Set()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        if (entry.isSymbolicLink() || skipNames.has(entry.name) || /^\.env(?:\.|$)/.test(entry.name)) continue;
        const sPath = path.join(src, entry.name);
        const dPath = path.join(dst, entry.name);
        if (entry.isDirectory()) copyDirFiltered(sPath, dPath, skipNames);
        else fs.copyFileSync(sPath, dPath);
    }
}

function prepareSandbox() {
    copyDirFiltered(path.join(REPO_ROOT, 'app'), path.join(SANDBOX_ROOT, 'app'));
    copyDirFiltered(path.join(REPO_ROOT, 'public'), PUBLIC_DIR, new Set(['uploads']));
    copyDirFiltered(path.join(REPO_ROOT, 'storage.example'), path.join(SANDBOX_ROOT, 'storage.example'));
    // Run this assertion in the copied bootstrap for every CLI process and HTTP request.
    fs.appendFileSync(path.join(SANDBOX_ROOT, 'app', 'bootstrap.php'), `
if (realpath(LH_STORAGE_DIR) === false || realpath(LH_STORAGE_DIR) !== realpath(getenv('LH_TEST_STORAGE'))
    || !str_starts_with(realpath(LH_STORAGE_DIR), realpath(getenv('LH_TEST_ROOT')) . DIRECTORY_SEPARATOR)
    || realpath(sys_get_temp_dir()) !== realpath(getenv('LH_TEST_ROOT'))
    || getenv('DB_HOST') !== false || getenv('DB_SQLITE_PATH') !== false) {
    throw new RuntimeException('Unsafe PHP test environment');
}
`);
    fs.mkdirSync(STORAGE_DIR);
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    fs.writeFileSync(path.join(UPLOADS_DIR, '.gitkeep'), '', 'utf8');
}

function resetSandboxRuntime() {
    fs.rmSync(STORAGE_DIR, { recursive: true, force: true });
    fs.mkdirSync(STORAGE_DIR);
    if (fs.existsSync(UPLOADS_DIR)) {
        for (const entry of fs.readdirSync(UPLOADS_DIR)) {
            if (entry === '.gitkeep') continue;
            fs.rmSync(path.join(UPLOADS_DIR, entry), { recursive: true, force: true });
        }
    }
}

class CookieClient {
    constructor() {
        this.cookies = new Map();
    }
    cookieHeader() {
        return Array.from(this.cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
    }
    absorbSetCookie(headers) {
        const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
        for (const raw of list) {
            const first = raw.split(';')[0] || '';
            const eq = first.indexOf('=');
            if (eq > 0) {
                const name = first.slice(0, eq).trim();
                const val = first.slice(eq + 1).trim();
                if (val === 'deleted' || raw.includes('Max-Age=0')) this.cookies.delete(name);
                else this.cookies.set(name, val);
            }
        }
    }
    async request(method, urlPath, { json, form, body, headers = {}, omitOrigin = false } = {}) {
        const hdrs = omitOrigin ? { ...headers } : { Origin: BASE, ...headers };
        const ck = this.cookieHeader();
        if (ck) hdrs.Cookie = ck;
        let payload = body;
        if (json !== undefined) {
            payload = JSON.stringify(json);
            hdrs['Content-Type'] = 'application/json';
        } else if (form !== undefined) {
            payload = new URLSearchParams(form).toString();
            hdrs['Content-Type'] = 'application/x-www-form-urlencoded';
        }
        const res = await fetch(BASE + urlPath, {
            method,
            headers: hdrs,
            body: payload,
            redirect: 'manual',
        });
        this.absorbSetCookie(res.headers);
        const buf = Buffer.from(await res.arrayBuffer());
        return { status: res.status, headers: res.headers, buf, text: () => buf.toString('utf8'), json: () => JSON.parse(buf.toString('utf8')) };
    }
}

function runPhpUnitChecks() {
    const rootFwd = SANDBOX_ROOT.replace(/\\/g, '/').replaceAll("'", "\\'");

    // 1. Misconfigured STORAGE_DIR inside public/ MUST refuse to run
    const badStorageRun = spawnSync(
        PHP_BIN,
        ['-r', `require '${rootFwd}/app/bootstrap.php'; echo "BAD_ALLOWED";`],
        { ...phpOpts, env: { ...phpEnv, STORAGE_DIR: `${rootFwd}/public/leaked_storage` } }
    );
    assert.notEqual(badStorageRun.status, 0, 'Misconfigured STORAGE_DIR inside public/ must exit non-zero');
    assert.match(badStorageRun.stderr, /STORAGE_DIR must be outside/);
    assert.ok(!badStorageRun.stdout.includes('BAD_ALLOWED'));

    // 2. SSRF, DNS-rebinding IP pin, relative URL, binary JPEG EXIF + GIF comment strip, and 64MP decompression-bomb OOM guard under 64M memory_limit
    const code = `
function dns_get_record($host, $type) { return $host === 'localhost' ? [['ip' => '127.0.0.1']] : false; }
function gethostbynamel($host) { return false; }
require '${rootFwd}/app/bootstrap.php';
require '${rootFwd}/app/media.php';

function must_throw($fn, $label) {
    try { $fn(); fwrite(STDERR, "FAIL expected throw: $label\\n"); exit(1); } catch (Throwable $e) {}
}

must_throw(fn() => lh_assert_safe_host('2852039166', false), 'decimal metadata');
must_throw(fn() => lh_assert_safe_host('0xa9fea9fe', false), 'hex metadata');
must_throw(fn() => lh_assert_safe_host('0177.0.0.1', false), 'octal loopback');
must_throw(fn() => lh_assert_safe_host('[::ffff:169.254.169.254]', false), 'ipv6 mapped metadata');
must_throw(fn() => lh_assert_safe_host('fd00:ec2::254', true), 'aws ipv6 metadata');
must_throw(fn() => lh_assert_safe_host('nonexistent-ssrf-test.invalid', false), 'dns fail closed');

putenv('ALLOW_PRIVATE_NETEASE_ENDPOINT=false');
must_throw(fn() => lh_resolve_safe_remote_endpoint('http://127.0.0.1:3000'), 'private netease off');
putenv('ALLOW_PRIVATE_NETEASE_ENDPOINT=true');
$ep = lh_resolve_safe_remote_endpoint('http://localhost:3000/api');
if (strpos($ep['connect_url'], 'localhost') !== false || $ep['host_header'] !== 'localhost:3000') {
    fwrite(STDERR, "FAIL connect_url DNS rebinding guard\\n"); exit(2);
}

if (lh_safe_url('posts.html', false, true) !== 'posts.html' || lh_safe_url('post.php?id=post_welcome_demo', false, true) !== 'post.php?id=post_welcome_demo') {
    fwrite(STDERR, "FAIL relative page url allowlist\\n"); exit(3);
}
if (lh_safe_url('../app/config.php', false, true) !== '' || lh_safe_url('admin/install.php', false, true) !== '' || lh_safe_url('javascript:alert(1)', true, true) !== '') {
    fwrite(STDERR, "FAIL unsafe url block\\n"); exit(4);
}

// High-pixel (8000x8000 = 64MP) JPEG with EXIF under strict 64M memory_limit must NOT OOM; binary fallback strips EXIF cleanly
$tmpJpg = sys_get_temp_dir() . '/lh_exif_test_' . bin2hex(random_bytes(4)) . '.jpg';
// SOI + APP1(Exif GPSSECRET!) + SOF0(8000x8000 = 0x1f40 x 0x1f40) + SOS + EOI
$sof0 = "ffc0000b081f401f4001011100";
$jpgHex = "ffd8ffe1001245786966000047505353454352455421" . $sof0 . "ffda000200ffd9";
file_put_contents($tmpJpg, hex2bin($jpgHex));
lh_reencode_strip_exif($tmpJpg, 'image/jpeg', 4096);
if (strpos((string) file_get_contents($tmpJpg), 'GPSSECRET') !== false) {
    @unlink($tmpJpg);
    fwrite(STDERR, "FAIL 64MP JPEG EXIF strip\\n"); exit(5);
}
@unlink($tmpJpg);

// GIF89a with 0x21 0xFE Comment block ("GIFSECRET") must have comment stripped
$tmpGif = sys_get_temp_dir() . '/lh_gif_test_' . bin2hex(random_bytes(4)) . '.gif';
$gifBin = "GIF89a\\x01\\x00\\x01\\x00\\x80\\x00\\x00\\x00\\x00\\x00\\xff\\xff\\xff"
        . "\\x21\\xfe\\x09GIFSECRET\\x00"
        . "\\x2c\\x00\\x00\\x00\\x00\\x01\\x00\\x01\\x00\\x00\\x02\\x02\\x44\\x01\\x00\\x3b";
file_put_contents($tmpGif, $gifBin);
lh_reencode_strip_exif($tmpGif, 'image/gif');
$afterGif = (string) file_get_contents($tmpGif);
if (strpos($afterGif, 'GIFSECRET') !== false || substr($afterGif, 0, 6) !== 'GIF89a') {
    @unlink($tmpGif);
    fwrite(STDERR, "FAIL GIF comment strip\\n"); exit(6);
}
@unlink($tmpGif);

// Upload limit diagnostics & UPLOAD_ERR_INI_SIZE error specificity
$srvLimits = lh_server_upload_limits();
if (($srvLimits['upload_max_bytes'] ?? 0) < 524288 || ($srvLimits['post_max_bytes'] ?? 0) < 524288) {
    fwrite(STDERR, "FAIL lh_server_upload_limits invalid\\n"); exit(7);
}
$iniCaught = '';
try {
    lh_validate_image_upload(['error' => UPLOAD_ERR_INI_SIZE, 'name' => 'big.jpg']);
} catch (InvalidArgumentException $e) {
    $iniCaught = $e->getMessage();
}
if (strpos($iniCaught, 'upload_max_filesize') === false) {
    fwrite(STDERR, "FAIL UPLOAD_ERR_INI_SIZE message unclear: $iniCaught\\n"); exit(8);
}

// Issue 3 regression: File-driver & SQLite atomic backup restore rollback on mid-flight failure
require_once '${rootFwd}/app/content.php';

$tmpFileStorage = sys_get_temp_dir() . '/lh_atomic_file_' . bin2hex(random_bytes(4));
mkdir($tmpFileStorage, 0750, true);
$runFileSub = <<<'PHP'
require getenv('LH_TEST_ROOT') . '/app/bootstrap.php';
require_once LH_APP_DIR . '/content.php';
lh_atomic_write(LH_STORAGE_DIR . '/content.json', ['site_name' => 'BeforeFile'], 0600);
lh_atomic_write(LH_STORAGE_DIR . '/posts.json', [], 0600);
// 模拟写入 posts 时磁盘失败：把 posts.json 换成不可 rename 覆盖的目录
unlink(LH_STORAGE_DIR . '/posts.json');
mkdir(LH_STORAGE_DIR . '/posts.json', 0750, true);
$data = [
    'content' => ['site_name' => 'AfterPartialOverwrite'],
    'posts'   => [['id' => 'p_atomic', 'title' => 'T', 'content' => '<p>x</p>']],
];
$bundle = [
    'format'   => 'liquidhome-backup-v1',
    'checksum' => hash('sha256', lh_encode_json($data)),
    'data'     => $data,
];
$threw = false;
try {
    lh_restore_backup_array($bundle);
} catch (Throwable $e) {
    $threw = true;
}
if (!$threw) {
    fwrite(STDERR, "FAIL file atomic restore did not throw\\n"); exit(11);
}
$after = lh_read('content');
if (($after['site_name'] ?? '') !== 'BeforeFile') {
    fwrite(STDERR, "FAIL file atomic restore leaked partial overwrite: " . var_export($after, true) . "\\n"); exit(12);
}
if (glob(LH_STORAGE_DIR . '/history/*.json')) {
    fwrite(STDERR, "FAIL file atomic restore left orphan snapshot\\n"); exit(13);
}
echo "ATOMIC_FILE_OK\\n";
PHP;
$envFile = array_merge(getenv(), ['STORAGE_DIR' => $tmpFileStorage, 'LH_TEST_STORAGE' => $tmpFileStorage, 'LH_TEST_ROOT' => '${rootFwd}']);
$tmpScript = $tmpFileStorage . '/run_file.php';
file_put_contents($tmpScript, "<?php\\n" . $runFileSub);
$procSpec = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
$proc = proc_open([PHP_BINARY, $tmpScript], $procSpec, $pipes, null, $envFile);
fclose($pipes[0]);
$fOut = stream_get_contents($pipes[1]); fclose($pipes[1]);
$fErr = stream_get_contents($pipes[2]); fclose($pipes[2]);
$fRc = proc_close($proc);
if ($fRc !== 0 || strpos($fOut, 'ATOMIC_FILE_OK') === false) {
    fwrite(STDERR, "FAIL atomic file subtest rc=$fRc out=$fOut err=$fErr\\n"); exit(14);
}

$tmpSqliteStorage = sys_get_temp_dir() . '/lh_atomic_sqlite_' . bin2hex(random_bytes(4));
mkdir($tmpSqliteStorage, 0750, true);
$runSqliteSub = <<<'PHP'
require getenv('LH_TEST_ROOT') . '/app/bootstrap.php';
require_once LH_APP_DIR . '/content.php';
$dbPath = LH_STORAGE_DIR . '/data/test.sqlite';
lh_ensure_dir(dirname($dbPath), 0750);
$cfg = ['driver' => 'sqlite', 'sqlite' => $dbPath, 'prefix' => 'lh_'];
lh_db_write_config($cfg);
lh_db_config(true);
$pdo = lh_db_pdo();
lh_db_init_schema($pdo, 'sqlite', 'lh_');
lh_db_update_kind('content', static fn(): array => ['site_name' => 'BeforeSQLite']);
lh_db_update_kind('posts', static fn(): array => []);
$pdo->exec("CREATE TRIGGER fail_posts_restore BEFORE UPDATE ON lh_store WHEN NEW.kind = 'posts' BEGIN SELECT RAISE(ABORT, 'simulated_mid_failure'); END;");
$data = [
    'content' => ['site_name' => 'AfterPartialSQLite'],
    'posts'   => [['id' => 'p_atomic', 'title' => 'T', 'content' => '<p>x</p>']],
];
$bundle = [
    'format'   => 'liquidhome-backup-v1',
    'checksum' => hash('sha256', lh_encode_json($data)),
    'data'     => $data,
];
$threw = false;
try {
    lh_restore_backup_array($bundle);
} catch (Throwable $e) {
    $threw = true;
}
if (!$threw) {
    fwrite(STDERR, "FAIL sqlite atomic restore did not throw\\n"); exit(15);
}
$after = lh_read('content');
if (($after['site_name'] ?? '') !== 'BeforeSQLite') {
    fwrite(STDERR, "FAIL sqlite atomic restore leaked partial overwrite\\n"); exit(16);
}
if (lh_versions() !== []) {
    fwrite(STDERR, "FAIL sqlite atomic restore did not roll back snapshots\\n"); exit(17);
}
echo "ATOMIC_SQLITE_OK\\n";
PHP;
$tmpScriptSq = $tmpSqliteStorage . '/run_sq.php';
file_put_contents($tmpScriptSq, "<?php\\n" . $runSqliteSub);
$envSq = array_merge(getenv(), ['STORAGE_DIR' => $tmpSqliteStorage, 'LH_TEST_STORAGE' => $tmpSqliteStorage, 'LH_TEST_ROOT' => '${rootFwd}']);
$procSq = proc_open([PHP_BINARY, $tmpScriptSq], $procSpec, $pipesSq, null, $envSq);
fclose($pipesSq[0]);
$sOut = stream_get_contents($pipesSq[1]); fclose($pipesSq[1]);
$sErr = stream_get_contents($pipesSq[2]); fclose($pipesSq[2]);
$sRc = proc_close($procSq);
if ($sRc !== 0 || strpos($sOut, 'ATOMIC_SQLITE_OK') === false) {
    fwrite(STDERR, "FAIL atomic sqlite subtest rc=$sRc out=$sOut err=$sErr\\n"); exit(18);
}

// Updater security checks (disabled by default, traversal rejection, protected files & rollback)
require_once '${rootFwd}/app/updater.php';
if (lh_updater_enabled() !== false) {
    fwrite(STDERR, "FAIL lh_updater_enabled must default to false\\n"); exit(19);
}
if (lh_updater_compare_version('1.6.0', '1.5.0') !== 1 || lh_updater_compare_version('1.5.0', '1.5.0') !== 0) {
    fwrite(STDERR, "FAIL lh_updater_compare_version invalid\\n"); exit(20);
}
if (lh_updater_classify_level('Fix SSRF 安全漏洞') !== 'security' || lh_updater_classify_level('重要更新：修复死锁') !== 'important' || lh_updater_classify_level('样式微调') !== 'normal') {
    fwrite(STDERR, "FAIL lh_updater_classify_level invalid\\n"); exit(24);
}
if (strpos(lh_updater_build_advisory('security', true, 2), '强烈建议立即更新') === false || lh_updater_build_advisory('security', false, 0) !== '') {
    fwrite(STDERR, "FAIL lh_updater_build_advisory invalid\\n"); exit(25);
}
$travCaught = false;
$tSize = 0; $tCount = 0;
try {
    lh_updater_validate_zip_entry('../evil.php', 10, 0, $tSize, $tCount);
} catch (RuntimeException $e) {
    $travCaught = true;
}
if (!$travCaught) {
    fwrite(STDERR, "FAIL zip traversal not rejected\\n"); exit(21);
}
$symCaught = false;
$sSize = 0; $sCount = 0;
try {
    lh_updater_validate_zip_entry('public/sym.php', 10, (0120000 << 16), $sSize, $sCount);
} catch (RuntimeException $e) {
    $symCaught = true;
}
if (!$symCaught) {
    fwrite(STDERR, "FAIL zip symlink not rejected\\n"); exit(22);
}

$tmpUpdRoot = sys_get_temp_dir() . '/lh_upd_test_' . bin2hex(random_bytes(4));
mkdir($tmpUpdRoot . '/app', 0750, true);
mkdir($tmpUpdRoot . '/public/uploads', 0750, true);
mkdir($tmpUpdRoot . '/storage', 0750, true);
foreach (glob('${rootFwd}/app/*.php') ?: [] as $appFile) {
    copy($appFile, $tmpUpdRoot . '/app/' . basename($appFile));
}
file_put_contents($tmpUpdRoot . '/app/marker.php', "<?php // OLD_APP\\n");
file_put_contents($tmpUpdRoot . '/public/marker.txt', 'OLD_PUB');
file_put_contents($tmpUpdRoot . '/public/uploads/user.jpg', 'KEEP_IMG');
file_put_contents($tmpUpdRoot . '/storage/keep.json', 'KEEP_STO');
file_put_contents($tmpUpdRoot . '/.env', "KEEP_ENV=1\\n");

if (class_exists('ZipArchive')) {
    $zipFile = $tmpUpdRoot . '/upd.zip';
    $z = new ZipArchive();
    $z->open($zipFile, ZipArchive::CREATE | ZipArchive::OVERWRITE);
    $z->addFromString('LiquidHome-v1.6.0/app/marker.php', "<?php // NEW_APP\\n");
    $z->addFromString('LiquidHome-v1.6.0/app/added_v2.php', "<?php // ADDED_V2\\n");
    $z->addFromString('LiquidHome-v1.6.0/public/marker.txt', 'NEW_PUB');
    $z->addFromString('LiquidHome-v1.6.0/public/added_dir/extra.js', 'console.log(1);');
    $z->addFromString('LiquidHome-v1.6.0/public/uploads/user.jpg', 'OVERWRITE_BAD');
    $z->addFromString('LiquidHome-v1.6.0/.env', 'OVERWRITE_ENV');
    $z->close();

    $runUpdSub = <<<'PHP'
require getenv('LH_UPD_ROOT') . '/app/bootstrap.php';
require_once LH_APP_DIR . '/updater.php';
$res = lh_updater_apply_zip(getenv('LH_UPD_ZIP'), 'unit_test');
if (strpos((string) file_get_contents(LH_APP_DIR . '/marker.php'), 'NEW_APP') === false) { exit(31); }
if (!is_file(LH_APP_DIR . '/added_v2.php') || !is_file(LH_PUBLIC_DIR . '/added_dir/extra.js')) { exit(32); }
if ((string) file_get_contents(LH_PUBLIC_DIR . '/marker.txt') !== 'NEW_PUB') { exit(33); }
if ((string) file_get_contents(LH_PUBLIC_DIR . '/uploads/user.jpg') !== 'KEEP_IMG') { exit(34); }
if (trim((string) file_get_contents(LH_ROOT . '/.env')) !== 'KEEP_ENV=1') { exit(35); }
$rb = lh_updater_rollback($res['backup_id']);
if (strpos((string) file_get_contents(LH_APP_DIR . '/marker.php'), 'OLD_APP') === false) { exit(36); }
if ((string) file_get_contents(LH_PUBLIC_DIR . '/marker.txt') !== 'OLD_PUB') { exit(37); }
if (file_exists(LH_APP_DIR . '/added_v2.php') || file_exists(LH_PUBLIC_DIR . '/added_dir/extra.js') || is_dir(LH_PUBLIC_DIR . '/added_dir')) { exit(38); }
if ((int) ($rb['removed_files'] ?? 0) !== 2) { exit(39); }

// 再次应用更新包后故意破坏备份缺失文件，验证两阶段回滚直接报错且不删新版文件
$res2 = lh_updater_apply_zip(getenv('LH_UPD_ZIP'), 'unit_test_corrupt');
@unlink(lh_updater_backups_dir() . '/' . $res2['backup_id'] . '/files/public/marker.txt');
$corruptCaught = false;
try {
    lh_updater_rollback($res2['backup_id']);
} catch (RuntimeException $e) {
    $corruptCaught = true;
}
if (!$corruptCaught) { exit(40); }
if (!is_file(LH_APP_DIR . '/added_v2.php') || strpos((string) file_get_contents(LH_APP_DIR . '/marker.php'), 'NEW_APP') === false) { exit(41); }

// 阶段二写入第二个文件失败时必须自动撤销第一个已覆盖的文件，绝不留下混合版本
$res3 = lh_updater_apply_zip(getenv('LH_UPD_ZIP'), 'unit_test_midfail');
@unlink(LH_PUBLIC_DIR . '/marker.txt');
@mkdir(LH_PUBLIC_DIR . '/marker.txt', 0750, true);
$midFailCaught = false;
try {
    lh_updater_rollback($res3['backup_id']);
} catch (RuntimeException $e) {
    $midFailCaught = true;
}
@rmdir(LH_PUBLIC_DIR . '/marker.txt');
if (!$midFailCaught) { exit(42); }
if (strpos((string) file_get_contents(LH_APP_DIR . '/marker.php'), 'NEW_APP') === false) { exit(43); }
echo "UPD_ZIP_OK\\n";
PHP;
    $tmpUpdScript = $tmpUpdRoot . '/run_upd.php';
    file_put_contents($tmpUpdScript, "<?php\\n" . $runUpdSub);
    $envUpd = array_merge(getenv(), ['STORAGE_DIR' => $tmpUpdRoot . '/storage', 'LH_TEST_STORAGE' => $tmpUpdRoot . '/storage', 'LH_UPD_ROOT' => $tmpUpdRoot, 'LH_UPD_ZIP' => $zipFile]);
    $procUpd = proc_open([PHP_BINARY, $tmpUpdScript], $procSpec, $pipesUpd, null, $envUpd);
    fclose($pipesUpd[0]);
    $uOut = stream_get_contents($pipesUpd[1]); fclose($pipesUpd[1]);
    $uErr = stream_get_contents($pipesUpd[2]); fclose($pipesUpd[2]);
    $uRc = proc_close($procUpd);
    lh_updater_delete_dir($tmpUpdRoot);
    if ($uRc !== 0 || strpos($uOut, 'UPD_ZIP_OK') === false) {
        fwrite(STDERR, "FAIL updater zip/rollback subtest rc=$uRc out=$uOut err=$uErr\\n"); exit(23);
    }
} else {
    throw new RuntimeException('zip extension required for rollback tests');
}

// Photos history lookup must not be truncated by >100 snapshots from other kinds
$tmpHistSto = sys_get_temp_dir() . '/lh_hist_scope_' . bin2hex(random_bytes(4));
mkdir($tmpHistSto, 0750, true);
$runHistScope = <<<'PHP'
require getenv('LH_TEST_ROOT') . '/app/bootstrap.php';
$dbPath = LH_STORAGE_DIR . '/data/hist.sqlite';
lh_ensure_dir(dirname($dbPath), 0750);
lh_db_write_config(['driver' => 'sqlite', 'sqlite' => $dbPath, 'prefix' => 'lh_']);
lh_db_config(true);
$pdo = lh_db_pdo();
lh_db_init_schema($pdo, 'sqlite', 'lh_');
$ins = $pdo->prepare('INSERT INTO lh_history (id, kind, created_at, created_unix, label, checksum, payload, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
$photoData = [['id' => 'alb_keep', 'photos' => [['url' => 'uploads/photo_wall/keep.jpg']]]];
$pJson = lh_encode_json($photoData);
$ins->execute(['20261201000000_photos_aaaaaaaaaaaa', 'photos', '2026-12-01T00:00:00Z', 1000.0, 'old_photos', hash('sha256', $pJson), $pJson, strlen($pJson)]);
$cJson = lh_encode_json(['site_name' => 'Test']);
$cSum = hash('sha256', $cJson);
for ($i = 1; $i <= 110; $i++) {
    $id = sprintf('20261202%06d_content_%012x', $i, $i);
    $ins->execute([$id, 'content', '2026-12-02T00:00:00Z', 2000.0 + $i, 'other', $cSum, $cJson, strlen($cJson)]);
}
$topGlobal = lh_versions();
$allPhotos = lh_versions('photos', null);
if (count($topGlobal) !== 100) { exit(41); }
foreach ($topGlobal as $row) {
    if ($row['kind'] === 'photos') { exit(42); }
}
if (count($allPhotos) !== 1 || $allPhotos[0]['id'] !== '20261201000000_photos_aaaaaaaaaaaa') { exit(43); }
echo "HIST_SCOPE_OK\\n";
PHP;
$tmpHistScript = $tmpHistSto . '/run_hist.php';
file_put_contents($tmpHistScript, "<?php\\n" . $runHistScope);
$envHist = array_merge(getenv(), ['STORAGE_DIR' => $tmpHistSto, 'LH_TEST_STORAGE' => $tmpHistSto, 'LH_TEST_ROOT' => '${rootFwd}']);
$procHist = proc_open([PHP_BINARY, $tmpHistScript], $procSpec, $pipesHist, null, $envHist);
fclose($pipesHist[0]);
$hOut = stream_get_contents($pipesHist[1]); fclose($pipesHist[1]);
$hErr = stream_get_contents($pipesHist[2]); fclose($pipesHist[2]);
$hRc = proc_close($procHist);
lh_updater_delete_dir($tmpHistSto);
if ($hRc !== 0 || strpos($hOut, 'HIST_SCOPE_OK') === false) {
    fwrite(STDERR, "FAIL history kind scope subtest rc=$hRc out=$hOut err=$hErr\\n"); exit(24);
}

// JSON 文件模式下原子恢复中途失败不得淘汰既有的 40 条历史快照
$tmpDeferSto = sys_get_temp_dir() . '/lh_defer_prune_' . bin2hex(random_bytes(4));
mkdir($tmpDeferSto, 0750, true);
$runDeferSub = <<<'PHP'
require getenv('LH_TEST_ROOT') . '/app/bootstrap.php';
lh_atomic_write(LH_STORAGE_DIR . '/content.json', ['site_name' => 'OrigContent'], 0600);
lh_atomic_write(LH_STORAGE_DIR . '/posts.json', [], 0600);
$keepIds = [];
for ($i = 0; $i < 40; $i++) {
    $id = sprintf('20261201%06d_content_%012x', $i, $i + 1);
    $keepIds[] = $id;
    lh_atomic_write(lh_history_dir() . '/' . $id . '.json', ['id' => $id, 'kind' => 'content', 'created_unix' => 1000 + $i, 'data' => ['site_name' => 'S' . $i]], 0600);
}
// 制造第二个栏目写入失败（posts.json 为目录）
unlink(LH_STORAGE_DIR . '/posts.json');
mkdir(LH_STORAGE_DIR . '/posts.json', 0750, true);
$threw = false;
try {
    lh_file_restore_kinds_atomic([
        'content' => ['site_name' => 'NewContent'],
        'posts' => [['id' => 'p1', 'title' => 'T']],
    ], 'rollback_prune_check');
} catch (RuntimeException $e) {
    $threw = true;
}
if (!$threw) { exit(51); }
foreach ($keepIds as $kid) {
    if (!is_file(lh_history_dir() . '/' . $kid . '.json')) { exit(52); }
}
if (count(glob(lh_history_dir() . '/*_content_*.json') ?: []) !== 40) { exit(53); }
if ((lh_read('content')['site_name'] ?? '') !== 'OrigContent') { exit(54); }
echo "DEFER_PRUNE_OK\\n";
PHP;
$tmpDeferScript = $tmpDeferSto . '/run_defer.php';
file_put_contents($tmpDeferScript, "<?php\\n" . $runDeferSub);
$envDefer = array_merge(getenv(), ['STORAGE_DIR' => $tmpDeferSto, 'LH_TEST_STORAGE' => $tmpDeferSto, 'LH_TEST_ROOT' => '${rootFwd}']);
$procDefer = proc_open([PHP_BINARY, $tmpDeferScript], $procSpec, $pipesDefer, null, $envDefer);
fclose($pipesDefer[0]);
$dOut = stream_get_contents($pipesDefer[1]); fclose($pipesDefer[1]);
$dErr = stream_get_contents($pipesDefer[2]); fclose($pipesDefer[2]);
$dRc = proc_close($procDefer);
lh_updater_delete_dir($tmpDeferSto);
if ($dRc !== 0 || strpos($dOut, 'DEFER_PRUNE_OK') === false) {
    fwrite(STDERR, "FAIL deferred history prune subtest rc=$dRc out=$dOut err=$dErr\\n"); exit(25);
}

// 1,001 张时间线照片恢复无静默截断 & 超 5,000 本相册抛错拒收
$photos1001 = [];
for ($pi = 0; $pi < 1001; $pi++) {
    $photos1001[] = ['url' => 'uploads/photo_wall/p_' . $pi . '.jpg', 'caption' => 'c' . $pi];
}
$sanPhotos = lh_sanitize_restored_kind('photos', [[
    'id' => 'alb_1001',
    'title' => 'BigAlbum',
    'photos' => [],
    'timeline' => [['id' => 'node_1', 'title' => 'N1', 'photos' => $photos1001]],
]]);
if (count($sanPhotos[0]['timeline'][0]['photos'] ?? []) !== 1001) {
    fwrite(STDERR, "FAIL php photos restore silently truncated 1001 timeline photos\\n"); exit(26);
}
$tooManyAlbums = array_fill(0, 5001, ['id' => 'a', 'title' => 'A', 'photos' => [], 'timeline' => []]);
$albumLimitCaught = false;
try {
    lh_sanitize_restored_kind('photos', $tooManyAlbums);
} catch (InvalidArgumentException $e) {
    $albumLimitCaught = true;
}
if (!$albumLimitCaught) {
    fwrite(STDERR, "FAIL php photos restore did not reject >5000 albums\\n"); exit(27);
}

echo "UNIT_OK\\n";
`;
    const unit = path.join(SANDBOX_ROOT, 'unit.php');
    fs.writeFileSync(unit, '<?php\n' + code);
    const r = spawnSync(PHP_BIN, [...phpPaths, '-d', 'disable_functions=dns_get_record,gethostbynamel', '-d', 'memory_limit=64M', unit], phpOpts);
    assert.equal(r.status, 0, `PHP unit check failed: ${r.stdout} ${r.stderr}`);
    assert.match(r.stdout, /UNIT_OK/);
    console.log('[PASS] PHP security unit checks (STORAGE_DIR guard, 64MP OOM-safe EXIF strip, GIF comment strip, SSRF IP pin)');
}

const PNG_1X1_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function runDriverSuite(driver) {
    console.log(`\n--- E2E Driver Suite (Isolated Temp Sandbox): ${driver.toUpperCase()} ---`);
    resetSandboxRuntime();
    const admin = new CookieClient();

    // 1. Redirect & mandatory install token by default
    const rIdx = await admin.request('GET', '/admin/index.php');
    assert.ok([301, 302].includes(rIdx.status) && (rIdx.headers.get('location') || '').includes('install.php'));

    const rInst = await admin.request('GET', '/admin/install.php');
    assert.equal(rInst.status, 200);
    const instHtml = rInst.text();
    assert.match(instHtml, /name="install_token"/);
    const instCsrf = instHtml.match(/name="csrf_token"\s+value="([a-f0-9]+)"/)[1];
    const tokenFile = path.join(STORAGE_DIR, '.install_token');
    assert.ok(fs.existsSync(tokenFile));
    const installToken = fs.readFileSync(tokenFile, 'utf8').trim();

    assert.equal((await admin.request('POST', '/admin/install.php?action=test_db', {
        json: { storage_driver: driver, db_prefix: 'lh_' },
        headers: { 'X-CSRF-Token': instCsrf },
    })).status, 422);

    assert.equal((await admin.request('POST', '/admin/install.php?action=test_db', {
        json: { storage_driver: driver, db_prefix: 'lh_', install_token: installToken },
        headers: { 'X-CSRF-Token': instCsrf },
    })).status, 200);

    // 2. Complete install
    const rSub = await admin.request('POST', '/admin/install.php', {
        form: {
            csrf_token: instCsrf,
            install_token: installToken,
            storage_driver: driver,
            db_prefix: 'lh_',
            site_name: 'LiquidHomeCI',
            username: 'ciadmin',
            password: 'StrongPass!2026',
            password_confirm: 'StrongPass!2026',
            import_demo: '1',
        },
    });
    const instLoc = rSub.headers.get('location') || '';
    const instErr = (rSub.text().match(/class="lh-alert lh-alert-err"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '';
    assert.ok(
        [301, 302].includes(rSub.status) && instLoc.includes('dashboard.php'),
        `Install failed for driver=${driver}: status=${rSub.status}, location=${instLoc}, error=${instErr.trim()}`
    );
    assert.ok(!fs.existsSync(tokenFile));
    assert.ok(fs.existsSync(path.join(STORAGE_DIR, 'install.lock')));

    const dashHtml = (await admin.request('GET', '/admin/dashboard.php')).text();
    const csrf = dashHtml.match(/<meta name="csrf-token" content="([a-f0-9]+)"/)[1];

    await exchangeBackup(admin, csrf);

    // 3. Relative announcement link, contact/friends privacy switches, music autoplay/volume=30 & default_lang
    const ovCheck = (await admin.request('GET', '/admin/api.php?action=get_overview')).json();
    assert.ok(ovCheck.data.env.upload_max_bytes > 0 && ovCheck.data.env.post_max_bytes > 0, 'Overview must report server upload limits');
    assert.ok(ovCheck.data.env.max_file_uploads >= 3, 'Overview must report max_file_uploads >= 3');

    await admin.request('POST', '/admin/api.php?action=save_content', {
        json: {
            announcement: { enabled: false, text: 'HiddenDraftAnnounce', link: 'posts.html' },
            music_player: { enabled: false, mode: 'list', autoplay: false, default_volume: 30, playlist: [{ name: 'SecretSong', artist: 'A', url: 'https://example.com/s.mp3' }] },
            theme_preset: 'sakura-milk',
            allow_visitor_theme: true,
            default_lang: 'en',
            contact: { qq: '99887766', email: 'pub@example.com', show_qq: false, show_email: true },
            projects: [
                { title: 'ShownLink', desc: 'on', icon: 'vrchat', link: 'https://vrchat.com', enabled: true },
                { title: 'HiddenLink', desc: 'off', icon: 'steam', link: 'https://store.steampowered.com', enabled: false },
            ],
            intro_blocks: [
                { id: 'b1', type: 'kv', enabled: true, title: '档案', items: [{ label: 'Tag<script>', value: 'Val' }] },
                { id: 'b2', type: 'unknown_bad_type', enabled: true, content: 'dropme' },
            ],
            home_layout: [
                { id: 'posts', enabled: true, span: 2, title: '最新文章' },
                { id: 'about', enabled: true, span: 3, title: '简介' },
            ],
            module_switches: { photowall: true, community: false, contact: true, quick_note: false, intro_animation: false, friends: true, language_switcher: true },
        },
        headers: { 'X-CSRF-Token': csrf },
    });
    const anon = new CookieClient();
    const pubContent = (await anon.request('GET', '/admin/api.php?action=get_content')).json().data;
    assert.equal(pubContent.announcement.text, '', 'Disabled announcement text must not be exposed publicly');
    assert.equal(pubContent.music_player.playlist.length, 0, 'Disabled music playlist URLs must not be exposed publicly');
    assert.equal(pubContent.music_player.autoplay, false);
    assert.equal(pubContent.music_player.default_volume, 30);
    assert.equal(pubContent.default_lang, 'en');
    assert.equal(pubContent.contact.qq, '', 'Hidden QQ must not leak publicly when show_qq=false');
    assert.equal(pubContent.contact.email, 'pub@example.com');
    assert.equal(pubContent.projects.length, 1);
    assert.equal(pubContent.projects[0].title, 'ShownLink');
    assert.ok(!('subtitle_prefix' in pubContent) && !('subtitle_name' in pubContent) && !('pixel_text' in pubContent), 'Deprecated hero fields must be removed');
    assert.equal(pubContent.theme_preset, 'sakura-milk');
    assert.equal(pubContent.allow_visitor_theme, true);
    assert.equal(pubContent.intro_blocks.length, 1, 'Invalid intro block type must be stripped');
    assert.equal(pubContent.home_layout.length, 6, 'Sanitized home_layout must backfill all 6 sections');
    assert.equal(pubContent.home_layout[0].id, 'posts');
    assert.equal(pubContent.home_layout[0].span, 2);
    assert.equal(pubContent.module_switches.quick_note, false);
    assert.equal(pubContent.module_switches.community, false);
    assert.equal(pubContent.module_switches.intro_animation, false);
    assert.equal(pubContent.module_switches.friends, true);
    assert.equal(pubContent.module_switches.language_switcher, true);
    assert.equal((await admin.request('POST', '/admin/api.php?action=save_content', {
        json: { module_switches: { friends: false } }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    assert.deepEqual((await anon.request('GET', '/admin/api.php?action=get_content')).json().data.projects, [], 'Disabled friends switch must hide all friend links');
    assert.equal((await admin.request('POST', '/admin/api.php?action=save_content', {
        json: { default_lang: 'zh-CN', module_switches: { friends: true } }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    assert.equal((await anon.request('GET', '/admin/community.php?action=list')).status, 404);
    assert.equal((await admin.request('GET', '/admin/community.php?action=admin')).status, 200);
    assert.equal((await anon.request('POST', '/admin/guest-messages.php?action=save', { json: { message: 'Quick note' } })).status, 404);
    assert.equal((await admin.request('POST', '/admin/api.php?action=save_content', {
        json: { module_switches: { photowall: false, contact: false, quick_note: true } }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    assert.equal((await anon.request('GET', '/admin/photo-wall.php')).status, 404);
    assert.equal((await admin.request('GET', '/admin/photo-wall.php')).status, 200);
    assert.deepEqual((await anon.request('GET', '/admin/public-content.php?action=index')).json().data.albums, []);
    assert.equal((await anon.request('GET', '/admin/public-content.php?action=carousel')).status, 404);
    assert.equal((await anon.request('GET', '/admin/api.php?action=get_replies')).status, 404);
    assert.equal((await anon.request('POST', '/admin/api.php?action=save_message', { json: { message: 'Contact note' } })).status, 404);
    assert.equal((await anon.request('POST', '/admin/guest-messages.php?action=save', { json: { message: 'Quick note', website: 'example.com' } })).status, 422);
    assert.equal((await anon.request('POST', '/admin/guest-messages.php?action=save', { json: { message: 'Quick note', website: '' } })).status, 200);
    assert.equal((await admin.request('POST', '/admin/api.php?action=save_content', {
        json: { module_switches: { photowall: true, contact: true, quick_note: false } }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    const admContent = (await admin.request('GET', '/admin/api.php?action=get_admin_content')).json().data;
    assert.equal(admContent.announcement.text, 'HiddenDraftAnnounce');
    assert.equal(admContent.announcement.link, 'posts.html');
    assert.equal(admContent.music_player.playlist.length, 1);
    assert.equal(admContent.contact.qq, '99887766', 'Admin content must preserve hidden contact fields');
    assert.equal(admContent.projects.length, 2, 'Admin content must preserve disabled friend links');

    // 3b. Blog post image upload + Markdown/blog metadata persistence + XSS neutralization
    const pImgFd = new FormData();
    pImgFd.append('image', new Blob([Buffer.from(PNG_1X1_B64, 'base64')], { type: 'image/png' }), 'inline.png');
    pImgFd.append('csrf_token', csrf);
    const pImgRes = await fetch(BASE + '/admin/api.php?action=upload_post_image', {
        method: 'POST',
        headers: { Origin: BASE, Cookie: admin.cookieHeader(), 'X-CSRF-Token': csrf },
        body: pImgFd,
    });
    assert.equal(pImgRes.status, 200);
    const pImgUrl = (await pImgRes.json()).data.url;
    assert.match(pImgUrl, /^admin\/post-media\.php\?file=pimg_/);
    assert.equal((await anon.request('GET', '/' + pImgUrl)).status, 404);
    assert.equal((await admin.request('GET', '/' + pImgUrl)).status, 200);

    const blogSaved = (await admin.request('POST', '/admin/api.php?action=save_post', {
        json: {
            title: 'BlogProTest',
            category: '技术随笔',
            post_type: 'moment',
            format: 'markdown',
            content_md: '## 小节\n正文',
            content: '<h2>小节</h2><p>正文</p><script>alert(9)</script><img src="' + pImgUrl + '" alt="inline">',
            published: true,
        },
        headers: { 'X-CSRF-Token': csrf },
    })).json().data;
    assert.equal(blogSaved.category, '技术随笔');
    assert.equal(blogSaved.post_type, 'moment');
    assert.equal(blogSaved.format, 'markdown');
    const pubPosts = (await anon.request('GET', '/admin/public-content.php?action=posts')).json().data;
    const pubBlog = pubPosts.find((p) => p.id === blogSaved.id);
    assert.ok(pubBlog && pubBlog.category === '技术随笔' && pubBlog.post_type === 'moment');
    assert.ok(!pubBlog.content.toLowerCase().includes('<script') && !('content_md' in pubBlog));
    assert.equal((await anon.request('GET', '/' + pImgUrl)).status, 200);
    const ssrPost = await anon.request('GET', `/post.php?id=${encodeURIComponent(blogSaved.id)}`);
    assert.equal(ssrPost.status, 200);
    const ssrCsp = ssrPost.headers.get('Content-Security-Policy') || '';
    assert.ok(ssrCsp.includes("script-src 'self'") && !/script-src[^;]*'unsafe-inline'/.test(ssrCsp), 'PHP post.php must enforce strict script-src CSP');
    assert.ok(ssrPost.text().includes('data-intro-off="1"'), 'PHP post.php must respect intro_animation=false');
    assert.ok(!/<script(?![^>]*\bsrc=)/i.test(ssrPost.text()), 'PHP post.php must not contain inline scripts');

    await checkPublicPosts(anon, blogSaved.id, '小节 正文');

    // 3c. Favorability custom rules + batch update + batch delete
    await admin.request('POST', '/admin/api.php?action=save_content', { json: { favorability_enabled: true }, headers: { 'X-CSRF-Token': csrf } });
    await admin.request('POST', '/admin/favorability.php?action=save', { json: { username: 'BatchA', score: 20, update_date: '2026-12-07' }, headers: { 'X-CSRF-Token': csrf } });
    await admin.request('POST', '/admin/favorability.php?action=save', { json: { username: 'BatchB', score: 30, update_date: '2026-12-07' }, headers: { 'X-CSRF-Token': csrf } });
    const ruleRes = await admin.request('POST', '/admin/favorability.php?action=save_rules', {
        json: {
            rules: {
                tiers: [{ min: 85, label: '挚友', message: 'Custom85Msg' }, { min: 0, label: '初识', message: 'Custom0Msg' }],
                unknown_label: '秘密', unknown_message: 'UnknownCustom',
                not_found_title: '无记录', not_found_message: 'NotFoundCustom',
            },
        },
        headers: { 'X-CSRF-Token': csrf },
    });
    assert.equal(ruleRes.status, 200);
    await admin.request('POST', '/admin/favorability.php?action=batch_update', {
        json: { usernames: ['BatchA', 'BatchB'], score: 92, update_date: '2026-12-07' },
        headers: { 'X-CSRF-Token': csrf },
    });
    const favQ = (await anon.request('GET', '/admin/favorability.php?action=query&username=BatchA')).json();
    assert.equal(favQ.found, true);
    assert.equal(favQ.data.score, 92);
    assert.equal(favQ.rules.tiers[0].message, 'Custom85Msg');
    await admin.request('POST', '/admin/favorability.php?action=batch_delete', {
        json: { usernames: ['BatchA', 'BatchB'] },
        headers: { 'X-CSRF-Token': csrf },
    });
    const favQAfter = (await anon.request('GET', '/admin/favorability.php?action=query&username=BatchA')).json();
    assert.equal(favQAfter.found, false);
    assert.equal(favQAfter.rules.not_found_message, 'NotFoundCustom');

    await checkBackup(admin, csrf, 'php');

    // 4. Fail-closed Origin/Referer check on anonymous POST + private message attachment isolation
    const rMissingOrigin = await anon.request('POST', '/admin/api.php?action=save_message', {
        json: { name: 'NoOrigin', email: 'v@example.com', message: 'ShouldFail' },
        omitOrigin: true,
    });
    assert.equal(rMissingOrigin.status, 422, 'Anonymous POST without Origin/Referer must be rejected');

    const rMsg = await anon.request('POST', '/admin/api.php?action=save_message', {
        json: { name: 'VisitorSecret', email: 'v@example.com', message: 'PrivateText', image: 'data:image/png;base64,' + PNG_1X1_B64 },
    });
    assert.equal(rMsg.status, 200);
    const msgs = (await admin.request('GET', '/admin/api.php?action=get_messages')).json().data;
    const msgId = msgs[0].id;
    const imgName = msgs[0].image;
    const privPath = path.join(STORAGE_DIR, 'private_uploads', 'msg_images', imgName);
    assert.ok(fs.existsSync(privPath));
    assert.equal((await anon.request('GET', `/admin/private-media.php?file=${imgName}`)).status, 401);
    assert.equal((await admin.request('GET', `/admin/private-media.php?file=${imgName}`)).status, 200);

    await admin.request('POST', '/admin/api.php?action=delete_message', { json: { id: msgId }, headers: { 'X-CSRF-Token': csrf } });
    assert.ok(!fs.existsSync(privPath));

    // 4b. Community wall submit -> approve -> delete removes from both public and admin lists
    assert.equal((await admin.request('POST', '/admin/api.php?action=save_content', {
        json: { module_switches: { community: true } }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    const wallInit = (await anon.request('GET', '/admin/community.php?action=list')).json();
    assert.ok(wallInit.token);
    const wallSub = (await anon.request('POST', '/admin/community.php?action=submit', {
        json: { name: 'CIWallUser', message: 'WallDeleteCheck', public: true },
        headers: { 'X-Wall-Token': wallInit.token },
    })).json();
    assert.equal(wallSub.success, true);
    const wallAdmList = (await admin.request('GET', '/admin/community.php?action=admin')).json().data;
    const wallDelId = wallAdmList.find((w) => w.message === 'WallDeleteCheck')?.id;
    assert.ok(wallDelId);
    assert.equal((await admin.request('POST', '/admin/community.php?action=moderate', {
        json: { id: wallDelId, status: 'approved' }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    assert.ok((await anon.request('GET', '/admin/community.php?action=list')).json().data.some((w) => w.id === wallDelId));
    assert.equal((await admin.request('POST', '/admin/community.php?action=moderate', {
        json: { id: wallDelId, deleted: true }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    assert.ok(!(await anon.request('GET', '/admin/community.php?action=list')).json().data.some((w) => w.id === wallDelId), 'PHP deleted wall item must not appear publicly');
    assert.ok(!(await admin.request('GET', '/admin/community.php?action=admin')).json().data.some((w) => w.id === wallDelId), 'PHP deleted wall item must not remain in admin list');

    // 5. Draft post cover isolation (reverting published post to draft hides cover URL from public/)
    const covFd = new FormData();
    covFd.append('cover', new Blob([Buffer.from(PNG_1X1_B64, 'base64')], { type: 'image/png' }), 'cov.png');
    covFd.append('csrf_token', csrf);
    const covRes = await fetch(BASE + '/admin/api.php?action=upload_post_cover', {
        method: 'POST',
        headers: { Origin: BASE, Cookie: admin.cookieHeader(), 'X-CSRF-Token': csrf },
        body: covFd,
    });
    const covUrl = (await covRes.json()).data.url;
    const savedPubPost = (await admin.request('POST', '/admin/api.php?action=save_post', {
        json: { title: 'CoverTest', content: '<p>Hi</p>', cover: covUrl, published: true },
        headers: { 'X-CSRF-Token': csrf },
    })).json().data;
    assert.equal((await anon.request('GET', '/' + covUrl)).status, 200);

    // Revert to draft. The stored cover becomes private again.
    await admin.request('POST', '/admin/api.php?action=save_post', {
        json: { id: savedPubPost.id, title: 'CoverTest', content: '<p>Hi</p>', cover: covUrl, published: false },
        headers: { 'X-CSRF-Token': csrf },
    });
    assert.equal((await anon.request('GET', '/' + covUrl)).status, 404, 'Draft post cover must not remain publicly accessible');

    if (driver === 'file') {
        const photoFile = path.join(STORAGE_DIR, 'photo_wall.json');
        const raw = fs.readFileSync(photoFile);
        const url = '/admin/photo-wall.php';
        const checkBlocked = async () => {
            const get = await admin.request('GET', url);
            assert.equal(get.status, 503);
            assert.ok(!get.json().version);
            const save = await admin.request('POST', url, {
                headers: { 'X-CSRF-Token': csrf }, json: { version: crypto.createHash('sha256').update('[]').digest('hex'), albums: [] },
            });
            assert.equal(save.status, 503);
        };
        for (const value of ['', '{', '{}', 'null', '[{"photos":{}}]']) {
            fs.writeFileSync(photoFile, value);
            await checkBlocked();
            assert.equal(fs.readFileSync(photoFile, 'utf8'), value);
        }
        fs.unlinkSync(photoFile);
        await checkBlocked();
        fs.mkdirSync(photoFile);
        await checkBlocked();
        fs.rmdirSync(photoFile);
        fs.writeFileSync(photoFile, raw);
        console.log('[PASS] F02 empty, malformed, missing and unreadable photo storage');
    }
    await checkEditor(admin, csrf);

    // 6. Photo wall upload, snapshot-protected retention & expired orphan cleanup
    const uploadPhotoWallFile = async () => {
        const fd = new FormData();
        fd.append('action', 'upload');
        fd.append('csrf_token', csrf);
        fd.append('images[]', new Blob([Buffer.from(PNG_1X1_B64, 'base64')], { type: 'image/png' }), 'test.png');
        const up = await fetch(BASE + '/admin/photo-wall.php', {
            method: 'POST',
            headers: { Origin: BASE, Cookie: admin.cookieHeader(), 'X-CSRF-Token': csrf },
            body: fd,
        });
        return (await up.json()).data[0];
    };
    const uploadedPhoto = await uploadPhotoWallFile();
    const uploadedDiskPath = path.join(PUBLIC_DIR, uploadedPhoto.url);
    await admin.request('POST', '/admin/photo-wall.php', {
        json: { version: (await admin.request('GET', '/admin/photo-wall.php')).json().version, albums: [{ id: 'alb_ci', title: 'CI相册', date: '', description: '', photos: [uploadedPhoto], timeline: [] }] },
        headers: { 'X-CSRF-Token': csrf },
    });
    assert.ok(fs.existsSync(uploadedDiskPath));
    // 移除照片并保存，此时前一个版本留在 photos 历史快照中，磁盘图片不得被误删
    await admin.request('POST', '/admin/photo-wall.php', {
        json: { version: (await admin.request('GET', '/admin/photo-wall.php')).json().version, albums: [{ id: 'alb_ci', title: 'CI相册', date: '', description: '', photos: [], timeline: [] }] },
        headers: { 'X-CSRF-Token': csrf },
    });
    assert.ok(fs.existsSync(uploadedDiskPath), 'Photo referenced by valid history snapshot must be retained');
    const pwHist = (await admin.request('GET', '/admin/content-history.php?action=list')).json().data;
    const pwSnap = pwHist.find((h) => h.kind === 'photos' && h.label.includes('保存照片墙'));
    assert.ok(pwSnap, 'Photo wall save must produce a photos snapshot');
    assert.equal((await admin.request('POST', '/admin/content-history.php?action=restore', {
        json: { id: pwSnap.id }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    assert.equal((await anon.request('GET', '/' + uploadedPhoto.url)).status, 200, 'Restored photo wall snapshot must serve original image');

    // 未进入任何快照的过期未绑定临时图片超过 2 小时仍应被清理
    const orphanPhoto = await uploadPhotoWallFile();
    const orphanDiskPath = path.join(PUBLIC_DIR, orphanPhoto.url);
    const threeHoursAgo = new Date(Date.now() - 3 * 3600 * 1000);
    fs.utimesSync(orphanDiskPath, threeHoursAgo, threeHoursAgo);
    await admin.request('POST', '/admin/photo-wall.php', {
        json: { version: (await admin.request('GET', '/admin/photo-wall.php')).json().version, albums: [{ id: 'alb_ci', title: 'CI相册', date: '', description: '', photos: [uploadedPhoto], timeline: [] }] },
        headers: { 'X-CSRF-Token': csrf },
    });
    assert.ok(!fs.existsSync(orphanDiskPath), 'Expired unreferenced upload must still be cleaned up');

    // 7. VRC signature replay protection + privacy masking, stealth mode, heatmap, friend sync & alert
    const vrcSec = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
    await admin.request('POST', '/admin/api.php?action=save_vrc_secret', { json: { secret: vrcSec }, headers: { 'X-CSRF-Token': csrf } });
    const signVrc = (obj, offsetSec = 0, action = 'status') => {
        const b = JSON.stringify(obj);
        const ts = String(Math.floor(Date.now() / 1000) + offsetSec);
        const nonce = crypto.randomBytes(16).toString('hex');
        const input = `LH-VRC-2\nPOST\n/admin/vrc-ingest.php\n${action}\n${ts}\n${nonce}\n${b}`;
        const s = crypto.createHmac('sha256', vrcSec).update(input).digest('hex');
        return { b, h: { 'Content-Type': 'application/json', 'X-VRC-Timestamp': ts, 'X-VRC-Nonce': nonce, 'X-VRC-Signature': s } };
    };
    const p1 = signVrc({ display_name: 'ReplayCheck', status: 'join me', instance_privacy: 'friends_plus', world_label: 'FriendsPlusWorld', today_seconds: 1200, session_seconds: 300, ttl_seconds: 120 });
    assert.equal((await anon.request('POST', '/admin/vrc-ingest.php', { body: p1.b, headers: p1.h })).status, 200);
    assert.equal((await anon.request('POST', '/admin/vrc-ingest.php', { body: p1.b, headers: p1.h })).status, 409, 'Replayed VRC payload must be rejected');

    await admin.request('POST', '/admin/api.php?action=save_content', {
        json: { vrc_public: true, vrc_settings: { hide_private_world: true, private_world_label: '隐私保护房间', show_heatmap: true, friend_sync_enabled: true } },
        headers: { 'X-CSRF-Token': csrf },
    });
    const privSt = (await anon.request('GET', '/admin/vrc-status.php')).json().data;
    assert.equal(privSt.profile.world_label, '隐私保护房间', 'Private instance world_label must be masked');
    assert.equal(privSt.top_worlds.length, 0, 'Private room must NOT enter public top_worlds');
    assert.equal(privSt.heatmap.length, 30);

    const p2 = signVrc({ display_name: 'ReplayCheck', status: 'active', instance_privacy: 'public', world_label: 'OpenPlaza', today_seconds: 1500, session_seconds: 600, ttl_seconds: 120 }, 1);
    assert.equal((await anon.request('POST', '/admin/vrc-ingest.php', { body: p2.b, headers: p2.h })).status, 200);
    const pubSt = (await anon.request('GET', '/admin/vrc-status.php')).json().data;
    assert.equal(pubSt.profile.world_label, 'OpenPlaza');
    assert.equal(pubSt.top_worlds[0].name, 'OpenPlaza');

    // Stealth mode forces offline publicly
    await admin.request('POST', '/admin/api.php?action=save_content', {
        json: { vrc_settings: { stealth_mode: true } },
        headers: { 'X-CSRF-Token': csrf },
    });
    const stealthSt = (await anon.request('GET', '/admin/vrc-status.php')).json().data;
    assert.equal(stealthSt.profile.status, 'offline');
    assert.equal(stealthSt.profile.world_label, '');
    assert.equal(stealthSt.profile.today_seconds, null);
    assert.equal(stealthSt.updated_at, '');
    assert.deepEqual(stealthSt.heatmap, []);
    assert.deepEqual(stealthSt.top_worlds, []);
    await admin.request('POST', '/admin/api.php?action=save_content', {
        json: { vrc_settings: { stealth_mode: false } },
        headers: { 'X-CSRF-Token': csrf },
    });

    // Friend sync -> pending queue -> import & ignore -> no public leak (DemoFriend already in favorability must be skipped)
    const pf = signVrc({ friends: [{ id: 'usr_1', display_name: 'CloudFriendNew' }, { id: 'usr_2', display_name: 'DemoFriend' }] }, 2, 'sync_friends');
    const sfRes = (await anon.request('POST', '/admin/vrc-ingest.php?action=sync_friends', { body: pf.b, headers: pf.h })).json();
    assert.equal(sfRes.added, 1);
    const pAlert = signVrc({ type: 'auth_expired', message: 'Cookie expired in CI' }, 3, 'alert');
    assert.equal((await anon.request('POST', '/admin/vrc-ingest.php?action=alert', { body: pAlert.b, headers: pAlert.h })).status, 200);

    const vrcAdm = (await admin.request('GET', '/admin/api.php?action=get_vrc_admin')).json().data;
    assert.equal(vrcAdm.alert_state.active, true);
    assert.ok(vrcAdm.pending_friends.some((f) => f.display_name === 'CloudFriendNew'));
    const pubLeakCheck = (await anon.request('GET', '/admin/vrc-status.php')).text();
    assert.ok(!pubLeakCheck.includes('CloudFriendNew') && !pubLeakCheck.includes('auth_expired'));

    await admin.request('POST', '/admin/api.php?action=vrc_pending_action', {
        json: { op: 'import', names: ['CloudFriendNew'], score: 75 },
        headers: { 'X-CSRF-Token': csrf },
    });
    const importedFav = (await anon.request('GET', '/admin/favorability.php?action=query&username=CloudFriendNew')).json();
    assert.equal(importedFav.found, true);
    assert.equal(importedFav.data.score, 75);

    // VRCX historical heatmap & world stats import (idempotent merge + replay protection)
    const appTz = phpEnv.APP_TIMEZONE;
    const formatAppDate = (ms) => new Intl.DateTimeFormat('en-CA', {
        timeZone: appTz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(new Date(ms));
    const todayIso = formatAppDate(Date.now());
    const yesterdayIso = formatAppDate(Date.now() - 86400 * 1000);
    const histPayload = {
        mode: 'merge',
        daily_history: { [yesterdayIso]: 5400, [todayIso]: 3600 },
        world_stats: { 'Demo Hub World': { visits: 4, seconds: 5400 } },
    };
    const pHist = signVrc(histPayload, 4, 'import_history');
    const histRes1 = await anon.request('POST', '/admin/vrc-ingest.php?action=import_history', { body: pHist.b, headers: pHist.h });
    assert.equal(histRes1.status, 200);
    assert.equal(histRes1.json().days_imported, 2);
    assert.equal(histRes1.json().worlds_imported, 1);
    assert.equal((await anon.request('POST', '/admin/vrc-ingest.php?action=import_history', { body: pHist.b, headers: pHist.h })).status, 409, 'Replayed history import must be rejected');

    const pHist2 = signVrc(histPayload, 5, 'import_history');
    assert.equal((await anon.request('POST', '/admin/vrc-ingest.php?action=import_history', { body: pHist2.b, headers: pHist2.h })).status, 200);
    const afterHistSt = (await anon.request('GET', '/admin/vrc-status.php')).json().data;
    assert.ok(afterHistSt.week_seconds >= 9000, 'Heatmap week_seconds should include imported days');
    assert.ok(afterHistSt.profile.today_seconds >= 3600, 'Imported today history should sync profile.today_seconds');
    const demoWorld = (afterHistSt.top_worlds || []).find((w) => w.name === 'Demo Hub World');
    assert.ok(demoWorld && demoWorld.visits === 4 && demoWorld.seconds === 5400, 'Repeated merge import must stay idempotent');

    // Restarted bridge pushing smaller today_seconds must preserve imported today total and add positive deltas
    const hb1 = signVrc({
        display_name: 'DemoVrcUser',
        status: 'active',
        instance_privacy: 'invite_plus',
        world_label: 'Secret Room',
        session_seconds: 120,
        today_seconds: 120,
        ttl_seconds: 120,
    }, 6);
    assert.equal((await anon.request('POST', '/admin/vrc-ingest.php', { body: hb1.b, headers: hb1.h })).status, 200);
    const hb2 = signVrc({
        display_name: 'DemoVrcUser',
        status: 'active',
        instance_privacy: 'invite_plus',
        world_label: 'Secret Room',
        session_seconds: 240,
        today_seconds: 240,
        ttl_seconds: 120,
    }, 7);
    assert.equal((await anon.request('POST', '/admin/vrc-ingest.php', { body: hb2.b, headers: hb2.h })).status, 200);
    const afterHbRaw = (await anon.request('GET', '/admin/vrc-status.php')).text();
    assert.ok(!afterHbRaw.includes('_raw_bridge_today'), 'Internal delta tracker must never leak publicly');
    const afterHbSt = JSON.parse(afterHbRaw).data;
    assert.ok(afterHbSt.profile.today_seconds >= 3720, 'Live heartbeat delta must accumulate on top of imported today_seconds');

    await checkBridge(admin, anon, csrf, vrcSec);

    // 8. Backup XSS sanitization + retraction + password rotation session invalidation
    const bkName = (await admin.request('POST', '/admin/api.php?action=export_backup', { json: { note: 'ci' }, headers: { 'X-CSRF-Token': csrf } })).json().data.filename;
    const bkPath = path.join(STORAGE_DIR, 'backups', bkName);
    const bkObj = JSON.parse(fs.readFileSync(bkPath, 'utf8'));
    bkObj.data.posts = [{
        id: 'post_ci_xss', title: 'XSS', subtitle: '', cover: 'javascript:alert(1)',
        content: '<p>Clean</p><script>evil()</script>', tags: [], published: true, pinned: false, scheduled_at: '', novel_mode: false, chars_per_page: 1800, created_at: '2026-12-06 12:00:00'
    }];
    bkObj.data.photos = [{
        id: 'alb_xss', title: 'XSSAlb', date: '', description: '',
        photos: [{ url: 'javascript:alert(2)', caption: 'bad' }, { url: 'assets/demo-photo-1.svg', caption: 'ok' }],
        timeline: []
    }];
    fs.writeFileSync(bkPath, JSON.stringify(bkObj), 'utf8');
    const resignCode = `
        require getenv('LH_TEST_ROOT') . '/app/bootstrap.php';
        $p = LH_STORAGE_DIR . '/backups/' . basename($argv[1]);
        $b = json_decode(file_get_contents($p), true);
        $b['checksum'] = hash('sha256', lh_encode_json($b['data']));
        file_put_contents($p, lh_encode_json($b));
    `;
    assert.equal(spawnSync(PHP_BIN, [...phpPaths, '-r', resignCode, '--', bkName], phpOpts).status, 0);
    assert.equal((await admin.request('POST', '/admin/api.php?action=restore_backup', { form: { file: bkName }, headers: { 'X-CSRF-Token': csrf } })).status, 422);
    assert.equal((await anon.request('GET', '/admin/public-content.php?action=post&id=post_ci_xss')).status, 404);
    bkObj.data.photos[0].photos.shift();
    fs.writeFileSync(bkPath, JSON.stringify(bkObj), 'utf8');
    assert.equal(spawnSync(PHP_BIN, [...phpPaths, '-r', resignCode, '--', bkName], phpOpts).status, 0);
    assert.equal((await admin.request('POST', '/admin/api.php?action=restore_backup', { form: { file: bkName }, headers: { 'X-CSRF-Token': csrf } })).status, 200);

    const restoredPost = (await anon.request('GET', '/admin/public-content.php?action=post&id=post_ci_xss')).json().data;
    assert.ok(!restoredPost.content.toLowerCase().includes('<script') && restoredPost.cover === '');

    // 8b. messages & guest_messages pre-restore snapshots must be listable, previewable, downloadable & restorable
    await admin.request('POST', '/admin/api.php?action=save_content', {
        json: { module_switches: { photowall: true, contact: true, quick_note: true } },
        headers: { 'X-CSRF-Token': csrf },
    });
    assert.equal((await anon.request('POST', '/admin/guest-messages.php?action=save', {
        json: { message: 'SnapGuestMsg', website: '' },
    })).status, 200);
    assert.equal((await anon.request('POST', '/admin/api.php?action=save_message', {
        json: { name: 'SnapSender', contact: 'snap@example.com', message: 'SnapContactMsg' },
    })).status, 200);
    const bkNameMsg = (await admin.request('POST', '/admin/api.php?action=export_backup', {
        json: { note: 'msg_snap_test' }, headers: { 'X-CSRF-Token': csrf },
    })).json().data.filename;
    const msgBeforeRestore = (await admin.request('GET', '/admin/api.php?action=get_messages')).json().data.find((m) => m.message === 'SnapContactMsg');
    const guestBeforeRestore = (await admin.request('GET', '/admin/guest-messages.php?action=list')).json().data.find((g) => g.message === 'SnapGuestMsg');
    assert.ok(msgBeforeRestore && guestBeforeRestore);
    assert.equal((await admin.request('POST', '/admin/api.php?action=restore_backup', {
        form: { file: bkNameMsg }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    const histAfterMsgRestore = (await admin.request('GET', '/admin/content-history.php?action=list')).json().data;
    const msgSnap = histAfterMsgRestore.find((h) => h.kind === 'messages');
    const guestSnap = histAfterMsgRestore.find((h) => h.kind === 'guest_messages');
    assert.ok(msgSnap && guestSnap, 'Backup restore must emit listable messages & guest_messages snapshots');
    for (const [snap, expectedUnit] of [[msgSnap, '条联系私信'], [guestSnap, '条快速留言']]) {
        const pv = (await admin.request('GET', `/admin/content-history.php?action=preview&id=${snap.id}`)).json();
        assert.equal(pv.success, true);
        assert.ok(pv.data.summary.includes(expectedUnit));
        const dl = await admin.request('GET', `/admin/content-history.php?action=download&id=${snap.id}`);
        assert.equal(dl.status, 200);
    }
    await admin.request('POST', '/admin/api.php?action=delete_message', {
        json: { id: msgBeforeRestore.id }, headers: { 'X-CSRF-Token': csrf },
    });
    await admin.request('POST', '/admin/guest-messages.php?action=delete', {
        json: { id: guestBeforeRestore.id }, headers: { 'X-CSRF-Token': csrf },
    });
    assert.equal((await admin.request('POST', '/admin/content-history.php?action=restore', {
        json: { id: msgSnap.id }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    assert.equal((await admin.request('POST', '/admin/content-history.php?action=restore', {
        json: { id: guestSnap.id }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    assert.ok((await admin.request('GET', '/admin/api.php?action=get_messages')).json().data.some((m) => m.id === msgBeforeRestore.id));
    assert.ok((await admin.request('GET', '/admin/guest-messages.php?action=list')).json().data.some((g) => g.id === guestBeforeRestore.id));

    await admin.request('POST', '/admin/api.php?action=save_content', {
        json: { posts_enabled: false, vrc_public: false, favorability_enabled: false },
        headers: { 'X-CSRF-Token': csrf },
    });
    assert.equal((await anon.request('GET', '/admin/public-content.php?action=posts')).status, 403);
    assert.equal((await anon.request('GET', '/admin/favorability.php?action=query&username=DemoFriend')).status, 403);
    assert.equal((await anon.request('GET', '/admin/vrc-status.php')).json().data.available, false);

    const admin2 = new CookieClient();
    const loginHtml = (await admin2.request('GET', '/admin/index.php')).text();
    const loginCsrf = loginHtml.match(/name="csrf_token"\s+value="([a-f0-9]+)"/)[1];
    assert.ok([301, 302].includes((await admin2.request('POST', '/admin/index.php', { form: { csrf_token: loginCsrf, username: 'ciadmin', password: 'StrongPass!2026' } })).status));
    assert.equal((await admin2.request('GET', '/admin/api.php?action=get_overview')).status, 200);

    // 更换头像后旧头像被存活 content 历史快照保留，恢复历史快照不破图
    const avPngBuf = Buffer.from(PNG_1X1_B64, 'base64');
    const fdAv1 = new FormData();
    fdAv1.append('avatar', new Blob([avPngBuf], { type: 'image/png' }), 'av1.png');
    fdAv1.append('csrf_token', csrf);
    const av1Res = (await admin.request('POST', '/admin/api.php?action=upload_avatar', { body: fdAv1 })).json();
    assert.equal(av1Res.success, true);
    const av1Path = av1Res.data.avatar;

    const fdAv2 = new FormData();
    fdAv2.append('avatar', new Blob([avPngBuf], { type: 'image/png' }), 'av2.png');
    fdAv2.append('csrf_token', csrf);
    const av2Res = (await admin.request('POST', '/admin/api.php?action=upload_avatar', { body: fdAv2 })).json();
    assert.equal(av2Res.success, true);
    assert.notEqual(av2Res.data.avatar, av1Path);
    assert.equal((await anon.request('GET', '/' + av1Path)).status, 200, 'Old avatar referenced by live content snapshot must be retained');
    const contentHistAfterAv = (await admin.request('GET', '/admin/content-history.php?action=list')).json().data;
    const avSnap = contentHistAfterAv.find((h) => h.kind === 'content' && h.label.includes('更换站点头像'));
    assert.ok(avSnap);
    assert.equal((await admin.request('POST', '/admin/content-history.php?action=restore', {
        json: { id: avSnap.id }, headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    assert.equal((await anon.request('GET', '/admin/api.php?action=get_content')).json().data.avatar, av1Path);
    assert.equal((await anon.request('GET', '/' + av1Path)).status, 200);

    // PHP 动态分享 Meta 验证（public/index.php 与 public/post.php）
    const staticIndexHtml = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    assert.ok(!staticIndexHtml.split('</head>')[0].includes('XiGua_Ohh'), 'Static index.html head must not hardcode author nickname');
    assert.ok(staticIndexHtml.includes('<span class="xh-nav-brand-text">LiquidHome</span>'), 'Static index.html nav brand must be neutral');
    assert.ok(!fs.readFileSync(path.join(PUBLIC_DIR, 'manifest.webmanifest'), 'utf8').includes('XiGua_Ohh'), 'Static manifest must not hardcode author nickname');
    assert.equal((await admin.request('POST', '/admin/api.php?action=save_content', {
        json: { site_name: 'PHP_Share_Site', intro: 'PHP Meta Intro $1 & <ok>', posts_enabled: true },
        headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    const phpHome = await anon.request('GET', '/index.php');
    assert.equal(phpHome.status, 200);
    const phpHomeCsp = phpHome.headers.get('Content-Security-Policy') || '';
    assert.ok(phpHomeCsp.includes("script-src 'self'") && !/script-src[^;]*'unsafe-inline'/.test(phpHomeCsp), 'PHP index.php must enforce strict script-src CSP');
    assert.ok(!/<script(?![^>]*\bsrc=)/i.test(phpHome.text()), 'PHP index.php must not contain inline scripts');
    assert.ok(phpHome.text().includes('<title>PHP_Share_Site</title>'));
    assert.ok(phpHome.text().includes('itemprop="name" content="PHP_Share_Site"'));
    assert.ok(phpHome.text().includes('PHP Meta Intro $1 &amp; &lt;ok&gt;'));
    assert.ok(phpHome.text().includes(`content="${BASE}/${av1Path}"`), 'PHP index.php must inject absolute avatar share image URL');
    assert.ok(phpHome.text().includes('<span class="xh-nav-brand-text">PHP_Share_Site</span>'));
    assert.ok(!phpHome.text().split('</head>')[0].includes('XiGua_Ohh'), 'PHP index.php head must not leak author nickname');
    const phpPostShare = await anon.request('GET', '/post.php?id=post_ci_xss');
    assert.equal(phpPostShare.status, 200);
    assert.ok(phpPostShare.text().includes('<span class="xh-nav-brand-text">PHP_Share_Site</span>') && phpPostShare.text().includes(`content="${BASE}/${av1Path}"`));
    assert.ok(!phpPostShare.text().split('</head>')[0].includes('XiGua_Ohh'), 'PHP post.php head must not leak author nickname');

    // Online updater endpoint security checks (auth + disabled write gate by default)
    assert.equal((await anon.request('GET', '/admin/updater.php?action=status')).status, 401);
    const updStatusRes = await admin.request('GET', '/admin/updater.php?action=status');
    assert.equal(updStatusRes.status, 200);
    assert.equal(updStatusRes.json().data.runtime, 'php');
    assert.equal(updStatusRes.json().data.current_version, '1.5.7');
    assert.equal(updStatusRes.json().data.web_updater_enabled, false);
    assert.equal((await admin.request('POST', '/admin/updater.php?action=apply_release', {
        json: { current_password: 'StrongPass!2026' },
        headers: { 'X-CSRF-Token': csrf },
    })).status, 403, 'PHP online updater writes must return 403 unless ENABLE_WEB_UPDATER=true');

    assert.equal((await admin.request('POST', '/admin/api.php?action=change_password', {
        json: { old_password: 'StrongPass!2026', new_password: 'NewStrongPass!2026' },
        headers: { 'X-CSRF-Token': csrf },
    })).status, 200);
    assert.equal((await admin2.request('GET', '/admin/api.php?action=get_overview')).status, 401);

    console.log(`[PASS] ${driver.toUpperCase()} full runtime E2E suite passed`);
}

async function main() {
    prepareSandbox();
    let srv = null;
    try {
        runPhpUnitChecks();
        const postTest = 'post-index-regressions.php';
        fs.copyFileSync(path.join(__dirname, postTest), path.join(SANDBOX_ROOT, postTest));
        for (const driver of ['file', 'sqlite']) {
            const dir = path.join(SANDBOX_ROOT, 'post-index-' + driver);
            fs.mkdirSync(dir);
            const env = { ...phpEnv, DB_DRIVER: driver, STORAGE_DIR: dir, LH_TEST_STORAGE: dir };
            const test = spawnSync(PHP_BIN, [...phpPaths, postTest], { ...phpOpts, env });
            assert.equal(test.status, 0, test.stderr || String(test.error));
            process.stdout.write(test.stdout);
        }
        for (const preset of [false, true]) {
            const env = { ...phpEnv };
            if (preset) {
                console.log('[S08] Preconfigured SQLite, empty storage and no APP_SECRET');
                env.DB_DRIVER = 'sqlite';
                delete env.APP_SECRET;
            }
            let serverLogs = '';
            srv = spawn(PHP_BIN, [...phpPaths, '-d', 'opcache.jit=0', '-d', 'memory_limit=96M', '-S', `127.0.0.1:${PORT}`, '-t', PUBLIC_DIR], { ...phpOpts, env, stdio: ['ignore', 'pipe', 'pipe'] });
            srv.stdout.on('data', (d) => { serverLogs += d.toString(); });
            srv.stderr.on('data', (d) => { serverLogs += d.toString(); });

            const marker = crypto.randomBytes(12).toString('hex');
            fs.writeFileSync(path.join(PUBLIC_DIR, 'ready.txt'), marker);
            let ready = false;
            for (let i = 0; i < 40; i++) {
                try {
                    const r = await fetch(`${BASE}/ready.txt`, { redirect: 'manual' });
                    if (r.status === 200 && await r.text() === marker) { ready = true; break; }
                } catch {}
                await new Promise((r) => setTimeout(r, 150));
            }
            assert.ok(ready && srv.exitCode === null, 'Isolated PHP server did not start: ' + serverLogs);
            await runDriverSuite('sqlite');
            if (!preset) await runDriverSuite('file');
            assert.ok(!/Fatal error|Warning:|Deprecated:/i.test(serverLogs), `PHP server emitted errors:\n${serverLogs}`);
            const exited = new Promise(resolve => srv.once('exit', resolve));
            srv.kill();
            await exited;
            srv = null;
        }
        console.log('\nALL CI SECURITY & ISOLATED SANDBOX E2E SUITES PASSED!');
    } finally {
        if (srv) {
            srv.kill();
            await new Promise((r) => setTimeout(r, 200));
        }
        sandbox.cleanup();
    }
}

main().catch((err) => {
    console.error(err);
    sandbox.cleanup();
    process.exit(1);
});
