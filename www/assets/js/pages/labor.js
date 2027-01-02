// 임시직 관리 (12-23 사용자): 센터마다 하루 청구·지급 단가(인건비+식대) → 그날 출근을 찍은 센터 단가로 매출·매입 → 확정. 계산은 모두 서버(Modules/Outsource/LaborCalc.php)
import { api, can, esc, fail, icon, modal, nameOptions, options, showPerson, toast, today, won } from '../core.js';
import { comma, liveComma } from './quotes.js';
import { once } from '../payslip.js';
import { settleMonth } from '../settle-import.js';
import { editPartner } from './partners.js';

const TABS = [['weeks', '주급 지급'], ['month', '월 손익'], ['rules', '센터별 단가']];
const STATE = { none: ['', '지급할 금액 없음'], paid: ['green', '지급 완료'], part: ['orange', '일부 지급'], unpaid: ['orange', '미지급'], wait: ['navy', '지급 예정'] };
const DOW = '일월화수목금토';
const n = v => Number(v || 0).toLocaleString('ko-KR', { maximumFractionDigits: 2 });
const ymText = s => `${s.slice(0, 4)}년 ${Number(s.slice(5))}월`;
const md = s => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
const rate = (gain, sell) => sell > 0 ? `${(gain / sell * 100).toFixed(1)}%` : '—';
const list = o => Object.entries(o).map(([id, name]) => ({ id, name }));
const signed = v => `<b${v < 0 ? ' class="sub o"' : ''}>${won(v)}</b>`;
const lostNote = x => x.length ? `<div class="notice">${icon.shield}<div><b>단가가 없는 센터에서 일해 금액에서 빠진 날</b>${x.map(c => `<div>${esc(c.center)} ${c.days}일</div>`).join('')}</div></div>` : '';

export async function render(page, actions, [tab = 'weeks', at]) {
  const set = await api('/labor/rules');
  if (!TABS.some(([k]) => k === tab)) tab = 'weeks';
  const ym = /^\d{4}-\d\d/.test(at || '') ? at.slice(0, 7) : tab === 'rules' ? today().slice(0, 7) : settleMonth(); // 정산월은 1~10일이면 전월 (2027-01-02 사용자)
  const go = (t = tab, m = ym) => { const h = `#/labor/${t}/${m}`; if (location.hash === h) render(page, actions, [t, m]).catch(fail); else location.hash = h; };
  page.innerHTML = `<div class="filters"><div class="seg" role="group" aria-label="임시직 관리 메뉴">${TABS.map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div>
    ${tab === 'month' ? `<input class="inp sm" type="month" name="ym" value="${ym}" aria-label="정산월" style="width:160px">` : ''}</div><div data-body style="display:flex;flex-direction:column;gap:16px;min-width:0"></div>`;
  page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => go(b.dataset.tab, !at && b.dataset.tab === 'rules' ? today().slice(0, 7) : ym); });
  page.querySelector('[name=ym]')?.addEventListener('change', e => e.target.value && go(tab, e.target.value));
  const box = page.querySelector('[data-body]');
  actions.innerHTML = '';
  if (tab === 'weeks') return weekly(box, set, /^\d{4}-\d\d-\d\d$/.test(at || '') ? at : '', ym);
  await (tab === 'rules' ? rules : monthly)(box, actions, set, ym, go);
}

