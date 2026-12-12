<?php
declare(strict_types=1);

/**
 * VRChat 本地桥接推送接收端（HMAC-SHA256 签名验证 + HTTP(S) URL 强制校验）
 */

require_once __DIR__ . '/../../app/bootstrap.php';
require_once LH_APP_DIR . '/vrc.php';
require_once LH_APP_DIR . '/smtp.php';

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    lh_json_response(['success' => false, 'message' => 'Method not allowed.'], 405);
}

$action = $_GET['action'] ?? 'status';
if (!is_string($action) || !in_array($action, ['status', 'sync_friends', 'alert', 'import_history'], true)) {
    lh_json_response(['success' => false, 'message' => 'Unsupported action.'], 400);
}

lh_rate_limit('vrc_ingest', 90, 60);

$secret = lh_vrc_secret();
if (strlen($secret) < 32) {
    lh_json_response(['success' => false, 'message' => 'VRChat bridge is not configured.'], 503);
}

$timestamp = (string) ($_SERVER['HTTP_X_VRC_TIMESTAMP'] ?? '');
$nonce = (string) ($_SERVER['HTTP_X_VRC_NONCE'] ?? '');
$signature = (string) ($_SERVER['HTTP_X_VRC_SIGNATURE'] ?? '');
$ts = (int) $timestamp;
if (!preg_match('/^[1-9][0-9]{0,10}$/D', $timestamp) || abs(time() - $ts) > 300
    || !preg_match('/^[a-f0-9]{32}$/D', $nonce) || !preg_match('/^[a-f0-9]{64}$/D', $signature)) {
    lh_json_response(['success' => false, 'message' => 'Invalid request signature.'], 401);
}

$maxBody = $action === 'sync_friends' ? 262144 : ($action === 'import_history' ? 65536 : 16384);
$contentLength = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
if ($contentLength <= 0 || $contentLength > $maxBody) {
    lh_json_response(['success' => false, 'message' => 'Invalid request size.'], 413);
}

$body = (string) @file_get_contents('php://input', false, null, 0, $maxBody + 1);
if ($body === '' || strlen($body) > $maxBody) {
    lh_json_response(['success' => false, 'message' => 'Invalid request size.'], 413);
}

$path = explode('?', (string) ($_SERVER['REQUEST_URI'] ?? ''), 2)[0];
$expected = hash_hmac('sha256', "LH-VRC-2\nPOST\n{$path}\n{$action}\n{$timestamp}\n{$nonce}\n" . $body, $secret);
if (!hash_equals($expected, $signature)) {
    lh_json_response(['success' => false, 'message' => 'Invalid request signature.'], 401);
}

$input = json_decode($body, true);
if (!is_array($input) || !str_starts_with(ltrim($body), '{')) {
    lh_json_response(['success' => false, 'message' => 'Invalid JSON payload.'], 400);
}

$replayKey = hash('sha256', $nonce);
$expiresAt = $ts + 300;
$lowerName = static fn(string $s): string => function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);

