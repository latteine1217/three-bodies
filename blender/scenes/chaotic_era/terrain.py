"""亂紀元荒原的高度場（純 numpy，不依賴 bpy，可單獨執行與測試）。

三個尺度各自處理，最後相加：
  遠山     r > 1.5 km：解析的脊狀雜訊，三圈山脈由近到遠漸高，只決定剪影
  丘陵     ±1536 m 的 1.5 m 方格：脊狀丘陵＋階狀台地，再跑水滴侵蝕刻出溝谷；侵蝕的淤積量＝積沙處
  近景     r < 150 m：直接以函式計算的岩脊、階狀露頭與地殼板塊（方格太粗，表現不出公尺以下的形狀）
座標為 Blender 世界（x 東、y 北、z 上，公尺）；方位角由 +Y 往 +X 量，與 build.py 相同。
"""

import math

import numpy as np

SEED = 20
HALF = 1536.0  # 侵蝕方格涵蓋 ±HALF 公尺
N = 2048
CELL = 2 * HALF / N
R_IN, R_OUT = 0.6, 11000.0  # 放射狀網格半徑數列的首尾
R_EDGE = 9800.0  # 實際只留到這裡：最遠視距（直徑）要小於最近的太陽球面 19718 m（engine/sky.js；test_ce_sky 核對）
# 地標座落處（方位角 deg、距離 m、整平半徑 m）：與 build.py 的 build_pyramid / build_pendulums / build_lake 對應
PADS = {"pyramid": (220.0, 750.0, 150.0), "pendulums": (120.0, 380.0, 190.0), "lake": (237.0, 390.0, 125.0)}
LAKE = (237.0, 390.0, 118.0, 72.0, 3.2)  # 湖泊（方位 deg、距離 m、長半軸、短半軸、最深 m）
LAKE_Z = -0.35  # 湖面高程［公尺］（略低於整平岸緣，形成自然淺岸）
LOW_SUN = (283.0, 26.0, 2.6)  # 日落鏡頭（f1062，太陽仰角 5.4°）的方位、半寬、天際線上限 [deg]


