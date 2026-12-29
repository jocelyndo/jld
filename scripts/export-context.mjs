// © 2026 JLD. Bảo lưu mọi quyền.
// scripts/export-context.mjs
// Công cụ xuất ngữ cảnh AI cho monorepo JLD:
// - Tự quét động packages/*, apps/web/src/features/*, workers/*.
// - Hỗ trợ --watch tự cập nhật realtime khi lưu/thêm/xóa tệp.
// - Tối ưu token, tự che chuỗi giống secret, tự chia PART không cắt đôi tệp.
//
// CÁCH DÙNG:
//   node scripts/export-context.mjs                        -> Mở menu chọn phân hệ động
//   node scripts/export-context.mjs full                   -> Xuất toàn bộ dự án
//   node scripts/export-context.mjs full --watch           -> Tự cập nhật realtime toàn dự án
//   node scripts/export-context.mjs gesture-engine --watch -> Realtime cho riêng 1 phân hệ
//   Flags: --watch | --raw | --strip-comments | --max-kb=280

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const rawArgs = process.argv.slice(2);
const WATCH_MODE = rawArgs.includes('--watch') || rawArgs.includes('-w');
const KEEP_RAW = rawArgs.includes('--raw');
const STRIP_COMMENTS = rawArgs.includes('--strip-comments');
const maxKbArg = rawArgs.find((a) => a.startsWith('--max-kb='));
const MAX_PART_BYTES = (maxKbArg ? parseInt(maxKbArg.split('=')[1], 10) || 280 : 280) * 1024;
const MAX_PART_LINES = 6000;
const DEBOUNCE_MS = 500;

const targetArg = rawArgs.find((a) => !a.startsWith('-'))?.trim() ?? null;

const EXCLUDE_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.git',
  '.next',
  '.vite',
  '.vercel',
  '.turbo',
  '.cache',
  '.vscode',
  '.idea',
]);

const EXCLUDE_FILES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  '.DS_Store',
  'Thumbs.db',
  '.eslintcache',
  'tsconfig.tsbuildinfo',
]);

const BINARY_EXTS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.svg',
  '.ico',
  '.avif',
  '.bmp',
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.mp4',
  '.webm',
  '.mov',
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.otf',
  '.wasm',
  '.task',
  '.tflite',
  '.bin',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.map',
  '.log',
  '.bak',
  '.tmp',
  '.swp',
  '.sqlite',
  '.db',
  '.pem',
  '.key',
]);

const ROOT_CONTEXT_FILES = [
  'AI_HANDOFF.md',
  'package.json',
  'pnpm-workspace.yaml',
  'tsconfig.json',
  'tsconfig.pure.json',
  'eslint.config.js',
  'vitest.config.ts',
  'apps/web/package.json',
  'apps/web/vite.config.ts',
  'apps/web/tsconfig.json',
];

const toPosix = (p) => p.replace(/\\/g, '/');
const toRel = (abs) => toPosix(path.relative(ROOT_DIR, abs));

function formatBytes(bytes) {
  if (bytes === 0) return '0B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${parseFloat((bytes / Math.pow(1024, i)).toFixed(1))}${units[i]}`;
}

function isIgnoredFileName(name, relPath = '') {
  if (EXCLUDE_FILES.has(name)) return true;
  if (relPath === 'scripts/export-context.mjs') return true;
  if (/^AI_CONTEXT.*\.txt\$/i.test(name)) return true;
  if (name.startsWith('.env') && name !== '.env.example') return true;
  if (name.endsWith('.min.js') || name.endsWith('.min.css') || name.endsWith('.bundle.js'))
    return true;
  const ext = path.extname(name).toLowerCase();
  return BINARY_EXTS.has(ext);
}

function shouldIgnoreWatchPath(relPosix) {
  if (!relPosix) return true;
  const segments = relPosix.split('/');
  if (segments.some((s) => EXCLUDE_DIRS.has(s))) return true;
  const base = segments[segments.length - 1] ?? '';
  return isIgnoredFileName(base, relPosix);
}

