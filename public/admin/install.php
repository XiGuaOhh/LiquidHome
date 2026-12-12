<?php
declare(strict_types=1);

/**
 * 三模式一键安装向导（支持 MySQL/MariaDB 账密建表、SQLite 3 单文件数据库、本地隔离 JSON 文件）
 */

require_once __DIR__ . '/../../app/bootstrap.php';

$documentRoot = realpath((string) ($_SERVER['DOCUMENT_ROOT'] ?? ''));
if ($documentRoot !== false && $documentRoot === realpath(LH_ROOT)) {
    http_response_code(403);
    exit('请将网站运行目录指向 public/ 后再安装。');
}

if (lh_is_installed()) {
    header('Location: index.php');
    exit;
}

lh_session_start();
$csrf = lh_csrf_token();
$errorMsg = '';
$phpOk = version_compare(PHP_VERSION, '8.1.0', '>=');
$storageOk = is_dir(LH_STORAGE_DIR) ? is_writable(LH_STORAGE_DIR) : is_writable(dirname(LH_STORAGE_DIR));
$uploadsOk = is_dir(LH_UPLOADS_DIR) ? is_writable(LH_UPLOADS_DIR) : is_writable(dirname(LH_UPLOADS_DIR));
$pdoMysqlOk = extension_loaded('pdo_mysql');
$pdoSqliteOk = extension_loaded('pdo_sqlite');

$checks = [
    ['label' => 'PHP 版本 (' . PHP_VERSION . ')', 'ok' => $phpOk, 'req' => '要求 >= 8.1'],
    ['label' => 'MySQL 驱动 (pdo_mysql)', 'ok' => $pdoMysqlOk, 'req' => '连接 MySQL 必备'],
    ['label' => 'SQLite 驱动 (pdo_sqlite)', 'ok' => $pdoSqliteOk, 'req' => '单文件数据库'],
    ['label' => 'GD / OpenSSL 扩展', 'ok' => extension_loaded('gd') && extension_loaded('openssl'), 'req' => '缩略图与加密'],
    ['label' => 'storage/ 数据隔离目录', 'ok' => $storageOk, 'req' => '需可写权限'],
    ['label' => 'public/uploads/ 上传目录', 'ok' => $uploadsOk, 'req' => '需可写权限'],
];

$remoteAddr = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
$rawHost = strtolower((string) ($_SERVER['HTTP_HOST'] ?? ''));
$hostOnly = preg_replace('/:\d+$/', '', $rawHost);
$allowTokenlessDev = strtolower((string) (getenv('ALLOW_TOKENLESS_LOCAL_INSTALL') ?: 'false')) === 'true';
$isLocalLoopback = $allowTokenlessDev
    && in_array($remoteAddr, ['127.0.0.1', '::1'], true)
    && in_array($hostOnly, ['localhost', '127.0.0.1', '[::1]'], true)
    && empty($_SERVER['HTTP_X_FORWARDED_FOR'])
    && empty($_SERVER['HTTP_X_REAL_IP'])
    && empty($_SERVER['HTTP_CF_CONNECTING_IP'])
    && empty($_SERVER['HTTP_FORWARDED'])
    && empty($_SERVER['HTTP_X_FORWARDED_HOST']);

function lh_install_token_expected(): string
{
    $envToken = trim((string) (getenv('INSTALL_TOKEN') ?: ''));
    if ($envToken !== '') {
        return $envToken;
    }
    lh_protect_storage_dir();
    $tokenPath = LH_STORAGE_DIR . '/.install_token';
    if (is_file($tokenPath)) {
        $existing = trim((string) @file_get_contents($tokenPath));
        if ($existing !== '') {
            return $existing;
        }
    }
    $generated = bin2hex(random_bytes(16));
    if (@file_put_contents($tokenPath, $generated, LOCK_EX) === false) {
        throw new RuntimeException('无法生成安装口令文件，请检查 storage/ 目录权限。');
    }
    @chmod($tokenPath, 0600);
    return $generated;
}

function lh_verify_install_gate(string $providedToken, bool $isLoopback): void
{
    if ($isLoopback && trim((string) (getenv('INSTALL_TOKEN') ?: '')) === '') {
        return;
    }
    $expected = lh_install_token_expected();
    if ($providedToken === '' || !hash_equals($expected, trim($providedToken))) {
        throw new InvalidArgumentException('安装口令不正确，请在服务器 storage/.install_token（或 .env 的 INSTALL_TOKEN）中查看。');
    }
}

if (!$isLocalLoopback || trim((string) (getenv('INSTALL_TOKEN') ?: '')) !== '') {
    try {
        lh_install_token_expected();
    } catch (Throwable $e) {
        $errorMsg = $e->getMessage();
    }
}

