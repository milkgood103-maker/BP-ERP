// 비품 구매 (12-23 사용자: 구글 시트 "비품 구매 요청 리스트" 참조). 요청 → 구매 입력 → 도착 확인이 한 줄. PC 는 표, 휴대폰은 카드
import { combo } from '../combo.js';
import { api, can, esc, fail, formData, icon, md, modal, num, options, showErrors, state, today, toast, won } from '../core.js';
import { isMobile } from '../mobile.js';
import { SETTLED } from './settlement-extras.js';
import { copyText } from '../share.js';
import { bindSignature, signatureField } from '../signature.js';
import { receiptModal } from '../supply-receipt.js';
import { arriveModal, askTrack, canAsk, CATEGORIES, photoGrid, stagePhotos, trackLink, trackLog, trackPill } from '../supply-parts.js';
import { download, makeStyledXlsx } from '../xlsx.js';

export const OWN = 'BP프렌즈';
// 12-24 사용자가 정한 다섯 단계. 구매확정(ordered)과 도착대기(shipping)는 저장된 상태(bought)가 같고 택배 정보가 있는지로 나뉨
const STAGE = { wait: ['구매대기', 'orange'], ordered: ['구매확정', 'violet'], shipping: ['도착대기', 'navy'], arrived: ['도착완료', 'green'], rejected: ['승인취소', ''] };
const OPEN = ['wait', 'ordered', 'shipping', 'nocost']; // 기간과 상관없이 끝날 때까지 보이는 탭
const TABS = [['', '전체'], ['wait', '구매대기'], ['ordered', '구매확정'], ['shipping', '도착대기'], ['arrived', '도착완료'], ['rejected', '승인취소'], ['nocost', '구매 내역 없음']];
const NAVER = ['네이버쇼핑', 'https://shopping.naver.com/']; // 쇼핑몰·상품 주소를 따로 고르지 않을 때 (12-24 사용자)
const LATE = 3; // 요청하고 이만큼 지나도 안 샀으면 주황 (시트의 요청→구매는 대부분 0~4일)
const day = s => s ? md(`${s} 00:00:00`) : '';
const names = (meta, kind) => meta.options.filter(o => o.kind === kind && o.active).map(o => o.name);
const named = list => list.map(x => ({ id: x, name: x }));
const month = (n = 0) => { const [y, m] = today().split('-').map(Number), x = new Date(Date.UTC(y, m - 1 + n, 1)), e = new Date(Date.UTC(y, m + n, 0)); return [x.toISOString().slice(0, 10), e.toISOString().slice(0, 10)]; };
/** 고객사에 청구하는 건의 정산 상태 (2027-01-02 사용자). 당사 부담이거나 구매 전이면 없음 */
const settledPill = x => x.settled ? `<span class="pill ${SETTLED[x.settled.state][1]}" title="${x.settled.line ? '정산서 출력에 비품구매 항목이 있는 달' : x.settled.ym ? `${esc(x.settled.ym)} 기타 정산` : '정산 검증에서 아직 처리하지 않음'}">${SETTLED[x.settled.state][0]}</span>` : '';
const RANGES = { all: ['전체 기간', () => ['', '']], this: ['이번 달', () => month()], last: ['지난달', () => month(-1)], year: ['올해', () => [`${today().slice(0, 4)}-01-01`, `${today().slice(0, 4)}-12-31`]] };
const f = { tab: '', from: '', to: '', center: '', bill: '', category: '', settled: '', q: '' }; // 다른 화면에 다녀와도 조건을 그대로

