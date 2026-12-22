"use strict";
(() => {
/* ══════════════════════════════════════════════════════════════════
   MALLEABLE SEND — the operator page

   One EventSource in, and everything on the page is a function of the
   last snapshot that came down it. Nothing here keeps its own idea of
   what the machine is doing, so a phone that slept through a print
   wakes up correct rather than wrong-and-confident.

   The only state this file owns is what the operator has typed and
   not yet sent: the picked file, the command history.
   ══════════════════════════════════════════════════════════════════ */

const $ = id => document.getElementById(id);
const ROLE = document.body.dataset.role || 'viewer';
const OP = ROLE === 'operator';

let S = null;              // the last snapshot
let HIST = {};             // heater key -> samples
let tiles = new Map();     // heater key -> {el, canvas, ...}
let heaterSig = '';        // so the tiles are only rebuilt when the set changes
let lastLogSeq = 0;
let picked = null;
let busy = false;

/* ── 1 · THE FEED ───────────────────────────────────────────────── */

let es = null;
function feed(){
  es = new EventSource('/api/events');
  es.onmessage = ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if(m.type === 'state'){
      S = m;
      if(m.history) HIST = m.history;
      if(m.files) files(m.files);
      if(m.log) logs(m.log);
      render();
    } else if(m.type === 'log'){
      logs(m.lines);
    } else if(m.type === 'files'){
      files(m.files);
    }
  };
  es.onerror = () => {
    /* EventSource redials by itself; say so meanwhile rather than
       leaving stale numbers looking live */
    $('s-link').textContent = 'reconnecting';
    $('s-link').className = 'v';
  };
}

/* ── 2 · THE STRIP, THE JOB, THE FACTS ──────────────────────────── */

const O = k => (S && S.objects && S.objects[k]) || {};
const fix = (n, d) => (n == null || isNaN(n)) ? '—' : Number(n).toFixed(d);

function hms(sec){
  if(sec == null || !isFinite(sec) || sec < 0) return '—';
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if(h) return h + 'h ' + String(m).padStart(2, '0') + 'm';
  if(m) return m + 'm ' + String(s).padStart(2, '0') + 's';
  return s + 's';
}
const kb = n => n == null ? '' : n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';

function render(){
  if(!S) return;

  /* the two links that have to be up for any of this to mean anything */
  const link = S.link === 'up' ? 'up' : S.link === 'connecting' ? 'connecting' : 'down';
  setCell('s-link', link, link !== 'up');
  setCell('s-klippy', S.klippy || '—', !['ready', 'startup'].includes(S.klippy));

  const ps = O('print_stats'), ds = O('display_status'), vs = O('virtual_sdcard');
  const th = O('toolhead'), gm = O('gcode_move');
  const st = ps.state || (S.klippy === 'ready' ? 'standby' : 'unknown');
  setCell('s-state', st, st === 'error');

  const pos = gm.gcode_position || th.position;
  $('s-pos').textContent = pos ? ['X', 'Y', 'Z'].map((a, i) => a + fix(pos[i], 1)).join('  ') : '—';
  $('s-flow').textContent = gm.extrude_factor != null ? Math.round(gm.extrude_factor * 100) + '%' : '—';

  banner();

  /* ── the job ── */
  const printing = st === 'printing', paused = st === 'paused';
  let p = ds.progress;
  if(p == null) p = vs.progress;
  const live = printing || paused;

  $('j-pct').textContent = (p == null || (!live && st !== 'complete')) ? '—' : Math.round(p * 100) + '%';
  $('j-meter').style.width = ((p || 0) * 100) + '%';
  $('j-file').textContent = ps.filename || 'No file loaded.';
  $('j-state').textContent = st;
  const jd = $('j-dot');
  jd.className = 'dot' + (st === 'error' ? ' alarm' : printing ? '' : ' hollow');
  $('j-state').className = st === 'error' ? 'alarm-text' : '';

  const elapsed = ps.print_duration;
  $('j-elapsed').textContent = live || st === 'complete' ? hms(elapsed) : '—';
  $('j-left').textContent = hms(remaining(p, elapsed));

  const info = ps.info || {};
  const cur = info.current_layer, tot = info.total_layer || (S.job && S.job.layer_count);
  $('j-layer').textContent = (cur != null && tot) ? cur + ' / ' + tot : (tot ? '— / ' + tot : '—');
  $('j-z').innerHTML = pos ? fix(pos[2], 1) + ' <small>mm</small>' : '—';

  /* E on this machine is a volume, so it reads as paste rather than
     as a length of filament nobody is feeding it */
  const used = ps.filament_used;
  $('j-usedk').textContent = S.volumetric_e ? 'Paste' : 'Filament';
  $('j-used').innerHTML = used == null ? '—'
    : S.volumetric_e ? fix(used / 1000, 1) + ' <small>cm³</small>'
                     : fix(used / 1000, 2) + ' <small>m</small>';
  $('j-speed').innerHTML = gm.speed != null
    ? Math.round(gm.speed / 60) + ' <small>mm/s</small>'
    : (gm.speed_factor != null ? Math.round(gm.speed_factor * 100) + '%' : '—');

  enable('btn-pause', OP && printing);
  enable('btn-resume', OP && paused);
  enable('btn-cancel', OP && (printing || paused));

  heaters();
}

function setCell(id, text, odd){
  const el = $(id);
  el.textContent = text;
  el.className = 'v' + (odd ? ' alarm-text' : '');
}

/* Two estimates, and the better one wins: once a print is a little way
   in, its own pace beats whatever the slicer guessed. */
function remaining(p, elapsed){
  const ps = O('print_stats');
  if(!['printing', 'paused'].includes(ps.state)) return null;
  if(p != null && p > 0.005 && elapsed > 30) return elapsed * (1 - p) / p;
  const est = S.job && S.job.estimated_time;
  if(est && elapsed != null) return Math.max(0, est - elapsed);
  return null;
}

function banner(){
  const b = $('banner'), t = $('banner-text');
  let msg = '', btn = '';
  if(S.link !== 'up'){
    msg = 'The relay cannot reach the machine. Check that the printer is on and Moonraker is running.';
  } else if(S.klippy === 'shutdown' || S.klippy === 'error'){
    msg = 'Klipper is ' + S.klippy + (S.klippy_message ? ' — ' + S.klippy_message.split('\n')[0] : '') + '.';
    btn = 'Firmware restart';
  } else if(S.klippy === 'disconnected'){
    msg = 'Moonraker has lost Klipper.';
    btn = 'Firmware restart';
  } else if(O('print_stats').state === 'error'){
    msg = 'The print stopped on an error' + (O('print_stats').message ? ' — ' + O('print_stats').message : '') + '.';
  }
  if(!msg){ b.className = ''; return; }
  t.textContent = msg;
  b.className = 'on';
  let bb = b.querySelector('button');
  if(btn && OP){
    if(!bb){ bb = document.createElement('button'); bb.className = 'btn'; b.appendChild(bb);
      bb.onclick = () => post('/api/restart', {}, 'Restarting the firmware…'); }
    bb.textContent = btn;
  } else if(bb) bb.remove();
}

/* ── 3 · HEATERS, ONE SMALL MULTIPLE EACH ───────────────────────────
   A tile per heater rather than one chart with a line each: the
   machine's sensors do not share a range, the page has no colour to
   tell series apart with, and "is the bed where I asked for it" is a
   question about one sensor at a time. */

function heaters(){
  const hs = S.heaters || [];
  const sig = hs.map(h => h.key).join('|');
  if(sig !== heaterSig){ buildTiles(hs); heaterSig = sig; }
  $('heat-sub').textContent = hs.length ? hs.length + ' sensors' : '';
  for(const h of hs) paintTile(h);
}

function buildTiles(hs){
  const wrap = $('heats');
  wrap.innerHTML = '';
  tiles = new Map();
  if(!hs.length){ wrap.innerHTML = '<div class="heat"><div class="empty">No sensors reported yet.</div></div>'; return; }
  for(const h of hs){
    const el = document.createElement('div');
    el.className = 'heat';
    el.innerHTML =
      '<div class="lab"><span></span><span class="st"></span></div>' +
      '<div class="now"><span class="val">—</span><span class="deg">°C</span></div>' +
      '<div class="tgt"></div>' +
      '<canvas height="40" role="img"></canvas>' +
      (h.settable && OP ? '<div class="set"><input type="number" min="0" max="400" step="1" inputmode="numeric" aria-label="Target for ' + h.label + '"><button class="btn">Set</button><button class="btn" data-off="1">Off</button></div>' : '');
    el.querySelector('.lab span').textContent = h.label;
    wrap.appendChild(el);

    const t = { el, lab: el.querySelector('.st'), val: el.querySelector('.val'),
      tgt: el.querySelector('.tgt'), cv: el.querySelector('canvas'),
      input: el.querySelector('input'), hover: null };
    tiles.set(h.key, t);

    if(t.input){
      const send = () => {
        const v = Number(t.input.value);
        if(isNaN(v)) return;
        post('/api/temp', { heater: h.key, target: v });
        t.input.blur();
      };
      el.querySelector('.set .btn').onclick = send;
      el.querySelector('[data-off]').onclick = () => { t.input.value = 0; send(); };
      t.input.onkeydown = e => { if(e.key === 'Enter') send(); };
    }
    /* the hover layer: the trace is small, so the readout goes where
       the target normally sits instead of into a floating tooltip */
    t.cv.onpointermove = e => {
      const r = t.cv.getBoundingClientRect();
      t.hover = (e.clientX - r.left) / r.width;
      paintTile(h);
    };
    t.cv.onpointerleave = () => { t.hover = null; paintTile(h); };
  }
}

function paintTile(h){
  const t = tiles.get(h.key);
  if(!t) return;
  const o = O(h.key);
  const now = o.temperature, target = o.target;
  t.val.textContent = now == null ? '—' : fix(now, 1);

  /* state as a word first; the dot only repeats it */
  let state = '', dot = '';
  if(!h.settable) state = '';
  else if(!target) { state = 'off'; dot = 'hollow'; }
  else if(now != null && Math.abs(now - target) <= 2) { state = 'at target'; dot = ''; }
  else if(now != null && now < target) { state = 'heating'; dot = ''; }
  else { state = 'cooling'; dot = 'hollow'; }
  t.lab.innerHTML = state ? '<span class="dot ' + dot + '" style="margin-right:5px"></span>' + state : '';

  const samples = HIST[h.key] || [];
  if(t.hover != null && samples.length){
    const i = Math.max(0, Math.min(samples.length - 1, Math.round(t.hover * (samples.length - 1))));
    const s = samples[i];
    const ago = Math.round((S.now - s.t) / 1000);
    t.tgt.textContent = fix(s.v, 1) + '°  ·  ' + (ago < 5 ? 'now' : hms(ago) + ' ago');
  } else {
    t.tgt.textContent = h.settable
      ? (target ? 'target ' + fix(target, 0) + '°' : 'no target')
      : (o.speed != null ? 'fan ' + Math.round(o.speed * 100) + '%' : '');
  }
  if(t.input && document.activeElement !== t.input) t.input.placeholder = target ? fix(target, 0) : '0';

  spark(t, samples, target, h.label);
}

/* One ink, one line, two pixels. The target is a dashed reference,
   recessive; no grid, no axes - the tile's own numbers are the axis. */
function spark(t, samples, target, label){
  const cv = t.cv, dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth || 160, h = 40;
  if(cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)){
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  }
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  if(samples.length < 2){ cv.setAttribute('aria-label', label + ': no history yet'); return; }

  const vals = samples.map(s => s.v);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if(target) { lo = Math.min(lo, target); hi = Math.max(hi, target); }
  const span = Math.max(4, hi - lo);
  lo -= span * 0.18; hi += span * 0.18;
  const pad = 3;
  const X = i => pad + (i / (samples.length - 1)) * (w - pad * 2);
  const Y = v => h - pad - ((v - lo) / (hi - lo)) * (h - pad * 2);

  if(target){
    c.save();
    c.strokeStyle = 'rgba(0,0,0,.18)'; c.lineWidth = 1; c.setLineDash([2, 3]);
    c.beginPath(); c.moveTo(pad, Y(target) + .5); c.lineTo(w - pad, Y(target) + .5); c.stroke();
    c.restore();
  }

  c.strokeStyle = 'rgba(0,0,0,.92)'; c.lineWidth = 2;
  c.lineJoin = 'round'; c.lineCap = 'round';
  c.beginPath();
  samples.forEach((s, i) => i ? c.lineTo(X(i), Y(s.v)) : c.moveTo(X(i), Y(s.v)));
  c.stroke();

  /* the live end, as a mark you can actually see */
  const last = samples[samples.length - 1];
  c.fillStyle = 'rgba(0,0,0,.92)';
  c.beginPath(); c.arc(X(samples.length - 1), Y(last.v), 2.5, 0, 6.2832); c.fill();

  if(t.hover != null){
    const i = Math.max(0, Math.min(samples.length - 1, Math.round(t.hover * (samples.length - 1))));
    c.strokeStyle = 'rgba(0,0,0,.28)'; c.lineWidth = 1;
    c.beginPath(); c.moveTo(X(i) + .5, pad); c.lineTo(X(i) + .5, h - pad); c.stroke();
    c.fillStyle = '#fff'; c.strokeStyle = 'rgba(0,0,0,.92)'; c.lineWidth = 2;
    c.beginPath(); c.arc(X(i), Y(samples[i].v), 3, 0, 6.2832); c.fill(); c.stroke();
  }

  const mins = Math.round((last.t - samples[0].t) / 60000);
  cv.setAttribute('aria-label', label + ': ' + fix(last.v, 1) + '°C now, ' +
    fix(Math.min(...vals), 1) + ' to ' + fix(Math.max(...vals), 1) + '° over the last ' + mins + ' minutes' +
    (target ? ', target ' + fix(target, 0) + '°' : ''));
}

