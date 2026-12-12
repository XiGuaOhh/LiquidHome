<?php
declare(strict_types=1);

/**
 * 在线更新与备份回滚引擎（PHP 运行时）
 * 安全机制：
 * - 默认禁用在线代码写入，仅当 ENABLE_WEB_UPDATER=true 时放行 apply_release / apply_zip / rollback
 * - 固定上游仓库 XiGuaOhh/LiquidHome，禁止前端传入任意下载地址
 * - Zip 解压校验：防 Zip Slip 路径穿越、符号链接拦截、体积炸弹与数量上限、.php TOKEN_PARSE 语法预检
 * - 自动排除并保护 .env / .htaccess / storage / uploads / storage.example
 */

const LH_UPSTREAM_REPO = 'XiGuaOhh/LiquidHome';
const LH_UPDATER_MAX_ZIP_BYTES = 30 * 1024 * 1024;
const LH_UPDATER_MAX_UNZIPPED_BYTES = 50 * 1024 * 1024;
const LH_UPDATER_MAX_FILE_BYTES = 10 * 1024 * 1024;
const LH_UPDATER_MAX_FILES = 1500;
const LH_UPDATER_MAX_BACKUPS = 5;

function lh_updater_enabled(): bool
{
    $raw = getenv('ENABLE_WEB_UPDATER');
    if ($raw === false || $raw === '') {
        $raw = $_ENV['ENABLE_WEB_UPDATER'] ?? $_SERVER['ENABLE_WEB_UPDATER'] ?? false;
    }
    if ($raw === false) {
        return false;
    }
    $val = strtolower(trim(trim((string) $raw), "\"'"));
    return in_array($val, ['1', 'true', 'yes', 'on'], true);
}

function lh_updater_is_flat_layout(): bool
{
    $appParent = realpath(dirname(LH_APP_DIR)) ?: dirname(LH_APP_DIR);
    $pubDir = realpath(LH_PUBLIC_DIR) ?: LH_PUBLIC_DIR;
    return strcasecmp(str_replace('\\', '/', $appParent), str_replace('\\', '/', $pubDir)) === 0;
}

function lh_updater_parse_semver(string $raw): array
{
    $clean = preg_replace('/^v/i', '', trim($raw)) ?? '';
    $clean = explode('-', $clean, 2)[0];
    $clean = explode('+', $clean, 2)[0];
    if (!preg_match('/^(\d+)\.(\d+)(?:\.(\d+))?$/', $clean, $m)) {
        return ['valid' => false, 'major' => 0, 'minor' => 0, 'patch' => 0];
    }
    return [
        'valid' => true,
        'major' => (int) $m[1],
        'minor' => (int) $m[2],
        'patch' => (int) ($m[3] ?? 0),
    ];
}

function lh_updater_compare_version(string $a, string $b): int
{
    $pa = lh_updater_parse_semver($a);
    $pb = lh_updater_parse_semver($b);
    if (!$pa['valid'] || !$pb['valid']) {
        return 0;
    }
    foreach (['major', 'minor', 'patch'] as $k) {
        if ($pa[$k] !== $pb[$k]) {
            return $pa[$k] > $pb[$k] ? 1 : -1;
        }
    }
    return 0;
}

function lh_updater_backups_dir(): string
{
    return rtrim(LH_STORAGE_DIR, '/\\') . '/update_backups';
}

function lh_updater_check_writable(): array
{
    $appOk = is_dir(LH_APP_DIR) && is_writable(LH_APP_DIR);
    $pubOk = is_dir(LH_PUBLIC_DIR) && is_writable(LH_PUBLIC_DIR);
    $bkDir = lh_updater_backups_dir();
    $storageOk = is_dir($bkDir) ? is_writable($bkDir) : is_writable(LH_STORAGE_DIR);
    return [
        'ok' => $appOk && $pubOk && $storageOk,
        'app_writable' => $appOk,
        'public_writable' => $pubOk,
        'storage_writable' => $storageOk,
    ];
}

function lh_updater_list_backups(): array
{
    $base = lh_updater_backups_dir();
    if (!is_dir($base)) {
        return [];
    }
    $items = @scandir($base);
    if (!is_array($items)) {
        return [];
    }
    $list = [];
    foreach ($items as $name) {
        if (!preg_match('/^backup_\d{8}_\d{6}_[a-f0-9]{8}$/', $name)) {
            continue;
        }
        $manifestPath = $base . '/' . $name . '/manifest.json';
        if (!is_file($manifestPath)) {
            continue;
        }
        $meta = json_decode((string) @file_get_contents($manifestPath), true);
        if (!is_array($meta)) {
            continue;
        }
        $list[] = [
            'id' => $name,
            'version' => (string) ($meta['version'] ?? 'unknown'),
            'created_at' => (string) ($meta['created_at'] ?? ''),
            'file_count' => (int) ($meta['file_count'] ?? 0),
            'note' => (string) ($meta['note'] ?? ''),
        ];
    }
    usort($list, static fn(array $a, array $b): int => strcmp($b['id'], $a['id']));
    return $list;
}

