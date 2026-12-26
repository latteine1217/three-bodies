"""匯出給 three.js（web/）的共用工具。座標一律轉成 three.js（Y 向上）：Blender (x, y, z) → (x, z, -y)。"""

import shutil

import bpy
import numpy as np
from mathutils import Matrix

from common.paths import TEX, WEB_PUBLIC

C = Matrix(((1, 0, 0), (0, 0, 1), (0, -1, 0)))  # Blender → three.js 座標旋轉


def to3(v):
    return [round(float(v[0]), 4), round(float(v[2]), 4), round(float(-v[1]), 4)]


def export_instances(parent_name, out_dir, stem, obj_prefix):
    """把某物件的 Geometry Nodes 實例匯出成 <stem>.glb（每種網格一個物件 <obj_prefix><k>）＋ <stem>.bin
    （各實例 4x4 變換，float32、column-major、three.js 座標，依網格排序）。GN 實例不會被 glTF 匯出器輸出，
    故從 depsgraph 取出。回傳各網格的實例數。"""
    dg = bpy.context.evaluated_depsgraph_get()
    C4 = C.to_4x4()
    C4i = C4.inverted()
    meshes, mats = {}, {}
    for inst in dg.object_instances:
        if not (inst.is_instance and inst.parent and inst.parent.name == parent_name):
            continue
        key = inst.object.data.as_pointer()
        if key not in meshes:
            meshes[key] = inst.object.data.copy()  # 迭代器內才有效，離開迴圈即失效
            mats[key] = []
        m = C4 @ inst.matrix_world @ C4i
        mats[key].append([m[r][c] for c in range(4) for r in range(4)])
    objs, counts, buf = [], [], []
    for k, key in enumerate(meshes):
        o = bpy.data.objects.new(f"{obj_prefix}{k}", meshes[key])
        bpy.context.scene.collection.objects.link(o)
        objs.append(o)
        counts.append(len(mats[key]))
        buf.extend(mats[key])
    np.asarray(buf, dtype="<f4").tofile(out_dir / f"{stem}.bin")
    for o in bpy.data.objects:
        o.select_set(o in objs)
    bpy.ops.export_scene.gltf(filepath=str(out_dir / f"{stem}.glb"), use_selection=True, export_animations=False,
                              export_materials="NONE", export_yup=True)
    for o in objs:
        bpy.data.objects.remove(o)
    print(f"=== {stem}: {len(objs)} shapes, {sum(counts)} instances, per shape {counts} ===")
    return counts


def copy_textures():
    """assets/textures/ → web/public/common/textures/（各場景共用）。"""
    dst = WEB_PUBLIC / "common" / "textures"
    if dst.exists():
        shutil.rmtree(dst)  # 只刪本函式產生的複本；原始檔在 assets/textures/
    shutil.copytree(TEX, dst)
    print(f"=== textures copied: {sum(1 for _ in dst.rglob('*.jpg'))} files ===")
