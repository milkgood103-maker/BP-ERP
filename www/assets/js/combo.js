import { esc, toast } from './core.js';

/**
 * 목록(select)을 글자를 적어 찾는 칸으로 (12-23 사용자: 배차의 고객사·청구처·협력사).
 * 원래 select 는 숨겨 둔 채 그대로 쓰므로 value·change 로 이어진 동작(단가 찾기, 청구처 채우기 등)은 바뀌지 않음.
 * - 약칭·상호명 어느 쪽으로 적어도 찾음 (extra: 옵션 → 함께 찾을 글자. 배열이면 첫째만 목록에 작게 보이고 나머지는 찾기에만 씀)
 * - 화살표·Enter 로 고르고 Esc 로 닫음. 목록에 없는 글자는 칸을 떠나면 고른 값으로 되돌림
 * - 코드가 select.value 를 바꾸거나 옵션을 새로 채우면 칸 글자도 따라감
 * - free: 목록에 없는 글자도 적은 그대로 씀. 업체·센터 이름에는 쓰지 않음 (12-31 사용자: 매칭이 안 되면 등록이 안 되게). 귀책 사유처럼 이름이 아닌 칸만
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
  const old = x => { if (!x.matches?.('input[data-known]')) return; if (x.hasAttribute('list')) { x.dataset.list = x.getAttribute('list'); x.removeAttribute('list'); x.autocomplete = 'off'; } if (known(x) && x.value.trim()) check(x); };
  const scan = n => { if (n.nodeType !== 1) return; if (n.matches(FIND)) auto(n); n.querySelectorAll(FIND).forEach(auto); old(n); n.querySelectorAll('input[data-known]').forEach(old); };
  const auto = sel => { if (!sel.multiple && !('plain' in sel.dataset)) combo(sel); };
  new MutationObserver(list => list.forEach(m => m.addedNodes.forEach(scan))).observe(document.documentElement, { childList: true, subtree: true });
  scan(document.documentElement);
}
const made = new WeakMap();
const live = new WeakMap(); // 적는 칸 → { settle, sel }
let told = 0;
const tell = (name, where = '') => { if (Date.now() - told < 600) return; told = Date.now(); toast(`${where ? where + ': ' : ''}"${name}"은(는) 등록된 ${/고객사/.test(where) ? '고객사가' : '이름이'} 아닙니다. 목록에서 고르거나 칸을 비워 주세요.`, true); };
const plain = s => String(s ?? '').replace(/\(주\)|㈜|주식회사|\s+/g, '').replace(/(\d),(?=\d{3})/g, '$1').toLowerCase(); // 1,564 는 1564 로 적어도 찾음

/* ---------- 맞지 않는 이름 표시와 [거래처 등록] ---------- */
let register = null;
/** app.js 가 거래처 등록 창을 이어 줌: fn(이름, 구분, 등록한 거래처를 받는 함수). 등록할 권한이 없으면 null 을 돌려줌 */
export const setRegister = fn => { register = fn; };
const noteOf = x => (live.has(x) ? x.parentElement : x)?.nextElementSibling?.matches?.('[data-nm]') ? (live.has(x) ? x.parentElement : x).nextElementSibling : null;
/** 어떤 이름을 적는 칸인지: customer·carrier 는 거래처로 등록할 수 있음 */
const kindOf = x => {
  if (x.dataset.known) return x.dataset.known;
  const s = live.get(x)?.sel, k = `${s?.name || ''} ${s?.dataset.k || ''} ${Object.keys(s?.dataset || {}).join(' ')}`;
  return /customer|cust\b/i.test(k) ? 'customer' : /carrier|party|partner|contractor|supplier|operator/i.test(k) ? 'carrier' : '';
};
const clear = x => { delete x.dataset.miss; x.style.borderColor = x.style.color = ''; x.removeAttribute('aria-invalid'); noteOf(x)?.remove(); };
const paint = (x, miss) => {
  clear(x);
  if (miss) x.dataset.miss = '1';
  x.style.borderColor = x.style.color = 'var(--orange)'; x.setAttribute('aria-invalid', 'true');
  const n = document.createElement('span'), kind = kindOf(x);
  n.dataset.nm = ''; n.className = 'sub o'; n.style.cssText = 'display:block;margin-top:2px;white-space:normal'; n.textContent = '등록되지 않은 이름 ';
  if (/customer|carrier/.test(kind) && register?.can()) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn sm'; b.textContent = '거래처 등록'; b.style.cssText = 'height:24px;padding:0 8px;font-size:12px';
    b.onclick = e => { e.preventDefault(); e.stopPropagation(); register.open(x.value.trim(), kind, p => took(x, p)); };
    n.append(b);
  }
  (live.has(x) ? x.parentElement : x).after(n);
};
/** 새로 등록한 거래처를 그 칸에 넣음 */
function took(x, p) {
  if (!x.isConnected) return;
  const name = p.short_name || p.name, s = live.get(x)?.sel;
  if (!s) {
    document.querySelectorAll('input[data-known]:not([data-known=center])').forEach(k => { const l = listOf(k); if (l && ![...l.options].some(o => o.value === name)) l.append(new Option(name, name)); });
    x.value = name; clear(x); x.dispatchEvent(new Event('input', { bubbles: true })); x.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  const key = `${s.name} ${s.dataset.k || ''}`, byName = [...s.options].filter(o => o.value), id = byName.length && byName.every(o => o.value === o.textContent.trim()) ? name : /customer/.test(key) ? p.customer_id : /contract_partner|partner_id|operator|company/.test(key) ? p.id : p.carrier_id;
  if (!id) { toast(`${name}의 구분이 이 칸과 맞지 않습니다. 거래처 관리에서 구분을 확인해 주세요.`, true); return; }
  if (![...s.options].some(o => o.value === String(id))) s.add(new Option(name, id));
  s.value = id; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true }));
}

