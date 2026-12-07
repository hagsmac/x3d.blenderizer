"""Showcase scenes built as real geometry-node trees. Each builder is idempotent: it replaces its own object and node group."""
import math
import os
import bpy

GOLDEN_DEG = 180.0 * (3.0 - math.sqrt(5.0))  # 137.5077...


def _node(nt, kind, loc, **inputs):
    n = nt.nodes.new(kind)
    n.location = loc
    for k, v in inputs.items():
        n.inputs[k].default_value = v
    return n


def _math(nt, op, loc, a=None, b=None):
    n = nt.nodes.new("ShaderNodeMath")
    n.operation = op
    n.location = loc
    if a is not None:
        n.inputs[0].default_value = a
    if b is not None:
        n.inputs[1].default_value = b
    return n


def _material(name, rgb, glow=None):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.45
    if glow:   # (rgb, strength): the exporter writes it as emissiveColor, so every engine shows the same glow
        bsdf.inputs["Emission Color"].default_value = (*glow[0], 1.0)
        bsdf.inputs["Emission Strength"].default_value = glow[1]
    m.diffuse_color = (*rgb, 1.0)
    return m


def build_g1(name="G1_Bloom", group="GN_Bloom", floret=("Floret", (0.95, 0.55, 0.08), None)):
    """G1 phyllotaxis bloom: Points on the golden angle, r = spread * sqrt(i), a dome lift, florets instanced and scaled by index."""
    if name in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects[name], do_unlink=True)
    ng = bpy.data.node_groups.get(group)
    if ng:
        bpy.data.node_groups.remove(ng)
    ng = bpy.data.node_groups.new(group, "GeometryNodeTree")
    io = ng.interface
    io.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    specs = [("Count", "NodeSocketInt", 600, 1, 2000), ("Angle", "NodeSocketFloat", GOLDEN_DEG, 90.0, 180.0),
             ("Spread", "NodeSocketFloat", 0.09, 0.02, 0.3), ("Lift", "NodeSocketFloat", 0.35, -1.0, 1.0),
             ("Size", "NodeSocketFloat", 0.075, 0.01, 0.3)]
    for nm, kind, dv, lo, hi in specs:
        s = io.new_socket(nm, in_out="INPUT", socket_type=kind)
        s.default_value, s.min_value, s.max_value = dv, lo, hi
    nt = ng
    gi = _node(nt, "NodeGroupInput", (-1200, 0))
    go = _node(nt, "NodeGroupOutput", (900, 0))
    idx = _node(nt, "GeometryNodeInputIndex", (-1200, -300))
    # angle (radians) = i * Angle * pi/180
    rad = _math(nt, "MULTIPLY", (-1000, -200), b=math.pi / 180.0)
    nt.links.new(gi.outputs["Angle"], rad.inputs[0])
    ang = _math(nt, "MULTIPLY", (-800, -200))
    nt.links.new(idx.outputs[0], ang.inputs[0]); nt.links.new(rad.outputs[0], ang.inputs[1])
    # r = Spread * sqrt(i)
    sq = _math(nt, "SQRT", (-1000, -400)); nt.links.new(idx.outputs[0], sq.inputs[0])
    r = _math(nt, "MULTIPLY", (-800, -400)); nt.links.new(sq.outputs[0], r.inputs[0]); nt.links.new(gi.outputs["Spread"], r.inputs[1])
    cos = _math(nt, "COSINE", (-600, -150)); nt.links.new(ang.outputs[0], cos.inputs[0])
    sin = _math(nt, "SINE", (-600, -250)); nt.links.new(ang.outputs[0], sin.inputs[0])
    x = _math(nt, "MULTIPLY", (-400, -150)); nt.links.new(cos.outputs[0], x.inputs[0]); nt.links.new(r.outputs[0], x.inputs[1])
    y = _math(nt, "MULTIPLY", (-400, -250)); nt.links.new(sin.outputs[0], y.inputs[0]); nt.links.new(r.outputs[0], y.inputs[1])
    # z = Lift * r^2  (a dome)
    r2 = _math(nt, "POWER", (-600, -450), b=2.0); nt.links.new(r.outputs[0], r2.inputs[0])
    z = _math(nt, "MULTIPLY", (-400, -450)); nt.links.new(r2.outputs[0], z.inputs[0]); nt.links.new(gi.outputs["Lift"], z.inputs[1])
    xyz = _node(nt, "ShaderNodeCombineXYZ", (-200, -250))
    nt.links.new(x.outputs[0], xyz.inputs[0]); nt.links.new(y.outputs[0], xyz.inputs[1]); nt.links.new(z.outputs[0], xyz.inputs[2])
    pts = _node(nt, "GeometryNodePoints", (-200, 100))
    nt.links.new(gi.outputs["Count"], pts.inputs["Count"]); nt.links.new(xyz.outputs[0], pts.inputs["Position"])
    # scale = Size * (0.45 + 0.55 * i / Count)
    frac = _math(nt, "DIVIDE", (-400, -650)); nt.links.new(idx.outputs[0], frac.inputs[0]); nt.links.new(gi.outputs["Count"], frac.inputs[1])
    ma = _math(nt, "MULTIPLY_ADD", (-200, -650), a=None, b=0.55); ma.inputs[2].default_value = 0.45; nt.links.new(frac.outputs[0], ma.inputs[0])
    sc = _math(nt, "MULTIPLY", (0, -650)); nt.links.new(ma.outputs[0], sc.inputs[0]); nt.links.new(gi.outputs["Size"], sc.inputs[1])
    ico = _node(nt, "GeometryNodeMeshIcoSphere", (100, -100), Radius=1.0, Subdivisions=1)
    setm = _node(nt, "GeometryNodeSetMaterial", (300, -100))
    setm.inputs["Material"].default_value = _material(*floret)
    nt.links.new(ico.outputs["Mesh"], setm.inputs["Geometry"])
    iop = _node(nt, "GeometryNodeInstanceOnPoints", (550, 50))
    nt.links.new(pts.outputs["Points"], iop.inputs["Points"]); nt.links.new(setm.outputs["Geometry"], iop.inputs["Instance"])
    nt.links.new(sc.outputs[0], iop.inputs["Scale"])
    nt.links.new(iop.outputs["Instances"], go.inputs["Geometry"])

    me = bpy.data.meshes.new(name)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    mod = ob.modifiers.new(group, "NODES")
    mod.node_group = ng
    return ob


def _group(name, specs):
    ng = bpy.data.node_groups.get(name)
    if ng:
        bpy.data.node_groups.remove(ng)
    ng = bpy.data.node_groups.new(name, "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    for nm, kind, dv, lo, hi in specs:
        sk = ng.interface.new_socket(nm, in_out="INPUT", socket_type=kind)
        sk.default_value, sk.min_value, sk.max_value = dv, lo, hi
    return ng


def _object(name, ng, color_attr=False):
    if name in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects[name], do_unlink=True)
    me = bpy.data.meshes.new(name)
    if color_attr:  # the evaluated mesh inherits this as its active colour, so the exporter writes the node tree's "Color"
        me.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
        me.color_attributes.active_color_name = "Color"
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.modifiers.new(ng.name, "NODES").node_group = ng
    return ob


def _vmath(nt, op, loc):
    n = nt.nodes.new("ShaderNodeVectorMath")
    n.operation = op
    n.location = loc
    return n


def build_g2():
    """G2 spiral ribbon: Curve Spiral -> Resample -> ripple (Set Position) -> colour by spline parameter (Store Named
    Attribute "Color", HSV) -> Curve to Mesh with a flat quadrilateral profile."""
    ng = _group("GN_Spiral", [("Turns", "NodeSocketFloat", 4.0, 1.0, 8.0), ("Height", "NodeSocketFloat", 2.4, 0.5, 4.0),
                              ("Radius", "NodeSocketFloat", 1.3, 0.4, 2.5), ("Taper", "NodeSocketFloat", 0.35, 0.1, 1.0),
                              ("Width", "NodeSocketFloat", 0.32, 0.05, 0.8), ("Hue", "NodeSocketFloat", 0.8, 0.0, 1.0)])
    nt = ng
    gi = _node(nt, "NodeGroupInput", (-1100, 0))
    go = _node(nt, "NodeGroupOutput", (900, 0))
    end_r = _math(nt, "MULTIPLY", (-900, -150))
    nt.links.new(gi.outputs["Radius"], end_r.inputs[0]); nt.links.new(gi.outputs["Taper"], end_r.inputs[1])
    sp = _node(nt, "GeometryNodeCurveSpiral", (-700, 100), Resolution=48)
    nt.links.new(gi.outputs["Turns"], sp.inputs["Rotations"]); nt.links.new(gi.outputs["Radius"], sp.inputs["Start Radius"])
    nt.links.new(end_r.outputs[0], sp.inputs["End Radius"]); nt.links.new(gi.outputs["Height"], sp.inputs["Height"])
    rs = _node(nt, "GeometryNodeResampleCurve", (-500, 100), Count=260)
    nt.links.new(sp.outputs["Curve"], rs.inputs["Curve"])
    par = _node(nt, "GeometryNodeSplineParameter", (-700, -300))
    # ripple: z offset 0.06 * sin(factor * 2pi * 3 * turns)
    f1 = _math(nt, "MULTIPLY", (-500, -300), b=2 * math.pi * 3); nt.links.new(par.outputs["Factor"], f1.inputs[0])
    f2 = _math(nt, "MULTIPLY", (-350, -300)); nt.links.new(f1.outputs[0], f2.inputs[0]); nt.links.new(gi.outputs["Turns"], f2.inputs[1])
    sn = _math(nt, "SINE", (-200, -300)); nt.links.new(f2.outputs[0], sn.inputs[0])
    am = _math(nt, "MULTIPLY", (-50, -300), b=0.06); nt.links.new(sn.outputs[0], am.inputs[0])
    off = _node(nt, "ShaderNodeCombineXYZ", (100, -300)); nt.links.new(am.outputs[0], off.inputs[2])
    sp2 = _node(nt, "GeometryNodeSetPosition", (-300, 100)); nt.links.new(rs.outputs["Curve"], sp2.inputs["Geometry"]); nt.links.new(off.outputs[0], sp2.inputs["Offset"])
    hue = _math(nt, "MULTIPLY", (-350, -500)); nt.links.new(par.outputs["Factor"], hue.inputs[0]); nt.links.new(gi.outputs["Hue"], hue.inputs[1])
    cc = _node(nt, "FunctionNodeCombineColor", (-100, -500)); cc.mode = "HSV"
    nt.links.new(hue.outputs[0], cc.inputs[0]); cc.inputs[1].default_value = 0.75; cc.inputs[2].default_value = 0.95
    st = _node(nt, "GeometryNodeStoreNamedAttribute", (100, 100)); st.data_type = "FLOAT_COLOR"; st.domain = "POINT"
    st.inputs["Name"].default_value = "Color"
    nt.links.new(sp2.outputs["Geometry"], st.inputs["Geometry"]); nt.links.new(cc.outputs["Color"], st.inputs["Value"])
    prof = _node(nt, "GeometryNodeCurvePrimitiveQuadrilateral", (100, -100), Height=0.05)
    nt.links.new(gi.outputs["Width"], prof.inputs["Width"])
    c2m = _node(nt, "GeometryNodeCurveToMesh", (350, 100)); nt.links.new(st.outputs["Geometry"], c2m.inputs["Curve"]); nt.links.new(prof.outputs["Curve"], c2m.inputs["Profile Curve"])
    setm = _node(nt, "GeometryNodeSetMaterial", (600, 100)); setm.inputs["Material"].default_value = _material("Ribbon", (0.9, 0.9, 0.9))
    nt.links.new(c2m.outputs["Mesh"], setm.inputs["Geometry"]); nt.links.new(setm.outputs["Geometry"], go.inputs["Geometry"])
    return _object("G2_Spiral", ng, color_attr=True)


