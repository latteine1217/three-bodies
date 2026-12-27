# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "opencv-python-headless"]
# ///
"""把 Poly Haven 的 HDRI 照片天空轉成人列計算機網頁版用的天空貼圖（web/public/scenes/human_computer/）。

用法：
  uv run blender/scenes/human_computer/sky_hdri.py <sunflowers_puresky_8k.hdr>
來源：https://polyhaven.com/a/sunflowers_puresky（CC0；8k .hdr，md5 de2d355070dddeeaba71517433e1642c）
輸出：
  sky_photo.jpg   上半球等距柱狀投影 8192 × 2048（上緣天頂、下緣地平線；太陽在正中央一欄），
                  像素 = sRGB(x / (1 + x))，x = 輻射亮度 / ENC；JPEG 只有 8 位元，先以 Reinhard 曲線壓縮高光再存
  sky_photo.json  解碼常數、校正係數、地面反光、來源與授權

處理：
  1. 太陽本體（半徑 0.5° 內）以 0.5~0.6° 圓環的亮度填平：太陽圓盤由場景自己的太陽網格畫（亮度與泛光一致）
  2. 仰角重映射：照片太陽仰角 43° → 場景太陽 22°（meta.json 的 sun.dir 不可改）。兩段線性（0~43° 壓成 0~22°、
     43~90° 拉成 22~90°），轉折處以 ±6° 平滑，使光暈、雲的逆光與場景太陽同位置；地平線與天頂不動
  3. 亮度校正：天空與太陽對水平面照度的比值 E_sky / E_sun 沿用照片自己量到的（0.42，即散射占總照度 30%；
     照片的太陽未過曝：峰值 7 萬、0.5° 外降到 89），場景太陽照度 = light · sin(22°)，由此得到照片 → 場景的縮放係數
"""

import hashlib
import json
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[3]
OUT = ROOT / "web/public/scenes/human_computer"
SRC_URL = (
    "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/8k/sunflowers_puresky_8k.hdr"
)
SRC_MD5 = "de2d355070dddeeaba71517433e1642c"
LUM = np.array([0.2126, 0.7152, 0.0722], np.float32)
SUN_CUT = 0.5  # 度：照片太陽圓盤半徑約 0.3°，0.5° 外的光暈已降到中心的 1/800
WARP_SMOOTH = 6.0  # 度：仰角重映射轉折處的平滑寬度
OUT_W, OUT_H = 8192, 2048
GROUND_ALBEDO = 0.18  # 遠方黃土平原的平均反照率（環境光下半球的地面反光）


def angdist(el, az, els, azs):
    c = np.sin(el) * np.sin(els) + np.cos(el) * np.cos(els) * np.cos(az - azs)
    return np.degrees(np.arccos(np.clip(c, -1, 1)))