/* ---------- 목록이 달린 입력 칸 (표 안의 칸): <input list="…" data-known="customer|carrier|center"> ----------
 * 브라우저 기본 목록 대신 combo 와 같은 모양의 목록을 띄우고, 목록에 있는 이름만 받음. data-was = 이미 저장된 이름(여럿이면 줄바꿈): 주황색으로 알리기만 하고 저장은 막지 않음 */
const known = x => x.matches?.('input[data-known]') && !x.disabled && !x.readOnly;
const listOf = x => document.getElementById(x.dataset.list || x.getAttribute('list') || '-');
const names = x => [...(listOf(x)?.options || [])].map(o => o.value);
const check = x => {
  const v = x.value.trim();
  if (!v) { clear(x); return true; }
  const all = names(x), hit = all.includes(v) ? v : all.find(n => plain(n) === plain(v)), old = (x.dataset.was || '').split('\n').includes(v);
  if (hit) { if (x.value !== hit) x.value = hit; clear(x); return true; }
  paint(x, !old);
  return old;
};
document.addEventListener('change', e => { if (known(e.target)) check(e.target); }, true); // 화면이 값을 읽기 전에 등록된 이름으로 맞춤
document.addEventListener('input', e => { if (known(e.target) && e.target.dataset.miss) clear(e.target); }, true);
document.addEventListener('focusout', e => { if (!known(e.target)) return; shut(); if (!check(e.target)) tell(e.target.value.trim()); }, true);
let pop = null; // 지금 띄운 목록 { x, el, items, on }
const shut = () => { pop?.el.remove(); pop = null; };
const put = () => {
  if (!pop?.x.isConnected) return shut();
  const r = pop.x.getBoundingClientRect(), below = innerHeight - r.bottom - 12, up = below < 200 && r.top > below;
  pop.el.style.cssText = `position:fixed;z-index:200;left:${r.left}px;right:auto;width:${Math.max(r.width, 220)}px;max-height:${Math.min(300, up ? r.top - 12 : below)}px;${up ? `top:auto;bottom:${innerHeight - r.top + 4}px` : `top:${r.bottom + 4}px`}`;
};
const light = i => { pop.on = i; [...pop.el.children].forEach((c, k) => c.classList.toggle('on', k === i)); pop.el.children[i]?.scrollIntoView({ block: 'nearest' }); };
function show(x) {
  const v = plain(x.value), all = [...new Set(names(x))], q = all.some(n => plain(n) === v) ? '' : v, items = all.filter(n => plain(n).includes(q));
  if (q) items.sort((a, b) => plain(b).startsWith(q) - plain(a).startsWith(q));
  if (pop?.x !== x) { shut(); const el = document.createElement('div'); el.className = 'pl-suggest'; (x.closest('.modal-bg') || document.body).append(el); pop = { x, el }; el.addEventListener('mousedown', e => e.preventDefault()); el.addEventListener('click', e => { const o = e.target.closest('[data-i]'); if (o) take(pop.items[+o.dataset.i]); }); }
  pop.items = items;
  pop.el.innerHTML = items.length ? items.map((n, i) => `<div class="pl-opt" data-i="${i}"><b>${esc(n)}</b></div>`).join('') : '<div class="pl-opt" style="cursor:default"><span class="pl-ad" style="white-space:normal">맞는 이름이 없습니다</span></div>';
  put(); light(q ? (items.length ? 0 : -1) : items.findIndex(n => plain(n) === v));
}
const take = n => { const x = pop.x; shut(); x.value = n; clear(x); x.dispatchEvent(new Event('input', { bubbles: true })); shut(); x.dispatchEvent(new Event('change', { bubbles: true })); };
document.addEventListener('focusin', e => { if (known(e.target)) { e.target.select(); show(e.target); } });
document.addEventListener('input', e => { if (known(e.target) && document.activeElement === e.target) show(e.target); });
document.addEventListener('click', e => { if (known(e.target) && !pop) show(e.target); });
document.addEventListener('scroll', e => { if (pop && !pop.el.contains(e.target)) put(); }, true);
addEventListener('resize', () => pop && put());
document.addEventListener('keydown', e => {
  if (!pop || e.target !== pop.x || e.isComposing) return;
  const eat = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (e.key === 'ArrowDown') { eat(); light(Math.min(pop.on + 1, pop.items.length - 1)); }
  else if (e.key === 'ArrowUp') { eat(); light(Math.max(pop.on - 1, 0)); }
  else if (e.key === 'Escape') { eat(); shut(); }
  else if (e.key === 'Enter') { eat(); if (pop.on >= 0) take(pop.items[pop.on]); else if (!check(e.target)) tell(e.target.value.trim()); }
  else if (e.key === 'Tab' && pop.on >= 0 && e.target.value.trim()) take(pop.items[pop.on]);
}, true);

