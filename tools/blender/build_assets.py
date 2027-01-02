# SPDX-License-Identifier: MIT
"""
Procedural asset factory for Thornwick, run in headless Blender (DESIGN.md §13):

  docker compose --profile tools run --rm blender          # → assets/models/*.glb
  blender -b --factory-startup --python-exit-code 1 -P tools/blender/build_assets.py -- --out assets/models [--only oak,rock]

Every asset is modelled with modifiers (Skin, Subdivision, Displace, Decimate),
textured by baking procedural Cycles materials to images (albedo, normal maps) or
to vertex colours (ambient occlusion), and exported as glTF binary. The Node
pipeline (`npm run pipeline`) then optimizes them (meshopt, KTX2, LODs) into
apps/client/public/assets/.

Characters follow the engine's rig contract (apps/client/src/render/characters.ts):
bone names hips, spine, head, arm/elbow/hand/leg/knee/foot + L/R; every bone
points straight up with roll 0, so exported joints have identity rest rotations
and the engine's animation clips drive them directly. COLOR_0 carries baked AO
in RGB; the custom attribute _TINT is the tint mask: 1 = torso (armour or character
colour), 0.5 = legs (character colour), 0 = fixed.
"""

import argparse
import json
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Euler, Vector, noise

# --------------------------------------------------------------------------- scene helpers


def lin(c):
    """sRGB colour (as picked by eye) → linear, which is what Blender stores."""
    return tuple(((x + 0.055) / 1.055) ** 2.4 if x > 0.04045 else x / 12.92 for x in c)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = 16
    sc.cycles.use_denoising = False
    sc.render.bake.margin = 6


def activate(*objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[-1]


def apply_modifiers(obj):
    activate(obj)
    for m in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)


def link(obj):
    bpy.context.scene.collection.objects.link(obj)
    return obj


def mesh_object(name, verts, edges=(), faces=()):
    me = bpy.data.meshes.new(name)
    me.from_pydata(list(verts), list(edges), list(faces))
    me.update()
    return link(bpy.data.objects.new(name, me))


def skin_object(name, verts, edges, radii, subdiv=2):
    """Smooth tubular body from a vertex graph with per-vertex (rx, ry) radii."""
    obj = mesh_object(name, verts, edges)
    obj.modifiers.new("skin", "SKIN")
    data = obj.data.skin_vertices[0].data
    for i, r in enumerate(radii):
        data[i].radius = r if isinstance(r, tuple) else (r, r)
    data[0].use_root = True
    sub = obj.modifiers.new("sub", "SUBSURF")
    sub.levels = subdiv
    sub.render_levels = subdiv
    apply_modifiers(obj)
    return obj


def smart_uv(obj, margin=0.02):
    activate(obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=margin)
    bpy.ops.object.mode_set(mode="OBJECT")


def shade_smooth(obj):
    for p in obj.data.polygons:
        p.use_smooth = True


def join(objs, name):
    activate(*objs)
    bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name
    return o


def new_image(name, size, non_color=False):
    img = bpy.data.images.new(name, size, size, alpha=False, float_buffer=False)
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    return img


def principled(name):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    return mat, nt, bsdf


def bake_to_image(obj, mat, img, bake_type, **kw):
    """Bake into `img` through an image node that is active in `mat`."""
    nt = mat.node_tree
    node = nt.nodes.new("ShaderNodeTexImage")
    node.image = img
    for n in nt.nodes:
        n.select = False
    node.select = True
    nt.nodes.active = node
    bpy.ops.object.bake(type=bake_type, **kw)
    nt.nodes.remove(node)


def textured_material(name, albedo, normal=None, roughness=0.9):
    """The exported material: baked images on a plain Principled BSDF."""
    mat, nt, bsdf = principled(name)
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = albedo
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = roughness
    if normal is not None:
        nt_ = nt.nodes.new("ShaderNodeTexImage")
        nt_.image = normal
        nm = nt.nodes.new("ShaderNodeNormalMap")
        nt.links.new(nt_.outputs["Color"], nm.inputs["Color"])
        nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def vertex_color_material(name, roughness=0.85):
    mat, nt, bsdf = principled(name)
    attr = nt.nodes.new("ShaderNodeVertexColor")
    attr.layer_name = "Col"
    nt.links.new(attr.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = roughness
    return mat


def set_material(obj, mat):
    obj.data.materials.clear()
    obj.data.materials.append(mat)


def save_png(img, path):
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()


LAST_EXPORT = []


def export_glb(path, objs, skins=False, animations=False):
    LAST_EXPORT[:] = list(objs)
    activate(*objs)
    anim = {}
    if animations:
        # Every baked action becomes one named glTF animation (ROADMAP 8).
        anim = dict(export_animation_mode="ACTIONS", export_force_sampling=False, export_optimize_animation_size=False, export_reset_pose_bones=True, export_anim_single_armature=True, export_def_bones=False)
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        use_selection=True,
        export_apply=not skins,
        export_yup=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_vertex_color="ACTIVE",
        export_skins=skins,
        export_animations=animations,
        export_attributes=True,
        export_image_format="AUTO",
        **anim,
    )
    print("[assets] wrote", path)


def color_attr(obj, name="Col"):
    me = obj.data
    if name in me.color_attributes:
        me.color_attributes.remove(me.color_attributes[name])
    a = me.color_attributes.new(name, "FLOAT_COLOR", "POINT")
    me.color_attributes.active_color = a
    me.attributes.active_color = a
    return a


def use_color(obj, name):
    """Make `name` the active and render colour attribute (exported as COLOR_0)."""
    ca = obj.data.color_attributes
    ca.active_color = ca[name]
    ca.render_color_index = ca.find(name)
    obj.data.attributes.active_color = ca[name]


def bake_ao_vertex(obj, samples=24):
    """Ambient occlusion into a temporary colour attribute; returns per-vertex AO."""
    a = color_attr(obj, "AO")
    bpy.context.scene.cycles.samples = samples
    mat, _nt, _b = principled("ao_tmp")
    set_material(obj, mat)
    activate(obj)
    bpy.ops.object.bake(type="AO", target="VERTEX_COLORS")
    ao = [d.color[0] for d in a.data]
    obj.data.color_attributes.remove(a)
    return ao


# --------------------------------------------------------------------------- trees


