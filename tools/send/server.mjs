#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════
   MALLEABLE SEND — the shop relay
   ------------------------------------------------------------------
   One small server that sits beside the Ginger G1 and does three
   things: it hands the operator a page, it carries a G-code file to
   the machine, and it reports what the machine is doing.

   The shape of it:

       browser  ──HTTP/SSE──>  this relay  ──WS/HTTP──>  Moonraker

   Upstream there is exactly ONE WebSocket to Moonraker, held open for
   the life of the process and re-dialled on a backoff. It subscribes
   to the printer objects once and from then on receives deltas, which
   is also the only way Klipper hands back G-code responses - that is
   what makes the terminal a terminal and not a poll.

   Downstream every browser gets the same snapshot over Server-Sent
   Events. SSE and not a socket per browser because it reconnects by
   itself, survives a tunnel, and needs no framing code: this file has
   no dependencies at all, which is the point. A shop machine should
   not need an npm install to come back up.

   Nothing here understands G-code. It moves bytes and reads status.
   The slicing is the site's job; this is the wire.
   ══════════════════════════════════════════════════════════════════ */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(HERE, 'ui');

/* The relay leans on three things the runtime has to bring: a
   WebSocket CLIENT (Node 22+; Node 20 has none, and that is the one
   that catches people, because a Klipper Pi is often on an older
   Node), and FormData/Blob to rebuild an upload for Moonraker. Say so
   plainly here rather than dying later with "WebSocket is not
   defined" halfway through a print. */
for(const [name, present] of [['WebSocket', typeof WebSocket],
                              ['FormData',  typeof FormData],
                              ['Blob',      typeof Blob]]){
  if(present === 'undefined'){
    console.error('\n  This needs Node 22 or newer. You are on ' + process.version +
      ', which has no global ' + name + '.\n' +
      '  Nothing has been changed. Either upgrade Node, or run this relay on\n' +
      '  any other machine on the shop network that can reach the printer -\n' +
      '  it does not have to be the printer\'s own computer.\n');
    process.exit(1);
  }
}

/* ── 1 · CONFIG ─────────────────────────────────────────────────────
   send.config.json beside this file, every key overridable by an
   environment variable, because systemd is easier to edit than JSON
   at 7am with clay on your hands. */

