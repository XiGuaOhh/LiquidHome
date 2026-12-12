<?php
declare(strict_types=1);

/**
 * 数据库存储引擎（支持 MySQL/MariaDB 与 SQLite 3，配合 PDO 预处理与行/写锁事务）
 */

function lh_db_config_path(): string
{
    return LH_STORAGE_DIR . '/db.config.php';
}

function lh_db_sanitize_prefix(string $prefix): string
{
    $prefix = trim($prefix);
    if (!preg_match('/^[a-zA-Z0-9_]{0,20}$/', $prefix)) {
        throw new InvalidArgumentException('数据表前缀只能包含 0–20 位字母、数字或下划线。');
    }
    return $prefix;
}

function lh_protect_storage_dir(): void
{
    if (!is_dir(LH_STORAGE_DIR)) {
        @mkdir(LH_STORAGE_DIR, 0750, true);
    }
    $ht = LH_STORAGE_DIR . '/.htaccess';
    if (!is_file($ht)) {
        @file_put_contents($ht, "<IfModule mod_authz_core.c>\n    Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n    Order deny,allow\n    Deny from all\n</IfModule>\n", LOCK_EX);
    }
    $idx = LH_STORAGE_DIR . '/index.html';
    if (!is_file($idx)) {
        @file_put_contents($idx, '', LOCK_EX);
    }
}

function lh_db_config(bool $reload = false): array
{
    static $cached = null;
    if ($reload) {
        $cached = null;
    }
    if ($cached !== null) {
        return $cached;
    }

    $cfgFile = lh_db_config_path();
    if ($reload) {
        clearstatcache(true, $cfgFile);
    }
    if (is_file($cfgFile)) {
        $loaded = require $cfgFile;
        if (is_array($loaded) && in_array($loaded['driver'] ?? '', ['mysql', 'sqlite', 'file'], true)) {
            $cached = $loaded;
            return $cached;
        }
    }

    $envDriver = strtolower(trim((string) (getenv('DB_DRIVER') ?: 'file')));
    if (!in_array($envDriver, ['mysql', 'sqlite', 'file'], true)) {
        $envDriver = 'file';
    }
    $cached = [
        'driver' => $envDriver,
        'host'   => trim((string) (getenv('DB_HOST') ?: '127.0.0.1')),
        'port'   => (int) (getenv('DB_PORT') ?: 3306),
        'dbname' => trim((string) (getenv('DB_NAME') ?: 'liquidhome')),
        'user'   => trim((string) (getenv('DB_USER') ?: 'root')),
        'pass'   => (string) (getenv('DB_PASS') ?: ''),
        'prefix' => lh_db_sanitize_prefix((string) (getenv('DB_PREFIX') ?: 'lh_')),
        'sqlite' => trim((string) (getenv('DB_SQLITE_PATH') ?: (LH_STORAGE_DIR . '/liquidhome.sqlite'))),
    ];
    return $cached;
}

function lh_db_write_config(array $cfg): void
{
    lh_protect_storage_dir();
    $driver = in_array($cfg['driver'] ?? '', ['mysql', 'sqlite', 'file'], true) ? (string) $cfg['driver'] : 'file';
    $clean = ['driver' => $driver];
    if ($driver === 'mysql') {
        $clean['host']   = trim((string) ($cfg['host'] ?? '127.0.0.1'));
        $clean['port']   = max(1, min(65535, (int) ($cfg['port'] ?? 3306)));
        $clean['dbname'] = trim((string) ($cfg['dbname'] ?? ''));
        $clean['user']   = trim((string) ($cfg['user'] ?? ''));
        $clean['pass']   = (string) ($cfg['pass'] ?? '');
        $clean['prefix'] = lh_db_sanitize_prefix((string) ($cfg['prefix'] ?? 'lh_'));
    } elseif ($driver === 'sqlite') {
        $clean['sqlite'] = trim((string) ($cfg['sqlite'] ?? (LH_STORAGE_DIR . '/liquidhome.sqlite')));
        $clean['prefix'] = lh_db_sanitize_prefix((string) ($cfg['prefix'] ?? 'lh_'));
    }

    $php = "<?php\n"
        . "if (!defined('LH_BOOTSTRAPPED')) {\n"
        . "    http_response_code(403);\n"
        . "    exit;\n"
        . "}\n"
        . 'return ' . var_export($clean, true) . ";\n";

    $path = lh_db_config_path();
    $tmp = $path . '.' . bin2hex(random_bytes(6)) . '.tmp';
    try {
        if (@file_put_contents($tmp, $php, LOCK_EX) === false || !@rename($tmp, $path)) {
            throw new RuntimeException('无法写入数据库配置文件，请检查 storage 目录权限。');
        }
        @chmod($path, 0600);
        clearstatcache(true, $path);
        if (function_exists('opcache_invalidate')) {
            @opcache_invalidate($path, true);
        }
    } finally {
        if (is_file($tmp)) {
            @unlink($tmp);
        }
    }
    lh_db_config(true);
    lh_db_reset_pdo();
}

