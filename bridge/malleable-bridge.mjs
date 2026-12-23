#!/usr/bin/env node
/* ══════════════════════════════════════════════════════════════════
   MALLEABLE BRIDGE
   ------------------------------------------------------------------
   A browser cannot hand a file to a printer. The X1C speaks FTPS on
   990 and MQTT on 8883, and a page has neither socket; it cannot even
   reach 192.168.x.x from an https:// origin. So the page talks to this
   instead - a few hundred lines listening on the loopback address of
   the machine you are drawing on - and this talks to the printer over
   your own network.

   It does one thing: take a gcode file and put it on the printer's
   card. It does NOT start the print. That is deliberate. Starting a
   print is the one instruction that moves a hot nozzle without anyone
   watching, and the machine's own screen is a better place to confirm
   it than a web page two rooms away.

   Run it:   node malleable-bridge.mjs
   Configure it: bridge/config.json, or the environment - see
   config.example.json. The access code is read from there and is
   never logged, never echoed back to the page, and never committed.
   ══════════════════════════════════════════════════════════════════ */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client as FtpClient } from 'basic-ftp';
import { Readable } from 'node:stream';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = '1.0.0';

/* ── what it is allowed to talk to ────────────────────────────────
   The page that may call this is named, not guessed. Anything on the
   internet can try to reach a port on your loopback once a browser is
   pointed at it, so the origin is checked against a list and the
   socket is bound to 127.0.0.1, which keeps the rest of the network
   out of it. */
const DEFAULTS = {
  port: 8787,
  origins: [
    'https://malleable.noahtaylor.co',
    'https://noahtaylor.co',
    'http://127.0.0.1:8080', 'http://localhost:8080'
  ],
  printer: { host: '', port: 990, user: 'bblp', code: '', dir: '/', name: 'X1C' },
  token: '',
  maxBytes: 64 * 1024 * 1024
};

function loadConfig(){
  const file = path.join(HERE, 'config.json');
  let cfg = JSON.parse(JSON.stringify(DEFAULTS));
  if(fs.existsSync(file)){
    const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
    cfg = { ...cfg, ...disk, printer: { ...cfg.printer, ...(disk.printer || {}) } };
  }
  /* The environment wins, so the code can be kept out of a file
     altogether if you would rather export it in your shell. */
  if(process.env.MALLEABLE_PRINTER_HOST) cfg.printer.host = process.env.MALLEABLE_PRINTER_HOST;
  if(process.env.MALLEABLE_PRINTER_CODE) cfg.printer.code = process.env.MALLEABLE_PRINTER_CODE;
  if(process.env.MALLEABLE_PRINTER_PORT) cfg.printer.port = +process.env.MALLEABLE_PRINTER_PORT;
  if(process.env.MALLEABLE_PRINTER_DIR)  cfg.printer.dir  = process.env.MALLEABLE_PRINTER_DIR;
  if(process.env.MALLEABLE_BRIDGE_PORT)  cfg.port = +process.env.MALLEABLE_BRIDGE_PORT;
  if(process.env.MALLEABLE_BRIDGE_TOKEN) cfg.token = process.env.MALLEABLE_BRIDGE_TOKEN;
  if(process.env.MALLEABLE_ORIGINS) cfg.origins = process.env.MALLEABLE_ORIGINS.split(',').map(s=>s.trim()).filter(Boolean);
  return cfg;
}
let CFG = loadConfig();

/* A gcode file's name, with everything that is not a filename taken
   out of it: the page is not trusted to name a path, only a file. */
const safeName = (s) => {
  const base = String(s || 'malleable.gcode').split(/[\\/]/).pop();
  const clean = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 120);
  return /\.(gcode|gco|g|3mf)$/i.test(clean) ? clean : (clean || 'malleable') + '.gcode';
};

/* ── CORS, including the private-network preflight ────────────────
   A page on the public internet reaching a private address is asked
   for an extra round trip by Chrome before the real request: it sends
   Access-Control-Request-Private-Network and will not proceed unless
   the answer allows it by name. */