function discoverDynamicModules() {
  const modules = [{ id: 'FULL', name: 'Toàn bộ dự án JLD (tự động quét)', paths: ['.'] }];

  const listSubDirs = (relDir) => {
    const abs = path.join(ROOT_DIR, relDir);
    if (!fs.existsSync(abs)) return [];
    return fs
      .readdirSync(abs, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !EXCLUDE_DIRS.has(d.name))
      .map((d) => d.name)
      .sort();
  };

  for (const pkg of listSubDirs('packages')) {
    modules.push({
      id: pkg.toUpperCase().replace(/[^A-Z0-9]+/g, '_'),
      name: `Package thuần: packages/${pkg}`,
      paths: [`packages/${pkg}`, 'tests'],
    });
  }

  const webFeatures = listSubDirs('apps/web/src/features');
  if (fs.existsSync(path.join(ROOT_DIR, 'apps/web'))) {
    modules.push({
      id: 'WEB',
      name: 'Toàn bộ giao diện: apps/web',
      paths: ['apps/web'],
    });
  }

  for (const feat of webFeatures) {
    modules.push({
      id: `FEAT_${feat.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`,
      name: `Feature Web: apps/web/src/features/${feat}`,
      paths: [`apps/web/src/features/${feat}`, 'apps/web/src/app', 'apps/web/src/styles'],
    });
  }

  for (const worker of listSubDirs('workers')) {
    modules.push({
      id: `WORKER_${worker.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`,
      name: `Worker API: workers/${worker}`,
      paths: [`workers/${worker}`],
    });
  }

  return modules.map((m, idx) => ({ ...m, key: String(idx + 1) }));
}

function getPriority(relPath) {
  if (relPath === 'AI_HANDOFF.md') return 1;
  if (relPath === 'package.json' || relPath === 'pnpm-workspace.yaml') return 2;
  if (
    relPath.startsWith('tsconfig') ||
    relPath.startsWith('eslint.') ||
    relPath.startsWith('vitest.')
  )
    return 3;
  if (relPath.startsWith('packages/geo-kernel/')) return 4;
  if (relPath.startsWith('packages/gesture-engine/')) return 5;
  if (relPath.startsWith('packages/game-rules/')) return 6;
  if (relPath.startsWith('packages/')) return 7;
  if (relPath.startsWith('apps/web/src/styles/')) return 8;
  if (relPath.startsWith('apps/web/src/app/')) return 9;
  if (relPath.startsWith('apps/web/src/features/')) return 10;
  if (relPath.startsWith('apps/')) return 11;
  if (relPath.startsWith('workers/')) return 12;
  if (relPath.startsWith('tests/')) return 13;
  if (relPath.startsWith('scripts/') || relPath.startsWith('.github/')) return 14;
  if (relPath.startsWith('docs/')) return 15;
  return 20;
}

function collectFiles(absDir, out = []) {
  if (!fs.existsSync(absDir)) return out;
  const stat = fs.statSync(absDir);
  if (stat.isFile()) {
    const rel = toRel(absDir);
    if (!isIgnoredFileName(path.basename(absDir), rel)) out.push(absDir);
    return out;
  }

  let entries = [];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const entry of entries) {
    const full = path.join(absDir, entry.name);
    const rel = toRel(full);
    if (entry.isDirectory()) {
      if (!EXCLUDE_DIRS.has(entry.name) && entry.name !== 'public') {
        collectFiles(full, out);
      }
    } else if (entry.isFile() && !isIgnoredFileName(entry.name, rel)) {
      out.push(full);
    }
  }
  return out;
}

