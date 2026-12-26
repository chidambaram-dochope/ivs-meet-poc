<?php
declare(strict_types=1);
require __DIR__ . '/../../lib/bootstrap.php';

[$me, $in] = api_init();

q('UPDATE users SET last_seen = NOW() WHERE id = ?', [$me['id']]);
expire_ringing();

$win = (int)cfg('online_window');
$ret = (int)cfg('chat_retention_min');

// Contacts (only one other user in this POC, but the code handles many).
$contacts = q(
    "SELECT id, display_name AS name,
            (last_seen IS NOT NULL AND last_seen > NOW() - INTERVAL $win SECOND) AS online
     FROM users WHERE id <> ? ORDER BY display_name",
    [$me['id']]
)->fetchAll();
foreach ($contacts as &$c) {
    $c['id'] = (int)$c['id'];
    $c['online'] = (bool)(int)$c['online'];
}
unset($c);

// A call that is ringing or active for this user.
$call = null;
$curId = q(
    "SELECT id FROM calls WHERE (caller_id = ? OR callee_id = ?) AND status IN ('ringing','active')
     ORDER BY id DESC LIMIT 1",
    [$me['id'], $me['id']]
)->fetchColumn();
if ($curId) {
    $c = get_call_for_user((int)$curId, $me['id']);
    if ($c) {
        $call = ['id' => $c['id'], 'status' => $c['status'], 'role' => $c['role'], 'other_name' => $c['other_name']];
    }
}

// The most recent ended call whose chat is still open.
$chat = null;
$recentId = q(
    "SELECT id FROM calls WHERE (caller_id = ? OR callee_id = ?) AND status = 'ended'
       AND ended_at > NOW() - INTERVAL $ret MINUTE ORDER BY id DESC LIMIT 1",
    [$me['id'], $me['id']]
)->fetchColumn();
if ($recentId) {
    $c = get_call_for_user((int)$recentId, $me['id']);
    if ($c && $c['chat_open']) {
        $chat = ['id' => $c['id'], 'other_name' => $c['other_name'], 'secs_left' => $c['chat_secs_left']];
    }
}

// Optional: status of one specific call (used by the call room page).
$watch = null;
if (!empty($in['watch_call'])) {
    $w = get_call_for_user((int)$in['watch_call'], $me['id']);
    if ($w) {
        $watch = [
            'id' => $w['id'], 'status' => $w['status'], 'other_name' => $w['other_name'],
            'chat_open' => $w['chat_open'], 'chat_secs_left' => $w['chat_secs_left'],
        ];
    }
}

json_out(['me' => $me, 'contacts' => $contacts, 'call' => $call, 'chat' => $chat, 'watch' => $watch]);
