"""把地面視角場景匯出給 three.js（web/）：幾何 glb、PBR 貼圖、逐幀時間軸。

用法（先以 build_pov.py 建好 renders/pov_<data>.blend）：
  blender --background renders/pov_frames.blend --python blender/export_web.py
輸出到 web/public/：
  scene.glb       地形（含 UV = 世界 XY 公尺）、金字塔、巨擺；three.js 依物件名稱重建材質
  rocks.glb       12 種岩塊形狀（Rock<k>，6 種 × 遠景 subdiv 3／近景 subdiv 4）
  rocks.bin       各實例的 4x4 變換（float32、column-major、three.js 座標），依形狀排序；數量見 timeline meta
                  （GN 實例不會被 glTF 匯出器輸出，故從 depsgraph 取出）
  textures/       assets/textures/ 的複本
  timeline.json   逐幀：太陽方向／視半徑／照度／光源強度、溫度、曝光 EV、星空與氣輝強度、相機
座標一律轉成 three.js（Y 向上）：Blender (x, y, z) → (x, z, -y)。
動畫資料直接從 .blend 逐幀取值，確保與 EEVEE 版（v4）同一幀完全對齊。
"""

import json
import shutil
import sys
import time
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_pov as bp  # noqa: E402  與 Blender 版共用常數與公式

ROOT = bp.ROOT
OUT = ROOT / "web" / "public"
C = Matrix(((1, 0, 0), (0, 0, 1), (0, -1, 0)))  # Blender → three.js 座標旋轉


def to3(v):
    return [round(float(v[0]), 4), round(float(v[2]), 4), round(float(-v[1]), 4)]


def export_rocks():
    """回傳各形狀的實例數。"""
    dg = bpy.context.evaluated_depsgraph_get()
    C4 = C.to_4x4()
    C4i = C4.inverted()
    meshes, mats = {}, {}
    for inst in dg.object_instances:
        if not (inst.is_instance and inst.parent and inst.parent.name == "Ground"):
            continue
        key = inst.object.data.as_pointer()
        if key not in meshes:
            meshes[key] = inst.object.data.copy()  # 迭代器內才有效，離開迴圈即失效
            mats[key] = []
        m = C4 @ inst.matrix_world @ C4i
        mats[key].append([m[r][c] for c in range(4) for r in range(4)])
    objs, counts, buf = [], [], []
    for k, key in enumerate(meshes):
        o = bpy.data.objects.new(f"Rock{k}", meshes[key])
        bpy.context.scene.collection.objects.link(o)
        objs.append(o)
        counts.append(len(mats[key]))
        buf.extend(mats[key])
    np.asarray(buf, dtype="<f4").tofile(OUT / "rocks.bin")
    for o in bpy.data.objects:
        o.select_set(o in objs)
    bpy.ops.export_scene.gltf(filepath=str(OUT / "rocks.glb"), use_selection=True, export_animations=False,
                              export_materials="NONE", export_yup=True)
    for o in objs:
        bpy.data.objects.remove(o)
    print(f"=== rocks: {len(objs)} shapes, {sum(counts)} instances, per shape {counts} ===")
    return counts


def export_glb():
    # 擺錘以 rest pose 匯出，擺動由 three.js 依同一公式計算
    for o in bpy.data.objects:
        if o.name.startswith("Pivot"):
            o.animation_data_clear()
            o.rotation_euler = (0, 0, 0)
    bpy.context.scene.frame_set(1)
    keep = ("Ground", "Pyramid", "Tower", "Plinth", "Capital", "Beam", "Rope", "Bob", "Pendulums", "Pivot")
    for o in bpy.data.objects:
        o.select_set(o.name.startswith(keep))
    t0 = time.time()
    path = OUT / "scene.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(path), use_selection=True, export_animations=False, export_gpu_instances=True,
        export_apply=True, export_materials="PLACEHOLDER", export_yup=True,
    )
    print(f"=== scene.glb {path.stat().st_size / 1e6:.1f} MB ({time.time() - t0:.1f} s) ===")


def export_timeline(rock_counts, data="frames"):
    scene = bpy.context.scene
    sky = dict(np.load(ROOT / "data" / f"{data}_sky.npz"))
    F = len(sky["t"])
    dirs, flux = sky["dir"], sky["flux"]
    elev = np.arcsin(np.clip(dirs[..., 2], -1, 1))
    daylight = (np.minimum(flux, 20) * bp.smoothstep(np.degrees(elev), -10, 3)).sum(1)
    night = np.clip(1 - daylight / 0.3, 0, 1)
    cam = scene.camera
    lights = [bpy.data.objects[f"SunLight{i + 1}"].data for i in range(3)]
    frames = []
    for f in range(1, F + 1):
        scene.frame_set(f)
        m = C @ cam.matrix_world.to_3x3()
        q = m.to_quaternion()
        frames.append({
            "sun": [to3(dirs[f - 1, i]) for i in range(3)],
            "ang": [round(float(a), 5) for a in sky["ang_r"][f - 1]],
            "flux": [round(float(x), 4) for x in flux[f - 1]],
            "energy": [round(lt.energy, 4) for lt in lights],  # 含地平線淡出
            "temp": round(float(sky["temp"][f - 1]), 4),
            "ev": round(scene.view_settings.exposure, 4),
            "night": round(float(night[f - 1]), 4),
            "cam": to3(cam.matrix_world.translation) + [round(x, 5) for x in (q.x, q.y, q.z, q.w)]
            + [round(cam.data.lens, 3)],
        })
    meta = {
        "fps": bp.FPS, "frames": F, "t_sim": [float(sky["t"][0]), float(sky["t"][-1])],
        "sun_colors": bp.SUN_COLORS, "sun_light_gain": bp.SUN_LIGHT_GAIN, "sky_gain": bp.SKY_GAIN,
        "night_glow": bp.NIGHT_GLOW, "haze_length": bp.HAZE_LENGTH, "sensor_width_mm": cam.data.sensor_width,
        "shot_len": bp.SEG_LEN, "rock_counts": rock_counts,
        "pendulum": {"period_s": 4.0, "amp_deg": 32, "phase_step": 2.1},  # 與 build_pendulums 一致
    }
    path = OUT / "timeline.json"
    path.write_text(json.dumps({"meta": meta, "frames": frames}, separators=(",", ":")))
    print(f"=== timeline.json {F} frames, {path.stat().st_size / 1e6:.1f} MB ===")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    counts = export_rocks()
    export_timeline(counts)  # 先取動畫（export_glb 會清掉擺錘動畫）
    export_glb()
    dst = OUT / "textures"
    if dst.exists():
        shutil.rmtree(dst)  # 只刪本腳本產生的複本；原始檔在 assets/textures/
    shutil.copytree(bp.TEX, dst)
    print(f"=== textures copied: {sum(1 for _ in dst.rglob('*.jpg'))} files ===")


if __name__ == "__main__":
    main()