function lh_updater_allowed_github_url(string $url): bool
{
    $parts = @parse_url($url);
    if (!is_array($parts)) {
        return false;
    }
    $scheme = strtolower((string) ($parts['scheme'] ?? ''));
    $host = strtolower((string) ($parts['host'] ?? ''));
    if ($scheme !== 'https' || $host === '') {
        return false;
    }
    $allowedHosts = [
        'api.github.com',
        'github.com',
        'objects.githubusercontent.com',
        'release-assets.githubusercontent.com',
        'codeload.github.com',
    ];
    return in_array($host, $allowedHosts, true);
}

function lh_updater_http_get(string $url, int $maxBytes = 2097152, int $timeout = 15, int $depth = 0): array
{
    if ($depth > 5 || !lh_updater_allowed_github_url($url)) {
        throw new RuntimeException('拒绝访问非受信任的上游地址或重定向次数过多。');
    }

    $headers = [
        'Accept: application/vnd.github+json',
        'User-Agent: LiquidHome-Updater/' . LH_APP_VERSION,
        'X-GitHub-Api-Version: 2022-11-28',
    ];

    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        if ($ch === false) {
            throw new RuntimeException('无法初始化 cURL 请求。');
        }
        $body = '';
        $overflow = false;
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => false,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_MAXREDIRS => 0,
            CURLOPT_CONNECTTIMEOUT => 8,
            CURLOPT_TIMEOUT => $timeout,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_HEADER => false,
            CURLOPT_WRITEFUNCTION => static function ($curl, string $chunk) use (&$body, &$overflow, $maxBytes): int {
                if (strlen($body) + strlen($chunk) > $maxBytes) {
                    $overflow = true;
                    return 0;
                }
                $body .= $chunk;
                return strlen($chunk);
            },
        ]);
        $redirectLocation = '';
        curl_setopt($ch, CURLOPT_HEADERFUNCTION, static function ($curl, string $headerLine) use (&$redirectLocation): int {
            if (stripos($headerLine, 'location:') === 0) {
                $redirectLocation = trim(substr($headerLine, 9));
            }
            return strlen($headerLine);
        });
        $ok = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $err = curl_error($ch);
        curl_close($ch);

        if ($overflow) {
            throw new RuntimeException('上游响应体积超出允许上限。');
        }
        if (in_array($status, [301, 302, 303, 307, 308], true) && $redirectLocation !== '') {
            return lh_updater_http_get($redirectLocation, $maxBytes, $timeout, $depth + 1);
        }
        if (!$ok && $status === 0) {
            throw new RuntimeException('请求上游 GitHub 失败：' . ($err ?: '网络错误'));
        }
        return ['status' => $status, 'body' => $body];
    }

    $ctx = stream_context_create([
        'http' => [
            'method' => 'GET',
            'timeout' => $timeout,
            'ignore_errors' => true,
            'follow_location' => 0,
            'header' => implode("\r\n", $headers) . "\r\n",
        ],
        'ssl' => [
            'verify_peer' => true,
            'verify_peer_name' => true,
        ],
    ]);
    $fp = @fopen($url, 'rb', false, $ctx);
    if ($fp === false) {
        throw new RuntimeException('无法连接上游 GitHub 服务器。');
    }
    $meta = stream_get_meta_data($fp);
    $wrapperData = is_array($meta['wrapper_data'] ?? null) ? $meta['wrapper_data'] : [];
    $status = 0;
    $redirectLocation = '';
    foreach ($wrapperData as $line) {
        if (preg_match('#^HTTP/\S+\s+(\d{3})#i', $line, $m)) {
            $status = (int) $m[1];
        } elseif (stripos($line, 'location:') === 0) {
            $redirectLocation = trim(substr($line, 9));
        }
    }
    $body = '';
    while (!feof($fp)) {
        $chunk = fread($fp, 65536);
        if ($chunk === false) {
            break;
        }
        $body .= $chunk;
        if (strlen($body) > $maxBytes) {
            fclose($fp);
            throw new RuntimeException('上游响应体积超出允许上限。');
        }
    }
    fclose($fp);

    if (in_array($status, [301, 302, 303, 307, 308], true) && $redirectLocation !== '') {
        return lh_updater_http_get($redirectLocation, $maxBytes, $timeout, $depth + 1);
    }
    return ['status' => $status, 'body' => $body];
}

function lh_updater_classify_level(string $text): string
{
    if (preg_match('/(?:安全修复|漏洞|安全加固|路径穿越|security|vulnerability|cve-\d+|xss|ssrf|csrf)/iu', $text)) {
        return 'security';
    }
    if (preg_match('/(?:重要修复|重要更新|数据安全|死锁|回滚|崩溃|critical|hotfix|breaking)/iu', $text)) {
        return 'important';
    }
    return 'normal';
}

function lh_updater_build_advisory(string $level, bool $hasUpdate, int $skippedCount): string
{
    if (!$hasUpdate) {
        return '';
    }
    $countText = $skippedCount > 1 ? "（跨越 {$skippedCount} 个版本）" : '';
    if ($level === 'security') {
        return "⚠️ 强烈建议立即更新{$countText}：包含安全漏洞或安全加固修复。更新前建议先生成一次内容 JSON 备份（媒体文件请另保留 uploads/）。";
    }
    if ($level === 'important') {
        return "🟠 建议尽快更新{$countText}：包含重要 Bug 或数据安全修复。更新前建议先生成内容 JSON 备份。";
    }
    return "💡 发现新版本{$countText}：包含功能或体验改进，更新前建议先备份内容数据。";
}

