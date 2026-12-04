#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
====================================================================
BOEING 747 LUXURY VILLA & EE2 SANCTUARY - LAN MULTIPLAYER SERVER
Zero-dependency Python 3 HTTP + WebSocket Server on Port 8899.
Supports 1-12 players exploring the 3D Airplane Villa simultaneously.
====================================================================
"""

import os
import sys
import time
import math
import json
import random
import socket
import struct
import base64
import hashlib
import threading
import urllib.parse
import webbrowser
import urllib.request
import levelgen
try:
    import vehsim
except Exception as _e:          # thiếu vehsim.py -> game vẫn chạy, chỉ không có xe đồng bộ
    vehsim = None
    print('  [!] Không nạp được vehsim.py:', _e)
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

PORT = 8899
SERVER_DIR = os.path.dirname(os.path.abspath(__file__))

def get_local_ip():
    """Detect the host's primary LAN IP for easy sharing."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('10.255.255.255', 1))
        ip = s.getsockname()[0]
    except Exception:
        ip = '127.0.0.1'
    finally:
        s.close()
    return ip


# -------------------------------------------------------------
# TỰ TẢI THƯ VIỆN three.js VỀ THƯ MỤC lib/ (để bạn bè LAN không cần Internet)
# -------------------------------------------------------------
LIB_DIR = os.path.join(SERVER_DIR, 'lib')
LIB_FILES = {
    'three.min.js': (100000, [
        'https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js',
        'https://cdn.jsdelivr.net/npm/three@0.128.0/build/three.min.js',
        'https://unpkg.com/three@0.128.0/build/three.min.js',
    ]),
    'OrbitControls.js': (5000, [
        'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/controls/OrbitControls.js',
        'https://unpkg.com/three@0.128.0/examples/js/controls/OrbitControls.js',
    ]),
    # Dùng để nạp mô hình .glb (người / hươu / cây) bạn tự xuất ra từ Empire Earth II
    'GLTFLoader.js': (20000, [
        'https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/loaders/GLTFLoader.js',
        'https://unpkg.com/three@0.128.0/examples/js/loaders/GLTFLoader.js',
    ]),
}

def ensure_libs():
    os.makedirs(LIB_DIR, exist_ok=True)
    for name, (min_size, urls) in LIB_FILES.items():
        path = os.path.join(LIB_DIR, name)
        if os.path.exists(path) and os.path.getsize(path) >= min_size:
            continue
        ok = False
        for url in urls:
            try:
                req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
                with urllib.request.urlopen(req, timeout=10) as r:
                    data = r.read()
                if len(data) >= min_size:
                    with open(path, 'wb') as f:
                        f.write(data)
                    print(f"  [+] Đã tải thư viện {name} về thư mục lib/")
                    ok = True
                    break
            except Exception:
                continue
        if not ok:
            print(f"  [!] Chưa tải được {name} (không có Internet?). Trình duyệt sẽ thử tải từ CDN.")

# -------------------------------------------------------------
# PURE PYTHON WEBSOCKET RFC 6455 IMPLEMENTATION
# -------------------------------------------------------------
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

def ws_handshake_key(sec_key):
    return base64.b64encode(hashlib.sha1((sec_key.strip() + WS_GUID).encode('ascii')).digest()).decode('ascii')

def encode_ws_frame(message_str):
    data = message_str.encode('utf-8')
    length = len(data)
    if length <= 125:
        header = bytes([0x81, length])
    elif length <= 65535:
        header = struct.pack('!BBH', 0x81, 126, length)
    else:
        header = struct.pack('!BBQ', 0x81, 127, length)
    return header + data

def decode_ws_frame(stream):
    """Read a single RFC 6455 frame from a socket stream."""
    try:
        head = stream.read(2)
        if not head or len(head) < 2:
            return None, None
        b1, b2 = head[0], head[1]
        fin = (b1 & 0x80) != 0
        opcode = b1 & 0x0F
        masked = (b2 & 0x80) != 0
        payload_len = b2 & 0x7F

        if payload_len == 126:
            ext = stream.read(2)
            if len(ext) < 2:
                return None, None
            payload_len = struct.unpack('!H', ext)[0]
        elif payload_len == 127:
            ext = stream.read(8)
            if len(ext) < 8:
                return None, None
            payload_len = struct.unpack('!Q', ext)[0]

        mask = stream.read(4) if masked else None
        if masked and (not mask or len(mask) < 4):
            return None, None

        payload = bytearray()
        remaining = payload_len
        while remaining > 0:
            chunk = stream.read(min(remaining, 65536))
            if not chunk:
                return None, None
            payload.extend(chunk)
            remaining -= len(chunk)

        if masked:
            for i in range(len(payload)):
                payload[i] ^= mask[i % 4]

        return opcode, payload
    except Exception:
        return None, None

