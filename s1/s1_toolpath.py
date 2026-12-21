# -*- coding: utf-8 -*-
"""
MALLEABLE S1 - ribbon shelf toolpath, in Rhino
Noah Taylor / Turf

A port of the two things malleable-s1/index.html does that no Rhino
command does, driven from curves you have already drawn:

  1 LOOPBACK HANDLING.  A stroke of even width traps nothing unless it
    runs back over itself.  Where it does, the outline of the stroke is
    more than one loop - an outside and an island of inside - and no
    single spiral can trace both.  So the drawn line is stopped short as
    it leaves the crossing: a stretch is taken out of the line itself,
    which leaves a round end a kiss clear of the arms it crossed, and
    the void becomes a bay off the outside.  Where nothing crosses - a
    scroll sealed by its own blend - there is no stretch to take, and a
    slit is cut through the wall instead, with a disc given back at the
    stopped end so it comes out round.  Anything that neither opens is
    spliced as a last resort, and the report says so.

  2 THE TOOLPATH.  The outline is contoured half a bead in from the edge
    you drew, which puts the two pass centres a bead-overlap apart - and
    they are not two paths but one closed loop that runs out along one
    side, round the cap and back along the other.  That loop is then
    climbed one layer a lap with the z ramped across the lap, so the
    whole shelf is one unbroken spiral.

WHAT IT DOES NOT DO
    The web app builds the drawing (b-spline through placed points,
    orthogonal snap, corner fillets).  Here the selected curve IS the
    drawing: it is sampled, thinned, and taken as drawn.  Round your own
    corners before you run this - a corner taken to a point is one the
    nozzle cannot walk.

HOW TO RUN
    _RunPythonScript, or open it in the script editor and run.  Select
    the strokes first, or pick them when asked.  Works in both Rhino
    Python flavours (IronPython 2.7 and CPython 3).

    Each curve is treated as one shelf.  It may be drawn in any plane:
    a curve drawn in Front or Right is read as an elevation on the wall,
    with the horizontal in the plane as x and up as y.  The toolpath is
    then laid flat on the bed, rising in world z, because the depth off
    the wall IS the print height.  Set LAY_FLAT = False to leave it
    standing in the plane it was drawn in instead.

    Everything is in millimetres internally.  Your document units are
    read from the file, so a model in centimetres or inches is fine.

SPEED
    Contouring is a marching-squares job on a distance field evaluated
    in Python, so it is seconds, not milliseconds - 10-30s a shelf is
    normal, and the void hunt re-marches up to fourteen times.  Escape
    stops it.  SEARCH_CELL and PATH_CELL are the two dials: raise them
    for a quick look, drop PATH_CELL for a finer path.
"""

from __future__ import division

import math
import os

import Rhino
import Rhino.Geometry as rg
import rhinoscriptsyntax as rs
import scriptcontext as sc


# ──────────────────────────────────────────────────────────────────────
#  SETTINGS - the same numbers the plate carries, in millimetres
# ──────────────────────────────────────────────────────────────────────
S = {
    'bead':   5.0,    # the nozzle opening
    'spread': 6.0,    # what actually lands, once the clay has slumped
    'lap':    0.5,    # how far the two passes overlap
    'layer':  2.5,    # layer height
    'depth':  110.0,  # mm off the wall, which is the print height
    'blend':  7.0,    # the arc kernel's radius where two strands meet
    'inlet':  0.0,    # air at a stop; zero and the two ends come to a kiss
}

LAY_FLAT    = True    # True: on the bed, rising in world z.  False: in the drawing's plane
SEARCH_CELL = 1.5     # mm, the grid the void hunt marches on
PATH_CELL   = 0.8     # mm, the grid the final contour marches on
DRAW_PROFILE = True   # the one closed loop, at the first layer
DRAW_CUTS    = True   # the slit lines, so you can see where it opened the voids
WRITE_GCODE  = False  # Klipper / Ginger, one file a shelf
ASK          = True   # show the settings dialog before running

MAXSEG = 1400         # segments one drawn line may hold
MAXCUT = 8            # slits one shelf may take
BUILD  = 250.0        # the design envelope, all three axes, mm
PAD    = 12.0         # empty field around a shelf, mm

# The Ginger.  Klipper, not Marlin: E is a volume, and the print is
# bracketed by START_PRINT and END_PRINT.  Every number is read off a
# shelf this machine actually printed.
GC = {
    'bedTemp': 75, 'zoneTemp': 190,
    'speed': 11.0, 'travelSpeed': 11.0, 'zSpeed': 33.3,
    'accelPrint': 500, 'accelTravel': 1000, 'scv': 3,
    'pa': 0.30, 'paSmooth': 0.50,
    'rotExtruder': 456, 'rotMixer': 8000,
    'maxVol': 200.0, 'fan': 0,
    'zhop': 1.50,
    'purgeLayer': 2, 'purgePark': 10000, 'purgeLength': 500,
    'purgeSpeed': 400, 'purgeQty': 5000,
    'parkRaise': 100.0, 'parkStep': 1.0, 'parkRetract': 100.0,
    'originX': 500.0, 'originY': 500.0,
}


# ── the numbers the stroke is made of ─────────────────────────────────
# Two beads, overlapped, is the wall.  Everything else follows from it.
# Every distance here is a distance between laid beads, so all of them
# are measured in the laid width, never the nozzle's.
def bw():        return max(S['bead'], S['spread'])          # 6.0 at the defaults
def stroke_mm(): return max(bw(), 2*bw() - S['lap'])         # 11.5 at the defaults
def half_w():    return stroke_mm()/2.0
def pass_off():  return (bw() - S['lap'])/2.0                # +-2.75
def inset_u():   return bw()/2.0                             # half a bead in from the edge
def blend_r():   return min(S['blend'], 16.0)
def knot_r():    return min(blend_r(), half_w()*0.8)
# Far enough along the path that a neighbouring stretch is not just 'the
# line itself' a moment earlier.  Below this the blend would eat its own
# tail and fatten every straight.
def gap_s():     return 2*(blend_r() + half_w()) + 10.0
def inlet_gap():  return max(0.5, S['inlet'])                # a kiss is a hairline, never nothing
def inlet_half(): return inlet_gap()/2.0


def out(msg):
    Rhino.RhinoApp.WriteLine(msg)


# ══════════════════════════════════════════════════════════════════════
#  1 - SMALL GEOMETRY
# ══════════════════════════════════════════════════════════════════════
def pt_seg_d(px, py, ax, ay, bx, by):
    vx = bx - ax
    vy = by - ay
    l2 = vx*vx + vy*vy
    t = ((px-ax)*vx + (py-ay)*vy)/l2 if l2 > 1e-18 else 0.0
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    return math.hypot(px - (ax + vx*t), py - (ay + vy*t))


def seg_seg_d(ax, ay, bx, by, cx, cy, dx, dy):
    """Closest the two segments come, zero where they cross."""
    rx = bx - ax
    ry = by - ay
    sx = dx - cx
    sy = dy - cy
    den = rx*sy - ry*sx
    if abs(den) > 1e-14:
        ex = cx - ax
        ey = cy - ay
        t = (ex*sy - ey*sx)/den
        u = (ex*ry - ey*rx)/den
        if 0.0 <= t <= 1.0 and 0.0 <= u <= 1.0:
            return 0.0
    return min(pt_seg_d(ax, ay, cx, cy, dx, dy),
               pt_seg_d(bx, by, cx, cy, dx, dy),
               pt_seg_d(cx, cy, ax, ay, bx, by),
               pt_seg_d(dx, dy, ax, ay, bx, by))


def rdp(v, eps):
    """Ramer-Douglas-Peucker, iterative so a dense line cannot blow the stack."""
    n = len(v)
    if n < 3:
        return [(q[0], q[1]) for q in v]
    keep = [False]*n
    keep[0] = keep[n-1] = True
    st = [(0, n-1)]
    while st:
        a, b = st.pop()
        if b <= a + 1:
            continue
        ax, ay = v[a]
        ex = v[b][0] - ax
        ey = v[b][1] - ay
        l2 = ex*ex + ey*ey
        far = -1
        fd = eps
        for i in range(a+1, b):
            px = v[i][0] - ax
            py = v[i][1] - ay
            t = (px*ex + py*ey)/l2 if l2 > 1e-18 else 0.0
            if t < 0.0:
                t = 0.0
            elif t > 1.0:
                t = 1.0
            d = math.hypot(px - ex*t, py - ey*t)
            if d > fd:
                fd = d
                far = i
        if far < 0:
            continue
        keep[far] = True
        st.append((a, far))
        st.append((far, b))
    return [v[i] for i in range(n) if keep[i]]


def densify(v, step):
    if len(v) < 2:
        return [(q[0], q[1]) for q in v]
    res = [(v[0][0], v[0][1])]
    for i in range(1, len(v)):
        ax, ay = v[i-1]
        bx, by = v[i]
        length = math.hypot(bx-ax, by-ay)
        k = max(1, int(round(length/step)))
        for j in range(1, k+1):
            t = j/float(k)
            res.append((ax + (bx-ax)*t, ay + (by-ay)*t))
    return res


