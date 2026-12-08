/**
 * Local verification harness for the in-app browser and screenshot pipeline.
 *
 * It builds nothing and touches no user data: it serves one HTML page from 127.0.0.1, embeds it in a
 * real <webview>, then captures the viewport and the full page through the compiled main-process
 * module. Run `npm run build` first, then:
 *
 *   npx electron scripts/dev/browser-harness.cjs
 */
const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const { captureWebContents } = require(
  path.join(__dirname, '..', '..', 'dist-electron', 'electron', 'main', 'services', 'screenshots.js'),
);

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Harness</title>
<style>body{margin:0;font-family:system-ui;background:#fff}h1{padding:24px;color:#0f766e}
.tall{height:2400px;background:linear-gradient(#e6fffa,#fff0f0)}</style></head>
<body><h1 id="mark">harness-ok</h1><div class="tall"></div></body></html>`;

function pngSize(buffer) {
  if (buffer.length < 24) throw new Error('PNG too short');
  const signature = buffer.subarray(0, 8).toString('hex');
  if (signature !== '89504e470d0a1a0a') throw new Error('Not a PNG');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function fail(message) {
  console.error(`HARNESS FAILED: ${message}`);
  app.exit(1);
}

const timeout = setTimeout(() => fail('timed out after 60s'), 60_000);
timeout.unref?.();

app.whenReady().then(async () => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}/`;

  const window = new BrowserWindow({
    width: 900,
    height: 700,
    show: true,
    webPreferences: { webviewTag: true, contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  await window.loadFile(path.join(__dirname, 'browser-harness.html'));

  let guest;
  const attached = new Promise((resolve) => {
    window.webContents.once('did-attach-webview', (_event, webContents) => {
      guest = webContents;
      resolve();
    });
  });

  await window.webContents.executeJavaScript(`
    const view = document.createElement('webview');
    view.setAttribute('partition', 'persist:locacode-harness');
    view.setAttribute('src', ${JSON.stringify(url)});
    view.style.width = '800px';
    view.style.height = '600px';
    view.style.border = '0';
    document.getElementById('host').appendChild(view);
    true;
  `);

  await Promise.race([attached, new Promise((_resolve, reject) => setTimeout(() => reject(new Error('webview never attached')), 20_000))]);

  const loaded = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('page never finished loading')), 20_000);
    guest.once('did-stop-loading', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  await loaded;

  const mark = await guest.executeJavaScript('document.getElementById("mark").textContent');
  if (mark !== 'harness-ok') throw new Error(`unexpected page content: ${String(mark)}`);

  const viewport = await captureWebContents(guest, { fullPage: false });
  const full = await captureWebContents(guest, { fullPage: true });
  const viewportSize = pngSize(viewport.png);
  const fullSize = pngSize(full.png);

  if (viewportSize.width < 100 || viewportSize.height < 100) throw new Error(`viewport capture too small: ${JSON.stringify(viewportSize)}`);
  if (fullSize.height <= viewportSize.height) throw new Error(`full-page capture (${fullSize.height}) is not taller than the viewport (${viewportSize.height})`);

  const outDir = path.join(os.tmpdir(), 'locacode-browser-harness');
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, 'viewport.png'), viewport.png);
  await fs.writeFile(path.join(outDir, 'full.png'), full.png);

  console.log(
    `HARNESS OK viewport=${viewportSize.width}x${viewportSize.height} full=${fullSize.width}x${fullSize.height} ` +
      `files=${outDir}${viewport.note ? ` note=${viewport.note}` : ''}${full.note ? ` note=${full.note}` : ''}`,
  );
  clearTimeout(timeout);
  server.close();
  app.exit(0);
}).catch((error) => fail(error.stack || String(error)));
