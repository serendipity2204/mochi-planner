// Learn a unit: AI tutor (English + 中文) on one side, a handwriting notebook on the other, then a quiz.
import { store, commit, putFile, getFile, delFile } from '../store.js';
import { t, fmtTime, fmtDateTime } from '../i18n.js';
import { esc, pad, uid, dkey } from '../utils.js';
import { on, go, rerender, closeSheet, toast, celebrate, tap, $ } from '../ui.js';
import { fetchFile } from '../filesync.js';
import { status as cloudStatus } from '../cloud.js';
import { reschedule } from '../reminders.js';
import * as timer from '../timer.js';
import { study, prefs, unitOf, setSessionDone } from '../study.js';
import { aiLearn } from '../ai.js';
import { mountInk, emptyNotebook, exportPages } from '../ink.js';
import { rateSheet } from './study.js';

const S = () => store.state;
// page state (kept while the page is open, so a re-render never loses ink or the quiz)
const L = { key: '', lesson: null, loading: false, err: '', tab: 'lesson', quiz: null, history: false, nb: null, nbDirty: false, ink: null, asking: false };

const find = (params) => {
  const p = study().plans.find((x) => x.id === params.p);
  const u = p && unitOf(p, params.u);
  return { p, u, c: p && S().courses.find((x) => x.id === p.courseId), s: p && params.s ? p.sessions.find((x) => x.id === params.s) : null };
};
const lang = () => prefs().learnLang || 'both';

// ---------- tiny markdown (bullets, **bold**, paragraphs) ----------
function md(text) {
  const lines = esc(String(text || '')).split(/\n/);
  let html = '', list = false;
  const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  for (const raw of lines) {
    const l = raw.trim();
    if (/^[-•*]\s+/.test(l)) { if (!list) { html += '<ul>'; list = true; } html += `<li>${inline(l.replace(/^[-•*]\s+/, ''))}</li>`; continue; }
    if (list) { html += '</ul>'; list = false; }
    if (l) html += `<p>${inline(l)}</p>`;
  }
  if (list) html += '</ul>';
  return html;
}
const same = (o) => String(o.en || '').trim() === String(o.zh || '').trim();
const bi = (o, cls = '') => {
  const m = lang();
  if (!o) return '';
  if (same(o)) return `<div class="lz-en ${cls}">${md(o.en)}</div>`;
  if (m === 'en') return `<div class="lz-en ${cls}">${md(o.en)}</div>`;
  if (m === 'zh') return `<div class="lz-zh solo ${cls}">${md(o.zh)}</div>`;
  return `<div class="lz-en ${cls}">${md(o.en)}</div><div class="lz-zh ${cls}">${md(o.zh)}</div>`;
};
const biTitle = (o) => (lang() === 'zh' ? esc(o.zh) : lang() === 'en' ? esc(o.en) : `${esc(o.en)}<small>${esc(o.zh)}</small>`);
const biText = (o) => (lang() === 'zh' ? o.zh : lang() === 'en' ? o.en : same(o) ? o.en : `${o.en} / ${o.zh}`);
const lessonContext = (ls) => (ls?.sections || []).map((s) => `## ${s.title?.en}\n${s.body?.en}`).join('\n\n').slice(0, 10000);

// ---------- files: lesson JSON and notebook JSON are stored as files, so they sync between devices ----------
async function readJSON(id) {
  if (!id) return null;
  const f = (await getFile(id)) || (await fetchFile(id));
  if (!f) return null;
  try { return JSON.parse(await f.blob.text()); } catch { return null; }
}
async function writeJSON(oldId, obj, name) {
  const id = await putFile(new File([JSON.stringify(obj)], name, { type: 'application/json' }));
  if (oldId) delFile(oldId).catch(() => {});
  return id;
}
async function saveLesson(u) { u.lessonFile = await writeJSON(u.lessonFile, L.lesson, `lesson-${u.id}.json`); commit('study'); }
async function saveInk(u) {
  if (!L.nbDirty || !L.nb) return;
  L.nbDirty = false;
  u.inkFile = await writeJSON(u.inkFile, L.nb, `notes-${u.id}.json`);
  commit('study');
}

