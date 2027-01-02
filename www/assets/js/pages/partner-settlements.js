// 정산관리 > 정산 검증 (12-22 사용자, 엑셀 "정산관리·정산검증·정산데이터" 시트 참조)
// 정산월·고객사·정산 카테고리를 정하고 원자료를 올림 → 고객사 청구와 1~5차 협력사 지급 금액을 계약대로 계산 → 주문건 확인 → 확정.
// 협력사가 준 파일은 원자료일 뿐이라 파일에 적힌 금액은 참고로만 보여 줌. 하불 단가가 보이므로 contract.cost 권한도 필요
import { combo } from '../combo.js';
import { api, can, esc, fail, icon, modal, nameOptions, options, pad, toast, won } from '../core.js';
import { colName, makeStyledXlsx, readBook } from '../xlsx.js';
import { gate, saveNone } from '../settle-gate.js';
import { KEEP_NOTE, bindOriginal, keep, originalSlot, watchOriginal } from '../original-keep.js';
import { spent } from '../photo-box.js';
import * as I from '../settle-import.js';
import { billItem, chargePills } from '../settle-charges.js';
import { editWords } from '../settle-words.js';
import { bindSuggest, onePlace } from '../address.js';
import { SHEET, settleSheetScript } from '../settle-sheet-script.js';
import { choiceText } from '../choice-text.js';
import { stockCard } from './storage-moves.js';
import { etcCard } from './etc-entry.js';
import { fillBlanks } from './blank-fill.js';

/** 처리해야 확정할 수 있는 것 */
const ISSUES = {
  contract: ['계약 없음', '이 고객사의 계약에서 이 정산 카테고리를 찾지 못했습니다'],
  worker: ['청구 협력사 선택', '계약의 협력사가 동급이라 금액을 청구할 한 곳을 골라야 합니다'],
  item: ['단가 매칭 필요', '원자료의 품목이 계약의 어느 단가인지 매칭해 주세요'],
  split: ['구분 확인', '계약 단가가 세트·배송·등급구분으로 나뉘어 있는데, 이 주문이 어느 구분인지 알 수 없습니다. [구분 규칙]에서 찾을 말을 정하거나 [구분 선택]으로 직접 고르세요'],
  price: ['단가 없음', '계약에 단가가 비어 있는 단계가 있습니다'],
  crewrate: ['수수료율 없음', '계약에 설치팀이 있는데 이 권역의 수수료율이 비어 있어 실지급액을 계산할 수 없습니다. 고객사 계약의 설치비 표에서 적어 주세요. 수수료가 없으면 0을 적습니다'],
  rate: ['청구율 매칭 필요', '주문유형·상태에 맞는 청구율을 매칭해 주세요'],
  region: ['권역 확인', '주소가 없어 권역을 정하지 못했습니다'],
  extra: ['추가비 확인', '계약의 추가비 항목에 같은 금액이 없습니다. 추가비의 [매칭]에서 계약 항목을 고르거나, 금액을 적거나, 추가비 없음으로 정하세요'],
  dup: ['중복 주문', '같은 주문번호·품목이 이미 정산에 있습니다. 다른 주문이면 [중복 아님], 같은 주문이면 [중복이라 제외]를 누르세요'],
  qty: ['적재 기준 필요', '품목의 적재 기준을 적으면 재고로 보관료를 계산합니다'],
  daily: ['일자별 재고 없음', '계약의 보관비 정산방식이 일별 파레트인데 이 품목에는 일자별 재고가 없습니다. 일자마다 전일재고·입고·출고·당일재고가 있는 파일을 올리거나, 월말재고로 정산하는 고객사면 계약의 정산방식을 바꿔 주세요'],
  center: ['센터 선택 필요', '어느 센터의 재고인지 선택하면 그 센터의 적재 기준과 계약 단가로 계산합니다'],
  ctcenter: ['계약 센터 확인', '계약 보관비에 적힌 센터가 센터 등록에 없어 그 센터의 단가인지 알 수 없습니다'],
  tripblank: ['배차 운임 없음', '수송 정산에 운임이 0원인 단계가 있습니다. 배차에 운임을 적으면 바로 반영됩니다. 계약 단가로 정산하려면 [계약대로]를 누르세요'],
  tripwho: ['협력사 확인', '배차의 협력사가 계약의 운송비 정산구조에 없어 지급 금액을 넣을 단계를 알 수 없습니다'],
  tripgone: ['배차 확인', '불러온 뒤 배차가 취소되거나 바뀌었습니다. 이 정산에서 뺄 운행이면 [제외]를 누르세요'],
  noship: ['발송 확인', '구글 시트에 운송장번호가 없거나 비고에 취소가 적혀 있습니다. 실제로 보냈으면 [계약대로], 아니면 [제외]를 누르세요'],
  etc: ['금액 확인', '계약 단가가 없는 항목입니다. [실비로]나 [금액 입력]으로 정해 주세요'],
};
/** 원자료와 다른 점: 참고만 하고 정산 금액에는 영향 없음 */
const NOTES = {
  zero: ['계약 단가 0원', '계약에 단가가 0원으로 적힌 단계가 있어 그 금액이 0원입니다. 무상이면 그대로 두고, 아직 안 적은 단가면 계약에 적으세요'],
  twin: ['계약 단가 겹침', '계약에 정산등급과 구분이 같은데 단가가 다른 줄이 있어 하나로 정하지 않았습니다. 계약에서 정산등급이나 구분을 다르게 적으세요. 운송비는 상차지를 적으면 나뉩니다'],
  lacksplit: ['구분 단가 없음', '주문에 구분이 적혀 있지만 계약의 이 품목에는 그 구분의 단가가 없어 일반 단가로 계산했습니다'],
  unit: ['원자료 단가 오차', '원자료에 적힌 단가가 그 협력사의 계약 단가와 다릅니다'],
  ratio: ['원자료 청구율 다름', '원자료에 적힌 청구율이 그 협력사의 계약 청구율과 다릅니다'],
  diff: ['원자료 금액 다름', '원자료에 적힌 금액이 그 협력사의 계약 금액과 다릅니다'],
  srcgone: ['원자료 삭제됨', '가져온 뒤 청구데이터가 삭제됐습니다. 정산 금액은 그대로입니다'],
  srcchanged: ['원자료 바뀜', '가져온 뒤 청구데이터에서 고객사, 반품 여부, 제외 여부가 바뀌었습니다. 정산에 넣을 주문인지 확인해 주세요'],
  tripchanged: ['수송 정산 바뀜', '확정한 뒤 배차의 금액이나 협력사, 고객사가 바뀌었습니다. 확정한 금액은 그대로입니다. 고치려면 확정을 해제하세요'],
  pltgap: ['파레트 수 다름', '파일에 적힌 PLT 수량이 주문수량 ÷ 1파렛트 적재량(올림)과 다릅니다. 정산 금액은 적재량으로 계산한 파레트 수로 계산합니다'],
  nowork: ['작업비 단가 없음', '밀크런 출고인데 계약 입출고비에 작업비 줄이 없어 작업비가 빠졌습니다. 계약에서 작업비 대상에 밀크런을 적은 줄을 추가해 주세요'],
  noorder: ['주문번호 없음', '주문 건으로 청구하는 계약인데 주문번호나 수취인이 없어 이 줄을 한 건으로 셌습니다. 한 주문의 품목이 여러 줄이면 파일에 주문번호 열을 지정해 다시 올려 주세요'],
  ordermix: ['건당 단가 다름', '한 주문 안에서 품목마다 건당 단가가 다릅니다. 주문의 첫 줄 단가로 한 번만 청구합니다. 맞지 않으면 금액을 직접 적어 주세요'],
  method: ['정산방식 확인', '계약의 보관비 정산방식을 고르지 않아 월말 재고로 한 번만 계산했습니다. 계약에서 일별 파레트나 월말재고를 고르면 이 표시가 없어집니다'],
  freemove: ['오출고 0원', '오출고 회송건이라 0원으로 계산했습니다'],
  held: ['취소·보류 청구율 0%', '상태가 취소나 보류라 0원으로 계산했습니다. 정산서에는 줄이 그대로 나오고 보관료 재고에서는 빠집니다'],
  minus: ['재고 음수', '전월재고에 입고를 더하고 출고를 빼면 재고가 0보다 작아지는 날이 있습니다. 그날은 0파렛트로 계산했습니다. 전월재고가 적게 적혔거나 입고 자료가 빠졌는지 확인해 주세요'],
  opening: ['전월 재고와 다름', '이 달 첫날의 전일재고가 지난달 정산의 월말 재고와 다릅니다. 재고 오차인지 확인해 주세요. 정산 금액은 이 파일의 재고로 계산합니다'],
  payterm: ['지불조건 확인', '신용인지 착불인지 정하지 않은 지불조건이라 청구율 100%로 계산했습니다'],
  ask: ['시트 단가 다름', '구글 시트에 적힌 청구단가가 계약의 고객사 단가와 다릅니다. 정산은 계약 단가로 합니다'],
  noask: ['시트 단가 미정', '구글 시트의 청구단가가 비어 있거나 "비용 확인필요"처럼 글자로 적혀 있습니다. 정산은 계약 단가로 합니다'],
  math: ['원자료 계산 오류', '원자료 안에서 단가 × 수량 × 청구율이 금액과 다릅니다'],
};
const infoOf = k => ISSUES[k] || NOTES[k];
const SPLITS = { set: '세트구분', ship: '배송구분', grade: '등급구분' };
const RESOLVE = { contract: '계약대로', real: '실비로', manual: '금액 입력', exclude: '제외' };
const RESOLVE_HINT = { contract: '중복 등 확인만 필요한 주문을 계약 금액 그대로 정산합니다', real: '계약에 없는 추가비나 기타 항목을 모든 단계에 원자료 금액 그대로 넣습니다', manual: '단계마다 금액을 직접 적습니다', exclude: '이 주문을 정산에서 뺍니다' };
const STAGES = ['계약사', '1차 협력사', '2차 협력사', '3차 협력사', '4차 협력사', '5차 협력사'];
const REGIONS = { metro: '수도권', local: '지방권', jeju: '제주권' };
const PAGE = 200;
const thisMonth = () => { const x = new Date(); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; };
const lastMonth = () => { const x = new Date(); x.setDate(0); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; };
const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const pct = v => v == null ? '' : `${+(v * 100).toFixed(1)}%`;
const errText = e => Object.values(e.fields || {}).join(' ') || e.message;
const statusPill = s => s.status === 'confirmed' ? '<span class="pill green">확정</span>' : s.summary.pending ? `<span class="pill orange">확인할 주문 ${won(s.summary.pending_orders)}건</span>` : '<span class="pill navy">확정 대기</span>';
/** 주문건수 (12-22 사용자: 줄이 아닌 주문건수): 주문번호가 같은 줄은 한 건, 주문번호가 없으면 줄마다 한 건. 서버 summary 와 같음 */
const countOrders = rows => new Set(rows.map((r, i) => { if ('order' in r) return r.order ?? `#${r.id}`; const no = (r.data || r).order_no; return no ? `${r.customer}|${no}` : i; })).size;
/** 검색 조건 (12-22 사용자: 추후 정산을 고치려면 검색이 필요). 띄어 쓴 낱말은 모두 들어 있어야 맞음 */
/** 주문마다 배송메세지·기사메모가 있는 카테고리 */
const MEMO_SECTIONS = ['install', 'parcel', 'return'];
const FIND = { all: '전체', recipient: '고객명', item: '품목명', order_no: '주문번호·오더번호' };
const findText = (d, k) => (k === 'all' ? [d.recipient, d.addr || d.address, d.item, d.item_code, d.type, d.order_no, d.order_no2, d.from, d.to, d.note, d.msg, d.memo] : k === 'order_no' ? [d.order_no, d.order_no2] : k === 'item' ? [d.item, d.item_code, d.type] : [d[k]]).filter(Boolean).join(' ').toLowerCase();
const findWords = q => q.toLowerCase().split(/\s+/).filter(Boolean);
let ym = '', listFind = { in: 'all', q: '' };
/** 정산 금액은 공급가액만 (1-2 사용자: 특별한 경우가 아니면 모두 공급가액) */
const moneyKpi = (label, totals, none = '', note = '') => {
  return `<div class="kpi dark"><span class="l">${label}</span><span class="v">${won(totals.reduce((a, x) => a + x.supply, 0))}<small> 원</small></span><span class="sub">${totals.length ? '공급가액' : none}</span>${note ? `<span class="sub">${note}</span>` : ''}</div>`;
};

export async function render(page, actions, rest) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">정산 검증을 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  if (rest[0] === 'new' && can('settle.edit')) return upload(page, actions, rest.slice(1).map(decodeURIComponent));
  if (Number(rest[0])) return detail(page, actions, Number(rest[0]), listFind.q && rest[1] === 'find' ? { ...listFind } : null);
  return list(page, actions);
}

/** 고객사와 카테고리를 채운 정산 만들기 주소 */
const newHref = (customer, section) => `#/partner-settlements/new/${encodeURIComponent(customer)}/${section}`;
/** 같은 고객사·카테고리에 정산이 여럿일 때 어느 파일인지 */
const fromText = s => s.partner_name || s.file_name || '';

