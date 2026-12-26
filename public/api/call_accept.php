<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();
expire_ringing();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call || $call['role'] !== 'callee') {
    json_err('Call not found.', 404);
}
if ($call['status'] !== 'ringing') {
    json_err('This call is no longer ringing.', 409);
}
q("UPDATE calls SET status = 'active', started_at = NOW() WHERE id = ? AND status = 'ringing'", [$call['id']]);
json_out(['call_id' => $call['id']]);
