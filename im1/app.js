"use strict";
(() => {
/* ══════════════════════════════════════════════════════════════════
   MALLEABLE IM1 — import
   ------------------------------------------------------------------
   A planter drawn in Gravity Sketch, sliced for the Ginger.

   The file holds two kinds of thing. The big one is the planter - the
   wall a nozzle has to climb. Everything else is the drawing: small
   solids already sitting on the surface where the engraving goes,
   because placing them is what Gravity Sketch is good at. What it
   cannot do is take one away from the other, and that is all this
   plate adds - the boolean, and then the path.

   The boolean is taken in the slice, not in the mesh (geom.js says
   why). The floor is one concentric spiral worked out from the middle
   so the bottom closes watertight, and the wall is one unbroken
   contour a layer with Z ramped across it, so there is never a travel
   or a seam from the floor to the rim.

   One scene unit is one millimetre. Z is up. The bed is Z0.
   ══════════════════════════════════════════════════════════════════ */

const G = window.Geom, FBXR = window.FBX;

/* ── the Ginger G1 ──────────────────────────────────────────────────
   A Klipper machine with a pellet extruder: three heated barrel zones
   and a 190C nozzle onto a 75C bed, which is what the start block
   below sets. Every number here is the one the other plates write, so
   a file off this one prints beside a file off CL1 with nothing to
   reconcile: E is a volume in cubic millimetres rather than a length
   of filament, which is what the two rotation distances below make
   true. */
const GC = {
  bedTemp:75, zoneTemp:190,
  speed:11.0, travelSpeed:11.0, zSpeed:33.3,
  accelPrint:500, accelTravel:1000, scv:3,
  pa:0.30, paSmooth:0.50,
  rotExtruder:456, rotMixer:8000,
  /* A CEILING, not a target: the feed is whichever of this and
     `speed` binds first, and at the beads we lay it is `speed` that
     binds. 200 is what the files that printed were written against.

     It was briefly set to 60 on my reading of "the operator runs 60"
     - which turned out to be 60 PERCENT on the machine's flow knob,
     not 60mm^3/s. The printer's own screen reads "60%  42.5mm^3/s",
     and 42.5 is what this plate's floor lane comes to at 11mm/s with
     that 60% applied. A percentage is not a rate; the ceiling never
     had anything to do with it.

     Beware the same confusion in a slicer field: the shelf file
     carries "maxvol 200.0mm^3/s" beside "FLOW TARGET 270.0mm^3/s
     (width/mult ignored)", and the flow target is what came out. */
  maxVol:200,
  /* ── the flow target ─────────────────────────────────────────
     mm^3/s at the print speed, and it is what the machine is
     actually asked for: the bead's width and layer set where the
     passes GO, this sets how much goes down them. That is the same
     split the Rhino exporter writes as "FLOW TARGET 270.0mm^3/s
     (width/mult ignored)", and it is why these two numbers are
     allowed to disagree with each other.

     60 is the operator's own figure: what he feeds a 5mm nozzle to
     get a 7mm bead at a 2.5mm layer, moving at 11mm/s. Taken as
     geometry those numbers do not agree - 7 x 2.5 of section at
     11mm/s is 177.7mm^3/s, three times this - so one of the two is
     not what this plate's bead model thinks it is. The bead that
     comes out is his; the model is mine. Where they disagree, his
     wins, and this is where that is written down rather than hidden
     in a fudged width.

     0 turns it off and the bead's own geometry sets the flow. */
  flowTarget:60,
  fan:0,
  zhop:1.50, retractF:9000,
  retract:30, unretract:40,
  purgeLayer:2, purgePark:10000, purgeLength:500, purgeSpeed:400, purgeQty:5000,
  parkRaise:100, parkStep:1.0, parkRetract:100,
  originX:500, originY:500,            // the middle of the Ginger's bed
  bed:1000                             // and how much of it there is
};
const BUILD = 914.4;                   // 36 inches, the design envelope

const S = {
  name:'', objects:[], warn:[],
  tool:'orbit', show:'both', sel:null,
  sect:0.5, sectOn:false,
  /* the nozzle and what it lays */
  /* the operator's setup: a 5mm nozzle laying a 7mm bead at a 2.5mm
     layer, passes 7mm apart, 11mm/s, 42.5mm^3/s */
  bead:5, spread:7, layer:2.5, baseLayers:1, baseGap:0,  // 0 = a bead apart
  /* How much plastic a second the extruder is asked for. Not a
     machine limit - GC.maxVol is that - but the figure the operator
     dialled in to get the bead he wanted, and the one every feedrate
     in the file is worked back from. Set it to 0 and the file goes
     back to being driven at a speed, the bead whatever the geometry
     asks for. */
  flow:GC.flowTarget,
  /* Where the nozzle sits for the very first layer, measured off the
     plate. 0 means "follow the nozzle": half the nozzle's opening,
     which is as low as this machine is ever told to go. Set it higher
     and the whole print moves with it, since every layer above keeps
     its spacing. It cannot be set lower - the tip is a 5mm bore, not
     a 0.4mm one, and a figure near zero does not squash the first
     bead, it drives the nozzle into the plate. */
  baseZ:0,
  wobble:true,                   // the drainage weave, on or off
  holeGap:3,                     // mm of CLEAR floor through every hole - the pockets
                                 // round the edge and the two ends of the centre slot.
                                 // What the weave and the slot have to do to open that
                                 // much is worked out from the bead and the lane.
  drainWiden:3,                  // mm the weave opens out by as it goes inward
  minGap:1,                      // mm - the closest any two passes may come
  baseCorner:2,                  // mm - how tight a corner the floor may turn
  minPitch:2,                    // mm - the closest two rings may get (0 = half a layer)
  relief:12, reliefStep:0,       // mm - how far a solid may move the wall, and how fast (0 = a layer)
  strokeW:4, strokeD:4,          // mm - a drawn stroke's width and how far it stands off
  soften:0,                      // mm of travel a relief step is carried over; 0 = half a bead
  axisReach:1,                   // 1 = the middle line stops at the cap centres, which is
                                 // where it looks right; lower runs it out into the caps
  cell:0.40,                           // mm a slice cell
  path:null, slicing:false,
  view:'sw', az:-0.62, el:0.52, scale:900, tx:0, ty:0, tz:0,
  col:null
};
const BW = () => Math.max(S.bead, S.spread);
const baseH = () => Math.max(1, Math.round(S.baseLayers))*S.layer;
/* How far apart the floor's passes run. This used to be held to half
   a bead and anything wider was refused rather than obeyed, which
   was right when the floor was built by insetting a contour over and
   over: the last sliver left in the middle came out twice the
   spacing across, so only a spacing of half a bead let the two sides
   of it meet. The tween has no such sliver - the middle is a slot
   exactly one bead wide by construction - so the old limit was
   holding the number down for a reason that no longer applies, and
   typing 8 into a box that quietly gave you 3 is worse than refusing
   it. What you ask for is what is laid.

   Two things still change as it opens up, and both are said in the
   panel rather than enforced:

   - at a bead apart the passes just touch. Wider than that and the
     floor has gaps down it: fine for a planter bottom that wants to
     drain or a piece that wants the look, not fine for watertight.
   - a pass carries the lane it covers, so a wider spacing means more
     material through the same nozzle. Past the point where a bead of
     its own width can hold that lane, the melt is held back to what the
     bead can take rather than piled into a ridge, and the floor
     comes out open instead of over-extruded. */
const gapCap = () => BW();              // where two passes stop touching
const laneCap = () => lineArea(BW());   // the most one pass can carry
/* 0 means "follow the bead": the passes are laid a bead apart, so
   they just touch and the floor closes with nothing doubled. Set a
   number and that number is what is laid, tighter or wider. */
const baseGap = () => S.baseGap > 0 ? S.baseGap : BW();
/* A laid bead is a rectangle with half-round ends; a base pass is
   pressed between its neighbours, so it is a plain rectangle of
   exactly the floor its spacing has to fill. */
const lineArea = (w, h) => { const t = h || S.layer; return w*t - t*t*(1 - Math.PI/4); };
const beadArea = () => lineArea(BW());
const baseArea = () => Math.min(baseGap()*S.layer, laneCap());
/* The floor under the first layer: half the nozzle's opening. Nothing
   in the panel or in the file may put the tip lower. At half a 5mm
   bore there is still a nozzle's worth of melt under the tip to be
   pressed into the plate; under that it is the tip itself going down
   onto the plate, which is a bent nozzle and a scarred bed, not a
   squashed bead. */
const minBaseZ = () => S.bead/2;
/* Where the first layer actually goes. 0 in the box means "follow the
   nozzle"; a typed figure is obeyed, both held to the floor above. A
   layer thicker than half the nozzle still lands where the geometry
   puts it - the floor only ever lifts the first layer, never drops
   it. */
const firstZ = () => Math.max(minBaseZ(), S.baseZ > 0 ? S.baseZ : S.layer);
/* The plate is at Z0 and a layer's nozzle sits at the top of its own
   band, so the geometry puts the first bead a layer up. firstZ moves
   it, and everything above it comes along - the layers keep their
   spacing, the whole stack just sits at a different height. */
const zLift = () => firstZ() - S.layer;
/* What every extrusion is multiplied by to land on the flow target.
   1 when no target is set. */
const flowScale = () => {
  if(!(S.flow > 0)) return 1;
  const want = beadArea()*GC.speed;
  return want > 1e-9 ? S.flow/want : 1;
};
const printFeed = () => {
  const a = Math.max(beadArea(), baseArea(), 1e-6)*flowScale();
  /* floor, not round: F is whole units, and rounding up puts the
     rate a hair over a ceiling that exists to not be gone over */
  return Math.max(30, Math.floor(60*Math.min(GC.speed, GC.maxVol/a)));
};
const volRate = f => Math.max(beadArea(), baseArea())*flowScale()*f/60;

const A = { az:S.az, el:S.el, scale:S.scale, tx:0, ty:0, tz:0 };
const RAD = Math.PI/180;
const inch = mm => (mm/25.4).toFixed(mm/25.4 < 10 ? 2 : 1);

const FIN = (window.Finish && window.Finish.list) || [{ name:'Raw', hex:null }];
const finName = h => (FIN.find(c => c.hex === h) || FIN[0]).name;
const finMat = h => h ? [parseInt(h.slice(1,3),16)/255, parseInt(h.slice(3,5),16)/255,
                         parseInt(h.slice(5,7),16)/255, 1] : [0,0,0,0];
S.col = window.Finish ? window.Finish.get() : null;
function setFinish(hex){
  S.col = hex;
  if(window.Finish) window.Finish.set(hex);
  sync(); say('Finish · ' + finName(hex));
}
window.addEventListener('finishchange', e => {
  const c = (e.detail && e.detail.color) || null;
  if(c === S.col) return;
  S.col = c; sync();
});

let msgTimer = 0;
function say(t, hold){
  const e = document.getElementById('st-msg');
  e.textContent = t; e.style.opacity = '1';
  clearTimeout(msgTimer);
  if(!hold) msgTimer = setTimeout(() => { e.style.opacity = '0'; }, 2600);
}

/* ══════════════════════════════════════════════════════════════════
   1 · IMPORT AND DETECTION
   The reader hands back every mesh in the file. Which of them is the
   planter, and which are the drawing, is decided here - and then shown
   in the inspector so it can be overruled, because a detection you
   cannot see is a detection you cannot trust.
   ══════════════════════════════════════════════════════════════════ */
let uid = 1;

/* Drop everything so the lowest point of what is going to be printed
   sits on Z0. Measured over what is kept, not over the file - a
   construction plane left under the piece would otherwise set the
   height and lift the whole thing off the bed. */
function dropToPlate(objs){
  let lo = Infinity;
  for(const o of objs){
    if(o.role === 'off') continue;
    const m = o.kind === 'curve' ? o.mesh.min[2] : o.mesh.min[2];
    if(m < lo) lo = m;
  }
  if(!isFinite(lo) || Math.abs(lo) < 1e-6) return 0;
  for(const o of objs){
    if(o.kind === 'curve'){
      for(const p of o.pts) p[2] -= lo;
      o.mesh.min[2] -= lo; o.mesh.max[2] -= lo;
    } else {
      const P = o.mesh.pos;
      for(let i=2;i<P.length;i+=3) P[i] -= lo;
      o.mesh.min[2] -= lo; o.mesh.max[2] -= lo;
    }
  }
  return lo;
}

function loadBuffer(buf, name){
  let doc, scn;
  try { doc = FBXR.parse(buf); scn = FBXR.scene(doc); }
  catch(err){ console.error(err); say('Could not read that FBX: ' + err.message, true); return; }
  if(!scn.meshes.length){ say('No mesh geometry in that file', true); return; }

  const objs = scn.meshes.map(m => {
    const w = G.weld(m.pos, m.idx);
    const st = G.stats(w);
    return { id: uid++, kind:'mesh', name: m.name, group: m.group, path: m.path,
             mesh: w, st, role:'off', auto:'off' };
  }).filter(o => o.st.tris >= 2);
  /* The strokes. A drawn line in Gravity Sketch is a curve; the mesh
     next to it in the file is the tube the viewport wrapped round it.
     The curve is what the engraving should be made of - it carries no
     thickness of its own, so width and depth stay ours to set. */
  for(const c of (scn.curves || [])){
    const pts = c.pts.map(p => p.slice());
    if(pts.length < 2) continue;
    let mn = [Infinity,Infinity,Infinity], mx = [-Infinity,-Infinity,-Infinity], len = 0;
    for(let i=0;i<pts.length;i++){
      for(let k=0;k<3;k++){ if(pts[i][k] < mn[k]) mn[k] = pts[i][k]; if(pts[i][k] > mx[k]) mx[k] = pts[i][k]; }
      if(i) len += Math.hypot(pts[i][0]-pts[i-1][0], pts[i][1]-pts[i-1][1], pts[i][2]-pts[i-1][2]);
    }
    if(len < 1) continue;
    const size = [mx[0]-mn[0], mx[1]-mn[1], mx[2]-mn[2]];
    objs.push({ id: uid++, kind:'curve', name: c.name, group: c.group, path: c.path,
                pts, closed: c.closed, len,
                mesh: { min:mn, max:mx },
                st: { size, tris:0, open:0, bboxVol:size[0]*size[1]*size[2],
                      footprint:size[0]*size[1], volume:0, area:0 },
                role:'off', auto:'off' });
  }

  classify(objs);
  /* ── on the plate ────────────────────────────────────────────
     A sketch is modelled wherever the person was standing, and
     comes out of the file at that height: this vase arrives 14mm
     above the ground plane and the planter 120mm up. The slicer
     takes Z0 to be the bed - the floor is cut at half a layer and
     the wall starts at the top of the floor - so a piece that
     floats loses its bottom entirely, and one that straddles Z0
     loses everything below it and starts halfway up.

     So the whole scene is dropped together: the planter, every
     stamp on it and every drawn line, by the same amount, which is
     what keeps the drawing registered to the surface it was drawn
     on. A piece already on the plate does not move. */
  const dropped = dropToPlate(objs);
  readRoles(objs, objs.find(o => o.role === 'base'));
  /* A third of a millimetre on a 700 mm trough is two thousand cells
     across, which is as fine as an 8 mm bead can use. Scale the grid
     to the piece so a small pot is not sliced on a coarse one. */
  {
    let span = 0;
    for(const o of objs) if(o.role === 'base') span = Math.max(o.st.size[0], o.st.size[1]);
    if(span > 0) S.cell = Math.max(0.15, Math.min(1.0, Math.round(span/1800*100)/100));
  }
  S.name = name;
  S.objects = objs;
  S.path = null;
  S.sel = null;
  slicers = new Map();
  uploadMeshes();
  uploadLines(); uploadBeads();
  fitView();
  A.scale = S.scale; A.tx = S.tx; A.ty = S.ty; A.tz = S.tz;
  document.getElementById('drop').style.display = 'none';
  buildPanel(); sync();
  const b = objs.find(o => o.role === 'base');
  const n = objs.filter(o => o.role === 'emboss' || o.role === 'deboss').length;
  say(b ? ('Planter ' + Math.round(b.st.size[0]) + ' × ' + Math.round(b.st.size[1]) +
           ' × ' + Math.round(b.st.size[2]) + ' mm, ' + n + ' on it' +
           (Math.abs(dropped) > 0.05 ? ' \u00b7 dropped ' + dropped.toFixed(1) + ' mm onto the plate' : ''))
        : 'Nothing in there reads as a planter');
  S.dropped = dropped;
  if(b) sliceSoon();
}

/* The planter is the biggest box in the file. What that leaves is
   sorted by what it is rather than by what it is called, since a
   Gravity Sketch name is a timestamp:

   - a big OPEN mesh is a surface, not a solid - the NURBS patch the
     sketch was really made of, tessellated. It is the same planter
     again and would be booleaned against itself.
   - a thin mesh the width of the whole footprint is a construction
     plane, drawn on and then left behind.
   - anything else small and closed is the drawing. */
function classify(objs){
  S.warn = [];
  const solid = objs.filter(o => o.st.tris >= 4);
  if(!solid.length) return;
  let base = solid[0];
  for(const o of solid) if(o.st.bboxVol > base.st.bboxVol) base = o;
  base.role = base.auto = 'base';
  const bv = base.st.bboxVol, bf = base.st.footprint;
  const flatMM = Math.max(3*S.layer, 6);
  for(const o of objs){
    if(o === base) continue;
    let role;
    if(o.kind === 'curve'){
      /* a closed line the size of the whole footprint is the outline
         of a construction plane, drawn on and then left behind */
      if(o.closed && o.st.footprint > 0.25*bf){ role = 'off'; S.warn.push([o, 'construction outline']); }
      else role = 'emboss';
    } else {
      const sz = o.st.size, minS = Math.min(sz[0], sz[1], sz[2]);
      if(o.st.open > 0 && o.st.bboxVol > 0.08*bv){ role = 'off'; S.warn.push([o, 'open surface']); }
      else if(minS < flatMM && o.st.footprint > 0.25*bf){ role = 'off'; S.warn.push([o, 'construction plane']); }
      else if(o.st.bboxVol > 0.5*bv){ role = 'off'; S.warn.push([o, 'a second large body']); }
      else role = 'deboss';
    }
    o.role = o.auto = role;
  }
  /* Where a stroke and a mesh are the same drawing - and in a Gravity
     Sketch export they always are, the mesh being the tube round the
     line - the line wins and the tube is set aside. Engraving from
     the line is what lets the width and the depth be numbers rather
     than whatever the tessellation happened to be. */
  const live = new Set(objs.filter(o => o.kind === 'curve' && o.role !== 'off').map(o => o.name));
  for(const o of objs){
    if(o.kind !== 'mesh' || o === base || o.role === 'off') continue;
    if(live.has(o.name)){ o.role = o.auto = 'off'; S.warn.push([o, 'the stroke is the curve']); }
  }
}
/* Emboss or deboss cannot be told from the shape alone - the same
   solid in the same place makes either one, which is why it is a
   choice and not a fact. But it can be told from WHERE the solid
   sits. A stamp meant to stand proud is pushed through the surface
   from outside and leaves a few millimetres of itself out in the air,
   with the rest of its body behind as backing. A mark meant to be cut
   in sits wholly behind the skin. So: anything that breaks the
   surface is read as an emboss, and anything buried as a deboss - and
   either way the inspector shows the reading and takes the other
   answer with one click. */
function readRoles(objs, base){
  const tools = objs.filter(o => o.kind !== 'curve' && (o.role === 'emboss' || o.role === 'deboss'));
  if(!tools.length || !base) return;
  const sl = G.slicer(base.mesh);
  const cache = new Map();
  const outline = z => {
    const k = Math.round(z/5);
    if(!cache.has(k)){
      const ls = sl.sliceAt(k*5);
      cache.set(k, ls.length ? G.outermost(ls) : null);
    }
    return cache.get(k);
  };
  for(const o of tools){
    const P = o.mesh.pos, n = P.length/3;
    const stride = Math.max(1, Math.floor(n/300));
    let proud = 0;
    for(let i=0;i<n;i+=stride){
      const x = P[i*3], y = P[i*3+1], z = P[i*3+2];
      const L = outline(z);
      if(!L) continue;
      let inside = false;
      for(const l of L) if(G.pointIn(l, x, y)) inside = !inside;
      if(inside) continue;                      // behind the skin: no vote
      const d = G.nearLoops([x, y], L);
      if(d > proud) proud = d;
    }
    o.role = o.auto = proud > 0.5 ? 'emboss' : 'deboss';
    o.proud = proud;
  }
}
const theBase = () => S.objects.find(o => o.role === 'base') || null;
const theTools = () => S.objects.filter(o => o.role === 'emboss' || o.role === 'deboss');
const theSolids = () => theTools().filter(o => o.kind !== 'curve');
const theStrokes = () => theTools().filter(o => o.kind === 'curve');

function setRole(o, role){
  if(role === 'base' && o.kind === 'curve'){ say('A line cannot be the planter'); return; }
  if(role === 'base'){ for(const q of S.objects) if(q.role === 'base') q.role = 'off'; }
  o.role = role;
  S.path = null;
  /* the view turns about the planter, so when the planter changes the
     view follows it - without changing how far out you are zoomed */
  if(role === 'base'){ recentre(); A.tx = S.tx; A.ty = S.ty; A.tz = S.tz; }
  uploadMeshes(); buildPanel(); sync();
  sliceSoon();
}

/* ── taking the file in ───────────────────────────────────────────── */
const pick = document.getElementById('pick');
pick.addEventListener('change', () => {
  const f = pick.files && pick.files[0];
  if(f) readFile(f);
  pick.value = '';
});
function readFile(f){
  say('Reading ' + f.name + '…', true);
  const r = new FileReader();
  r.onload = () => setTimeout(() => loadBuffer(r.result, f.name), 10);
  r.onerror = () => say('Could not open that file', true);
  r.readAsArrayBuffer(f);
}
const viewEl = document.getElementById('view');
['dragenter','dragover'].forEach(k => viewEl.addEventListener(k, e => {
  e.preventDefault(); viewEl.classList.add('over');
}));
['dragleave','drop'].forEach(k => viewEl.addEventListener(k, e => {
  e.preventDefault(); viewEl.classList.remove('over');
}));
viewEl.addEventListener('drop', e => {
  const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if(f) readFile(f);
});

/* ══════════════════════════════════════════════════════════════════
   2 · GL
   Flat triangles, orthographic, one light. The faceting is honest:
   that is the subdivision the sketch was exported at, and the slice
   follows those facets exactly.
   ══════════════════════════════════════════════════════════════════ */
const cvs = document.getElementById('gl');
const ovEl = document.getElementById('ov');
let gl = null, ok = false;
let progTri = null, progLine = null, uT = {}, uL = {};
let bufPos = null, bufNrm = null, bufRole = null, triCount = 0;
let bufLine = null, lineRuns = [];
let bufBeadPos = null, bufBeadNrm = null, bufBeadIdx = null, bufRoleBead = null;
let beadCount = 0, u32 = null;
let vw = 0, vh = 0, dragging = false;

const VS_TRI = `
attribute vec3 aPos; attribute vec3 aNrm; attribute float aRole;
uniform vec3 uRight, uUp, uFwd, uTarget;
uniform float uScale, uAspect, uDepth;
varying vec3 vN; varying float vRole; varying float vZ;
void main(){
  vec3 r = aPos - uTarget;
  float u = dot(r, uRight), v = dot(r, uUp), w = dot(r, uFwd);
  vN = aNrm; vRole = aRole; vZ = aPos.z;
  gl_Position = vec4(u*2.0/(uScale*uAspect), v*2.0/uScale, w/uDepth, 1.0);
}`;
const FS_TRI = `
precision highp float;
varying vec3 vN; varying float vRole; varying float vZ;
uniform vec3 uInk, uPaper, uMark; uniform vec4 uMat; uniform float uDark, uSel;
void main(){
  vec3 n = normalize(vN);
  if(!gl_FrontFacing) n = -n;
  vec3 L = normalize(vec3(-0.34, -0.52, 0.78));
  float lam = max(dot(n, L), 0.0);
  float sky = 0.5 + 0.5*n.z;
  /* the pigment if one is chosen, otherwise the print as it comes off
     the machine: paper, with the light doing all the work */
  vec3 body = uMat.a > 0.5 ? uMat.rgb : mix(uPaper, uInk, 0.11);
  /* the drawing is the same material, read a shade apart so you can see
     which way it was told to go */
  if(vRole > 1.5) body = mix(body, uInk, 0.30);        // deboss, sunk
  else if(vRole > 0.5) body = mix(body, uPaper, 0.30); // emboss, proud
  if(uSel > 0.5 && vRole > 2.5) body = mix(body, uMark, 0.5);
  float sh = 0.30 + 0.46*lam + 0.24*sky;
  vec3 c = mix(mix(uInk, uPaper, 0.06), body, clamp(sh, 0.0, 1.0));
  gl_FragColor = vec4(c, 1.0);
}`;
const VS_LINE = `
attribute vec3 aPos;
uniform vec3 uRight, uUp, uFwd, uTarget;
uniform float uScale, uAspect, uDepth, uBias;
void main(){
  vec3 r = aPos - uTarget;
  float u = dot(r, uRight), v = dot(r, uUp), w = dot(r, uFwd);
  gl_Position = vec4(u*2.0/(uScale*uAspect), v*2.0/uScale, w/uDepth - uBias, 1.0);
}`;
const FS_LINE = `
precision highp float;
uniform vec4 uCol;
void main(){ gl_FragColor = uCol; }`;

function compile(type, src){
  const s = gl.createShader(type);
  gl.shaderSource(s, src); gl.compileShader(s);
  if(!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
function link(vs, fs){
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if(!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}
function initGL(){
  gl = cvs.getContext('webgl', { antialias:true, alpha:false, depth:true });
  if(!gl){ say('This browser has no WebGL', true); return; }
  try {
    progTri = link(VS_TRI, FS_TRI);
    progLine = link(VS_LINE, FS_LINE);
  } catch(err){ console.error(err); say('Shader trouble: ' + err.message, true); return; }
  for(const k of ['uRight','uUp','uFwd','uTarget','uScale','uAspect','uDepth',
                  'uInk','uPaper','uMark','uMat','uDark','uSel'])
    uT[k] = gl.getUniformLocation(progTri, k);
  for(const k of ['uRight','uUp','uFwd','uTarget','uScale','uAspect','uDepth','uBias','uCol'])
    uL[k] = gl.getUniformLocation(progLine, k);
  bufPos = gl.createBuffer(); bufNrm = gl.createBuffer(); bufRole = gl.createBuffer();
  bufLine = gl.createBuffer();
  bufBeadPos = gl.createBuffer(); bufBeadNrm = gl.createBuffer();
  bufBeadIdx = gl.createBuffer();
  u32 = gl.getExtension('OES_element_index_uint');
  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  ok = true;
}

/* Non-indexed, with a normal a face: the sketch is faceted and
   pretending otherwise would smooth away the very steps the slice is
   going to follow. */
function uploadMeshes(){
  if(!ok) return;
  const draw = S.objects.filter(o => o.role !== 'off' && o.kind !== 'curve');
  let n = 0;
  for(const o of draw) n += o.mesh.idx.length;
  const pos = new Float32Array(n*3), nrm = new Float32Array(n*3), rol = new Float32Array(n);
  let k = 0;
  for(const o of draw){
    const P = o.mesh.pos, I = o.mesh.idx;
    const code = o.role === 'base' ? 0 : o.role === 'emboss' ? 1 : 2;
    for(let t=0;t<I.length;t+=3){
      const a=I[t]*3, b=I[t+1]*3, c=I[t+2]*3;
      const ax=P[a],ay=P[a+1],az=P[a+2], bx=P[b],by=P[b+1],bz=P[b+2], cx=P[c],cy=P[c+1],cz=P[c+2];
      let nx=(by-ay)*(cz-az)-(bz-az)*(cy-ay),
          ny=(bz-az)*(cx-ax)-(bx-ax)*(cz-az),
          nz=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
      const L = Math.hypot(nx,ny,nz) || 1; nx/=L; ny/=L; nz/=L;
      for(const v of [[ax,ay,az],[bx,by,bz],[cx,cy,cz]]){
        pos[k*3]=v[0]; pos[k*3+1]=v[1]; pos[k*3+2]=v[2];
        nrm[k*3]=nx; nrm[k*3+1]=ny; nrm[k*3+2]=nz;
        rol[k]=code; k++;
      }
    }
  }
  triCount = k;
  gl.bindBuffer(gl.ARRAY_BUFFER, bufPos); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufNrm); gl.bufferData(gl.ARRAY_BUFFER, nrm, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufRole); gl.bufferData(gl.ARRAY_BUFFER, rol, gl.STATIC_DRAW);
}

/* ── the bead ────────────────────────────────────────────────────
   The path drawn as the bead it actually is: a ribbon the width of
   the bead, crowned across its width so two beads a spacing apart
   intersect each other the way they will on the plate instead of
   fighting for the same plane. Three vertices across is enough -
   the silhouette of a laid bead is nearly flat and the roundness
   is all in the shading, which the normal carries.

   Indexed, because the wall alone is a hundred thousand points and
   the same points unrolled per triangle is tens of megabytes of
   buffer for a picture.

   It is the same program the meshes go through, with role 0, so the
   bead takes the finish colour and the same light as the piece. */
function uploadBeads(){
  if(!ok) return;
  beadCount = 0;
  if(!S.path) return;
  const p = S.path.path;
  const runs = [];
  let run = [];
  for(const q of p){
    if(q.travel){ if(run.length > 1) runs.push(run); run = [q]; continue; }
    run.push(q);
  }
  if(run.length > 1) runs.push(run);
  if(!runs.length) return;

  let nPt = 0;
  for(const r of runs) nPt += r.length;
  const ACROSS = 3;                                  // s = -1, 0, +1
  const nv = nPt*ACROSS;
  if(!u32 && nv > 21845) return;                     // no uint indices: no bead view
  const pos = new Float32Array(nv*3), nrm = new Float32Array(nv*3), rol = new Float32Array(nv);
  const nIdx = (nPt - runs.length)*(ACROSS-1)*6;
  const idx = u32 ? new Uint32Array(nIdx) : new Uint16Array(nIdx);
  const hw = BW()*0.5, crown = S.layer*0.5;
  let v = 0, ii = 0;
  for(const r of runs){
    const base = v;
    for(let i=0;i<r.length;i++){
      const a = r[Math.max(0, i-1)], c = r[Math.min(r.length-1, i+1)], q = r[i];
      let tx = c.x-a.x, ty = c.y-a.y;
      const tl = Math.hypot(tx, ty);
      if(tl > 1e-9){ tx /= tl; ty /= tl; } else { tx = 1; ty = 0; }
      const px = -ty, py = tx;                       // horizontal perpendicular
      for(let k=0;k<ACROSS;k++){
        const s = -1 + 2*k/(ACROSS-1);
        const up = Math.sqrt(Math.max(0, 1 - s*s));
        pos[v*3]   = q.x + px*hw*s;
        pos[v*3+1] = q.y + py*hw*s;
        pos[v*3+2] = q.z - crown*(1 - up);
        nrm[v*3]   = px*s; nrm[v*3+1] = py*s; nrm[v*3+2] = up;
        rol[v] = 0;
        v++;
      }
    }
    for(let i=0;i+1<r.length;i++) for(let k=0;k+1<ACROSS;k++){
      const a = base + i*ACROSS + k, b = a + ACROSS;
      idx[ii++] = a;   idx[ii++] = b;   idx[ii++] = b+1;
      idx[ii++] = a;   idx[ii++] = b+1; idx[ii++] = a+1;
    }
  }
  beadCount = ii;
  gl.bindBuffer(gl.ARRAY_BUFFER, bufBeadPos); gl.bufferData(gl.ARRAY_BUFFER, pos, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, bufBeadNrm); gl.bufferData(gl.ARRAY_BUFFER, nrm, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bufBeadIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
  if(!bufRoleBead) bufRoleBead = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, bufRoleBead);
  gl.bufferData(gl.ARRAY_BUFFER, rol, gl.STATIC_DRAW);
}

/* The toolpath and the bed, as one line buffer with runs into it. */
function uploadLines(){
  if(!ok) return;
  const v = [];
  lineRuns = [];
  /* the strokes themselves, so the drawing can be seen before any of
     it has been sliced */
  {
    const start = v.length/3;
    for(const o of S.objects){
      if(o.kind !== 'curve' || o.role === 'off') continue;
      for(let i=1;i<o.pts.length;i++)
        v.push(o.pts[i-1][0], o.pts[i-1][1], o.pts[i-1][2],
               o.pts[i][0], o.pts[i][1], o.pts[i][2]);
    }
    lineRuns.push({ kind:'stroke', first:start, count:v.length/3 - start });
  }
  if(S.path){
    const p = S.path.path;
    let run = [], runs = [];
    for(let i=0;i<p.length;i++){
      if(p[i].travel){ if(run.length > 1) runs.push(run); run = [p[i]]; continue; }
      run.push(p[i]);
    }
    if(run.length > 1) runs.push(run);
    const start = v.length/3;
    for(const r of runs) for(let i=1;i<r.length;i++){
      v.push(r[i-1].x, r[i-1].y, r[i-1].z, r[i].x, r[i].y, r[i].z);
    }
    lineRuns.push({ kind:'path', first:start, count:v.length/3 - start });
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, bufLine);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
}

function basisOf(az, el){
  const ce = Math.cos(el), se = Math.sin(el);
  const eye = [ce*Math.sin(az), -ce*Math.cos(az), se];
  const fwd = [-eye[0], -eye[1], -eye[2]];
  let rx = fwd[1], ry = -fwd[0], rz = 0;
  const L = Math.hypot(rx,ry,rz) || 1; rx/=L; ry/=L; rz/=L;
  const ux = ry*fwd[2] - rz*fwd[1], uy = rz*fwd[0] - rx*fwd[2], uz = rx*fwd[1] - ry*fwd[0];
  return { right:[rx,ry,rz], up:[ux,uy,uz], fwd, eye };
}
const basis = () => basisOf(A.az, A.el);

function resize(){
  const r = viewEl.getBoundingClientRect();
  const dpr = Math.min(devicePixelRatio || 1, 1.75);
  vw = r.width; vh = r.height;
  const w = Math.max(1, Math.round(r.width*dpr)), h = Math.max(1, Math.round(r.height*dpr));
  if(cvs.width !== w || cvs.height !== h){ cvs.width = w; cvs.height = h; }
  ovEl.setAttribute('viewBox', '0 0 ' + vw + ' ' + vh);
}
function themeColors(){
  const cs = getComputedStyle(document.documentElement);
  const toRGB = v => { v = (v||'').trim();
    return v.startsWith('#') ? [parseInt(v.slice(1,3),16)/255, parseInt(v.slice(3,5),16)/255,
                               parseInt(v.slice(5,7),16)/255] : [0,0,0]; };
  const pick2 = (a, b) => { const v = cs.getPropertyValue(a).trim(); return v || cs.getPropertyValue(b); };
  return { ink:   toRGB(pick2('--render-ink', '--ink')),
           paper: toRGB(pick2('--render-paper', '--paper')),
           mark:  toRGB(pick2('--render-mark', '--ink')),
           dark:  cs.getPropertyValue('--render-dark').trim() === '1' ? 1 : 0 };
}
function setCam(prog, u, c){
  const b = basis();
  gl.uniform3fv(u.uRight, b.right);
  gl.uniform3fv(u.uUp, b.up);
  gl.uniform3fv(u.uFwd, b.fwd);
  gl.uniform3f(u.uTarget, A.tx, A.ty, A.tz);
  gl.uniform1f(u.uScale, A.scale);
  gl.uniform1f(u.uAspect, Math.max(0.05, vw/Math.max(vh,1)));
  gl.uniform1f(u.uDepth, 20000);
}
function draw(){
  if(!ok) return;
  const c = themeColors();
  gl.viewport(0,0,cvs.width,cvs.height);
  gl.clearColor(c.paper[0], c.paper[1], c.paper[2], 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  /* the bead as it will be laid: the bead mesh instead of the sketch */
  if(S.show === 'bead' && beadCount){
    gl.useProgram(progTri);
    setCam(progTri, uT, c);
    gl.uniform3fv(uT.uInk, c.ink);
    gl.uniform3fv(uT.uPaper, c.paper);
    gl.uniform3fv(uT.uMark, c.mark);
    gl.uniform1f(uT.uDark, c.dark);
    gl.uniform1f(uT.uSel, 0);
    gl.uniform4fv(uT.uMat, finMat(S.col));
    const bb = (buf, loc, n) => {
      const l = gl.getAttribLocation(progTri, loc);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, n, gl.FLOAT, false, 0, 0);
    };
    bb(bufBeadPos, 'aPos', 3); bb(bufBeadNrm, 'aNrm', 3); bb(bufRoleBead, 'aRole', 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bufBeadIdx);
    gl.drawElements(gl.TRIANGLES, beadCount, u32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, 0);
    return;
  }
  const shaded = S.show !== 'path';
  if(shaded && triCount){
    gl.useProgram(progTri);
    setCam(progTri, uT, c);
    gl.uniform3fv(uT.uInk, c.ink);
    gl.uniform3fv(uT.uPaper, c.paper);
    gl.uniform3fv(uT.uMark, c.mark);
    gl.uniform1f(uT.uDark, c.dark);
    gl.uniform1f(uT.uSel, 0);
    gl.uniform4fv(uT.uMat, finMat(S.col));
    const bind = (buf, loc, n) => {
      const l = gl.getAttribLocation(progTri, loc);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, n, gl.FLOAT, false, 0, 0);
    };
    bind(bufPos, 'aPos', 3); bind(bufNrm, 'aNrm', 3); bind(bufRole, 'aRole', 1);
    gl.drawArrays(gl.TRIANGLES, 0, triCount);
  }
  if(lineRuns.length){
    gl.useProgram(progLine);
    setCam(progLine, uL, c);
    const l = gl.getAttribLocation(progLine, 'aPos');
    gl.bindBuffer(gl.ARRAY_BUFFER, bufLine);
    gl.enableVertexAttribArray(l);
    gl.vertexAttribPointer(l, 3, gl.FLOAT, false, 0, 0);
    for(const r of lineRuns){
      if(!r.count) continue;
      if(r.kind === 'stroke'){
        gl.uniform1f(uL.uBias, 0.0016);
        gl.uniform4f(uL.uCol, c.mark[0], c.mark[1], c.mark[2], 1.0);
      } else {
        if(S.show === 'shaded' || !S.path) continue;
        gl.uniform1f(uL.uBias, 0.0008);     // the path sits on the skin, not in it
        gl.uniform4f(uL.uCol, c.ink[0], c.ink[1], c.ink[2], 1.0);
      }
      gl.drawArrays(gl.LINES, r.first, r.count);
    }
  }
}
function worldToScreen(x, y, z){
  const b = basis();
  const rx = x-A.tx, ry = y-A.ty, rz = z-A.tz;
  const u = rx*b.right[0] + ry*b.right[1] + rz*b.right[2];
  const v = rx*b.up[0] + ry*b.up[1] + rz*b.up[2];
  return { x: u/A.scale*vh + vw/2, y: -v/A.scale*vh + vh/2 };
}
function rayFor(sx, sy){
  const b = basis();
  const ux = (sx - vw/2)/vh*A.scale, uy = -(sy - vh/2)/vh*A.scale;
  return { o:[ A.tx + b.right[0]*ux + b.up[0]*uy - b.fwd[0]*8000,
               A.ty + b.right[1]*ux + b.up[1]*uy - b.fwd[1]*8000,
               A.tz + b.right[2]*ux + b.up[2]*uy - b.fwd[2]*8000 ],
           d: b.fwd };
}
/* Which object is under the pointer: the nearest triangle a ray from
   the paper runs into. */
function hitObject(sx, sy){
  const r = rayFor(sx, sy);
  let best = null, bt = Infinity;
  for(const o of S.objects){
    if(o.role === 'off' || o.kind === 'curve') continue;
    const P = o.mesh.pos, I = o.mesh.idx;
    for(let t=0;t<I.length;t+=3){
      const a=I[t]*3, b=I[t+1]*3, c=I[t+2]*3;
      const e1x=P[b]-P[a], e1y=P[b+1]-P[a+1], e1z=P[b+2]-P[a+2];
      const e2x=P[c]-P[a], e2y=P[c+1]-P[a+1], e2z=P[c+2]-P[a+2];
      const px = r.d[1]*e2z - r.d[2]*e2y, py = r.d[2]*e2x - r.d[0]*e2z, pz = r.d[0]*e2y - r.d[1]*e2x;
      const det = e1x*px + e1y*py + e1z*pz;
      if(Math.abs(det) < 1e-12) continue;
      const inv = 1/det;
      const tx = r.o[0]-P[a], ty = r.o[1]-P[a+1], tz = r.o[2]-P[a+2];
      const u = (tx*px + ty*py + tz*pz)*inv;
      if(u < 0 || u > 1) continue;
      const qx = ty*e1z - tz*e1y, qy = tz*e1x - tx*e1z, qz = tx*e1y - ty*e1x;
      const v = (r.d[0]*qx + r.d[1]*qy + r.d[2]*qz)*inv;
      if(v < 0 || u + v > 1) continue;
      const tt = (e2x*qx + e2y*qy + e2z*qz)*inv;
      if(tt > 0 && tt < bt){ bt = tt; best = o; }
    }
  }
  return best;
}

/* ══════════════════════════════════════════════════════════════════
   3 · VIEW
   Orthographic throughout, because every view here is a drawing.
   ══════════════════════════════════════════════════════════════════ */
const VIEWS = {
  sw:   { az:-0.62, el:0.52,   label:'ISO SW' },
  se:   { az: 0.62, el:0.52,   label:'ISO SE' },
  ne:   { az: 2.52, el:0.52,   label:'ISO NE' },
  nw:   { az:-2.52, el:0.52,   label:'ISO NW' },
  plan: { az: 0,    el:1.5533, label:'PLAN'   },
  front:{ az: 0,    el:0,      label:'FRONT'  },
  right:{ az: 1.5708, el:0,    label:'RIGHT'  },
  back: { az: 3.1416, el:0,    label:'BACK'   },
  left: { az:-1.5708, el:0,    label:'LEFT'   }
};
function bounds(){
  let x0=Infinity,y0=Infinity,z0=Infinity,x1=-Infinity,y1=-Infinity,z1=-Infinity;
  for(const o of S.objects){
    if(o.role === 'off') continue;
    x0 = Math.min(x0, o.mesh.min[0]); y0 = Math.min(y0, o.mesh.min[1]); z0 = Math.min(z0, o.mesh.min[2]);
    x1 = Math.max(x1, o.mesh.max[0]); y1 = Math.max(y1, o.mesh.max[1]); z1 = Math.max(z1, o.mesh.max[2]);
  }
  if(x0 === Infinity) return { x0:-100, y0:-100, z0:0, x1:100, y1:100, z1:100 };
  return { x0, y0, z0, x1, y1, z1 };
}
/* ── what the view turns about ───────────────────────────────────
   The planter, not everything in the file. A Gravity Sketch export
   carries whatever else was on the table that day - this vase came
   with a drawn line a metre and a half away from it - and turning
   about the middle of all that swings the piece round the screen
   instead of spinning it in place, and frames it small. Everything
   that gets printed is on the planter or stands at most the relief
   proud of it, so the planter's own box is the piece. */
function pivotBox(){
  const b = theBase();
  if(!b) return bounds();
  const m = b.mesh.min, x = b.mesh.max;
  return { x0:m[0], y0:m[1], z0:m[2], x1:x[0], y1:x[1], z1:x[2] };
}
/* the middle of it, which is where the orbit sits */
function recentre(){
  const q = pivotBox();
  S.tx = (q.x0+q.x1)/2; S.ty = (q.y0+q.y1)/2; S.tz = (q.z0+q.z1)/2;
}
function fitView(){
  const b = basisOf(S.az, S.el), q = pivotBox();
  const cx = (q.x0+q.x1)/2, cy = (q.y0+q.y1)/2, cz = (q.z0+q.z1)/2;
  S.tx = cx; S.ty = cy; S.tz = cz;
  let mu = 1, mv = 1;
  for(const x of [q.x0,q.x1]) for(const y of [q.y0,q.y1]) for(const z of [q.z0,q.z1]){
    const rx=x-cx, ry=y-cy, rz=z-cz;
    mu = Math.max(mu, Math.abs(rx*b.right[0] + ry*b.right[1] + rz*b.right[2]));
    mv = Math.max(mv, Math.abs(rx*b.up[0] + ry*b.up[1] + rz*b.up[2]));
  }
  const aspect = Math.max(0.4, vw/Math.max(vh,1));
  S.scale = Math.max(2*mv, 2*mu/aspect)*1.22 + 40;
}
function setView(v){
  const d = VIEWS[v];
  if(!d) return;
  S.view = v;
  let want = d.az;
  while(want - S.az >  Math.PI) want -= 2*Math.PI;
  while(want - S.az < -Math.PI) want += 2*Math.PI;
  S.az = want; S.el = d.el;
  fitView(); sync();
}
function atView(v){
  const d = VIEWS[v];
  if(!d) return false;
  let k = S.az - d.az;
  k -= Math.round(k/(2*Math.PI))*2*Math.PI;
  return Math.abs(k) < 0.02 && Math.abs(S.el - d.el) < 0.02;
}
const viewLabel = () => {
  for(const k in VIEWS) if(atView(k)) return VIEWS[k].label;
  return 'FREE';
};

/* ══════════════════════════════════════════════════════════════════
   4 · RULERS + OVERLAY
   ══════════════════════════════════════════════════════════════════ */
const LADDER = [1,2,5,10,20,25,50,100,200,250,500,1000,2000,5000];
function rulers(){
  const rh = document.getElementById('rulerH'), rv = document.getElementById('rulerV');
  const b = basis();
  const wpp = A.scale/Math.max(vh,1);
  let step = LADDER[LADDER.length-1];
  for(const s of LADDER) if(s/wpp >= 56){ step = s; break; }
  const ppu = 1/wpp;
  const o0 = A.tx*b.right[0] + A.ty*b.right[1] + A.tz*b.right[2];
  const o1 = A.tx*b.up[0]    + A.ty*b.up[1]    + A.tz*b.up[2];
  let h = '', k0 = Math.floor((o0 - vw/2*wpp)/step), k1 = Math.ceil((o0 + vw/2*wpp)/step);
  for(let k=k0;k<=k1;k++){
    const x = vw/2 + (k*step - o0)*ppu;
    if(x < -40 || x > vw + 40) continue;
    h += '<line x1="'+x.toFixed(1)+'" y1="11" x2="'+x.toFixed(1)+'" y2="18" stroke="rgba(0,0,0,.34)" stroke-width="1"/>';
    h += '<text x="'+(x+2.5).toFixed(1)+'" y="9" font-size="8.5" font-family="var(--font)" fill="rgba(0,0,0,.34)">'+(k*step)+'</text>';
  }
  rh.innerHTML = h;
  let v = '', m0 = Math.floor((o1 - vh/2*wpp)/step), m1 = Math.ceil((o1 + vh/2*wpp)/step);
  for(let k=m0;k<=m1;k++){
    const y = vh/2 - (k*step - o1)*ppu;
    if(y < -40 || y > vh + 40) continue;
    v += '<line x1="11" y1="'+y.toFixed(1)+'" x2="18" y2="'+y.toFixed(1)+'" stroke="rgba(0,0,0,.34)" stroke-width="1"/>';
    v += '<text x="9" y="'+(y-2.5).toFixed(1)+'" font-size="8.5" font-family="var(--font)" fill="rgba(0,0,0,.34)" text-anchor="end" transform="rotate(-90 9 '+(y-2.5).toFixed(1)+')">'+(k*step)+'</text>';
  }
  rv.innerHTML = v;
}

/* The section: one layer of the finished path, drawn flat over the
   view, so the boolean can be read off rather than taken on trust. */
let sectLine = null, sectTimer = 0;
const pathOf = (loops, z, close) => {
  const d = [];
  for(const l of loops){
    if(l.length < 2) continue;
    let p = 'M';
    for(const q of l){ const w = worldToScreen(q[0], q[1], z); p += w.x.toFixed(1)+' '+w.y.toFixed(1)+'L'; }
    d.push(p.slice(0,-1) + (close ? 'Z' : ''));
  }
  return d.join(' ');
};
function overlay(){
  let s = '';
  if(S.sectOn && sectLine){
    const skin = pathOf(sectLine.skin, sectLine.z, true);
    const bead = pathOf(sectLine.bead, sectLine.z, true);
    if(skin) s += '<path d="'+skin+'" fill="none" stroke="rgba(0,0,0,.30)" stroke-width="1"/>';
    if(bead) s += '<path d="'+bead+'" fill="none" stroke="rgba(0,0,0,.9)" stroke-width="1.4"/>';
  }
  ovEl.innerHTML = s;
}
/* The section. The skin is the boolean - the planter with the drawing
   already taken out of it - and the heavier line inside it is where
   the bead actually walks. Worked out on its own grid so scrubbing the
   height does not wait on a whole slice. */
function recut(){
  clearTimeout(sectTimer);
  sectTimer = setTimeout(() => {
    const b = theBase();
    if(!b){ sectLine = null; return; }
    const q = bounds();
    const z = q.z0 + (q.z1 - q.z0)*S.sect;
    const r = sliceAt(z, z > baseH());
    if(!r){ sectLine = null; return; }
    const f = G.makeField(q.x0, q.y0, q.x1, q.y1, Math.max(S.cell, (q.x1-q.x0)/900));
    f.begin(); f.add(r.add); if(r.cut.length) f.sub(r.cut); f.solve();
    sectLine = { z, skin: f.iso(0), bead: f.iso(-BW()/2) };
  }, 50);
}

/* ══════════════════════════════════════════════════════════════════
   5 · THE BOOLEAN, ONE LAYER AT A TIME
   ══════════════════════════════════════════════════════════════════ */
let slicers = new Map();
function slicerFor(o){
  let s = slicers.get(o.id);
  if(!s){ s = G.slicer(o.mesh); slicers.set(o.id, s); }
  return s;
}
/* The outline of everything at one height, with the drawing already
   taken into account - the planter's skin, plus what stands proud of
   it, less what is cut into it. Above the floor the planter's cavity
   is dropped: a single bead follows the skin, and the ring between the
   two faces is not a thing a nozzle can walk. */
function sliceAt(z, wall){
  const b = theBase();
  if(!b) return null;
  let addL = slicerFor(b).sliceAt(z);
  if(!addL.length) return null;
  /* Above the floor the planter's own cavity is dropped. A single bead
     follows the skin; the ring between the inside face and the outside
     one is not something a nozzle can walk, and insetting it would
     give two passes where the wall wants one. In the floor the slice
     is kept as it comes, so a drain hole stays a hole. */
  if(wall) addL = G.outermost(addL);
  const cutL = [];
  for(const o of theSolids()){
    const ls = slicerFor(o).sliceAt(z);
    if(!ls.length) continue;
    const keep = G.outermost(ls);
    if(o.role === 'emboss') addL = addL.concat(keep);
    else for(const l of keep) cutL.push(l);
  }
  return { add: addL, cut: cutL };
}

/* ══════════════════════════════════════════════════════════════════
   THE DRAWING, AS A DISPLACEMENT OFF THE SKIN
   Everything that is not the planter moves the planter's surface: a
   solid stamp by as far as it stands proud of the skin or reaches
   into it, capped at the relief; a drawn curve by the depth set for
   strokes, eased off over the softening. Zero is the surface the
   file came with and positive is into it.

   One reading, built once and used twice - to put the nozzle
   somewhere, and to say what that surface is as a mesh - so the
   print and the STL cannot drift apart.
   ══════════════════════════════════════════════════════════════════ */
function makeRelief(){
  const SU = window.Surface;
  /* the solid drawings, with a caster each and the box it reaches */
  const tools = theSolids().map(o => ({
    role: o.role,
    cast: SU.levelCaster(o.mesh),
    min: o.mesh.min, max: o.mesh.max
  }));
  const hitBuf = [];
  const cap = Math.max(0, S.relief);
  /* How fast the wall may walk out from under itself. A step of
     one layer height across one layer is 45 degrees, which is about
     a bead this fat will carry; the default is therefore the
     layer, and anything less than that only blurs the drawing. */
  const rate = S.reliefStep > 0 ? S.reliefStep : S.layer;
  const soften = S.soften > 0 ? S.soften : BW()*0.5;

  /* ── the strokes ────────────────────────────────────────────────
     A drawn line is a line: it says where the engraving runs and
     nothing about how wide or how deep it should be, which are ours
     to set. So the wall steps by the stroke's depth wherever a
     point of it is within half a stroke of the line, easing off
     over the softening beyond that - the same rule PL1 draws by,
     only measured to a curve in space instead of to a stroke on a
     flat skin. Bucketed by height, because a point on a ring can
     only be reached by the segments at its own level. */
  const sw = Math.max(0.2, S.strokeW), sd = S.strokeD;
  const reach = sw*0.5 + soften;
  let bucketZ0 = 0, bucketH = 1, nBucket = 0, bags = null, SEG = null;
  {
    const segs = [];
    for(const o of theStrokes()){
      const dir = o.role === 'deboss' ? 1 : -1;
      for(let i=1;i<o.pts.length;i++){
        const a = o.pts[i-1], c = o.pts[i];
        if(Math.hypot(c[0]-a[0], c[1]-a[1], c[2]-a[2]) < 1e-6) continue;
        segs.push([a[0],a[1],a[2], c[0],c[1],c[2], dir]);
      }
    }
    if(segs.length){
      let z0 = Infinity, z1 = -Infinity;
      for(const g of segs){ z0 = Math.min(z0, g[2], g[5]); z1 = Math.max(z1, g[2], g[5]); }
      z0 -= reach; z1 += reach;
      bucketH = Math.max(reach*2, 4);
      nBucket = Math.max(1, Math.ceil((z1 - z0)/bucketH));
      bucketZ0 = z0; bags = Array.from({length:nBucket}, () => []); SEG = segs;
      segs.forEach((g, i) => {
        let k0 = Math.floor((Math.min(g[2],g[5]) - reach - z0)/bucketH);
        let k1 = Math.floor((Math.max(g[2],g[5]) + reach - z0)/bucketH);
        k0 = Math.max(0, k0); k1 = Math.min(nBucket-1, k1);
        for(let k=k0;k<=k1;k++) bags[k].push(i);
      });
    }
  }
  const smoothstep = (a, c, x) => {
    const t = Math.min(1, Math.max(0, (x-a)/((c-a) || 1e-9)));
    return t*t*(3 - 2*t);
  };
  function strokeShift(x, y, z){
    if(!SEG) return 0;
    const k = Math.floor((z - bucketZ0)/bucketH);
    if(k < 0 || k >= nBucket) return 0;
    const bag = bags[k];
    let din = 0, dout = 0;
    for(let i=0;i<bag.length;i++){
      const g = SEG[bag[i]];
      const ex = g[3]-g[0], ey = g[4]-g[1], ez = g[5]-g[2];
      let u = ((x-g[0])*ex + (y-g[1])*ey + (z-g[2])*ez)/((ex*ex+ey*ey+ez*ez) || 1e-12);
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const d = Math.hypot(x-(g[0]+ex*u), y-(g[1]+ey*u), z-(g[2]+ez*u));
      if(d > reach) continue;
      const f = 1 - smoothstep(sw*0.5, reach, d);
      if(g[6] > 0){ if(f > din) din = f; } else if(f > dout) dout = f;
    }
    return sd*(din - dout);
  }

  /* Where the skin goes at one point of one ring. Zero is the
     planter's own surface; positive is into it. */
  function skinShift(x, y, z, nx, ny){
    let out = strokeShift(x, y, z);
    for(const tl of tools){
      if(z < tl.min[2] - 1 || z > tl.max[2] + 1) continue;
      if(x < tl.min[0] - 1 || x > tl.max[0] + 1) continue;
      if(y < tl.min[1] - 1 || y > tl.max[1] + 1) continue;
      const hs = tl.cast(x, y, z, nx, ny, hitBuf);
      if(hs.length < 2) continue;
      /* the crossings pair off into the runs that are inside the
         solid; only the run the skin is standing in can move it */
      for(let i=0;i+1<hs.length;i+=2){
        const a = hs[i], c = hs[i+1];
        if(a > 1e-6 || c < -1e-6) continue;          // the skin is not in this run
        /* A stamp is not only the mark: most of its body is the
           backing behind the surface, and a deboss taken at face
           value would follow that backing forty millimetres into
           the pot. The relief is capped at what was asked for, in
           either direction. */
        if(tl.role === 'deboss'){ const v = Math.min(c, cap); if(v > out) out = v; }
        else { const v = Math.max(a, -cap); if(v < out) out = v; }
        break;
      }
    }
    return out;
  }
  return { skinShift, strokeShift, cap, rate, soften, solids: tools.length };
}

/* ══════════════════════════════════════════════════════════════════
   6 · THE TOOLPATH
   The floor is one concentric spiral worked out from the middle, each
   turn blended into the next so the radius grows smoothly instead of
   closing a circle and stepping out - which is what would leave a
   radial seam across the bottom. The last turn finishes half a bead
   inside the skin, which is exactly where the wall's own spiral
   begins, so the nozzle never lifts between the two and the bottom
   comes out watertight. Then one loop a layer all the way up, with Z
   ramped across each loop.
   ══════════════════════════════════════════════════════════════════ */
function buildPath(onDone, onStep){
  const b = theBase();
  if(!b){ onDone(null); return; }
  const layer = S.layer, half = BW()/2, gap = baseGap();
  const bh = baseH();
  const q = bounds();
  const field = G.makeField(q.x0, q.y0, q.x1, q.y1, S.cell);
  const nBase = Math.max(1, Math.round(S.baseLayers));
  const zTop = q.z1;
  const nWall = Math.max(0, Math.floor((zTop - bh)/layer + 1e-6));
  const path = [];
  let last = null, top = bh, dropped = 0, laid = 0, rimWarn = null;
  let stepUsed = baseGap(), shortBy = 0, gapFilled = 0, leftoverMM2 = 0, unfitMM2 = 0;
  let tweenOK = 0, inset = 0, axisMM = 0, lanes = 0, laneWide = 0, laneTight = 0, tweenErr = null
  let holeMax = 0;
  const aBead = beadArea();

  /* the region at one height, as a signed distance over the footprint.
     This is the boolean: the planter and everything embossed go into
     one buffer by non-zero winding, so nesting and overlap come out
     right on their own; everything debossed goes into the other; and
     the shape is the first less the second. */
  const fieldAt = (z, wall) => {
    const r = sliceAt(z, wall);
    if(!r) return null;
    field.begin();
    field.add(r.add);
    if(r.cut.length) field.sub(r.cut);
    field.solve();
    return field;
  };
  /* tol 0 keeps every point the contour came out with: a pass that is
     going to be turned into a centreline has to stay dense, because
     the centreline is binned along the contour's own points. */
  /* Every contour comes off the grid with the grid's staircase on it,
     so every contour is smoothed before anything else is done with
     it. tol 0 then keeps all the points, because a pass that is going
     to be turned into a centreline is binned along its own points. */
  const smoothN = Math.max(2, Math.round(S.cell > 0 ? 1.2/S.cell : 3));
  let round = 0;                       // set while the floor is being laid
  const insetLoops = (f, t, tol) => {
    const out = [];
    for(const l of f.iso(-t)){
      if(l.length < 6) continue;
      let s = G.smoothLoop(G.orient(l), smoothN);
      if(round > 0) s = G.smoothArc(s, round);
      if(tol) s = G.simplify(s, tol);
      if(G.loopLen(s) < Math.min(gap, BW())*0.8) continue;
      out.push(s);
    }
    return out;
  };
  /* A centreline is averaged out of bins, which leaves its own
     wobble; smooth that too, then thin to the points that carry the
     shape. */
  const thin = (l) => {
    const sm = G.smoothLoop(l, l.open ? smoothN : 1);
    const out = G.simplify(sm, 0.06);
    if(l.open) out.open = true;
    if(l.area) out.area = l.area;
    return out;
  };

  /* The spiral is resampled every half millimetre so the turns can
     be blended point for point, which is far finer than the file
     needs: a straight run wants two points, not two hundred. Thin
     each run back down once it is laid. Nothing is smoothed here -
     the contours were smoothed where they were made, and smoothing
     the laid path as well was quietly eating the last stretch of the
     outermost loop, which left a hole in the floor against the wall. */
  function thinFloor(from){
    if(path.length - from < 8) return;
    const out = [];
    let run = [];
    const flush = () => {
      if(run.length < 3){ out.push(...run); run = []; return; }
      const line = run.map((q, i) => { const a = [q.x, q.y]; a.i = i; return a; });
      for(const k of G.simplify(line, 0.05)) out.push(run[k.i]);
      run = [];
    };
    for(let i=from;i<path.length;i++){
      const q = path[i];
      if(q.travel){ flush(); out.push(q); continue; }
      run.push(q);
    }
    flush();
    path.length = from;
    for(const q of out) path.push(q);
  }


  /* ── the tween ───────────────────────────────────────────────────
     Insetting a contour over and over works when the shape is an
     offset of itself - a pill, a circle - and falls apart when it is
     not. The last inset of this planter is not a lane, it is an
     almond with a point on each end, and usually a second almond
     beside it where the floor was a hair deeper. No amount of
     filtering turns those into the clean line down the middle that
     the bottom wants.

     So the floor is not built by insetting at all. It is built
     between two curves that are each right on their own: the
     planter's own outline half a bead in, which is the exterior, and
     the shape's ridge, which is the idealised middle. Every point of
     the outline is tied to the point on that line nearest it, and
     every pass is laid somewhere along the tie.

     That makes the whole floor one parameter. u = 0 is the middle, u
     = 1 is the skin, and because u climbs with the travel rather
     than in steps, the spiral has no seam and no shear line across
     it anywhere - the whole thing is one smooth climb from the
     middle to the edge.

     The spacing is not constant, and is not meant to be: a tie that
     is 164 mm long and a tie that is 140 mm long are cut into the
     same number of passes, so the passes are a little closer
     together at one end than the other. That is the slack the shape
     needs to come out even, and the extrusion follows it - a point
     carries the lane it is actually in, not a nominal one.

     The first turn sits half a lane off the middle, so its two sides
     come out one lane apart and close on each other with nothing
     left over. That is CL1's rule, and it is why the middle of a CL1
     floor is a single clean line. */
  function tweenFloor(f, deep, cursor){
    const outer = insetLoops(f, half, 0);
    if(outer.length !== 1) return null;          // more than one island: not a tween
    const O0 = outer[0];
    if(O0.open) return null;
    const axis = G.ridge(f, O0, Math.max(gap, 2), half + gap, S.axisReach);
    if(!axis || axis.length < 2) return null;

    const K = Math.max(240, Math.min(4000, Math.round(G.loopLen(O0)/0.8)));
    /* ── where the climb starts ───────────────────────────────
       At the tip of the middle line, not wherever the nozzle
       happened to be. The climb begins ON the middle and is one
       lane off it by the time it comes round, so wherever it
       begins is a step of one lane in the slot - and begun
       anywhere but an end, that step lands halfway down the slot
       with an open hairline running off it, which is the thing you
       can see. Begun at the tip, the step is the cap: the slot is
       closed from one end to the other and the first pass runs the
       whole length of it. */
    const O = G.resampleLoop(O0, K, axis[0]);
    if(!O) return null;

    /* every point of the outline, tied to the nearest point of the
       middle. For a pill this is the perpendicular foot and the tween
       comes out as exact concentric offsets; for anything else it is
       the nearest thing to that. */
    const A = axis, M = A.length;
    const cumA = [0];
    for(let i=1;i<M;i++) cumA.push(cumA[i-1] + Math.hypot(A[i][0]-A[i-1][0], A[i][1]-A[i-1][1]));
    const len = cumA[M-1] || 1;
    const inx = new Float64Array(K), iny = new Float64Array(K);
    const dst = new Float64Array(K), arc = new Float64Array(K);
    for(let i=0;i<K;i++){
      const px = O[i][0], py = O[i][1];
      let bd = Infinity, bx = A[0][0], by = A[0][1], ba = 0;
      for(let j=1;j<M;j++){
        const ax = A[j-1][0], ay = A[j-1][1];
        const ex = A[j][0]-ax, ey = A[j][1]-ay;
        const ll = ex*ex + ey*ey;
        let t = ll > 1e-12 ? ((px-ax)*ex + (py-ay)*ey)/ll : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = ax + ex*t, qy = ay + ey*t;
        const d = (px-qx)*(px-qx) + (py-qy)*(py-qy);
        if(d < bd){ bd = d; bx = qx; by = qy; ba = cumA[j-1] + Math.sqrt(ll)*t; }
      }
      inx[i] = bx; iny[i] = by; dst[i] = Math.sqrt(bd); arc[i] = ba;
    }

    /* The ties must not cross, or the passes between them would.
       Walked once round the outline, the foot of the tie should run
       up the middle and back down it and do nothing else: one rise
       and one fall. More than that and the shape is not something
       this can tween - hand it back and let the insets have it. */
    /* Counting direction changes is too brittle to decide that with -
       the feet jitter by a fraction of a millimetre all the way
       round and every jitter reads as a reversal. Total variation
       says the same thing and does not care: a foot that runs up the
       middle once and back down once travels exactly twice the
       middle's length, whatever it does in between. */
    let tv = 0;
    for(let i=0;i<K;i++) tv += Math.abs(arc[(i+1)%K] - arc[i]);
    if(tv > len*2.6) return null;

    /* ── where the passes go ──────────────────────────────────
       The middle is not a line, it is a slot: the two sides of the
       innermost pass, half a bead off the axis on each side, so they
       come out exactly a nozzle apart and the bead each of them lays
       meets the other on the axis itself. That is the smallest thing
       a nozzle this wide can close a middle with, and it is where
       the spacing comes from - the nozzle, not a guess.

       From that slot out to the skin is the only distance left to
       divide. It is a different distance on every tie, so it is cut
       into the same number of lanes rather than lanes of the same
       size: the passes run a little closer together where the shape
       is narrower, which is the slack that lets a tween between two
       curves that are not offsets of each other come out even. */
    /* ── the waist ────────────────────────────────────────────
       The slot is a bead wide at its tips and pinched to a layer
       through its middle third, so the two beads that make it come
       together there instead of standing a bead apart. A floor is
       at its floppiest in the middle, furthest from the wall on
       every side, and that is where the extra material goes.

       Eased in over the sixth either side of the middle third, so
       it is an hourglass rather than a step: the passes that orbit
       it follow its shape, and a step in the slot would be a step
       in all of them. */
    const waist = Math.min(half, S.layer*0.5);
    /* the tips stand a bead plus the hole gap off the axis, so the
       two beads there are holeGap of clear floor apart and the ends
       of the slot drain; the waist is unchanged and still closes */
    const tipOff = (BW() + Math.max(0, S.holeGap))*0.5;
    const off = new Float64Array(K);
    for(let i=0;i<K;i++){
      const s = len > 1e-9 ? arc[i]/len : 0.5;   // where along the middle line
      const t = Math.min(1, Math.abs(s - 0.5)*2); // 0 at the waist, 1 at the tips
      const u = t <= 1/3 ? 0 : t >= 2/3 ? 1 : (t - 1/3)*3;
      off[i] = waist + (tipOff - waist)*(u*u*(3 - 2*u));
    }

    let maxD = 0, minD = Infinity;
    for(let i=0;i<K;i++){
      const d = dst[i] - off[i];
      if(d > maxD) maxD = d;
      if(d < minD) minD = d;
    }
    if(!(maxD > gap*0.5)) return null;
    if(minD < -half*0.5) return null;            // the skin crosses the middle
    const n = Math.max(1, Math.ceil(maxD/gap - 1e-9));
    stepUsed = maxD/n;

    /* the slot: every tie walked back from the skin to its own
       offset off the axis */
    const sx = new Float64Array(K), sy = new Float64Array(K), ln = new Float64Array(K);
    const tx = new Float64Array(K), ty = new Float64Array(K);   // the tie, as a direction
    for(let i=0;i<K;i++){
      const d = dst[i] || 1e-9;
      const ux = (O[i][0]-inx[i])/d, uy = (O[i][1]-iny[i])/d;
      tx[i] = ux; ty[i] = uy;
      sx[i] = inx[i] + ux*off[i]; sy[i] = iny[i] + uy*off[i];
      ln[i] = Math.max(0, dst[i] - off[i])/n;    // this tie's lane
    }

    /* ── the drain ───────────────────────────────────────────────
       One pass, three in from the edge, weaving in and out along
       its own tie as it goes round. Where it leans out it pulls
       away from the pass outside it and the two stop touching -
       that gap is a hole through a one-layer floor, which is
       drainage; where it leans in it does the same on the other
       side, half a wavelength along. So one sine gives a row of
       pockets all the way round the perimeter, alternating sides,
       and the floor loses none of its passes to get them.

       Whole cycles only, so the weave closes on itself where the
       turn does and the spiral stays continuous. */
    const drainOn = S.wobble && S.holeGap > 0;
    /* six passes in from the edge, so the outermost five and the
       lap that follows them are never touched: the edge of the
       floor stays exactly the edge the outline drew. */
    const drainK = Math.max(0, n - 6);
    const drainIn  = Math.max(1, Math.min(12, drainK + 1));   // passes it fades over, inward
    /* and outward: 1 means the drain pass is the outermost one that
       weaves at all. It has to be, for the parting to survive - the
       pocket IS the drain pass pulling away from the pass outside
       it, so anything that leans with it closes the pocket by the
       same amount it leans. Tweened outward over three, the parting
       went from 5.0mm of clear floor to 1.5. They are the same
       degree of freedom, and the parting wins. The edge is kept
       clean by distance instead: six passes in, so the outermost
       five and the lap after them never move. */
    const drainOut = 1;
    const drainCyc = Math.max(2, Math.round(G.loopLen(O0)/Math.max(BW()*36, 1)));

    const pts = [], areas = [];
    for(let k=0;k<n;k++) for(let i=0;i<K;i++){
      /* The last turn used to climb all the way onto the outermost
         loop, meeting it at nothing, and the two then ran together
         for the length of the closing ramp. Held a millimetre short
         of it instead: the loop is still walked whole, the spiral
         still ends beside it, and no two passes anywhere in the
         floor come closer than that. */
      /* held back along the tie, and the tie is not quite the
         shortest way between two passes - where the ties fan at a
         corner the two curves come a little closer than their tie
         separation says. A quarter again of headroom covers the
         difference and the measured closest approach clears the
         millimetre. */
      const vCap = dst[i] > 1e-6 ? 1 - S.minGap*1.25/dst[i] : 1;
      const v = Math.min((k + i/K)/n, vCap);
      let qx = sx[i] + (O[i][0]-sx[i])*v, qy = sy[i] + (O[i][1]-sy[i])*v;
      if(drainOn && k > drainK - drainIn && k < drainK + drainOut){
        /* Spread over six passes going inwards rather than landing
           on one. The pocket is the gap between the drain pass and
           the pass outside it, which does not weave, and that stays
           full size; behind it the weave leans the same way and
           fades out, so no two neighbours shift much against each
           other and the shove that pays for the pocket is shared.

           It opens out as it goes in - widened toward the middle by
           `drainWiden` - and still returns to nothing by the sixth,
           so there is no step at the far end of it. Twelve is as far
           as it goes: carried all the way to the centre it swamps the
           slot, which is a 2.5mm feature and cannot take a 6mm
           wave. */
        const j = drainK - k;                       // + inward, - outward
        /* how far this pass has to lean to leave holeGap of clear
           floor against the one outside it, on this tie, with this
           tie's lane - so every pocket opens the same amount
           whatever the lane does */
        const need = Math.max(0, S.holeGap + BW() - ln[i]);
        const grow = j >= 0 ? need + S.drainWiden*(j/Math.max(1, drainIn-1)) : need;
        const fade = j >= 0 ? 1 - j/drainIn : 1 + j/drainOut;
        /* A pass can only lean as far as the lane it is in, less the
           gap it must keep: lean further and it crosses the pass it
           was leaning away from. So the hole a weave can open has a
           ceiling, 2*lane - bead - minGap, and asking for more than
           that gets the most the lane allows rather than an overlap.
           The panel says what that ceiling is on this floor. */
        const room = Math.max(0, ln[i] - S.minGap);
        let wob = Math.sin(2*Math.PI*drainCyc*(i/K))*grow*Math.max(0, fade);
        wob = Math.max(-room, Math.min(room, wob));
        qx += tx[i]*wob; qy += ty[i]*wob;
      }
      pts.push([qx, qy]);
      /* the innermost pass is alone over the whole half-bead between
         it and the axis, so it carries that as well as its own lane;
         the last turn closes onto the outermost loop over its own
         length, so the lane it is alone in narrows as it goes */
      let w = ln[i];
      if(k === 0){
        const t = i/K;
        w = (off[i] + ln[i]*0.5)*(1-t) + ln[i]*t;
      } else if(k === n-1){
        w = ln[i]*(1 - (i/K)*0.5);
      }
      /* a bead will only hold so much: past that the lane is wider
         than the nozzle can fill and the floor is meant to come out
         open, not piled into a ridge */
      areas.push(Math.min(w*S.layer, laneCap()));
    }
    /* and the outermost loop whole, because its bead has to reach the
       skin the whole way round and a turn that climbs onto it only
       arrives there at one point */
    for(let i=0;i<=K;i++){
      const j = i % K, t = i/K;
      pts.push([O[j][0], O[j][1]]);
      /* it starts where the last turn landed on it, with nothing
         between them, and opens to half a lane clear by the time it
         comes round - so that is the material it carries, on top of the
         half bead it owns out to the skin */
      areas.push(Math.min((half + ln[j]*0.5*t)*S.layer, laneCap()));
    }
    /* the biggest hole this floor's tightest lane can open */
    let holeMax = Infinity;
    for(let i=0;i<K;i++) holeMax = Math.min(holeMax, 2*ln[i] - BW() - S.minGap);
    return { pts, areas, axis, n, maxD, minD, holeMax: Math.max(0, holeMax) };
  }

  /* ── the floor ───────────────────────────────────────────────────
     Each floor layer is laid as its own spiral, and they run
     alternately in and out so the end of one is where the next
     begins. */
  function floorLayer(li){
    const from = path.length;
    const z = (li + 0.5)*layer;
    const outline = sliceAt(z, false);
    const f = fieldAt(z, false);
    if(!f) return;
    const zTo = (li + 1)*layer;

    /* ── the loops ───────────────────────────────────────────────
       Concentric offsets of the floor's own outline, half a bead in
       and then a spacing at a time, which is how a slicer lays a
       solid bottom. They are allowed to run out on their own: no
       splinter is straightened into a centreline, no pill is
       invented for the middle. Whatever the loops cannot reach is
       dealt with afterwards, the way a slicer deals with it - one
       bead down the middle of each leftover strip, widened to fit.

       The spacing is still divided down so a whole number of them
       spans the depth, which keeps the leftovers small and even. */
    const deep = f.deepest();
    const order = ((nBase - 1 - li) % 2 === 0) ? -1 : 1;

    /* The tween is the floor. The insets below are the fallback, for
       a shape whose outline cannot be tied to a single middle - a
       footprint that comes in two pieces, a ring, anything where the
       ties would cross. */
    round = Math.max(0, S.baseCorner);
    /* A throw in here used to take the whole slice with it - the
       chunked build has no handler, so the floor died and the piece
       never finished. The insets are a complete method on their own;
       fall back to them and say so rather than producing nothing. */
    let tw = null;
    try { tw = tweenFloor(f, deep, last); }
    catch(err){ console.error('tween floor:', err); tweenErr = err.message; }
    round = 0;
    let pts = null, areas = null;
    if(tw){
      pts = tw.pts; areas = tw.areas;
      tweenOK++; axisMM = G.loopLen(tw.axis); lanes = tw.n; holeMax = tw.holeMax;
      laneWide = tw.maxD/tw.n; laneTight = tw.minD/tw.n;
    } else {
      inset++;
    const span = Math.max(0, deep - half);
    const nPass = Math.max(1, Math.ceil(span/gap - 1e-9));
    const step = span/nPass;
    stepUsed = step;
    const aLane = Math.min(step*S.layer, laneCap());
    round = Math.max(0, S.baseCorner);
    /* A loop is a pass only if there is room to walk round it. Inset
       to the very bottom of the trough and the two sides of the
       offset have met: what comes back is a splinter, an almond a
       fraction of a millimetre across, and laying it walks the
       nozzle out along it and straight back over itself. That is
       what was making the crossing slivers down the middle of the
       floor, and no slicer lays them.

       So the climb stops a spacing short of the bottom. The last
       pass that does get laid is one spacing off the middle, and a
       spacing is at most half a bead, so the two sides of it still
       meet in the middle with room to spare - which is why nothing
       has to be put down the centre to close it.

       The same test is applied loop by loop, because a shape can
       narrow to nothing somewhere else long before its deepest
       point: 2*area/perimeter is half the width of a long thin
       region, so a loop whose region is thinner than half a spacing
       is a splinter wherever it turns up. */
    const rings = [];
    const walkable = l => {
      const p = G.loopLen(l);
      if(p < BW()) return false;                 // shorter than a bead
      return 2*G.polyArea(l)/p >= step*0.4;      // and wide enough to walk round
    };
    for(let k=0;k<=nPass;k++){
      const want = half + step*k;
      if(rings.length && want > deep - step*0.5) break;
      /* the one exception: a floor narrower than a bead never gets
         to half a bead in, and one pass down what there is of it is
         better than none */
      const t = Math.min(want, Math.max(0.2, deep - 0.2));
      const ls = insetLoops(f, t, 0);
      if(!ls.length) break;
      const keep = ls.filter(walkable).map(thin);
      if(!keep.length) break;
      rings.push(keep.sort((a, c) => G.loopLen(c) - G.loopLen(a)));
    }
    round = 0;
    if(!rings.length) return;

    /* Out from the middle, or back in, alternately - so the end of
       one layer is where the next begins. */
    const seq = order < 0 ? rings.slice().reverse() : rings;
    const turnPts = l => Math.max(72, Math.min(1400, Math.round(G.loopLen(l)/0.6)));

    /* ── the spiral ──────────────────────────────────────────────
       Worked out before anything is written down, because the gaps
       can only be measured against what is actually going to be
       laid.

       A turn is its loop, walked whole, and then a short ramp at the
       end of it that carries the nozzle out onto the next loop. The
       step out used to be spread over the whole revolution, which
       sounds smoother and is worse: a turn that is drifting outwards
       the entire way round is a spacing from its neighbour only
       because its neighbour is drifting with it, and the moment one
       of them stops drifting - which is what the outermost loop
       does, being a closed loop - the gap between them opens from
       one spacing to two. That is the wide band round the edge of
       the floor.

       Ramped over a short arc instead, every turn sits at its own
       constant offset for all but the last few centimetres, so the
       spacing is the spacing everywhere, and the ramps stack
       radially without crowding because each one is the same shape a
       spacing further out.

       The outermost loop is still walked whole: its bead has to
       reach the skin the whole way round, and a turn that ramps onto
       it only arrives there at one point. Only the ramp that feeds
       it has a loop beside it that is not ramping too, so only that
       ramp is closing on its neighbour - and it carries less material as
       it closes, in proportion to the lane it still has.

       The innermost end is left to the gap fill, which is where a
       slicer leaves it: it measures what the beads actually covered
       and lays one bead of the right width into what is left. */
    const L = seq.length;
    /* How far the nozzle travels while it steps one spacing out. The
       ramps of every turn sit over each other, which is what keeps
       the spacing even through them, so together they read as one
       shear line across the floor: the spiral's seam, and the price
       of the floor being a single path. Long enough and it is a few
       degrees off straight and you have to look for it. */
    const ramp = Math.max(BW()*6, step*12);
    /* Built as a function of where the nozzle already is, because
       every turn is seamed to the end of the one before it and the
       first turn to whatever came before the spiral. That is not
       known until the gap fill has been worked out, and the gap fill
       cannot be worked out until the spiral exists - so it is built
       twice. The second build is only resampling; it costs nothing
       and it is what makes the floor a single unbroken path. */
    const buildSpiral = (cursor0) => {
      const runs = [];
      let cursor = cursor0;
      for(let r=0;r<L;r++){
        const here = seq[r], next = seq[r+1] || null;
        if(r < L-1 && here.length === 1 && !here[0].open &&
           next && next.length === 1 && !next[0].open){
          const n = turnPts(here[0]);
          const Aa = G.resampleLoop(here[0], n, cursor);
          const Bb = Aa && G.resampleLoop(next[0], n, Aa[0]);
          if(Aa && Bb){
            const len = Math.max(G.loopLen(here[0]), 1e-6);
            /* the ramp, in points - never more than half the turn */
            const m = Math.max(2, Math.min(n-1, Math.round(n*Math.min(0.5, ramp/len))));
            /* the ramp into the outermost loop is the one case where
               the neighbour is standing still: its lane narrows as it
               closes, so its extrusion does too */
            const closing = (r === L-2);
            const pts = [Aa[0]], areas = [aLane];
            for(let i=1;i<=n;i++){
              const u = (i - (n-m))/m;
              const s = u <= 0 ? 0 : u >= 1 ? 1 : u*u*(3 - 2*u);
              const a = i < n ? Aa[i] : Aa[0], c = i < n ? Bb[i] : Bb[0];
              pts.push([a[0] + (c[0]-a[0])*s, a[1] + (c[1]-a[1])*s]);
              areas.push(closing ? aLane*(2 - s)/2 : aLane);
            }
            runs.push({ pts, areas });
            cursor = pts[pts.length-1];
            continue;
          }
        }
        for(const raw of here){
          const l = raw.open ? G.startAtEnd(raw, cursor) : G.startAt(raw, cursor);
          runs.push({ pts: l.map(q => [q[0], q[1]]), area: aLane });
          cursor = l[l.length-1];
        }
      }
      return runs;
    };
    const runs = buildSpiral(last);
      if(!runs.length) return;
      pts = []; areas = [];
      for(const r of runs) r.pts.forEach((q, i) => { pts.push(q); areas.push(r.areas ? r.areas[i] : r.area); });
    }

    /* Laid as one run: the climb is continuous by construction, so
       the whole floor is a single line. */
    {
      if(!pts || !pts.length) return;
      /* a floor that is not the last one ends where the next begins */
      if(order > 0){ pts = pts.slice().reverse(); areas = areas.slice().reverse(); }
      const jump = last ? Math.hypot(pts[0][0]-last[0], pts[0][1]-last[1]) : 0;
      path.push({ x:pts[0][0], y:pts[0][1], z:zTo, a:areas[0],
                  travel: !last ? true : jump > gap*1.8 });
      for(let i=1;i<pts.length;i++)
        path.push({ x:pts[i][0], y:pts[i][1], z:zTo, a:areas[i], travel:false });
      last = [pts[pts.length-1][0], pts[pts.length-1][1]];
    }
    thinFloor(from);

    /* ── the leftovers ───────────────────────────────────────────
       Concentric loops never quite cover a shape: there is always a
       sliver left where the offsets ran out. A slicer either lays an
       extra bead into it or, when it is narrow, simply pushes more
       material through the bead already running alongside and lets it
       spread - and that second way is the one that leaves no extra
       path to overlap anything.

       So: measure what the beads actually missed, and hand every
       square millimetre of it to the nearest bead as extra material.
       Nothing is added to the path; some of it just comes out
       fatter. A bead will only take so much, so anything that will
       not fit is counted and said in the header rather than
       quietly dropped. */
    /* Only when the floor was meant to close. Asked for passes wider
       apart than a bead, the gap between them IS the floor that was
       asked for - handing it to the beads either side would swell
       every one of them to the ceiling trying to fill a floor that is
       open on purpose, and then report most of it as unfilled. */
    if(path.length - from > 8 && baseGap() <= gapCap()){
      const n0 = path.length - from;
      const polys = [[]];
      for(let i=from;i<path.length;i++){
        if(path[i].travel && polys[polys.length-1].length) polys.push([]);
        polys[polys.length-1].push([path[i].x, path[i].y]);
      }
      f.gapsAfter(polys.filter(p => p.length > 1), BW()*0.5 - S.cell*0.5);
      /* the laid points, in a grid, so a leftover cell can find the
         bead nearest it */
      const gc = Math.max(BW(), 6);
      const bag = new Map();
      const key = (x, y) => Math.floor(y/gc)*100000 + Math.floor(x/gc);
      for(let i=from;i<path.length;i++){
        const k = key(path[i].x, path[i].y);
        if(!bag.has(k)) bag.set(k, []);
        bag.get(k).push(i);
      }
      const extra = new Float64Array(n0);
      const cellA = f.cell*f.cell;
      let orphan = 0, taken = 0;
      for(let j=0;j<f.ny;j++) for(let i=0;i<f.nx;i++){
        if(f.cov[j*f.nx+i] < 0.5) continue;
        const x = f.xAt(i), y = f.yAt(j);
        let bi = -1, bd = Infinity;
        const ci = Math.floor(x/gc), cj = Math.floor(y/gc);
        for(let dj=-1;dj<=1;dj++) for(let di=-1;di<=1;di++){
          const arr = bag.get((cj+dj)*100000 + (ci+di));
          if(!arr) continue;
          for(const t of arr){
            const d = Math.hypot(path[t].x-x, path[t].y-y);
            if(d < bd){ bd = d; bi = t; }
          }
        }
        if(bi < 0){ orphan += cellA; continue; }
        extra[bi-from] += cellA*S.layer;
        taken += cellA;
      }
      /* spread each point's share over the length of bead it owns */
      const capA = aBead*1.6;
      let unfit = 0;
      for(let i=from+1;i<path.length;i++){
        const e = extra[i-from];
        if(!e) continue;
        const run = Math.hypot(path[i].x-path[i-1].x, path[i].y-path[i-1].y);
        if(run < 1e-6) continue;
        const want = path[i].a + e/run;
        if(want > capA){ unfit += (want - capA)*run/S.layer; path[i].a = capA; }
        else path[i].a = want;
      }
      gapFilled += taken > 0 ? 1 : 0;
      leftoverMM2 += taken;
      unfitMM2 += unfit + orphan;
    }

    if(path.length) last = [path[path.length-1].x, path[path.length-1].y];
    top = zTo;
  }

  /* ── the wall, planar ────────────────────────────────────────────
     The fallback, for a base that is a closed solid with no rim to
     follow: one flat loop a layer, Z ramped across it. */
  function wallLayer(n){
    const zMid = bh + (n + 0.5)*layer;
    const f = fieldAt(zMid, true);
    if(!f) return false;
    const ls = insetLoops(f, half, 0.08).sort((a, c) => G.loopLen(c) - G.loopLen(a));
    if(!ls.length) return false;
    if(ls.length > 1) dropped += ls.length - 1;
    const l = G.startAt(ls[0], last);
    const totalLen = G.loopLen(l);
    if(totalLen < BW()) return false;
    const zA = bh + n*layer, zB = zA + layer;
    if(!path.length) path.push({ x:l[0][0], y:l[0][1], z:zA, a:aBead, travel:true });
    else path[path.length-1].z = zA;
    let run = 0;
    for(let i=1;i<l.length;i++){
      run += Math.hypot(l[i][0]-l[i-1][0], l[i][1]-l[i-1][1]);
      path.push({ x:l[i][0], y:l[i][1], z:zA + (zB-zA)*(run/totalLen), a:aBead, travel:false });
    }
    last = [l[l.length-1][0], l[l.length-1][1]];
    top = zB; laid++;
    return true;
  }

  /* ── the wall, following the rim ─────────────────────────────────
     The rings are isolines of a field laid over the shell itself, so
     every one of them is a whole closed curve however the rim rises
     and falls, and the last of them is the rim. The drawing is read
     along a level line out of each point: how far in a debossed solid
     reaches from where the skin was, how far out an embossed one
     stands. That is the boolean, taken where it is needed. */
  function nonplanarWall(){
    const SU = window.Surface;
    const bl = SU.boundaryLoops(b.mesh);
    if(bl.length < 2) return false;
    const bottom = bl[0], rim = bl[bl.length-1];
    if(rim.meanZ - bottom.meanZ < layer*2) return false;
    /* The wall follows the rim; the floor does not follow anything -
       it is laid flat on the plate. That is right when the bottom
       edge is flat, which is what a planter's is, and wrong when it
       is not, so say so rather than quietly printing it level. */
    if(bottom.zMax - bottom.zMin > layer) rimWarn =
      'the bottom edge is not flat (' + Math.round(bottom.zMin) + '-' +
      Math.round(bottom.zMax) + ' mm) - the floor is still laid level';
    const fld = SU.heightField(b.mesh, bottom.verts, rim.verts);
    const { triMin, triMax } = SU.triRange(b.mesh, fld.h);
    const revs = Math.max(2, Math.round(fld.meanLen/layer));

    /* Where the floor leaves off. The first ring has to clear it all
       the way round, or the wall would start under its own bottom. */
    const EPS = 0.002;
    const ringMinZ = t => {
      const r = SU.ringAt(b.mesh, fld.h, t, triMin, triMax);
      if(!r) return null;
      let z = Infinity;
      for(const p of r) if(p[2] < z) z = p[2];
      return { r, z };
    };
    let t0 = EPS;
    for(let k=0;k<=revs;k++){
      const t = EPS + (1 - 2*EPS)*(k/revs);
      const q = ringMinZ(t);
      if(q && q.z >= bh - 1e-6){ t0 = t; break; }
    }
    const K = Math.max(2, Math.round(revs*(1 - t0)));
    /* enough points that the facets of the import are not the limit */
    const probe = SU.ringAt(b.mesh, fld.h, (t0 + 1)/2, triMin, triMax);
    const per = probe ? SU.ringLen3(probe) : 1000;
    const N = Math.max(180, Math.min(3000, Math.round(per/1.2)));

    /* the drawing, read as a displacement off the skin. The same
       reading the mesh export uses, so the two cannot drift apart. */
    const R = makeRelief();
    const skinShift = R.skinShift, rate = R.rate, soften = R.soften;
    const arcStep = per/N;                           // mm a point, round a ring
    /* A stroke's own falloff is already smooth, so it is not blurred
       a second time round the ring; a solid read off its tessellation
       is not, and is. */
    const blendPts = R.solids ? Math.max(1, Math.round(soften/Math.max(arcStep, 1e-6))) : 0;

    /* Build the rings, each started where the last one ended so the
       spiral has one seam and no travel. */
    /* Where the rim dips, the wall under it is shorter, and the same
       number of turns is squeezed into less height: by the top the
       rings on the low side are a fraction of a layer apart and the
       nozzle would be ploughing through what it just laid. So the
       climb stops as soon as the closest the next ring comes to the
       last one anywhere round it falls under what a bead can take.
       The print finishes a little below the rim on the low side,
       which is the right way to be wrong. */
    const floorPitch = S.minPitch > 0 ? S.minPitch : layer*0.5;
    let stoppedShort = 0;

    const rings = [];
    let seam = last ? [last[0], last[1], bh] : null, prevShift = null;
    for(let k=0;k<=K;k++){
      const t = t0 + (1 - EPS - t0)*(k/K);
      let r = SU.ringAt(b.mesh, fld.h, t, triMin, triMax);
      if(!r) continue;
      r = SU.orientRing(r);
      let pts = SU.sampleRing(r, N, seam);
      if(!pts) continue;
      pts = SU.smoothRing(pts, 2);
      /* step each point off the skin: half a bead in, and as much
         again as the drawing says */
      const shift = new Float64Array(N), nX = new Float64Array(N), nY = new Float64Array(N);
      for(let i=0;i<N;i++){
        const p = pts[i], q = pts[(i+1)%N], o = pts[(i-1+N)%N];
        let tx = q[0]-o[0], ty = q[1]-o[1];
        const tl = Math.hypot(tx, ty) || 1;
        tx /= tl; ty /= tl;
        nX[i] = -ty; nY[i] = tx;                       // inward: the ring runs anticlockwise
        shift[i] = skinShift(p[0], p[1], p[2], nX[i], nY[i]);
      }
      /* A stamp has a hard edge and the nozzle does not. Read straight
         off the solid the relief steps its full depth between one
         point and the next, which is a corner no bead this fat can
         turn - and what comes out is a row of spikes rather than the
         mark. So the step is carried over about half a bead of travel,
         which is what the melt would do to it anyway. */
      if(blendPts > 0){
        const sm = new Float64Array(N);
        for(let pass=0; pass<2; pass++){
          const src = pass ? sm.slice() : shift;
          let acc = 0;
          for(let k=-blendPts;k<=blendPts;k++) acc += src[((k%N)+N)%N];
          const w = 2*blendPts + 1;
          for(let i=0;i<N;i++){
            sm[i] = acc/w;
            acc += src[(i+blendPts+1)%N] - src[(i-blendPts+N)%N];
          }
        }
        shift.set(sm);
      }
      /* A relief that arrives all at once is an overhang, and a bead
         does not do overhangs: the step from the layer below is held
         to what a bead this wide can carry out over itself. */
      if(prevShift) for(let i=0;i<N;i++){
        const d0 = prevShift[i];
        if(shift[i] > d0 + rate) shift[i] = d0 + rate;
        else if(shift[i] < d0 - rate) shift[i] = d0 - rate;
      }
      const outPts = new Array(N);
      for(let i=0;i<N;i++){
        const p = pts[i], off = half + shift[i];
        outPts[i] = [p[0] + nX[i]*off, p[1] + nY[i]*off, p[2]];
      }
      /* ── how close the turns are getting ──────────────────────
         Measured through space, not down the Z axis. The two are
         the same on a wall that stands up and wildly different on
         one that flares: a rim that opens out is nearly horizontal
         there, so two turns a full layer apart along the surface
         are a fraction of that apart in height. Read as a Z gap
         they look like they are about to plough each other; they
         are in fact lying side by side, which is the whole point of
         following the shell instead of cutting flat through it.
         Reading Z alone stopped this vase 311mm under its own rim
         for turns that were 2.5mm apart in space.

         And judged on the first percentile rather than the single
         closest pair, because one point of fourteen hundred coming
         a hair under is noise in the tessellation, not a wall about
         to be ploughed. */
      if(rings.length){
        const prev = rings[rings.length-1];
        const ds = new Float64Array(N);
        for(let i=0;i<N;i++)
          ds[i] = Math.hypot(outPts[i][0]-prev[i][0], outPts[i][1]-prev[i][1], outPts[i][2]-prev[i][2]);
        ds.sort();
        if(ds[Math.floor(N*0.01)] < floorPitch){ stoppedShort = K - k + 1; break; }
      }
      rings.push(outPts);
      prevShift = shift;
      seam = outPts[0];
    }
    if(rings.length < 2) return false;

    /* and climb through them: one turn blends from the ring it starts
       on to the ring outside it, so the spiral never closes on itself
       and there is no seam anywhere up the wall */
    for(let k=0;k<rings.length-1;k++){
      const Aa = rings[k], Bb = rings[k+1];
      if(k === 0){
        const jump = last ? Math.hypot(Aa[0][0]-last[0], Aa[0][1]-last[1]) : 0;
        if(!last) path.push({ x:Aa[0][0], y:Aa[0][1], z:Aa[0][2], a:aBead, travel:true });
        else if(jump > BW()*1.5) path.push({ x:Aa[0][0], y:Aa[0][1], z:Aa[0][2], a:aBead, travel:true });
        else { const e = path[path.length-1]; e.z = Aa[0][2]; }
      }
      for(let i=1;i<=N;i++){
        const f = i/N, j = i % N;
        const p = Aa[j], q = Bb[j];
        const x = p[0] + (q[0]-p[0])*f, y = p[1] + (q[1]-p[1])*f, z = p[2] + (q[2]-p[2])*f;
        /* the bead carries the layer it actually has here, which on a
           rim that rises and falls is not the same all the way round */
        const pitch = Math.max(0.2, Math.abs(q[2] - p[2]));
        path.push({ x, y, z, a: lineArea(BW(), pitch), travel:false });
        if(z > top) top = z;
      }
      last = [path[path.length-1].x, path[path.length-1].y];
    }
    /* The spiral's last turn lands ON the rim ring, but only at one
       point of it, and it is tempting to walk that ring right round
       so the high side of the wave gets a top bead too. Don't. A
       spiral has already climbed to the rim gradually all the way
       round; a full lap on top of it starts a layer clear and closes
       to nothing by the end of the turn, and the last third of it is
       the nozzle ploughing through the bead it has just laid. Better
       to finish where the climb finishes and leave the rim a turn
       short of the drawn edge on every side but one. */
    laid = rings.length - 1;
    npRings = rings.length;
    if(stoppedShort){
      let hi = -Infinity;
      for(const p of rim.verts) hi = Math.max(hi, b.mesh.pos[p*3+2]);
      shortBy = Math.max(0, hi - top);
    }
    return true;
  }

  /* Chunked, so the plate stays alive while a big one is worked out.
     FLOOR a layer at a time, then RINGS in one go - they have to be
     built in order for the seam to carry from one to the next - and
     PLANAR only if the base turned out to have no rim to follow. */
  const FLOOR = 0, RINGS = 1, FLAT = 2, DONE = 3;
  let li = 0, wi = 0, phase = FLOOR, npRings = 0, npUsed = false;
  const total = nBase + nWall;
  function step(){
    const t0 = performance.now();
    while(performance.now() - t0 < 60 && phase !== DONE){
      if(phase === FLOOR){
        if(li >= nBase) phase = RINGS;
        else floorLayer(li++);
      } else if(phase === RINGS){
        npUsed = nonplanarWall();
        phase = npUsed ? DONE : FLAT;
        break;                       // the rings are one long step; come back for air
      } else {
        if(wi >= nWall + 8 || !wallLayer(wi++)) phase = DONE;
      }
    }
    if(onStep) onStep(phase === DONE ? 1 : Math.min(0.98, (li + wi)/Math.max(total, 1)));
    if(phase !== DONE) return setTimeout(step, 0);
    if(path.length < 8) return onDone(null);
    /* Done as one pass over the finished path rather than at every
       place a Z is written, so the floor, both walls and the leftover
       beads cannot drift apart from each other. */
    const lift = zLift();
    if(lift !== 0){ for(const q of path) q.z += lift; top += lift; }
    onDone({ path, top, step:stepUsed, pass:stepUsed*S.layer, dropped, rings: npRings, warn: rimWarn,
             shortBy, gapFilled, leftoverMM2, unfitMM2,
             tweenOK, inset, axisMM, lanes, laneWide, laneTight, tweenErr, holeMax,
             nonplanar: npUsed, nBase, nWall: laid });
  }
  step();
}

let sliceTimer = 0;
function sliceSoon(){
  clearTimeout(sliceTimer);
  sliceTimer = setTimeout(slice, 120);
}
function slice(){
  const b = theBase();
  if(!b){ S.path = null; uploadLines(); uploadBeads(); sync(); return; }
  if(S.slicing) return;
  S.slicing = true;
  say('Slicing…', true);
  buildPath(res => {
    S.slicing = false;
    S.path = res;
    recut();
    uploadLines(); uploadBeads(); buildPanel(); sync();
    if(!res) say('Nothing to slice at these settings', true);
    else say(res.path.length.toLocaleString() + ' moves, ' + Math.round(res.top) + ' mm tall');
  }, p => { say('Slicing ' + Math.round(p*100) + '%', true); });
}

/* ══════════════════════════════════════════════════════════════════
   7 · G-CODE
   Centred on the bed, because a sketch is drawn wherever the person
   was standing and the machine works around one point.
   ══════════════════════════════════════════════════════════════════ */
function gcode(){
  const tp = S.path;
  if(!tp) return null;
  const b = theBase();
  let x0=Infinity,x1=-Infinity,y0=Infinity,y1=-Infinity;
  for(const p of tp.path){
    if(p.x < x0) x0 = p.x; if(p.x > x1) x1 = p.x;
    if(p.y < y0) y0 = p.y; if(p.y > y1) y1 = p.y;
  }
  const cx = (x0+x1)/2, cy = (y0+y1)/2;
  const PX = p => GC.originX + (p.x - cx), PY = p => GC.originY + (p.y - cy);
  const area = beadArea(), aBase = baseArea(), F = printFeed(), fScale = flowScale();
  const flat = S.flow > 0;
  const bTop = baseH() + zLift() + 1e-9;
  const w = x1-x0, d = y1-y0, h = tp.top;
  const L = [];
  const hms = t => Math.floor(t/3600)+'h '+Math.floor(t%3600/60)+'m '+Math.round(t%60)+'s';

  let total0 = 0, hops0 = 0, q = null;
  for(const p of tp.path){
    if(p.travel){ hops0++; q = p; continue; }
    if(q) total0 += Math.hypot(p.x-q.x, p.y-q.y, p.z-q.z);
    q = p;
  }
  const travelF = Math.max(60, Math.round(GC.travelSpeed*60));
  const zF = Math.max(60, Math.round(GC.zSpeed*60));
  const secs = Math.round(total0*60/F + hops0*3 + 60);

  const emb = S.objects.filter(o => o.role === 'emboss');
  const deb = S.objects.filter(o => o.role === 'deboss');
  const nStroke = theStrokes().length;
  L.push('; Malleable IM1 - ' + (S.name || 'import'));
  L.push('; Mode: SPIRAL VASE from an imported mesh | Nozzle: ' + S.bead.toFixed(1) +
         'mm laying a ' + BW().toFixed(1) + 'mm bead | Machine: Ginger G1');
  L.push(';TIME:' + secs);
  L.push('; estimated printing time (normal mode) = ' + hms(secs));
  L.push('; base object: ' + (b ? b.name : '-') + ', ' +
         Math.round(b.st.size[0]) + ' x ' + Math.round(b.st.size[1]) + ' x ' +
         Math.round(b.st.size[2]) + 'mm, ' + b.st.tris.toLocaleString() + ' triangles');
  L.push('; drawing: ' + emb.length + ' embossed, ' + deb.length + ' debossed, taken against the ' +
         'wall where the wall is' +
         (nStroke ? ' - the distance from every point of every ring to the drawn line' : '') +
         (theSolids().length ? ' - a level ray out of every point of every ring through the solid' : ''));
  if(nStroke)
    L.push('; ' + nStroke + ' of them are the drawn LINES out of the file, not their tubes: ' +
           S.strokeW.toFixed(1) + 'mm wide standing ' + S.strokeD.toFixed(1) + 'mm off the wall');
  if(theSolids().length)
    L.push('; solid drawings held to ' + S.relief.toFixed(1) + 'mm off the wall');
  L.push('; first layer at Z' + firstZ().toFixed(2) + 'mm off the plate, never under the '
       + minBaseZ().toFixed(2) + 'mm floor of half a nozzle'
       + (Math.abs(zLift()) > 0.005 ? ', and the stack comes with it' : ''));
  L.push('; the wall moves at most ' + (S.reliefStep > 0 ? S.reliefStep : S.layer).toFixed(1) +
         'mm a layer (45 deg at the layer height), edge eased over ' +
         (S.soften > 0 ? S.soften : BW()*0.5).toFixed(1) + 'mm of travel');
  for(const o of emb.concat(deb))
    L.push(';   ' + (o.role === 'emboss' ? '+ ' : '- ') + o.name + '  ' +
           o.st.size.map(v => Math.round(v)).join(' x ') + 'mm' +
           (o.kind === 'curve' ? ', line ' + Math.round(o.len) + 'mm long'
            : o.proud > 0.5 ? ', ' + o.proud.toFixed(1) + 'mm proud of the skin'
            : ', behind the skin'));
  L.push('; slice grid ' + S.cell.toFixed(2) + 'mm, so the skin is placed to about ' +
         (S.cell/2).toFixed(2) + 'mm');
  L.push('; bead ' + BW().toFixed(1) + ' x ' + S.layer.toFixed(2) + 'mm = ' + area.toFixed(3) +
         'mm^2 at ' + (F/60).toFixed(1) + 'mm/s -> ' + volRate(F).toFixed(1) +
         'mm^3/s of a ' + GC.maxVol.toFixed(1) + 'mm^3/s ceiling');
  if(S.flow > 0)
    L.push('; FLOW TARGET ' + S.flow.toFixed(1) + 'mm^3/s at ' + GC.speed.toFixed(1) +
           'mm/s, flat - floor and wall alike, every move the same. The bead width and the ' +
           'pass spacing decide where the passes go; they do not decide how much goes down ' +
           'each one. Scaled by ' + fScale.toFixed(4) + ' off the ' + area.toFixed(3) +
           'mm^2 the geometry would have asked for, so run the machine at 100 percent flow.');
  L.push('; floor ' + tp.nBase + ' layer' + (tp.nBase > 1 ? 's' : '') +
         ', one unbroken spiral a layer, passes ' +
         (tp.tweenOK ? tp.laneTight.toFixed(2) + '-' + tp.laneWide.toFixed(2) : tp.step.toFixed(2)) +
         'mm apart (asked ' + baseGap().toFixed(1) + ') under a ' +
         BW().toFixed(1) + 'mm bead = ' +
         ((BW() - (tp.laneWide || tp.step)) >= 0
           ? 'at least ' + (BW()-(tp.laneWide || tp.step)).toFixed(2) + 'mm of overlap'
           : 'a gap of up to ' + ((tp.laneWide || tp.step)-BW()).toFixed(2) +
             'mm between passes - this floor does not close') +
         (tp.tweenOK ? ', and a pass carries the lane it is in rather than one figure for all of them'
                     : ', ' + tp.pass.toFixed(3) + 'mm^2 a pass') +
         ', corners rounded to ' + S.baseCorner.toFixed(1) + 'mm');
  if(tp.tweenOK)
    L.push('; floor is a TWEEN, not a stack of insets. Two curves that are each right on their own: ' +
           'the middle, which is the shape\'s own ridge offset half a bead each side so it comes out ' +
           'a slot exactly ' + BW().toFixed(1) + 'mm across (' + Math.round(tp.axisMM) + 'mm long), and ' +
           'the outside, which is the outline half a bead in. Every point of the outline is tied to the ' +
           'point of the middle nearest it and the passes are laid along the ties - ' + tp.lanes +
           ' lanes of ' + tp.laneTight.toFixed(2) + '-' + tp.laneWide.toFixed(2) + 'mm. Not all the same ' +
           'size, because the ties are not all the same length: the same NUMBER of lanes on every tie is ' +
           'what lets a shape that is not an offset of itself come out even, and a pass carries the lane ' +
           'it is actually in rather than a nominal one.');
  else
    L.push('; floor built from concentric insets: the outline could not be tied to a single middle, ' +
           'so the tween was not used. Offsets ' + tp.step.toFixed(2) + 'mm apart, each walked whole ' +
           'and ramped out onto the next over a short arc.');
  L.push('; the climb is continuous - the pass number grows with the travel, not in steps - so there ' +
         'is no seam and no shear line across the bottom. It starts at the tip of the middle line, ' +
         'which puts the one step a spiral cannot avoid on the cap instead of halfway down the slot, ' +
         'and ends on the outermost loop, which is then walked whole because its bead has to reach the ' +
         'skin the whole way round. The whole bottom is a single line - no second path is added anywhere.');
  if(flat)
    L.push('; the sliver any set of passes leaves against a curved skin (' +
           tp.leftoverMM2.toFixed(0) + 'mm^2 here) is NOT topped up: the flow is held flat, so ' +
           'a bead cannot be swelled to cover what its neighbours missed. Close the passes up ' +
           'if that matters, or clear the flow target and let each pass carry its own lane.');
  else
  L.push('; the sliver any set of passes leaves against a curved skin (' + tp.leftoverMM2.toFixed(0) +
         'mm^2 here) is not given a path of its own: it is handed to the bead running beside it ' +
         'as extra material, which comes out fatter and spreads into it' +
         (tp.unfitMM2 > 1 ? '. ' + tp.unfitMM2.toFixed(0) + 'mm^2 would not fit under the ' +
          (beadArea()*1.6).toFixed(1) + 'mm^2 ceiling on a bead and is left unfilled' : '') + '.');
  if(tp.nonplanar)
    L.push('; wall NONPLANAR: ' + tp.rings + ' rings, isolines of a field laid over the shell ' +
           'itself rather than flat cuts through it - so every ring is a whole closed curve ' +
           'however the rim rises and falls, and the last ring IS the rim. Z therefore moves ' +
           'within a turn as well as between turns; these G1 moves carry XY and Z together.');
  else
    L.push('; wall PLANAR: one flat loop a layer from Z' + baseH().toFixed(2) +
           ' up (the base is a closed solid, so there was no rim to follow)');
  L.push('; wall one bead, one unbroken spiral from the floor to the rim - no seam, no travel');
  L.push('; size ' + w.toFixed(1) + ' x ' + d.toFixed(1) + ' x ' + h.toFixed(1) +
         'mm, centred on X' + GC.originX + ' Y' + GC.originY);
  if(tp.shortBy > 0.5)
    L.push('; NOTE: the wall stops ' + tp.shortBy.toFixed(1) + 'mm under the rim on its low side - ' +
           'any higher and the turns come closer than ' +
           (S.minPitch > 0 ? S.minPitch : S.layer*0.5).toFixed(1) +
           'mm and the nozzle ploughs the pass it just laid');
  if(tp.warn) L.push('; NOTE: ' + tp.warn);
  if(tp.dropped) L.push('; NOTE: ' + tp.dropped + ' loop(s) were dropped - a layer broke into ' +
                        'more than one outline and a single spiral can only follow the biggest');
  if(w > BUILD || d > BUILD || h > BUILD)
    L.push('; WARNING: this is outside the ' + BUILD + 'mm design envelope');

  L.push('START_PRINT BED_TEMPERATURE=' + GC.bedTemp
       + ' KAMP_LEVELING=0'
       + ' EXTRUDER_ROTATION_VOLUME=' + GC.rotExtruder
       + ' MIXING_STEPPER_ROTATION_VOLUME=' + GC.rotMixer
       + ' PURGE_LAYER_HEIGHT=' + GC.purgeLayer
       + ' PURGE_PARKING_SPEED=' + GC.purgePark
       + ' PURGE_LENGHT=' + GC.purgeLength
       + ' PURGE_SPEED=' + GC.purgeSpeed
       + ' PURGE_MATERIAL_QUANTITY=' + GC.purgeQty
       + ' EXTRUDER_TEMPERATURE=' + GC.zoneTemp
       + ' EXTRUDER_TEMPERATURE_INITIAL_LAYER=' + GC.zoneTemp
       + ' PRESSURE_ADVANCE=' + GC.pa.toFixed(2)
       + ' PRESSURE_ADVANCE_SMOOTH_TIME=' + GC.paSmooth.toFixed(2)
       + ' ZONE_1_TEMPERATURE=' + GC.zoneTemp
       + ' ZONE_2_TEMPERATURE=' + GC.zoneTemp
       + ' ZONE_3_TEMPERATURE=' + GC.zoneTemp);
  L.push('G21 ; mm units');
  L.push('G90 ; absolute positioning');
  L.push('M83 ; relative extrusion');
  L.push('SET_PRESSURE_ADVANCE EXTRUDER=extruder SMOOTH_TIME=' + GC.paSmooth.toFixed(2));
  L.push('SET_PRESSURE_ADVANCE ADVANCE=' + GC.pa.toFixed(2) + ' ; override pressure advance value');
  L.push('SET_EXTRUDER_ROTATION_DISTANCE EXTRUDER=extruder DISTANCE=' + GC.rotExtruder);
  L.push('SET_EXTRUDER_ROTATION_DISTANCE EXTRUDER=mixing_stepper DISTANCE=' + GC.rotMixer);
  L.push('M106 S' + Math.round(GC.fan));
  L.push('SET_VELOCITY_LIMIT SQUARE_CORNER_VELOCITY=' + GC.scv);
  L.push('SET_VELOCITY_LIMIT ACCEL=' + GC.accelPrint + ' ; print accel (flat, whole print)');
  L.push('G92 E0');

  let prev = null, total = 0, travels = 0;
  for(const p of tp.path){
    if(p.travel){
      travels++;
      const zTo = p.z, zUp = Math.max(prev ? prev.z : zTo, zTo) + GC.zhop;
      L.push('SET_VELOCITY_LIMIT ACCEL=' + GC.accelTravel + ' ; travel accel');
      L.push('G1 E-' + GC.retract.toFixed(4) + ' F' + GC.retractF + ' ; retract');
      L.push('G1 Z' + zUp.toFixed(3) + ' F' + zF + ' ; rise clear of printed geometry before traveling');
      L.push('G1 X' + PX(p).toFixed(3) + ' Y' + PY(p).toFixed(3) + ' Z' + zTo.toFixed(3) +
             ' F' + travelF + ' ; travel to pass start');
      L.push('G1 E' + GC.unretract.toFixed(4) + ' F' + GC.retractF + ' ; un-retract');
      L.push('SET_VELOCITY_LIMIT ACCEL=' + GC.accelPrint + ' ; restore print accel');
      prev = p; continue;
    }
    if(!prev){ prev = p; continue; }
    const seg = Math.hypot(p.x-prev.x, p.y-prev.y, p.z-prev.z);
    if(seg < 1e-4){ prev = p; continue; }
    total += seg;
    /* With a flow target set, the flow IS the target - flat, floor
       and wall alike, which is what "width/mult ignored" means on
       the Rhino exporter's own FLOW TARGET line. The bead width and
       the pass spacing still decide where the passes go; they stop
       deciding how much goes down each one. Without a target, the
       floor's passes carry the lane each is actually in. */
    const aHere = flat ? area*fScale : (p.z <= bTop ? (p.a || aBase) : area)*fScale;
    L.push('G1 X' + PX(p).toFixed(3) + ' Y' + PY(p).toFixed(3) + ' Z' + p.z.toFixed(3) +
           ' E' + (aHere*seg).toFixed(4) + ' F' + F);
    prev = p;
  }
  L.push('; travels: ' + travels);
  L.push('M106 S0 ; fan off');
  /* The park. A column this wide will not let go of the nozzle
     if the pressure is yanked out at the top, so the raise is walked
     up a millimetre at a time with the retraction dribbled off across
     the whole of it. */
  const zEnd = prev ? prev.z : tp.top;
  const pxEnd = prev ? PX(prev).toFixed(3) : GC.originX.toFixed(3);
  const pyEnd = prev ? PY(prev).toFixed(3) : GC.originY.toFixed(3);
  const steps = Math.max(1, Math.round(GC.parkRaise/Math.max(GC.parkStep, 0.05)));
  const dz = GC.parkRaise/steps, dE = GC.parkRetract/steps;
  L.push('; --- park: raise the toolhead clear of the piece, retracting over the full raise ---');
  L.push('G92 E0 ; reset E for the park retraction');
  L.push('G1 X' + pxEnd + ' Y' + pyEnd + ' Z' + zEnd.toFixed(3) + ' F' + travelF +
         ' ; hold where the last bead ended');
  for(let k=1;k<=steps;k++)
    L.push('G1 X' + pxEnd + ' Y' + pyEnd + ' Z' + (zEnd + dz*k).toFixed(3) +
           ' E-' + dE.toFixed(4) + ' F' + travelF + ' ; park raise + retract');
  L.push('END_PRINT');
  L.push('; path length ' + total.toFixed(0) + 'mm, ' + (total*area*fScale/1000).toFixed(1) + 'cm^3');
  return L.join('\n') + '\n';
}
const fileStamp = () => {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth()+1) + '-' + p(d.getDate())
       + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
};
function download(name, blob){
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function exportGcode(){
  if(!S.path){ say('Nothing sliced yet'); return; }
  say('Writing the path…', true);
  setTimeout(() => {
    /* A throw in here used to go to the console and nothing else: the
       button looked like it had done nothing at all. Say what went
       wrong on the strip, where it will be seen. */
    let g;
    try { g = gcode(); }
    catch(err){
      console.error(err);
      say('Could not write the G-code: ' + err.message, true);
      return;
    }
    if(!g){ say('Nothing to write', true); return; }
    const stem = (S.name || 'im1').replace(/\.fbx$/i, '').replace(/[^A-Za-z0-9_-]+/g, '-');
    download('im1-' + stem + '_ginger_' + fileStamp() + '.gcode', new Blob([g], { type:'text/plain' }));
    say('G-code out \u00b7 ' + Math.round(g.length/1024) + ' KB');
  }, 20);
}
/* ══════════════════════════════════════════════════════════════════
   THE EMBOSSED SURFACE, AS A MESH
   The slicer never builds the booleaned planter: it reads the
   drawing as a displacement wherever it happens to need one, which
   is the only reason a file this size slices in a couple of seconds.
   But the same reading, taken on a grid instead of on a toolpath, IS
   the booleaned planter - so the STL is built out of the rings the
   wall is printed from, at the same pitch and the same point count,
   displaced by the same relief, blurred and rate-limited the same
   way. What comes out is not an idealised boolean: it is the surface
   the machine is actually going to make, which is the one worth
   looking at before you run it.

   Open at the rim, because a planter is, and closed across the
   bottom, because the floor is printed.
   ══════════════════════════════════════════════════════════════════ */
function buildSkin(){
  const b = theBase();
  if(!b) throw new Error('no planter in the file');
  const SU = window.Surface;
  const bl = SU.boundaryLoops(b.mesh);
  if(bl.length < 2) throw new Error('the planter has no rim to follow - it is a closed solid, not a skin');
  const bottom = bl[0], rim = bl[bl.length-1];
  const fld = SU.heightField(b.mesh, bottom.verts, rim.verts);
  const { triMin, triMax } = SU.triRange(b.mesh, fld.h);
  const EPS = 0.002;
  const revs = Math.max(2, Math.round(fld.meanLen/S.layer));
  const probe = SU.ringAt(b.mesh, fld.h, 0.5, triMin, triMax);
  const per = probe ? SU.ringLen3(probe) : 1000;
  const N = Math.max(180, Math.min(3000, Math.round(per/1.2)));

  const R = makeRelief();
  const arcStep = per/N;
  const blendPts = R.solids ? Math.max(1, Math.round(R.soften/Math.max(arcStep, 1e-6))) : 0;

  const rings = [];
  let seam = null, prevShift = null;
  for(let k=0;k<=revs;k++){
    const t = EPS + (1 - 2*EPS)*(k/revs);
    let r = SU.ringAt(b.mesh, fld.h, t, triMin, triMax);
    if(!r) continue;
    r = SU.orientRing(r);
    let pts = SU.sampleRing(r, N, seam);
    if(!pts) continue;
    pts = SU.smoothRing(pts, 2);
    const shift = new Float64Array(N), nX = new Float64Array(N), nY = new Float64Array(N);
    for(let i=0;i<N;i++){
      const p = pts[i], q = pts[(i+1)%N], o = pts[(i-1+N)%N];
      let tx = q[0]-o[0], ty = q[1]-o[1];
      const tl = Math.hypot(tx, ty) || 1;
      tx /= tl; ty /= tl;
      nX[i] = -ty; nY[i] = tx;                       // inward
      shift[i] = R.skinShift(p[0], p[1], p[2], nX[i], nY[i]);
    }
    if(blendPts > 0){
      const sm = new Float64Array(N);
      for(let pass=0; pass<2; pass++){
        const src = pass ? sm.slice() : shift;
        let acc = 0;
        for(let j=-blendPts;j<=blendPts;j++) acc += src[((j%N)+N)%N];
        const w = 2*blendPts + 1;
        for(let i=0;i<N;i++){
          sm[i] = acc/w;
          acc += src[(i+blendPts+1)%N] - src[(i-blendPts+N)%N];
        }
      }
      shift.set(sm);
    }
    if(prevShift) for(let i=0;i<N;i++){
      const d0 = prevShift[i];
      if(shift[i] > d0 + R.rate) shift[i] = d0 + R.rate;
      else if(shift[i] < d0 - R.rate) shift[i] = d0 - R.rate;
    }
    const out = new Array(N);
    for(let i=0;i<N;i++){
      const p = pts[i];
      out[i] = [p[0] + nX[i]*shift[i], p[1] + nY[i]*shift[i], p[2]];
    }
    rings.push(out);
    prevShift = shift;
    seam = out[0];
  }
  if(rings.length < 2) throw new Error('the surface would not resolve into rings');
  return { rings, N, name: b.name };
}

/* Binary STL. The rings are an ordered grid - ring k point i next to
   ring k+1 point i - so the shell is two triangles a quad, wound so
   the normals face out of the pot, and the bottom is a fan. */
function skinStl(skin){
  const { rings, N } = skin;
  const K = rings.length;
  /* sit it where a slicer wants it: the footprint centred on the
     origin, the bottom on the plate */
  let x0=Infinity, x1=-Infinity, y0=Infinity, y1=-Infinity, z0=Infinity;
  for(const r of rings) for(const p of r){
    if(p[0]<x0)x0=p[0]; if(p[0]>x1)x1=p[0];
    if(p[1]<y0)y0=p[1]; if(p[1]>y1)y1=p[1];
    if(p[2]<z0)z0=p[2];
  }
  const cx = (x0+x1)/2, cy = (y0+y1)/2;
  const nTri = (K-1)*N*2 + N;                        // the shell, and the floor
  const buf = new ArrayBuffer(84 + nTri*50);
  const dv = new DataView(buf);
  const head = 'Malleable IM1 - ' + (S.name || 'import') + ' - embossed planter skin';
  for(let i=0;i<Math.min(79, head.length);i++) dv.setUint8(i, head.charCodeAt(i) & 0x7f);
  dv.setUint32(80, nTri, true);
  let o = 84;
  const tri = (a, b, c) => {
    const ux=b[0]-a[0], uy=b[1]-a[1], uz=b[2]-a[2];
    const vx=c[0]-a[0], vy=c[1]-a[1], vz=c[2]-a[2];
    let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx;
    const l = Math.hypot(nx,ny,nz) || 1; nx/=l; ny/=l; nz/=l;
    dv.setFloat32(o,nx,true); dv.setFloat32(o+4,ny,true); dv.setFloat32(o+8,nz,true);
    const put = (k, p) => {
      dv.setFloat32(o+k,   p[0]-cx, true);
      dv.setFloat32(o+k+4, p[1]-cy, true);
      dv.setFloat32(o+k+8, p[2]-z0, true);
    };
    put(12, a); put(24, b); put(36, c);
    dv.setUint16(o+48, 0, true);
    o += 50;
  };
  /* the shell. Rings run anticlockwise seen from above and climb, so
     this winding puts the normal on the outside. */
  for(let k=0;k<K-1;k++){
    const A = rings[k], B = rings[k+1];
    for(let i=0;i<N;i++){
      const j = (i+1)%N;
      tri(A[i], A[j], B[j]);
      tri(A[i], B[j], B[i]);
    }
  }
  /* the floor, a fan on the bottom ring, wound to face down */
  const bot = rings[0];
  let mx=0, my=0, mz=0;
  for(const p of bot){ mx+=p[0]; my+=p[1]; mz+=p[2]; }
  const mid = [mx/N, my/N, mz/N];
  for(let i=0;i<N;i++) tri(mid, bot[(i+1)%N], bot[i]);
  return { blob: new Blob([buf], { type:'model/stl' }), tris: nTri,
           size: [x1-x0, y1-y0], rings: K, N };
}
function exportStl(){
  if(!theBase()){ say('Nothing imported yet'); return; }
  say('Building the surface…', true);
  setTimeout(() => {
    let r;
    try { r = skinStl(buildSkin()); }
    catch(err){
      console.error(err);
      say('Could not build the surface: ' + err.message, true);
      return;
    }
    const stem = (S.name || 'im1').replace(/\.fbx$/i, '').replace(/[^A-Za-z0-9_-]+/g, '-');
    download('im1-' + stem + '_embossed_' + fileStamp() + '.stl', r.blob);
    say('STL out · ' + r.tris.toLocaleString() + ' triangles · ' +
        Math.round(r.blob.size/1048576*10)/10 + ' MB');
  }, 20);
}

/* The plan, as a drawing: every layer's outline, one over the other. */
function exportPlan(){
  if(!S.path){ say('Nothing sliced yet'); return; }
  const q = bounds();
  const w = q.x1-q.x0, h = q.y1-q.y0;
  const parts = [];
  let run = [];
  for(const p of S.path.path){
    if(p.travel){ if(run.length > 1) parts.push(run); run = []; continue; }
    run.push(p);
  }
  if(run.length > 1) parts.push(run);
  const d = parts.map(r => 'M' + r.map(p => (p.x-q.x0).toFixed(2)+' '+(q.y1-p.y).toFixed(2)).join('L')).join(' ');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="'+w.toFixed(1)+'mm" height="'+h.toFixed(1)+
    'mm" viewBox="0 0 '+w.toFixed(2)+' '+h.toFixed(2)+'">' +
    '<path d="'+d+'" fill="none" stroke="#000" stroke-width="0.25"/></svg>';
  const stem = (S.name || 'im1').replace(/\.fbx$/i, '').replace(/[^A-Za-z0-9_-]+/g, '-');
  download('im1-' + stem + '_plan_' + fileStamp() + '.svg', new Blob([svg], { type:'image/svg+xml' }));
  say('Plan out');
}

/* ══════════════════════════════════════════════════════════════════
   8 · RAIL, OPTIONS, INSPECTOR
   ══════════════════════════════════════════════════════════════════ */
const sw = 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"';
const I = {
  orbit:'<path d="M9 2.6l6.4 3.2v6.4L9 15.4 2.6 12.2V5.8z" ' + sw + '/><path d="M2.6 5.8L9 9l6.4-3.2M9 9v6.4" ' + sw + ' opacity=".45"/>',
  role:'<path d="M3.5 12.5l5-9 5 9z" ' + sw + '/><path d="M6 12.5h6" ' + sw + ' opacity=".45"/>',
  sect:'<path d="M2.5 9h13" ' + sw + '/><path d="M5 5.5h8M5 12.5h8" ' + sw + ' opacity=".4"/>',
  open:'<path d="M9 12V3.4" ' + sw + '/><path d="M5.6 6.8L9 3.4l3.4 3.4" ' + sw + '/><path d="M3.2 11.6v2.2a.8.8 0 00.8.8h10a.8.8 0 00.8-.8v-2.2" ' + sw + '/>'
};
const TOOLS = [['orbit','Turn the piece','V'], ['role','Say what a thing is','R'],
               ['sect','Section','S'], null, ['open','Import an FBX','I']];
const railEl = document.getElementById('rail');
TOOLS.forEach(t => {
  if(!t){ railEl.appendChild(Object.assign(document.createElement('div'), { className:'rail-sep' })); return; }
  const [id, title, key] = t;
  const b = document.createElement('button');
  b.className = 'tool'; b.type = 'button'; b.title = title + '  (' + key + ')';
  b.dataset.tool = id; b.setAttribute('aria-label', title);
  b.innerHTML = '<svg viewBox="0 0 18 18" aria-hidden="true">' + I[id] + '</svg>';
  b.onclick = () => id === 'open' ? pick.click() : setTool(id);
  railEl.appendChild(b);
});
function setTool(id){
  S.tool = id;
  S.sectOn = id === 'sect';
  if(S.sectOn) recut();
  railEl.querySelectorAll('.tool').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tool === id)));
  setCursor(); buildOpts(); setHint();
}
function setCursor(){ viewEl.style.cursor = S.tool === 'role' ? 'pointer' : 'grab'; }
function setHint(){
  const n = S.objects.length;
  document.getElementById('hint').textContent =
    !n ? '' :
    S.tool === 'role' ? 'Click a thing in the view to say what it is'
    : S.tool === 'sect' ? 'Scrub the height to read the boolean off one layer'
    : 'Drag to turn · space to pan · wheel to zoom · F to fit';
}
const optsEl = document.getElementById('opts');
const panel = document.getElementById('panel');
const el = (tag, cls, html) => { const e = document.createElement(tag); if(cls) e.className = cls;
                                 if(html != null) e.innerHTML = html; return e; };
