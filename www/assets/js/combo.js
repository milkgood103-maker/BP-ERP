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
 * - 이미 바꾼 칸에 다시 부르면 옵션만 덧씀 (아래 initCombos 가 먼저 바꾼 칸)
 */
// 화면마다 부르지 않아도 적어 찾는 칸이 되는 select (12-31 사용자: 앞으로 고르기보다 모두 입력 방식). 이름이 계속 늘어나는 목록만.
// 상태·톤수·월처럼 몇 가지뿐인 칸은 그대로 고름. 새 화면은 아래 이름을 쓰면 저절로 바뀌고, 빼려면 data-plain
const NAMES = ['customer', 'customer_id', 'customer_name', 'center', 'center_id', 'to_center', 'operator', 'operator_id', 'carrier_id', 'link_carrier', 'vehicle_id', 'partner_id', 'company', 'company_id',
  'contractor', 'firm', 'firm_id', 'scan_name', 'payer', 'employer', 'staff_id', 'user_id', 'worker', 'bank', 'shop', 'origin'];
const FIND = [...NAMES.map(n => `select[name="${n}"]`), ...['customer', 'customer_id', 'center', 'supplier_id'].map(k => `select[data-k="${k}"]`),
  ...['f=customer', 'only=center', 'only=supplier', 'op', 'cust', 'customer', 'center', 'worker', 'map', 'party', 'sender', 'payer', 'co', 'firm-id', 'c', 'link', 'grade'].map(k => `select[data-${k}]`),
  '[data-w] select[data-s]', '.filters select[data-all]', 'select[data-k=""]'].join(',');
export function initCombos() {
  const scan = n => { if (n.nodeType !== 1) return; if (n.matches(FIND)) auto(n); n.querySelectorAll(FIND).forEach(auto); };
  const auto = sel => { if (!sel.multiple && !('plain' in sel.dataset)) combo(sel); };
  new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(scan))).observe(document.documentElement, { childList: true, subtree: true });
  scan(document.documentElement);
}
const made = new WeakMap();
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

