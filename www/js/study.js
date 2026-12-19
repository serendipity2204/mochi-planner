// Study plans: split a course's material into units and schedule them into the user's free time
// (avoiding classes, exams, busy times and other study plans) before the exam / target date.
import { store } from './store.js';
import { uid, dkey, addDays, startOfDay, parseDate, toMin, fromMin, daysBetween } from './utils.js';
import { classesOn, courseByKey } from './data.js';

const S = () => store.state;
export const DEFAULT_PREFS = { from: '08:00', to: '23:00', maxDay: 180, block: 60, gap: 15, rest: [], when: 'early', remind: true };

export function study() {
  const st = S();
  if (!st.study) st.study = { plans: [], busy: [], prefs: { ...DEFAULT_PREFS } };
  st.study.plans ||= []; st.study.busy ||= [];
  st.study.prefs = { ...DEFAULT_PREFS, ...(st.study.prefs || {}) };
  return st.study;
}
export const prefs = () => study().prefs;
export const planFor = (courseId) => study().plans.find((p) => p.courseId === courseId);
export function ensurePlan(courseId) {
  let p = planFor(courseId);
  if (!p) { p = { id: uid(), courseId, examId: '', deadline: '', units: [], files: [], sessions: [], createdAt: Date.now() }; study().plans.push(p); }
  return p;
}
export const courseOf = (p) => S().courses.find((c) => c.id === p.courseId);
export const unitOf = (p, id) => p.units.find((u) => u.id === id);

/** Exams that belong to this course (matched by code or name). */
export function examsForCourse(courseId) {
  return S().exams.filter((e) => courseByKey(e.course)?.id === courseId).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
}
/** The plan's finish line: the exam day (study until the day before) or a date the user picked. */
export function targetOf(p) {
  const e = p.examId && S().exams.find((x) => x.id === p.examId);
  if (e?.date) return { date: e.date, exam: e, lastDay: addDays(parseDate(e.date), -1) };
  if (p.deadline) return { date: p.deadline, exam: null, lastDay: parseDate(p.deadline) };
  return null;
}

// ---------- progress ----------
const doneMin = (p, unitId) => p.sessions.filter((s) => s.done && s.unitId === unitId).reduce((n, s) => n + s.minutes, 0);
export const unitLeft = (p, u) => (u.done ? 0 : Math.max(0, (u.minutes || 0) - doneMin(p, u.id)));
export function progress(p) {
  const total = p.units.reduce((n, u) => n + (u.minutes || 0), 0);
  if (!total) return 0;
  return Math.min(1, p.units.reduce((n, u) => n + ((u.minutes || 0) - unitLeft(p, u)), 0) / total);
}
export function setSessionDone(p, sid, done) {
  const s = p.sessions.find((x) => x.id === sid);
  if (!s) return;
  s.done = done; s.doneAt = done ? Date.now() : null;
  if (s.unitId) {
    const u = unitOf(p, s.unitId);
    if (u) {
      const parts = p.sessions.filter((x) => x.unitId === u.id);
      u.done = parts.length > 0 && parts.every((x) => x.done) && doneMin(p, u.id) >= (u.minutes || 0) - 5;
    }
  }
}
/** All study sessions on a day, from every plan. */
export function studyOn(date) {
  const k = dkey(date);
  return study().plans.flatMap((p) => p.sessions.filter((s) => s.date === k).map((s) => ({ s, p, u: s.unitId ? unitOf(p, s.unitId) : null })))
    .sort((a, b) => toMin(a.s.start) - toMin(b.s.start));
}
export function findSession(sid) {
  for (const p of study().plans) { const s = p.sessions.find((x) => x.id === sid); if (s) return { p, s, u: s.unitId ? unitOf(p, s.unitId) : null }; }
  return null;
}

// ---------- free time ----------
const merge = (list) => {
  const a = list.filter(([x, y]) => y > x).sort((p, q) => p[0] - q[0]);
  const out = [];
  for (const iv of a) { const l = out[out.length - 1]; if (l && iv[0] <= l[1]) l[1] = Math.max(l[1], iv[1]); else out.push([...iv]); }
  return out;
};
/** Busy minutes-of-day on a date. `skipPlan` = the plan being (re)scheduled, so its own old sessions don't block. */
export function busyOn(date, skipPlan = null) {
  const k = dkey(date), wd = date.getDay(), out = [];
  for (const c of classesOn(date)) out.push([toMin(c.start) - 10, toMin(c.end) + 10]);
  for (const e of S().exams) if (e.date === k) { const m = toMin(e.time || '09:00'); out.push([m - 60, m + 180]); }
  for (const b of study().busy) {
    if (b.date ? b.date === k : (b.days || []).includes(wd)) out.push([toMin(b.start), toMin(b.end) || 24 * 60]);
  }
  for (const p of study().plans) {
    if (p === skipPlan) continue;
    for (const s of p.sessions) if (s.date === k) out.push([toMin(s.start), toMin(s.end)]);
  }
  for (const td of S().todos) if (!td.done && td.due === k && td.time) out.push([toMin(td.time) - 30, toMin(td.time)]);
  if (k === dkey()) { const n = new Date(); out.push([0, n.getHours() * 60 + n.getMinutes() + 10]); }
  return merge(out);
}
export function freeSlots(date, skipPlan = null) {
  const P = prefs();
  let slots = [[toMin(P.from), toMin(P.to) || 24 * 60]];
  for (const [bs, be] of busyOn(date, skipPlan)) {
    slots = slots.flatMap(([s, e]) => (be <= s || bs >= e ? [[s, e]] : [[s, bs], [be, e]].filter(([x, y]) => y - x > 0)));
  }
  return slots.filter(([s, e]) => e - s >= 20);
}
const otherStudyMin = (date, skipPlan) => study().plans.filter((p) => p !== skipPlan).reduce((n, p) => n + p.sessions.filter((s) => s.date === dkey(date)).reduce((m, s) => m + s.minutes, 0), 0);