function loadConfig(){
  let file = {};
  const p = path.join(HERE, 'send.config.json');
  try { file = JSON.parse(fs.readFileSync(p, 'utf8')); }
  catch(e){ if(e.code !== 'ENOENT') die('send.config.json will not parse: ' + e.message); }

  const cfg = {
    /* where the machine is. host:port of Moonraker on the shop LAN. */
    moonraker:    env('SEND_MOONRAKER',    file.moonraker,    'localhost:7125'),
    moonraker_key:env('SEND_MOONRAKER_KEY',file.moonraker_key, ''),
    /* where this relay listens. 0.0.0.0 so the shop LAN can reach it. */
    host:         env('SEND_HOST',         file.host,         '0.0.0.0'),
    port: +       env('SEND_PORT',         file.port,         7766),
    /* who may drive it. */
    token:        env('SEND_TOKEN',        file.token,        ''),
    view_token:   env('SEND_VIEW_TOKEN',   file.view_token,   ''),
    session_secret:env('SEND_SESSION_SECRET', file.session_secret, ''),
    session_days: +env('SEND_SESSION_DAYS',file.session_days, 30),
    /* presentation */
    machine:      env('SEND_MACHINE',      file.machine,      'Ginger G1'),
    /* E on this machine is a volume in mm³, not a length of filament,
       so "used" is reported as cm³ of paste. Set false on a machine
       with an ordinary filament extruder and it reports mm. */
    volumetric_e: bool(env('SEND_VOLUMETRIC_E', file.volumetric_e, true)),
    /* a ceiling on an upload, in MB. A 36in clay print is big. */
    max_upload_mb:+env('SEND_MAX_UPLOAD_MB', file.max_upload_mb, 512),
    /* how much temperature history to keep, in seconds */
    history_s:   +env('SEND_HISTORY_S',    file.history_s,    1200),
    /* trust the LAN: skip the token for private-range callers. Off by
       default - a tunnel makes "LAN" a fuzzier idea than it looks. */
    trust_lan:    bool(env('SEND_TRUST_LAN', file.trust_lan, false)),
    /* the relay is behind a tunnel/proxy that sets X-Forwarded-For */
    trust_proxy:  bool(env('SEND_TRUST_PROXY', file.trust_proxy, false))
  };

  if(!cfg.token) die(
    'No operator token set. This relay can move a 36-inch machine, so it\n' +
    'will not start open. Put one in send.config.json as "token", or pass\n' +
    'SEND_TOKEN=... in the environment. A fresh one:\n\n    ' +
    crypto.randomBytes(18).toString('base64url') + '\n');
  if(cfg.token.length < 12) die('The operator token is too short to be worth having. Use 16 characters or more.');
  if(cfg.view_token && cfg.view_token === cfg.token) die('The view token and the operator token are the same, which makes the view token pointless.');
  if(!cfg.session_secret){
    /* Derived, so sessions survive a restart without anyone having to
       keep a second secret. Rotating the token logs everyone out,
       which is the behaviour you want from rotating a token. */
    cfg.session_secret = crypto.createHash('sha256').update('malleable-send/' + cfg.token).digest('hex');
  }
  const m = /^(?:https?:\/\/)?([^/:]+)(?::(\d+))?/.exec(cfg.moonraker);
  if(!m) die('Could not read "moonraker" as host:port — got: ' + cfg.moonraker);
  cfg.mo_host = m[1];
  cfg.mo_port = m[2] ? +m[2] : 7125;
  cfg.mo_http = 'http://' + cfg.mo_host + ':' + cfg.mo_port;
  cfg.mo_ws   = 'ws://'   + cfg.mo_host + ':' + cfg.mo_port + '/websocket';
  return cfg;
}
function env(name, fileVal, dflt){
  if(process.env[name] !== undefined && process.env[name] !== '') return process.env[name];
  if(fileVal !== undefined && fileVal !== null && fileVal !== '') return fileVal;
  return dflt;
}
function bool(v){ return v === true || v === 'true' || v === '1' || v === 'yes'; }
function die(msg){ console.error('\n' + msg + '\n'); process.exit(1); }

const CFG = loadConfig();

/* ── 2 · STATE ──────────────────────────────────────────────────────
   One snapshot of the machine, patched by the deltas Moonraker sends
   and handed whole to any browser that asks. */

const STATE = {
  machine: CFG.machine,
  link: 'connecting',        // connecting | up | down — the relay↔Moonraker leg
  klippy: 'unknown',         // ready | startup | shutdown | error | disconnected
  klippy_message: '',
  version: '',
  objects: {},               // the raw printer objects, as subscribed
  heaters: [],               // [{key, label, settable}] discovered at connect
  job: null,                 // metadata for the file being printed
  files: [],                 // what is on the machine, newest first
  updated: 0
};
const HIST = new Map();      // heater key -> [{t, v, s}]  (value, setpoint)
const LOG  = [];             // the console scrollback
const LOG_MAX = 600;
let logSeq = 0;

function logLine(kind, text){
  for(const line of String(text).split('\n')){
    if(line === '') continue;
    LOG.push({ i: ++logSeq, t: Date.now(), k: kind, v: line });
  }
  while(LOG.length > LOG_MAX) LOG.shift();
  fan({ type:'log', lines: LOG.slice(-8) });
}

/* Which printer objects carry a temperature, and which of those will
   accept a target. Klipper names them by convention, not by type, so
   the convention is what we read. */