function oGroup(){ const g = el('div','ogrp'); optsEl.appendChild(g); return g; }
function oRange(grp, label, min, max, st, get, set, fmt){
  grp.appendChild(el('label', null, label));
  const r = document.createElement('input');
  r.type = 'range'; r.min = min; r.max = max; r.step = st; r.value = get();
  r.setAttribute('aria-label', label);
  const o = el('output', null, fmt(get()));
  r.oninput = () => { set(parseFloat(r.value)); o.textContent = fmt(get()); };
  grp.append(r, o);
}
function oSeg(grp, label, opts, get, set){
  if(label) grp.appendChild(el('label', null, label));
  const seg = el('div','seg');
  for(const [lbl, val] of opts){
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = lbl;
    b.setAttribute('aria-pressed', String(get() === val));
    b.onclick = () => { set(val); buildOpts(); };
    seg.appendChild(b);
  }
  grp.appendChild(seg);
}
function buildOpts(){
  optsEl.innerHTML = '';
  const t = TOOLS.find(x => x && x[0] === S.tool);
  optsEl.appendChild(el('div','tname', t ? t[1] : S.tool));
  const g0 = oGroup();
  oSeg(g0, null, [['Shaded','shaded'], ['Both','both'], ['Path','path'], ['Bead','bead']],
       () => S.show, v => { S.show = v; });
  if(S.tool === 'sect'){
    const g = oGroup();
    const q = bounds();
    oRange(g, 'Height', 0, 1, 0.002, () => S.sect,
           v => { S.sect = v; recut(); },
           v => (q.z0 + (q.z1-q.z0)*v).toFixed(1) + 'mm');
  }
  if(S.tool === 'role' && S.objects.length){
    const g = oGroup();
    g.appendChild(el('label', null, 'All drawing'));
    const seg = el('div','seg');
    for(const [lbl, role] of [['Emboss','emboss'], ['Deboss','deboss']]){
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = lbl;
      b.onclick = () => {
        for(const o of S.objects) if(o.role === 'emboss' || o.role === 'deboss') o.role = role;
        S.path = null; uploadMeshes(); buildPanel(); buildOpts(); sync(); sliceSoon();
      };
      seg.appendChild(b);
    }
    g.appendChild(seg);
  }
  if(innerWidth >= 780){
    const g1 = oGroup();
    g1.append(el('label', null, 'Nozzle'), el('output', null, S.bead.toFixed(1) + 'mm'),
              el('label', null, 'Layer'),  el('output', null, S.layer.toFixed(2) + 'mm'));
  }
  if(innerWidth >= 980 && S.path){
    const g2 = oGroup();
    g2.append(el('label', null, 'Height'), el('output', null, Math.round(S.path.top) + 'mm'),
              el('label', null, 'Layers'), el('output', null, String(S.path.nBase + S.path.nWall)));
  }
}
/* Every number box on the panel, so a figure that is read off
   something else - the first layer Z off the nozzle, the pass spacing
   off the bead - is redrawn when that something else moves instead of
   sitting there quoting the number it had when the panel was built.
   The one being typed into is left alone. */
