#!/usr/bin/env python3
# Copyright (c) 2026 Caribou Labs. All rights reserved. See LICENSE.
"""Silhouette: make a light model with the same outer size from a STEP or IGES file.

python silhouette.py in.step out.step [--min-size MM] [--min-hole MM] [--overfill 0.5]

Reads .step/.stp and .iges/.igs. Writes .step/.stp, .stl (mm) or .glb (glTF: metres, Y up).

Policy: small parts are dropped; a kept part is replaced only by a shape with the same
extents, adding at most `overfill` empty volume (more only for parts over `max_faces`);
otherwise it is kept as is.
"""
import argparse, json, sys
import numpy as np
from OCP.Bnd import Bnd_Box
from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepBndLib import BRepBndLib
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeFace
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder, BRepPrimAPI_MakePrism
from OCP.BRepTools import BRepTools
from OCP.GeomAbs import GeomAbs_Cylinder, GeomAbs_Plane
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt, gp_Vec
from OCP.IFSelect import IFSelect_RetDone
from OCP.IGESCAFControl import IGESCAFControl_Reader
from OCP.Interface import Interface_Static
from OCP.Quantity import Quantity_Color, Quantity_TOC_RGB
from OCP.ShapeFix import ShapeFix_Shape
from OCP.STEPCAFControl import STEPCAFControl_Reader, STEPCAFControl_Writer
from OCP.TCollection import TCollection_ExtendedString as XStr
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_Label, TDF_LabelSequence
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED, TopAbs_SOLID, TopAbs_WIRE
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS
from OCP.XCAFDoc import (XCAFDoc_ColorCurv, XCAFDoc_ColorGen, XCAFDoc_ColorSurf,
                         XCAFDoc_DocumentTool, XCAFDoc_ShapeTool as ST)

_face = getattr(TopoDS, "Face_s", None) or TopoDS.Face
_wire = getattr(TopoDS, "Wire_s", None) or TopoDS.Wire
progress = lambda frac, text: None   # replaced by the web page
KEEP_FACES = 8          # already as simple as a box with a hole: never touch
CLUSTER_GAP = 0.02      # mm; small solids closer than this are one component
HUGE = 1e6              # mm; bboxes above this come from broken surfaces
READERS = {".step": STEPCAFControl_Reader, ".stp": STEPCAFControl_Reader,
           ".iges": IGESCAFControl_Reader, ".igs": IGESCAFControl_Reader}
WRITES = (".step", ".stp", ".stl", ".glb")


def ext(path):
    import os
    return os.path.splitext(path)[1].lower()


def is_mesh(path):
    return ext(path) in (".stl", ".glb")


def subs(s, kind):
    e = TopExp_Explorer(s, kind)
    while e.More():
        yield e.Current()
        e.Next()


def nfaces(s):
    return sum(1 for _ in subs(s, TopAbs_FACE))


def bbox(s):
    b = Bnd_Box()
    BRepBndLib.AddOptimal_s(s, b, False, False)
    g = b.Get()
    return np.array(g[:3]), np.array(g[3:])


def not_memory(e):
    """Out of memory must stop the job; swallowed, it would silently lose geometry."""
    if isinstance(e, MemoryError) or "OutOfMemory" in type(e).__name__ or "bad_alloc" in str(e):
        raise MemoryError("out of memory") from e


def mesh(shape, lin=0.05, ang=0.5):
    """Vertices, triangles. Faces OCCT cannot mesh are skipped."""
    try:
        BRepMesh_IncrementalMesh(shape, lin, False, ang)
    except Exception as e:
        not_memory(e)
    V, T, off = [], [], 0
    for f in subs(shape, TopAbs_FACE):
        f, loc = _face(f), TopLoc_Location()
        t = BRep_Tool.Triangulation_s(f, loc)
        if t is None:
            continue
        tr, flip = loc.Transformation(), f.Orientation() == TopAbs_REVERSED
        for i in range(1, t.NbNodes() + 1):
            p = t.Node(i).Transformed(tr)
            V.append((p.X(), p.Y(), p.Z()))
        for i in range(1, t.NbTriangles() + 1):
            a, b, c = t.Triangle(i).Get()
            T.append((a - 1 + off, (c if flip else b) - 1 + off, (b if flip else c) - 1 + off))
        off += t.NbNodes()
    return np.array(V, float).reshape(-1, 3), np.array(T, int).reshape(-1, 3)