/* ---------- 목록 ---------- */
async function list(page, actions) {
  ym ||= I.settleMonth();
  let r = await api('/partner-settlements', { query: { ym } });
  const months = [...new Set([ym, thisMonth(), lastMonth(), ...r.months])].sort().reverse();
  actions.innerHTML = `<select class="inp" data-ym aria-label="정산월" style="width:auto">${months.map(m => `<option value="${m}"${m === ym ? ' selected' : ''}>${ymText(m)}</option>`).join('')}</select>
    ${can('settle.edit') ? `<a class="btn primary" href="#/partner-settlements/new" style="text-decoration:none;color:#fff">${icon.plus}정산 만들기</a>` : ''}`;
  actions.querySelector('[data-ym]').onchange = async e => { ym = e.target.value; try { r = await api('/partner-settlements', { query: { ym } }); draw(); loadBoard(); loadWait(); } catch (err) { fail(err); } };
  let found = null, cat = '', board = { ym: '', map: new Map() }, wait = null;
  /** 직원이 추가 정산 관리와 비품 구매에 적은 것 가운데 아직 처리하지 않은 것. 담당자가 기타 정산으로 처리 (2027-01-02 사용자) */
  const loadWait = async () => { const at = ym; try { const w = await api('/partner-settlements/etc-waiting', { query: { ym: at } }); if (at !== ym || !page.isConnected) return; wait = w; const el = page.querySelector('[data-wait]'); if (el) { el.innerHTML = waitCard(); bindWait(); } } catch (e) { fail(e); } };
  const bindWait = () => page.querySelectorAll('[data-older]').forEach(b => { b.onclick = () => { const s = actions.querySelector('[data-ym]'), m = b.dataset.older; if (![...s.options].some(o => o.value === m)) s.add(new Option(ymText(m), m)); s.value = m; s.onchange({ target: s }); }; });
  function waitCard() {
    if (!wait || wait.ym !== ym) return '';
    const by = new Map(), older = Object.entries(wait.older);
    for (const x of wait.items) by.has(x.customer) ? by.get(x.customer).push(x) : by.set(x.customer, [x]);
    if (!by.size && !older.length) return '';
    const from = { supply: '비품 구매', fault: '귀책', fixed: '고정비' };
    return `<section class="card"><div class="card-h"><h2>기타 정산으로 처리할 건</h2><span class="sub">직원이 추가 정산 관리와 비품 구매에 적은 것입니다${wait.items.length ? ` · ${ymText(ym)} ${won(wait.items.length)}건` : ''}</span></div>
      ${older.length ? `<div class="card-b"><div class="notice"><div>지난 달에 처리하지 않은 추가 정산이 있습니다. ${older.map(([m, n]) => `<button type="button" class="btn sm" data-older="${m}">${ymText(m)} ${won(n)}건</button>`).join(' ')}</div></div></div>` : ''}
      ${by.size ? `<div class="scroll-x"><table class="t"><thead><tr><th>고객사</th><th>출처</th><th>날짜</th><th>내역</th><th class="r">고객사 청구</th><th>협력사 지급</th>${can('settle.edit') ? '<th></th>' : ''}</tr></thead><tbody>${[...by].sort((a, b) => a[0].localeCompare(b[0], 'ko')).map(([c, l]) => l.map((x, i) => {
        const top = x.levels.find(v => !v.tier);
        return `<tr>${i ? '' : `<td rowspan="${l.length}"><b>${esc(c)}</b><div class="sub">${l.length}건</div></td>`}<td>${from[x.src] || '추가 정산'}</td><td>${x.on ? esc(x.on.slice(5).replace('-', '/')) : '—'}</td><td class="wrap" style="min-width:180px"><b>${esc(x.text)}</b>${[x.sub, x.by && `적은 사람 ${x.by}`].filter(Boolean).map(v => `<div class="sub">${esc(v)}</div>`).join('')}</td><td class="r">${x.src === 'supply' && top ? `<span class="sub">구매 금액 ${won(top.amount)}</span>` : top ? `<b>${won(top.amount)}</b>` : x.levels.length ? '—' : '<span class="tag o">금액 없음</span>'}</td><td>${x.levels.filter(v => v.tier).map(v => `<div>${esc(v.name)} ${won(v.amount)}</div>`).join('') || '—'}</td>${can('settle.edit') && !i ? `<td rowspan="${l.length}">${x.ok ? `<a class="btn sm primary" style="color:#fff;text-decoration:none" href="${esc(newHref(c, 'etc'))}">기타 정산으로 처리</a>` : '<span class="sub">등록된 고객사 이름이 아닙니다</span>'}</td>` : ''}</tr>`;
      }).join('')).join('')}</tbody></table></div>` : ''}</section>`;
  }
  /** 항목마다 [정산없음]·[되돌리기] (2027-01-02 사용자). 남은 것이 없는지는 서버가 확인 */
  const bindPlan = () => page.querySelectorAll('[data-none]').forEach(b => { b.onclick = async () => {
    const none = b.dataset.none === '1', body = { ym, customer: b.dataset.cust, section: b.dataset.sec, none };
    b.disabled = true;
    try {
      if (!await saveNone(body)) { b.disabled = false; return; }
      toast(`${body.customer} ${r.sections[body.section]}${none ? '를 정산없음으로 처리했습니다.' : '의 정산없음을 되돌렸습니다.'}`);
      const got = await api('/partner-settlements', { query: { ym } });
      if (!page.isConnected) return;
      r = got; draw(); page.querySelector('.ps-plans').open = true; loadBoard();
    } catch (x) { b.disabled = false; fail(x); }
  }; });
  /** 고객사마다 청구건과 마감 (12-31 사용자). 정산 진행의 것을 읽어 오므로 목록을 먼저 보이고 나중에 붙임 */
  const loadBoard = async () => { const at = ym; try { const [b, w] = await Promise.all([api('/settlement-progress', { query: { ym: at } }), api('/settlement-docs/pending', { query: { ym: at, done: 1 } })]); for (const x of w.items) b.items.find(c => c.customer === x.customer)?.charges.push(billItem(x)); if (at === ym && page.isConnected && page.querySelector('.ps-plans')) { board = { ym: at, map: new Map(b.items.map(c => [c.customer, c])) }; const el = page.querySelector('.ps-plans'), was = el.open; el.outerHTML = planCard(); page.querySelector('.ps-plans').open = was; bindPlan(); } } catch { /* 목록은 그대로 */ } };
  const search = async () => { found = listFind.q ? await api('/partner-settlements/search', { query: listFind }) : null; };
  const searchCard = () => `<section class="card"><form class="ps-find" data-find role="search"><label class="sub" for="ps-q">모든 정산월에서 주문 찾기</label>
      <select class="inp" name="in" aria-label="찾을 칸">${Object.entries(FIND).map(([k, l]) => `<option value="${k}"${listFind.in === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
      <input class="inp" id="ps-q" name="q" type="search" maxlength="100" value="${esc(listFind.q)}" placeholder="고객명, 품목명, 주문번호, 오더번호">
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
  const catsOf = s => s.category ? [s.category] : Object.keys(s.summary.sections);
  const catText = s => catsOf(s).map(k => r.sections[k]).join(', ') || '—';
  /** 이 달에 정산할 것: 계약의 고객사와 항목마다 어디까지 했는지. 누르면 그 정산을 열거나 새로 시작 (엑셀 "대시보드"의 정산 진행 표) */
  function planCard() {
    const map = new Map(r.plan.map(x => [x.customer, new Map(x.sections.map(k => [k, []]))]));
    for (const s of r.items) for (const c of s.customer_list.split(', ')) { if (!map.has(c)) map.set(c, new Map()); for (const k of catsOf(s)) { const m = map.get(c); if (!m.has(k)) m.set(k, []); m.get(k).push(s); } }
    const extra = board.ym === r.ym ? board.map : new Map(), more = c => { const x = extra.get(c); return extra.size ? `<td class="wrap" style="min-width:150px">${chargePills(x?.charges || [])}</td><td>${x?.closed ? '<span class="pill navy">정산 마감</span>' : '<span class="sub">마감 전</span>'}</td>` : ''; };
    for (const [c, x] of extra) if (!map.has(c) && x.charges.length) map.set(c, new Map());
    if (!map.size) return '';
    // 파일이 여러 개면(택배사마다 하나씩) 정산마다 하나씩 보이고, 뒤에 파일을 더 올리는 [+ 파일] (12-24 사용자)
    const shut = c => !!extra.get(c)?.closed, none = (c, k) => r.none?.find(x => x.section === k && I.plain(x.customer) === I.plain(c));
    const chip = (c, k, list) => {
      const off = !list.length && none(c, k), mark = (on, l) => can('settle.edit') && !shut(c) ? `<button type="button" class="ct-link" data-none="${on}" data-cust="${esc(c)}" data-sec="${k}" aria-label="${esc(c)} ${esc(r.sections[k])} ${l}">${l}</button>` : '';
      // 이 달에 정산할 것이 없는 항목 (2027-01-02 사용자)
      if (off) return `<span class="ps-plan none" title="${esc([off.by, off.at?.slice(0, 16)].filter(Boolean).join(' · '))}">${esc(r.sections[k])} <b>정산없음</b>${mark(0, '되돌리기')}</span>`;
      const fresh = can('settle.edit') ? newHref(c, k) : '';
      if (!list.length) return `<span class="ps-plan"><${fresh ? `a href="${esc(fresh)}"` : 'span'}>${esc(r.sections[k])} <b>시작 전</b></${fresh ? 'a' : 'span'}>${r.plan.some(x => x.customer === c && x.sections.includes(k)) ? mark(1, '정산없음 처리') : ''}</span>`;
      return list.map(s => `<a href="#/partner-settlements/${s.id}" class="ps-plan ${s.status === 'confirmed' ? 'done' : 'now'}" title="${esc(s.file_name || '')}">${esc(r.sections[k])}${list.length > 1 && fromText(s) ? ` · ${esc(fromText(s))}` : ''} <b>${s.status === 'confirmed' ? '확정' : s.summary.pending ? '확인 중' : '확정 대기'}</b></a>`).join('')
        + (fresh ? `<a href="${esc(fresh)}" class="ps-plan" title="${esc(c)} ${esc(r.sections[k])} 파일 더 올리기">+ 파일</a>` : '');
    };
    const rows = [...map].sort((a, b) => a[0].localeCompare(b[0], 'ko')), skips = rows.reduce((a, [c, m]) => a + [...m].filter(([k, l]) => !l.length && none(c, k)).length, 0), all = rows.flatMap(([c, m]) => [...m].filter(([k, l]) => l.length || !none(c, k)).map(x => x[1])), done = all.filter(l => l.length && l.every(s => s.status === 'confirmed')).length;
    return `<details class="card ps-plans"${all.length > done ? ' open' : ''}><summary class="card-h"><h2>${ymText(r.ym)} 정산 진행</h2><span class="sub">확정 ${done} / 전체 ${all.length}${skips ? ` · 정산없음 ${skips}` : ''}. 카테고리를 누르면 정산을 시작하거나 이어서 합니다</span></summary><div class="scroll-x"><table class="t">${extra.size ? '<thead><tr><th>고객사</th><th>정산 카테고리</th><th>청구건</th><th><a href="#/settlement-progress">정산 진행 열기</a></th></tr></thead>' : ''}<tbody>${rows.map(([c, m]) => `<tr><td style="width:160px"><b>${esc(c)}</b></td><td class="wrap"><div class="ps-plan-list">${Object.keys(r.sections).filter(k => m.has(k)).map(k => chip(c, k, m.get(k))).join('')}</div></td>${more(c)}</tr>`).join('')}</tbody></table></div></details>`;
  }
  function draw() {
    const cats = Object.keys(r.sections).filter(k => r.items.some(s => catsOf(s).includes(k)));
    if (!cats.includes(cat)) cat = '';
    const items = r.items.filter(s => !cat || catsOf(s).includes(cat)), sum = f => items.reduce((a, s) => a + f(s.summary), 0), open = items.filter(s => s.status !== 'confirmed').length;
    const shown = STAGES.filter((_, l) => l < 5 || items.some(x => x.summary.stages.some(g => g.level === l))); // 5차 열은 5차가 있는 정산이 있을 때만
    const top = m => m.stages.filter(x => x.level === 0), gain = sum(m => top(m).reduce((a, x) => a + (x.gain ?? x.supply), 0)), bill = sum(m => m.settled_total.supply);
    page.innerHTML = searchCard() + `<div data-wait style="display:contents">${waitCard()}</div>` + planCard() + (r.items.length ? `${cats.length > 1 ? `<div class="seg" role="group" aria-label="정산 카테고리" style="align-self:flex-start">${['', ...cats].map(k => `<button type="button" data-cat="${k}" aria-pressed="${cat === k}">${k ? esc(r.sections[k]) : '전체'}</button>`).join('')}</div>` : ''}
      <section class="kpis" aria-label="정산 요약">
        <div class="kpi"><span class="l">고객사 청구</span><span class="v">${won(bill)}<small> 원</small></span><span class="sub">공급가 · 정산 ${items.length}건</span></div>
        <div class="kpi"><span class="l">계약사 손익</span><span class="v">${won(gain)}<small> 원</small></span><span class="sub">고객사 청구에서 바로 아래 협력사 지급액을 뺀 금액${bill ? ` · ${(gain / bill * 100).toFixed(1)}%` : ''}</span></div>
        <div class="kpi${open ? ' warn' : ''}"><span class="l">확정 전</span><span class="v">${open}<small> 건</small></span><span class="sub">확인할 주문 ${won(sum(m => m.pending_orders))}건</span></div>
        ${moneyKpi('확정한 고객사 청구', items.filter(s => s.status === 'confirmed').map(s => s.summary.settled_total), '확정한 정산이 없습니다')}
      </section>
      <section class="card"><div class="scroll-x"><table class="t ps ps-list"><thead><tr><th>순번</th><th>고객사</th><th>카테고리</th><th class="r">주문건수</th>${shown.map(x => `<th class="r">${x}</th>`).join('')}<th class="r">고객사 청구</th><th>상태</th>${can('settle.edit') ? '<th></th>' : ''}</tr></thead><tbody>
      ${items.map((s, i) => `<tr class="click" data-id="${s.id}" tabindex="0"><td>${i + 1}</td><td class="wrap" style="min-width:90px" title="${esc([s.file_name, s.partner_name].filter(Boolean).join(' · '))}"><b>${esc(s.customer_list)}</b></td><td class="wrap">${esc(catText(s))}${fromText(s) && items.some(x => x !== s && x.customer_list === s.customer_list && catText(x) === catText(s)) ? `<div class="sub">${esc(fromText(s))}</div>` : ''}</td><td class="r">${won(s.summary.orders)}건</td>
        ${shown.map((_, level) => stageCell(s.summary.stages.filter(x => x.level === level))).join('')}
        <td class="r"><b>${won(s.summary.settled_total.supply)}</b></td><td>${statusPill(s)}<div class="sub">${esc(s.created_name || '')} ${esc(s.created_at.slice(5, 10))}</div></td>
        ${can('settle.edit') ? `<td>${s.status === 'confirmed' ? '<span class="sub" title="확정을 해제한 뒤 삭제할 수 있습니다">확정됨</span>' : `<button type="button" class="btn sm warn" data-del="${s.id}" aria-label="${esc(s.customer_list)} ${esc(catText(s))} 정산 삭제">삭제</button>`}</td>` : ''}</tr>`).join('')}</tbody></table></div>
        <div class="sub" style="padding:12px 16px;border-top:1px solid var(--line)">단계마다 받는 금액(공급가)과, 다음 단계에 주고 남는 손익입니다. "—"는 계약에 없거나 동급이라 일하지 않은 단계입니다. 확인할 주문과 제외한 주문은 금액에 들어 있지 않습니다.</div></section>`
      : `<section class="card"><div class="empty">${ymText(r.ym)}에 만든 정산이 없습니다.${can('settle.edit') ? ' 위 [정산 만들기]를 눌러 카테고리를 정하고 정산서를 등록하세요.' : ''}</div></section>`);
    page.querySelectorAll('[data-cat]').forEach(b => { b.onclick = () => { cat = b.dataset.cat; draw(); }; });
    bindSearch(); bindWait(); bindPlan();
    page.querySelectorAll('[data-del]').forEach(b => { b.onclick = async e => {
      e.stopPropagation();
      const s = r.items.find(x => x.id === Number(b.dataset.del));
      if (!confirm(`${s.customer_list} ${ymText(s.ym)} ${catText(s)} 정산(주문 ${won(s.summary.orders)}건)을 삭제할까요? 처리한 내용도 함께 지워지며 되돌릴 수 없습니다.${s.original ? ' 보관한 원본 파일은 남습니다.' : ''}`)) return;
      b.disabled = true;
      try { await api(`/partner-settlements/${s.id}`, { method: 'DELETE' }); toast('삭제했습니다.'); } catch (err) { fail(err); }
      try { r = await api('/partner-settlements', { query: { ym } }); draw(); loadWait(); } catch (err) { fail(err); }
    }; });
    page.querySelectorAll('[data-id]').forEach(tr => {
      tr.onclick = () => { location.hash = `#/partner-settlements/${tr.dataset.id}`; };
      tr.onkeydown = e => { if (e.key === 'Enter' && e.target === tr) tr.onclick(); };
    });
  }
  if (listFind.q) await search();
  draw(); loadBoard(); loadWait();
}
/** 목록 한 칸: 업체마다 받는 금액과 손익. 마지막 단계는 다음에 줄 곳이 없어 지급액만 */
const stageCell = list => !list.length ? '<td class="r"><span class="sub">—</span></td>' : `<td class="r">${list.map(x => `<span class="sub">${esc(x.name)}</span><div><b>${won(x.supply)}</b></div><span class="sub${x.gain < 0 ? ' o' : ''}">${x.gain == null ? (x.level ? '지급액' : '하불 없음') : `손익 ${won(x.gain)}${x.supply ? `<br>${(x.gain / x.supply * 100).toFixed(1)}%` : ''}`}</span>`).join('<br>')}</td>`;

/* ---------- 정산 만들기: 카테고리를 먼저 정하고 원자료 올리기 (12-22 사용자) ---------- */
async function upload(page, actions, [customer0, section0]) {
  const S = await api('/partner-settlements/setup'), CATS = Object.entries(S.sections);
  const st = { ym: ym || I.settleMonth(), cats: new Set(S.sections[section0] ? [section0] : []), partner: '', customer: S.customers.includes(customer0) ? customer0 : '', courier: '', file: null, book: null, sheets: [], format: null, name: '', map: { ...S.customer_maps }, busy: false };
  actions.innerHTML = '<a class="btn" href="#/partner-settlements" style="text-decoration:none">목록</a>';
  page.innerHTML = `<section class="card"><div class="card-h"><h2>1. 정산 업무</h2></div><div class="card-b">
      <div class="field" role="group" aria-label="정산 카테고리">정산 카테고리<div class="ps-cats">${CATS.map(([k, l]) => `<button type="button" class="btn" data-pick-cat="${k}" aria-pressed="${st.cats.has(k)}">${esc(l)}</button>`).join('')}</div></div>
      <div class="grid g3"><label class="field">정산월<input class="inp" type="month" data-ym value="${st.ym}"></label>
      <label class="field">고객사명 (필수)<select class="inp" data-customer aria-label="고객사명">${nameOptions(S.customers, st.customer, '고객사명 입력')}</select></label>
      <div class="field"><div class="ps-none"><span>청구 협력사명 (필수)</span><span data-none-box></span></div><select class="inp" data-partner aria-label="청구 협력사명">${nameOptions(S.partners, '', '협력사명 입력')}</select><span class="sub" data-partner-note></span></div></div>
      <span class="sub">고객사와 카테고리마다 정산이 한 건씩 만들어집니다. 택배사가 여럿이면 파일마다 따로 올려 주세요. 먼저 만든 정산은 그대로 남고, 정산서 출력에서 합쳐집니다. 고객사 청구 금액과 1~5차 협력사 지급 금액은 등록한 계약으로 계산합니다.</span></div></section>
    <div data-sheet-card></div>
    <div data-bills></div>
    <div data-stock></div>
    <div data-etc></div>
    <section class="card"><div class="card-h"><h2>2. 정산서 등록</h2><span class="sub" data-or></span></div><div class="card-b"><label class="drop-box"><b>정산서 엑셀 파일을 여기에 끌어다 놓으세요</b><span class="sub">눌러서 골라도 됩니다 · .xlsx, .csv</span><input type="file" data-file accept=".xlsx,.csv" aria-label="정산서 엑셀 파일"></label><span class="sub">${KEEP_NOTE} 입출고비의 연락처와 전체 주소는 암호화해 저장하고 화면에는 가려서 보여 줍니다. 그 밖의 정산에는 전화번호와 상세 주소를 저장하지 않고, 권역을 정하는 데 필요한 주소 앞부분만 남깁니다. 배송메세지와 기사메모에 적힌 전화번호, 현관 비밀번호, 동·호수는 가려서 저장합니다.</span></div></section>
    <div data-body class="stack-cards"></div>`;
  const $ = q => page.querySelector(q), body = $('[data-body]');
  /** 양식 이름: 카테고리마다 따로 저장되게 */
  const autoName = () => [st.customer, CATS.filter(([k]) => st.cats.has(k)).map(x => x[1]).join('·'), '양식'].filter(Boolean).join(' ');
  /** 청구데이터에서 가져오기. 고객사와 카테고리를 정하면 가져올 것이 있는지 바로 보여 줌 */
  const FROM_BILL = ['parcel', 'return', 'transport'];
  let asked = 0, askedSheet = 0;
  const stock = stockCard({ box: $('[data-stock]'), st, finish, note: t => { $('[data-or]').textContent = t; } });
  const etc = etcCard({ box: $('[data-etc]'), st, finish }); // 파일 없이 보관료 계산, 기타 정산 적기 (2027-01-02 사용자)
  /** 구글 시트에서 가져오기 (12-31 사용자): 연결한 고객사의 택배비·반품비만 */
  async function sheet() {
    const box = $('[data-sheet-card]'), turn = ++askedSheet;
    let r;
    try { r = await api('/partner-settlements/sheet', { query: { ym: st.ym, customer: st.customer } }); } catch (e) { if (turn === askedSheet) toast(errText(e), true); return; }
    if (turn !== askedSheet) return;
    const link = actions.querySelector('[data-sheet-link]');
    if (r.sheet.can && !link) { actions.insertAdjacentHTML('afterbegin', `<button type="button" class="btn" data-sheet-link>${icon.link}구글 시트 연결</button>`); actions.querySelector('[data-sheet-link]').onclick = () => sheetConnect(S.customers, sheet).catch(fail); }
    const items = r.items.filter(x => st.cats.has(x.section));
    box.innerHTML = '';
    if (!items.length) return false;
    const n = items.reduce((a, x) => a + x.cnt, 0), made = items.filter(x => x.made && x.cnt);
    box.innerHTML = `<section class="card"><div class="card-h"><h2>2. 구글 시트에서 가져오기</h2><span class="sub">${esc(r.sheet.title || SHEET.name)} · ${ymText(st.ym)} · ${sheetTime(r.sheet)}</span></div>
      <div class="scroll-x"><table class="t"><thead><tr><th>카테고리</th><th class="r">가져올 주문</th><th class="r">청구데이터와 운송장번호가 맞는 주문</th><th class="r">이미 정산에 넣은 주문</th></tr></thead><tbody>${items.map(x => `<tr><td><b>${esc(S.sections[x.section])}</b></td><td class="r">${won(x.cnt)}건</td><td class="r">${won(x.bills)}건</td><td class="r">${x.used ? `${won(x.used)}건` : '—'}</td></tr>`).join('')}</tbody></table></div>
      <div class="card-b">${r.sheet.stale ? '<div class="notice">구글 시트에서 3시간 넘게 자료가 오지 않았습니다. 최근에 고친 내용이 빠져 있을 수 있습니다.</div>' : ''}${r.sheet.skipped ? `<div class="notice">시트에서 일자를 읽지 못한 줄이 ${won(r.sheet.skipped)}개 있어 빠졌습니다. 시트의 일자 칸을 확인해 주세요.</div>` : ''}${made.length ? `<div class="notice">${esc(made.map(x => S.sections[x.section]).join(', '))} 정산이 이미 있습니다. 시트에 늘어난 주문만 더하려면 그 정산을 열어 [시트와 맞추기]를 누르세요. 여기서 만들면 한 건이 추가됩니다.</div>` : ''}
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><button type="button" class="btn primary" data-sheet-pull${n ? '' : ' disabled'}>${n ? `${won(n)}건 가져와 정산 만들기` : '새로 가져올 주문이 없습니다'}</button><span class="sub">정산은 계약 단가로 계산하고, 시트의 청구단가와 택배사 청구데이터는 대조에만 씁니다</span></div></div></section>`;
    const btn = box.querySelector('[data-sheet-pull]');
    btn.onclick = async () => {
      btn.disabled = true;
      try { finish(await api('/partner-settlements/sheet', { method: 'POST', body: { ym: st.ym, customer: st.customer, sections: items.map(x => x.section) } })); }
      catch (e) { toast(errText(e), true); sheet(); }
    };
    return true;
  }
  /** 이 달에 정산할 것이 없는 항목을 파일과 협력사명 없이 처리 (2027-01-02 사용자 "청구협력사명 위에 정산없음 버튼으로") */
  let nones = { ym: '', items: [] }, askedNone = 0;
  async function noneBox(fresh = false) {
    const box = $('[data-none-box]'), turn = ++askedNone;
    if (!can('settle.edit') || !st.ym) { box.innerHTML = ''; return; }
    if (fresh || nones.ym !== st.ym) {
      const at = st.ym;
      try { const r = await api('/partner-settlements/none', { query: { ym: at } }); if (turn !== askedNone) return; nones = { ym: at, items: r.items }; } catch (e) { if (turn === askedNone) fail(e); return; }
    }
    const cats = CATS.filter(([k]) => st.cats.has(k)), off = cats.filter(([k]) => st.customer && nones.items.some(x => x.section === k && I.plain(x.customer) === I.plain(st.customer))), left = cats.filter(x => !off.includes(x));
    box.innerHTML = (off.length ? `<span class="pill red">${esc(off.map(x => x[1]).join('·'))} 정산없음</span><button type="button" class="ct-link" data-none-go="0">되돌리기</button>` : '') + (left.length || !cats.length ? '<button type="button" class="btn sm" data-none-go="1">정산없음</button>' : '');
    box.querySelectorAll('[data-none-go]').forEach(b => { b.onclick = async () => {
      const none = b.dataset.noneGo === '1', list = none ? left : off, body = { ym: st.ym, customer: st.customer, none };
      if (!list.length || !st.customer) { toast(!list.length ? '정산 카테고리를 먼저 선택해 주세요.' : '고객사명을 먼저 적어 주세요.', true); return; }
      b.disabled = true;
      const done = [];
      let bad = null;
      for (const [k, l] of list) try { if (await saveNone({ ...body, section: k })) done.push(l); } catch (e) { bad = e; break; }
      await noneBox(true);
      if (bad) fail(bad); else if (done.length) toast(`${body.customer} ${ymText(body.ym)} ${done.join('·')}${none ? ' 정산없음으로 처리했습니다.' : '의 정산없음을 되돌렸습니다.'}`);
    }; });
  }
  async function bills() {
    noneBox();
    const linked = sheet(), box = $('[data-bills]'), sections = FROM_BILL.filter(k => st.cats.has(k)), turn = ++asked;
    box.innerHTML = ''; $('[data-or]').textContent = ''; stock(); etc();
    if (!sections.length || !st.customer || !st.ym || !can('transport.amount.sale') || !can('transport.amount.purchase')) return;
    // 택배비와 반품비는 따로 정산하므로, 하나만 골랐을 때 다른 쪽에 남은 건을 알려 줌
    const twin = sections.includes('parcel') === sections.includes('return') ? '' : sections.includes('parcel') ? 'return' : 'parcel';
    let items, left;
    try { ({ items } = await api('/partner-settlements/bills', { query: { ym: st.ym, customer: st.customer, sections: [...sections, twin].filter(Boolean).join(',') } })); left = items.find(x => x.section === twin); items = items.filter(x => x.section !== twin); } catch (e) { if (turn === asked) toast(errText(e), true); return; }
    if (turn !== asked || ![...items, left].some(x => x && (x.cnt || x.used || x.extra_cnt || x.trips?.exists || x.trips?.hold || x.trips?.away))) return; // 그사이 다른 것을 골랐으면 버림
    const trans = items.find(x => x.trips)?.trips, from = trans ? '수송 정산과 청구데이터에서' : '청구데이터에서';
    $('[data-or]').textContent = `${from} 가져오지 않고 엑셀로 올릴 때`;
    const made = items.filter(x => x.made && (x.cnt || x.extra_cnt || x.trips?.cnt)), count = () => items.reduce((a, x) => a + x.cnt + (x.trips?.cnt || 0), 0) + box.querySelectorAll('[data-extra]:checked').length;
    box.innerHTML = `<section class="card"><div class="card-h"><h2>2. ${from} 가져오기</h2><span class="sub">${esc(st.customer)} · ${ymText(st.ym)}</span></div>
      <div class="scroll-x"><table class="t"><thead><tr><th>카테고리</th><th>가져올 자료</th><th class="r">건수</th><th class="r">금액 (공급가)</th><th class="r">이미 정산에 넣은 건</th></tr></thead><tbody>${items.map(x => `${x.trips ? `<tr><td><b>${esc(S.sections[x.section])}</b></td><td class="wrap">수송 정산 · 우리가 등록한 배차</td><td class="r">${won(x.trips.cnt)}건</td><td class="r">${won(x.trips.sale)}</td><td class="r">${x.trips.used ? `${won(x.trips.used)}건` : '—'}</td></tr>` : ''}<tr><td><b>${esc(S.sections[x.section])}</b></td><td class="wrap">${x.trips ? '청구데이터 중 배차가 없는 운행 · ' : ''}${x.cnt || x.used ? (x.side === 'buy' ? `협력사 정산서(매입)${x.carriers.length ? ` · ${esc(x.carriers.join(', '))}` : ''}` : '고객사 정산서(매출) · 협력사 정산서가 없어 대신 씁니다') : `<span class="sub">${x.trips ? '없음' : '올려 둔 정산서가 없습니다'}</span>`}</td><td class="r">${won(x.cnt)}건</td><td class="r">${won(x.supply)}</td><td class="r">${x.used ? `${won(x.used)}건` : '—'}</td></tr>`).join('')}</tbody></table></div>
      ${items.filter(x => x.extra_cnt).map(x => `<details class="ps-extra"><summary>고객사 정산서에만 있는 ${esc(S.sections[x.section])} ${won(x.extra_cnt)}건 확인</summary><span class="sub">협력사 정산서에서 짝을 찾지 못했습니다. 장소 표기만 다른 같은 운행이면 두 번 청구되니, 정말 빠진 것만 골라 주세요.${x.extra_cnt > x.extra.length ? ` ${won(x.extra.length)}건까지만 보입니다.` : ''}</span>
        <div class="scroll-x"><table class="t ps"><thead><tr><th></th><th>일자</th><th>번호</th><th>구간·품목명</th><th>타입·톤수</th><th class="r">공급가</th></tr></thead><tbody>${x.extra.map(e => `<tr><td><input type="checkbox" data-extra="${e.id}" aria-label="${esc(e.date || '')} 함께 가져오기"></td><td>${esc(e.date?.slice(5) || '—')}</td><td>${esc(e.no || '—')}</td><td class="wrap">${esc([e.from, e.via, e.to].filter(Boolean).join(' → ') || e.item || '—')}</td><td>${esc(e.size || '—')}</td><td class="r">${won(e.supply)}</td></tr>`).join('')}</tbody></table></div></details>`).join('')}
      <div class="card-b">${left?.cnt ? `<div class="notice">${esc(S.sections[twin])}로 나눠 둔 ${won(left.cnt)}건(${won(left.supply)}원)이 있습니다. 함께 만들려면 위에서 [${esc(S.sections[twin])}]도 선택하세요.</div>` : ''}${made.length ? `<div class="notice">${esc(made.map(x => S.sections[x.section]).join(', '))} 정산이 이미 있습니다. 더 만들면 아직 넣지 않은 건으로 한 건이 추가됩니다.</div>` : ''}${trans?.hold ? `<div class="notice">비슷한 배차가 있어 같은 운행인지 정해야 하는 청구데이터 ${won(trans.hold)}건은 두 번 들어가지 않게 빼 두었습니다. <a href="#/carrier-bills/match/${st.ym}">배차와 맞추기</a>에서 정한 뒤 다시 여세요.</div>` : ''}${trans?.away ? `<div class="notice">청구데이터 ${won(trans.away)}건은 이은 배차가 다른 달이거나 당사 귀책이거나 청구처가 달라 넣지 않았습니다. <a href="#/carrier-bills/match/${st.ym}">배차와 맞추기</a>에서 볼 수 있습니다.</div>` : ''}<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><button type="button" class="btn primary" data-pull></button><span class="sub">${trans ? '배차는 수송 정산의 운임으로, 배차가 없는 운행은 계약 단가로 계산합니다' : '금액은 참고로만 쓰고, 정산은 계약 단가로 계산합니다'}</span></div></div></section>`;
    linked.then(on => { if (on && turn === asked) box.querySelector('.card-b')?.insertAdjacentHTML('afterbegin', '<div class="notice">이 고객사는 위의 구글 시트에서 먼저 가져오세요. 같은 운송장번호는 시트 주문에 이어지고, 그 뒤 여기에 남는 건은 시트에 없는 운송장입니다.</div>'); });
    const btn = box.querySelector('[data-pull]'), label = () => { const n = count(); btn.disabled = !n; btn.textContent = n ? `${won(n)}건 가져와 정산 만들기` : '새로 가져올 건이 없습니다'; };
    box.querySelectorAll('[data-extra]').forEach(c => { c.onchange = label; });
    label();
    btn.onclick = async () => {
      btn.disabled = true;
      try { finish(await api('/partner-settlements/bills', { method: 'POST', body: { ym: st.ym, customer: st.customer, sections, extra: [...box.querySelectorAll('[data-extra]:checked')].map(c => Number(c.dataset.extra)) } })); }
      catch (e) { toast(errText(e), true); if (e.status === 409) bills(); else label(); }
    };
  }
  /** 만든 정산으로. 여러 건이면 목록 */
  function finish(r) {
    ym = st.ym;
    if (r.ids.length > 1) toast(`정산 ${r.ids.length}건을 만들었습니다. 카테고리마다 확인해 주세요.`);
    location.hash = r.ids.length > 1 ? '#/partner-settlements' : `#/partner-settlements/${r.id}`;
  }
  $('[data-ym]').onchange = e => { st.ym = e.target.value; bills(); };
  // 두 칸 모두 이름을 직접 적음 (12-24 사용자). 둘 다 등록된 이름만 (12-31 사용자), 필수 (12-26 사용자)
  const full = o => S.full_names[o.value] || '';
  const partnerNote = () => { $('[data-partner-note]').textContent = '계약에 없는 업체도 거래처 관리에 등록되어 있으면 적을 수 있습니다. 파일에 적힌 금액은 참고로만 대조합니다'; };
  combo($('[data-customer]'), { extra: full });
  combo($('[data-partner]'), { extra: full });
  partnerNote();
  $('[data-partner]').onchange = e => { st.partner = e.target.value; partnerNote(); stock.partner(); if (st.book && !st.touched) useBest(); draw(); };
  $('[data-customer]').onchange = e => { st.customer = e.target.value; if (st.book && !st.touched) useBest(); draw(); bills(); };
  page.querySelectorAll('[data-pick-cat]').forEach(b => { b.onclick = () => {
    const k = b.dataset.pickCat;
    st.cats.has(k) ? st.cats.delete(k) : st.cats.add(k);
    b.setAttribute('aria-pressed', st.cats.has(k));
    if (st.book) { useBest(); draw(); }
    bills();
  }; });
  bills();
  $('[data-file]').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    body.innerHTML = '<section class="card"><div class="empty">파일을 읽는 중입니다.</div></section>';
    try {
      if (!/\.(xlsx|csv)$/i.test(f.name)) throw new Error('엑셀 통합 문서(.xlsx)로 저장한 파일만 올릴 수 있습니다. 엑셀에서 [다른 이름으로 저장] 후 다시 골라 주세요.');
      st.book = (await readBook(f)).filter(s => s.rows.some(r => r.some(c => String(c).trim())));
      st.file = f.name; st.raw = f; st.touched = false;
      // 파일의 머리글, 이름과 명세표에서 청구 협력사명·고객사명·정산월 짐작
      const texts = [f.name, ...I.guessBook(st.book).filter(s => s.section === 'statement').flatMap(s => s.rows.flat())];
      st.courier = I.courierByHeads(st.book.flatMap(s => s.rows.slice(0, 30).flat()));
      const partner = st.courier ? S.partners.find(n => I.plain(n) === st.courier) || st.courier : I.findName(S.partners.filter(c => I.plain(c) !== I.plain(st.customer)), texts), customer = I.findName(S.customers.filter(c => I.plain(c) !== I.plain(partner)), [f.name]);
      if (partner && !st.partner) {
        const box = $('[data-partner]');
        if (![...box.options].some(o => o.value === partner)) box.add(new Option(partner, partner));
        box.value = st.partner = partner; partnerNote();
      }
      if (customer && !st.customer) $('[data-customer]').value = st.customer = customer;
      const m = /(?:20)?(\d\d)\s*년\s*(\d{1,2})\s*월/.exec(f.name) || /(?<!\d)20(\d\d)[-._ ]?(0[1-9]|1[0-2])\s*월?(?!\d)/.exec(f.name), only = m ? null : /(?<!\d)(1[0-2]|0?[1-9])\s*월/.exec(f.name);
      if (m && m[2] >= 1 && m[2] <= 12) $('[data-ym]').value = st.ym = `20${m[1]}-${pad(m[2])}`;
      else if (only) { // 연도 없이 "10월"만 있으면 가장 가까운 지난 10월
        const [y, now] = thisMonth().split('-').map(Number);
        $('[data-ym]').value = st.ym = `${Number(only[1]) > now ? y - 1 : y}-${pad(only[1])}`;
      }
      useBest();
      draw();
      bills();
    } catch (err) { st.book = null; body.innerHTML = ''; e.target.value = ''; fail(err); }
  };
  /** 저장한 양식이 맞으면 그대로, 없으면 머리글로 짐작. 고른 카테고리가 아닌 시트는 읽지 않음 */
  function useBest() {
    const fileWay = { 입고: 'in', 출고: 'out' }[I.wayOf(st.file)] || '', other = f => { const w = I.formatWay(f.config); return fileWay && w && w !== fileWay; }; // 입고 파일의 양식을 출고 파일에 쓰지 않음 (2027-01-02)
    const mine = S.formats.filter(f => (f.config.sheets || []).some(c => st.cats.has(c.section)) && !other(f)), hit = st.cats.size ? I.findFormat(st.book, mine, st.partner) : null;
    st.format = hit?.f || null;
    const guess = I.guessBook(st.book), sheets = hit ? hit.r.sheets : guess;
    if (hit) sheets.forEach((x, i) => { if (!x.section && st.cats.has(guess[i].section) && !sheets.some(y => y.section === guess[i].section)) sheets[i] = guess[i]; }); // 양식에 없던 카테고리를 더 고르면 그 시트는 머리글로 짐작
    st.sheets = pickCats(sheets);
    const way = I.wayOf(st.file); // 시트 이름으로 모르면 파일 이름으로. 입고 파일의 양식이 출고 파일에 맞아도 출고로 (2027-01-02)
    if (way) for (const s of st.sheets) if (s.section === 'handling' && s.move !== 'both' && s.move !== 'none' && !I.wayOf(s.name)) s.move = way === '입고' ? 'in' : 'out';
    st.name = hit && I.plain(hit.f.partner_name) === I.plain(st.partner) ? hit.f.name : autoName();
  }
  function pickCats(sheets) {
    const only = st.cats.size === 1 ? [...st.cats][0] : '';
    const same = (a, b) => I.FIELDS[a] === I.FIELDS[b];
    for (const s of sheets) if (I.FIELDS[s.section] && !st.cats.has(s.section)) {
      const twin = [...st.cats].find(k => same(k, s.section)); // 반품비는 택배 시트, 도급비는 기타 시트와 칸이 같음
      if (twin) { s.returns = twin === 'parcel' && s.section === 'return'; s.section = twin; } // 택배비만 골랐어도 반품 시트의 줄은 반품비로
      else I.setSection(s, '');
    }
    const open = sheets.filter(s => !s.hidden && s.section !== 'statement');
    if (only && !sheets.some(s => s.section === only) && open.length === 1) I.setSection(open[0], only); // 시트가 하나뿐이면 고른 카테고리로 읽음
    return sheets;
  }
  const read = () => {
    const parts = st.sheets.map(s => ({ s, ...I.extract(s, st.customer) }));
    return { parts, rows: parts.flatMap(p => p.rows), bad: parts.flatMap(p => p.bad) };
  };
  const erpName = raw => { const n = st.map[raw] || raw; return S.customers.find(c => I.plain(c) === I.plain(n)) || ''; };

  function draw() {
    if (!st.book) return;
    if (!st.cats.size) { body.innerHTML = '<section class="card"><div class="empty">위에서 정산 카테고리를 먼저 선택하세요.</div></section>'; return; }
    const { parts, rows, bad } = read(), free = st.sheets.filter(I.noAmount).map(s => s.name), supply = I.supplyOf(rows), stated = I.statementSupply(st.sheets), lack = [...st.cats].filter(k => !st.sheets.some(s => s.section === k));
    const split = CATS.map(([k]) => [k, parts.filter(p => p.rows.some(r => r.section === k))]).filter(x => x[1].length > 1), docName = k => k === 'etc' ? '기타정산' : S.sections[k];
    const raws = [...new Set(rows.map(r => r.customer))], lost = raws.filter(c => !erpName(c));
    const need = [st.customer ? '' : '고객사명', st.partner ? '' : '청구 협력사명'].filter(Boolean), parcels = rows.filter(r => I.FIELDS[r.section] === I.FIELDS.parcel), pays = {};
    for (const r of parcels) if (r.pay) { const k = I.payName(r.pay, st.partner); pays[k] = (pays[k] || 0) + 1; }
    const noPays = parcels.filter(r => !r.pay).length, paid = Object.entries(pays).map(([k, n]) => `${k} ${won(n)}건`).join(', ');
    // 청구율은 택배사 이름과 지불조건으로 정하므로 올리기 전에 보여 줌 (12-26 사용자)
    const payNote = !parcels.length ? '' : (paid ? `<div class="notice navy">지불조건: ${esc(paid)}</div>` : '')
      + (noPays ? `<div class="notice">지불조건이 없는 주문 ${won(noPays)}건은 청구율을 적용하지 않고 전액으로 계산합니다. 파일에 있으면 위의 열 지정에서 지불조건 열을 골라 주세요.</div>` : '')
      + (st.courier && st.partner && !I.plain(st.partner).includes(st.courier) ? `<div class="notice">${esc(st.courier)} 파일인데 청구 협력사명이 ${esc(st.partner)}입니다. 택배사 이름이 아니면 신용·착불 청구율을 적용하지 못합니다.</div>` : '');
    const missing = st.sheets.filter(s => I.FIELDS[s.section]).flatMap(s => I.FIELDS[s.section].filter(f => f[3] && s.cols[f[0]] == null && !(f[0] === 'amount' && s.cols.unit != null)).map(f => `${s.name}: ${f[1]}`));
    // 메모가 하나도 없이 올라가면 단순배송 같은 구분을 정할 수 없음 (12-24 사용자 "아직도 이렇게 뜨는데"). 여기서 바로 열을 고르게 함
    const blank = st.sheets.filter(s => MEMO_SECTIONS.includes(s.section) && s.rows.length > s.header + 1 && !I.filled(s, 'msg') && !I.filled(s, 'memo'));
    const memoCard = s => {
      const like = I.memoLike(s), heads = s.rows[s.header] || [], name = c => `${colName(c)}열 ${String(heads[c] ?? '').trim().slice(0, 30) || '(머리글 없음)'}`, all = Array.from({ length: Math.min(200, Math.max(...s.rows.slice(0, 30).map(r => r.length))) }, (_, c) => c).filter(c => like.includes(c) || String(heads[c] ?? '').trim());
      const pick = (k, l) => `<label class="field" style="flex:1 1 200px">${l} 열<select class="inp" data-memo-col="${st.sheets.indexOf(s)}:${k}"><option value="">고르세요</option>${[...like, ...all.filter(c => !like.includes(c))].map(c => `<option value="${c}"${s.cols[k] === c ? ' selected' : ''}>${esc(name(c))}${like.includes(c) ? ' (메모처럼 보임)' : ''}</option>`).join('')}</select></label>`;
      return `<div class="notice" style="display:block" data-memo-card><b>${esc(s.name)} 시트에서 배송메세지와 기사메모를 ${s.cols.msg != null || s.cols.memo != null ? '찾았지만 모두 비어 있습니다' : '찾지 못했습니다'}.</b> 이대로 올리면 단순배송 같은 구분을 정할 수 없습니다. 메모가 적힌 열을 골라 주세요. 하나만 있으면 하나만 고르면 됩니다.<div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:10px">${pick('msg', '배송메세지')}${pick('memo', '기사메모')}</div></div>`;
    };
    const noCols = s => [['msg', '배송메세지'], ['memo', '기사메모'], ...(s.section === 'install' ? [['cod', '착불비']] : [])].filter(([k]) => s.cols[k] == null).map(x => x[1]);
    const unread = st.sheets.filter(s => MEMO_SECTIONS.includes(s.section) && !blank.includes(s) && noCols(s).length).map(s => `${s.name}: ${noCols(s).join(', ')}`), phones = st.sheets.filter(I.phoneOrders).map(s => s.name);
    // 저장한 양식을 만들 때는 없던 열(사다리차, 통행료, 착불비 …). 금액이 달라지므로 저절로 넣지 않고 물어봄
    const fresh = st.format ? st.sheets.filter(s => I.FIELDS[s.section]).flatMap(s => Object.entries(I.guessCols(s.section, s.rows[s.header])).filter(([k, i]) => ['cod', ...I.EXTRA_KEYS].includes(k) && s.cols[k] == null && !Object.values(s.cols).includes(i)).map(([k, i]) => ({ s, k, i }))) : [];
    // 일별 파레트 보관비 (2027-01-02 사용자)
    const dailies = parts.filter(p => p.info), offDay = dailies.flatMap(p => p.rows.flatMap(r => r.daily.map(d => d[0]))).find(d => !d.startsWith(st.ym)), lastDay = new Date(Number(st.ym.slice(0, 4)), Number(st.ym.slice(5)), 0).getDate();
    const dailyNote = dailies.map(({ s, rows: list, info }) => { const n = new Set(list.flatMap(r => r.daily.map(d => d[0]))).size, twice = list.filter(r => r.factor);
      return `<div class="notice navy"><b>${esc(s.name)}</b> 시트를 일자별 재고로 읽었습니다: 품목 ${list.length}개, ${n}일. 파일의 청구합계는 ${won(Math.round(info.billed))}원${info.fee ? ` (1파렛트 하루 ${won(info.fee)}원)` : ''}입니다. 정산 금액은 계약 단가로 다시 계산합니다.${twice.length ? ` 파일에서 배수로 청구한 품목: ${esc(twice.map(r => `${r.item} ${r.factor}배`).join(', '))}` : ''}</div>`
        + (!offDay && n < lastDay ? `<div class="notice">일자별 재고가 ${n}일뿐입니다. ${Number(st.ym.slice(5))}월은 ${lastDay}일까지 있습니다. 빠진 날은 보관료에 들어가지 않습니다.</div>` : '')
        + (info.breaks.length ? `<div class="notice">재고가 이어지지 않는 곳이 ${info.breaks.length}곳 있습니다: ${esc(info.breaks.slice(0, 5).join(' / '))}${info.breaks.length > 5 ? ' …' : ''}</div>` : ''); }).join('')
      + (offDay ? `<div class="notice">일자별 재고에 ${esc(offDay)}이 있어 정산월 ${esc(st.ym)}과 맞지 않습니다. 위의 정산월을 확인해 주세요. 정산월이 맞다면 엑셀이 파일을 열 때 달을 오늘 날짜로 다시 계산한 것일 수 있습니다. 엑셀의 정산월 칸(정산서 시트)에 그 달의 날짜를 직접 적고 저장한 뒤 다시 올려 주세요.</div>` : '');
    // 입출고비 시트마다 입고·출고 (2027-01-02 사용자)
    const moving = st.sheets.some(s => s.section === 'handling'), unset = st.sheets.filter(s => s.section === 'handling' && !s.move).map(s => s.name), same = I.sameMoves(parts);
    const vague = parts.filter(p => p.s.section === 'handling' && p.s.move === 'both').map(p => [p.s.name, p.rows.filter(r => !r.inout).length]).filter(x => x[1]);
    // 말없이 빠지는 줄이 없게 (2027-01-02)
    const lines = list => `${list.slice(0, 12).join(', ')}${list.length > 12 ? ' …' : ''}행`, skips = parts.flatMap(p => Object.keys(I.SKIPS).map(why => ({ name: p.s.name, why, list: (p.skipped || []).filter(x => x.why === why).map(x => x.line) }))).filter(x => x.list.length);
    const noItem = parts.filter(p => p.s.section === 'handling' && p.rows.length && (!I.filled(p.s, 'item') || !I.filled(p.s, 'item_code'))).map(p => ({ name: p.s.name, both: !I.filled(p.s, 'item') && !I.filled(p.s, 'item_code'), what: [!I.filled(p.s, 'item') && '품목명', !I.filled(p.s, 'item_code') && '품목코드'].filter(Boolean).join('과 ') }));
    // 일자·수량이 모두 비면 재고와 금액을 계산할 수 없어 막음. 파일에 날짜가 아예 없으면 알리기만 함 (2027-01-02)
    const moves = parts.filter(p => p.s.section === 'handling'), noDay = moves.filter(p => p.rows.length && !p.rows.some(r => r.date)), dayless = noDay.filter(p => !I.dayCols(p.s).length), stopDay = noDay.filter(p => !dayless.includes(p));
    const stopQty = moves.filter(p => I.noAmount(p.s) && p.s.rows.length > p.s.header + 1 && !p.rows.some(r => r.qty || r.plt));
    const noWork = moves.filter(p => p.rows.length && p.s.move !== 'in' && !['type', 'msg', 'memo', 'note', 'mall'].some(k => I.filled(p.s, k)));
    const dayCard = ({ s }) => `<div class="notice" style="display:block"><b>${esc(s.name)} 시트의 [일자] 칸에 ${s.cols.date == null ? '열을 골라 주세요' : '고른 열에 날짜가 없습니다'}.</b> 일자가 없으면 재고와 보관료를 계산할 수 없어 정산을 만들 수 없습니다. 날짜가 적힌 열:<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">${I.dayCols(s).map(c => `<button type="button" class="btn sm" data-day="${st.sheets.indexOf(s)}:${c}">${colName(c)}열 ${esc(String(s.rows[s.header][c]).trim().slice(0, 30))}</button>`).join('')}</div></div>`;
    /** 어느 열을 일자로 읽는지 늘 보여 줌. 양식이나 직원이 고른 열은 그대로 쓰고, 빈 열이라 저절로 바꿨을 때만 주황 (어느 날짜가 실제 출고일인지는 고객사마다 다름: 2027-01-02 글로벌심층수는 주문수집일이 재고와 맞음) */
    const dayInfo = ({ s, rows }) => {
      const head = c => String(s.rows[s.header][c] ?? '').trim(), at = s.cols.date, auto = s.day && s.day.at === at, list = rows.map(r => r.date).filter(Boolean).sort(), out = list.filter(d => d.slice(0, 7) !== st.ym).length, d = v => v.slice(5).replace('-', '/'), rest = I.dayCols(s).filter(c => c !== at);
      return `<div class="notice${auto ? '' : ' navy'}" style="display:block">${auto && s.day.was ? `${esc(s.day.was)} 열에 날짜가 없습니다. ` : ''}${esc(s.name)} 시트는 <b>${esc(head(at))}</b> 열을 일자로 읽었습니다 (${d(list[0])}~${d(list.at(-1))}${out ? `, 정산월이 아닌 날짜 ${won(out)}건` : ''}). 일별 재고와 보관료는 이 일자로 계산합니다.${rest.length ? `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px"><span>다른 날짜로 바꾸기</span>${rest.map(c => `<button type="button" class="btn sm" data-day="${st.sheets.indexOf(s)}:${c}">${colName(c)}열 ${esc(head(c).slice(0, 30))}</button>`).join('')}</div>` : ''}</div>`;
    };
    const openSheets = new Set([...body.querySelectorAll('details[open]')].map(d => d.dataset.sheet));
    body.innerHTML = `<section class="card"><div class="card-h"><h2>3. 시트와 열 확인</h2><span class="sub">${st.format ? `저장한 양식 "${esc(st.format.name)}"을 적용했습니다` : '머리글을 보고 짐작한 지정입니다. 다르면 고쳐 주세요'}</span>${st.format ? '<button type="button" class="btn sm" data-guess>양식 없이 다시 읽기</button>' : ''}</div>
      <div class="scroll-x"><table class="t"><thead><tr><th>시트</th><th>정산 카테고리</th>${moving ? '<th>입고·출고</th>' : ''}<th class="r">주문건수</th><th class="r">금액 합계</th><th></th></tr></thead><tbody>
      ${parts.map((p, i) => `<tr><td><b>${esc(p.s.name)}</b>${p.s.hidden ? ' <span class="tag">숨긴 시트</span>' : ''}</td><td><select class="inp sm" data-sec="${i}" aria-label="${esc(p.s.name)} 정산 카테고리" style="width:auto"><option value="">읽지 않음</option>${[...CATS.filter(([k]) => st.cats.has(k)), ['statement', I.SECTIONS.statement]].map(([k, l]) => `<option value="${k}"${p.s.section === k ? ' selected' : ''}>${l}</option>`).join('')}</select></td>${moving ? `<td>${p.s.section === 'handling' ? movePick(p.s, i) : ''}</td>` : ''}
        <td class="r">${p.s.section === 'handling' ? `${won(p.rows.length)}줄` : I.FIELDS[p.s.section] ? `${won(countOrders(p.rows))}건` : '—'}</td><td class="r">${p.s.section === 'statement' ? (stated == null ? '<span class="sub">합계 줄 없음</span>' : won(stated)) : I.FIELDS[p.s.section] ? won(I.supplyOf(p.rows)) : '—'}</td>
        <td>${p.s.daily ? '<span class="sub">일자별 재고</span>' : I.FIELDS[p.s.section] ? `<button type="button" class="btn sm" data-toggle="${i}">열 지정</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
      ${st.sheets.map((s, i) => I.FIELDS[s.section] && !s.daily ? mapping(s, i, openSheets.has(String(i)) || missing.some(m => m.startsWith(s.name + ':'))) : '').join('')}</section>
      <section class="card"><div class="card-h"><h2>4. 확인하고 정산 만들기</h2></div><div class="card-b">
        ${unset.length ? `<div class="notice">${esc(unset.join(', '))} 시트가 입고인지 출고인지 위 표에서 골라 주세요. 한 시트에 섞여 있으면 [혼용]을 고릅니다. 정산 시트에는 입고는 입고비, 출고는 출고비, 혼용은 입출고비로 나갑니다.</div>` : ''}
        ${vague.map(([n, c]) => `<div class="notice">${esc(n)} 시트에서 입고인지 출고인지 정해지지 않은 줄이 ${won(c)}건 있습니다. 위 표에서 가르는 열과 값을 골라 주세요. 그대로 올리면 입출고비는 계산하지만 보관료의 재고 계산에서는 빠집니다.</div>`).join('')}
        ${parts.filter(p => p.merged).map(p => `<div class="notice navy">${esc(p.s.name)} 시트에서 엑셀에 합쳐진 칸을 줄마다 채워 읽었습니다(${won(p.merged)}건). 수량과 금액 칸은 채우지 않습니다.</div>`).join('')}
        ${parts.filter(p => p.follow?.length).map(p => `<div class="notice navy">${esc(p.s.name)} 시트에서 위 주문에 이어진 줄 ${won(p.follow.length)}건은 일자·고객명·주문번호 같은 주문 정보를 위 줄 값으로 채웠습니다(${p.follow.slice(0, 8).join(', ')}${p.follow.length > 8 ? ' …' : ''}행). 품목·수량·금액·비고는 채우지 않습니다.</div>`).join('')}
        ${stopDay.map(dayCard).join('')}
        ${dayless.map(p => `<div class="notice">${esc(p.s.name)} 시트에서 날짜가 적힌 열을 찾지 못했습니다. 있으면 [열 지정]의 일자 칸에서 골라 주세요. 일자가 없으면 이 줄은 보관료의 재고 계산에 들어가지 않습니다.</div>`).join('')}
        ${stopQty.map(p => `<div class="notice"><b>${esc(p.s.name)} 시트의 [수량] 칸을 골라 주세요.</b> 수량을 읽지 못해 정산을 만들 수 없습니다.</div>`).join('')}
        ${moves.filter(p => p.rows.some(r => r.date)).map(dayInfo).join('')}
        ${noWork.map(p => `<div class="notice">${esc(p.s.name)} 시트에 내역, 요구사항, 비고, 쇼핑몰이 모두 비어 있습니다. 밀크런처럼 따로 청구하는 작업비가 있으면 빠질 수 있으니 [열 지정]에서 골라 주세요.</div>`).join('')}
        ${parts.filter(p => p.lack?.length && !noDay.includes(p)).map(p => `<div class="notice">${esc(p.s.name)} 시트에 일자가 빈 줄이 ${won(p.lack.length)}건 있습니다(${p.lack.slice(0, 8).join(', ')}${p.lack.length > 8 ? ' …' : ''}행). 합쳐진 칸이 아니라 짐작해 채우지 않았습니다. 파일에 일자와 내역을 적어 다시 고르거나, 정산을 만든 뒤 [빈칸 채우기]에서 위 줄의 값으로 채워 주세요.</div>`).join('')}
        ${noItem.map(x => `<div class="notice">${esc(x.name)} 시트에 ${x.what} 열이 지정되지 않았거나 비어 있습니다. 파일에 있으면 위의 [열 지정]에서 골라 주세요.${x.both ? ' 품목을 모르면 파레트 수와 재고를 계산할 수 없습니다.' : ''}</div>`).join('')}
        ${skips.map(x => `<div class="notice${x.why === 'total' ? ' navy' : ''}">${esc(x.name)} 시트에서 읽지 않은 줄: ${I.SKIPS[x.why]} ${won(x.list.length)}건 (${lines(x.list)})${x.why === 'total' ? '' : '. 청구할 주문이면 파일이나 열 지정을 고쳐 주세요'}</div>`).join('')}
        ${same.map(([a, b, n]) => `<div class="notice">${esc(a)} 시트와 ${esc(b)} 시트에 같은 입출고가 ${won(n)}건 있습니다. 둘 다 올리면 두 번 청구되니 한 시트는 [읽지 않음]으로 바꿔 주세요.</div>`).join('')}
        ${lack.length ? `<div class="notice">${esc(lack.map(k => S.sections[k]).join(', '))} 시트를 찾지 못했습니다. 위 표에서 시트의 정산 카테고리를 골라 주세요.</div>` : ''}
        ${stated != null && rows.some(r => !r.no_amount) ? (Math.abs(stated - supply) <= 1 ? `<div class="notice navy">거래명세표 공급가 ${won(stated)}원과 읽은 주문의 합계가 같습니다.</div>` : `<div class="notice">거래명세표 공급가는 ${won(stated)}원, 읽은 주문의 합계는 ${won(supply)}원으로 ${won(stated - supply)}원 다릅니다. 다른 카테고리의 금액이 명세표에 들어 있으면 괜찮습니다. 아니면 빠진 시트나 열이 없는지 확인해 주세요.</div>`) : ''}
        ${missing.length ? `<div class="notice">열을 지정해 주세요: ${esc(missing.join(', '))}</div>` : ''}
        ${!st.cats.has('return') && rows.some(r => r.section === 'return') ? `<div class="notice navy">반품으로 적힌 주문 ${won(countOrders(rows.filter(r => r.section === 'return')))}건은 택배비가 아니라 반품비 정산으로 따로 만듭니다.</div>` : ''}
        ${raws.length === 1 ? split.map(([k, list]) => `<div class="notice navy">${esc(S.sections[k])} 시트가 ${list.length}장입니다. 정산은 한 건으로 만들고, 정산서 출력의 세부 정산서는 시트별로 나눕니다: ${list.map((p, i) => `${esc(docName(k))}${i + 1} = ${esc(p.s.name)}`).join(', ')}</div>`).join('') : ''}
        ${free.length ? `<div class="notice navy">${esc(free.join(', '))} 시트에는 금액 열이 없습니다. 정산 금액은 계약 단가로 계산하므로 그대로 진행해도 됩니다.</div>` : ''}
        ${blank.map(memoCard).join('')}
        ${fresh.length ? `<div class="notice">저장한 양식에 없는 추가비·착불 열이 파일에 있어 아직 읽지 않았습니다: ${esc(fresh.map(x => `${x.s.name} ${colName(x.i)}열 ${String(x.s.rows[x.s.header][x.i]).trim()}`).join(', '))} <button type="button" class="btn sm" data-fresh>이 열도 읽기</button></div>` : ''}
        ${payNote}${dailyNote}
        ${unread.length ? `<div class="notice">찾지 못한 열이 있습니다. 파일에 있으면 위의 열 지정에서 골라 주세요: ${esc(unread.join(' / '))}</div>` : ''}
        ${phones.length ? `<div class="notice">${esc(phones.join(', '))} 시트의 주문번호 열에 전화번호가 들어 있습니다. 주문번호가 있는 다른 열이 있으면 골라 주세요. 그대로 두면 전화번호는 저장하지 않고 고객명과 번호 뒤 네 자리로 바꿉니다.</div>` : ''}
        ${bad.length ? `<div class="notice">읽지 못한 칸 ${bad.length}개는 비워 둡니다. ${esc(bad.slice(0, 5).join(' / '))}${bad.length > 5 ? ' …' : ''}</div>` : ''}
        ${lost.length ? `<div><b>파일의 고객사 이름을 ERP 고객사와 이어 주세요</b><div class="grid" style="margin-top:8px">${lost.map(c => `<label class="field">${esc(c || '(고객사 이름 없음)')}<select class="inp" data-map="${esc(c)}">${nameOptions(S.customers, '', '선택')}</select></label>`).join('')}</div></div>` : ''}
        ${need.length ? `<div class="notice">위에서 ${need.join('과 ')}을 적어야 정산을 만들 수 있습니다.</div>` : ''}
        <div style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap"><label class="field" style="flex:0 1 320px">양식 이름 (다음 달에 그대로 다시 씁니다)<input class="inp" data-name maxlength="100" value="${esc(st.name)}"></label>
          <button type="button" class="btn primary" data-send${!rows.length || missing.length || lost.length || need.length || offDay || unset.length || stopDay.length || stopQty.length ? ' disabled' : ''}>${rows.length && rows.every(r => r.section === 'handling') ? `${won(rows.length)}줄로` : `주문 ${won(countOrders(rows))}건으로`} 정산 만들기</button><span class="sub">${rows.length && rows.every(r => r.no_amount) ? '' : `원자료 금액 ${won(supply)}원`}</span></div>
      </div></section>`;
    body.querySelector('[data-fresh]')?.addEventListener('click', () => { fresh.forEach(x => { x.s.cols[x.k] = x.i; }); draw(); });
    body.querySelectorAll('[data-day]').forEach(el => { el.onclick = () => { const [i, c] = el.dataset.day.split(':'); st.sheets[i].cols.date = Number(c); st.touched = true; draw(); }; });
    body.querySelectorAll('[data-memo-col]').forEach(el => { el.onchange = () => { const [i, k] = el.dataset.memoCol.split(':'), s = st.sheets[i]; if (el.value === '') delete s.cols[k]; else s.cols[k] = Number(el.value); st.touched = true; draw(); }; });
    bind(rows, blank, same, [...dayless.map(p => `${p.s.name} 시트에 일자가 없어 보관료의 재고 계산에 들어가지 않습니다.`), ...noItem.filter(x => x.both || x.what === '품목명').map(x => `${x.name} 시트에 ${x.what} 열이 지정되지 않았거나 비어 있습니다.`), ...skips.filter(x => x.why !== 'total').map(x => `${x.name} 시트의 ${I.SKIPS[x.why]} ${won(x.list.length)}건은 정산에 들어가지 않습니다 (${lines(x.list)}).`)]);
  }
  /** 입고·출고 고르기. 섞인 시트는 가르는 열과, 말로 알 수 없는 값의 입고·출고도 */
  function movePick(s, i) {
    const heads = s.rows[s.header] || [], values = s.move === 'both' ? I.moveValues(s) : [];
    return `<select class="inp sm" data-move="${i}" aria-label="${esc(s.name)} 입고·출고" style="width:auto"><option value="">고르세요</option>${Object.entries(I.MOVES).map(([k, l]) => `<option value="${k}"${s.move === k ? ' selected' : ''}>${l}</option>`).join('')}</select>${s.move === 'both' ? `<div style="margin-top:6px"><label class="sub">가르는 열 <select class="inp sm" data-move-col="${i}" style="width:auto;display:inline-block"><option value="">고르세요</option>${heads.map((h, c) => String(h ?? '').trim() || c === s.move_col ? `<option value="${c}"${c === s.move_col ? ' selected' : ''}>${colName(c)}열 ${esc(String(h ?? '').trim().slice(0, 30))}</option>` : '').join('')}</select></label></div>
      ${values.length > 20 ? '<div class="sub o">값이 20가지가 넘습니다. 입고·출고가 적힌 다른 열을 골라 주세요</div>' : values.map(([v, n], k) => `<div class="sub" style="margin-top:4px;display:flex;gap:6px;align-items:center"><span>${esc(v.slice(0, 20) || '(빈칸)')} ${won(n)}줄</span><select class="inp sm" data-move-val="${i}:${k}" aria-label="${esc(v || '빈칸')} 입고·출고" style="width:auto"><option value="">정하지 않음</option>${['입고', '출고'].map(w => `<option${I.moveWay(s, v) === w ? ' selected' : ''}>${w}</option>`).join('')}</select></div>`).join('')}` : ''}`;
  }
  function mapping(s, i, open) {
    const heads = s.rows[s.header] || [], width = Math.min(200, Math.max(...s.rows.slice(0, 30).map(r => r.length)));
    const opts = sel => `<option value=""></option>${Array.from({ length: width }, (_, c) => String(heads[c] ?? '').trim() || c === sel ? `<option value="${c}"${c === sel ? ' selected' : ''}>${colName(c)}열 ${esc(String(heads[c] ?? '').trim().slice(0, 30))}</option>` : '').join('')}`;
    return `<details data-sheet="${i}"${open ? ' open' : ''} style="border-top:1px solid var(--line)"><summary style="padding:12px 20px;cursor:pointer;font-weight:600">${esc(s.name)} 열 지정</summary><div style="padding:0 20px 18px">
      <label class="field" style="width:140px;margin-bottom:12px">머리글이 있는 줄<input class="inp sm" type="number" min="1" max="${s.rows.length}" data-head="${i}" value="${s.header + 1}"></label>
      <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(170px,1fr))">${I.FIELDS[s.section].map(([k, l, , need]) => `<label class="field"${k === 'customer' ? ' title="한 파일에 여러 고객사가 섞여 있을 때만 고르세요. 줄마다 정산할 고객사를 나눕니다"' : ''}>${l}${need ? ' (필수)' : ''}<select class="inp sm${s.cols[k] == null ? '' : ' picked'}" data-col="${i}:${k}">${opts(s.cols[k])}</select></label>`).join('')}</div></div></details>`;
  }
  function bind(rows, blank, same, warns) {
    const each = (q, f) => body.querySelectorAll(q).forEach(f), change = f => { st.touched = true; f(); draw(); };
    each('[data-sec]', el => { el.onchange = () => change(() => I.setSection(st.sheets[el.dataset.sec], el.value)); });
    each('[data-move]', el => { el.onchange = () => change(() => { const s = st.sheets[el.dataset.move]; delete s.move_map; s.move = el.value; if (s.move === 'both') s.move_col ??= s.cols.kind; else delete s.move_col; }); });
    each('[data-move-col]', el => { el.onchange = () => change(() => { const s = st.sheets[el.dataset.moveCol]; delete s.move_map; if (el.value === '') delete s.move_col; else s.move_col = Number(el.value); }); });
    each('[data-move-val]', el => { el.onchange = () => change(() => { const [i, k] = el.dataset.moveVal.split(':'), s = st.sheets[i]; s.move_map = { ...s.move_map, [I.squash(I.moveValues(s)[k][0])]: el.value }; }); });
    each('[data-toggle]', el => { el.onclick = () => { const d = body.querySelector(`details[data-sheet="${el.dataset.toggle}"]`); d.open = !d.open; if (d.open) d.scrollIntoView({ block: 'nearest' }); }; });
    each('[data-head]', el => { el.onchange = () => change(() => { const s = st.sheets[el.dataset.head]; s.header = Math.max(0, Math.min(s.rows.length, Number(el.value) || 1) - 1); s.cols = I.guessCols(s.section, s.rows[s.header]); I.findItem(s); I.findDate(s); I.setPay(s); I.guessMove(s); }); });
    each('[data-col]', el => { el.onchange = () => change(() => { const [i, k] = el.dataset.col.split(':'); if (el.value === '') delete st.sheets[i].cols[k]; else st.sheets[i].cols[k] = Number(el.value); }); });
    each('[data-map]', el => { el.onchange = () => { st.map[el.dataset.map] = el.value; draw(); }; });
    body.querySelector('[data-name]').oninput = e => { st.name = e.target.value; };
    body.querySelector('[data-guess]')?.addEventListener('click', () => change(() => { st.format = null; st.sheets = pickCats(I.guessBook(st.book)); }));
    const btn = body.querySelector('[data-send]');
    btn.onclick = async () => {
      if (!st.name.trim()) { toast('양식 이름을 적어 주세요.', true); return; }
      if (warns.length && !confirm(`${warns.join('\n')}\n\n이대로 정산을 만들까요?`)) return;
      if (blank.length && !confirm(`${blank.map(s => s.name).join(', ')} 시트의 배송메세지와 기사메모 열을 고르지 않았습니다.\n이대로 올리면 단순배송 같은 구분을 정할 수 없어 확인할 주문이 많이 나옵니다.\n\n메모 없이 올릴까요? 열을 고르려면 [취소]를 누르세요.`)) { body.querySelector('[data-memo-card]')?.scrollIntoView({ block: 'center' }); return; }
      if (same.length && !confirm(`${same.map(x => `${x[0]} 시트와 ${x[1]} 시트`).join(', ')}에 같은 입출고가 있어 두 번 청구될 수 있습니다.\n그래도 둘 다 올릴까요?`)) return;
      const config = I.toConfig(st.sheets), way = I.formatWay(config), twin = S.formats.find(f => I.plain(f.partner_name) === I.plain(st.partner) && I.plain(f.name) === I.plain(st.name));
      if (way && twin && I.formatWay(twin.config) && I.formatWay(twin.config) !== way) st.name = `${st.name.trim().slice(0, 90)} (${way === 'in' ? '입고' : '출고'})`; // 입고 양식과 출고 양식이 서로 덮어쓰지 않게 (2027-01-02)
      const send = { ym: st.ym, partner_name: st.partner, file_name: st.file, sheet_supply: rows.some(r => !r.no_amount) ? I.statementSupply(st.sheets) : null, rows, customer_map: Object.fromEntries([...new Set(rows.map(r => r.customer))].map(c => [c, erpName(c)])), format: { name: st.name.trim(), config } };
      btn.disabled = true;
      try {
        let r;
        try { r = await api('/partner-settlements', { method: 'POST', body: send, pace: spent }); }
        catch (e) {
          if (e.status !== 409 || !confirm(`${e.message} 그래도 하나 더 올릴까요?`)) throw e;
          r = await api('/partner-settlements', { method: 'POST', body: { ...send, force: 1 }, pace: spent });
        }
        keep(st.raw, { settlements: r.ids });
        finish(r);
      } catch (e) { btn.disabled = false; toast(errText(e), true); }
    };
  }
}

const sheetTime = x => x.at ? `마지막으로 받은 시각 ${esc(x.at.slice(5, 16).replace('-', '/'))}` : '첫 전송을 기다리는 중';
/** 구글 시트 연결: 코드를 한 번 붙여넣으면 30분마다 자동으로 받음 (대표·수석만) */
async function sheetConnect(customers, done) {
  const { sheet: c } = await api('/partner-settlements/sheet'), first = c.customer || (customers.includes('홈케어_택배') ? '홈케어_택배' : '');
  const m = modal('구글 시트 연결', `
    <div class="notice navy">${icon.link}<div>${c.connected ? `연결되어 있습니다. ${sheetTime(c)}` : `구글 시트 "${SHEET.name}"의 "${SHEET.tab}" 탭 주문을 정산 검증에서 씁니다. 시트를 공개하지 않아도 되고, 시트는 읽기만 합니다.`}</div></div>
    <label class="field" style="max-width:280px">이 시트로 정산할 고객사<select class="inp" data-customer>${nameOptions(customers, first, '고객사 선택')}</select></label>
    <section><b>연결 방법</b> <span class="sub">이 시트를 볼 수 있는 구글 계정으로 한 번만 합니다</span>
      <ol style="margin:8px 0 0;padding-left:20px;line-height:1.9">
        <li><button type="button" class="btn sm primary" data-key>${c.connected ? '새 코드 복사' : '코드 복사'}</button> ${c.connected ? '<span class="sub">새로 만들면 이전 코드는 멈춥니다</span>' : ''}</li>
        <li><a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">구글 Apps Script 새 프로젝트</a>를 엽니다.${c.connected ? ' 전에 만든 프로젝트가 있으면 새로 만들지 말고 <a href="https://script.google.com/home" target="_blank" rel="noopener">그 프로젝트</a>를 엽니다.' : ''}</li>
        <li>적혀 있던 글을 모두 지우고 붙여넣은 뒤 저장합니다. 코드는 <b>const BP_ERP_URL</b>로 시작해야 합니다.</li>
        <li>위쪽 함수 목록에서 <b>bpSheetConnect</b>를 고르고 <b>실행</b>을 누릅니다.</li>
        <li>구글이 권한을 물으면 허용합니다. "확인하지 않은 앱"이 나오면 고급 › 이동을 누릅니다.</li>
      </ol>
      <textarea class="inp" data-code readonly rows="5" hidden style="margin-top:8px;font-family:monospace;font-size:12px" aria-label="연결 코드"></textarea>
      <span class="sub">그 뒤로는 30분마다 지난달과 이번 달 주문을 자동으로 맞춥니다. 전화번호, 상세 주소, 고객 요청은 보내지 않습니다. 코드 안에 연결 키가 들어 있으니 카톡이나 메일로 보내거나 이 프로젝트를 공유하지 마세요.</span></section>`,
  { wide: true, footer: `${c.connected ? '<button type="button" class="btn warn" data-drop>연결 끊기</button><span class="spacer"></span>' : ''}<button type="button" class="btn" data-close>닫기</button>` });
  const q = k => m.el.querySelector(k);
  q('[data-key]').onclick = async () => {
    const code = q('[data-code]'), customer = q('[data-customer]');
    if (!code.value) { // 이 창에서 이미 만들었으면 같은 코드를 다시 복사
      if (!customer.value) { toast('이 시트로 정산할 고객사를 고르세요.', true); return; }
      if (c.connected && !confirm('새 코드를 만들면 지금 쓰는 코드는 더 이상 보내지 못합니다. 계속할까요?')) return;
      try {
        const { key } = await api('/partner-settlements/sheet/key', { method: 'POST', body: { customer: customer.value } });
        code.value = settleSheetScript(new URL('api/partner-settlements/sheet/push', location.href.split('#')[0]).href, key);
      } catch (e) { return toast(errText(e), true); }
      customer.disabled = true;
      q('[data-key]').textContent = '코드 다시 복사';
      done();
    }
    code.hidden = false; code.focus(); code.select();
    try { await navigator.clipboard.writeText(code.value); toast('복사했습니다. Apps Script 프로젝트에 붙여넣으세요.'); } catch { toast('코드가 선택되어 있습니다. Ctrl+C로 복사하세요.'); }
  };
  q('[data-drop]')?.addEventListener('click', async () => {
    if (!confirm('구글 시트에서 더 이상 주문을 받지 않습니다. 이미 받은 주문과 만든 정산은 남습니다. 연결을 끊을까요?')) return;
    try { await api('/partner-settlements/sheet/key', { method: 'DELETE' }); m.close(); toast('연결을 끊었습니다.'); done(); } catch (e) { fail(e); }
  });
}

/* ---------- 정산 한 건: 단계별 금액·주문 처리·확정 ---------- */
async function detail(page, actions, id, from) {
  const NOFIND = { in: 'all', q: '', d1: '', d2: '', type: '' };
  let s, tab = 'rows', view = from ? 'all' : 'open', issue = '', only = null, shown = PAGE, find = { ...NOFIND, ...from };
  let extraKind = '';
  let why = 'price'; // 단가 오차 주문 보기: price = 단가가 다른 주문, '' = 금액이 다른 모든 주문, 그 밖은 까닭
  const picked = new Set(), palPicked = new Set(); // 주문별 비교에서 고른 주문, 보관 적재 기준에서 고른 품목
  let drawing = false;
  const load = async () => { s = await api(`/partner-settlements/${id}`); ym = s.ym; for (const x of picked) if (!s.rows.some(r => r.id === x)) picked.delete(x); for (const x of palPicked) if (!s.rows.some(r => r.id === x)) palPicked.delete(x); draw(); };
  const act = async f => { try { await f(); await load(); return true; } catch (e) { toast(errText(e), true); if (e.status === 409) load().catch(fail); return false; } };
  const editable = () => s.status !== 'confirmed' && can('settle.edit');

  const has = (r, k) => r.calc.issues.includes(k) || r.calc.notes.includes(k) || r.source === k;
  const withIssue = k => countOrders(s.rows.filter(r => has(r, k)));
  const AT = `partner-settlements/${id}`, slot = () => originalSlot(s, AT, { see: can('settle.original'), edit: can('settle.edit') });
  const putSlot = () => { const el = page.querySelector('[data-orig]'); if (el) { el.innerHTML = slot(); bindOriginal(el, s, { settlements: [id] }, putSlot); } };
  watchOriginal(page, AT, async () => { try { s.original = (await api(`/partner-settlements/${id}`)).original; } catch { /* 다음에 열 때 보임 */ } putSlot(); });
  const catName = () => s.category ? s.sections[s.category] : [...new Set(s.rows.map(r => s.sections[r.section]))].join(', ');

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
    actions.innerHTML = `<a class="btn" href="#/partner-settlements" style="text-decoration:none">목록</a>${can('settle.edit') && s.category && !s.customer_list.includes(', ') ? `<a class="btn" href="${esc(newHref(s.customer_list, s.category))}" data-more-file style="text-decoration:none" title="이 고객사의 다른 택배사·협력사 파일을 정산 한 건으로 더 만듭니다. 지금 정산은 그대로 남습니다">${icon.plus}파일 더 올리기</a>` : ''}<button type="button" class="btn" data-xlsx>${icon.down}단계별 내역 엑셀</button>
      ${edit ? '<button type="button" class="btn warn" data-del>삭제</button>' : ''}
      ${done ? `<a class="btn primary" href="#/settlement-docs/${s.ym}" style="text-decoration:none;color:#fff">정산서 출력</a>` : ''}
      ${done ? (can('settle.unconfirm') ? '<button type="button" class="btn warn" data-confirm="0">확정 해제</button>' : '') : can('settle.confirm') ? `<button type="button" class="btn primary" data-confirm="1"${m.pending ? ' disabled title="확인할 주문을 모두 처리하면 확정할 수 있습니다"' : ''}>정산 확정</button>` : ''}`;
    const top = m.stages.filter(x => x.level === 0), gain = top.reduce((a, x) => a + (x.gain ?? x.supply), 0), bill = m.settled_total.supply, wait = m.pending && !done ? `확인할 주문 ${won(m.pending_orders)}건 제외` : '';
    page.innerHTML = `<section class="card"><div class="card-h" style="border-bottom:0"><h2>${esc(s.customer_list)} · ${ymText(s.ym)} ${esc(catName())}</h2>${statusPill(s)}${done ? `<span class="sub">${esc(s.confirmed_name || '')} ${esc((s.confirmed_at || '').slice(0, 16))}</span>` : ''}<span class="sub">원자료 ${esc(s.file_name || '이름 없음')}${s.partner_name ? ` · 청구데이터 작성 ${esc(s.partner_name)}` : ''}</span><span data-orig>${slot()}</span></div></section>
    <section class="kpis" aria-label="정산 요약">
      ${moneyKpi('고객사 청구 금액', [m.settled_total], '', [wait, m.cod ? `현금수금 ${won(m.cod)}원 뺌` : ''].filter(Boolean).join(' · '))}
      <div class="kpi"><span class="l">계약사 손익</span><span class="v">${won(gain)}<small> 원</small></span><span class="sub">고객사 청구에서 바로 아래 협력사 지급액을 뺀 금액${bill ? ` · ${(gain / bill * 100).toFixed(1)}%` : ''}</span></div>
      <div class="kpi${m.pending && !done ? ' warn' : ''}"><span class="l">확인할 주문</span><span class="v">${done ? 0 : won(m.pending_orders)}<small> 건</small></span><span class="sub">전체 ${byLine() ? `${won(m.orders)}줄${s.move_orders ? ` · 주문 ${won(s.move_orders)}건` : ''}` : `주문 ${won(m.orders)}건`}</span></div>
      <div class="kpi"><span class="l">원자료 금액 (참고)</span><span class="v">${m.no_claim_orders === m.orders ? '없음' : `${won(m.claim_total.supply)}<small> 원</small>`}</span><span class="sub">${diffOrders().length ? `정산과 다른 주문 ${won(diffOrders().length)}건, 차이 ${signed(diffOrders().reduce((a, o) => a + o.diff, 0))}원` : '정산 금액에는 영향이 없습니다'}</span>${s.vat?.can ? `<label class="sub" style="display:flex;gap:6px;align-items:center;margin-top:6px"><input type="checkbox" data-vat${s.vat.on ? ' checked' : ''}${edit ? '' : ' disabled'}>부가세 포함 금액이라 1.1로 나눔</label>` : ''}</div>
    </section>
    ${stageCard()}
    ${['srcgone', 'srcchanged', 'tripchanged'].filter(withIssue).map(k => `<div class="notice">${NOTES[k][0]} ${won(withIssue(k))}건: ${NOTES[k][1]}. <button type="button" class="ct-link" data-src="${k}">주문 보기</button></div>`).join('')}
    ${edit ? sheetBar() : ''}${stockBar(edit)}${unitBar(edit)}${heldBar(edit)}${blankBar()}${s.rows.some(r => r.data.chain) ? `<div class="notice navy">직접 적어 만든 기타 정산입니다. 금액은 건마다 적은 계약구조와 단가 그대로입니다. ${edit ? `<a class="btn sm primary" href="#/partner-settlements/new/${encodeURIComponent(s.customer_list)}/etc" style="text-decoration:none;color:#fff">계약구조·금액 고치기</a>` : done ? '계약구조나 금액을 고치려면 먼저 확정을 해제해 주세요.' : ''}</div>` : ''}
    ${done ? '' : methodBar() + guide(edit)}
    ${tabs()}
    ${tab === 'rows' ? rowsCard(edit) : tab === 'pallet' ? (palletRows().length || !moveRows().length ? palletCard(edit) : '') + moveCard(edit) : tab === 'extra' ? extraCard(edit) : matchCard(tab, edit)}`;
    bind(); putSlot();
    page.querySelector('[data-blanks]')?.addEventListener('click', () => fillBlanks(id, async () => { await load(); jump = null; draw(); }));
  }

  /** 안내를 누르면 그 주문 줄로 (2027-01-02 사용자 "클릭했을때 해당 주문건으로 이동"). 여러 건이면 아래 막대에서 차례로 넘김. jump = { k 안내 이름, ids, at 몇 번째 } */
  let jump = null;
  const jumpTo = (k, text) => `<button type="button" class="ct-link" data-jump="${esc(k)}" title="누르면 그 주문으로 이동합니다" style="text-align:left">${text}</button>`;
  /** 안내 이름 → 그 줄들 */
  const jumpRows = k => k === '일자가 빈 줄' ? blankRows() : k === '일자만 채운 줄' ? halfRows() : k === '주문 정보가 빈 줄' ? nextRows() : k === '취소·보류인 줄' ? heldRows() : k === '배송완료가 아닌 줄' ? oddRows() : k === '지불조건이 없는 주문' ? s.rows.filter(noPay) : s.rows.filter(r => r.section === 'storage' && (r.data.item || r.data.item_code) === k);
  function goJump(k, at) {
    const ids = jump?.k === k ? jump.ids : jumpRows(k).map(r => r.id);
    if (!ids.length) return;
    jump = { k, ids, at: (at + ids.length) % ids.length };
    const only1 = only?.kind === 'ids' && only.k === k;
    tab = 'rows'; view = 'all'; issue = ''; find = { ...NOFIND }; picked.clear();
    if (!only1) only = null;
    shown = Math.max(PAGE, Math.ceil((filtered().findIndex(r => r.id === ids[jump.at]) + 1) / PAGE) * PAGE); // 아직 펼치지 않은 줄이면 거기까지 펼침
    draw();
    page.querySelector(`tr[data-row-id="${ids[jump.at]}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
  const jumpBar = rows => {
    if (!jump || !rows.some(r => r.id === jump.ids[jump.at])) return '';
    const n = jump.ids.length, no = s.rows.find(r => r.id === jump.ids[jump.at]).no, alone = only?.kind === 'ids';
    return `<div class="jump-bar" role="status"><b>${esc(jump.k)}</b><span>${won(n)}건 중 ${won(jump.at + 1)}번째 · 순번 ${no}</span>${n > 1 ? `<button type="button" class="btn sm" data-jump-go="-1">이전</button><button type="button" class="btn sm" data-jump-go="1">다음</button><button type="button" class="btn sm" data-jump-only>${alone ? '전체 주문 보기' : '이 줄만 보기'}</button>` : ''}<button type="button" class="btn sm" data-jump-off>닫기</button></div>`;
  };

  /** 정산을 만든 뒤 구글 시트나 택배사 청구데이터가 달라졌을 때 */
  const fromSheet = () => s.rows.some(r => r.data.shop);
  const sheetGap = () => Object.entries({ new: '새 주문', changed: '바뀐 주문', gone: '시트에서 없어진 주문', bills: '택배사 청구데이터가 올라온 주문' }).filter(([k]) => s.sheet?.[k]).map(([k, l]) => `${l} ${won(s.sheet[k])}건`).join(', ');
  /** 입출고 자료로 만든 보관료: 다시 계산하는 곳과, 만든 뒤 입출고비가 달라졌다는 알림 */
  const blankRows = () => s.rows.filter(r => r.section === 'handling' && !r.data.date);
  /** 일자는 있는데 주문번호·고객명이 위 줄에만 있는 줄 (BlankFill::find 와 같은 기준) */
  const nextRows = () => { const top = {}, who = d => ['order_no', 'order_no2', 'recipient', 'phone', 'address'].some(k => d[k]); return s.rows.filter(r => { if (r.section !== 'handling' || !r.data.date) return false; const k = `${r.data.sheet || ''}|${r.data.inout || ''}`, t = top[k]; if (t && !r.data.date_from && t.data.date === r.data.date && !who(r.data) && who(t.data)) return true; if (!r.data.date_from) top[k] = r; return false; }); };
  const halfRows = () => s.rows.filter(r => r.section === 'handling' && r.data.date && r.data.date_from && !r.data.type);
  /** 입출고비는 줄마다 세므로 단위를 줄로 적음. 주문 수는 따로 (2027-01-02) */
  const byLine = () => s.rows.length > 0 && s.rows.every(r => r.section === 'handling');
  /** 적재량을 아는 품목인데 계약의 청구단위가 비어 있어 수량으로 계산한 입출고비 (2027-01-02: 새 계약에 청구단위가 비어 낱개 수량 × 단가로 나옴). 금액은 바꾸지 않고 알리기만 함 */
  const unitRows = () => s.rows.filter(r => r.section === 'handling' && r.stack && r.calc.contract_id && !r.calc.qty_unit && !r.calc.issues.includes('item'));
  const unitBar = edit => {
    const l = unitRows().filter(r => r.stack.per_plt), x = l[0], id = x?.calc.contract_id;
    return !l.length || tab === 'pallet' ? '' : `<div class="notice" style="display:block"><b>입출고비를 파레트가 아니라 주문수량 × 단가로 계산했습니다.</b> 1파렛트 적재량은 저장되어 있지만 계약의 입출고비에서 청구단위가 "수량"(비어 있음)이라 쓰지 않았습니다. 파레트로 청구하는 계약이면 ${can('contract.view') ? `<a href="#/contracts/${id}">계약 열기</a>에서` : '계약에서'} 입출고비의 청구단위를 "파레트"로 바꿔 주세요.${edit ? ' 이 정산에 바로 반영됩니다.' : ' 확정한 금액은 그대로이며, 확정을 해제해야 다시 계산됩니다.'} <button type="button" class="btn sm" data-tab="pallet">품목별 적재량 보기</button></div>`;
  };
  /** 상태가 취소·보류인 줄은 0원. 배송 전인지 모르는 다른 상태는 그대로 청구하고 알리기만 함 (2027-01-02 사용자) */
  const heldRows = () => s.rows.filter(r => r.calc.held && !r.resolve), stateOf = r => String(r.data.status || '').replace(/\s/g, '');
  const oddRows = () => s.rows.filter(r => r.section === 'handling' && !r.calc.held && !r.data.held_ok && r.resolve !== 'exclude' && stateOf(r) && !/완료$/.test(stateOf(r)));
  const heldBar = edit => {
    const n = heldRows().length, odd = edit ? oddRows() : [];
    return (n ? `<div class="notice navy">${jumpTo('취소·보류인 줄', `상태가 취소·보류인 ${won(n)}줄`)}은 청구율 0%(0원)로 계산했습니다. 정산서에는 줄이 그대로 나옵니다.</div>` : '') + (odd.length ? `<div class="notice">${jumpTo('배송완료가 아닌 줄', `상태가 ${[...new Set(odd.map(r => `"${esc(r.data.status)}"`))].slice(0, 5).join(', ')}인 ${won(odd.length)}줄`)}은 취소·보류가 아니라서 그대로 청구했습니다. 청구하지 않을 줄이면 골라서 [제외]하거나 금액을 직접 적어 주세요.</div>` : '');
  };
  const blankBar = () => {
    if (can('settle.edit') && blankRows().length && !s.rows.some(r => r.section === 'handling' && r.data.date)) return '<div class="notice">일자가 적힌 줄이 하나도 없습니다. 올릴 때 일자 열이 지정되지 않은 것으로 보입니다. 지우고 다시 올리지 않아도 원본 엑셀에서 읽어 올 수 있습니다. <button type="button" class="btn sm" data-blanks>원본에서 읽어 오기</button></div>';
    const n = blankRows().length, half = n ? 0 : halfRows().length;
    const next = n || half ? [] : nextRows();
    if (can('settle.edit') && next.length) return `<div class="notice">${jumpTo('주문 정보가 빈 줄', `고객명·주문번호가 비어 있어 위 주문에 이어진 것으로 보이는 줄이 ${won(next.length)}건 있습니다.`)} <button type="button" class="btn sm" data-blanks>빈칸 채우기</button></div>`;
    return !can('settle.edit') || !(n || half) || !s.rows.some(r => r.data.date) ? '' : `<div class="notice">${n ? jumpTo('일자가 빈 줄', `일자가 빈 줄이 ${won(n)}건 있습니다. 엑셀에서 여러 줄에 걸쳐 합친 칸이면 내역도 비어 있어 밀크런 작업비가 빠졌을 수 있습니다.`) : jumpTo('일자만 채운 줄', `일자만 채운 줄이 ${won(half)}건 있습니다. 내역까지 채우면 작업비가 붙을 수 있습니다.`)} <button type="button" class="btn sm" data-blanks>빈칸 채우기</button></div>`;
  };
  const stockBar = edit => {
    if (!s.rows.some(r => r.data.moves)) return '';
    const gaps = s.stock_gaps || [], link = edit ? ` <a class="btn sm" href="#/partner-settlements/new/${encodeURIComponent(s.customer_list)}/storage" data-restock style="text-decoration:none">전월재고·입출고 다시 계산</a>` : '';
    return gaps.length ? `<div class="notice">정산을 만든 뒤 입출고비 자료가 달라져 재고가 맞지 않는 품목이 ${won(gaps.length)}개 있습니다: ${gaps.slice(0, 5).map(g => jumpRows(g).length ? jumpTo(g, esc(g)) : esc(g)).join(', ')}${gaps.length > 5 ? ' …' : ''}.${edit ? link : ' 확정한 금액은 그대로입니다.'}</div>` : edit ? `<div class="notice navy">전월재고에 이 달 입출고비 자료의 입고를 더하고 출고를 빼서 만든 정산입니다.${link}</div>` : '';
  };
  const sheetBar = () => sheetGap() ? `<div class="notice">정산을 만든 뒤 달라진 것이 있습니다. ${sheetGap()}. <button type="button" class="btn sm" data-sheet-sync>시트와 맞추기</button></div>` : '';
  /** 정산등급을 정하지 않은 품목의 추천: 시트의 고객사 이름과 청구단가로 */
  const suggestOf = g => s.suggest?.[g.r.src];
  function suggestBar(list, edit) {
    const ready = list.filter(g => g.issues.item && suggestOf(g)?.target);
    return edit && ready.length ? `<div class="notice" style="margin:0 16px 12px">시트의 고객사 이름과 청구단가가 계약과 똑같은 품목이 ${won(ready.length)}개 있습니다. 아래 추천을 확인한 뒤 한 번에 매칭할 수 있습니다. <button type="button" class="btn sm primary" data-suggest>추천대로 ${won(ready.length)}개 매칭</button></div>` : '';
  }
  const suggestText = g => { const x = g.issues.item && suggestOf(g); return !x ? '' : `<div class="sub" style="margin-top:4px">${x.target ? `추천 <b>${esc(shortName(x.target))}</b>` : `추천 없음: ${esc(x.why)}`}</div>`; };

  const tagOf = (i, more = '') => `<span class="tag ${ISSUES[i] ? 'o' : 'ps-note'}" title="${esc(infoOf(i)?.[1] || '')}">${infoOf(i)?.[0] || esc(i)}${more}</span>`;
  const itemKey = r => [r.customer, r.section, r.data.base ? `직접 고름: ${r.data.base}` : r.src].join('\n'), rateKey = r => [r.customer, r.delivery_src].join('\n');
  const LOST = ['item', 'rate', 'contract'], NOPRICE = ['etc', 'labor'];
  /** 단계별 정산 금액: 누가 누구에게 얼마를 받는지 (엑셀 "대시보드"의 계약사와 1~5차 매출·손익) */
  function stageCard() {
    const list = s.summary.stages;
    if (!list.length) return '';
    return `<section class="card"><div class="card-h"><h2>단계별 정산 금액</h2><span class="sub">계약사는 고객사에게, 협력사는 위 단계에게 받는 금액입니다. 손익은 받는 금액에서 다음 단계에 주는 금액을 뺀 값입니다</span></div><div class="scroll-x"><table class="t"><thead><tr><th>단계</th><th>업체</th><th class="r">주문건수</th><th class="r">공급가액</th><th class="r">손익</th><th class="r">손익률</th></tr></thead><tbody>
      ${list.map(x => `<tr><td>${STAGES[x.level]}</td><td><b>${esc(x.name)}</b></td><td class="r">${won(x.orders)}건</td><td class="r"><b>${won(x.supply)}</b></td><td class="r"${x.gain < 0 ? ' style="color:var(--orange);font-weight:700"' : ''}>${x.gain == null ? '—' : won(x.gain)}</td><td class="r">${x.gain == null || !x.supply ? '—' : `${(x.gain / x.supply * 100).toFixed(1)}%`}</td></tr>`).join('')}</tbody></table></div></section>`;
  }
  /** 동급 협력사: 주문마다 실제로 일한 한 곳만 받음 */
  const peerRows = () => s.rows.filter(r => r.calc.peers.length);
  const peerNames = rows => [...new Set(rows.flatMap(r => r.calc.peers.map(p => p.name)))];
  const workerOf = r => { const l = r.calc.levels.find(x => r.calc.peers.some(p => p.level === x.level)); return l?.name || ''; };
  function workerBar(edit) {
    const rows = peerRows(), names = peerNames(rows);
    if (!names.length) return '';
    const n = names.map(x => [x, countOrders(rows.filter(r => workerOf(r) === x))]).filter(x => x[1]), lost = countOrders(rows.filter(r => r.calc.issues.includes('worker')));
    return `<div class="ps-find" style="border-bottom:1px solid var(--line)"><span><b>동급 협력사</b> <span class="sub">청구 협력사로 고른 한 곳만 금액을 받습니다. ${[...n.map(([x, c]) => `${esc(x)} ${won(c)}건`), ...(lost ? [`<b style="color:var(--orange)">선택 안 함 ${won(lost)}건</b>`] : [])].join(', ')}</span></span>
      ${edit ? `<select class="inp sm" data-worker aria-label="청구 협력사"><option value="">청구 협력사 선택</option>${names.map(x => `<option>${esc(x)}</option>`).join('')}</select><button type="button" class="btn sm" data-worker-go></button>` : ''}</div>`;
  }
  /** 엑셀처럼 품목 단가와 청구율을 따로 묶음. 못 이은 것 → 다른 것 → 맞는 것 순서 */
  function groups(kind) {
    const map = new Map(), rate = kind === 'rate', bad = rate ? ['rate', 'ratio'] : ['item', 'split', 'price', 'region', 'unit'];
    for (const r of s.rows) {
      if (rate ? r.section !== 'install' : NOPRICE.includes(r.section)) continue;
      const k = (rate ? rateKey : itemKey)(r);
      if (!map.has(k)) map.set(k, { k, r, rows: [], issues: {} });
      const g = map.get(k); g.rows.push(r);
      for (const i of [...bad, 'contract']) if (has(r, i)) (g.issues[i] ||= []).push(r);
    }
    const rank = g => LOST.some(i => g.issues[i]) ? 0 : Object.keys(g.issues).some(i => ISSUES[i]) ? 1 : 2;
    return [...map.values()].sort((x, y) => rank(x) - rank(y));
  }
  const lostCount = list => list.filter(g => LOST.some(i => g.issues[i])).length;
  /** 정산방식을 고르지 않은 계약이라 월말재고로 계산한 보관비 (2027-01-02). 확정하기 전에도 한 번 더 물음 */
  const noMethod = () => s.rows.filter(r => r.resolve !== 'exclude' && r.calc.notes.includes('method'));
  const methodSay = () => {
    const l = noMethod(), sum = f => l.reduce((a, r) => a + (f(r) || 0), 0), day = l.every(r => r.calc.as_daily?.amount != null);
    return { now: `지금은 월말 재고로 한 번만 계산${l.some(r => r.calc.expected == null) ? '합니다.' : `한 ${won(Math.round(sum(r => r.calc.expected)))}원입니다.`}`, day: day ? `날마다 계산하면 ${dec(sum(r => r.calc.as_daily.plt))}파렛트, ${won(Math.round(sum(r => r.calc.as_daily.amount)))}원입니다.` : '' };
  };
  const methodLink = cls => { const no = noMethod().find(r => r.calc.contract_id)?.calc.contract_id; return no && can('contract.edit') ? `<a class="btn ${cls}" data-method-go href="#/contracts/${no}/storage" style="text-decoration:none">계약에서 고르기</a>` : ''; };
  function methodBar() {
    if (!noMethod().length) return '';
    const t = methodSay();
    return `<div class="notice" data-method style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><div style="flex:1;min-width:260px"><b>계약의 보관비 정산방식을 골라 주세요.</b> ${t.now}${t.day ? ` <b>${t.day}</b>` : ''}</div>${methodLink('primary')}</div>`;
  }
  /** 월말재고 그대로 확정할지. 계약으로 가거나 닫으면 false */
  const askMethod = () => new Promise(resolve => {
    let ok = false;
    const t = methodSay(), m = modal('보관비 정산방식 확인', `<div class="notice" style="display:block">계약의 보관비 정산방식을 고르지 않았습니다. ${t.now}${t.day ? `<br><b>${t.day}</b>` : ''}</div>`, { footer: `<button type="button" class="btn" data-month-ok>월말재고가 맞음, 계속 확정</button>${methodLink('primary') || '<button type="button" class="btn primary" data-close>닫기</button>'}`, onClose: () => resolve(ok) });
    m.el.querySelector('[data-month-ok]').onclick = () => { ok = true; m.close(); };
    m.el.querySelector('[data-method-go]')?.addEventListener('click', () => m.close());
  });
  /** 확정까지 남은 일과 지금 누를 것 (12-22 사용자 "매칭 끝난 후에 어떻게 확정해야 해") */
  function guide(edit) {
    // 이미 처리한 줄은 남은 일로 세지 않음
    const count = (kind, is) => groups(kind).filter(g => g.rows.some(r => r.calc.settled == null && r.calc.issues.includes(is))).length, orders = f => countOrders(s.rows.filter(r => r.calc.settled == null && f(r)));
    const none = orders(r => r.calc.issues.includes('contract')), left = s.summary.pending_orders, lostWorker = orders(r => r.calc.issues.includes('worker')), item = count('item', 'item'), rate = count('rate', 'rate'), needQty = orders(r => needPallet(r) && r.section === 'storage') + moveItems().filter(l => l.some(needPallet)).length, noSplit = orders(r => r.calc.issues.includes('split'));
    const steps = [
      none && ['계약 확인', none, `계약을 찾지 못한 주문이 ${none}건 있습니다. ${s.rows.find(r => r.calc.issues.includes('contract') && r.calc.why)?.calc.why || '계약 조회에서 이 고객사의 계약을 확인해 주세요'}.`, 'rows', '주문 보기'],
      peerRows().length && ['청구 협력사 선택', lostWorker, `동급 협력사 가운데 청구 협력사를 정하지 않은 주문이 ${lostWorker}건 있습니다. 주문 목록 위에서 협력사를 골라 적용해 주세요.`, 'rows', '협력사 선택하기'],
      groups('item').length && ['품목 단가 매칭', item, `계약과 매칭되지 않은 품목이 ${item}개 있습니다. 계약의 단가 항목을 골라 주세요.`, 'item', '품목 단가 매칭'],
      s.rows.some(r => r.calc.split?.length) && ['구분값 매칭', noSplit, !wrote() && hasMemo() ? `메모가 저장되지 않아 구분을 정할 수 없는 주문이 ${noSplit}건 있습니다. 이 정산을 삭제하고 배송메세지·기사메모 열이 있는 파일을 다시 올리거나, 주문을 골라 [구분 선택]으로 직접 정해 주세요.` : `어느 구분의 단가인지 모르는 주문이 ${noSplit}건 있습니다. 고객명, 배송메세지, 기사메모에서 찾을 말을 정하면 자동으로 나뉩니다.`, ...(!wrote() && hasMemo() ? ['rows', '확인할 주문 보기'] : ['words', '구분 규칙 정하기'])],
      groups('rate').length && ['청구율 매칭', rate, `계약과 매칭되지 않은 청구율이 ${rate}개 있습니다. 계약의 청구율 항목을 골라 주세요.`, 'rate', '청구율 매칭'],
      extraRows().length && [`${extraWord()} 매칭`, extraGroups().filter(g => g.lost.length).length, `계약과 매칭되지 않은 ${extraWord() === '추가비' ? '추가비가' : '기타비용이'} ${extraGroups().filter(g => g.lost.length).length}개 있습니다. 계약의 정산등급을 고르거나 금액을 직접 적어 주세요.`, 'extra', `${extraWord()} 매칭`],
      (palletRows().length || byPallet()) && ['적재 기준', needQty, palletRows().length ? `센터나 적재 기준을 정하지 않은 품목이 ${needQty}개 있습니다. 센터를 선택하고 1파렛트 적재량${palletRows().some(needArea) ? '과 파렛트당 평수를' : '을'} 적으면 재고로 보관료를 계산합니다.` : `1파렛트 적재량을 모르는 품목이 ${needQty}개 있습니다. 적재량을 적으면 주문수량을 파렛트 수로 바꿔 입출고비를 계산합니다.`, 'pallet', '적재 기준 적기'],
      ['주문건 확인', left, `확인할 주문이 ${left}건 남았습니다. 중복 주문은 [중복 아님]이나 [중복이라 제외]를 누르고, 나머지는 주문을 고른 뒤 [계약대로], [실비로], [금액 입력], [제외] 중 하나를 누르면 됩니다.`, 'rows', '확인할 주문 보기'],
      ['정산 확정', 1, can('settle.confirm') ? '모두 처리했습니다. [정산 확정]을 누르면 고객사 청구 금액과 협력사 지급 금액이 고정됩니다.' : '모두 처리했습니다. 확정은 "정산 확정" 권한이 있는 직원이 할 수 있습니다.'],
    ].filter(Boolean), last = steps.length - 1, now = steps.findIndex(x => x[1]), [, , text, go, label] = steps[now];
    const btn = now < last ? (edit ? `<button type="button" class="btn primary" data-go="${go}">${label}</button>` : '') : can('settle.confirm') ? '<button type="button" class="btn primary" data-confirm="1">정산 확정</button>' : '';
    return `<section class="card ps-guide" aria-label="확정까지 남은 일"><ol>${steps.map(([l, n], i) => `<li class="${i === now ? 'now' : i < now ? 'done' : ''}"${i === now ? ' aria-current="step"' : ''}><i>${i < now ? '✓' : i + 1}</i>${l}${i < last && n && i >= now ? ` <b>${n}</b>` : ''}</li>`).join('')}</ol><div><span>${esc(text)}</span>${btn}</div></section>`;
  }
  function tabs() {
    const n = { item: lostCount(groups('item')), rate: lostCount(groups('rate')), extra: extraGroups().filter(g => g.lost.length).length }, need = palletRows().filter(needPallet).length + moveItems().filter(l => l.some(needPallet)).length;
    return `<div class="seg" role="group" aria-label="보기" style="align-self:flex-start">${[['rows', '주문별 금액'], ...(groups('item').length ? [['item', '품목 단가 매칭']] : []), ...(groups('rate').length ? [['rate', '청구율 매칭']] : []), ...(s.rows.some(r => r.section === 'install' || r.calc.extras?.length) ? [['extra', `${extraWord()} 매칭`]] : []), ...(palletRows().length || moveRows().length ? [['pallet', palletRows().length ? '보관 적재 기준' : '적재 기준']] : [])].map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}${n[k] ? ` <span class="tag o">미매칭 ${n[k]}</span>` : k === 'pallet' && need ? ` <span class="tag o">미입력 ${need}</span>` : k === 'extra' && extraRows().length ? ` ${won(extraRows().length)}건` : ''}</button>`).join('')}</div>`;
  }
  /** 줄 수를 수량으로 잘못 읽지 않게 "수량 1개씩 2건"처럼 함께 적음 (12-22 사용자). 평수·대수로 적는 항목은 건수만 */
  const countText = g => {
    const q = g.rows.map(r => r.data.qty ?? 1), orders = countOrders(g.rows), n = `${won(orders)}건`;
    if (!['install', 'parcel', 'return', 'handling'].includes(g.r.section)) return n;
    const each = orders === q.length && new Set(q).size === 1;
    return `<span class="stack"><span>${n}</span><span class="sub">${each ? `수량 ${won(q[0])}개${q.length > 1 ? '씩' : ''}` : `수량 합계 ${won(q.reduce((a, b) => a + b, 0))}개`}</span></span>`;
  };
  const uniq = (list, f) => [...new Set(list.filter(v => v != null))].sort((x, y) => x - y).map(f).join(', ');
  const byRegion = (g, f) => g.r.section === 'install' ? Object.entries(REGIONS).map(([k, l]) => [l, f(g.rows.filter(r => r.calc.region === k))]).filter(x => x[1]).map(x => `<span>${x[0]} <b>${x[1]}</b></span>`).join('') : f(g.rows) && `<b>${f(g.rows)}</b>`;
  /** 단계별 값을 "100,000 → 90,000 → 60,000"으로 */
  const steps = (rows, k, f) => [...new Set(rows.filter(r => r.calc.levels.some(l => l[k] != null)).map(r => r.calc.levels.map(l => l[k] == null ? '없음' : f(l[k])).join(' → ')))].join(', ');
  function matchCard(kind, edit) {
    const rate = kind === 'rate', list = groups(kind), many = new Set(s.rows.map(r => r.customer)).size > 1;
    if (!list.length) return `<section class="card"><div class="empty">${rate ? '청구율을 쓰는 설치비 주문이 없습니다.' : '계약 단가를 쓰는 주문이 없습니다.'}</div></section>`;
    return `<section class="card"><div class="card-h"><h2>${rate ? '청구율 매칭' : '품목 단가 매칭'}</h2><span class="sub">${rate ? '주문유형과 주문상태로 계약의 청구율을 찾습니다.' : '품목으로 계약의 단가 항목을, 주소로 권역을 찾습니다.'}${edit ? ' 한 번 매칭하면 다음 달 정산에도 그대로 적용됩니다' : ''}</span></div>${rate || !s.by_type || fromSheet() ? '' : [...new Set(s.rows.filter(isParcel).map(r => r.customer))].map(c => `<label style="display:flex;gap:8px;align-items:center;padding:12px 20px"><input type="checkbox" data-bytype="${esc(c)}"${s.by_type.includes(c) ? ' checked' : ''}${edit ? '' : ' disabled'}>${esc(c)} 택배비는 운임타입이 같은 정산등급으로 자동 매칭 (택배사와 상관없이)</label>`).join('')}${rate ? '' : suggestBar(list, edit)}<div class="scroll-x"><table class="t ps"><thead><tr>${many ? '<th>고객사</th>' : ''}${rate ? '<th>원자료의 주문유형 · 주문상태</th><th>등록구분 · 배송구분</th>' : `${hasCode() ? '<th>품목코드</th>' : ''}<th>원자료의 품목명</th>`}<th>주문건수</th><th>${rate ? '계약의 청구율 항목' : '계약의 단가 항목'}</th><th>단계별 계약 ${rate ? '청구율' : '단가'} (계약사 → 협력사)</th><th>원자료 ${rate ? '청구율' : '단가'}</th><th>확인 내용</th><th></th></tr></thead><tbody>
      ${list.map(g => {
        const codes = [...new Set(g.rows.map(x => x.data.item_code).filter(Boolean))], r = g.r, c = r.calc, d = r.data, sec = rate ? 'delivery' : r.section, src = rate ? r.delivery_src : r.src, choices = s.choices[`${r.customer}|${sec}`] || [], now = (rate ? c.rate_name : c.base ?? c.grade) || '';
        const what = rate ? `${esc(d.order_type || '(빈칸)')} · ${esc(d.status || '(빈칸)')}` : r.section === 'install' && d.item ? `<span class="stack"><span>${esc(d.item)}</span><span class="sub">${esc(d.type || '')}</span></span>` : `<span class="tag">${esc(s.sections[r.section])}</span> ${esc(src || '(품목 없음)')}`;
        const link = edit && src && choices.length && (rate || !d.base) ? `<select class="inp sm" data-link="${esc(JSON.stringify([rate ? 'delivery' : 'item', r.customer, sec, src]))}" aria-label="${esc(src)} 계약 항목" style="width:300px">${gradeOptions(choices, now, rate && !now && c.rate === 1 ? '청구율 항목 없음 (100%)' : now ? '자동으로 찾기' : '고르세요', `${r.customer}|${sec}`)}</select>`
          : !rate && d.base ? `${esc(shortName(now) || '—')} <span class="sub">주문에서 직접 고름</span>` : esc(shortName(now)) || `<span class="sub">${!edit || !src ? '—' : rate && c.rate === 1 ? '계약에 청구율이 없어 100%' : '계약에 이 항목이 없습니다. 계약 조회에서 추가하세요'}</span>`;
        const cu = rate ? steps(g.rows, 'rate', pct) : byRegion(g, x => steps(x, 'unit', won)), qu = rate ? uniq(g.rows.map(x => x.calc.claim_rate), pct) : byRegion(g, x => uniq(x.map(y => y.calc.claim_unit), won));
        const none = '<span class="sub">없음</span>', cell = v => rate ? v || none : v ? `<span class="stack">${v}</span>` : none;
        return `<tr>${many ? `<td>${esc(r.customer)}</td>` : ''}${!rate && hasCode() ? `<td>${codes.slice(0, 3).map(esc).join('<br>') || '<span class="sub">—</span>'}${codes.length > 3 ? `<div class="sub">외 ${codes.length - 3}개</div>` : ''}</td>` : ''}<td class="wrap" style="min-width:200px">${what}</td>${rate ? `<td>${stdText(r)}</td>` : ''}<td>${countText(g)}</td><td class="wrap">${link}${rate ? '' : suggestText(g) + splitCount(g, edit)}</td><td class="wrap">${cell(cu)}</td><td>${cell(qu)}</td>
          <td class="wrap">${Object.entries(g.issues).map(([i, hit]) => tagOf(i, ` ${countOrders(hit)}건`)).join(' ') || '<span class="pill green">매칭됨</span>'}</td><td><button type="button" class="btn sm" data-only="${esc(g.k)}">주문 보기</button></td></tr>`;
      }).join('')}</tbody></table></div></section>`;
  }
  /** 세트·배송·등급구분 (12-24 사용자): 품목이 아니라 주문마다 정해짐. 이름이 없으면 일반 */
  const splitName = c => (c.split || []).some(x => x.value == null) ? '확인 필요' : (c.split || []).map(x => x.value).filter(Boolean).join(' · ') || '일반';
  const splitWhy = c => (c.split || []).map(x => `${SPLITS[x.key]} ${x.value == null ? '모름' : x.value || '일반'}${x.from ? `: ${x.from}` : ''}`).join(' / ');
  function splitCount(g, edit) {
    const n = {};
    g.rows.filter(r => r.calc.split?.length).forEach(r => { (n[splitName(r.calc)] ||= []).push(r); });
    return Object.keys(n).length ? `<div class="sub" style="margin-top:4px">${Object.entries(n).map(([k, l]) => k === '확인 필요' ? `<b style="color:var(--orange)">${k} ${won(countOrders(l))}건</b>` : `${esc(k)} ${won(countOrders(l))}건`).join(', ')}${edit ? ` <button type="button" class="ct-link" data-words="${esc(JSON.stringify([g.r.customer, g.r.section]))}">구분 규칙</button>` : ''}</div>` : '';
  }
  /** 배송메세지·기사메모. 구분을 정한 말은 굵게 */
  const markWords = (r, text) => {
    const words = (r.calc.split || []).flatMap(x => [...String(x.from || '').matchAll(/의 "([^"]+)"/g)].map(m => m[1])), re = words.length && new RegExp(`(${words.map(w => [...w.replace(/\s/g, '')].map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*')).join('|')})`, 'gi');
    return re ? text.split(re).map((t, i) => i % 2 ? `<b class="ps-word">${esc(t)}</b>` : esc(t)).join('') : esc(text);
  };
  const memoText = r => [['msg', '배송메세지'], ['memo', '기사메모']].filter(([k]) => r.data[k]).map(([k, l]) => `<span><span class="sub">${l}</span> ${markWords(r, r.data[k])}</span>`).join('');
  /** 재고 수량으로 보관료를 계산하는 주문. 계약의 보관비 항목을 찾은 것만 */
  const palletRows = () => s.rows.filter(r => r.section === 'storage' && (r.calc.pallet || (r.calc.claim == null && r.calc.issues.includes('center'))));
  /** 주문수량을 파렛트 수로 바꾸는 입출고비 (2027-01-02 사용자). 적재량은 품목마다 한 번만 적음 */
  const moveRows = () => s.rows.filter(r => r.section === 'handling' && palOf(r));
  /** 청구에 쓴 적재 기준. 파레트로 청구하지 않는 줄은 참고로 붙인 것(stack) (2027-01-02) */
  const palOf = r => r.calc.pallet || r.stack;
  const byPallet = () => moveRows().some(r => r.calc.pallet);
  const moveItems = () => {
    const by = new Map(), codes = {}; // 출고 자료에는 품목코드가 없기도 해서, 이름이 같고 코드가 하나뿐이면 같은 품목으로 묶음
    moveRows().forEach(r => { const c = r.data.item_code || palOf(r).code; if (c && r.data.item) (codes[I.squash(r.data.item)] ||= new Set()).add(c); });
    const codeOf = r => { const c = codes[I.squash(r.data.item)]; return r.data.item_code || palOf(r).code || (c?.size === 1 ? [...c][0] : r.data.item); };
    moveRows().forEach(r => { const p = palOf(r), k = JSON.stringify([r.customer, codeOf(r), p.per_plt, p.center]); by.set(k, [...(by.get(k) || []), r]); }); return [...by.values()]; };
  /** 평수를 적어야 하는 줄. 일별 파레트나 파렛트 수로 청구하면 필요 없음 (2027-01-02 사용자 "평수는 필요 없는데") */
  const needArea = r => r.calc.areas ?? (r.section === 'storage' && !r.calc.pallet?.daily && (r.calc.qty_unit ?? '평') === '평');
  const needPallet = r => ['center', 'qty'].some(i => r.calc.issues.includes(i));
  /** 보관비의 센터 선택: 센터명을 적으면 등록된 센터가 나옴 (12-22 사용자) */
  const centerPick = (r, edit) => edit ? `<input class="inp sm" data-center="${r.id}" value="${esc(r.data.center || '')}" placeholder="센터 선택" aria-label="${esc(r.data.item || r.data.item_code || '')} 센터 선택" autocomplete="off" maxlength="200" style="width:150px">` : esc(r.data.center || '—');
  const shortName = x => s.short[x] || x;
  /** 택배비 줄의 세변합·운임타입 칸 (12-24 사용자). 그런 값이 있는 정산에만 */
  const isParcel = r => r.section === 'parcel' || r.section === 'return';
  const hasCm = () => s.rows.some(r => r.ptype?.cm != null), hasType = () => s.rows.some(r => r.ptype && (r.ptype.type || r.ptype.need));
  const typeText = p => !p ? '' : p.type ? `<b>${esc(p.type)}</b>` : p.need ? '<span class="tag o">타입 확인</span>' : '<span class="sub">—</span>';
  /** 택배사 파일의 지불조건과 청구율 (12-26 사용자: 한진·롯데 신용 100%, 착불 0%). 택배사마다의 규칙은 서버 Calc::PAY */
  const hasPay = () => s.rows.some(r => isParcel(r) && (!r.data.shop || r.calc.pay || r.data.pay));
  /** 지불조건이 없는 자료(v291 전에 올렸거나 파일에 열이 없음)는 신용으로 짐작하지 않고 그렇게 적음 */
  const noPay = r => isParcel(r) && !r.data.shop && !r.calc.pay && !r.data.pay;
  const payText = r => {
    const p = r.calc.pay, raw = p?.raw ?? r.data.pay;
    if (!isParcel(r)) return '<span class="sub">—</span>';
    if (p?.label) return `<span class="pill ${p.rate === 0 ? 'orange' : 'green'}">${esc(p.label)} ${pct(p.rate)}</span>`;
    return raw ? `<span class="stack"><span class="tag o">${esc(I.payName(raw))}</span><span class="sub">청구율 미정</span></span>` : '<span class="sub">지불조건 없음</span>';
  };
  const claimName = () => s.rows.some(isParcel) ? '원자료 청구단가' : '원자료';
  /** 택배비는 정산단가와 기타비용(제주·도서 추가 운임)을 나눠 보여 줌 (12-24 사용자) */
  const feeOf = r => isParcel(r) ? (r.calc.extras || []).filter(e => !e.once).reduce((a, e) => a + (e.claim || 0), 0) : 0;
  const feeAt = l => Object.values(l.extras || {}).some(v => v == null) ? null : Object.values(l.extras || {}).reduce((a, v) => a + v, 0);
  /** 한 단계의 정산 금액을 단가와 기타비용으로 (12-26 사용자 "단가만 노출해줘 기타비용은 별도로"). 직접 적은 금액은 나눌 수 없어 mixed */
  const splitOf = (r, l) => {
    if (r.resolve === 'manual') return { unit: l.amount, fee: 0, mixed: feeOf(r) !== 0 };
    const fee = feeAt(l), known = Object.values(l.extras || {}).reduce((a, v) => a + (v || 0), 0);
    return { unit: l.amount != null && fee != null ? l.amount - fee : l.known != null ? l.known - known : null, fee };
  };
  /** 이름을 줄여도 서로 구분되는 항목만 줄여서 보여 줌 */
  const gradeOptions = (names, selected, empty, at) => {
    const all = selected && !names.includes(selected) ? [...names, selected] : names, n = {};
    all.forEach(x => { n[shortName(x)] = (n[shortName(x)] || 0) + 1; });
    return options(all.map(x => ({ id: x, name: choiceText(n[shortName(x)] > 1 ? x : shortName(x), s.choice_info?.[at]?.[x]) })), selected, { empty });
  };
  const dec = v => v == null ? '' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: 3 });
  /** 품목별 파렛트 적재 기준 (12-22 사용자): 재고 → 파렛트 → 평수 → 보관료 */
  function palletCard(edit) {
    const rows = palletRows(), many = new Set(rows.map(r => r.customer)).size > 1, sum = f => rows.reduce((a, r) => a + (f(r) || 0), 0);
    if (!rows.length) return '<section class="card"><div class="empty">재고 수량으로 계산하는 보관비가 없습니다.</div></section>';
    // 평수를 비워 두면 계약의 반영평수를 씀 (12-24 사용자). 흐린 숫자로 보여 주고, 품목에 다르게 적었으면 계약 값을 아래에 알림
    const areaCell = (r, p) => { const own = p.area, ct = p.contract_area; return (edit ? inp(r, 'area', own, '파렛트당 평수', ct) : dec(own ?? ct)) + (ct == null ? '' : own == null ? '<div class="sub">계약 반영평수</div>' : Number(own) !== Number(ct) ? `<div class="sub o">계약은 ${dec(ct)}평</div>` : ''); };
    const day = rows.some(r => r.calc.pallet?.daily), area = rows.some(needArea), last = [area && '1파렛트의 평수', day && '청구 배수'].filter(Boolean).join(' · ');
    const inp = (r, k, v, label, hint) => edit ? `<input class="inp sm" data-pallet="${r.id}" data-k="${k}" inputmode="decimal" value="${v ?? ''}" placeholder="${hint ?? ''}" aria-label="${esc(r.data.item || r.data.item_code || '')} ${label}" style="width:86px;text-align:right">` : dec(v);
    return `<section class="card"><div class="card-h"><h2>보관 적재 기준</h2><span class="sub">${[day && '날마다 (전일재고 + 입고 − 출고) ÷ 적재량(올림) × 하루 단가', area && '재고 ÷ 적재량(올림) × 파렛트당 평수 × 평당 단가', !day && !area && '재고 ÷ 적재량(올림) × 단가'].filter(Boolean).join(' / ')}</span></div>
      ${edit && rows.length > 1 ? `<div style="padding:12px 20px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;border-bottom:1px solid var(--line)"><label class="sub">센터 일괄 선택 <input class="inp sm" data-center-all placeholder="센터명 입력" autocomplete="off" maxlength="200" style="display:inline-block;width:190px"></label><button type="button" class="btn sm" data-center-go data-apply style="margin-right:14px"></button>${!area ? '' : '<label class="sub">1파렛트의 평수 일괄 입력 <input class="inp sm" data-area-all inputmode="decimal" style="display:inline-block;width:86px"></label><button type="button" class="btn sm" data-area-go data-apply></button>'}</div>` : ''}
      <div class="scroll-x"><table class="t ps ps-rows"><thead><tr>${edit ? '<th><input type="checkbox" data-pal-all aria-label="모든 품목 선택"></th>' : ''}${many ? '<th>고객사</th>' : ''}<th>센터</th><th>품목코드</th><th>품목명</th><th class="r">재고</th><th class="r">1파렛트 적재량</th><th class="r">파렛트 수</th>${last ? `<th class="r">${last}</th>` : ''}<th class="r">청구 수량</th><th class="r">고객사 단가</th><th class="r">보관료</th></tr></thead><tbody>
      ${rows.map(r => { const c = r.calc, p = c.pallet || {}, d = r.data; return `<tr${palPicked.has(r.id) ? ' class="sel"' : ''}>${edit ? `<td><input type="checkbox" data-pal="${r.id}" aria-label="${esc(d.item || d.item_code || '')} 선택"${palPicked.has(r.id) ? ' checked' : ''}></td>` : ''}${many ? `<td>${esc(r.customer)}</td>` : ''}<td>${centerPick(r, edit)}</td><td>${codeText(d)}</td><td class="wrap" style="min-width:180px">${esc(d.item || '—')}</td><td class="r">${d.stock == null ? '—' : `${dec(d.stock)}개`}</td>
        <td class="r">${inp(r, 'per_plt', p.per_plt, '1파렛트 적재량')}</td><td class="r">${p.plt == null ? '—' : dec(p.plt)}${d.daily ? `<div><button type="button" class="ct-link" data-daily="${r.id}">일자별 보기</button></div>` : ''}</td>${last ? `<td class="r">${p.daily ? `${inp(r, 'factor', p.factor, '청구 배수', 1)}<div class="sub${inPrice(p) ? ' o' : ''}">${inPrice(p) ? `단가 ${won(c.unit)}원에 이미 들어 있어 ${p.times == 1 ? '곱하지 않음' : `${dec(p.times)}배만 곱함`}` : '청구 배수'}</div>` : needArea(r) ? areaCell(r, p) : '—'}</td>` : ''}
        <td class="r">${c.qty == null ? '<span class="tag o">미입력</span>' : `${dec(c.qty)}${esc(c.qty_unit)}${typedQty(r) ? `<div class="sub o">적재 기준으로 계산한 값이 아님${edit ? ` <button type="button" class="ct-link" data-qty-clear="${r.id}">지우기</button>` : ''}</div>` : `<div class="sub">${palletText(r)}</div>`}`}</td><td class="r wrap">${c.unit == null ? whyText(c) || '—' : won(c.unit) + whyText(c)}</td><td class="r">${c.expected == null ? '—' : `<b>${won(Math.round(c.expected))}</b>`}</td></tr>`; }).join('')}
      <tr><td colspan="${3 + (many ? 1 : 0) + (edit ? 1 : 0)}"><b>합계</b></td><td class="r">${dec(sum(r => r.data.stock))}개</td><td></td><td class="r">${dec(sum(r => r.calc.pallet?.plt))}</td>${last ? '<td></td>' : ''}<td></td><td></td><td class="r"><b>${won(Math.round(sum(r => r.calc.expected)))}</b></td></tr></tbody></table></div></section>`;
  }
  /** 입출고비의 품목별 1파렛트 적재량: 주문수량 → 파렛트 수 → 입출고비·작업비 */
  function moveCard(edit) {
    const items = moveItems(), sum = (l, f) => l.reduce((a, r) => a + (f(r) || 0), 0), work = r => r.calc.levels.find(x => x.level === 0)?.parts?.work;
    if (!items.length) return '';
    const many = new Set(items.map(l => l[0].customer)).size > 1, plt = l => l.some(r => palOf(r).plt == null) ? null : sum(l, r => palOf(r).plt);
    const cells = l => `<td class="r">${won(l.length)}건</td><td class="r">${dec(sum(l, r => r.data.qty))}</td>`, money = l => l.every(r => r.calc.expected == null) ? '<td class="r">—</td>'.repeat(3) : `<td class="r">${won(Math.round(sum(l, r => (r.calc.expected || 0) - (work(r) || 0))))}</td><td class="r">${won(Math.round(sum(l, work)))}</td><td class="r"><b>${won(Math.round(sum(l, r => r.calc.expected)))}</b></td>`;
    // 파레트로 청구하지 않는 줄이 있으면 까닭과 고칠 곳
    const off = moveRows().filter(r => !r.calc.pallet), lost = off.filter(r => r.calc.issues.some(k => ['contract', 'item'].includes(k))), plain = off.filter(r => !lost.includes(r)), deal = plain.find(r => r.calc.contract_id)?.calc.contract_id, unit = plain.some(r => r.calc.qty_unit === '주문 건') ? '주문 건' : '주문수량';
    const why = [plain.length && `계약의 입출고비 청구단위가 파레트가 아니어서 ${won(plain.length)}줄의 입출고비는 <b>${unit} × 단가</b>로 계산했습니다. 아래 파렛트 수는 참고용입니다. 파렛트 수로 청구하려면 ${deal && can('contract.view') ? `<a href="#/contracts/${deal}">계약</a>` : '계약'}의 입출고비에서 청구단위를 "파레트"로 바꿔 주세요.${s.status === 'confirmed' ? ' 확정한 금액은 그대로이며, 다시 계산하려면 계약을 바꾼 뒤 확정을 해제해야 합니다.' : ' 바꾸면 이 정산 금액도 다시 계산됩니다.'}`, lost.length && `계약 단가를 아직 찾지 못한 ${won(lost.length)}줄의 파렛트 수는 참고용입니다.`].filter(Boolean);
    return `<section class="card"><div class="card-h"><h2>입출고 적재 기준</h2><span class="sub">주문마다 수량 ÷ 1파렛트 적재량(올림) = 파렛트 수. 보관비에 적어 둔 적재량을 같이 쓰고${edit ? ', 여기서 한 번 적으면 다음 달에도 그대로 적용됩니다' : ''}</span></div>${why.length ? `<div style="padding:12px 20px">${why.map(t => `<div class="notice" style="display:block">${t}</div>`).join('')}</div>` : ''}
      <div class="scroll-x"><table class="t ps ps-rows"><thead><tr>${many ? '<th>고객사</th>' : ''}<th>품목코드</th><th>품목명</th><th class="r">주문</th><th class="r">주문수량</th><th class="r">1파렛트 적재량</th><th class="r">파렛트 수</th><th class="r">입출고비</th><th class="r">작업비</th><th class="r">합계</th></tr></thead><tbody>
      ${items.map(l => { const r = l[0], d = r.data, p = palOf(r); return `<tr>${many ? `<td>${esc(r.customer)}</td>` : ''}<td>${codeText({ item_code: d.item_code || p.code })}</td><td class="wrap" style="min-width:180px">${esc(d.item || '—')}${p.center ? `<div class="sub">${esc(p.center)} 기준</div>` : ''}</td>${cells(l)}<td class="r">${edit ? `<input class="inp sm" data-pallet="${r.id}" data-k="per_plt" inputmode="decimal" value="${p.per_plt ?? ''}" aria-label="${esc(d.item || d.item_code || '')} 1파렛트 적재량" style="width:86px;text-align:right">` : dec(p.per_plt)}</td><td class="r">${plt(l) == null ? '<span class="tag o">미입력</span>' : dec(plt(l))}${p.per_plt == null && p.plt != null ? '<div class="sub">파일의 PLT 수량</div>' : ''}</td>${money(l)}</tr>`; }).join('')}
      <tr><td colspan="${many ? 3 : 2}"><b>합계</b></td>${cells(moveRows())}<td></td><td class="r">${dec(sum(moveRows(), r => palOf(r).plt))}</td>${money(moveRows())}</tr></tbody></table></div></section>`;
  }
  /** 파일의 배수가 계약 단가에 이미 들어 있는지 (2단 적재 불가 단가) */
  const inPrice = p => p.factor != null && p.times != null && Number(p.times) !== Number(p.factor);
  /** 청구 수량이 나온 식: 재고 16개 ÷ 4개 = 4파렛트 × 0.5평 */
  const palletText = r => { const p = r.calc.pallet, d = r.data; if (p?.daily) return p.plt == null ? '' : `${d.daily.length}일 합계 ${dec(p.plt)}파렛트${(p.times ?? p.factor ?? 1) != 1 ? ` × ${dec(p.times ?? p.factor)}배` : ''}`; return !p?.auto || !d.stock || p.plt == null || r.calc.qty_unit === '개' ? '' : `재고 ${dec(d.stock)}개 ÷ ${dec(p.per_plt)}개 = ${dec(p.plt)}파렛트${r.calc.qty_unit === '평' ? ` × ${dec(p.area ?? p.contract_area)}평` : ''}`; };
  /** 계약 단가가 안 나오는 까닭과 고칠 계약 */
  const whyText = c => c.why ? `<div class="sub o">${esc(c.why)}${c.contract_id && can('contract.view') ? ` <a href="#/contracts/${c.contract_id}">계약 열기</a>` : ''}</div>` : '';
  const typedQty = r => r.data.qty != null && !r.calc.pallet?.auto;
  const palletItem = (r, change) => r.section === 'handling' ? { center: palOf(r).center, item_code: palOf(r).code || r.data.item_code, item: r.data.item, area: palOf(r).area, ...change } : ({ center: r.data.center, item_code: r.data.item_code, item: r.data.item, per_plt: r.calc.pallet?.per_plt, area: r.calc.pallet?.area, ...(r.calc.pallet?.daily ? { factor: r.calc.pallet.factor } : {}), ...change });
  /** 일자별 재고와 파렛트 수 */
  const showDaily = r => {
    const d = r.data, p = r.calc.pallet || {}, per = Number(p.per_plt ?? d.per_plt) || 0, n = v => v > 0 && per ? Math.ceil(Math.round(v / per * 1e6) / 1e6) : 0;
    modal(`${d.item || d.item_code} 일자별 재고`, `<div class="sub">1파렛트 적재량 ${dec(per)}개${p.factor ? ` · 청구 배수 ${dec(p.times ?? p.factor)}${inPrice(p) ? ' (단가에 이미 들어 있음)' : ''}` : ''}. 파렛트 수 = 당일재고 ÷ 적재량(올림)</div><div class="scroll-x"><table class="t"><thead><tr><th>일자</th><th class="r">전일재고</th><th class="r">입고</th><th class="r">출고</th><th class="r">당일재고</th><th class="r">파렛트 수</th></tr></thead><tbody>${d.daily.map(x => `<tr><td>${esc(x[0])}</td>${x.slice(1).map(v => `<td class="r">${dec(v)}</td>`).join('')}<td class="r">${dec(n(x[4]))}</td></tr>`).join('')}</tbody><tfoot><tr><td>합계</td><td></td><td class="r">${dec(d.daily.reduce((a, x) => a + x[2], 0))}</td><td class="r">${dec(d.daily.reduce((a, x) => a + x[3], 0))}</td><td></td><td class="r"><b>${dec(d.daily.reduce((a, x) => a + n(x[4]), 0))}</b></td></tr></tfoot></table></div>`, { wide: true });
  };
  /** 고객사마다 나눠 저장 */
  const savePallet = (rows, change) => act(async () => { for (const customer of new Set(rows.map(r => r.customer))) await api(`/partner-settlements/${id}/storage-items`, { method: 'POST', body: { customer, items: rows.filter(r => r.customer === customer).map(r => palletItem(r, change)) } }); });
  /** 표준 이름. 모르는 이름은 미등록, 사람이 청구율을 이은 뒤에는 원자료 표기 그대로 */
  const stdText = ({ calc: c, data: d }) => c.std ? c.std.map((x, i) => x != null ? esc(x) : c.rate_name ? esc([d.order_type, d.status][i]) : '<span class="tag o">미등록</span>').join(' · ') : '';

  const typeOf = r => [r.data.order_type, r.data.status].filter(Boolean).join(' · ');
  const finding = () => Object.keys(NOFIND).some(k => k !== 'in' && find[k]);
  function matches(r) {
    const d = r.data, text = find.q && findText(d, find.in);
    return (!find.q || findWords(find.q).every(w => text.includes(w) || /^\d{4}-\d{4}-\d{4}$/.test(w) && text.includes(w.replace(/-/g, '')))) && (!find.d1 || (d.date || '') >= find.d1) && (!find.d2 || (d.date && d.date <= find.d2)) && (!find.type || typeOf(r) === find.type);
  }
  function findBar(rows) {
    const types = [...new Set(s.rows.map(typeOf).filter(Boolean))].sort();
    return `<form class="ps-find" data-find role="search">
        <select class="inp" name="in" aria-label="찾을 칸">${Object.entries(FIND).map(([k, l]) => `<option value="${k}"${find.in === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <input class="inp" name="q" type="search" maxlength="100" value="${esc(find.q)}" placeholder="고객명, 품목명, 품목코드, 주문번호, 오더번호, 메모" aria-label="검색어">
        <span class="ps-dates"><input class="inp" type="date" name="d1" value="${find.d1}" aria-label="시작 일자"> ~ <input class="inp" type="date" name="d2" value="${find.d2}" aria-label="끝 일자"></span>
        ${types.length > 1 ? `<select class="inp" name="type" aria-label="주문유형·상태"><option value="">모든 주문유형·상태</option>${types.map(t => `<option${find.type === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>` : ''}
        <button class="btn primary">검색</button>${finding() ? `<button type="button" class="btn" data-reset>초기화</button>${view === 'price' ? '' : `<span class="sub">검색 결과 ${won(countOrders(rows))}건 · 고객사 청구 ${won(rows.reduce((a, r) => a + (r.calc.settled || 0), 0))}원</span>`}` : ''}
      </form>`;
  }
  /** 담당자가 손댄 주문: 처리 방법, 중복 아님, 추가비를 정한 것 */
  const handledRow = r => !!(r.resolve || r.data.free || r.data.held_ok || r.data.dup_ok || r.data.fix);
  const who = x => x?.at ? `<span class="sub">${esc([x.by, x.at.slice(5)].filter(Boolean).join(' '))}</span>` : '';
  /** 처리 칸: 무엇으로 누가 언제 처리했는지 (12-24 사용자 "중복주문건의 경우 이게 아니다 라고 처리") */
  const doneText = r => {
    const list = [];
    if (r.resolve) list.push([r.data.resolved?.dup ? '중복이라 제외' : RESOLVE[r.resolve] || '청구대로', r.data.resolved, r.data.resolved?.dup]);
    if (r.data.free) list.push(['오출고 0원', r.data.free]);
    if (r.data.dup_ok) list.push(['중복 아님', r.data.dup_ok, true]);
    const held = on => editable() ? `<button type="button" class="ct-link" data-held="${on}" data-ids="${r.id}">${on ? '이 줄은 청구하기' : '0원으로 되돌리기'}</button>` : '';
    return (r.calc.held && !r.resolve ? held('charge') : '') + (r.data.held_ok ? `<span class="stack" style="align-items:flex-start"><span class="pill navy">${esc(r.data.status)}지만 청구</span>${who(r.data.held_ok)}${held('')}</span>` : '') + list.map(([l, x, undo]) => `<span class="stack" style="align-items:flex-start"><span class="pill navy">${l}</span>${who(x)}${undo && editable() ? `<button type="button" class="ct-link" data-dup="" data-ids="${r.id}">되돌리기</button>` : ''}</span>`).join('');
  };
  const dupText = (r, edit) => {
    const no = /순번 (\d+)/.exec(r.calc.dup || '')?.[1], other = no && s.rows.find(x => x.no === Number(no)), phone = r.data.recipient && String(r.data.order_no || '').startsWith(`${r.data.recipient} `);
    return `<div class="sub">${other ? `<button type="button" class="ct-link" data-order="${other.id}" title="겹치는 주문 보기">${esc(r.calc.dup)}</button>` : esc(r.calc.dup)}${phone ? '<br>주문번호 대신 전화번호가 적힌 주문입니다' : ''}</div>${edit && !r.resolve && r.calc.issues.includes('dup') ? `<div style="display:flex;flex-direction:column;align-items:flex-start;gap:4px;margin-top:6px"><button type="button" class="btn sm" data-dup="ok" data-ids="${r.id}">중복 아님</button><button type="button" class="btn sm" data-dup="drop" data-ids="${r.id}">중복이라 제외</button></div>` : ''}`;
  };
  /** 본체·하체처럼 한 주문에 든 다른 순번 (12-24 사용자 "하나의 주문건으로 봐야해") */
  let byOrder = null, byRows = null;
  const mates = r => {
    if (byRows !== s.rows) { byRows = s.rows; byOrder = new Map(); s.rows.forEach(x => { if (x.order) byOrder.set(x.order, [...(byOrder.get(x.order) || []), x.no]); }); }
    const list = (byOrder.get(r.order) || []).filter(n => n !== r.no);
    return list.length ? `<div class="sub">같은 주문: 순번 ${list.slice(0, 4).join(', ')}${list.length > 4 ? ` 외 ${list.length - 4}` : ''}</div>` : '';
  };
  const filtered = () => s.rows.filter(r => matches(r) && (view === 'all' || (view === 'open' ? r.calc.settled == null : handledRow(r))) && (!issue || has(r, issue)) && (!only || (only.kind === 'ids' ? only.ids.has(r.id) : only.kind === 'rate' ? r.section === 'install' && rateKey(r) === only.k : only.kind === 'extra' ? r.calc.extras?.some(e => extraKey(r, e) === only.k) : itemKey(r) === only.k)));
  /** 협력사 청구(원자료)와 정산 금액이 다른 주문. 본체·하체는 한 주문이고, 단가 차이와 추가비·제외 때문에 생긴 차이를 나눔 (12-24 사용자) */
  const signed = v => `${v > 0 ? '+' : ''}${won(v)}`;
  const priceOf = o => s.price_reasons.reduce((a, k) => a + (o.why[k] || 0), 0), isPrice = o => s.price_reasons.some(k => k in o.why);
  const diffOrders = () => s.compare.flatMap(c => c.orders.map(o => ({ ...o, party: c.party, customer: c.customer })));
  const at = c => c.against.map(l => `${l.level == null ? '' : `${STAGES[l.level]} `}${l.name}`).join(', ');
  function priceView() {
    if (!s.compare.some(c => c.cnt)) return '<div class="empty">원자료에 금액이 없어 비교할 수 없습니다.</div>';
    const byId = new Map(s.rows.map(r => [r.id, r])), all = diffOrders().filter(o => o.ids.some(i => byId.has(i) && matches(byId.get(i))));
    const names = Object.fromEntries(s.compare.flatMap(c => c.reasons.map(x => [x.key, x.name]))), rest = Object.keys(names).filter(k => !s.price_reasons.includes(k) && all.some(o => k in o.why));
    if (why && why !== 'price' && !rest.includes(why)) why = 'price';
    const of = k => all.filter(o => !k || (k === 'price' ? isPrice(o) : k in o.why)), sum = (list, k) => list.reduce((a, o) => a + (!k ? o.diff : k === 'price' ? priceOf(o) : o.why[k]), 0);
    const list = of(why).sort((a, b) => Math.abs(why === 'price' ? priceOf(b) : b.diff) - Math.abs(why === 'price' ? priceOf(a) : a.diff)), prices = of('price').map(priceOf), over = prices.filter(v => v > 0), under = prices.filter(v => v < 0), add = a => a.reduce((x, v) => x + v, 0);
    const many = s.compare.length > 1, edit = editable(), rowsOf = o => o.ids.map(i => byId.get(i)).filter(Boolean), fee = list.some(o => rowsOf(o).some(r => r.calc.extras?.length)), type = hasType();
    /** 정산등급을 이 주문에만 바꿈 (12-24 사용자). 같은 운임타입의 다른 주문은 그대로 */
    const gradeCell = o => rowsOf(o).map(r => {
      const now = r.calc.base ?? r.calc.grade ?? '', choices = s.choices[`${r.customer}|${r.section}`] || [];
      return edit && !r.resolve && choices.length ? `<select class="inp sm" data-base="${r.id}" aria-label="순번 ${r.no} 정산등급" style="width:230px;display:block">${gradeOptions(choices, r.data.base || '', `자동${r.data.base ? '으로 찾기' : now ? ` (${shortName(now)})` : ''}`, `${r.customer}|${r.section}`)}</select>` : `<div>${esc(shortName(now) || '—')}${r.data.base ? ' <span class="sub">직접 고름</span>' : ''}</div>`;
    }).join('');
    const feeCell = o => { const l = rowsOf(o), v = l.reduce((a, r) => a + (r.calc.extras || []).reduce((x, e) => x + (e.once ? 0 : e.claim || 0), 0), 0); return `<td class="r">${v ? won(Math.round(v)) : '<span class="sub">—</span>'}</td>`; };
    const part = (o, i) => o.prices.length > 1 ? `<div class="sub">${o.prices.map(p => won(p[i])).join(' + ')}</div>` : '';
    return `<div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px">
        <div class="ps-diff"><span>협력사가 더 청구 <b class="up">${won(over.length)}건 ${signed(add(over))}원</b></span><span>덜 청구 <b>${won(under.length)}건 ${signed(add(under))}원</b></span><span>단가 오차 합계 <b>${signed(add(prices))}원</b></span></div>
        <div style="display:flex;flex-wrap:wrap;gap:6px">${[['price', '단가 오차'], ...rest.map(k => [k, names[k]]), ['', '금액이 다른 주문 모두']].map(([k, l]) => `<button type="button" class="btn sm${why === k ? ' primary' : ''}" data-diff-why="${k}">${esc(l)} ${won(of(k).length)}건 ${signed(sum(of(k), k))}</button>`).join('')}</div>
        <div class="sub">${s.compare.filter(c => c.cnt).map(c => `${esc(c.kind === 'sell' ? '매출 청구데이터' : `${c.party || '협력사'} 청구`)} 금액을 ${esc(at(c) || c.party || '계약 단계')}의 정산 금액과 비교${c.guess ? '(청구 협력사명이 비어 있어 마지막 단계로 봄)' : ''}`).join(' · ')}. 단가는 수량과 청구율을 곱한 품목 금액(부가세 별도)이고, 본체·하체처럼 나뉜 줄은 주문 한 건의 합계로 비교합니다. 착불비는 양쪽에서 똑같이 뺍니다. 확인용이라 정산 확정을 막지 않습니다.${edit ? ' 여기서 고른 정산등급은 그 주문에만 적용됩니다.' : ''}</div>${edit && s.rows.some(r => isParcel(r) && !r.bill_row) && !s.rows.some(r => 'other' in r.data) ? '<div class="notice">이 정산에는 기타비용(제주·도서 추가 운임)이 따로 저장되어 있지 않아 단가에 섞여 보입니다. 파일에 "기타운임" 열이 있으면 이 정산을 삭제하고 다시 올려 주세요.</div>' : ''}</div>
      ${list.length ? `<div class="scroll-x"><table class="t ps"><thead><tr><th>일자</th><th>고객명</th><th>주문번호</th>${hasCode() ? '<th>품목코드</th>' : ''}<th>품목명</th>${many ? '<th>청구 업체</th>' : ''}${type ? '<th>운임타입</th>' : ''}<th>${s.rows.every(isParcel) ? '정산등급' : '계약 단가 항목'}</th><th class="r">협력사 청구 단가</th><th class="r">정산 단가</th><th class="r">단가 오차</th>${fee ? `<th class="r">${extraWord()}<div class="sub">협력사 청구</div></th>` : ''}<th>다른 이유</th><th class="r">전체 오차</th></tr></thead><tbody>
      ${list.slice(0, shown).map(o => { const v = priceOf(o); return `<tr><td>${esc(o.date?.slice(5) || '—')}</td><td>${o.ids[0] ? `<button type="button" class="ct-link one-who" data-order="${o.ids[0]}" title="${esc(o.recipient ? `${o.recipient} · ` : '')}주소와 메모 보기">${esc(o.recipient || '상세')}</button>` : esc(o.recipient || '')}</td><td>${esc(o.order_no || '—')}</td>${hasCode() ? `<td>${[...new Set(rowsOf(o).map(r => r.data.item_code).filter(Boolean))].map(esc).join('<br>') || '<span class="sub">—</span>'}</td>` : ''}<td class="wrap" style="min-width:180px">${esc(o.items || '—')}</td>${many ? `<td>${esc(o.party)}</td>` : ''}${type ? `<td>${[...new Set(rowsOf(o).map(r => typeText(r.ptype)))].join('<br>')}</td>` : ''}<td>${gradeCell(o)}</td>
        ${o.prices.length ? `<td class="r">${won(o.prices.reduce((a, p) => a + p[0], 0))}${part(o, 0)}</td><td class="r">${won(o.prices.reduce((a, p) => a + p[1], 0))}${part(o, 1)}</td><td class="r">${v ? `<b class="${v > 0 ? 'up' : ''}">${signed(v)}</b>` : '<span class="sub">같음</span>'}</td>` : '<td class="r"><span class="sub">—</span></td>'.repeat(3)}${fee ? feeCell(o) : ''}
        <td class="wrap" style="min-width:150px">${Object.entries(o.why).map(([k, x]) => `<div>${esc(names[k])}${s.price_reasons.includes(k) ? '' : ` ${signed(x)}`}</div>`).join('')}</td><td class="r">${signed(o.diff)}</td></tr>`; }).join('')}</tbody></table>
      ${list.length > shown ? `<div style="padding:14px;text-align:center"><button type="button" class="btn" data-more>${won(list.length - shown)}개 더 보기</button></div>` : ''}</div>` : `<div class="empty">${why === 'price' ? '단가 오차 주문이 없습니다.' : '조건에 맞는 주문이 없습니다.'}</div>`}`;
  }
  function rowsCard(edit) {
    const many = new Set(s.rows.map(r => r.customer)).size > 1, m = s.summary;
    if (s.status === 'confirmed' && view === 'open') view = 'all';
    const kinds = [...Object.keys(m.issues), ...Object.keys(m.notes), ...new Set(s.rows.map(r => r.source).filter(Boolean))];
    if (issue && !kinds.includes(issue)) issue = '';
    const levels = [...new Set(s.rows.flatMap(r => [...r.calc.levels, ...r.calc.peers].map(l => l.level)))].sort();
    const stageName = l => { const n = [...new Set(s.rows.flatMap(r => [...r.calc.levels, ...r.calc.peers].filter(x => x.level === l).map(x => x.name)))]; return `<div class="sub">${esc(n.length > 1 ? `${n[0]} 외 ${n.length - 1}` : n[0])}</div>`; };
    const rows = filtered(), handled = countOrders(s.rows.filter(handledRow)), hasDup = s.rows.some(r => !r.resolve && r.calc.issues.includes('dup'));
    return `<section class="card"><div style="padding:14px 16px;border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;gap:10px;align-items:center">
        <div class="seg" aria-label="주문 보기">${[['open', '확인할 주문', m.pending_orders], ['done', '처리한 주문', handled], ['all', '전체', m.orders], ['price', '단가 오차 주문', diffOrders().filter(isPrice).length]].map(([k, l, c]) => `<button type="button" data-view="${k}" aria-pressed="${view === k}">${l} ${won(c)}${byLine() ? '줄' : '건'}</button>`).join('')}</div>
        ${view === 'price' ? `</div>${findBar([])}${priceView()}</section>` : `<select class="inp" data-issue aria-label="확인 내용" style="width:auto"><option value="">모든 확인 내용</option>${kinds.map(k => `<option value="${k}"${issue === k ? ' selected' : ''}>${infoOf(k)?.[0] || k} ${withIssue(k)}건</option>`).join('')}</select>
        ${only ? `<button type="button" class="btn sm" data-clear title="모든 주문 보기">${esc(only.k.split('\n').pop() || '(빈칸)')} ✕</button>` : ''}
        ${edit ? `<div style="margin-left:auto;display:flex;gap:6px;align-items:center;flex-wrap:wrap"><span class="sub" data-picked></span>${hasDup ? '<button type="button" class="btn sm" data-dup-bulk="ok" title="고른 중복 주문을 다른 주문으로 보고 정산에 넣습니다">중복 아님</button><button type="button" class="btn sm" data-dup-bulk="drop" title="고른 중복 주문을 정산에서 뺍니다">중복이라 제외</button>' : ''}${extraRows().length ? '<button type="button" class="btn sm" data-extra-bulk title="고른 주문의 추가비를 정합니다">' + extraWord() + ' 정하기</button>' : ''}${Object.entries(RESOLVE).map(([k, l]) => `<button type="button" class="btn sm" data-bulk="${k}" title="${RESOLVE_HINT[k]}">${l}</button>`).join('')}${s.rows.some(r => r.section === 'handling') ? '<button type="button" class="btn sm" data-bulk="free" title="고른 입출고를 오출고 회송건으로 보고 0원으로 정산합니다. 정산시트에는 비고에 오출고 회송건으로 나옵니다">오출고 0원</button>' : ''}${s.rows.some(r => r.section === 'storage') ? '<button type="button" class="btn sm" data-center-bulk>센터 선택</button>' : ''}${s.rows.some(r => r.calc.split?.length) ? '<button type="button" class="btn sm" data-split-bulk>구분 선택</button><button type="button" class="btn sm" data-go="words">구분 규칙</button>' : ''}<button type="button" class="btn sm" data-bulk="">처리 취소</button></div>` : ''}
      </div>${workerBar(edit)}${findBar(rows)}${edit && s.rows.some(noPay) ? `<div class="notice" style="margin:0 16px 12px">${jumpTo('지불조건이 없는 주문', `지불조건이 없는 주문 ${won(countOrders(s.rows.filter(noPay)))}건`)}은 청구율을 적용하지 않고 전액으로 계산합니다. 파일에 지불조건 열이 있으면 이 정산을 삭제하고 파일을 다시 올려 주세요.${s.rows.some(r => noPay(r) && r.bill_row) ? ' 청구데이터로 만든 주문은 청구데이터부터 다시 올려야 합니다.' : ''}</div>` : ''}${edit && hasMemo() && !wrote() ? '<div class="notice" style="margin:0 16px 12px">이 정산에는 배송메세지와 기사메모가 저장되어 있지 않습니다. 원자료에 있으면 이 정산을 삭제하고 파일을 다시 올려 주세요.</div>' : ''}<div class="scroll-x">${rows.length ? `<table class="t ps ps-rows"><thead><tr>${edit ? '<th><input type="checkbox" data-all aria-label="조건에 맞는 주문 모두 고르기" title="조건에 맞는 주문을 모두 고릅니다"></th>' : ''}<th>순번</th><th>일자</th>${many ? '<th>고객사</th>' : ''}<th>고객명</th>${hasCode() ? '<th>품목코드</th>' : ''}<th>품목명</th><th class="r">수량</th><th>주문번호</th>${hasMemo() ? '<th>배송메세지 · 기사메모</th>' : ''}${hasCod() ? '<th class="r">착불</th>' : ''}${hasCm() ? '<th class="r">세변합</th>' : ''}${hasType() ? '<th>운임타입</th>' : ''}${hasPay() ? '<th>청구율</th>' : ''}<th>${s.rows.every(isParcel) ? '정산등급' : '계약 단가 항목'}</th>${extraRows().length ? `<th>${extraWord()}</th>` : ''}${levels.map(l => `<th class="r">${STAGES[l].replace(' 협력사', '')}${s.rows.every(isParcel) ? ' 단가' : ''}${stageName(l)}</th>`).join('')}<th class="r">${claimName()}${s.vat?.on ? '<div class="sub">부가세 뺌</div>' : ''}</th><th>확인 내용</th><th>처리</th></tr></thead><tbody>${rows.slice(0, shown).map(r => rowHtml(r, edit, many, levels)).join('')}</tbody>${s.rows.every(isParcel) ? parcelFoot(rows, 7 + [edit, many, hasCode(), hasMemo(), hasCod(), hasCm(), hasType(), hasPay(), extraRows().length].filter(Boolean).length, levels) : ''}</table>
        ${rows.length > shown ? `<div style="padding:14px;text-align:center"><button type="button" class="btn" data-more>${won(rows.length - shown)}개 더 보기</button></div>` : ''}`
        : `<div class="empty">${view === 'open' && !issue && !only && !finding() ? '확인할 주문이 없습니다. 모든 주문의 금액이 정해졌습니다. [전체]를 누르면 주문별 금액을 볼 수 있습니다.' : '조건에 맞는 주문이 없습니다.'}</div>`}</div></section>${jumpBar(rows)}`}`;
  }
  // 값이 하나도 없어도 칸은 보여 줌 (12-24 사용자: 배송메세지·기사메모·착불이 보였으면)
  const wrote = () => s.rows.some(r => r.data.msg || r.data.memo), hasCod = () => s.rows.some(r => r.section === 'install');
  const hasMemo = () => s.rows.some(r => MEMO_SECTIONS.includes(r.section)) && !fromSheet() || wrote();
  /** 품목코드 칸 (2027-01-02 사용자): 품목코드를 읽는 설치비·보관비는 늘, 다른 카테고리는 자료에 있을 때 */
  const hasCode = () => s.rows.some(r => ['install', 'storage'].includes(r.section) || r.data.item_code);
  const codeText = d => d.item_code ? esc(d.item_code) : '<span class="sub">—</span>';
  const codText = d => d.cod ? `<b>${won(d.cod)}</b>` : d.cod_text ? esc(d.cod_text) : '<span class="sub">—</span>';
  /** 택배비 표의 합계: 단가와 기타비용을 나누고, 더한 값이 단계별 정산 금액. 지금 보이는 조건의 주문 전체(펼치지 않은 줄도) */
  function parcelFoot(rows, before, levels) {
    const live = rows.filter(r => r.resolve !== 'exclude');
    const sums = levels.map(l => live.reduce((a, r) => {
      const x = r.calc.levels.find(y => y.level === l);
      if (!x) return a;
      const p = splitOf(r, x);
      if (x.amount == null) return { ...a, lost: a.lost + 1 };
      return { ...a, unit: a.unit + p.unit, fee: a.fee + p.fee, total: a.total + x.amount };
    }, { unit: 0, fee: 0, total: 0, lost: 0 }));
    const asked = live.filter(r => r.calc.claim != null), fee = asked.reduce((a, r) => a + feeOf(r), 0), claim = asked.reduce((a, r) => a + r.calc.claim, 0), v = x => won(Math.round(x));
    const line = (name, k, own) => `<tr><td colspan="${before}" class="r">${name}</td>${sums.map(x => `<td class="r">${v(x[k])}${k === 'total' && x.lost ? `<div class="sub o">모르는 ${won(x.lost)}건 제외</div>` : ''}</td>`).join('')}<td class="r">${v(own)}</td><td colspan="2"></td></tr>`;
    return `<tfoot>${line('단가 합계', 'unit', claim - fee)}${line('기타비용 합계 (공급가액)', 'fee', fee)}${line(`합계 (공급가액) · 주문 ${won(countOrders(live))}건`, 'total', claim)}</tfoot>`;
  }
  function rowHtml(r, edit, many, levels) {
    const d = r.data, c = r.calc, trip = r.section === 'transport';
    // 품목명 칸: 설치·택배는 품목, 운송은 구간, 나머지는 품목·구분과 규격 (12-22 사용자: 고객명·품목명·수량·주문번호를 나눔)
    const name = trip ? [d.from, d.via, d.to].filter(Boolean).join(' → ') : ['install', 'parcel', 'return'].includes(r.section) ? d.item || d.type : [d.item, d.kind].filter(Boolean).join(' · ') || s.sections[r.section];
    const more = (trip ? [d.ton, d.carrier, d.note] : ['install', 'parcel', 'return'].includes(r.section) ? [d.shop, d.carrier, d.shop && (d.ask != null ? `시트 단가 ${won(d.ask)}` : d.ask_text && `시트 단가 ${d.ask_text}`), d.shop && d.note] : [c.held && d.status, d.type, d.load, d.size, d.note]).filter(Boolean).join(' · ');
    const qty = d.stock != null ? `<span class="stack"><span>${won(d.stock)}</span><span class="sub">재고${c.pallet?.plt != null && c.qty_unit !== '개' ? ` · ${c.pallet.daily ? `${d.daily.length}일 합계 ` : ''}${dec(c.pallet.plt)}파렛트` : ''}</span></span>` : r.section === 'handling' && c.pallet ? `<span class="stack"><span>${d.qty == null ? '—' : won(d.qty)}</span><span class="sub">${c.pallet.plt == null ? '적재량 미입력' : `${dec(c.pallet.plt)}파렛트`}</span></span>` : c.qty_unit === '주문 건' ? `<span class="stack"><span>${d.qty == null ? '—' : won(d.qty)}</span><span class="sub">${c.qty ? '주문 1건' : '위 주문에 포함'}</span></span>` : r.stack?.plt && d.qty != null ? `<span class="stack" title="참고용 파렛트 수. 이 줄은 수량으로 청구합니다"><span>${won(d.qty)}</span><span class="sub">참고 ${dec(r.stack.plt)}파렛트</span></span>` : d.qty != null ? won(d.qty) : ['install', 'parcel', 'return', 'handling'].includes(r.section) ? '1' : '—';
    const linkBtn = (kind, src, sec) => edit && src && (s.choices[`${r.customer}|${sec}`] || []).length ? ` <button type="button" class="ct-link" data-relink="${r.id}" data-kind="${kind}">매칭</button>` : '';
    const amount = l => {
      const x = c.levels.find(y => y.level === l);
      if (x && isParcel(r)) {
        const p = splitOf(r, x), n = c.qty ?? d.qty ?? 1;
        return `<td class="r">${r.resolve === 'exclude' ? '<span class="sub">제외</span>' : p.unit == null ? `<span class="tag o">${c.blank.includes(x.name) ? '단가 없음' : '모름'}</span>` : `<b>${won(Math.round(p.unit))}</b>${p.mixed ? '<div class="sub">기타비용 포함</div>' : n != 1 && x.unit != null ? `<div class="sub">${won(x.unit)} × ${dec(n)}</div>` : ''}`}</td>`;
      }
      if (!x) return `<td class="r"><span class="sub">${c.issues.includes('worker') && c.peers.some(p => p.level === l) ? '선택 전' : '—'}</span></td>`;
      const how = [x.unit == null ? '' : won(x.unit), x.rate == null || x.rate === 1 ? '' : pct(x.rate), x.qty == null || x.qty === c.qty ? '' : `${dec(x.qty)}평`].filter(Boolean).join(' × '); // 고객사와 평수가 다른 협력사는 그 평수도
      return `<td class="r">${r.resolve === 'exclude' ? '<span class="sub">제외</span>' : x.amount == null ? `<span class="tag o">${c.blank.includes(x.name) ? '단가 없음' : x.base != null && c.issues.includes('crewrate') ? '수수료율 없음' : '모름'}</span>` : `<b>${won(Math.round(x.amount))}</b>`}${x.parts?.work != null ? `<div class="sub">작업비 ${won(Math.round(x.parts.work))} 포함</div>` : ''}${x.fee ? `<div class="sub">${won(Math.round(x.base))} − ${x.fee_rate}%</div>` : ''}${how && (c.qty ?? d.qty ?? 1) != 1 || x.rate != null && x.rate !== 1 || x.amount == null && how ? `<div class="sub">${how}</div>` : ''}</td>`;
    };
    return `<tr data-row-id="${r.id}"${picked.has(r.id) || jump?.ids.includes(r.id) ? ` class="${[picked.has(r.id) ? 'sel' : '', !jump?.ids.includes(r.id) ? '' : jump.ids[jump.at] === r.id ? 'jump now' : 'jump'].filter(Boolean).join(' ')}"` : ''}>${edit ? `<td><input type="checkbox" data-pick="${r.id}" aria-label="순번 ${r.no}"${picked.has(r.id) ? ' checked' : ''}></td>` : ''}<td>${r.no}</td><td>${esc(d.date?.slice(5) || '—')}${d.reg_date && d.reg_date !== d.date ? `<div class="sub">등록 ${esc(d.reg_date.slice(5))}</div>` : ''}</td>${many ? `<td>${esc(r.customer)}</td>` : ''}
      <td><span class="stack"><button type="button" class="ct-link one-who" data-order="${r.id}" title="${esc(d.recipient ? `${d.recipient} · ` : '')}주소와 메모 보기">${esc(d.recipient || '상세')}</button>${d.address ? `<span class="sub one-who">${esc(d.address.split(' ').slice(0, 2).join(' '))}</span>` : ''}</span></td>
      ${hasCode() ? `<td>${codeText(d)}</td>` : ''}<td class="wrap" style="min-width:130px"><span class="stack one-item${isParcel(r) || r.section === 'install' ? ' slim' : ''}"><span title="${esc(name || '')}">${esc(name || '—')}</span>${more ? `<span class="sub">${esc(more)}</span>` : ''}</span></td>
      <td class="r">${qty}</td><td>${r.section === 'handling' && d.order_no2 && d.order_no2 !== d.order_no ? d.order_no ? `${esc(d.order_no)}<div class="sub">오더 ${esc(d.order_no2)}</div>` : esc(d.order_no2) : esc(d.order_no || '—')}${mates(r)}</td>${hasMemo() ? `<td class="wrap" style="min-width:150px"><span class="stack">${memoText(r) || '<span class="sub">—</span>'}</span></td>` : ''}${hasCod() ? `<td class="r">${codText(d)}</td>` : ''}${hasCm() ? `<td class="r">${r.ptype?.cm != null ? `${r.ptype.cm}cm` : '<span class="sub">—</span>'}</td>` : ''}${hasType() ? `<td>${typeText(r.ptype)}</td>` : ''}${hasPay() ? `<td>${payText(r)}</td>` : ''}
      <td class="wrap" style="min-width:104px"><span class="stack"><span>${esc(shortName(c.grade) || '—')}${linkBtn('item', r.src, r.section)}</span>${d.base ? '<span class="sub">이 주문만 직접 고름</span>' : ''}${c.split?.length ? `<span class="sub"${c.split.some(x => x.value == null) ? ' style="color:var(--orange)"' : ''}>${esc(splitWhy(c))}</span>` : ''}${r.section === 'install' ? `<span class="sub">${edit ? `<select class="ps-region" data-region="${r.id}" aria-label="권역"><option value="">${d.region ? '주소대로' : REGIONS[c.region] || '권역 없음'}</option>${Object.entries(REGIONS).filter(([k]) => d.region === k || k !== c.region).map(([k, l]) => `<option value="${k}"${d.region === k ? ' selected' : ''}>${l}</option>`).join('')}</select>` : REGIONS[c.region] || ''}</span>` : ''}${r.section === 'install' ? `<span class="sub">${esc(c.rate_name || (c.rate === 1 ? '청구율 기본' : '청구율 모름'))} ${pct(c.rate)}${linkBtn('delivery', r.delivery_src, 'delivery')}</span>` : ''}${r.section === 'storage' && (edit || d.center) ? `<span>${centerPick(r, edit)}</span>` : ''}${r.section === 'storage' && c.claim == null && c.grade ? (d.stock != null ? `<span class="sub">청구 수량 ${c.qty == null ? '미입력' : `${dec(c.qty)}${esc(c.qty_unit || '')}`}</span><span class="sub">${typedQty(r) ? '적재 기준으로 계산한 값이 아님' : palletText(r)}</span>${edit ? '<button type="button" class="ct-link" data-go="pallet" style="align-self:flex-start">적재 기준 적기</button>' : ''}` : edit ? `<label class="sub">청구 수량${c.qty_unit ? `(${esc(c.qty_unit)})` : ''} <input class="inp sm" data-qty="${r.id}" inputmode="decimal" value="${d.qty ?? ''}" placeholder="${c.qty ?? '자동'}" style="display:inline-block;width:76px"></label>` : `<span class="sub">청구 수량 ${won(c.qty)}${esc(c.qty_unit || '')}</span>`) : ''}</span></td>
      ${extraRows().length ? `<td class="wrap" style="min-width:112px">${extraText(r, edit)}</td>` : ''}${levels.map(amount).join('')}<td class="r">${c.claim == null ? '<span class="sub">금액 없음</span>' : `<span class="sub">${won(Math.round(c.claim - feeOf(r)))}</span>${c.pay?.file && c.pay.rate === 0 ? `<div class="sub">파일 ${won(Math.round(c.pay.file))}</div>` : ''}`}</td>
      <td class="wrap" style="min-width:84px">${[...c.issues, ...c.notes, ...(r.source ? [r.source] : [])].map(i => tagOf(i)).join(' ') || `<span class="pill green">${r.dispatch ? '수송 정산대로' : '계약대로'}</span>`}${c.dup ? dupText(r, edit) : ''}${c.issues.length ? whyText(c) : ''}</td>
      <td>${doneText(r) ? doneText(r) : c.settled == null && s.status !== 'confirmed' ? '<span class="sub">처리 전</span>' : ''}${edit && (r.resolve || r.note || c.issues.length) ? `<input class="inp sm" data-note="${r.id}" maxlength="300" placeholder="메모" aria-label="순번 ${r.no} 메모" value="${esc(r.note || '')}" style="display:block;margin-top:6px;width:110px">` : r.note ? `<div class="sub">${esc(r.note)}</div>` : ''}</td></tr>`;
  }

  function bind() {
    const each = (q, f) => page.querySelectorAll(q).forEach(f), put = b => act(() => api(`/partner-settlements/${id}/rows`, { method: 'PUT', body: b }));
    const count = () => { const el = page.querySelector('[data-picked]'); if (!el) return; el.textContent = picked.size ? `${won(countOrders(s.rows.filter(r => picked.has(r.id))))}건 선택` : '주문을 골라 처리하세요'; each('[data-bulk]', b => { b.disabled = !picked.size; }); each('[data-worker-go]', b => { b.textContent = picked.size ? '고른 주문에 적용' : '모든 주문에 적용'; }); };
    each('[data-vat]', el => { el.onchange = () => act(() => api(`/partner-settlements/${id}/vat`, { method: 'POST', body: { on: el.checked } })); });
    each('[data-bytype]', el => { el.onchange = () => act(() => api(`/partner-settlements/${id}/by-type`, { method: 'POST', body: { customer: el.dataset.bytype, on: el.checked } })); });
    each('[data-tab]', b => { b.onclick = () => { tab = b.dataset.tab; draw(); }; });
    each('[data-words]', b => { b.onclick = () => words(...JSON.parse(b.dataset.words)); });
    each('[data-go="words"]', b => { b.onclick = () => { const r = s.rows.find(x => x.calc.issues.includes('split')) || s.rows.find(x => x.calc.split?.length); words(r.customer, r.section); }; });
    each('[data-split-bulk]', b => { b.onclick = () => pickSplit(s.rows.filter(r => picked.has(r.id)), put); });
    each('[data-go]:not([data-go="words"])', b => { b.onclick = () => { tab = b.dataset.go; view = 'open'; issue = ''; only = null; find = { ...NOFIND }; shown = PAGE; picked.clear(); draw(); page.querySelector('[data-tab]').scrollIntoView({ block: 'start', behavior: 'smooth' }); }; });
    each('[data-only]', b => { b.onclick = () => { only = { kind: tab, k: b.dataset.only }; tab = 'rows'; view = 'all'; issue = ''; find = { ...NOFIND }; shown = PAGE; picked.clear(); draw(); }; });
    each('[data-src]', b => { b.onclick = () => { tab = 'rows'; view = 'all'; issue = b.dataset.src; only = null; find = { ...NOFIND }; shown = PAGE; picked.clear(); draw(); }; });
    each('[data-jump]', b => { b.onclick = () => { jump = null; goJump(b.dataset.jump, 0); }; });
    each('[data-jump-go]', b => { b.onclick = () => goJump(jump.k, jump.at + Number(b.dataset.jumpGo)); });
    each('[data-jump-only]', b => { b.onclick = () => { only = only?.kind === 'ids' ? null : { kind: 'ids', k: jump.k, ids: new Set(jump.ids) }; goJump(jump.k, jump.at); }; });
    each('[data-jump-off]', b => { b.onclick = () => { const y = scrollY; jump = null; if (only?.kind === 'ids') only = null; draw(); scrollTo(0, y); }; });
    each('[data-clear]', b => { b.onclick = () => { only = null; picked.clear(); draw(); }; });
    each('[data-view]', b => { b.onclick = () => { view = b.dataset.view; shown = PAGE; picked.clear(); draw(); }; });
    each('[data-base]', el => { el.onchange = () => put({ ids: [Number(el.dataset.base)], base: el.value }).then(ok => { if (ok) toast('이 주문의 정산등급을 바꿨습니다.'); }); });
    each('[data-diff-why]', b => { b.onclick = () => { why = b.dataset.diffWhy; shown = PAGE; draw(); }; });
    each('[data-issue]', el => { el.onchange = () => { issue = el.value; shown = PAGE; picked.clear(); draw(); }; });
    each('[data-find]', f => {
      f.onsubmit = e => { e.preventDefault(); const v = k => f.elements[k]?.value.trim() || ''; find = { in: v('in'), q: v('q'), d1: v('d1'), d2: v('d2'), type: v('type') }; if (finding() && view !== 'price') view = 'all'; shown = PAGE; picked.clear(); draw(); };
      f.querySelector('[data-reset]')?.addEventListener('click', () => { find = { ...NOFIND }; shown = PAGE; picked.clear(); draw(); });
    });
    each('[data-more]', b => { b.onclick = () => { shown += PAGE; draw(); }; });
    each('[data-pick]', c => { c.onchange = () => { c.checked ? picked.add(Number(c.dataset.pick)) : picked.delete(Number(c.dataset.pick)); c.closest('tr').classList.toggle('sel', c.checked); count(); }; });
    each('[data-all]', a => { a.onchange = () => { each('[data-pick]', c => { c.checked = a.checked; c.closest('tr').classList.toggle('sel', c.checked); }); picked.clear(); if (a.checked) filtered().forEach(r => picked.add(r.id)); count(); }; }); // 아직 펼치지 않은 줄까지
    const workerIds = () => peerRows().filter(r => !picked.size || picked.has(r.id)).map(r => r.id);
    each('[data-worker-go]', b => { b.onclick = async () => {
      const worker = page.querySelector('[data-worker]').value, ids = workerIds();
      if (!worker) { toast('청구 협력사를 골라 주세요.', true); return; }
      if (!ids.length) { toast('고른 주문에는 동급 협력사가 없습니다.', true); return; }
      if (await put({ ids, worker })) { picked.clear(); draw(); }
    }; });
    each('[data-bulk="manual"]', b => { b.onclick = () => manual(s.rows.filter(r => picked.has(r.id)), put); });
    each('[data-bulk]:not([data-bulk="manual"])', b => { b.onclick = async () => { if (await put({ ids: [...picked], ...(b.dataset.bulk === 'free' ? { free: 1 } : { resolve: b.dataset.bulk }) })) { picked.clear(); draw(); } }; });
    each('[data-held]', b => { b.onclick = () => put({ ids: [Number(b.dataset.ids)], held: b.dataset.held }); });
    each('[data-dup]', b => { b.onclick = () => put({ ids: [Number(b.dataset.ids)], dup: b.dataset.dup }); });
    each('[data-dup-bulk]', b => { b.onclick = async () => {
      const ids = s.rows.filter(r => picked.has(r.id) && r.calc.issues.includes('dup')).map(r => r.id);
      if (!ids.length) { toast('중복 주문으로 표시된 주문을 먼저 체크해 주세요.', true); return; }
      if (await put({ ids, dup: b.dataset.dupBulk })) { toast(`중복 주문 ${won(ids.length)}개를 처리했습니다.`); picked.clear(); draw(); }
    }; });
    each('[data-extra-fix]', b => { b.onclick = () => { const [rid, key] = b.dataset.extraFix.split(':'); setExtra([s.rows.find(r => r.id === Number(rid))], key); }; });
    each('[data-extra-group]', b => { b.onclick = () => { const g = extraGroups().find(x => x.k === b.dataset.extraGroup); setExtra(g.lost, g.e.key); }; });
    each('[data-extra-bulk]', b => { b.onclick = () => bulkExtra(s.rows.filter(r => picked.has(r.id))); });
    each('[data-region]', el => { el.onchange = () => put({ ids: [Number(el.dataset.region)], region: el.value }); });
    // 칸을 떠날 때 저장. 저장 뒤 표를 다시 그려도 적던 칸은 draw 가 그대로 돌려놓으므로, 처음 값과 다르면 저장
    each('[data-pallet]', el => {
      el.onkeydown = e => { if (e.key === 'Enter') el.blur(); };
      el.onblur = () => {
        if (drawing || el.value.trim() === el.defaultValue) return;
        const change = Object.fromEntries([...page.querySelectorAll(`[data-pallet="${el.dataset.pallet}"]`)].map(x => [x.dataset.k, x.value.trim()]));
        savePallet([s.rows.find(r => r.id === Number(el.dataset.pallet))], change);
      };
    });
    each('[data-daily]', b => { b.onclick = () => showDaily(s.rows.find(r => r.id === Number(b.dataset.daily))); });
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
    each('[data-extra-kind]', el => { el.onchange = () => { extraKind = el.value; draw(); }; });
    each('[data-order]', b => { b.onclick = () => orderInfo(s.rows.find(r => r.id === Number(b.dataset.order))); });
    each('[data-relink]', b => { b.onclick = () => relink(s.rows.find(r => r.id === Number(b.dataset.relink)), b.dataset.kind); });
    each('[data-suggest]', b => { b.onclick = () => { const srcs = [...new Set(groups('item').filter(g => g.issues.item && suggestOf(g)?.target).map(g => g.r.src))]; b.disabled = true; act(async () => { const r = await api(`/partner-settlements/${id}/suggest`, { method: 'POST', body: { srcs } }); toast(`품목 ${won(r.saved)}개를 매칭했습니다.`); }); }; });
    each('[data-sheet-sync]', b => { b.onclick = () => { if (s.sheet.gone && !confirm(`시트에서 없어진 주문 ${won(s.sheet.gone)}건은 이 정산에서도 빠집니다. 맞출까요?`)) return; b.disabled = true; act(async () => { await api(`/partner-settlements/${id}/sheet`, { method: 'POST' }); toast('구글 시트와 맞췄습니다.'); }); }; });
    each('[data-link]', el => { el.onchange = () => { const [kind, customer, section, src] = JSON.parse(el.dataset.link); act(() => api(`/partner-settlements/${id}/map`, { method: 'POST', body: { kind, customer, section, src, target: el.value } })); }; });
    count();
    actions.querySelector('[data-xlsx]').onclick = () => exportRows();
    actions.querySelector('[data-more-file]')?.addEventListener('click', () => { ym = s.ym; }); // 같은 정산월로 엶
    actions.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!confirm('이 정산을 삭제할까요? 처리한 내용도 함께 지워지며 되돌릴 수 없습니다. 원자료 파일은 다시 올릴 수 있습니다.')) return;
      try { await api(`/partner-settlements/${id}`, { method: 'DELETE' }); toast('삭제했습니다.'); location.hash = '#/partner-settlements'; } catch (e) { fail(e); }
    });
    for (const el of [actions.querySelector('[data-confirm]'), page.querySelector('[data-confirm]')]) el?.addEventListener('click', async e => {
      const on = e.currentTarget.dataset.confirm === '1';
      if (on) try { if (!await gate(s.ym, [...new Set(s.rows.map(r => r.customer))], 'confirm')) return; } catch (err) { fail(err); return; } // 시작 전 항목이 남으면 확정하지 않음 (2027-01-02 사용자)
      const month = on && noMethod().length > 0;
      if (month && !await askMethod()) return;
      const text = on ? `고객사 청구 공급가 ${won(s.summary.settled_total.supply)}원으로 확정할까요?\n${s.summary.stages.filter(x => x.level).map(x => `${STAGES[x.level]} ${x.name} ${won(x.supply)}원`).join('\n')}\n확정하면 나중에 계약 단가가 바뀌어도 이 금액은 그대로입니다.` : '확정을 해제할까요? 지금 계약 단가로 다시 계산합니다.';
      // 0원 단가는 어느 품목의 어느 단계인지 보여 주고 따로 물음
      const free = on ? s.rows.filter(r => r.calc.notes.includes('zero')) : [], kinds = [...new Set(free.map(r => `${r.calc.grade || r.data.item || ''} (${(r.calc.free || []).join(', ')})`))];
      if (free.length && !confirm(`계약 단가가 0원인 줄이 ${won(free.length)}개 있습니다.\n\n${kinds.slice(0, 8).join('\n')}${kinds.length > 8 ? `\n그 밖에 ${kinds.length - 8}가지` : ''}\n\n무상이 맞으면 [확인], 단가를 아직 안 적었으면 [취소]를 누르고 계약에 적어 주세요.`)) return;
      if (confirm(text)) act(() => api(`/partner-settlements/${id}/confirm`, { method: 'POST', body: { confirmed: on, version: s.version, zero_ok: free.length ? 1 : 0, month_ok: month ? 1 : 0 } })).then(ok => ok && toast(on ? '확정했습니다.' : '확정을 해제했습니다.'));
    });
  }

  /** 추가비 (12-24 사용자 "추가비 정산을 청구율매칭 옆에 … 금액 노출 정산등급 설정"): 종류별 금액을 계약의 추가비 항목과 매칭 */
  const extraWord = () => s.rows.every(isParcel) ? '기타비용' : '추가비';
  /** 택배 기타비용은 부가합계와 공급가액을 함께 (12-24 사용자). 계산 값은 공급가액이고 부가합계 = × 1.1 */
  const withVat = v => won(Math.round(v * 1.1));
  const both = () => s.rows.every(isParcel);
  const claimHead = one => both() ? '<th class="r">기타비용(부가합계)</th><th class="r">기타비용(공급가액)</th>' : `<th class="r">${one}</th>`;
  const claimCells = (v, text = null) => { const t = f => text ?? (v == null ? '—' : f(v)); return `${both() ? `<td class="r"><b>${t(withVat)}</b></td>` : ''}<td class="r">${both() ? t(x => won(Math.round(x))) : `<b>${t(x => won(Math.round(x)))}</b>`}</td>`; };
  const extraRows = () => s.rows.filter(r => r.calc.extras?.length);
  const extraOf = (r, e, level) => r.resolve === 'exclude' ? 0 : r.calc.levels.find(l => l.level === level)?.extras?.[e.as || e.key];
  /** 계단배송비·사다리차·통행료·내림서비스 (12-24 사용자). 그 밖의 열에 적힌 금액은 정할 때까지 미분류 */
  const catOf = e => s.extra_kinds[e.as || e.key] ? e.as || e.key : '';
  const extraName = e => e.once ? esc(e.name) : !catOf(e) ? `<span class="tag o">미분류</span> ${esc(e.name)}` : e.as && e.as !== e.key ? `${esc(s.extra_kinds[e.as])} <span class="sub">(원자료 ${esc(e.name)})</span>` : esc(s.extra_kinds[e.key]);
  /** 추가비 항목 이름에서 품목명은 뺌 (12-24 사용자 "전자 피아노는 뺴줘"). 빼면 다른 항목과 같아 보일 때만 그대로. 뒤에 붙은 (실비)·+2층은 남김 */
  const extraShort = (customer, label) => {
    const x = Object.keys(s.extra_short).filter(k => k && (label === k || label.startsWith(`${k} (`) || label.startsWith(`${k} +`))).sort((a, b) => b.length - a.length)[0], v = x && s.extra_short[x];
    return !x || (s.choices[`${customer}|extra`] || []).some(y => y !== x && s.extra_short[y] === v) ? label : v + label.slice(x.length);
  };
  const extraRule = (r, e) => e.many ? `<span class="tag o">한 주문에 금액이 다름</span><div class="sub">${esc(e.many)}</div>` : e.found ? esc(e.label ? extraShort(r.customer, e.label) : '계약에 있음') : '<span class="tag o">계약에 없음</span>';
  const extraKey = (r, e) => [r.customer, r.section, e.many ? 'many' : '', e.src || e.name].join('\n');
  const isLost = (r, e) => r.calc.settled == null && r.calc.levels.some(l => extraOf(r, e, l.level) == null);
  const extraText = (r, edit) => (r.calc.extras || []).map(e => `<span class="stack" style="align-items:flex-start;margin-bottom:4px"><span>${extraName(e)} <b>${e.claim == null ? '' : isParcel(r) ? withVat(e.claim) : won(Math.round(e.claim))}</b>${edit && r.resolve !== 'exclude' ? ` <button type="button" class="ct-link" data-extra-fix="${r.id}:${e.key}">매칭</button>` : ''}</span>${isParcel(r) && e.claim != null ? `<span class="sub">공급가액 ${won(Math.round(e.claim))}</span>` : ''}<span class="sub">${extraRule(r, e)}</span>${who(e)}</span>`).join('') || '<span class="sub">—</span>';
  /** 같은 고객사에서 종류와 금액이 같은 추가비끼리. 한 번 매칭하면 다음 달에도 그대로 */
  function extraGroups() {
    const map = new Map();
    for (const r of extraRows()) for (const e of r.calc.extras) {
      if (e.once) continue; // 같은 주문의 다른 줄에 이미 넣은 추가비
      const k = extraKey(r, e);
      if (!map.has(k)) map.set(k, { k, e, r, all: [], rows: [], lost: [] });
      const g = map.get(k); g.all.push(r);
      if (e.by || e.at) continue; // 주문마다 직접 정한 것은 매칭과 따로
      if (!g.rows.length) Object.assign(g, { e, r });
      g.rows.push(r);
      if (isLost(r, e)) g.lost.push(r);
    }
    return [...map.values()].sort((x, y) => !!y.lost.length - !!x.lost.length || x.e.name.localeCompare(y.e.name) || x.e.claim - y.e.claim);
  }
  /** 계약의 추가비 항목 고르기. 항목 옆에 고객사 금액 */
  const extraOptions = (customer, now, empty) => {
    const list = s.choices[`${customer}|extra`] || [];
    return options((now && !list.includes(now) ? [...list, now] : list).map(x => ({ id: x, name: choiceText(extraShort(customer, x), s.choice_info?.[`${customer}|extra`]?.[x]) })), now, { empty });
  };
  const extraNow = (customer, e) => e.found && !e.at ? (s.choices[`${customer}|extra`] || []).find(x => e.label === x || e.label === `${x} (실비)` || String(e.label).startsWith(`${x} +`)) || '' : '';
  function extraCard(edit) {
    const rows = extraRows();
    if (!rows.length) return '<section class="card"><div class="empty">추가비가 적힌 주문이 없습니다. 파일에 사다리차, 양중비, 내림서비스, 통행료, 권역비, 기타비용(택배는 기타운임) 열이 있는데 나오지 않으면, 파일을 올릴 때 [시트와 열 확인]에서 그 열을 지정했는지 확인해 주세요.</div></section>';
    const many = new Set(rows.map(r => r.customer)).size > 1, asKey = e => catOf(e) || 'none';
    const levels = [...new Set(rows.flatMap(r => r.calc.levels.map(l => l.level)))].sort(), kinds = [...Object.entries(s.extra_kinds), ...(rows.some(r => r.calc.extras.some(e => !e.once && !catOf(e))) ? [['none', '미분류']] : [])];
    if (extraKind && !kinds.some(([k]) => k === extraKind)) extraKind = '';
    const list = rows.flatMap(r => r.calc.extras.map(e => ({ r, e }))), sum = (l, f) => l.reduce((a, x) => a + (f(x) || 0), 0), head = levels.map(l => `<th class="r">${STAGES[l].replace(' 협력사', '')}</th>`).join('');
    const totals = (l, name, b = '') => { const on = l.filter(x => x.r.resolve !== 'exclude'), lost = countOrders([...new Set(on.filter(x => isLost(x.r, x.e)).map(x => x.r))]); return `<tr${b}><td><b>${name}</b></td><td class="r">${won(countOrders([...new Set(l.map(x => x.r))]))}건</td>${claimCells(sum(on, x => x.e.claim))}${levels.map(v => `<td class="r"><b>${won(Math.round(sum(on, x => extraOf(x.r, x.e, v))))}</b></td>`).join('')}<td>${!l.length ? '<span class="sub">없음</span>' : lost ? `<span class="tag o">금액 모름 ${lost}건</span>` : '<span class="pill green">모두 정해짐</span>'}</td></tr>`; };
    const show = list.filter(x => !extraKind || asKey(x.e) === extraKind);
    const cells = (r, e) => levels.map(l => { const v = extraOf(r, e, l); return `<td class="r">${r.resolve === 'exclude' ? '<span class="sub">제외</span>' : !r.calc.levels.some(y => y.level === l) ? '<span class="sub">—</span>' : v == null ? '<span class="tag o">모름</span>' : won(v)}</td>`; }).join('');
    return `<section class="card"><div class="card-h"><h2>${extraWord()} 매칭</h2><span class="sub">${extraWord()}의 종류와 금액마다 계약의 정산등급을 고릅니다. 한 번 매칭하면 다음 달 정산에도 그대로 적용됩니다</span></div><div class="scroll-x"><table class="t ps"><thead><tr>${many ? '<th>고객사</th>' : ''}<th>${extraWord()}</th>${claimHead('원자료 금액')}<th class="r">주문건수</th><th>계약의 정산등급</th>${head}<th>확인 내용</th><th></th></tr></thead><tbody>
      ${extraGroups().map(g => { const { e, r } = g, choices = s.choices[`${r.customer}|extra`] || [], own = g.all.length - g.rows.length;
        // 자동으로 찾으면 품목의 정산등급마다 다른 계약 줄이 될 수 있음
        const found = [...new Map(g.rows.map(x => { const y = x.calc.extras.find(z => extraKey(x, z) === g.k); return [y.found ? y.label : '', { x, y }]; })).entries()], mixed = found.length > 1, now = mixed ? '' : extraNow(r.customer, e);
        return `<tr>${many ? `<td>${esc(r.customer)}</td>` : ''}<td><b>${extraName(e)}</b></td>${claimCells(e.claim)}<td class="r">${won(countOrders(g.all))}건</td>
        <td class="wrap">${!g.rows.length ? '<span class="sub">주문마다 직접 정함</span>' : e.many ? extraRule(r, e) : edit && choices.length ? `<select class="inp sm" data-link="${esc(JSON.stringify(['extra', r.customer, r.section, e.src]))}" aria-label="${esc(e.src || '')} 계약 항목" style="width:300px">${extraOptions(r.customer, now, mixed ? '품목의 정산등급마다 다름' : now ? '자동으로 찾기' : '고르세요')}</select>${mixed ? `<div class="sub">${found.map(([l]) => esc(l ? extraShort(r.customer, l) : '계약에 없음')).join(', ')}</div>` : ''}` : e.found ? extraRule(r, e) : `<span class="sub">${isParcel(r) ? '계약 등록의 [택배비 추가비용]에 이 기타비용의 부가합계와 정산등급, 단가를 적어 주세요' : '계약에 추가비 항목이 없습니다'}</span>`}${own && g.rows.length ? `<div class="sub">${won(own)}건은 주문에서 직접 정함</div>` : ''}</td>
        ${mixed ? levels.map(l => `<td class="r">${[...new Set(found.map(([, { x, y }]) => { const v = extraOf(x, y, l); return v == null ? '모름' : won(v); }))].join('<br>')}</td>`).join('') : g.rows.length ? cells(r, e) : levels.map(() => '<td class="r"><span class="sub">—</span></td>').join('')}<td>${g.lost.length ? `<span class="tag o">매칭 필요 ${won(countOrders(g.lost))}건</span>` : '<span class="pill green">정해짐</span>'}</td><td><span style="display:flex;gap:6px">${edit && g.lost.length ? `<button type="button" class="btn sm" data-extra-group="${esc(g.k)}">금액 적기</button>` : ''}<button type="button" class="btn sm" data-only="${esc(g.k)}">주문 보기</button></span></td></tr>`; }).join('')}</tbody></table></div></section>
      <section class="card"><div class="card-h"><h2>종류별 합계</h2><span class="sub">공급가이며, 본체와 하체로 나뉜 주문도 한 번만 넣습니다. 주문별 금액에 이미 들어 있습니다. 제외한 주문은 합계에서 뺍니다</span></div><div class="scroll-x"><table class="t ps"><thead><tr><th>종류</th><th class="r">주문건수</th>${claimHead('원자료')}${head}<th>확인 내용</th></tr></thead><tbody>${kinds.filter(([k]) => !s.rows.every(isParcel) || k === 'other' || list.some(x => asKey(x.e) === k)).map(([k, n]) => totals(list.filter(x => !x.e.once && asKey(x.e) === k), esc(n))).join('')}${kinds.length > 1 ? totals(list.filter(x => !x.e.once), '합계') : ''}</tbody></table></div></section>
      <section class="card"><div class="card-h"><h2>${extraWord() === '추가비' ? '추가비가' : '기타비용이'} 붙은 주문</h2><select class="inp" data-extra-kind aria-label="추가비 종류" style="width:auto"><option value="">모든 종류</option>${kinds.map(([k, n]) => `<option value="${k}"${extraKind === k ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></div><div class="scroll-x"><table class="t ps ps-exlist"><thead><tr><th>순번</th><th>일자</th><th>고객명</th><th>품목명</th><th>${extraWord()}</th>${claimHead('원자료')}<th>적용한 계약 항목</th>${head}<th></th></tr></thead><tbody>
      ${show.map(({ r, e }) => `<tr><td>${r.no}</td><td>${esc(r.data.date?.slice(5) || '—')}</td><td><button type="button" class="ct-link one-who" data-order="${r.id}" title="${esc(r.data.recipient || '')}">${esc(r.data.recipient || '상세')}</button></td><td class="wrap">${esc(r.data.item || r.data.type || '—')}</td><td>${extraName(e)}</td>${claimCells(e.claim)}<td class="wrap"><span class="stack"><span>${extraRule(r, e)}</span>${who(e)}</span></td>${cells(r, e)}<td>${edit && r.resolve !== 'exclude' ? `<button type="button" class="btn sm" data-extra-fix="${r.id}:${e.key}">매칭</button>` : r.resolve ? `<span class="pill navy">${RESOLVE[r.resolve] || ''}</span>` : ''}</td></tr>`).join('')}</tbody></table></div></section>`;
  }
  /** 고른 주문에서 아직 모르는 추가비를 한 번에. 종류가 섞이면 따로 */
  function bulkExtra(rows) {
    const list = rows.filter(r => r.resolve !== 'exclude' && r.calc.extras?.length), open = list.flatMap(r => r.calc.extras.filter(e => isLost(r, e)).map(e => e.key)), keys = [...new Set(open.length ? open : list.flatMap(r => r.calc.extras.map(e => e.key)))];
    if (!list.length) { toast('추가비가 붙은 주문을 먼저 체크해 주세요.', true); return; }
    if (keys.length > 1) { toast('추가비 종류가 다른 주문은 따로 골라 주세요.', true); return; }
    setExtra(list.filter(r => r.calc.extras.some(e => e.key === keys[0])), keys[0]);
  }
  /** 메모에 적힌 금액. 착불 금액은 뺌. 저절로 넣지 않고 누르면 들어감 */
  const memoMoney = d => [...`${d.msg || ''} ${d.memo || ''}`.matchAll(/(\d+(?:\.\d+)?)\s*만\s*(\d)?\s*(?:천)?\s*원?|(\d{1,3}(?:,\d{3})+|\d{4,7})\s*원/g)].map(m => m[3] ? Number(m[3].replace(/,/g, '')) : Number(m[1]) * 10000 + (m[2] ? Number(m[2]) * 1000 : 0)).filter((v, i, a) => v > 0 && v !== Number(d.cod) && a.indexOf(v) === i);
  /** 추가비 정하기: 계약 항목 고르기(같은 종류·금액 모두) / 금액 적기 / 추가비 없음(고른 주문만) */
  function setExtra(rows, key) {
    const first = rows[0], d = first.data, e = first.calc.extras.find(x => x.key === key), one = rows.length === 1, path = r => r.calc.levels.map(l => `${l.level}${l.name}`).join('|');
    if (rows.some(r => !r.calc.levels.length)) { toast('계약이나 청구 협력사를 먼저 정해 주세요. 단계를 알 수 없어 추가비를 정할 수 없습니다.', true); return; }
    if (rows.some(r => path(r) !== path(first))) { toast('청구 협력사가 다른 주문은 따로 골라 주세요.', true); return; }
    const srcs = [...new Set(rows.map(r => extraKey(r, r.calc.extras.find(x => x.key === key))))], choices = srcs.length === 1 && !e.many && !e.once ? s.choices[`${first.customer}|extra`] || [] : [], fixed = rows.some(r => r.calc.extras.find(x => x.key === key).at);
    const mode0 = e.at ? (e.none ? 'none' : 'money') : choices.length ? 'grade' : 'money', now = extraNow(first.customer, e), hints = one ? [...new Set([Math.round(e.claim * 100) / 100, ...memoMoney(d)])] : srcs.length === 1 ? [Math.round(e.claim * 100) / 100] : [];
    const radio = (v, l, sub) => `<label style="display:flex;gap:8px;align-items:flex-start"><input type="radio" name="mode" value="${v}"${mode0 === v ? ' checked' : ''} style="margin-top:3px"><span><b>${l}</b><span class="sub" style="display:block">${sub}</span></span></label>`;
    const m = modal(`${isParcel(first) ? '기타비용' : '추가비'} 매칭${isParcel(first) ? '' : ` · ${e.name}`}`, `<div class="grid" style="grid-template-columns:1fr">
      <div class="scroll-x"><table class="t ps-now"><thead><tr><th>주문</th><th>${extraWord()}</th>${claimHead('원자료 금액')}${one ? '<th>배송메세지 · 기사메모</th>' : ''}</tr></thead><tbody><tr><td class="wrap">${one ? esc([`순번 ${first.no}`, d.recipient, d.item].filter(Boolean).join(' · ')) : `${won(countOrders(rows))}건`}</td><td>${extraName(e)}</td>${claimCells(e.claim, srcs.length > 1 ? '주문마다 다름' : null)}${one ? `<td class="wrap"><span class="stack">${memoText(first) || '<span class="sub">—</span>'}</span></td>` : ''}</tr></tbody></table></div>
      ${e.many ? `<div class="notice" style="display:block">한 주문에 적힌 금액이 서로 다릅니다(${esc(e.many)}). 추가비를 넣을 순번에는 금액을 적고, 나머지 순번은 [추가비 없음]으로 정해 주세요.</div>` : e.once ? `<div class="notice" style="display:block">같은 주문이라 순번 ${e.once}에 한 번만 넣었습니다. 추가비가 따로 더 들었을 때만 금액을 적어 주세요.</div>` : ''}
      ${choices.length ? `${radio('grade', '계약의 정산등급 고르기', `${esc(e.name)} ${isParcel(first) ? `(부가합계) ${withVat(e.claim)}` : won(Math.round(e.claim))}원인 모든 주문과 다음 달 정산에도 적용됩니다`)}<select class="inp" data-grade aria-label="계약의 정산등급">${extraOptions(first.customer, now, now ? '자동으로 찾기' : '고르세요')}</select>` : ''}
      ${radio('money', '금액 직접 적기', one ? '이 주문에만 적용됩니다' : '고른 주문에만 적용됩니다')}
      <div data-money class="grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr))"><label class="field">종류<select class="inp" data-as>${options(Object.entries(s.extra_kinds).map(([id, name]) => ({ id, name })), catOf(e), catOf(e) ? {} : { empty: '고르세요' })}</select></label>
      ${first.calc.levels.map(l => `<label class="field">${STAGES[l.level]} ${esc(l.name)}${l.level ? '' : ' (고객사 청구)'}<input class="inp" data-level="${l.level}" inputmode="decimal" placeholder="공급가" value="${one || e.at ? extraOf(first, e, l.level) ?? '' : ''}"></label>`).join('')}
      ${hints.length ? `<div class="sub" style="grid-column:1/-1">모든 단계에 같은 금액 넣기: ${hints.map((v, i) => `<button type="button" class="btn sm" data-hint="${v}">${won(v)}${i ? ' (메모)' : isParcel(first) ? ' (공급가액)' : ' (원자료)'}</button>`).join(' ')}</div>` : ''}</div>
      ${radio('none', '추가비 없음', '모든 단계에 0원으로 넣고 청구하지 않습니다')}</div>`, { wide: true, footer: `${fixed ? '<button type="button" class="btn" data-undo style="margin-right:auto">정한 내용 되돌리기</button>' : ''}<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>` });
    const $m = q => m.el.querySelector(q), pick = v => { const x = $m(`[name=mode][value=${v}]`); if (x) x.checked = true; };
    m.el.querySelectorAll('[data-money] .inp').forEach(x => x.addEventListener('input', () => pick('money')));
    $m('[data-grade]')?.addEventListener('change', () => pick('grade'));
    m.el.querySelectorAll('[data-hint]').forEach(b => { b.onclick = () => { m.el.querySelectorAll('[data-level]').forEach(i => { i.value = b.dataset.hint; }); pick('money'); }; });
    const send = extra => api(`/partner-settlements/${id}/rows`, { method: 'PUT', body: { ids: rows.map(r => r.id), extra: { key, ...extra } } }), done = ok => { if (ok) { m.close(); picked.clear(); draw(); } };
    const undo = $m('[data-undo]');
    if (undo) undo.onclick = async () => done(await act(() => send({ undo: true })));
    $m('[data-ok]').onclick = async () => {
      const mode = $m('[name=mode]:checked').value, grade = $m('[data-grade]')?.value;
      if (mode === 'money' && !$m('[data-as]').value) { toast('추가비 종류를 골라 주세요.', true); return; }
      if (mode === 'grade' && !grade && !now) { toast('계약의 정산등급을 골라 주세요.', true); return; }
      done(await act(async () => {
        if (mode === 'none') await send({ none: true });
        else if (mode === 'money') await send({ as: $m('[data-as]').value, levels: Object.fromEntries([...m.el.querySelectorAll('[data-level]')].map(i => [i.dataset.level, i.value.trim()])) });
        else {
          await api(`/partner-settlements/${id}/map`, { method: 'POST', body: { kind: 'extra', customer: first.customer, section: first.section, src: e.src, target: grade } });
          if (fixed) await send({ undo: true });
        }
      }));
    };
  }

  /** 주문 한 건의 주소·메모·착불·단가 (12-24 사용자 "주문건의 주소를 볼수 있는 화면"). 주소는 이 화면에만 나오고 문서와 엑셀에는 넣지 않음 */
  function orderInfo(r) {
    const d = r.data, c = r.calc, off = r.resolve === 'exclude';
    const addr = d.addr || d.address ? `<b>${esc(d.addr || d.address)}</b>${d.addr || r.bill_row ? '' : '<div class="sub">번지까지 보려면 파일을 다시 올려 주세요</div>'}` : '<span class="sub">원자료에 주소가 없습니다</span>';
    const memo = MEMO_SECTIONS.includes(r.section) ? [['배송메세지', esc(d.msg || '') || '—'], ['기사메모', esc(d.memo || '') || '—']] : [];
    const order = r.section !== 'handling' ? [] : [['연락처', esc(d.phone || '')], ...(d.sealed ? [['', '<button type="button" class="btn sm" data-private>연락처·전체 주소 보기</button>']] : []), ['쇼핑몰', esc(d.mall || '')], ['확정일', esc(d.fix_date || '')], ['배송사 · 배송기사', esc([d.ship_by, d.driver].filter(Boolean).join(' · '))], ['센터·납품처', esc(d.center || '')], ['구분 · 내역', esc([d.kind, d.type].filter(Boolean).join(' · '))], ['등록구분', esc(d.reg_kind || '')], ['배송구분', esc(d.ship_kind || '')], ['배송메세지·요구사항', esc(d.msg || '')], ['기사메모', esc(d.memo || '')]];
    const list = [
      ...(r.section === 'transport' || r.section === 'storage' ? [] : [['주소', addr]]), ...(r.section === 'install' ? [['권역', esc(REGIONS[c.region] || '모름')]] : []), ...memo,
      ...(r.section === 'install' ? [['착불', codText(d)]] : []), ['비고', esc(d.note || '')], ...order,
      ...(r.section === 'handling' ? [['주문번호', esc(d.order_no || '')], ['오더번호', esc(d.order_no2 || '')]] : [['주문번호', esc([...new Set([d.order_no, d.order_no2].filter(Boolean))].join(' / '))]]), ['일자', esc([d.date, d.reg_date && d.reg_date !== d.date && `등록 ${d.reg_date}`].filter(Boolean).join(' · '))],
      ['품목코드', esc(d.item_code || '')], ['품목명', esc([d.item, d.type].filter(Boolean).join(' · '))], ...(isParcel(r) ? [['세변합', r.ptype?.cm != null ? `${r.ptype.cm}cm` : ''], ['운임타입', r.ptype?.type || r.ptype?.need ? typeText(r.ptype) : ''], ['청구율', `${payText(r)}${c.pay?.rate === 0 && c.pay.file ? ` 파일 금액 ${won(Math.round(c.pay.file))}원` : ''}`]] : []), ['수량', d.qty == null ? '' : won(d.qty)], ['주문유형 · 상태', esc(typeOf(r))],
      // 정산등급은 품목마다 고정, 세 구분은 이 주문의 내용으로 정함 (12-24 사용자)
      [MEMO_SECTIONS.includes(r.section) ? '정산등급' : '계약 단가 항목', c.base || c.grade ? esc(shortName(c.base || c.grade)) : '<span class="tag o">미정</span>'],
      ...(MEMO_SECTIONS.includes(r.section) ? Object.entries(SPLITS).map(([k, l]) => { const x = c.split?.find(y => y.key === k); return [l, !x ? c.base ? '구분 없음' : '<span class="tag o">미정</span>' : `${x.value == null ? '<span class="tag o">미정</span>' : esc(x.value || '일반')}${x.from ? ` <span class="sub">${esc(x.from)}</span>` : ''}`]; }) : []), ...(r.section === 'install' ? [['청구율', `${esc(c.rate_name || '')} ${pct(c.rate)}`.trim()]] : []),
      ...(c.extras || []).map(e => [`${extraWord()} · ${extraName(e)}`, `${e.claim == null ? '' : isParcel(r) ? `부가합계 ${withVat(e.claim)}원, 공급가액 ${won(Math.round(e.claim))}원 · ` : `원자료 ${won(Math.round(e.claim))}원 · `}${extraRule(r, e)} ${who(e)}<div class="sub">${c.levels.map(l => `${STAGES[l.level].replace(' 협력사', '')} ${extraOf(r, e, l.level) == null ? '모름' : won(extraOf(r, e, l.level))}`).join(' / ')}</div>`]),
      ...c.levels.map(l => [`${STAGES[l.level]} ${esc(l.name)}`, off ? '제외' : l.amount == null ? '모름' : `${won(Math.round(l.amount))}원${isParcel(r) && feeAt(l) && r.resolve !== 'manual' ? ` <span class="sub">단가 ${won(Math.round(l.amount - feeAt(l)))}원 + 기타비용 ${won(Math.round(feeAt(l)))}원</span>` : ''}${l.fee ? ` <span class="sub">설치금액 ${won(Math.round(l.base))}원 − 수수료 ${l.fee_rate}% ${won(Math.round(l.fee))}원</span>` : ''}`]), [isParcel(r) ? '원자료 청구단가' : '원자료 금액', c.claim == null ? '' : `${won(Math.round(c.claim - feeOf(r)))}원${feeOf(r) ? ` · 기타비용 ${won(Math.round(feeOf(r)))}원` : ''}`],
    ].filter(x => x[1]);
    const m = modal(`순번 ${r.no}${d.recipient ? ` · ${d.recipient}` : ''}`, `<table class="t ps-order"><tbody>${list.map(([k, v]) => `<tr><th style="width:150px;text-align:left">${k}</th><td class="wrap">${v}</td></tr>`).join('')}</tbody></table>`, { footer: '<button type="button" class="btn" data-close>닫기</button>' });
    const see = m.el.querySelector('[data-private]');
    if (see) see.onclick = async () => { see.disabled = true; try { const x = await api(`/partner-settlements/${id}/private`, { method: 'POST', body: { row: r.id } }); see.parentElement.innerHTML = [x.phone, x.address].filter(Boolean).map(v => `<div><b>${esc(v)}</b></div>`).join(''); } catch (err) { see.disabled = false; fail(err); } };
  }

  /** 품목 단가 매칭 창에서 배송구분을 판단할 근거: 메모와 청구율 (12-29 사용자). 본체·하체처럼 한 주문의 다른 순번에만 적힌 메모도 보여 줌 */
  function matchFacts(r) {
    const c = r.calc, d = r.data, others = r.order ? s.rows.filter(x => x !== r && x.order === r.order) : [];
    const memo = [['msg', '배송메세지'], ['memo', '기사메모']].map(([k, l]) => {
      const seen = new Set([d[k]]), more = others.filter(x => x.data[k] && !seen.has(x.data[k]) && seen.add(x.data[k]));
      return [l, [d[k] ? markWords(r, d[k]) : more.length ? '' : `<span class="sub">${wrote() ? '적힌 내용 없음' : '저장되지 않음'}</span>`, ...more.map(x => `<span class="sub">같은 주문 순번 ${x.no}</span> ${esc(x.data[k])}`)].filter(Boolean).map(x => `<div>${x}</div>`).join('')];
    });
    const why = (c.split || []).filter(x => x.from).map(x => `${SPLITS[x.key]} ${x.value == null ? '미정' : esc(x.value || '일반')} <span class="sub">${esc(x.from)}</span>`).join('<br>');
    const rates = [...new Set(c.levels.map(l => l.rate))], rate = rates.length > 1 ? c.levels.map(l => `${STAGES[l.level]} ${l.rate == null ? '모름' : pct(l.rate)}`).join(' / ') : c.rate == null ? '' : pct(c.rate);
    const bill = r.section === 'install' ? [
      ['주문유형 · 상태', [d.order_type, d.status].map(x => esc(x || '(빈칸)')).join(' · ')],
      ['적용 청구율', `${rate ? `<b>${rate}</b>` : '<span class="tag o">미정</span>'} <span class="sub">${c.rate_name ? `계약 항목: ${esc(c.rate_name)}` : c.rate === 1 ? '계약에 청구율이 없어 100%' : '청구율 매칭에서 정해 주세요'}</span>`],
      ['원자료 청구율', c.claim_rate == null ? '' : `${pct(c.claim_rate)}${c.notes.includes('ratio') ? ' <span class="tag o">계약과 다름</span>' : ''}`],
    ] : isParcel(r) ? [['지불조건 · 청구율', payText(r)]] : [];
    return `<table class="t ps-order"><tbody>${[...memo, ['구분을 정한 근거', why], ...bill].filter(x => x[1]).map(([k, v]) => `<tr><th style="width:130px;text-align:left">${k}</th><td class="wrap">${v}</td></tr>`).join('')}</tbody></table>${wrote() ? '' : `<div class="notice">이 정산에는 배송메세지와 기사메모가 저장되어 있지 않습니다. 원자료에 있으면 이 정산을 삭제하고 파일을 다시 올려 주세요.</div>`}`;
  }

  /** 자동으로 찾은 단가나 청구율이 틀렸을 때 바꾸기. 둘은 따로 이음. 같은 표기의 다른 줄에도 함께 적용 */
  function relink(r, kind) {
    const c = r.calc, d = r.data, none = '<span class="tag o">미정</span>', auto = '<span class="sub">저장하면 자동으로 찾습니다</span>';
    const rate = kind === 'delivery', section = rate ? 'delivery' : r.section, src = rate ? r.delivery_src : r.src, now = (rate ? r.calc.rate_name : r.calc.base ?? r.calc.grade) || '';
    // 첫 줄은 지금 누른 주문 한 건의 값 (12-24 사용자). 아래에서 바꾸면 바로 따라 바뀜
    const split = ['install', 'parcel', 'return'].includes(section), grade = split ? '정산등급' : '계약 단가 항목';
    // 세트·배송·등급구분은 이 주문에만 직접 고름 (12-24 사용자 "수정할 수가 없어"). 고를 것은 그 정산등급의 계약 줄에 있는 구분뿐
    const kinds = s.kinds?.[`${r.customer}|${section}`] || {}, keys = split ? Object.keys(SPLITS) : [];
    const picks = Object.fromEntries(keys.map(k => [k, d.pick?.[k] || '']));
    const kindOf = (k, v) => {
      if (!v) return none;
      const list = kinds[v]?.[k] || [], x = v === now && !d.pick?.[k] ? c.split?.find(y => y.key === k) : null;
      if (list.length < 2) return esc(list[0] || '구분 없음');
      return `<select class="inp sm" style="min-width:148px" data-kind-of="${k}" aria-label="${SPLITS[k]}">${options(list.map(y => ({ id: y || '-', name: y || '일반' })), picks[k], { empty: `자동${x ? ` (${x.value == null ? '미정' : x.value || '일반'})` : ''}` })}</select>`;
    };
    const heads = rate ? ['변환 전 (원자료)', '변환 후 (계약 청구율)'] : [...keys.map(k => SPLITS[k]), grade];
    const std = c.std?.every(Boolean) ? c.std.join(' · ') : '';
    const cells = v => {
      const pick = v || now;
      if (!rate) return [...keys.map(k => kindOf(k, pick)), v === '' ? (now ? auto : none) : `<b>${esc(choiceText(shortName(pick), s.choice_info?.[`${r.customer}|${section}`]?.[pick]))}</b>`];
      const pctOf = v ? s.rates?.[r.customer]?.[v] : c.rate == null ? null : c.rate * 100;
      return [esc([d.order_type || '(빈칸)', d.status || '(빈칸)'].join(' | ')), v === '' && now ? auto : v || std ? `<b>${esc(v || std)}</b>${pctOf == null || Number.isNaN(Number(pctOf)) ? '' : ` <span class="sub">청구율 ${dec(pctOf)}%</span>`}` : none];
    };
    const m = modal(rate ? '청구율 매칭' : '품목 단가 매칭', `<div class="grid" style="grid-template-columns:1fr"><div class="scroll-x"><table class="t ps-now"><thead><tr>${heads.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody><tr>${cells('').map(x => `<td class="wrap">${x}</td>`).join('')}</tr></tbody></table></div>
      ${rate ? '' : `<span class="sub">${esc([d.recipient, src].filter(Boolean).join(' · '))}</span>${split ? matchFacts(r) : ''}`}<label class="field">${rate ? '계약의 청구율 항목' : grade}<select class="inp" data-k>${gradeOptions(s.choices[`${r.customer}|${section}`] || [], now, '자동으로 찾기', `${r.customer}|${section}`)}</select></label>
      <span class="sub">${d.base && !rate ? '이 주문은 정산등급을 직접 고른 주문이라 여기서 바꿔도 <b>이 주문에만</b> 적용됩니다. "자동으로 찾기"를 고르면 다른 주문과 같아집니다.' : split ? `${esc(grade)}은 같은 품목의 모든 주문과 다음 달 정산에도 적용됩니다. 첫 줄의 ${keys.map(k => SPLITS[k]).join('·')}은 <b>이 주문에만</b> 적용되고, "자동"으로 두면 구분 규칙대로 정합니다.` : '같은 표기의 모든 주문과 다음 달 정산에도 적용됩니다.'}</span></div>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>', wide: split });
    const sel = m.el.querySelector('[data-k]'), show = () => { const list = cells(sel.value); m.el.querySelectorAll('.ps-now td').forEach((td, i) => { td.innerHTML = list[i]; });
      m.el.querySelectorAll('[data-kind-of]').forEach(el => { el.onchange = () => { picks[el.dataset.kindOf] = el.value; }; }); };
    sel.addEventListener('change', show); show();
    m.el.querySelector('[data-ok]').onclick = async () => {
      const target = sel.value;
      // 화면에 고르는 칸이 없는 구분은 자동으로 되돌림 (정산등급을 바꾸면 전에 고른 구분이 계약에 없을 수 있음)
      const pick = Object.fromEntries(keys.map(k => [k, m.el.querySelector(`[data-kind-of="${k}"]`)?.value || '']).filter(([k, v]) => v !== (d.pick?.[k] || '')));
      if (await act(async () => {
        if (d.base && !rate && target !== now) await api(`/partner-settlements/${id}/rows`, { method: 'PUT', body: { ids: [r.id], base: target } });
        else if (target !== now) await api(`/partner-settlements/${id}/map`, { method: 'POST', body: { kind, customer: r.customer, section, src, target } });
        if (Object.keys(pick).length) await api(`/partner-settlements/${id}/rows`, { method: 'PUT', body: { ids: [r.id], pick } });
      })) m.close();
    };
  }

  const words = (customer, section) => editWords(customer, section, s.sections[section], () => load().catch(fail));
  /** 고른 주문의 세트·배송·등급구분을 직접 정함. 규칙보다 먼저 */
  async function pickSplit(rows, put) {
    const list = rows.filter(r => r.calc.split?.length), first = list[0];
    if (!first) { toast('구분을 정할 주문을 먼저 체크해 주세요. 구분에 따라 단가가 나뉜 품목만 고를 수 있습니다.', true); return; }
    if (list.some(r => r.customer !== first.customer || r.section !== first.section)) { toast('고객사가 다른 주문은 따로 골라 주세요.', true); return; }
    let w;
    try { w = await api('/settlement-maps/words', { query: { customer: first.customer, section: first.section } }); } catch (e) { fail(e); return; }
    const m = modal('구분 선택', `<div class="grid" style="grid-template-columns:1fr">${w.keys.map(k => { const now = new Set(list.map(r => r.data.pick?.[k.key] || '')); return `<label class="field">${esc(k.label)}<select class="inp" data-k="${k.key}">${now.size > 1 ? '<option value="keep" selected>바꾸지 않음</option>' : ''}${[['', '규칙대로 자동'], ['-', '일반 (구분 없음)'], ...k.values.map(v => [v.value, v.value])].map(([v, l]) => `<option value="${esc(v)}"${now.size === 1 && now.has(v) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`; }).join('')}
      <span class="sub">고른 주문 ${won(countOrders(list))}건에만 적용됩니다.</span></div>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>적용</button>' });
    m.el.querySelector('[data-ok]').onclick = async () => {
      const pick = Object.fromEntries([...m.el.querySelectorAll('[data-k]')].filter(x => x.value !== 'keep').map(x => [x.dataset.k, x.value]));
      if (await put({ ids: list.map(r => r.id), pick })) { m.close(); picked.clear(); draw(); }
    };
  }

  /** 단계별 금액 직접 입력. 단계가 같은 주문끼리만 한꺼번에 */
  function manual(rows, put) {
    const first = rows[0], path = r => r.calc.levels.map(l => `${l.level}${l.name}`).join('|');
    if (rows.some(r => !r.calc.levels.length)) { toast('계약을 찾지 못한 주문은 단계를 알 수 없어 금액을 적을 수 없습니다.', true); return; }
    if (rows.some(r => r.calc.issues.includes('worker'))) { toast('동급 협력사 가운데 청구 협력사를 먼저 골라 주세요.', true); return; }
    if (rows.some(r => path(r) !== path(first))) { toast('청구 협력사가 다른 주문은 따로 골라 금액을 적어 주세요.', true); return; }
    const m = modal('단계별 금액 입력', `<div class="grid" style="grid-template-columns:1fr">${first.calc.levels.map(l => `<label class="field">${STAGES[l.level]} ${esc(l.name)}${l.level ? '' : ' (고객사 청구)'}<input class="inp" data-level="${l.level}" inputmode="decimal" value="${rows.length === 1 && l.amount != null ? l.amount : ''}" placeholder="공급가"></label>`).join('')}
      <span class="sub">${rows.length > 1 ? `고른 주문 ${rows.length}개에 각각 이 금액이 들어갑니다. ` : ''}추가비까지 더한 공급가를 적습니다. 주지 않는 단계는 0을 적어 주세요.</span></div>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>적용</button>' });
    m.el.querySelector('[data-ok]').onclick = async () => {
      const amounts = Object.fromEntries([...m.el.querySelectorAll('[data-level]')].map(i => [i.dataset.level, i.value.trim()]));
      if (await put({ ids: rows.map(r => r.id), resolve: 'manual', manual: amounts })) { m.close(); picked.clear(); draw(); }
    };
  }

  /** 우리가 보는 단계별 내역. 모든 단계의 금액이 있으므로 밖으로 보내지 않음 (협력사·고객사에는 거래명세서·정산서) */
  function exportRows() {
    const levels = [...new Set(s.rows.flatMap(r => r.calc.levels.map(l => l.level)))].sort(), two = s.rows.some(r => r.section === 'handling' && r.data.order_no2);
    const h = v => ({ v, s: 'head' }), t = v => ({ v: v ?? '', s: 'cell' }), n = v => ({ v: v ?? '', s: 'num' });
    const out = [[{ v: `${s.customer_list} ${ymText(s.ym)} ${catName()} 단계별 정산 내역 (내부용)`, s: 'bold' }], [], ['순번', '카테고리', '일자', '등록일', '고객사', '고객명', '주문번호', ...(two ? ['오더번호'] : []), '품목코드', '품목명·구간', '수량', '배송메세지', '기사메모', '착불', '세변합(cm)', '운임타입', '계약 단가 항목', '구분', '청구율', ...levels.flatMap(l => [`${STAGES[l]}`, '금액']), claimName() === '원자료' ? '원자료 금액' : claimName(), '원자료 기타비용(공급가액)', '확인 내용', '처리', '메모'].map(h),
      ...s.rows.map(r => { const d = r.data, c = r.calc, off = r.resolve === 'exclude'; return [n(r.no), t(s.sections[r.section]), t(d.date), t(d.reg_date), t(r.customer), t(d.recipient), t(d.order_no), ...(two ? [t(r.section === 'handling' ? d.order_no2 : '')] : []), t(d.item_code), t(r.section === 'install' || r.section === 'storage' ? d.item || r.src : r.src), n(c.qty ?? d.qty), t(d.msg), t(d.memo), d.cod ? n(d.cod) : t(d.cod_text), n(r.ptype?.cm), t(r.ptype?.type || (r.ptype?.need ? '타입 확인' : '')), t(shortName(c.grade)), t(c.split?.length ? splitWhy(c) : ''), t(r.section === 'install' ? pct(c.rate) : c.pay ? c.pay.label ? `${c.pay.label} ${pct(c.pay.rate)}` : `${I.payName(c.pay.raw)} 미정` : isParcel(r) ? d.pay ? `${I.payName(d.pay)} 미정` : '지불조건 없음' : ''), ...levels.flatMap(l => { const x = c.levels.find(y => y.level === l); return [t(x?.name), n(off ? 0 : x?.amount)]; }), n(c.claim == null ? null : Math.round((c.claim - feeOf(r)) * 100) / 100), n(feeOf(r) || null), t([...c.issues, ...c.notes].map(i => infoOf(i)?.[0] || i).join(', ')), t([r.data.resolved?.dup ? '중복이라 제외' : RESOLVE[r.resolve], r.data.dup_ok && '중복 아님', r.data.fix && '추가비 정함'].filter(Boolean).join(', ')), t(r.note)]; })];
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(makeStyledXlsx(out, { sheet: '단계별 정산', widths: [6, 11, 12, 12, 14, 12, 20, ...(two ? [20] : []), 16, 34, 8, 30, 30, 11, 10, 9, 26, 26, 9, ...levels.flatMap(() => [14, 12]), 12, 12, 24, 12, 24], landscape: true })), download: `${s.customer_list}_${s.ym}_${catName()}_단계별정산_내부용.xlsx` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  await load();
}