class Grid(object):
    """Segments binned into square cells, for bounded nearest and
    along-a-line queries.  A segment goes in every cell its bounding box
    spans, so anything within r of a point, or crossing a line, is found
    from the cells that point or line touches."""

    def __init__(self, segs, cell):
        self.cell = float(cell)
        self.segs = segs
        self.bins = {}
        c = self.cell
        flo = math.floor
        for i, s in enumerate(segs):
            gx0 = int(flo(min(s[0], s[2])/c))
            gx1 = int(flo(max(s[0], s[2])/c))
            gy0 = int(flo(min(s[1], s[3])/c))
            gy1 = int(flo(max(s[1], s[3])/c))
            for gi in range(gx0, gx1+1):
                for gj in range(gy0, gy1+1):
                    self.bins.setdefault((gi, gj), []).append(i)

    def near(self, x, y, r):
        c = self.cell
        flo = math.floor
        hit = set()
        for gi in range(int(flo((x-r)/c)), int(flo((x+r)/c)) + 1):
            for gj in range(int(flo((y-r)/c)), int(flo((y+r)/c)) + 1):
                b = self.bins.get((gi, gj))
                if b:
                    hit.update(b)
        return hit

    def along(self, ax, ay, bx, by):
        c = self.cell
        flo = math.floor
        hit = set()
        n = max(1, int(math.hypot(bx-ax, by-ay)/(c*0.5)) + 1)
        for k in range(n+1):
            t = k/float(n)
            gi = int(flo((ax + (bx-ax)*t)/c))
            gj = int(flo((ay + (by-ay)*t)/c))
            for a in (gi-1, gi, gi+1):
                for d in (gj-1, gj, gj+1):
                    b = self.bins.get((a, d))
                    if b:
                        hit.update(b)
        return hit


# ══════════════════════════════════════════════════════════════════════
#  2 - THE RIBBON
# ══════════════════════════════════════════════════════════════════════
class Rib(object):
    def __init__(self, pts2, name):
        self.name = name
        self.raw = pts2
        self.pts = []
        self.segs = []
        self.cum = []
        self.len = 0.0
        self.box = [0.0, 0.0, 0.0, 0.0]
        self.inner = [0.0, 0.0, 0.0, 0.0]
        self.grid = None
        self.inlets = None    # the slits, twelve numbers each
        self.gaps = None      # stretches taken out of the drawn line, as [s0, s1]
        self.live = None
        self.open = 0.0       # extra air a stop has asked for
        self.field = None
        build(self)


def build(o):
    v = [(q[0], q[1]) for q in o.raw]
    if len(v) >= 2:
        v = rdp(densify(v, 0.8), 0.12)
        guard = 0
        while len(v) > MAXSEG and guard < 6:
            guard += 1
            v = rdp(v, 0.12*(2.4**guard))
        if len(v) > MAXSEG:
            v = [v[i] for i in range(len(v)) if i % 2 == 0 or i == len(v)-1]
    o.pts = v
    cum = [0.0]
    for i in range(1, len(v)):
        cum.append(cum[i-1] + math.hypot(v[i][0]-v[i-1][0], v[i][1]-v[i-1][1]))
    segs = []
    for i in range(len(v)-1):
        segs.append((v[i][0], v[i][1], v[i+1][0], v[i+1][1], cum[i], cum[i+1]))
    o.segs = segs
    o.cum = cum
    o.len = cum[-1] if cum else 0.0
    o.grid = Grid(segs, 10.0) if segs else None
    if v:
        xs = [q[0] for q in v]
        ys = [q[1] for q in v]
        x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    else:
        x0 = y0 = x1 = y1 = 0.0
    m = half_w() + blend_r() + PAD
    # The marched square has to be square, or the two axes resolve at
    # different scales and a horizontal edge reads coarser than a
    # vertical one.
    cx = (x0+x1)/2.0
    cy = (y0+y1)/2.0
    hs = max(x1-x0, y1-y0)/2.0 + m
    o.box = [cx-hs, cy-hs, cx+hs, cy+hs]
    o.inner = [x0, y0, x1, y1]


# ══════════════════════════════════════════════════════════════════════
#  3 - THE FIELD
#  The signed distance to the stroke: the line swept by one disc, less
#  the stretches taken out of it, less the slits, plus the cap a stopped
#  end is owed.
# ══════════════════════════════════════════════════════════════════════
def cut_inlets(d, x, y, cuts):
    """material MINUS the slot, PLUS the disc a stopped end is owed.  The
    slot is lopsided on purpose: a stroke deep on the side that stops, so
    a disc fits inside it, and a hairline on the side that stays, so the
    crossing keeps the shape it had."""
    for c in cuts:
        vx = c[2]-c[0]
        vy = c[3]-c[1]
        length = math.hypot(vx, vy)
        if not length > 1e-9:
            continue
        ex = vx/length
        ey = vy/length
        nx = -ey
        ny = ex
        px = x-c[0]
        py = y-c[1]
        u = px*ex + py*ey
        q = px*nx + py*ny
        slot = min(min(u, length-u), min(q + c[8], c[9] - q))
        if slot > d:
            d = slot
        if c[10] > 0:
            d = min(d, math.hypot(x-c[4], y-c[5]) - c[10])
        if c[11] > 0:
            d = min(d, math.hypot(x-c[6], y-c[7]) - c[11])
    return d


def lean(p, q):
    """How much of the blend two strands have earned.  Running alongside,
    they are a scroll closing on itself and the fillet is the point.
    Crossing, they are a knot, and a knot is two lines laid over each
    other - it meets in a corner, not a fillet.  The sine between them
    tells which, and the handover is soft."""
    ax = p[2]-p[0]
    ay = p[3]-p[1]
    bx = q[2]-q[0]
    by = q[3]-q[1]
    la = math.hypot(ax, ay)
    lb = math.hypot(bx, by)
    if not la > 1e-9 or not lb > 1e-9:
        return 0.0
    sn = abs(ax*by - ay*bx)/(la*lb)
    t = (sn - 0.20)/0.30
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    return t*t*(3 - 2*t)


def live_segs(o):
    """The line as the field sees it: what was drawn, less the stretches
    taken out of it."""
    if o.live is not None:
        return o.live
    if not o.gaps:
        return o.segs
    res = []
    for s in o.segs:
        parts = [(s[4], s[5])]
        for g in o.gaps:
            nxt = []
            for pr in parts:
                if g[1] <= pr[0] or g[0] >= pr[1]:
                    nxt.append(pr)
                    continue
                if pr[0] < g[0]:
                    nxt.append((pr[0], g[0]))
                if pr[1] > g[1]:
                    nxt.append((g[1], pr[1]))
            parts = nxt
        length = s[5] - s[4]
        for pr in parts:
            if pr[1] - pr[0] < 1e-9:
                continue
            fa = (pr[0]-s[4])/length if length > 1e-12 else 0.0
            fb = (pr[1]-s[4])/length if length > 1e-12 else 1.0
            res.append((s[0] + (s[2]-s[0])*fa, s[1] + (s[3]-s[1])*fa,
                        s[0] + (s[2]-s[0])*fb, s[1] + (s[3]-s[1])*fb,
                        pr[0], pr[1]))
    o.live = res
    return res