function lh_updater_check_remote(?callable $get = null): array
{
    $get ??= 'lh_updater_http_get';
    $relUrl = 'https://api.github.com/repos/' . LH_UPSTREAM_REPO . '/releases?per_page=15';
    $res = $get($relUrl . '&page=1', 2 * 1024 * 1024, 12);

    if ($res['status'] === 200) {
        $rawList = json_decode($res['body'], true);
        if (!str_starts_with(ltrim($res['body']), '[') || !is_array($rawList) || !array_is_list($rawList)) {
            throw new RuntimeException('上游发布记录格式无效，请稍后再试。');
        }
        if ($rawList) {
            $stable = [];
            $partial = true;
            for ($page = 1; $page <= 10; $page++) {
                $reachedCurrent = false;
                foreach ($rawList as $r) {
                    if (!is_array($r) || !empty($r['draft']) || !empty($r['prerelease']) || empty($r['tag_name'])) {
                        continue;
                    }
                    $tag = (string) $r['tag_name'];
                    $ver = ltrim($tag, 'vV');
                    if (!lh_updater_parse_semver($ver)['valid']) {
                        continue;
                    }
                    $reachedCurrent = $reachedCurrent || lh_updater_compare_version($ver, LH_APP_VERSION) === 0;
                    $body = (string) ($r['body'] ?? '');
                    $level = lh_updater_classify_level(($r['name'] ?? '') . "\n" . $body);
                    $r['body'] = lh_limit_str($body, 2500);
                    $stable[$ver] = ['raw' => $r, 'tag' => $tag, 'version' => $ver, 'level' => $level];
                }
                if ($reachedCurrent || count($rawList) < 15) {
                    $partial = false;
                    break;
                }
                if ($page === 10) break;
                try {
                    $next = $get($relUrl . '&page=' . ($page + 1), 2 * 1024 * 1024, 12);
                    $rawList = $next['status'] === 200 ? json_decode($next['body'], true) : null;
                    if (!is_array($rawList) || !array_is_list($rawList) || !str_starts_with(ltrim($next['body']), '[')) break;
                } catch (Throwable $e) {
                    break;
                }
            }
            if ($partial && !$stable) throw new RuntimeException('无法完整读取上游发布记录，请稍后再试。');
            usort($stable, static fn(array $a, array $b): int => lh_updater_compare_version($b['version'], $a['version']));

            if ($stable) {
                $top = $stable[0];
                $rel = $top['raw'];
                $tag = $top['tag'];
                $latestVersion = $top['version'];
                $assets = is_array($rel['assets'] ?? null) ? $rel['assets'] : [];
                $zipAsset = null;
                $shaAsset = null;
                foreach ($assets as $a) {
                    $name = (string) ($a['name'] ?? '');
                    if ($zipAsset === null && str_ends_with(strtolower($name), '.zip') && !str_starts_with($name, '.')) {
                        $zipAsset = $a;
                    } elseif ($name === 'SHA256SUMS.txt') {
                        $shaAsset = $a;
                    }
                }

                $pending = [];
                foreach ($stable as $item) {
                    if (lh_updater_compare_version($item['version'], LH_APP_VERSION) > 0) {
                        $notes = lh_limit_str((string) ($item['raw']['body'] ?? ''), 1200);
                        $pending[] = [
                            'tag_name' => $item['tag'],
                            'version' => $item['version'],
                            'name' => (string) ($item['raw']['name'] ?? $item['tag']),
                            'published_at' => (string) ($item['raw']['published_at'] ?? ''),
                            'html_url' => (string) ($item['raw']['html_url'] ?? 'https://github.com/' . LH_UPSTREAM_REPO . '/releases/tag/' . rawurlencode($item['tag'])),
                            'level' => $item['level'],
                            'notes' => $notes,
                        ];
                    }
                }

                $hasUpdate = lh_updater_compare_version($latestVersion, LH_APP_VERSION) > 0;
                $latestNotes = lh_limit_str((string) ($rel['body'] ?? ''), 2500);
                $updateLevel = $top['level'];
                if ($pending) {
                    $updateLevel = 'normal';
                    foreach ($pending as $p) {
                        if ($p['level'] === 'security') {
                            $updateLevel = 'security';
                            break;
                        }
                        if ($p['level'] === 'important') {
                            $updateLevel = 'important';
                        }
                    }
                }

                return [
                    'source' => 'release',
                    'upstream_repo' => LH_UPSTREAM_REPO,
                    'current_version' => LH_APP_VERSION,
                    'latest_version' => $latestVersion,
                    'tag_name' => $tag,
                    'release_name' => (string) ($rel['name'] ?? $tag),
                    'release_notes' => $latestNotes,
                    'published_at' => (string) ($rel['published_at'] ?? ''),
                    'html_url' => (string) ($rel['html_url'] ?? 'https://github.com/' . LH_UPSTREAM_REPO . '/releases'),
                    'zip_asset_name' => $zipAsset ? (string) ($zipAsset['name'] ?? '') : '',
                    'zip_download_url' => $zipAsset ? (string) ($zipAsset['browser_download_url'] ?? '') : '',
                    'zip_asset_size' => $zipAsset ? (int) ($zipAsset['size'] ?? 0) : 0,
                    'checksum_url' => $shaAsset ? (string) ($shaAsset['browser_download_url'] ?? '') : '',
                    'has_checksum' => $shaAsset !== null,
                    'has_update' => $hasUpdate,
                    'update_level' => $updateLevel,
                    'partial' => $partial,
                    'advisory' => ($partial ? '仅获取部分发布记录，可能遗漏重要更新，请核对上游发布页。' : '')
                        . lh_updater_build_advisory($updateLevel, $hasUpdate, $partial ? 0 : count($pending)),
                    'backup_recommended' => $hasUpdate,
                    'skipped_count' => count($pending),
                    'compare_url' => $hasUpdate ? 'https://github.com/' . LH_UPSTREAM_REPO . '/compare/v' . rawurlencode(LH_APP_VERSION) . '...' . rawurlencode($tag) : '',
                    'pending_releases' => $pending,
                ];
            }
        }
    }

    if ($res['status'] === 404 || $res['status'] === 200) {
        $commitRes = $get('https://api.github.com/repos/' . LH_UPSTREAM_REPO . '/commits/main', 1024 * 1024, 12);
        if ($commitRes['status'] === 200) {
            $c = json_decode($commitRes['body'], true);
            $sha = (string) ($c['sha'] ?? '');
            return [
                'source' => 'main-branch',
                'upstream_repo' => LH_UPSTREAM_REPO,
                'current_version' => LH_APP_VERSION,
                'latest_version' => null,
                'tag_name' => '',
                'release_name' => 'main 分支最新开发提交（暂无正式 Release）',
                'release_notes' => lh_limit_str((string) ($c['commit']['message'] ?? ''), 800),
                'published_at' => (string) ($c['commit']['committer']['date'] ?? ''),
                'html_url' => (string) ($c['html_url'] ?? 'https://github.com/' . LH_UPSTREAM_REPO),
                'commit_sha' => $sha,
                'commit_short' => substr($sha, 0, 7),
                'has_checksum' => false,
                'has_update' => false,
                'update_level' => 'normal',
                'advisory' => '',
                'backup_recommended' => false,
                'skipped_count' => 0,
                'compare_url' => '',
                'pending_releases' => [],
            ];
        }
    }

    if (in_array($res['status'], [403, 429], true)) {
        throw new RuntimeException('GitHub API 请求频率受限，请稍后再试或采用手动上传发布包更新。');
    }
    throw new RuntimeException('检查上游版本失败（HTTP ' . $res['status'] . '）。');
}

