// 비품 현황: 한 해 비용(카테고리·센터·청구처·품목 × 달)과 구매 리드타임 (12-19·12-23 사용자, 시트의 '전체' 탭과 같은 모양)
import { api, esc, fail, icon, num, won } from '../core.js';
import { download, makeStyledBook } from '../xlsx.js';

const f = { year: '', base: 'asked', show: 'won', center: '', bill: '' };
const BY = { category: '카테고리', center: '센터', bill: '청구처', item: '품목' };
const days = v => v == null ? '—' : `${num(v)}일`;

export async function render(page, actions) {
  const meta = await api('/supplies/meta');
  let r;
  actions.innerHTML = `<label class="field inline" style="flex-direction:row;align-items:center;gap:8px">연도<select class="inp" data-year style="width:auto"></select></label><button type="button" class="btn" data-excel>${icon.down}엑셀</button>`;
  actions.querySelector('[data-year]').onchange = e => { f.year = e.target.value; load(); };
  actions.querySelector('[data-excel]').onclick = excel;
  const seg = (k, list) => `<div class="seg" role="group">${list.map(([v, l]) => `<button type="button" data-set="${k}" data-v="${v}">${l}</button>`).join('')}</div>`;
  const opts = (list, v) => list.map(x => `<option${x === v ? ' selected' : ''}>${esc(x)}</option>`).join('');
  page.innerHTML = `<div class="filters">${seg('base', [['asked', '요청한 달'], ['bought', '구매한 달']])}${seg('show', [['won', '금액'], ['qty', '수량']])}
    <label class="field inline">센터<select class="inp sm" name="center"><option value="">전체</option>${opts(meta.options.filter(o => o.kind === 'center').map(o => o.name), f.center)}</select></label>
    <label class="field inline">청구처<select class="inp sm" name="bill"><option value="">전체</option><option value="own"${f.bill === 'own' ? ' selected' : ''}>BP프렌즈 (당사 부담)</option><option value="customers"${f.bill === 'customers' ? ' selected' : ''}>고객사 청구 전체</option>${opts(meta.bills, f.bill)}</select></label></div><div data-out style="display:flex;flex-direction:column;gap:16px"></div>`;
  page.querySelectorAll('[data-set]').forEach(b => { b.onclick = () => { f[b.dataset.set] = b.dataset.v; b.dataset.set === 'show' ? draw() : load(); }; });
  page.querySelectorAll('select').forEach(s => { s.onchange = () => { f[s.name] = s.value; load(); }; });

  async function load() {
    try { r = await api('/supplies/stats', { query: { year: f.year, base: f.base, center: f.center, bill: f.bill } }); draw(); } catch (e) { fail(e); }
  }
  function draw() {
    const none = r.months.category.find(x => x.name === '미분류');
    actions.querySelector('[data-year]').innerHTML = r.years.map(y => `<option value="${y}"${y === r.year ? ' selected' : ''}>${y}년</option>`).join('');
    page.querySelectorAll('[data-set]').forEach(b => b.setAttribute('aria-pressed', String(f[b.dataset.set] === b.dataset.v)));
    const L = r.lead, kpi = (l, v, s) => `<div class="kpi"><span class="l">${l}</span><span class="v">${v}</span><span class="sub">${s}</span></div>`;
    page.querySelector('[data-out]').innerHTML = `<div class="kpis">
        ${kpi(`${r.year}년 비품 비용`, `${won(r.total)}<small>원</small>`, `구매 ${r.count}건, 배송비 포함`)}${kpi('당사 부담', `${won(r.own)}<small>원</small>`, r.total ? `${Math.round(r.own / r.total * 100)}%` : '')}${kpi('고객사 청구', `${won(r.total - r.own)}<small>원</small>`, r.total ? `${100 - Math.round(r.own / r.total * 100)}%` : '')}
        ${kpi('요청에서 구매까지', days(L?.buy), L ? `평균, 가장 오래 걸린 것 ${L.max}일` : '구매 내역 없음')}${kpi('구매에서 도착까지', days(L?.ship), L?.ship == null ? '도착을 확인한 구매 없음' : '평균')}</div>
      ${r.nocost ? `<div class="notice">도착했지만 금액이 없는 ${r.nocost}건은 비용에 빠져 있습니다. 비품 구매의 [구매 내역 없음]에서 채워 주세요.</div>` : ''}
      ${none ? `<div class="notice">카테고리를 고르지 않은 품목의 비용이 ${won(none.won_sum)}원입니다. <a href="#/supply-stock">비품 관리</a>의 [품목 카테고리]에서 고르면 나뉘어 나옵니다.</div>` : ''}
      ${r.count ? Object.keys(BY).map(table).join('') : '<section class="card"><div class="empty">이 조건의 구매 내역이 없습니다.</div></section>'}
      ${r.lead_items.length ? `<section class="card"><div class="card-h"><h2>품목별 구매 리드타임</h2><span class="sub">평균 날수, 구매가 오래 걸린 순서</span></div><div class="scroll-x"><table class="t"><thead><tr><th>품목</th><th class="r">구매 건수</th><th class="r">요청 → 구매</th><th class="r">가장 오래</th><th class="r">구매 → 도착</th><th class="r">요청 → 도착</th></tr></thead><tbody>
        ${r.lead_items.map(x => `<tr><td><b>${esc(x.name)}</b></td><td class="r">${x.count}</td><td class="r">${days(x.buy)}</td><td class="r">${days(x.max)}</td><td class="r">${days(x.ship)}</td><td class="r">${days(x.all)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}`;
  }
  const totals = list => list.reduce((a, x) => a.map((v, i) => v + x[f.show][i]), Array(12).fill(0));
  function table(by) {
    const list = r.months[by], sum = totals(list), v = n => n ? num(n) : '<span class="sub">-</span>';
    return `<section class="card"><div class="card-h"><h2>${BY[by]}별 ${f.show === 'won' ? '비용' : '구매 수량'}</h2><span class="sub">${f.show === 'won' ? '원, 배송비 포함' : '낱개'}</span></div><div class="scroll-x"><table class="t sup-m"><thead><tr><th>${BY[by]}</th>${sum.map((_, i) => `<th class="r">${i + 1}월</th>`).join('')}<th class="r">합계</th></tr></thead><tbody>
      ${list.map(x => `<tr><td><b>${esc(x.name)}</b></td>${x[f.show].map(n => `<td class="r">${v(n)}</td>`).join('')}<td class="r"><b>${num(x[`${f.show}_sum`])}</b></td></tr>`).join('')}</tbody>
      <tfoot><tr><td>합계</td>${sum.map(n => `<td class="r">${v(n)}</td>`).join('')}<td class="r">${num(sum.reduce((a, b) => a + b, 0))}</td></tr></tfoot></table></div></section>`;
  }
  function excel() {
    if (!r) return;
    const h = v => ({ v, s: 'head' }), c = v => ({ v, s: 'cell' }), n = v => ({ v, s: 'num' }), months = Array.from({ length: 12 }, (_, i) => `${i + 1}월`);
    download(makeStyledBook(Object.entries(BY).flatMap(([by, label]) => [['won', '비용'], ['qty', '수량']].map(([k, what]) => ({ sheet: `${label}별 ${what}`, widths: [18, ...Array(12).fill(11), 13], landscape: true,
      rows: [[label, ...months, '합계'].map(h), ...r.months[by].map(x => [c(x.name), ...x[k].map(n), n(x[`${k}_sum`])])] })))), `비품현황_${r.year}년.xlsx`);
  }

  await load(); // 위의 도우미(const)가 모두 준비된 뒤에 그림
}
