/**
 * 시간 칸은 모두 24시간제 (12-31 사용자). 브라우저 시간 칸은 PC 설정에 따라 오전/오후로 나와서, type="time" 칸이 화면에 붙는 순간 글자 칸으로 바꿈(앞으로 만들 화면도).
 * 0600 → 06:00, 630 → 06:30, 8 → 08:00. 칸의 값은 전과 같이 "HH:MM" 이고, change 는 칸을 떠나거나 Enter 를 칠 때 한 번 보냄
 * 날짜+시간은 dateTime24() 로 날짜 칸과 시간 칸을 나란히 두고 숨은 칸에 "YYYY-MM-DDTHH:MM" 을 담음 (datetime-local 은 쓰지 말 것)
 */
import { esc, toast } from './core.js';

/** 적은 글자 → "HH:MM". 빈칸은 '', 시각이 아니면 null */
export function hm24(text) {
  const s = String(text).trim();
  if (!s) return '';
  const m = s.match(/^(\d{1,2})\s*[:;.시]\s*(\d{0,2})\s*분?$/) || s.match(/^(\d{1,2})(\d{2})$/) || s.match(/^(\d{1,2})$/);
  if (!m) return null;
  const h = Number(m[1]), n = Number(m[2] || 0);
  return n > 59 || h > 24 || (h === 24 && n) ? null : `${String(h % 24).padStart(2, '0')}:${String(n).padStart(2, '0')}`;
}

/** @param dis 'disabled' 또는 '' */
export function dateTime24(name, value, dis = '', title = '') {
  const v = String(value || '');
  return `<span class="dt24" data-dt24><input class="inp" type="date" aria-label="${esc(title)} 날짜" value="${esc(v.slice(0, 10))}" ${dis}><input class="inp" type="time" aria-label="${esc(title)} 시간" value="${esc(v.slice(11, 16))}" ${dis}><input type="hidden" name="${esc(name)}" value="${esc(v)}" ${dis}></span>`;
}

const PICK = 'input[type="time"]';
const turn = el => {
  const v = el.value;
  el.type = 'text'; el.dataset.hm = v; el.inputMode = 'numeric'; el.maxLength = 5; el.autocomplete = 'off'; el.value = v;
  if (!el.placeholder) el.placeholder = '00:00';
};
const scan = n => { if (n.nodeType !== 1) return; if (n.matches(PICK)) turn(n); else n.querySelectorAll(PICK).forEach(turn); };

export function initTimeInput() {
  scan(document.documentElement);
  new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(scan))).observe(document.documentElement, { childList: true, subtree: true });
  const isTime = t => t instanceof HTMLInputElement && t.dataset.hm !== undefined;
  const tell = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  /** 적은 것을 HH:MM 으로 맞추고, 달라졌으면 한 번 알림 */
  const settle = el => {
    if (el.readOnly || el.disabled) return;
    const v = hm24(el.value);
    if (v === null) toast('시간은 0600이나 15:30처럼 24시간제로 적어 주세요.', true);
    const next = v ?? el.dataset.hm;
    if (el.value !== next) { el.value = next; tell(el, 'input'); }
    if (next !== el.dataset.hm) { el.dataset.hm = next; tell(el, 'change'); }
  };
  document.addEventListener('focusin', e => {
    if (e.target.matches?.(PICK)) turn(e.target);
    if (!isTime(e.target)) return;
    e.target.dataset.hm = e.target.value;
    e.target.select(); // 바로 치면 새 시각으로 바뀌게
  }, true);
  document.addEventListener('input', e => { // 네 자리를 다 치면 바로 06:00 으로
    if (e.isTrusted && isTime(e.target) && /^\d{4}$/.test(e.target.value)) e.target.value = hm24(e.target.value) ?? e.target.value;
  }, true);
  document.addEventListener('change', e => { if (e.isTrusted && isTime(e.target)) e.stopImmediatePropagation(); }, true);
  document.addEventListener('focusout', e => { if (isTime(e.target)) settle(e.target); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && isTime(e.target)) settle(e.target); }, true);
  const join = e => {
    const box = e.target.closest?.('[data-dt24]');
    if (!box || e.target.type === 'hidden') return;
    const [d, t, all] = box.querySelectorAll('input');
    all.value = d.value && hm24(t.value) ? `${d.value}T${hm24(t.value)}` : '';
  };
  document.addEventListener('input', join, true);
  document.addEventListener('change', join, true);
}
