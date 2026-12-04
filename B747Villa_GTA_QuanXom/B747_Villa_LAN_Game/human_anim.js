/* =====================================================================
 * human_anim.js — hoạt họa cho 2 nhân vật Nam / Nữ (Quaternius Universal Base Characters)
 * dùng thư viện Universal Animation Library (CC0, Quaternius) đã rút gọn trong models/human/anims.glb
 *
 *  - Hai bộ xương trùng tên với UAL, nhưng tư thế nghỉ khác vài độ → retarget:
 *        q_nhân_vật = q_nghỉ_nhân_vật * (q_nghỉ_UAL)^-1 * q_clip
 *  - Hông (pelvis) được co giãn theo tỉ lệ nhân vật và tự hiệu chỉnh độ cao để chân chạm sàn.
 *  - Không có file anims.glb / lỗi nạp → game tự dùng cách vung tay chân bằng code như cũ.
 * ===================================================================== */
(function () {
    'use strict';
    const HA = window.HumanAnim = { ready: false, clips: {}, templates: {}, srcClips: null, srcRest: null, failed: false };

    // Hành động (emote): [tên clip, nhãn tiếng Việt, icon]. Clip *_Loop lặp mãi, còn lại chạy một lần.
    HA.EMOTES = [
        ['Dance_Loop', 'Nhảy múa', '💃'],
        ['Idle_Talking_Loop', 'Nói chuyện', '🗣️'],
        ['Interact', 'Tương tác', '🤝'],
        ['PickUp_Table', 'Nhặt đồ trên bàn', '📦'],
        ['Fixing_Kneeling', 'Quỳ sửa chữa', '🔧'],
        ['Roll', 'Lăn người', '🤸'],
        ['Punch_Jab', 'Đấm thẳng', '👊'],
        ['Punch_Cross', 'Đấm móc', '🥊'],
        ['Sword_Idle', 'Cầm kiếm', '🗡️'],
        ['Sword_Attack', 'Chém kiếm', '⚔️'],
        ['Pistol_Idle_Loop', 'Cầm súng', '🔫'],
        ['Pistol_Aim_Neutral', 'Ngắm súng', '🎯'],
        ['Pistol_Shoot', 'Bắn súng', '💥'],
        ['Pistol_Reload', 'Nạp đạn', '🔁'],
        ['Spell_Simple_Idle_Loop', 'Niệm phép', '🪄'],
        ['Spell_Simple_Shoot', 'Phóng phép', '✨'],
        ['Swim_Idle_Loop', 'Bơi tại chỗ', '🏊'],
        ['Swim_Fwd_Loop', 'Bơi tiến', '🌊'],
        ['Driving_Loop', 'Lái xe', '🚗'],
        ['Hit_Chest', 'Bị đánh vào ngực', '😖'],
        ['Hit_Head', 'Bị đánh vào đầu', '😵'],
        ['Death01', 'Ngã gục', '💀']
    ];

    const Q = () => new THREE.Quaternion();

    // Tư thế nghỉ (xương) của mô hình gốc — gọi TRƯỚC khi hạ tay
    HA.captureRest = function (root) {
        const rest = {};
        root.traverse(o => { if (o.isBone) rest[o.name] = { q: o.quaternion.clone(), p: o.position.clone() }; });
        return rest;
    };

    HA.load = function (url) {
        if (!THREE.GLTFLoader) { HA.failed = true; return; }
        new THREE.GLTFLoader().load(url + '?v=' + Date.now(), gltf => {
            const rest = {};
            gltf.scene.traverse(o => { if (o.name && o.name !== 'Armature') rest[o.name] = { q: o.quaternion.clone(), p: o.position.clone() }; });
            HA.srcRest = rest;
            HA.srcClips = {};
            gltf.animations.forEach(c => { HA.srcClips[c.name] = c; });
            console.log('[anim] đã nạp', gltf.animations.length, 'animation');
            Object.keys(HA.templates).forEach(g => HA._build(g));
        }, undefined, e => { HA.failed = true; console.warn('[anim] không nạp được anims.glb — dùng vung tay chân bằng code', e); });
    };

    // Đăng ký mẫu người đã dựng xong (holder: nhóm gốc, model: nút gốc có xương)
    HA.registerTemplate = function (gender, holder, model, bindRest) {
        HA.templates[gender] = { holder, model, bindRest };
        if (HA.srcClips) HA._build(gender);
    };

    HA._build = function (gender) {
        const T = HA.templates[gender];
        if (!T || HA.clips[gender] || !HA.srcClips) return;
        const cr = T.bindRest, ur = HA.srcRest;
        const pc = cr.pelvis, pu = ur.pelvis;
        const sPel = (pc && pu) ? pc.p.length() / pu.p.length() : 1;
        const out = {}, qa = Q(), qr = Q(), qu = Q();
        let dz = 0;

        const build = () => {
            const res = {};
            Object.keys(HA.srcClips).forEach(name => {
                const clip = HA.srcClips[name];
                const noPelvisMove = /^Sitting/.test(name);       // ngồi: hông do vị trí ghế quyết định
                const tracks = [];
                clip.tracks.forEach(tr => {
                    const bone = tr.name.split('.')[0];
                    if (tr.name.endsWith('.quaternion')) {
                        const r = cr[bone], u = ur[bone];
                        const vals = new Float32Array(tr.values.length);
                        for (let i = 0; i < tr.values.length; i += 4) {
                            qa.fromArray(tr.values, i);
                            if (r && u) {
                                qu.copy(u.q).invert();
                                qr.copy(r.q).multiply(qu).multiply(qa);
                            } else qr.copy(qa);
                            qr.toArray(vals, i);
                        }
                        tracks.push(new THREE.QuaternionKeyframeTrack(tr.name, tr.times.slice(), vals));
                    } else if (tr.name === 'pelvis.position' && !noPelvisMove && pc && pu) {
                        const vals = new Float32Array(tr.values.length);
                        for (let i = 0; i < tr.values.length; i += 3) {
                            vals[i] = pc.p.x + (tr.values[i] - pu.p.x) * sPel;
                            vals[i + 1] = pc.p.y + (tr.values[i + 1] - pu.p.y) * sPel;
                            vals[i + 2] = pc.p.z + (tr.values[i + 2] - pu.p.z) * sPel + dz;
                        }
                        tracks.push(new THREE.VectorKeyframeTrack(tr.name, tr.times.slice(), vals));
                    }
                });
                res[name] = new THREE.AnimationClip(name, clip.duration, tracks);
            });
            return res;
        };

        // 1) dựng lần đầu, 2) đo độ lệch chân so với tư thế đứng nghỉ, 3) dựng lại có bù độ cao
        let clips = build();
        try {
            const m = T.model, hold = T.holder;
            const feet = () => {
                hold.updateMatrixWorld(true);
                let y = Infinity; const v = new THREE.Vector3();
                ['foot_l', 'foot_r', 'ball_l', 'ball_r'].forEach(n => {
                    const b = m.getObjectByName(n); if (!b) return;
                    b.getWorldPosition(v); y = Math.min(y, v.y);
                });
                return y;
            };
            const y0 = feet();
            const mixer = new THREE.AnimationMixer(m);
            const act = mixer.clipAction(clips.Idle_Loop);
            act.play(); mixer.update(0);
            const y1 = feet();
            act.stop(); mixer.stopAllAction(); mixer.uncacheRoot(m);
            if (isFinite(y0) && isFinite(y1)) {
                const k = m.scale.y || 1;
                dz = -(y1 - y0) / k;
                if (Math.abs(dz) > 0.2) dz = 0;                     // phòng số liệu lạ
                clips = build();
            }
        } catch (e) { console.warn('[anim] hiệu chỉnh độ cao lỗi', e); }
        HA.clips[gender] = clips;
        console.log('[anim] retarget xong cho', gender, '(bù độ cao', dz.toFixed(3) + ')');
    };

    // Gắn bộ phát animation vào một nhân vật (bản sao của mẫu)
    HA.ensure = function (rig) {
        if (rig.anim || !rig.model || !HA.clips[rig.tplGender]) return;
        const mixer = new THREE.AnimationMixer(rig.model);
        rig.anim = { mixer, clips: HA.clips[rig.tplGender], cur: null, curName: null, once: false, v: 0, moving: false };
    };

    const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

    HA.play = function (rig, name, ts, once, fade) {
        const A = rig.anim, clip = A.clips[name];
        if (!clip) return false;
        const next = A.mixer.clipAction(clip);
        if (A.curName === name) { next.timeScale = ts; return true; }
        next.reset();
        next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity);
        next.clampWhenFinished = !!once;
        next.timeScale = ts;
        next.setEffectiveWeight(1);
        next.play();
        if (A.cur) A.cur.crossFadeTo(next, fade, false);
        A.cur = next; A.curName = name; A.once = !!once;
        return true;
    };

    HA.stop = function (rig) {
        const A = rig.anim; if (!A) return;
        A.mixer.stopAllAction(); A.cur = null; A.curName = null;
    };

    // Một hành động chạy-một-lần đã xong?
    HA.finished = function (rig) {
        const A = rig && rig.anim;
        return !!(A && A.cur && A.once && A.cur.time >= A.cur.getClip().duration - 0.03);
    };

    // c = { state:'stand'|'sit'|'lie'|'drive'|'emote', speed (m/s), crouch 0..1, emote:'tên clip', manual:bool }
    // Trả về true nếu animation đã điều khiển nhân vật (false → game dùng tư thế bằng code)
    HA.drive = function (rig, dt, c) {
        const A = rig.anim; if (!A) return false;
        let name, ts = 1, once = false, fade = 0.22;
        if (c.state === 'sit') {
            if (c.manual) { HA.stop(rig); return false; }          // ngồi bệt trên giường: giữ dáng duỗi chân cũ
            name = 'Sitting_Idle_Loop'; fade = 0.3;
        } else if (c.state === 'drive') {
            if (!A.clips.Driving_Loop) { HA.stop(rig); return false; }
            name = 'Driving_Loop'; fade = 0.25;
        } else if (c.state === 'lie') {
            HA.stop(rig); return false;                       // nằm: không dùng Idle_Loop (xoay ngang trông như một chân co/giơ lên) → dáng nằm thẳng bằng code: hai chân duỗi, hai tay xuôi theo thân
        } else if (c.state === 'emote' && A.clips[c.emote]) {
            name = c.emote; once = !/_Loop$/.test(name); fade = 0.2;
        } else {
            A.v += (c.speed - A.v) * Math.min(1, dt * 9);
            const v = A.v;
            A.moving = A.moving ? v > 0.12 : v > 0.35;             // trễ nhẹ để không chớp giữa đứng ↔ đi
            if (c.crouch > 0.5) {
                if (A.moving) { name = 'Crouch_Fwd_Loop'; ts = clamp(v / 0.75, 1, 2.2); }
                else name = 'Crouch_Idle_Loop';
            } else if (!A.moving) name = 'Idle_Loop';
            else if (v <= 4.3) { name = 'Walk_Loop'; ts = clamp(0.8 + 0.35 * v, 0.7, 2.0); }
            else { name = 'Jog_Fwd_Loop'; ts = clamp(v / 5.36, 0.8, 1.35); }
        }
        HA.play(rig, name, ts, once, fade);
        A.mixer.update(dt);
        return true;
    };
})();
