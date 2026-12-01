"""Export the assigned NEFAZ-5299-Surgut.blend with Blender's background runner."""

import sys
from collections import defaultdict
from math import radians
from pathlib import Path

import bpy


def collect(detailed):
    scene = bpy.context.scene
    depsgraph = bpy.context.evaluated_depsgraph_get()
    collections = [c for c in bpy.data.collections if c.name[:2] in {"01", "02", "03", "04", "05", "06", "07"}]
    meshes = []
    for collection in collections:
        for source in collection.objects:
            if source.type not in {"MESH", "CURVE", "FONT"} or "матрица 45" in source.name.lower():
                continue
            if not detailed and (collection.name.startswith("06") or source.type == "FONT"):
                continue
            if not detailed and source.name.startswith(("Гайка", "Винт", "Насечка", "Заклёпка", "Продольная канавка",
                                                        "Поперечная нарезка", "Вентиляционная выштамповка")):
                continue
            evaluated = source.evaluated_get(depsgraph)
            mesh = bpy.data.meshes.new_from_object(evaluated, depsgraph=depsgraph)
            mesh.transform(source.matrix_world)
            if not mesh.polygons:
                bpy.data.meshes.remove(mesh)
                continue
            obj = bpy.data.objects.new(source.name, mesh)
            scene.collection.objects.link(obj)
            meshes.append((source, obj, collection.name[:2]))
    return meshes


def style(material, source, mesh, detailed, materials):
    name = material.name
    if name.startswith("Стекло"):
        if name not in materials:
            materials[name] = material.copy()
        material = materials[name]
        tree = material.node_tree
        shader = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
        output = next(n for n in tree.nodes if n.type == "OUTPUT_MATERIAL")
        tree.links.new(shader.outputs[0], output.inputs["Surface"])
        if "боковое" in name or "лобовой" in name:
            trim = (0.09, 0.15, 0.17) if detailed else (0.045, 0.08, 0.10)
            shader.inputs["Base Color"].default_value = (*trim, 1)
            if detailed:
                shader.inputs["Alpha"].default_value = 0.64 if "боковое" in name else 0.48
                material.surface_render_method = "BLENDED"
            return "glazing", material
        return ("headlamp" if "Линза проекторной" in source.name else "lens"), material
    if name.startswith("Красные фонари"):
        return "taillamp", material
    if name.startswith("Янтарные") and source.name.startswith(("Задний рассеиватель", "Проектор", "Боковой янтарный")):
        side = sum(v.co.y for v in mesh.vertices)
        return ("indicator_right" if side > 0 else "indicator_left"), material
    if name.startswith("Белый свет"):
        return "headlamp", material
    if name.startswith("Светодиоды"):
        return "display", material
    return "body", material


def export(meshes, path, detailed):
    groups = defaultdict(list)
    materials = {}
    for source, obj, section in meshes:
        if len(obj.data.materials) != 1 or obj.data.materials[0] is None:
            groups[(obj.name, "", False)].append(obj)
            continue
        role, material = style(obj.data.materials[0], source, obj.data, detailed, materials)
        obj.data.materials[0] = material
        # Dissolve near-coplanar faces on the exterior without collapsing thin panels.
        planar = (not detailed and section in {"01", "02", "03", "07"}
                  and role in {"body", "glazing"}
                  and not source.name.startswith("Кольцо вентрешётки"))
        groups[(role, material.name, planar)].append(obj)

    bpy.ops.object.select_all(action="DESELECT")
    exported = []
    for (role, name, planar), group in groups.items():
        for obj in group:
            obj.select_set(True)
        obj = group[0]
        bpy.context.view_layer.objects.active = obj
        if len(group) > 1:
            bpy.ops.object.join()
        obj.name = f"{role} · {name}"
        if len(obj.data.polygons) > (2200 if detailed else 150):
            decimate = obj.modifiers.new("Viewport detail", "DECIMATE")
            if planar:
                decimate.decimate_type = "DISSOLVE"
                decimate.angle_limit = radians(5)
            else:
                decimate.ratio = 0.49 if detailed else (0.060 if role == "body" else 0.30)
            bpy.ops.object.modifier_apply(modifier=decimate.name)
        obj.select_set(False)
        exported.append(obj)

    # glTF conversion preserves X and maps Blender +Y to glTF -Z. The nose is -X.
    for obj in exported:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=str(path), export_format="GLB", use_selection=True,
                              export_apply=True, export_cameras=False, export_lights=False,
                              export_animations=False, export_texcoords=False, export_yup=True)


output = Path(sys.argv[sys.argv.index("--") + 1])
output.mkdir(parents=True, exist_ok=True)
for detailed, name in ((True, "nefaz-5299-detail.glb"), (False, "nefaz-5299-fleet.glb")):
    meshes = collect(detailed)
    export(meshes, output / name, detailed)
    for obj in list(bpy.context.selected_objects):
        bpy.data.objects.remove(obj, do_unlink=True)