// 此时目标库可能尚未建表，不能调用依赖 lh_secret() 或 lh_store 的站点限流。
function lh_install_rate_limit(string $action, int $limit, int $window): void
{
    $key = hash('sha256', $action . '|' . lh_client_ip());
    if (!lh_reserve_rate_key($key, $limit, $window, false, true)['allowed']) {
        lh_json_response(['success' => false, 'message' => '操作过于频繁，请稍后再试。'], 429);
    }
}

// 处理 AJAX 数据库连通性测试
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST' && ($_GET['action'] ?? '') === 'test_db') {
    try {
        lh_origin_check();
        lh_install_rate_limit('install_test_db', 15, 60);
        $body = lh_read_json_body(16384);
        $token = (string) ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? $body['csrf_token'] ?? '');
        if (!lh_verify_csrf($token)) {
            lh_json_response(['success' => false, 'message' => '安全令牌无效，请刷新页面。'], 403);
        }
        lh_verify_install_gate((string) ($body['install_token'] ?? ''), $isLocalLoopback);
        $driver = in_array($body['storage_driver'] ?? '', ['mysql', 'sqlite', 'file'], true)
            ? (string) $body['storage_driver']
            : 'mysql';
        $cfg = [
            'driver' => $driver,
            'host'   => trim((string) ($body['db_host'] ?? '127.0.0.1')),
            'port'   => (int) ($body['db_port'] ?? 3306),
            'dbname' => trim((string) ($body['db_name'] ?? '')),
            'user'   => trim((string) ($body['db_user'] ?? '')),
            'pass'   => (string) ($body['db_pass'] ?? ''),
            'prefix' => trim((string) ($body['db_prefix'] ?? 'lh_')),
            'sqlite' => LH_STORAGE_DIR . '/liquidhome.sqlite',
        ];
        $res = lh_db_test($cfg);
        lh_json_response(['success' => $res['ok'], 'message' => $res['message']], $res['ok'] ? 200 : 422);
    } catch (Throwable $e) {
        lh_json_response(['success' => false, 'message' => $e->getMessage()], 422);
    }
}