def volume(V, T):
    if not len(T):
        return 0.0
    a, b, c = (V[T[:, k]] - V.mean(0) for k in range(3))
    return abs(float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum() / 6))


def mat(loc):
    t = loc.Transformation()
    return np.array([[t.Value(r, c) for c in range(1, 5)] for r in range(1, 4)])


def label_name(l):
    n = TDataStd_Name()
    return n.Get().ToExtString() if l.FindAttribute(TDataStd_Name.GetID_s(), n) else ""


class Def:
    """One unique solid in its own frame; instances share it."""
    def __init__(self, shape, name, color, solid):
        self.shape, self.name, self.color, self.solid = shape, name, color, solid
        self.V, self.T = mesh(shape)
        self.ok = len(self.V) > 0 and np.abs(self.V).max() < HUGE
        self.out, self.how, self.cache = None, "exact", {}
        if self.ok:
            self.lo, self.hi = self.V.min(0), self.V.max(0)
            self.vol = volume(self.V, self.T) if solid else 0.0
            self.faces = nfaces(shape)


class Inst:
    def __init__(self, d, loc):
        self.d, self.loc = d, loc
        m = mat(loc)
        self.rot = m[:, :3]
        W = d.V @ m[:, :3].T + m[:, 3]
        self.lo, self.hi = W.min(0), W.max(0)
        self.size = float((d.hi - d.lo).max())


def load(path, prog=None):
    prog = prog or (lambda f: None)
    if ext(path) not in READERS:
        raise ValueError("The tool reads STEP (.step, .stp) and IGES (.iges, .igs) files.")
    doc = TDocStd_Document(XStr("x"))
    r = READERS[ext(path)]()
    r.SetNameMode(True)
    r.SetColorMode(True)
    if r.ReadFile(path) != IFSelect_RetDone or not r.Transfer(doc):
        raise ValueError("The tool cannot read this file.")
    tool = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    ctool = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())
    defs, insts, bad = {}, [], []

    def color(shape):
        q = Quantity_Color()
        for s in [shape, *list(subs(shape, TopAbs_FACE))[:1]]:
            for k in (XCAFDoc_ColorSurf, XCAFDoc_ColorGen, XCAFDoc_ColorCurv):
                if ctool.GetColor(s, k, q):
                    return (q.Red(), q.Green(), q.Blue())
        return (0.6, 0.6, 0.62)

    def total(l):
        """Number of leaf instances, for progress."""
        if ST.IsReference_s(l):
            t = TDF_Label()
            ST.GetReferredShape_s(l, t)
            l = t
        kids = TDF_LabelSequence()
        ST.GetComponents_s(l, kids, False)
        return sum(total(kids.Value(i)) for i in range(1, kids.Length() + 1)) or 1

    done = [0, 1]

    def walk(l, loc):
        loc = loc.Multiplied(ST.GetLocation_s(l))
        if ST.IsReference_s(l):
            r = TDF_Label()
            ST.GetReferredShape_s(l, r)
            l = r
        kids = TDF_LabelSequence()
        ST.GetComponents_s(l, kids, False)
        if kids.Length():
            for i in range(1, kids.Length() + 1):
                walk(kids.Value(i), loc)
            return
        done[0] += 1
        prog(done[0] / done[1])
        s = ST.GetShape_s(l)
        if s is None or s.IsNull():
            return
        s = s.Located(TopLoc_Location())
        solids = list(subs(s, TopAbs_SOLID))
        for k, x in enumerate(solids or ([s] if nfaces(s) else [])):
            from OCP.TCollection import TCollection_AsciiString as A
            from OCP.TDF import TDF_Tool
            e = A()
            TDF_Tool.Entry_s(l, e)
            key = (e.ToCString(), k)
            if key not in defs:
                defs[key] = Def(x, label_name(l) or "part", color(x), bool(solids))
            d = defs[key]
            (insts.append(Inst(d, loc)) if d.ok else bad.append(d.name))

    free = TDF_LabelSequence()
    tool.GetFreeShapes(free)
    done[1] = sum(total(free.Value(i)) for i in range(1, free.Length() + 1)) or 1
    for i in range(1, free.Length() + 1):
        walk(free.Value(i), TopLoc_Location())
    if not insts:
        raise ValueError("The file has no geometry that the tool can use.")
    return insts, bad


