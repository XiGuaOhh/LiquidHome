<?php
declare(strict_types=1);

require_once __DIR__ . '/photos.php';

/**
 * 站点内容、帖子、访客统计、操作日志与安全备份模块
 */

function lh_fav_key(string $username): string
{
    return function_exists('mb_strtolower') ? mb_strtolower($username, 'UTF-8') : strtolower($username);
}

function lh_fav_username(mixed $value): string
{
    $name = is_scalar($value) ? trim((string) $value) : '';
    if (lh_strlen($name) > 100) {
        throw new InvalidArgumentException('好感度用户名不得超过 100 个字符。');
    }
    return $name;
}

// 配置对象按字段补默认值。列表（包括空列表）必须整体采用用户的值。
function lh_merge_content_defaults(array $defaults, array $stored): array
{
    foreach ($stored as $key => $value) {
        $base = $defaults[$key] ?? null;
        $defaults[$key] = is_array($base) && !array_is_list($base) && is_array($value)
            ? lh_merge_content_defaults($base, $value)
            : $value;
    }
    return $defaults;
}

function lh_default_favorability_rules(): array
{
    return [
        'tiers' => [
            ['min' => 90, 'label' => '特别在意', 'message' => '特别珍视的挚友！'],
            ['min' => 80, 'label' => '关系很好', 'message' => '关系很好的朋友，相处时留下了许多开心回忆'],
            ['min' => 70, 'label' => '相处愉快', 'message' => '会认真记住名字的好朋友'],
            ['min' => 60, 'label' => '颇有好感', 'message' => '熟悉感正在一点点累积'],
            ['min' => 40, 'label' => '普通朋友', 'message' => '认识的普通朋友'],
            ['min' => 0,  'label' => '慢慢了解', 'message' => '还在慢慢了解与熟悉中'],
        ],
        'unknown_label'     => '未知',
        'unknown_message'   => '暂未公开具体好感度数值',
        'not_found_title'   => '没有找到记录',
        'not_found_message' => '这个名字暂时不在公开名单中，可能尚未录入或同步。',
    ];
}

function lh_sanitize_favorability_rules(array $raw): array
{
    $defaults = lh_default_favorability_rules();
    $tiersMap = [];
    if (isset($raw['tiers']) && is_array($raw['tiers'])) {
        foreach (array_slice($raw['tiers'], 0, 12) as $tier) {
            if (!is_array($tier)) {
                continue;
            }
            $minRaw = $tier['min'] ?? null;
            if (is_int($minRaw)) {
                $min = $minRaw;
            } elseif (is_string($minRaw) && preg_match('/^\d+$/', trim($minRaw))) {
                $min = (int) trim($minRaw);
            } else {
                continue;
            }
            if ($min < 0 || $min > 100) {
                continue;
            }
            $label = lh_limit_str(trim((string) ($tier['label'] ?? '')), 30);
            $message = lh_limit_str(trim((string) ($tier['message'] ?? '')), 200);
            if ($label === '' && $message === '') {
                continue;
            }
            $tiersMap[$min] = [
                'min'     => $min,
                'label'   => $label !== '' ? $label : ($min . '分以上'),
                'message' => $message,
            ];
        }
    }
    if (empty($tiersMap)) {
        $tiers = $defaults['tiers'];
    } else {
        krsort($tiersMap, SORT_NUMERIC);
        $tiers = array_values($tiersMap);
    }
    $unkLabel = lh_limit_str(trim((string) ($raw['unknown_label'] ?? '')), 30);
    $unkMsg = lh_limit_str(trim((string) ($raw['unknown_message'] ?? '')), 200);
    $nfTitle = lh_limit_str(trim((string) ($raw['not_found_title'] ?? '')), 40);
    $nfMsg = lh_limit_str(trim((string) ($raw['not_found_message'] ?? '')), 200);
    return [
        'tiers'             => $tiers,
        'unknown_label'     => $unkLabel !== '' ? $unkLabel : $defaults['unknown_label'],
        'unknown_message'   => $unkMsg !== '' ? $unkMsg : $defaults['unknown_message'],
        'not_found_title'   => $nfTitle !== '' ? $nfTitle : $defaults['not_found_title'],
        'not_found_message' => $nfMsg !== '' ? $nfMsg : $defaults['not_found_message'],
    ];
}

function lh_default_vrc_settings(): array
{
    return [
        'stealth_mode'        => false,
        'show_world'          => true,
        'hide_private_world'  => true,
        'private_world_label' => '私密空间',
        'show_status_desc'    => true,
        'show_duration'       => true,
        'show_heatmap'        => true,
        'show_profile_card'   => true,
        'join_me_glow'        => true,
        'friend_sync_enabled' => false,
        'alert_email_enabled' => false,
        'alert_email_to'      => '',
    ];
}

function lh_sanitize_vrc_settings(array $raw): array
{
    $def = lh_default_vrc_settings();
    $boolKeys = [
        'stealth_mode', 'show_world', 'hide_private_world', 'show_status_desc',
        'show_duration', 'show_heatmap', 'show_profile_card', 'join_me_glow',
        'friend_sync_enabled', 'alert_email_enabled',
    ];
    $out = $def;
    foreach ($boolKeys as $k) {
        if (array_key_exists($k, $raw)) {
            $out[$k] = !empty($raw[$k]);
        }
    }
    if (isset($raw['private_world_label'])) {
        $lbl = lh_limit_str(trim((string) $raw['private_world_label']), 40);
        $out['private_world_label'] = $lbl !== '' ? $lbl : $def['private_world_label'];
    }
    if (isset($raw['alert_email_to'])) {
        $mail = trim((string) $raw['alert_email_to']);
        $out['alert_email_to'] = ($mail !== '' && filter_var($mail, FILTER_VALIDATE_EMAIL)) ? lh_limit_str($mail, 120) : '';
    }
    return $out;
}

function lh_theme_presets(): array
{
    return ['liquid-glass', 'sakura-milk', 'ocean-breeze', 'minimal-paper', 'matcha-forest', 'cyber-aurora'];
}

