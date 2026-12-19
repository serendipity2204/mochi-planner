// Build & schedule all local notifications from the current state.
import { store } from './store.js';
import { t, fmtTime, fmtDate } from './i18n.js';
import { dkey, addDays, startOfDay, at, toMin, hashStr, debounce } from './utils.js';
import { classesOn, isComplete, dueAt, examAt } from './data.js';
import { scheduleNotifications } from './native.js';
import { setReminderBuilder, syncReminderSchedule } from './push.js';
import { leadsOf, leadLabel, NONE } from './leads.js';

const HORIZON_DAYS = 14;

function inDND(date, n) {
  if (!n.dnd) return false;
  const m = date.getHours() * 60 + date.getMinutes();
  const s = toMin(n.dndStart), e = toMin(n.dndEnd);
  return s <= e ? m >= s && m < e : m >= s || m < e;
}

export function buildReminders(now = new Date()) {
  const st = store.state, n = st.settings.notif;
  if (!n.enabled) return [];
  const out = [];
  const end = addDays(now, HORIZON_DAYS);
  const push = (key, when, title, body, cat) => {
    if (!when || when <= now || when > end) return;
    if (inDND(when, n) && cat !== 'pomodoro') return;
    out.push({ id: hashStr(key) % 2000000000, at: when.getTime(), title, body });
  };

  if (n.class) {
    for (let i = 0; i <= HORIZON_DAYS; i++) {
      const d = addDays(startOfDay(now), i);
      for (const c of classesOn(d)) {
        const course = st.courses.find((x) => x.id === c.id) || c;
        const s = at(dkey(d), c.start);
        for (const lead of leadsOf(course, 'class')) {
          if (lead === NONE) break;
          push(`c|${c.id}|${c.sid || ''}|${dkey(d)}|${lead}`, new Date(s - lead * 60000), t('notif.classTitle', { name: c.name || c.code }),
            lead === 0 ? t('notif.classNow', { time: fmtTime(c.start), loc: c.location || '-' }) : t('notif.classIn', { time: fmtTime(c.start), loc: c.location || '-', t: leadLabel(lead) }), 'class');
        }
      }
    }
  }
  if (n.assignment) {
    for (const a of st.assignments) {
      if (isComplete(a) || !a.dueDate) continue;
      const due = dueAt(a);
      for (const lead of leadsOf(a, 'assignment')) {
        if (lead === NONE) break;
        push(`a|${a.id}|${lead}`, new Date(due - lead * 60000), t('notif.asgTitle', { title: a.title }),
          lead === 0 ? t('notif.asgNow') : lead <= 120 ? t('notif.asgSoonIn', { t: leadLabel(lead) }) : t('notif.asgBody', { when: fmtDate(a.dueDate) + ' ' + fmtTime(a.dueTime || '23:59') }), 'assignment');
      }
    }
  }
  if (n.exam || n.review) {
    for (const e of st.exams) {
      const ex = examAt(e);
      if (n.exam) {
        for (const d of e.remindDays || n.examDays) {
          push(`e|${e.id}|${d}`, at(dkey(addDays(ex, -d)), n.reviewTime), t('notif.examTitle', { name: e.course, n: d }), t('notif.examBody'), 'exam');
        }
        push(`e|${e.id}|day`, new Date(ex - 2 * 3600000), t('notif.examTodayTitle', { name: e.course }), t('notif.examTodayBody', { time: fmtTime(e.time || '09:00'), loc: e.location || '-' }), 'exam');
      }
      if (n.review) {
        for (const p of e.plan || []) {
          if (p.done || !p.date) continue;
          push(`p|${p.id}`, at(p.date, n.reviewTime), t('notif.reviewTitle', { name: e.course }), p.title, 'review');
        }
      }
    }
  }
  // study plan sessions: 10 minutes before
  if (st.study?.prefs?.remind !== false) {
    for (const p of st.study?.plans || []) {
      const c = st.courses.find((x) => x.id === p.courseId);
      for (const s of p.sessions) {
        if (s.done) continue;
        const u = p.units.find((x) => x.id === s.unitId);
        const what = s.kind === 'review' ? t('study.review') : u?.title || t('study.unit');
        push(`s|${s.id}`, new Date(at(s.date, s.start) - 10 * 60000), t('notif.studyTitle', { what }), t('notif.studyBody', { course: c ? c.name || c.code : '', time: fmtTime(s.start), end: fmtTime(s.end) }), 'study');
      }
    }
  }
  if (n.todo) {
    for (const td of st.todos) {
      if (td.done || !td.due) continue;
      const base = at(td.due, td.time || '09:00');
      for (const lead of leadsOf(td, 'todo')) {
        if (lead === NONE) break;
        push(`t|${td.id}|${lead}`, new Date(base - lead * 60000), t('notif.todoTitle'), lead === 0 ? td.title : `${td.title} · ${t('remind.before', { t: leadLabel(lead) })}`, 'todo');
      }
    }
  }
  if (n.pomodoro && st.timer.running && st.timer.endAt) {
    push(`timer|${st.timer.endAt}`, new Date(st.timer.endAt), st.timer.mode === 'focus' ? t('notif.focusDone') : t('notif.breakDone'),
      st.timer.mode === 'focus' ? t('notif.focusDoneBody') : t('notif.breakDoneBody'), 'pomodoro');
  }
  return out;
}

const channelNames = () => ({ chime: t('sound.chime'), bell: t('sound.bell'), bubble: t('sound.bubble'), piano: t('sound.piano'), none: t('sound.none') });

export const reschedule = debounce(() => {
  scheduleNotifications(buildReminders(), store.state.settings.notif.sound, channelNames()).catch((e) => console.warn(e));
  syncReminderSchedule(); // iPhone / browser: the push server delivers these when the app is closed
}, 700);
setReminderBuilder(() => buildReminders());
