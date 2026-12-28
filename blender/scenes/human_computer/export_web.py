"""把人列計算機場景匯出給 three.js（web/public/scenes/human_computer/）。

用法（先以 build.py 建好 renders/human_computer.blend）：
  blender --background renders/human_computer.blend --python blender/scenes/human_computer/export_web.py
輸出：
  soldier.glb   SoldierBody_L0/L1、SoldierArmW_L0/L1、SoldierArmB_L0/L1（靜止姿勢、無材質；頂點屬性 _part、_seg）
  platform.glb  觀陣台城樓與台上人物（tower.py；每種材質一個網格。照片貼圖＋Multiply 加色匯出成 baseColorFactor，
                人物與青銅以頂點顏色 COLOR_0 上色，皆由 glTF 匯出器原樣輸出）
  meta.json     方陣尺寸、配色表、舉旗動作參數、太陽方向、鏡頭預設位置（three.js 座標）
"""

import json
import sys
import time
from pathlib import Path

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build as hc  # noqa: E402  共用常數（build 會把 blender/ 加進 sys.path）
import extras  # noqa: E402  鼓樓尺寸
import tower  # noqa: E402
from common.paths import web_scene_dir  # noqa: E402
from common.web import C, copy_textures, to3  # noqa: E402

OUT = web_scene_dir("human_computer")


def select(pred):
    for o in bpy.data.objects:
        o.select_set(pred(o))


def export_soldier():
    parts = bpy.data.collections["SoldierParts"]
    parts.hide_viewport = False  # 隱藏的物件不會被選取
    select(lambda o: o.name in parts.objects)
    path = OUT / "soldier.glb"
    bpy.ops.export_scene.gltf(filepath=str(path), use_selection=True, export_animations=False,
                              export_materials="NONE", export_attributes=True, export_yup=True)
    tris = {}
    for o in parts.objects:
        o.data.calc_loop_triangles()
        tris[o.name] = len(o.data.loop_triangles)
    print(f"=== soldier.glb {path.stat().st_size / 1e3:.0f} kB, triangles {tris} ===")


def export_platform():
    select(lambda o: o.name.startswith("Platform") and o.name != "PreviewFormation")
    t0 = time.time()
    path = OUT / "platform.glb"
    bpy.ops.export_scene.gltf(filepath=str(path), use_selection=True, export_animations=False,
                              export_apply=True, export_materials="EXPORT", export_image_format="JPEG",
                              export_yup=True)
    print(f"=== platform.glb {path.stat().st_size / 1e6:.1f} MB ({time.time() - t0:.1f} s) ===")


def export_meta():
    cams = {}
    for o in bpy.data.objects:
        if o.type == "CAMERA":
            q = (C @ o.matrix_world.to_3x3()).to_quaternion()
            cams[o.name] = {"pos": to3(o.matrix_world.translation), "quat": [round(x, 5) for x in (q.x, q.y, q.z, q.w)],
                            "lens": o.data.lens}
    meta = {
        "spacing": hc.SPACING, "n_side": hc.N_SIDE, "half": hc.HALF, "module": hc.MODULE, "aisle": hc.AISLE,
        "platform": hc.PLATFORM,
        # 建築的地面與各層台面高度（three.js y，公尺）：網頁端風化（weathering.js）以「離下方台面多高」畫牆腳髒污、
        # 以「離上方台緣多遠」畫雨痕
        "levels": {"platform": [0.0] + [t[3] for t in tower.TIERS] + [tower.TOP + tower.HALL_BASE],
                   "clock": [0.0, extras.FLOOR]},
        "palette": {str(k): {"color": c, "rough": r} for k, (c, r) in hc.PALETTE.items()},
        "tunics": hc.TUNICS,
        "arm": {"shoulder": [hc.SHOULDER_X, hc.SHOULDER_Z], "hand": list(hc.HAND), "raise": hc.ARM_RAISE,
                "pole_tilt": hc.POLE_TILT, "furl": hc.FURL, "flag": hc.FLAG},
        "sun": {"dir": to3(hc.sun_dir()), "light": hc.SUN_LIGHT, "sky": hc.SKY_STRENGTH, "color": [1.0, 0.9, 0.78]},
        "sensor_width_mm": 36.0,
        "cameras": cams,
    }
    (OUT / "meta.json").write_text(json.dumps(meta, indent=1))
    print(f"=== meta.json: cameras {list(cams)} ===")


def main():
    export_soldier()
    export_platform()
    export_meta()
    copy_textures()


if __name__ == "__main__":
    main()
