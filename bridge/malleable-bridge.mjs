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
   The certificate is the printer's own and signed by nobody, so it is
   not checked: there is no authority to check it against. The access
   code is the password.

   Which TLS the printer wants is not something to assume. Implicit
   means the handshake starts the moment the socket opens, on 990;
   explicit means an ordinary FTP greeting in the clear and then AUTH
   TLS, usually on 21. Guessing wrong gives you a handshake error that
   reads like a broken printer rather than a wrong dialect - "wrong
   version number" is a TLS client being handed plain text. So try
   them, in order, and remember which one answered.

   Plain FTP is never tried on its own: the access code would cross the
   network in the clear, and that is a choice to make deliberately in
   the config, not something to fall back into. */
let tlsLearnt = null;                  // the way in that worked last time

function attempts(){
  const p = CFG.printer;
  const want = String(p.tls || 'auto').toLowerCase();
  if(want === 'implicit') return [{ tls:'implicit', port:p.port }];
  if(want === 'explicit') return [{ tls:'explicit', port:p.port }];
  if(want === 'none')     return [{ tls:'none',     port:p.port }];
  if(tlsLearnt) return [tlsLearnt];
  const out = [{ tls:'implicit', port:p.port }, { tls:'explicit', port:p.port }];
  if(p.port !== 21) out.push({ tls:'explicit', port:21 });
  return out;
}

/* Never let the access code out in a message that goes anywhere. */
const scrub = (e) => String(e && e.message || e).split(CFG.printer.code || '\u0000').join('***');

async function openPrinter(onTry){
  const p = CFG.printer;
  if(!p.host) throw new Error('no printer address is set - put one in bridge/config.json');
  if(!p.code) throw new Error('no access code is set - put one in bridge/config.json');
  const tried = [];
  for(const a of attempts()){
    const client = new FtpClient(30000);
    client.ftp.verbose = false;
    try {
      await client.access({
        host: p.host, port: a.port, user: p.user, password: p.code,
        secure: a.tls === 'implicit' ? 'implicit' : a.tls === 'explicit',
        secureOptions: { rejectUnauthorized: false }
      });
      tlsLearnt = a;
      if(onTry) onTry(a, null);
      return { client, how: a };
    } catch(e){
      client.close();
      const why = scrub(e);
      tried.push(a.tls + ' on ' + a.port + ': ' + why);
      if(onTry) onTry(a, why);
      /* A refused login is an answer, not a wrong dialect: the port
         and the handshake were right and the code was not. Saying so
         beats listing every other thing that was tried afterwards. */
      if(/530|not logged in|login incorrect/i.test(why))
        throw new Error('the printer refused the access code (' + a.tls + ' on ' + a.port + ')');
    }
  }
  throw new Error('could not reach the printer. Tried - ' + tried.join(' | '));
}

async function putOnPrinter(name, buf){
  const p = CFG.printer;
  const { client, how } = await openPrinter();
  try {
    const dir = p.dir && p.dir !== '/' ? p.dir : '';
    if(dir) await client.ensureDir(dir);
    const remote = (dir ? dir.replace(/\/$/, '') : '') + '/' + name;
    await client.uploadFrom(Readable.from(buf), remote);
    return { remote, how };
  } finally { client.close(); }
}

/* ── node malleable-bridge.mjs --test ─────────────────────────────
   Answers the only question that matters when it will not work: can
   this machine log in to that printer at all, and which way round. It
   lists the card and sends nothing. */
if(process.argv.includes('--test')){
  const p = CFG.printer;
  console.log('\nTrying ' + (p.host || '(no address set)') + ' as ' + p.user + '\n');
  let got = null;
  try {
    got = await openPrinter((a, why) => {
      console.log('  ' + (why ? 'no ' : 'yes') + '  ' + a.tls.padEnd(8) + ' on ' + String(a.port).padEnd(5)
                  + (why ? '  ' + why : '  <- this is the one'));
    });
  } catch(e){
    console.log('\n  ' + scrub(e));
    console.log('\n  Things worth checking:');
    console.log('   - is LAN Only Mode on, on the printer?');
    console.log('   - is this Mac on the same network as ' + (p.host || 'it') + '?');
    console.log('   - is the access code current? It changes if the printer is reset.');
    console.log('');
    process.exit(1);
  }
  try {
    /* Some firmware logs you in happily and then never answers a
       directory listing. That is not a failure worth waiting out. */
    const list = await Promise.race([
      got.client.list(),
      new Promise((_, no) => setTimeout(() => no(new Error('the printer did not answer a listing')), 8000))
    ]);
    console.log('\n  Logged in. The card holds ' + list.length + ' item'
                + (list.length === 1 ? '' : 's') + (list.length ? ':' : '.'));
    for(const f of list.slice(0, 12))
      console.log('   ' + (f.isDirectory ? 'dir ' : '    ') + f.name);
    if(list.length > 12) console.log('   ... and ' + (list.length - 12) + ' more');
    console.log('\n  Put this in config.json to skip the guessing next time:');
    console.log('    "tls": "' + got.how.tls + '", "port": ' + got.how.port + '\n');
  } catch(e){
    console.log('\n  Logged in, but could not list the card: ' + scrub(e));
    console.log('  An upload may still work.\n');
  } finally { got.client.close(); }
  process.exit(0);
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
      const { remote, how } = await putOnPrinter(name, buf);
      console.log(new Date().toISOString() + '  sent ' + name + '  ' + (buf.length/1024).toFixed(0)
                + 'KB -> ' + CFG.printer.host + remote + '  (' + how.tls + ' on ' + how.port + ')  '
                + (Date.now()-t0) + 'ms');
      return json(res, 200, { ok:true, name, path:remote, bytes:buf.length, ms:Date.now()-t0,
        note:'on the card. Start it from the printer\'s screen.' });
    } catch(e){
      const msg = scrub(e);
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