function lh_updater_is_protected_relpath(string $relPath): bool
{
    $norm = ltrim(str_replace('\\', '/', $relPath), '/');
    if ($norm === '') {
        return true;
    }
    $first = explode('/', $norm, 2)[0];
    if (in_array($first, ['.env', '.htaccess', 'storage', 'storage.example', 'uploads', 'update_backups'], true)) {
        return true;
    }
    if (str_starts_with($first, '.lh_private')) {
        return true;
    }
    return false;
}

function lh_updater_validate_zip_entry(string $rawName, int $size, int $externalAttr, int &$totalSize, int &$fileCount): string
{
    if (strpos($rawName, "\0") !== false) {
        throw new RuntimeException('更新包包含非法空字节文件名。');
    }
    $name = str_replace('\\', '/', $rawName);
    if (str_starts_with($name, '/')) {
        throw new RuntimeException('更新包包含绝对路径条目：' . $name);
    }
    if (preg_match('/^[A-Za-z]:/', $name)) {
        throw new RuntimeException('更新包包含非法的盘符路径：' . $name);
    }
    if (str_starts_with($name, './')) {
        $name = substr($name, 2);
    }
    $mode = ($externalAttr >> 16) & 0170000;
    if ($mode === 0120000) {
        throw new RuntimeException('更新包不允许包含符号链接（symlink）：' . $name);
    }
    $parts = explode('/', $name);
    foreach ($parts as $seg) {
        if ($seg === '..') {
            throw new RuntimeException('更新包包含路径穿越（..）条目：' . $name);
        }
    }
    if ($size < 0 || $size > LH_UPDATER_MAX_FILE_BYTES) {
        throw new RuntimeException('更新包中单文件体积过大：' . $name);
    }
    $totalSize += $size;
    if ($totalSize > LH_UPDATER_MAX_UNZIPPED_BYTES) {
        throw new RuntimeException('更新包解压后总体积超过 50 MiB 安全限制。');
    }
    $fileCount++;
    if ($fileCount > LH_UPDATER_MAX_FILES) {
        throw new RuntimeException('更新包包含文件数量超过安全上限。');
    }
    return $name;
}

