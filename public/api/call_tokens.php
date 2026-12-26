<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call) {
    json_err('Call not found.', 404);
}

$uid  = 'u' . $me['id'];
$name = $me['display_name'];
$out  = [
    'status'     => $call['status'],
    'chat_ws'    => cfg('chat_ws'),
    'my_uid'     => $uid,
    'my_name'    => $name,
    'other_name' => $call['other_name'],
    'role'       => $call['role'],
];

try {
    if ($call['chat_open'] && $call['chat_room_arn']) {
        $out['chat_token'] = chat_token($call['chat_room_arn'], $uid, $name);
    }
    // The callee may only join the Stage after accepting.
    $mayJoin = $call['status'] === 'active' || ($call['status'] === 'ringing' && $call['role'] === 'caller');
    $chatOnly = (($in['only'] ?? '') === 'chat');   // chat reconnects do not need a new Stage token
    if (!$chatOnly && $mayJoin && $call['stage_arn']) {
        $out['stage_token'] = ivs_participant_token($call['stage_arn'], $uid, $name);
    }
} catch (Throwable $e) {
    error_log('call_tokens error: ' . $e->getMessage());
    json_err('Could not get tokens from AWS. See the server error log.', 500);
}

json_out($out);