def field_fn(o):
    """The two-pass distance, point by point.  A uniform grid of segment
    buckets keeps it quick, and the search is capped: past thirty
    centimetres the answer is only ever 'outside'."""
    segs = live_segs(o)
    box = o.box
    cell = 10.0
    cap = 3
    nx = max(1, int(math.ceil((box[2]-box[0])/cell)))
    ny = max(1, int(math.ceil((box[3]-box[1])/cell)))
    bx0 = box[0]
    by0 = box[1]
    bins = [[] for _ in range(nx*ny)]
    # ax, ay, vx, vy, inv_l2, s0, ds
    pre = []
    for s in segs:
        vx = s[2]-s[0]
        vy = s[3]-s[1]
        l2 = vx*vx + vy*vy
        pre.append((s[0], s[1], vx, vy, (1.0/l2 if l2 > 1e-14 else 0.0), s[4], s[5]-s[4]))

    def ci(x):
        i = int((x-bx0)/cell)
        return 0 if i < 0 else (nx-1 if i > nx-1 else i)

    def cj(y):
        j = int((y-by0)/cell)
        return 0 if j < 0 else (ny-1 if j > ny-1 else j)

    for i, s in enumerate(segs):
        j0 = cj(min(s[1], s[3]))
        j1 = cj(max(s[1], s[3]))
        q0 = ci(min(s[0], s[2]))
        q1 = ci(max(s[0], s[2]))
        for j in range(j0, j1+1):
            row = j*nx
            for q in range(q0, q1+1):
                bins[row+q].append(i)

    half = half_w()
    kr = blend_r()
    gap = gap_s()
    kn = knot_r()
    cuts = o.inlets if o.inlets else None
    trims = o.gaps if o.gaps else None

    # Arclength as the line that is LEFT measures it: the stretch taken
    # out of it does not count towards how far apart two strands are.  So
    # the two sides of a stop read as what they are - this same line a
    # moment earlier - and are never blended into each other.
    if trims:
        def sep_s(u, w):
            lo = u if u < w else w
            hi = w if u < w else u
            d = hi - lo
            for t in trims:
                o0 = lo if lo > t[0] else t[0]
                o1 = hi if hi < t[1] else t[1]
                if o1 > o0:
                    d -= o1 - o0
            return d
    else:
        def sep_s(u, w):
            return abs(u - w)

    # And a stopped end is never carried into anything.  Where the line
    # stops, every point of the cap answers with the same arclength, so
    # asking whether a strand is within a bead of that boundary is asking
    # whether it is the cap.  Fillet it and the kiss welds shut.
    cap_s = pass_off()
    if trims:
        def at_end(u):
            for t in trims:
                if abs(u - t[0]) < cap_s or abs(u - t[1]) < cap_s:
                    return True
            return False
    else:
        def at_end(u):
            return False

    sqrt = math.sqrt
    hyp = math.hypot

    def raw(x, y):
        i0 = ci(x)
        j0 = cj(y)
        d1 = 1e9
        s1 = 0.0
        n1 = -1
        for r in range(0, cap+1):
            if d1 < 1e8 and (r-1)*cell > d1:
                break
            for j in range(j0-r, j0+r+1):
                if j < 0 or j >= ny:
                    continue
                dj = abs(j-j0)
                row = j*nx
                for q in range(i0-r, i0+r+1):
                    if q < 0 or q >= nx:
                        continue
                    if r > 0 and dj != r and abs(q-i0) != r:
                        continue
                    for b in bins[row+q]:
                        ax, ay, vx, vy, inv, s0, ds = pre[b]
                        wx = x-ax
                        wy = y-ay
                        t = (wx*vx + wy*vy)*inv
                        if t < 0.0:
                            t = 0.0
                        elif t > 1.0:
                            t = 1.0
                        px = wx - vx*t
                        py = wy - vy*t
                        d = sqrt(px*px + py*py)
                        if d < d1:
                            d1 = d
                            s1 = s0 + ds*t
                            n1 = b
        if d1 > 1e8:
            return cap*cell
        a = d1 - half
        if not kr > 1e-5 or a >= kr:
            return a
        # a second strand, far enough along the line to be a different one
        reach = d1 + kr + cell
        d2 = 1e9
        n2 = -1
        s2 = 0.0
        for j in range(cj(y-reach), cj(y+reach)+1):
            row = j*nx
            for q in range(ci(x-reach), ci(x+reach)+1):
                for b in bins[row+q]:
                    ax, ay, vx, vy, inv, s0, ds = pre[b]
                    wx = x-ax
                    wy = y-ay
                    t = (wx*vx + wy*vy)*inv
                    if t < 0.0:
                        t = 0.0
                    elif t > 1.0:
                        t = 1.0
                    px = wx - vx*t
                    py = wy - vy*t
                    d = sqrt(px*px + py*py)
                    if d < d2:
                        s = s0 + ds*t
                        if sep_s(s, s1) >= gap:
                            d2 = d
                            n2 = b
                            s2 = s
        if n2 < 0 or at_end(s1) or at_end(s2):
            return a
        krl = kr - (kr - min(kr, kn))*lean(segs[n1], segs[n2])
        if not krl > 1e-5 or a >= krl:
            return a
        bb = d2 - half
        ua = krl-a if krl > a else 0.0
        ub = krl-bb if krl > bb else 0.0
        return max(krl, min(a, bb)) - hyp(ua, ub)

    if cuts:
        def with_cuts(x, y):
            return cut_inlets(raw(x, y), x, y, cuts)
        return with_cuts
    return raw


# ══════════════════════════════════════════════════════════════════════
#  4 - WHERE TO CUT
# ══════════════════════════════════════════════════════════════════════
def _bin_pts(v, cell):
    grid = {}
    flo = math.floor
    for i in range(len(v)-1):
        ax, ay = v[i]
        bx, by = v[i+1]
        for gi in range(int(flo(min(ax, bx)/cell)), int(flo(max(ax, bx)/cell))+1):
            for gj in range(int(flo(min(ay, by)/cell)), int(flo(max(ay, by)/cell))+1):
                grid.setdefault((gi, gj), []).append(i)
    return grid


def _pt_pairs(v, cell):
    """Candidate pairs (i, j), j > i, whose segments share a cell.  Asked
    of the spans, not the vertices: at a clean X the nearest two vertices
    can sit a stroke and a half apart while the line passes through
    zero."""
    grid = _bin_pts(v, cell)
    flo = math.floor
    seen = set()
    for i in range(len(v)-1):
        ax, ay = v[i]
        bx, by = v[i+1]
        gx0 = int(flo(min(ax, bx)/cell))
        gx1 = int(flo(max(ax, bx)/cell))
        gy0 = int(flo(min(ay, by)/cell))
        gy1 = int(flo(max(ay, by)/cell))
        for gi in range(gx0-1, gx1+2):
            for gj in range(gy0-1, gy1+2):
                for j in grid.get((gi, gj), ()):
                    if j <= i:
                        continue
                    k = (i, j)
                    if k in seen:
                        continue
                    seen.add(k)
                    yield i, j


def touches_itself(o):
    """A tube of even width traps nothing unless it runs back over
    itself, so before contouring anything, ask the cheap question: does
    the line ever come within a stroke of a stretch of itself it has long
    since left behind?  Nearly every drawing answers no."""
    v = o.pts
    cum = o.cum
    if not v or len(v) < 8:
        return False
    th = stroke_mm() + 2*blend_r() + 1.0
    sep = th*1.05
    for i, j in _pt_pairs(v, th):
        if cum[j] - cum[i+1] <= sep:
            continue
        if seg_seg_d(v[i][0], v[i][1], v[i+1][0], v[i+1][1],
                     v[j][0], v[j][1], v[j+1][0], v[j+1][1]) < th:
            return True
    return False


def self_nodes(o):
    """Where the line crosses itself.  A void is nearly always closed by
    a crossing, and the crossing is the place to open it again: four arms
    meet, the material is thickest, and a notch taken out of a knot reads
    as part of the knot.  The thinnest neck is the opposite - the most
    conspicuous place to nick and the worst place to weaken."""
    v = o.pts
    cum = o.cum
    res = []
    if not v or len(v) < 8:
        return res
    sep = gap_s()
    for i, j in _pt_pairs(v, stroke_mm() + 2*blend_r() + 1.0):
        if j < i + 2 or cum[j] - cum[i] <= sep:
            continue
        ax, ay = v[i]
        bx = v[i+1][0] - ax
        by = v[i+1][1] - ay
        cx, cy = v[j]
        dx = v[j+1][0] - cx
        dy = v[j+1][1] - cy
        den = bx*dy - by*dx
        if abs(den) < 1e-12:
            continue
        ex = cx - ax
        ey = cy - ay
        t = (ex*dy - ey*dx)/den
        u = (ex*by - ey*bx)/den
        if t < 0 or t > 1 or u < 0 or u > 1:
            continue
        la = math.hypot(bx, by) or 1.0
        lb = math.hypot(dx, dy) or 1.0
        res.append({'x': ax + bx*t, 'y': ay + by*t,
                    'sa': cum[i] + la*t, 'sb': cum[j] + lb*u})
    res.sort(key=lambda n: n['sb'] - n['sa'])
    return res


def at_s(o, s):
    cum = o.cum
    v = o.pts
    n = len(cum)
    if not n > 1:
        return (0.0, 0.0)
    if s <= 0:
        return v[0]
    if s >= cum[n-1]:
        return v[n-1]
    lo = 0
    hi = n-1
    while hi - lo > 1:
        m = (lo+hi)//2
        if cum[m] <= s:
            lo = m
        else:
            hi = m
    f = (s - cum[lo])/((cum[hi] - cum[lo]) or 1.0)
    return (v[lo][0] + (v[hi][0]-v[lo][0])*f, v[lo][1] + (v[hi][1]-v[lo][1])*f)


def trim_run(o, s0, direction, need, lim):
    """How far the loop has to be cut back before the end left standing
    is a kiss clear of the arms it crossed.  Scanned rather than solved:
    a knot can be at any angle.  The strand just behind the cut is not
    counted - it is this same line, a moment earlier - so what the end
    measures itself against is the knot proper."""
    skip = gap_s()
    segs = o.segs
    grid = o.grid
    t = 0.2
    while t <= lim:
        lo = s0 if direction > 0 else s0 - t - skip
        hi = s0 + t + skip if direction > 0 else s0
        ex, ey = at_s(o, s0 + direction*t)
        d = need
        for i in grid.near(ex, ey, need):
            g = segs[i]
            if g[5] > lo and g[4] < hi:
                continue
            q = pt_seg_d(ex, ey, g[0], g[1], g[2], g[3])
            if q < d:
                d = q
        if d >= need:
            return t
        t += 0.2
    return 0.0