def build_g3():
    """G3 terrain + scatter: Grid -> noise heights (Set Position) -> rocks distributed only on faces whose normal is
    within Max Slope of vertical (Normal.z >= cos(Max Slope)), instanced with a random size."""
    ng = _group("GN_Terrain", [("Amplitude", "NodeSocketFloat", 0.9, 0.0, 2.0), ("Noise Scale", "NodeSocketFloat", 0.45, 0.1, 2.0),
                               ("Max Slope", "NodeSocketFloat", 22.0, 2.0, 60.0), ("Density", "NodeSocketFloat", 3.0, 0.2, 12.0),
                               ("Seed", "NodeSocketInt", 7, 0, 999)])
    nt = ng
    gi = _node(nt, "NodeGroupInput", (-1200, 0))
    go = _node(nt, "NodeGroupOutput", (1000, 0))
    grid = _node(nt, "GeometryNodeMeshGrid", (-1000, 200), **{"Size X": 6.0, "Size Y": 6.0, "Vertices X": 56, "Vertices Y": 56})
    pos = _node(nt, "GeometryNodeInputPosition", (-1000, -100))
    nz = _node(nt, "ShaderNodeTexNoise", (-800, -100), Detail=3.0)
    nt.links.new(pos.outputs["Position"], nz.inputs["Vector"]); nt.links.new(gi.outputs["Noise Scale"], nz.inputs["Scale"])
    c = _math(nt, "SUBTRACT", (-600, -100), b=0.5); nt.links.new(nz.outputs["Factor"], c.inputs[0])
    h = _math(nt, "MULTIPLY", (-450, -100)); nt.links.new(c.outputs[0], h.inputs[0])
    a2 = _math(nt, "MULTIPLY", (-600, -250), b=2.0); nt.links.new(gi.outputs["Amplitude"], a2.inputs[0]); nt.links.new(a2.outputs[0], h.inputs[1])
    off = _node(nt, "ShaderNodeCombineXYZ", (-300, -100)); nt.links.new(h.outputs[0], off.inputs[2])
    sp = _node(nt, "GeometryNodeSetPosition", (-300, 200)); nt.links.new(grid.outputs["Mesh"], sp.inputs["Geometry"]); nt.links.new(off.outputs[0], sp.inputs["Offset"])
    soil = _node(nt, "GeometryNodeSetMaterial", (-100, 300)); soil.inputs["Material"].default_value = _material("Meadow", (0.22, 0.42, 0.16))
    nt.links.new(sp.outputs["Geometry"], soil.inputs["Geometry"])
    nrm = _node(nt, "GeometryNodeInputNormal", (-300, -400)); sep = _node(nt, "ShaderNodeSeparateXYZ", (-150, -400))
    nt.links.new(nrm.outputs["Normal"], sep.inputs["Vector"])
    rad = _math(nt, "RADIANS", (-300, -550)); nt.links.new(gi.outputs["Max Slope"], rad.inputs[0])
    cs = _math(nt, "COSINE", (-150, -550)); nt.links.new(rad.outputs[0], cs.inputs[0])
    cmp = _node(nt, "FunctionNodeCompare", (0, -450)); cmp.data_type = "FLOAT"; cmp.operation = "GREATER_EQUAL"
    nt.links.new(sep.outputs["Z"], cmp.inputs["A"]); nt.links.new(cs.outputs[0], cmp.inputs["B"])
    dist = _node(nt, "GeometryNodeDistributePointsOnFaces", (200, 0)); nt.links.new(sp.outputs["Geometry"], dist.inputs["Mesh"])
    nt.links.new(cmp.outputs["Result"], dist.inputs["Selection"]); nt.links.new(gi.outputs["Density"], dist.inputs["Density"]); nt.links.new(gi.outputs["Seed"], dist.inputs["Seed"])
    rnd = _node(nt, "FunctionNodeRandomValue", (200, -300)); rnd.data_type = "FLOAT"
    fl = [i for i in rnd.inputs if i.type == "VALUE"]; fl[0].default_value, fl[1].default_value = 0.05, 0.12  # Min, Max of the FLOAT variant
    nt.links.new(gi.outputs["Seed"], rnd.inputs["Seed"])
    rock = _node(nt, "GeometryNodeMeshIcoSphere", (200, -150), Radius=1.0, Subdivisions=1)
    rm = _node(nt, "GeometryNodeSetMaterial", (400, -150)); rm.inputs["Material"].default_value = _material("Rock", (0.42, 0.40, 0.38))
    nt.links.new(rock.outputs["Mesh"], rm.inputs["Geometry"])
    iop = _node(nt, "GeometryNodeInstanceOnPoints", (600, 0)); nt.links.new(dist.outputs["Points"], iop.inputs["Points"])
    nt.links.new(rm.outputs["Geometry"], iop.inputs["Instance"]); nt.links.new(next(o for o in rnd.outputs if o.type == "VALUE" and o.enabled), iop.inputs["Scale"])
    j = _node(nt, "GeometryNodeJoinGeometry", (800, 100)); nt.links.new(iop.outputs["Instances"], j.inputs[0]); nt.links.new(soil.outputs["Geometry"], j.inputs[0])
    nt.links.new(j.outputs[0], go.inputs["Geometry"])
    return _object("G3_Terrain", ng)


BALL_R = 0.9


