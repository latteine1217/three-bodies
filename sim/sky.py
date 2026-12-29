"""地面視角：從三體星地表的觀測者看三顆太陽。

讀 data/<name>_dense.npz（simulate.py 輸出的密集軌跡），輸出 data/<name>_sky.npz，逐幀包含：
  dir    (F,3,3)  每顆太陽在觀測者地平座標的單位向量 (x=東, y=北, z=天頂)
  ang_r  (F,3)    太陽視半徑 [rad]
  flux   (F,3)    照度，以片中恆紀元段落的照度中位數為 1
  temp   (F,)     地表溫度指標 = log10(熱慣性平滑後的地面照度 / 恆紀元平均)
  t      (F,)     對應的模擬時間
  spin   (2,)     自轉角速度 [rad/模擬單位] 與觀測者緯度 [rad]；網頁以此讓星空隨自轉轉動
  stable_end      恆紀元結束的模擬時間

時間窗：30 個模擬單位約含 56 個恆星日；要讓太陽每幀只移動約 2.6°，90 秒只容得下約 19 個恆星日，
故只取 [--t-start, --t-end] 這段（預設涵蓋恆紀元尾聲 → 被甩出 → 飛星冰封 → 巨日回歸）。

時間重映射：每幀推進的模擬時間，取決於天空中可見太陽的角速度（地平線下的太陽不計），
讓太陽在畫面上的移動速度大致固定，巨日掠過時自動放慢。恆紀元另外再加速，以縮時帶過。
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
R_SUN = 0.02  # 太陽物理半徑（模擬單位）：d=0.08 時視直徑 ~29°，d=2.5 時 ~0.9°（接近地球看太陽的兩倍）


def smoothstep(x, a, b):
    s = np.clip((x - a) / (b - a), 0, 1)
    return s * s * (3 - 2 * s)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="frames")
    ap.add_argument("--frames", type=int, default=2700, help="90 s @ 30 fps")
    ap.add_argument(
        "--spin",
        type=float,
        default=1.72,
        help="自轉角速度 / 恆紀元公轉角速度。1.72：片頭恆紀元日出間隔最規律、幾乎不結霜，兩次巨日都在地平線上",
    )
    ap.add_argument("--t-start", type=float, default=9.0)
    ap.add_argument("--t-end", type=float, default=19.0)
    ap.add_argument("--lat", type=float, default=25.0, help="觀測者緯度 [deg]")
    ap.add_argument(
        "--stable-end", type=float, default=11.0, help="恆紀元結束的模擬時間"
    )
    ap.add_argument("--stable-speedup", type=float, default=1.0, help="恆紀元縮時倍率")
    ap.add_argument(
        "--tau", type=float, default=0.3, help="地表熱慣性時間常數（模擬單位）"
    )
    a = ap.parse_args()

    d = np.load(ROOT / "data" / f"{a.data}_dense.npz")
    t, Y, m, host = d["t"], d["y"], d["mass"], int(d["host"])
    r = Y[:, :12].reshape(-1, 4, 3)
    v = Y[:, 12:].reshape(-1, 4, 3)
    lum = m**3.5

    # 自轉軸 = 恆紀元行星繞主星的角動量方向；自轉與公轉同向，太陽日 = 2π / (Ω - n)
    st = t < a.stable_end
    rel, vrel = r[:, 3] - r[:, host], v[:, 3] - v[:, host]
    h = np.cross(rel[st], vrel[st]).mean(0)
    axis = h / np.linalg.norm(h)
    n_mean = np.mean(np.cross(rel[st], vrel[st]) @ axis / np.sum(rel[st] ** 2, 1))
    omega = a.spin * abs(n_mean)
    print(
        f"=== Spin: n_stable={n_mean:.2f} rad/unit, Omega={omega:.2f}, "
        f"solar day (stable, mean) ~ {2 * np.pi / (omega - abs(n_mean)):.3f} units ==="
    )

    # 觀測者地平座標：up 隨自轉繞 axis 旋轉
    e1 = np.cross(axis, [1.0, 0, 0] if abs(axis[0]) < 0.9 else [0, 1.0, 0])
    e1 /= np.linalg.norm(e1)
    e2 = np.cross(axis, e1)
    lat = np.radians(a.lat)
    phase = omega * t
    eq = np.cos(phase)[:, None] * e1 + np.sin(phase)[:, None] * e2  # 赤道上的徑向
    up = np.cos(lat) * eq + np.sin(lat) * axis
    east = np.cross(axis, eq)  # 自轉方向即東方
    north = np.cross(up, east)

    vec = r[:, :3] - r[:, 3:4]  # (T,3,3) 行星 → 太陽
    dist = np.linalg.norm(vec, axis=2)
    u = vec / dist[..., None]
    loc = np.stack(
        [np.einsum("tij,tj->ti", u, b) for b in (east, north, up)], axis=2
    )  # (T,3,3)
    elev = np.arcsin(np.clip(loc[..., 2], -1, 1))

    flux = lum[None] / dist**2
    # 「常溫」基準取影片中出現的恆紀元段落 [t_start, stable_end]：恆紀元期間行星軌道逐漸外漂，
    # 若用整段恆紀元（含早期近日點）當基準，影片開頭會被判成嚴寒
    ref = (t >= a.t_start) & (t < a.stable_end)
    flux_ref = np.median(flux[ref].sum(1))
    flux /= flux_ref
    ground = (flux * np.clip(np.sin(elev), 0, None)).sum(1)  # 地面受照（含日夜）
    # 熱慣性：一階低通
    dt = t[1] - t[0]
    k = dt / a.tau
    temp_lin = np.empty_like(ground)
    ground_ref = ground[ref].mean()  # 平均受照即為「常溫」
    temp_lin[0] = ground[st].mean()
    for i in range(1, len(t)):
        temp_lin[i] = temp_lin[i - 1] + k * (ground[i] - temp_lin[i - 1])
    temp = np.log10(np.maximum(temp_lin, 1e-4) / ground_ref)

    # 時間重映射：密度 ∝ 可見太陽在天空中的最大角速度（含視直徑變化），下限 Ω 讓夜裡星空每幀的轉角不超過白天的太陽
    dloc = np.gradient(loc, dt, axis=0)
    ang_speed = np.linalg.norm(dloc, axis=2)  # rad / 模擬單位
    ang_r = np.arcsin(np.clip(R_SUN / dist, 0, 1))
    size_speed = np.abs(np.gradient(ang_r, dt, axis=0)) * 4  # 巨日逼近時也放慢
    vis = smoothstep(np.degrees(elev), -8, 2)
    density = np.maximum((vis * np.maximum(ang_speed, size_speed)).max(1), omega)
    density[st] /= a.stable_speedup
    s = np.concatenate([[0], np.cumsum(0.5 * (density[1:] + density[:-1]) * dt)])
    s0, s1 = np.interp([a.t_start, a.t_end], t, s)
    s_frames = np.linspace(s0, s1, a.frames)
    t_f = np.interp(s_frames, s, t)
    idx = np.clip(np.searchsorted(t, t_f), 0, len(t) - 1)

    dir_f = loc[idx]
    step = np.degrees(np.arccos(np.clip(np.sum(dir_f[1:] * dir_f[:-1], axis=2), -1, 1)))
    vis_f = elev[idx] > 0
    step_vis = np.where(vis_f[1:] & vis_f[:-1], step, 0)
    print(
        f"=== Visible sun motion per frame: median {np.median(step_vis[step_vis > 0]):.2f} deg, "
        f"p99 {np.percentile(step_vis[step_vis > 0], 99):.2f} deg, max {step_vis.max():.2f} deg ==="
    )
    stable_frames = int(np.searchsorted(t_f, a.stable_end))
    print(
        f"=== Stable era occupies frames 1..{stable_frames} ({stable_frames / 30:.1f} s of {a.frames / 30:.0f} s) ==="
    )
    print(
        f"=== Temperature index range {temp.min():.2f} .. {temp.max():.2f}; "
        f"max angular radius {np.degrees(ang_r.max()):.1f} deg ==="
    )

    out = ROOT / "data" / f"{a.data}_sky.npz"
    np.savez(
        out, dir=dir_f, ang_r=ang_r[idx], flux=flux[idx], temp=temp[idx], t=t_f, mass=m,
        spin=np.array([omega, lat]), stable_end=a.stable_end,
    )
    print(f"=== Wrote {out} ===")


if __name__ == "__main__":
    main()
