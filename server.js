// Church Overlay - local server for OBS lower thirds.
// Zero dependencies: run with `node server.js` (Node 18+).
const http = require('http');
const { spawn } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 5500;
const PUBLIC = path.join(__dirname, 'public');
const DATA = path.join(__dirname, 'data');
fs.mkdirSync(DATA, { recursive: true });
const MEDIA = path.join(DATA, 'media'); // uploaded logos and backgrounds
fs.mkdirSync(MEDIA, { recursive: true });
const BACKUPS = path.join(DATA, 'backups'); // backups saved from the Style tab
fs.mkdirSync(BACKUPS, { recursive: true });
const bibles = require('./bible')(DATA);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

const DEFAULT_THEME = {
  position: 'left',      // left | center | right
  width: 62,             // % of screen width
  bottom: 70,            // px from bottom of a 1080p canvas
  accent: '#d4a017',
  bg: '#0f1b2d',
  bgOpacity: 1,
  text: '#ffffff',
  font: "'Segoe UI', Arial, sans-serif",
  fontScale: 1,
  animation: 'slide',    // slide | fade
  layout: 'lower',       // lower | full (full screen) | split (camera on one half, text on the other)
  fullOpacity: 1,        // full screen backdrop
  splitSide: 'left',     // split screen: the camera's half
  splitFit: 'crop',      // split screen: crop (fill the half) | fit (whole camera picture)
  splitBack: 'fill',     // afterwards the camera: fill (the whole screen, exactly) | before (where it was)
};

function readJSON(file, fallback) {
  const full = path.join(DATA, file);
  let text;
  try { text = fs.readFileSync(full, 'utf8'); } catch { return fallback; }
  try { return JSON.parse(text); }
  catch {
    // Keep a damaged file, so the next save can't wipe what might still be rescued from it.
    const copy = `${full}.damaged-${Date.now()}`;
    try { fs.copyFileSync(full, copy); } catch {}
    console.error(`  ${file} could not be read. A copy was kept as ${path.basename(copy)}. Use Restore from backup if something is missing.`);
    return fallback;
  }
}
// Write to a spare file first, so a power cut mid-save can't leave a half-written file.
function writeJSON(file, value) {
  const full = path.join(DATA, file);
  const temp = `${full}.tmp`;
  const text = JSON.stringify(value, null, 2);
  fs.writeFileSync(temp, text);
  try { fs.renameSync(temp, full); }
  catch { fs.writeFileSync(full, text); fs.rmSync(temp, { force: true }); } // e.g. antivirus has the file open
}

// What is on screen right now + the look of the lower third.
const state = {
  live: null,
  mainName: null, // the name on the main scene: stays up while verses and songs show on the scripture scene
  theme: { ...DEFAULT_THEME, ...readJSON('theme.json', {}) },
};
// Earlier versions were slightly see-through by default (0.88 and 0.9): now solid unless changed by hand.
if (state.theme.bgOpacity === 0.88) state.theme.bgOpacity = 1;
if (state.theme.fullOpacity === 0.9) state.theme.fullOpacity = 1;
// Notes, saved names, messages, history - anything the control panel keeps.
const store = readJSON('store.json', {});

// Name tag timer: shows a name for a while, hides it for a while, and repeats.
// Settings are kept, but it always starts stopped so it never pops up by surprise.
const UNIT_MS = { sec: 1e3, min: 60e3, hour: 3600e3 };
state.auto = {
  showFor: 30, showUnit: 'sec', hideFor: 10, hideUnit: 'min',
  ...readJSON('auto.json', {}),
  on: false, item: null, nextAt: null, hideAt: null,
};
const AUTO_SRC = 'auto';

// A name also goes on the main scene, and stays there when something else is shown or hidden.
// Hiding the name itself, or clearing everything (all), takes it down.
function setLive(item, all = false) {
  if (item?.type === 'name') state.mainName = item;
  else if (!item && (all || state.live?.type === 'name')) state.mainName = null;
  state.live = item || null;
}
// Takes down whatever the timer put up.
function clearAuto() {
  if (state.live?.src === AUTO_SRC) setLive(null);
  if (state.mainName?.src === AUTO_SRC) state.mainName = null;
}

