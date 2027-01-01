"""把地面視角場景匯出給 three.js（web/）：幾何 glb、PBR 貼圖、地表參數。

用法：在 web/ 執行 npm run rebuild:assets -- ground（先建模再匯出）。只跑這一步（renders/pov_frames.blend 須是 build.py 剛建好的）：
  blender --background --factory-startup renders/pov_frames.blend --python-exit-code 1 --python blender/scenes/chaotic_era/export_web.py
輸出到 web/public/scenes/chaotic_era/（貼圖到 web/public/common/textures/）：
  scene.glb       金字塔、巨擺等地標（不含地形）；three.js 依物件名稱重建材質
  ground_height.bin  地形高度（格式見 terrain.py 的 save_heights）；網格由網頁端 terrain_mesh.js 重建
  rocks.glb       12 種岩塊形狀（Rock<k>，6 種 × 遠景 subdiv 3／近景 subdiv 4）
  rocks.bin       各實例的 4x4 變換（float32、column-major、three.js 座標），依形狀排序；數量見 ground_meta.json
                  （GN 實例不會被 glTF 匯出器輸出，故從 depsgraph 取出）
  terrain_maps.bin  2048² × 3 層 RGBA8：±1536 m 俯視圖、±64 m 俯視圖（法線 xy、積沙、凹處）、可重複的龜裂網（見 terrain.py）
  ground_meta.json  地表參數：自轉、太陽顏色與亮度、霧、岩塊數、貼圖尺寸、巨擺、火炬與篝火位置（納入 git）
座標一律轉成 three.js（Y 向上）：Blender (x, y, z) → (x, z, -y)。
"""

import json
import sys
import time
from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build as bp  # noqa: E402  地形與地標的尺寸（build 會把 blender/ 加進 sys.path）
from common.paths import web_scene_dir  # noqa: E402
from common.web import copy_textures, export_instances, to3  # noqa: E402

OUT = web_scene_dir("chaotic_era")
MAP_HALF = (bp.terrain.HALF, 64.0)  # 俯視貼圖涵蓋的半寬［公尺］

# === 寫進 ground_meta.json 的天象與畫面參數 ===
# 前三項是 sim/sky.py 對開場軌道（sim/simulate.py --seed 352 143）的輸出 data/frames_sky.npz 的 spin、stable_end；
# 改了開場軌道或 sky.py 的自轉、緯度時要重跑兩者並更新這裡
SPIN_OMEGA = 11.781212754482652  # 自轉角速度［rad/模擬單位］＝1.72 × 恆紀元平均公轉角速度
SPIN_LAT = 0.4363323129985824  # 觀測者緯度［rad］＝25°
STABLE_END = 11.0  # 恆紀元結束的模擬時間
# 以下沿用已移除的電影版的值，網頁的外觀以此為基準調校
FPS = 30
SUN_COLORS = [(1.0, 0.82, 0.55), (1.0, 0.45, 0.18), (0.6, 0.75, 1.0)]
SUN_LIGHT_GAIN = 4.0  # 恆紀元平均照度（flux = 1）對應的平行光強度
SKY_GAIN = 0.04  # 天空散射亮度 / flux
NIGHT_GLOW = 0.006  # 夜間氣輝亮度；搭配曝光適應（夜裡最多 +3 EV）後約為白天的 1/50
HAZE_LENGTH = 4000.0  # 空氣透視的能見長度［公尺］：霧化 = 1 - exp(-d/L)，金字塔（750 m）約 17%、3 km 山脊約 53%
SENSOR_WIDTH_MM = 36.0  # 片幅寬；焦距換算視角用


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


def export_meta(rock_counts, ter):
    meta = {
        "fps": FPS, "spin": {"omega": SPIN_OMEGA, "lat": SPIN_LAT}, "stable_end": STABLE_END,
        "sun_colors": SUN_COLORS, "sun_light_gain": SUN_LIGHT_GAIN, "sky_gain": SKY_GAIN,
        "night_glow": NIGHT_GLOW, "haze_length": HAZE_LENGTH, "sensor_width_mm": SENSOR_WIDTH_MM,
        "rock_counts": rock_counts,
        "terrain_maps": {"half": MAP_HALF, "crack_tile": bp.terrain.CRACK_TILE},
        "pendulum": {"period_s": 4.0, "amp_deg": 32, "phase_step": 0.0},  # C1：原著所有巨擺同步擺動
        "novel": _landmarks_meta(ter),
    }
    path = OUT / "ground_meta.json"
    path.write_text("{\n" + ",\n".join(f"{json.dumps(k)}: {json.dumps(v)}" for k, v in meta.items()) + "\n}\n")
    print(f"=== ground_meta.json {path.stat().st_size} bytes ===")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    ter = bp.terrain.Terrain()
    counts = export_rocks()
    export_meta(counts, ter)
    export_glb()
    export_heights(ter)
    export_maps(ter)
    copy_textures()


if __name__ == "__main__":
    main()
