// Output page - add to OBS as a Browser Source (1920x1080).
const stage = document.getElementById('stage');
// Which OBS scene this page is for: all (everything, as before), main (names, preacher, ticker, social
// media, logo), scripture (only the verses, songs, points and other items), or one part on its own (name, social,
// ticker, logo) so it can be moved and sized by itself in OBS.
const PARTS = {
  all: ['items', 'names', 'preacher', 'ticker', 'social', 'logo'],
  main: ['names', 'preacher', 'ticker', 'social', 'logo'],
  scripture: ['items', 'names'],
  name: ['names', 'preacher'],
  social: ['social'],
  ticker: ['ticker'],
  logo: ['logo'],
};
const SCENE = PARTS[new URLSearchParams(location.search).get('scene')] ? new URLSearchParams(location.search).get('scene') : 'all';
const has = part => PARTS[SCENE].includes(part);
stage.classList.add(`scene-${SCENE}`);
if (!has('logo')) stage.classList.add('no-logo');
const lt = document.getElementById('lt');
const preacher = document.getElementById('preacher');
const els = {
  tag: document.getElementById('tag'),
  title: document.getElementById('title'),
  text: document.getElementById('text'),
  subs: document.getElementById('subs'),
  grid: document.getElementById('grid'),
};

const subsHtml = (subs, current) => (subs || [])
  .map((s, i) => `<li class="${i === current ? 'current' : ''}">${richHtml(s)}</li>`)
  .join('');

let current = null;      // JSON of the live item currently on screen
let theme = null;
let countdownTimer = null;
let swapTimer = null;

// The stage is 1920 wide; its height follows the window so the bottom of the stage
// is always the bottom of the window, even when the source isn't exactly 16:9.
function fitStage() {
  const scale = window.innerWidth / 1920;
  stage.style.transform = `scale(${scale})`;
  stage.style.height = `${window.innerHeight / scale}px`;
}
window.addEventListener('resize', fitStage);
fitStage();