function buildCompactTree(absDir, prefix = '') {
  let out = '';
  let entries = [];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return '';
  }

  const filtered = entries
    .filter((e) => {
      if (e.isDirectory()) return !EXCLUDE_DIRS.has(e.name);
      return !isIgnoredFileName(e.name, toRel(path.join(absDir, e.name)));
    })
    .sort((a, b) =>
      a.isDirectory() !== b.isDirectory()
        ? a.isDirectory()
          ? -1
          : 1
        : a.name.localeCompare(b.name),
    );

  filtered.forEach((entry, idx) => {
    const isLast = idx === filtered.length - 1;
    const connector = isLast ? '└─ ' : '├─ ';
    const full = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      out += `${prefix}${connector}${entry.name}/\n`;
      out += buildCompactTree(full, prefix + (isLast ? '   ' : '│  '));
    } else {
      out += `${prefix}${connector}${entry.name}\n`;
    }
  });
  return out;
}

function extractExports(code) {
  const found = [];
  const re =
    /export\s+(?:default\s+)?(?:async\s+)?(?:function|const|let|class|interface|type|enum)\s+([A-Za-z0-9_]+)/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    if (!found.includes(m[1])) found.push(m[1]);
  }
  return found.length > 0 ? found.join(', ') : 'module';
}

function redactSecrets(text) {
  return text
    .replace(/(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,})/g, '[REDACTED_SECRET]')
    .replace(/(AIza[0-9A-Za-z_-]{30,})/g, '[REDACTED_GOOGLE_KEY]')
    .replace(/(gh[pousr]_[A-Za-z0-9]{20,})/g, '[REDACTED_GH_TOKEN]')
    .replace(/(Bearer\s+[A-Za-z0-9._~+/=-]{20,})/gi, 'Bearer [REDACTED_TOKEN]');
}

