import math
import pytest
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax1, gp_Ax2, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPControl import STEPControl_AsIs, STEPControl_Writer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS_Compound
from OCP.BRep import BRep_Builder
from silhouette import load, Session, main, not_memory, run, verify


def B(x, y, z, a, b, c):
    return BRepPrimAPI_MakeBox(gp_Pnt(x, y, z), gp_Pnt(x + a, y + b, z + c)).Shape()


def C(x, y, z, r, h):
    return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(x, y, z), gp_Dir(0, 0, 1)), r, h).Shape()


def drill(s, *holes):
    for x, y, r in holes:
        s = BRepAlgoAPI_Cut(s, C(x, y, -1, r, 50)).Shape()
    return s


def save(tmp, *shapes):
    c, b = TopoDS_Compound(), BRep_Builder()
    b.MakeCompound(c)
    for s in shapes:
        b.Add(c, s)
    w = STEPControl_Writer()
    w.Transfer(c, STEPControl_AsIs)
    assert w.Write(str(tmp / "i.step")) == IFSelect_RetDone
    return str(tmp / "i.step"), str(tmp / "o.step")


def ok(r):
    assert r["envelope_ok"] and not r["invalid_new"]


def test_plate_keeps_mounting_holes_drops_vias(tmp_path):
    vias = [(20 + 5 * k, 25, .3) for k in range(8)]
    i, o = save(tmp_path, drill(B(0, 0, 0, 80, 50, 1.6), (4, 4, 1.5), (76, 46, 1.5), *vias))
    r = run(i, o)
    ok(r)
    assert r["kinds"]["plate"] == 1 and r["faces_out"] == 8


def test_small_part_dropped_but_envelope_part_restored(tmp_path):
    i, o = save(tmp_path, B(0, 0, 0, 100, 60, 2), B(50, 30, 2, 1, 1, 1), B(10, 10, 2, 1, 1, 1.5))
    r = run(i, o)
    ok(r)
    assert r["dropped"] == 1 and r["restored_for_envelope"] == 1


def test_split_component_becomes_one_box(tmp_path):
    i, o = save(tmp_path, B(0, 0, 0, 50, 10, 1), B(0, 0, 0, 1, 1, 6),
                B(20, 2, 1.1, 1, 2, 1), B(21, 2, 1.1, 1.5, 2, 1), B(22.5, 2, 1.1, 1, 2, 1))
    r = run(i, o, min_size=3)
    ok(r)
    assert r["clusters"] == 1 and r["dropped"] == 0


def test_rotated_part_does_not_grow_envelope(tmp_path):
    n = 24                                                  # round part with >8 faces, rotated 45 deg
    s = drill(C(0, 0, 0, 5, 10), *[(3 * math.cos(t), 3 * math.sin(t), .2) for t in [6.283 * k / n for k in range(n)]])
    t = gp_Trsf()
    t.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), math.pi / 4)
    i, o = save(tmp_path, s.Moved(TopLoc_Location(t)), B(-5, 0, 10, 10, 1, 40))
    ok(run(i, o, max_faces=10))


def test_lone_housing_is_not_turned_into_a_block(tmp_path):
    s = BRepAlgoAPI_Cut(B(0, 0, 0, 60, 40, 20), B(2, 2, 2, 56, 36, 20)).Shape()
    i, o = save(tmp_path, drill(s, (10, 10, 2), (50, 30, 2)))
    r = run(i, o)
    ok(r)
    assert r["kinds"]["exact"] == 1


def test_instances_shared_and_positions_kept(tmp_path):
    s = drill(B(0, 0, 0, 10, 10, 5), *[(2 + k, 5, .2) for k in range(6)])
    t = gp_Trsf()
    t.SetTranslation(gp_Vec(100, 0, 0))
    i, o = save(tmp_path, s, s.Moved(TopLoc_Location(t)))
    ok(run(i, o))
    assert sorted(round(float(x.lo[0])) for x in load(o)[0]) == [0, 100]


def test_preview_matches_export_and_can_change_settings(tmp_path):
    small = [B(5 * k, 0, 2, 1, 1, 1) for k in range(5)]
    i, o = save(tmp_path, drill(B(0, 0, 0, 80, 50, 2), (4, 44, 1.5), (40, 25, .3), (50, 25, .3)), *small, B(40, 40, 2, 9, 9, 9))
    s = Session()
    info = s.open(i, str(tmp_path / "v.glb"))
    assert info["solids"] == 7 and info["size_mm"] == [80, 50, 11]
    none = s.preview({"min_pct": 0}, str(tmp_path / "p.glb"))
    some = s.preview({"min_pct": 5}, str(tmp_path / "p.glb"))
    assert none["removed"] == [] and len(some["removed"]) == 5
    again = s.preview({"min_pct": 0}, str(tmp_path / "p.glb"))
    assert again == none
    r = s.save({"min_pct": 5}, o)
    ok(r)
    assert (r["solids_out"], r["faces_out"]) == (some["solids_out"], some["faces_out"])


def test_staged_save_matches_save(tmp_path):
    i, o = save(tmp_path, drill(B(0, 0, 0, 80, 50, 2), (4, 44, 1.5), (40, 25, .3)), B(40, 40, 2, 9, 9, 9))
    s = Session()
    s.open(i, str(tmp_path / "v.glb"))
    whole = s.save({"min_pct": 5}, o)
    for pcurves in (0, 1):
        r = s.write({"min_pct": 5}, o, pcurves)
        c = verify(o, r["LO"], r["HI"])
        assert {k: whole[k] for k in c} == c and set(c["invalid_parts"]) <= set(r["src_bad"])


def test_out_of_memory_is_not_swallowed():
    not_memory(RuntimeError("bad surface"))
    for e in (MemoryError(), RuntimeError("std::bad_alloc")):
        with pytest.raises(MemoryError):
            not_memory(e)


def test_bad_input_and_overwrite_refused(tmp_path):
    (tmp_path / "x.step").write_text("not a step file")
    for dst in ("y.step", "x.step"):
        with pytest.raises(SystemExit):
            main([str(tmp_path / "x.step"), str(tmp_path / dst)])
    assert (tmp_path / "x.step").read_text() == "not a step file"


def test_iges_in_and_mesh_out(tmp_path):
    from OCP.IGESControl import IGESControl_Writer
    import trimesh
    plate = drill(B(0, 0, 0, 80, 50, 1.6), (4, 4, 1.5), (76, 46, 1.5))
    w = IGESControl_Writer("MM", 1)
    w.AddShape(plate)
    w.AddShape(B(10, 10, 1.6, 20, 10, 15))
    w.ComputeModel()
    i = str(tmp_path / "i.igs")
    assert w.Write(i)
    ok(run(i, str(tmp_path / "o.step")))
    for name in ("o.stl", "o.glb"):
        o = str(tmp_path / name)
        r = run(i, o)
        ok(r)
        assert r["triangles"] > 0 and r["size_mm"] == [80, 50, 16.6]
    up = trimesh.load(str(tmp_path / "o.glb")).bounds   # glTF: metres, Y up
    assert abs(up[1][1] - up[0][1] - 0.0166) < 1e-6


def test_unknown_formats_refused(tmp_path):
    i, _ = save(tmp_path, B(0, 0, 0, 10, 10, 10))
    with pytest.raises(SystemExit):
        main([i, str(tmp_path / "o.obj")])
    (tmp_path / "x.obj").write_text("v 0 0 0")
    with pytest.raises(SystemExit):
        main([str(tmp_path / "x.obj"), str(tmp_path / "o.step")])
