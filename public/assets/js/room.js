// Call room: device check, IVS Stage (video/audio), IVS Chat (text, reactions, hand), screen share.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var CALL_ID = window.CALL_ID;
  var BOOT = window.CALL_BOOT;
  var SDK = window.IVSBroadcastClient || {};
  var Stage = SDK.Stage, LocalStageStream = SDK.LocalStageStream;
  var SubscribeType = SDK.SubscribeType, StageEvents = SDK.StageEvents;

  var EMOJIS = ['👍', '👏', '❤️', '😂', '🎉', '😮'];
  var ICON = {
    mic: '<path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>',
    micOff: '<line x1="1" y1="1" x2="23" y2="23"/><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/>',
    cam: '<polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>',
    camOff: '<path d="M16 16v1a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2m5.66 0H14a2 2 0 0 1 2 2v3.34l1 1L23 7v10"/><line x1="1" y1="1" x2="23" y2="23"/>',
    screen: '<rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>',
    smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    end: '<path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.42 19.42 0 0 1-3.33-2.67m-2.67-3.34a19.79 19.79 0 0 1-3.07-8.63A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91"/><line x1="23" y1="1" x2="1" y2="23"/>'
  };
  function svg(inner) {
    return '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + inner + '</svg>';
  }

  var S = {
    me: BOOT.me, other: BOOT.other_name, status: BOOT.status, role: BOOT.role,
    cam: null, localAudio: null, localVideo: null,
    hasMic: false, hasCam: false, micOn: true, camOn: true, hand: false,
    stage: null, screen: null, tiles: {}, remoteTileId: null,
    ws: null, wsUrl: '', chatWanted: false, chatVisible: false, unread: 0,
    peer: { mic: true, cam: true, hand: false },
    joined: false, ended: false, iCancelled: false,
    spk: '', preCtx: null, meterSrc: null, meterRaf: 0,
    timerStart: 0, timerInt: null, chatTimer: null
  };

  // ---------- small helpers ----------
  function show(id) { $(id).hidden = false; }
  function hide(id) { $(id).hidden = true; }
  function pUid(p) {
    return p.userId || (p.attributes && p.attributes.uid) || (p.info && p.info.userInfo && p.info.userInfo.userId) || '';
  }
  function pIsScreen(p) {
    return (p.attributes && p.attributes.screen === '1') || /-screen$/.test(pUid(p));
  }
  function applySink(el) {
    if (S.spk && el && typeof el.setSinkId === 'function') el.setSinkId(S.spk).catch(function () {});
  }
  function friendlyMediaError(e) {
    var n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Permission was blocked. Allow camera and microphone in the browser address bar, then reload this page.';
    if (n === 'NotFoundError') return 'No camera or microphone was found.';
    if (n === 'NotReadableError') return 'Your camera or microphone is being used by another application.';
    return (e && e.message) || 'Could not access the camera or microphone.';
  }
  function preError(msg) {
    var el = $('preError');
    el.textContent = msg;
    el.hidden = !msg;
  }

  // ---------- overlay ----------
  function showOverlay(o) {
    show('overlay');
    $('ovAvatar').textContent = initials(o.avatar || '');
    $('ovAvatar').classList.toggle('pulse', !!o.pulse);
    $('ovTitle').textContent = o.title || '';
    $('ovText').textContent = o.text || '';
    var box = $('ovActions');
    box.innerHTML = '';
    (o.actions || []).forEach(function (a) {
      var b = document.createElement(a.href ? 'a' : 'button');
      b.className = 'btn ' + (a.cls || 'btn-gold');
      b.textContent = a.label;
      if (a.href) b.href = a.href; else b.onclick = a.onClick;
      box.appendChild(b);
    });
  }
  function hideOverlay() { hide('overlay'); }

  // ---------- pre-join device check ----------
  async function initPrejoin() {
    show('prejoin');
    if (!SDK.Stage) { preError('Could not load the IVS video library. Check your network and reload.'); return; }
    if (!window.isSecureContext) {
      preError('This page is not secure (HTTPS), so the browser blocks the camera and microphone. Open the site with https:// and accept the certificate warning.');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      preError('This browser cannot use the camera or microphone. Open the site over HTTPS in a current browser.');
      return;
    }
    if (!('setSinkId' in HTMLMediaElement.prototype)) hide('spkRow');
    $('selCam').onchange = openPreview;
    $('selMic').onchange = openPreview;
    $('selSpk').onchange = function () { S.spk = $('selSpk').value; applySink($('toneAudio')); };
    $('btnTone').onclick = playTone;
    $('btnJoin').onclick = joinCall;
    $('btnBack').onclick = function (e) {
      if (S.status === 'ringing' && S.role === 'caller') {
        e.preventDefault();
        api('/api/call_end.php', { call_id: CALL_ID }).catch(function () {}).then(function () { location.href = '/lobby.php'; });
      }
    };
    await openPreview();
  }

  function stopPreviewTracks() {
    if (S.cam) S.cam.getTracks().forEach(function (t) { t.stop(); });
    S.cam = null;
    stopMeter();
  }

  async function openPreview() {
    stopPreviewTracks();
    preError('');
    $('btnJoin').disabled = true;
    var camId = $('selCam').value, micId = $('selMic').value;
    var audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    if (micId) audio.deviceId = { exact: micId };
    var video = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
    if (camId) video.deviceId = { exact: camId };

    var stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: audio, video: video });
      $('preNoCam').hidden = true;
    } catch (e1) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: audio, video: false });
        $('preNoCam').hidden = false;
        preError('No camera is available. You can still join with audio only.');
      } catch (e2) {
        preError(friendlyMediaError(e2));
        return;
      }
    }
    S.cam = stream;
    $('preVideo').srcObject = stream;
    await fillDevices(stream);
    startMeter(stream);
    $('btnJoin').disabled = false;
  }

  function fill(sel, list, current) {
    sel.innerHTML = '';
    list.forEach(function (d, i) {
      var o = document.createElement('option');
      o.value = d.deviceId;
      o.textContent = d.label || (sel.id + ' ' + (i + 1));
      if (d.deviceId === current) o.selected = true;
      sel.appendChild(o);
    });
  }
  function trackDevice(t) { return t && t.getSettings ? t.getSettings().deviceId : ''; }
  async function fillDevices(stream) {
    var devs = await navigator.mediaDevices.enumerateDevices();
    fill($('selCam'), devs.filter(function (d) { return d.kind === 'videoinput'; }), trackDevice(stream.getVideoTracks()[0]));
    fill($('selMic'), devs.filter(function (d) { return d.kind === 'audioinput'; }), trackDevice(stream.getAudioTracks()[0]));
    fill($('selSpk'), devs.filter(function (d) { return d.kind === 'audiooutput'; }), S.spk);
    if (!S.spk && $('selSpk').value) S.spk = $('selSpk').value;
  }

  function audioCtx() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!S.preCtx) S.preCtx = new Ctx();
    if (S.preCtx.state === 'suspended') S.preCtx.resume();
    return S.preCtx;
  }
  document.addEventListener('click', function () { if (S.preCtx && S.preCtx.state === 'suspended') S.preCtx.resume(); });

  function startMeter(stream) {
    stopMeter();
    if (!stream.getAudioTracks().length) return;
    try {
      var ctx = audioCtx();
      var src = ctx.createMediaStreamSource(stream);
      var an = ctx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);              // analyser is not connected to speakers, so there is no feedback
      S.meterSrc = src;
      var buf = new Uint8Array(an.fftSize);
      (function loop() {
        an.getByteTimeDomainData(buf);
        var sum = 0;
        for (var i = 0; i < buf.length; i++) { var v = (buf[i] - 128) / 128; sum += v * v; }
        var rms = Math.sqrt(sum / buf.length);
        $('meterBar').style.width = Math.min(100, Math.round(rms * 400)) + '%';
        S.meterRaf = requestAnimationFrame(loop);
      })();
    } catch (e) { /* meter is optional */ }
  }
  function stopMeter() {
    cancelAnimationFrame(S.meterRaf);
    if (S.meterSrc) { try { S.meterSrc.disconnect(); } catch (e) {} S.meterSrc = null; }
    var bar = $('meterBar');
    if (bar) bar.style.width = '0%';
  }

  function playTone() {
    var ctx = audioCtx();
    var dest = ctx.createMediaStreamDestination();
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = 440; g.gain.value = 0.2;
    o.connect(g); g.connect(dest);
    var a = $('toneAudio');
    a.srcObject = dest.stream;
    applySink(a);
    a.play().catch(function () {});
    o.start();
    setTimeout(function () { o.stop(); a.pause(); a.srcObject = null; }, 800);
  }

  // ---------- join ----------
  async function joinCall() {
    var btn = $('btnJoin');
    btn.disabled = true; btn.textContent = 'Joining…';
    audioCtx();
    stopMeter();
    var tok;
    try {
      tok = await api('/api/call_tokens.php', { call_id: CALL_ID });
    } catch (e) {
      preError(e.message); btn.disabled = false; btn.textContent = 'Join call'; return;
    }
    if (!tok.stage_token) {
      preError('This call is no longer active.');
      heartbeat();
      return;
    }
    S.me = { uid: tok.my_uid, id: BOOT.me.id, name: tok.my_name };
    S.other = tok.other_name;
    S.status = tok.status;
    S.wsUrl = tok.chat_ws;

    var aT = S.cam.getAudioTracks()[0], vT = S.cam.getVideoTracks()[0];
    S.hasMic = !!aT; S.hasCam = !!vT;
    S.localAudio = aT ? new LocalStageStream(aT) : null;
    S.localVideo = vT ? new LocalStageStream(vT) : null;

    hide('prejoin');
    show('callView');
    show('controls');
    buildSelfTile();
    updateCtl();

    try {
      await joinStage(tok.stage_token);
      S.joined = true;
    } catch (e) {
      toast('Could not join the call: ' + e.message, 6000);
      showOverlay({
        title: 'Could not join', text: e.message, avatar: S.other,
        actions: [{ label: 'Try again', onClick: function () { location.reload(); } }, { label: 'Back to lobby', href: '/lobby.php', cls: 'btn-ghost' }]
      });
      return;
    }

    S.chatWanted = true;
    loadHistory().then(function () { connectChat(tok.chat_token); });
    updateWaiting();
    handleStatus(S.status);
  }

  async function joinStage(token) {
    var strategy = {
      stageStreamsToPublish: function () { return [S.localAudio, S.localVideo].filter(Boolean); },
      shouldPublishParticipant: function () { return true; },
      shouldSubscribeToParticipant: function (p) {
        // Do not play back my own screen share to myself.
        return pUid(p) === S.me.uid + '-screen' ? SubscribeType.NONE : SubscribeType.AUDIO_VIDEO;
      }
    };
    var stage = new Stage(token, strategy);
    stage.on(StageEvents.STAGE_PARTICIPANT_STREAMS_ADDED, onStreamsAdded);
    stage.on(StageEvents.STAGE_PARTICIPANT_STREAMS_REMOVED, onStreamsRemoved);
    stage.on(StageEvents.STAGE_PARTICIPANT_LEFT, function (p) { removeTile(p.id); });
    stage.on(StageEvents.STAGE_PARTICIPANT_JOINED, function (p) { if (!p.isLocal) setTimeout(sendMedia, 1000); });
    stage.on(StageEvents.STAGE_CONNECTION_STATE_CHANGED, onConn);
    S.stage = stage;
    await stage.join();
  }

  function onConn(state) {
    var s = String(state).toLowerCase();
    var badge = $('netBadge');
    if (s === 'connected') { badge.hidden = true; return; }
    badge.hidden = false;
    badge.textContent = s === 'connecting' ? 'Connecting…' : 'Connection lost';
    badge.className = 'net-badge ' + (s === 'connecting' ? 'warn' : 'bad');
  }

  // ---------- tiles ----------
  function ensureTile(key, opts) {
    if (S.tiles[key]) return S.tiles[key];
    var el = document.createElement('div');
    el.className = 'tile' + (opts.isScreen ? ' screen' : '') + (opts.isSelf ? ' self' : '');
    el.innerHTML = '<video autoplay playsinline></video><div class="avatar xl"></div>' +
      '<div class="tlabel"><span class="tname"></span><span class="tstat"></span></div>';
    var v = el.querySelector('video');
    if (opts.isSelf) { v.muted = true; v.classList.add('mirror'); }
    el.querySelector('.avatar').textContent = initials(opts.name);
    el.querySelector('.tname').textContent = opts.isSelf ? 'You' : opts.name;
    $('tiles').appendChild(el);
    var t = { el: el, video: v, media: new MediaStream(), opts: opts };
    v.srcObject = t.media;
    if (!opts.isSelf) applySink(v);
    S.tiles[key] = t;
    layoutTiles();
    return t;
  }

  function buildSelfTile() {
    var t = ensureTile('self', { name: S.me.name, isSelf: true });
    S.cam.getVideoTracks().forEach(function (tr) { t.media.addTrack(tr); });
    t.video.play().catch(function () {});
    updateTile('self');
  }

  function layoutTiles() {
    var keys = Object.keys(S.tiles);
    var hasScreen = keys.some(function (k) { return S.tiles[k].opts.isScreen; });
    var tiles = $('tiles');
    tiles.classList.toggle('has-screen', hasScreen);
    tiles.setAttribute('data-n', String(keys.length));
  }

  function updateTile(key) {
    var t = S.tiles[key];
    if (!t) return;
    var noVideo, stat = '';
    if (t.opts.isSelf) {
      noVideo = !S.hasCam || !S.camOn;
      if (!S.micOn) stat += '🔇 ';
      if (S.hand) stat += '✋';
    } else if (t.opts.isScreen) {
      noVideo = t.media.getVideoTracks().length === 0;
    } else {
      noVideo = t.media.getVideoTracks().length === 0 || !S.peer.cam;
      if (!S.peer.mic) stat += '🔇 ';
      if (S.peer.hand) stat += '✋';
    }
    t.el.classList.toggle('novideo', !!noVideo);
    t.el.querySelector('.tstat').textContent = stat;
  }

  function onStreamsAdded(p, streams) {
    if (p.isLocal) return;
    var isScreen = pIsScreen(p);
    var name = (p.attributes && p.attributes.displayName) || S.other;
    var t = ensureTile(p.id, { name: name, isScreen: isScreen });
    streams.forEach(function (s) { if (s.mediaStreamTrack) t.media.addTrack(s.mediaStreamTrack); });
    t.video.play().catch(function () {});
    if (!isScreen) S.remoteTileId = p.id;
    updateTile(p.id);
    updateWaiting();
  }

  function onStreamsRemoved(p, streams) {
    var t = S.tiles[p.id];
    if (!t) return;
    streams.forEach(function (s) { if (s.mediaStreamTrack) t.media.removeTrack(s.mediaStreamTrack); });
    updateTile(p.id);
  }

  function removeTile(id) {
    var t = S.tiles[id];
    if (!t) return;
    t.el.remove();
    delete S.tiles[id];
    if (S.remoteTileId === id) S.remoteTileId = null;
    layoutTiles();
    updateWaiting();
  }

  function updateWaiting() {
    var hasRemote = Object.keys(S.tiles).some(function (k) { return k !== 'self' && !S.tiles[k].opts.isScreen; });
    var w = $('waiting');
    w.hidden = hasRemote || !S.joined || S.status !== 'active';
    w.textContent = 'Waiting for ' + S.other + ' to join…';
  }

  // ---------- controls ----------
  function updateCtl() {
    $('btnMic').innerHTML = svg(S.micOn ? ICON.mic : ICON.micOff);
    $('btnMic').classList.toggle('off', !S.micOn);
    $('btnMic').disabled = !S.hasMic;
    $('btnCam').innerHTML = svg(S.camOn && S.hasCam ? ICON.cam : ICON.camOff);
    $('btnCam').classList.toggle('off', !S.camOn || !S.hasCam);
    $('btnCam').disabled = !S.hasCam;
    $('btnShare').innerHTML = svg(ICON.screen);
    $('btnShare').classList.toggle('on', !!S.screen);
    $('btnEmoji').innerHTML = svg(ICON.smile);
    $('btnHand').classList.toggle('on', S.hand);
    var badge = $('chatBadge');
    $('btnChat').innerHTML = svg(ICON.chat);
    $('btnChat').appendChild(badge);
    badge.hidden = S.unread === 0;
    badge.textContent = String(S.unread);
    $('btnChat').classList.toggle('on', S.chatVisible);
    $('btnEnd').innerHTML = svg(ICON.end);
  }

  function wireControls() {
    $('btnMic').onclick = function () {
      if (!S.localAudio) return;
      S.micOn = !S.micOn;
      S.localAudio.setMuted(!S.micOn);
      updateCtl(); updateTile('self'); sendMedia();
    };
    $('btnCam').onclick = function () {
      if (!S.localVideo) return;
      S.camOn = !S.camOn;
      S.localVideo.setMuted(!S.camOn);
      updateCtl(); updateTile('self'); sendMedia();
    };
    $('btnShare').onclick = function () { if (S.screen) stopShare(); else startShare(); };
    $('btnHand').onclick = function () {
      S.hand = !S.hand;
      updateCtl(); updateTile('self'); sendMedia();
      toast(S.hand ? 'Your hand is raised' : 'Hand lowered', 1800);
    };
    $('btnChat').onclick = function () { setChatVisible(!S.chatVisible); };
    $('chatClose').onclick = function () { if (!document.body.classList.contains('chat-only')) setChatVisible(false); };
    $('btnEnd').onclick = endCall;

    var pop = $('emojiPop');
    EMOJIS.forEach(function (e) {
      var b = document.createElement('button');
      b.type = 'button'; b.textContent = e;
      b.onclick = function () { chatSend(e, { type: 'reaction' }); pop.hidden = true; };
      pop.appendChild(b);
    });
    $('btnEmoji').onclick = function (ev) { ev.stopPropagation(); pop.hidden = !pop.hidden; };
    document.addEventListener('click', function () { pop.hidden = true; });
  }

  async function endCall() {
    if (S.status === 'ringing' && S.role === 'caller') S.iCancelled = true;
    $('btnEnd').disabled = true;
    try { await api('/api/call_end.php', { call_id: CALL_ID }); } catch (e) { toast(e.message); }
    heartbeat();
  }

  // ---------- screen share ----------
  async function startShare() {
    if (!navigator.mediaDevices.getDisplayMedia) { toast('Screen sharing is not supported in this browser.'); return; }
    var disp;
    try {
      // IVS Real-Time limits width x height to 1280 x 720.
      disp = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 15 } },
        audio: false
      });
    } catch (e) { return; }   // user cancelled the picker
    var track = disp.getVideoTracks()[0];
    try {
      var r = await api('/api/screen_token.php', { call_id: CALL_ID });
      var ls = new LocalStageStream(track);
      var st = new Stage(r.stage_token, {
        stageStreamsToPublish: function () { return [ls]; },
        shouldPublishParticipant: function () { return true; },
        shouldSubscribeToParticipant: function () { return SubscribeType.NONE; }
      });
      await st.join();
      S.screen = { stage: st, track: track };
      track.addEventListener('ended', stopShare);
      show('shareBanner');
      updateCtl();
    } catch (e) {
      track.stop();
      toast('Could not start screen share: ' + e.message, 5000);
    }
  }
  function stopShare() {
    if (!S.screen) return;
    var s = S.screen;
    S.screen = null;
    try { s.stage.leave(); } catch (e) {}
    try { s.track.stop(); } catch (e) {}
    hide('shareBanner');
    updateCtl();
  }

  // ---------- chat (IVS Chat WebSocket) ----------
  function chatSend(content, attrs) {
    if (!S.ws || S.ws.readyState !== 1) return false;
    var id = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random();
    S.ws.send(JSON.stringify({ Action: 'SEND_MESSAGE', RequestId: id, Content: content, Attributes: attrs }));
    return true;
  }
  function sendMedia() {
    if (!S.joined) return;
    chatSend('state', { type: 'media', mic: S.micOn ? '1' : '0', cam: S.camOn ? '1' : '0', hand: S.hand ? '1' : '0' });
  }

  async function connectChat(token) {
    if (!S.chatWanted) return;
    try {
      if (!token) {
        var t = await api('/api/call_tokens.php', { call_id: CALL_ID, only: 'chat' });
        token = t.chat_token;
        S.wsUrl = t.chat_ws;
      }
      if (!token) { closeChat('Chat closed'); return; }
      var ws = new WebSocket(S.wsUrl, token);
      ws.onopen = function () { setChatInfo(''); sendMedia(); };
      ws.onmessage = function (ev) { try { onChatMsg(JSON.parse(ev.data)); } catch (e) {} };
      ws.onclose = function () { if (S.chatWanted) setTimeout(function () { connectChat(null); }, 2000); };
      S.ws = ws;
    } catch (e) {
      setTimeout(function () { connectChat(null); }, 3000);
    }
  }

  function closeChat(label) {
    S.chatWanted = false;
    if (S.ws) { try { S.ws.close(); } catch (e) {} }
    $('chatInput').disabled = true;
    $('chatForm').querySelector('button').disabled = true;
    setChatInfo(label || 'Chat closed');
  }
  function setChatInfo(t) { $('chatInfo').textContent = t || ''; }

  function onChatMsg(m) {
    if (m.Type !== 'MESSAGE') return;
    var a = m.Attributes || {};
    var type = a.type || 'text';
    var sender = m.Sender || {};
    var mine = sender.UserId === S.me.uid;
    var name = (sender.Attributes && sender.Attributes.displayName) || '';

    if (type === 'text') {
      addMsg({ mine: mine, name: name, body: m.Content, ts: m.SendTime ? Date.parse(m.SendTime) / 1000 : Date.now() / 1000 });
    } else if (type === 'reaction') {
      floatEmoji(m.Content);
    } else if (type === 'media' && !mine) {
      var wasUp = S.peer.hand;
      S.peer = { mic: a.mic !== '0', cam: a.cam !== '0', hand: a.hand === '1' };
      if (S.peer.hand && !wasUp) toast('✋ ' + S.other + ' raised their hand', 3500);
      if (S.remoteTileId) updateTile(S.remoteTileId);
    }
  }

  function addMsg(m) {
    var list = $('chatList');
    var row = document.createElement('div');
    row.className = 'msg ' + (m.mine ? 'mine' : 'theirs');
    var meta = document.createElement('div');
    meta.className = 'meta';
    var time = new Date(m.ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    meta.textContent = (m.mine ? 'You' : m.name) + ' · ' + time;
    var bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = m.body;
    row.appendChild(meta); row.appendChild(bubble);
    list.appendChild(row);
    list.scrollTop = list.scrollHeight;
    if (!m.mine && !S.chatVisible) { S.unread++; updateCtl(); }
  }
  function addSystemMsg(text) {
    var d = document.createElement('div');
    d.className = 'sys';
    d.textContent = text;
    $('chatList').appendChild(d);
    $('chatList').scrollTop = $('chatList').scrollHeight;
  }

  async function loadHistory() {
    try {
      var r = await api('/api/chat_history.php', { call_id: CALL_ID });
      r.messages.forEach(function (m) {
        addMsg({ mine: m.sender_id === BOOT.me.id, name: m.name, body: m.body, ts: m.ts });
      });
      S.unread = 0;
    } catch (e) { /* history is a nice-to-have */ }
  }

  function setChatVisible(v) {
    S.chatVisible = v;
    $('chatPanel').hidden = !v;
    $('roomBody').classList.toggle('chat-open', v);
    if (v) {
      S.unread = 0;
      $('chatList').scrollTop = $('chatList').scrollHeight;
      $('chatInput').focus();
    }
    updateCtl();
  }

  function floatEmoji(emoji) {
    if (document.body.classList.contains('chat-only')) return;
    var el = document.createElement('div');
    el.className = 'float-emoji';
    el.textContent = emoji;
    el.style.left = (10 + Math.random() * 80) + '%';
    $('reactions').appendChild(el);
    setTimeout(function () { el.remove(); }, 3200);
  }

  // ---------- call status (driven by the heartbeat) ----------
  function startTimer() {
    if (S.timerInt) return;
    S.timerStart = Date.now();
    show('timer');
    S.timerInt = setInterval(function () { $('timer').textContent = fmtClock((Date.now() - S.timerStart) / 1000); }, 1000);
  }
  function stopTimer() { if (S.timerInt) { clearInterval(S.timerInt); S.timerInt = null; } }

  function leaveAll() {
    stopShare();
    if (S.stage) { try { S.stage.leave(); } catch (e) {} S.stage = null; }
    stopPreviewTracks();
    stopTimer();
    Object.keys(S.tiles).forEach(function (k) { S.tiles[k].el.remove(); delete S.tiles[k]; });
    layoutTiles();
    hide('waiting');
    hide('netBadge');
  }

  function handleStatus(st) {
    S.status = st;
    if (st === 'ringing' && S.joined) {
      showOverlay({
        title: 'Calling ' + S.other + '…', text: 'Waiting for them to answer.', avatar: S.other, pulse: true,
        actions: [{ label: 'Cancel call', cls: 'btn-danger', onClick: endCall }]
      });
    } else if (st === 'active') {
      hideOverlay();
      if (S.joined) startTimer();
      updateWaiting();
    }
  }

  function handleWatch(w) {
    if (!w || S.ended) return;
    if (w.status === 'ringing' || w.status === 'active') { handleStatus(w.status); return; }

    S.ended = true;
    S.status = w.status;
    leaveAll();
    hide('prejoin');

    if (w.status === 'ended' && w.chat_open) {
      enterChatOnly(w.chat_secs_left, S.joined);
      return;
    }
    var msg = { declined: S.other + ' declined the call.', missed: S.iCancelled ? 'You cancelled the call.' : S.other + ' did not answer.', ended: 'The call has ended.' }[w.status] || 'The call has ended.';
    show('callView'); hide('controls');
    showOverlay({ title: msg, text: '', avatar: S.other, actions: [{ label: 'Back to lobby', href: '/lobby.php' }] });
  }

  function enterChatOnly(secs, fromCall) {
    S.ended = true;
    hide('prejoin'); hide('callView'); hide('controls');
    document.body.classList.add('chat-only');
    $('callTitle').textContent = 'Chat with ' + S.other;
    hide('timer');
    show('backLink');
    setChatVisible(true);
    if (fromCall) {
      addSystemMsg('The call has ended. You can keep chatting for a little while.');
    } else {
      S.chatWanted = true;
      loadHistory().then(function () { connectChat(null); });
    }
    var left = secs == null ? 0 : secs;
    function paint() { setChatInfo('Closes in ' + fmtClock(left)); }
    paint();
    S.chatTimer = setInterval(function () {
      left--;
      if (left <= 0) {
        clearInterval(S.chatTimer);
        closeChat('Chat closed');
        addSystemMsg('This chat has expired.');
      } else { paint(); }
    }, 1000);
  }

  async function heartbeat() {
    try {
      var d = await api('/api/heartbeat.php', { watch_call: CALL_ID });
      handleWatch(d.watch);
    } catch (e) { /* transient */ }
  }

  // ---------- boot ----------
  $('chatForm').onsubmit = function (ev) {
    ev.preventDefault();
    var body = $('chatInput').value.trim();
    if (!body) return;
    if (!chatSend(body, { type: 'text' })) { toast('Chat is reconnecting. Try again in a moment.'); return; }
    $('chatInput').value = '';
    api('/api/chat_save.php', { call_id: CALL_ID, body: body }).catch(function () {});
  };

  wireControls();
  updateCtl();

  if (S.status === 'ringing' || S.status === 'active') {
    if (S.status === 'ringing' && S.role === 'callee') {
      location.href = '/lobby.php';      // the callee must accept the call first
    } else {
      initPrejoin();
    }
  } else if (S.status === 'ended' && BOOT.chat_open) {
    enterChatOnly(BOOT.chat_secs_left, false);
  } else {
    S.ended = true;
    show('callView'); hide('controls');
    showOverlay({ title: 'This call has finished.', avatar: S.other, actions: [{ label: 'Back to lobby', href: '/lobby.php' }] });
  }

  setInterval(heartbeat, 3000);
  heartbeat();
})();