function lh_sanitize_theme_preset($value): string
{
    $v = strtolower(trim((string) $value));
    return in_array($v, lh_theme_presets(), true) ? $v : 'liquid-glass';
}

function lh_default_home_layout(): array
{
    return [
        ['id' => 'about',   'enabled' => true,  'span' => 2, 'title' => '关于我'],
        ['id' => 'vrc',     'enabled' => true,  'span' => 1, 'title' => 'VRChat'],
        ['id' => 'photos',  'enabled' => true,  'span' => 3, 'title' => '照片'],
        ['id' => 'posts',   'enabled' => false, 'span' => 3, 'title' => '最新动态'],
        ['id' => 'links',   'enabled' => true,  'span' => 1, 'title' => '在别处找到我'],
        ['id' => 'contact', 'enabled' => true,  'span' => 2, 'title' => '联系我'],
    ];
}

function lh_sanitize_home_layout($raw): array
{
    $defaults = lh_default_home_layout();
    $defMap = [];
    foreach ($defaults as $item) {
        $defMap[$item['id']] = $item;
    }
    $out = [];
    $seen = [];
    if (is_array($raw)) {
        foreach (array_slice($raw, 0, 12) as $item) {
            if (!is_array($item)) {
                continue;
            }
            $id = strtolower(trim((string) ($item['id'] ?? '')));
            if (!isset($defMap[$id]) || isset($seen[$id])) {
                continue;
            }
            $seen[$id] = true;
            $def = $defMap[$id];
            $span = (int) ($item['span'] ?? $def['span']);
            if (!in_array($span, [1, 2, 3], true)) {
                $span = $def['span'];
            }
            $title = lh_limit_str(trim((string) ($item['title'] ?? '')), 40);
            $out[] = [
                'id'      => $id,
                'enabled' => array_key_exists('enabled', $item) ? !empty($item['enabled']) : $def['enabled'],
                'span'    => $span,
                'title'   => $title !== '' ? $title : $def['title'],
            ];
        }
    }
    foreach ($defaults as $def) {
        if (!isset($seen[$def['id']])) {
            $out[] = $def;
        }
    }
    return $out;
}

function lh_default_module_switches(): array
{
    return [
        'photowall'         => true,
        'community'         => true,
        'contact'           => true,
        'quick_note'        => true,
        'intro_animation'   => true,
        'friends'           => true,
        'language_switcher' => true,
    ];
}

function lh_sanitize_lang($value): string
{
    $v = trim((string) $value);
    return in_array($v, ['zh-CN', 'en', 'ja'], true) ? $v : 'zh-CN';
}

function lh_sanitize_module_switches($raw): array
{
    $def = lh_default_module_switches();
    if (!is_array($raw)) {
        return $def;
    }
    $out = $def;
    foreach ($def as $k => $v) {
        if (array_key_exists($k, $raw)) {
            $out[$k] = !empty($raw[$k]);
        }
    }
    return $out;
}

function lh_sanitize_intro_blocks($raw): array
{
    if (!is_array($raw)) {
        return [];
    }
    $allowedTypes = ['text', 'tags', 'kv', 'quote', 'stats', 'callout'];
    $allowedTagTones = ['accent', 'blue', 'green', 'amber', 'neutral'];
    $allowedCalloutTones = ['accent', 'info', 'warn'];
    $out = [];
    foreach (array_slice($raw, 0, 24) as $idx => $blk) {
        if (!is_array($blk)) {
            continue;
        }
        $type = strtolower(trim((string) ($blk['type'] ?? '')));
        if (!in_array($type, $allowedTypes, true)) {
            continue;
        }
        $rawId = preg_replace('/[^a-zA-Z0-9_-]/', '', (string) ($blk['id'] ?? '')) ?? '';
        $id = $rawId !== '' ? lh_limit_str($rawId, 32) : ('bio_' . ($idx + 1));
        $enabled = array_key_exists('enabled', $blk) ? !empty($blk['enabled']) : true;
        $title = lh_limit_str(trim((string) ($blk['title'] ?? '')), 60);

        $row = [
            'id'      => $id,
            'type'    => $type,
            'enabled' => $enabled,
            'title'   => $title,
        ];

        if ($type === 'text') {
            $row['content'] = lh_limit_str(trim(str_replace("\r\n", "\n", (string) ($blk['content'] ?? ''))), 1500);
        } elseif ($type === 'tags') {
            $tone = strtolower(trim((string) ($blk['tone'] ?? 'accent')));
            $row['tone'] = in_array($tone, $allowedTagTones, true) ? $tone : 'accent';
            $items = [];
            foreach (array_slice((array) ($blk['items'] ?? []), 0, 24) as $tag) {
                if (!is_string($tag) && !is_numeric($tag)) {
                    continue;
                }
                $clean = lh_limit_str(trim((string) $tag), 30);
                if ($clean !== '') {
                    $items[] = $clean;
                }
            }
            $row['items'] = $items;
        } elseif ($type === 'kv') {
            $items = [];
            foreach (array_slice((array) ($blk['items'] ?? []), 0, 16) as $kv) {
                if (!is_array($kv)) {
                    continue;
                }
                $k = lh_limit_str(trim((string) ($kv['label'] ?? '')), 30);
                $v = lh_limit_str(trim((string) ($kv['value'] ?? '')), 80);
                if ($k !== '' || $v !== '') {
                    $items[] = ['label' => $k, 'value' => $v];
                }
            }
            $row['items'] = $items;
        } elseif ($type === 'quote') {
            $row['content'] = lh_limit_str(trim(str_replace("\r\n", "\n", (string) ($blk['content'] ?? ''))), 400);
            $row['author'] = lh_limit_str(trim((string) ($blk['author'] ?? '')), 60);
        } elseif ($type === 'stats') {
            $items = [];
            foreach (array_slice((array) ($blk['items'] ?? []), 0, 12) as $st) {
                if (!is_array($st)) {
                    continue;
                }
                $lbl = lh_limit_str(trim((string) ($st['label'] ?? '')), 30);
                $val = lh_limit_str(trim((string) ($st['value'] ?? '')), 30);
                $pctRaw = $st['percent'] ?? null;
                $pct = null;
                if (is_int($pctRaw) || is_float($pctRaw) || (is_string($pctRaw) && preg_match('/^\d+$/', trim($pctRaw)))) {
                    $pct = max(0, min(100, (int) $pctRaw));
                }
                if ($lbl !== '' || $val !== '') {
                    $items[] = ['label' => $lbl, 'value' => $val, 'percent' => $pct];
                }
            }
            $row['items'] = $items;
        } elseif ($type === 'callout') {
            $tone = strtolower(trim((string) ($blk['tone'] ?? 'accent')));
            $row['tone'] = in_array($tone, $allowedCalloutTones, true) ? $tone : 'accent';
            $row['content'] = lh_limit_str(trim(str_replace("\r\n", "\n", (string) ($blk['content'] ?? ''))), 1000);
        }
        $out[] = $row;
    }
    return $out;
}

