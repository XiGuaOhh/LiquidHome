<?php
declare(strict_types=1);

/**
 * 统一核心接口（公开读写 + 管理员管理操作）
 * 全量重写：零混淆、零广告/跑路后门、严格 CSRF 与输入校验
 */

require_once __DIR__ . '/../../app/bootstrap.php';
require_once LH_APP_DIR . '/smtp.php';
require_once LH_APP_DIR . '/media.php';
require_once LH_APP_DIR . '/vrc.php';

$action = trim((string) ($_GET['action'] ?? $_POST['action'] ?? ''));
$method = (string) ($_SERVER['REQUEST_METHOD'] ?? 'GET');

try {
    // ------------------------------------------------------------------
    // 1. 公开接口
    // ------------------------------------------------------------------
    if ($action === 'get_content') {
        if ($method !== 'GET') {
            lh_json_response(['success' => false, 'message' => 'Method not allowed.'], 405);
        }
        lh_json_response(['success' => true, 'data' => lh_public_content()]);
    }

    if ($action === 'track_visit') {
        if ($method !== 'POST') {
            lh_json_response(['success' => false, 'message' => 'Method not allowed.'], 405);
        }
        lh_rate_limit('track_visit', 60, 60);
        lh_track_visit();
        lh_json_response(['success' => true]);
    }

    if ($action === 'save_message') {
        if ($method !== 'POST') {
            lh_json_response(['success' => false, 'message' => 'Method not allowed.'], 405);
        }
        if (empty(lh_public_content()['module_switches']['contact'])) {
            lh_json_response(['success' => false, 'message' => '联系功能暂未开启。'], 404);
        }
        lh_origin_check();
        lh_rate_limit('save_message', 6, 120);
        $body = lh_read_json_body(3 * 1024 * 1024);
        if (!empty($body['website'])) {
            lh_json_response(['success' => false, 'message' => '提交未通过验证。'], 422);
        }
        $name = lh_limit_str(trim((string) ($body['name'] ?? '')), 50);
        $contact = lh_limit_str(trim((string) ($body['email'] ?? $body['contact'] ?? '')), 254);
        $message = trim((string) ($body['message'] ?? ''));
        if ($message === '' || lh_strlen($message) > 2000) {
            lh_json_response(['success' => false, 'message' => '请输入 1–2000 字留言内容。'], 422);
        }

        $imageName = '';
        $pendingImageDest = '';
        $msgCommitted = false;
        register_shutdown_function(static function () use (&$pendingImageDest, &$msgCommitted): void {
            if (!$msgCommitted && $pendingImageDest !== '' && is_file($pendingImageDest)) {
                @unlink($pendingImageDest);
            }
        });
        if (!empty($body['image']) && is_string($body['image'])) {
            $rawImg = trim($body['image']);
            if (preg_match('/^data:image\/(jpeg|png|gif|webp);base64,([a-zA-Z0-9+\/=]+)$/i', $rawImg, $m)) {
                $bin = base64_decode($m[1 + 1], true);
                if ($bin === false || strlen($bin) > 2 * 1024 * 1024) {
                    lh_json_response(['success' => false, 'message' => '附带图片不能超过 2MB。'], 422);
                }
                $info = @getimagesizefromstring($bin);
                $extMap = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/gif' => 'gif', 'image/webp' => 'webp'];
                $mime = (string) ($info['mime'] ?? '');
                if (!$info || !isset($extMap[$mime])) {
                    lh_json_response(['success' => false, 'message' => '附带图片格式无效，仅支持 JPG/PNG/GIF/WebP。'], 422);
                }
                $msgDir = lh_private_uploads_dir('msg_images');
                $filename = 'msg_' . bin2hex(random_bytes(8)) . '.' . $extMap[$mime];
                $dest = $msgDir . '/' . $filename;
                $quotaLock = @fopen($msgDir . '/.quota.lock', 'c');
                if (!$quotaLock || !@flock($quotaLock, LOCK_EX)) {
                    lh_json_response(['success' => false, 'message' => '留言附图存储暂不可用。'], 503);
                }
                try {
                    $existingImgs = glob($msgDir . '/msg_*.*') ?: [];
                    $quotaReached = count($existingImgs) >= 300;
                    $written = !$quotaReached && @file_put_contents($dest, $bin, LOCK_EX) === strlen($bin);
                    if (!$quotaReached && is_file($dest)) {
                        $pendingImageDest = $dest;
                    }
                } finally {
                    @flock($quotaLock, LOCK_UN);
                    @fclose($quotaLock);
                }
                if ($quotaReached) {
                    lh_json_response(['success' => false, 'message' => '留言附图存储暂满，请联系站长清理后再上传图片。'], 429);
                }
                if (!$written) {
                    lh_json_response(['success' => false, 'message' => '附带图片保存失败，请检查存储目录权限。'], 500);
                }
                try {
                    lh_reencode_strip_exif($dest, $mime, 2400);
                } catch (Throwable $e) {
                    if (is_file($dest)) {
                        @unlink($dest);
                    }
                    lh_json_response(['success' => false, 'message' => $e->getMessage()], 422);
                }
                @chmod($dest, 0600);
                $imageName = $filename;
            }
        }

        $entry = [
            'id'           => 'msg_' . bin2hex(random_bytes(8)),
            'name'         => $name !== '' ? $name : '匿名访客',
            'contact'      => $contact,
            'message'      => lh_limit_str($message, 2000),
            'image'        => $imageName,
            'time'         => date('Y-m-d H:i:s'),
            'read'         => false,
            'reply'        => '',
            'reply_time'   => '',
            'public_reply' => false,
        ];

        $evictedImages = [];
        lh_update('messages', static function (array $items) use ($entry, &$evictedImages): array {
            array_unshift($items, $entry);
            if (count($items) > 1000) {
                $evicted = array_slice($items, 1000);
                foreach ($evicted as $old) {
                    if (is_array($old) && !empty($old['image'])) {
                        $evictedImages[] = (string) $old['image'];
                    }
                }
                $items = array_slice($items, 0, 1000);
            }
            return $items;
        });
        foreach ($evictedImages as $oldImg) {
            lh_delete_private_upload($oldImg, 'msg_images');
            lh_delete_local_upload($oldImg, 'msg_images');
        }
        $msgCommitted = true;
        lh_json_response(['success' => true, 'message' => '消息已发送，感谢你的联系！']);
    }

    if ($action === 'get_replies') {
        if ($method !== 'GET') {
            lh_json_response(['success' => false, 'message' => 'Method not allowed.'], 405);
        }
        if (empty(lh_public_content()['module_switches']['contact'])) {
            lh_json_response(['success' => false, 'message' => '联系功能暂未开启。'], 404);
        }
        $items = lh_read('messages');
        $replies = [];
        foreach ($items as $item) {
            if (!is_array($item) || empty($item['reply']) || empty($item['public_reply'])) {
                continue;
            }
            // 公开回复区仅展示站长回复，默认隐藏访客私信称呼与原文
            $replies[] = [
                'id'              => (string) ($item['id'] ?? ''),
                'name'            => '站长精选回复',
                'message_preview' => '',
                'reply_preview'   => lh_limit_str((string) ($item['reply'] ?? ''), 300),
                'reply_time'      => (string) ($item['reply_time'] ?? ''),
            ];
            if (count($replies) >= 30) {
                break;
            }
        }
        lh_json_response(['success' => true, 'data' => $replies]);
    }

    // ------------------------------------------------------------------
    // 2. 管理员只读接口
    // ------------------------------------------------------------------
    $adminGetActions = [
        'get_overview', 'get_admin_content', 'get_stats', 'get_all_posts', 'get_post',
        'get_messages', 'get_smtp', 'get_operation_logs', 'list_backups', 'download_backup',
        'get_vrc_admin',
    ];
    if (in_array($action, $adminGetActions, true)) {
        if ($method !== 'GET') {
            lh_json_response(['success' => false, 'message' => 'Method not allowed.'], 405);
        }
        lh_require_admin();

        if ($action === 'get_overview') {
            $stats = lh_read('stats');
            $today = date('Y-m-d');
            $totalPv = 0;
            $uvSet = [];
            $countOnly = 0;
            $series = [];
            ksort($stats);
            foreach ($stats as $date => $row) {
                if (!is_array($row)) {
                    continue;
                }
                $pv = (int) ($row['pv'] ?? 0);
                $uvList = is_array($row['uv'] ?? null) ? $row['uv'] : [];
                $totalPv += $pv;
                $countOnly += lh_visit_uv($row) - count($uvList);
                foreach ($uvList as $hash) {
                    $uvSet[$hash] = true;
                }
                $series[] = ['date' => $date, 'pv' => $pv, 'uv' => lh_visit_uv($row)];
            }

            $posts = lh_read('posts');
            $albums = lh_read('photos');
            $wall = lh_read('wall');
            $guest = lh_read('guest_messages');
            $messages = lh_read('messages');
            $pendingWall = count(array_filter($wall, static fn($w): bool => is_array($w) && ($w['status'] ?? 'pending') === 'pending' && empty($w['deleted'])));
            $unreadGuest = count(array_filter($guest, static fn($g): bool => is_array($g) && empty($g['read'])));
            $unreadMsg = count(array_filter($messages, static fn($m): bool => is_array($m) && empty($m['read'])));

            $env = array_merge([
                'php_version'     => PHP_VERSION,
                'app_version'     => LH_APP_VERSION,
                'storage_driver'  => lh_storage_driver(),
                'gd_enabled'      => extension_loaded('gd'),
                'webp_enabled'    => function_exists('imagewebp'),
                'openssl_enabled' => extension_loaded('openssl'),
                'mbstring_enabled'=> extension_loaded('mbstring'),
                'fileinfo_enabled'=> extension_loaded('fileinfo'),
                'storage_writable'=> is_writable(LH_STORAGE_DIR),
                'uploads_writable'=> is_writable(LH_UPLOADS_DIR),
                'storage_isolated'=> strpos(str_replace('\\', '/', LH_STORAGE_DIR), str_replace('\\', '/', LH_PUBLIC_DIR)) !== 0,
            ], lh_server_upload_limits());

            lh_json_response([
                'success' => true,
                'data'    => [
                    'today_pv'     => (int) ($stats[$today]['pv'] ?? 0),
                    'today_uv'     => lh_visit_uv((array) ($stats[$today] ?? [])),
                    'total_pv'     => $totalPv,
                    'total_uv'     => count($uvSet) + $countOnly,
                    'series_14d'   => array_slice($series, -14),
                    'counts'       => [
                        'posts'         => count($posts),
                        'albums'        => count($albums),
                        'pending_wall'  => $pendingWall,
                        'unread_guest'  => $unreadGuest,
                        'unread_msg'    => $unreadMsg,
                    ],
                    'env'          => $env,
                    'vrc_secret_configured' => lh_vrc_secret() !== '',
                ],
            ]);
        }

        if ($action === 'get_stats') {
            $stats = lh_read('stats');
            ksort($stats);
            $rows = [];
            foreach ($stats as $date => $row) {
                if (!is_array($row)) {
                    continue;
                }
                $rows[] = [
                    'date' => $date,
                    'pv'   => (int) ($row['pv'] ?? 0),
                    'uv'   => lh_visit_uv($row),
                ];
            }
            lh_json_response(['success' => true, 'data' => $rows]);
        }

        if ($action === 'get_all_posts') {
            $posts = array_values(array_filter(lh_read('posts'), 'is_array'));
            usort($posts, static function (array $a, array $b): int {
                return ((int) !empty($b['pinned']) <=> (int) !empty($a['pinned']))
                    ?: strcmp((string) ($b['created_at'] ?? ''), (string) ($a['created_at'] ?? ''));
            });
            lh_json_response(['success' => true, 'data' => $posts]);
        }

        if ($action === 'get_post') {
            $id = (string) ($_GET['id'] ?? '');
            foreach (lh_read('posts') as $post) {
                if (is_array($post) && ($post['id'] ?? '') === $id) {
                    lh_json_response(['success' => true, 'data' => $post]);
                }
            }
            lh_json_response(['success' => false, 'message' => '帖子不存在。'], 404);
        }

        if ($action === 'get_admin_content') {
            lh_json_response(['success' => true, 'data' => lh_admin_content()]);
        }

        if ($action === 'get_messages') {
            lh_json_response(['success' => true, 'data' => array_values(array_filter(lh_read('messages'), 'is_array'))]);
        }

        if ($action === 'get_smtp') {
            $admin = lh_read('admin');
            $smtp = LiquidSmtpClient::resolveConfig($admin);
            lh_json_response([
                'success' => true,
                'data'    => [
                    'enabled'      => (bool) $smtp['enabled'],
                    'host'         => $smtp['host'],
                    'port'         => $smtp['port'],
                    'encryption'   => $smtp['encryption'],
                    'username'     => $smtp['username'],
                    'from_name'    => $smtp['from_name'],
                    'from_email'   => $smtp['from_email'],
                    'has_password' => $smtp['password'] !== '',
                ],
            ]);
        }

        if ($action === 'get_operation_logs') {
            lh_json_response(['success' => true, 'data' => array_values(array_filter(lh_read('operation_logs'), 'is_array'))]);
        }

        if ($action === 'get_vrc_admin') {
            require_once LH_APP_DIR . '/vrc.php';
            $admContent = lh_admin_content();
            $cache = lh_read('vrc_status', []);
            if (lh_vrc_secret() !== '' && empty($cache)) {
                $cache = ['configured' => true];
            }
            $vrcSettings = is_array($admContent['vrc_settings'] ?? null) ? $admContent['vrc_settings'] : lh_default_vrc_settings();
            $projected = lh_vrc_public_status($cache, null, $vrcSettings);

            $lowerFn = static fn(string $s): string => function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
            $existing = [];
            foreach (lh_read('favorability') as $rec) {
                if (is_array($rec) && !empty($rec['username'])) {
                    $existing[$lowerFn(trim((string) $rec['username']))] = true;
                }
            }
            $pending = [];
            foreach ((array) ($cache['_pending_friends'] ?? []) as $pf) {
                if (is_array($pf) && !empty($pf['display_name'])) {
                    if (!isset($existing[$lowerFn(trim((string) $pf['display_name']))])) {
                        $pending[] = $pf;
                    }
                }
            }
            $smtpCfg = LiquidSmtpClient::resolveConfig(lh_read('admin'));
            lh_json_response([
                'success' => true,
                'data'    => [
                    'vrc_public'        => !empty($admContent['vrc_public']),
                    'vrc_settings'      => $vrcSettings,
                    'status'            => $projected,
                    'updated_at'        => (string) ($cache['updated_at'] ?? ''),
                    'alert_state'       => is_array($cache['_alert_state'] ?? null) ? $cache['_alert_state'] : ['active' => false],
                    'pending_friends'   => array_values($pending),
                    'ignored_count'     => count((array) ($cache['_ignored_friends'] ?? [])),
                    'secret_configured' => lh_vrc_secret() !== '',
                    'smtp_ready'        => !empty($smtpCfg['enabled']) && !empty($smtpCfg['host']),
                ],
            ]);
        }

        if ($action === 'list_backups') {
            lh_json_response(['success' => true, 'data' => lh_list_backups()]);
        }

        if ($action === 'download_backup') {
            $file = basename((string) ($_GET['file'] ?? ''));
            if (!preg_match('/^backup_\d{8}_\d{6}_[a-f0-9]{8}\.json$/', $file)) {
                lh_json_response(['success' => false, 'message' => '备份文件名无效。'], 400);
            }
            $path = lh_backups_dir() . '/' . $file;
            if (!is_file($path)) {
                lh_json_response(['success' => false, 'message' => '备份文件不存在。'], 404);
            }
            header('Content-Type: application/json; charset=utf-8');
            header('Cache-Control: no-store');
            header('Content-Disposition: attachment; filename="' . $file . '"');
            readfile($path);
            exit;
        }
    }

    // ------------------------------------------------------------------
    // 3. 管理员写操作（强制 POST + Origin + CSRF）
    // ------------------------------------------------------------------
    if ($method !== 'POST') {
        lh_json_response(['success' => false, 'message' => 'Method not allowed.'], 405);
    }

    // 文件上传类型直接从 $_POST 鉴权，其余读 JSON Body
    $isUpload = in_array($action, ['upload_avatar', 'upload_post_cover', 'upload_post_image', 'restore_backup'], true);
    $body = $isUpload ? [] : lh_read_json_body(2 * 1024 * 1024);
    lh_require_admin_write($body);

    switch ($action) {
        case 'save_content': {
            $oldBgToClean = '';
            $updated = lh_update('content', static function (array $current) use ($body, &$oldBgToClean): array {
                $base = lh_merge_content_defaults(lh_default_content(), $current);
                foreach (['site_name' => 60, 'title_prefix' => 60, 'title' => 100, 'icp_text' => 120] as $k => $lim) {
                    if (isset($body[$k])) {
                        $base[$k] = lh_limit_str(trim((string) $body[$k]), $lim);
                    }
                }
                unset($base['subtitle_prefix'], $base['subtitle_name'], $base['pixel_text'], $base['pixel_mode']);
                if (isset($body['intro'])) {
                    $base['intro'] = lh_limit_str((string) $body['intro'], 4000);
                }
                if (isset($body['intro_blocks']) && is_array($body['intro_blocks'])) {
                    $base['intro_blocks'] = lh_sanitize_intro_blocks($body['intro_blocks']);
                }
                if (isset($body['accent_color'])) {
                    $color = trim((string) $body['accent_color']);
                    if (preg_match('/^#[0-9a-fA-F]{6}$/', $color)) {
                        $base['accent_color'] = strtolower($color);
                    }
                }
                if (isset($body['theme_preset'])) {
                    $base['theme_preset'] = lh_sanitize_theme_preset($body['theme_preset']);
                }
                if (isset($body['allow_visitor_theme'])) {
                    $base['allow_visitor_theme'] = (bool) $body['allow_visitor_theme'];
                }
                if (isset($body['default_lang'])) {
                    $base['default_lang'] = lh_sanitize_lang($body['default_lang']);
                }
                if (isset($body['module_switches']) && is_array($body['module_switches'])) {
                    $base['module_switches'] = lh_sanitize_module_switches(array_merge(
                        is_array($base['module_switches'] ?? null) ? $base['module_switches'] : lh_default_module_switches(),
                        $body['module_switches']
                    ));
                }
                if (isset($body['home_layout']) && is_array($body['home_layout'])) {
                    $base['home_layout'] = lh_sanitize_home_layout($body['home_layout']);
                    foreach ($base['home_layout'] as $hlRow) {
                        if (($hlRow['id'] ?? '') === 'vrc' && !isset($body['vrc_public'])) {
                            $base['vrc_public'] = !empty($hlRow['enabled']);
                        }
                    }
                }
                if (isset($body['icp_url'])) {
                    $base['icp_url'] = $body['icp_url'] === '' ? '' : lh_safe_url((string) $body['icp_url'], false);
                }
                if (isset($body['posts_enabled'])) {
                    $base['posts_enabled'] = (bool) $body['posts_enabled'];
                }
                if (isset($body['project_link_confirm'])) {
                    $base['project_link_confirm'] = (bool) $body['project_link_confirm'];
                }
                if (isset($body['vrc_public'])) {
                    $base['vrc_public'] = (bool) $body['vrc_public'];
                    if (!isset($body['home_layout'])) {
                        $hl = lh_sanitize_home_layout($base['home_layout'] ?? null);
                        foreach ($hl as &$hlRow) {
                            if ($hlRow['id'] === 'vrc') {
                                $hlRow['enabled'] = (bool) $body['vrc_public'];
                            }
                        }
                        unset($hlRow);
                        $base['home_layout'] = $hl;
                    }
                }
                if (isset($body['vrc_settings']) && is_array($body['vrc_settings'])) {
                    $mergedVrc = array_merge(
                        is_array($base['vrc_settings'] ?? null) ? $base['vrc_settings'] : lh_default_vrc_settings(),
                        $body['vrc_settings']
                    );
                    $base['vrc_settings'] = lh_sanitize_vrc_settings($mergedVrc);
                }
                if (isset($body['favorability_enabled'])) {
                    $base['favorability_enabled'] = (bool) $body['favorability_enabled'];
                }
                if (isset($body['gradient_animate'])) {
                    $base['gradient_animate'] = (bool) $body['gradient_animate'];
                }
                if (isset($body['gradient_colors']) && is_array($body['gradient_colors'])) {
                    $colors = [];
                    foreach (array_slice($body['gradient_colors'], 0, 4) as $c) {
                        if (is_string($c) && preg_match('/^#[0-9a-fA-F]{6}$/', trim($c))) {
                            $colors[] = strtolower(trim($c));
                        }
                    }
                    if (count($colors) >= 2) {
                        $base['gradient_colors'] = $colors;
                    }
                }
                if (isset($body['announcement']) && is_array($body['announcement'])) {
                    $base['announcement'] = [
                        'enabled' => !empty($body['announcement']['enabled']),
                        'text'    => lh_limit_str(trim((string) ($body['announcement']['text'] ?? '')), 200),
                        'link'    => trim((string) ($body['announcement']['link'] ?? '')) === '' ? '' : lh_safe_url((string) $body['announcement']['link'], false, true),
                    ];
                }
                if (isset($body['projects']) && is_array($body['projects'])) {
                    $projects = [];
                    foreach (array_slice($body['projects'], 0, 50) as $p) {
                        if (!is_array($p)) {
                            continue;
                        }
                        $title = lh_limit_str(trim((string) ($p['title'] ?? '')), 80);
                        $link = lh_safe_url((string) ($p['link'] ?? ''), false, true);
                        if ($title === '' || $link === '') {
                            continue;
                        }
                        $projects[] = [
                            'title'   => $title,
                            'desc'    => lh_limit_str(trim((string) ($p['desc'] ?? '')), 160),
                            'icon'    => lh_limit_str(preg_replace('/[^a-zA-Z0-9_-]/', '', (string) ($p['icon'] ?? 'link')) ?: 'link', 30),
                            'link'    => $link,
                            'enabled' => !array_key_exists('enabled', $p) || !empty($p['enabled']),
                        ];
                    }
                    $base['projects'] = $projects;
                }
                if (isset($body['contact']) && is_array($body['contact'])) {
                    $ctIn = $body['contact'];
                    $prevCt = is_array($base['contact'] ?? null) ? $base['contact'] : [];
                    $base['contact'] = [
                        'qq'          => array_key_exists('qq', $ctIn) ? lh_limit_str(trim((string) $ctIn['qq']), 40) : (string) ($prevCt['qq'] ?? ''),
                        'wechat'      => array_key_exists('wechat', $ctIn) ? lh_limit_str(trim((string) $ctIn['wechat']), 60) : (string) ($prevCt['wechat'] ?? ''),
                        'email'       => array_key_exists('email', $ctIn) ? lh_limit_str(trim((string) $ctIn['email']), 120) : (string) ($prevCt['email'] ?? ''),
                        'github'      => array_key_exists('github', $ctIn) ? lh_limit_str(trim((string) $ctIn['github']), 160) : (string) ($prevCt['github'] ?? ''),
                        'show_qq'     => array_key_exists('show_qq', $ctIn) ? !empty($ctIn['show_qq']) : (!array_key_exists('show_qq', $prevCt) || !empty($prevCt['show_qq'])),
                        'show_wechat' => array_key_exists('show_wechat', $ctIn) ? !empty($ctIn['show_wechat']) : (!array_key_exists('show_wechat', $prevCt) || !empty($prevCt['show_wechat'])),
                        'show_email'  => array_key_exists('show_email', $ctIn) ? !empty($ctIn['show_email']) : (!array_key_exists('show_email', $prevCt) || !empty($prevCt['show_email'])),
                        'show_github' => array_key_exists('show_github', $ctIn) ? !empty($ctIn['show_github']) : (!array_key_exists('show_github', $prevCt) || !empty($prevCt['show_github'])),
                    ];
                }
                if (isset($body['music_player']) && is_array($body['music_player'])) {
                    $mp = $body['music_player'];
                    $prevMp = is_array($base['music_player'] ?? null) ? $base['music_player'] : [];
                    $playlist = [];
                    $rawPl = array_key_exists('playlist', $mp) && is_array($mp['playlist'])
                        ? $mp['playlist']
                        : (array) ($prevMp['playlist'] ?? []);
                    foreach (array_slice($rawPl, 0, 200) as $song) {
                        if (!is_array($song)) {
                            continue;
                        }
                        $url = lh_safe_url((string) ($song['url'] ?? ''), true);
                        if ($url === '') {
                            continue;
                        }
                        $playlist[] = [
                            'name'   => lh_limit_str(trim((string) ($song['name'] ?? '未知歌曲')), 120),
                            'artist' => lh_limit_str(trim((string) ($song['artist'] ?? '未知歌手')), 120),
                            'url'    => $url,
                            'cover'  => trim((string) ($song['cover'] ?? '')) === '' ? '' : lh_safe_url((string) $song['cover'], true),
                        ];
                    }
                    $rawDefVol = $mp['default_volume'] ?? ($prevMp['default_volume'] ?? 30);
                    $base['music_player'] = [
                        'enabled'        => array_key_exists('enabled', $mp) ? (bool) $mp['enabled'] : (!array_key_exists('enabled', $prevMp) || !empty($prevMp['enabled'])),
                        'mode'           => in_array($mp['mode'] ?? ($prevMp['mode'] ?? 'list'), ['list', 'random', 'single'], true) ? ($mp['mode'] ?? ($prevMp['mode'] ?? 'list')) : 'list',
                        'autoplay'       => array_key_exists('autoplay', $mp) ? !empty($mp['autoplay']) : !empty($prevMp['autoplay']),
                        'default_volume' => max(0, min(100, is_numeric($rawDefVol) ? (int) $rawDefVol : 30)),
                        'playlist'       => $playlist,
                    ];
                }
                if (isset($body['bg_mode'])) {
                    $mode = in_array($body['bg_mode'], ['default', 'image'], true) ? $body['bg_mode'] : 'default';
                    if ($mode === 'default' && !empty($base['bg_image'])) {
                        $oldBgToClean = (string) $base['bg_image'];
                        $base['bg_image'] = '';
                    }
                    $base['bg_mode'] = $mode;
                }
                if (isset($body['bg_blur'])) {
                    $base['bg_blur'] = max(0, min(30, (int) $body['bg_blur']));
                }
                if (isset($body['bg_opacity'])) {
                    $base['bg_opacity'] = max(0, min(100, (int) $body['bg_opacity']));
                }
                return $base;
            }, true, '保存站点与外观设置');

            lh_cleanup_orphaned_content_media('backgrounds', $oldBgToClean);
            lh_append_log('save_content', '更新了站点设置与外观配置');
            lh_json_response(['success' => true, 'message' => '站点设置已保存。', 'data' => $updated]);
        }

        case 'upload_avatar': {
            $relPath = lh_save_single_upload($_FILES['avatar'] ?? [], 'avatars', 'avatar', 5 * 1024 * 1024);
            $oldAvatar = '';
            lh_update('content', static function (array $current) use ($relPath, &$oldAvatar): array {
                $oldAvatar = (string) ($current['avatar'] ?? '');
                $current['avatar'] = $relPath;
                return $current;
            }, true, '更换站点头像');
            lh_cleanup_orphaned_content_media('avatars', $oldAvatar);
            lh_append_log('upload_avatar', '上传了新头像');
            lh_json_response(['success' => true, 'message' => '头像已更新。', 'data' => ['avatar' => $relPath]]);
        }

        case 'delete_avatar': {
            $oldAvatar = '';
            lh_update('content', static function (array $current) use (&$oldAvatar): array {
                $oldAvatar = (string) ($current['avatar'] ?? '');
                $current['avatar'] = 'assets/avatar-default.svg';
                return $current;
            }, true, '恢复默认头像');
            lh_cleanup_orphaned_content_media('avatars', $oldAvatar);
            lh_append_log('delete_avatar', '恢复默认头像');
            lh_json_response(['success' => true, 'message' => '已恢复默认头像。', 'data' => ['avatar' => 'assets/avatar-default.svg']]);
        }

        case 'delete_bg': {
            $oldBg = '';
            lh_update('content', static function (array $current) use (&$oldBg): array {
                $oldBg = (string) ($current['bg_image'] ?? '');
                $current['bg_mode'] = 'default';
                $current['bg_image'] = '';
                $current['bg_updated_at'] = time();
                return $current;
            }, true, '重置前台背景');
            lh_cleanup_orphaned_content_media('backgrounds', $oldBg);
            lh_append_log('delete_bg', '重置前台背景为默认流动渐变');
            lh_json_response(['success' => true, 'message' => '已恢复默认背景。']);
        }

        case 'upload_post_cover': {
            $relPath = lh_save_single_upload($_FILES['cover'] ?? [], 'post_covers', 'cover', 8 * 1024 * 1024, true);
            lh_append_log('upload_post_cover', '上传帖子封面图');
            lh_json_response(['success' => true, 'message' => '封面图上传成功。', 'data' => ['url' => $relPath]]);
        }

        case 'upload_post_image': {
            $relPath = lh_save_single_upload($_FILES['image'] ?? [], 'post_images', 'pimg', 8 * 1024 * 1024, true);
            lh_append_log('upload_post_image', '上传帖子正文插图');
            lh_json_response(['success' => true, 'message' => '插图上传成功。', 'data' => ['url' => $relPath]]);
        }

        case 'save_post': {
            $id = $body['id'] ?? '';
            if (!is_string($id) || ($id !== '' && !preg_match('/^[a-zA-Z0-9_-]{1,120}$/D', $id))) {
                throw new InvalidArgumentException('文章 ID 无效。');
            }
            $title = lh_limit_str(trim((string) ($body['title'] ?? '')), 150);
            if ($title === '') {
                lh_json_response(['success' => false, 'message' => '帖子标题不能为空。'], 422);
            }
            $subtitle = lh_limit_str(trim((string) ($body['subtitle'] ?? '')), 250);
            $category = lh_limit_str(trim((string) ($body['category'] ?? '')), 40);
            $rawType = (string) ($body['post_type'] ?? 'article');
            $postType = in_array($rawType, ['article', 'moment', 'note'], true) ? $rawType : 'article';
            $rawFmt = (string) ($body['format'] ?? 'html');
            $format = in_array($rawFmt, ['markdown', 'html'], true) ? $rawFmt : 'html';
            $contentMd = $format === 'markdown' ? lh_markdown_source($body['content_md'] ?? '') : '';
            $rawContent = (string) ($body['content'] ?? '');
            $cleanContent = lh_sanitize_html($rawContent);
            $cover = trim((string) ($body['cover'] ?? '')) === '' ? '' : lh_safe_url((string) $body['cover'], true);
            $tags = lh_post_tags($body['tags'] ?? []);
            $published = !empty($body['published']);
            $pinned = !empty($body['pinned']);
            $novelMode = !empty($body['novel_mode']);
            $charsPerPage = max(300, min(10000, (int) ($body['chars_per_page'] ?? 1800)));
            $scheduledAt = trim((string) ($body['scheduled_at'] ?? ''));

            $savedPost = null;
            lh_update('posts', static function (array $posts) use (
                $id, $title, $subtitle, $category, $postType, $format, $contentMd, $cleanContent, $cover, $tags, $published,
                $pinned, $novelMode, $charsPerPage, $scheduledAt, &$savedPost
            ): array {
                $now = date('Y-m-d H:i:s');
                $foundIdx = -1;
                if ($id !== '') {
                    foreach ($posts as $idx => $p) {
                        if (is_array($p) && ($p['id'] ?? '') === $id) {
                            $foundIdx = $idx;
                            break;
                        }
                    }
                }
                $record = [
                    'id'             => $foundIdx >= 0 ? $id : ('post_' . bin2hex(random_bytes(6))),
                    'title'          => $title,
                    'subtitle'       => $subtitle,
                    'category'       => $category,
                    'post_type'      => $postType,
                    'format'         => $format,
                    'content_md'     => $contentMd,
                    'content'        => $cleanContent,
                    'cover'          => $cover,
                    'tags'           => $tags,
                    'published'      => $published,
                    'pinned'         => $pinned,
                    'novel_mode'     => $novelMode,
                    'chars_per_page' => $charsPerPage,
                    'scheduled_at'   => $scheduledAt,
                    'created_at'     => $foundIdx >= 0 ? (string) ($posts[$foundIdx]['created_at'] ?? $now) : $now,
                    'updated_at'     => $now,
                ];
                lh_check_post_size($record);
                if ($foundIdx >= 0) {
                    $posts[$foundIdx] = $record;
                } else {
                    array_unshift($posts, $record);
                }
                $savedPost = $record;
                return array_values($posts);
            }, true, '保存帖子');

            lh_append_log('save_post', '保存帖子：' . $title);
            lh_json_response(['success' => true, 'message' => '帖子已保存。', 'data' => $savedPost]);
        }

        case 'delete_post': {
            $id = (string) ($body['id'] ?? '');
            $removed = false;
            lh_update('posts', static function (array $posts) use ($id, &$removed): array {
                $next = [];
                foreach ($posts as $p) {
                    if (is_array($p) && ($p['id'] ?? '') === $id) {
                        $removed = true;
                        continue;
                    }
                    $next[] = $p;
                }
                return $next;
            }, true, '删除帖子');
            if (!$removed) {
                lh_json_response(['success' => false, 'message' => '未找到目标帖子。'], 404);
            }
            lh_append_log('delete_post', '删除帖子 ID：' . $id);
            lh_json_response(['success' => true, 'message' => '帖子已删除。']);
        }

        case 'toggle_pin': {
            $id = (string) ($body['id'] ?? '');
            $found = false;
            lh_update('posts', static function (array $posts) use ($id, &$found): array {
                foreach ($posts as &$p) {
                    if (is_array($p) && ($p['id'] ?? '') === $id) {
                        $p['pinned'] = empty($p['pinned']);
                        $found = true;
                        break;
                    }
                }
                return $posts;
            });
            if (!$found) {
                lh_json_response(['success' => false, 'message' => '帖子不存在。'], 404);
            }
            lh_json_response(['success' => true, 'message' => '置顶状态已更新。']);
        }

        case 'batch_update_posts_status': {
            $ids = array_map('strval', (array) ($body['ids'] ?? []));
            $published = !empty($body['published']);
            lh_update('posts', static function (array $posts) use ($ids, $published): array {
                foreach ($posts as &$p) {
                    if (is_array($p) && in_array((string) ($p['id'] ?? ''), $ids, true)) {
                        $p['published'] = $published;
                    }
                }
                return $posts;
            }, true, '批量修改帖子发布状态');
            lh_append_log('batch_posts', ($published ? '批量发布 ' : '批量设为草稿 ') . count($ids) . ' 篇帖子');
            lh_json_response(['success' => true, 'message' => '批量状态更新完成。']);
        }

        case 'batch_delete_posts': {
            $ids = array_map('strval', (array) ($body['ids'] ?? []));
            lh_update('posts', static function (array $posts) use ($ids): array {
                $next = [];
                foreach ($posts as $p) {
                    if (is_array($p) && in_array((string) ($p['id'] ?? ''), $ids, true)) {
                        continue;
                    }
                    $next[] = $p;
                }
                return $next;
            }, true, '批量删除帖子');
            lh_append_log('batch_delete_posts', '批量删除 ' . count($ids) . ' 篇帖子');
            lh_json_response(['success' => true, 'message' => '已批量删除所选帖子。']);
        }

        case 'mark_read': {
            $id = (string) ($body['id'] ?? '');
            lh_update('messages', static function (array $items) use ($id): array {
                foreach ($items as &$item) {
                    if (is_array($item) && ($item['id'] ?? '') === $id) {
                        $item['read'] = true;
                    }
                }
                return $items;
            });
            lh_json_response(['success' => true, 'message' => '已标记为已读。']);
        }

        case 'delete_message': {
            $id = (string) ($body['id'] ?? '');
            $oldImg = '';
            lh_update('messages', static function (array $items) use ($id, &$oldImg): array {
                $next = [];
                foreach ($items as $m) {
                    if (is_array($m) && ($m['id'] ?? '') === $id) {
                        $oldImg = (string) ($m['image'] ?? '');
                        continue;
                    }
                    $next[] = $m;
                }
                return $next;
            });
            if ($oldImg !== '') {
                lh_delete_private_upload($oldImg, 'msg_images');
                lh_delete_local_upload($oldImg, 'msg_images');
            }
            lh_append_log('delete_message', '删除联系消息：' . $id);
            lh_json_response(['success' => true, 'message' => '消息已删除。']);
        }

        case 'reply_message': {
            $id = (string) ($body['id'] ?? '');
            $replyText = lh_limit_str(trim((string) ($body['reply'] ?? '')), 2000);
            if ($replyText === '') {
                lh_json_response(['success' => false, 'message' => '回复内容不能为空。'], 422);
            }
            $sendEmail = !empty($body['send_email']);
            $publicReply = !empty($body['public_reply']);
            $targetContact = '';
            $targetFound = false;

            lh_update('messages', static function (array $items) use ($id, $replyText, $publicReply, &$targetContact, &$targetFound): array {
                foreach ($items as &$item) {
                    if (is_array($item) && ($item['id'] ?? '') === $id) {
                        $item['reply'] = $replyText;
                        $item['reply_time'] = date('Y-m-d H:i:s');
                        $item['read'] = true;
                        $item['public_reply'] = $publicReply;
                        $targetContact = (string) ($item['contact'] ?? '');
                        $targetFound = true;
                        break;
                    }
                }
                return $items;
            });
            if (!$targetFound) {
                lh_json_response(['success' => false, 'message' => '找不到该消息。'], 404);
            }

            $mailNote = '';
            if ($sendEmail && filter_var($targetContact, FILTER_VALIDATE_EMAIL)) {
                $smtp = LiquidSmtpClient::resolveConfig(lh_read('admin'));
                if (!empty($smtp['enabled']) && !empty($smtp['host']) && !empty($smtp['from_email'])) {
                    $client = new LiquidSmtpClient($smtp);
                    $content = lh_public_content();
                    $siteName = (string) ($content['site_name'] ?? 'LiquidHome');
                    $client->send($smtp['from_email'], $smtp['from_name'] ?: $siteName, $targetContact, '来自 ' . $siteName . ' 的消息回复', $replyText);
                    $mailNote = '，并已发送邮件通知';
                } else {
                    $mailNote = '（SMTP 未启用，未发邮件）';
                }
            }

            lh_append_log('reply_message', '回复消息 ' . $id . $mailNote);
            lh_json_response(['success' => true, 'message' => '回复已保存' . $mailNote . '。']);
        }

        case 'save_smtp': {
            $host = lh_limit_str(trim((string) ($body['host'] ?? '')), 120);
            $port = max(1, min(65535, (int) ($body['port'] ?? 465)));
            $encryption = in_array($body['encryption'] ?? 'ssl', ['ssl', 'tls', 'none'], true) ? $body['encryption'] : 'ssl';
            $username = lh_limit_str(trim((string) ($body['username'] ?? '')), 120);
            $password = (string) ($body['password'] ?? '');
            $fromName = lh_limit_str(trim((string) ($body['from_name'] ?? 'LiquidHome')), 80);
            $fromEmail = lh_limit_str(trim((string) ($body['from_email'] ?? '')), 120);
            $enabled = !empty($body['enabled']);

            lh_update('admin', static function (array $admin) use ($enabled, $host, $port, $encryption, $username, $password, $fromName, $fromEmail): array {
                $prevHost = (string) ($admin['smtp']['host'] ?? '');
                $prevUser = (string) ($admin['smtp']['username'] ?? '');
                $prevPass = (string) ($admin['smtp']['password'] ?? '');
                $sameEndpoint = ($host !== '' && strcasecmp($host, $prevHost) === 0 && strcasecmp($username, $prevUser) === 0);
                $admin['smtp'] = [
                    'enabled'    => $enabled,
                    'host'       => $host,
                    'port'       => $port,
                    'encryption' => $encryption,
                    'username'   => $username,
                    'password'   => $password !== '' ? $password : ($sameEndpoint ? $prevPass : ''),
                    'from_name'  => $fromName,
                    'from_email' => $fromEmail,
                ];
                return $admin;
            });
            lh_append_log('save_smtp', '更新 SMTP 邮件配置');
            lh_json_response(['success' => true, 'message' => 'SMTP 配置已保存。']);
        }

        case 'test_smtp': {
            $smtp = LiquidSmtpClient::resolveConfig(lh_read('admin'));
            if (empty($smtp['host'])) {
                lh_json_response(['success' => false, 'message' => '请先填写并保存 SMTP 服务器地址。'], 422);
            }
            $client = new LiquidSmtpClient($smtp);
            $testTo = trim((string) ($body['to'] ?? ''));
            if ($testTo !== '') {
                $client->send($smtp['from_email'] ?: $smtp['username'], $smtp['from_name'] ?: 'LiquidHome', $testTo, 'LiquidHome SMTP 测试邮件', "这是一封来自 LiquidHome 后台的测试邮件。\n发送时间：" . date('Y-m-d H:i:s'));
                lh_json_response(['success' => true, 'message' => '测试邮件已成功发送至 ' . $testTo]);
            } else {
                $client->testConnection();
                lh_json_response(['success' => true, 'message' => 'SMTP 服务器握手及登录认证测试通过！']);
            }
        }

        case 'export_backup': {
            $info = lh_export_backup(trim((string) ($body['note'] ?? '后台手动备份')));
            lh_append_log('export_backup', '导出整站数据备份：' . $info['filename']);
            lh_json_response(['success' => true, 'message' => '备份已生成。', 'data' => $info]);
        }

        case 'restore_backup': {
            if (!empty($_FILES['backup'])) {
                $bkErr = (int) ($_FILES['backup']['error'] ?? UPLOAD_ERR_NO_FILE);
                if (in_array($bkErr, [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true)) {
                    $limits = function_exists('lh_server_upload_limits') ? lh_server_upload_limits() : ['upload_max_raw' => ini_get('upload_max_filesize'), 'post_max_raw' => ini_get('post_max_size')];
                    lh_json_response([
                        'success' => false,
                        'message' => '上传的备份超过当前服务器 PHP 限制（upload_max_filesize=' . $limits['upload_max_raw'] . ', post_max_size=' . $limits['post_max_raw'] . '）。若备份大于 HTTP 上传上限，可直接将备份文件放入私有目录 storage/backups/backup_YYYYMMDD_HHMMSS_xxxxxxxx.json 后点击列表中的「恢复」完成服务端本地导入。',
                    ], 422);
                }
            }
            if (!empty($_FILES['backup']['tmp_name']) && is_uploaded_file((string) $_FILES['backup']['tmp_name'])) {
                $size = (int) ($_FILES['backup']['size'] ?? 0);
                if ($size <= 0 || $size > 100 * 1024 * 1024) {
                    lh_json_response(['success' => false, 'message' => '上传的备份文件体积无效或超过 100MB 网页上传限制（更大备份请放入 storage/backups/ 直接服务端恢复）。'], 422);
                }
                $raw = @file_get_contents((string) $_FILES['backup']['tmp_name']);
            } else {
                $file = basename((string) ($_POST['file'] ?? ''));
                if (!preg_match('/^backup_\d{8}_\d{6}_[a-f0-9]{8}\.json$/', $file)) {
                    lh_json_response(['success' => false, 'message' => '请选择备份文件或上传备份 JSON（大于 PHP 上传限制的备份可放入 storage/backups/ 后从下方列表直接恢复）。'], 422);
                }
                $raw = @file_get_contents(lh_backups_dir() . '/' . $file);
            }
            $bundle = json_decode((string) $raw);
            unset($raw);
            if (!$bundle instanceof stdClass) {
                lh_json_response(['success' => false, 'message' => '备份文件不是有效的 JSON。'], 422);
            }
            lh_restore_backup_array((array) $bundle);
            lh_append_log('restore_backup', '从整站备份恢复了数据');
            lh_json_response(['success' => true, 'message' => '备份已恢复，恢复前的数据已自动存入历史快照。']);
        }

        case 'delete_backup': {
            $file = basename((string) ($body['file'] ?? ''));
            if (!preg_match('/^backup_\d{8}_\d{6}_[a-f0-9]{8}\.json$/', $file)) {
                lh_json_response(['success' => false, 'message' => '文件名无效。'], 422);
            }
            $path = lh_backups_dir() . '/' . $file;
            if (is_file($path)) {
                @unlink($path);
            }
            lh_append_log('delete_backup', '删除备份文件：' . $file);
            lh_json_response(['success' => true, 'message' => '备份文件已删除。']);
        }

        case 'clear_operation_logs': {
            lh_update('operation_logs', static fn(): array => []);
            lh_append_log('clear_logs', '清空了历史操作日志');
            lh_json_response(['success' => true, 'message' => '操作日志已清空。']);
        }

        case 'change_password': {
            $oldPass = (string) ($body['old_password'] ?? '');
            $newPass = (string) ($body['new_password'] ?? '');
            $res = lh_change_password($oldPass, $newPass);
            lh_json_response($res, $res['success'] ? 200 : 422);
        }

        case 'save_vrc_secret': {
            $secret = trim((string) ($body['secret'] ?? ''));
            if ($secret !== '' && strlen($secret) < 32) {
                lh_json_response(['success' => false, 'message' => 'VRChat Bridge 密钥至少需要 32 个字符。'], 422);
            }
            lh_update('admin', static function (array $admin) use ($secret): array {
                $admin['vrc_ingest_secret'] = $secret;
                return $admin;
            });
            if ($secret === '') {
                // 清空密钥时同步清除遗留 VRChat 状态缓存，防止暴露旧世界与在线详情
                lh_update('vrc_status', static fn(): array => [
                    'configured'  => false,
                    'available'   => false,
                    'updated_at'  => '',
                    'ttl_seconds' => 20,
                    'profile'     => null,
                    'message'     => '',
                ]);
            }
            lh_append_log('save_vrc_secret', $secret === '' ? '清空了 VRChat Bridge 密钥并清除状态缓存' : '更新了 VRChat Bridge 密钥');
            lh_json_response(['success' => true, 'message' => 'VRChat Bridge 密钥设置已保存。']);
        }

        case 'vrc_pending_action': {
            $op = (string) ($body['op'] ?? '');
            $lowerFn = static fn(string $s): string => function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);
            if ($op === 'clear_alert') {
                lh_update('vrc_status', static function (array $prev): array {
                    if (is_array($prev['_alert_state'] ?? null)) {
                        $prev['_alert_state']['active'] = false;
                    }
                    return $prev;
                });
                lh_json_response(['success' => true, 'message' => '已清除告警提示。']);
            }
            if ($op === 'clear_ignored') {
                lh_update('vrc_status', static function (array $prev): array {
                    $prev['_ignored_friends'] = [];
                    return $prev;
                });
                lh_json_response(['success' => true, 'message' => '已重置忽略好友名单。']);
            }
            $names = [];
            foreach (array_slice((array) ($body['names'] ?? []), 0, 500) as $n) {
                $clean = lh_limit_str(trim((string) $n), 100);
                if ($clean !== '') {
                    $names[$lowerFn($clean)] = $clean;
                }
            }
            if (empty($names)) {
                lh_json_response(['success' => false, 'message' => '请至少选择一位好友。'], 422);
            }
            if ($op === 'import') {
                $score = (int) ($body['score'] ?? -1);
                if ($score < -1 || $score > 100) {
                    lh_json_response(['success' => false, 'message' => '好感度分数须在 -1 到 100 之间。'], 422);
                }
                $date = date('Y-m-d');
                $imported = 0;
                lh_update('favorability', static function (array $records) use ($names, $score, $date, $lowerFn, &$imported): array {
                    $map = [];
                    foreach ($records as $r) {
                        if (is_array($r) && !empty($r['username'])) {
                            $map[$lowerFn((string) $r['username'])] = $r;
                        }
                    }
                    foreach ($names as $k => $displayName) {
                        if (!isset($map[$k])) {
                            $map[$k] = ['username' => $displayName, 'score' => $score, 'update_date' => $date];
                            $imported++;
                        }
                    }
                    return array_values($map);
                }, true, '从 VRChat 待整理队列导入好感度');
                lh_update('vrc_status', static function (array $prev) use ($names, $lowerFn): array {
                    $nextPending = [];
                    foreach ((array) ($prev['_pending_friends'] ?? []) as $pf) {
                        if (is_array($pf) && !empty($pf['display_name']) && !isset($names[$lowerFn((string) $pf['display_name'])])) {
                            $nextPending[] = $pf;
                        }
                    }
                    $prev['_pending_friends'] = $nextPending;
                    return $prev;
                });
                lh_append_log('vrc_import_friends', '从 VRChat 新好友队列导入 ' . $imported . ' 位到好感度名单');
                lh_json_response(['success' => true, 'imported' => $imported, 'message' => '已导入 ' . $imported . ' 位好友到好感度名单。']);
            }
            if ($op === 'ignore') {
                lh_update('vrc_status', static function (array $prev) use ($names, $lowerFn): array {
                    $ignored = [];
                    foreach ((array) ($prev['_ignored_friends'] ?? []) as $ig) {
                        if (is_string($ig) && trim($ig) !== '') {
                            $ignored[$lowerFn(trim($ig))] = trim($ig);
                        }
                    }
                    foreach ($names as $k => $v) {
                        $ignored[$k] = $v;
                    }
                    $nextPending = [];
                    foreach ((array) ($prev['_pending_friends'] ?? []) as $pf) {
                        if (is_array($pf) && !empty($pf['display_name']) && !isset($names[$lowerFn((string) $pf['display_name'])])) {
                            $nextPending[] = $pf;
                        }
                    }
                    $prev['_ignored_friends'] = array_slice(array_values($ignored), 0, 2000);
                    $prev['_pending_friends'] = $nextPending;
                    return $prev;
                });
                lh_json_response(['success' => true, 'message' => '已忽略所选好友。']);
            }
            lh_json_response(['success' => false, 'message' => '不支持的操作类型。'], 400);
        }

        default:
            lh_json_response(['success' => false, 'message' => '未知的操作类型。'], 400);
    }
} catch (InvalidArgumentException $e) {
    lh_json_response(['success' => false, 'message' => $e->getMessage()], 422);
} catch (LhIncompleteRestore $e) {
    error_log('[LiquidHome API] ' . $e->getMessage());
    lh_json_response(['success' => false, 'message' => $e->getMessage()], 500);
} catch (Throwable $e) {
    error_log('[LiquidHome API] ' . $e->getMessage());
    lh_json_response(['success' => false, 'message' => '服务器处理请求时出错，请检查存储目录权限。'], 500);
}