// 1. 好友待录入同步
if ($action === 'sync_friends') {
    $adminContent = lh_admin_content();
    $vrcSettings = is_array($adminContent['vrc_settings'] ?? null) ? $adminContent['vrc_settings'] : [];
    if (empty($vrcSettings['friend_sync_enabled'])) {
        lh_json_response(['success' => true, 'skipped' => true, 'message' => 'Friend sync disabled by admin.']);
    }

    $existingUsers = [];
    foreach (lh_read('favorability') as $rec) {
        if (is_array($rec) && !empty($rec['username'])) {
            $existingUsers[$lowerName(trim((string) $rec['username']))] = true;
        }
    }

    $incoming = [];
    foreach (array_slice((array) ($input['friends'] ?? []), 0, 1500) as $f) {
        if (!is_array($f)) {
            continue;
        }
        $name = lh_limit_str(trim((string) ($f['display_name'] ?? '')), 100);
        if ($name === '') {
            continue;
        }
        $incoming[$lowerName($name)] = [
            'display_name' => $name,
            'vrc_id'       => lh_limit_str(preg_replace('/[^a-zA-Z0-9_-]/', '', (string) ($f['id'] ?? '')) ?? '', 64),
        ];
    }

    try {
        $duplicate = false;
        $added = 0;
        $pendingCount = 0;
        lh_update('vrc_status', static function (array $prev) use ($replayKey, $expiresAt, $incoming, $existingUsers, $lowerName, &$duplicate, &$added, &$pendingCount): array {
            $now = time();
            if (!lh_vrc_claim_nonce($prev, $replayKey, $expiresAt, $now)) {
                $duplicate = true;
                return $prev;
            }

            $ignoredSet = [];
            foreach ((array) ($prev['_ignored_friends'] ?? []) as $ig) {
                if (is_string($ig) && trim($ig) !== '') {
                    $ignoredSet[$lowerName(trim($ig))] = true;
                }
            }
            $pendingMap = [];
            foreach ((array) ($prev['_pending_friends'] ?? []) as $pf) {
                if (!is_array($pf) || empty($pf['display_name'])) {
                    continue;
                }
                $k = $lowerName(trim((string) $pf['display_name']));
                if (!isset($existingUsers[$k]) && !isset($ignoredSet[$k])) {
                    $pendingMap[$k] = $pf;
                }
            }
            $nowIso = gmdate(DATE_ATOM);
            foreach ($incoming as $k => $row) {
                if (isset($existingUsers[$k]) || isset($ignoredSet[$k]) || isset($pendingMap[$k])) {
                    continue;
                }
                $pendingMap[$k] = [
                    'display_name' => $row['display_name'],
                    'vrc_id'       => $row['vrc_id'],
                    'seen_at'      => $nowIso,
                ];
                $added++;
            }
            $prev['_pending_friends'] = array_slice(array_values($pendingMap), 0, 500);
            $pendingCount = count($prev['_pending_friends']);
            return $prev;
        });
        if ($duplicate) {
            lh_json_response(['success' => false, 'message' => 'Replay request rejected.'], 409);
        }
        if ($added > 0) {
            lh_append_log('vrc_sync_friends', 'VRChat 云端监控同步新好友 ' . $added . ' 位（待后台整理）');
        }
        lh_json_response(['success' => true, 'added' => $added, 'pending_count' => $pendingCount]);
    } catch (Throwable $e) {
        lh_json_response(['success' => false, 'message' => 'Failed to store pending friends.'], 500);
    }
}