/* ---------- 주급 지급: 월~토를 토요일에 ---------- */
async function weekly(box, set, due, ym) {
  const who = id => set.suppliers.find(x => x.id === Number(id))?.name || (Number(id) ? '지운 거래처' : '보낸 곳 미정');
  const only = { center: '', supplier: '' }; // 센터나 보낸 곳 하나만 보기
  let r = await api('/labor/weeks', { query: due ? { due } : {} });
  draw();

  function draw() {
    if (!r.ready) {
      box.innerHTML = `<section class="card"><div class="empty">센터별 단가를 먼저 저장하면 주마다 지급할 금액이 나옵니다.<br><br><a class="btn primary" href="#/labor/rules/${ym}">센터별 단가 넣기</a></div></section>`;
      return;
    }
    // 고른 곳만 더함. 남은 금액은 곳마다 따로 세어, 더 준 곳이 다른 곳의 미지급을 가리지 않게
    const weeks = r.weeks.map(x => {
      const by = x.by.filter(b => (!only.center || b.center === only.center) && (only.supplier === '' || b.supplier_id === Number(only.supplier))), sum = k => by.reduce((t, b) => t + b[k], 0);
      const left = by.reduce((t, b) => t + Math.max(0, b.left), 0), paid = sum('paid');
      return { ...x, by, days: sum('days'), buy: sum('buy'), paid, none: sum('none'), left, over: by.reduce((t, b) => t + Math.max(0, -b.left), 0), state: !by.length ? 'none' : !left ? (by.some(b => b.state === 'paid') ? 'paid' : 'none') : paid ? 'part' : x.due < r.today ? 'unpaid' : 'wait' };
    });
    const w = weeks.find(x => x.due === r.due) || { due: r.due, from: r.dates[1].date, by: [], days: 0, buy: 0, paid: 0, left: 0, over: 0, state: 'none' };
    const now = weeks[0], late = weeks.filter(x => x.due < r.today && x.left > 0), unpaid = late.reduce((t, x) => t + x.left, 0), none = weeks.reduce((t, x) => t + x.none, 0);
    const need = r.people.filter(p => p.need), needWeeks = weeks.filter(x => x.need);
    const every = k => [...new Set(r.weeks.flatMap(x => x.by.map(b => b[k])))], ids = every('supplier_id'), places = every('center').filter(Boolean);
    const centers = [...new Set([...r.dates.flatMap(d => d.centers), ...r.pays.map(p => p.center).filter(Boolean)])];
    // 고른 주의 보낸 곳별 합계
    const sums = [...new Set(w.by.map(b => b.supplier_id))].map(id => { const by = w.by.filter(b => b.supplier_id === id), t = f => by.reduce((a, b) => a + f(b), 0); return { id, by, buy: t(b => b.buy), paid: t(b => b.paid), left: t(b => Math.max(0, b.left)) }; });
    const leftText = b => b.left < 0 ? `<b class="sub o">${won(-b.left)} 더 줌</b>` : b.left ? `<b>${won(b.left)}</b>` : '0';
    const state = x => `<span class="pill ${STATE[x.state][0]}">${x.state === 'wait' && x.due === r.today ? '오늘 지급' : STATE[x.state][1]}</span>`;
    const cell = (p, d) => {
      const c = p.cells[d.date], short = x => x.replace(/센터$/, ''), text = c ? (c.days ? `${short(c.center)}${c.also ? `+${short(c.also)}` : ''}${c.days === 1 ? '' : ` ${c.days}`}` : '안 셈') : '';
      if (d.locked) return `<td>${esc(text)}</td>`;
      const base = c && !c.edited ? `${c.center.replace(/센터$/, '')}` : c?.auto ? `기록대로 (${c.auto.replace(/센터$/, '')})` : c ? '기록 없음으로' : '';
      const picks = d.centers.flatMap(x => [1, .5].map(v => ({ id: `${v}|${x}`, name: `${x.replace(/센터$/, '')}${v === 1 ? '' : ' 0.5'}` })));
      // 같은 이름이 두 센터에 찍혔거나 두 번 찍힌 날: 두 사람이면 각각 1일, 한 사람이 나눠 일했으면 0.5일씩
      const s = c?.spots?.length ? c.spots : c?.also ? [c.center, c.also] : null;
      if (s) picks.unshift({ id: `1|${s[0]}|${s[1]}`, name: `두 사람: ${short(s[0])}+${short(s[1])}` }, ...(s[0] === s[1] ? [] : [{ id: `0.5|${s[0]}|${s[1]}`, name: `한 사람: ${short(s[0])} 0.5+${short(s[1])} 0.5` }]));
      return `<td><select class="inp sm" data-cell data-name="${esc(p.name)}" data-date="${d.date}" aria-label="${esc(p.name)} ${md(d.date)}" style="width:92px;${c?.edited ? 'border-color:var(--navy);' : ''}${c?.warn.length && !c.edited ? 'border-color:var(--orange);' : ''}" title="${esc(c?.warn.join(', ') || '')}">${options([{ id: '', name: base }, ...picks, ...(c && d.centers.length ? [{ id: `0|${c.center}`, name: '안 셈' }] : [])], c?.edited ? `${c.days}|${c.center}${c.also ? `|${c.also}` : ''}` : '')}</select>${c?.warn.length && !c.edited ? `<div class="sub o" style="white-space:normal;max-width:92px">${esc(c.warn.join(', '))}</div>` : ''}</td>`;
    };
    const pay = (p = {}) => `<tr data-pay><td><input class="inp sm" type="date" data-k="paid_on" value="${esc(p.paid_on || '')}" aria-label="지급일" style="width:140px"></td><td><select class="inp sm" data-k="center" aria-label="센터" style="width:150px">${nameOptions(centers, p.center, '여러 센터 한 번에')}</select></td><td><select class="inp sm" data-k="supplier_id" aria-label="받은 곳" style="width:150px">${options(set.suppliers, p.supplier_id, { empty: '보낸 곳 미정' })}</select></td><td><input class="inp sm num" data-k="amount" data-won value="${comma(p.amount)}" inputmode="numeric" aria-label="지급액" style="width:130px"></td><td><select class="inp sm" data-k="proof" aria-label="증빙" style="width:140px">${options(list(set.proofs), p.proof, { empty: '증빙 고르기' })}</select></td><td><input class="inp sm" data-k="memo" value="${esc(p.memo || '')}" maxlength="200" aria-label="메모" style="min-width:160px;width:100%"></td><td><button type="button" class="btn sm" data-del aria-label="이 지급 지우기">×</button></td></tr>`;
    box.innerHTML = `
      <div class="kpis" style="grid-template-columns:repeat(auto-fit,minmax(190px,1fr))">
        <div class="kpi${unpaid || needWeeks.length ? ' warn' : ''}"><span class="l">미지급 합계</span><span class="v">${won(unpaid)}<small>원</small></span><span class="sub">${needWeeks.length ? `보낸 곳 필요 ${n(needWeeks.reduce((t, x) => t + x.need, 0))}일은 빠져 있음` : late.length ? `지급일이 지난 ${late.length}주` : '지급일이 지난 것 없음'}</span></div>
        <div class="kpi dark"><span class="l">이번 주 지급할 금액</span><span class="v">${won(now?.left || 0)}<small>원</small></span><span class="sub">${now ? `${md(now.due)} 토요일 지급` : ''}</span></div>
        <div class="kpi${none ? ' warn' : ''}"><span class="l">증빙 없는 지급</span><span class="v">${won(none)}<small>원</small></span><span class="sub">최근 1년</span></div></div>
      <section class="card"><div class="card-h"><h2>주별 지급</h2><span class="sub">월~토 일한 것을 토요일에 지급, 일요일은 다음 토요일에 포함</span>${places.length > 1 ? `<select class="inp sm" data-only="center" aria-label="센터" style="width:130px">${nameOptions(places, only.center, '센터 전체')}</select>` : ''}${ids.length > 1 ? `<select class="inp sm" data-only="supplier" aria-label="인력을 보낸 곳" style="width:160px">${options(ids.map(id => ({ id, name: who(id) })), only.supplier, { empty: '보낸 곳 전체' })}</select>` : ''}</div><div class="scroll-x" style="max-height:480px;overflow:auto"><table class="t"><thead><tr><th>일한 기간</th><th>센터</th><th>인력을 보낸 곳</th><th>상태</th><th class="r">일수</th><th class="r">지급할 금액</th><th class="r">지급한 금액</th><th class="r">남은 금액</th><th></th></tr></thead><tbody>
        ${weeks.map(x => `<tr${x.due === r.due ? ' style="background:var(--navy-l)"' : ''}><td><b>${md(x.from)} ~ ${md(x.due)}</b><div class="sub">${md(x.due)} 토요일 지급</div></td><td colspan="2"><b>주 합계</b></td><td>${x.need && x.state === 'none' ? '' : state(x)}${x.need ? ` <span class="pill orange">보낸 곳 필요 ${n(x.need)}일</span>` : ''}</td><td class="r">${n(x.days)}</td><td class="r">${won(x.buy)}</td><td class="r">${won(x.paid)}</td><td class="r">${x.left ? `<b>${won(x.left)}</b>` : '0'}${x.over ? `<div class="sub o">${won(x.over)} 더 줌</div>` : ''}</td><td><button type="button" class="btn sm" data-week="${x.due}"${x.due === r.due ? ' disabled' : ''}>열기</button></td></tr>${x.by.map(b => `<tr><td></td><td>${esc(b.center || '센터 미정')}</td><td>${esc(who(b.supplier_id))}</td><td>${state({ ...b, due: x.due })}</td><td class="r">${n(b.days)}</td><td class="r">${won(b.buy)}</td><td class="r">${won(b.paid)}</td><td class="r">${leftText(b)}</td><td></td></tr>`).join('')}`).join('')}</tbody></table></div></section>
      ${lostNote(r.lost)}
      ${need.length ? `<div class="notice">${icon.shield}<div><b>보낸 곳을 정하지 않아 금액에서 빠진 사람 ${need.length}명</b><div>${need.map(p => esc(p.name)).join(', ')}</div><button type="button" class="btn sm" data-who="need" style="margin-top:8px">보낸 곳 정하기</button></div></div>` : ''}
      <section class="card"><div class="card-h"><h2>${md(w.from)} ~ ${md(w.due)} 지급 내역</h2>${w.need && w.state === 'none' ? '' : state(w)}<button type="button" class="btn sm" data-more>${icon.plus}지급 추가</button><button type="button" class="btn sm primary" data-pays>지급 내역 저장</button></div>
        ${w.by.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>센터</th><th>인력을 보낸 곳</th><th>상태</th><th class="r">일수</th><th class="r">지급할 금액</th><th class="r">지급한 금액</th><th class="r">남은 금액</th><th></th></tr></thead><tbody>
          ${w.by.map(b => `<tr><td><b>${esc(b.center || '센터 미정')}</b></td><td>${esc(who(b.supplier_id))}</td><td>${state({ ...b, due: w.due })}</td><td class="r">${n(b.days)}</td><td class="r">${won(b.buy)}</td><td class="r">${won(b.paid)}</td><td class="r">${leftText(b)}</td><td>${b.left > 0 ? `<button type="button" class="btn sm" data-fill="${b.supplier_id}" data-center="${esc(b.center)}" data-left="${b.left}">지급 적기</button>` : ''}</td></tr>`).join('')}
          ${sums.filter(s => s.by.length > 1 || sums.length > 1).map(s => `<tr style="background:var(--th)"><td colspan="4"><b>${esc(who(s.id))} 합계</b></td><td class="r"><b>${won(s.buy)}</b></td><td class="r"><b>${won(s.paid)}</b></td><td class="r"><b>${won(s.left)}</b></td><td>${s.left > 0 && s.by.length > 1 && !only.center ? `<button type="button" class="btn sm" data-fill="${s.id}" data-center="" data-left="${s.left}">한 번에 적기</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}
        <div class="scroll-x" style="margin-top:14px"><table class="t"><thead><tr><th>지급일</th><th>센터</th><th>받은 곳</th><th>지급액</th><th>증빙</th><th>메모</th><th></th></tr></thead><tbody data-paylist>${r.pays.map(pay).join('')}</tbody></table></div><div class="card-b"><span class="sub">실제로 준 금액을 그대로 적어 주세요. 나눠 주면 행을 더 넣으면 됩니다. [여러 센터 한 번에]로 적은 금액은 그 업체의 센터별 남은 금액에 차례로 나눠 계산합니다. 이 화면은 돈을 이체하거나 신고하지 않습니다.</span></div></section>
      <section class="card"><div class="card-h"><h2>일한 사람 ${r.people.filter(p => Object.keys(p.cells).length).length}명</h2><span class="sub">날마다 출근을 찍은 센터, 칸에서 바로 고칠 수 있음</span>${r.people.some(p => p.need || p.from) ? '<button type="button" class="btn sm" data-who="all">보낸 곳 고치기</button>' : ''}</div>${r.people.length ? `<div class="scroll-x"><table class="t os-list"><thead><tr><th>이름</th>${r.dates.map(d => `<th>${DOW[new Date(d.date + 'T00:00').getDay()]} ${md(d.date)}</th>`).join('')}<th class="r">일수</th><th class="r">금액</th><th></th></tr></thead><tbody>
        ${r.people.map(p => `<tr data-person="${esc(p.name)}"><td><b>${esc(p.name)}</b>${p.group ? '<div class="sub">급여 관리에서 고름</div>' : ''}${p.listed ? `<div class="sub o">${esc(p.listed)}에도 있음</div>` : ''}${p.need ? '<div><span class="pill orange">보낸 곳 필요</span></div>' : p.from ? `<div class="sub">${esc(who(p.from))}</div>` : ''}</td>${r.dates.map(d => cell(p, d)).join('')}<td class="r">${n(p.days)}</td><td class="r"><b>${p.need && !p.buy ? '—' : won(p.buy)}</b></td><td>${p.group ? '<a class="btn sm" href="#/payroll/staff" title="직원 구분은 급여 관리에서 바꿉니다">구분 바꾸기</a>' : `<button type="button" class="btn sm" data-pick="${p.picked ? 'auto' : 'out'}" data-name="${esc(p.name)}" title="임시직이 아니면 빼기">빼기</button>`}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty">이 주에 일한 임시직이 없습니다.</div>'}</section>
      ${r.others.length ? `<section class="card"><details><summary class="card-h" style="cursor:pointer"><h2>임시직으로 세지 않은 사람 ${r.others.length}명</h2><span class="sub">눌러서 보기</span></summary><div class="scroll-x"><table class="t"><thead><tr><th>이름</th><th>까닭</th><th>센터</th><th>설문의 근무 형태</th><th class="r">일수</th><th></th></tr></thead><tbody>${r.others.map(x => `<tr><td><b>${esc(x.name)}</b></td><td>${esc(x.why)}</td><td>${esc(x.center)}</td><td>${esc(x.job || '')}</td><td class="r">${x.days}</td><td>${x.group ? '<a class="btn sm" href="#/payroll/staff">구분 바꾸기</a>' : `<button type="button" class="btn sm" data-pick="${x.picked ? 'auto' : 'in'}" data-name="${esc(x.name)}">임시직에 넣기</button>`}</td></tr>`).join('')}</tbody></table></div></details><div class="card-b"><span class="sub">출퇴근 설문의 소속이 없는 사람을 임시직으로 셉니다. 직원 등록이나 도급 관리에 있는 이름은 뺍니다. 급여 관리에서 직원 구분을 고른 사람은 그 구분을 따릅니다.</span></div></section>` : ''}`;

    showPerson(box.querySelectorAll('[data-person]'), tr => tr.dataset.person, '이 주 목록에 없습니다.');
    const $ = q => box.querySelector(q), pays = $('[data-paylist]');
    let dirty = false;
    const load = async (path, opt, msg) => { r = await api(path, opt); draw(); if (msg) toast(msg); };
    const clean = () => { if (dirty) throw new Error('지급 내역을 먼저 저장해 주세요.'); };
    box.querySelectorAll('[data-week]').forEach(b => once(b, async () => { clean(); await load('/labor/weeks', { query: { due: b.dataset.week } }); history.replaceState(null, '', `#/labor/weeks/${b.dataset.week}`); }));
    box.querySelectorAll('[data-pick]').forEach(b => once(b, async () => { clean(); await load('/labor/pick', { method: 'PUT', body: { due: r.due, name: b.dataset.name, to: b.dataset.pick } }, '다시 계산했습니다.'); }));
    box.querySelectorAll('[data-cell]').forEach(s => { s.onchange = async () => {
      const [days, center, also = ''] = s.value ? s.value.split('|') : ['', ''];
      try { clean(); await load('/labor/day', { method: 'PUT', body: { name: s.dataset.name, date: s.dataset.date, center, days, also } }, '저장하고 다시 계산했습니다.'); } catch (e) { fail(e); draw(); }
    }; });
    box.querySelectorAll('[data-who]').forEach(b => { b.onclick = () => { try { clean(); whoModal(b.dataset.who === 'need' ? need : r.people); } catch (e) { fail(e); } }; });
    const add = p => { pays.insertAdjacentHTML('beforeend', pay({ supplier_id: w.by[0]?.supplier_id, paid_on: r.due < r.today ? r.due : r.today, ...p })); dirty = true; pays.lastElementChild.querySelector('[data-k=proof]').focus(); };
    box.querySelectorAll('[data-fill]').forEach(b => { b.onclick = () => { add({ supplier_id: Number(b.dataset.fill), center: b.dataset.center, amount: Number(b.dataset.left) }); b.disabled = true; }; });
    box.querySelectorAll('[data-only]').forEach(s => { s.onchange = () => { if (dirty) { toast('지급 내역을 먼저 저장해 주세요.', true); s.value = only[s.dataset.only]; return; } only[s.dataset.only] = s.value; draw(); }; });
    $('[data-more]')?.addEventListener('click', () => add());
    pays.addEventListener('input', e => { dirty = true; if (e.target.matches('[data-won]') && !e.isComposing) liveComma(e.target); });
    pays.addEventListener('click', e => { if (e.target.closest('[data-del]')) { dirty = true; e.target.closest('tr').remove(); } });
    once($('[data-pays]'), async () => {
      const rows = [...pays.querySelectorAll('[data-pay]')].map(tr => Object.fromEntries([...tr.querySelectorAll('[data-k]')].map(i => [i.dataset.k, i.value])));
      await load('/labor/pays', { method: 'PUT', body: { due: r.due, pays: rows, mark: r.mark } }, '지급 내역을 저장했습니다.');
    });
  }

  /** 보낸 곳: 이름마다 고르거나, 위에서 고른 사람에게 한 번에 */
  function whoModal(people) {
    const m = modal('인력을 보낸 곳 정하기', `<div class="filters" style="align-items:flex-end"><label class="field">인력을 보낸 곳<select class="inp sm" data-all style="width:180px">${options(set.suppliers, '', { empty: '고르기' })}</select></label><button type="button" class="btn sm" data-apply>고른 사람에게 넣기</button></div>
      <div class="scroll-x" style="max-height:50vh;overflow:auto"><table class="t"><thead><tr><th><input type="checkbox" data-every aria-label="모두 고르기"></th><th>이름</th><th>인력을 보낸 곳</th></tr></thead><tbody>${people.map((p, i) => `<tr data-w="${i}"><td><input type="checkbox" data-c aria-label="${esc(p.name)} 고르기"></td><td><b>${esc(p.name)}</b></td><td><select class="inp sm" data-s aria-label="${esc(p.name)} 보낸 곳" style="width:180px">${options(set.suppliers, p.from, { empty: '고르기' })}</select></td></tr>`).join('')}</tbody></table></div>
      ${people.some(p => p.from) ? `<label class="field">이미 정한 사람을 바꾸면<select class="inp sm" data-from style="width:220px">${options([{ id: 'week', name: '이 주부터 바꿈' }, { id: 'all', name: '처음부터 바꿈' }], 'week')}</select></label>` : ''}
      <span class="sub">한 번 저장하면 기억합니다. 다음 주부터는 새로 온 사람만 고르면 됩니다.</span>`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const $ = q => m.el.querySelector(q), rows = [...m.el.querySelectorAll('[data-w]')];
    $('[data-every]').onchange = e => rows.forEach(tr => { tr.querySelector('[data-c]').checked = e.target.checked; });
    $('[data-apply]').onclick = () => {
      const on = rows.filter(tr => tr.querySelector('[data-c]').checked);
      if (!on.length || !$('[data-all]').value) return toast('이름과 보낸 곳을 먼저 골라 주세요.', true);
      on.forEach(tr => { tr.querySelector('[data-s]').value = $('[data-all]').value; });
    };
    once($('[data-ok]'), async () => {
      const list = rows.map((tr, i) => ({ name: people[i].name, supplier_id: tr.querySelector('[data-s]').value, was: String(people[i].from || '') })).filter(x => x.supplier_id && x.supplier_id !== x.was);
      if (!list.length) throw new Error('바뀐 것이 없습니다.');
      r = await api('/labor/people', { method: 'PUT', body: { due: r.due, from: $('[data-from]')?.value, people: list } });
      m.close(); draw(); toast(`${list.length}명을 저장하고 다시 계산했습니다.`);
    });
  }
}

/* ---------- 월 손익 ---------- */
async function monthly(box, actions, set, ym) {
  let r = await api('/labor/month', { query: { ym } });
  draw();

  function draw() {
    const done = !!r.confirmed_at, T = r.total, zero = done ? [] : r.centers.filter(c => c.zero), need = done ? [] : r.need, two = done ? [] : r.two;
    actions.innerHTML = done ? '<button type="button" class="btn warn" data-release>확정 풀기</button>' : `<button type="button" class="btn primary" data-confirm${r.open || !r.rows.length || need.length || two.length ? ' disabled' : ''}${r.open ? ' title="달이 끝난 뒤 확정할 수 있습니다"' : ''}>확정</button>`;
    box.innerHTML = `
      ${done ? `<div class="notice navy">${icon.shield}<div>${esc(r.confirmed_at)}에 확정했습니다. 단가나 근태가 바뀌어도 이 달 금액은 그대로입니다. 지급 내역은 [주급 지급]에서 계속 적을 수 있습니다.</div></div>` : ''}
      ${!r.from_ym ? `<div class="notice">${icon.shield}<div>${ymText(ym)}에 적용할 단가가 없습니다. <a href="#/labor/rules/${ym}">[센터별 단가]</a>를 먼저 저장해 주세요.</div></div>` : ''}
      ${zero.length ? `<div class="notice">${icon.shield}<div><b>단가가 0원인 센터: ${zero.map(c => esc(c.center)).join(', ')}</b><div><a href="#/labor/rules/${ym}">[센터별 단가]</a>를 넣어야 금액이 맞습니다.</div></div></div>` : ''}
      ${done ? '' : lostNote(r.lost)}
      ${need.length ? `<div class="notice">${icon.shield}<div><b>보낸 곳을 정하지 않아 금액에서 빠진 사람 ${need.length}명</b><div>${need.map(x => `${esc(x.name)} ${n(x.days)}일`).join(', ')}</div><div><a href="#/labor/weeks">[주급 지급]</a>에서 보낸 곳을 정해야 확정할 수 있습니다.</div></div></div>` : ''}
      ${two.length ? `<div class="notice">${icon.shield}<div><b>하루에 두 센터에 찍힌 이름 ${two.length}건</b><div>${two.map(x => `${esc(x.name)} ${md(x.date)} (${x.centers.map(esc).join(', ')})`).join(', ')}</div><div>이름이 같은 두 사람이면 한 명이 금액에서 빠져 있습니다. <a href="#/labor/weeks/${two[0].date}">[주급 지급]</a>의 그날 칸에서 한 사람인지 두 사람인지 정해야 확정할 수 있습니다.</div></div></div>` : ''}
      ${r.from_ym ? `<div class="kpis" style="grid-template-columns:repeat(auto-fit,minmax(190px,1fr))">
        <div class="kpi"><span class="l">매출</span><span class="v">${won(T.sell)}<small>원</small></span><span class="sub">부가세 별도</span></div>
        <div class="kpi"><span class="l">매입</span><span class="v">${won(T.buy)}<small>원</small></span><span class="sub">부가세 별도</span></div>
        <div class="kpi dark"><span class="l">손익금</span><span class="v">${won(T.gain)}<small>원</small></span><span class="sub">손익율 ${rate(T.gain, T.sell)}</span></div></div>
      <section class="card"><div class="card-h"><h2>센터별 손익</h2><span class="sub">${ymText(r.from_ym)}부터 쓰는 단가</span></div><div class="scroll-x"><table class="t"><thead><tr><th>센터</th><th>고객사</th><th>인력을 보낸 곳</th><th class="r">인원</th><th class="r">일수</th><th class="r">매출</th><th class="r">매입</th><th class="r">손익금</th><th class="r">손익율</th></tr></thead><tbody>
        ${r.centers.map(c => `<tr><td><b>${esc(c.center)}</b></td><td>${c.sale ? esc(c.customer || '고객사 미정') : '<span class="sub">매입만</span>'}</td><td>${esc(c.supplier || '—')}</td><td class="r">${c.count}</td><td class="r">${n(c.days)}</td><td class="r">${c.sale ? won(c.sum.sell) : '—'}</td><td class="r">${won(c.sum.buy)}</td><td class="r">${signed(c.sum.gain)}</td><td class="r">${rate(c.sum.gain, c.sum.sell)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      ${r.rows.length ? `<section class="card"><div class="card-h"><h2>사람별</h2><span class="sub">출근을 찍은 센터마다 한 행, 고치기는 [주급 지급]에서</span></div><div class="scroll-x"><table class="t os-list"><thead><tr><th>이름</th><th>센터</th><th>인력을 보낸 곳</th><th class="r">일수</th><th class="r">매출</th><th class="r">매입</th><th class="r">손익금</th><th class="r">확인할 날</th></tr></thead><tbody>
        ${r.rows.map(x => `<tr><td><b>${esc(x.name)}</b></td><td>${esc(x.center)}</td><td>${esc(x.supplier || '—')}</td><td class="r">${n(x.days)}</td><td class="r">${x.sale ? won(x.sell) : '—'}</td><td class="r">${won(x.buy)}</td><td class="r">${signed(x.gain)}</td><td class="r">${x.warn ? `<span class="sub o">${x.warn}일</span>` : '0'}</td></tr>`).join('')}</tbody></table></div></section>`
      : r.from_ym ? '<section class="card"><div class="empty">이 달에 이 센터들에서 일한 임시직이 없습니다.</div></section>' : ''}`;
    const A = q => actions.querySelector(q);
    if (done) return once(A('[data-release]'), async () => { if (confirm(`${ymText(ym)} 확정을 풀까요?`)) { r = await api('/labor/release', { method: 'POST', body: { ym } }); draw(); } });
    A('[data-confirm]').onclick = () => {
      const check = r.rows.reduce((a, x) => a + x.warn, 0);
      const m = modal('임시직 손익 확정', `<div>${ymText(ym)} 매출 <b>${won(T.sell)}원</b>, 매입 <b>${won(T.buy)}원</b>을 확정합니다.</div>${check || zero.length || r.lost.length ? `<div class="notice">${icon.shield}<div><b>확인할 것이 남아 있습니다.</b>${zero.length ? `<div>단가가 0원인 센터: ${zero.map(c => esc(c.center)).join(', ')}</div>` : ''}${r.lost.length ? '<div>단가가 없는 센터에서 일한 날이 있습니다</div>' : ''}${check ? `<div>출퇴근 기록을 확인할 날 ${check}일</div>` : ''}</div></div>` : ''}`,
        { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>확정</button>' });
      once(m.el.querySelector('[data-ok]'), async () => { r = await api('/labor/confirm', { method: 'POST', body: { ym, sell: T.sell, buy: T.buy } }); m.close(); draw(); toast('확정했습니다.'); });
    };
  }
}

/* ---------- 센터별 단가 ---------- */
async function rules(box, actions, set, ym, go) {
  let cur = set.items.find(x => x.from_ym <= ym) || set.items.at(-1);
  if (!cur) {
    // 처음 값 (12-23 사용자): 백암센터는 로지스올홈케어에 청구, 원삼센터는 매입만
    const customer = set.customers.find(x => x.name.replace(/\s/g, '').includes('로지스올홈케어'))?.id;
    cur = { from_ym: ym, fresh: true, data: { rules: [{ center: '백암센터', sale: 1, customer_id: customer }, { center: '원삼센터', sale: 0 }] } };
  }
  const price = (x, k, l) => `<td><input class="inp sm num" data-k="${k}" data-won${k.startsWith('sell') ? ' data-sell' : ''} value="${comma(x[k] || '')}" placeholder="0" inputmode="numeric" aria-label="${l}" style="width:80px"></td>`;
  const row = (x = {}) => `<tr data-r><td><select class="inp sm" data-k="center" aria-label="센터" style="width:108px">${nameOptions(set.centers, x.center, '고르기')}</select></td><td><select class="inp sm" data-k="sale" aria-label="발생" style="width:104px">${options([{ id: 1, name: '매출·매입' }, { id: 0, name: '매입만' }], x.sale ?? 0)}</select></td>
    <td><select class="inp sm" data-k="customer_id" data-sell aria-label="고객사" style="width:124px">${options(set.customers, x.customer_id, { empty: '고르기' })}</select></td><td><select class="inp sm" data-k="supplier_id" aria-label="인력을 보낸 곳" style="width:110px">${options(set.suppliers, x.supplier_id, { empty: '고르기' })}</select></td>
    ${price(x, 'sell_pay', '청구 인건비')}${price(x, 'sell_meal', '청구 식대')}<td class="r"><b data-o="sell"></b></td>${price(x, 'buy_pay', '지급 인건비')}${price(x, 'buy_meal', '지급 식대')}<td class="r"><b data-o="buy"></b></td><td class="r" data-o="gain"></td><td class="r" data-o="rate"></td><td><button type="button" class="btn sm" data-del aria-label="이 행 지우기">×</button></td></tr>`;
  actions.innerHTML = `<button type="button" class="btn" data-next${cur.fresh ? ' disabled' : ''}>새 적용월로 저장</button><button type="button" class="btn primary" data-save>저장</button>`;
  box.innerHTML = `<form data-f><section class="card"><div class="card-h"><h2>센터별 하루 단가</h2><span class="sub">1명 1일 기준, 부가세 별도</span><button type="button" class="btn sm" data-more>${icon.plus}단가 행 추가</button></div>
      <div class="card-b" style="padding-bottom:14px"><div class="filters">${cur.fresh ? `<label class="field">적용 시작월<input class="inp sm" type="month" name="from_ym" value="${cur.from_ym}"></label>` : `<label class="field">저장한 단가<select class="inp sm" data-v style="width:190px">${options(set.items.map(x => ({ id: x.from_ym, name: `${ymText(x.from_ym)}부터` })), cur.from_ym)}</select></label>`}</div></div>
      <div class="scroll-x"><table class="t"><thead><tr><th rowspan="2">센터</th><th rowspan="2">발생</th><th rowspan="2">고객사</th><th rowspan="2">인력을 보낸 곳</th><th colspan="3" style="text-align:center">청구 단가</th><th colspan="3" style="text-align:center">지급 단가</th><th rowspan="2" class="r">손익금</th><th rowspan="2" class="r">손익율</th><th rowspan="2"></th></tr>
        <tr><th>인건비</th><th>식대</th><th class="r">합계</th><th>인건비</th><th>식대</th><th class="r">합계</th></tr></thead><tbody data-rules>${cur.data.rules.map(row).join('') || row()}</tbody></table></div>
      <div class="card-b"><span class="sub">한 센터에 인력을 보낸 곳이 둘이면 같은 센터로 행을 더 넣고 보낸 곳을 다르게 골라 주세요. 손익율은 손익금 ÷ 청구 합계입니다. 이름은 적지 않아도 됩니다. 그날 출근을 찍은 센터의 단가로 날마다 계산합니다. 고객사와 인력을 보낸 곳은 거래처 관리에 등록한 이름입니다.</span> ${can('master.edit') ? '<div style="display:flex;gap:8px"><button type="button" class="btn sm" data-reg="customer">고객사 등록</button><button type="button" class="btn sm" data-reg="labor">도급사 등록</button></div>' : ''}</div></section></form>`;
  const $ = q => box.querySelector(q), form = $('[data-f]'), A = q => actions.querySelector(q);
  const calc = () => form.querySelectorAll('[data-r]').forEach(tr => {
    const on = tr.querySelector('[data-k=sale]').value === '1', v = k => Number(tr.querySelector(`[data-k=${k}]`).value.replace(/,/g, '')) || 0, put = (k, x) => { tr.querySelector(`[data-o=${k}]`).innerHTML = x; };
    tr.querySelectorAll('[data-sell]').forEach(i => { i.disabled = !on; });
    const sell = on ? v('sell_pay') + v('sell_meal') : 0, buy = v('buy_pay') + v('buy_meal');
    put('sell', on ? won(sell) : '—'); put('buy', won(buy)); put('gain', signed(sell - buy)); put('rate', rate(sell - buy, sell));
  });
  calc();
  form.onsubmit = e => e.preventDefault();
  form.addEventListener('input', e => { if (e.target.matches('[data-won]') && !e.isComposing) liveComma(e.target); calc(); });
  form.addEventListener('click', e => { if (e.target.closest('[data-del]')) e.target.closest('tr').remove(); });
  // 마지막 줄의 센터·고객사를 이어 받음 (같은 센터에 보낸 곳만 다른 줄을 넣는 경우가 많음)
  $('[data-more]').onclick = () => {
    const v = k => form.querySelector(`[data-r]:last-child [data-k=${k}]`)?.value;
    $('[data-rules]').insertAdjacentHTML('beforeend', row({ center: v('center'), sale: v('sale'), customer_id: v('customer_id') })); calc();
  };
  // 등록하면 적던 단가는 그대로 두고 선택 목록만 새로 채움
  form.querySelectorAll('[data-reg]').forEach(b => { b.onclick = () => editPartner({ status: 'active', is_customer: 0, is_operator: 0, is_carrier: 0, is_labor: 0, contacts: [], billed_for: [], centers: [], ['is_' + b.dataset.reg]: 1 }, { onSaved: async () => {
    Object.assign(set, await api('/labor/rules'));
    for (const [k, l] of [['customer_id', set.customers], ['supplier_id', set.suppliers]]) form.querySelectorAll(`[data-k=${k}]`).forEach(i => { i.innerHTML = options(l, i.value, { empty: '고르기' }); });
  } }); });
  $('[data-v]')?.addEventListener('change', e => go('rules', e.target.value));
  const save = async from => {
    if (!from) throw new Error('적용 시작월을 골라 주세요.');
    const rows = [...form.querySelectorAll('[data-r]')].map(tr => Object.fromEntries([...tr.querySelectorAll('[data-k]')].map(i => [i.dataset.k, i.value])));
    if (rows.some(x => !x.center)) throw new Error('센터를 고르지 않은 행이 있습니다.');
    await api('/labor/rules', { method: 'PUT', body: { from_ym: from, rules: rows.map(x => ({ ...x, sale: x.sale === '1' })) } });
    toast(`${ymText(from)}부터 쓰는 단가를 저장했습니다.`); go('rules', from);
  };
  once(A('[data-save]'), () => save(cur.fresh ? form.from_ym.value : cur.from_ym));
  A('[data-next]').onclick = () => {
    const m = modal('새 적용월로 저장', '<label class="field">적용 시작월<input class="inp" type="month" name="ym"></label><span class="sub">지금 화면의 단가를 이 달부터 씁니다. 그 전 달은 예전 단가 그대로입니다.</span>', { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const i = m.el.querySelector('[name=ym]');
    once(m.el.querySelector('[data-ok]'), async () => {
      if (set.items.some(x => x.from_ym === i.value) && !confirm(`${ymText(i.value)} 단가가 이미 있습니다. 바꿀까요?`)) return;
      await save(i.value); m.close();
    });
  };
}
