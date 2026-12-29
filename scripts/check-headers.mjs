import { readdirSync, readFileSync } from 'node:fs';
const skip = ['node_modules', 'dist', 'public', '.git', 'coverage'];
const files = (d) =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    skip.includes(e.name) ? [] : e.isDirectory() ? files(d + '/' + e.name) : [d + '/' + e.name],
  );
const bad = files('.').filter(
  (f) =>
    /\.tsx?$/.test(f) && !readFileSync(f, 'utf8').startsWith('// © 2026 JLD. Bảo lưu mọi quyền.'),
);
if (bad.length) {
  console.error(bad.join('\n'));
  process.exit(1);
}
console.log('Đạt');