/* ---------- 저장 막기 ---------- */
const seen = x => !!x.offsetParent;
const where = x => x.getAttribute('aria-label') || [...(x.closest('.field')?.childNodes || [])].map(n => n.nodeType === 3 || n.matches?.('span:not([data-nm]):not(.sub)') && !n.querySelector('input') ? n.textContent.trim() : '').find(Boolean)?.replace(/\s*\(?필수\)?$/, '') || '';
/** 창(없으면 화면)에서 맞지 않는 이름이 남은 칸. 칸을 떠나지 않고 바로 저장을 눌러도 지금 적힌 글자로 봄 */
function badIn(box) {
  const mine = x => seen(x) && (box !== document || !x.closest('.modal'));
  for (const x of box.querySelectorAll('input[role=combobox]')) if (mine(x)) live.get(x)?.settle();
  for (const x of box.querySelectorAll('input[data-known]')) if (mine(x) && known(x)) check(x);
  return [...box.querySelectorAll('input[data-miss]')].find(mine);
}
const stop = (e, box) => {
  const bad = badIn(box);
  if (!bad) return;
  e.preventDefault(); e.stopImmediatePropagation();
  told = 0; tell(bad.value.trim(), where(bad)); bad.focus(); bad.scrollIntoView({ block: 'nearest' });
};
const SAVE = /저장|등록|확정|넘기기|만들기|올리기|적용|반영|바꾸기|완료|추가정산/;
document.addEventListener('click', e => {
  const b = e.target.closest?.('button, input[type=submit]');
  if (!b || b.closest('[data-nm]') || b.matches('[data-close], .x-btn') || !(b.matches('.btn.primary, [data-ok], [data-save], [data-finish]') || (b.closest('.modal .mf') && SAVE.test(b.textContent)))) return;
  stop(e, b.closest('.modal') || document);
}, true);
// 다른 칸에서 Enter 로 저장할 때
document.addEventListener('submit', e => stop(e, e.target.closest('.modal') || e.target), true);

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

  const key = plain;
  const opts = () => [...sel.options].map(o => ({ o, value: o.value, label: o.textContent.trim(), group: o.parentElement?.tagName === 'OPTGROUP' ? o.parentElement.label : '', ...words(o) }));
  const words = el => { const w = el.value ? [o.extra(el)].flat().map(x => String(x ?? '')) : ['']; return { more: w[0], hay: w.join('|') }; };
  const clean = () => clear(text);
  const current = () => sel.options[sel.selectedIndex];
  const show = () => { clean(); const c = current(); text.value = text.title = c && c.value ? c.textContent.trim() : ''; const e = c && !c.value ? c.textContent.trim() : ''; text.placeholder = e && (sel.disabled || !/^(선택|고르기|골라 주세요|고르세요)$/.test(e)) ? e : sel.disabled ? '' : o.placeholder; };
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
    paint(text, true);
  };
  live.set(text, { sel, settle: () => { if (!text.disabled && !text.dataset.miss && text.value.trim() !== (current()?.value ? current().textContent.trim() : '')) settle(); } });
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