# -------------------------------------------------------------
# GAME STATE & CLIENT MANAGER
# -------------------------------------------------------------
class GameManager:
    def __init__(self):
        self.lock = threading.Lock()
        self.clients = {}  # {client_id: {"socket": s, "player": dict}}
        self.next_id = 1
        self.world_state = {
            "lights_night": False,
            "bbq_active": False,
            "cockpit_alert": False,
            "campfire_active": True,
            "door_open": False,
            "windshield_open": False
        }

    def add_client(self, client_sock, player_name, color, gender='male', hair='', hair_color='#2b1b12', skin='', level='b747'):
        with self.lock:
            cid = f"P_{self.next_id}"
            self.next_id += 1
            # Random spawn near L2 door / Entrance of 747
            player = {
                "id": cid,
                "name": player_name or f"Thực Khách #{cid}",
                "color": color or "#38bdf8",
                "gender": gender if gender in ('male', 'female') else 'male',
                "hair": hair if hair in ('short', 'afro', 'bob', 'long', 'ponytail', 'bun', 'none') else '',
                "skin": skin if skin in ('light', 'yellow', 'tan', 'brown', 'dark') else '',
                "hairColor": hair_color if (isinstance(hair_color, str) and len(hair_color) <= 9 and hair_color.startswith('#')) else '#2b1b12',
                "x": random.uniform(-1.0, 1.0),
                "y": 6.2 if level == 'b747' else 1.65, # Cabin Main Deck floor / mặt đất ở màn ngoài trời
                "z": (15.0 if level == 'b747' else 0.0) + random.uniform(-1.0, 1.0), # Near entrance door L2
                "yaw": 0.0,
                "state": "idle", # idle, walk, sit, bbq, drive
                "room": "Lối Vào Cửa L2" if level == 'b747' else "Khuôn viên",
                "level": level,
                "veh_id": None
            }
            self.clients[cid] = {"socket": client_sock, "player": player, "level": level}
            return cid, player

    def remove_client(self, cid):
        with self.lock:
            info = self.clients.pop(cid, None)
        if info:
            release_client_vehicle(cid, info.get("level", "b747"))

    def update_player(self, cid, data, veh_id=None):
        with self.lock:
            if cid in self.clients:
                p = self.clients[cid]["player"]
                for k in ["x", "y", "z", "yaw", "state", "room"]:
                    if k in data:
                        p[k] = data[k]
                p["veh_id"] = veh_id
                if veh_id is not None:
                    p["state"] = "drive"

    def broadcast(self, message_str, exclude_cid=None, level=None):
        frame = encode_ws_frame(message_str)
        dead = []
        with self.lock:
            for cid, info in list(self.clients.items()):
                if cid == exclude_cid:
                    continue
                if level is not None and info.get("level", "b747") != level:
                    continue   # mỗi màn là một phòng riêng
                try:
                    info["socket"].sendall(frame)
                except Exception:
                    dead.append((cid, info.get("level", "b747")))
            for d, _ in dead:
                if d in self.clients:
                    del self.clients[d]
        for d, dlv in dead:
            release_client_vehicle(d, dlv)

    def get_snapshot(self, level='b747'):
        with self.lock:
            players = [c["player"] for c in self.clients.values() if c.get("level", "b747") == level]
            return {"type": "snapshot", "players": players, "world": self.world_state}

