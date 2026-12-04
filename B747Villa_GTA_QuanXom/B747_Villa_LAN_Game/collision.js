/* ============================================================
 * Va chạm & độ cao sàn cho chế độ đi bộ (không phụ thuộc three.js,
 * nên có thể kiểm thử bằng Node).
 * Toạ độ: x, z là mặt phẳng ngang của thế giới. Máy bay nằm dọc trục z (mũi = +z).
 * Có 3 "tầng": 'ground' (mặt đất / cầu thang), 'cabin' (sàn chính), 'upper' (tầng 2).
 * ============================================================ */
(function (root) {
    const R = 0.35;                 // bán kính người chơi
    const FLOOR_CABIN = 7.35;       // mặt sàn chính (thế giới)
    const FLOOR_UPPER = 9.9;        // mặt sàn tầng 2 (hạ 0.3 m so với trước để đủ cao cho đầu: trần vỏ chỉ cao ~1.85 m so với sàn cũ)
    const EYE = 1.65;               // chiều cao mắt so với chân
    const EYE_CROUCH = 1.2;         // chiều cao mắt khi cúi hết cỡ
    const HEAD_CLEAR = 0.25;        // từ mắt lên đỉnh đầu + tóc (~0.2) + chừa 0.05
    const CROUCH_NEED = EYE_CROUCH + HEAD_CLEAR + 0.03;   // trần tối thiểu (so với sàn) để còn đi được khi đang cúi = 1.40 m
    let levelBlock = null;          // màn chơi ngoài trời (campus...): hàm (x,z) → true nếu bị chặn; thay toàn bộ va chạm của nhà 747
    let HEADROOM = null;            // hàm (x, z) → trần tầng 2 cao bao nhiêu m so với sàn; game.js đăng ký (đo từ mô hình vỏ 747)

    // Nửa bề rộng vỏ thân ở độ cao sàn chính, theo z (đo từ mô hình 747)
    const HULL = [[-28, 2.5], [-26, 2.82], [-23, 3.01], [-20, 3.16], [-11, 3.19], [10, 3.16],
                  [16, 3.02], [19, 2.92], [22, 2.73], [25, 2.47], [27, 1.9], [28, 1.4]];
    function hullHalf(z) {
        if (z <= HULL[0][0]) return HULL[0][1];
        for (let i = 1; i < HULL.length; i++) {
            if (z <= HULL[i][0]) {
                const a = HULL[i - 1], b = HULL[i];
                return a[1] + (b[1] - a[1]) * (z - a[0]) / (b[0] - a[0]);
            }
        }
        return HULL[HULL.length - 1][1];
    }

    let ST = { DOOR_X: 3.0, DOOR_Z: 8.3, SILL_Y: 6.9, STEP_H: 0.363, STEP_D: 0.46, X0: 4.3, X1: 13.3, STEP_W: 1.6 };

    // ---- Vật cản mặt đất do game đăng ký thêm (cây, lửa trại, BBQ, ghế...) ----
    const circles = [];             // {x,z,r}
    const boxes = [];               // {x,z,hx,hz}
    function addCircle(x, z, r) { circles.push({ x, z, r }); }
    function addBox(x, z, hx, hz) { boxes.push({ x, z, hx, hz }); }

    // ---- Vùng đi được đặc biệt (cầu gỗ bắc ra hồ): ưu tiên hơn vòng chặn của hồ ----
    const walkRects = [];           // {x0,x1,z0,z1}
    function addWalkable(x0, z0, x1, z1) {
        walkRects.push({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), z0: Math.min(z0, z1), z1: Math.max(z0, z1) });
    }
    function inWalkable(x, z) {
        for (const w of walkRects) if (x >= w.x0 && x <= w.x1 && z >= w.z0 && z <= w.z1) return true;
        return false;
    }

    const inBox = (x, z, b, pad) => Math.abs(x - b.x) <= b.hx + pad && Math.abs(z - b.z) <= b.hz + pad;
    const inCircle = (x, z, c, pad) => Math.hypot(x - c.x, z - c.z) <= c.r + pad;

    // ---- Cầu thang: hành lang hẹp giữa hai thanh vịn ----
    function inCorridor(x, z) {
        return x >= 2.5 && x <= ST.X1 + 0.6 && Math.abs(z - ST.DOOR_Z) <= 0.55;
    }

    // ---- Sàn chính trong cabin ----
    function inCabin(x, z) {
        if (z < -28 || z > 26.2) return false;
        let half = hullHalf(z) - R;
        half = Math.min(half, z > 21 ? 1.5 - 0.1 : 2.6 - 0.1);   // sàn gỗ hẹp hơn vỏ thân
        return Math.abs(x) <= half;
    }
    const CABIN_BOXES = [
        { x: 0, z: 4, hx: 1.3, hz: 0.7 },        // đảo bếp
        { x: 0, z: -4, hx: 0.9, hz: 3.25 },      // bàn ăn
        ...[0, 1, 2, 3, 4].flatMap(i => [
            { x: -1.25, z: -6 + i * 1.2, hx: 0.25, hz: 0.25 },
            { x: 1.25, z: -6 + i * 1.2, hx: 0.25, hz: 0.25 }])   // ghế ăn
    ];
    const CABIN_CIRCLES = [
        { x: 0, z: 22.2, r: 0.9 }                // bàn trà
    ];

    // ---- Cầu thang THẲNG lên tầng 2 (ở GIỮA cabin, nơi trần tầng 2 cao nhất; đi lên theo hướng +Z) ----
    // 15 bậc, mỗi bậc cao 0.17 m, sâu 0.30 m: z từ 8.0 → 12.5, cao từ sàn chính → sàn tầng 2
    const STAIR = { Z0: 8.0, Z1: 12.5, ZSWITCH: 12.0, RISE: 0.17, TREAD: 0.30, N: 15, XMIN: -0.30, XMAX: 0.30 };
    const inStairX = x => x >= STAIR.XMIN - 0.05 && x <= STAIR.XMAX + 0.05;
    CABIN_BOXES.push(
        { x: -0.70, z: 10.2, hx: 0.05, hz: 2.3 },    // lan can trái (chừa lối đi giữa hai lan can rộng 0.6 cho tâm người chơi)
        { x: 0.70, z: 10.2, hx: 0.05, hz: 2.3 },     // lan can phải
        { x: 0, z: 12.62, hx: 0.45, hz: 0.12 }       // đầu thang: không chui từ dưới sàn tầng 2 vào bậc cao
    );

    // ---- Tầng 2 (hình thang thu hẹp về phía mũi) ----
    // Trần tầng 2 (vỏ 747) cong thấp dần ra hai bên và thấp hẳn về phía mũi. Đầu người cao ~1.8 m nên chỉ được đi ở dải
    // mà trần (đo từ model) còn cao hơn đầu: |x| ≤ 0.7 tới z = 20.5, thu hẹp còn ±0.35 ở z = 22 và ±0.12 ở z = 23.
    // Ô cầu thang ở giữa phía sau (z < 12.0). Phần sát mũi (bàn làm việc) chỉ ngồi được bằng phím B.
    const UPPER_POLY = [[-0.7, 12.0], [0.7, 12.0], [0.7, 20.5], [0.35, 22], [0.12, 23], [-0.12, 23], [-0.35, 22], [-0.7, 20.5]];
    function inPoly(x, z, poly) {
        let c = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const [xi, zi] = poly[i], [xj, zj] = poly[j];
            if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
        }
        return c;
    }
    // Dải sàn hai bên ô cầu thang (và hai bên lối giữa): trần cong thấp dần ra phía vách → phải CÚI mới vào được.
    // Đi được tới đâu mà trần còn ≥ CROUCH_NEED. Né mép ô khoét cầu thang (sàn khoét |x| ≤ 0.65, z 8 → 12.5).
    // Trần thực sự phía trên ĐẦU: lấy mức thấp hơn giữa tâm người và điểm cách 0.18 m về phía vách
    // (đầu rộng ~0.15 + trần cong dốc xuống) → đầu không còn xuyên vào vách khi đứng sát.
    function clearAt(x, z) {
        const s = x < 0 ? -1 : 1;
        return Math.min(HEADROOM(x, z), HEADROOM(x + s * 0.18, z));
    }
    function inUpperSide(x, z) {
        if (!HEADROOM) return false;
        const ax = Math.abs(x);
        if (z < 8.0 + R || z > 21.5 || ax > 1.75) return false;
        if (z < STAIR.Z1 + 0.2 && ax < 0.78) return false;             // đừng đứng trên miệng ô khoét
        return clearAt(x, z) >= CROUCH_NEED;
    }
    const UPPER_BOXES = [
        { x: -1.0, z: 17, hx: 0.85, hz: 1.3 },   // giường (kê sát bên trái, chừa lối đi bên phải)
        { x: -1.0, z: 18.3, hx: 0.9, hz: 0.1 }, // đầu giường
        { x: -0.80, z: 23.05, hx: 0.31, hz: 0.62 },   // bàn làm việc + PC (sát bên trái ghế, nằm dọc thân máy bay)
        { x: 0, z: 23.05, hx: 0.25, hz: 0.25 }   // ghế xoay (ngồi bằng phím B)
    ];

    // ---- Mặt đất ----
    let dynCircles = [];            // vật cản di động trên mặt đất (nai), game cập nhật mỗi khung hình
    const FUSELAGE = { x: 0, z: -7, hx: 3.55, hz: 37.5 };
    const GEAR_L = { x: 5.0, z: -6.2, hx: 1.5, hz: 3.4 };
    const GEAR_R = { x: -5.0, z: -6.2, hx: 1.5, hz: 3.4 };
    function groundBlocked(x, z) {
        if (Math.abs(x) > 170 || Math.abs(z) > 170) return true;
        if (inWalkable(x, z)) return false;
        if (inBox(x, z, FUSELAGE, R) || inBox(x, z, GEAR_L, R) || inBox(x, z, GEAR_R, R)) return true;
        // Thân cầu thang (ngoài hành lang)
        if (x >= ST.DOOR_X - 0.5 && x <= ST.X1 && Math.abs(z - ST.DOOR_Z) <= 1.0 + R) return true;
        for (const c of circles) if (inCircle(x, z, c, R)) return true;
        for (const b of boxes) if (inBox(x, z, b, R)) return true;
        for (const c of dynCircles) if (inCircle(x, z, c, R)) return true;       // vật cản di động (nai...)
        return false;
    }

    // ---- Cửa L1: đóng thì chặn lối đi qua thân máy bay ----
    let doorOpen = false;
    function inDoorway(x, z) { return Math.abs(z - ST.DOOR_Z) <= 0.62 && x > 2.9 && x < 3.6; }

    function canStand(x, z, level) {
        if (levelBlock) return !levelBlock(x, z);
        if (!doorOpen && inDoorway(x, z)) return false;
        if (inCorridor(x, z)) return true;
        if (level === 'ground') return !groundBlocked(x, z);
        if (level === 'cabin') {
            if (!inCabin(x, z)) return false;
            for (const b of CABIN_BOXES) if (inBox(x, z, b, R)) return false;
            for (const c of CABIN_CIRCLES) if (inCircle(x, z, c, R)) return false;
            return true;
        }
        // upper
        const stairMouth = inStairX(x) && z >= STAIR.ZSWITCH - 0.6 && z < STAIR.ZSWITCH;   // miệng thang: để còn đi xuống được
        if (!inPoly(x, z, UPPER_POLY) && !stairMouth && !inUpperSide(x, z)) return false;
        for (const b of UPPER_BOXES) if (inBox(x, z, b, R)) return false;
        return true;
    }

    // Camera khi đang ngồi / nằm: chỉ cần còn nằm trong cabin (hoặc ngoài thân máy bay), bỏ qua bàn ghế quanh đó
    function canView(x, z, level) {
        if (levelBlock) return true;
        if (level === 'cabin') return inCabin(x, z);
        if (level === 'ground') return Math.abs(x) <= 170 && Math.abs(z) <= 170 && !inBox(x, z, FUSELAGE, 0);
        return Math.abs(x) <= 1.6 && z >= 12.0 && z <= 25.9;      // tầng 2: camera khi ngồi/nằm chỉ cần nằm trong khoang, bỏ qua giường/bàn/ghế
    }

    // Chiều cao chân tại (x, z)
    function feetAt(x, z, level) {
        if (levelBlock) return 0;
        if (level === 'upper') return FLOOR_UPPER;
        if (level === 'cabin' && inStairX(x) && z >= STAIR.Z0 && z < STAIR.Z1 + 0.3) {   // trên cầu thang: cao theo từng bậc
            const k = Math.min(STAIR.N, Math.floor((z - STAIR.Z0) / STAIR.TREAD) + 1);
            return FLOOR_CABIN + STAIR.RISE * k;
        }
        if (inCorridor(x, z)) {
            if (x <= 3.4) return FLOOR_CABIN;
            if (x <= ST.X0) return ST.SILL_Y;
            return Math.max(0, ST.SILL_Y - (x - ST.X0) * ST.STEP_H / ST.STEP_D);
        }
        return level === 'cabin' ? FLOOR_CABIN : 0;
    }

    function nextLevel(x, z, level, ox, oz) {
        if (levelBlock) return 'ground';
        if (ox !== undefined && inStairX(x)) {     // lên / xuống cầu thang tầng 2 (chỉ khi vừa bước qua vạch chuyển tầng)
            if (level === 'cabin' && oz < STAIR.ZSWITCH && z >= STAIR.ZSWITCH) return 'upper';
            if (level === 'upper' && oz >= STAIR.ZSWITCH && z < STAIR.ZSWITCH) return 'cabin';
        }
        if (level === 'ground' && inCorridor(x, z) && x < 2.95) return 'cabin';
        if (level === 'cabin' && inCorridor(x, z) && x > 3.6) return 'ground';
        return level;
    }

    // Di chuyển có trượt tường. Trả về {x, z, level}
    function move(px, pz, nx, nz, level) {
        const dx = nx - px, dz = nz - pz;
        const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.15));   // chia nhỏ để không xuyên vật mỏng
        let x = px, z = pz, lv = level;
        for (let i = 0; i < n; i++) {
            const ox = x, oz = z;
            const tx = x + dx / n, tz = z + dz / n;
            if (canStand(tx, tz, lv)) { x = tx; z = tz; }
            else if (canStand(tx, z, lv)) { x = tx; }
            else if (canStand(x, tz, lv)) { z = tz; }
            else break;
            lv = nextLevel(x, z, lv, ox, oz);
        }
        return { x, z, level: lv };
    }

    // Nếu đang kẹt trong vật cản (ví dụ sau khi dịch chuyển), đẩy ra điểm gần nhất còn đứng được
    function unstick(x, z, level) {
        if (canStand(x, z, level)) return { x, z };
        for (let r = 0.25; r <= 6; r += 0.25) {
            for (let a = 0; a < 6.283; a += 0.3927) {
                const tx = x + Math.cos(a) * r, tz = z + Math.sin(a) * r;
                if (canStand(tx, tz, level)) return { x: tx, z: tz };
            }
        }
        return { x, z };
    }

    const api = {
        EYE, EYE_CROUCH, HEAD_CLEAR, CROUCH_NEED, FLOOR_CABIN, FLOOR_UPPER, STAIR, hullHalf, inDoorway,
        setHeadroom(fn) { HEADROOM = fn; },
        headroom(x, z, level) { return (level === 'upper' && HEADROOM) ? clearAt(x, z) : Infinity; },
        setDoorOpen(v) { doorOpen = !!v; }, isDoorOpen() { return doorOpen; }, addCircle, addBox, addWalkable, canStand, canView, feetAt, move, unstick, nextLevel,
        setLevelBlocker(fn) { levelBlock = fn || null; },
        setStair(s) { ST = Object.assign({}, ST, s); },
        setDynamicCircles(list) { dynCircles = list || []; }
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Collision = api;
})(typeof window !== 'undefined' ? window : globalThis);