function lh_default_content(): array
{
    return [
        'site_name'         => 'XiGua_Ohh',
        'title_prefix'      => '欢迎来到',
        'title'             => 'XiGua_Ohh 的主页',
        'intro'             => "你好，这里是 XiGua_Ohh 制作的 LiquidHome 开源个人主页默认模板。\n可以在后台自由修改昵称、简介、照片墙、音乐与互动配置。",
        'intro_blocks'      => [],
        'avatar'            => 'assets/avatar-default.svg',
        'accent_color'      => '#d92b55',
        'theme_preset'        => 'liquid-glass',
        'allow_visitor_theme' => false,
        'icp_text'          => 'Powered by LiquidHome · by XiGua_Ohh',
        'icp_url'           => 'https://github.com/XiGuaOhh/LiquidHome',
        'projects'          => [],
        'contact'           => [
            'qq'          => '',
            'wechat'      => '',
            'email'       => '',
            'github'      => 'https://github.com/XiGuaOhh',
            'show_qq'     => true,
            'show_wechat' => true,
            'show_email'  => true,
            'show_github' => true,
        ],
        'music_player'      => [
            'enabled'        => true,
            'mode'           => 'list',
            'autoplay'       => false,
            'default_volume' => 30,
            'playlist'       => [],
        ],
        'default_lang'      => 'zh-CN',
        'bg_mode'           => 'default',
        'bg_image'          => '',
        'bg_blur'           => 8,
        'bg_opacity'        => 72,
        'bg_updated_at'     => 0,
        'announcement'      => [
            'enabled' => false,
            'text'    => '',
            'link'    => '',
        ],
        'gradient_colors'   => ['#aa9ef2', '#b3dbf3', '#a9b3df'],
        'gradient_animate'  => true,
        'posts_enabled'        => true,
        'project_link_confirm' => true,
        'vrc_public'           => false,
        'vrc_settings'         => lh_default_vrc_settings(),
        'favorability_enabled' => false,
        'favorability_rules'   => lh_default_favorability_rules(),
        'home_layout'          => lh_default_home_layout(),
        'module_switches'      => lh_default_module_switches(),
    ];
}

function lh_admin_content(): array
{
    $stored = lh_read('content');
    $content = lh_merge_content_defaults(lh_default_content(), $stored);
    // 移除已废弃的副标题/像素徽标字段
    unset($content['subtitle_prefix'], $content['subtitle_name'], $content['pixel_text'], $content['pixel_mode']);
    // 确保数组字段结构稳定
    $rawProjects = array_values(array_filter((array) ($content['projects'] ?? []), 'is_array'));
    $content['projects'] = array_map(static function (array $p): array {
        $p['enabled'] = !array_key_exists('enabled', $p) || !empty($p['enabled']);
        return $p;
    }, $rawProjects);
    $content['music_player']['playlist'] = array_values(array_filter((array) ($content['music_player']['playlist'] ?? []), 'is_array'));
    $content['music_player']['autoplay'] = !empty($stored['music_player']['autoplay'] ?? ($content['music_player']['autoplay'] ?? false));
    $rawVol = $stored['music_player']['default_volume'] ?? ($content['music_player']['default_volume'] ?? 30);
    $content['music_player']['default_volume'] = max(0, min(100, is_numeric($rawVol) ? (int) $rawVol : 30));
    $content['default_lang'] = lh_sanitize_lang($stored['default_lang'] ?? ($content['default_lang'] ?? 'zh-CN'));
    foreach (['show_qq', 'show_wechat', 'show_email', 'show_github'] as $sk) {
        $content['contact'][$sk] = !array_key_exists($sk, $content['contact']) || !empty($content['contact'][$sk]);
    }
    $content['favorability_rules'] = lh_sanitize_favorability_rules(
        is_array($stored['favorability_rules'] ?? null) ? $stored['favorability_rules'] : []
    );
    $content['vrc_settings'] = lh_sanitize_vrc_settings(
        is_array($stored['vrc_settings'] ?? null) ? $stored['vrc_settings'] : []
    );
    $content['theme_preset'] = lh_sanitize_theme_preset($stored['theme_preset'] ?? ($content['theme_preset'] ?? 'liquid-glass'));
    $content['allow_visitor_theme'] = !empty($content['allow_visitor_theme']);
    $content['intro_blocks'] = lh_sanitize_intro_blocks($stored['intro_blocks'] ?? []);
    $content['home_layout'] = lh_sanitize_home_layout($stored['home_layout'] ?? null);
    // 保持顶层 vrc_public 与 home_layout 中 vrc 板块的一致性（仅在未显式配置 home_layout 时同步 vrc_public）
    if (!isset($stored['home_layout']) && isset($stored['vrc_public'])) {
        foreach ($content['home_layout'] as &$hlItem) {
            if ($hlItem['id'] === 'vrc') {
                $hlItem['enabled'] = !empty($stored['vrc_public']);
            }
        }
        unset($hlItem);
    }
    $content['module_switches'] = lh_sanitize_module_switches($stored['module_switches'] ?? null);
    return $content;
}

