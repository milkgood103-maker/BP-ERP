// 배차 관리: 목록(필터·상태) + 배차 등록/상세/수정 팝업
import { api, bindPhone, can, esc, fail, formData, icon, lookups, md, mdhm, modal, nameOptions, num, options, showErrors, state, STATUS_PILL, toast, today, toLocalInput, won } from '../core.js';
import { openCarrierLinkModal, openSendModal, shareKakao } from '../share.js';
import { addrField, addressRow, bindAddr, bindPlace, boxAddress, boxContact, centerContacts, findPlace, placeInfo, placeList, regionLabel, splitAddress } from '../address.js';
import { download } from '../xlsx.js';
import { combo } from '../combo.js';
import { drawRouteMap, hideRouteMap } from '../route-map.js';
import { editPartner } from './partners.js';
import { editCenter } from './places.js';
import { arrangeDetail, bindSteps, clearDraft, dayTitle, detailSummary, dispatchCards, filterBar, inAndroidApp, isMobile, readDraft, saveDraft } from '../mobile.js';

const AUTO_DONE = '차량등록시 자동완료'; // 완료 조건 (12-30 사용자)
const TABS = [['', '전체'], ['waiting', '배차 대기'], ['assigned', '상차 대기'], ['delivered', '완료'], ['delayed', '지연 우려'], ['cancelled', '취소']];
const BASIS_FIELD = { pallet: 'pallets', weight: 'weight_kg', cbm: 'cbm' };
const BASIS_UNIT = { pallet: '파렛트', weight: 'kg', cbm: 'CBM' };

const PALLET_URL = 'https://wpps.logisall.net/login'; // 한국파렛트풀 (거래처 관리·센터 등록의 [파레트]와 같은 곳)
let L; // 기준정보
const LIST_MAX = 500; // 서버가 한 번에 주는 최대 건수
// 센터명·고객사명·수송사는 적은 글자가 든 배차 (12-23 사용자: 목록에서 고르지 않고 적어서, 비우면 전체)
let filters = { from: today(), to: today(), center_q: '', customer_q: '', carrier_q: '', status: '', q: '' };
// 상차일 빠른 선택: 오늘 · 이번 주(월~일) · 이번 달
const ymd = x => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
const RANGES = [['오늘', x => [x, x]],
  ['이번 주', x => { const m = (x.getDay() + 6) % 7; return [new Date(x.getFullYear(), x.getMonth(), x.getDate() - m), new Date(x.getFullYear(), x.getMonth(), x.getDate() - m + 6)]; }],
  ['이번 달', x => [new Date(x.getFullYear(), x.getMonth(), 1), new Date(x.getFullYear(), x.getMonth() + 1, 0)]]];
const rangeOf = i => RANGES[i][1](new Date()).map(ymd);
// 조회 칸 글자와 이름이 꼭 같은 것이 하나면 새 배차에 미리 넣음
const oneByName = (list, q) => { const k = s => String(s ?? '').replace(/\s+/g, '').toLowerCase(), hit = q ? list.filter(x => k(x.name) === k(q)) : []; return hit.length === 1 ? String(hit[0].id) : ''; };
const oneDay = () => filters.from && filters.from === filters.to ? filters.from : '';
let selectedId = null;
let pendingSubs = [];

const BODY_TYPES = ['윙바디', '카고']; // 차량 구분, 첫 번째가 기본값
const toInt = v => { const n = parseInt(String(v ?? '').replace(/[^\d-]/g, ''), 10); return Number.isFinite(n) ? n : 0; };
const commaInput = (name, value, attrs = '') => `<input class="inp num" name="${name}" inputmode="numeric" value="${value == null || value === '' ? '' : won(value)}" ${attrs}>`;

export async function render(page, actions, [id]) {
  L = await lookups(true);
  selectedId = Number(id) || null;
  const editable = state.user.internal && can('transport.dispatch.edit');
  if (editable) {
    actions.innerHTML = `<button type="button" class="btn primary" data-new>${icon.plus}배차 등록</button>`;
    actions.querySelector('[data-new]').onclick = () => openPanel(page, null);
  }
  const rangeBtns = RANGES.map(([l], i) => `<button type="button" data-rg="${i}">${l}</button>`).join('');
  // 적는 칸 + 이름 제안(datalist). 일부 글자만 적어도 됨
  const pick = (name, label, list, empty) => `<label class="field inline" style="flex:0 1 190px">${label}<input class="inp" type="search" name="${name}" list="dl-${name}" placeholder="${empty}" autocomplete="off" value="${esc(filters[name])}"><datalist id="dl-${name}">${[...new Set(list.map(x => x.name))].map(n => `<option value="${esc(n)}">`).join('')}</datalist></label>`;
  page.innerHTML = isMobile() ? filterBar(filters, {
    ranges: rangeBtns, centers: pick('center_q', '센터명', L.centers, '전체 센터'),
    customers: L.customers.length > 1 ? pick('customer_q', '고객사명', L.customers, '전체 고객사') : '',
    carriers: L.carriers.length > 1 ? pick('carrier_q', '수송사', L.carriers, '전체 수송사') : '',
  }) : `
  <div class="filters">
    <div class="field inline"><span>상차일</span><div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">
      <input type="date" class="inp" name="from" value="${esc(filters.from)}" aria-label="상차일 시작" style="width:auto">
      <span>~</span>
      <input type="date" class="inp" name="to" value="${esc(filters.to)}" aria-label="상차일 끝" style="width:auto">
      <div class="seg" role="group" aria-label="상차일 빠른 선택" data-ranges>${rangeBtns}</div></div></div>
    ${pick('center_q', '센터명', L.centers, '전체 센터')}
    ${L.customers.length > 1 ? pick('customer_q', '고객사명', L.customers, '전체 고객사') : ''}
    ${L.carriers.length > 1 ? pick('carrier_q', '수송사', L.carriers, '전체 수송사') : ''}
    <label class="field inline" style="flex:0 1 320px">검색<input class="inp" name="q" placeholder="${state.user.internal ? '고객사·운영사·협력사명, 지명, 차량, 기사' : '배차번호·지명·차량·기사'}" value="${esc(filters.q)}"></label>
    <div class="spacer"></div>
    <div class="seg" role="group" aria-label="상태" data-tabs></div>
  </div>
  <section class="card scroll-x" data-list><div class="empty">불러오는 중…</div></section>`;
  page.querySelector('.filters').addEventListener('change', e => {
    if (!e.target.name || filters[e.target.name] === e.target.value) return; // 적는 칸은 아래 input 에서 이미 조회함
    filters[e.target.name] = e.target.value;
    // 시작일이 종료일보다 늦어지면 다른 쪽을 같은 날로 맞춤 (연도를 치는 중간값 0002년 등은 무시)
    if (filters.from >= '2000' && filters.to >= '2000' && filters.from > filters.to) filters[e.target.name === 'from' ? 'to' : 'from'] = e.target.value;
    syncRange();
    loadList(page);
  });
  const syncRange = () => {
    for (const k of ['from', 'to']) { const i = page.querySelector(`[name=${k}]`); if (i.value !== filters[k]) i.value = filters[k]; }
    page.querySelectorAll('[data-rg]').forEach(b => { const [f, t] = rangeOf(b.dataset.rg); b.setAttribute('aria-pressed', String(f === filters.from && t === filters.to)); });
    const title = page.querySelector('[data-day-title]');
    if (title) title.textContent = dayTitle(filters.from, filters.to);
  };
  // 휴대폰: 하루씩 넘기기, [조건] 펼치기
  page.querySelectorAll('[data-day]').forEach(b => b.addEventListener('click', () => {
    const x = new Date(`${(Number(b.dataset.day) < 0 ? filters.from : filters.to) || today()}T00:00`);
    x.setDate(x.getDate() + Number(b.dataset.day));
    filters.from = filters.to = ymd(x);
    syncRange(); loadList(page);
  }));
  page.querySelector('[data-more]')?.addEventListener('click', e => {
    const box = page.querySelector('[data-more-box]');
    box.hidden = !box.hidden; e.currentTarget.setAttribute('aria-expanded', String(!box.hidden));
  });
  page.querySelector('[data-ranges]').addEventListener('click', e => {
    const b = e.target.closest('[data-rg]'); if (!b) return;
    [filters.from, filters.to] = rangeOf(b.dataset.rg);
    syncRange(); loadList(page);
  });
  syncRange();
  let qTimer;
  for (const n of ['q', 'center_q', 'customer_q', 'carrier_q']) page.querySelector(`.filters [name=${n}]`)?.addEventListener('input', e => { clearTimeout(qTimer); qTimer = setTimeout(() => { if (filters[n] === e.target.value) return; filters[n] = e.target.value; loadList(page); }, 300); });
  page.querySelector('[data-tabs]').addEventListener('click', e => {
    const b = e.target.closest('[data-st]'); if (!b) return;
    filters.status = b.dataset.st; loadList(page);
  });
  window.addEventListener('bp:submissions', e => { pendingSubs = e.detail; }, { once: true });
  if (state.user.internal && can('transport.dispatch.edit')) pendingSubs = (await api('/transport/submissions').catch(() => ({ items: [] }))).items;
  await loadList(page);
  if (selectedId) openPanel(page, selectedId);
  else if (id === 'new' && editable) openPanel(page, null);
}

function highlight() {
  document.querySelectorAll('[data-row]').forEach(tr => tr.classList.toggle('sel', Number(tr.dataset.row) === selectedId));
}

// 예상 소요 시간이 없는 배차(지연 우려 기준에 씀)를 서버가 한 번 계산해 저장하게 하고, 저장됐으면 목록을 다시 그림. 지도가 안 되면 화면을 새로 열 때까지 다시 묻지 않음
let filling = false;
async function fillMinutes(page) {
  if (filling) return;
  filling = true;
  try {
    let r, done = 0;
    do { r = await api('/transport/route/fill', { method: 'POST' }); done += r.filled; } while (r.more);
    if (!done) return;
    filling = false;
    if (page.querySelector('[data-list]')?.isConnected) loadList(page);
  } catch { /* 목록은 그대로 */ }
}
let listSeq = 0;
async function loadList(page) {
  const list = page.querySelector('[data-list]');
  let r;
  const seq = ++listSeq;
  try { r = await api('/transport/dispatches', { query: { ...filters, limit: LIST_MAX } }); } catch (e) { if (seq === listSeq) fail(e); return; }
  if (seq !== listSeq) return; // 그 사이 조건이 바뀌었으면 버림
  if (r.need_minutes) fillMinutes(page);
  const cnt = r.status_counts;
  const all = Object.entries(cnt).filter(([k]) => k !== 'cancelled').reduce((a, [, v]) => a + v, 0);
  page.querySelector('[data-tabs]').innerHTML = TABS.map(([k, label]) => {
    const n = k === '' ? all : cnt[k];
    return `<button type="button" data-st="${k}" aria-pressed="${filters.status === k}">${label}${n != null ? ' ' + n : ''}</button>`;
  }).join('');
  const showSale = can('transport.amount.sale'), showBuy = can('transport.amount.purchase');
  const canExtra = state.user.internal && can('transport.dispatch.edit'); // 목록 [추가비] 버튼
  if (!r.items.length) { list.innerHTML = '<div class="empty">조건에 맞는 배차가 없습니다.</div>'; return; }
  if (isMobile()) {
    list.innerHTML = dispatchCards(r.items, { base: oneDay(), pending: pendingSubs }) + (r.items.length >= LIST_MAX ? `<div class="empty">${LIST_MAX}건까지만 보입니다. 상차일 구간을 줄여 주세요.</div>` : '');
    list.querySelectorAll('[data-row]').forEach(b => b.onclick = () => openPanel(page, Number(b.dataset.row)));
    return;
  }
  const hasVia = r.items.some(d => d.waypoints?.length);
  const showBill = showSale && state.user.internal;
  list.innerHTML = `<table class="t tight"><thead><tr>
    <th class="r">순번</th><th>배차번호</th><th>상차 · 도착 예정</th><th>고객사명</th>${showBill ? '<th>청구처명</th>' : ''}<th>상차지</th>${hasVia ? '<th>경유지</th>' : ''}<th>하차지</th><th>수송사</th><th>톤수</th><th>차량번호</th><th>기사명</th><th>연락처</th><th>배차 비고</th><th>상태</th></tr></thead><tbody>
    ${r.items.map((d, i) => row(d, i + 1)).join('')}</tbody></table>${r.items.length >= LIST_MAX ? `<div class="empty">${LIST_MAX}건까지만 보입니다. 상차일 구간을 줄여 주세요.</div>` : ''}`;
  list.querySelectorAll('[data-row]').forEach(tr => tr.onclick = e => {
    const xb = e.target.closest('[data-extra]');
    if (xb) { const it = r.items.find(x => String(x.id) === xb.dataset.extra); openExtras(it, () => loadList(page)); return; }
    openPanel(page, Number(tr.dataset.row));
  });
  highlight();

  // 센터명 · 주소 · 담당자명 / 연락처 (등록된 센터가 아니면 적은 그대로)
  // 목록에는 센터명만 (12-26 사용자: 주소·담당자·연락처는 배차 상세에서)
  function place(name) {
    return `<b>${esc(name || '—')}</b>`;
  }
  function row(d, no) {
    const sub = pendingSubs.some(s => s.id === d.id);
    let eta = d.status === 'delivered' && d.arrived_at ? `<span class="sub g">${esc(mdhm(d.arrived_at, d.load_at))} 도착</span>`
      : d.eta_at ? `<span class="sub${d.late_risk ? ' o' : ''}">${esc(mdhm(d.eta_at, d.load_at))} 예정${d.late_risk ? ' · 하차시간 초과' : ''}</span>`
      : d.requested_arrival_at && !Number(d.unload_now) ? `<span class="sub">${esc(mdhm(d.requested_arrival_at, d.load_at) + ' 하차')}</span>` : '';
    // 즉시 하차는 도착 예정이 있어도 함께 표시
    if (Number(d.unload_now) && d.requested_arrival_at && d.status !== 'delivered') eta += `<span class="sub">${esc(nowText(d.requested_arrival_at, '즉시하차', d.load_at))}</span>`;
    if (d.no_car) eta += '<span class="tag o">지연 우려 · 차량 정보 없음</span>';
    else if (d.stuck) eta += '<span class="tag">완료 처리 필요 · 상차 대기 30분 경과</span>';
    const tags = [d.is_split && `<span class="tag">합적 · 청구처 ${d.charge_count}곳</span>`, d.billing_type === 'company_fault' && `<span class="tag o">당사 귀책${d.fault_reason ? ' · ' + esc(d.fault_reason) : ''}</span>`].filter(Boolean).join('');
    // 수송사 = 실제 운송하는 곳 (12-26 사용자): 수송협력사가 있으면 그 약칭, 없으면 고른 협력사가 직접 운송. 둘 다 없으면 미배정
    // 고른 협력사가 수송협력사로 분류돼 있지 않고 운영사이거나 다른 종류로만 분류돼 있으면 일을 다시 맡기는 곳이라 비움. 미분류면 이름 그대로
    const [op, roles] = String(d.carrier_class || '0|-').split('|'), direct = roles === '-' ? op !== '1' : roles.split(',').includes('haul');
    const car = d.haul_carrier_name ? esc(d.haul_carrier_name) : d.carrier_name ? (direct ? esc(d.carrier_name) : '<span class="sub">—</span>') : `<span style="color:var(--orange);font-weight:600">미배정</span>`;
    const dash = v => v ? esc(v) : '<span class="sub">—</span>';
    // 줄 전체 색 (12-26 사용자): 완료 녹색, 지연 우려 주황, 취소 회색, 상차 대기 노랑. 지연 우려가 상차 대기보다 먼저
    const tone = d.status === 'cancelled' ? 'st-cancel' : d.status === 'delivered' ? 'st-done' : d.no_car ? 'st-late' : d.status === 'assigned' ? 'st-wait' : '';
    const load = [d.vehicle_type, d.body_type, d.handling].filter(Boolean).join(' · ');
    const pill = `<span class="pill ${STATUS_PILL[d.status]}">${esc(d.status_label)}</span>`; // 인수증 누락 표시는 뺌 (12-21 사용자)
    return `<tr class="click${tone ? ' ' + tone : ''}" data-row="${d.id}">
      <td class="r sub">${no}</td>
      <td><span class="stack"><b>${esc(d.dispatch_no)}</b>${d.purpose ? `<span class="sub">${esc(d.purpose)}</span>` : ''}${sub ? '<span class="tag o">협력사 입력 도착</span>' : ''}</span></td>
      <td><span class="stack"><span>${esc(d.load_now ? nowText(d.load_at, '즉시상차', oneDay()) : mdhm(d.load_at, oneDay()))}</span>${eta}</span></td>
      <td><span class="stack"><b>${esc(d.customer_name)}</b>${tags}</span></td>
      ${showBill ? `<td>${d.billing_type === 'company_fault' ? '<span class="sub">당사 귀책</span>' : esc(d.billing_names || '') || '<span class="sub">—</span>'}</td>` : ''}
      <td class="wrap">${place(d.origin, d.origin_address)}</td>
      ${hasVia ? `<td class="wrap">${(d.waypoints || []).map((w, i) => place(w, d.waypoint_addresses?.[i])).join('<div style="height:8px"></div>') || '—'}</td>` : ''}
      <td class="wrap">${place(d.destination, d.destination_address)}</td>
      <td class="wrap">${car}</td>
      <td>${load ? esc(load) : '<span class="sub">—</span>'}</td>
      <td>${dash(d.plate_no)}</td><td>${dash(d.driver_name)}</td><td>${dash(d.driver_phone)}</td>
      <td>${d.dispatch_note ? `<span class="note-cell" title="${esc(d.dispatch_note)}">${esc(d.dispatch_note)}</span>` : '<span class="sub">—</span>'}</td>
      <td>${pill}${d.attachment_count ? `<br><span class="sub">첨부 ${d.attachment_count}</span>` : ''}${canExtra && d.status !== 'cancelled' ? `<br><button type="button" class="btn sm" data-extra="${d.id}" style="margin-top:4px">추가비</button>` : ''}</td></tr>`;
  }
}