// Scrolling ticker along the bottom: separate from the lower third, so both can show.
// The text is kept, but it always starts off.
// labelBg: the label's colour ('' = the accent colour). labelShape: square | rounded | pill | slant.
// hideForNames: the scroller steps away while a name or the preacher is showing, then comes back.
state.ticker = { text: '', label: '', speed: 120, labelBg: '', labelShape: 'square', hideForNames: true, ...readJSON('ticker.json', {}), on: false };
// Church logo (or name) in a corner of the stream, kept on across restarts.
// style: plain | glow | badge (white circle) | card (white card) | dark (card in the box colour).
// original: the picture as uploaded, kept when its background was taken out, so it can be put back.
state.logo = { on: false, image: '', original: '', cutout: '', cutHoles: true, text: '', corner: 'top-right', size: 10, opacity: 1, style: 'plain', ...readJSON('logo.json', {}) };
if (state.logo.opacity === 0.9) state.logo.opacity = 1; // the old default
// Preacher's name and sermon title: a small bar that stays up the whole sermon.
// The words are kept, but it always starts hidden.
const prSaved = readJSON('preacher.json', {});
state.preacher = {
  name: '', title: '', orig: null, size: 100, ...prSaved, on: false,
  // Its own timer, like the one for names: show for a while, hide for a while, repeat.
  timer: { showFor: 30, showUnit: 'sec', hideFor: 10, hideUnit: 'min', ...prSaved.timer, on: false, hideAt: null, nextAt: null },
};
// Social media handles that take turns in a corner, kept on across restarts like the logo.
// bg: one colour for every handle ('' = each platform's own colour). shape: square | rounded | pill | slant.
state.social = { on: false, items: [], seconds: 6, size: 100, corner: 'ticker', bg: '', shape: 'pill', ...readJSON('social.json', {}) };
const saveTicker = () => { const { on, ...t } = state.ticker; writeJSON('ticker.json', t); };
function savePreacher() {
  const { name, title, orig, size, offset, timer: { showFor, showUnit, hideFor, hideUnit } } = state.preacher;
  writeJSON('preacher.json', { name, title, orig, size, offset, timer: { showFor, showUnit, hideFor, hideUnit } });
}
function stopPreacherTimer() { Object.assign(state.preacher.timer, { on: false, hideAt: null, nextAt: null }); }
function preacherTick() {
  const p = state.preacher, t = p.timer, now = Date.now();
  if (!t.on) return false;
  if (t.hideAt && now >= t.hideAt) {
    p.on = false;
    t.hideAt = null;
    t.nextAt = now + t.hideFor * UNIT_MS[t.hideUnit];
    return true;
  }
  if (t.nextAt && now >= t.nextAt) {
    p.on = true;
    t.hideAt = now + t.showFor * UNIT_MS[t.showUnit];
    t.nextAt = null;
    return true;
  }
  return false;
}
const SOCIAL_CORNERS = ['ticker', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
function saveAuto() {
  const { showFor, showUnit, hideFor, hideUnit } = state.auto;
  writeJSON('auto.json', { showFor, showUnit, hideFor, hideUnit });
}
function autoTick() {
  const a = state.auto;
  const now = Date.now();
  let changed = false;
  if (a.hideAt && now >= a.hideAt) {
    clearAuto();
    a.hideAt = null;
    a.nextAt = a.on ? now + a.hideFor * UNIT_MS[a.hideUnit] : null;
    changed = true;
  }
  // Wait for a free screen so it never covers a verse or song.
  if (a.on && a.item && a.nextAt && now >= a.nextAt && !state.live) {
    setLive({ ...a.item, src: AUTO_SRC });
    a.hideAt = now + a.showFor * UNIT_MS[a.showUnit];
    a.nextAt = null;
    changed = true;
  }
  if (preacherTick()) changed = true;
  if (changed) broadcast();
}
setInterval(autoTick, 1000);

const clients = new Set();
function sendState() {
  const msg = `data: ${JSON.stringify(state)}\n\n`;
  for (const res of clients) res.write(msg);
}
// OBS remote control for split screen; it tells the panels when it connects or something goes wrong.
let obs = null;
obs = require('./obs')(DATA, () => { if (obs) { state.obs = obs.info(); sendState(); } });
state.obs = obs.info();
function broadcast() {
  state.obs = obs.info();
  sendState();
  // Split screen moves the camera only while something is on screen.
  const t = state.theme;
  // A name is a lower third over the camera, so it never splits the screen.
  obs.sync({ use: t.layout === 'split', on: t.layout === 'split' && !!state.live && state.live.type !== 'name', side: t.splitSide, fit: t.splitFit,
    back: t.splitBack === 'before' ? 'before' : 'fill' });
}

// Where the name or social media was dragged to, from where it normally sits (screen pixels, kept on screen).
function screenOffset(o) {
  const n = (v, max) => Math.min(max, Math.max(-max, Math.round(Number(v) || 0)));
  return { x: n(o?.x, 1920), y: n(o?.y, 1080) };
}

function readBody(req, limit = 50e6) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
      if (body.length > limit) { reject(new Error('File too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch (e) { reject(e); }
    });
  });
}