// ---------- page ----------
export function render(params = {}) {
  lastParams = params;
  const { p, u, c } = find(params);
  if (!u) return `<div class="page"><div class="topbar"><button class="back" data-act="nav" data-to="study">‹</button><h1>${t('learn.title')}</h1></div><div class="card center">${t('learn.missing')}</div></div>`;
  const key = `${p.id}/${u.id}`;
  if (L.key !== key) Object.assign(L, { key, lesson: null, loading: false, err: '', tab: 'lesson', quiz: null, history: false, nb: null, nbDirty: false, asking: false });
  if (params.view === 'history') { L.history = true; L.quiz = null; L.tab = 'quiz'; delete params.view; } // opened from "quiz review": show the saved quizzes
  return `<div class="page learn-page" id="learn-root" data-tab="${L.tab}">
    <div class="topbar"><button class="back" data-act="learn.back" data-c="${p.courseId}" aria-label="${t('common.back')}">‹</button>
      <h1 class="ellipsis" style="font-size:1.1rem">${esc(u.title)}<div class="tiny muted" style="font-weight:600">${esc(c ? c.name || c.code : '')}</div></h1>
      <button class="btn sm" id="learn-timer" data-act="learn.focus">${timerLabel()}</button></div>
    <div class="seg learn-tabs">${['lesson', 'notes', 'quiz'].map((k) => `<button class="${L.tab === k ? 'on' : ''}" data-act="learn.tab" data-tab="${k}">${t('learn.tab.' + k)}</button>`).join('')}</div>
    <div class="learn-grid">
      <section class="learn-panel learn-left" id="learn-left"></section>
      <section class="learn-panel learn-ink" id="learn-ink"></section>
    </div></div>`;
}
function timerLabel() {
  const tm = S().timer;
  if (tm.running) { const s = Math.ceil(timer.remainingMs() / 1000); return `⏱️ ${pad(Math.floor(s / 60))}:${pad(s % 60)}`; }
  return `▶ ${t('nav.focus')}`;
}

export function mount(root, params = {}) {
  const { p, u } = find(params);
  if (!u) return;
  paintLeft(params);
  // notebook
  const box = root.querySelector('#learn-ink');
  const startInk = () => {
    L.ink?.destroy();
    L.ink = mountInk(box, L.nb, { name: u.title, onChange: () => { L.nbDirty = true; inkSaveSoon(u); }, onExport: () => exportToNotes(params) });
  };
  if (L.nb) startInk();
  else {
    box.innerHTML = `<div class="loading"><div class="spinner"></div></div>`;
    readJSON(u.inkFile).then((nb) => { if (L.key !== `${p.id}/${u.id}`) return; L.nb = nb?.pages ? nb : emptyNotebook(); startInk(); });
  }
  // lesson
  if (!L.lesson && !L.loading && !L.err) {
    if (u.lessonFile) readJSON(u.lessonFile).then((ls) => { if (ls?.sections) { L.lesson = ls; paintLeft(params); } else if (cloudStatus.user) generate(params); else paintLeft(params); });
    else if (cloudStatus.user) generate(params);
  }
}
let inkTimer = null;
function inkSaveSoon(u) { clearTimeout(inkTimer); inkTimer = setTimeout(() => saveInk(u), 15000); }
export function unmount() {
  clearTimeout(inkTimer);
  const [pid, uidv] = L.key.split('/');
  const p = study().plans.find((x) => x.id === pid), u = p && unitOf(p, uidv);
  if (u) saveInk(u);
  L.ink?.destroy(); L.ink = null;
}
export function tick() { const b = document.getElementById('learn-timer'); if (b) b.textContent = timerLabel(); }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden' || !L.key) return;
  const [pid, uidv] = L.key.split('/');
  const p = study().plans.find((x) => x.id === pid), u = p && unitOf(p, uidv);
  if (u) saveInk(u);
});

