// "学习计划" — pick a course, add the book / slides, let AI split it into units,
// and spread the units over the free time before the exam.
import { store, commit } from '../store.js';
import { t, lang, fmtDate, fmtTime, weekdayShort, weekdayLong, relDay, fmtDuration } from '../i18n.js';
import { esc, uid, dkey, parseDate, daysBetween } from '../utils.js';
import { on, go, rerender, openSheet, closeSheet, sheetHead, toast, confirmDialog, formData, fieldError, field, input, select, toggle, empty, celebrate, tap, topSheet, $ } from '../ui.js';
import { courseColor } from '../data.js';
import { thumbsHTML, hydrateThumbs, addAttachments, attachCtx } from '../attach.js';
import { reschedule } from '../reminders.js';
import { status as cloudStatus } from '../cloud.js';
import * as timer from '../timer.js';
import { tidy, study, prefs, planFor, ensurePlan, courseOf, unitOf, examsForCourse, targetOf, progress, unitLeft, unitNeed, paceOf, setSessionDone, studyOn, buildSchedule, capacity, daysLeft, autoReplan, rateSession } from '../study.js';
import { aiOutline, readableFiles } from '../ai.js';

const S = () => store.state;
const courseName = (c) => (c ? c.name || c.code : '?');
const courseSub = (c) => (c && c.name && c.code ? c.code : '');
const sessTitle = (p, s) => (s.kind === 'review' ? t('study.review') : unitOf(p, s.unitId)?.title || t('study.unit')) + (s.parts > 1 ? ` (${s.part}/${s.parts})` : '');

function sessionRow(p, s, { showCourse = false, showDate = false } = {}) {
  const c = courseOf(p);
  const sub = [showDate ? `${fmtDate(s.date, { short: true })} ${weekdayShort(parseDate(s.date).getDay())}` : '', `${fmtTime(s.start)}–${fmtTime(s.end)}`, showCourse ? courseName(c) : ''].filter(Boolean).join(' · ');
  const past = !s.done && s.date < dkey();
  return `<div class="item ${s.done ? 'done' : ''}"><button class="check round ${s.done ? 'on' : ''}" data-act="study.sess" data-p="${p.id}" data-s="${s.id}">✓</button>
    <button class="grow sess-main" data-act="study.sessMenu" data-p="${p.id}" data-s="${s.id}"><div class="title ellipsis">${s.kind === 'review' ? '🔁 ' : ''}${esc(sessTitle(p, s))}</div><div class="sub ellipsis" ${past ? 'style="color:var(--red)"' : ''}>${esc(sub)}${past ? ' · ' + t('study.missed') : ''}</div></button>
    ${s.done || !s.unitId ? '' : `<button class="btn sm" data-act="learn.open" data-p="${p.id}" data-u="${s.unitId}" data-s="${s.id}" aria-label="${t('learn.go')}">📖</button>`}${s.done ? '' : `<button class="btn sm" data-act="study.focus" data-p="${p.id}" data-s="${s.id}" aria-label="${t('nav.focus')}">▶</button>`}</div>`;
}

// ---------------- list of courses ----------------
export function render() {
  const st = study();
  const today = studyOn(new Date());
  const courses = S().courses;
  const busyN = st.busy.length;
  const card = (c) => {
    const p = planFor(c.id);
    const tg = p && targetOf(p);
    const pr = p ? progress(p) : 0;
    const next = p?.sessions.find((s) => !s.done && s.date >= dkey());
    const sub = !p || !p.units.length ? t('study.notStarted') : [tg ? (tg.exam ? t('study.examOn', { d: fmtDate(tg.date, { short: true }) }) : t('study.untilOn', { d: fmtDate(tg.date, { short: true }) })) : t('study.noTarget'), next ? t('study.nextOn', { d: relDay(next.date), t: fmtTime(next.start) }) : ''].filter(Boolean).join(' · ');
    return `<button class="item" data-act="study.open" data-id="${c.id}"><span class="bar" style="background:${courseColor(c)}"></span><div class="grow"><div class="title ellipsis">${esc(courseName(c))}</div><div class="sub ellipsis">${esc(sub)}</div>
      ${p?.units.length ? `<div class="progress" style="margin-top:6px;height:6px"><i style="width:${pr * 100}%"></i></div>` : ''}</div><div class="right">${p?.units.length ? `<b>${Math.round(pr * 100)}%</b>` : '<span class="chev"></span>'}</div></button>`;
  };
  return `<div class="page">
    <div class="topbar"><button class="back" data-act="nav" data-to="me" aria-label="${t('nav.me')}">‹</button><h1>${t('study.title')}</h1><button class="icon-btn" data-act="study.prefs" aria-label="${t('common.settings')}">⚙️</button></div>
    <div class="card has-peek" style="margin-bottom:14px"><div class="small muted prose">${t('study.intro')}</div>
      <button class="btn block" style="margin-top:10px" data-act="study.busy">🚫 ${t('study.busyTitle')}${busyN ? ` · ${busyN}` : ''}</button></div>
    ${today.length ? `<div class="card" style="margin-bottom:14px"><div class="card-title">📖 ${t('study.today')}</div><div class="list">${today.map(({ p, s }) => sessionRow(p, s, { showCourse: true })).join('')}</div></div>` : ''}
    <div class="card"><div class="card-title">${t('study.pickCourse')}</div>
      ${courses.length ? `<div class="list">${courses.map(card).join('')}</div>` : empty(t('study.noCourses'))}</div>
  </div>`;
}

