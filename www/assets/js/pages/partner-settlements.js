// 정산관리 > 정산검증 (12-22 사용자, 엑셀 "정산관리·정산검증" 시트 참조)
// 협력사가 보낸 정산본 올리기 → 계약 하불 단가와 줄마다 비교 → 오차 처리 → 확정. 금액이 모두 하불 단가라 contract.cost 권한도 필요
import { api, can, esc, fail, icon, modal, nameOptions, options, pad, toast, won } from '../core.js';
import { colName, makeStyledXlsx, readBook } from '../xlsx.js';
import * as I from '../settle-import.js';
import { bindSuggest, onePlace } from '../address.js';

const ISSUES = {
  unit: ['단가 다름', '청구한 단가가 계약 단가와 다릅니다'],
  ratio: ['청구율 다름', '청구한 청구율이 계약 청구율과 다릅니다'],
  diff: ['합계 다름', '계약 단가와 청구율로 계산한 금액이 청구 금액과 다릅니다'],
  dup: ['중복 청구', '같은 주문번호·품목이 이미 정산본에 있습니다'],
  item: ['단가 연결 필요', '정산본의 품목이 계약의 어느 단가인지 이어 주세요'],
  price: ['하불 단가 없음', '계약에 이 협력사의 단가가 비어 있습니다'],
  rate: ['청구율 연결 필요', '주문유형·상태에 맞는 청구율을 이어 주세요'],
  region: ['권역 확인', '주소가 없어 권역을 정하지 못했습니다'],
  extra: ['추가비 확인', '계약의 양중비외 실비에 같은 금액이 없습니다'],
  math: ['정산본 계산 오류', '정산본 안에서 단가 × 수량 × 청구율이 금액과 다릅니다'],
  contract: ['계약 없음', '이 고객사와 이 협력사가 함께 들어 있는 계약이 없습니다'],
  chain: ['계약 구조 확인', '계약 구조에 이 협력사가 없습니다'],
  qty: ['적재 기준 필요', '품목의 1파렛트 적재량과 파렛트당 평수를 적으면 재고로 청구 평수를 계산합니다'],
  center: ['센터 선택 필요', '어느 센터의 재고인지 선택하면 그 센터의 적재 기준과 계약 단가로 계산합니다'],
  ctcenter: ['계약 센터 확인', '계약 보관비에 적힌 센터가 센터 등록에 없어 그 센터의 단가인지 알 수 없습니다'],
  etc: ['기타 항목', '비교할 계약 단가가 없는 항목입니다'],
};
const RESOLVE = { claim: '청구대로', contract: '계약 단가로', exclude: '제외' };
const REGIONS = { metro: '수도권', local: '지방권', jeju: '제주권' };
const PAGE = 200;
const thisMonth = () => { const x = new Date(); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; };
const lastMonth = () => { const x = new Date(); x.setDate(0); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; };
const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const pct = v => v == null ? '' : `${+(v * 100).toFixed(1)}%`;
const errText = e => Object.values(e.fields || {}).join(' ') || e.message;
const statusPill = s => s.status === 'confirmed' ? '<span class="pill green">확정</span>' : s.summary.pending ? `<span class="pill orange">확인할 주문 ${won(s.summary.pending_orders)}건</span>` : '<span class="pill navy">확정 대기</span>';
/** 주문건수 (12-22 사용자: 줄이 아닌 주문건수): 주문번호가 같은 줄은 한 건, 주문번호가 없으면 줄마다 한 건. 서버 summary 와 같음 */
const countOrders = rows => new Set(rows.map((r, i) => { const no = (r.data || r).order_no; return no ? `${r.customer}|${no}` : i; })).size;
/** 검색 조건 (12-22 사용자: 추후 정산을 고치려면 검색이 필요). 띄어 쓴 낱말은 모두 들어 있어야 맞음 */
const FIND = { all: '전체', recipient: '고객명', item: '품목명', order_no: '주문번호' };
const findText = (d, k) => (k === 'all' ? [d.recipient, d.item, d.item_code, d.type, d.order_no, d.order_no2, d.from, d.to, d.note] : k === 'order_no' ? [d.order_no, d.order_no2] : k === 'item' ? [d.item, d.item_code, d.type] : [d[k]]).filter(Boolean).join(' ').toLowerCase();
const findWords = q => q.toLowerCase().split(/\s+/).filter(Boolean);
let ym = '', listFind = { in: 'all', q: '' };
/** 정산 금액은 공급가액·부가세·합계 세 줄로 (12-22 사용자) */
const moneyKpi = (label, totals, none = '', note = '') => {
  const t = k => won(totals.reduce((a, x) => a + x[k], 0));
  return `<div class="kpi dark"><span class="l">${label}</span>${totals.length ? `<dl class="kpi-money"><dt>공급가액</dt><dd>${t('supply')}원</dd><dt>부가세</dt><dd>${t('vat')}원</dd><dt>합계</dt><dd><b>${t('total')}원</b></dd></dl>` : `<span class="v">0<small> 원</small></span><span class="sub">${none}</span>`}${note ? `<span class="sub">${note}</span>` : ''}</div>`;
};

export async function render(page, actions, rest) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">정산검증을 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  if (rest[0] === 'new' && can('settle.edit')) return upload(page, actions);
  if (Number(rest[0])) return detail(page, actions, Number(rest[0]), listFind.q && rest[1] === 'find' ? { ...listFind } : null);
  return list(page, actions);
}

