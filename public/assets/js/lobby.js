// Lobby: presence heartbeat, contact list, incoming call dialog, rejoin banner, recent chat.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var busy = false;
  var lastCall = null;
  var audioCtx = null;
  var ringTimer = null;
  var baseTitle = document.title;

  // ---- ringtone (generated, no audio file needed) ----
  function beep(freq, start, dur) {
    var o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, audioCtx.currentTime + start);
    g.gain.exponentialRampToValueAtTime(0.25, audioCtx.currentTime + start + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + start + dur);
    o.connect(g); g.connect(audioCtx.destination);
    o.start(audioCtx.currentTime + start); o.stop(audioCtx.currentTime + start + dur + 0.05);
  }
  function ringOnce() {
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      beep(880, 0, 0.35); beep(660, 0.45, 0.35);
    } catch (e) {}
  }
  function startRinging() {
    if (ringTimer) return;
    ringOnce();
    ringTimer = setInterval(ringOnce, 2200);
    document.title = '📞 Incoming call · IVS Meet';
  }
  function stopRinging() {
    if (ringTimer) { clearInterval(ringTimer); ringTimer = null; }
    document.title = baseTitle;
  }
  // Browsers only allow sound after a click; resume on the first interaction.
  document.addEventListener('click', function () { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); });

  // ---- rendering ----
  function renderContacts(d) {
    var ul = $('contacts');
    ul.innerHTML = '';
    if (!d.contacts.length) { ul.innerHTML = '<li class="muted">No contacts yet.</li>'; return; }
    d.contacts.forEach(function (c) {
      var li = document.createElement('li');
      li.className = 'contact';
      li.innerHTML =
        '<span class="avatar">' + initials(c.name) + '<i class="dot ' + (c.online ? 'on' : 'off') + '"></i></span>' +
        '<span class="contact-main"><b></b><small>' + (c.online ? 'Online' : 'Offline') + '</small></span>';
      li.querySelector('b').textContent = c.name;
      var btn = document.createElement('button');
      btn.className = 'btn btn-gold';
      btn.textContent = 'Call';
      btn.disabled = !c.online || !!d.call || busy;
      btn.title = d.call ? 'Finish your current call first' : (c.online ? 'Start a call' : 'Offline');
      btn.addEventListener('click', function () { startCall(c.id, btn); });
      li.appendChild(btn);
      ul.appendChild(li);
    });
  }

  function renderBanner(d) {
    var b = $('banner');
    var c = d.call;
    if (!c || (c.status === 'ringing' && c.role === 'callee')) { b.hidden = true; return; }
    b.hidden = false;
    var text = c.status === 'ringing' ? ('Calling ' + c.other_name + '…') : ('Call in progress with ' + c.other_name);
    b.innerHTML = '<span></span><a class="btn btn-gold" href="/room.php?call=' + c.id + '">' +
      (c.status === 'ringing' ? 'Return to call' : 'Rejoin call') + '</a>';
    b.firstChild.textContent = text;
  }

  var chatCountdown = null;
  function renderChat(d) {
    var card = $('chatCard');
    if (!d.chat || (d.call)) { card.hidden = true; return; }
    card.hidden = false;
    $('chatCardLink').href = '/room.php?call=' + d.chat.id;
    var left = d.chat.secs_left;
    $('chatCardText').textContent = 'Your chat with ' + d.chat.other_name + ' stays open for ' + fmtClock(left) + ' more.';
  }

  function renderIncoming(d) {
    var c = d.call;
    var show = c && c.status === 'ringing' && c.role === 'callee';
    $('incoming').hidden = !show;
    if (show) {
      $('incName').textContent = c.other_name;
      $('incAvatar').textContent = initials(c.other_name);
      $('btnAccept').onclick = function () { answer(c.id, true); };
      $('btnDecline').onclick = function () { answer(c.id, false); };
      startRinging();
    } else {
      stopRinging();
    }
  }

  async function startCall(id, btn) {
    busy = true; btn.disabled = true; btn.textContent = 'Calling…';
    try {
      var r = await api('/api/call_start.php', { callee_id: id });
      location.href = '/room.php?call=' + r.call_id;
    } catch (e) {
      busy = false; btn.textContent = 'Call';
      toast(e.message);
      tick();
    }
  }

  async function answer(callId, accept) {
    stopRinging();
    $('btnAccept').disabled = $('btnDecline').disabled = true;
    try {
      if (accept) {
        await api('/api/call_accept.php', { call_id: callId });
        location.href = '/room.php?call=' + callId;
      } else {
        await api('/api/call_decline.php', { call_id: callId });
        $('btnAccept').disabled = $('btnDecline').disabled = false;
        tick();
      }
    } catch (e) {
      toast(e.message);
      $('btnAccept').disabled = $('btnDecline').disabled = false;
      tick();
    }
  }

  async function tick() {
    try {
      var d = await api('/api/heartbeat.php', {});
      lastCall = d.call;
      renderContacts(d);
      renderBanner(d);
      renderChat(d);
      renderIncoming(d);
    } catch (e) { /* transient network error: try again on the next tick */ }
  }

  tick();
  setInterval(tick, 3000);
})();