function lh_public_content(): array
{
    $content = lh_admin_content();
    if (empty($content['announcement']['enabled'])) {
        $content['announcement'] = [
            'enabled' => false,
            'text'    => '',
            'link'    => '',
        ];
    }
    if (empty($content['music_player']['enabled'])) {
        $content['music_player']['playlist'] = [];
    }
    foreach (['qq' => 'show_qq', 'wechat' => 'show_wechat', 'email' => 'show_email', 'github' => 'show_github'] as $field => $flag) {
        if (empty($content['contact'][$flag])) {
            $content['contact'][$field] = '';
        }
    }
    if (empty($content['module_switches']['friends'])) {
        $content['projects'] = [];
    } else {
        $content['projects'] = array_values(array_filter($content['projects'], static fn(array $p): bool => !array_key_exists('enabled', $p) || !empty($p['enabled'])));
    }
    // 剥离仅供后台/告警使用的内部 VRC 设置，只留纯展示布尔项
    $vrc = is_array($content['vrc_settings'] ?? null) ? $content['vrc_settings'] : lh_default_vrc_settings();
    $content['vrc_settings'] = [
        'show_world'        => !empty($vrc['show_world']),
        'show_status_desc'  => !empty($vrc['show_status_desc']),
        'show_duration'     => !empty($vrc['show_duration']),
        'show_heatmap'      => !empty($vrc['show_heatmap']),
        'show_profile_card' => !empty($vrc['show_profile_card']),
        'join_me_glow'      => !empty($vrc['join_me_glow']),
    ];
    return $content;
}

function lh_post_is_public(array $post): bool
{
    if (empty($post['published'])) {
        return false;
    }
    $schedule = trim((string) ($post['scheduled_at'] ?? ''));
    if ($schedule === '') {
        return true;
    }
    try {
        return (new DateTimeImmutable($schedule))->getTimestamp() <= time();
    } catch (Throwable $e) {
        return false;
    }
}

require_once __DIR__ . '/post-index.php';

function lh_post_order(array $a, array $b): int
{
    return ((int) !empty($b['pinned']) <=> (int) !empty($a['pinned']))
        ?: strcmp((string) ($b['created_at'] ?? ''), (string) ($a['created_at'] ?? ''));
}

function lh_public_post(string $id): ?array
{
    $post = $id !== '' ? (lh_indexed_posts($id)[0] ?? null) : null;
    return $post ? lh_present_post($post) : null;
}

function lh_present_post(array $post, bool $summary = false): array
{
    $fields = ['id', 'title', 'subtitle', 'category', 'post_type', 'content', 'cover', 'created_at', 'updated_at', 'pinned', 'tags', 'novel_mode', 'chars_per_page'];
    $out = array_intersect_key($post, array_flip($fields));
    $out['content'] = lh_sanitize_html((string) ($post['content'] ?? ''));
    $out['cover'] = lh_safe_url((string) ($post['cover'] ?? ''), true);
    if (trim((string) ($out['subtitle'] ?? '')) === '') {
        $text = html_entity_decode(preg_replace('/<[^>]+>/', ' ', $out['content']) ?? '', ENT_QUOTES | ENT_HTML5, 'UTF-8');
        $out['subtitle'] = lh_limit_str(trim(preg_replace('/\s+/u', ' ', $text) ?? ''), 160);
    }
    if ($summary) unset($out['content']);
    return $out;
}

function lh_public_posts(?int $limit = null, int $offset = 0): array
{
    if ($limit !== null) {
        $posts = lh_indexed_posts(null, null, $offset, $limit);
        return array_map(static fn(array $post): array => lh_present_post($post, true), $posts);
    }
    $posts = array_values(array_filter(lh_read('posts'), static fn($post): bool => is_array($post) && lh_post_is_public($post)));
    usort($posts, 'lh_post_order');
    return array_map('lh_present_post', $posts);
}

function lh_music_tracks(bool $includeDisabled = false): array
{
    $content = $includeDisabled ? lh_admin_content() : lh_public_content();
    if (!$includeDisabled && empty($content['music_player']['enabled'])) {
        return [];
    }
    $notes = lh_read('music');
    $tracks = [];
    foreach (($content['music_player']['playlist'] ?? []) as $song) {
        if (!is_array($song) || empty($song['url'])) {
            continue;
        }
        $url = (string) $song['url'];
        $tracks[] = [
            'url'    => $url,
            'name'   => (string) ($song['name'] ?? '未知歌曲'),
            'artist' => (string) ($song['artist'] ?? '未知歌手'),
            'cover'  => (string) ($song['cover'] ?? ''),
            'lyrics' => (string) ($notes[$url]['lyrics'] ?? $song['lyrics_text'] ?? ''),
        ];
    }
    return $tracks;
}

function lh_track_visit(): array
{
    $today = date('Y-m-d');
    // 使用每日带密钥 HMAC 指纹去重 UV，不记录明文访客 IP
    $ua = (string) ($_SERVER['HTTP_USER_AGENT'] ?? '');
    $visitorHash = hash_hmac('sha256', $today . '|' . lh_client_ip() . '|' . substr($ua, 0, 120), lh_secret());

    return lh_update('stats', static function (array $stats) use ($today, $visitorHash): array {
        if (!isset($stats[$today]) || !is_array($stats[$today])) {
            $stats[$today] = ['pv' => 0, 'uv' => []];
        }
        $stats[$today]['pv'] = (int) ($stats[$today]['pv'] ?? 0) + 1;
        $uv = is_array($stats[$today]['uv'] ?? null) ? $stats[$today]['uv'] : [];
        if (!in_array($visitorHash, $uv, true) && count($uv) < 50000) {
            if (isset($stats[$today]['uv_count'])) {
                $stats[$today]['uv_count'] = lh_visit_uv($stats[$today]) + 1;
            }
            $uv[] = $visitorHash;
        }
        $stats[$today]['uv'] = $uv;

        // 仅保留最近 90 天统计，避免文件无限膨胀
        if (count($stats) > 90) {
            ksort($stats);
            $stats = array_slice($stats, -90, 90, true);
        }
        return $stats;
    });
}

