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
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Vector, noise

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


def export_glb(path, objs, skins=False):
    LAST_EXPORT[:] = list(objs)
    activate(*objs)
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
        export_animations=False,
        export_attributes=True,
        export_image_format="AUTO",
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


def seg_dist(p, a, b):
    a = Vector(a)
    b = Vector(b)
    ab = b - a
    t = max(0.0, min(1.0, (p - a).dot(ab) / max(ab.length_squared, 1e-9)))
    return (p - (a + ab * t)).length


def body_graph(skeleton):
    """Skin-modifier vertex graph for the body (head added separately)."""
    th = 0.55 if skeleton else 1.0
    V = []
    E = []
    R = []

    def v(p, r, parent=None):
        V.append(Vector(p))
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


def build_character(model, out_dir):
    reset()
    skeleton = model == "skeleton"
    V, E, R, _neck = body_graph(skeleton)
    body = skin_object("body", V, E, R, subdiv=2)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=24, ring_count=16, radius=0.135, location=(0, 0, 1.71))
    head = bpy.context.active_object
    head.scale = (0.92, 1.0, 1.08)
    parts = [body, head]
    if skeleton:
        # Jaw and eye sockets.
        bpy.ops.mesh.primitive_cube_add(size=0.12, location=(0, -0.07, 1.6))
        jaw = bpy.context.active_object
        jaw.scale = (0.9, 0.7, 0.45)
        parts.append(jaw)
        for sx in (1, -1):
            bpy.ops.mesh.primitive_uv_sphere_add(segments=10, ring_count=6, radius=0.03, location=(0.05 * sx, -0.105, 1.72))
            eye = bpy.context.active_object
            zone(eye, "glow")
            parts.append(eye)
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
            elif 0.88 < p.z < 1.5 and abs(p.x) < 0.24:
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
    for name, (pos, _parent) in JOINTS.items():
        b = arm_data.edit_bones.new(name)
        b.head = Vector(pos)
        b.tail = Vector(pos) + Vector((0, 0, 0.08))
        b.roll = 0
        eb[name] = b
    for name, (_pos, parent) in JOINTS.items():
        if parent:
            eb[name].parent = eb[parent]
            eb[name].use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")

    # Weights: nearest bone segment, blended with the runner-up near joints.
    groups = {n: char.vertex_groups.new(name=n) for n in JOINTS}
    for v in char.data.vertices:
        p = v.co
        if p.z > 1.56 and abs(p.x) < 0.2:
            groups["head"].add([v.index], 1.0, "REPLACE")
            continue
        d = sorted((seg_dist(p, a, b), n) for n, (a, b) in SEGMENTS.items())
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
    export_glb(os.path.join(out_dir, "character_" + model + ".glb"), [rig, char], skins=True)


# --------------------------------------------------------------------------- main

BUILDERS = {
    "oak": lambda out, tex: build_tree("oak", out, tex, 11),
    "pine": lambda out, tex: build_tree("pine", out, tex, 23),
    "rock": lambda out, tex: build_rock(out, tex, 5),
    "character_human": lambda out, tex: build_character("human", out),
    "character_skeleton": lambda out, tex: build_character("skeleton", out),
}


# DESIGN.md §13.1: one .blend per asset family; region level files link from them.
FAMILIES = {
    "props_village": ["oak", "pine", "rock"],
    "char_human": ["character_human", "character_skeleton"],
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
    print("[assets] done:", ", ".join(names))


main()