// ---------------- one course ----------------
export function renderPlan(params = {}) {
  const c = S().courses.find((x) => x.id === params.course);
  if (!c) return `<div class="page"><div class="topbar"><button class="back" data-act="nav" data-to="study">‹</button><h1>${t('study.title')}</h1></div>${empty(t('study.noCourses'))}</div>`;
  const p = planFor(c.id) || { id: '', units: [], files: [], sessions: [], examId: '', deadline: '' };
  const exams = examsForCourse(c.id).filter((e) => e.date >= dkey());
  const tg = p.id ? targetOf(p) : null;
  const pr = progress(p);
  const totalMin = p.units.reduce((n, u) => n + unitNeed(p, u), 0);
  const pace = paceOf(p);
  const leftMin = p.units.reduce((n, u) => n + unitLeft(p, u), 0);
  const upcoming = p.sessions.filter((s) => !s.done && s.date >= dkey());
  const missed = p.sessions.filter((s) => !s.done && s.date < dkey()).length;
  const doneS = p.sessions.filter((s) => s.done);
  const byDate = {};
  for (const s of upcoming) (byDate[s.date] ||= []).push(s);
  const examOpts = [{ value: '', label: t('study.customDate') }, ...exams.map((e) => ({ value: e.id, label: `${t('exam.exam')} · ${fmtDate(e.date, { short: true })}${e.title ? ' · ' + e.title : ''}` }))];
  const selExam = p.examId && exams.some((e) => e.id === p.examId) ? p.examId : '';
  const cap = tg ? capacity(p) : 0;
  const aiReady = !!cloudStatus.user;

  return `<div class="page">
    <div class="topbar"><button class="back" data-act="nav" data-to="study" aria-label="${t('study.title')}">‹</button><h1 class="ellipsis">${esc(courseName(c))}</h1></div>
    <div class="card" style="background:${courseColor(c)};color:#fff;border:0;margin-bottom:14px">
      <div class="bold" style="font-size:1.2rem">${esc(courseName(c))}</div>${courseSub(c) ? `<div class="small">${esc(courseSub(c))}</div>` : ''}
      <div class="small" style="margin-top:6px">${tg ? `${tg.exam ? '📝 ' + t('study.examOn', { d: `${fmtDate(tg.date, { short: true })} ${weekdayShort(parseDate(tg.date).getDay())}` }) : '🏁 ' + t('study.untilOn', { d: `${fmtDate(tg.date, { short: true })} ${weekdayShort(parseDate(tg.date).getDay())}` })} · ${t('study.daysLeft', { n: Math.max(0, daysLeft(p)) })}` : t('study.setTargetFirst')}</div>
      ${p.units.length ? `<div class="progress" style="margin-top:10px;background:rgba(255,255,255,.35)"><i style="width:${pr * 100}%;background:#fff"></i></div><div class="tiny" style="margin-top:4px">${t('study.progressLine', { p: Math.round(pr * 100), left: fmtDuration(leftMin), total: fmtDuration(totalMin) })}</div>` : ''}
      ${p.units.length && Math.abs(pace - 1) >= 0.05 ? `<div class="tiny" style="margin-top:2px">⚡ ${pace < 1 ? t('study.paceFast', { n: Math.round((1 - pace) * 100) }) : t('study.paceSlow', { n: Math.round((pace - 1) * 100) })}</div>` : ''}
    </div>

    <div class="card" style="margin-bottom:14px"><div class="card-title">🎯 ${t('study.step1')}</div>
      ${field(t('study.target'), select('examId', examOpts, selExam, 'data-study="exam"'))}
      ${!selExam ? field(t('study.targetDate'), input('deadline', p.deadline || '', `type="date" min="${dkey()}" data-study="deadline"`)) : ''}
      ${!exams.length ? `<div class="tiny muted">${t('study.noExamHint')}</div>` : ''}
    </div>

    <div class="card" style="margin-bottom:14px"><div class="card-title">📚 ${t('study.step2')}</div>
      <div class="small muted" style="margin-bottom:8px">${t('study.filesHint')}</div>
      <div id="st-files">${p.files.length ? thumbsHTML(p.files, { removable: true }) : `<div class="small muted">${t('file.none')}</div>`}</div>
      <div class="row wrap" style="margin-top:10px"><button class="btn sm" data-act="study.add" data-src="camera" data-c="${c.id}">📷 ${t('file.camera')}</button><button class="btn sm" data-act="study.add" data-src="image" data-c="${c.id}">🖼️ ${t('file.photo')}</button><button class="btn sm" data-act="study.add" data-src="any" data-c="${c.id}">📎 ${t('file.file')}</button></div>
      <button class="btn block primary" style="margin-top:12px" data-act="study.ai" data-c="${c.id}" ${p.files.length ? '' : 'disabled'}>✨ ${t('study.aiBtn')}</button>
      <div class="tiny muted" style="margin-top:6px">${aiReady ? t('study.aiNote') : t('study.aiNeedLogin')}</div>
    </div>

    <div class="card" style="margin-bottom:14px"><div class="card-title"><span class="grow">🧩 ${t('study.step3')}</span>${p.units.length ? `<span class="small muted">${p.units.filter((u) => u.done).length}/${p.units.length}</span>` : ''}</div>
      ${p.units.length ? `<div class="list">${p.units.map((u, i) => `<div class="item ${u.done ? 'done' : ''}"><button class="check ${u.done ? 'on' : ''}" data-act="study.unitDone" data-c="${c.id}" data-u="${u.id}">✓</button>
        <button class="grow" style="text-align:left;background:none;border:0;color:inherit;font:inherit;padding:0;min-width:0" data-act="study.unitEdit" data-c="${c.id}" data-u="${u.id}"><div class="title ellipsis">${i + 1}. ${esc(u.title)}</div><div class="sub ellipsis">${u.quiz ? `📝 ${u.quiz.best}% · ` : ''}${esc([unitNeed(p, u) !== (u.minutes || 0) ? t('study.aboutMinAdj', { t: fmtDuration(unitNeed(p, u)), e: fmtDuration(u.minutes || 0) }) : t('study.aboutMin', { t: fmtDuration(u.minutes || 0) }), u.pages ? 'p. ' + u.pages : '', (u.topics || []).join('、')].filter(Boolean).join(' · '))}</div></button><button class="btn sm" data-act="learn.open" data-p="${p.id}" data-u="${u.id}">📖 ${t('learn.go')}</button></div>`).join('')}</div>` : `<div class="small muted">${t('study.noUnits')}</div>`}
      <form class="row" style="margin-top:10px" data-unitform="${c.id}"><input class="input grow" name="title" placeholder="${esc(t('study.unitPh'))}"><input class="input" name="minutes" type="number" min="10" max="600" step="5" value="60" style="width:78px" aria-label="${esc(t('study.minutes'))}"><button class="btn primary">＋</button></form>
      <div class="tiny muted" style="margin-top:4px">${t('study.unitFormHint')}</div>
    </div>

    ${p.units.some((u) => u.quiz) ? `<div class="card" style="margin-bottom:14px"><div class="card-title">📚 ${t('study.quizReview')}</div><div class="small muted" style="margin-bottom:8px">${t('study.quizReviewSub')}</div>
      <div class="list">${p.units.filter((u) => u.quiz).map((u) => `<button class="item" data-act="learn.open" data-p="${p.id}" data-u="${u.id}" data-view="history"><div class="grow"><div class="title ellipsis">${esc(u.title)}</div><div class="sub">${t('learn.lastScore', { s: u.quiz.last, b: u.quiz.best, n: u.quiz.n })}</div></div><b style="color:${u.quiz.best >= 80 ? 'var(--green)' : u.quiz.best >= 60 ? 'var(--primary-ink)' : 'var(--red)'}">${u.quiz.best}%</b></button>`).join('')}</div></div>` : ''}
    <div class="card" style="margin-bottom:14px"><div class="card-title">🗓️ ${t('study.step4')}</div>
      ${tg && p.units.length ? `<div class="small muted" style="margin-bottom:8px">${t('study.capLine', { need: fmtDuration(leftMin), free: fmtDuration(cap) })}${leftMin > cap ? ` <b style="color:var(--red)">${t('study.capShort')}</b>` : ''}</div>` : ''}
      <button class="btn block primary" data-act="study.build" data-c="${c.id}" ${tg && p.units.length ? '' : 'disabled'}>${p.sessions.length ? '🔄 ' + t('study.rebuild') : '✨ ' + t('study.build')}</button>
      <div class="tiny muted" style="margin-top:6px">${t('study.buildHint')} <button class="link" style="color:var(--primary-ink);font-weight:800" data-act="study.prefs">${t('study.prefsLink')}</button> · <button class="link" style="color:var(--primary-ink);font-weight:800" data-act="study.busy">${t('study.busyLink')}</button></div>
      ${missed ? `<div class="badge red" style="margin-top:10px">${t('study.missedN', { n: missed })}</div>` : ''}
      ${upcoming.length || missed ? `<div class="row" style="margin-top:10px;justify-content:space-between"><span class="tiny muted">${t('study.tapToEdit')}</span><button class="btn sm ghost" style="color:var(--red)" data-act="study.clearSched" data-c="${c.id}">🗑️ ${t('study.clearSched')}</button></div>` : ''}
      ${Object.keys(byDate).length ? `<div style="margin-top:12px">${Object.entries(byDate).map(([d, list]) => `<div class="small bold muted" style="margin:10px 2px 6px">${esc(relDay(d))} · ${fmtDate(d, { short: true })} ${weekdayLong(parseDate(d).getDay())}</div><div class="list">${list.map((s) => sessionRow(p, s)).join('')}</div>`).join('')}</div>` : p.sessions.length && !upcoming.length && p.units.every((u) => u.done) ? `<div class="badge green" style="margin-top:10px">🎉 ${t('study.allDone')}</div>` : ''}
      ${doneS.length ? `<details style="margin-top:12px"><summary class="small muted bold">${t('study.doneN', { n: doneS.length })}</summary><div class="list" style="margin-top:6px">${doneS.slice().reverse().map((s) => sessionRow(p, s, { showDate: true })).join('')}</div></details>` : ''}
    </div>
    ${p.id ? `<button class="btn block danger ghost" data-act="study.reset" data-c="${c.id}">${t('study.reset')}</button>` : ''}
  </div>`;
}