function lh_append_log(string $action, string $detail, string $result = 'success', ?string $user = null): void
{
    try {
        $actor = $user ?? (string) ($_SESSION['lh_admin_user'] ?? 'system');
        $ip = lh_client_ip();
        $entry = [
            'id'     => 'log_' . bin2hex(random_bytes(6)),
            'time'   => date('Y-m-d H:i:s'),
            'ip'     => $ip,
            'user'   => lh_limit_str($actor, 50),
            'action' => lh_limit_str($action, 50),
            'detail' => lh_limit_str($detail, 240),
            'result' => $result === 'failed' ? 'failed' : 'success',
        ];
        lh_update('operation_logs', static function (array $logs) use ($entry): array {
            array_unshift($logs, $entry);
            return array_slice($logs, 0, 500);
        });
    } catch (Throwable $e) {
        // 日志写入失败不应阻塞主流程
    }
}

function lh_visit_uv(array $row): int
{
    return max(count((array) ($row['uv'] ?? [])), (int) ($row['uv_count'] ?? 0));
}

function lh_backups_dir(): string
{
    $dir = LH_STORAGE_DIR . '/backups';
    lh_ensure_dir($dir, 0750);
    return $dir;
}

function lh_backup_kinds(): array
{
    return ['content', 'posts', 'photos', 'wall', 'guest_messages', 'messages', 'favorability', 'music', 'carousel', 'stats'];
}

function lh_export_backup(string $note = '手动全量备份'): array
{
    $bundle = [
        'format'     => 'liquidhome-backup-v1',
        'source'     => 'php',
        'format_version' => 1,
        'version'    => LH_APP_VERSION,
        'created_at' => gmdate('c'),
        'note'       => lh_limit_str($note, 100),
        'data'       => [],
    ];
    foreach (lh_backup_kinds() as $kind) {
        $bundle['data'][$kind] = lh_read($kind);
    }
    $bundle['checksum'] = hash('sha256', lh_encode_json($bundle['data']));

    $filename = 'backup_' . gmdate('Ymd_His') . '_' . bin2hex(random_bytes(4)) . '.json';
    $path = lh_backups_dir() . '/' . $filename;
    lh_atomic_write($path, $bundle, 0600);

    // 最多保留最近 20 份备份文件，自动淘汰更早的历史备份
    $allBackups = glob(lh_backups_dir() . '/backup_*.json') ?: [];
    if (count($allBackups) > 20) {
        rsort($allBackups, SORT_STRING);
        foreach (array_slice($allBackups, 20) as $oldBk) {
            @unlink($oldBk);
        }
    }

    return [
        'filename'   => $filename,
        'created_at' => $bundle['created_at'],
        'size'       => (int) @filesize($path),
    ];
}

function lh_list_backups(): array
{
    $items = [];
    foreach (glob(lh_backups_dir() . '/backup_*.json') ?: [] as $file) {
        $name = basename($file);
        if (!preg_match('/^backup_\d{8}_\d{6}_[a-f0-9]{8}\.json$/', $name)) {
            continue;
        }
        $items[] = [
            'filename'   => $name,
            'size'       => (int) @filesize($file),
            'created_at' => gmdate('c', (int) @filemtime($file)),
        ];
    }
    usort($items, static fn(array $a, array $b): int => strcmp($b['filename'], $a['filename']));
    return $items;
}

function lh_markdown_source($value): string
{
    if (!is_string($value) || lh_strlen($value) > 200000) {
        throw new InvalidArgumentException('Markdown 原文必须是文字，最多 200,000 个字符。');
    }
    return $value;
}

function lh_post_tags(mixed $value): array
{
    if (!is_array($value) || !array_is_list($value) || count($value) > 50) {
        throw new InvalidArgumentException('文章标签必须为列表，最多 50 项。');
    }
    $tags = [];
    foreach ($value as $raw) {
        if (!is_string($raw) || lh_strlen(trim($raw)) > 30) {
            throw new InvalidArgumentException('每个文章标签最多 30 个字符。');
        }
        $tag = trim($raw);
        if ($tag !== '' && !in_array($tag, $tags, true)) $tags[] = $tag;
    }
    return $tags;
}

function lh_check_post_size(array $post): void
{
    $encoded = json_encode($post, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_LINE_TERMINATORS | JSON_THROW_ON_ERROR);
    if (strlen($encoded) > 1500 * 1024) {
        throw new InvalidArgumentException('单篇文章（含原文和 HTML）不能超过 1,500 KiB。');
    }
}