def trim_for(o, node):
    """Both ends of the loop are candidates - stop it as it leaves the
    knot, or as it comes back - and the shorter stretch wins.  Standing
    clear of the knot is not always enough on its own: where a third pass
    lies over the stretch being taken out, the notch fills itself back
    in, so each end also offers a stroke or two more in reserve.  Which
    of them is taken is settled by marching the contour."""
    need = stroke_mm() + inlet_gap() + o.open
    span = node['sb'] - node['sa']
    st = stroke_mm()
    lim = min(span*0.45, st*8)
    res = []
    ta = trim_run(o, node['sa'], 1, need, lim)
    tb = trim_run(o, node['sb'], -1, need, lim)
    for g in [v*st for v in (0.0, 0.25, 0.6, 1.2)]:
        if ta and ta + g <= lim:
            res.append([node['sa'], node['sa'] + ta + g])
        if tb and tb + g <= lim:
            res.append([node['sb'] - tb - g, node['sb']])
    res.sort(key=lambda p: p[1]-p[0])
    return res[:6]


def nearest_to(pts, q):
    bi = -1
    bd = 1e30
    for i, p in enumerate(pts):
        dx = p[0]-q[0]
        dy = p[1]-q[1]
        d = dx*dx + dy*dy
        if d < bd:
            bd = d
            bi = i
    return bi


def through_cut(a, b, ext):
    """a to b, run a little past both ends so the slit breaks through."""
    dx = b[0]-a[0]
    dy = b[1]-a[1]
    length = math.hypot(dx, dy)
    if not length > 1e-6:
        return None
    dx /= length
    dy /= length
    return [a[0]-dx*ext, a[1]-dy*ext, b[0]+dx*ext, b[1]+dy*ext]


def arms_cut(c, segs, grid):
    """How many strands the slit severs, and where.  One is what opens a
    void and leaves the drawing in one piece; two would cut a crossing
    clean in half and leave two drawings."""
    ax = c[0]
    ay = c[1]
    bx = c[2]-ax
    by = c[3]-ay
    k = 0
    hit = None
    for i in grid.along(c[0], c[1], c[2], c[3]):
        s = segs[i]
        dx = s[2]-s[0]
        dy = s[3]-s[1]
        den = bx*dy - by*dx
        if abs(den) < 1e-12:
            continue
        ex = s[0]-ax
        ey = s[1]-ay
        t = (ex*dy - ey*dx)/den
        u = (ex*by - ey*bx)/den
        if t < 0 or t > 1 or u < 0 or u > 1:
            continue
        k += 1
        if k > 1:
            return k, None
        length = math.hypot(dx, dy) or 1.0
        hit = (ax + bx*t, ay + by*t, dx/length, dy/length)
    return k, hit


def cap_cut(c, segs, grid, node, f0):
    """The cap: a disc of the stroke's radius on the strand's own
    centreline, set so its near edge stands exactly the clearance off the
    face opposite.  The side the knot is on is left alone - that is what
    the end kisses.  Too oblique a crossing for a disc to cap it and the
    cut keeps the plain hairline."""
    h0 = inlet_half()
    plain = list(c) + [0.0, 0.0, 0.0, 0.0, h0, h0, 0.0, 0.0]
    n, hit = arms_cut(c, segs, grid)
    if n != 1:
        return plain
    vx = c[2]-c[0]
    vy = c[3]-c[1]
    length = math.hypot(vx, vy)
    if not length > 1e-9:
        return None
    nx = -vy/length
    ny = vx/length
    tn = hit[2]*nx + hit[3]*ny
    if abs(tn) < 0.3:
        return plain
    h = half_w()
    lo = h*0.8
    hi = h*1.25

    # The disc has to be as big as the material it caps, or the corners
    # the slot took off are not given back and the end is left with an
    # ear.  So fit it: sit it where its near edge stands the clearance off
    # the opposite face, read how much room is there, and settle.
    def fit(sign):
        r = h
        p = (hit[0], hit[1])
        for _ in range(5):
            k = sign*(h0 + r)/tn
            p = (hit[0] + hit[2]*k, hit[1] + hit[3]*k)
            rr = -f0(p[0], p[1])
            if rr < lo:
                rr = lo
            elif rr > hi:
                rr = hi
            done = abs(rr - r) < 0.04
            r = rr
            if done:
                break
        return p, r, h0 + r

    # Only a crossing earns a cap.  A slit through a plain wall - a
    # scroll sealed by its own blend - has no end to show, and widening it
    # there only walks the slot into the next turn of the spiral.
    if not node:
        return plain
    qn = (node['x']-c[0])*nx + (node['y']-c[1])*ny
    p, r, w = fit(-1 if qn > 0 else 1)
    if qn > 0:
        return list(c) + [p[0], p[1], p[0], p[1], w, h0, 0.0, r]
    return list(c) + [p[0], p[1], p[0], p[1], h0, w, r, 0.0]


def find_inlets(o):
    """Contour the stroke as drawn.  One loop and the drawing is already a
    single line.  More than one and every loop after the first is a void.
    A void is nearly always shut by a crossing, so the honest way to open
    it is to stop the loop short as it leaves the knot.  Where nothing
    crosses, the old slit through the wall stands in.  Each void opened
    counts as outside for the next, so two in a row are reached one after
    another."""
    o.inlets = None
    o.gaps = None
    o.live = None
    if len(o.segs) < 2 or not touches_itself(o):
        return None
    box = o.box
    inset = inset_u()
    res = max(64, min(520, int(round((box[2]-box[0])/SEARCH_CELL))))

    def march():
        o.live = None
        f = field_fn(o)
        loops = iso_loops(lambda x, y: f(x, y) + inset, box[0], box[2], box[1], box[3], res)
        return [l for l in loops if len(l) > 6 and loop_len(l) > pass_off()*8]

    loops = march()
    if len(loops) < 2:
        return None
    nodes = self_nodes(o)

    # Try the knots first, shortest stretch first, and keep only what
    # actually brings the count down - a knot that borders no void has
    # nothing to open, and taking a stretch out of it would only put a
    # notch where none was wanted.
    gaps = []
    o.gaps = gaps
    budget = 14
    for node in nodes:
        if len(loops) < 2 or len(gaps) >= MAXCUT or budget <= 0:
            break
        for g in trim_for(o, node):
            budget -= 1
            if budget < 0:
                break
            gaps.append(g)
            after = march()
            if len(after) < len(loops):
                loops = after
                break
            gaps.pop()
    if not gaps:
        o.gaps = None
    o.live = None
    if len(loops) < 2:
        return None

    # whatever is still enclosed gets the slit
    f0 = field_fn(o)
    segs = live_segs(o)
    sgrid = Grid(segs, 10.0)
    loops.sort(key=loop_len, reverse=True)
    ext = inset + 0.6                            # past the inset contour, out through the face
    reach = stroke_mm() + 2*blend_r() + 20.0     # a node this void actually borders
    wide = stroke_mm() + 4*blend_r() + 60.0      # and not so wide it is a gash
    cuts = []
    m = resample_closed(loops[0], 0.8)
    for q in range(1, len(loops)):
        if len(cuts) >= MAXCUT:
            break
        b = resample_closed(loops[q], 0.8)
        if len(b) < 4:
            continue
        cut = None
        knot = None
        best = 1e30
        for node in nodes:
            ia = nearest_to(b, (node['x'], node['y']))
            if ia < 0 or math.hypot(b[ia][0]-node['x'], b[ia][1]-node['y']) > reach:
                continue
            a0 = b[ia]
            # Open air near the node, nearest first.  The nearest of all
            # is often straight across the knot - two arms, which would
            # leave two drawings - so walk out until one lands that severs
            # a single arm, and that one is the shortest that can.
            near = []
            for i in range(0, len(m), 3):
                length = math.hypot(m[i][0]-a0[0], m[i][1]-a0[1])
                if length <= wide and length < best:
                    near.append((length, i))
            near.sort()
            for k in range(min(len(near), 300)):
                c = through_cut(a0, m[near[k][1]], ext)
                if not c or arms_cut(c, segs, sgrid)[0] != 1:
                    continue
                best = near[k][0]
                cut = c
                knot = node
                break
        if not cut:
            bi, bj = nearest_pair(m, b)
            cut = through_cut(m[bi], b[bj], ext)
        if not cut:
            continue
        done = cap_cut(cut, segs, sgrid, knot, f0)
        if done:
            cuts.append(done)
        m = m + b                 # joined now, so the next void may cut to either
    o.inlets = cuts if cuts else None
    return o.inlets


def rib_field(o):
    if o.field is None:
        find_inlets(o)
        o.field = field_fn(o)
    return o.field


