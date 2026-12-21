/* ══════════════════════════════════════════════════════════════════
   SURFACE  —  rings that follow the rim
   ------------------------------------------------------------------
   A planter drawn in Gravity Sketch does not have a flat top. This
   one's rim runs from 224 mm up to 248 mm, a 24 mm wave all the way
   round. Cut that with flat planes and the last two dozen layers come
   apart into arcs with nothing joining them, and a single spiral has
   to jump the gap - which is the long travel across the top and the
   mess that comes with it.

   So the wall is not cut in planes at all. A scalar field is laid over
   the surface itself: nought along the bottom edge, one along the rim,
   the normalised geodesic distance between them. Its isolines are
   closed curves that lie ON the shell, so every one of them is whole,
   and the last of them IS the rim - wave and all. The spiral climbs
   through those instead of through planes, and the print finishes
   along the edge the sketch actually drew.

   The floor is still flat, because the bottom is.
   ══════════════════════════════════════════════════════════════════ */
(() => {
"use strict";

/* ── the open edges, chained into loops ──────────────────────────── */
function boundaryLoops(m){
  const P = m.pos, I = m.idx, nv = P.length/3;
  const count = new Map();
  const key = (a,b) => a < b ? a*nv + b : b*nv + a;
  for(let t=0;t<I.length;t+=3){
    const a=I[t], b=I[t+1], c=I[t+2];
    for(const [p,q] of [[a,b],[b,c],[c,a]]){ const k = key(p,q); count.set(k, (count.get(k)||0) + 1); }
  }
  const adj = new Map();
  for(const [k, v] of count){
    if(v !== 1) continue;
    const a = Math.floor(k/nv), b = k % nv;
    if(!adj.has(a)) adj.set(a, []);
    if(!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b); adj.get(b).push(a);
  }
  const seen = new Set(), loops = [];
  for(const s of adj.keys()){
    if(seen.has(s)) continue;
    const L = [s]; seen.add(s);
    let cur = s, prev = -1, guard = 0;
    while(guard++ < nv + 4){
      const nb = adj.get(cur) || [];
      let nx = -1;
      for(const x of nb) if(x !== prev && !seen.has(x)){ nx = x; break; }
      if(nx < 0) break;
      L.push(nx); seen.add(nx); prev = cur; cur = nx;
    }
    if(L.length < 3) continue;
    let zs = 0, zMin = Infinity, zMax = -Infinity;
    for(const i of L){ const z = P[i*3+2]; zs += z; if(z < zMin) zMin = z; if(z > zMax) zMax = z; }
    loops.push({ verts:L, meanZ: zs/L.length, zMin, zMax });
  }
  loops.sort((a,b) => a.meanZ - b.meanZ);
  return loops;
}

/* ── distance over the surface, from a set of vertices ───────────── */
function dijkstra(m, sources){
  const P = m.pos, I = m.idx, nv = P.length/3, nt = I.length/3;
  const deg = new Uint32Array(nv);
  for(let t=0;t<nt;t++){ deg[I[t*3]] += 2; deg[I[t*3+1]] += 2; deg[I[t*3+2]] += 2; }
  const off = new Uint32Array(nv+1);
  for(let i=0;i<nv;i++) off[i+1] = off[i] + deg[i];
  const nbr = new Uint32Array(off[nv]), fill = new Uint32Array(nv);
  const put = (a,b) => { nbr[off[a] + fill[a]++] = b; };
  for(let t=0;t<nt;t++){
    const a=I[t*3], b=I[t*3+1], c=I[t*3+2];
    put(a,b); put(a,c); put(b,a); put(b,c); put(c,a); put(c,b);
  }
  const dist = new Float64Array(nv).fill(Infinity);
  const heap = new Uint32Array(off[nv] + nv + 8);
  let hn = 0;
  const push = v => {
    let i = hn++;
    heap[i] = v;
    while(i > 0){
      const p = (i-1) >> 1;
      if(dist[heap[p]] <= dist[heap[i]]) break;
      const t = heap[p]; heap[p] = heap[i]; heap[i] = t; i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    heap[0] = heap[--hn];
    let i = 0;
    for(;;){
      const l = i*2+1, r = l+1;
      let s = i;
      if(l < hn && dist[heap[l]] < dist[heap[s]]) s = l;
      if(r < hn && dist[heap[r]] < dist[heap[s]]) s = r;
      if(s === i) break;
      const t = heap[s]; heap[s] = heap[i]; heap[i] = t; i = s;
    }
    return top;
  };
  for(const s of sources){ dist[s] = 0; push(s); }
  const done = new Uint8Array(nv);
  while(hn > 0){
    const u = pop();
    if(done[u]) continue;
    done[u] = 1;
    const du = dist[u];
    for(let e=off[u]; e<off[u+1]; e++){
      const v = nbr[e];
      if(done[v]) continue;
      const d = du + Math.hypot(P[u*3]-P[v*3], P[u*3+1]-P[v*3+1], P[u*3+2]-P[v*3+2]);
      if(d < dist[v]){ dist[v] = d; push(v); }
    }
  }
  return dist;
}

/* Nought at the bottom edge, one at the rim. Where the rim dips, the
   wall there is shorter and the same field covers it in the same
   number of turns, which is exactly what keeps the spiral unbroken. */
function heightField(m, bottom, top){
  const dB = dijkstra(m, bottom), dT = dijkstra(m, top);
  const nv = m.pos.length/3;
  const h = new Float64Array(nv);
  let sum = 0, n = 0;
  for(let i=0;i<nv;i++){
    const s = dB[i] + dT[i];
    h[i] = s > 1e-12 ? dB[i]/s : 0;
    if(isFinite(s)){ sum += s; n++; }
  }
  return { h, meanLen: n ? sum/n : 0 };
}

/* ── marching triangles ──────────────────────────────────────────
   The isoline of a per-vertex scalar, as the longest closed curve it
   makes. The crossing is named by the edge it sits on, so the two
   triangles sharing that edge hand back one point and the curve
   closes exactly. */
function ringAt(m, h, t, triMin, triMax){
  const P = m.pos, I = m.idx, nt = I.length/3, nv = P.length/3;
  const pts = new Map(), segs = [];
  const ekey = (a,b) => a < b ? a*nv + b : b*nv + a;
  const cut = (a, b) => {
    const k = ekey(a,b);
    if(!pts.has(k)){
      const lo = Math.min(a,b), hi = Math.max(a,b);
      let f = (t - h[lo])/((h[hi] - h[lo]) || 1e-12);
      f = f < 0 ? 0 : f > 1 ? 1 : f;
      pts.set(k, [P[lo*3] + (P[hi*3]-P[lo*3])*f,
                  P[lo*3+1] + (P[hi*3+1]-P[lo*3+1])*f,
                  P[lo*3+2] + (P[hi*3+2]-P[lo*3+2])*f]);
    }
    return k;
  };
  for(let i=0;i<nt;i++){
    if(triMin[i] > t || triMax[i] < t) continue;
    const a=I[i*3], b=I[i*3+1], c=I[i*3+2];
    const sa = h[a] < t, sb = h[b] < t, sc = h[c] < t;
    if(sa === sb && sb === sc) continue;
    const k = [];
    if(sa !== sb) k.push(cut(a,b));
    if(sb !== sc) k.push(cut(b,c));
    if(sc !== sa) k.push(cut(c,a));
    if(k.length === 2) segs.push(k);
  }
  if(segs.length < 3) return null;
  const adj = new Map();
  segs.forEach((s, i) => { for(const e of [0,1]){
    if(!adj.has(s[e])) adj.set(s[e], []); adj.get(s[e]).push(i); }});
  const used = new Uint8Array(segs.length);
  let best = null, bestLen = -1;
  for(let s0=0;s0<segs.length;s0++){
    if(used[s0]) continue;
    const chain = [segs[s0][0], segs[s0][1]];
    used[s0] = 1;
    let closed = false, guard = 0;
    while(guard++ < segs.length + 4){
      const tail = chain[chain.length-1];
      const cand = adj.get(tail) || [];
      let found = -1;
      for(const i of cand) if(!used[i]){ found = i; break; }
      if(found < 0) break;
      used[found] = 1;
      const nk = segs[found][0] === tail ? segs[found][1] : segs[found][0];
      if(nk === chain[0]){ closed = true; break; }
      chain.push(nk);
    }
    if(!closed || chain.length < 3) continue;
    const line = chain.map(k => pts.get(k));
    let len = 0;
    for(let i=0;i<line.length;i++){
      const p = line[i], q = line[(i+1)%line.length];
      len += Math.hypot(q[0]-p[0], q[1]-p[1], q[2]-p[2]);
    }
    if(len > bestLen){ bestLen = len; best = line; }
  }
  return best;
}
function triRange(m, h){
  const I = m.idx, nt = I.length/3;
  const lo = new Float64Array(nt), hi = new Float64Array(nt);
  for(let i=0;i<nt;i++){
    const a = h[I[i*3]], b = h[I[i*3+1]], c = h[I[i*3+2]];
    lo[i] = Math.min(a,b,c); hi[i] = Math.max(a,b,c);
  }
  return { triMin: lo, triMax: hi };
}

/* ── rings as paths ──────────────────────────────────────────────── */
const ringLen3 = r => {
  let s = 0;
  for(let i=0;i<r.length;i++){
    const a = r[i], b = r[(i+1)%r.length];
    s += Math.hypot(b[0]-a[0], b[1]-a[1], b[2]-a[2]);
  }
  return s;
};
/* Always the same way round in plan, so a ring never reverses against
   the one below it and the inward side is always the same side. */
function orientRing(r){
  let a = 0;
  for(let i=0;i<r.length;i++){
    const p = r[i], q = r[(i+1)%r.length];
    a += p[0]*q[1] - q[0]*p[1];
  }
  return a < 0 ? r.slice().reverse() : r;
}
/* N points at even spacing round the ring, starting nearest pt. */
function sampleRing(r, N, pt){
  const n = r.length;
  const cum = new Float64Array(n+1);
  for(let i=0;i<n;i++){
    const a = r[i], b = r[(i+1)%n];
    cum[i+1] = cum[i] + Math.hypot(b[0]-a[0], b[1]-a[1], b[2]-a[2]);
  }
  const total = cum[n];
  if(!(total > 1e-9)) return null;
  let s0 = 0;
  if(pt){
    let bd = Infinity;
    for(let i=0;i<n;i++){
      const a = r[i], b = r[(i+1)%n];
      const vx=b[0]-a[0], vy=b[1]-a[1], vz=b[2]-a[2], L2=vx*vx+vy*vy+vz*vz;
      let u = L2 > 1e-18 ? ((pt[0]-a[0])*vx + (pt[1]-a[1])*vy + (pt[2]-a[2])*vz)/L2 : 0;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const d = Math.hypot(pt[0]-(a[0]+vx*u), pt[1]-(a[1]+vy*u), pt[2]-(a[2]+vz*u));
      if(d < bd){ bd = d; s0 = (cum[i] + u*(cum[i+1]-cum[i]))/total; }
    }
  }
  const out = new Array(N);
  let j = 0;
  for(let k=0;k<N;k++){
    let s = s0 + k/N;
    s -= Math.floor(s);
    const target = s*total;
    if(target < cum[j]) j = 0;
    while(j < n-1 && cum[j+1] < target) j++;
    const seg = cum[j+1]-cum[j];
    const f = seg > 1e-12 ? (target-cum[j])/seg : 0;
    const a = r[j], b = r[(j+1)%n];
    out[k] = [a[0]+(b[0]-a[0])*f, a[1]+(b[1]-a[1])*f, a[2]+(b[2]-a[2])*f];
  }
  return out;
}
/* A curve off a triangle mesh carries the facets as a ripple. Taubin
   takes the ripple out without the shrinking a plain average causes. */
function smoothRing(r, iters){
  if(!iters) return r;
  const n = r.length;
  let a = r.map(p => p.slice());
  const pass = (src, w) => {
    const out = new Array(n);
    for(let i=0;i<n;i++){
      const p = src[i], q = src[(i-1+n)%n], s = src[(i+1)%n];
      out[i] = [p[0] + w*((q[0]+s[0])/2 - p[0]),
                p[1] + w*((q[1]+s[1])/2 - p[1]),
                p[2] + w*((q[2]+s[2])/2 - p[2])];
    }
    return out;
  };
  for(let k=0;k<iters;k++){ a = pass(a, 0.53); a = pass(a, -0.54); }
  return a;
}

/* ── casting through a solid, level ───────────────────────────────
   What the drawing does to the wall is read along a level line out of
   the surface: how far in a debossed object reaches from where the
   skin was, how far out an embossed one stands. Only the triangles at
   that height can be in the way, so they are bucketed by height once
   and the ray only ever sees a slab of them. */
function levelCaster(m){
  const P = m.pos, I = m.idx, nt = I.length/3;
  const z0 = m.min[2], z1 = m.max[2];
  const span = Math.max(z1 - z0, 1e-6);
  const nb = Math.max(1, Math.min(1024, Math.round(span/2)));
  const bh = span/nb;
  const count = new Int32Array(nb+1);
  const lo = new Int32Array(nt), hi = new Int32Array(nt);
  for(let t=0;t<nt;t++){
    const a=I[t*3]*3+2, b=I[t*3+1]*3+2, c=I[t*3+2]*3+2;
    let i0 = Math.floor((Math.min(P[a],P[b],P[c]) - z0)/bh);
    let i1 = Math.floor((Math.max(P[a],P[b],P[c]) - z0)/bh);
    i0 = Math.max(0, Math.min(nb-1, i0)); i1 = Math.max(0, Math.min(nb-1, i1));
    lo[t]=i0; hi[t]=i1;
    for(let i=i0;i<=i1;i++) count[i]++;
  }
  const start = new Int32Array(nb+1);
  for(let i=0;i<nb;i++) start[i+1] = start[i] + count[i];
  const bag = new Int32Array(start[nb]), fill = start.slice();
  for(let t=0;t<nt;t++) for(let i=lo[t];i<=hi[t];i++) bag[fill[i]++] = t;

  /* every crossing along the level ray from (ox,oy,z) in (dx,dy),
     as distances, sorted - negative behind, positive ahead */
  return function hits(ox, oy, z, dx, dy, out){
    out.length = 0;
    let bi = Math.floor((z - z0)/bh);
    if(bi < 0 || bi >= nb) return out;
    for(let k=start[bi]; k<start[bi+1]; k++){
      const t = bag[k];
      const a=I[t*3]*3, b=I[t*3+1]*3, c=I[t*3+2]*3;
      const e1x=P[b]-P[a], e1y=P[b+1]-P[a+1], e1z=P[b+2]-P[a+2];
      const e2x=P[c]-P[a], e2y=P[c+1]-P[a+1], e2z=P[c+2]-P[a+2];
      /* Moller-Trumbore with a direction that has no Z */
      const px = -dy*e2z, py = dx*e2z, pz = dx*e2y - dy*e2x;
      const det = e1x*px + e1y*py + e1z*pz;
      if(det > -1e-12 && det < 1e-12) continue;
      const inv = 1/det;
      const tx = ox-P[a], ty = oy-P[a+1], tz = z-P[a+2];
      const u = (tx*px + ty*py + tz*pz)*inv;
      if(u < 0 || u > 1) continue;
      const qx = ty*e1z - tz*e1y, qy = tz*e1x - tx*e1z, qz = tx*e1y - ty*e1x;
      const v = (dx*qx + dy*qy)*inv;
      if(v < 0 || u + v > 1) continue;
      out.push((e2x*qx + e2y*qy + e2z*qz)*inv);
    }
    out.sort((a,b) => a-b);
    return out;
  };
}

window.Surface = { boundaryLoops, heightField, ringAt, triRange, ringLen3,
                   orientRing, sampleRing, smoothRing, levelCaster };

})();