function optimizeCode(raw, ext) {
  let code = redactSecrets(raw.replace(/\r\n/g, '\n'));
  if (KEEP_RAW) return code.trimEnd();

  if (ext === 'json') {
    try {
      return JSON.stringify(JSON.parse(code), null, 1);
    } catch {
      // JSONC (có comment như tsconfig) giữ nguyên luồng text
    }
  }

  code = code
    .split('\n')
    .map((line) => line.replace(/[ \t]+\$/g, ''))
    .join('\n');

  code = code.replace(/^[ \t]*\/\/[ \t]*[=\-*~_]{4,}[ \t]*\n/gm, '');

  if (STRIP_COMMENTS && ['ts', 'tsx', 'js', 'jsx', 'mjs', 'css'].includes(ext)) {
    code = code.replace(
      /^[ \t]*\/\/(?![ \t]*(@ts-|eslint|prettier|vite|©|!|TODO|FIXME)).*\n/gm,
      '',
    );
  }

  code = code.replace(
    /data:(image|audio|font|application)\/[a-zA-Z0-9.+_-]+;base64,[A-Za-z0-9+/=]{250,}/g,
    (m) => `${m.slice(0, 48)}...[BASE64_${m.length}_CHARS]`,
  );

  if (['tsx', 'jsx', 'html', 'ts', 'js'].includes(ext)) {
    code = code.replace(/\bd=(["'])([^"']{320,})\1/g, (_m, q, data) => {
      return `d=${q}${data.slice(0, 40).trim()} ... [SVG_PATH_${data.length}_CHARS] ... ${data.slice(-16).trim()}${q}`;
    });
  }

  return code.replace(/\n{3,}/g, '\n\n').trim();
}

function cleanOldOutputs(baseName) {
  try {
    for (const name of fs.readdirSync(ROOT_DIR)) {
      if (
        name === `${baseName}.txt` ||
        (name.startsWith(`${baseName}_PART_`) && name.endsWith('.txt'))
      ) {
        fs.unlinkSync(path.join(ROOT_DIR, name));
      }
    }
  } catch {
    // Bỏ qua nếu không xóa được tệp cũ
  }
}

function exportModule(mod, reason = 'manual') {
  const baseName = `AI_CONTEXT_${mod.id}`;
  cleanOldOutputs(baseName);

  const fileSet = new Set();
  if (!mod.paths.includes('.')) {
    for (const relCfg of ROOT_CONTEXT_FILES) {
      const absCfg = path.join(ROOT_DIR, relCfg);
      if (fs.existsSync(absCfg) && fs.statSync(absCfg).isFile()) fileSet.add(absCfg);
    }
  }

  for (const relTarget of mod.paths) {
    const absTarget = path.resolve(ROOT_DIR, relTarget);
    for (const f of collectFiles(absTarget)) fileSet.add(f);
  }

  const sortedAbs = Array.from(fileSet).sort((a, b) => {
    const rA = toRel(a);
    const rB = toRel(b);
    const pA = getPriority(rA);
    const pB = getPriority(rB);
    return pA !== pB ? pA - pB : rA.localeCompare(rB);
  });

  let rawChars = 0;
  let optChars = 0;
  let totalLines = 0;

  const entries = sortedAbs.map((abs, idx) => {
    const rel = toRel(abs);
    const ext = path.extname(rel).slice(1).toLowerCase() || 'txt';
    const raw = fs.readFileSync(abs, 'utf8');
    rawChars += raw.length;
    const code = optimizeCode(raw, ext);
    optChars += code.length;
    const lines = code.split('\n').length;
    totalLines += lines;

    return {
      index: idx + 1,
      rel,
      ext,
      code,
      lines,
      bytes: Buffer.byteLength(code, 'utf8'),
      exportsSummary: extractExports(raw),
    };
  });

  const nowIso = new Date().toISOString();
  const header = [
    `# JLD AI CONTEXT | MODULE: ${mod.id} (${mod.name}) | UPDATED: ${nowIso}`,
    `# STATS: FILES=${entries.length} | LINES=${totalLines} | MODE=${KEEP_RAW ? 'RAW' : 'TOKEN_OPTIMIZED'}`,
    `# RULE: Logic, types & CSS preserved. Secrets auto-redacted; SVG/Base64 > 320 chars abbreviated.`,
    ``,
    `## 1. ARCHITECTURAL INDEX`,
    ...entries.map(
      (e) =>
        `${String(e.index).padStart(2, '0')}. ${e.rel} (${e.lines}L, ${formatBytes(e.bytes)}) -> [${e.exportsSummary}]`,
    ),
    ``,
    `## 2. SOURCE TREE`,
    '```text',
    '.',
    buildCompactTree(ROOT_DIR).trimEnd(),
    '```',
    ``,
    `## 3. COMPLETE SOURCE CODE`,
    ``,
  ].join('\n');

  const blocks = entries.map(
    (e) =>
      `### [${String(e.index).padStart(2, '0')}/${entries.length}] ${e.rel} (L:${e.lines})\n\`\`\`${e.ext}\n${e.code}\n\`\`\`\n// END ${e.rel}\n\n`,
  );

  const chunks = [];
  let curChunk = header;
  let curLines = header.split('\n').length;

  for (const block of blocks) {
    const bBytes = Buffer.byteLength(block, 'utf8');
    const bLines = block.split('\n').length;
    const cBytes = Buffer.byteLength(curChunk, 'utf8');

    if (
      curChunk !== header &&
      (cBytes + bBytes > MAX_PART_BYTES || curLines + bLines > MAX_PART_LINES)
    ) {
      chunks.push(curChunk);
      curChunk = `# CONTINUED: ${mod.id} — PART ${chunks.length + 1} (TOTAL FILES: ${entries.length})\n\n${block}`;
      curLines = curChunk.split('\n').length;
    } else {
      curChunk += block;
      curLines += bLines;
    }
  }
  if (curChunk.length > 0) chunks.push(curChunk);

  const written = [];
  chunks.forEach((content, idx) => {
    const fileName = chunks.length === 1 ? `${baseName}.txt` : `${baseName}_PART_${idx + 1}.txt`;
    fs.writeFileSync(path.join(ROOT_DIR, fileName), content, 'utf8');
    written.push({ fileName, size: formatBytes(Buffer.byteLength(content, 'utf8')) });
  });

  const totalBytes = chunks.reduce((s, c) => s + Buffer.byteLength(c, 'utf8'), 0);
  const savedPct = rawChars > 0 ? (((rawChars - optChars) / rawChars) * 100).toFixed(1) : '0.0';
  const estTokens = Math.round(totalBytes / 3.8);
  const timeStr = new Date().toLocaleTimeString('vi-VN');

  console.log(
    `[${timeStr}] ✅ ${baseName} (${reason}) | ${entries.length} files, ${totalLines}L, ${formatBytes(totalBytes)} (~${estTokens.toLocaleString('vi-VN')} tokens, -${savedPct}%) -> ${written.map((w) => `${w.fileName}(${w.size})`).join(', ')}`,
  );
}

function startWatcher(mod) {
  exportModule(mod, 'init');
  console.log(`👀 Đang theo dõi realtime cho [${mod.id}]... (nhấn Ctrl + C để dừng)\n`);

  let timer = null;
  let lastTrigger = '';

  try {
    const watcher = fs.watch(ROOT_DIR, { recursive: true }, (_event, filename) => {
      if (!filename) return;
      const relPosix = toPosix(String(filename));
      if (shouldIgnoreWatchPath(relPosix)) return;

      lastTrigger = relPosix;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          exportModule(mod, `change: ${lastTrigger}`);
        } catch (err) {
          console.error(`❌ Lỗi tự cập nhật (${lastTrigger}):`, err.message);
        }
      }, DEBOUNCE_MS);
    });

    process.on('SIGINT', () => {
      watcher.close();
      console.log('\n🛑 Đã dừng chế độ theo dõi realtime.');
      process.exit(0);
    });
  } catch (err) {
    console.error('❌ Không bật được fs.watch:', err.message);
    process.exit(1);
  }
}