export function mountPlan(root, params = {}) {
  const c = S().courses.find((x) => x.id === params.course);
  if (!c) return;
  const p = planFor(c.id);
  hydrateThumbs(root);
  if (p) {
    attachCtx.ids = p.files; attachCtx.added = [];
    attachCtx.refresh = () => { commit('study'); rerender(); };
  }
  root.querySelectorAll('[data-study]').forEach((el) => el.addEventListener('change', () => {
    const pl = ensurePlan(c.id);
    if (el.dataset.study === 'exam') { pl.examId = el.value; if (el.value) pl.deadline = ''; }
    else pl.deadline = el.value;
    commit('study'); rerender();
  }));
  root.querySelector('[data-unitform]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = e.target.title.value.trim();
    if (!title) return;
    const pl = ensurePlan(c.id);
    pl.units.push({ id: uid(), title, minutes: Math.max(10, Math.min(600, Number(e.target.minutes.value) || 60)), pages: '', topics: [], done: false });
    commit('study'); rerender();
    setTimeout(() => $('[data-unitform] [name=title]')?.focus(), 50);
  });
}
export function unmountPlan() { attachCtx.ids = null; attachCtx.refresh = null; }

// ---------------- sheets ----------------
function prefsSheet() {
  const P = prefs();
  const opt = (list, unit) => list.map((m) => ({ value: m, label: unit(m) }));
  const el = openSheet(`${sheetHead(t('study.prefsTitle'))}<form novalidate>
    <div class="field-row">${field(t('study.from'), input('from', P.from, 'type="time"'))}${field(t('study.to'), input('to', P.to, 'type="time"'))}</div>
    <div class="field-row">${field(t('study.maxDay'), select('maxDay', opt([60, 90, 120, 150, 180, 240, 300, 360], (m) => fmtDuration(m)), P.maxDay))}${field(t('study.block'), select('block', opt([30, 45, 60, 90, 120], (m) => fmtDuration(m)), P.block))}</div>
    <div class="field-row">${field(t('study.gap'), select('gap', opt([0, 10, 15, 30], (m) => (m ? fmtDuration(m) : t('study.noGap'))), P.gap))}${field(t('study.when'), select('when', [{ value: 'early', label: t('study.whenEarly') }, { value: 'late', label: t('study.whenLate') }], P.when))}</div>
    <div class="field"><label>${t('study.rest')}</label><div class="daypick">${[1, 2, 3, 4, 5, 6, 0].map((w) => `<button type="button" data-day="${w}" class="${(P.rest || []).includes(w) ? 'on' : ''}">${weekdayShort(w)}</button>`).join('')}</div></div>
    <div class="set-group"><div class="set-row"><span class="label">${t('study.remind')}<small>${t('study.remindSub')}</small></span>${toggle('name="remind"', P.remind)}</div></div>
    <div class="sheet-actions"><button class="btn primary">${t('common.save')}</button></div></form>`);
  el.querySelector('.daypick').addEventListener('click', (e) => { const b = e.target.closest('[data-day]'); if (b) b.classList.toggle('on'); });
  el.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = formData(e.target);
    if (!v.from || !v.to || v.to <= v.from) return fieldError(e.target, 'to', t('study.badWindow'));
    Object.assign(prefs(), { from: v.from, to: v.to, maxDay: Number(v.maxDay), block: Number(v.block), gap: Number(v.gap), when: v.when, remind: !!v.remind, rest: [...el.querySelectorAll('.daypick .on')].map((b) => +b.dataset.day) });
    commit('study'); reschedule(); closeSheet(); toast(t('study.prefsSaved')); rerender();
    if (study().plans.some((p) => p.sessions.some((s) => !s.done))) confirmDialog(t('study.replanAllMsg'), { ok: t('study.rebuild') }).then((ok) => { if (!ok) return; for (const p of study().plans) if (targetOf(p) && p.sessions.some((s) => !s.done)) buildSchedule(p); commit('study'); reschedule(); rerender(); toast(t('study.replannedAll')); });
  });
}