// 2. Cookie 失效 / 异常告警通知
if ($action === 'alert') {
    $type = strtolower(trim((string) ($input['type'] ?? 'sync_error')));
    if (!in_array($type, ['auth_expired', 'sync_error', 'recovered'], true)) {
        $type = 'sync_error';
    }
    $msg = lh_vrc_text($input['message'] ?? 'VRChat 监控同步异常，请检查运行日志或重新登录。', 240);

    $adminContent = lh_admin_content();
    $vrcSettings = is_array($adminContent['vrc_settings'] ?? null) ? $adminContent['vrc_settings'] : [];
    $shouldEmail = false;

    try {
        $duplicate = false;
        lh_update('vrc_status', static function (array $prev) use ($replayKey, $expiresAt, $type, $msg, $vrcSettings, &$duplicate, &$shouldEmail): array {
            $now = time();
            if (!lh_vrc_claim_nonce($prev, $replayKey, $expiresAt, $now)) {
                $duplicate = true;
                return $prev;
            }

            $alertState = is_array($prev['_alert_state'] ?? null) ? $prev['_alert_state'] : [];
            $lastSent = is_array($alertState['last_sent'] ?? null) ? $alertState['last_sent'] : [];
            if ($type === 'recovered') {
                $alertState['active'] = false;
                $alertState['type'] = 'recovered';
                $alertState['message'] = $msg;
                $alertState['at'] = gmdate(DATE_ATOM);
            } else {
                $alertState['active'] = true;
                $alertState['type'] = $type;
                $alertState['message'] = $msg;
                $alertState['at'] = gmdate(DATE_ATOM);
                $prevSent = (int) ($lastSent[$type] ?? 0);
                if (!empty($vrcSettings['alert_email_enabled']) && ($now - $prevSent) >= 43200) {
                    $shouldEmail = true;
                    $lastSent[$type] = $now;
                }
            }
            $alertState['last_sent'] = $lastSent;
            $prev['_alert_state'] = $alertState;
            return $prev;
        });
        if ($duplicate) {
            lh_json_response(['success' => false, 'message' => 'Replay request rejected.'], 409);
        }
    } catch (Throwable $e) {
        lh_json_response(['success' => false, 'message' => 'Failed to save alert state.'], 500);
    }

    $emailed = false;
    if ($shouldEmail) {
        try {
            $smtp = LiquidSmtpClient::resolveConfig(lh_read('admin'));
            $recipient = trim((string) ($vrcSettings['alert_email_to'] ?? ''));
            if ($recipient === '') {
                $recipient = trim((string) ($smtp['from_email'] ?: ($adminContent['contact']['email'] ?? '') ?: $smtp['username']));
            }
            if (!empty($smtp['enabled']) && !empty($smtp['host']) && filter_var($recipient, FILTER_VALIDATE_EMAIL)) {
                $siteName = (string) ($adminContent['site_name'] ?? 'LiquidHome');
                $subject = '[' . $siteName . '] VRChat 监控状态异常提醒';
                $mailBody = "你好，你的 {$siteName} VRChat 监控服务报告了异常：\n\n"
                    . "告警类型：{$type}\n"
                    . "详细说明：{$msg}\n"
                    . "触发时间：" . date('Y-m-d H:i:s') . "\n\n"
                    . "若为 Cookie 登录态失效（auth_expired），请在 1Panel 容器终端执行：\n"
                    . "python bridge.py login\n"
                    . "重新完成登录后即可自动恢复同步（同一类型告警每 12 小时最多邮件提醒一次）。";
                $client = new LiquidSmtpClient($smtp);
                $client->send($smtp['from_email'] ?: $smtp['username'], $smtp['from_name'] ?: $siteName, $recipient, $subject, $mailBody);
                $emailed = true;
            }
        } catch (Throwable $mailErr) {
            error_log('[LiquidHome VRC Alert Mail] ' . $mailErr->getMessage());
        }
    }

    lh_append_log('vrc_alert_' . $type, $msg . ($emailed ? '（已发送提醒邮件）' : ''));
    lh_json_response(['success' => true, 'emailed' => $emailed]);
}

