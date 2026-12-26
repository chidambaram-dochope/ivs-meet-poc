<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call || !$call['chat_open']) {
    json_err('Chat is closed for this call.', 409);
}
$body = trim((string)($in['body'] ?? ''));
if ($body === '' || mb_strlen($body) > 500) {
    json_err('Message must be 1 to 500 characters.');
}
q('INSERT INTO messages (call_id, sender_id, body, created_at) VALUES (?, ?, ?, NOW())', [$call['id'], $me['id'], $body]);
json_out(['ok' => true]);