export function combo(sel, opt = {}) {
  if (!sel) return;
  if (made.has(sel)) { made.get(sel)(opt); return; }
  const o = { extra: () => '', placeholder: '이름을 적어 찾기', free: false, miss: null, none: () => '맞는 이름이 없습니다' };
  const take = x => { for (const k in x) if (x[k] !== undefined) o[k] = x[k]; };
  take(opt);
  sel.dataset.combo = '1';
  const text = document.createElement('input');
  text.className = sel.className;
  text.autocomplete = 'off';
  text.setAttribute('role', 'combobox');
  text.setAttribute('aria-autocomplete', 'list');
  if (sel.getAttribute('aria-label')) text.setAttribute('aria-label', sel.getAttribute('aria-label'));
  text.style.cssText = sel.style.cssText;
  sel.hidden = true;
  sel.tabIndex = -1;
  const holder = document.createElement('span');
  holder.style.cssText = `position:relative;display:block;${sel.style.flex ? 'flex:' + sel.style.flex : ''}`;
  // select 에 정한 너비는 그대로. 너비를 글자에 맞추던 칸(auto)은 이름을 적을 만큼
  const wide = sel.style.width;
  if (wide === 'auto') holder.style.width = '180px'; else if (/px$/.test(wide)) holder.style.width = `${Math.max(parseInt(wide, 10), 110)}px`;
  if (/^(auto|.*px)$/.test(wide)) { holder.style.maxWidth = '100%'; if (!sel.closest('.field:not(.inline)')) holder.style.display = 'inline-block'; }
  text.style.flex = text.style.minWidth = text.style.maxWidth = '';
  if (sel.style.minWidth) holder.style.minWidth = sel.style.minWidth;
  text.style.width = '100%';
  sel.before(holder);
  holder.append(text);
  const list = document.createElement('div');
  list.className = 'pl-suggest';
  list.hidden = true;
  holder.append(list);

  const key = s => String(s ?? '').replace(/\s+/g, '').toLowerCase();
  const opts = () => [...sel.options].map(o => ({ o, value: o.value, label: o.textContent.trim(), group: o.parentElement?.tagName === 'OPTGROUP' ? o.parentElement.label : '', ...words(o) }));
  const words = el => { const w = el.value ? [o.extra(el)].flat().map(x => String(x ?? '')) : ['']; return { more: w[0], hay: w.join('|') }; };
  const clean = () => { delete text.dataset.miss; text.style.borderColor = text.style.color = ''; text.removeAttribute('aria-invalid'); };
  const current = () => sel.options[sel.selectedIndex];
  const show = () => { clean(); const c = current(); text.value = c && c.value ? c.textContent.trim() : ''; const e = c && !c.value ? c.textContent.trim() : ''; text.placeholder = e && (sel.disabled || !/^(선택|고르기|골라 주세요|고르세요)$/.test(e)) ? e : sel.disabled ? '' : o.placeholder; };
  const sync = () => { text.disabled = sel.disabled; if (document.activeElement !== text && !text.dataset.miss) show(); };

  // 코드에서 sel.value = ... 로 바꿔도 칸 글자가 따라오게
  const native = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  Object.defineProperty(sel, 'value', { configurable: true, get() { return native.get.call(this); }, set(v) { native.set.call(this, v); show(); } });
  new MutationObserver(sync).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });

  // 이름표를 누르거나 코드가 select 에 초점을 주면 적는 칸으로
  if (sel.id) { text.id = sel.id + '-find'; document.querySelectorAll(`label[for="${CSS.escape(sel.id)}"]`).forEach(l => { l.htmlFor = text.id; }); }
  sel.focus = () => text.focus();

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
    const cur = current(), typed = text.value.trim(), all = cur && (cur.value ? cur.textContent.trim() : '') === typed; // 고른 이름 그대로면 목록을 모두 보여 줌
    const q = all ? '' : key(typed);
    items = opts().filter(x => !q || key(x.label + '|' + x.hay + '|' + x.group).includes(q));
    // 이름이 앞에서부터 맞는 것 먼저
    if (q) items.sort((a, b) => (key(a.label).startsWith(q) ? 0 : 1) - (key(b.label).startsWith(q) ? 0 : 1));
    if (o.free && q && !items.some(x => key(x.label) === q)) items.push({ value: typed, label: typed, group: '', more: '목록에 없는 이름 그대로 쓰기', hay: '', add: true });
    list.innerHTML = items.length ? items.map((x, i) => `<div class="pl-opt" data-i="${i}"><b>${esc(x.value ? x.label : x.label || '비움')}</b>${x.group ? `<span class="pl-op">${esc(x.group)}</span>` : ''}${x.more && key(x.more) !== key(x.label) ? `<span class="pl-ad">${esc(x.more)}</span>` : ''}</div>`).join('')
      : `<div class="pl-opt" style="cursor:default"><span class="pl-ad" style="white-space:normal">${esc(o.none(text.value.trim()))}</span></div>`;
    list.hidden = false; text.setAttribute('aria-expanded', 'true');
    float(true);
    mark(q && items.length ? 0 : all && cur.value ? items.findIndex(x => x.o === cur) : -1);
  };
  /** 적은 이름을 목록에 넣음. 다시 적으면 앞서 넣은 것은 지움 */
  const addOption = name => { sel.querySelector('[data-typed]')?.remove(); const x = new Option(name, name); x.dataset.typed = '1'; sel.add(x); };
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
    if (o.free) return pick({ value: text.value.trim(), add: true });
    if (o.miss) { o.miss(text.value.trim()); return pick(null); }
    tell(text.value.trim());
    if (holder.closest('.filters, .ps-find') || /(전체|^모든.*)$/.test([...sel.options].find(x => !x.value)?.textContent.trim() || '')) return pick(null);
    close();
    text.dataset.miss = '1'; text.style.borderColor = text.style.color = 'var(--orange)'; text.setAttribute('aria-invalid', 'true');
  };
  // 적는 중인 글자는 화면의 다른 동작(콤마 넣기, 다시 계산)에 알리지 않음. 고르면 select 의 input·change 로 알림
  text.addEventListener('change', e => e.stopPropagation());
  text.addEventListener('input', e => { e.stopPropagation(); clean(); open(); });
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
  made.set(sel, more => { take(more); if (o.free) text.maxLength = 100; sync(); });
  if (o.free) text.maxLength = 100;
  sync();
}
