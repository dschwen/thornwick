"""
Render turntable-style previews of exported GLBs (quality check without a GPU):

  blender -b --factory-startup -P tools/blender/preview.py -- assets/models/oak.glb ... --out .data/previews
"""
import math
import os
import sys

import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:]
out = argv[argv.index("--out") + 1] if "--out" in argv else ".data/previews"
files = [a for a in argv if a.endswith(".glb")]
os.makedirs(out, exist_ok=True)
for f in files:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.samples = 24
    sc.render.resolution_x = 640
    sc.render.resolution_y = 640
    bpy.ops.import_scene.gltf(filepath=f)
    objs = [o for o in sc.objects if o.type == "MESH"]
    for o in objs:
        for m in o.data.materials:
            nt = m.node_tree
            vc = next((n for n in nt.nodes if n.type == "VERTEX_COLOR"), None)
            bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
            if vc and bsdf and "character" in f and "_TINT" in o.data.attributes:
                ta = nt.nodes.new("ShaderNodeAttribute")
                ta.attribute_name = "_TINT"
                mix = nt.nodes.new("ShaderNodeMixRGB")
                mix.blend_type = "MULTIPLY"
                mix.inputs["Color2"].default_value = (0.15, 0.3, 0.8, 1)
                nt.links.new(ta.outputs["Fac"], mix.inputs["Fac"])
                nt.links.new(vc.outputs["Color"], mix.inputs["Color1"])
                nt.links.new(mix.outputs["Color"], bsdf.inputs["Base Color"])
    lo = Vector((min(min((o.matrix_world @ Vector(c)).x for c in o.bound_box) for o in objs), min(min((o.matrix_world @ Vector(c)).y for c in o.bound_box) for o in objs), min(min((o.matrix_world @ Vector(c)).z for c in o.bound_box) for o in objs)))
    hi = Vector((max(max((o.matrix_world @ Vector(c)).x for c in o.bound_box) for o in objs), max(max((o.matrix_world @ Vector(c)).y for c in o.bound_box) for o in objs), max(max((o.matrix_world @ Vector(c)).z for c in o.bound_box) for o in objs)))
    center = (lo + hi) / 2
    size = max((hi - lo).length, 0.5)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    sc.collection.objects.link(cam)
    cam.location = center + Vector((size * 0.55, -size * 0.95, size * 0.35))
    cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()
    sc.camera = cam
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy = 3.5
    sun.rotation_euler = (math.radians(50), 0, math.radians(30))
    sc.collection.objects.link(sun)
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.55, 0.65, 0.8, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.8
    sc.world = world
    bpy.ops.mesh.primitive_plane_add(size=size * 6, location=(center.x, center.y, lo.z))
    sc.render.filepath = os.path.join(out, os.path.splitext(os.path.basename(f))[0] + ".png")
    bpy.ops.render.render(write_still=True)
    print("[preview]", sc.render.filepath)
