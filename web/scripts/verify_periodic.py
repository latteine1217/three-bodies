"""週期解資料庫（src/scenes/simulator/periodic.js）的獨立驗證，不使用模擬器的 nbody.js。

用法（在 web/）：uv run --with scipy python scripts/verify_periodic.py [--no-planet]
初始條件取自 buildPreset()，即模擬器實際使用的值。以 DOP853 積分（閉合 rtol 1e-13，含行星的長時間推演 1e-12）對三顆太陽推演一個週期，輸出：
  回歸誤差  終點與起點的 (位置, 速度) 12 維向量差的長度；上限為 periodic.js 的 tol（未填為 1e-6）
  能量      初始總能量，以及積分前後的相對誤差（確認回歸誤差不是積分器造成的）
  最近距離  一個週期內任兩顆太陽的最小距離
  行星      加入試驗行星後積分 5 個週期，墜毀或甩出的時間（週期數）；須 ≥ 3
任一項不合格時結束碼為 1。
"""
import json
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from scipy.integrate import solve_ivp

PLANET_PERIODS = 5     # 行星積分長度
PLANET_MIN = 3         # 行星至少存活的週期數
R_SUN, BURN = 0.02, 1.75   # 與 nbody.js 相同：質量 1 的太陽半徑、墜毀距離對半徑的倍數
R_LOST = 25            # 離質心超過此距離視為甩出

EXPORT = """
import { PERIODIC } from './src/scenes/simulator/periodic.js';
import { buildPreset } from './src/scenes/simulator/presets.js';
console.log(JSON.stringify(PERIODIC.map((o) => ({ ...o, init: buildPreset(o.id).init }))));
"""


def rhs(mass):
    n_sun = len(mass)

    def f(_, y):
        x = y[: y.size // 2].reshape(-1, 3)
        a = np.zeros_like(x)
        for i in range(n_sun):
            for j in range(i + 1, len(x)):
                d = x[j] - x[i]
                q = (d @ d) ** -1.5
                a[j] -= mass[i] * q * d
                if j < n_sun:
                    a[i] += mass[j] * q * d
        return np.concatenate([y[y.size // 2 :], a.ravel()])

    return f


def energy(mass, y):
    x, v = y.reshape(2, 3, 3)
    pot = sum(mass[i] * mass[j] / np.linalg.norm(x[i] - x[j]) for i in range(3) for j in range(i + 1, 3))
    return 0.5 * mass @ (v**2).sum(1) - pot


# 閉合檢查用 rtol 1e-13：1e-12 時 iia_4 途中交會到 1.7e-3，積分誤差被放大到 1.0e-6，與門檻同量級；初始條件本身在 30 位數積分下閉合到 4e-13
def integrate(mass, y0, t, rtol, events=None):
    s = solve_ivp(rhs(mass), (0, t), y0, method="DOP853", rtol=rtol, atol=rtol / 10, events=events)
    if not s.success:
        raise RuntimeError(s.message)
    return s


def check(o):
    mass = np.array(o["init"]["mass"], float)
    x, v = (np.array(o["init"][k], float) for k in ("pos", "vel"))
    y0 = np.concatenate([x[:3].ravel(), v[:3].ravel()])
    s = integrate(mass, y0, o["T"], 1e-13)
    p = s.y[:9].reshape(3, 3, -1)
    e0 = energy(mass, y0)
    out = {
        "err": float(np.linalg.norm(s.y[:, -1] - y0)),
        "tol": o.get("tol", 1e-6),
        "E": e0,
        "dE": abs(energy(mass, s.y[:, -1]) / e0 - 1),
        "dmin": min(float(np.linalg.norm(p[i] - p[j], axis=0).min()) for i, j in ((0, 1), (0, 2), (1, 2))),
    }
    if "--no-planet" in sys.argv:
        return o, out
    events = [lambda t, y: np.linalg.norm(y[9:12]) - R_LOST]
    for i in range(3):
        burn = BURN * R_SUN * mass[i] ** 0.8
        events.append(lambda t, y, i=i, burn=burn: np.linalg.norm(y[9:12] - y[3 * i : 3 * i + 3]) - burn)
    for e in events:
        e.terminal = True
    s = integrate(mass, np.concatenate([x.ravel(), v.ravel()]), PLANET_PERIODS * o["T"], 1e-12, events)
    d = [np.linalg.norm(s.y[9:12] - s.y[3 * i : 3 * i + 3], axis=0).min() for i in range(3)]
    out |= {"planet": s.t[-1] / o["T"], "alive": s.status == 0, "pmin": float(min(d))}
    return o, out


def main():
    web = Path(__file__).resolve().parent.parent
    orbits = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", EXPORT], cwd=web))
    failed = 0
    with ProcessPoolExecutor() as pool:
        for o, r in pool.map(check, orbits):
            ok = r["err"] <= r["tol"] and r.get("planet", PLANET_MIN) >= PLANET_MIN
            failed += not ok
            line = (
                f"{'PASS' if ok else 'FAIL'}  {o['id']:12} T={o['T']:<13.10g} 回歸誤差={r['err']:.1e} (≤{r['tol']:.0e})"
                f"  E={r['E']:+.6f} dE={r['dE']:.0e}  最近距離={r['dmin']:.4f}"
            )
            if "planet" in r:
                line += f"  行星存活 {'≥' if r['alive'] else ''}{r['planet']:.1f}T（最近太陽 {r['pmin']:.2f}）"
            print(line, flush=True)
    print(f"\nFAIL ({failed}/{len(orbits)})" if failed else f"\nALL PASS ({len(orbits)})")
    return failed > 0


if __name__ == "__main__":
    sys.exit(main())
