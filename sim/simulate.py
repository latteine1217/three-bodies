"""亂紀元軌道模擬：三顆太陽 + 一顆無質量行星（三體星）。

流程
1. 第一階段：以已知週期解（figure-eight、Šuvakov–Dmitrašinović moth I）為基底，對位置、速度、
   質量加上大小 ε 的隨機擾動。系統先沿週期軌道有序運行，擾動放大後才進入混沌，
   對應小說中由有序轉入亂紀元。只保留整段時間內太陽不相撞、不被甩出畫面的系統。
   （先前完全隨機的初始條件 ~90% 會發生太陽近乎相撞，~98% 的行星在 4 個時間單位內被甩出。）
2. 第二階段：對存活的太陽系統，大量嘗試行星起始軌道（環繞某顆太陽的近圓軌道），
   以 DOP853 (rtol=1e-10) 積分四體並以「戲劇分數」篩選：
   - 行星與太陽都留在畫面範圍內，行星沒有墜入太陽，太陽彼此不相撞；
   - 主導行星的太陽（重力最大者）多次易手，三顆太陽都曾逼近行星；
   - 出現「三日凌空」（三顆太陽同時靠近行星）與「飛星」（三顆都遠離）。
3. 最終重跑與搜尋時完全相同的積分設定（混沌系統對設定敏感，換設定就是另一條軌道），
   選出最佳一組，依「接近時放慢」的時間重映射重取樣成逐幀資料，存成 data/frames.npz。

單位：G = 1，太陽質量 ~1，長度單位任意（Blender 端再縮放）。
"""

from __future__ import annotations

import argparse
import json
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from scipy.integrate import solve_ivp

ROOT = Path(__file__).resolve().parent.parent

# --- 劇情門檻（長度單位與初始太陽間距 ~1 同尺度） ---
R_VIEW = 3.0  # 任何天體離質心超過此距離 → 跑出畫面，淘汰
R_SUN_COLLIDE = 0.05  # 太陽間距低於此值視為相撞（Blender 端太陽半徑 0.025，恰好相切）
R_BURN = 0.035  # 行星離太陽低於此值視為墜毀
R_CLOSE = 0.15  # 「逼近」：行星-太陽距離低於此值
R_TRIPLE = 0.6  # 三日凌空：三顆太陽同時在此距離內
R_FAR = 1.0  # 飛星：三顆太陽同時在此距離外
MIN_PHASE = 0.3  # 主導太陽持續至少此時間才算一次易手，濾掉掠過造成的抖動
RTOL, ATOL = 1e-10, 1e-12  # 搜尋與最終輸出共用，確保重現同一條軌道


def rhs(t, y, m):
    """y = [r_sun(3x3), r_planet(3), v_sun(3x3), v_planet(3)] 攤平。行星為試驗粒子。"""
    r = y[:12].reshape(4, 3)
    v = y[12:].reshape(4, 3)
    a = np.zeros((4, 3))
    for i in range(3):  # 只有太陽產生重力
        d = r[i] - r  # (4,3)，從各天體指向太陽 i
        dist3 = np.sum(d * d, axis=1) ** 1.5
        dist3[i] = np.inf
        a += m[i] * d / dist3[:, None]
    return np.concatenate([v.ravel(), a.ravel()])


def energy(y, m):
    r = y[:9].reshape(3, 3)
    v = y[12:21].reshape(3, 3)
    ke = 0.5 * np.sum(m * np.sum(v * v, axis=1))
    pe = 0.0
    for i in range(3):
        for j in range(i + 1, 3):
            pe -= m[i] * m[j] / np.linalg.norm(r[i] - r[j])
    return ke + pe


def _suvakov(p1, p2):
    """Šuvakov & Dmitrašinović (2013, PRL 110, 114301) 的對稱初始條件族。"""
    p = np.array([p1, p2, 0.0])
    return np.array([[-1.0, 0, 0], [1.0, 0, 0], [0, 0, 0]]), np.array([p, p, -2 * p])


_x1 = np.array([-0.97000436, 0.24308753, 0.0])
_v3 = np.array([-0.93240737, -0.86473146, 0.0])
# 等質量 m=1 的週期解；已驗證積分一個週期後回到起點（figure8 誤差 7.5e-8；moth I 因 p 只有
# 5 位有效數字，誤差 3.6e-4）。其他 Šuvakov 解的太陽最小間距 < R_SUN_COLLIDE，不採用。
BASE_ORBITS = {
    "figure8": (
        np.array([_x1, -_x1, np.zeros(3)]),
        np.array([-_v3 / 2, -_v3 / 2, _v3]),
    ),
    "moth1": _suvakov(0.46444, 0.39606),
}
EPS_RANGE = (
    1e-3,
    0.2,
)  # 擾動大小，對數均勻取樣：太小 → 整段都規律；太大 → 一開始就混沌


