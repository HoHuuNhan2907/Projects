/* ==============================================================
   BOEING 747 LUXURY VILLA & EE2 SANCTUARY - MULTIPLAYER CLIENT
   High-performance Three.js 3D Engine with Real MSFS Boeing 747
   ============================================================== */

(function () {
    'use strict';

    // ---- Màn chơi: ?level=b747 (mặc định) hoặc id trong levels/levels.json (vd. campus_ute) ----
    const LEVEL_ID = (new URLSearchParams(location.search).get('level') || 'b747').replace(/[^\w-]/g, '') || 'b747';
    const IS_CAMPUS = LEVEL_ID !== 'b747';
    const WORLD_LABEL = IS_CAMPUS ? 'khuôn viên' : 'ngôi nhà Boeing 747';
    let campus = null;               // kết quả CampusLevel.build khi đã tải xong dữ liệu

    // Global 3D State
    let scene, camera, renderer, orbitControls;
    let isWalkMode = false;
    let isXray = false;
    let isNight = false;

    let airplaneGroup, airplaneMesh, interiorGroup, sceneryGroup, animalsGroup;
    let ambientLight, dirLight, cabinLights = [];
    let campfireLight, bbqLight;

    // Cầu thang lên cửa L1 (bên TRÁI thân máy bay = trục +X).
    // Cửa thật trên mô hình 747: z ≈ 8.3, ngưỡng cửa y local 0.4 → cao độ thế giới ≈ 6.9 m, vỏ thân x ≈ 3.2
    const STAIR = {
        DOOR_X: 3.0, DOOR_Z: 8.3, SILL_Y: 6.9,
        N: 19, STEP_D: 0.46, STEP_W: 1.6
    };
    STAIR.STEP_H = STAIR.SILL_Y / STAIR.N;                    // 19 bậc, bậc cuối chạm đất
    STAIR.X0 = STAIR.DOOR_X + 1.3;                            // đầu bậc thứ nhất (sau sàn chờ)
    STAIR.X1 = STAIR.X0 + STAIR.SILL_Y * STAIR.STEP_D / STAIR.STEP_H; // chân thang (chạm đất)
    Collision.setStair(STAIR);
    // Chiều cao mắt so với chân (khớp collision.js); mặt sàn: cabin 7.35, tầng 2 9.9, đất 0
    const EYE_H = Collision.EYE;
    // CÚI: bấm C (bật/tắt) để cúi chủ động; ngoài ra trần thấp thì tự cúi vừa đủ để không đụng đầu.
    // playerEye.y luôn là độ cao mắt LÚC ĐỨNG (vật lý + gửi mạng); cúi chỉ hạ camera + tạo dáng nhân vật.
    let crouchWanted = false;            // người chơi bấm C
    let swimAllowed = true;              // bật = được lội xuống nước (phím Z / nút Bơi); tắt = mặt hồ là vật cản
    let swimming = false;                // đang ở dưới nước và bơi
    let swimAmt = 0;                     // 0..1 làm mượt (chìm xuống / nổi lên)
    let swimNow = true;                  // trạng thái cho bộ chặn va chạm: được phép qua nước ở khung hình này
    let jumpWant = false;                // vừa bấm nhảy (Space / nút Nhảy)
    let jumpH = 0, jumpV = 0;            // độ cao so với mặt đất (m) và vận tốc đứng (m/s)
    let jumpPhase = '', jumpT = 0;       // '' | 'start' | 'air' | 'land'
    const JUMP_V0 = 5.7, JUMP_G = 13;    // nhảy cao ~1,25 m, ~0,9 s trên không (đủ qua lan can 0,9 m khi vừa chạy vừa nhảy)
    const jumpClipName = () => jumpPhase === 'start' ? 'Jump_Start' : jumpPhase === 'air' ? 'Jump_Loop' : jumpPhase === 'land' ? 'Jump_Land' : null;
    let streetTimer = 0, streetCand = '', streetCandN = 0, streetShown = '', streetNoneT = 0, streetHideTimer = null;
    function showStreetToast(name, icon) {
        const el = document.getElementById('street-toast'); if (!el) return;
        el.querySelector('i').textContent = icon || (/^cầu/i.test(name) ? '🌉' : '🛣️');
        el.querySelector('b').textContent = name;
        el.classList.add('show');
        clearTimeout(streetHideTimer);
        streetHideTimer = setTimeout(() => el.classList.remove('show'), 3800);
    }
    function loadStreetNames() {
        if (!campus || !campus.setCustomNames || document.hidden) return;
        fetch('/api/streetnames/' + encodeURIComponent(LEVEL_ID)).then(r => r.json()).then(list => { if (Array.isArray(list)) campus.setCustomNames(list); }).catch(() => {});
    }
    let streetHint = { id: -1, t: 0 }, streetDlgInfo = null;
    function openStreetDialog() {
        if (!IS_CAMPUS || !campus || !isWalkMode) return;
        const info = campus.roadInfoAt(playerEye.x, playerEye.z);
        if (!info) { showStreetToast('Hãy đứng trên một con đường để đặt tên', '🛣️'); return; }
        if (info.osm) { showStreetToast('Đường này đã có tên trên bản đồ: ' + info.name, '🛣️'); return; }
        streetDlgInfo = info;
        const dlg = document.getElementById('street-dialog'), inp = document.getElementById('street-dialog-input');
        inp.value = info.name || ''; document.getElementById('street-dialog-del').style.display = info.custom ? '' : 'none';
        dlg.classList.add('show'); stopMoving(); if (document.exitPointerLock) document.exitPointerLock();
        setTimeout(() => { inp.focus(); inp.select(); }, 30);
    }
    function closeStreetDialog(relock) {
        document.getElementById('street-dialog').classList.remove('show'); streetDlgInfo = null;
        if (relock && isWalkMode && container.requestPointerLock) container.requestPointerLock();
    }
    function saveStreetName(clear) {
        const info = streetDlgInfo; if (!info) return;
        const name = clear ? '' : document.getElementById('street-dialog-input').value.trim();
        if (!clear && !name) { closeStreetDialog(true); return; }
        closeStreetDialog(true);
        fetch('/api/setstreet?level=' + encodeURIComponent(LEVEL_ID) + '&x=' + info.mx.toFixed(1) + '&z=' + info.mz.toFixed(1) + '&n=' + encodeURIComponent(name))
            .then(r => r.json()).then(list => {
                if (!Array.isArray(list)) throw new Error((list && list.error) || 'lỗi');
                campus.setCustomNames(list); streetShown = '';
                const nm = campus.roadNameAt(playerEye.x, playerEye.z);
                if (nm) { streetShown = nm; showStreetToast(nm); } else showStreetToast('Đã xoá tên đường', '🛣️');
            }).catch(e => showStreetToast('Không lưu được tên đường (' + e.message + ')', '⚠️'));
    }
    window.nameStreet = openStreetDialog;
    (function wireStreetDialog() {
        const inp = document.getElementById('street-dialog-input'); if (!inp) return;
        ['keydown', 'keyup', 'keypress'].forEach(t => inp.addEventListener(t, e => e.stopPropagation()));   // gõ chữ không làm nhân vật di chuyển
        inp.addEventListener('keydown', e => { if (e.key === 'Enter') saveStreetName(false); else if (e.key === 'Escape') closeStreetDialog(true); });
        document.getElementById('street-dialog-ok').onclick = () => saveStreetName(false);
        document.getElementById('street-dialog-del').onclick = () => saveStreetName(true);
        document.getElementById('street-dialog-cancel').onclick = () => closeStreetDialog(true);
    })();
    function updateStreetName(delta) {
        if (!IS_CAMPUS || !campus || !campus.roadNameAt) return;
        streetTimer += delta; if (streetTimer < 0.25) return; const dt = streetTimer; streetTimer = 0;
        const nm = campus.roadNameAt(playerEye.x, playerEye.z);
        if (!nm) {
            streetCand = ''; streetCandN = 0; streetNoneT += dt; if (streetNoneT > 8) streetShown = '';
            const info = campus.roadInfoAt(playerEye.x, playerEye.z);            // đường chưa có tên: gợi ý đặt tên (mỗi đoạn một lần, cách nhau ≥ 20 s)
            if (info && !info.osm && !info.name && info.len >= 20 && info.id !== streetHint.id) {
                if (streetHint.cand !== info.id) { streetHint.cand = info.id; streetHint.candT = 0; }
                streetHint.candT += dt;
                if (streetHint.candT >= 1.0 && performance.now() - streetHint.t > 20000) {
                    streetHint.id = info.id; streetHint.t = performance.now();
                    showStreetToast('Đường chưa có tên · bấm ' + (('ontouchstart' in window) ? '"Đặt tên"' : 'T') + ' để đặt tên', '✏️');
                }
            }
            return;
        }   // rời đường quá 8 giây: vào lại sẽ hiện tên lần nữa
        streetNoneT = 0;
        if (nm === streetCand) streetCandN++; else { streetCand = nm; streetCandN = 1; }
        if (streetCandN >= 2 && nm !== streetShown) { streetShown = nm; showStreetToast(nm); }       // đứng ổn định ≥ 0,5 s mới hiện, tránh nhấp nháy ở ngã tư
    }
    const SWIM_SINK = 0.55;              // nhân vật chìm xuống mặt nước (m)
    let crouchAmt = 0;                   // 0 = đứng thẳng … 1 = cúi hết cỡ (đã làm mượt)
    const CROUCH_ROOT_DROP = 0.40;       // hạ gốc nhân vật khi cúi hết cỡ (m) — chân vẫn chạm sàn nhờ gập đùi/gối
    let posture = 'stand';               // 'stand' | 'sit' (ngồi bàn ăn) | 'lie' (nằm tắm nắng)
    let postureAnchor = null;
    let upperLining = null;                // lớp ốp nội thất tầng 2 (khai báo sớm vì applyXray dùng tới)
    let walkLevel = 'cabin';             // 'ground' | 'cabin' | 'upper'
    let walkSpeed = 3.2;                 // m/s (giữ Shift trái hoặc R để chạy)
    const runKey = { on: false };
    const touchMove = { active: false, x: 0, y: 0 };      // cần điều khiển cảm ứng: x phải+, y xuống+ (−1..1)

    // Networking State
    let ws = null;
    let myId = null;
    let myName = "Khách VIP";
    let myColor = "#38bdf8";
    let myGender = "male";
    let myHair = "";                    // "" = mặc định theo giới tính
    let myHairColor = "#2b1b12";
    let mySkin = "";                    // "" = màu da gốc của mô hình
    let remotePlayers = {}; // { cid: { group, targetPos, targetYaw, name, color } }
    let lastSendTime = 0;

    // Movement & Controls
    const moveState = { forward: false, backward: false, left: false, right: false };
    const velocity = new THREE.Vector3();
    const direction = new THREE.Vector3();
    let euler = new THREE.Euler(0, 0, 0, 'YXZ');
    let isLocked = false;

    // ---- Lái xe hơi (chỉ dùng ở màn bản đồ ngoài trời IS_CAMPUS) ----
    const CAR_ENTER_DIST = 2.0;          // khoảng cách tối đa tới thân xe để lên xe (m)
    const CAR_STEER_SENS = 1.0;          // độ nhạy đánh lái (0.5..1.5)
    const CAR_CAM_DIST = 6.5;            // khoảng cách camera sau đuôi xe (m)
    const CAR_CAM_HEIGHT = 2.3;          // độ cao mục tiêu camera khi lái (m)
    let drivingVehId = null;
    let driveBrake = false;
    let carCamDist = CAR_CAM_DIST;
    let carCamYawOffset = 0;
    let carCamPitch = 0.24;
    let carCamIdleT = 0;
    let carHintMsg = '', carHintTimer = 0;
    let lastCarInputSent = 0, lastCarInputKey = '';
    function showCarBanner(msg) { carHintMsg = msg; carHintTimer = 2.4; }
    function stopMoving() {
        moveState.forward = moveState.backward = moveState.left = moveState.right = false;
        runKey.on = false; driveBrake = false;
        touchMove.active = false; touchMove.x = touchMove.y = 0; swivelTurn = 0;
        if (drivingVehId !== null) sendCarInput(true);
    }

    // ---- Góc nhìn: 'first' (mắt) hoặc 'third' (thấy cả cơ thể mình từ phía sau) ----
    const playerEye = new THREE.Vector3(0, Collision.FLOOR_CABIN + EYE_H, 16);   // vị trí mắt thật của người chơi (vật lý)
    let viewMode = 'third';              // mặc định: nhìn thấy bản thân
    let camDist = 3.4;                   // khoảng cách camera sau lưng (lăn chuột để chỉnh)
    let camDistCur = 3.4;
    let localAvatar = null;              // người chơi của chính mình
    let localRig = null;
    // Đồng hồ chung: mọi máy cùng tính "giờ server" nên nai / chó làm cùng một việc ở cùng một chỗ vào cùng một lúc.
    let serverClockOffsetMs = 0;
    const worldT = () => (Date.now() + serverClockOffsetMs) / 1000;
    let myEmote = null;
    let deskChairG = null, deskChairBase = null, deskChairYaw = 0, swivelTurn = 0;   // ghế xoay bàn làm việc: nhóm mesh + góc xoay hiện tại + phím ←/→ đang giữ                  // tên clip hành động (emote) đang diễn, null = không
    let localWalkPhase = 0;
    let bodyYaw = 0;
    const _back = new THREE.Vector3();
    const _tmpV = new THREE.Vector3();

    const container = document.getElementById('canvas-container');
    const crosshair = document.getElementById('crosshair');

    // Color picker in modal
    document.querySelectorAll('.color-option:not(.hair-color-option):not(.skin-option)').forEach(opt => {
        opt.addEventListener('click', () => {
            document.querySelectorAll('.color-option:not(.hair-color-option):not(.skin-option)').forEach(o => o.classList.remove('selected'));
            opt.classList.add('selected');
            myColor = opt.getAttribute('data-color');
        });
    });

    // Chọn màu tóc / kiểu tóc ở màn hình vào game
    document.querySelectorAll('.hair-color-option').forEach(opt => {
        opt.addEventListener('click', () => {
            document.querySelectorAll('.hair-color-option').forEach(o => o.classList.remove('selected'));
            opt.classList.add('selected');
            myHairColor = opt.getAttribute('data-color');
        });
    });

    // Chọn màu da ở màn hình vào game
    document.querySelectorAll('.skin-option').forEach(opt => {
        opt.addEventListener('click', () => {
            document.querySelectorAll('.skin-option').forEach(o => o.classList.remove('selected'));
            opt.classList.add('selected');
            mySkin = opt.getAttribute('data-skin') || '';
        });
    });

    window.joinGame = function () {
        const hs = document.getElementById('input-hair');
        myHair = hs ? hs.value : '';
        const nameInput = document.getElementById('input-nickname').value.trim();
        if (nameInput) myName = nameInput;
        const gSel = document.querySelector('input[name="gender"]:checked');
        myGender = gSel ? gSel.value : 'male';
        document.getElementById('modal-join').style.display = 'none';

        ensureAudio();                    // bấm nút Vào Nhà = thao tác của người dùng → được phép bật âm thanh
        setCameraMode('walk');            // vào game là có nhân vật ngoài trời, điều khiển được ngay
        initNetwork();
    };

    // -------------------------------------------------------------
    // 1. WEBSOCKET NETWORKING LAYER
    // -------------------------------------------------------------
    function initNetwork() {
        const protocol = (location.protocol === 'https:') ? 'wss:' : 'ws:';
        const wsUrl = `${protocol}//${location.host}`;

        document.getElementById('lan-url-display').innerText = `http://${location.host}`;

        try {
            ws = new WebSocket(wsUrl);

            ws.onopen = () => {
                console.log("[LAN] Đã kết nối thành công đến máy chủ WebSocket!");
                document.getElementById('lan-count-text').innerText = "Mạng LAN: Đã kết nối";
                ws.send(JSON.stringify({
                    name: myName,
                    color: myColor,
                    gender: myGender,
                    hair: myHair,
                    hairColor: myHairColor,
                    skin: mySkin,
                    level: LEVEL_ID
                }));
            };

            ws.onmessage = (event) => {
                try {
                    const msg = JSON.parse(event.data);
                    handleServerMessage(msg);
                } catch (e) {
                    console.error("Lỗi parse WS:", e);
                }
            };

            ws.onclose = () => {
                console.log("[LAN] Mất kết nối. Đang thử kết nối lại sau 2 giây...");
                document.getElementById('lan-count-text').innerText = "Mạng LAN: Mất kết nối (Đang thử lại...)";
                if (drivingVehId !== null) finishExitVehicle(drivingVehId, true);
                setTimeout(initNetwork, 2000);
            };

            ws.onerror = (err) => {
                console.error("[LAN] Lỗi kết nối WebSocket:", err);
            };

        } catch (e) {
            console.error("Không thể khởi tạo WebSocket:", e);
        }
    }

    function handleServerMessage(msg) {
        switch (msg.type) {
            case 'welcome':
                if (typeof msg.server_time === 'number') serverClockOffsetMs = msg.server_time * 1000 - Date.now();   // đồng hồ chung của server
                myId = msg.your_id;
                if (msg.vehicles && window.Vehicles) {
                    Vehicles.onSnapshot(msg.vehicles);
                }
                if (msg.lights && window.Vehicles) {
                    Vehicles.onLights(msg.lights);
                }
                if (msg.snapshot && msg.snapshot.players) {
                    msg.snapshot.players.forEach(p => {
                        if (p.id !== myId) spawnRemotePlayer(p);
                    });
                    updatePlayerListUI();
                }
                if (msg.snapshot && msg.snapshot.world) {
                    applyWorldState(msg.snapshot.world);
                }
                break;

            case 'player_joined':
                if (msg.player && msg.player.id !== myId) {
                    spawnRemotePlayer(msg.player);
                    addChatMessage("Hệ Thống", "#4ade80", `Chào mừng '${msg.player.name}' đã vào ${WORLD_LABEL}!`);
                    updatePlayerListUI();
                }
                break;

            case 'veh':                                    // xe chạy do máy chủ mô phỏng (đồng bộ mọi người chơi)
                if (window.Vehicles) Vehicles.onSnapshot(msg.v);
                break;

            case 'veh_entered':
                if (IS_CAMPUS) enterVehicleLocal(msg.id);
                break;

            case 'veh_denied':
                showCarBanner('🚫 ' + (msg.reason || 'Xe đang có người lái'));
                addChatMessage('Hệ Thống', '#f59e0b', msg.reason || 'Xe đang có người lái');
                break;

            case 'veh_exited':
                if (drivingVehId !== null) finishExitVehicle(msg.id, true);
                break;

            case 'player_moved':
                if (msg.id && remotePlayers[msg.id]) {
                    const rp = remotePlayers[msg.id];
                    rp.targetPos.set(msg.x, msg.y - EYE_H, msg.z);
                    rp.targetYaw = msg.yaw;
                    rp.vehId = (msg.veh_id !== undefined && msg.veh_id !== null) ? msg.veh_id : null;
                    setRemoteState(rp, msg.state);
                    rp.room = msg.room || rp.room;
                    updatePlayerListUI();
                }
                break;

            case 'player_left':
                if (msg.id && remotePlayers[msg.id]) {
                    const rp = remotePlayers[msg.id];
                    addChatMessage("Hệ Thống", "#f43f5e", `'${rp.name}' đã rời khỏi nhà.`);
                    scene.remove(rp.group);
                    delete remotePlayers[msg.id];
                    updatePlayerListUI();
                }
                break;

            case 'chat':
                addChatMessage(msg.name, msg.color, msg.text, msg.time);
                if (msg.id && msg.id === myId) {
                    characterSpeak(localTalker, msg.text, myGender, 0);
                } else if (msg.id && remotePlayers[msg.id]) {
                    const rpT = remotePlayers[msg.id];
                    const dT = Math.hypot(rpT.group.position.x - playerEye.x, rpT.group.position.z - playerEye.z);
                    characterSpeak(rpT, msg.text, rpT.gender, dT);
                }
                break;

            case 'world_update':
                applyWorldState(msg.world);
                if (msg.by) {
                    let desc = "";
                    if (msg.action === "toggle_night") desc = "đã chuyển chế độ Ngày/Đêm";
                    if (msg.action === "toggle_bbq") desc = "đã bật lò nướng BBQ ngoài sân!";
                    if (msg.action === "cockpit_alarm") desc = "đã kích hoạt còi báo động Buồng Lái!";
                    if (msg.action === "toggle_windshield") desc = (msg.world && msg.world.windshield_open) ? "đã mở cửa sổ buồng lái" : "đã đóng cửa sổ buồng lái";
                    addChatMessage("Hệ Thống", "#eab308", `'${msg.by}' ${desc}`);
                }
                break;
        }
    }

    function applyWorldState(world) {
        if (!world) return;
        if (world.lights_night !== isNight) {
            isNight = world.lights_night;
            updateLightingDayNight();
        }
        if (bbqLight) {
            bbqLight.intensity = world.bbq_active ? 2.5 : 0.2;
        }
        if (world.door_open !== undefined) setDoorState(!!world.door_open);
        if (world.windshield_open !== undefined) setWindshield(!!world.windshield_open);
    }

    // -------------------------------------------------------------
    // CỬA L1 MỞ ĐƯỢC (nhấn E gần cửa, hoặc nút trên thanh công cụ)
    // Thân máy bay trong mô hình là vỏ kín → khoét một lỗ chữ nhật bằng mặt cắt (clipping),
    // rồi đặt một cánh cửa quay quanh bản lề phía mũi, mở ra ngoài.
    // -------------------------------------------------------------
    const DOOR = { x: 3.2, z: STAIR.DOOR_Z, y0: STAIR.SILL_Y, halfW: 0.62, h: 2.1 };
    let doorGroup = null, doorPivot = null, doorOpen = false, doorAnim = 0, doorHint = null, doorSnap = true;

    function applyDoorClip() {
        const x0 = DOOR.x - 0.5, x1 = DOOR.x + 0.7;
        const y0 = DOOR.y0, y1 = DOOR.y0 + DOOR.h;
        const z0 = DOOR.z - DOOR.halfW, z1 = DOOR.z + DOOR.halfW;
        // pháp tuyến hướng ra ngoài hộp → vùng "âm" của cả 6 mặt phẳng = bên trong hộp
        const planes = [
            new THREE.Plane(new THREE.Vector3(1, 0, 0), -x1), new THREE.Plane(new THREE.Vector3(-1, 0, 0), x0),
            new THREE.Plane(new THREE.Vector3(0, 1, 0), -y1), new THREE.Plane(new THREE.Vector3(0, -1, 0), y0),
            new THREE.Plane(new THREE.Vector3(0, 0, 1), -z1), new THREE.Plane(new THREE.Vector3(0, 0, -1), z0)
        ];
        planeMats.forEach(p => {
            p.mat.clippingPlanes = planes;
            p.mat.clipIntersection = true;      // chỉ cắt phần nằm trong cả 6 mặt phẳng = khoét lỗ
            p.mat.clipShadows = true;
            p.mat.needsUpdate = true;
        });
    }

    function buildDoor() {
        if (doorGroup) return;
        doorGroup = new THREE.Group();
        const W = DOOR.halfW * 2 + 0.1, H = DOOR.h + 0.1;
        const metal = new THREE.MeshStandardMaterial({ color: 0xeef2f7, roughness: 0.4, metalness: 0.1 });
        const trim = new THREE.MeshStandardMaterial({ color: 0x374151, roughness: 0.6 });
        const glassM = new THREE.MeshStandardMaterial({ color: 0x1e3a5f, roughness: 0.1, metalness: 0.6 });

        // khung cửa (dày thêm cho thấy độ dày thân máy bay)
        const fx = DOOR.x - 0.1, fd = 0.45, ft = 0.07;
        const frame = (sx, sy, sz, px, py, pz) => {
            const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), trim);
            m.position.set(px, py, pz); m.castShadow = true; doorGroup.add(m);
        };
        frame(fd, DOOR.h, ft, fx, DOOR.y0 + DOOR.h / 2, DOOR.z - DOOR.halfW);
        frame(fd, DOOR.h, ft, fx, DOOR.y0 + DOOR.h / 2, DOOR.z + DOOR.halfW);
        frame(fd, ft, DOOR.halfW * 2 + ft, fx, DOOR.y0 + DOOR.h, DOOR.z);
        frame(fd, ft, DOOR.halfW * 2 + ft, fx, DOOR.y0, DOOR.z);

        // cánh cửa: bản lề ở mép phía mũi (z lớn), cánh nằm về phía đuôi
        doorPivot = new THREE.Group();
        doorPivot.position.set(DOOR.x + 0.05, DOOR.y0 - 0.05, DOOR.z + DOOR.halfW + 0.05);
        const leaf = new THREE.Mesh(new THREE.BoxGeometry(0.09, H, W), metal);
        leaf.position.set(0, H / 2, -W / 2);
        leaf.castShadow = true; leaf.receiveShadow = true;
        doorPivot.add(leaf);
        const win = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.11, 20), glassM);
        win.rotation.z = Math.PI / 2; win.position.set(0, H * 0.72, -W / 2);
        doorPivot.add(win);
        const handle = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.09, 0.3), trim);
        handle.position.set(0.07, H * 0.5, -W * 0.82);
        doorPivot.add(handle);
        doorGroup.add(doorPivot);
        scene.add(doorGroup);

        // dòng gợi ý khi đứng gần cửa
        doorHint = document.createElement('div');
        doorHint.style.cssText = 'position:fixed;left:50%;bottom:150px;transform:translateX(-50%);padding:8px 16px;' +
            'background:rgba(15,23,42,.85);color:#fff;border:1px solid #38bdf8;border-radius:10px;font:600 14px Arial,sans-serif;' +
            'z-index:20;display:none;pointer-events:none';
        document.body.appendChild(doorHint);
    }

    function setDoorState(open) {
        doorOpen = open;
        Collision.setDoorOpen(open);
        if (doorSnap) { doorAnim = open ? 1 : 0; doorSnap = false; }    // lần đầu (vào phòng giữa chừng): không chạy hoạt ảnh
    }

    function nearDoor() {
        if (!isWalkMode) return false;
        return Math.hypot(playerEye.x - DOOR.x, playerEye.z - DOOR.z) < 3.0 && Math.abs(playerEye.y - (DOOR.y0 + 1.7)) < 3.2;
    }

    function tryToggleDoor() {
        if (IS_CAMPUS) return;
        if (!nearDoor()) return;
        // không đóng cửa khi chính mình đang đứng giữa khung cửa
        if (doorOpen && Collision.inDoorway(playerEye.x, playerEye.z)) return;
        window.sendWorldAction('toggle_door');
    }

    function updateDoor(dt) {
        if (!doorPivot) return;
        const target = doorOpen ? 1 : 0;
        doorAnim += Math.sign(target - doorAnim) * Math.min(Math.abs(target - doorAnim), dt / 1.1);
        const e = doorAnim * doorAnim * (3 - 2 * doorAnim);               // mượt đầu/cuối
        doorPivot.rotation.y = -Math.PI * 0.56 * e;                      // mở ra ngoài (+X) và hơi về phía mũi
        if (doorHint) {
            const show = nearDoor();
            doorHint.style.display = show ? 'block' : 'none';
            if (show) doorHint.textContent = doorOpen ? '🚪 Nhấn E để đóng cửa' : '🚪 Nhấn E để mở cửa';
        }
    }

    // -------------------------------------------------------------
    // CỬA SỔ BUỒNG LÁI (6 tấm kính chắn gió quanh bàn làm việc tầng 2) MỞ ĐƯỢC + THÒ ĐẦU RA NGOÀI
    //  - F (gần bàn làm việc, hoặc đang ngồi ghế xoay): mở / đóng — đồng bộ cho mọi người chơi (world_state.windshield_open)
    //  - Mỗi tấm kính lật lên quanh mép trên (bản lề), đồng thời khoét một lỗ tròn trên vỏ + lớp ốp (shader discard)
    //  - Ngồi ở bàn khi cửa sổ mở: GIỮ ↑ để nghiêng người thò đầu ra ngoài
    // -------------------------------------------------------------
    const WS = { open: false, anim: 0, ready: false, comps: [], base: null, posAttr: null, snap: true, hint: null,
                 // Lỗ khoét trên vỏ/lớp ốp: ĐÚNG đa giác chu vi từng tấm kính (toạ độ t,u trong mặt kính)
                 uHC: { value: [0, 1, 2, 3, 4, 5].map(() => new THREE.Vector4(0, 0, 0, 0)) },    // xyz tâm, w = độ mở (0 = không khoét)
                 uHT: { value: [0, 1, 2, 3, 4, 5].map(() => new THREE.Vector4(1, 0, 0, 0)) },    // xyz trục ngang, w = số đỉnh
                 uHU: { value: [0, 1, 2, 3, 4, 5].map(() => new THREE.Vector4(0, 1, 0, 0)) },    // xyz trục đứng trong mặt kính
                 uHN: { value: [0, 1, 2, 3, 4, 5].map(() => new THREE.Vector3(0, 0, 1)) },       // pháp tuyến ra ngoài
                 uHP: { value: Array.from({ length: 78 }, () => new THREE.Vector2(0, 0)) } };     // 6 tấm × 13 điểm (đỉnh đầu lặp lại ở cuối)
    let leanAmt = 0, leanHeld = false, leanCamT = 0, leanWasWant = 0, avatarPlaced = false;
    const _wq = new THREE.Quaternion(), _wv = new THREE.Vector3();

    function installHole(mat) {
        if (!mat || mat.userData.wsHole) return;
        mat.userData.wsHole = true;
        const prev = mat.onBeforeCompile;
        mat.onBeforeCompile = function (sh, r) {
            if (prev) prev.call(this, sh, r);
            sh.uniforms.uHC = WS.uHC; sh.uniforms.uHT = WS.uHT; sh.uniforms.uHU = WS.uHU; sh.uniforms.uHN = WS.uHN; sh.uniforms.uHP = WS.uHP;
            sh.vertexShader = sh.vertexShader
                .replace('#include <common>', '#include <common>\nvarying vec3 vHoleW;')
                .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHoleW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
            sh.fragmentShader = sh.fragmentShader
                .replace('#include <common>', '#include <common>\nvarying vec3 vHoleW;\nuniform vec4 uHC[6]; uniform vec4 uHT[6]; uniform vec4 uHU[6]; uniform vec3 uHN[6]; uniform vec2 uHP[78];')
                .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nfor (int hi = 0; hi < 6; hi++) { if (uHC[hi].w > 0.0) { vec3 hd = vHoleW - uHC[hi].xyz; if (abs(dot(hd, uHN[hi])) < uHU[hi].w) { vec2 hq = vec2(dot(hd, uHT[hi].xyz), dot(hd, uHU[hi].xyz)) / uHC[hi].w; bool hin = false; for (int hj = 0; hj < 12; hj++) { if (float(hj) < uHT[hi].w) { vec2 pa = uHP[hi * 13 + hj]; vec2 pb = uHP[hi * 13 + hj + 1]; if ((pa.y > hq.y) != (pb.y > hq.y) && hq.x < (pb.x - pa.x) * (hq.y - pa.y) / (pb.y - pa.y) + pa.x) hin = !hin; } } if (hin) discard; } } }');
        };
        mat.customProgramCacheKey = () => 'wsHole';
        mat.needsUpdate = true;
    }

    function setupWindshield() {
        const pm = planeMats.find(p => p.mesh.name === 'Fuselage_WINDSHIELD');
        if (!pm || !pm.mesh.geometry.index) return;
        const geo = pm.mesh.geometry, posAttr = geo.attributes.position, idx = geo.index.array, n = posAttr.count, A = posAttr.array;
        const par = Array.from({ length: n }, (_, i) => i);
        const find = a => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
        for (let i = 0; i < idx.length; i += 3) { const r = find(idx[i]); par[find(idx[i + 1])] = r; par[find(idx[i + 2])] = r; }
        const groups = {};
        for (let i = 0; i < idx.length; i += 3) (groups[find(idx[i])] = groups[find(idx[i])] || []).push(i);
        const ref = new THREE.Vector3(0, 3.9, 23.0);                       // điểm trong cabin (toạ độ mô hình) để biết đâu là "ra ngoài"
        const up = new THREE.Vector3(0, 1, 0), a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
        WS.comps = [];
        Object.keys(groups).slice(0, 6).forEach(k => {
            const tris = groups[k], vs = new Set(), nrm = new THREE.Vector3();
            tris.forEach(i => {
                const ia = idx[i], ib = idx[i + 1], ic = idx[i + 2];
                vs.add(ia); vs.add(ib); vs.add(ic);
                a.fromArray(A, ia * 3); b.fromArray(A, ib * 3); c.fromArray(A, ic * 3);
                nrm.add(b.clone().sub(a).cross(c.clone().sub(a)));
            });
            const verts = Array.from(vs), C = new THREE.Vector3();
            verts.forEach(v => C.add(a.fromArray(A, v * 3))); C.divideScalar(verts.length);
            nrm.normalize();
            if (nrm.dot(C.clone().sub(ref)) < 0) nrm.negate();               // pháp tuyến hướng ra ngoài
            let ymax = -1e9, r = 0;
            verts.forEach(v => { a.fromArray(A, v * 3); ymax = Math.max(ymax, a.y); r = Math.max(r, a.distanceTo(C)); });
            const P = new THREE.Vector3(); let cnt = 0;
            verts.forEach(v => { a.fromArray(A, v * 3); if (a.y > ymax - 0.06) { P.add(a); cnt++; } }); P.divideScalar(cnt || 1);
            const t = up.clone().cross(nrm); if (t.lengthSq() < 1e-6) return; t.normalize();
            // chu vi tấm kính: bao lồi các đỉnh chiếu lên mặt phẳng kính (t ngang, u đứng) → khoét lỗ + dựng viền đúng hình tấm kính
            const u = nrm.clone().cross(t).normalize(); if (u.y < 0) u.negate();
            let pts2 = verts.map(v => { a.fromArray(A, v * 3).sub(C); return [a.dot(t), a.dot(u)]; });
            pts2.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
            const cr = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
            const lower = [], upper = [];
            pts2.forEach(p => { while (lower.length >= 2 && cr(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-9) lower.pop(); lower.push(p); });
            for (let i = pts2.length - 1; i >= 0; i--) { const p = pts2[i]; while (upper.length >= 2 && cr(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-9) upper.pop(); upper.push(p); }
            lower.pop(); upper.pop();
            let poly = lower.concat(upper);                                      // ngược chiều kim đồng hồ
            while (poly.length > 12) { let k = 0, best = 1e9; poly.forEach((p, i) => { const pr = poly[(i + poly.length - 1) % poly.length], nx = poly[(i + 1) % poly.length]; const ar = Math.abs(cr(pr, p, nx)); if (ar < best) { best = ar; k = i; } }); poly.splice(k, 1); }
            WS.comps.push({ verts, p: P, t, c: C, r, n: nrm.clone(), u, poly });
        });
        WS.base = A.slice(); WS.posAttr = posAttr;
        WS.comps.forEach((cp, i) => {                                         // +6.5: độ dời Y của mesh vỏ máy bay so với thế giới
            WS.uHC.value[i].set(cp.c.x, cp.c.y + 6.5, cp.c.z, 0);
            WS.uHT.value[i].set(cp.t.x, cp.t.y, cp.t.z, cp.poly.length);
            WS.uHU.value[i].set(cp.u.x, cp.u.y, cp.u.z, 0.4);                  // w = nửa bề dày vùng khoét theo pháp tuyến
            WS.uHN.value[i].copy(cp.n);
            writeHole(i, cp.poly);
        });
        planeMats.forEach(p => { if (p.mesh !== pm.mesh) installHole(p.mat); });
        buildWindowFrames(pm.mesh);
        // điểm thò đầu: chính giữa tấm kính lớn nhất nằm bên phải trục (tránh thanh chắn dọc giữa hai tấm kính), đầu nhô ra ngoài mặt kính ~0.35 m
        const big = WS.comps.filter(cp => cp.c.x > 0.15).sort((p, q) => q.r - p.r)[0] || WS.comps[0];
        WS.leanX = big.c.x; WS.leanY = big.c.y + 6.5 - 0.04; WS.leanZ = big.c.z + 0.35;
        WS.headX = big.c.x; WS.headY = big.c.y + 6.5; WS.headZ = big.c.z + 0.12;   // tâm đầu khi thò ra: ngay trong/ngoài mặt kính
        // Giữ NGUYÊN ô cửa gốc khi mở (không kéo lỗ/khung dài xuống nữa): chỉ đầu + vai nhô ra qua ô cửa, phần thân bị vỏ máy bay che như đang tựa bậu cửa
        WS.big = null;
        // kính trong mờ (xanh nhạt): từ trong cabin nhìn thấy cảnh bên ngoài, từ ngoài thấy mờ nội thất — không còn mảng đen/trắng đặc
        Object.assign(pm.mat, { color: new THREE.Color(0x8fc1ee), metalness: 0.15, roughness: 0.08, transparent: true, opacity: 0.30, depthWrite: false, side: THREE.DoubleSide });
        pm.mat.needsUpdate = true; pm.mesh.renderOrder = Math.max(pm.mesh.renderOrder, 5);
        WS.glassMat = pm.mat;
        WS.ready = WS.comps.length > 0;
        console.log('[747] cửa sổ buồng lái:', WS.comps.length, 'tấm');
    }

    // Viền cửa sổ (khung cố định nằm trên thân máy bay, quanh đúng chu vi tấm kính — vẫn còn khi kính lật lên)
    // + thành hốc sáng đi vào trong khoang (nền phía trong lỗ khoét).
    function writeHole(i, poly) {                                       // ghi đa giác lỗ khoét (rộng hơn tấm kính 1.5 cm — viền che phần này)
        const hp = offsetPoly(poly, 0.015);
        for (let k = 0; k <= hp.length; k++) WS.uHP.value[i * 13 + k].set(hp[k % hp.length][0], hp[k % hp.length][1]);
    }
    function offsetPoly(poly, w) {                                      // đẩy đa giác lồi (ngược chiều kim đồng hồ) ra ngoài w mét
        const n = poly.length;
        return poly.map((p, i) => {
            const q0 = poly[(i + n - 1) % n], q1 = poly[(i + 1) % n];
            const nrm = (a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1; return [dy / l, -dx / l]; };
            const n1 = nrm(q0, p), n2 = nrm(p, q1), k = w / Math.max(0.3, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
            return [p[0] + (n1[0] + n2[0]) * k, p[1] + (n1[1] + n2[1]) * k];
        });
    }
    function ringGeo(inner, outer, z0, z1) {
        const sh = new THREE.Shape(outer.map(p => new THREE.Vector2(p[0], p[1])));
        sh.holes.push(new THREE.Path(inner.slice().reverse().map(p => new THREE.Vector2(p[0], p[1]))));
        const g = new THREE.ExtrudeGeometry(sh, { depth: z1 - z0, bevelEnabled: false, curveSegments: 1 });
        g.translate(0, 0, z0);
        return g;
    }
    const _frameMat = new THREE.MeshStandardMaterial({ color: 0x374151, roughness: 0.4, metalness: 0.7, side: THREE.DoubleSide });
    const _linerMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.8, side: THREE.DoubleSide });
    function frameGroupFor(cp, poly) {                                  // khung + thành hốc cho một đa giác trong mặt phẳng tấm kính cp
        const grp = new THREE.Group(), bas = new THREE.Matrix4();
        bas.makeBasis(cp.t, cp.u, cp.n);
        grp.quaternion.setFromRotationMatrix(bas);
        grp.position.copy(cp.c);
        const edge = offsetPoly(poly, 0.012), bez = offsetPoly(poly, 0.05);
        grp.add(new THREE.Mesh(ringGeo(edge, bez, -0.01, 0.04), _frameMat));                          // khung viền sát thân máy bay
        grp.add(new THREE.Mesh(ringGeo(offsetPoly(poly, 0.0), edge, -0.28, 0.0), _linerMat));         // thành hốc đi vào trong
        return grp;
    }
    function buildWindowFrames(hull) {
        WS.frames = new THREE.Group();
        WS.comps.forEach(cp => { WS.frames.add(frameGroupFor(cp, cp.poly)); });
        hull.add(WS.frames);
    }

    function setWindshield(open) {
        WS.open = open;
        if (WS.snap) { WS.anim = open ? 1 : 0; WS.snap = false; }
    }
    function nearWindshield() {
        return isWalkMode && walkLevel === 'upper' && Math.hypot(playerEye.x - WS_DESK_X, playerEye.z - WS_DESK_Z) < 3.2;
    }
    const WS_DESK_X = 0, WS_DESK_Z = 22.6;
    function toggleWindshield() {
        if (IS_CAMPUS) return;
        if (!nearWindshield()) return;
        if (WS.open && leanAmt > 0.2) return;                               // đang thò đầu ra ngoài: chưa đóng được
        window.sendWorldAction('toggle_windshield');
    }

    function updateWindshield(dt) {
        if (upperLining && !upperLining.material.userData.wsHole) installHole(upperLining.material);
        if (WS.ready) {
            const tgt = WS.open ? 1 : 0;
            WS.anim += Math.sign(tgt - WS.anim) * Math.min(Math.abs(tgt - WS.anim), dt / 1.2);
            const e = WS.anim * WS.anim * (3 - 2 * WS.anim), A = WS.posAttr.array;
            WS.comps.forEach((cp, i) => {
                _wq.setFromAxisAngle(cp.t, -1.0 * e);                       // lật lên quanh mép trên, mép dưới hất ra ngoài
                cp.verts.forEach(v => {
                    _wv.set(WS.base[v * 3], WS.base[v * 3 + 1], WS.base[v * 3 + 2]).sub(cp.p).applyQuaternion(_wq).add(cp.p);
                    A[v * 3] = _wv.x; A[v * 3 + 1] = _wv.y; A[v * 3 + 2] = _wv.z;
                });
                WS.uHC.value[i].w = 1;                                      // lỗ luôn khoét sẵn (ô cửa thật có viền); kính che lỗ khi đóng, lật lên khi mở
            });
            WS.posAttr.needsUpdate = true;
            if (WS.glassMat) WS.glassMat.opacity = 0.30 * (1 - 0.92 * e);   // kính lật lên gần như trong suốt khi mở → không còn mảng trắng chắn tầm nhìn
            if (WS.big) {                                                   // mở quá nửa → lỗ + khung của tấm kính thò đầu dài xuống; đóng lại → về như cũ
                const op = e > 0.5;
                if (op !== WS.bigOpen) {
                    WS.bigOpen = op;
                    writeHole(WS.bigIdx, op ? WS.big.polyOpen : WS.big.poly);
                    WS.uHU.value[WS.bigIdx].w = op ? 1.6 : 0.4;
                    WS.bigFrameOpen.visible = op;
                    WS.frames.children[WS.bigIdx].visible = !op;
                }
            }
        }
        // dòng gợi ý
        if (!WS.hint) {
            WS.hint = document.createElement('div');
            WS.hint.style.cssText = 'position:fixed;left:50%;bottom:210px;transform:translateX(-50%);padding:8px 16px;background:rgba(15,23,42,.85);' +
                'color:#fff;border:1px solid #38bdf8;border-radius:10px;font:600 14px Arial,sans-serif;z-index:20;display:none;pointer-events:none;white-space:nowrap';
            document.body.appendChild(WS.hint);
        }
        const show = WS.ready && nearWindshield();
        WS.hint.style.display = show ? 'block' : 'none';
        if (show) {
            const seated = posture === 'sit' && postureAnchor && postureAnchor.swivel;
            WS.hint.textContent = (WS.open ? '🪟 F: đóng cửa sổ' : '🪟 F: mở cửa sổ buồng lái') + (seated && WS.open ? ' · giữ ↑ để thò đầu ra ngoài (←/→ xoay ghế)' : '');
        }
    }

    // nghiêng người về phía trước (xương sống) khi thò đầu ra cửa sổ
    const LEAN_ANG = { spine_01: 0.75, spine_02: 0.45, spine_03: 0.20, neck_01: -0.20, Head: -1.00, upperarm_l: -2.30, upperarm_r: -2.30 };   // gập chủ yếu ở thắt lưng, lưng trên thẳng → bớt gù; đầu ngẩng bù để mặt nhìn ra trước
    const LEAN_SPREAD = { upperarm_l: -0.55, upperarm_r: 0.55 };   // dang hai tay sang hai bên (≈32°) như chống/vịn hai mép ô cửa, không chụm nắm đấm ra trước
    const _zax = new THREE.Vector3(0, 0, 1), _qz = new THREE.Quaternion();
    function leanRig(rig, k) {
        if (!rig || !rig.human) return;
        // AnimationMixer chỉ ghi lại xương khi giá trị animation ĐỔI → nếu cộng dồn mỗi khung hình thì xương sống xoay vô hạn (nhân vật gập ngửa ra sau).
        // Nên: nhớ dáng gốc + kết quả vừa ghi; nếu xương chưa bị animation ghi đè thì khôi phục dáng gốc rồi mới nghiêng lại từ đầu.
        const st = rig._leanSt || (rig._leanSt = {});
        // thân cúi về trước ~41° (3 đốt sống), cổ + đầu bù ngược lại (tổng ≈ -41°) → mặt vẫn NHÌN THẲNG PHÍA TRƯỚC, không úp xuống mũi máy bay
        Object.keys(LEAN_ANG).forEach(n => {
            const b = rig.bones[n], r = rig.rest[n];
            if (!b || !r) return;
            let s0 = st[n];
            if (s0 && b.quaternion.equals(s0.out)) b.quaternion.copy(s0.base);   // animation không ghi đè → trả về dáng gốc
            st[n] = null;
            if (k > 0.01) {
                const base = b.quaternion.clone();
                _qa.setFromAxisAngle(_ax, LEAN_ANG[n] * k);
                if (LEAN_SPREAD[n]) { _qz.setFromAxisAngle(_zax, LEAN_SPREAD[n] * k); _qa.premultiply(_qz); }
                b.quaternion.premultiply(_qa.clone().premultiply(r.P0inv).multiply(r.P0)).normalize();
                st[n] = { base, out: b.quaternion.clone() };
            }
        });
        (rig.fingers || []).forEach(f => {                         // bàn tay mở (dáng gốc) thay vì nắm đấm của animation đứng
            const key = 'f:' + f.name;
            const s0 = st[key];
            if (s0 && f.b.quaternion.equals(s0.out)) f.b.quaternion.copy(s0.base);
            st[key] = null;
            if (k > 0.01) {
                const base = f.b.quaternion.clone();
                f.b.quaternion.slerp(f.q0, Math.min(1, k));
                st[key] = { base, out: f.b.quaternion.clone() };
            }
        });
    }

    // -------------------------------------------------------------
    // 2. REMOTE PLAYERS 3D AVATAR SPAWNING
    // -------------------------------------------------------------
    function createNameTagTexture(name, color) {
        const canvas = document.createElement('canvas');
        canvas.width = 256;
        canvas.height = 64;
        const ctx = canvas.getContext('2d');

        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
        ctx.roundRect(4, 4, 248, 56, 12);
        ctx.fill();

        ctx.strokeStyle = color || '#38bdf8';
        ctx.lineWidth = 4;
        ctx.stroke();

        ctx.font = 'bold 24px Arial, sans-serif';
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(name, 128, 34);

        const tex = new THREE.CanvasTexture(canvas);
        tex.needsUpdate = true;
        return tex;
    }

    // Người chơi dạng người thật (đầu, thân, tay, chân) quay mặt về -Z, chân đặt tại y = 0
    let customHumanTemplate = null;     // nếu có models/human.glb thì dùng thay cho người dựng sẵn
    function makeHumanoid(color) {
        const g = new THREE.Group();
        const skin = new THREE.MeshLambertMaterial({ color: 0xf1c27d });
        const shirt = new THREE.MeshLambertMaterial({ color: color || 0x38bdf8 });
        const pants = new THREE.MeshLambertMaterial({ color: 0x1f2937 });
        const shoe = new THREE.MeshLambertMaterial({ color: 0x111111 });
        const hairM = new THREE.MeshLambertMaterial({ color: 0x2b1b12 });
        const cast = m => { m.castShadow = true; return m; };

        function limb(w, h, d, mat, px, py, isLeg) {
            const pivot = new THREE.Group();
            pivot.position.set(px, py, 0);
            const m = cast(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat));
            m.position.y = -h / 2;
            pivot.add(m);
            if (isLeg) {
                const f = cast(new THREE.Mesh(new THREE.BoxGeometry(w + 0.02, 0.09, d + 0.12), shoe));
                f.position.set(0, -h + 0.045, -0.05);
                pivot.add(f);
            } else {
                const hand = cast(new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 8), skin));
                hand.position.y = -h;
                pivot.add(hand);
            }
            g.add(pivot);
            return pivot;
        }
        const legL = limb(0.17, 0.86, 0.2, pants, -0.11, 0.9, true);
        const legR = limb(0.17, 0.86, 0.2, pants, 0.11, 0.9, true);
        const torso = cast(new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.58, 0.26), shirt));
        torso.position.y = 1.2;
        const armL = limb(0.12, 0.58, 0.12, shirt, -0.3, 1.46, false);
        const armR = limb(0.12, 0.58, 0.12, shirt, 0.3, 1.46, false);
        const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.08, 8), skin);
        neck.position.y = 1.52;
        const head = cast(new THREE.Mesh(new THREE.SphereGeometry(0.135, 16, 14), skin));
        head.position.y = 1.65;
        const hair = new THREE.Mesh(new THREE.SphereGeometry(0.142, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), hairM);
        hair.position.y = 1.67;
        hair.rotation.x = -0.25;                  // tóc lùi ra sau gáy, chừa mặt về phía -Z
        const eyeM = new THREE.MeshBasicMaterial({ color: 0x111111 });
        [-0.05, 0.05].forEach(ex => {
            const e = new THREE.Mesh(new THREE.SphereGeometry(0.017, 6, 6), eyeM);
            e.position.set(ex, 1.665, -0.125);
            g.add(e);
        });
        g.add(torso, neck, head, hair);
        g.userData.rig = { legL, legR, armL, armR };
        return g;
    }

    // -------------------------------------------------------------
    // NHÂN VẬT NGƯỜI THẬT (Quaternius Superhero, glTF có xương)
    // models/human/male.gltf, female.gltf  (CC0)
    // Mô hình gốc dang tay chữ T → hạ tay xuống, rồi vung tay/chân bằng code khi đi.
    // -------------------------------------------------------------
    const humanTemplates = {};           // { male: Group, female: Group }
    const HUMAN_BONES = ['upperarm_l', 'upperarm_r', 'lowerarm_l', 'lowerarm_r', 'thigh_l', 'thigh_r', 'calf_l', 'calf_r', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head'];

    function cloneSkinned(source) {      // sao chép mô hình có xương (giống SkeletonUtils.clone)
        const clone = source.clone();
        const src2clone = new Map(), clone2src = new Map();
        (function pair(a, b) {
            src2clone.set(a, b); clone2src.set(b, a);
            for (let i = 0; i < a.children.length; i++) pair(a.children[i], b.children[i]);
        })(source, clone);
        clone.traverse(node => {
            if (!node.isSkinnedMesh) return;
            const sm = clone2src.get(node);
            node.skeleton = sm.skeleton.clone();
            node.bindMatrix.copy(sm.bindMatrix);
            node.skeleton.bones = sm.skeleton.bones.map(b => src2clone.get(b));
            node.bind(node.skeleton, node.bindMatrix);
        });
        return clone;
    }

    // Quần áo thể thao: lấy chính phần lưới cơ thể ở vùng áo / quần (toạ độ tư thế gốc), phồng ra theo pháp tuyến,
    // làm mịn rồi gắn vào cùng bộ xương (SkinnedMesh) → ôm người và chuyển động theo xương.
    //  - Nam: áo thun ngắn tay (màu = màu nhân vật người chơi chọn) + quần short thể thao.
    //  - Nữ: áo crop ngắn tay (màu = màu người chơi chọn) + quần legging dài tới mắt cá.
    function makeGarment(body, name, inRegion, thickFn, colorFn, iters) {
        const g = body.geometry, pos = g.attributes.position, nor = g.attributes.normal, idx = g.index, M = body.matrixWorld;
        const W = new Float32Array(pos.count * 3), v = new THREE.Vector3(), ok = new Uint8Array(pos.count);
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(M);
            W[i * 3] = v.x; W[i * 3 + 1] = v.y; W[i * 3 + 2] = v.z;
            ok[i] = inRegion(v.x, v.y, v.z) ? 1 : 0;
        }
        const keep = [];
        for (let t = 0; t < idx.count; t += 3) {
            const a = idx.getX(t), b = idx.getX(t + 1), c = idx.getX(t + 2);
            if (ok[a] && ok[b] && ok[c]) keep.push(a, b, c);
        }
        if (!keep.length) return null;
        const used = new Map(), remap = [];
        keep.forEach(i => { if (!used.has(i)) { used.set(i, remap.length); remap.push(i); } });
        const n = remap.length, THK = new Float32Array(n), P = new Float32Array(n * 3);
        for (let k = 0; k < n; k++) {
            const i = remap[k], th = thickFn(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
            THK[k] = th;
            P[k * 3] = pos.getX(i) + nor.getX(i) * th; P[k * 3 + 1] = pos.getY(i) + nor.getY(i) * th; P[k * 3 + 2] = pos.getZ(i) + nor.getZ(i) * th;
        }
        // làm mịn Laplace (gộp đỉnh trùng vị trí ở đường cắt UV)
        const gid = new Int32Array(n), gmap = new Map();
        for (let k = 0; k < n; k++) {
            const i = remap[k], key = Math.round(pos.getX(i) * 1e4) + ',' + Math.round(pos.getY(i) * 1e4) + ',' + Math.round(pos.getZ(i) * 1e4);
            if (!gmap.has(key)) gmap.set(key, gmap.size); gid[k] = gmap.get(key);
        }
        const G = gmap.size, nb = Array.from({ length: G }, () => new Set());
        for (let t = 0; t < keep.length; t += 3) {
            const q = [gid[used.get(keep[t])], gid[used.get(keep[t + 1])], gid[used.get(keep[t + 2])]];
            nb[q[0]].add(q[1]).add(q[2]); nb[q[1]].add(q[0]).add(q[2]); nb[q[2]].add(q[0]).add(q[1]);
        }
        let GP = new Float32Array(G * 3);
        for (let k = 0; k < n; k++) { GP[gid[k] * 3] = P[k * 3]; GP[gid[k] * 3 + 1] = P[k * 3 + 1]; GP[gid[k] * 3 + 2] = P[k * 3 + 2]; }
        for (let it = 0; it < iters; it++) {
            const NP = new Float32Array(GP);
            for (let q = 0; q < G; q++) {
                if (!nb[q].size) continue;
                let x = 0, y = 0, z = 0; nb[q].forEach(o => { x += GP[o * 3]; y += GP[o * 3 + 1]; z += GP[o * 3 + 2]; });
                const m = nb[q].size;
                NP[q * 3] = GP[q * 3] * 0.5 + x / m * 0.5; NP[q * 3 + 1] = GP[q * 3 + 1] * 0.5 + y / m * 0.5; NP[q * 3 + 2] = GP[q * 3 + 2] * 0.5 + z / m * 0.5;
            }
            GP = NP;
        }
        const SI = new Uint16Array(n * 4), SW = new Float32Array(n * 4), C = new Float32Array(n * 3);
        const si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
        for (let k = 0; k < n; k++) {
            const i = remap[k];
            let x = GP[gid[k] * 3], y = GP[gid[k] * 3 + 1], z = GP[gid[k] * 3 + 2];
            const nx = nor.getX(i), ny = nor.getY(i), nz = nor.getZ(i);
            const lack = THK[k] * 0.85 - ((x - pos.getX(i)) * nx + (y - pos.getY(i)) * ny + (z - pos.getZ(i)) * nz);
            if (lack > 0) { x += nx * lack; y += ny * lack; z += nz * lack; }     // không để da lòi ra
            P[k * 3] = x; P[k * 3 + 1] = y; P[k * 3 + 2] = z;
            SI[k * 4] = si.getX(i); SI[k * 4 + 1] = si.getY(i); SI[k * 4 + 2] = si.getZ(i); SI[k * 4 + 3] = si.getW(i);
            SW[k * 4] = sw.getX(i); SW[k * 4 + 1] = sw.getY(i); SW[k * 4 + 2] = sw.getZ(i); SW[k * 4 + 3] = sw.getW(i);
            const c = colorFn(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]);
            C[k * 3] = c[0]; C[k * 3 + 1] = c[1]; C[k * 3 + 2] = c[2];
        }
        const sg = new THREE.BufferGeometry();
        sg.setAttribute('position', new THREE.BufferAttribute(P, 3));
        sg.setAttribute('skinIndex', new THREE.BufferAttribute(SI, 4));
        sg.setAttribute('skinWeight', new THREE.BufferAttribute(SW, 4));
        sg.setAttribute('color', new THREE.BufferAttribute(C, 3));
        sg.setIndex(keep.map(i => used.get(i)));
        sg.computeVertexNormals();
        {   // gộp pháp tuyến các đỉnh trùng vị trí cho bề mặt mịn
            const N = sg.attributes.normal.array, acc = new Float32Array(G * 3);
            for (let k = 0; k < n; k++) { acc[gid[k] * 3] += N[k * 3]; acc[gid[k] * 3 + 1] += N[k * 3 + 1]; acc[gid[k] * 3 + 2] += N[k * 3 + 2]; }
            for (let k = 0; k < n; k++) {
                const x = acc[gid[k] * 3], y = acc[gid[k] * 3 + 1], z = acc[gid[k] * 3 + 2], l = Math.hypot(x, y, z) || 1;
                N[k * 3] = x / l; N[k * 3 + 1] = y / l; N[k * 3 + 2] = z / l;
            }
        }
        sg.computeBoundingBox(); sg.computeBoundingSphere();
        const mesh = new THREE.SkinnedMesh(sg, new THREE.MeshLambertMaterial({ vertexColors: true, skinning: true, side: THREE.DoubleSide }));
        mesh.name = name; mesh.castShadow = true; mesh.frustumCulled = false;
        body.parent.add(mesh);
        mesh.bind(body.skeleton, body.bindMatrix);
        return mesh;
    }

    // -------------------------------------------------------------
    // KIỂU TÓC (mô hình gốc để đầu trọc): dựng từ chính lưới đầu (mũ tóc phồng ra theo pháp tuyến)
    // + phần phụ (tóc dài, đuôi ngựa, búi) gắn vào xương Head. Mỗi kiểu là các mesh có userData.hair = tên kiểu;
    // makeAvatarBody chỉ bật kiểu người chơi chọn và nhuộm màu tóc.
    // -------------------------------------------------------------
    const HAIR_STYLES = [
        ['short', 'Ngắn gọn gàng'], ['afro', 'Xù / xoăn'], ['bob', 'Bob ngang cằm'],
        ['long', 'Tóc dài'], ['ponytail', 'Đuôi ngựa'], ['bun', 'Búi tóc'], ['none', 'Trọc']
    ];
    // top = độ lùi hàng chân tóc phía trước trán; back = độ buông xuống ở hai bên/sau gáy; th = độ dày; it = số lần làm mịn
    const HAIR_CAP = {
        short:    { top: 0.070, back: 0.100, th: 0.012, it: 5 },
        afro:     { top: 0.070, back: 0.100, th: 0.012, it: 5 },      // + khối tóc xù hình elip (phần phụ)
        bob:      { top: 0.070, back: 0.200, th: 0.018, it: 6 },
        long:     { top: 0.070, back: 0.110, th: 0.015, it: 6 },
        ponytail: { top: 0.070, back: 0.100, th: 0.012, it: 5 },
        bun:      { top: 0.070, back: 0.100, th: 0.012, it: 5 }
    };

    // "loft": chuỗi lát cắt ellip nằm ngang {x,y,z,rx,rz} → ống kín hai đầu (toạ độ thế giới)
    function loftGeo(st, R) {
        R = R || 14;
        const P = [], idx = [];
        st.forEach(q => { for (let r = 0; r < R; r++) { const a = r / R * Math.PI * 2; P.push(q.x + Math.cos(a) * q.rx, q.y, q.z + Math.sin(a) * q.rz); } });
        for (let k = 0; k < st.length - 1; k++) for (let r = 0; r < R; r++) {
            const a = k * R + r, b = k * R + (r + 1) % R, c = (k + 1) * R + r, d = (k + 1) * R + (r + 1) % R;
            idx.push(a, b, c, b, d, c);
        }
        [0, st.length - 1].forEach(si => {
            const base = P.length / 3; P.push(st[si].x, st[si].y, st[si].z);
            for (let r = 0; r < R; r++) { const a = si * R + r, b = si * R + (r + 1) % R; if (si === 0) idx.push(base, b, a); else idx.push(base, a, b); }
        });
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
        g.setIndex(idx); g.computeVertexNormals();
        return g;
    }

    function addHair(root) {
        let body = null, head = null;
        root.traverse(o => {
            if (o.isSkinnedMesh && /superhero/i.test(o.name)) body = o;
            if (o.isBone && /^head$/i.test(o.name)) head = o;
        });
        if (!body || !head) return;
        root.updateMatrixWorld(true);
        const pos = body.geometry.attributes.position, M = body.matrixWorld, v = new THREE.Vector3();
        let ytop = -1e9;
        for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(M); if (v.y > ytop) ytop = v.y; }
        let zs = 0, zn = 0, zmin = 1e9;
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(M);
            if (v.y > ytop - 0.1 && Math.abs(v.x) < 0.1) { zs += v.z; zn++; zmin = Math.min(zmin, v.z); }
        }
        const zc = zs / Math.max(1, zn), zBack = zmin;                    // tâm đầu theo z và gáy sau
        const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
        const white = [1, 1, 1];

        for (const style in HAIR_CAP) {
            const c = HAIR_CAP[style];
            const m = makeGarment(body, 'Hair_' + style,
                (x, y, z) => y > ytop - (c.back + (c.top - c.back) * sstep(zc - 0.01, zc + 0.075, z)),
                () => c.th, () => white, c.it);
            if (m) { m.userData.hair = style; m.visible = false; }
        }

        // phần phụ gắn vào xương Head (đổi sang toạ độ cục bộ của xương)
        const inv = new THREE.Matrix4().copy(head.matrixWorld).invert();
        const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
        const addExtra = (style, geo) => {
            geo.applyMatrix4(inv);
            const m = new THREE.Mesh(geo, mat);
            m.name = 'Hair_' + style + '_extra'; m.userData.hair = style; m.visible = false; m.castShadow = true;
            head.add(m);
        };
        // tóc dài: tấm tóc buông sau lưng tới giữa lưng
        const yEnd = ytop - 0.45, N = 9, longSt = [];
        for (let k = 0; k < N; k++) {
            const t = k / (N - 1), y = ytop - 0.04 - t * (ytop - 0.04 - yEnd);
            longSt.push({ x: 0, y, z: zBack + 0.012 - t * 0.030, rx: 0.098 + 0.012 * Math.sin(t * 3) - 0.010 * t * t, rz: 0.055 - 0.022 * t });
        }
        longSt.forEach((q, k) => { const t = k / (N - 1); q.rx *= 1 - 0.40 * t * t * t; });
        addExtra('long', loftGeo(longSt, 16));
        // tóc xù: khối elip phủ đỉnh và hai bên đầu, hàng chân tóc vẫn nằm trên lông mày
        const afroSt = [], NA = 13;
        for (let k = 0; k < NA; k++) {
            const a = -Math.PI / 2 + Math.PI * k / (NA - 1), cy = ytop - 0.005, r = Math.max(0.004, Math.cos(a));
            afroSt.push({ x: 0, y: cy + Math.sin(a) * 0.125, z: zc - 0.025, rx: 0.150 * r, rz: 0.150 * r });
        }
        addExtra('afro', loftGeo(afroSt, 20));
        // đuôi ngựa: buộc sau gáy trên, đuôi rủ xuống
        const ponySt = [], NP = 10;
        for (let k = 0; k < NP; k++) {
            const t = k / (NP - 1);
            ponySt.push({ x: 0, y: ytop - 0.055 - t * 0.30, z: zBack + 0.01 - 0.09 * Math.sin(t * 1.5) - 0.02 * t, rx: 0.03 * (1 - 0.55 * t) + 0.008, rz: 0.032 * (1 - 0.55 * t) + 0.008 });
        }
        ponySt[0].rx = ponySt[0].rz = 0.018;
        addExtra('ponytail', loftGeo(ponySt, 12));
        // búi tóc: cầu trên đỉnh đầu
        const bunSt = [], NB = 9;
        for (let k = 0; k < NB; k++) {
            const t = k / (NB - 1), r = 0.052 * Math.sin(Math.PI * (0.06 + 0.88 * t));
            bunSt.push({ x: 0, y: ytop + 0.002 + t * 0.10, z: zc - 0.035, rx: r, rz: r });
        }
        addExtra('bun', loftGeo(bunSt, 14));
    }

    function addOutfit(root) {
        let body = null;
        root.traverse(o => { if (o.isSkinnedMesh && /superhero/i.test(o.name)) body = o; });
        if (!body) return;
        root.updateMatrixWorld(true);
        const female = /female/i.test(body.name);
        const TRIM = [0.72, 0.72, 0.74], WHITE = [1, 1, 1];     // viền cổ áo hơi sẫm hơn thân áo
        if (!female) {
            // ÁO THUN NAM: thân |x|<0.215, tay áo tới x=0.36, cổ tròn
            const SLV = 0.36, HEM = 0.97;
            makeGarment(body, 'Outfit_Top',
                (x, y) => { const ax = Math.abs(x); if (y < HEM) return false;
                    return ax < 0.215 ? y < (ax < 0.085 ? 1.49 : 1.58) : (ax < SLV && y > 1.33 && y < 1.58); },
                (x, y) => 0.013 + 0.004 * Math.min(1, Math.max(0, (Math.abs(x) - 0.2) / 0.1)),
                (x, y) => (y > 1.45 && Math.abs(x) < 0.1) ? TRIM : WHITE, 6);
            // QUẦN SHORT NAM: từ eo xuống trên gối ~6 cm
            makeGarment(body, 'Outfit_Bottom',
                (x, y) => y > 0.60 && y < 1.03 && Math.abs(x) < 0.225,
                () => 0.010,
                (x, y) => y > 1.0 ? [0.22, 0.26, 0.40] : [0.10, 0.12, 0.20], 6);
        } else {
            // ÁO CROP NỮ ngắn tay, lộ bụng
            const SLV = 0.27, HEM = 1.10;
            makeGarment(body, 'Outfit_Top',
                (x, y) => { const ax = Math.abs(x); if (y < HEM) return false;
                    return ax < 0.165 ? y < (ax < 0.07 ? 1.45 : 1.53) : (ax < SLV && y > 1.31 && y < 1.53); },
                (x, y) => 0.012 + 0.004 * Math.min(1, Math.max(0, (Math.abs(x) - 0.15) / 0.1)),
                (x, y) => (y > 1.40 && Math.abs(x) < 0.08) ? TRIM : WHITE, 6);
            // LEGGING NỮ dài tới sát giày, ôm sát
            makeGarment(body, 'Outfit_Bottom',
                (x, y) => y > 0.125 && y < 1.07 && Math.abs(x) < 0.235,
                (x, y) => 0.006,
                (x, y) => y > 1.04 ? [0.75, 0.2, 0.42] : [0.14, 0.14, 0.18], 4);
        }
    }

    // Mô hình gốc để chân trần → dựng đôi giày bằng cách đo hình dạng bàn chân thật của cơ thể
    // (bề rộng / độ cao theo từng lát cắt từ gót đến mũi), nới ra ~1.3 cm rồi "loft" thành vỏ giày liền khối.
    // Giày gắn vào xương foot_l / foot_r nên bước cùng chân và được clone cùng mô hình.
    function addShoes(root) {
        let body = null;
        root.traverse(o => { if (o.isSkinnedMesh && /superhero/i.test(o.name)) body = o; });
        if (!body) return;
        root.updateMatrixWorld(true);
        const pos = body.geometry.attributes.position, M = body.matrixWorld;
        const CUT = 0.125;                         // mép cổ giày: cao hơn mắt cá ~4 cm
        const pts = [], v = new THREE.Vector3();
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i).applyMatrix4(M);
            if (v.y < CUT) pts.push(v.x, v.y, v.z);
        }
        const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
        const cUpper = new THREE.Color(0x2f3440), cSole = new THREE.Color(0xe9e6df);

        [1, -1].forEach(sgn => {                    // +x = chân trái của mô hình, -x = chân phải
            const foot = root.getObjectByName(sgn > 0 ? 'foot_l' : 'foot_r');
            if (!foot) return;
            const mine = [];
            for (let k = 0; k < pts.length; k += 3) if (pts[k] * sgn > 0.02) mine.push(pts[k], pts[k + 1], pts[k + 2]);
            if (!mine.length) return;
            let zmin = 1e9, zmax = -1e9, ymin = 1e9;
            for (let k = 0; k < mine.length; k += 3) { zmin = Math.min(zmin, mine[k + 2]); zmax = Math.max(zmax, mine[k + 2]); ymin = Math.min(ymin, mine[k + 1]); }

            // lát cắt theo z: tâm x, nửa rộng, đỉnh y
            const DZ = 0.012, W = 0.014, S = Math.max(8, Math.round((zmax - zmin) / DZ));
            const cx = new Array(S + 1).fill(null), hw = new Array(S + 1).fill(null), top = new Array(S + 1).fill(null);
            for (let s = 0; s <= S; s++) {
                const z = zmin + (zmax - zmin) * s / S;
                let x0 = 1e9, x1 = -1e9, y1 = -1e9;
                for (let k = 0; k < mine.length; k += 3) {
                    if (Math.abs(mine[k + 2] - z) > W) continue;
                    x0 = Math.min(x0, mine[k]); x1 = Math.max(x1, mine[k]); y1 = Math.max(y1, mine[k + 1]);
                }
                if (x1 > x0) { cx[s] = (x0 + x1) / 2; hw[s] = (x1 - x0) / 2; top[s] = y1; }
            }
            const fill = a => {                       // lấp lát trống bằng giá trị gần nhất
                for (let s = 0; s <= S; s++) if (a[s] === null) { let d = 1; while (a[s - d] == null && a[s + d] == null && d < S) d++; a[s] = a[s - d] != null ? a[s - d] : a[s + d]; }
            };
            [cx, hw, top].forEach(fill);
            const smooth = (a, it) => { for (let t = 0; t < it; t++) { const b = a.slice(); for (let s = 1; s < S; s++) b[s] = (a[s - 1] + 2 * a[s] + a[s + 1]) / 4; a = b; } return a; };
            const sx = smooth(cx, 3), sh = smooth(hw, 3), st = smooth(top, 3);

            // các lát: thêm vòng bo tròn ở gót và mũi
            const stations = [];
            const capK = [0.30, 0.62, 0.85, 0.96];
            const addSt = (z, x, h, t, k) => stations.push({ z, x, h: Math.max(0.012, (h + 0.013) * k), t: Math.max(0.03, (t + 0.012)) * (0.55 + 0.45 * k) });
            const zH = zmin - 0.012, zT = zmax + 0.012;
            capK.forEach((k, q) => addSt(zH + (zmin - zH) * (-1) * 0 - 0.012 * (1 - q / 3) * 1.0 + 0.012 * 0, sx[0], sh[0], st[0], k));
            for (let s = 0; s <= S; s++) addSt(zmin + (zmax - zmin) * s / S, sx[s], sh[s], st[s], 1);
            capK.slice().reverse().forEach((k, q) => addSt(zmax + 0.012 * (q + 1) * 0.9, sx[S], sh[S], st[S], k));
            stations[0].z = zmin - 0.045; stations[1].z = zmin - 0.030; stations[2].z = zmin - 0.016; stations[3].z = zmin - 0.006;

            // vỏ giày: mỗi lát là một vòng 18 điểm (hình chữ nhật bo tròn, đáy phẳng)
            const R = 18, bottom = ymin - 0.006, P = [], C = [], idx = [];
            const sp = (c, e) => Math.sign(c) * Math.pow(Math.abs(c), e);
            stations.forEach(st2 => {
                const yTop = Math.min(st2.t, CUT), yc = (yTop + bottom) / 2, hh = (yTop - bottom) / 2;
                for (let r = 0; r < R; r++) {
                    const a = r / R * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
                    const x = st2.x + st2.h * sp(c, 0.55), y = yc + hh * sp(sn, 0.5);
                    P.push(x, y, st2.z);
                    const col = (y < bottom + 0.014) ? cSole : cUpper;
                    C.push(col.r, col.g, col.b);
                }
            });
            const NS = stations.length;
            for (let s = 0; s < NS - 1; s++) for (let r = 0; r < R; r++) {
                const a = s * R + r, b = s * R + (r + 1) % R, c = (s + 1) * R + r, d = (s + 1) * R + (r + 1) % R;
                idx.push(a, b, c, b, d, c);
            }
            [0, NS - 1].forEach(sIdx => {          // bịt kín hai đầu (gót, mũi) bằng quạt tam giác
                const base = P.length / 3, st3 = stations[sIdx], yTop = Math.min(st3.t, CUT);
                P.push(st3.x, (yTop + bottom) / 2, st3.z); C.push(cUpper.r, cUpper.g, cUpper.b);
                for (let r = 0; r < R; r++) {
                    const a = sIdx * R + r, b = sIdx * R + (r + 1) % R;
                    if (sIdx === 0) idx.push(base, b, a); else idx.push(base, a, b);
                }
            });
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
            geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
            geo.setIndex(idx);
            geo.computeVertexNormals();
            const mesh = new THREE.Mesh(geo, mat);
            mesh.name = 'Shoe_' + (sgn > 0 ? 'L' : 'R');
            mesh.castShadow = true;
            mesh.frustumCulled = false;
            root.add(mesh);
            root.updateMatrixWorld(true);
            foot.attach(mesh);
        });
    }

    function prepareHuman(gltf) {
        const root = gltf.scene;
        root.updateMatrixWorld(true);
        const bone = n => root.getObjectByName(n);
        const wpos = o => o.getWorldPosition(new THREE.Vector3());
        const wq = o => o.getWorldQuaternion(new THREE.Quaternion());
        const bindRest = window.HumanAnim ? HumanAnim.captureRest(root) : null;   // tư thế nghỉ gốc (trước khi hạ tay) để retarget animation

        // 1) Hạ hai tay từ chữ T xuống sát thân
        [['upperarm_l', 'lowerarm_l'], ['upperarm_r', 'lowerarm_r']].forEach(([a, b]) => {
            const ub = bone(a), lb = bone(b);
            if (!ub || !lb) return;
            const d = wpos(lb).sub(wpos(ub)).normalize();
            const out = d.x >= 0 ? 0.12 : -0.12;
            const t = new THREE.Vector3(out, -1, 0.02).normalize();
            const dq = new THREE.Quaternion().setFromUnitVectors(d, t);
            const newWorld = dq.multiply(wq(ub));
            const parentQ = wq(ub.parent);
            ub.quaternion.copy(parentQ.invert().multiply(newWorld));
            root.updateMatrixWorld(true);
        });

        // 2) Ghi lại tư thế nghỉ (trong không gian của mô hình) để vung tay chân
        const rest = {};
        HUMAN_BONES.forEach(n => {
            const b = bone(n); if (!b) return;
            const P0 = wq(b.parent);
            rest[n] = { P0, P0inv: P0.clone().invert(), q0: b.quaternion.clone() };
        });

        // 3) Vật liệu: tóc cần cắt theo kênh alpha, không dùng ánh kim
        root.traverse(o => {
            if (!o.isMesh) return;
            o.frustumCulled = false;
            o.castShadow = true;
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            mats.forEach(m => {
                if (m.metalness !== undefined) m.metalness = 0;
                m.side = THREE.DoubleSide;
                // renderer của game xuất màu tuyến tính → không giải mã sRGB, tránh da bị cam/đậm quá
                if (m.map) { m.map.encoding = THREE.LinearEncoding; m.map.needsUpdate = true; }
                m.needsUpdate = true;
            });
        });

        // 3b) Mô hình gốc để chân trần → đeo giày vào xương bàn chân (đi theo chân khi bước)
        addShoes(root);
        addOutfit(root);
        addHair(root);

        // 4) Co giãn về cao ~1.75 m, chân chạm y=0, mặt hướng -Z như game
        const box = new THREE.Box3().setFromObject(root);
        const size = box.getSize(new THREE.Vector3());
        const c = box.getCenter(new THREE.Vector3());
        const k = 1.75 / (size.y || 1.8);
        root.scale.setScalar(k);
        root.position.set(-c.x * k, -box.min.y * k, -c.z * k);
        const wrap = new THREE.Group(); wrap.add(root); wrap.rotation.y = Math.PI;
        const holder = new THREE.Group(); holder.add(wrap);
        holder.userData.rest = rest;
        holder.userData.model = root;
        holder.userData.bindRest = bindRest;
        return holder;
    }

    function loadHumans() {
        if (!THREE.GLTFLoader) return;
        if (window.HumanAnim) HumanAnim.load('models/human/anims.glb');      // thư viện animation (UAL) dùng chung cho nam + nữ
        ['male', 'female'].forEach(g => {
            new THREE.GLTFLoader().load('models/human/' + g + '.gltf?v=' + Date.now(), gltf => {
                humanTemplates[g] = prepareHuman(gltf);
                if (window.HumanAnim && humanTemplates[g].userData.bindRest) {
                    const T = humanTemplates[g];
                    HumanAnim.registerTemplate(g, T, T.userData.model, T.userData.bindRest);
                }
                console.log('[models] đã nạp người', g);
                refreshAvatarBodies();
            }, undefined, e => console.warn('[models] không nạp được người', g, e));
        });
    }

    // Màu da: nhân với texture da gốc (trung bình ≈ RGB 156,109,78) để ra tông da mong muốn
    const SKIN_TINT = {
        light:  [1.50, 1.69, 1.94],   // sáng   ≈ #eab897
        yellow: [1.39, 1.51, 1.53],   // vàng   ≈ #d9a577
        brown:  [0.78, 0.68, 0.59],   // nâu    ≈ #7a4a2e
        dark:   [0.47, 0.40, 0.36]    // nâu đậm ≈ #4a2c1c
    };

    function makeAvatarBody(gender, color, hairStyle, hairColor, skin) {
        // Mẫu nữ có thể nạp CHẬM hơn mẫu nam: lúc đó tạm dùng mẫu nam, và ghi lại mẫu đã dùng (tplGender)
        // để refreshAvatarBodies() đổi sang mẫu nữ ngay khi nó nạp xong.
        const tplKey = humanTemplates[gender] ? gender : (humanTemplates.male ? 'male' : (humanTemplates.female ? 'female' : null));
        const tpl = tplKey && humanTemplates[tplKey];
        if (!tpl) return makeHumanoid(color);        // chưa nạp xong → dùng người khối tạm
        const holder = new THREE.Group();
        const wrap = tpl.children[0];
        const w2 = new THREE.Group(); w2.rotation.copy(wrap.rotation);
        const model = cloneSkinned(wrap.children[0]);
        model.scale.copy(wrap.children[0].scale); model.position.copy(wrap.children[0].position);
        w2.add(model); holder.add(w2);
        const bones = {};
        HUMAN_BONES.forEach(n => { bones[n] = model.getObjectByName(n); });
        // kiểu tóc + màu tóc người chơi chọn (mặc định: ngắn nếu nam, dài nếu nữ)
        const hs = hairStyle || (tplKey === 'female' ? 'long' : 'short');
        model.traverse(o => {
            if (!o.userData || !o.userData.hair) return;
            o.visible = (o.userData.hair === hs);
            if (o.visible) {
                o.material = o.material.clone();
                o.material.color.set(hairColor || '#2b1b12');
            }
        });
        // màu da: chỉ nhuộm lưới cơ thể (mặt, tay, chân…), không đụng tới mắt / tóc / áo quần
        const tint = SKIN_TINT[skin];
        if (tint) {
            model.traverse(o => {
                if (!o.isSkinnedMesh || !o.material) return;
                if (/superhero/i.test(o.name) || /superhero/i.test(o.material.name || '')) {
                    o.material = o.material.clone();
                    o.material.color.setRGB(tint[0], tint[1], tint[2]);
                }
            });
        }
        // áo mang màu người chơi chọn
        model.traverse(o => {
            if (o.isSkinnedMesh && o.name === 'Outfit_Top') {
                o.material = o.material.clone();
                o.material.color.set(color || 0x38bdf8);
            }
        });
        const fingers = [];     // ngón tay: nhớ dáng gốc (xoè tự nhiên) để mở bàn tay khi thò đầu ra cửa sổ
        model.traverse(o => { if (o.isBone && /^(thumb|index|middle|ring|pinky)_0[1-3]_[lr]$/.test(o.name)) fingers.push({ b: o, q0: o.quaternion.clone(), name: o.name }); });
        holder.userData.rig = { human: true, bones, rest: tpl.userData.rest, tplGender: tplKey, model, fingers };
        holder.userData.gender = gender;
        return holder;
    }

    const _qa = new THREE.Quaternion(), _ax = new THREE.Vector3(1, 0, 0);
    function swingBone(rig, name, angle) {
        const b = rig.bones[name], r = rig.rest[name];
        if (!b || !r) return;
        _qa.setFromAxisAngle(_ax, angle);
        // quay quanh trục ngang của cơ thể (không gian mô hình), cộng dồn qua chuỗi xương
        b.quaternion.copy(r.P0inv).multiply(_qa).multiply(r.P0).multiply(r.q0);
    }

    // phase = pha bước (radian), amp = 0..0.8 (mức đi), run = 0..1 (mức chạy)
    function animateRig(rig, phase, amp, run, cr) {
        if (!rig) return;
        run = run || 0; cr = cr || 0;
        if (!rig.human) {                                   // người khối dựng bằng code
            const sw = Math.sin(phase) * amp;
            rig.legL.rotation.x = sw;  rig.legR.rotation.x = -sw;
            rig.armL.rotation.x = -sw; rig.armR.rotation.x = sw;
            return;
        }
        const a = Math.min(1, amp / 0.8);                   // 0 = đứng yên, 1 = đi hết cỡ
        const s = Math.sin(phase), c = Math.cos(phase);
        const hip = (0.40 + 0.25 * run) * a;                // biên độ vung đùi (rad) — đi bộ ~23°, chạy ~37°
        const kneeMax = (0.10 + 0.60 * a) + 0.55 * run * a; // gập gối tối đa (rad) — đi bộ ~40°, chạy ~75°
        const arm = (0.30 + 0.30 * run) * a;                // biên độ vung tay trên
        // góc âm = đưa ra trước (mặt người hướng +Z trong không gian mô hình)
        const wk = 1 - 0.6 * cr;                            // cúi: bước nhỏ lại
        swingBone(rig, 'thigh_l', -s * hip * wk - 1.25 * cr);
        swingBone(rig, 'thigh_r', s * hip * wk - 1.25 * cr);
        // gối gập mạnh ở pha đưa chân về phía trước (đạo hàm góc đùi > 0), duỗi khi chạm đất
        swingBone(rig, 'calf_l', a * kneeMax * Math.max(0, c) * wk + 2.0 * cr);
        swingBone(rig, 'calf_r', a * kneeMax * Math.max(0, -c) * wk + 2.0 * cr);
        // cúi: lưng nghiêng về trước (dương = ngả ra trước với xương sống hướng lên)
        swingBone(rig, 'spine_01', 0.17 * cr); swingBone(rig, 'spine_02', 0.17 * cr); swingBone(rig, 'spine_03', 0.17 * cr);
        swingBone(rig, 'upperarm_l', s * arm);
        swingBone(rig, 'upperarm_r', -s * arm);
        // khuỷu tay gập nhiều hơn khi tay đưa ra trước và khi chạy
        const elbow = (0.12 + 0.18 * a + 0.70 * run * a);
        swingBone(rig, 'lowerarm_l', -(elbow + 0.18 * a * Math.max(0, -s)));
        swingBone(rig, 'lowerarm_r', -(elbow + 0.18 * a * Math.max(0, s)));
    }

    // Hoạt họa bằng thư viện animation (UAL). Trả về true nếu animation đã điều khiển nhân vật;
    // false (chưa nạp xong / ngồi bệt trên giường) → dùng tư thế vung tay chân bằng code như cũ.
    function driveRig(rig, dt, c) {
        if (!rig || !rig.human || !window.HumanAnim) return false;
        HumanAnim.ensure(rig);
        if (!rig.anim) return false;
        return HumanAnim.drive(rig, Math.min(dt, 0.1), c);
    }

    // Khi mô hình thật nạp xong, thay người khối của mọi người đang có mặt
    function refreshAvatarBodies() {
        // cần dựng lại nếu: còn là người khối, HOẶC đang dùng tạm mẫu nam trong khi người chơi chọn nữ mà mẫu nữ đã nạp xong
        const stale = (rig, want) => !(rig && rig.human) || (rig.tplGender !== want && !!humanTemplates[want]);
        for (const id in remotePlayers) {
            const rp = remotePlayers[id];
            if (rp.body && !stale(rp.body.userData.rig, rp.gender)) continue;
            rp.group.remove(rp.body);
            rp.body = makeAvatarBody(rp.gender, rp.color, rp.hair, rp.hairColor, rp.skin);
            rp.group.add(rp.body);
            rp.rig = rp.body.userData.rig || null;
        }
        if (localAvatar && stale(localRig, myGender)) {
            while (localAvatar.children.length) localAvatar.remove(localAvatar.children[0]);
            if (IS_CAMPUS) localAvatar.add(makePin(myColor));
            const b = makeAvatarBody(myGender, myColor, myHair, myHairColor, mySkin);
            localAvatar.add(b);
            localRig = b.userData.rig || null;
        }
    }

    function spawnRemotePlayer(p) {
        if (remotePlayers[p.id]) return;

        const group = new THREE.Group();
        let body;
        body = makeAvatarBody(p.gender, p.color, p.hair, p.hairColor, p.skin);
        group.add(body);

        if (IS_CAMPUS) group.add(makePin(p.color));
        const tagTex = createNameTagTexture(p.name, p.color);
        const tagSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tagTex }));
        tagSprite.position.set(0, 2.15, 0);
        tagSprite.scale.set(2.2, 0.55, 1);
        group.add(tagSprite);

        const feetY = (p.y || 0) - EYE_H;        // server gửi độ cao MẮT → trừ đi để chân chạm sàn
        group.position.set(p.x, feetY, p.z);
        scene.add(group);

        remotePlayers[p.id] = {
            id: p.id,
            name: p.name,
            color: p.color,
            room: p.room || "Cabin",
            gender: p.gender || 'male',
            state: (typeof p.state === 'string' && p.state.indexOf('lie') === 0) ? 'lie' : p.state,
            lieStyle: (p.state === 'lie:head') ? 1 : 0,
            vehId: (p.veh_id !== undefined && p.veh_id !== null) ? p.veh_id : null,
            hair: p.hair, hairColor: p.hairColor, skin: p.skin,
            group: group,
            body: body,
            rig: body.userData.rig || null,
            walkPhase: 0,
            targetPos: new THREE.Vector3(p.x, feetY, p.z),
            targetYaw: p.yaw || 0
        };
    }

    function updatePlayerListUI() {
        const container = document.getElementById('player-list-container');
        if (!container) return;
        container.innerHTML = '';

        const myDiv = document.createElement('div');
        myDiv.className = 'player-item';
        myDiv.innerHTML = `
            <div class="player-color-badge" style="background:${myColor}"></div>
            <div class="player-name">${myName} (Bạn)</div>
            <div class="player-room">${getCurrentRoomName()}</div>
        `;
        container.appendChild(myDiv);

        let totalCount = 1;
        for (let cid in remotePlayers) {
            totalCount++;
            const rp = remotePlayers[cid];
            const div = document.createElement('div');
            div.className = 'player-item';
            div.innerHTML = `
                <div class="player-color-badge" style="background:${rp.color}"></div>
                <div class="player-name">${rp.name}</div>
                <div class="player-room">${rp.room}</div>
            `;
            container.appendChild(div);
        }

        document.getElementById('lan-count-text').innerText = `Mạng LAN: ${totalCount} Người Trong Nhà`;
    }

    function showChatBounce(playerObj) {
        if (playerObj.group) {
            playerObj.group.position.y += 0.3;
            setTimeout(() => { playerObj.group.position.y -= 0.3; }, 250);
        }
    }

    // -------------------------------------------------------------
    // 3. CHAT & ACTIONS
    // -------------------------------------------------------------
    window.sendChatMessage = function () {
        const input = document.getElementById('chat-input');
        const text = input.value.trim();
        if (!text || !ws || ws.readyState !== WebSocket.OPEN) return;

        ws.send(JSON.stringify({
            type: "chat",
            text: text
        }));
        input.value = '';
    };

    document.getElementById('chat-input').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) sendChatMessage();   // đang gõ dấu tiếng Việt (IME) thì Enter chưa gửi
    });

    // -------------------------------------------------------------
    // NHÂN VẬT NÓI: đọc tin nhắn thành tiếng (Web Speech API) + hoạt ảnh nói chuyện
    //   talker.talkN > 0  → đang nói (game.js dùng để phát clip Idle_Talking_Loop khi đứng yên)
    // -------------------------------------------------------------
    const localTalker = { talkN: 0 };
    const TALK_CLIP = 'Idle_Talking_Loop';
    let voiceOn = true;
    try { voiceOn = localStorage.getItem('b747_voice') !== 'off'; } catch (e) { }
    const hasTTS = typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
    let viVoices = [];
    function loadVoices() {
        if (!hasTTS) return;
        const all = speechSynthesis.getVoices() || [];
        viVoices = all.filter(v => /^vi/i.test(v.lang));
    }
    if (hasTTS) { loadVoices(); speechSynthesis.addEventListener && speechSynthesis.addEventListener('voiceschanged', loadVoices); }

    // Phân loại giọng theo tên (Windows: "Microsoft NamMinh" = nam, "Microsoft HoaiMy"/"An" = nữ; Google Tiếng Việt = nữ...)
    function voiceGender(v) {
        const n = v.name.toLowerCase();
        if (/female|woman|hoai|my\b|mai|linh|huong|lan\b|thu\b|\ban\b|google|nữ/.test(n)) return 'female';
        if (/\bmale\b|\bman\b|nam|minh|david|nam\b|nam/.test(n)) return 'male';
        return null;
    }
    // Chọn giọng đúng giới; trả về { voice, match } (match=false nếu máy không có giọng đúng giới → sẽ chỉnh cao độ bù)
    function pickVoice(gender) {
        if (!viVoices.length) return { voice: null, match: false };
        const same = viVoices.find(v => voiceGender(v) === gender);
        if (same) return { voice: same, match: true };
        const unk = viVoices.find(v => !voiceGender(v));
        return { voice: unk || viVoices[0], match: false };
    }

    function startTalk(talker) { talker.talkN = (talker.talkN || 0) + 1; }
    function stopTalk(talker) { talker.talkN = Math.max(0, (talker.talkN || 0) - 1); }

    function characterSpeak(talker, text, gender, dist) {
        text = String(text || '').replace(/https?:\/\/\S+/g, ' đường dẫn ').trim();
        if (!text) return;
        const estMs = Math.min(12000, 900 + text.length * 75);
        // Không có giọng đọc / đã tắt tiếng: vẫn mấp máy nói theo độ dài câu
        if (!hasTTS || !voiceOn) {
            startTalk(talker);
            setTimeout(() => stopTalk(talker), estMs);
            return;
        }
        const vol = Math.max(0.2, Math.min(1, 1 - (dist - 5) / 35));        // xa thì nhỏ dần
        if (speechSynthesis.pending && speechSynthesis.speaking && talkQueueLen() > 4) speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'vi-VN';
        const pk = pickVoice(gender);
        if (pk.voice) { u.voice = pk.voice; u.lang = pk.voice.lang; }
        // đúng giọng giới tính → gần như giữ nguyên; không có thì hạ (nam) / nâng (nữ) cao độ mạnh để nghe đúng giới
        const seed = ((talker.name || 'me') + '').split('').reduce((a, c) => a + c.charCodeAt(0), 0) % 5;
        const jitter = (seed - 2) * 0.03;
        u.pitch = pk.match ? 1 + jitter : (gender === 'female' ? 1.45 : 0.55) + jitter;
        u.rate = 1.0;
        u.volume = vol;
        let began = false, done = false;
        const fin = () => { if (done) return; done = true; if (began) stopTalk(talker); };
        u.onstart = () => { if (done) return; began = true; startTalk(talker); };
        u.onend = fin; u.onerror = fin;
        pendingTalk++;
        const dec = () => { pendingTalk = Math.max(0, pendingTalk - 1); };
        const prevEnd = u.onend, prevErr = u.onerror;
        u.onend = () => { dec(); prevEnd(); }; u.onerror = () => { dec(); prevErr(); };
        speechSynthesis.speak(u);
    }
    let pendingTalk = 0;
    function talkQueueLen() { return pendingTalk; }

    window.toggleVoice = function () {
        voiceOn = !voiceOn;
        try { localStorage.setItem('b747_voice', voiceOn ? 'on' : 'off'); } catch (e) { }
        if (!voiceOn && hasTTS) { speechSynthesis.cancel(); pendingTalk = 0; }
        const b = document.getElementById('voice-btn');
        if (b) { b.textContent = voiceOn ? '🔊' : '🔇'; b.title = voiceOn ? 'Đang đọc tin nhắn thành tiếng (bấm để tắt)' : 'Đã tắt đọc tin nhắn (bấm để bật)'; }
    };
    (function initVoiceBtn() { const b = document.getElementById('voice-btn'); if (b) { b.textContent = voiceOn ? '🔊' : '🔇'; } })();

    function addChatMessage(author, color, text, time) {
        const msgBox = document.getElementById('chat-messages');
        const div = document.createElement('div');
        div.className = 'chat-msg';
        const tStr = time || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        div.innerHTML = `<span class="chat-time">${tStr}</span><span class="chat-author" style="color:${color}">${author}:</span> ${escapeHTML(text)}`;
        msgBox.appendChild(div);
        msgBox.scrollTop = msgBox.scrollHeight;
    }

    function escapeHTML(str) {
        return str.replace(/[&<>'"]/g, tag => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[tag] || tag));
    }

    window.sendWorldAction = function (action) {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify({
            type: "world_action",
            action: action
        }));
    };

    // -------------------------------------------------------------
    // 4. THREE.JS 3D WORLD BUILDER & REAL BOEING 747 MESH
    // -------------------------------------------------------------
    function init3D() {
        scene = new THREE.Scene();
        scene.background = new THREE.Color(0xb8d6ee);
        scene.fog = new THREE.FogExp2(0xb8d6ee, 0.0009);   // sương nhẹ: núi/đồi xa mờ dần như thật

        camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 4000);
        camera.position.set(48, 25, 48);

        renderer = new THREE.WebGLRenderer({ antialias: true });
        renderer.localClippingEnabled = true;          // để khoét lỗ cửa trên thân máy bay
        renderer.setSize(window.innerWidth, window.innerHeight);
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        container.appendChild(renderer.domElement);

        orbitControls = new THREE.OrbitControls(camera, renderer.domElement);
        orbitControls.enableDamping = true;
        orbitControls.dampingFactor = 0.05;
        orbitControls.maxPolarAngle = Math.PI / 2 - 0.02;
        orbitControls.target.set(0, 7.0, 0);
        orbitControls.minDistance = 4;
        orbitControls.maxDistance = 420;

        // Lighting
        ambientLight = new THREE.AmbientLight(0xffffff, 0.7);
        scene.add(ambientLight);

        dirLight = new THREE.DirectionalLight(0xfff7e6, 1.25);
        dirLight.position.set(60, 90, 40);
        dirLight.castShadow = true;
        const shSize = (renderer.capabilities.maxTextureSize >= 4096 && !LOW_END) ? 4096 : 2048;
        dirLight.shadow.mapSize.width = shSize;
        dirLight.shadow.mapSize.height = shSize;
        // Vùng đổ bóng mặc định chỉ ±5m nên trước đây gần như không có bóng: mở rộng để phủ cả biệt thự
        const shc = dirLight.shadow.camera;
        shc.left = -85; shc.right = 85; shc.top = 85; shc.bottom = -85; shc.near = 10; shc.far = 320;
        dirLight.shadow.bias = -0.0004;
        dirLight.shadow.normalBias = 0.05;
        scene.add(dirLight);

        hemiLight = new THREE.HemisphereLight(0xffffff, 0x3d7039, 0.55);
        scene.add(hemiLight);

        // Mỗi bước được bọc try/catch: một bước lỗi không làm mất cả cảnh
        if (IS_CAMPUS) {
            safeStep('màn chơi', loadCampusLevel);
            safeStep('nhân vật', loadHumans);
        } else {
            safeStep('môi trường', buildEnvironment);
            safeStep('mô hình Boeing 747', loadRealBoeing747);
            safeStep('nội thất cabin', buildCabinInterior);
            safeStep('động vật', buildEE2Animals);
            safeStep('mô hình tuỳ chỉnh (models/*.glb)', loadCustomModels);
        }
        setupLevelUI();

        window.addEventListener('resize', onWindowResize);
        window.addEventListener('orientationchange', () => { setTimeout(onWindowResize, 150); setTimeout(onWindowResize, 500); });
        setupControls();

        animate();
    }

    // -------------------------------------------------------------
    // MÔ HÌNH TUỲ CHỈNH: đặt file vào thư mục models/ để thay hình dựng sẵn
    //   models/human.glb  → người chơi (cao ~1.75 m)
    //   models/deer.glb   → hươu (cao ~1.5 m)
    //   models/tree.glb   → cây (cao ~7 m)
    // Mô hình nên là mesh tĩnh (không xương). Hướng mặt mặc định của glTF là +Z.
    // -------------------------------------------------------------
    function loadGLB(name, targetH, onReady) {
        if (!THREE.GLTFLoader) return;
        const url = 'models/' + name + '.glb';
        fetch(url, { method: 'HEAD' }).then(r => {
            if (!r.ok) return;
            new THREE.GLTFLoader().load(url + '?v=' + Date.now(), gltf => {
                const root = gltf.scene;
                const box = new THREE.Box3().setFromObject(root);
                const size = box.getSize(new THREE.Vector3());
                const c = box.getCenter(new THREE.Vector3());
                const k = targetH / (size.y || 1);
                root.scale.setScalar(k);
                root.position.set(-c.x * k, -box.min.y * k, -c.z * k);   // chân chạm y = 0, giữa tại gốc
                root.traverse(o => { if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; } });
                const wrap = new THREE.Group();
                wrap.add(root);
                wrap.rotation.y = Math.PI;                              // game dùng mặt về -Z
                const holder = new THREE.Group(); holder.add(wrap);
                onReady(holder);
                console.log('[models] đã nạp', name);
            }, undefined, e => console.warn('[models] lỗi nạp', name, e));
        }).catch(() => {});
    }

    function loadCustomModels() {
        loadHumans();
        loadAnimalModels();
        loadGLB('human', 1.75, tpl => { customHumanTemplate = tpl; });
        loadGLB('deer', 1.5, tpl => {
            customDeerTemplate = tpl;
            animals.forEach(a => { a.holder.remove(a.model); a.model = tpl.clone(true); a.rig = null; a.holder.add(a.model); });
        });
        loadGLB('tree', 7, tpl => {
            // Thay rừng dựng sẵn bằng tree.glb cho ~600 cây gần nhà nhất (xa hơn để trống để giữ hiệu năng)
            sceneryGroup.children.forEach(o => { if (o.userData && o.userData.isForest) o.visible = false; });
            treeSpots.slice().sort((p, q) => Math.hypot(p.x, p.z) - Math.hypot(q.x, q.z)).slice(0, 600).forEach(t => {
                const m = tpl.clone(true);
                m.position.set(t.x, t.y, t.z); m.scale.setScalar(t.sc); m.rotation.y = t.ry;
                sceneryGroup.add(m);
            });
        });
    }

    // ---------- Màn chơi dựng từ OpenStreetMap ----------
    function setupLevelUI() {
        const nameOf = {};
        const refresh = list => {
            list.forEach(l => nameOf[l.id] = l.name);
            const el = document.getElementById('level-current'); if (el) el.textContent = nameOf[LEVEL_ID] || LEVEL_ID;
            if (IS_CAMPUS && nameOf[LEVEL_ID]) {                  // tên màn lấy từ levels.json (hợp với mọi địa điểm)
                const nm = nameOf[LEVEL_ID].replace(/^\S+\s/, '');
                document.title = nm + ' - Mạng LAN Multiplayer';
                const h2 = document.querySelector('#modal-join h2'); if (h2) h2.textContent = nameOf[LEVEL_ID];
                const h1 = document.querySelector('#top-bar h1'); if (h1) h1.textContent = nm + ' (Mạng LAN)';
            }
        };
        fetch('/api/levels').then(r => r.json()).then(list => { window._levelList = list; refresh(list); }).catch(() => {});
        if (IS_CAMPUS) {
            const p = document.querySelector('#top-bar .title p'); if (p) p.textContent = 'Bản đồ dựng từ dữ liệu OpenStreetMap';
            document.body.classList.add('level-campus');
            const hide = ['toggleXray', 'cycleLivery', 'toggle_night', 'toggle_bbq', 'cockpit_alarm', 'toggle_door', 'togglePosture', 'toggleLieStyle', 'teleportPlayer'];
            document.querySelectorAll('#toolbar .tool-btn').forEach(b => {
                const oc = b.getAttribute('onclick') || '';
                if (hide.some(k => oc.indexOf(k) >= 0)) b.style.display = 'none';
            });
            document.querySelectorAll('#touch-ui button[data-key="KeyB"], #touch-ui button[data-key="KeyN"]').forEach(b => b.style.display = 'none');   // nút cảm ứng chỉ dùng cho nhà 747
            const ke = document.querySelector('#touch-ui button[data-key="KeyE"] small');
            if (ke) ke.textContent = 'Xe';
            document.querySelectorAll('#toolbar .section-label').forEach(l => {
                if (/Tương Tác Thế Giới|Tư Thế|Dịch Chuyển/.test(l.textContent)) l.style.display = 'none';
            });
        }
    }
    window.openLevelMenu = function () {
        let ov = document.getElementById('level-menu');
        if (!ov) {
            ov = document.createElement('div'); ov.id = 'level-menu';
            ov.onclick = e => { if (e.target === ov) ov.style.display = 'none'; };
            document.body.appendChild(ov);
        }
        const list = window._levelList || [{ id: 'b747', name: '✈️ Biệt thự Boeing 747' }];
        ov.innerHTML = '<div class="glass level-card"><h3>🗺️ Chọn màn chơi</h3></div>';
        const card = ov.firstChild;
        list.forEach(l => {
            const b = document.createElement('button');
            b.className = 'tool-btn' + (l.id === LEVEL_ID ? ' active' : '');
            b.textContent = l.name + (l.id === LEVEL_ID ? '  (đang chơi)' : (l.ready === false ? '  — tải dữ liệu lần đầu' : ''));
            b.onclick = () => { if (l.id !== LEVEL_ID) location.href = location.pathname + (l.id === 'b747' ? '' : '?level=' + encodeURIComponent(l.id)); else ov.style.display = 'none'; };
            card.appendChild(b);
        });
        // ---- Tạo màn mới từ tên địa điểm ----
        const box = document.createElement('div'); box.className = 'level-new';
        box.innerHTML = '<div class="level-new-title">➕ Tạo màn mới: gõ tên địa điểm</div>' +
            '<input type="text" id="level-q" placeholder="Ví dụ: Hồ Gươm, Hà Nội · Chợ Bến Thành · Eiffel Tower Paris" maxlength="120">' +
            '<div class="level-new-row"><select id="level-r"><option value="500">Bán kính 500 m (nhẹ)</option><option value="1000" selected>Bán kính 1 km</option><option value="1500">Bán kính 1,5 km (nặng)</option></select>' +
            '<button class="tool-btn" id="level-go">Tải & tạo bản đồ</button></div><div id="level-status"></div>';
        card.appendChild(box);
        const qEl = box.querySelector('#level-q'), st = box.querySelector('#level-status'), go = box.querySelector('#level-go');
        const run = () => {
            const q = qEl.value.trim(); if (q.length < 3) { st.textContent = 'Hãy gõ tên địa điểm (ít nhất 3 ký tự).'; return; }
            go.disabled = qEl.disabled = true;
            st.textContent = '⏳ Đang tìm địa điểm và tải dữ liệu OpenStreetMap… (có thể mất 1–2 phút, đừng đóng trang)';
            fetch('/api/newlevel?q=' + encodeURIComponent(q) + '&radius=' + box.querySelector('#level-r').value)
                .then(r => r.json().then(j => { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }))
                .then(j => { st.textContent = '✅ Xong: ' + j.name + ' — đang vào màn…'; location.href = location.pathname + '?level=' + encodeURIComponent(j.id); })
                .catch(e => { st.textContent = '❌ ' + e.message; go.disabled = qEl.disabled = false; });
        };
        go.onclick = run;
        qEl.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) run(); e.stopPropagation(); });
        qEl.addEventListener('keyup', e => e.stopPropagation());
        const note = document.createElement('div'); note.className = 'level-note';
        note.textContent = 'Mỗi màn là một phòng chơi riêng: chỉ thấy và chat được với người cùng màn.';
        card.appendChild(note);
        ov.style.display = 'flex';
    };

    function loadCampusLevel() {
        const el = document.getElementById('boot-status');
        const say = (t, err) => { if (el) { el.textContent = t; el.className = err ? 'error' : ''; } };
        say('⏳ Đang tải bản đồ…');
        setTimeout(() => { if (el && el.textContent.indexOf('⏳') === 0) say('⏳ Đang tải dữ liệu bản đồ… (màn mới: server đang lấy từ OpenStreetMap, có thể mất 1–2 phút)'); }, 4000);
        ambientLight.intensity = 0.42; dirLight.intensity = 0.75; hemiLight.intensity = 0.38;
        scene.add(dirLight.target);
        fetch('/api/level/' + encodeURIComponent(LEVEL_ID) + (/[?&]refresh=1/.test(location.search) ? '?refresh=1' : '')).then(r => r.json().then(j => { if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j; }))
            .then(data => {
                campus = CampusLevel.build(scene, data, { dirLight });
                try { if (window.Vehicles) Vehicles.init(scene, campus, data); } catch (e) { console.warn('[vehicles]', e); }      // xe cộ (models/vehicles/*.glb)
                loadStreetNames(); setInterval(loadStreetNames, 20000);     // tên đường do người chơi đặt (dùng chung cả LAN)
                Collision.setLevelBlocker((x, z) => (!swimNow && campus.inLake(x, z)) || campus.heightAt(x, z, swimming) > jumpH + 0.05 || (window.Vehicles && Vehicles.heightAt(x, z, drivingVehId) > jumpH + 0.05));   // vật cản thấp hơn độ cao chân (đang nhảy) thì bước / nhảy qua được
                orbitControls.maxDistance = 2200; orbitControls.minDistance = 8;
                const sp = campus.spawn;
                if (isWalkMode) spawnInCampus();
                else { camera.position.set(sp.x + 90, 80, sp.z + 120); orbitControls.target.set(sp.x, 0, sp.z); }
                console.log('[campus]', campus.stats);
                say('✅ Đã dựng ' + campus.stats.buildings + ' toà nhà, ' + campus.stats.roads + ' đoạn đường, ' + campus.stats.trees + ' cây, ' + (campus.stats.bridges || 0) + ' cầu');
                if (el) setTimeout(() => el.classList.add('hidden'), 4000);
            })
            .catch(e => { console.error(e); say('❌ Không tải được màn chơi: ' + e.message, true); });
    }

    function spawnInCampus() {
        const sp = campus ? campus.spawn : { x: 0, z: 0, yaw: 0 };
        walkLevel = 'ground';
        let u = sp;
        if (campus) {
            u = Collision.unstick(sp.x, sp.z, 'ground');
            if (campus.inLake(u.x, u.z)) {           // điểm xuất phát nằm giữa hồ → đưa vào bờ gần nhất (vẫn có thể bấm Bơi để xuống nước)
                let found = null;
                for (let r = 3; r <= 500 && !found; r += 3) {
                    for (let k = 0; k < 32; k++) {
                        const a = k / 32 * Math.PI * 2, tx = sp.x + Math.cos(a) * r, tz = sp.z + Math.sin(a) * r;
                        if (!campus.inWater(tx, tz) && !campus.blocked(tx, tz)) { found = { x: tx, z: tz, a }; break; }
                    }
                }
                if (found) { u = { x: found.x, z: found.z }; sp.yaw = Math.atan2(-(sp.x - found.x), -(sp.z - found.z)); }   // quay mặt ra hồ
            }
        }
        playerEye.set(u.x, EYE_H, u.z);
        swimAmt = 0; swimming = false;
        camera.position.copy(playerEye);
        velocity.set(0, 0, 0);
        euler.set(0, sp.yaw || 0, 0);
        bodyYaw = euler.y;
        camera.quaternion.setFromEuler(euler);
        camDistCur = 3.4;
    }

    function bootMsg(text, isError) {
        const el = document.getElementById('boot-status');
        if (!el) return;
        el.textContent = text;
        el.className = isError ? 'error' : '';
        if (!isError) setTimeout(() => { if (el.textContent === text) el.classList.add('hidden'); }, 3000);
    }

    function safeStep(label, fn) {
        try { fn(); }
        catch (e) {
            console.error('[Lỗi] ' + label + ':', e);
            bootMsg('❌ Lỗi khi dựng ' + label + ': ' + e.message + ' (nhấn F12 xem Console)', true);
        }
    }

    // =============================================================
    // 4b. THIÊN NHIÊN & CẢNH QUAN XUNG QUANH BIỆT THỰ
    //     (bầu trời + mây, núi xa, địa hình đồi, hồ nước, rừng, cỏ, hoa,
    //      đường sỏi, đèn vườn, lửa trại, động vật, chu kỳ ngày/đêm mượt)
    //     Mọi thứ dựng bằng code (không cần tải thêm file) và dùng bộ sinh
    //     số ngẫu nhiên cố định nên tất cả người chơi LAN thấy cùng một cảnh.
    // =============================================================
    const LOW_END = /Android|iPhone|iPad|Mobi/i.test((typeof navigator !== 'undefined' && navigator.userAgent) || '');
    const SC_K = 0.52;                              // bù ánh sáng: ambient + mặt trời + hemisphere ≈ 2x
    const WATER_Y = -0.35;
    const LAKE_C = { x: 45, z: -25 };
    const CAMP_C = { x: 22, z: 28 };
    const SUN_DIR = new THREE.Vector3(60, 90, 40).normalize();
    const MOON_DIR = new THREE.Vector3(-0.45, 0.62, -0.5).normalize();

    let skyGroup, skyUniforms, skyStars, skyScene, cubeRT, cubeCam;
    let mountainMats = [], waterNormalMap, hemiLight;
    let dayMix = 0, dayTarget = 0, envDirty = true, envTimer = 0;
    let lampMats = [], lampHalos = [];
    let fireflies = null, fireflyBase = null;
    let birds = [], ducks = [], deerList = [];
    let flameMeshes = [], smokeSprites = [], campGlow = null, embers = null, emberData = null;
    let pathSamples = [];
    const treeSpots = [];                         // {x,y,z,sc,ry,type}: dùng cho va chạm + thay bằng tree.glb

    // ---------- tiện ích toán / nhiễu ----------
    const lerp = (a, b, t) => a + (b - a) * t;
    const clamp01 = x => Math.min(1, Math.max(0, x));
    function sstep(e0, e1, x) { const t = clamp01((x - e0) / (e1 - e0)); return t * t * (3 - 2 * t); }
    function mulberry32(a) {
        return function () {
            a |= 0; a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }
    function hash2(ix, iz) {
        let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263);
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    }
    function vnoise(x, z) {
        const ix = Math.floor(x), iz = Math.floor(z);
        const fx = x - ix, fz = z - iz;
        const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
        const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
        return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    }
    function fbm(x, z, oct) {
        let s = 0, a = 0.5, f = 1;
        for (let i = 0; i < (oct || 4); i++) { s += a * vnoise(x * f, z * f); f *= 2.03; a *= 0.5; }
        return s;
    }
    // nhiễu lặp tuần hoàn (để làm texture lát gạch không thấy mối nối)
    function pnoise(x, y, p) {
        const ix = Math.floor(x), iy = Math.floor(y);
        const fx = x - ix, fy = y - iy;
        const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
        const m = (n) => ((n % p) + p) % p;
        const a = hash2(m(ix), m(iy)), b = hash2(m(ix + 1), m(iy)), c = hash2(m(ix), m(iy + 1)), d = hash2(m(ix + 1), m(iy + 1));
        return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
    }

    // ---------- địa hình ----------
    function lakeDist(x, z) {
        const d = Math.hypot(x - LAKE_C.x, z - LAKE_C.z);
        return d + (fbm(x * 0.045 + 9, z * 0.045 + 4, 2) - 0.5) * 10;     // bờ hồ không tròn đều
    }
    function terrainH(x, z) {
        const r = Math.hypot(x, z);
        let h = 0;
        // khu biệt thự (r < 30) phẳng tuyệt đối; xa dần thì nhấp nhô nhẹ
        let g = (fbm(x * 0.025 + 11, z * 0.025 + 7, 3) - 0.5) * 1.6 * sstep(30, 80, r);
        if (g < -0.15) g = -0.15 + (g + 0.15) * 0.1;                        // không tạo vũng nước ngoài hồ
        h += g;
        // đồi bao quanh thung lũng
        const hm = Math.pow(sstep(100, 330, r), 1.5);
        h += hm * (fbm(x * 0.0035 + 3, z * 0.0035 + 9, 4) * 72);
        // lòng hồ
        h -= 1.7 * sstep(33, 14, lakeDist(x, z));
        return h;
    }
    // Mặt trên của các bệ nổi (sàn gỗ sân BBQ, sân đá chân cầu thang, bồn cây quanh trụ) — chân phải đứng trên mặt bệ,
    // không thì bàn chân/cẳng chân bị lún vào bệ. Số liệu khớp với buildGroundPatio / buildVillaGrounds.
    function padH(x, z) {
        let h = 0;
        if (x > 8 - 0.3 && x < 19 + 0.3 && z > 12 - 0.3 && z < 20 + 0.3) h = 0.10;                                       // sàn gỗ BBQ
        if (Math.abs(x - (STAIR.X1 + 1.5)) < 1.4 + 0.2 && Math.abs(z - STAIR.DOOR_Z) < 1.8 + 0.2) h = Math.max(h, 0.14); // sân đá
        if (Math.abs(x) < 2.9 && Math.abs(z - 16) < 3.7) h = Math.max(h, 0.22);                                          // bồn cây trụ trước
        if (Math.abs(x) < 4.3 && Math.abs(z + 8) < 5.8) h = Math.max(h, 0.22);                                           // bồn cây trụ sau
        if (Math.abs(x - 45) < 0.95 && z < 3.4 && z > -9.5) h = Math.max(h, 0.16);                                      // mặt ván cầu gỗ
        return h;
    }
    function forestDensity(x, z) { return fbm(x * 0.011 + 40, z * 0.011 + 40, 3); }

    function groundColor(x, z, h, slope, out) {
        const r = Math.hypot(x, z);
        const dl = lakeDist(x, z);
        const m1 = fbm(x * 0.018 + 5, z * 0.018 + 3, 3);
        const m2 = fbm(x * 0.35, z * 0.35, 2);
        let R = lerp(0.22, 0.36, m1), G = lerp(0.40, 0.52, m1), B = lerp(0.12, 0.17, m1);
        const dry = sstep(0.55, 0.75, fbm(x * 0.03 + 80, z * 0.03 + 20, 3));          // mảng cỏ khô
        R = lerp(R, 0.50, dry * 0.5); G = lerp(G, 0.50, dry * 0.35); B = lerp(B, 0.20, dry * 0.3);
        const lawn = sstep(70, 28, r);                                                  // bãi cỏ quanh nhà xanh đều hơn
        R = lerp(R, 0.26, lawn * 0.6); G = lerp(G, 0.50, lawn * 0.6); B = lerp(B, 0.15, lawn * 0.6);
        const fd = sstep(0.42, 0.62, forestDensity(x, z)) * sstep(40, 90, r);           // nền rừng sẫm
        R = lerp(R, 0.16, fd * 0.7); G = lerp(G, 0.27, fd * 0.7); B = lerp(B, 0.10, fd * 0.7);
        const sp = 0.88 + 0.24 * m2;
        R *= sp; G *= sp; B *= sp;
        const lakeNear = sstep(46, 34, dl);                                             // bãi cát quanh hồ
        const sand = lakeNear * sstep(0.12, -0.35, h);
        R = lerp(R, 0.74, sand); G = lerp(G, 0.66, sand); B = lerp(B, 0.48, sand);
        const wet = lakeNear * sstep(WATER_Y + 0.4, WATER_Y - 0.1, h);                  // cát ướt sẫm hơn
        R = lerp(R, R * 0.6, wet); G = lerp(G, G * 0.6, wet); B = lerp(B, B * 0.62, wet);
        const deep = sstep(-0.7, -1.4, h);                                              // đáy hồ bùn
        R = lerp(R, 0.20, deep); G = lerp(G, 0.20, deep); B = lerp(B, 0.16, deep);
        const rock = Math.max(sstep(0.5, 0.95, slope), sstep(34, 56, h) * 0.8);        // đá trơ trên sườn dốc/đỉnh
        R = lerp(R, 0.46 + 0.1 * m2, rock); G = lerp(G, 0.44 + 0.1 * m2, rock); B = lerp(B, 0.40 + 0.08 * m2, rock);
        out[0] = R * SC_K; out[1] = G * SC_K; out[2] = B * SC_K;
    }

    function makeDetailTexture() {
        const S = 512;
        const cv = document.createElement('canvas'); cv.width = S; cv.height = S;
        const ctx = cv.getContext('2d');
        const img = ctx.createImageData(S, S);
        for (let y = 0; y < S; y++) {
            for (let x = 0; x < S; x++) {
                const n = pnoise(x / 64, y / 64, 8) * 0.5 + pnoise(x / 20, y / 20, 26) * 0.3 + pnoise(x / 6, y / 6, 86) * 0.2;
                const g = hash2(x * 7 + 1, y * 13 + 5) * 0.12;
                const v = clamp01(0.70 + 0.34 * n + g - 0.06);
                const k = (y * S + x) * 4;
                img.data[k] = img.data[k + 1] = img.data[k + 2] = Math.round(v * 255);
                img.data[k + 3] = 255;
            }
        }
        ctx.putImageData(img, 0, 0);
        const tex = new THREE.CanvasTexture(cv);
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1;
        return tex;
    }

    function buildTerrain() {
        const A = LOW_END ? 140 : 220;
        const radii = [];
        for (let r = 0; r < 1100;) {
            radii.push(r);
            r += r < 160 ? 2.4 : (r < 420 ? 2.4 + (r - 160) * 0.028 : 9.7 + (r - 420) * 0.04);
        }
        radii.push(1100);
        const R = radii.length;
        const pos = new Float32Array(R * A * 3), col = new Float32Array(R * A * 3), uv = new Float32Array(R * A * 2);
        const c3 = [0, 0, 0];
        for (let i = 0; i < R; i++) {
            const r = radii[i];
            for (let j = 0; j < A; j++) {
                const th = (j / A) * Math.PI * 2;
                const x = r * Math.cos(th), z = r * Math.sin(th);
                const h = terrainH(x, z);
                const sl = Math.hypot(terrainH(x + 1.5, z) - h, terrainH(x, z + 1.5) - h) / 1.5;
                groundColor(x, z, h, sl, c3);
                const k = i * A + j;
                pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
                col[k * 3] = c3[0]; col[k * 3 + 1] = c3[1]; col[k * 3 + 2] = c3[2];
                uv[k * 2] = x / 10; uv[k * 2 + 1] = z / 10;
            }
        }
        const nVert = R * A;
        const idx = nVert < 65535 ? new Uint16Array((R - 1) * A * 6) : new Uint32Array((R - 1) * A * 6);
        let q = 0;
        for (let i = 0; i < R - 1; i++) {
            for (let j = 0; j < A; j++) {
                const a = i * A + j, b = i * A + (j + 1) % A, c = (i + 1) * A + j, d = (i + 1) * A + (j + 1) % A;
                idx[q++] = a; idx[q++] = b; idx[q++] = c;
                idx[q++] = b; idx[q++] = d; idx[q++] = c;
            }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
        geo.setIndex(new THREE.BufferAttribute(idx, 1));
        geo.computeVertexNormals();
        const mat = new THREE.MeshLambertMaterial({ vertexColors: true, map: makeDetailTexture() });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        sceneryGroup.add(mesh);
    }

    // ---------- bầu trời, mây, sao, trăng ----------
    const DAY_C = {
        top: new THREE.Color(0.16, 0.40, 0.78), hor: new THREE.Color(0.72, 0.84, 0.93),
        sun: new THREE.Color(1.0, 0.94, 0.80), cl: new THREE.Color(1.0, 1.0, 1.0), cd: new THREE.Color(0.60, 0.67, 0.78)
    };
    const NIGHT_C = {
        top: new THREE.Color(0.012, 0.022, 0.075), hor: new THREE.Color(0.05, 0.08, 0.17),
        sun: new THREE.Color(1.0, 0.5, 0.25), cl: new THREE.Color(0.17, 0.20, 0.30), cd: new THREE.Color(0.03, 0.04, 0.09)
    };
    const DUSK_HOR = new THREE.Color(1.0, 0.52, 0.28);
    const DUSK_TOP = new THREE.Color(0.28, 0.22, 0.52);
    const DUSK_SUN = new THREE.Color(1.0, 0.62, 0.34);

    const SKY_VERT = [
        'varying vec3 vDir;',
        'void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }'
    ].join('\n');
    const SKY_FRAG = [
        'uniform vec3 uTop; uniform vec3 uHorizon; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uMoonDir;',
        'uniform vec3 uCloudLight; uniform vec3 uCloudDark; uniform float uNight; uniform float uTime; uniform float uCover;',
        'varying vec3 vDir;',
        'float hash21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }',
        'float vnoise(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);',
        '  float a = hash21(i); float b = hash21(i + vec2(1.0, 0.0)); float c = hash21(i + vec2(0.0, 1.0)); float d = hash21(i + vec2(1.0, 1.0));',
        '  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }',
        'float fbm(vec2 p){ float s = 0.0; float a = 0.5; for (int i = 0; i < 4; i++){ s += a * vnoise(p); p = p * 2.03 + vec2(11.7, 3.1); a *= 0.5; } return s; }',
        'void main(){',
        '  vec3 d = normalize(vDir);',
        '  float h = d.y;',
        '  float t = clamp(h, 0.0, 1.0);',
        '  vec3 col = mix(uHorizon, uTop, pow(t, 0.5));',
        '  if (h < 0.0) col = uHorizon * mix(1.0, 0.85, clamp(-h * 4.0, 0.0, 1.0));',
        '  float day = 1.0 - uNight;',
        '  float sd = max(dot(d, uSunDir), 0.0);',
        '  col += uSunColor * (pow(sd, 8.0) * 0.22 + pow(sd, 90.0) * 0.5 + smoothstep(0.99935, 0.99965, sd) * 4.0) * day;',
        '  float md = max(dot(d, uMoonDir), 0.0);',
        '  col += vec3(0.80, 0.88, 1.0) * (smoothstep(0.9990, 0.9993, md) * 1.4 + pow(md, 150.0) * 0.25) * uNight;',
        '  if (h > 0.0) {',
        '    vec2 uv = d.xz / (h + 0.15);',
        '    vec2 p = uv * 0.9 + vec2(uTime * 0.010, uTime * 0.004);',
        '    float n = fbm(p);',
        '    float c = smoothstep(uCover, uCover + 0.22, n);',
        '    float lit = clamp((n - fbm(p + uSunDir.xz * 0.22)) * 4.0 + 0.55, 0.0, 1.0);',
        '    vec3 cc = mix(uCloudDark, uCloudLight, lit);',
        '    cc += uSunColor * pow(sd, 6.0) * 0.25 * day;',
        '    float fade = smoothstep(0.02, 0.22, h);',
        '    col = mix(col, cc, c * fade * 0.92);',
        '  }',
        '  gl_FragColor = vec4(col, 1.0);',
        '}'
    ].join('\n');

    function makeRadialTexture(size, stops) {
        const cv = document.createElement('canvas'); cv.width = cv.height = size;
        const ctx = cv.getContext('2d');
        const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
        stops.forEach(s => g.addColorStop(s[0], s[1]));
        ctx.fillStyle = g; ctx.fillRect(0, 0, size, size);
        return new THREE.CanvasTexture(cv);
    }

    function buildSky() {
        skyUniforms = {
            uTop: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() },
            uSunDir: { value: SUN_DIR.clone() }, uSunColor: { value: new THREE.Color() }, uMoonDir: { value: MOON_DIR.clone() },
            uCloudLight: { value: new THREE.Color() }, uCloudDark: { value: new THREE.Color() },
            uNight: { value: 0 }, uTime: { value: 0 }, uCover: { value: 0.47 }
        };
        const mat = new THREE.ShaderMaterial({
            uniforms: skyUniforms, vertexShader: SKY_VERT, fragmentShader: SKY_FRAG,
            side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false
        });
        const geo = new THREE.SphereGeometry(2500, 32, 20);
        const dome = new THREE.Mesh(geo, mat);
        dome.renderOrder = -1000; dome.frustumCulled = false;

        // sao: chỉ hiện ban đêm
        const rng = mulberry32(88);
        const n = 1600, sp = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) {
            const u = rng(), v = 0.03 + rng() * 0.97, a = u * Math.PI * 2, s = Math.sqrt(1 - v * v);
            sp[i * 3] = Math.cos(a) * s * 2400; sp[i * 3 + 1] = v * 2400; sp[i * 3 + 2] = Math.sin(a) * s * 2400;
        }
        const sg = new THREE.BufferGeometry();
        sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
        skyStars = new THREE.Points(sg, new THREE.PointsMaterial({
            color: 0xffffff, size: 1.7, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, fog: false
        }));
        skyStars.frustumCulled = false;

        skyGroup = new THREE.Group();
        skyGroup.add(dome, skyStars);
        scene.add(skyGroup);

        // bản đồ phản chiếu bầu trời để mặt hồ trông như gương nước thật
        skyScene = new THREE.Scene();
        const dome2 = new THREE.Mesh(geo, mat);
        dome2.renderOrder = -1000; dome2.frustumCulled = false;
        skyScene.add(dome2);
        cubeRT = new THREE.WebGLCubeRenderTarget(LOW_END ? 128 : 256, {
            format: THREE.RGBFormat, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter
        });
        cubeCam = new THREE.CubeCamera(1, 5000, cubeRT);
    }

    // ---------- núi xa nhiều lớp (phối cảnh khí quyển) ----------
    function buildMountains() {
        const defs = [
            { R: 1250, base: -120, hMin: 90, hMax: 260, col: [0.20, 0.31, 0.25], haze: 0.42, seed: 1, snow: false },
            { R: 1650, base: -150, hMin: 200, hMax: 480, col: [0.32, 0.43, 0.53], haze: 0.62, seed: 5, snow: false },
            { R: 2050, base: -180, hMin: 320, hMax: 700, col: [0.48, 0.58, 0.70], haze: 0.78, seed: 9, snow: true }
        ];
        const HZ = [0.70, 0.80, 0.90];
        const N = 360, rowsT = [0, 0.5, 0.72, 0.87, 0.96, 1];
        const rows = rowsT.length;
        defs.forEach(def => {
            const pos = new Float32Array((N + 1) * rows * 3), col = new Float32Array((N + 1) * rows * 3);
            const s1 = 2 * Math.PI * def.R / 230;
            for (let j = 0; j <= N; j++) {
                const a = (j / N) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
                const nb = fbm(ca * 3 + def.seed, sa * 3 + def.seed * 2, 2);
                const nn = fbm(ca * s1 * 0.18 + def.seed * 13, sa * s1 * 0.18 + def.seed * 7, 4);
                const ridge = Math.pow(1 - Math.abs(2 * nn - 1), 1.4);
                const H = def.hMin + (def.hMax - def.hMin) * clamp01(0.55 * nb + 0.6 * ridge - 0.1);
                for (let i = 0; i < rows; i++) {
                    const t = rowsT[i];
                    const k = (j * rows + i);
                    const y = def.base + (H - def.base) * t;
                    pos[k * 3] = ca * def.R; pos[k * 3 + 1] = y; pos[k * 3 + 2] = sa * def.R;
                    const hh = clamp01((y - 0) / Math.max(1, def.hMax));
                    const shade = 0.72 + 0.5 * fbm(ca * s1 * 0.5 + i * 3.1, sa * s1 * 0.5 + def.seed, 3);
                    let r = def.col[0], g = def.col[1], b = def.col[2];
                    const rockT = sstep(0.15, 0.55, hh);                          // chân núi xanh, đỉnh xám đá
                    r = lerp(r * 0.85, r * 1.25 + 0.04, rockT); g = lerp(g * 1.0, g * 1.05, rockT); b = lerp(b * 0.85, b * 1.12, rockT);
                    r *= shade; g *= shade; b *= shade;
                    if (def.snow) {
                        const sn = sstep(0.55, 0.78, hh) * sstep(0.35, 0.8, nn + t * 0.3);
                        r = lerp(r, 0.95, sn); g = lerp(g, 0.96, sn); b = lerp(b, 1.0, sn);
                    }
                    r = lerp(r, HZ[0], def.haze); g = lerp(g, HZ[1], def.haze); b = lerp(b, HZ[2], def.haze);
                    col[k * 3] = r; col[k * 3 + 1] = g; col[k * 3 + 2] = b;
                }
            }
            const idx = [];
            for (let j = 0; j < N; j++) {
                for (let i = 0; i < rows - 1; i++) {
                    const a = j * rows + i, b = (j + 1) * rows + i, c = j * rows + i + 1, d = (j + 1) * rows + i + 1;
                    idx.push(a, b, c, b, d, c);
                }
            }
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
            geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
            geo.setIndex(idx);
            const mat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide });
            mountainMats.push(mat);
            const m = new THREE.Mesh(geo, mat);
            m.frustumCulled = false; m.renderOrder = -500;
            sceneryGroup.add(m);
            const m2 = new THREE.Mesh(geo, mat); m2.frustumCulled = false;
            skyScene.add(m2);
        });
    }

    // ---------- hồ nước ----------
    function makeWaterNormalMap() {
        const S = 256;
        const waves = [[3, 1, 0.5], [5, -4, 0.32], [-7, 6, 0.22], [11, 9, 0.13], [2, -13, 0.11], [-15, -5, 0.08]];
        const hgt = new Float32Array(S * S);
        for (let y = 0; y < S; y++) {
            for (let x = 0; x < S; x++) {
                let v = 0;
                for (let w = 0; w < waves.length; w++) {
                    v += waves[w][2] * Math.sin(2 * Math.PI * (waves[w][0] * x + waves[w][1] * y) / S + w * 1.7);
                }
                hgt[y * S + x] = v;
            }
        }
        const cv = document.createElement('canvas'); cv.width = cv.height = S;
        const ctx = cv.getContext('2d');
        const img = ctx.createImageData(S, S);
        for (let y = 0; y < S; y++) {
            for (let x = 0; x < S; x++) {
                const xl = hgt[y * S + (x + S - 1) % S], xr = hgt[y * S + (x + 1) % S];
                const yu = hgt[((y + S - 1) % S) * S + x], yd = hgt[((y + 1) % S) * S + x];
                let nx = (xl - xr) * 1.6, ny = (yu - yd) * 1.6, nz = 1;
                const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
                const k = (y * S + x) * 4;
                img.data[k] = Math.round((nx * 0.5 + 0.5) * 255);
                img.data[k + 1] = Math.round((ny * 0.5 + 0.5) * 255);
                img.data[k + 2] = Math.round((nz * 0.5 + 0.5) * 255);
                img.data[k + 3] = 255;
            }
        }
        ctx.putImageData(img, 0, 0);
        const tex = new THREE.CanvasTexture(cv);
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        return tex;
    }

    function buildLake() {
        waterNormalMap = makeWaterNormalMap();
        waterNormalMap.repeat.set(10, 10);
        const mat = new THREE.MeshStandardMaterial({
            color: new THREE.Color(0.05, 0.21, 0.29), roughness: 0.05, metalness: 0.5,
            transparent: true, opacity: 0.9, normalMap: waterNormalMap, normalScale: new THREE.Vector2(0.5, 0.5),
            envMap: cubeRT ? cubeRT.texture : null, envMapIntensity: 1.1
        });
        const water = new THREE.Mesh(new THREE.CircleGeometry(40, 64), mat);
        water.rotation.x = -Math.PI / 2;
        water.position.set(LAKE_C.x, WATER_Y, LAKE_C.z);
        water.receiveShadow = true;
        sceneryGroup.add(water);

        // Va chạm: lõi hồ + vòng tròn nhỏ men theo bờ nước thực tế (bờ hồ không tròn đều)
        Collision.addCircle(LAKE_C.x, LAKE_C.z, 20);
        for (let ad = 0; ad < 360; ad += 5) {
            const ca = Math.cos(ad * Math.PI / 180), sa = Math.sin(ad * Math.PI / 180);
            let edge = 0;
            for (let d = 14; d < 45; d += 0.5) if (terrainH(LAKE_C.x + ca * d, LAKE_C.z + sa * d) < WATER_Y + 0.12) edge = d;
            if (edge > 0) Collision.addCircle(LAKE_C.x + ca * (edge - 2.5), LAKE_C.z + sa * (edge - 2.5), 2.2);
        }

        // lá súng + hoa súng
        const rng = mulberry32(31);
        const padGeo = new THREE.CircleGeometry(0.38, 10); padGeo.rotateX(-Math.PI / 2);
        const padMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(0.10, 0.28, 0.08), side: THREE.DoubleSide });
        const pads = new THREE.InstancedMesh(padGeo, padMat, 46);
        let n = 0;
        for (let t = 0; t < 400 && n < 46; t++) {
            const a = rng() * Math.PI * 2, d = 10 + rng() * 14;
            const x = LAKE_C.x + Math.cos(a) * d, z = LAKE_C.z + Math.sin(a) * d;
            if (terrainH(x, z) > WATER_Y - 0.25) continue;
            setInst(pads, n++, x, WATER_Y + 0.025, z, rng() * 6, 0.7 + rng() * 0.8, 1, 0.7 + rng() * 0.8);
        }
        pads.count = n; pads.instanceMatrix.needsUpdate = true;
        sceneryGroup.add(pads);
    }

    // ---------- gom nhóm & instancing ----------
    const _dummy = new THREE.Object3D();
    const _col = new THREE.Color();
    function setInst(mesh, i, x, y, z, ry, sx, sy, sz, rx, rz) {
        _dummy.position.set(x, y, z);
        _dummy.rotation.set(rx || 0, ry || 0, rz || 0);
        _dummy.scale.set(sx, sy === undefined ? sx : sy, sz === undefined ? sx : sz);
        _dummy.updateMatrix();
        mesh.setMatrixAt(i, _dummy.matrix);
    }
    function setInstColor(mesh, i, rng, base, spread) {
        const m = base * (1 + (rng() - 0.5) * spread * 2);
        _col.setRGB(m * (1 + (rng() - 0.5) * 0.16), m, m * (1 + (rng() - 0.5) * 0.2));
        mesh.setColorAt(i, _col);
    }
    function finishInst(mesh) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    function bakePart(geo, matrix, colorFn, softCenter) {
        if (geo.index) geo = geo.toNonIndexed();
        geo.applyMatrix4(matrix);
        const p = geo.attributes.position;
        const col = new Float32Array(p.count * 3);
        for (let i = 0; i < p.count; i++) {
            const c = colorFn(p.getX(i), p.getY(i), p.getZ(i));
            col[i * 3] = c[0] * SC_K; col[i * 3 + 1] = c[1] * SC_K; col[i * 3 + 2] = c[2] * SC_K;
        }
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        if (softCenter) {                                       // pháp tuyến hướng tâm → tán lá tròn mềm
            const nrm = new Float32Array(p.count * 3);
            for (let i = 0; i < p.count; i++) {
                let nx = p.getX(i) - softCenter.x, ny = p.getY(i) - softCenter.y, nz = p.getZ(i) - softCenter.z;
                const l = Math.hypot(nx, ny, nz) || 1;
                nrm[i * 3] = nx / l; nrm[i * 3 + 1] = ny / l; nrm[i * 3 + 2] = nz / l;
            }
            geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
        }
        return geo;
    }
    function mergeParts(parts, names) {
        let total = 0;
        parts.forEach(g => total += g.attributes.position.count);
        const geo = new THREE.BufferGeometry();
        names.forEach(nm => {
            const size = parts[0].attributes[nm].itemSize;
            const arr = new Float32Array(total * size);
            let off = 0;
            parts.forEach(g => { arr.set(g.attributes[nm].array, off); off += g.attributes[nm].array.length; });
            geo.setAttribute(nm, new THREE.BufferAttribute(arr, size));
        });
        return geo;
    }
    function matAt(x, y, z, sx, sy, sz) {
        const m = new THREE.Matrix4();
        m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx || 1, sy || sx || 1, sz || sx || 1));
        return m;
    }
    function makeBlob(radius, seed, squashY) {
        let g = new THREE.IcosahedronGeometry(radius, 1);
        if (g.index) g = g.toNonIndexed();
        const p = g.attributes.position;
        for (let i = 0; i < p.count; i++) {
            const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
            const k = 1 + 0.26 * (vnoise(x * 1.5 + seed, z * 1.5 + y * 1.1) * 2 - 1);
            p.setXYZ(i, x * k, y * k * (squashY || 1), z * k);
        }
        return g;
    }

    // ---------- các loại cây ----------
    function makePineGeo() {
        const parts = [];
        const trunk = new THREE.CylinderGeometry(0.28, 0.42, 3.4, 6);
        parts.push(bakePart(trunk, matAt(0, 1.7, 0), (x, y, z) => [0.30, 0.20, 0.12]));
        const radii = [2.8, 2.3, 1.85, 1.4, 0.95], ys = [3.5, 5.2, 6.9, 8.5, 10.0];
        for (let i = 0; i < 5; i++) {
            const cone = new THREE.ConeGeometry(radii[i], 3.5, 9, 1, true);
            const p = cone.attributes.position;
            for (let v = 0; v < p.count; v++) {                    // gờ nhánh không đều
                if (p.getY(v) < 0) {
                    const k = 1 + 0.22 * (vnoise(p.getX(v) * 2 + i * 7, p.getZ(v) * 2) * 2 - 1);
                    p.setXYZ(v, p.getX(v) * k, p.getY(v), p.getZ(v) * k);
                }
            }
            const yy = ys[i], t = i / 4;
            parts.push(bakePart(cone, matAt(0, yy, 0), (x, y, z) => {
                const nz = 0.82 + 0.36 * vnoise(x * 2.2, z * 2.2 + y);
                return [lerp(0.09, 0.15, t) * nz, lerp(0.27, 0.40, t) * nz, lerp(0.12, 0.17, t) * nz];
            }));
        }
        return mergeParts(parts, ['position', 'normal', 'color']);
    }
    function makeOakGeo() {
        const parts = [];
        parts.push(bakePart(new THREE.CylinderGeometry(0.36, 0.62, 4.2, 7), matAt(0, 2.1, 0), () => [0.33, 0.24, 0.16]));
        parts.push(bakePart(new THREE.CylinderGeometry(0.12, 0.2, 2.2, 5), new THREE.Matrix4().compose(new THREE.Vector3(0.8, 4.6, 0.2), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -0.9)), new THREE.Vector3(1, 1, 1)), () => [0.33, 0.24, 0.16]));
        const blobs = [[0, 6.3, 0, 2.7], [1.9, 5.4, 0.7, 2.0], [-1.8, 5.5, -0.8, 2.1], [0.4, 7.7, -0.5, 1.8], [-0.5, 4.8, 1.7, 1.7]];
        blobs.forEach((b, i) => {
            const g = makeBlob(b[3], i * 3.7, 0.82);
            const c = new THREE.Vector3(b[0], b[1], b[2]);
            parts.push(bakePart(g, matAt(b[0], b[1], b[2]), (x, y, z) => {
                const up = clamp01((y - 3.5) / 5.5), nz = 0.8 + 0.4 * vnoise(x * 1.8 + 5, z * 1.8 + y);
                return [lerp(0.13, 0.27, up) * nz, lerp(0.30, 0.46, up) * nz, lerp(0.08, 0.13, up) * nz];
            }, c));
        });
        return mergeParts(parts, ['position', 'normal', 'color']);
    }
    function makeBirchGeo() {
        const parts = [];
        parts.push(bakePart(new THREE.CylinderGeometry(0.15, 0.24, 6.4, 6), matAt(0, 3.2, 0), (x, y) => {
            const band = (y * 1.9) % 1 < 0.09 || (y * 3.3 + 0.4) % 1 < 0.05;
            return band ? [0.18, 0.17, 0.15] : [0.86, 0.84, 0.78];
        }));
        const blobs = [[0, 6.9, 0, 1.6], [1.0, 5.7, 0.3, 1.25], [-0.9, 6.1, -0.5, 1.3], [0.2, 8.0, 0.3, 1.15]];
        blobs.forEach((b, i) => {
            const g = makeBlob(b[3], i * 5.1 + 2, 0.9);
            const c = new THREE.Vector3(b[0], b[1], b[2]);
            parts.push(bakePart(g, matAt(b[0], b[1], b[2]), (x, y, z) => {
                const nz = 0.85 + 0.3 * vnoise(x * 2 + 9, z * 2 + y);
                return [0.36 * nz, 0.52 * nz, 0.14 * nz];
            }, c));
        });
        return mergeParts(parts, ['position', 'normal', 'color']);
    }
    function makeBushGeo() {
        const parts = [];
        [[0, 0.55, 0, 0.9], [0.8, 0.4, 0.3, 0.65], [-0.7, 0.4, -0.2, 0.7]].forEach((b, i) => {
            const g = makeBlob(b[3], i * 4.3 + 1, 0.75);
            parts.push(bakePart(g, matAt(b[0], b[1], b[2]), (x, y, z) => {
                const nz = 0.8 + 0.4 * vnoise(x * 3 + 2, z * 3 + y * 2);
                return [0.13 * nz, 0.33 * nz, 0.10 * nz];
            }, new THREE.Vector3(b[0], b[1], b[2])));
        });
        return mergeParts(parts, ['position', 'normal', 'color']);
    }
    function makeRockGeo() {
        let g = new THREE.IcosahedronGeometry(1, 1);
        if (g.index) g = g.toNonIndexed();
        const p = g.attributes.position;
        for (let i = 0; i < p.count; i++) {
            const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
            const k = 1 + 0.32 * (vnoise(x * 2.1 + 4, z * 2.1 + y * 1.7) * 2 - 1);
            p.setXYZ(i, x * k, y * k * 0.75, z * k);
        }
        g.computeVertexNormals();
        const col = new Float32Array(p.count * 3);
        for (let i = 0; i < p.count; i++) {
            const v = (0.42 + 0.14 * vnoise(p.getX(i) * 3, p.getZ(i) * 3 + p.getY(i))) * SC_K;
            col[i * 3] = v * 1.02; col[i * 3 + 1] = v; col[i * 3 + 2] = v * 0.95;
        }
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        return g;
    }

    // ---------- đường sỏi, đèn vườn ----------
    function pathDist(x, z) {
        let best = 1e9;
        for (let i = 0; i < pathSamples.length; i++) {
            const s = pathSamples[i];
            const d = Math.hypot(x - s.x, z - s.z) - s.w * 0.5;
            if (d < best) best = d;
        }
        return best;
    }
    function makePathTexture() {
        const W = 128, H = 256;
        const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
        const ctx = cv.getContext('2d');
        const img = ctx.createImageData(W, H);
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const u = x / (W - 1);
                const g = hash2(x * 3 + 7, y * 5 + 1);
                const base = 0.60 + 0.30 * pnoise(x / 6, y / 6, 22) - 0.18 * (g > 0.82 ? 1 : 0) + 0.12 * (g < 0.12 ? 1 : 0);
                const edge = sstep(0.0, 0.16, u) * sstep(1.0, 0.84, u);
                const erode = edge - 0.35 * pnoise(x / 3, y / 3, 43);
                const k = (y * W + x) * 4;
                img.data[k] = Math.round(clamp01(base * 1.02) * 255);
                img.data[k + 1] = Math.round(clamp01(base * 0.95) * 255);
                img.data[k + 2] = Math.round(clamp01(base * 0.82) * 255);
                img.data[k + 3] = Math.round(clamp01(erode * 3.0) * 255);
            }
        }
        ctx.putImageData(img, 0, 0);
        const tex = new THREE.CanvasTexture(cv);
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.anisotropy = renderer ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 1;
        return tex;
    }
    function buildPaths() {
        const defs = [
            { w: 3.4, pts: [[14.4, 8.3], [21.5, 9.5], [26, 16], [27.5, 24], [31, 36], [40, 50], [52, 68], [62, 92], [70, 120], [78, 155]], main: true },
            { w: 1.4, pts: [[27.5, 24], [26.2, 26.4], [24.8, 27.6]] },
            { w: 1.8, pts: [[21.5, 9.5], [28, 6.5], [36, 4.2], [44.5, 3.6]] }
        ];
        const tex = makePathTexture();
        const mat = new THREE.MeshLambertMaterial({
            map: tex, color: new THREE.Color(SC_K + 0.04, SC_K + 0.04, SC_K + 0.04), transparent: true, depthWrite: false,
            polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
        });
        let mainCurve = null;
        defs.forEach(def => {
            const curve = new THREE.CatmullRomCurve3(def.pts.map(p => new THREE.Vector3(p[0], 0, p[1])), false, 'catmullrom', 0.5);
            if (def.main) mainCurve = curve;
            const len = curve.getLength();
            const n = Math.max(4, Math.ceil(len / 1.0));
            const pos = [], uv = [], idx = [];
            for (let i = 0; i <= n; i++) {
                const u = i / n;
                const p = curve.getPointAt(u), tg = curve.getTangentAt(u);
                const nx = -tg.z, nz = tg.x;
                const wob = def.w * (0.5 + 0.06 * (vnoise(p.x * 0.3, p.z * 0.3) - 0.5));
                [-1, 1].forEach((s, si) => {
                    const x = p.x + nx * wob * s, z = p.z + nz * wob * s;
                    pos.push(x, terrainH(x, z) + 0.07, z);
                    uv.push(si, u * len / 3.2);
                });
                pathSamples.push({ x: p.x, z: p.z, w: def.w });
            }
            for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
            geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
            geo.setIndex(idx);
            geo.computeVertexNormals();
            const m = new THREE.Mesh(geo, mat);
            m.receiveShadow = true; m.renderOrder = 1; m.frustumCulled = false;
            sceneryGroup.add(m);
        });
        return mainCurve;
    }
    function buildLamps(curve) {
        if (!curve) return;
        const haloTex = makeRadialTexture(64, [[0, 'rgba(255,210,140,1)'], [0.35, 'rgba(255,170,80,0.45)'], [1, 'rgba(255,150,60,0)']]);
        const postMat = new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.5, metalness: 0.6 });
        [0.05, 0.11, 0.18, 0.26, 0.34, 0.43, 0.54].forEach((u, i) => {
            const p = curve.getPointAt(u), tg = curve.getTangentAt(u);
            const side = i % 2 ? 1 : -1;
            const x = p.x - tg.z * 2.6 * side, z = p.z + tg.x * 2.6 * side;
            const y = terrainH(x, z);
            Collision.addCircle(x, z, 0.2);
            const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.08, 2.8, 6), postMat);
            post.position.set(x, y + 1.4, z); post.castShadow = true;
            const lm = new THREE.MeshStandardMaterial({ color: 0xfff1d0, emissive: new THREE.Color(0xffb060), emissiveIntensity: 0, roughness: 0.3 });
            lampMats.push(lm);
            const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.38, 0.3), lm);
            head.position.set(x, y + 2.95, z);
            const cap = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.2, 4), postMat);
            cap.position.set(x, y + 3.25, z); cap.rotation.y = Math.PI / 4;
            const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }));
            halo.position.set(x, y + 2.95, z); halo.scale.set(3.2, 3.2, 1);
            lampHalos.push(halo);
            sceneryGroup.add(post, head, cap, halo);
        });
    }

    // ---------- bến gỗ + thuyền ----------
    function buildDock() {
        const wood = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.36, 0.24, 0.14), roughness: 0.85 });
        const woodDark = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.26, 0.17, 0.1), roughness: 0.9 });
        const g = new THREE.Group();
        const x0 = 45, zA = 3.2, zB = -9.5, y = 0.12;
        Collision.addWalkable(x0 - 0.8, zB + 0.3, x0 + 0.8, zA + 1.4);   // đi được trên cầu, xuyên qua vòng chặn của hồ
        for (let z = zA; z > zB; z -= 0.34) {
            const pl = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.07, 0.29), wood);
            pl.position.set(x0, y, z); pl.castShadow = true; pl.receiveShadow = true;
            g.add(pl);
        }
        [-0.8, 0.8].forEach(dx => {
            const st = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, zA - zB), woodDark);
            st.position.set(x0 + dx, y - 0.1, (zA + zB) / 2); g.add(st);
        });
        for (let z = zA - 0.6; z > zB; z -= 3.1) {
            [-0.95, 0.95].forEach(dx => {
                const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.1, 2.3, 7), woodDark);
                post.position.set(x0 + dx, y - 0.65, z); post.castShadow = true; g.add(post);
            });
        }
        // thuyền chèo
        const shape = new THREE.Shape();
        shape.moveTo(0, 1.9); shape.quadraticCurveTo(0.8, 0.9, 0.7, -0.6); shape.lineTo(0.5, -1.4);
        shape.lineTo(-0.5, -1.4); shape.lineTo(-0.7, -0.6); shape.quadraticCurveTo(-0.8, 0.9, 0, 1.9);
        const hole = new THREE.Path();
        hole.moveTo(0, 1.6); hole.quadraticCurveTo(0.6, 0.8, 0.55, -0.55); hole.lineTo(0.4, -1.25);
        hole.lineTo(-0.4, -1.25); hole.lineTo(-0.55, -0.55); hole.quadraticCurveTo(-0.6, 0.8, 0, 1.6);
        shape.holes.push(hole);
        const hullGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.42, bevelEnabled: false });
        hullGeo.rotateX(-Math.PI / 2);
        const boatMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.16, 0.30, 0.42), roughness: 0.6 });
        const hull = new THREE.Mesh(hullGeo, boatMat);
        const floorGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.07, bevelEnabled: false });
        floorGeo.rotateX(-Math.PI / 2);
        const floor = new THREE.Mesh(floorGeo, woodDark);
        const boat = new THREE.Group();
        boat.add(hull, floor);
        const seat = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.06, 0.3), wood);
        seat.position.set(0, 0.3, 0.1); boat.add(seat);
        boat.position.set(x0 + 2.2, WATER_Y - 0.12, -3.2);
        boat.rotation.y = 0.14;
        boat.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
        g.add(boat);
        g.userData.boat = boat;
        sceneryGroup.add(g);
        dockBoat = boat;
    }
    let dockBoat = null;

    // ---------- lửa trại ----------
    function buildCampfire() {
        const cg = new THREE.Group();
        const y0 = terrainH(CAMP_C.x, CAMP_C.z) + 0.02;
        const stoneGeo = makeRockGeo();
        const stones = new THREE.InstancedMesh(stoneGeo, new THREE.MeshLambertMaterial({ vertexColors: true }), 12);
        const rng = mulberry32(5);
        for (let i = 0; i < 12; i++) {
            const a = (i / 12) * Math.PI * 2;
            setInst(stones, i, Math.cos(a) * 1.35, 0.1, Math.sin(a) * 1.35, rng() * 6, 0.32 + rng() * 0.1, 0.32 + rng() * 0.12, 0.3 + rng() * 0.1);
        }
        finishInst(stones); stones.castShadow = true;
        cg.add(stones);
        const logMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(0.22, 0.13, 0.07) });
        for (let i = 0; i < 4; i++) {
            const log = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 1.5, 7), logMat);
            log.position.set(0, 0.28, 0);
            log.rotation.set(Math.PI / 2 - 0.35, (i / 4) * Math.PI * 2 + 0.4, 0, 'YXZ');
            log.castShadow = true;
            cg.add(log);
        }
        // ghế gỗ khúc quanh đống lửa
        const seatMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(0.30, 0.20, 0.12) });
        [0.6, 2.2, 3.9, 5.2].forEach(a => {
            const s = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.3, 0.46, 9), seatMat);
            s.position.set(Math.cos(a) * 2.7, 0.23, Math.sin(a) * 2.7); s.castShadow = true; cg.add(s);
            Collision.addCircle(CAMP_C.x + Math.cos(a) * 2.7, CAMP_C.z + Math.sin(a) * 2.7, 0.35);
        });
        // ngọn lửa nhiều lớp
        const defs = [[0.62, 1.7, 0xff5a10, 0.8], [0.44, 1.3, 0xffa020, 0.85], [0.24, 0.8, 0xffe9a0, 0.95]];
        defs.forEach((d, i) => {
            const m = new THREE.Mesh(new THREE.ConeGeometry(d[0], d[1], 7, 1, true),
                new THREE.MeshBasicMaterial({ color: d[2], transparent: true, opacity: d[3], blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
            m.position.y = 0.35 + d[1] / 2;
            m.userData = { base: d[1], i: i };
            flameMeshes.push(m); cg.add(m);
        });
        campGlow = new THREE.Sprite(new THREE.SpriteMaterial({
            map: makeRadialTexture(64, [[0, 'rgba(255,170,70,0.9)'], [0.4, 'rgba(255,110,30,0.35)'], [1, 'rgba(255,80,0,0)']]),
            transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.4
        }));
        campGlow.position.y = 0.9; campGlow.scale.set(6, 6, 1);
        cg.add(campGlow);
        // khói
        const smokeTex = makeRadialTexture(64, [[0, 'rgba(120,120,120,0.55)'], [0.6, 'rgba(110,110,110,0.2)'], [1, 'rgba(100,100,100,0)']]);
        for (let i = 0; i < 7; i++) {
            const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTex, transparent: true, opacity: 0, depthWrite: false }));
            s.userData = { age: (i / 7) * 5, life: 5, ox: (Math.random() - 0.5) * 0.4, oz: (Math.random() - 0.5) * 0.4 };
            smokeSprites.push(s); cg.add(s);
        }
        // tàn lửa bay lên
        const eN = 26, ep = new Float32Array(eN * 3);
        emberData = [];
        for (let i = 0; i < eN; i++) emberData.push({ age: Math.random() * 3, life: 2 + Math.random() * 2, a: Math.random() * 6.28, r: Math.random() * 0.5, drift: (Math.random() - 0.5) * 0.7 });
        const eg = new THREE.BufferGeometry();
        eg.setAttribute('position', new THREE.BufferAttribute(ep, 3));
        embers = new THREE.Points(eg, new THREE.PointsMaterial({ color: 0xffa040, size: 0.09, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
        embers.frustumCulled = false;
        cg.add(embers);

        campfireLight = new THREE.PointLight(0xff7700, 1.8, 18);
        campfireLight.position.y = 1.3;
        cg.add(campfireLight);
        cg.position.set(CAMP_C.x, y0, CAMP_C.z);
        sceneryGroup.add(cg);
        Collision.addCircle(CAMP_C.x, CAMP_C.z, 1.5);
    }

    // ---------- khu nhà: trụ, cầu thang, sân đá ----------
    function buildVillaGrounds() {
        // Concrete Villa Support Piers under 747 Fuselage
        const pierMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.6 });
        const p1 = new THREE.Mesh(new THREE.BoxGeometry(4.5, 5.5, 6), pierMat);
        p1.position.set(0, 2.75, 16);
        const p2 = new THREE.Mesh(new THREE.BoxGeometry(7, 5.5, 10), pierMat);
        p2.position.set(0, 2.75, -8);
        sceneryGroup.add(p1, p2);

        // Cầu thang lên cửa hành khách L1 (thông số trong STAIR ở đầu file)
        const { DOOR_X, DOOR_Z, SILL_Y, N: nSteps, STEP_H, STEP_D, STEP_W, X0, X1 } = STAIR;
        const stairMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.6 });
        const railMat = new THREE.MeshStandardMaterial({ color: 0xd4af37, metalness: 0.6, roughness: 0.3 });
        // Sàn chờ sát cửa (mặt trên = SILL_Y), x từ vỏ thân đến X0
        const landing = new THREE.Mesh(new THREE.BoxGeometry(X0 - DOOR_X, 0.18, STEP_W + 0.4), stairMat);
        landing.position.set((DOOR_X + X0) / 2, SILL_Y - 0.09, DOOR_Z);
        sceneryGroup.add(landing);
        // Bậc thang: bậc i có mặt trên ở độ cao SILL_Y - i*STEP_H
        for (let i = 1; i < nSteps; i++) {
            const step = new THREE.Mesh(new THREE.BoxGeometry(STEP_D, 0.16, STEP_W), stairMat);
            step.position.set(X0 + (i - 0.5) * STEP_D, SILL_Y - i * STEP_H - 0.08, DOOR_Z);
            sceneryGroup.add(step);
        }
        // Hai thanh dầm đỡ bậc + hai thanh vịn song song với độ dốc (cùng đường dốc của mũi bậc)
        const runLen = X1 - X0;
        const slope = Math.atan2(SILL_Y, runLen);
        const slopeLen = Math.hypot(runLen, SILL_Y);
        const midX = (X0 + X1) / 2, midY = SILL_Y / 2;
        [-1, 1].forEach(side => {
            const zz = DOOR_Z + side * (STEP_W / 2 + 0.05);
            const stringer = new THREE.Mesh(new THREE.BoxGeometry(slopeLen, 0.3, 0.08), stairMat);
            stringer.position.set(midX, midY - 0.15, zz);
            stringer.rotation.z = -slope;
            const rail = new THREE.Mesh(new THREE.BoxGeometry(slopeLen, 0.06, 0.06), railMat);
            rail.position.set(midX, midY + 0.95, zz);
            rail.rotation.z = -slope;
            const postTop = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.95, 0.06), railMat);
            postTop.position.set(X0, SILL_Y + 0.475, zz);
            const postBot = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.95, 0.06), railMat);
            postBot.position.set(X1, 0.475, zz);
            sceneryGroup.add(stringer, rail, postTop, postBot);
        });

        // Sân đá lát chân cầu thang + bồn đất quanh hai trụ
        const flagMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.42, 0.41, 0.39), roughness: 0.9 });
        const flag = new THREE.Mesh(new THREE.BoxGeometry(2.8, 0.14, 3.6), flagMat);
        flag.position.set(STAIR.X1 + 1.5, 0.07, STAIR.DOOR_Z); flag.receiveShadow = true;
        sceneryGroup.add(flag);
        const bedMat = new THREE.MeshLambertMaterial({ color: new THREE.Color(0.14, 0.09, 0.06) });
        [[0, 16, 5.8, 7.4], [0, -8, 8.6, 11.6]].forEach(bd => {
            const bed = new THREE.Mesh(new THREE.BoxGeometry(bd[2], 0.22, bd[3]), bedMat);
            bed.position.set(bd[0], 0.11, bd[1]); bed.receiveShadow = true;
            sceneryGroup.add(bed);
        });
    }
    function inVillaKeepOut(x, z) {
        if (Math.abs(x) < 4.4 && z > 11.5 && z < 20.5) return true;                  // trụ trước + bồn cây
        if (Math.abs(x) < 5.6 && z > -14.5 && z < -1.5) return true;                 // trụ sau + bồn cây
        if (x > 2.5 && x < 17.2 && Math.abs(z - STAIR.DOOR_Z) < 2.4) return true;    // cầu thang + sân đá
        if (x > 6.5 && x < 20.5 && z > 10.5 && z < 21.5) return true;                // sân BBQ ngoài trời
        if (Math.hypot(x - CAMP_C.x, z - CAMP_C.z) < 4.2) return true;               // lửa trại
        if (Math.abs(x - 45) < 2.4 && z > -10.5 && z < 4.2) return true;             // bến gỗ
        return false;
    }

    function buildGroundPatio() {
        const PX = 11, PZ = 15;   // tâm sân (thế giới), mặt đất y = 0
        const deck = new THREE.Mesh(new THREE.BoxGeometry(11, 0.1, 8), new THREE.MeshStandardMaterial({ color: 0x8b6b43, roughness: 0.7 }));
        deck.position.set(PX + 2.5, 0.05, PZ + 1);
        deck.receiveShadow = true;
        sceneryGroup.add(deck);

        const bbq = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 1.1, 12), new THREE.MeshStandardMaterial({ color: 0x111827, metalness: 0.9 }));
        bbq.position.set(PX - 0.5, 0.65, PZ - 1.5);
        bbq.castShadow = true;
        bbqLight = new THREE.PointLight(0xff4400, 0.4, 8);
        bbqLight.position.set(PX - 0.5, 1.5, PZ - 1.5);
        sceneryGroup.add(bbq, bbqLight);
        Collision.addCircle(PX - 0.5, PZ - 1.5, 0.65);

        const bedMat = new THREE.MeshStandardMaterial({ color: 0x0284c7 });
        const bed1 = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.3, 2.2), bedMat);
        bed1.position.set(PX + 3.5, 0.25, PZ + 1.5);
        const bed2 = bed1.clone();
        bed2.position.set(PX + 5.5, 0.25, PZ + 1.5);
        bed1.castShadow = bed2.castShadow = true;
        sceneryGroup.add(bed1, bed2);
        Collision.addBox(PX + 3.5, PZ + 1.5, 0.5, 1.1);
        Collision.addBox(PX + 5.5, PZ + 1.5, 0.5, 1.1);

        // Vách kính chắn gió phía sau sân
        const glassMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.4 });
        const glass = new THREE.Mesh(new THREE.BoxGeometry(10, 1.1, 0.1), glassMat);
        glass.position.set(PX + 2.5, 0.65, PZ + 4.9);
        sceneryGroup.add(glass);
        Collision.addBox(PX + 2.5, PZ + 4.9, 5.0, 0.1);
    }


    // ---------- rừng, bụi, cỏ, hoa, đá, lau sậy ----------
    function placeTrees() {
        const rng = mulberry32(20261122);
        const geos = { pine: makePineGeo(), oak: makeOakGeo(), birch: makeBirchGeo(), bush: makeBushGeo() };
        const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
        const L = { pine: [], oak: [], birch: [], bush: [] };
        const target = LOW_END ? 900 : 2800;
        let count = 0;
        for (let tries = 0; tries < 150000 && count < target; tries++) {
            const r = 46 + Math.pow(rng(), 1.9) * 560;          // dày hơn ở gần nhà, thưa dần ra xa
            const a = rng() * Math.PI * 2;
            const x = r * Math.cos(a), z = r * Math.sin(a);
            if (Math.abs(x) < 46 && z > -58 && z < 46) continue;               // chừa chỗ cho máy bay + cánh + đuôi
            const ld = lakeDist(x, z);
            if (ld < 36) continue;
            if (pathDist(x, z) < 4.5) continue;
            const h = terrainH(x, z);
            const p = 0.12 + 0.88 * sstep(0.40, 0.60, forestDensity(x, z));
            if (rng() > p) continue;
            const sl = Math.hypot(terrainH(x + 1.5, z) - h, terrainH(x, z + 1.5) - h) / 1.5;
            if (sl > 0.75) continue;
            const sp = fbm(x * 0.02 + 100, z * 0.02 + 60, 2);
            let type;
            if (h > 24 || sp > 0.58) type = 'pine';
            else if (sp > 0.45) type = rng() < 0.5 ? 'oak' : 'birch';
            else type = rng() < 0.7 ? 'oak' : 'birch';
            const s = type === 'pine' ? 0.7 + rng() * 0.85 : (type === 'oak' ? 0.8 + rng() * 0.7 : 0.8 + rng() * 0.6);
            L[type].push({ x, y: h - 0.15, z, s, ry: rng() * 6.28, tx: (rng() - 0.5) * 0.05, tz: (rng() - 0.5) * 0.05, seed: rng() });
            count++;
            if (rng() < 0.32) {                                                   // bụi cây dưới gốc
                const ba = rng() * 6.28, bd = 2.5 + rng() * 3.5;
                const bx = x + Math.cos(ba) * bd, bz = z + Math.sin(ba) * bd;
                if (lakeDist(bx, bz) > 34 && pathDist(bx, bz) > 3) L.bush.push({ x: bx, y: terrainH(bx, bz) - 0.05, z: bz, s: 0.8 + rng() * 0.9, ry: rng() * 6.28, tx: 0, tz: 0, seed: rng() });
            }
        }
        // bụi cây dọc lối đi + quanh nhà
        for (let i = 0; i < pathSamples.length; i += 3) {
            const sp = pathSamples[i];
            if (hash2(i, 91) > 0.55) continue;
            const side = hash2(i, 33) > 0.5 ? 1 : -1;
            const bx = sp.x + side * (sp.w * 0.5 + 1.6 + hash2(i, 7) * 2), bz = sp.z + (hash2(i, 9) - 0.5) * 3;
            if (lakeDist(bx, bz) < 34 || inVillaKeepOut(bx, bz) || pathDist(bx, bz) < 1.9) continue;
            L.bush.push({ x: bx, y: terrainH(bx, bz) - 0.05, z: bz, s: 0.6 + hash2(i, 5) * 0.7, ry: hash2(i, 2) * 6, tx: 0, tz: 0, seed: hash2(i, 4) });
        }
        // hàng bụi quanh chân hai trụ
        [[-3.4, 19.4], [3.4, 19.4], [-3.4, 12.6], [3.4, 12.6], [-4.8, -14.2], [4.8, -14.2], [-4.8, -1.6], [4.8, -1.6], [0, -14.4], [0, 19.6]].forEach((b, i) => {
            L.bush.push({ x: b[0], y: 0.1, z: b[1], s: 0.7 + hash2(i, 77) * 0.4, ry: i, tx: 0, tz: 0, seed: 0.5 });
        });
        const baseTint = { pine: 1.0, oak: 1.0, birch: 1.05, bush: 1.0 };
        Object.keys(L).forEach(k => {
            const list = L[k];
            if (!list.length) return;
            if (k !== 'bush') list.forEach(t => {
                treeSpots.push({ x: t.x, y: t.y, z: t.z, sc: t.s, ry: t.ry, type: k });
                if (Math.abs(t.x) < 172 && Math.abs(t.z) < 172) Collision.addCircle(t.x, t.z, (k === 'pine' ? 0.45 : (k === 'oak' ? 0.6 : 0.3)) * t.s);
            });
            const im = new THREE.InstancedMesh(geos[k], mat, list.length);
            list.forEach((t, i) => {
                setInst(im, i, t.x, t.y, t.z, t.ry, t.s, t.s * (0.92 + t.seed * 0.2), t.s, t.tx, t.tz);
                setInstColor(im, i, rng, baseTint[k], 0.16);
            });
            finishInst(im);
            im.castShadow = (k !== 'bush'); im.receiveShadow = false; im.frustumCulled = false;
            im.userData.isForest = (k !== 'bush');
            sceneryGroup.add(im);
        });
    }

    function makeGrassTexture() {
        const S = 128;
        const cv = document.createElement('canvas'); cv.width = cv.height = S;
        const ctx = cv.getContext('2d');
        const rng = mulberry32(12);
        for (let i = 0; i < 30; i++) {
            const x = 6 + rng() * (S - 12), top = 6 + rng() * 52, bend = (rng() - 0.5) * 30, w = 2 + rng() * 3;
            const gr = ctx.createLinearGradient(0, S, 0, top);
            gr.addColorStop(0, 'rgb(60,96,34)'); gr.addColorStop(1, 'rgb(' + (150 + Math.floor(rng() * 50)) + ',' + (190 + Math.floor(rng() * 40)) + ',80)');
            ctx.fillStyle = gr;
            ctx.beginPath();
            ctx.moveTo(x - w, S);
            ctx.quadraticCurveTo(x + bend * 0.4, S * 0.55, x + bend, top);
            ctx.quadraticCurveTo(x + bend * 0.4 + w * 0.8, S * 0.55, x + w, S);
            ctx.closePath(); ctx.fill();
        }
        const tex = new THREE.CanvasTexture(cv);
        tex.anisotropy = 4;
        return tex;
    }

    function placeGrassAndFlowers() {
        const rng = mulberry32(777);
        // ---- cỏ: 3 mặt phẳng cắt nhau, pháp tuyến hướng lên để sáng đều như mặt đất ----
        const planes = [];
        for (let k = 0; k < 3; k++) {
            let pg = new THREE.PlaneGeometry(1, 1, 1, 1);
            pg.translate(0, 0.5, 0);
            pg.rotateY((k * Math.PI) / 3);
            planes.push(pg.index ? pg.toNonIndexed() : pg);
        }
        const gGeo = mergeParts(planes, ['position', 'uv']);
        const gn = new Float32Array(gGeo.attributes.position.count * 3);
        for (let i = 0; i < gn.length; i += 3) { gn[i] = 0; gn[i + 1] = 1; gn[i + 2] = 0; }
        gGeo.setAttribute('normal', new THREE.BufferAttribute(gn, 3));
        const gMat = new THREE.MeshLambertMaterial({ map: makeGrassTexture(), alphaTest: 0.45, side: THREE.DoubleSide, color: new THREE.Color(SC_K + 0.04, SC_K + 0.04, SC_K + 0.04) });
        const maxG = LOW_END ? 3500 : 9000;
        const grass = new THREE.InstancedMesh(gGeo, gMat, maxG);
        let n = 0;
        for (let t = 0; t < maxG * 3 && n < maxG; t++) {
            const r = Math.sqrt(rng()) * 95, a = rng() * 6.28318;
            const x = r * Math.cos(a), z = r * Math.sin(a);
            const h = terrainH(x, z);
            if (h < -0.02 || inVillaKeepOut(x, z) || pathDist(x, z) < 1.7 || lakeDist(x, z) < 31) continue;
            const tall = lerp(0.32, 0.95, sstep(26, 85, r)) * (0.75 + rng() * 0.5);
            const wide = 0.9 + rng() * 0.8;
            setInst(grass, n, x, h - 0.02, z, rng() * 6.28, wide, tall, wide);
            setInstColor(grass, n, rng, 1.0, 0.2);
            n++;
        }
        grass.count = n; finishInst(grass); grass.frustumCulled = false;
        sceneryGroup.add(grass);

        // ---- hoa dại thành từng cụm ----
        const stalkG = new THREE.CylinderGeometry(0.006, 0.009, 0.5, 3); stalkG.translate(0, 0.25, 0);
        const headG = new THREE.SphereGeometry(0.075, 6, 5); headG.scale(1, 0.55, 1); headG.translate(0, 0.5, 0);
        const maxF = LOW_END ? 500 : 1300;
        const stalks = new THREE.InstancedMesh(stalkG, new THREE.MeshLambertMaterial({ color: new THREE.Color(0.12, 0.28, 0.07) }), maxF);
        const heads = new THREE.InstancedMesh(headG, new THREE.MeshLambertMaterial({ color: new THREE.Color(0.75, 0.75, 0.75) }), maxF);
        const pal = [[1, 1, 1], [1, 0.9, 0.25], [1, 0.45, 0.6], [0.7, 0.5, 1], [1, 0.35, 0.25], [1, 0.65, 0.2]];
        let f = 0;
        for (let c = 0; c < 90 && f < maxF; c++) {
            const r = 24 + rng() * 85, a = rng() * 6.28318;
            const cx = r * Math.cos(a), cz = r * Math.sin(a);
            const col = pal[Math.floor(rng() * pal.length)];
            const cnt = 8 + Math.floor(rng() * 14);
            for (let i = 0; i < cnt && f < maxF; i++) {
                const x = cx + (rng() - 0.5) * 5, z = cz + (rng() - 0.5) * 5;
                const h = terrainH(x, z);
                if (h < 0.0 || inVillaKeepOut(x, z) || pathDist(x, z) < 1.2 || lakeDist(x, z) < 32) continue;
                const s = 0.7 + rng() * 0.9, ry = rng() * 6;
                setInst(stalks, f, x, h, z, ry, s, s, s);
                setInst(heads, f, x, h, z, ry, s, s, s);
                _col.setRGB(col[0] * (0.9 + rng() * 0.2), col[1] * (0.9 + rng() * 0.2), col[2] * (0.9 + rng() * 0.2));
                heads.setColorAt(f, _col);
                f++;
            }
        }
        stalks.count = f; heads.count = f;
        finishInst(stalks); finishInst(heads);
        stalks.frustumCulled = heads.frustumCulled = false;
        sceneryGroup.add(stalks, heads);
    }

    function placeRocks() {
        const rng = mulberry32(4242);
        const maxR = 130;
        const rocks = new THREE.InstancedMesh(makeRockGeo(), new THREE.MeshLambertMaterial({ vertexColors: true }), maxR);
        let n = 0;
        for (let t = 0; t < 4000 && n < maxR; t++) {
            let x, z;
            if (n < 55) {                                                          // quanh bờ hồ
                const a = rng() * 6.28318, d = 25 + rng() * 9;
                x = LAKE_C.x + Math.cos(a) * d; z = LAKE_C.z + Math.sin(a) * d;
                const h = terrainH(x, z);
                if (h > 0.3 || h < -1.0) continue;
            } else {                                                               // rải trên đồng cỏ và sườn đồi
                const r = 60 + Math.pow(rng(), 1.3) * 440, a = rng() * 6.28318;
                x = r * Math.cos(a); z = r * Math.sin(a);
                if (lakeDist(x, z) < 34 || pathDist(x, z) < 3 || (Math.abs(x) < 46 && z > -58 && z < 46)) continue;
            }
            const h = terrainH(x, z);
            const s = n < 55 ? 0.25 + Math.pow(rng(), 2) * 0.8 : 0.5 + Math.pow(rng(), 2) * 2.2;
            setInst(rocks, n, x, h + s * 0.15, z, rng() * 6.28, s * (0.8 + rng() * 0.6), s * (0.7 + rng() * 0.5), s * (0.8 + rng() * 0.6), (rng() - 0.5) * 0.3, (rng() - 0.5) * 0.3);
            setInstColor(rocks, n, rng, 1.0, 0.25);
            if (s > 0.9 && Math.abs(x) < 172 && Math.abs(z) < 172) Collision.addCircle(x, z, s * 0.9);
            n++;
        }
        rocks.count = n; finishInst(rocks); rocks.castShadow = true; rocks.frustumCulled = false;
        sceneryGroup.add(rocks);
    }

    function placeReeds() {
        const rng = mulberry32(909);
        const maxS = LOW_END ? 500 : 1400;
        const sGeo = new THREE.CylinderGeometry(0.012, 0.03, 1, 4); sGeo.translate(0, 0.5, 0);
        const hGeo = new THREE.CylinderGeometry(0.04, 0.04, 0.24, 5);
        const stems = new THREE.InstancedMesh(sGeo, new THREE.MeshLambertMaterial({ color: new THREE.Color(0.20, 0.32, 0.10) }), maxS);
        const tips = new THREE.InstancedMesh(hGeo, new THREE.MeshLambertMaterial({ color: new THREE.Color(0.26, 0.15, 0.07) }), maxS);
        let n = 0, nt = 0;
        for (let c = 0; c < 160 && n < maxS - 6; c++) {
            const a = rng() * 6.28318, d = 25 + rng() * 6;
            const cx = LAKE_C.x + Math.cos(a) * d, cz = LAKE_C.z + Math.sin(a) * d;
            if (fbm(cx * 0.08, cz * 0.08, 2) < 0.42) continue;                      // mọc thành từng đám
            if (Math.abs(cx - 45) < 4 && cz > -11 && cz < 5) continue;              // chừa bến gỗ
            for (let i = 0; i < 9 && n < maxS; i++) {
                const x = cx + (rng() - 0.5) * 3.2, z = cz + (rng() - 0.5) * 3.2;
                const h = terrainH(x, z);
                if (h > 0.02 || h < -0.9) continue;
                const s = 1.1 + rng() * 1.1;
                setInst(stems, n, x, h, z, rng() * 6, 1, s, 1, (rng() - 0.5) * 0.25, (rng() - 0.5) * 0.25);
                if (i % 3 === 0 && nt < maxS) setInst(tips, nt++, x, h + s * 0.9, z, 0, 1, 1, 1);
                n++;
            }
        }
        stems.count = n; tips.count = nt;
        finishInst(stems); finishInst(tips);
        stems.frustumCulled = tips.frustumCulled = false;
        sceneryGroup.add(stems, tips);
    }

    // =============================================================
    // DỰNG TOÀN BỘ MÔI TRƯỜNG
    // =============================================================
    function buildEnvironment() {
        sceneryGroup = new THREE.Group();
        safeStep('bầu trời', buildSky);
        safeStep('núi xa', buildMountains);
        safeStep('địa hình', buildTerrain);
        safeStep('hồ nước', buildLake);
        safeStep('khu nhà', buildVillaGrounds);
        safeStep('sân BBQ ngoài trời', buildGroundPatio);
        let mainCurve = null;
        safeStep('đường đi', () => { mainCurve = buildPaths(); });
        safeStep('đèn vườn', () => buildLamps(mainCurve));
        safeStep('bến thuyền', buildDock);
        safeStep('lửa trại', buildCampfire);
        safeStep('cây cối', placeTrees);
        safeStep('cỏ và hoa', placeGrassAndFlowers);
        safeStep('đá', placeRocks);
        safeStep('lau sậy', placeReeds);
        scene.add(sceneryGroup);
        applyDayMix(0);
        try { if (cubeCam) cubeCam.update(renderer, skyScene); } catch (e) { console.warn('Không dựng được phản chiếu bầu trời', e); }
    }

    // =============================================================
    // ĐỘNG VẬT: nai gặm cỏ, chim bay lượn, vịt trên hồ, đom đóm ban đêm
    // =============================================================
    // Hươu: hệ `animals` của v7 (vòng đi dạo quanh điểm neo, hỗ trợ models/deer.glb).
    // Mô hình mới: thân tròn, chân thon, cổ + đầu + tai, hươu đực có gạc; mặt về -Z.
    const animals = [];
    let customDeerTemplate = null;
    function makeDeer(stag, scale) {
        const root = new THREE.Group();
        const g = new THREE.Group(); g.rotation.y = Math.PI; root.add(g);       // dựng theo +Z rồi xoay nhìn -Z
        const coat = new THREE.MeshLambertMaterial({ color: new THREE.Color(0.40, 0.25, 0.14) });
        const belly = new THREE.MeshLambertMaterial({ color: new THREE.Color(0.62, 0.54, 0.40) });
        const dark = new THREE.MeshLambertMaterial({ color: new THREE.Color(0.12, 0.09, 0.07) });
        const white = new THREE.MeshLambertMaterial({ color: new THREE.Color(0.8, 0.78, 0.72) });
        const sph = (mat, sx, sy, sz, x, y, z, par) => {
            const m = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 9), mat);
            m.scale.set(sx, sy, sz); m.position.set(x, y, z); (par || g).add(m); return m;
        };
        sph(coat, 0.34, 0.36, 0.82, 0, 1.0, 0);
        sph(coat, 0.33, 0.35, 0.42, 0, 1.03, -0.5);
        sph(belly, 0.3, 0.22, 0.7, 0, 0.84, 0.02);
        const tail = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.2, 6), white);
        tail.position.set(0, 1.12, -0.88); tail.rotation.x = -2.2; g.add(tail);

        const legs = [];
        [[-0.17, -0.5], [0.17, -0.5], [-0.17, 0.46], [0.17, 0.46]].forEach(([lx, lz]) => {
            const pv = new THREE.Group(); pv.position.set(lx, 0.93, lz); g.add(pv);
            const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.036, 0.92, 6), coat);
            leg.position.y = -0.46; pv.add(leg);
            const hoof = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, 0.1), dark);
            hoof.position.set(0, -0.9, 0.01); pv.add(hoof);
            legs.push(pv);
        });
        const neck = new THREE.Group(); neck.position.set(0, 1.2, 0.62); g.add(neck);
        const nk = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.13, 0.74, 8), coat);
        nk.position.y = 0.37; neck.add(nk);
        const head = new THREE.Group(); head.position.set(0, 0.76, 0.02); neck.add(head);
        sph(coat, 0.1, 0.11, 0.2, 0, 0.03, 0.08, head);
        sph(belly, 0.065, 0.065, 0.12, 0, -0.015, 0.25, head);
        sph(dark, 0.03, 0.03, 0.03, 0, -0.01, 0.37, head);
        const ears = [];
        [-1, 1].forEach(sd => {
            const ear = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.17, 6), coat);
            ear.position.set(sd * 0.1, 0.14, -0.02); ear.rotation.z = -sd * 0.9; ear.rotation.x = -0.2;
            head.add(ear); ears.push(ear);
            if (stag) {
                const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.02, 0.55, 5), white);
                beam.position.set(sd * 0.1, 0.38, -0.09); beam.rotation.z = -sd * 0.35; beam.rotation.x = -0.25; head.add(beam);
                for (let t = 0; t < 3; t++) {
                    const tine = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.014, 0.2, 4), white);
                    tine.position.set(sd * (0.15 + t * 0.03), 0.3 + t * 0.15, -0.12 - t * 0.02);
                    tine.rotation.z = -sd * 0.2; tine.rotation.x = 0.5; head.add(tine);
                }
            }
        });
        g.traverse(o => { if (o.isMesh) o.castShadow = true; });
        root.scale.setScalar(scale || 1);
        root.userData.rig = { legs, neck, head, ears };
        return root;
    }
    function addDeer(ax, az, radius, phase, stag, scale) {
        const holder = new THREE.Group();
        const model = customDeerTemplate ? customDeerTemplate.clone(true) : makeDeer(stag, scale);
        holder.add(model);
        holder.position.set(ax, terrainH(ax, az), az);
        animalsGroup.add(holder);
        const rec = { holder, model, rig: model.userData.rig || null, ax, az, radius, ang: phase, t: Math.random() * 10,
            grazing: false, timer: 4 + Math.random() * 10, walkAmp: 1, phase: 0, neckCur: 0.5, stag: !!stag, scl: scale || 1, st: 'walk',
            id: animals.length, ang0: phase };
        animals.push(rec);
        attachDeerModel(rec);
    }

    // ---- Nai bằng model glTF thật (models/animals/deer.glb = nai cái, stag.glb = nai đực có gạc) ----
    // Model có xương + animation sẵn (Walk, Eating, Idle...). Chưa nạp xong thì tạm dùng nai dựng bằng code.
    const deerTpl = {};                              // { deer: {root, clips, k}, stag: {...} }
    const DEER_H = { deer: 1.4, stag: 1.9 };         // chiều cao mục tiêu (m, tính cả tai/gạc)
    const DEER_WALK_V = 1.83;                        // tốc độ bước tự nhiên của clip Walk (đơn vị mô hình / giây)
    function loadAnimalModels() {
        if (!THREE.GLTFLoader) return;
        loadHusky();
        ['deer', 'stag'].forEach(name => {
            new THREE.GLTFLoader().load('models/animals/' + name + '.glb?v=' + Date.now(), gltf => {
                const root = gltf.scene;
                const box = new THREE.Box3().setFromObject(root), size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
                const k = DEER_H[name] / (size.y || 1);
                root.scale.setScalar(k);
                root.position.set(-c.x * k, -box.min.y * k, -c.z * k);          // chân chạm y = 0, thân giữa tại gốc
                root.traverse(o => {
                    if (o.isMesh) {
                        o.castShadow = true; o.frustumCulled = false;
                        const ms = Array.isArray(o.material) ? o.material : [o.material];
                        ms.forEach(m => { if (m) { m.metalness = 0; m.roughness = 0.95; } });
                    }
                });
                const clips = {}; gltf.animations.forEach(a => { clips[a.name] = a; });
                deerTpl[name] = { root, clips, k };
                console.log('[models] đã nạp nai', name, '(' + gltf.animations.length + ' animation)');
                animals.forEach(attachDeerModel);
            }, undefined, e => console.warn('[models] lỗi nạp nai', name, e));
        });
    }
    // ---- Chó Husky canh ở chân cầu thang lên máy bay (models/animals/husky.glb) ----
    // Ngồi/đứng chơi quanh một điểm ngay bậc thềm cuối cầu thang; có người lại gần thì quay sang nhìn; thỉnh thoảng đi quanh vài bước.
    const HUSKY = { ax: 14.4, az: 10.3, r: 0.8, H: 0.7, walkTS: 1.5 };
    let huskyTpl = null, huskyObj = null;
    function loadHusky() {
        if (!THREE.GLTFLoader) return;
        new THREE.GLTFLoader().load('models/animals/husky.glb?v=' + Date.now(), gltf => {
            const root = gltf.scene;
            const box = new THREE.Box3().setFromObject(root), size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
            const k = HUSKY.H / (size.y || 1);
            root.scale.setScalar(k);
            root.position.set(-c.x * k, -box.min.y * k, -c.z * k);
            root.traverse(o => {
                if (o.isMesh) {
                    o.castShadow = true; o.frustumCulled = false;
                    (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { if (m) { m.metalness = 0; m.roughness = 0.95; } });
                }
            });
            const clips = {}; gltf.animations.forEach(a => { clips[a.name] = a; });
            huskyTpl = { root, clips, k };
            console.log('[models] đã nạp Husky');
        }, undefined, e => console.warn('[models] lỗi nạp Husky', e));
    }
    function spawnHusky() {
        const wrap = new THREE.Group();
        wrap.add(cloneSkinned(huskyTpl.root));
        wrap.rotation.y = Math.PI;                                  // model nhìn +Z, game dùng mặt về -Z
        const holder = new THREE.Group(); holder.add(wrap);
        animalsGroup.add(holder);
        const o = { holder, mixer: new THREE.AnimationMixer(wrap), clips: huskyTpl.clips, act: null, clip: null,
            x: HUSKY.ax, z: HUSKY.az, yaw: -Math.PI / 2, st: 'idle', timer: 3, tx: 0, tz: 0,
            v: 1.63 * huskyTpl.k * HUSKY.walkTS };
        huskyObj = o;
        huskyClip('Idle', 0);
        o.mixer.update(Math.random() * 3);
    }
    function huskyClip(name, fade, ts) {
        const o = huskyObj;
        if (!o.clips[name]) return;
        const next = o.mixer.clipAction(o.clips[name]);
        if (o.clip === name) { next.timeScale = ts || 1; return; }
        next.reset(); next.setLoop(THREE.LoopRepeat, Infinity); next.setEffectiveWeight(1); next.timeScale = ts || 1; next.play();
        if (o.act && fade > 0) o.act.crossFadeTo(next, fade, false); else if (o.act) o.act.stop();
        o.act = next; o.clip = name;
    }
    // Husky theo lịch chung (chu kỳ 22 s): đứng 8 s → đi sang điểm mới (do hash chọn, mọi máy giống nhau) → đứng tiếp.
    const HUSKY_P = 22, HUSKY_IDLE0 = 8, HUSKY_IDLES = ['Idle', 'Idle_2', 'Idle_2_HeadLow', 'Idle', 'Eating'];
    function huskyWP(n) {
        const a = hash01(n * 2 + 1, 777) * 6.2832, r = 0.25 + hash01(n * 2 + 2, 778) * (HUSKY.r - 0.25);
        return { x: HUSKY.ax + Math.cos(a) * r, z: HUSKY.az + Math.sin(a) * r };
    }
    const yawOf = (a, b, def) => { const dx = b.x - a.x, dz = b.z - a.z; return Math.hypot(dx, dz) < 0.02 ? def : Math.atan2(-dx, -dz); };
    function huskySchedule(T) {
        const n = Math.floor(T / HUSKY_P), t = T - n * HUSKY_P;
        const p0 = huskyWP(n - 1), p1 = huskyWP(n), pm = huskyWP(n - 2);
        const yawPrev = yawOf(pm, p0, -Math.PI / 2), yawNew = yawOf(p0, p1, yawPrev);
        const walkV = 1.63 * huskyTpl.k * HUSKY.walkTS, dur = Math.max(1, Math.hypot(p1.x - p0.x, p1.z - p0.z) / walkV);
        if (t < HUSKY_IDLE0) return { x: p0.x, z: p0.z, yaw: yawPrev, walk: false, clip: HUSKY_IDLES[Math.floor(hash01(n, 5) * 5)] };
        if (t < HUSKY_IDLE0 + dur) { const u = (t - HUSKY_IDLE0) / dur; return { x: p0.x + (p1.x - p0.x) * u, z: p0.z + (p1.z - p0.z) * u, yaw: yawNew, walk: true, clip: 'Walk' }; }
        return { x: p1.x, z: p1.z, yaw: yawNew, walk: false, clip: HUSKY_IDLES[Math.floor(hash01(n, 6) * 5)] };
    }
    function updateHusky(dt) {
        if (!huskyObj) { if (huskyTpl && animalsGroup) spawnHusky(); else return; }
        const o = huskyObj, sc = huskySchedule(worldT());
        if (sc.clip !== o.clip) huskyClip(sc.clip, 0.35, sc.walk ? HUSKY.walkTS : 1);
        o.x = sc.x; o.z = sc.z; o.st = sc.walk ? 'walk' : 'idle';
        // vị trí + việc đang làm theo giờ chung; chỉ riêng ánh mắt là của từng máy: có người lại gần (lúc đứng) thì quay sang nhìn
        let wantYaw = sc.yaw;
        if (!sc.walk && isWalkMode && walkLevel === 'ground') {
            const dx0 = playerEye.x - o.x, dz0 = playerEye.z - o.z;
            if (Math.hypot(dx0, dz0) < 5) wantYaw = Math.atan2(-dx0, -dz0);
        }
        let df = wantYaw - o.yaw; while (df > Math.PI) df -= 6.2832; while (df < -Math.PI) df += 6.2832;
        o.yaw += Math.max(-4 * dt, Math.min(4 * dt, df));
        o.holder.position.set(o.x, terrainH(o.x, o.z), o.z);
        o.holder.rotation.y = o.yaw;
        o.mixer.update(dt);
    }

    // Số ngẫu nhiên xác định (cùng đầu vào → cùng kết quả trên mọi máy)
    const hash01 = (a, b) => mulberry32((Math.imul(a | 0, 73856093) ^ Math.imul(b | 0, 19349663)) >>> 0)();
    // Lịch của mỗi con nai: chu kỳ cố định [đi dạo W giây → gặm cỏ G giây → đứng nhìn quanh I giây], lệch pha riêng từng con.
    // Vị trí = tích phân tốc độ (tăng tốc/giảm tốc 1,2 s) nên tính được trực tiếp từ giờ chung, không cần gửi qua mạng.
    function deerSchedule(a, T) {
        if (!a.sch) {
            const id = a.id, W = 11 + 8 * hash01(id, 1), G = 7 + 7 * hash01(id, 2), I = 3 + 3 * hash01(id, 3);
            a.sch = { W, G, I, P: W + G + I, off: hash01(id, 4) * (W + G + I), r: 1.2 };
        }
        const S = a.sch, v = a.walkV, r = S.r, u = T + S.off, n = Math.floor(u / S.P), t = u - n * S.P;
        const tw = Math.min(t, S.W);
        let d;
        if (tw < r) d = v * tw * tw / (2 * r);
        else if (tw <= S.W - r) d = v * r / 2 + v * (tw - r);
        else { const x = tw - (S.W - r); d = v * r / 2 + v * (S.W - 2 * r) + v * (x - x * x / (2 * r)); }
        const ang = a.ang0 + (n * v * (S.W - r) + d) / a.radius;
        let st, clip;
        if (t < S.W) { st = 'walk'; clip = 'Walk'; }
        else if (t < S.W + S.G) { st = 'graze'; clip = 'Eating'; }
        else { st = 'idle'; clip = ['Idle', 'Idle_2', 'Idle_Headlow'][Math.floor(hash01(a.id, n + 10) * 3)]; }
        return { st, clip, ang };
    }

    function attachDeerModel(a) {
        if (a.mixer) return;
        const tpl = deerTpl[a.stag ? 'stag' : 'deer'];
        if (!tpl) return;
        const wrap = new THREE.Group();
        wrap.add(cloneSkinned(tpl.root));
        wrap.rotation.y = Math.PI;                                              // model nhìn +Z, game dùng mặt về -Z
        wrap.scale.setScalar(a.scl);
        a.holder.remove(a.model); a.model = wrap; a.holder.add(wrap);
        a.rig = null;
        a.mixer = new THREE.AnimationMixer(wrap);
        a.clips = tpl.clips;
        a.walkV = DEER_WALK_V * tpl.k * a.scl;                                  // m/s thật khi chạy clip Walk đúng nhịp
        a.curClip = null; a.curAct = null;
        const sc = deerSchedule(a, worldT());
        playDeerClip(a, sc.clip, 0);                                            // bắt đầu đúng việc đang làm theo giờ chung
        a.st = sc.st; a.grazing = sc.st !== 'walk';
        a.mixer.update(hash01(a.id, 99) * 3);                                   // lệch nhịp chân giữa các con (không ảnh hưởng vị trí)
    }
    function playDeerClip(a, name, fade) {
        if (a.curClip === name || !a.clips[name]) return;
        const next = a.mixer.clipAction(a.clips[name]);
        next.reset(); next.setLoop(THREE.LoopRepeat, Infinity); next.setEffectiveWeight(1); next.play();
        if (a.curAct && fade > 0) a.curAct.crossFadeTo(next, fade, false);
        else if (a.curAct) a.curAct.stop();
        a.curAct = next; a.curClip = name;
    }
    // Đi dạo → dừng cúi đầu gặm cỏ → đi tiếp; vẫy tai thỉnh thoảng
    function updateAnimals(dt) {
        updateAnimals_(dt);
        updateHusky(dt);
        // nai là vật cản: mỗi con = 2 vòng tròn dọc thân (đầu + mông) để người chơi không đi xuyên
        const circles = [];
        animals.forEach(a => {
            const p = a.holder.position, fx = -Math.sin(a.ang), fz = Math.cos(a.ang), r = 0.30 * a.scl + 0.10;
            // 4 vòng dọc thân từ mông tới đầu; vòng cuối phủ cả đầu + gạc khi cúi xuống gặm cỏ
            [-0.55, -0.10, 0.35, 0.80].forEach(o => circles.push({ x: p.x + fx * o * a.scl, z: p.z + fz * o * a.scl, r }));
        });
        if (huskyObj) {                                                           // chó Husky cũng là vật cản (2 vòng: ngực + mông)
            const o = huskyObj, fx = -Math.sin(o.yaw), fz = -Math.cos(o.yaw);
            [-0.2, 0.2].forEach(d => circles.push({ x: o.x + fx * d, z: o.z + fz * d, r: 0.26 }));
        }
        Collision.setDynamicCircles(circles);
    }
    function updateAnimals_(dt) {
        animals.forEach(a => {
            a.t += dt; a.timer -= dt;
            if (a.mixer) {                                                        // nai model thật: lịch đi dạo / gặm cỏ / đứng theo GIỜ CHUNG → mọi máy giống nhau
                const sc = deerSchedule(a, worldT());
                if (sc.clip !== a.curClip) playDeerClip(a, sc.clip, 0.45);
                a.st = sc.st; a.grazing = sc.st !== 'walk';
                const mx = a.ax + Math.cos(sc.ang) * a.radius, mz = a.az + Math.sin(sc.ang) * a.radius;
                a.ang = sc.ang;
                a.holder.position.set(mx, terrainH(mx, mz), mz);
                a.holder.rotation.y = Math.PI - sc.ang;
                a.mixer.update(dt);
                return;
            }
            if (a.timer <= 0) { a.grazing = !a.grazing; a.timer = a.grazing ? 6 + Math.random() * 6 : 10 + Math.random() * 10; }
            if (!a.grazing) a.ang += (0.35 / a.radius) * dt;
            const x = a.ax + Math.cos(a.ang) * a.radius, z = a.az + Math.sin(a.ang) * a.radius;
            a.holder.position.set(x, terrainH(x, z), z);
            a.holder.rotation.y = Math.PI - a.ang;
            if (!a.rig) return;
            a.walkAmp += ((a.grazing ? 0 : 1) - a.walkAmp) * Math.min(1, dt * 3);
            a.phase += dt * 4.5 * a.walkAmp;
            const sw = Math.sin(a.phase) * 0.45 * a.walkAmp;
            a.rig.legs[0].rotation.x = sw;  a.rig.legs[3].rotation.x = sw;
            a.rig.legs[1].rotation.x = -sw; a.rig.legs[2].rotation.x = -sw;
            a.neckCur += ((a.grazing ? 2.2 : 0.5) - a.neckCur) * Math.min(1, dt * 1.6);
            a.rig.neck.rotation.x = a.neckCur + (a.grazing ? Math.sin(a.t * 5) * 0.03 : 0);
            a.rig.head.rotation.x = a.grazing ? -0.2 : Math.sin(a.t * 1.3) * 0.12;
            const tw = Math.max(0, Math.sin(a.t * 2.3 + a.ax)) > 0.97 ? 0.5 : 0;
            a.rig.ears.forEach((e, i) => e.rotation.x = -0.2 + tw * (i ? 1 : -1));
        });
    }
    function findClearing(rad, minR, maxR, rng) {
        for (let t = 0; t < 600; t++) {
            const r = minR + rng() * (maxR - minR), a = rng() * 6.28318;
            const x = r * Math.cos(a), z = r * Math.sin(a);
            if (Math.abs(x) > 158 || Math.abs(z) > 158) continue;
            if (lakeDist(x, z) < rad + 42 || terrainH(x, z) > 6) continue;
            let ok = true;
            for (let i = 0; i < treeSpots.length; i++) if (Math.hypot(treeSpots[i].x - x, treeSpots[i].z - z) < rad + 3) { ok = false; break; }
            if (ok) return { x, z };
        }
        return null;
    }

    function makeBird(phase) {
        const g = new THREE.Group();
        const mat = new THREE.MeshBasicMaterial({ color: 0x2a2a2e, side: THREE.DoubleSide });
        const mk = (sd) => {
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.2, 0, 0, -0.22, sd * 1.15, 0, -0.04], 3));
            const w = new THREE.Mesh(geo, mat); w.frustumCulled = false; return w;
        };
        const wl = mk(-1), wr = mk(1);
        const body = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.5, 5), mat);
        body.rotation.x = Math.PI / 2;
        g.add(wl, wr, body);
        g.userData = { wl, wr, phase };
        return g;
    }
    function makeDuck(male) {
        const g = new THREE.Group();
        const bodyMat = new THREE.MeshLambertMaterial({ color: male ? new THREE.Color(0.30, 0.27, 0.22) : new THREE.Color(0.36, 0.26, 0.15) });
        const headMat = new THREE.MeshLambertMaterial({ color: male ? new THREE.Color(0.08, 0.30, 0.14) : new THREE.Color(0.34, 0.24, 0.14) });
        const body = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), bodyMat);
        body.scale.set(0.2, 0.14, 0.32); body.position.y = 0.1;
        const head = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), headMat);
        head.position.set(0, 0.27, 0.26);
        const beak = new THREE.Mesh(new THREE.ConeGeometry(0.03, 0.09, 5), new THREE.MeshLambertMaterial({ color: 0xe0a020 }));
        beak.rotation.x = Math.PI / 2; beak.position.set(0, 0.26, 0.37);
        const tail = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.14, 5), bodyMat);
        tail.rotation.x = -Math.PI / 2 - 0.4; tail.position.set(0, 0.17, -0.33);
        g.add(body, head, beak, tail);
        g.traverse(o => { if (o.isMesh) o.castShadow = true; });
        return g;
    }

    function buildEE2Animals() {
        animalsGroup = new THREE.Group();
        // hươu: hai con gần nhà (như v7) + đàn hươu ở các bãi trống xa hơn
        addDeer(30, 16, 3.0, 0, true, 1.05);
        addDeer(34, 11, 2.2, 2.1, false, 0.95);
        const drng = mulberry32(31337);
        [[4.5, true, 1.1], [4, false, 1.0], [3.5, false, 0.7], [5, false, 1.0], [4, true, 1.05]].forEach(d => {
            const c = findClearing(d[0], 60, 150, drng);
            if (c) addDeer(c.x, c.z, d[0], drng() * 6.28, d[1], d[2]);
        });

        // chim bay lượn
        const nb = LOW_END ? 6 : 12;
        for (let i = 0; i < nb; i++) {
            const b = makeBird(i * 1.3);
            b.userData.cx = (Math.random() - 0.5) * 120; b.userData.cz = (Math.random() - 0.5) * 120;
            b.userData.R = 70 + Math.random() * 140; b.userData.y = 50 + Math.random() * 70;
            b.userData.sp = (0.05 + Math.random() * 0.06) * (i % 2 ? 1 : -1); b.userData.a = Math.random() * 6.28;
            birds.push(b); animalsGroup.add(b);
        }
        // vịt trên hồ
        for (let i = 0; i < 5; i++) {
            const d = makeDuck(i % 2 === 0);
            d.userData = { cx: LAKE_C.x - 2, cz: LAKE_C.z - 8, R: 7 + i * 2.2, a: i * 1.3, sp: (0.05 + i * 0.012) * (i % 2 ? -1 : 1) };
            ducks.push(d); animalsGroup.add(d);
        }
        // đom đóm
        const nf = LOW_END ? 60 : 150;
        const rng = mulberry32(55);
        fireflyBase = new Float32Array(nf * 3);
        for (let i = 0; i < nf; i++) {
            let x, z;
            do { const r = 12 + rng() * 80, a = rng() * 6.28; x = r * Math.cos(a); z = r * Math.sin(a); }
            while (inVillaKeepOut(x, z) || (Math.abs(x) < 6 && z > -15 && z < 20));
            fireflyBase[i * 3] = x; fireflyBase[i * 3 + 1] = Math.max(0.4, terrainH(x, z) + 0.5 + rng() * 2.6); fireflyBase[i * 3 + 2] = z;
        }
        const fg = new THREE.BufferGeometry();
        fg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(fireflyBase), 3));
        fireflies = new THREE.Points(fg, new THREE.PointsMaterial({
            map: makeRadialTexture(32, [[0, 'rgba(210,255,120,1)'], [0.4, 'rgba(190,255,90,0.5)'], [1, 'rgba(170,255,60,0)']]),
            size: 0.55, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false
        }));
        fireflies.frustumCulled = false;
        animalsGroup.add(fireflies);
        scene.add(animalsGroup);
    }

    // =============================================================
    // NGÀY / ĐÊM (chuyển cảnh mượt, có hoàng hôn)
    // =============================================================
    const _tc = new THREE.Color();
    function applyDayMix(m) {
        if (!skyUniforms) return;
        const k = Math.sin(Math.PI * m);                                   // đỉnh = hoàng hôn giữa lúc chuyển
        const hor = _tc.copy(DAY_C.hor).lerp(NIGHT_C.hor, m).lerp(DUSK_HOR, k * 0.65);
        skyUniforms.uHorizon.value.copy(hor);
        skyUniforms.uTop.value.copy(DAY_C.top).lerp(NIGHT_C.top, m).lerp(DUSK_TOP, k * 0.35);
        skyUniforms.uSunColor.value.copy(DAY_C.sun).lerp(DUSK_SUN, clamp01(m * 2));
        skyUniforms.uCloudLight.value.copy(DAY_C.cl).lerp(NIGHT_C.cl, m).lerp(DUSK_HOR, k * 0.35);
        skyUniforms.uCloudDark.value.copy(DAY_C.cd).lerp(NIGHT_C.cd, m).lerp(DUSK_TOP, k * 0.3);
        skyUniforms.uNight.value = m;
        if (skyStars) skyStars.material.opacity = clamp01((m - 0.35) / 0.5);
        scene.fog.color.copy(skyUniforms.uHorizon.value);
        scene.background.copy(skyUniforms.uHorizon.value);

        const L = (a, b) => lerp(a, b, m);
        dirLight.intensity = L(1.25, 0.22);
        dirLight.color.setRGB(L(1.0, 0.56), L(0.97, 0.66), L(0.90, 1.0));
        ambientLight.intensity = L(0.7, 0.25);
        if (hemiLight) {
            hemiLight.intensity = L(0.55, 0.2);
            hemiLight.color.setRGB(L(1, 0.25), L(1, 0.32), L(1, 0.55));
            hemiLight.groundColor.setRGB(L(0.24, 0.04), L(0.44, 0.07), L(0.22, 0.05));
        }
        cabinLights.forEach(l => l.intensity = L(0.85, 2.4));
        const tint = L(1, 0.13);
        mountainMats.forEach(mm => mm.color.setRGB(tint, L(1, 0.15), L(1, 0.26)));
        lampMats.forEach(lm => lm.emissiveIntensity = m * 2.2);
        lampHalos.forEach(h => h.material.opacity = m * 0.9);
        if (campGlow) campGlow.material.opacity = 0.35 + 0.5 * m;
        if (fireflies) fireflies.visible = m > 0.05;
        birds.forEach(b => b.visible = m < 0.55);
    }

    function updateLightingDayNight() {
        dayTarget = isNight ? 1 : 0;
    }

    function updateScenery(dt, t) {
        if (!skyGroup) return;
        skyGroup.position.copy(camera.position);
        skyUniforms.uTime.value = t;

        if (dayMix !== dayTarget) {
            const step = dt / 3.0;
            dayMix = dayMix < dayTarget ? Math.min(dayTarget, dayMix + step) : Math.max(dayTarget, dayMix - step);
            applyDayMix(dayMix);
            envDirty = true;
        }
        envTimer += dt;
        if (cubeCam && ((envDirty && envTimer > 0.3) || envTimer > 5)) {
            try { cubeCam.update(renderer, skyScene); } catch (e) { /* bỏ qua */ }
            envTimer = 0; envDirty = false;
        }
        if (waterNormalMap) {
            waterNormalMap.offset.x = (t * 0.006) % 1;
            waterNormalMap.offset.y = (t * 0.004) % 1;
        }
        if (dockBoat) {
            dockBoat.position.y = WATER_Y - 0.12 + Math.sin(t * 1.1) * 0.025;
            dockBoat.rotation.z = Math.sin(t * 0.9) * 0.025;
            dockBoat.rotation.y = 0.14 + Math.sin(t * 0.37) * 0.04;
        }

        // lửa trại
        const night = dayMix;
        flameMeshes.forEach((f, i) => {
            const fl = 0.82 + 0.35 * vnoise(t * 7 + i * 13, i * 3.1);
            f.scale.set(0.9 + 0.2 * vnoise(t * 5 + i, 4), fl, 0.9 + 0.2 * vnoise(t * 5, i + 9));
            f.position.y = 0.35 + (f.userData.base * fl) / 2;
            f.rotation.y += dt * (1.5 + i);
        });
        if (campfireLight) campfireLight.intensity = (1.8 * (0.82 + 0.36 * vnoise(t * 9, 1.7))) * (1 + 1.2 * night);
        smokeSprites.forEach(s => {
            const u = s.userData;
            u.age += dt; if (u.age > u.life) u.age -= u.life;
            const k = u.age / u.life;
            s.position.set(u.ox + Math.sin(t * 0.4 + u.ox * 9) * 0.3 * k + k * 0.9, 1.4 + k * 5.5, u.oz + Math.cos(t * 0.3 + u.oz * 7) * 0.3 * k);
            const sc = 0.9 + k * 3.2; s.scale.set(sc, sc, 1);
            s.material.opacity = Math.sin(Math.PI * k) * 0.32 * (1 - 0.5 * night);
        });
        if (embers && emberData) {
            const arr = embers.geometry.attributes.position.array;
            emberData.forEach((e, i) => {
                e.age += dt; if (e.age > e.life) { e.age = 0; e.a = Math.random() * 6.28; e.r = Math.random() * 0.5; }
                const k = e.age / e.life;
                arr[i * 3] = Math.cos(e.a) * e.r + e.drift * k; arr[i * 3 + 1] = 0.5 + k * 4.2; arr[i * 3 + 2] = Math.sin(e.a) * e.r + e.drift * 0.6 * k;
            });
            embers.geometry.attributes.position.needsUpdate = true;
            embers.material.opacity = 0.5 + 0.5 * night;
        }

        // chim
        birds.forEach(b => {
            const u = b.userData;
            u.a += u.sp * dt;
            const x = u.cx + Math.cos(u.a) * u.R, z = u.cz + Math.sin(u.a) * u.R;
            b.position.set(x, u.y + Math.sin(t * 0.5 + u.phase) * 4, z);
            const sgn = u.sp > 0 ? 1 : -1;
            b.rotation.y = Math.atan2(-Math.sin(u.a) * sgn, Math.cos(u.a) * sgn);
            const fl = Math.sin(t * 7 + u.phase) * 0.55;
            u.wl.rotation.z = -fl; u.wr.rotation.z = fl;
            b.rotation.z = -0.25 * sgn;
        });
        // vịt
        ducks.forEach((d, i) => {
            const u = d.userData;
            u.a += u.sp * dt;
            d.position.set(u.cx + Math.cos(u.a) * u.R, WATER_Y + 0.02 + Math.sin(t * 1.6 + i) * 0.015, u.cz + Math.sin(u.a) * u.R);
            const sgn = u.sp > 0 ? 1 : -1;
            d.rotation.y = Math.atan2(-Math.sin(u.a) * sgn, Math.cos(u.a) * sgn);
            d.rotation.z = Math.sin(t * 1.3 + i * 2) * 0.03;
        });
        // đom đóm
        if (fireflies && fireflies.visible) {
            const arr = fireflies.geometry.attributes.position.array;
            for (let i = 0; i < arr.length / 3; i++) {
                arr[i * 3] = fireflyBase[i * 3] + Math.sin(t * 0.6 + i) * 0.9;
                arr[i * 3 + 1] = fireflyBase[i * 3 + 1] + Math.sin(t * 0.9 + i * 1.7) * 0.4;
                arr[i * 3 + 2] = fireflyBase[i * 3 + 2] + Math.cos(t * 0.5 + i * 0.7) * 0.9;
            }
            fireflies.geometry.attributes.position.needsUpdate = true;
            fireflies.material.opacity = clamp01((night - 0.3) / 0.5) * (0.65 + 0.3 * Math.sin(t * 2.2));
        }
    }


    // -------------------------------------------------------------
    // LOAD 100% REAL BOEING 747-8 MESH FROM MSFS 2020
    // -------------------------------------------------------------
    // Mô hình 747-8 đã được "bake" sẵn: mọi bộ phận (thân, cánh, động cơ, đuôi...) đã đặt đúng vị trí
    let planeData = null;                 // { groups, bin }
    let planeMats = [];                   // [{ mat, mesh, spec }]
    let liveryList = [{ id: 'AirForceOne', name: 'Air Force One (VC-25B)' }];
    let liveryIndex = 0;
    const texLoader = () => new THREE.TextureLoader();

    function loadRealBoeing747() {
        airplaneGroup = new THREE.Group();
        airplaneGroup.position.set(0, 6.5, 0);
        scene.add(airplaneGroup);

        bootMsg('✈️ Đang tải mô hình Boeing 747...');
        const bust = '?v=' + Date.now();

        fetch('/api/liveries' + bust).then(r => r.ok ? r.json() : null).catch(() => null)
            .then(list => { if (Array.isArray(list) && list.length) liveryList = list; });

        Promise.all([
            fetch('b747/model.json' + bust).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status + ' (b747/model.json)'); return r.json(); }),
            fetch('b747/model.bin' + bust).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status + ' (b747/model.bin)'); return r.arrayBuffer(); })
        ])
            .then(([meta, bin]) => {
                planeData = { meta, bin };
                buildPlaneFromData();
            })
            .catch(err => {
                console.error('Không thể tải mô hình 747:', err);
                bootMsg('⚠️ Không tải được mô hình 747 (' + err.message + '). Đang dùng mô hình tạm.', true);
                buildFallbackPlane();
            });
    }

function buildPlaneFromData()
 {
        const { meta, bin } = planeData;
        if (airplaneGroup.userData.fallback) {
            airplaneGroup.remove(airplaneGroup.userData.fallback);
            airplaneGroup.userData.fallback = null;
        }
        planeMats = [];
        let totalTris = 0, failed = [];

        meta.groups.forEach(spec => {
            try {
                const n = spec.vertexCount;
                const pos = new Float32Array(n * 3);
                pos.set(new Float32Array(bin, spec.pos, n * 3));
                const uv = new Float32Array(n * 2);
                uv.set(new Float32Array(bin, spec.uv, n * 2));
                const nrmI8 = new Int8Array(bin, spec.nrm, n * 3);
                const nrm = new Float32Array(n * 3);
                for (let i = 0; i < nrm.length; i++) nrm[i] = nrmI8[i] / 127;
                const idx32 = new Uint32Array(bin, spec.idx, spec.indexCount);
                const idx = (n < 65535) ? new Uint16Array(spec.indexCount) : new Uint32Array(spec.indexCount);
                idx.set(idx32);

                const nameLower = (spec.name || '').toLowerCase();
                const isDoor = nameLower.includes('door') || nameLower.includes('exit') || nameLower.includes('hatch');

                // Tự động bo tròn TẤT CẢ cửa sổ (tầng 1 + tầng 2) và cửa chính (tầng 1 + tầng 2)
                let geo;
                let hasRoundedOpenings = false;
         const isOpeningGroup = !spec.tex && (
                    nameLower.includes('hublot') ||
                    nameLower.includes('door') ||
                    nameLower.includes('window')
                );

                if (isOpeningGroup) {
                    const result = buildRoundedOpeningsGeometry(pos, nrm, idx);
                    geo = result.geo;
                    hasRoundedOpenings = result.convertedCount > 0;
                } else {
                    geo = new THREE.BufferGeometry();
                    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
                    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
                    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
                    geo.setIndex(new THREE.BufferAttribute(idx, 1));
                }
               
                geo.computeBoundingSphere();

                const isWindowGroup = !isDoor && (
                    nameLower.includes('hublot') ||
                    nameLower.includes('windshield') ||
                    nameLower.includes('window') ||
                    nameLower.includes('glass')
                );

                let effectiveOrder = spec.order || 0;
                if (isDoor) effectiveOrder = 25;
                else if (hasRoundedOpenings || isWindowGroup) effectiveOrder = 20;

                const mat = new THREE.MeshStandardMaterial({
                    color: isWindowGroup
                        ? new THREE.Color(0x1e3a5f) // Kính xanh navy đậm phản chiếu sang trọng
                        : (isDoor ? new THREE.Color(0xe2e8f0) : (spec.color ? new THREE.Color(spec.color) : new THREE.Color(0xffffff))),
                    metalness: isWindowGroup ? 0.65 : 0.05,
                    roughness: isWindowGroup ? 0.12 : 0.45,
                    // Lớp sơn phủ ngoài chỉ vẽ BackSide (mặt ngoài) để không hiện chữ ngược bên trong cabin
                    side: (effectiveOrder > 0 && !isDoor && !isWindowGroup) ? THREE.BackSide : THREE.DoubleSide
                });

                if (isDoor) {
                    mat.transparent = false;
                    mat.opacity = 1.0;
                    mat.depthWrite = true;
                } else if (spec.transparent && !isWindowGroup) {
                    mat.transparent = true;
                    mat.depthWrite = false;
                    if (spec.tex) mat.alphaTest = 0.02; else mat.opacity = 0.55;
                }

                if (effectiveOrder > 0) {
                    mat.polygonOffset = true;
                    mat.polygonOffsetFactor = -1 * effectiveOrder;
                    mat.polygonOffsetUnits = -1 * effectiveOrder;
                }

                const mesh = new THREE.Mesh(geo, mat);
                mesh.name = spec.name || '';
                mesh.renderOrder = effectiveOrder;
                mesh.frustumCulled = false;
                mesh.castShadow = !spec.transparent && effectiveOrder === 0;
                mesh.receiveShadow = effectiveOrder === 0;
                airplaneGroup.add(mesh);
                planeMats.push({ mat, mesh, spec, baseOpacity: mat.opacity });
                totalTris += (geo.index ? geo.index.count : idx.length) / 3;
            } catch (err) {
                console.error('[747] Lỗi nhóm', spec.name, err);
                failed.push(spec.name + ': ' + err.message);
            }
        });

        if (!planeMats.length) throw new Error('Không dựng được nhóm nào. ' + failed.join(' | '));
        airplaneMesh = planeMats[0].mesh;
        applyLivery();
        applyXray();
        applyDoorClip();
        buildDoor();
        setupWindshield();
        const info = '✅ 747: ' + planeMats.length + '/' + meta.groups.length + ' nhóm, ' +
            Math.round(totalTris / 1000) + 'k tam giác' + (failed.length ? ' — LỖI: ' + failed.join(' | ') : '');
        console.log('[747]', info, 'bbox', meta.bbox);
        bootMsg(info, failed.length > 0);

      

      
    }

    // Bo tròn 4 góc cho TẤT CẢ Cửa Sổ (tầng 1 & tầng 2) và Cửa Chính (tầng 1 & tầng 2)
    function buildRoundedOpeningsGeometry(pos, nrm, idx) {
        const outPos = [];
        const outNrm = [];
        const outIdx = [];
        let convertedCount = 0;

        const vCount = pos.length / 3;
        const parent = new Int32Array(vCount);
        for (let i = 0; i < vCount; i++) parent[i] = i;
        const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
        const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[ra] = rb; };

        for (let i = 0; i < idx.length; i += 3) {
            union(idx[i], idx[i + 1]);
            union(idx[i + 1], idx[i + 2]);
        }

        const clusters = new Map();
        for (let i = 0; i < vCount; i++) {
            const root = find(i);
            if (!clusters.has(root)) clusters.set(root, []);
            clusters.get(root).push(i);
        }

        const triByVert = new Map();
        for (let i = 0; i < idx.length; i += 3) {
            const r = find(idx[i]);
            if (!triByVert.has(r)) triByVert.set(r, []);
            triByVert.get(r).push(idx[i], idx[i + 1], idx[i + 2]);
        }

        const copyOriginalCluster = (root, verts) => {
            const base = outPos.length / 3;
            const map = new Map();
            verts.forEach((vi, k) => {
                map.set(vi, base + k);
                outPos.push(pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]);
                outNrm.push(nrm[vi * 3], nrm[vi * 3 + 1], nrm[vi * 3 + 2]);
            });
            const tris = triByVert.get(root) || [];
            for (let i = 0; i < tris.length; i += 3) {
                outIdx.push(map.get(tris[i]), map.get(tris[i + 1]), map.get(tris[i + 2]));
            }
        };

        const cornerSegs = 5;

        clusters.forEach((verts, root) => {
            if (verts.length < 4 || verts.length > 10) {
                copyOriginalCluster(root, verts);
                return;
            }

            let cx = 0, cy = 0, cz = 0, nx = 0, ny = 0, nz = 0;
            verts.forEach(vi => {
                cx += pos[vi * 3]; cy += pos[vi * 3 + 1]; cz += pos[vi * 3 + 2];
                nx += nrm[vi * 3]; ny += nrm[vi * 3 + 1]; nz += nrm[vi * 3 + 2];
            });
            cx /= verts.length; cy /= verts.length; cz /= verts.length;
            const nLen = Math.hypot(nx, ny, nz) || 1;
            nx /= nLen; ny /= nLen; nz /= nLen;

            // Nới góc nghiêng lên |ny| <= 0.82 để bắt trọn cả cửa sổ & cửa chính tầng 2 (Upper Deck)
            if (Math.abs(ny) > 0.82) {
                copyOriginalCluster(root, verts);
                return;
            }

            let ux = -nz, uy = 0, uz = nx;
            const uLen = Math.hypot(ux, uy, uz) || 1;
            ux /= uLen; uy /= uLen; uz /= uLen;
            const vx = ny * uz - nz * uy;
            const vy = nz * ux - nx * uz;
            const vz = nx * uy - ny * ux;

            let halfW = 0, halfH = 0;
            verts.forEach(vi => {
                const dx = pos[vi * 3] - cx, dy = pos[vi * 3 + 1] - cy, dz = pos[vi * 3 + 2] - cz;
                halfW = Math.max(halfW, Math.abs(dx * ux + dy * uy + dz * uz));
                halfH = Math.max(halfH, Math.abs(dx * vx + dy * vy + dz * vz));
            });

            // Mở rộng dải kích thước để không bỏ sót cửa sổ/cửa chính ở cả tầng 1 và tầng 2:
            const isPassengerWindow = (halfW >= 0.04 && halfW <= 0.28 && halfH >= 0.06 && halfH <= 0.38);
            const isMainDoor = (halfW >= 0.28 && halfW <= 1.05 && halfH >= 0.48 && halfH <= 1.45);

            if (!isPassengerWindow && !isMainDoor) {
                copyOriginalCluster(root, verts);
                return;
            }

            convertedCount++;
            // Cửa sổ bo tròn bầu dục (0.42), cửa chính tầng 1 & tầng 2 bo tròn 4 góc chuẩn Boeing 747 (0.20)
            const radiusRatio = isPassengerWindow ? 0.42 : 0.20;
            const r = Math.min(halfW, halfH) * radiusRatio * 2;
            const iw = Math.max(0, halfW - r);
            const ih = Math.max(0, halfH - r);

            let maxBulge = 0;
            verts.forEach(vi => {
                const dx = pos[vi * 3] - cx, dy = pos[vi * 3 + 1] - cy, dz = pos[vi * 3 + 2] - cz;
                const dN = dx * nx + dy * ny + dz * nz;
                if (Math.abs(dN) > Math.abs(maxBulge)) maxBulge = dN;
            });

            const ring = [];
            const corners = [
                { cx: iw, cy: ih, a0: 0, a1: Math.PI / 2 },
                { cx: -iw, cy: ih, a0: Math.PI / 2, a1: Math.PI },
                { cx: -iw, cy: -ih, a0: Math.PI, a1: Math.PI * 1.5 },
                { cx: iw, cy: -ih, a0: Math.PI * 1.5, a1: Math.PI * 2 }
            ];
            corners.forEach(c => {
                for (let s = 0; s <= cornerSegs; s++) {
                    const ang = c.a0 + (c.a1 - c.a0) * (s / cornerSegs);
                    const lu = c.cx + Math.cos(ang) * r;
                    const lv = c.cy + Math.sin(ang) * r;
                    const curveOffset = maxBulge * (1 - Math.pow(lv / (halfH || 1), 2));
                    ring.push([
                        cx + lu * ux + lv * vx + curveOffset * nx,
                        cy + lu * uy + lv * vy + curveOffset * ny,
                        cz + lu * uz + lv * vz + curveOffset * nz
                    ]);
                }
            });

            const centerIdx = outPos.length / 3;
            outPos.push(cx + maxBulge * nx, cy + maxBulge * ny, cz + maxBulge * nz);
            outNrm.push(nx, ny, nz);

            ring.forEach(pt => {
                outPos.push(pt[0], pt[1], pt[2]);
                outNrm.push(nx, ny, nz);
            });

            const ringLen = ring.length;
            for (let i = 0; i < ringLen; i++) {
                const next = (i + 1) % ringLen;
                outIdx.push(centerIdx, centerIdx + 1 + i, centerIdx + 1 + next);
            }
        });

        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
        geo.setAttribute('normal', new THREE.Float32BufferAttribute(outNrm, 3));
        geo.setIndex(outIdx);
        return { geo, convertedCount };
    }


    
   // Bo tròn 4 góc cho cả Cửa Sổ (bo bầu dục) và Cửa Chính (bo góc nhẹ chuẩn Boeing 747)
    
    function applyLivery() {
        const folder = 'b747/liveries/' + liveryList[liveryIndex].id + '/';
        const loader = texLoader();
        const maxAniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 1;
        planeMats.forEach(p => {
            if (!p.spec.tex) return;
            loader.load(folder + p.spec.tex + '?v=' + liveryIndex, tex => {
                tex.anisotropy = maxAniso;
                tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
                if (p.mat.map) p.mat.map.dispose();
                p.mat.map = tex;
                p.mat.needsUpdate = true;
            }, undefined, () => {
                console.warn('Thiếu texture', folder + p.spec.tex);
                if (p.spec.transparent) p.mesh.visible = false;   // decal không có ảnh thì ẩn đi
            });
        });
    }

    window.cycleLivery = function () {
        if (!planeData || liveryList.length < 2) { bootMsg('Chỉ có 1 bộ sơn. Thêm thư mục vào b747/liveries/ để đổi.'); return; }
        liveryIndex = (liveryIndex + 1) % liveryList.length;
        planeMats.forEach(p => { p.mesh.visible = true; });
        applyLivery();
        bootMsg('🎨 Sơn: ' + liveryList[liveryIndex].name);
    };

    // Mô hình 747 đơn giản dựng bằng hình khối, dùng khi file mô hình thật bị lỗi
    function buildFallbackPlane() {
        if (planeMats.length) return;
        if (airplaneGroup.userData.fallback) return;
        const g = new THREE.Group();
        const mat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, metalness: 0.1, roughness: 0.45 });
        const dark = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 });

        const body = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.4, 62, 24), mat);
        body.rotation.x = Math.PI / 2; body.position.set(0, 1.5, -2);
        const nose = new THREE.Mesh(new THREE.SphereGeometry(3.4, 24, 16), mat);
        nose.scale.set(1, 1, 2.2); nose.position.set(0, 1.5, 29);
        const tailCone = new THREE.Mesh(new THREE.ConeGeometry(3.4, 14, 24), mat);
        tailCone.rotation.x = -Math.PI / 2; tailCone.position.set(0, 2.5, -40);
        const wingL = new THREE.Mesh(new THREE.BoxGeometry(34, 0.5, 9), mat);
        wingL.position.set(-19, -0.5, -6); wingL.rotation.y = 0.5;
        const wingR = wingL.clone(); wingR.position.x = 19; wingR.rotation.y = -0.5;
        const fin = new THREE.Mesh(new THREE.BoxGeometry(0.5, 11, 8), mat);
        fin.position.set(0, 9, -41);
        g.add(body, nose, tailCone, wingL, wingR, fin);
        [[-12, -8], [-24, -14], [12, -8], [24, -14]].forEach(([x, z]) => {
            const e = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.3, 5, 14), dark);
            e.rotation.x = Math.PI / 2; e.position.set(x, -2, z);
            g.add(e);
        });
        g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
        airplaneGroup.add(g);
        airplaneGroup.userData.fallback = g;
        planeMats = [{ mat: g.children[0].material, mesh: g.children[0], spec: { transparent: false, order: 0 }, baseOpacity: 1 }];
        airplaneMesh = g.children[0];
    }

    // ---------------- TIVI trên bàn đảo (màn hình canvas có hoạt hình) ----------------
    let tvCtx = null, tvTex = null, tvNext = 0;
    function buildIslandTV(parent, x, topY, z) {
        const cv = document.createElement('canvas'); cv.width = 320; cv.height = 180;
        tvCtx = cv.getContext('2d');
        tvTex = new THREE.CanvasTexture(cv);
        tvTex.minFilter = THREE.LinearFilter;
        drawTV(0);
        const tv = new THREE.Group();
        const black = new THREE.MeshStandardMaterial({ color: 0x0b0d12, roughness: 0.35, metalness: 0.4 });
        const FW = 1.3, FH = 0.76;
        const frame = new THREE.Mesh(new THREE.BoxGeometry(FW, FH, 0.045), black);
        frame.position.set(0, 0.19 + FH / 2, 0);
        const screen = new THREE.Mesh(new THREE.PlaneGeometry(FW - 0.07, FH - 0.07), new THREE.MeshBasicMaterial({ map: tvTex }));
        screen.position.set(0, 0.19 + FH / 2, 0.0235);
        const neck = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.17, 0.05), black);
        neck.position.set(0, 0.025 + 0.085, 0);
        const base = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.025, 0.24), black);
        base.position.set(0, 0.0125, 0);
        const led = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.012, 0.006), new THREE.MeshBasicMaterial({ color: 0x22c55e }));
        led.position.set(FW / 2 - 0.08, 0.19 + 0.02, 0.0245);
        tv.add(frame, screen, neck, base, led);
        tv.traverse(o => { if (o.isMesh) o.castShadow = true; });
        tv.position.set(x, topY, z);
        tv.rotation.y = Math.PI;               // mặt tivi hướng -Z (về phía bàn ăn)
        parent.add(tv);
    }
    function drawTV(t) {
        if (!tvCtx) return;
        const c = tvCtx, W = 320, H = 180, hz = H * 0.62;
        const sky = c.createLinearGradient(0, 0, 0, hz);
        sky.addColorStop(0, '#2a6fd6'); sky.addColorStop(1, '#cfeaff');
        c.fillStyle = sky; c.fillRect(0, 0, W, hz);
        c.fillStyle = '#fff3b0'; c.beginPath(); c.arc(256, 40, 16, 0, 7); c.fill();
        c.fillStyle = 'rgba(255,255,255,0.92)';                                   // mây trôi
        for (let i = 0; i < 3; i++) {
            const cx = ((t * 10 + i * 130) % (W + 90)) - 45, cy = 26 + i * 20;
            c.beginPath(); c.ellipse(cx, cy, 28, 8, 0, 0, 7); c.ellipse(cx + 15, cy - 5, 17, 8, 0, 0, 7); c.fill();
        }
        const px = ((t * 22) % (W + 80)) - 40, py = 70 - px * 0.12;               // máy bay 747 bay ngang
        c.fillStyle = '#ffffff'; c.beginPath(); c.ellipse(px, py, 15, 2.6, 0, 0, 7); c.fill();
        c.beginPath(); c.moveTo(px - 2, py); c.lineTo(px - 10, py + 9); c.lineTo(px + 4, py); c.fill();
        c.beginPath(); c.moveTo(px - 13, py - 1); c.lineTo(px - 17, py - 7); c.lineTo(px - 9, py - 1); c.fill();
        c.fillStyle = '#0b6fb3'; c.fillRect(0, hz, W, H - hz);                    // biển
        for (let r = 0; r < 5; r++) {
            c.strokeStyle = 'rgba(255,255,255,' + (0.18 + r * 0.08) + ')'; c.lineWidth = 1.5;
            c.beginPath();
            const y0 = hz + 10 + r * 13;
            for (let x = 0; x <= W; x += 8) { const y = y0 + Math.sin(x * 0.045 + t * 1.6 + r) * (2 + r * 0.6); x ? c.lineTo(x, y) : c.moveTo(x, y); }
            c.stroke();
        }
        c.fillStyle = 'rgba(0,0,0,0.45)'; c.fillRect(8, 8, 64, 16);              // nhãn kênh
        c.fillStyle = '#ef4444'; c.beginPath(); c.arc(17, 16, 3, 0, 7); c.fill();
        c.fillStyle = '#fff'; c.font = 'bold 10px sans-serif'; c.fillText('747 TV', 26, 20);
        if (tvTex) tvTex.needsUpdate = true;
    }
    function updateTV(t) {
        if (!tvCtx || t < tvNext) return;
        tvNext = t + 0.125;                      // ~8 khung hình/giây là đủ
        drawTV(t);
    }

    // Bàn làm việc + PC + ghế xoay (tầng 2, thay buồng lái). Gốc nhóm = giữa mép sau bàn trên sàn; người ngồi ở phía -Z nhìn về +Z
    function buildWorkDesk(parent, x, floorY, z) {
        const cv = document.createElement('canvas'); cv.width = 320; cv.height = 180;
        const c = cv.getContext('2d');
        const bg = c.createLinearGradient(0, 0, 320, 180);
        bg.addColorStop(0, '#1d4ed8'); bg.addColorStop(1, '#0ea5e9');
        c.fillStyle = bg; c.fillRect(0, 0, 320, 180);
        c.fillStyle = '#0f172a'; c.fillRect(34, 16, 190, 122);                    // cửa sổ code
        c.fillStyle = '#1e293b'; c.fillRect(34, 16, 190, 12);
        ['#ef4444', '#f59e0b', '#22c55e'].forEach((col, i) => { c.fillStyle = col; c.beginPath(); c.arc(42 + i * 11, 22, 3, 0, 7); c.fill(); });
        const codeCols = ['#38bdf8', '#a3e635', '#f472b6', '#fbbf24', '#e2e8f0'];
        for (let i = 0; i < 9; i++) {
            c.fillStyle = codeCols[i % 5];
            c.fillRect(42 + (i % 3) * 10, 36 + i * 10, 40 + ((i * 37) % 90), 4);
        }
        c.fillStyle = '#f8fafc'; c.fillRect(236, 22, 62, 40);                      // biểu tượng
        c.fillStyle = '#334155'; c.font = 'bold 9px sans-serif'; c.fillText('747 LAN', 246, 46);
        c.fillStyle = 'rgba(15,23,42,0.92)'; c.fillRect(0, 160, 320, 20);          // thanh tác vụ
        c.fillStyle = '#38bdf8'; c.fillRect(6, 164, 12, 12);
        c.fillStyle = '#fff'; c.font = '10px sans-serif'; c.fillText('09:41', 284, 174);
        const tex = new THREE.CanvasTexture(cv);
        tex.minFilter = THREE.LinearFilter;

        const g = new THREE.Group();
        const wood = new THREE.MeshStandardMaterial({ color: 0x8b5e3c, roughness: 0.6 });
        const metal = new THREE.MeshStandardMaterial({ color: 0x1f2937, roughness: 0.4, metalness: 0.5 });
        const black = new THREE.MeshStandardMaterial({ color: 0x0b0d12, roughness: 0.35, metalness: 0.4 });
        const mk = (geo, mat, px, py, pz) => { const m = new THREE.Mesh(geo, mat); m.position.set(px, py, pz); m.castShadow = true; g.add(m); return m; };

        // mặt bàn 1.4 x 0.7, cao 0.74
        mk(new THREE.BoxGeometry(1.4, 0.04, 0.7), wood, 0, 0.72, 0);
        [[-0.66, -0.31], [0.66, -0.31], [-0.66, 0.31], [0.66, 0.31]].forEach(([lx, lz]) => mk(new THREE.BoxGeometry(0.05, 0.70, 0.05), metal, lx, 0.35, lz));
        mk(new THREE.BoxGeometry(1.32, 0.34, 0.02), wood, 0, 0.53, 0.33);             // tấm chắn phía sau (phía mũi)

        // màn hình (mặt màn hướng -Z)
        const mon = new THREE.Group();
        mon.position.set(-0.40, 0.74, 0.12); mon.rotation.y = Math.PI;   // lệch sang trái: chừa lối nhìn/thò đầu ra cửa sổ ở giữa bàn
        const part = (geo, mat, px, py, pz) => { const m = new THREE.Mesh(geo, mat); m.position.set(px, py, pz); m.castShadow = true; mon.add(m); return m; };
        part(new THREE.BoxGeometry(0.24, 0.012, 0.17), black, 0, 0.006, 0);
        part(new THREE.BoxGeometry(0.04, 0.17, 0.025), black, 0, 0.097, 0);
        part(new THREE.BoxGeometry(0.62, 0.36, 0.03), black, 0, 0.362, 0);
        const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.58, 0.32), new THREE.MeshBasicMaterial({ map: tex }));
        screen.position.set(0, 0.362, 0.0155);
        mon.add(screen);
        g.add(mon);

        // bàn phím + chuột + cốc nước + đèn bàn
        mk(new THREE.BoxGeometry(0.44, 0.016, 0.15), new THREE.MeshStandardMaterial({ color: 0x374151, roughness: 0.5 }), -0.40, 0.748, -0.2);
        mk(new THREE.BoxGeometry(0.06, 0.022, 0.10), black, -0.04, 0.751, -0.2);
        mk(new THREE.CylinderGeometry(0.04, 0.035, 0.09, 14), new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 }), 0.30, 0.785, -0.15);
        mk(new THREE.CylinderGeometry(0.07, 0.08, 0.02, 16), metal, 0.58, 0.75, 0.0);
        const arm = mk(new THREE.BoxGeometry(0.02, 0.38, 0.02), metal, 0.58, 0.94, 0.0); arm.rotation.z = 0.12;
        mk(new THREE.BoxGeometry(0.16, 0.03, 0.05), new THREE.MeshStandardMaterial({ color: 0xfde68a, emissive: 0xfde68a, emissiveIntensity: 0.6 }), 0.53, 1.13, 0.0);

        // thùng máy PC dưới gầm bàn, đèn LED hướng -Z
        mk(new THREE.BoxGeometry(0.22, 0.45, 0.45), black, 0.45, 0.225, 0.02);
        mk(new THREE.BoxGeometry(0.16, 0.012, 0.004), new THREE.MeshBasicMaterial({ color: 0x22d3ee }), 0.45, 0.38, -0.2045);
        mk(new THREE.BoxGeometry(0.02, 0.02, 0.004), new THREE.MeshBasicMaterial({ color: 0x22c55e }), 0.45, 0.30, -0.2045);

        // ghế xoay (tâm ghế cách mép bàn 0.95 m về phía -Z; lưng ghế phía -Z)
        const chairG = new THREE.Group();
        chairG.position.set(-x, 0, 0);                                            // ghế ở giữa thân máy bay (x = 0 thế giới), cùng z với bàn
        const chairTop = new THREE.Group(); chairG.add(chairTop);                 // phần xoay: mặt ghế, lưng, tay vịn, trụ
        const cp = (geo, mat, px, py, pz, top) => { const m = new THREE.Mesh(geo, mat); m.position.set(px, py, pz); m.castShadow = true; (top ? chairTop : chairG).add(m); return m; };   // top=true → xoay; còn lại (chân sao, bánh xe) đứng yên
        const cushion = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.8 });
        cp(new THREE.BoxGeometry(0.48, 0.07, 0.48), cushion, 0, 0.50, 0, true);
        cp(new THREE.BoxGeometry(0.46, 0.52, 0.06), cushion, 0, 0.80, -0.22, true);
        cp(new THREE.CylinderGeometry(0.025, 0.025, 0.44, 10), metal, 0, 0.25, 0, true);          // trụ nối liền từ chân sao (y≈0.04) lên mặt ghế (y≈0.465)
        cp(new THREE.CylinderGeometry(0.05, 0.05, 0.05, 12), metal, 0, 0.065, 0);            // moay-ơ ở tâm chân sao
        deskChairG = chairTop; deskChairBase = chairG;
        cp(new THREE.BoxGeometry(0.03, 0.03, 0.22), metal, -0.26, 0.66, 0.0, true);
        cp(new THREE.BoxGeometry(0.03, 0.03, 0.22), metal, 0.26, 0.66, 0.0, true);
        for (let i = 0; i < 5; i++) {
            const a = i * Math.PI * 2 / 5;
            const sp = cp(new THREE.BoxGeometry(0.30, 0.03, 0.04), metal, Math.cos(a) * 0.15, 0.04, Math.sin(a) * 0.15);
            sp.rotation.y = -a;
            cp(new THREE.SphereGeometry(0.03, 8, 8), black, Math.cos(a) * 0.29, 0.03, Math.sin(a) * 0.29);
        }
        chairG.position.set(0, floorY, z);                                        // ghế đứng riêng (không xoay theo bàn): lưng ghế phía -Z, người ngồi nhìn +Z (cửa sổ)
        parent.add(chairG);

        g.rotation.y = -Math.PI / 2;   // bàn nằm dọc theo thân máy bay, màn hình hướng +X (về phía ghế)
        g.scale.setScalar(0.88);       // nhỏ hơn một chút cho vừa khoang mũi hẹp
        g.position.set(x, floorY, z);
        parent.add(g);
    }

    // ---------------------------------------------------------------
    // ỐP NỘI THẤT TẦNG 2: tường + trần cong theo ĐÚNG mặt cắt vỏ 747 (đo từ model), z = 8 → 25, sàn tầng 2 Y = 3.4.
    // Trước đây bên trong chỉ thấy vỏ trắng nên trông như "khoảng trống"; lớp ốp này che vỏ, có cửa sổ vẽ sẵn + dải đèn trần.
    // Mỗi dòng: [độ cao đỉnh trần, nửa bề rộng vỏ ở 13 mức độ cao từ sàn lên trần], cách nhau 0.5 m theo z, bắt đầu từ z = 8.
    // ---------------------------------------------------------------
    const UPPER_PROFILE = [
        [5.51,2.42,2.3,2.18,2.05,1.93,1.81,1.69,1.56,1.42,1.29,1.02,0.72,0.0],
        [5.53,2.43,2.31,2.18,2.06,1.93,1.81,1.69,1.56,1.43,1.3,1.02,0.73,0.0],
        [5.56,2.44,2.31,2.19,2.06,1.94,1.81,1.69,1.56,1.44,1.31,1.03,0.74,0.0],
        [5.57,2.44,2.31,2.19,2.06,1.94,1.81,1.69,1.56,1.43,1.31,1.03,0.74,0.0],
        [5.57,2.44,2.31,2.19,2.06,1.94,1.81,1.69,1.56,1.43,1.31,1.03,0.74,0.0],
        [5.57,2.44,2.31,2.19,2.06,1.94,1.81,1.69,1.56,1.43,1.31,1.04,0.74,0.0],
        [5.57,2.43,2.31,2.18,2.06,1.94,1.81,1.69,1.56,1.43,1.31,1.03,0.75,0.0],
        [5.57,2.43,2.31,2.18,2.06,1.93,1.81,1.68,1.56,1.43,1.3,1.03,0.75,0.0],
        [5.57,2.43,2.3,2.18,2.06,1.93,1.81,1.68,1.56,1.43,1.3,1.03,0.75,0.0],
        [5.57,2.43,2.3,2.18,2.05,1.93,1.8,1.68,1.55,1.43,1.3,1.02,0.75,0.0],
        [5.57,2.41,2.29,2.17,2.04,1.92,1.8,1.67,1.55,1.42,1.29,1.02,0.74,0.0],
        [5.57,2.4,2.29,2.16,2.04,1.91,1.79,1.66,1.54,1.42,1.28,1.01,0.74,0.0],
        [5.57,2.38,2.27,2.15,2.03,1.91,1.78,1.66,1.53,1.41,1.27,1.01,0.73,0.0],
        [5.56,2.37,2.26,2.15,2.02,1.9,1.77,1.65,1.52,1.4,1.26,1.0,0.73,0.0],
        [5.56,2.35,2.24,2.13,2.01,1.89,1.77,1.64,1.52,1.39,1.25,1.0,0.73,0.0],
        [5.56,2.34,2.23,2.12,2.0,1.88,1.76,1.64,1.51,1.39,1.23,1.0,0.72,0.0],
        [5.56,2.32,2.21,2.1,1.99,1.88,1.75,1.63,1.5,1.38,1.22,0.99,0.72,0.0],
        [5.56,2.31,2.2,2.09,1.98,1.86,1.74,1.62,1.5,1.37,1.21,0.99,0.71,0.0],
        [5.55,2.29,2.18,2.07,1.96,1.85,1.74,1.61,1.49,1.37,1.2,0.97,0.71,0.0],
        [5.55,2.28,2.17,2.06,1.95,1.84,1.73,1.6,1.48,1.36,1.19,0.96,0.7,0.0],
        [5.55,2.27,2.15,2.04,1.93,1.82,1.71,1.6,1.48,1.35,1.18,0.95,0.7,0.0],
        [5.55,2.25,2.14,2.03,1.92,1.81,1.7,1.59,1.47,1.34,1.17,0.94,0.7,0.0],
        [5.55,2.23,2.12,2.01,1.9,1.79,1.68,1.57,1.46,1.34,1.16,0.93,0.69,0.0],
        [5.55,2.22,2.11,2.0,1.89,1.78,1.67,1.56,1.45,1.33,1.15,0.92,0.69,0.0],
        [5.54,2.21,2.1,1.99,1.87,1.76,1.65,1.54,1.43,1.32,1.14,0.91,0.68,0.0],
        [5.53,2.17,2.06,1.95,1.84,1.74,1.62,1.52,1.41,1.3,1.11,0.89,0.66,0.0],
        [5.49,2.1,2.01,1.9,1.8,1.69,1.58,1.48,1.37,1.26,1.07,0.85,0.59,0.0],
        [5.46,2.02,1.93,1.85,1.75,1.64,1.54,1.43,1.33,1.22,1.03,0.82,0.53,0.0],
        [5.43,1.94,1.85,1.77,1.69,1.6,1.5,1.39,1.29,1.19,0.99,0.79,0.47,0.0],
        [5.39,1.86,1.78,1.69,1.61,1.53,1.44,1.35,1.25,1.14,0.95,0.75,0.4,0.0],
        [5.36,1.78,1.7,1.62,1.53,1.45,1.37,1.29,1.21,1.09,0.91,0.72,0.38,0.0],
        [5.33,1.7,1.62,1.54,1.46,1.38,1.3,1.22,1.13,1.02,0.86,0.68,0.37,0.0],
        [5.25,1.61,1.53,1.45,1.45,1.45,1.45,1.45,1.02,0.92,0.78,0.64,0.38,0.0],
        [5.06,1.47,1.38,1.29,1.19,1.19,1.19,1.19,1.19,0.83,0.73,0.62,0.43,0.0],
        [4.81,1.28,1.2,1.12,1.05,0.97,0.89,0.83,0.83,0.83,0.83,0.5,0.26,0.0]
    ];
    // Độ cao trần tầng 2 (m, tính từ mặt sàn) tại (x, z) — nội suy từ chính UPPER_PROFILE dùng để dựng lớp ốp, nên khớp trần nhìn thấy
    Collision.setHeadroom((function () {
        const K = 12, Z0 = 8, DZ = 0.5, PROF_Y0 = 3.7, FLOOR_Y = 3.4;
        const floorHalf = z => z <= 22 ? 1.95 : 1.95 - (z - 22) * (0.55 / 3);
        const rowHR = (i, z, ax) => {
            const row = UPPER_PROFILE[i], top = row[0];
            let px = 0, py = 0;
            for (let k = 0; k <= K; k++) {
                const x = k === K ? 0 : Math.max(0.02, Math.min(row[1 + k] - 0.05, floorHalf(z) - 0.02));
                const y = PROF_Y0 + (top - PROF_Y0) * k / K - 0.03 * k / K;
                if (k === 0 && ax >= x) return y - FLOOR_Y;               // sát chân vách
                if (k > 0 && ax >= x) return py + (y - py) * (px - ax) / Math.max(1e-6, px - x) - FLOOR_Y;
                px = x; py = y;
            }
            return py - FLOOR_Y;
        };
        return function (x, z) {
            const f = Math.max(0, Math.min(UPPER_PROFILE.length - 1.001, (z - Z0) / DZ));
            const i = Math.floor(f), t = f - i, ax = Math.abs(x);
            return rowHR(i, Z0 + i * DZ, ax) * (1 - t) + rowHR(i + 1, Z0 + (i + 1) * DZ, ax) * t;
        };
    })());
    function buildUpperDeckLining(parent) {
        const K = 12, Z0 = 8, DZ = 0.5, PROF_Y0 = 3.7, FLOOR_Y = 3.4;   // PROF_Y0: mức thấp nhất của bảng đo; FLOOR_Y: mặt sàn tầng 2
        const floorHalf = z => z <= 22 ? 1.95 : 1.95 - (z - 22) * (0.55 / 3);   // khớp hình sàn tầng 2 (upperShape)
        const ring = (row, z) => {
            const top = row[0], pts = [];
            const pt = k => {
                const h = row[1 + k];
                const x = k === K ? 0 : Math.max(0.02, Math.min(h - 0.05, floorHalf(z) - 0.02));
                const y = PROF_Y0 + (top - PROF_Y0) * k / K - 0.03 * k / K;
                return [x, y];
            };
            pts.push([-pt(0)[0], FLOOR_Y]);                                                  // chân tường trái (đúng mặt sàn)
            for (let k = 0; k <= K; k++) { const [x, y] = pt(k); pts.push([-x, y]); }       // tường trái từ sàn lên đỉnh trần
            for (let k = K - 1; k >= 0; k--) { const [x, y] = pt(k); pts.push([x, y]); }    // tường phải từ trần xuống sàn
            pts.push([pt(0)[0], FLOOR_Y]);                                                   // chân tường phải
            return pts;
        };
        const N = 2 * K + 3;
        const pos = [], uv = [], idx = [];
        UPPER_PROFILE.forEach((row, i) => {
            const z = Z0 + i * DZ;
            ring(row, z).forEach(([x, y], j) => { pos.push(x, y, z); uv.push(j / (N - 1), z); });
        });
        const S = UPPER_PROFILE.length;
        for (let i = 0; i < S - 1; i++) for (let j = 0; j < N - 1; j++) {
            const a = i * N + j, b = a + 1, c = a + N, d = c + 1;
            idx.push(a, c, b, b, c, d);
        }
        // hai vách chắn đầu/cuối (quạt tam giác quanh tâm mặt cắt)
        [0].forEach(i => {      // chỉ giữ vách phía sau; bỏ vách ở z=25 (tấm kem/vàng chắn ngang ngay chỗ cửa sổ buồng lái)
            const row = UPPER_PROFILE[i], z = Z0 + i * DZ;
            const base = pos.length / 3;
            pos.push(0, FLOOR_Y + (row[0] - FLOOR_Y) * 0.5, z); uv.push(0.115, z);
            ring(row, z).forEach(([x, y]) => { pos.push(x, y, z); uv.push(0.115, z); });
            for (let j = 0; j < N - 1; j++) idx.push(base, base + 1 + j, base + 2 + j);
        });
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        geo.setIndex(idx);
        geo.computeVertexNormals();

        // Texture: u chạy quanh mặt cắt (không lặp), v lặp mỗi 1 m dọc thân. Mỗi đoạn u = 1 mức độ cao.
        const cw = 26 * 32, ch = 512;
        const cv = document.createElement('canvas'); cv.width = cw; cv.height = ch;
        const c = cv.getContext('2d');
        c.fillStyle = '#c9bda4'; c.fillRect(0, 0, cw, ch);                                // tường kem
        c.fillStyle = '#a89a80'; c.fillRect(0, 0, 2 * 32, ch); c.fillRect(24 * 32, 0, 2 * 32, ch);   // chân tường / len tối
        c.fillStyle = '#d8cfba'; c.fillRect(11 * 32, 0, 4 * 32, ch);                      // trần sáng hơn
        c.fillStyle = 'rgba(0,0,0,0.10)'; c.fillRect(0, 0, cw, 3);                        // đường ghép tấm mỗi 1 m
        const rr = (x, y, w, h, r) => { c.beginPath(); if (c.roundRect) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h); c.fill(); };
        const win = (u0, u1) => {                                                         // cửa sổ: khung xám + trời xanh
            for (let n = 0; n < 2; n++) {                                                 // 2 cửa sổ mỗi mét (cách nhau 0.5 m)
                const y0 = 36 + n * 256, wh = 150, x0 = u0 * 32, ww = (u1 - u0) * 32;
                c.fillStyle = '#e5e7eb'; rr(x0 - 6, y0 - 6, ww + 12, wh + 12, 22);
                const sky = c.createLinearGradient(0, y0, 0, y0 + wh);
                sky.addColorStop(0, '#6fb1f2'); sky.addColorStop(1, '#d7ecff');
                c.fillStyle = sky; rr(x0, y0, ww, wh, 18);
                c.fillStyle = 'rgba(255,255,255,0.35)'; c.fillRect(x0 + 6, y0 + 8, ww - 12, 18);   // rèm kéo hờ
            }
        };
        win(6.2, 7.9); win(25 - 6.9, 25 - 5.2);
        const tex = new THREE.CanvasTexture(cv);
        tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.RepeatWrapping;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.92, side: THREE.DoubleSide });
        upperLining = new THREE.Mesh(geo, mat);
        parent.add(upperLining);

        // dải đèn LED dọc trần (3 đoạn) — vừa dưới đỉnh trần
        const ledMat = new THREE.MeshBasicMaterial({ color: 0xfff2cc });
        [[12.7, 16.2], [16.7, 20.2], [20.7, 24.3]].forEach(([za, zb]) => {
            const led = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.02, zb - za), ledMat);
            led.position.set(0, 5.47, (za + zb) / 2);
            parent.add(led);
        });
    }

    // -------------------------------------------------------------
    // CABIN INTERIOR PRECISELY FITTED INSIDE REAL BOEING 747
    // -------------------------------------------------------------
    function buildCabinInterior() {
        interiorGroup = new THREE.Group();
        interiorGroup.position.set(0, 6.5, 0);

        // Main Deck Parquet Wood Floor (Length: 54m, Width: 5.6m, Y: 0.75m)
        const floorMat = new THREE.MeshStandardMaterial({ color: 0x8b5a2b, roughness: 0.4 });
        const mainFloor = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.2, 49), floorMat);   // vừa lòng thân (nửa rộng vỏ ≥ 2.6)
        mainFloor.position.set(0, 0.75, -3.5);
        interiorGroup.add(mainFloor);
        const noseFloor = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.2, 6), floorMat);   // thu nhỏ để không thò ra khỏi vỏ mũi
        noseFloor.position.set(0, 0.75, 23.5);
        interiorGroup.add(noseFloor);

        // Upper Deck Floor (Length: 20m, Width: 4.4m, Y: 3.6m)
        // Sàn tầng 2 thu hẹp theo vỏ thân ở phía mũi (trước đây hai góc sàn thò ra ngoài vỏ, nhìn như 2 mảnh vàng)
        const upperShape = new THREE.Shape();
        [[-1.95, -8], [-0.65, -8], [-0.65, -12.5], [0.65, -12.5], [0.65, -8], [1.95, -8], [1.95, -22], [1.78, -23], [1.65, -24], [1.35, -25], [1.15, -25.5], [0.87, -26], [0.5, -26.5], [0, -26.72], [-0.5, -26.5], [-0.87, -26], [-1.15, -25.5], [-1.35, -25], [-1.65, -24], [-1.78, -23], [-1.95, -22]]   // khoét ô cầu thang ở giữa; phía mũi kéo dài tới tận đầu mũi, bo theo đúng chu vi vỏ (đo ở mặt sàn, thụt vào ~8 cm)
            .forEach(([px, py], i) => i ? upperShape.lineTo(px, py) : upperShape.moveTo(px, py));   // (x, -z)
        const upperFloor = new THREE.Mesh(
            new THREE.ExtrudeGeometry(upperShape, { depth: 0.2, bevelEnabled: false }),
            floorMat.clone());
        upperFloor.material.side = THREE.DoubleSide;
        {   // thảm xám xanh thay cho sàn gỗ (gỗ bị cháy sáng thành màu vàng chói); UV của ExtrudeGeometry = toạ độ mét → lặp mỗi 1 m
            const tc = document.createElement('canvas'); tc.width = tc.height = 64;
            const tg = tc.getContext('2d');
            tg.fillStyle = '#6b7280'; tg.fillRect(0, 0, 64, 64);
            for (let i = 0; i < 500; i++) { tg.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.10)'; tg.fillRect(Math.random() * 64, Math.random() * 64, 2, 2); }
            const carpet = new THREE.CanvasTexture(tc);
            carpet.wrapS = carpet.wrapT = THREE.RepeatWrapping;
            upperFloor.material.color.set(0xffffff);
            upperFloor.material.map = carpet;
            upperFloor.material.roughness = 0.95;
            upperFloor.material.needsUpdate = true;
        }
        upperFloor.rotation.x = -Math.PI / 2;
        upperFloor.position.set(0, 3.2, 0);     // mặt sàn tầng 2 ở Y = 3.4 (khớp Collision.FLOOR_UPPER = 9.9)
        interiorGroup.add(upperFloor);
        buildUpperDeckLining(interiorGroup);

        // Cầu thang THẲNG lên tầng 2 ở giữa cabin (đi được: xem collision.js → STAIR). 15 bậc đặc, cao 0.17 / sâu 0.30
        const stairMat = new THREE.MeshStandardMaterial({ color: 0xb98a4a, roughness: 0.5 });
        for (let k = 1; k <= 15; k++) {
            const h = 0.17 * k;
            const step = new THREE.Mesh(new THREE.BoxGeometry(1.3, h, 0.3), stairMat);
            step.position.set(0, 0.85 + h / 2, 8.0 + 0.3 * (k - 0.5));
            step.castShadow = step.receiveShadow = true;
            interiorGroup.add(step);
        }
        // tay vịn hai bên (thanh nghiêng + cột đứng)
        // Sửa: (1) cột đặt lùi vào trong mép ô khoét sàn (±0.65) → không còn cắm vào sàn / z-fight;
        //      (2) đỉnh cột = đúng tâm thanh tay vịn (trước đây cột nhô lên 0.085 so với thanh);
        //      (3) thanh tay vịn chạy đúng từ cột đầu đến cột cuối + nút bi ở hai đầu (trước đây thò ra 0.15 ở đỉnh thang).
        const railMat = new THREE.MeshStandardMaterial({ color: 0xd4af37, metalness: 0.7, roughness: 0.3 });
        const RAIL_X = 0.58;                        // mép bậc = ±0.65, mép lỗ sàn = ±0.65
        const RAIL_H = 0.86;                        // cao tay vịn so với mặt bậc
        const stepZ = k => 8.0 + 0.3 * (k - 0.5);   // tâm bậc k
        const stepTop = k => 0.85 + 0.17 * k;       // mặt bậc k
        const kLo = 1, kHi = 15;
        const rA = new THREE.Vector3(0, stepTop(kLo) + RAIL_H, stepZ(kLo));
        const rB = new THREE.Vector3(0, stepTop(kHi) + RAIL_H, stepZ(kHi));
        const rLen = rA.distanceTo(rB), rAng = Math.atan2(rB.y - rA.y, rB.z - rA.z);
        const capGeo = new THREE.SphereGeometry(0.045, 10, 8);
        [-RAIL_X, RAIL_X].forEach(rx => {
            const rail = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, rLen), railMat);
            rail.position.set(rx, (rA.y + rB.y) / 2, (rA.z + rB.z) / 2);
            rail.rotation.x = -rAng;
            interiorGroup.add(rail);
            [rA, rB].forEach(pt => {                // nút bi che đầu thanh
                const cap = new THREE.Mesh(capGeo, railMat);
                cap.position.set(rx, pt.y, pt.z);
                interiorGroup.add(cap);
            });
            for (let k = kLo; k <= kHi; k += 2) {
                const post = new THREE.Mesh(new THREE.BoxGeometry(0.04, RAIL_H, 0.04), railMat);
                post.position.set(rx, stepTop(k) + RAIL_H / 2, stepZ(k));
                interiorGroup.add(post);
            }
        });

        // --- 1. NOSE VIP LOUNGE (Phần Mũi Vòm Z = 22 to 27) ---
        const sofaMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.6 });
        const sofa = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 0.55, 16, 1, false, 0, Math.PI), sofaMat);
        sofa.position.set(0, 1.05, 24);
        sofa.rotation.x = Math.PI / 2;
        sofa.rotation.z = Math.PI;
        interiorGroup.add(sofa);

        const coffeeTable = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 0.4, 16), new THREE.MeshStandardMaterial({ color: 0xd4af37, metalness: 0.8 }));
        coffeeTable.position.set(0, 1.0, 22.2);
        interiorGroup.add(coffeeTable);

        const tvScreen = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.4, 0.1), new THREE.MeshBasicMaterial({ color: 0x0284c7 }));
        tvScreen.position.set(0, 2.2, 26.8);
        interiorGroup.add(tvScreen);

        // --- 2. CENTRAL DINING & ISLAND KITCHEN (Z = -6 to 6) ---
        const island = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.95, 1.4), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.2 }));
        island.position.set(0, 1.25, 4);
        const diningTable = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.85, 6.5), new THREE.MeshStandardMaterial({ color: 0x3e2723, roughness: 0.3 }));
        diningTable.position.set(0, 1.2, -4);
        interiorGroup.add(island, diningTable);

        // 10 ghế ăn cho 10 người chơi LAN (mặt ghế cao 45 cm so với sàn → ngồi được, phím B)
        const chairLegMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5 });
        function makeDiningChair(x, z, outward) {            // outward = +1 / -1: phía lưng ghế (xa bàn)
            const ch = new THREE.Group();
            const seat = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.07, 0.5), sofaMat);
            seat.position.set(0, 1.265, 0);
            const back = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.55, 0.5), sofaMat);
            back.position.set(outward * 0.245, 1.575, 0);
            ch.add(seat, back);
            [[-0.2, -0.2], [-0.2, 0.2], [0.2, -0.2], [0.2, 0.2]].forEach(([lx, lz]) => {
                const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.42, 0.05), chairLegMat);
                leg.position.set(lx, 1.06, lz);
                ch.add(leg);
            });
            ch.position.set(x, 0, z);
            return ch;
        }
        for (let i = 0; i < 5; i++) {
            interiorGroup.add(makeDiningChair(-1.25, -6 + i * 1.2, -1), makeDiningChair(1.25, -6 + i * 1.2, 1));
        }

        // TIVI đặt trên bàn đảo trắng, quay mặt về phía bàn ăn
        buildIslandTV(interiorGroup, 0, 1.25 + 0.475, 4);

        // (Sân BBQ / ghế tắm nắng / vách kính đã chuyển xuống mặt đất: xem buildGroundPatio)

        // --- 4. UPPER DECK MASTER BEDROOM SUITE (Z = 13 to 20, Y = 3.4) ---
        // giường kê sát bên trái (vỏ tầng 2 thấp dần ra hai bên), chừa lối đi bên phải tới buồng lái
        const kingBed = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.7, 2.6), new THREE.MeshStandardMaterial({ color: 0x475569 }));
        kingBed.position.set(-1.0, 3.7, 17);
        const headboard = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.55, 0.2), new THREE.MeshStandardMaterial({ color: 0xd4af37 }));   // thu nhỏ để không xuyên qua tường ốp tầng 2
        headboard.position.set(-1.0, 4.0, 18.3);
        interiorGroup.add(kingBed, headboard);

        // --- 5. BÀN LÀM VIỆC + PC (thay buồng lái cũ; Z = 22.5 → 24.5, sàn tầng 2 Y = 3.4) ---
        // bàn kê sát mũi, màn hình quay về phía -Z; ghế xoay đặt phía sau bàn (ngồi được: phím B khi đang ở tầng 2)
        buildWorkDesk(interiorGroup, -0.80, 3.4, 23.05);   // bàn đặt SÁT BÊN TRÁI ghế (không chắn lối đi dọc thân máy bay); ghế ở giữa, x = 0, quay mặt về phía cửa sổ

        // Warm Interior Lights
        [
            [0, 2.6, 23], [0, 2.6, 4], [0, 2.6, -4], [0, 2.6, -16],
            [0, 5.2, 17], [0, 5.0, 23.5]
        ].forEach(([x, y, z]) => {
            const pl = new THREE.PointLight(0xffecd2, 0.85, 14);
            pl.position.set(x, y, z);
            interiorGroup.add(pl);
            cabinLights.push(pl);
        });

        scene.add(interiorGroup);
    }

    // -------------------------------------------------------------
    // 5. VIEW MODES & X-RAY TOGGLE
    // -------------------------------------------------------------
function applyXray() {
        planeMats.forEach(p => {
            if (p.spec.order > 0 && p.spec.tex) return;
            if (p.spec.transparent) return;
            if (p.mat.opacity === 0.28) return; // Giữ nguyên kính cửa sổ nhìn xuyên 2 chiều
            p.mat.transparent = isXray;
            p.mat.opacity = isXray ? 0.18 : 1.0;
            p.mat.depthWrite = !isXray;
            p.mat.needsUpdate = true;
        });
        if (upperLining) {                       // lớp ốp tầng 2 cũng mờ đi khi bật X-Ray để còn nhìn xuyên vào trong
            upperLining.material.transparent = isXray;
            upperLining.material.opacity = isXray ? 0.18 : 1.0;
            upperLining.material.depthWrite = !isXray;
            upperLining.material.needsUpdate = true;
        }
    }

    window.toggleXray = function () {
        isXray = !isXray;
        document.getElementById('btn-xray').classList.toggle('active', isXray);
        applyXray();
    };

    const OUTSIDE_SPAWN = { x: 19, z: 8.6, yaw: Math.PI / 2 };   // yaw π/2 = nhìn về phía -X (thân máy bay, chân cầu thang)

    let walkSaved = null;   // vị trí đi bộ cuối cùng trước khi chuyển sang chế độ toàn cảnh
    window.setCameraMode = function (mode) {
        document.querySelectorAll('#btn-orbit, #btn-walk').forEach(b => b.classList.remove('active'));
        if (mode === 'orbit') {
            if (isWalkMode) {                                   // nhớ chỗ đang đứng (kể cả đang ngồi ghế/nằm/lái xe → lấy điểm đứng dậy) để quay lại đúng chỗ đó
                if (drivingVehId !== null) tryToggleVehicle();
                if (posture !== 'stand' && postureAnchor) standUp();
                walkSaved = { x: playerEye.x, y: playerEye.y, z: playerEye.z, level: walkLevel, yaw: euler.y };
                if (IS_CAMPUS) {                                  // màn ngoài trời rộng: đưa camera về ngay chỗ nhân vật đang đứng
                    const fy = playerEye.y - EYE_H;
                    orbitControls.target.set(playerEye.x, fy + 1, playerEye.z);
                    camera.position.set(playerEye.x + 20, fy + 24, playerEye.z + 30);
                }
            }
            posture = 'stand'; postureAnchor = null;
            isWalkMode = false;
            setPostureHint('');
            document.body.classList.remove('walking');
            document.getElementById('btn-orbit').classList.add('active');
            orbitControls.enabled = true;
            crosshair.style.display = 'none';
            if (isLocked) document.exitPointerLock();
            if (localAvatar) localAvatar.visible = IS_CAMPUS;      // màn ngoài trời: vẫn thấy nhân vật mình đứng đó khi xoay toàn cảnh
        } else {
            isWalkMode = true;
            document.body.classList.add('walking');
            document.getElementById('btn-walk').classList.add('active');
            orbitControls.enabled = false;
            crosshair.style.display = 'block';
            if (walkSaved) {                                    // quay lại từ chế độ toàn cảnh: về ĐÚNG chỗ cũ (tầng 2, trong phòng...), không phải đi lại từ dưới đất
                const w = walkSaved;
                walkLevel = w.level;
                playerEye.set(w.x, w.y, w.z);
                camera.position.copy(playerEye);
                velocity.set(0, 0, 0);
                euler.set(0, w.yaw, 0);
                bodyYaw = euler.y;
                camera.quaternion.setFromEuler(euler);
                camDistCur = 0.5;
                container.requestPointerLock();
                return;
            }
            if (IS_CAMPUS) { spawnInCampus(); container.requestPointerLock(); return; }
            // Xuất hiện NGOÀI TRỜI, trên lối đi trước chân cầu thang, quay mặt về phía máy bay
            const sp = Collision.unstick(OUTSIDE_SPAWN.x, OUTSIDE_SPAWN.z, 'ground');
            walkLevel = 'ground';
            playerEye.set(sp.x, Math.max(terrainH(sp.x, sp.z), padH(sp.x, sp.z)) + EYE_H, sp.z);
            camera.position.copy(playerEye);
            velocity.set(0, 0, 0);
            euler.set(0, OUTSIDE_SPAWN.yaw, 0);
            bodyYaw = euler.y;
            camera.quaternion.setFromEuler(euler);
            camDistCur = 3.4;
            container.requestPointerLock();
        }
    };

    window.toggleView = function () {
        viewMode = (viewMode === 'third') ? 'first' : 'third';
        const b = document.getElementById('btn-view');
        if (b) b.innerHTML = viewMode === 'third'
            ? '<span>🧍</span> Góc Nhìn: Ngoài Thân (V)'
            : '<span>👁️</span> Góc Nhìn: Mắt Nhìn (V)';
        if (viewMode === 'third') camDistCur = 0.5;
    };

    window.teleportPlayer = function (area) {
        // [x, z, tầng]
        const spots = {
            nose: [0, 25.2, 'cabin'],
            dining: [0, 0, 'cabin'],
            wing: [11, 12, 'ground'],      // sân BBQ ngoài trời
            upper: [0, 13, 'upper'],
            cockpit: [0, 20.5, 'upper'],
            desk: [0, 21.2, 'upper']
        };
        const sp = spots[area];
        if (!sp) return;
        posture = 'stand'; postureAnchor = null;
        const [x, z, level] = sp;
        const eyeY = Collision.feetAt(x, z, level) + EYE_H;

        if (isWalkMode) {
            walkLevel = level;
            const u = Collision.unstick(x, z, level);
            playerEye.set(u.x, eyeY, u.z);
            camera.position.copy(playerEye);
            velocity.set(0, 0, 0);
        } else {
            walkLevel = level;
            camera.position.set(x + 6, eyeY + 5, z + 9);
            orbitControls.target.set(x, eyeY, z);
        }
    };

    function getCurrentRoomName() {
        if (IS_CAMPUS) {
            const p = isWalkMode ? playerEye : camera.position;
            return (campus && campus.nameAt(p.x, p.z)) || 'Khuôn viên ngoài trời';
        }
        const ep = isWalkMode ? playerEye : camera.position;
        const z = ep.z;
        const y = ep.y;
        const x = Math.abs(ep.x);

        if (y > 10.5) {
            return (z > 21) ? "Góc Làm Việc Tầng 2" : "Phòng Ngủ Master Tầng 2";
        }
        if (x > 3.4 && y < 8) return "Sân BBQ Ngoài Trời";
        if (z > 19) return "Phòng Khách Mũi VIP";
        if (z > 8) return "Lối Vào Cửa L2";
        if (z > -8) return "Bếp Đảo & Bàn Tiệc";
        if (z > -24) return "Phòng Nghỉ Phụ / Bi-a";
        return "Sân Vườn Sinh Thái";
    }

    // -------------------------------------------------------------
    // 6. CONTROLS & ANIMATION LOOP
    // -------------------------------------------------------------
    // Bật/tắt bảng điều khiển trên điện thoại (menu / chat); mở cái này thì đóng cái kia
    window.toggleMobilePanel = function (cls) {
        const other = cls === 'm-menu' ? 'm-chat' : 'm-menu';
        document.body.classList.remove(other);
        document.body.classList.toggle(cls);
    };

    // Cảm ứng: cần điều khiển bên trái để đi, vuốt phần còn lại của màn hình để xoay nhìn
    function setupTouchControls() {
        const joy = document.getElementById('joy'), knob = document.getElementById('joy-knob');
        if (!joy) return;
        let joyId = null, lookId = null, lx = 0, ly = 0;
        const R = 52;                                        // bán kính kéo tối đa (px)
        function setJoy(t) {
            const b = joy.getBoundingClientRect();
            let dx = t.clientX - (b.left + b.width / 2), dy = t.clientY - (b.top + b.height / 2);
            const d = Math.hypot(dx, dy);
            if (d > R) { dx = dx / d * R; dy = dy / d * R; }
            knob.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
            touchMove.active = true; touchMove.x = dx / R; touchMove.y = dy / R;
        }
        function endJoy() { joyId = null; touchMove.active = false; touchMove.x = touchMove.y = 0; knob.style.transform = ''; }
        joy.addEventListener('touchstart', e => { e.preventDefault(); e.stopPropagation(); const t = e.changedTouches[0]; joyId = t.identifier; setJoy(t); }, { passive: false });
        joy.addEventListener('touchmove', e => {
            e.preventDefault();
            for (const t of e.changedTouches) if (t.identifier === joyId) setJoy(t);
        }, { passive: false });
        ['touchend', 'touchcancel'].forEach(n => joy.addEventListener(n, e => {
            for (const t of e.changedTouches) if (t.identifier === joyId) endJoy();
        }));

        // Bàn phím ảo: mỗi nút phát lại đúng phím thật (E, B, N, C, V, M, Shift) → dùng chung mọi xử lý của bàn phím
        const pad = document.getElementById('kb-pad'), kbT = document.getElementById('kb-toggle');
        const fireKey = (type, code) => document.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true }));
        if (kbT && pad) kbT.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); pad.classList.toggle('kb-hidden'); });
        if (pad) pad.querySelectorAll('button[data-key]').forEach(b => {
            const code = b.dataset.key;
            b.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); b.classList.add('on'); fireKey('keydown', code); });
            const up = e => { e.preventDefault(); b.classList.remove('on'); fireKey('keyup', code); };
            b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up); b.addEventListener('pointerleave', e => { if (b.classList.contains('on')) up(e); });
        });

        // vuốt trên cảnh 3D để xoay nhìn (chỉ khi đang Đi Bộ)
        container.addEventListener('touchstart', e => {
            if (!isWalkMode || lookId !== null) return;
            const t = e.changedTouches[0]; lookId = t.identifier; lx = t.clientX; ly = t.clientY;
            document.body.classList.remove('m-menu');
        }, { passive: true });
        container.addEventListener('touchmove', e => {
            if (!isWalkMode) return;
            for (const t of e.changedTouches) {
                if (t.identifier !== lookId) continue;
                euler.y -= (t.clientX - lx) * 0.005;
                euler.x -= (t.clientY - ly) * 0.005;
                euler.x = Math.max(-Math.PI / 2.3, Math.min(Math.PI / 2.3, euler.x));
                camera.quaternion.setFromEuler(euler);
                lx = t.clientX; ly = t.clientY;
            }
            e.preventDefault();
        }, { passive: false });
        ['touchend', 'touchcancel'].forEach(n => container.addEventListener(n, e => {
            for (const t of e.changedTouches) if (t.identifier === lookId) lookId = null;
        }));

        // bấm một nút trong menu xong thì tự đóng menu trên điện thoại
        const tb = document.getElementById('toolbar');
        if (tb) tb.addEventListener('click', e => { if (e.target.closest('.tool-btn')) document.body.classList.remove('m-menu'); });
    }

    // ---- Hành động / Emote: bấm G (hoặc nút ở thanh công cụ) → chọn một animation; di chuyển để dừng ----
    let emotePanel = null;
    function buildEmotePanel() {
        emotePanel = document.createElement('div');
        emotePanel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:60;display:none;' +
            'background:rgba(15,23,42,0.94);border:1px solid rgba(148,163,184,0.5);border-radius:14px;padding:14px;' +
            'width:min(560px,92vw);max-height:80vh;overflow:auto;color:#fff;font:600 14px sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.5)';
        const head = document.createElement('div');
        head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;font-size:16px';
        head.innerHTML = '<span>💃 Hành động (G để đóng · di chuyển để dừng)</span>';
        const x = document.createElement('button');
        x.textContent = '✕'; x.style.cssText = 'background:none;border:0;color:#fff;font-size:18px;cursor:pointer';
        x.onclick = () => window.toggleEmotePanel(false);
        head.appendChild(x); emotePanel.appendChild(head);
        const grid = document.createElement('div');
        grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px';
        ((window.HumanAnim && HumanAnim.EMOTES) || []).forEach(([name, label, icon]) => {
            const b = document.createElement('button');
            b.textContent = icon + ' ' + label;
            b.style.cssText = 'padding:9px 8px;border-radius:9px;border:1px solid rgba(148,163,184,.35);background:rgba(51,65,85,.8);color:#fff;font:600 13px sans-serif;cursor:pointer;text-align:left';
            b.onclick = () => window.playEmote(name);
            grid.appendChild(b);
        });
        emotePanel.appendChild(grid);
        document.body.appendChild(emotePanel);
    }
    window.toggleEmotePanel = function (force) {
        if (!emotePanel) buildEmotePanel();
        const show = (typeof force === 'boolean') ? force : emotePanel.style.display === 'none';
        emotePanel.style.display = show ? 'block' : 'none';
        if (show && document.exitPointerLock) document.exitPointerLock();
        else if (!show && isWalkMode && container.requestPointerLock) container.requestPointerLock();
    };
    window.playEmote = function (name) {
        window.toggleEmotePanel(false);
        if (!isWalkMode || posture !== 'stand' || !localRig || !localRig.human) {
            addChatMessage('Hệ Thống', '#f59e0b', 'Hãy vào chế độ Đi Bộ và đứng (không ngồi/nằm) để làm hành động.');
            return;
        }
        if (localRig.anim) HumanAnim.stop(localRig);
        myEmote = name;
    };

    function setupPostureKeys() {
        const swivelKey = (e, down) => {
            if (e.code !== 'ArrowLeft' && e.code !== 'ArrowRight' && e.code !== 'ArrowUp') return;
            const t = e.target && e.target.tagName;
            if (t === 'INPUT' || t === 'TEXTAREA') return;
            if (e.code === 'ArrowUp') { leanHeld = down; if (down && posture === 'sit' && postureAnchor && postureAnchor.swivel) e.preventDefault(); return; }
            const v = down ? 1 : 0;
            if (e.code === 'ArrowLeft') swivelLeft = v; else swivelRight = v;
            swivelTurn = swivelLeft - swivelRight;
            if (down && posture === 'sit' && postureAnchor && postureAnchor.swivel) e.preventDefault();
        };
        let swivelLeft = 0, swivelRight = 0;
        document.addEventListener('keydown', e => swivelKey(e, true));
        document.addEventListener('keyup', e => swivelKey(e, false));
        window.swivelChair = function (dir) { swivelTurn = dir; };           // cho nút cảm ứng (nếu cần)
        document.addEventListener('keydown', e => {
            if (!e.repeat && e.code === 'KeyH' && posture === 'lie') { const t0 = e.target && e.target.tagName; if (t0 !== 'INPUT' && t0 !== 'TEXTAREA') window.toggleLieStyle(); return; }
            if (e.repeat || (e.code !== 'KeyB' && e.code !== 'KeyN')) return;
            const t = e.target && e.target.tagName;
            if (t === 'INPUT' || t === 'TEXTAREA') return;
            const m = document.getElementById('modal-join');
            if (m && getComputedStyle(m).display !== 'none') return;        // chưa vào game
            window.togglePosture(e.code === 'KeyB' ? 'sit' : 'lie');
        });
    }

    function setupControls() {
        setupTouchControls();
        setupAudioUI();
        setupPostureKeys();
        document.addEventListener('pointerlockchange', () => {
            isLocked = (document.pointerLockElement === container);
        });

        container.addEventListener('click', () => {
            if (isWalkMode && !isLocked) container.requestPointerLock();
        });

        document.addEventListener('mousemove', (e) => {
            if (!isWalkMode || !isLocked) return;
            if (IS_CAMPUS && drivingVehId !== null) {
                carCamYawOffset -= (e.movementX || 0) * 0.003;
                carCamPitch = Math.max(0.06, Math.min(0.95, carCamPitch + (e.movementY || 0) * 0.0025));
                carCamIdleT = 0;
                return;
            }
            euler.y -= (e.movementX || 0) * 0.0025;
            euler.x -= (e.movementY || 0) * 0.0025;
            euler.x = Math.max(-Math.PI / 2.3, Math.min(Math.PI / 2.3, euler.x));
            camera.quaternion.setFromEuler(euler);
        });

        // Lăn chuột: kéo gần/xa camera (góc nhìn thứ ba)
        container.addEventListener('wheel', (e) => {
            if (!isWalkMode) return;
            if (IS_CAMPUS && drivingVehId !== null) {
                carCamDist = Math.max(3.5, Math.min(12.0, carCamDist + Math.sign(e.deltaY) * 0.5));
                e.preventDefault();
                return;
            }
            if (viewMode !== 'third') return;
            camDist = Math.max(1.2, Math.min(8, camDist + Math.sign(e.deltaY) * 0.4));
            e.preventDefault();
        }, { passive: false });

        document.addEventListener('keydown', (e) => {
            if (e.code === 'KeyE' && !e.repeat) {
                const t = e.target && e.target.tagName;
                if (t !== 'INPUT' && t !== 'TEXTAREA') {
                    if (IS_CAMPUS) tryToggleVehicle();
                    else tryToggleDoor();
                }
            }
            if (e.code === 'KeyT' && !e.repeat) {
                const t = e.target && e.target.tagName;
                if (t !== 'INPUT' && t !== 'TEXTAREA' && IS_CAMPUS && isWalkMode && posture === 'stand') { e.preventDefault(); openStreetDialog(); }
            }
            if (e.code === 'KeyZ' && !e.repeat) {
                const t = e.target && e.target.tagName;
                if (t !== 'INPUT' && t !== 'TEXTAREA' && IS_CAMPUS && isWalkMode && drivingVehId === null) window.toggleSwim();
            }
            if (e.code === 'KeyC' && !e.repeat) {
                const t = e.target && e.target.tagName;
                if (t !== 'INPUT' && t !== 'TEXTAREA' && isWalkMode && posture === 'stand' && drivingVehId === null) crouchWanted = !crouchWanted;
            }
            if (e.code === 'KeyF' && !e.repeat) {
                const t = e.target && e.target.tagName;
                if (t !== 'INPUT' && t !== 'TEXTAREA') toggleWindshield();
            }
            if (e.code === 'KeyG' && !e.repeat) {
                const t = e.target && e.target.tagName;
                if (t !== 'INPUT' && t !== 'TEXTAREA' && isWalkMode && drivingVehId === null) window.toggleEmotePanel();
            }
            if (e.code === 'KeyV' && !e.repeat) {
                const t = e.target && e.target.tagName;
                if (t !== 'INPUT' && t !== 'TEXTAREA' && drivingVehId === null) window.toggleView();
            }
            { const tt = e.target && e.target.tagName; if (tt === 'INPUT' || tt === 'TEXTAREA' || tt === 'SELECT') return; }   // đang gõ chat: không đi bộ / lái xe
            switch (e.code) {
                case 'KeyW': moveState.forward = true; break;
                case 'KeyS': moveState.backward = true; break;
                case 'KeyA': moveState.left = true; break;
                case 'KeyD': moveState.right = true; break;
                case 'ShiftLeft': case 'KeyR': runKey.on = true; break;     // chạy: Shift TRÁI hoặc R (Shift phải bị bỏ vì giữ 8 giây Windows hiện hộp thoại Filter Keys)
            }
        });

        // Mất focus (Alt-Tab, bấm ra ngoài, mở chat...) thì trình duyệt không gửi sự kiện nhả phím → nhân vật/xe cứ chạy mãi. Dừng hẳn khi đó.
        window.addEventListener('blur', stopMoving);
        document.addEventListener('visibilitychange', () => { if (document.hidden) stopMoving(); });
        document.getElementById('chat-input').addEventListener('focus', stopMoving);
        document.addEventListener('keyup', (e) => {
            switch (e.code) {
                case 'KeyW': moveState.forward = false; break;
                case 'KeyS': moveState.backward = false; break;
                case 'KeyA': moveState.left = false; break;
                case 'KeyD': moveState.right = false; break;
                case 'ShiftLeft': case 'KeyR': runKey.on = false; break;
            }
        });
    }

    // Nhân vật của chính mình (thấy được khi ở góc nhìn thứ ba)
    function ensureLocalAvatar() {
        if (localAvatar) return;
        const g = new THREE.Group();
        const body = makeAvatarBody(myGender, myColor, myHair, myHairColor, mySkin);
        g.add(body);
        localRig = body.userData.rig || null;
        localAvatar = g;
        if (IS_CAMPUS) g.add(makePin(myColor));
        scene.add(g);
    }

    // Chấm đánh dấu vị trí người chơi: kích thước cố định trên màn hình nên vẫn thấy khi camera ở rất xa
    function makePin(color) {
        const c = document.createElement('canvas'); c.width = c.height = 64;
        const x = c.getContext('2d');
        x.beginPath(); x.arc(32, 32, 24, 0, 6.2832); x.fillStyle = color || '#38bdf8'; x.fill();
        x.lineWidth = 6; x.strokeStyle = '#fff'; x.stroke();
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true }));
        sp.material.sizeAttenuation = false;
        sp.scale.set(0.05, 0.05, 1);
        sp.position.set(0, 2.9, 0);
        sp.renderOrder = 50;
        sp.userData.isPin = true;
        return sp;
    }

    function updateLocalAvatar(delta, speed, feetY) {
        ensureLocalAvatar();
        const g = localAvatar;
        // chân đặt đúng mặt sàn (không bị nhún theo độ mượt của mắt)
        g.position.set(playerEye.x, playerEye.y - EYE_H, playerEye.z);
        g.rotation.y = bodyYaw;
        avatarPlaced = true;
        const leaning = leanAmt > 0.001 && posture === 'sit';
        if (leaning) {      // thò đầu ra cửa sổ: nhân vật ĐỨNG DẬY (chân chạm sàn tầng 2) rồi gập người qua bậu cửa; hông lùi lại sao cho ĐẦU đúng giữa ô cửa
            const fx = -Math.sin(bodyYaw), fz = -Math.cos(bodyYaw), HIP_TO_HEAD = 0.56;
            const tx = WS.headX - fx * HIP_TO_HEAD, tz = WS.headZ - fz * HIP_TO_HEAD;
            g.position.x += (tx - g.position.x) * leanAmt;
            g.position.z += (tz - g.position.z) * leanAmt;
            g.position.y += (Collision.FLOOR_UPPER - g.position.y) * leanAmt;     // gốc về mặt sàn (đang ngồi gốc bị hạ 0.36 m)
        }
        if (deskChairBase) {        // ghế ở yên tại bàn (người đứng dậy gập người, không kéo ghế xuyên vào vỏ máy bay)
            deskChairBase.position.x = 0;
            deskChairBase.position.z = DESK_SEAT_Z;
        }
        const holder = g.children[0];
        if (holder) holder.rotation.x = (posture === 'lie') ? Math.PI / 2 : 0;
        const cr = posture === 'stand' ? crouchAmt : 0;
        if (myEmote && (swimming || jumpPhase || posture !== 'stand' || speed > 0.5 || (window.HumanAnim && HumanAnim.finished(localRig)))) myEmote = null;
        const animated = driveRig(localRig, delta, {
            state: (posture === 'sit' && !(leaning && leanAmt > 0.3)) ? 'sit' : posture === 'lie' ? 'lie' : ((swimming || jumpPhase || myEmote || (localTalker.talkN > 0 && speed < 0.5 && cr < 0.5)) ? 'emote' : 'stand'),
            speed: speed, crouch: cr, emote: swimming ? (speed > 0.3 ? 'Swim_Fwd_Loop' : 'Swim_Idle_Loop') : (jumpClipName() || myEmote || (localTalker.talkN > 0 ? TALK_CLIP : null)),
            manual: posture === 'sit' && !!(postureAnchor && postureAnchor.floor)
        });
        leanRig(localRig, animated ? leanAmt : 0);       // luôn gọi (kể cả k = 0) để trả xương sống về dáng gốc khi đứng dậy
        if (holder) holder.position.y = (localRig && localRig.human && !animated) ? -CROUCH_ROOT_DROP * cr : 0;   // gốc hạ xuống, chân vẫn chạm sàn
        if (animated) {
            // animation đã lo toàn bộ dáng người
        } else if (localRig && posture === 'sit') {
            poseSit(localRig, postureAnchor && postureAnchor.floor);
        } else if (localRig && posture === 'lie') {
            poseLie(localRig, lieStyle);
        } else if (localRig) {
            const amp = Math.min(1, speed / 2.0) * 0.8;
            localWalkPhase += Math.min(12, 3.5 + 1.8 * speed) * Math.min(1, speed / 0.5) * delta;
            const sw = Math.sin(localWalkPhase) * amp;
            animateRig(localRig, localWalkPhase, amp, Math.min(1, Math.max(0, (speed - 3.6) / 2)), cr);
        }
    }

    // Đặt camera: góc nhìn thứ nhất = tại mắt; thứ ba = lùi ra sau/đầu, không xuyên tường
    function updateWalkCamera(delta, feetY) {
        camera.quaternion.setFromEuler(euler);
        const lying = posture === 'lie' && postureAnchor;
        if (viewMode === 'first') {
            if (lying) {                                  // nằm: mắt ở chỗ đầu người nằm
                const a = postureAnchor;
                camera.position.set(a.x + Math.sin(a.yaw) * 1.5, a.y + 0.28, a.z + Math.cos(a.yaw) * 1.5);
            } else { camera.position.copy(playerEye); camera.position.y -= (EYE_H - Collision.EYE_CROUCH) * (posture === 'stand' ? crouchAmt : 0); }
            if (localAvatar) localAvatar.visible = false;
            return;
        }
        // Điểm xoay quanh đầu, hơi lệch phải (qua vai) cho dễ nhìn phía trước
        const pivot = lying
            ? _tmpV.set(postureAnchor.x + Math.sin(postureAnchor.yaw) * 0.9, postureAnchor.y + 0.35, postureAnchor.z + Math.cos(postureAnchor.yaw) * 0.9)
            : _tmpV.set(playerEye.x, playerEye.y + 0.1 - (EYE_H - Collision.EYE_CROUCH) * (posture === 'stand' ? crouchAmt : 0), playerEye.z);
        const camCan = posture !== 'stand' ? Collision.canView : Collision.canStand;
        _back.set(0, 0, 1).applyQuaternion(camera.quaternion);   // hướng "sau lưng" theo tầm nhìn

        // Tìm khoảng cách xa nhất không xuyên tường (dùng chính hệ va chạm của người chơi)
        let maxD = camDist, lastOk = 0;
        const STEP = 0.15;
        for (let d = STEP; d <= camDist + 1e-6; d += STEP) {
            const cx = pivot.x + _back.x * d, cz = pivot.z + _back.z * d;
            if (camCan(cx, cz, walkLevel)) lastOk = d; else break;
        }
        maxD = leanAmt > 0.3 ? camDist : Math.min(camDist, lastOk);   // đang thò đầu ra cửa sổ: camera tự do (ra ngoài vỏ) để nhìn thấy người
        camDistCur += (maxD - camDistCur) * Math.min(1, delta * (maxD < camDistCur ? 30 : 8));
        const D = Math.min(camDistCur, maxD + 0.05);

        camera.position.set(pivot.x + _back.x * D, pivot.y + _back.y * D, pivot.z + _back.z * D);
        // không chui xuống sàn, không lên quá trần cabin
        const minY = feetY + 0.25;
        // tầng 2: trần vỏ 747 cao ~2.1 m so với sàn (đã hạ sàn 0.3 m) → camera phải nằm DƯỚI mái, không thì thấy mái trắng bên ngoài
        let maxY = walkLevel === 'ground' ? 1e9 : (walkLevel === 'upper' ? Math.min(feetY + 1.7, Collision.FLOOR_UPPER + 1.55) : feetY + 2.25);
        if (leanAmt > 0.3) maxY = 1e9;
        else if (walkLevel === 'upper') {     // trần cong thấp ở hai bên: camera ngôi thứ ba không được chui lên trên trần
            const hrc = Collision.headroom(camera.position.x, camera.position.z, 'upper');
            if (isFinite(hrc)) maxY = Math.min(maxY, Collision.FLOOR_UPPER + hrc - 0.08);
        }
        camera.position.y = Math.max(minY, Math.min(maxY, camera.position.y));

        // Camera quá sát đầu → ẩn nhân vật để không bị che tầm nhìn
        localAvatar.visible = D > 0.7;
    }

    // ---------------------------------------------------------------
    // TƯ THẾ: ngồi ghế (B) khi đứng gần ghế / nằm giường tầng 2 hoặc ghế phơi nắng ngoài sân (N) khi đứng gần
    // ---------------------------------------------------------------
    const SIT_DROP = -0.36;               // hạ gốc nhân vật khi ngồi (hông thấp xuống ngang mặt ghế)
    const LIE_LIFT = 0.08;                // nâng gốc nhân vật khi nằm (lưng nằm trên mặt ghế dài)
    const LOUNGER_TOP = 0.40;             // mặt ghế dài tắm nắng (khớp buildGroundPatio)
    const SEATS = [];                     // 10 ghế bàn ăn (khớp buildCabinInterior)
    for (let i = 0; i < 5; i++) [-1, 1].forEach(sg => SEATS.push({ x: sg * 1.31, z: -6 + i * 1.2, yaw: sg < 0 ? -Math.PI / 2 : Math.PI / 2, ex: sg * 2.05 }));
    const DESK_SEAT_Z = 23.05;            // ghế xoay bàn làm việc tầng 2
    const LOUNGERS = [{ x: 14.5, z: 16.5, ex: 13.3 }, { x: 16.5, z: 16.5, ex: 17.7 }];   // tâm 2 ghế dài: (PX+3.5, PX+5.5; PZ+1.5)
    const BED = { x: -1.0, z: 17, top: 0.65 };   // giường master tầng 2 (khớp buildCabinInterior: tâm x -1.0, z 17; mặt nệm cao 0.65 m so với sàn)
    // Giường tầng 2: 2 người nằm cạnh nhau + 8 người ngồi (4 dọc mép phải, 2 ở cuối giường, 2 hàng trong), mặt nệm cao BED.top
    const BED_LIE = [{ x: -1.4 }, { x: -0.6 }];
    const BED_SIT = [
        { x: -0.45, z: 16.00, yaw: -Math.PI / 2 }, { x: -0.45, z: 16.65, yaw: -Math.PI / 2 },   // mép phải, quay mặt ra lối đi
        { x: -0.45, z: 17.30, yaw: -Math.PI / 2 }, { x: -0.45, z: 17.95, yaw: -Math.PI / 2 },
        { x: -1.40, z: 16.05, yaw: 0 },            { x: -0.85, z: 16.05, yaw: 0 },              // cuối giường, quay mặt về -Z
        { x: -1.60, z: 16.75, yaw: Math.PI, floor: true }, { x: -1.10, z: 16.75, yaw: Math.PI, floor: true }   // hàng trong: ngồi trên nệm, duỗi chân về +Z
    ];
    const SIT_RANGE = 1.5, LIE_RANGE = 2.2;      // khoảng cách tối đa (m) từ người chơi tới tâm ghế / giường để được ngồi / nằm

    // Tất cả chỗ ngồi / nằm. cx, cz = tâm đồ vật dùng để đo khoảng cách; x, z, y, yaw = vị trí nhân vật khi ngồi/nằm.
    function postureAnchors(kind) {
        const A = [];
        if (IS_CAMPUS) return A;
        if (kind === 'sit') {
            SEATS.forEach(s => A.push({ cx: s.x, cz: s.z, range: SIT_RANGE, x: s.x, z: s.z, y: Collision.FLOOR_CABIN + SIT_DROP, yaw: s.yaw, level: 'cabin', exit: { x: s.ex, z: s.z, level: 'cabin' } }));
            A.push({ cx: 0, cz: DESK_SEAT_Z, range: 2.2, x: 0, z: DESK_SEAT_Z, y: Collision.FLOOR_UPPER + SIT_DROP, yaw: Math.PI, swivel: true, level: 'upper', exit: { x: 0, z: 21.9, level: 'upper' } });   // ngồi quay mặt về cửa sổ (+Z); ←/→ xoay sang bàn; đứng dậy lùi ra lối đi
            BED_SIT.forEach(b => A.push({ cx: b.x, cz: b.z, range: SIT_RANGE + 0.3, x: b.x, z: b.z, y: Collision.FLOOR_UPPER + (BED.top - 0.45) + SIT_DROP, yaw: b.yaw, floor: !!b.floor, bed: true, level: 'upper', exit: { x: 0.45, z: b.z, level: 'upper' } }));
        } else {
            // nằm ngửa dọc ghế / giường, đầu hướng +Z; gốc nhân vật (gót chân) lùi 0.875 m so với tâm
            LOUNGERS.forEach(l => A.push({ cx: l.x, cz: l.z, range: LIE_RANGE, x: l.x, z: l.z - 0.875, y: LOUNGER_TOP + LIE_LIFT, yaw: 0, level: 'ground', exit: { x: l.ex, z: l.z, level: 'ground' } }));
            BED_LIE.forEach(b => A.push({ cx: b.x, cz: BED.z, range: LIE_RANGE, x: b.x, z: BED.z - 0.875, y: Collision.FLOOR_UPPER + BED.top + LIE_LIFT, yaw: 0, bed: true, level: 'upper', exit: { x: 0.45, z: BED.z, level: 'upper' } }));
        }
        return A;
    }

    // Chỗ ngồi/nằm trong tầm với: cùng tầng với người chơi và trong phạm vi range (xa hơn thì bỏ qua, không dịch chuyển)
    function nearbyAnchors(kind) {
        return postureAnchors(kind).filter(a => a.level === walkLevel && Math.hypot(a.cx - playerEye.x, a.cz - playerEye.z) <= a.range);
    }
    function isAnchorTaken(kind, a) {
        const rps = Object.values(remotePlayers);
        if (rps.some(rp => rp.state === kind && Math.hypot(rp.targetPos.x - a.x, rp.targetPos.z - a.z) < 0.3)) return true;
        if (!a.bed) return false;
        // Giường: chỗ nằm và chỗ ngồi loại trừ nhau — người nằm chiếm cả một dải dọc giường (cùng cột x), người ngồi chiếm cột x của mình
        const onBed = rp => rp.targetPos.y > 8.5 && rp.targetPos.x > -1.95 && rp.targetPos.x < -0.05 && rp.targetPos.z > 15.5 && rp.targetPos.z < 18.5;
        const other = kind === 'sit' ? 'lie' : 'sit';
        return rps.some(rp => rp.state === other && onBed(rp) && Math.abs(rp.targetPos.x - a.x) < 0.5);
    }

    // Gợi ý phím trên màn hình: hiện khi đứng gần ghế (B) hoặc giường / ghế phơi nắng (N)
    let postureHintEl = null;
    function setPostureHint(html) {
        if (!postureHintEl) {
            if (!html) return;
            postureHintEl = document.createElement('div');
            postureHintEl.style.cssText = 'position:fixed;left:50%;bottom:16%;transform:translateX(-50%);z-index:30;pointer-events:none;' +
                'background:rgba(15,23,42,0.85);color:#fff;padding:8px 16px;border-radius:10px;font:600 15px sans-serif;' +
                'border:1px solid rgba(148,163,184,0.45);display:none;white-space:nowrap';
            document.body.appendChild(postureHintEl);
        }
        postureHintEl.style.display = html ? 'block' : 'none';
        if (html) postureHintEl.innerHTML = html;
    }
    const keyCap = k => '<span style="background:#f59e0b;color:#111;border-radius:5px;padding:1px 8px;margin:0 3px">' + k + '</span>';
    window.doJump = function () { if (IS_CAMPUS && isWalkMode && drivingVehId === null) jumpWant = true; };
    document.addEventListener('keydown', (e) => {
        if (e.code !== 'Space') return;
        const t = e.target && e.target.tagName;
        if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') return;
        e.preventDefault();                                   // không cuộn trang / không "bấm" nút đang được chọn
        if (IS_CAMPUS && isWalkMode && drivingVehId !== null) { driveBrake = true; return; }
        if (!e.repeat) window.doJump();
    });
    document.addEventListener('keyup', (e) => {
        if (e.code !== 'Space') return;
        driveBrake = false;
        const t = e.target && e.target.tagName;
        if (t !== 'INPUT' && t !== 'TEXTAREA' && t !== 'SELECT') e.preventDefault();
    });
    window.toggleSwim = function () {
        swimAllowed = !swimAllowed;
        const b = document.getElementById('btn-swim'); if (b) b.innerHTML = '<span>🏊</span> Bơi: ' + (swimAllowed ? 'Bật' : 'Tắt') + ' (Z)';
        const s = document.getElementById('swim-btn'); if (s) { s.classList.toggle('lit', swimAllowed); s.querySelector('small').textContent = swimAllowed ? 'Bật' : 'Tắt'; }
        const kz = document.getElementById('kb-z'); if (kz) kz.classList.toggle('lit', swimAllowed);
        if (typeof bootMsg === 'function') bootMsg(swimAllowed ? '🏊 Chế độ bơi: BẬT — đi vào mặt nước để bơi' : '🚶 Chế độ bơi: TẮT — mặt nước là vật cản (đang ở dưới nước thì vẫn bơi vào bờ được)');
    };
    function updatePostureHint() {
        if (!isWalkMode) { setPostureHint(''); return; }
        if (IS_CAMPUS && carHintTimer > 0 && carHintMsg) { setPostureHint(carHintMsg); return; }
        if (IS_CAMPUS && drivingVehId !== null) {
            const m = window.Vehicles && Vehicles.getVehicle(drivingVehId);
            const kmh = m ? Math.round(Math.abs(m.v) * 3.6) : 0;
            setPostureHint('🚗 ' + kmh + ' km/h · ' + keyCap('W/S') + ' ga/lùi · ' + keyCap('A/D') + ' lái · ' + keyCap('Space') + ' phanh · ' + keyCap('E') + ' xuống xe');
            return;
        }
        if (posture !== 'stand') { setPostureHint((postureAnchor && postureAnchor.swivel ? keyCap('←') + keyCap('→') + ' xoay ghế · ' : '') + (posture === 'lie' ? keyCap('H') + (lieStyle ? ' nằm duỗi tay · ' : ' kê tay sau gáy · ') : '') + 'Bấm ' + keyCap('W A S D') + ' để đứng dậy'); return; }
        if (IS_CAMPUS) {
            const sb = document.getElementById('swim-btn'); if (sb) { sb.classList.toggle('lit', swimAllowed); sb.querySelector('small').textContent = swimAllowed ? 'Bật' : 'Tắt'; }
            const kz = document.getElementById('kb-z'); if (kz) kz.classList.toggle('lit', swimAllowed);
            const nearCar = (posture === 'stand' && window.Vehicles) ? Vehicles.nearestDrivable(playerEye.x, playerEye.z, CAR_ENTER_DIST) : null;
            if (nearCar) {
                if (nearCar.m.driverId && nearCar.m.driverId !== myId) setPostureHint('🚗 Xe đang có người lái');
                else setPostureHint('🚗 Nhấn ' + keyCap('E') + ' để lên xe');
                return;
            }
            if (swimming) { setPostureHint('🏊 Đang bơi · ' + keyCap('Z') + ' bật/tắt bơi · ' + keyCap('R') + ' hoặc ' + keyCap('⇧') + ' (trái) bơi nhanh'); return; }
        }
        if (nearbyAnchors('sit').some(a => !isAnchorTaken('sit', a))) { setPostureHint('Bấm ' + keyCap('B') + ' để ngồi'); return; }
        if (nearbyAnchors('lie').some(a => !isAnchorTaken('lie', a))) { setPostureHint('Bấm ' + keyCap('N') + ' để nằm'); return; }
        const kbc = document.getElementById('kb-c'); if (kbc) kbc.classList.toggle('lit', crouchWanted);
        if (crouchWanted) { setPostureHint('Đang cúi — bấm ' + keyCap('C') + ' để đứng thẳng'); return; }
        if (crouchAmt > 0.15) { setPostureHint('Trần thấp — tự động cúi (bấm ' + keyCap('C') + ' để cúi thêm)'); return; }
        setPostureHint('');
    }

    function standUp() {
        if (posture === 'stand' || !postureAnchor) { posture = 'stand'; return; }
        const ex = postureAnchor.exit;
        posture = 'stand';
        postureAnchor = null;
        leanAmt = 0;
        walkLevel = ex.level;
        const u = Collision.unstick(ex.x, ex.z, ex.level);
        let fy = Collision.feetAt(u.x, u.z, ex.level);
        if (ex.level === 'ground') fy = Math.max(fy, terrainH(u.x, u.z), padH(u.x, u.z));
        playerEye.set(u.x, fy + EYE_H, u.z);
        velocity.set(0, 0, 0);
        euler.x = 0;
        camDistCur = 0.5;
    }

    window.togglePosture = function (kind) {
        if (posture !== 'stand') { const same = posture === kind; standUp(); if (same) return; }
        if (!isWalkMode) return;                       // chưa ở chế độ đi bộ: bỏ qua (không tự dịch chuyển nhân vật)
        const near = nearbyAnchors(kind);
        if (!near.length) return;                      // đứng xa ghế / giường: bỏ qua
        const free = near.filter(a => !isAnchorTaken(kind, a));
        if (!free.length) {
            addChatMessage('Hệ Thống', '#f59e0b', kind === 'sit' ? 'Ghế này đã có người ngồi!' : 'Chỗ nằm này đã có người!');
            return;
        }
        free.sort((a, b) => Math.hypot(a.cx - playerEye.x, a.cz - playerEye.z) - Math.hypot(b.cx - playerEye.x, b.cz - playerEye.z));
        const a = free[0];
        postureAnchor = a;
        posture = kind;
        walkLevel = a.level;
        playerEye.set(a.x, a.y + EYE_H, a.z);
        euler.set(kind === 'lie' ? 0.6 : 0, a.yaw, 0);
        bodyYaw = a.yaw;
        velocity.set(0, 0, 0);
        camDistCur = 0.5;
        if (isLocked === false && container.requestPointerLock) container.requestPointerLock();
    };

    // Hai kiểu nằm: 0 = duỗi thẳng, tay xuôi/đặt lên bụng · 1 = kê hai tay sau gáy (người chơi bấm H để đổi, nhớ lựa chọn cho lần nằm sau)
    let lieStyle = 0;
    window.toggleLieStyle = function () { if (posture === 'lie') lieStyle = lieStyle ? 0 : 1; };
    function setRemoteState(rp, st) {
        rp.lieStyle = (st === 'lie:head') ? 1 : 0;
        rp.state = (typeof st === 'string' && st.indexOf('lie') === 0) ? 'lie' : st;
    }
    // Kê tay sau gáy: đặt xương bằng HƯỚNG trong không gian mô hình (đối xứng trái/phải tự động) thay vì cộng góc xoay
    //   cánh tay trên chỉ ra phía đầu, hơi dang ra; cẳng tay gập lại, bàn tay khép sau/dưới gáy
    const LIE_HEAD = { upper: [0.62, 0.78, 0.04], hand: [0.045, 0.085, -0.10] };   // [x(ra ngoài), y(về phía đầu), z(ra trước mặt)] / vị trí bàn tay so với xương đầu
    const _hv = new THREE.Vector3(), _hq = new THREE.Quaternion(), _hq2 = new THREE.Quaternion(), _hq3 = new THREE.Quaternion();
    function aimBone(rig, bone, child, dirLocal) {
        const m = rig.model;
        let root = m; while (root.parent && !root.parent.isScene) root = root.parent;
        root.updateMatrixWorld(true);
        const cur = child.getWorldPosition(new THREE.Vector3()).sub(bone.getWorldPosition(new THREE.Vector3())).normalize();
        const tgt = dirLocal.clone().normalize().applyQuaternion(m.getWorldQuaternion(_hq));
        const dq = _hq2.setFromUnitVectors(cur, tgt);
        const bq = bone.getWorldQuaternion(_hq3);
        const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
        bone.quaternion.copy(pq.multiply(dq.multiply(bq)));
        bone.updateMatrixWorld(true);
    }
    function poseLie(rig, style) {
        animateRig(rig, 0, 0, 0);                         // chân duỗi thẳng, tay xuôi theo thân
        if (!rig || !rig.human || style !== 1) return;
        const m = rig.model, head = m.getObjectByName('Head');
        if (!head) return;
        ['l', 'r'].forEach(sd => {
            const up = m.getObjectByName('upperarm_' + sd), lo = m.getObjectByName('lowerarm_' + sd), hd = m.getObjectByName('hand_' + sd);
            if (!up || !lo || !hd) return;
            let root = m; while (root.parent && !root.parent.isScene) root = root.parent;
            root.updateMatrixWorld(true);
            const toLocal = o => m.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
            const sx = toLocal(up).x >= 0 ? 1 : -1;
            const L = LIE_HEAD;
            aimBone(rig, up, lo, new THREE.Vector3(sx * L.upper[0], L.upper[1], L.upper[2]));
            const el = toLocal(lo), hp = toLocal(head);
            const ws = 1 / (m.getWorldScale(new THREE.Vector3()).y || 1);      // độ dời tính bằng mét → đổi sang đơn vị cục bộ của mô hình
            const target = new THREE.Vector3(hp.x + sx * L.hand[0] * ws, hp.y + L.hand[1] * ws, hp.z + L.hand[2] * ws);
            aimBone(rig, lo, hd, target.sub(el));
        });
    }

    // Dáng ngồi: đùi ra trước, cẳng chân thẳng đứng, hai tay đặt lên bàn
    function poseSit(rig, floor) {
        if (!rig || !rig.human) return;
        if (floor) {      // ngồi trên nệm: duỗi thẳng chân ra trước, tay buông xuống đặt lên đùi (không để cẳng chân xuyên xuống nệm)
            swingBone(rig, 'thigh_l', -1.5);  swingBone(rig, 'thigh_r', -1.5);
            swingBone(rig, 'calf_l', 0.1);    swingBone(rig, 'calf_r', 0.1);
            swingBone(rig, 'upperarm_l', -0.15); swingBone(rig, 'upperarm_r', -0.15);
            swingBone(rig, 'lowerarm_l', -0.5);  swingBone(rig, 'lowerarm_r', -0.5);
            return;
        }
        swingBone(rig, 'thigh_l', -1.5);  swingBone(rig, 'thigh_r', -1.5);
        swingBone(rig, 'calf_l', 1.55);   swingBone(rig, 'calf_r', 1.55);
        swingBone(rig, 'upperarm_l', -0.5); swingBone(rig, 'upperarm_r', -0.5);
        swingBone(rig, 'lowerarm_l', -1.0); swingBone(rig, 'lowerarm_r', -1.0);
    }
    // Người chơi khác đang ngồi ở hàng trong của giường (x < -1.0, z 16.5–17.0, tầng 2) → vẽ dáng duỗi chân
    const isBedFloorSit = p => p.y > 8.5 && p.x < -1.0 && p.x > -1.9 && p.z > 16.5 && p.z < 17.0;

    function sendMyState(moving, force) {
        const now = performance.now();
        if ((force || now - lastSendTime > 50) && ws && ws.readyState === WebSocket.OPEN) {
            lastSendTime = now;
            ws.send(JSON.stringify({
                type: "move",
                x: playerEye.x,
                y: playerEye.y,
                z: playerEye.z,
                yaw: bodyYaw,
                state: (IS_CAMPUS && drivingVehId !== null) ? 'drive' : (posture === 'lie' && lieStyle === 1 ? 'lie:head' : posture !== 'stand' ? posture : (swimming ? 'emote:' + (moving ? 'Swim_Fwd_Loop' : 'Swim_Idle_Loop') : jumpClipName() ? 'emote:' + jumpClipName() : myEmote ? 'emote:' + myEmote : (crouchAmt > 0.5 ? "crouch" : (moving ? "walk" : "idle")))),
                room: getCurrentRoomName()
            }));
        }
    }

    function sendCarInput(force) {
        if (drivingVehId === null || !ws || ws.readyState !== WebSocket.OPEN) return;
        let t = Number(moveState.forward) - Number(moveState.backward);
        let s = (Number(moveState.left) - Number(moveState.right)) * CAR_STEER_SENS;
        let b = driveBrake ? 1 : 0;
        if (touchMove.active && t === 0 && s === 0) {
            t = Math.max(-1, Math.min(1, -touchMove.y));
            s = Math.max(-1, Math.min(1, -touchMove.x)) * CAR_STEER_SENS;
        }
        s = Math.max(-1.5, Math.min(1.5, s));
        const key = t.toFixed(2) + ',' + s.toFixed(2) + ',' + b;
        const now = performance.now();
        if (force || key !== lastCarInputKey || ((t !== 0 || s !== 0 || b !== 0) && now - lastCarInputSent > 50)) {
            lastCarInputKey = key;
            lastCarInputSent = now;
            ws.send(JSON.stringify({ type: 'veh_input', t, s, b }));
        }
    }

    function enterVehicleLocal(id) {
        drivingVehId = id;
        posture = 'stand'; postureAnchor = null;
        crouchWanted = false; crouchAmt = 0;
        swimming = false; swimAmt = 0;
        jumpPhase = ''; jumpH = 0; jumpV = 0; myEmote = null;
        driveBrake = false;
        carCamYawOffset = 0; carCamPitch = 0.24; carCamIdleT = 0;
        lastCarInputKey = '';
        stopMoving();
        const m = window.Vehicles && Vehicles.getVehicle(id);
        if (m) {
            const seat = Vehicles.seatWorld(m);
            playerEye.set(seat.x, seat.y + EYE_H, seat.z);
            bodyYaw = seat.yaw;
        }
        sendMyState(false, true);
    }

    function finishExitVehicle(vid, fromServer) {
        const m = (window.Vehicles && vid !== null && vid !== undefined) ? Vehicles.getVehicle(vid) : null;
        drivingVehId = null;
        driveBrake = false;
        lastCarInputKey = '';
        stopMoving();
        walkLevel = 'ground';
        jumpH = 0; jumpV = 0; jumpPhase = '';
        swimming = false; swimAmt = 0;
        if (m) {
            const fx = Math.sin(m.yaw), fz = Math.cos(m.yaw);
            const cands = [
                [m.x + fz * (m.hw + 0.95), m.z - fx * (m.hw + 0.95)],
                [m.x - fz * (m.hw + 0.95), m.z + fx * (m.hw + 0.95)],
                [m.x - fx * (m.len * 0.5 + 1.0), m.z - fz * (m.len * 0.5 + 1.0)],
                [m.x + fx * (m.len * 0.5 + 1.0), m.z + fz * (m.len * 0.5 + 1.0)]
            ];
            let chosen = null;
            for (const [cx, cz] of cands) {
                if (Collision.canStand(cx, cz, 'ground')) { chosen = { x: cx, z: cz }; break; }
            }
            if (!chosen) chosen = Collision.unstick(cands[0][0], cands[0][1], 'ground');
            playerEye.set(chosen.x, EYE_H, chosen.z);
            euler.set(0, m.yaw + Math.PI, 0);
            bodyYaw = euler.y;
            camera.quaternion.setFromEuler(euler);
        } else {
            const u = Collision.unstick(playerEye.x, playerEye.z, 'ground');
            playerEye.set(u.x, EYE_H, u.z);
            euler.x = 0;
            camera.quaternion.setFromEuler(euler);
        }
        camDistCur = 1.2;
        if (!fromServer && ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'veh_exit' }));
        }
        sendMyState(false, true);
    }

    function tryToggleVehicle() {
        if (!IS_CAMPUS || !isWalkMode || !campus || !window.Vehicles) return;
        const mj = document.getElementById('modal-join');
        if (mj && getComputedStyle(mj).display !== 'none') return;
        if (drivingVehId !== null) {
            finishExitVehicle(drivingVehId, false);
            return;
        }
        if (posture !== 'stand') return;
        const hit = Vehicles.nearestDrivable(playerEye.x, playerEye.z, CAR_ENTER_DIST);
        if (!hit) return;
        if (!ws || ws.readyState !== WebSocket.OPEN) {
            showCarBanner('⚠️ Chưa kết nối máy chủ LAN');
            return;
        }
        ws.send(JSON.stringify({ type: 'veh_enter', id: hit.m.id }));
    }

    function updateCarCamera(delta, m) {
        if (Math.abs(m.v) > 0.5) {
            carCamIdleT += delta;
            if (carCamIdleT > 0.4) carCamYawOffset *= Math.exp(-delta * 2.8);
        }
        const camYaw = m.yaw + carCamYawOffset;
        const horiz = Math.cos(carCamPitch) * carCamDist;
        const wx = m.x - Math.sin(camYaw) * horiz;
        const wz = m.z - Math.cos(camYaw) * horiz;
        const wy = Math.max(0.45, m.h * 0.6 + Math.sin(carCamPitch) * carCamDist);
        const k = 1 - Math.exp(-delta * 10);
        camera.position.x += (wx - camera.position.x) * k;
        camera.position.y += (wy - camera.position.y) * k;
        camera.position.z += (wz - camera.position.z) * k;
        camera.lookAt(m.x, m.h * 0.6 + 0.4, m.z);
    }

    function updateDriving(delta) {
        const m = window.Vehicles && Vehicles.getVehicle(drivingVehId);
        if (!m) return;
        sendCarInput(false);
        const seat = Vehicles.seatWorld(m);
        playerEye.set(seat.x, seat.y + EYE_H, seat.z);
        bodyYaw = seat.yaw;
        velocity.set(0, 0, 0);

        ensureLocalAvatar();
        localAvatar.position.set(seat.x, seat.y, seat.z);
        localAvatar.rotation.y = seat.yaw;
        const holder = localAvatar.children[0];
        if (holder) holder.rotation.x = 0;
        const animated = driveRig(localRig, delta, { state: 'drive' });
        if (holder) holder.position.y = (localRig && localRig.human && !animated) ? -0.36 : 0;
        if (!animated && localRig) poseSit(localRig, false);
        localAvatar.visible = true;

        updateCarCamera(delta, m);
        updateStreetName(delta);
        sendMyState(false, false);
    }

    function updateWalk(delta) {
        if (!isWalkMode) return;
        if (IS_CAMPUS && !campus) return;          // đang chờ dữ liệu bản đồ
        if (carHintTimer > 0) carHintTimer = Math.max(0, carHintTimer - delta);
        updatePostureHint();
        if (IS_CAMPUS && drivingVehId !== null) {
            updateDriving(delta);
            return;
        }

        // Đang ngồi / nằm: đứng yên tại chỗ; bấm W A S D để đứng dậy
        if (posture !== 'stand' && postureAnchor) {
            const wantsMove = moveState.forward || moveState.backward || moveState.left || moveState.right || (touchMove.active && Math.hypot(touchMove.x, touchMove.y) > 0.3);
            if (!wantsMove) {
                const a = postureAnchor;
                velocity.set(0, 0, 0);
                playerEye.set(a.x, a.y + EYE_H, a.z);
                if (a.swivel) {                                   // ghế xoay: ←/→ quay ghế cùng người ngồi
                    deskChairYaw += swivelTurn * 2.4 * delta;
                    if (deskChairG) deskChairG.rotation.y = deskChairYaw;
                }
                bodyYaw = a.yaw + (a.swivel ? deskChairYaw : 0);
                {   // thò đầu ra cửa sổ: quay ghế về phía cửa sổ (←/→), giữ ↑ khi cửa sổ đã mở → người trượt ra phía trước và cúi xuống ngang tâm kính
                    const facing = -Math.cos(bodyYaw) > 0.5;                   // đang quay mặt về +Z (phía mũi/cửa sổ)
                    const want = (a.swivel && facing && WS.open && WS.anim > 0.7 && leanHeld) ? 1 : 0;
                    if (want && !leanWasWant && viewMode === 'third') leanCamT = 1.6;   // bắt đầu thò đầu: camera tự xoay ra phía trước, hơi nhìn xuống để thấy đầu nhô ra
                    leanWasWant = want;
                    if (leanCamT > 0) {
                        leanCamT -= delta;
                        let dy = (bodyYaw + Math.PI) - euler.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
                        euler.y += dy * Math.min(1, delta * 3);
                        euler.x += (-0.4 - euler.x) * Math.min(1, delta * 3);
                    }
                    leanAmt += (want - leanAmt) * Math.min(1, delta * 4);
                    if (leanAmt < 0.005) leanAmt = 0;
                    if (leanAmt > 0) {
                        playerEye.x += (WS.leanX - playerEye.x) * leanAmt;           // trượt tới giữa tấm kính (không phải thanh chắn)
                        playerEye.z += (WS.leanZ - playerEye.z) * leanAmt;
                        playerEye.y += (WS.leanY - playerEye.y) * leanAmt;           // hạ mắt ngang tâm kính
                    }
                }
                updateLocalAvatar(delta, 0, a.y);
                updateWalkCamera(delta, a.y);
                sendMyState(false);
                return;
            }
            standUp();
        }
        if (posture !== 'stand') { crouchWanted = false; crouchAmt = 0; }

        // Độ cúi: trần thấp → tự cúi vừa đủ (đầu cách trần ≥ HEAD_CLEAR); bấm C → cúi hết cỡ
        {
            const hr = Collision.headroom(playerEye.x, playerEye.z, walkLevel);
            const need = isFinite(hr) ? Math.min(1, Math.max(0, (EYE_H - (hr - Collision.HEAD_CLEAR)) / (EYE_H - Collision.EYE_CROUCH))) : 0;
            const tgt = crouchWanted ? 1 : need;
            crouchAmt += (tgt - crouchAmt) * Math.min(1, delta * 10);
            crouchAmt = Math.max(crouchAmt, need);            // không bao giờ thẳng hơn mức trần cho phép
        }

        // Đọc phím: tiến/lùi theo hướng nhìn, A = sang TRÁI, D = sang PHẢI
        let fwd = Number(moveState.forward) - Number(moveState.backward);
        let strafe = Number(moveState.right) - Number(moveState.left);
        let len = Math.hypot(fwd, strafe);
        if (len > 0) { fwd /= len; strafe /= len; }
        if (touchMove.active && len === 0) {                 // cần điều khiển cảm ứng (analog)
            fwd = -touchMove.y; strafe = touchMove.x;
            len = Math.hypot(fwd, strafe);
            if (len > 1) { fwd /= len; strafe /= len; }
        }

        // Làm mượt gia tốc
        const k = Math.min(1, delta * 12);
        // Bơi: đang đứng trong nước thì luôn được bơi (để không bị kẹt); trên bờ chỉ lội xuống nước khi chế độ Bơi đang bật
        const inWaterNow = IS_CAMPUS && campus && walkLevel === 'ground' && campus.inWater(playerEye.x, playerEye.z);
        swimNow = !IS_CAMPUS || swimAllowed || inWaterNow;
        swimming = inWaterNow && swimNow;
        if (swimming) crouchWanted = false;
        const wantRun = (crouchAmt < 0.3 && (runKey.on || (touchMove.active && Math.hypot(touchMove.x, touchMove.y) > 0.92)));
        const sp = swimming ? walkSpeed * (wantRun ? 0.95 : 0.55)
                            : walkSpeed * (wantRun ? 1.8 : 1) * (1 - 0.45 * crouchAmt);   // cúi: đi chậm, không chạy
        velocity.z += (fwd * sp - velocity.z) * k;
        velocity.x += (strafe * sp - velocity.x) * k;

        const yaw = euler.y;
        // vector "tiến" và "phải" nằm ngang theo góc nhìn (trái-phải đúng chiều)
        const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
        const rx = Math.cos(yaw), rz = -Math.sin(yaw);
        const vx = fx * velocity.z + rx * velocity.x;
        const vz = fz * velocity.z + rz * velocity.x;
        const nx = playerEye.x + vx * delta;
        const nz = playerEye.z + vz * delta;

        // Va chạm: không xuyên thân máy bay, bàn ghế, cây, hồ...
        const r = Collision.move(playerEye.x, playerEye.z, nx, nz, walkLevel);
        playerEye.x = r.x;
        playerEye.z = r.z;
        walkLevel = r.level;
        if (!Collision.canStand(playerEye.x, playerEye.z, walkLevel)) {
            const u = Collision.unstick(playerEye.x, playerEye.z, walkLevel);
            playerEye.x = u.x; playerEye.z = u.z;
        }

        // Độ cao mắt = sàn tại đó + chiều cao mắt, đi lên/xuống mượt (bậc thang, ngưỡng cửa)
        let feetY = Collision.feetAt(r.x, r.z, walkLevel);
        swimAmt += ((swimming ? 1 : 0) - swimAmt) * Math.min(1, delta * 5);
        if (walkLevel === 'ground') feetY = IS_CAMPUS ? -SWIM_SINK * swimAmt + (swimAmt > 0.05 ? Math.sin(performance.now() / 600) * 0.03 * swimAmt : 0) : Math.max(feetY, terrainH(r.x, r.z), padH(r.x, r.z));   // mặt đất không còn phẳng + bệ nổi; bơi: chìm xuống mặt nước
        updateStreetName(delta);
        // Nhảy (chỉ ở màn bản đồ thật, trên mặt đất, không khi bơi / ngồi / nằm). jumpH = độ cao chân so với mặt đất;
        // vật cản thấp hơn jumpH thì đi qua được, rơi xuống trúng vật thấp (≤ 1,3 m) thì đứng lên trên nó.
        if (IS_CAMPUS && walkLevel === 'ground') {
            const gH = swimming ? 0 : campus.supportH(playerEye.x, playerEye.z, false);
            if (jumpWant && !jumpPhase && !swimming && posture === 'stand' && crouchAmt < 0.3) { jumpV = JUMP_V0; jumpH = gH + 0.001; jumpPhase = 'start'; jumpT = 0; }
            jumpWant = false;
            if (swimming) { jumpPhase = ''; jumpH = 0; jumpV = 0; }
            else if (jumpPhase === 'start' || jumpPhase === 'air') {
                jumpT += delta; jumpV -= JUMP_G * delta; jumpH += jumpV * delta;
                if (jumpPhase === 'start' && jumpT > 0.2) jumpPhase = 'air';
                if (jumpV < 0 && jumpH <= gH) { jumpH = gH; jumpV = 0; jumpPhase = 'land'; jumpT = 0; }
            } else {                                                        // đang đứng (trên đất hoặc trên vật thấp)
                if (jumpPhase === 'land') { jumpT += delta; if (jumpT > 0.35) jumpPhase = ''; }
                if (jumpH > gH + 0.03) { jumpPhase = 'air'; jumpV = 0; jumpT = 0.5; }   // bước ra khỏi mép vật cản → rơi xuống
                else jumpH = gH;
            }
        } else { jumpWant = false; jumpPhase = ''; jumpH = 0; jumpV = 0; }
        feetY += jumpH;
        const eyeTarget = feetY + EYE_H;
        playerEye.y += (eyeTarget - playerEye.y) * Math.min(1, delta * (jumpPhase ? 60 : 14));

        // Hướng thân người: góc nhìn thứ ba → quay theo hướng đi; góc nhìn thứ nhất → theo hướng nhìn
        let targetYaw = euler.y;
        const moving = Math.hypot(vx, vz) > 0.15;
        if (viewMode === 'third' && moving) targetYaw = Math.atan2(-vx, -vz);
        else if (viewMode === 'third') targetYaw = bodyYaw;
        let dy = targetYaw - bodyYaw;
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        bodyYaw += dy * Math.min(1, delta * 12);

        updateLocalAvatar(delta, Math.hypot(vx, vz), playerEye.y - EYE_H);   // dùng độ cao mắt đã làm mượt → bước lên bệ không bị giật
        updateWalkCamera(delta, feetY);

        sendMyState(moveState.forward || moveState.backward || moveState.left || moveState.right || (touchMove.active && Math.hypot(touchMove.x, touchMove.y) > 0.15));
    }

    // =============================================================
    // ÂM THANH: nhạc do người chơi chọn từ máy tính (nhỏ dần rồi tắt khi đi xa máy bay)
    //           + tiếng chim tổng hợp bằng WebAudio (to dần khi ra xa máy bay)
    // =============================================================
    let actx = null, musicEl = null, musicGain = null, birdGain = null;
    let musicOn = false, birdsOn = true, musicUserVol = 0.6;
    let playlist = [], trackIdx = 0;
    let musicMix = 1, birdMix = 0;            // 0..1 theo khoảng cách tới máy bay

    function ensureAudio() {
        if (actx) { if (actx.state === 'suspended') actx.resume(); return; }
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        actx = new AC();
        musicGain = actx.createGain(); musicGain.gain.value = 0; musicGain.connect(actx.destination);
        birdGain = actx.createGain(); birdGain.gain.value = 0; birdGain.connect(actx.destination);
        musicEl = new Audio();
        musicEl.addEventListener('ended', nextTrack);
        actx.createMediaElementSource(musicEl).connect(musicGain);
        scheduleBird();
    }

    // khoảng cách ngang tới thân máy bay (0 nếu đang ở trong / dưới thân). Chế độ Orbit: coi như ở gần.
    function planeDistance() {
        if (!isWalkMode) return 0;
        const dx = Math.max(0, Math.abs(playerEye.x) - 3.55);
        const dz = Math.max(0, Math.abs(playerEye.z + 7) - 37.5);
        return Math.hypot(dx, dz);
    }
    const smooth01 = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

    function updateAudio() {
        if (!actx) return;
        const d = planeDistance();
        musicMix = 1 - smooth01(10, 40, d);                       // ≤10 m: to nhất → ≥40 m: tắt hẳn
        birdMix = smooth01(12, 42, d) * (isNight ? 0.3 : 1);      // càng xa càng nhiều chim (ban đêm nhỏ hơn)
        musicGain.gain.setTargetAtTime(musicOn ? musicUserVol * musicMix : 0, actx.currentTime, 0.25);
        birdGain.gain.setTargetAtTime(birdsOn ? 0.55 * birdMix : 0, actx.currentTime, 0.4);
    }

    // một tiếng chim: chuỗi nốt ngắn (hót líu lo) / rung nhanh (trill) / nốt huýt kéo dài
    function chirp() {
        if (!actx) return;
        const t0 = actx.currentTime + 0.02;
        const out = actx.createGain(); out.gain.value = 0.45 + Math.random() * 0.55;
        if (actx.createStereoPanner) {
            const pan = actx.createStereoPanner(); pan.pan.value = Math.random() * 1.6 - 0.8;
            out.connect(pan); pan.connect(birdGain);
        } else out.connect(birdGain);
        const kind = Math.floor(Math.random() * 3);
        const base = 2200 + Math.random() * 2400;
        const notes = kind === 0 ? 2 + Math.floor(Math.random() * 3) : kind === 1 ? 6 + Math.floor(Math.random() * 6) : 1 + Math.floor(Math.random() * 2);
        const dur = kind === 1 ? 0.045 : kind === 0 ? 0.09 : 0.28;
        let t = t0;
        for (let i = 0; i < notes; i++) {
            const o = actx.createOscillator(); o.type = 'sine';
            const g = actx.createGain();
            const f0 = base * (kind === 1 ? 1 + 0.08 * (i % 2) : 1 + 0.1 * i);
            const f1 = kind === 2 ? f0 * 0.7 : f0 * 1.25;
            o.frequency.setValueAtTime(f0, t);
            o.frequency.exponentialRampToValueAtTime(f1, t + dur);
            g.gain.setValueAtTime(0.0001, t);
            g.gain.exponentialRampToValueAtTime(0.35, t + dur * 0.25);
            g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
            o.connect(g); g.connect(out);
            o.start(t); o.stop(t + dur + 0.02);
            t += dur + (kind === 1 ? 0.02 : 0.05 + Math.random() * 0.05);
        }
    }
    function scheduleBird() {
        setTimeout(() => {
            if (actx && actx.state === 'running' && birdsOn && birdMix > 0.02) {
                chirp();
                if (Math.random() < 0.3) setTimeout(chirp, 150 + Math.random() * 400);
            }
            scheduleBird();
        }, 500 + Math.random() * 2500);
    }

    // ---- nhạc ----
    function updateMusicUI() {
        const b = document.getElementById('btn-music');
        if (b) { b.classList.toggle('active', musicOn); b.innerHTML = '<span>🎵</span> Nhạc: ' + (musicOn ? 'Bật' : 'Tắt') + ' (M)'; }
        const t = document.getElementById('music-track');
        if (t) t.textContent = playlist.length ? ('♪ ' + playlist[trackIdx].name + (playlist.length > 1 ? '  (' + (trackIdx + 1) + '/' + playlist.length + ')' : '')) : '';
    }
    function playTrack() {
        if (!playlist.length || !musicEl) return;
        musicEl.src = playlist[trackIdx].url;
        musicEl.loop = playlist.length === 1;
        musicOn = true;
        musicEl.play().catch(e => console.warn('[nhạc] không phát được', e));
        updateMusicUI();
    }
    function nextTrack() {
        if (!playlist.length) return;
        trackIdx = (trackIdx + 1) % playlist.length;
        playTrack();
    }
    function loadTracks(files) {
        const list = Array.from(files || []).filter(f => /^audio\//.test(f.type) || /\.(mp3|wav|ogg|m4a|aac|flac|opus|webm)$/i.test(f.name));
        if (!list.length) return;
        playlist.forEach(t => URL.revokeObjectURL(t.url));
        playlist = list.map(f => ({ name: f.name.replace(/\.[^.]+$/, ''), url: URL.createObjectURL(f) }));
        trackIdx = 0;
        ensureAudio();
        playTrack();
    }
    window.pickMusic = function () {
        const f = document.getElementById('music-file');
        if (!f) return;
        f.value = '';
        f.click();
    };
    window.toggleMusic = function () {
        ensureAudio();
        if (!playlist.length) { window.pickMusic(); return; }      // chưa có bài → mở hộp thoại chọn nhạc
        if (musicOn) { musicOn = false; musicEl.pause(); }
        else { musicOn = true; musicEl.play().catch(() => {}); }
        updateMusicUI();
    };
    window.toggleBirds = function () {
        ensureAudio();
        birdsOn = !birdsOn;
        const b = document.getElementById('btn-birds');
        if (b) { b.classList.toggle('active', birdsOn); b.innerHTML = '<span>🐦</span> Tiếng chim: ' + (birdsOn ? 'Bật' : 'Tắt'); }
    };
    function setupAudioUI() {
        const f = document.getElementById('music-file');
        if (f) f.addEventListener('change', () => loadTracks(f.files));
        const v = document.getElementById('music-vol');
        if (v) v.addEventListener('input', () => { musicUserVol = (+v.value) / 100; });
        document.addEventListener('keydown', e => {
            if (e.code !== 'KeyM' || e.repeat) return;
            const t = e.target && e.target.tagName;
            if (t === 'INPUT' || t === 'TEXTAREA') return;
            window.toggleMusic();
        });
    }

    function onWindowResize() {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
    }

    let clock = new THREE.Clock();
    let dtFrame = 0.016;
    function animate() {
        requestAnimationFrame(animate);
        const delta = clock.getDelta();
        dtFrame = delta;
        if (IS_CAMPUS) {
            if (campus) campus.update(delta, isWalkMode ? playerEye : orbitControls.target, camera);
            if (campus && window.Vehicles) Vehicles.update(delta, isWalkMode ? playerEye : orbitControls.target);
            if (!isWalkMode && localRig && localAvatar && localAvatar.visible) driveRig(localRig, delta, { state: 'stand', speed: 0, crouch: 0 });   // đứng nghỉ tự nhiên khi xoay toàn cảnh
            { // chấm đánh dấu chỉ hiện khi camera ở xa (> 25 m)
                const pins = [];
                if (localAvatar) pins.push(localAvatar);
                for (const id in remotePlayers) pins.push(remotePlayers[id].group);
                pins.forEach(g => g.children.forEach(ch => { if (ch.userData && ch.userData.isPin) ch.visible = camera.position.distanceTo(g.position) > 25; }));
            }
        } else {
            updateAnimals(delta);
            updateScenery(delta, clock.elapsedTime);
            updateDoor(delta);
            updateWindshield(delta);
            updateAudio();
            updateTV(clock.elapsedTime);
        }

        if (!isWalkMode) {
            orbitControls.update();
        } else {
            updateWalk(delta);
        }

        for (let cid in remotePlayers) {
            const rp = remotePlayers[cid];
            const vCar = (IS_CAMPUS && rp.state === 'drive' && rp.vehId !== null && rp.vehId !== undefined && window.Vehicles)
                ? Vehicles.getVehicle(rp.vehId) : null;
            if (vCar) {
                const seat = Vehicles.seatWorld(vCar);
                rp.group.position.set(seat.x, seat.y, seat.z);
                rp.group.rotation.y = seat.yaw;
                if (rp.rig) {
                    rp.body.rotation.x = 0; rp.crouch = 0;
                    const animated = driveRig(rp.rig, dtFrame, { state: 'drive' });
                    if (rp.rig.human) rp.body.position.y = animated ? 0 : -0.36;
                    if (!animated) poseSit(rp.rig, false);
                }
                continue;
            }
            const before = rp.group.position.clone();
            rp.group.position.lerp(rp.targetPos, 0.2);
            // quay theo đường ngắn nhất
            let dyaw = rp.targetYaw - rp.group.rotation.y;
            dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
            rp.group.rotation.y += dyaw * 0.2;
            // Hoạt ảnh đi bộ: vung tay chân theo tốc độ di chuyển
            if (rp.rig && rp.state === 'sit') {
                rp.body.rotation.x = 0; rp.body.position.y = 0; rp.crouch = 0;
                const floorSit = isBedFloorSit(rp.targetPos);
                if (!driveRig(rp.rig, dtFrame, { state: 'sit', manual: floorSit })) poseSit(rp.rig, floorSit);
            } else if (rp.rig && rp.state === 'lie') {
                rp.body.rotation.x = Math.PI / 2; rp.body.position.y = 0; rp.crouch = 0;
                if (!driveRig(rp.rig, dtFrame, { state: 'lie' })) poseLie(rp.rig, rp.lieStyle || 0);
            } else if (rp.rig) {
                rp.body.rotation.x = 0;
                const dt = Math.max(dtFrame, 1e-3);
                const spd = Math.hypot(rp.group.position.x - before.x, rp.group.position.z - before.z) / dt;
                const amp = Math.min(1, spd / 2.0) * 0.8;
                rp.walkPhase += Math.min(12, 3.5 + 1.8 * spd) * Math.min(1, spd / 0.5) * dt;
                const sw = Math.sin(rp.walkPhase) * amp;
                rp.crouch = (rp.crouch || 0) + ((rp.state === 'crouch' ? 1 : 0) - (rp.crouch || 0)) * 0.2;
                let emo = (typeof rp.state === 'string' && rp.state.indexOf('emote:') === 0) ? rp.state.slice(6) : null;
                if (!emo && rp.talkN > 0 && spd < 0.5 && rp.state === 'idle') emo = TALK_CLIP;      // đang nói: phát hoạt ảnh nói chuyện khi đứng yên
                const animated = driveRig(rp.rig, dt, { state: emo ? 'emote' : 'stand', speed: spd, crouch: rp.crouch, emote: emo });
                if (rp.rig.human) rp.body.position.y = animated ? 0 : -CROUCH_ROOT_DROP * rp.crouch;
                if (!animated) animateRig(rp.rig, rp.walkPhase, amp, Math.min(1, Math.max(0, (spd - 3.6) / 2)), rp.crouch);
            }
        }

        renderer.render(scene, camera);
    }

    init3D();



})();