function classify(name){
  if(name === 'heater_bed')               return { label:'Bed',  settable:true,  heater:'heater_bed' };
  if(/^extruder\d*$/.test(name))          return { label: name === 'extruder' ? 'Extruder' : 'Extruder ' + name.slice(8), settable:true, heater:name };
  if(name.startsWith('heater_generic '))  return { label: pretty(name.slice(15)), settable:true,  heater:name.slice(15) };
  if(name.startsWith('temperature_fan ')) return { label: pretty(name.slice(16)), settable:false, heater:null };
  if(name.startsWith('temperature_sensor '))return{ label: pretty(name.slice(19)), settable:false, heater:null };
  return null;
}
const pretty = s => s.replace(/[_-]+/g,' ').replace(/\b\w/g, c => c.toUpperCase());

function pushHistory(){
  const now = Date.now();
  const cut = now - CFG.history_s * 1000;
  for(const h of STATE.heaters){
    const o = STATE.objects[h.key];
    if(!o || typeof o.temperature !== 'number') continue;
    let a = HIST.get(h.key);
    if(!a){ a = []; HIST.set(h.key, a); }
    a.push({ t: now, v: round1(o.temperature), s: o.target == null ? null : round1(o.target) });
    while(a.length && a[0].t < cut) a.shift();
  }
}
const round1 = n => Math.round(n * 10) / 10;

/* ── 3 · THE UPSTREAM SOCKET ────────────────────────────────────────
   JSON-RPC over one WebSocket. Node has had a client built in since
   22, which is the whole reason this file needs nothing installed. */

let ws = null, rpcId = 0, backoff = 1000;
const pending = new Map();

function rpc(method, params){
  if(!ws || ws.readyState !== 1) return Promise.reject(new Error('The relay is not connected to the machine.'));
  const id = ++rpcId;
  ws.send(JSON.stringify({ jsonrpc:'2.0', method, params: params || {}, id }));
  return new Promise((res, rej) => {
    const timer = setTimeout(() => { pending.delete(id); rej(new Error('The machine did not answer ' + method + ' in time.')); }, 20000);
    pending.set(id, { res, rej, timer });
  });
}

function connect(){
  STATE.link = STATE.link === 'up' ? 'down' : STATE.link;
  let sock;
  const url = CFG.mo_ws + (CFG.moonraker_key ? '?token=' + encodeURIComponent(CFG.moonraker_key) : '');
  try { sock = new WebSocket(url); }
  catch(e){ return retry('could not dial: ' + e.message); }
  ws = sock;

  /* A dial that is REFUSED fires 'error' and never 'close'; a socket
     that was open and then dropped fires 'close'. Both have to lead
     back to retry() or the relay gives up the first time the printer
     is off, and never comes back when it is switched on again - which
     is the one failure that would actually strand somebody. Guarded
     so a socket that fires both only retries once. */
  let closed = false;
  const gone = why => { if(closed) return; closed = true; if(ws === sock) retry(why); };

  sock.addEventListener('open', async () => {
    backoff = 1000;
    STATE.link = 'up';
    console.log('[relay] up  · ' + CFG.mo_host + ':' + CFG.mo_port);
    try { await handshake(); } catch(e){ console.error('[relay] handshake: ' + e.message); }
    fan(snapshot());
  });

  sock.addEventListener('message', ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if(m.id && pending.has(m.id)){
      const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer);
      if(m.error) p.rej(new Error(m.error.message || 'the machine refused that'));
      else p.res(m.result);
      return;
    }
    notify(m);
  });

  sock.addEventListener('close', () => gone('socket closed'));
  sock.addEventListener('error', () => gone('could not reach the machine'));
}

function retry(why){
  if(STATE.link !== 'down'){ console.log('[relay] down · ' + why); }
  STATE.link = 'down'; ws = null;
  for(const [id, p] of pending){ clearTimeout(p.timer); p.rej(new Error('lost the machine')); pending.delete(id); }
  fan(snapshot());
  setTimeout(connect, backoff);
  backoff = Math.min(backoff * 2, 5000);   // a printer coming back should be picked up fast
}

