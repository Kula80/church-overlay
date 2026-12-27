// Talks to OBS through its built-in WebSocket server (OBS 28+), so split screen can move
// the camera into one half of the picture and put it back afterwards. Nothing to set up:
// the port and password are read from OBS's own settings, and the camera is found by itself.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const sha256 = s => crypto.createHash('sha256').update(s).digest('base64');
// Only these can be set back on the camera; the rest of a transform is worked out by OBS.
const SETTABLE = ['positionX', 'positionY', 'rotation', 'scaleX', 'scaleY', 'alignment', 'boundsType',
  'boundsAlignment', 'boundsWidth', 'boundsHeight', 'cropLeft', 'cropRight', 'cropTop', 'cropBottom'];
const CAMERA = /dshow_input|av_capture|v4l2|ndi|decklink|camera/i;
// Never the camera: overlays, titles, pictures, sound and screen captures.
const NOT_CAMERA = /browser|text|image|color|slideshow|audio|wasapi|coreaudio|pulse|monitor|window|game|display/i;
const ENABLE_HINT = 'In OBS, open Tools → WebSocket Server Settings, tick Enable WebSocket server and press OK.';

// Where OBS keeps its WebSocket settings (the tests point this somewhere else).
const OBS_CONFIG = process.env.OBS_WS_CONFIG || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'),
  'obs-studio', 'plugin_config', 'obs-websocket', 'config.json');
function obsSettings() {
  try {
    const c = JSON.parse(fs.readFileSync(OBS_CONFIG, 'utf8'));
    return { enabled: c.server_enabled !== false, port: Number(c.server_port) || 4455, password: c.auth_required === false ? '' : c.server_password || '' };
  } catch {
    // OBS hasn't saved its settings yet: try the usual port with no password.
    return { enabled: true, port: 4455, password: '' };
  }
}

