// Pomodoro engine: survives app restarts because it stores the absolute end time.
import { store, commit } from './store.js';
import { uid } from './utils.js';
import { playSound, vibrate } from './native.js';
import { unlockedAcc, unlockedExpr } from './data.js';
import { reschedule } from './reminders.js';
import { cloudSettled } from './cloud.js';

// The timer syncs to the user's other devices. `at` = when it last changed (newest wins),
// `dev` = the device that started it. That device records the finished session; another device
// only does so if the starter hasn't reported back a little while after the end.
const myDev = () => store.state.settings.cloud?.deviceId || 'local';
const GRACE = 20000;
let holdUntil = 0;
/** Wait a moment (e.g. after coming back from the background) so changes from other devices arrive first. */
export const hold = (ms) => { holdUntil = Date.now() + ms; };
// What the session was for (an assignment, exam or to-do), saved with each focus record
const targetOf = (tm) => (tm.target?.id ? { tt: tm.target.type, tid: tm.target.id } : {});
const touch = (tm, owner = false) => { tm.at = Date.now(); if (owner) tm.dev = myDev(); };

const T = () => store.state.timer;
const F = () => store.state.settings.focus;

export const durationMin = (mode) => ({ focus: F().focus, short: F().short, long: F().long }[mode] || 25);

export function remainingMs() {
  const tm = T();
  if (tm.running) return Math.max(0, tm.endAt - Date.now());
  if (tm.remainingMs) return tm.remainingMs;
  return durationMin(tm.mode) * 60000;
}
export const totalMs = () => T().totalMs || durationMin(T().mode) * 60000;
export const isIdle = () => !T().running && !T().remainingMs;

/** Choose what to focus on: { type: 'asg'|'exam'|'todo', id } or null, with a label to show. */
export function setTarget(target, label) {
  const tm = T();
  tm.target = target || null;
  tm.label = label || '';
  touch(tm); commit('timer');
}

export function setMode(mode) {
  const tm = T();
  if (tm.running) return;
  Object.assign(tm, { mode, remainingMs: 0, totalMs: durationMin(mode) * 60000 });
  touch(tm); commit('timer');
}

export function start(label) {
  const tm = T();
  const total = durationMin(tm.mode) * 60000;
  Object.assign(tm, { running: true, totalMs: total, endAt: Date.now() + total, remainingMs: 0, startedAt: Date.now() });
  if (label !== undefined) tm.label = label;
  touch(tm, true); commit('timer'); reschedule();
}
export function pause() {
  const tm = T();
  if (!tm.running) return;
  tm.remainingMs = Math.max(1000, tm.endAt - Date.now());
  tm.running = false; tm.endAt = 0;
  touch(tm); commit('timer'); reschedule();
}
export function resume() {
  const tm = T();
  if (tm.running || !tm.remainingMs) return;
  tm.endAt = Date.now() + tm.remainingMs; tm.running = true; tm.remainingMs = 0;
  touch(tm, true); commit('timer'); reschedule();
}

// Stop early: partial focus still counts toward statistics (no reward)
export function stop() {
  const tm = T();
  const elapsed = tm.totalMs - remainingMs();
  if (tm.mode === 'focus' && elapsed >= 60000) {
    store.state.focusLog.push({ id: 'fl-' + (tm.startedAt || uid()), start: tm.startedAt || Date.now() - elapsed, minutes: Math.floor(elapsed / 60000), label: tm.label || '', ...targetOf(tm), full: false });
  }
  Object.assign(tm, { running: false, endAt: 0, remainingMs: 0, totalMs: durationMin(tm.mode) * 60000 });
  touch(tm); commit('timer'); reschedule();
  return Math.floor(elapsed / 60000);
}

export function skip() {
  const tm = T();
  if (tm.mode === 'focus') stop();
  Object.assign(tm, { running: false, endAt: 0, remainingMs: 0, mode: tm.mode === 'focus' ? 'short' : 'focus' });
  tm.totalMs = durationMin(tm.mode) * 60000;
  touch(tm); commit('timer'); reschedule();
}

function complete() {
  const tm = T();
  const doneMode = tm.mode;
  const endedAt = tm.endAt;
  let detail = { mode: doneMode };
  if (doneMode === 'focus') {
    const beforeA = unlockedAcc().length + unlockedExpr().length;
    const minutes = Math.round(tm.totalMs / 60000);
    const start = tm.startedAt || tm.endAt - tm.totalMs;
    const id = 'fl-' + start; // same id on every device, so one session is never counted twice
    let coins = 0;
    if (!store.state.focusLog.some((x) => x.id === id)) {
      store.state.focusLog.push({ id, start, minutes, label: tm.label || '', ...targetOf(tm), full: true });
      coins = 10 + Math.floor(minutes / 5);
      store.state.rewards.coins = (store.state.rewards.coins || 0) + coins;
    }
    tm.cycle = (tm.cycle || 0) + 1;
    const afterA = unlockedAcc().length + unlockedExpr().length;
    detail = { mode: doneMode, minutes, coins, unlocked: afterA > beforeA, target: tm.target || null };
    tm.mode = tm.cycle % (F().longEvery || 4) === 0 ? 'long' : 'short';
  } else {
    tm.mode = 'focus';
  }
  Object.assign(tm, { running: false, endAt: 0, remainingMs: 0, totalMs: durationMin(tm.mode) * 60000 });
  tm.at = endedAt; // the same on every device
  const s = store.state.settings.sound;
  if (s.app) playSound(s.timer, 0.35);
  if (s.vibrate) vibrate(400);
  if (F().autoNext) {
    // start the next round from the moment the last one ended, so all devices agree
    const total = tm.totalMs;
    Object.assign(tm, { running: true, endAt: endedAt + total, startedAt: endedAt, remainingMs: 0 });
  }
  commit('timer'); reschedule();
  window.dispatchEvent(new CustomEvent('mochi-timer-done', { detail }));
}

// Called every second by the app shell
export function check() {
  const tm = T();
  if (!tm.running || Date.now() < tm.endAt) return;
  if (Date.now() < holdUntil || !cloudSettled()) return;
  // Started on another device: give that device a moment to finish it and sync
  if (tm.dev && tm.dev !== myDev() && Date.now() < tm.endAt + GRACE) return;
  complete();
}
