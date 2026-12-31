# SPDX-License-Identifier: MIT
"""
Thornwick region tools for Blender (DESIGN.md §13).

Install: Edit → Preferences → Add-ons → Install… → pick this file, enable
"Thornwick Region Tools". The panel lives in the 3D viewport sidebar (N) → Thornwick.

Scene layout (collections):
  Terrain    – one or more meshes; heights are ray-cast on a 1 m grid
  Props      – objects or empties; custom property `kind` (else the name before the
               first '.'), optional `radius` (nav-blocking circle, metres)
  NavBlocks  – any objects; their world-space bounding boxes become blocked rects
  Models     – unique set pieces, each exported as assets/<name>.glb and placed

DESIGN.md §13.1 conventions, also honoured:
  LOD0       – set pieces like Models; LOD1 holds hand-made low-detail twins named
               `<name>_lod1` (exported as <name>.lod1.glb, used past the LOD distance)
  ROOF, FLOOR_1, FLOOR_2…
             – set pieces that hide while the party stands in an INTERIOR_VOLUME under them
  INTERIOR_VOLUME – boxes: the inside of buildings
  COL        – simple collision boxes: block nav and line of sight, keep the camera out
  NAV_BLOCK  – same as NavBlocks
  Custom properties on any object (markers; the object itself is not exported):
    entity = "npc.edda_miller" | "creature.wolf" | "item.rope"   spawn from content defs
    site = "forge"                  named site (schedules, scripts)
    usable = "door" | "bed" | "lever" …, container = "chest_small"   usable objects
    light = "torch" | "lantern" | "brazier" | "candle" | "crystal"
    nav = "block" | "walk" | "door"  bounding box blocks / forces walkable / is a door
  `def` overrides a usable's model def; `always` keeps a light lit by day.

Coordinates: game X = Blender X, game Y (up) = Blender Z, game Z = −Blender Y — the
same mapping the glTF exporter uses, so a region spans X ∈ [0, size], Y ∈ [−size, 0].

Export writes <region>.manifest.json (packages/content/regions/) and the Models GLBs
(assets/, optimized afterwards by `npm run pipeline`). Import loads a manifest — e.g.
one baked by `npm run export-region -- oljaer` — back into the scene for editing.
"""

bl_info = {
    "name": "Thornwick Region Tools",
    "author": "Thornwick contributors",
    "version": (1, 0, 0),
    "blender": (4, 2, 0),
    "location": "View3D → Sidebar → Thornwick",
    "description": "Export/import region manifests (heightfield, props, nav blocks, models)",
    "category": "Import-Export",
}

import base64
import json
import math
import os
import struct

import bpy
from bpy.props import FloatProperty, IntProperty, StringProperty
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

MANIFEST_VERSION = 1
COLLECTIONS = ("Terrain", "Props", "NavBlocks", "Models")
#: DESIGN.md §13.1 collection names (created by "Create Collections" too).
DESIGN_COLLECTIONS = ("LOD0", "LOD1", "COL", "NAV_BLOCK", "ROOF", "FLOOR_1", "INTERIOR_VOLUME")
MARKER_KEYS = ("entity", "site", "usable", "container", "light", "nav")
EPS = 1e-4
RAY_NUDGES = ((0, 0), (-EPS, 0), (EPS, 0), (0, -EPS), (0, EPS), (-EPS, -EPS), (-EPS, EPS), (EPS, -EPS), (EPS, EPS))


# --------------------------------------------------------------------------- helpers

def to_game(v):
    """Blender world position → (x, y, z) in game space."""
    return (v.x, v.z, -v.y)


def yaw_of(obj):
    return obj.matrix_world.to_euler("XYZ").z


def collection(name, create=False):
    col = bpy.data.collections.get(name)
    if col is None and create:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


def objects_in(name):
    col = collection(name)
    return list(col.all_objects) if col else []


SPLAT = "Splat"


