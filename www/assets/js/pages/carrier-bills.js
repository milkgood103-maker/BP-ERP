// 정산관리 > 청구데이터 (12-22 사용자): 여러 고객사가 섞인 롯데택배·수송 정산서를 올려 고객사별로 나눠 둠
// 고객사에 청구한 정산서(매출)와 협력사가 보낸 정산서(매입)를 나눠 모으고, 같은 운행끼리 이어 손익을 봄 (12-22 사용자)
// 고객사 정산과는 따로 보관하고, 나중에 고객사 정산에서 배차번호·운송장번호·주문번호·상차일로 찾아 맞춤. 금액이 모두 매입이라 contract.cost 권한도 필요
import { api, can, esc, fail, icon, modal, pad, toast, won } from '../core.js';
import { colName, download, readBook } from '../xlsx.js';
import { KEEP_NOTE, bindOriginal, keep, originalSlot, watchOriginal } from '../original-keep.js';
import { spent } from '../photo-box.js';
import * as C from '../carrier-import.js';
import { combo } from '../combo.js';
import { payName, plain, settleMonth } from '../settle-import.js';

const HANJIN_URL = 'https://focus.hanjin.com/login'; // 한진택배 (12-23 사용자). 링크만이고 자료는 주고받지 않음
const OWN = '당사 부담 (고객사 청구 안 함)';
const month = back => { const x = new Date(); x.setDate(1); x.setMonth(x.getMonth() - back); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; };
const DISPATCH = { ok: ['green', '배차와 맞음'], missing: ['orange', '없는 배차번호'], cancelled: ['orange', '취소된 배차'], carrier: ['orange', '배차의 협력사와 다름'], customer: ['orange', '배차의 고객사와 다름'], blank: ['orange', '배차에 금액 없음'], diff: ['orange', '금액 다름'] };
const ymText = v => `${v.slice(0, 4)}년 ${Number(v.slice(5))}월`;
const errText = e => Object.values(e.fields || {}).join(' ') || e.message;
const link = (href, text, cls = '') => `<a class="btn ${cls}" href="${href}" style="text-decoration:none${cls ? ';color:#fff' : ''}">${text}</a>`;
// 택배 정산서는 택배비와 반품비로 나눠 보임 (12-22 사용자). x = { kind, supply, cnt, ret, ret_cnt }
const PARTS = { parcel: '택배비', return: '반품비', transport: '운송비' };
const partOf = (x, k) => k === 'return' ? { supply: x.ret, cnt: x.ret_cnt } : x.kind !== k ? { supply: 0, cnt: 0 } : k === 'parcel' ? { supply: x.supply - x.ret, cnt: x.cnt - x.ret_cnt } : { supply: x.supply, cnt: x.cnt };
const partCell = p => `<td class="r">${p.cnt ? `<span class="stack" style="align-items:flex-end"><span>${won(p.supply)}</span><span class="sub">${won(p.cnt)}건</span></span>` : '<span class="sub">—</span>'}</td>`;
let ym = '', tab = 'bills';

export async function render(page, actions, rest) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">청구데이터를 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  if (rest[0] === 'new' && can('settle.edit')) return upload(page, actions);
  if (rest[0] === 'match') return matchTrips(page, actions, rest[1]);
  if (Number(rest[0])) return detail(page, actions, Number(rest[0]));
  return list(page, actions);
}

/* ---------- 목록: 정산서별 · 고객사별 ---------- */
async function list(page, actions) {
  ym ||= settleMonth();
  let r = await api('/carrier-bills', { query: { ym } });
  const months = [...new Set([ym, month(0), month(1), ...r.months])].sort().reverse();
  actions.innerHTML = `<select class="inp" data-ym aria-label="정산월" style="width:auto">${months.map(m => `<option value="${m}"${m === ym ? ' selected' : ''}>${ymText(m)}</option>`).join('')}</select>
    ${link('#/carrier-bills/match', '운송비 배차와 맞추기')}
    <a class="btn" href="${HANJIN_URL}" target="_blank" rel="noopener noreferrer" title="한진택배 사이트를 새 탭으로 엽니다" style="text-decoration:none">한진택배</a>
    ${can('settle.edit') ? link('#/carrier-bills/new', `${icon.plus}청구데이터 올리기`, 'primary') : ''}`;
  actions.querySelector('[data-ym]').onchange = async e => { ym = e.target.value; try { r = await api('/carrier-bills', { query: { ym } }); draw(); } catch (err) { fail(err); } };

  const sees = side => r.sides.includes(side); // 매출·매입 금액 권한
  function draw() {
    if (!r.items.length) {
      page.innerHTML = `<section class="card"><div class="empty">${ymText(r.ym)}에 올린 청구데이터가 없습니다.${can('settle.edit') ? ' 위 [청구데이터 올리기]를 눌러 시작하세요.' : ''}</div></section>`;
      return;
    }
    const sum = (f, side, kind) => r.items.filter(b => (!side || b.side === side) && (!kind || b.kind === kind)).reduce((a, b) => a + f(b), 0), none = sum(b => b.unlinked), both = split().filter(x => x.both.length), margin = both.reduce((a, x) => a + x.margin, 0);
    const kpi = (l, v, unit, sub, cls = '') => `<div class="kpi ${cls}"><span class="l">${l}</span><span class="v">${won(v)}<small> ${unit}</small></span><span class="sub">${sub}</span></div>`;
    page.innerHTML = `<section class="kpis" aria-label="정산서 요약">
        ${!sees('sell') ? '' : kpi('매출 (고객사 정산서)', sum(b => b.supply, 'sell'), '원', `${won(sum(b => b.cnt, 'sell'))}건 · 부가세 제외`)}
        ${!sees('buy') ? '' : kpi('매입 (협력사 정산서)', sum(b => b.supply, 'buy'), '원', Object.entries(PARTS).map(([k, l]) => `${l} ${won(sum(b => partOf(b, k).supply, 'buy'))}`).join(' · '))}
        ${kpi('고객사 미지정', none, '건', none ? '정산서를 열어 고객사를 이어 주세요' : '모두 이었습니다', none ? 'warn' : '')}
        ${!sees('sell') || !sees('buy') ? '' : kpi('매출 − 매입', margin, '원', both.length ? `매출과 매입이 모두 있는 고객사 ${won(both.length)}곳` : '매출과 매입이 모두 있는 고객사가 아직 없습니다', 'dark')}
      </section>
      <div class="seg" role="group" aria-label="보기" style="align-self:flex-start">${[['bills', '정산서별'], ['customers', '고객사별']].map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div>
      <div data-tabbody class="stack-cards">${tab === 'bills' ? billsTable() : splitTable()}</div>`;
    page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { tab = b.dataset.tab; draw(); }; });
    page.querySelectorAll('tr[data-id]').forEach(tr => {
      tr.onclick = () => { location.hash = `#/carrier-bills/${tr.dataset.id}`; };
      tr.onkeydown = e => { if (e.key === 'Enter' && e.target === tr) tr.onclick(); };
    });
    page.querySelectorAll('[data-del]').forEach(b => { b.onclick = e => { e.stopPropagation(); remove(r.items.find(x => x.id === Number(b.dataset.del)), async () => { r = await api('/carrier-bills', { query: { ym } }); draw(); }); }; });
    page.querySelectorAll('tr[data-pick]').forEach(tr => {
      tr.onclick = () => showCustomer(JSON.parse(tr.dataset.pick));
      tr.onkeydown = e => { if (e.key === 'Enter') tr.onclick(); };
    });
  }
  const billsTable = () => `<section class="card"><div class="scroll-x"><table class="t"><thead><tr><th>순번</th><th>업체</th><th>구분</th><th class="r">건수</th>${Object.values(PARTS).map(l => `<th class="r">${l}</th>`).join('')}<th class="r">공급가 합계</th><th class="r">고객사</th><th>상태</th><th>올린 직원</th>${can('settle.edit') ? '<th></th>' : ''}</tr></thead><tbody>
    ${r.items.map((b, i) => `<tr class="click" data-id="${b.id}" tabindex="0"><td>${i + 1}</td><td><span class="stack"><b>${esc(b.carrier)}</b><span class="sub">${esc(b.file_name || '')}</span></span></td><td>${sidePill(b.side)} ${kindPill(b.kind)}</td><td class="r"><span class="stack" style="align-items:flex-end"><span>${won(b.cnt)}</span>${b.excluded ? `<span class="sub">뺀 줄 ${won(b.excluded)}</span>` : ''}</span></td>${Object.keys(PARTS).map(k => partCell(partOf(b, k))).join('')}<td class="r"><b>${won(b.supply)}</b></td><td class="r">${won(b.customers)}곳</td>
      <td>${linkPill(b)}</td><td><span class="stack"><span>${esc(b.created_name || '')}</span><span class="sub">${esc(b.created_at.slice(0, 10))}</span></span></td>${can('settle.edit') ? `<td><button type="button" class="btn sm" data-del="${b.id}">삭제</button></td>` : ''}</tr>`).join('')}</tbody></table></div></section>`;

  /** 고객사마다 매출·매입 합계 */
  function split() {
    const rows = new Map();
    for (const s of r.split) {
      const k = s.customer ?? (s.own ? '\u0001' : '\u0000');
      if (!rows.has(k)) rows.set(k, { name: s.customer, own: s.own, sell: 0, buy: 0, sellCnt: 0, buyCnt: 0, sellRet: 0, by: {}, kinds: { sell: {}, buy: {} } });
      const x = rows.get(k); x[s.side] += s.supply; x[`${s.side}Cnt`] += s.cnt; if (s.side === 'sell') x.sellRet += s.ret; x.kinds[s.side][s.kind] = (x.kinds[s.side][s.kind] || 0) + s.supply; if (s.side === 'buy') x.by[s.carrier + s.kind] = s;
    }
    // 손익은 매출과 매입이 모두 있는 구분(택배·수송)끼리만. 한쪽만 올린 구분을 넣으면 손익이 틀어짐
    for (const x of rows.values()) { const k = Object.keys(x.kinds.sell).filter(i => x.kinds.buy[i]); x.both = k.map(i => C.KINDS[i]); x.sold = k.reduce((a, i) => a + x.kinds.sell[i], 0); x.margin = x.sold - k.reduce((a, i) => a + x.kinds.buy[i], 0); }
    const rank = x => x.name ? 1 : x.own ? 2 : 0;
    return [...rows.values()].sort((a, b) => rank(a) - rank(b) || Math.max(b.sell, b.buy) - Math.max(a.sell, a.buy));
  }
  function splitTable() {
    const carriers = [...new Map(r.split.filter(s => s.side === 'buy').map(s => [s.carrier + s.kind, s])).values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.carrier.localeCompare(b.carrier))
      .flatMap(c => c.kind === 'parcel' ? ['parcel', 'return'].map(part => ({ ...c, part })) : [{ ...c, part: 'transport' }]);
    const money = (v, cnt) => v || cnt ? `<span class="stack" style="align-items:flex-end"><b>${won(v)}</b><span class="sub">${won(cnt)}건</span></span>` : '<span class="sub">—</span>';
    const margin = x => x.both.length ? `<span class="stack" style="align-items:flex-end"><b>${won(x.margin)}</b><span class="sub">${x.both.join('·')} ${x.sold ? (x.margin / x.sold * 100).toFixed(1) : 0}%</span></span>` : `<span class="sub">${x.sell ? '매입 없음' : '매출 없음'}</span>`;
    return `<section class="card"><div class="card-h"><h2>고객사별 매출·매입</h2><span class="sub">고객사를 누르면 운송장·운행 내역이 아래에 나옵니다. 매출 − 매입은 양쪽 정산서가 모두 있는 구분(택배·수송)만 계산합니다. 부가세 제외</span></div><div class="scroll-x"><table class="t"><thead><tr><th>고객사</th>${sees('sell') ? '<th class="r">매출</th>' : ''}${carriers.map(c => `<th class="r">${esc(c.carrier)}<br><span class="sub">${PARTS[c.part]}</span></th>`).join('')}${sees('buy') ? '<th class="r">매입 합계</th>' : ''}${sees('sell') && sees('buy') ? '<th class="r">매출 − 매입</th>' : ''}</tr></thead><tbody>
      ${split().map(x => `<tr class="click" tabindex="0" data-pick="${esc(JSON.stringify({ ...(x.name ? { customer: x.name } : { state: x.own ? 'own' : 'none' }), sides: ['sell', 'buy'].filter(k => x[`${k}Cnt`]) }))}"><td>${x.name ? `<b>${esc(x.name)}</b>` : x.own ? '<span class="pill">당사 부담</span>' : '<span class="pill orange">미지정</span>'}</td>${sees('sell') ? `<td class="r">${money(x.sell, x.sellCnt)}${x.sellRet ? `<div class="sub">그중 반품비 ${won(x.sellRet)}</div>` : ''}</td>` : ''}${carriers.map(c => { const s = x.by[c.carrier + c.kind]; return partCell(s ? partOf(s, c.part) : { cnt: 0 }); }).join('')}${sees('buy') ? `<td class="r">${money(x.buy, x.buyCnt)}</td>` : ''}${sees('sell') && sees('buy') ? `<td class="r">${margin(x)}</td>` : ''}</tr>`).join('')}</tbody></table></div></section><div data-pairs class="stack-cards"></div><div data-rows class="stack-cards"></div>`;
  }
  function showCustomer({ sides, ...q }) {
    const box = page.querySelector('[data-rows]'), pairs = page.querySelector('[data-pairs]'), both = q.customer && sides.length > 1;
    pairs.innerHTML = '';
    if (both) pairsCard(pairs, { ym, customer: q.customer });
    rowsCard(box, { ym, ...q, side: sides[0] }, { title: q.customer || (q.state === 'own' ? '당사 부담' : '고객사 미지정'), carrier: true, sides });
    (both ? pairs : box).scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  draw();
}
const kindPill = k => `<span class="pill ${k === 'parcel' ? 'violet' : 'teal'}">${C.KINDS[k]}</span>`;
const sidePill = k => `<span class="pill ${k === 'sell' ? 'navy' : 'orange'}">${C.SIDES[k][0]}</span>`;
const linkPill = b => b.unlinked ? `<span class="pill orange">미지정 ${won(b.unlinked)}건</span>` : '<span class="pill green">고객사 모두 지정</span>';
async function remove(b, done) {
  if (!confirm(`${b.carrier} ${ymText(b.ym)} 정산서(${won(b.cnt + b.excluded)}줄)를 삭제할까요? 되돌릴 수 없고, 다시 쓰려면 파일을 다시 올려야 합니다.${b.original ? ' 보관한 원본 파일은 남습니다.' : ''}`)) return;
  try { await api(`/carrier-bills/${b.id}`, { method: 'DELETE' }); toast('삭제했습니다.'); await done(); } catch (e) { fail(e); }
}