const NUMS = [];
function numRow(parent, label, unit, get, set, gain){
  const row = el('div','row');
  row.appendChild(el('label', null, label));
  const i = document.createElement('input');
  i.type = 'number'; i.className = 'num'; i.value = get();
  i.setAttribute('aria-label', label);
  let nd = null;
  i.addEventListener('pointerdown', e => {
    if(document.activeElement === i) return;
    e.preventDefault();
    nd = { x:e.clientX, v:get(), moved:false };
    i.setPointerCapture(e.pointerId);
  });
  i.addEventListener('pointermove', e => {
    if(!nd) return;
    const dx = e.clientX - nd.x;
    if(Math.abs(dx) > 1){ nd.moved = true; set(nd.v + dx*(gain || 0.1)); i.value = get(); sync(); }
  });
  i.addEventListener('pointerup', () => {
    if(nd && !nd.moved){ i.focus(); i.select(); } else if(nd){ sliceSoon(); }
    nd = null;
  });
  const commit = () => { const v = parseFloat(i.value); if(isFinite(v)) set(v);
                         i.value = get(); sync(); sliceSoon(); };
  i.addEventListener('change', commit);
  i.addEventListener('blur', commit);
  i.addEventListener('keydown', e => { if(e.key === 'Enter') i.blur(); });
  row.append(i, el('span','unit', unit));
  parent.appendChild(row);
  NUMS.push({ i, get });
  return i;
}
/* A two-state switch in the inspector, laid out like a numRow so
   the labels line up with the numbers under them. */