# --- replacement shapes, all in the part's own frame -------------------------------------
def box(lo, hi):
    hi = np.maximum(hi, lo + 1e-3)
    return BRepPrimAPI_MakeBox(gp_Pnt(*map(float, lo)), gp_Pnt(*map(float, hi))).Shape()


def has_hole(d, min_hole):
    """True if the part has a concave cylinder at least min_hole in diameter."""
    for f in subs(d.shape, TopAbs_FACE):
        s = BRepAdaptor_Surface(_face(f))
        if s.GetType() == GeomAbs_Cylinder and f.Orientation() == TopAbs_REVERSED \
                and 2 * s.Cylinder().Radius() >= min_hole:
            return True
    return False


def try_cylinder(d, overfill):
    for ax in range(3):
        u, v = [k for k in range(3) if k != ax]
        ext = d.hi - d.lo
        if abs(ext[u] - ext[v]) > 0.02 * max(ext[u], ext[v]):
            continue
        c = (d.lo + d.hi) / 2
        r = float(np.hypot(d.V[:, u] - c[u], d.V[:, v] - c[v]).max())
        if r > 1.05 * max(ext[u], ext[v]) / 2 or d.vol < (1 - overfill) * np.pi * r * r * ext[ax]:
            continue
        c[ax] = d.lo[ax]
        n = np.eye(3)[ax]
        return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(*map(float, c)), gp_Dir(*map(float, n))),
                                        r, float(ext[ax])).Shape()


def try_plate(d, min_hole):
    """Constant-section part: re-extrude its biggest end face, keeping holes >= min_hole."""
    best = None
    for f in subs(d.shape, TopAbs_FACE):
        f = _face(f)
        s = BRepAdaptor_Surface(f)
        if s.GetType() != GeomAbs_Plane:
            continue
        n = s.Plane().Axis().Direction()
        n = np.array([n.X(), n.Y(), n.Z()])
        ax = int(np.abs(n).argmax())
        if abs(n[ax]) < 1 - 1e-6:
            continue
        z = s.Plane().Location().Coord(ax + 1)
        if abs(z - d.hi[ax]) > 1e-3 and abs(z - d.lo[ax]) > 1e-3:
            continue
        V, T = mesh(f)
        if len(T):
            area = float(np.linalg.norm(np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]), axis=1).sum() / 2)
            if best is None or area > best[0]:
                best = (area, f, ax, z, s.Plane())
    if not best:
        return None
    area, f, ax, z, pln = best
    t = float(d.hi[ax] - d.lo[ax])
    if abs(area * t - d.vol) > 0.02 * d.vol:
        return None
    outer = BRepTools.OuterWire_s(f)
    m = BRepBuilderAPI_MakeFace(pln, outer, True)
    for w in subs(f, TopAbs_WIRE):
        if w.IsSame(outer):
            continue
        lo, hi = bbox(w)
        if np.delete(hi - lo, ax).max() >= min_hole:
            m.Add(_wire(w))
    if not m.IsDone():
        return None
    v = np.zeros(3)
    v[ax] = t if abs(z - d.lo[ax]) < abs(z - d.hi[ax]) else -t
    fix = ShapeFix_Shape(BRepPrimAPI_MakePrism(m.Face(), gp_Vec(*map(float, v))).Shape())
    fix.Perform()      # re-used hole wires can be oriented inside out
    return fix.Shape()


def encloses(d, s):
    """Replacement must be valid and have the same extents as the part."""
    if not BRepCheck_Analyzer(s).IsValid():
        return False
    V, _ = mesh(s)
    tol = max(0.02, 0.005 * float((d.hi - d.lo).max()))
    return len(V) > 0 and np.abs(np.r_[V.min(0) - d.lo, V.max(0) - d.hi]).max() <= tol