game = GameManager()
LEVEL_LOCK = threading.Lock()
STREET_LOCK = threading.Lock()   # tên đường do người chơi đặt (lưu cạnh dữ liệu màn: levels/data/<id>.streets.json)
def update_level_in_background(lv):
    """Tải lại dữ liệu một màn cũ từ OpenStreetMap ở luồng nền (không làm người chơi chờ). Lỗi thì giữ nguyên bản cũ."""
    lid = lv.get('id')
    with LEVEL_LOCK:
        try:
            print('  [*] (nền) Đang cập nhật màn cũ "%s": thêm tên đường, nhãn cầu... bạn vẫn chơi bình thường, lần vào sau sẽ có.' % lid)
            levelgen.generate(lv)
        except Exception as e:
            print('  [!] (nền) Chưa cập nhật được màn "%s" (%s) - giữ bản cũ, lần chạy server sau sẽ thử lại.' % (lid, e))


LEVEL_CHECKED = set()          # các màn đã kiểm tra phiên bản dữ liệu trong lần chạy server này


# -------------------------------------------------------------
# XE CỘ DÙNG CHUNG: máy chủ mô phỏng, mọi người chơi cùng màn thấy y hệt nhau
# -------------------------------------------------------------
VEH_SIMS = {}                 # level_id -> VehicleSim (None = màn không có dữ liệu đường)
VEH_LOCK = threading.Lock()

def get_vehicle_sim(lid):
    if lid in VEH_SIMS:
        return VEH_SIMS[lid]
    sim = None
    try:
        if lid != 'b747' and vehsim is not None:
            path = levelgen.level_path(lid)
            if os.path.exists(path):
                sim = vehsim.VehicleSim(lid, path)
                print('  [*] Đã tạo mô phỏng xe cho màn "%s": %d xe' % (lid, len(sim.movers)))
    except Exception as e:
        print('  [!] Không tạo được mô phỏng xe cho "%s": %s' % (lid, e))
    VEH_SIMS[lid] = sim
    return sim

def release_client_vehicle(cid, lid):
    if lid == 'b747':
        return
    snap = None
    with VEH_LOCK:
        sim = VEH_SIMS.get(lid)
        if sim:
            vid = sim.release_driver(cid)
            if vid is not None:
                m = sim.by_id.get(vid)
                if m:
                    snap = [[m.id, m.name, round(m.x, 2), round(m.z, 2), round(m.yaw, 3), round(m.v, 2), '']]
    if snap:
        game.broadcast(json.dumps({"type": "veh", "v": snap}, separators=(',', ':')), level=lid)

def vehicle_loop():
    TICK = 1.0 / 30.0
    last = time.time()
    n = 0
    while True:
        time.sleep(TICK)
        now = time.time()
        dt = now - last
        last = now
        n += 1
        try:
            with game.lock:
                by_level = {}
                for cid, info in game.clients.items():
                    p = info["player"]
                    lid = info.get("level", "b747")
                    by_level.setdefault(lid, []).append((cid, p.get("x", 0.0), p.get("z", 0.0), p.get("veh_id")))
            for lid, entries in by_level.items():
                snap = None
                with VEH_LOCK:
                    sim = get_vehicle_sim(lid)
                    if not sim:
                        continue
                    people = [
                        (x, z) for (cid, x, z, _) in entries
                        if sim.driver_veh_id(cid) is None and isinstance(x, (int, float)) and isinstance(z, (int, float))
                    ]
                    sim.step(dt, people)
                    # Đồng bộ toạ độ server của người đang lái theo xe
                    with game.lock:
                        for cid, _, _, _ in entries:
                            vid = sim.driver_veh_id(cid)
                            info = game.clients.get(cid)
                            if info:
                                info["player"]["veh_id"] = vid
                                if vid is not None:
                                    m = sim.by_id.get(vid)
                                    if m:
                                        info["player"]["x"] = m.x
                                        info["player"]["z"] = m.z
                    # Xe có người lái: 30 Hz; các xe còn lại: 15 Hz
                    if n % 2 == 0:
                        snap = sim.snapshot(full=False, driven_only=False)
                    else:
                        snap = sim.snapshot(full=False, driven_only=True)
                if snap:
                    game.broadcast(json.dumps({"type": "veh", "v": snap}, separators=(',', ':')), level=lid)
            with VEH_LOCK:
                for lid in [k for k in VEH_SIMS if k not in by_level]:
                    VEH_SIMS.pop(lid, None)      # không còn ai trong màn -> bỏ mô phỏng (vào lại sẽ tạo mới)
        except Exception as e:
            print('  [!] Lỗi vòng lặp xe:', e)

