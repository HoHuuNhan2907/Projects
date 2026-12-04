# -*- coding: utf-8 -*-
"""
vehsim.py - mô phỏng xe chạy TRÊN MÁY CHỦ, dùng chung cho mọi người chơi cùng một màn.

- Mỗi màn (campus_ute, ho_guom..., cau_rong...) có một VehicleSim riêng, đọc đường + vật cản từ levels/data/<id>.json.
- Hỗ trợ cả xe AI tự hành, xe đỗ ven đường (hạt giống cố định theo id màn), và xe do người chơi lái (bicycle model).
- Kết quả gửi cho mọi máy dưới dạng {"type":"veh","v":[[id,tên,x,z,yaw,v,driver_id],...]}.
  Xe có người lái được phát ở 30 Hz, các xe còn lại ở 15 Hz.
Toạ độ: x = Đông, z = Nam (giống game.js / vehicles.js).
"""
import math
import random
import json
import zlib

# tên: (chiều dài m, nửa chiều rộng m, loại, trọng số)  -- khớp TYPES trong vehicles.js
TYPES = {
    'Taxi':       (4.6, 0.95, 'car', 3),
    'NormalCar1': (4.4, 0.95, 'car', 5),
    'NormalCar2': (4.2, 0.95, 'car', 5),
    'SUV':        (4.8, 1.00, 'car', 3),
    'SportsCar':  (4.4, 0.95, 'car', 1),
    'Cop':        (4.6, 0.95, 'car', 1),
    'Ambulance':  (5.0, 1.00, 'car', 1),
    'Bus':        (7.5, 1.30, 'bus', 2),
    'SchoolBus':  (7.0, 1.30, 'bus', 1),
    'Bicycle':    (1.8, 0.35, 'bike', 1),
}

N_MOVING = 45
N_BIKES = 8
N_PARKED = 140
N_LIGHTS = 40
BRAKE = 7.0          # m/s^2 - gia tốc phanh AI
STOP_GAP = 2.2       # m - dừng cách người ít nhất từng này (tính từ đầu xe)
SLOW_AHEAD = 16.0    # m - bắt đầu giảm tốc khi có người phía trước trong khoảng này
SLOW_SIDE = 2.5      # m - độ rộng "vùng thận trọng" ngoài thân xe
STOP_SIDE = 0.9      # m - độ rộng "vùng phải dừng" ngoài thân xe
NEAR_R = 7.0         # m - người trong bán kính này (bất kể hướng) -> xe chạy chậm lại
DEADLOCK_TIME = 4.0  # s - thời gian kẹt lâu trước khi thử lùi / quay đầu tìm lối khác

GRID_CELL = 24.0     # ô lưới không gian (m) cho vật cản tĩnh & xe cộ
ROAD_CELL = 16.0     # ô lưới tìm mặt đường / cầu
OBB_CHECK_R = 15.0   # chỉ kiểm tra OBB giữa các xe cách nhau <= 15 m

# ---- Thông số lái xe người chơi (có thể chỉnh trực tiếp) ----
DRIVE_MAX_FWD = 18.0          # m/s (~65 km/h)
DRIVE_MAX_REV = 6.0           # m/s (lùi chậm hơn)
DRIVE_ACCEL = 9.0             # m/s^2
DRIVE_BRAKE_DECEL = 16.0      # m/s^2 (phanh S)
DRIVE_HANDBRAKE_DECEL = 26.0  # m/s^2 (phanh gấp Space)
DRIVE_COAST_DECEL = 2.2       # m/s^2 (nhả ga)
DRIVE_MAX_STEER = 0.55        # rad (~31.5 độ)
DRIVE_STEER_RATE = 2.8        # rad/s
DRIVE_STEER_SPEED_ATTEN = 0.035  # giảm góc lái khi chạy nhanh cho đầm xe
DRIVE_ENTER_RANGE = 2.4       # m (nới nhẹ so với 2.0 m client để bù sai số trễ mạng)
DRIVE_INPUT_TIMEOUT = 1.0     # s không có gói input -> tự nhả ga/lái


def _key(x, z):
    return '%d,%d' % (round(x * 10), round(z * 10))


def _norm_angle(a):
    while a > math.pi:
        a -= 2.0 * math.pi
    while a < -math.pi:
        a += 2.0 * math.pi
    return a


def _obb_axes(yaw):
    fx = math.sin(yaw)
    fz = math.cos(yaw)
    return fx, fz, -fz, fx


def _obb_overlap(ax, az, ayaw, alen, ahw, bx, bz, byaw, blen, bhw, pad=0.0):
    """Kiểm tra va chạm 2D OBB (SAT 4 trục) với khoảng đệm pad (m) giữa hai mép xe."""
    dx = bx - ax
    dz = bz - az
    hla = alen * 0.5 + pad
    hwa = ahw + pad
    hlb = blen * 0.5
    hwb = bhw
    max_r = hla + hwa + hlb + hwb
    if abs(dx) > max_r or abs(dz) > max_r:
        return False
    afx, afz, apx, apz = _obb_axes(ayaw)
    bfx, bfz, bpx, bpz = _obb_axes(byaw)
    for ux, uz in ((afx, afz), (apx, apz), (bfx, bfz), (bpx, bpz)):
        proj_d = abs(dx * ux + dz * uz)
        ra = hla * abs(afx * ux + afz * uz) + hwa * abs(apx * ux + apz * uz)
        rb = hlb * abs(bfx * ux + bfz * uz) + hwb * abs(bpx * ux + bpz * uz)
        if proj_d >= ra + rb:
            return False
    return True


def _obb_point_dist(px, pz, vx, vz, vyaw, vlen, vhw):
    """Khoảng cách từ điểm (px, pz) tới mép OBB của xe."""
    fx, fz, rpx, rpz = _obb_axes(vyaw)
    rx = px - vx
    rz = pz - vz
    along = abs(rx * fx + rz * fz)
    side = abs(rx * rpx + rz * rpz)
    da = max(0.0, along - vlen * 0.5)
    ds = max(0.0, side - vhw)
    return math.hypot(da, ds)


def _point_in_poly(x, z, poly):
    c = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, zi = poly[i]
        xj, zj = poly[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi + 1e-12) + xi:
            c = not c
        j = i
    return c


def _seg_dist_sq(px, pz, ax, az, bx, bz):
    dx = bx - ax
    dz = bz - az
    L2 = dx * dx + dz * dz
    t = 0.0 if L2 <= 1e-9 else max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / L2))
    ex = ax + dx * t - px
    ez = az + dz * t - pz
    return ex * ex + ez * ez


def _poly_edge_dist(x, z, poly):
    best = 1e18
    j = len(poly) - 1
    for i in range(len(poly)):
        d2 = _seg_dist_sq(x, z, poly[j][0], poly[j][1], poly[i][0], poly[i][1])
        if d2 < best:
            best = d2
        j = i
    return math.sqrt(best)


def _poly_bbox(poly):
    x0 = min(p[0] for p in poly)
    x1 = max(p[0] for p in poly)
    z0 = min(p[1] for p in poly)
    z1 = max(p[1] for p in poly)
    return (x0, z0, x1, z1)


