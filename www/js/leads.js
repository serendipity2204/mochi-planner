// Reminder times: every course / assignment / to-do can have 1–3 reminder times (minutes before).
import { store } from './store.js';
import { t } from './i18n.js';
import { toast, tap } from './ui.js';

export const MAX_LEADS = 3;
export const NONE = -1;
export const LEAD_OPTS = {
  class: [0, 5, 10, 15, 30, 60, 120, 180, 1440],
  assignment: [0, 30, 60, 180, 360, 720, 1440, 2880, 4320, 10080],
  todo: [0, 10, 30, 60, 180, 1440, 2880],
};
const KEY = { class: 'classLeads', assignment: 'assignmentLeads', todo: 'todoLeads' };

export const leadLabel = (m) => (m === 0 ? t('remind.atTime') : m < 60 ? t('unit.min', { n: m }) : m % 1440 === 0 ? t('unit.day', { n: m / 1440 }) : t('unit.hour', { n: m / 60 }));
const sortLeads = (a) => [...new Set(a.map(Number))].sort((x, y) => y - x).slice(0, MAX_LEADS);

// Default times from settings (older versions stored one number: classLead / assignmentLead).
export function defLeads(kind) {
  const n = store.state.settings.notif;
  const arr = n[KEY[kind]];
  if (Array.isArray(arr) && arr.length) return sortLeads(arr);
  if (kind === 'class') return [Number(n.classLead ?? 15)];
  if (kind === 'assignment') { const l = Number(n.assignmentLead ?? 1440); return l > 120 ? [l, 60] : [l]; }
  return [0];
}
// The times for one item. [-1] means "no reminder".
export function leadsOf(rec, kind) {
  if (Array.isArray(rec?.reminds) && rec.reminds.length) return sortLeads(rec.reminds);
  if (rec?.remind != null && rec.remind !== '') return [Number(rec.remind)];
  return defLeads(kind);
}
export const leadsText = (leads) => (leads[0] === NONE ? t('remind.none') : leads.map((m) => (m === 0 ? leadLabel(0) : t('remind.before', { t: leadLabel(m) }))).join('、'));

// Chip picker. opts.none adds a "不提醒" chip; opts.setKey saves straight into settings.
export function leadPicker(kind, selected, opts = {}) {
  const sel = selected.map(Number);
  const list = [...new Set([...LEAD_OPTS[kind], ...sel.filter((m) => m >= 0)])].sort((a, b) => a - b);
  const chip = (m, label) => `<button type="button" class="chip ${sel.includes(m) ? 'on' : ''}" data-m="${m}">${label}</button>`;
  return `<div class="chips lead-pick" data-kind="${kind}" ${opts.setKey ? `data-setkey="${opts.setKey}"` : ''}>${list.map((m) => chip(m, m === 0 ? leadLabel(0) : t('remind.before', { t: leadLabel(m) }))).join('')}${opts.none ? chip(NONE, t('remind.none')) : ''}</div>`;
}
export const readLeads = (box) => sortLeads([...box.querySelectorAll('.chip.on')].map((b) => +b.dataset.m));

let saver = null;
export const setLeadSaver = (fn) => (saver = fn);

let inited = false;
export function initLeads() {
  if (inited) return; inited = true;
  document.addEventListener('click', (e) => {
    const chip = e.target.closest('.lead-pick .chip');
    if (!chip) return;
    e.preventDefault(); e.stopPropagation();
    const box = chip.closest('.lead-pick'), m = +chip.dataset.m;
    const on = [...box.querySelectorAll('.chip.on')];
    if (m === NONE) {
      on.forEach((b) => b.classList.remove('on')); chip.classList.add('on');
    } else if (chip.classList.contains('on')) {
      if (on.length <= 1) return toast(t('remind.min1'));
      chip.classList.remove('on');
    } else {
      box.querySelector(`.chip[data-m="${NONE}"]`)?.classList.remove('on');
      if (box.querySelectorAll('.chip.on').length >= MAX_LEADS) return toast(t('remind.max3'));
      chip.classList.add('on');
    }
    tap();
    if (box.dataset.setkey && saver) saver(box.dataset.setkey, readLeads(box));
  }, true);
}