function lh_updater_map_zip_entry(string $normalized, string $rootPrefix): ?array
{
    $rel = $normalized;
    if ($rootPrefix !== '' && str_starts_with($rel, $rootPrefix)) {
        $rel = substr($rel, strlen($rootPrefix));
    }
    $rel = ltrim($rel, '/');
    if ($rel === '' || str_ends_with($rel, '/')) {
        return null;
    }
    if (str_starts_with($rel, 'app/')) {
        $sub = substr($rel, 4);
        if ($sub === '' || lh_updater_is_protected_relpath($sub)) {
            return null;
        }
        return [
            'area' => 'app',
            'rel' => $sub,
            'dest' => rtrim(LH_APP_DIR, '/\\') . '/' . $sub,
        ];
    }
    if (str_starts_with($rel, 'public/')) {
        $sub = substr($rel, 7);
        if ($sub === '' || lh_updater_is_protected_relpath($sub)) {
            return null;
        }
        return [
            'area' => 'public',
            'rel' => $sub,
            'dest' => rtrim(LH_PUBLIC_DIR, '/\\') . '/' . $sub,
        ];
    }
    return null;
}

function lh_updater_detect_zip_root_prefix(ZipArchive $zip): string
{
    $names = [];
    for ($i = 0; $i < $zip->numFiles; $i++) {
        $stat = $zip->statIndex($i);
        if (!is_array($stat)) {
            continue;
        }
        $n = str_replace('\\', '/', (string) ($stat['name'] ?? ''));
        $n = ltrim($n, './');
        if ($n !== '') {
            $names[] = $n;
        }
    }
    if (!$names) {
        return '';
    }
    foreach ($names as $n) {
        if (str_starts_with($n, 'app/') || str_starts_with($n, 'public/')) {
            return '';
        }
    }
    $firstSlash = strpos($names[0], '/');
    if ($firstSlash === false) {
        return '';
    }
    $candidate = substr($names[0], 0, $firstSlash + 1);
    foreach ($names as $n) {
        if (!str_starts_with($n, $candidate)) {
            return '';
        }
    }
    return $candidate;
}

function lh_updater_check_php_syntax(string $code, string $label): void
{
    if (!defined('TOKEN_PARSE')) {
        return;
    }
    try {
        token_get_all($code, TOKEN_PARSE);
    } catch (ParseError $e) {
        throw new RuntimeException('更新包中 PHP 文件语法校验失败 (' . $label . ')：' . $e->getMessage());
    }
}

function lh_updater_collect_files(string $baseDir, string $area): array
{
    $out = [];
    if (!is_dir($baseDir)) {
        return $out;
    }
    $it = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($baseDir, FilesystemIterator::SKIP_DOTS)
    );
    $baseClean = rtrim(str_replace('\\', '/', $baseDir), '/');
    foreach ($it as $fileInfo) {
        /** @var SplFileInfo $fileInfo */
        if ($fileInfo->isLink() || !$fileInfo->isFile()) {
            continue;
        }
        $full = str_replace('\\', '/', $fileInfo->getPathname());
        if (!str_starts_with($full, $baseClean . '/')) {
            continue;
        }
        $rel = substr($full, strlen($baseClean) + 1);
        if ($area === 'public' && lh_updater_is_protected_relpath($rel)) {
            continue;
        }
        if ($area === 'app' && lh_updater_is_protected_relpath($rel)) {
            continue;
        }
        // 扁平部署下 public 与根目录重叠，跳过 app/ 避免重复备份
        if ($area === 'public' && lh_updater_is_flat_layout() && (str_starts_with($rel, 'app/') || $rel === 'app')) {
            continue;
        }
        $out[] = ['area' => $area, 'rel' => $rel, 'src' => $full];
    }
    return $out;
}

function lh_updater_delete_dir(string $dir): void
{
    if (!is_dir($dir)) {
        return;
    }
    $it = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST
    );
    foreach ($it as $item) {
        /** @var SplFileInfo $item */
        if ($item->isDir() && !$item->isLink()) {
            @rmdir($item->getPathname());
        } else {
            @unlink($item->getPathname());
        }
    }
    @rmdir($dir);
}

function lh_updater_prune_old_backups(): void
{
    $list = lh_updater_list_backups();
    if (count($list) <= LH_UPDATER_MAX_BACKUPS) {
        return;
    }
    $toDelete = array_slice($list, LH_UPDATER_MAX_BACKUPS);
    $base = lh_updater_backups_dir();
    foreach ($toDelete as $item) {
        lh_updater_delete_dir($base . '/' . $item['id']);
    }
}

function lh_updater_atomic_copy_bytes(string $destPath, string $bytes): void
{
    lh_ensure_dir(dirname($destPath), 0755);
    $tmp = $destPath . '.lh_upd_' . bin2hex(random_bytes(4));
    if (@file_put_contents($tmp, $bytes, LOCK_EX) !== strlen($bytes)) {
        @unlink($tmp);
        throw new RuntimeException('写入目标文件失败：' . $destPath);
    }
    if (!@rename($tmp, $destPath)) {
        @unlink($tmp);
        throw new RuntimeException('替换目标文件失败：' . $destPath);
    }
}

