<?php
// Usage: php cli/seed.php                      (password for both users: test123)
//        SEED_PASSWORD='something-stronger' php cli/seed.php   (use your own password instead)
// Creates (or resets) the two hardcoded POC users.
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

$users = [
    ['chidambaram.k@cloudworkmates.com', 'Chitu'],
    ['dharmesh@cloudworkmates.com',      'Dharmesh Prabhu'],
];
$password = getenv('SEED_PASSWORD') ?: 'test123';
$hash = password_hash($password, PASSWORD_DEFAULT);

foreach ($users as [$email, $name]) {
    q(
        'INSERT INTO users (email, display_name, password_hash) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE display_name = VALUES(display_name),
                                 password_hash = VALUES(password_hash),
                                 failed_logins = 0, locked_until = NULL',
        [$email, $name, $hash]
    );
    echo "Seeded: $name <$email>\n";
}
echo ($password === 'test123' ? "Password: test123 (default)\n" : "Password set from SEED_PASSWORD\n");