async function handshake(){
  const info = await rpc('printer.info').catch(() => null);
  if(info){
    STATE.klippy = info.state || 'unknown';
    STATE.klippy_message = info.state_message || '';
    STATE.version = info.software_version || '';
  }
  /* Ask the machine what it has rather than assuming a bed and one
     extruder — a paste head may be a heater_generic with its own name,
     and the page draws whatever comes back. */
  const list = await rpc('printer.objects.list').catch(() => ({ objects: [] }));
  const want = { print_stats:null, display_status:null, virtual_sdcard:null,
                 toolhead:null, gcode_move:null, idle_timeout:null, fan:null };
  const heaters = [];
  for(const name of (list.objects || [])){
    const c = classify(name);
    if(c){ want[name] = null; heaters.push({ key:name, label:c.label, settable:c.settable, heater:c.heater }); }
    if(name === 'exclude_object') want[name] = null;
  }
  heaters.sort((a,b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
  STATE.heaters = heaters;

  const sub = await rpc('printer.objects.subscribe', { objects: want });
  if(sub && sub.status) Object.assign(STATE.objects, sub.status);
  STATE.updated = Date.now();

  await seedHistory();
  await refreshFiles().catch(() => {});
  await refreshJobMeta().catch(() => {});
  pushHistory();
}
/* extruders and the bed first, then other heaters, then bare sensors */
function rank(h){ return /^extruder/.test(h.key) ? 0 : h.key === 'heater_bed' ? 1 : h.settable ? 2 : 3; }

/* Moonraker keeps its own 20 minutes of temperature history, so the
   graphs are not blank for a quarter hour after a restart. */
async function seedHistory(){
  const store = await moGet('/server/temperature_store?include_monitors=false').catch(() => null);
  const r = store && store.result;
  if(!r) return;
  const now = Date.now();
  for(const h of STATE.heaters){
    const bare = h.key.includes(' ') ? h.key.split(' ').slice(1).join(' ') : h.key;
    const e = r[h.key] || r[bare];
    if(!e || !e.temperatures) continue;
    const temps = e.temperatures, targets = e.targets || [];
    const n = temps.length;
    const a = [];
    for(let i = 0; i < n; i++){
      a.push({ t: now - (n - 1 - i) * 1000, v: round1(temps[i]), s: targets[i] == null ? null : round1(targets[i]) });
    }
    HIST.set(h.key, a);
  }
}

function notify(m){
  switch(m.method){
    case 'notify_status_update': {
      const [status] = m.params || [];
      for(const k in status) STATE.objects[k] = Object.assign({}, STATE.objects[k], status[k]);
      STATE.updated = Date.now();
      /* a new file started printing — go and read its metadata */
      if(status.print_stats && 'filename' in status.print_stats) refreshJobMeta().catch(() => {});
      break;
    }
    case 'notify_gcode_response': logLine('rx', (m.params || [''])[0]); break;
    case 'notify_klippy_ready':
      STATE.klippy = 'ready'; STATE.klippy_message = '';
      handshake().catch(() => {}); logLine('sys', 'Klipper ready'); break;
    case 'notify_klippy_shutdown':
      STATE.klippy = 'shutdown'; logLine('err', 'Klipper shut down'); refreshKlippy(); break;
    case 'notify_klippy_disconnected':
      STATE.klippy = 'disconnected'; logLine('err', 'Klipper disconnected'); break;
    case 'notify_filelist_changed': refreshFiles().catch(() => {}); break;
    case 'notify_history_changed': refreshFiles().catch(() => {}); break;
  }
  fan(snapshot());
}
async function refreshKlippy(){
  const info = await rpc('printer.info').catch(() => null);
  if(info){ STATE.klippy = info.state || STATE.klippy; STATE.klippy_message = info.state_message || ''; }
  fan(snapshot());
}

/* ── 4 · MOONRAKER OVER HTTP ────────────────────────────────────────
   The socket does status; HTTP does files, because an upload is a
   body and a body wants a POST. */

function moHeaders(extra){
  const h = Object.assign({}, extra || {});
  if(CFG.moonraker_key) h['X-Api-Key'] = CFG.moonraker_key;
  return h;
}
async function moGet(p){
  const r = await reach(() => fetch(CFG.mo_http + p, { headers: moHeaders() }));
  const body = await r.json().catch(() => ({}));
  if(!r.ok) throw new Error(moErr(body) || ('the machine answered ' + r.status));
  return body;
}
/* Node says "fetch failed" when nothing answers, which tells an
   operator nothing. Say what is actually wrong. */
async function reach(fn){
  try { return await fn(); }
  catch(e){ throw new Error('The relay cannot reach the machine at ' + CFG.mo_host + ':' + CFG.mo_port + '.'); }
}
function moErr(body){
  const e = body && body.error;
  if(!e) return '';
  return typeof e === 'string' ? e : (e.message || '');
}

async function refreshFiles(){
  const r = await moGet('/server/files/list?root=gcodes').catch(() => null);
  const list = (r && r.result) || [];
  STATE.files = list
    .map(f => ({ path: f.path, size: f.size, modified: f.modified }))
    .sort((a, b) => (b.modified || 0) - (a.modified || 0))
    .slice(0, 60);
  fan({ type:'files', files: STATE.files });
}

async function refreshJobMeta(){
  const name = STATE.objects.print_stats && STATE.objects.print_stats.filename;
  if(!name){ STATE.job = null; return; }
  if(STATE.job && STATE.job.filename === name) return;
  const r = await moGet('/server/files/metadata?filename=' + encodeURIComponent(name)).catch(() => null);
  const md = (r && r.result) || {};
  STATE.job = {
    filename: name,
    estimated_time: md.estimated_time || null,
    layer_count: md.layer_count || null,
    layer_height: md.layer_height || null,
    first_layer_height: md.first_layer_height || null,
    object_height: md.object_height || null,
    filament_total: md.filament_total || null,
    size: md.size || null
  };
  fan(snapshot());
}

/* ── 5 · DOWNSTREAM: SSE ────────────────────────────────────────────
   Every browser holds one of these. The relay writes the whole
   snapshot on a tick and the page diffs it; cheap enough at this size
   and it means a browser that slept wakes up correct rather than
   stitched together from deltas it missed. */

const clients = new Set();
function fan(msg){
  const frame = 'data: ' + JSON.stringify(msg) + '\n\n';
  for(const c of clients){ try { c.write(frame); } catch { clients.delete(c); } }
}
function snapshot(){
  return {
    type:'state',
    machine: STATE.machine,
    link: STATE.link,
    klippy: STATE.klippy,
    klippy_message: STATE.klippy_message,
    version: STATE.version,
    volumetric_e: CFG.volumetric_e,
    heaters: STATE.heaters,
    objects: STATE.objects,
    job: STATE.job,
    now: Date.now()
  };
}

/* one second: fast enough to watch a heater climb, slow enough that a
   phone on cellular is not the limiting factor */
setInterval(() => { pushHistory(); fan(snapshot()); }, 1000);

/* ── 6 · SESSIONS ───────────────────────────────────────────────────
   A signed cookie. No store, so a restart does not sign anyone out,
   and rotating the token signs everyone out. */

function sign(role, exp){
  const body = role + '.' + exp;
  const mac = crypto.createHmac('sha256', CFG.session_secret).update(body).digest('base64url');
  return body + '.' + mac;
}
function verify(cookie){
  if(!cookie) return null;
  const parts = String(cookie).split('.');
  if(parts.length !== 3) return null;
  const [role, exp, mac] = parts;
  const want = crypto.createHmac('sha256', CFG.session_secret).update(role + '.' + exp).digest('base64url');
  if(mac.length !== want.length) return null;
  if(!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want))) return null;
  if(+exp < Date.now()) return null;
  if(role !== 'operator' && role !== 'viewer') return null;
  return role;
}
function eq(a, b){
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  if(A.length !== B.length) return false;
  return crypto.timingSafeEqual(A, B);
}