function lh_updater_backup_current_code(string $note = '更新前自动备份'): string
{
    $base = lh_updater_backups_dir();
    lh_ensure_dir($base, 0750);
    $id = 'backup_' . gmdate('Ymd_His') . '_' . bin2hex(random_bytes(4));
    $bkDir = $base . '/' . $id;
    lh_ensure_dir($bkDir, 0750);

    $files = array_merge(
        lh_updater_collect_files(LH_APP_DIR, 'app'),
        lh_updater_collect_files(LH_PUBLIC_DIR, 'public')
    );

    $manifestFiles = [];
    foreach ($files as $f) {
        $sub = $f['area'] . '/' . $f['rel'];
        $target = $bkDir . '/files/' . $sub;
        lh_ensure_dir(dirname($target), 0750);
        if (!@copy($f['src'], $target)) {
            lh_updater_delete_dir($bkDir);
            throw new RuntimeException('备份现有代码失败：' . $sub);
        }
        $manifestFiles[] = ['area' => $f['area'], 'rel' => $f['rel']];
    }

    $manifest = [
        'id' => $id,
        'version' => LH_APP_VERSION,
        'created_at' => gmdate('c'),
        'note' => lh_limit_str($note, 120),
        'file_count' => count($manifestFiles),
        'files' => $manifestFiles,
    ];
    lh_atomic_write($bkDir . '/manifest.json', $manifest, 0640);
    lh_updater_prune_old_backups();
    return $id;
}

function lh_updater_prune_empty_parents(string $filePath, string $stopDir): void
{
    $stopNorm = rtrim(str_replace('\\', '/', realpath($stopDir) ?: $stopDir), '/');
    $cur = dirname($filePath);
    for ($i = 0; $i < 16; $i++) {
        $curNorm = rtrim(str_replace('\\', '/', realpath($cur) ?: $cur), '/');
        if ($curNorm === '' || $curNorm === $stopNorm || !str_starts_with($curNorm, $stopNorm . '/')) {
            break;
        }
        $entries = @scandir($cur);
        if (!is_array($entries) || count($entries) > 2) {
            break;
        }
        if (!@rmdir($cur)) {
            break;
        }
        $cur = dirname($cur);
    }
}