def build_g4():
    """G4 drape: a sheet dropped onto a ball inside a Simulation Zone. Each step: v += g dt; p += v dt; a point inside
    the ball is put back on its surface and stopped; a point below the ground is put on it and stopped. Frames 1-97."""
    sc = bpy.context.scene
    sc.frame_start, sc.frame_end, sc.render.fps = 1, 97, 24
    ng = _group("GN_Drape", [("Drop", "NodeSocketFloat", 2.2, 1.0, 4.0),
                             ("Gravity", "NodeSocketFloat", 9.81, 1.0, 20.0), ("Cells", "NodeSocketInt", 28, 8, 48)])
    nt = ng
    gi = _node(nt, "NodeGroupInput", (-1500, 0))
    go = _node(nt, "NodeGroupOutput", (1500, 0))
    ballr = nt.nodes.new("ShaderNodeValue"); ballr.location = (-1300, -500); ballr.label = "Ball radius"
    ballr.outputs[0].default_value = BALL_R  # fixed: the ball is a separate mesh object of this radius
    grid = _node(nt, "GeometryNodeMeshGrid", (-1300, 200), **{"Size X": 3.2, "Size Y": 3.2})
    nt.links.new(gi.outputs["Cells"], grid.inputs["Vertices X"]); nt.links.new(gi.outputs["Cells"], grid.inputs["Vertices Y"])
    lift = _node(nt, "ShaderNodeCombineXYZ", (-1300, 0)); nt.links.new(gi.outputs["Drop"], lift.inputs[2])
    sp0 = _node(nt, "GeometryNodeSetPosition", (-1100, 200)); nt.links.new(grid.outputs["Mesh"], sp0.inputs["Geometry"]); nt.links.new(lift.outputs[0], sp0.inputs["Offset"])
    si = nt.nodes.new("GeometryNodeSimulationInput"); si.location = (-900, 200)
    so = nt.nodes.new("GeometryNodeSimulationOutput"); so.location = (1100, 200)
    si.pair_with_output(so)
    nt.links.new(sp0.outputs["Geometry"], si.inputs[0])
    vel = _node(nt, "GeometryNodeInputNamedAttribute", (-900, -100)); vel.data_type = "FLOAT_VECTOR"; vel.inputs["Name"].default_value = "vel"
    gz = _math(nt, "MULTIPLY", (-900, -300), b=-1.0); nt.links.new(gi.outputs["Gravity"], gz.inputs[0])
    gv = _node(nt, "ShaderNodeCombineXYZ", (-750, -300)); nt.links.new(gz.outputs[0], gv.inputs[2])
    gdt = _vmath(nt, "SCALE", (-600, -300)); nt.links.new(gv.outputs[0], gdt.inputs[0]); nt.links.new(si.outputs["Delta Time"], gdt.inputs["Scale"])
    v1 = _vmath(nt, "ADD", (-450, -150)); nt.links.new(vel.outputs["Attribute"], v1.inputs[0]); nt.links.new(gdt.outputs[0], v1.inputs[1])
    vdt = _vmath(nt, "SCALE", (-300, -150)); nt.links.new(v1.outputs[0], vdt.inputs[0]); nt.links.new(si.outputs["Delta Time"], vdt.inputs["Scale"])
    pos = _node(nt, "GeometryNodeInputPosition", (-450, 50))
    p1 = _vmath(nt, "ADD", (-150, 0)); nt.links.new(pos.outputs[0], p1.inputs[0]); nt.links.new(vdt.outputs[0], p1.inputs[1])
    # ball: centre (0, 0, Ball), radius Ball
    ctr = _node(nt, "ShaderNodeCombineXYZ", (-150, -400)); nt.links.new(ballr.outputs[0], ctr.inputs[2])
    d = _vmath(nt, "SUBTRACT", (0, -250)); nt.links.new(p1.outputs[0], d.inputs[0]); nt.links.new(ctr.outputs[0], d.inputs[1])
    ln = _vmath(nt, "LENGTH", (150, -250)); nt.links.new(d.outputs[0], ln.inputs[0])
    inside = _node(nt, "FunctionNodeCompare", (300, -250)); inside.data_type = "FLOAT"; inside.operation = "LESS_THAN"
    nt.links.new(ln.outputs["Value"], inside.inputs["A"]); nt.links.new(ballr.outputs[0], inside.inputs["B"])
    nd = _vmath(nt, "NORMALIZE", (150, -450)); nt.links.new(d.outputs[0], nd.inputs[0])
    sc_ = _vmath(nt, "SCALE", (300, -450)); nt.links.new(nd.outputs[0], sc_.inputs[0]); nt.links.new(ballr.outputs[0], sc_.inputs["Scale"])
    onb = _vmath(nt, "ADD", (450, -450)); nt.links.new(ctr.outputs[0], onb.inputs[0]); nt.links.new(sc_.outputs[0], onb.inputs[1])
    sw_p = _node(nt, "GeometryNodeSwitch", (600, -100)); sw_p.input_type = "VECTOR"
    nt.links.new(inside.outputs["Result"], sw_p.inputs["Switch"]); nt.links.new(p1.outputs[0], sw_p.inputs["False"]); nt.links.new(onb.outputs[0], sw_p.inputs["True"])
    sw_v = _node(nt, "GeometryNodeSwitch", (600, -300)); sw_v.input_type = "VECTOR"
    nt.links.new(inside.outputs["Result"], sw_v.inputs["Switch"]); nt.links.new(v1.outputs[0], sw_v.inputs["False"])
    # ground: z < 0 -> z = 0 and stop
    sep = _node(nt, "ShaderNodeSeparateXYZ", (750, -100)); nt.links.new(sw_p.outputs[0], sep.inputs[0])
    under = _node(nt, "FunctionNodeCompare", (900, -250)); under.data_type = "FLOAT"; under.operation = "LESS_THAN"
    nt.links.new(sep.outputs["Z"], under.inputs["A"])
    zc = _math(nt, "MAXIMUM", (900, -100), b=0.0); nt.links.new(sep.outputs["Z"], zc.inputs[0])
    p2 = _node(nt, "ShaderNodeCombineXYZ", (1000, -100)); nt.links.new(sep.outputs["X"], p2.inputs[0]); nt.links.new(sep.outputs["Y"], p2.inputs[1]); nt.links.new(zc.outputs[0], p2.inputs[2])
    sw_g = _node(nt, "GeometryNodeSwitch", (1000, -300)); sw_g.input_type = "VECTOR"
    nt.links.new(under.outputs["Result"], sw_g.inputs["Switch"]); nt.links.new(sw_v.outputs[0], sw_g.inputs["False"])
    setp = _node(nt, "GeometryNodeSetPosition", (800, 200)); nt.links.new(si.outputs[1], setp.inputs["Geometry"]); nt.links.new(p2.outputs[0], setp.inputs["Position"])
    stv = _node(nt, "GeometryNodeStoreNamedAttribute", (950, 200)); stv.data_type = "FLOAT_VECTOR"; stv.domain = "POINT"; stv.inputs["Name"].default_value = "vel"
    nt.links.new(setp.outputs["Geometry"], stv.inputs["Geometry"]); nt.links.new(sw_g.outputs[0], stv.inputs["Value"])
    nt.links.new(stv.outputs["Geometry"], so.inputs[1])
    setm = _node(nt, "GeometryNodeSetMaterial", (1300, 200)); setm.inputs["Material"].default_value = _material("Cloth", (0.75, 0.18, 0.22))
    nt.links.new(so.outputs[0], setm.inputs["Geometry"]); nt.links.new(setm.outputs["Geometry"], go.inputs["Geometry"])
    ob = _object("G4_Sheet", ng)
    # the ball, a plain mesh object (not in the node tree) so the sheet's vertex order stays the sheet's
    if "G4_Ball" in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects["G4_Ball"], do_unlink=True)
    r = BALL_R
    bpy.ops.mesh.primitive_uv_sphere_add(segments=32, ring_count=16, radius=r * 0.985, location=(0, 0, r))
    ball = bpy.context.active_object
    ball.name = "G4_Ball"
    ball.data.materials.append(_material("Ball", (0.85, 0.85, 0.82)))
    sc.frame_set(1)
    return ob


def _nebula_material():
    """Emission from the tree's "Color", alpha from "splat_opacity": what Blender's viewport shows of the splats.
    Blender has no Gaussian-splat renderer; these are spheres of the splat's size, a stand-in for the eye only."""
    m = bpy.data.materials.get("Nebula") or bpy.data.materials.new("Nebula")
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial"); out.location = (400, 0)
    col = nt.nodes.new("ShaderNodeAttribute"); col.attribute_type = "GEOMETRY"; col.attribute_name = "Color"; col.location = (-400, 100)
    op = nt.nodes.new("ShaderNodeAttribute"); op.attribute_type = "GEOMETRY"; op.attribute_name = "splat_opacity"; op.location = (-400, -150)
    em = nt.nodes.new("ShaderNodeEmission"); em.location = (-100, 100); em.inputs["Strength"].default_value = 2.5
    tr = nt.nodes.new("ShaderNodeBsdfTransparent"); tr.location = (-100, -100)
    mix = nt.nodes.new("ShaderNodeMixShader"); mix.location = (150, 0)
    nt.links.new(col.outputs["Color"], em.inputs["Color"])
    nt.links.new(op.outputs["Fac"], mix.inputs["Fac"])
    nt.links.new(tr.outputs[0], mix.inputs[1]); nt.links.new(em.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs["Surface"])
    try:
        m.surface_render_method = "BLENDED"
    except (AttributeError, TypeError):
        pass
    m.diffuse_color = (0.8, 0.6, 1.0, 1.0)
    return m