# -------------------------------------------------------------
# HTTP & WEBSOCKET HANDLER
# -------------------------------------------------------------
class VillaHTTPHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=SERVER_DIR, **kwargs)

    def end_headers(self):
        # Không cache để luôn nhận game.js / mô hình mới nhất
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_message(self, format, *args):
        pass  # bớt rác trong cửa sổ lệnh

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        route = urllib.parse.urlparse(self.path)
        if route.path == '/api/levels':
            out = []
            for lv in levelgen.load_levels():
                ready = lv.get('builtin') or os.path.exists(levelgen.level_path(lv['id']))
                out.append({'id': lv['id'], 'name': lv.get('name', lv['id']), 'ready': bool(ready)})
            if not any(l['id'] == 'b747' for l in out):
                out.insert(0, {'id': 'b747', 'name': '✈️ Biệt thự Boeing 747', 'ready': True})
            self.send_json(out)
            return
        if route.path == '/api/newlevel':
            q = urllib.parse.parse_qs(route.query or '')
            name = (q.get('q') or [''])[0]
            try:
                radius = int((q.get('radius') or ['1000'])[0])
            except ValueError:
                radius = 1000
            try:
                with LEVEL_LOCK:
                    print('  [*] Tạo màn mới từ địa điểm: "%s" (bán kính %d m)...' % (name, radius))
                    lv = levelgen.create_level(name, radius)
                self.send_json({'id': lv['id'], 'name': lv['name']})
            except Exception as e:
                print('  [!] Không tạo được màn: %s' % e)
                self.send_json({'error': str(e)}, 400)
            return
        if route.path.startswith('/api/streetnames/') or route.path == '/api/setstreet':
            import re as _re
            q = urllib.parse.parse_qs(route.query or '')
            lid = route.path[len('/api/streetnames/'):] if route.path.startswith('/api/streetnames/') else (q.get('level') or [''])[0]
            if not _re.fullmatch(r'[\w-]{1,60}', lid or '') or lid == 'b747':
                self.send_json({'error': 'Màn không hợp lệ'}, 400)
                return
            spath = os.path.join(levelgen.DATA_DIR, lid + '.streets.json')
            try:
                with STREET_LOCK:
                    try:
                        with open(spath, 'r', encoding='utf-8') as f:
                            items = json.load(f)
                        if not isinstance(items, list):
                            items = []
                    except Exception:
                        items = []
                    if route.path == '/api/setstreet':
                        x = float((q.get('x') or ['0'])[0]); z = float((q.get('z') or ['0'])[0])
                        n = (q.get('n') or [''])[0]
                        n = _re.sub(r'[\x00-\x1f<>\\"`]', '', n)
                        n = _re.sub(r'\s+', ' ', n).strip()[:40]
                        items = [e for e in items if math.hypot(e.get('x', 0) - x, e.get('z', 0) - z) > 2.5]    # cùng đoạn đường: thay tên cũ
                        if n:
                            items.append({'x': round(x, 1), 'z': round(z, 1), 'n': n})
                        items = items[-500:]
                        os.makedirs(levelgen.DATA_DIR, exist_ok=True)
                        tmp = spath + '.tmp'
                        with open(tmp, 'w', encoding='utf-8') as f:
                            json.dump(items, f, ensure_ascii=False, separators=(',', ':'))
                        os.replace(tmp, spath)
                        print('  [+] Tên đường (%s): %s' % (lid, n or '(xoá)'))
                self.send_json(items)
            except Exception as e:
                print('  [!] Lỗi tên đường: %s' % e)
                self.send_json({'error': str(e)}, 400)
            return
        if route.path.startswith('/api/level/'):
            lid = route.path[len('/api/level/'):]
            lv = next((l for l in levelgen.load_levels() if l.get('id') == lid and not l.get('builtin')), None)
            if not lv:
                self.send_json({'error': 'Không có màn "%s" trong levels/levels.json' % lid}, 404)
                return
            path = levelgen.level_path(lid)
            refresh = 'refresh=1' in (route.query or '')
            try:
                with LEVEL_LOCK:                      # chỉ một luồng tải; các máy khác đợi rồi dùng chung kết quả
                    if refresh or not os.path.exists(path):
                        print('  [*] Đang tải dữ liệu bản đồ cho màn "%s" từ OpenStreetMap...' % lid)
                        levelgen.generate(lv)
                    elif lid not in LEVEL_CHECKED:
                        # màn cũ chưa có tên đường / nhãn cầu -> tải lại một lần; không có mạng thì giữ nguyên bản cũ
                        LEVEL_CHECKED.add(lid)
                        try:
                            with open(path, 'r', encoding='utf-8') as f:
                                ver = json.load(f).get('version', 1)
                        except Exception:
                            ver = 0
                        if ver < levelgen.DATA_VERSION:
                            threading.Thread(target=update_level_in_background, args=(lv,), daemon=True).start()
                with open(path, 'rb') as f:
                    body = f.read()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json; charset=utf-8')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            except Exception as e:
                print('  [!] Lỗi tải màn "%s": %s' % (lid, e))
                self.send_json({'error': str(e)}, 503)
            return

        # Danh sách livery: mỗi thư mục con của b747/liveries/ là một bộ sơn
        if self.path.split('?')[0] == '/api/liveries':
            base = os.path.join(SERVER_DIR, 'b747', 'liveries')
            names = []
            try:
                meta = {}
                mp = os.path.join(base, 'liveries.json')
                if os.path.exists(mp):
                    meta = {x['id']: x.get('name', x['id']) for x in json.load(open(mp, encoding='utf-8'))}
                for d in sorted(os.listdir(base)):
                    if os.path.isdir(os.path.join(base, d)):
                        names.append({'id': d, 'name': meta.get(d, d.replace('_', ' '))})
            except Exception:
                pass
            body = json.dumps(names, ensure_ascii=False).encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        # WebSocket Upgrade Request
        if self.headers.get('Upgrade', '').lower() == 'websocket':
            sec_key = self.headers.get('Sec-WebSocket-Key')
            if not sec_key:
                self.send_error(400, "Missing Sec-WebSocket-Key")
                return

            accept_key = ws_handshake_key(sec_key)
            self.send_response(101, 'Switching Protocols')
            self.send_header('Upgrade', 'websocket')
            self.send_header('Connection', 'Upgrade')
            self.send_header('Sec-WebSocket-Accept', accept_key)
            self.end_headers()

            self.handle_websocket()
            return

        super().do_GET()

    def handle_websocket(self):
        sock = self.connection
        sock_stream = sock.makefile('rwb', buffering=0)

        cid = None
        try:
            # First handshake frame from client containing nickname & color
            opcode, payload = decode_ws_frame(sock_stream)
            if opcode != 1 or not payload:
                return

            init_data = json.loads(payload.decode('utf-8'))
            name = init_data.get('name', 'Khách Vãng Lai')
            color = init_data.get('color', '#38bdf8')
            gender = init_data.get('gender', 'male')

            level = ''.join(c for c in str(init_data.get('level', 'b747')) if c.isalnum() or c in '_-')[:40] or 'b747'
            cid, my_player = game.add_client(sock, name, color, gender, init_data.get('hair', ''), init_data.get('hairColor', '#2b1b12'), init_data.get('skin', ''), level)
            print(f" [+] [LAN] Người chơi '{name}' (ID: {cid}) đã vào màn '{level}'!")

            # Welcome message with own ID and initial world snapshot
            init_vehicles = None
            init_lights = None
            if level != 'b747':
                with VEH_LOCK:
                    sim = get_vehicle_sim(level)
                    if sim:
                        init_vehicles = sim.snapshot(full=True)
                        init_lights = sim.lights
            welcome_payload = {
                "type": "welcome",
                "your_id": cid,
                "server_time": time.time(),
                "player": my_player,
                "snapshot": game.get_snapshot(level)
            }
            if init_vehicles is not None:
                welcome_payload["vehicles"] = init_vehicles
            if init_lights is not None:
                welcome_payload["lights"] = init_lights
            welcome_msg = json.dumps(welcome_payload, separators=(',', ':'))
            sock.sendall(encode_ws_frame(welcome_msg))

            # Announce to everyone else
            join_msg = json.dumps({
                "type": "player_joined",
                "player": my_player
            })
            game.broadcast(join_msg, exclude_cid=cid, level=level)

            # Continuous frame loop
            while True:
                opcode, payload = decode_ws_frame(sock_stream)
                if opcode is None or opcode == 8: # Close frame
                    break
                if opcode != 1 or not payload:
                    continue

                msg = json.loads(payload.decode('utf-8'))
                mtype = msg.get("type")

                if mtype == "move":
                    veh_id = None
                    if level != 'b747':
                        with VEH_LOCK:
                            sim = VEH_SIMS.get(level)
                            if sim:
                                veh_id = sim.driver_veh_id(cid)
                    state_out = "drive" if veh_id is not None else msg.get("state")
                    game.update_player(cid, msg, veh_id=veh_id)
                    # Broadcast movement to all other players (veh_id do server tự suy ra)
                    broadcast_payload = json.dumps({
                        "type": "player_moved",
                        "id": cid,
                        "x": msg.get("x"),
                        "y": msg.get("y"),
                        "z": msg.get("z"),
                        "yaw": msg.get("yaw"),
                        "state": state_out,
                        "room": msg.get("room"),
                        "veh_id": veh_id
                    })
                    game.broadcast(broadcast_payload, exclude_cid=cid, level=level)

                elif mtype == "veh_enter" and level != 'b747':
                    try:
                        req_id = int(msg.get("id"))
                    except (TypeError, ValueError):
                        req_id = -1
                    with game.lock:
                        cinfo = game.clients.get(cid)
                        px = cinfo["player"].get("x", 0.0) if cinfo else 0.0
                        pz = cinfo["player"].get("z", 0.0) if cinfo else 0.0
                    ok, reason, one_snap = False, 'Mô phỏng xe chưa sẵn sàng', None
                    with VEH_LOCK:
                        sim = get_vehicle_sim(level)
                        if sim:
                            ok, reason = sim.enter_vehicle(req_id, cid, float(px), float(pz))
                            if ok:
                                m = sim.by_id.get(req_id)
                                if m:
                                    one_snap = [[m.id, m.name, round(m.x, 2), round(m.z, 2), round(m.yaw, 3), round(m.v, 2), cid]]
                    if ok:
                        with game.lock:
                            cinfo = game.clients.get(cid)
                            if cinfo:
                                cinfo["player"]["veh_id"] = req_id
                                cinfo["player"]["state"] = "drive"
                                pm = dict(cinfo["player"])
                            else:
                                pm = {}
                        sock.sendall(encode_ws_frame(json.dumps({"type": "veh_entered", "id": req_id})))
                        if one_snap:
                            game.broadcast(json.dumps({"type": "veh", "v": one_snap}, separators=(',', ':')), level=level)
                        game.broadcast(json.dumps({
                            "type": "player_moved", "id": cid,
                            "x": pm.get("x"), "y": pm.get("y"), "z": pm.get("z"),
                            "yaw": pm.get("yaw"), "state": "drive", "room": pm.get("room"), "veh_id": req_id
                        }), exclude_cid=cid, level=level)
                    else:
                        sock.sendall(encode_ws_frame(json.dumps({"type": "veh_denied", "id": req_id, "reason": reason})))

                elif mtype == "veh_input" and level != 'b747':
                    with VEH_LOCK:
                        sim = VEH_SIMS.get(level)
                        if sim:
                            sim.set_driver_input(cid, msg.get("t", 0.0), msg.get("s", 0.0), msg.get("b", 0.0))

                elif mtype == "veh_exit" and level != 'b747':
                    one_snap = None
                    vid = None
                    with VEH_LOCK:
                        sim = VEH_SIMS.get(level)
                        if sim:
                            vid = sim.release_driver(cid)
                            if vid is not None:
                                m = sim.by_id.get(vid)
                                if m:
                                    one_snap = [[m.id, m.name, round(m.x, 2), round(m.z, 2), round(m.yaw, 3), round(m.v, 2), '']]
                    with game.lock:
                        cinfo = game.clients.get(cid)
                        if cinfo:
                            cinfo["player"]["veh_id"] = None
                            if cinfo["player"].get("state") == "drive":
                                cinfo["player"]["state"] = "idle"
                            pm = dict(cinfo["player"])
                        else:
                            pm = {}
                    if vid is not None:
                        sock.sendall(encode_ws_frame(json.dumps({"type": "veh_exited", "id": vid})))
                        game.broadcast(json.dumps({
                            "type": "player_moved", "id": cid,
                            "x": pm.get("x"), "y": pm.get("y"), "z": pm.get("z"),
                            "yaw": pm.get("yaw"), "state": pm.get("state", "idle"), "room": pm.get("room"), "veh_id": None
                        }), exclude_cid=cid, level=level)
                    if one_snap:
                        game.broadcast(json.dumps({"type": "veh", "v": one_snap}, separators=(',', ':')), level=level)

                elif mtype == "chat":
                    text = msg.get("text", "").strip()
                    if text:
                        chat_payload = json.dumps({
                            "type": "chat",
                            "id": cid,
                            "name": my_player["name"],
                            "color": my_player["color"],
                            "text": text,
                            "time": time.strftime("%H:%M")
                        })
                        game.broadcast(chat_payload, level=level)

                elif mtype == "world_action":
                    action = msg.get("action")
                    if action == "toggle_night":
                        game.world_state["lights_night"] = not game.world_state["lights_night"]
                    elif action == "toggle_bbq":
                        game.world_state["bbq_active"] = not game.world_state["bbq_active"]
                    elif action == "cockpit_alarm":
                        game.world_state["cockpit_alert"] = not game.world_state["cockpit_alert"]
                    elif action == "toggle_door":
                        game.world_state["door_open"] = not game.world_state.get("door_open", False)
                    elif action == "toggle_windshield":
                        game.world_state["windshield_open"] = not game.world_state.get("windshield_open", False)

                    game.broadcast(json.dumps({
                        "type": "world_update",
                        "action": action,
                        "world": game.world_state,
                        "by": my_player["name"]
                    }), level=level)

        except Exception as e:
            pass
        finally:
            if cid:
                print(f" [-] [LAN] Người chơi (ID: {cid}) đã rời khỏi nhà.")
                game.remove_client(cid)
                game.broadcast(json.dumps({"type": "player_left", "id": cid}), level=level)