function segRow(parent, label, opts, get, set){
  const row = el('div','row');
  row.appendChild(el('label', null, label));
  const seg = el('div','seg');
  for(const [lbl, val] of opts){
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = lbl;
    b.setAttribute('aria-pressed', String(get() === val));
    b.onclick = () => { set(val); buildPanel(); sync(); sliceSoon(); };
    seg.appendChild(b);
  }
  row.appendChild(seg);
  parent.appendChild(row);
}
function sect(title){
  const s = el('div','sect');
  if(title) s.appendChild(el('h2', null, title));
  panel.appendChild(s);
  return s;
}
function button(parent, label, fn, off){
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'btn'; b.textContent = label; b.onclick = fn;
  if(off) b.disabled = true;
  parent.appendChild(b);
  return b;
}
const ROLES = [['Base','base'], ['Emboss','emboss'], ['Deboss','deboss'], ['Off','off']];
function buildPanel(){
  panel.innerHTML = '';
  NUMS.length = 0;

  const s0 = sect('Import');
  const g0 = el('div','grid2');
  button(g0, 'Open FBX…', () => pick.click());
  s0.appendChild(g0);
  const nM = S.objects.filter(o => o.kind !== 'curve').length;
  const nC = S.objects.length - nM;
  const h0 = el('p','hint', S.name
    ? S.name + '<br>' + nM + ' mesh' + (nM === 1 ? '' : 'es') +
      (nC ? ' and ' + nC + ' drawn line' + (nC === 1 ? '' : 's') : '') + ' kept of the export'
    : 'Drop an FBX on the plate. Gravity Sketch sends the same sketch out several times over; the tessellated meshes and the drawn lines are kept, and where a line and a mesh are the same stroke the line is used.');
  s0.appendChild(h0);

  if(S.objects.length){
    const s1 = sect('What is what');
    for(const o of S.objects){
      const d = el('div','obj' + (S.sel === o ? ' sel' : ''));
      d.appendChild(el('div','onm', o.name || 'object'));
      const sz = o.st.size.map(v => Math.round(v)).join(' × ');
      let note;
      if(o.kind === 'curve') note = ' · line, ' + Math.round(o.len) + ' mm' + (o.closed ? ' closed' : '');
      else note = ' · ' + o.st.tris.toLocaleString() + ' tri' + (o.st.open ? ' · open' : '') +
        (o.proud > 0.5 ? ' · ' + o.proud.toFixed(1) + ' mm proud'
         : (o.role === 'emboss' || o.role === 'deboss') ? ' · behind the skin' : '');
      d.appendChild(el('div','omt', sz + ' mm' + note));
      const seg = el('div','seg');
      for(const [lbl, role] of ROLES){
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = lbl;
        b.setAttribute('aria-pressed', String(o.role === role));
        b.onclick = () => setRole(o, role);
        seg.appendChild(b);
      }
      d.appendChild(seg);
      d.onpointerenter = () => { S.sel = o; };
      d.onpointerleave = () => { if(S.sel === o) S.sel = null; };
      s1.appendChild(d);
    }
    if(S.warn.length){
      const txt = S.warn.map(([o, why]) => (o.name || 'object') + ' — ' + why).join('<br>');
      s1.appendChild(el('p','hint', 'Set aside:<br>' + txt));
    }
  }

  if(theTools().length){
    const sr = sect('Relief');
    if(theStrokes().length){
      numRow(sr, 'Stroke', 'mm', () => S.strokeW,
             v => { S.strokeW = Math.max(0.5, Math.min(60, v)); }, 0.05);
      numRow(sr, 'Depth', 'mm', () => S.strokeD,
             v => { S.strokeD = Math.max(0.1, Math.min(40, v)); }, 0.05);
    }
    if(theSolids().length)
      numRow(sr, 'Most a solid may move', 'mm', () => S.relief,
             v => { S.relief = Math.max(0.5, Math.min(80, v)); }, 0.1);
    numRow(sr, 'Step a layer', 'mm', () => (S.reliefStep > 0 ? S.reliefStep : S.layer),
           v => { S.reliefStep = Math.max(0.1, Math.min(12, v)); }, 0.05);
    numRow(sr, 'Soften', 'mm', () => (S.soften > 0 ? S.soften : BW()*0.5),
           v => { S.soften = Math.max(0.1, Math.min(40, v)); }, 0.05);
    sr.appendChild(el('p','hint','')).id = 'h-relief';
  }

  const s2 = sect('View');
  const mkSeg = list => {
    const seg = el('div','seg');
    for(const v of list){
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = VIEWS[v].label.replace('ISO ','');
      b.dataset.view = v;
      b.onclick = () => setView(v);
      seg.appendChild(b);
    }
    const r = el('div','row'); r.appendChild(seg); s2.appendChild(r);
  };
  mkSeg(['sw','se','ne','nw']);
  mkSeg(['plan','front','right','back','left']);
  s2.appendChild(el('p','hint','')).id = 'h-view';

  const s3 = sect('Nozzle');
  numRow(s3, 'Nozzle', 'mm', () => S.bead, v => { S.bead = Math.max(0.4, Math.min(20, v)); }, 0.05);
  numRow(s3, 'Bead laid', 'mm', () => S.spread, v => { S.spread = Math.max(0.4, Math.min(30, v)); }, 0.05);
  numRow(s3, 'Layer', 'mm', () => S.layer, v => { S.layer = Math.max(0.2, Math.min(12, v)); }, 0.03);
  numRow(s3, 'Closest layer', 'mm', () => (S.minPitch > 0 ? S.minPitch : S.layer*0.5),
         v => { S.minPitch = Math.max(0.05, Math.min(12, v)); }, 0.02);
  numRow(s3, 'Flow', 'mm³/s', () => S.flow,
         v => { S.flow = Math.max(0, Math.min(GC.maxVol, v)); }, 0.2);
  numRow(s3, 'First layer Z', 'mm', () => firstZ(),
         v => { S.baseZ = Math.max(minBaseZ(), Math.min(12, v)); }, 0.02);
  s3.appendChild(el('p','hint','')).id = 'h-bead';

  const s4 = sect('Floor');
  numRow(s4, 'Layers', '', () => Math.round(S.baseLayers),
         v => { S.baseLayers = Math.max(1, Math.min(40, Math.round(v))); }, 0.08);
  numRow(s4, 'Pass spacing', 'mm', () => baseGap(),
         v => { S.baseGap = Math.max(0.5, Math.min(120, v)); }, 0.05);
  numRow(s4, 'Corner', 'mm', () => S.baseCorner,
         v => { S.baseCorner = Math.max(0, Math.min(20, v)); }, 0.05);
  segRow(s4, 'Wobble', [['On', true], ['Off', false]],
         () => !!S.wobble, v => { S.wobble = v; });
  numRow(s4, 'Hole gap', 'mm', () => S.holeGap,
         v => { S.holeGap = Math.max(0, Math.min(40, v)); }, 0.05);
  s4.appendChild(el('p','hint','')).id = 'h-floor';

  const s5 = sect('Slice');
  numRow(s5, 'Grid', 'mm', () => S.cell, v => { S.cell = Math.max(0.1, Math.min(2, v)); }, 0.01);
  const g5 = el('div','grid2');
  button(g5, S.slicing ? 'Slicing…' : 'Slice', () => slice());
  s5.appendChild(g5);
  s5.appendChild(el('p','hint','')).id = 'h-slice';

  const sf = sect('Finish');
  const swg = el('div','swg'); swg.id = 'swatches';
  swg.style.display = 'grid'; swg.style.gridTemplateColumns = 'repeat(7,1fr)'; swg.style.gap = '3px';
  FIN.forEach((c, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'sw' + (c.hex ? '' : ' raw');
    b.style.cssText = 'aspect-ratio:1;border:1px solid var(--rule);border-radius:2px;padding:0;cursor:pointer;' +
      (c.hex ? 'background:' + c.hex : 'background:var(--paper);background-image:linear-gradient(to top right,transparent calc(50% - .55px),var(--t3) calc(50% - .55px),var(--t3) calc(50% + .55px),transparent calc(50% + .55px))');
    b.dataset.i = i; b.title = c.name; b.setAttribute('aria-label', c.name);
    b.onclick = () => setFinish(c.hex);
    swg.appendChild(b);
  });
  sf.appendChild(swg);

  const s6 = sect('Out');
  const g6 = el('div','grid2');
  button(g6, 'G-code', exportGcode, !S.path);
  button(g6, 'Plan SVG', exportPlan, !S.path);
  button(g6, 'STL', exportStl, !S.objects.length);
  s6.appendChild(g6);
  s6.appendChild(el('p','hint','')).id = 'h-out';

  syncPanel();
}
function syncPanel(){
  const setH = (id, html) => { const e = document.getElementById(id); if(e) e.innerHTML = html; };
  for(const n of NUMS)
    if(n.i.isConnected && document.activeElement !== n.i) n.i.value = n.get();
  panel.querySelectorAll('.seg button[data-view]').forEach(b =>
    b.setAttribute('aria-pressed', String(atView(b.dataset.view))));
  const swg = document.getElementById('swatches');
  if(swg) swg.querySelectorAll('button').forEach(b =>
    b.setAttribute('aria-pressed', String(FIN[+b.dataset.i].hex === S.col)));
  setH('h-view', atView(S.view) ? VIEWS[S.view].label + ', square on.' : 'Turned off the named views.');
  const nEmb = S.objects.filter(o => o.role === 'emboss').length;
  const nDeb = S.objects.filter(o => o.role === 'deboss').length;
  {
    const nS = theStrokes().length, nSol = theSolids().length;
    let t = (nEmb ? nEmb + ' embossed' : '') + (nEmb && nDeb ? ' · ' : '') +
            (nDeb ? nDeb + ' debossed' : '');
    if(nS) t += '<br>Drawn from the lines in the file: ' + S.strokeW.toFixed(1) +
                ' mm wide, standing ' + S.strokeD.toFixed(1) + ' mm off the wall.';
    if(nSol) t += '<br>Most of a stamp is backing behind the surface, so a solid is held to ' +
                  S.relief.toFixed(1) + ' mm.';
    t += '<br>Either way the wall moves at most ' +
         (S.reliefStep > 0 ? S.reliefStep : S.layer).toFixed(1) +
         ' mm a layer — a layer height across a layer is 45°, which is as far as a bead ' +
         'will reach out over the one under it unsupported — ' +
         'and the edge is eased over ' +
         (S.soften > 0 ? S.soften : BW()*0.5).toFixed(1) + ' mm.';
    setH('h-relief', t);
  }
  setH('h-bead', (S.path && S.path.shortBy > 0.5
    ? 'Stops ' + S.path.shortBy.toFixed(0) + ' mm under the rim on the low side: above that the ' +
      'turns come within ' + (S.minPitch > 0 ? S.minPitch : S.layer*0.5).toFixed(1) +
      ' mm of each other THROUGH SPACE, not just in height, and the nozzle would plough its own ' +
      'last pass. A flare does not count \u2014 turns a layer apart along a surface that is ' +
      'nearly flat are close in Z and lying side by side.<br>'
    : '') + 'The wall is one bead. Its centreline runs ' + (BW()/2).toFixed(1) +
       ' mm inside the skin, so the skin the sketch drew is the skin that prints.' +
       (S.flow > 0
         ? '<br>Every feedrate is worked back from ' + S.flow.toFixed(1) + ' mm\u00b3/s, so the file ' +
           'asks for that whatever the pass is carrying: F' + printFeed() + ' at ' +
           (printFeed()/60).toFixed(2) + ' mm/s.' +
           (S.flow > GC.maxVol*0.9
             ? ' <span class="warn">Near the ' + GC.maxVol.toFixed(0) + ' mm\u00b3/s the extruder ' +
               'will not be asked past.</span>' : '')
         : '<br><span class="warn">Flow 0: the file is driven at ' + GC.speed.toFixed(1) +
           ' mm/s instead and the bead is whatever the geometry asks for, which is not what the ' +
           'operator dialled in.</span>') +
       '<br>First layer at Z' + firstZ().toFixed(2) + ' off the plate' +
       (Math.abs(zLift()) > 0.005
         ? ', rather than the ' + S.layer.toFixed(2) + ' mm the geometry puts it at, so the whole ' +
           'stack sits ' + Math.abs(zLift()).toFixed(2) + ' mm ' +
           (zLift() < 0 ? 'lower' : 'higher') + '.'
         : ', which is where the geometry puts it.') +
       ' It will not go under ' + minBaseZ().toFixed(2) + ' mm \u2014 half the ' +
       S.bead.toFixed(1) + ' mm nozzle.');
  {
    const st = S.path && S.path.step ? S.path.step : baseGap();
    const tw = S.path && S.path.tweenOK;
    const lo = tw ? S.path.laneTight : st, hi = tw ? S.path.laneWide : st;
    setH('h-floor',
      (tw ? 'Passes ' + lo.toFixed(2) + '\u2013' + hi.toFixed(2) + ' mm apart'
          : 'Passes ' + st.toFixed(2) + ' mm apart') +
      (S.path ? ' (asked ' + baseGap().toFixed(1) + ')' : '') +
      ' under a ' + BW().toFixed(1) + ' mm bead \u2014 ' +
      (BW()-hi >= 0 ? (BW()-hi).toFixed(2) + ' mm of overlap at the tightest.'
                    : (hi-BW()).toFixed(2) + ' mm of open floor between them at the widest.') +
      (hi > gapCap()
        ? '<br><span class="warn">Wider than a bead: the passes do not touch, so the floor has ' +
          'gaps down it and will not hold water. Say so on purpose or bring it under ' +
          BW().toFixed(1) + ' mm.</span>'
        : hi > gapCap()*0.97
          ? '<br>A bead apart: the passes just touch, which closes the floor with nothing laid ' +
            'twice. The rounded ends of a bead still leave a little between them, and that is ' +
            'what the leftover fill below picks up.'
          : hi > gapCap()*0.5
            ? '<br>Wider than half a bead, which is as far as the old inset floor could go. The ' +
              'tween has no sliver in the middle to close, so this is fine \u2014 the passes ' +
              'still overlap by ' + (BW()-hi).toFixed(2) + ' mm.'
            : '') +
      (baseGap() > gapCap() + 1e-9
        ? '<br><span class="warn">A lane ' + (baseGap()*S.layer).toFixed(1) + ' mm\u00b2 wide is ' +
          'more than a ' + BW().toFixed(1) + ' mm bead can hold (' + laneCap().toFixed(1) +
          ' mm\u00b2), so the extrusion is held at what the bead takes and the rest of the lane is ' +
          'left open rather than piled into a ridge.</span>'
        : '') +
      (tw && S.holeGap > 0
        ? (S.holeGap > S.path.holeMax + 0.01
            ? '<br><span class="warn">Holes held to ' + S.path.holeMax.toFixed(2) + ' mm, not the ' +
              S.holeGap.toFixed(1) + ' asked. A pass can only lean as far as its lane less the ' +
              S.minGap.toFixed(1) + ' mm it must keep clear, so the widest hole a weave can open ' +
              'here is 2\u00d7' + (S.path.laneTight||0).toFixed(2) + ' \u2212 ' + BW().toFixed(1) +
              ' \u2212 ' + S.minGap.toFixed(1) + '. Wider needs fewer passes, not more lean.</span>'
            : '<br>Holes ' + S.holeGap.toFixed(1) + ' mm of clear floor, round the edge and at ' +
              'both ends of the centre slot. The widest this floor can open is ' +
              S.path.holeMax.toFixed(2) + ' mm.')
        : '') +
      (tw
        ? '<br>The floor is a tween, not a stack of insets. The middle is a slot exactly one ' +
          BW().toFixed(1) + ' mm bead across \u2014 the shape\u2019s own ridge, offset half a bead ' +
          'each side, so the two beads meet on the axis. The outside is the outline half a bead in. ' +
          'Every point of the outline is tied to the point of that middle nearest it, and the ' +
          'passes are laid along the ties.' +
          '<br>The ties are not all the same length, so they are cut into the same NUMBER of ' +
          'lanes rather than lanes of the same size (' + S.path.lanes + ' of them, middle line ' +
          Math.round(S.path.axisMM) + ' mm). That is the slack that lets a shape which is not an ' +
          'offset of itself come out even, and the extrusion follows it: a pass carries the lane it is ' +
          'actually in.' +
          '<br>The climb starts at the tip of the middle line, so the one-lane step every spiral ' +
          'has lands on the cap rather than halfway down the slot.' +
          '<br>Corners rounded to ' + S.baseCorner.toFixed(1) + ' mm, since a bead cannot be laid to a point.'
        : '<br><span class="warn">Insets, not a tween: ' + (S.path && S.path.tweenErr
            ? 'the tween failed \u2014 ' + S.path.tweenErr
            : 'the outline could not be tied to a single middle \u2014 more than one island, ' +
              'or ties that would cross') + '.</span>' +
          '<br>Corners rounded to ' + S.baseCorner.toFixed(1) + ' mm.'));
  }
  setH('h-slice', S.path
    ? S.path.nBase + ' floor + ' + S.path.nWall +
      (S.path.nonplanar ? ' nonplanar rings' : ' flat layers') + ' · ' +
      S.path.path.length.toLocaleString() + ' moves' +
      (S.path.dropped ? '<br><span class="warn">' + S.path.dropped +
        ' loop(s) dropped: a layer broke in two.</span>' : '') +
      (S.path.warn ? '<br><span class="warn">' + S.path.warn + '.</span>' : '')
    : 'Nothing sliced yet.');
  const q = bounds();
  setH('h-out', (S.path
    ? 'Centred on X' + GC.originX + ' Y' + GC.originY + ' · ' +
      inch(q.x1-q.x0) + ' × ' + inch(q.y1-q.y0) + ' × ' + inch(S.path.top) + ' in'
    : 'Slice first for the G-code and the plan.') +
    (S.objects.length
      ? '<br>The STL is the booleaned planter: the same rings the wall prints from, moved by ' +
        'the same relief, so it is the surface the machine will make rather than an idealised ' +
        'one. Closed across the bottom, open at the rim. It does not need a slice.'
      : ''));
}