def build_nebula():
    """Splat nebula (not registered; kept for later) (SYNTHETIC: made by this tree, not captured from anything real). Points on Arms spiral arms:
    radius Size*sqrt(u), angle arm*2pi/Arms + Twist*radius + jitter, a thin disc 1.3 above the ground. Per point the tree
    stores what a Gaussian splat needs: splat_scale (flattened ellipsoid), splat_rot (quaternion), splat_opacity, Color
    (hue drifts outward). The output is a point cloud; x3dwrite turns it into an X3D 4.1 GaussianSplats node."""
    ng = _group("GN_Nebula", [("Count", "NodeSocketInt", 2400, 300, 8000), ("Arms", "NodeSocketInt", 3, 1, 6),
                              ("Twist", "NodeSocketFloat", 2.2, 0.0, 5.0), ("Size", "NodeSocketFloat", 2.2, 0.8, 3.0),
                              ("Splat", "NodeSocketFloat", 0.07, 0.02, 0.2), ("Hue", "NodeSocketFloat", 0.62, 0.0, 1.0)])
    nt = ng
    gi = _node(nt, "NodeGroupInput", (-1800, 0))
    go = _node(nt, "NodeGroupOutput", (1600, 0))

    def rnd(dt, lo, hi, seed, loc):
        n = nt.nodes.new("FunctionNodeRandomValue"); n.data_type = dt; n.location = loc
        n.inputs["Min"].default_value, n.inputs["Max"].default_value, n.inputs["Seed"].default_value = lo, hi, seed
        return n
    u = rnd("FLOAT", 0.0, 1.0, 2, (-1500, -100))
    arm = rnd("INT", 0, 2, 1, (-1500, 100))
    am1 = _math(nt, "SUBTRACT", (-1650, 200), b=1.0); nt.links.new(gi.outputs["Arms"], am1.inputs[0]); nt.links.new(am1.outputs[0], arm.inputs["Max"])
    jit = rnd("FLOAT", -0.35, 0.35, 3, (-1500, -300))
    thick = rnd("FLOAT", -0.18, 0.18, 4, (-1500, -500))
    sq = _math(nt, "POWER", (-1300, -100), b=0.5); nt.links.new(u.outputs["Value"], sq.inputs[0])
    r = _math(nt, "MULTIPLY", (-1150, -100)); nt.links.new(sq.outputs[0], r.inputs[0]); nt.links.new(gi.outputs["Size"], r.inputs[1])
    step = _math(nt, "DIVIDE", (-1300, 150), a=2 * math.pi); nt.links.new(gi.outputs["Arms"], step.inputs[1])
    a0 = _math(nt, "MULTIPLY", (-1150, 150)); nt.links.new(arm.outputs["Value"], a0.inputs[0]); nt.links.new(step.outputs[0], a0.inputs[1])
    tw = _math(nt, "MULTIPLY", (-1000, 0)); nt.links.new(r.outputs[0], tw.inputs[0]); nt.links.new(gi.outputs["Twist"], tw.inputs[1])
    a1 = _math(nt, "ADD", (-850, 100)); nt.links.new(a0.outputs[0], a1.inputs[0]); nt.links.new(tw.outputs[0], a1.inputs[1])
    ang = _math(nt, "ADD", (-700, 100)); nt.links.new(a1.outputs[0], ang.inputs[0]); nt.links.new(jit.outputs["Value"], ang.inputs[1])
    cs = _math(nt, "COSINE", (-550, 200)); nt.links.new(ang.outputs[0], cs.inputs[0])
    sn = _math(nt, "SINE", (-550, 50)); nt.links.new(ang.outputs[0], sn.inputs[0])
    x = _math(nt, "MULTIPLY", (-400, 200)); nt.links.new(cs.outputs[0], x.inputs[0]); nt.links.new(r.outputs[0], x.inputs[1])
    y = _math(nt, "MULTIPLY", (-400, 50)); nt.links.new(sn.outputs[0], y.inputs[0]); nt.links.new(r.outputs[0], y.inputs[1])
    inner = _math(nt, "SUBTRACT", (-700, -400), a=1.0); nt.links.new(u.outputs["Value"], inner.inputs[1])
    zt = _math(nt, "MULTIPLY", (-550, -400)); nt.links.new(thick.outputs["Value"], zt.inputs[0]); nt.links.new(inner.outputs[0], zt.inputs[1])
    z = _math(nt, "ADD", (-400, -400), b=1.3); nt.links.new(zt.outputs[0], z.inputs[0])
    pos = _node(nt, "ShaderNodeCombineXYZ", (-250, 100))
    nt.links.new(x.outputs[0], pos.inputs[0]); nt.links.new(y.outputs[0], pos.inputs[1]); nt.links.new(z.outputs[0], pos.inputs[2])
    sz = rnd("FLOAT", 0.6, 1.4, 5, (-400, -650))
    s = _math(nt, "MULTIPLY", (-250, -650)); nt.links.new(sz.outputs["Value"], s.inputs[0]); nt.links.new(gi.outputs["Splat"], s.inputs[1])
    sflat = _math(nt, "MULTIPLY", (-100, -750), b=0.4); nt.links.new(s.outputs[0], sflat.inputs[0])
    scl = _node(nt, "ShaderNodeCombineXYZ", (50, -650))
    nt.links.new(s.outputs[0], scl.inputs[0]); nt.links.new(s.outputs[0], scl.inputs[1]); nt.links.new(sflat.outputs[0], scl.inputs[2])
    pts = _node(nt, "GeometryNodePoints", (0, 100)); nt.links.new(gi.outputs["Count"], pts.inputs["Count"])
    nt.links.new(pos.outputs[0], pts.inputs["Position"]); nt.links.new(s.outputs[0], pts.inputs["Radius"])
    eul = rnd("FLOAT_VECTOR", (0.0, 0.0, 0.0), (2 * math.pi,) * 3, 6, (-100, -950))
    rot = _node(nt, "FunctionNodeEulerToRotation", (100, -950)); nt.links.new(eul.outputs["Value"], rot.inputs[0])
    opa = rnd("FLOAT", 0.35, 0.9, 7, (100, -1150))
    hue = _math(nt, "MULTIPLY_ADD", (-250, -1300), b=0.3); nt.links.new(u.outputs["Value"], hue.inputs[0]); nt.links.new(gi.outputs["Hue"], hue.inputs[2])
    hw = _math(nt, "FRACT", (-100, -1300)); nt.links.new(hue.outputs[0], hw.inputs[0])
    sat = _math(nt, "MULTIPLY_ADD", (-100, -1450), b=0.65, ); sat.inputs[2].default_value = 0.2; nt.links.new(u.outputs["Value"], sat.inputs[0])
    cc = _node(nt, "FunctionNodeCombineColor", (100, -1350)); cc.mode = "HSV"
    nt.links.new(hw.outputs[0], cc.inputs[0]); nt.links.new(sat.outputs[0], cc.inputs[1]); cc.inputs[2].default_value = 1.0
    prev = pts.outputs["Points"]
    for i, (name, dt, sock) in enumerate([("splat_scale", "FLOAT_VECTOR", scl.outputs[0]), ("splat_rot", "QUATERNION", rot.outputs[0]),
                                          ("splat_opacity", "FLOAT", opa.outputs["Value"]), ("Color", "FLOAT_COLOR", cc.outputs["Color"])]):
        st = _node(nt, "GeometryNodeStoreNamedAttribute", (300 + 220 * i, 100)); st.data_type = dt; st.domain = "POINT"
        st.inputs["Name"].default_value = name
        nt.links.new(prev, st.inputs["Geometry"]); nt.links.new(sock, st.inputs["Value"]); prev = st.outputs["Geometry"]
    setm = _node(nt, "GeometryNodeSetMaterial", (1300, 100)); setm.inputs["Material"].default_value = _nebula_material()
    nt.links.new(prev, setm.inputs["Geometry"]); nt.links.new(setm.outputs["Geometry"], go.inputs["Geometry"])
    ob = _object("G5_Nebula", ng)
    _show_in_viewport(ob)
    return ob


# ---------- G5: real Gaussian-splat captures (Niantic's SPZ samples), placed by a node tree ----------
import os as _os
SPZ_DIR = _os.environ.get("BLENDERIZER_SPZ", _os.path.expanduser("~/Projects/x3d/work/spz-check/x3d.spz/samples"))
CAPTURES = [("Lizard", "hornedlizard.spz"), ("Raccoons", "racoonfamily.spz")]
PROXY_N = 100000   # splats shown in Blender per capture; the export references the whole file
_SPZ_CODEC = _os.path.expanduser("~/Projects/x3d/work/nvidia-phase1/x3d.nVidia-spz/src")   # x3dnv.spz, checked against libspz