/* ── 4 · FILES ──────────────────────────────────────────────────── */

function files(list){
  const ul = $('files');
  const cur = O('print_stats').filename;
  ul.innerHTML = '';
  $('files-empty').style.display = list.length ? 'none' : 'block';
  $('files-n').textContent = list.length ? list.length + ' files' : '';
  for(const f of list.slice(0, 40)){
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'fn' + (f.path === cur ? ' cur' : '');
    name.textContent = f.path;
    const sz = document.createElement('span');
    sz.className = 'sz'; sz.textContent = kb(f.size);
    li.append(name, sz);
    if(OP){
      const go = document.createElement('button');
      go.className = 'go'; go.textContent = 'Print'; go.title = 'Print ' + f.path;
      go.onclick = () => {
        if(!confirm('Print ' + f.path + ' on ' + S.machine + ' now?')) return;
        post('/api/print', { filename: f.path }, 'Starting ' + f.path + '…');
      };
      const del = document.createElement('button');
      del.className = 'go'; del.textContent = '\u00d7'; del.title = 'Delete ' + f.path;
      del.setAttribute('aria-label', 'Delete ' + f.path);
      del.style.cssText = 'width:16px;font-size:14px;line-height:1';
      del.onclick = () => {
        if(!confirm('Delete ' + f.path + ' from the machine?')) return;
        post('/api/delete', { filename: f.path });
      };
      li.append(go, del);
    }
    ul.appendChild(li);
  }
}