function busySheet() {
  const list = study().busy;
  const row = (b) => `<button class="item" data-act="study.busyEdit" data-id="${b.id}"><span>🚫</span><div class="grow"><div class="title ellipsis">${esc(b.title || t('study.busy'))}</div><div class="sub">${b.date ? fmtDate(b.date, { short: true }) + ' ' + weekdayShort(parseDate(b.date).getDay()) : (b.days || []).map(weekdayShort).join('/')} · ${fmtTime(b.start)}–${fmtTime(b.end)}</div></div><span class="chev"></span></button>`;
  const weekly = list.filter((b) => !b.date), once = list.filter((b) => b.date && b.date >= dkey());
  openSheet(`${sheetHead(t('study.busyTitle'))}
    <p class="small muted" style="margin-top:0">${t('study.busyIntro')}</p>
    ${weekly.length ? `<div class="small bold muted" style="margin:8px 2px">${t('study.busyWeekly')}</div><div class="list">${weekly.map(row).join('')}</div>` : ''}
    ${once.length ? `<div class="small bold muted" style="margin:12px 2px 8px">${t('study.busyOnce')}</div><div class="list">${once.map(row).join('')}</div>` : ''}
    ${!weekly.length && !once.length ? `<div class="empty-mini">${t('study.busyNone')}</div>` : ''}
    <div class="sheet-actions"><button class="btn primary" data-act="study.busyEdit">＋ ${t('study.busyAdd')}</button></div>`);
}
function busyForm(b) {
  const isNew = !b;
  b = b || { title: '', days: [], start: '18:00', end: '20:00', date: '' };
  const once = !!b.date;
  const el = openSheet(`${sheetHead(isNew ? t('study.busyAdd') : t('study.busyEditT'))}<form novalidate>
    ${field(t('study.busyName'), input('title', b.title, `placeholder="${esc(t('study.busyPh'))}"`))}
    <div class="seg" style="margin-bottom:12px"><button type="button" class="${once ? '' : 'on'}" data-kind="weekly">${t('study.busyWeekly')}</button><button type="button" class="${once ? 'on' : ''}" data-kind="once">${t('study.busyOnce')}</button></div>
    <div data-w ${once ? 'hidden' : ''}><div class="daypick" style="margin-bottom:12px">${[1, 2, 3, 4, 5, 6, 0].map((w) => `<button type="button" data-day="${w}" class="${(b.days || []).includes(w) ? 'on' : ''}">${weekdayShort(w)}</button>`).join('')}</div></div>
    <div data-o ${once ? '' : 'hidden'}>${field(t('study.busyDate'), input('date', b.date || dkey(), 'type="date"'))}</div>
    <div class="field-row">${field(t('study.from'), input('start', b.start, 'type="time"'))}${field(t('study.to'), input('end', b.end, 'type="time"'))}</div>
    <div class="sheet-actions">${isNew ? '' : `<button type="button" class="btn danger" data-del="1">${t('common.delete')}</button>`}<button class="btn primary">${t('common.save')}</button></div></form>`);
  let kind = once ? 'once' : 'weekly';
  el.querySelectorAll('[data-kind]').forEach((x) => x.addEventListener('click', () => {
    kind = x.dataset.kind;
    el.querySelectorAll('[data-kind]').forEach((y) => y.classList.toggle('on', y === x));
    el.querySelector('[data-w]').hidden = kind !== 'weekly'; el.querySelector('[data-o]').hidden = kind !== 'once';
  }));
  el.querySelector('.daypick').addEventListener('click', (e) => { const d = e.target.closest('[data-day]'); if (d) d.classList.toggle('on'); });
  el.querySelector('[data-del]')?.addEventListener('click', () => {
    study().busy = study().busy.filter((x) => x.id !== b.id); commit('study'); closeSheet(); closeSheet(); busySheet(); rerender();
  });
  el.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = formData(e.target);
    const days = [...el.querySelectorAll('.daypick .on')].map((x) => +x.dataset.day);
    if (!v.start || !v.end || v.end <= v.start) return fieldError(e.target, 'end', t('study.badWindow'));
    if (kind === 'weekly' && !days.length) return toast(t('study.busyNeedDay'), 'err');
    const rec = { id: b.id || uid(), title: v.title.trim(), start: v.start, end: v.end, days: kind === 'weekly' ? days : [], date: kind === 'once' ? v.date : '' };
    if (isNew) study().busy.push(rec); else Object.assign(study().busy.find((x) => x.id === b.id), rec);
    commit('study'); closeSheet(); closeSheet(); busySheet(); rerender();
    toast(t('study.busySaved'));
    runAutoReplan(); // sessions that now clash with this busy time move automatically
  });
}

