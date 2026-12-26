<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

$call = get_call_for_user((int)($in['call_id'] ?? 0), (int)$me['id']);
if (!$call || !$call['chat_open']) {
    json_out(['messages' => [], 'chat_open' => false]);
}
$rows = q(
    'SELECT m.id, m.sender_id, u.display_name AS name, m.body, UNIX_TIMESTAMP(m.created_at) AS ts
     FROM messages m JOIN users u ON u.id = m.sender_id
     WHERE m.call_id = ? ORDER BY m.id ASC',
    [$call['id']]
)->fetchAll();

foreach ($rows as &$r) {
    $r['id']        = (int)$r['id'];
    $r['sender_id'] = (int)$r['sender_id'];
    $r['ts']        = (int)$r['ts'];
}
unset($r);
json_out(['messages' => $rows, 'chat_open' => true]);