function lh_db_connect(array $cfg): PDO
{
    $driver = (string) ($cfg['driver'] ?? 'file');
    $options = [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_EMULATE_PREPARES   => false,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_TIMEOUT            => 5,
    ];

    if ($driver === 'mysql') {
        if (!extension_loaded('pdo_mysql')) {
            throw new RuntimeException('当前 PHP 未启用 pdo_mysql 扩展。');
        }
        $host = trim((string) ($cfg['host'] ?? ''));
        $port = (int) ($cfg['port'] ?? 3306);
        $dbname = trim((string) ($cfg['dbname'] ?? ''));
        $user = trim((string) ($cfg['user'] ?? ''));
        $pass = (string) ($cfg['pass'] ?? '');
        if ($host === '' || $dbname === '' || $user === '' || $port < 1 || $port > 65535) {
            throw new InvalidArgumentException('请完整填写 MySQL 主机、端口、数据库名和用户名。');
        }
        if (!preg_match('/^[a-zA-Z0-9.\-:\[\]]+$/', $host) || !preg_match('/^[a-zA-Z0-9_\-$]+$/', $dbname)) {
            throw new InvalidArgumentException('数据库主机或库名包含非法字符。');
        }
        if (defined('PDO::MYSQL_ATTR_LOCAL_INFILE')) {
            $options[PDO::MYSQL_ATTR_LOCAL_INFILE] = false;
        }
        $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $host, $port, $dbname);
        return new PDO($dsn, $user, $pass, $options);
    }

    if ($driver === 'sqlite') {
        if (!extension_loaded('pdo_sqlite')) {
            throw new RuntimeException('当前 PHP 未启用 pdo_sqlite 扩展。');
        }
        $sqlitePath = trim((string) ($cfg['sqlite'] ?? (LH_STORAGE_DIR . '/liquidhome.sqlite')));
        lh_protect_storage_dir();
        if (!is_dir(dirname($sqlitePath))) {
            @mkdir(dirname($sqlitePath), 0750, true);
        }
        $pdo = new PDO('sqlite:' . $sqlitePath, null, null, $options);
        $pdo->exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
        @chmod($sqlitePath, 0600);
        return $pdo;
    }

    throw new InvalidArgumentException('该存储模式不使用 PDO 数据库。');
}

function lh_db_reset_pdo(): void
{
    $GLOBALS['__lh_pdo_conn'] = null;
}

function lh_db_pdo(): PDO
{
    if (!isset($GLOBALS['__lh_pdo_conn']) || !($GLOBALS['__lh_pdo_conn'] instanceof PDO)) {
        $GLOBALS['__lh_pdo_conn'] = lh_db_connect(lh_db_config());
    }
    return $GLOBALS['__lh_pdo_conn'];
}

function lh_db_tables(): array
{
    $cfg = lh_db_config();
    $prefix = lh_db_sanitize_prefix((string) ($cfg['prefix'] ?? 'lh_'));
    return [
        'store'   => $prefix . 'store',
        'history' => $prefix . 'history',
    ];
}