// 2.5 历史热力图与世界足迹导入（如从 VRCX 本地数据库补导）
if ($action === 'import_history') {
    $mode = strtolower(trim((string) ($input['mode'] ?? 'merge'))) === 'replace' ? 'replace' : 'merge';
    $now = time();
    $minTs = $now - 90 * 86400;
    $maxTs = $now + 86400;

    $incomingDays = [];
    if (is_array($input['daily_history'] ?? null)) {
        foreach ($input['daily_history'] as $day => $sec) {
            if (!is_string($day) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $day)) {
                continue;
            }
            $ts = strtotime($day . ' 12:00:00');
            if ($ts === false || $ts < $minTs || $ts > $maxTs) {
                continue;
            }
            if (!is_int($sec) && !is_float($sec) && !is_numeric($sec)) {
                continue;
            }
            $val = max(0, min(86400, (int) $sec));
            if ($val > 0) {
                $incomingDays[$day] = $val;
            }
        }
    }

    $incomingWorlds = [];
    if (is_array($input['world_stats'] ?? null)) {
        foreach ($input['world_stats'] as $wName => $row) {
            if (count($incomingWorlds) >= 50) {
                break;
            }
            if (!is_string($wName) || !is_array($row)) {
                continue;
            }
            $cleanName = lh_vrc_text($wName, 120);
            if ($cleanName === '') {
                continue;
            }
            $visits = max(1, min(100000, (int) ($row['visits'] ?? 1)));
            $seconds = max(0, min(86400000, (int) ($row['seconds'] ?? 0)));
            $incomingWorlds[$cleanName] = [
                'visits'  => $visits,
                'seconds' => $seconds,
            ];
        }
    }

    try {
        $duplicate = false;
        $daysTotal = 0;
        $worldsTotal = 0;
        lh_update('vrc_status', static function (array $prev) use ($replayKey, $expiresAt, $mode, $incomingDays, $incomingWorlds, $now, &$duplicate, &$daysTotal, &$worldsTotal): array {
            if (!lh_vrc_claim_nonce($prev, $replayKey, $expiresAt, time())) {
                $duplicate = true;
                return $prev;
            }

            $todayKey = date('Y-m-d', $now);
            $prevHist = is_array($prev['daily_history'] ?? null) ? $prev['daily_history'] : [];
            if ($mode === 'replace') {
                $hist = $incomingDays;
                if (isset($prevHist[$todayKey]) && (int) $prevHist[$todayKey] > (int) ($hist[$todayKey] ?? 0)) {
                    $hist[$todayKey] = (int) $prevHist[$todayKey];
                }
            } else {
                $hist = $prevHist;
                foreach ($incomingDays as $day => $sec) {
                    $hist[$day] = max((int) ($hist[$day] ?? 0), $sec);
                }
            }
            ksort($hist);
            if (count($hist) > 60) {
                $hist = array_slice($hist, -60, null, true);
            }

            $prevWorlds = lh_vrc_filtered_world_stats($prev);
            if ($mode === 'replace') {
                $worldStats = $incomingWorlds;
            } else {
                $worldStats = $prevWorlds;
                foreach ($incomingWorlds as $wName => $row) {
                    $old = is_array($worldStats[$wName] ?? null) ? $worldStats[$wName] : ['visits' => 0, 'seconds' => 0];
                    $worldStats[$wName] = [
                        'visits'  => max((int) ($old['visits'] ?? 0), (int) $row['visits']),
                        'seconds' => max((int) ($old['seconds'] ?? 0), (int) $row['seconds']),
                    ];
                }
            }
            if (count($worldStats) > 30) {
                uasort($worldStats, static fn(array $a, array $b): int => (((int) ($b['seconds'] ?? 0)) <=> ((int) ($a['seconds'] ?? 0))) ?: (((int) ($b['visits'] ?? 0)) <=> ((int) ($a['visits'] ?? 0))));
                $worldStats = array_slice($worldStats, 0, 30, true);
            }

            $daysTotal = count($hist);
            $worldsTotal = count($worldStats);

            if (!isset($prev['configured'])) {
                $prev['configured'] = true;
            }
            if (isset($prev['profile']) && is_array($prev['profile']) && isset($hist[$todayKey])) {
                $prev['profile']['today_seconds'] = $mode === 'replace'
                    ? (int) $hist[$todayKey]
                    : max((int) ($prev['profile']['today_seconds'] ?? 0), (int) $hist[$todayKey]);
            }
            $prev['daily_history'] = $hist;
            $prev['world_stats'] = $worldStats;
            $prev['_world_stats_policy'] = 2;
            return $prev;
        });

        if ($duplicate) {
            lh_json_response(['success' => false, 'message' => 'Replay request rejected.'], 409);
        }
        lh_append_log(
            'vrc_import_history',
            sprintf('导入 VRChat 历史足迹（模式=%s，%d 天时长，%d 个世界）', $mode, count($incomingDays), count($incomingWorlds))
        );
        lh_json_response([
            'success'         => true,
            'mode'            => $mode,
            'days_imported'   => count($incomingDays),
            'worlds_imported' => count($incomingWorlds),
            'days_total'      => $daysTotal,
            'worlds_total'    => $worldsTotal,
        ]);
    } catch (Throwable $e) {
        lh_json_response(['success' => false, 'message' => 'Failed to import history.'], 500);
    }
}

// 3. 标准实时状态推送
$status = strtolower(trim((string) ($input['status'] ?? 'offline')));
if (!in_array($status, ['active', 'join me', 'ask me', 'busy', 'offline'], true)) {
    $status = 'offline';
}

$instancePrivacy = strtolower(trim((string) ($input['instance_privacy'] ?? '')));
if (!in_array($instancePrivacy, ['public', 'group_public', 'friends_plus', 'friends', 'invite_plus', 'invite', 'private', 'offline', ''], true)) {
    $instancePrivacy = '';
}

$displayName = lh_vrc_text($input['display_name'] ?? 'VRChat User', 80);
$description = lh_vrc_text($input['status_description'] ?? '', 180);
$worldLabel  = lh_vrc_is_public_world($instancePrivacy) ? lh_vrc_text($input['world_label'] ?? '', 120) : '';
$bio         = lh_vrc_text($input['bio'] ?? '', 1200);
$pronouns    = lh_vrc_text($input['pronouns'] ?? '', 60);
$joinedDate  = lh_vrc_text($input['joined_date'] ?? '', 30);