def bark_material_procedural(dark, light):
    mat, nt, bsdf = principled("bark_src")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (6.0, 6.0, 1.2)
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 9.0
    nz.inputs["Detail"].default_value = 8.0
    vo = nt.nodes.new("ShaderNodeTexVoronoi")
    vo.feature = "DISTANCE_TO_EDGE"
    vo.inputs["Scale"].default_value = 7.0
    # Sharpen the voronoi cell edges into dark bark furrows.
    vramp = nt.nodes.new("ShaderNodeMapRange")
    vramp.inputs["From Min"].default_value = 0.0
    vramp.inputs["From Max"].default_value = 0.12
    vramp.inputs["To Min"].default_value = 0.15
    vramp.inputs["To Max"].default_value = 1.0
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (*dark, 1)
    ramp.color_ramp.elements[1].color = (*light, 1)
    mixn = nt.nodes.new("ShaderNodeMath")
    mixn.operation = "MULTIPLY"
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    nt.links.new(mp.outputs["Vector"], nz.inputs["Vector"])
    nt.links.new(mp.outputs["Vector"], vo.inputs["Vector"])
    nt.links.new(nz.outputs["Fac"], mixn.inputs[0])
    nt.links.new(vo.outputs["Distance"], vramp.inputs["Value"])
    nt.links.new(vramp.outputs["Result"], mixn.inputs[1])
    nt.links.new(mixn.outputs["Value"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    return mat


def branch_graph(rng, trunk_h, spread, levels, pine):
    """Vertices/edges/radii for a trunk with recursive branches."""
    verts, edges, radii = [], [], []

    def add(p, r, parent):
        verts.append(p)
        radii.append(r)
        i = len(verts) - 1
        if parent is not None:
            edges.append((parent, i))
        return i

    base_r = 0.32 if not pine else 0.26
    root = add(Vector((0, 0, -0.3)), base_r * 1.25, None)
    prev = root
    segs = 6
    tips = []
    for s in range(1, segs + 1):
        t = s / segs
        p = Vector((noise.noise(Vector((t * 2, 0, rng.random()))) * 0.15, noise.noise(Vector((0, t * 2, rng.random()))) * 0.15, -0.3 + trunk_h * t))
        prev = add(p, base_r * (1 - 0.75 * t) + 0.03, prev)
        if not pine and t > 0.45:
            # Oak: a few strong limbs off the upper trunk.
            for _ in range(2 if t < 0.9 else 3):
                ang = rng.random() * math.tau
                d = Vector((math.cos(ang), math.sin(ang), 0.7 + rng.random() * 0.6)).normalized()
                q = prev
                pp = verts[prev].copy()
                rr = base_r * (1 - 0.75 * t) * 0.6
                for k in range(levels):
                    pp = pp + d * (spread * (0.55 - 0.12 * k))
                    d = (d + Vector((rng.uniform(-0.4, 0.4), rng.uniform(-0.4, 0.4), 0.15))).normalized()
                    rr *= 0.62
                    q = add(pp.copy(), max(rr, 0.02), q)
                tips.append(verts[q].copy())
    tips.append(verts[prev].copy())
    return verts, edges, radii, tips


def foliage_blob(center, radius, rng, color_a, color_b):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=radius, location=center)
    o = bpy.context.active_object
    seed = rng.random() * 100
    bm = bmesh.new()
    bm.from_mesh(o.data)
    for v in bm.verts:
        n = noise.noise(v.co * 1.6 + Vector((seed, seed, seed)))
        v.co += v.normal * n * radius * 0.35
        v.co.z *= 0.8
    bm.to_mesh(o.data)
    bm.free()
    a = color_attr(o)
    for i, v in enumerate(o.data.vertices):
        w = Vector(o.matrix_world @ v.co)
        k = 0.5 + 0.5 * noise.noise(w * 0.9 + Vector((seed, 0, 0)))
        up = max(0.0, min(1.0, (w.z - center[2] + radius) / (2 * radius)))
        c = lin([color_a[j] + (color_b[j] - color_a[j]) * (0.35 * k + 0.65 * up) for j in range(3)])
        a.data[i].color = (*c, 1.0)
    return o


def cone_tier(z, r, h, rng, col_a, col_b):
    bpy.ops.mesh.primitive_cone_add(vertices=14, radius1=r, radius2=0.02, depth=h, location=(0, 0, z + h / 2))
    o = bpy.context.active_object
    sub = o.modifiers.new("sub", "SUBSURF")
    sub.levels = 1
    apply_modifiers(o)
    seed = rng.random() * 50
    bm = bmesh.new()
    bm.from_mesh(o.data)
    for v in bm.verts:
        rad = Vector((v.co.x, v.co.y, 0))
        if rad.length > 0.05:
            # Drooping, jagged skirt.
            v.co += rad.normalized() * noise.noise(v.co * 3 + Vector((seed, 0, 0))) * 0.25
            if v.co.z < -h / 2 + 0.05:
                v.co.z -= 0.18 * rad.length / r
    bm.to_mesh(o.data)
    bm.free()
    a = color_attr(o)
    for i, v in enumerate(o.data.vertices):
        t = (v.co.z + h / 2) / h
        c = lin([col_a[j] + (col_b[j] - col_a[j]) * t for j in range(3)])
        a.data[i].color = (*c, 1.0)
    return o


def build_tree(kind, out_dir, tex_dir, seed):
    reset()
    rng = random.Random(seed)
    pine = kind == "pine"
    trunk_h = 4.2 if pine else 3.6
    verts, edges, radii, tips = branch_graph(rng, trunk_h, 1.9, 3, pine)
    trunk = skin_object(kind + "_trunk", verts, edges, radii, subdiv=2)
    dec = trunk.modifiers.new("dec", "DECIMATE")
    dec.ratio = 0.07 if not pine else 0.12
    apply_modifiers(trunk)
    shade_smooth(trunk)
    smart_uv(trunk)
    src = bark_material_procedural((0.16, 0.11, 0.07), (0.42, 0.31, 0.2) if not pine else (0.36, 0.24, 0.16))
    set_material(trunk, src)
    albedo = new_image(kind + "_bark", 512)
    activate(trunk)
    bake_to_image(trunk, src, albedo, "DIFFUSE", pass_filter={"COLOR"})
    save_png(albedo, os.path.join(tex_dir, kind + "_bark.png"))
    set_material(trunk, textured_material(kind + "_bark", albedo, roughness=0.95))

    blobs = []
    if pine:
        z = 1.2
        r = 2.3
        for tier in range(5):
            blobs.append(cone_tier(z, r, 1.7, rng, (0.12, 0.27, 0.15), (0.24, 0.45, 0.26)))
            z += 0.85
            r *= 0.78
    else:
        for p in tips:
            blobs.append(foliage_blob(p + Vector((0, 0, 0.35)), 1.0 + rng.random() * 0.45, rng, (0.17, 0.32, 0.1), (0.4, 0.6, 0.2)))
        blobs.append(foliage_blob(Vector((0, 0, trunk_h + 0.7)), 1.6, rng, (0.17, 0.32, 0.1), (0.4, 0.6, 0.2)))
    crown = join(blobs, kind + "_crown")
    shade_smooth(crown)
    set_material(crown, vertex_color_material(kind + "_leaves", 0.8))
    export_glb(os.path.join(out_dir, kind + ".glb"), [trunk, crown])


# --------------------------------------------------------------------------- rocks


def build_rock(out_dir, tex_dir, seed):
    reset()
    rng = random.Random(seed)
    # High-poly sculpt: displaced, flattened icosphere with strata.
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=6, radius=0.8)
    hi = bpy.context.active_object
    hi.name = "rock_hi"
    bm = bmesh.new()
    bm.from_mesh(hi.data)
    off = Vector((rng.random() * 9, rng.random() * 9, rng.random() * 9))
    for v in bm.verts:
        p = v.co.copy()
        n = noise.fractal(p * 1.4 + off, 0.6, 2.2, 5) * 0.28
        n += abs(noise.noise(p * 5 + off)) * 0.06
        strata = math.sin(p.z * 14 + noise.noise(p * 2) * 2) * 0.015
        v.co = p + p.normalized() * (n + strata)
        v.co.z *= 0.72
        if v.co.z < -0.25:
            v.co.z = -0.25 + (v.co.z + 0.25) * 0.3
    bm.to_mesh(hi.data)
    bm.free()
    shade_smooth(hi)
    # Low-poly game mesh.
    lo = hi.copy()
    lo.data = hi.data.copy()
    lo.name = "rock"
    link(lo)
    dec = lo.modifiers.new("dec", "DECIMATE")
    dec.ratio = 0.018
    apply_modifiers(lo)
    shade_smooth(lo)
    smart_uv(lo, 0.03)
    # Stone colour on the sculpt, baked down with its normals.
    mat, nt, bsdf = principled("stone_src")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 4.0
    nz.inputs["Detail"].default_value = 10.0
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (*lin((0.25, 0.24, 0.22)), 1)
    ramp.color_ramp.elements[1].color = (*lin((0.58, 0.55, 0.5)), 1)
    moss = nt.nodes.new("ShaderNodeSeparateXYZ")
    mix = nt.nodes.new("ShaderNodeMixRGB")
    mix.inputs["Color2"].default_value = (*lin((0.28, 0.36, 0.16)), 1)
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    nt.links.new(tc.outputs["Object"], nz.inputs["Vector"])
    nt.links.new(nz.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], mix.inputs["Color1"])
    nt.links.new(geo.outputs["Normal"], moss.inputs["Vector"])
    pw = nt.nodes.new("ShaderNodeMath")
    pw.operation = "POWER"
    pw.inputs[1].default_value = 4.0
    nt.links.new(moss.outputs["Z"], pw.inputs[0])
    nt.links.new(pw.outputs["Value"], mix.inputs["Fac"])
    nt.links.new(mix.outputs["Color"], bsdf.inputs["Base Color"])
    set_material(hi, mat)
    bake_mat, _n, _b = principled("rock_bake")
    set_material(lo, bake_mat)
    sc = bpy.context.scene
    sc.render.bake.use_selected_to_active = True
    sc.render.bake.cage_extrusion = 0.12
    albedo = new_image("rock_albedo", 512)
    normal = new_image("rock_normal", 256, non_color=True)
    activate(hi, lo)
    bake_to_image(lo, bake_mat, albedo, "DIFFUSE", pass_filter={"COLOR"}, use_selected_to_active=True, cage_extrusion=0.12)
    bake_to_image(lo, bake_mat, normal, "NORMAL", use_selected_to_active=True, cage_extrusion=0.12)
    sc.render.bake.use_selected_to_active = False
    save_png(albedo, os.path.join(tex_dir, "rock_albedo.png"))
    save_png(normal, os.path.join(tex_dir, "rock_normal.png"))
    set_material(lo, textured_material("rock", albedo, normal, 0.92))
    bpy.data.objects.remove(hi)
    export_glb(os.path.join(out_dir, "rock.glb"), [lo])