def _spz_proxy(name, fname, path=None, radius=4.0):
    """A point-cloud stand-in for one capture: the PROXY_N most opaque splats within 4 units of its centre, colour from
    the SH DC term (sRGB, decoded to linear for Blender), radius from the splat's mean scale. Blender cannot draw
    Gaussians; this is for the eye and for placing it. Cached as .npz beside the hub's cache."""
    import numpy as np
    cache = _os.path.join(_os.path.dirname(_os.path.dirname(_os.path.dirname(_os.path.abspath(__file__)))), "cache", "spz-proxy-%s.npz" % name)
    z = np.load(cache) if _os.path.exists(cache) else None
    if z is not None and "M" in z.files:
        P, C, R, A, n_all, M = z["P"], z["C"], z["R"], z["A"], int(z["n_all"]), z["M"]
        D = int(z["D"]) if "D" in z.files else 3
        dec = str(z["dec"]) if "dec" in z.files else "x3dnv.spz"   # caches written before the degree was kept: Niantic's samples, degree 3
    else:
        import sys
        if _os.path.isdir(_SPZ_CODEC) and _SPZ_CODEC not in sys.path:
            sys.path.insert(0, _SPZ_CODEC)
        try:
            from x3dnv import spz
        except ImportError:   # a host without the x3d.nVidia SPZ checkout (the Space): the link's own reader does the job
            spz = None
        with open(path or _os.path.join(SPZ_DIR, fname), "rb") as f:
            data = f.read()
        try:
            if spz is None:
                raise ValueError("no x3dnv")
            c, dec = spz.decode(data), "x3dnv.spz"
        except ValueError:   # x3dnv reads version 2 only; Marble writes version 3 (a new rotation encoding). spzlite reads both and agrees
            from . import spzlite   # with x3dnv to 6e-8 on every field the proxy uses (checked on both Niantic samples, 2026-12-06)
            c = spzlite.decode(data)
            dec = "spzlite (v%d)" % int(getattr(c, "version", 0))
        n_all = int(c.n)
        D = int(c.degree) if hasattr(c, "degree") else int(round(c.sh.shape[1] ** 0.5)) - 1   # x3dnv: K = (degree + 1)^2 rows
        P = c.positions
        # the capture's centre as every reader can compute it: the per-axis median of ALL its splats (SPZ frame, Y-up);
        # numpy's median of an even count averages the two middle values, x3d.wgpu takes the upper one: n//2 here too
        M = np.array([np.sort(P[:, k])[n_all // 2] for k in range(3)], np.float64)
        keep = np.where(np.linalg.norm(P - np.median(P, 0), axis=1) < radius)[0] if radius else np.arange(n_all)   # an interior keeps every splat
        keep = keep[np.argsort(-c.opacities[keep])][:PROXY_N]
        srgb = np.clip(0.5 + 0.2820948 * c.sh[keep, 0, :], 0, 1)
        P, C, R, A = P[keep].astype(np.float32), (srgb ** 2.2).astype(np.float32), c.scales[keep].mean(1).astype(np.float32), c.opacities[keep].astype(np.float32)
        _os.makedirs(_os.path.dirname(cache), exist_ok=True)
        np.savez(cache, P=P, C=C, R=R, A=A, n_all=n_all, M=M, D=D, dec=dec)
    me_name = "BZ_proxy_" + name
    if me_name in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects[me_name], do_unlink=True)
    me = bpy.data.meshes.new(me_name)
    zup = np.stack([P[:, 0], -P[:, 2], P[:, 1]], 1)   # SPZ / X3D (Y-up) -> Blender (Z-up)
    me.vertices.add(len(zup)); me.vertices.foreach_set("co", zup.ravel())
    col = me.color_attributes.new("Color", "FLOAT_COLOR", "POINT")
    col.data.foreach_set("color", np.concatenate([C, np.ones((len(C), 1), np.float32)], 1).ravel())
    me.attributes.new("splat_r", "FLOAT", "POINT").data.foreach_set("value", np.clip(R * 1.6, 0.002, 0.05))
    me.attributes.new("splat_opacity", "FLOAT", "POINT").data.foreach_set("value", A)
    ob = bpy.data.objects.new(me_name, me)
    # not linked into the scene: GN_Captures reaches it through Object Info, and the exporter (which walks the scene)
    # never sees 100k vertices it would only write for the link to delete (that made exports slow enough to time out)
    ob.use_fake_user = True
    ob["spz"], ob["spz_count"], ob["spz_median"], ob["spz_degree"], ob["spz_decoder"] = fname, n_all, [float(v) for v in M], D, dec
    return ob


def build_g5():
    """G5 captured splats: Niantic's two SPZ samples (a horned lizard, a raccoon family; ~0.8-0.9 M splats each, SH
    degree 3), placed on the stage by GN_Captures. Show: 0 lizard, 1 raccoons, 2 both, Gap apart. Spin, Scale and Lift
    move the whole capture. x3dwrite turns the same inputs into one Transform per capture around
    <GaussianSplats url="....spz">, so engines get the full file, not Blender's proxy."""
    if "G5_Nebula" in bpy.data.objects:   # the earlier synthetic G5: one G5 object, or the link would drive the wrong tree
        bpy.data.objects.remove(bpy.data.objects["G5_Nebula"], do_unlink=True)
    proxies = [_spz_proxy(n, f) for n, f in CAPTURES]
    ng = _group("GN_Captures", [("Show", "NodeSocketInt", 0, 0, 2), ("Spin", "NodeSocketFloat", 0.0, -180.0, 180.0),
                                ("Scale", "NodeSocketFloat", 1.0, 0.2, 1.5), ("Lift", "NodeSocketFloat", 0.0, -1.0, 2.5),
                                ("Gap", "NodeSocketFloat", 10.0, 0.0, 16.0)])
    nt = ng
    gi = _node(nt, "NodeGroupInput", (-1400, 0))
    go = _node(nt, "NodeGroupOutput", (1400, 0))
    half = _math(nt, "MULTIPLY", (-1200, -300), b=0.5); nt.links.new(gi.outputs["Gap"], half.inputs[0])
    rad = _math(nt, "RADIANS", (-1200, -100)); nt.links.new(gi.outputs["Spin"], rad.inputs[0])
    rot = _node(nt, "ShaderNodeCombineXYZ", (-1000, -100)); nt.links.new(rad.outputs[0], rot.inputs[2])
    sc3 = _node(nt, "ShaderNodeCombineXYZ", (-1000, -250))
    for k in range(3):
        nt.links.new(gi.outputs["Scale"], sc3.inputs[k])
    joins = _node(nt, "GeometryNodeJoinGeometry", (900, 0))
    for i, pr in enumerate(proxies):
        oi = _node(nt, "GeometryNodeObjectInfo", (-800, 300 - 400 * i)); oi.inputs["Object"].default_value = pr; oi.transform_space = "ORIGINAL"
        m2p = _node(nt, "GeometryNodeMeshToPoints", (-600, 300 - 400 * i))
        rr = _node(nt, "GeometryNodeInputNamedAttribute", (-800, 150 - 400 * i)); rr.data_type = "FLOAT"; rr.inputs["Name"].default_value = "splat_r"
        nt.links.new(oi.outputs["Geometry"], m2p.inputs["Mesh"]); nt.links.new(rr.outputs["Attribute"], m2p.inputs["Radius"])
        # both: lizard at -Gap/2, raccoons at +Gap/2 along x; alone: at the centre
        sgn = _math(nt, "MULTIPLY", (-800, 0 - 400 * i), b=-1.0 if i == 0 else 1.0); nt.links.new(half.outputs[0], sgn.inputs[0])
        both = _node(nt, "FunctionNodeCompare", (-800, -150 - 400 * i)); both.data_type = "INT"; both.operation = "EQUAL"
        nt.links.new(gi.outputs["Show"], both.inputs["A"]); both.inputs["B"].default_value = 2
        xoff = _node(nt, "GeometryNodeSwitch", (-600, -50 - 400 * i)); xoff.input_type = "FLOAT"
        nt.links.new(both.outputs["Result"], xoff.inputs["Switch"]); nt.links.new(sgn.outputs[0], xoff.inputs["True"])
        tr = _node(nt, "ShaderNodeCombineXYZ", (-400, -50 - 400 * i)); nt.links.new(xoff.outputs[0], tr.inputs[0]); nt.links.new(gi.outputs["Lift"], tr.inputs[2])
        tg = _node(nt, "GeometryNodeTransform", (-200, 300 - 400 * i))
        nt.links.new(m2p.outputs["Points"], tg.inputs["Geometry"]); nt.links.new(tr.outputs[0], tg.inputs["Translation"])
        nt.links.new(rot.outputs[0], tg.inputs["Rotation"]); nt.links.new(sc3.outputs[0], tg.inputs["Scale"])
        # shown when Show == i or Show == 2
        me_ = _node(nt, "FunctionNodeCompare", (-200, 0 - 400 * i)); me_.data_type = "INT"; me_.operation = "EQUAL"
        nt.links.new(gi.outputs["Show"], me_.inputs["A"]); me_.inputs["B"].default_value = i
        on = _node(nt, "FunctionNodeBooleanMath", (0, 0 - 400 * i)); on.operation = "OR"
        nt.links.new(me_.outputs["Result"], on.inputs[0]); nt.links.new(both.outputs["Result"], on.inputs[1])
        sw = _node(nt, "GeometryNodeSwitch", (200, 300 - 400 * i)); sw.input_type = "GEOMETRY"
        nt.links.new(on.outputs[0], sw.inputs["Switch"]); nt.links.new(tg.outputs["Geometry"], sw.inputs["True"])
        nt.links.new(sw.outputs[0], joins.inputs[0])
    setm = _node(nt, "GeometryNodeSetMaterial", (1150, 0)); setm.inputs["Material"].default_value = _nebula_material()
    nt.links.new(joins.outputs[0], setm.inputs["Geometry"]); nt.links.new(setm.outputs["Geometry"], go.inputs["Geometry"])
    ob = _object("G5_Captures", ng)
    ob["captures"] = [{"name": n, "spz": f, "count": int(p["spz_count"]), "median": list(p["spz_median"]), "degree": int(p["spz_degree"]), "decoder": p["spz_decoder"]} for (n, f), p in zip(CAPTURES, proxies)]
    _show_in_viewport(ob, (0.0, 0.0, 0.4), 6.0)
    return ob


# ---------- G10: the Pantheon interior, a World Labs Marble capture (500k splats), stood inside ----------
PANTHEON = _os.environ.get("BLENDERIZER_PANTHEON", _os.path.expanduser("~/Downloads/ancient-roman-pantheon-interior.spz"))


def build_g10(obj="G10_Pantheon"):
    """G10 Pantheon: the interior of the Roman Pantheon as World Labs Marble exported it (SPZ, 500,000 splats; not
    committed). Marble writes its worlds Y-down, so Upright turns it 180 degrees about X; Spin turns it about the
    vertical, Scale and Lift size and raise it. Blender shows the 100k most opaque splats as points (it has no Gaussian
    renderer); x3dwrite writes <GaussianSplats url="pantheon.spz"> so every engine gets the whole file."""
    pr = _spz_proxy("Pantheon", "pantheon.spz", PANTHEON, None)
    ng = _group("GN_Pantheon", [("Upright", "NodeSocketInt", 1, 0, 1), ("Spin", "NodeSocketFloat", 0.0, -180.0, 180.0),
                                ("Scale", "NodeSocketFloat", 1.0, 0.25, 2.0), ("Lift", "NodeSocketFloat", 0.0, -3.0, 3.0)])
    nt = ng
    gi = _node(nt, "NodeGroupInput", (-1000, 0))
    go = _node(nt, "NodeGroupOutput", (800, 0))
    oi = _node(nt, "GeometryNodeObjectInfo", (-700, 250)); oi.inputs["Object"].default_value = pr; oi.transform_space = "ORIGINAL"
    rr = _node(nt, "GeometryNodeInputNamedAttribute", (-700, 50)); rr.data_type = "FLOAT"; rr.inputs["Name"].default_value = "splat_r"
    m2p = _node(nt, "GeometryNodeMeshToPoints", (-450, 250))
    nt.links.new(oi.outputs["Geometry"], m2p.inputs["Mesh"]); nt.links.new(rr.outputs["Attribute"], m2p.inputs["Radius"])
    flip = _math(nt, "MULTIPLY", (-700, -150), b=math.pi); nt.links.new(gi.outputs["Upright"], flip.inputs[0])
    spin = _math(nt, "RADIANS", (-700, -300)); nt.links.new(gi.outputs["Spin"], spin.inputs[0])
    rot = _node(nt, "ShaderNodeCombineXYZ", (-450, -200)); nt.links.new(flip.outputs[0], rot.inputs[0]); nt.links.new(spin.outputs[0], rot.inputs[2])
    tr = _node(nt, "ShaderNodeCombineXYZ", (-450, -400)); nt.links.new(gi.outputs["Lift"], tr.inputs[2])
    sc3 = _node(nt, "ShaderNodeCombineXYZ", (-450, -550))
    for k in range(3):
        nt.links.new(gi.outputs["Scale"], sc3.inputs[k])
    tg = _node(nt, "GeometryNodeTransform", (-150, 200))   # Euler XYZ: Upright about X first, then Spin about Z
    nt.links.new(m2p.outputs["Points"], tg.inputs["Geometry"]); nt.links.new(rot.outputs[0], tg.inputs["Rotation"])
    nt.links.new(tr.outputs[0], tg.inputs["Translation"]); nt.links.new(sc3.outputs[0], tg.inputs["Scale"])
    setm = _node(nt, "GeometryNodeSetMaterial", (300, 200)); setm.inputs["Material"].default_value = _nebula_material()
    nt.links.new(tg.outputs["Geometry"], setm.inputs["Geometry"]); nt.links.new(setm.outputs["Geometry"], go.inputs["Geometry"])
    ob = _object(obj, ng)
    ob["captures"] = [{"name": "Pantheon", "spz": "pantheon.spz", "count": int(pr["spz_count"]), "median": list(pr["spz_median"]), "degree": int(pr["spz_degree"]), "decoder": pr["spz_decoder"]}]
    _show_in_viewport(ob, (0.0, 0.0, 0.0), 4.0)
    return ob


# ---------- G6: rockfall, a Bullet rigid-body run in Blender ----------
G6_FRAMES = (1, 97)   # 4 s at 24 fps; the bake samples every 4th frame like G4 (25 keys, fraction 0.5 = frame 49)


def _rb_add(ob, kind):
    """Give `ob` a rigid body (the operator is the only way in), in a context override that works headless too."""
    with bpy.context.temp_override(object=ob, active_object=ob, selected_objects=[ob], selected_editable_objects=[ob]):
        bpy.ops.rigidbody.object_add(type=kind)
    return ob.rigid_body


def _g6_world():
    sc = bpy.context.scene
    if sc.rigidbody_world is None:
        bpy.ops.rigidbody.world_add()
    w = sc.rigidbody_world
    if w.collection is None:
        w.collection = bpy.data.collections.get("RigidBodyWorld") or bpy.data.collections.new("RigidBodyWorld")
    w.point_cache.frame_start, w.point_cache.frame_end = G6_FRAMES
    w.substeps_per_frame, w.solver_iterations = 10, 20
    sc.frame_start, sc.frame_end, sc.render.fps = G6_FRAMES[0], G6_FRAMES[1], 24
    return w


def g6_inputs():
    ob = bpy.data.objects.get("G6_Ramp")
    mod = next((m for m in ob.modifiers if m.type == "NODES"), None) if ob else None
    if not mod:
        return None
    return {it.name: getattr(mod.properties.inputs, it.identifier).value for it in mod.node_group.interface.items_tree
            if getattr(it, "in_out", None) == "INPUT" and it.socket_type != "NodeSocketGeometry"}


def g6_rocks():
    """(Re)make the rocks from the ramp's inputs: Count irregular stones (icosphere, squashed, random size and turn)
    dropped Drop above the ramp's high end. Same Seed, same rocks."""
    import random
    v = g6_inputs()
    for o in [o for o in bpy.data.objects if o.name.startswith("G6_Rock_")]:
        me = o.data
        bpy.data.objects.remove(o, do_unlink=True)
        if me and me.users == 0:
            bpy.data.meshes.remove(me)
    rng = random.Random(int(v["Seed"]))
    stone = _material("Stone", (0.42, 0.36, 0.30))
    slope = math.radians(v["Slope"])
    top_z = 1.0 + 2.0 * math.sin(slope)        # the ramp's high end (x = -2 cos) sits this high
    placed = []
    for i in range(int(v["Count"])):
        r = rng.uniform(0.11, 0.2)
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=r)
        ob = bpy.context.active_object
        ob.name = ob.data.name = "G6_Rock_%02d" % i
        ob.scale = (1.0, rng.uniform(0.75, 1.15), rng.uniform(0.6, 0.95))
        # no stone may be born inside another: witness 21b (2026-12-06) found six of twelve spawned interpenetrating, and
        # Bullet's penetration recovery kicked them apart at the first step (about 248 J from nowhere; one stone left
        # upward at 1.4 m/s). Bounding spheres (r x 1.15, the largest stretch) must clear each other by 2 cm; a stone
        # that does not fit in the patch after 200 tries goes one layer up. Same Seed, same stones.
        R = r * 1.15
        for tries in range(400):
            layer = tries // 200
            p = (rng.uniform(-1.9, -1.0) * math.cos(slope), rng.uniform(-0.8, 0.8), top_z + v["Drop"] + rng.uniform(0.0, 0.45) + layer * 0.45)
            if all(math.dist(p, q) >= R + qr + 0.02 for q, qr in placed):
                break
        placed.append((p, R))
        ob.location = p
        ob.rotation_euler = (rng.uniform(0, math.tau), rng.uniform(0, math.tau), rng.uniform(0, math.tau))
        ob.data.materials.append(stone)
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)   # the hull and the export see the stone as it is
        rb = _rb_add(ob, "ACTIVE")
        rb.collision_shape = "CONVEX_HULL"
        rb.mass = 2500.0 * 4.18879 * r ** 3 * ob.dimensions.y / (2 * r) * ob.dimensions.z / (2 * r)   # granite, ~kg
        rb.friction, rb.restitution = v["Friction"], v["Bounce"]
        rb.linear_damping, rb.angular_damping = 0.12, 0.6   # Bullet has no rolling resistance: without this they roll away
    for name in ("G6_Ramp", "G6_Floor"):
        o = bpy.data.objects.get(name)
        if o and o.rigid_body:
            o.rigid_body.friction, o.rigid_body.restitution = v["Friction"], v["Bounce"]
            o.rigid_body.collision_shape = "MESH"   # re-set: the ramp's shape follows Slope
    w = bpy.context.scene.rigidbody_world
    w.point_cache.frame_start = G6_FRAMES[0]   # touching the cache frees it: the next playback re-simulates
    bpy.context.scene.frame_set(G6_FRAMES[0])


