#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════
   A FAKE GINGER — Moonraker, pretended

   Enough of Moonraker to exercise the relay and the page: the same
   WebSocket JSON-RPC, the same printer objects, the same file routes.
   It heats on a lag, prints at a believable pace, answers M105 and
   M114, and shuts Klipper down if you send it M112.

   Run this and the relay against it and the whole tool works on a
   laptop with no machine in the room - which is how an operator
   should meet it the first time, rather than over a 40-pound block
   of clay.

       node fake-ginger.mjs                 # listens on 7125
       SEND_MOONRAKER=localhost:7125 node server.mjs

   Nothing in here is used in the shop. It is a stand-in, and it says
   so on the page: the machine name comes back as "Ginger G1 (fake)".
   ══════════════════════════════════════════════════════════════════ */

import http from 'node:http';
import crypto from 'node:crypto';

const PORT = +(process.env.FAKE_PORT || 7125);

/* ── the machine ────────────────────────────────────────────────── */
const M = {
  klippy: 'ready',
  heaters: {
    extruder:                 { temperature: 22.0, target: 0, power: 0 },
    heater_bed:               { temperature: 21.4, target: 0, power: 0 },
    'heater_generic zone':    { temperature: 22.2, target: 0, power: 0 }
  },
  sensors: { 'temperature_sensor electronics': { temperature: 31.2 } },
  print: { state:'standby', filename:'', print_duration:0, total_duration:0,
           filament_used:0, message:'', info:{ current_layer:null, total_layer:null } },
  pos: [500, 500, 0, 0],
  speed_factor: 1, extrude_factor: 1, speed: 660,
  files: [
    { path:'im1-planter_ginger_2026-12-18.gcode', size: 18_400_000, modified: Date.now()/1000 - 7200,
      estimated_time: 41400, layer_count: 362, object_height: 905, filament_total: 1_940_000 },
    { path:'cl1-vases_ginger_2026-12-14.gcode', size: 6_210_000, modified: Date.now()/1000 - 190000,
      estimated_time: 12600, layer_count: 141, object_height: 352, filament_total: 610_000 }
  ]
};
const FILE = p => M.files.find(f => f.path === p);

/* heaters chase their target with a lag, and fall back toward the room */
setInterval(() => {
  for(const k in M.heaters){
    const h = M.heaters[k];
    const rate = k === 'heater_bed' ? 0.8 : 2.2;
    if(h.target > 0){
      const d = h.target - h.temperature;
      h.temperature += Math.max(-rate, Math.min(rate, d * 0.09)) + (Math.random() - 0.5) * 0.12;
      h.power = Math.max(0, Math.min(1, d / 20));
    } else {
      h.temperature += (21.5 - h.temperature) * 0.012 + (Math.random() - 0.5) * 0.06;
      h.power = 0;
    }
    h.temperature = Math.round(h.temperature * 100) / 100;
  }
  for(const k in M.sensors) M.sensors[k].temperature = 31 + Math.random() * 0.6;

  const p = M.print;
  if(p.state === 'printing'){
    p.print_duration += 1; p.total_duration += 1;
    p.filament_used += 46;                       // mm³ a second, roughly
    const f = FILE(p.filename);
    const est = (f && f.estimated_time) || 3600;
    const frac = Math.min(1, p.print_duration / est);
    if(f && f.layer_count){
      p.info.total_layer = f.layer_count;
      p.info.current_layer = Math.max(1, Math.ceil(frac * f.layer_count));
      M.pos[2] = Math.round(frac * (f.object_height || 300) * 10) / 10;
    }
    const t = p.print_duration / 9;
    M.pos[0] = Math.round((500 + Math.cos(t) * 180) * 10) / 10;
    M.pos[1] = Math.round((500 + Math.sin(t) * 180) * 10) / 10;
    if(frac >= 1){ p.state = 'complete'; say('Print complete'); }
  } else if(p.state === 'paused'){
    p.total_duration += 1;
  }
  push();
}, 1000);

/* ── the socket ─────────────────────────────────────────────────── */
/* A minimal RFC 6455 server. Only what a JSON-RPC client needs: text
   frames in, text frames out, ping answered, close honoured. */

const socks = new Set();
const srv = http.createServer(rest);

