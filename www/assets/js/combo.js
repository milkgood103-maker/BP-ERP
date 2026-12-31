import { esc, toast } from './core.js';

/**
 * 목록(select)을 글자를 적어 찾는 칸으로 (12-23 사용자: 배차의 고객사·청구처·협력사).
 * 원래 select 는 숨겨 둔 채 그대로 쓰므로 value·change 로 이어진 동작(단가 찾기, 청구처 채우기 등)은 바뀌지 않음.
 * - 약칭·상호명 어느 쪽으로 적어도 찾음 (extra: 옵션 → 함께 찾을 글자. 배열이면 첫째만 목록에 작게 보이고 나머지는 찾기에만 씀)
 * - 화살표·Enter 로 고르고 Esc 로 닫음. 목록에 없는 글자는 칸을 떠나면 고른 값으로 되돌림
 * - 코드가 select.value 를 바꾸거나 옵션을 새로 채우면 칸 글자도 따라감
 * - free: 목록에 없는 이름도 적은 그대로 씀 (12-24 사용자: 정산의 청구 협력사)
 * - 옆으로 미는 표(.scroll-x) 안에서는 목록이 표에 잘리지 않게 화면에 띄우고, 아래가 좁으면 위로 폄
 * - none: 맞는 이름이 없을 때 목록 자리에 보일 글 (적은 글자를 받음)
 * - 목록에 없는 이름이면 알리고, 적은 글자를 주황색으로 남겨 고치거나 비울 때까지 저장(.btn.primary)을 막음 (12-31 사용자: 고르기보다 적기).
 *   조회 줄(.filters·.ps-find)은 저장할 것이 없으므로 알리고 고른 값으로 되돌림
 * - miss: 위 대신 부를 함수 (적은 글자를 받음). 이때는 전처럼 고른 값으로 되돌림
 */
let told = 0;
const tell = name => { if (Date.now() - told < 600) return; told = Date.now(); toast(`"${name}"은(는) 등록된 이름이 아닙니다. 목록에서 고르거나 칸을 비워 주세요.`, true); };
document.addEventListener('click', e => {
  const b = e.target.closest?.('.btn.primary');
  if (!b) return;
  const box = b.closest('.modal') || document, bad = [...box.querySelectorAll('input[data-miss]')].find(x => x.offsetParent && (box !== document || !x.closest('.modal')));
  if (!bad) return;
  e.preventDefault(); e.stopImmediatePropagation();
  tell(bad.value.trim()); bad.focus();
}, true);