/* ══════════════════════════════════════════════════════════════════
   9 · POINTER
   ══════════════════════════════════════════════════════════════════ */
let drag = null, spaceDown = false;
viewEl.addEventListener('pointerdown', e => {
  if(e.button === 1 || spaceDown){
    drag = { kind:'pan', sx:e.clientX, sy:e.clientY, tx:S.tx, ty:S.ty, tz:S.tz };
    dragging = true; viewEl.setPointerCapture(e.pointerId); return;
  }
  if(e.button !== 0) return;
  viewEl.setPointerCapture(e.pointerId);
  drag = { kind:'orbit', sx:e.clientX, sy:e.clientY, az:S.az, el:S.el, moved:0 };
  dragging = true;
});
addEventListener('pointermove', e => {
  if(!drag) return;
  if(drag.kind === 'pan'){
    const b = basis(), k = A.scale/Math.max(vh,1);
    const dx = -(e.clientX - drag.sx)*k, dy = (e.clientY - drag.sy)*k;
    S.tx = drag.tx + b.right[0]*dx + b.up[0]*dy;
    S.ty = drag.ty + b.right[1]*dx + b.up[1]*dy;
    S.tz = drag.tz + b.right[2]*dx + b.up[2]*dy;
    return;
  }
  if(drag.kind === 'orbit'){
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
    if(drag.moved > 3){
      S.az = drag.az + dx*0.008;
      S.el = Math.max(-20*RAD, Math.min(89*RAD, drag.el + dy*0.006));
    }
  }
});
addEventListener('pointerup', e => {
  if(drag && drag.kind === 'orbit' && drag.moved <= 3 && S.tool === 'role'){
    const r = viewEl.getBoundingClientRect();
    const o = hitObject(e.clientX - r.left, e.clientY - r.top);
    if(o){
      /* clicking cycles what a thing is: the drawing flips, and
         anything set aside comes back as a deboss */
      const nextRole = o.role === 'deboss' ? 'emboss' : o.role === 'emboss' ? 'off' :
                       o.role === 'off' ? 'deboss' : 'base';
      if(o.role === 'base') say('That is the planter. Set another one base to change it.');
      else { setRole(o, nextRole); say((o.name || 'object') + ' · ' + nextRole); }
    }
  }
  drag = null; dragging = false; setCursor(); sync();
});
viewEl.addEventListener('wheel', e => {
  e.preventDefault();
  S.scale = Math.max(20, Math.min(9000, S.scale*Math.exp(e.deltaY*0.0014)));
}, { passive:false });

