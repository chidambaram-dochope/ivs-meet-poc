<?php
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

if (current_user()) {
    header('Location: /lobby.php');
    exit;
}

$error = '';

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    if (!csrf_valid()) {
        $error = 'Your session expired. Please try again.';
    } else {
        $email = strtolower(trim((string)($_POST['email'] ?? '')));
        $pass  = (string)($_POST['password'] ?? '');
        $u     = q('SELECT * FROM users WHERE email = ?', [$email])->fetch();

        if (!$u) {
            usleep(400000);
            $error = 'Invalid email or password.';
        } else {
            $locked = (bool)(int)q('SELECT (locked_until IS NOT NULL AND locked_until > NOW()) FROM users WHERE id = ?', [$u['id']])->fetchColumn();
            if ($locked) {
                $error = 'Too many failed attempts. Please try again in a few minutes.';
            } elseif (password_verify($pass, $u['password_hash'])) {
                q('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', [$u['id']]);
                session_regenerate_id(true);
                $_SESSION['uid']  = (int)$u['id'];
                $_SESSION['csrf'] = bin2hex(random_bytes(32));
                header('Location: /lobby.php');
                exit;
            } else {
                $fails = (int)$u['failed_logins'] + 1;
                if ($fails >= 5) {
                    q('UPDATE users SET failed_logins = 0, locked_until = NOW() + INTERVAL 5 MINUTE WHERE id = ?', [$u['id']]);
                } else {
                    q('UPDATE users SET failed_logins = ? WHERE id = ?', [$fails, $u['id']]);
                }
                usleep(400000);
                $error = 'Invalid email or password.';
            }
        }
    }
}
$csrf = csrf_token();
?>
<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sign in · IVS Meet</title>
  <meta name="csrf" content="<?= h($csrf) ?>">
  <script src="/assets/js/theme.js"></script>
  <link rel="stylesheet" href="/assets/css/app.css">
</head>
<body class="auth-page">
  <button class="icon-btn theme-toggle" id="themeBtn" aria-label="Toggle theme" title="Toggle theme"></button>
  <main class="auth-card">
    <div class="brand brand-lg"><span class="brand-mark"></span><span>IVS <b>Meet</b></span></div>
    <p class="muted center">Private 1:1 video calls and chat</p>

    <?php if ($error): ?>
      <div class="alert"><?= h($error) ?></div>
    <?php endif; ?>

    <form method="post" autocomplete="on">
      <input type="hidden" name="_csrf" value="<?= h($csrf) ?>">
      <label class="field">
        <span>Email</span>
        <input type="email" name="email" required autofocus autocomplete="username" placeholder="you@company.com">
      </label>
      <label class="field">
        <span>Password</span>
        <input type="password" name="password" required autocomplete="current-password" placeholder="••••••••">
      </label>
      <button class="btn btn-gold btn-block" type="submit">Sign in</button>
    </form>
    <p class="muted center small">Internal proof of concept · Amazon IVS</p>
  </main>
</body>
</html>
