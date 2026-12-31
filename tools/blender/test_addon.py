"""
Headless test of world_export.py (run inside the blender service):

  blender -b --factory-startup --python-exit-code 1 -P tools/blender/test_addon.py -- IN.manifest.json OUT.manifest.json

Imports a manifest, adds one set-piece model and one nav block, paints a dirt
clearing on the splat layer, and exports again.
tools/pipeline/verify-manifest.ts then checks the round trip from the Node side.
"""
import json
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import world_export  # noqa: E402

argv = sys.argv[sys.argv.index("--") + 1:]
src, dst = argv[0], argv[1]
assets = os.path.join(os.path.dirname(dst), "models")

world_export.register()
ctx = bpy.context
n_props = world_export.import_manifest(ctx, src)
assert len(world_export.objects_in("Terrain")) == 1, "terrain mesh missing"
assert len(world_export.objects_in("Props")) == n_props, "props not imported"

# A statue set piece on the village green and a blocked area beside it.
bpy.ops.mesh.primitive_cylinder_add(radius=0.6, depth=2.5, location=(130.0, -120.0, 12.0))
statue = ctx.active_object
statue.name = "test_statue"
for c in statue.users_collection:
    c.objects.unlink(statue)
world_export.collection("Models").objects.link(statue)

bpy.ops.mesh.primitive_cube_add(size=1.0, location=(134.0, -120.0, 12.0))
block = ctx.active_object
block.name = "block_test"
block.scale = (2.0, 1.0, 1.0)
for c in block.users_collection:
    c.objects.unlink(block)
world_export.collection("NavBlocks").objects.link(block)

# Paint a dirt clearing (R = path layer) around (100, 100) on the splat layer.
terrain = world_export.objects_in("Terrain")[0]
splat = terrain.data.color_attributes.get(world_export.SPLAT)
assert splat is not None, "splat layer not imported"
for v in terrain.data.vertices:
    if (v.co.x - 100) ** 2 + (v.co.y + 100) ** 2 <= 9:
        c = list(splat.data[v.index].color)
        c[0] = 1.0
        splat.data[v.index].color = c

size = ctx.scene.thornwick_size
props, blocks, models, misses = world_export.export_manifest(ctx, dst, assets, size, 0.0)
print(json.dumps({"props": props, "blocks": blocks, "models": models, "misses": misses, "size": size}))
assert misses == 0, "%d height samples missed the terrain" % misses
assert os.path.exists(os.path.join(assets, "test_statue.glb")), "model GLB not written"
print("ADDON_OK")
