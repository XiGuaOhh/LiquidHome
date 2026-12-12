<?php
declare(strict_types=1);

/**
 * 安全与校验模块
 * 涵盖：IP 解析防伪造、持久化限流、HTML XSS 白名单净化、上传图片校验、SSRF 防护
 */

function lh_limit_str(string $value, int $length): string
{
    if (function_exists('mb_substr')) {
        return mb_substr($value, 0, $length, 'UTF-8');
    }
    $chars = preg_split('//u', $value, -1, PREG_SPLIT_NO_EMPTY);
    return is_array($chars) ? implode('', array_slice($chars, 0, $length)) : substr($value, 0, $length);
}

function lh_strlen(string $value): int
{
    if (function_exists('mb_strlen')) {
        return mb_strlen($value, 'UTF-8');
    }
    $chars = preg_split('//u', $value, -1, PREG_SPLIT_NO_EMPTY);
    return is_array($chars) ? count($chars) : strlen($value);
}

function lh_escape(string $value): string
{
    return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function lh_json_response(array $payload, int $status = 200): void
{
    if (!headers_sent()) {
        http_response_code($status);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store, max-age=0');
        header('X-Content-Type-Options: nosniff');
    }
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function lh_read_json_body(int $maxBytes = 65536, ?callable $checkShape = null): array
{
    $raw = @file_get_contents('php://input', false, null, 0, $maxBytes + 1);
    if ($raw === false || strlen($raw) > $maxBytes) {
        throw new InvalidArgumentException('提交的数据体积超出限制。');
    }
    if (trim($raw) === '') {
        return [];
    }
    // Preserve the distinction between an empty JSON object and an empty list for full replacements.
    if ($checkShape !== null) $checkShape(json_decode($raw));
    $data = json_decode($raw, true);
    if (!is_array($data)) {
        throw new InvalidArgumentException('请求体 JSON 格式无效。');
    }
    return $data;
}

function lh_ip_in_cidr(string $ip, string $cidr): bool
{
    if (strpos($cidr, '/') === false) {
        return strcasecmp($ip, $cidr) === 0;
    }
    [$subnet, $bitsStr] = explode('/', $cidr, 2);
    $ipBin = @inet_pton($ip);
    $subBin = @inet_pton($subnet);
    if ($ipBin === false || $subBin === false || strlen($ipBin) !== strlen($subBin)) {
        return false;
    }
    $bits = (int) $bitsStr;
    $maxBits = strlen($ipBin) * 8;
    if ($bits < 0 || $bits > $maxBits) {
        return false;
    }
    $bytes = intdiv($bits, 8);
    $rem = $bits % 8;
    if ($bytes > 0 && substr($ipBin, 0, $bytes) !== substr($subBin, 0, $bytes)) {
        return false;
    }
    if ($rem === 0) {
        return true;
    }
    $mask = (0xFF << (8 - $rem)) & 0xFF;
    return (ord($ipBin[$bytes]) & $mask) === (ord($subBin[$bytes]) & $mask);
}

/**
 * 从 IPv4-mapped IPv6（::ffff:0:0/96）中提取标准 IPv4 地址
 */
function lh_extract_mapped_ipv4(string $ip): ?string
{
    $bin = @inet_pton($ip);
    if ($bin === false || strlen($bin) !== 16) {
        return null;
    }
    if (substr($bin, 0, 12) === str_repeat("\x00", 10) . "\xff\xff") {
        $v4 = @inet_ntop(substr($bin, 12, 4));
        return is_string($v4) ? $v4 : null;
    }
    return null;
}

function lh_is_trusted_proxy(string $ip, array $trustedList): bool
{
    foreach ($trustedList as $cidr) {
        if (lh_ip_in_cidr($ip, $cidr)) {
            return true;
        }
    }
    return false;
}

function lh_request_from_trusted_proxy(): bool
{
    $remote = trim((string) ($_SERVER['REMOTE_ADDR'] ?? ''));
    $trustedRaw = trim((string) (getenv('TRUSTED_PROXIES') ?: ''));
    if ($remote === '' || $trustedRaw === '' || !filter_var($remote, FILTER_VALIDATE_IP)) {
        return false;
    }
    $trustedList = array_filter(array_map('trim', explode(',', $trustedRaw)));
    return lh_is_trusted_proxy($remote, $trustedList);
}

function lh_is_https(): bool
{
    if ((!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (int) ($_SERVER['SERVER_PORT'] ?? 80) === 443) {
        return true;
    }
    if (lh_request_from_trusted_proxy() && strtolower((string) ($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '')) === 'https') {
        return true;
    }
    return false;
}

/**
 * 获取客户端真实 IP：默认仅信任 REMOTE_ADDR；
 * 仅当 REMOTE_ADDR 命中 TRUSTED_PROXIES 时，才从右向左剥离代理 IP 取真实客户端 IP
 */
function lh_client_ip(): string
{
    $remote = trim((string) ($_SERVER['REMOTE_ADDR'] ?? '127.0.0.1'));
    $trustedRaw = trim((string) (getenv('TRUSTED_PROXIES') ?: ''));
    if ($trustedRaw === '') {
        return filter_var($remote, FILTER_VALIDATE_IP) ? $remote : '0.0.0.0';
    }

    $trustedList = array_filter(array_map('trim', explode(',', $trustedRaw)));
    if (!lh_is_trusted_proxy($remote, $trustedList)) {
        return filter_var($remote, FILTER_VALIDATE_IP) ? $remote : '0.0.0.0';
    }

    $xff = trim((string) ($_SERVER['HTTP_X_FORWARDED_FOR'] ?? ''));
    if ($xff !== '') {
        $parts = array_reverse(array_map('trim', explode(',', $xff)));
        foreach ($parts as $ip) {
            if (!filter_var($ip, FILTER_VALIDATE_IP)) {
                continue;
            }
            if (!lh_is_trusted_proxy($ip, $trustedList)) {
                return $ip;
            }
        }
    }

    foreach (['HTTP_CF_CONNECTING_IP', 'HTTP_X_REAL_IP'] as $header) {
        $ip = trim((string) ($_SERVER[$header] ?? ''));
        if ($ip !== '' && filter_var($ip, FILTER_VALIDATE_IP)) {
            return $ip;
        }
    }
    return filter_var($remote, FILTER_VALIDATE_IP) ? $remote : '0.0.0.0';
}

/**
 * 持久化限流辅助：只读检查是否已超限（不增加计数）
 */
function lh_rate_is_blocked(string $action, int $limit, ?string $subject = null): bool
{
    $actor = $subject ?? lh_client_ip();
    $key = hash_hmac('sha256', $action . '|' . $actor, lh_secret());
    $limits = lh_read('limits');
    $entry = $limits[$key] ?? null;
    if (!is_array($entry) || (int) ($entry['until'] ?? 0) < time()) {
        return false;
    }
    return (int) ($entry['count'] ?? 0) >= $limit;
}

/**
 * 持久化限流检查（不抛出普通错误，超出则返回 false 或直接响应 429）
 */
function lh_rate_check(string $action, int $limit, int $windowSeconds, ?string $subject = null, bool $extendWindow = false): array
{
    $actor = $subject ?? lh_client_ip();
    $key = hash_hmac('sha256', $action . '|' . $actor, lh_secret());
    return lh_reserve_rate_key($key, $limit, $windowSeconds, $extendWindow);
}

function lh_reserve_rate_key(string $key, int $limit, int $windowSeconds, bool $extendWindow, bool $install = false): array
{
    $allowed = false;
    $remaining = 0;

    $reserve = static function (array $limits) use ($key, $limit, $windowSeconds, $extendWindow, &$allowed, &$remaining): array {
        $now = time();
        foreach ($limits as $id => $entry) {
            if (!is_array($entry) || (int) ($entry['until'] ?? 0) < $now) {
                unset($limits[$id]);
            }
        }
        if (count($limits) >= 5000 && !isset($limits[$key])) {
            uasort($limits, static fn($a, $b): int => ((int) ($a['until'] ?? 0)) <=> ((int) ($b['until'] ?? 0)));
            $limits = array_slice($limits, -4500, null, true);
        }
        $entry = $limits[$key] ?? ['until' => $now + $windowSeconds, 'count' => 0];
        $count = (int) ($entry['count'] ?? 0);
        $allowed = $count < $limit;
        if ($allowed) {
            $count++;
            $entry['count'] = $count;
        }
        if ($extendWindow || !$allowed) {
            $entry['until'] = max((int) ($entry['until'] ?? 0), $now + $windowSeconds);
        }
        $remaining = max(0, $limit - $count);
        $limits[$key] = $entry;
        return $limits;
    };
    if ($install) {
        lh_update_local_file(LH_STORAGE_DIR . '/.install_limits.json', 'install_limits', $reserve);
    } else {
        lh_update('limits', $reserve);
    }

    return ['allowed' => $allowed, 'remaining' => $remaining];
}

function lh_rate_clear(string $action, ?string $subject = null): void
{
    $actor = $subject ?? lh_client_ip();
    $key = hash_hmac('sha256', $action . '|' . $actor, lh_secret());
    lh_update('limits', static function (array $limits) use ($key): array {
        unset($limits[$key]);
        return $limits;
    });
}

function lh_rate_limit(string $action, int $limit, int $windowSeconds, ?string $subject = null): void
{
    $res = lh_rate_check($action, $limit, $windowSeconds, $subject);
    if (!$res['allowed']) {
        lh_json_response(['success' => false, 'message' => '操作过于频繁，请稍后再试。'], 429);
    }
}

/**
 * 校验并清洗 URL：允许 http/https，或允许的站内静态资源/受控相对页面路径（拦截路径穿越与 javascript/data:）
 */
function lh_post_media_name(string $raw): string
{
    if (preg_match('~^(?:(?:uploads|private)/post_(?:covers|images)/|admin/post-media\.php\?file=)?((?:cover|pimg)_[a-f0-9]+\.(?:jpe?g|png|gif|webp))$~iD', $raw, $match)) {
        return $match[1];
    }
    return '';
}

function lh_post_media_url(string $file): string
{
    return 'admin/post-media.php?file=' . $file;
}

function lh_safe_url(string $value, bool $allowLocalMedia = false, bool $allowRelativePage = false): string
{
    $raw = trim(str_replace(["\0", "\r", "\n"], '', $value));
    if ($raw === '' || strlen($raw) > 2048) {
        return '';
    }
    if ($allowLocalMedia) {
        $postFile = lh_post_media_name($raw);
        if ($postFile !== '') {
            return lh_post_media_url($postFile);
        }
        if (strpos($raw, '..') === false && preg_match('~^(?:uploads|assets)/[a-zA-Z0-9_./-]+\.(?:jpe?g|png|gif|webp|svg|mp3|ogg|wav|flac|m4a)$~i', $raw)) {
            // 禁止用户上传目录中出现 svg
            if (stripos($raw, 'uploads/') === 0 && preg_match('~\.svg$~i', $raw)) {
                return '';
            }
            return $raw;
        }
    }
    if ($allowRelativePage && strpos($raw, '..') === false) {
        if (
            preg_match('~^(?:index|posts|photowall|favorability|community|contact)\.html(?:[?#][a-zA-Z0-9_=&%-]*)?$~', $raw) ||
            preg_match('~^post\.php\?id=[a-zA-Z0-9_-]+(?:&[a-zA-Z0-9_=&%-]*)?$~', $raw)
        ) {
            return $raw;
        }
    }
    $parts = @parse_url($raw);
    if (!is_array($parts)) {
        return '';
    }
    $scheme = strtolower((string) ($parts['scheme'] ?? ''));
    if (!in_array($scheme, ['http', 'https'], true) || empty($parts['host'])) {
        return '';
    }
    return filter_var($raw, FILTER_VALIDATE_URL) ? $raw : '';
}

/**
 * 服务端富文本白名单净化器（防御存储型 XSS）
 */
function lh_sanitize_html(string $html): string
{
    $html = trim($html);
    if ($html === '') {
        return '';
    }
    if (!class_exists('DOMDocument')) {
        return nl2br(lh_escape(strip_tags($html)));
    }

    $allowedTags = [
        'p', 'br', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'strong', 'em',
        'b', 'i', 'u', 's', 'del', 'hr', 'a', 'img', 'table', 'thead',
        'tbody', 'tr', 'th', 'td', 'figure', 'figcaption',
    ];
    $dropWithContent = ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'svg', 'math', 'template', 'link', 'meta'];

    $prevErrors = libxml_use_internal_errors(true);
    $doc = new DOMDocument('1.0', 'UTF-8');
    $wrapped = '<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body><div id="__lh_root__">' . $html . '</div></body></html>';
    $doc->loadHTML('<?xml encoding="utf-8" ?>' . $wrapped, LIBXML_HTML_NOIMPLIED | LIBXML_HTML_NODEFDTD | LIBXML_NONET);
    libxml_clear_errors();
    libxml_use_internal_errors($prevErrors);

    $root = $doc->getElementById('__lh_root__');
    if (!$root) {
        return nl2br(lh_escape(strip_tags($html)));
    }

    $walk = static function (DOMNode $node) use (&$walk, $allowedTags, $dropWithContent, $doc): void {
        $children = [];
        foreach ($node->childNodes as $child) {
            $children[] = $child;
        }
        foreach ($children as $child) {
            if ($child instanceof DOMComment) {
                $node->removeChild($child);
                continue;
            }
            if (!($child instanceof DOMElement)) {
                continue;
            }
            $tag = strtolower($child->tagName);
            if (in_array($tag, $dropWithContent, true)) {
                $node->removeChild($child);
                continue;
            }
            $walk($child);
            if (!in_array($tag, $allowedTags, true)) {
                while ($child->firstChild) {
                    $node->insertBefore($child->firstChild, $child);
                }
                $node->removeChild($child);
                continue;
            }

            $attrs = [];
            foreach ($child->attributes as $attr) {
                $attrs[] = $attr->name;
            }
            foreach ($attrs as $attrName) {
                $lower = strtolower($attrName);
                if (!in_array($lower, ['href', 'src', 'alt', 'title', 'class', 'colspan', 'rowspan', 'width', 'height'], true)) {
                    $child->removeAttribute($attrName);
                    continue;
                }
                if ($lower === 'href') {
                    if ($tag !== 'a') {
                        $child->removeAttribute($attrName);
                        continue;
                    }
                    $clean = lh_safe_url($child->getAttribute($attrName), false);
                    if ($clean === '') {
                        $child->removeAttribute($attrName);
                    } else {
                        $child->setAttribute('href', $clean);
                    }
                } elseif ($lower === 'src') {
                    if ($tag !== 'img') {
                        $child->removeAttribute($attrName);
                        continue;
                    }
                    $clean = lh_safe_url($child->getAttribute($attrName), true);
                    if ($clean === '') {
                        $child->removeAttribute($attrName);
                    } else {
                        $child->setAttribute('src', $clean);
                    }
                } elseif ($lower === 'class') {
                    $cls = preg_replace('/[^a-zA-Z0-9_\-\s]/', '', $child->getAttribute($attrName)) ?? '';
                    $child->setAttribute('class', trim($cls));
                }
            }
            if ($tag === 'a') {
                $child->setAttribute('rel', 'noopener noreferrer');
                $child->setAttribute('target', '_blank');
            }
            if ($tag === 'img') {
                $child->setAttribute('loading', 'lazy');
                $child->setAttribute('decoding', 'async');
            }
        }
    };

    $walk($root);

    $out = '';
    foreach ($root->childNodes as $child) {
        $out .= $doc->saveHTML($child);
    }
    return $out;
}

/**
 * 校验上传图片文件（严格拦截 SVG 与伪造扩展名）
 */
function lh_ini_bytes(string $raw): int
{
    $raw = trim($raw);
    if ($raw === '' || $raw === '-1') {
        return 0;
    }
    $val = (int) $raw;
    if ($val <= 0) {
        return 0;
    }
    $unit = strtolower(substr($raw, -1));
    if ($unit === 'g') {
        $val *= 1024 * 1024 * 1024;
    } elseif ($unit === 'm') {
        $val *= 1024 * 1024;
    } elseif ($unit === 'k') {
        $val *= 1024;
    }
    return $val;
}

function lh_server_upload_limits(): array
{
    $upRaw = trim((string) (ini_get('upload_max_filesize') ?: ''));
    $postRaw = trim((string) (ini_get('post_max_size') ?: ''));
    $upBytes = lh_ini_bytes($upRaw);
    $postBytes = lh_ini_bytes($postRaw);
    $appCap = 12 * 1024 * 1024;

    $effective = $appCap;
    if ($upBytes > 0) {
        $effective = min($effective, $upBytes);
    }
    if ($postBytes > 0) {
        $postRoom = max(512 * 1024, $postBytes - 256 * 1024);
        $effective = min($effective, $postRoom);
    }
    $effective = max(512 * 1024, $effective);

    $label = $effective >= 1048576
        ? round($effective / 1048576, 1) . ' MB'
        : round($effective / 1024) . ' KB';

    return [
        'upload_max_raw'   => $upRaw !== '' ? $upRaw : '未限制',
        'post_max_raw'     => $postRaw !== '' ? $postRaw : '未限制',
        'upload_max_bytes' => $effective,
        'post_max_bytes'   => $postBytes > 0 ? $postBytes : (64 * 1024 * 1024),
        'upload_max_label' => $label,
        'max_file_uploads' => max(3, (int) (ini_get('max_file_uploads') ?: 20)),
    ];
}

/**
 * 校验单张上传图片的真实文件类型与大小（仅允许 JPG/PNG/GIF/WebP）
 */
function lh_validate_image_upload(?array $file, int $maxBytes = 10485760, int $maxSide = 20000): array
{
    $errCode = (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE);
    if (!$file || $errCode !== UPLOAD_ERR_OK) {
        if ($errCode === UPLOAD_ERR_INI_SIZE) {
            $lim = trim((string) (ini_get('upload_max_filesize') ?: ''));
            throw new InvalidArgumentException('图片大小超过服务器 PHP upload_max_filesize（当前 ' . ($lim !== '' ? $lim : '未知') . '）限制，请压缩图片或调大服务器上传限制。');
        }
        if ($errCode === UPLOAD_ERR_FORM_SIZE) {
            throw new InvalidArgumentException('图片大小超出表单允许上限。');
        }
        if ($errCode === UPLOAD_ERR_PARTIAL) {
            throw new InvalidArgumentException('图片仅上传了部分内容，请重试。');
        }
        if ($errCode === UPLOAD_ERR_NO_FILE) {
            throw new InvalidArgumentException('请选择要上传的图片文件。');
        }
        throw new InvalidArgumentException('服务器处理上传文件失败（错误码 ' . $errCode . '），请检查临时目录或权限。');
    }
    $tmp = (string) ($file['tmp_name'] ?? '');
    if ($tmp === '' || !is_uploaded_file($tmp)) {
        throw new InvalidArgumentException('非法的上传文件来源。');
    }
    $size = (int) ($file['size'] ?? 0);
    if ($size <= 0 || $size > $maxBytes) {
        throw new InvalidArgumentException('图片大小超出限制（最大 ' . round($maxBytes / 1048576, 1) . ' MB）。');
    }
    $info = @getimagesize($tmp);
    if (!$info || ($info[0] ?? 0) < 1 || ($info[1] ?? 0) < 1 || max($info[0], $info[1]) > $maxSide) {
        throw new InvalidArgumentException('无效的图片尺寸或损坏的图片文件。');
    }
    $mime = (string) ($info['mime'] ?? '');
    if (function_exists('finfo_open')) {
        $finfo = @finfo_open(FILEINFO_MIME_TYPE);
        if ($finfo) {
            $detected = (string) @finfo_file($finfo, $tmp);
            @finfo_close($finfo);
            if ($detected !== '' && $detected !== $mime) {
                throw new InvalidArgumentException('文件内容类型与图像头不一致。');
            }
        }
    }
    $extMap = [
        'image/jpeg' => 'jpg',
        'image/png'  => 'png',
        'image/gif'  => 'gif',
        'image/webp' => 'webp',
    ];
    if (!isset($extMap[$mime])) {
        throw new InvalidArgumentException('仅支持 JPG、PNG、GIF 和 WebP 图片格式。');
    }
    return [
        'tmp_name'  => $tmp,
        'mime'      => $mime,
        'extension' => $extMap[$mime],
        'width'     => (int) $info[0],
        'height'    => (int) $info[1],
        'size'      => $size,
    ];
}

/**
 * 校验主机名并解析验证全部 IP（阻止云元数据/链路本地/非标准数字 IP/DNS 解析失败）
 * 返回解析得到的合法 IP 列表
 */
function lh_assert_safe_host(string $bareHost, bool $allowPrivate = true): array
{
    $bareHost = strtolower(trim(trim($bareHost), '[]'));
    if ($bareHost === '' || preg_match('/[\s\x00-\x1F]/', $bareHost)) {
        throw new InvalidArgumentException('目标主机地址格式无效。');
    }

    // 拦截十进制整数 IP（如 2852039166）、十六进制 IP（0xa9fea9fe）及八进制伪装（0251.0376...）
    if (!filter_var($bareHost, FILTER_VALIDATE_IP) && preg_match('/^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+))*\.?$/i', $bareHost)) {
        throw new InvalidArgumentException('禁止使用非标准数字格式的 IP 地址。');
    }

    $ips = [];
    if (filter_var($bareHost, FILTER_VALIDATE_IP)) {
        $ips[] = $bareHost;
    } else {
        $records = @dns_get_record($bareHost, DNS_A | DNS_AAAA);
        if (is_array($records)) {
            foreach ($records as $rec) {
                if (!empty($rec['ip'])) {
                    $ips[] = $rec['ip'];
                }
                if (!empty($rec['ipv6'])) {
                    $ips[] = $rec['ipv6'];
                }
            }
        }
        if (!$ips) {
            $v4 = @gethostbynamel($bareHost);
            if (is_array($v4)) {
                $ips = array_merge($ips, $v4);
            }
        }
    }

    if (!$ips) {
        throw new InvalidArgumentException('无法解析目标主机地址，连接已拒绝。');
    }

    foreach ($ips as $ip) {
        $checkIps = [$ip];
        $mappedV4 = lh_extract_mapped_ipv4($ip);
        if ($mappedV4 !== null) {
            $checkIps[] = $mappedV4;
        }
        foreach ($checkIps as $cip) {
            if (
                lh_ip_in_cidr($cip, '169.254.0.0/16') ||
                lh_ip_in_cidr($cip, '100.64.0.0/10') ||
                lh_ip_in_cidr($cip, 'fe80::/10') ||
                lh_ip_in_cidr($cip, '64:ff9b::/96') ||
                lh_ip_in_cidr($cip, '0.0.0.0/8') ||
                strcasecmp($cip, 'fd00:ec2::254') === 0
            ) {
                throw new InvalidArgumentException('出于安全限制，禁止连接元数据或链路本地地址。');
            }
            if (!$allowPrivate && filter_var($cip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) === false) {
                throw new InvalidArgumentException('当前环境未允许连接内网或回环服务地址。');
            }
        }
    }

    return $ips;
}

/**
 * 解析并锁定安全的远程服务端点（消除 DNS Rebinding 二次解析窗口）
 */
function lh_resolve_safe_remote_endpoint(string $url, bool $requireHttpsOnPublic = true): array
{
    $url = rtrim(trim($url), '/');
    $parts = @parse_url($url);
    $scheme = strtolower((string) ($parts['scheme'] ?? ''));
    if (
        !$parts ||
        !in_array($scheme, ['http', 'https'], true) ||
        empty($parts['host']) ||
        isset($parts['user']) ||
        isset($parts['pass']) ||
        isset($parts['query']) ||
        isset($parts['fragment'])
    ) {
        throw new InvalidArgumentException('服务地址必须是干净的 HTTP/HTTPS URL，不能包含认证信息或查询参数。');
    }

    $host = strtolower((string) $parts['host']);
    $path = (string) ($parts['path'] ?? '');
    if (!preg_match('~^[a-z0-9.\-:\[\]]+$~D', $host) || !preg_match('~^(/[a-zA-Z0-9_\-]+)*$~D', $path)) {
        throw new InvalidArgumentException('服务地址格式不正确。');
    }

    $port = isset($parts['port']) ? (int) $parts['port'] : ($scheme === 'https' ? 443 : 80);
    if ($port < 1 || $port > 65535) {
        throw new InvalidArgumentException('服务端口超出有效范围。');
    }

    $allowPrivate = strtolower((string) (getenv('ALLOW_PRIVATE_NETEASE_ENDPOINT') ?: 'false')) === 'true';
    $ips = lh_assert_safe_host($host, $allowPrivate);

    if ($requireHttpsOnPublic && $scheme !== 'https') {
        foreach ($ips as $ip) {
            $cip = lh_extract_mapped_ipv4($ip) ?? $ip;
            if (filter_var($cip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) !== false) {
                throw new InvalidArgumentException('公网音乐接口服务必须使用 HTTPS 协议以保护账号凭据。');
            }
        }
    }

    $cleanHost = trim($host, '[]');
    $ip = $ips[0];
    $ipHost = strpos($ip, ':') !== false ? '[' . $ip . ']' : $ip;
    $defaultPort = ($scheme === 'https' ? 443 : 80);
    $hostBracketed = strpos($cleanHost, ':') !== false ? '[' . $cleanHost . ']' : $cleanHost;
    $hostHeader = $hostBracketed . ($port !== $defaultPort ? ':' . $port : '');

    return [
        'url'         => $url,
        'scheme'      => $scheme,
        'host'        => $cleanHost,
        'port'        => $port,
        'path'        => $path,
        'ip'          => $ip,
        'connect_url' => $scheme . '://' . $ipHost . ':' . $port . $path,
        'host_header' => $hostHeader,
    ];
}

/**
 * 远程服务端点 SSRF 防护（fail-closed）
 */
function lh_assert_safe_remote_endpoint(string $url, bool $requireHttpsOnPublic = true): string
{
    return lh_resolve_safe_remote_endpoint($url, $requireHttpsOnPublic)['url'];
}