$form = [
    'storage_driver' => $_POST['storage_driver'] ?? ($pdoMysqlOk ? 'mysql' : ($pdoSqliteOk ? 'sqlite' : 'file')),
    'db_host'        => trim((string) ($_POST['db_host'] ?? '127.0.0.1')),
    'db_port'        => (string) ($_POST['db_port'] ?? '3306'),
    'db_name'        => trim((string) ($_POST['db_name'] ?? 'liquidhome')),
    'db_user'        => trim((string) ($_POST['db_user'] ?? 'root')),
    'db_prefix'      => trim((string) ($_POST['db_prefix'] ?? 'lh_')),
    'site_name'      => trim((string) ($_POST['site_name'] ?? 'XiGua_Ohh')),
    'username'       => trim((string) ($_POST['username'] ?? 'admin')),
];

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
    $wroteDbCfg = false;
    $mutex = null;
    try {
        lh_origin_check();
        lh_install_rate_limit('install_submit', 10, 300);
        if (!lh_verify_csrf((string) ($_POST['csrf_token'] ?? ''))) {
            throw new InvalidArgumentException('页面安全令牌无效，请刷新后重试。');
        }
        lh_verify_install_gate((string) ($_POST['install_token'] ?? ''), $isLocalLoopback);

        lh_protect_storage_dir();
        $mutex = @fopen(LH_STORAGE_DIR . '/.install.mutex', 'c');
        if (!$mutex || !@flock($mutex, LOCK_EX)) {
            throw new RuntimeException('安装正在进行中或存储目录不可写。');
        }
        if (lh_is_installed()) {
            header('Location: index.php');
            exit;
        }

        $driver = in_array($form['storage_driver'], ['mysql', 'sqlite', 'file'], true) ? $form['storage_driver'] : 'file';
        $siteName = lh_limit_str($form['site_name'] ?: 'XiGua_Ohh', 60);
        $username = lh_limit_str($form['username'], 40);
        $password = (string) ($_POST['password'] ?? '');
        $confirm  = (string) ($_POST['password_confirm'] ?? '');
        $importDemo = !empty($_POST['import_demo']);

        if (!preg_match('/^[a-zA-Z0-9_.-]{3,40}$/', $username)) {
            throw new InvalidArgumentException('管理员用户名需为 3–40 位字母、数字、点或下划线。');
        }
        if (strlen($password) < 8) {
            throw new InvalidArgumentException('管理员密码长度不能少于 8 位。');
        }
        if ($password !== $confirm) {
            throw new InvalidArgumentException('两次输入的密码不一致。');
        }

        $dbCfg = ['driver' => $driver];
        if ($driver === 'mysql') {
            $prefix = lh_db_sanitize_prefix($form['db_prefix']);
            $dbCfg = [
                'driver' => 'mysql',
                'host'   => $form['db_host'],
                'port'   => max(1, min(65535, (int) $form['db_port'])),
                'dbname' => $form['db_name'],
                'user'   => $form['db_user'],
                'pass'   => (string) ($_POST['db_pass'] ?? ''),
                'prefix' => $prefix,
            ];
            $pdo = lh_db_connect($dbCfg);
            lh_db_init_schema($pdo, 'mysql', $prefix);
        } elseif ($driver === 'sqlite') {
            $prefix = lh_db_sanitize_prefix($form['db_prefix']);
            $dbCfg = [
                'driver' => 'sqlite',
                'sqlite' => LH_STORAGE_DIR . '/liquidhome.sqlite',
                'prefix' => $prefix,
            ];
            $pdo = lh_db_connect($dbCfg);
            lh_db_init_schema($pdo, 'sqlite', $prefix);
        }

        lh_db_write_config($dbCfg);
        $wroteDbCfg = true;

        lh_seed_demo_data($importDemo);
        lh_update('content', static function (array $c) use ($siteName): array {
            $c = lh_merge_content_defaults(lh_default_content(), $c);
            if ($siteName !== '') {
                $c['site_name'] = $siteName;
                $c['title'] = $siteName . ' 的主页';
            }
            return $c;
        });

        $sessionVer = bin2hex(random_bytes(16));
        lh_update('admin', static function () use ($username, $password, $siteName, $sessionVer): array {
            return [
                'username'        => $username,
                'password_hash'   => password_hash($password, PASSWORD_DEFAULT),
                'session_version' => $sessionVer,
                'smtp'            => [
                    'enabled'    => false,
                    'host'       => '',
                    'port'       => 465,
                    'encryption' => 'ssl',
                    'username'   => '',
                    'password'   => '',
                    'from_name'  => $siteName ?: 'LiquidHome',
                    'from_email' => '',
                ],
                'installed_at'    => gmdate('c'),
            ];
        });

        // 初始化应用密钥与安装锁（写入失败则中止安装）
        lh_secret();
        if (@file_put_contents(lh_install_lock_path(), gmdate('c') . "\n", LOCK_EX) === false) {
            throw new RuntimeException('无法写入安装锁文件 storage/install.lock，请检查存储目录权限。');
        }
        @chmod(lh_install_lock_path(), 0600);
        @unlink(LH_STORAGE_DIR . '/.install_limits.json');
        if (is_file(LH_STORAGE_DIR . '/.install_token')) {
            @unlink(LH_STORAGE_DIR . '/.install_token');
        }

        session_regenerate_id(true);
        $_SESSION['lh_admin_logged_in'] = true;
        $_SESSION['lh_admin_user'] = $username;
        $_SESSION['lh_session_ver'] = $sessionVer;
        $_SESSION['lh_csrf_token'] = bin2hex(random_bytes(32));
        lh_append_log('install', '完成系统初始化安装（存储模式：' . $driver . '）', 'success', $username);

        header('Location: dashboard.php');
        exit;
    } catch (Throwable $e) {
        if ($wroteDbCfg && is_file(lh_db_config_path())) {
            $cfgPath = lh_db_config_path();
            @unlink($cfgPath);
            clearstatcache(true, $cfgPath);
            if (function_exists('opcache_invalidate')) {
                @opcache_invalidate($cfgPath, true);
            }
        }
        $errorMsg = $e->getMessage();
    } finally {
        if (is_resource($mutex)) {
            @flock($mutex, LOCK_UN);
            @fclose($mutex);
        }
    }
}
$pageNonce = lh_admin_page_nonce();
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>初始化安装 - LiquidHome</title>
    <link rel="icon" href="../assets/app-icon.svg" type="image/svg+xml">
    <script nonce="<?= lh_escape($pageNonce) ?>">(function(r){try{var d=localStorage.getItem('gScheme')==='dark';r.setAttribute('data-g-scheme',d?'dark':'light');}catch(e){r.setAttribute('data-g-scheme','light');}})(document.documentElement);</script>
    <link rel="stylesheet" href="../style/glass-tokens.css?v=1.0.0">
    <link rel="stylesheet" href="../style/admin-glass.css?v=1.0.0">