def terrain_bvh(depsgraph):
    """One BVH over every evaluated terrain mesh, in world space, plus per-vertex
    splat weights (None for meshes without a Splat colour attribute)."""
    verts, polys, splat = [], [], []
    painted = False
    for obj in objects_in("Terrain"):
        if obj.type != "MESH":
            continue
        ev = obj.evaluated_get(depsgraph)
        mesh = ev.to_mesh()
        base = len(verts)
        mw = obj.matrix_world
        verts.extend(mw @ v.co for v in mesh.vertices)
        polys.extend([base + i for i in p.vertices] for p in mesh.polygons)
        attr = mesh.color_attributes.get(SPLAT)
        if attr is not None and attr.domain == "POINT":
            painted = True
            splat.extend(tuple(d.color) for d in attr.data)
        else:
            splat.extend([None] * len(mesh.vertices))
        ev.to_mesh_clear()
    if not polys:
        return None, None
    return BVHTree.FromPolygons(verts, polys), ((verts, polys, splat) if painted else None)


def splat_at(paint, hit, face):
    """Inverse-distance blend of the hit polygon's vertex weights → 4 bytes."""
    verts, polys, splat = paint
    acc = [0.0, 0.0, 0.0, 0.0]
    wsum = 0.0
    for vi in polys[face]:
        c = splat[vi]
        if c is None:
            continue
        w = 1.0 / max((verts[vi] - hit).length, 1e-4) ** 2
        wsum += w
        for k in range(4):
            acc[k] += c[k] * w
    if wsum == 0:
        return (0, 0, 0, 0)
    return tuple(int(round(min(1.0, max(0.0, a / wsum)) * 255)) for a in acc)


def encode_heights(values):
    return base64.b64encode(struct.pack("<%df" % len(values), *values)).decode("ascii")


def decode_heights(b64, count):
    return list(struct.unpack("<%df" % count, base64.b64decode(b64)))


def prop_kind(obj):
    return str(obj.get("kind") or obj.name.split(".")[0])


def is_marker(obj):
    return any(k in obj for k in MARKER_KEYS)


