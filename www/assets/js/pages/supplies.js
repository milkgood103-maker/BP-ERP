// 비품 구매 (12-23 사용자: 구글 시트 "비품 구매 요청 리스트" 참조). 요청 → 구매 입력 → 도착 확인이 한 줄. PC 는 표, 휴대폰은 카드
import { combo } from '../combo.js';
import { api, can, esc, fail, formData, icon, md, modal, num, options, showErrors, today, toast, won } from '../core.js';
import { isMobile } from '../mobile.js';
import { guessBills, guessCenter, parseSupplies } from '../supply-import.js';
import { download, makeStyledXlsx, readBook } from '../xlsx.js';

export const OWN = 'BP프렌즈';
const STATUS = { wait: ['구매 대기', 'orange'], bought: ['도착 대기', 'navy'], arrived: ['도착', 'green'], rejected: ['구매 안 함', ''] };
const TABS = [['wait', '구매 대기'], ['bought', '도착 대기'], ['nocost', '구매 내역 없음'], ['', '모두'], ['arrived', '도착'], ['rejected', '구매 안 함']];
const LATE = 3; // 요청하고 이만큼 지나도 안 샀으면 주황 (시트의 요청→구매는 대부분 0~4일)
const day = s => s ? md(`${s} 00:00:00`) : '';
const names = (meta, kind) => meta.options.filter(o => o.kind === kind && o.active).map(o => o.name);
const named = list => list.map(x => ({ id: x, name: x }));
const month = (n = 0) => { const [y, m] = today().split('-').map(Number), x = new Date(Date.UTC(y, m - 1 + n, 1)), e = new Date(Date.UTC(y, m + n, 0)); return [x.toISOString().slice(0, 10), e.toISOString().slice(0, 10)]; };
const RANGES = { this: ['이번 달', () => month()], last: ['지난달', () => month(-1)], year: ['올해', () => [`${today().slice(0, 4)}-01-01`, `${today().slice(0, 4)}-12-31`]] };
const f = { tab: null, from: '', to: '', center: '', bill: '', q: '' }; // 다른 화면에 다녀와도 조건을 그대로

