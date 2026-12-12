<?php
declare(strict_types=1);

/**
 * VRChat 状态投影与签名验证辅助函数
 */

function lh_vrc_secret(): string
{
    $path = trim((string) (getenv('VRC_INGEST_CONFIG') ?: ''));
    if ($path !== '' && is_file($path)) {
        $config = require $path;
        if (is_array($config) && !empty($config['secret']) && is_string($config['secret'])) {
            return $config['secret'];
        }
    }
    $envSecret = trim((string) (getenv('VRC_INGEST_SECRET') ?: ''));
    if ($envSecret !== '') {
        return $envSecret;
    }
    // 也允许管理员在后台配置写入 storage/admin.json
    try {
        $admin = lh_read('admin');
        $stored = trim((string) ($admin['vrc_ingest_secret'] ?? ''));
        if ($stored !== '') {
            return $stored;
        }
    } catch (Throwable $e) {
    }
    return '';
}

function lh_vrc_text($value, int $limit): string
{
    if (!is_string($value)) {
        return '';
    }
    $clean = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $value) ?? '';
    return lh_limit_str(trim($clean), $limit);
}

function lh_vrc_image($value): string
{
    if (!is_string($value)) {
        return '';
    }
    return lh_safe_url($value, true);
}

function lh_vrc_seconds($value, int $limit): ?int
{
    if (!is_int($value) && !is_float($value)) {
        return null;
    }
    if (!is_finite((float) $value)) {
        return null;
    }
    return max(0, min($limit, (int) $value));
}

function lh_vrc_is_public_world(string $privacy): bool
{
    return in_array($privacy, ['public', 'group_public'], true);
}

function lh_vrc_filtered_world_stats(array $cache): array
{
    // Legacy aggregates lack the privacy classification of individual visits.
    return ($cache['_world_stats_policy'] ?? null) === 2 && is_array($cache['world_stats'] ?? null)
        ? $cache['world_stats']
        : [];
}

function lh_vrc_claim_nonce(array &$cache, string $key, int $expiresAt, int $now): bool
{
    $recent = is_array($cache['_recent_sigs'] ?? null) ? $cache['_recent_sigs'] : [];
    $recent = array_filter($recent, static fn($expiry): bool => is_int($expiry) && $expiry >= $now);
    if ($expiresAt < $now || isset($recent[$key])) {
        return false;
    }
    $recent[$key] = $expiresAt;
    $cache['_recent_sigs'] = $recent;
    return true;
}