function lh_db_init_schema(PDO $pdo, string $driver, string $prefix): void
{
    $prefix = lh_db_sanitize_prefix($prefix);
    $storeTable = $prefix . 'store';
    $historyTable = $prefix . 'history';

    if ($driver === 'mysql') {
        $pdo->exec("CREATE TABLE IF NOT EXISTS `{$storeTable}` (
            `kind` VARCHAR(64) NOT NULL PRIMARY KEY,
            `payload` LONGTEXT NOT NULL,
            `updated_at` DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

        $pdo->exec("CREATE TABLE IF NOT EXISTS `{$historyTable}` (
            `id` VARCHAR(64) NOT NULL PRIMARY KEY,
            `kind` VARCHAR(64) NOT NULL,
            `created_at` VARCHAR(40) NOT NULL,
            `created_unix` DOUBLE NOT NULL,
            `label` VARCHAR(120) NOT NULL,
            `checksum` CHAR(64) NOT NULL,
            `payload` LONGTEXT NOT NULL,
            `bytes` INT NOT NULL DEFAULT 0,
            INDEX `idx_kind_unix` (`kind`, `created_unix`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");
        return;
    }

    if ($driver === 'sqlite') {
        $pdo->exec("CREATE TABLE IF NOT EXISTS \"{$storeTable}\" (
            kind TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )");

        $pdo->exec("CREATE TABLE IF NOT EXISTS \"{$historyTable}\" (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            created_at TEXT NOT NULL,
            created_unix REAL NOT NULL,
            label TEXT NOT NULL,
            checksum TEXT NOT NULL,
            payload TEXT NOT NULL,
            bytes INTEGER NOT NULL DEFAULT 0
        )");
        $pdo->exec("CREATE INDEX IF NOT EXISTS \"idx_{$historyTable}_kind_unix\" ON \"{$historyTable}\" (kind, created_unix)");
    }
}

function lh_db_test(array $cfg): array
{
    $driver = (string) ($cfg['driver'] ?? 'file');
    if ($driver === 'file') {
        lh_protect_storage_dir();
        if (!is_writable(LH_STORAGE_DIR)) {
            return ['ok' => false, 'message' => 'storage/ 目录不可写，请检查目录权限。'];
        }
        return ['ok' => true, 'message' => '本地隔离 JSON 存储目录可写，准备就绪。'];
    }
    try {
        // 校验前缀合法性
        lh_db_sanitize_prefix((string) ($cfg['prefix'] ?? 'lh_'));
        $pdo = lh_db_connect($cfg);
        $ver = (string) $pdo->getAttribute(PDO::ATTR_SERVER_VERSION);
        return ['ok' => true, 'message' => '数据库连接成功！（' . strtoupper($driver) . ' ' . $ver . '）'];
    } catch (InvalidArgumentException $e) {
        return ['ok' => false, 'message' => $e->getMessage()];
    } catch (Throwable $e) {
        error_log('[LiquidHome DB Test] ' . $e->getMessage());
        return ['ok' => false, 'message' => '无法连接到目标数据库，请核对主机、端口、库名及账号密码是否正确。'];
    }
}

function lh_db_read_payload(string $kind): ?string
{
    $tables = lh_db_tables();
    try {
        $pdo = lh_db_pdo();
        $stmt = $pdo->prepare("SELECT payload FROM {$tables['store']} WHERE kind = ?");
        $stmt->execute([$kind]);
        $row = $stmt->fetch();
    } catch (PDOException $e) {
        $state = (string) $e->getCode();
        if ($state === '42S02' || stripos($e->getMessage(), 'no such table') !== false || stripos($e->getMessage(), 'Base table or view not found') !== false) {
            return null;
        }
        throw $e;
    }
    return isset($row['payload']) ? (string) $row['payload'] : null;
}

function lh_db_read_kind(string $kind, array $default = []): array
{
    $raw = lh_db_read_payload($kind);
    if ($raw === null) {
        if ($kind === 'photos' && is_file(lh_install_lock_path())) throw new RuntimeException('无法读取照片墙记录。');
        return $default;
    }
    if ($kind === 'photos') return lh_decode_stored_albums($raw);
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : $default;
}

function lh_db_update_kind(string $kind, callable $mutator, bool $snapshot = false, string $snapshotLabel = '内容修改前'): array
{
    $cfg = lh_db_config();
    $driver = (string) $cfg['driver'];
    $tables = lh_db_tables();
    $pdo = lh_db_pdo();

    $inSqliteTx = false;
    if ($driver === 'sqlite') {
        $pdo->exec('BEGIN IMMEDIATE');
        $inSqliteTx = true;
    } else {
        $pdo->beginTransaction();
    }

    try {
        $sqlSelect = $driver === 'mysql'
            ? "SELECT payload FROM `{$tables['store']}` WHERE kind = ? FOR UPDATE"
            : "SELECT payload FROM {$tables['store']} WHERE kind = ?";
        $stmt = $pdo->prepare($sqlSelect);
        $stmt->execute([$kind]);
        $row = $stmt->fetch();
        $existed = is_array($row) && isset($row['payload']);
        if ($kind === 'photos' && !$existed && is_file(lh_install_lock_path())) {
            throw new RuntimeException('无法读取照片墙记录。');
        }
        $previous = !$existed ? [] : ($kind === 'photos'
            ? lh_decode_stored_albums((string) $row['payload'])
            : json_decode((string) $row['payload'], true));
        if (!is_array($previous)) {
            $previous = [];
        }

        $next = $mutator($previous);
        if (!is_array($next)) {
            throw new RuntimeException('数据更新器返回了无效格式。');
        }

        if ($next !== $previous || !$existed) {
            if ($snapshot && $existed && in_array($kind, lh_snapshot_kinds(), true)) {
                lh_db_insert_snapshot($pdo, $driver, $tables['history'], $kind, $previous, $snapshotLabel);
            }
            $encoded = lh_encode_json($next);
            $now = gmdate('Y-m-d H:i:s');
            if ($driver === 'mysql') {
                $up = $pdo->prepare("INSERT INTO `{$tables['store']}` (kind, payload, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE payload = VALUES(payload), updated_at = VALUES(updated_at)");
            } else {
                $up = $pdo->prepare("INSERT INTO {$tables['store']} (kind, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(kind) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at");
            }
            $up->execute([$kind, $encoded, $now]);
        }

        if ($driver === 'sqlite') {
            $pdo->exec('COMMIT');
            $inSqliteTx = false;
        } else {
            $pdo->commit();
        }
        return $next;
    } catch (Throwable $e) {
        if ($driver === 'sqlite') {
            if ($inSqliteTx) {
                try {
                    $pdo->exec('ROLLBACK');
                } catch (Throwable $ignored) {
                }
            }
        } elseif ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

function lh_db_restore_kinds_atomic(array $staged, string $snapshotLabel = '恢复内容备份前自动快照'): void
{
    if (!$staged) {
        return;
    }

    $encodedMap = [];
    foreach ($staged as $kind => $payload) {
        lh_storage_path((string) $kind);
        if (!is_array($payload)) {
            throw new RuntimeException('恢复数据格式无效：' . (string) $kind);
        }
        $encodedMap[$kind] = lh_encode_json($payload);
    }

    $cfg = lh_db_config();
    $driver = (string) $cfg['driver'];
    $tables = lh_db_tables();
    $pdo = lh_db_pdo();

    $inSqliteTx = false;
    if ($driver === 'sqlite') {
        $pdo->exec('BEGIN IMMEDIATE');
        $inSqliteTx = true;
    } else {
        $pdo->beginTransaction();
    }

    try {
        $sqlSelect = $driver === 'mysql'
            ? "SELECT payload FROM `{$tables['store']}` WHERE kind = ? FOR UPDATE"
            : "SELECT payload FROM {$tables['store']} WHERE kind = ?";
        $sqlUpsert = $driver === 'mysql'
            ? "INSERT INTO `{$tables['store']}` (kind, payload, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE payload = VALUES(payload), updated_at = VALUES(updated_at)"
            : "INSERT INTO {$tables['store']} (kind, payload, updated_at) VALUES (?, ?, ?) ON CONFLICT(kind) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at";
        $selectStmt = $pdo->prepare($sqlSelect);
        $upsertStmt = $pdo->prepare($sqlUpsert);
        $now = gmdate('Y-m-d H:i:s');

        foreach ($staged as $kind => $payload) {
            $selectStmt->execute([(string) $kind]);
            $row = $selectStmt->fetch();
            $existed = is_array($row) && isset($row['payload']);
            $previous = $existed ? (json_decode((string) $row['payload'], true) ?: []) : [];
            if (!is_array($previous)) {
                $previous = [];
            }

            if ($payload !== $previous || !$existed) {
                if ($existed && in_array((string) $kind, lh_snapshot_kinds(), true)) {
                    lh_db_insert_snapshot($pdo, $driver, $tables['history'], (string) $kind, $previous, $snapshotLabel);
                }
                $upsertStmt->execute([(string) $kind, $encodedMap[$kind], $now]);
            }
        }

        if ($driver === 'sqlite') {
            $pdo->exec('COMMIT');
            $inSqliteTx = false;
        } else {
            $pdo->commit();
        }
    } catch (Throwable $e) {
        if ($driver === 'sqlite') {
            if ($inSqliteTx) {
                try {
                    $pdo->exec('ROLLBACK');
                } catch (Throwable $ignored) {
                }
            }
        } elseif ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $e;
    }
}

function lh_db_insert_snapshot(PDO $pdo, string $driver, string $historyTable, string $kind, array $data, string $label): string
{
    $id = gmdate('YmdHis') . '_' . $kind . '_' . bin2hex(random_bytes(6));
    $createdAt = gmdate('c');
    $createdUnix = microtime(true);
    $encodedData = lh_encode_json($data);
    $checksum = hash('sha256', $encodedData);
    $bytes = strlen($encodedData);
    $cleanLabel = lh_limit_str($label, 100);

    $sql = $driver === 'mysql'
        ? "INSERT INTO `{$historyTable}` (id, kind, created_at, created_unix, label, checksum, payload, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        : "INSERT INTO \"{$historyTable}\" (id, kind, created_at, created_unix, label, checksum, payload, bytes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)";
    $stmt = $pdo->prepare($sql);
    $stmt->execute([$id, $kind, $createdAt, $createdUnix, $cleanLabel, $checksum, $encodedData, $bytes]);

    // 每个分类最多保留最近 40 条快照记录
    $pruneSql = $driver === 'mysql'
        ? "DELETE FROM `{$historyTable}` WHERE kind = ? AND id NOT IN (SELECT id FROM (SELECT id FROM `{$historyTable}` WHERE kind = ? ORDER BY created_unix DESC, id DESC LIMIT 40) AS keep_rows)"
        : "DELETE FROM \"{$historyTable}\" WHERE kind = ? AND id NOT IN (SELECT id FROM \"{$historyTable}\" WHERE kind = ? ORDER BY created_unix DESC, id DESC LIMIT 40)";
    $pruneStmt = $pdo->prepare($pruneSql);
    $pruneStmt->execute([$kind, $kind]);

    return $id;
}

function lh_db_list_versions(?string $kind = null, ?int $limit = 100): array
{
    $tables = lh_db_tables();
    $pdo = lh_db_pdo();
    $sql = "SELECT id, kind, created_at, created_unix, label, checksum, bytes FROM {$tables['history']}";
    $params = [];
    if ($kind !== null && $kind !== '') {
        $sql .= ' WHERE kind = ?';
        $params[] = $kind;
    }
    $sql .= ' ORDER BY created_unix DESC, id DESC';
    if ($limit !== null && $limit > 0) {
        $sql .= ' LIMIT ' . (int) $limit;
    }
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    return $stmt->fetchAll() ?: [];
}

function lh_db_get_version(string $id): array
{
    if (!lh_is_valid_version_id($id)) {
        throw new InvalidArgumentException('版本编号格式无效。');
    }
    $tables = lh_db_tables();
    $pdo = lh_db_pdo();
    $stmt = $pdo->prepare("SELECT * FROM {$tables['history']} WHERE id = ?");
    $stmt->execute([$id]);
    $row = $stmt->fetch();
    if (!$row) {
        throw new InvalidArgumentException('找不到指定的历史版本。');
    }
    $data = json_decode((string) $row['payload'], true);
    if (!is_array($data) || !hash_equals((string) $row['checksum'], hash('sha256', lh_encode_json($data)))) {
        throw new RuntimeException('版本完整性校验失败，无法恢复。');
    }
    return [
        'id'           => (string) $row['id'],
        'kind'         => (string) $row['kind'],
        'created_at'   => (string) $row['created_at'],
        'created_unix' => (float) $row['created_unix'],
        'label'        => (string) $row['label'],
        'checksum'     => (string) $row['checksum'],
        'data'         => $data,
    ];
}