export async function render(page, actions) {
  const manage = can('supply.manage');
  let meta = await api('/supplies/meta'), r, seq = 0;
  f.tab ??= manage ? 'wait' : '';
  if (!f.from) [f.from, f.to] = RANGES.year[1]();

  actions.innerHTML = `${manage && !isMobile() ? `<button type="button" class="btn" data-import>시트 가져오기</button><button type="button" class="btn" data-options>품목·센터</button><button type="button" class="btn" data-excel>${icon.down}엑셀</button>` : ''}
    <button type="button" class="btn${isMobile() ? '' : ' primary'}" data-new>${icon.plus}비품 요청</button>`;
  const on = (sel, fn) => actions.querySelector(sel)?.addEventListener('click', fn);
  on('[data-new]', () => ask());
  on('[data-import]', importSheet);
  on('[data-options]', optionsModal);
  on('[data-excel]', excel);

  page.innerHTML = `<div class="filters${isMobile() ? ' m-filters' : ''}">
      <div class="seg" role="group" aria-label="상태" data-tabs></div>
      <div class="filters" data-period><div class="seg" role="group" aria-label="요청일 빠른 선택">${Object.entries(RANGES).map(([k, [l]]) => `<button type="button" data-range="${k}">${l}</button>`).join('')}</div>
        <label class="field inline">요청일 시작<input type="date" class="inp sm" name="from"></label><label class="field inline">끝<input type="date" class="inp sm" name="to"></label></div>
      <div class="${isMobile() ? 'grid g2' : 'filters'}"><label class="field inline">센터<select class="inp sm" name="center"></select></label>
      <label class="field inline">청구처<select class="inp sm" name="bill"></select></label></div>
      <label class="field inline">찾기<input type="search" class="inp sm" name="q" placeholder="품목, 비고, 신청자, 쇼핑몰"></label>
    </div><div data-list></div>`;
  const box = page.querySelector('[data-list]');
  fillFilters();
  page.querySelectorAll('.filters [name]').forEach(el => {
    let t;
    el.addEventListener(el.type === 'search' ? 'input' : 'change', () => { f[el.name] = el.value; clearTimeout(t); t = setTimeout(load, el.type === 'search' ? 250 : 0); });
  });
  page.querySelectorAll('[data-range]').forEach(b => { b.onclick = () => { [f.from, f.to] = RANGES[b.dataset.range][1](); fillFilters(); load(); }; });

  function fillFilters() {
    const set = (k, html) => { const el = page.querySelector(`.filters [name=${k}]`); if (html != null) el.innerHTML = html; el.value = f[k]; if (el.value !== f[k]) f[k] = el.value; };
    set('from'); set('to'); set('q');
    set('center', options(named(meta.options.filter(o => o.kind === 'center').map(o => o.name)), f.center, { empty: '전체' }));
    set('bill', `<option value="">전체</option><option value="own">${OWN} (당사 부담)</option><option value="customers">고객사 청구 전체</option>${options(named(meta.bills), f.bill)}`);
  }
  async function load() {
    const mine = ++seq;
    try {
      const got = await api('/supplies', { query: { status: f.tab, from: f.from, to: f.to, center: f.center, bill: f.bill, q: f.q } });
      if (mine !== seq) return; // 늦게 온 앞의 답은 버림
      r = got; draw();
    } catch (e) { fail(e); }
  }
  async function again(msg) { if (msg) toast(msg); meta = await api('/supplies/meta'); fillFilters(); await load(); window.dispatchEvent(new Event('bp:supplies')); }

  function draw() {
    const n = { ...r.counts, '': r.counts.total };
    page.querySelector('[data-tabs]').innerHTML = TABS.filter(([k]) => k !== 'nocost' || n.nocost || f.tab === k)
      .map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${f.tab === k}">${l} ${n[k] ?? 0}</button>`).join('');
    page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { f.tab = b.dataset.tab; load(); }; });
    page.querySelector('[data-period]').hidden = ['wait', 'bought', 'nocost'].includes(f.tab);
    page.querySelectorAll('[data-range]').forEach(b => b.setAttribute('aria-pressed', String(RANGES[b.dataset.range][1]().join() === [f.from, f.to].join())));
    const hint = { wait: '아직 사지 않은 요청입니다. 날짜와 상관없이 모두 보입니다.', bought: '샀지만 도착을 확인하지 않은 비품입니다. 받은 사람이 [도착]을 눌러 주세요.', nocost: '도착했다고 적혀 있지만 구매일·금액이 없어 비용에 빠져 있습니다. 줄을 눌러 구매 내역을 채워 주세요.' }[f.tab];
    const none = { wait: '구매를 기다리는 요청이 없습니다.', bought: '도착을 기다리는 비품이 없습니다.' }[f.tab] || '이 조건의 비품이 없습니다.';
    box.innerHTML = `${isMobile() ? `<div class="m-list">${hint ? `<span class="sub">${hint}</span>` : ''}${r.items.map(card).join('') || `<div class="empty">${none}</div>`}</div>`
      : `<section class="card">${hint ? `<div class="card-h"><span class="sub">${hint}</span></div>` : ''}${r.items.length ? table() : `<div class="empty">${none}</div>`}</section>`}
      ${r.items.length === 2000 ? '<span class="sub">2,000줄까지만 보입니다. 기간을 줄여 주세요.</span>' : ''}`;
    const get = el => r.items.find(x => x.id === Number(el.dataset.id));
    box.querySelectorAll('[data-row]').forEach(el => { el.onclick = e => { if (!e.target.closest('a, [data-do]')) detail(get(el)); }; });
    box.querySelectorAll('[data-do]').forEach(b => { b.onclick = () => (b.dataset.do === 'buy' ? buy : arrive)(get(b)); });
  }

  const act = x => x.status === 'wait' && manage ? `<button type="button" class="btn sm" data-do="buy" data-id="${x.id}">구매 입력</button>`
    : x.status === 'bought' ? `<button type="button" class="btn sm" data-do="arrive" data-id="${x.id}">도착</button>` : '';
  const link = x => x.url ? ` <a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">상품 보기</a>` : '';
  const pill = x => `<span class="pill ${STATUS[x.status][1]}">${STATUS[x.status][0]}</span>`;
  const age = x => x.wait_days == null ? '' : `<span class="sub${x.wait_days >= LATE ? ' o' : ''}">${x.wait_days ? `${x.wait_days}일째` : '오늘 요청'}</span>`;
  const took = x => [x.buy_days != null && `구매 ${x.buy_days}일`, x.ship_days != null && `배송 ${x.ship_days}일`].filter(Boolean).join(' · ');

  function table() {
    const sum = k => r.items.reduce((a, x) => a + (x[k] || 0), 0), bought = !['wait', 'rejected'].includes(f.tab);
    const cost = manage && bought;
    return `<div class="scroll-x"><table class="t sup-l"><thead><tr><th>상태</th><th>요청일</th><th>센터</th><th>신청자</th><th>청구처</th><th>품목</th><th class="r">요청</th>
      ${bought ? `<th>구매</th><th class="r">구매 수량</th>${cost ? '<th class="r">금액</th><th class="r">개당</th>' : ''}<th>도착</th>` : f.tab === 'rejected' ? '<th>이유</th>' : ''}<th></th></tr></thead><tbody>
      ${r.items.map(x => `<tr class="click" data-row data-id="${x.id}"><td><div class="stack">${pill(x)}${age(x)}</div></td><td>${day(x.asked_on)}</td><td>${esc(x.center)}</td><td>${esc(x.asked_by)}</td>
        <td>${x.own_bill ? `<span class="sub">${OWN}</span>` : `<b style="color:var(--navy)">${esc(x.bill)}</b>`}</td>
        <td class="wrap"><b>${esc(x.item)}</b>${link(x)}${x.note ? `<div class="sub">${esc(x.note)}</div>` : ''}</td><td class="r">${num(x.qty)}</td>
        ${bought ? `<td><div class="stack"><span>${day(x.bought_on)}</span><span class="sub">${esc(x.shop || '')}</span></div></td><td class="r">${num(x.buy_qty)}</td>
          ${cost ? `<td class="r"><b>${x.amount == null ? '' : won(x.amount)}</b>${x.shipping && x.price != null ? `<div class="sub">배송비 ${won(x.shipping)}</div>` : ''}</td><td class="r">${num(x.unit)}</td>` : ''}
          <td><div class="stack"><span>${day(x.arrived_on)}</span><span class="sub">${took(x)}</span></div></td>` : f.tab === 'rejected' ? `<td class="wrap">${esc(x.buy_note || '')}</td>` : ''}
        <td class="r">${act(x)}</td></tr>`).join('')}</tbody>
      ${cost ? `<tfoot><tr><td colspan="7">합계 ${r.items.length}건</td><td></td><td class="r">${num(sum('buy_qty'))}</td><td class="r">${won(sum('amount'))}</td><td></td><td></td><td></td></tr></tfoot>` : ''}</table></div>`;
  }
  function card(x) {
    return `<div class="m-card" data-row data-id="${x.id}"><span class="m-row"><b class="m-cust">${esc(x.item)}${x.qty ? ` · ${num(x.qty)}개` : ''}</b>${age(x)}${pill(x)}</span>
      ${x.note || x.url ? `<span class="sub">${esc(x.note || '')}${link(x)}</span>` : ''}
      <span class="sub">${day(x.asked_on)} · ${esc(x.center)} · ${esc(x.asked_by)}${x.own_bill ? '' : ` · 청구 ${esc(x.bill)}`}</span>
      ${x.bought_on || x.price != null ? `<span class="m-row sub"><span class="m-grow">${day(x.bought_on)} ${esc(x.shop || '')} ${x.buy_qty ? `${num(x.buy_qty)}개` : ''}${x.arrived_on ? ` · ${day(x.arrived_on)} 도착` : ''}</span>${x.amount == null ? '' : `<b>${won(x.amount)}원</b>`}</span>` : ''}
      ${x.status === 'rejected' && x.buy_note ? `<span class="sub o">이유: ${esc(x.buy_note)}</span>` : ''}${act(x) ? `<span class="m-row">${act(x)}</span>` : ''}</div>`;
  }

  // ───────── 요청 ─────────
  const billOptions = x => `<option value="">${OWN} (당사 부담)</option>${x && !x.customer_id && x.bill_name ? `<option value="name" selected>${esc(x.bill_name)} (거래처에 없음)</option>` : ''}`
    + options(x?.customer_id && !meta.customers.some(c => c.id === x.customer_id) ? [...meta.customers, { id: x.customer_id, name: x.bill }] : meta.customers, x?.customer_id);
  const billValue = (body, x) => { if (body.customer_id === 'name') { body.customer_id = ''; body.bill_name = x.bill_name; } return body; };
  const headForm = (x = {}) => `<div class="grid g2">
      <label class="field">구매 요청일<input type="date" class="inp" name="asked_on" max="${today()}" value="${esc(x.asked_on || today())}"></label>
      <label class="field">센터<select class="inp" name="center">${options(named(withOld(names(meta, 'center'), x.center)), x.center ?? (names(meta, 'center').includes(f.center) ? f.center : meta.my_center), { empty: '선택' })}</select></label>
      ${manage ? `<label class="field">신청자<select class="inp" name="user_id">${x.id && !meta.people.some(p => p.id === x.user_id) ? `<option value="" selected>${esc(x.asked_by)}</option>` : x.id ? '' : '<option value="">나</option>'}${options(meta.people, x.user_id)}</select></label>` : ''}
      <label class="field">청구처<select class="inp" name="customer_id">${billOptions(x)}</select></label></div>`;
  const withOld = (list, old) => old && !list.includes(old) ? [...list, old] : list;
  const lineForm = (x = {}) => `<div class="grid g2"><label class="field">품목<select class="inp" name="item">${options(named(withOld(names(meta, 'item'), x.item)), x.item, { empty: '선택' })}</select></label>
      <label class="field">수량<input class="inp num" name="qty" inputmode="numeric" value="${esc(x.qty ?? '')}"></label></div>
    <label class="field">비고<input class="inp" name="note" maxlength="500" placeholder="예: 12개입 1박스, 큰 사이즈" value="${esc(x.note || '')}"></label>
    <label class="field">상품 주소<input class="inp" name="url" maxlength="1000" inputmode="url" placeholder="https:// (있으면 붙여 넣기)" value="${esc(x.url || '')}"></label><div data-tip class="sub"></div>`;

  /** 품목을 고르면: 같은 센터에 이미 올라온 요청과 지난번 구매를 알려 줌 */
  function bindLine(el, center, self) {
    const item = el.querySelector('[name=item]'), tip = el.querySelector('[data-tip]');
    combo(item, { placeholder: '품목 이름을 적어 찾기' });
    const show = () => {
      const last = meta.last[item.value], open = meta.open.filter(o => o.item === item.value && o.center === center.value && o.id !== self);
      tip.innerHTML = [open.length && `<span class="sub o">이미 올라온 요청이 있습니다: ${open.map(o => `${day(o.asked_on)} ${esc(o.asked_by)} (${STATUS[o.status][0]})`).join(', ')}</span>`,
        last && `지난번 구매: ${day(last.on)} ${esc(last.shop || '')}${last.qty ? ` ${num(last.qty)}개` : ''}${last.unit ? `, 개당 ${num(last.unit)}원` : ''}${last.note ? `, ${esc(last.note)}` : ''}${last.url ? ` <button type="button" class="btn link" data-same style="height:auto">상품 주소 넣기</button>` : ''}`].filter(Boolean).join('<br>');
      tip.querySelector('[data-same]')?.addEventListener('click', () => { el.querySelector('[name=url]').value = last.url; });
    };
    item.addEventListener('change', show); center.addEventListener('change', show); show();
  }

  function ask() {
    let dirty = false;
    const m = modal('비품 요청', `<form style="display:contents">${headForm()}<div data-lines style="display:flex;flex-direction:column;gap:12px"></div><button type="button" class="btn sm" data-add style="align-self:flex-start">${icon.plus}품목 추가</button></form>`,
      { wide: true, canClose: () => !dirty || confirm('적은 내용을 저장하지 않고 닫을까요?'), footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>요청</button>' });
    const form = m.el.querySelector('form'), lines = m.el.querySelector('[data-lines]'), center = form.elements.center;
    combo(form.elements.customer_id, { placeholder: '고객사 이름을 적어 찾기' });
    form.addEventListener('input', () => { dirty = true; });
    const relabel = () => lines.querySelectorAll('[data-line]').forEach((l, i, all) => { l.querySelector('[data-no]').textContent = `품목 ${i + 1}`; l.querySelector('[data-del]').hidden = all.length === 1; });
    const add = () => {
      const el = document.createElement('div');
      el.className = 'm-box'; el.dataset.line = '';
      el.innerHTML = `<div class="sec-t"><span data-no style="flex:1"></span><button type="button" class="btn sm" data-del>빼기</button></div>${lineForm()}`;
      lines.append(el); bindLine(el, center);
      el.querySelector('[data-del]').onclick = () => { el.remove(); relabel(); };
      relabel();
      return el;
    };
    add();
    m.el.querySelector('[data-add]').onclick = () => add().querySelector('input').focus();
    submit(m, form, async () => {
      const head = {}, list = [...lines.children].map(el => Object.fromEntries([...el.querySelectorAll('[name]')].map(i => [i.name, i.value])));
      for (const k of ['asked_on', 'center', 'user_id', 'customer_id']) if (form.elements[k]) head[k] = form.elements[k].value;
      await api('/supplies', { method: 'POST', body: { ...head, lines: list } });
      dirty = false; m.close();
      if (!manage) f.tab = '';
      await again(`비품 ${list.length}건을 요청했습니다.`);
    });
  }

  function submit(m, form, fn) {
    const ok = m.el.querySelector('[data-ok]');
    const send = async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      try { await fn(); } catch (e) { ok.disabled = false; showErrors(form, e); }
    };
    ok.onclick = send;
    form.onsubmit = e => { e.preventDefault(); send(); };
  }

  // ───────── 한 줄 보기 ─────────
  function detail(x) {
    const kv = (k, v) => v ? `<div><span class="sub">${k}</span><span>${v}</span></div>` : '';
    const editable = manage || (x.mine && x.status === 'wait');
    const b = (k, l, c = '') => `<button type="button" class="btn${c}" data-a="${k}">${l}</button>`;
    const m = modal(x.item, `<div class="m-kv" style="display:flex;flex-direction:column;gap:9px">
      ${kv('상태', pill(x) + (x.wait_days != null ? ` ${age(x)}` : ''))}${kv('요청', `${day(x.asked_on)} ${esc(x.asked_by)}${x.qty ? ` · ${num(x.qty)}개` : ''}`)}${kv('센터', esc(x.center))}${kv('청구처', esc(x.own_bill ? `${OWN} (당사 부담)` : x.bill))}
      ${kv('비고', esc(x.note || ''))}${kv('상품', link(x))}
      ${kv('구매', [day(x.bought_on), esc(x.shop || ''), x.buy_qty && `${num(x.buy_qty)}개`].filter(Boolean).join(' · '))}
      ${x.amount == null ? '' : kv('금액', `<b>${won(x.amount)}원</b> <span class="sub">구매가액 ${won(x.price)} + 배송비 ${won(x.shipping)}${x.unit ? `, 개당 ${num(x.unit)}원` : ''}</span>`)}
      ${kv('도착', x.status === 'arrived' ? day(x.arrived_on) || '날짜 모름' : '')}${kv('걸린 날', took(x))}${kv(x.status === 'rejected' ? '이유' : '구매 비고', esc(x.buy_note || ''))}</div>
      <div class="m-acts">${editable ? b('edit', '요청 고치기', ' sm') : ''}${manage && x.status !== 'wait' ? b('undo', x.status === 'arrived' && x.bought_on ? '도착 취소' : '구매 대기로 되돌리기', ' sm') : ''}${editable && ['wait', 'rejected'].includes(x.status) ? b('del', '지우기', ' sm') : ''}</div>`,
    { footer: `<button type="button" class="btn" data-close>닫기</button>${manage && x.status === 'wait' ? b('no', '구매 안 함') : ''}${manage && x.status !== 'rejected' ? b('buy', x.status === 'wait' ? '구매 입력' : '구매 내역 고치기', x.status === 'wait' ? ' primary' : '') : ''}${x.status === 'bought' ? b('arrive', '도착', ' primary') : ''}` });
    const go = { edit, buy, arrive, no: reject,
      undo: () => { if (x.status !== 'bought' || confirm('적어 둔 구매 내역(구매일·금액)이 지워집니다. 되돌릴까요?')) quick(`/supplies/${x.id}/undo`, 'POST', '되돌렸습니다.'); },
      del: () => { if (confirm('이 요청을 지울까요?')) quick(`/supplies/${x.id}`, 'DELETE', '지웠습니다.'); } };
    m.el.querySelectorAll('[data-a]').forEach(el => { el.onclick = () => { m.close(); go[el.dataset.a](x); }; });
  }
  async function quick(path, method, msg) { try { await api(path, { method, body: {} }); await again(msg); } catch (e) { fail(e); load(); } }

  const FOOT = (label = '저장') => `<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>${label}</button>`;
  function edit(x) {
    const m = modal('요청 고치기', `<form style="display:contents">${headForm(x)}${lineForm(x)}</form>`, { footer: FOOT() }), form = m.el.querySelector('form');
    combo(form.elements.customer_id, { placeholder: '고객사 이름을 적어 찾기' });
    bindLine(form, form.elements.center, x.id);
    submit(m, form, async () => { await api(`/supplies/${x.id}`, { method: 'PUT', body: billValue(formData(form), x) }); m.close(); await again('저장했습니다.'); });
  }
  function buy(x) {
    const last = meta.last[x.item], fresh = x.status === 'wait';
    const m = modal(`${x.item} 구매 내역`, `<form style="display:contents"><span class="sub">${day(x.asked_on)} ${esc(x.asked_by)} · ${esc(x.center)}${x.qty ? ` · 요청 ${num(x.qty)}개` : ''}${x.note ? ` · ${esc(x.note)}` : ''}${link(x)}</span>
      <div class="grid g2"><label class="field">구매일<input type="date" class="inp" name="bought_on" max="${today()}" value="${esc(x.bought_on || (fresh ? today() : ''))}"></label>
        <label class="field">쇼핑몰<input class="inp" name="shop" maxlength="50" list="sup-shops" autocomplete="off" value="${esc(x.shop || (fresh ? last?.shop || '' : ''))}"></label>
        <label class="field">구매가액 (원)<input class="inp num" name="price" inputmode="numeric" value="${x.price == null ? '' : won(x.price)}"></label>
        <label class="field">배송비 (원)<input class="inp num" name="shipping" inputmode="numeric" value="${x.shipping ? won(x.shipping) : ''}"></label>
        <label class="field">구매 수량 (낱개)<input class="inp num" name="buy_qty" inputmode="numeric" value="${x.buy_qty == null ? '' : num(x.buy_qty)}"></label>
        <div class="field">합계<div class="ct-v" data-sum></div></div></div>
      <label class="field">구매 비고<input class="inp" name="buy_note" maxlength="500" value="${esc(x.buy_note || '')}"></label>
      <datalist id="sup-shops">${names(meta, 'shop').map(s => `<option value="${esc(s)}">`).join('')}</datalist></form>`, { footer: FOOT() }), form = m.el.querySelector('form');
    const val = k => Number(form.elements[k].value.replace(/\D/g, '')) || 0;
    const sum = () => {
      const total = val('price') + val('shipping'), unit = val('buy_qty') ? total / val('buy_qty') : 0, was = x.status === 'wait' ? last?.unit : null, diff = unit && was ? Math.round((unit / was - 1) * 100) : 0;
      m.el.querySelector('[data-sum]').innerHTML = `<b>${won(total)}원</b>${unit ? ` <span class="sub">개당 ${num(unit)}원</span>` : ''}${was ? `<br><span class="sub${diff >= 10 ? ' o' : ''}">지난번 개당 ${num(was)}원${diff ? ` (${diff > 0 ? '+' : ''}${diff}%)` : ''}</span>` : ''}`;
    };
    for (const k of ['price', 'shipping', 'buy_qty']) form.elements[k].addEventListener('input', e => { const n = e.target.value.replace(/\D/g, ''); e.target.value = n && Number(n).toLocaleString('ko-KR'); sum(); });
    sum();
    submit(m, form, async () => { await api(`/supplies/${x.id}/buy`, { method: 'POST', body: formData(form) }); m.close(); await again('구매 내역을 저장했습니다.'); });
  }
  function arrive(x) {
    const m = modal(`${x.item} 도착`, `<form style="display:contents"><label class="field">도착일<input type="date" class="inp" name="arrived_on" min="${esc(x.bought_on || '')}" max="${today()}" value="${today()}"></label></form>`, { footer: FOOT('도착 확인') }), form = m.el.querySelector('form');
    submit(m, form, async () => { await api(`/supplies/${x.id}/arrive`, { method: 'POST', body: formData(form) }); m.close(); await again('도착을 확인했습니다.'); });
  }
  function reject(x) {
    const m = modal(`${x.item} 구매 안 함`, '<form style="display:contents"><label class="field">신청자가 볼 이유<input class="inp" name="reason" maxlength="500" placeholder="예: 남은 재고가 있음"></label></form>', { footer: FOOT('구매 안 함') }), form = m.el.querySelector('form');
    submit(m, form, async () => { await api(`/supplies/${x.id}/reject`, { method: 'POST', body: formData(form) }); m.close(); await again('구매 안 함으로 바꿨습니다.'); });
  }

  // ───────── 품목·센터·쇼핑몰 ─────────
  function optionsModal() {
    let kind = 'item', changed = false;
    const m = modal('품목·센터·쇼핑몰', '<div class="seg" role="group" aria-label="종류" style="align-self:flex-start"></div><div data-body></div>', { onClose: () => { if (changed) again(); } });
    const show = () => {
      m.el.querySelector('.seg').innerHTML = [['item', '품목'], ['center', '센터'], ['shop', '쇼핑몰']].map(([k, l]) => `<button type="button" data-k="${k}" aria-pressed="${k === kind}">${l}</button>`).join('');
      m.el.querySelectorAll('[data-k]').forEach(b => { b.onclick = () => { kind = b.dataset.k; show(); }; });
      const row = o => `<form class="m-row" data-id="${o.id || ''}"><input class="inp sm" name="name" maxlength="50" aria-label="이름" value="${esc(o.name || '')}" placeholder="${o.id ? '' : '새 이름'}">${o.id ? `<label class="m-row sub" style="flex:none"><input type="checkbox" name="active"${o.active ? ' checked' : ''}>사용</label>` : ''}<button class="btn sm">${o.id ? '저장' : '추가'}</button>${o.id ? '<button type="button" class="btn sm" data-del>삭제</button>' : ''}</form>`;
      m.el.querySelector('[data-body]').innerHTML = `<div style="display:flex;flex-direction:column;gap:8px">${row({})}<span class="sub">이름을 바꾸면 지난 내역도 새 이름으로 바뀝니다. 사용을 끄거나 삭제해도 지난 내역은 그대로입니다.</span>${meta.options.filter(o => o.kind === kind).map(row).join('')}</div>`;
      m.el.querySelectorAll('form').forEach(fm => {
        const save = async (path, opt, msg) => { try { await api(path, opt); changed = true; meta = await api('/supplies/meta'); toast(msg); show(); } catch (err) { showErrors(fm, err); } };
        fm.onsubmit = e => { e.preventDefault(); save('/supplies/options', { method: 'POST', body: { kind, id: fm.dataset.id, ...formData(fm) } }, '저장했습니다.'); };
        fm.querySelector('[data-del]')?.addEventListener('click', () => {
          const o = meta.options.find(x => x.id === Number(fm.dataset.id));
          if (confirm(`"${o.name}"을(를) 목록에서 삭제할까요? 되돌릴 수 없습니다.`)) save(`/supplies/options/${o.id}`, { method: 'DELETE' }, '삭제했습니다.');
        });
      });
    };
    show();
  }

  // ───────── 시트 가져오기 ─────────
  function importSheet() {
    let rows = [];
    const m = modal('구글 시트 가져오기', `<div class="sub" style="line-height:1.6">"BP_비품 구매 요청 리스트"를 엑셀(.xlsx)로 내려받아 올려 주세요. 같은 줄은 두 번 들어가지 않습니다. 전에 가져온 줄이 아직 구매 대기이면 시트에 새로 적은 구매 내역만 채웁니다.</div>
      <input type="file" class="inp" accept=".xlsx" aria-label="엑셀 파일" style="padding-top:8px"><div data-out style="display:flex;flex-direction:column;gap:14px"></div>`, { wide: true, footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok disabled>가져오기</button>' });
    const out = m.el.querySelector('[data-out]'), ok = m.el.querySelector('[data-ok]');
    const send = async commit => {
      const pick = k => Object.fromEntries([...out.querySelectorAll(`[data-map=${k}]`)].map(s => [s.dataset.from, s.value])), centers = pick('center'), bills = pick('bill');
      const body = rows.map(({ bill, ...x }) => ({ ...x, center: centers[x.raw_center], ...(bills[bill].startsWith('name:') ? { bill_name: bills[bill].slice(5) } : { customer_id: bills[bill] }) }));
      const sum = { added: 0, filled: 0, same: 0, amount: 0 };
      for (let i = 0; i < body.length; i += 200) for (const [k, v] of Object.entries(await api('/supplies/import', { method: 'POST', body: { rows: body.slice(i, i + 200), commit } }))) sum[k] += v;
      return sum;
    };
    const check = async () => {
      ok.disabled = true;
      const s = await send(false), n = st => rows.filter(x => x.status === st).length;
      out.querySelector('[data-res]').innerHTML = `<b>새로 넣을 줄 ${s.added}건</b>${s.filled ? `, 구매 내역을 채울 줄 ${s.filled}건` : ''}${s.same ? `, 이미 있는 줄 ${s.same}건` : ''} · 금액 <b>${won(s.amount)}원</b><br><span class="sub">시트 전체 ${rows.length}건: 구매함 ${n('arrived')} · 구매 대기 ${n('wait')} · 구매 안 함 ${n('rejected')}. 시트에는 도착일이 없어 산 줄은 도착으로 넣고 날짜는 비워 둡니다.</span>`;
      ok.disabled = !(s.added + s.filled);
    };
    m.el.querySelector('[type=file]').onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      ok.disabled = true; out.innerHTML = '<div class="empty">읽는 중…</div>';
      try {
        const got = parseSupplies(await readBook(file));
        rows = got.rows;
        if (!rows.length) throw new Error('비품 요청 줄을 찾지 못했습니다. 머리글에 구매요청일과 품목명이 있는 시트인지 확인해 주세요.');
        const uniq = k => [...new Set(rows.map(x => x[k]))], bills = uniq('bill'), guess = guessBills(bills, meta.customers), centers = names(meta, 'center');
        const count = (k, v) => `<span class="sub">${rows.filter(x => x[k] === v).length}건</span>`;
        out.innerHTML = `${got.bad.length ? `<div class="notice"><div>빠진 칸이 있어 넣지 않는 줄: ${got.bad.map(esc).join(', ')}</div></div>` : ''}<div class="grid g2" style="align-items:start">
          <div class="scroll-x"><table class="t"><thead><tr><th>시트의 센터</th><th>ERP 센터</th></tr></thead><tbody>${uniq('raw_center').map(c => `<tr><td>${esc(c)} ${count('raw_center', c)}</td><td><select class="inp sm" data-map="center" data-from="${esc(c)}">${options(named(withOld(centers, guessCenter(c))), guessCenter(c))}</select></td></tr>`).join('')}</tbody></table></div>
          <div class="scroll-x"><table class="t"><thead><tr><th>시트의 청구처</th><th>ERP 청구처</th></tr></thead><tbody>${bills.map(b => `<tr><td>${esc(b || '빈칸')} ${count('bill', b)}</td><td><select class="inp sm" data-map="bill" data-from="${esc(b)}"><option value="">${OWN} (당사 부담)</option>${guess[b].startsWith('name:') ? `<option value="${esc(guess[b])}" selected>${esc(guess[b].slice(5))} (거래처에 없음, 이름만)</option>` : ''}${options(meta.customers, guess[b])}</select></td></tr>`).join('')}</tbody></table></div></div>
          <div class="notice navy"><div data-res>확인하는 중…</div></div>`;
        out.querySelectorAll('select').forEach(s => { s.onchange = () => check().catch(fail); });
        await check();
      } catch (err) { out.innerHTML = `<div class="notice"><div>${esc(err.message)}</div></div>`; }
    };
    ok.onclick = async () => {
      ok.disabled = true;
      try { const s = await send(true); m.close(); f.tab = ''; await again(`${s.added + s.filled}건을 가져왔습니다.`); } catch (e) { ok.disabled = false; fail(e); }
    };
  }

  function excel() {
    if (!r?.items.length) return toast('내려받을 줄이 없습니다.', true);
    const h = v => ({ v, s: 'head' }), c = v => ({ v, s: 'cell' }), n = v => ({ v, s: 'num' });
    const rows = [['상태', '요청일', '센터', '신청자', '청구처', '품목', '요청 수량', '비고', '구매일', '쇼핑몰', '구매 수량', '구매가액', '배송비', '합계', '개당 단가', '도착일', '구매 비고'].map(h),
      ...r.items.map(x => [c(STATUS[x.status][0]), c(x.asked_on), c(x.center), c(x.asked_by), c(x.bill), c(x.item), n(x.qty), c(x.note), c(x.bought_on), c(x.shop), n(x.buy_qty), n(x.price), n(x.price == null ? null : x.shipping), n(x.amount), n(x.unit), c(x.arrived_on), c(x.buy_note)])];
    const tab = TABS.find(([k]) => k === f.tab)[1];
    download(makeStyledXlsx(rows, { sheet: '비품 구매', widths: [11, 12, 12, 10, 16, 16, 9, 26, 12, 13, 9, 12, 10, 12, 10, 12, 20], landscape: true }), `비품구매_${tab.replace(/ /g, '')}_${today()}.xlsx`);
  }

  await load(); // 위의 도우미(const)가 모두 준비된 뒤에 그림
}
