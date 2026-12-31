"""把地面視角場景匯出給 three.js（web/）：幾何 glb、PBR 貼圖、逐幀時間軸。

用法（先以 build.py 建好 renders/pov_<data>.blend）：
  blender --background renders/pov_frames.blend --python blender/scenes/chaotic_era/export_web.py
輸出到 web/public/scenes/chaotic_era/（貼圖到 web/public/common/textures/）：
  scene.glb       金字塔、巨擺等地標（不含地形）；three.js 依物件名稱重建材質
  ground_height.bin  地形高度（格式見 terrain.py 的 save_heights）；網格由網頁端 terrain_mesh.js 重建
  rocks.glb       12 種岩塊形狀（Rock<k>，6 種 × 遠景 subdiv 3／近景 subdiv 4）
  rocks.bin       各實例的 4x4 變換（float32、column-major、three.js 座標），依形狀排序；數量見 timeline meta
                  （GN 實例不會被 glTF 匯出器輸出，故從 depsgraph 取出）
  terrain_maps.bin  2048² × 3 層 RGBA8：±1536 m 俯視圖、±64 m 俯視圖（法線 xy、積沙、凹處）、可重複的龜裂網（見 terrain.py）
  timeline.json   逐幀：太陽方向／視半徑／照度／光源強度、溫度、曝光 EV、星空與氣輝強度、相機
座標一律轉成 three.js（Y 向上）：Blender (x, y, z) → (x, z, -y)。
動畫資料直接從 .blend 逐幀取值，確保與 EEVEE 版（v4）同一幀完全對齊。
"""

import json
import sys
import time
from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build as bp  # noqa: E402  與 Blender 版共用常數與公式（build 會把 blender/ 加進 sys.path）
from common.paths import web_scene_dir  # noqa: E402
from common.web import C, copy_textures, export_instances, to3  # noqa: E402

ROOT = bp.ROOT
OUT = web_scene_dir("chaotic_era")
MAP_HALF = (bp.terrain.HALF, 64.0)  # 俯視貼圖涵蓋的半寬［公尺］


def export_rocks():
    """回傳各形狀的實例數。"""
    return export_instances("Ground", OUT, "rocks", "Rock")


def export_maps(ter=None):
    """地形俯視貼圖與龜裂網。高度場是確定性的，重算即與 .blend 內的網格一致。"""
    ter = ter or bp.terrain.Terrain()
    maps = [ter.maps(half, 2048) for half in MAP_HALF] + [bp.terrain.crack_map(2048)]
    np.stack(maps).tofile(OUT / "terrain_maps.bin")
    print(f"=== terrain_maps.bin {len(maps)} layers ===")


def export_heights(ter=None):
    """地形高度檔。以高度場重算後與 .blend 的 Ground 核對：.blend 是舊地形時岩塊與地標會懸空，直接報錯。"""
    ter = ter or bp.terrain.Terrain()
    v = bp.terrain.polar_mesh(ter)[0]
    me = bpy.data.objects["Ground"].data
    co = np.empty(3 * len(me.vertices), np.float32)
    me.vertices.foreach_get("co", co)
    if co.size != v.size or np.abs(co.reshape(-1, 3) - v).max() > 1e-3:
        raise RuntimeError(".blend 的 Ground 與 terrain.py 不一致：請先重跑 build.py")
    path = OUT / "ground_height.bin"
    bp.terrain.save_heights(path, v[:, 2], bp.terrain.polar_radii())
    print(f"=== ground_height.bin {len(v)} verts, {path.stat().st_size / 1e6:.1f} MB ===")


def export_glb():
    # 擺錘以 rest pose 匯出，擺動由 three.js 依同一公式計算
    for o in bpy.data.objects:
        if o.name.startswith("Pivot"):
            o.animation_data_clear()
            o.rotation_euler = (0, 0, 0)
    bpy.context.scene.frame_set(1)
    keep = ("Pyramid", "Bronze", "Dryhouse", "Lake", "Tower", "Plinth", "Capital", "Beam",
            "Bollard", "Rope", "Bob", "Pendulums", "Pivot", "Props", "DeadTree", "Dehydrated")
    for o in bpy.data.objects:
        o.select_set(o.name.startswith(keep))
    t0 = time.time()
    path = OUT / "scene.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(path), use_selection=True, export_animations=False, export_gpu_instances=True,
        export_apply=True, export_materials="PLACEHOLDER", export_yup=True,
    )
    print(f"=== scene.glb {path.stat().st_size / 1e6:.1f} MB ({time.time() - t0:.1f} s) ===")


