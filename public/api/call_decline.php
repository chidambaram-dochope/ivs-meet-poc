<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call || $call['role'] !== 'callee') {
    json_err('Call not found.', 404);
}
q("UPDATE calls SET status = 'declined', ended_at = NOW() WHERE id = ? AND status = 'ringing'", [$call['id']]);
json_out(['ok' => true]);
