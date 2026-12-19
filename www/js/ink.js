// Handwriting notebook: lined paper pages you write on with a finger or a stylus.
// Strokes are stored as vectors (relative to the page width), so they redraw sharply at any zoom.
// All touch gestures are handled here (touch-action: none), so the browser never steals a pen stroke:
//   stylus mode – the pen writes, one finger scrolls, two fingers zoom
//   finger mode – one finger writes, two fingers scroll / zoom
import { t } from './i18n.js';
import { esc } from './utils.js';
import { toast } from './ui.js';
import { saveImageToGallery } from './native.js';

export const PAGE_RATIO = 1.414; // A4
const NOMINAL = 800; // stroke widths are in px on an 800px-wide page
const COLORS = ['#2B2B33', '#2F6FDB', '#E0483E', '#2E9E5B', '#8E5BD6', '#F08A24'];
const HL = ['#FFE066', '#9BE7A0', '#FFB3C7', '#9AD0FF'];
const LS = (k, d) => { try { const v = localStorage.getItem('mochi-ink-' + k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const SAVE = (k, v) => { try { localStorage.setItem('mochi-ink-' + k, JSON.stringify(v)); } catch {} };

export const emptyNotebook = () => ({ v: 1, pages: [{ strokes: [] }] });

function drawStroke(ctx, s, W) {
  const p = s.p;
  if (!p || p.length < 3) return;
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = s.c; ctx.fillStyle = s.c;
  if (s.t === 'hl') { ctx.globalAlpha = 0.38; ctx.globalCompositeOperation = 'multiply'; }
  const base = s.w * W;
  if (p.length === 3) { ctx.beginPath(); ctx.arc(p[0] * W, p[1] * W, Math.max(0.6, base / 2), 0, Math.PI * 2); ctx.fill(); ctx.restore(); return; }
  if (s.t === 'hl') {
    ctx.lineWidth = base; ctx.beginPath(); ctx.moveTo(p[0] * W, p[1] * W);
    for (let i = 3; i < p.length; i += 3) ctx.lineTo(p[i] * W, p[i + 1] * W);
    ctx.stroke(); ctx.restore(); return;
  }
  for (let i = 3; i < p.length; i += 3) {
    const x0 = p[i - 3] * W, y0 = p[i - 2] * W, x1 = p[i] * W, y1 = p[i + 1] * W;
    const pr = (p[i - 1] + p[i + 2]) / 2;
    ctx.lineWidth = Math.max(0.6, base * (0.55 + pr * 0.9));
    ctx.beginPath();
    if (i >= 6) { const xm = (p[i - 6] * W + x0) / 2, ym = (p[i - 5] * W + y0) / 2; ctx.moveTo(xm, ym); ctx.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2); }
    else { ctx.moveTo(x0, y0); ctx.lineTo((x0 + x1) / 2, (y0 + y1) / 2); }
    if (i === p.length - 3) ctx.lineTo(x1, y1);
    ctx.stroke();
  }
  ctx.restore();
}
function paint(ctx, W, H, page, withPaper) {
  if (withPaper) {
    ctx.fillStyle = '#FFFDF7'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#D6E4F5'; ctx.lineWidth = Math.max(1, W / 900);
    const gap = W * 0.045;
    for (let y = gap * 2; y < H; y += gap) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    ctx.strokeStyle = '#F3B6C2'; ctx.beginPath(); ctx.moveTo(W * 0.09, 0); ctx.lineTo(W * 0.09, H); ctx.stroke();
  }
  for (const s of page.strokes) drawStroke(ctx, s, W);
}
/** Render the written pages to PNG blobs. */
export async function exportPages(nb, width = 1600) {
  const out = [];
  for (const page of nb.pages) {
    if (!page.strokes.length) continue;
    const c = document.createElement('canvas');
    c.width = width; c.height = Math.round(width * PAGE_RATIO);
    paint(c.getContext('2d'), c.width, c.height, page, true);
    out.push(await new Promise((r) => c.toBlob(r, 'image/png')));
  }
  return out;
}

/**
 * Mount a notebook into `root`. `nb` is mutated in place; `onChange()` runs after each edit.
 * opts.name is used for saved photos. Returns { destroy, redraw }.
 */
export function mountInk(root, nb, { onChange = () => {}, onExport = null, name = 'notes' } = {}) {
  let tool = 'pen', color = LS('color', COLORS[0]), hl = LS('hl', HL[0]);
  let penSize = LS('penSize', 4), hlSize = LS('hlSize', 22), zoom = LS('zoom', 1);
  let mode = LS('mode', 'finger'); // 'finger' | 'pen'
  const undo = [], redo = [];
  root.classList.add('ink-root');
  root.innerHTML = `<div class="ink-bar">
      <div class="ink-row">
        <button class="ink-tool on" data-tool="pen" title="${esc(t('ink.pen'))}">✏️</button>
        <button class="ink-tool" data-tool="hl" title="${esc(t('ink.hl'))}">🖍️</button>
        <button class="ink-tool" data-tool="eraser" title="${esc(t('ink.eraser'))}">🧽</button>
        <span class="ink-sep"></span><span class="ink-colors"></span>
        <span class="grow"></span>
        <button class="ink-btn" data-do="undo" title="${esc(t('ink.undo'))}">↶</button><button class="ink-btn" data-do="redo" title="${esc(t('ink.redo'))}">↷</button>
        <button class="ink-btn" data-do="more" title="${esc(t('common.more'))}">⋯</button>
      </div>
      <div class="ink-row">
        <span class="ink-dot-wrap"><i class="ink-dot"></i></span>
        <input type="range" class="ink-range" min="1" max="30" step="1" aria-label="${esc(t('ink.size'))}"><b class="ink-size-n"></b>
        <span class="ink-sep"></span>
        <button class="ink-btn" data-do="zoomOut" aria-label="−">－</button><button class="ink-zoom-n" data-do="zoomReset"></button><button class="ink-btn" data-do="zoomIn" aria-label="+">＋</button>
        <span class="ink-sep"></span>
        <div class="ink-mode"><button data-mode="finger">☝️ ${esc(t('ink.modeFinger'))}</button><button data-mode="pen">🖊️ ${esc(t('ink.modePen'))}</button></div>
      </div>
    </div>
    <div class="ink-menu" hidden><button data-do="addPage">➕ ${esc(t('ink.addPage'))}</button><button data-do="photo">🖼️ ${esc(t('ink.savePhoto'))}</button>${onExport ? `<button data-do="export">📒 ${esc(t('ink.toNotes'))}</button>` : ''}<button data-do="clear">🗑️ ${esc(t('ink.clearPage'))}</button></div>
    <div class="ink-scroll"><div class="ink-pages"></div></div>
    <div class="ink-hint tiny muted center"></div>`;
  const scroll = root.querySelector('.ink-scroll');
  const pagesEl = root.querySelector('.ink-pages');
  const hint = root.querySelector('.ink-hint');
  const range = root.querySelector('.ink-range');
  const canvases = [];

  // ---------- toolbar state ----------
  const curSize = () => (tool === 'hl' ? hlSize : penSize);
  function paintBar() {
    const list = tool === 'hl' ? HL : COLORS, cur = tool === 'hl' ? hl : color;
    root.querySelector('.ink-colors').innerHTML = list.map((c) => `<button class="ink-color ${c === cur && tool !== 'eraser' ? 'on' : ''}" data-color="${c}" style="background:${c}" aria-label="${c}"></button>`).join('');
    root.querySelectorAll('.ink-tool').forEach((x) => x.classList.toggle('on', x.dataset.tool === tool));
    range.min = tool === 'hl' ? 8 : 1; range.max = tool === 'hl' ? 60 : 30; range.value = curSize();
    range.disabled = tool === 'eraser';
    root.querySelector('.ink-size-n').textContent = tool === 'eraser' ? '' : curSize();
    const W = canvases[0]?.clientWidth || 600, d = Math.max(2, Math.min(30, curSize() * W / NOMINAL));
    const dot = root.querySelector('.ink-dot');
    Object.assign(dot.style, { width: d + 'px', height: d + 'px', background: tool === 'hl' ? hl : color, opacity: tool === 'hl' ? 0.6 : 1, visibility: tool === 'eraser' ? 'hidden' : 'visible' });
    root.querySelector('.ink-zoom-n').textContent = Math.round(zoom * 100) + '%';
    root.querySelectorAll('.ink-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    hint.textContent = mode === 'pen' ? t('ink.hintPen') : t('ink.hintFinger');
  }

  // ---------- pages ----------
  function redrawPage(i) {
    const c = canvases[i]; if (!c) return;
    const ctx = c.getContext('2d'), W = c.clientWidth, k = c.width / Math.max(1, W);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.clearRect(0, 0, W, W * PAGE_RATIO);
    paint(ctx, W, W * PAGE_RATIO, nb.pages[i], false);
  }
  function layout() {
    pagesEl.style.width = (zoom * 100) + '%';
    const dpr = window.devicePixelRatio || 1;
    canvases.forEach((c, i) => {
      const W = c.clientWidth || pagesEl.clientWidth;
      const k = Math.min(dpr, 3200 / Math.max(1, W)); // keep the canvas memory reasonable when zoomed in
      c.width = Math.round(W * k); c.height = Math.round(W * PAGE_RATIO * k);
      redrawPage(i);
    });
    paintBar();
  }
  function build() {
    pagesEl.innerHTML = nb.pages.map((_, i) => `<div class="ink-page"><canvas data-page="${i}"></canvas><span class="ink-pno">${i + 1}</span></div>`).join('');
    canvases.length = 0;
    pagesEl.querySelectorAll('canvas').forEach((c) => canvases.push(c));
    requestAnimationFrame(layout);
  }
  const changed = () => { redo.length = 0; onChange(); };

  // ---------- drawing & gestures ----------
  let cur = null;           // stroke being drawn { pid, canvas, page, s, drawn }
  const touches = new Map(); // finger pointers used for scrolling / zooming
  let gesture = null;        // { type: 'pan' | 'pinch', ... }
  const pageAt = (e) => canvases.findIndex((c) => { const r = c.getBoundingClientRect(); return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom; });
  const posOn = (c, e) => { const r = c.getBoundingClientRect(), W = r.width; return [(e.clientX - r.left) / W, (e.clientY - r.top) / W, e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.5]; };
  const writes = (e) => e.pointerType === 'mouse' || e.pointerType === 'pen' || (e.pointerType === 'touch' && mode === 'finger');

  function eraseAt(i, x, y) {
    const pg = nb.pages[i], r = 0.012;
    const removed = pg.strokes.filter((s) => { for (let k = 0; k < s.p.length; k += 3) if (Math.abs(s.p[k] - x) < r + s.w / 2 && Math.abs(s.p[k + 1] - y) < r + s.w / 2) return true; return false; });
    if (!removed.length) return false;
    pg.strokes = pg.strokes.filter((s) => !removed.includes(s));
    undo.push({ type: 'erase', page: i, strokes: removed });
    redrawPage(i);
    return true;
  }
  function startStroke(e) {
    const i = pageAt(e);
    if (i < 0) return;
    const c = canvases[i];
    const [x, y, p] = posOn(c, e);
    if (tool === 'eraser') { cur = { pid: e.pointerId, i, erasing: true, cx: e.clientX, cy: e.clientY }; if (eraseAt(i, x, y)) changed(); return; }
    cur = { pid: e.pointerId, i, drawn: 0, cx: e.clientX, cy: e.clientY, s: { t: tool === 'hl' ? 'hl' : 'pen', c: tool === 'hl' ? hl : color, w: curSize() / NOMINAL, p: [x, y, p] } };
  }
  function moveStroke(e) {
    const c = canvases[cur.i];
    cur.cx = e.clientX; cur.cy = e.clientY;
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (evs.length ? evs : [e])) {
      const [x, y, p] = posOn(c, ev);
      if (cur.erasing) { if (eraseAt(cur.i, x, y)) changed(); continue; }
      const P = cur.s.p, n = P.length;
      if (Math.hypot(x - P[n - 3], y - P[n - 2]) < 0.0008) continue;
      P.push(x, y, p);
    }
    if (cur.erasing) return;
    // draw only the new part (with a little overlap so curves join smoothly)
    const P = cur.s.p, from = Math.max(0, cur.drawn - 6);
    if (P.length - from >= 6) {
      const ctx = c.getContext('2d'), W = c.clientWidth, k = c.width / Math.max(1, W);
      ctx.setTransform(k, 0, 0, k, 0, 0);
      if (cur.s.t === 'hl') { redrawPage(cur.i); drawStroke(ctx, cur.s, W); }
      else drawStroke(ctx, { ...cur.s, p: P.slice(from) }, W);
      cur.drawn = P.length - 3;
    }
  }
  function endStroke(keep = true) {
    if (!cur) return;
    if (!cur.erasing && keep) {
      cur.s.p = cur.s.p.map((v) => Math.round(v * 10000) / 10000);
      nb.pages[cur.i].strokes.push(cur.s);
      undo.push({ type: 'add', page: cur.i, stroke: cur.s });
      changed();
    }
    const i = cur.i; cur = null; redrawPage(i);
  }

  const mid = () => { const a = [...touches.values()]; return { x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2, d: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1 }; };
  function startGesture() {
    const r = scroll.getBoundingClientRect();
    if (touches.size >= 2) {
      const m = mid();
      gesture = { type: 'pinch', z0: zoom, d0: m.d, mx0: m.x - r.left, my0: m.y - r.top, cx: scroll.scrollLeft + m.x - r.left, cy: scroll.scrollTop + m.y - r.top, r: 1, mx: m.x - r.left, my: m.y - r.top };
      pagesEl.style.transformOrigin = `${gesture.cx}px ${gesture.cy}px`;
    } else if (touches.size === 1) {
      const [p] = touches.values();
      gesture = { type: 'pan', x: p.x, y: p.y };
    }
  }
  function moveGesture() {
    if (!gesture) return;
    if (gesture.type === 'pan' && touches.size === 1) {
      const [p] = touches.values();
      scroll.scrollLeft -= p.x - gesture.x; scroll.scrollTop -= p.y - gesture.y;
      gesture.x = p.x; gesture.y = p.y;
    } else if (gesture.type === 'pinch' && touches.size >= 2) {
      const r = scroll.getBoundingClientRect(), m = mid();
      const nz = Math.max(0.5, Math.min(3, gesture.z0 * m.d / gesture.d0));
      gesture.r = nz / gesture.z0; gesture.mx = m.x - r.left; gesture.my = m.y - r.top;
      pagesEl.style.transform = `translate(${gesture.mx - gesture.mx0}px, ${gesture.my - gesture.my0}px) scale(${gesture.r})`;
    }
  }
  function endGesture() {
    if (gesture?.type === 'pinch') {
      const g = gesture;
      pagesEl.style.transform = ''; pagesEl.style.transformOrigin = '';
      setZoom(g.z0 * g.r, () => { scroll.scrollLeft = g.cx * g.r - g.mx; scroll.scrollTop = g.cy * g.r - g.my; });
    }
    gesture = null;
  }
  function setZoom(z, after) {
    zoom = Math.round(Math.max(0.5, Math.min(3, z)) * 100) / 100; SAVE('zoom', zoom);
    layout(); after?.();
  }

  scroll.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button > 0) return;
    if (e.pointerType === 'pen' && mode !== 'pen') { mode = 'pen'; SAVE('mode', mode); paintBar(); toast(t('ink.penDetected')); }
    if (e.pointerType === 'touch' && (mode === 'pen' || touches.size || cur?.touch)) {
      // finger: scroll / zoom (a second finger while writing turns the stroke into a gesture)
      if (cur?.touch) { const first = { x: cur.cx, y: cur.cy }, fid = cur.pid; endStroke(false); touches.set(fid, first); }
      if (cur && !cur.touch) return; // palm while the pen writes: ignore
      if (e.width > 45 && mode === 'pen') return; // big contact = palm
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { scroll.setPointerCapture(e.pointerId); } catch {}
      startGesture();
      e.preventDefault();
      return;
    }
    if (!writes(e) || cur) return;
    e.preventDefault();
    try { scroll.setPointerCapture(e.pointerId); } catch {}
    startStroke(e);
    if (cur) cur.touch = e.pointerType === 'touch';
    root.querySelector('.ink-menu').hidden = true;
  });
  scroll.addEventListener('pointermove', (e) => {
    if (touches.has(e.pointerId)) { touches.set(e.pointerId, { x: e.clientX, y: e.clientY }); moveGesture(); e.preventDefault(); return; }
    if (cur && e.pointerId === cur.pid) { e.preventDefault(); moveStroke(e); }
  });
  const up = (e) => {
    if (touches.has(e.pointerId)) {
      touches.delete(e.pointerId);
      endGesture();
      if (touches.size) startGesture();
      return;
    }
    if (cur && e.pointerId === cur.pid) endStroke(true);
  };
  scroll.addEventListener('pointerup', up);
  scroll.addEventListener('pointercancel', up);
  scroll.addEventListener('contextmenu', (e) => e.preventDefault());

  // ---------- toolbar ----------
  range.addEventListener('input', () => {
    const v = Number(range.value);
    if (tool === 'hl') { hlSize = v; SAVE('hlSize', v); } else { penSize = v; SAVE('penSize', v); }
    paintBar();
  });
  root.querySelector('.ink-bar').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tool) { tool = b.dataset.tool; paintBar(); }
    else if (b.dataset.color) {
      if (tool === 'hl') { hl = b.dataset.color; SAVE('hl', hl); } else { color = b.dataset.color; SAVE('color', color); }
      if (tool === 'eraser') tool = 'pen';
      paintBar();
    } else if (b.dataset.mode) { mode = b.dataset.mode; SAVE('mode', mode); paintBar(); }
    else if (b.dataset.do === 'zoomIn') setZoom(zoom + 0.25);
    else if (b.dataset.do === 'zoomOut') setZoom(zoom - 0.25);
    else if (b.dataset.do === 'zoomReset') setZoom(1);
    else if (b.dataset.do === 'undo') {
      const a = undo.pop(); if (!a) return;
      const pg = nb.pages[a.page];
      if (a.type === 'add') pg.strokes = pg.strokes.filter((s) => s !== a.stroke);
      else if (a.type === 'erase') pg.strokes.push(...a.strokes);
      else if (a.type === 'clear') pg.strokes = a.strokes;
      redo.push(a); redrawPage(a.page); onChange();
    } else if (b.dataset.do === 'redo') {
      const a = redo.pop(); if (!a) return;
      const pg = nb.pages[a.page];
      if (a.type === 'add') pg.strokes.push(a.stroke);
      else if (a.type === 'erase') pg.strokes = pg.strokes.filter((s) => !a.strokes.includes(s));
      else if (a.type === 'clear') pg.strokes = [];
      undo.push(a); redrawPage(a.page); onChange();
    } else if (b.dataset.do === 'more') { const m = root.querySelector('.ink-menu'); m.hidden = !m.hidden; }
  });
  const visiblePage = () => {
    const r = scroll.getBoundingClientRect();
    let best = 0, bestVis = -1;
    canvases.forEach((c, i) => { const cr = c.getBoundingClientRect(); const vis = Math.min(cr.bottom, r.bottom) - Math.max(cr.top, r.top); if (vis > bestVis) { bestVis = vis; best = i; } });
    return best;
  };
  root.querySelector('.ink-menu').addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    root.querySelector('.ink-menu').hidden = true;
    if (b.dataset.do === 'addPage') { nb.pages.push({ strokes: [] }); build(); onChange(); setTimeout(() => pagesEl.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120); }
    if (b.dataset.do === 'clear') {
      const i = visiblePage(), pg = nb.pages[i];
      if (!pg.strokes.length) return;
      undo.push({ type: 'clear', page: i, strokes: pg.strokes });
      pg.strokes = []; redrawPage(i); changed();
    }
    if (b.dataset.do === 'photo') {
      const blobs = await exportPages(nb);
      if (!blobs.length) return toast(t('ink.empty'), 'err');
      let where = 'file';
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      for (let i = 0; i < blobs.length; i++) where = await saveImageToGallery(`${name.replace(/[\\/:*?"<>|]/g, ' ').slice(0, 40)}-${stamp}-${i + 1}.png`, blobs[i]);
      toast(t(where === 'gallery' ? 'ink.photoSaved' : 'ink.photoShared', { n: blobs.length }));
    }
    if (b.dataset.do === 'export') onExport?.();
  });

  const ro = new ResizeObserver(() => layout());
  ro.observe(scroll);
  paintBar(); build();
  return { destroy: () => ro.disconnect(), redraw: layout };
}