# --------------------------------------------------------------------------- characters

# Joint positions in Blender space (x right, −y forward, z up) — the engine's biped
# rig (characters.ts) converted: engine (x, y, z) = Blender (x, z, −y).
JOINTS = {
    "hips": ((0, 0, 0.92), None),
    "spine": ((0, 0, 0.97), "hips"),
    "head": ((0, 0, 1.59), "spine"),
    "armL": ((0.29, 0, 1.51), "spine"),
    "elbowL": ((0.29, 0, 1.19), "armL"),
    "handL": ((0.29, -0.02, 0.89), "elbowL"),
    "legL": ((0.12, 0, 0.92), "hips"),
    "kneeL": ((0.12, 0, 0.48), "legL"),
    "footL": ((0.12, -0.05, 0.04), "kneeL"),
}
for _n, (_p, _parent) in list(JOINTS.items()):
    if _n.endswith("L"):
        JOINTS[_n[:-1] + "R"] = ((-_p[0], _p[1], _p[2]), _parent[:-1] + "R" if _parent and _parent.endswith("L") else _parent)

# Segments that own vertices (bone → from, to).
SEGMENTS = {
    "hips": ((0, 0, 0.78), (0, 0, 0.98)),
    "spine": ((0, 0, 0.98), (0, 0, 1.52)),
    "head": ((0, 0, 1.56), (0, 0, 1.9)),
}
for side, sx in (("L", 1), ("R", -1)):
    SEGMENTS["arm" + side] = ((0.29 * sx, 0, 1.5), (0.29 * sx, 0, 1.19))
    SEGMENTS["elbow" + side] = ((0.29 * sx, 0, 1.19), (0.3 * sx, -0.02, 0.9))
    SEGMENTS["hand" + side] = ((0.3 * sx, -0.02, 0.9), (0.31 * sx, -0.03, 0.76))
    SEGMENTS["leg" + side] = ((0.12 * sx, 0, 0.92), (0.12 * sx, 0, 0.48))
    SEGMENTS["knee" + side] = ((0.12 * sx, 0, 0.48), (0.12 * sx, 0, 0.09))
    SEGMENTS["foot" + side] = ((0.12 * sx, 0, 0.09), (0.12 * sx, -0.18, 0.02))


def rig_layout(height=1.0, build=1.0):
    """Joints and weight segments for a body of this height and build (ROADMAP 8)."""
    wx = build ** 0.5

    def sc(p):
        return (p[0] * wx, p[1], p[2] * height)

    joints = {n: (sc(pos), parent) for n, (pos, parent) in JOINTS.items()}
    segs = {n: (sc(a), sc(b)) for n, (a, b) in SEGMENTS.items()}
    return joints, segs


# Equipment sockets (ROADMAP 8): named attachment points at the joints the engine hangs
# gear on (characters.ts looks for socket_<joint> before the joint itself). They sit on
# their joint, so gear fits the same; an artist can move one to re-seat a slot.
SOCKETS = ["handR", "handL", "head", "spine", "hips"]


def seg_dist(p, a, b):
    a = Vector(a)
    b = Vector(b)
    ab = b - a
    t = max(0.0, min(1.0, (p - a).dot(ab) / max(ab.length_squared, 1e-9)))
    return (p - (a + ab * t)).length


def body_graph(skeleton, height=1.0, build=1.0):
    """Skin-modifier vertex graph for the body (head added separately)."""
    th = (0.55 if skeleton else 1.0) * build
    wx = build ** 0.5
    V = []
    E = []
    R = []

    def v(p, r, parent=None):
        V.append(Vector((p[0] * wx, p[1], p[2] * height)))
        R.append(r)
        if parent is not None:
            E.append((parent, len(V) - 1))
        return len(V) - 1

    pelvis = v((0, 0, 0.9), (0.17 * th + 0.03, 0.12 * th + 0.03))
    belly = v((0, 0, 1.12), (0.16 * th + 0.03, 0.11 * th + 0.03), pelvis)
    chest = v((0, 0, 1.36), (0.19 * th + 0.03, 0.12 * th + 0.03), belly)
    neck = v((0, 0, 1.55), (0.055, 0.055), chest)
    for sx in (1, -1):
        sh = v((0.2 * sx, 0, 1.47), (0.075 * th + 0.02,) * 2, chest)
        up = v((0.29 * sx, 0, 1.44), (0.065 * th + 0.015,) * 2, sh)
        el = v((0.295 * sx, 0, 1.19), (0.052 * th + 0.012,) * 2, up)
        wr = v((0.305 * sx, -0.02, 0.92), (0.04 * th + 0.01,) * 2, el)
        v((0.31 * sx, -0.03, 0.8), (0.045, 0.03), wr)
        hip = v((0.11 * sx, 0, 0.86), (0.09 * th + 0.02,) * 2, pelvis)
        kn = v((0.12 * sx, 0, 0.48), (0.065 * th + 0.015,) * 2, hip)
        an = v((0.12 * sx, 0, 0.1), (0.05 * th + 0.01,) * 2, kn)
        v((0.12 * sx, -0.17, 0.04), (0.055, 0.04), an)
    return V, E, R, neck


