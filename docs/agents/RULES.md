# JLD Shared Agent Rules
- Báo cáo bằng tiếng Việt ngắn gọn, đi thẳng vào kỹ thuật (tên tệp, dòng code, lệnh kiểm chứng).
- `packages/*` (`gesture-engine`, `geo-kernel`) là TypeScript thuần (`tsconfig.pure.json`): CẤM import `react`, `three`, `@mediapipe/*`, `apps/*`, và CẤM `window`, `document`, `Date.now()` (truyền thời gian qua `timestampMs`).
- Cập nhật transform 3D / nội suy chạy trong `requestAnimationFrame`, không đẩy vào React state mỗi frame; hạn chế tạo object rác trong vòng lặp nóng.
- Dòng 1 mọi tệp `.ts`/`.tsx` bắt đầu chính xác bằng: `// © 2026 JLD. Bảo lưu mọi quyền.` (không khoảng trắng đầu dòng, không UTF-8 BOM).
- TypeScript strict: tránh `any`, không để `// TODO`, không tự cài thêm package, không sửa `.env*` hoặc `LICENSE` khi chưa được duyệt.
- Không đọc `node_modules/`, `dist/`, `public/`, `pnpm-lock.yaml`, `AI_CONTEXT*.txt`.
- Terminal là Windows PowerShell 5.1: dùng `;` thay cho `&&` khi nối lệnh.
- Cổng nghiệm thu bắt buộc sau khi sửa code: `pnpm check:all` đạt exit code 0.
- Mọi thay đổi kiến trúc lớn phải cập nhật hoặc thêm ADR tương ứng trong `docs/decisions/`.
- Cuối mỗi task, đề xuất sẵn 1 dòng commit message theo Conventional Commits (`feat(...)`, `fix(...)`, `perf(...)`, `chore(...)`, `docs(...)`).
- Mọi tác vụ kiến trúc, tối ưu hiệu năng, CV/WebGL hoặc sửa lỗi đa tầng bắt buộc đọc và tuân thủ 5 bất biến trong docs/agents/PRINCIPAL_SPATIAL_PROMPT.md.


## Quy tắc hoàn tất tự động (Auto-Finish)
- Sau khi chỉnh sửa mã nguồn, tự động chạy pnpm check:all (PowerShell 5.1 dùng ; thay cho &&); nếu fail lint/type/test/build thì tự sửa và chạy lại tối đa 3 lần cho đến khi đạt EXIT=0.
- Chỉ khi pnpm check:all đạt EXIT=0 VÀ nhánh Git hiện tại là nhánh feature (TUYỆT ĐỐI KHÔNG tự động commit/push khi đang đứng trên main), tự động chạy git add -A, git commit theo chuẩn Conventional Commit và git push -u origin <nhánh-hiện-tại>.
- Khi toàn bộ lệnh thành công, trả về 1 bảng tóm tắt ngắn bắt đầu bằng [100% SUCCESS] kèm số lượng test pass, tên commit và tối đa 3 gạch đầu dòng để người dùng kiểm thử thực tế trên webcam. Nếu sau 3 lần thử vẫn lỗi thì dừng ngay và báo [BLOCKED] kèm lỗi gốc.