// ---------- left panel: lesson / quiz ----------
function paintLeft(params) {
  const el = document.getElementById('learn-left');
  if (!el) return;
  const { p, u } = find(params);
  if (!u) return;
  if (L.quiz) { el.innerHTML = quizHTML(params); return; }
  if (L.history && L.lesson) { el.innerHTML = historyHTML(); return; }
  const langBar = `<div class="row learn-langbar"><div class="seg grow">${['both', 'zh', 'en'].map((k) => `<button class="${lang() === k ? 'on' : ''}" data-act="learn.lang" data-l="${k}">${t('learn.lang.' + k)}</button>`).join('')}</div>${L.lesson ? `<button class="icon-btn" data-act="learn.regen" aria-label="${t('learn.regen')}" title="${t('learn.regen')}">🔄</button>` : ''}</div>`;
  if (L.loading) { el.innerHTML = `${langBar}<div class="center" style="padding:40px 10px"><div class="spinner" style="margin:0 auto 14px"></div><div class="bold">${t('learn.loading')}</div><div class="small muted" style="margin-top:6px">${t(p.files.length ? 'learn.loadingFiles' : 'learn.loadingSub')}</div></div>`; return; }
  if (!L.lesson) {
    el.innerHTML = `${langBar}<div class="card center" style="margin-top:10px"><div style="font-size:2.4rem">🧑‍🏫</div><div class="bold" style="margin:6px 0">${t('learn.startTitle')}</div>
      <div class="small muted">${L.err ? `<span style="color:var(--red)">${esc(L.err)}</span>` : cloudStatus.user ? t(p.files.length ? 'learn.startSubFiles' : 'learn.startSub') : t('study.aiNeedLogin')}</div>
      ${cloudStatus.user ? `<button class="btn primary" style="margin-top:12px" data-act="learn.gen">✨ ${t(L.err ? 'learn.retry' : 'learn.gen')}</button>` : ''}</div>`;
    return;
  }
  const ls = L.lesson;
  el.innerHTML = `${langBar}
    ${ls.sections.map((s, i) => `<article class="lz-sec"><h3><span class="lz-n">${i + 1}</span>${biTitle(s.title)}</h3>${bi(s.body)}</article>`).join('')}
    ${ls.keyPoints?.length ? `<article class="lz-sec lz-key"><h3>⭐ ${t('learn.keyPoints')}</h3><ul>${ls.keyPoints.map((k) => `<li>${esc(biText(k))}</li>`).join('')}</ul></article>` : ''}
    <article class="lz-sec"><h3>💬 ${t('learn.askTitle')}</h3>
      ${(ls.qa || []).map((x) => `<div class="lz-q">🙋 ${esc(x.q)}</div><div class="lz-a">${bi(x.a)}</div>`).join('')}
      ${L.asking ? `<div class="small muted"><span class="spinner sm"></span> ${t('learn.thinking')}</div>` : ''}
      <form class="row" id="learn-ask" style="margin-top:8px"><input class="input grow" name="q" placeholder="${esc(t('learn.askPh'))}" ${L.asking ? 'disabled' : ''}><button class="btn primary" ${L.asking ? 'disabled' : ''}>${t('learn.ask')}</button></form></article>
    <div class="card center" style="margin:14px 0 30px"><div class="bold">${t('learn.quizReady')}</div>${u.quiz ? `<div class="small muted">${t('learn.lastScore', { s: u.quiz.last, b: u.quiz.best, n: u.quiz.n })}</div>` : ''}
      <button class="btn primary block" style="margin-top:10px" data-act="learn.quiz">📝 ${t('learn.startQuiz')}</button>
      ${ls.attempts?.length ? `<button class="btn block" style="margin-top:8px" data-act="learn.history">📚 ${t('learn.history', { n: ls.attempts.length })}</button>` : ''}</div>`;
  el.querySelector('#learn-ask')?.addEventListener('submit', (e) => { e.preventDefault(); const q = e.target.q.value.trim(); if (q) ask(params, q); });
}