srv.on('upgrade', (req, sock) => {
  if(!/^\/websocket/.test(req.url)){ sock.destroy(); return; }
  const key = req.headers['sec-websocket-key'];
  const accept = crypto.createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n' +
             'Connection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  sock.setNoDelay(true);
  const c = { sock, subs: null };
  socks.add(c);
  console.log('[fake] a client connected');

  let buf = Buffer.alloc(0);
  sock.on('data', d => {
    buf = Buffer.concat([buf, d]);
    for(;;){
      const frame = decode(buf);
      if(!frame) break;
      buf = buf.subarray(frame.used);
      if(frame.op === 8){ sock.end(encode(Buffer.alloc(0), 8)); socks.delete(c); return; }
      if(frame.op === 9){ sock.write(encode(frame.body, 10)); continue; }
      if(frame.op === 1) handle(c, frame.body.toString('utf8'));
    }
  });
  const bye = () => socks.delete(c);
  sock.on('close', bye); sock.on('error', bye);
});

function decode(b){
  if(b.length < 2) return null;
  const op = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
  let len = b[1] & 0x7f, off = 2;
  if(len === 126){ if(b.length < 4) return null; len = b.readUInt16BE(2); off = 4; }
  else if(len === 127){ if(b.length < 10) return null; len = Number(b.readBigUInt64BE(2)); off = 10; }
  const maskLen = masked ? 4 : 0;
  if(b.length < off + maskLen + len) return null;
  const mask = masked ? b.subarray(off, off + 4) : null;
  const body = Buffer.from(b.subarray(off + maskLen, off + maskLen + len));
  if(mask) for(let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return { op, body, used: off + maskLen + len };
}
function encode(payload, op){
  const b = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  let head;
  if(b.length < 126){ head = Buffer.from([0x80 | op, b.length]); }
  else if(b.length < 65536){ head = Buffer.alloc(4); head[0] = 0x80 | op; head[1] = 126; head.writeUInt16BE(b.length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | op; head[1] = 127; head.writeBigUInt64BE(BigInt(b.length), 2); }
  return Buffer.concat([head, b]);
}
function send(c, obj){ try { c.sock.write(encode(JSON.stringify(obj), 1)); } catch {} }
function all(obj){ for(const c of socks) send(c, obj); }
function say(text){ all({ jsonrpc:'2.0', method:'notify_gcode_response', params:[text] }); }

function objects(){
  const o = {
    print_stats: Object.assign({}, M.print),
    display_status: { progress: progress(), message: null },
    virtual_sdcard: { progress: progress(), is_active: M.print.state === 'printing', file_position: 0 },
    toolhead: { position: M.pos.slice(), homed_axes: 'xyz', max_velocity: 300 },
    gcode_move: { gcode_position: M.pos.slice(), speed_factor: M.speed_factor,
                  extrude_factor: M.extrude_factor, speed: M.speed },
    idle_timeout: { state: M.print.state === 'printing' ? 'Printing' : 'Idle' },
    fan: { speed: 0 }
  };
  for(const k in M.heaters) o[k] = Object.assign({}, M.heaters[k]);
  for(const k in M.sensors) o[k] = Object.assign({}, M.sensors[k]);
  return o;
}
function progress(){
  const p = M.print;
  if(!['printing', 'paused', 'complete'].includes(p.state)) return 0;
  if(p.state === 'complete') return 1;
  const f = FILE(p.filename);
  return Math.min(1, p.print_duration / ((f && f.estimated_time) || 3600));
}
function push(){
  const o = objects();
  for(const c of socks){
    if(!c.subs) continue;
    const out = {};
    for(const k in c.subs) if(o[k]) out[k] = o[k];
    send(c, { jsonrpc:'2.0', method:'notify_status_update', params:[out, Date.now()/1000] });
  }
}

function handle(c, text){
  let m; try { m = JSON.parse(text); } catch { return; }
  const ok = r => send(c, { jsonrpc:'2.0', result: r, id: m.id });
  switch(m.method){
    case 'printer.info': return ok({ state: M.klippy, state_message: M.klippy === 'ready'
      ? 'Printer is ready' : 'Klipper has been shut down', software_version:'v0.12.0-fake',
      hostname:'ginger', klipper_path:'/home/pi/klipper' });
    case 'printer.objects.list': return ok({ objects: Object.keys(objects()) });
    case 'printer.objects.subscribe': {
      c.subs = (m.params && m.params.objects) || {};
      const o = objects(), out = {};
      for(const k in c.subs) if(o[k]) out[k] = o[k];
      return ok({ eventtime: Date.now()/1000, status: out });
    }
    case 'printer.gcode.script': return gcode(c, m, (m.params || {}).script || '');
    case 'printer.emergency_stop':
      M.klippy = 'shutdown'; M.print.state = 'error'; M.print.message = 'Shutdown due to M112';
      for(const k in M.heaters) M.heaters[k].target = 0;
      all({ jsonrpc:'2.0', method:'notify_klippy_shutdown', params:[] });
      say('!! Emergency stop'); return ok('ok');
    default: return ok('ok');
  }
}

function gcode(c, m, script){
  const ok = r => send(c, { jsonrpc:'2.0', result: r, id: m.id });
  const no = msg => send(c, { jsonrpc:'2.0', error:{ code:-32602, message: msg }, id: m.id });
  const g = script.trim();
  const U = g.toUpperCase();

  if(M.klippy !== 'ready' && !/FIRMWARE_RESTART/i.test(U)) return no('Klipper is not ready');

  if(/^M112\b/.test(U)){
    M.klippy = 'shutdown'; M.print.state = 'error'; M.print.message = 'Shutdown due to M112';
    all({ jsonrpc:'2.0', method:'notify_klippy_shutdown', params:[] });
    say('!! Emergency stop'); return ok('ok');
  }
  if(/^M105\b/.test(U)){
    const p = [];
    for(const k in M.heaters){ const h = M.heaters[k];
      p.push((k === 'extruder' ? 'T' : k === 'heater_bed' ? 'B' : 'C') + ':' +
        h.temperature.toFixed(1) + ' /' + h.target.toFixed(1)); }
    say('ok ' + p.join(' ')); return ok('ok');
  }
  if(/^M114\b/.test(U)){
    say('X:' + M.pos[0].toFixed(2) + ' Y:' + M.pos[1].toFixed(2) + ' Z:' + M.pos[2].toFixed(2) + ' E:0.00');
    return ok('ok');
  }
  if(/^G28\b/.test(U)){ M.pos = [500, 500, 0, 0]; say('// Homing all axes'); return ok('ok'); }
  if(/^TURN_OFF_HEATERS\b/.test(U)){ for(const k in M.heaters) M.heaters[k].target = 0; return ok('ok'); }
  if(/^M8[14]\b/.test(U)){ say('// Steppers disabled'); return ok('ok'); }
  let t = /^SET_HEATER_TEMPERATURE\s+HEATER=(\S+)\s+TARGET=([\d.]+)/i.exec(g);
  if(t){
    const name = t[1];
    const key = M.heaters[name] ? name : Object.keys(M.heaters).find(k => k.endsWith(' ' + name));
    if(!key) return no('Unknown heater ' + name);
    M.heaters[key].target = Math.max(0, Math.min(400, +t[2]));
    return ok('ok');
  }
  t = /^M10[49]\s+S([\d.]+)/i.exec(g);
  if(t){ M.heaters.extruder.target = +t[1]; return ok('ok'); }
  t = /^M1(?:40|90)\s+S([\d.]+)/i.exec(g);
  if(t){ M.heaters.heater_bed.target = +t[1]; return ok('ok'); }
  if(/^FIRMWARE_RESTART\b/.test(U)){
    M.klippy = 'ready'; M.print.state = 'standby'; M.print.message = '';
    all({ jsonrpc:'2.0', method:'notify_klippy_ready', params:[] });
    say('// Klipper restarted'); return ok('ok');
  }
  if(/^(G[0-3]|G9[02]|M[0-9]+|SET_|[A-Z_]+)\b/.test(U)){ say('ok'); return ok('ok'); }
  return no('Unknown command: "' + g.split(/\s+/)[0] + '"');
}

/* ── the HTTP side ──────────────────────────────────────────────── */

function rest(req, res){
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  const J = (code, obj) => { const s = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type':'application/json', 'Content-Length': Buffer.byteLength(s) }); res.end(s); };

  if(p === '/server/files/list') return J(200, { result: M.files });

  if(p === '/server/files/metadata'){
    const f = FILE(u.searchParams.get('filename') || '');
    if(!f) return J(404, { error:{ message:'File not found' } });
    return J(200, { result: Object.assign({ filename: f.path, layer_height: 2.5, first_layer_height: 2.5 }, f) });
  }

  if(p === '/server/temperature_store'){
    const out = {};
    for(const k in M.heaters){
      const h = M.heaters[k];
      out[k] = { temperatures: Array.from({ length: 120 }, () => +(h.temperature + (Math.random() - .5)).toFixed(2)),
                 targets: Array(120).fill(h.target), powers: Array(120).fill(h.power) };
    }
    return J(200, { result: out });
  }

  if(p === '/server/files/upload' && req.method === 'POST'){
    /* The real thing parses multipart; this one counts the bytes and
       reads the two fields it cares about out of the head of the
       body, which is where they are. */
    let n = 0, head = [], headLen = 0;
    req.on('data', c => {
      n += c.length;
      if(headLen < 8192){ head.push(c); headLen += c.length; }
    });
    req.on('end', () => {
      const h = Buffer.concat(head).toString('latin1');
      const fn = /filename="([^"]*)"/.exec(h);
      const name = (fn && fn[1]) || ('upload-' + Date.now() + '.gcode');
      const wantsPrint = /name="print"[\s\S]{0,40}?\btrue\b/.test(h);
      const f = { path: name, size: n, modified: Date.now()/1000,
                  estimated_time: Math.max(60, Math.round(n / 4800)),
                  layer_count: Math.max(2, Math.round(n / 52000)),
                  object_height: 300, filament_total: n * 0.1 };
      const i = M.files.findIndex(x => x.path === name);
      if(i >= 0) M.files.splice(i, 1);
      M.files.unshift(f);
      all({ jsonrpc:'2.0', method:'notify_filelist_changed', params:[{ action:'create_file', item:{ path:name } }] });
      let started = false;
      if(wantsPrint && M.print.state !== 'printing'){
        M.print = { state:'printing', filename:name, print_duration:0, total_duration:0,
                    filament_used:0, message:'', info:{ current_layer:1, total_layer:f.layer_count } };
        say('// Starting ' + name);
        started = true;
      }
      console.log('[fake] took ' + (n/1048576).toFixed(2) + ' MB as ' + name + (started ? ' and started it' : ''));
      J(201, { result: { item: { path: name, root:'gcodes' }, print_started: started } });
    });
    return;
  }

  if(p.startsWith('/server/files/gcodes/') && req.method === 'DELETE'){
    const name = decodeURIComponent(p.slice('/server/files/gcodes/'.length));
    const i = M.files.findIndex(f => f.path === name);
    if(i < 0) return J(404, { error:{ message:'File not found' } });
    M.files.splice(i, 1);
    all({ jsonrpc:'2.0', method:'notify_filelist_changed', params:[{ action:'delete_file', item:{ path:name } }] });
    return J(200, { result:{ item:{ path:name } } });
  }

  if(p === '/printer/print/start' && req.method === 'POST'){
    const name = u.searchParams.get('filename') || '';
    if(!FILE(name)) return J(404, { error:{ message:'File not found' } });
    if(M.print.state === 'printing') return J(400, { error:{ message:'Printer is busy' } });
    M.print = { state:'printing', filename:name, print_duration:0, total_duration:0,
                filament_used:0, message:'', info:{ current_layer:1, total_layer: FILE(name).layer_count } };
    say('// Starting ' + name);
    return J(200, { result:'ok' });
  }
  if(p === '/printer/print/pause'  && req.method === 'POST'){
    if(M.print.state !== 'printing') return J(400, { error:{ message:'Printer is not printing' } });
    M.print.state = 'paused'; return J(200, { result:'ok' }); }
  if(p === '/printer/print/resume' && req.method === 'POST'){
    if(M.print.state !== 'paused') return J(400, { error:{ message:'Printer is not paused' } });
    M.print.state = 'printing'; return J(200, { result:'ok' }); }
  if(p === '/printer/print/cancel' && req.method === 'POST'){
    M.print.state = 'cancelled'; say('// Print cancelled'); return J(200, { result:'ok' }); }
  if(p === '/printer/emergency_stop' && req.method === 'POST'){
    M.klippy = 'shutdown'; M.print.state = 'error'; M.print.message = 'Shutdown due to M112';
    for(const k in M.heaters) M.heaters[k].target = 0;
    all({ jsonrpc:'2.0', method:'notify_klippy_shutdown', params:[] });
    return J(200, { result:'ok' }); }
  if(p === '/printer/firmware_restart' && req.method === 'POST'){
    M.klippy = 'ready'; M.print.state = 'standby'; M.print.message = '';
    all({ jsonrpc:'2.0', method:'notify_klippy_ready', params:[] });
    return J(200, { result:'ok' }); }

  if(p === '/printer/info') return J(200, { result:{ state: M.klippy, software_version:'v0.12.0-fake' } });

  J(404, { error:{ message:'no such route: ' + p } });
}

srv.listen(PORT, '127.0.0.1', () => {
  console.log('[fake] a Ginger that is not there, on http://127.0.0.1:' + PORT);
});