def main(src):
    if hashlib.md5(Path(src).read_bytes()).hexdigest() != SRC_MD5:
        sys.exit(f"md5 不符：{src} 不是 {SRC_URL}")
    meta = json.loads((OUT / "meta.json").read_text())
    sun = np.array(meta["sun"]["dir"], np.float64)
    sun /= np.linalg.norm(sun)
    e_scene = np.degrees(np.arcsin(sun[1]))

    im = cv2.imread(str(src), cv2.IMREAD_UNCHANGED)[:, :, ::-1].astype(np.float32)
    H, W, _ = im.shape
    lum = im @ LUM
    up = lum[: H // 2]

    # ---- 太陽位置（亮度 > 25% 峰值的加權質心）
    ys, xs = np.nonzero(up > up.max() * 0.25)
    w = up[ys, xs]
    ys_c, xs_c = (ys * w).sum() / w.sum(), (xs * w).sum() / w.sum()
    e_src = 90 - (ys_c + 0.5) / H * 180
    els, azs = np.radians(e_src), (xs_c + 0.5) / W * 2 * np.pi
    print(
        f"=== 照片太陽：仰角 {e_src:.2f}°、欄 {xs_c:.1f}；場景太陽仰角 {e_scene:.2f}° ==="
    )

    # ---- 太陽本體填平，並量照片太陽對水平面的照度
    y0, y1 = int(ys_c) - 80, int(ys_c) + 80
    x0, x1 = int(xs_c) - 120, int(xs_c) + 120
    yy, xx = np.mgrid[y0:y1, x0:x1]
    el = np.radians(90 - (yy + 0.5) / H * 180)
    ang = angdist(el, (xx + 0.5) / W * 2 * np.pi, els, azs)
    patch = im[y0:y1, x0:x1]
    ring = (ang >= SUN_CUT) & (ang < SUN_CUT + 0.1)
    fill = np.median(patch[ring], axis=0)
    inside = ang < SUN_CUT
    dw = (np.pi / H) * (2 * np.pi / W) * np.cos(el)  # 每像素立體角
    excess = ((patch - fill) * inside[..., None]).clip(0)
    e_sun_photo = float(
        (excess @ LUM * dw).sum() * np.sin(els)
    )  # 太陽本體對水平面的照度（亮度）
    peak = float(up.max())
    print(
        f"=== 太陽填平：圓環亮度 {fill @ LUM:.1f}、峰值 {peak:.0f}（未過曝：峰值遠高於圓環且有平滑的邊緣衰減）==="
    )
    t = np.clip((ang - SUN_CUT * 0.8) / (SUN_CUT * 0.2), 0, 1)[
        ..., None
    ]  # 0.4~0.5° 平滑接回
    patch[:] = np.where(inside[..., None], fill * (1 - t) + patch * t, patch)

    # ---- 仰角重映射（輸出仰角 → 照片仰角），每列 2 次取樣再平均以免壓縮處疊頻
    def warp_fwd(e):  # 照片仰角 → 場景仰角
        # 斜率 a → b 的平滑階梯（logistic）積分；再分兩段線性縮放使 0→0、e_src→e_scene、90→90
        a, b = e_scene / e_src, (90 - e_scene) / (90 - e_src)
        grid = np.linspace(0, 90, 9001)
        g = a + (b - a) / (1 + np.exp(-(grid - e_src) / (WARP_SMOOTH / 4)))
        F = np.concatenate([[0], np.cumsum((g[1:] + g[:-1]) / 2 * np.diff(grid))])
        Fs = np.interp(e_src, grid, F)
        Fe = np.interp(e, grid, F)
        return np.where(
            e <= e_src,
            Fe * e_scene / Fs,
            e_scene + (Fe - Fs) * (90 - e_scene) / (F[-1] - Fs),
        )

    grid = np.linspace(0, 90, 20001)
    fwd = warp_fwd(grid)
    assert np.all(np.diff(fwd) > 0), "仰角重映射不單調"
    SS = 2
    e_out = 90 - (np.arange(OUT_H * SS) + 0.5) / (OUT_H * SS) * 90
    e_in = np.interp(e_out, fwd, grid)
    mapy = np.repeat(((90 - e_in) / 180 * H - 0.5)[:, None], W, 1).astype(np.float32)
    mapx = np.repeat(
        (np.arange(W, dtype=np.float32) + (xs_c + 0.5 - W / 2))[None, :], OUT_H * SS, 0
    )
    mapx = np.mod(mapx, W).astype(np.float32)  # 太陽移到正中央一欄
    sky = cv2.remap(im, mapx, mapy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
    sky = sky.reshape(OUT_H, SS, W, 3).mean(1)
    if W != OUT_W:
        sky = cv2.resize(sky, (OUT_W, OUT_H), interpolation=cv2.INTER_AREA)
    sky = sky.clip(0)

    # ---- 照度與校正：照片天空的 E_sky / E_sun 比值套到場景太陽
    el_r = np.radians(90 - (np.arange(OUT_H) + 0.5) / OUT_H * 90)
    dwr = (np.pi / 2 / OUT_H) * (2 * np.pi / OUT_W) * np.cos(el_r)
    e_sky_photo = (sky * (dwr * np.sin(el_r))[:, None, None]).sum((0, 1))  # RGB
    sun_col = np.array(meta["sun"]["color"])
    e_sun_scene = meta["sun"]["light"] * np.sin(np.radians(e_scene))
    scale = e_sun_scene / e_sun_photo
    e_sky_scene = e_sky_photo * scale
    print(
        f"=== 照片：E_sun {e_sun_photo:.2f}、E_sky {e_sky_photo @ LUM:.2f}（比 {e_sky_photo @ LUM / e_sun_photo:.3f}）→ 縮放 {scale:.5f} ==="
    )
    print(
        f"=== 場景：E_sun {e_sun_scene:.3f}（顏色 {sun_col}）、E_sky {np.round(e_sky_scene, 4)} ==="
    )
    # 地面反光：反照率 × (太陽 + 天空) 照度 / π，作為環境光下半球的亮度
    ground = GROUND_ALBEDO * (e_sun_scene * sun_col + e_sky_scene) / np.pi

    # ---- 編碼：x = L / ENC；ENC 使天空中位數落在 x ≈ 0.4
    med = float(np.median(sky @ LUM))
    enc = med / 0.4
    x = sky / enc
    v = x / (1 + x)
    srgb = np.where(v <= 0.0031308, 12.92 * v, 1.055 * np.power(v, 1 / 2.4) - 0.055)
    rng = np.random.default_rng(20261227)  # 抖動：消除 8 位元的色階，固定種子可重現
    q = (
        np.clip(srgb * 255 + rng.uniform(-0.5, 0.5, srgb.shape), 0, 255)
        .round()
        .astype(np.uint8)
    )
    OUT.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(
        str(OUT / "sky_photo.jpg"),
        q[:, :, ::-1],
        [
            cv2.IMWRITE_JPEG_QUALITY,
            92,
            cv2.IMWRITE_JPEG_SAMPLING_FACTOR,
            cv2.IMWRITE_JPEG_SAMPLING_FACTOR_444,
        ],
    )
    info = {
        "file": "sky_photo.jpg",
        "decode": "L = t / (1 - t) * scale；t = 貼圖的線性值（sRGB 解碼後）",
        "scale": enc * scale,
        "sun_elev_photo": round(e_src, 3),
        "sun_elev_scene": round(e_scene, 3),
        "e_sky": [round(float(c), 5) for c in e_sky_scene],
        "ground": [round(float(c), 5) for c in ground],
        "source": "https://polyhaven.com/a/sunflowers_puresky",
        "source_file": SRC_URL,
        "source_md5": SRC_MD5,
        "license": "CC0 1.0",
        "authors": "Sergej Majboroda (original), Jarod Guest (sky edits)",
    }
    (OUT / "sky_photo.json").write_text(
        json.dumps(info, ensure_ascii=False, indent=1) + "\n"
    )
    print(
        f"=== 輸出 {OUT / 'sky_photo.jpg'}（{(OUT / 'sky_photo.jpg').stat().st_size / 1e6:.1f} MB）、sky_photo.json ==="
    )
    print(json.dumps(info, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1])