/* ══════════════════════════════════════════════════════════════════
   10 · SYNC + FRAME
   ══════════════════════════════════════════════════════════════════ */
function sync(){
  const q = bounds(), b = theBase();
  document.getElementById('st-size').textContent = b
    ? Math.round(q.x1-q.x0) + ' × ' + Math.round(q.y1-q.y0) + ' × ' +
      Math.round(S.path ? S.path.top : q.z1-q.z0) + ' mm'
    : '—';
  const t = theTools();
  document.getElementById('st-obj').textContent = b
    ? (t.length + ' on the planter') : '—';
  document.getElementById('st-layers').textContent = S.path ? (S.path.nBase + S.path.nWall) : '—';
  document.getElementById('st-view').textContent = viewLabel();
  syncPanel();
  setHint();
}
let prev = performance.now();
const ease = (c, t, dt, tau) => c + (t-c)*(1 - Math.exp(-dt/tau));
function frame(t){
  const dt = Math.min(0.05, (t-prev)/1000) || 0.016;
  prev = t;
  resize();
  const tau = (drag && drag.kind === 'orbit') ? 0.05 : 0.17;
  A.az = ease(A.az, S.az, dt, tau);
  A.el = ease(A.el, S.el, dt, tau);
  A.scale = ease(A.scale, S.scale, dt, 0.08);
  A.tx = ease(A.tx, S.tx, dt, 0.08);
  A.ty = ease(A.ty, S.ty, dt, 0.08);
  A.tz = ease(A.tz, S.tz, dt, 0.08);
  try { draw(); overlay(); rulers(); }
  catch(err){ if(!frame.cried){ frame.cried = true; console.error(err);
                                say('Something went wrong drawing that frame', true); } }
  requestAnimationFrame(frame);
}

