#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
levelgen.py — tải dữ liệu OpenStreetMap quanh một địa điểm và đổi thành file màn chơi (toạ độ mét).

  * Được server.py gọi TỰ ĐỘNG lần đầu có người chọn màn (máy chạy server cần có Internet).
  * Cũng chạy tay được:   python levelgen.py campus_ute          (làm mới dữ liệu một màn trong levels/levels.json)
                           python levelgen.py --lat 16.0738 --lon 108.1497 --radius 1000 --out levels/data/abc.json

Chỉ dùng thư viện chuẩn của Python. Dữ liệu © đóng góp viên OpenStreetMap (ODbL).
Hệ toạ độ màn chơi: x = hướng Đông (mét), z = hướng Nam (mét), y = lên. Gốc (0,0) = tâm địa điểm.
"""
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
LEVELS_DIR = os.path.join(HERE, 'levels')
DATA_DIR = os.path.join(LEVELS_DIR, 'data')
DATA_VERSION = 2          # 2 = có tên đường ('n') và nhãn cầu / hầm ('b', 'u'); màn cũ (version < 2) được server tự cập nhật

OVERPASS_URLS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
]
UA = 'B747VillaLAN/1.0 (game level builder)'


# ----------------------------------------------------------------- tải dữ liệu
def geocode(query, near=None):
    """Nominatim: trả về (lat, lon) hoặc None. Nếu có 'near' chỉ nhận kết quả cách tối đa 3 km."""
    try:
        url = 'https://nominatim.openstreetmap.org/search?format=json&limit=3&q=' + urllib.parse.quote(query)
        req = urllib.request.Request(url, headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=20) as r:
            res = json.loads(r.read().decode('utf-8'))
        for it in res:
            lat, lon = float(it['lat']), float(it['lon'])
            if near is None or haversine(lat, lon, near[0], near[1]) < 3000:
                return lat, lon
    except Exception as e:
        print('  [!] Không tra được toạ độ bằng Nominatim:', e)
    return None


def geocode_place(query):
    """Tìm địa điểm theo tên (Nominatim). Trả về (lat, lon, tên đầy đủ) hoặc None."""
    url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=vi&q=' + urllib.parse.quote(query)
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=25) as r:
        res = json.loads(r.read().decode('utf-8'))
    if not res:
        return None
    it = res[0]
    return float(it['lat']), float(it['lon']), it.get('display_name', query)


def haversine(a1, o1, a2, o2):
    R = 6371000.0
    p1, p2 = math.radians(a1), math.radians(a2)
    dp, dl = p2 - p1, math.radians(o2 - o1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * R * math.asin(math.sqrt(h))


def build_query(lat, lon, radius):
    a = '(around:%d,%.6f,%.6f)' % (radius, lat, lon)
    return (
        '[out:json][timeout:150];\n(\n'
        '  way["building"]%(a)s;\n'
        '  relation["building"]%(a)s;\n'
        '  way["highway"]%(a)s;\n'
        '  way["natural"~"^(water|wood|scrub)$"]%(a)s;\n'
        '  relation["natural"="water"]%(a)s;\n'
        '  way["waterway"~"^(river|stream|canal|drain)$"]%(a)s;\n'
        '  way["landuse"~"^(grass|forest|recreation_ground|meadow|village_green|cemetery|farmland|orchard|education)$"]%(a)s;\n'
        '  way["leisure"~"^(park|garden|pitch|playground|sports_centre|stadium|track)$"]%(a)s;\n'
        '  way["amenity"~"^(university|college|school)$"]%(a)s;\n'
        '  node["natural"="tree"]%(a)s;\n'
        ');\nout geom;\n' % {'a': a}
    )


def fetch_overpass(lat, lon, radius):
    q = build_query(lat, lon, radius)
    data = urllib.parse.urlencode({'data': q}).encode('utf-8')
    last = None
    for url in OVERPASS_URLS:
        for attempt in range(2):
            try:
                print('  [*] Đang tải OpenStreetMap từ', url.split('/')[2], '...')
                req = urllib.request.Request(url, data=data, headers={'User-Agent': UA})
                with urllib.request.urlopen(req, timeout=180) as r:
                    return json.loads(r.read().decode('utf-8'))
            except Exception as e:
                last = e
                print('  [!] Lỗi:', e)
                time.sleep(2)
    raise RuntimeError('Không tải được dữ liệu OpenStreetMap (kiểm tra Internet): %s' % last)


# ----------------------------------------------------------------- hình học
class Proj:
    def __init__(self, lat0, lon0):
        self.lat0, self.lon0 = lat0, lon0
        self.kx = 111320.0 * math.cos(math.radians(lat0))
        self.kz = 110574.0

    def __call__(self, lat, lon):
        return (lon - self.lon0) * self.kx, -(lat - self.lat0) * self.kz


def dedupe(pts):
    out = []
    for p in pts:
        if not out or abs(p[0] - out[-1][0]) > 0.05 or abs(p[1] - out[-1][1]) > 0.05:
            out.append(p)
    return out


def close_ring(pts):
    pts = dedupe(pts)
    if len(pts) > 1 and abs(pts[0][0] - pts[-1][0]) < 0.05 and abs(pts[0][1] - pts[-1][1]) < 0.05:
        pts = pts[:-1]
    return pts


def area(poly):
    s = 0.0
    for i in range(len(poly)):
        x1, z1 = poly[i]
        x2, z2 = poly[(i + 1) % len(poly)]
        s += x1 * z2 - x2 * z1
    return abs(s) / 2


def centroid(poly):
    return sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly)


def point_in_poly(x, z, poly):
    c = False
    j = len(poly) - 1
    for i in range(len(poly)):
        xi, zi = poly[i]
        xj, zj = poly[j]
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi + 1e-12) + xi:
            c = not c
        j = i
    return c


def seg_dist(px, pz, ax, az, bx, bz):
    dx, dz = bx - ax, bz - az
    L = dx * dx + dz * dz
    t = 0 if L == 0 else max(0, min(1, ((px - ax) * dx + (pz - az) * dz) / L))
    return math.hypot(px - (ax + t * dx), pz - (az + t * dz))


def clearance(x, z, polys):
    """Khoảng cách tới nhà gần nhất (0 nếu đang ở trong nhà)."""
    best = 1e9
    for poly in polys:
        if point_in_poly(x, z, poly):
            return 0.0
        for i in range(len(poly)):
            a, b = poly[i], poly[(i + 1) % len(poly)]
            best = min(best, seg_dist(x, z, a[0], a[1], b[0], b[1]))
    return best


def stitch(ways):
    """Nối các đoạn đường (list điểm) thành các vòng khép kín (cho multipolygon)."""
    rings = []
    pool = [list(w) for w in ways if len(w) >= 2]

    def same(a, b):
        return abs(a[0] - b[0]) < 0.05 and abs(a[1] - b[1]) < 0.05

    while pool:
        cur = pool.pop(0)
        guard = 0
        while not same(cur[0], cur[-1]) and pool and guard < 5000:
            guard += 1
            joined = False
            for i, w in enumerate(pool):
                if same(cur[-1], w[0]):
                    cur += w[1:]
                elif same(cur[-1], w[-1]):
                    cur += w[-2::-1]
                elif same(cur[0], w[-1]):
                    cur = w[:-1] + cur
                elif same(cur[0], w[0]):
                    cur = w[:0:-1] + cur
                else:
                    continue
                pool.pop(i)
                joined = True
                break
            if not joined:
                break
        if same(cur[0], cur[-1]) and len(cur) >= 4:
            rings.append(cur[:-1])
    return rings


# ----------------------------------------------------------------- phân loại
ROAD_W = {
    'motorway': 14, 'trunk': 14, 'primary': 12, 'secondary': 10, 'tertiary': 8,
    'motorway_link': 7, 'trunk_link': 7, 'primary_link': 7, 'secondary_link': 6, 'tertiary_link': 6,
    'residential': 6, 'unclassified': 6, 'living_street': 5, 'service': 4, 'road': 5,
    'pedestrian': 3, 'footway': 2, 'path': 1.8, 'cycleway': 2, 'steps': 2, 'track': 3, 'corridor': 2.5,
}
PATHS = ('pedestrian', 'footway', 'path', 'cycleway', 'steps', 'track', 'corridor')
MAJOR = ('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link')


def parse_num(v):
    try:
        return float(str(v).split()[0].replace(',', '.'))
    except Exception:
        return None


def building_height(tags):
    h = parse_num(tags.get('height'))
    if h is None:
        h = parse_num(tags.get('building:height'))
    if h is None:
        lv = parse_num(tags.get('building:levels'))
        if lv:
            h = lv * 3.3 + 1.0
    if h is None:
        b = tags.get('building', 'yes')
        h = {'house': 7, 'detached': 7, 'residential': 9, 'apartments': 18, 'dormitory': 14, 'university': 12,
             'school': 10, 'college': 12, 'commercial': 12, 'retail': 8, 'industrial': 8, 'warehouse': 7,
             'garage': 3, 'garages': 3, 'shed': 3, 'roof': 4, 'hut': 3, 'church': 12, 'temple': 9, 'hospital': 14,
             'hotel': 22, 'office': 18}.get(b, 8)
    return max(3.0, min(150.0, h))


def green_kind(tags):
    n, lu, le, am = tags.get('natural'), tags.get('landuse'), tags.get('leisure'), tags.get('amenity')
    if n == 'water':
        return 'water'
    if n in ('wood', 'scrub') or lu == 'forest':
        return 'wood'
    if le in ('pitch', 'playground', 'sports_centre', 'stadium', 'track'):
        return 'pitch'
    if lu == 'education' or am in ('university', 'college', 'school'):
        return 'edu'
    if le in ('park', 'garden') or lu in ('grass', 'recreation_ground', 'meadow', 'village_green', 'cemetery', 'farmland', 'orchard'):
        return 'grass'
    return None


# ----------------------------------------------------------------- chuyển đổi
def convert(osm, lat0, lon0, radius, meta):
    P = Proj(lat0, lon0)

    def geom(g):
        return dedupe([P(p['lat'], p['lon']) for p in g])

    buildings, roads, waters, rivers, greens, trees = [], [], [], [], [], []
    for el in osm.get('elements', []):
        tags = el.get('tags') or {}
        et = el.get('type')
        if et == 'node':
            if tags.get('natural') == 'tree' and 'lat' in el:
                x, z = P(el['lat'], el['lon'])
                trees.append([round(x, 1), round(z, 1)])
            continue

        rings = []
        if et == 'way':
            g = geom(el.get('geometry') or [])
            if len(g) < 2:
                continue
            if 'building' in tags or green_kind(tags) is not None:
                ring = close_ring(g)
                if len(ring) >= 3:
                    rings = [ring]
        elif et == 'relation':
            outers = []
            for m in el.get('members', []):
                if m.get('type') == 'way' and m.get('role') in ('outer', '') and m.get('geometry'):
                    outers.append(geom(m['geometry']))
            rings = [close_ring(r) for r in stitch(outers)]
            rings = [r for r in rings if len(r) >= 3]
            g = None
        else:
            continue

        if 'building' in tags and tags.get('building') != 'no':
            for ring in rings:
                a = area(ring)
                if a < 6:
                    continue
                b = {'p': [round(v, 1) for pt in ring for v in pt], 'h': round(building_height(tags), 1)}
                if tags.get('name'):
                    b['n'] = tags['name']
                if tags.get('building') in ('university', 'school', 'college') or tags.get('amenity') in ('university', 'school', 'college'):
                    b['e'] = 1
                buildings.append(b)
            continue

        if et == 'way' and tags.get('highway') and tags.get('highway') in ROAD_W:
            hw = tags['highway']
            if tags.get('area') == 'yes':
                continue
            w = ROAD_W[hw]
            lanes = parse_num(tags.get('lanes'))
            if lanes and hw not in PATHS:
                w = max(w, lanes * 3.2)
            kind = 2 if hw in PATHS else (0 if hw in MAJOR else 1)
            road = {'p': [round(v, 1) for pt in g for v in pt], 'w': round(w, 1), 't': kind}
            rname = tags.get('name:vi') or tags.get('name')
            if rname:
                road['n'] = rname                  # tên đường / tên cầu
            if tags.get('bridge') and tags.get('bridge') != 'no':
                road['b'] = 1                      # cầu (OSM: bridge=yes/viaduct/...)
            if tags.get('tunnel') and tags.get('tunnel') != 'no':
                road['u'] = 1                      # hầm
            roads.append(road)
            continue

        if et == 'way' and tags.get('waterway') and not rings:
            rivers.append({'p': [round(v, 1) for pt in g for v in pt], 'w': 12 if tags['waterway'] == 'river' else 4})
            continue

        kind = green_kind(tags)
        if kind:
            for ring in rings:
                if area(ring) < 20:
                    continue
                pts = [round(v, 1) for pt in ring for v in pt]
                if kind == 'water':
                    waters.append({'p': pts})
                else:
                    greens.append({'p': pts, 't': kind})

    # điểm xuất phát: gần tâm, ngoài nhà, cách nhà ≥ 2 m
    bpolys = [[(b['p'][i], b['p'][i + 1]) for i in range(0, len(b['p']), 2)] for b in buildings]
    spawn = {'x': 0.0, 'z': 0.0, 'yaw': 0.0}
    found = False
    for r in [0] + list(range(3, 400, 4)):
        for k in range(16 if r else 1):
            a = k * math.pi / 8
            x, z = r * math.cos(a), r * math.sin(a)
            if clearance(x, z, bpolys) >= 2.0 and not any(point_in_poly(x, z, [(w['p'][i], w['p'][i + 1]) for i in range(0, len(w['p']), 2)]) for w in waters):
                spawn = {'x': round(x, 1), 'z': round(z, 1), 'yaw': 0.0}
                found = True
                break
        if found:
            break

    out = {
        'version': DATA_VERSION,
        'id': meta.get('id'),
        'name': meta.get('name'),
        'center': {'lat': lat0, 'lon': lon0},
        'radius': radius,
        'spawn': spawn,
        'buildings': buildings, 'roads': roads, 'water': waters, 'rivers': rivers, 'green': greens, 'trees': trees,
        'attribution': '© OpenStreetMap contributors (ODbL)',
    }
    return out


# ----------------------------------------------------------------- điểm vào
def load_levels():
    try:
        with open(os.path.join(LEVELS_DIR, 'levels.json'), encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return []


def level_path(level_id):
    safe = ''.join(c for c in level_id if c.isalnum() or c in '_-')
    return os.path.join(DATA_DIR, safe + '.json')


def generate(level):
    """level: dict {id, name, lat, lon, radius, geocode?}. Trả về dict dữ liệu và ghi file levels/data/<id>.json."""
    lat, lon = float(level['lat']), float(level['lon'])
    radius = int(level.get('radius', 1000))
    if level.get('geocode'):
        g = geocode(level['geocode'], (lat, lon))
        if g:
            lat, lon = g
            print('  [*] Tâm bản đồ (Nominatim): %.5f, %.5f' % (lat, lon))
    osm = fetch_overpass(lat, lon, radius)
    n = len(osm.get('elements', []))
    print('  [*] Đã nhận %d đối tượng OSM, đang dựng dữ liệu màn chơi...' % n)
    if n == 0:
        raise RuntimeError('OpenStreetMap không trả về đối tượng nào quanh toạ độ này.')
    data = convert(osm, lat, lon, radius, level)
    os.makedirs(DATA_DIR, exist_ok=True)
    path = level_path(level['id'])
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    os.replace(tmp, path)
    print('  [+] %d nhà, %d đường, %d cây -> %s (%.0f KB)' % (len(data['buildings']), len(data['roads']), len(data['trees']), path, os.path.getsize(path) / 1024))
    return data


def slugify(text):
    import re
    import unicodedata
    t = unicodedata.normalize('NFKD', text.replace('đ', 'd').replace('Đ', 'D')).encode('ascii', 'ignore').decode('ascii').lower()
    return re.sub(r'[^a-z0-9]+', '_', t).strip('_')[:28] or 'dia_diem'


def save_levels(levels):
    os.makedirs(LEVELS_DIR, exist_ok=True)
    path = os.path.join(LEVELS_DIR, 'levels.json')
    with open(path + '.tmp', 'w', encoding='utf-8') as f:
        json.dump(levels, f, ensure_ascii=False, indent=2)
    os.replace(path + '.tmp', path)


def create_level(query, radius=1000):
    """Gõ tên địa điểm → tìm toạ độ → thêm vào levels.json → tải OSM và dựng dữ liệu. Trả về dict màn chơi."""
    query = (query or '').strip()
    if len(query) < 3:
        raise RuntimeError('Hãy gõ tên địa điểm cụ thể hơn (ít nhất 3 ký tự).')
    radius = max(300, min(2000, int(radius or 1000)))
    found = geocode_place(query)
    if not found:
        raise RuntimeError('Không tìm thấy địa điểm "%s". Thử thêm tên thành phố/quốc gia, ví dụ "Hồ Gươm, Hà Nội".' % query)
    lat, lon, display = found
    levels = load_levels()
    custom = [l for l in levels if not l.get('builtin')]
    if len(custom) >= 40:
        raise RuntimeError('Đã có quá nhiều màn tự tạo (40). Hãy xoá bớt trong levels/levels.json.')
    # cùng một chỗ (cách < 150 m) và cùng bán kính: dùng lại màn đã có
    for l in custom:
        if haversine(lat, lon, float(l['lat']), float(l['lon'])) < 150 and int(l.get('radius', 1000)) == radius:
            if not os.path.exists(level_path(l['id'])):
                generate(l)
            return l
    short = ', '.join(p.strip() for p in display.split(',')[:2]) or query
    base = slugify(query)
    lid = '%s_%d' % (base, abs(hash((round(lat, 4), round(lon, 4), radius))) % 10000)
    lv = {'id': lid, 'name': '📍 ' + short, 'lat': round(lat, 6), 'lon': round(lon, 6), 'radius': radius}
    generate(lv)                          # lỗi thì chưa ghi vào danh sách
    levels.append(lv)
    save_levels(levels)
    return lv


def main(argv):
    import argparse
    ap = argparse.ArgumentParser(description='Tải OSM và tạo dữ liệu màn chơi')
    ap.add_argument('level_id', nargs='?')
    ap.add_argument('--lat', type=float)
    ap.add_argument('--lon', type=float)
    ap.add_argument('--radius', type=int, default=1000)
    ap.add_argument('--id', default='custom')
    ap.add_argument('--name', default='Màn tuỳ chỉnh')
    a = ap.parse_args(argv)
    if a.level_id:
        lv = next((l for l in load_levels() if l.get('id') == a.level_id), None)
        if not lv:
            sys.exit('Không thấy màn "%s" trong levels/levels.json' % a.level_id)
    elif a.lat is not None and a.lon is not None:
        lv = {'id': a.id, 'name': a.name, 'lat': a.lat, 'lon': a.lon, 'radius': a.radius}
    else:
        sys.exit('Dùng: python levelgen.py <id màn>   hoặc   --lat .. --lon .. [--radius 1000 --id abc]')
    generate(lv)


if __name__ == '__main__':
    main(sys.argv[1:])