function unitForm(c, u) {
  const p = planFor(c.id);
  const el = openSheet(`${sheetHead(t('study.unitEdit'))}<form novalidate>
    ${field(t('study.unitTitle'), input('title', u.title))}
    <div class="field-row">${field(t('study.minutes'), input('minutes', u.minutes, 'type="number" min="10" max="600" step="5"'))}${field(t('study.pages'), input('pages', u.pages || '', 'placeholder="12-30"'))}</div>
    ${field(t('study.topics'), input('topics', (u.topics || []).join('、')))}
    <div class="row" style="gap:8px;margin-bottom:8px"><button type="button" class="btn sm" data-mv="-1">↑ ${t('study.moveUp')}</button><button type="button" class="btn sm" data-mv="1">↓ ${t('study.moveDown')}</button></div>
    <div class="sheet-actions"><button type="button" class="btn danger" data-del="1">${t('common.delete')}</button><button class="btn primary">${t('common.save')}</button></div></form>`);
  el.querySelectorAll('[data-mv]').forEach((b) => b.addEventListener('click', () => {
    const i = p.units.indexOf(u), j = i + Number(b.dataset.mv);
    if (j < 0 || j >= p.units.length) return;
    [p.units[i], p.units[j]] = [p.units[j], p.units[i]];
    commit('study'); rerender(); toast(t('study.moved'));
  }));
  el.querySelector('[data-del]').addEventListener('click', async () => {
    if (!(await confirmDialog(t('study.unitDelMsg'), { danger: true, ok: t('common.delete') }))) return;
    p.units = p.units.filter((x) => x !== u);
    tidy(p);
    commit('study'); reschedule(); closeSheet(); rerender();
  });
  el.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = formData(e.target);
    if (!v.title.trim()) return fieldError(e.target, 'title', t('err.required'));
    Object.assign(u, { title: v.title.trim(), minutes: Math.max(10, Math.min(600, Number(v.minutes) || 60)), pages: v.pages.trim(), topics: v.topics.split(/[、,，;；]/).map((x) => x.trim()).filter(Boolean) });
    commit('study'); closeSheet(); rerender();
  });
}

