# ADR-002: Đẩy MediaPipe sang Web Worker để giữ mượt viewport 3D

- Trạng thái: Đã chấp nhận
- Ngày: 2026-12-29
- Liên quan: `apps/web/src/app/App.tsx`, `apps/web/src/features/hand-input/worker.ts`

## Bối cảnh

Chạy nhận diện bàn tay bằng `@mediapipe/tasks-vision` (HandLandmarker) trực tiếp trên main thread sẽ tranh chấp CPU với vòng lặp render `requestAnimationFrame` (rAF) của Three.js và xử lý sự kiện UI. Khi suy luận chậm hoặc dao động, khung hình 3D dễ bị giật cục dù renderer bản thân không quá tải.

## Quyết định

- Đặt chế độ mặc định là `worker`: `type TrackerRuntime = 'main' | 'worker'`, khởi tạo `useState<TrackerRuntime>('worker')` trong `apps/web/src/app/App.tsx`.
- Khởi tạo `new Worker(new URL('../features/hand-input/worker.ts', import.meta.url))` và chuyển khung hình video sang Worker bằng transferable object: `postMessage({ type: 'frame', frame, t }, [frame])` để tránh sao chép bộ nhớ.
- Main thread chỉ điều phối vòng rAF chung của Three.js cùng lời gọi vào `gesture-engine`; cập nhật transform 3D diễn ra trực tiếp trong rAF và không đẩy vào React state mỗi frame.
- Khi dừng camera hoặc unmount, main thread gửi `{ type: 'dispose' }` rồi gọi `worker.terminate()` để giải phóng tài nguyên.
- Giữ lại chế độ dự phòng `'main'` (nhãn UI "Siêu nhạy GPU") cho máy cấu hình mạnh cần cắt giảm tối đa độ trễ khung hình.
- Ghi chú rõ: nhãn UI `'Worker 144 FPS'` và mục tiêu 144 Hz là mục tiêu thiết kế/hiển thị trên giao diện, **không phải** số liệu benchmark cố định trên mọi thiết bị.

## Đánh đổi & Hệ quả

- **Lợi ích:** Tách tải suy luận MediaPipe khỏi main thread, giảm nguy cơ khựng khung hình khi xoay/kéo mô hình 3D và giữ UI phản hồi ổn định.
- **Lợi ích:** Vẫn giữ đường lui `'main'` khi trình duyệt gặp lỗi Worker hoặc người dùng muốn ưu tiên độ trễ tối thiểu trên phần cứng mạnh.
- **Đánh đổi:** Tốn thêm một lượt truyền nhận `postMessage` giữa main thread và Worker.
- **Đánh đổi:** Tăng độ phức tạp quản lý vòng đời tài nguyên (`dispose`, `terminate`), chống thông điệp đến muộn sau khi hủy, và cần nhánh xử lý lỗi `worker.onerror` rõ ràng.
- **Kiểm chứng:** Tiếp tục theo dõi độ mượt thực tế và hành vi fallback `'main'` theo `docs/specs/moc0-device-checklist.md`.