function lh_updater_rollback(string $backupId): array
{
    if (!preg_match('/^backup_\d{8}_\d{6}_[a-f0-9]{8}$/', $backupId)) {
        throw new InvalidArgumentException('无效的回滚备份 ID。');
    }
    $bkDir = lh_updater_backups_dir() . '/' . $backupId;
    $manifestPath = $bkDir . '/manifest.json';
    if (!is_file($manifestPath)) {
        throw new RuntimeException('指定的回滚备份不存在。');
    }
    $manifest = json_decode((string) file_get_contents($manifestPath), true);
    if (!is_array($manifest) || !is_array($manifest['files'] ?? null)) {
        throw new RuntimeException('备份清单损坏，无法回滚。');
    }

    // 阶段一：严格校验并预读目标备份的全部源文件（任一缺失或损坏均立即中止，绝不动任何线上文件）
    $targetFileSet = [];
    $toRestore = [];
    foreach ($manifest['files'] as $entry) {
        if (!is_array($entry)) {
            throw new RuntimeException('备份清单条目格式损坏，已中止回滚且未修改任何线上文件。');
        }
        $area = (string) ($entry['area'] ?? '');
        $rel = (string) ($entry['rel'] ?? '');
        if (!in_array($area, ['app', 'public'], true) || $rel === '' || str_contains($rel, '..') || lh_updater_is_protected_relpath($rel)) {
            throw new RuntimeException('备份清单包含非法或受保护路径，已中止回滚：' . $area . '/' . $rel);
        }
        $src = $bkDir . '/files/' . $area . '/' . $rel;
        if (!is_file($src) || is_link($src) || !is_readable($src)) {
            throw new RuntimeException('回滚备份不完整（缺失或不可读文件：' . $area . '/' . $rel . '），已中止回滚且未修改任何线上文件。');
        }
        $bytes = @file_get_contents($src);
        if ($bytes === false) {
            throw new RuntimeException('读取回滚备份文件失败：' . $area . '/' . $rel . '，已中止回滚。');
        }
        $targetFileSet[$area . '/' . $rel] = true;
        $toRestore[] = [
            'name' => $area . '/' . $rel,
            'dest' => rtrim($area === 'app' ? LH_APP_DIR : LH_PUBLIC_DIR, '/\\') . '/' . $rel,
            'bytes' => $bytes,
        ];
    }
    if (!$toRestore) {
        throw new RuntimeException('回滚备份中没有任何有效程序文件，已中止回滚。');
    }

    // 回滚前的原件也要落盘，防止撤销写入再次失败后只有目标版本可用。
    $undoName = 'undo_' . bin2hex(random_bytes(8));
    $undoDir = lh_updater_backups_dir() . '/' . $undoName;
    $writtenUndo = [];
    $restored = 0;
    try {
        foreach ($toRestore as $item) {
            $dest = $item['dest'];
            $existed = is_file($dest);
            $prevBytes = $existed ? @file_get_contents($dest) : null;
            if ($existed && $prevBytes === false) {
                throw new RuntimeException('无法读取待替换文件的原状态：' . $dest);
            }
            if ($existed) {
                lh_atomic_write_raw($undoDir . '/' . $item['name'], $prevBytes);
            }
            lh_updater_atomic_copy_bytes($dest, $item['bytes']);
            $writtenUndo[] = [
                'name' => $item['name'],
                'dest' => $dest,
                'existed' => $existed,
                'bytes' => is_string($prevBytes) ? $prevBytes : '',
            ];
            $restored++;
        }
    } catch (Throwable $e) {
        $failed = [];
        foreach (array_reverse($writtenUndo) as $undo) {
            try {
                if ($undo['existed']) {
                    lh_updater_atomic_copy_bytes($undo['dest'], $undo['bytes']);
                } elseif (file_exists($undo['dest']) && !@unlink($undo['dest'])) {
                    throw new RuntimeException('无法移除新建文件。');
                }
            } catch (Throwable $undoError) {
                $failed[] = $undo['name'] . ($undo['existed'] ? '（回写失败）' : '（删除失败）');
                error_log('[LiquidHome rollback] ' . $undo['name'] . ': ' . $undoError->getMessage());
            }
        }
        if ($failed) {
            throw new RuntimeException('回滚中断，以下文件未能撤销：' . implode('、', $failed)
                . '。请修复磁盘空间或权限，再从 update_backups/' . $undoName
                . '/ 手动回写原文件并移除新增文件，或重试回滚至 ' . $backupId . '。', 0, $e);
        }
        lh_updater_delete_dir($undoDir);
        throw new RuntimeException('回滚写入失败，已撤销本次回滚的改动：' . $e->getMessage(), 0, $e);
    }
    lh_updater_delete_dir($undoDir);

    // 清理目标备份及其之后升级过程中新增的、且不在目标备份清单内的文件
    $removed = 0;
    $notRemoved = [];
    $baseBackups = lh_updater_backups_dir();
    foreach (lh_updater_list_backups() as $meta) {
        if (strcmp((string) $meta['id'], $backupId) < 0) {
            continue;
        }
        $mRaw = @file_get_contents($baseBackups . '/' . $meta['id'] . '/manifest.json');
        $m = $mRaw !== false ? json_decode($mRaw, true) : null;
        if (!is_array($m) || !is_array($m['added_files'] ?? null)) {
            continue;
        }
        foreach ($m['added_files'] as $added) {
            $area = (string) ($added['area'] ?? '');
            $rel = (string) ($added['rel'] ?? '');
            if (!in_array($area, ['app', 'public'], true) || $rel === '' || str_contains($rel, '..') || lh_updater_is_protected_relpath($rel)) {
                continue;
            }
            if (isset($targetFileSet[$area . '/' . $rel])) {
                continue;
            }
            $destBase = $area === 'app' ? LH_APP_DIR : LH_PUBLIC_DIR;
            $dest = rtrim($destBase, '/\\') . '/' . $rel;
            if (is_file($dest) && !is_link($dest)) {
                if (@unlink($dest)) {
                    $removed++;
                    lh_updater_prune_empty_parents($dest, $destBase);
                } else {
                    $notRemoved[] = $area . '/' . $rel;
                }
            }
        }
    }

    if (function_exists('opcache_reset')) {
        @opcache_reset();
    }

    if ($notRemoved) {
        throw new RuntimeException('回滚未完成，请核对备份 ' . $backupId . ' 并手动移除残留文件：' . implode('、', $notRemoved));
    }

    return [
        'backup_id' => $backupId,
        'restored_version' => (string) ($manifest['version'] ?? ''),
        'restored_files' => $restored,
        'removed_files' => $removed,
    ];
}