async function runAI(c) {
  const p = ensurePlan(c.id);
  if (!cloudStatus.user) return toast(t('study.aiNeedLogin'), 'err');
  const readable = await readableFiles(p.files);
  if (!readable.length) return toast(t('err.aiNoFiles'), 'err');
  const wait = openSheet(`<div class="center" style="padding:18px 6px"><div class="spinner" style="margin:0 auto 14px"></div><div class="bold">${t('study.aiWorking')}</div><div class="small muted" style="margin-top:6px">${t('study.aiWorkingSub', { n: readable.length })}</div></div>`, { center: true, cls: 'dialog' });
  let res;
  try {
    res = await aiOutline({ fileIds: p.files, course: [c.code, c.name].filter(Boolean).join(' '), lang: lang() });
  } catch (e) {
    if (topSheet() === wait) closeSheet();
    return toast(t('err.' + (e.code || 'aiFailed')), 'err');
  }
  if (topSheet() === wait) closeSheet();
  if (!res.units.length) return toast(t('err.aiFailed'), 'err');
  const total = res.units.reduce((n, u) => n + u.minutes, 0);
  const el = openSheet(`${sheetHead(t('study.aiResult'))}
    <p class="small muted" style="margin-top:0">${t('study.aiResultSub', { n: res.units.length, t: fmtDuration(total) })}${res.skipped ? ' ' + t('study.aiSkipped', { n: res.skipped }) : ''}</p>
    ${res.title ? `<div class="badge" style="margin-bottom:10px">📘 ${esc(res.title)}</div>` : ''}
    <div class="list">${res.units.map((u, i) => `<label class="item" style="cursor:pointer"><input type="checkbox" checked data-i="${i}" style="width:20px;height:20px;accent-color:var(--primary)"><div class="grow"><div class="title">${esc(u.title)}</div><div class="sub">${esc([t('study.aboutMin', { t: fmtDuration(u.minutes) }), u.pages ? 'p. ' + u.pages : '', u.topics.join('、')].filter(Boolean).join(' · '))}</div></div></label>`).join('')}</div>
    <p class="tiny muted">${t('study.aiCheck')}</p>
    <div class="sheet-actions">${p.units.length ? `<button class="btn" data-mode="add">${t('study.aiAppend')}</button>` : ''}<button class="btn primary" data-mode="replace">${p.units.length ? t('study.aiReplace') : t('study.aiUse')}</button></div>`);
  el.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    const picked = [...el.querySelectorAll('input[data-i]:checked')].map((x) => res.units[+x.dataset.i]);
    const units = picked.map((u) => ({ id: uid(), title: u.title, minutes: u.minutes, pages: u.pages, topics: u.topics, done: false }));
    if (b.dataset.mode === 'replace') { p.units = units; p.sessions = p.sessions.filter((s) => s.done && !s.unitId); }
    else p.units.push(...units);
    commit('study'); closeSheet(); celebrate(); toast(t('study.aiAdded', { n: units.length })); rerender();
  }));
}

