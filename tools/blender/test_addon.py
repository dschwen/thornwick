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

# DESIGN.md §13.1 conventions: custom-property markers on plain empties ...
def empty(name, loc, col="Props", **props):
    e = bpy.data.objects.new(name, None)
    e.location = loc
    for k, v in props.items():
        e[k] = v
    world_export.collection(col, create=True).objects.link(e)
    return e


empty("test_guard", (128.0, -118.0, 12.0), entity="creature.wolf")
empty("test_well_site", (126.0, -118.0, 12.0), site="test_site")
empty("test_coffer", (124.0, -118.0, 12.0), container="chest")
empty("test_door", (122.0, -118.0, 12.0), usable="door", **{"def": "gate"})
empty("test_torch", (120.0, -118.0, 14.5), light="torch")
walk = empty("test_walk", (134.0, -120.0, 12.0), nav="walk")
walk.empty_display_type = "CUBE"
walk.scale = (0.5, 0.5, 1.0)
# ... and the collections: a collision box, an interior with a roof over it, a LOD1 twin.
col_box = empty("test_wall", (110.0, -110.0, 13.0), col="COL")
col_box.empty_display_type = "CUBE"
col_box.scale = (3.0, 0.5, 1.0)
inside = empty("test_hall", (100.0, -130.0, 13.0), col="INTERIOR_VOLUME")
inside.empty_display_type = "CUBE"
inside.scale = (4.0, 3.0, 2.0)
bpy.ops.mesh.primitive_cone_add(radius1=4.5, depth=2.0, location=(100.0, -130.0, 16.0))
roof = ctx.active_object
roof.name = "test_roof"
for c in roof.users_collection:
    c.objects.unlink(roof)
world_export.collection("ROOF", create=True).objects.link(roof)
bpy.ops.mesh.primitive_cylinder_add(vertices=6, radius=0.6, depth=2.5, location=(0.0, 0.0, 0.0))
low = ctx.active_object
low.name = "test_statue_lod1"
for c in low.users_collection:
    c.objects.unlink(low)
world_export.collection("LOD1", create=True).objects.link(low)

size = ctx.scene.thornwick_size
props, blocks, models, misses = world_export.export_manifest(ctx, dst, assets, size, 0.0)
print(json.dumps({"props": props, "blocks": blocks, "models": models, "misses": misses, "size": size}))
assert misses == 0, "%d height samples missed the terrain" % misses
assert os.path.exists(os.path.join(assets, "test_statue.glb")), "model GLB not written"
assert os.path.exists(os.path.join(assets, "test_statue.lod1.glb")), "LOD1 GLB not written"
assert os.path.exists(os.path.join(assets, "test_roof.glb")), "roof GLB not written"
with open(dst, encoding="utf-8") as f:
    first = json.load(f)

# Import the export into an empty scene and export again: markers and collections survive.
bpy.ops.wm.read_factory_settings(use_empty=True)
world_export.unregister()
world_export.register()
ctx = bpy.context
world_export.import_manifest(ctx, dst)
again = dst.replace(".json", ".again.json")
world_export.export_manifest(ctx, again, "", size, 0.0)
with open(again, encoding="utf-8") as f:
    second = json.load(f)
for key in ("entities", "sites", "usables", "lights", "navWalk", "colliders", "interiors", "navBlocks"):
    norm = lambda xs: sorted(json.dumps(x, sort_keys=True) for x in xs)  # noqa: E731
    a_, b_ = first[key], second[key]
    if key in ("entities", "usables"):
        a_ = [{k: v for k, v in x.items() if k != "name"} for x in a_]
        b_ = [{k: v for k, v in x.items() if k != "name"} for x in b_]
    assert norm(a_) == norm(b_), "%s changed on re-import: %s vs %s" % (key, a_, b_)
layers = {m["file"]: m.get("layer") for m in second["models"]}
assert layers.get("test_roof.glb") == "roof", "roof layer lost on re-import: %s" % layers
print("ADDON_OK")