/* ---------- 목록 ---------- */
async function list(page, actions) {
  ym ||= lastMonth();
  let r = await api('/partner-settlements', { query: { ym } });
  const months = [...new Set([ym, thisMonth(), lastMonth(), ...r.months])].sort().reverse();
  actions.innerHTML = `<select class="inp" data-ym aria-label="정산월" style="width:auto">${months.map(m => `<option value="${m}"${m === ym ? ' selected' : ''}>${ymText(m)}</option>`).join('')}</select>
    ${can('settle.edit') ? `<a class="btn primary" href="#/partner-settlements/new" style="text-decoration:none;color:#fff">${icon.plus}정산본 올리기</a>` : ''}`;
  actions.querySelector('[data-ym]').onchange = async e => { ym = e.target.value; try { r = await api('/partner-settlements', { query: { ym } }); draw(); } catch (err) { fail(err); } };
  let found = null;
  const search = async () => { found = listFind.q ? await api('/partner-settlements/search', { query: listFind }) : null; };
  const searchCard = () => `<section class="card"><form class="ps-find" data-find role="search"><label class="sub" for="ps-q">모든 정산월에서 주문 찾기</label>
      <select class="inp" name="in" aria-label="찾을 칸">${Object.entries(FIND).map(([k, l]) => `<option value="${k}"${listFind.in === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
      <input class="inp" id="ps-q" name="q" type="search" maxlength="100" value="${esc(listFind.q)}" placeholder="고객명, 품목명, 주문번호">
      <button class="btn primary">검색</button>${listFind.q ? '<button type="button" class="btn" data-reset>초기화</button>' : ''}</form>
    ${found ? found.items.length ? `<div class="scroll-x" style="border-top:1px solid var(--line)"><table class="t ps"><thead><tr><th>정산월</th><th>고객사</th><th>일자</th><th>고객명</th><th>품목명</th><th class="r">수량</th><th>주문번호</th><th>상태</th></tr></thead><tbody>${found.items.map(x => `<tr class="click" data-found="${x.settlement_id}" tabindex="0"><td>${ymText(x.ym)}</td><td>${esc(x.customer)}</td><td>${esc(x.date?.slice(5) || '—')}</td><td>${esc(x.recipient || '—')}</td><td class="wrap" style="min-width:160px">${esc(x.item || '—')}</td><td class="r">${x.qty == null ? '—' : won(x.qty)}</td><td>${esc(x.order_no || '—')}</td><td><span class="pill ${x.status === 'confirmed' ? 'green">확정' : 'navy">확정 전'}</span></td></tr>`).join('')}</tbody></table></div>${found.more ? `<div class="sub" style="padding:12px 16px;border-top:1px solid var(--line)">최근 정산월부터 ${won(found.items.length)}개만 보여드립니다. 검색어를 더 자세히 적어 주세요.</div>` : ''}` : '<div class="empty" style="border-top:1px solid var(--line)">조건에 맞는 주문이 없습니다.</div>' : ''}</section>`;
  function bindSearch() {
    const f = page.querySelector('[data-find]'), go = async () => { try { await search(); draw(); page.querySelector('#ps-q')?.focus(); } catch (e) { fail(e); } };
    f.onsubmit = e => { e.preventDefault(); listFind = { in: f.elements.in.value, q: f.elements.q.value.trim() }; go(); };
    f.querySelector('[data-reset]')?.addEventListener('click', () => { listFind = { in: 'all', q: '' }; go(); });
    page.querySelectorAll('[data-found]').forEach(tr => {
      tr.onclick = () => { location.hash = `#/partner-settlements/${tr.dataset.found}/find`; };
      tr.onkeydown = e => { if (e.key === 'Enter') tr.onclick(); };
    });
  }
  function draw() {
    const sum = f => r.items.reduce((a, s) => a + f(s.summary), 0), open = r.items.filter(s => s.status !== 'confirmed').length;
    page.innerHTML = searchCard() + (r.items.length ? `<section class="kpis" aria-label="정산 요약">
        <div class="kpi"><span class="l">협력사 청구</span><span class="v">${won(sum(s => s.claim_total.supply))}<small> 원</small></span><span class="sub">공급가 · 정산본 ${r.items.length}건</span></div>
        <div class="kpi"><span class="l">계약과 다른 금액</span><span class="v">${won(Math.round(sum(s => s.diff)))}<small> 원</small></span><span class="sub">주문 ${won(sum(s => s.diff_orders))}건 · 더 청구하면 +, 덜 청구하면 −</span></div>
        <div class="kpi${open ? ' warn' : ''}"><span class="l">확정 전</span><span class="v">${open}<small> 건</small></span><span class="sub">확인할 주문 ${won(sum(s => s.pending_orders))}건</span></div>
        ${moneyKpi('확정 지급액', r.items.filter(s => s.status === 'confirmed').map(s => s.summary.settled_total), '확정한 정산본이 없습니다')}
      </section>
      <section class="card"><div class="scroll-x"><table class="t ps ps-list"><thead><tr><th>순번</th><th>고객사</th><th class="r">주문건수</th>${STAGES.map(x => `<th class="r">${x}</th>`).join('')}<th class="r">협력사 청구</th><th class="r">정산 공급가액</th><th>상태</th>${can('settle.edit') ? '<th></th>' : ''}</tr></thead><tbody>
      ${r.items.map((s, i) => `<tr class="click" data-id="${s.id}" tabindex="0"><td>${i + 1}</td><td class="wrap" style="min-width:120px" title="${esc([s.partner_name, s.file_name].filter(Boolean).join(' · '))}"><b>${esc(s.customer_list)}</b></td><td class="r">${won(s.summary.orders)}건${s.summary.unknown_orders ? `<div class="sub o">비교 못 함 ${won(s.summary.unknown_orders)}건</div>` : ''}</td>
        ${STAGES.map((_, level) => stageCell(s.summary.stages.find(x => x.level === level))).join('')}
        <td class="r">${noClaim(s.summary) ? '<span class="sub">금액 없음<br>계약 단가로 계산</span>' : `${won(s.summary.claim_total.supply)}<div class="sub">차이 ${diffText(s.summary.diff, s.summary.diff_rows)}</div>`}</td><td class="r"><b>${won(s.summary.settled_total.supply)}</b><div class="sub">부가세 ${won(s.summary.settled_total.vat)}<br>합계 ${won(s.summary.settled_total.total)}</div></td><td>${statusPill(s)}<div class="sub">${esc(s.created_name || '')} ${esc(s.created_at.slice(5, 10))}</div></td>
        ${can('settle.edit') ? `<td>${s.status === 'confirmed' ? '<span class="sub" title="확정을 해제한 뒤 삭제할 수 있습니다">확정됨</span>' : `<button type="button" class="btn sm warn" data-del="${s.id}" aria-label="${esc(s.partner_name)} ${esc(s.customer_list)} 정산본 삭제">삭제</button>`}</td>` : ''}</tr>`).join('')}</tbody></table></div>
        <div class="sub" style="padding:12px 16px;border-top:1px solid var(--line)">계약사와 1~4차 협력사 칸은 받는 금액이고, 아래는 다음 단계에 주고 남는 손익입니다. "—"는 이 협력사까지 돈이 내려오는 길에 없는 단계입니다. 단가를 모르는 주문은 뺍니다.</div></section>`
      : `<section class="card"><div class="empty">${ymText(r.ym)}에 올린 협력사 정산본이 없습니다.${can('settle.edit') ? ' 위 [정산본 올리기]를 눌러 시작하세요.' : ''}</div></section>`);
    bindSearch();
    page.querySelectorAll('[data-del]').forEach(b => { b.onclick = async e => {
      e.stopPropagation();
      const s = r.items.find(x => x.id === Number(b.dataset.del));
      if (!confirm(`${s.partner_name} · ${s.customer_list} ${ymText(s.ym)} 정산본(주문 ${won(s.summary.orders)}건)을 삭제할까요? 처리한 내용도 함께 지워지며 되돌릴 수 없습니다.`)) return;
      b.disabled = true;
      try { await api(`/partner-settlements/${s.id}`, { method: 'DELETE' }); toast('삭제했습니다.'); } catch (err) { fail(err); }
      try { r = await api('/partner-settlements', { query: { ym } }); draw(); } catch (err) { fail(err); }
    }; });
    page.querySelectorAll('[data-id]').forEach(tr => {
      tr.onclick = () => { location.hash = `#/partner-settlements/${tr.dataset.id}`; };
      tr.onkeydown = e => { if (e.key === 'Enter' && e.target === tr) tr.onclick(); };
    });
  }
  if (listFind.q) await search();
  draw();
}
const STAGES = ['계약사', '1차', '2차', '3차', '4차'];
/** 목록 한 칸: 업체, 받는 금액, 손익. 마지막 단계는 정산본을 보낸 협력사라 지급액 */
const stageCell = x => !x ? '<td class="r"><span class="sub">—</span></td>' : `<td class="r"><span class="sub">${esc(x.names.join(', '))}</span><div><b>${won(Math.round(x.amount))}</b></div><span class="sub${x.gain < 0 ? ' o' : ''}">${x.gain == null ? '지급액' : `손익 ${won(Math.round(x.gain))}${x.amount ? `<br>${(x.gain / x.amount * 100).toFixed(1)}%` : ''}`}</span></td>`;
/** 금액 칸이 없는 파일이라 비교할 청구 금액이 하나도 없는 정산본 */
const noClaim = m => !!m.orders && m.no_claim_orders === m.orders;
const diffText = (v, rows) => rows ? `<b style="color:var(--orange)">${v > 0 ? '+' : ''}${won(Math.round(v))}</b>` : '<span class="sub">없음</span>';

/* ---------- 정산본 올리기 ---------- */
async function upload(page, actions) {
  const S = await api('/partner-settlements/setup');
  const st = { ym: lastMonth(), partner: '', customer: '', file: null, book: null, sheets: [], format: null, name: '', auto: false, map: { ...S.customer_maps }, busy: false };
  actions.innerHTML = '<a class="btn" href="#/partner-settlements" style="text-decoration:none">목록</a>';
  page.innerHTML = `<section class="card"><div class="card-h"><h2>1. 정산본 고르기</h2></div><div class="card-b"><div class="grid">
      <label class="field">협력사가 보낸 엑셀 파일<input class="inp" type="file" data-file accept=".xlsx,.csv" style="padding:7px"></label>
      <label class="field">정산월<input class="inp" type="month" data-ym value="${st.ym}"></label>
      <label class="field">협력사 (필수)<select class="inp" data-partner required>${nameOptions(S.partners, '', '선택')}</select><span class="sub" data-auto></span></label>
      <label class="field">고객사<select class="inp" data-customer>${nameOptions(S.customers, '', '파일의 고객사 열을 따름')}</select></label>
    </div><span class="sub">원본 파일은 저장하지 않습니다. 전화번호와 상세 주소도 저장하지 않고, 권역을 정하는 데 필요한 주소 앞부분만 남깁니다.</span></div></section>
    <div data-body class="stack-cards"></div>`;
  const $ = q => page.querySelector(q), body = $('[data-body]');
  $('[data-ym]').onchange = e => { st.ym = e.target.value; };
  $('[data-partner]').onchange = e => { st.partner = e.target.value; st.auto = false; if (st.book && !st.touched) useBest(); draw(); };
  $('[data-customer]').onchange = e => { st.customer = e.target.value; draw(); };
  $('[data-file]').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    body.innerHTML = '<section class="card"><div class="empty">파일을 읽는 중입니다.</div></section>';
    try {
      if (!/\.(xlsx|csv)$/i.test(f.name)) throw new Error('엑셀 통합 문서(.xlsx)로 저장한 파일만 올릴 수 있습니다. 엑셀에서 [다른 이름으로 저장] 후 다시 골라 주세요.');
      st.book = (await readBook(f)).filter(s => s.rows.some(r => r.some(c => String(c).trim())));
      st.file = f.name; st.touched = false;
      // 파일 이름과 명세표에서 협력사·고객사·정산월 짐작
      const texts = [f.name, ...I.guessBook(st.book).filter(s => s.section === 'statement').flatMap(s => s.rows.flat())];
      const partner = I.findName(S.partners, texts), customer = I.findName(S.customers.filter(c => I.plain(c) !== I.plain(partner)), [f.name]);
      if (st.auto) { $('[data-partner]').value = st.partner = ''; st.auto = false; } // 앞 파일에서 짐작한 협력사는 새 파일에 쓰지 않음
      if (partner && !st.partner) { $('[data-partner]').value = st.partner = partner; st.auto = true; }
      if (customer) $('[data-customer]').value = st.customer = customer;
      const m = /(?:20)?(\d\d)\s*년\s*(\d{1,2})\s*월/.exec(f.name), only = m ? null : /(?<!\d)(1[0-2]|0?[1-9])\s*월/.exec(f.name);
      if (m && m[2] >= 1 && m[2] <= 12) $('[data-ym]').value = st.ym = `20${m[1]}-${pad(m[2])}`;
      else if (only) { // 연도 없이 "10월"만 있으면 가장 가까운 지난 10월
        const [y, now] = thisMonth().split('-').map(Number);
        $('[data-ym]').value = st.ym = `${Number(only[1]) > now ? y - 1 : y}-${pad(only[1])}`;
      }
      useBest();
      draw();
    } catch (err) { st.book = null; body.innerHTML = ''; e.target.value = ''; fail(err); }
  };
  /** 저장한 양식이 맞으면 그대로, 없으면 머리글로 짐작 */
  function useBest() {
    const hit = I.findFormat(st.book, S.formats, st.partner);
    st.format = hit?.f || null;
    st.sheets = hit ? hit.r.sheets : I.guessBook(st.book);
    st.name = hit && I.plain(hit.f.partner_name) === I.plain(st.partner) ? hit.f.name : [st.customer, '정산 양식'].filter(Boolean).join(' ');
  }
  const read = () => {
    const parts = st.sheets.map(s => ({ s, ...I.extract(s, st.customer) }));
    return { parts, rows: parts.flatMap(p => p.rows), bad: parts.flatMap(p => p.bad) };
  };
  const erpName = raw => { const n = st.map[raw] || raw; return S.customers.find(c => I.plain(c) === I.plain(n)) || ''; };

  function draw() {
    if (!st.book) return;
    $('[data-auto]').textContent = st.auto ? '파일에서 찾은 이름입니다. 맞는지 확인해 주세요' : '';
    const { parts, rows, bad } = read(), free = st.sheets.filter(I.noAmount).map(s => s.name), supply = I.supplyOf(rows), stated = I.statementSupply(st.sheets);
    const raws = [...new Set(rows.map(r => r.customer))], lost = raws.filter(c => !erpName(c));
    const missing = st.sheets.filter(s => I.FIELDS[s.section]).flatMap(s => I.FIELDS[s.section].filter(f => f[3] && s.cols[f[0]] == null && !(f[0] === 'amount' && s.cols.unit != null)).map(f => `${s.name}: ${f[1]}`));
    const openSheets = new Set([...body.querySelectorAll('details[open]')].map(d => d.dataset.sheet));
    body.innerHTML = `<section class="card"><div class="card-h"><h2>2. 시트와 열 확인</h2><span class="sub">${st.format ? `저장한 양식 "${esc(st.format.name)}"을 적용했습니다` : '머리글을 보고 짐작한 지정입니다. 다르면 고쳐 주세요'}</span>${st.format ? '<button type="button" class="btn sm" data-guess>양식 없이 다시 읽기</button>' : ''}</div>
      <div class="scroll-x"><table class="t"><thead><tr><th>시트</th><th>정산 항목</th><th class="r">주문건수</th><th class="r">금액 합계</th><th></th></tr></thead><tbody>
      ${parts.map((p, i) => `<tr><td><b>${esc(p.s.name)}</b>${p.s.hidden ? ' <span class="tag">숨긴 시트</span>' : ''}</td><td><select class="inp sm" data-sec="${i}" aria-label="${esc(p.s.name)} 정산 항목" style="width:auto"><option value="">읽지 않음</option>${Object.entries(I.SECTIONS).map(([k, l]) => `<option value="${k}"${p.s.section === k ? ' selected' : ''}>${l}</option>`).join('')}</select></td>
        <td class="r">${I.FIELDS[p.s.section] ? `${won(countOrders(p.rows))}건` : '—'}</td><td class="r">${p.s.section === 'statement' ? (stated == null ? '<span class="sub">합계 줄 없음</span>' : won(stated)) : I.FIELDS[p.s.section] ? won(I.supplyOf(p.rows)) : '—'}</td>
        <td>${I.FIELDS[p.s.section] ? `<button type="button" class="btn sm" data-toggle="${i}">열 지정</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
      ${st.sheets.map((s, i) => I.FIELDS[s.section] ? mapping(s, i, openSheets.has(String(i)) || missing.some(m => m.startsWith(s.name + ':'))) : '').join('')}</section>
      <section class="card"><div class="card-h"><h2>3. 확인하고 올리기</h2></div><div class="card-b">
        ${stated != null ? (Math.abs(stated - supply) <= 1 ? `<div class="notice navy">거래명세표 공급가 ${won(stated)}원과 주문 합계가 같습니다.</div>` : `<div class="notice">거래명세표 공급가는 ${won(stated)}원인데 읽은 주문의 합계는 ${won(supply)}원입니다. 차이 ${won(stated - supply)}원. 빠진 시트나 열이 없는지 확인해 주세요.</div>`) : ''}
        ${st.partner ? '' : '<div class="notice">1번에서 정산본을 보낸 협력사를 골라 주세요. 협력사의 하불 단가와 비교하므로 꼭 필요합니다.</div>'}
        ${missing.length ? `<div class="notice">열을 지정해 주세요: ${esc(missing.join(', '))}</div>` : ''}
        ${free.length ? `<div class="notice navy">${esc(free.join(', '))} 시트에는 금액 열이 없습니다. 청구 금액 없이 올리고, 계약 단가로 계산한 금액을 보여 드립니다.</div>` : ''}
        ${bad.length ? `<div class="notice">읽지 못한 칸 ${bad.length}개는 비워 둡니다. ${esc(bad.slice(0, 5).join(' / '))}${bad.length > 5 ? ' …' : ''}</div>` : ''}
        ${lost.length ? `<div><b>정산본의 고객사 이름을 ERP 고객사와 이어 주세요</b><div class="grid" style="margin-top:8px">${lost.map(c => `<label class="field">${esc(c || '(고객사 이름 없음)')}<select class="inp" data-map="${esc(c)}">${nameOptions(S.customers, '', '선택')}</select></label>`).join('')}</div></div>` : ''}
        <div style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap"><label class="field" style="flex:0 1 320px">양식 이름 (다음 달에 그대로 다시 씁니다)<input class="inp" data-name maxlength="100" value="${esc(st.name)}"></label>
          <button type="button" class="btn primary" data-send${!st.partner || !rows.length || missing.length || lost.length ? ' disabled' : ''}>${st.partner ? `${esc(st.partner)} 정산본 ` : ''}주문 ${won(countOrders(rows))}건 올리기</button><span class="sub">${rows.length && rows.every(r => r.no_amount) ? '청구 금액 없음' : `공급가 합계 ${won(supply)}원`}</span></div>
      </div></section>`;
    bind(rows);
  }
  function mapping(s, i, open) {
    const heads = s.rows[s.header] || [], width = Math.min(200, Math.max(...s.rows.slice(0, 30).map(r => r.length)));
    const opts = sel => `<option value="">없음</option>${Array.from({ length: width }, (_, c) => String(heads[c] ?? '').trim() || c === sel ? `<option value="${c}"${c === sel ? ' selected' : ''}>${colName(c)}열 ${esc(String(heads[c] ?? '').trim().slice(0, 30))}</option>` : '').join('')}`;
    return `<details data-sheet="${i}"${open ? ' open' : ''} style="border-top:1px solid var(--line)"><summary style="padding:12px 20px;cursor:pointer;font-weight:600">${esc(s.name)} 열 지정</summary><div style="padding:0 20px 18px">
      <label class="field" style="width:140px;margin-bottom:12px">머리글이 있는 줄<input class="inp sm" type="number" min="1" max="${s.rows.length}" data-head="${i}" value="${s.header + 1}"></label>
      <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(170px,1fr))">${I.FIELDS[s.section].map(([k, l, , need]) => `<label class="field">${l}${need ? ' (필수)' : ''}<select class="inp sm" data-col="${i}:${k}">${opts(s.cols[k])}</select></label>`).join('')}</div></div></details>`;
  }
  function bind(rows) {
    const each = (q, f) => body.querySelectorAll(q).forEach(f), change = f => { st.touched = true; f(); draw(); };
    each('[data-sec]', el => { el.onchange = () => change(() => I.setSection(st.sheets[el.dataset.sec], el.value)); });
    each('[data-toggle]', el => { el.onclick = () => { const d = body.querySelector(`details[data-sheet="${el.dataset.toggle}"]`); d.open = !d.open; if (d.open) d.scrollIntoView({ block: 'nearest' }); }; });
    each('[data-head]', el => { el.onchange = () => change(() => { const s = st.sheets[el.dataset.head]; s.header = Math.max(0, Math.min(s.rows.length, Number(el.value) || 1) - 1); s.cols = I.guessCols(s.section, s.rows[s.header]); }); });
    each('[data-col]', el => { el.onchange = () => change(() => { const [i, k] = el.dataset.col.split(':'); if (el.value === '') delete st.sheets[i].cols[k]; else st.sheets[i].cols[k] = Number(el.value); }); });
    each('[data-map]', el => { el.onchange = () => { st.map[el.dataset.map] = el.value; draw(); }; });
    body.querySelector('[data-name]').oninput = e => { st.name = e.target.value; };
    body.querySelector('[data-guess]')?.addEventListener('click', () => change(() => { st.format = null; st.sheets = I.guessBook(st.book); }));
    const btn = body.querySelector('[data-send]');
    btn.onclick = async () => {
      if (!st.partner) { toast('정산본을 보낸 협력사를 고르세요.', true); $('[data-partner]').focus(); return; }
      if (!st.name.trim()) { toast('양식 이름을 적어 주세요.', true); return; }
      if (st.auto && !confirm(`파일에서 찾은 협력사는 "${st.partner}"입니다. 이 협력사의 정산본이 맞나요?`)) { $('[data-partner]').focus(); return; }
      st.auto = false;
      const send = { ym: st.ym, partner_name: st.partner, file_name: st.file, sheet_supply: I.statementSupply(st.sheets), rows, customer_map: Object.fromEntries([...new Set(rows.map(r => r.customer))].map(c => [c, erpName(c)])), format: { name: st.name.trim(), config: I.toConfig(st.sheets) } };
      btn.disabled = true;
      try {
        let r;
        try { r = await api('/partner-settlements', { method: 'POST', body: send }); }
        catch (e) {
          if (e.status !== 409 || !confirm(`${e.message} 그래도 하나 더 올릴까요?`)) throw e;
          r = await api('/partner-settlements', { method: 'POST', body: { ...send, force: 1 } });
        }
        ym = st.ym;
        location.hash = `#/partner-settlements/${r.id}`;
      } catch (e) { btn.disabled = false; toast(errText(e), true); }
    };
  }
}

/* ---------- 정산본 한 건: 비교·오차 처리·확정 ---------- */
async function detail(page, actions, id, from) {
  const NOFIND = { in: 'all', q: '', d1: '', d2: '', type: '' };
  let s, tab = 'rows', view = from ? 'all' : 'open', issue = '', only = null, shown = PAGE, find = { ...NOFIND, ...from };
  const picked = new Set(), palPicked = new Set(); // 주문별 비교에서 고른 주문, 보관 적재 기준에서 고른 품목
  let drawing = false;
  const load = async () => { s = await api(`/partner-settlements/${id}`); ym = s.ym; for (const x of picked) if (!s.rows.some(r => r.id === x)) picked.delete(x); for (const x of palPicked) if (!s.rows.some(r => r.id === x)) palPicked.delete(x); draw(); };
  const act = async f => { try { await f(); await load(); return true; } catch (e) { toast(errText(e), true); if (e.status === 409) load().catch(fail); return false; } };
  const editable = () => s.status !== 'confirmed' && can('settle.edit');

  const withIssue = k => countOrders(s.rows.filter(r => r.calc.issues.includes(k)));

  /** 적재 기준을 적는 중에 앞 칸이 저장되어 다시 그려도 적던 글자와 커서를 지킴 */
  function draw() {
    const a = document.activeElement, keep = a?.dataset?.pallet && page.contains(a) ? { q: `[data-pallet="${a.dataset.pallet}"][data-k="${a.dataset.k}"]`, v: a.value } : null;
    drawing = true;
    try { paint(); } finally { drawing = false; }
    const el = keep && page.querySelector(keep.q);
    if (el) { el.value = keep.v; el.focus(); }
  }
  function paint() {
    const m = s.summary, done = s.status === 'confirmed', edit = editable();
    actions.innerHTML = `<a class="btn" href="#/partner-settlements" style="text-decoration:none">목록</a><button type="button" class="btn" data-xlsx>${icon.down}오차 내역 엑셀</button>
      ${edit ? '<button type="button" class="btn warn" data-del>삭제</button>' : ''}
      ${done ? `<a class="btn primary" href="#/settlement-docs/${s.ym}" style="text-decoration:none;color:#fff">거래명세서·정산서</a>` : ''}
      ${done ? (can('settle.unconfirm') ? '<button type="button" class="btn warn" data-confirm="0">확정 해제</button>' : '') : can('settle.confirm') ? `<button type="button" class="btn primary" data-confirm="1"${m.pending ? ' disabled title="확인할 주문을 모두 처리하면 확정할 수 있습니다"' : ''}>정산 확정</button>` : ''}`;
    const gap = s.sheet_supply == null ? 0 : s.sheet_supply - m.claim_total.supply;
    page.innerHTML = `<section class="card"><div class="card-h" style="border-bottom:0"><h2>${esc(s.partner_name)} · ${ymText(s.ym)}</h2><span class="sub">${esc(s.customer_list)}${s.file_name ? ` · ${esc(s.file_name)}` : ''}</span>${statusPill(s)}${done ? `<span class="sub">${esc(s.confirmed_name || '')} ${esc((s.confirmed_at || '').slice(0, 16))}</span>` : ''}</div></section>
    <section class="kpis" aria-label="정산 요약">
      <div class="kpi"><span class="l">협력사 청구 공급가</span><span class="v">${noClaim(m) ? '금액 없음' : `${won(m.claim_total.supply)}<small> 원</small>`}</span><span class="sub">주문 ${won(m.orders)}건${m.no_claim_orders && !noClaim(m) ? ` · 청구 금액 없는 주문 ${won(m.no_claim_orders)}건` : ''}${m.cod ? ` · 현금수금 ${won(m.cod)}원 뺌` : ''}</span></div>
      <div class="kpi"><span class="l">계약 단가 기준</span><span class="v">${won(Math.round(m.expected))}<small> 원</small></span><span class="sub">${m.unknown ? `비교 못 한 주문 ${won(m.unknown_orders)}건 제외` : '모든 주문 비교함'}</span></div>
      <div class="kpi${m.diff_rows ? ' warn' : ''}"><span class="l">계약과 다른 금액</span><span class="v">${m.diff > 0 ? '+' : ''}${won(Math.round(m.diff))}<small> 원</small></span><span class="sub">주문 ${won(m.diff_orders)}건 · 단가 다름 ${withIssue('unit')}, 청구율 다름 ${withIssue('ratio')}</span></div>
      ${moneyKpi('정산 금액', [m.settled_total], '', m.pending ? `확인할 주문 ${won(m.pending_orders)}건 제외` : '')}
    </section>
    ${Math.abs(gap) > 1 ? `<div class="notice">정산본의 거래명세표 공급가는 ${won(s.sheet_supply)}원으로, 주문 합계와 ${won(gap)}원 다릅니다. 협력사에 확인해 주세요.</div>` : ''}
    ${done ? '' : guide(edit)}
    ${tabs()}
    ${tab === 'rows' ? rowsCard(edit) : tab === 'pallet' ? palletCard(edit) : matchCard(tab, edit)}
    ${profitCard()}`;
    bind();
  }

  const itemKey = r => [r.customer, r.section, r.src].join('\n'), rateKey = r => [r.customer, r.delivery_src].join('\n');
  const LOST = ['item', 'rate', 'contract', 'chain'];
  /** 엑셀처럼 품목 단가와 청구율을 따로 묶음. 못 이은 것 → 다른 것 → 맞는 것 순서 */
  function groups(kind) {
    const map = new Map(), rate = kind === 'rate', bad = rate ? ['rate', 'ratio'] : ['item', 'price', 'region', 'unit'];
    for (const r of s.rows) {
      if (rate ? r.section !== 'install' : r.section === 'etc') continue;
      const k = (rate ? rateKey : itemKey)(r);
      if (!map.has(k)) map.set(k, { k, r, rows: [], issues: {} });
      const g = map.get(k); g.rows.push(r);
      for (const i of [...bad, 'contract', 'chain']) if (r.calc.issues.includes(i)) (g.issues[i] ||= []).push(r);
    }
    const rank = g => LOST.some(i => g.issues[i]) ? 0 : Object.keys(g.issues).length ? 1 : 2;
    return [...map.values()].sort((x, y) => rank(x) - rank(y));
  }
  const lostCount = list => list.filter(g => LOST.some(i => g.issues[i])).length;
  /** 확정까지 남은 일과 지금 누를 것 (12-22 사용자 "매칭 끝난 후에 어떻게 확정해야 해") */
  function guide(edit) {
    // 미연결이어도 [청구대로]·[제외]로 처리한 줄은 남은 일로 세지 않음. 계약이 없는 줄은 이을 단가가 없으므로 따로 안내
    const waiting = (kind, is) => groups(kind).filter(g => g.rows.some(r => r.calc.settled == null && r.calc.issues.includes(is))).length;
    const item = waiting('item', 'item'), rate = waiting('rate', 'rate'), left = s.summary.pending_orders, none = countOrders(s.rows.filter(r => r.calc.settled == null && (r.calc.issues.includes('contract') || r.calc.issues.includes('chain'))));
    const pallet = palletRows().length, needQty = countOrders(s.rows.filter(r => r.calc.settled == null && needPallet(r)));
    const steps = [['품목 단가 매칭', item], ['청구율 매칭', rate], ...(pallet ? [['보관 적재 기준', needQty]] : []), ['확인할 주문 처리', left], ['정산 확정', 1]], last = steps.length - 1, now = steps.findIndex(x => x[1]);
    const text = [`계약과 이어지지 않은 품목이 ${item}개 있습니다. 계약의 단가 항목을 골라 주세요.`, `계약과 이어지지 않은 청구율이 ${rate}개 있습니다. 계약의 청구율 항목을 골라 주세요.`,
      ...(pallet ? [`센터나 적재 기준을 정하지 않은 품목이 ${needQty}개 있습니다. 센터를 선택하고 1파렛트 적재량과 파렛트당 평수를 적으면 재고로 보관료를 계산합니다.`] : []),
      `확인할 주문이 ${left}건 남았습니다. 주문을 고른 뒤 [청구대로], [계약 단가로], [제외] 중 하나를 누르면 됩니다.${none ? ` 이 가운데 ${none}건은 계약이 없거나 계약 구조에 이 협력사가 없어 비교하지 못했습니다. 계약 조회에서 먼저 확인해 주세요.` : ''}`, can('settle.confirm') ? '모두 처리했습니다. [정산 확정]을 누르면 금액이 고정됩니다.' : '모두 처리했습니다. 확정은 "정산 확정" 권한이 있는 직원이 할 수 있습니다.'][now];
    const btn = now < last ? (edit ? `<button type="button" class="btn primary" data-go="${['item', 'rate', ...(pallet ? ['pallet'] : []), 'rows'][now]}">${['품목 단가 잇기', '청구율 잇기', ...(pallet ? ['적재 기준 적기'] : []), '확인할 주문 보기'][now]}</button>` : '') : can('settle.confirm') ? '<button type="button" class="btn primary" data-confirm="1">정산 확정</button>' : '';
    return `<section class="card ps-guide" aria-label="확정까지 남은 일"><ol>${steps.map(([l, n], i) => `<li class="${i === now ? 'now' : i < now ? 'done' : ''}"${i === now ? ' aria-current="step"' : ''}><i>${i < now ? '✓' : i + 1}</i>${l}${i < last && n && i >= now ? ` <b>${n}</b>` : ''}</li>`).join('')}</ol><div><span>${text}</span>${btn}</div></section>`;
  }
  function tabs() {
    const n = { item: lostCount(groups('item')), rate: lostCount(groups('rate')) }, need = palletRows().filter(needPallet).length;
    return `<div class="seg" role="group" aria-label="보기" style="align-self:flex-start">${[['rows', '주문별 비교'], ['item', '품목 단가 매칭'], ['rate', '청구율 매칭'], ...(palletRows().length ? [['pallet', '보관 적재 기준']] : [])].map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}${n[k] ? ` <span class="tag o">미연결 ${n[k]}</span>` : k === 'pallet' && need ? ` <span class="tag o">미입력 ${need}</span>` : ''}</button>`).join('')}</div>`;
  }
  /** 줄 수를 수량으로 잘못 읽지 않게 "수량 1개씩 2건"처럼 함께 적음 (12-22 사용자). 평수·대수로 적는 항목은 건수만 */
  const countText = g => {
    const q = g.rows.map(r => r.data.qty ?? 1), orders = countOrders(g.rows), n = `${won(orders)}건`;
    if (!['install', 'parcel', 'handling'].includes(g.r.section)) return n;
    const each = orders === q.length && new Set(q).size === 1;
    return `<span class="stack"><span>${n}</span><span class="sub">${each ? `수량 ${won(q[0])}개${q.length > 1 ? '씩' : ''}` : `수량 합계 ${won(q.reduce((a, b) => a + b, 0))}개`}</span></span>`;
  };
  const uniq = (list, f) => [...new Set(list.filter(v => v != null))].sort((x, y) => x - y).map(f).join(', ');
  const byRegion = (g, f) => g.r.section === 'install' ? Object.entries(REGIONS).map(([k, l]) => [l, uniq(g.rows.filter(r => r.calc.region === k).map(f), won)]).filter(x => x[1]).map(x => `<span>${x[0]} <b>${x[1]}</b></span>`).join('') : `<b>${uniq(g.rows.map(f), won)}</b>`;
  function matchCard(kind, edit) {
    const rate = kind === 'rate', list = groups(kind), many = new Set(s.rows.map(r => r.customer)).size > 1;
    if (!list.length) return `<section class="card"><div class="empty">${rate ? '청구율을 쓰는 설치비 주문이 없습니다.' : '단가와 비교할 주문이 없습니다.'}</div></section>`;
    return `<section class="card"><div class="card-h"><h2>${rate ? '청구율 매칭' : '품목 단가 매칭'}</h2><span class="sub">${rate ? '주문유형과 주문상태로 계약의 청구율을 찾습니다.' : '품목으로 계약의 단가 항목을, 주소로 권역을 찾습니다.'}${edit ? ' 한 번 이으면 다음 달 정산본에도 그대로 적용됩니다' : ''}</span></div><div class="scroll-x"><table class="t ps"><thead><tr>${many ? '<th>고객사</th>' : ''}${rate ? '<th>정산본의 주문유형 · 주문상태</th><th>등록구분 · 배송구분</th>' : '<th>정산본의 품목</th>'}<th>주문건수</th><th>${rate ? '계약의 청구율 항목' : '계약의 단가 항목'}</th><th${rate ? ' class="r"' : ''}>계약 ${rate ? '청구율' : '단가'}</th><th${rate ? ' class="r"' : ''}>청구한 ${rate ? '청구율' : '단가'}</th><th>확인 내용</th><th></th></tr></thead><tbody>
      ${list.map(g => {
        const r = g.r, c = r.calc, d = r.data, sec = rate ? 'delivery' : r.section, src = rate ? r.delivery_src : r.src, choices = s.choices[`${r.customer}|${sec}`] || [], now = (rate ? c.rate_name : c.grade) || '';
        const what = rate ? `${esc(d.order_type || '(빈칸)')} · ${esc(d.status || '(빈칸)')}` : r.section === 'install' && d.item ? `<span class="stack"><span>${esc(d.item)}</span><span class="sub">${esc([d.item_code, d.type].filter(Boolean).join(' · '))}</span></span>` : `<span class="tag">${esc(s.sections[r.section])}</span> ${esc(src || '(품목 없음)')}`;
        const link = edit && src && choices.length ? `<select class="inp sm" data-link="${esc(JSON.stringify([rate ? 'delivery' : 'item', r.customer, sec, src]))}" aria-label="${esc(src)} 계약 항목" style="width:220px">${gradeOptions(choices, now, rate && !now && c.rate === 1 ? '청구율 항목 없음 (100%)' : now ? '자동으로 찾기' : '고르세요')}</select>`
          : esc(shortName(now)) || `<span class="sub">${!edit || !src ? '—' : rate && c.rate === 1 ? '계약에 청구율이 없어 100%' : '계약에 이 항목이 없습니다. 계약 조회에서 추가하세요'}</span>`;
        const cu = rate ? uniq(g.rows.map(x => x.calc.rate), pct) : byRegion(g, x => x.calc.unit), qu = rate ? uniq(g.rows.map(x => x.calc.claim_rate), pct) : byRegion(g, x => x.calc.claim_unit), wrong = g.issues[rate ? 'ratio' : 'unit'];
        const none = '<span class="sub">없음</span>', cell = v => rate ? v || none : v.replace(/<b><\/b>/, '') ? `<span class="stack">${v}</span>` : none;
        return `<tr>${many ? `<td>${esc(r.customer)}</td>` : ''}<td class="wrap" style="min-width:200px">${what}</td>${rate ? `<td>${stdText(r)}</td>` : ''}<td>${countText(g)}</td><td class="wrap">${link}</td><td${rate ? ' class="r"' : ''}>${cell(cu)}</td><td class="${rate ? 'r' : ''}${wrong ? ' ps-off' : ''}">${cell(qu)}</td>
          <td class="wrap">${Object.entries(g.issues).map(([i, hit]) => `<span class="tag o" title="${esc(ISSUES[i][1])}">${ISSUES[i][0]} ${countOrders(hit)}건</span>`).join(' ') || '<span class="pill green">맞음</span>'}</td><td><button type="button" class="btn sm" data-only="${esc(g.k)}">주문 보기</button></td></tr>`;
      }).join('')}</tbody></table></div></section>`;
  }
  /** 재고 수량으로 보관료를 계산하는 주문. 계약의 보관비 항목을 찾은 것만 */
  const palletRows = () => s.rows.filter(r => r.section === 'storage' && (r.calc.pallet || (r.calc.claim == null && r.calc.issues.includes('center'))));
  const needPallet = r => ['center', 'qty'].some(i => r.calc.issues.includes(i));
  /** 보관비의 센터 선택: 센터명을 적으면 등록된 센터가 나옴 (12-22 사용자) */
  const centerPick = (r, edit) => edit ? `<input class="inp sm" data-center="${r.id}" value="${esc(r.data.center || '')}" placeholder="센터 선택" aria-label="${esc(r.data.item || r.data.item_code || '')} 센터 선택" autocomplete="off" maxlength="200" style="width:150px">` : esc(r.data.center || '—');
  const shortName = x => s.short[x] || x;
  /** 이름을 줄여도 서로 구분되는 항목만 줄여서 보여 줌 */
  const gradeOptions = (names, selected, empty) => {
    const all = selected && !names.includes(selected) ? [...names, selected] : names, n = {};
    all.forEach(x => { n[shortName(x)] = (n[shortName(x)] || 0) + 1; });
    return options(all.map(x => ({ id: x, name: n[shortName(x)] > 1 ? x : shortName(x) })), selected, { empty });
  };
  const dec = v => v == null ? '' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: 3 });
  /** 품목별 파렛트 적재 기준 (12-22 사용자): 재고 → 파렛트 → 평수 → 보관료 */
  function palletCard(edit) {
    const rows = palletRows(), many = new Set(rows.map(r => r.customer)).size > 1, sum = f => rows.reduce((a, r) => a + (f(r) || 0), 0);
    if (!rows.length) return '<section class="card"><div class="empty">재고 수량으로 계산하는 보관비가 없습니다.</div></section>';
    const inp = (r, k, v, label) => edit ? `<input class="inp sm" data-pallet="${r.id}" data-k="${k}" inputmode="decimal" value="${v ?? ''}" aria-label="${esc(r.data.item || r.data.item_code || '')} ${label}" style="width:86px;text-align:right">` : dec(v);
    return `<section class="card"><div class="card-h"><h2>보관 적재 기준</h2><span class="sub">재고 ÷ 1파렛트 적재량(올림) × 파렛트당 평수 × 계약 평당 단가. 센터마다 따로 정합니다${edit ? '. 한 번 적으면 다음 달 정산본에도 그대로 적용됩니다' : ''}</span></div>
      ${edit && rows.length > 1 ? `<div style="padding:12px 20px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;border-bottom:1px solid var(--line)"><label class="sub">센터 일괄 선택 <input class="inp sm" data-center-all placeholder="센터명 입력" autocomplete="off" maxlength="200" style="display:inline-block;width:190px"></label><button type="button" class="btn sm" data-center-go data-apply style="margin-right:14px"></button><label class="sub">1파렛트의 평수 일괄 입력 <input class="inp sm" data-area-all inputmode="decimal" style="display:inline-block;width:86px"></label><button type="button" class="btn sm" data-area-go data-apply></button></div>` : ''}
      <div class="scroll-x"><table class="t ps"><thead><tr>${edit ? '<th><input type="checkbox" data-pal-all aria-label="모든 품목 선택"></th>' : ''}${many ? '<th>고객사</th>' : ''}<th>센터</th><th>품목</th><th class="r">재고</th><th class="r">1파렛트에 싣는 개수</th><th class="r">파렛트 수</th><th class="r">1파렛트의 평수</th><th class="r">청구 수량</th><th class="r">계약 단가</th><th class="r">보관료</th></tr></thead><tbody>
      ${rows.map(r => { const c = r.calc, p = c.pallet || {}, d = r.data; return `<tr${palPicked.has(r.id) ? ' class="sel"' : ''}>${edit ? `<td><input type="checkbox" data-pal="${r.id}" aria-label="${esc(d.item || d.item_code || '')} 선택"${palPicked.has(r.id) ? ' checked' : ''}></td>` : ''}${many ? `<td>${esc(r.customer)}</td>` : ''}<td>${centerPick(r, edit)}</td><td class="wrap" style="min-width:180px"><span class="stack"><span>${esc(d.item || d.item_code || '—')}</span>${d.item && d.item_code ? `<span class="sub">${esc(d.item_code)}</span>` : ''}</span></td><td class="r">${d.stock == null ? '—' : `${dec(d.stock)}개`}</td>
        <td class="r">${inp(r, 'per_plt', p.per_plt, '1파렛트 적재량')}</td><td class="r">${p.plt == null ? '—' : dec(p.plt)}</td><td class="r">${inp(r, 'area', p.area, '파렛트당 평수')}</td>
        <td class="r">${c.qty == null ? '<span class="tag o">미입력</span>' : `${dec(c.qty)}${esc(c.qty_unit)}${typedQty(r) ? `<div class="sub o">적재 기준으로 계산한 값이 아님${edit ? ` <button type="button" class="ct-link" data-qty-clear="${r.id}">지우기</button>` : ''}</div>` : `<div class="sub">${palletText(r)}</div>`}`}</td><td class="r wrap">${c.unit == null ? whyText(c) || '—' : won(c.unit) + whyText(c)}</td><td class="r">${c.expected == null ? '—' : `<b>${won(Math.round(c.expected))}</b>`}</td></tr>`; }).join('')}
      <tr><td colspan="${2 + (many ? 1 : 0) + (edit ? 1 : 0)}"><b>합계</b></td><td class="r">${dec(sum(r => r.data.stock))}개</td><td></td><td class="r">${dec(sum(r => r.calc.pallet?.plt))}</td><td></td><td></td><td></td><td class="r"><b>${won(Math.round(sum(r => r.calc.expected)))}</b></td></tr></tbody></table></div></section>`;
  }
  /** 청구 수량이 나온 식: 재고 16개 ÷ 4개 = 4파렛트 × 0.5평 */
  const palletText = r => { const p = r.calc.pallet, d = r.data; return !p?.auto || !d.stock || p.plt == null || r.calc.qty_unit === '개' ? '' : `재고 ${dec(d.stock)}개 ÷ ${dec(p.per_plt)}개 = ${dec(p.plt)}파렛트${r.calc.qty_unit === '평' ? ` × ${dec(p.area)}평` : ''}`; };
  /** 계약 단가가 안 나오는 까닭과 고칠 계약 */
  const whyText = c => c.why ? `<div class="sub o">${esc(c.why)}${c.contract_id && can('contract.view') ? ` <a href="#/contracts/${c.contract_id}">계약 열기</a>` : ''}</div>` : '';
  const typedQty = r => r.data.qty != null && !r.calc.pallet?.auto;
  const palletItem = (r, change) => ({ center: r.data.center, item_code: r.data.item_code, item: r.data.item, per_plt: r.calc.pallet?.per_plt, area: r.calc.pallet?.area, ...change });
  /** 고객사마다 나눠 저장 */
  const savePallet = (rows, change) => act(async () => { for (const customer of new Set(rows.map(r => r.customer))) await api(`/partner-settlements/${id}/storage-items`, { method: 'POST', body: { customer, items: rows.filter(r => r.customer === customer).map(r => palletItem(r, change)) } }); });
  /** 표준 이름. 모르는 이름은 미등록, 사람이 청구율을 이은 뒤에는 정산본 표기 그대로 */
  const stdText = ({ calc: c, data: d }) => c.std ? c.std.map((x, i) => x != null ? esc(x) : c.rate_name ? esc([d.order_type, d.status][i]) : '<span class="tag o">미등록</span>').join(' · ') : '';

  const typeOf = r => [r.data.order_type, r.data.status].filter(Boolean).join(' · ');
  const finding = () => Object.keys(NOFIND).some(k => k !== 'in' && find[k]);
  function matches(r) {
    const d = r.data, text = find.q && findText(d, find.in);
    return (!find.q || findWords(find.q).every(w => text.includes(w))) && (!find.d1 || (d.date || '') >= find.d1) && (!find.d2 || (d.date && d.date <= find.d2)) && (!find.type || typeOf(r) === find.type);
  }
  function findBar(rows) {
    const types = [...new Set(s.rows.map(typeOf).filter(Boolean))].sort();
    return `<form class="ps-find" data-find role="search">
        <select class="inp" name="in" aria-label="찾을 칸">${Object.entries(FIND).map(([k, l]) => `<option value="${k}"${find.in === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <input class="inp" name="q" type="search" maxlength="100" value="${esc(find.q)}" placeholder="고객명, 품목명, 주문번호" aria-label="검색어">
        <span class="ps-dates"><input class="inp" type="date" name="d1" value="${find.d1}" aria-label="시작 일자"> ~ <input class="inp" type="date" name="d2" value="${find.d2}" aria-label="끝 일자"></span>
        ${types.length > 1 ? `<select class="inp" name="type" aria-label="주문유형·상태"><option value="">모든 주문유형·상태</option>${types.map(t => `<option${find.type === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>` : ''}
        <button class="btn primary">검색</button>${finding() ? `<button type="button" class="btn" data-reset>초기화</button><span class="sub">검색 결과 ${won(countOrders(rows))}건 · 정산 금액 ${won(rows.reduce((a, r) => a + (r.calc.settled || 0), 0))}원</span>` : ''}
      </form>`;
  }
  const filtered = () => s.rows.filter(r => matches(r) && (view === 'all' || (view === 'open' ? r.calc.settled == null : r.resolve)) && (!issue || r.calc.issues.includes(issue)) && (!only || (only.kind === 'rate' ? r.section === 'install' && rateKey(r) === only.k : itemKey(r) === only.k)));
  function rowsCard(edit) {
    const many = new Set(s.rows.map(r => r.customer)).size > 1, m = s.summary;
    if (s.status === 'confirmed' && view === 'open') view = 'all';
    if (issue && !m.issues[issue]) issue = '';
    const rows = filtered(), handled = countOrders(s.rows.filter(r => r.resolve));
    return `<section class="card"><div style="padding:14px 16px;border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;gap:10px;align-items:center">
        <div class="seg" aria-label="주문 보기">${[['open', '확인할 주문', m.pending_orders], ['done', '처리한 주문', handled], ['all', '전체', m.orders]].map(([k, l, c]) => `<button type="button" data-view="${k}" aria-pressed="${view === k}">${l} ${won(c)}건</button>`).join('')}</div>
        <select class="inp" data-issue aria-label="확인 내용" style="width:auto"><option value="">모든 확인 내용</option>${Object.keys(m.issues).map(k => `<option value="${k}"${issue === k ? ' selected' : ''}>${ISSUES[k][0]} ${withIssue(k)}건</option>`).join('')}</select>
        ${only ? `<button type="button" class="btn sm" data-clear title="모든 주문 보기">${esc(only.k.split('\n').pop() || '(빈칸)')} ✕</button>` : ''}
        ${edit ? `<div style="margin-left:auto;display:flex;gap:6px;align-items:center;flex-wrap:wrap"><span class="sub" data-picked></span>${Object.entries(RESOLVE).map(([k, l]) => `<button type="button" class="btn sm" data-bulk="${k}">${l}</button>`).join('')}${s.rows.some(r => r.section === 'storage') ? '<button type="button" class="btn sm" data-center-bulk>센터 선택</button>' : ''}<button type="button" class="btn sm" data-bulk="">처리 취소</button></div>` : ''}
      </div>${findBar(rows)}<div class="scroll-x">${rows.length ? `<table class="t ps ps-rows"><thead><tr>${edit ? '<th><input type="checkbox" data-all aria-label="보이는 주문 모두 고르기"></th>' : ''}<th>순번</th><th>일자</th>${many ? '<th>고객사</th>' : ''}<th>고객명</th><th>품목명</th><th class="r">수량</th><th>주문번호</th><th>품목 단가</th><th>청구율</th><th class="r">협력사 청구</th><th class="r">계약 금액</th><th class="r">차이</th><th>확인 내용</th><th>처리</th></tr></thead><tbody>${rows.slice(0, shown).map(r => rowHtml(r, edit, many)).join('')}</tbody></table>
        ${rows.length > shown ? `<div style="padding:14px;text-align:center"><button type="button" class="btn" data-more>${won(rows.length - shown)}개 더 보기</button></div>` : ''}`
        : `<div class="empty">${view === 'open' && !issue && !only && !finding() ? '확인할 주문이 없습니다. 모든 주문이 계약과 맞거나 처리됐습니다.' : '조건에 맞는 주문이 없습니다.'}</div>`}</div></section>`;
  }
  function rowHtml(r, edit, many) {
    const d = r.data, c = r.calc, trip = r.section === 'transport';
    // 품목명 칸: 설치·택배는 품목, 운송은 구간, 나머지는 품목·구분과 규격 (12-22 사용자: 고객명·품목명·수량·주문번호를 나눔)
    const name = trip ? [d.from, d.to].filter(Boolean).join(' → ') : ['install', 'parcel'].includes(r.section) ? d.item || d.type : [d.item, d.kind].filter(Boolean).join(' · ') || s.sections[r.section];
    const more = (trip ? [d.ton, d.note] : ['install', 'parcel'].includes(r.section) ? [] : [d.load, d.size, d.note]).filter(Boolean).join(' · ');
    const qty = d.stock != null ? `<span class="stack"><span>${won(d.stock)}</span><span class="sub">재고${c.pallet?.plt != null && c.qty_unit !== '개' ? ` · ${dec(c.pallet.plt)}파렛트` : ''}</span></span>` : d.qty != null ? won(d.qty) : ['install', 'parcel', 'handling'].includes(r.section) ? '1' : '—';
    const extras = c.extras?.map(e => `${esc(e.name)} ${won(e.claim)}${e.found ? '' : ' (계약에 없음)'}`).join(', ');
    const linkBtn = (kind, src, sec) => edit && src && (s.choices[`${r.customer}|${sec}`] || []).length ? ` <button type="button" class="ct-link" data-relink="${r.id}" data-kind="${kind}">연결</button>` : '';
    const versus = (mine, theirs, f, off) => mine == null && theirs == null ? '' : `<span class="ps-vs"><span>계약 <b>${mine == null ? '모름' : f(mine)}</b></span>${theirs == null ? '' : ` <span>청구 <b${off ? ' class="off"' : ''}>${f(theirs)}</b></span>`}</span>`;
    return `<tr${picked.has(r.id) ? ' class="sel"' : ''}>${edit ? `<td><input type="checkbox" data-pick="${r.id}" aria-label="순번 ${r.no}"${picked.has(r.id) ? ' checked' : ''}></td>` : ''}<td>${r.no}</td><td>${esc(d.date?.slice(5) || '—')}</td>${many ? `<td>${esc(r.customer)}</td>` : ''}
      <td>${esc(d.recipient || '—')}</td>
      <td class="wrap" style="min-width:130px"><span class="stack"><span>${esc(name || '—')}</span>${more ? `<span class="sub">${esc(more)}</span>` : ''}${extras ? `<span class="sub">${extras}</span>` : ''}</span></td>
      <td class="r">${qty}</td><td>${esc(d.order_no || '—')}</td>
      <td class="wrap" style="min-width:104px"><span class="stack"><span>${esc(shortName(c.grade) || '—')}${linkBtn('item', r.src, r.section)}</span>${r.section === 'install' ? `<span class="sub">${edit ? `<select class="ps-region" data-region="${r.id}" aria-label="권역"><option value="">${d.region ? '주소대로' : REGIONS[c.region] || '권역 없음'}</option>${Object.entries(REGIONS).filter(([k]) => d.region === k || k !== c.region).map(([k, l]) => `<option value="${k}"${d.region === k ? ' selected' : ''}>${l}</option>`).join('')}</select>` : REGIONS[c.region] || ''}</span>` : ''}${versus(c.unit, c.claim_unit, won, c.issues.includes('unit'))}${r.section === 'storage' && (edit || d.center) ? `<span>${centerPick(r, edit)}</span>` : ''}${r.section === 'storage' && c.claim == null && c.grade ? (d.stock != null ? `<span class="sub">청구 수량 ${c.qty == null ? '미입력' : `${dec(c.qty)}${esc(c.qty_unit || '')}`}</span><span class="sub">${typedQty(r) ? '적재 기준으로 계산한 값이 아님' : palletText(r)}</span>${edit ? '<button type="button" class="ct-link" data-go="pallet" style="align-self:flex-start">적재 기준 적기</button>' : ''}` : edit ? `<label class="sub">청구 수량${c.qty_unit ? `(${esc(c.qty_unit)})` : ''} <input class="inp sm" data-qty="${r.id}" inputmode="decimal" value="${d.qty ?? ''}" placeholder="${c.qty ?? '자동'}" style="display:inline-block;width:76px"></label>` : `<span class="sub">청구 수량 ${won(c.qty)}${esc(c.qty_unit || '')}</span>`) : ''}</span></td>
      <td class="wrap" style="min-width:104px">${r.section === 'install' ? `<span class="stack"><span>${esc(c.rate_name || (c.rate === 1 ? '기본' : '—'))}${linkBtn('delivery', r.delivery_src, 'delivery')}</span><span class="sub">${stdText(r)}</span>${versus(c.rate, c.claim_rate, pct, c.issues.includes('ratio'))}</span>` : '<span class="sub">—</span>'}</td>
      <td class="r">${c.claim == null ? '<span class="sub">금액 없음</span>' : won(c.claim)}</td><td class="r">${c.expected == null ? '<span class="sub">모름</span>' : won(c.expected)}</td><td class="r">${c.diff == null ? '—' : Math.abs(c.diff) >= 1 ? `<b style="color:var(--orange)">${c.diff > 0 ? '+' : ''}${won(c.diff)}</b>` : '0'}</td>
      <td class="wrap" style="min-width:84px">${c.issues.length ? c.issues.map(i => `<span class="tag o" title="${esc(ISSUES[i][1])}">${ISSUES[i][0]}</span>`).join(' ') + (c.dup ? `<div class="sub">${esc(c.dup)}</div>` : '') + whyText(c) : `<span class="pill green">${c.claim == null ? '계약 단가 적용' : '맞음'}</span>`}</td>
      <td>${r.resolve ? `<span class="stack"><span class="pill navy">${RESOLVE[r.resolve]}</span><span class="sub">${won(c.settled)}원</span></span>` : c.settled == null ? '<span class="sub">처리 전</span>' : ''}${edit && (r.resolve || r.note || c.issues.length) ? `<input class="inp sm" data-note="${r.id}" maxlength="300" placeholder="메모" aria-label="순번 ${r.no} 메모" value="${esc(r.note || '')}" style="display:block;margin-top:6px;width:110px">` : r.note ? `<div class="sub">${esc(r.note)}</div>` : ''}</td></tr>`;
  }

  /** 계약사 → 1차 → … → 이 협력사 순서로 받는 금액과 손익 */
  function profitCard() {
    const list = s.summary.profit.filter(p => p.names.length);
    if (!list.length) return '';
    return `<section class="card"><div class="card-h"><h2>단계별 손익</h2><span class="sub">받는 금액 − 다음 단계에 주는 금액. 마지막 단계는 정산 금액입니다</span></div><div class="scroll-x"><table class="t"><thead><tr><th>고객사</th><th>항목</th><th class="r">주문건수</th><th>단계별 금액과 손익</th></tr></thead><tbody>
      ${list.map(p => `<tr><td><b>${esc(p.customer)}</b></td><td>${esc(s.sections[p.section])}</td><td class="r">${won(p.orders)}건${p.unknown ? `<div class="sub o">단가 없는 ${won(p.unknown_orders)}건 제외</div>` : ''}</td><td><div class="ps-chain">${p.names.map((n, i) => {
        const v = p.amounts[i], next = p.amounts[i + 1], gain = next == null ? null : v - next;
        return `<div><span class="sub">${i ? '' : '계약사 '}${esc(n)}</span><b>${won(Math.round(v))}</b><small${gain < 0 ? ' class="neg"' : ''}>${gain == null ? '지급액' : `손익 ${won(Math.round(gain))}${v ? ` (${(gain / v * 100).toFixed(1)}%)` : ''}`}</small></div>`;
      }).join('<i aria-hidden="true">→</i>')}</div></td></tr>`).join('')}</tbody></table></div></section>`;
  }

  function bind() {
    const each = (q, f) => page.querySelectorAll(q).forEach(f), put = b => act(() => api(`/partner-settlements/${id}/rows`, { method: 'PUT', body: b }));
    const count = () => { const el = page.querySelector('[data-picked]'); if (!el) return; el.textContent = picked.size ? `${won(countOrders(s.rows.filter(r => picked.has(r.id))))}건 선택` : '주문을 골라 처리하세요'; each('[data-bulk]', b => { b.disabled = !picked.size; }); };
    each('[data-tab]', b => { b.onclick = () => { tab = b.dataset.tab; draw(); }; });
    each('[data-go]', b => { b.onclick = () => { tab = b.dataset.go; view = 'open'; issue = ''; only = null; find = { ...NOFIND }; shown = PAGE; picked.clear(); draw(); page.querySelector('[data-tab]').scrollIntoView({ block: 'start', behavior: 'smooth' }); }; });
    each('[data-only]', b => { b.onclick = () => { only = { kind: tab, k: b.dataset.only }; tab = 'rows'; view = 'all'; issue = ''; find = { ...NOFIND }; shown = PAGE; picked.clear(); draw(); }; });
    each('[data-clear]', b => { b.onclick = () => { only = null; picked.clear(); draw(); }; });
    each('[data-view]', b => { b.onclick = () => { view = b.dataset.view; shown = PAGE; picked.clear(); draw(); }; });
    each('[data-issue]', el => { el.onchange = () => { issue = el.value; shown = PAGE; picked.clear(); draw(); }; });
    each('[data-find]', f => {
      f.onsubmit = e => { e.preventDefault(); const v = k => f.elements[k]?.value.trim() || ''; find = { in: v('in'), q: v('q'), d1: v('d1'), d2: v('d2'), type: v('type') }; if (finding()) view = 'all'; shown = PAGE; picked.clear(); draw(); };
      f.querySelector('[data-reset]')?.addEventListener('click', () => { find = { ...NOFIND }; shown = PAGE; picked.clear(); draw(); });
    });
    each('[data-more]', b => { b.onclick = () => { shown += PAGE; draw(); }; });
    each('[data-pick]', c => { c.onchange = () => { c.checked ? picked.add(Number(c.dataset.pick)) : picked.delete(Number(c.dataset.pick)); c.closest('tr').classList.toggle('sel', c.checked); count(); }; });
    each('[data-all]', a => { a.onchange = () => each('[data-pick]', c => { if (c.checked !== a.checked) { c.checked = a.checked; c.onchange(); } }); });
    each('[data-bulk]', b => { b.onclick = async () => { if (await put({ ids: [...picked], resolve: b.dataset.bulk })) { picked.clear(); draw(); } }; });
    each('[data-region]', el => { el.onchange = () => put({ ids: [Number(el.dataset.region)], region: el.value }); });
    // 칸을 떠날 때 저장. 저장 뒤 표를 다시 그려도 적던 칸은 draw 가 그대로 돌려놓으므로, 처음 값과 다르면 저장
    each('[data-pallet]', el => {
      el.onkeydown = e => { if (e.key === 'Enter') el.blur(); };
      el.onblur = () => {
        if (drawing || el.value.trim() === el.defaultValue) return;
        const v = k => page.querySelector(`[data-pallet="${el.dataset.pallet}"][data-k="${k}"]`).value.trim();
        savePallet([s.rows.find(r => r.id === Number(el.dataset.pallet))], { per_plt: v('per_plt'), area: v('area') });
      };
    });
    page.querySelector('[data-area-go]')?.addEventListener('click', () => { const v = page.querySelector('[data-area-all]').value.trim(); if (!v) { toast('파렛트당 평수를 적어 주세요.', true); return; } savePallet(target(), { area: v }); });
    /** 적은 글자를 등록된 센터 이름으로. 하나로 정할 수 없으면 알려 주고 null */
    const centerOf = text => {
      const hit = onePlace(s.centers, text);
      if (!hit) toast(text.trim() ? `"${text.trim()}"에 맞는 센터를 하나로 정할 수 없습니다. 목록에서 선택해 주세요.` : '센터명을 적고 목록에서 선택해 주세요.', true);
      return hit?.name || null;
    };
    each('[data-center]', el => {
      bindSuggest(el, s.centers, true);
      el.onfocus = () => el.select();
      el.onchange = () => {
        if (drawing || !el.isConnected) return;
        const name = el.value.trim() ? centerOf(el.value) : '';
        if (name == null || name === el.defaultValue) { el.value = el.defaultValue; return; }
        put({ ids: [Number(el.dataset.center)], center: name });
      };
      el.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing && !e.defaultPrevented) el.blur(); };
    });
    const target = () => palletRows().filter(r => !palPicked.size || palPicked.has(r.id));
    const palCount = () => {
      each('[data-apply]', b => { b.textContent = palPicked.size ? `선택한 ${palPicked.size}개 품목에 적용` : '모든 품목에 적용'; });
      const all = page.querySelector('[data-pal-all]'), n = palletRows().length;
      if (all) { all.checked = palPicked.size === n; all.indeterminate = palPicked.size > 0 && palPicked.size < n; }
    };
    each('[data-pal]', c => { c.onchange = () => { c.checked ? palPicked.add(Number(c.dataset.pal)) : palPicked.delete(Number(c.dataset.pal)); c.closest('tr').classList.toggle('sel', c.checked); palCount(); }; });
    each('[data-pal-all]', a => { a.onchange = () => { const on = a.checked; each('[data-pal]', c => { if (c.checked !== on) { c.checked = on; c.onchange(); } }); }; });
    palCount();
    const centerAll = page.querySelector('[data-center-all]');
    if (centerAll) bindSuggest(centerAll, s.centers, true);
    each('[data-center-bulk]', b => { b.onclick = () => {
      const ids = s.rows.filter(r => picked.has(r.id) && r.section === 'storage').map(r => r.id);
      if (!ids.length) { toast('센터를 정할 보관비 주문을 먼저 체크해 주세요.', true); return; }
      const m = modal('센터 일괄 선택', `<label class="field">보관비 ${won(ids.length)}개 품목의 센터<input class="inp" data-k placeholder="센터명 입력" autocomplete="off" maxlength="200"></label>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>적용</button>' });
      const box = m.el.querySelector('[data-k]');
      bindSuggest(box, s.centers, true);
      m.el.querySelector('[data-ok]').onclick = async () => { const name = centerOf(box.value); if (name && await put({ ids, center: name })) m.close(); };
    }; });
    page.querySelector('[data-center-go]')?.addEventListener('click', () => { const name = centerOf(centerAll.value); if (name) put({ ids: target().map(r => r.id), center: name }); });
    each('[data-qty-clear]', b => { b.onclick = () => put({ ids: [Number(b.dataset.qtyClear)], qty: '' }); });
    each('[data-qty]', el => { el.onchange = () => put({ ids: [Number(el.dataset.qty)], qty: el.value.trim() }); });
    each('[data-note]', el => { el.onchange = () => put({ ids: [Number(el.dataset.note)], note: el.value }); });
    each('[data-relink]', b => { b.onclick = () => relink(s.rows.find(r => r.id === Number(b.dataset.relink)), b.dataset.kind); });
    each('[data-link]', el => { el.onchange = () => { const [kind, customer, section, src] = JSON.parse(el.dataset.link); act(() => api(`/partner-settlements/${id}/map`, { method: 'POST', body: { kind, customer, section, src, target: el.value } })); }; });
    count();
    actions.querySelector('[data-xlsx]').onclick = () => exportDiff();
    actions.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!confirm('이 정산본을 삭제할까요? 처리한 내용도 함께 지워지며 되돌릴 수 없습니다. 원본 파일은 다시 올릴 수 있습니다.')) return;
      try { await api(`/partner-settlements/${id}`, { method: 'DELETE' }); toast('삭제했습니다.'); location.hash = '#/partner-settlements'; } catch (e) { fail(e); }
    });
    for (const el of [actions.querySelector('[data-confirm]'), page.querySelector('[data-confirm]')]) el?.addEventListener('click', e => {
      const on = e.currentTarget.dataset.confirm === '1', gap = s.sheet_supply == null ? 0 : s.sheet_supply - s.summary.claim_total.supply;
      const text = on ? `${Math.abs(gap) > 1 ? `거래명세표와 주문 합계가 ${won(gap)}원 다릅니다.\n` : ''}공급가 ${won(s.summary.settled_total.supply)}원으로 확정할까요? 확정하면 나중에 계약 단가가 바뀌어도 이 금액은 그대로입니다.` : '확정을 해제할까요? 지금 계약 단가로 다시 비교합니다.';
      if (confirm(text)) act(() => api(`/partner-settlements/${id}/confirm`, { method: 'POST', body: { confirmed: on, version: s.version } })).then(ok => ok && toast(on ? '확정했습니다.' : '확정을 해제했습니다.'));
    });
  }

  /** 자동으로 찾은 단가나 청구율이 틀렸을 때 바꾸기. 둘은 따로 이음. 같은 표기의 다른 줄에도 함께 적용 */
  function relink(r, kind) {
    const rate = kind === 'delivery', section = rate ? 'delivery' : r.section, src = rate ? r.delivery_src : r.src, now = (rate ? r.calc.rate_name : r.calc.grade) || '';
    const m = modal(rate ? '청구율 연결' : '품목 단가 연결', `<div class="grid" style="grid-template-columns:1fr"><label class="field">${esc(src)}<select class="inp" data-k>${gradeOptions(s.choices[`${r.customer}|${section}`] || [], now, '자동으로 찾기')}</select></label>
      <span class="sub">같은 표기의 모든 주문과 다음 달 정산본에도 적용됩니다.</span></div>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    m.el.querySelector('[data-ok]').onclick = async () => {
      const target = m.el.querySelector('[data-k]').value;
      if (target === now || await act(() => api(`/partner-settlements/${id}/map`, { method: 'POST', body: { kind, customer: r.customer, section, src, target } }))) m.close();
    };
  }

  /** 협력사에 보낼 오차 내역. 위 단계 단가·손익은 넣지 않음 */
  function exportDiff() {
    const rows = s.rows.filter(r => r.calc.issues.length || r.resolve);
    if (!rows.length) { toast('오차가 있는 주문이 없습니다.'); return; }
    const h = v => ({ v, s: 'head' }), t = v => ({ v: v ?? '', s: 'cell' }), n = v => ({ v: v ?? '', s: 'num' });
    const out = [[{ v: `${s.partner_name} ${ymText(s.ym)} 정산 확인 내역`, s: 'bold' }], [], ['순번', '항목', '일자', '고객사', '주문번호', '품목·구간', '청구 단가', '계약 단가', '청구한 청구율', '계약 청구율', '청구 금액', '계약 금액', '차이', '확인 내용', '처리', '정산 금액', '메모'].map(h),
      ...rows.map(r => { const d = r.data, c = r.calc; return [n(r.no), t(s.sections[r.section]), t(d.date), t(r.customer), t(d.order_no), t(r.src), n(c.claim_unit), n(c.unit), t(pct(c.claim_rate)), t(r.section === 'install' ? pct(c.rate) : ''), n(c.claim), n(c.expected), n(c.diff), t(c.issues.map(i => ISSUES[i][0]).join(', ')), t(RESOLVE[r.resolve]), n(c.settled), t(r.note)]; })];
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(makeStyledXlsx(out, { sheet: '정산 확인', widths: [6, 14, 12, 14, 20, 40, 12, 12, 13, 12, 12, 12, 12, 24, 12, 12, 24], landscape: true })), download: `${s.partner_name}_${s.ym}_정산확인.xlsx` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  await load();
}