function hexToRgba(hex, alpha) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function applyTheme(t) {
  const s = stage.style;
  s.setProperty('--accent', t.accent);
  s.setProperty('--bg', hexToRgba(t.bg, t.bgOpacity));
  s.setProperty('--text', t.text);
  s.setProperty('--font', t.font);
  s.setProperty('--scale', t.fontScale);
  s.setProperty('--width', `${t.width}%`);
  s.setProperty('--bottom', `${t.bottom}px`);
  s.setProperty('--fullbg', hexToRgba(t.bg, t.fullOpacity ?? 0.9));
  // The preacher bar looks and moves like the name lower third.
  for (const el of [lt, preacher]) {
    el.classList.remove('pos-left', 'pos-center', 'pos-right', 'anim-slide', 'anim-fade');
    el.classList.add(`pos-${t.position}`, `anim-${t.animation}`);
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function formatRemaining(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = n => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function render(item) {
  clearInterval(countdownTimer);
  els.tag.textContent = '';
  els.title.textContent = '';
  els.text.innerHTML = '';
  els.text.className = 'lt-text';
  els.subs.innerHTML = '';
  els.grid.innerHTML = '';
  els.grid.className = 'lt-grid';
  let wide = false;

  switch (item.type) {
    case 'bible': {
      const verseHtml = vs => vs.length > 1
        ? vs.map(v => `<span class="vnum">${v.verse}</span>${escapeHtml(v.text)}`).join(' ')
        : escapeHtml(vs[0].text);
      els.tag.textContent = `${item.reference} · ${item.translation}`;
      els.text.classList.add('reading');
      els.text.innerHTML = verseHtml(item.verses);
      if (item.second) {
        els.text.innerHTML += `<div class="second"><div class="second-ref">${escapeHtml(item.second.reference)} · ${escapeHtml(item.second.translation)}</div>${verseHtml(item.second.verses)}</div>`;
      }
      break;
    }
    case 'note':
      els.tag.textContent = richPlain(item.tag);
      els.title.innerHTML = richHtml(item.title);
      els.text.textContent = item.text || '';
      els.subs.innerHTML = subsHtml(item.subs, item.current);
      break;
    case 'outline': {
      // All points; more than 3 flow into a second column (1-3 left, 4-6 right).
      els.tag.textContent = richPlain(item.tag);
      // Today's scriptures can get long: add columns (up to 5) to keep the text readable.
      const cols = item.src === 'scriptures' ? Math.min(5, Math.max(item.points.length > 3 ? 2 : 1, Math.ceil(item.points.length / 7)))
        : item.points.length > 3 ? 2 : 1;
      els.grid.classList.add('outline');
      els.grid.style.setProperty('--cols', cols);
      const perCol = Math.ceil(item.points.length / cols);
      const pointHtml = (p, i) => {
        const state = item.current < 0 ? '' : i === item.current ? ' current' : ' dim';
        // The current point shows its sub-points; "Show all points" shows every point's.
        const pointSubs = i === item.current ? item.subs : item.current < 0 ? item.allSubs?.[i] : null;
        const subs = pointSubs?.length ? `<ul class="lt-subs">${subsHtml(pointSubs, i === item.current ? item.subCurrent : -1)}</ul>` : '';
        return `<div class="pt${state}">${item.numbered ? `<span class="pn">${i + 1}</span>` : '<span class="pn">•</span>'}
          <div><div class="pt-text">${richHtml(p)}</div>${subs}</div></div>`;
      };
      // Each column stacks its own points, so a long list of sub-points leaves no gap in the column next to it.
      els.grid.innerHTML = Array.from({ length: cols }, (_, c) => `<div class="ol-col">${item.points
        .slice(c * perCol, (c + 1) * perCol).map((p, j) => pointHtml(p, c * perCol + j)).join('')}</div>`).join('');
      wide = cols > 1;
      break;
    }
    case 'compare':
      // Chosen points next to each other, each with its sub-points.
      els.tag.textContent = richPlain(item.tag);
      els.grid.classList.add('compare');
      els.grid.style.setProperty('--cols', item.columns.length);
      els.grid.innerHTML = item.columns.map(c => `
        <div class="col">
          <div class="col-title">${item.numbered ? `<span class="pn">${c.n}</span>` : ''}${richHtml(c.title)}</div>
          <ul class="lt-subs">${subsHtml(c.subs, -1)}</ul>
        </div>`).join('');
      wide = true;
      break;
    case 'lyrics':
      els.tag.textContent = item.tag || '';
      els.text.classList.add('lyrics');
      els.text.innerHTML = item.lines.map(escapeHtml).join('<br>');
      break;
    case 'name':
      els.title.textContent = item.name;
      els.text.textContent = item.role || '';
      break;
    case 'giving': {
      // Giving details with a QR code to scan (e.g. a payment link or MoMo number).
      els.tag.textContent = item.tag || 'Giving';
      els.title.textContent = item.title || '';
      // Text too long for a QR code shouldn't stop the details showing. The control panel warns about it.
      let qr = '';
      try { qr = item.qr ? qrSvg(item.qr) : ''; } catch {}
      els.text.innerHTML = `<div class="giving">${qr ? `<div class="giving-qr">${qr}</div>` : ''}
        <div class="giving-lines">${(item.lines || []).map(l => `<div>${richHtml(l)}</div>`).join('')}</div></div>`;
      wide = !!qr;
      break;
    }
    case 'message':
      els.tag.textContent = item.tag || '';
      els.title.textContent = item.title || '';
      els.text.classList.add('keep-lines', 'reading');
      els.text.innerHTML = richHtml(item.text);
      break;
    case 'countdown': {
      els.tag.textContent = item.label || 'Service begins in';
      els.text.classList.add('countdown');
      const tick = () => {
        const left = item.target - Date.now();
        const was = els.text.textContent;
        els.text.textContent = left > 0 ? formatRemaining(left) : (item.endText || 'Welcome!');
        // The end text can be much longer than the clock.
        if (left <= 0 && was !== els.text.textContent) autoFit();
      };
      tick();
      countdownTimer = setInterval(tick, 250);
      break;
    }
  }
  lt.classList.toggle('no-tag', !els.tag.textContent);
  lt.classList.toggle('wide', wide);
  // A short list of references: the box hugs the list instead of spreading it out.
  lt.classList.toggle('snug', item.src === 'scriptures');
  // Split screen uses the full screen look, in the half the camera doesn't use. A name stays a normal
  // lower third over the whole camera.
  const split = theme?.layout === 'split' && item.type !== 'name';
  // On the main scene a name never goes full screen, so it can't cover the camera.
  lt.classList.toggle('full', (theme?.layout === 'full' && has('items')) || split);
  lt.classList.toggle('split', split);
  lt.classList.toggle('cam-right', theme?.splitSide === 'right');
  stage.classList.toggle('split-on', split);
  placeSplitHole();
  autoFit();
}

// Split screen: the backdrop covers everything except where OBS puts the camera.
let camAspect = 16 / 9;
function placeSplitHole() {
  const H = stage.offsetHeight || 1080;
  let w = 960, h = H;
  if (theme?.splitFit === 'fit') {
    h = Math.min(H, w / camAspect);
    w = h * camAspect;
  }
  const hole = document.getElementById('splitHole').style;
  hole.left = `${(theme?.splitSide === 'right' ? 960 : 0) + (960 - w) / 2}px`;
  hole.top = `${(H - h) / 2}px`;
  hole.width = `${w}px`;
  hole.height = `${h}px`;
}
window.addEventListener('resize', placeSplitHole);

// Shrink long passages so they never overflow the lower third (or the screen).
function autoFit() {
  let fit = 1;
  lt.style.setProperty('--fit', fit);
  const full = lt.classList.contains('full');
  const box = lt.querySelector('.lt-box');
  const room = (stage.offsetHeight || 1080) - 160 - (stage.classList.contains('has-ticker') ? 64 : 0);
  const tooBig = () => full
    ? els.tag.offsetHeight + box.scrollHeight > room || box.scrollWidth > box.clientWidth + 1
    // The box clips what doesn't fit, so measure its content rather than its visible size.
    : els.tag.offsetHeight + box.scrollHeight > 460 || box.scrollWidth > box.clientWidth;
  // The smallest size is the same whatever the Text size setting is, so a large
  // setting can still shrink as far as a small one.
  const smallest = (full ? 12 : 18) / (40 * (Number(theme?.fontScale) || 1));
  const shrink = () => {
    for (fit = 1; ; fit -= 0.05) {
      lt.style.setProperty('--fit', fit);
      if (!tooBig() || fit <= smallest) return;
    }
  };
  shrink();
  // Still too much in a narrow box: use the wide box rather than lose any text.
  if (tooBig() && !full && !lt.classList.contains('wide')) {
    lt.classList.add('wide');
    shrink();
  }
  reportFit(tooBig(), parseFloat(getComputedStyle(lt).fontSize));
}

// The control panel's preview tells the operator when text is cut off or very small.
function reportFit(cut, px) {
  if (window.parent !== window) window.parent.postMessage({ fit: { cut, small: px < 24 } }, location.origin);
}

function show(item) {
  const key = JSON.stringify(item);
  if (key === current) return;
  const wasVisible = current !== null;
  current = item ? key : null;
  clearTimeout(swapTimer);

  stage.classList.toggle('item-on', !!item);
  liveType = item?.type || null;
  updateTickerAway();
  if (!item) {
    lt.classList.remove('show');
    stage.classList.remove('split-on');
    clearInterval(countdownTimer);
    return;
  }
  if (wasVisible) {
    // Fade out, swap content, fade back in.
    lt.classList.remove('show');
    swapTimer = setTimeout(() => { render(item); lt.classList.add('show'); }, 300);
  } else {
    render(item);
    requestAnimationFrame(() => requestAnimationFrame(() => lt.classList.add('show')));
  }
}

function onState(s) {
  const aspect = Number(s.obs?.aspect) || 16 / 9;
  if (aspect !== camAspect) { camAspect = aspect; placeSplitHole(); }
  if (JSON.stringify(s.theme) !== JSON.stringify(theme)) {
    theme = s.theme;
    applyTheme(theme);
    applyBackground(theme);
    tickerKey = '';
    if (current) { render(JSON.parse(current)); }
  }
  if (s.ticker) applyTicker(s.ticker);
  if (s.logo) applyLogo(s.logo);
  if (s.preacher) applyPreacher(s.preacher);
  if (s.social) applySocial(s.social);
  // Verses, songs and the rest belong to the scripture scene. The main scene has only the name from the Names
  // tab, which stays up while those show.
  show((has('items') ? s.live : has('names') ? s.mainName : null) || null);
}

// ---------- Full screen background picture or video ----------
let bgUrl = null;
function applyBackground(t) {
  const url = t.fullBg || '';
  if (url === bgUrl) return;
  bgUrl = url;
  document.getElementById('ltbg').innerHTML = !url ? ''
    : /\.(mp4|webm|mov)$/i.test(url) ? `<video src="${escapeHtml(url)}" autoplay loop muted playsinline></video>`
    : `<img src="${escapeHtml(url)}" alt="">`;
  lt.classList.toggle('has-bg', !!url);
}

// ---------- Ticker ----------
// So the bottom of the screen is never crowded, the scroller steps away while a name or the preacher is
// showing, waits where it was, and comes back when the name goes.
let tickerOn = false;
let tickerHideForNames = true;
let liveType = null;
let tickerAway = false;
let tickerBackTimer = null;
let preacherOn = false; // on in the panel, even when this page doesn't draw it (it may be another OBS source)
function nameShowing() {
  const preacherUp = preacherOn && !(SCENE === 'all' && liveType);
  return preacherUp || (has('names') && liveType === 'name');
}
function updateTickerAway(now = false) {
  const away = tickerOn && tickerHideForNames && nameShowing();
  clearTimeout(tickerBackTimer);
  const apply = () => {
    tickerAway = away;
    ticker.classList.toggle('show', tickerOn && !away);
    ticker.classList.toggle('away', away);
    stage.classList.toggle('has-ticker', tickerOn && !away);
    stage.classList.toggle('ticker-away', away);
    if (current) autoFit();
    requestAnimationFrame(() => socialMeasure?.());
  };
  // Coming back waits for the name to finish fading out.
  if (!away && tickerAway && !now) tickerBackTimer = setTimeout(apply, 450);
  else apply();
}
function readableOn(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16) || 0;
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#111' : '#fff';
}
const ticker = document.getElementById('ticker');
let tickerKey = '';
function applyTicker(t) {
  const key = JSON.stringify(t);
  if (key === tickerKey) return;
  tickerKey = key;
  socialKey = ''; // the social media block is sized for the scroller bar or a corner: size it again
  const on = !!(t.on && richPlain(t.text).trim()) && has('ticker');
  tickerOn = on;
  tickerHideForNames = t.hideForNames !== false;
  updateTickerAway(true);
  if (!on) return;
  document.getElementById('tkLabel').textContent = t.label || '';
  // The label's own colour (or the accent colour), with black or white words, whichever is easier to read.
  const labelBg = t.labelBg || theme?.accent || '#d4a017';
  ticker.style.setProperty('--tk-label-bg', labelBg);
  ticker.style.setProperty('--tk-label-fg', readableOn(labelBg));
  // The bar, its line along the top, and its words: their own colours, or the Style tab's.
  const own = (name, v) => (v ? ticker.style.setProperty(name, v) : ticker.style.removeProperty(name));
  own('--tk-bg', t.barBg);
  own('--tk-line', t.lineColor);
  own('--tk-fg', t.textColor);
  for (const s of ['square', 'rounded', 'pill', 'slant']) ticker.classList.toggle(`shape-${s}`, (t.labelShape || 'square') === s);
  ticker.classList.toggle('no-label', !t.label);
  const text = document.getElementById('tkText');
  // Each line is one item. Short text is repeated until it fills the bar, then
  // doubled so the loop has no gap.
  const line = t.text.split(/\n+/).map(x => x.trim()).filter(x => richPlain(x).trim()).map(richHtml).join('<span class="tk-sep">•</span>')
    + '<span class="tk-sep">•</span>';
  text.innerHTML = `<span>${line}</span>`;
  requestAnimationFrame(() => {
    const one = text.firstElementChild.offsetWidth || 1;
    const fill = text.parentElement.offsetWidth;
    const unit = line.repeat(Math.max(1, Math.ceil(fill / one)));
    text.innerHTML = `<span>${unit}</span><span>${unit}</span>`;
    const w = text.firstElementChild.offsetWidth;
    text.style.setProperty('--tk-w', `${w}px`);
    text.style.animationDuration = `${w / (Number(t.speed) || 120)}s`;
  });
}

// ---------- Moving the name and the social media ----------
// Where each was dragged to (in screen pixels, 1920 x 1080), from where it normally sits.
const movers = { preacher: document.getElementById('prMove'), social: document.getElementById('soMove') };
const offsets = { preacher: { x: 0, y: 0 }, social: { x: 0, y: 0 } };
let moveMode = false;
let drag = null;
let lastPreacher = null;
let lastSocial = null;
const isMoved = o => !!(o && (o.x || o.y));
function placeMover(part, o) {
  if (drag?.part === part) return; // being dragged right now: the mouse decides
  offsets[part] = { x: Number(o?.x) || 0, y: Number(o?.y) || 0 };
  const { x, y } = offsets[part];
  movers[part].style.transform = x || y ? `translate(${x}px, ${y}px)` : '';
}
// In the control panel's preview the two can be dragged; the panel saves where they were put.
function setMoveMode(on) {
  moveMode = !!on;
  stage.classList.toggle('moving', moveMode);
  if (lastPreacher) applyPreacher(lastPreacher);
  socialKey = '';
  if (lastSocial) applySocial(lastSocial);
}
stage.addEventListener('pointerdown', e => {
  if (!moveMode) return;
  const part = e.target.closest('#preacher') ? 'preacher' : e.target.closest('#social') ? 'social' : null;
  if (!part) return;
  e.preventDefault();
  const scale = stage.getBoundingClientRect().width / 1920;
  const from = { ...offsets[part] };
  // Social media in the scroller bar leaves the bar once it is dragged, and becomes a pill of its own,
  // starting exactly where it was so it stays under the mouse.
  if (part === 'social' && social.classList.contains('corner-ticker')) {
    const was = social.getBoundingClientRect();
    social.style.transition = 'none';
    social.classList.replace('corner-ticker', 'corner-bottom-right');
    stage.classList.remove('so-docked');
    socialMeasure?.();
    const now = social.getBoundingClientRect();
    from.x += Math.round((was.right - now.right) / scale);
    from.y += Math.round((was.bottom - now.bottom) / scale);
    movers.social.style.transform = `translate(${from.x}px, ${from.y}px)`;
    requestAnimationFrame(() => { social.style.transition = ''; });
  }
  drag = { part, scale, x0: e.clientX, y0: e.clientY, from };
  stage.setPointerCapture?.(e.pointerId);
});
stage.addEventListener('pointermove', e => {
  if (!drag) return;
  const x = Math.round(drag.from.x + (e.clientX - drag.x0) / drag.scale);
  const y = Math.round(drag.from.y + (e.clientY - drag.y0) / drag.scale);
  offsets[drag.part] = { x, y };
  movers[drag.part].style.transform = `translate(${x}px, ${y}px)`;
});
const endDrag = () => {
  if (!drag) return;
  const { part } = drag;
  drag = null;
  window.parent.postMessage({ moved: { part, ...offsets[part] } }, location.origin);
};
stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', endDrag);

// ---------- Preacher's name and sermon title ----------
function applyPreacher(p) {
  lastPreacher = p;
  placeMover('preacher', p.offset);
  preacherOn = !!(p.on && (p.name || p.title));
  const on = preacherOn && has('preacher');
  // While moving it, an empty one still shows something to grab.
  const blank = moveMode && !p.name && !p.title;
  document.getElementById('prName').textContent = blank ? "Preacher's name" : p.name || '';
  document.getElementById('prTitle').textContent = blank ? 'Sermon title' : p.title || '';
  // Size 100 is the same size as a name shown from the Names tab.
  preacher.style.setProperty('--fit', (Number(p.size) || 100) / 100);
  preacher.classList.toggle('show', on);
  updateTickerAway();
}

// ---------- Social media handles, taking turns in a corner ----------
const social = document.getElementById('social');
const SOCIAL_ICONS = {
  facebook: ['#1877f2', '<text x="12" y="18.5" text-anchor="middle" font-size="19" font-weight="900" font-family="Arial, sans-serif" fill="#fff">f</text>'],
  youtube: ['#ff0000', '<path d="M9.5 7.8v8.4l7-4.2z" fill="#fff"/>'],
  instagram: ['linear-gradient(45deg, #f9a825, #e91e63 50%, #7b1fa2)', '<rect x="5.5" y="5.5" width="13" height="13" rx="4" fill="none" stroke="#fff" stroke-width="1.8"/><circle cx="12" cy="12" r="3.2" fill="none" stroke="#fff" stroke-width="1.8"/><circle cx="15.9" cy="8.1" r="1" fill="#fff"/>'],
  tiktok: ['#111', '<path d="M13 5h2.3c.2 1.7 1.4 2.9 3.1 3.1v2.3c-1.2 0-2.2-.4-3.1-1v5.2a4.1 4.1 0 1 1-4.1-4.1v2.3a1.8 1.8 0 1 0 1.8 1.8z" fill="#fff"/>'],
  x: ['#111', '<path d="M7 6.5l10 11M17 6.5l-10 11" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/>'],
  whatsapp: ['#25d366', '<path d="M12 4.8a7.2 7.2 0 0 0-6.2 10.9L5 19l3.4-.8A7.2 7.2 0 1 0 12 4.8z" fill="none" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/><path d="M9.6 8.6c.2-.2.6-.2.7.1l.6 1.2c.1.2 0 .5-.1.7l-.4.4c.4.8 1 1.4 1.8 1.8l.4-.4c.2-.2.5-.2.7-.1l1.2.6c.3.1.3.5.1.7l-.5.5c-.5.5-1.2.6-1.8.3-1.4-.7-2.6-1.9-3.3-3.3-.3-.6-.2-1.3.3-1.8z" fill="#fff"/>'],
  web: ['#37474f', '<circle cx="12" cy="12" r="7" fill="none" stroke="#fff" stroke-width="1.6"/><ellipse cx="12" cy="12" rx="3" ry="7" fill="none" stroke="#fff" stroke-width="1.4"/><path d="M5 12h14M6 8.5h12M6 15.5h12" stroke="#fff" stroke-width="1.2"/>'],
  phone: ['#37474f', '<path d="M8.2 5.5c.4-.4 1-.3 1.3.2l1.2 2.1c.2.4.1.9-.2 1.2l-.8.7c.7 1.5 1.9 2.7 3.4 3.4l.7-.8c.3-.3.8-.4 1.2-.2l2.1 1.2c.5.3.6.9.2 1.3l-1 1c-.8.8-2 1-3.1.5-2.6-1.3-4.7-3.4-6-6-.5-1.1-.3-2.3.5-3.1z" fill="#fff"/>'],
  email: ['#37474f', '<rect x="5" y="7" width="14" height="10" rx="1.5" fill="none" stroke="#fff" stroke-width="1.6"/><path d="M5.5 7.8l6.5 5 6.5-5" fill="none" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/>'],
};
let socialKey = '';
let socialMeasure = null; // sizes the social media block again, e.g. when the scroller comes and goes
let socialTimer = null;
function applySocial(s) {
  const key = JSON.stringify(s);
  if (key === socialKey) return;
  socialKey = key;
  lastSocial = s;
  placeMover('social', s.offset);
  clearInterval(socialTimer);
  let items = (s.items || []).filter(i => i.handle?.trim());
  const on = !!s.on && items.length > 0 && has('social');
  // While moving it, an empty one still shows something to grab.
  if (moveMode && !items.length) items = [{ icon: 'facebook', handle: '@YourChurch' }];
  // Dragged out of the scroller bar: a pill of its own, wherever it was put.
  const corner = (s.corner || 'ticker') === 'ticker' && isMoved(s.offset) ? 'bottom-right' : s.corner || 'ticker';
  social.className = `social corner-${corner} shape-${s.shape || 'pill'}${on ? ' show' : ''}`;
  social.style.setProperty('--so-size', (Number(s.size) || 100) / 100);
  social.innerHTML = items.map((i, n) => {
    const [bg, glyph] = SOCIAL_ICONS[i.icon] || SOCIAL_ICONS.web;
    // Each handle is a round pill in its own platform's colour (Facebook blue, YouTube red...).
    // The colour picked for this handle (with black or white words, whichever reads better), or its platform's own.
    const own = /^#[0-9a-f]{6}$/i.test(i.color || '') ? i.color : '';
    return `<div class="so-item${n === 0 ? ' current' : ''}" style="background:${own || bg};color:${own ? readableOn(own) : '#fff'}"><span class="so-icon" style="background:${bg}">`
      + `<svg viewBox="0 0 24 24">${glyph}</svg></span><span class="so-handle">${escapeHtml(i.handle.trim())}</span></div>`;
  }).join('');
  // The handles take turns in the same place, so the box is as wide as the longest one.
  // In the scroller bar it is a block of its own, and the scroller's words stop at its edge.
  stage.classList.toggle('so-docked', on && corner === 'ticker');
  const measure = socialMeasure = () => {
    for (const c of social.children) c.style.width = '';
    const widest = Math.max(0, ...[...social.children].map(c => c.offsetWidth));
    // Every handle fills the same space, so a short one leaves no gap in the block.
    for (const c of social.children) c.style.width = `${widest}px`;
    // In the scroller bar the pill keeps a little space around it.
    // In the scroller bar, square and slanted fill all of their space at the end of the bar, with no gap.
    // The slanted edge cuts across the scroller's words instead of leaving an empty corner.
    const shape = s.shape || 'pill', flush = shape === 'square' || shape === 'slant';
    const docked = stage.classList.contains('so-docked');
    social.style.width = `${widest + (docked && !flush ? 24 : 0)}px`;
    stage.style.setProperty('--so-dock', `${flush ? widest - (shape === 'slant' ? 22 : 0) : widest + 24}px`);
  };
  requestAnimationFrame(measure);
  // Measure again once the fonts have loaded, in case the text got wider.
  document.fonts?.ready.then(measure);
  if (!on || items.length < 2) return;
  // One at a time: the current one slides out and the next one slides in.
  let n = 0;
  socialTimer = setInterval(() => {
    const all = social.children;
    all[n].classList.remove('current');
    n = (n + 1) % all.length;
    all[n].classList.add('current');
  }, (Number(s.seconds) || 6) * 1000);
}

// ---------- Corner logo ----------
const logo = document.getElementById('logo');
let logoKey = '';
function applyLogo(l) {
  const key = JSON.stringify(l);
  if (key === logoKey) return;
  logoKey = key;
  logo.className = `logo corner-${l.corner || 'top-right'} look-${l.style || 'plain'}`;
  logo.style.setProperty('--logo-size', `${(Number(l.size) || 10) * 19.2}px`);
  logo.style.opacity = l.on && (l.image || l.text) ? (l.opacity ?? 1) : 0;
  logo.innerHTML = l.image ? `<img src="${escapeHtml(l.image)}" alt="">` : `<span>${escapeHtml(l.text || '')}</span>`;
}

if (new URLSearchParams(location.search).has('preview')) {
  // Inside the control panel: it passes state in, so the preview doesn't use
  // up one of the browser's few connections to the server.
  window.addEventListener('message', e => {
    if (e.origin !== location.origin) return;
    if (e.data?.theme) onState(e.data);
    if (e.data && 'moveMode' in e.data) setMoveMode(e.data.moveMode);
  });
} else {
  // EventSource reconnects by itself if the server restarts.
  new EventSource('/events').onmessage = e => onState(JSON.parse(e.data));
  // Tell the control panel how big the OBS Browser source is, so it can warn when
  // it isn't 16:9 (full screen can only fill the source, not the whole picture).
  let sizeTimer = null;
  const reportSize = () => {
    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(() => fetch('/api/screen', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ w: window.innerWidth, h: window.innerHeight }),
    }).catch(() => {}), 500);
  };
  // Only from OBS itself: the page opened in a normal browser window to try it out isn't the stream.
  if (window.obsstudio) {
    window.addEventListener('resize', reportSize);
    reportSize();
  }
}