def box_of(obj):
    """World-space bounding box → game-space centre and half extents (x, y, z)."""
    if obj.type == "EMPTY":
        # Empties have an all-zero bound_box: use their display cube (±display size).
        d = obj.empty_display_size
        local = [(sx * d, sy * d, sz * d) for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
    else:
        local = obj.bound_box
    corners = [obj.matrix_world @ Vector(c) for c in local]
    xs = [c.x for c in corners]
    ys = [c.z for c in corners]
    zs = [-c.y for c in corners]
    r3 = lambda v: round(v, 3)  # noqa: E731
    return {
        "x": r3((min(xs) + max(xs)) / 2), "y": r3((min(ys) + max(ys)) / 2), "z": r3((min(zs) + max(zs)) / 2),
        "hx": r3((max(xs) - min(xs)) / 2), "hy": r3((max(ys) - min(ys)) / 2), "hz": r3((max(zs) - min(zs)) / 2),
    }


def rect_of(obj):
    b = box_of(obj)
    return {"x": b["x"], "z": b["z"], "hx": b["hx"], "hz": b["hz"]}


def model_layers():
    """(collection name, layer, floor) for every set-piece collection in the scene."""
    out = [("Models", None, None), ("LOD0", None, None), ("ROOF", "roof", None)]
    for col in bpy.data.collections:
        if col.name.startswith("FLOOR_") and col.name[6:].isdigit():
            out.append((col.name, "floor", int(col.name[6:])))
    return out


def export_markers(context):
    """Custom-property markers on any object (DESIGN.md §13.1)."""
    entities, sites, usables, lights, blocks, walk = [], [], [], [], [], []
    for obj in context.scene.objects:
        if not is_marker(obj):
            continue
        gx, gy, gz = to_game(obj.matrix_world.translation)
        at = {"x": round(gx, 3), "z": round(gz, 3)}
        yaw = round(yaw_of(obj), 4)
        name = obj.name
        if "entity" in obj:
            entities.append({"name": name, "def": str(obj["entity"]), **at, "yaw": yaw})
        if "site" in obj:
            sites.append({"id": str(obj["site"]), **at})
        nav = str(obj.get("nav", ""))
        if "container" in obj:
            usables.append({"name": name, "usable": "chest", "def": str(obj["container"]), **at, "yaw": yaw})
        elif "usable" in obj or nav == "door":
            kind = str(obj.get("usable", "door"))
            usables.append({"name": name, "usable": kind, "def": str(obj.get("def", kind)), **at, "yaw": yaw})
        if "light" in obj:
            lights.append({"kind": str(obj["light"]), "x": at["x"], "y": round(gy, 3), "z": at["z"], "always": bool(obj.get("always", False))})
        if nav == "block":
            blocks.append(rect_of(obj))
        elif nav == "walk":
            walk.append(rect_of(obj))
    return entities, sites, usables, lights, blocks, walk


# --------------------------------------------------------------------------- export

def export_manifest(context, path, assets_dir, size, base_height):
    context.view_layer.update()  # world matrices of objects made by script
    depsgraph = context.evaluated_depsgraph_get()
    bvh, paint = terrain_bvh(depsgraph)
    res = size + 1
    heights = []
    splat = bytearray() if paint else None
    misses = 0
    top = 10000.0
    for z in range(res):
        for x in range(res):
            if bvh is None:
                heights.append(base_height)
                continue
            face = None
            # Game (x, z) → Blender (x, −z); cast straight down. Samples on the outer
            # boundary can slip past the mesh edge, so retry nudged inwards.
            hit = None
            for ox, oy in RAY_NUDGES:
                hit, _n, face, _d = bvh.ray_cast(Vector((x + ox, -z + oy, top)), Vector((0, 0, -1)))
                if hit is not None:
                    break
            if hit is None:
                misses += 1
                heights.append(base_height)
            else:
                heights.append(hit.z)
            if splat is not None:
                splat.extend(splat_at(paint, hit, face) if hit is not None else (0, 0, 0, 0))

    props = []
    for obj in objects_in("Props"):
        if is_marker(obj) and "kind" not in obj:
            continue
        gx, _gy, gz = to_game(obj.matrix_world.translation)
        s = obj.matrix_world.to_scale()
        p = {"kind": prop_kind(obj), "x": round(gx, 3), "z": round(gz, 3), "yaw": round(yaw_of(obj), 4), "scale": round((s.x + s.y + s.z) / 3, 4)}
        if "radius" in obj:
            p["radius"] = float(obj["radius"])
        props.append(p)

    nav_blocks = [rect_of(obj) for obj in objects_in("NavBlocks") + objects_in("NAV_BLOCK")]
    entities, sites, usables, lights, marker_blocks, nav_walk = export_markers(context)
    nav_blocks += marker_blocks
    colliders = [box_of(obj) for obj in objects_in("COL")]
    interiors = []
    for obj in objects_in("INTERIOR_VOLUME"):
        b = box_of(obj)
        interiors.append({"x": b["x"], "z": b["z"], "hx": b["hx"], "hz": b["hz"], "y0": round(b["y"] - b["hy"], 3), "y1": round(b["y"] + b["hy"], 3)})

    models = []
    if assets_dir:
        os.makedirs(assets_dir, exist_ok=True)
    lod1 = {}
    for obj in objects_in("LOD1"):
        base = obj.name[:-5] if obj.name.endswith(("_lod1", ".lod1")) else None
        if base and (obj.parent is None or obj.parent.name not in collection("LOD1").all_objects):
            lod1[bpy.path.clean_name(base)] = obj
    seen = set()
    for col_name, layer, floor in model_layers():
        col = collection(col_name)
        for obj in objects_in(col_name):
            if obj.name in seen or is_marker(obj):
                continue
            if obj.parent is not None and obj.parent.name in col.all_objects:
                continue  # exported with its root
            seen.add(obj.name)
            name = bpy.path.clean_name(obj.name)
            gx, gy, gz = to_game(obj.matrix_world.translation)
            s = obj.matrix_world.to_scale()
            md = {"file": name + ".glb", "x": round(gx, 3), "y": round(gy, 3), "z": round(gz, 3), "yaw": round(yaw_of(obj), 4), "scale": round(s.x, 4)}
            if layer:
                md["layer"] = layer
            if floor is not None:
                md["floor"] = floor
            if name in lod1:
                md["lod1"] = name + ".lod1.glb"
            models.append(md)
            if assets_dir:
                export_model(context, obj, os.path.join(assets_dir, name + ".glb"))
                if name in lod1:
                    export_model(context, lod1[name], os.path.join(assets_dir, name + ".lod1.glb"))

    manifest = {
        "version": MANIFEST_VERSION,
        "size": size,
        "heights": encode_heights(heights),
        "props": props,
        "navBlocks": nav_blocks,
        "models": models,
        "entities": entities,
        "sites": sites,
        "usables": usables,
        "lights": lights,
        "navWalk": nav_walk,
        "colliders": colliders,
        "interiors": interiors,
    }
    if splat is not None:
        manifest["splat"] = base64.b64encode(bytes(splat)).decode("ascii")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, separators=(",", ":"))
    return len(props), len(nav_blocks), len(models), misses


