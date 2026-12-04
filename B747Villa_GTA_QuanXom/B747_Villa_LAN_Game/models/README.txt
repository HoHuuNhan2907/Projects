THƯ MỤC MÔ HÌNH TUỲ CHỈNH
=========================
Bỏ file vào đây để game dùng thay cho hình dựng sẵn (khởi động lại server rồi F5 trình duyệt):

  human.glb   người chơi   (tự co giãn về cao 1.75 m)
  deer.glb    con hươu     (tự co giãn về cao 1.5 m)
  tree.glb    cây          (tự co giãn về cao 7 m)

Yêu cầu: định dạng glTF Binary (.glb), mesh tĩnh (không xương/animation), texture gói sẵn trong file.
Không có file thì game dùng người/hươu/cây low-poly dựng bằng code.
Chỉ dùng mô hình bạn có quyền sử dụng (EE2 là sản phẩm có bản quyền: chỉ nên dùng riêng cho bản chơi LAN cá nhân).

NHÂN VẬT NGƯỜI (đã có sẵn)
==========================
models/human/male.gltf, female.gltf  — Quaternius "Universal Base Characters" (Superhero), giấy phép CC0.
Game tự dùng hai mô hình này (có xương, tự hạ tay và vung tay chân khi đi). Chọn Nam/Nữ ở màn hình vào game.
Muốn dùng mô hình khác: thay các file trong models/human/ (giữ tên xương chuẩn Humanoid: upperarm_l, thigh_l, calf_l...).

HOẠT HOẠ NHÂN VẬT (UAL)
=======================
models/human/anims.glb  — Universal Animation Library [Standard] (Quaternius, CC0), đã rút gọn chỉ còn xương + 42 clip.
human_anim.js           — retarget clip cho nam/nữ, chọn clip theo trạng thái:
  đứng yên → Idle | đi → Walk | chạy (giữ Shift) → Jog | cúi (C) → Crouch | ngồi ghế (B) → Sitting | nằm (N) → Idle
  phím G (hoặc nút "Hành Động / Emote") → nhảy múa, nói chuyện, đấm, kiếm, bơi, lái xe, ngã gục...; di chuyển để dừng.
Người chơi khác thấy cả emote của bạn (đồng bộ qua trường "state" có sẵn, không cần sửa server).
Thiếu anims.glb thì game quay về cách vung tay chân bằng code như trước.

NAI / HƯƠU (models/animals/)
============================
deer.glb = nai cái, stag.glb = nai đực có gạc (từ bộ glTF Animals đã gửi; Walk / Eating / Idle...).
Game dùng 2 file này cho tất cả nai; thiếu file thì quay về nai dựng bằng code.
Husky (models/animals/husky.glb): canh ở chân cầu thang lên máy bay, quay nhìn người lại gần, thỉnh thoảng đi dạo quanh điểm canh.