/* ---------- 같은 운행끼리 이은 매출·매입 ---------- */
async function pairsCard(box, q) {
  let r;
  try { r = await api('/carrier-bills/pairs', { query: q }); } catch (e) { fail(e); return; }
  if (!box.isConnected) return;
  const part = (l, x) => x.cnt ? `<span class="pill orange">${l} ${won(x.cnt)}건 · ${won(x.supply)}원</span>` : '';
  box.innerHTML = `<section class="card"><div class="card-h"><h2>${esc(q.customer)} 운행별 손익</h2><span class="sub">배차번호, 운송장번호, 날짜·구간·톤수 순서로 같은 운행을 찾아 이었습니다</span></div>
    <div class="card-b" style="display:flex;flex-direction:row;gap:8px;flex-wrap:wrap;align-items:center;padding-bottom:12px"><span class="pill green">이은 운행 ${won(r.paired.cnt)}건 · 손익 ${won(r.paired.sell - r.paired.buy)}원</span>${part('매출만 있음', r.only_sell)}${part('매입만 있음', r.only_buy)}</div>
    <div class="scroll-x" style="max-height:480px;overflow:auto"><table class="t"><thead><tr><th>일자</th><th>운행</th><th>타입·톤수</th><th class="r">매출</th><th class="r">매입</th><th>협력사</th><th class="r">손익</th></tr></thead><tbody>
    ${r.rows.map(x => `<tr><td>${esc(x.date || '')}</td><td class="wrap" style="min-width:220px"><span class="stack"><span>${esc([x.from, x.via, x.to].filter(Boolean).join(' → ') || x.ref_no || '')}</span>${x.dispatch_no ? `<span class="sub">${esc(x.dispatch_no)}</span>` : ''}</span></td><td>${esc(x.size || '')}</td><td class="r">${x.sell ? won(x.sell.supply) : '<span class="pill orange">매출 없음</span>'}</td><td class="r">${x.buy ? won(x.buy.supply) : '<span class="pill orange">매입 없음</span>'}</td><td>${esc(x.buy?.carrier || '')}</td><td class="r">${x.sell && x.buy ? `<b>${won(x.sell.supply - x.buy.supply)}</b>` : ''}</td></tr>`).join('')}</tbody></table></div>
    ${r.total > r.rows.length ? `<div class="card-b"><span class="sub">${won(r.total)}건 가운데 ${won(r.rows.length)}건만 보입니다. 짝이 없는 운행을 먼저 보여 줍니다.</span></div>` : ''}</section>`;
}