/* ── 5 · THE TERMINAL ───────────────────────────────────────────── */

const GLYPH = { tx: '>', rx: '<', sys: '·', err: '!' };
function logs(lines){
  if(!lines || !lines.length) return;
  const box = $('scroll');
  const stuck = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  for(const l of lines){
    if(l.i <= lastLogSeq) continue;
    lastLogSeq = l.i;
    const kind = l.k === 'rx' && /^(!!|Error|error)/.test(l.v) ? 'err' : l.k;
    const d = document.createElement('div');
    d.className = 'ln';
    const g = document.createElement('span'); g.className = 'g'; g.textContent = GLYPH[kind] || '·';
    const v = document.createElement('span'); v.className = kind; v.textContent = l.v;
    d.append(g, v);
    box.appendChild(d);
  }
  while(box.children.length > 600) box.removeChild(box.firstChild);
  if(stuck) box.scrollTop = box.scrollHeight;
}

const history = [];
let hIdx = -1;
function sendCmd(){
  const i = $('cmd');
  const v = i.value.trim();
  if(!v) return;
  if(/^M112\b/i.test(v) && !confirm('M112 is an emergency stop. It halts the machine and needs a firmware restart. Send it?')) return;
  history.push(v); hIdx = history.length;
  i.value = '';
  post('/api/gcode', { script: v });
}

