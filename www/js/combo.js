// Course picker: a text box + ▾ button that opens our own list of the user's courses.
// (Android WebView's <datalist> arrow often shows nothing, so we draw the list ourselves.)
import { esc } from './utils.js';
import { t } from './i18n.js';
import { courseOptions, courseColorByKey } from './data.js';

export function courseInput(name, value = '', attrs = '') {
  return `<div class="combo"><input class="input" name="${name}" value="${esc(value)}" autocomplete="off" ${attrs}><button type="button" class="combo-btn" aria-label="${esc(t('combo.pick'))}"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button><div class="combo-list" hidden></div></div>`;
}

function fill(box, filter) {
  const list = box.querySelector('.combo-list');
  const q = (filter || '').trim().toLowerCase();
  let opts = courseOptions();
  if (q) opts = opts.filter((o) => o.label.toLowerCase().includes(q));
  list.innerHTML = opts.length
    ? opts.map((o) => `<button type="button" class="combo-opt" data-v="${esc(o.value)}"><i style="background:${courseColorByKey(o.value)}"></i><span>${esc(o.label)}</span></button>`).join('')
    : `<div class="combo-empty">${esc(t(courseOptions().length ? 'combo.none' : 'combo.noCourses'))}</div>`;
  return opts.length;
}
const close = (except) => document.querySelectorAll('.combo.open').forEach((b) => { if (b !== except) { b.classList.remove('open'); b.querySelector('.combo-list').hidden = true; } });
function open(box, filter) {
  close(box);
  fill(box, filter);
  box.dataset.all = filter ? '' : '1';
  box.classList.add('open');
  box.querySelector('.combo-list').hidden = false;
  box.querySelector('.combo-list').scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
}

let inited = false;
export function initCombo() {
  if (inited) return; inited = true;
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.combo-btn');
    if (btn) {
      e.preventDefault(); e.stopPropagation();
      const box = btn.closest('.combo');
      if (box.classList.contains('open') && box.dataset.all) close(); else open(box, '');
      return;
    }
    const opt = e.target.closest('.combo-opt');
    if (opt) {
      e.preventDefault(); e.stopPropagation();
      const box = opt.closest('.combo'), inp = box.querySelector('input');
      inp.value = opt.dataset.v;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      close();
      return;
    }
    if (!e.target.closest('.combo')) close();
  }, true);
  document.addEventListener('input', (e) => {
    const box = e.target.closest?.('.combo');
    if (!box || e.target.tagName !== 'INPUT' || !e.isTrusted) return;
    if (e.target.value.trim() && fill(box, e.target.value)) open(box, e.target.value); else close();
  });
}