/* ---------- 줄 표: 서버에서 100줄씩 ---------- */
/** opt: sides(매출·매입 가운데 있는 것), title, carrier(업체 열), edit(고른 줄 고치기), names(고객사 목록), changed(고친 뒤 할 일) */
function rowsCard(box, base, opt = {}) {
  const picked = new Set();
  const f = { q: '', page: 1, state: base.state || '', side: base.side, part: '' };
  let seq = 0, found = 0;
  box.innerHTML = `<section class="card"><div class="card-h"><h2>${esc(opt.title)}</h2><span class="sub" data-sum></span></div>
    <div class="card-b" style="display:flex;flex-direction:row;gap:8px;flex-wrap:wrap;align-items:center;padding-bottom:12px">
      ${opt.sides?.length > 1 ? `<select class="inp" data-side aria-label="매출·매입" style="width:auto">${opt.sides.map(k => `<option value="${k}">${C.SIDES[k][0]}</option>`).join('')}</select>` : ''}<input class="inp" type="search" data-q placeholder="운송장번호, 주문번호, 배차번호, 받는 분, 상하차지 찾기" aria-label="찾기" style="width:300px">
      ${opt.edit != null ? `<select class="inp" data-state aria-label="보기" style="width:auto"><option value="">정산에 넣은 줄</option><option value="none">고객사 미지정</option><option value="own">당사 부담</option><option value="excluded">뺀 줄</option>${opt.transport ? '<option value="dispatch">배차 확인 필요</option>' : ''}</select>` : ''}
      <select class="inp" data-part aria-label="택배비·반품비" style="width:auto" hidden><option value="">택배비와 반품비</option><option value="parcel">택배비만</option><option value="return">반품비만</option></select>
      <button type="button" class="btn" data-csv>${icon.down}엑셀로 받기</button><span style="flex:1"></span><span data-bulk style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"></span></div><div data-table></div></section>`;
  const $ = q => box.querySelector(q), query = () => ({ ...base, ...(f.side ? { side: f.side } : {}), state: f.state, part: f.part, q: f.q });
  let timer;
  $('[data-part]').onchange = e => { f.part = e.target.value; f.page = 1; picked.clear(); load(); };
  $('[data-q]').oninput = e => { clearTimeout(timer); timer = setTimeout(() => { f.q = e.target.value.trim(); f.page = 1; picked.clear(); load(); }, 300); };
  if ($('[data-state]')) $('[data-state]').onchange = e => { f.state = e.target.value; f.page = 1; picked.clear(); load(); };
  if ($('[data-side]')) $('[data-side]').onchange = e => { f.side = e.target.value; f.page = 1; load(); };
  $('[data-csv]').onclick = async e => {
    e.target.disabled = true;
    try { const res = await api('/carrier-bills/export', { query: query(), raw: true }); download(await res.blob(), `${opt.file || `${opt.title}_${base.ym}`}_택배수송정산.csv`); } catch (err) { fail(err); }
    e.target.disabled = false;
  };
  async function load() {
    const mine = ++seq;
    let r;
    try { r = await api('/carrier-bills/rows', { query: { ...query(), page: f.page } }); } catch (e) { fail(e); return; }
    if (mine !== seq || !box.isConnected) return;
    const last = Math.max(1, Math.ceil(r.total / r.size));
    if (f.page > last) { f.page = last; load(); return; }
    $('[data-sum]').textContent = `${f.side ? `${C.SIDES[f.side][0]} ` : ''}${won(r.total)}건 · ${opt.transport ? '청구합계' : '공급가'} ${won(r.supply)}원`;
    const parcel = r.rows.some(x => x.kind === 'parcel'), trans = r.rows.some(x => x.kind === 'transport'), nos = r.rows.some(x => x.dispatch), pays = r.rows.some(x => x.pay);
    const stages = [...new Set(r.rows.flatMap(x => Object.keys(x.prices || {}).map(Number)))].sort((a, b) => a - b); // 쓰지 않는 단계와 볼 수 없는 쪽은 열이 없음
    const side = $('.scroll-x')?.scrollLeft || 0;
    if (parcel) $('[data-part]').hidden = false;
    $('[data-table]').innerHTML = !r.rows.length ? '<div class="empty">해당하는 줄이 없습니다.</div>' : `<div class="scroll-x"><table class="t${trans ? ' tight' : ''}"><thead><tr>${opt.edit ? '<th><input type="checkbox" data-all aria-label="보이는 줄 모두 고르기"></th>' : ''}<th>일자</th>${opt.carrier ? '<th>업체</th>' : ''}<th>고객사</th>${trans ? '<th>청구처</th>' : ''}${parcel ? '<th>운송장번호</th><th>받는 분</th><th>품목</th>' : ''}${nos ? '<th>배차번호</th>' : ''}${trans ? '<th>상차지 → 하차지</th>' : ''}${parcel ? '<th class="r">세변합</th>' : ''}<th>${parcel && trans ? '운임타입·톤수' : parcel ? '운임타입' : '톤수'}</th>${pays ? '<th>청구율</th>' : ''}${trans ? `<th class="r">운송비</th><th class="r">추가비</th><th class="r">청구합계</th><th>사유</th>` : '<th class="r">공급가</th>'}<th>비고</th>${stages.map(k => `<th class="r">${k ? `${k}차 단가` : '고객사 단가'}</th>`).join('')}</tr></thead><tbody>
      ${r.rows.map(x => `<tr class="${picked.has(x.id) ? 'sel' : ''}">${opt.edit ? `<td><input type="checkbox" data-row="${x.id}"${picked.has(x.id) ? ' checked' : ''} aria-label="${x.no}번째 줄"></td>` : ''}<td>${esc(x.date || '')}</td>${opt.carrier ? `<td>${esc(x.carrier)}</td>` : ''}
        <td><span class="stack"><span>${x.customer ? esc(x.customer) : x.own ? '<span class="pill">당사 부담</span>' : '<span class="pill orange">미지정</span>'}</span>${x.raw && x.raw !== x.customer ? `<span class="sub">${esc(x.raw)}</span>` : ''}</span></td>
        ${trans ? `<td style="min-width:150px">${x.payer ? payerCell(x, opt.edit) : ''}</td>` : ''}${parcel ? `<td><span class="stack"><span>${esc(x.ref_no || '')} ${x.is_return ? '<span class="tag o">반품</span>' : ''}</span>${x.order_no ? `<span class="sub">${esc(x.order_no)}</span>` : ''}</span></td><td>${esc(x.recipient || '')}</td><td class="wrap" style="min-width:180px">${esc(x.item || '')}</td>` : ''}
        ${nos ? `<td>${x.dispatch ? dispatchCell(x) : ''}</td>` : ''}${trans ? `<td class="wrap" style="min-width:150px">${esc([x.from, x.via, x.to].filter(Boolean).join(' → '))}</td>` : ''}${parcel ? `<td class="r">${x.cm != null ? `${x.cm}cm` : ''}</td>` : ''}<td>${typeCell(x)}</td>${pays ? `<td>${payCell(x.pay)}</td>` : ''}${trans ? `<td class="r">${won(Math.round(x.supply - (x.extra || 0)))}</td><td class="r">${x.extra ? won(Math.round(x.extra)) : ''}</td><td class="r"><b>${won(Math.round(x.supply))}</b></td><td class="wrap" style="min-width:80px">${esc(x.reason || '')}</td>` : `<td class="r"><span class="stack" style="align-items:flex-end"><b>${won(Math.round(x.supply))}</b>${x.extra ? `<span class="sub">추가비 ${won(Math.round(x.extra))} 포함</span>` : ''}</span></td>`}<td class="wrap" style="min-width:${trans ? 110 : 140}px">${x.excluded ? `<span class="tag o">뺌</span> ${esc(x.excluded)} ` : ''}${esc(x.note || '')}</td>${stages.map(k => `<td class="r">${priceCell(x.prices?.[k], k)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
      ${last > 1 ? `<div style="display:flex;gap:10px;justify-content:center;align-items:center;padding:12px"><button type="button" class="btn sm" data-go="${f.page - 1}"${f.page === 1 ? ' disabled' : ''}>이전</button><span class="sub">${won(f.page)} / ${won(last)}쪽</span><button type="button" class="btn sm" data-go="${f.page + 1}"${f.page === last ? ' disabled' : ''}>다음</button></div>` : ''}`;
    if (side && $('.scroll-x')) $('.scroll-x').scrollLeft = side; // 고친 뒤에도 보던 자리 그대로
    box.querySelectorAll('[data-pay]').forEach(b => { b.onclick = () => editPayer(b, r.rows.find(x => x.id === Number(b.dataset.pay))); });
    box.querySelectorAll('[data-go]').forEach(b => { b.onclick = () => { f.page = Number(b.dataset.go); picked.clear(); load(); }; });
    const marks = [...box.querySelectorAll('[data-row]')], all = $('[data-all]');
    const sync = () => { marks.forEach(m => { m.checked = picked.has(Number(m.dataset.row)); m.closest('tr').classList.toggle('sel', m.checked); }); if (all) all.checked = marks.length > 0 && marks.every(m => m.checked); bulk(); };
    marks.forEach(m => { m.onchange = () => { picked[m.checked ? 'add' : 'delete'](Number(m.dataset.row)); sync(); }; });
    if (all) all.onchange = () => { marks.forEach(m => picked[all.checked ? 'add' : 'delete'](Number(m.dataset.row))); sync(); };
    found = r.total;
    if (opt.edit) sync();
  }
  /** 청구처 한 줄 고치기: 누르면 그 자리에서 이름을 적어 찾음 */
  function editPayer(button, x) {
    const cell = button.closest('td'), was = cell.innerHTML, p = x.payer;
    cell.innerHTML = payerSelect(opt.payers, p.own ? 'own' : p.name ? `c:${p.name}` : '', `aria-label="${x.no}번째 줄 청구처"`, p.from === 'hand');
    const sel = cell.querySelector('select'), before = sel.value;
    let busy = false;
    const back = () => { if (busy || !cell.isConnected) return; cell.innerHTML = was; cell.querySelector('[data-pay]').onclick = e => editPayer(e.currentTarget, x); };
    findCustomer(sel, opt.full, { placeholder: '청구처 이름', what: '거래처' });
    const text = cell.querySelector('[role=combobox]');
    sel.onchange = async () => {
      if (!sel.value || sel.value === before) { back(); return; }
      busy = true;
      try { await api(`/carrier-bills/${base.bill}/rows`, { method: 'PUT', body: { ids: [x.id], action: 'payer', ...pickedPayer(sel.value) } }); toast('청구처를 고쳤습니다.'); await load(); opt.changed?.(); } catch (e) { busy = false; back(); toast(errText(e), true); }
    };
    text.addEventListener('keydown', e => { if (e.key === 'Escape') setTimeout(back); });
    text.addEventListener('blur', () => setTimeout(back, 250));
    text.focus();
    text.select();
  }
  function bulk() {
    const el = $('[data-bulk]');
    if (!picked.size) {
      // 찾은 줄을 쪽마다 고르지 않고 한 번에 택배비·반품비로
      const every = !opt.transport && f.q && found;
      el.innerHTML = every ? `<b>찾은 ${won(found)}줄 모두</b><button type="button" class="btn" data-every="return">반품비로</button><button type="button" class="btn" data-every="parcel">택배비로</button>` : `<span class="sub">줄을 고르면 고객사${opt.transport ? '나 청구처' : ''}를 바꾸거나 뺄 수 있습니다${opt.transport ? '. 청구처는 표에서 이름을 눌러 한 줄씩 고칠 수도 있습니다' : '. 찾기를 하면 찾은 줄을 한 번에 반품비로 바꿀 수 있습니다'}</span>`;
      el.querySelectorAll('[data-every]').forEach(b => { b.onclick = async () => {
        if (!confirm(`"${f.q}"(으)로 찾은 ${won(found)}줄을 모두 ${PARTS[b.dataset.every]}로 바꿀까요?`)) return;
        b.disabled = true;
        try { await api(`/carrier-bills/${base.bill}/rows`, { method: 'PUT', query: query(), body: { action: b.dataset.every, every: found } }); toast('고쳤습니다.'); await load(); opt.changed?.(); } catch (e) { b.disabled = false; toast(errText(e), true); }
      }; });
      return;
    }
    el.innerHTML = `<b>${picked.size}줄</b>${customerSelect(opt.names, null, 0, 'data-to aria-label="바꿀 고객사"')}${opt.transport ? payerSelect(opt.payers, '', 'data-payto aria-label="바꿀 청구처"', true) : ''}${f.state === 'excluded' ? '<button type="button" class="btn" data-act="include">다시 넣기</button>' : '<button type="button" class="btn warn" data-act="exclude">정산에서 빼기</button>'}${opt.transport ? '' : '<button type="button" class="btn" data-act="return">반품비로</button><button type="button" class="btn" data-act="parcel">택배비로</button>'}`;
    const send = async body => {
      try { await api(`/carrier-bills/${base.bill}/rows`, { method: 'PUT', body: { ids: [...picked], ...body } }); picked.clear(); toast('고쳤습니다.'); await load(); opt.changed?.(); } catch (e) { toast(errText(e), true); }
    };
    findCustomer(el.querySelector('[data-to]'), opt.full, { placeholder: '고객사 이름을 적어 바꾸기' });
    el.querySelector('[data-to]').onchange = e => { if (e.target.value) send({ action: 'customer', ...pickedCustomer(e.target.value) }); };
    findCustomer(el.querySelector('[data-payto]'), opt.full, { placeholder: '청구처 이름을 적어 바꾸기', what: '거래처' });
    if (opt.transport) el.querySelector('[data-payto]').onchange = e => { if (e.target.value) send({ action: 'payer', ...pickedPayer(e.target.value) }); };
    el.querySelectorAll('[data-act]').forEach(b => { b.onclick = () => send({ action: b.dataset.act }); });
  }
  load();
  return load;
}
const dispatchCell = ({ dispatch_no: no, dispatch: m }) => `<span class="stack"><span>${m.id && can('transport.dispatch.view') ? `<a href="#/dispatch/${m.id}">${esc(no)}</a>` : esc(no)}</span><span><span class="pill ${DISPATCH[m.state][0]}">${DISPATCH[m.state][1]}</span></span>${m.state === 'diff' && m.due != null ? `<span class="sub">배차 ${won(Math.round(m.due))} · 청구 ${won(m.billed)}</span>` : ''}</span>`;
/** 지불조건과 청구율 (12-26 사용자: 한진·롯데 신용 100%, 착불 0%). 정하지 않은 값은 파일에 적힌 그대로 */
const payCell = p => !p ? '' : p.label ? `<span class="stack"><b>${esc(p.label)}</b><span class="sub">${p.rate * 100}%</span></span>` : `<span class="stack"><span class="pill orange">${esc(payName(p.raw))}</span><span class="sub">미정 · 100%</span></span>`;
/** 택배 운임타입 (12-24 사용자: 세변합과 나란히). 롯데는 크기로 정하고, 크기가 없으면 짐작하지 않음. 파일의 타입이 구간과 다르면 아래에 알림 */
const typeCell = x => {
  const p = x.ptype;
  if (!p) return x.kind === 'parcel' && x.cm != null && Number(x.size) === x.cm ? '' : esc(x.size || '');
  return !p.type ? '<span class="pill orange">타입 확인</span>' : `<span class="stack"><b>${esc(p.type)}</b>${p.by ? `<span class="sub">세변합 기준 ${esc(p.by)}</span>` : ''}</span>`;
};
/** 청구처 (12-24 사용자). 정한 청구처가 배차와 다르거나, 그 이름의 계약이 없어 다른 고객사로 정산하면 함께 알림 */
const PAYER_FROM = { hand: '직접 정함', file: '파일', dispatch: '배차', customer: '' };
const payerCell = ({ id, payer: p }, edit) => {
  const name = p.own ? '<span class="pill">당사 귀책</span>' : p.name ? esc(p.name) : '<span class="pill orange">미지정</span>';
  return `<span class="stack">${edit ? `<button type="button" class="cell-edit" data-pay="${id}" title="눌러서 청구처 고치기">${name}</button>` : `<span>${name}</span>`}${p.dispatch ? `<span class="sub o">배차는 ${esc(p.dispatch)}. 정산은 배차 기준</span>` : p.settle ? `<span class="sub">계약이 없어 ${esc(p.settle)}(으)로 정산</span>` : PAYER_FROM[p.from] ? `<span class="sub">${PAYER_FROM[p.from]}</span>` : ''}</span>`;
};
const payerSelect = (names, value, attr, reset) => { const list = value.startsWith('c:') && !names.includes(value.slice(2)) ? [...names, value.slice(2)] : names; return `<span style="display:inline-block;width:240px;max-width:100%"><select class="inp sm" ${attr}><option value=""></option>${reset ? '<option value="auto">처음으로 (파일·배차·고객사를 따름)</option>' : ''}<option value="own"${value === 'own' ? ' selected' : ''}>당사 귀책 (고객사 청구 안 함)</option>${list.map(n => `<option value="c:${esc(n)}"${`c:${n}` === value ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></span>`; };
const pickedPayer = v => v === 'auto' ? {} : v === 'own' ? { own: 1 } : { payer: v.slice(2) };
/** 단계별 단가. 정산서를 보낸(받는) 쪽의 단가가 파일의 운송비와 다르면 차이를 함께 보임 */
const PRICE_FROM = { dispatch: '배차', contract: '계약', rate: '수송 단가' };
const priceCell = (p, k) => !p ? '' : `<span class="stack" style="align-items:flex-end"><span${p.diff ? ' class="o-text"' : ''}>${p.price === null ? '<span class="sub">단가 없음</span>' : p.price === 'real' ? '실비' : won(Math.round(p.price))}</span>${p.diff ? `<span class="sub o">운송비가 ${won(Math.abs(p.diff))} ${p.diff > 0 ? '많음' : '적음'}</span>` : ''}<span class="sub">${esc([k ? p.name : '', PRICE_FROM[p.from]].filter(Boolean).join(' · '))}</span></span>`;
// select 값: "c:고객사 이름" 또는 "own"
const customerSelect = (names, name, own, attr) => `<span style="display:inline-block;width:240px;max-width:100%"><select class="inp sm" ${attr}><option value=""></option><option value="own"${own ? ' selected' : ''}>${OWN}</option>${(name && !names.includes(name) ? [...names, name] : names).map(n => `<option value="c:${esc(n)}"${n === name ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></span>`;
const pickedCustomer = v => v === 'own' ? { own: 1 } : { customer: v.slice(2) };
/** 고객사를 글자로 적어 찾기 (12-24 사용자). 약칭·상호명 모두 찾고, 목록에 없는 이름은 저장하지 않음 */
const findCustomer = (sel, full, { miss = () => {}, placeholder, what = '고객사' } = {}) => combo(sel, { placeholder, extra: o => full[o.value.slice(2)] || '', miss: t => { toast(`"${t}"은(는) 등록된 ${what}가 아닙니다. 거래처 관리에 먼저 등록해 주세요.`, true); miss(); } });

/* ---------- 운송비: 청구데이터 ↔ 수송 정산의 배차 (12-24 사용자) ---------- */
const TRIP = {
  pick: ['orange', '배차 고르기', '날짜나 구간이 비슷한 배차가 있어 같은 운행인지 정해야 합니다'],
  nodispatch: ['orange', '배차 없음', '청구는 받았지만 맞는 배차가 없습니다. 정산 검증에는 청구데이터로 들어갑니다'],
  notbilled: ['orange', '청구 없음', '배차는 있지만 이 업체의 청구데이터에 없습니다'],
  diff: ['orange', '금액 다름', '청구 금액이 수송 정산과 다릅니다'],
  carrier: ['orange', '협력사 다름', '배차의 협력사가 청구한 업체와 다릅니다'],
  customer: ['orange', '고객사 다름', '배차의 고객사가 정산서를 받는 고객사와 다릅니다'],
  blank: ['orange', '배차 운임 없음', '배차에 운임이 0원입니다'],
  cancelled: ['orange', '취소된 배차', '취소한 배차를 청구했습니다'],
  nofile: ['', '청구데이터 없음', '이 업체의 청구데이터를 이 달에 올리지 않았습니다'],
  ok: ['green', '맞음', '청구 금액이 수송 정산과 같습니다'],
};
const tripPlace = x => [x.from, x.via, x.to].filter(Boolean).join(' → ');
async function matchTrips(page, actions, month0) {
  if (/^20\d\d-\d\d$/.test(month0 || '')) ym = month0;
  ym ||= settleMonth();
  const edit = can('settle.edit'), f = { side: '', state: '', party: '', q: '' };
  let r;
  const months = [...new Set([ym, ...Array.from({ length: 13 }, (_, i) => month(i))])].sort().reverse();
  actions.innerHTML = `<select class="inp" data-ym aria-label="정산월" style="width:auto">${months.map(m => `<option value="${m}"${m === ym ? ' selected' : ''}>${ymText(m)}</option>`).join('')}</select>${link('#/carrier-bills', '목록')}`;
  actions.querySelector('[data-ym]').onchange = e => { ym = e.target.value; f.party = f.state = ''; load().catch(fail); };
  async function load() {
    r = await api('/carrier-bills/trips', { query: { ym, side: f.side } });
    f.side = r.side;
    draw();
  }
  const shown = () => r.items.filter(x => (!f.state || x.state === f.state) && (!f.party || x.party === f.party) && (!f.q || (t => f.q.toLowerCase().split(/\s+/).every(w => t.includes(w)))([x.party, x.customer, x.no, tripPlace(x), x.ton, x.date, ...(x.dispatch ? [r.trips[x.dispatch].no, tripPlace(r.trips[x.dispatch]), ...r.trips[x.dispatch].customers] : [])].filter(Boolean).join(' ').toLowerCase())));
  function draw() {
    const ours = f.side === 'sell' ? '우리 수송 정산 (고객사 청구)' : '우리 수송 정산 (협력사 지급)', bill = f.side === 'sell' ? '고객사 정산서 금액' : '운송사 청구 금액', other = f.side === 'sell' ? '고객사' : '운송사';
    const both = r.items.filter(x => x.billed != null && x.due != null), sum = (l, k) => l.reduce((a, x) => a + (x[k] || 0), 0), todo = r.items.filter(x => x.state !== 'ok' && x.state !== 'nofile' && !x.none).length;
    const kpi = (l, v, unit, sub, cls = '') => `<div class="kpi ${cls}"><span class="l">${l}</span><span class="v">${won(v)}<small> ${unit}</small></span><span class="sub">${sub}</span></div>`;
    const gap = sum(both, 'billed') - sum(both, 'due');
    page.innerHTML = `<section class="kpis" aria-label="운송비 요약">${kpi(bill, sum(r.items, 'billed'), '원', `${won(r.items.filter(x => x.billed != null).length)}건 · 부가세 제외`)}${kpi(ours, sum(r.items, 'due'), '원', `${won(r.items.filter(x => x.due != null).length)}건 · 추가비 포함`)}${kpi('맞춘 운행의 차이', gap, '원', `양쪽에 다 있는 ${won(both.length)}건의 청구 − 수송 정산`, 'dark')}${kpi('확인할 운행', todo, '건', todo ? '아래에서 상태별로 볼 수 있습니다' : '모두 맞습니다', todo ? 'warn' : '')}</section>
      <section class="card"><div class="card-h"><h2>운행별 맞추기</h2><span class="sub">배차번호가 같으면 바로 잇고, 번호가 없으면 날짜·구간·톤수·업체가 모두 같을 때만 자동으로 잇습니다. 수송 정산의 금액은 바뀌지 않습니다</span></div>
      <div class="card-b" style="display:flex;flex-direction:row;gap:8px;flex-wrap:wrap;align-items:center;padding-bottom:12px">
        ${r.sides.length > 1 ? `<div class="seg" role="group" aria-label="매입·매출">${[['buy', '운송사 청구'], ['sell', '고객사 청구']].map(([k, l]) => `<button type="button" data-side="${k}" aria-pressed="${f.side === k}">${l}</button>`).join('')}</div>` : ''}
        <select class="inp" data-state aria-label="상태" style="width:auto"><option value="">모든 상태 ${won(r.items.length)}건</option>${Object.entries(TRIP).map(([k, [, l]]) => [k, l, r.items.filter(x => x.state === k).length]).filter(x => x[2]).map(([k, l, n]) => `<option value="${k}"${f.state === k ? ' selected' : ''}>${l} ${won(n)}건</option>`).join('')}</select>
        <select class="inp" data-party aria-label="${other}" style="width:auto"><option value="">모든 ${other}</option>${[...new Set(r.items.map(x => x.party))].sort().map(n => `<option${f.party === n ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>
        <input class="inp" type="search" data-q value="${esc(f.q)}" placeholder="배차번호, 고객사, 상하차지 찾기" aria-label="찾기" style="width:260px"></div><div data-table></div></section>`;
    page.querySelectorAll('[data-side]').forEach(b => { b.onclick = () => { f.side = b.dataset.side; f.party = f.state = ''; load().catch(fail); }; });
    page.querySelector('[data-state]').onchange = e => { f.state = e.target.value; table(other); };
    page.querySelector('[data-party]').onchange = e => { f.party = e.target.value; table(other); };
    page.querySelector('[data-q]').oninput = e => { f.q = e.target.value.trim(); table(other); };
    table(other);
  }
  function table(other) {
    const list = shown(), box = page.querySelector('[data-table]'), MAX = 500;
    const tripCell = t => `<span class="stack"><span>${esc(tripPlace(t))}</span><span class="sub">${esc([t.date.slice(5), t.ton].filter(Boolean).join(' · '))} · ${can('transport.dispatch.view') ? `<a href="#/dispatch/${t.id}">${esc(t.no)}</a>` : esc(t.no)}${t.fault ? ' <span class="pill">당사 귀책</span>' : ''}</span></span>`;
    const act = x => !edit || !x.rows.length ? '' : x.rows.length === 1 && x.state !== 'ok' && !x.dispatch ? `<button type="button" class="btn sm${x.state === 'pick' ? ' primary' : ''}" data-open="${x.rows[0]}">배차 고르기</button>${x.none ? `<button type="button" class="btn sm" data-undo="${x.rows[0]}">되돌리기</button>` : x.state === 'pick' ? `<button type="button" class="btn sm" data-none="${x.rows[0]}">배차 없는 운행</button>` : ''}`
      : x.mark === 1 && x.rows.length === 1 ? `<button type="button" class="btn sm" data-undo="${x.rows[0]}">잇기 취소</button>` : x.auto && x.rows.length === 1 ? `<button type="button" class="btn sm" data-none="${x.rows[0]}">같은 운행 아님</button>` : x.state === 'cancelled' && x.rows.length === 1 ? `<button type="button" class="btn sm" data-open="${x.rows[0]}">배차 고르기</button><button type="button" class="btn sm" data-none="${x.rows[0]}">배차 없는 운행</button>` : '';
    box.innerHTML = !list.length ? `<div class="empty">${r.items.length ? '해당하는 운행이 없습니다.' : `${ymText(r.ym)}에 올린 운송비 청구데이터도, 수송 배차도 없습니다.`}</div>` : `<div class="scroll-x"><table class="t"><thead><tr><th>일자</th><th>${other}</th><th>고객사</th><th>청구데이터의 운행</th><th>수송 정산의 배차</th><th class="r">청구 금액</th><th class="r">수송 정산</th><th class="r">차이</th><th>상태</th>${edit ? '<th></th>' : ''}</tr></thead><tbody>
      ${list.slice(0, MAX).map(x => { const t = x.dispatch ? r.trips[x.dispatch] : null, [c, l, why] = TRIP[x.state], gap = x.billed != null && x.due != null ? x.billed - x.due : null; return `<tr><td>${esc(x.date?.slice(5) || '—')}</td><td>${esc(x.party)}</td><td>${esc(t ? t.customers.join(', ') : x.customer || (x.own ? '당사 부담' : '')) || '<span class="pill orange">미지정</span>'}</td>
        <td class="wrap" style="min-width:140px">${x.rows.length ? `<span class="stack"><span>${esc(tripPlace(x) || '구간 없음')}</span><span class="sub">${esc([x.ton, x.no, x.rows.length > 1 && `${x.rows.length}줄 합계`, x.bill_ym !== r.ym && `${ymText(x.bill_ym)} 청구`].filter(Boolean).join(' · '))}</span></span>` : '<span class="sub">—</span>'}</td><td class="wrap" style="min-width:140px">${t ? tripCell(t) : '<span class="sub">—</span>'}</td>
        <td class="r">${x.billed == null ? '<span class="sub">—</span>' : won(x.billed)}</td><td class="r">${x.due == null ? '<span class="sub">—</span>' : won(x.due)}</td><td class="r">${gap == null ? '<span class="sub">—</span>' : gap ? `<b>${gap > 0 ? '+' : ''}${won(gap)}</b>` : '0'}</td>
        <td><span class="stack"><span><span class="pill ${x.none ? '' : c}" title="${esc(why)}">${x.none ? '배차 없는 운행으로 확인' : l}</span></span>${x.auto ? '<span class="sub">자동으로 이음</span>' : ''}</span></td>${edit ? `<td><span style="display:flex;flex-direction:column;gap:6px">${act(x)}</span></td>` : ''}</tr>`; }).join('')}</tbody></table></div>${list.length > MAX ? `<div class="card-b"><span class="sub">${won(list.length)}건 가운데 ${won(MAX)}건만 보입니다. 상태나 업체를 골라 좁혀 주세요.</span></div>` : ''}`;
    const save = async body => { try { const x = await api('/carrier-bills/trips', { method: 'PUT', body }); if (x.risk) { if (await sure(x.risk)) return save({ ...body, sure: true }); await load(); return false; } if (x.twice) toast('이었습니다. 이 운행이 정산 검증에 이미 두 번 들어 있습니다. 한쪽을 [제외]해 주세요.', true); else toast('저장했습니다.'); await load(); return true; } catch (e) { toast(errText(e), true); return false; } };
    box.querySelectorAll('[data-none]').forEach(b => { b.onclick = () => { b.disabled = true; save({ row: Number(b.dataset.none), none: true }); }; });
    box.querySelectorAll('[data-undo]').forEach(b => { b.onclick = () => { b.disabled = true; save({ row: Number(b.dataset.undo) }); }; });
    box.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => choose(r.items.find(x => x.rows[0] === Number(b.dataset.open)), save); });
  }
  /** "배차 없는 운행"으로 바꾸면 같은 운송비가 두 번 들어갈 수 있을 때 먼저 확인 */
  function sure(risk) {
    return new Promise(done => {
      let ok = false;
      const m = modal('운송비가 두 번 청구될 수 있습니다', `<div class="notice">배차 없는 운행으로 바꾸면 아래 배차와 이 청구데이터가 각각 정산에 들어갑니다. 같은 운행이면 바꾸지 마세요.</div>
        <div class="scroll-x"><table class="t"><thead><tr><th>상차일</th><th>배차번호</th><th>구간</th><th>톤수</th><th>정산 검증</th></tr></thead><tbody>${risk.map(t => `<tr><td>${esc(t.date)}</td><td>${esc(t.no)}</td><td class="wrap">${esc(tripPlace(t))}</td><td>${esc(t.ton || '')}</td><td>${t.yms.length ? `<span class="pill orange">${esc(t.yms.map(ymText).join(', '))} 정산에 이미 있음</span>` : '<span class="sub">아직 안 넣음</span>'}</td></tr>`).join('')}</tbody></table></div>`,
        { footer: '<button type="button" class="btn primary" data-close>그대로 두기</button><button type="button" class="btn warn" data-sure>다른 운행이 맞음</button>', onClose: () => done(ok) });
      m.el.querySelector('[data-sure]').onclick = () => { ok = true; m.close(); };
    });
  }
  /** 비슷한 배차를 먼저 보여 주고, 없으면 그 달 배차에서 찾음 */
  function choose(x, save) {
    const cand = x.cand || [], all = Object.values(r.trips).filter(t => !t.cancelled);
    const m = modal('같은 운행 고르기', `<div class="notice">${esc([x.date, x.party, tripPlace(x), x.ton].filter(Boolean).join(' · '))} · 청구 ${won(x.billed)}원</div><input class="inp" type="search" data-find placeholder="배차번호, 고객사, 상하차지로 이 달 배차 찾기" aria-label="배차 찾기" style="margin:12px 0"><div data-list></div>`, { wide: true, footer: '<button type="button" class="btn" data-close>닫기</button>' });
    const show = q => {
      const words = q.toLowerCase().split(/\s+/).filter(Boolean), hit = words.length ? all.filter(t => { const s = [t.no, t.date, tripPlace(t), t.ton, t.carrier, ...t.customers].filter(Boolean).join(' ').toLowerCase(); return words.every(w => s.includes(w)); }) : cand.map(i => r.trips[i]);
      m.el.querySelector('[data-list]').innerHTML = !hit.length ? `<div class="empty">${words.length ? '찾은 배차가 없습니다.' : '비슷한 배차가 없습니다. 위에서 찾아 보세요.'}</div>` : `<div class="scroll-x"><table class="t"><thead><tr><th>상차일</th><th>배차번호</th><th>구간</th><th>톤수</th><th>고객사</th><th>운송사</th><th></th></tr></thead><tbody>${hit.slice(0, 100).map(t => `<tr><td>${esc(t.date)}</td><td>${esc(t.no)}</td><td class="wrap">${esc(tripPlace(t))}</td><td>${esc(t.ton || '')}</td><td>${esc(t.customers.join(', '))}</td><td>${esc(t.carrier || '')}</td><td><button type="button" class="btn sm primary" data-link="${t.id}">잇기</button>${t.linked ? '<div class="sub">다른 청구와 이은 배차</div>' : ''}</td></tr>`).join('')}</tbody></table></div>`;
      m.el.querySelectorAll('[data-link]').forEach(b => { b.onclick = async () => { b.disabled = true; if (await save({ row: x.rows[0], dispatch: Number(b.dataset.link) })) m.close(); else b.disabled = false; }; });
    };
    m.el.querySelector('[data-find]').oninput = e => show(e.target.value.trim());
    show('');
  }
  await load();
}

/* ---------- 정산서 한 건: 고객사 잇기 · 내역 ---------- */
async function detail(page, actions, id) {
  let b = await api(`/carrier-bills/${id}`);
  ym = b.ym;
  const edit = can('settle.edit');
  actions.innerHTML = `${link('#/carrier-bills', '목록')}${edit ? '<button type="button" class="btn warn" data-del>삭제</button>' : ''}`;
  if (edit) actions.querySelector('[data-del]').onclick = () => remove(b, () => { location.hash = '#/carrier-bills'; });
  page.innerHTML = '<div data-head class="stack-cards"></div><div data-rows class="stack-cards"></div>';
  const head = page.querySelector('[data-head]');
  const reload = async () => { b = await api(`/carrier-bills/${id}`); draw(); };
  let loadRows = () => {}, saving = Promise.resolve(), left = 0;
  const rows = () => rowsCard(page.querySelector('[data-rows]'), { bill: id }, { title: '내역', file: `${b.carrier}_${b.ym}`, transport: b.kind === 'transport', edit, names: b.customer_names, payers: b.payer_names, full: b.full_names, changed: () => reload().catch(fail) });

  const AT = `carrier-bills/${id}`, slot = () => originalSlot(b, AT, { see: can('settle.original'), edit });
  const putSlot = () => { const el = head.querySelector('[data-orig]'); if (el) { el.innerHTML = slot(); bindOriginal(el, b, { bill: id }, putSlot); } };
  watchOriginal(page, AT, async () => { try { b.original = (await api(`/carrier-bills/${id}`)).original; } catch { /* 다음에 열 때 보임 */ } putSlot(); });
  const top = () => `<section class="card"><div class="card-h" style="border-bottom:0"><h2>${esc(b.carrier)} · ${ymText(b.ym)}</h2>${sidePill(b.side)}${kindPill(b.kind)}<span class="sub">${esc(b.file_name || '')}</span><span data-orig>${slot()}</span>${linkPill(b)}${b.dispatch.cnt ? `<span class="pill ${b.dispatch.issues ? 'orange' : 'green'}">${b.dispatch.issues ? `배차 확인 필요 ${won(b.dispatch.issues)}건` : `배차 ${won(b.dispatch.cnt)}건 모두 맞음`}</span>` : ''}</div></section>
    <section class="kpis" aria-label="정산서 요약">
      <div class="kpi"><span class="l">정산에 넣은 줄</span><span class="v">${won(b.cnt)}<small> 건</small></span><span class="sub">고객사 ${won(b.customers)}곳</span></div>
      <div class="kpi${b.excluded ? ' warn' : ''}"><span class="l">뺀 줄</span><span class="v">${won(b.excluded)}<small> 건</small></span><span class="sub">${b.excluded ? '다른 정산서와 중복 등. 아래 내역의 [뺀 줄]에서 확인' : '없음'}</span></div>
      <div class="kpi${b.unlinked ? ' warn' : ''}"><span class="l">고객사 미지정</span><span class="v">${won(b.unlinked)}<small> 건</small></span><span class="sub">${b.unlinked ? '아래에서 고객사를 이어 주세요' : '모두 이었습니다'}</span></div>
      <div class="kpi dark"><span class="l">공급가</span><span class="v">${won(b.supply)}<small> 원</small></span><span class="sub">${b.vat_included ? `정산서 금액 ${won(b.total)}원(부가세 포함)에서 부가세를 뺌` : '정산서 금액 그대로 (부가세 별도)'}${b.kind === 'parcel' ? `<br>택배비 ${won(b.supply - b.ret)} · 반품비 ${won(b.ret)}` : ''}</span></div>
    </section>`;
  const stateCell = g => `${waiting(g) ? '<span class="pill orange">미지정</span> ' : ''}${g.manual ? `<span class="sub">${won(g.manual)}건은 배차번호나 내역에서 따로 정함</span>` : ''}`;
  function draw() {
    const groups = [...b.groups].sort((x, y) => waiting(y) - waiting(x));
    head.innerHTML = `<div data-top class="stack-cards">${top()}</div>
      <section class="card"><div class="card-h"><h2>고객사 잇기</h2><span class="sub">정산서에 적힌 이름을 ERP 고객사와 잇습니다.${edit ? ' 한 번 이으면 이 업체의 다음 달 정산서에도 그대로 적용됩니다. 이름을 적고 Enter를 누르면 다음 줄로 넘어갑니다. 목록에 없는 고객사는 거래처 관리에 먼저 등록하세요' : ''}</span></div>
      <div class="scroll-x"><table class="t"><thead><tr><th>정산서의 이름</th><th class="r">건수</th>${b.kind === 'parcel' ? '<th class="r">택배비</th><th class="r">반품비</th>' : ''}<th class="r">공급가</th><th>ERP 고객사</th><th></th></tr></thead><tbody>
      ${groups.map(g => `<tr><td><b>${esc(g.raw || '(이름 없음)')}</b></td><td class="r">${won(g.cnt)}</td>${b.kind === 'parcel' ? ['parcel', 'return'].map(k => partCell(partOf({ ...g, kind: 'parcel' }, k))).join('') : ''}<td class="r">${won(g.supply)}</td>
        <td>${edit ? customerSelect(b.customer_names, g.customer, g.own, `data-map="${esc(g.raw)}" aria-label="${esc(g.raw || '이름 없음')} 고객사"`) : esc(g.customer || (g.own ? '당사 부담' : '미지정'))}</td><td data-state>${stateCell(g)}</td></tr>`).join('')}</tbody></table></div></section>`;
    putSlot();
    const maps = [...head.querySelectorAll('[data-map]')];
    maps.forEach((el, i) => {
      let saved = el.value, missed = false;
      if (!edit) return;
      findCustomer(el, b.full_names, { miss: () => { missed = true; } });
      const mark = html => { el.closest('tr').querySelector('[data-state]').innerHTML = html; };
      // 저장을 기다리지 않고 다음 줄을 적을 수 있게, 표는 그대로 두고 차례로 저장한 뒤 합계와 그 줄의 표시만 고침
      el.onchange = () => {
        const value = el.value;
        left++;
        mark('<span class="sub">저장 중</span>');
        saving = saving.then(async () => {
          try {
            await api(`/carrier-bills/${id}/map`, { method: 'POST', body: { raw: el.dataset.map, ...(value ? pickedCustomer(value) : {}) } });
            saved = value;
            mark(value ? '<span class="sub">저장됨</span>' : '<span class="pill orange">미지정</span>');
          } catch (e) { if (el.value === value) el.value = saved; toast(`${el.dataset.map || '이름 없음'}: ${errText(e)}`, true); }
          if (--left || !el.isConnected) return;
          try {
            b = await api(`/carrier-bills/${id}`);
            if (left || !el.isConnected) return;
            head.querySelector('[data-top]').innerHTML = top(); putSlot();
            maps.forEach(x => { const g = b.groups.find(y => (y.raw ?? '') === x.dataset.map); if (g) x.closest('tr').querySelector('[data-state]').innerHTML = stateCell(g); });
            await loadRows();
          } catch (e) { fail(e); }
        });
      };
      // combo 가 Enter 로 고른 다음에 불림: 다음 줄로
      const text = el.parentElement.querySelector('[role=combobox]');
      for (const k of ['focus', 'input']) text.addEventListener(k, () => { missed = false; });
      text.addEventListener('keydown', e => {
        if (e.key !== 'Enter' || e.isComposing) return;
        if (!missed) maps[i + 1]?.parentElement.querySelector('[role=combobox]').focus();
      });
    });
  }
  const waiting = g => !g.customer && !g.own && g.cnt > g.manual;
  draw();
  loadRows = rows();
}

/* ---------- 정산서 올리기 ---------- */
async function upload(page, actions) {
  const S = await api('/carrier-bills/setup');
  const st = { ym: settleMonth(), side: 'buy', sidePicked: false, carrier: '', auto: false, vat: false, file: '', book: null, kind: '', sheets: [], busy: false };
  actions.innerHTML = link('#/carrier-bills', '목록');
  page.innerHTML = `<section class="card"><div class="card-h"><h2>1. 정산서 고르기</h2></div><div class="card-b"><label class="drop-box"><b>정산서 엑셀 파일을 여기에 끌어다 놓으세요</b><span class="sub">눌러서 골라도 됩니다 · .xlsx, .csv</span><input type="file" data-file accept=".xlsx,.csv" aria-label="정산서 엑셀 파일"></label><div class="grid">
      <label class="field">정산월<input class="inp" type="month" data-ym value="${st.ym}"></label>
      <label class="field"><span data-who></span><input class="inp" data-carrier list="cb-carriers" data-known="carrier" maxlength="100"><datalist id="cb-carriers"></datalist><span class="sub" data-auto></span></label>
    </div><div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div class="seg" role="group" aria-label="정산서 종류">${Object.entries(C.SIDES).filter(([k]) => S.sides.includes(k)).map(([k, [, l]]) => `<button type="button" data-side="${k}">${l}</button>`).join('')}</div><span class="sub" data-sidehint></span></div><span class="sub">여러 고객사가 섞인 파일을 그대로 올리면 됩니다. ${KEEP_NOTE} 정산에 쓰는 표에는 전화번호와 배송 메시지를 저장하지 않고 주소는 앞부분만 남깁니다.</span></div></section><div data-body class="stack-cards"></div>`;
  const $ = q => page.querySelector(q), body = $('[data-body]');
  const setCarrier = (v, auto) => { st.carrier = v; st.auto = auto; $('[data-carrier]').value = v; };
  function setSide(side) {
    st.side = side;
    page.querySelectorAll('[data-side]').forEach(b => b.setAttribute('aria-pressed', b.dataset.side === side));
    $('[data-who]').textContent = side === 'sell' ? '고객사 (필수)' : '택배사·수송사 (필수)';
    $('[data-carrier]').placeholder = side === 'sell' ? '예: 정산서를 받는 고객사' : '예: 롯데택배';
    $('#cb-carriers').innerHTML = (side === 'sell' ? S.customers : S.carriers).map(c => `<option value="${esc(c)}">`).join('');
    $('[data-sidehint]').textContent = side === 'sell' ? '고객사에 청구하는 금액입니다. 매출로 모읍니다' : '택배사·수송사에 지급하는 금액입니다. 매입으로 모읍니다';
  }
  setSide(S.sides[0]);
  page.querySelectorAll('[data-side]').forEach(b => { b.onclick = () => { st.sidePicked = true; setSide(b.dataset.side); if (st.book && !st.touched) useBest(); draw(); }; });
  $('[data-ym]').onchange = e => { st.ym = e.target.value; draw(); };
  // 이름을 적자마자 [올리기]를 눌러도 눌리게, 칸을 떠날 때가 아니라 적는 동안 다시 그림
  let typing;
  const named = () => { clearTimeout(typing); const v = $('[data-carrier]')?.value.trim(); if (v == null || v === st.carrier || st.busy) return; st.carrier = v; st.auto = false; if (st.book && !st.touched) useBest(); draw(); };
  $('[data-carrier]').oninput = () => { clearTimeout(typing); typing = setTimeout(named, 400); };
  $('[data-carrier]').onchange = named;
  $('[data-file]').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    body.innerHTML = '<section class="card"><div class="empty">파일을 읽는 중입니다. 만 줄이 넘는 파일은 10초쯤 걸릴 수 있습니다.</div></section>';
    await new Promise(done => setTimeout(done, 50)); // 안내가 먼저 그려지게
    try {
      if (!/\.(xlsx|csv)$/i.test(f.name)) throw new Error('엑셀 통합 문서(.xlsx)로 저장한 파일만 올릴 수 있습니다. 엑셀에서 [다른 이름으로 저장] 후 다시 골라 주세요.');
      st.book = (await readBook(f)).filter(s => s.rows.some(r => r.some(c => String(c).trim())));
      st.file = f.name; st.raw = f; st.touched = false;
      const g = C.guessBook(st.book), found = C.guessCarrier(st.book, g.sheets, f.name, S.carriers);
      const sell = C.guessSell(C.extract(g.sheets, g.kind).rows, g.kind, found);
      if (!st.sidePicked) {
        if (sell && !S.sides.includes('sell')) throw new Error(`${sell} 한 곳에 청구한 매출 정산서로 보입니다. 매출 금액을 볼 권한이 있는 직원이 올려야 합니다. 협력사 정산서가 맞으면 [협력사 정산서 (매입)]을 누르고 다시 골라 주세요.`);
        setSide(sell ? 'sell' : S.sides[0]);
      }
      if (st.auto || !st.carrier) { const name = st.side === 'sell' ? S.customers.find(n => plain(n) === plain(sell)) || sell : found; setCarrier(name, !!name); }
      useBest(g);
      const m = C.guessMonth(C.extract(st.sheets, st.kind).rows);
      if (m) $('[data-ym]').value = st.ym = m;
      draw();
    } catch (err) { st.book = null; body.innerHTML = ''; e.target.value = ''; fail(err); }
  };
  /** 이 업체로 지난번에 쓴 열 지정이 맞으면 그대로, 아니면 머리글로 짐작 */
  function useBest(g = C.guessBook(st.book)) {
    const hit = C.applyConfig(st.book, S.formats[st.side][st.carrier]);
    st.kind = (hit || g).kind; st.sheets = (hit || g).sheets; st.vat = hit ? hit.vat : C.guessVat(g.sheets);
  }
  function draw() {
    if (!st.book || st.busy) return;
    $('[data-auto]').textContent = st.auto ? '파일에서 찾은 이름입니다. 이름과 아래 매출·매입 구분이 맞는지 확인해 주세요' : '';
    const F = C.FIELDS[st.kind], parts = st.sheets.map(s => C.extract([s], st.kind)), { rows, bad, moved, stated } = C.extract(st.sheets, st.kind), total = C.sumOf(rows), supply = st.vat ? Math.round(rows.reduce((a, r) => a + r.amount, 0) / 1.1) : total;
    const missing = st.sheets.filter(s => s.use).flatMap(s => [...F.filter(f => f[3] && s.cols[f[0]] == null).map(f => `${s.name}: ${f[1]}`), ...(st.kind === 'parcel' && s.part.mode === 'col' && s.part.col == null ? [`${s.name}: 택배비·반품비를 나눌 열`] : [])]);
    const names = new Set(rows.map(r => r.customer || '')), off = rows.filter(r => r.date && !r.date.startsWith(st.ym)).length;
    const opened = new Set([...body.querySelectorAll('details[open]')].map(d => d.dataset.sheet));
    body.innerHTML = `<section class="card"><div class="card-h"><h2>2. 시트와 열 확인</h2><span class="sub">머리글을 보고 찾았습니다. 다르면 고쳐 주세요. 고친 지정은 이 업체의 다음 정산서에도 씁니다</span></div>
      <div class="card-b" style="display:flex;flex-direction:row;gap:20px;align-items:center;flex-wrap:wrap"><div class="seg" role="group" aria-label="구분">${Object.entries(C.KINDS).map(([k, l]) => `<button type="button" data-kind="${k}" aria-pressed="${st.kind === k}">${l}</button>`).join('')}</div>
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" data-vat${st.vat ? ' checked' : ''}>줄 금액에 부가세가 들어 있음 (1.1로 나눠 공급가로 봄)</label></div>
      <div class="scroll-x"><table class="t"><thead><tr><th>읽기</th><th>시트</th>${st.kind === 'parcel' ? '<th>택배비·반품비</th>' : ''}<th class="r">읽은 줄</th><th class="r">금액 합계</th><th></th></tr></thead><tbody>
      ${st.sheets.map((s, i) => `<tr><td><input type="checkbox" data-use="${i}"${s.use ? ' checked' : ''} aria-label="${esc(s.name)} 읽기"></td><td><b>${esc(s.name)}</b>${s.hidden ? ' <span class="tag">숨긴 시트</span>' : ''}</td>${st.kind === 'parcel' ? `<td>${s.use ? partSetting(s, i) : ''}</td>` : ''}<td class="r">${s.use ? countCell(parts[i].rows) : '—'}</td><td class="r">${s.use ? won(C.sumOf(parts[i].rows)) : '—'}</td><td>${s.use ? `<button type="button" class="btn sm" data-toggle="${i}">열 지정</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
      ${st.sheets.map((s, i) => s.use ? mapping(s, i, F, opened.has(String(i)) || missing.some(m => m.startsWith(s.name + ':'))) : '').join('')}</section>
      <section class="card"><div class="card-h"><h2>3. 확인하고 올리기</h2></div><div class="card-b">
        ${stated != null ? (Math.abs(stated - total) <= 1 ? `<div class="notice navy">정산서의 합계 줄 ${won(stated)}원과 읽은 줄의 합계가 같습니다.</div>` : `<div class="notice">정산서의 합계 줄은 ${won(stated)}원인데 읽은 줄의 합계는 ${won(total)}원입니다. 차이 ${won(stated - total)}원. 빠진 줄이나 열이 없는지 확인해 주세요.</div>`) : ''}
        ${st.kind === 'parcel' && rows.length ? (backs => `<div class="notice navy">${backs.length ? `택배비 ${won(rows.length - backs.length)}줄 ${won(total - C.sumOf(backs))}원, 반품비 ${won(backs.length)}줄 ${won(C.sumOf(backs))}원으로 나눠 올립니다.` : '모두 택배비로 올립니다. 반품이 섞여 있으면 2번 표의 [택배비·반품비]에서 정해 주세요.'}</div>`)(rows.filter(r => r.is_return)) : ''}
        ${missing.length ? `<div class="notice">열을 지정해 주세요: ${esc(missing.join(', '))}</div>` : ''}
        ${moved ? `<div class="notice navy">칸이 한쪽으로 밀린 ${won(moved)}줄은 운송장번호 위치에 맞춰 바로잡아 읽었습니다.</div>` : ''}
        ${bad.length ? `<div class="notice">읽지 못한 칸 ${won(bad.length)}개. ${esc(bad.slice(0, 5).join(' / '))}${bad.length > 5 ? ' …' : ''}</div>` : ''}
        ${off ? `<div class="notice navy">${ymText(st.ym)}이 아닌 날짜가 ${won(off)}줄 있습니다. 모두 ${ymText(st.ym)} 정산으로 올립니다.</div>` : ''}
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><button type="button" class="btn primary" data-send${!st.carrier || !st.ym || !rows.length || missing.length ? ' disabled' : ''}>${st.carrier ? `${esc(st.carrier)} ${C.SIDES[st.side][0]} 정산서 ` : ''}${won(rows.length)}줄 올리기</button><span class="sub">${st.carrier ? '' : `1번에서 ${st.side === 'sell' ? '고객사' : '택배사·수송사'}를 적어 주세요. `}공급가 ${won(supply)}원 · 정산서의 고객사 이름 ${won(names.size)}개</span></div>
      </div></section>`;
    bind(rows);
  }
  const countCell = rows => { const n = rows.filter(r => r.is_return).length; return `<span class="stack" style="align-items:flex-end"><span>${won(rows.length)}</span>${st.kind === 'parcel' && n && n < rows.length ? `<span class="sub">그중 반품 ${won(n)}</span>` : ''}</span>`; };
  /** 시트마다 택배비·반품비를 정하는 칸. 섞인 시트는 나눌 열과, 반품비로 볼 값을 고름 */
  function partSetting(s, i) {
    const p = s.part, pick = `<select class="inp sm" data-part-mode="${i}" aria-label="${esc(s.name)} 택배비·반품비" style="width:210px">${Object.entries(C.PART_MODES).map(([k, l]) => `<option value="${k}"${p.mode === k ? ' selected' : ''}>${l}</option>`).join('')}</select>`;
    if (p.mode !== 'col') return pick;
    const vals = p.col == null ? [] : C.partValues(s, p.col);
    return `<div style="display:flex;flex-direction:column;gap:8px">${pick}<select class="inp sm" data-part-col="${i}" aria-label="${esc(s.name)} 나눌 열" style="width:210px"><option value="">나눌 열을 고르세요</option>${s.heads.map((h, c) => h || c === p.col ? `<option value="${c}"${c === p.col ? ' selected' : ''}>${colName(c)}열 ${esc(h.slice(0, 30))}</option>` : '').join('')}</select>
      ${p.col == null ? '' : vals.length > 30 ? `<span class="sub">값이 ${won(vals.length)}가지라 나누기에 맞지 않습니다. 다른 열을 골라 주세요</span>` : `<span class="sub">반품비로 볼 값에 표시하세요</span>${vals.map(v => `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" data-part-val="${i}" value="${esc(v.key)}"${p.vals.includes(v.key) ? ' checked' : ''}>${esc(v.label || '(빈칸)')} <span class="sub">${won(v.cnt)}줄</span></label>`).join('')}`}</div>`;
  }
  function mapping(s, i, F, open) {
    const opts = sel => `<option value=""></option>${s.heads.map((h, c) => h || c === sel ? `<option value="${c}"${c === sel ? ' selected' : ''}>${colName(c)}열 ${esc(h.slice(0, 30))}</option>` : '').join('')}`;
    return `<details data-sheet="${i}"${open ? ' open' : ''} style="border-top:1px solid var(--line)"><summary style="padding:12px 20px;cursor:pointer;font-weight:600">${esc(s.name)} 열 지정</summary><div style="padding:0 20px 18px">
      <label class="field" style="width:140px;margin-bottom:12px">머리글이 있는 줄<input class="inp sm" type="number" min="1" max="${s.rows.length}" data-head="${i}" value="${s.header + 1}"></label>
      <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(190px,1fr))">${F.map(([k, l, , need]) => `<label class="field">${l}${need ? ' (필수)' : ''}<select class="inp sm${s.cols[k] == null ? '' : ' picked'}" data-col="${i}:${k}">${opts(s.cols[k])}</select></label>`).join('')}</div></div></details>`;
  }
  function bind(rows) {
    const each = (q, f) => body.querySelectorAll(q).forEach(f), change = f => { st.touched = true; f(); draw(); };
    each('[data-kind]', el => { el.onclick = () => change(() => { st.kind = el.dataset.kind; st.sheets = st.book.map((s, i) => C.setHeader({ ...s, use: st.sheets[i].use }, st.kind)); }); });
    body.querySelector('[data-vat]').onchange = e => change(() => { st.vat = e.target.checked; });
    each('[data-use]', el => { el.onchange = () => change(() => { st.sheets[el.dataset.use].use = el.checked; }); });
    const NO_COL = { mode: 'col', col: null, vals: [], off: [] }, setPart = (i, part) => { st.sheets[i].part = { ...part, set: 1 }; };
    each('[data-part-mode]', el => { el.onchange = () => change(() => setPart(el.dataset.partMode, el.value === 'col' ? NO_COL : { mode: el.value })); });
    each('[data-part-col]', el => { el.onchange = () => change(() => setPart(el.dataset.partCol, el.value === '' ? NO_COL : C.partByCol(st.sheets[el.dataset.partCol], Number(el.value)))); });
    each('[data-part-val]', el => { el.onchange = () => change(() => { const p = st.sheets[el.dataset.partVal].part, less = a => a.filter(v => v !== el.value); p.vals = el.checked ? [...p.vals, el.value] : less(p.vals); p.set = 1; p.off = el.checked ? less(p.off) : [...p.off, el.value]; }); });
    each('[data-toggle]', el => { el.onclick = () => { const d = body.querySelector(`details[data-sheet="${el.dataset.toggle}"]`); d.open = !d.open; if (d.open) d.scrollIntoView({ block: 'nearest' }); }; });
    each('[data-head]', el => { el.onchange = () => change(() => { const s = st.sheets[el.dataset.head]; C.setHeader(s, st.kind, Math.max(0, Math.min(s.rows.length, Number(el.value) || 1) - 1)); }); });
    each('[data-col]', el => { el.onchange = () => change(() => { const [i, k] = el.dataset.col.split(':'); if (el.value === '') delete st.sheets[i].cols[k]; else st.sheets[i].cols[k] = Number(el.value); }); });
    const btn = body.querySelector('[data-send]');
    btn.onclick = async () => {
      const head = { ym: st.ym, carrier_name: st.carrier, kind: st.kind, side: st.side, file_name: st.file, vat_included: st.vat ? 1 : 0, format: C.toConfig(st.kind, st.sheets, st.vat) };
      const label = btn.textContent, lock = on => { st.busy = on; btn.disabled = on; page.querySelectorAll('input,select,.btn,.seg button').forEach(x => { x.disabled = on; }); };
      let id = null;
      lock(true);
      try {
        const start = force => api('/carrier-bills', { method: 'POST', body: force ? { ...head, force: 1 } : head });
        try { ({ id } = await start(false)); } catch (e) { if (e.status !== 409 || !confirm(`${e.message} 그래도 하나 더 올릴까요? 이미 있는 운송장이나 같은 운행은 자동으로 뺍니다.`)) throw e; ({ id } = await start(true)); }
        for (const [from, part] of C.batches(rows)) {
          btn.textContent = `올리는 중 ${won(from + part.length)} / ${won(rows.length)}줄`;
          spent();
          await api(`/carrier-bills/${id}/rows`, { method: 'POST', body: { start: from, rows: part } });
        }
        const r = await api(`/carrier-bills/${id}/finish`, { method: 'POST', body: { count: rows.length } });
        toast(r.duplicates ? `올렸습니다. 이미 올라와 있는 ${won(r.duplicates)}줄은 중복이라 뺐습니다.` : '올렸습니다.');
        keep(st.raw, { bill: id });
        ym = st.ym;
        location.hash = `#/carrier-bills/${id}`;
      } catch (e) {
        if (id) api(`/carrier-bills/${id}`, { method: 'DELETE' }).catch(() => {}); // 올리다 만 것은 지움
        lock(false); btn.textContent = label; draw(); toast(errText(e), true);
      }
    };
  }
}