/* ── 6 · SENDING A FILE ─────────────────────────────────────────── */

function pick(f){
  picked = f || null;
  const box = $('picked');
  if(!picked){ box.style.display = 'none'; enable('btn-upload', false); enable('btn-uploadprint', false); return; }
  box.style.display = 'block';
  $('pick-name').textContent = picked.name;
  $('pick-meta').textContent = kb(picked.size) + (picked.lastModified ? ' · ' + new Date(picked.lastModified).toLocaleString() : '');
  $('upbar').style.width = '0%';
  msg('');
  enable('btn-upload', OP); enable('btn-uploadprint', OP);
}

function upload(andPrint){
  if(!picked || busy) return;
  if(andPrint){
    const st = O('print_stats').state;
    if(st === 'printing' || st === 'paused'){
      alert('The machine is already running a job. Cancel it first, or upload without printing.');
      return;
    }
    if(!confirm('Send ' + picked.name + ' to ' + S.machine + ' and start printing now?')) return;
  }
  busy = true;
  enable('btn-upload', false); enable('btn-uploadprint', false);
  msg('Sending ' + kb(picked.size) + '…');

  /* XHR, not fetch: this is the one request where the progress event
     is the whole point. A 40 MB clay file over shop wifi is not
     instant and the operator should see it move. */
  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/upload?name=' + encodeURIComponent(picked.name) + (andPrint ? '&print=1' : ''));
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');
  xhr.upload.onprogress = e => {
    if(!e.lengthComputable) return;
    const p = e.loaded / e.total;
    $('upbar').style.width = (p * 100) + '%';
    msg(Math.round(p * 100) + '% · ' + kb(e.loaded) + ' of ' + kb(e.total));
  };
  xhr.onload = () => {
    busy = false;
    let j = {}; try { j = JSON.parse(xhr.responseText); } catch {}
    if(xhr.status >= 200 && xhr.status < 300){
      $('upbar').style.width = '100%';
      msg(andPrint ? 'On the machine and printing.' : 'On the machine. Press Print when you are ready.');
      pickReset();
    } else {
      $('upbar').style.width = '0%';
      msg(j.error || 'The machine refused the file.', true);
      enable('btn-upload', OP); enable('btn-uploadprint', OP);
    }
  };
  xhr.onerror = () => {
    busy = false;
    msg('The connection dropped before the file was through. Nothing was started.', true);
    enable('btn-upload', OP); enable('btn-uploadprint', OP);
  };
  xhr.send(picked);
}
function pickReset(){
  picked = null; $('file').value = '';
  setTimeout(() => { $('picked').style.display = 'none'; }, 2500);
}
function msg(t, bad){
  const el = $('sendmsg');
  el.textContent = t;
  el.style.color = bad ? 'var(--alarm)' : 'var(--t2)';
}