// Raw upload straight to a file (logos, background pictures and videos).
function saveUpload(req, file, limit = 300e6) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const out = fs.createWriteStream(file);
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(new Error('File too large')); req.destroy(); out.destroy(); fs.rm(file, () => {}); }
    });
    req.pipe(out);
    out.on('finish', resolve);
    out.on('error', reject);
  });
}

function lanUrls() {
  return Object.values(os.networkInterfaces()).flat()
    .filter(a => a && a.family === 'IPv4' && !a.internal)
    .map(a => `http://${a.address}:${PORT}/control.html`);
}

// Stream Deck / remote buttons: the server handles clear itself, the open control panel does the rest.
// Tells the other open panels (a phone and the OBS dock, say) that saved data changed, so they
// don't later save over it with their older copy.
function storeChanged(key, from) {
  const msg = `event: store\ndata: ${JSON.stringify({ key, from })}\n\n`;
  for (const res of clients) res.write(msg);
}

const REMOTE = ['next', 'prev', 'clear', 'order-next', 'order-prev', 'ticker-on', 'ticker-off', 'logo-on', 'logo-off',
  'preacher-on', 'preacher-off', 'social-on', 'social-off'];
function remoteCommand(cmd, arg) {
  if (cmd === 'clear') { setLive(null, true); broadcast(); return; }
  if (cmd === 'ticker-on' || cmd === 'ticker-off') { state.ticker.on = cmd === 'ticker-on'; broadcast(); return; }
  if (cmd === 'logo-on' || cmd === 'logo-off') { state.logo.on = cmd === 'logo-on'; writeJSON('logo.json', state.logo); broadcast(); return; }
  if (cmd === 'preacher-on' || cmd === 'preacher-off') { stopPreacherTimer(); state.preacher.on = cmd === 'preacher-on'; broadcast(); return; }
  if (cmd === 'social-on' || cmd === 'social-off') { state.social.on = cmd === 'social-on'; writeJSON('social.json', state.social); broadcast(); return; }
  const msg = `event: remote\ndata: ${JSON.stringify({ cmd, arg })}\n\n`;
  for (const res of clients) res.write(msg);
}