# ══════════════════════════════════════════════════════════════════════
#  5 - CONTOURING
# ══════════════════════════════════════════════════════════════════════
def iso_loops(sample, x0, x1, y0, y1, res):
    """Marching squares, with the crossing named by the grid edge it sits
    on.  Matching vertices by rounded coordinates lets one point reached
    from two neighbouring cells read as two names, and every contour comes
    apart into open scraps - so they are named by edge instead."""
    nx = max(8, int(res))
    ny = max(8, int(round(res*(y1-y0)/max(x1-x0, 1e-6))))
    dx = (x1-x0)/nx
    dy = (y1-y0)/ny
    w = nx+1
    g = [0.0]*(w*(ny+1))
    for j in range(ny+1):
        row = j*w
        py = y0 + j*dy
        for i in range(nx+1):
            g[row+i] = sample(x0 + i*dx, py)
        if j % 16 == 0:
            sc.escape_test()
    pos = {}
    segs = []

    def ip(a, b):
        return a/(a-b)

    for j in range(ny):
        for i in range(nx):
            o = j*w+i
            v0 = g[o]
            v1 = g[o+1]
            v2 = g[o+w+1]
            v3 = g[o+w]
            c = 0
            if v0 < 0:
                c |= 8
            if v1 < 0:
                c |= 4
            if v2 < 0:
                c |= 2
            if v3 < 0:
                c |= 1
            if c == 0 or c == 15:
                continue
            # the crossing is named by the grid edge, horizontal or vertical
            def e0():
                k = 2*(j*w+i)
                if k not in pos:
                    pos[k] = (x0 + (i + ip(v0, v1))*dx, y0 + j*dy)
                return k

            def e1():
                k = 2*(j*w+i+1)+1
                if k not in pos:
                    pos[k] = (x0 + (i+1)*dx, y0 + (j + ip(v1, v2))*dy)
                return k

            def e2():
                k = 2*((j+1)*w+i)
                if k not in pos:
                    pos[k] = (x0 + (i + ip(v3, v2))*dx, y0 + (j+1)*dy)
                return k

            def e3():
                k = 2*(j*w+i)+1
                if k not in pos:
                    pos[k] = (x0 + i*dx, y0 + (j + ip(v0, v3))*dy)
                return k

            if c == 1:
                segs.append((e3(), e2()))
            elif c == 2:
                segs.append((e2(), e1()))
            elif c == 3:
                segs.append((e3(), e1()))
            elif c == 4:
                segs.append((e0(), e1()))
            elif c == 6:
                segs.append((e0(), e2()))
            elif c == 7:
                segs.append((e3(), e0()))
            elif c == 8:
                segs.append((e0(), e3()))
            elif c == 9:
                segs.append((e0(), e2()))
            elif c == 11:
                segs.append((e0(), e1()))
            elif c == 12:
                segs.append((e3(), e1()))
            elif c == 13:
                segs.append((e1(), e2()))
            elif c == 14:
                segs.append((e3(), e2()))
            elif c == 5:
                if (v0+v1+v2+v3)/4.0 < 0:
                    segs.append((e0(), e3()))
                    segs.append((e2(), e1()))
                else:
                    segs.append((e0(), e1()))
                    segs.append((e3(), e2()))
            elif c == 10:
                if (v0+v1+v2+v3)/4.0 < 0:
                    segs.append((e0(), e1()))
                    segs.append((e3(), e2()))
                else:
                    segs.append((e0(), e3()))
                    segs.append((e2(), e1()))

    link = {}
    for i, sg in enumerate(segs):
        for e in (0, 1):
            link.setdefault(sg[e], []).append((i, e))
    used = [False]*len(segs)
    loops = []
    for i in range(len(segs)):
        if used[i]:
            continue
        used[i] = True
        ids = [segs[i][0], segs[i][1]]
        for grow in (True, False):
            while True:
                tip = ids[-1] if grow else ids[0]
                nxt = None
                for cand in link.get(tip, ()):
                    if not used[cand[0]]:
                        nxt = cand
                        break
                if not nxt:
                    break
                used[nxt[0]] = True
                other = segs[nxt[0]][1-nxt[1]]
                if grow:
                    ids.append(other)
                else:
                    ids.insert(0, other)
        if len(ids) < 4:
            continue
        line = [pos[k] for k in ids]
        if ids[0] != ids[-1]:
            line.append(line[0])
        loops.append(line)
    return loops


def simplify_loop(line, tol):
    if len(line) < 4:
        return line
    return rdp(line, tol)


def refine_loop(loop, f, iso):
    """Marching squares puts a point on a grid edge, which on a cell of
    eight tenths of a millimetre cuts a tenth off the inside of a cap.
    Two Newton steps down the gradient put every point back on the true
    contour, and cost nothing once the loop has been thinned."""
    h = 0.04
    res = []
    for p in loop:
        x = p[0]
        y = p[1]
        for _ in range(3):
            d = f(x, y) + iso
            if abs(d) < 2e-4:
                break
            gx = (f(x+h, y) - f(x-h, y))/(2*h)
            gy = (f(x, y+h) - f(x, y-h))/(2*h)
            g2 = gx*gx + gy*gy
            if g2 < 1e-9:
                break
            x -= d*gx/g2
            y -= d*gy/g2
        res.append((x, y))
    return res


def loop_len(l):
    t = 0.0
    for i in range(1, len(l)):
        t += math.hypot(l[i][0]-l[i-1][0], l[i][1]-l[i-1][1])
    return t


def orient(loop):
    a = 0.0
    for i in range(len(loop)-1):
        a += loop[i][0]*loop[i+1][1] - loop[i+1][0]*loop[i][1]
    return list(reversed(loop)) if a < 0 else list(loop)


def start_at(loop, pt):
    """Restart a loop at the point ON it nearest pt, cut into the edge
    where it falls.  Snapping to a vertex it already had leaves a chord
    the length of one simplified segment at the start of every lap, and
    that chord stacks up the wall as a seam."""
    l = orient(loop)
    if not pt:
        return l
    closed = math.hypot(l[0][0]-l[-1][0], l[0][1]-l[-1][1]) < 1e-9
    body = l[:-1] if closed else l[:]
    n = len(body)
    if n < 3:
        return l
    bi = 0
    bd = 1e9
    bp = None
    for i in range(n):
        a = body[i]
        b = body[(i+1) % n]
        vx = b[0]-a[0]
        vy = b[1]-a[1]
        l2 = vx*vx + vy*vy
        t = ((pt[0]-a[0])*vx + (pt[1]-a[1])*vy)/l2 if l2 > 1e-18 else 0.0
        if t < 0.0:
            t = 0.0
        elif t > 1.0:
            t = 1.0
        px = a[0] + vx*t
        py = a[1] + vy*t
        d = math.hypot(px-pt[0], py-pt[1])
        if d < bd:
            bd = d
            bi = i
            bp = (px, py)
    res = [bp]
    for k in range(1, n+1):
        res.append(body[(bi+k) % n])
    res.append(bp)
    return res


def resample_closed(loop, step):
    length = loop_len(loop)
    if not length > 0:
        return loop[:-1]
    n = max(16, int(round(length/step)))
    res = []
    k = 0
    acc = 0.0

    def seg(i):
        return math.hypot(loop[i+1][0]-loop[i][0], loop[i+1][1]-loop[i][1])

    for i in range(n):
        target = length*i/n
        while k < len(loop)-2 and acc + seg(k) < target:
            acc += seg(k)
            k += 1
        d = seg(k) or 1e-9
        t = (target-acc)/d
        if t < 0.0:
            t = 0.0
        elif t > 1.0:
            t = 1.0
        res.append((loop[k][0] + (loop[k+1][0]-loop[k][0])*t,
                    loop[k][1] + (loop[k+1][1]-loop[k][1])*t))
    return res


def point_in(pt, loop):
    c = False
    n = len(loop)-1
    j = n-1
    for i in range(n):
        yi = loop[i][1]
        yj = loop[j][1]
        if (yi > pt[1]) != (yj > pt[1]):
            if pt[0] < (loop[j][0]-loop[i][0])*(pt[1]-yi)/((yj-yi) or 1e-12) + loop[i][0]:
                c = not c
        j = i
    return c


def signed_area(u):
    a = 0.0
    n = len(u)
    for i in range(n):
        j = (i+1) % n
        a += u[i][0]*u[j][1] - u[j][0]*u[i][1]
    return a