function lh_sanitize_restored_kind(string $kind, array $payload): array
{
    $text = static fn($value, int $limit): string => is_scalar($value) ? lh_limit_str((string) $value, $limit) : '';
    $url = static fn($value, bool $media = false, bool $relative = false): string => is_string($value) ? lh_safe_url($value, $media, $relative) : '';
    if ($kind === 'posts') {
        $cleanPosts = [];
        $seen = [];
        foreach ($payload as $post) {
            $id = is_array($post) ? ($post['id'] ?? null) : null;
            if (!is_string($id) || !preg_match('/^[a-zA-Z0-9_-]{1,120}$/D', $id) || isset($seen[$id])) {
                throw new InvalidArgumentException('备份中的文章 ID 无效或重复，已中止恢复。');
            }
            $seen[$id] = true;
            $clean = ['id' => $id];
            foreach (['title' => 150, 'subtitle' => 250, 'category' => 40, 'scheduled_at' => 80, 'created_at' => 80, 'updated_at' => 80] as $field => $limit) {
                $clean[$field] = trim($text($post[$field] ?? '', $limit));
            }
            $type = $post['post_type'] ?? 'article';
            $clean['post_type'] = in_array($type, ['article', 'moment', 'note'], true) ? $type : 'article';
            $clean['format'] = ($post['format'] ?? 'html') === 'markdown' ? 'markdown' : 'html';
            $clean['content_md'] = $clean['format'] === 'markdown' ? lh_markdown_source($post['content_md'] ?? '') : '';
            $rawContent = (string) ($post['content'] ?? '');
            if (strlen($rawContent) > 3000 * 1024) {
                throw new InvalidArgumentException('备份中的单篇文章 HTML 内容过大，超过允许上限。');
            }
            $clean['content'] = lh_sanitize_html($rawContent);
            $clean['cover'] = $url($post['cover'] ?? '', true);
            foreach (['published', 'pinned', 'novel_mode'] as $field) {
                $clean[$field] = !empty($post[$field]);
            }
            $clean['tags'] = lh_post_tags($post['tags'] ?? []);
            $clean['chars_per_page'] = max(300, min(10000, is_numeric($post['chars_per_page'] ?? null) ? (int) $post['chars_per_page'] : 1800));
            lh_check_post_size($clean);
            $cleanPosts[] = $clean;
        }
        return $cleanPosts;
    }

    if ($kind === 'content') {
        $clean = lh_default_content();
        foreach (['site_name' => 60, 'title_prefix' => 60, 'title' => 100, 'intro' => 4000, 'icp_text' => 120] as $field => $limit) {
            if (is_scalar($payload[$field] ?? null)) $clean[$field] = $text($payload[$field], $limit);
        }
        foreach (['allow_visitor_theme', 'posts_enabled', 'project_link_confirm', 'vrc_public', 'favorability_enabled', 'gradient_animate'] as $field) {
            if (is_scalar($payload[$field] ?? null)) $clean[$field] = (bool) $payload[$field];
        }
        if (!is_array($payload['home_layout'] ?? null)) unset($clean['home_layout']);
        foreach (['avatar', 'bg_image', 'icp_url'] as $field) {
            if (is_string($payload[$field] ?? null)) $clean[$field] = $url($payload[$field], $field !== 'icp_url');
        }
        foreach (['bg_blur' => 30, 'bg_opacity' => 100, 'bg_updated_at' => PHP_INT_MAX] as $field => $max) {
            if (is_numeric($payload[$field] ?? null)) $clean[$field] = max(0, min($max, (int) $payload[$field]));
        }
        $clean['bg_mode'] = ($payload['bg_mode'] ?? 'default') === 'image' && $clean['bg_image'] !== '' ? 'image' : 'default';
        $isHexColor = static fn($value): bool => is_string($value) && preg_match('/^#[0-9a-fA-F]{6}$/D', $value) === 1;
        if ($isHexColor($payload['accent_color'] ?? null)) $clean['accent_color'] = strtolower($payload['accent_color']);
        $colors = array_values(array_filter(array_slice((array) ($payload['gradient_colors'] ?? []), 0, 4), $isHexColor));
        if (count($colors) >= 2) $clean['gradient_colors'] = array_map('strtolower', $colors);

        $settingsSanitizers = [
            'intro_blocks' => 'lh_sanitize_intro_blocks', 'home_layout' => 'lh_sanitize_home_layout',
            'module_switches' => 'lh_sanitize_module_switches', 'vrc_settings' => 'lh_sanitize_vrc_settings',
            'favorability_rules' => 'lh_sanitize_favorability_rules',
        ];
        foreach ($settingsSanitizers as $field => $sanitize) {
            if (is_array($payload[$field] ?? null)) $clean[$field] = $sanitize($payload[$field]);
        }
        if (is_string($payload['theme_preset'] ?? null)) $clean['theme_preset'] = lh_sanitize_theme_preset($payload['theme_preset']);
        if (isset($payload['default_lang'])) $clean['default_lang'] = lh_sanitize_lang($payload['default_lang']);

        $announcement = is_array($payload['announcement'] ?? null) ? $payload['announcement'] : [];
        $clean['announcement'] = [
            'enabled' => !empty($announcement['enabled']),
            'text'    => $text($announcement['text'] ?? '', 200),
            'link'    => $url($announcement['link'] ?? '', false, true),
        ];
        $contact = is_array($payload['contact'] ?? null) ? $payload['contact'] : [];
        foreach (['qq' => 40, 'wechat' => 60, 'email' => 120, 'github' => 160] as $field => $limit) {
            if (array_key_exists($field, $contact)) $clean['contact'][$field] = $text($contact[$field], $limit);
        }
        foreach (['show_qq', 'show_wechat', 'show_email', 'show_github'] as $sk) {
            if (array_key_exists($sk, $contact)) $clean['contact'][$sk] = !empty($contact[$sk]);
        }
        $rawProjects = (array) ($payload['projects'] ?? []);
        if (count($rawProjects) > 500) {
            throw new InvalidArgumentException('备份中友链数量超过上限 (500)。');
        }
        foreach ($rawProjects as $project) {
            if (!is_array($project)) continue;
            $link = $url($project['link'] ?? '', false, true);
            $title = trim($text($project['title'] ?? '', 80));
            if ($link === '' || $title === '') continue;
            $clean['projects'][] = [
                'title'   => $title, 'desc' => $text($project['desc'] ?? '', 160), 'link' => $link,
                'icon'    => preg_replace('/[^a-zA-Z0-9_-]/', '', $text($project['icon'] ?? '', 30)) ?: 'link',
                'enabled' => !array_key_exists('enabled', $project) || !empty($project['enabled']),
            ];
        }
        $player = is_array($payload['music_player'] ?? null) ? $payload['music_player'] : [];
        $clean['music_player']['enabled'] = isset($player['enabled']) ? (bool) $player['enabled'] : true;
        $clean['music_player']['mode'] = in_array($player['mode'] ?? '', ['list', 'random', 'single'], true) ? $player['mode'] : 'list';
        $clean['music_player']['autoplay'] = !empty($player['autoplay']);
        $clean['music_player']['default_volume'] = max(0, min(100, is_numeric($player['default_volume'] ?? null) ? (int) $player['default_volume'] : 30));
        $rawPlaylist = (array) ($player['playlist'] ?? []);
        if (count($rawPlaylist) > 2000) {
            throw new InvalidArgumentException('备份中音乐歌单曲目超过上限 (2000)。');
        }
        foreach ($rawPlaylist as $song) {
            if (!is_array($song)) continue;
            $media = $url($song['url'] ?? '', true);
            if ($media === '') continue;
            $row = [
                'url' => $media, 'cover' => $url($song['cover'] ?? '', true),
                'name' => $text($song['name'] ?? '未知歌曲', 120), 'artist' => $text($song['artist'] ?? '未知歌手', 120),
            ];
            if (isset($song['lyrics_text'])) $row['lyrics_text'] = $text($song['lyrics_text'], 30000);
            $clean['music_player']['playlist'][] = $row;
        }
        return $clean;
    }

    if ($kind === 'photos') {
        return lh_sanitize_albums($payload);
    }

    if ($kind === 'music') {
        $cleanNotes = [];
        foreach ($payload as $songUrl => $note) {
            if (!is_string($songUrl) || !is_array($note)) {
                continue;
            }
            $safeSongUrl = lh_safe_url($songUrl, true);
            if ($safeSongUrl === '') {
                continue;
            }
            $cleanNotes[$safeSongUrl] = [
                'lyrics'     => $text($note['lyrics'] ?? '', 30000),
                'updated_at' => $text($note['updated_at'] ?? gmdate('c'), 80),
            ];
        }
        return $cleanNotes;
    }

    if ($kind === 'carousel') {
        $clean = [
            'enabled' => !empty($payload['enabled']),
            'source' => in_array($payload['source'] ?? '', ['all', 'albums', 'nodes', 'photos'], true) ? $payload['source'] : 'all',
            'interval' => max(3, min(30, is_numeric($payload['interval'] ?? null) ? (int) $payload['interval'] : 6)),
            'order' => ($payload['order'] ?? '') === 'random' ? 'random' : 'wall',
        ];
        foreach (['album_ids', 'node_keys', 'photo_keys'] as $field) {
            $pattern = $field === 'album_ids' ? '/^[a-zA-Z0-9_-]{1,120}$/D' : '/^[a-f0-9]{64}$/D';
            $keys = (array) ($payload[$field] ?? []);
            if (count($keys) > 50000) {
                throw new InvalidArgumentException('备份中轮播列表条目数量超过上限 (50000)。');
            }
            $clean[$field] = array_values(array_unique(array_filter($keys, static fn($key): bool => is_string($key) && preg_match($pattern, $key))));
        }
        return $clean;
    }

    if ($kind === 'stats') {
        $stats = [];
        foreach ($payload as $day => $entry) {
            if (!is_array($entry) || !preg_match('/^\d{4}-\d{2}-\d{2}$/D', (string) $day)) {
                continue;
            }
            $uv = (array) ($entry['uv'] ?? $entry['uv_hashes'] ?? []);
            if (count($uv) > 50000) {
                throw new InvalidArgumentException('备份中单日统计访客数超过上限 (50000)。');
            }
            $stats[$day] = [
                'pv' => is_numeric($entry['pv'] ?? null) ? max(0, (int) $entry['pv']) : 0,
                'uv' => array_values(array_unique(array_filter($uv, static fn($key): bool => is_string($key) && preg_match('/^[a-f0-9]{64}$/D', $key)))),
            ];
            // Workers may have compacted older days to counts with no individual hashes.
            if (isset($entry['uv_count'])) {
                $stats[$day]['uv_count'] = max(count($stats[$day]['uv']), (int) $entry['uv_count']);
            }
        }
        ksort($stats);
        return array_slice($stats, -3650, null, true);
    }

    $records = [];
    $names = [];
    $limits = ['wall' => 50000, 'messages' => 10000, 'guest_messages' => 10000, 'favorability' => 50000];
    $kindLimit = $limits[$kind] ?? 0;
    if (count($payload) > $kindLimit) {
        throw new InvalidArgumentException("备份中 {$kind} 记录数 (" . count($payload) . ") 超过上限 ({$kindLimit})，已中止恢复。");
    }
    foreach ($payload as $row) {
        if (!is_array($row)) {
            continue;
        }
        if ($kind === 'favorability') {
            $username = lh_fav_username($row['username'] ?? '');
            $key = lh_fav_key($username);
            if ($username === '' || isset($names[$key])) {
                throw new InvalidArgumentException('备份中的好感度用户名为空或重复，请更正后再恢复。');
            }
            $names[$key] = true;
            $score = $row['score'] ?? -1;
            if ($username !== '' && is_numeric($score) && (int) $score >= -1 && (int) $score <= 100) {
                $records[] = ['username' => $username, 'score' => (int) $score, 'update_date' => $text($row['update_date'] ?? '', 40)];
            }
            continue;
        }
        $entry = [
            'id' => $text($row['id'] ?? '', 120),
            'time' => $text($row['time'] ?? '', 40),
            'message' => $text($row['message'] ?? '', $kind === 'messages' ? 2000 : 1000),
        ];
        if ($entry['id'] === '') {
            continue;
        }
        if ($kind === 'wall') {
            $emojis = ['heart', 'hug', 'sparkles'];
            $votes = [];
            $rawVotes = (array) ($row['votes'] ?? []);
            if (count($rawVotes) > 10000) {
                throw new InvalidArgumentException('备份中单条留言点赞数超过上限 (10000)。');
            }
            foreach ($rawVotes as $key => $choices) {
                if (is_string($key) && preg_match('/^[a-f0-9]{64}$/D', $key) && is_array($choices)) {
                    $selected = array_values(array_intersect($emojis, $choices));
                    if ($selected) $votes[$key] = $selected;
                }
            }
            $entry += [
                'name' => $text($row['name'] ?? '', 50),
                'visibility' => ($row['visibility'] ?? '') === 'public' ? 'public' : 'private',
                'status' => in_array($row['status'] ?? '', ['approved', 'rejected'], true) ? $row['status'] : 'pending',
                'reply' => $text($row['reply'] ?? '', 1000), 'votes' => $votes,
                'pinned' => !empty($row['pinned']), 'deleted' => !empty($row['deleted']),
            ];
        } else {
            $entry['read'] = !empty($row['read']);
            if ($kind === 'messages') {
                $image = $text($row['image'] ?? '', 120);
                $entry += [
                    'name' => $text($row['name'] ?? '', 50), 'contact' => $text($row['contact'] ?? '', 254),
                    'image' => preg_match('/^msg_[a-f0-9]+\.(?:jpe?g|png|gif|webp)$/iD', $image) ? $image : '',
                    'reply' => $text($row['reply'] ?? '', 2000), 'reply_time' => $text($row['reply_time'] ?? '', 40),
                    'public_reply' => !empty($row['public_reply']),
                ];
            }
        }
        $records[] = $entry;
    }
    return $records;
}