function lh_updater_apply_zip(string $zipPath, string $backupNote = '在线更新前备份'): array
{
    if (!class_exists('ZipArchive')) {
        throw new RuntimeException('当前 PHP 环境未启用 zip 扩展（ZipArchive），无法在线解压更新。');
    }
    if (!is_file($zipPath)) {
        throw new RuntimeException('待应用的更新包文件不存在。');
    }

    $zip = new ZipArchive();
    if ($zip->open($zipPath) !== true) {
        throw new RuntimeException('无法打开 ZIP 更新包（文件可能损坏或格式无效）。');
    }

    $rootPrefix = lh_updater_detect_zip_root_prefix($zip);
    $totalSize = 0;
    $fileCount = 0;
    $staged = [];

    try {
        for ($i = 0; $i < $zip->numFiles; $i++) {
            $stat = $zip->statIndex($i);
            if (!is_array($stat)) {
                continue;
            }
            $rawName = (string) ($stat['name'] ?? '');
            if ($rawName === '' || str_ends_with($rawName, '/')) {
                continue;
            }
            $size = (int) ($stat['size'] ?? 0);
            $extAttr = (int) ($stat['external_attributes'] ?? 0);
            $normalized = lh_updater_validate_zip_entry($rawName, $size, $extAttr, $totalSize, $fileCount);
            $mapped = lh_updater_map_zip_entry($normalized, $rootPrefix);
            if ($mapped === null) {
                continue;
            }
            $bytes = $zip->getFromIndex($i);
            if ($bytes === false || strlen($bytes) > LH_UPDATER_MAX_FILE_BYTES) {
                throw new RuntimeException('读取更新包条目失败或文件过大：' . $normalized);
            }
            if (str_ends_with(strtolower($mapped['rel']), '.php')) {
                lh_updater_check_php_syntax($bytes, $mapped['area'] . '/' . $mapped['rel']);
            }
            $mapped['bytes'] = $bytes;
            $staged[] = $mapped;
        }
    } finally {
        $zip->close();
    }

    if (!$staged) {
        throw new RuntimeException('更新包中未找到可部署的 app/ 或 public/ 程序文件，请确认上传的是正确的 LiquidHome 发布包。');
    }

    $backupId = lh_updater_backup_current_code($backupNote);
    $addedFiles = [];
    foreach ($staged as $item) {
        if (!file_exists($item['dest'])) {
            $addedFiles[] = ['area' => $item['area'], 'rel' => $item['rel']];
        }
    }
    if ($addedFiles) {
        $manifestPath = lh_updater_backups_dir() . '/' . $backupId . '/manifest.json';
        $manifest = json_decode((string) @file_get_contents($manifestPath), true);
        if (is_array($manifest)) {
            $manifest['added_files'] = $addedFiles;
            lh_atomic_write($manifestPath, $manifest, 0640);
        }
    }

    $written = 0;
    try {
        foreach ($staged as $item) {
            lh_updater_atomic_copy_bytes($item['dest'], $item['bytes']);
            $written++;
        }
    } catch (Throwable $e) {
        try {
            lh_updater_rollback($backupId);
        } catch (Throwable $rollbackErr) {
            throw new RuntimeException($e->getMessage() . '；且自动回滚失败：' . $rollbackErr->getMessage());
        }
        throw new RuntimeException('写入新版本文件失败，已自动回滚至更新前版本：' . $e->getMessage());
    }

    if (function_exists('opcache_reset')) {
        @opcache_reset();
    }

    return [
        'backup_id' => $backupId,
        'updated_files' => $written,
        'previous_version' => LH_APP_VERSION,
    ];
}

function lh_updater_verify_checksum(string $zipPath, string $zipName, string $checksumUrl): void
{
    if ($checksumUrl === '') {
        throw new RuntimeException('该 Release 未附带 SHA256SUMS.txt 校验文件，拒绝自动下载安装（可使用手动上传发布包更新）。');
    }
    $sumRes = lh_updater_http_get($checksumUrl, 256 * 1024, 15);
    if ($sumRes['status'] !== 200) {
        throw new RuntimeException('下载 SHA256SUMS.txt 校验清单失败。');
    }
    $expectedHash = '';
    foreach (preg_split('/\r?\n/', trim($sumRes['body'])) as $line) {
        if (preg_match('/^([a-f0-9]{64})\s+\*?(.+)$/i', trim($line), $m)) {
            if (basename(trim($m[2])) === $zipName) {
                $expectedHash = strtolower($m[1]);
                break;
            }
        }
    }
    if ($expectedHash === '') {
        throw new RuntimeException('SHA256SUMS.txt 中未找到 ' . $zipName . ' 的校验摘要。');
    }
    $actual = strtolower((string) hash_file('sha256', $zipPath));
    if (!hash_equals($expectedHash, $actual)) {
        throw new RuntimeException('发布包 SHA-256 校验不匹配，更新已中止！');
    }
}

function lh_updater_apply_release(): array
{
    $remote = lh_updater_check_remote();
    if (($remote['source'] ?? '') !== 'release' || empty($remote['zip_download_url']) || empty($remote['zip_asset_name'])) {
        throw new RuntimeException('上游仓库当前暂无带预构建 ZIP 资产的正式 Release，请稍后再试或手动上传发布包更新。');
    }
    if (empty($remote['has_checksum']) || empty($remote['checksum_url'])) {
        throw new RuntimeException('当前 Release 缺少 SHA256SUMS.txt 完整性校验文件，无法执行一键拉取。');
    }

    $dlRes = lh_updater_http_get((string) $remote['zip_download_url'], LH_UPDATER_MAX_ZIP_BYTES, 45);
    if ($dlRes['status'] !== 200 || $dlRes['body'] === '') {
        throw new RuntimeException('下载 Release 发布包失败（HTTP ' . $dlRes['status'] . '）。');
    }

    $tmpZip = sys_get_temp_dir() . '/lh_rel_' . bin2hex(random_bytes(8)) . '.zip';
    if (@file_put_contents($tmpZip, $dlRes['body']) === false) {
        throw new RuntimeException('无法创建临时更新包文件。');
    }
    try {
        lh_updater_verify_checksum($tmpZip, (string) $remote['zip_asset_name'], (string) $remote['checksum_url']);
        $res = lh_updater_apply_zip($tmpZip, '从 Release ' . ($remote['tag_name'] ?? '') . ' 更新前备份');
        $res['target_version'] = (string) ($remote['latest_version'] ?? '');
        $res['tag_name'] = (string) ($remote['tag_name'] ?? '');
        return $res;
    } finally {
        @unlink($tmpZip);
    }
}