# -------------------------------------------------------------
# MAIN RUNNER
# -------------------------------------------------------------
def run_server():
    lan_ip = get_local_ip()
    ensure_libs()
    needed = ['index.html', 'game.js', 'b747/model.json', 'b747/model.bin']
    missing = [f for f in needed if not os.path.exists(os.path.join(SERVER_DIR, *f.split('/')))]
    print(f"  [*] Thư mục game: {SERVER_DIR}")
    if missing:
        print("  [!] THIẾU FILE: " + ", ".join(missing))
        print("  [!] Máy bay 747 sẽ không hiện (chỉ có mô hình tạm). Hãy giải nén đủ gói B747_FIX vào thư mục trên.")
    server = ThreadingHTTPServer(('0.0.0.0', PORT), VillaHTTPHandler)
    
    print("=" * 72)
    print("  BOEING 747 LUXURY VILLA & EE2 SANCTUARY - LAN MULTIPLAYER SERVER")
    print("=" * 72)
    print(f"  [+] Đang mở cổng nội bộ (Port): {PORT}")
    print(f"  [+] Địa chỉ Mạng LAN của bạn:   http://{lan_ip}:{PORT}")
    print(f"  [+] Địa chỉ Localhost:          http://localhost:{PORT}")
    print("-" * 72)
    print("  * HƯỚNG DẪN 10 NGƯỜI VÀO CHƠI:")
    print(f"    Gửi link sau cho bạn bè cùng mạng Wi-Fi/LAN:  http://{lan_ip}:{PORT}")
    print("    Không cần cài thêm bất cứ phần mềm hay JoinFS nào!")
    print("    Mở bằng trình duyệt bất kỳ (Chrome, Edge, Cốc Cốc, Safari, Điện thoại)")
    print("-" * 72)
    print("  * Nhấn Ctrl + C để dừng máy chủ bất cứ lúc nào.")
    print("=" * 72)

    threading.Thread(target=vehicle_loop, daemon=True).start()

    # Automatically launch browser on host
    threading.Thread(target=lambda: (time.sleep(1.2), webbrowser.open(f"http://localhost:{PORT}")), daemon=True).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n  [*] Máy chủ đã dừng. Cảm ơn bạn đã tham gia!")

if __name__ == '__main__':
    run_server()
