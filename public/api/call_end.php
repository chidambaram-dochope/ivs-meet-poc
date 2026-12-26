<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call) {
    json_err('Call not found.', 404);
}

if ($call['status'] === 'ringing') {
    // Caller cancelled before anyone answered: no chat window; cron removes the leftovers.
    q("UPDATE calls SET status = 'missed', ended_at = NOW() WHERE id = ? AND status = 'ringing'", [$call['id']]);
} else {
    end_call($call);
}
json_out(['ok' => true]);
