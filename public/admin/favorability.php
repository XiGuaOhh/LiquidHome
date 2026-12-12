<?php
declare(strict_types=1);

require_once __DIR__ . '/../../app/bootstrap.php';

function lh_fav_clean_records(array $records): array
{
    $clean = [];
    foreach ($records as $record) {
        if (!is_array($record)) {
            continue;
        }
        $username = lh_fav_username($record['username'] ?? '');
        if ($username === '') {
            continue;
        }
        $score = (int) ($record['score'] ?? -1);
        if ($score < -1 || $score > 100) {
            continue;
        }
        $date = lh_limit_str(trim((string) ($record['update_date'] ?? '')), 30);
        $key = lh_fav_key($username);
        $clean[$key] = [
            'username'    => $username,
            'score'       => $score,
            'update_date' => $date,
        ];
    }
    return array_values($clean);
}

function lh_fav_find(array $records, string $username): int
{
    $needle = lh_fav_key($username);
    foreach ($records as $idx => $rec) {
        $current = (string) ($rec['username'] ?? '');
        $currentKey = lh_fav_key($current);
        if ($currentKey === $needle) {
            return $idx;
        }
    }
    return -1;
}

function lh_fav_parse_score($rawScore): int
{
    if (is_int($rawScore)) {
        $score = $rawScore;
    } elseif (is_string($rawScore) && preg_match('/^-?\d+$/', trim($rawScore))) {
        $score = (int) trim($rawScore);
    } else {
        throw new InvalidArgumentException('好感度分数必须是整数。');
    }
    if ($score < -1 || $score > 100) {
        throw new InvalidArgumentException('好感度须在 0–100 之间，或设为 -1（未知）。');
    }
    return $score;
}