def export_model(context, obj, path):
    """Export one object hierarchy at the origin (placement lives in the manifest; a
    LOD1 twin is exported at the origin too, so it lines up with its LOD0 anywhere)."""
    saved = obj.matrix_world.copy()
    prev_sel = [o for o in context.selected_objects]
    prev_active = context.view_layer.objects.active
    try:
        obj.matrix_world = Matrix.Identity(4)
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        for child in obj.children_recursive:
            child.select_set(True)
        context.view_layer.objects.active = obj
        bpy.ops.export_scene.gltf(
            filepath=path, export_format="GLB", use_selection=True, export_apply=True,
            export_yup=True, export_texcoords=True, export_normals=True, export_materials="EXPORT",
        )
    finally:
        obj.matrix_world = saved
        bpy.ops.object.select_all(action="DESELECT")
        for o in prev_sel:
            o.select_set(True)
        context.view_layer.objects.active = prev_active


# --------------------------------------------------------------------------- import

def import_manifest(context, path):
    with open(path, encoding="utf-8") as f:
        m = json.load(f)
    if m.get("version") != MANIFEST_VERSION:
        raise ValueError("Unsupported manifest version %r" % m.get("version"))
    size = int(m["size"])
    res = size + 1
    heights = decode_heights(m["heights"], res * res)

    verts = [(x, -z, heights[z * res + x]) for z in range(res) for x in range(res)]
    faces = []
    for z in range(size):
        for x in range(size):
            a = z * res + x
            faces.append((a, a + 1, a + res + 1, a + res))
    mesh = bpy.data.meshes.new("terrain")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    terrain = bpy.data.objects.new("terrain", mesh)
    collection("Terrain", create=True).objects.link(terrain)
    if m.get("splat"):
        # Painted ground layers as a float colour attribute (no sRGB round trip):
        # R = dirt path, G = sand, B = rock, A = snow. Paint it in Vertex Paint mode.
        raw = base64.b64decode(m["splat"])
        if len(raw) != res * res * 4:
            raise ValueError("splat has %d bytes, expected %d" % (len(raw), res * res * 4))
        attr = mesh.color_attributes.new(SPLAT, "FLOAT_COLOR", "POINT")
        flat = [b / 255.0 for b in raw]
        attr.data.foreach_set("color", flat)
        mesh.color_attributes.active_color = attr

    props_col = collection("Props", create=True)
    for p in m.get("props", []):
        e = bpy.data.objects.new(p["kind"], None)
        e.empty_display_type = "CONE" if p["kind"].startswith("tree") or p["kind"] in ("pine", "oak", "birch") else "SPHERE"
        e.empty_display_size = 0.6 * p.get("scale", 1)
        x, z = p["x"], p["z"]
        hx, hz = min(max(int(round(x)), 0), size), min(max(int(round(z)), 0), size)
        e.location = (x, -z, heights[hz * res + hx])
        e.rotation_euler = (0, 0, p.get("yaw", 0))
        e.scale = (p.get("scale", 1),) * 3
        e["kind"] = p["kind"]
        if "radius" in p:
            e["radius"] = p["radius"]
        props_col.objects.link(e)

    nav_col = collection("NavBlocks", create=True)
    for i, r in enumerate(m.get("navBlocks", [])):
        e = bpy.data.objects.new("block.%03d" % i, None)
        e.empty_display_type = "CUBE"
        e.location = (r["x"], -r["z"], 0)
        e.scale = (r["hx"], r["hz"], 1)
        nav_col.objects.link(e)

    collection("Models", create=True)
    for md in m.get("models", []):
        layer = md.get("layer")
        col_name = "ROOF" if layer == "roof" else ("FLOOR_%d" % md.get("floor", 1)) if layer == "floor" else "Models"
        e = bpy.data.objects.new(os.path.splitext(md["file"])[0], None)
        e.empty_display_type = "ARROWS"
        e.location = (md["x"], -md["z"], md["y"])
        e.rotation_euler = (0, 0, md.get("yaw", 0))
        e.scale = (md.get("scale", 1),) * 3
        collection(col_name, create=True).objects.link(e)

    # §13.1 markers come back as empties carrying their custom properties.
    markers = collection("Markers", create=True)

    def marker(name, x, z, y=None, yaw=0.0, display="PLAIN_AXES"):
        e = bpy.data.objects.new(name, None)
        e.empty_display_type = display
        hx, hz = min(max(int(round(x)), 0), size), min(max(int(round(z)), 0), size)
        e.location = (x, -z, heights[hz * res + hx] if y is None else y)
        e.rotation_euler = (0, 0, yaw)
        markers.objects.link(e)
        return e

    for en in m.get("entities", []):
        marker(en["name"], en["x"], en["z"], yaw=en.get("yaw", 0), display="SINGLE_ARROW")["entity"] = en["def"]
    for st in m.get("sites", []):
        marker("site_" + st["id"], st["x"], st["z"], display="CIRCLE")["site"] = st["id"]
    for u in m.get("usables", []):
        e = marker(u["name"], u["x"], u["z"], yaw=u.get("yaw", 0), display="CUBE")
        if u["usable"] == "chest" and u["def"] != "chest":
            e["container"] = u["def"]
        else:
            e["usable"] = u["usable"]
            if u["def"] != u["usable"]:
                e["def"] = u["def"]
    for i, li in enumerate(m.get("lights", [])):
        e = marker("light.%03d" % i, li["x"], li["z"], y=li["y"], display="SPHERE")
        e["light"] = li["kind"]
        if li.get("always"):
            e["always"] = True
    for i, w in enumerate(m.get("navWalk", [])):
        e = marker("walk.%03d" % i, w["x"], w["z"], y=0, display="CUBE")
        e.scale = (w["hx"], w["hz"], 1)
        e["nav"] = "walk"

    def box(col_name, name, b, y0=None, y1=None):
        e = bpy.data.objects.new(name, None)
        e.empty_display_type = "CUBE"
        cy = b["y"] if y0 is None else (y0 + y1) / 2
        hy = b["hy"] if y0 is None else (y1 - y0) / 2
        e.location = (b["x"], -b["z"], cy)
        e.scale = (b["hx"], b["hz"], hy)
        collection(col_name, create=True).objects.link(e)

    for i, c in enumerate(m.get("colliders", [])):
        box("COL", "col.%03d" % i, c)
    for i, v in enumerate(m.get("interiors", [])):
        box("INTERIOR_VOLUME", "interior.%03d" % i, v, v["y0"], v["y1"])
    context.scene.thornwick_size = size
    return len(m.get("props", []))