/* ── 7 · POSTING ────────────────────────────────────────────────── */

async function post(p, body, note){
  if(note) msg(note);
  try {
    const r = await fetch(p, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body || {}) });
    if(r.status === 401){ location.href = '/login'; return; }
    const j = await r.json().catch(() => ({}));
    if(!r.ok) msg(j.error || 'The machine would not take that.', true);
    else if(note) msg('');
  } catch(e){
    msg('Could not reach the relay.', true);
  }
}
function enable(id, on){ const el = $(id); if(el) el.disabled = !on; }

/* ── 8 · WIRING ─────────────────────────────────────────────────── */

$('navrole').textContent = OP ? 'Operator' : 'Read only';
if(!OP){
  for(const b of document.querySelectorAll('.op')) b.disabled = true;
  $('drop').style.pointerEvents = 'none';
  $('drop').style.opacity = '.4';
  const ro = document.createElement('div');
  ro.className = 'ro';
  ro.textContent = 'This session can watch the machine but not move it. Sign in with the operator token to send a file.';
  $('colA').prepend(ro);
}

$('signout').onclick = async () => {
  await fetch('/api/logout', { method:'POST' });
  location.href = '/login';
};

const drop = $('drop'), fileIn = $('file');
drop.onclick = () => fileIn.click();
drop.onkeydown = e => { if(e.key === 'Enter' || e.key === ' '){ e.preventDefault(); fileIn.click(); } };
fileIn.onchange = () => pick(fileIn.files[0]);
['dragenter', 'dragover'].forEach(n => drop.addEventListener(n, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(n => drop.addEventListener(n, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => {
  const f = e.dataTransfer.files[0];
  if(!f) return;
  if(!/\.(gcode|gco|g|nc|ufp)$/i.test(f.name)){ msg('That is not a G-code file.', true); return; }
  pick(f);
});
/* a file dropped anywhere on the page still lands in the box */
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault();
  if(!OP || e.target.closest('#drop')) return;
  const f = e.dataTransfer && e.dataTransfer.files[0];
  if(f && /\.(gcode|gco|g|nc|ufp)$/i.test(f.name)) pick(f);
});

$('btn-upload').onclick = () => upload(false);
$('btn-uploadprint').onclick = () => upload(true);
$('btn-pause').onclick = () => post('/api/pause', {}, 'Pausing…');
$('btn-resume').onclick = () => post('/api/resume', {}, 'Resuming…');
$('btn-cancel').onclick = () => {
  if(!confirm('Cancel the print on ' + S.machine + '? The job cannot be resumed afterwards.')) return;
  post('/api/cancel', {}, 'Cancelling…');
};
$('btn-estop').onclick = () => {
  if(!confirm('EMERGENCY STOP. This halts the machine at once and Klipper will need a firmware restart before it moves again.\n\nStop now?')) return;
  post('/api/estop', {});
};
for(const b of document.querySelectorAll('[data-g]')) b.onclick = () => post('/api/gcode', { script: b.dataset.g });

$('btn-send').onclick = sendCmd;
$('cmd').onkeydown = e => {
  if(e.key === 'Enter'){ sendCmd(); return; }
  if(e.key === 'ArrowUp' && history.length){ e.preventDefault(); hIdx = Math.max(0, hIdx - 1); $('cmd').value = history[hIdx] || ''; }
  if(e.key === 'ArrowDown' && history.length){ e.preventDefault(); hIdx = Math.min(history.length, hIdx + 1); $('cmd').value = history[hIdx] || ''; }
};

window.addEventListener('resize', () => { if(S) heaters(); });
document.addEventListener('visibilitychange', () => {
  /* a phone that comes back from sleep gets the truth, not the last
     frame it happened to see */
  if(!document.hidden && es && es.readyState === 2){ es.close(); feed(); }
});

feed();
})();