try {
    $method = (string) ($_SERVER['REQUEST_METHOD'] ?? 'GET');
    if ($method === 'GET') {
        $action = (string) ($_GET['action'] ?? 'query');
        if ($action === 'list') {
            lh_require_admin();
            lh_json_response([
                'success' => true,
                'data'    => lh_fav_clean_records(lh_read('favorability')),
                'rules'   => lh_admin_content()['favorability_rules'] ?? lh_default_favorability_rules(),
            ]);
        }
        if ($action === 'rules') {
            lh_require_admin();
            lh_json_response([
                'success' => true,
                'data'    => lh_admin_content()['favorability_rules'] ?? lh_default_favorability_rules(),
            ]);
        }
        // 公开查询开关校验与限流，防止批量枚举
        lh_rate_limit('favorability_query', 30, 60);
        $publicContent = lh_public_content();
        if (empty($publicContent['favorability_enabled'])) {
            lh_json_response(['success' => false, 'message' => '好感度公开查询暂未开启。'], 403);
        }
        $rules = $publicContent['favorability_rules'] ?? lh_default_favorability_rules();
        $records = lh_fav_clean_records(lh_read('favorability'));
        $username = lh_fav_username($_GET['username'] ?? '');
        $index = $username === '' ? -1 : lh_fav_find($records, $username);
        if ($index < 0) {
            lh_json_response(['success' => true, 'found' => false, 'rules' => $rules]);
        }
        lh_json_response(['success' => true, 'found' => true, 'data' => $records[$index], 'rules' => $rules]);
    }

    if ($method !== 'POST') {
        lh_json_response(['success' => false, 'message' => 'Method not allowed.'], 405);
    }

    $body = lh_read_json_body(131072);
    lh_require_admin_write($body);
    $action = (string) ($_GET['action'] ?? $body['action'] ?? 'save');

    if ($action === 'save_rules') {
        $rawRules = is_array($body['rules'] ?? null) ? $body['rules'] : $body;
        $cleanRules = lh_sanitize_favorability_rules($rawRules);
        lh_update('content', static function (array $current) use ($cleanRules): array {
            $base = lh_merge_content_defaults(lh_default_content(), $current);
            $base['favorability_rules'] = $cleanRules;
            return $base;
        }, true, '修改好感度分段寄语规则');
        lh_append_log('favorability_save_rules', '更新好感度分段寄语规则');
        lh_json_response(['success' => true, 'message' => '好感度分段寄语已保存。', 'data' => $cleanRules]);
    }

    if ($action === 'batch_delete') {
        $rawUsers = array_slice((array) ($body['usernames'] ?? []), 0, 500);
        $targets = [];
        foreach ($rawUsers as $u) {
            $name = lh_fav_username($u);
            if ($name !== '') {
                $targets[lh_fav_key($name)] = true;
            }
        }
        if (empty($targets)) {
            throw new InvalidArgumentException('请至少选择一条记录。');
        }
        $deletedCount = 0;
        $updated = lh_update('favorability', static function (array $current) use ($targets, &$deletedCount): array {
            $records = lh_fav_clean_records($current);
            $next = [];
            foreach ($records as $rec) {
                if (isset($targets[lh_fav_key((string) $rec['username'])])) {
                    $deletedCount++;
                    continue;
                }
                $next[] = $rec;
            }
            return $next;
        }, true, '批量删除好感度记录');
        lh_append_log('favorability_batch_delete', '批量删除好感度记录 ' . $deletedCount . ' 条');
        lh_json_response(['success' => true, 'deleted' => $deletedCount, 'data' => $updated]);
    }

    if ($action === 'batch_update') {
        $rawUsers = array_slice((array) ($body['usernames'] ?? []), 0, 500);
        $targets = [];
        foreach ($rawUsers as $u) {
            $name = lh_fav_username($u);
            if ($name !== '') {
                $targets[lh_fav_key($name)] = true;
            }
        }
        if (empty($targets)) {
            throw new InvalidArgumentException('请至少选择一条记录。');
        }
        $score = lh_fav_parse_score($body['score'] ?? -1);
        $date = lh_limit_str(trim((string) ($body['update_date'] ?? date('Y-m-d'))), 30) ?: date('Y-m-d');
        $updatedCount = 0;
        $updated = lh_update('favorability', static function (array $current) use ($targets, $score, $date, &$updatedCount): array {
            $records = lh_fav_clean_records($current);
            foreach ($records as &$rec) {
                if (isset($targets[lh_fav_key((string) $rec['username'])])) {
                    $rec['score'] = $score;
                    $rec['update_date'] = $date;
                    $updatedCount++;
                }
            }
            return $records;
        }, true, '批量修改好感度分数');
        lh_append_log('favorability_batch_update', '批量更新好感度记录 ' . $updatedCount . ' 条为 ' . $score);
        lh_json_response(['success' => true, 'updated' => $updatedCount, 'data' => $updated]);
    }

    $updated = lh_update('favorability', static function (array $current) use ($action, $body): array {
        $records = lh_fav_clean_records($current);
        if ($action === 'save') {
            $username = lh_fav_username($body['username'] ?? '');
            if ($username === '') {
                throw new InvalidArgumentException('请输入用户名。');
            }
            $score = lh_fav_parse_score($body['score'] ?? -1);
            $date = lh_limit_str(trim((string) ($body['update_date'] ?? date('Y-m-d'))), 30);
            $originalUsername = lh_fav_username($body['original_username'] ?? '');
            $index = $originalUsername === '' ? lh_fav_find($records, $username) : lh_fav_find($records, $originalUsername);
            $sameIndex = lh_fav_find($records, $username);
            if ($sameIndex >= 0 && $sameIndex !== $index) {
                throw new InvalidArgumentException('该用户名记录已存在。');
            }
            $rec = ['username' => $username, 'score' => $score, 'update_date' => $date];
            if ($index >= 0) {
                $records[$index] = $rec;
            } else {
                $records[] = $rec;
            }
            return $records;
        }
        if ($action === 'delete') {
            $username = lh_fav_username($body['username'] ?? '');
            $index = lh_fav_find($records, $username);
            if ($index < 0) {
                throw new InvalidArgumentException('未找到对应记录。');
            }
            array_splice($records, $index, 1);
            return $records;
        }
        throw new InvalidArgumentException('不支持的操作类型。');
    }, true, '修改好感度记录');

    lh_append_log('favorability_' . $action, '更新好感度记录：' . (string) ($body['username'] ?? ''));
    lh_json_response(['success' => true, 'data' => $updated]);
} catch (InvalidArgumentException $e) {
    lh_json_response(['success' => false, 'message' => $e->getMessage()], 422);
} catch (Throwable $e) {
    lh_json_response(['success' => false, 'message' => '好感度操作失败，请检查存储权限。'], 503);
}