# --------------------------------------------------------------------------- operators / UI

class THORNWICK_OT_setup(bpy.types.Operator):
    bl_idname = "thornwick.setup"
    bl_label = "Create Collections"
    bl_description = "Create the Terrain / Props / NavBlocks / Models collections"

    def execute(self, context):
        for name in COLLECTIONS + DESIGN_COLLECTIONS:
            collection(name, create=True)
        return {"FINISHED"}


class THORNWICK_OT_export(bpy.types.Operator):
    bl_idname = "thornwick.export"
    bl_label = "Export Region Manifest"
    bl_description = "Write <region>.manifest.json and model GLBs"

    def execute(self, context):
        sc = context.scene
        out_dir = bpy.path.abspath(sc.thornwick_content_dir)
        if not out_dir:
            self.report({"ERROR"}, "Set the content regions directory first")
            return {"CANCELLED"}
        os.makedirs(out_dir, exist_ok=True)
        path = os.path.join(out_dir, sc.thornwick_region + ".manifest.json")
        assets = bpy.path.abspath(sc.thornwick_assets_dir) if sc.thornwick_assets_dir else ""
        n_props, n_blocks, n_models, misses = export_manifest(context, path, assets, sc.thornwick_size, sc.thornwick_base_height)
        msg = "Exported %s: %d props, %d nav blocks, %d models" % (os.path.basename(path), n_props, n_blocks, n_models)
        if misses:
            msg += " (%d height samples missed the terrain)" % misses
        self.report({"WARNING" if misses else "INFO"}, msg)
        return {"FINISHED"}


