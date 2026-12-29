import { readdirSync, readFileSync } from 'node:fs';
const skip = ['node_modules', 'dist', 'public', '.git', 'coverage'];
const files = (d) =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    skip.includes(e.name) ? [] : e.isDirectory() ? files(d + '/' + e.name) : [d + '/' + e.name],
  );
const bad = files('.').filter((f) =>
  /AIza[\w-]{35}|-----BEGIN [A-Z ]*PRIVATE KEY|sk-[A-Za-z0-9_-]{32,}/.test(readFileSync(f, 'utf8')),
);
if (bad.length) {
  console.error(bad.join('\n'));
  process.exit(1);
}
console.log('Đạt');