def _pairs(flat):
    return [(flat[i], flat[i + 1]) for i in range(0, len(flat) - 1, 2)]


class Mover(object):
    __slots__ = (
        'id', 'name', 'r', 'i', 'dir', 'u', 'v', 'vmax', 'lat', 'yaw', 'init',
        'hw', 'len', 'bike', 'x', 'z', 'vx', 'vz', 'stuck',
        'mode', 'home_mode', 'driver_id', 'steer', 'inp_t', 'inp_s', 'inp_b',
        'last_input_t', 'dirty', 'wheelbase'
    )


class VehicleSim(object):
    def __init__(self, level_id, path, seed=None):
        self.level = level_id
        if seed is None:
            seed = (zlib.crc32(level_id.encode('utf-8')) ^ 20260607) & 0xFFFFFFFF
        self.rnd = random.Random(seed)
        self.park_rnd = random.Random((seed ^ 0x9E3779B9) & 0xFFFFFFFF)
        self.roads = []
        self.nodes = {}
        self.movers = []
        self.by_id = {}
        self.driver_map = {}       # driver_cid -> Mover
        self.limit = 1040.0
        self.static_grid = {}      # (cx, cz) -> list of static obstacles
        self.road_grid = {}        # (cx, cz) -> list of (ax, az, bx, bz, hw)
        self.parked_grid = {}      # (cx, cz) -> list of parked Movers
        self.active_grid = {}      # (cx, cz) -> list of active Movers
        self.lights = []           # [[x, z, yaw], ...] cột đèn trên lề đường
        self.lights_grid = {}      # (cx, cz) -> list of (x, z, r)
        self.sim_time = 0.0
        self._load(path)
        self._spawn()
        self._spawn_parked()
        self._rebuild_parked_grid()
        self._spawn_lights()

    # ---------------- dữ liệu đường & vật cản ----------------
    def _add_grid_bbox(self, grid, cell, bbox, obj):
        cx0 = int(math.floor(bbox[0] / cell))
        cx1 = int(math.floor(bbox[2] / cell))
        cz0 = int(math.floor(bbox[1] / cell))
        cz1 = int(math.floor(bbox[3] / cell))
        for cx in range(cx0, cx1 + 1):
            for cz in range(cz0, cz1 + 1):
                grid.setdefault((cx, cz), []).append(obj)

    def _load(self, path):
        with open(path, 'r', encoding='utf-8') as f:
            data = json.load(f)
        self.limit = float(data.get('radius', 1000)) + 40.0

        for r in data.get('roads', []):
            pts = _pairs(r.get('p') or [])
            if len(pts) < 2:
                continue
            w = float(r.get('w', 4))
            t = int(r.get('t', 0))
            ln = sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1))
            self.roads.append({'pts': pts, 'w': w, 't': t, 'len': ln})
            hw = w * 0.5 + 0.8
            raw_hw = w * 0.5
            for i in range(len(pts) - 1):
                a, b = pts[i], pts[i + 1]
                seg = (a[0], a[1], b[0], b[1], hw, raw_hw)
                bb = (min(a[0], b[0]) - hw, min(a[1], b[1]) - hw, max(a[0], b[0]) + hw, max(a[1], b[1]) + hw)
                self._add_grid_bbox(self.road_grid, ROAD_CELL, bb, seg)

        for ri, rd in enumerate(self.roads):
            if rd['t'] > 1:
                continue
            for i, p in enumerate(rd['pts']):
                self.nodes.setdefault(_key(p[0], p[1]), []).append((ri, i))

        for b in data.get('buildings', []):
            poly = _pairs(b.get('p') or [])
            if len(poly) < 3:
                continue
            bb = _poly_bbox(poly)
            obj = ('b', poly, bb)
            self._add_grid_bbox(self.static_grid, GRID_CELL, (bb[0] - 1.5, bb[1] - 1.5, bb[2] + 1.5, bb[3] + 1.5), obj)

        for w in data.get('water', []):
            poly = _pairs(w.get('p') or [])
            if len(poly) < 3:
                continue
            bb = _poly_bbox(poly)
            obj = ('water', poly, bb)
            self._add_grid_bbox(self.static_grid, GRID_CELL, (bb[0] - 1.5, bb[1] - 1.5, bb[2] + 1.5, bb[3] + 1.5), obj)

        for rv in data.get('rivers', []):
            pts = _pairs(rv.get('p') or [])
            hw = float(rv.get('w', 6)) * 0.5
            for i in range(len(pts) - 1):
                a, b = pts[i], pts[i + 1]
                bb = (min(a[0], b[0]) - hw, min(a[1], b[1]) - hw, max(a[0], b[0]) + hw, max(a[1], b[1]) + hw)
                obj = ('river', a[0], a[1], b[0], b[1], hw, bb)
                self._add_grid_bbox(self.static_grid, GRID_CELL, (bb[0] - 1.5, bb[1] - 1.5, bb[2] + 1.5, bb[3] + 1.5), obj)

        for t in data.get('trees', []):
            if len(t) < 2:
                continue
            tx, tz = float(t[0]), float(t[1])
            obj = ('tree', tx, tz, 0.55)
            self._add_grid_bbox(self.static_grid, GRID_CELL, (tx - 1.2, tz - 1.2, tx + 1.2, tz + 1.2), obj)

    def on_road(self, x, z):
        arr = self.road_grid.get((int(math.floor(x / ROAD_CELL)), int(math.floor(z / ROAD_CELL))))
        if not arr:
            return False
        for (ax, az, bx, bz, hw, _) in arr:
            if _seg_dist_sq(x, z, ax, az, bx, bz) <= hw * hw:
                return True
        return False

    def near_any_road(self, x, z, pad=0.7):
        """Kiểm tra (x, z) có nằm trên mặt đường hoặc sát mép đường (trong khoảng pad) của bất kỳ đoạn đường nào không."""
        cx = int(math.floor(x / ROAD_CELL))
        cz = int(math.floor(z / ROAD_CELL))
        for ix in range(cx - 1, cx + 2):
            for iz in range(cz - 1, cz + 2):
                arr = self.road_grid.get((ix, iz))
                if not arr:
                    continue
                for (ax, az, bx, bz, _, raw_hw) in arr:
                    r = raw_hw + pad
                    if _seg_dist_sq(x, z, ax, az, bx, bz) <= r * r:
                        return True
        return False

    def point_blocked(self, x, z, pad=0.0, allow_road_over_water=True, check_bounds=True):
        if check_bounds and x * x + z * z > self.limit * self.limit:
            return True
        cell = self.static_grid.get((int(math.floor(x / GRID_CELL)), int(math.floor(z / GRID_CELL))))
        if not cell:
            return False
        road_checked = None
        for o in cell:
            kind = o[0]
            if kind == 'tree' or kind == 'light':
                dx = x - o[1]
                dz = z - o[2]
                r = o[3] + pad
                if dx * dx + dz * dz < r * r:
                    return True
            elif kind == 'b':
                poly, bb = o[1], o[2]
                if x < bb[0] - pad or x > bb[2] + pad or z < bb[1] - pad or z > bb[3] + pad:
                    continue
                if _point_in_poly(x, z, poly) or (pad > 0.0 and _poly_edge_dist(x, z, poly) < pad):
                    return True
            elif kind == 'water':
                poly, bb = o[1], o[2]
                if x < bb[0] - pad or x > bb[2] + pad or z < bb[1] - pad or z > bb[3] + pad:
                    continue
                if _point_in_poly(x, z, poly) or (pad > 0.0 and _poly_edge_dist(x, z, poly) < pad):
                    if allow_road_over_water:
                        if road_checked is None:
                            road_checked = self.on_road(x, z)
                        if road_checked:
                            continue
                    return True
            elif kind == 'river':
                _, ax, az, bx, bz, hw, bb = o
                if x < bb[0] - pad or x > bb[2] + pad or z < bb[1] - pad or z > bb[3] + pad:
                    continue
                r = hw + pad
                if _seg_dist_sq(x, z, ax, az, bx, bz) <= r * r:
                    if allow_road_over_water:
                        if road_checked is None:
                            road_checked = self.on_road(x, z)
                        if road_checked:
                            continue
                    return True
        return False

    def obb_blocked(self, x, z, yaw, length, hw, pad=0.05, allow_road_over_water=True, check_bounds=True):
        fx, fz, rpx, rpz = _obb_axes(yaw)
        hl = length * 0.5
        for lf, ls in (
            (0.0, 0.0), (hl, 0.0), (-hl, 0.0), (0.0, hw), (0.0, -hw),
            (hl, hw), (hl, -hw), (-hl, hw), (-hl, -hw),
        ):
            sx = x + fx * lf + rpx * ls
            sz = z + fz * lf + rpz * ls
            if self.point_blocked(sx, sz, pad=pad, allow_road_over_water=allow_road_over_water, check_bounds=check_bounds):
                return True
        return False

    # ---------------- khởi tạo xe ----------------
    def _pick(self, kind, rng=None):
        rng = rng or self.rnd
        names = [n for n, t in TYPES.items() if t[2] == kind]
        tot = sum(TYPES[n][3] for n in names)
        v = rng.random() * tot
        for n in names:
            v -= TYPES[n][3]
            if v <= 0:
                return n
        return names[0]

    def _lane_bounds(self, m, rd):
        """Trả về (base_lat, left_lim, right_lim) trên làn đường của xe m."""
        w = rd['w']
        if rd['t'] == 2:
            right_lim = max(0.0, w * 0.5 - m.hw - 0.12)
            base = min(0.55, right_lim)
            return base, -right_lim, right_lim
        if w >= 8.0:
            right_lim = max(m.hw + 0.1, w * 0.5 - m.hw - 1.15)
            base = min(w * 0.20, right_lim)
            left_lim = -right_lim
            return base, left_lim, right_lim
        right_lim = max(0.0, w * 0.5 - m.hw - 0.12)
        base = min(w * 0.23, max(0.0, w * 0.5 - m.hw - 0.25))
        left_lim = -max(0.0, w * 0.5 - m.hw - 0.18)
        return base, left_lim, right_lim

    def _make_mover(self, name, mode):
        ln, hw, kind, _ = TYPES[name]
        m = Mover()
        m.id = len(self.movers)
        m.name = name
        m.v = 0.0
        m.init = True
        m.hw = hw
        m.len = ln
        m.bike = (kind == 'bike')
        m.vx = 0.0
        m.vz = 0.0
        m.stuck = 0.0
        m.mode = mode
        m.home_mode = mode
        m.driver_id = None
        m.steer = 0.0
        m.inp_t = 0.0
        m.inp_s = 0.0
        m.inp_b = 0.0
        m.last_input_t = 0.0
        m.dirty = False
        m.wheelbase = max(1.6, ln * 0.6)
        m.r = 0
        m.i = 0
        m.dir = 1
        m.u = 0.0
        m.vmax = 0.0
        m.lat = 0.0
        m.yaw = 0.0
        m.x = 0.0
        m.z = 0.0
        return m

    def _spawn(self):
        drive = [i for i, r in enumerate(self.roads) if r['t'] <= 1 and r['len'] > 40 and r['w'] >= 5]
        bikes = [i for i, r in enumerate(self.roads) if r['t'] == 2 and r['len'] > 25]
        for _ in range(N_MOVING if drive else 0):
            ri = self.rnd.choice(drive)
            rd = self.roads[ri]
            kind = 'bus' if (rd['t'] == 0 and rd['w'] >= 8 and self.rnd.random() < 0.15) else 'car'
            self._start(self._pick(kind), ri, drive)
        for _ in range(N_BIKES if bikes else 0):
            self._start('Bicycle', self.rnd.choice(bikes), bikes)

    def _place_on_seg(self, m):
        a, b, ln, dx, dz = self._seg(m)
        rd = self.roads[m.r]
        base, _, _ = self._lane_bounds(m, rd)
        m.lat = base
        m.x = a[0] + (b[0] - a[0]) * m.u - dz * m.lat
        m.z = a[1] + (b[1] - a[1]) * m.u + dx * m.lat
        m.yaw = math.atan2(dx, dz)

    def _start(self, name, ri, pool):
        m = self._make_mover(name, 'ai')
        kind = TYPES[name][2]
        for attempt in range(20):
            r_try = ri if attempt == 0 else self.rnd.choice(pool)
            rd = self.roads[r_try]
            if kind == 'bus' and attempt > 0 and rd['w'] < 8 and any(self.roads[k]['w'] >= 8 for k in pool):
                continue
            m.r = r_try
            m.i = int(self.rnd.random() * (len(rd['pts']) - 1))
            m.dir = 1 if self.rnd.random() < 0.5 else -1
            m.u = self.rnd.random()
            if m.dir < 0:
                m.i = max(1, m.i + 1)
            if m.i >= len(rd['pts']) - 1 and m.dir > 0:
                m.i = len(rd['pts']) - 2
            if m.i >= len(rd['pts']):
                m.i = len(rd['pts']) - 1
            m.vmax = (2.8 if rd['t'] == 2 else 6.0 + self.rnd.random() * 5.0)
            self._place_on_seg(m)
            if m.x * m.x + m.z * m.z > (self.limit - 20.0) ** 2:
                continue
            if not any(_obb_overlap(m.x, m.z, m.yaw, m.len, m.hw, o.x, o.z, o.yaw, o.len, o.hw, pad=2.0)
                       for o in self.movers):
                break
        self.movers.append(m)
        self.by_id[m.id] = m

    def _spawn_parked(self):
        """Sinh xe đỗ dọc lề đường theo hạt giống cố định của màn; không đè nhà/nước/cây, không chắn ngang đường, không chồng nhau."""
        cand = [i for i, rd in enumerate(self.roads) if rd['t'] <= 1 and rd['w'] >= 8.0 and rd['len'] > 25.0]
        if not cand:
            return
        rng = self.park_rnd
        is_junc = lambda pt: len(self.nodes.get(_key(pt[0], pt[1]), ())) > 1
        placed_grid = {}

        def add_placed(m):
            cx = int(math.floor(m.x / GRID_CELL))
            cz = int(math.floor(m.z / GRID_CELL))
            placed_grid.setdefault((cx, cz), []).append(m)

        for m in self.movers:
            add_placed(m)

        n = 0
        tries = 0
        while n < N_PARKED and tries < N_PARKED * 40:
            tries += 1
            rd = self.roads[cand[int(rng.random() * len(cand))]]
            pts = rd['pts']
            s = 8.0 + rng.random() * (rd['len'] - 16.0)
            acc = 0.0
            seg = 0
            while seg + 1 < len(pts):
                L = math.hypot(pts[seg + 1][0] - pts[seg][0], pts[seg + 1][1] - pts[seg][1])
                if acc + L >= s:
                    s -= acc
                    break
                acc += L
                seg += 1
            if seg + 1 >= len(pts):
                continue
            a, b = pts[seg], pts[seg + 1]
            L = math.hypot(b[0] - a[0], b[1] - a[1])
            if L < 7.0:
                continue
            if (is_junc(a) and s < 7.0) or (is_junc(b) and L - s < 7.0):
                continue
            dx = (b[0] - a[0]) / L
            dz = (b[1] - a[1]) / L
            u = s / L
            side = 1.0 if rng.random() < 0.5 else -1.0
            name = self._pick('car', rng)
            ln, hw, _, _ = TYPES[name]
            off = rd['w'] * 0.5 - hw * 0.15
            x = a[0] + (b[0] - a[0]) * u - dz * side * off
            z = a[1] + (b[1] - a[1]) * u + dx * side * off
            yaw = math.atan2(dx, dz) + (math.pi if side < 0 else 0.0) + (math.pi if rng.random() < 0.06 else 0.0)
            yaw = _norm_angle(yaw)

            if self.obb_blocked(x, z, yaw, ln, hw, pad=0.15, allow_road_over_water=False):
                continue

            cx = int(math.floor(x / GRID_CELL))
            cz = int(math.floor(z / GRID_CELL))
            overlap = False
            for ix in range(cx - 1, cx + 2):
                for iz in range(cz - 1, cz + 2):
                    for o in placed_grid.get((ix, iz), ()):
                        if abs(o.x - x) > OBB_CHECK_R or abs(o.z - z) > OBB_CHECK_R:
                            continue
                        if _obb_overlap(x, z, yaw, ln, hw, o.x, o.z, o.yaw, o.len, o.hw, pad=0.9):
                            overlap = True
                            break
                    if overlap:
                        break
                if overlap:
                    break
            if overlap:
                continue

            m = self._make_mover(name, 'parked')
            m.x, m.z, m.yaw = x, z, yaw
            m.r, m.i, m.dir, m.u = 0, 0, 1, 0.0
            m.vmax = 6.0 + rng.random() * 5.0
            self.movers.append(m)
            self.by_id[m.id] = m
            add_placed(m)
            n += 1

    def _rebuild_parked_grid(self):
        g = {}
        for m in self.movers:
            if m.mode == 'parked' and m.driver_id is None:
                cx = int(math.floor(m.x / GRID_CELL))
                cz = int(math.floor(m.z / GRID_CELL))
                g.setdefault((cx, cz), []).append(m)
        self.parked_grid = g

    def _spawn_lights(self):
        """Đặt cột đèn giao thông trên lề đường (ngoài lòng đường) ở các ngã ba/tư và đưa vào lưới vật cản."""
        junc = []
        for list_e in self.nodes.values():
            ways = {e[0] for e in list_e if self.roads[e[0]]['t'] == 0 and self.roads[e[0]]['w'] >= 8.0}
            if len(ways) >= 3:
                junc.append(list_e)
        rng = self.park_rnd
        rng.shuffle(junc)
        placed = []
        for entries in junc:
            if len(self.lights) >= N_LIGHTS:
                break
            placed_one = False
            for (ri, ei) in entries:
                if placed_one:
                    break
                rd = self.roads[ri]
                if rd['t'] != 0 or rd['w'] < 8.0:
                    continue
                pts = rd['pts']
                p = pts[ei]
                # Tìm đoạn nối vào nút p: hướng ux, uz đi VÀO nút giao
                adj = []
                if ei > 0:
                    adj.append(pts[ei - 1])
                if ei + 1 < len(pts):
                    adj.append(pts[ei + 1])
                for q in adj:
                    if placed_one:
                        break
                    dx, dz = p[0] - q[0], p[1] - q[1]
                    L = math.hypot(dx, dz)
                    if L < 4.0:
                        continue
                    ux, uz = dx / L, dz / L
                    off = rd['w'] * 0.5 + 0.9
                    for back in (9.0, 12.0, 15.0, 7.0):
                        if back > L - 1.0:
                            continue
                        for side in (1.0, -1.0):
                            lx = p[0] - ux * back - uz * side * off
                            lz = p[1] - uz * back + ux * side * off
                            if self.near_any_road(lx, lz, pad=0.65):
                                continue
                            if self.point_blocked(lx, lz, pad=0.45, allow_road_over_water=False):
                                continue
                            if any(math.hypot(lx - px, lz - pz) < 6.0 for (px, pz, _) in placed):
                                continue
                            # Không đè lên xe đỗ
                            cx = int(math.floor(lx / GRID_CELL))
                            cz = int(math.floor(lz / GRID_CELL))
                            hit_parked = False
                            for ix in range(cx - 1, cx + 2):
                                for iz in range(cz - 1, cz + 2):
                                    for o in self.parked_grid.get((ix, iz), ()):
                                        if _obb_point_dist(lx, lz, o.x, o.z, o.yaw, o.len, o.hw) < 0.9:
                                            hit_parked = True
                                            break
                                    if hit_parked:
                                        break
                                if hit_parked:
                                    break
                            if hit_parked:
                                continue
                            yaw = _norm_angle(math.atan2(-ux, -uz))
                            placed.append((lx, lz, yaw))
                            self.lights.append([round(lx, 2), round(lz, 2), round(yaw, 3)])
                            obj = ('light', lx, lz, 0.45)
                            self._add_grid_bbox(self.static_grid, GRID_CELL, (lx - 1.0, lz - 1.0, lx + 1.0, lz + 1.0), obj)
                            self.lights_grid.setdefault((cx, cz), []).append((lx, lz, 0.45))
                            placed_one = True
                            break
                        if placed_one:
                            break

    def _rebuild_active_grid(self):
        g = {}
        for m in self.movers:
            if m.mode != 'parked' or m.driver_id is not None:
                cx = int(math.floor(m.x / GRID_CELL))
                cz = int(math.floor(m.z / GRID_CELL))
                g.setdefault((cx, cz), []).append(m)
        self.active_grid = g

    def _query_vehicles(self, x, z, max_r, include_parked=True, exclude=None):
        cx = int(math.floor(x / GRID_CELL))
        cz = int(math.floor(z / GRID_CELL))
        out = []
        r2 = max_r * max_r
        for ix in range(cx - 1, cx + 2):
            for iz in range(cz - 1, cz + 2):
                for o in self.active_grid.get((ix, iz), ()):
                    if o is exclude:
                        continue
                    dx = o.x - x
                    dz = o.z - z
                    if dx * dx + dz * dz <= r2:
                        out.append(o)
                if include_parked:
                    for o in self.parked_grid.get((ix, iz), ()):
                        if o is exclude:
                            continue
                        dx = o.x - x
                        dz = o.z - z
                        if dx * dx + dz * dz <= r2:
                            out.append(o)
        return out

    # ---------------- quản lý người lái ----------------
    def driver_veh_id(self, cid):
        m = self.driver_map.get(cid)
        return m.id if m else None

    def enter_vehicle(self, veh_id, cid, px, pz):
        """Thử cho người chơi cid lên xe veh_id. Trả về (ok, reason)."""
        if cid in self.driver_map:
            return False, 'Bạn đang lái một xe khác'
        m = self.by_id.get(veh_id)
        if not m:
            return False, 'Không tìm thấy xe'
        if m.bike:
            return False, 'Chỉ có thể lên xe hơi'
        if m.driver_id is not None:
            return False, 'Xe đang có người lái'
        if _obb_point_dist(px, pz, m.x, m.z, m.yaw, m.len, m.hw) > DRIVE_ENTER_RANGE:
            return False, 'Hãy lại gần xe hơn'

        was_parked = (m.mode == 'parked')
        m.driver_id = cid
        m.mode = 'driven'
        m.steer = 0.0
        m.inp_t = 0.0
        m.inp_s = 0.0
        m.inp_b = 0.0
        m.last_input_t = self.sim_time
        m.dirty = True
        self.driver_map[cid] = m
        if was_parked:
            self._rebuild_parked_grid()
        return True, ''

    def set_driver_input(self, cid, throttle, steer, brake):
        m = self.driver_map.get(cid)
        if not m:
            return
        m.inp_t = max(-1.0, min(1.0, float(throttle)))
        m.inp_s = max(-1.0, min(1.0, float(steer)))
        m.inp_b = 1.0 if float(brake) > 0.5 else 0.0
        m.last_input_t = self.sim_time

    def _find_nearest_road_pose(self, x, z, yaw, max_edge_dist=2.5):
        """Tìm đoạn đường hợp lệ gần nhất để trả xe về chế độ AI."""
        fx, fz = math.sin(yaw), math.cos(yaw)
        best = None
        best_d = 1e9
        for ri, rd in enumerate(self.roads):
            if rd['t'] > 1 or rd['w'] < 5.0:
                continue
            pts = rd['pts']
            lim = rd['w'] * 0.6 + max_edge_dist
            for i in range(len(pts) - 1):
                a, b = pts[i], pts[i + 1]
                dx, dz = b[0] - a[0], b[1] - a[1]
                L = math.hypot(dx, dz)
                if L < 1.0:
                    continue
                ux, uz = dx / L, dz / L
                t = max(0.0, min(1.0, ((x - a[0]) * ux + (z - a[1]) * uz) / L))
                px = a[0] + dx * t
                pz = a[1] + dz * t
                d = math.hypot(x - px, z - pz)
                if d <= lim and d < best_d:
                    best_d = d
                    dot = fx * ux + fz * uz
                    d_sign = 1 if dot >= 0.0 else -1
                    seg_i = i if d_sign > 0 else i + 1
                    u_pos = t if d_sign > 0 else (1.0 - t)
                    best = (ri, seg_i, d_sign, min(0.98, max(0.02, u_pos)))
        return best

    def release_driver(self, cid):
        """Trả xe về chế độ AI (nếu gần đường & là xe AI) hoặc đỗ lại tại chỗ."""
        m = self.driver_map.pop(cid, None)
        if not m:
            return None
        m.driver_id = None
        m.inp_t = 0.0
        m.inp_s = 0.0
        m.inp_b = 0.0
        m.steer = 0.0
        m.stuck = 0.0
        m.dirty = True

        pose = self._find_nearest_road_pose(m.x, m.z, m.yaw) if m.home_mode == 'ai' else None
        if pose is not None:
            m.r, m.i, m.dir, m.u = pose
            a, b, ln, dx, dz = self._seg(m)
            m.lat = (m.x - a[0]) * (-dz) + (m.z - a[1]) * dx
            m.v = max(0.0, m.v)
            m.mode = 'ai'
            if m.vmax < 3.0:
                m.vmax = 6.0 + self.rnd.random() * 5.0
        else:
            m.v = 0.0
            m.vx = 0.0
            m.vz = 0.0
            m.mode = 'parked'
            self._rebuild_parked_grid()
        return m.id

    # ---------------- di chuyển trên đồ thị ----------------
    def _seg(self, m):
        pts = self.roads[m.r]['pts']
        a = pts[m.i]
        b = pts[m.i + 1 if m.dir > 0 else m.i - 1]
        ln = math.hypot(b[0] - a[0], b[1] - a[1]) or 1e-6
        return a, b, ln, (b[0] - a[0]) / ln, (b[1] - a[1]) / ln

    def _advance(self, m):
        for _ in range(4):
            rd = self.roads[m.r]
            vi = m.i + 1 if m.dir > 0 else m.i - 1
            p = rd['pts'][vi]
            opts = []
            if (vi < len(rd['pts']) - 1) if m.dir > 0 else (vi > 0):
                opts.append((m.r, vi, m.dir, 6, rd['w']))
            for (r2, i2) in self.nodes.get(_key(p[0], p[1]), []):
                if r2 == m.r and i2 == vi:
                    continue
                rd2 = self.roads[r2]
                if rd2['t'] > 1 and not m.bike:
                    continue
                pl = len(rd2['pts'])
                if i2 < pl - 1:
                    opts.append((r2, i2, 1, 2, rd2['w']))
                if i2 > 0:
                    opts.append((r2, i2, -1, 2, rd2['w']))
            if not m.bike and opts:
                min_w = 7.0 if m.hw >= 1.2 else 5.0
                wide = [o for o in opts if o[4] >= min_w]
                if wide:
                    opts = wide
                elif m.hw >= 1.2:
                    passable = [o for o in opts if o[4] >= 5.0]
                    if passable:
                        opts = passable

            if not opts:
                m.dir = -m.dir
                m.i = vi
            else:
                tot = sum(o[3] for o in opts)
                v = self.rnd.random() * tot
                ch = opts[0]
                for o in opts:
                    v -= o[3]
                    if v <= 0:
                        ch = o
                        break
                m.r, m.i, m.dir = ch[0], ch[1], ch[2]

            a, b, ln, dx, dz = self._seg(m)
            rx = m.x - a[0]
            rz = m.z - a[1]
            proj_along = rx * dx + rz * dz
            proj_lat = rx * (-dz) + rz * dx
            m.lat = proj_lat
            m.u = proj_along / ln
            if m.u < 1.0:
                break

    def _choose_target_lat(self, m, a, dx, dz, px, pz, rd, nearby):
        """Chọn độ lệch làn mục tiêu để chủ động né xe ngược chiều và xe chậm phía trước."""
        base, left_lim, right_lim = self._lane_bounds(m, rd)
        raw_cands = [
            base,
            min(right_lim, base + 0.55),
            right_lim,
            max(left_lim, base - 0.65),
            max(left_lim, min(right_lim, 0.0)),
            max(left_lim, base - 1.4),
            left_lim,
        ]
        cands = []
        for c in raw_cands:
            if not any(abs(c - e) < 0.14 for e in cands):
                cands.append(c)

        obs = []
        for o in nearby:
            rx = o.x - m.x
            rz = o.z - m.z
            o_along = rx * dx + rz * dz
            if o_along < -(m.len * 0.5 + o.len * 0.5 + 1.5) or o_along > 26.0:
                continue
            o_lat = (o.x - a[0]) * px + (o.z - a[1]) * pz
            o_va = o.vx * dx + o.vz * dz
            o_vl = o.vx * px + o.vz * pz
            ofx, ofz, opx, opz = _obb_axes(o.yaw)
            o_hs = (o.len * 0.5) * abs(ofx * px + ofz * pz) + o.hw * abs(opx * px + opz * pz)
            o_hf = (o.len * 0.5) * abs(ofx * dx + ofz * dz) + o.hw * abs(opx * dx + opz * dz)
            obs.append((o_along, o_lat, o_va, o_vl, o_hs, o_hf))

        oncoming_left = any(va < -0.5 and along > -1.0 and lat < 0.8 for (along, lat, va, _, _, _) in obs)

        best_c = base
        best_cost = 1e18
        for c in cands:
            cost = 0.0
            if c < base - 0.15:
                cost += 0.45 * (base - c)
                if oncoming_left and c < 0.35:
                    cost += 75.0
            elif c > base + 0.10:
                cost += 0.08 * (c - base)
            cost += 0.08 * abs(c - m.lat)

            for (o_along, o_lat, o_va, o_vl, o_hs, o_hf) in obs:
                req = m.hw + o_hs + 0.50
                if o_va < -0.5 and o_along > -1.5:
                    rel_v = max(1.5, m.v - o_va)
                    t_cross = min(1.6, max(0.0, o_along / rel_v))
                    lat_cross = o_lat + o_vl * t_cross
                    diff = abs(c - lat_cross)
                    if diff < req:
                        cost += 120.0 * (req - diff) / max(1.5, o_along * 0.20)
                elif o_along > 0.0 and o_va < m.vmax * 0.90:
                    diff = abs(c - o_lat)
                    if diff < req:
                        cost += 80.0 * (req - diff) / max(1.5, o_along * 0.25)
                elif abs(o_along) <= m.len * 0.5 + o_hf + 1.5:
                    diff = abs(c - o_lat)
                    if diff < req:
                        cost += 220.0 * (req - diff)

            if cost < best_cost:
                best_cost = cost
                best_c = c
        return best_c

    # ---------------- vật lý xe người chơi lái ----------------
    def _step_driven(self, m, dt, people):
        if self.sim_time - m.last_input_t > DRIVE_INPUT_TIMEOUT:
            m.inp_t = 0.0
            m.inp_s = 0.0
            m.inp_b = 0.0

        max_steer = DRIVE_MAX_STEER / (1.0 + DRIVE_STEER_SPEED_ATTEN * abs(m.v))
        tgt_steer = m.inp_s * max_steer
        steer_rate = DRIVE_STEER_RATE * (1.3 if abs(m.inp_s) < 0.05 else 1.0)
        ds = tgt_steer - m.steer
        max_ds = steer_rate * dt
        if abs(ds) > max_ds:
            ds = math.copysign(max_ds, ds)
        m.steer += ds

        if m.inp_b > 0.5:
            dv = DRIVE_HANDBRAKE_DECEL * dt
            if abs(m.v) <= dv:
                m.v = 0.0
            else:
                m.v -= math.copysign(dv, m.v)
        elif m.inp_t > 0.1:
            if m.v < 0.0:
                m.v = min(0.0, m.v + DRIVE_BRAKE_DECEL * dt)
            else:
                m.v = min(DRIVE_MAX_FWD, m.v + DRIVE_ACCEL * m.inp_t * dt)
        elif m.inp_t < -0.1:
            if m.v > 0.0:
                m.v = max(0.0, m.v - DRIVE_BRAKE_DECEL * dt)
            else:
                m.v = max(-DRIVE_MAX_REV, m.v + DRIVE_ACCEL * 0.65 * m.inp_t * dt)
        else:
            dv = DRIVE_COAST_DECEL * dt
            if abs(m.v) <= dv:
                m.v = 0.0
            else:
                m.v -= math.copysign(dv, m.v)

        old_x, old_z, old_yaw = m.x, m.z, m.yaw
        yaw_rate = (m.v / m.wheelbase) * math.tan(m.steer)
        new_yaw = _norm_angle(old_yaw + yaw_rate * dt)
        fx, fz = math.sin(new_yaw), math.cos(new_yaw)
        new_x = old_x + fx * m.v * dt
        new_z = old_z + fz * m.v * dt

        nearby_obb = self._query_vehicles(new_x, new_z, OBB_CHECK_R, include_parked=True, exclude=m)

        def hits_ped(cx, cz, cyaw):
            if not people:
                return False
            pfx, pfz, prx, prz = _obb_axes(cyaw)
            hl = m.len * 0.5 + 0.45
            hw = m.hw + 0.45
            for (qx, qz) in people:
                rx, rz = qx - cx, qz - cz
                if abs(rx) > hl + 1.5 or abs(rz) > hl + 1.5:
                    continue
                if abs(rx * pfx + rz * pfz) < hl and abs(rx * prx + rz * prz) < hw:
                    # chỉ chặn nếu đang tiến về phía người đi bộ
                    if (rx * fx + rz * fz) * m.v > 0.0:
                        return True
            return False

        def hits_veh(cx, cz, cyaw):
            for o in nearby_obb:
                if abs(o.x - cx) > OBB_CHECK_R or abs(o.z - cz) > OBB_CHECK_R:
                    continue
                if _obb_overlap(cx, cz, cyaw, m.len, m.hw, o.x, o.z, o.yaw, o.len, o.hw, pad=0.05):
                    if not _obb_overlap(old_x, old_z, old_yaw, m.len, m.hw, o.x, o.z, o.yaw, o.len, o.hw, pad=0.0):
                        return True
            return False

        def hits_light(cx, cz, cyaw):
            if not self.lights_grid:
                return None
            gcx = int(math.floor(cx / GRID_CELL))
            gcz = int(math.floor(cz / GRID_CELL))
            pfx, pfz, prx, prz = _obb_axes(cyaw)
            hl = m.len * 0.5
            for ix in range(gcx - 1, gcx + 2):
                for iz in range(gcz - 1, gcz + 2):
                    for (lx, lz, lr) in self.lights_grid.get((ix, iz), ()):
                        rx, rz = lx - cx, lz - cz
                        if abs(rx) > hl + 1.5 or abs(rz) > hl + 1.5:
                            continue
                        if abs(rx * pfx + rz * pfz) < hl + lr and abs(rx * prx + rz * prz) < m.hw + lr:
                            return (lx, lz)
            return None

        def hits_static(cx, cz, cyaw):
            r_lim = max(50.0, self.limit - m.len * 0.5)
            if cx * cx + cz * cz > r_lim * r_lim:
                if cx * cx + cz * cz >= old_x * old_x + old_z * old_z:
                    return True
            if self.obb_blocked(cx, cz, cyaw, m.len, m.hw, pad=0.05, check_bounds=False):
                if not self.obb_blocked(old_x, old_z, old_yaw, m.len, m.hw, pad=0.0, check_bounds=False):
                    return True
            return False

        def invalid_pose(cx, cz, cyaw):
            return hits_static(cx, cz, cyaw) or hits_veh(cx, cz, cyaw) or hits_ped(cx, cz, cyaw)

        hl_hit = hits_light(new_x, new_z, new_yaw)
        if hl_hit and ((hl_hit[0] - old_x) * fx * m.v + (hl_hit[1] - old_z) * fz * m.v >= 0.0 or not hits_light(old_x, old_z, old_yaw)):
            m.v = 0.0
        elif not invalid_pose(new_x, new_z, new_yaw):
            m.x, m.z, m.yaw = new_x, new_z, new_yaw
        else:
            # thử trượt dọc trục X hoặc Z nếu chạm nhà/cây
            if not hits_light(new_x, old_z, new_yaw) and not invalid_pose(new_x, old_z, new_yaw):
                m.x, m.z, m.yaw = new_x, old_z, new_yaw
                m.v *= 0.65
            elif not hits_light(old_x, new_z, new_yaw) and not invalid_pose(old_x, new_z, new_yaw):
                m.x, m.z, m.yaw = old_x, new_z, new_yaw
                m.v *= 0.65
            else:
                m.v *= 0.20
                if abs(m.v) < 0.25:
                    m.v = 0.0

        m.vx = (m.x - old_x) / dt
        m.vz = (m.z - old_z) / dt
        m.dirty = True

    # ---------------- cập nhật ----------------
    def step(self, dt, people):
        """people: danh sách (x, z) của người chơi đi bộ (không ngồi trong xe)."""
        if dt > 0.1:
            dt = 0.1
        if dt <= 1e-6:
            return
        self.sim_time += dt
        self._rebuild_active_grid()

        # 1) Xe có người lái: cập nhật bằng bicycle model
        for m in self.movers:
            if m.driver_id is not None:
                self._step_driven(m, dt, people)

        # 2) Pha 1 AI: Tính vận tốc cho phép và độ lệch làn né tránh (chỉ xe AI)
        plans = {}
        for m in self.movers:
            if m.mode != 'ai' or m.driver_id is not None:
                continue
            a, b, ln, dx, dz = self._seg(m)
            px, pz = -dz, dx
            rd = self.roads[m.r]
            fx, fz, rpx, rpz = _obb_axes(m.yaw)
            allowed = m.vmax
            hard_stop = False

            # ---- người đi bộ ----
            for (qx, qz) in people:
                rx, rz = qx - m.x, qz - m.z
                d = math.hypot(rx, rz)
                if d > SLOW_AHEAD + m.len:
                    continue
                f = rx * fx + rz * fz - m.len * 0.5
                s = abs(rx * rpx + rz * rpz)
                if abs(rx * fx + rz * fz) < m.len * 0.5 + 0.35 and s < m.hw + 0.45:
                    hard_stop = True
                if d < NEAR_R:
                    allowed = min(allowed, max(1.2, m.vmax * (d - 2.0) / (NEAR_R - 2.0)))
                if f < -0.3 or f > SLOW_AHEAD:
                    continue
                if s < m.hw + SLOW_SIDE:
                    allowed = min(allowed, max(1.5, m.vmax * f / SLOW_AHEAD))
                if s < m.hw + STOP_SIDE:
                    allowed = min(allowed, math.sqrt(2.0 * BRAKE * max(0.0, f - STOP_GAP)))

            # ---- cột đèn giao thông ----
            if self.lights_grid:
                gcx = int(math.floor(m.x / GRID_CELL))
                gcz = int(math.floor(m.z / GRID_CELL))
                for ix in range(gcx - 1, gcx + 2):
                    for iz in range(gcz - 1, gcz + 2):
                        for (lx, lz, lr) in self.lights_grid.get((ix, iz), ()):
                            rx, rz = lx - m.x, lz - m.z
                            if abs(rx) > 16.0 or abs(rz) > 16.0:
                                continue
                            along = rx * fx + rz * fz
                            side = abs(rx * rpx + rz * rpz)
                            if abs(along) < m.len * 0.5 + lr and side < m.hw + lr:
                                hard_stop = True
                            elif 0.0 < along < m.len * 0.5 + 12.0 and side < m.hw + lr + 0.3:
                                gap = along - m.len * 0.5 - lr
                                allowed = 0.0 if gap <= 0.6 else min(allowed, math.sqrt(2.0 * BRAKE * max(0.0, gap - 0.6)))

            # ---- xe lân cận từ lưới 24 m (active trong 28 m, xe đỗ chỉ xét khi cách < 15 m) ----
            nearby_active = self._query_vehicles(m.x, m.z, 28.0, include_parked=False, exclude=m)
            nearby_parked = self._query_vehicles(m.x, m.z, OBB_CHECK_R, include_parked=True, exclude=m)
            # tách phần xe đỗ (vì _query_vehicles include_parked=True trả cả active lẫn parked)
            nearby = nearby_active + [o for o in nearby_parked if o.mode == 'parked' and o.driver_id is None]

            target_lat = self._choose_target_lat(m, a, dx, dz, px, pz, rd, nearby)
            blocked_by_car = False

            for o in nearby:
                rx = o.x - m.x
                rz = o.z - m.z
                dist_sq = rx * rx + rz * rz
                ofx, ofz, opx, opz = _obb_axes(o.yaw)
                along = rx * fx + rz * fz
                side = rx * rpx + rz * rpz
                o_hf = (o.len * 0.5) * abs(ofx * fx + ofz * fz) + o.hw * abs(opx * fx + opz * fz)
                o_hs = (o.len * 0.5) * abs(ofx * rpx + ofz * rpz) + o.hw * abs(opx * rpx + opz * rpz)
                gap_f = along - m.len * 0.5 - o_hf
                gap_s = abs(side) - m.hw - o_hs

                # 1) OBB overlap: chỉ xét khi 2 xe cách nhau <= ~15 m
                if dist_sq <= OBB_CHECK_R * OBB_CHECK_R:
                    if _obb_overlap(m.x, m.z, m.yaw, m.len, m.hw, o.x, o.z, o.yaw, o.len, o.hw, pad=0.10):
                        if along >= -0.20:
                            hard_stop = True
                            blocked_by_car = True
                            continue

                # 2) Hành lang trực diện theo hướng đầu xe (m.yaw)
                if along > 0.15 and gap_s < 0.35 and gap_f < 16.0:
                    if gap_f <= 0.9:
                        allowed = 0.0
                    else:
                        allowed = min(allowed, math.sqrt(2.0 * BRAKE * max(0.0, gap_f - 0.9)))
                    blocked_by_car = True

                # 3) Khi rẽ góc, kiểm tra hành lang đoạn đường
                if fx * dx + fz * dz < 0.96:
                    s_along = rx * dx + rz * dz
                    s_side = abs(rx * px + rz * pz)
                    so_hf = (o.len * 0.5) * abs(ofx * dx + ofz * dz) + o.hw * abs(opx * dx + opz * dz)
                    so_hs = (o.len * 0.5) * abs(ofx * px + ofz * pz) + o.hw * abs(opx * px + opz * pz)
                    s_gap_f = s_along - m.len * 0.5 - so_hf
                    s_gap_s = s_side - m.hw - so_hs
                    if s_along > 0.15 and s_gap_s < 0.35 and s_gap_f < 14.0:
                        if s_gap_f <= 0.9:
                            allowed = 0.0
                        else:
                            allowed = min(allowed, math.sqrt(2.0 * BRAKE * max(0.0, s_gap_f - 0.9)))
                        blocked_by_car = True

                # 4) Dự đoán cắt mặt trong 1.8 giây tới (OBB chỉ kiểm tra trong bán kính ~15 m)
                v_probe = max(m.v, min(m.vmax, 4.5))
                if fx * dx + fz * dz > 0.85:
                    steer_x, steer_z = dx, dz
                    lat_rem = target_lat - m.lat
                else:
                    steer_x, steer_z = fx, fz
                    lat_rem = 0.0

                for t in (0.35, 0.70, 1.05, 1.45, 1.85):
                    lat_shift = lat_rem * min(1.0, t * 1.2)
                    mx_t = m.x + steer_x * (v_probe * t) + px * lat_shift
                    mz_t = m.z + steer_z * (v_probe * t) + pz * lat_shift
                    ox_t = o.x + o.vx * t
                    oz_t = o.z + o.vz * t
                    if abs(ox_t - mx_t) > OBB_CHECK_R or abs(oz_t - mz_t) > OBB_CHECK_R:
                        continue
                    if _obb_overlap(mx_t, mz_t, m.yaw, m.len, m.hw, ox_t, oz_t, o.yaw, o.len, o.hw, pad=0.40):
                        d_m = v_probe * t - m.len * 0.5
                        d_o = o.v * t - o.len * 0.5
                        if o.driver_id is not None or o.v < 0.45 or d_o < d_m - 1.2 or (abs(d_m - d_o) <= 1.2 and m.id > o.id):
                            allowed = min(allowed, math.sqrt(2.0 * BRAKE * max(0.0, d_m - 1.5)))
                            blocked_by_car = True
                        break

            plans[m.id] = (allowed, hard_stop, target_lat, blocked_by_car, nearby)

        # 3) Pha 2 AI: Cập nhật vị trí & chốt bảo vệ OBB (chỉ kiểm tra xe trong ~15 m)
        for m in self.movers:
            if m.mode != 'ai' or m.driver_id is not None:
                continue
            allowed, hard_stop, target_lat, blocked_by_car, nearby = plans[m.id]
            old_r, old_i, old_dir, old_u = m.r, m.i, m.dir, m.u
            old_lat, old_x, old_z, old_yaw = m.lat, m.x, m.z, m.yaw

            if hard_stop:
                m.v = 0.0
            else:
                m.v += (allowed - m.v) * min(1.0, dt * 3.0)
                if m.v > allowed:
                    m.v = allowed

            _, _, ln, _, _ = self._seg(m)
            m.u += m.v * dt / ln
            if m.u >= 1.0:
                self._advance(m)

            a, b, ln, dx, dz = self._seg(m)
            if m.v > 0.35:
                lat_rate = min(3.2, 0.9 + m.v * 0.35)
            elif blocked_by_car and m.stuck > 1.5:
                lat_rate = 0.6
            else:
                lat_rate = 0.0

            dlat = target_lat - m.lat
            max_step = lat_rate * dt
            if abs(dlat) > max_step:
                dlat = math.copysign(max_step, dlat)
            new_lat = m.lat + dlat

            new_x = a[0] + (b[0] - a[0]) * m.u - dz * new_lat
            new_z = a[1] + (b[1] - a[1]) * m.u + dx * new_lat

            wx = (new_x - old_x) / dt
            wz = (new_z - old_z) / dt
            if m.v > 0.6 and math.hypot(wx, wz) > 0.3:
                want = math.atan2(wx, wz)
            else:
                want = math.atan2(dx, dz)
            d_ang = _norm_angle(want - m.yaw)
            new_yaw = _norm_angle(m.yaw + d_ang * min(1.0, dt * 4.5))

            step_hits = False
            for o in nearby:
                if abs(o.x - new_x) > OBB_CHECK_R or abs(o.z - new_z) > OBB_CHECK_R:
                    continue
                if _obb_overlap(new_x, new_z, new_yaw, m.len, m.hw, o.x, o.z, o.yaw, o.len, o.hw, pad=0.04):
                    if not _obb_overlap(old_x, old_z, old_yaw, m.len, m.hw, o.x, o.z, o.yaw, o.len, o.hw, pad=0.0):
                        step_hits = True
                        break

            if step_hits:
                m.r, m.i, m.dir, m.u = old_r, old_i, old_dir, old_u
                m.lat, m.x, m.z, m.yaw = old_lat, old_x, old_z, old_yaw
                m.v = 0.0
                m.vx = 0.0
                m.vz = 0.0
                blocked_by_car = True
            else:
                m.lat = new_lat
                m.x = new_x
                m.z = new_z
                m.yaw = new_yaw
                m.vx = (new_x - old_x) / dt
                m.vz = (new_z - old_z) / dt

            if blocked_by_car and m.v < 0.25:
                m.stuck += dt
                if m.stuck > DEADLOCK_TIME:
                    m.stuck = 0.0
                    back_u = m.u - 1.2 / ln
                    bx = a[0] + (b[0] - a[0]) * back_u - dz * m.lat
                    bz = a[1] + (b[1] - a[1]) * back_u + dx * m.lat
                    if back_u > 0.0 and not any(
                        abs(o.x - bx) <= OBB_CHECK_R and abs(o.z - bz) <= OBB_CHECK_R and
                        _obb_overlap(bx, bz, m.yaw, m.len, m.hw, o.x, o.z, o.yaw, o.len, o.hw, pad=0.2)
                        for o in nearby
                    ):
                        m.u = back_u
                        m.x, m.z = bx, bz
                        m.vx = 0.0
                        m.vz = 0.0
            else:
                m.stuck = 0.0

    def snapshot(self, full=False, driven_only=False):
        out = []
        for m in self.movers:
            if driven_only:
                if m.driver_id is None and not m.dirty:
                    continue
            elif not full:
                if m.mode == 'parked' and m.driver_id is None and not m.dirty:
                    continue
            out.append([
                m.id, m.name, round(m.x, 2), round(m.z, 2),
                round(m.yaw, 3), round(m.v, 2), m.driver_id or ''
            ])
            if not full and m.driver_id is None and m.dirty:
                m.dirty = False
        return out
