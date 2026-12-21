/* ══════════════════════════════════════════════════════════════════
   FBX  —  reading what Gravity Sketch sends out
   ------------------------------------------------------------------
   A Gravity Sketch export is not one model. The same sketch comes out
   four times over: once tessellated under "Meshes", once as the NURBS
   it was really made of under "Surfaces (NURBS)", once as the low
   subdivision cage under "Splines & Base Mesh", and once as whatever
   construction planes were lying about. Only the first of those is
   anything a nozzle can follow, so that is the one this reader keeps -
   and where there is no such group it falls back to every mesh in the
   file.

   Binary 6.x and 7.x, and the ASCII form too, since a partner sending
   a file has no reason to know which one their exporter wrote.
   ══════════════════════════════════════════════════════════════════ */
(() => {
"use strict";

/* ── binary ──────────────────────────────────────────────────────── */
const MAGIC = 'Kaydara FBX Binary  ';

function isBinary(buf){
  const b = new Uint8Array(buf, 0, Math.min(21, buf.byteLength));
  let s = '';
  for(let i=0;i<20 && i<b.length;i++) s += String.fromCharCode(b[i]);
  return s === MAGIC;
}

function inflate(bytes){
  if(typeof fflate !== 'undefined' && fflate.unzlibSync) return fflate.unzlibSync(bytes);
  throw new Error('no inflate available for compressed FBX arrays');
}

function readBinary(buf){
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  const version = dv.getUint32(23, true);
  const wide = version >= 7500;         // 7.5 moved the record offsets to 64-bit
  let p = 27;
  const u32 = () => { const v = dv.getUint32(p, true); p += 4; return v; };
  const u64 = () => { const lo = dv.getUint32(p, true), hi = dv.getUint32(p+4, true); p += 8;
                      return hi*4294967296 + lo; };
  const off = () => wide ? u64() : u32();
  const str = n => { let s = ''; for(let i=0;i<n;i++) s += String.fromCharCode(u8[p+i]); p += n; return s; };

  function array(kind){
    const len = u32(), enc = u32(), clen = u32();
    let bytes = u8.subarray(p, p + clen);
    p += clen;
    if(enc === 1) bytes = inflate(bytes);
    /* subarray may not be aligned for a typed view, so copy when it is not */
    const per = (kind === 'd' || kind === 'l') ? 8 : (kind === 'b' ? 1 : 4);
    let ab = bytes.buffer, bo = bytes.byteOffset;
    if(bo % per !== 0){ const c = bytes.slice(); ab = c.buffer; bo = c.byteOffset; }
    switch(kind){
      case 'f': return new Float32Array(ab, bo, len);
      case 'd': return new Float64Array(ab, bo, len);
      case 'i': return new Int32Array(ab, bo, len);
      case 'b': return new Uint8Array(ab, bo, len);
      case 'l': { // int64 -> double; indices and ids never exceed 2^53 in practice
        const out = new Float64Array(len), d2 = new DataView(ab, bo, len*8);
        for(let i=0;i<len;i++){
          const lo = d2.getUint32(i*8, true), hi = d2.getInt32(i*8+4, true);
          out[i] = hi*4294967296 + lo;
        }
        return out;
      }
    }
    return null;
  }

  function node(){
    const end = off(), nProp = off(), pLen = off();
    const nameLen = u8[p]; p += 1;
    if(end === 0) return null;
    const name = str(nameLen);
    const props = [], pEnd = p + pLen;
    for(let i=0;i<nProp;i++){
      const t = String.fromCharCode(u8[p]); p += 1;
      switch(t){
        case 'Y': props.push(dv.getInt16(p, true)); p += 2; break;
        case 'C': props.push(!!u8[p]); p += 1; break;
        case 'I': props.push(dv.getInt32(p, true)); p += 4; break;
        case 'F': props.push(dv.getFloat32(p, true)); p += 4; break;
        case 'D': props.push(dv.getFloat64(p, true)); p += 8; break;
        case 'L': { const lo = dv.getUint32(p, true), hi = dv.getInt32(p+4, true); p += 8;
                    props.push(hi*4294967296 + lo); break; }
        case 'S': case 'R': { const n = u32(); props.push(str(n)); break; }
        case 'f': case 'd': case 'i': case 'l': case 'b': props.push(array(t)); break;
        default: p = pEnd; i = nProp; break;     // unknown: skip the property block
      }
    }
    p = pEnd;
    const kids = [];
    while(p < end){
      const k = node();
      if(!k) break;
      kids.push(k);
    }
    p = end;
    return { name, props, kids };
  }

  const roots = [];
  const lim = buf.byteLength - (wide ? 25 : 13);
  while(p < lim){
    const n = node();
    if(!n) break;
    roots.push(n);
  }
  return { version, roots };
}

/* ── ASCII ───────────────────────────────────────────────────────────
   The text form is a nested block language:

       Key: prop, prop, prop {
           Child: ...
       }

   with two things that catch a naive reader out. An array is written
   as a count and then a block holding one long "a:" line that wraps
   over as many lines as it likes, each continuing on a trailing
   comma; and a name arrives as "Class::name" rather than the binary
   form's name-NUL-class. Both are dealt with here, because a partner
   exporting from something other than Gravity Sketch may well send
   this and has no reason to know it matters. */
function readASCII(text){
  let i = 0;
  const n = text.length;
  /* nl: whether a newline counts as space. Inside a property list it
     does not - a newline ends the list unless a comma held it open. */
  function skipWS(nl){
    for(;;){
      while(i < n && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r' ||
                      (nl && text[i] === '\n'))) i++;
      if(i < n && text[i] === ';'){ while(i < n && text[i] !== '\n') i++; if(nl) continue; }
      return;
    }
  }
  function readValue(){
    skipWS(false);
    if(text[i] === '"'){
      i++;
      let s = '';
      while(i < n && text[i] !== '"') s += text[i++];
      i++;
      return s;
    }
    let s = '';
    while(i < n && text[i] !== ',' && text[i] !== '{' && text[i] !== '}' &&
                   text[i] !== '\n' && text[i] !== ';') s += text[i++];
    s = s.trim();
    if(s !== '' && /^[-+]?[0-9.][-+0-9.eE]*$/.test(s)){
      const v = parseFloat(s);
      if(!isNaN(v)) return v;
    }
    return s;
  }
  function parseNodes(){
    const out = [];
    for(;;){
      skipWS(true);
      if(i >= n) break;
      if(text[i] === '}'){ i++; break; }
      let key = '';
      while(i < n && /[A-Za-z0-9_|]/.test(text[i])) key += text[i++];
      if(!key){ i++; continue; }
      skipWS(false);
      if(text[i] !== ':'){ continue; }
      i++;
      const props = [];
      let kids = [];
      for(;;){
        skipWS(false);
        if(i >= n) break;
        const c = text[i];
        if(c === '{'){ i++; kids = parseNodes(); break; }
        if(c === '\n' || c === '}' || c === ';') break;
        if(c === ','){ i++; skipWS(true); continue; }   // a comma holds the list open
        const before = i;
        props.push(readValue());
        if(i === before) i++;                           // never stall
      }
      out.push({ name:key, props, kids });
    }
    return out;
  }
  const roots = parseNodes();
  /* "Vertices: *12 { a: 1,2,3 }" is one array, not a node with a
     child - hand it back the way the binary reader would. */
  const ARRAYS = new Set(['Vertices','PolygonVertexIndex','Normals','UV','UVIndex',
                          'Edges','Points','KnotVector','KnotVectorU','KnotVectorV',
                          'Materials','NormalsIndex','Matrix','Transform']);
  (function walk(ns){
    for(const nd of ns){
      const a = nd.kids.find(k => k.name === 'a');
      if(a){ nd.props = nd.props.concat(a.props); nd.kids = nd.kids.filter(k => k !== a); }
      if(ARRAYS.has(nd.name)){
        const nums = nd.props.filter(v => typeof v === 'number');
        if(nums.length > 2) nd.props = [Float64Array.from(nums)];
      }
      walk(nd.kids);
    }
  })(roots);
  let version = 7400;
  const hdr = roots.find(r => r.name === 'FBXHeaderExtension');
  if(hdr){ const v = hdr.kids.find(k => k.name === 'FBXVersion'); if(v && v.props.length) version = v.props[0]; }
  return { version, roots };
}

function parseFBX(buf){
  if(isBinary(buf)) return readBinary(buf);
  const text = new TextDecoder('utf-8').decode(new Uint8Array(buf));
  if(!/FBXHeaderExtension|Objects:/.test(text)) throw new Error('not an FBX file');
  return readASCII(text);
}

/* ── the document ───────────────────────────────────────────────── */
const find = (nd, name) => nd.kids.find(k => k.name === name);
const findAll = (nd, name) => nd.kids.filter(k => k.name === name);

function props70(nd){
  const d = {};
  const p = find(nd, 'Properties70') || find(nd, 'Properties60');
  if(!p) return d;
  for(const q of p.kids){
    if(q.name !== 'P' && q.name !== 'Property') continue;
    d[q.props[0]] = q.props.slice(4);
  }
  return d;
}

/* FBX object names arrive as "name\0\1Class"; keep the readable half */
const cleanName = s => {
  if(typeof s !== 'string') return '';
  if(s.indexOf('\u0000') >= 0) return s.split('\u0000')[0];   // binary
  const k = s.indexOf('::');
  return k >= 0 ? s.slice(k+2) : s;                           // ASCII
};

/* ── matrices (column-vector convention, row-major storage) ────────── */
const M = {
  ident: () => [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1],
  mul(a, b){
    const r = new Array(16);
    for(let i=0;i<4;i++) for(let j=0;j<4;j++){
      let s = 0;
      for(let k=0;k<4;k++) s += a[i*4+k]*b[k*4+j];
      r[i*4+j] = s;
    }
    return r;
  },
  trans: (x,y,z) => [1,0,0,x, 0,1,0,y, 0,0,1,z, 0,0,0,1],
  scale: (x,y,z) => [x,0,0,0, 0,y,0,0, 0,0,z,0, 0,0,0,1],
  rotX(a){ const c = Math.cos(a), s = Math.sin(a); return [1,0,0,0, 0,c,-s,0, 0,s,c,0, 0,0,0,1]; },
  rotY(a){ const c = Math.cos(a), s = Math.sin(a); return [c,0,s,0, 0,1,0,0, -s,0,c,0, 0,0,0,1]; },
  rotZ(a){ const c = Math.cos(a), s = Math.sin(a); return [c,-s,0,0, s,c,0,0, 0,0,1,0, 0,0,0,1]; },
  /* FBX names the euler order by the axis that turns FIRST, and a
     vector sits on the right of the matrix - so eEulerXYZ composes as
     Rz·Ry·Rx, the first axis innermost. */
  euler(r, order){
    const D = Math.PI/180;
    const X = M.rotX(r[0]*D), Y = M.rotY(r[1]*D), Z = M.rotZ(r[2]*D);
    switch(order|0){
      case 1: return M.mul(M.mul(Y, Z), X);   // XZY
      case 2: return M.mul(M.mul(X, Z), Y);   // YZX
      case 3: return M.mul(M.mul(Z, X), Y);   // YXZ
      case 4: return M.mul(M.mul(Y, X), Z);   // ZXY
      case 5: return M.mul(M.mul(X, Y), Z);   // ZYX
      default: return M.mul(M.mul(Z, Y), X);  // XYZ
    }
  },
  invRot(m){ // transpose of the 3x3, for the inverse of a pure rotation
    return [m[0],m[4],m[8],0, m[1],m[5],m[9],0, m[2],m[6],m[10],0, 0,0,0,1];
  },
  apply(m, x, y, z){
    return [ m[0]*x + m[1]*y + m[2]*z + m[3],
             m[4]*x + m[5]*y + m[6]*z + m[7],
             m[8]*x + m[9]*y + m[10]*z + m[11] ];
  }
};

/* The full FBX local transform, pivots and all. A Gravity Sketch file
   only ever uses T/R/S, but a file that has been through Blender or
   Maya on the way will carry pivots, and dropping them puts the
   drawing in the wrong place with no sign that anything went wrong. */
function localMatrix(p){
  const g = (k, d) => { const v = p[k]; return v && v.length >= 3 ? [+v[0], +v[1], +v[2]] : d; };
  const T  = g('Lcl Translation', [0,0,0]);
  const R  = g('Lcl Rotation', [0,0,0]);
  const Sc = g('Lcl Scaling', [1,1,1]);
  const order = p['RotationOrder'] ? (+p['RotationOrder'][0] | 0) : 0;
  const active = p['RotationActive'] ? !!+p['RotationActive'][0] : false;
  const Roff = g('RotationOffset', [0,0,0]), Rpiv = g('RotationPivot', [0,0,0]);
  const Soff = g('ScalingOffset', [0,0,0]),  Spiv = g('ScalingPivot', [0,0,0]);
  const pre  = active ? g('PreRotation', [0,0,0])  : [0,0,0];
  const post = active ? g('PostRotation', [0,0,0]) : [0,0,0];

  let m = M.trans(T[0], T[1], T[2]);
  m = M.mul(m, M.trans(Roff[0], Roff[1], Roff[2]));
  m = M.mul(m, M.trans(Rpiv[0], Rpiv[1], Rpiv[2]));
  m = M.mul(m, M.euler(pre, 0));
  m = M.mul(m, M.euler(R, order));
  m = M.mul(m, M.invRot(M.euler(post, 0)));
  m = M.mul(m, M.trans(-Rpiv[0], -Rpiv[1], -Rpiv[2]));
  m = M.mul(m, M.trans(Soff[0], Soff[1], Soff[2]));
  m = M.mul(m, M.trans(Spiv[0], Spiv[1], Spiv[2]));
  m = M.mul(m, M.scale(Sc[0], Sc[1], Sc[2]));
  m = M.mul(m, M.trans(-Spiv[0], -Spiv[1], -Spiv[2]));
  return m;
}
function geometricMatrix(p){
  const g = (k, d) => { const v = p[k]; return v && v.length >= 3 ? [+v[0], +v[1], +v[2]] : d; };
  const T = g('GeometricTranslation', [0,0,0]);
  const R = g('GeometricRotation', [0,0,0]);
  const S = g('GeometricScaling', [1,1,1]);
  if(!T[0] && !T[1] && !T[2] && !R[0] && !R[1] && !R[2] && S[0] === 1 && S[1] === 1 && S[2] === 1) return null;
  return M.mul(M.mul(M.trans(T[0],T[1],T[2]), M.euler(R, 0)), M.scale(S[0],S[1],S[2]));
}

/* ── axis + unit ────────────────────────────────────────────────────
   Bring whatever the file calls up round to Z-up, which is the way the
   bed lies, and say how many millimetres one unit is worth. */
function axisMatrix(g){
  const num = (k, d) => g[k] ? +g[k][0] : d;
  const up = num('UpAxis', 2), ups = num('UpAxisSign', 1);
  const fr = num('FrontAxis', 1), frs = num('FrontAxisSign', 1);
  const co = num('CoordAxis', 0), cos = num('CoordAxisSign', 1);
  const axis = (i, s) => { const v = [0,0,0]; v[i] = s; return v; };
  const U = axis(up, ups), F = axis(fr, frs), C = axis(co, cos);
  /* rows: where the file's X, Y, Z go. Right stays right, the front
     axis becomes -Y (into the screen) and up becomes +Z. */
  const m = M.ident();
  for(let k=0;k<3;k++){ m[0*4+k] = C[k]; m[1*4+k] = F[k]; m[2*4+k] = U[k]; }
  /* the basis above maps file->(right, front, up); front should point
     away from the viewer, which is -Y on the bed */
  for(let k=0;k<3;k++) m[1*4+k] = -m[1*4+k];
  return m;
}

/* ── polygons to triangles ──────────────────────────────────────────
   PolygonVertexIndex runs on until a negative index, which is the last
   corner of that face with its bits flipped. Gravity Sketch sends
   quads; a subdivision cage can send n-gons. Fanning is enough: these
   faces are planar and convex by construction. */
function triangulate(pvi){
  const tris = [];
  let face = [];
  for(let i=0;i<pvi.length;i++){
    let v = pvi[i];
    const last = v < 0;
    if(last) v = -v - 1;
    face.push(v);
    if(last){
      for(let k=1;k<face.length-1;k++) tris.push(face[0], face[k], face[k+1]);
      face = [];
    }
  }
  return tris;
}

/* ── curves ─────────────────────────────────────────────────────────
   The strokes. In Gravity Sketch a drawn line IS a NURBS curve, and
   the mesh beside it in the file is only the tube the viewport puts
   round it to show you where the line went. The line is the thing
   worth having: it has no thickness to argue with, so how wide and
   how deep the engraving goes stays ours to set rather than something
   to be measured back out of a tessellation.

   de Boor, with the two forms Gravity Sketch writes: clamped open for
   a stroke, and periodic for a closed outline, which stores the wrap
   in the knots and expects the first few control points repeated at
   the end. */
function deBoor(t, degree, cps, knots){
  let s = degree;
  while(s < knots.length - degree - 1 && t >= knots[s+1]) s++;
  const d = [];
  for(let i=0;i<=degree;i++){
    const c = cps[s - degree + i];
    d.push([c[0], c[1], c[2], c[3]]);
  }
  for(let r=1;r<=degree;r++){
    for(let i=degree;i>=r;i--){
      const kl = knots[s - degree + i], kr = knots[s + 1 + i - r];
      const a = (kr - kl) > 1e-12 ? (t - kl)/(kr - kl) : 0;
      const p = d[i], q = d[i-1];
      d[i] = [q[0] + (p[0]-q[0])*a, q[1] + (p[1]-q[1])*a,
              q[2] + (p[2]-q[2])*a, q[3] + (p[3]-q[3])*a];
    }
  }
  const r = d[degree], w = Math.abs(r[3]) > 1e-9 ? r[3] : 1;
  return [r[0]/w, r[1]/w, r[2]/w];
}
function curvePoints(node){
  const num = name => { const g = find(node, name); return g && g.props.length ? g.props[0] : null; };
  const order = num('Order') | 0;
  const form = String(num('Form') || 'Open');
  const P = (find(node, 'Points') || {}).props;
  const K = (find(node, 'KnotVector') || {}).props;
  if(!order || order < 2 || !P || !P[0] || !K || !K[0]) return null;
  const pts = P[0], knots = Array.from(K[0]);
  const cps = [];
  for(let i=0;i+3<pts.length;i+=4) cps.push([pts[i], pts[i+1], pts[i+2], pts[i+3]]);
  if(cps.length < order) return null;
  const degree = order - 1;
  if(form === 'Closed') cps.push(cps[0].slice());
  else if(form === 'Periodic') for(let i=0;i<degree;i++) cps.push(cps[i].slice());
  const t0 = knots[degree], t1 = knots[cps.length];
  if(!(t1 > t0)) return null;
  /* sample well past what the shape needs and let the caller thin it
     down in millimetres, where the tolerance means something */
  const n = Math.max(32, Math.min(6000, Math.round((t1 - t0)*24)));
  const out = [];
  for(let i=0;i<=n;i++){
    const t = t0 + (t1 - t0)*i/n;
    out.push(deBoor(Math.min(t, t1 - 1e-9), degree, cps, knots));
  }
  return { pts: out, closed: form === 'Closed' || form === 'Periodic' };
}

/* ── the scene ──────────────────────────────────────────────────── */
const GS_GROUPS = ['Meshes', 'Surfaces (NURBS)', 'Splines & Base Mesh',
                   'Construction Geometry', 'Lights'];

function buildScene(doc){
  const objs = new Map();
  const objectsNode = doc.roots.find(r => r.name === 'Objects');
  const gs = doc.roots.find(r => r.name === 'GlobalSettings');
  const global = gs ? props70(gs) : {};
  if(!objectsNode) throw new Error('FBX has no Objects block');

  for(const k of objectsNode.kids){
    const id = typeof k.props[0] === 'number' ? k.props[0] : k.props[0];
    objs.set(id, { id, cls:k.name, name:cleanName(k.props[1]), sub:cleanName(k.props[2]),
                   node:k, parent:null, children:[], geo:[] });
  }
  const connNode = doc.roots.find(r => r.name === 'Connections');
  if(connNode){
    for(const c of connNode.kids){
      const [kind, a, b] = c.props;
      if(kind !== 'OO') continue;
      const A = objs.get(a), B = objs.get(b);
      if(!A) continue;
      if(!B){ A.parent = 0; continue; }           // straight to the document root
      B.children.push(A);
      if(A.cls === 'Model'){ if(A.parent === null) A.parent = B; }
      else if(A.cls === 'Geometry') B.geo.push(A);
    }
  }

  /* which Gravity Sketch group a model sits under, if any */
  const groupOf = o => {
    let cur = o, guard = 0;
    while(cur && typeof cur === 'object' && guard++ < 64){
      if(GS_GROUPS.includes(cur.name)) return cur.name;
      cur = cur.parent;
    }
    return null;
  };
  const pathOf = o => {
    const parts = []; let cur = o, guard = 0;
    while(cur && typeof cur === 'object' && guard++ < 64){ parts.push(cur.name || cur.sub); cur = cur.parent; }
    return parts.reverse().join('/');
  };

  const worldCache = new Map();
  const worldOf = o => {
    if(worldCache.has(o.id)) return worldCache.get(o.id);
    const local = localMatrix(props70(o.node));
    const parent = (o.parent && typeof o.parent === 'object') ? worldOf(o.parent) : M.ident();
    const m = M.mul(parent, local);
    worldCache.set(o.id, m);
    return m;
  };

  const AX = axisMatrix(global);
  const unitCM = global['UnitScaleFactor'] ? +global['UnitScaleFactor'][0] : 1;
  const mmPerUnit = unitCM * 10;

  const groupsPresent = new Set();
  for(const o of objs.values()) if(o.cls === 'Model' && GS_GROUPS.includes(o.name)) groupsPresent.add(o.name);
  const preferMeshes = groupsPresent.has('Meshes');

  const out = [], curves = [];
  const seen = new Set(), seenC = new Set();
  for(const o of objs.values()){
    if(o.cls !== 'Model') continue;
    /* the strokes - taken wherever they sit, since Gravity Sketch
       files them under Splines and the construction groups, never
       under Meshes */
    for(const g of o.geo){
      if(g.sub !== 'NurbsCurve') continue;
      const world = M.mul(AX, worldOf(o));
      const key = g.id + '|' + world.map(v => v.toFixed(4)).join(',');
      if(seenC.has(key)) continue;
      seenC.add(key);
      const c = curvePoints(g.node);
      if(!c || c.pts.length < 2) continue;
      const pts = c.pts.map(q => {
        const w = M.apply(world, q[0], q[1], q[2]);
        return [w[0]*mmPerUnit, w[1]*mmPerUnit, w[2]*mmPerUnit];
      });
      curves.push({ id: g.id, model: o.id, name: o.name || g.name || 'stroke',
                    group: groupOf(o), path: pathOf(o), pts, closed: c.closed });
    }
    for(const g of o.geo){
      const vNode = find(g.node, 'Vertices');
      const pNode = find(g.node, 'PolygonVertexIndex');
      if(!vNode || !pNode || !vNode.props[0] || !pNode.props[0]) continue;   // NURBS, curves, lights
      const group = groupOf(o);
      if(preferMeshes && group !== 'Meshes') continue;
      if(!preferMeshes && (group === 'Surfaces (NURBS)' || group === 'Lights')) continue;

      const world = M.mul(AX, worldOf(o));
      const geoM = geometricMatrix(props70(o.node));
      const full = geoM ? M.mul(world, geoM) : world;

      /* The same geometry hangs off several models in a Gravity Sketch
         file. Two instances of one geometry at one transform are one
         object, however many times the export repeats them. */
      const key = g.id + '|' + full.map(v => v.toFixed(4)).join(',');
      if(seen.has(key)) continue;
      seen.add(key);

      const src = vNode.props[0];
      const nv = (src.length / 3) | 0;
      const pos = new Float32Array(nv*3);
      for(let i=0;i<nv;i++){
        const q = M.apply(full, src[i*3], src[i*3+1], src[i*3+2]);
        pos[i*3] = q[0]*mmPerUnit; pos[i*3+1] = q[1]*mmPerUnit; pos[i*3+2] = q[2]*mmPerUnit;
      }
      const tri = triangulate(pNode.props[0]);
      if(!tri.length) continue;
      /* a mirrored transform flips the winding; put it back so every
         object's normals agree with its volume */
      const det = full[0]*(full[5]*full[10] - full[6]*full[9])
                - full[1]*(full[4]*full[10] - full[6]*full[8])
                + full[2]*(full[4]*full[9]  - full[5]*full[8]);
      if(det < 0) for(let i=0;i<tri.length;i+=3){ const t = tri[i+1]; tri[i+1] = tri[i+2]; tri[i+2] = t; }

      out.push({ id: g.id, model: o.id, name: o.name || g.name || 'object',
                 group, path: pathOf(o),
                 pos, idx: (nv > 65535 ? new Uint32Array(tri) : new Uint16Array(tri)) });
    }
  }
  return { meshes: out, curves, mmPerUnit, version: doc.version,
           groups: [...groupsPresent], upAxis: global['UpAxis'] ? +global['UpAxis'][0] : 2 };
}

window.FBX = { parse: parseFBX, scene: buildScene, isBinary, M, readASCII };

})();