def zone(obj, name):
    """Tag every vertex of a part; vertex groups survive the join."""
    g = obj.vertex_groups.new(name="zone_" + name)
    g.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")


# Body variants (ROADMAP 8): the base look, height and build of each character model.
VARIANTS = {
    "human": dict(base="human", height=1.0, build=1.0),
    "skeleton": dict(base="skeleton", height=1.0, build=1.0),
    # The Hollow Warden: a broad armoured skeleton (the creature's size makes it tall).
    "warden": dict(base="skeleton", height=1.0, build=1.45),
    # A rime shade: a gaunt figure in a hooded robe.
    "shade": dict(base="skeleton", height=1.04, build=0.8),
}


def build_character(model, out_dir, clips=None):
    reset()
    var = VARIANTS[model]
    skeleton = var["base"] == "skeleton"
    H, B = var["height"], var["build"]
    joints, segments = rig_layout(H, B)
    V, E, R, _neck = body_graph(skeleton, H, B)
    body = skin_object("body", V, E, R, subdiv=2)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=16, radius=0.135, location=(0, 0, 1.71 * H))
    head = bpy.context.active_object
    head.scale = (0.92, 1.0, 1.08)
    parts = [body, head]
    if skeleton:
        # Jaw and eye sockets.
        bpy.ops.mesh.primitive_cube_add(size=0.12, location=(0, -0.07, 1.6 * H))
        jaw = bpy.context.active_object
        jaw.scale = (0.9, 0.7, 0.45)
        parts.append(jaw)
        for sx in (1, -1):
            bpy.ops.mesh.primitive_uv_sphere_add(segments=10, ring_count=6, radius=0.03, location=(0.05 * sx, -0.105, 1.72 * H))
            eye = bpy.context.active_object
            zone(eye, "glow")
            parts.append(eye)
        if model == "warden":
            # Pauldrons, a breastplate and a crowned helm, all iron.
            wx = B ** 0.5
            for sx in (1, -1):
                bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, radius=0.12, location=(0.24 * sx * wx, 0, 1.49 * H))
                pd = bpy.context.active_object
                pd.scale = (1.15, 1.0, 0.7)
                zone(pd, "iron")
                parts.append(pd)
            bpy.ops.mesh.primitive_cube_add(size=1, location=(0, -0.02, 1.3 * H))
            plate = bpy.context.active_object
            plate.scale = (0.36 * wx, 0.22, 0.34)
            bpy.ops.object.transform_apply(scale=True)
            bev = plate.modifiers.new("bevel", "BEVEL")
            bev.width = 0.04
            bev.segments = 2
            apply_modifiers(plate)
            zone(plate, "iron")
            parts.append(plate)
            bpy.ops.mesh.primitive_cylinder_add(vertices=10, radius=0.15, depth=0.12, location=(0, 0, 1.84 * H))
            crown = bpy.context.active_object
            zone(crown, "iron")
            parts.append(crown)
            for k in range(5):
                a = math.radians(-60 + k * 30)
                bpy.ops.mesh.primitive_cone_add(vertices=4, radius1=0.03, radius2=0.0, depth=0.1, location=(math.sin(a) * 0.14, -math.cos(a) * 0.14, 1.94 * H))
                spike = bpy.context.active_object
                zone(spike, "iron")
                parts.append(spike)
        elif model == "shade":
            # A deep hood and a long robe that trails to the ankles.
            bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=10, radius=0.19, location=(0, 0.03, 1.74 * H))
            hood = bpy.context.active_object
            bm = bmesh.new()
            bm.from_mesh(hood.data)
            bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.y < -0.08 and v.co.z < 0.1], context="VERTS")
            bm.to_mesh(hood.data)
            bm.free()
            zone(hood, "robe")
            parts.append(hood)
            bpy.ops.mesh.primitive_cone_add(vertices=14, radius1=0.34, radius2=0.2, depth=1.25 * H, location=(0, 0, 0.82 * H), end_fill_type="NOTHING")
            robe = bpy.context.active_object
            zone(robe, "robe")
            parts.append(robe)
    else:
        bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=12, radius=0.145, location=(0, 0.01, 1.74))
        hair = bpy.context.active_object
        hair.name = "hair"
        bm = bmesh.new()
        bm.from_mesh(hair.data)
        # Keep a cap: crown, back of the head and the sides above the ears.
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if (v.co.z < 0.02 and v.co.y < 0.02) or v.co.z < -0.09], context="VERTS")
        bm.to_mesh(hair.data)
        bm.free()
        zone(hair, "hair")
        parts.append(hair)
        for sx in (1, -1):
            bpy.ops.mesh.primitive_uv_sphere_add(segments=10, ring_count=6, radius=0.018, location=(0.045 * sx, -0.118, 1.725))
            eye = bpy.context.active_object
            zone(eye, "eye")
            parts.append(eye)
        bpy.ops.mesh.primitive_torus_add(major_radius=0.175, minor_radius=0.028, location=(0, 0, 0.93))
        belt = bpy.context.active_object
        belt.scale = (1.0, 0.72, 1.0)
        zone(belt, "belt")
        parts.append(belt)
        bpy.ops.mesh.primitive_cone_add(vertices=8, radius1=0.025, radius2=0.004, depth=0.05, location=(0, -0.13, 1.7), rotation=(math.radians(90), 0, 0))
        parts.append(bpy.context.active_object)
    for p in parts:
        shade_smooth(p)
    char = join(parts, "character_" + model)
    activate(char)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)

    # Baked AO and zone colours → COLOR_0 (rgb = colour × AO, a = tint mask).
    ao = bake_ao_vertex(char)
    # Create _TINT first: adding an attribute invalidates Python references to others.
    char.data.attributes.new("_TINT", "FLOAT", "POINT")
    col = color_attr(char)
    tint = char.data.attributes["_TINT"]
    bone_col = (0.86, 0.83, 0.74)
    zones = {g.index: g.name[5:] for g in char.vertex_groups if g.name.startswith("zone_")}
    for i, v in enumerate(char.data.vertices):
        p = v.co
        z = next((zones[g.group] for g in v.groups if g.group in zones and g.weight > 0.5), None)
        if skeleton:
            rgb, mask = bone_col, 0.0
            if z == "glow":
                rgb = (0.4, 1.0, 0.85)
            elif z == "iron":
                rgb = (0.3, 0.32, 0.34)
            elif z == "robe":
                rgb, mask = (1.0, 1.0, 1.0), 1.0  # the creature's colour
            elif 0.88 * H < p.z < 1.5 * H and abs(p.x) < 0.24 * B:
                rgb = (0.3, 0.29, 0.26)  # tattered tunic
        else:
            skin = (0.88, 0.66, 0.5)
            rgb, mask = skin, 0.0
            if z == "hair":
                rgb = (0.3, 0.19, 0.1)
            elif z == "eye":
                rgb = (0.06, 0.05, 0.05)
            elif z == "belt":
                rgb = (0.3, 0.2, 0.11)
            elif p.z < 0.14:
                rgb = (0.23, 0.15, 0.09)  # boots
            elif p.z < 0.92 and abs(p.x) < 0.23:
                rgb, mask = (0.7, 0.7, 0.7), 0.5  # trousers: base colour, darker
            elif p.z < 1.53 and (abs(p.x) < 0.25 or p.z > 1.12):
                rgb, mask = (1.0, 1.0, 1.0), 1.0  # shirt / sleeves: armour or base colour
        k = 1.0 if z == "glow" else 0.35 + 0.65 * ao[i]
        c = lin(rgb)
        col.data[i].color = (c[0] * k, c[1] * k, c[2] * k, 1.0)
        tint.data[i].value = mask
    for g in [g for g in char.vertex_groups if g.name.startswith("zone_")]:
        char.vertex_groups.remove(g)
    use_color(char, "Col")
    set_material(char, vertex_color_material("character", 0.8))

    # Armature: bones point up with roll 0 (identity rest rotations in glTF).
    arm_data = bpy.data.armatures.new("rig")
    rig = link(bpy.data.objects.new("root", arm_data))
    activate(rig)
    bpy.ops.object.mode_set(mode="EDIT")
    eb = {}
    for name, (pos, _parent) in joints.items():
        b = arm_data.edit_bones.new(name)
        b.head = Vector(pos)
        b.tail = Vector(pos) + Vector((0, 0, 0.08))
        b.roll = 0
        eb[name] = b
    for name, (_pos, parent) in joints.items():
        if parent:
            eb[name].parent = eb[parent]
            eb[name].use_connect = False
    for name in SOCKETS:
        b = arm_data.edit_bones.new("socket_" + name)
        b.head = eb[name].head.copy()
        b.tail = b.head + Vector((0, 0, 0.05))
        b.roll = 0
        b.parent = eb[name]
        b.use_deform = False
    bpy.ops.object.mode_set(mode="OBJECT")

    # Weights: nearest bone segment, blended with the runner-up near joints.
    groups = {n: char.vertex_groups.new(name=n) for n in joints}
    for v in char.data.vertices:
        p = v.co
        if p.z > 1.56 * H and abs(p.x) < 0.2 * B:
            groups["head"].add([v.index], 1.0, "REPLACE")
            continue
        d = sorted((seg_dist(p, a, b), n) for n, (a, b) in segments.items())
        (d0, n0), (d1, n1) = d[0], d[1]
        w0 = 1.0
        if d1 < d0 * 1.5 + 0.02:
            t = max(0.0, min(1.0, (d1 - d0) / (d0 * 0.5 + 0.02)))
            w0 = 0.5 + 0.5 * t
            groups[n1].add([v.index], 1 - w0, "REPLACE")
        groups[n0].add([v.index], w0, "REPLACE")
    mod = char.modifiers.new("rig", "ARMATURE")
    mod.object = rig
    char.parent = rig
    if clips:
        bake_clips(rig, clips["biped"], hips_bob)
    export_glb(os.path.join(out_dir, "character_" + model + ".glb"), [rig, char], skins=True, animations=bool(clips))