function runWithModule(mod) {
  if (WATCH_MODE) {
    startWatcher(mod);
  } else {
    exportModule(mod, 'manual');
  }
}

function resolveModuleArg(modules, query) {
  const q = query.toLowerCase();
  const matched =
    modules.find((m) => m.key === q) ||
    modules.find((m) => m.id.toLowerCase() === q) ||
    modules.find((m) => m.paths.some((p) => p.toLowerCase().includes(q)));
  if (matched) return matched;

  const abs = path.resolve(ROOT_DIR, query);
  if (fs.existsSync(abs)) {
    const id =
      path
        .basename(abs)
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_') || 'CUSTOM';
    return { key: 'custom', id, name: `Tùy chỉnh (${toRel(abs)})`, paths: [toRel(abs)] };
  }
  return null;
}

const modules = discoverDynamicModules();

if (targetArg) {
  const resolved = resolveModuleArg(modules, targetArg);
  if (resolved) {
    runWithModule(resolved);
  } else {
    console.error(`❌ Không tìm thấy phân hệ hoặc thư mục: ${targetArg}`);
    process.exit(1);
  }
} else {
  console.log('\n================ JLD AI CONTEXT EXPORTER (TỰ ĐỘNG) ================');
  for (const m of modules) {
    console.log(` [${m.key}] ${m.name}`);
  }
  console.log(' [q] Thoát');
  console.log('===================================================================');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question("👉 Chọn số (có thể thêm 'w' sau số để bật realtime, VD: 1w): ", (ans) => {
    rl.close();
    const clean = ans.trim().toLowerCase();
    if (clean === 'q' || !clean) process.exit(0);
    const wantWatch = clean.endsWith('w');
    const key = wantWatch ? clean.slice(0, -1).trim() : clean;
    const chosen = modules.find((m) => m.key === key);
    if (!chosen) {
      console.error('⚠️ Lựa chọn không hợp lệ.');
      process.exit(1);
    }
    if (wantWatch || WATCH_MODE) startWatcher(chosen);
    else exportModule(chosen, 'manual');
  });
}