def simplify(d, min_hole, overfill, box_limit, max_faces):
    d.out, d.how = d.shape, "exact"
    if not d.solid or d.faces <= KEEP_FACES or d.vol <= 0:
        return
    size = d.hi - d.lo
    tries = [("plate", lambda: try_plate(d, min_hole))]
    # a large part, or one with mounting-size holes, must not become a featureless block
    if size.max() <= box_limit and not (size.max() > box_limit / 3 and has_hole(d, min_hole)):
        tries.append(("cylinder", lambda: try_cylinder(d, min(overfill, 0.4))))
        if d.vol >= (1 - overfill) * float(np.prod(size)):
            tries.append(("box", lambda: box(d.lo, d.hi)))
    # detailed but non-dominant part (connector): its outer block is all that matters
    if size.max() <= box_limit and d.faces > max_faces and ("box" not in [t[0] for t in tries]):
        tries.append(("box", lambda: box(d.lo, d.hi)))
    for how, fn in tries:
        try:
            s = fn()
            if s is not None and nfaces(s) < d.faces and encloses(d, s):
                d.out, d.how = s, how
                return
        except Exception as e:
            not_memory(e)
            continue  # OCCT failed on this recipe; next one, finally the exact part


# --- whole model --------------------------------------------------------------------------
def clusters(items):
    """Groups of mutually touching small solids (terminal + body + terminal = one part)."""
    parent = list(range(len(items)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    if not items:
        return []
    lo, hi = np.array([x.lo for x in items]), np.array([x.hi for x in items])
    for i in range(len(items)):
        hit = ((lo[i + 1:] <= hi[i] + CLUSTER_GAP) & (hi[i + 1:] >= lo[i] - CLUSTER_GAP)).all(1)
        for j in np.nonzero(hit)[0] + i + 1:
            parent[find(i)] = find(int(j))
    out = {}
    for i, x in enumerate(items):
        out.setdefault(find(i), []).append(x)
    return list(out.values())


def plan(insts, min_size=None, min_pct=5.0, min_hole=2.0, overfill=0.5, max_faces=100, prog=None):
    """Decide the fate of every part. Nothing is written, so this also drives the preview."""
    prog = prog or (lambda f: None)
    LO, HI = np.min([i.lo for i in insts], 0), np.max([i.hi for i in insts], 0)
    diag = float(np.linalg.norm(HI - LO))
    min_size = min_pct / 100 * diag if min_size is None else min_size
    keep = [i for i in insts if i.size >= min_size]
    small = [i for i in insts if i.size < min_size]
    boxes = []                                     # (lo, hi, color, name) in world frame
    dropped = []
    for c in clusters(small):
        lo, hi = np.min([i.lo for i in c], 0), np.max([i.hi for i in c], 0)
        solid = sum(i.d.vol for i in c) >= (1 - overfill) * float(np.prod(hi - lo))
        # ponytail: only compact clusters merge; a long chain of touching parts stays dropped
        if min_size <= (hi - lo).max() <= 3 * min_size and solid and len(c) > 1:
            big = max(c, key=lambda i: i.d.vol)
            boxes.append((lo, hi, big.d.color, big.d.name))
        else:
            dropped += c
    if not keep and not boxes:
        keep, dropped = insts, []
    uniq = list({id(i.d): i.d for i in keep}.values())
    key = (min_hole, overfill, 0.5 * diag if len(insts) > 1 else 0.0, max_faces)
    for k, d in enumerate(uniq):
        if key not in d.cache:
            simplify(d, *key)
            d.cache = {key: (d.out, d.how)}
        d.out, d.how = d.cache[key]
        prog((k + 1) / len(uniq))
    # a block around a rotated part can poke out of the model; keep such parts exact
    for i in keep:
        if i.d.how != "exact":
            W = mesh(i.d.out)[0] @ i.rot.T + mat(i.loc)[:, 3]
            if (W.min(0) < LO - 0.02).any() or (W.max(0) > HI + 0.02).any():
                i.d.out, i.d.how = i.d.shape, "exact"
    # parts fully inside a box replacement are invisible
    hulls = [i for i in keep if i.d.how == "box" and np.allclose(np.abs(i.rot).max(0), 1, atol=1e-6)]
    inside = {id(i) for i in keep for h in hulls if h is not i and np.prod(h.hi - h.lo) > np.prod(i.hi - i.lo)
              and (i.lo >= h.lo - .01).all() and (i.hi <= h.hi + .01).all()}
    keep = [i for i in keep if id(i) not in inside]
    # never lose the overall envelope: put back, as boxes, dropped parts that define it
    tol, restored = max(0.02, 1e-4 * diag), 0
    ext = lambda: (np.min([i.lo for i in keep] + [b[0] for b in boxes], 0),
                   np.max([i.hi for i in keep] + [b[1] for b in boxes], 0))
    for i in sorted(dropped, key=lambda i: -i.size):
        lo, hi = ext()
        edge = (np.abs(i.lo - LO) <= tol) & (lo - LO > tol) | (np.abs(i.hi - HI) <= tol) & (HI - hi > tol)
        if edge.any():
            boxes.append((i.lo, i.hi, i.d.color, i.d.name))
            dropped.remove(i)
            restored += 1
    return dict(keep=keep, boxes=boxes, dropped=dropped, hidden=len(inside), restored=restored,
                min_size=min_size, LO=LO, HI=HI)


def placed(i, shape=None):
    V, T = (i.d.V, i.d.T) if shape is None or shape is i.d.shape else mesh(shape)
    return V @ i.rot.T + mat(i.loc)[:, 3], T, i.d.color, i.d.name


def out_parts(p):
    return [placed(i, i.d.out) for i in p["keep"]] + [(*mesh(box(lo, hi)), c, n) for lo, hi, c, n in p["boxes"]]


def plan_glb(p, path):
    write_glb(path, out_parts(p))


def stats(p, insts):
    """Numbers known before anything is written."""
    return dict(solids_in=len(insts), faces_in=sum(i.d.faces for i in insts), dropped=len(p["dropped"]),
                hidden=p["hidden"], restored_for_envelope=p["restored"], min_size=round(p["min_size"], 3),
                solids_out=len(p["keep"]) + len(p["boxes"]),
                faces_out=sum(nfaces(i.d.out) for i in p["keep"]) + 6 * len(p["boxes"]),
                kinds={k: sum(i.d.how == k for i in p["keep"]) for k in ("exact", "plate", "cylinder", "box")},
                clusters=len(p["boxes"]) - p["restored"])


def source_invalid(p):
    return {i.d.name for i in p["keep"] if i.d.how == "exact" and not BRepCheck_Analyzer(i.d.shape).IsValid()}


def export(p, insts, bad, dst, prog=None):
    prog = prog or (lambda f, t: None)
    prog(0.0, "Writing the file")
    write(dst, p)
    prog(0.4, "Checking the result")
    rep = stats(p, insts)
    rep.update(verify(dst, p["LO"], p["HI"]))
    src_bad = source_invalid(p) if not is_mesh(dst) else set()
    if set(rep["invalid_parts"]) - src_bad:      # some surfaces do not survive without pcurves
        prog(0.7, "Rewriting with full curve data")
        write(dst, p, pcurves=1)
        rep.update(verify(dst, p["LO"], p["HI"]))
    rep["invalid_new"] = sorted(set(rep["invalid_parts"]) - src_bad)
    rep.update(unreadable=sorted(set(bad)), n_unreadable=len(bad))
    rep["heaviest_exact"] = [[d.name, d.faces] for d in sorted(
        {id(i.d): i.d for i in p["keep"] if i.d.how == "exact"}.values(), key=lambda d: -d.faces)[:5]]
    prog(1.0, "Done")
    return rep


def run(src, dst, glb=None, src_glb=None, **opts):
    insts, bad = load(src)
    p = plan(insts, **opts)
    rep = export(p, insts, bad, dst)
    if src_glb:
        write_glb(src_glb, [placed(i) for i in insts])
    if glb:
        plan_glb(p, glb)
    return rep


class Session:
    """One loaded file, kept in memory between preview updates (used by the web page)."""
    def open(self, src, glb):
        progress(0.02, "Reading the file")
        self.insts, self.bad = load(src, lambda f: progress(0.5 + 0.4 * f, "Building 3D model"))
        progress(0.92, "Preparing view")
        write_glb(glb, [placed(i) for i in self.insts])
        self.index = {id(i): k for k, i in enumerate(self.insts)}
        lo, hi = np.min([i.lo for i in self.insts], 0), np.max([i.hi for i in self.insts], 0)
        return dict(solids=len(self.insts), faces=sum(i.d.faces for i in self.insts),
                    size_mm=(hi - lo).round(3).tolist(), n_unreadable=len(self.bad))

    def preview(self, opts, glb):
        self.p = plan(self.insts, prog=lambda f: progress(0.9 * f, "Updating preview"), **opts)
        self.opts = opts
        plan_glb(self.p, glb)
        return dict(stats(self.p, self.insts), removed=[self.index[id(i)] for i in self.p["dropped"]])

    def save(self, opts, dst):
        if getattr(self, "opts", None) != opts:
            self.p, self.opts = plan(self.insts, **opts), opts
        return export(self.p, self.insts, self.bad, dst, progress)

    def write(self, opts, dst, pcurves=0):
        """save() without the check: the page runs verify() in a second engine, which has its own memory."""
        if getattr(self, "opts", None) != opts:
            self.p, self.opts = plan(self.insts, **opts), opts
        progress(0.1, "Writing the file")
        write(dst, self.p, pcurves)
        src_bad = sorted(source_invalid(self.p)) if not is_mesh(dst) else []
        return dict(stats(self.p, self.insts), src_bad=src_bad, n_unreadable=len(self.bad),
                    LO=self.p["LO"].tolist(), HI=self.p["HI"].tolist())


def write(dst, p, pcurves=0):
    """The planned model, in the format that the file name gives."""
    if ext(dst) == ".stl":
        write_stl(dst, out_parts(p))
    elif ext(dst) == ".glb":
        write_glb(dst, out_parts(p), yup=True)
    elif ext(dst) in (".step", ".stp"):
        write_step(dst, p["keep"], p["boxes"], pcurves)
    else:
        raise ValueError("The tool writes STEP (.step, .stp), STL (.stl) and glTF (.glb) files.")


def write_step(dst, keep, boxes, pcurves=0):
    doc = TDocStd_Document(XStr("o"))
    T = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    C = XCAFDoc_DocumentTool.ColorTool_s(doc.Main())
    asm = T.NewShape()
    TDataStd_Name.Set_s(asm, XStr("simplified"))
    labels = {}

    def add(key, shape, name, color, loc):
        if key not in labels:
            l = T.AddShape(shape, False)
            TDataStd_Name.Set_s(l, XStr(name))
            C.SetColor(l, Quantity_Color(*color, Quantity_TOC_RGB), XCAFDoc_ColorSurf)
            labels[key] = l
        T.AddComponent(asm, labels[key], loc)
    for i in keep:
        add(id(i.d), i.d.out, i.d.name, i.d.color, i.loc)
    for k, (lo, hi, c, n) in enumerate(boxes):
        add(("b", k), box(lo, hi), n, c, TopLoc_Location())
    T.UpdateAssemblies()
    w = STEPCAFControl_Writer()
    Interface_Static.SetIVal_s("write.surfacecurve.mode", pcurves)  # pcurves are redundant, half the file
    w.SetNameMode(True)
    w.SetColorMode(True)
    if not w.Transfer(doc) or w.Write(dst) != IFSelect_RetDone:
        raise RuntimeError("STEP write failed")


def verify(dst, LO, HI):
    """Re-read what was written; trust nothing held in memory."""
    LO, HI = np.array(LO), np.array(HI)
    if is_mesh(dst):
        return verify_mesh(dst, LO, HI)
    insts, bad = load(dst)
    lo, hi = np.min([i.lo for i in insts], 0), np.max([i.hi for i in insts], 0)
    err = float(np.abs(np.r_[lo - LO, hi - HI]).max())
    inv = sorted({i.d.name for i in insts if not BRepCheck_Analyzer(i.d.shape).IsValid()})
    return dict(solids_out=len(insts), faces_out=sum(i.d.faces for i in insts), size_mm=(hi - lo).round(3).tolist(),
                envelope_error_mm=round(err, 4), envelope_ok=err <= max(0.05, 2e-4 * float(np.linalg.norm(HI - LO))),
                invalid_parts=inv)



YUP = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], float)   # CAD Z up -> glTF Y up