def sun_ic(seed: int):
    """回傳 (m, r, v, info)：週期解加擾動，轉到質心座標。"""
    rng = np.random.default_rng(seed)
    name = list(BASE_ORBITS)[seed % len(BASE_ORBITS)]
    r0, v0 = BASE_ORBITS[name]
    eps = float(np.exp(rng.uniform(*np.log(EPS_RANGE))))
    m = 1 + eps * rng.uniform(-1, 1, 3)  # 小說的三顆太陽並不相同
    r = r0 + eps * rng.normal(0, 0.3, (3, 3)) * np.array([1, 1, 0.3])
    v = v0 + eps * rng.normal(0, 0.3, (3, 3)) * np.array([1, 1, 0.3])
    r -= (m[:, None] * r).sum(0) / m.sum()
    v -= (m[:, None] * v).sum(0) / m.sum()
    return m, r, v, dict(base=name, eps=eps)


def planet_ic(m, r, v, seed: int):
    """行星：近圓軌道環繞某顆太陽（host），半徑、相位、順逆行、傾角隨機。"""
    rng = np.random.default_rng(seed)
    host = int(rng.integers(3))
    dmin = min(np.linalg.norm(r[host] - r[j]) for j in range(3) if j != host)
    a_p = rng.uniform(0.06, 0.3) * dmin  # 太近 → 被潮汐鎖死沒戲；太遠 → 立刻被拉走
    phi = rng.uniform(0, 2 * np.pi)
    inc = rng.normal(0, 0.15)
    sense = rng.choice([-1, 1])
    e_r = np.array([np.cos(phi), np.sin(phi), 0])
    e_t = sense * np.array(
        [-np.sin(phi) * np.cos(inc), np.cos(phi) * np.cos(inc), np.sin(inc)]
    )
    rp = r[host] + a_p * e_r
    vp = v[host] + np.sqrt(m[host] / a_p) * e_t
    y0 = np.concatenate([r.ravel(), rp, v.ravel(), vp])
    return y0, host


def integrate(m, y0, t_end, n_samples):
    t_eval = np.linspace(0, t_end, n_samples)
    sol = solve_ivp(
        rhs,
        (0, t_end),
        y0,
        args=(m,),
        method="DOP853",
        rtol=RTOL,
        atol=ATOL,
        t_eval=t_eval,
    )
    return sol


def analyse(t, Y, m, host):
    """回傳劇情統計；任何硬性條件不符時回傳 None。"""
    r = Y[:, :12].reshape(-1, 4, 3)
    sun, planet = r[:, :3], r[:, 3]
    com = (m[None, :, None] * sun).sum(1) / m.sum()
    if np.max(np.linalg.norm(r - com[:, None], axis=2)) > R_VIEW:
        return None
    for i in range(3):
        for j in range(i + 1, 3):
            if np.min(np.linalg.norm(sun[:, i] - sun[:, j], axis=1)) < R_SUN_COLLIDE:
                return None
    d = np.linalg.norm(sun - planet[:, None], axis=2)  # (T,3) 行星-太陽距離
    if d.min() < R_BURN:
        return None
    dominant = np.argmax(m[None] / d**2, axis=1)
    # 主導太陽的連續區段，去掉短於 MIN_PHASE 的抖動
    dt = t[1] - t[0]
    phases = []
    start = 0
    for k in range(1, len(t) + 1):
        if k == len(t) or dominant[k] != dominant[start]:
            if (k - start) * dt >= MIN_PHASE:
                if phases and phases[-1][0] == dominant[start]:
                    phases[-1][2] = t[k - 1]
                else:
                    phases.append([int(dominant[start]), t[start], t[k - 1]])
            start = k
    close = d < R_CLOSE
    suns_approached = int(np.sum(close.any(0)))
    triple = np.all(d < R_TRIPLE, axis=1)
    far = np.all(d > R_FAR, axis=1)
    stable_open = (
        phases[0][2] - phases[0][1] if phases and phases[0][0] == host else 0.0
    )
    return dict(
        handoffs=len(phases) - 1,
        suns_dominant=len({p[0] for p in phases}),
        suns_approached=suns_approached,
        triple_time=float(triple.sum() * dt),
        far_time=float(far.sum() * dt),
        stable_open=float(stable_open),
        min_planet_sun=float(d.min()),
        phases=phases,
    )