</head>
<body>
    <div class="lh-bg" aria-hidden="true"></div>
    <main class="lh-auth-shell">
        <section class="lh-glass lh-install-card">
            <div class="lh-auth-top">
                <div class="lh-brand-pill">
                    <img src="../assets/app-icon.svg" alt="LiquidHome">
                    <span>LiquidHome 一键安装向导</span>
                </div>
                <button type="button" class="lh-btn lh-btn-sm" id="schemeToggle">切换明暗</button>
            </div>
            <h1 class="lh-auth-title">欢迎部署 LiquidHome</h1>
            <p class="lh-auth-sub">支持 MySQL/MariaDB 账密建表、零配置 SQLite 3 或免数据库 JSON 文件存储。</p>

            <div class="lh-env-grid" style="margin-bottom: 18px;">
                <?php foreach ($checks as $item): ?>
                    <div class="lh-env-item">
                        <span><?= lh_escape($item['label']) ?></span>
                        <span class="lh-badge <?= $item['ok'] ? 'lh-badge-ok' : 'lh-badge-warn' ?>">
                            <?= $item['ok'] ? '可用' : lh_escape($item['req']) ?>
                        </span>
                    </div>
                <?php endforeach; ?>
            </div>

            <?php if ($errorMsg !== ''): ?>
                <div class="lh-alert lh-alert-err" role="alert"><?= lh_escape($errorMsg) ?></div>
            <?php endif; ?>

            <form method="post" autocomplete="off" id="installForm">
                <input type="hidden" name="csrf_token" value="<?= lh_escape($csrf) ?>">

                <?php if (!$isLocalLoopback || trim((string) (getenv('INSTALL_TOKEN') ?: '')) !== ''): ?>
                <div class="lh-field">
                    <label for="installToken">一次性安装口令（请查看服务器 <code>storage/.install_token</code> 或环境变量 <code>INSTALL_TOKEN</code>）</label>
                    <input class="lh-input" id="installToken" name="install_token" type="password" autocomplete="off" required placeholder="输入安装口令以防止公网抢先初始化">
                </div>
                <?php endif; ?>

                <div class="lh-field">
                    <label for="storageDriver">数据存储方式</label>
                    <select class="lh-select" id="storageDriver" name="storage_driver">
                        <option value="mysql" <?= $form['storage_driver'] === 'mysql' ? 'selected' : '' ?>>MySQL / MariaDB（填写数据库账密，高并发最安全）</option>
                        <option value="sqlite" <?= $form['storage_driver'] === 'sqlite' ? 'selected' : '' ?>>SQLite 3 单文件数据库（免额外账号，自动建库在 Web 根外）</option>
                        <option value="file" <?= $form['storage_driver'] === 'file' ? 'selected' : '' ?>>本地隔离 JSON 文件（极简零数据库依赖）</option>
                    </select>
                </div>

                <div id="mysqlFields" class="lh-card" style="padding:16px;margin-bottom:16px;" <?= $form['storage_driver'] === 'mysql' ? '' : 'hidden' ?>>
                    <div class="lh-row" style="justify-content:space-between;margin-bottom:10px;">
                        <strong style="font-size:14px;">MySQL / MariaDB 连接配置</strong>
                        <button type="button" class="lh-btn lh-btn-sm" id="testDbBtn">测试数据库连接</button>
                    </div>
                    <div class="lh-grid-3">
                        <div class="lh-field"><label for="dbHost">数据库主机</label><input class="lh-input" id="dbHost" name="db_host" value="<?= lh_escape($form['db_host']) ?>"></div>
                        <div class="lh-field"><label for="dbPort">端口</label><input class="lh-input" id="dbPort" name="db_port" type="number" value="<?= lh_escape($form['db_port']) ?>"></div>
                        <div class="lh-field"><label for="dbName">数据库名（需预先建好库）</label><input class="lh-input" id="dbName" name="db_name" value="<?= lh_escape($form['db_name']) ?>"></div>
                    </div>
                    <div class="lh-grid-3">
                        <div class="lh-field"><label for="dbUser">数据库用户名</label><input class="lh-input" id="dbUser" name="db_user" value="<?= lh_escape($form['db_user']) ?>"></div>
                        <div class="lh-field"><label for="dbPass">数据库密码</label><input class="lh-input" id="dbPass" name="db_pass" type="password" autocomplete="new-password"></div>
                        <div class="lh-field"><label for="dbPrefix">数据表前缀</label><input class="lh-input" id="dbPrefix" name="db_prefix" value="<?= lh_escape($form['db_prefix']) ?>" pattern="[a-zA-Z0-9_]{0,20}"></div>
                    </div>
                    <div id="dbTestStatus" class="lh-alert" style="margin-bottom:0;" hidden></div>
                </div>

                <div id="sqliteHint" class="lh-alert" <?= $form['storage_driver'] === 'sqlite' ? '' : 'hidden' ?>>
                    SQLite 3 将自动在 Web 根目录之外创建 <code>storage/liquidhome.sqlite</code> 并开启 WAL 并发模式。
                </div>

                <div id="fileHint" class="lh-alert" <?= $form['storage_driver'] === 'file' ? '' : 'hidden' ?>>
                    本地 JSON 模式将在 Web 根目录之外的 <code>storage/</code> 目录保存数据，支持文件排他锁与版本快照。
                </div>

                <div class="lh-grid-2">
                    <div class="lh-field">
                        <label for="siteName">站点名称</label>
                        <input class="lh-input" id="siteName" name="site_name" type="text" value="<?= lh_escape($form['site_name']) ?>" maxlength="60" required>
                    </div>
                    <div class="lh-field">
                        <label for="username">管理员用户名</label>
                        <input class="lh-input" id="username" name="username" type="text" value="<?= lh_escape($form['username']) ?>" minlength="3" maxlength="40" pattern="[a-zA-Z0-9_.\-]+" required>
                    </div>
                </div>
                <div class="lh-grid-2">
                    <div class="lh-field">
                        <label for="password">管理员密码（至少 8 位）</label>
                        <input class="lh-input" id="password" name="password" type="password" minlength="8" autocomplete="new-password" required>
                    </div>
                    <div class="lh-field">
                        <label for="passwordConfirm">确认管理员密码</label>
                        <input class="lh-input" id="passwordConfirm" name="password_confirm" type="password" minlength="8" autocomplete="new-password" required>
                    </div>
                </div>
                <div class="lh-field">
                    <label class="lh-switch">
                        <input type="checkbox" name="import_demo" value="1" checked>
                        <span>导入开源示例内容（示例文章、占位照片墙与好感度演示数据）</span>
                    </label>
                </div>
                <div class="lh-row" style="margin-top: 18px; justify-content: flex-end;">
                    <a class="lh-btn" href="../index.html">返回首页</a>
                    <button type="submit" class="lh-btn lh-btn-primary">一键初始化并进入后台</button>
                </div>
            </form>
        </section>
    </main>
    <script nonce="<?= lh_escape($pageNonce) ?>">
    (function () {
        var driver = document.getElementById('storageDriver');
        var mysqlBox = document.getElementById('mysqlFields');
        var sqliteHint = document.getElementById('sqliteHint');
        var fileHint = document.getElementById('fileHint');
        var testBtn = document.getElementById('testDbBtn');
        var testStatus = document.getElementById('dbTestStatus');
        var csrf = <?= json_encode($csrf) ?>;

        function syncDriver() {
            var v = driver.value;
            mysqlBox.hidden = v !== 'mysql';
            sqliteHint.hidden = v !== 'sqlite';
            fileHint.hidden = v !== 'file';
        }
        driver.addEventListener('change', syncDriver);
        syncDriver();

        testBtn.addEventListener('click', async function () {
            testBtn.disabled = true;
            testStatus.hidden = false;
            testStatus.className = 'lh-alert';
            testStatus.textContent = '正在测试数据库连接...';
            try {
                var res = await fetch('install.php?action=test_db', {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
                    body: JSON.stringify({
                        install_token: (document.getElementById('installToken') || {}).value || '',
                        storage_driver: driver.value,
                        db_host: document.getElementById('dbHost').value,
                        db_port: document.getElementById('dbPort').value,
                        db_name: document.getElementById('dbName').value,
                        db_user: document.getElementById('dbUser').value,
                        db_pass: document.getElementById('dbPass').value,
                        db_prefix: document.getElementById('dbPrefix').value
                    })
                });
                var data = await res.json();
                testStatus.className = 'lh-alert ' + (data.success ? 'lh-alert-ok' : 'lh-alert-err');
                testStatus.textContent = data.message || (data.success ? '连接成功' : '连接失败');
            } catch (err) {
                testStatus.className = 'lh-alert lh-alert-err';
                testStatus.textContent = '测试请求失败：' + err.message;
            } finally {
                testBtn.disabled = false;
            }
        });

        document.getElementById('schemeToggle').addEventListener('click', function () {
            var root = document.documentElement;
            var next = root.getAttribute('data-g-scheme') === 'dark' ? 'light' : 'dark';
            root.setAttribute('data-g-scheme', next);
            try { localStorage.setItem('gScheme', next); } catch (e) {}
        });
    })();
    </script>
</body>
</html>
