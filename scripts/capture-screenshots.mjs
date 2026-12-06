// capture-screenshots.mjs — headless-Chrome CDP driver for TailWatch (dev tool).
// Serves app/ on localhost, blocks calls to the CoinGecko API so the app
// deterministically renders its enriched snapshot.json fallback, verifies
// the render (pool count, score range, funnel + DEX numbers), and captures
// README screenshots into ../screenshots/.
//   node scripts/capture-screenshots.mjs
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const APP = join(ROOT, 'app');
const OUT = join(ROOT, 'screenshots');
const PORT = 8917;
const CDP = 9345;
const CHROME = '/home/hatch/chrome-dl/chrome-linux64/chrome';
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };

await mkdir(OUT, { recursive: true });
const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
    const file = join(APP, path);
    const s = await stat(file);
    if (!s.isFile()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  } catch { res.writeHead(404); res.end('not found'); }
});
await new Promise((r) => server.listen(PORT, r));

const chrome = spawn(CHROME, [
  '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--user-data-dir=/tmp/tailwatch-profile',
  `--remote-debugging-port=${CDP}`, '--window-size=1280,800', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(250);
  }
  throw new Error(`timeout waiting for ${label}`);
}

const version = await waitFor(async () => {
  const r = await fetch(`http://localhost:${CDP}/json/version`);
  return r.ok ? r.json() : null;
}, 20000, 'chrome CDP');
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));

let msgId = 0;
const pending = new Map();
const consoleErrors = [];
let sessionId = null;
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(msg.params.exceptionDetails?.exception?.description ?? 'exception');
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
  }
  if (msg.method === 'Fetch.requestPaused') {
    const { requestId, request } = msg.params;
    if (request.url.includes('coingecko.com')) {
      send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }, sessionId).catch(() => {});
    } else {
      send('Fetch.continueRequest', { requestId }, sessionId).catch(() => {});
    }
    return;
  }
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  }
};
function send(method, params = {}, sid) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }));
  });
}

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
await send('Page.enable', {}, sessionId);
await send('Runtime.enable', {}, sessionId);
await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId);
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);

const evalJs = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed');
  return r.result?.value;
};
async function shot(name) {
  await sleep(450);
  const { data } = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
  const file = join(OUT, name);
  await writeFile(file, Buffer.from(data, 'base64'));
  const s = await stat(file);
  console.log(`${name}: ${(s.size / 1024).toFixed(0)} KiB`);
}

try {
  await send('Page.navigate', { url: `http://localhost:${PORT}/index.html` }, sessionId);
  await waitFor(async () => {
    const ok = await evalJs(`document.querySelectorAll('.pool').length > 0 && document.getElementById('statusChip').textContent.includes('Snapshot')`);
    return ok ? true : null;
  }, 20000, 'snapshot render');

  const report = await evalJs(`(() => {
    const cards = [...document.querySelectorAll('.pool')];
    const scores = cards.map(c => parseInt(c.querySelector('.score-ring text').textContent, 10));
    const dexRows = [...document.querySelectorAll('.dexrow')].map(r => r.textContent.replace(/\\s+/g, ' ').trim());
    return {
      cards: cards.length,
      scoreMin: Math.min(...scores), scoreMax: Math.max(...scores),
      funnel: document.getElementById('funnelStats').textContent.replace(/\\s+/g, ' ').trim(),
      dexRows, dexInsight: document.getElementById('dexInsight').textContent,
      infoCards: document.querySelectorAll('.pool .infoline').length,
      brief: document.getElementById('briefText').textContent.slice(0, 220),
    };
  })()`);
  console.log('VERIFY', JSON.stringify(report, null, 1));

  await shot('1-funnel-brief.png');
  await evalJs(`document.querySelector('.dex-card').scrollIntoView()`);
  await shot('2-dex-panel.png');
  await evalJs(`document.getElementById('grid').scrollIntoView()`);
  await shot('3-radar.png');
  const clicked = await evalJs(`(() => {
    const card = [...document.querySelectorAll('.pool')].find(c => c.querySelector('.infoline'));
    if (!card) return false;
    card.scrollIntoView({ block: 'center' });
    card.click();
    return true;
  })()`);
  if (!clicked) throw new Error('no enriched card found to open the drawer');
  await waitFor(async () => {
    const ok = await evalJs(`!document.getElementById('drawer').hidden && document.getElementById('drawer').textContent.includes('Holders & security')`);
    return ok ? true : null;
  }, 10000, 'drawer with holder section');
  await shot('4-token-drawer.png');
} finally {
  chrome.kill();
  server.close();
  ws.close();
}
console.log('console errors:', consoleErrors.length === 0 ? 'none' : JSON.stringify(consoleErrors, null, 1));
process.exit(consoleErrors.length === 0 ? 0 : 1);
