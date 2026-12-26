"""把 Blender 多重散射天空（Sky Texture MULTIPLE_SCATTERING，與 build_pov.py 相同設定）預算成查找表，
供 three.js 重現同一個天空模型。

用法：blender --background --factory-startup --python blender/tools/export_sky_lut.py
輸出 web/public/sky_lut.bin（float16，形狀 [N_ELEV, H, W, 3]）與 sky_lut.json（維度與仰角取樣）。
每個切片：太陽仰角 e_k、方位固定朝 +Y，以 Cycles 等距長方投影全景相機（中心欄 = 太陽方位）算一張 W×H 的天空輻射亮度。
three.js 端對每顆太陽以（相對方位、視線仰角）在相鄰兩個仰角切片間雙線性＋線性內插。
仰角取樣：e_k = E_MIN + (π/2 - E_MIN)·(k/(N-1))^1.7，地平線附近較密（日出日落顏色變化最快）。
"""

import json
import math
import tempfile
from pathlib import Path

import bpy
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "web" / "public" / "common"
N_ELEV, W, H = 40, 128, 64
E_MIN = -0.2  # 與 build_world 的下限一致


def elevations():
    k = np.arange(N_ELEV) / (N_ELEV - 1)
    return E_MIN + (math.pi / 2 - E_MIN) * k**1.7


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 4
    scene.cycles.use_denoising = False
    scene.render.resolution_x, scene.render.resolution_y = W, H
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "OPEN_EXR"
    scene.render.image_settings.color_depth = "32"
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.exposure = 0.0

    world = bpy.data.worlds.new("SkyLUT")
    scene.world = world
    nt = world.node_tree
    nt.nodes.clear()
    sky = nt.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "MULTIPLE_SCATTERING"
    sky.sun_disc = False
    sky.sun_rotation = 0.0  # 太陽朝 +Y
    bg = nt.nodes.new("ShaderNodeBackground")
    nt.links.new(sky.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs[0], nt.nodes.new("ShaderNodeOutputWorld").inputs[0])

    cam_data = bpy.data.cameras.new("Pano")
    cam_data.type = "PANO"
    cam_data.panorama_type = "EQUIRECTANGULAR"
    cam = bpy.data.objects.new("Pano", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.rotation_euler = (math.pi / 2, 0, 0)  # 看向 +Y，影像中心欄 = 太陽方位

    lut = np.zeros((N_ELEV, H, W, 3), np.float32)
    tmp = Path(tempfile.mkdtemp())
    for k, e in enumerate(elevations()):
        sky.sun_elevation = float(e)
        scene.render.filepath = str(tmp / f"sky_{k:02d}.exr")
        bpy.ops.render.render(write_still=True)
        img = bpy.data.images.load(scene.render.filepath)
        px = np.asarray(img.pixels[:], np.float32).reshape(H, W, 4)  # 第 0 列 = 影像底部（仰角 -90°）
        lut[k] = px[..., :3]
        bpy.data.images.remove(img)
    lut.astype("<f2").tofile(OUT / "sky_lut.bin")
    meta = {"n_elev": N_ELEV, "width": W, "height": H, "e_min": E_MIN, "power": 1.7,
            "layout": "[elev][row: -90..+90 deg][col: azimuth rel. sun, center = sun][rgb] float16",
            "zenith_rgb_by_elev": [[round(float(c), 4) for c in lut[k, H - 1, W // 2]] for k in range(N_ELEV)]}
    (OUT / "sky_lut.json").write_text(json.dumps(meta))
    # 方位慣例檢查：太陽應落在中心欄（相對方位 0），背對太陽處較暗
    k45 = int(np.argmin(np.abs(elevations() - math.radians(30))))
    row = int((math.radians(30) / math.pi + 0.5) * H)
    print(f"=== sky LUT {lut.shape}, max {lut.max():.2f}; at sun elev 30 deg, row 30 deg: "
          f"center {lut[k45, row, W // 2].round(3)} vs edge {lut[k45, row, 0].round(3)} ===")


if __name__ == "__main__":
    main()