class THORNWICK_OT_import(bpy.types.Operator):
    bl_idname = "thornwick.import"
    bl_label = "Import Region Manifest"
    bl_description = "Load a manifest (e.g. from `npm run export-region`) into the scene"

    filepath: StringProperty(subtype="FILE_PATH")
    filter_glob: StringProperty(default="*.manifest.json", options={"HIDDEN"})

    def invoke(self, context, _event):
        context.window_manager.fileselect_add(self)
        return {"RUNNING_MODAL"}

    def execute(self, context):
        try:
            n = import_manifest(context, self.filepath)
        except (OSError, ValueError, KeyError) as err:
            self.report({"ERROR"}, str(err))
            return {"CANCELLED"}
        base = os.path.basename(self.filepath)
        context.scene.thornwick_region = base.split(".")[0]
        self.report({"INFO"}, "Imported %s (%d props)" % (base, n))
        return {"FINISHED"}


class THORNWICK_PT_panel(bpy.types.Panel):
    bl_label = "Thornwick Region"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Thornwick"

    def draw(self, context):
        sc = context.scene
        col = self.layout.column(align=True)
        col.prop(sc, "thornwick_region")
        col.prop(sc, "thornwick_size")
        col.prop(sc, "thornwick_base_height")
        col.prop(sc, "thornwick_content_dir")
        col.prop(sc, "thornwick_assets_dir")
        self.layout.operator(THORNWICK_OT_setup.bl_idname, icon="OUTLINER_COLLECTION")
        self.layout.operator(THORNWICK_OT_import.bl_idname, icon="IMPORT")
        self.layout.operator(THORNWICK_OT_export.bl_idname, icon="EXPORT")
        box = self.layout.box()
        for name in COLLECTIONS:
            box.label(text="%s: %d" % (name, len(objects_in(name))))


CLASSES = (THORNWICK_OT_setup, THORNWICK_OT_export, THORNWICK_OT_import, THORNWICK_PT_panel)


def register():
    S = bpy.types.Scene
    S.thornwick_region = StringProperty(name="Region id", default="oljaer")
    S.thornwick_size = IntProperty(name="Size (m)", default=256, min=16, max=2048)
    S.thornwick_base_height = FloatProperty(name="Fallback height", default=0.0)
    S.thornwick_content_dir = StringProperty(name="Regions dir", subtype="DIR_PATH", default="//../packages/content/regions/")
    S.thornwick_assets_dir = StringProperty(name="Models dir", subtype="DIR_PATH", default="//../assets/models/")
    for c in CLASSES:
        bpy.utils.register_class(c)


def unregister():
    for c in reversed(CLASSES):
        bpy.utils.unregister_class(c)
    S = bpy.types.Scene
    for k in ("thornwick_region", "thornwick_size", "thornwick_base_height", "thornwick_content_dir", "thornwick_assets_dir"):
        delattr(S, k)


if __name__ == "__main__":
    register()