$avatarRaw = trim((string) ($input['avatar_url'] ?? ''));
$coverRaw  = trim((string) ($input['cover_url'] ?? ''));
$avatarUrl = $avatarRaw === '' ? '' : lh_safe_url($avatarRaw, false);
$coverUrl  = $coverRaw === '' ? '' : lh_safe_url($coverRaw, false);
if (($avatarRaw !== '' && $avatarUrl === '') || ($coverRaw !== '' && $coverUrl === '')) {
    lh_json_response(['success' => false, 'message' => 'Invalid avatar or cover URL.'], 422);
}

$badges = [];
foreach ((array) ($input['badges'] ?? []) as $badge) {
    if (!is_array($badge) || count($badges) >= 6) {
        break;
    }
    $name = lh_vrc_text($badge['name'] ?? '', 60);
    $image = lh_safe_url((string) ($badge['image'] ?? ''), false);
    if ($name !== '' && $image !== '') {
        $badges[] = ['name' => $name, 'image' => $image];
    }
}

$groups = [];
foreach ((array) ($input['groups'] ?? []) as $group) {
    if (!is_array($group) || count($groups) >= 4) {
        break;
    }
    $name = lh_vrc_text($group['name'] ?? '', 60);
    $icon = lh_safe_url((string) ($group['icon'] ?? ''), false);
    if ($name !== '' && $icon !== '') {
        $groups[] = ['name' => $name, 'icon' => $icon];
    }
}

$ttl = (int) ($input['ttl_seconds'] ?? 20);
if ($ttl < 10 || $ttl > 86400) {
    $ttl = 20;
}

$gapLimit = max(600, min(3600, (int) ($input['poll_interval_seconds'] ?? 120)) * 2);
$previousDay = is_array($input['previous_day'] ?? null) ? $input['previous_day'] : [];
$todaySeconds = max(0, min(86400, (int) ($input['today_seconds'] ?? 0)));
$cache = [
    'configured'      => true,
    'available'       => true,
    'updated_at'      => gmdate(DATE_ATOM),
    'next_refresh_at' => '',
    'ttl_seconds'     => $ttl,
    'profile'         => [
        'display_name'       => $displayName !== '' ? $displayName : 'VRChat User',
        'status'             => $status,
        'instance_privacy'   => $instancePrivacy,
        'status_description' => $description,
        'avatar_url'         => $avatarUrl,
        'bio'                => $bio,
        'pronouns'           => $pronouns,
        'cover_url'          => $coverUrl,
        'joined_date'        => $joinedDate,
        'badges'             => $badges,
        'groups'             => $groups,
        'world_label'        => $worldLabel,
        'session_seconds'    => max(0, min(864000, (int) ($input['session_seconds'] ?? 0))),
        'today_seconds'      => $todaySeconds,
    ],
    'message' => '',
];

