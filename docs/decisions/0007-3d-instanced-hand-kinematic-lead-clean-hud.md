# ADR-007: Bàn tay 3D InstancedMesh, Kinematic Lead Prediction 144Hz và Velocity-Gated HUD

- Trạng thái: Đã chấp nhận
- Ngày: 2026-12-30
- Thay thế một phần: ADR-003 và ADR-006 (thay thế hoàn toàn lớp vẽ khung xương bàn tay 2D trên `<canvas>` bằng bàn tay 3D trong WebGL và ẩn các vòng trạng thái quay/loading)
- Liên quan: `packages/gesture-engine/src/lead-predictor.ts`, `apps/web/src/features/viewport-3d/hand-renderer.ts`, `apps/web/src/features/viewport-3d/index.ts`, `apps/web/src/app/App.tsx`, `tests/gesture/lead-predictor.test.ts`

## Bối cảnh

Dù khối 3D đã mượt ở tần số quét cao, lớp vẽ khung xương bàn tay 2D cũ vẫn bị giật nấc theo nhịp Worker (~20 Hz), tụt rõ phía sau bàn tay thật khi vẩy nhanh và hiển thị nhiều vòng tròn đỏ/xanh/xoay gây rối thị giác giống biểu tượng loading.

## Quyết định

1. **Bàn tay 3D giải phẫu bằng 2 `InstancedMesh` (`hand-renderer.ts`):**
   - Hỗ trợ tối đa 2 tay chỉ với 2 draw call: 1 `InstancedMesh` cho 42 khớp cầu (`SphereGeometry` low-poly) và 1 `InstancedMesh` cho 42 đoạn xương trụ thuôn (`CylinderGeometry` 0.85 → 1.0).
   - Áp dụng bảng tỷ lệ bán kính giảm dần theo giải phẫu (cổ tay & MCP → PIP → DIP → đầu ngón) và chiếu tia camera chính xác theo góc nhìn thật để khớp tay người đúng chiều gương; trục `z` chỉ lấy độ sâu tương đối kẹp biên (`±0.65`) và làm mượt theo `palmScale`.
   - Thẩm mỹ thích ứng ngữ cảnh: tắt `AR Camera` hiển thị dạng hologram bán trong suốt gọn sạch; bật `AR Camera` giảm opacity xuống mức mờ nhẹ hòa vào tay thật, chỉ nhấn sáng đầu ngón cái–trỏ khi chụm (`pinch`).
   - Tuân thủ kỷ luật WebGL: 0 cấp phát `THREE.*` trong `rAF`, ẩn sạch (`count = 0`, `visible = false`) khi mất dấu tay, `.dispose()` đầy đủ khi unmount.

2. **Kinematic Lead Prediction thuần TS + nội suy 144Hz (`lead-predictor.ts`):**
   - Tách hoàn toàn cập nhật hiển thị khỏi nhịp Worker (~20 Hz): Worker chỉ ghi 21 landmarks và `captureTimestampMs` thật vào bộ đệm tái sử dụng (`Float64Array`).
   - Dự đoán vị trí trước theo độ trễ đo được: `leadMs = clamp(nowMs - captureTs, 0, 35) * 0.7`, kẹp độ lệch 2D tối đa `0.06`, không ngoại suy trục `z`, và tự giảm hệ số bù về `0` khi mới vào khung hình, sau khoảng nghỉ, giảm tốc hoặc đổi hướng đột ngột để tránh vọt lố.
   - Trong `rAF` 144Hz, nội suy mũ về tọa độ đích đã bù trễ với `lambda = 44` (XY) và `18` (Z).

3. **Velocity-Gated Clean HUD (`App.tsx`):**
   - Gỡ bỏ hoàn toàn code vẽ khung xương 2D cũ và vòng tròn xoay quanh lòng bàn tay.
   - Chỉ hiển thị vòng tiến trình `dwell` (1 ngón) hoặc `open` (phanh) khi tay giữ chậm (`<= 0.25/s`) trên khối 3D hợp lệ hoặc khi khối đang chuyển động.

## Đánh đổi & Hệ quả

- **Lợi ích:** Bàn tay 3D bám sát tay thật ở 144Hz với chi phí GPU tối thiểu (2 `InstancedMesh`), loại bỏ cảm giác giật/trễ khi vẩy nhanh và giữ khung hình hình học sạch thoáng.
- **Đánh đổi:** Khi tay vẩy rất nhanh rồi đổi hướng đột ngột trong khoảng giữa 2 mẫu Worker, hệ số bù hạ về `0` ngay mẫu nhận diện kế tiếp để ưu tiên không vọt lố thay vì đoán quá xa.
