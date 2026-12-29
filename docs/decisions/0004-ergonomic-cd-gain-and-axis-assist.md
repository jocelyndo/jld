# ADR-003: Công thái học chống mỏi vai bằng CD Gain, Edge Auto-Orbit và Axis-Assist

- Trạng thái: Đã chấp nhận
- Ngày: 2026-12-29
- Liên quan: `packages/gesture-engine/src/motion.ts`, `packages/gesture-engine/src/machine.ts`, `docs/specs/moc0-device-checklist.md`

## Bối cảnh

Thao tác hình học 3D lơ lửng trước webcam kéo dài dễ gây hội chứng mỏi vai/tay (**Gorilla Arm**): người dùng phải vung tay xa để xoay đủ 360°, khó giữ đường xoay thẳng theo trục khi mỏi, và hay bấm/chọn nhầm do run tay tự nhiên của camera.

## Quyết định

Áp dụng bốn cơ chế công thái học trực tiếp trong lõi thuần TypeScript với các hằng số cụ thể từ `motion.ts` và `machine.ts`:

- **Velocity-Based CD Gain (`motion.ts`):** Hệ số khuếch đại góc tăng phi tuyến theo `smoothstep` từ `GAIN_MIN = 0.85` đến `GAIN_MAX = 2.8` trên dải tốc độ `GAIN_SPEED_LOW = 1` đến `GAIN_SPEED_HIGH = 7` (cỡ lòng bàn tay mỗi giây). Di chuyển chậm cho độ chính xác cao; vẩy nhanh xoay được góc lớn với biên độ tay nhỏ.
- **Edge-Zone Auto-Orbit (`motion.ts`):** Khi điểm chụm đi vào vùng biên `EDGE_ZONE_MARGIN = 0.12` (12% mỗi cạnh) hoặc vượt bán kính thoải mái `EDGE_ORBIT_COMFORT_RADIUS = 0.25` (ramp `EDGE_ORBIT_COMFORT_RAMP = 0.15`), mô hình tự xoay liên tục tới tối đa `EDGE_ORBIT_MAX_SPEED = 0.75`, có chặn bước thời gian `EDGE_ORBIT_MAX_DT_MS = 50`.
- **Smart Axis-Assist (`motion.ts`):** Nếu độ lệch khỏi trục ngang/dọc `<= 8°` (`AXIS_ASSIST_FULL_DEG = 8`), nén trục phụ còn `AXIS_MINOR_FACTOR = 0.18` (18%); nội suy mượt dần tới `AXIS_ASSIST_DEG = 12` (`12°`); từ `12°` trở lên mở tự do 360°.
- **Dwell & Phanh có vùng bảo vệ (`machine.ts`):** Rà bằng 1 ngón trỏ cần giữ yên `POINT_DWELL_MS = 600` ms trong bán kính rung đẳng hướng `POINT_DWELL_RADIUS = 0.035` để khóa chọn và mang 1:1. Phanh dừng khi xòe 5 ngón cần giữ yên `BRAKE_HOLD_MS = 150` ms với vùng bảo vệ sau thả `POST_RELEASE_BRAKE_GUARD_MS = 320` ms; cửa sổ gạt flick là `FLICK_WINDOW_MS = 150` ms.

## Đánh đổi & Hệ quả

- **Lợi ích:** Giảm đáng kể quãng đường vung tay khi xoay 360°, hỗ trợ căn trục thẳng mượt mà và hạn chế chọn/phanh nhầm do rung tay hoặc trễ nhận diện.
- **Đánh đổi:** Đường cong CD Gain phi tuyến đòi hỏi người dùng mới mất một khoảng thời gian ngắn để quen cảm giác.
- **Đánh đổi:** Cơ chế dwell `600` ms làm thao tác chọn chậm hơn so với nhấp chuột trực tiếp.
- **Đánh đổi:** Bộ hằng số hiện được tinh chỉnh theo cảm giác sử dụng; cần tiếp tục kiểm thử thực tế trên nhiều thiết bị theo `docs/specs/moc0-device-checklist.md`.