try {
    $duplicate = false;
    lh_update('vrc_status', static function (array $prev) use ($cache, $replayKey, $expiresAt, $status, $worldLabel, $todaySeconds, $gapLimit, $previousDay, &$duplicate): array {
        $now = time();
        if (!lh_vrc_claim_nonce($prev, $replayKey, $expiresAt, $now)) {
            $duplicate = true;
            return $prev;
        }

        // 近 60 天每日在线时长历史（并与重启/导入后的今日累计联动）
        $hist = is_array($prev['daily_history'] ?? null) ? $prev['daily_history'] : [];
        $todayKey = date('Y-m-d', $now);
        $prevTime = !empty($prev['updated_at']) ? (int) strtotime((string) $prev['updated_at']) : 0;
        $prevUpdatedDay = $prevTime > 0 ? date('Y-m-d', $prevTime) : '';
        $rawBridge = is_array($prev['_raw_bridge_today'] ?? null) ? $prev['_raw_bridge_today'] : null;
        $yesterday = date('Y-m-d', strtotime('yesterday', $now));
        $closedDay = $prev['_bridge_closed_day'] ?? '';
        $closingDelta = 0;
        if (($previousDay['date'] ?? '') === $yesterday && $closedDay !== $yesterday) {
            $closingDelta = max(0, min($gapLimit, (int) ($previousDay['delta'] ?? 0)));
            $hist[$yesterday] = min(86400, max((int) ($hist[$yesterday] ?? 0) + $closingDelta, (int) ($previousDay['seconds'] ?? 0)));
            $closedDay = $yesterday;
        }
        if ($rawBridge !== null && (string) ($rawBridge['date'] ?? '') === $todayKey) {
            $prevRaw = max(0, (int) ($rawBridge['seconds'] ?? 0));
            $liveDelta = $todaySeconds >= $prevRaw ? min($gapLimit, $todaySeconds - $prevRaw) : min($gapLimit, $todaySeconds);
        } elseif ($rawBridge !== null) {
            $liveDelta = min($gapLimit, $todaySeconds);
        } else {
            $liveDelta = ($status !== 'offline' && $prevUpdatedDay === $todayKey && $prevTime > 0 && $now >= $prevTime)
                ? min($gapLimit, $now - $prevTime)
                : 0;
        }
        $effectiveToday = min(86400, max((int) ($hist[$todayKey] ?? 0) + $liveDelta, $todaySeconds));
        $hist[$todayKey] = $effectiveToday;
        ksort($hist);
        if (count($hist) > 60) {
            $hist = array_slice($hist, -60, null, true);
        }

        // 仅统计公开世界足迹，私密/邀请/仅好友房绝不落入公开排行
        $worldStats = lh_vrc_filtered_world_stats($prev);
        $isPublicRoom = $status !== 'offline' && $worldLabel !== '';
        if ($isPublicRoom) {
            $delta = ($prevTime > 0 && $now >= $prevTime) ? min($gapLimit, $now - $prevTime) : 0;
            $prevWorld = is_array($prev['profile'] ?? null) ? (string) ($prev['profile']['world_label'] ?? '') : '';
            $entry = is_array($worldStats[$worldLabel] ?? null) ? $worldStats[$worldLabel] : ['visits' => 0, 'seconds' => 0];
            if ($prevWorld !== $worldLabel || $entry['visits'] === 0) {
                $entry['visits'] = (int) $entry['visits'] + 1;
            }
            $entry['seconds'] = (int) $entry['seconds'] + $delta;
            $worldStats[$worldLabel] = $entry;
            if (count($worldStats) > 30) {
                uasort($worldStats, static fn(array $a, array $b): int => ((int) ($b['seconds'] ?? 0)) <=> ((int) ($a['seconds'] ?? 0)));
                $worldStats = array_slice($worldStats, 0, 30, true);
            }
        }

        $next = $cache;
        $next['profile']['today_seconds'] = $effectiveToday;
        $next['_bridge_closed_day'] = $closedDay;
        $next['_raw_bridge_today'] = ['date' => $todayKey, 'seconds' => $todaySeconds];
        $next['_recent_sigs'] = $prev['_recent_sigs'];
        $next['daily_history'] = $hist;
        $next['world_stats'] = $worldStats;
        $next['_world_stats_policy'] = 2;
        if (isset($prev['_pending_friends'])) {
            $next['_pending_friends'] = $prev['_pending_friends'];
        }
        if (isset($prev['_ignored_friends'])) {
            $next['_ignored_friends'] = $prev['_ignored_friends'];
        }
        if (isset($prev['_alert_state'])) {
            $alertState = $prev['_alert_state'];
            if (!empty($alertState['active'])) {
                $alertState['active'] = false;
                $alertState['type'] = 'recovered';
                $alertState['message'] = '监控状态推送已恢复正常';
                $alertState['at'] = gmdate(DATE_ATOM);
            }
            $next['_alert_state'] = $alertState;
        }
        return $next;
    });
    if ($duplicate) {
        lh_json_response(['success' => false, 'message' => 'Replay request rejected.'], 409);
    }
    $content = lh_admin_content();
    lh_json_response(['success' => true, 'friend_sync_enabled' => !empty($content['vrc_settings']['friend_sync_enabled'])]);
} catch (Throwable $e) {
    lh_json_response(['success' => false, 'message' => 'VRChat status cache is not writable.'], 500);
}