function cors(req, res){
  const origin = req.headers.origin || '';
  const ok = CFG.origins.includes(origin);
  if(ok){
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-malleable-token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
    if(req.headers['access-control-request-private-network'] === 'true')
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  return ok;
}

const json = (res, code, body) => {
  const b = Buffer.from(JSON.stringify(body));
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': b.length });
  res.end(b);
};

function readBody(req, limit){
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', c => {
      n += c.length;
      if(n > limit){ reject(new Error('that file is larger than the ' + (limit/1048576).toFixed(0) + 'MB this will accept')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* ── the printer ──────────────────────────────────────────────────
   Implicit TLS on 990 with a certificate the printer signed itself,
   which is why the certificate is not checked: there is no authority
   to check it against. The access code is the password. */
async function putOnPrinter(name, buf){
  const p = CFG.printer;
  if(!p.host) throw new Error('no printer address is set - put one in bridge/config.json');
  if(!p.code) throw new Error('no access code is set - put one in bridge/config.json');
  const client = new FtpClient(30000);
  client.ftp.verbose = false;
  try {
    await client.access({
      host: p.host, port: p.port, user: p.user, password: p.code,
      secure: 'implicit', secureOptions: { rejectUnauthorized: false }
    });
    const dir = p.dir && p.dir !== '/' ? p.dir : '';
    if(dir) await client.ensureDir(dir);
    const remote = (dir ? dir.replace(/\/$/, '') : '') + '/' + name;
    await client.uploadFrom(Readable.from(buf), remote);
    return remote;
  } finally { client.close(); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const allowed = cors(req, res);

  if(req.method === 'OPTIONS'){ res.writeHead(allowed ? 204 : 403).end(); return; }
  if(!allowed) return json(res, 403, { ok:false, error:'this bridge does not answer ' + (req.headers.origin || 'requests with no origin') });
  if(CFG.token && req.headers['x-malleable-token'] !== CFG.token)
    return json(res, 401, { ok:false, error:'wrong or missing token' });

  /* What the page asks before it offers the button. It says nothing
     about the access code beyond whether one is set. */
  if(req.method === 'GET' && url.pathname === '/ping')
    return json(res, 200, { ok:true, name:'malleable-bridge', version:VERSION,
      printer:{ name:CFG.printer.name, host:CFG.printer.host, configured: !!(CFG.printer.host && CFG.printer.code) },
      startsPrints:false });

  if(req.method === 'POST' && url.pathname === '/send'){
    let body;
    try { body = JSON.parse((await readBody(req, CFG.maxBytes)).toString('utf8')); }
    catch(e){ return json(res, 400, { ok:false, error:'could not read that: ' + e.message }); }
    const gcode = typeof body.gcode === 'string' ? body.gcode : '';
    if(!gcode.trim()) return json(res, 400, { ok:false, error:'no gcode in that request' });
    const name = safeName(body.name);
    const buf = Buffer.from(gcode, 'utf8');
    const t0 = Date.now();
    try {
      const remote = await putOnPrinter(name, buf);
      console.log(new Date().toISOString() + '  sent ' + name + '  ' + (buf.length/1024).toFixed(0)
                + 'KB -> ' + CFG.printer.host + remote + '  ' + (Date.now()-t0) + 'ms');
      return json(res, 200, { ok:true, name, path:remote, bytes:buf.length, ms:Date.now()-t0,
        note:'on the card. Start it from the printer\'s screen.' });
    } catch(e){
      /* Never let the access code out in an error string. */
      const msg = String(e && e.message || e).split(CFG.printer.code || '\u0000').join('***');
      console.error(new Date().toISOString() + '  FAILED ' + name + ': ' + msg);
      return json(res, 502, { ok:false, error: msg });
    }
  }
  return json(res, 404, { ok:false, error:'no such thing here' });
});

/* Loopback only. Nothing else on the network can reach it. */
server.listen(CFG.port, '127.0.0.1', () => {
  const p = CFG.printer;
  console.log('Malleable bridge ' + VERSION + ' on http://127.0.0.1:' + CFG.port);
  console.log('  printer: ' + (p.host
    ? p.name + ' at ' + p.host + ':' + p.port + ' (' + (p.code ? 'access code set' : 'NO ACCESS CODE') + ')'
    : 'not configured - see bridge/config.example.json'));
  console.log('  pages allowed: ' + CFG.origins.join(', '));
  console.log('  uploads only - it will not start a print');
});
