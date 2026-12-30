# ADR-0010: Khung xương tay 2D vàng mặc định 144Hz & Cử chỉ gạt góc xóa Sci-Fi (`Fling-to-Corner Delete`)

- Trạng thái: Đã chấp nhận
- Ngày: 2026-12-30
- Thay thế một phần: ADR-007 và ADR-008 (gỡ bỏ 6 mesh bàn tay 3D WebGL gây méo trục Z và lệch pha; khôi phục khung xương bàn tay 2D sắc nét trên Canvas Overlay cho cả `AR Tách nền` và `AR Camera`)
- Liên quan: `packages/gesture-engine/src/corner-delete.ts`, `packages/gesture-engine/src/machine.ts`, `apps/web/src/features/viewport-3d/hand-layout.ts`, `apps/web/src/features/viewport-3d/hand-renderer.ts`, `apps/web/src/features/viewport-3d/index.ts`, `apps/web/src/app/App.tsx`, `apps/web/src/styles/tokens.css`

## Bối cảnh

Lưới bàn tay 3D dựng trong Three.js chịu ảnh hưởng trực tiếp từ nhiễu trục `z` đơn mục của MediaPipe và phép thu nhỏ quanh `indexTip`, gây méo hình và lệch pha với bàn tay thật (đồng thời buộc phải ẩn ở chế độ `AR Camera`). Song song đó, người dùng cần thao tác xóa hình không chạm trực quan kiểu Sci-Fi mà không gây kích hoạt nhầm khi đang xoay hình tại chỗ.

## Quyết định

1. **Khôi phục khung xương bàn tay 2D 144Hz dùng chung 1 nguồn tọa độ lọc (`hand-renderer.ts`, `hand-layout.ts`, `App.tsx`):**
   - Gỡ bỏ hoàn toàn 6 mesh WebGL bàn tay/con trỏ 3D (`0` mesh trong `THREE.Scene`, giữ sạch `.dispose()`).
   - Giữ bộ đệm nội suy động học 2 khe tay Zero-GC trong `Mirrored Stage Normalized [0..1]`; tự động giảm dần và tắt ngoại suy `HandLeadState` khi khoảng cách 2 frame nhận tay thực vượt `60 ms` (tắt hoàn toàn tại `>= 90 ms`) để bám sát tay thật, không vọt lố.
   - Toàn bộ khung xương 2D (3-pass Zero-`shadowBlur`: glow → viền tương phản tối → lõi màu sắc nét) và mọi vòng chỉ báo HUD đều đọc từ cùng mảng `slot.displayPts` trên cả `AR Tách nền` lẫn `AR Camera`.
   - Bảng màu tường minh: **Vàng sáng (`#FACC15`)** khi `Idle` / `Hover` chưa kích hoạt cử chỉ / tay phụ nghỉ / `lockout`; tự động đổi sang màu riêng của từng cử chỉ khi hoạt động (`#38BDF8` kéo/chọn, `#A855F7` chụm xoay, `#34D399` zoom 2 tay, `#FB7185` phanh 5 ngón, `#FF5722` gạt góc xóa).

2. **Cử chỉ `Fling-to-Corner Delete` thuần TypeScript (`packages/gesture-engine/src/corner-delete.ts`):**
   - Sử dụng 2 góc **Dưới-Trái `(0, 1)` & Dưới-Phải `(1, 1)`** đo theo metric đẳng hướng cạnh ngắn (`minSide`) khớp 1:1 bán kính pixel vòng cung HUD, tránh thanh điều khiển trên và thuận chiều trọng lực.
   - Hỗ trợ đồng thời **Drag-to-Corner** (Schmitt Hysteresis `0.24 / 0.275`) và **Velocity Flick** từ giữa màn hình (`v >= 0.92 minSide/s`, nón hướng `±26°`, chặn nhiễu giật ngón `!rawPoint` trong pha debounce mở tay).
   - Chống kích hoạt nhầm: chỉ kích hoạt khi đang giữ hình (`point_carry` có `targetId !== null`), khóa hoàn toàn khi xoay nhanh `pinch_rotate` hoặc mất dấu tay, kèm cooldown `1200 ms` chặn xóa kép.

3. **Hiệu ứng Sci-Fi `240 ms`, giải phóng GPU & thanh Undo `4 giây` (`viewport-3d/index.ts`, `App.tsx`, `tokens.css`):**
   - Vòng cung năng lượng đỏ cam chỉ hiển thị khi đang nắm/kéo hình, cắt né dải nút đáy `58 px` và đặt `pointer-events: none` trên lớp canvas/overlay trang trí.
   - Khi xóa, hình 3D bay trượt xoáy về góc đích và thu `scale → 0` trong `240 ms` (Zero-GC trong `rAF`) rồi gọi `disposeEntity()` giải phóng toàn bộ geometry/material/texture; thanh Undo `4 giây` nằm trên thanh chú thích màu (`pointer-events: none` ở lớp bọc, chỉ nút `Hoàn tác` nhận click) cho phép khôi phục hình tại đúng vị trí trước khi kéo.

## Đánh đổi & Hệ quả

- **Lợi ích:** Triệt tiêu 100% méo trục Z, giảm tải WebGL và bundle JS, nâng độ rõ nét trên mọi nền (Sáng, Tối, Webcam) và bổ sung tương tác xóa không chạm an toàn, có hoàn tác.
- **Đánh đổi:** Cooldown `1200 ms` khiến người dùng cần chờ hơn 1 giây giữa 2 lần gạt xóa liên tiếp, đổi lại loại bỏ triệt để tình huống xóa nhầm hình thứ hai ngay sau cú vẩy mạnh.
