<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$calleeId = (int)($in['callee_id'] ?? 0);
if ($calleeId <= 0 || $calleeId === (int)$me['id']) {
    json_err('Invalid contact.');
}
$callee = q('SELECT id, display_name, last_seen FROM users WHERE id = ?', [$calleeId])->fetch();
if (!$callee) {
    json_err('Contact not found.', 404);
}

expire_ringing();

// Already in a call?
$busy = q(
    "SELECT id, caller_id, callee_id FROM calls
     WHERE status IN ('ringing','active')
       AND (caller_id IN (?, ?) OR callee_id IN (?, ?)) LIMIT 1",
    [$me['id'], $calleeId, $me['id'], $calleeId]
)->fetch();
if ($busy) {
    if ((int)$busy['caller_id'] === (int)$me['id'] && (int)$busy['callee_id'] === $calleeId) {
        json_out(['call_id' => (int)$busy['id']]);   // double click: reuse the same call
    }
    json_err('You or the other person is already in a call.', 409);
}

// Must be online.
$win = (int)cfg('online_window');
$online = q(
    "SELECT 1 FROM users WHERE id = ? AND last_seen IS NOT NULL AND last_seen > NOW() - INTERVAL $win SECOND",
    [$calleeId]
)->fetchColumn();
if (!$online) {
    json_err($callee['display_name'] . ' is offline right now.', 409);
}

q("INSERT INTO calls (caller_id, callee_id, status, created_at) VALUES (?, ?, 'ringing', NOW())", [$me['id'], $calleeId]);
$callId = (int)db()->lastInsertId();

$stage = null;
try {
    $stage = ivs_create_stage("call-$callId");
    $room  = chat_create_room("call-$callId");
    q('UPDATE calls SET stage_arn = ?, chat_room_arn = ? WHERE id = ?', [$stage, $room, $callId]);
} catch (Throwable $e) {
    error_log('call_start AWS error: ' . $e->getMessage());
    if ($stage) {
        try { ivs_delete_stage($stage); } catch (Throwable $e2) {}
    }
    q('DELETE FROM calls WHERE id = ?', [$callId]);
    json_err('Could not start the call (AWS error). See the server error log.', 500);
}

json_out(['call_id' => $callId]);