def nearest_pair(a, b):
    """Nearest pair of vertices between two loops, coarse then local, so a
    couple of thousand points a side still costs nothing."""
    sa = max(1, len(a)//160)
    sb = max(1, len(b)//160)
    bi = bj = 0
    bd = float('inf')
    for i in range(0, len(a), sa):
        for j in range(0, len(b), sb):
            dx = a[i][0]-b[j][0]
            dy = a[i][1]-b[j][1]
            d = dx*dx + dy*dy
            if d < bd:
                bd = d
                bi = i
                bj = j
    for i in range(bi-sa, bi+sa+1):
        for j in range(bj-sb, bj+sb+1):
            ii = i % len(a)
            jj = j % len(b)
            dx = a[ii][0]-b[jj][0]
            dy = a[ii][1]-b[jj][1]
            d = dx*dx + dy*dy
            if d < bd:
                bd = d
                bi = ii
                bj = jj
    return bi, bj


def stitch_loops(loops):
    """The backstop.  Any void a slit could not open is spliced into the
    loop around it: the path crosses the wall, goes round the inside, and
    crosses back a bead-spacing further along.  It is a doubled wall, and
    the report says so."""
    if len(loops) < 2:
        return loops[0], 0
    rs_step = 0.5                                  # even, so a splice can step along
    arr = []
    for i, l in enumerate(loops):
        u = resample_closed(l, rs_step)
        # depth says which are solid and which are voids; a void runs the other way
        depth = 0
        for k, other in enumerate(loops):
            if k != i and point_in(l[0], other):
                depth += 1
        if (signed_area(u) > 0) != (depth % 2 == 0):
            u.reverse()
        arr.append(u)
    arr.sort(key=len, reverse=True)
    sk = max(2, int(round(pass_off()*2/rs_step)))   # cross back one pass-spacing along
    m = arr[0]
    bridges = 0
    for q in range(1, len(arr)):
        b = arr[q]
        if len(m) < 2*sk+6 or len(b) < 2*sk+6:
            continue
        bi, bj = nearest_pair(m, b)
        n = len(m)
        mm = len(b)
        res = []
        for k in range(sk, n+1):
            res.append(m[(bi+k) % n])              # round the outside, ending at the crossing
        for k in range(0, mm-sk+1):
            res.append(b[(bj+k) % mm])             # across, round the inside, and back
        m = res
        bridges += 1
    m = list(m)
    m.append(m[0])
    return m, bridges


def self_gap(loop, limit):
    """The closest the wall comes to a DIFFERENT part of itself.  A path
    that turns tightly comes close to itself around the turn, and that is
    a turn, not a doubled wall - so anything within six millimetres of
    path is skipped, and what is left is two passes that really did meet.
    Capped at limit, since every caller only asks whether it is below
    one."""
    n = len(loop)
    if n < 4:
        return limit
    cum = [0.0]*n
    for i in range(1, n):
        cum[i] = cum[i-1] + math.hypot(loop[i][0]-loop[i-1][0], loop[i][1]-loop[i-1][1])
    tot = cum[n-1] or 1.0
    skip = pass_off()*4.8
    cell = limit if limit > 1e-9 else 1.0
    flo = math.floor
    grid = {}
    for i, p in enumerate(loop):
        grid.setdefault((int(flo(p[0]/cell)), int(flo(p[1]/cell))), []).append(i)
    best = limit
    for i, p in enumerate(loop):
        gi = int(flo(p[0]/cell))
        gj = int(flo(p[1]/cell))
        for a in (gi-1, gi, gi+1):
            for d in (gj-1, gj, gj+1):
                for j in grid.get((a, d), ()):
                    if j <= i:
                        continue
                    ds = abs(cum[j]-cum[i])
                    if min(ds, tot-ds) < skip:
                        continue
                    dd = math.hypot(loop[j][0]-p[0], loop[j][1]-p[1])
                    if dd < best:
                        best = dd
    return best


# ══════════════════════════════════════════════════════════════════════
#  6 - THE TOOLPATH
#  Step half a bead in from the edge you drew and the two pass centres
#  fall at +-1.25mm - and they are not two paths at all, they are one
#  closed loop that runs out along one side, round the cap and back along
#  the other.  Which is a vase.
# ══════════════════════════════════════════════════════════════════════
def line_area(w):
    return w*S['layer'] - S['layer']*S['layer']*(1 - math.pi/4)


def pass_area():
    # Both passes are pressed against each other, so what the pair lays
    # is the finished stroke, halved - not two free beads.
    return line_area(stroke_mm())/2.0


def print_feed():
    # Speed first, with a volume ceiling.
    a = max(pass_area(), 1e-6)
    return max(30, int(round(60*min(GC['speed'], GC['maxVol']/a))))


def vol_rate(f):
    return pass_area()*f/60.0


def is_capped(o):
    return bool(o.inlets) and any(c[10] > 0 or c[11] > 0 for c in o.inlets)


def uncap(o):
    h0 = inlet_half()
    for c in o.inlets:
        c[8] = h0
        c[9] = h0
        c[10] = 0.0
        c[11] = 0.0
    o.field = field_fn(o)


def ribbon_toolpath(o, plain=False):
    if len(o.segs) < 2:
        return None
    f = rib_field(o)
    inset = inset_u()
    box = o.box
    res = max(96, min(1600, int(round((box[2]-box[0])/PATH_CELL))))
    loops = []
    for l in iso_loops(lambda x, y: f(x, y) + inset, box[0], box[2], box[1], box[3], res):
        if len(l) <= 6:
            continue
        l = refine_loop(simplify_loop(l, 0.05), f, inset)
        if loop_len(l) > pass_off()*8:
            loops.append(l)
    if not loops:
        return None
    loops.sort(key=loop_len, reverse=True)
    # With the slits cut there is normally nothing left to splice: the
    # voids are bays off the outside and the contour is already one loop.
    # The splice stays as a backstop for anything the cut missed.
    loop, bridges = stitch_loops(loops)
    if bridges:
        loop = simplify_loop(loop, 0.05)

    # A cap is a nicety; one unbroken line is not.  Where giving an end
    # its round would walk the path back into itself - two stops at one
    # knot, or a knot too tight to hold a disc - take the caps off and
    # settle for the hairline.
    crowd = (stroke_mm() - 2*inset_u())*0.65
    if not plain and is_capped(o) and self_gap(loop, crowd) < crowd:
        uncap(o)
        return ribbon_toolpath(o, True)

    # And the same bargain at a stop.  A kiss is a nicety; a wall laid
    # clear of its own bead is not.  Where the round end sits so close to
    # the strand it stops against that the two passes crowd, give the stop
    # another half millimetre of air and look again.
    crowd2 = (stroke_mm() - 2*inset_u())*0.72
    if not plain and o.gaps and o.open < 2.0 and self_gap(loop, crowd2) < crowd2:
        o.open += 0.5
        o.inlets = None
        o.gaps = None
        o.live = None
        o.field = None
        return ribbon_toolpath(o, plain)

    loop = start_at(loop, (o.pts[0][0], o.pts[0][1]))
    lh = S['layer']
    laps = max(2, int(round(S['depth']/lh)))
    length = loop_len(loop) or 1.0
    path = []
    for p in loop:
        path.append((p[0], p[1], lh))               # one flat lap down
    for k in range(1, laps):
        z0 = k*lh
        acc = 0.0
        for i in range(1, len(loop)):
            acc += math.hypot(loop[i][0]-loop[i-1][0], loop[i][1]-loop[i-1][1])
            path.append((loop[i][0], loop[i][1], z0 + lh*(acc/length)))
    return {'path': path, 'loop': loop, 'top': laps*lh, 'laps': laps,
            'bridges': bridges, 'inlets': len(o.inlets or []),
            'loops': len(loops), 'len': length}


# ══════════════════════════════════════════════════════════════════════
#  7 - THE GINGER
# ══════════════════════════════════════════════════════════════════════
def ribbon_gcode(o, tp, idx, total):
    xs = [p[0] for p in tp['loop']]
    ys = [p[1] for p in tp['loop']]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    cx = (x0+x1)/2.0
    cy = (y0+y1)/2.0

    def px(p):
        return GC['originX'] + p[0] - cx

    def py(p):
        return GC['originY'] + p[1] - cy

    area = pass_area()
    feed = print_feed()
    w = (x1-x0) + bw()
    d = (y1-y0) + bw()
    h = tp['top']
    L = []
    L.append('; Malleable S1 - ribbon shelf {0} of {1}'.format(idx+1, total))
    L.append('; Mode: SPIRAL VASE | Nozzle: {0:.1f}mm laying a {1:.1f}mm bead | Machine: Ginger'
             .format(S['bead'], bw()))
    L.append('; The drawn stroke is {0:.1f}mm across: two {1:.1f}mm beads overlapped by {2:.1f}mm.'
             .format(stroke_mm(), bw(), S['lap']))
    L.append('; One closed loop a lap carries both of them - out along one side at +{0:.2f}mm, '
             'round the cap, back at -{0:.2f}mm.'.format(pass_off()))
    L.append('; bead {0:.1f} x {1:.2f}mm, pair lays {2:.3f}mm^2 so each pass is {3:.3f}mm^2 at '
             '{4:.1f}mm/s -> {5:.1f}mm^3/s of a {6:.1f}mm^3/s ceiling'
             .format(bw(), S['layer'], line_area(stroke_mm()), area, feed/60.0,
                     vol_rate(feed), GC['maxVol']))
    L.append('; {0} laps, lap length {1:.0f}mm, footprint {2:.1f} x {3:.1f}mm, '
             'shelf projects {4:.1f}mm off the wall'.format(tp['laps'], tp['len'], w, d, h))
    if tp['inlets']:
        L.append('; the drawing closes {0} void{1} - each is opened to the outside, so the profile '
                 'is one loop with no doubled wall: the path jogs in, round the bay and back out'
                 .format(tp['inlets'], 's' if tp['inlets'] > 1 else ''))
    if tp['bridges']:
        L.append('; WARNING: {0} void{1} could not be opened and had to be spliced with a doubled '
                 'crossing {2:.2f}mm wide'
                 .format(tp['bridges'], 's' if tp['bridges'] > 1 else '', pass_off()*2))
    if w > BUILD or d > BUILD or h > BUILD:
        L.append('; WARNING: this shelf does not fit the {0:.0f}mm cube'.format(BUILD))
    L.append('START_PRINT BED_TEMPERATURE={0} KAMP_LEVELING=0 EXTRUDER_ROTATION_VOLUME={1}'
             ' MIXING_STEPPER_ROTATION_VOLUME={2} PURGE_LAYER_HEIGHT={3} PURGE_PARKING_SPEED={4}'
             ' PURGE_LENGHT={5} PURGE_SPEED={6} PURGE_MATERIAL_QUANTITY={7}'
             ' EXTRUDER_TEMPERATURE={8} EXTRUDER_TEMPERATURE_INITIAL_LAYER={8}'
             ' PRESSURE_ADVANCE={9:.2f} PRESSURE_ADVANCE_SMOOTH_TIME={10:.2f}'
             ' ZONE_1_TEMPERATURE={8} ZONE_2_TEMPERATURE={8} ZONE_3_TEMPERATURE={8}'
             .format(GC['bedTemp'], GC['rotExtruder'], GC['rotMixer'], GC['purgeLayer'],
                     GC['purgePark'], GC['purgeLength'], GC['purgeSpeed'], GC['purgeQty'],
                     GC['zoneTemp'], GC['pa'], GC['paSmooth']))
    L.append('G21 ; mm units')
    L.append('G90 ; absolute positioning')
    L.append('M83 ; relative extrusion')
    L.append('SET_PRESSURE_ADVANCE EXTRUDER=extruder SMOOTH_TIME={0:.2f}'.format(GC['paSmooth']))
    L.append('SET_PRESSURE_ADVANCE ADVANCE={0:.2f} ; override pressure advance value'.format(GC['pa']))
    L.append('SET_EXTRUDER_ROTATION_DISTANCE EXTRUDER=extruder DISTANCE={0}'.format(GC['rotExtruder']))
    L.append('SET_EXTRUDER_ROTATION_DISTANCE EXTRUDER=mixing_stepper DISTANCE={0}'.format(GC['rotMixer']))
    L.append('M106 S{0}'.format(int(round(GC['fan']))))
    L.append('SET_VELOCITY_LIMIT SQUARE_CORNER_VELOCITY={0}'.format(GC['scv']))
    L.append('SET_VELOCITY_LIMIT ACCEL={0} ; print accel (flat, whole print)'.format(GC['accelPrint']))
    L.append('G92 E0')
    travel_f = max(60, int(round(GC['travelSpeed']*60)))
    z_f = max(60, int(round(GC['zSpeed']*60)))
    first = tp['path'][0]
    L.append('SET_VELOCITY_LIMIT ACCEL={0} ; travel accel'.format(GC['accelTravel']))
    L.append('G1 Z{0:.3f} F{1} ; rise clear of the plate'.format(first[2] + GC['zhop'], z_f))
    L.append('G1 X{0:.3f} Y{1:.3f} Z{2:.3f} F{3} ; to the start of the loop'
             .format(px(first), py(first), first[2], travel_f))
    L.append('SET_VELOCITY_LIMIT ACCEL={0} ; restore print accel'.format(GC['accelPrint']))
    prev = first
    total_len = 0.0
    for i in range(1, len(tp['path'])):
        p = tp['path'][i]
        seg = math.sqrt((p[0]-prev[0])**2 + (p[1]-prev[1])**2 + (p[2]-prev[2])**2)
        if seg < 1e-4:
            prev = p
            continue
        total_len += seg
        L.append('G1 X{0:.3f} Y{1:.3f} Z{2:.3f} E{3:.4f} F{4}'
                 .format(px(p), py(p), p[2], area*seg, feed))
        prev = p
    L.append('; travels: 0')
    L.append('M106 S0 ; fan off')
    # The park.  A wall this fat will not let go of the nozzle if the
    # pressure is yanked out at the top, so the raise is walked up a
    # millimetre at a time and the retraction dribbled off across all of
    # it - the same hundred millimetres the shelf file took to come off
    # its last bead.
    z_end = prev[2]
    pxe = px(prev)
    pye = py(prev)
    steps = max(1, int(round(GC['parkRaise']/max(GC['parkStep'], 0.05))))
    dz = GC['parkRaise']/steps
    de = GC['parkRetract']/steps
    L.append('; --- park: raise the toolhead clear of the shelf, retracting over the full raise ---')
    L.append('G92 E0 ; reset E for the park retraction')
    L.append('G1 X{0:.3f} Y{1:.3f} Z{2:.3f} F{3} ; hold where the last bead ended'
             .format(pxe, pye, z_end, travel_f))
    for k in range(1, steps+1):
        L.append('G1 X{0:.3f} Y{1:.3f} Z{2:.3f} E-{3:.4f} F{4} ; park raise + retract'
                 .format(pxe, pye, z_end + dz*k, de, travel_f))
    L.append('; retracted {0:.1f}mm^3 across the {1:.1f}mm park raise, to Z{2:.3f}'
             .format(GC['parkRetract'], GC['parkRaise'], z_end + GC['parkRaise']))
    L.append('END_PRINT')
    L.append('; path length {0:.0f}mm, {1:.1f}cm^3'.format(total_len, total_len*area/1000.0))
    return '\n'.join(L) + '\n'


# ══════════════════════════════════════════════════════════════════════
#  8 - RHINO
# ══════════════════════════════════════════════════════════════════════
def doc2mm():
    return Rhino.RhinoMath.UnitScale(sc.doc.ModelUnitSystem, Rhino.UnitSystem.Millimeters)


def drawing_plane(crv, tol):
    """The plane the stroke was drawn in.  Drawn in plan, world XY stands.
    Drawn in elevation, the horizontal in the plane is x and up is y, so
    what you see is what gets laid.  The origin is the point on the plane
    nearest the world origin, so a stroke keeps its own coordinates: one
    drawn in plan maps to its x,y and one drawn in Front to its x,z."""
    pl = None
    try:
        rc = crv.TryGetPlane(tol)
        if rc[0]:
            pl = rc[1]
    except Exception:
        pl = None
    if pl is None:
        try:
            pts = [crv.PointAt(t) for t in crv.DivideByCount(40, True)]
            fit = rg.Plane.FitPlaneToPoints(pts)
            if fit[0] == rg.PlaneFitResult.Success:
                pl = fit[1]
        except Exception:
            pl = None
    if pl is None:
        return None
    n = rg.Vector3d(pl.Normal)
    n.Unitize()
    if abs(n.Z) > 0.9:
        xa = rg.Vector3d(1, 0, 0)
        ya = rg.Vector3d(0, 1, 0)
    else:
        xa = rg.Vector3d.CrossProduct(n, rg.Vector3d(0, 0, 1))
        if xa.Length < 1e-9:
            xa = rg.Vector3d(1, 0, 0)
        xa.Unitize()
        ya = rg.Vector3d.CrossProduct(n, xa)
        if ya.Z < 0:
            ya = rg.Vector3d(-ya.X, -ya.Y, -ya.Z)
        ya.Unitize()
    base = rg.Plane(pl.Origin, xa, ya)
    return rg.Plane(base.ClosestPoint(rg.Point3d(0, 0, 0)), xa, ya)


def sample_curve(crv, max_len):
    """Dense enough that the contour sees the curve, not the chords."""
    pl = None
    try:
        rc = crv.TryGetPolyline()
        if rc[0]:
            pl = rc[1]
    except Exception:
        pl = None
    if pl is not None and pl.Count >= 2:
        base = [pl[i] for i in range(pl.Count)]
        res = []
        for i in range(len(base)-1):
            a = base[i]
            b = base[i+1]
            k = max(1, int(math.ceil(a.DistanceTo(b)/max_len)))
            for j in range(k):
                t = j/float(k)
                res.append(rg.Point3d(a.X + (b.X-a.X)*t, a.Y + (b.Y-a.Y)*t, a.Z + (b.Z-a.Z)*t))
        res.append(base[-1])
        return res
    n = max(2, int(math.ceil(crv.GetLength()/max_len)))
    return [crv.PointAt(t) for t in crv.DivideByCount(n, True)]


def layer_named(name, color):
    if not rs.IsLayer(name):
        rs.AddLayer(name, color)
    return name


def ask_settings():
    """Rhino's own command line, not a dialog box.  The property grid is
    still not implemented in Rhino for Mac, and the command line is the
    one place every build of Rhino agrees on: click an option or type its
    name, then Enter to run."""
    global SEARCH_CELL, PATH_CELL, LAY_FLAT, WRITE_GCODE
    try:
        gi = Rhino.Input.Custom
        go = gi.GetOption()
        go.SetCommandPrompt('Settings - change what you like, then press Enter to slice')
        go.AcceptNothing(True)
        nums = [
            ('Bead', gi.OptionDouble(S['bead'], 0.1, 50.0), 'bead'),
            ('Spread', gi.OptionDouble(S['spread'], 0.1, 50.0), 'spread'),
            ('Overlap', gi.OptionDouble(S['lap'], 0.0, 20.0), 'lap'),
            ('LayerHeight', gi.OptionDouble(S['layer'], 0.1, 20.0), 'layer'),
            ('Depth', gi.OptionDouble(S['depth'], 1.0, 2000.0), 'depth'),
            ('Blend', gi.OptionDouble(S['blend'], 0.0, 16.0), 'blend'),
            ('Inlet', gi.OptionDouble(S['inlet'], 0.0, 20.0), 'inlet'),
        ]
        cells = [
            ('VoidCell', gi.OptionDouble(SEARCH_CELL, 0.2, 20.0)),
            ('PathCell', gi.OptionDouble(PATH_CELL, 0.1, 20.0)),
        ]
        flat = gi.OptionToggle(LAY_FLAT, 'InTheDrawingPlane', 'FlatOnTheBed')
        gco = gi.OptionToggle(WRITE_GCODE, 'No', 'Yes')
        for name, opt, _ in nums:
            go.AddOptionDouble(name, opt)
        for name, opt in cells:
            go.AddOptionDouble(name, opt)
        go.AddOptionToggle('Lay', flat)
        go.AddOptionToggle('Gcode', gco)
        while True:
            rc = go.Get()
            if rc == Rhino.Input.GetResult.Option:
                continue
            if rc == Rhino.Input.GetResult.Nothing:
                break
            return False                      # Esc, or anything that is not an option
        for _, opt, key in nums:
            S[key] = opt.CurrentValue
        SEARCH_CELL = max(0.2, cells[0][1].CurrentValue)
        PATH_CELL = max(0.1, cells[1][1].CurrentValue)
        LAY_FLAT = flat.CurrentValue
        WRITE_GCODE = gco.CurrentValue
        S['layer'] = max(0.1, S['layer'])
    except Exception as ex:
        # No prompt is worth losing the slice over.
        out('Could not put the settings on the command line ({0}) - running with '
            'the values set at the top of the script.'.format(ex))
    return True


def gcode_target():
    """Where the gcode goes.  Ask, but not all of the file dialogs are
    there on the Mac either, so fall back to the folder the 3dm lives in."""
    try:
        got = rs.SaveFileName('Where to put the gcode', 'G-code (*.gcode)|*.gcode||',
                              filename='malleable-s1-shelf.gcode')
        if got:
            return got
    except Exception:
        pass
    base = sc.doc.Path
    folder = os.path.dirname(base) if base else os.path.expanduser('~')
    return os.path.join(folder, 'malleable-s1-shelf.gcode')


def to_world(plane, scale, x, y, z):
    if LAY_FLAT:
        return rg.Point3d(x*scale, y*scale, z*scale)
    p = plane.PointAt(x*scale, y*scale)
    n = plane.Normal
    return rg.Point3d(p.X + n.X*z*scale, p.Y + n.Y*z*scale, p.Z + n.Z*z*scale)


def main():
    ids = rs.GetObjects('Select the strokes to slice', rs.filter.curve, preselect=True)
    if not ids:
        return
    if ASK and not ask_settings():
        return

    rs.EnableRedraw(False)
    k = doc2mm()
    inv = 1.0/k
    tol = sc.doc.ModelAbsoluteTolerance
    lp_path = layer_named('S1 toolpath', (0, 0, 0))
    lp_prof = layer_named('S1 profile', (140, 140, 140))
    lp_cut = layer_named('S1 cuts', (220, 40, 40))
    gdir = None
    if WRITE_GCODE:
        gdir = gcode_target()
        if not gdir:
            out('No file chosen - the gcode is skipped.')

    out('')
    out('MALLEABLE S1 - stroke {0:.1f}mm across, two {1:.1f}mm beads lapped {2:.1f}mm, '
        'layer {3:.2f}mm'.format(stroke_mm(), bw(), S['lap'], S['layer']))

    made = 0
    for idx, oid in enumerate(ids):
        crv = rs.coercecurve(oid)
        if crv is None:
            continue
        name = rs.ObjectName(oid) or 'curve {0}'.format(idx+1)
        plane = drawing_plane(crv, tol*10)
        if plane is None:
            out('  {0}: not planar enough to read as a drawing - skipped.'.format(name))
            continue
        pts3 = sample_curve(crv, 0.8*inv)
        pts2 = []
        for p in pts3:
            ok, u, v = plane.ClosestParameter(p)
            if not ok:
                continue
            pts2.append((u*k, v*k))
        if crv.IsClosed and len(pts2) > 2:
            pts2[-1] = pts2[0]
        if len(pts2) < 3:
            out('  {0}: too short to slice - skipped.'.format(name))
            continue

        rib = Rib(pts2, name)
        if len(rib.segs) < 2:
            out('  {0}: too short to slice - skipped.'.format(name))
            continue

        Rhino.RhinoApp.SetCommandPrompt('Slicing {0} of {1}...'.format(idx+1, len(ids)))
        out('  {0}: {1} segments, {2:.0f}mm of line'.format(name, len(rib.segs), rib.len))
        tp = ribbon_toolpath(rib)
        if not tp:
            out('    nothing to contour - skipped.')
            continue

        # the spiral
        pl = rg.Polyline([to_world(plane, inv, p[0], p[1], p[2]) for p in tp['path']])
        pid = sc.doc.Objects.AddPolyline(pl)
        if pid:
            rs.ObjectLayer(pid, lp_path)
        objs = [pid] if pid else []

        if DRAW_PROFILE:
            prof = rg.Polyline([to_world(plane, inv, p[0], p[1], S['layer']) for p in tp['loop']])
            fid = sc.doc.Objects.AddPolyline(prof)
            if fid:
                rs.ObjectLayer(fid, lp_prof)
                objs.append(fid)
        if DRAW_CUTS and rib.inlets:
            for c in rib.inlets:
                cid = sc.doc.Objects.AddLine(to_world(plane, inv, c[0], c[1], S['layer']),
                                             to_world(plane, inv, c[2], c[3], S['layer']))
                if cid:
                    rs.ObjectLayer(cid, lp_cut)
                    objs.append(cid)
        if len(objs) > 1:
            rs.AddObjectsToGroup(objs, rs.AddGroup())

        xs = [p[0] for p in tp['loop']]
        ys = [p[1] for p in tp['loop']]
        w = (max(xs)-min(xs)) + bw()
        d = (max(ys)-min(ys)) + bw()
        out('    {0} laps, lap length {1:.0f}mm, footprint {2:.1f} x {3:.1f}mm, '
            'projects {4:.1f}mm'.format(tp['laps'], tp['len'], w, d, tp['top']))
        if rib.gaps:
            out('    {0} stretch{1} taken out of the line to open the loopbacks'
                .format(len(rib.gaps), 'es' if len(rib.gaps) > 1 else ''))
        if tp['inlets']:
            out('    {0} slit{1} cut through the wall'
                .format(tp['inlets'], 's' if tp['inlets'] > 1 else ''))
        if rib.open:
            out('    a stop asked for {0:.1f}mm more air before the passes stopped crowding'
                .format(rib.open))
        if tp['bridges']:
            out('    WARNING: {0} void{1} could not be opened and was spliced with a doubled '
                'crossing {2:.2f}mm wide'.format(tp['bridges'], 's' if tp['bridges'] > 1 else '',
                                                 pass_off()*2))
        if w > BUILD or d > BUILD or tp['top'] > BUILD:
            out('    WARNING: this shelf does not fit the {0:.0f}mm cube'.format(BUILD))

        if WRITE_GCODE and gdir:
            g = ribbon_gcode(rib, tp, idx, len(ids))
            path = gdir
            if len(ids) > 1:
                stem = gdir[:-6] if gdir.lower().endswith('.gcode') else gdir
                path = '{0}_shelf{1}.gcode'.format(stem, idx+1)
            f = open(path, 'w')
            try:
                f.write(g)
            finally:
                f.close()
            out('    gcode: {0}'.format(path))
        made += 1

    Rhino.RhinoApp.SetCommandPrompt('')
    sc.doc.Views.Redraw()
    out('{0} shelf{1} sliced.'.format(made, 'es' if made != 1 else ''))


if __name__ == '__main__':
    try:
        main()
    except Exception as ex:
        out('Stopped: {0}'.format(ex))
        try:
            import traceback
            out(traceback.format_exc())
        except Exception:
            pass
    finally:
        rs.EnableRedraw(True)
        sc.doc.Views.Redraw()