def build_g6():
    """G6 rockfall: a Bullet rigid-body run. GN_Ramp makes the ramp (a slab tilted Slope degrees, high end at -x);
    the ramp and the ground disc are passive mesh colliders (the ramp's evaluated shape, so Slope moves it); Count
    stones fall from Drop above the high end, tumble down and come to rest. Bounce and Friction go to every body.
    Changing an input re-makes the stones (AFTER_SET) and frees the cache, so the next run is the new one."""
    _g6_world()
    ng = _group("GN_Ramp", [("Count", "NodeSocketInt", 12, 1, 30), ("Slope", "NodeSocketFloat", 24.0, 5.0, 45.0),
                            ("Drop", "NodeSocketFloat", 1.2, 0.2, 3.0), ("Bounce", "NodeSocketFloat", 0.3, 0.0, 0.9),
                            ("Friction", "NodeSocketFloat", 0.55, 0.0, 1.0), ("Seed", "NodeSocketInt", 7, 0, 999)])
    nt = ng
    gi = _node(nt, "NodeGroupInput", (-800, 0))
    go = _node(nt, "NodeGroupOutput", (600, 0))
    cube = _node(nt, "GeometryNodeMeshCube", (-500, 200)); cube.inputs["Size"].default_value = (4.0, 2.2, 0.14)
    rad = _math(nt, "RADIANS", (-500, -100)); nt.links.new(gi.outputs["Slope"], rad.inputs[0])
    rot = _node(nt, "ShaderNodeCombineXYZ", (-300, -100)); nt.links.new(rad.outputs[0], rot.inputs[1])
    tg = _node(nt, "GeometryNodeTransform", (-100, 200)); tg.inputs["Translation"].default_value = (0.0, 0.0, 1.0)
    nt.links.new(cube.outputs["Mesh"], tg.inputs["Geometry"]); nt.links.new(rot.outputs[0], tg.inputs["Rotation"])
    setm = _node(nt, "GeometryNodeSetMaterial", (300, 200)); setm.inputs["Material"].default_value = _material("Slate", (0.25, 0.3, 0.38))
    nt.links.new(tg.outputs["Geometry"], setm.inputs["Geometry"]); nt.links.new(setm.outputs["Geometry"], go.inputs["Geometry"])
    ob = _object("G6_Ramp", ng)
    rb = _rb_add(ob, "PASSIVE"); rb.collision_shape = "MESH"; rb.mesh_source = "FINAL"
    if "G6_Floor" in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects["G6_Floor"], do_unlink=True)
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.0, -0.1))
    fl = bpy.context.active_object
    fl.name = fl.data.name = "G6_Floor"
    fl.scale = (10.0, 10.0, 0.2)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    fl.data.materials.append(_material("Soil", (0.16, 0.13, 0.10)))
    rb = _rb_add(fl, "PASSIVE"); rb.collision_shape = "BOX"
    g6_rocks()
    _show_in_viewport(ob, (0.0, 0.0, 0.8), 8.0)
    return ob


AFTER_SET = {"G6": g6_rocks}   # inputs that the node tree alone cannot carry into the simulation


def _show_in_viewport(ob, at=(0.0, 0.0, 1.3), dist=7.5):
    """In a windowed Blender: Material Preview on a dark world, framed on the nebula, so the user watches it form."""
    if bpy.app.background:
        return
    for win in bpy.context.window_manager.windows:
        for area in win.screen.areas:
            if area.type != "VIEW_3D":
                continue
            sp = area.spaces.active
            sc = bpy.context.scene
            for eng in ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"):   # read, never assume: the enum differs by version
                try:
                    sc.render.engine = eng
                    break
                except TypeError:
                    continue
            shading = [i.identifier for i in sp.shading.bl_rna.properties["type"].enum_items]
            sp.shading.type = "MATERIAL" if "MATERIAL" in shading else "RENDERED"
            world = bpy.data.worlds.get("BZ_Night") or bpy.data.worlds.new("BZ_Night")
            world.color = (0.005, 0.005, 0.012)
            sc.world = world
            r3 = sp.region_3d
            r3.view_location = at
            r3.view_distance = dist
            from mathutils import Euler
            r3.view_rotation = Euler((math.radians(58), 0.0, math.radians(25))).to_quaternion()


def ensure_stage(ground=True):
    """A ground disc and the sun, shared by the showcases (G3 brings its own terrain, so no disc)."""
    sc = bpy.context.scene
    if not ground and "Ground" in bpy.data.objects:
        bpy.data.objects.remove(bpy.data.objects["Ground"], do_unlink=True)
    if ground and "Ground" not in bpy.data.objects:
        bpy.ops.mesh.primitive_circle_add(vertices=64, radius=3.2, fill_type="NGON", location=(0, 0, -0.02))
        g = bpy.context.active_object
        g.name = "Ground"
        g.data.materials.append(_material("Soil", (0.16, 0.13, 0.10)))
    if "Sun" not in bpy.data.objects:
        ld = bpy.data.lights.new("Sun", "SUN")
        ld.energy = 3.0
        lo = bpy.data.objects.new("Sun", ld)
        sc.collection.objects.link(lo)
    # every build starts from the same sun; a scene may turn it after (G11 shines it down through the oculus)
    bpy.data.objects["Sun"].rotation_euler = (math.radians(50), 0, math.radians(30))


# ---------- G7–G9: the wild graphs from the Blender tour (work/blender-tour/wild.py), ported as live showcases ----------
# Their animations ran on Scene Time; here each time input is a slider (an agent input), because the X3D is a still of
# frame 1 (G4 is the only scene whose simulation is baked into the document). Shader tricks that X3D can't carry (emission
# from brick textures, glare) are dropped: colours are flat or stored per vertex, so witness 1 can grade them.