/* ══════════════════════════════════════════════════════════════════
   11 · KEYBOARD
   ══════════════════════════════════════════════════════════════════ */
addEventListener('keydown', e => {
  const t = e.target || document.body;
  const tag = (t.tagName || '').toLowerCase();
  if(t.isContentEditable || tag === 'textarea' ||
     (tag === 'input' && t.type !== 'checkbox' && t.type !== 'range')){
    if(e.key === 'Escape') t.blur();
    return;
  }
  if(e.code === 'Space'){ spaceDown = true; viewEl.style.cursor = 'grab'; e.preventDefault(); return; }
  if(e.metaKey || e.ctrlKey) return;
  const k = e.key.toLowerCase();
  if(k === 'v'){ setTool('orbit'); return; }
  if(k === 'r'){ setTool('role'); return; }
  if(k === 's'){ setTool('sect'); return; }
  if(k === 'i'){ pick.click(); return; }
  if(k === 'f'){ fitView(); say('Fit'); return; }
  if(k === 'g'){ exportGcode(); return; }
  if(k === '1'){ setView('sw'); return; }
  if(k === '2'){ setView('se'); return; }
  if(k === '3'){ setView('ne'); return; }
  if(k === '4'){ setView('nw'); return; }
  if(k === 'p'){ setView('plan'); return; }
  if(e.key === 'Escape'){ setView('sw'); return; }
});
addEventListener('keyup', e => { if(e.code === 'Space'){ spaceDown = false; setCursor(); } });
addEventListener('click', e => { const b = e.target.closest && e.target.closest('button'); if(b) b.blur(); });
document.getElementById('drawer').onclick = () => panel.classList.toggle('open');
addEventListener('resize', () => { buildOpts(); });

/* ══════════════════════════════════════════════════════════════════
   12 · BOOT
   ══════════════════════════════════════════════════════════════════ */
document.documentElement.setAttribute('data-theme','light');
initGL();
resize();
setTool('orbit');
buildPanel();
sync();
requestAnimationFrame(frame);
/* ── the sample ──────────────────────────────────────────────────
   A planter baked into the page, so the plate opens with something
   on it and nothing has to be dragged onto it. Dropping a file of
   your own replaces it. If it is not there, or the fetch fails, the
   plate just opens empty as it always did. */
(function(){
  fetch('sample/planter.fbx')
    .then(function(r){ return r.ok ? r.arrayBuffer() : null; })
    .then(function(buf){
      if(!buf || S.objects.length) return;        // someone got there first
      try { loadBuffer(buf, 'FIELD_planter_1.fbx'); }
      catch(e){ console.error('sample:', e); }
    })
    .catch(function(){});
})();

window.IM1 = { S, A, loadBuffer, slice, gcode, G, FBXR, setView, fitView, buildSkin, skinStl, exportStl,
                redraw(){ resize(); draw(); overlay(); rulers(); } };

})();
