"""材質節點工具：數值小函式、動畫化節點輸入、NodeKit（以物件座標或 UV 公尺取樣的節點組合）。"""

import bpy
import numpy as np

from common.paths import TEX


def smoothstep(x, a, b):
    s = np.clip((x - a) / (b - a), 0, 1)
    return s * s * (3 - 2 * s)


def key_socket(sock, values):
    for f, v in enumerate(values, start=1):
        sock.default_value = float(v)
        sock.keyframe_insert("default_value", frame=f)


def link_math(nt, op, a, b):
    n = nt.nodes.new("ShaderNodeMath")
    n.operation = op
    for i, x in enumerate((a, b)):
        if isinstance(x, (int, float)):
            n.inputs[i].default_value = x
        else:
            nt.links.new(x, n.inputs[i])
    return n.outputs[0]


# ---------------------------------------------------------------- materials


class NodeKit:
    """材質節點的小工具：統一以物件座標（公尺）取樣。"""

    def __init__(self, nt):
        self.nt, self.N, self.L = nt, nt.nodes, nt.links
        self.coord = self.N.new("ShaderNodeTexCoord").outputs["Object"]

    def noise(self, scale, detail=8.0, rough=0.55, out="Fac"):
        n = self.N.new("ShaderNodeTexNoise")
        n.inputs["Scale"].default_value = scale
        n.inputs["Detail"].default_value = detail
        n.inputs["Roughness"].default_value = rough
        self.L.new(self.coord, n.inputs["Vector"])
        return n.outputs[out]

    def voronoi(self, scale, feature="F1", out="Distance"):
        n = self.N.new("ShaderNodeTexVoronoi")
        n.feature = feature
        n.inputs["Scale"].default_value = scale
        self.L.new(self.coord, n.inputs["Vector"])
        return n.outputs[out]

    def ramp(self, fac, stops):
        """stops: [(position, (r,g,b)), ...]"""
        r = self.N.new("ShaderNodeValToRGB")
        els = r.color_ramp.elements
        while len(els) < len(stops):
            els.new(0.5)
        for el, (pos, col) in zip(els, stops):
            el.position = pos
            el.color = (*col, 1)
        self.L.new(fac, r.inputs["Fac"])
        return r.outputs["Color"]

    def mix(self, fac, a, b, blend="MIX"):
        m = self.N.new("ShaderNodeMix")
        m.data_type = "RGBA"
        m.blend_type = blend
        for sock, v in (("Factor", fac), ("A", a), ("B", b)):
            if isinstance(v, (int, float)):
                m.inputs[sock].default_value = v
            elif isinstance(v, tuple):
                m.inputs[sock].default_value = (*v, 1)
            else:
                self.L.new(v, m.inputs[sock])
        return m.outputs["Result"]

    def add(self, *vals):
        acc = vals[0]
        for v in vals[1:]:
            acc = link_math(self.nt, "ADD", acc, v)
        return acc

    def mul(self, a, b):
        return link_math(self.nt, "MULTIPLY", a, b)

    def uv_tile(self, size, rot=0.0, offset=(0.0, 0.0)):
        """UV（公尺）→ 一張貼圖涵蓋 size 公尺；rot/offset 用於同一貼圖的第二次取樣，打散重複感。"""
        uv = self.N.new("ShaderNodeUVMap")
        uv.uv_map = "UVMap"
        m = self.N.new("ShaderNodeMapping")
        m.inputs["Scale"].default_value = (1 / size, 1 / size, 1)
        m.inputs["Rotation"].default_value = (0, 0, rot)
        m.inputs["Location"].default_value = (*offset, 0)
        self.L.new(uv.outputs["UV"], m.inputs["Vector"])
        return m.outputs["Vector"]

    def pbr(self, tex_id, vector, projection="FLAT", diff="diff"):
        """回傳 (color, roughness, normal 貼圖顏色) 三個輸出。diff 可換成同一組貼圖的顏色變體
        （例如 rough_wood_paint：去色、降對比的木紋，給上漆的木構件乘上漆色）。"""
        outs = []
        for kind, data in ((diff, False), ("rough", True), ("nor_gl", True)):
            img = bpy.data.images.load(str(TEX / tex_id / f"{tex_id}_{kind}_2k.jpg"), check_existing=True)
            if data:
                img.colorspace_settings.name = "Non-Color"
            n = self.N.new("ShaderNodeTexImage")
            n.image = img
            n.projection = projection
            n.projection_blend = 0.3
            self.L.new(vector, n.inputs["Vector"])
            outs.append(n.outputs["Color"])
        return outs

    def mixf(self, fac, a, b):
        m = self.N.new("ShaderNodeMix")
        m.data_type = "FLOAT"
        for sock, v in (("Factor", fac), ("A", a), ("B", b)):
            self.L.new(v, next(x for x in m.inputs if x.name == sock and x.enabled))
        return next(x for x in m.outputs if x.name == "Result" and x.enabled)

    def maprange(self, v, lo, hi):
        mr = self.N.new("ShaderNodeMapRange")
        mr.inputs["From Min"].default_value = lo
        mr.inputs["From Max"].default_value = hi
        self.L.new(v, mr.inputs["Value"])
        return mr.outputs[0]

    def normal_map(self, color, strength=1.0):
        nm = self.N.new("ShaderNodeNormalMap")
        nm.uv_map = "UVMap"
        nm.inputs["Strength"].default_value = strength
        self.L.new(color, nm.inputs["Color"])
        return nm.outputs["Normal"]
