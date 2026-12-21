/* ══════════════════════════════════════════════════════════════════
   GEOM  —  meshes, slices, and the boolean
   ------------------------------------------------------------------
   The boolean is not done to the mesh. It is done to the slice.

   A mesh boolean is a fight with coincident faces and slivers, and
   none of its result survives slicing anyway: what reaches the nozzle
   is one closed curve a layer. So the planter and the drawing are
   sliced separately at the same height and joined THERE, where a union
   is a pixel OR and a difference is a pixel AND NOT, and no degenerate
   case exists to get wrong. The joined region is turned back into a
   signed distance, and every curve the machine needs - the bead
   centreline half a bead inside the skin, and each concentric pass of
   the floor - is an isoline of that one field. Which is how the pots
   have always been offset.

   Everything here is in millimetres, Z up, the bed at Z0.
   ══════════════════════════════════════════════════════════════════ */
(() => {
"use strict";

/* ── welding ────────────────────────────────────────────────────────
   Gravity Sketch writes a vertex per corner in places, and a slice
   needs shared indices: the crossing on an edge is named by the edge,
   and two triangles only agree on that name if they agree on the
   vertices. */
function weld(pos, idx){
  const n = pos.length/3;
  let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
  for(let i=0;i<n;i++){
    const x=pos[i*3], y=pos[i*3+1], z=pos[i*3+2];
    if(x<x0)x0=x; if(y<y0)y0=y; if(z<z0)z0=z;
    if(x>x1)x1=x; if(y>y1)y1=y; if(z>z1)z1=z;
  }
  const diag = Math.hypot(x1-x0, y1-y0, z1-z0) || 1;
  const tol = Math.max(diag*1e-6, 1e-4);
  const inv = 1/tol;
  const map = new Map(), remap = new Int32Array(n);
  const px = [], py = [], pz = [];
  for(let i=0;i<n;i++){
    const x=pos[i*3], y=pos[i*3+1], z=pos[i*3+2];
    const k = Math.round(x*inv)+','+Math.round(y*inv)+','+Math.round(z*inv);
    let j = map.get(k);
    if(j === undefined){ j = px.length; map.set(k, j); px.push(x); py.push(y); pz.push(z); }
    remap[i] = j;
  }
  const m = px.length;
  const out = new Float32Array(m*3);
  for(let i=0;i<m;i++){ out[i*3]=px[i]; out[i*3+1]=py[i]; out[i*3+2]=pz[i]; }
  const tri = [];
  for(let i=0;i<idx.length;i+=3){
    const a = remap[idx[i]], b = remap[idx[i+1]], c = remap[idx[i+2]];
    if(a === b || b === c || c === a) continue;         // collapsed by the weld
    tri.push(a,b,c);
  }
  return { pos: out, idx: m > 65535 ? new Uint32Array(tri) : new Uint16Array(tri),
           min:[x0,y0,z0], max:[x1,y1,z1] };
}

/* ── what an object is ──────────────────────────────────────────────
   Volume by the divergence theorem, area by the cross product, and the
   count of edges with only one triangle on them - which is what says
   whether a thing is a solid or a sheet of surface. */
function stats(m){
  const P = m.pos, I = m.idx;
  let vol = 0, area = 0;
  const edges = new Map();
  for(let t=0;t<I.length;t+=3){
    const a=I[t]*3, b=I[t+1]*3, c=I[t+2]*3;
    const ax=P[a],ay=P[a+1],az=P[a+2], bx=P[b],by=P[b+1],bz=P[b+2], cx=P[c],cy=P[c+1],cz=P[c+2];
    vol += (ax*(by*cz - bz*cy) - ay*(bx*cz - bz*cx) + az*(bx*cy - by*cx))/6;
    const ux=bx-ax, uy=by-ay, uz=bz-az, vx=cx-ax, vy=cy-ay, vz=cz-az;
    const nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
    area += Math.hypot(nx,ny,nz)/2;
    for(const [p,q] of [[I[t],I[t+1]],[I[t+1],I[t+2]],[I[t+2],I[t]]]){
      const k = p < q ? p+'_'+q : q+'_'+p;
      edges.set(k, (edges.get(k)||0) + 1);
    }
  }
  let open = 0;
  for(const v of edges.values()) if(v === 1) open++;
  const size = [m.max[0]-m.min[0], m.max[1]-m.min[1], m.max[2]-m.min[2]];
  return { volume: Math.abs(vol), signed: vol, area, open, tris: I.length/3,
           size, bboxVol: size[0]*size[1]*size[2],
           footprint: size[0]*size[1],
           thin: Math.min(...size)/Math.max(Math.max(...size), 1e-9) };
}

/* ══════════════════════════════════════════════════════════════════
   SLICING
   A plane cuts a triangle in a segment between two of its edges. The
   crossing is named by the edge it sits on, not by where it landed, so
   neighbouring triangles hand back the same point by the same name and
   the loop closes exactly.
   ══════════════════════════════════════════════════════════════════ */
function slicer(m){
  const P = m.pos, I = m.idx, nt = I.length/3;
  /* triangles bucketed by height, so a slice only visits the ones it
     can possibly cut */
  const z0 = m.min[2], z1 = m.max[2];
  const span = Math.max(z1 - z0, 1e-6);
  const nb = Math.max(1, Math.min(2048, Math.round(span/2)));
  const bh = span/nb;
  const counts = new Int32Array(nb+1);
  const lo = new Int32Array(nt), hi = new Int32Array(nt);
  for(let t=0;t<nt;t++){
    const a=I[t*3]*3+2, b=I[t*3+1]*3+2, c=I[t*3+2]*3+2;
    const mn = Math.min(P[a],P[b],P[c]), mx = Math.max(P[a],P[b],P[c]);
    let i0 = Math.floor((mn - z0)/bh), i1 = Math.floor((mx - z0)/bh);
    i0 = Math.max(0, Math.min(nb-1, i0)); i1 = Math.max(0, Math.min(nb-1, i1));
    lo[t] = i0; hi[t] = i1;
    for(let i=i0;i<=i1;i++) counts[i]++;
  }
  const start = new Int32Array(nb+1);
  for(let i=0;i<nb;i++) start[i+1] = start[i] + counts[i];
  const bucket = new Int32Array(start[nb]);
  const fill = start.slice();
  for(let t=0;t<nt;t++) for(let i=lo[t];i<=hi[t];i++) bucket[fill[i]++] = t;

  /* The heights the mesh has a vertex at, so a cut can be kept off
     them. A plane THROUGH a vertex is the one case that breaks the
     stitching: the crossing then sits on the vertex and every edge
     running into it names that same point differently, so the chain
     comes apart into scraps. An import is full of flat bands at round
     heights and a layer is a round height, so this is the common case,
     not the rare one. Moving the cut a ten-thousandth of a millimetre
     makes it go away and changes nothing a nozzle could tell. */
  const zv = Float64Array.from(new Set(Array.from({length: m.pos.length/3},
                                                  (_, i) => P[i*3+2]))).sort();
  const eps = Math.max(1e-6, span*1e-6);
  function offPlane(z){
    let lo = 0, hi = zv.length - 1;
    while(lo < hi){ const mid = (lo+hi) >> 1; if(zv[mid] < z) lo = mid+1; else hi = mid; }
    for(const k of [lo-1, lo, lo+1]){
      if(k < 0 || k >= zv.length) continue;
      if(Math.abs(zv[k] - z) < eps) return z + eps;
    }
    return z;
  }

  const big = m.pos.length/3;
  function sliceAt(zAsked){
    const z = offPlane(zAsked);
    let bi = Math.floor((z - z0)/bh);
    if(bi < 0 || bi >= nb) return [];
    const from = start[bi], to = start[bi+1];
    const pts = new Map();                    // edge id -> [x,y]
    const next = new Map();                   // from edge id -> to edge id
    const EID = (p, q) => p < q ? p*big + q : q*big + p;
    const cut = (p, q) => {
      const id = EID(p, q);
      let v = pts.get(id);
      if(v) return id;
      /* interpolate from the lower index to the higher, always, so
         both triangles on this edge compute the identical point */
      const a = Math.min(p,q), b = Math.max(p,q);
      const za = P[a*3+2], zb = P[b*3+2];
      const t = (z - za)/((zb - za) || 1e-12);
      pts.set(id, [P[a*3] + (P[b*3] - P[a*3])*t, P[a*3+1] + (P[b*3+1] - P[a*3+1])*t]);
      return id;
    };
    for(let k=from;k<to;k++){
      const t = bucket[k];
      const ia=I[t*3], ib=I[t*3+1], ic=I[t*3+2];
      const za=P[ia*3+2], zb=P[ib*3+2], zc=P[ic*3+2];
      /* A vertex exactly on the plane is pushed up by a hair's breadth:
         a slice has to be either through a face or past it, and the
         half-open test is what keeps every crossing in pairs. */
      const sa = za < z, sb = zb < z, sc = zc < z;
      if(sa === sb && sb === sc) continue;
      const hits = [];
      if(sa !== sb) hits.push([ia, ib]);
      if(sb !== sc) hits.push([ib, ic]);
      if(sc !== sa) hits.push([ic, ia]);
      if(hits.length !== 2) continue;
      const e0 = cut(hits[0][0], hits[0][1]), e1 = cut(hits[1][0], hits[1][1]);
      if(e0 === e1) continue;
      /* Which way round the segment runs: with the solid on the left
         when looked at from above, so an outer loop comes out
         anticlockwise and a cavity clockwise - the sign the fill reads
         to tell a hole from a shape. */
      const ax=P[ia*3], ay=P[ia*3+1], bx=P[ib*3], by=P[ib*3+1], cx=P[ic*3], cy=P[ic*3+1];
      const nx = (by-ay)*(zc-za) - (zb-za)*(cy-ay);
      const ny = (zb-za)*(cx-ax) - (bx-ax)*(zc-za);
      const dx = -ny, dy = nx;                     // z-hat x n
      const p0 = pts.get(e0), p1 = pts.get(e1);
      if((p1[0]-p0[0])*dx + (p1[1]-p0[1])*dy >= 0) next.set(e0, e1);
      else next.set(e1, e0);
    }
    /* walk the links into closed loops */
    const loops = [], seen = new Set();
    for(const s of next.keys()){
      if(seen.has(s)) continue;
      const line = [];
      let cur = s, guard = 0;
      while(cur !== undefined && !seen.has(cur) && guard++ < next.size + 4){
        seen.add(cur);
        line.push(pts.get(cur));
        cur = next.get(cur);
      }
      if(line.length < 3) continue;
      line.push(line[0].slice());
      loops.push(line);
    }
    return loops;
  }
  return { sliceAt, zMin:z0, zMax:z1 };
}

/* ── loops ──────────────────────────────────────────────────────── */
const signedArea = l => {
  let a = 0;
  for(let i=0;i<l.length-1;i++) a += l[i][0]*l[i+1][1] - l[i+1][0]*l[i][1];
  return a/2;
};
const polyArea = l => Math.abs(signedArea(l));
const loopLen = l => { let t=0; for(let i=1;i<l.length;i++) t += Math.hypot(l[i][0]-l[i-1][0], l[i][1]-l[i-1][1]); return t; };
const orient = l => signedArea(l) < 0 ? l.slice().reverse() : l;

function pointIn(l, x, y){
  let inside = false;
  for(let i=0, j=l.length-2; i<l.length-1; j=i++){
    const xi=l[i][0], yi=l[i][1], xj=l[j][0], yj=l[j][1];
    if((yi > y) !== (yj > y) && x < (xj-xi)*(y-yi)/((yj-yi)||1e-12) + xi) inside = !inside;
  }
  return inside;
}
/* Only the loops nothing else contains. A hollow planter slices as a
   ring, and a single bead follows the skin, not the ring - so above
   the floor the cavity is thrown away and the outline filled solid. */
function outermost(loops){
  const keep = [];
  for(let i=0;i<loops.length;i++){
    const l = loops[i], p = l[0];
    let depth = 0;
    for(let j=0;j<loops.length;j++){
      if(j === i) continue;
      if(polyArea(loops[j]) > polyArea(l) && pointIn(loops[j], p[0], p[1])) depth++;
    }
    if(depth === 0) keep.push(orient(l));
  }
  return keep;
}

/* ── taking the grid back out ────────────────────────────────────
   A contour pulled off a grid carries the grid: on a run that is
   nearly straight the curve cannot bend by less than a cell, so it
   steps across one cell at a time and comes out as a staircase with
   risers a fifth of a millimetre high. That is nothing against an
   8 mm bead, but it is thousands of corners for the machine to slow
   down for, and on the plate it reads as jagged.

   Taubin takes it out: a smoothing pass and a slightly larger
   un-smoothing pass, so the ripple goes and the contour does not
   crawl inwards the way a plain average makes it. An open run - a
   centreline - keeps its ends where they are. */
function smoothLoop(line, iters){
  if(!iters || line.length < 5) return line;
  const open = !!line.open;
  const closed = !open &&
    Math.hypot(line[0][0]-line[line.length-1][0], line[0][1]-line[line.length-1][1]) < 1e-9;
  let a = (closed ? line.slice(0, -1) : line).map(p => [p[0], p[1]]);
  const n = a.length;
  if(n < 5) return line;
  const pass = (src, w) => {
    const out = new Array(n);
    for(let i=0;i<n;i++){
      if(open && (i === 0 || i === n-1)){ out[i] = src[i]; continue; }
      const q = src[i === 0 ? n-1 : i-1], p = src[i], r = src[i === n-1 ? 0 : i+1];
      out[i] = [p[0] + w*((q[0]+r[0])/2 - p[0]), p[1] + w*((q[1]+r[1])/2 - p[1])];
    }
    return out;
  };
  for(let k=0;k<iters;k++){ a = pass(a, 0.52); a = pass(a, -0.53); }
  if(closed) a.push(a[0].slice());
  if(open) a.open = true;
  return a;
}

/* ── a corner the nozzle can turn ────────────────────────────────
   Inset a rounded rectangle far enough and the round corners run out:
   from there on every pass has a point at the end, and a bead this
   fat cannot be laid to a point - it stabs at it, the machine stops
   dead for the corner, and the apex comes out as a chevron of hard
   little Vs. Rounding the contour to a radius the nozzle can walk
   fixes both. Measured in millimetres of travel rather than in
   points, so it means the same thing on any grid: resample evenly,
   then run a box the width of the corner over it twice. */
function smoothArc(line, window){
  if(window <= 0 || line.length < 6 || line.open) return line;
  const closed = Math.hypot(line[0][0]-line[line.length-1][0],
                            line[0][1]-line[line.length-1][1]) < 1e-9;
  const body = closed ? line.slice(0, -1) : line;
  const n0 = body.length;
  let total = 0;
  const cum = new Float64Array(n0 + 1);
  for(let i=0;i<n0;i++){
    const a = body[i], b = body[(i+1)%n0];
    total += Math.hypot(b[0]-a[0], b[1]-a[1]);
    cum[i+1] = total;
  }
  if(!(total > window*2)) return line;
  const ds = Math.min(0.5, window/6);
  const n = Math.max(12, Math.round(total/ds));
  const xs = new Float64Array(n), ys = new Float64Array(n);
  let j = 0;
  for(let k=0;k<n;k++){
    const t = total*k/n;
    while(j < n0-1 && cum[j+1] < t) j++;
    const seg = cum[j+1] - cum[j];
    const f = seg > 1e-12 ? (t - cum[j])/seg : 0;
    const a = body[j], b = body[(j+1)%n0];
    xs[k] = a[0] + (b[0]-a[0])*f;
    ys[k] = a[1] + (b[1]-a[1])*f;
  }
  const hw = Math.max(1, Math.round(window/2/(total/n)));
  const ax = new Float64Array(n), ay = new Float64Array(n);
  const box = (sx, sy, dx, dy) => {
    let accx = 0, accy = 0;
    for(let k=-hw;k<=hw;k++){ const i = ((k%n)+n)%n; accx += sx[i]; accy += sy[i]; }
    const w = 2*hw + 1;
    for(let i=0;i<n;i++){
      dx[i] = accx/w; dy[i] = accy/w;
      const add = (i+hw+1)%n, drop = (i-hw+n)%n;
      accx += sx[add] - sx[drop];
      accy += sy[add] - sy[drop];
    }
  };
  box(xs, ys, ax, ay);
  box(ax, ay, xs, ys);
  const out = [];
  for(let i=0;i<n;i++) out.push([xs[i], ys[i]]);
  out.push(out[0].slice());
  return out;
}

/* Douglas-Peucker. A sliced loop has a point per triangle crossed; the
   machine wants the points that carry the shape. */
function simplify(line, tol){
  if(line.length < 4) return line;
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length-1] = 1;
  const stack = [[0, line.length-1]];
  while(stack.length){
    const [a,b] = stack.pop();
    if(b <= a+1) continue;
    const ax=line[a][0], ay=line[a][1], vx=line[b][0]-ax, vy=line[b][1]-ay;
    const L2 = vx*vx + vy*vy;
    let far = -1, fd = tol;
    for(let i=a+1;i<b;i++){
      const px=line[i][0]-ax, py=line[i][1]-ay;
      const t = L2 > 1e-18 ? Math.max(0, Math.min(1, (px*vx+py*vy)/L2)) : 0;
      const d = Math.hypot(px - vx*t, py - vy*t);
      if(d > fd){ fd = d; far = i; }
    }
    if(far < 0) continue;
    keep[far] = 1; stack.push([a,far], [far,b]);
  }
  const out = [];
  for(let i=0;i<line.length;i++) if(keep[i]) out.push(line[i]);
  return out;
}

/* Restart a closed loop at the point on it nearest pt - the point ON
   it, cut into the edge where it falls, so no chord is left across the
   start of a layer to stack up the wall as a seam. */
function startAt(loop, pt){
  const l = orient(loop);
  if(!pt) return l;
  const closed = Math.hypot(l[0][0]-l[l.length-1][0], l[0][1]-l[l.length-1][1]) < 1e-9;
  const body = closed ? l.slice(0,-1) : l.slice();
  const n = body.length;
  if(n < 3) return l;
  let bi=0, bd=Infinity, bp=null;
  for(let i=0;i<n;i++){
    const a=body[i], b=body[(i+1)%n];
    const vx=b[0]-a[0], vy=b[1]-a[1], L2=vx*vx+vy*vy;
    const t = L2 > 1e-18 ? Math.max(0, Math.min(1, ((pt[0]-a[0])*vx + (pt[1]-a[1])*vy)/L2)) : 0;
    const px=a[0]+vx*t, py=a[1]+vy*t;
    const d = Math.hypot(px-pt[0], py-pt[1]);
    if(d < bd){ bd=d; bi=i; bp=[px,py]; }
  }
  const out = [bp.slice()];
  for(let k=1;k<=n;k++) out.push(body[(bi+k)%n].slice());
  out.push(bp.slice());
  return out;
}
function startAtEnd(line, pt){
  if(!pt) return line;
  const a = Math.hypot(line[0][0]-pt[0], line[0][1]-pt[1]);
  const b = Math.hypot(line[line.length-1][0]-pt[0], line[line.length-1][1]-pt[1]);
  return b < a ? line.slice().reverse() : line;
}
function resampleLoop(loop, n, startPt){
  const l = startAt(loop, startPt);
  const cum = [0];
  for(let i=1;i<l.length;i++) cum.push(cum[i-1] + Math.hypot(l[i][0]-l[i-1][0], l[i][1]-l[i-1][1]));
  const total = cum[cum.length-1];
  if(!(total > 1e-9)) return null;
  const out = [];
  let j = 0;
  for(let k=0;k<n;k++){
    const target = total*k/n;
    while(j < cum.length-2 && cum[j+1] < target) j++;
    const seg = cum[j+1]-cum[j];
    const t = seg > 1e-12 ? (target-cum[j])/seg : 0;
    out.push([l[j][0] + (l[j+1][0]-l[j][0])*t, l[j][1] + (l[j+1][1]-l[j][1])*t]);
  }
  return out;
}
function nearLoops(pt, loops){
  let m = Infinity;
  for(const l of loops) for(let i=1;i<l.length;i++){
    const ax=l[i-1][0], ay=l[i-1][1], ex=l[i][0]-ax, ey=l[i][1]-ay;
    const e2 = ex*ex + ey*ey || 1e-12;
    let u = ((pt[0]-ax)*ex + (pt[1]-ay)*ey)/e2;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const d = Math.hypot(pt[0]-(ax+ex*u), pt[1]-(ay+ey*u));
    if(d < m) m = d;
  }
  return m;
}
/* ── the axis of a long shape, and the pill around it ───────────
   Inset a trough far enough and the true contour stops being a shape
   and becomes a splinter: an almond with a point on each end, which
   is neither nice to look at nor anything a nozzle wants to walk.
   What belongs in the middle of a trough is a pill - two straight
   runs a nozzle apart - but it is not this routine's business to
   invent one. centreline() only finds the axis: the contour
   projected onto its own long direction, binned along it and
   averaged, which is the middle of the shape however the ends
   taper. What gets laid along it, and how wide, is decided where the
   gap is measured. */
function centreline(loop, bin){
  const width = Math.max(0.4, bin || 0.5);
  /* Sample the contour several times finer than the bins. Binned at
     the sampling rate, a bin holds one point from each side of the
     slit and their average is as noisy as they are - which is the
     wobble that ends up on both flanks of the pill. */
  const step = width/5;
  const l = [];
  for(let i=1;i<loop.length;i++){
    const a = loop[i-1], b = loop[i];
    const d = Math.hypot(b[0]-a[0], b[1]-a[1]);
    const n = Math.max(1, Math.ceil(d/step));
    for(let k=0;k<n;k++) l.push([a[0]+(b[0]-a[0])*k/n, a[1]+(b[1]-a[1])*k/n]);
  }
  l.push(loop[loop.length-1].slice());
  if(l.length < 4) return null;
  let cx = 0, cy = 0;
  for(const p of l){ cx += p[0]; cy += p[1]; }
  cx /= l.length; cy /= l.length;
  let sxx = 0, sxy = 0, syy = 0;
  for(const p of l){ const a = p[0]-cx, b = p[1]-cy; sxx += a*a; sxy += a*b; syy += b*b; }
  const th = 0.5*Math.atan2(2*sxy, sxx - syy), ux = Math.cos(th), uy = Math.sin(th);
  let t0 = Infinity, t1 = -Infinity;
  for(const p of l){ const t = (p[0]-cx)*ux + (p[1]-cy)*uy; if(t < t0) t0 = t; if(t > t1) t1 = t; }
  if(!(t1 - t0 > width)) return null;
  const n = Math.max(2, Math.round((t1-t0)/width));
  const sum = new Float64Array(n), cnt = new Float64Array(n), tm = new Float64Array(n);
  for(const p of l){
    const a = p[0]-cx, b = p[1]-cy, t = a*ux + b*uy, sv = -a*uy + b*ux;
    let i = Math.floor((t-t0)/((t1-t0)||1)*(n-1));
    i = i < 0 ? 0 : i > n-1 ? n-1 : i;
    sum[i] += sv; cnt[i]++; tm[i] += t;
  }
  const out = [];
  for(let i=0;i<n;i++){
    if(!cnt[i]) continue;
    const t = tm[i]/cnt[i], sv = sum[i]/cnt[i];
    out.push([cx + ux*t - uy*sv, cy + uy*t + ux*sv]);
  }
  return out.length >= 2 ? out : null;
}
/* An open line smoothed over a set length of travel. The ends are
   carried on by the direction they were already going rather than
   pinned, because pinning keeps whatever noise the last point had
   and bends the line to meet it. */
function smoothOpen(line, window){
  if(window <= 0 || line.length < 4) return line;
  let total = 0;
  const cum = [0];
  for(let i=1;i<line.length;i++){
    total += Math.hypot(line[i][0]-line[i-1][0], line[i][1]-line[i-1][1]);
    cum.push(total);
  }
  if(!(total > window)) return line;
  const ds = Math.min(0.5, window/12);
  const n = Math.max(8, Math.round(total/ds));
  const xs = new Float64Array(n), ys = new Float64Array(n);
  let j = 0;
  for(let k=0;k<n;k++){
    const t = total*k/(n-1);
    while(j < line.length-2 && cum[j+1] < t) j++;
    const seg = cum[j+1]-cum[j];
    const f = seg > 1e-12 ? (t-cum[j])/seg : 0;
    xs[k] = line[j][0] + (line[j+1][0]-line[j][0])*f;
    ys[k] = line[j][1] + (line[j+1][1]-line[j][1])*f;
  }
  const hw = Math.max(1, Math.round(window/2/(total/(n-1))));
  const m = n + 2*hw;
  let px = new Float64Array(m), py = new Float64Array(m);
  const fill = (sx, sy) => {
    for(let k=0;k<n;k++){ px[hw+k] = sx[k]; py[hw+k] = sy[k]; }
    const ax = sx[1]-sx[0], ay = sy[1]-sy[0];
    const bx = sx[n-1]-sx[n-2], by = sy[n-1]-sy[n-2];
    for(let k=1;k<=hw;k++){
      px[hw-k] = sx[0] - ax*k;      py[hw-k] = sy[0] - ay*k;
      px[hw+n-1+k] = sx[n-1] + bx*k; py[hw+n-1+k] = sy[n-1] + by*k;
    }
  };
  const ox = new Float64Array(n), oy = new Float64Array(n);
  for(let pass=0; pass<2; pass++){
    fill(xs, ys);
    let accx = 0, accy = 0;
    for(let k=0;k<=2*hw;k++){ accx += px[k]; accy += py[k]; }
    const w = 2*hw + 1;
    for(let k=0;k<n;k++){
      ox[k] = accx/w; oy[k] = accy/w;
      if(k < n-1){ accx += px[k+2*hw+1] - px[k]; accy += py[k+2*hw+1] - py[k]; }
    }
    xs.set(ox); ys.set(oy);
  }
  const out = [];
  for(let k=0;k<n;k++) out.push([xs[k], ys[k]]);
  out.open = true;
  return out;
}

/* Inset far enough and a region stops being a ring: a trough's last
   pass is a slot one pass wide. Walking round that lays its two sides
   a hair apart where they were meant to be a spacing apart. So where a
   contour is thinner than the spacing, lay its centreline once. */
function spine(raw, gap){
  /* Bin along the long axis - so the contour has to HAVE a point in
     every bin. A simplified contour does not: Douglas-Peucker throws
     away the whole of a straight run, and a 600 mm slot comes back as
     six points, which bins into six and lays a centreline of six huge
     chords. Densify first and the question does not arise. */
  const step = Math.max(0.25, gap/8);
  const l = [];
  for(let i=1;i<raw.length;i++){
    const a = raw[i-1], b = raw[i];
    const d = Math.hypot(b[0]-a[0], b[1]-a[1]);
    const n = Math.max(1, Math.ceil(d/step));
    for(let k=0;k<n;k++) l.push([a[0] + (b[0]-a[0])*k/n, a[1] + (b[1]-a[1])*k/n]);
  }
  l.push(raw[raw.length-1].slice());
  if(l.length < 3) return raw;
  let cx=0, cy=0;
  for(const p of l){ cx += p[0]; cy += p[1]; }
  cx /= l.length; cy /= l.length;
  let sxx=0, sxy=0, syy=0;
  for(const p of l){ const a=p[0]-cx, b=p[1]-cy; sxx += a*a; sxy += a*b; syy += b*b; }
  const th = 0.5*Math.atan2(2*sxy, sxx - syy), ux = Math.cos(th), uy = Math.sin(th);
  let t0=Infinity, t1=-Infinity, s0=Infinity, s1=-Infinity;
  for(const p of l){
    const a=p[0]-cx, b=p[1]-cy, t=a*ux+b*uy, sv=-a*uy+b*ux;
    if(t<t0)t0=t; if(t>t1)t1=t; if(sv<s0)s0=sv; if(sv>s1)s1=sv;
  }
  if(s1 - s0 >= gap*0.85) return raw;       // wide enough to walk round
  if(t1 - t0 < gap*0.85) return null;       // a dot: the pass outside it reaches the middle
  const n = Math.max(2, Math.round((t1-t0)/0.5));
  const sum = new Float64Array(n), cnt = new Float64Array(n), tm = new Float64Array(n);
  for(const p of l){
    const a=p[0]-cx, b=p[1]-cy, t=a*ux+b*uy, sv=-a*uy+b*ux;
    let i = Math.floor((t-t0)/((t1-t0)||1)*(n-1));
    i = Math.max(0, Math.min(n-1, i));
    sum[i] += sv; cnt[i]++; tm[i] += t;
  }
  const line = [];
  for(let i=0;i<n;i++){
    if(!cnt[i]) continue;
    const t = tm[i]/cnt[i], sv = sum[i]/cnt[i];
    line.push([cx + ux*t - uy*sv, cy + uy*t + ux*sv]);
  }
  if(line.length < 2) return null;
  line.open = true;
  return line;
}

/* ══════════════════════════════════════════════════════════════════
   THE FIELD
   One grid over the footprint, built once and reused layer after
   layer. Two coverage buffers: what the shape is, and what is taken
   out of it. Everything added - the planter's own outline and every
   embossed object - goes into the first by non-zero winding, so
   nesting and overlap come out right with no pairwise work; every
   debossed object goes into the second; and the shape is the first
   less the second. That subtraction IS the boolean, and there is no
   coincident face or sliver anywhere in it to get wrong.

   Coverage is exact along a scanline and sampled twice down each cell,
   so the skin is known to a fraction of a cell rather than to the
   nearest one. A lower-envelope distance transform then turns coverage
   into a signed distance in millimetres, positive outside - and every
   curve the machine needs, the bead centreline half a bead in and each
   concentric pass of the floor, is one isoline of it.
   ══════════════════════════════════════════════════════════════════ */
const SUB = 2;                                   // scanlines per cell row

function makeField(x0, y0, x1, y1, cell){
  const pad = cell*4;
  x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  const nx = Math.max(8, Math.ceil((x1-x0)/cell)) + 1;
  const ny = Math.max(8, Math.ceil((y1-y0)/cell)) + 1;
  const N = nx*ny;
  const addBuf = new Float32Array(N);   // the shape
  const cutBuf = new Float32Array(N);   // and what comes out of it
  const cov = new Float32Array(N);
  const f   = new Float32Array(N);
  const d   = new Float32Array(N);
  const alt = new Float32Array(N);
  const span = Math.max(nx, ny);
  const tf = new Float64Array(span), td = new Float64Array(span);
  const dBuf = new Float64Array(span + 1), vBuf = new Int32Array(span);
  const nSub = ny*SUB;
  const yOf = k => y0 - cell/2 + (k + 0.5)*cell/SUB;
  const rowOf = k => (k/SUB) | 0;

  /* ── the rasteriser ──────────────────────────────────────────────
     The edges are bucketed by scanline before anything is filled.
     Without that every row walks every edge, and a 700 mm planter at a
     third of a millimetre is two thousand rows against a few thousand
     edges, sixty layers deep. */
  function raster(loops, buf){
    let cap = 0;
    for(const l of loops) cap += Math.max(0, l.length - 1);
    if(!cap) return;
    const sx = new Float64Array(cap), sy = new Float64Array(cap);
    const ex = new Float64Array(cap), ey = new Float64Array(cap);
    const k0a = new Int32Array(cap), k1a = new Int32Array(cap);
    const count = new Int32Array(nSub + 1);
    let n = 0;
    for(const l of loops) for(let i=1;i<l.length;i++){
      const p = l[i-1], q = l[i];
      if(p[1] === q[1]) continue;                   // horizontal: crosses nothing
      const lo = Math.min(p[1], q[1]), hi = Math.max(p[1], q[1]);
      let k0 = Math.ceil((lo - y0 + cell/2)*SUB/cell - 0.5);
      let k1 = Math.floor((hi - y0 + cell/2)*SUB/cell - 0.5);
      if(k1 < 0 || k0 > nSub-1) continue;
      if(k0 < 0) k0 = 0;
      if(k1 > nSub-1) k1 = nSub-1;
      if(k0 > k1) continue;
      sx[n]=p[0]; sy[n]=p[1]; ex[n]=q[0]; ey[n]=q[1]; k0a[n]=k0; k1a[n]=k1;
      for(let k=k0;k<=k1;k++) count[k]++;
      n++;
    }
    if(!n) return;
    const start = new Int32Array(nSub + 1);
    for(let k=0;k<nSub;k++) start[k+1] = start[k] + count[k];
    const bag = new Int32Array(start[nSub]);
    const put = start.slice();
    for(let i=0;i<n;i++) for(let k=k0a[i];k<=k1a[i];k++) bag[put[k]++] = i;

    const xsArr = new Float64Array(64 > n ? 64 : n);
    const dirArr = new Int8Array(xsArr.length);
    const inv = 1/cell, qv = 1/SUB;
    for(let k=0;k<nSub;k++){
      const a0 = start[k], a1 = start[k+1];
      if(a1 - a0 < 2) continue;
      const yy = yOf(k);
      let m = 0;
      for(let a=a0;a<a1;a++){
        const i = bag[a];
        const y1e = sy[i], y2e = ey[i];
        if((y1e > yy) === (y2e > yy)) continue;
        xsArr[m] = sx[i] + (ex[i]-sx[i])*(yy-y1e)/(y2e-y1e);
        dirArr[m] = y2e > y1e ? 1 : -1;
        m++;
      }
      if(m < 2) continue;
      /* a handful of crossings a row, already nearly in order from one
         row to the next - insertion beats allocating a list to sort */
      for(let a=1;a<m;a++){
        const xv = xsArr[a], dv = dirArr[a];
        let b = a-1;
        while(b >= 0 && xsArr[b] > xv){ xsArr[b+1] = xsArr[b]; dirArr[b+1] = dirArr[b]; b--; }
        xsArr[b+1] = xv; dirArr[b+1] = dv;
      }
      const j = rowOf(k);
      if(j < 0 || j > ny-1) continue;
      const base = j*nx;
      let w = 0;
      for(let a=0;a<m-1;a++){
        w += dirArr[a];
        if(w === 0) continue;
        let A = xsArr[a], B = xsArr[a+1];
        if(B <= A) continue;
        let ia = (A - x0)*inv + 0.5, ib = (B - x0)*inv + 0.5;
        if(ib <= 0 || ia >= nx) continue;
        if(ia < 0) ia = 0;
        if(ib > nx) ib = nx;
        const i0 = Math.floor(ia), i1 = Math.min(nx-1, Math.floor(ib));
        if(i0 === i1){ buf[base+i0] += qv*(ib-ia); continue; }
        buf[base+i0] += qv*(i0+1-ia);
        for(let i=i0+1;i<i1;i++) buf[base+i] += qv;
        buf[base+i1] += qv*(ib-i1);
      }
    }
  }

  function solve(){
    for(let i=0;i<N;i++){
      let a = addBuf[i]; a = a < 0 ? 0 : a > 1 ? 1 : a;
      let b = cutBuf[i]; b = b < 0 ? 0 : b > 1 ? 1 : b;
      const c = a - b;
      cov[i] = c < 0 ? 0 : c > 1 ? 1 : c;
    }
    solveCov();
  }
  function solveCov(){
    const INF = 1e20;
    /* The seeds are the cells the skin actually passes through, and
       nowhere else: a cell the skin crosses knows how far off its
       centre the skin must be to have filled it as much as it did.
       Everything else is left open for the transform to reach, which
       is the whole point of running one - seeding the interior as well
       would pin every cell to half a cell from the edge and the field
       would never get deeper than that. */
    for(let i=0;i<N;i++){
      const c = cov[i];
      if(c > 0 && c < 1){ const s = (0.5-c)*cell; f[i] = s*s; }
      else f[i] = INF;
    }
    /* A skin lying exactly between two cells fills neither of them
       part way, so it would leave no seed at all. Where inside meets
       outside with nothing seeded between, put the skin on the line. */
    const q = 0.25*cell*cell;
    for(let j=0;j<ny;j++) for(let i=0;i<nx;i++){
      const o = j*nx+i;
      if(f[o] < INF) continue;
      const ins = cov[o] >= 0.5;
      if((i > 0      && (cov[o-1]  >= 0.5) !== ins) ||
         (i < nx-1   && (cov[o+1]  >= 0.5) !== ins) ||
         (j > 0      && (cov[o-nx] >= 0.5) !== ins) ||
         (j < ny-1   && (cov[o+nx] >= 0.5) !== ins)) f[o] = q;
    }
    edt2(f, alt, nx, ny, cell, tf, td, dBuf, vBuf);
    for(let i=0;i<N;i++) d[i] = cov[i] >= 0.5 ? -alt[i] : alt[i];
  }

  return {
    x0, y0, cell, nx, ny, cov, d,
    xAt: i => x0 + i*cell,
    yAt: j => y0 + j*cell,
    begin(){ addBuf.fill(0); cutBuf.fill(0); },
    add(loops){ raster(loops, addBuf); },
    sub(loops){ raster(loops, cutBuf); },
    solve,
    /* the field read anywhere between the cells */
    at(x, y){
      const u = (x - x0)/cell, v = (y - y0)/cell;
      let i = Math.floor(u), j = Math.floor(v);
      if(i < 0) i = 0; if(j < 0) j = 0;
      if(i > nx-2) i = nx-2; if(j > ny-2) j = ny-2;
      const fu = Math.min(1, Math.max(0, u-i)), fv = Math.min(1, Math.max(0, v-j));
      const a = d[j*nx+i], b = d[j*nx+i+1], c = d[(j+1)*nx+i], g = d[(j+1)*nx+i+1];
      return (a*(1-fu)+b*fu)*(1-fv) + (c*(1-fu)+g*fu)*fv;
    },
    /* every closed curve at one distance inside the skin */
    iso(level){ return marching(d, nx, ny, x0, y0, cell, level); },
    /* how much of the footprint the shape covers, in square mm */
    area(){ let s = 0; for(let i=0;i<N;i++) s += cov[i]; return s*cell*cell; },
    /* the furthest any point inside gets from the skin - the depth
       the concentric passes have to divide between them */
    deepest(){ let m = 0; for(let i=0;i<N;i++) if(d[i] < m) m = d[i]; return -m; },
    /* ── what the beads missed ──────────────────────────────────
       Mark everything a bead of this radius reached, make what is
       left of the shape the new shape, and solve again: the isolines
       are then the gaps, and reading the field inside one gives how
       wide that gap is at any point of it. This is how a slicer
       finds the strips a set of concentric loops cannot cover - and
       then lays one bead down the middle of each, swelling it to
       whatever the strip needs. */
    gapsAfter(polys, radius){
      const INF = 1e20;
      f.fill(INF);
      const sub = cell*0.5;
      for(const poly of polys){
        for(let i=1;i<poly.length;i++){
          const a = poly[i-1], b = poly[i];
          const len = Math.hypot(b[0]-a[0], b[1]-a[1]);
          const n = Math.max(1, Math.ceil(len/sub));
          for(let k=0;k<=n;k++){
            const ii = Math.round((a[0] + (b[0]-a[0])*k/n - x0)/cell);
            const jj = Math.round((a[1] + (b[1]-a[1])*k/n - y0)/cell);
            if(ii >= 0 && ii < nx && jj >= 0 && jj < ny) f[jj*nx+ii] = 0;
          }
        }
      }
      edt2(f, alt, nx, ny, cell, tf, td, dBuf, vBuf);
      for(let i=0;i<N;i++) cov[i] = (cov[i] >= 0.5 && alt[i] > radius) ? 1 : 0;
      solveCov();
    }
  };
}
/* Felzenszwalb & Huttenlocher, the lower envelope of parabolas, run
   down the columns and then along the rows. Exact for a squared
   distance to a set of seed cells, which is what the coverage gives. */
function edt1(f, dOut, n, step, dBuf, vBuf) {
  let k = 0;
  vBuf[0] = 0; dBuf[0] = -1e20; dBuf[1] = 1e20;
  for(let q=1;q<n;q++){
    let s;
    while(true){
      const vk = vBuf[k];
      s = ((f[q] + q*q*step*step) - (f[vk] + vk*vk*step*step)) / (2*step*step*(q - vk) || 1e-12);
      if(s <= dBuf[k]) k--; else break;
    }
    k++; vBuf[k] = q; dBuf[k] = s; dBuf[k+1] = 1e20;
  }
  k = 0;
  for(let q=0;q<n;q++){
    while(dBuf[k+1] < q) k++;
    const vk = vBuf[k], dq = (q - vk)*step;
    dOut[q] = dq*dq + f[vk];
  }
}
function edt2(f, out, nx, ny, step, tf, td, dBuf, vBuf){
  for(let i=0;i<nx;i++){
    for(let j=0;j<ny;j++) tf[j] = f[j*nx+i];
    edt1(tf, td, ny, step, dBuf, vBuf);
    for(let j=0;j<ny;j++) out[j*nx+i] = td[j];
  }
  for(let j=0;j<ny;j++){
    const row = j*nx;
    for(let i=0;i<nx;i++) tf[i] = out[row+i];
    edt1(tf, td, nx, step, dBuf, vBuf);
    for(let i=0;i<nx;i++) out[row+i] = Math.sqrt(td[i] > 0 ? td[i] : 0);
  }
}

/* ── marching squares ───────────────────────────────────────────────
   The crossing is named by the grid edge it lies on, so the cells on
   either side hand back one point and the contour closes instead of
   coming apart into scraps. */
function marching(g, nx, ny, x0, y0, cell, level){
  const pos = new Map();
  const segs = [];
  const HID = (i,j) => 2*(j*nx+i), VID = (i,j) => 2*(j*nx+i)+1;
  const ip = (a,b) => a/(a-b);
  for(let j=0;j<ny-1;j++) for(let i=0;i<nx-1;i++){
    const o = j*nx+i;
    const v0 = g[o]-level, v1 = g[o+1]-level, v2 = g[o+nx+1]-level, v3 = g[o+nx]-level;
    let c = 0;
    if(v0<0) c|=8; if(v1<0) c|=4; if(v2<0) c|=2; if(v3<0) c|=1;
    if(c === 0 || c === 15) continue;
    const E0 = () => { const id = HID(i,j);
      if(!pos.has(id)) pos.set(id, [x0+(i+ip(v0,v1))*cell, y0+j*cell]); return id; };
    const E1 = () => { const id = VID(i+1,j);
      if(!pos.has(id)) pos.set(id, [x0+(i+1)*cell, y0+(j+ip(v1,v2))*cell]); return id; };
    const E2 = () => { const id = HID(i,j+1);
      if(!pos.has(id)) pos.set(id, [x0+(i+ip(v3,v2))*cell, y0+(j+1)*cell]); return id; };
    const E3 = () => { const id = VID(i,j);
      if(!pos.has(id)) pos.set(id, [x0+i*cell, y0+(j+ip(v0,v3))*cell]); return id; };
    const push = (a,b) => segs.push([a,b]);
    switch(c){
      case 1: push(E3(),E2()); break;   case 2: push(E2(),E1()); break;
      case 3: push(E3(),E1()); break;   case 4: push(E0(),E1()); break;
      case 6: push(E0(),E2()); break;   case 7: push(E3(),E0()); break;
      case 8: push(E0(),E3()); break;   case 9: push(E0(),E2()); break;
      case 11: push(E0(),E1()); break;  case 12: push(E3(),E1()); break;
      case 13: push(E1(),E2()); break;  case 14: push(E3(),E2()); break;
      case 5: { const m = (v0+v1+v2+v3)/4;
        if(m<0){ push(E0(),E3()); push(E2(),E1()); } else { push(E0(),E1()); push(E3(),E2()); } break; }
      case 10: { const m = (v0+v1+v2+v3)/4;
        if(m<0){ push(E0(),E1()); push(E3(),E2()); } else { push(E0(),E3()); push(E2(),E1()); } break; }
    }
  }
  const map = new Map();
  segs.forEach((sg, i) => { for(const e of [0,1]){
    const k = sg[e]; if(!map.has(k)) map.set(k, []); map.get(k).push({i, e}); }});
  const used = new Uint8Array(segs.length), loops = [];
  for(let i=0;i<segs.length;i++){
    if(used[i]) continue;
    used[i] = 1;
    const ids = [segs[i][0], segs[i][1]];
    for(const grow of [1,0]){
      for(;;){
        const tip = grow ? ids[ids.length-1] : ids[0];
        const cands = map.get(tip) || [];
        let nxt = null;
        for(const c of cands) if(!used[c.i]){ nxt = c; break; }
        if(!nxt) break;
        used[nxt.i] = 1;
        const other = segs[nxt.i][1-nxt.e];
        if(grow) ids.push(other); else ids.unshift(other);
      }
    }
    if(ids.length < 4) continue;
    const line = ids.map(id => pos.get(id));
    if(ids[0] !== ids[ids.length-1]) line.push(line[0].slice());
    loops.push(line);
  }
  return loops;
}

/* ── the idealised middle of a shape ─────────────────────────────
   The last inset of a trough is a splinter: an almond with a point on
   each end, and usually a second almond beside it where the floor
   happened to be a hair deeper. Neither is a pass, and neither is
   what belongs down the middle.

   What belongs down the middle is the shape's ridge - the deepest
   point of every slice taken across it. Read that way it is an
   IDEALISED line: it is sampled across the shape on a regular
   station, not walked round a contour, so it carries none of the
   contour's staircase, it does not break into islands where the
   depth wobbles, and it does not tilt with a contour's moments the
   way an averaged centreline does. For a pill it is the pill's axis
   exactly; for anything else it is the honest middle of it.

   `keep` drops the stations near the ends where the shape has
   narrowed - the tips of a pill, where the ridge is running out -
   so the line stops where the end cap should start rather than
   trailing off to a point. */
function ridge(f, loop, station, keep, reach){
  const sp = Math.max(0.5, station);
  const l = [];
  for(let i=1;i<loop.length;i++){
    const a = loop[i-1], b = loop[i];
    const d = Math.hypot(b[0]-a[0], b[1]-a[1]);
    const n = Math.max(1, Math.ceil(d/sp));
    for(let k=0;k<n;k++) l.push([a[0]+(b[0]-a[0])*k/n, a[1]+(b[1]-a[1])*k/n]);
  }
  if(l.length < 8) return null;
  /* the long direction, used only to decide which way to slice - the
     line itself is read off the field, so a tilt here costs nothing */
  let cx=0, cy=0;
  for(const p of l){ cx += p[0]; cy += p[1]; }
  cx /= l.length; cy /= l.length;
  let sxx=0, sxy=0, syy=0;
  for(const p of l){ const a=p[0]-cx, b=p[1]-cy; sxx+=a*a; sxy+=a*b; syy+=b*b; }
  const th = 0.5*Math.atan2(2*sxy, sxx - syy);
  const ux = Math.cos(th), uy = Math.sin(th), vx = -uy, vy = ux;
  let t0=Infinity, t1=-Infinity, s0=Infinity, s1=-Infinity;
  for(const p of l){
    const a=p[0]-cx, b=p[1]-cy, t=a*ux+b*uy, s=a*vx+b*vy;
    if(t<t0)t0=t; if(t>t1)t1=t; if(s<s0)s0=s; if(s>s1)s1=s;
  }
  if(!(t1 - t0 > sp*2)) return null;
  const nT = Math.max(4, Math.round((t1-t0)/sp));
  const ds = Math.max(f.cell*0.5, 0.15);
  const at = (t, s) => -f.at(cx + ux*t + vx*s, cy + uy*t + vy*s);
  const row = [];
  for(let k=0;k<=nT;k++){
    const t = t0 + (t1-t0)*k/nT;
    let best = -Infinity, bs = s0;
    for(let s=s0; s<=s1; s+=ds){ const v = at(t, s); if(v > best){ best = v; bs = s; } }
    /* a parabola through the three samples round the best one, so the
       ridge is not quantised to the scan */
    const fm = at(t, bs-ds), fp = at(t, bs+ds), den = fm - 2*best + fp;
    if(den < -1e-9){
      const adj = 0.5*ds*(fm-fp)/den;
      if(Math.abs(adj) <= ds) bs += adj;
    }
    row.push([cx + ux*t + vx*bs, cy + uy*t + vy*bs, at(t, bs), t]);
  }
  /* ── where the line should stop ──────────────────────────────
     Not where the shape stops being deep - that trims a pill with
     any taper in it to a stub, and then the end caps are tied to a
     tip half the pot away from them. It stops where the end cap
     starts, which is one inscribed circle in from the end: at a
     station that is closer to the end of the shape than the shape
     is deep there, the circle has already run off the end, and the
     ridge from there on is cap, not axis. For a true pill that puts
     the tips exactly at the centres of its two end radii, which is
     the construction by hand.

     `reach` runs the tips out past that. A planter's ends are not
     true half-circles, so the ties from a tip placed strictly at
     the cap centre come out longer than the ties along the sides,
     and the passes crowd at the ends to compensate. Pushing the
     tips out shortens those ties and evens the whole thing up -
     and makes the slot down the middle longer, which is what it
     should look like. */
  let bi=-1, bn=0, i=0;
  const rr = reach > 0 ? reach : 1;
  /* measured against the deepest the shape ever gets, NOT against
     the depth at the station being tested. Against the local depth
     the test gets easier the further out it goes - the shape is
     shallower there, so the bar drops with it - and the line runs
     away into the end caps. */
  let dMax = 0;
  for(const r of row) if(r[2] > dMax) dMax = r[2];
  const ok = r => r[2] >= keep && Math.min(r[3]-t0, t1-r[3]) >= dMax*rr;
  while(i < row.length){
    if(!ok(row[i])){ i++; continue; }
    let j = i; while(j < row.length && ok(row[j])) j++;
    if(j - i > bn){ bn = j - i; bi = i; }
    i = j;
  }
  if(bn < 2) return null;
  let line = row.slice(bi, bi+bn).map(p => [p[0], p[1]]);
  line.open = true;
  line = smoothOpen(line, sp*2);
  line.open = true;
  return line;
}

window.Geom = { weld, stats, slicer, makeField, marching,
                simplify, smoothLoop, smoothArc, smoothOpen, centreline, orient, startAt, startAtEnd, resampleLoop, spine, ridge,
                polyArea, signedArea, loopLen, outermost, pointIn, nearLoops };

})();
