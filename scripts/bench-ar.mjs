import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const DIST_DIR = resolve('apps/web/dist');
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const USE_HEADED = process.argv.includes('--headed');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.task': 'application/octet-stream',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

function startStaticServer() {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const safeRel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      let filePath = join(DIST_DIR, safeRel);
      if (!filePath.startsWith(DIST_DIR) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
        filePath = join(DIST_DIR, 'index.html');
      }
      try {
        const data = readFileSync(filePath);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[extname(filePath).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store',
        });
        res.end(data);
      } catch (err) {
        res.writeHead(500);
        res.end(String(err));
      }
    });
    server.on('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        rejectPromise(new Error('Không lấy được cổng server cục bộ'));
        return;
      }
      resolvePromise({ server, url: 'http://127.0.0.1:' + String(addr.port) + '/' });
    });
  });
}

function median(values) {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

async function launchEdge(headed) {
  const args = [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-angle=d3d11',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
  ];
  if (!headed) {
    args.push('--headless=new');
  }
  return chromium.launch({
    headless: false,
    executablePath: existsSync(EDGE_PATH) ? EDGE_PATH : undefined,
    channel: existsSync(EDGE_PATH) ? undefined : 'msedge',
    args,
  });
}

async function main() {
  if (!existsSync(join(DIST_DIR, 'index.html'))) {
    console.error('[BENCH FAIL] Chưa có apps/web/dist. Hãy chạy pnpm build trước.');
    process.exit(1);
  }

  const { server, url } = await startStaticServer();
  let browser;
  try {
    browser = await launchEdge(USE_HEADED);
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();

    const errors = [];
    page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        errors.push('console.error: ' + msg.text());
      }
    });

    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /AR Camera/i }).click();

    await page.waitForFunction(
      () => {
        const p = window.__JLD_PERF__;
        return Boolean(p && p.delegate !== 'unknown' && p.handHz > 0);
      },
      { timeout: 20000 },
    );

    // Warm-up 2 giây trước khi đo ổn định
    await page.waitForTimeout(2000);
    const startPerf = await page.evaluate(() => ({ ...(window.__JLD_PERF__ || {}) }));
    const trackSettings = await page.evaluate(() => {
      const video = document.querySelector('video');
      const stream = video && video.srcObject;
      const track = stream && typeof stream.getVideoTracks === 'function' ? stream.getVideoTracks()[0] : null;
      return track && typeof track.getSettings === 'function' ? track.getSettings() : null;
    });
    if (trackSettings) {
      console.log('Camera track settings:', trackSettings);
    }

    const samples = [];
    for (let i = 0; i < 10; i += 1) {
      await page.waitForTimeout(500);
      samples.push(await page.evaluate(() => ({ ...(window.__JLD_PERF__ || {}) })));
    }
    const endPerf = samples[samples.length - 1] ?? startPerf;

    const avgHandHz =
      samples.reduce((sum, s) => sum + (s.handHz || 0), 0) / Math.max(1, samples.length);
    const avgRenderFps =
      samples.reduce((sum, s) => sum + (s.renderFps || 0), 0) / Math.max(1, samples.length);
    const medDetectP50 = median(samples.map((s) => s.detectP50Ms || s.detectMs || 0));
    const medDetectP95 = median(samples.map((s) => s.detectP95Ms || s.detectMs || 0));
    const reactRenderDelta = (endPerf.reactRenderCount || 0) - (startPerf.reactRenderCount || 0);

    const sourceFps =
      trackSettings && typeof trackSettings.frameRate === 'number' && trackSettings.frameRate > 0
        ? trackSettings.frameRate
        : 30;
    const minExpectedHz = sourceFps >= 25 ? 25 : Number((sourceFps * 0.9).toFixed(1));
    const medLoopMs = median(samples.map((s) => s.loopMs || 0));

    const summary = {
      delegate: endPerf.delegate,
      numHands: endPerf.numHands,
      input: String(endPerf.inputWidth) + 'x' + String(endPerf.inputHeight),
      video: String(endPerf.videoWidth) + 'x' + String(endPerf.videoHeight),
      sourceFps,
      pixelRatio: endPerf.pixelRatio,
      fov: endPerf.fov,
      cameraZ: endPerf.cameraZ,
      cameraY: endPerf.cameraY,
      cameraFar: endPerf.cameraFar,
      renderFps: Number(avgRenderFps.toFixed(1)),
      handHz: Number(avgHandHz.toFixed(1)),
      detectP50Ms: Number(medDetectP50.toFixed(1)),
      detectP95Ms: Number(medDetectP95.toFixed(1)),
      loopMs: Number(medLoopMs.toFixed(1)),
      reactRenderDelta,
      errorsCount: errors.length,
    };

    console.log('=== KẾT QUẢ BENCHMARK AR (EDGE GPU + FAKE CAMERA) ===');
    console.table(summary);
    if (errors.length > 0) {
      console.warn('Console/Page errors:', errors.slice(0, 5));
    }

    const checks = [
      ['delegate === GPU', endPerf.delegate === 'GPU', endPerf.delegate],
      ['numHands === 1', endPerf.numHands === 1, endPerf.numHands],
      ['pixelRatio === 1', endPerf.pixelRatio === 1, endPerf.pixelRatio],
      ['fov === 58', endPerf.fov === 58, endPerf.fov],
      ['cameraZ === 9', endPerf.cameraZ === 9, endPerf.cameraZ],
      ['inputWidth <= 256', (endPerf.inputWidth || 999) <= 256, endPerf.inputWidth],
      ['renderFps <= 65', avgRenderFps <= 65, avgRenderFps.toFixed(1)],
      [
        'handHz >= ' + String(minExpectedHz) + ' (source=' + String(sourceFps) + 'fps)',
        avgHandHz >= minExpectedHz,
        avgHandHz.toFixed(1),
      ],
      ['detectP50Ms <= 30', medDetectP50 <= 30, medDetectP50.toFixed(1)],
      ['reactRenderDelta === 0', reactRenderDelta === 0, reactRenderDelta],
    ];

    let failed = false;
    for (const [label, ok, val] of checks) {
      console.log((ok ? '[PASS] ' : '[FAIL] ') + label + ' (actual=' + String(val) + ')');
      if (!ok) {
        failed = true;
      }
    }

    if (failed) {
      process.exitCode = 1;
    }
  } finally {
    await browser?.close();
    server.close();
  }
}

main().catch((err) => {
  console.error('[BENCH ERROR]', err);
  process.exit(1);
});
