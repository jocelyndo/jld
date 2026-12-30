# ADR-006: Tối ưu Pipeline AR/Worker, Dọn sạch thị giác 3D và Cử chỉ thông minh

- Trạng thái: Đã chấp nhận
- Ngày: 2026-12-30
- Thay thế một phần: ADR-005 (gỡ bỏ Holo Arcball Gimbal 3D và vòng chọn phụ; bổ sung nhận biết ý định cho Magnetic View-Snap)
- Liên quan: `packages/gesture-engine/src/one-euro.ts`, `packages/gesture-engine/src/view-snap.ts`, `packages/gesture-engine/src/machine.ts`, `apps/web/src/features/viewport-3d/index.ts`, `apps/web/src/features/hand-input/worker.ts`, `apps/web/src/app/App.tsx`, `apps/web/src/styles/tokens.css`

## Bối cảnh

Khi bật đồng thời `AR Camera` + 6 hình + `Nhãn đỉnh`, Worker GPU tụt từ ~21,7 Hz xuống ~5 Hz (149,8 ms), viewport 3D giảm còn ~89 FPS và thao tác xoay bị khựng theo từng nấc 20 Hz. Ngoài ra, các vòng tròn Holo Arcball Gimbal và vòng chọn 3D phụ che khuất nét hình học không gian, còn việc đổi qua lại 1 tay ↔ 2 tay có thể gây khóa thao tác hoặc nhảy delta góc.

## Quyết định

1. **Dọn sạch giao diện 3D (Clean Visuals):**
   - Gỡ bỏ hoàn toàn `HoloGimbalRig` và `ringMesh` (`.dispose()` và xóa toàn bộ dead code).
   - Thay phản hồi chọn/xoay bằng cách tăng nhẹ độ sáng viền/cạnh của khối active; khi có nhiều khối và đang thao tác 1 khối, làm mờ nhãn đỉnh các khối còn lại xuống `opacity: 0.45`.
   - Tia kết nối `Xoay rảnh tay` chỉ còn 1 nét đứt cực mảnh (`1px`, `rgba(168, 85, 247, 0.24)`) và ẩn ngay lập tức khi kết thúc thao tác.

2. **Cử chỉ thông minh (`packages/gesture-engine`):**
   - Tinh chỉnh One-Euro Filter thuần TS (bổ sung `dCutoff`, chặn tham số biên xấu `NaN`/âm) theo hệ tọa độ đẳng hướng `aspectRatio`: khử rung mịn khi giữ chậm (`minCutoff = 1.4–1.6`) và bám tức thì khi vẩy nhanh (`beta = 12–14`).
   - Chuyển tiếp `pinch_rotate` ↔ `two_hand` tái neo (re-anchor) điểm/khoảng cách chuẩn ngay tại frame chuyển trạng thái, đổi `primaryHandedness` theo tay còn lại khi hạ 1 tay và không phát `rotate`/`transform` trong frame chuyển tiếp.
   - Bổ sung `shouldAllowMagneticViewSnap` và `release.releaseSpeed`: chỉ hút góc chuẩn SGK khi tốc độ thả tay nhỏ (`<= 0.65 rad/s`), không hút đè khi người dùng vẩy tạo quán tính xoay (`spin`).

3. **Triệt tiêu giật/lag ở Worker, 6 hình và AR Camera:**
   - Chuyển `Nhãn đỉnh` từ `THREE.Sprite`/`CanvasTexture` (~40+ draw call & texture) sang lớp DOM `.vertex-labels-layer` với dirty-check `>= 0.5px` và cache kích thước qua `ResizeObserver`.
   - Nội suy mũ phía render `alpha = 1 - Math.exp(-lambda * dt)` với `POS_DAMPING = 24`, `ROT_DAMPING = 24`, `SCALE_DAMPING = 22`, chặn `dt <= 0.05`, 0 cấp phát `THREE.Vector3`/`Quaternion` trong `rAF`.
   - Cấu hình `WebGLRenderer` với `powerPreference: 'high-performance'`, kẹp `MAX_PIXEL_RATIO = 1.5` (cả HUD 2D); khóa chặt tối đa 1 frame `inFlight`, kiểm tra `!video.paused && !video.ended` + `requestVideoFrameCallback`/`currentTime`, đóng `bitmap.close()` ngay sau `detectForVideo` và trong `finally`; giữ `<video>` nền trực tiếp cho `AR Camera`.

## Đánh đổi & Hệ quả

- **Lợi ích:** Giảm mạnh áp lực VRAM/draw call khi nhiều hình + bật `Nhãn đỉnh`, xoay mượt 144 Hz từ dữ liệu tay 20 Hz, khung hình thoáng rõ nét hình học và chuyển 1↔2 tay liền mạch.
- **Đánh đổi:** Không còn vòng tròn trục 3D trực quan khi xoay; người dùng dựa vào viền sáng của khối active và các góc nhìn chuẩn SGK khi căn chỉnh chậm.
- **Đánh đổi:** Nhãn đỉnh DOM luôn nằm ở lớp overlay trên cùng (không bị depth-buffer 3D che khuất), phù hợp mục đích đọc nhanh đỉnh hình học khi giảng dạy.