class _W:
    """Terse node helpers over a group made by _group(): w.n(type, **inputs), w.l(a, b), w.math(op, a, b)."""

    def __init__(self, ng):
        self.t = ng
        self.gin = ng.nodes.new("NodeGroupInput")
        self.gout = ng.nodes.new("NodeGroupOutput")

    def i(self, name):
        return self.gin.outputs[name]

    def n(self, kind, props=None, **inputs):
        node = self.t.nodes.new(kind)
        for k, v in (props or {}).items():
            setattr(node, k, v)
        for k, v in inputs.items():
            sock = node.inputs[k.replace("_", " ")]
            if hasattr(v, "is_output"):
                self.t.links.new(v, sock)
            else:
                sock.default_value = v
        return node

    def l(self, a, b):
        return self.t.links.new(a, b)

    def math(self, op, a, b=None, c=None):
        node = self.n("ShaderNodeMath", {"operation": op})
        for sock, v in zip(node.inputs, (a, b, c)):
            if v is None:
                continue
            if hasattr(v, "is_output"):
                self.l(v, sock)
            else:
                sock.default_value = v
        return node.outputs[0]

    def vlen(self, v):
        node = self.n("ShaderNodeVectorMath", {"operation": "LENGTH"})
        self.l(v, node.inputs[0])
        return node.outputs["Value"]

    def xyz(self, v):
        s = self.n("ShaderNodeSeparateXYZ")
        self.l(v, s.inputs[0])
        return s.outputs[0], s.outputs[1], s.outputs[2]

    def comb(self, x, y, z):
        c = self.n("ShaderNodeCombineXYZ")
        for sock, v in zip(c.inputs, (x, y, z)):
            if hasattr(v, "is_output"):
                self.l(v, sock)
            else:
                sock.default_value = v
        return c.outputs[0]

    def attr(self, name):
        return self.n("GeometryNodeInputNamedAttribute", {"data_type": "FLOAT"}, Name=name).outputs["Attribute"]

    def store(self, geo, name, value, kind="FLOAT", domain="POINT"):
        st = self.n("GeometryNodeStoreNamedAttribute", {"data_type": kind, "domain": domain}, Name=name)
        self.l(geo, st.inputs["Geometry"])
        self.l(value, st.inputs["Value"])
        return st.outputs["Geometry"]

    def tidy(self):
        depth = {}

        def walk(node, d, seen=()):
            if node in seen or depth.get(node, -1) >= d or d > 80:
                return
            depth[node] = d
            for out in node.outputs:
                for link in out.links:
                    walk(link.to_node, d + 1, seen + (node,))
        for nd in self.t.nodes:
            if not any(sk.is_linked for sk in nd.inputs):
                walk(nd, 0)
        cols = {}
        for nd, d in depth.items():
            cols.setdefault(d, []).append(nd)
        for d, nds in cols.items():
            for k, nd in enumerate(nds):
                nd.location = (d * 220, -k * 170)


def build_g7():
    """G7 Game of Life on a 64 x 64 torus (wild.py "life", 112 nodes): a Simulation Zone keeps every cell; Sample Index
    reads the 8 neighbours with wrapped indices; B3/S23. The X3D is the seeded starting board (frame 1)."""
    N = 64
    ng = _group("GN_Life", [("Seed", "NodeSocketInt", 7, 0, 99), ("Density", "NodeSocketFloat", 0.33, 0.1, 0.6),
                            ("Cell", "NodeSocketFloat", 0.085, 0.04, 0.1)])
    w = _W(ng)
    grid = w.n("GeometryNodeMeshGrid", Size_X=N * 0.1, Size_Y=N * 0.1, Vertices_X=N, Vertices_Y=N)
    pts = w.n("GeometryNodeMeshToPoints")
    w.l(grid.outputs["Mesh"], pts.inputs["Mesh"])
    rnd = w.n("FunctionNodeRandomValue", {"data_type": "BOOLEAN"})
    w.l(w.i("Density"), rnd.inputs["Probability"])
    w.l(w.i("Seed"), rnd.inputs["Seed"])
    geo = w.store(pts.outputs["Points"], "alive", next(o for o in rnd.outputs if o.enabled))   # one output per data type: the live one
    sim_in, sim_out = w.n("GeometryNodeSimulationInput"), w.n("GeometryNodeSimulationOutput")
    sim_in.pair_with_output(sim_out)
    w.l(geo, sim_in.inputs["Geometry"])
    idx = w.n("GeometryNodeInputIndex").outputs[0]
    row = w.math("FLOOR", w.math("DIVIDE", idx, N))
    col = w.math("SUBTRACT", idx, w.math("MULTIPLY", row, N))
    total = None
    for dr in (-1, 0, 1):
        for dc in (-1, 0, 1):
            if dr == dc == 0:
                continue
            r2 = w.math("FLOORED_MODULO", w.math("ADD", row, dr), N)
            c2 = w.math("FLOORED_MODULO", w.math("ADD", col, dc), N)
            sm = w.n("GeometryNodeSampleIndex", {"data_type": "FLOAT", "domain": "POINT"})
            w.l(sim_in.outputs["Geometry"], sm.inputs["Geometry"])
            w.l(w.attr("alive"), sm.inputs["Value"])
            w.l(w.math("ADD", w.math("MULTIPLY", r2, N), c2), sm.inputs["Index"])
            total = sm.outputs["Value"] if total is None else w.math("ADD", total, sm.outputs["Value"])
    alive = w.attr("alive")
    nxt = w.math("MAXIMUM", w.math("COMPARE", total, 3.0, 0.1), w.math("MULTIPLY", alive, w.math("COMPARE", total, 2.0, 0.1)))
    w.l(w.store(sim_in.outputs["Geometry"], "alive", nxt), sim_out.inputs["Geometry"])
    cube = w.n("GeometryNodeMeshCube")
    w.l(w.comb(w.i("Cell"), w.i("Cell"), w.i("Cell")), cube.inputs["Size"])
    inst = w.n("GeometryNodeInstanceOnPoints")
    w.l(sim_out.outputs["Geometry"], inst.inputs["Points"])
    w.l(cube.outputs["Mesh"], inst.inputs["Instance"])
    w.l(w.math("GREATER_THAN", w.attr("alive"), 0.5), inst.inputs["Selection"])
    mat = w.n("GeometryNodeSetMaterial")
    mat.inputs["Material"].default_value = _material("LifeCell", (0.2, 0.85, 0.45))
    w.l(inst.outputs["Instances"], mat.inputs["Geometry"])
    w.l(mat.outputs["Geometry"], w.gout.inputs[0])
    w.tidy()
    return _object("G7_Life", ng)


def build_g8():
    """G8 Julia-set landscape (wild.py "julia"): a Repeat Zone iterates z <- z^2 + c on every vertex of a grid; the
    escape count lifts the terrain and colours it (stored as the "Color" attribute, so the X3D carries it)."""
    ng = _group("GN_Julia", [("Iterations", "NodeSocketInt", 24, 6, 40), ("Angle", "NodeSocketFloat", 2.2, 0.0, 6.28),
                             ("Resolution", "NodeSocketInt", 200, 60, 300), ("Height", "NodeSocketFloat", 1.1, 0.2, 2.5)])
    w = _W(ng)
    grid = w.n("GeometryNodeMeshGrid", Size_X=8.0, Size_Y=8.0)
    w.l(w.i("Resolution"), grid.inputs["Vertices X"])
    w.l(w.i("Resolution"), grid.inputs["Vertices Y"])
    cx = w.math("MULTIPLY", w.math("COSINE", w.i("Angle")), 0.7885)
    cy = w.math("MULTIPLY", w.math("SINE", w.i("Angle")), 0.7885)
    px, py, _ = w.xyz(w.n("GeometryNodeInputPosition").outputs[0])
    geo = w.store(grid.outputs["Mesh"], "zx", w.math("MULTIPLY", px, 0.42))
    geo = w.store(geo, "zy", w.math("MULTIPLY", py, 0.42))
    geo = w.store(geo, "n", w.math("MULTIPLY", px, 0.0))
    rep_in, rep_out = w.n("GeometryNodeRepeatInput"), w.n("GeometryNodeRepeatOutput")
    rep_in.pair_with_output(rep_out)
    w.l(w.i("Iterations"), rep_in.inputs["Iterations"])
    w.l(geo, rep_in.inputs["Geometry"])
    zx, zy, n = w.attr("zx"), w.attr("zy"), w.attr("n")
    inside = w.math("LESS_THAN", w.math("ADD", w.math("MULTIPLY", zx, zx), w.math("MULTIPLY", zy, zy)), 4.0)
    nzx = w.math("ADD", w.math("SUBTRACT", w.math("MULTIPLY", zx, zx), w.math("MULTIPLY", zy, zy)), cx)
    nzy = w.math("ADD", w.math("MULTIPLY", w.math("MULTIPLY", zx, zy), 2.0), cy)
    keep = []
    for old, new in ((zx, nzx), (zy, nzy)):
        sw = w.n("GeometryNodeSwitch", {"input_type": "FLOAT"})
        w.l(inside, sw.inputs["Switch"]); w.l(old, sw.inputs["False"]); w.l(new, sw.inputs["True"])
        keep.append(sw.outputs["Output"])
    geo = w.store(rep_in.outputs["Geometry"], "zx", keep[0])
    geo = w.store(geo, "zy", keep[1])
    geo = w.store(geo, "n", w.math("ADD", n, inside))
    w.l(geo, rep_out.inputs["Geometry"])
    frac = w.math("DIVIDE", w.attr("n"), w.i("Iterations"))
    escaped = w.math("LESS_THAN", frac, 0.98)
    height = w.math("MULTIPLY", w.math("MULTIPLY", w.math("POWER", frac, 1.4), w.i("Height")), escaped)
    setp = w.n("GeometryNodeSetPosition")
    w.l(rep_out.outputs["Geometry"], setp.inputs["Geometry"])
    w.l(w.comb(0.0, 0.0, height), setp.inputs["Offset"])
    col = w.n("FunctionNodeCombineColor", {"mode": "HSV"})
    w.l(w.math("SUBTRACT", 0.72, w.math("MULTIPLY", frac, 0.62)), col.inputs[0])
    col.inputs[1].default_value = 0.85
    w.l(w.math("ADD", 0.18, w.math("MULTIPLY", w.math("MULTIPLY", frac, escaped), 0.8)), col.inputs[2])
    geo = w.store(setp.outputs["Geometry"], "Color", col.outputs["Color"], kind="FLOAT_COLOR")
    mat = w.n("GeometryNodeSetMaterial")
    mat.inputs["Material"].default_value = _material("JuliaGround", (1.0, 1.0, 1.0))
    w.l(geo, mat.inputs["Geometry"])
    w.l(mat.outputs["Geometry"], w.gout.inputs[0])
    w.tidy()
    return _object("G8_Julia", ng, color_attr=True)