async function build(c) {
  const p = ensurePlan(c.id);
  if (p.sessions.some((s) => !s.done) && !(await confirmDialog(t('study.rebuildMsg')))) return;
  const r = buildSchedule(p);
  if (r.error) return toast(t('study.err.' + r.error), 'err');
  delete p.noAutoFill;
  commit('study'); reschedule(); rerender();
  if (r.unplacedMin > 0) {
    openSheet(`${sheetHead(t('study.notEnoughTitle'))}<p>${t('study.notEnoughBody', { n: r.placed, t: fmtDuration(r.unplacedMin) })}</p><ul class="small muted prose"><li>${t('study.tip1')}</li><li>${t('study.tip2')}</li><li>${t('study.tip3')}</li></ul>
      <div class="sheet-actions"><button class="btn" data-act="sheet.close">${t('common.ok')}</button><button class="btn primary" data-act="study.prefs">⚙️ ${t('study.prefsLink')}</button></div>`);
  } else { celebrate(); toast(t('study.built', { n: r.placed })); }
}

export function rateSheet(p, s) {
  openSheet(`<div class="center"><div style="font-size:2.4rem">📖</div><h3 style="margin:6px 0">${t('study.rateTitle')}</h3>
    <p class="small muted" style="margin:0 0 14px">${esc(sessTitle(p, s))}</p>
    <div class="col" style="gap:8px"><button class="btn block" data-act="study.rate" data-p="${p.id}" data-s="${s.id}" data-r="fast">😄 ${t('study.rateFast')}</button>
    <button class="btn block primary" data-act="study.rate" data-p="${p.id}" data-s="${s.id}" data-r="ok">🙂 ${t('study.rateOk')}</button>
    <button class="btn block" data-act="study.rate" data-p="${p.id}" data-s="${s.id}" data-r="slow">😵 ${t('study.rateSlow')}</button>
    <button class="btn ghost sm" data-act="sheet.close">${t('study.rateSkip')}</button></div>
    <p class="tiny muted" style="margin-top:10px">${t('study.rateHint')}</p></div>`, { center: true, cls: 'dialog' });
}
/** Re-plan whatever needs it (missed sessions, clashes) and tell the user once. */
export function runAutoReplan({ quiet = false } = {}) {
  const ch = autoReplan().filter((x) => x.why !== 'tidy' || !quiet);
  if (!ch.length) return;
  commit('study'); reschedule();
  const moved = ch.filter((x) => x.why !== 'tidy');
  if (moved.length && !quiet) toast(t('study.autoReplanned', { c: moved.map((x) => courseName(courseOf(x.p))).join('、') }));
  rerender();
}

function startFocus(p, s) {
  if (S().timer.running) { go('focus'); return toast(t('study.timerBusy')); }
  if (S().timer.mode !== 'focus' && timer.isIdle()) timer.setMode('focus');
  if (timer.isIdle()) { S().settings.focus.focus = Math.max(5, Math.min(180, s.minutes)); S().timer.totalMs = S().settings.focus.focus * 60000; }
  timer.setTarget({ type: 'study', id: s.id }, sessTitle(p, s));
  closeSheet(); go('focus');
}

