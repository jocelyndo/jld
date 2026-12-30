# ADR-005: Holo Arcball Gimbal 3D, Magnetic View-Snap ±6° và Chế độ Xoay rảnh tay

- Trạng thái: Đã chấp nhận
- Ngày: 2026-12-29
- Liên quan: `packages/gesture-engine/src/types.ts`, `packages/gesture-engine/src/view-snap.ts`, `packages/gesture-engine/src/machine.ts`, `apps/web/src/features/viewport-3d/index.ts`, `apps/web/src/app/App.tsx`

## Bối cảnh

Sau Pha 1 tối ưu công thái học đầu vào (`CD Gain`, `Edge Auto-Orbit`, `Axis-Assist`), thao tác hình học không gian 3D vẫn gặp ba hạn chế thực tế:

- Người dùng khó hình dung trục xoay 3D trực quan khi xoay tự do bằng tay hoặc chuột.
- Khó căn chính xác các góc nhìn chuẩn sách giáo khoa (phối cảnh 3/4, chính diện, từ trên xuống, mặt đáy, mặt bên) chỉ bằng cử chỉ tay lơ lửng.
- Khi cần xoay liên tục nhiều vòng, việc vươn tay đè lên khối 3D vẫn gây mỏi vai và che khuất hình.

## Quyết định

1. **Holo Arcball Gimbal 3D tái sử dụng (`viewport-3d/index.ts`):**
   - Khởi tạo duy nhất một `HoloGimbalRig` dùng chung toàn cảnh gồm 1 `BufferGeometry` lồng kinh/vĩ tuyến (quay theo `entity.quaternion`) và 1 `TorusGeometry` chia sẻ cho 3 vòng trục ngang/dọc/chéo.
   - Tỷ lệ bám theo `boundingRadius * scale * 1.18`, nổi bật vòng trục tương ứng hướng xoay hiện tại (`<= 22°` ngang, `>= 68°` dọc, giữa là trục chéo động).
   - Mờ dần mượt (`GIMBAL_FADE_OUT_MS = 250` ms) khi thả tay, 0 cấp phát trong vòng lặp `rAF`, giải phóng toàn bộ bằng `.dispose()`.

2. **Magnetic View-Snap `±6°` tách lõi thuần TS (`view-snap.ts` + `viewport-3d/index.ts` + `App.tsx`):**
   - Định nghĩa `SGK_VIEW_PRESETS` (8 góc chuẩn tách nhau `>= 38,5°`) và `findMagneticViewSnap` thuần TypeScript trong `packages/gesture-engine` (chuẩn hóa quaternion, bất biến phủ kép $q \equiv -q$, căn bán cầu ngắn nhất cho `slerp`, an toàn với biên xấu).
   - Khi kết thúc xoay hoặc quán tính xoay giảm `<= 0,28 rad/s`, khối tự hút mượt (`slerp` trong `rAF`, `SNAP_SLERP_DAMPING = 14`) về góc chuẩn trong ngưỡng `±6°`.
   - Tuyệt đối không đẩy React state mỗi frame: `onViewSnap` chỉ phát rời rạc khi trạng thái/tên góc hút đổi, hiển thị pill gọn và tự ẩn sau `1200 ms`.

3. **Chế độ `Chạm trực tiếp` ↔ `Xoay rảnh tay` (`types.ts`, `machine.ts`, `App.tsx`):**
   - Bổ sung `InteractionMode = 'direct' | 'focus'` (mặc định `'direct'`), chuyển nhanh trên thanh công cụ qua `ref` không khởi động lại camera/Worker.
   - Ở `'direct'`: `pinch` ngoài nền trống khóa `idle` theo hit-test chặt, tuyệt đối không tác động hình cũ.
   - Ở `'focus'`: `pinch` ngoài nền trống xoay 360° khối tâm điểm (`activeObjectId` hoặc khối duy nhất) kèm tia kết nối mờ trên overlay 2D nối tay tới tâm khối.

## Đánh đổi & Hệ quả

- **Lợi ích:** Nâng cao cảm nhận trục không gian 3D, căn góc giảng dạy SGK tức thì, giảm mỏi vai khi đặt khuỷu tay nghỉ ở nền trống trong `Xoay rảnh tay`.
- **Lợi ích:** Toàn bộ toán học View-Snap và luật Focus Mode nằm trong `packages/gesture-engine`, kiểm thử 100% trên Node/Vitest không cần WebGL.
- **Đánh đổi:** Tái sử dụng một gimbal rig giúp tối ưu GPU/GC nhưng chỉ hiển thị cho một khối xoay tại mỗi thời điểm (phù hợp thao tác đơn khối hiện tại).
- **Đánh đổi:** Mặc định `'direct'` yêu cầu người dùng bấm chuyển sang `Xoay rảnh tay` khi muốn xoay từ xa, đổi lại giữ an toàn tuyệt đối chống xoay nhầm ngoài nền trống.
