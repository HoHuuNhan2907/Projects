/* =====================================================================
 * vehicles.js — xe cộ trên đường của các màn OSM (Cầu Rồng, Hồ Gươm, ĐH SPKT...)
 *   Vehicles.init(scene, campus, data)   gọi 1 lần sau CampusLevel.build
 *   Vehicles.update(dt, focus)           gọi mỗi khung hình (focus = vị trí người chơi / camera)
 *   Vehicles.heightAt(x, z)              độ cao vật cản của xe đang đỗ (0 = trống) — dùng cho va chạm
 * Model: models/vehicles/<Tên>.glb (thiếu file nào thì bỏ qua loại xe đó).
 * Toạ độ: x = Đông, z = Nam, y = lên. Xe đỗ đặt theo hạt giống cố định → mọi người chơi
 * trong cùng màn thấy xe đỗ giống nhau. Xe CHẠY do MÁY CHỦ mô phỏng (vehsim.py) và gửi gói 'veh' cho mọi máy
 * → mọi người thấy cùng xe, cùng vị trí; xe giảm tốc / dừng trước người chơi (kể cả người chơi ở máy khác).
 *   Vehicles.onSnapshot(list)            nhận gói 'veh' từ máy chủ
 * ===================================================================== */
(function () {
    'use strict';

    // ---------------- cấu hình ----------------
    const CFG = {
        dir: 'models/vehicles/',
        parked: 140,            // số xe đỗ tối đa dọc lề đường
        moving: 45,             // số xe chạy
        bikes: 8,               // xe đạp chạy trên đường đi bộ / đường nhỏ
        lights: 40,             // số cột đèn giao thông tối đa
        showDist: 260,          // chỉ hiện xe trong bán kính này quanh người chơi (m)
        seed: 20260607
    };
    // len: chiều dài mục tiêu (m); front: hướng đầu xe trong file gốc
    const TYPES = {
        Taxi:       { len: 4.6, front: '+z', kind: 'car',  w: 3 },
        NormalCar1: { len: 4.4, front: '+z', kind: 'car',  w: 5 },
        NormalCar2: { len: 4.2, front: '+z', kind: 'car',  w: 5 },
        SUV:        { len: 4.8, front: '+z', kind: 'car',  w: 3 },
        SportsCar:  { len: 4.4, front: '+z', kind: 'car',  w: 1 },
        Cop:        { len: 4.6, front: '+z', kind: 'car',  w: 1 },
        Ambulance:  { len: 5.0, front: '+z', kind: 'car',  w: 1 },
        Bus:        { len: 7.5, front: '-x', kind: 'bus',  w: 2 },
        SchoolBus:  { len: 7,   front: '-x', kind: 'bus',  w: 1 },
        Bicycle:    { len: 1.8, front: '-z', kind: 'bike', w: 1 },
        TrafficLight: { h: 5.2, front: '-x', kind: 'light', w: 0 }
    };
    const FRONT_ROT = { '+z': 0, '-x': Math.PI / 2, '-z': Math.PI, '+x': -Math.PI / 2 };

    function mulberry32(a) {
        return function () {
            a |= 0; a = a + 0x6D2B79F5 | 0;
            let t = Math.imul(a ^ a >>> 15, 1 | a);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
    }
    const keyOf = (x, z) => Math.round(x * 10) + ',' + Math.round(z * 10);

    let scene = null, campus = null, rnd = null;
    const tpl = {};                         // tên → { root, len, hw (nửa rộng), h (cao), kind }
    const items = [];                       // mọi xe/đèn: { obj, x, z }  (để ẩn / hiện theo khoảng cách)
    const moving = [];                      // mọi xe do máy chủ đồng bộ (xe chạy + xe đỗ)
    const byId = new Map();
    let pending = null;                     // gói 'veh' tới trước khi model nạp xong
    let pendingLights = null;               // gói 'lights' tới trước khi model nạp xong
    let lightsPlaced = false;
    let serverSynced = false;               // đã nhận danh sách xe từ server
    const circles = new Map();              // lưới va chạm cho cột đèn: cell → [{x,z,r}]
    const CELL = 8;

    // ---------------- nạp model ----------------
    function prepare(name, gltf) {
        const cfg = TYPES[name];
        const inner = gltf.scene;
        const isDriveGlass = (cfg.kind === 'car' || cfg.kind === 'bus');
        inner.traverse(o => {
            if (!o.isMesh) return;
            o.castShadow = true; o.receiveShadow = false;
            (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => {
                if (m.metalness !== undefined) m.metalness = Math.min(m.metalness, 0.25);   // không có envmap → kim loại sẽ đen
                if (m.roughness !== undefined) m.roughness = Math.max(m.roughness, 0.35);
                if (isDriveGlass && /window/i.test(m.name || '')) {                         // chỉnh kính mờ chỉ cho xe con và xe buýt để thấy người lái
                    m.transparent = true;
                    m.opacity = 0.35;
                    m.depthWrite = false;
                    m.needsUpdate = true;
                }
            });
        });
        const pivot = new THREE.Group(); pivot.add(inner);
        pivot.rotation.y = FRONT_ROT[cfg.front];            // quay để đầu xe hướng +z
        pivot.updateMatrixWorld(true);
        let box = new THREE.Box3().setFromObject(pivot), size = new THREE.Vector3(); box.getSize(size);
        const k = cfg.kind === 'light' ? cfg.h / (size.y || 1) : cfg.len / (size.z || 1);
        const root = new THREE.Group(); root.add(pivot);
        root.scale.setScalar(k); root.updateMatrixWorld(true);
        box = new THREE.Box3().setFromObject(root);
        const c = new THREE.Vector3(); box.getCenter(c);
        pivot.position.set(-c.x / k, -box.min.y / k, -c.z / k);       // tâm xz về 0, bánh chạm đất
        root.updateMatrixWorld(true);
        box = new THREE.Box3().setFromObject(root); box.getSize(size);
        tpl[name] = { root, hw: size.x / 2, len: size.z, h: size.y, kind: cfg.kind };
    }
    function loadAll(done) {
        if (!THREE.GLTFLoader) { console.warn('[vehicles] thiếu GLTFLoader'); return; }
        const names = Object.keys(TYPES); let left = names.length;
        names.forEach(n => {
            new THREE.GLTFLoader().load(CFG.dir + n + '.glb?v=' + Date.now(), g => {
                try { prepare(n, g); } catch (e) { console.warn('[vehicles] lỗi xử lý', n, e); }
                if (--left === 0) done();
            }, undefined, () => { console.warn('[vehicles] không có', n + '.glb'); if (--left === 0) done(); });
        });
    }
    function spawn(name, x, z, yaw, fixed) {
        const t = tpl[name]; if (!t) return null;
        const obj = t.root.clone(true);
        obj.position.set(x, 0, z); obj.rotation.y = yaw;
        scene.add(obj);
        const it = { obj, x, z, name };
        items.push(it);
        if (fixed) addCircles(x, z, yaw, t);
        return it;
    }
    function pickType(kind, r) {
        const list = Object.keys(TYPES).filter(n => TYPES[n].kind === kind && tpl[n]);
        if (!list.length) return null;
        let tot = 0; list.forEach(n => tot += TYPES[n].w);
        let v = r * tot;
        for (const n of list) { v -= TYPES[n].w; if (v <= 0) return n; }
        return list[0];
    }

    // ---------------- va chạm xe đỗ (vài hình tròn dọc thân xe) ----------------
    function addCircles(x, z, yaw, t) {
        const r = t.hw, n = Math.max(2, Math.round(t.len / (r * 1.4)));
        const dx = Math.sin(yaw), dz = Math.cos(yaw);
        for (let i = 0; i < n; i++) {
            const s = (-(n - 1) / 2 + i) * (t.len - 2 * r) / Math.max(1, n - 1);
            const cx = x + dx * s, cz = z + dz * s;
            const key = Math.floor(cx / CELL) + ',' + Math.floor(cz / CELL);
            let a = circles.get(key); if (!a) circles.set(key, a = []);
            a.push({ x: cx, z: cz, r: r + 0.35, h: t.h });
        }
    }
    function heightAt(x, z, ignoreId) {
        const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL);
        for (let i = cx - 1; i <= cx + 1; i++) for (let j = cz - 1; j <= cz + 1; j++) {
            const a = circles.get(i + ',' + j); if (!a) continue;
            for (const c of a) { const dx = x - c.x, dz = z - c.z; if (dx * dx + dz * dz < c.r * c.r) return c.h; }
        }
        return movingHeightAt(x, z, ignoreId);
    }

    // ---------------- đồ thị đường ----------------
    let roads = [];                         // { pts:[[x,z]...], w, t, len }
    let nodeMap = new Map();                // key → [{ r, i }]
    function buildGraph(data) {
        roads = [];
        (data.roads || []).forEach(r => {
            const p = r.p || []; const pts = [];
            for (let i = 0; i + 1 < p.length; i += 2) pts.push([p[i], p[i + 1]]);
            if (pts.length < 2) return;
            let len = 0; for (let i = 0; i + 1 < pts.length; i++) len += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
            roads.push({ pts, w: r.w || 4, t: r.t || 0, len, n: r.n || '' });
        });
        nodeMap = new Map();
        roads.forEach((rd, ri) => { if (rd.t > 1) return; rd.pts.forEach((p, i) => { const k = keyOf(p[0], p[1]); let a = nodeMap.get(k); if (!a) nodeMap.set(k, a = []); a.push({ r: ri, i }); }); });
    }
    const usable = (x, z) => !campus.blocked(x, z) && !campus.inLake(x, z);

    // ---------------- xe đỗ ----------------
    function placeParked() {
        const cand = roads.map((r, i) => i).filter(i => roads[i].t <= 1 && roads[i].w >= 8 && roads[i].len > 25);
        const taken = new Map();
        const free = (x, z, rad) => {
            const cx = Math.floor(x / 8), cz = Math.floor(z / 8);
            for (let i = cx - 1; i <= cx + 1; i++) for (let j = cz - 1; j <= cz + 1; j++) {
                const a = taken.get(i + ',' + j); if (a) for (const q of a) if (Math.hypot(q[0] - x, q[1] - z) < rad) return false;
            }
            return true;
        };
        const isJunction = p => (nodeMap.get(keyOf(p[0], p[1])) || []).length > 1;
        let n = 0, tries = 0;
        while (n < CFG.parked && tries++ < CFG.parked * 40 && cand.length) {
            const rd = roads[cand[Math.floor(rnd() * cand.length)]];
            let s = 8 + rnd() * (rd.len - 16), acc = 0, seg = 0;
            for (; seg + 1 < rd.pts.length; seg++) {
                const L = Math.hypot(rd.pts[seg + 1][0] - rd.pts[seg][0], rd.pts[seg + 1][1] - rd.pts[seg][1]);
                if (acc + L >= s) { s -= acc; break; } acc += L;
            }
            if (seg + 1 >= rd.pts.length) continue;
            const a = rd.pts[seg], b = rd.pts[seg + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
            if (L < 7) continue;
            if ((isJunction(a) && s < 7) || (isJunction(b) && L - s < 7)) continue;
            const dx = (b[0] - a[0]) / L, dz = (b[1] - a[1]) / L, u = s / L;
            const side = rnd() < 0.5 ? 1 : -1;
            const name = pickType('car', rnd()); if (!name) return;
            const t = tpl[name], off = rd.w / 2 - t.hw * 0.15;
            const x = a[0] + (b[0] - a[0]) * u - dz * side * off, z = a[1] + (b[1] - a[1]) * u + dx * side * off;
            if (Math.hypot(dx, dz) < 0.5) continue;
            const yaw = Math.atan2(dx, dz) + (side < 0 ? Math.PI : 0) + (rnd() < 0.06 ? Math.PI : 0);   // lề phải cùng chiều xe, lề trái ngược chiều
            // kiểm tra đầu, giữa, đuôi xe (cả hai bên thân) đều không đè lên nhà / cây / nước
            let ok = true;
            for (const sgn of [-1, 0, 1]) {
                for (const latS of [-1, 1]) {
                    const cx = x + dx * sgn * t.len / 2 - dz * latS * t.hw;
                    const cz = z + dz * sgn * t.len / 2 + dx * latS * t.hw;
                    if (!usable(cx, cz)) { ok = false; break; }
                }
                if (!ok) break;
            }
            if (!ok || !free(x, z, t.len + 1.2)) continue;
            const key = Math.floor(x / 8) + ',' + Math.floor(z / 8);
            let arr = taken.get(key); if (!arr) taken.set(key, arr = []); arr.push([x, z]);
            spawn(name, x, z, yaw, true); n++;
        }
        console.log('[vehicles] xe đỗ:', n);
    }

    // ---------------- cột đèn giao thông (đặt trên lề từ server) ----------------
    function onLights(list) {
        if (!Array.isArray(list) || lightsPlaced) return;
        if (!Object.keys(tpl).length) { pendingLights = list; return; }
        if (!tpl.TrafficLight) return;
        lightsPlaced = true;
        for (const e of list) {
            const x = e[0], z = e[1], yaw = e[2];
            spawn('TrafficLight', x, z, yaw, false);
            const key = Math.floor(x / CELL) + ',' + Math.floor(z / CELL);
            let a = circles.get(key); if (!a) circles.set(key, a = []);
            a.push({ x, z, r: 0.45 + 0.35, h: tpl.TrafficLight.h });
        }
        console.log('[vehicles] đèn giao thông (lề đường):', list.length);
    }

    // ---------------- xe chạy & xe đỗ: nhận từ máy chủ ----------------
    function onSnapshot(list) {
        if (!Array.isArray(list)) return;
        serverSynced = true;
        if (!Object.keys(tpl).length) { pending = (pending || []).concat(list); return; }
        for (const e of list) {
            const id = e[0], name = e[1], x = e[2], z = e[3], yaw = e[4], v = e[5], driverId = e[6] || '';
            let m = byId.get(id);
            if (!m) {
                const t = tpl[name]; if (!t) continue;
                const o = spawn(name, x, z, yaw, false); if (!o) continue;
                m = { id, name, kind: t.kind, o, hw: t.hw, len: t.len, h: t.h, x, z, yaw, tx: x, tz: z, tyaw: yaw, v: 0, driverId };
                byId.set(id, m); moving.push(m);
            }
            m.tx = x; m.tz = z; m.tyaw = yaw; m.v = v; m.driverId = driverId;
        }
    }
    function updateMovers(dt) {
        const k = 1 - Math.exp(-dt * 16);                 // nội suy mượt giữa các gói (15 Hz / 30 Hz)
        for (const m of moving) {
            const dx = m.tx - m.x, dz = m.tz - m.z;
            let d = m.tyaw - m.yaw; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
            if (Math.abs(dx) < 1e-4 && Math.abs(dz) < 1e-4 && Math.abs(d) < 1e-4) continue;
            if (dx * dx + dz * dz > 144) { m.x = m.tx; m.z = m.tz; m.yaw = m.tyaw; }   // lệch quá xa (vừa hiện lại / lag) → nhảy thẳng
            else { m.x += dx * k; m.z += dz * k; m.yaw += d * k; }
            const o = m.o; o.x = m.x; o.z = m.z; o.obj.position.set(m.x, 0, m.z); o.obj.rotation.y = m.yaw;
        }
    }
    // mọi xe đều là vật cản cứng: người chơi đi bộ không xuyên qua được
    function movingHeightAt(x, z, ignoreId) {
        for (const m of moving) {
            if (m.id === ignoreId) continue;
            const rx = x - m.x, rz = z - m.z;
            if (rx * rx + rz * rz > (m.len / 2 + 1.5) * (m.len / 2 + 1.5)) continue;
            const dx = Math.sin(m.yaw), dz = Math.cos(m.yaw), r = m.hw + 0.35;
            const along = Math.max(-(m.len / 2 - m.hw), Math.min(m.len / 2 - m.hw, rx * dx + rz * dz));   // điểm gần nhất trên trục xe
            const ex = rx - dx * along, ez = rz - dz * along;
            if (ex * ex + ez * ez < r * r) return m.h;
        }
        return 0;
    }

    // khoảng cách từ (x, z) tới mép OBB của xe
    function obbDist(x, z, m) {
        const dx = x - m.x, dz = z - m.z;
        const fx = Math.sin(m.yaw), fz = Math.cos(m.yaw);
        const lx = dx * fz - dz * fx;
        const lz = dx * fx + dz * fz;
        const ex = Math.max(0, Math.abs(lx) - m.hw);
        const ez = Math.max(0, Math.abs(lz) - m.len * 0.5);
        return Math.hypot(ex, ez);
    }

    // tìm xe hơi gần nhất trong tầm maxDist (< 2 m tới thân xe)
    function nearestDrivable(x, z, maxDist) {
        let best = null, bestD = maxDist;
        for (const m of moving) {
            if (m.kind !== 'car' && m.kind !== 'bus') continue;
            const d = obbDist(x, z, m);
            if (d < bestD) { bestD = d; best = m; }
        }
        return best ? { m: best, dist: bestD } : null;
    }

    // toạ độ ghế lái trong không gian thế giới
    function seatWorld(m, out) {
        const lx = m.kind === 'bus' ? m.hw * 0.36 : m.hw * 0.34;
        const ly = m.kind === 'bus' ? m.h * 0.30 : Math.max(0.02, m.h - 1.46);
        const lz = m.kind === 'bus' ? m.len * 0.30 : m.len * 0.04;
        const fx = Math.sin(m.yaw), fz = Math.cos(m.yaw);
        const res = out || {};
        res.x = m.x + lx * fz + lz * fx;
        res.y = ly;
        res.z = m.z - lx * fx + lz * fz;
        res.yaw = m.yaw + Math.PI;
        return res;
    }

    function getVehicle(id) { return byId.get(id) || null; }

    // ---------------- API ----------------
    function init(sc, camp, data) {
        scene = sc; campus = camp; rnd = mulberry32(CFG.seed);
        buildGraph(data);
        loadAll(() => {
            if (!Object.keys(tpl).length) { console.warn('[vehicles] không nạp được model nào — kiểm tra thư mục models/vehicles/'); return; }
            if (pendingLights) { const pl = pendingLights; pendingLights = null; onLights(pl); }
            if (pending) { const p = pending; pending = null; onSnapshot(p); }
            console.log('[vehicles] xe cộ: do máy chủ điều khiển & đồng bộ mọi người chơi');
        });
    }
    let visT = 0;
    function update(dt, focus) {
        if (!items.length || !focus) return;
        if (dt > 0.1) dt = 0.1;
        updateMovers(dt);
        visT -= dt;
        if (visT <= 0) {
            visT = 0.35; const R2 = CFG.showDist * CFG.showDist;
            for (const it of items) { const dx = it.x - focus.x, dz = it.z - focus.z; it.obj.visible = dx * dx + dz * dz < R2; }
        }
    }
    window.Vehicles = { init, update, heightAt, onSnapshot, onLights, nearestDrivable, seatWorld, getVehicle, obbDist, _cfg: CFG, _items: items, _moving: moving, _tpl: tpl };
})();
