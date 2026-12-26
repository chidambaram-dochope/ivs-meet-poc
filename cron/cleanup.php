<?php
// Run every 5 minutes: php /var/www/ivs-poc/cron/cleanup.php
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

$ret   = (int)cfg('chat_retention_min');
$maxHr = (int)cfg('max_call_hours');

// 1) Unanswered calls become "missed".
expire_ringing();

// 2) Force-end calls that have been open far too long (a tab was closed, etc.).
$stale = q("SELECT * FROM calls WHERE status IN ('ringing','active') AND created_at < NOW() - INTERVAL $maxHr HOUR")->fetchAll();
foreach ($stale as $c) {
    end_call($c);
}

// 3) Stages left behind by declined/missed calls.
$orphanStages = q("SELECT * FROM calls WHERE status IN ('declined','missed') AND stage_arn IS NOT NULL")->fetchAll();
foreach ($orphanStages as $c) {
    try {
        ivs_delete_stage($c['stage_arn']);
    } catch (Throwable $e) {
        error_log('cleanup stage: ' . $e->getMessage());
    }
    q('UPDATE calls SET stage_arn = NULL WHERE id = ?', [$c['id']]);
}

// 4) Chat expiry: delete messages and the chat room 30 minutes after the call ended
//    (declined/missed calls have no chat window, so they are cleaned immediately).
$expired = q(
    "SELECT * FROM calls
     WHERE (chat_room_arn IS NOT NULL OR EXISTS (SELECT 1 FROM messages m WHERE m.call_id = calls.id))
       AND (status IN ('declined','missed')
            OR (status = 'ended' AND ended_at < NOW() - INTERVAL $ret MINUTE))"
)->fetchAll();

foreach ($expired as $c) {
    if (!empty($c['chat_room_arn'])) {
        try {
            chat_delete_room($c['chat_room_arn']);
        } catch (Throwable $e) {
            error_log('cleanup room: ' . $e->getMessage());
        }
    }
    q('DELETE FROM messages WHERE call_id = ?', [$c['id']]);
    q('UPDATE calls SET chat_room_arn = NULL WHERE id = ?', [$c['id']]);
}

echo date('c') . " cleanup done: " . count($stale) . " stale, " . count($expired) . " chat expired\n";