# --------------------------------------------------------------------------- animation clips

CLIPS_JSON = os.path.join(os.path.dirname(os.path.abspath(__file__)), "clips.json")
FPS = 30


def load_clips():
    """The engine's clip keyframes (`npm run clips` writes them from clipdata.ts)."""
    with open(CLIPS_JSON) as f:
        return json.load(f)


def three_quat(e):
    """A three.js Euler (XYZ order) as a quaternion. Bones point up with roll 0, so a bone's
    local axes are the glTF axes and the engine's rotations apply unchanged."""
    return Euler((e[0], e[1], e[2]), "ZYX").to_quaternion()


def rest_pose(rig):
    rig.rotation_mode = "QUATERNION"
    rig.rotation_quaternion = (1, 0, 0, 0)
    for pb in rig.pose.bones:
        pb.rotation_mode = "QUATERNION"
        pb.rotation_quaternion = (1, 0, 0, 0)
        pb.location = (0, 0, 0)


def hips_bob(rig, clip):
    """Secondary motion the engine's clips lack: the hips dip at each footfall."""
    depth = {"walk": 0.025, "run": 0.05}.get(clip["name"])
    pb = rig.pose.bones.get("hips")
    if not depth or not pb:
        return
    n = 8
    for i in range(n + 1):
        t = i / n * clip["duration"]
        # Two footfalls a cycle: lowest at each contact, highest mid-stride. Bone-local Y is up.
        pb.location = (0, -depth * (0.5 + 0.5 * math.cos(4 * math.pi * i / n)), 0)
        pb.keyframe_insert("location", frame=t * FPS)


def bake_clips(rig, clips, extra=None):
    """One action per clip, keyed from the engine's data, exported as named animations."""
    bpy.context.scene.render.fps = FPS
    bpy.context.scene.frame_start = 0
    rig.animation_data_create()
    for c in clips:
        rest_pose(rig)
        act = bpy.data.actions.new(c["name"])
        act.use_fake_user = True
        rig.animation_data.action = act
        for joint, frames in c["keys"].items():
            times = c.get("times") or [i / (len(frames) - 1) * c["duration"] for i in range(len(frames))]
            for t, e in zip(times, frames):
                q = three_quat(e)
                f = t * FPS
                if joint == "root":
                    # The armature object: glTF (x, y, z) is Blender (x, -z, y).
                    rig.rotation_quaternion = (q.w, q.x, -q.z, q.y)
                    rig.keyframe_insert("rotation_quaternion", frame=f)
                    continue
                pb = rig.pose.bones.get(joint)
                if pb is None:
                    continue
                pb.rotation_quaternion = q
                pb.keyframe_insert("rotation_quaternion", frame=f)
        if extra:
            extra(rig, c)
        track = rig.animation_data.nla_tracks.new()
        track.name = c["name"]
        track.strips.new(c["name"], 0, act)
        track.mute = True
    rig.animation_data.action = None
    rest_pose(rig)


# --------------------------------------------------------------------------- creatures

# Quadruped joints in engine space (x, y up, z forward), parents, as the engine's wolf
# rig has them (characters.ts): the quadruped clips drive body, head, tail and four legs.
QUADS = {
    # kind: body height, body length, body radius, leg x, leg z, head forward, snout, ears
    "wolf": dict(body_y=0.62, half=0.5, r=0.2, leg_x=0.14, leg_z=0.38, head_z=0.55, snout=0.26, ear="point", tail=0.45),
    "rat": dict(body_y=0.42, half=0.42, r=0.3, leg_x=0.2, leg_z=0.3, head_z=0.52, snout=0.3, ear="round", tail=0.95),
    "crawler": dict(body_y=0.4, half=0.55, r=0.24, leg_x=0.34, leg_z=0.34, head_z=0.6, snout=0.12, ear=None, tail=0.3),
}


def eb(p):
    """Engine (x, y, z) → Blender (x, −z, y)."""
    return Vector((p[0], -p[2], p[1]))