def _landmarks_meta(ter):
    """匯出金字塔洞門火炬、湖泊中心與恆紀元平原篝火座標（three.js 世界座標），與地形高度精確對齊。"""
    from mathutils import Vector
    pyr = bpy.data.objects["Pyramid"]
    torches = [to3(pyr.matrix_world @ Vector(p)) for p in bp.PYRAMID_TORCHES_LOCAL]
    az_d, dist, rx, ry, _ = bp.terrain.LAKE
    az = bp.math.radians(az_d)
    lx, ly = dist * bp.math.sin(az), dist * bp.math.cos(az)
    lake = {"center": to3(Vector((lx, ly, bp.terrain.LAKE_Z))), "rx": rx, "ry": ry}
    # 恆紀元平原篝火：散布在金字塔前緣、乾倉與湖岸周邊（排除湖盆內），讓恆紀元夜裡遠處點點燈火、進亂紀元熄滅
    rng = np.random.default_rng(137)
    fires = []
    # 幾處聚集點：金字塔腳下、各乾倉旁、湖岸聚落
    clusters = [(220.0, 620.0, 10, 75.0), (232.0, 515.0, 8, 55.0), (242.0, 580.0, 8, 65.0),
                (207.0, 640.0, 7, 65.0), (253.0, 440.0, 7, 60.0), (118.0, 310.0, 6, 55.0)]
    for caz_d, cd, n, spread in clusters:
        caz = bp.math.radians(caz_d)
        cx, cy = cd * bp.math.sin(caz), cd * bp.math.cos(caz)
        for _ in range(n * 3):
            if len([f for f in fires]) >= 46:
                break
            x = cx + float(rng.normal(0, spread))
            y = cy + float(rng.normal(0, spread))
            if float(bp.terrain.lake_mask(np.array([x]), np.array([y]))[0]) > 0.05:
                continue
            z = float(ter.height(np.array([x]), np.array([y]))[0])
            fires.append(to3(Vector((x, y, z + 0.9))))
            if len(fires) >= sum(c[2] for c in clusters[: clusters.index((caz_d, cd, n, spread)) + 1]):
                break
    return {"torches": torches, "lake": lake, "campfires": fires}


def export_timeline(rock_counts, ter, data="frames"):
    scene = bpy.context.scene
    sky = dict(np.load(ROOT / "data" / f"{data}_sky.npz"))
    F = len(sky["t"])
    dirs, flux = sky["dir"], sky["flux"]
    elev = np.arcsin(np.clip(dirs[..., 2], -1, 1))
    night = bp.night_amount(flux, np.degrees(elev))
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
            "t": round(float(sky["t"][f - 1]), 6),  # 幀與模擬時間不成線性（見 sky.py 時間重映射）
            "temp": round(float(sky["temp"][f - 1]), 4),
            "ev": round(scene.view_settings.exposure, 4),
            "night": round(float(night[f - 1]), 4),
            "cam": to3(cam.matrix_world.translation) + [round(x, 5) for x in (q.x, q.y, q.z, q.w)]
            + [round(cam.data.lens, 3)],
        })
    meta = {
        "fps": bp.FPS, "frames": F, "t_sim": [float(sky["t"][0]), float(sky["t"][-1])],
        "spin": {"omega": float(sky["spin"][0]), "lat": float(sky["spin"][1])}, "stable_end": float(sky["stable_end"]),
        "sun_colors": bp.SUN_COLORS, "sun_light_gain": bp.SUN_LIGHT_GAIN, "sky_gain": bp.SKY_GAIN,
        "night_glow": bp.NIGHT_GLOW, "haze_length": bp.HAZE_LENGTH, "sensor_width_mm": cam.data.sensor_width,
        "shots": bp.shot_ranges(F), "rock_counts": rock_counts,
        "terrain_maps": {"half": MAP_HALF, "crack_tile": bp.terrain.CRACK_TILE, "crack_cells": bp.terrain.CRACK_CELLS},
        "pendulum": {"period_s": 4.0, "amp_deg": 32, "phase_step": 0.0},  # C1：原著所有巨擺同步擺動
        "novel": _landmarks_meta(ter),
    }
    path = OUT / "timeline.json"
    path.write_text(json.dumps({"meta": meta, "frames": frames}, separators=(",", ":")))
    print(f"=== timeline.json {F} frames, {path.stat().st_size / 1e6:.1f} MB ===")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    ter = bp.terrain.Terrain()
    counts = export_rocks()
    export_timeline(counts, ter)  # 先取動畫（export_glb 會清掉擺錘動畫）
    export_glb()
    export_heights(ter)
    export_maps(ter)
    copy_textures()


if __name__ == "__main__":
    main()