async function generate(params, again = false) {
  const { p, u, c } = find(params);
  if (!u || L.loading) return;
  L.loading = true; L.err = ''; paintLeft(params);
  try {
    const data = await aiLearn({ mode: 'lesson', course: c ? [c.code, c.name].filter(Boolean).join(' ') : '', unit: { title: u.title, pages: u.pages, topics: u.topics }, fileIds: p.files });
    if (!Array.isArray(data.sections) || !data.sections.length) throw Object.assign(new Error('aiFailed'), { code: 'aiFailed' });
    L.lesson = { v: 1, at: Date.now(), sections: data.sections, keyPoints: data.keyPoints || [], quiz: data.quiz || [], qa: again ? [] : (L.lesson?.qa || []) };
    await saveLesson(u);
    if (again) toast(t('learn.regenDone'));
  } catch (e) {
    L.err = t('err.' + (e.code || 'aiFailed'));
  }
  L.loading = false;
  if (L.key === `${p.id}/${u.id}`) paintLeft(params);
}
async function ask(params, q) {
  const { p, u, c } = find(params);
  L.asking = true; paintLeft(params);
  try {
    const a = await aiLearn({ mode: 'ask', course: c ? c.code || c.name : '', unit: { title: u.title, topics: u.topics }, context: lessonContext(L.lesson), question: q });
    (L.lesson.qa ||= []).push({ q, a: { en: a.en || '', zh: a.zh || '' } });
    await saveLesson(u);
  } catch (e) { toast(t('err.' + (e.code || 'aiFailed')), 'err'); }
  L.asking = false;
  if (L.key === `${p.id}/${u.id}`) { paintLeft(params); document.querySelector('.lz-a:last-of-type')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
}

// ---------- quiz ----------
function startQuiz(params, qs) {
  if (!qs?.length) return toast(t('learn.noQuiz'), 'err');
  L.quiz = { qs: qs.filter((q) => q.options?.length >= 2), i: 0, picked: [], done: false };
  if (window.matchMedia('(max-width: 819px)').matches) setTab('quiz');
  paintLeft(params);
  document.getElementById('learn-left')?.scrollTo?.(0, 0);
}
function historyHTML() {
  const list = L.lesson.attempts || [];
  return `<div class="row" style="margin-bottom:10px"><button class="btn sm ghost" data-act="learn.backLesson">‹ ${t('learn.tab.lesson')}</button><div class="grow center bold">📚 ${t('learn.historyTitle')}</div></div>
    ${list.length ? `<div class="list">${list.map((a) => `<button class="item" data-act="learn.review" data-id="${a.id}"><div class="grow"><div class="title">${a.right} / ${a.n} · ${a.score}%</div><div class="sub">${esc(fmtDateTime(a.at))}${a.n - a.right ? ' · ' + t('learn.wrongN', { n: a.n - a.right }) : ' · 💯'}</div></div><span class="chev"></span></button>`).join('')}</div>` : `<div class="empty-mini">${t('learn.noHistory')}</div>`}
    <div class="col" style="gap:8px;margin:14px 0 30px">
      ${wrongBank().length ? `<button class="btn primary block" data-act="learn.practiceWrong">🎯 ${t('learn.practiceAllWrong', { n: wrongBank().length })}</button>` : ''}
      <button class="btn block" data-act="learn.quiz">📝 ${t('learn.startQuiz')}</button></div>`;
}
/** Every question the student has got wrong in this unit (latest attempt per question wins). */
function wrongBank() {
  const seen = new Map();
  for (const a of [...(L.lesson?.attempts || [])].reverse()) a.qs.forEach((q, i) => seen.set(q.q?.en || JSON.stringify(q.q), { q, ok: a.picked[i] === q.answer }));
  return [...seen.values()].filter((x) => !x.ok).map((x) => x.q);
}
function quizHTML(params) {
  const { u } = find(params);
  const Q = L.quiz;
  if (Q.loading) return `<div class="center" style="padding:40px 10px"><div class="spinner" style="margin:0 auto 14px"></div><div class="bold">${t('learn.makingQuiz')}</div></div>`;
  if (Q.done) {
    const right = Q.picked.filter((x, i) => x === Q.qs[i].answer).length, n = Q.qs.length;
    const pct = Math.round(right / n * 100);
    const wrong = Q.qs.map((q, i) => ({ q, i })).filter(({ q, i }) => Q.picked[i] !== q.answer);
    const shown = Q.review ? Q.qs.map((q, i) => ({ q, i })) : wrong;
    return `<div class="card center"><div style="font-size:2.6rem">${pct >= 80 ? '🏆' : pct >= 60 ? '🎉' : '💪'}</div>
        <div class="bold" style="font-size:1.6rem">${right} / ${n}</div><div class="small muted">${t(pct >= 80 ? 'learn.great' : pct >= 60 ? 'learn.good' : 'learn.tryAgain')}</div>
        ${Q.coins && !Q.review ? `<div class="badge" style="margin-top:8px">+${Q.coins} 🪙</div>` : ''}${Q.review && Q.at ? `<div class="tiny muted" style="margin-top:6px">${esc(fmtDateTime(Q.at))}</div>` : ''}</div>
      ${shown.length ? `<div class="small bold muted" style="margin:14px 2px 6px">${t(Q.review ? 'learn.allQuestions' : 'learn.review')}</div>${shown.map(({ q, i }) => `<div class="lz-sec"><div class="bold">${i + 1}. ${esc(biText(q.q))}</div>
        ${Q.picked[i] === q.answer ? `<div class="small" style="color:var(--green);margin-top:6px">✓ ${esc(biText(q.options[q.answer]))}</div>` : `<div class="small" style="color:var(--red);margin-top:6px">✗ ${esc(biText(q.options[Q.picked[i]] || { en: '-', zh: '-' }))}</div>
        <div class="small" style="color:var(--green)">✓ ${esc(biText(q.options[q.answer]))}</div>`}${bi(q.why, 'small')}</div>`).join('')}` : ''}
      <div class="col" style="gap:8px;margin:14px 0 30px">
        ${wrong.length ? `<button class="btn block" data-act="learn.retryWrong">🎯 ${t('learn.retryWrong', { n: wrong.length })}</button>` : ''}
        ${!u.done && !Q.review ? `<button class="btn primary block" data-act="learn.finish">✅ ${t('learn.finishUnit')}</button>` : ''}
        ${!Q.review ? `<button class="btn block ghost" data-act="learn.reviewAll">📋 ${t('learn.seeAll')}</button>` : `<button class="btn block ghost" data-act="learn.history">📚 ${t('learn.historyTitle')}</button>`}
        <button class="btn block" data-act="learn.newQuiz">🔁 ${t('learn.newQuiz')}</button>
        <button class="btn block ghost" data-act="learn.backLesson">📖 ${t('learn.backLesson')}</button></div>`;
  }
  const q = Q.qs[Q.i], picked = Q.picked[Q.i], answered = picked !== undefined;
  return `<div class="row" style="margin-bottom:10px"><button class="btn sm ghost" data-act="learn.backLesson">‹ ${t('learn.tab.lesson')}</button><div class="grow center small bold muted">${t('learn.qOf', { i: Q.i + 1, n: Q.qs.length })}</div></div>
    <div class="progress" style="margin-bottom:14px"><i style="width:${(Q.i + (answered ? 1 : 0)) / Q.qs.length * 100}%"></i></div>
    <div class="lz-sec"><div class="lz-question">${lang() === 'both' && !same(q.q) ? `${esc(q.q.en)}<div class="lz-zh-inline">${esc(q.q.zh)}</div>` : esc(biText(q.q))}</div></div>
    <div class="col" style="gap:8px">${q.options.map((o, k) => {
      const cls = !answered ? '' : k === q.answer ? 'right' : k === picked ? 'wrong' : 'dim';
      return `<button class="quiz-opt ${cls}" data-act="learn.pick" data-k="${k}" ${answered ? 'disabled' : ''}><span class="qo-l">${'ABCD'[k] || k + 1}</span><span class="grow">${lang() === 'both' && !same(o) ? `${esc(o.en)}<small>${esc(o.zh)}</small>` : esc(biText(o))}</span>${answered && k === q.answer ? '✓' : answered && k === picked ? '✗' : ''}</button>`;
    }).join('')}</div>
    ${answered ? `<div class="lz-sec" style="margin-top:12px"><div class="bold" style="color:${picked === q.answer ? 'var(--green)' : 'var(--red)'}">${t(picked === q.answer ? 'learn.correct' : 'learn.wrong')}</div>${bi(q.why, 'small')}</div>
      <button class="btn primary block" style="margin:12px 0 30px" data-act="learn.next">${Q.i + 1 < Q.qs.length ? t('learn.next') : t('learn.seeResult')}</button>` : ''}`;
}
function finishQuiz(params) {
  const { p, u } = find(params);
  const Q = L.quiz;
  const right = Q.picked.filter((x, i) => x === Q.qs[i].answer).length, n = Q.qs.length;
  const pct = Math.round(right / n * 100);
  u.quiz = { last: pct, best: Math.max(pct, u.quiz?.best || 0), n: (u.quiz?.n || 0) + 1, at: Date.now() };
  Q.coins = 0;
  if (!u.quizCoined) { u.quizCoined = true; Q.coins = right; S().rewards.coins = (S().rewards.coins || 0) + right; }
  Q.done = true;
  // keep the attempt (questions, answers, explanations) for later review
  if (L.lesson) {
    (L.lesson.attempts ||= []).unshift({ id: uid(), at: Date.now(), score: pct, right, n, qs: Q.qs, picked: Q.picked });
    L.lesson.attempts = L.lesson.attempts.slice(0, 30);
    saveLesson(u);
  } else commit('study');
  if (pct >= 80) celebrate();
}

function setTab(tab) {
  L.tab = tab;
  const root = document.getElementById('learn-root');
  if (!root) return;
  root.dataset.tab = tab;
  root.querySelectorAll('.learn-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  if (tab === 'notes') L.ink?.redraw();
}

async function exportToNotes(params) {
  const { p, u, c } = find(params);
  if (!L.nb?.pages.some((pg) => pg.strokes.length)) return toast(t('ink.empty'), 'err');
  const blobs = await exportPages(L.nb);
  const ids = [];
  for (let i = 0; i < blobs.length; i++) ids.push(await putFile(new File([blobs[i]], `${u.title.slice(0, 40)}-${i + 1}.png`, { type: 'image/png' })));
  let note = u.noteId && S().notes.find((n) => n.id === u.noteId);
  const keyPts = (L.lesson?.keyPoints || []).map((k) => '• ' + biText(k)).join('\n');
  if (note) { (note.files || []).forEach((id) => delFile(id).catch(() => {})); Object.assign(note, { files: ids, updatedAt: Date.now() }); }
  else {
    note = { id: uid(), title: u.title, body: keyPts, course: c ? c.code || c.name : '', cat: 'lecture', files: ids, pinned: false, createdAt: Date.now(), updatedAt: Date.now() };
    S().notes.unshift(note); u.noteId = note.id;
  }
  commit('note'); toast(t('ink.saved'));
}

on({
  'learn.open': (el) => { closeSheet(); go('learn', { p: el.dataset.p, u: el.dataset.u, ...(el.dataset.s ? { s: el.dataset.s } : {}), ...(el.dataset.view ? { view: el.dataset.view } : {}) }); },
  'learn.back': (el) => go('studyplan', { course: el.dataset.c }),
  'learn.tab': (el) => { setTab(el.dataset.tab); if (el.dataset.tab === 'quiz' && !L.quiz && L.lesson) { if (L.lesson.attempts?.length) { L.history = true; paintLeft(currentParams()); } else startQuiz(currentParams(), L.lesson.quiz); } else if (el.dataset.tab === 'quiz' && !L.lesson) { setTab('lesson'); toast(t('learn.quizNeedLesson')); } },
  'learn.lang': (el) => { prefs().learnLang = el.dataset.l; commit('study'); paintLeft(currentParams()); },
  'learn.gen': () => generate(currentParams()),
  'learn.regen': () => generate(currentParams(), true),
  'learn.quiz': () => startQuiz(currentParams(), L.lesson?.quiz),
  'learn.pick': (el) => { const Q = L.quiz; if (!Q || Q.picked[Q.i] !== undefined) return; Q.picked[Q.i] = Number(el.dataset.k); tap(); paintLeft(currentParams()); },
  'learn.next': () => { const Q = L.quiz; if (Q.i + 1 < Q.qs.length) Q.i++; else finishQuiz(currentParams()); paintLeft(currentParams()); document.getElementById('learn-left')?.scrollTo?.(0, 0); window.scrollTo(0, 0); },
  'learn.backLesson': () => { L.quiz = null; L.history = false; setTab('lesson'); paintLeft(currentParams()); },
  'learn.history': () => { L.quiz = null; L.history = true; paintLeft(currentParams()); document.getElementById('learn-left')?.scrollTo?.(0, 0); },
  'learn.review': (el) => { const a = L.lesson?.attempts?.find((x) => x.id === el.dataset.id); if (!a) return; L.quiz = { qs: a.qs, picked: a.picked, i: 0, done: true, review: true, at: a.at }; paintLeft(currentParams()); document.getElementById('learn-left')?.scrollTo?.(0, 0); },
  'learn.reviewAll': () => { if (L.quiz) { L.quiz.review = true; paintLeft(currentParams()); } },
  'learn.retryWrong': () => { const Q = L.quiz; if (!Q) return; startQuiz(currentParams(), Q.qs.filter((q, i) => Q.picked[i] !== q.answer)); },
  'learn.practiceWrong': () => startQuiz(currentParams(), wrongBank()),
  'learn.newQuiz': async () => {
    const params = currentParams(); const { u, c } = find(params);
    const avoid = [...(L.lesson?.quiz || []), ...(L.quiz?.qs || [])].map((q) => q.q?.en).filter(Boolean).join('\n');
    L.quiz = { qs: [], i: 0, picked: [], loading: true }; paintLeft(params);
    try {
      const d = await aiLearn({ mode: 'quiz', course: c ? c.code || c.name : '', unit: { title: u.title, topics: u.topics }, context: lessonContext(L.lesson), avoid, n: 6 });
      startQuiz(params, d.quiz);
    } catch (e) { L.quiz = null; paintLeft(params); toast(t('err.' + (e.code || 'aiFailed')), 'err'); }
  },
  'learn.finish': () => {
    const params = currentParams(); const { p, u, s } = find(params);
    const sess = s && !s.done ? s : p.sessions.find((x) => x.unitId === u.id && !x.done && x.date <= dkey());
    if (sess) setSessionDone(p, sess.id, true);
    u.done = true; p.sessions = p.sessions.filter((x) => x.unitId !== u.id || x.done);
    commit('study'); reschedule(); celebrate(); toast(t('learn.unitDone'));
    L.quiz = null; paintLeft(params);
    if (sess) rateSheet(p, sess);
  },
  'learn.focus': () => {
    const params = currentParams(); const { p, u, s } = find(params);
    if (S().timer.running) return go('focus');
    if (S().timer.mode !== 'focus' && timer.isIdle()) timer.setMode('focus');
    if (s && timer.isIdle()) { S().settings.focus.focus = Math.max(5, Math.min(180, s.minutes)); S().timer.totalMs = S().settings.focus.focus * 60000; }
    timer.setTarget(s ? { type: 'study', id: s.id } : null, u.title);
    timer.start(); toast(t('learn.focusStarted')); tick();
  },
});
let lastParams = {};
const currentParams = () => lastParams;
