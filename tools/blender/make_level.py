# SPDX-License-Identifier: MIT
"""
Region level files (DESIGN.md §13.1): a `region_<id>.blend` that *links* its assets from
the family files the asset factory writes (`props_village.blend`, `char_human.blend`).

  blender -b --factory-startup --python-exit-code 1 -P tools/blender/make_level.py -- \\
      REGION.manifest.json BLEND_DIR OUT.blend

It imports the manifest with the region add-on (terrain, props, markers) and turns
every prop whose kind is a family asset into an instance of that asset's collection,
linked (not copied) from the family file with a relative path. Editing an asset in its
family file updates every level that uses it. Export from the level file works as from
any region file: the instances are still the prop empties, with their `kind`.
"""
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import world_export  # noqa: E402

FAMILIES = {"props_village": ["oak", "pine", "rock"], "char_human": ["character_human", "character_skeleton"]}


def link_assets(blend_dir, wanted):
    """Link the wanted asset collections from the family files; name → collection."""
    out = {}
    for family, names in FAMILIES.items():
        need = [n for n in names if n in wanted]
        path = os.path.abspath(os.path.join(blend_dir, family + ".blend"))
        if not need or not os.path.exists(path):
            continue
        with bpy.data.libraries.load(path, link=True, relative=True) as (src, dst):
            dst.collections = [c for c in src.collections if c in need]
        for col in dst.collections:
            if col is not None:
                out[col.name] = col
    return out


def ensure_registered():
    try:
        world_export.register()
    except ValueError:
        pass  # already registered in this Blender session


def make_level(manifest, blend_dir, out_path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    ensure_registered()
    ctx = bpy.context
    # Give the file its place first, so the library paths below are relative to it.
    out_path = os.path.abspath(out_path)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=out_path)
    world_export.import_manifest(ctx, manifest)
    props = world_export.objects_in("Props")
    kinds = {world_export.prop_kind(o) for o in props}
    assets = link_assets(blend_dir, kinds)
    placed = 0
    for o in props:
        col = assets.get(world_export.prop_kind(o))
        if col is None:
            continue
        o.instance_type = "COLLECTION"
        o.instance_collection = col
        o.empty_display_size = 0.3
        placed += 1
    bpy.ops.wm.save_as_mainfile(filepath=out_path, relative_remap=True, compress=True)
    print("[level] wrote %s: %d props, %d linked instances from %s" % (out_path, len(props), placed, ", ".join(sorted(assets))))
    return len(props), placed


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:]
    make_level(argv[0], argv[1], argv[2])