def smooth(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def wrap_deg(a):
    return (a + 180) % 360 - 180


# ---------------------------------------------------------------- 雜訊
class Noise:
    """帶解析導數的 value noise（quintic 內插，256 格週期）。"""

    def __init__(self, seed):
        self.t = np.random.default_rng(seed).random((256, 256)).astype(np.float32) * 2 - 1

    def __call__(self, x, y):
        xi, yi = np.floor(x), np.floor(y)
        fx, fy = x - xi, y - yi
        xi, yi = xi.astype(np.int64) & 255, yi.astype(np.int64) & 255
        x1, y1 = (xi + 1) & 255, (yi + 1) & 255
        a, b, c, d = self.t[xi, yi], self.t[x1, yi], self.t[xi, y1], self.t[x1, y1]
        u, v = fx**3 * (fx * (fx * 6 - 15) + 10), fy**3 * (fy * (fy * 6 - 15) + 10)
        du, dv = 30 * fx**2 * (fx * (fx - 2) + 1), 30 * fy**2 * (fy * (fy - 2) + 1)
        k1, k2, k3 = b - a, c - a, a - b - c + d
        return a + k1 * u + k2 * v + k3 * u * v, du * (k1 + k3 * v), dv * (k2 + k3 * u)


NZ = [Noise(SEED + i) for i in range(6)]


def fbm(x, y, lam, octaves, k=0, gain=0.5, damp=0.0):
    """fBm（約 -1..1）。damp > 0 時陡坡上的細節被抑制：谷底與山脊平滑、坡面多溝，像侵蝕過的地形。"""
    s = np.zeros_like(x)
    a, norm, dx, dy = 1.0, 0.0, 0.0, 0.0
    px, py = x / lam + 13.7 * k, y / lam - 7.3 * k
    for i in range(octaves):
        n, gx, gy = NZ[(k + i) % 6](px, py)
        dx, dy = dx + gx * a, dy + gy * a
        s += a * n / (1 + damp * (dx * dx + dy * dy))
        norm += a
        a *= gain
        px, py = (0.8 * px - 0.6 * py) * 2.03 + 3.1, (0.6 * px + 0.8 * py) * 2.03 + 1.7
    return s / norm * 1.6


def ridged(x, y, lam, octaves, k=0, gain=0.5):
    """脊狀雜訊 0..1：值越高越接近尖銳的稜線；細節只長在高處（低處保持平緩）。"""
    s, a, norm, w = np.zeros_like(x), 1.0, 0.0, 1.0
    px, py = x / lam + 5.1 * k, y / lam + 9.7 * k
    for i in range(octaves):
        r = (1 - np.abs(NZ[(k + i) % 6](px, py)[0])) ** 2.2
        s += a * r * w
        w = np.clip(r * 1.6, 0, 1)
        norm += a
        a *= gain
        px, py = (0.8 * px - 0.6 * py) * 2.07 + 1.3, (0.6 * px + 0.8 * py) * 2.07 + 4.1
    return s / norm


def terrace(h, step, sharp=5.0):
    """把高度壓成一階一階：階面平、階壁陡（沉積岩差異侵蝕的台地）。"""
    q = h / step
    f = q - np.floor(q)
    return step * (np.floor(q) + f**sharp / (f**sharp + (1 - f) ** sharp))


# ---------------------------------------------------------------- 天際線限制
def pad_weight(x, y, name):
    az, d, r = PADS[name]
    cx, cy = d * math.sin(math.radians(az)), d * math.cos(math.radians(az))
    return 1 - smooth(np.hypot(x - cx, y - cy), r, r * 1.7)


def lake_mask(x, y):
    """湖盆凹陷權重 0..1（1 = 湖心最深、0 = 岸外）：橢圓加低頻雜訊扭曲出自然岸線。"""
    az, d, rx, ry, _ = LAKE
    cx, cy = d * math.sin(math.radians(az)), d * math.cos(math.radians(az))
    dx, dy = x - cx, y - cy
    ang = math.radians(-az + 22.0)  # 長軸略斜橫跨鏡頭視線，水面展面較寬
    ca, sa = math.cos(ang), math.sin(ang)
    u = dx * ca - dy * sa + 16.0 * fbm(x, y, 85, 3, 2)
    v = dx * sa + dy * ca + 12.0 * fbm(x, y, 85, 3, 4)
    rr = np.hypot(u / rx, v / ry)
    return 1 - smooth(rr, 0.62, 1.06)


def limit_skyline(z, r, az, cap_deg):
    """自原點（鏡頭都在 4 m 內）看出去的仰角不超過 cap_deg：超過的部分柔和壓縮，稜線起伏仍在。"""
    lim = 1.0 + r * np.tan(np.radians(cap_deg))
    over = np.maximum(z - 0.6 * lim, 0)
    return np.where(z > 0.6 * lim, 0.6 * lim + 0.4 * lim * (1 - np.exp(-over / (0.4 * lim))), z)


def sun_gap(az):
    a, half, _ = LOW_SUN
    return 1 - smooth(np.abs(wrap_deg(az - a)), half * 0.6, half * 1.4)


# ---------------------------------------------------------------- 三個尺度
def far_mountains(x, y):
    """三圈山脈（約 2.8、5.2、8.5 km），越遠越高：各層在霧裡深淺不同，疊成多層剪影。"""
    r, az = np.hypot(x, y), np.degrees(np.arctan2(x, y))
    wx, wy = x + 260 * fbm(x, y, 1500, 3, 1), y + 260 * fbm(x, y, 1500, 3, 2)
    z = 0.0
    for i, (rc, w, amp, lam) in enumerate(((2600, 800, 330, 900), (5000, 1300, 900, 1500), (8500, 2000, 1900, 2300))):
        band = np.exp(-(((r - rc) / w) ** 2))
        # 沿方位的大起伏：山脈有主峰、有埡口，不是一圈等高的牆
        mass = np.clip(0.55 + 0.75 * fbm(x, y, rc * 0.8, 2, 3 + i), 0.12, 1.2)
        rg = ridged(wx, wy, lam, 7, i)
        peak = 0.25 * rg + 0.95 * rg**1.7
        h = amp * mass * peak
        mesa = smooth(fbm(x, y, rc * 0.5, 2, i), 0.05, 0.3) * (i < 2)  # 部分山體是平頂台地
        h = h * (1 - mesa) + mesa * np.minimum(terrace(h * 1.25, amp * 0.16, 6), amp * 0.62)
        z = np.maximum(z, band * h)
    z = z + smooth(r, 1300, 3000) * 25 * fbm(x, y, 700, 5, 2)
    cap = 11.0 * (1 - sun_gap(az)) + LOW_SUN[2] * sun_gap(az)
    return limit_skyline(z, r, az, cap)


def hills(x, y):
    """中景：侵蝕丘陵、階狀台地與岩柱（侵蝕前）。"""
    r, az = np.hypot(x, y), np.degrees(np.arctan2(x, y))
    wx, wy = x + 30 * fbm(x, y, 180, 3, 4), y + 30 * fbm(x, y, 180, 3, 5)
    grow = smooth(r, 20, 170)
    big = smooth(r, 140, 800)
    z = grow * (12.0 * ridged(wx, wy, 85, 5, 1) - 4.5)
    z += (0.25 * grow + 0.75 * big) * (120 * ridged(wx, wy, 420, 7, 2) ** 1.6 - 14)
    # 台地：低頻雜訊過門檻後抬升，邊緣成階
    m = smooth(fbm(wx, wy, 330, 4, 0, damp=0.15), 0.10, 0.34)
    z += m * smooth(r, 130, 500) * (20 + 42 * big)
    st = terrace(z + 1.5 * fbm(x, y, 60, 3, 3), 5.5, 4)
    z = z * 0.35 + st * 0.65
    cap = 5.6 - 3.0 * sun_gap(az)
    for name, half, c in (("pyramid", 11.0, 0.35), ("lake", 14.0, 0.25), ("pendulums", 24.0, 0.6)):  # 地標前方的視線走廊保持低平
        a, d, _ = PADS[name]
        w = (1 - smooth(np.abs(wrap_deg(az - a)), half * 0.7, half * 1.5)) * (1 - smooth(r, d, d * 1.5))
        cap = cap * (1 - w) + c * w
    # 上限本身也起伏：否則被壓縮的方位（日落方向）天際線會是一條平滑的線
    z = limit_skyline(z, r, az, cap * (0.45 + 0.75 * ridged(wx, wy, 230, 5, 4)))
    for name in PADS:
        w = pad_weight(x, y, name)
        z = z * (1 - w) + (0.8 * fbm(x, y, 60, 4, 1)) * w
    return z


def near_detail(x, y):
    """近景：低矮岩脊與階狀露頭、地殼板塊的高低差。鏡頭所在的 6 m 內只留公分級起伏。"""
    r = np.hypot(x, y)
    wx, wy = x + 2.2 * fbm(x, y, 9, 3, 1), y + 2.2 * fbm(x, y, 9, 3, 2)
    a = smooth(r, 5, 20) * (1 - smooth(r, 90, 170))
    # 岩脊：同一走向（主導風向與岩層走向）拉長，像被風蝕出的一排排矮脊
    ux, uy = 0.82 * wx + 0.57 * wy, (-0.57 * wx + 0.82 * wy) * 2.3
    rg = ridged(ux, uy, 21, 6, 3)
    crop = smooth(fbm(x, y, 34, 3, 4), -0.22, 0.22)  # 露頭成群，其間是低平的積沙地
    h = a * crop * (3.2 * rg**1.7)
    h = 0.4 * h + 0.6 * terrace(h + 0.10 * fbm(x, y, 3, 3, 5), 0.42, 5)
    lim = 0.35 + 0.055 * r  # 鏡頭高僅 1 m：近處露頭不高過視線太多
    h = lim * np.tanh(h / lim)
    h += smooth(r, 8, 30) * (1 - smooth(r, 90, 170)) * 0.9 * fbm(x, y, 38, 3, 2)  # 緩起伏：低處積沙
    h += (0.25 + 0.75 * a) * smooth(r, 3, 10) * 0.16 * fbm(x, y, 5.0, 5, 0, damp=0.3)
    h += smooth(r, 1.5, 6) * 0.035 * fbm(x, y, 0.8, 4, 2)
    for name in PADS:
        h = h * (1 - 0.8 * pad_weight(x, y, name))
    return h


# ---------------------------------------------------------------- 水滴侵蝕
def blur(a, n=1):
    for _ in range(n):
        for ax in (0, 1):
            a = 0.25 * np.roll(a, 1, ax) + 0.5 * a + 0.25 * np.roll(a, -1, ax)
    return a


def erode(z, drops=1_400_000, batch=70_000, steps=70, seed=3):
    """水滴侵蝕（每批同時走 batch 顆，批與批之間才更新地形）。高度以格為單位計算，回傳 (高度, 淤積量, 侵蝕量)［公尺］。"""
    rng = np.random.default_rng(seed)
    h = (z / CELL).astype(np.float64)
    dep, ero = np.zeros_like(h), np.zeros_like(h)
    n = h.shape[0]
    INERTIA, CAP, MINS, ERO, DEP, EVAP, G = 0.08, 5.0, 0.008, 0.28, 0.25, 0.018, 4.0
    for _ in range(drops // batch):
        px, py = rng.uniform(2, n - 3, batch), rng.uniform(2, n - 3, batch)
        dx, dy = np.zeros(batch), np.zeros(batch)
        sp, water, sed = np.ones(batch), np.ones(batch), np.zeros(batch)
        flat, d_flat, e_flat = h.ravel(), dep.ravel(), ero.ravel()
        acc = np.zeros(n * n)
        for _s in range(steps):
            ix, iy = px.astype(np.int64), py.astype(np.int64)
            u, v = px - ix, py - iy
            k = ix * n + iy
            a, b, c, d = flat[k], flat[k + n], flat[k + 1], flat[k + n + 1]
            gx, gy = (b - a) * (1 - v) + (d - c) * v, (c - a) * (1 - u) + (d - b) * u
            h0 = a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v
            dx, dy = dx * INERTIA - gx * (1 - INERTIA), dy * INERTIA - gy * (1 - INERTIA)
            ln = np.hypot(dx, dy) + 1e-9
            dx, dy = dx / ln, dy / ln
            px, py = np.clip(px + dx, 1, n - 3), np.clip(py + dy, 1, n - 3)
            jx, jy = px.astype(np.int64), py.astype(np.int64)
            s, t = px - jx, py - jy
            q = jx * n + jy
            h1 = (flat[q] * (1 - s) + flat[q + n] * s) * (1 - t) + (flat[q + 1] * (1 - s) + flat[q + n + 1] * s) * t
            dh = h1 - h0
            cap = np.maximum(-dh, MINS) * sp * water * CAP
            up = dh > 0
            drop = np.where(up, np.minimum(dh, sed), np.where(sed > cap, (sed - cap) * DEP, 0))
            take = np.where(~up & (sed <= cap), np.minimum((cap - sed) * ERO, -dh), 0)
            sed += take - drop
            amt = drop - take
            for off, w in ((0, (1 - u) * (1 - v)), (n, u * (1 - v)), (1, (1 - u) * v), (n + 1, u * v)):
                acc += np.bincount(k + off, amt * w, n * n)
                if off == 0:
                    d_flat += np.bincount(k, drop, n * n)
                    e_flat += np.bincount(k, take, n * n)
            sp = np.sqrt(np.maximum(sp * sp - dh * G, 0.01))
            water *= 1 - EVAP
        # 同一批很多水滴走同一條溝時一次挖太深：限制每批每格的變化，並輕微平滑（崩塌）
        h = h + np.clip(blur(acc.reshape(n, n)), -0.35, 0.35)
    return h * CELL, blur(dep, 2) * CELL, blur(ero, 1) * CELL


# ---------------------------------------------------------------- 高度場
def bspline(grid, x, y):
    """三次 B-spline 取樣（C2 連續）：近處網格間距 10 cm，雙線性會露出 1.5 m 的折面。"""
    n = grid.shape[0]
    gx, gy = np.clip((x + HALF) / CELL - 0.5, 1, n - 3), np.clip((y + HALF) / CELL - 0.5, 1, n - 3)
    ix, iy = gx.astype(np.int64), gy.astype(np.int64)
    u, v = gx - ix, gy - iy

    def w(t):
        return ((1 - t) ** 3 / 6, (3 * t**3 - 6 * t**2 + 4) / 6, (-3 * t**3 + 3 * t**2 + 3 * t + 1) / 6, t**3 / 6)

    out = 0.0
    wv = w(v)
    for i, wi in enumerate(w(u)):
        for j, wj in enumerate(wv):
            out = out + wi * wj * grid[ix + i - 1, iy + j - 1]
    return out


class Terrain:
    def __init__(self):
        c = (np.arange(N) + 0.5) * CELL - HALF
        X, Y = np.meshgrid(c, c, indexing="ij")
        self.X, self.Y = X, Y
        R = np.hypot(X, Y)
        edge = smooth(np.maximum(np.abs(X), np.abs(Y)), 1150, 1500)
        far = far_mountains(X, Y)
        z, dep, ero = erode(hills(X, Y) * (1 - edge) + np.maximum(far, 0) * smooth(R, 900, 1500))
        # 侵蝕只在方格內做；邊緣淡回解析的遠山，接縫處高度連續
        self.grid = z * (1 - edge) + far * edge
        self.dep, self.ero = dep * (1 - edge), ero * (1 - edge)

    def height(self, x, y):
        r = np.hypot(x, y)
        edge = smooth(np.maximum(np.abs(x), np.abs(y)), 1150, 1500)
        z = np.where(edge < 1, bspline(self.grid, x, y) * smooth(r, 9, 45), 0.0)
        base = z * (1 - edge) + far_mountains(x, y) * edge + near_detail(x, y)
        return base - LAKE[4] * lake_mask(x, y)

    def maps(self, half, n):
        """俯視貼圖 (n, n, 4) uint8：法線 xy、積沙 0..1、凹處遮蔽 0..1（1 = 開闊）。第一軸 = y（北為正）、第二軸 = x。"""
        cell = 2 * half / n
        c = (np.arange(n) + 0.5) * cell - half
        X, Y = np.meshgrid(c, c)
        z = np.concatenate([self.height(X[i : i + 256], Y[i : i + 256]) for i in range(0, n, 256)])
        gy, gx = np.gradient(z, cell)
        ln = np.sqrt(gx**2 + gy**2 + 1)
        slope = 1 - 1 / ln
        # 凹處：與周圍平均高度差（多尺度），低於周圍＝凹
        occ, b = np.zeros_like(z), z
        for k in range(5):
            step = 2**k
            for _ in range(3):
                b = sum(np.roll(b, s, ax) for s in (-step, step) for ax in (0, 1)) / 4 * 0.5 + b * 0.5
            occ += (b - z) / (cell * step * 2.2) * 0.2
        relief = np.clip(0.5 - 1.8 * occ, 0, 1)
        dep = bspline(self.dep, X, Y)
        # 積沙：淤積處與凹處、坡度小於休止角（~33°，1 - cos = 0.16）
        sand = smooth(dep, 0.15, 1.6) * 0.75 + smooth(0.55 - relief, 0.0, 0.25) * 0.6
        sand = np.clip(sand, 0, 1) * (1 - smooth(slope, 0.05, 0.15))
        out = np.stack([-gx / ln * 0.5 + 0.5, -gy / ln * 0.5 + 0.5, sand, relief], -1)
        return np.round(np.clip(out, 0, 1) * 255).astype(np.uint8)


N_ANG, N_RAD = 900, 700  # 放射狀網格的方位數與半徑數（截到 R_EDGE 之前）


def polar_radii(n_rad=N_RAD):
    r = np.geomspace(R_IN, R_OUT, n_rad)
    return r[r <= R_EDGE]


def polar_mesh(terrain, n_ang=N_ANG, n_rad=N_RAD):
    """放射狀網格：相鄰頂點的張角固定（0.4° × 徑向 1.4%），螢幕上的密度由近到遠大致相同。
    回傳 (頂點, 四邊形, 中心三角形扇)。頂點順序與面的切法改變時，網頁端 terrain_mesh.js 要一起改。"""
    r = polar_radii(n_rad)
    n_rad = len(r)
    a = np.arange(n_ang) * 2 * np.pi / n_ang
    Rr, A = np.meshgrid(r, a, indexing="ij")
    x, y = (Rr * np.sin(A)).ravel(), (Rr * np.cos(A)).ravel()
    x, y = np.append(x, 0.0), np.append(y, 0.0)
    v = np.stack([x, y, terrain.height(x, y)], 1)
    i, j = np.meshgrid(np.arange(n_rad - 1), np.arange(n_ang), indexing="ij")
    j1 = (j + 1) % n_ang
    q = np.stack([i * n_ang + j, i * n_ang + j1, (i + 1) * n_ang + j1, (i + 1) * n_ang + j], -1).reshape(-1, 4)
    k = np.arange(n_ang)
    fan = np.stack([np.full(n_ang, n_rad * n_ang), (k + 1) % n_ang, k], 1)
    return v, q, fan


def save_heights(path, heights, radii, n_ang=N_ANG):
    """網頁用的高度檔：x、y 與三角形都能由半徑數列與方位數重建（web 的 terrain_mesh.js），只存高度。
    格式（little-endian）："TRH1"、uint32 方位數、uint32 環數、uint32 0，float64 半徑 × 環數，float32 高度 ×（環數 × 方位數 + 中心點）。"""
    heights = np.asarray(heights, "<f4")
    if len(heights) != len(radii) * n_ang + 1:
        raise ValueError(f"高度 {len(heights)} 個，與網格 {len(radii)} 環 × {n_ang} 方位 + 1 不符")
    with open(path, "wb") as f:
        f.write(b"TRH1" + np.array([n_ang, len(radii), 0], "<u4").tobytes())
        f.write(np.asarray(radii, "<f8").tobytes() + heights.tobytes())


# ---------------------------------------------------------------- 地殼裂縫（可無縫重複）
CRACK_TILE, CRACK_CELLS = 48.0, 16  # 48 m 內 16 格：板塊約 3 m


def crack_map(n=2048):
    """龜裂網 (n, n, 4) uint8：主裂縫到邊距離、細裂到邊距離（格為單位，×4 存）、板塊編號亂數、細板塊編號亂數。
    以 Voronoi 格邊距離計算，雜訊扭曲座標讓裂縫不是直線；全部以 CRACK_TILE 為週期。熔岩也走同一張裂縫網。"""
    c = (np.arange(n) + 0.5) / n
    X, Y = np.meshgrid(c, c)
    rng = np.random.default_rng(5)

    def pnoise(period, k):  # 週期 value noise
        t = np.random.default_rng(50 + k).random((period, period))
        x, y = X * period, Y * period
        xi, yi = x.astype(int), y.astype(int)
        u, v = x - xi, y - yi
        u, v = u * u * (3 - 2 * u), v * v * (3 - 2 * v)
        x1, y1 = (xi + 1) % period, (yi + 1) % period
        return (t[yi, xi] * (1 - u) + t[yi, x1] * u) * (1 - v) + (t[y1, xi] * (1 - u) + t[y1, x1] * u) * v

    wx = sum((pnoise(p, 2 * i) - 0.5) * a for i, (p, a) in enumerate(((16, 0.7), (48, 0.32), (128, 0.14), (320, 0.05))))
    wy = sum(
        (pnoise(p, 2 * i + 1) - 0.5) * a for i, (p, a) in enumerate(((16, 0.7), (48, 0.32), (128, 0.14), (320, 0.05)))
    )

    def voronoi(cells, warp):
        pts, ids = rng.random((cells, cells, 2)), rng.random((cells, cells))
        x, y = X * cells + wx * warp, Y * cells + wy * warp
        xi, yi = np.floor(x).astype(int), np.floor(y).astype(int)
        best, mx, my, cid = np.full(x.shape, 9.0), 0 * x, 0 * x, 0 * x
        offs = [(i, j) for i in range(-2, 3) for j in range(-2, 3)]
        rel = []
        for i, j in offs:
            p = pts[(yi + j) % cells, (xi + i) % cells]
            rx, ry = xi + i + p[..., 0] - x, yi + j + p[..., 1] - y
            rel.append((rx, ry))
            d = rx * rx + ry * ry
            m = d < best
            best = np.where(m, d, best)
            mx, my = np.where(m, rx, mx), np.where(m, ry, my)
            cid = np.where(m, ids[(yi + j) % cells, (xi + i) % cells], cid)
        e = np.full(x.shape, 9.0)
        for rx, ry in rel:
            ex, ey = rx - mx, ry - my
            ln = np.hypot(ex, ey)
            e = np.where(
                ln > 1e-6, np.minimum(e, (0.5 * (mx + rx) * ex + 0.5 * (my + ry) * ey) / np.maximum(ln, 1e-6)), e
            )
        return e, cid

    e1, id1 = voronoi(CRACK_CELLS, 1.0)
    e2, id2 = voronoi(CRACK_CELLS * 4, 1.6)
    return np.round(np.clip(np.stack([e1 * 4, e2 * 4, id1, id2], -1), 0, 1) * 255).astype(np.uint8)


if __name__ == "__main__":  # 預覽：uv run --with pillow python terrain.py OUT_DIR
    import sys
    import time

    from PIL import Image

    t0 = time.time()
    T = Terrain()
    print("terrain", round(time.time() - t0, 1), "s, z", T.grid.min().round(1), T.grid.max().round(1))
    for nm, half in (("mid", HALF), ("near", 64.0)):
        m = T.maps(half, 1024)[::-1].astype(float) / 255
        nx, ny = m[..., 0] * 2 - 1, m[..., 1] * 2 - 1
        nz = np.sqrt(np.clip(1 - nx * nx - ny * ny, 0, 1))
        sh = np.clip(-0.6 * nx + 0.5 * ny + 0.55 * nz, 0, 1)
        im = np.concatenate(
            [np.repeat(sh[..., None], 3, 2), np.repeat(m[..., 2:3], 3, 2), np.repeat(m[..., 3:4], 3, 2)], 1
        )
        Image.fromarray((im * 255).astype(np.uint8)).save(f"{sys.argv[1]}/map_{nm}.jpg")
    v, q, fan = polar_mesh(T)
    el = np.degrees(np.arctan2(v[:-1, 2] - 1.7, np.hypot(v[:-1, 0], v[:-1, 1]))).reshape(-1, 900)
    print("skyline elevation deg per 15 az:", el[60:].max(0).reshape(60, 15).max(1).round(1)[:].tolist())
    r = np.hypot(v[:, 0], v[:, 1])
    print("z r<4:", v[r < 4, 2].min(), v[r < 4, 2].max(), "total", round(time.time() - t0, 1), "s")
