// 정산운영 > 고정비 관리 (12-31 사용자). 거래처 관리에서 "물류기기"나 "기타고정비"로 등록한 업체마다 달마다 정산서를 붙이고 단가를 적음
import { api, can, esc, fail, icon, modal, toast, today, won } from '../core.js';
import { line, total } from '../fixed-calc.js';
import { BASE, canSplit, isExtra, layoutOf, nextExtra, splitRows, term, visible, withSpec } from '../fixed-layout.js';
import { compare, groupQuotes, lineKey, linkKeys, quoteList, scopeQuotes, score } from '../fixed-quotes.js';
import { FEE_NAME, isPalletLine, palletLines } from '../fixed-pallet.js';
import { amounts, isMealLine, mealLines } from '../fixed-meals.js';
import { deltaText, yearDelta } from '../fixed-year.js';
import { settleMonth } from '../settle-import.js';
import { download } from '../xlsx.js';
import { ymText } from './faults.js';
import { palletBox } from './fixed-pallet-box.js';
import { mealsBox } from './fixed-meals-box.js';
import { openMoves } from './fixed-moves-box.js';
import { salesBox } from './fixed-sales-box.js';
import { editPartner, newPartner } from './partners.js';
import { comma, liveComma } from './quotes.js';

const STATUS = { none: ['정산서 대기', 'orange'], open: ['확정 전', 'orange'], done: ['확정', 'navy'], paid: ['지급 완료', 'green'] };
const TAX = [['add', '별도'], ['in', '포함'], ['free', '면세']];
const pill = s => `<span class="pill ${STATUS[s][1]}">${STATUS[s][0]}</span>`;
const size = b => b >= 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(b / 1024))}KB`;
const words = e => Object.values(e.fields || {}).join(' ') || e.message;
const diff = v => v ? `<span class="${v > 0 ? 'sub o' : 'sub'}">${v > 0 ? '+' : '−'}${won(Math.abs(v))}</span>` : '<span class="sub">같음</span>';
let ym = '', year = '', tab = 'month';

export async function render(page, actions) {
  ym ||= settleMonth();
  year ||= ym.slice(0, 4);
  let r, seq = 0;
  const draw = () => (tab === 'month' ? month() : years());
  async function load(msg) {
    const my = ++seq, got = tab === 'month' ? await api('/fixed-costs', { query: { ym } }) : await api('/fixed-costs/year', { query: { year } });
    if (my !== seq || !page.isConnected) return;
    r = got; draw();
    if (msg) toast(msg);
  }
  const addFirm = () => editPartner({ ...newPartner(), is_carrier: 1, roles: ['fixed'] }, { onSaved: () => load() });
  function bar() {
    actions.innerHTML = `${tab === 'month' ? `<input type="month" class="inp" data-ym value="${ym}" aria-label="정산월" style="width:160px">` : `<select class="inp" data-year aria-label="연도" style="width:auto">${Array.from({ length: 6 }, (_, i) => Number(today().slice(0, 4)) + 1 - i).map(y => `<option value="${y}"${String(y) === year ? ' selected' : ''}>${y}년</option>`).join('')}</select>`}
      ${can('fixed.edit') && can('master.edit') ? `<button type="button" class="btn primary" data-firm>${icon.plus}고정비 거래처 등록</button>` : ''}`;
    actions.querySelector('[data-ym]')?.addEventListener('change', e => { if (e.target.value) { ym = e.target.value; load().catch(fail); } });
    actions.querySelector('[data-year]')?.addEventListener('change', e => { year = e.target.value; load().catch(fail); });
    actions.querySelector('[data-firm]')?.addEventListener('click', addFirm);
  }
  const seg = () => `<div class="seg" role="group" aria-label="보기">${[['month', '월별'], ['year', '연도별 현황']].map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div>`;
  const tabs = () => page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { if (tab === b.dataset.tab) return; tab = b.dataset.tab; bar(); load().catch(fail); }; });

  /* 운영 수량: 그 달 정산서 품목의 수량 합계 (12-31 사용자). 구분이 여럿이면 지게차와 파레트를 더하지 않고 따로 */
  const qtyCell = x => {
    const list = Object.entries(x.qty || {}), many = list.length > 1;
    if (!list.length) return '<span class="sub">—</span>';
    const stock = c => x.stock && c === '파레트' ? '<div class="sub">월말 재고</div>' : '';
    return list.map(([c, n]) => { const d = Math.round((n - (x.last_qty?.[c] || 0)) * 100) / 100; return `<div>${many ? `<span class="sub">${esc(c)}</span> ` : ''}<b>${comma(n)}</b>${stock(c)}${x.last == null || !d ? '' : `<div class="sub">지난달보다 ${d > 0 ? '+' : '−'}${comma(Math.abs(d))}</div>`}</div>`; }).join('');
  };
  /* 파레트는 업체 아래에 보관료·출고비·입고/반품비로 나눠 보여 줌 (12-31 사용자). 위 업체 금액의 안쪽이라 합계에 다시 더하지 않음 */
  const feeRows = (x, i) => x.id ? Object.keys(FEE_NAME).filter(k => x.fees[k] || x.last_fees[k]).map(k => { const f = x.fees[k], was = x.last_fees[k]; return `<tr class="click" data-i="${i}" style="background:#FAFBFC"><td style="padding-left:34px"><span class="sub">└</span> ${FEE_NAME[k]}</td><td></td><td class="r"><span class="sub">${esc(f?.memo || '')}</span></td><td class="r">${f ? won(f.won) : '<span class="sub">—</span>'}</td><td></td>${r.can_sale ? '<td></td><td></td>' : ''}<td class="r">${was ? diff((f?.won || 0) - was.won) : '<span class="sub">지난달 없음</span>'}</td><td></td><td></td><td></td></tr>`; }).join('') : '';
  /* 매출과 손익 (1-2 사용자). 넘긴 상태는 할 일이 남았을 때만 적음 */
  const SALE = { wait: '넘기기 전', sent: '정산서에 넣기 전' }, gainOf = v => `<span style="color:var(--${v < 0 ? 'orange' : 'green'})">${v < 0 ? '−' : ''}${won(Math.abs(v))}</span>`;
  const saleCells = x => !r.can_sale ? '' : x.sale?.won || x.sale?.state ? `<td class="r"><b>${won(x.sale.won)}</b>${SALE[x.sale.state] ? `<div class="sub o">${SALE[x.sale.state]}</div>` : ''}</td><td class="r">${gainOf(x.sale.won - x.supply)}</td>` : `<td class="r"><span class="sub">—</span></td><td class="r">${x.id ? gainOf(-x.supply) : ''}</td>`;
  function month() {
    const has = r.items.filter(x => x.id), sum = f => has.reduce((a, x) => a + f(x), 0), supply = sum(x => x.supply);
    const fixed = has.filter(x => x.status !== 'open'), unpaid = has.filter(x => x.status === 'done'), sale = sum(x => x.sale?.won || 0);
    const due = [...unpaid.reduce((a, x) => a.set(x.payer || '지급 주체 없음', (a.get(x.payer || '지급 주체 없음') || 0) + x.supply + x.vat), new Map())];
    page.innerHTML = `<section class="kpis"><div class="kpi dark"><span class="l">${ymText(ym)} 매입</span><span class="v">${won(supply)}<small> 원</small></span><span class="sub">공급가 · 지난달 ${won(r.last_total)}원</span></div>
      ${r.can_sale ? `<div class="kpi"><span class="l">매출 · 고객사 청구</span><span class="v">${won(sale)}<small> 원</small></span><span class="sub">손익 ${sale < supply ? '−' : ''}${won(Math.abs(sale - supply))}원 · 지난달 매출 ${won(r.last_sale)}원</span></div>` : `<div class="kpi"><span class="l">지난달 매입</span><span class="v">${won(r.last_total)}<small> 원</small></span><span class="sub">공급가</span></div>`}
      <div class="kpi${fixed.length < r.items.length ? ' warn' : ''}"><span class="l">확정</span><span class="v">${fixed.length}<small> / ${r.items.length}곳</small></span><span class="sub">확정한 것만 손익에 들어감</span></div>
      <div class="kpi"><span class="l">지급할 금액</span><span class="v">${won(unpaid.reduce((a, x) => a + x.supply + x.vat, 0))}<small> 원</small></span><span class="sub">${due.length ? due.map(([n, v]) => `${esc(n)} ${won(v)}`).join(' · ') : '지급 전인 곳 없음'} · 부가세 포함</span></div></section>
      <section class="card"><div class="card-h">${seg()}<div class="spacer"></div><span class="sub">업체를 누르면 정산서를 붙이고 단가를 적습니다</span></div>
      ${r.items.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>업체</th><th>구분</th><th class="r">운영 수량</th><th class="r">매입 (공급가)</th><th class="r">부가세 포함</th>${r.can_sale ? '<th class="r">매출</th><th class="r">손익</th>' : ''}<th class="r">지난달과 차이</th><th>지급 주체</th><th>정산서</th><th>상태</th></tr></thead><tbody>
        ${r.items.map((x, i) => `<tr class="click" data-i="${i}" tabindex="0"><td><b>${esc(x.name)}</b>${x.memo ? `<div class="sub">${esc(x.memo)}</div>` : ''}</td><td class="wrap" style="min-width:120px">${x.categories.map(c => `<span class="tag" style="margin:1px 0">${esc(c)}</span>`).join(' ') || '<span class="sub">—</span>'}</td>
          <td class="r">${qtyCell(x)}</td>
          ${x.id ? `<td class="r"><b>${won(x.supply)}</b>${x.blanks ? '<div class="sub o">단가 빈 행 있음</div>' : ''}</td><td class="r">${won(x.supply + x.vat)}</td>${saleCells(x)}<td class="r">${x.last == null ? '<span class="sub">지난달 없음</span>' : diff(x.supply - x.last)}</td><td>${x.payer ? esc(x.payer) : '<span class="sub o">없음</span>'}</td><td>${x.files ? `${x.files}개` : '<span class="sub o">없음</span>'}</td>`
          : `<td class="r"><span class="sub">—</span></td><td></td>${r.can_sale ? '<td></td><td></td>' : ''}<td class="r">${x.last == null ? '' : `<span class="sub">지난달 ${won(x.last)}</span>`}</td><td></td><td><span class="sub">—</span></td>`}<td>${pill(x.status)}${x.paid_on ? `<div class="sub">${esc(x.paid_on)}</div>` : ''}</td></tr>${feeRows(x, i)}`).join('')}</tbody></table></div>`
      : `<div class="empty">고정비 거래처가 없습니다. ${can('master.edit') ? '[고정비 거래처 등록]을 누르거나, 이미 있는 거래처면 거래처 관리에서 협력사 종류의 "물류기기"나 "기타고정비"(식대·복합기 등)를 체크하세요.' : '거래처 관리에서 협력사 종류를 "물류기기"나 "기타고정비"로 등록하면 여기에 나옵니다.'}</div>`}</section>`;
    tabs();
    page.querySelectorAll('[data-i]').forEach(tr => { const go = () => open(r.items[tr.dataset.i].partner_id); tr.onclick = go; tr.onkeydown = e => { if (e.key === 'Enter') go(); }; });
  }

  function years() {
    const ms = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
    /* 세 표의 달 칸을 같은 너비로 맞춤 (12-31) */
    const cols = names => `<colgroup>${names.map(w => `<col style="width:${w}px">`).join('')}${ms.map(() => '<col>').join('')}<col style="width:108px"></colgroup>`;
    const diff = yearDelta({ categories: [...r.prev.categories, ...r.categories], fees: [...r.prev.fees, ...r.fees], qty: [...r.prev.qty, ...r.qty] });
    /* 전월 대비 (12-31 사용자): 비용이 늘면 빨강 ▲, 줄면 초록 ▼. 견줄 수 없는 달은 비워 두고 까닭은 마우스를 올렸을 때만 */
    const rate = d => !d || d.skip ? '' : `<div class="fy-d ${d.pct >= 0.05 ? 'up' : d.pct <= -0.05 ? 'down' : ''}">${deltaText(d.pct)}</div>`;
    const money = (x, d) => { const tip = [x.open && '확정 전', d?.skip && `전월과 비교 안 함: ${d.why}`].filter(Boolean).join(' · '); return `<td class="r"><span${x.open ? ' style="color:var(--orange)"' : ''}${tip ? ` title="${esc(tip)}"` : ''}>${won(x.won)}</span>${rate(d)}</td>`; };
    const table = (title, rows, subs = [], d = null) => {
      const by = new Map();
      rows.forEach(x => { if (!by.has(x.k)) by.set(x.k, { k: x.k, name: x.name, m: {} }); by.get(x.k).m[x.ym] = x; });
      const inner = k => Object.keys(FEE_NAME).map(f => [f, subs.filter(s => s.k === k && s.fee === f)]).filter(x => x[1].length).map(([f, l]) => `<tr style="background:#FAFBFC"><td style="padding-left:28px;white-space:nowrap"><span class="sub">└</span> ${FEE_NAME[f]}</td>${ms.map(m => { const s = l.find(z => z.ym === m); return s ? money(s, d?.fee(k, f, m)) : cell(0); }).join('')}<td class="r">${won(add(l.map(s => s.won)))}</td></tr>`).join('');
      const list = [...by.values()], add = v => v.reduce((a, x) => a + x, 0), cell = (v, dd) => v ? money({ won: v }, dd) : '<td class="r"><span class="sub">—</span></td>';
      return `<div class="scroll-x"><table class="t tight fy">${cols([190])}<thead><tr><th>${title}</th>${ms.map(m => `<th class="r">${Number(m.slice(5))}월</th>`).join('')}<th class="r">합계</th></tr></thead><tbody>
        ${list.map(x => `<tr><td><b>${esc(x.name)}</b></td>${ms.map(m => x.m[m] ? money(x.m[m], d?.category(x.k, m)) : cell(0)).join('')}<td class="r"><b>${won(add(Object.values(x.m).map(v => v.won)))}</b></td></tr>${inner(x.k)}`).join('')}
        <tr style="background:#FAFBFC"><td><b>합계</b></td>${ms.map(m => cell(add(list.map(x => x.m[m]?.won || 0)), d?.total(m))).join('')}<td class="r"><b>${won(add(rows.map(x => x.won)))}</b></td></tr></tbody></table></div>`;
    };
    /* 운영 수량 (12-31 사용자): 대수는 열두 달을 더하면 뜻이 없어 적은 달의 월평균. 한 구분에 업체가 여럿이면 구분 합계를 먼저 */
    const counts = () => {
      const cats = new Map();
      r.qty.forEach(x => { if (!cats.has(x.category)) cats.set(x.category, new Map()); const c = cats.get(x.category); if (!c.has(x.k)) c.set(x.k, { name: x.firm, m: {} }); c.get(x.k).m[x.ym] = x; });
      const row = (label, m, top) => { const v = Object.values(m); return `<tr${top ? ' style="background:#FAFBFC"' : ''}>${label}${ms.map(k => `<td class="r">${m[k] ? `<span${m[k].open ? ' style="color:var(--orange)" title="확정 전"' : ''}>${comma(m[k].n)}</span>` : '<span class="sub">—</span>'}</td>`).join('')}<td class="r"><b>${comma(Math.round(v.reduce((a, x) => a + x.n, 0) / v.length * 10) / 10)}</b></td></tr>`; };
      return `<div class="scroll-x"><table class="t tight fy">${cols([76, 114])}<thead><tr><th>구분</th><th>업체</th>${ms.map(m => `<th class="r">${Number(m.slice(5))}월</th>`).join('')}<th class="r">월평균</th></tr></thead><tbody>${[...cats].map(([c, firms]) => {
        const list = [...firms.values()], all = {};
        list.forEach(f => Object.values(f.m).forEach(x => { const a = all[x.ym] ||= { n: 0, open: 0 }; a.n = Math.round((a.n + x.n) * 100) / 100; a.open ||= x.open; }));
        return (list.length > 1 ? row(`<td><b>${esc(c)}</b></td><td><b>합계</b></td>`, all, true) : '') + list.map(f => row(`<td>${list.length > 1 ? '' : `<b>${esc(c)}</b>`}</td><td>${esc(f.name)}</td>`, f.m)).join('');
      }).join('')}</tbody></table></div>`;
    };
    /* 매입·매출 (1-2 사용자). 정산서가 없는 달은 비움 */
    const trade = () => {
      const cost = {}; r.partners.forEach(x => { cost[x.ym] = (cost[x.ym] || 0) + x.won; });
      const row = (name, f, show = won) => { const v = ms.map(m => m in cost ? f(m) : null), all = v.reduce((a, x) => a + (x || 0), 0); return `<tr><td><b>${name}</b></td>${v.map(x => `<td class="r">${x == null ? '<span class="sub">—</span>' : show(x)}</td>`).join('')}<td class="r"><b>${show(all)}</b></td></tr>`; };
      return `<div class="scroll-x"><table class="t tight fy">${cols([190])}<thead><tr><th></th>${ms.map(m => `<th class="r">${Number(m.slice(5))}월</th>`).join('')}<th class="r">합계</th></tr></thead><tbody>${row('매입', m => cost[m])}${row('매출', m => r.sales[m] || 0)}${row('손익', m => (r.sales[m] || 0) - cost[m], gainOf)}</tbody></table></div>`;
    };
    /* 순서 (12-31 사용자): 운영 수량 → 구분별(전월 대비) → 업체별 */
    const parts = [
      r.qty.length && ['운영 수량', '정산서 품목의 수량 합계 · 정산서를 맞춰 본 파레트는 월말 재고 · 월평균은 정산서를 적은 달만', counts()],
      r.partners.length && ['구분별 금액', '공급가 기준 · 금액 아래는 전월 대비 · 두 달의 업체와 구분이 같을 때만 비교', table('구분', r.categories, r.fees, diff)],
      r.partners.length && ['업체별 금액', '공급가 기준', table('업체', r.partners, r.firm_fees)],
      r.partners.length && r.sales && ['매입·매출·손익', '공급가 기준 · 매출은 고객사에 청구한 고정비', trade()],
      r.partners.length && ['지급 주체별 매입', '공급가 기준', table('지급 주체', r.payers)],
    ].filter(Boolean);
    page.innerHTML = `<section class="card"><div class="card-h"${parts.length ? ' style="border-bottom:0"' : ''}>${seg()}<div class="spacer"></div><span class="sub">주황색은 확정 전</span></div>${parts.length ? '' : `<div class="empty">${esc(year)}년에 적은 고정비가 없습니다.</div>`}</section>
      ${parts.map(([h, note, body]) => `<section class="card"><div class="card-h"><h2>${h}</h2><div class="spacer"></div><span class="sub">${note}</span></div>${body}</section>`).join('')}`;
    tabs();
  }

  let opening = false;
  async function open(id) {
    if (opening || document.querySelector('.modal-bg')) return;
    opening = true;
    try { // 견적 단가는 원가라 quote.cost 가 있는 직원만. 견적을 못 읽어도 고정비는 열림
      const [b, quotes] = await Promise.all([api('/fixed-costs/bill', { query: { ym, partner_id: id } }), can('quote.cost') ? api('/fixed-costs/quotes', { query: { partner_id: id } }).catch(() => null) : null]);
      bill(b, quotes, load, open); } catch (e) { fail(e); } finally { opening = false; }
  }
  bar();
  await load();
}

