# SPDX-License-Identifier: MIT
"""
Headless test of region level files (DESIGN.md §13.1):

  blender -b --factory-startup --python-exit-code 1 -P tools/blender/test_level.py -- \\
      IN.manifest.json BLEND_DIR LEVEL.blend OUT.manifest.json

Builds the level file, reopens it from disk, checks that the trees and rocks are
instances of collections linked (relative path) from props_village.blend rather than
copies, and exports the manifest again for tools/pipeline/verify-manifest.ts.
"""
import json
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import make_level  # noqa: E402
import world_export  # noqa: E402

argv = sys.argv[sys.argv.index("--") + 1:]
src, blend_dir, level, dst = argv

n_props, placed = make_level.make_level(src, blend_dir, level)
assert placed > 0, "no prop became a linked instance"

bpy.ops.wm.open_mainfile(filepath=os.path.abspath(level))
make_level.ensure_registered()
libs = {os.path.basename(bpy.path.abspath(lib.filepath)): lib for lib in bpy.data.libraries}
assert "props_village.blend" in libs, "props_village.blend is not linked: %r" % list(libs)
assert libs["props_village.blend"].filepath.startswith("//"), "library path is not relative"
linked = {c.name for c in bpy.data.collections if c.library is not None}
assert {"oak", "pine", "rock"} & linked, "asset collections not linked: %r" % linked
props = world_export.objects_in("Props")
assert len(props) == n_props, "props lost on reload"
inst = [o for o in props if o.instance_type == "COLLECTION" and o.instance_collection is not None]
assert len(inst) == placed, "instances lost on reload"
assert all(o.instance_collection.library is not None for o in inst), "an instance uses a local copy"
# The library resolves from disk: its collections have their objects, and the
# instances really evaluate (a broken library path would leave them empty).
assert all(len(o.instance_collection.all_objects) > 0 for o in inst), "linked collections are empty (library not found)"
dg = bpy.context.evaluated_depsgraph_get()
n_inst = sum(1 for i in dg.object_instances if i.is_instance)
assert n_inst >= placed, "only %d evaluated instances for %d props" % (n_inst, placed)
# No mesh data of the assets lives in the level file itself.
local_meshes = [m.name for m in bpy.data.meshes if m.library is None and m.name != "terrain"]
assert not local_meshes, "asset meshes copied into the level: %r" % local_meshes[:5]

size = bpy.context.scene.thornwick_size
props_n, blocks, models, misses = world_export.export_manifest(bpy.context, dst, os.path.join(os.path.dirname(dst), "models"), size, 0.0)
print(json.dumps({"level": level, "props": props_n, "instances": len(inst), "libraries": sorted(libs), "misses": misses}))
print("LEVEL_OK")
