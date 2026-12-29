import { execSync } from 'node:child_process';
const list = JSON.parse(execSync('pnpm licenses list --json').toString());
const bad = Object.keys(list).filter((k) => /GPL|SSPL/i.test(k));
if (bad.length) {
  console.error(bad.join('\n'));
  process.exit(1);
}
console.log('Đạt');