def score(s):
    if s is None or s["suns_dominant"] < 3 or s["suns_approached"] < 3:
        return -np.inf
    # 易手次數是主軸；三日凌空、飛星、恆紀元開場各給獎勵，但都設上限避免單一項目主導
    return (
        min(s["handoffs"], 8)
        + 2 * min(s["triple_time"], 1.5)
        + 1.5 * min(s["far_time"], 2.0)
        + 1.5 * min(s["stable_open"], 4.0)
    )


def sun_rhs(t, y, m):
    r = y[:9].reshape(3, 3)
    a = np.zeros((3, 3))
    for i in range(3):
        for j in range(3):
            if i != j:
                d = r[j] - r[i]
                a[i] += m[j] * d / np.linalg.norm(d) ** 3
    return np.concatenate([y[9:], a.ravel()])


def evaluate_suns(args):
    """第一階段：太陽系統整段時間不相撞、不解體。回傳最小太陽間距（越大越安全）。"""
    seed, t_end = args
    m, r, v, _ = sun_ic(seed)
    sol = solve_ivp(
        sun_rhs,
        (0, t_end),
        np.concatenate([r.ravel(), v.ravel()]),
        args=(m,),
        method="DOP853",
        rtol=1e-9,
        atol=1e-11,
        t_eval=np.linspace(0, t_end, 3000),
    )
    if not sol.success:
        return seed, None
    R = sol.y[:9].T.reshape(-1, 3, 3)
    if np.linalg.norm(R, axis=2).max() > R_VIEW:  # 質心在原點且守恆
        return seed, None
    dss = min(
        np.linalg.norm(R[:, i] - R[:, j], axis=1).min()
        for i in range(3)
        for j in range(i + 1, 3)
    )
    return seed, (dss if dss > R_SUN_COLLIDE else None)


def evaluate(args):
    """第二階段：給定太陽 seed 與行星 seed，積分四體並評分。"""
    sun_seed, pl_seed, t_end = args
    m, r, v, _ = sun_ic(sun_seed)
    y0, host = planet_ic(m, r, v, pl_seed)
    sol = integrate(m, y0, t_end, 3000)
    if not sol.success:
        return sun_seed, pl_seed, -np.inf, None
    s = analyse(sol.t, sol.y.T, m, host)
    return sun_seed, pl_seed, score(s), s


def remap_frames(t, Y, n_frames, slow_floor=0.25):
    """接近時放慢：dt/ds ∝ clamp(d_min / (2·R_CLOSE), slow_floor, 1)，d_min 為行星到最近太陽的距離。"""
    r = Y[:, :12].reshape(-1, 4, 3)
    d = np.linalg.norm(r[:, :3] - r[:, 3:4], axis=2).min(1)
    rate = np.clip(d / (2 * R_CLOSE), slow_floor, 1.0)  # 每單位動畫時間推進的模擬時間
    s = np.concatenate([[0], np.cumsum(np.diff(t) / 0.5 / (rate[1:] + rate[:-1]))])
    s_frames = np.linspace(0, s[-1], n_frames)
    t_frames = np.interp(s_frames, s, t)
    return t_frames


