# JLD

Hình học không gian điều khiển bằng tay.

## Chạy

    corepack enable
    pnpm install
    pnpm dev
    pnpm test
    pnpm build
    pnpm check:all

Lần chạy `dev` đầu cần mạng để tải mô hình.

## Kiến trúc

camera → Worker → gesture-engine → Command → geo-kernel → renderer. Chuột và cảm ứng phát cùng loại Command.
