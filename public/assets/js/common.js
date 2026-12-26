// Shared helpers: CSRF-protected JSON API calls, toasts, initials.
(function () {
  var meta = document.querySelector('meta[name="csrf"]');
  window.CSRF = meta ? meta.content : '';

  window.api = async function (url, body) {
    var res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.CSRF },
      body: JSON.stringify(body || {})
    });
    var data = {};
    try { data = await res.json(); } catch (e) {}
    if (!res.ok) {
      if (res.status === 401) { location.href = '/index.php'; }
      throw new Error(data.error || ('Request failed (' + res.status + ')'));
    }
    return data;
  };

  window.toast = function (msg, ms) {
    var box = document.getElementById('toasts');
    if (!box) {
      box = document.createElement('div');
      box.id = 'toasts';
      document.body.appendChild(box);
    }
    var t = document.createElement('div');
    t.className = 'toast';
    t.textContent = msg;
    box.appendChild(t);
    setTimeout(function () { t.classList.add('out'); }, (ms || 3500) - 300);
    setTimeout(function () { t.remove(); }, ms || 3500);
  };

  window.initials = function (name) {
    return (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w[0].toUpperCase(); }).join('');
  };

  window.fmtClock = function (secs) {
    secs = Math.max(0, Math.floor(secs));
    var m = Math.floor(secs / 60), s = secs % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  };
})();