def build_g9():
    """G9 procedural city (wild.py "city"): a grid's faces scaled into lots, extruded into towers along a noise skyline,
    taller downtown. Rise was the clip's time; here it is an input."""
    ng = _group("GN_City", [("Blocks", "NodeSocketInt", 34, 10, 48), ("Height", "NodeSocketFloat", 5.5, 1.0, 10.0),
                            ("Lot", "NodeSocketFloat", 0.72, 0.4, 0.9), ("Seed", "NodeSocketInt", 3, 0, 99),
                            ("Rise", "NodeSocketFloat", 1.0, 0.0, 1.0)])
    w = _W(ng)
    grid = w.n("GeometryNodeMeshGrid", Size_X=17.0, Size_Y=17.0)
    verts = w.math("ADD", w.i("Blocks"), 1.0)
    w.l(verts, grid.inputs["Vertices X"]); w.l(verts, grid.inputs["Vertices Y"])
    lots = w.n("GeometryNodeScaleElements")
    w.l(grid.outputs["Mesh"], lots.inputs["Geometry"]); w.l(w.i("Lot"), lots.inputs["Scale"])
    pos = w.n("GeometryNodeInputPosition").outputs[0]
    noise = w.n("ShaderNodeTexNoise", Scale=0.22, Detail=3.0)
    w.l(pos, noise.inputs["Vector"])
    centre = w.math("MAXIMUM", w.math("SUBTRACT", 1.0, w.math("DIVIDE", w.vlen(pos), 8.5)), 0.0)
    rnd = w.n("FunctionNodeRandomValue", {"data_type": "FLOAT"}, Min=0.2, Max=1.0)
    w.l(w.i("Seed"), rnd.inputs["Seed"])
    tall = w.math("MULTIPLY", w.math("ADD", w.math("MULTIPLY", w.math("POWER", centre, 2.0), w.i("Height")), 0.3),
                  w.math("MULTIPLY", next(o for o in rnd.outputs if o.enabled), w.math("ADD", noise.outputs["Fac"], 0.3)))
    rise = w.math("MINIMUM", w.math("MAXIMUM", w.math("SUBTRACT", w.math("MULTIPLY", w.i("Rise"), 2.25),
                                                       w.math("MULTIPLY", w.vlen(pos), 0.06)), 0.0), 1.0)
    ext = w.n("GeometryNodeExtrudeMesh", {"mode": "FACES"}, Individual=True)
    w.l(lots.outputs["Geometry"], ext.inputs["Mesh"])
    w.l(w.math("ADD", w.math("MULTIPLY", tall, rise), 0.02), ext.inputs["Offset Scale"])
    mat = w.n("GeometryNodeSetMaterial")
    mat.inputs["Material"].default_value = _material("Towers", (0.36, 0.44, 0.58))
    w.l(ext.outputs["Mesh"], mat.inputs["Geometry"])
    w.l(mat.outputs["Geometry"], w.gout.inputs[0])
    w.tidy()
    return _object("G9_City", ng)


VERTEX_COLOUR = ("G2", "G8")   # Blender's shot draws these by their "Color" attribute, not their material

def build_g11():
    """G11 captured + procedural: G10's Pantheon capture (World Labs splats) with G1's phyllotaxis bloom (geometry-node
    instancing) standing on the rotunda floor under the oculus. One X3D carries both: GaussianSplats for the capture,
    Transforms + USE for the florets. The referee grades both halves: splat witnesses (15a/b/g) and the instance count (2).
    Floor centre in X3D (-2.1, -1, -2.8), fitted to the splats; Blender is Z-up, so (-2.1, 2.8, -1) here."""
    pan = build_g10("G11_Pantheon")
    # glowing gold florets: inside the dim rotunda a lit-only material reads near black in a physically lit engine
    bloom = build_g1("G11_Bloom", "GN_Bloom11", ("Floret_Glow", (0.95, 0.62, 0.16), ((1.0, 0.62, 0.18), 0.85)))
    bloom.location = (-2.1, 2.8, -0.98)
    # the sun straight down: the captured dome casts shadows in X_ITE (GaussianSplats castShadow defaults to TRUE), so
    # its light reaches the bloom only through the oculus, as daylight does in the building
    bpy.data.objects["Sun"].rotation_euler = (0.0, 0.0, 0.0)
    bloom.scale = (1.5, 1.5, 1.5)
    _show_in_viewport(pan, (-2.1, 2.8, 2.0), 9.0)
    return pan


BUILDERS = {"G11": build_g11, "G10": build_g10, "G1": build_g1, "G2": build_g2, "G3": build_g3, "G4": build_g4, "G5": build_g5, "G6": build_g6,
            "G7": build_g7, "G8": build_g8, "G9": build_g9}


LIBRARY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "library")


def build_library(scene_id):
    """An authored X3D scene from library/ (ids "L:<set>/<name>"), imported by x3d-blender-io's own importer: Blender is
    the router for these too. Everything the import makes is tagged bz_lib, so the next build removes exactly that."""
    import re
    m = re.fullmatch(r"L:(suite|large)/([a-z0-9-]+)", scene_id)
    if not m:
        raise ValueError("bad library id %r" % scene_id)
    path = os.path.normpath(os.path.join(LIBRARY, m.group(1), m.group(2) + ".x3d"))
    # the hub writes the Director-expanded copy (plain X3D: <Repeat>/<Bake>/<InstancedShapes> unrolled) before it asks for
    # a build; the importer reads that, else it would skip every piece inside the shorthand
    exp = os.path.normpath(os.path.join(LIBRARY, "..", "cache", "lib-expanded", m.group(1), m.group(2) + ".x3d"))
    if os.path.isfile(exp):
        path = exp
    if not os.path.isfile(path):
        raise FileNotFoundError("library has no %s" % scene_id)
    for name in ("Ground", "Sun"):   # the showcases' stage would be exported with the scene: the file brings its own lights
        if name in bpy.data.objects:
            bpy.data.objects.remove(bpy.data.objects[name], do_unlink=True)
    before = set(bpy.data.objects)
    res = bpy.ops.import_scene.x3d(filepath=path)
    if "FINISHED" not in res:
        raise RuntimeError("x3d-blender-io import returned %s" % res)
    made = [o for o in bpy.data.objects if o not in before]
    for o in made:
        o["bz_lib"] = scene_id
    # Blender's shot is Workbench in MATERIAL colour, which draws a material's viewport colour (diffuse_color), not its
    # shader. The importer sets the Principled BSDF's Base Color; copy that across so the shot shows what Blender holds.
    for mat in {sl.material for o in made for sl in getattr(o, "material_slots", []) if sl.material}:
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None) if mat.use_nodes and mat.node_tree else None
        if bsdf:
            c = bsdf.inputs["Base Color"].default_value
            mat.diffuse_color = (c[0], c[1], c[2], mat.diffuse_color[3])
    return {"imported": len(made), "path": os.path.basename(path)}


def build(scene_id):
    for o in list(bpy.data.objects):  # one showcase at a time: drop every other scene's objects (and the last library import)
        if (o.name.split("_")[0] in BUILDERS and o.name.split("_")[0] != scene_id) or o.get("bz_lib"):
            bpy.data.objects.remove(o, do_unlink=True)
    # the X3D importer keeps what Blender cannot build (ParticleSystem, Sound, ...) as x3d_* properties on the SCENE, and
    # the exporter writes them back: without this a library scene's leftovers ride along in every later export
    sc = bpy.context.scene
    for k in [k for k in sc.keys() if k.startswith("x3d_")]:
        del sc[k]
    if scene_id.startswith("L:"):
        return build_library(scene_id)
    ensure_stage(ground=scene_id not in ("G3", "G5", "G6", "G7", "G8", "G9", "G10", "G11"))   # these bring their own ground, or none   # G3 has its terrain, G5 its captures' ground, G6 a floor
    return BUILDERS[scene_id]()


# G12-G23 live in gn_more.py (formulas compiled into node trees by its Expr); reloaded with this module
import importlib as _il  # noqa: E402
from . import gn_more as _gm  # noqa: E402
_gm = _il.reload(_gm)
BUILDERS.update(_gm.BUILDERS)
from . import gn_fuller as _gf  # noqa: E402   G20: Fuller's dome as a truss + the six-strut tensegrity (UsdPhysics twin)
_gf = _il.reload(_gf)
BUILDERS["G20"] = _gf.build_g20


class _VertexColour(tuple):
    """`scene in VERTEX_COLOUR` decides the Blender shot's colour source. Library scenes are decided by what the import
    made: if any imported mesh carries a colour attribute (a <Bake> writes per-face Color), the shot draws it; else the
    material. Without this the shot drew megacity's towers white and witness 1 compared that with X_ITE's colours."""
    def __contains__(self, sid):
        if isinstance(sid, str) and sid.startswith("L:"):
            return any(o.type == "MESH" and o.get("bz_lib") and len(o.data.color_attributes) for o in bpy.data.objects)
        return tuple.__contains__(self, sid)


VERTEX_COLOUR = _VertexColour(VERTEX_COLOUR + tuple(_gm.BUILDERS))