function lh_restore_backup_array(array $bundle): void
{
    $data = $bundle['data'] ?? null;
    if (($bundle['format'] ?? '') !== 'liquidhome-backup-v1' || ($bundle['format_version'] ?? 1) !== 1
        || (!is_array($data) && !($data instanceof stdClass))) {
        throw new InvalidArgumentException('备份文件格式不兼容，仅支持 liquidhome-backup-v1。');
    }
    // Preserve {} and [] until the original v1 serializer has been verified.
    $checksum = $bundle['checksum'] ?? null;
    $flags = JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR;
    $encoded = json_encode($data, $flags | JSON_PRETTY_PRINT);
    if (!is_string($checksum) || !hash_equals(hash('sha256', $encoded), $checksum)) {
        unset($encoded);
        $encoded = json_encode($data, $flags | JSON_UNESCAPED_LINE_TERMINATORS);
        if (!is_string($checksum) || !hash_equals(hash('sha256', $encoded), $checksum)) {
            throw new InvalidArgumentException('备份校验和验证失败，请检查文件完整性及来源版本。');
        }
    }
    if ($data instanceof stdClass) {
        if (property_exists($data, 'photos')) lh_assert_album_lists($data->photos);
        foreach (['posts', 'wall', 'guest_messages', 'messages', 'favorability'] as $kind) {
            if (property_exists($data, $kind) && !is_array($data->$kind)) {
                throw new InvalidArgumentException("备份中 {$kind} 不是列表，已中止恢复。");
            }
        }
        $bundle['data'] = json_decode($encoded, true, 512, JSON_THROW_ON_ERROR);
    }
    unset($encoded, $data);

    // 先在内存中完成全量数据校验与净化，全部通过后再统一落盘，防止半途异常导致状态撕裂
    $staged = [];
    foreach (lh_backup_kinds() as $kind) {
        if (!array_key_exists($kind, $bundle['data'])) continue;
        if (!is_array($bundle['data'][$kind])) {
            throw new InvalidArgumentException("备份中 {$kind} 栏目格式无效，已中止恢复。");
        }
        $staged[$kind] = lh_sanitize_restored_kind($kind, $bundle['data'][$kind]);
    }

    if (!$staged) {
        throw new InvalidArgumentException('备份文件中没有可恢复的栏目数据。');
    }

    if (lh_storage_driver() !== 'file') {
        lh_db_restore_kinds_atomic($staged, '恢复内容备份前自动快照');
    } else {
        lh_file_restore_kinds_atomic($staged, '恢复内容备份前自动快照');
    }
}