// ───────────── 추가비 (경유비·회차비·대기비 등, 12-22 사용자) ─────────────
function extrasSummary(rows, showSale, showBuy) {
  if (!rows.length) return '<span class="sub">없음. 경유지를 넣으면 경유비가 자동으로 생깁니다.</span>';
  const amt = x => [showSale && `청구 ${won(x.sale_amount || 0)}`, showBuy && `지급 ${won(x.purchase_amount || 0)}`].filter(Boolean).join(' · ');
  return `<div class="stack" style="gap:2px">${rows.map(x => `<span>${esc(x.kind)}${x.waypoint ? ` <span class="sub">(${esc(x.waypoint)})</span>` : ''} <span class="sub">${amt(x)}${x.note ? ' · ' + esc(x.note) : ''}</span></span>`).join('')}</div>`;
}

/** 추가비 창: 배차 저장 없이 바로 저장. 경유비 줄은 경유지마다 자동(경유지는 배차 수정에서 넣고 뺌) */
async function openExtras(d, onSaved) {
  if (!d) return;
  const showSale = can('transport.amount.sale'), showBuy = can('transport.amount.purchase');
  const showHaul = showBuy && state.user.internal && d.haul_carrier_id;
  let rows, mark;
  { try { const now = await api(`/transport/dispatches/${d.id}`); rows = now.extras || []; mark = now.extras_mark; } catch (e) { fail(e); return; } }
  const fault = d.billing_type === 'company_fault';
  const kinds = (L?.extra_kinds || ['회차비', '대기비', '기타']).filter(k => k !== '경유비');
  const kindSel = k => `<select class="inp" name="kind" style="height:34px;min-width:120px">${options([...kinds, ...(k && !kinds.includes(k) ? [k] : [])].map(n => ({ id: n, name: n })), k, { empty: '선택' })}</select>`;
  const row = x => `<tr data-x="${x.id || ''}">
    <td>${x.waypoint ? `<b>경유비</b><br><span class="sub">${esc(x.waypoint)}</span><input type="hidden" name="kind" value="${esc(x.kind || '경유비')}">` : kindSel(x.kind)}</td>
    ${showSale ? `<td>${fault ? '<span class="sub">당사 귀책</span>' : commaInput('sale_amount', x.sale_amount || '')}</td>` : ''}
    ${showBuy ? `<td>${commaInput('purchase_amount', x.purchase_amount || '')}</td>` : ''}
    ${showHaul ? `<td>${commaInput('haul_amount', x.haul_amount || '')}</td>` : ''}
    <td><input class="inp" name="note" maxlength="200" value="${esc(x.note || '')}" placeholder="예: 2시간 대기"></td>
    <td>${x.waypoint ? '' : '<button type="button" class="btn sm" data-rm>삭제</button>'}</td></tr>`;
  const m = modal(`추가비 · ${d.dispatch_no}`, `
    <table class="t"><thead><tr><th style="min-width:130px">항목</th>${showSale ? '<th>고객사 청구</th>' : ''}${showBuy ? '<th>협력사 지급</th>' : ''}${showHaul ? '<th>수송협력사 지급 <span class="sub">참고</span></th>' : ''}<th>메모</th><th></th></tr></thead>
    <tbody data-rows>${rows.map(row).join('')}</tbody></table>
    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;gap:8px;flex-wrap:wrap"><button type="button" class="btn sm" data-add>${icon.plus}추가비 (회차비·대기비 등)</button><span class="sub" data-total></span></div>
    <p class="sub" style="margin:8px 0 0">협력사 지급을 적으면 고객사 청구(목표가)는 ${won(L?.extra_markup ?? 10000)}원을 더한 금액으로 채워지고 고칠 수 있습니다(1차 협력사는 그대로 넘김). 경유비는 경유지마다 자동으로 생기고, 배차 기준정보의 기본 경유비(수도권·지방, 동일권역·타권역)가 들어갑니다. 금액은 원, 부가세 별도. 정산의 매출·매입에 더해집니다.</p>`,
    { footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>저장</button>', wide: true });
  const tb = m.el.querySelector('[data-rows]');
  const total = () => {
    const sum = k => [...tb.querySelectorAll(`[name=${k}]`)].reduce((a, i) => a + toInt(i.value), 0);
    m.el.querySelector('[data-total]').textContent = [showSale && !fault && `청구 합계 ${won(sum('sale_amount'))}원`, showBuy && `지급 합계 ${won(sum('purchase_amount'))}원`].filter(Boolean).join(' · ');
  };
  // 협력사 지급을 적으면 고객사 청구 = 지급 + 1만 원, 수송협력사 = 지급 그대로 (12-22 사용자: 1차 협력사는 그대로 넘김). 직접 고친 칸은 그대로
  tb.addEventListener('input', e => {
    const t = e.target;
    if (t.classList.contains('num')) { const n = toInt(t.value); t.value = n ? won(n) : ''; if (t.name !== 'purchase_amount') t.dataset.manual = '1'; }
    if (t.name === 'purchase_amount') {
      const tr = t.closest('tr'), n = toInt(t.value);
      const sale = tr.querySelector('[name=sale_amount]'), haul = tr.querySelector('[name=haul_amount]');
      if (sale && !sale.dataset.manual) sale.value = n ? won(n + (L?.extra_markup ?? 10000)) : '';
      if (haul && !haul.dataset.manual) haul.value = n ? won(n) : '';
    }
    total();
  });
  tb.addEventListener('click', e => { if (e.target.closest('[data-rm]')) { e.target.closest('tr').remove(); total(); } });
  m.el.querySelector('[data-add]').onclick = () => { tb.insertAdjacentHTML('beforeend', row({ kind: '' })); tb.lastElementChild.querySelector('select')?.focus(); };
  if (!rows.some(x => !x.waypoint)) m.el.querySelector('[data-add]').click();
  total();
  m.el.querySelector('[data-ok]').onclick = async () => {
    const extras = [...tb.querySelectorAll('tr')].map(tr => {
      const g = n => tr.querySelector(`[name=${n}]`)?.value ?? '';
      return { id: tr.dataset.x || null, kind: g('kind'), sale_amount: toInt(g('sale_amount')), purchase_amount: toInt(g('purchase_amount')), haul_amount: toInt(g('haul_amount')), note: g('note') };
    });
    try { const body = { extras, extras_mark: mark }, r = await saveConfirmed(body, () => api(`/transport/dispatches/${d.id}/extras`, { method: 'PUT', body })); toast('추가비를 저장했습니다.'); m.close(); onSaved?.(r); }
    catch (e) { fail(e); }
  };
}

/** 확정한 정산의 금액이 바뀌는 저장은 대표·수석에게 한 번 더 물어봄 */
function saveConfirmed(body, send) {
  return send().catch(e => {
    if (!e.fields?.confirmed || !confirm(`${e.message}\n\n그래도 저장할까요?`)) throw e;
    body.confirmed_ok = 1;
    return send();
  });
}

// ───────────── 배차 팝업 (등록 · 상세 · 수정) ─────────────
/**
 * 같은 주소로 배차가 여러 번 쌓인 일회성 장소: 센터로 등록할지 묻고, 누르면 주소·담당자를 채운 센터 등록 창을 엶 (12-21 사용자 요청)
 */
/** 목록에서 상호명으로도 찾게: 고객사·수송사 번호 → 거래처 상호명 */
const fullName = kind => o => { const p = (L.partners || []).find(x => String(x[kind + '_id']) === o.value); return p ? [p.full_name, p.name] : ''; };

function suggestCenter(x) {
  return new Promise(resolve => {
    const m = modal('센터로 등록할까요?', `<p style="margin:0;line-height:1.6">${esc(x.side)} <b>${esc(x.address)}</b> 주소로 배차가 <b>${x.count}번</b> 있었습니다.<br>센터로 등록해 두면 다음부터 센터명으로 바로 고를 수 있습니다.</p>`,
      { footer: '<button type="button" class="btn" data-close>나중에</button><button type="button" class="btn primary" data-ok>센터 등록</button>', onClose: () => resolve() });
    m.el.querySelector('[data-ok]').onclick = async () => {
      m.close();
      const [address, address_detail] = splitAddress(x.address);
      const L2 = await lookups(true).catch(() => null);
      if (!L2) return;
      editCenter({ active: 1, name: '', address, address_detail, contact_name: x.contact_name || '', contact_phone: x.contact_phone || '', sido: x.sido, sigungu: x.sigungu, dong: x.dong },
        { L: L2, onSaved: () => toast('센터로 등록했습니다. 다음 배차부터 센터명으로 고를 수 있습니다.') });
    };
  });
}

let popup = null;    // 열려 있는 팝업
let dirty = false;   // 저장하지 않은 입력이 있는지
let openSeq = 0;
const okToLeave = () => !dirty || confirm('저장하지 않은 내용이 있습니다. 그만둘까요?');
function showPopup() {
  dirty = false;
  if (popup) return popup.el;
  const leave = () => popup?.close();
  popup = modal('배차', '', {
    canClose: () => { const was = dirty, ok = okToLeave(); if (ok && was && isMobile() && !selectedId) clearDraft(); return ok; },
    onClose: () => {
      popup = null; dirty = false; selectedId = null; highlight();
      window.removeEventListener('hashchange', leave);
      if (location.hash.startsWith('#/dispatch/')) history.replaceState(null, '', '#/dispatch');
    },
  });
  window.addEventListener('hashchange', leave); // 다른 메뉴로 가면 닫음
  popup.el.classList.add('panel');
  popup.el.classList.add('dispatch-pop'); // 화면 가득 3단 (12-21 사용자 결정: 스크롤 없이 한눈에)
  return popup.el;
}
/** 자주쓰는 배차 목록 (12-22 사용자, 전 직원 공유) */
let tplList = [];
async function loadTemplates() {
  if (!state.user.internal) { tplList = []; return; }
  try { tplList = (await api('/transport/dispatch-templates')).items || []; } catch { tplList = []; }
}
function manageTemplates(onDone) {
  const body = () => tplList.length ? `<table class="t"><thead><tr><th>이름</th><th>고객사</th><th>구간</th><th class="r">불러온 횟수</th><th></th></tr></thead><tbody>
    ${tplList.map(t => `<tr data-t="${t.id}"><td><input class="inp" value="${esc(t.name)}" maxlength="100" data-name style="height:34px"></td><td>${esc(t.customer_name || '—')}</td>
      <td class="sub">${esc(t.data.origin || '')}${(t.data.waypoints || []).length ? ' → ' + t.data.waypoints.map(esc).join(' → ') : ''} → ${esc(t.data.destination || '')} · ${esc(t.data.vehicle_type || '')}</td><td class="r">${t.use_count}</td>
      <td style="white-space:nowrap">${can('transport.dispatch.edit') ? '<button type="button" class="btn sm" data-rename>이름 저장</button> <button type="button" class="btn sm warn" data-rm>삭제</button>' : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">저장한 자주쓰는 배차가 없습니다.</div>';
  const m = modal('자주쓰는 배차 관리', `<div data-body>${body()}</div><p class="sub" style="margin:8px 0 0">배차 등록 창의 [자주쓰는 배차로 저장]으로 추가합니다. 전 직원이 함께 씁니다.</p>`, { wide: true, onClose: onDone });
  m.el.addEventListener('click', async e => {
    const tr = e.target.closest('[data-t]'); if (!tr) return;
    const id = tr.dataset.t, t = tplList.find(x => String(x.id) === id);
    try {
      if (e.target.closest('[data-rename]')) { await api(`/transport/dispatch-templates/${id}`, { method: 'PUT', body: { name: tr.querySelector('[data-name]').value } }); toast('이름을 바꿨습니다.'); }
      else if (e.target.closest('[data-rm]')) { if (!confirm(`"${t.name}"을 삭제할까요?`)) return; await api(`/transport/dispatch-templates/${id}`, { method: 'DELETE' }); toast('삭제했습니다.'); }
      else return;
      await loadTemplates(); m.el.querySelector('[data-body]').innerHTML = body();
    } catch (err) { fail(err); }
  });
}

async function openPanel(page, id, editing = false, prefill = null) {
  const seq = ++openSeq;
  let d = null;
  if (id) {
    try { d = await api(`/transport/dispatches/${id}`); } catch (e) { fail(e); return; }
    if (seq !== openSeq) return; // 그 사이 다른 배차를 엶
  }
  const panel = showPopup();
  const setDirty = () => { dirty = true; };
  selectedId = id || null;
  highlight();
  if (id) history.replaceState(null, '', `#/dispatch/${id}`);
  const canEdit = state.user.internal && can('transport.dispatch.edit') && !(d && d.locked);
  const editable = canEdit && (!d || editing);
  const viewing = d && canEdit && !editing; // 보기: 입력 칸은 잠그고 [수정]·[배차 취소]·[보내기] 를 보임
  const v = d || {
    status: 'waiting', billing_type: 'customer', center_id: oneByName(L.centers, filters.center_q), customer_id: oneByName(L.customers, filters.customer_q),
    load_at: `${oneDay() || today()} 09:00`, charges: [], attachments: [],
    handling: (L.handling_types || []).find(h => /파레트|파렛트/.test(h)) || '', // 새 배차 수작업 여부 기본 = 파레트 (12-21 사용자)
    // 자주쓰는 배차·복사: 구간·고객사·톤수 등만 채우고 운임은 단가표에서 다시 (12-22 사용자)
    ...(prefill ? { ...prefill, charges: prefill.charges || (prefill.billing_account_id ? [{ billing_account_id: prefill.billing_account_id }] : []) } : {}),
  };
  const isNew = !d;
  if (isNew && state.user.internal && !prefill) { await loadTemplates(); if (seq !== openSeq) return; }
  const single = (v.charges || [])[0];
  const pending = d && pendingSubs.some(s => s.id === d.id);
  const showSale = can('transport.amount.sale'), showBuy = can('transport.amount.purchase');
  const dis = editable ? '' : 'disabled';
  const places = placeList(L);
  const auto = editable && L.route_enabled ? ' · 자동' : '';

  const mobile = isMobile();
  const draft = mobile && isNew && !prefill ? readDraft() : null;
  delete panel.dataset.at; panel.classList.remove('m-view');
  panel.innerHTML = `
  <div class="ph"><div style="flex:1;display:flex;flex-direction:column;gap:4px">
    <span class="sub">${isNew ? '새 배차' : esc(v.dispatch_no) + ' · ' + esc(v.customer_name)}</span>
    <h2>${isNew ? '배차 등록' : editable ? '배차 수정' : '배차 상세'}</h2></div>
    ${editable ? `<div class="ph-tools">${can('master.edit') ? `<button type="button" class="btn sm primary" data-reg-partner>${icon.plus}거래처 등록</button><button type="button" class="btn sm primary" data-reg-center>${icon.plus}센터 등록</button>` : ''}
      <a class="btn sm primary" href="${PALLET_URL}" target="_blank" rel="noopener noreferrer" title="한국파렛트풀 사이트가 새 창으로 열립니다" style="text-decoration:none">파레트 등록</a></div>` : ''}
    ${isNew && editable ? `<div class="ph-tools" style="gap:6px"><select class="inp" data-tpl style="height:34px;width:auto;max-width:260px"><option value="">자주쓰는 배차 불러오기</option>${tplList.map(t => `<option value="${t.id}">${esc(t.name)}${t.customer_name ? ` · ${esc(t.customer_name)}` : ''}</option>`).join('')}</select>
      <button type="button" class="btn sm" data-tpl-save>자주쓰는 배차로 저장</button>${tplList.length ? '<button type="button" class="btn sm" data-tpl-manage>관리</button>' : ''}</div>` : ''}
    ${viewing && state.user.internal ? '<div class="ph-tools" style="gap:6px"><button type="button" class="btn sm" data-copy title="이 배차의 구간·고객사·톤수 등으로 새 배차를 엽니다 (운임·날짜·기사는 새로)">복사해서 새 배차</button><button type="button" class="btn sm" data-tpl-save>자주쓰는 배차로 저장</button></div>' : ''}
    ${!isNew ? `<span class="pill ${STATUS_PILL[v.status]}">${esc(v.status_label)}</span>` : ''}
    <button type="button" class="x-btn" data-close aria-label="닫기">×</button>
  </div>
  <form class="pb" data-form novalidate>
    ${d?.locked ? '<div class="notice">정산이 마감된 달의 배차라 수정할 수 없습니다.</div>' : ''}
    ${pending ? `<div class="notice navy" style="flex-direction:column">
      <b>협력사 입력이 도착했습니다</b><span>${esc(v.haul_carrier_name || v.carrier_name)} · ${esc(v.plate_no)} ${esc(v.driver_name)} ${esc(v.driver_phone)}${v.entry_at ? ` · 입차 예정 ${esc(mdhm(v.entry_at))}` : ''}${v.eta_at ? ` · 도착예정 ${esc(mdhm(v.eta_at))}` : ''}${showBuy && Number(v.haul_carrier_name ? v.haul_amount : v.purchase_amount) ? ' · 안내 단가 ' + won(v.haul_carrier_name ? v.haul_amount : v.purchase_amount) + '원' : ''}${v.carrier_note ? `<br>비고: ${esc(v.carrier_note)}` : ''}</span>
      ${viewing ? `<div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn kakao sm" data-share-customer>${icon.chat}고객사 단톡방에 공유</button><button type="button" class="btn sm" data-check>확인 완료</button></div>` : ''}
    </div>` : ''}

    ${draft ? `<div class="notice navy" data-step="1" data-draft style="align-items:center;flex-wrap:wrap"><span style="flex:1 1 180px"><b>작성하던 배차가 있습니다</b><br>${esc([draft.data.origin, draft.data.destination].filter(Boolean).join(' → ') || '구간 미입력')}</span><button type="button" class="btn sm primary" data-draft-open>이어서 작성</button><button type="button" class="btn sm" data-draft-drop>지우기</button></div>` : ''}
    ${mobile && !editable ? detailSummary(v, places) : ''}
    <div class="dcols"><div class="dcol">
    <div class="grid g3" data-step="1">
      <label class="field">고객사명<select class="inp" name="customer_id" ${dis}>${options(L.customers, v.customer_id, { empty: '선택' })}</select></label>
      <label class="field">상태<select class="inp" name="status" ${dis}>${options(Object.entries(L.statuses).map(([id, name]) => ({ id, name })), v.status)}</select></label>
      ${state.user.internal ? `<label class="field">배차 목적<select class="inp" name="purpose" ${dis}>${nameOptions(L.purposes || [], v.purpose, '선택')}</select></label>` : ''}
    </div>

    ${showSale ? `<div data-step="3" style="display:flex;flex-direction:column;gap:10px">
      <span class="sec-t">청구</span>
      <label class="field" data-single-billing>청구처명<select class="inp" name="billing_account_id" ${dis}></select></label>
      <label class="field" data-billing-off hidden>청구처명<input class="inp" disabled></label>
      <div class="choice" role="group" aria-label="청구 구분">
        <button type="button" data-bt="customer" aria-pressed="${v.billing_type !== 'company_fault'}" ${dis}>고객사 청구</button>
        <button type="button" class="o" data-bt="company_fault" aria-pressed="${v.billing_type === 'company_fault'}" ${dis}>당사 귀책 (청구 없음)</button>
      </div>
      <input type="hidden" name="billing_type" value="${v.billing_type === 'company_fault' ? 'company_fault' : 'customer'}">
      <div class="notice" data-bill-fault style="flex-direction:column" hidden>
        <label class="field" style="color:var(--orange-d)">귀책 사유 (필수)<select class="inp" name="fault_reason" ${dis}>${nameOptions(L.fault_reasons, v.fault_reason, '선택')}</select></label>
        <label class="field" style="color:var(--orange-d);align-self:stretch">귀책 내용 (필수)<textarea class="inp" name="fault_note" rows="2" maxlength="500" placeholder="언제, 무엇이, 왜 그렇게 됐는지 적어 주세요" ${dis}>${esc(v.fault_note)}</textarea></label>
        <span>고객사에 청구하지 않고 운송비를 당사 비용으로 처리합니다. 정산에서 "당사 귀책 비용"으로 따로 모입니다.</span>
      </div>
      <div data-bill-customer>
        <label style="display:flex;align-items:center;gap:8px;font-size:13px"><input type="checkbox" data-split ${v.split_basis ? 'checked' : ''} ${dis} style="width:18px;height:18px;accent-color:var(--navy)">합적 (청구처를 여러 곳 선택)</label>
        <div class="box" data-split-box style="margin-top:10px" hidden>
          <div class="bh"><span style="flex:1">합적 청구처</span><label style="display:flex;align-items:center;gap:6px;font-weight:400;color:var(--muted)">기준<select class="inp sm" name="split_basis" style="width:auto" ${dis}>${options(Object.entries(L.split_bases).filter(([id]) => !['weight', 'cbm'].includes(id) || id === v.split_basis).map(([id, name]) => ({ id, name })), v.split_basis || 'pallet')}</select></label></div>
          <div data-lines></div>
          ${editable ? '<button type="button" class="btn link" data-add-line style="height:38px;width:100%">+ 청구처 추가</button>' : ''}
        </div>
      </div>
    </div>` : ''}

    ${state.user.internal ? `<label class="field" data-step="3">메모<textarea class="inp" name="memo" rows="2" ${dis}>${esc(v.memo)}</textarea></label>` : ''}
    ${!isNew ? `<div style="display:flex;flex-direction:column;gap:10px" data-files-sec data-step="3" data-keep>
      <div class="sec-t">사진 · 인수증 <span class="sub">${mobile ? '여러 장을 한 번에 고를 수 있습니다' : '카톡·문자로 받은 사진을 끌어다 놓거나 붙여넣기(Ctrl+V)'}</span></div>
      ${can('transport.attachment.upload') ? `<div class="drop" data-drop>
        <div style="display:flex;gap:8px;justify-content:center;align-items:center;flex-wrap:wrap">
          <select class="inp sm" data-kind style="width:auto" aria-label="첨부 종류"><option value="pod">인수증</option><option value="photo">사진</option><option value="other">기타</option></select>
          <label class="btn sm">${mobile ? '사진 찍기 · 선택' : '파일 선택'}<input type="file" multiple accept="image/*,application/pdf" data-file hidden></label>
        </div>
        ${mobile ? '' : '<div>여기로 끌어다 놓거나, 카톡 PC에서 이미지 복사 후 이 화면에서 Ctrl+V</div>'}
      </div>` : ''}
      <div class="files" data-files></div>
    </div>` : ''}

    ${d?.history?.length ? `<section data-step="3" data-keep><div class="sec-t">변경 이력 ${d.history.length}</div><div class="hist" style="margin-top:8px">${d.history.map(historyRow).join('')}</div></section>` : ''}
    </div><div class="dcol" data-step="1">
    <div class="route">
      <div class="dots"><i></i><s></s><i class="f"></i></div>
      <div style="flex:1;display:flex;flex-direction:column;gap:10px">
        ${addrField('origin', '상차지', v, places, dis)}
        <div data-vias style="display:flex;flex-direction:column;gap:10px"></div>
        ${editable ? '<button type="button" class="btn link" data-add-via style="align-self:flex-start;height:30px">+ 경유지 추가</button>' : ''}
        ${addrField('dest', '하차지', v, places, dis)}
      </div>
    </div>
        <div class="grid g2">
          ${nowField('load_at', 'load_now', '상차 일시', '즉시 상차', v.load_at, v.load_now, '', dis, editable)}
          ${nowField('requested_arrival_at', 'unload_now', '하차 일시', '즉시 하차', v.requested_arrival_at, v.unload_now, auto, dis, editable)}
        </div>
        <div class="grid g2">
          <label class="field">운송 거리${auto}<span class="unit-wrap"><input class="inp num" name="distance_km" inputmode="decimal" value="${esc(v.distance_km ?? '')}" ${dis}><i>km</i></span></label>
          <label class="field">예상 소요 시간${auto}<input class="inp" data-eta-text placeholder="예: 3시간 20분" ${dis}><input type="hidden" name="eta_at" value="${esc(toLocalInput(v.eta_at))}"><input type="hidden" name="duration_min" value="${esc(Number(v.duration_min) || '')}"></label>
        </div>
        ${editable ? `<div class="sub" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span data-route>${L.route_enabled ? '상차지와 하차지를 넣으면 거리, 도착 시간, 하차 일시가 계산됩니다.' : '지도 키를 등록하기 전이라 거리와 도착 시간은 직접 적어 주세요.'}</span>${L.route_enabled ? '<button type="button" class="btn link" data-calc style="height:28px;font-size:12px">다시 계산</button>' : ''}</div>` : ''}
        ${L.map_key ? '<div class="dmap" data-map hidden></div>' : ''}
        ${v.status === 'delivered' || v.arrived_at ? `<label class="field">실제 도착<input class="inp" type="datetime-local" name="arrived_at" value="${esc(toLocalInput(v.arrived_at))}" ${dis}></label>` : ''}

    </div><div class="dcol" data-step="2">
    <div class="grid g3">
      <label class="field">톤수<select class="inp" name="vehicle_type" ${dis}>${nameOptions(L.vehicle_types, v.vehicle_type, '선택')}</select></label>
      <label class="field">구분<select class="inp" name="body_type" ${dis}>${(isNew ? '' : `<option value="" ${v.body_type ? '' : 'selected'}>선택</option>`) + BODY_TYPES.map(x => `<option ${x === (v.body_type || (isNew ? BODY_TYPES[0] : '')) ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
      <label class="field">파렛트 유형<select class="inp" name="pallet_type" ${dis}>${palletOptions(v.pallet_type)}</select></label>
      <label class="field">파렛트 수<input class="inp num" name="pallets" inputmode="decimal" value="${esc(v.pallets ?? '')}" ${dis}></label>
      <label class="field">수작업 여부<select class="inp" name="handling" ${dis}>${nameOptions(L.handling_types, v.handling, '선택')}</select></label>
    </div>
    ${L.load_guide ? '<div class="box" data-load-guide hidden></div>' : ''}

    ${editable && (showSale || showBuy) ? '<div class="notice navy" data-rate style="flex-direction:column;gap:6px" hidden></div>' : ''}
    <input type="hidden" name="sale_rate_id" value="${esc(v.sale_rate_id ?? '')}"><input type="hidden" name="purchase_rate_id" value="${esc(v.purchase_rate_id ?? '')}">

    <div style="display:flex;flex-direction:column;gap:10px">
    ${state.user.internal ? `<label class="field">배차 비고 <span class="sub">배차 정보 보내기 문구 맨 아래 "비고"로 들어갑니다</span><textarea class="inp" name="dispatch_note" rows="2" maxlength="500" ${dis}>${esc(v.dispatch_note)}</textarea></label>` : ''}
      <div class="sec-t" style="justify-content:space-between"><span>차량 배정</span>${viewing ? `<button type="button" class="btn sm" data-link>${icon.link}협력사 입력 링크</button>` : ''}</div>
      ${editable && showBuy ? '<div class="box" data-carrier-rates></div>' : ''}
      <div class="grid g2">
        <label class="field">협력사 (필수)<select class="inp" name="carrier_id" ${dis}>${options(L.carriers, v.carrier_id, { empty: '선택', label: c => c.kind === 'own' ? `${c.name} (자사)` : c.name })}</select></label>
        ${state.user.internal ? `<label class="field" title="고르면 차량번호·기사명·기사 연락처가 모두 등록될 때 바로 완료가 됩니다. 비워 두면 고객사에 안내를 보낼 때 완료됩니다.">완료 조건<select class="inp" name="auto_done" ${dis}><option value=""></option><option value="1" ${Number(v.auto_done) ? 'selected' : ''}>${AUTO_DONE}</option></select></label>` : ''}
        <label class="field" data-veh>등록 차량<select class="inp" name="vehicle_id" ${dis}></select></label>
      </div>
      ${showBuy && state.user.internal ? `<div class="grid g2">
        <label class="field">수송협력사 <span class="sub">실제 운송, 없으면 비움</span><select class="inp" name="haul_carrier_id" ${dis}>${options(L.carriers, v.haul_carrier_id, { empty: '없음' })}</select></label>
        <label class="field">수송 운임 <span class="sub">참고, 정산 제외</span>${commaInput('haul_amount', v.haul_amount, dis)}</label>
      </div>` : ''}
      <div class="grid g3">
        <label class="field">차량번호<input class="inp" name="plate_no" value="${esc(v.plate_no)}" ${dis}></label>
        <label class="field">기사명<input class="inp" name="driver_name" value="${esc(v.driver_name)}" ${dis}></label>
        <label class="field">기사 연락처<input class="inp" name="driver_phone" inputmode="tel" value="${esc(v.driver_phone)}" ${dis}></label>
      </div>
      <div class="grid g3">
        <label class="field" style="grid-column:span 2;white-space:nowrap" title="상차지 입차 예정 시각 (협력사가 링크로 입력)">입차 예정 시간<input class="inp" type="datetime-local" name="entry_at" value="${esc(toLocalInput(v.entry_at))}" ${dis}></label>
        ${state.user.internal ? `<label class="field">비고<input class="inp" name="vehicle_note" maxlength="300" value="${esc(v.vehicle_note)}" ${dis}></label>` : ''}
        ${showSale ? `<label class="field" data-sale-wrap hidden>고객사 운임 (안내 단가)${commaInput('sale_amount', v.sale_amount, dis)}</label>` : ''}
        ${showSale && state.user.internal ? `<label class="field" title="다른 고객사가 같은 구간을 문의할 때 안내하는 단가 (내부 직원만, 정산에는 안 들어감)">목표단가 (내부)${commaInput('target_amount', v.target_amount, dis)}</label>` : ''}
        ${showBuy ? `<label class="field">운임 단가 (협력사 지급)${commaInput('purchase_amount', v.purchase_amount, dis)}</label>` : ''}
        ${showBuy && state.user.internal ? '<div class="field" data-pnl style="grid-column:1/-1"></div>' : ''}
        ${v.carrier_note ? `<div class="field">협력사 비고 <span class="sub" style="font-weight:400;white-space:pre-wrap">${esc(v.carrier_note)}</span></div>` : ''}
      </div>
      ${v.carrier_submitted_at ? `<span class="sub">협력사 링크 입력: ${esc(mdhm(v.carrier_submitted_at))}</span>` : ''}
      ${d && state.user.internal ? `<div class="sec-t" style="justify-content:space-between"><span>추가비 <span class="sub" style="font-weight:400">경유비·회차비·대기비</span></span>${canEdit && d.status !== 'cancelled' ? '<button type="button" class="btn sm" data-extras>추가비</button>' : ''}</div>
      <div data-extra-list>${extrasSummary(d.extras || [], showSale, showBuy)}</div>` : ''}
    </div>


    </div></div>
  </form>
  <div class="pf">
    ${viewing && can('transport.dispatch.delete') ? '<button type="button" class="btn lg" data-del>삭제</button>' : ''}
    ${viewing ? (d.status === 'cancelled' ? '<button type="button" class="btn lg" data-restore>취소 되돌리기</button>' : '<button type="button" class="btn lg warn" data-cancel>배차 취소</button>') : ''}
    ${viewing && can('transport.dispatch.edit') && ['waiting', 'assigned', 'in_transit'].includes(d.status) ? '<button type="button" class="btn lg" data-done title="고객사에 안내를 보내지 않는 배차를 완료로 바꿉니다">완료 처리</button>' : ''}
    ${viewing && can('transport.dispatch.edit') && d.status === 'delivered' ? '<button type="button" class="btn lg" data-undone>완료 되돌리기</button>' : ''}
    <span style="flex:1"></span>
    ${viewing ? `<button type="button" class="btn lg" data-send>${icon.chat}보내기</button>` : ''}
    ${!isNew && editable ? '<button type="button" class="btn lg" data-back>수정 취소</button>' : `<button type="button" class="btn lg" data-close>${isNew ? '취소' : '닫기'}</button>`}
    ${viewing ? '<button type="button" class="btn primary lg" data-edit>수정</button>' : ''}
    ${editable ? `<button type="button" class="btn primary lg" data-save>${isNew ? '등록' : '저장'}</button>` : ''}
  </div>`;

  const form = panel.querySelector('[data-form]');
  // 고객사명·협력사·수송협력사: 목록 대신 글자를 적어 찾기 (12-23 사용자). 약칭·상호명 둘 다로 찾음
  combo(form.customer_id, { extra: fullName('customer') });
  combo(form.carrier_id, { extra: fullName('carrier') });
  combo(form.haul_carrier_id, { extra: fullName('carrier'), placeholder: '없음' });
  panel.scrollTop = 0;
  const steps = mobile && editable ? bindSteps(panel, form, isNew) : null;
  if (mobile && !editable) arrangeDetail(panel);
  panel.querySelector('[data-draft-open]')?.addEventListener('click', () => { dirty = false; openPanel(page, null, false, draft.data).then(() => setDirty()); });
  panel.querySelector('[data-draft-drop]')?.addEventListener('click', e => { clearDraft(); e.target.closest('[data-draft]').remove(); });
  // 첨부는 바로 저장되므로 빼고, 나머지 입력이 바뀌면 닫기 전에 물어봄
  if (editable) for (const t of ['input', 'change']) form.addEventListener(t, e => { if (e.isTrusted && !e.target.closest('[data-files-sec]')) setDirty(); });
  panel.querySelector('[data-edit]')?.addEventListener('click', () => openPanel(page, d.id, true));
  panel.querySelector('[data-back]')?.addEventListener('click', () => { if (okToLeave()) openPanel(page, d.id); });
  // 운행 취소: 기록은 남기고 상태만 바꿈 (정산·대시보드에서 빠짐)
  async function setStatus(status, done) {
    try { await api(`/transport/dispatches/${d.id}/status`, { method: 'POST', body: { status } }); toast(done); await loadList(page); openPanel(page, d.id); } catch (e) { fail(e); }
  }
  // 고객사에 안내를 보내지 않는 배차도 완료할 수 있게 (12-21 사용자 요청)
  panel.querySelector('[data-done]')?.addEventListener('click', () => setStatus('delivered', '완료로 바꿨습니다.'));
  panel.querySelector('[data-undone]')?.addEventListener('click', () => setStatus('assigned', '상차 대기로 되돌렸습니다.'));
  panel.querySelector('[data-cancel]')?.addEventListener('click', () => {
    if (confirm(`${d.dispatch_no} 배차를 취소할까요?\n기록은 남고 정산에서는 빠집니다. 나중에 되돌릴 수 있습니다.`)) setStatus('cancelled', '배차를 취소했습니다.');
  });
  panel.querySelector('[data-restore]')?.addEventListener('click', () => setStatus(d.carrier_id ? 'assigned' : 'waiting', '취소를 되돌렸습니다. 상태를 확인하세요.'));

  // 수송사 → 차량 목록
  if (form.driver_phone) bindPhone(form.driver_phone);
  const carrierSel = form.carrier_id, vehicleSel = form.vehicle_id;
  function fillVehicles(sel) {
    // 수송협력사가 있으면 실제 운송하는 수송협력사 차량
    const owner = form.haul_carrier_id?.value || carrierSel.value;
    const list = L.vehicles.filter(x => String(x.carrier_id) === owner);
    panel.querySelector('[data-veh]').hidden = !list.length;
    vehicleSel.innerHTML = options(list, sel, { empty: list.length ? '직접 입력' : '등록 차량 없음', label: x => `${x.plate_no}${x.vehicle_type ? ' · ' + x.vehicle_type : ''}${x.driver_name ? ' · ' + x.driver_name : ''}` });
  }
  fillVehicles(v.vehicle_id);
  carrierSel.addEventListener('change', () => {
    fillVehicles('');
    // 단가표에서 온 운임은 협력사가 바뀌면 맞지 않으므로 지우고 새 협력사 단가를 다시 찾음 (직접 적은 금액은 둠)
    if (form.purchase_amount && form.purchase_rate_id.value) { form.purchase_amount.value = ''; form.purchase_rate_id.value = ''; }
  });
  vehicleSel.addEventListener('change', () => {
    const x = L.vehicles.find(y => String(y.id) === vehicleSel.value);
    if (x) { form.plate_no.value = x.plate_no || ''; form.driver_name.value = x.driver_name || ''; form.driver_phone.value = x.driver_phone || ''; }
  });

  // 적재 참고: 고른 톤수의 적재함 길이와 파렛트 유형별 적재 개수 (기준정보에 적어 둔 값, 저장을 막지 않음)
  const guideBox = panel.querySelector('[data-load-guide]');
  function drawGuide() {
    if (!guideBox) return;
    const ton = form.vehicle_type.value, type = form.pallet_type.value;
    guideBox.hidden = !ton;
    if (!ton) return;
    const g = L.load_guide, t = g.tons.find(x => x.name === ton);
    const list = g.loads.filter(x => x.ton === ton);
    const hit = list.find(x => x.pallet === type), n = Number(form.pallets.value) || 0;
    const row = (k, val) => `<div class="row"><span class="sub" style="min-width:110px">${k}</span><span style="flex:1">${val}</span></div>`;
    const none = '<span class="sub">기준정보에 아직 없습니다</span>';
    guideBox.innerHTML = `<div class="bh"><span style="flex:1">${esc(ton)} 적재 참고</span><span class="sub">톤수·유형을 고르면 적재 개수가 파렛트 수에 들어갑니다</span></div>`
      + row('차량 길이', t?.length_m ? `<b>${esc(Number(t.length_m))} m</b>` : none)
      + (type ? row(`${esc(type)} 적재 개수`, hit ? `<b>${esc(hit.qty)}개</b>${n > hit.qty ? ` <span class="pill orange">입력한 ${esc(n)}개가 더 많습니다</span>` : ''}` : none)
        : row('적재 개수', list.length ? list.map(x => `${esc(x.pallet)} <b>${esc(x.qty)}개</b>`).join(' · ') : none));
  }
  // 톤수·파렛트 유형을 고르면 기준정보의 적재 개수를 파렛트 수로 바로 넣고, 수작업 여부는 파레트로 (12-21 사용자 요청)
  let autoPallets = null;
  function fillPallets() {
    const ton = form.vehicle_type.value, type = form.pallet_type.value;
    const hit = ton && type && L.load_guide?.loads.find(x => x.ton === ton && x.pallet === type);
    // 기준정보에 없는 조합이면, 앞서 자동으로 넣은 개수는 비움 (직접 적은 수는 그대로)
    const next = hit ? String(hit.qty) : (form.pallets.value === autoPallets ? '' : null);
    if (next !== null && next !== form.pallets.value) { form.pallets.value = next; form.pallets.dispatchEvent(new Event('input', { bubbles: true })); }
    autoPallets = hit ? String(hit.qty) : null;
    const pal = (L.handling_types || []).find(h => /파레트|파렛트/.test(h));
    if (type && pal && form.handling) form.handling.value = pal;
  }
  ['vehicle_type', 'pallet_type'].forEach(k => form[k].addEventListener('change', () => { fillPallets(); drawGuide(); }));
  form.pallets.addEventListener('input', drawGuide);
  drawGuide();

  // 금액 입력: 쉼표 표시
  form.addEventListener('input', e => {
    if (e.target.classList.contains('num') && e.target.inputMode === 'numeric') {
      const n = toInt(e.target.value); e.target.value = e.target.value.trim() === '' ? '' : n.toLocaleString('ko-KR');
    }
  });

  // 청구 구분 · 합적
  // 합적 줄 = 청구처(거래처) 하나. 예전에 저장한 줄은 고객사·청구처 연결을 그대로 둠
  const partnerOf = cid => (L.partners || []).find(p => String(p.customer_id) === String(cid) && p.is_customer == 1);
  let lines = (v.split_basis ? v.charges : []).map(c => {
    const pid = String(c.bill_partner_id || partnerOf(c.customer_id)?.id || '');
    return { ...c, partner_id: pid, saved: { partner_id: pid, customer_id: c.customer_id, billing_account_id: c.billing_account_id, name: c.billing_name || c.customer_name } };
  });
  const roles = p => [p.is_customer == 1 && '고객사', p.is_operator == 1 && '운영사', p.is_carrier == 1 && '협력사'].filter(Boolean).join('·');
  function lineOptions(l) {
    const list = L.partners || [], s = l.saved;
    const gone = s && !list.some(p => String(p.id) === s.partner_id) ? `<option value="${esc(s.partner_id)}"${l.partner_id === s.partner_id ? ' selected' : ''}>${esc(s.name || '이전 청구처')}</option>` : '';
    return options(list, l.partner_id, { empty: '청구처 선택', label: p => p.name + (roles(p) ? ' · ' + roles(p) : '') }) + gone;
  }
  // 청구처가 고객사면 그 고객사의 매출로, 운영사·협력사면 이 배차 고객사의 매출로 잡고 청구처만 지정
  function toCharge(l) {
    const { partner_id: pid, saved, ...rest } = l;
    if (saved && saved.partner_id === pid) return { ...rest, customer_id: saved.customer_id, billing_account_id: saved.billing_account_id, bill_partner_id: '' };
    const p = (L.partners || []).find(x => String(x.id) === String(pid));
    return { ...rest, customer_id: p?.is_customer == 1 && p.customer_id ? p.customer_id : form.customer_id.value, billing_account_id: '', bill_partner_id: pid || '' };
  }
  const partnerFull = id => { const p = (L.partners || []).find(x => String(x.id) === String(id)); return p ? [p.full_name, p.name] : ''; };
  const billFull = o => o.value.startsWith('p:') ? partnerFull(o.value.slice(2)) : partnerFull(L.billing_accounts.find(b => String(b.id) === o.value)?.bill_partner_id);
  const billingFor = cid => L.billing_accounts.filter(b => String(b.customer_id) === String(cid));
  // 청구처 선택: 이 고객사의 청구처 + 다른 거래처(고객사·운영사·협력사)도 바로 고를 수 있음 ("p:거래처번호", 저장할 때 청구처로 추가)
  function billingOptions(cid, sel) {
    const list = billingFor(cid);
    const used = new Set(list.map(b => String(b.bill_partner_id)));
    const others = (L.partners || []).filter(p => !used.has(String(p.id)));
    return `<option value="">${list.length ? '기본 청구처' : '청구처 미등록 (고객사 본인)'}</option>`
      + (list.length ? `<optgroup label="이 고객사의 청구처">${options(list, sel, { label: b => b.name + (b.is_default == 1 ? ' (기본)' : '') })}</optgroup>` : '')
      + (others.length ? `<optgroup label="다른 거래처를 청구처로">${options(others, sel, { value: p => 'p:' + p.id, label: p => p.name + ' · ' + [p.is_customer == 1 && '고객사', p.is_operator == 1 && '운영사', p.is_carrier == 1 && '협력사'].filter(Boolean).join('·') })}</optgroup>` : '');
  }
  function fillSingleBilling(sel) {
    if (!form.billing_account_id) return;
    form.billing_account_id.innerHTML = billingOptions(form.customer_id.value, sel ?? '');
    combo(form.billing_account_id, { extra: billFull });
  }
  function syncBilling() {
    if (!showSale) return;
    const fault = form.billing_type.value === 'company_fault';
    panel.querySelectorAll('[data-bt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.bt === form.billing_type.value)));
    panel.querySelector('[data-bill-customer]').hidden = fault;
    // 고객사 운임 칸은 화면에서 숨김(12-26 사용자: 입차 예정 시간 자리). 값·자동 입력·정산은 그대로
    panel.querySelector('[data-bill-fault]').hidden = !fault;
    const split = panel.querySelector('[data-split]').checked;
    panel.querySelector('[data-split-box]').hidden = !split;
    const off = panel.querySelector('[data-billing-off]');
    panel.querySelector('[data-single-billing]').hidden = split || fault;
    off.hidden = !(split || fault);
    off.querySelector('input').value = fault ? '당사 귀책 (청구 없음)' : '합적: 아래에서 선택';
    if (split && lines.length < 2) {
      if (!lines.length) lines.push({ partner_id: String(partnerOf(form.customer_id.value)?.id || '') });
      lines.push({ partner_id: '' });
    }
    renderLines();
  }
  function renderLines() {
    const box = panel.querySelector('[data-lines]'); if (!box) return;
    const basis = form.split_basis.value, f = BASIS_FIELD[basis];
    box.innerHTML = lines.map((l, i) => `<div class="row" data-line="${i}" style="flex-wrap:wrap">
      <select class="inp sm" data-lf="partner_id" style="flex:1 1 200px" aria-label="청구처 ${i + 1}" ${dis}>${lineOptions(l)}</select>
      ${f ? `<input class="inp sm num" data-lf="${f}" style="width:80px" inputmode="decimal" placeholder="${BASIS_UNIT[basis]}" aria-label="${BASIS_UNIT[basis]}" value="${esc(l[f] ?? '')}" ${dis}>`
          : `<input class="inp sm num" data-lf="amount" style="width:110px" inputmode="numeric" placeholder="금액" aria-label="금액" value="${l.amount != null ? won(l.amount) : ''}" ${dis}>`}
      <span style="min-width:90px;text-align:right;font-weight:600" data-amt>${l.amount != null ? won(l.amount) : '—'}</span>
      ${editable ? `<button type="button" class="x-btn" data-rm="${i}" aria-label="청구처 빼기" style="width:28px;height:28px">×</button>` : ''}
    </div>`).join('');
    box.querySelectorAll('[data-lf=partner_id]').forEach(el => combo(el, { extra: o => partnerFull(o.value) }));
  }
  let previewTimer;
  async function preview() {
    const basis = form.split_basis.value;
    try {
      const r = await api('/transport/dispatches/preview-charges', { method: 'POST', body: { split_basis: basis, sale_amount: toInt(form.sale_amount.value), charges: lines.map(toCharge) } });
      r.lines.forEach((l, i) => { lines[i].amount = l.amount; lines[i].ratio = l.ratio; });
      if (basis === 'fixed') form.sale_amount.value = won(r.total);
      panel.querySelectorAll('[data-line]').forEach((el, i) => {
        el.querySelector('[data-amt]').textContent = `${won(lines[i].amount)}${basis !== 'fixed' ? ` · ${(lines[i].ratio * 100).toFixed(1)}%` : ''}`;
      });
    } catch { /* 입력 중 */ }
  }
  if (showSale) {
    fillSingleBilling(single?.billing_account_id);
    form.customer_id.addEventListener('change', () => { fillSingleBilling(); if (lines[0] && !lines[0].partner_id) { lines[0].partner_id = String(partnerOf(form.customer_id.value)?.id || ''); renderLines(); } });
    panel.querySelectorAll('[data-bt]').forEach(b => b.onclick = () => { form.billing_type.value = b.dataset.bt; setDirty(); syncBilling(); });
    panel.querySelector('[data-split]').onchange = syncBilling;
    form.split_basis.onchange = () => { renderLines(); preview(); };
    form.sale_amount.addEventListener('input', () => { clearTimeout(previewTimer); previewTimer = setTimeout(preview, 250); });
    panel.querySelector('[data-add-line]')?.addEventListener('click', () => { lines.push({ partner_id: '' }); setDirty(); renderLines(); });
    panel.querySelector('[data-lines]').addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { lines.splice(Number(b.dataset.rm), 1); setDirty(); renderLines(); preview(); } });
    panel.querySelector('[data-lines]').addEventListener('input', e => {
      const el = e.target.closest('[data-lf]'); if (!el) return;
      const i = Number(el.closest('[data-line]').dataset.line);
      const k = el.dataset.lf;
      lines[i][k] = k === 'amount' ? toInt(el.value) : el.value;
      clearTimeout(previewTimer); previewTimer = setTimeout(preview, 250);
    });
    syncBilling();
    if (v.split_basis) preview();
  }

  // 협력사 단가: 이 구간·톤수에 등록된 협력사별 단가. 고르면 협력사와 운임 단가가 같이 들어감
  const carrierBox = panel.querySelector('[data-carrier-rates]');
  let carrierRates = [], carrierSeq = 0;
  function drawCarrierRates(msg) {
    if (!carrierBox) return;
    const on = r => String(r.carrier_id) === carrierSel.value && String(r.rate_id) === form.purchase_rate_id.value
      && (!form.haul_carrier_id || String(r.haul?.carrier_id ?? '') === form.haul_carrier_id.value);
    carrierBox.innerHTML = `<div class="bh"><span style="flex:1">협력사별 등록 단가</span>${carrierRates.length ? '<span class="sub">고르면 협력사·수송협력사와 운임이 들어갑니다</span>' : ''}</div>`
      + (carrierRates.length ? `<div style="max-height:230px;overflow-y:auto">${carrierRates.map((r, i) => `<button type="button" class="row" data-pick="${i}" aria-pressed="${on(r)}" style="width:100%;border-left:0;border-right:0;border-top:0;text-align:left;cursor:pointer;background:${on(r) ? 'var(--navy-l)' : '#fff'}">
        ${r.haul ? `<span class="stack" style="flex:1 1 130px"><b>${esc(r.haul.carrier_name)}</b><span class="sub">1차 ${esc(r.carrier_name)}</span></span>` : `<b style="flex:1 1 130px">${esc(r.carrier_name)}</b>`}<span class="sub" style="flex:2 1 200px">${esc(r.label)}</span><b>${won(r.haul ? r.haul.amount : r.amount)}원</b>${on(r) ? '<span class="pill navy">선택됨</span>' : ''}</button>`).join('')}</div>`
        : `<div class="row sub">${esc(msg || '이 구간에 등록된 협력사 단가가 없습니다. 아래에서 협력사를 선택하고 운임 단가를 적어 주세요.')}</div>`);
  }
  async function loadCarrierRates(q) {
    if (!carrierBox) return;
    const seq = ++carrierSeq;
    if (!q.dest_sido) { carrierRates = []; drawCarrierRates('하차지를 넣으면 등록된 협력사 단가가 나옵니다.'); return; }
    try {
      const r = await api('/transport/rates/by-carrier', { query: q }); if (seq !== carrierSeq) return;
      // 수송협력사가 있는 단가는 수송협력사마다 한 줄 (고르면 1차 협력사·1차 단가·수송협력사·수송 운임이 함께 들어감)
      carrierRates = r.items.flatMap(x => x.subs?.length && form.haul_carrier_id ? x.subs.map(h => ({ ...x, haul: h })) : [x]);
      drawCarrierRates();
    }
    catch (e) { if (seq === carrierSeq) { carrierRates = []; drawCarrierRates(e.message); } }
  }
  carrierBox?.addEventListener('click', e => {
    const b = e.target.closest('[data-pick]'); if (!b) return;
    const r = carrierRates[Number(b.dataset.pick)];
    if (r.vehicle_type && !form.vehicle_type.value) { form.vehicle_type.value = r.vehicle_type; drawGuide(); }
    if (carrierSel.value !== String(r.carrier_id)) { carrierSel.value = String(r.carrier_id); fillVehicles(''); }
    form.purchase_amount.value = won(r.amount); form.purchase_rate_id.value = r.rate_id;
    if (form.haul_carrier_id) { const was = form.haul_carrier_id.value; form.haul_carrier_id.value = r.haul ? String(r.haul.carrier_id) : ''; form.haul_amount.value = r.haul ? won(r.haul.amount) : ''; if (was !== form.haul_carrier_id.value) fillVehicles(''); }
    setDirty(); drawCarrierRates(); drawPnl(); queueRate();
  });
  form.purchase_amount?.addEventListener('input', () => { form.purchase_rate_id.value = ''; drawCarrierRates(); });
  // 수송협력사를 직접 바꾸면 수송 운임은 그 업체의 등록 단가(같은 1차 협력사 묶음 우선), 없으면 빈칸. "없음"이면 비움
  form.haul_carrier_id?.addEventListener('change', () => {
    const id = form.haul_carrier_id.value;
    const hit = id ? (carrierRates.find(r => r.haul && String(r.haul.carrier_id) === id && String(r.carrier_id) === carrierSel.value) || carrierRates.find(r => r.haul && String(r.haul.carrier_id) === id)) : null;
    form.haul_amount.value = hit ? won(hit.haul.amount) : '';
    setDirty(); fillVehicles(''); drawCarrierRates(); drawPnl();
  });
  // 손익 (내부·매입 권한): 고객사→1차 협력사, 1차→수송협력사 각각 금액과 손익률(받는 단가 대비)
  function drawPnl() {
    const box = panel.querySelector('[data-pnl]'); if (!box) return;
    const sale = form.sale_amount ? toInt(form.sale_amount.value) : 0, first = toInt(form.purchase_amount.value), haul = form.haul_amount ? toInt(form.haul_amount.value) : 0;
    const w = (v, base) => `<b style="color:${v < 0 ? 'var(--orange,#C2410C)' : 'var(--navy)'}">${won(v)}원</b> <span class="sub">(${(v / base * 100).toFixed(1)}%)</span>`;
    const parts = [];
    if (sale && first) parts.push(`고객사→1차 ${w(sale - first, sale)}`);
    if (first && haul) parts.push(`1차→${esc(form.haul_carrier_id.selectedOptions[0]?.value ? form.haul_carrier_id.selectedOptions[0].textContent : '수송')} ${w(first - haul, first)}`);
    box.innerHTML = parts.length ? `<span class="sub" style="font-weight:400">손익</span> <span style="font-weight:400">${parts.join(' · ')}</span>` : '';
  }
  ['sale_amount', 'purchase_amount', 'haul_amount'].forEach(k => form[k]?.addEventListener('input', () => drawPnl()));
  drawPnl();

  // 수송 단가: 주소·고객사·수송사·톤수가 바뀌면 맞는 단가를 찾아 제안 (금액이 비어 있으면 바로 채움)
  const rateBox = panel.querySelector('[data-rate]');
  let rateTimer;
  async function findRate(auto) {
    if (!rateBox) return;
    const q = {
      customer_id: form.customer_id.value, carrier_id: form.carrier_id.value, vehicle_type: form.vehicle_type.value,
      date: form.load_at.value,
      origin_sido: form.origin_sido.value, origin_sigungu: form.origin_sigungu.value, origin_dong: form.origin_dong.value,
      dest_sido: form.dest_sido.value, dest_sigungu: form.dest_sigungu.value, dest_dong: form.dest_dong.value,
      // 수송 단가: 등록 센터면 그 센터 단가를 먼저, 경유지가 적힌 단가는 경유지가 같을 때만
      origin_name: form.origin.value.trim(), dest_name: form.destination.value.trim(), waypoints: readVias().map(w => w.name).join('|'),
    };
    loadCarrierRates(q);
    if (!q.dest_sido) { rateBox.hidden = true; return; }
    let r; try { r = await api('/transport/rates/match', { query: q }); } catch { return; }
    const parts = [];
    const fault = form.billing_type?.value === 'company_fault';
    const split = panel.querySelector('[data-split]')?.checked;
    if (showSale && !fault) {
      if (r.sale) {
        const cur = toInt(form.sale_amount.value);
        if (auto && !cur && !split) { form.sale_amount.value = won(r.sale.amount); form.sale_rate_id.value = r.sale.rate_id; }
        parts.push(`<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>고객사 단가 ${won(r.sale.amount)}원</b><span class="sub">${esc(r.sale.label)}</span>${toInt(form.sale_amount.value) !== r.sale.amount ? `<button type="button" class="btn sm" data-apply="sale" data-amt="${r.sale.amount}" data-rid="${r.sale.rate_id}">고객사 운임에 적용</button>` : '<span class="pill navy">적용됨</span>'}</div>`);
      } else parts.push('<span class="sub">단가표에 맞는 고객사 단가가 없습니다. 고객사 운임을 직접 적어 주세요.</span>');
    }
    if (showBuy) {
      // 협력사를 고른 뒤 운임이 비어 있으면 그 협력사(없으면 공통) 단가를 채움
      if (r.purchase && form.carrier_id.value) {
        const cur = toInt(form.purchase_amount.value);
        if (auto && !cur) { form.purchase_amount.value = won(r.purchase.amount); form.purchase_rate_id.value = r.purchase.rate_id; drawCarrierRates(); }
        if (r.purchase.subs?.length) parts.push(`<div class="sub">수송협력사 (1차 협력사가 지급, 참고): ${r.purchase.subs.map(x => `${esc(x.carrier_name)} ${won(x.amount)}원`).join(' · ')}</div>`);
        if (r.purchase.common) parts.push(`<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>협력사 공통 단가 ${won(r.purchase.amount)}원</b><span class="sub">${esc(r.purchase.label)}</span>${toInt(form.purchase_amount.value) !== r.purchase.amount ? `<button type="button" class="btn sm" data-apply="purchase" data-amt="${r.purchase.amount}" data-rid="${r.purchase.rate_id}">운임 단가에 적용</button>` : '<span class="pill navy">적용됨</span>'}</div>`);
      }
    }
    // 목표단가: 구간·톤수에 맞는 값을 자동으로 (직접 고친 값은 그대로, 앞서 자동으로 넣은 값만 바꾸거나 비움)
    if (form.target_amount) {
      const cur = form.target_amount.value;
      if (auto && (cur === '' || cur === autoTarget)) {
        const next = r.target ? won(r.target.amount) : '';
        if (next !== cur) { form.target_amount.value = next; setDirty(); }
        autoTarget = r.target ? next : null;
      }
      if (r.target) parts.push(`<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>목표단가 ${won(r.target.amount)}원</b><span class="sub">${esc(r.target.label)} · 내부 참고</span>${toInt(form.target_amount.value) !== r.target.amount ? `<button type="button" class="btn sm" data-apply-target="${r.target.amount}">목표단가에 적용</button>` : '<span class="pill navy">적용됨</span>'}</div>`);
    }
    rateBox.innerHTML = parts.join('');
    rateBox.hidden = !parts.length;
    if (split) preview();
  }
  const queueRate = () => { clearTimeout(rateTimer); rateTimer = setTimeout(() => findRate(true), 300); };
  let autoTarget = null;
  form.target_amount?.addEventListener('input', () => { autoTarget = null; });
  rateBox?.addEventListener('click', e => {
    const tb = e.target.closest('[data-apply-target]');
    if (tb) { setDirty(); form.target_amount.value = won(tb.dataset.applyTarget); autoTarget = null; findRate(false); return; }
    const b = e.target.closest('[data-apply]'); if (!b) return;
    const k = b.dataset.apply;
    setDirty();
    form[`${k}_amount`].value = won(b.dataset.amt); form[`${k}_rate_id`].value = b.dataset.rid;
    if (k === 'sale' && panel.querySelector('[data-split]')?.checked) preview();
    findRate(false);
  });
  // 경유지 (들르는 순서대로, 최대 5곳)
  const VIA_MAX = 5;
  let vias = (v.waypoints || []).map((name, i) => ({ name, address: v.waypoint_addresses?.[i] || '', contact: v.waypoint_contacts?.[i] || {} }));
  const viaBox = panel.querySelector('[data-vias]'), addVia = panel.querySelector('[data-add-via]');
  // 화면에 적힌 값을 vias 로 읽음
  // address = 상세 주소까지 붙인 주소(저장용), road = 주소 검색으로 넣은 주소(거리 계산용)
  const readVias = () => { vias = [...viaBox.querySelectorAll('[data-via]')].map(r => { const [road, address] = boxAddress(r), [cname, cphone] = boxContact(r); return { name: r.querySelector('[data-pl-name]').value.trim(), address, road, contact: { name: cname, phone: cphone } }; }); return vias.filter(w => w.name); };
  const viaBody = (forRoute = false) => { const list = readVias(); return { waypoints: list.map(w => w.name), waypoint_addresses: list.map(w => forRoute ? w.road : w.address), ...(forRoute ? {} : { waypoint_contacts: list.map(w => w.contact) }) }; };
  const sideAddress = side => boxAddress(form.querySelector(`[data-addr="${side}"]`));
  function renderVias() {
    viaBox.innerHTML = vias.map((w, i) => `<div class="field" data-via="${i}"><span>경유지${vias.length > 1 ? ' ' + (i + 1) : ''} 센터명</span>
      <div style="display:flex;gap:6px"><input class="inp" data-pl-name value="${esc(w.name)}" placeholder="센터명 또는 주소" autocomplete="off" aria-label="경유지 ${i + 1}" ${dis} style="flex:1">
        ${editable ? '<button type="button" class="btn sm" data-addr-search style="height:40px">주소 검색</button><button type="button" class="x-btn" data-via-rm aria-label="경유지 빼기">×</button>' : ''}</div>
      ${addressRow(places, w.name, w.address, dis, '', w.contact)}</div>`).join('');
    viaBox.querySelectorAll('[data-via]').forEach(r => bindPlace(r, places, { onChange: () => { setDirty(); queueRoute(); } }));
    if (addVia) addVia.hidden = vias.length >= VIA_MAX;
  }
  renderVias();
  addVia?.addEventListener('click', () => { readVias(); vias.push({ name: '', address: '' }); renderVias(); viaBox.querySelector('[data-via]:last-child input').focus(); });
  viaBox.addEventListener('click', e => {
    if (!e.target.closest('[data-via-rm]')) return;
    readVias(); vias.splice(Number(e.target.closest('[data-via]').dataset.via), 1);
    setDirty(); renderVias(); queueRoute();
  });

  // 거리·예상 도착 자동 계산: 장소가 바뀌면 다시 계산, 상차 일시만 바뀌면 도착 시간만 옮김
  const routeMsg = panel.querySelector('[data-route]');
  const mapBox = panel.querySelector('[data-map]');
  let routeTimer, routeSeq = 0, minutes = null, autoKm = null, autoEta = null, autoUnload = null;
  const isNow = f => form[f]?.value === '1'; // 즉시 상차·하차 (시간 없음)
  const setMinutes = m => { minutes = m; form.duration_min.value = m || ''; }; // 걸리는 시간(분)은 따로 저장 (지연 우려 기준, 즉시 상차도)
  if (Number(v.duration_min) > 0) minutes = Number(v.duration_min);
  // 저장된 배차: 상차 일시만 바꿔도 같은 이동 시간만큼 같이 옮김. 하차 일시가 예상 도착과 같으면 자동으로 들어간 값으로 봄
  if (d && !v.carrier_submitted_at && !isNow('load_now') && form.load_at.value && form.eta_at.value) {
    const gap = Math.round((new Date(form.eta_at.value) - new Date(form.load_at.value)) / 60000);
    if (gap > 0) setMinutes(gap);
    // 하차 일시는 30분 단위로 올려 저장되므로 예상 도착을 같은 방식으로 올려 비교
    const up30 = v => { const t = new Date(v); if (isNaN(t)) return v; t.setMinutes(Math.ceil(t.getMinutes() / 30) * 30, 0, 0); return `${ymd(t)}T${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };
    const unloadAt = form.requested_arrival_at.value;
    if (!isNow('unload_now') && (unloadAt === form.eta_at.value || unloadAt === up30(form.eta_at.value))) autoUnload = unloadAt;
  }
  // 예상 도착은 상차 일시부터 걸리는 시간으로 보여 줌 (저장은 도착 일시)
  const etaText = panel.querySelector('[data-eta-text]');
  function showEta() {
    if (!etaText) return;
    // 즉시 상차는 상차 시간이 없어 도착 일시 없이 걸리는 시간만
    const m = isNow('load_now') ? minutes : form.load_at.value && form.eta_at.value ? Math.round((new Date(form.eta_at.value) - new Date(form.load_at.value)) / 60000) : null;
    if (m == null || m < 0) { etaText.value = ''; return; }
    const day = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60), mm = m % 60;
    etaText.value = [day && `${day}일`, h && `${h}시간`, (mm || (!day && !h)) && `${mm}분`].filter(Boolean).join(' ');
  }
  function parseDuration(s) {
    s = String(s).trim();
    if (!s) return null;
    let g = s.match(/^(\d+):(\d{1,2})$/);
    if (g) return +g[1] * 60 + +g[2];
    if (/^\d+(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 60); // 숫자만 적으면 시간
    const n = re => +((s.match(re) || [])[1] || 0);
    const m = n(/(\d+)\s*일/) * 1440 + n(/(\d+)\s*시간/) * 60 + n(/(\d+)\s*분/);
    return /\d/.test(s) && m > 0 ? m : NaN;
  }
  etaText?.addEventListener('change', () => {
    const m = parseDuration(etaText.value);
    if (m == null) { form.eta_at.value = ''; autoEta = null; if (isNow('load_now')) setMinutes(null); setDirty(); return; }
    if (isNow('load_now') && m > 0) { setMinutes(m); setDirty(); showEta(); return; }
    if (Number.isNaN(m) || !form.load_at.value) { toast(form.load_at.value ? '예: 3시간 20분 처럼 적어 주세요.' : '상차 일시를 먼저 넣어 주세요.', true); showEta(); return; }
    const t = new Date(form.load_at.value); t.setMinutes(t.getMinutes() + m);
    const at = `${ymd(t)}T${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    if (!isNow('unload_now') && (!form.requested_arrival_at.value || form.requested_arrival_at.value === autoUnload)) { form.requested_arrival_at.value = at; autoUnload = form.requested_arrival_at.value; }
    setMinutes(m); autoEta = null; form.eta_at.value = at;
    setDirty(); showEta();
  });
  function setEta() {
    if (minutes == null || !form.load_at.value || isNow('load_now')) return;
    const t = new Date(form.load_at.value); t.setMinutes(t.getMinutes() + minutes);
    const at = `${ymd(t)}T${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
    // 하차 일시 = 상차 일시 + 이동 시간. 직접 적은 하차 일시는 그대로 둠
    if (!isNow('unload_now') && (!form.requested_arrival_at.value || form.requested_arrival_at.value === autoUnload)) { form.requested_arrival_at.value = at; autoUnload = form.requested_arrival_at.value; }
    if (v.carrier_submitted_at && v.eta_at) { showEta(); return; } // 협력사가 알려 준 도착 예정은 그대로 둠
    autoEta = form.eta_at.value = at;
    showEta();
  }
  async function calcRoute() {
    if (!editable || !L.route_enabled) return;
    const seq = ++routeSeq;
    const body = { origin: form.origin.value.trim(), destination: form.destination.value.trim(), origin_address: form.origin_address.value.trim(), destination_address: form.destination_address.value.trim(), ...viaBody(true) };
    setMinutes(null);
    // 자동으로 채웠던 값은 장소가 바뀌면 맞지 않으므로 지움 (직접 적은 값은 둠)
    if (autoKm != null && form.distance_km.value === autoKm) form.distance_km.value = '';
    if (autoEta && form.eta_at.value === autoEta) form.eta_at.value = '';
    showEta();
    if (autoUnload && form.requested_arrival_at.value === autoUnload) form.requested_arrival_at.value = '';
    hideRouteMap(mapBox);
    if (!body.origin || !body.destination) { routeMsg.textContent = '상차지와 하차지를 넣으면 거리와 도착 시간이 계산됩니다.'; return; }
    routeMsg.textContent = '거리와 시간을 계산하는 중…';
    try {
      const r = await api('/transport/route', { method: 'POST', body });
      if (seq !== routeSeq || !form.isConnected) return;
      setMinutes(r.duration_min);
      autoKm = form.distance_km.value = String(r.distance_km);
      setEta(); showEta(); setDirty();
      const h = Math.floor(minutes / 60);
      routeMsg.textContent = `${r.distance_km} km · ${h ? h + '시간 ' : ''}${minutes % 60}분 (승용차 기준, 상하차 시간 제외)`;
      drawRouteMap(mapBox, L.map_key, r.map);
    } catch (e) { if (seq === routeSeq) routeMsg.textContent = `${e.message} 거리와 도착 시간을 직접 적어 주세요.`; }
  }
  function queueRoute() { routeSeq++; if (editable && L.route_enabled) setMinutes(null); hideRouteMap(mapBox); clearTimeout(routeTimer); routeTimer = setTimeout(calcRoute, 800); }
  // 저장된 배차를 열면 지도만 불러옴 (거리·시간 칸은 건드리지 않음). 지도를 못 불러와도 배차 창은 그대로
  if (mapBox && d && form.origin?.value.trim() && form.destination?.value.trim()) {
    const seq = routeSeq;
    api('/transport/route/map', { method: 'POST', body: { origin: form.origin.value.trim(), destination: form.destination.value.trim(), origin_address: form.origin_address.value.trim(), destination_address: form.destination_address.value.trim(), ...viaBody(true) } })
      .then(r => {
        if (seq !== routeSeq || !form.isConnected) return;
        if (minutes == null && isNow('load_now')) { setMinutes(r.duration_min); showEta(); } // 전에 등록한 즉시 상차 배차
        drawRouteMap(mapBox, L.map_key, r.map);
      })
      .catch(() => hideRouteMap(mapBox));
  }
  panel.querySelector('[data-calc]')?.addEventListener('click', calcRoute);
  showEta();
  if (isNew && minutes == null && form.origin.value.trim() && form.destination.value.trim()) queueRoute(); // 복사·자주쓰는 배차로 연 새 배차
  if (editable) form.load_at.addEventListener('change', () => { setEta(); showEta(); });
  // [즉시 상차]·[즉시 하차]: 켜면 시간 칸이 빠지고 날짜만, 끄면 시간을 다시 고름
  const dt = { load_now: bindDateTime(form, 'load_at', 'load_now'), unload_now: bindDateTime(form, 'requested_arrival_at', 'unload_now') };
  panel.querySelectorAll('[data-now]').forEach(b => b.addEventListener('click', () => {
    const f = b.dataset.now;
    const on = !isNow(f);
    form[f].value = on ? '1' : '0';
    b.setAttribute('aria-pressed', String(on));
    dt[f].setNow(on);
    if (on) {
      if (f === 'unload_now') autoUnload = null;
      // 상차 시간에서 저절로 계산됐던 하차 일시도 비움 (남으면 엉뚱한 시각으로 지연 우려가 뜸). 직접 적은 하차 일시는 그대로
      if (f === 'load_now' && autoUnload && form.requested_arrival_at.value === autoUnload) { form.requested_arrival_at.value = ''; autoUnload = null; }
      if (f === 'load_now' && !v.carrier_submitted_at) { form.eta_at.value = ''; autoEta = null; } // 상차 시간이 없으면 도착 예정도 없음. 걸리는 시간은 남김
    } else if (f === 'load_now') setEta();
    showEta(); setDirty();
  }));
  // [익일 하차]: 상차일 다음 날 오전 6시
  panel.querySelector('[data-next-day]')?.addEventListener('click', () => {
    const base = form.load_at.value.slice(0, 10) || today();
    const n = new Date(`${base}T00:00`); n.setDate(n.getDate() + 1);
    if (isNow('unload_now')) { form.unload_now.value = '0'; panel.querySelector('[data-now=unload_now]')?.setAttribute('aria-pressed', 'false'); dt.unload_now.setNow(false); }
    form.requested_arrival_at.value = `${ymd(n)}T06:00`;
    autoUnload = null; setDirty();
  });
  const onAddr = () => { setDirty(); queueRate(); queueRoute(); };
  bindAddr(form, 'origin', places, onAddr);
  bindAddr(form, 'dest', places, onAddr);
  if (editable) ['customer_id', 'carrier_id', 'vehicle_type', 'load_at'].forEach(n => form[n].addEventListener('change', queueRate));
  form.sale_amount?.addEventListener('input', () => { form.sale_rate_id.value = ''; });
  if (editable) findRate(isNew);

  // 자주쓰는 배차 (12-22 사용자): 지금 창의 구간·고객사·톤수 등을 담음. 운임·날짜·기사·차량은 빼고, 불러올 때 단가표에서 다시 채움
  const tplData = (all = false) => {
    const o = {};
    for (const el of form.elements) {
      if (!el.name || el.closest('[data-files-sec]')) continue;
      if (el.type === 'checkbox') o[el.name] = el.checked ? 1 : 0; else if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; } else o[el.name] = el.value;
    }
    if (!all) for (const k of ['load_at', 'unload_at', 'eta_at', 'duration_min', 'arrived_at', 'status', 'plate_no', 'driver_name', 'driver_phone', 'vehicle_id', 'sale_amount', 'purchase_amount', 'target_amount', 'haul_amount', 'sale_rate_id', 'purchase_rate_id', 'fault_reason', 'fault_note', 'split_basis', 'vehicle_note', 'entry_at']) delete o[k];
    Object.assign(o, viaBody());
    o.origin_address = sideAddress('origin')[1]; o.destination_address = sideAddress('dest')[1];
    o.center_id = findPlace(places, form.origin.value)?.id ?? '';
    return o;
  };
  // 휴대폰: 작성 중인 새 배차를 이 휴대폰에 잠시 남김 (카톡을 확인하러 간 사이 앱이 닫혀도 이어 쓰게)
  if (mobile && isNew) {
    let keepTimer;
    const keep = () => {
      if (!dirty || !form.isConnected) return;
      const o = tplData(true);
      for (const k of ['sale_amount', 'purchase_amount', 'target_amount', 'haul_amount']) if (o[k]) o[k] = toInt(o[k]);
      if (showSale && panel.querySelector('[data-split]').checked && o.billing_type === 'customer') o.charges = lines.map(toCharge); else delete o.split_basis;
      saveDraft(o);
    };
    for (const t of ['input', 'change']) form.addEventListener(t, () => { clearTimeout(keepTimer); keepTimer = setTimeout(keep, 500); });
    const onHide = () => { if (!form.isConnected) document.removeEventListener('visibilitychange', onHide); else if (document.hidden) keep(); };
    document.addEventListener('visibilitychange', onHide);
  }
  panel.querySelector('[data-tpl-save]')?.addEventListener('click', async () => {
    const data = tplData();
    if (!data.customer_id && !form.origin.value.trim() && !form.destination.value.trim()) { toast('고객사나 상차지·하차지를 먼저 적어 주세요.', true); return; }
    const cname = form.customer_id.selectedOptions[0]?.value ? form.customer_id.selectedOptions[0].textContent.trim() : '';
    const name = prompt('자주쓰는 배차 이름 (예: 그린마트 평택→이천 5톤)', [cname, [form.origin.value.trim(), form.destination.value.trim()].filter(Boolean).join('→'), form.vehicle_type.value].filter(Boolean).join(' '));
    if (!name || !name.trim()) return;
    try { await api('/transport/dispatch-templates', { method: 'POST', body: { name: name.trim(), data } }); tplList = null; await loadTemplates(); toast(`"${name.trim()}" 자주쓰는 배차로 저장했습니다.`); } catch (e) { fail(e); }
  });
  panel.querySelector('[data-copy]')?.addEventListener('click', () => { const data = tplData(); openPanel(page, null, false, data); });
  panel.querySelector('[data-tpl]')?.addEventListener('change', e => {
    const t = tplList.find(x => String(x.id) === e.target.value);
    if (!t) return;
    if (dirty && !confirm('입력한 내용을 지우고 자주쓰는 배차를 불러올까요?')) { e.target.value = ''; return; }
    api(`/transport/dispatch-templates/${t.id}/used`, { method: 'POST' }).catch(() => {});
    dirty = false;
    openPanel(page, null, false, t.data).then(() => toast(`"${t.name}"을 불러왔습니다. 상차 일시와 운임을 확인해 주세요.`));
  });
  panel.querySelector('[data-tpl-manage]')?.addEventListener('click', () => manageTemplates(() => { if (!dirty) openPanel(page, null); }));

  // 저장
  const saveBtn = panel.querySelector('[data-save]');
  saveBtn?.addEventListener('click', async () => {
    const body = formData(form);
    // 센터는 따로 고르지 않고 상차지의 등록 센터로 정함 (목록의 센터 조회에 씀). 상차지를 안 바꿨으면 저장된 값 그대로
    body.center_id = d && form.origin.value.trim() === v.origin ? v.center_id : findPlace(places, form.origin.value)?.id ?? '';
    Object.assign(body, viaBody());
    body.center_contacts = centerContacts(panel); // 고친 센터 담당자 → 센터 등록 정보에도
    body.origin_address = sideAddress('origin')[1]; body.destination_address = sideAddress('dest')[1]; // 상세 주소를 붙여 저장
    for (const k of ['sale_amount', 'purchase_amount', 'target_amount', 'haul_amount']) if (k in body) body[k] = toInt(body[k]);
    if (showSale) {
      const split = panel.querySelector('[data-split]').checked && body.billing_type === 'customer';
      body.split_basis = split ? body.split_basis : '';
      // "p:번호" = 거래처를 청구처로 직접 고름
      const pick = c => { const v = String(c.billing_account_id ?? ''); return v.startsWith('p:') ? { ...c, billing_account_id: '', bill_partner_id: v.slice(2) } : c; };
      if (split) {
        const ids = lines.map(l => l.partner_id);
        if (ids.length < 2 || ids.some(x => !x)) { toast('합적은 청구처를 2곳 이상, 빈칸 없이 선택해 주세요.', true); return; }
        if (new Set(ids).size !== ids.length) { toast('같은 청구처가 두 번 들어 있습니다.', true); return; }
      }
      body.charges = split ? lines.map(toCharge) : [];
      Object.assign(body, pick({ billing_account_id: body.billing_account_id }));
    } else if (d) {
      // 매출 권한이 없으면 청구 정보는 그대로 유지
      Object.assign(body, { billing_type: d.billing_type, fault_reason: d.fault_reason, split_basis: d.split_basis || '', charges: d.charges, sale_amount: d.sale_amount, billing_account_id: single?.billing_account_id });
    }
    saveBtn.disabled = true;
    try {
      // 연 때의 값을 함께 보내, 그 사이 협력사가 링크로 넣은 차량·기사 정보를 지우지 않게
      if (d) { body.rev = d.rev; body.was = Object.fromEntries(['carrier_id', 'vehicle_id', 'plate_no', 'driver_name', 'driver_phone', 'entry_at', 'eta_at', 'purchase_amount', 'haul_amount', 'status'].filter(k => k in d).map(k => [k, d[k]])); }
      const send = () => (isNew ? api('/transport/dispatches', { method: 'POST', body }) : api(`/transport/dispatches/${d.id}`, { method: 'PUT', body }));
      const r = await saveConfirmed(body, send);
      const wait = !r.auto_done && body.auto_done && body.plate_no?.trim() && !(body.driver_name?.trim() && body.driver_phone?.trim());
      toast((isNew ? `${r.dispatch_no} 등록했습니다.` : '저장했습니다.') + (r.auto_done ? ' 차량·기사 정보가 있어 완료로 바꿨습니다.' : wait ? ' 기사명과 기사 연락처까지 넣으면 자동 완료됩니다.' : '') + (r.center_contacts_saved ? ' 바꾼 담당자는 센터 등록 정보에도 저장했습니다.' : ''));
      if (r.center_contacts_saved) L = await lookups(true);
      dirty = false;
      if (mobile && isNew) clearDraft();
      await loadList(page);
      await openPanel(page, isNew ? r.id : d.id);
      for (const x of r.suggest_centers || []) await suggestCenter(x);
      // 새로 등록했거나 협력사를 새로 골랐으면 협력사에 보낼 배차 요청서를 바로 띄움
      // 받는 협력사(수송협력사가 있으면 수송협력사)가 바뀌었으면 발송 창
      const sendTo = x => String(x?.haul_carrier_id || x?.carrier_id || '');
      const newCarrier = body.carrier_id && sendTo(body) !== sendTo(d);
      if (state.user.internal && (isNew || newCarrier)) openSendModal({ id: isNew ? r.id : d.id }, 'carrier', () => { loadList(page); openPanel(page, isNew ? r.id : d.id); });
    } catch (e) { showErrors(form, e); steps?.showError(); saveBtn.disabled = false; }
  });
  panel.querySelector('[data-del]')?.addEventListener('click', async () => {
    if (!confirm(`${d.dispatch_no} 배차를 삭제할까요? 첨부 사진도 함께 지워집니다. 운행이 취소된 경우에는 [배차 취소]를 쓰면 기록이 남습니다.`)) return;
    try { await api(`/transport/dispatches/${d.id}`, { method: 'DELETE' }); toast('삭제했습니다.'); popup?.close(); loadList(page); } catch (e) { fail(e); }
  });
  panel.querySelector('[data-send]')?.addEventListener('click', () => openSendModal(d, 'customer', () => { loadList(page); openPanel(page, d.id); }));
  panel.querySelector('[data-link]')?.addEventListener('click', () => openCarrierLinkModal(d, L.carriers, () => {}));
  panel.querySelector('[data-extras]')?.addEventListener('click', () => openExtras(d, r => {
    d.extras = r.extras; d.rev = r.rev; panel.querySelector('[data-extra-list]').innerHTML = extrasSummary(r.extras, showSale, showBuy); loadList(page);
  }));
  panel.querySelector('[data-share-customer]')?.addEventListener('click', async () => {
    try {
      const r = await api(`/transport/dispatches/${d.id}/message`, { query: { audience: 'customer' } });
      const how = await shareKakao(r.text);
      if (how) {
        await api(`/transport/dispatches/${d.id}/share-log`, { method: 'POST', body: { audience: 'customer', text: r.text } });
        await api(`/transport/dispatches/${d.id}/submission-check`, { method: 'POST' });
        pendingSubs = pendingSubs.filter(s => s.id !== d.id);
        loadList(page); openPanel(page, d.id);
      }
    } catch (e) { fail(e); }
  });
  panel.querySelector('[data-check]')?.addEventListener('click', async () => {
    try {
      await api(`/transport/dispatches/${d.id}/submission-check`, { method: 'POST' });
      pendingSubs = pendingSubs.filter(s => s.id !== d.id);
      loadList(page); openPanel(page, d.id);
    } catch (e) { fail(e); }
  });

  // 팝업 맨 위 [거래처 등록]·[센터 등록]: 배차 입력을 그대로 둔 채 위에 등록 창을 띄우고, 저장하면 선택 목록만 새로 채움
  async function refreshLists() {
    L = await lookups(true);
    const names = [...panel.querySelectorAll('[data-pl-name]')], before = names.map(i => !!findPlace(places, i.value));
    places.splice(0, places.length, ...placeList(L));
    const refill = (sel, html) => { if (!sel) return; const was = sel.value; sel.innerHTML = html; sel.value = was; };
    refill(form.customer_id, options(L.customers, form.customer_id.value, { empty: '선택' }));
    refill(form.carrier_id, options(L.carriers, form.carrier_id.value, { empty: '선택', label: c => c.kind === 'own' ? `${c.name} (자사)` : c.name }));
    if (showSale) { refill(form.billing_account_id, billingOptions(form.customer_id.value, form.billing_account_id.value)); renderLines(); }
    // 적어 둔 이름이 방금 등록한 센터면 주소·담당자·주소구분을 채움
    names.forEach((i, k) => { if (!before[k] && i.isConnected && findPlace(places, i.value)) i.dispatchEvent(new Event('input')); });
  }
  const afterReg = () => refreshLists().catch(fail);
  panel.querySelector('[data-reg-partner]')?.addEventListener('click', () => editPartner(undefined, { onSaved: afterReg }));
  panel.querySelector('[data-reg-center]')?.addEventListener('click', async () => {
    try { editCenter(null, { L: await lookups(true), onSaved: afterReg }); } catch (e) { fail(e); }
  });

  if (d) setupFiles(panel, d);
}

/** 파렛트 유형 선택: 규격을 같이 보여 줌. 지금은 안 쓰는 유형이 저장돼 있으면 그대로 둠 */
function palletOptions(sel) {
  const size = new Map((L.load_guide?.pallets || []).map(p => [p.name, p.length_mm && p.width_mm ? ` (${p.length_mm}×${p.width_mm})` : '']));
  const names = sel && !L.pallet_types.includes(sel) ? [...L.pallet_types, sel] : L.pallet_types;
  return options(names.map(x => ({ id: x, name: x + (size.get(x) || '') })), sel, { empty: '선택' });
}

// ───────────── 사진 · 인수증 ─────────────
const blobCache = new Map();
async function thumb(a) {
  if (blobCache.has(a.id)) return blobCache.get(a.id);
  const res = await api(`/transport/attachments/${a.id}`, { raw: true });
  const url = URL.createObjectURL(await res.blob());
  blobCache.set(a.id, url);
  return url;
}
function setupFiles(panel, d) {
  const box = panel.querySelector('[data-files]');
  const canDel = state.user.internal && can('transport.dispatch.edit') && !d.locked;
  async function draw(list) {
    if (!list.length) { box.innerHTML = '<span class="sub" style="grid-column:1/-1">아직 첨부가 없습니다.</span>'; return; }
    box.innerHTML = list.map(a => `<div class="file" data-a="${a.id}">
      <span class="k tag${a.kind === 'pod' ? '' : ' o'}">${a.kind === 'pod' ? '인수증' : a.kind === 'photo' ? '사진' : '기타'}</span>
      ${String(a.mime).startsWith('image/') && !/heic|heif/.test(a.mime) ? '<span>…</span>' : `<span>${esc(a.original_name || '파일')}</span>`}
      ${canDel ? `<button type="button" class="x" data-del-a="${a.id}" aria-label="첨부 삭제">×</button>` : ''}</div>`).join('');
    for (const a of list) {
      const el = box.querySelector(`[data-a="${a.id}"]`);
      if (String(a.mime).startsWith('image/') && !/heic|heif/.test(a.mime)) {
        thumb(a).then(url => { el.querySelector('span:not(.k)')?.replaceWith(Object.assign(document.createElement('img'), { src: url, alt: a.original_name || '첨부 이미지' })); }).catch(() => {});
      } else {
        el.style.cursor = 'pointer';
        el.onclick = async e => { if (e.target.closest('[data-del-a]')) return; const url = await thumb(a); if (inAndroidApp) download(await (await fetch(url)).blob(), a.original_name || '첨부파일'); else window.open(url, '_blank'); };
      }
    }
  }
  draw(d.attachments);
  box.addEventListener('click', async e => {
    const del = e.target.closest('[data-del-a]');
    if (del) {
      if (!confirm('첨부를 삭제할까요?')) return;
      try { await api(`/transport/attachments/${del.dataset.delA}`, { method: 'DELETE' }); d.attachments = d.attachments.filter(a => String(a.id) !== del.dataset.delA); draw(d.attachments); } catch (err) { fail(err); }
      return;
    }
    const img = e.target.closest('img');
    if (img) {
      const lb = document.createElement('div'); lb.className = 'lightbox'; lb.innerHTML = `<img src="${img.src}" alt="">`;
      lb.onclick = () => lb.remove(); document.body.appendChild(lb);
    }
  });
  const drop = panel.querySelector('[data-drop]');
  if (!drop) return;
  async function upload(files) {
    if (!files.length) return;
    const fd = new FormData();
    fd.append('kind', drop.querySelector('[data-kind]').value);
    for (const f of files) fd.append('files[]', f, f.name || `paste-${Date.now()}.png`);
    try {
      drop.classList.add('on');
      const r = await api(`/transport/dispatches/${d.id}/attachments`, { method: 'POST', body: fd });
      d.attachments = r.attachments; draw(d.attachments);
      toast(`${files.length}개 올렸습니다.`);
    } catch (e) { fail(e); } finally { drop.classList.remove('on'); }
  }
  drop.querySelector('[data-file]').onchange = e => { upload([...e.target.files]); e.target.value = ''; };
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('on'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('on'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('on'); upload([...e.dataTransfer.files]); });
  // 붙여넣기: 패널이 열려 있는 동안 화면 어디서든
  const onPaste = e => {
    if (!document.body.contains(drop)) { document.removeEventListener('paste', onPaste); return; }
    const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
    if (files.length) { e.preventDefault(); upload(files); }
  };
  document.addEventListener('paste', onPaste);
}

function actionLabel(a) {
  return { create: '등록', update: '수정', status: '상태 변경', delete: '삭제', attach: '첨부', detach: '첨부 삭제', link: '협력사 링크 생성', carrier_input: '협력사 입력', auto_done: AUTO_DONE }[a] || a;
}
// 즉시 상차·하차: 시간 없이 날짜 + "즉시상차" (같은 날짜 기준이면 날짜 생략)
function nowText(at, label, base) {
  return base && String(at).slice(0, 10) === String(base).slice(0, 10) ? label : `${md(at)} ${label}`;
}
// 상차·하차 일시: 날짜 + 시간(00분·30분만 고름). 실제 값은 숨은 칸(name)에 "YYYY-MM-DDTHH:MM", 즉시면 날짜만
const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
function nowField(name, flag, title, label, value, on, extra, dis, editable) {
  on = Number(on) === 1;
  const full = toLocalInput(value), date = String(on ? value || '' : full).slice(0, 10), time = on ? '' : full.slice(11, 16);
  // 예전에 저장된 00·30분이 아닌 시간은 그대로 보이게 목록에 더함 (바꾸지 않으면 그대로 저장)
  const times = time && !HALF_HOURS.includes(time) ? [...HALF_HOURS, time].sort() : HALF_HOURS;
  const next = name === 'requested_arrival_at' && editable ? '<button type="button" class="now-btn" data-next-day>익일 하차</button>' : '';
  return `<div class="field"><span class="now-head">${title}${extra}${editable ? `<span class="now-btns">${next}<button type="button" class="now-btn" data-now="${flag}" aria-pressed="${on}">${label}</button></span>` : on ? `<b class="now-tag">${label}</b>` : ''}</span>
    <div class="dt-wrap${on ? ' is-now' : ''}"><input class="inp" type="date" data-dt-date aria-label="${title} 날짜" value="${esc(date)}" ${dis}><select class="inp" data-dt-time aria-label="${title} 시간" ${dis}><option value="">시간</option>${times.map(t => `<option${t === time ? ' selected' : ''}>${t}</option>`).join('')}</select></div>
    <input type="hidden" name="${name}" value="${esc(on ? date : full)}"><input type="hidden" name="${flag}" value="${on ? 1 : 0}"></div>`;
}
// 숨은 칸의 value 를 바꾸면 날짜·시간 칸도 같이 바뀌게 함 (계산으로 들어온 시간은 00·30분으로 올림)
function bindDateTime(form, name, flag) {
  const hid = form[name], box = hid.previousElementSibling, dateEl = box.querySelector('[data-dt-date]'), timeEl = box.querySelector('[data-dt-time]');
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const isNowOn = () => form[flag].value === '1';
  const compose = () => !dateEl.value ? '' : isNowOn() ? dateEl.value : `${dateEl.value}T${timeEl.value || '09:00'}`;
  Object.defineProperty(hid, 'value', {
    configurable: true,
    get: () => desc.get.call(hid),
    set: v => {
      v = String(v || '');
      dateEl.value = v.slice(0, 10);
      if (v.length >= 16) {
        const [h, m] = v.slice(11, 16).split(':').map(Number);
        const t = new Date(2000, 0, 1, h, Math.ceil(m / 30) * 30); // 30분 단위로 올림. 자정을 넘으면 날짜도 넘김
        if (t.getDate() === 2) { const d = new Date(dateEl.value); d.setDate(d.getDate() + 1); dateEl.value = ymd(d); }
        timeEl.value = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
      }
      desc.set.call(hid, compose());
    },
  });
  const sync = () => {
    if (dateEl.value && !timeEl.value && !isNowOn()) timeEl.value = '09:00';
    desc.set.call(hid, compose());
    hid.dispatchEvent(new Event('change'));
  };
  dateEl.addEventListener('change', sync);
  timeEl.addEventListener('change', sync);
  return { setNow(on) { box.classList.toggle('is-now', on); if (!on && !timeEl.value) timeEl.value = '09:00'; desc.set.call(hid, compose()); } };
}
const FIELD = { auto_done: '완료 조건', split_basis: '합적 기준', extra_sale: '추가비 청구', extra_purchase: '추가비 지급', memo: '메모', origin_contact_name: '상차지 담당자', origin_contact_phone: '상차지 연락처', destination_contact_name: '하차지 담당자', destination_contact_phone: '하차지 연락처', extras: '추가비', confirmed_edit: '정산 확정 후 수정 (확정 거래처)', haul_carrier_id: '수송협력사', haul_amount: '수송 운임', carrier_note: '협력사 비고', entry_at: '입차 예정 시간', load_now: '즉시 상차', unload_now: '즉시 하차',  dispatch_note: '배차 비고', body_type: '구분', origin_address: '상차지 주소', destination_address: '하차지 주소', waypoint_addresses: '경유지 주소', purpose: '배차 목적', center_id: '센터', pallet_type: '파렛트 유형', handling: '수작업', waypoints: '경유지', fault_note: '귀책 내용', vehicle_note: '비고', status: '상태', carrier_id: '수송사', plate_no: '차량번호', driver_name: '기사', driver_phone: '기사 연락처', eta_at: '도착 예정', purchase_amount: '운임 단가', target_amount: '목표단가', sale_amount: '고객사 운임', vehicle_note: '비고', fault_note: '귀책 내용', charges: '청구', load_at: '상차', origin: '상차지', destination: '하차지', waypoints: '경유지', requested_arrival_at: '하차 일시', billing_type: '청구 구분', fault_reason: '귀책 사유', distance_km: '거리', vehicle_type: '톤수', pallet_type: '파렛트 유형', handling: '수작업', pallets: '파렛트', vehicle_id: '차량', arrived_at: '도착', customer_id: '고객사', by: '입력', kind: '종류', count: '개수', file: '파일', carrier: '수송사', dispatch_no: '배차번호', sale: '매출', purchase: '매입' };
// 처음 등록부터 차례로 (12-30 사용자)
function historyRow(h) {
  const text = historyText(h.detail);
  return `<div${h.action === 'create' ? ' class="first"' : ''}><b>${esc(h.user_name || (['carrier_input', 'auto_done'].includes(h.action) ? '협력사 링크' : '알 수 없음'))}</b> · ${esc(String(h.created_at).slice(0, 16))} · ${esc(actionLabel(h.action))}${text ? `<br><span>${esc(text)}</span>` : ''}</div>`;
}
function historyText(detail) {
  if (!detail) return '';
  let o; try { o = JSON.parse(detail); } catch { return detail; }
  return Object.entries(o).map(([k, val]) => `${FIELD[k] || k}: ${Array.isArray(val) ? `${val[0] ?? '없음'} → ${val[1] ?? '없음'}` : val}`).join(', ').replace(/\n/g, ' · ');
}