def build_quadruped(kind, out_dir, clips=None):
    reset()
    q = QUADS[kind]
    by, half, r = q["body_y"], q["half"], q["r"]
    J = {
        "body": ((0, by, 0), None),
        "head": ((0, by + 0.12, q["head_z"]), "body"),
        "tail": ((0, by + 0.1, -half), "body"),
    }
    for n, sx, sz in (("legFL", 1, 1), ("legFR", -1, 1), ("legBL", 1, -1), ("legBR", -1, -1)):
        J[n] = ((q["leg_x"] * sx, by - 0.15, q["leg_z"] * sz), "body")
    # Body: a skin graph along the spine, with the legs hanging from it.
    V, E, R = [], [], []

    def v(p, rad, parent=None):
        V.append(eb(p))
        R.append(rad)
        if parent is not None:
            E.append((parent, len(V) - 1))
        return len(V) - 1

    rump = v((0, by, -half * 0.8), (r, r * 0.9))
    mid = v((0, by + 0.02, 0), (r * 1.05, r), rump)
    chest = v((0, by + 0.04, half * 0.7), (r * 1.1, r), mid)
    neck = v((0, by + 0.1, q["head_z"] - 0.1), (r * 0.6, r * 0.6), chest)
    if kind == "crawler":
        # A flat, plated body close to the ground.
        R[rump], R[mid], R[chest] = (r * 1.3, r * 0.6), (r * 1.4, r * 0.65), (r * 1.2, r * 0.6)
    for n in ("legFL", "legFR", "legBL", "legBR"):
        (x, y, z), _ = J[n]
        if kind == "crawler":
            knee = v((x * 1.5, by + 0.08, z * 1.1), (0.05, 0.05), rump if z < 0 else chest)
            v((x * 1.8, 0.03, z * 1.25), (0.025, 0.025), knee)
        else:
            top = v((x, y + 0.05, z), (r * 0.45, r * 0.45), rump if z < 0 else chest)
            low = v((x, 0.22, z + 0.02), (0.05, 0.05), top)
            v((x, 0.03, z + 0.05), (0.055, 0.045), low)
    tail_end = v((0, by + (0.15 if kind == "wolf" else -0.05), -half - q["tail"]), (0.03, 0.03), rump)
    body = skin_object("body", V, E, R, subdiv=2)
    zone(body, "fur")
    parts = [body]
    hx, hy, hz = 0, by + 0.14, q["head_z"] + 0.1
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=10, radius=0.17 if kind != "rat" else 0.2, location=eb((hx, hy, hz)))
    head = bpy.context.active_object
    head.scale = (1.0, 1.25, 0.9)
    zone(head, "fur")
    parts.append(head)
    bpy.ops.mesh.primitive_cone_add(vertices=10, radius1=0.1, radius2=0.03, depth=q["snout"] + 0.1, location=eb((0, hy - 0.03, hz + 0.12 + q["snout"] / 2)), rotation=(math.radians(90), 0, 0))
    snout = bpy.context.active_object
    zone(snout, "dark")
    parts.append(snout)
    for sx in (1, -1):
        bpy.ops.mesh.primitive_uv_sphere_add(segments=8, ring_count=5, radius=0.028, location=eb((0.08 * sx, hy + 0.06, hz + 0.13)))
        eye = bpy.context.active_object
        zone(eye, "eye")
        parts.append(eye)
        if q["ear"] == "point":
            bpy.ops.mesh.primitive_cone_add(vertices=4, radius1=0.055, radius2=0.0, depth=0.16, location=eb((0.09 * sx, hy + 0.17, hz - 0.04)))
            ear = bpy.context.active_object
            zone(ear, "dark")
            parts.append(ear)
        elif q["ear"] == "round":
            bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=0.1, depth=0.025, location=eb((0.13 * sx, hy + 0.17, hz - 0.03)), rotation=(0, 0, 0))
            ear = bpy.context.active_object
            zone(ear, "pink")
            parts.append(ear)
        if kind == "crawler":
            # Mandibles.
            bpy.ops.mesh.primitive_cone_add(vertices=6, radius1=0.03, radius2=0.0, depth=0.2, location=eb((0.07 * sx, hy - 0.08, hz + 0.2)), rotation=(math.radians(80), 0, math.radians(-12 * sx)))
            md = bpy.context.active_object
            zone(md, "dark")
            parts.append(md)
    if kind == "crawler":
        # Back plates.
        for k in range(4):
            bpy.ops.mesh.primitive_uv_sphere_add(segments=10, ring_count=5, radius=0.16, location=eb((0, by + 0.12, -half * 0.6 + k * half * 0.45)))
            pl = bpy.context.active_object
            pl.scale = (1.5, 0.7, 0.45)
            zone(pl, "plate")
            parts.append(pl)
    for o in parts:
        shade_smooth(o)
    mesh = join(parts, "creature_" + kind)
    activate(mesh)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    ao = bake_ao_vertex(mesh)
    mesh.data.attributes.new("_TINT", "FLOAT", "POINT")
    col = color_attr(mesh)
    tint = mesh.data.attributes["_TINT"]
    zones = {g.index: g.name[5:] for g in mesh.vertex_groups if g.name.startswith("zone_")}
    for i, vx in enumerate(mesh.data.vertices):
        z = next((zones[g.group] for g in vx.groups if g.group in zones and g.weight > 0.5), "fur")
        # Fur and plates take the creature's colour (tint 1); darker parts at 0.6 of it.
        rgb, mask = {"fur": ((1, 1, 1), 1.0), "plate": ((0.85, 0.85, 0.9), 1.0), "dark": ((0.55, 0.55, 0.55), 1.0), "pink": ((0.78, 0.54, 0.52), 0.0), "eye": ((0.02, 0.02, 0.02), 0.0)}[z]
        if kind == "rat" and z == "eye":
            rgb = (0.9, 0.12, 0.08)
        k = 0.4 + 0.6 * ao[i]
        c = lin(rgb)
        col.data[i].color = (c[0] * k, c[1] * k, c[2] * k, 1.0)
        tint.data[i].value = mask
    for g in [g for g in mesh.vertex_groups if g.name.startswith("zone_")]:
        mesh.vertex_groups.remove(g)
    use_color(mesh, "Col")
    set_material(mesh, vertex_color_material("creature", 0.9))
    # Armature on the engine's quadruped joints.
    arm_data = bpy.data.armatures.new("rig")
    rig = link(bpy.data.objects.new("root", arm_data))
    activate(rig)
    bpy.ops.object.mode_set(mode="EDIT")
    bones = {}
    for n, (pos, _par) in J.items():
        b = arm_data.edit_bones.new(n)
        b.head = eb(pos)
        b.tail = b.head + Vector((0, 0, 0.08))
        b.roll = 0
        bones[n] = b
    for n, (_pos, par) in J.items():
        if par:
            bones[n].parent = bones[par]
    bpy.ops.object.mode_set(mode="OBJECT")
    groups = {n: mesh.vertex_groups.new(name=n) for n in J}
    head_at = eb(J["head"][0])
    for vx in mesh.data.vertices:
        p = vx.co
        if p.y < head_at.y + 0.05:
            groups["head"].add([vx.index], 1.0, "REPLACE")
        elif p.y > eb(J["tail"][0]).y - 0.02 and p.z > 0.15 * by:
            groups["tail"].add([vx.index], 1.0, "REPLACE")
        elif p.z < by - 0.12 or (kind == "crawler" and abs(p.x) > q["leg_x"] * 1.2):
            # The nearest leg, for everything below the belly (and a crawler's splayed legs).
            n = min(("legFL", "legFR", "legBL", "legBR"), key=lambda n: (Vector((p.x, p.y)) - eb(J[n][0]).xy).length)
            groups[n].add([vx.index], 1.0, "REPLACE")
        else:
            groups["body"].add([vx.index], 1.0, "REPLACE")
    mod = mesh.modifiers.new("rig", "ARMATURE")
    mod.object = rig
    mesh.parent = rig
    if clips:
        bake_clips(rig, clips["quadruped"])
    export_glb(os.path.join(out_dir, "creature_" + kind + ".glb"), [rig, mesh], skins=True, animations=bool(clips))