module.exports = function createObs(dataDir, onChange) {
  // Where the camera was before split screen moved it, kept on disk in case of a power cut.
  const file = path.join(dataDir, 'obs.json');
  // shapes: the split shape you arranged yourself in OBS, for each scene.
  let saved = null;
  let shapes = {};
  try { ({ saved = null, shapes = {} } = JSON.parse(fs.readFileSync(file, 'utf8'))); } catch {}
  const save = () => {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ saved, shapes }, null, 2));
    fs.renameSync(`${file}.tmp`, file);
  };

  const status = { connected: false, error: '', aspect: 16 / 9 };
  let ws = null;
  let started = false;
  let retry = null;
  let password = '';
  let nextId = 1;
  const pending = new Map();
  let applied = null; // what split screen last did to the camera: 'off' or side|fit
  let queue = Promise.resolve();

  function setStatus(patch) {
    Object.assign(status, patch);
    onChange();
  }

  function connect() {
    clearTimeout(retry);
    started = true;
    const again = () => { retry = setTimeout(connect, 5000); };
    const s = obsSettings();
    if (!s.enabled) { setStatus({ connected: false, error: ENABLE_HINT }); again(); return; }
    if (typeof WebSocket !== 'function') {
      setStatus({ connected: false, error: 'This copy of Node is too old for split screen. Start Church Overlay with its own start.bat.' });
      return;
    }
    password = s.password;
    let sock;
    try { sock = new WebSocket(`ws://127.0.0.1:${s.port}`); }
    catch (e) { setStatus({ connected: false, error: e.message }); again(); return; }
    ws = sock;
    sock.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.op === 0) {
        // Hello: answer with the password, worked out the way OBS asks.
        // Told when the scene on air changes, so the camera in the new scene is moved too.
        const d = { rpcVersion: 1, eventSubscriptions: 1 << 2 };
        const a = m.d.authentication;
        if (a) d.authentication = sha256(sha256(password + a.salt) + a.challenge);
        sock.send(JSON.stringify({ op: 1, d }));
      } else if (m.op === 2) {
        applied = null; // the camera may need putting back after a restart
        setStatus({ connected: true, error: '' });
        sync();
      } else if (m.op === 5) {
        if (m.d.eventType === 'CurrentProgramSceneChanged') { applied = null; sync(); }
      } else if (m.op === 7) {
        const p = pending.get(m.d.requestId);
        if (!p) return;
        pending.delete(m.d.requestId);
        const r = m.d.requestStatus;
        r.result ? p.resolve(m.d.responseData || {}) : p.reject(new Error(r.comment || `OBS said no (${r.code})`));
      }
    };
    sock.onclose = e => {
      if (ws !== sock) return;
      ws = null;
      for (const p of pending.values()) p.reject(new Error('OBS disconnected'));
      pending.clear();
      setStatus({
        connected: false,
        error: e.code === 4009 ? 'OBS refused the password. Close OBS and open it again, then try again.'
          : status.connected ? 'OBS was closed. Reconnecting…'
          : `Can't reach OBS. Is OBS open? ${ENABLE_HINT}`,
      });
      again(); // e.g. when OBS opens, or its settings change
    };
    sock.onerror = () => {};
  }

  function call(requestType, requestData) {
    if (!ws || !status.connected) return Promise.reject(new Error('OBS is not connected'));
    const requestId = String(nextId++);
    ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
    return new Promise((resolve, reject) => {
      pending.set(requestId, { resolve, reject });
      setTimeout(() => { if (pending.delete(requestId)) reject(new Error('OBS did not answer')); }, 5000);
    });
  }

  const settable = from => {
    const t = {};
    for (const k of SETTABLE) if (from[k] !== undefined) t[k] = from[k];
    // OBS refuses a bounds box smaller than 1, which is what it reports when there is none.
    if (!(t.boundsWidth >= 1)) delete t.boundsWidth;
    if (!(t.boundsHeight >= 1)) delete t.boundsHeight;
    return t;
  };

  // back: 'fill' puts the camera over the whole screen (like OBS's "Fit to screen"), whatever its resolution;
  // 'before' puts it exactly where it was.
  async function restore(back = 'fill') {
    let t = settable(saved.transform);
    if (back === 'fill') {
      const v = await call('GetVideoSettings');
      t = { positionX: 0, positionY: 0, rotation: 0, alignment: 5, boundsType: 'OBS_BOUNDS_SCALE_INNER', boundsAlignment: 0,
        boundsWidth: v.baseWidth, boundsHeight: v.baseHeight, cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0 };
    }
    try {
      await call('SetSceneItemTransform', { sceneName: saved.scene, sceneItemId: saved.itemId, sceneItemTransform: t });
    } catch (e) {
      // The scene or camera was removed in OBS: nothing left to put back.
      if (!/not found|No source|No scene/i.test(e.message)) throw e;
    }
    saved = null;
    save();
  }

  // The camera is the biggest visible camera in the scene on air (or, with no camera source,
  // the biggest visible video such as a capture card or media file).
  async function findCamera(scene) {
    const { sceneItems } = await call('GetSceneItemList', { sceneName: scene });
    const visible = sceneItems.filter(i => i.sceneItemEnabled !== false && !i.isGroup && !NOT_CAMERA.test(i.inputKind || ''));
    const cams = visible.filter(i => CAMERA.test(i.inputKind || ''));
    let best = null, area = -1;
    for (const i of cams.length ? cams : visible) {
      const { sceneItemTransform: t } = await call('GetSceneItemTransform', { sceneName: scene, sceneItemId: i.sceneItemId });
      if (t.width * t.height > area) { best = i; area = t.width * t.height; }
    }
    if (!best) throw new Error(`No camera found in the scene on air ("${scene}"). Add your camera to it in OBS.`);
    return best.sceneItemId;
  }

  // Does this scene show the scripture side of the overlay? A scene with only the Main overlay
  // (overlay.html?scene=main: preacher, names bar, ticker, logo) or its parts on their own keeps its camera whole. With no overlay
  // found in the scene at all (e.g. it sits in a nested scene) it can't tell, so it splits as before.
  async function showsText(scene) {
    const { sceneItems } = await call('GetSceneItemList', { sceneName: scene });
    let overlays = 0;
    for (const i of sceneItems) {
      if (i.sceneItemEnabled === false || !/browser/i.test(i.inputKind || '')) continue;
      let url = '';
      try { url = (await call('GetInputSettings', { inputName: i.sourceName })).inputSettings?.url || ''; } catch {}
      if (!/overlay\.html/i.test(url)) continue;
      overlays++;
      if (!/[?&]scene=(main|name|social|ticker|logo)\b/i.test(url)) return true;
    }
    return overlays === 0;
  }

  async function split(side, fit, back) {
    const { currentProgramSceneName: scene } = await call('GetCurrentProgramScene');
    if (saved && saved.scene !== scene) await restore(back);
    if (!(await showsText(scene))) { if (saved) await restore(back); return; }
    // While split, the camera has been moved, so keep using the one already found.
    const itemId = saved ? saved.itemId : await findCamera(scene);
    const { sceneItemTransform: now } = await call('GetSceneItemTransform', { sceneName: scene, sceneItemId: itemId });
    if (!saved) { saved = { scene, itemId, transform: now }; save(); }
    const v = await call('GetVideoSettings');
    const W = v.baseWidth, H = v.baseHeight, half = W / 2;
    const sw = now.sourceWidth || W, sh = now.sourceHeight || H;
    status.aspect = sw / sh;
    // The shape you arranged yourself for this scene comes first.
    if (shapes[scene]) {
      await call('SetSceneItemTransform', { sceneName: scene, sceneItemId: itemId, sceneItemTransform: settable(shapes[scene]) });
      return;
    }
    const x = side === 'right' ? half : 0;
    let t;
    if (fit === 'crop') {
      // Fill the half and trim what sticks out, evenly from both sides.
      const s = Math.max(half / sw, H / sh);
      const cx = Math.max(0, Math.floor((sw - half / s) / 2)), cy = Math.max(0, Math.floor((sh - H / s) / 2));
      t = { positionX: x, positionY: 0, scaleX: s, scaleY: s, cropLeft: cx, cropRight: cx, cropTop: cy, cropBottom: cy };
    } else {
      // The whole picture, as large as fits, in the middle of the half.
      const s = Math.min(half / sw, H / sh);
      t = { positionX: x + (half - sw * s) / 2, positionY: (H - sh * s) / 2, scaleX: s, scaleY: s, cropLeft: 0, cropRight: 0, cropTop: 0, cropBottom: 0 };
    }
    Object.assign(t, { rotation: 0, alignment: 5, boundsType: 'OBS_BOUNDS_NONE' });
    await call('SetSceneItemTransform', { sceneName: scene, sceneItemId: itemId, sceneItemTransform: t });
  }

  // Keeps how the camera sits in OBS right now (while split) as this scene's split shape.
  async function remember() {
    if (!status.connected) throw new Error('OBS is not connected.');
    if (!saved) throw new Error('Put something on screen in split screen first, arrange the camera in OBS, then press this.');
    const { sceneItemTransform: now } = await call('GetSceneItemTransform', { sceneName: saved.scene, sceneItemId: saved.itemId });
    shapes[saved.scene] = now;
    save();
    onChange();
    return saved.scene;
  }
  // Back to the automatic half-screen shape. Showing now: moved there at once.
  function forget() {
    shapes = {};
    save();
    applied = null;
    onChange();
    return sync();
  }

  // Moves the camera into its half while a split screen item is showing, and back afterwards.
  // It only talks to OBS once split screen has been chosen.
  let wanted = { use: false, on: false };
  function sync(want = wanted) {
    wanted = want;
    if (!started && (want.use || saved)) connect();
    queue = queue.then(async () => {
      if (!status.connected) return;
      const { on, side, fit, back } = wanted;
      const key = on ? `${side}|${fit}` : 'off';
      if (key === applied) return;
      try {
        if (key === 'off') { if (saved) await restore(back); }
        else await split(side, fit, back);
        applied = key;
        setStatus({ error: '' });
      } catch (e) {
        applied = null;
        setStatus({ error: e.message });
      }
    });
    return queue;
  }

  // Closed in the middle of a split last time: put the camera back as soon as OBS is there.
  if (saved) connect();
  const info = () => ({ ...status, split: !!saved, shapes: Object.keys(shapes) });
  return { info, sync, remember, forget };
};