def write_glb(path, parts, yup=False):
    """yup=False is for the page's own viewer; files for other programs follow glTF (Y up)."""
    import trimesh
    s = trimesh.Scene()
    for k, (V, T, c, *name) in enumerate(parts):
        if len(T):
            m = trimesh.Trimesh(V * 0.001 @ (YUP.T if yup else np.eye(3)), T, process=False)
            m.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
                baseColorFactor=[*(int(255 * x) for x in c), 255], metallicFactor=0.1, roughnessFactor=0.7))
            n = f"{name[0]}_{k}" if yup and name else f"p{k}"
            s.add_geometry(m, node_name=n, geom_name=f"g{k}")
    s.export(path)


def write_stl(path, parts):
    """One binary STL in mm. STL has no parts or colours."""
    import trimesh
    ms = [trimesh.Trimesh(V, T, process=False) for V, T, *_ in parts if len(T)]
    trimesh.util.concatenate(ms).export(path, file_type="stl")


def verify_mesh(dst, LO, HI):
    """Mesh files have no solids to check: only the outer size."""
    import trimesh
    g = trimesh.load(dst, file_type=ext(dst)[1:])
    lo, hi = g.bounds
    if ext(dst) == ".glb":                        # back to mm, Z up
        lo, hi = np.sort(np.array([lo, hi]) * 1000 @ YUP, 0)
    err = float(np.abs(np.r_[lo - LO, hi - HI]).max())
    geoms = list(g.geometry.values()) if hasattr(g, "geometry") else [g]
    return dict(solids_out=len(geoms), triangles=sum(len(m.faces) for m in geoms), size_mm=(hi - lo).round(3).tolist(),
                envelope_error_mm=round(err, 4), envelope_ok=err <= max(0.05, 2e-4 * float(np.linalg.norm(HI - LO))),
                invalid_parts=[])


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("src")
    p.add_argument("dst", help="output file: .step, .stp, .stl or .glb")
    p.add_argument("--min-size", type=float, help="drop parts smaller than this [mm]; overrides --min-pct")
    p.add_argument("--min-pct", type=float, default=5.0, help="same, as %% of the model diagonal")
    p.add_argument("--min-hole", type=float, default=2.0, help="keep plate holes at least this big [mm]")
    p.add_argument("--overfill", type=float, default=0.5, help="max empty fraction of a replacement (0..0.9)")
    p.add_argument("--max-faces", type=int, default=100,
                   help="parts up to half the model size with more faces than this become boxes")
    p.add_argument("--glb")
    p.add_argument("--src-glb")
    p.add_argument("--report", help="write JSON report here")
    a = p.parse_args(argv)
    import os
    if os.path.realpath(a.src) == os.path.realpath(a.dst):
        p.error("refusing to overwrite the input file")
    if ext(a.dst) not in WRITES:
        p.error("the output file must end in " + ", ".join(WRITES))
    try:
        rep = run(a.src, a.dst, glb=a.glb, src_glb=a.src_glb, min_size=a.min_size, min_pct=a.min_pct,
                  min_hole=a.min_hole, overfill=a.overfill, max_faces=a.max_faces)
    except (ValueError, RuntimeError) as e:
        sys.exit(f"error: {e}")
    rep["bytes_in"], rep["bytes_out"] = os.path.getsize(a.src), os.path.getsize(a.dst)
    if a.report:
        with open(a.report, "w") as f:
            json.dump(rep, f, indent=1)
    else:
        print(json.dumps(rep, indent=1))


if __name__ == "__main__":
    main()
