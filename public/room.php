<?php
declare(strict_types=1);
require __DIR__ . '/../lib/bootstrap.php';

$me     = require_login_page();
$csrf   = csrf_token();
$callId = (int)($_GET['call'] ?? 0);
$call   = $callId ? get_call_for_user($callId, (int)$me['id']) : null;

if (!$call) {
    header('Location: /lobby.php');
    exit;
}
?>
<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Call · IVS Meet</title>
  <meta name="csrf" content="<?= h($csrf) ?>">
  <script src="/assets/js/theme.js"></script>
  <link rel="stylesheet" href="/assets/css/app.css">
</head>
<body class="room-page">
  <header class="topbar">
    <div class="brand"><span class="brand-mark"></span><span>IVS <b>Meet</b></span></div>
    <div class="call-title"><span id="callTitle">Call with <?= h($call['other_name']) ?></span><span id="timer" class="timer" hidden>00:00</span></div>
    <div class="topbar-right">
      <span id="netBadge" class="net-badge" hidden></span>
      <a id="backLink" class="btn btn-ghost" href="/lobby.php" hidden>Back to lobby</a>
      <button class="icon-btn" id="themeBtn" aria-label="Toggle theme" title="Toggle theme"></button>
    </div>
  </header>

  <div class="room-body" id="roomBody">
    <!-- Step 1: device check -->
    <section id="prejoin" class="prejoin" hidden>
      <div class="card prejoin-card">
        <h2>Check your camera and microphone</h2>
        <p class="muted">Speak and watch the level bar. If you can see yourself and the bar moves, you are ready.</p>
        <div class="pre-grid">
          <div class="pre-video"><video id="preVideo" autoplay playsinline muted></video><div id="preNoCam" class="pre-nocam" hidden>No camera</div></div>
          <div class="pre-form">
            <label class="field"><span>Camera</span><select id="selCam"></select></label>
            <label class="field"><span>Microphone</span><select id="selMic"></select></label>
            <label class="field" id="spkRow"><span>Speaker</span><select id="selSpk"></select></label>
            <div class="field"><span>Microphone level</span><div class="meter"><div id="meterBar"></div></div></div>
            <div class="row">
              <button class="btn btn-ghost" id="btnTone" type="button">Play test sound</button>
            </div>
            <div id="preError" class="alert" hidden></div>
            <div class="row">
              <a class="btn btn-ghost" href="/lobby.php" id="btnBack">Back to lobby</a>
              <button class="btn btn-gold" id="btnJoin" type="button" disabled>Join call</button>
            </div>
          </div>
        </div>
      </div>
      <audio id="toneAudio" hidden></audio>
    </section>

    <!-- Step 2: the call -->
    <section id="callView" class="call-view" hidden>
      <div id="tiles" class="tiles"></div>
      <div id="waiting" class="waiting" hidden></div>
      <div id="shareBanner" class="share-banner" hidden>You are sharing your screen</div>
      <div id="reactions" class="reactions"></div>
      <div id="overlay" class="overlay" hidden>
        <div class="overlay-card">
          <div class="avatar xl pulse" id="ovAvatar">?</div>
          <h3 id="ovTitle"></h3>
          <p class="muted" id="ovText"></p>
          <div class="row center-row" id="ovActions"></div>
        </div>
      </div>
    </section>

    <!-- Chat -->
    <aside id="chatPanel" class="chat" hidden>
      <div class="chat-head">
        <b>Chat</b>
        <span id="chatInfo" class="muted small"></span>
        <button class="icon-btn" id="chatClose" aria-label="Close chat">✕</button>
      </div>
      <div id="chatList" class="chat-list"></div>
      <form id="chatForm" class="chat-form" autocomplete="off">
        <input id="chatInput" maxlength="500" placeholder="Type a message…">
        <button class="btn btn-gold" type="submit">Send</button>
      </form>
    </aside>
  </div>

  <!-- Control bar -->
  <footer id="controls" class="controls" hidden>
    <button class="ctl" id="btnMic" title="Mute / unmute"></button>
    <button class="ctl" id="btnCam" title="Camera on / off"></button>
    <button class="ctl" id="btnShare" title="Share your screen"></button>
    <div class="ctl-wrap">
      <button class="ctl" id="btnEmoji" title="Reactions"></button>
      <div id="emojiPop" class="emoji-pop" hidden></div>
    </div>
    <button class="ctl" id="btnHand" title="Raise hand">✋</button>
    <button class="ctl" id="btnChat" title="Chat"><span id="chatBadge" class="badge" hidden>0</span></button>
    <button class="ctl ctl-end" id="btnEnd" title="End call"></button>
  </footer>

  <script>
    window.CALL_ID = <?= (int)$call['id'] ?>;
    window.CALL_BOOT = <?= json_encode([
        'status'         => $call['status'],
        'role'           => $call['role'],
        'other_name'     => $call['other_name'],
        'chat_open'      => $call['chat_open'],
        'chat_secs_left' => $call['chat_secs_left'],
        'me'             => ['uid' => 'u' . $me['id'], 'id' => (int)$me['id'], 'name' => $me['display_name']],
    ]) ?>;
  </script>
  <script src="https://web-broadcast.live-video.net/1.36.0/amazon-ivs-web-broadcast.js"></script>
  <script src="/assets/js/common.js"></script>
  <script src="/assets/js/room.js"></script>
</body>
</html>