/* a plain fixed-window throttle on the login route */
const tries = new Map();
function throttled(ip){
  const now = Date.now();
  let t = tries.get(ip);
  if(!t || now - t.start > 300000){ t = { start: now, n: 0 }; tries.set(ip, t); }
  return t.n >= 10;
}
function missed(ip){ const t = tries.get(ip); if(t) t.n++; }

function clientIp(req){
  if(CFG.trust_proxy){
    const f = req.headers['x-forwarded-for'];
    if(f) return String(f).split(',')[0].trim();
  }
  return req.socket.remoteAddress || '';
}
function isLan(ip){
  const a = String(ip).replace(/^::ffff:/, '');
  return a === '127.0.0.1' || a === '::1' ||
    /^10\./.test(a) || /^192\.168\./.test(a) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(a) ||
    /^fe80:/i.test(a) || /^f[cd]/i.test(a);
}

function roleOf(req){
  const cookies = Object.fromEntries(String(req.headers.cookie || '').split(';')
    .map(s => s.trim()).filter(Boolean)
    .map(s => { const i = s.indexOf('='); return [s.slice(0, i), decodeURIComponent(s.slice(i + 1))]; }));
  const r = verify(cookies['malleable_send']);
  if(r) return r;
  /* a header, so curl and the tools can post without a cookie jar */
  const h = req.headers['x-send-token'];
  if(h){
    if(eq(h, CFG.token)) return 'operator';
    if(CFG.view_token && eq(h, CFG.view_token)) return 'viewer';
  }
  if(CFG.trust_lan && isLan(clientIp(req))) return 'operator';
  return null;
}