/** 只接受服务器自动命名的头像和背景图，文件替换后旧任务自动失效。 */
function lh_content_media_version(string $key): ?string
{
    if (!preg_match('~^uploads/(?:avatars/avatar|backgrounds/bg)_[a-f0-9]{16}\.(?:jpe?g|png|webp|gif)$~D', $key)) {
        return null;
    }
    $path = LH_PUBLIC_DIR . '/' . $key;
    clearstatcache(true, $path);
    if (is_link(dirname($path)) || is_link($path) || !is_file($path)) {
        return null;
    }
    $stat = @stat($path);
    $hash = @hash_file('sha256', $path);
    return $stat && $hash ? implode(':', [$stat['ino'], $stat['mtime'], $stat['size'], $hash]) : null;
}

function lh_content_media_references(array $current): array
{
    if (array_is_list($current)) {
        throw new RuntimeException('当前配置不可用。');
    }
    $ids = array_column(lh_versions('content', null, true), 'id');

    $keep = [];
    $collect = static function (array $data) use (&$keep): void {
        preg_match_all('~uploads/(?:avatars/avatar|backgrounds/bg)_[a-f0-9]{16}\.(?:jpe?g|png|webp|gif)~', lh_encode_json($data), $matches);
        foreach ($matches[0] as $key) {
            $keep[$key] = true;
        }
    };
    $collect($current);
    foreach ($ids as $id) {
        $snap = lh_version($id);
        if ($snap['kind'] !== 'content' || array_is_list($snap['data'])) {
            throw new RuntimeException('历史配置不可用。');
        }
        $collect($snap['data']);
    }
    return $keep;
}

/** 仅将被替换的图片排队。至少一天后由后续操作触发复核，绝不扫描并删除并发上传。 */
function lh_cleanup_orphaned_content_media(string $subDir, string $candidatePath = ''): void
{
    if (!in_array($subDir, ['avatars', 'backgrounds'], true)) {
        return;
    }
    try {
        $queue = LH_STORAGE_DIR . '/media_purge.json';
        lh_update_local_file($queue, 'media_purge', static function (array $items) use ($candidatePath, $subDir): array {
            $now = time();
            if (str_starts_with($candidatePath, "uploads/$subDir/")) {
                $version = lh_content_media_version($candidatePath);
                if ($version !== null) {
                    $items[$candidatePath] = ['version' => $version, 'after' => $now + 86400];
                }
            }
            $due = array_filter($items, static fn($entry) => ($entry['after'] ?? PHP_INT_MAX) <= $now);
            if (!$due) {
                return $items;
            }
            // 在与内容保存相同的锁或数据库事务内重新读取引用，全部读取成功才允许删除。
            try {
                lh_update('content', static function (array $current) use ($due, &$items, $now): array {
                    $keep = lh_content_media_references($current);
                    foreach ($due as $key => $entry) {
                        if (isset($keep[$key])) {
                            $items[$key]['after'] = $now + 86400;
                            continue;
                        }
                        $version = lh_content_media_version($key);
                        if ($version === null || $version !== $entry['version'] || @unlink(LH_PUBLIC_DIR . '/' . $key)) {
                            unset($items[$key]);
                        }
                    }
                    return $current;
                });
            } catch (Throwable $error) {
                error_log('[LiquidHome media] 清理延期：' . $error->getMessage());
            }
            return $items;
        });
    } catch (Throwable $error) {
        // 媒体维护失败不能令已提交的背景更新进入上传失败补偿流程。
        error_log('[LiquidHome media] 无法更新待清理列表：' . $error->getMessage());
    }
}