function lh_vrc_public_status(array $cache, ?int $now = null, ?array $vrcSettings = null): array
{
    $now = $now ?? time();
    $defaults = function_exists('lh_default_vrc_settings') ? lh_default_vrc_settings() : [
        'stealth_mode' => false, 'show_world' => true, 'hide_private_world' => true,
        'private_world_label' => '私密空间', 'show_status_desc' => true, 'show_duration' => true,
        'show_heatmap' => true, 'show_profile_card' => true, 'join_me_glow' => true,
    ];
    $settings = array_merge($defaults, is_array($vrcSettings) ? $vrcSettings : []);
    $stealth = !empty($settings['stealth_mode']);

    $configured = ($cache['configured'] ?? false) === true;
    $source = $configured && is_array($cache['profile'] ?? null) ? $cache['profile'] : null;
    $ttl = lh_vrc_seconds($cache['ttl_seconds'] ?? 20, 86400) ?? 20;
    if ($ttl < 10) {
        $ttl = 20;
    }
    $staleAfter = min(86400, max(60, $ttl * 3));
    $poll = max(10, min(30, (int) floor($ttl / 2)));

    $updatedAt = lh_vrc_text($cache['updated_at'] ?? '', 50);
    $updated = preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/', $updatedAt) ? strtotime($updatedAt) : false;
    $age = $updated !== false && $updated > 0 && $updated <= $now + 5 ? max(0, $now - $updated) : null;
    $syncState = ($age === null || $age > $staleAfter) ? 'stale' : ($age > $ttl ? 'delayed' : 'fresh');
    if ($source === null) {
        $syncState = $configured ? 'unavailable' : 'unconfigured';
    } elseif ($stealth) {
        $syncState = 'fresh';
    }

    $showWorld = !empty($settings['show_world']);
    $hidePrivate = !empty($settings['hide_private_world']);
    $privateLabel = lh_vrc_text((string) ($settings['private_world_label'] ?? '私密空间'), 40) ?: '私密空间';
    $showDesc = !empty($settings['show_status_desc']);
    $showDuration = !empty($settings['show_duration']);
    $showHeatmap = !$stealth && !empty($settings['show_heatmap']);
    $showProfileCard = !empty($settings['show_profile_card']);
    $joinMeGlow = !empty($settings['join_me_glow']);

    $profile = null;
    if ($source !== null) {
        $status = $stealth ? 'offline' : (is_string($source['status'] ?? null) ? strtolower(trim($source['status'])) : 'unknown');
        if (!in_array($status, ['active', 'join me', 'ask me', 'busy', 'offline'], true)) {
            $status = 'unknown';
        }
        $profile = ['status' => $status];
        $profile['display_name'] = lh_vrc_text($source['display_name'] ?? '', 80);
        if ($showProfileCard) {
            foreach (['bio' => 1200, 'pronouns' => 60, 'joined_date' => 30] as $field => $limit) {
                $profile[$field] = lh_vrc_text($source[$field] ?? '', $limit);
            }
            foreach (['avatar_url', 'cover_url'] as $field) {
                $profile[$field] = lh_vrc_image($source[$field] ?? '');
            }
            foreach (['badges' => ['image', 6], 'groups' => ['icon', 4]] as $field => $options) {
                $profile[$field] = [];
                $items = is_array($source[$field] ?? null) ? $source[$field] : [];
                foreach ($items as $item) {
                    if (count($profile[$field]) >= $options[1]) {
                        break;
                    }
                    if (!is_array($item)) {
                        continue;
                    }
                    $name = lh_vrc_text($item['name'] ?? '', 60);
                    $image = lh_vrc_image($item[$options[0]] ?? '');
                    if ($name !== '' && $image !== '') {
                        $profile[$field][] = ['name' => $name, $options[0] => $image];
                    }
                }
            }
        } else {
            $profile['bio'] = '';
            $profile['pronouns'] = '';
            $profile['joined_date'] = '';
            $profile['avatar_url'] = lh_vrc_image($source['avatar_url'] ?? '');
            $profile['cover_url'] = '';
            $profile['badges'] = [];
            $profile['groups'] = [];
        }

        $live = !$stealth && $status !== 'offline' && $status !== 'unknown' && $syncState !== 'stale';
        $privacy = strtolower(trim((string) ($source['instance_privacy'] ?? '')));
        if (!$live || !$showWorld) {
            $profile['world_label'] = '';
        } elseif (lh_vrc_is_public_world($privacy)) {
            $profile['world_label'] = lh_vrc_text($source['world_label'] ?? '', 120);
        } else {
            $profile['world_label'] = $hidePrivate ? $privateLabel : '';
        }

        $profile['status_description'] = ($live && $showDesc) ? lh_vrc_text($source['status_description'] ?? '', 180) : '';
        $profile['session_seconds'] = ($live && $showDuration) ? lh_vrc_seconds($source['session_seconds'] ?? null, 864000) : null;
        if (!$stealth && $showDuration) {
            $rawToday = lh_vrc_seconds($source['today_seconds'] ?? null, 86400);
            $todayHistKey = date('Y-m-d', $now);
            if (($cache['_raw_bridge_today']['date'] ?? $todayHistKey) !== $todayHistKey) {
                $rawToday = 0;
            }
            $todayHist = max(0, min(86400, (int) ($cache['daily_history'][$todayHistKey] ?? 0)));
            $profile['today_seconds'] = ($rawToday === null && $todayHist === 0) ? null : max((int) ($rawToday ?? 0), $todayHist);
        } else {
            $profile['today_seconds'] = null;
        }
    }

    $heatmap = [];
    $weekSeconds = 0;
    $topWorlds = [];
    if ($configured && $showHeatmap) {
        $rawHist = is_array($cache['daily_history'] ?? null) ? $cache['daily_history'] : [];
        for ($d = 29; $d >= 0; $d--) {
            $dayKey = date('Y-m-d', $now - $d * 86400);
            $sec = max(0, min(86400, (int) ($rawHist[$dayKey] ?? 0)));
            $heatmap[] = ['date' => $dayKey, 'seconds' => $sec];
            if ($d < 7) {
                $weekSeconds += $sec;
            }
        }
        $rawWorlds = lh_vrc_filtered_world_stats($cache);
        $worldRows = [];
        foreach ($rawWorlds as $wName => $stat) {
            if (!is_string($wName) || !is_array($stat)) {
                continue;
            }
            $cleanName = lh_vrc_text($wName, 120);
            if ($cleanName === '') {
                continue;
            }
            $worldRows[] = [
                'name'    => $cleanName,
                'visits'  => max(1, (int) ($stat['visits'] ?? 1)),
                'seconds' => max(0, (int) ($stat['seconds'] ?? 0)),
            ];
        }
        usort($worldRows, static fn(array $a, array $b): int => ($b['seconds'] <=> $a['seconds']) ?: ($b['visits'] <=> $a['visits']));
        $topWorlds = array_slice($worldRows, 0, 3);
    }

    $messages = [
        'fresh'        => '',
        'delayed'      => '状态同步稍有延迟',
        'stale'        => '同步已中断，当前状态待确认',
        'unavailable'  => '暂时没有可用状态',
        'unconfigured' => 'VRChat 状态尚未配置',
    ];

    return [
        'configured'            => $configured,
        'available'             => $profile !== null,
        'updated_at'            => !$stealth && $updated !== false ? $updatedAt : '',
        'server_time'           => gmdate(DATE_ATOM, $now),
        'age_seconds'           => $stealth ? 0 : $age,
        'ttl_seconds'           => $ttl,
        'stale_after_seconds'   => $staleAfter,
        'refresh_after_seconds' => $poll,
        'next_refresh_at'       => gmdate(DATE_ATOM, $now + $poll),
        'sync_state'            => $syncState,
        'stale'                 => $syncState === 'stale',
        'profile'               => $profile,
        'heatmap'               => $heatmap,
        'week_seconds'          => $weekSeconds,
        'top_worlds'            => $topWorlds,
        'display'               => [
            'show_world'        => $showWorld,
            'show_status_desc'  => $showDesc,
            'show_duration'     => $showDuration,
            'show_heatmap'      => $showHeatmap,
            'show_profile_card' => $showProfileCard,
            'join_me_glow'      => $joinMeGlow,
        ],
        'message'               => $messages[$syncState],
    ];
}
