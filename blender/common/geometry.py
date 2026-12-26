"""以公尺建模的幾何小工具：方塊（真實尺寸＋倒角）與依法線主軸投影的 UV。"""

import bmesh
import bpy
from mathutils import Matrix, Vector


def uv_box(obj, offset=(0.0, 0.0, 0.0)):
    """每個面依法線主軸投影成 UV（單位公尺，垂直面以 Z 為 v，石材層理保持水平）。
    offset 加上物件位置，讓相鄰石塊的紋理不重複。"""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    uv = bm.loops.layers.uv.verify()
    off = Vector(offset)
    for f in bm.faces:
        ax = max(range(3), key=lambda i: abs(f.normal[i]))
        a, b = [i for i in range(3) if i != ax]
        for lp in f.loops:
            co = lp.vert.co + off
            lp[uv].uv = (co[a], co[b])
    bm.to_mesh(obj.data)
    bm.free()


def box(name, size, loc, mat, parent=None, bevel=0.0):
    """以公尺建模的方塊（網格本身縮放，物件 scale 保持 1，紋理與倒角才是真實尺寸）。"""
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc)
    o = bpy.context.object
    o.name = name
    o.data.transform(Matrix.Diagonal((*size, 1.0)))
    uv_box(o, loc)
    o.data.materials.append(mat)
    if bevel:  # 真實石材沒有零厚度的銳角；倒角讓邊緣接到高光
        mod = o.modifiers.new("Bevel", "BEVEL")
        mod.width, mod.segments = bevel, 2
    if parent:
        o.parent = parent
    return o