on({
  'study.open': (el) => go('studyplan', { course: el.dataset.id }),
  'study.from': (el) => {
    // from a course / exam sheet: open its study plan, linking the exam if it has none yet
    if (el.dataset.exam) { const p = ensurePlan(el.dataset.id); if (!p.examId && !p.deadline) { p.examId = el.dataset.exam; commit('study'); } }
    while (closeSheet());
    go('studyplan', { course: el.dataset.id });
  },
  'study.prefs': () => { closeSheet(); prefsSheet(); },
  'study.busy': () => busySheet(),
  'study.busyEdit': (el) => busyForm(el.dataset.id ? study().busy.find((x) => x.id === el.dataset.id) : null),
  'study.add': async (el) => {
    const ids = await addAttachments(el.dataset.src);
    if (!ids.length) return;
    const p = ensurePlan(el.dataset.c);
    p.files.push(...ids);
    commit('study'); rerender();
  },
  'study.ai': (el) => { const c = S().courses.find((x) => x.id === el.dataset.c); if (c) runAI(c); },
  'study.build': (el) => { const c = S().courses.find((x) => x.id === el.dataset.c); if (c) build(c); },
  'study.unitEdit': (el) => { const c = S().courses.find((x) => x.id === el.dataset.c); const u = c && unitOf(planFor(c.id), el.dataset.u); if (u) unitForm(c, u); },
  'study.unitDone': (el) => {
    const p = planFor(el.dataset.c); const u = p && unitOf(p, el.dataset.u); if (!u) return;
    u.done = !u.done;
    if (u.done) { const r = el.getBoundingClientRect(); celebrate(r.left + 12, r.top, 4); tap(); p.sessions = p.sessions.filter((s) => s.unitId !== u.id || s.done); }
    commit('study'); reschedule(); rerender();
  },
  'study.sess': (el) => {
    const p = study().plans.find((x) => x.id === el.dataset.p); if (!p) return;
    const s = p.sessions.find((x) => x.id === el.dataset.s); if (!s) return;
    setSessionDone(p, s.id, !s.done);
    if (s.done) {
      const r = el.getBoundingClientRect(); celebrate(r.left + 12, r.top, 4); tap();
      if (!s.coined) { s.coined = true; S().rewards.coins = (S().rewards.coins || 0) + 5; toast('+5 🪙'); }
    }
    commit('study'); reschedule(); rerender();
    if (s.done && s.kind !== 'review') rateSheet(p, s);
  },
  'study.rate': (el) => {
    const p = study().plans.find((x) => x.id === el.dataset.p); if (!p) return;
    const before = p.sessions.filter((x) => !x.done).length;
    rateSession(p, el.dataset.s, el.dataset.r);
    commit('study'); reschedule(); closeSheet(); rerender();
    const after = p.sessions.filter((x) => !x.done).length;
    toast(el.dataset.r === 'ok' ? t('study.rateThanks') : after > before ? t('study.rateMore', { n: after - before }) : after < before ? t('study.rateLess', { n: before - after }) : t('study.rateAdjusted'));
  },
  'study.sessMenu': (el) => {
    const p = study().plans.find((x) => x.id === el.dataset.p); const s = p?.sessions.find((x) => x.id === el.dataset.s); if (!s) return;
    const sh = openSheet(`${sheetHead(sessTitle(p, s))}<form novalidate>
      <div class="field-row">${field(t('study.sessDate'), input('date', s.date, 'type="date"'))}${field(t('study.from'), input('start', s.start, 'type="time"'))}</div>
      ${field(t('study.minutes'), input('minutes', s.minutes, 'type="number" min="10" max="300" step="5"'))}
      <div class="sheet-actions"><button type="button" class="btn danger" data-del="1">🗑️ ${t('study.sessDelete')}</button><button class="btn primary">${t('common.save')}</button></div></form>`);
    sh.querySelector('[data-del]').addEventListener('click', () => {
      p.sessions = p.sessions.filter((x) => x.id !== s.id);
      p.noAutoFill = true; // don't immediately put a deleted session back
      commit('study'); reschedule(); closeSheet(); rerender(); toast(t('study.sessDeleted'));
    });
    sh.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = formData(e.target);
      if (!v.date || !v.start) return;
      const m = Math.max(10, Math.min(300, Number(v.minutes) || s.minutes));
      const [h, mi] = v.start.split(':').map(Number), end = h * 60 + mi + m;
      Object.assign(s, { date: v.date, start: v.start, end: `${String(Math.floor(end / 60) % 24).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`, minutes: m, moved: true });
      p.sessions.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
      commit('study'); reschedule(); closeSheet(); rerender(); toast(t('study.sessMoved'));
    });
  },
  'study.clearSched': async (el) => {
    const p = planFor(el.dataset.c); if (!p) return;
    if (!(await confirmDialog(t('study.clearSchedMsg'), { danger: true, ok: t('study.clearSched') }))) return;
    p.sessions = p.sessions.filter((s) => s.done);
    p.noAutoFill = true;
    commit('study'); reschedule(); rerender(); toast(t('study.schedCleared'));
  },
  'study.focus': (el) => { const p = study().plans.find((x) => x.id === el.dataset.p); const s = p?.sessions.find((x) => x.id === el.dataset.s); if (s) startFocus(p, s); },
  'study.reset': async (el) => {
    if (!(await confirmDialog(t('study.resetMsg'), { danger: true, ok: t('study.reset') }))) return;
    study().plans = study().plans.filter((p) => p.courseId !== el.dataset.c);
    commit('study'); reschedule(); rerender();
  },
});
