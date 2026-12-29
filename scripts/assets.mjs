import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
mkdirSync('public/models', { recursive: true });
cpSync('node_modules/@mediapipe/tasks-vision/wasm', 'public/wasm', { recursive: true });
const f = 'public/models/hand_landmarker.task';
if (!existsSync(f)) {
  const r = await fetch(
    'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
  );
  if (!r.ok) throw new Error('Không tải được mô hình');
  writeFileSync(f, Buffer.from(await r.arrayBuffer()));
}