def brief(s):
    return {
        k: (round(v, 2) if isinstance(v, float) else v)
        for k, v in s.items()
        if k != "phases"
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sun-trials", type=int, default=400)
    ap.add_argument("--top-suns", type=int, default=12, help="進入第二階段的太陽系統數")
    ap.add_argument(
        "--planet-trials", type=int, default=150, help="每個太陽系統嘗試的行星軌道數"
    )
    ap.add_argument("--t-end", type=float, default=30.0)
    ap.add_argument(
        "--min-eps", type=float, default=0.0, help="只保留擾動 ≥ 此值的太陽系統"
    )
    ap.add_argument(
        "--out", default="frames", help="輸出檔名（data/<out>.npz / .json）"
    )
    ap.add_argument("--frames", type=int, default=1350, help="45 s @ 30 fps")
    ap.add_argument(
        "--seed",
        type=int,
        nargs=2,
        default=None,
        metavar=("SUN", "PLANET"),
        help="跳過搜尋",
    )
    a = ap.parse_args()

    if a.seed is None:
        with ProcessPoolExecutor() as ex:
            suns = [
                r
                for r in ex.map(
                    evaluate_suns,
                    [(s, a.t_end) for s in range(a.sun_trials)],
                    chunksize=8,
                )
                if r[1] is not None and sun_ic(r[0])[3]["eps"] >= a.min_eps
            ]
            # 依擾動 ε 排序後等距挑選：若依安全距離挑，會全是 ε 極小、整段規律而無戲的系統
            suns.sort(key=lambda r: sun_ic(r[0])[3]["eps"])
            pick = np.unique(
                np.linspace(0, len(suns) - 1, a.top_suns).round().astype(int)
            )
            eps_ok = [sun_ic(r[0])[3]["eps"] for r in suns]
            print(
                f"=== Stage 1: {len(suns)}/{a.sun_trials} sun systems stay bounded and collision-free"
                f" (eps {min(eps_ok, default=0):.3g}..{max(eps_ok, default=0):.3g}) ==="
            )
            if not suns:
                raise SystemExit(
                    "沒有太陽系統通過第一階段：增加 --sun-trials 或縮短 --t-end"
                )
            jobs = [
                (ss, ps, a.t_end)
                for ss, _ in (suns[i] for i in pick)
                for ps in range(a.planet_trials)
            ]
            results = list(ex.map(evaluate, jobs, chunksize=8))
        ok = sorted([r for r in results if np.isfinite(r[2])], key=lambda r: -r[2])
        print(
            f"=== Stage 2: {len(ok)}/{len(jobs)} planet orbits pass hard constraints ==="
        )
        for ss, ps, sc, s in ok[:5]:
            print(f"sun={ss:4d} planet={ps:4d} score={sc:5.2f} {brief(s)}")
        if not ok:
            raise SystemExit("沒有行星軌道通過硬性條件：放寬門檻或增加 trials")
        sun_seed, pl_seed = ok[0][0], ok[0][1]
    else:
        sun_seed, pl_seed = a.seed

    m, r, v, info = sun_ic(sun_seed)
    print(f"base orbit: {info['base']}, eps={info['eps']:.3g}")
    y0, host = planet_ic(m, r, v, pl_seed)
    sol = integrate(m, y0, a.t_end, 3000)  # 與搜尋相同的呼叫，重現同一條軌道
    s = analyse(sol.t, sol.y.T, m, host)
    assert s is not None, "重跑結果未通過硬性條件（不應發生：積分設定須與搜尋一致）"
    # t_eval 只影響取樣點，不影響步長。取樣夠密（dt=1e-4）讓地面視角的時間重映射可直接內插
    sol = integrate(m, y0, a.t_end, int(a.t_end * 1e4) + 1)
    t, Y = sol.t, sol.y.T
    e0, e1 = energy(Y[0], m), energy(Y[-1], m)
    rel_err = abs((e1 - e0) / e0)
    print(
        f"=== Chosen sun={sun_seed} planet={pl_seed}: sun energy drift {rel_err:.2e} ==="
    )
    assert rel_err < 1e-6, "能量守恆誤差過大，積分結果不可信"
    print("stats:", brief(s))
    print(
        "phases (dominant sun, t_start, t_end):",
        [(p[0], round(p[1], 2), round(p[2], 2)) for p in s["phases"]],
    )

    t_frames = remap_frames(t, Y, a.frames)
    Yf = np.stack([np.interp(t_frames, t, Y[:, k]) for k in range(Y.shape[1])], axis=1)
    pos = Yf[:, :12].reshape(-1, 4, 3)
    out = ROOT / "data" / f"{a.out}.npz"
    np.savez(out, pos=pos, mass=m, t=t_frames, host=host)
    np.savez_compressed(
        ROOT / "data" / f"{a.out}_dense.npz", t=t, y=Y, mass=m, host=host
    )
    meta = dict(
        sun_ic=info,
        sun_seed=sun_seed,
        planet_seed=pl_seed,
        t_end=a.t_end,
        frames=a.frames,
        mass=m.tolist(),
        host=host,
        energy_drift=rel_err,
        stats=brief(s),
        phases=s["phases"],
    )
    (ROOT / "data" / f"{a.out}.json").write_text(
        json.dumps(meta, indent=2, ensure_ascii=False)
    )
    print(f"=== Wrote {out} ({pos.shape[0]} frames) ===")


if __name__ == "__main__":
    main()