/* ── 7 · ROUTES ─────────────────────────────────────────────────────── */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if(p === '/api/login' && req.method === 'POST') return await login(req, res);
    if(p === '/api/logout' && req.method === 'POST'){
      res.setHeader('Set-Cookie', 'malleable_send=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
      return json(res, 200, { ok:true });
    }
    if(p === '/login' || p === '/login/') return await sendFile(res, path.join(UI, 'login.html'));
    if(p === '/healthz') return json(res, 200, { ok:true, link: STATE.link, klippy: STATE.klippy });

    const role = roleOf(req);
    if(!role){
      if(p.startsWith('/api/')) return json(res, 401, { error:'Sign in first.' });
      return redirect(res, '/login');
    }
    const operator = role === 'operator';

    if(p === '/' || p === '/index.html')  return await sendFile(res, path.join(UI, 'index.html'), role);
    if(p === '/app.js')                   return await sendFile(res, path.join(UI, 'app.js'));
    if(p === '/api/events')               return events(req, res);
    if(p === '/api/state')                return json(res, 200, Object.assign(snapshot(), { role, files: STATE.files, log: LOG.slice(-200), history: histOut() }));
    if(p === '/api/history')              return json(res, 200, { history: histOut() });
    if(p === '/api/files')                { await refreshFiles(); return json(res, 200, { files: STATE.files }); }

    /* everything past here moves the machine */
    if(!operator) return json(res, 403, { error:'This session is read-only.' });

    if(p === '/api/upload'   && req.method === 'POST') return await upload(req, res, url);
    if(p === '/api/print'    && req.method === 'POST') return await act(req, res, b => mePost('/printer/print/start?filename=' + encodeURIComponent(b.filename), 'Printing ' + b.filename));
    if(p === '/api/pause'    && req.method === 'POST') return await act(req, res, () => mePost('/printer/print/pause', 'Paused'));
    if(p === '/api/resume'   && req.method === 'POST') return await act(req, res, () => mePost('/printer/print/resume', 'Resumed'));
    if(p === '/api/cancel'   && req.method === 'POST') return await act(req, res, () => mePost('/printer/print/cancel', 'Cancelled'));
    if(p === '/api/estop'    && req.method === 'POST') return await act(req, res, () => mePost('/printer/emergency_stop', 'EMERGENCY STOP'));
    if(p === '/api/restart'  && req.method === 'POST') return await act(req, res, () => mePost('/printer/firmware_restart', 'Firmware restart'));
    if(p === '/api/gcode'    && req.method === 'POST') return await act(req, res, async b => {
      const script = String(b.script || '').trim();
      if(!script) throw new Error('Nothing to send.');
      logLine('tx', script);
      await rpc('printer.gcode.script', { script });
    });
    if(p === '/api/temp'     && req.method === 'POST') return await act(req, res, async b => {
      const h = STATE.heaters.find(x => x.key === b.heater);
      if(!h || !h.settable) throw new Error('That is not a heater this machine will take a target for.');
      const t = Math.max(0, Math.min(400, Number(b.target) || 0));
      const script = 'SET_HEATER_TEMPERATURE HEATER=' + h.heater + ' TARGET=' + t;
      logLine('tx', script);
      await rpc('printer.gcode.script', { script });
    });
    if(p === '/api/delete'   && req.method === 'POST') return await act(req, res, async b => {
      const f = String(b.filename || '');
      if(!f) throw new Error('No file named.');
      const r = await reach(() => fetch(CFG.mo_http + '/server/files/gcodes/' + f.split('/').map(encodeURIComponent).join('/'),
        { method:'DELETE', headers: moHeaders() }));
      if(!r.ok) throw new Error('The machine would not delete that file.');
      logLine('sys', 'Deleted ' + f);
      await refreshFiles();
    });

    return json(res, 404, { error:'No such route.' });
  } catch(e){
    if(!res.headersSent) json(res, 500, { error: e.message || 'something broke in the relay' });
  }
});