/** 업체 한 곳의 한 달 */
function bill(b, quotes, reload, reopen) {
  const everyQuote = quotes ? groupQuotes(quotes.items, b.ym) : [];
  const edit = b.can_edit && ['none', 'open'].includes(b.status), dis = edit ? '' : 'disabled', files0 = b.can_edit;
  const fresh = list => list.length ? list.map(l => ({ ...l, price: l.price ?? '' })) : [{ qty: 1, tax: 'add' }];
  let rows = fresh(b.lines);
  const isPallet = /파[레렛]트/.test(b.name) || rows.some(l => /파[레렛]트/.test(l.category || '')) || !!b.pallet;
  const kinds = [...new Set(rows.map(l => l.category).filter(Boolean))];
  const kind = kinds.length ? (kinds.length === 1 ? kinds[0] : '') : b.categories.find(c => b.name.includes(c)) || '';
  let layout = layoutOf(b.layout, kind), cols = [];
  /* 이 업체의 견적만 견줌. 한 회사를 파레트와 지게차로 나눠 등록해도 섞이지 않게 (12-31 사용자) */
  const scope = () => scopeQuotes(everyQuote, [...new Set([...kinds, layout.category, kind].filter(Boolean))], quotes ? Object.values(quotes.links) : []);
  let groups = scope();
  const fill = () => rows.forEach(l => { l.extra = { ...l.extra }; l.category ||= layout.category; });
  /* 한 대에 한 줄인 양식(S/N 칸이 보임)이면 묶어 적은 지난 줄을 대수만큼 나눠 가져옴 */
  const byUnit = () => layout.columns.some(c => c.k === 'serial' && c.on);
  /* 정산서에서 넣은 파레트 금액은 달마다 달라 지난달 금액을 가져오지 않음 */
  const noAmount = list => list.map(l => isPalletLine(l) ? { ...l, price: '', unit: '' } : l);
  if (b.status === 'none') rows = noAmount(rows);
  if (b.status === 'none' && byUnit()) rows = splitRows(rows);
  fill();
  const fromLast = b.status === 'none' && b.lines.length;
  let pending = [], dirty = false, busy = false, changed = false, typed = false, manual = !!b.vat_manual;
  const dl = (id, list) => `<datalist id="${id}">${list.map(x => `<option value="${esc(x)}">`).join('')}</datalist>`;
  /* 지급 주체는 지난달 것을 먼저 채움 (1-2 사용자) */
  const payer0 = b.payer || b.payer_last || '', shut = b.can_edit && !edit;
  const btn = (k, l, c = '') => `<button type="button" class="btn ${c}" data-do="${k}">${l}</button>`;
  const m = modal(`${b.name} · ${ymText(b.ym)} 고정비`, `
    ${fromLast ? `<div class="notice navy"><div>${ymText(b.prev.ym)}의 품목과 단가를 가져왔습니다. 받은 정산서와 수량·단가를 맞춰 본 뒤 저장하세요.</div></div>` : ''}
    <div><div class="card-h" style="padding:0 0 8px;border:0"><h2>정산서</h2><span class="sub">PDF, 엑셀, 워드, 한글, 사진 · 끌어다 놓아도 됩니다</span><div class="spacer"></div>${files0 ? '<label class="btn sm">파일 붙이기<input type="file" multiple data-file hidden accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.xlsx,.xls,.xlsb,.xlsm,.docx,.doc,.hwp,.hwpx"></label>' : ''}</div><div data-files style="display:flex;flex-direction:column;gap:6px"></div></div>
    ${isPallet ? '<div class="notice navy"><div style="flex:1">일자별 상차지 → 하차지와 유형별 수량을 보고, 고객사에 별도 청구할 출고를 고릅니다.</div><button type="button" class="btn sm" data-moves>출고 내역·고객사 청구</button></div><div data-pallet></div>' : '<div data-meals></div>'}
    ${quotes ? '<div><div class="card-h" style="padding:0 0 8px;border:0"><h2>견적서 품목</h2><span class="sub" data-qfrom></span><div class="spacer"></div><a class="btn sm" href="#/vendor-quotes/new" target="_blank" rel="noopener" style="text-decoration:none">협력사 견적 등록</a></div><div class="scroll-x" data-qlist style="max-height:34vh;overflow:auto"></div></div>' : ''}
    <div class="card-h" style="padding:0;border:0"><h2>매입 · 정산서 품목</h2>${b.can_edit ? '<span class="sub">머리글을 이 업체의 정산서 양식에 맞출 수 있습니다</span><div class="spacer"></div>' + (edit ? '<button type="button" class="btn sm" data-pull>지난 정산서 불러오기</button>' : '') + '<button type="button" class="btn sm" data-layout>머리글 맞추기</button>' : ''}</div>
    <div class="scroll-x"><table class="t q-grid fx"><thead></thead><tbody></tbody></table></div>
    ${quotes ? '<div data-vs hidden></div>' : ''}
    <div style="display:flex;flex-wrap:wrap;gap:12px 20px;align-items:flex-start">${edit ? '<button type="button" class="btn sm" data-row>+ 행 추가</button><button type="button" class="btn sm" data-split hidden title="수량을 묶어 적은 줄을 한 대에 한 줄씩 나눕니다. 금액 합계는 그대로입니다">대마다 나누기</button>' : ''}<label class="field" style="flex:0 1 220px">지급 주체<input class="inp" data-payer list="fx-payer" data-known="carrier" data-was="${esc(b.payer || '')}" maxlength="100" autocomplete="off" placeholder="돈을 주는 회사" value="${esc(payer0)}" ${b.can_edit ? '' : 'disabled'}></label><label class="field" style="flex:1 1 260px">이 달 메모<input class="inp" data-memo maxlength="500" value="${esc(b.memo || '')}" ${dis}></label>
      <div style="display:grid;grid-template-columns:auto 150px;gap:6px 14px;align-items:center;margin-left:auto;font-variant-numeric:tabular-nums"><span class="sub">공급가</span><b data-supply style="text-align:right"></b><span class="sub">부가세</span><input class="inp sm num" data-vat inputmode="numeric" aria-label="부가세" title="정산서와 원 단위가 다르면 고쳐 적으세요. 비우면 다시 자동으로 계산합니다" ${dis}><span class="sub">합계</span><b data-total style="text-align:right;font-size:17px"></b></div></div>
    ${b.can_sale ? '<div data-sales></div>' : ''}${dl('fx-cat', b.categories)}${dl('fx-item', b.items)}${dl('fx-payer', b.payers)}`, {
    footer: `${edit && b.id ? '<button type="button" class="btn" data-do="del" style="margin-right:auto">삭제</button>' : ''}<button type="button" class="btn" data-close>닫기</button>
      ${edit ? btn('save', '저장') + btn('confirm', '저장하고 확정', 'primary') : ''}
      ${shut ? btn('trade', '매출·지급 주체 저장') : ''}
      ${b.can_edit && b.status === 'done' ? btn('release', '확정 풀기') + `<input type="date" class="inp" data-paid value="${today()}" aria-label="지급한 날" style="width:150px">` + btn('paid', '지급 완료', 'primary') : ''}${b.can_edit && b.status === 'paid' ? `<span class="sub" style="align-self:center">${esc(b.paid_on)} 지급</span>` + btn('unpaid', '지급 완료 취소') : ''}`,
    canClose: () => busy ? false : !(dirty || pending.length) || confirm('저장하지 않은 내용이 있습니다. 닫을까요?'),
    onClose: () => { if (changed) reload().catch(fail); },
  });
  m.el.classList.add('xwide');
  const $ = s => m.el.querySelector(s), tbody = $('.q-grid tbody'), thead = $('.q-grid thead'), vat = $('[data-vat]');
  const key = l => [l.category, l.item, l.center].map(v => (v || '').replace(/\s/g, '')).join('|');
  /* 이름이 같은 행이 여럿이면(같은 지게차 여러 대) 나온 순서대로 지난번 행과 맞춤 */
  const old = byUnit() ? splitRows(b.prev?.lines || []) : b.prev?.lines || [];
  const prev = old.reduce((a, l) => a.set(key(l), [...(a.get(key(l)) || []), l]), new Map());
  const nums = () => rows.map(l => ({ ...l, price: Number(String(l.price ?? '').replace(/,/g, '')) || 0, qty: String(l.qty ?? '') === '' ? 1 : Number(String(l.qty).replace(/,/g, '')) || 0 }));
  const lastCell = (l, y) => { const sn = v => (v || '').replace(/\s/g, ''), p = sn(l.serial) && old.some(x => x.serial) ? old.find(x => sn(x.serial) === sn(l.serial)) : prev.get(key(l))?.[rows.slice(0, y).filter(x => key(x) === key(l)).length]; if (!p || p.price == null) return '<span class="sub">—</span>'; const now = Number(String(l.price ?? '').replace(/,/g, '')); return `${comma(p.price)}${String(l.price ?? '') !== '' && now !== p.price ? `<div class="sub o">${now > p.price ? '+' : '−'}${comma(Math.round(Math.abs(now - p.price) * 100) / 100)}</div>` : ''}`; };
  /* 협력사 견적과 비교 (12-31 사용자). 모두 부가세 별도로 맞춰 견줌 */
  const signed = v => `${v > 0 ? '+' : '−'}${comma(Math.abs(v))}`;
  const byRate = (d, base) => base ? ` (${d > 0 ? '+' : '−'}${Math.abs(d / base * 100).toFixed(1)}%)` : '';
  const versus = (d, base) => d == null ? '' : d ? `<b class="vq-${d > 0 ? 'o' : 'g'}">${signed(d)}${byRate(d, base)}</b>` : '<span class="vq-g">견적과 같음</span>';
  /* 정산서 금액으로 넣은 파레트 줄은 월 합계라 1매 단가인 견적과 바로 견줄 수 없음. 날짜별 비교는 [파레트 맞춰 보기]가 함 */
  const against = l => pallet?.data()?.stmt && isPalletLine(l) ? { state: 'pallet' } : compare(withSpec(l, layout), groups, quotes.links);
  function quoteCell(l, y) {
    if (!l.category && !l.item) return '';
    const c = against(l), pick = text => b.can_edit ? `<button type="button" class="btn sm" data-pick="${y}">${text}</button>` : `<span class="sub">${text === '견적 고르기' ? '맞는 견적 없음' : '—'}</span>`;
    if (c.state === 'pallet') return '<span class="sub">파레트 맞춰 보기에서 비교</span>';
    if (c.state === 'none') return '<span class="sub">견적 없음</span>';
    if (c.state !== 'match') return pick(c.state === 'off' ? '비교 안 함' : '견적 고르기');
    const g = c.quote, tip = `${g.vendor} · ${g.item}${g.spec ? ` ${g.spec}` : ''}${g.unit ? ` · ${g.unit}` : ''} · ${g.quote_date} 견적${g.note ? ` · ${g.note}` : ''}`;
    return `<button type="button" class="btn link" data-pick="${y}" title="${esc(tip)}" style="height:auto;padding:0;display:inline-flex;flex-direction:column;align-items:flex-end;gap:1px;line-height:1.35;font-size:12px"><span>견적 ${comma(c.price)}</span><span>${versus(c.diff, c.price)}</span>${g.mine ? '' : `<span class="sub">${esc(g.vendor)}</span>`}${g.expired ? '<span class="sub o">견적 기한 지남</span>' : g.later ? '<span class="sub o">나중에 받은 견적</span>' : ''}</button>`;
  }
  /** 견적과 맞춰 본 행들: over 는 견적보다 비싼 행, won 은 수량까지 곱한 차이 */
  function checked() {
    const list = nums().map((l, y) => ({ ...against(rows[y]), qty: l.qty })).filter(c => c.state === 'match' && c.diff != null);
    const won = v => Math.round(v.reduce((a, c) => a + c.diff * c.qty, 0)), over = list.filter(c => c.diff > 0);
    return { n: list.length, over, overWon: won(over), under: list.filter(c => c.diff < 0), underWon: won(list.filter(c => c.diff < 0)), rest: rows.filter(l => (l.category || l.item) && against(l).state !== 'pallet').length - list.length };
  }
  const verdict = c => `${c.over.length ? `<b>견적보다 비싼 행 ${c.over.length}개, 합계 ${won(c.overWon)}원 더 청구됐습니다.</b>` : c.under.length ? `<b>견적보다 비싼 행은 없습니다.</b>` : '<b>견적 단가와 같습니다.</b>'}${c.under.length ? ` 견적보다 싼 행 ${c.under.length}개, ${won(-c.underWon)}원.` : ''}${c.rest > 0 ? ` 견적과 비교하지 못한 행 ${c.rest}개.` : ''} <span class="sub">부가세 별도 기준</span>`;
  const quoteName = g => [g.item, g.spec].filter(Boolean).join(' ');
  /* 견적서에 등록된 품목을 정산서 품목 위에 늘어놓아, 이름이 달라도 눈으로 맞춤 (12-31 사용자) */
  function drawQuotes() {
    const at = rows.map(against), kind = rows.find(l => l.category)?.category || layout.category || b.categories.find(c => b.name.includes(c)) || '';
    const { from, list } = quoteList(groups, b.name, kind, at.filter(c => c.state === 'match').map(c => c.quote.ref));
    const free = rows.map((l, y) => ({ l, y })).filter(x => (x.l.item || String(x.l.price ?? '') !== '') && !['match', 'pallet'].includes(at[x.y].state));
    $('[data-qfrom]').textContent = { mine: '', near: '이름이 비슷한 업체의 견적입니다', kind: `이 업체의 견적이 없어 같은 구분(${kind})의 다른 협력사 견적을 보여 줍니다`, none: '' }[from];
    $('[data-qlist]').innerHTML = list.length ? `<table class="t tight"><thead><tr><th>협력사</th><th>품목 · 규격</th><th>단위</th><th class="r">견적 단가 (별도)</th><th>견적일 · 기한</th><th>조건</th><th>맞춘 정산서 품목</th></tr></thead><tbody>${list.map(g => {
      const ps = g.rows.map(x => x.price), lo = Math.min(...ps), hi = Math.max(...ps), hits = rows.map((l, y) => ({ l, y, c: at[y] })).filter(x => x.c.state === 'match' && x.c.quote.ref === g.ref);
      const hit = [...hits.reduce((m, x) => { const k = `${x.l.item}|${x.c.diff}`; if (m.has(k)) m.get(k).no.push(x.y + 1); else m.set(k, { ...x, no: [x.y + 1] }); return m; }, new Map()).values()];
      return `<tr${hit.length ? ' class="hit"' : ''}><td>${esc(g.vendor)}</td><td class="wrap" style="min-width:130px"><b>${esc(g.item)}</b>${g.spec ? `<div class="sub">${esc(g.spec)}</div>` : ''}</td><td>${esc(g.unit || '—')}</td><td class="r"><b>${comma(lo)}${hi > lo ? ` ~ ${comma(hi)}` : ''}</b></td>
        <td>${esc(g.quote_date)}${g.valid_until ? `<div class="sub${g.expired ? ' o' : ''}">~ ${esc(g.valid_until)}${g.expired ? ' 기한 지남' : ''}</div>` : ''}</td><td class="wrap">${esc([...new Set(g.rows.map(x => x.note).filter(Boolean))].join(', '))}</td>
        <td class="wrap" style="min-width:170px">${hit.map(({ l, no, c }) => `<div>${no.join(', ')}. ${esc(l.item || l.category)} <span style="font-size:12px">${versus(c.diff, c.price)}</span></div>`).join('')}${b.can_edit && free.length ? `<select class="inp sm" data-join="${g.rows[0].id}" aria-label="${esc(quoteName(g))}에 맞출 정산서 품목"><option value="">정산서 품목 고르기</option>${free.map(({ l, y }) => `<option value="${y}">${y + 1}. ${esc([l.item || l.category, l.serial, String(l.price ?? '') !== '' ? comma(l.price) : ''].filter(Boolean).join(' · '))}</option>`).join('')}</select>` : hit.length ? '' : '<span class="sub">없음</span>'}</td></tr>`;
    }).join('')}</tbody></table>` : '<div class="sub">협력사 견적에 등록된 품목이 없습니다. [협력사 견적 등록]에서 받은 견적서를 넣으면 여기에 나옵니다.</div>';
  }
  const link = async (l, item_id) => {
    const all = rows.map(x => withSpec(x, layout)), keys = linkKeys(l, all);
    if (!keys) throw new Error('같은 품목명인데 금액이 다른 줄이 있습니다. S/N을 적거나, 파레트처럼 단가 카테고리가 나뉜 것은 품목명에 보관료·출고비를 함께 적으면 따로 맞출 수 있습니다.');
    // 이름으로 기억할 때는 전에 S/N 으로 따로 고른 것을 지워 하나로
    const byName = keys[0] === lineKey(l), todo = byName ? [[keys[0], item_id], ...keys.slice(1).filter(k => k in quotes.links).map(k => [k, null])] : keys.map(k => [k, item_id]);
    for (const [line_key, id] of todo) quotes.links = (await api('/fixed-costs/quotes', { method: 'PUT', body: { partner_id: b.partner_id, line_key, item_id: id } })).links;
    groups = scope();
  };
  if (quotes) $('[data-qlist]').onchange = async e => {
    const t = e.target.closest('[data-join]');
    if (!t || t.value === '') return;
    t.disabled = true;
    try { await link(withSpec(rows[t.value], layout), Number(t.dataset.join)); toast('맞췄습니다. 다음 달에도 이 견적과 비교합니다.'); } catch (err) { toast(words(err), true); }
    sums();
  };
  function pickQuote(row) {
    const l = withSpec(row, layout);
    const list = everyQuote.map(x => groups.find(g => g.ref === x.ref) || { ...x, mine: false }).map(g => ({ g, s: score(l, g), in: groups.some(x => x.ref === g.ref) })).sort((a, z) => z.in - a.in || z.s - a.s || a.g.price - z.g.price), now = compare(l, groups, quotes.links);
    let all = !list.some(x => x.in);
    const p = modal('비교할 견적 고르기', `<div><b>${esc([l.category, l.item].filter(Boolean).join(' · '))}</b> <span class="sub">정산서 단가 ${l.price === '' || l.price == null ? '아직 없음' : `${comma(l.price)}원${l.tax === 'in' ? ' (부가세 포함)' : ''}`}. 한 번 고르면 다음 달에도 같은 견적과 비교하고, 새 견적을 등록하면 새 단가를 따라갑니다.</span></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><input class="inp" data-q placeholder="협력사, 품목, 규격 검색" aria-label="견적 검색" style="flex:1 1 220px"><label class="ck"><input type="checkbox" data-all${all ? ' checked' : ''}> 다른 업체·구분의 견적도 보기</label></div><div class="scroll-x" data-out style="max-height:52vh;overflow:auto"></div>`,
    { wide: true, footer: `<a class="btn" href="#/vendor-quotes/new" target="_blank" rel="noopener" style="text-decoration:none;margin-right:auto">협력사 견적 등록</a>${now.picked || now.state === 'off' ? '<button type="button" class="btn" data-set="auto">자동으로 되돌리기</button>' : ''}${now.state === 'off' ? '' : '<button type="button" class="btn" data-set="off">비교 안 함</button>'}<button type="button" class="btn" data-close>닫기</button>` });
    p.el.classList.add('xwide');
    const out = p.el.querySelector('[data-out]'), q = p.el.querySelector('[data-q]');
    const show = () => {
      const t = q.value.trim().toLowerCase(), found = list.filter(x => (all || x.in) && (!t || [x.g.vendor, x.g.category, x.g.item, x.g.spec, x.g.note].join(' ').toLowerCase().includes(t))).slice(0, 100);
      out.innerHTML = found.length ? `<table class="t tight"><thead><tr><th>협력사</th><th>분류</th><th>품목 · 규격</th><th>단위</th><th class="r">견적 단가 (별도)</th><th class="r">정산서와 차이</th><th>견적일 · 기한</th><th>조건</th><th></th></tr></thead><tbody>${found.map(({ g }) => {
        const c = compare(l, [g], { [lineKey(l)]: g.ref }), on = now.quote?.ref === g.ref;
        return `<tr><td><b>${esc(g.vendor)}</b>${g.mine ? ' <span class="pill navy">이 업체</span>' : ''}</td><td>${esc(g.category)}</td><td class="wrap" style="min-width:140px">${esc(g.item)}${g.spec ? `<div class="sub">${esc(g.spec)}</div>` : ''}</td><td>${esc(g.unit || '—')}</td><td class="r"><b>${comma(c.price)}</b>${g.vat_included ? '<div class="sub">포함가 ÷ 1.1</div>' : ''}${g.rows.length > 1 ? `<div class="sub">조건별 ${g.rows.length}개</div>` : ''}</td><td class="r">${versus(c.diff, c.price) || '<span class="sub">—</span>'}</td>
          <td>${esc(g.quote_date)}<div class="sub${g.expired ? ' o' : ''}">${g.valid_until ? `~ ${esc(g.valid_until)}${g.expired ? ' 기한 지남' : ''}` : '기한 없음'}</div></td><td class="wrap" style="min-width:110px">${esc(g.note || '')}</td><td>${on ? '<span class="pill green">비교 중</span>' : `<button type="button" class="btn sm" data-set="${g.rows[0].id}">고르기</button>`}</td></tr>`;
      }).join('')}</tbody></table>` : `<div class="empty">${everyQuote.length ? '맞는 견적이 없습니다. 검색을 바꾸거나 [다른 업체·구분의 견적도 보기]를 켜 보세요.' : '등록된 협력사 견적이 없습니다.'}</div>`;
    };
    q.oninput = show;
    p.el.querySelector('[data-all]').onchange = e => { all = e.target.checked; show(); };
    show();
    p.el.addEventListener('click', async e => {
      const t = e.target.closest('[data-set]');
      if (!t || t.disabled) return;
      t.disabled = true;
      try {
        await link(l, t.dataset.set === 'auto' ? null : t.dataset.set === 'off' ? 0 : Number(t.dataset.set));
        p.close(); sums();
      } catch (err) { t.disabled = false; toast(words(err), true); }
    });
  }
  function sums() {
    const list = nums(), t = total(list);
    list.forEach((l, y) => { const tr = tbody.rows[y]; const [net, tax0] = line(l.price, l.qty, l.tax), tax = (l.tax || 'add') === 'add' ? Math.trunc(net / 10) : tax0; [['amt', net], ['vat', tax], ['sum', net + tax]].forEach(([k, v]) => { const td = tr.querySelector(`[data-calc=${k}]`); if (td) td.textContent = won(v); }); tr.querySelector('[data-last]').innerHTML = lastCell(rows[y], y); if (quotes) { const c = against(rows[y]); tr.querySelector('[data-quote]').innerHTML = quoteCell(rows[y], y); tr.querySelector('[data-qname]').textContent = c.state === 'match' ? `견적서: ${quoteName(c.quote)}` : ''; }
      const s = tr.querySelector('[data-sn]'), e = tr.querySelector('[data-term]'), sn = String(rows[y].serial || '').trim();
      if (s) s.textContent = sn && rows.some((x, i) => i !== y && String(x.serial || '').trim() === sn) ? 'S/N이 겹칩니다' : '';
      if (e) e.textContent = { over: '임대 기간 지남', soon: '곧 끝남', '': '' }[term(rows[y].end_on, b.ym)]; });
    const sp = $('[data-split]'); if (sp) sp.hidden = !(cols.some(c => c.k === 'serial') && rows.some(canSplit));
    if (quotes) drawQuotes();
    if (quotes) { const box = $('[data-vs]'), c = checked(); box.hidden = !c.n; box.className = `notice${c.over.length ? '' : ' navy'}`; box.innerHTML = `<div>${verdict(c)}</div>`; }
    if (!manual) vat.value = comma(t.vat);
    const v = manual ? Number(vat.value.replace(/,/g, '')) || 0 : t.vat;
    $('[data-supply]').textContent = `${won(t.supply)}원`;
    $('[data-total]').textContent = `${won(t.supply + v)}원`;
    sales?.sum();
  }
  function draw() {
    cols = visible(layout, rows);
    thead.innerHTML = `<tr><th></th>${cols.map(c => `<th style="min-width:${c.k === 'price' && quotes ? 124 : c.w}px">${esc(c.name)}</th>`).join('')}<th style="min-width:84px">지난번 단가</th><th></th></tr>`;
    const LIST = { category: 'fx-cat', item: 'fx-item' }, MAX = { category: 30, item: 100, unit: 100, note: 200, serial: 60 };
    const cell = (l, c) => {
      const num = ['qty', 'price'].includes(c.k), label = `aria-label="${esc(c.name)}"`;
      if (['amt', 'vat', 'sum'].includes(c.k)) return `<td class="r" data-calc="${c.k}"></td>`;
      if (c.k === 'center') return `<td><select class="inp sm" data-k="center" ${label} ${dis}><option value="">회사 공통</option>${[...new Set([...b.centers, ...(l.center ? [l.center] : [])])].map(x => `<option${x === l.center ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></td>`;
      if (c.k === 'tax') return `<td><select class="inp sm" data-k="tax" ${label} ${dis}>${TAX.map(([k, n]) => `<option value="${k}"${k === (l.tax || 'add') ? ' selected' : ''}>${n}</option>`).join('')}</select></td>`;
      if (['start_on', 'end_on'].includes(c.k)) return `<td><input type="date" class="inp sm" data-k="${c.k}" value="${esc(l[c.k] ?? '')}" ${label} ${dis}>${c.k === 'end_on' ? '<div data-term class="sub o" style="padding:3px 2px 0"></div>' : ''}</td>`;
      const v = isExtra(c.k) ? l.extra[c.k] : l[c.k];
      return `<td><input class="inp sm${num ? ' num' : ''}" data-k="${c.k}" value="${esc((num ? comma(v) : v) ?? '')}" autocomplete="off" ${label} ${num ? 'inputmode="decimal"' : `maxlength="${MAX[c.k] || 100}"`} ${LIST[c.k] ? `list="${LIST[c.k]}"` : ''} ${dis}>${c.k === 'item' && quotes ? '<div data-qname class="sub" style="padding:3px 2px 0;white-space:normal"></div>' : ''}${c.k === 'serial' ? '<div data-sn class="sub o" style="padding:3px 2px 0"></div>' : ''}${c.k === 'price' && quotes ? '<div data-quote style="text-align:right;font-size:12px;padding:3px 2px 0"></div>' : ''}</td>`;
    };
    tbody.innerHTML = rows.map((l, y) => `<tr><td class="sub r">${y + 1}</td>${cols.map(c => cell(l, c)).join('')}<td class="r" data-last></td>
      <td class="act">${edit ? `<button type="button" class="btn sm" data-rm="${y}" aria-label="${y + 1}번째 행 삭제">×</button>` : ''}</td></tr>`).join('');
    sums();
  }
  if (manual) vat.value = comma(b.vat);
  let pallet = null, sales = null;
  /** 정산서 금액을 품목에 넣음. 지난달에서 가져온 줄이거나 전에 넣은 줄이면 바로, 직접 적은 줄이 있으면 물어봄 */
  function fillPallet(stmt, asked) {
    const own = rows.filter(l => !isPalletLine(l) && (l.item || String(l.price ?? '') !== '')), auto = !own.length || (b.status === 'none' && !typed);
    if (!edit || (!auto && !asked)) return;
    if (!auto && !confirm(`직접 적은 품목 ${own.length}행을 지우고 정산서 금액으로 바꿀까요?`)) return;
    const center = rows.find(l => l.center)?.center || '';
    rows = palletLines(stmt, center); manual = false; dirty = true; fill(); draw();
    toast('정산서의 보관료·출고비·입고/반품비를 품목에 넣었습니다. 센터명을 확인하고 저장하세요.');
  }
  if (isPallet) pallet = palletBox($('[data-pallet]'), { ym: b.ym, prev: b.pallet_prev, data: b.pallet, edit, canQuote: !!quotes, groups: quotes ? quoteList(groups, b.name, '파레트').list : [], changed: () => { dirty = true; }, fill: fillPallet, partner: { id: b.partner_id, name: b.name }, moves: async () => b.id ? api(`/fixed-costs/${b.id}/moves`) : null, places: async () => (await api(`/fixed-cost-places/${b.partner_id}`)).places,
    sources: () => [...b.files.map(x => ({ name: x.name, blob: async () => (await api(`/fixed-cost-files/${x.id}`, { raw: true })).blob() })), ...pending.map(x => ({ name: x.name, blob: async () => x }))] });
  /** 식대 정산서의 식수를 품목에 넣음. 지난달에서 가져온 줄이거나 전에 넣은 줄이면 바로 */
  function fillMeals(stmt, asked) {
    const own = rows.filter(l => !isMealLine(l) && (l.item || String(l.price ?? '') !== '')), auto = !own.length || (b.status === 'none' && !typed);
    if (!edit || (!auto && !asked)) return;
    if (!auto && !confirm(`직접 적은 품목 ${own.length}행을 지우고 정산서 식수로 바꿀까요?`)) return;
    rows = mealLines(stmt, rows.find(l => l.center)?.center || b.centers.find(c => c === meals?.data()?.rule.center) || ''); manual = false; dirty = true; fill(); draw();
    toast('정산서의 식수와 단가를 품목에 넣었습니다. 센터명을 확인하고 저장하세요.');
  }
  const meals = isPallet ? null : mealsBox($('[data-meals]'), { ym: b.ym, data: b.meals, rule: b.meal_rule, on: /식대|식당|식사|급식|도시락/.test(b.name) || [...kinds, layout.category].some(c => /식대/.test(c || '')), edit, changed: () => { dirty = true; }, fill: fillMeals,
    sources: () => [...b.files.map(x => ({ name: x.name, blob: async () => (await api(`/fixed-cost-files/${x.id}`, { raw: true })).blob() })), ...pending.map(x => ({ name: x.name, blob: async () => x }))] });
  draw();
  if (b.can_sale) sales = salesBox($('[data-sales]'), { b, edit: b.can_edit, auto: b.status === 'none' && !isPallet, costs: () => rows.map(l => ({ ...l })), supply: () => total(nums()).supply, changed: () => { dirty = true; },
    send: async () => { if (!b.id || dirty || pending.length) { toast('먼저 저장해 주세요. 저장한 뒤 다시 열어 누르면 됩니다.', true); return; } try { b.sale_sent = await api(`/fixed-costs/${b.id}/sales/send`, { method: 'POST', body: { version: b.version } }); changed = true; toast('추가 정산으로 넘겼습니다.'); } catch (e) { toast(words(e), true); } } });
  $('[data-payer]').addEventListener('input', () => { dirty = true; });
  const onEdit = e => { const k = e.target.dataset.k; if (!k) return; if (['qty', 'price'].includes(k)) liveComma(e.target); const row = rows[e.target.closest('tr').rowIndex - 1]; if (isExtra(k)) row.extra[k] = e.target.value; else row[k] = e.target.value; if (['item', 'category'].includes(k)) row.fee = null; dirty = typed = true; sums(); };
  tbody.oninput = onEdit;
  tbody.onclick = e => { const pk = e.target.closest('[data-pick]'); if (pk) { if (b.can_edit) pickQuote(rows[pk.dataset.pick]); return; } const x = e.target.closest('[data-rm]'); if (!x) return; rows.splice(Number(x.dataset.rm), 1); if (!rows.length) rows.push({ qty: 1, tax: 'add', category: layout.category, extra: {} }); dirty = true; draw(); };
  $('[data-row]')?.addEventListener('click', () => { const l = rows.at(-1); rows.push({ extra: {}, category: l?.category || layout.category, center: l?.center || '', tax: l?.tax || 'add', qty: 1 }); dirty = true; draw(); tbody.rows[rows.length - 1].querySelector('[data-k=item]').focus(); });
  $('[data-split]')?.addEventListener('click', () => { const n = rows.length; rows = splitRows(rows); dirty = true; draw(); toast(`${n}줄을 ${rows.length}줄로 나눴습니다. S/N과 임대 기간을 적고 저장하세요.`); });
  /* 전월이나 고른 달의 품목을 이 달로 가져옴 (12-31 사용자). 붙인 파일과 메모는 달마다 다른 것이라 가져오지 않고, 저장해야 남음 */
  $('[data-pull]')?.addEventListener('click', () => {
    const [y, mo] = b.ym.split('-').map(Number), before = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
    const list = [...b.months].sort((a, z) => (z.ym === before) - (a.ym === before));
    const p = modal('지난 정산서 불러오기', `<div class="sub">고른 달의 품목, 수량, 단가를 ${ymText(b.ym)}로 가져옵니다. 붙인 정산서 파일은 가져오지 않습니다.</div>${list.length ? `<div class="scroll-x" style="max-height:52vh;overflow:auto"><table class="t tight"><thead><tr><th>정산월</th><th>품목</th><th class="r">공급가</th><th></th></tr></thead><tbody>${list.map(x => `<tr><td><b>${ymText(x.ym)}</b>${x.ym === before ? ' <span class="pill navy">전월</span>' : ''}${x.open ? '<div class="sub o">확정 전</div>' : ''}</td><td class="wrap">${esc(x.items)}${x.count > 3 ? ` 외 ${x.count - 3}개` : ''}</td><td class="r">${won(x.supply)}</td><td><button type="button" class="btn sm" data-ym="${x.ym}">불러오기</button></td></tr>`).join('')}</tbody></table></div>` : `<div class="empty">불러올 달이 없습니다. ${esc(b.name)}의 다른 달에 품목을 저장하면 여기에 나옵니다.</div>`}`,
      { footer: '<button type="button" class="btn" data-close>닫기</button>' });
    p.el.addEventListener('click', async e => {
      const t = e.target.closest('[data-ym]');
      if (!t || t.disabled) return;
      if (rows.some(l => l.item || String(l.price ?? '') !== '') && !confirm(`지금 적혀 있는 품목 ${rows.length}행을 ${ymText(t.dataset.ym)} 품목으로 바꿀까요? 저장하기 전에는 닫으면 그대로입니다.`)) return;
      t.disabled = true;
      try {
        rows = fresh((await api('/fixed-costs/bill', { query: { ym: t.dataset.ym, partner_id: b.partner_id } })).lines);
        rows = noAmount(rows);
        if (byUnit()) rows = splitRows(rows);
        fill(); manual = false; dirty = true;
        p.close(); draw(); toast(`${ymText(t.dataset.ym)} 품목을 불러왔습니다. 정산서와 맞춰 본 뒤 저장하세요.`);
      } catch (err) { t.disabled = false; toast(words(err), true); }
    });
  });
  $('[data-moves]')?.addEventListener('click', () => {
    if (!b.id || dirty || pending.length) { toast('고정비를 먼저 저장해 주세요. 저장한 뒤 다시 열어 누르면 됩니다.', true); return; }
    openMoves(b.id, { saved: v => { b.version = v; changed = true; pallet?.reload(); }, placed: () => pallet?.reload() }).catch(fail);
  });
  $('[data-layout]')?.addEventListener('click', () => editLayout(b, layout, kind, got => { layout = got; rows.forEach(l => { l.category ||= layout.category; }); draw(); }));
  $('[data-memo]').oninput = () => { dirty = true; };
  vat.oninput = () => { liveComma(vat); manual = true; dirty = true; sums(); };
  vat.onchange = () => { if (!vat.value.trim()) { manual = false; sums(); } };

  /* 정산서: 처음 저장하기 전에는 모아 두었다가 저장할 때, 그 뒤에는 고르는 즉시 올림 */
  const box = $('[data-files]');
  const send = list => { const fd = new FormData(); list.forEach(x => fd.append('files[]', x)); return api(`/fixed-costs/${b.id}/files`, { method: 'POST', body: fd }); };
  const drawFiles = () => {
    box.innerHTML = [...b.files.map(x => `<div class="vq-file"><button type="button" class="btn sm" data-open="${x.id}">${x.inline ? '열기' : '내려받기'}</button><span>${esc(x.name)}</span><span class="sub">${size(x.size)}</span>${edit ? `<button type="button" class="btn sm" data-off="${x.id}" aria-label="${esc(x.name)} 삭제">삭제</button>` : ''}</div>`),
      ...pending.map((x, i) => `<div class="vq-file"><span class="pill orange">저장할 때 올라감</span><span>${esc(x.name)}</span><span class="sub">${size(x.size)}</span><button type="button" class="btn sm" data-cancel="${i}">빼기</button></div>`)].join('') || '<span class="sub">붙인 정산서가 없습니다.</span>';
  };
  drawFiles();
  $('[data-file]')?.addEventListener('change', async e => {
    const list = [...e.target.files];
    e.target.value = '';
    if (!list.length) return;
    const look = () => { const now = list.map(x => ({ name: x.name, blob: async () => x })); if (edit) { pallet?.read(now); if (now.some(x => /\.xlsx$/i.test(x.name))) meals?.read(now, true); } };
    if (!b.id) { pending.push(...list); drawFiles(); look(); return; }
    busy = true;
    try { b.files = (await send(list)).files; changed = true; toast('정산서를 붙였습니다.'); drawFiles(); look(); } catch (err) { toast(words(err), true); } finally { busy = false; }
  });
  box.onclick = async e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.cancel) { pending.splice(Number(t.dataset.cancel), 1); drawFiles(); return; }
    const x = b.files.find(y => y.id === Number(t.dataset.open || t.dataset.off));
    if (t.dataset.off) {
      if (!confirm(`${x.name} 파일을 지울까요? 되돌릴 수 없습니다.`)) return;
      try { b.files = (await api(`/fixed-cost-files/${x.id}`, { method: 'DELETE' })).files; changed = true; drawFiles(); } catch (err) { fail(err); }
      return;
    }
    const win = x.inline ? window.open('', '_blank') : null; // 누른 순간에 열어야 팝업으로 막히지 않음
    try { const blob = await (await api(`/fixed-cost-files/${x.id}`, { raw: true })).blob(); if (win) win.location = URL.createObjectURL(blob); else download(blob, x.name); } catch (err) { win?.close(); fail(err); }
  };

  const post = (path, body) => api(`/fixed-costs/${b.id}/${path}`, { method: 'POST', body });
  const trade = () => ({ payer: $('[data-payer]').value.trim(), ...(sales ? { sales: sales.rows() } : {}) });
  async function save(confirmIt) {
    const body = { ym: b.ym, partner_id: b.partner_id, version: b.version, lines: rows, vat_manual: manual ? 1 : 0, vat: vat.value, memo: $('[data-memo]').value, pallet: pallet?.data() ?? null, meals: meals?.data() ?? null, ...trade() };
    // 정산서를 먼저 올린 뒤 확정: 파일이 안 올라갔는데 확정되는 일이 없게
    const now = confirmIt && !pending.length;
    const got = await api('/fixed-costs/bill', { method: 'PUT', body: { ...body, confirm: now ? 1 : 0 } });
    Object.assign(b, got); changed = true; dirty = false;
    if (pending.length) {
      b.files = (await send(pending)).files; pending = []; drawFiles();
      if (confirmIt) await post('confirm', { on: 1 });
    }
  }
  const acts = {
    save: [() => save(false), '저장했습니다.'],
    confirm: [() => save(true), '확정했습니다. 손익 관리에 들어갑니다.'],
    trade: [async () => { b.version = (await api(`/fixed-costs/${b.id}/sales`, { method: 'PUT', body: { version: b.version, ...trade() } })).version; }, '저장했습니다.', true],
    release: [() => post('confirm', { on: 0 }), '확정을 풀었습니다.', true],
    paid: [() => { const v = $('[data-paid]').value; if (!v) throw new Error('지급한 날을 골라 주세요.'); return post('paid', { paid_on: v }); }, '지급 완료로 표시했습니다.'],
    unpaid: [() => post('paid', { paid_on: null }), '지급 완료를 취소했습니다.', true],
    del: [() => api(`/fixed-costs/${b.id}`, { method: 'DELETE' }), '지웠습니다.'],
  };
  m.el.querySelectorAll('[data-do]').forEach(t => {
    t.onclick = async () => {
      if (busy) return;
      const [fn, msg, again] = acts[t.dataset.do];
      if (shut && dirty && t.dataset.do !== 'trade') { toast('고친 매출·지급 주체를 먼저 저장해 주세요.', true); return; }
      if (t.dataset.do === 'confirm' && !b.files.length && !pending.length && !confirm('붙인 정산서가 없습니다. 그래도 확정할까요?')) return;
      if (t.dataset.do === 'save' && b.id && b.lines.length && !rows.some(l => l.item || String(l.price ?? '') !== '') && !confirm('적어 둔 내역을 모두 지우고 저장할까요?')) return;
      if (t.dataset.do === 'confirm' && pallet?.result()) {
        const r = pallet.result(), odd = r.checks.filter(c => ['bad', 'part'].includes(c.state)).map(c => c.name), sum = total(nums()).supply, want = pallet.data().stmt.supply ?? r.days.reduce((a, d) => a + d.total, 0);
        const say = [...(sum !== want ? [`품목 합계 ${won(sum)}원이 정산서 공급가 ${won(want)}원과 다릅니다.`] : []), ...(odd.length ? [`파레트 맞춰 보기에 확인할 것이 있습니다: ${odd.join(', ')}`] : [])];
        if (say.length && !confirm(`${say.join('\n')}\n그래도 확정할까요?`)) return;
      }
      if (t.dataset.do === 'confirm' && meals?.data()?.stmt) {
        const r = meals.result(), s = meals.data().stmt, a = amounts(s), n = total(nums()), sum = n.supply, want = s.supply ?? (a.tax === 'add' ? a.won : null);
        const say = [...(want !== null && sum !== want && n.supply + n.vat !== s.total ? [`품목 합계 ${won(sum)}원이 정산서 공급가 ${won(want)}원과 다릅니다.`] : []), ...(r?.sum.bad ? [`식수가 출근 인원과 다른 날이 ${r.sum.bad}일 있습니다.`] : []), ...(r?.sum.blank ? [`근태 기록이 없어 비교하지 못한 날이 ${r.sum.blank}일(${r.sum.blankMeals}식) 있습니다.`] : [])];
        if (say.length && !confirm(`${say.join('\n')}\n그래도 확정할까요?`)) return;
      }
      const c = t.dataset.do === 'confirm' && quotes ? checked() : null;
      if (c?.over.length && !confirm(`견적보다 비싼 행이 ${c.over.length}개, 합계 ${won(c.overWon)}원입니다. 그래도 확정할까요?`)) return;
      if (t.dataset.do === 'del' && !confirm(`${b.name}의 ${ymText(b.ym)} 고정비와 붙인 정산서를 지울까요? 되돌릴 수 없습니다.`)) return;
      busy = true;
      const all = [...m.el.querySelectorAll('[data-do]')];
      all.forEach(x => { x.disabled = true; });
      try {
        await fn();
        busy = false; dirty = false; changed = false;
        m.close();
        await reload(msg);
        if (again) reopen(b.partner_id);
      } catch (e) { toast(words(e), true); } finally { busy = false; all.forEach(x => { x.disabled = false; }); }
    };
  });
}

/** 업체의 정산서 양식에 맞춰 머리글 이름·순서·보이기를 정함. 모든 달에 같이 쓰이고 적은 값은 지우지 않음 */
function editLayout(b, now, kind, done) {
  let list = now.columns.map(c => ({ ...c }));
  const old = new Set(list.map(c => c.k)), base = k => BASE.find(c => c.k === k);
  const m = modal(`${b.name} 머리글 맞추기`, `<div class="sub">이 업체의 정산서에 적힌 칸 이름과 순서대로 맞추세요. 이 업체의 모든 달에 같이 쓰이고, 숨긴 칸에 적었던 값은 지워지지 않습니다.</div>
    <div data-cols style="display:flex;flex-direction:column;gap:6px;max-height:52vh;overflow:auto"></div><div><button type="button" class="btn sm" data-add>+ 칸 추가</button></div>
    <label class="field">이 업체의 구분<input class="inp" data-cat list="fx-cat" maxlength="30" value="${esc(now.category || kind)}" placeholder="예: 지게차"><span class="sub">구분 칸을 숨기면 새 행에 이 구분이 들어갑니다. 손익과 연도별 현황에 쓰입니다.</span></label>`,
  { footer: '<button type="button" class="btn" data-reset style="margin-right:auto">처음 머리글로</button><button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-save>저장</button>' });
  const $ = s => m.el.querySelector(s), box = $('[data-cols]');
  const draw = () => {
    box.innerHTML = list.map((c, i) => `<div style="display:flex;gap:8px;align-items:center" data-i="${i}"><button type="button" class="btn sm" data-up ${i ? '' : 'disabled'} aria-label="${esc(c.name)} 위로">↑</button><button type="button" class="btn sm" data-down ${i < list.length - 1 ? '' : 'disabled'} aria-label="${esc(c.name)} 아래로">↓</button>
      <input class="inp sm" data-name maxlength="30" value="${esc(c.name)}" aria-label="칸 이름" style="flex:1"><span class="sub" style="width:120px">${isExtra(c.k) ? '더한 칸' : base(c.k).name}</span>
      ${base(c.k)?.lock ? '<span class="sub" style="width:64px">늘 보임</span>' : old.has(c.k) ? `<label class="ck" style="width:64px"><input type="checkbox" data-on${c.on ? ' checked' : ''}> 보임</label>` : '<button type="button" class="btn sm" data-rm style="width:64px">빼기</button>'}</div>`).join('');
  };
  draw();
  const at = e => Number(e.target.closest('[data-i]')?.dataset.i);
  box.oninput = e => { const c = list[at(e)]; if (e.target.matches('[data-name]')) c.name = e.target.value; if (e.target.matches('[data-on]')) c.on = e.target.checked ? 1 : 0; };
  box.onclick = e => {
    const t = e.target.closest('button'), i = at(e);
    if (!t) return;
    if (t.matches('[data-rm]')) list.splice(i, 1);
    else { const to = i + (t.matches('[data-up]') ? -1 : 1); [list[i], list[to]] = [list[to], list[i]]; }
    draw();
  };
  $('[data-add]').onclick = () => { const k = nextExtra(list); if (!k) return toast('칸은 12개까지 더할 수 있습니다.', true); list.push({ k, name: '', on: 1 }); draw(); const last = box.lastElementChild; last.scrollIntoView({ block: 'nearest' }); last.querySelector('[data-name]').focus(); };
  const send = async (t, layout) => {
    t.disabled = true;
    try { b.layout = (await api('/fixed-costs/layout', { method: 'PUT', body: { partner_id: b.partner_id, layout } })).layout; m.close(); done(layoutOf(b.layout, kind)); toast('머리글을 바꿨습니다.'); } catch (e) { toast(words(e), true); } finally { t.disabled = false; }
  };
  $('[data-reset]').onclick = e => { if (confirm('이름과 순서를 처음 머리글로 되돌릴까요? 더한 칸은 숨기고 적은 값은 남깁니다.')) { const first = layoutOf(null, kind); send(e.target, { ...first, columns: [...first.columns, ...list.filter(c => isExtra(c.k) && old.has(c.k) && !first.columns.some(x => x.k === c.k)).map(c => ({ ...c, on: 0 }))] }); } };
  $('[data-save]').onclick = e => { if (list.some(c => !c.name.trim())) return toast('칸 이름을 적어 주세요.', true); send(e.target, { category: $('[data-cat]').value.trim(), columns: list }); };
}
