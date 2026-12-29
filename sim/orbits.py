"""太空視角：把亂紀元時間窗內三顆太陽與行星的軌跡匯出給網頁（web/src/scenes/chaotic_era/space.js）。

讀 data/<name>_dense.npz（simulate.py）與 data/<name>_sky.npz（sky.py：時間窗、自轉、恆紀元邊界），輸出到
web/public/scenes/chaotic_era/：
  orbits.bin   float32 (N, 4, 3)：等間隔 dt 的位置，天體順序為太陽 0、1、2、行星；模擬單位
  orbits.json  取樣起點／間隔／數量、t_sim、質量、質心、太陽半徑、觀測者（自轉軸、赤道基底、角速度、緯度）
座標一律轉成 three.js（Y 向上）：模擬 (x, y, z) → (x, z, -y)。t_sim 之前多匯出 --lead，讓片頭就有完整的軌跡尾巴。

用法：uv run python sim/orbits.py
"""

from __future__ import annotations

import argparse
import json

import numpy as np
from sky import R_SUN, ROOT

OUT = ROOT / "web" / "public" / "scenes" / "chaotic_era"


def to3(v):
    v = np.asarray(v)
    return np.stack([v[..., 0], v[..., 2], -v[..., 1]], axis=-1)


def observer_basis(t, r, v, host, stable_end):
    """自轉軸與赤道基底 (axis, e1, e2)，與 sky.py 同一定義；main 會以 frames_sky.npz 的太陽方位核對。"""
    st = t < stable_end
    h = np.cross(r[st, 3] - r[st, host], v[st, 3] - v[st, host]).mean(0)
    axis = h / np.linalg.norm(h)
    e1 = np.cross(axis, [1.0, 0, 0] if abs(axis[0]) < 0.9 else [0, 1.0, 0])
    e1 /= np.linalg.norm(e1)
    return axis, e1, np.cross(axis, e1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="frames")
    ap.add_argument("--dt", type=float, default=1e-3, help="取樣間隔；行星最近掠過時線性內插誤差仍 < 1e-3")
    ap.add_argument("--lead", type=float, default=2.0, help="t_sim 之前多匯出的長度（軌跡尾巴）")
    a = ap.parse_args()

    d = np.load(ROOT / "data" / f"{a.data}_dense.npz")
    s = np.load(ROOT / "data" / f"{a.data}_sky.npz")
    t, y, m, host = d["t"], d["y"], d["mass"], int(d["host"])
    r, v = y[:, :12].reshape(-1, 4, 3), y[:, 12:].reshape(-1, 4, 3)
    omega, lat = map(float, s["spin"])
    axis, e1, e2 = observer_basis(t, r, v, host, float(s["stable_end"]))

    # 核對：由匯出的位置與觀測者基底重算各幀太陽方位，須等於地面視角用的資料，否則兩個視角對不上
    i = np.clip(np.searchsorted(t, s["t"]), 0, len(t) - 1)
    ph = omega * t[i][:, None]
    eq = np.cos(ph) * e1 + np.sin(ph) * e2
    up = np.cos(lat) * eq + np.sin(lat) * axis
    east = np.cross(axis, eq)
    u = r[i, :3] - r[i, 3:4]
    u /= np.linalg.norm(u, axis=2, keepdims=True)
    loc = np.stack([np.einsum("tij,tj->ti", u, b) for b in (east, np.cross(up, east), up)], axis=2)
    err = np.abs(loc - s["dir"]).max()
    if err > 1e-6:
        raise SystemExit(f"太陽方位與 {a.data}_sky.npz 不符（最大差 {err:.2e}）：請重跑 sim/sky.py")

    t0, t1 = float(s["t"][0]), float(s["t"][-1])
    n = int(np.ceil((t1 - t0 + a.lead) / a.dt)) + 1
    ts = t0 - a.lead + a.dt * np.arange(n)
    if ts[0] < t[0] or ts[-1] > t[-1] + 1e-9:
        raise SystemExit(f"軌跡只涵蓋 t = {t[0]}..{t[-1]}，不足 {ts[0]:.3f}..{ts[-1]:.3f}")
    pos = np.stack([np.interp(ts, t, y[:, k]) for k in range(12)], axis=1).reshape(-1, 4, 3)
    com = (m[None, :, None] * pos[:, :3]).sum(1) / m.sum()

    OUT.mkdir(parents=True, exist_ok=True)
    to3(pos).astype("<f4").tofile(OUT / "orbits.bin")
    meta = {
        "samples": n, "t0": float(ts[0]), "dt": a.dt, "t_sim": [t0, t1], "bodies": ["sun0", "sun1", "sun2", "planet"],
        "mass": m.tolist(), "center": to3(com.mean(0)).tolist(), "r_sun": R_SUN,
        "observer": {"axis": to3(axis).tolist(), "e1": to3(e1).tolist(), "e2": to3(e2).tolist(), "omega": omega, "lat": lat},
    }
    (OUT / "orbits.json").write_text(json.dumps(meta, indent=1) + "\n")
    w = ts >= t0
    print(f"=== orbits.bin {n} samples, t = {ts[0]:.3f}..{ts[-1]:.3f}; sun direction error {err:.1e} ===")
    print(f"max radius: suns {np.linalg.norm(pos[w, :3], axis=2).max():.2f}, planet {np.linalg.norm(pos[w, 3], axis=1).max():.2f}; "
          f"closest planet-sun {np.linalg.norm(pos[w, :3] - pos[w, 3:4], axis=2).min():.4f}; COM drift {np.ptp(com, axis=0).max():.1e}")


if __name__ == "__main__":
    main()