async function login(req, res){
  const ip = clientIp(req);
  if(throttled(ip)) return json(res, 429, { error:'Too many tries. Wait five minutes.' });
  const b = await body(req, 4096).then(t => { try { return JSON.parse(t); } catch { return {}; } });
  const given = String(b.token || '');
  let role = null;
  if(given && eq(given, CFG.token)) role = 'operator';
  else if(given && CFG.view_token && eq(given, CFG.view_token)) role = 'viewer';
  if(!role){ missed(ip); return json(res, 401, { error:'That token is not right.' }); }
  const exp = Date.now() + CFG.session_days * 86400000;
  const secure = (req.headers['x-forwarded-proto'] === 'https') ? ' Secure;' : '';
  res.setHeader('Set-Cookie', 'malleable_send=' + sign(role, exp) +
    '; Path=/; Max-Age=' + (CFG.session_days * 86400) + '; HttpOnly;' + secure + ' SameSite=Lax');
  console.log('[relay] ' + role + ' signed in from ' + ip);
  return json(res, 200, { ok:true, role });
}

/* An upload comes in as raw bytes with the name on the query string -
   the browser does not need to build a multipart body for that, and
   this end has to rebuild one for Moonraker regardless. */
async function upload(req, res, url){
  const name = path.basename(String(url.searchParams.get('name') || '')).replace(/[^\w.\- ()]+/g, '_');
  if(!name) return json(res, 400, { error:'The file needs a name.' });
  if(!/\.(gcode|gco|g|ufp|nc)$/i.test(name)) return json(res, 400, { error:'That is not a G-code file.' });
  const start = String(url.searchParams.get('print') || '') === '1';

  let buf;
  try { buf = await bodyBuf(req, CFG.max_upload_mb * 1048576); }
  catch(e){ return json(res, 413, { error: e.message }); }
  if(!buf.length) return json(res, 400, { error:'That file is empty.' });

  const fd = new FormData();
  fd.set('root', 'gcodes');
  if(start) fd.set('print', 'true');
  fd.set('file', new Blob([buf], { type:'application/octet-stream' }), name);

  let r;
  try { r = await reach(() => fetch(CFG.mo_http + '/server/files/upload', { method:'POST', headers: moHeaders(), body: fd })); }
  catch(e){ return json(res, 502, { error: e.message }); }
  const out = await r.json().catch(() => ({}));
  if(!r.ok) return json(res, 502, { error: moErr(out) || 'The machine refused the upload (' + r.status + ').' });

  logLine('sys', 'Sent ' + name + ' · ' + mb(buf.length) + (start ? ' · printing' : ''));
  await refreshFiles();
  return json(res, 200, { ok:true, filename: (out.item && out.item.path) || name, printing: start, bytes: buf.length });
}
const mb = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';

