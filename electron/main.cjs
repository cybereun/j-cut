// J-Cut Electron 메인 프로세스
const { app, BrowserWindow, ipcMain, dialog, protocol, shell, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Readable } = require('node:stream');
const ff = require('./ffmpeg.cjs');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, bypassCSP: true } },
]);

const DIST = path.join(__dirname, '..', 'dist');
const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
  '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/webm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac',
  '.woff2': 'font/woff2', '.ttf': 'font/ttf',
};
const mimeOf = (p) => MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';

function fileResponse(filePath, request) {
  const stat = fs.statSync(filePath);
  const size = stat.size;
  const range = request.headers.get('range');
  const headers = {
    'Content-Type': mimeOf(filePath),
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : size - 1;
    if (!m || !m[1]) {
      if (m && m[2]) {
        start = Math.max(0, size - parseInt(m[2], 10));
        end = size - 1;
      }
    }
    end = Math.min(end, size - 1);
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
    }
    const stream = fs.createReadStream(filePath, { start, end });
    return new Response(Readable.toWeb(stream), {
      status: 206,
      headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) },
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(filePath)), {
    status: 200,
    headers: { ...headers, 'Content-Length': String(size) },
  });
}

let win = null;
let currentExport = null;
const userDir = () => app.getPath('userData');

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 960,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#101114',
    title: 'J-Cut',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  const dev = process.env.VITE_DEV_SERVER_URL;
  if (dev) win.loadURL(dev);
  else win.loadURL('app://jcut/index.html');
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('close', (e) => {
    if (win.__forceClose) return;
    e.preventDefault();
    win.webContents.send('app:before-close');
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  protocol.handle('app', (request) => {
    const url = new URL(request.url);
    let p = decodeURIComponent(url.pathname);
    if (p === '/' || !p) p = '/index.html';
    const full = path.normalize(path.join(DIST, p));
    if (!full.startsWith(DIST) || !fs.existsSync(full)) return new Response('Not found', { status: 404 });
    return fileResponse(full, request);
  });
  protocol.handle('media', (request) => {
    // media://local/<encodeURIComponent(절대경로)>
    try {
      const url = new URL(request.url);
      const filePath = decodeURIComponent(url.pathname.slice(1));
      if (!fs.existsSync(filePath)) return new Response('Not found', { status: 404 });
      return fileResponse(filePath, request);
    } catch (e) {
      return new Response(String(e), { status: 500 });
    }
  });
  // 로컬 폰트 목록(queryLocalFonts) 허용
  const ses = require('electron').session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(['local-fonts', 'clipboard-sanitized-write', 'media'].includes(permission)));
  ses.setPermissionCheckHandler((_wc, permission) => ['local-fonts', 'clipboard-sanitized-write', 'media'].includes(permission));
  createWindow();
});

app.on('window-all-closed', () => app.quit());

// ───────────── IPC ─────────────
const handle = (ch, fn) =>
  ipcMain.handle(ch, async (_e, ...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  });

handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, tmp: os.tmpdir(), userData: userDir() }));
handle('app:close', () => {
  win.__forceClose = true;
  win.close();
});
handle('dialog:openMedia', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '미디어 가져오기',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '미디어', extensions: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v', 'wmv', 'flv', 'mts', 'ts', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] },
      { name: '모든 파일', extensions: ['*'] },
    ],
  });
  return r.canceled ? [] : r.filePaths;
});
handle('dialog:openProject', async () => {
  const r = await dialog.showOpenDialog(win, { title: '프로젝트 열기', properties: ['openFile'], filters: [{ name: 'J-Cut 프로젝트', extensions: ['jcut'] }] });
  if (r.canceled) return null;
  return { path: r.filePaths[0], content: fs.readFileSync(r.filePaths[0], 'utf8') };
});
handle('dialog:save', async (opts) => {
  const r = await dialog.showSaveDialog(win, opts);
  return r.canceled ? null : r.filePath;
});
handle('dialog:openFile', async (opts) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], ...opts });
  return r.canceled ? null : r.filePaths[0];
});
handle('fs:writeText', (p, content) => fs.writeFileSync(p, content, 'utf8'));
handle('fs:readText', (p) => fs.readFileSync(p, 'utf8'));
handle('fs:exists', (p) => fs.existsSync(p));
handle('autosave:write', (content) => {
  fs.mkdirSync(userDir(), { recursive: true });
  fs.writeFileSync(path.join(userDir(), 'autosave.jcut'), content, 'utf8');
});
handle('autosave:read', () => {
  const p = path.join(userDir(), 'autosave.jcut');
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
});
handle('shell:showItem', (p) => shell.showItemInFolder(p));

handle('media:probe', (p) => ff.probe(p));
handle('media:thumbnail', (p, t) => ff.thumbnail(p, t));
handle('media:filmstrip', (p, d) => ff.filmstrip(p, d));
handle('media:levels', (p) => ff.audioLevels(p));
handle('media:proxy', (id, p, info) =>
  ff.makeProxy(p, path.join(userDir(), 'proxies'), (v) => win && win.webContents.send('media:proxy-progress', id, v), info),
);
handle('ffmpeg:encoders', () => ff.detectEncoders());
handle('media:processAudio', (key, p, filters, duration) =>
  ff.processAudio(p, filters, path.join(userDir(), 'audiofx'), duration, (v) => win && win.webContents.send('media:audiofx-progress', key, v)),
);
handle('matte:start', (p, info) => ff.matteStart(p, info, path.join(userDir(), 'mattes')));
handle('matte:next', (id) => ff.matteNext(id));
handle('matte:write', (id, data) => ff.matteWrite(id, data));
handle('matte:finish', (id) => ff.matteFinish(id));
handle('matte:cancel', (id) => ff.matteCancel(id));

handle('export:run', async (plan, retryPlan) => {
  if (currentExport) throw new Error('이미 내보내기가 진행 중입니다');
  const ctrl = new AbortController();
  currentExport = ctrl;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jcut-'));
  const progress = (v) => win && win.webContents.send('export:progress', v);
  try {
    try {
      await ff.runExport(plan, tmpDir, progress, ctrl.signal);
    } catch (e) {
      if (ctrl.signal.aborted || !retryPlan) throw e;
      // 하드웨어 인코더 실패 → CPU(libx264)로 재시도
      win && win.webContents.send('export:notice', '하드웨어 인코더 실패 — CPU 인코딩으로 다시 시도합니다');
      await ff.runExport(retryPlan, tmpDir, progress, ctrl.signal);
    }
    return true;
  } finally {
    currentExport = null;
    fs.rm(tmpDir, { recursive: true, force: true }, () => {});
  }
});
handle('export:cancel', () => {
  if (currentExport) currentExport.abort();
});
// 타임라인 오디오를 16kHz mono float32로 렌더 (AI 자막용)
handle('export:pcm', async (plan) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jcut-pcm-'));
  try {
    await ff.runExport(plan, tmpDir, (v) => win && win.webContents.send('export:progress', v));
    const buf = fs.readFileSync(path.join(tmpDir, 'audio.f32'));
    const len = Math.floor(buf.byteLength / 4) * 4;
    return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + len));
  } finally {
    fs.rm(tmpDir, { recursive: true, force: true }, () => {});
  }
});