// ---------- the scheduler ----------
/**
 * (Re)build a plan's future sessions. Finished sessions and today's/past ones the user ticked stay;
 * everything not done yet is spread evenly over the free time left before the target.
 * Returns { placed, unplacedMin, days }.
 */
export function buildSchedule(p) {
  const P = prefs(), tg = targetOf(p);
  if (!tg) return { error: 'noTarget' };
  const today = startOfDay(new Date());
  const last = startOfDay(tg.lastDay);
  if (last < today) return { error: 'tooLate' };
  // keep finished sessions, drop the rest (they get scheduled again)
  p.sessions = p.sessions.filter((s) => s.done);

  // chunks of work, in unit order
  const block = Math.max(15, Number(P.block) || 60);
  const chunks = [];
  for (const u of p.units) {
    const left = unitLeft(p, u);
    if (left < 10) continue;
    const parts = Math.max(1, Math.round(left / block));
    const each = Math.ceil(left / parts / 5) * 5;
    for (let i = 0; i < parts; i++) chunks.push({ unitId: u.id, minutes: each, part: i + 1, parts });
  }
  // a final review before an exam
  if (tg.exam && p.units.length) {
    const r = Math.min(2, Math.max(1, Math.round(p.units.length / 4)));
    for (let i = 0; i < r; i++) chunks.push({ unitId: '', kind: 'review', minutes: block, part: i + 1, parts: r });
  }
  if (!chunks.length) return { placed: 0, unplacedMin: 0, days: 0 };

  const days = [];
  for (let d = today; d <= last; d = addDays(d, 1)) if (!(P.rest || []).includes(d.getDay())) days.push(d);
  let ci = 0, placed = 0;
  for (let i = 0; i < days.length && ci < chunks.length; i++) {
    const d = days[i];
    const leftMin = chunks.slice(ci).reduce((n, c) => n + c.minutes, 0);
    const quota = Math.ceil(leftMin / (days.length - i));
    const cap = Math.max(0, (Number(P.maxDay) || 180) - otherStudyMin(d, p));
    let used = 0;
    let slots = freeSlots(d, p).map(([s, e]) => [s, e]);
    if (P.when === 'late') slots = slots.reverse();
    while (ci < chunks.length && used < quota) {
      const c = chunks[ci];
      if (used + c.minutes > cap) break;
      // review sessions wait for the last two days if there is room
      if (c.kind === 'review' && days.length - i > 2) break;
      const k = slots.findIndex(([s, e]) => e - s >= c.minutes);
      if (k < 0) break;
      const [s, e] = slots[k];
      const start = P.when === 'late' ? e - c.minutes : s;
      p.sessions.push({ id: uid(), unitId: c.unitId, kind: c.kind || 'study', date: dkey(d), start: fromMin(start), end: fromMin(start + c.minutes), minutes: c.minutes, part: c.part, parts: c.parts, done: false });
      if (P.when === 'late') slots[k] = [s, start - (Number(P.gap) || 0)]; else slots[k] = [start + c.minutes + (Number(P.gap) || 0), e];
      if (slots[k][1] - slots[k][0] < 15) slots.splice(k, 1);
      used += c.minutes; ci++; placed++;
    }
  }
  p.sessions.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
  p.scheduledAt = Date.now();
  const unplacedMin = chunks.slice(ci).reduce((n, c) => n + c.minutes, 0);
  return { placed, unplacedMin, days: days.length };
}

/** Free study minutes left before the target, for the "is this realistic?" hint. */
export function capacity(p) {
  const tg = targetOf(p);
  if (!tg) return 0;
  const P = prefs();
  let n = 0;
  for (let d = startOfDay(new Date()); d <= tg.lastDay; d = addDays(d, 1)) {
    if ((P.rest || []).includes(d.getDay())) continue;
    n += Math.min(freeSlots(d, p).reduce((m, [s, e]) => m + (e - s), 0), Math.max(0, (Number(P.maxDay) || 180) - otherStudyMin(d, p)));
  }
  return n;
}
export const daysLeft = (p) => { const tg = targetOf(p); return tg ? daysBetween(new Date(), tg.lastDay) + 1 : 0; };