# --------------------------------------------------------------------------- props (ROADMAP 8)


def painted(obj, rgb, ao_min=0.45):
    """Flat vertex colour × baked AO."""
    shade_smooth(obj)
    ao = bake_ao_vertex(obj, samples=16)
    col = color_attr(obj)
    c = lin(rgb)
    for i in range(len(obj.data.vertices)):
        k = ao_min + (1 - ao_min) * ao[i]
        col.data[i].color = (c[0] * k, c[1] * k, c[2] * k, 1.0)
    use_color(obj, "Col")
    set_material(obj, vertex_color_material(obj.name, 0.85))


def painted_parts(parts, name):
    """Each (object, rgb) painted, then joined into one mesh."""
    objs = []
    for o, rgb in parts:
        activate(o)
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        painted(o, rgb)
        objs.append(o)
    out = join(objs, name)
    return out


def cube(loc, scale, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.scale = scale
    return o


def cyl(loc, r, depth, rot=(0, 0, 0), verts=12):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth, location=loc, rotation=rot)
    return bpy.context.active_object


WOOD = (0.42, 0.28, 0.16)
IRON = (0.3, 0.31, 0.33)


def build_prop(kind, out_dir):
    reset()
    parts = []
    if kind == "mine_cart":
        parts.append((cube((0, 0, 0.55), (0.7, 1.1, 0.45)), (0.36, 0.3, 0.26)))
        for sx in (1, -1):
            for sy in (1, -1):
                parts.append((cyl((0.38 * sx, 0.35 * sy, 0.2), 0.18, 0.08, rot=(0, math.radians(90), 0), verts=14), IRON))
            parts.append((cube((0.36 * sx, 0, 0.78), (0.04, 1.14, 0.05)), IRON))
        parts.append((cube((0, 0, 0.82), (0.55, 0.9, 0.12)), (0.2, 0.19, 0.2)))  # a heap of ore
    elif kind == "rails":
        for sx in (1, -1):
            parts.append((cube((0.38 * sx, 0, 0.06), (0.06, 4.0, 0.06)), IRON))
        for k in range(7):
            parts.append((cube((0, -1.8 + k * 0.6, 0.02), (1.0, 0.16, 0.05)), WOOD))
    elif kind == "ore":
        rng = random.Random(7)
        for k in range(6):
            bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=0.18 + rng.random() * 0.12, location=(rng.uniform(-0.35, 0.35), rng.uniform(-0.35, 0.35), 0.12))
            parts.append((bpy.context.active_object, (0.22, 0.2, 0.2) if k % 2 else (0.5, 0.36, 0.22)))
    elif kind == "lens_gear":
        g = cyl((0, 0, 0.05), 0.3, 0.08, verts=24)
        parts.append((g, (0.78, 0.6, 0.28)))
        for k in range(12):
            a = k * math.pi / 6
            parts.append((cube((math.cos(a) * 0.34, math.sin(a) * 0.34, 0.05), (0.07, 0.07, 0.08), rot=(0, 0, a)), (0.78, 0.6, 0.28)))
    elif kind == "tent":
        # A refugee tent: canvas over a ridge pole.
        bpy.ops.mesh.primitive_cone_add(vertices=4, radius1=1.5, radius2=0.0, depth=1.7, location=(0, 0, 0.85), rotation=(0, 0, math.radians(45)))
        t = bpy.context.active_object
        t.scale = (1.0, 1.4, 1.0)
        parts.append((t, (0.72, 0.66, 0.52)))
        parts.append((cyl((0, 0, 0.9), 0.04, 1.9), WOOD))
    obj = painted_parts(parts, "prop_" + kind)
    export_glb(os.path.join(out_dir, "prop_" + kind + ".glb"), [obj])


# --------------------------------------------------------------------------- building kits (ROADMAP 8)

# Per culture: the corner post (0.4 × 1 × 0.4, scaled to the wall height in the engine) and
# the door lintel (1 × 0.5 × 0.35, scaled to the door width). Node names are the contract.
CULTURES = {
    "timber": dict(wood=(0.36, 0.23, 0.13), stone=(0.5, 0.47, 0.42)),
    "stone": dict(wood=(0.4, 0.3, 0.2), stone=(0.62, 0.58, 0.5)),
    "plaster": dict(wood=(0.5, 0.42, 0.3), stone=(0.9, 0.88, 0.83)),
    "ice": dict(wood=(0.32, 0.26, 0.22), stone=(0.52, 0.55, 0.6)),
}


def kit_post(culture, c):
    parts = []
    if culture == "timber":
        # A squared oak post with chamfered edges and two pegs.
        post = cube((0, 0, 0.5), (0.36, 0.36, 1.0))
        bev = post.modifiers.new("b", "BEVEL")
        bev.width = 0.04
        parts.append((post, c["wood"]))
        for z in (0.25, 0.8):
            parts.append((cyl((0, -0.19, z), 0.025, 0.04, rot=(math.radians(90), 0, 0), verts=6), (0.22, 0.14, 0.08)))
    elif culture in ("stone", "ice"):
        # Quoins: stacked blocks alternating long and short.
        n = 6
        for k in range(n):
            w = 0.44 if k % 2 == 0 else 0.36
            b = cube((0.02 if k % 2 == 0 else -0.02, 0, (k + 0.5) / n), (w, w, 1 / n - 0.012))
            bev = b.modifiers.new("b", "BEVEL")
            bev.width = 0.015
            parts.append((b, c["stone"]))
        if culture == "ice":
            for k in range(3):
                bpy.ops.mesh.primitive_cone_add(vertices=5, radius1=0.035, radius2=0.0, depth=0.18 - k * 0.04, location=(0.12 - k * 0.12, -0.23, 0.9), rotation=(math.radians(180), 0, 0))
                parts.append((bpy.context.active_object, (0.78, 0.88, 0.95)))
    else:
        # A plaster pilaster: base, shaft and capital.
        parts.append((cube((0, 0, 0.05), (0.46, 0.46, 0.1)), c["stone"]))
        parts.append((cyl((0, 0, 0.5), 0.17, 0.82, verts=16), c["stone"]))
        parts.append((cube((0, 0, 0.95), (0.46, 0.46, 0.1)), c["stone"]))
    objs = []
    for o, rgb in parts:
        apply_modifiers(o) if o.modifiers else None
        activate(o)
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        painted(o, rgb)
        objs.append(o)
    post = join(objs, "post")
    post.name = "post"
    return post


def kit_lintel(culture, c):
    parts = []
    if culture == "timber":
        b = cube((0, 0, 0.25), (1.0, 0.35, 0.34))
        parts.append((b, c["wood"]))
        parts.append((cube((0, -0.18, 0.25), (0.18, 0.03, 0.22)), (0.24, 0.16, 0.09)))
    elif culture in ("stone", "ice"):
        # Voussoirs with a keystone.
        for k in range(5):
            u = -0.4 + k * 0.2
            h = 0.5 if k == 2 else 0.42
            parts.append((cube((u, 0, h / 2), (0.19, 0.36, h)), c["stone"]))
    else:
        parts.append((cube((0, 0, 0.2), (1.0, 0.36, 0.4)), c["stone"]))
        parts.append((cube((0, -0.02, 0.44), (1.08, 0.4, 0.08)), c["stone"]))
    objs = []
    for o, rgb in parts:
        activate(o)
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
        painted(o, rgb)
        objs.append(o)
    lintel = join(objs, "lintel")
    lintel.name = "lintel"
    return lintel


