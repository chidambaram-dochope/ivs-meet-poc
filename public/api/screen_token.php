<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call || $call['status'] !== 'active' || !$call['stage_arn']) {
    json_err('Screen share is only available during an active call.', 409);
}

try {
    // A second participant ("u1-screen") that publishes only the screen video.
    $token = ivs_participant_token($call['stage_arn'], 'u' . $me['id'] . '-screen', $me['display_name'] . ' (screen)', true);
} catch (Throwable $e) {
    error_log('screen_token error: ' . $e->getMessage());
    json_err('Could not get a screen-share token.', 500);
}
json_out(['stage_token' => $token]);