export function combo(sel, { extra = () => '', placeholder = '이름을 적어 찾기', free = false, miss, none = () => '맞는 이름이 없습니다' } = {}) {
  if (!sel || sel.dataset.combo) return;
  sel.dataset.combo = '1';
  const text = document.createElement('input');
  text.className = sel.className;
  text.autocomplete = 'off';
  text.placeholder = placeholder;
  if (free) text.maxLength = 100;
  text.setAttribute('role', 'combobox');
  text.setAttribute('aria-autocomplete', 'list');
  if (sel.getAttribute('aria-label')) text.setAttribute('aria-label', sel.getAttribute('aria-label'));
  text.style.cssText = sel.style.cssText;
  sel.hidden = true;
  sel.tabIndex = -1;
  const holder = document.createElement('span');
  holder.style.cssText = `position:relative;display:block;${sel.style.flex ? 'flex:' + sel.style.flex : ''}`;
  text.style.flex = '';
  text.style.width = '100%';
  sel.before(holder);
  holder.append(text);
  const list = document.createElement('div');
  list.className = 'pl-suggest';
  list.hidden = true;
  holder.append(list);

  const key = s => String(s ?? '').replace(/\s+/g, '').toLowerCase();
  const opts = () => [...sel.options].map(o => ({ o, value: o.value, label: o.textContent.trim(), group: o.parentElement?.tagName === 'OPTGROUP' ? o.parentElement.label : '', ...words(o) }));
  const words = o => { const w = o.value ? [extra(o)].flat().map(x => String(x ?? '')) : ['']; return { more: w[0], hay: w.join('|') }; };
  const clean = () => { delete text.dataset.miss; text.style.borderColor = text.style.color = ''; text.removeAttribute('aria-invalid'); };
  const current = () => sel.options[sel.selectedIndex];
  const show = () => { clean(); const o = current(); text.value = o && o.value ? o.textContent.trim() : ''; const e = o && !o.value ? o.textContent.trim() : ''; text.placeholder = e && (sel.disabled || e !== '선택') ? e : sel.disabled ? '' : placeholder; };
  const sync = () => { text.disabled = sel.disabled; if (document.activeElement !== text && !text.dataset.miss) show(); };

  // 코드에서 sel.value = ... 로 바꿔도 칸 글자가 따라오게
  const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  Object.defineProperty(sel, 'value', { configurable: true, get() { return native.get.call(this); }, set(v) { native.set.call(this, v); show(); } });
  new MutationObserver(sync).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });

  const place = () => {
    const r = text.getBoundingClientRect(), below = innerHeight - r.bottom - 12, up = below < 200 && r.top > below;
    list.style.cssText = `position:fixed;left:${r.left}px;right:auto;width:${Math.max(r.width, 240)}px;max-height:${Math.min(300, up ? r.top - 12 : below)}px;${up ? `top:auto;bottom:${innerHeight - r.top + 4}px` : `top:${r.bottom + 4}px`}`;
  };
  const moved = e => { if (e.target !== list) place(); };
  const float = go => { if (go && !holder.closest('.scroll-x')) return; for (const [t, k] of [['scroll', true], ['resize', false]]) window[go ? 'addEventListener' : 'removeEventListener'](t, moved, k); if (go) place(); };

  let items = [], on = -1;
  const close = () => { float(false); list.hidden = true; on = -1; text.setAttribute('aria-expanded', 'false'); };
  const mark = i => { on = i; list.querySelectorAll('[data-i]').forEach((el, k) => el.classList.toggle('on', k === on)); list.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); };
  const open = () => {
    if (text.disabled) return;
    const q = key(text.value);
    items = opts().filter(x => !q || key(x.label + '|' + x.hay + '|' + x.group).includes(q));
    // 이름이 앞에서부터 맞는 것 먼저
    if (q) items.sort((a, b) => (key(a.label).startsWith(q) ? 0 : 1) - (key(b.label).startsWith(q) ? 0 : 1));
    const typed = text.value.trim();
    if (free && q && !items.some(x => key(x.label) === q)) items.push({ value: typed, label: typed, group: '', more: '목록에 없는 이름 그대로 쓰기', hay: '', add: true });
    list.innerHTML = items.length ? items.map((x, i) => `<div class="pl-opt" data-i="${i}"><b>${esc(x.value ? x.label : x.label || '비움')}</b>${x.group ? `<span class="pl-op">${esc(x.group)}</span>` : ''}${x.more && key(x.more) !== key(x.label) ? `<span class="pl-ad">${esc(x.more)}</span>` : ''}</div>`).join('')
      : `<div class="pl-opt" style="cursor:default"><span class="pl-ad" style="white-space:normal">${esc(none(text.value.trim()))}</span></div>`;
    list.hidden = false; text.setAttribute('aria-expanded', 'true');
    float(true);
    mark(q && items.length ? 0 : -1);
  };
  /** 적은 이름을 목록에 넣음. 다시 적으면 앞서 넣은 것은 지움 */
  const addOption = name => { sel.querySelector('[data-typed]')?.remove(); const o = new Option(name, name); o.dataset.typed = '1'; sel.add(o); };
  const pick = x => {
    close();
    if (!x) { show(); return; }
    if (x.add) addOption(x.value);
    const was = native.get.call(sel);
    native.set.call(sel, x.value);
    show();
    if (document.activeElement === text) text.select(); // 바로 다시 적으면 새 이름으로 바뀌게
    if (was !== x.value) { sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true })); }
  };
  // 칸을 떠날 때: 빈칸이면 "선택/없음", 이름과 꼭 같은 것이 하나면 그것, 아니면 고른 값으로 되돌림
  const settle = () => {
    const q = key(text.value), all = opts();
    if (!q) { const empty = all.find(x => !x.value); if (empty) return pick(empty); return show(); }
    const cur = current();
    if (cur && key(cur.textContent) === q) return show();
    const same = all.filter(x => x.value && (key(x.label) === q || x.hay.split('|').some(w => key(w) === q)));
    if (same.length === 1) return pick(same[0]);
    if (free) return pick({ value: text.value.trim(), add: true });
    if (miss) { miss(text.value.trim()); return pick(null); }
    tell(text.value.trim());
    if (holder.closest('.filters, .ps-find')) return pick(null);
    close();
    text.dataset.miss = '1'; text.style.borderColor = text.style.color = 'var(--orange)'; text.setAttribute('aria-invalid', 'true');
  };
  text.addEventListener('input', () => { clean(); open(); });
  text.addEventListener('focus', () => { text.select(); open(); });
  // 고른 뒤 같은 칸을 다시 눌러 적으면 뒤에 붙지 않고 새 이름으로 바뀌게 (골라 둔 글자가 풀리지 않게)
  text.addEventListener('mousedown', e => { if (document.activeElement === text && list.hidden && !text.dataset.miss) { e.preventDefault(); text.select(); } });
  text.addEventListener('click', () => { if (list.hidden) open(); });
  text.addEventListener('blur', () => { if (!list.hidden || text.value !== (current()?.value ? current().textContent.trim() : '')) settle(); close(); });
  text.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.isComposing) return; // 한글을 조합하는 중의 Enter 는 글자를 끝내는 것. 바로 뒤에 Enter 가 한 번 더 옴
    if (e.key === 'ArrowDown') { if (list.hidden) open(); else mark(Math.min(on + 1, items.length - 1)); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { if (!list.hidden) mark(Math.max(on - 1, 0)); e.preventDefault(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (!list.hidden && on >= 0) pick(items[on]); else settle(); }
    else if (e.key === 'Escape' && !list.hidden) { close(); show(); e.preventDefault(); e.stopPropagation(); }
    else if (e.key === 'Tab' && !list.hidden && on >= 0 && key(text.value)) pick(items[on]);
  });
  list.addEventListener('mousedown', e => e.preventDefault());
  list.addEventListener('click', e => { const el = e.target.closest('[data-i]'); if (el) pick(items[+el.dataset.i]); });
  sync();
}