/* the shared shape of every button on the page */
async function act(req, res, fn){
  const b = await body(req, 65536).then(t => { try { return JSON.parse(t); } catch { return {}; } });
  try { await fn(b); } catch(e){ return json(res, 400, { error: e.message }); }
  return json(res, 200, { ok:true });
}
async function mePost(p, note){
  const r = await reach(() => fetch(CFG.mo_http + p, { method:'POST', headers: moHeaders() }));
  if(!r.ok){
    const out = await r.json().catch(() => ({}));
    throw new Error(moErr(out) || 'The machine refused that (' + r.status + ').');
  }
  if(note) logLine('sys', note);
}

function events(req, res){
  res.writeHead(200, {
    'Content-Type':'text/event-stream',
    'Cache-Control':'no-cache, no-transform',
    'Connection':'keep-alive',
    'X-Accel-Buffering':'no'
  });
  res.write('retry: 2000\n\n');
  res.write('data: ' + JSON.stringify(Object.assign(snapshot(), { files: STATE.files, log: LOG.slice(-200), history: histOut() })) + '\n\n');
  clients.add(res);
  const ka = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 20000);
  req.on('close', () => { clearInterval(ka); clients.delete(res); });
}

/* thinned for the wire: a point every few seconds is plenty for a
   60-pixel trace, and a phone on cellular notices the difference */
function histOut(){
  const out = {};
  for(const [k, a] of HIST){
    const step = Math.max(1, Math.ceil(a.length / 240));
    const s = [];
    for(let i = 0; i < a.length; i += step) s.push(a[i]);
    if(a.length && s[s.length - 1] !== a[a.length - 1]) s.push(a[a.length - 1]);
    out[k] = s;
  }
  return out;
}

/* ── 8 · PLUMBING ───────────────────────────────────────────────────── */

function json(res, code, obj){
  const s = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type':'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(s),
    'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' });
  res.end(s);
}
function redirect(res, to){ res.writeHead(302, { Location: to }); res.end(); }

const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png' };
async function sendFile(res, file, role){
  let data;
  try { data = await fsp.readFile(file); }
  catch { return json(res, 404, { error:'missing: ' + path.basename(file) }); }
  if(role) data = Buffer.from(String(data).replaceAll('{{ROLE}}', role).replaceAll('{{MACHINE}}', esc(CFG.machine)));
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control':'no-cache, must-revalidate', 'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'no-referrer' });
  res.end(data);
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));

function body(req, cap){
  return new Promise((res, rej) => {
    let s = '', n = 0;
    req.on('data', c => { n += c.length; if(n > cap) return rej(new Error('too big')); s += c; });
    req.on('end', () => res(s));
    req.on('error', rej);
  });
}
function bodyBuf(req, cap){
  return new Promise((res, rej) => {
    const parts = []; let n = 0;
    req.on('data', c => {
      n += c.length;
      if(n > cap){ req.destroy(); return rej(new Error('That file is over the ' + CFG.max_upload_mb + ' MB ceiling.')); }
      parts.push(c);
    });
    req.on('end', () => res(Buffer.concat(parts)));
    req.on('error', rej);
  });
}

/* ── 9 · GO ─────────────────────────────────────────────────────────── */

server.listen(CFG.port, CFG.host, () => {
  console.log('\n  MALLEABLE SEND — ' + CFG.machine);
  console.log('  relay   http://' + (CFG.host === '0.0.0.0' ? localAddr() : CFG.host) + ':' + CFG.port);
  console.log('  machine ' + CFG.mo_host + ':' + CFG.mo_port);
  console.log('  roles   operator' + (CFG.view_token ? ' + viewer' : '') + (CFG.trust_lan ? ' · LAN trusted' : '') + '\n');
  connect();
});
function localAddr(){
  const nets = Object.values(os.networkInterfaces()).flat().filter(Boolean);
  const hit = nets.find(n => n.family === 'IPv4' && !n.internal);
  return hit ? hit.address : 'localhost';
}

process.on('SIGTERM', () => { server.close(); process.exit(0); });
process.on('SIGINT',  () => { server.close(); process.exit(0); });
