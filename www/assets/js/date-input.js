/**
 * 날짜·월 칸을 숫자로 이어 적기: 20251205 를 치면 연도 → 월 → 일로 저절로 넘어감 (12-29 사용자).
 * 1) 크롬·엣지의 연도 자리는 max 가 없으면 6자리까지 받아 202512 가 들어감. max 를 9999년으로 두면 4자리에서 월로 넘어가므로, max 가 없는 칸은 화면에 그려질 때마다 넣음(앞으로 만들 화면도)
 * 2) 브라우저는 연도를 한 자리 칠 때마다 change 를 보내는데(0002년, 0020년…), 날짜를 고르면 화면을 새로 그리는 곳은 그때 적던 칸이 사라짐. 적는 동안은 막아 두었다가
 *    다 적었을 때, Enter, 칸을 떠날 때, 월·일만 고치고 1.2초 멈췄을 때 한 번만 보냄. 달력에서 고르면 바로 보냄
 * 3) 월 칸의 월 자리는 크롬이 글자 찾기로 받아 11 을 치면 10월이 됨(같은 글자는 다음 것으로 넘김). 친 숫자대로 맞춤
 */
const MAX = { date: '9999-12-31', month: '9999-12', 'datetime-local': '9999-12-31T23:59' };
const FULL = { date: 8, month: 6, 'datetime-local': Infinity }; // 처음부터 끝까지 적은 숫자 수
const PICK = Object.keys(MAX).map(t => `input[type="${t}"]`).join(',');
const limit = el => { if (!el.max) el.max = MAX[el.type]; };
const scan = n => { if (n.nodeType !== 1) return; if (n.matches(PICK)) limit(n); else n.querySelectorAll(PICK).forEach(limit); };

export function initDateInput() {
  scan(document.documentElement);
  new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(scan))).observe(document.documentElement, { childList: true, subtree: true });

  let el = null, typing = false, base = '', digits = '', year = '', timer = 0; // 적던 칸, 글쇠로 적는 중인지, 마지막으로 알린 값, 이어 적은 숫자, 적기 시작할 때의 연도
  const isDate = t => t instanceof HTMLInputElement && t.type in MAX;
  const stop = () => { clearTimeout(timer); el = null; typing = false; digits = ''; };
  const send = () => {
    clearTimeout(timer);
    if (!el || el.value === base) return;
    base = el.value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const fixMonth = t => {
    const now = t.value.slice(0, 4), first = digits.length > 4, m = Number(first ? digits.slice(4) : digits);
    if (digits.length > 6 || (!first && digits.length > 2) || now < '1000' || now !== (first ? digits.slice(0, 4) : year) || m < 1 || m > 12) return;
    const v = `${now}-${String(m).padStart(2, '0')}`;
    if (v !== t.value) { t.value = v; t.dispatchEvent(new Event('input', { bubbles: true })); }
  };
  document.addEventListener('keydown', e => {
    const t = e.target;
    if (!isDate(t) || t.readOnly || t.disabled || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter') { if (el === t) send(); return; }
    const digit = /^\d$/.test(e.key) || /^(Digit|Numpad)\d$/.test(e.code); // 한글 입력 상태에서도
    if (!digit && !['Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.key)) return;
    if (el !== t) { stop(); el = t; base = t.value; }
    typing = true;
    if (digit && !digits) year = t.value.slice(0, 4);
    digits = digit ? digits + (/^\d$/.test(e.key) ? e.key : e.code.slice(-1)) : '';
    clearTimeout(timer);
    const done = digits.length >= FULL[t.type], slow = digits.length <= 2;
    setTimeout(() => { // 이 숫자가 칸에 들어간 다음
      if (el !== t || !typing) return;
      if (digit && t.type === 'month') fixMonth(t);
      if (done) { send(); digits = ''; }
    });
    if (!done && slow) timer = setTimeout(() => { if (el === t && t.value >= '1000') send(); }, 1200); // 연도를 적다 만 값(0020년)과 빈 값은 보내지 않음
  }, true);
  document.addEventListener('change', e => { if (!e.isTrusted || e.target !== el) return; if (typing) e.stopImmediatePropagation(); else base = el.value; }, true);
  document.addEventListener('pointerdown', e => { if (el && e.target === el) { clearTimeout(timer); typing = false; digits = ''; } }, true); // 달력에서 고르면 바로 알림. 월·일 자리를 눌러 옮긴 것이면 떠날 때 알림
  document.addEventListener('focusout', e => { if (e.target === el) { send(); stop(); } }, true);
}