def build_kit(culture, out_dir):
    reset()
    c = CULTURES[culture]
    post = kit_post(culture, c)
    lintel = kit_lintel(culture, c)
    lintel.location.x = 1.5  # apart in the file; the engine uses each node on its own
    export_glb(os.path.join(out_dir, "kit_" + culture + ".glb"), [post, lintel])


# --------------------------------------------------------------------------- portraits (ROADMAP 8)

CLASS_TINTS = {"warrior": (0.55, 0.56, 0.6), "ranger": (0.28, 0.42, 0.22), "priest": (0.85, 0.82, 0.7), "mage": (0.34, 0.26, 0.6)}


def render_portraits(models_dir, out_dir):
    """A head-and-shoulders portrait per class, rendered from character_human.glb."""
    os.makedirs(out_dir, exist_ok=True)
    for cls, tint in CLASS_TINTS.items():
        reset()
        bpy.ops.import_scene.gltf(filepath=os.path.join(models_dir, "character_human.glb"))
        mesh = next(o for o in bpy.context.scene.objects if o.type == "MESH")
        mat = bpy.data.materials.new("portrait")
        mat.use_nodes = True
        nt = mat.node_tree
        bsdf = nt.nodes["Principled BSDF"]
        attr = nt.nodes.new("ShaderNodeVertexColor")
        tint_attr = nt.nodes.new("ShaderNodeAttribute")
        tint_attr.attribute_name = "_TINT"
        mixn = nt.nodes.new("ShaderNodeMix")
        mixn.data_type = "RGBA"
        mixn.blend_type = "MULTIPLY"
        mixn.inputs[7].default_value = (*lin(tint), 1)
        nt.links.new(tint_attr.outputs["Fac"], mixn.inputs[0])
        nt.links.new(attr.outputs["Color"], mixn.inputs[6])
        nt.links.new(mixn.outputs[2], bsdf.inputs["Base Color"])
        bsdf.inputs["Roughness"].default_value = 0.8
        mesh.data.materials.clear()
        mesh.data.materials.append(mat)
        cam_data = bpy.data.cameras.new("cam")
        cam_data.lens = 85
        cam = bpy.data.objects.new("cam", cam_data)
        bpy.context.scene.collection.objects.link(cam)
        cam.location = (0.35, -2.2, 1.62)
        cam.rotation_euler = (math.radians(88), 0, math.radians(9))
        bpy.context.scene.camera = cam
        for loc, energy in (((1.5, -2, 2.6), 180), ((-2, -1, 2), 60), ((0, 2, 2.2), 90)):
            ld = bpy.data.lights.new("l", "AREA")
            ld.energy = energy
            ld.size = 1.5
            lo = bpy.data.objects.new("l", ld)
            lo.location = loc
            lo.rotation_euler = (Vector((0, 0, 1.5)) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
            bpy.context.scene.collection.objects.link(lo)
        sc = bpy.context.scene
        sc.render.engine = "CYCLES"
        sc.cycles.device = "CPU"
        sc.cycles.samples = 24
        sc.render.resolution_x = sc.render.resolution_y = 128
        sc.render.film_transparent = True
        sc.render.image_settings.file_format = "PNG"
        sc.render.image_settings.color_mode = "RGBA"
        sc.render.filepath = os.path.join(out_dir, "portrait_" + cls + ".png")
        bpy.ops.render.render(write_still=True)
        print("[assets] wrote", sc.render.filepath)


# --------------------------------------------------------------------------- main

BUILDERS = {
    "oak": lambda out, tex: build_tree("oak", out, tex, 11),
    "pine": lambda out, tex: build_tree("pine", out, tex, 23),
    "rock": lambda out, tex: build_rock(out, tex, 5),
    **{"character_" + m: (lambda m: lambda out, tex: build_character(m, out, load_clips()))(m) for m in VARIANTS},
    **{"creature_" + k: (lambda k: lambda out, tex: build_quadruped(k, out, load_clips()))(k) for k in QUADS},
    **{"prop_" + k: (lambda k: lambda out, tex: build_prop(k, out))(k) for k in ("mine_cart", "rails", "ore", "lens_gear", "tent")},
    **{"kit_" + k: (lambda k: lambda out, tex: build_kit(k, out))(k) for k in CULTURES},
}


# DESIGN.md §13.1: one .blend per asset family; region level files link from them.
FAMILIES = {
    "props_village": ["oak", "pine", "rock"],
    "char_human": ["character_" + m for m in VARIANTS],
    "creatures": ["creature_" + k for k in QUADS],
    "props_mine": ["prop_mine_cart", "prop_rails", "prop_ore", "prop_lens_gear", "prop_tent"],
    "buildings_kit": ["kit_" + k for k in CULTURES],
}


def save_part(name, parts_dir):
    """Keep the asset just exported as a collection named after it, in a part file."""
    col = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(col)
    keep = set(LAST_EXPORT)
    for o in list(keep):
        keep.update(o.children_recursive)
    for o in keep:
        for c in list(o.users_collection):
            c.objects.unlink(o)
        col.objects.link(o)
    for img in bpy.data.images:
        if img.has_data and not img.packed_file:
            img.pack()
    path = os.path.join(parts_dir, name + ".blend")
    bpy.data.libraries.write(path, {col}, fake_user=True, compress=True)
    return path


def assemble_families(parts_dir, blend_dir):
    """Append every part into its family file, one collection per asset, marked as assets."""
    for family, names in FAMILIES.items():
        present = [n for n in names if os.path.exists(os.path.join(parts_dir, n + ".blend"))]
        if not present:
            continue
        bpy.ops.wm.read_factory_settings(use_empty=True)
        for n in present:
            with bpy.data.libraries.load(os.path.join(parts_dir, n + ".blend"), link=False) as (src, dst):
                dst.collections = [c for c in src.collections if c == n]
            for col in dst.collections:
                bpy.context.scene.collection.children.link(col)
                col.asset_mark()
                col["thornwick_asset"] = n
        path = os.path.join(blend_dir, family + ".blend")
        bpy.ops.wm.save_as_mainfile(filepath=path, compress=True)
        print("[assets] wrote", path, "(" + ", ".join(present) + ")")


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="assets/models")
    ap.add_argument("--blend", default="assets/blend")
    ap.add_argument("--only", default="")
    ap.add_argument("--portraits", action="store_true")
    args = ap.parse_args(argv)
    out = os.path.abspath(args.out)
    tex = os.path.join(out, "textures")
    os.makedirs(tex, exist_ok=True)
    blend_dir = os.path.abspath(args.blend)
    parts = os.path.join(blend_dir, "parts")
    os.makedirs(parts, exist_ok=True)
    names = [n for n in args.only.split(",") if n] or list(BUILDERS)
    for n in names:
        print("[assets] building", n)
        BUILDERS[n](out, tex)
        save_part(n, parts)
    assemble_families(parts, blend_dir)
    if not args.only or "character_human" in names or args.portraits:
        render_portraits(out, os.path.join(out, "portraits"))
    print("[assets] done:", ", ".join(names))


main()
