<?php
declare(strict_types=1);

/** Mark unanswered ringing calls as missed. */
function expire_ringing(): void
{
    $t = (int)cfg('ring_timeout');
    q("UPDATE calls SET status = 'missed' WHERE status = 'ringing' AND created_at < NOW() - INTERVAL $t SECOND");
}

/**
 * Load a call the user takes part in, plus helper fields:
 * role (caller|callee), other_id, other_name, chat_open (bool), chat_secs_left (int|null).
 */
function get_call_for_user(int $callId, int $uid): ?array
{
    $ret = (int)cfg('chat_retention_min');
    $row = q(
        "SELECT c.*,
            (c.status IN ('ringing','active')
             OR (c.status = 'ended' AND c.ended_at > NOW() - INTERVAL $ret MINUTE)) AS chat_open,
            CASE WHEN c.status = 'ended'
                 THEN GREATEST(0, $ret * 60 - TIMESTAMPDIFF(SECOND, c.ended_at, NOW()))
                 ELSE NULL END AS chat_secs_left
         FROM calls c
         WHERE c.id = ? AND (c.caller_id = ? OR c.callee_id = ?)",
        [$callId, $uid, $uid]
    )->fetch();

    if (!$row) {
        return null;
    }
    $row['id']        = (int)$row['id'];
    $row['role']      = ((int)$row['caller_id'] === $uid) ? 'caller' : 'callee';
    $row['other_id']  = (int)($row['role'] === 'caller' ? $row['callee_id'] : $row['caller_id']);
    $row['other_name'] = (string)q('SELECT display_name FROM users WHERE id = ?', [$row['other_id']])->fetchColumn();
    $row['chat_open'] = (bool)(int)$row['chat_open'];
    $row['chat_secs_left'] = $row['chat_secs_left'] === null ? null : (int)$row['chat_secs_left'];
    return $row;
}

/** End a call: mark ended and delete the Stage. The chat room is kept for the retention window. */
function end_call(array $call): void
{
    if (!in_array($call['status'], ['ringing', 'active'], true)) {
        return;
    }
    q("UPDATE calls SET status = 'ended', ended_at = NOW() WHERE id = ? AND status IN ('ringing','active')", [$call['id']]);
    if (!empty($call['stage_arn'])) {
        try {
            ivs_delete_stage($call['stage_arn']);
        } catch (Throwable $e) {
            error_log('delete stage failed: ' . $e->getMessage());
        }
        q('UPDATE calls SET stage_arn = NULL WHERE id = ?', [$call['id']]);
    }
}