export async function render(page, actions) {
  const manage = can('supply.manage'), login = can('supply.login');
  let meta = await api('/supplies/meta'), r, seq = 0;

  actions.innerHTML = `${manage && !isMobile() ? `<button type="button" class="btn" data-options>품목·센터</button><button type="button" class="btn" data-excel>${icon.down}엑셀</button>` : ''}${isMobile() ? '' : '<button type="button" class="btn" data-mail>승인 요청 메일</button>'}
    <button type="button" class="btn${isMobile() ? '' : ' primary'}" data-new>${icon.plus}비품 요청</button>`;
  const on = (sel, fn) => actions.querySelector(sel)?.addEventListener('click', fn);
  on('[data-new]', () => ask());
  on('[data-mail]', () => mail());
  on('[data-options]', optionsModal);
  on('[data-excel]', excel);

  page.innerHTML = `<div class="filters${isMobile() ? ' m-filters' : ''}">
      <div class="seg" role="group" aria-label="상태" data-tabs></div>
      <div class="filters" data-period><div class="seg" role="group" aria-label="요청일 빠른 선택">${Object.entries(RANGES).map(([k, [l]]) => `<button type="button" data-range="${k}">${l}</button>`).join('')}</div>
        <div class="${isMobile() ? 'grid g2' : 'filters'}"><label class="field inline">요청일 시작<input type="date" class="inp sm" name="from"></label><label class="field inline">끝<input type="date" class="inp sm" name="to"></label></div></div>
      <div class="${isMobile() ? 'grid g2' : 'filters'}"><label class="field inline">센터<select class="inp sm" name="center"></select></label>
      <label class="field inline">청구처<select class="inp sm" name="bill"></select></label>
      <label class="field inline">카테고리<select class="inp sm" name="category">${options([...CATEGORIES, { id: 'none', name: '미분류' }], f.category, { empty: '전체' })}</select></label></div>
      <label class="field inline">고객사 정산<select class="inp sm" name="settled">${options(Object.entries(SETTLED).map(([id, [name]]) => ({ id, name })), f.settled, { empty: '전체' })}</select></label>
      <label class="field inline">찾기<input type="search" class="inp sm" name="q" placeholder="품목, 비고, 신청자, 쇼핑몰, 운송장"></label>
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
      const got = await api('/supplies', { query: { status: f.tab, from: f.from, to: f.to, center: f.center, bill: f.bill, category: f.category, q: f.q } });
      if (mine !== seq) return; // 늦게 온 앞의 답은 버림
      r = got;
      if (f.settled) r.items = r.items.filter(x => x.settled?.state === f.settled);
      draw();
    } catch (e) { fail(e); }
  }
  async function again(msg) { if (msg) toast(msg); meta = await api('/supplies/meta'); fillFilters(); await load(); window.dispatchEvent(new Event('bp:supplies')); }

  function draw() {
    const n = { ...r.counts, '': r.counts.total };
    page.querySelector('[data-tabs]').innerHTML = TABS.filter(([k]) => k !== 'nocost' || n.nocost || f.tab === k)
      .map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${f.tab === k}">${l} ${n[k] ?? 0}</button>`).join('');
    page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { f.tab = b.dataset.tab; load(); }; });
    page.querySelector('[data-period]').hidden = OPEN.includes(f.tab);
    page.querySelectorAll('[data-range]').forEach(b => b.setAttribute('aria-pressed', String(RANGES[b.dataset.range][1]().join() === [f.from, f.to].join())));
    const hint = { wait: '아직 사지 않은 요청입니다. 날짜와 상관없이 모두 보입니다.', ordered: '샀지만 운송장번호를 넣기 전입니다. 번호가 나오면 [택배사 선택]에 적어 주세요. 운송장 없이 받은 비품은 바로 [도착]을 누르면 됩니다.', shipping: '운송장번호를 넣은 비품입니다. 받은 사람이 [도착]을 눌러 주세요.', nocost: '도착했다고 적혀 있지만 구매일·금액이 없어 비용에 빠져 있습니다. 줄을 눌러 구매 내역을 채워 주세요.' }[f.tab];
    const none = { wait: '구매를 기다리는 요청이 없습니다.', ordered: '운송장번호를 기다리는 비품이 없습니다.', shipping: '도착을 기다리는 비품이 없습니다.' }[f.tab] || '이 조건의 비품이 없습니다.';
    box.innerHTML = `${isMobile() ? `<div class="m-list">${hint ? `<span class="sub">${hint}</span>` : ''}${r.items.map(card).join('') || `<div class="empty">${none}</div>`}</div>`
      : `<section class="card">${hint ? `<div class="card-h"><span class="sub">${hint}</span></div>` : ''}${r.items.length ? table() : `<div class="empty">${none}</div>`}</section>`}
      ${r.items.length === 2000 ? '<span class="sub">2,000줄까지만 보입니다. 기간을 줄여 주세요.</span>' : ''}`;
    const get = el => r.items.find(x => x.id === Number(el.dataset.id));
    box.querySelectorAll('[data-row]').forEach(el => { el.onclick = e => { if (!e.target.closest('a, [data-do]')) detail(get(el)); }; });
    box.querySelectorAll('[data-do]').forEach(b => { b.onclick = () => ({ buy, arrive, track, ship, receipt: receiptModal })[b.dataset.do](get(b), b); });
  }

  const act = x => x.status === 'wait' && manage ? `<button type="button" class="btn sm" data-do="buy" data-id="${x.id}">구매 입력</button>`
    : x.status === 'bought' ? `<button type="button" class="btn sm" data-do="arrive" data-id="${x.id}">도착</button>` : '';
  const ask1 = (x, look = '') => canAsk(x, r.tracker) ? `<button type="button" class="btn sm ${look}" data-do="track" data-id="${x.id}">배송 조회</button>` : '';
  const shipBtn = (x, look = '') => manage && x.status === 'bought' ? `<button type="button" class="btn sm ${look}" data-do="ship" data-id="${x.id}">${!x.carrier ? '택배사 선택' : look ? '고치기' : '택배 고치기'}</button>` : '';
  /** 주문할 때는 운송장번호가 없어 구매확정에서 따로 입력하고, 넣으면 도착대기가 됨 (12-24 사용자). 저장하면 바로 한 번 조회 */
  async function ship(x) {
    let others;
    try { others = (await api(`/supplies/${x.id}/ship`)).items; } catch (e) { fail(e); return; }
    const m = modal(`${x.item} 택배사·운송장번호`, `<form style="display:contents"><span class="sub">${day(x.bought_on)} 구매 · ${esc(x.shop || '')} · ${esc(x.center)}${x.order_no ? ` · 주문번호 ${esc(x.order_no)}` : ''}</span>
      <label class="field">택배사<select class="inp" name="carrier">${options(meta.carriers, x.carrier, { empty: '선택' })}</select></label>
      <label class="field">운송장번호<input class="inp" name="tracking_no" maxlength="60" autocomplete="off" value="${esc(x.tracking_no || '')}"></label>
      ${others.length ? `<div class="field"><span>같은 운송장으로 오는 다른 품목</span>${others.map(o => `<label class="m-row" style="font-weight:400"><input type="checkbox" data-also="${o.id}"${o.same && (!o.tracking_no || o.tracking_no === x.tracking_no) ? ' checked' : ''}><span class="m-grow">${esc(o.item)} ${num(o.buy_qty)}개 <span class="sub">${esc(o.center)}${o.same ? ' · 같은 주문번호' : ' · 같은 날 같은 쇼핑몰'}${o.tracking_no ? ` · 지금 ${esc(o.tracking_no)}` : ''}</span></span></label>`).join('')}</div>` : ''}</form>`, { footer: FOOT() }), form = m.el.querySelector('form');
    submit(m, form, async () => {
      const also = [...form.querySelectorAll('[data-also]:checked')].map(c => Number(c.dataset.also)), body = { carrier: form.elements.carrier.value, tracking_no: form.elements.tracking_no.value, also };
      const got = await api(`/supplies/${x.id}/ship`, { method: 'POST', body });
      m.close();
      const many = got.count > 1 ? `${got.count}개 품목에 ` : '';
      const saved = body.carrier ? `${many}택배 정보를 저장했습니다.${x.stage === 'ordered' ? ' 도착대기로 바뀝니다.' : ''}` : '택배 정보를 지웠습니다.';
      await again(saved);
      if (!canAsk({ ...got, status: x.status }, r.tracker)) return;
      try { await askTrack({ id: x.id }); } catch (e) { toast(`${saved} 배송 조회는 하지 못했습니다: ${e.message}`, true); }
      await load();
    });
  }
  async function track(x, b) {
    b.disabled = true;
    try { r.tracker = (await askTrack(x)).tracker; } catch (e) { fail(e); }
    await load(); // 같은 운송장의 다른 품목도 같이 바뀜
  }
  /** 이전 구매일부터 이번 구매일까지. 해가 다르면 연도도 적음 */
  const dated = (s, other) => `${s.slice(0, 4) === other.slice(0, 4) ? '' : `${s.slice(2, 4)}/`}${day(s)}`;
  const cycle = (x, gap = '<br>') => {
    const to = x.bought_on || (x.status === 'wait' ? today() : '');
    if (!to || x.status === 'rejected') return '';
    if (!x.prev_on) return '<span class="sub">첫 구매</span>';
    return x.bought_on ? `<b>${num(x.cycle_days)}일</b>${gap}<span class="sub">${dated(x.prev_on, to)} ~ ${day(to)}</span>` : `<span class="sub">지난 구매 ${dated(x.prev_on, to)}${gap}${num(x.cycle_days)}일 지남</span>`;
  };
  const short = x => x.arrived_qty == null || x.buy_qty == null || x.arrived_qty === x.buy_qty ? '' : `<span class="sub o">${num(x.arrived_qty)}개 받음 (${x.arrived_qty > x.buy_qty ? '+' : ''}${num(x.arrived_qty - x.buy_qty)})</span>`;
  const shots = x => x.photos.length ? `<span class="sub">사진 ${x.photos.length}장</span>` : x.arrived_forced ? '<span class="sub o">사진 없이 강제 완료</span>' : '';
  const link = x => x.url ? ` <a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${isShopUrl(x.url) ? '쇼핑몰 열기' : '상품 보기'}</a>` : '';
  const shopOf = name => meta.options.find(o => o.kind === 'shop' && o.name === name);
  const isShopUrl = url => url === NAVER[1] || meta.options.some(o => o.kind === 'shop' && o.url === url);
  const where = x => x.status === 'wait' && x.shop ? `<div class="sub">${esc(x.shop)}</div>` : '';
  const catOf = item => meta.options.find(o => o.kind === 'item' && o.name === item)?.category || '', catName = item => CATEGORIES.find(c => c.id === catOf(item))?.name || '미분류';
  /** 구매할 때 고른 값이 먼저, 없으면 품목 카테고리 */
  const stocked = x => x.stock == null ? catOf(x.item) === 'goods' : !!x.stock;
  const pill = x => `<span class="pill ${STAGE[x.stage][1]}">${STAGE[x.stage][0]}</span>`;
  const age = x => x.wait_days == null ? '' : `<span class="sub${x.wait_days >= LATE ? ' o' : ''}">${x.wait_days ? `${x.wait_days}일째` : '오늘 요청'}</span>`;
  const mailed = x => x.status === 'wait' && x.mail_at ? `<span class="sub" title="${esc(x.mail_by || '')} ${esc(x.mail_at.slice(0, 16))}">승인 메일 ${day(x.mail_at.slice(0, 10))}</span>` : '';
  const took = x => [x.buy_days != null && `구매 ${x.buy_days}일`, x.ship_days != null && `배송 ${x.ship_days}일`].filter(Boolean).join(' · ');

  function table() {
    const sum = k => r.items.reduce((a, x) => a + (x[k] || 0), 0), bought = !['wait', 'rejected'].includes(f.tab);
    const cost = manage && bought;
    return `<div class="scroll-x"><table class="t sup-l"><thead><tr><th>상태</th><th>요청일</th><th>센터<br>청구처</th><th>품목</th><th class="r">요청</th>
      ${bought ? `<th>구매</th><th class="r">수량</th>${cost ? '<th class="r">금액</th><th class="r">배송비</th><th class="r">합계</th>' : ''}<th>구매 주기</th><th>배송</th><th>도착</th>` : f.tab === 'rejected' ? '<th>이유</th>' : '<th>구매 주기</th>'}<th></th></tr></thead><tbody>
      ${r.items.map(x => `<tr class="click" data-row data-id="${x.id}"><td><div class="stack">${pill(x)}${age(x)}${mailed(x)}</div></td><td><div class="stack"><span>${day(x.asked_on)}</span><span class="sub">${esc(x.asked_by)}</span></div></td><td>${esc(x.center)}<br>${x.own_bill ? `<span class="sub">${OWN}</span>` : `<b style="color:var(--navy)">${esc(x.bill)}</b>${x.settled ? `<br>${settledPill(x)}` : ''}`}</td>
        <td class="wrap"><b>${esc(x.item)}</b>${link(x)}${x.note ? `<div class="sub">${esc(x.note)}</div>` : ''}${where(x)}</td><td class="r">${num(x.qty)}</td>
        ${bought ? `<td><div class="stack"><span>${day(x.bought_on)}</span><span class="sub">${x.status === 'wait' ? '' : esc(x.shop || '')}</span>${manage && x.price != null && (!x.own_bill || x.buy_photos.length) ? `<button type="button" class="btn sm link" data-do="receipt" data-id="${x.id}">영수증</button>` : ''}</div></td><td class="r">${num(x.buy_qty)}</td>
          ${cost ? `<td class="r">${x.price == null ? '' : won(x.price)}</td><td class="r">${x.price == null ? '' : won(x.shipping)}</td><td class="r"><b>${x.amount == null ? '' : won(x.amount)}</b>${x.unit ? `<div class="sub">개당 ${num(x.unit)}</div>` : ''}</td>` : ''}
          <td>${cycle(x)}</td><td><div class="stack">${trackLink(x, meta.carriers, '<br>')}${trackPill(x)}${x.carrier ? `<div class="sup-links">${ask1(x, 'link')}${shipBtn(x, 'link')}</div>` : shipBtn(x)}</div></td>
          <td><div class="stack"><span>${day(x.arrived_on)}</span><span class="sub">${took(x)}</span>${short(x)}${shots(x)}</div></td>` : f.tab === 'rejected' ? `<td class="wrap">${esc(x.buy_note || '')}</td>` : `<td>${cycle(x)}</td>`}
        <td class="r">${act(x)}</td></tr>`).join('')}</tbody>
      ${cost ? `<tfoot><tr><td colspan="5">합계 ${r.items.length}건</td><td></td><td class="r">${num(sum('buy_qty'))}</td><td class="r">${won(sum('price'))}</td><td class="r">${won(r.items.reduce((a, x) => a + (x.price == null ? 0 : x.shipping), 0))}</td><td class="r">${won(sum('amount'))}</td><td></td><td></td><td></td><td></td></tr></tfoot>` : ''}</table></div>`;
  }
  function card(x) {
    return `<div class="m-card" data-row data-id="${x.id}"><span class="m-row"><b class="m-cust">${esc(x.item)}${x.qty ? ` · ${num(x.qty)}개` : ''}</b>${age(x)}${pill(x)}</span>
      ${x.note || x.url ? `<span class="sub">${esc(x.note || '')}${link(x)}</span>` : ''}${where(x)}${mailed(x)}
      <span class="sub">${day(x.asked_on)} · ${esc(x.center)} · ${esc(x.asked_by)}${x.own_bill ? '' : ` · 청구 ${esc(x.bill)}`}</span>${x.settled ? `<span class="m-row">${settledPill(x)}</span>` : ''}
      ${x.bought_on || x.price != null ? `<span class="m-row sub"><span class="m-grow">${day(x.bought_on)} ${esc(x.shop || '')} ${x.buy_qty ? `${num(x.buy_qty)}개` : ''}${x.arrived_on ? ` · ${day(x.arrived_on)} 도착` : ''}</span></span>` : ''}${x.amount == null ? '' : `<span class="m-row"><span class="m-grow sub">금액 ${won(x.price)} + 배송비 ${won(x.shipping)}</span><span>합계 <b>${won(x.amount)}원</b></span></span>`}
      ${cycle(x) ? `<span class="sub">${x.bought_on && x.prev_on ? '구매 주기 ' : ''}${cycle(x, ' · ')}</span>` : ''}${x.carrier ? `<span class="m-row"><span class="m-grow">${trackLink(x, meta.carriers)}</span>${trackPill(x)}</span>` : ''}${short(x)}${shots(x)}
      ${x.status === 'rejected' && x.buy_note ? `<span class="sub o">이유: ${esc(x.buy_note)}</span>` : ''}${act(x) ? `<span class="m-row">${ask1(x)}${shipBtn(x)}${act(x)}</span>` : ''}</div>`;
  }

  // ───────── 요청 ─────────
  const billOptions = x => `<option value="">${OWN} (당사 부담)</option>${x && !x.customer_id && x.bill_name ? `<option value="name" selected>${esc(x.bill_name)} (거래처에 없음)</option>` : ''}`
    + options(x?.customer_id && !meta.customers.some(c => c.id === x.customer_id) ? [...meta.customers, { id: x.customer_id, name: x.bill }] : meta.customers, x?.customer_id);
  const billValue = (body, x) => { if (body.customer_id === 'name') { body.customer_id = ''; body.bill_name = x.bill_name; } return body; };
  const headForm = (x = {}) => `<div class="grid g2">
      <label class="field">구매 요청일<input type="date" class="inp" name="asked_on" max="${today()}" value="${esc(x.asked_on || today())}"></label>
      <label class="field">센터<select class="inp" name="center">${options(named(withOld(names(meta, 'center'), x.center)), x.center ?? (names(meta, 'center').includes(f.center) ? f.center : meta.my_center), { empty: '선택' })}</select></label>
      <label class="field">신청자<input class="inp" value="${esc(x.asked_by || state.user?.name || '')}" disabled style="background:var(--bg);color:var(--text)"></label>
      <label class="field">청구처<select class="inp" name="customer_id">${billOptions(x)}</select></label></div>`;
  const withOld = (list, old) => old && !list.includes(old) ? [...list, old] : list;
  const shopNow = x => x.id ? x.shop || '' : names(meta, 'shop').includes(NAVER[0]) ? NAVER[0] : '';
  const lineForm = (x = {}) => `<div class="grid g2"><label class="field">품목<select class="inp" name="item">${options(named(withOld(names(meta, 'item'), x.item)), x.item, { empty: '선택' })}</select></label>
      <label class="field">수량<input class="inp num" name="qty" inputmode="numeric" value="${esc(x.qty ?? '')}"></label></div>
    <label class="field">비고<input class="inp" name="note" maxlength="500" placeholder="예: 12개입 1박스, 큰 사이즈" value="${esc(x.note || '')}"></label>
    ${['bought', 'arrived'].includes(x.status) ? '' : `<label class="field">쇼핑몰<select class="inp" name="shop">${options(named(withOld(names(meta, 'shop'), x.shop)), shopNow(x), { empty: '선택 안 함' })}</select></label><div data-shop></div>`}
    <label class="field">상품 주소<input class="inp" name="url" maxlength="1000" inputmode="url" placeholder="https:// (비우면 쇼핑몰 주소가 들어감)" value="${esc(x.url || '')}"></label><div data-tip class="sub"></div>`;

  /** 고른 쇼핑몰의 주소·아이디·패스워드. 패스워드는 [보기]·[복사]를 누를 때만 받아 옴 */
  function shopInfo(box, name) {
    const o = shopOf(name);
    if (!o) { box.innerHTML = ''; return; }
    const line = (k, v, b = '') => `<div class="m-row"><span class="sub" style="flex:none;width:52px">${k}</span><span class="m-grow" style="overflow-wrap:anywhere">${v}</span>${b}</div>`, btn = (k, l) => `<button type="button" class="btn sm" data-s="${k}">${l}</button>`, none = '<span class="sub">등록 안 됨</span>';
    box.innerHTML = `<div class="m-box" style="gap:8px;padding:10px 12px">${line('주소', o.url ? `<a href="${esc(o.url)}" target="_blank" rel="noopener noreferrer">${esc(o.url)}</a>` : none)}
      ${login ? line('아이디', o.login_id ? esc(o.login_id) : none, o.login_id ? btn('id', '복사') : '') + line('패스워드', o.has_pw ? '<span data-pw>••••••••</span>' : none, o.has_pw ? btn('show', '보기') + btn('pw', '복사') : '') : ''}</div>`;
    const pw = async () => (await api(`/supplies/options/${o.id}/password`, { method: 'POST' })).password, el = box.querySelector('[data-pw]');
    const go = { id: async () => { await copyText(o.login_id); toast('아이디를 복사했습니다.'); },
      pw: async () => { await copyText(await pw()); toast('패스워드를 복사했습니다.'); },
      show: async b => { const hide = b.textContent === '가리기'; el.textContent = hide ? '••••••••' : await pw(); b.textContent = hide ? '보기' : '가리기'; } };
    box.querySelectorAll('[data-s]').forEach(b => { b.onclick = () => go[b.dataset.s](b).catch(fail); });
  }

  /** 품목을 고르면: 같은 센터에 이미 올라온 요청과 지난번 구매를 알려 줌 */
  function bindLine(el, center, self) {
    const item = el.querySelector('[name=item]'), tip = el.querySelector('[data-tip]');
    combo(item, { placeholder: '품목 이름을 적어 찾기' });
    const shop = el.querySelector('[name=shop]'), url = el.querySelector('[name=url]');
    if (shop) {
      // 상품 주소를 따로 적지 않았으면 고른 쇼핑몰 주소를 넣어 둠
      const pick = () => { shopInfo(el.querySelector('[data-shop]'), shop.value); if (!url.value || isShopUrl(url.value)) url.value = shop.value ? shopOf(shop.value)?.url || '' : NAVER[1]; };
      shop.addEventListener('change', pick); pick();
      url.addEventListener('focus', () => { if (isShopUrl(url.value)) url.select(); }); // 상품 주소를 바로 덮어 붙이게
    }
    const show = () => {
      const last = meta.last[item.value], open = meta.open.filter(o => o.item === item.value && o.center === center.value && o.id !== self);
      tip.innerHTML = [open.length && `<span class="sub o">이미 올라온 요청이 있습니다: ${open.map(o => `${day(o.asked_on)} ${esc(o.asked_by)} (${STAGE[o.stage][0]})`).join(', ')}</span>`,
        last && `지난번 구매: ${day(last.on)} ${esc(last.shop || '')}${last.qty ? ` ${num(last.qty)}개` : ''}${last.unit ? `, 개당 ${num(last.unit)}원` : ''}${last.note ? `, ${esc(last.note)}` : ''}${last.url && !isShopUrl(last.url) ? ` <button type="button" class="btn link" data-same style="height:auto">상품 주소 넣기</button>` : ''}`].filter(Boolean).join('<br>');
      tip.querySelector('[data-same]')?.addEventListener('click', () => { el.querySelector('[name=url]').value = last.url; });
    };
    item.addEventListener('change', show); center.addEventListener('change', show); show();
  }

  function ask() {
    let dirty = false, then = false;
    const m = modal('비품 요청', `<form style="display:contents">${headForm()}<div data-lines style="display:flex;flex-direction:column;gap:12px"></div><button type="button" class="btn sm" data-add style="align-self:flex-start">${icon.plus}품목 추가</button></form>`,
      { wide: true, canClose: () => !dirty || confirm('적은 내용을 저장하지 않고 닫을까요?'), footer: `<button type="button" class="btn" data-close>닫기</button>${isMobile() ? '' : '<button type="button" class="btn" data-then>요청하고 승인 메일 쓰기</button>'}<button type="button" class="btn primary" data-ok>요청</button>` });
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
      for (const k of ['asked_on', 'center', 'customer_id']) if (form.elements[k]) head[k] = form.elements[k].value;
      const { ids } = await api('/supplies', { method: 'POST', body: { ...head, lines: list } });
      dirty = false; m.close();
      if (!manage) f.tab = '';
      await again(`비품 ${list.length}건을 요청했습니다.`);
      if (then) mail(ids);
    });
    m.el.querySelector('[data-then]')?.addEventListener('click', async () => { then = true; await m.el.querySelector('[data-ok]').onclick(); then = false; });
  }

  // ───────── 승인 요청 메일 ─────────
  /** 아래 문장과 번호는 12-24 사용자가 준 양식. 무엇을 신청하는지 알 수 있게 품목명만 더함 */
  const mailText = list => {
    const one = x => [['요청일', x.asked_on], ['신청자', x.asked_by], ['센터명', x.center], ['품목명', x.item], ['수량', x.qty == null ? '-' : num(x.qty)], ['비고', x.note || '-']].map(([k, v], i) => `${i + 1}. ${k} : ${v}`).join('\n');
    return `항상 업무 협조에 감사드립니다.\n\n${list.map((x, i) => (list.length > 1 ? `[비품 ${i + 1}]\n` : '') + one(x)).join('\n\n')}\n\n상기와 같이 비품 신청을 진행하오니 이에 승인을 요청드립니다.`;
  };
  const mailTitle = list => `비품 신청 승인 요청의 건${list.length ? ` (${list[0].item}${list.length > 1 ? ` 외 ${list.length - 1}건` : ''})` : ''}`;
  /** 견적서와 같은 방식: 메일 파일(.eml)을 내려받아 아웃룩에서 보냄. ids 를 안 주면 내 요청 가운데 아직 메일을 만들지 않은 것 */
  async function mail(ids) {
    let all;
    try { all = (await api('/supplies', { query: { status: 'wait' } })).items; } catch (e) { fail(e); return; }
    if (!all.length) return toast('구매대기인 비품이 없습니다.', true);
    const first = x => ids ? ids.includes(x.id) : x.mine && !x.mail_at;
    all.sort((a, b) => first(b) - first(a));
    const m = modal('비품 신청 승인 요청 메일', `<form style="display:contents"><div class="field"><span>승인을 요청할 비품 <span class="sub" data-n></span></span><div class="sup-pick">${all.map(x => `<label class="m-row" style="font-weight:400"><input type="checkbox" data-id="${x.id}"${first(x) ? ' checked' : ''}><span class="m-grow">${esc(x.item)}${x.qty ? ` ${num(x.qty)}개` : ''} <span class="sub">${day(x.asked_on)} · ${esc(x.center)} · ${esc(x.asked_by)}</span></span>${mailed(x)}</label>`).join('')}</div></div>
      <label class="field">받는 사람 (여러 명은 쉼표로)<input class="inp" name="to" maxlength="1000" autocomplete="off" placeholder="승인하는 분의 이메일" value="${esc(meta.mail_to)}"></label>
      ${manage ? '<button type="button" class="btn sm" data-keep style="align-self:flex-start">기본 받는 사람으로 저장</button>' : ''}
      <label class="field">제목<input class="inp" name="subject" maxlength="200"></label>
      <label class="field">본문<textarea class="inp" name="text" rows="12" style="height:auto"></textarea></label>
      ${signatureField}
      <span class="sub">[메일 만들기]를 누르면 메일 파일이 내려받아집니다. 열면 아웃룩에 새 메일이 열리고, [보내기]를 눌러야 나갑니다.</span></form>`,
    { wide: true, footer: FOOT('메일 만들기') });
    const form = m.el.querySelector('form'), el = form.elements, signed = bindSignature(m.el);
    const chosen = () => { const on = [...form.querySelectorAll('[data-id]:checked')].map(c => Number(c.dataset.id)); return all.filter(x => on.includes(x.id)); };
    let made = {}; // 자동으로 채운 제목·본문. 손으로 고쳤는지 알아보는 데 씀
    const fill = () => {
      const list = chosen(), now = { subject: mailTitle(list), text: mailText(list) };
      for (const k in now) if (made[k] === undefined || el[k].value === made[k]) el[k].value = now[k];
      made = { subject: made.subject === undefined || el.subject.value === now.subject ? now.subject : made.subject, text: now.text };
      m.el.querySelector('[data-n]').textContent = `${list.length}건 고름`;
    };
    fill();
    form.querySelectorAll('[data-id]').forEach(c => { c.onchange = () => {
      if (el.text.value !== made.text) {
        if (!confirm('고른 비품에 맞춰 본문을 새로 만듭니다. 고쳐 쓴 본문은 지워집니다. 계속할까요?')) { c.checked = !c.checked; return; }
        el.text.value = made.text;
      }
      fill();
    }; });
    form.querySelector('[data-keep]')?.addEventListener('click', async () => {
      try { meta.mail_to = el.to.value = (await api('/supplies/mail-to', { method: 'POST', body: { to: el.to.value } })).mail_to; toast(meta.mail_to ? '기본 받는 사람으로 저장했습니다.' : '기본 받는 사람을 비웠습니다.'); } catch (e) { showErrors(form, e); }
    });
    submit(m, form, async () => {
      const list = chosen(), ok = m.el.querySelector('[data-ok]');
      if (list.length && !el.to.value.trim() && !confirm('받는 사람이 없습니다. 아웃룩에서 직접 적을까요?')) { ok.disabled = false; return; }
      const { eml } = await import('./quotes.js');
      const file = await eml({ to: el.to.value.split(/[,;\s]+/).filter(Boolean), subject: el.subject.value.trim() || mailTitle(list), ...await signed(el.text.value), files: [] });
      await api('/supplies/mail', { method: 'POST', body: { ids: list.map(x => x.id), to: el.to.value } });
      download(file, `비품신청_승인요청_${today()}.eml`);
      m.close();
      await again('메일 파일을 내려받았습니다. 열면 아웃룩에 새 메일이 열립니다.');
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
      ${kv('상태', pill(x) + (x.wait_days != null ? ` ${age(x)}` : ''))}${kv('요청', `${day(x.asked_on)} ${esc(x.asked_by)}${x.qty ? ` · ${num(x.qty)}개` : ''}`)}${kv('센터', esc(x.center))}${kv('청구처', esc(x.own_bill ? `${OWN} (당사 부담)` : x.bill))}${x.settled ? kv('고객사 정산', `${settledPill(x)}${x.settled.id && can('settle.view') ? ` <a href="#/partner-settlements/${x.settled.id}">그 정산 열기</a>` : x.settled.line ? ' <span class="sub">정산서 출력의 비품구매 항목 기준</span>' : ''}`) : ''}
      ${kv('카테고리', `${catName(x.item)}${x.status === 'rejected' ? '' : ` <span class="sub">${stocked(x) ? '재고 관리함' : '재고 관리 안 함'}</span>`}`)}${kv('비고', esc(x.note || ''))}${kv('상품', link(x))}
      ${kv(x.status === 'wait' ? '쇼핑몰' : '구매', [day(x.bought_on), esc(x.shop || ''), x.buy_qty && `${num(x.buy_qty)}개`].filter(Boolean).join(' · '))}
      ${x.amount == null ? '' : kv('금액', `${won(x.price)}원`) + kv('배송비', `${won(x.shipping)}원`) + kv('합계', `<b>${won(x.amount)}원</b>${x.unit ? ` <span class="sub">개당 ${num(x.unit)}원</span>` : ''}`)}
      ${kv('구매 주기', cycle(x, ' '))}${kv('주문번호', esc(x.order_no || ''))}${kv('배송', x.carrier ? `${trackLink(x, meta.carriers)} ${trackPill(x)}` : '')}
      ${kv('도착', x.status === 'arrived' ? `${day(x.arrived_on) || '날짜 모름'}${x.arrived_qty == null || short(x) ? '' : ` · ${num(x.arrived_qty)}개`}${x.arrived_by ? ` · ${esc(x.arrived_by)}` : ''} ${short(x)}${x.arrived_forced ? ` <span class="sub o">${esc(x.arrived_forced)} 강제 완료${x.photos.length ? '' : ', 사진 없음'}</span>` : ''}` : '')}${kv('도착 비고', esc(x.arrive_note || ''))}${kv('걸린 날', took(x))}${kv(x.status === 'rejected' ? '이유' : '구매 비고', esc(x.buy_note || ''))}</div>
      <div data-log></div>${x.buy_photos.length ? '<div><span class="sub">구매 사진</span><div data-buys style="display:flex;flex-direction:column"></div></div>' : ''}<div data-photos style="display:flex;flex-direction:column"></div>
      <div class="m-acts">${canAsk(x, r.tracker) ? '<button type="button" class="btn sm" data-ask>배송 조회</button>' : ''}${manage && x.price != null ? b('receipt', '간이 영수증', ' sm') : ''}${x.status === 'wait' && !isMobile() ? b('mail', '승인 요청 메일', ' sm') : ''}${manage && ['bought', 'arrived'].includes(x.status) ? b('ship', x.carrier ? '택배 고치기' : '택배사 선택', ' sm') : ''}${manage && x.status === 'arrived' && x.bought_on ? b('arrive', '도착 내용 고치기', ' sm') : ''}${editable ? b('edit', '요청 고치기', ' sm') : ''}${manage && x.status !== 'wait' ? b('undo', x.status === 'arrived' && x.bought_on ? '도착 취소' : '구매대기로 되돌리기', ' sm') : ''}${editable && ['wait', 'rejected'].includes(x.status) ? b('del', '지우기', ' sm') : ''}</div>`,
    { footer: `<button type="button" class="btn" data-close>닫기</button>${manage && x.status === 'wait' ? b('no', '승인취소') : ''}${manage && x.status !== 'rejected' ? b('buy', x.status === 'wait' ? '구매 입력' : '구매 내역 고치기', x.status === 'wait' ? ' primary' : '') : ''}${x.status === 'bought' ? b('arrive', '도착', ' primary') : ''}` });
    if (x.buy_photos.length) photoGrid(m.el.querySelector('[data-buys]'), x, { manage, key: 'buy_photos' });
    photoGrid(m.el.querySelector('[data-photos]'), x, { manage, add: x.status === 'arrived' });
    const log = m.el.querySelector('[data-log]');
    if (x.track_at) api(`/supplies/${x.id}/track`).then(t => { log.innerHTML = trackLog(t); }).catch(() => {});
    m.el.querySelector('[data-ask]')?.addEventListener('click', async e => {
      e.target.disabled = true;
      try { const t = await askTrack(x); r.tracker = t.tracker; log.innerHTML = trackLog(t); draw(); } catch (err) { fail(err); }
      e.target.disabled = false;
    });
    const go = { receipt: receiptModal, mail: () => mail([x.id]), edit, buy, arrive, ship, no: reject,
      undo: () => { if (x.status !== 'bought' || confirm('적어 둔 구매 내역(구매일·금액·운송장번호·구매 사진)이 지워집니다. 되돌릴까요?')) quick(`/supplies/${x.id}/undo`, 'POST', '되돌렸습니다.'); },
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
      <div class="field"><span>구매 사진 (4장까지)</span><div data-old style="display:flex;flex-direction:column"></div><div data-stage style="display:flex;flex-direction:column;gap:8px"></div>
        <span class="sub" style="font-weight:400">고객사에 내는 영수증에 함께 나가니 비밀번호, 집 주소, 카드번호가 보이지 않는지 확인해 주세요.</span></div>
      <div class="grid g2"><label class="field">구매일<input type="date" class="inp" name="bought_on" max="${today()}" value="${esc(x.bought_on || (fresh ? today() : ''))}"></label>
        <label class="field">쇼핑몰<input class="inp" name="shop" maxlength="50" list="sup-shops" autocomplete="off" value="${esc(x.shop || (fresh ? last?.shop || '' : ''))}"></label>
        <div data-shop style="grid-column:1/-1"></div>
        <label class="field">금액 (원)<input class="inp num" name="price" inputmode="numeric" value="${x.price == null ? '' : won(x.price)}"></label>
        <label class="field">배송비 (원)<input class="inp num" name="shipping" inputmode="numeric" value="${x.shipping ? won(x.shipping) : ''}"></label>
        <label class="field">구매 수량 (낱개)<input class="inp num" name="buy_qty" inputmode="numeric" value="${x.buy_qty == null ? '' : num(x.buy_qty)}"></label>
        <div class="field">합계 (금액 + 배송비)<div class="ct-v" data-sum></div></div></div>
      <label class="field">쇼핑몰 주문번호<input class="inp" name="order_no" maxlength="50" autocomplete="off" placeholder="적어 두면 같은 주문의 운송장번호를 한 번에 넣을 수 있음" value="${esc(x.order_no || '')}"></label>
      <label class="m-row" style="align-items:flex-start"><input type="checkbox" name="stock"${stocked(x) ? ' checked' : ''} style="margin-top:3px"><span><b>재고 관리</b> <span class="sub">켜면 도착한 수량이 비품 관리의 재고에 들어갑니다. 이 품목의 카테고리는 ${catName(x.item)}입니다.</span></span></label>
      <label class="field">구매 비고<input class="inp" name="buy_note" maxlength="500" value="${esc(x.buy_note || '')}"></label>
      <datalist id="sup-shops">${names(meta, 'shop').map(s => `<option value="${esc(s)}">`).join('')}</datalist></form>`, { footer: FOOT(), onClose: () => shots.done() }), form = m.el.querySelector('form');
    const val = k => Number(form.elements[k].value.replace(/\D/g, '')) || 0;
    const sum = () => {
      const total = val('price') + val('shipping'), unit = val('buy_qty') ? Math.ceil(total / val('buy_qty')) : 0, was = x.status === 'wait' ? last?.unit : null, diff = unit && was ? Math.round((unit / was - 1) * 100) : 0;
      m.el.querySelector('[data-sum]').innerHTML = `<b>${won(total)}원</b>${unit ? ` <span class="sub">개당 ${num(unit)}원</span>` : ''}${was ? `<br><span class="sub${diff >= 10 ? ' o' : ''}">지난번 개당 ${num(was)}원${diff ? ` (${diff > 0 ? '+' : ''}${diff}%)` : ''}</span>` : ''}`;
    };
    const shop = () => shopInfo(m.el.querySelector('[data-shop]'), form.elements.shop.value.trim());
    form.elements.shop.addEventListener('input', shop); shop();
    for (const k of ['price', 'shipping', 'buy_qty']) form.elements[k].addEventListener('input', e => { const n = e.target.value.replace(/\D/g, ''); e.target.value = n && Number(n).toLocaleString('ko-KR'); sum(); });
    sum();
    const shots = stagePhotos(m.el.querySelector('[data-stage]'), { saved: () => x.buy_photos.length, label: '파일 고르기', capture: !isMobile(), onChange: () => {} });
    if (x.buy_photos.length) photoGrid(m.el.querySelector('[data-old]'), x, { manage, key: 'buy_photos', onChange: shots.draw });
    submit(m, form, async () => {
      const body = new FormData();
      for (const [k, v] of Object.entries(formData(form))) if (k && k !== 'stock') body.append(k, v);
      // 미분류 품목을 끈 채로 두면 정하지 않은 것으로 보고, 나중에 고른 카테고리를 따름
      const keep = form.elements.stock.checked;
      body.append('stock', keep ? '1' : catOf(x.item) || x.stock === 1 ? '0' : '');
      shots.files.forEach(p => body.append('files[]', p.file, p.file.name));
      await api(`/supplies/${x.id}/buy`, { method: 'POST', body }); m.close(); await again('구매 내역을 저장했습니다.');
    });
  }
  function arrive(x) {
    arriveModal(x, { carriers: meta.carriers, manage, onDone: again });
  }
  function reject(x) {
    const m = modal(`${x.item} 승인취소`, '<form style="display:contents"><label class="field">신청자가 볼 이유<input class="inp" name="reason" maxlength="500" placeholder="예: 남은 재고가 있음"></label></form>', { footer: FOOT('승인취소') }), form = m.el.querySelector('form');
    submit(m, form, async () => { await api(`/supplies/${x.id}/reject`, { method: 'POST', body: formData(form) }); m.close(); await again('승인취소로 바꿨습니다.'); });
  }

  // ───────── 배송 조회 인증키 ─────────
  function trackerForm(box) {
    const t = meta.tracker;
    box.innerHTML = `<form class="m-box"><div class="m-row"><b class="m-grow">스마트택배 배송 조회</b><span class="pill ${t.ready ? 'green' : ''}">${t.ready ? '인증키 등록됨' : '인증키 없음'}</span></div>
      ${t.ready ? `<span>${t.total == null ? '남은 건수는 처음 조회한 뒤에 나옵니다.' : `이용권 ${num(t.total)}건 중 <b>${num(t.total - t.left)}건 사용</b>, ${num(t.left)}건 남음${t.end ? ` <span class="sub">(기간 ${esc(t.end.slice(0, 10))}까지)</span>` : ''}`}</span>` : `<span class="sub"><a href="https://tracking.sweettracker.co.kr/" target="_blank" rel="noopener noreferrer">스마트택배</a>에 가입해 무료 이용권의 인증키(API KEY)를 받아 붙여 넣어 주세요. 키가 없어도 운송장번호를 누르면 택배사 조회 화면이 열립니다.</span>`}
      <label class="field">인증키<input class="inp sm" name="api_key" maxlength="200" autocomplete="off" spellcheck="false" style="-webkit-text-security:disc" placeholder="${t.ready ? '저장됨 (바꿀 때만 적기)' : ''}"></label>
      <div class="m-row"><button class="btn sm">저장</button>${t.ready ? '<button type="button" class="btn sm" data-off>인증키 지우기</button>' : ''}</div>
      <span class="sub">[배송 조회]를 누를 때만 조회하고, 배달이 끝난 비품은 다시 조회하지 않습니다.</span></form>`;
    const form = box.querySelector('form');
    const save = async (body, msg) => { try { const got = await api('/supplies/tracker', { method: 'POST', body }); meta.tracker = r.tracker = got.tracker; toast(got.checked === false ? '저장했습니다. 스마트택배에 연결되지 않아 키가 맞는지는 확인하지 못했습니다.' : msg); draw(); trackerForm(box); } catch (e) { showErrors(form, e); } };
    form.onsubmit = e => { e.preventDefault(); save({ api_key: form.elements.api_key.value.trim() }, '스마트택배에서 확인하고 저장했습니다.'); };
    form.querySelector('[data-off]')?.addEventListener('click', () => { if (confirm('인증키를 지울까요? 지우면 ERP에서 배송 상태를 조회할 수 없습니다.')) save({ delete: 1 }, '인증키를 지웠습니다.'); });
  }

  // ───────── 품목·센터·쇼핑몰 ─────────
  function optionsModal() {
    let kind = 'item', changed = false;
    const m = modal('품목·센터·쇼핑몰', '<div class="seg" role="group" aria-label="종류" style="align-self:flex-start"></div><div data-body></div>', { onClose: () => { if (changed) again(); } });
    const show = () => {
      m.el.querySelector('.seg').innerHTML = [['item', '품목'], ['center', '센터'], ['shop', '쇼핑몰'], ...(login ? [['track', '배송 조회']] : [])].map(([k, l]) => `<button type="button" data-k="${k}" aria-pressed="${k === kind}">${l}</button>`).join('');
      m.el.querySelectorAll('[data-k]').forEach(b => { b.onclick = () => { kind = b.dataset.k; show(); }; });
      if (kind === 'track') return trackerForm(m.el.querySelector('[data-body]'));
      const row = o => `<form class="m-row" data-id="${o.id || ''}"><input class="inp sm" name="name" maxlength="50" aria-label="이름" value="${esc(o.name || '')}" placeholder="${o.id ? '' : '새 이름'}">${kind === 'item' ? `<select class="inp sm" name="category" aria-label="카테고리" style="width:112px;flex:none">${options(CATEGORIES, o.category, { empty: '미분류' })}</select>` : ''}${o.id ? `<label class="m-row sub" style="flex:none"><input type="checkbox" name="active"${o.active ? ' checked' : ''}>사용</label>` : ''}<button class="btn sm">${o.id ? '저장' : '추가'}</button>${o.id ? '<button type="button" class="btn sm" data-del>삭제</button>' : ''}</form>`;
      // 쇼핑몰은 주소·아이디·패스워드까지. type=password 를 쓰면 브라우저가 ERP 로그인 정보를 채워 넣어 글자만 가림
      const shopRow = o => `<form class="m-box" data-id="${o.id || ''}"><div class="m-row"><input class="inp sm" name="name" maxlength="50" aria-label="쇼핑몰 이름" value="${esc(o.name || '')}" placeholder="${o.id ? '' : '새 쇼핑몰 이름'}">${o.id ? `<label class="m-row sub" style="flex:none"><input type="checkbox" name="active"${o.active ? ' checked' : ''}>사용</label>` : ''}</div>
        <label class="field">사이트 주소<input class="inp sm" name="url" maxlength="1000" inputmode="url" autocomplete="off" placeholder="https://" value="${esc(o.url || '')}"></label>
        ${login ? `<div class="grid g2"><label class="field">아이디<input class="inp sm" name="login_id" maxlength="100" autocomplete="off" value="${esc(o.login_id || '')}"></label>
          <label class="field">패스워드<input class="inp sm" name="login_pw" maxlength="200" autocomplete="off" spellcheck="false" style="-webkit-text-security:disc" placeholder="${o.has_pw ? '저장됨 (바꿀 때만 적기)' : ''}"></label></div>
        ${o.has_pw ? '<label class="m-row sub"><input type="checkbox" name="pw_delete">저장한 패스워드 지우기</label>' : ''}` : ''}
        <div class="m-row"><button class="btn sm">${o.id ? '저장' : '추가'}</button>${login ? '<button type="button" class="btn sm" data-see>패스워드 보기</button>' : ''}${o.id ? '<button type="button" class="btn sm" data-del>삭제</button>' : ''}</div></form>`;
      const line = kind === 'shop' ? shopRow : row;
      m.el.querySelector('[data-body]').innerHTML = `<div style="display:flex;flex-direction:column;gap:8px">${line({})}<span class="sub">이름을 바꾸면 지난 내역도 새 이름으로 바뀝니다. 사용을 끄거나 삭제해도 지난 내역은 그대로입니다.${kind === 'item' ? ' 비품구매로 고른 품목은 비품 관리에서 재고를 관리합니다.' : ''}</span>${meta.options.filter(o => o.kind === kind).map(line).join('')}</div>`;
      m.el.querySelectorAll('form').forEach(fm => {
        const save = async (path, opt, msg) => { try { await api(path, opt); changed = true; meta = await api('/supplies/meta'); toast(msg); show(); } catch (err) { showErrors(fm, err); } };
        fm.onsubmit = e => { e.preventDefault(); save('/supplies/options', { method: 'POST', body: { kind, id: fm.dataset.id, ...formData(fm) } }, '저장했습니다.'); };
        fm.querySelector('[data-see]')?.addEventListener('click', async e => {
          const el = fm.elements.login_pw, o = meta.options.find(x => x.id === Number(fm.dataset.id)), hide = el.style.webkitTextSecurity !== 'disc';
          try {
            if (!hide && !el.value && o?.has_pw) el.value = (await api(`/supplies/options/${o.id}/password`, { method: 'POST' })).password;
            el.style.webkitTextSecurity = hide ? 'disc' : 'none'; e.target.textContent = hide ? '패스워드 보기' : '패스워드 가리기';
          } catch (err) { fail(err); }
        });
        fm.querySelector('[data-del]')?.addEventListener('click', () => {
          const o = meta.options.find(x => x.id === Number(fm.dataset.id));
          if (confirm(`"${o.name}"을(를) 목록에서 삭제할까요? 되돌릴 수 없습니다.`)) save(`/supplies/options/${o.id}`, { method: 'DELETE' }, '삭제했습니다.');
        });
      });
    };
    show();
  }

  function excel() {
    if (!r?.items.length) return toast('내려받을 줄이 없습니다.', true);
    const h = v => ({ v, s: 'head' }), c = v => ({ v, s: 'cell' }), n = v => ({ v, s: 'num' });
    const rows = [['상태', '요청일', '센터', '신청자', '청구처', '고객사 정산', '품목', '카테고리', '재고 관리', '요청 수량', '비고', '구매일', '쇼핑몰', '구매 수량', '금액', '배송비', '합계', '개당 단가', '도착일', '구매 비고', '이전 구매일', '구매 주기(일)', '택배사', '운송장번호', '주문번호', '받은 수량', '도착 등록', '도착 비고'].map(h),
      ...r.items.map(x => [c(STAGE[x.stage][0]), c(x.asked_on), c(x.center), c(x.asked_by), c(x.bill), c(x.settled ? SETTLED[x.settled.state][0] : ''), c(x.item), c(catName(x.item)), c(x.status !== 'rejected' && stocked(x) ? '관리' : ''), n(x.qty), c(x.note), c(x.bought_on), c(x.shop), n(x.buy_qty), n(x.price), n(x.price == null ? null : x.shipping), n(x.amount), n(x.unit), c(x.arrived_on), c(x.buy_note), c(x.prev_on), n(x.cycle_days), c(meta.carriers.find(k => k.id === x.carrier)?.name), c(x.tracking_no), c(x.order_no), n(x.arrived_qty), c(x.arrived_by), c(x.arrive_note)])];
    const tab = TABS.find(([k]) => k === f.tab)[1];
    download(makeStyledXlsx(rows, { sheet: '비품 구매', widths: [11, 12, 12, 10, 16, 12, 16, 11, 10, 9, 26, 12, 13, 9, 12, 10, 12, 10, 12, 20, 12, 10, 14, 16, 18, 9, 10, 20], landscape: true }), `비품구매_${tab.replace(/ /g, '')}_${today()}.xlsx`);
  }

  await load(); // 위의 도우미(const)가 모두 준비된 뒤에 그림
}