// ---------- Backups ----------
function backupData() {
  const { showFor, showUnit, hideFor, hideUnit } = state.auto;
  const { on, ...ticker } = state.ticker;
  const { name, title, orig, size, timer: { showFor: prShow, showUnit: prShowUnit, hideFor: prHide, hideUnit: prHideUnit } } = state.preacher;
  const preacher = { name, title, orig, size, timer: { showFor: prShow, showUnit: prShowUnit, hideFor: prHide, hideUnit: prHideUnit } };
  return { app: 'church-overlay', version: 1, saved: new Date().toISOString(), store, theme: state.theme, ticker, logo: state.logo,
    preacher, social: state.social, auto: { showFor, showUnit, hideFor, hideUnit } };
}
const isBackup = b => b?.app === 'church-overlay' && !!b.store && typeof b.store === 'object' && !Array.isArray(b.store);
function saveBackup(label = 'backup') {
  const now = new Date();
  const local = new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[T:]/g, '-');
  const name = `church-overlay-${label}-${local}.json`;
  writeJSON(path.join('backups', name), backupData());
  return name;
}
// Any backup file put in the folder shows up too, so one can be restored without uploading it.
function listBackups() {
  return fs.readdirSync(BACKUPS).filter(f => f.toLowerCase().endsWith('.json')).map(name => {
    try {
      const b = JSON.parse(fs.readFileSync(path.join(BACKUPS, name), 'utf8').replace(/^\ufeff/, ''));
      return isBackup(b) ? { name, saved: b.saved } : null;
    } catch { return null; }
  }).filter(Boolean).sort((a, b) => String(b.saved).localeCompare(String(a.saved)));
}
function restoreData(b) {
  // What's here now is saved first, so a restore can be undone.
  saveBackup('before-restore');
  const keys = new Set([...Object.keys(store), ...Object.keys(b.store)]);
  for (const k of Object.keys(store)) delete store[k];
  Object.assign(store, b.store);
  writeJSON('store.json', store);
  for (const k of keys) storeChanged(k);
  if (b.theme) { state.theme = { ...DEFAULT_THEME, ...b.theme }; writeJSON('theme.json', state.theme); }
  if (b.ticker) { Object.assign(state.ticker, b.ticker, { on: false }); saveTicker(); }
  if (b.logo) { state.logo = { ...state.logo, ...b.logo }; writeJSON('logo.json', state.logo); }
  if (b.auto) { Object.assign(state.auto, b.auto); saveAuto(); }
  if (b.preacher) {
    const { timer, ...rest } = b.preacher;
    Object.assign(state.preacher, rest, { on: false });
    stopPreacherTimer();
    if (timer) for (const k of ['showFor', 'showUnit', 'hideFor', 'hideUnit']) if (timer[k] !== undefined) state.preacher.timer[k] = timer[k];
    savePreacher();
  }
  if (b.social) { state.social = { ...state.social, ...b.social }; writeJSON('social.json', state.social); }
  broadcast();
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const p = url.pathname;

    if (p === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify(state)}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }

    if (p === '/api/state' && req.method === 'GET') return send(res, 200, state);

    // Size of the overlay page in OBS, so the control panel can warn when it isn't 16:9.
    if (p === '/api/screen' && req.method === 'POST') {
      const { w, h } = await readBody(req);
      const screen = { w: Math.round(Number(w)) || 0, h: Math.round(Number(h)) || 0 };
      if (screen.w > 0 && screen.h > 0 && (screen.w !== state.screen?.w || screen.h !== state.screen?.h)) {
        state.screen = screen;
        broadcast();
      }
      return send(res, 200, { ok: true });
    }

    if (p === '/api/live' && req.method === 'POST') {
      const body = await readBody(req);
      // mainName on its own changes only the name on the main scene.
      if (body.mainName !== undefined) state.mainName = body.mainName || null;
      else setLive(body.live, body.all === true);
      broadcast();
      return send(res, 200, { ok: true });
    }

    if (p === '/api/auto' && req.method === 'POST') {
      const body = await readBody(req);
      const a = state.auto;
      for (const k of ['showFor', 'showUnit', 'hideFor', 'hideUnit']) if (body[k] !== undefined) a[k] = body[k];
      a.showFor = Math.max(1, Number(a.showFor) || 1);
      a.hideFor = Math.max(1, Number(a.hideFor) || 1);
      if (!UNIT_MS[a.showUnit]) a.showUnit = 'sec';
      if (!UNIT_MS[a.hideUnit]) a.hideUnit = 'min';
      if (body.on === false) {
        clearAuto();
        Object.assign(a, { on: false, item: null, nextAt: null, hideAt: null });
      } else if (body.on === true && body.item) {
        // Start (or switch to another name): show it straight away.
        clearAuto();
        Object.assign(a, { on: true, item: body.item, nextAt: Date.now(), hideAt: null });
      } else if (body.item && a.on) {
        a.item = body.item; // e.g. letter case changed
        const item = { ...a.item, src: AUTO_SRC };
        if (state.live?.src === AUTO_SRC) setLive(item);
        else if (state.mainName?.src === AUTO_SRC) state.mainName = item;
      }
      saveAuto();
      autoTick();
      broadcast();
      return send(res, 200, a);
    }

    if (p === '/api/ticker' && req.method === 'POST') {
      const body = await readBody(req);
      for (const k of ['on', 'text', 'label', 'speed', 'labelBg', 'labelShape']) if (body[k] !== undefined) state.ticker[k] = body[k];
      if (body.hideForNames !== undefined) state.ticker.hideForNames = !!body.hideForNames;
      // The bar's own colours ('' = follow the Style tab: box colour, accent line, text colour).
      for (const k of ['barBg', 'lineColor', 'textColor']) {
        if (body[k] !== undefined) state.ticker[k] = /^#[0-9a-f]{6}$/i.test(body[k]) ? body[k] : '';
      }
      if (!/^(#[0-9a-f]{6})?$/i.test(state.ticker.labelBg)) state.ticker.labelBg = '';
      if (!['square', 'rounded', 'pill', 'slant'].includes(state.ticker.labelShape)) state.ticker.labelShape = 'square';
      state.ticker.speed = Math.min(400, Math.max(20, Number(state.ticker.speed) || 120));
      saveTicker();
      broadcast();
      return send(res, 200, state.ticker);
    }

    if (p === '/api/preacher' && req.method === 'POST') {
      const body = await readBody(req);
      const pr = state.preacher, t = pr.timer;
      for (const k of ['name', 'title']) if (body[k] !== undefined) pr[k] = String(body[k]);
      if (body.orig !== undefined) pr.orig = body.orig;
      if (body.size !== undefined) pr.size = Math.min(200, Math.max(50, Number(body.size) || 100));
      if (body.offset !== undefined) pr.offset = screenOffset(body.offset);
      // Show or Hide by hand stops the timer.
      if (body.on !== undefined) { stopPreacherTimer(); pr.on = !!body.on; }
      if (body.timer) {
        for (const k of ['showFor', 'showUnit', 'hideFor', 'hideUnit']) if (body.timer[k] !== undefined) t[k] = body.timer[k];
        t.showFor = Math.max(1, Number(t.showFor) || 1);
        t.hideFor = Math.max(1, Number(t.hideFor) || 1);
        if (!UNIT_MS[t.showUnit]) t.showUnit = 'sec';
        if (!UNIT_MS[t.hideUnit]) t.hideUnit = 'min';
        if (body.timer.on === true) Object.assign(t, { on: true, nextAt: Date.now(), hideAt: null });
        if (body.timer.on === false) { stopPreacherTimer(); pr.on = false; }
        preacherTick();
      }
      savePreacher();
      broadcast();
      return send(res, 200, state.preacher);
    }

    if (p === '/api/social' && req.method === 'POST') {
      const body = await readBody(req);
      const s = state.social;
      if (body.on !== undefined) s.on = !!body.on;
      // Each handle can have its own colour ('' = that platform's own colour).
      if (Array.isArray(body.items)) s.items = body.items.slice(0, 12).map(i => ({ icon: String(i.icon || 'web'), handle: String(i.handle || ''),
        color: /^#[0-9a-f]{6}$/i.test(i.color || '') ? i.color : '' }));
      if (body.size !== undefined) s.size = Math.min(250, Math.max(50, Number(body.size) || 100));
      if (body.offset !== undefined) s.offset = screenOffset(body.offset);
      if (body.bg !== undefined) s.bg = /^#[0-9a-f]{6}$/i.test(body.bg) ? body.bg : '';
      if (['square', 'rounded', 'pill', 'slant'].includes(body.shape)) s.shape = body.shape;
      if (body.seconds !== undefined) s.seconds = Math.min(60, Math.max(2, Number(body.seconds) || 6));
      if (SOCIAL_CORNERS.includes(body.corner)) s.corner = body.corner;
      writeJSON('social.json', s);
      broadcast();
      return send(res, 200, s);
    }

    if (p === '/api/logo' && req.method === 'POST') {
      Object.assign(state.logo, await readBody(req));
      writeJSON('logo.json', state.logo);
      broadcast();
      return send(res, 200, state.logo);
    }

    if (p === '/api/media' && req.method === 'POST') {
      const ext = path.extname(url.searchParams.get('name') || '').toLowerCase();
      if (!/^\.(png|jpe?g|gif|webp|svg|mp4|webm|mov)$/.test(ext)) return send(res, 400, { error: 'Use a picture (PNG, JPG, GIF, WebP, SVG) or a video (MP4, WebM, MOV).' });
      const name = `${Date.now()}${ext}`;
      await saveUpload(req, path.join(MEDIA, name));
      return send(res, 200, { url: `/media/${name}` });
    }

    if (p === '/api/info' && req.method === 'GET') return send(res, 200, { phoneUrls: lanUrls(), port: PORT });

    const remote = p.match(/^\/api\/remote\/([\w-]+)$/);
    if (remote) {
      if (!REMOTE.includes(remote[1])) return send(res, 404, { error: `Unknown command. Use one of: ${REMOTE.join(', ')}` });
      remoteCommand(remote[1], url.searchParams.get('n'));
      return send(res, 200, { ok: true, command: remote[1], panelsOpen: clients.size });
    }

    if (p === '/api/backup' && req.method === 'GET') {
      const backup = backupData();
      res.writeHead(200, {
        'Content-Type': MIME['.json'],
        'Content-Disposition': `attachment; filename="church-overlay-backup-${new Date().toISOString().slice(0, 10)}.json"`,
      });
      return res.end(JSON.stringify(backup, null, 2));
    }

    if (p === '/api/restore' && req.method === 'POST') {
      const b = await readBody(req, 50e6);
      if (!isBackup(b)) return send(res, 400, { error: "That isn't a Church Overlay backup file." });
      restoreData(b);
      return send(res, 200, { ok: true });
    }

    if (p === '/api/backups' && req.method === 'GET') return send(res, 200, { folder: BACKUPS, files: listBackups() });
    if (p === '/api/backups' && req.method === 'POST') return send(res, 200, { name: saveBackup(), folder: BACKUPS });
    if (p === '/api/backups/restore' && req.method === 'POST') {
      const { name } = await readBody(req);
      if (!/^[\w. -]+\.json$/i.test(name || '')) return send(res, 400, { error: 'That backup was not found.' });
      let b;
      try { b = JSON.parse(fs.readFileSync(path.join(BACKUPS, name), 'utf8').replace(/^\ufeff/, '')); }
      catch { return send(res, 404, { error: 'That backup could not be read.' }); }
      if (!isBackup(b)) return send(res, 400, { error: "That isn't a Church Overlay backup file." });
      restoreData(b);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/backups/open' && req.method === 'POST') {
      // Opens the folder on the computer running the program, to copy a backup to a USB drive or email.
      spawn('explorer', [BACKUPS], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
      return send(res, 200, { folder: BACKUPS });
    }

    // Split screen: keep the camera's shape as arranged in OBS now, or go back to the automatic half.
    if (p === '/api/obs/shape' && req.method === 'POST') {
      const { action } = await readBody(req);
      try {
        if (action === 'forget') { await obs.forget(); return send(res, 200, { ok: true }); }
        return send(res, 200, { ok: true, scene: await obs.remember() });
      } catch (e) { return send(res, 400, { error: e.message }); }
    }

    if (p === '/api/theme' && req.method === 'POST') {
      const { theme, reset } = await readBody(req);
      state.theme = reset ? { ...DEFAULT_THEME } : { ...state.theme, ...theme };
      writeJSON('theme.json', state.theme);
      broadcast();
      return send(res, 200, state.theme);
    }

    if (p === '/api/bible' && req.method === 'GET') {
      const ref = (url.searchParams.get('ref') || '').trim();
      const t = url.searchParams.get('t') || '';
      if (!ref) return send(res, 400, { error: 'Enter a reference, e.g. John 3:16' });
      try { return send(res, 200, bibles.lookup(t, ref)); }
      catch (e) { return send(res, 404, { error: e.message }); }
    }

    // Installed Bibles, the download catalog, import, browse
    if (p.startsWith('/api/bibles')) {
      try {
        if (p === '/api/bibles' && req.method === 'GET') return send(res, 200, bibles.list());
        if (p === '/api/bibles/catalog') return send(res, 200, await bibles.catalog());
        if (p === '/api/bibles/download' && req.method === 'POST') {
          const { id } = await readBody(req);
          return send(res, 200, await bibles.download(id));
        }
        if (p === '/api/bibles/import' && req.method === 'POST') {
          return send(res, 200, bibles.importFile(await readBody(req, 40e6)));
        }
        const m = p.match(/^\/api\/bibles\/([\w-]+)(?:\/(books|chapter))?$/);
        if (m) {
          const [, id, sub] = m;
          if (sub === 'books') return send(res, 200, bibles.books(id));
          if (sub === 'chapter') {
            return send(res, 200, bibles.chapter(id, url.searchParams.get('book'), Number(url.searchParams.get('c')) || 1));
          }
          if (req.method === 'PUT') return send(res, 200, bibles.rename(id, (await readBody(req)).label));
          if (req.method === 'DELETE') { bibles.remove(id); return send(res, 200, { ok: true }); }
        }
        return send(res, 404, { error: 'Not found' });
      } catch (e) {
        return send(res, 400, { error: e.message });
      }
    }

    const storeMatch = p.match(/^\/api\/store\/([\w-]+)$/);
    if (storeMatch) {
      const key = storeMatch[1];
      if (req.method === 'GET') return send(res, 200, { value: store[key] ?? null });
      if (req.method === 'PUT') {
        const { value } = await readBody(req);
        store[key] = value;
        writeJSON('store.json', store);
        storeChanged(key, req.headers['x-panel']);
        return send(res, 200, { ok: true });
      }
    }

    // Static files, and uploaded media from data/media
    const isMedia = p.startsWith('/media/');
    const root = isMedia ? MEDIA : PUBLIC;
    const file = isMedia ? decodeURIComponent(p.slice(7)) : (p === '/' ? '/control.html' : decodeURIComponent(p));
    const full = path.normalize(path.join(root, file));
    if (!full.startsWith(root) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404); return res.end('Not found');
    }
    // A file can be busy (antivirus, a copy in progress), so answer rather than stop the server.
    const stream = fs.createReadStream(full);
    stream.on('error', () => { if (res.headersSent) res.destroy(); else { res.writeHead(503); res.end('Busy, try again'); } });
    stream.on('open', () => {
      // no-cache: browsers and OBS check for a newer copy, so an updated program shows up after a refresh.
      res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      stream.pipe(res);
    });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
});

server.on('error', e => {
  if (e.code !== 'EADDRINUSE') throw e;
  console.error(`\n  Church Overlay is already running. Use the window that is already open, or close it and try again.\n  Control panel: http://localhost:${PORT}/control.html\n`);
  process.exit(1);
});

// One bad moment must not take the screen down in the middle of a service.
process.on('uncaughtException', e => console.error('  Problem (still running):', e.message));
process.on('unhandledRejection', e => console.error('  Problem (still running):', e?.message || e));

server.listen(PORT, () => {
  console.log('');
  console.log('  Church Overlay is running');
  console.log(`  Control panel : http://localhost:${PORT}/control.html`);
  console.log(`  OBS overlay   : http://localhost:${PORT}/overlay.html   (Browser Source, 1920x1080)`);
  console.log(`  Two scenes    : overlay.html?scene=main  and  overlay.html?scene=scripture`);
  console.log('');
});
