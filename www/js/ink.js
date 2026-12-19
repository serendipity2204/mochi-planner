// Handwriting notebook: lined paper pages you write on with a finger or a stylus.
// Strokes are stored as vectors (relative to the page width), so they redraw sharply at any size.
import { t } from './i18n.js';
import { esc } from './utils.js';

export const PAGE_RATIO = 1.414; // A4
const COLORS = ['#2B2B33', '#2F6FDB', '#E0483E', '#2E9E5B', '#8E5BD6'];
const HL = ['#FFE066', '#9BE7A0', '#FFB3C7', '#9AD0FF'];
const SIZES = { pen: [0.0035, 0.006, 0.01], hl: [0.02, 0.03, 0.045] };

export const emptyNotebook = () => ({ v: 1, pages: [{ strokes: [] }] });

function drawStroke(ctx, s, W) {
  const p = s.p;
  if (!p || p.length < 3) return;
  ctx.save();
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.strokeStyle = s.c;
  if (s.t === 'hl') { ctx.globalAlpha = 0.38; ctx.globalCompositeOperation = 'multiply'; }
  const base = s.w * W;
  if (p.length === 3) { ctx.fillStyle = s.c; ctx.beginPath(); ctx.arc(p[0] * W, p[1] * W, base / 2, 0, Math.PI * 2); ctx.fill(); ctx.restore(); return; }
  if (s.t === 'hl') {
    // highlighter: one even path so overlaps don't stack
    ctx.lineWidth = base; ctx.beginPath(); ctx.moveTo(p[0] * W, p[1] * W);
    for (let i = 3; i < p.length; i += 3) ctx.lineTo(p[i] * W, p[i + 1] * W);
    ctx.stroke(); ctx.restore(); return;
  }
  // pen: smooth curve through midpoints, width follows pressure
  for (let i = 3; i < p.length; i += 3) {
    const x0 = p[i - 3] * W, y0 = p[i - 2] * W, x1 = p[i] * W, y1 = p[i + 1] * W;
    const pr = (p[i - 1] + p[i + 2]) / 2;
    ctx.lineWidth = Math.max(0.6, base * (0.45 + pr * 1.1));
    ctx.beginPath();
    if (i >= 6) { const xm = (p[i - 6] * W + x0) / 2, ym = (p[i - 5] * W + y0) / 2; ctx.moveTo(xm, ym); ctx.quadraticCurveTo(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2); }
    else { ctx.moveTo(x0, y0); ctx.lineTo((x0 + x1) / 2, (y0 + y1) / 2); }
    ctx.stroke();
  }
  ctx.restore();
}
/** Lined paper background, used for exports (on screen the lines are CSS). */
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
/** Render pages to PNG blobs (for saving into Notes). */
export async function exportPages(nb, width = 1240) {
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
 * Mount a notebook into `root`. `nb` is mutated in place; `onChange()` is called after each edit.
 * Returns { destroy, redraw }.
 */
export function mountInk(root, nb, { onChange = () => {}, onExport = null } = {}) {
  let tool = 'pen', color = COLORS[0], hl = HL[0], size = 1, penOnly = false, hand = false;
  const undo = [], redo = [];
  root.innerHTML = `<div class="ink-bar">
      <button class="ink-tool on" data-tool="pen" title="${esc(t('ink.pen'))}">✏️</button>
      <button class="ink-tool" data-tool="hl" title="${esc(t('ink.hl'))}">🖍️</button>
      <button class="ink-tool" data-tool="eraser" title="${esc(t('ink.eraser'))}">🧽</button>
      <button class="ink-tool" data-tool="hand" title="${esc(t('ink.hand'))}">✋</button>
      <span class="ink-sep"></span>
      <span class="ink-colors"></span>
      <span class="ink-sep"></span>
      <button class="ink-size" data-size="0" title="S"><i style="width:5px;height:5px"></i></button><button class="ink-size on" data-size="1" title="M"><i style="width:8px;height:8px"></i></button><button class="ink-size" data-size="2" title="L"><i style="width:12px;height:12px"></i></button>
      <span class="ink-sep"></span>
      <button class="ink-btn" data-do="undo" title="${esc(t('ink.undo'))}">↶</button><button class="ink-btn" data-do="redo" title="${esc(t('ink.redo'))}">↷</button>
      <button class="ink-btn" data-do="more" title="${esc(t('common.more'))}">⋯</button>
    </div>
    <div class="ink-menu" hidden><button data-do="addPage">➕ ${esc(t('ink.addPage'))}</button><button data-do="clear">🗑️ ${esc(t('ink.clearPage'))}</button>${onExport ? `<button data-do="export">📒 ${esc(t('ink.toNotes'))}</button>` : ''}</div>
    <div class="ink-pages"></div>
    <div class="ink-hint tiny muted center"></div>`;
  const pagesEl = root.querySelector('.ink-pages');
  const hint = root.querySelector('.ink-hint');
  const colorsEl = root.querySelector('.ink-colors');
  const canvases = [];

  const paintColors = () => {
    const list = tool === 'hl' ? HL : COLORS, cur = tool === 'hl' ? hl : color;
    colorsEl.innerHTML = list.map((c) => `<button class="ink-color ${c === cur ? 'on' : ''}" data-color="${c}" style="background:${c}" aria-label="${c}"></button>`).join('');
  };
  const setHint = () => { hint.textContent = hand ? t('ink.hintHand') : penOnly ? t('ink.hintPen') : t('ink.hintFinger'); };
  const touchMode = () => (hand || penOnly ? 'pan-y' : 'none');

  function redrawPage(i) {
    const c = canvases[i]; if (!c) return;
    const ctx = c.getContext('2d');
    const dpr = window.devicePixelRatio || 1, W = c.clientWidth;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, W * PAGE_RATIO);
    paint(ctx, W, W * PAGE_RATIO, nb.pages[i], false);
  }
  function layout() {
    const dpr = window.devicePixelRatio || 1;
    canvases.forEach((c, i) => {
      const W = c.clientWidth || pagesEl.clientWidth;
      c.width = Math.round(W * dpr); c.height = Math.round(W * PAGE_RATIO * dpr);
      redrawPage(i);
    });
  }
  function build() {
    pagesEl.innerHTML = nb.pages.map((_, i) => `<div class="ink-page"><canvas data-page="${i}"></canvas><span class="ink-pno">${i + 1}</span></div>`).join('');
    canvases.length = 0;
    pagesEl.querySelectorAll('canvas').forEach((c) => { canvases.push(c); c.style.touchAction = touchMode(); bindCanvas(c); });
    requestAnimationFrame(layout);
  }
  const changed = () => { redo.length = 0; onChange(); };

  function bindCanvas(c) {
    let cur = null, pid = null;
    const pos = (e) => { const r = c.getBoundingClientRect(), W = r.width; return [(e.clientX - r.left) / W, (e.clientY - r.top) / W, e.pointerType === 'pen' ? (e.pressure || 0.5) : 0.5]; };
    const pageIdx = () => Number(c.dataset.page);
    const eraseAt = (x, y) => {
      const pg = nb.pages[pageIdx()], r = 0.015;
      const before = pg.strokes.length;
      const removed = pg.strokes.filter((s) => { for (let i = 0; i < s.p.length; i += 3) if (Math.abs(s.p[i] - x) < r + s.w && Math.abs(s.p[i + 1] - y) < r + s.w) return true; return false; });
      if (removed.length) {
        pg.strokes = pg.strokes.filter((s) => !removed.includes(s));
        undo.push({ type: 'erase', page: pageIdx(), strokes: removed });
        redrawPage(pageIdx());
      }
      return before !== pg.strokes.length;
    };
    c.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'pen' && !penOnly) { penOnly = true; canvases.forEach((x) => { x.style.touchAction = touchMode(); }); setHint(); }
      if (hand || (penOnly && e.pointerType === 'touch')) return; // fingers scroll when a stylus is used
      if (e.button > 0) return;
      e.preventDefault();
      c.setPointerCapture(e.pointerId); pid = e.pointerId;
      const [x, y, p] = pos(e);
      if (tool === 'eraser') { cur = { erasing: true }; if (eraseAt(x, y)) changed(); return; }
      cur = { t: tool === 'hl' ? 'hl' : 'pen', c: tool === 'hl' ? hl : color, w: SIZES[tool === 'hl' ? 'hl' : 'pen'][size], p: [x, y, p] };
    });
    c.addEventListener('pointermove', (e) => {
      if (!cur || e.pointerId !== pid) return;
      e.preventDefault();
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of evs) {
        const [x, y, p] = pos(ev);
        if (cur.erasing) { if (eraseAt(x, y)) changed(); continue; }
        const n = cur.p.length;
        if (Math.hypot(x - cur.p[n - 3], y - cur.p[n - 2]) < 0.0015) continue;
        cur.p.push(x, y, p);
        // live preview of the newest segment(s)
        const ctx = c.getContext('2d'), W = c.clientWidth;
        drawStroke(ctx, { ...cur, p: cur.p.slice(Math.max(0, cur.p.length - (cur.t === 'hl' ? 6 : 9))) }, W);
      }
    });
    const end = (e) => {
      if (!cur || e.pointerId !== pid) return;
      if (!cur.erasing) {
        const pg = nb.pages[pageIdx()];
        cur.p = cur.p.map((v) => Math.round(v * 10000) / 10000);
        pg.strokes.push(cur);
        undo.push({ type: 'add', page: pageIdx(), stroke: cur });
        redrawPage(pageIdx());
        changed();
      }
      cur = null; pid = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
  }

  root.querySelector('.ink-bar').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.tool) {
      const tl = b.dataset.tool;
      hand = tl === 'hand';
      if (!hand) tool = tl;
      root.querySelectorAll('.ink-tool').forEach((x) => x.classList.toggle('on', x === b));
      canvases.forEach((x) => { x.style.touchAction = touchMode(); });
      paintColors(); setHint();
    } else if (b.dataset.color) {
      if (tool === 'hl') hl = b.dataset.color; else color = b.dataset.color;
      if (tool === 'eraser' || hand) { tool = 'pen'; hand = false; root.querySelectorAll('.ink-tool').forEach((x) => x.classList.toggle('on', x.dataset.tool === 'pen')); canvases.forEach((x) => { x.style.touchAction = touchMode(); }); }
      paintColors();
    } else if (b.dataset.size) {
      size = Number(b.dataset.size);
      root.querySelectorAll('.ink-size').forEach((x) => x.classList.toggle('on', x === b));
    } else if (b.dataset.do === 'undo') {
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
    } else if (b.dataset.do === 'more') {
      const m = root.querySelector('.ink-menu'); m.hidden = !m.hidden;
    }
  });
  root.querySelector('.ink-menu').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    root.querySelector('.ink-menu').hidden = true;
    if (b.dataset.do === 'addPage') { nb.pages.push({ strokes: [] }); build(); onChange(); setTimeout(() => pagesEl.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 100); }
    if (b.dataset.do === 'clear') {
      // clear the page that is most visible
      const r = pagesEl.getBoundingClientRect();
      let best = 0, bestVis = -1;
      canvases.forEach((c, i) => { const cr = c.getBoundingClientRect(); const vis = Math.min(cr.bottom, r.bottom) - Math.max(cr.top, r.top); if (vis > bestVis) { bestVis = vis; best = i; } });
      const pg = nb.pages[best];
      if (!pg.strokes.length) return;
      undo.push({ type: 'clear', page: best, strokes: pg.strokes });
      pg.strokes = []; redrawPage(best); changed();
    }
    if (b.dataset.do === 'export') onExport?.();
  });

  const ro = new ResizeObserver(() => layout());
  ro.observe(pagesEl);
  paintColors(); setHint(); build();
  return { destroy: () => ro.disconnect(), redraw: layout };
}
