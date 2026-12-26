<?php
// Usage: php cli/test_aws.php
// Smoke test: proves the instance role + region work for IVS Real-Time and IVS Chat.
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

echo "Region: " . cfg('aws_region') . "\n";

$stage = ivs_create_stage('smoke-test-' . time());
echo "Stage created:  $stage\n";
$tok = ivs_participant_token($stage, 'u0', 'Smoke Test');
echo "Stage token OK: " . strlen($tok) . " chars\n";
ivs_delete_stage($stage);
echo "Stage deleted\n";

$room = chat_create_room('smoke-test-' . time());
echo "Chat room created:  $room\n";
$ct = chat_token($room, 'u0', 'Smoke Test');
echo "Chat token OK:  " . strlen($ct) . " chars\n";
chat_delete_room($room);
echo "Chat room deleted\n";

echo "\nALL GOOD: IVS Real-Time and IVS Chat are reachable from this server.\n";
