/* =====================================================================
 * campus.js — dựng màn chơi từ dữ liệu OpenStreetMap (levelgen.py → /api/level/<id>)
 *   window.CampusLevel.build(scene, data, { dirLight, camera }) → handle
 *   handle: { blocked(x,z), nameAt(x,z), spawn, radius, update(dt, focusPos), group }
 * Toạ độ: x = Đông, z = Nam, y = lên; mặt đất phẳng y = 0.
 * ===================================================================== */
(function () {
    'use strict';
    const PLAYER_R = 0.4;                           // bán kính chặn quanh người chơi (mép nhà)

    function mulberry32(a) {
        return function () {
            a |= 0; a = a + 0x6D2B79F5 | 0;
            let t = Math.imul(a ^ a >>> 15, 1 | a);
            t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
        };
    }
    const pairs = flat => { const o = []; for (let i = 0; i + 1 < flat.length; i += 2) o.push([flat[i], flat[i + 1]]); return o; };

    function pointInPoly(x, z, poly) {
        let c = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const xi = poly[i][0], zi = poly[i][1], xj = poly[j][0], zj = poly[j][1];
            if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi + 1e-12) + xi) c = !c;
        }
        return c;
    }
    function segDist(px, pz, ax, az, bx, bz) {
        const dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz;
        const t = L === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L));
        return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
    }
    function polyEdgeDist(x, z, poly) {
        let d = 1e9;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, segDist(x, z, poly[j][0], poly[j][1], poly[i][0], poly[i][1]));
        return d;
    }
    const polyBBox = poly => {
        let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
        poly.forEach(p => { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); });
        return [x0, z0, x1, z1];
    };
    function polyArea(poly) {
        let s = 0;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
        return Math.abs(s) / 2;
    }

    // Gộp nhiều BufferGeometry (đã toNonIndexed) thành một
    function mergeGeos(geos, attrs) {
        let n = 0;
        geos.forEach(g => n += g.attributes.position.count);
        const out = new THREE.BufferGeometry();
        attrs.forEach(name => {
            const size = geos[0].attributes[name].itemSize;
            const arr = new Float32Array(n * size);
            let o = 0;
            geos.forEach(g => { arr.set(g.attributes[name].array, o); o += g.attributes[name].array.length; });
            out.setAttribute(name, new THREE.BufferAttribute(arr, size));
        });
        return out;
    }

    // ---- ô lưới tìm vật cản nhanh ----
    function makeGrid(cell) {
        const map = new Map();
        const key = (cx, cz) => cx * 100003 + cz;
        return {
            add(bbox, obj) {
                for (let cx = Math.floor(bbox[0] / cell); cx <= Math.floor(bbox[2] / cell); cx++)
                    for (let cz = Math.floor(bbox[1] / cell); cz <= Math.floor(bbox[3] / cell); cz++) {
                        const k = key(cx, cz);
                        let a = map.get(k); if (!a) map.set(k, a = []);
                        a.push(obj);
                    }
            },
            at(x, z) { return map.get(key(Math.floor(x / cell), Math.floor(z / cell))) || null; }
        };
    }

    function windowTexture() {
        const c = document.createElement('canvas'); c.width = 128; c.height = 128;
        const g = c.getContext('2d');
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, 128, 128);
        g.fillStyle = 'rgba(0,0,0,0.10)'; g.fillRect(0, 0, 128, 5); g.fillRect(0, 123, 128, 5);   // vệt sàn giữa các tầng
        g.fillStyle = '#2f4358'; g.fillRect(26, 32, 76, 64);                                        // kính
        g.fillStyle = '#6f8aa5'; g.fillRect(26, 32, 76, 12);
        g.fillStyle = 'rgba(255,255,255,0.55)'; g.fillRect(24, 96, 80, 5);                          // bệ cửa
        g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(62, 32, 3, 64);                          // khung giữa
        const t = new THREE.CanvasTexture(c);
        t.wrapS = t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = 4;
        return t;
    }

    function labelSprite(text) {
        const c = document.createElement('canvas'); c.width = 512; c.height = 96;
        const g = c.getContext('2d');
        g.font = 'bold 40px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        const w = Math.min(500, g.measureText(text).width + 36);
        g.fillStyle = 'rgba(15,23,42,0.78)';
        g.beginPath(); g.roundRect ? g.roundRect(256 - w / 2, 12, w, 72, 16) : g.rect(256 - w / 2, 12, w, 72); g.fill();
        g.fillStyle = '#fff'; g.fillText(text.length > 28 ? text.slice(0, 27) + '…' : text, 256, 49);
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }));
        s.scale.set(16, 3, 1);
        return s;
    }

    function build(scene, data, opts) {
        opts = opts || {};
        const group = new THREE.Group();
        group.name = 'campus-level';
        scene.add(group);
        const R = data.radius || 1000;
        const limit = R + 40;                               // ra khỏi vùng dữ liệu thì chặn
        const grid = makeGrid(24);
        const treeCircles = [];
        const stats = { buildings: 0, roads: 0, trees: 0 };

        // ----- bầu trời + sương -----
        const HOR = new THREE.Color(0xcfe3f1), TOP = new THREE.Color(0x4f8fd6);
        scene.background = HOR.clone();
        scene.fog = new THREE.FogExp2(HOR.getHex(), 0.00075);
        {
            const g = new THREE.SphereGeometry(3400, 24, 16);
            const pos = g.attributes.position, col = new Float32Array(pos.count * 3), c = new THREE.Color();
            for (let i = 0; i < pos.count; i++) {
                const k = Math.max(0, pos.getY(i) / 3400);
                c.copy(HOR).lerp(TOP, Math.pow(k, 0.6));
                col.set([c.r, c.g, c.b], i * 3);
            }
            g.setAttribute('color', new THREE.BufferAttribute(col, 3));
            var sky = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
            sky.renderOrder = -10; sky.frustumCulled = false;
            group.add(sky);
        }

        // ----- mặt đất -----
        {
            const m = new THREE.Mesh(new THREE.PlaneGeometry(6000, 6000), new THREE.MeshLambertMaterial({ color: 0x8f8d7c, depthWrite: false }));
            m.rotation.x = -Math.PI / 2; m.receiveShadow = true;
            m.renderOrder = -10;                     // vẽ đầu tiên, không che vật nằm dưới y = 0 (người đang bơi)
            group.add(m);
        }

        // ----- mảng phẳng (cỏ, rừng, sân, đất trường, nước) -----
        const flatGeos = {};
        function addFlat(kind, poly) {
            try {
                const shape = new THREE.Shape(poly.map(p => new THREE.Vector2(p[0], -p[1])));
                const g = new THREE.ShapeGeometry(shape);
                g.rotateX(-Math.PI / 2);
                (flatGeos[kind] = flatGeos[kind] || []).push(g.toNonIndexed());
            } catch (e) { /* đa giác lỗi: bỏ qua */ }
        }
        const FLAT = {
            edu: { color: 0xc9c5b2, y: 0.015 }, grass: { color: 0x79b05f, y: 0.025 }, wood: { color: 0x5f9a4d, y: 0.03 },
            pitch: { color: 0x58a35d, y: 0.035 }, water: { color: 0x3f86c9, y: 0.045 }
        };
        const greens = [], waters = [];
        (data.green || []).forEach(g => {
            const poly = pairs(g.p); if (poly.length < 3) return;
            addFlat(g.t, poly); greens.push({ t: g.t, poly });
        });
        (data.water || []).forEach(w => {
            const poly = pairs(w.p); if (poly.length < 3) return;
            addFlat('water', poly);
            const o = { type: 'water', poly, bbox: polyBBox(poly) };
            waters.push(o);
            const b = o.bbox; grid.add([b[0] - 1, b[1] - 1, b[2] + 1, b[3] + 1], o);
        });
        Object.keys(flatGeos).forEach(kind => {
            const f = FLAT[kind]; if (!f) return;
            const g = mergeGeos(flatGeos[kind], ['position']);
            g.computeVertexNormals();
            const mat = new THREE.MeshLambertMaterial({ color: f.color, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
            if (kind === 'water') { mat.color.set(0x2f86d6); mat.transparent = true; mat.opacity = 0.62; mat.depthWrite = false; }
            const m = new THREE.Mesh(g, mat);
            m.position.y = f.y; m.receiveShadow = true;
            if (kind === 'water') m.renderOrder = 5;
            group.add(m);
        });

        // ----- đường (dải theo đường tâm) -----
        const ROAD = [{ color: 0x3f4247, y: 0.07, off: -3 }, { color: 0x4d5056, y: 0.06, off: -2 }, { color: 0xc4b9a3, y: 0.05, off: -1 }];
        function roadGeo(list, y) {
            const pos = [];
            const tri = (a, b, c) => pos.push(a[0], y, a[1], b[0], y, b[1], c[0], y, c[1]);
            list.forEach(r => {
                const pts = pairs(r.p), hw = r.w / 2;
                for (let i = 0; i + 1 < pts.length; i++) {
                    const a = pts[i], b = pts[i + 1];
                    const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz); if (L < 0.01) continue;
                    const nx = -dz / L * hw, nz = dx / L * hw;
                    const p1 = [a[0] + nx, a[1] + nz], p2 = [a[0] - nx, a[1] - nz], p3 = [b[0] - nx, b[1] - nz], p4 = [b[0] + nx, b[1] + nz];
                    tri(p1, p2, p3); tri(p1, p3, p4);            // CCW nhìn từ trên (+y): dùng DoubleSide cho chắc
                    if (i > 0) {                                  // đĩa tròn nối khúc cua
                        const q = pts[i - 1], ax = a[0] - q[0], az = a[1] - q[1];
                        const cross = Math.abs(ax * dz - az * dx) / (Math.hypot(ax, az) * L + 1e-9);
                        if (cross > 0.12) for (let k = 0; k < 8; k++) {
                            const t0 = k / 8 * 6.2832, t1 = (k + 1) / 8 * 6.2832;
                            tri(a, [a[0] + Math.cos(t0) * hw, a[1] + Math.sin(t0) * hw], [a[0] + Math.cos(t1) * hw, a[1] + Math.sin(t1) * hw]);
                        }
                    }
                }
            });
            if (!pos.length) return null;
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
            g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(pos.length).map((v, i) => i % 3 === 1 ? 1 : 0), 3));
            return g;
        }
        [0, 1, 2].forEach(kind => {
            const list = (data.roads || []).filter(r => r.t === kind);
            stats.roads += list.length;
            const g = roadGeo(list, ROAD[kind].y);
            if (!g) return;
            const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: ROAD[kind].color, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: ROAD[kind].off, polygonOffsetUnits: ROAD[kind].off }));
            m.receiveShadow = true;
            group.add(m);
        });
        {   // sông / kênh (dải nước)
            const list = data.rivers || [];
            const g = roadGeo(list, 0.05);
            if (g) { const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0x2f86d6, transparent: true, opacity: 0.62, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })); m.renderOrder = 5; group.add(m); }
        }

        // ----- nhà -----
        const wallTex = windowTexture();
        wallTex.repeat.set(1 / 3.6, 1 / 3.3);
        wallTex.offset.y = 1 - ((1 / 3.3) % 1);
        const WALLS = [0xece4d3, 0xdcd2bb, 0xf3e8c9, 0xd3dce0, 0xead8d2, 0xcddbc8, 0xf4dcb4, 0xe9e5dc];
        const wallPos = [], wallUv = [], wallNor = [], wallCol = [];
        const roofPos = [], roofNor = [], roofCol = [];
        const named = [];
        const col = new THREE.Color();
        (data.buildings || []).forEach((b, bi) => {
            const poly = pairs(b.p); if (poly.length < 3) return;
            let geo;
            try {
                const shape = new THREE.Shape(poly.map(p => new THREE.Vector2(p[0], -p[1])));
                geo = new THREE.ExtrudeGeometry(shape, { depth: b.h, bevelEnabled: false, steps: 1 });
            } catch (e) { return; }
            geo.rotateX(-Math.PI / 2);                       // (x, y, depth) → (x, depth, -y): y = độ cao, z = Nam
            const rng = mulberry32(bi * 7919 + 13);
            if (b.e) col.setHex(0xf2e6bf).offsetHSL((rng() - 0.5) * 0.02, 0, (rng() - 0.5) * 0.06);
            else col.setHex(WALLS[Math.floor(rng() * WALLS.length)]).offsetHSL((rng() - 0.5) * 0.03, 0, (rng() - 0.5) * 0.08);
            const roofHex = b.h < 9 && !b.e ? 0xa9644a : 0x9a9c9f;
            const rc = new THREE.Color(roofHex).offsetHSL(0, 0, (rng() - 0.5) * 0.06);
            const P = geo.attributes.position, N = geo.attributes.normal, U = geo.attributes.uv;
            const idx = geo.index ? geo.index.array : null;
            const triCount = (idx ? idx.length : P.count) / 3;
            const at = i => idx ? idx[i] : i;
            for (let t = 0; t < triCount; t++) {
                const i0 = at(t * 3), i1 = at(t * 3 + 1), i2 = at(t * 3 + 2);
                const ny = (N.getY(i0) + N.getY(i1) + N.getY(i2)) / 3;
                if (ny < -0.5) continue;                      // đáy: bỏ
                const is = [i0, i1, i2];
                if (ny > 0.5) {
                    is.forEach(i => { roofPos.push(P.getX(i), P.getY(i), P.getZ(i)); roofNor.push(0, 1, 0); roofCol.push(rc.r, rc.g, rc.b); });
                } else {
                    is.forEach(i => {
                        wallPos.push(P.getX(i), P.getY(i), P.getZ(i)); wallNor.push(N.getX(i), N.getY(i), N.getZ(i));
                        wallUv.push(U.getX(i), U.getY(i)); wallCol.push(col.r, col.g, col.b);
                    });
                }
            }
            geo.dispose();
            const bbox = polyBBox(poly);
            const obj = { type: 'b', poly, bbox, h: b.h, name: b.n || null };
            grid.add([bbox[0] - PLAYER_R, bbox[1] - PLAYER_R, bbox[2] + PLAYER_R, bbox[3] + PLAYER_R], obj);
            if (b.n) named.push({ obj, cx: (bbox[0] + bbox[2]) / 2, cz: (bbox[1] + bbox[3]) / 2, area: polyArea(poly) });
            stats.buildings++;
        });
        if (wallPos.length) {
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(wallPos), 3));
            g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(wallNor), 3));
            g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(wallUv), 2));
            g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(wallCol), 3));
            const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: wallTex, vertexColors: true }));
            m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
            group.add(m);
        }
        if (roofPos.length) {
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(roofPos), 3));
            g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(roofNor), 3));
            g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(roofCol), 3));
            const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }));
            m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
            group.add(m);
        }

        // ----- cây (điểm OSM + rải thêm trong công viên / rừng, cố định theo hạt giống nên mọi máy giống nhau) -----
        const spots = [];
        (data.trees || []).forEach(t => spots.push({ x: t[0], z: t[1], s: 0.9 + ((t[0] * 13 + t[1] * 7) % 1 + 1) % 1 * 0.5 }));
        greens.forEach((g, gi) => {
            if (g.t !== 'grass' && g.t !== 'wood') return;
            const a = polyArea(g.poly); if (a < 80) return;
            const bb = polyBBox(g.poly), rng = mulberry32(gi * 104729 + 7);
            const want = Math.min(g.t === 'wood' ? 260 : 90, Math.floor(a / (g.t === 'wood' ? 70 : 260)));
            for (let k = 0, tries = 0; k < want && tries < want * 8; tries++) {
                const x = bb[0] + rng() * (bb[2] - bb[0]), z = bb[1] + rng() * (bb[3] - bb[1]);
                if (!pointInPoly(x, z, g.poly)) continue;
                spots.push({ x, z, s: 0.8 + rng() * 0.8 }); k++;
            }
        });
        const MAXT = 3500, placed = [];
        for (let i = 0; i < spots.length && placed.length < MAXT; i++) {
            const s = spots[i];
            if (Math.hypot(s.x, s.z) > R) continue;
            if (blockedByStatic(s.x, s.z, 1.2)) continue;
            placed.push(s);
        }
        function blockedByStatic(x, z, pad) {
            const cell = grid.at(x, z); if (!cell) return false;
            for (const o of cell) {
                if (o.type === 'b') { if (x < o.bbox[0] - pad || x > o.bbox[2] + pad || z < o.bbox[1] - pad || z > o.bbox[3] + pad) continue; if (pointInPoly(x, z, o.poly) || polyEdgeDist(x, z, o.poly) < pad) return true; }
                else if (o.type === 'water') { if (pointInPoly(x, z, o.poly)) return true; }
            }
            return false;
        }
        // ----- nước: hồ / ao (đa giác) và sông / kênh (dải) -----
        const riverSegs = [];
        (data.rivers || []).forEach(r => {
            const pts = pairs(r.p), hw = r.w / 2;
            for (let i = 0; i + 1 < pts.length; i++) {
                const a = pts[i], b = pts[i + 1];
                riverSegs.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], hw, x0: Math.min(a[0], b[0]) - hw, x1: Math.max(a[0], b[0]) + hw, z0: Math.min(a[1], b[1]) - hw, z1: Math.max(a[1], b[1]) + hw });
            }
        });
        // đường nằm đè lên vùng nước = cầu / đường dẫn: đứng trên đó là đi bộ, không phải bơi
        const ROADCELL = 16, roadCells = new Map(), allRoads = [];
        (data.roads || []).forEach(r => {
            const pts = pairs(r.p), hw = r.w / 2 + 0.8;
            const rd = { id: allRoads.length, n: r.n || '', osm: !!r.n, custom: false, len: 0, mx: 0, mz: 0 };   // một "đoạn đường" dùng chung cho mọi segment của nó
            allRoads.push(rd);
            let tot = 0; for (let i = 0; i + 1 < pts.length; i++) tot += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
            rd.len = tot;
            { let acc = 0, half = tot / 2; rd.mx = pts[0][0]; rd.mz = pts[0][1];            // điểm giữa đoạn đường: dùng làm "mỏ neo" lưu tên người chơi đặt
              for (let i = 0; i + 1 < pts.length; i++) { const L = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); if (acc + L >= half && L > 0) { const t = (half - acc) / L; rd.mx = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t; rd.mz = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t; break; } acc += L; } }
            for (let i = 0; i + 1 < pts.length; i++) {
                const a = pts[i], b = pts[i + 1];
                const seg = { ax: a[0], az: a[1], bx: b[0], bz: b[1], hw, rd };
                const cx0 = Math.floor((Math.min(a[0], b[0]) - hw) / ROADCELL), cx1 = Math.floor((Math.max(a[0], b[0]) + hw) / ROADCELL);
                const cz0 = Math.floor((Math.min(a[1], b[1]) - hw) / ROADCELL), cz1 = Math.floor((Math.max(a[1], b[1]) + hw) / ROADCELL);
                for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
                    const key = cx + ',' + cz; let arr = roadCells.get(key);
                    if (!arr) roadCells.set(key, arr = []);
                    arr.push(seg);
                }
            }
        });
        function onRoad(x, z) {
            const arr = roadCells.get(Math.floor(x / ROADCELL) + ',' + Math.floor(z / ROADCELL));
            if (!arr) return false;
            for (let i = 0; i < arr.length; i++) {
                const s = arr[i], dx = s.bx - s.ax, dz = s.bz - s.az, L2 = dx * dx + dz * dz;
                let t = L2 > 1e-6 ? ((x - s.ax) * dx + (z - s.az) * dz) / L2 : 0; t = Math.max(0, Math.min(1, t));
                const px = s.ax + dx * t - x, pz = s.az + dz * t - z;
                if (px * px + pz * pz <= s.hw * s.hw) return true;
            }
            return false;
        }
        // đoạn đường gần (x,z) nhất: { rd, d } với d = khoảng cách tới mép đường (âm = đang đứng trên đường); chỉ xét đường có tên nếu namedOnly
        function nearestRoad(x, z, maxD, namedOnly) {
            const cx = Math.floor(x / ROADCELL), cz = Math.floor(z / ROADCELL);
            let best = null, bd = 1e9;
            for (let ix = cx - 1; ix <= cx + 1; ix++) for (let iz = cz - 1; iz <= cz + 1; iz++) {
                const arr = roadCells.get(ix + ',' + iz); if (!arr) continue;
                for (let i = 0; i < arr.length; i++) {
                    const s = arr[i]; if (namedOnly && !s.rd.n) continue;
                    const dx = s.bx - s.ax, dz = s.bz - s.az, L2 = dx * dx + dz * dz;
                    let t = L2 > 1e-6 ? ((x - s.ax) * dx + (z - s.az) * dz) / L2 : 0; t = Math.max(0, Math.min(1, t));
                    const px = s.ax + dx * t - x, pz = s.az + dz * t - z, d = Math.sqrt(px * px + pz * pz) - s.hw;
                    if (d < maxD && d < bd) { bd = d; best = s.rd; }
                }
            }
            return best ? { rd: best, d: bd } : null;
        }
        // tên đường / cầu (kể cả tên người chơi đặt) trong vòng ~4 m ngoài mép đường
        function roadNameAt(x, z) { const h = nearestRoad(x, z, 4, true); return h ? h.rd.n : ''; }
        // đoạn đường đang đứng trên (hoặc sát mép ≤ 1,2 m): { id, name, osm, custom, len, mx, mz }
        function roadInfoAt(x, z) {
            const h = nearestRoad(x, z, 1.2, false); if (!h) return null;
            const r = h.rd; return { id: r.id, name: r.n, osm: r.osm, custom: r.custom, len: r.len, mx: r.mx, mz: r.mz };
        }
        // áp danh sách tên do người chơi đặt: [{x, z, n}] — mỗi mục gắn vào đoạn đường (chưa có tên trên OSM) gần điểm đó nhất
        function setCustomNames(list) {
            allRoads.forEach(r => { if (r.custom) { r.n = ''; r.custom = false; } });
            (list || []).forEach(e => {
                if (!e || typeof e.n !== 'string' || !e.n) return;
                let best = null, bd = 1e9;
                allRoads.forEach(r => { if (r.osm) return; const d = Math.hypot(r.mx - e.x, r.mz - e.z); if (d < bd) { bd = d; best = r; } });
                if (best && bd <= 3) { best.n = e.n; best.custom = true; }
            });
        }
        function inLake(x, z) {
            for (let i = 0; i < waters.length; i++) {
                const o = waters[i], bb = o.bbox;
                if (x < bb[0] || x > bb[2] || z < bb[1] || z > bb[3]) continue;
                if (pointInPoly(x, z, o.poly)) return !onRoad(x, z);
            }
            return false;
        }
        function inRiver(x, z) {
            for (let i = 0; i < riverSegs.length; i++) {
                const s = riverSegs[i];
                if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1) continue;
                const dx = s.bx - s.ax, dz = s.bz - s.az, L2 = dx * dx + dz * dz;
                let t = L2 > 1e-6 ? ((x - s.ax) * dx + (z - s.az) * dz) / L2 : 0; t = Math.max(0, Math.min(1, t));
                const px = s.ax + dx * t - x, pz = s.az + dz * t - z;
                if (px * px + pz * pz <= s.hw * s.hw) return true;
            }
            return false;
        }
        const inWater = (x, z) => inLake(x, z) || (inRiver(x, z) && !onRoad(x, z));
        // ----- cầu: đoạn đường nằm đè lên nước → mặt cầu + lan can (có va chạm) -----
        const railCells = new Map(), RAILCELL = 16, RAIL_R = 0.45, RAIL_H = 0.9, CLIMB_MAX = 1.3;   // lan can cao 0,9 m; vật thấp hơn 1,3 m có thể nhảy lên đứng
        const rawWater = (x, z) => {
            for (let i = 0; i < waters.length; i++) {
                const o = waters[i], bb = o.bbox;
                if (x < bb[0] || x > bb[2] || z < bb[1] || z > bb[3]) continue;
                if (pointInPoly(x, z, o.poly)) return true;
            }
            return inRiver(x, z);
        };
        {
            const spans = [];
            (data.roads || []).forEach(r => {
                if (r.u) return;                                        // hầm: không làm lan can
                if (!r.b && data.version >= 2) return;                  // dữ liệu mới đã gắn nhãn cầu → chỉ xét đường có nhãn (nhanh); dữ liệu cũ thì quét hình học
                if (r.t >= 2 && !r.b) return;                           // bỏ đường đi bộ nhỏ (trừ cầu đi bộ)
                const pts = pairs(r.p); if (pts.length < 2) return;
                const S = [];
                for (let i = 0; i + 1 < pts.length; i++) {
                    const a = pts[i], b = pts[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.ceil(L / 2));
                    for (let k = 0; k < n; k++) S.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
                }
                S.push(pts[pts.length - 1]);
                const hwr = r.w / 2 * 0.9;
                // Kiểm tra nước tiết kiệm: thử tim đường ở mỗi điểm thứ hai; chỉ khi có nước ở gần mới thử kỹ (tim + hai mép) — hầu hết đường không gần nước nên rất nhanh
                const cen = new Array(S.length).fill(null);
                for (let k = 0; k < S.length; k += 2) cen[k] = rawWater(S[k][0], S[k][1]);
                const wet = S.map((p, k) => {
                    if (!(cen[k] === true || (k > 0 && cen[k - 1] === true) || (k + 1 < S.length && cen[k + 1] === true))) return false;
                    if (cen[k] === true || rawWater(p[0], p[1])) return true;
                    const a = S[Math.max(0, k - 1)], b = S[Math.min(S.length - 1, k + 1)];        // nước ở hai mép (vùng nước hay bị khoét hở sát chân cầu)
                    const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1, nx = -dz / L * hwr, nz = dx / L * hwr;
                    return rawWater(p[0] + nx, p[1] + nz) || rawWater(p[0] - nx, p[1] - nz);
                });
                if (r.b) {                                              // đường được OSM gắn nhãn cầu: có chỗ nào ở trên nước thì cả đoạn là cầu
                    let len = 0; for (let k = 1; k < S.length; k++) len += Math.hypot(S[k][0] - S[k - 1][0], S[k][1] - S[k - 1][1]);
                    if (len >= 8 && wet.some(Boolean)) spans.push({ pts: S, hw: r.w / 2 });
                    return;
                }
                for (let i = 0; i < S.length;) {
                    if (!wet[i]) { i++; continue; }
                    let j = i; while (j + 1 < S.length && wet[j + 1]) j++;
                    const sp = S.slice(Math.max(0, i - 2), Math.min(S.length - 1, j + 2) + 1);   // kéo dài ra hai đầu cầu cho liền mạch với đường
                    let len = 0; for (let k = 1; k < sp.length; k++) len += Math.hypot(sp[k][0] - sp[k - 1][0], sp[k][1] - sp[k - 1][1]);
                    if (len >= 16) spans.push({ pts: sp, hw: r.w / 2 });
                    i = j + 1;
                }
            });
            if (spans.length) {
                const deckPos = [], railGeos = [], up = new THREE.Vector3(0, 1, 0), tpl = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
                const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3();
                const box = (x, y, z, lx, ly, lz, ang) => {          // hộp dài theo trục X, xoay quanh Y
                    q.setFromAxisAngle(up, ang);
                    m4.compose(ps.set(x, y, z), q, sc.set(lx, ly, lz));
                    railGeos.push(tpl.clone().applyMatrix4(m4));
                };
                const addRailSeg = (ax, az, bx, bz) => {
                    const seg = { ax, az, bx, bz };
                    const cx0 = Math.floor((Math.min(ax, bx) - RAIL_R) / RAILCELL), cx1 = Math.floor((Math.max(ax, bx) + RAIL_R) / RAILCELL);
                    const cz0 = Math.floor((Math.min(az, bz) - RAIL_R) / RAILCELL), cz1 = Math.floor((Math.max(az, bz) + RAIL_R) / RAILCELL);
                    for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
                        const key = cx + ',' + cz; let arr = railCells.get(key);
                        if (!arr) railCells.set(key, arr = []);
                        arr.push(seg);
                    }
                };
                spans.forEach(sp => {
                    const P = sp.pts, n = P.length, RO = sp.hw + 0.45, DW = sp.hw + 0.75;
                    const nor = P.map((p, k) => {                       // pháp tuyến trung bình tại mỗi điểm
                        const a = P[Math.max(0, k - 1)], b = P[Math.min(n - 1, k + 1)];
                        const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1;
                        return [-dz / L, dx / L];
                    });
                    for (let k = 0; k + 1 < n; k++) {                   // mặt cầu (bê tông xám, rộng hơn mặt đường một chút)
                        const L0 = [P[k][0] + nor[k][0] * DW, P[k][1] + nor[k][1] * DW], R0 = [P[k][0] - nor[k][0] * DW, P[k][1] - nor[k][1] * DW];
                        const L1 = [P[k + 1][0] + nor[k + 1][0] * DW, P[k + 1][1] + nor[k + 1][1] * DW], R1 = [P[k + 1][0] - nor[k + 1][0] * DW, P[k + 1][1] - nor[k + 1][1] * DW];
                        [L0, R0, R1, L0, R1, L1].forEach(v => deckPos.push(v[0], 0.06, v[1]));
                    }
                    [1, -1].forEach(s => {
                        const Q = P.map((p, k) => [p[0] + s * nor[k][0] * RO, p[1] + s * nor[k][1] * RO]);
                        for (let k = 0; k < n; k++) if (k % 2 === 0 || k === n - 1) box(Q[k][0], RAIL_H / 2, Q[k][1], 0.13, RAIL_H, 0.13, 0);   // trụ lan can
                        for (let k = 0; k + 1 < n; k++) {
                            const a = Q[k], b = Q[k + 1], dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz); if (L < 0.05) continue;
                            const ang = Math.atan2(-dz, dx), mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2;
                            box(mx, RAIL_H - 0.05, mz, L + 0.04, 0.1, 0.1, ang);     // thanh trên
                            box(mx, RAIL_H / 2, mz, L + 0.04, 0.05, 0.05, ang);   // thanh giữa
                            addRailSeg(a[0], a[1], b[0], b[1]);
                        }
                    });
                });
                const dg = new THREE.BufferGeometry();
                dg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(deckPos), 3));
                dg.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(deckPos.length).map((v, i) => i % 3 === 1 ? 1 : 0), 3));
                const deck = new THREE.Mesh(dg, new THREE.MeshLambertMaterial({ color: 0x9a9b9d, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
                deck.receiveShadow = true; group.add(deck);
                const rails = new THREE.Mesh(mergeGeos(railGeos, ['position', 'normal']), new THREE.MeshLambertMaterial({ color: 0xe4e2da }));
                rails.castShadow = true; rails.receiveShadow = true; rails.frustumCulled = false; group.add(rails);
                stats.bridges = spans.length;
            }
        }
        function railBlocked(x, z) {
            const arr = railCells.get(Math.floor(x / RAILCELL) + ',' + Math.floor(z / RAILCELL));
            if (!arr) return false;
            for (let i = 0; i < arr.length; i++) {
                const s = arr[i], dx = s.bx - s.ax, dz = s.bz - s.az, L2 = dx * dx + dz * dz;
                let t = L2 > 1e-6 ? ((x - s.ax) * dx + (z - s.az) * dz) / L2 : 0; t = Math.max(0, Math.min(1, t));
                const px = s.ax + dx * t - x, pz = s.az + dz * t - z;
                if (px * px + pz * pz <= RAIL_R * RAIL_R) return true;
            }
            return false;
        }
        if (placed.length) {
            const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.13, 0.2, 2.4, 6).translate(0, 1.2, 0), new THREE.MeshLambertMaterial({ color: 0x6b4a2f }), placed.length);
            const crown = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1.7, 1).translate(0, 3.9, 0), new THREE.MeshLambertMaterial({ color: 0xffffff }), placed.length);
            const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), ps = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), c = new THREE.Color();
            placed.forEach((t, i) => {
                const rng = mulberry32(i * 31 + 5);
                q.setFromAxisAngle(up, rng() * 6.28);
                sc.set(t.s, t.s * (0.9 + rng() * 0.4), t.s);
                m4.compose(ps.set(t.x, 0, t.z), q, sc);
                trunk.setMatrixAt(i, m4); crown.setMatrixAt(i, m4);
                c.setHSL(0.27 + rng() * 0.06, 0.45 + rng() * 0.2, 0.28 + rng() * 0.1);
                crown.setColorAt(i, c);
                const cc = { x: t.x, z: t.z, r: 0.3 * t.s + 0.3, type: 'tree' };
                grid.add([t.x - 1, t.z - 1, t.x + 1, t.z + 1], cc);
            });
            trunk.castShadow = crown.castShadow = true;
            crown.instanceColor.needsUpdate = true;
            trunk.frustumCulled = crown.frustumCulled = false;
            group.add(trunk); group.add(crown);
            stats.trees = placed.length;
        }

        // ----- nhãn tên toà nhà (chỉ hiện khi lại gần) -----
        const labelGroup = new THREE.Group(); group.add(labelGroup);
        named.sort((a, b) => b.area - a.area);
        const labels = named.slice(0, 90).map(n => {
            const s = labelSprite(n.obj.name);
            s.position.set(n.cx, n.obj.h + 5, n.cz); s.visible = false;
            labelGroup.add(s);
            return { s, x: n.cx, z: n.cz };
        });

        // ----- va chạm -----
        // Độ cao vật cản tại (x,z): 0 = trống; cây / nhà cao / ngoài biên = 99; lan can = RAIL_H (bỏ qua nếu skipRails, vd. đang bơi)
        function heightAt(x, z, skipRails) {
            if (x * x + z * z > limit * limit) return 99;
            let h = 0;
            const cell = grid.at(x, z);
            if (cell) for (let i = 0; i < cell.length; i++) {
                const o = cell[i];
                if (o.type === 'tree') { const dx = x - o.x, dz = z - o.z; if (dx * dx + dz * dz < o.r * o.r) return 99; continue; }
                if (o.type !== 'b') continue;                  // mặt nước không chặn (xem inWater)
                const bb = o.bbox, pad = PLAYER_R;
                if (x < bb[0] - pad || x > bb[2] + pad || z < bb[1] - pad || z > bb[3] + pad) continue;
                if (pointInPoly(x, z, o.poly) || polyEdgeDist(x, z, o.poly) < pad) h = Math.max(h, o.h > 0 ? o.h : 9);
            }
            if (!skipRails && h < RAIL_H && railBlocked(x, z)) h = RAIL_H;
            return h;
        }
        // mặt đứng được: vật thấp (≤ CLIMB_MAX) tại điểm đó thì có thể nhảy lên đứng trên nó
        function supportH(x, z, skipRails) { const h = heightAt(x, z, skipRails); return (h > 0 && h <= CLIMB_MAX) ? h : 0; }
        function blocked(x, z) { return heightAt(x, z, true) > 0; }       // không tính lan can (dùng khi tìm điểm xuất phát...)

        // tên toà nhà đang đứng gần
        function nameAt(x, z) {
            let best = null, bd = 25;
            for (const n of named) {
                const o = n.obj;
                if (x < o.bbox[0] - bd || x > o.bbox[2] + bd || z < o.bbox[1] - bd || z > o.bbox[3] + bd) continue;
                const d = pointInPoly(x, z, o.poly) ? 0 : polyEdgeDist(x, z, o.poly);
                if (d < bd) { bd = d; best = o.name; }
            }
            return best;
        }

        // ----- cập nhật mỗi khung hình -----
        let labelT = 0;
        function update(dt, focus, camera) {
            sky.position.copy(camera.position);
            if (opts.dirLight) {                              // vùng đổ bóng đi theo người chơi
                const L = opts.dirLight;
                L.target.position.set(focus.x, 0, focus.z);
                L.position.set(focus.x + 60, 90, focus.z + 40);
                L.target.updateMatrixWorld();
            }
            labelT -= dt;
            if (labelT <= 0) {
                labelT = 0.4;
                labels.forEach(l => { l.s.visible = Math.hypot(l.x - focus.x, l.z - focus.z) < 170; });
            }
        }

        return { group, blocked, heightAt, supportH, railBlocked, inWater, inLake, roadNameAt, roadInfoAt, setCustomNames, nameAt, update, spawn: data.spawn || { x: 0, z: 0, yaw: 0 }, radius: R, stats };
    }

    window.CampusLevel = { build };
})();
