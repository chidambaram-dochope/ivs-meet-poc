<?php
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

$me   = require_login_page();
$csrf = csrf_token();
?>
<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Lobby · IVS Meet</title>
  <meta name="csrf" content="<?= h($csrf) ?>">
  <script src="/assets/js/theme.js"></script>
  <link rel="stylesheet" href="/assets/css/app.css">
</head>
<body>
  <header class="topbar">
    <div class="brand"><span class="brand-mark"></span><span>IVS <b>Meet</b></span></div>
    <div class="topbar-right">
      <span class="user-chip"><span class="avatar sm"><?= h(mb_strtoupper(mb_substr($me['display_name'], 0, 1))) ?></span><?= h($me['display_name']) ?></span>
      <button class="icon-btn" id="themeBtn" aria-label="Toggle theme" title="Toggle theme"></button>
      <form method="post" action="/api/logout.php" class="inline">
        <input type="hidden" name="_csrf" value="<?= h($csrf) ?>">
        <button class="btn btn-ghost" type="submit">Sign out</button>
      </form>
    </div>
  </header>

  <main class="container">
    <div id="banner" class="banner" hidden></div>

    <section class="card">
      <h2>Contacts</h2>
      <p class="muted">Start a call with anyone who shows as online.</p>
      <ul id="contacts" class="contacts"><li class="muted">Loading…</li></ul>
    </section>

    <section class="card" id="chatCard" hidden>
      <h2>Recent chat</h2>
      <p class="muted" id="chatCardText"></p>
      <a class="btn btn-violet" id="chatCardLink" href="#">Open chat</a>
    </section>
  </main>

  <!-- Incoming call dialog -->
  <div id="incoming" class="modal" hidden>
    <div class="modal-card">
      <div class="avatar xl pulse" id="incAvatar">?</div>
      <h3 id="incName">Incoming call</h3>
      <p class="muted">is calling you…</p>
      <div class="row center-row">
        <button class="btn btn-danger" id="btnDecline">Decline</button>
        <button class="btn btn-gold" id="btnAccept">Accept</button>
      </div>
    </div>
  </div>

  <script src="/assets/js/common.js"></script>
  <script src="/assets/js/lobby.js"></script>
</body>
</html>
