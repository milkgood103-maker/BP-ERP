// 급여 (12-22 사용자): 지급일로 조회 → 확인 → 확정 → 명세서 공개. 계산은 모두 서버(Modules/Payroll/Calc.php)
import { api, esc, formData, goPerson, icon, modal, nameOptions, options, showErrors, state, today, toast, won } from '../core.js';
import { openOnClick, searchAddress } from '../address.js';
import { download, makeFormBook } from '../xlsx.js';
import { isMobile } from '../mobile.js';
import { bindSignature, signatureField } from '../signature.js';
import { editPartner, newPartner } from './partners.js';
import { comma, eml, liveComma } from './quotes.js';
import { dayTable } from '../day-form.js';
import { WORK_NOTE } from '../day-status.js';
import { once, printSlip, slipHtml, slipName, slipPdf } from '../payslip.js';

const TABS = [['run', '급여 계산'], ['staff', '직원 급여 설정'], ['history', '지급내역'], ['settings', '급여 기준']];
const SIGN_URL = 'https://glosign.com/v2/company/sign/detail'; // 글로싸인 전자계약 (12-23 사용자). 링크만이고 자료는 주고받지 않음
const KINDS = { regular: '정규직', business: '임시직(3.3%)' };
const kindName = x => x.crew ? '설치팀 임시직(3.3%)' : KINDS[x.kind];
const DED = [['tax', '소득세'], ['local', '지방소득세'], ['pension', '국민연금'], ['health', '건강보험'], ['care', '장기요양보험'], ['employ', '고용보험']];
const md = s => `${Number(s.slice(5, 7))}/${Number(s.slice(8))}`;
const WEEK = '일월화수목금토';
const wd = s => WEEK[new Date(`${s}T00:00:00`).getDay()];
/** 실제로 나온 날(토·휴일 포함), 아래에 평일만 */
const workDays = w => `<div class="stack" style="align-items:flex-end"><b>${n(w.days)}일</b><span class="sub">평일 ${n(w.worked)}/${w.weekdays}</span></div>`;
const slipUrl = x => x.crew ? `#/crew/month/${x.ym}` : `#/payroll/slip/${x.user_id}/${x.from}/${x.to}/${x.pay_on}`;
const sum = (list, f) => list.reduce((a, x) => a + (f(x) || 0), 0);
const n = v => Number(v || 0).toLocaleString('ko-KR', { maximumFractionDigits: 2 });

export async function render(page, actions, [tab = 'run', ...rest]) {
  if (tab === 'slip') return slip(page, actions, rest);
  page.innerHTML = `<div style="display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap"><div class="seg" role="group" aria-label="급여 메뉴">${TABS.map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div><a class="btn" href="${SIGN_URL}" target="_blank" rel="noopener noreferrer" title="글로싸인을 새 탭으로 엽니다" style="text-decoration:none">전자계약</a></div><div data-body style="display:flex;flex-direction:column;gap:16px;min-width:0"></div>`;
  page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { location.hash = `#/payroll/${b.dataset.tab}`; }; });
  await ({ staff, history, settings }[tab] || run)(page.querySelector('[data-body]'), actions, rest);
}

/* ---------- 금액 칸 (회계 서식) ---------- */
/** 엑셀·문자에서 복사한 금액을 숫자로: ₩2,400,000 / 2,400,000원 / 2400000.00 / 앞뒤 공백. 회계 서식의 '-' 는 0. 금액이 아니면 null. minus 는 빼는 금액도 받는 칸(더 줄 금액)만 */
function parseWon(text, minus = false) {
  const v = String(text).normalize('NFKC').replace(/[\s\u200b"]/g, '').replace(/^[₩\\]/, '').replace(/원$/, '');
  if (/^[-–—]$/.test(v)) return '0';
  if (minus && /^-./.test(v)) { const x = parseWon(v.slice(1)); return x == null ? null : x === '0' ? '0' : `-${x}`; }
  return /^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(v) ? String(Math.round(Number(v.replace(/,/g, '')))) : null;
}
/** 금액 칸에 쉼표를 붙이고 붙여넣기를 받음. chain 의 칸에 엑셀 여러 칸을 붙여넣으면 그 칸부터 차례로 들어감 */
function moneyFields(form, pick, chain = []) {
  const is = el => el.matches?.(pick), read = (el, v) => parseWon(v, !!el.closest('[data-line=adds]'));
  form.addEventListener('input', e => { if (is(e.target) && !e.isComposing) liveComma(e.target); }, true); // 계산(sync)보다 먼저
  form.addEventListener('change', e => { if (!is(e.target)) return; const v = read(e.target, e.target.value); if (v != null && comma(v) !== e.target.value) { e.target.value = comma(v); e.target.dispatchEvent(new Event('input', { bubbles: true })); } });
  form.addEventListener('paste', e => {
    if (!is(e.target)) return;
    e.preventDefault();
    const text = e.clipboardData.getData('text').replace(/[\r\n]+$/, '');
    const at = chain.indexOf(e.target.name), cells = text.split(/\t|\r?\n/);
    const to = cells.length > 1 && at >= 0 ? chain.slice(at).map(k => form[k]) : [e.target];
    if (cells.length > 1 && at < 0) return toast('이 칸에는 금액을 하나만 붙여넣어 주세요.', true);
    const list = cells.slice(0, to.length).map(x => x.trim() === '' ? '' : read(e.target, x));
    if (list.includes(null) || !text.trim()) return toast('붙여넣은 내용이 금액이 아닙니다. 숫자만 복사해 주세요.', true);
    list.forEach((v, i) => { to[i].value = comma(v); to[i].dispatchEvent(new Event('input', { bubbles: true })); });
    if (cells.length > 1) toast(`${list.length}칸에 넣었습니다.${cells.length > list.length ? ` 남은 ${cells.length - list.length}칸은 넣지 않았습니다.` : ''}`);
  });
}

/* ---------- 급여 계산 ---------- */
const EXTRA = ['ot', 'sat', 'hol', 'hol_over', 'night', 'weekly'];
const status = x => x.status === 'confirmed' ? (x.sent_at ? (x.seen_at ? '<span class="pill green">직원이 확인함</span>' : '<span class="pill navy">명세서 공개</span>') : '<span class="pill teal">확정</span>') : x.status === 'hold' ? `<span class="pill">${x.late_hold ? '지난번 보류' : '보류'}</span>` : x.open ? '<span class="pill">정산 중</span>' : `<span class="pill orange">확정 전${x.warn?.length ? ` · 확인 ${x.warn.length}` : ''}</span>`;

async function run(box, actions, [payOn]) {
  const f = { employer: '', kind: '' };
  let r = await api('/payroll', { query: { pay_on: payOn || defaultDay(await api('/payroll')) } });
  const load = async () => { r = await api('/payroll', { query: { pay_on: r.pay_on } }); draw(); };
  const pick = new Set();
  const key = x => `${x.user_id}|${x.from}`;
  draw();

  function draw() {
    pick.clear();
    const list = r.items.filter(x => (!f.employer || x.employer === f.employer) && (!f.kind || x.kind === f.kind));
    const live = list.filter(x => x.status !== 'hold'), warn = list.filter(x => x.status === 'draft' && x.warn.length), moved = list.filter(x => x.changed.length || x.redo);
    const T = (f2) => won(sum(live, f2));
    actions.innerHTML = `<button type="button" class="btn" data-xlsx>${icon.down}급여대장 엑셀</button>${isMobile() ? '' : '<button type="button" class="btn" data-firm title="확정한 급여대장을 지급처별 파일로 첨부해 세무회계 협력사에 보낼 메일을 만듭니다">회계법인에 메일</button>'}`;
    // 임시직 설치팀 (12-30): 급여대장·이체에는 직원과 함께, 위 숫자와 구분 거르기에는 따로
    const crew = r.crew.filter(x => (!f.employer || x.employer === f.employer) && !f.kind);
    actions.querySelector('[data-xlsx]').onclick = () => ledger([...live, ...crew], r.pay_on);
    actions.querySelector('[data-firm]')?.addEventListener('click', () => mailLedger(r.pay_on).catch(e => toast(e.message, true)));
    box.innerHTML = `
      <div class="notice">${icon.shield}<div>첫 지급 전에는 여기 금액을 지금 쓰시는 엑셀과 한 명씩 맞춰 보세요. 이 화면은 돈을 이체하지 않습니다.</div></div>
      <section class="card"><div class="card-b" style="padding:14px 20px"><div class="filters">
        <label class="field">지급일<input class="inp sm" type="date" name="pay_on" value="${r.pay_on}" style="width:150px"></label>
        <label class="field">가까운 지급일<select class="inp sm" name="near" style="width:290px"><option value="">골라서 이동</option>${r.next.map(d => `<option value="${d.pay_on}"${d.pay_on === r.pay_on ? ' selected' : ''}>${md(d.pay_on)}(${wd(d.pay_on)}) · ${esc(d.rules.map(x => x.name).join(', '))}</option>`).join('')}</select></label>
        <label class="field">지급처<select class="inp sm" name="employer" style="width:150px">${options([...new Set([...r.items, ...r.crew].map(x => x.employer).filter(Boolean))].sort().map(x => ({ id: x, name: x })), f.employer, { empty: '전체' })}</select></label>
        <label class="field">구분<select class="inp sm" name="kind" style="width:150px">${options(Object.entries(KINDS).map(([id, name]) => ({ id, name })), f.kind, { empty: '전체' })}</select></label>
      </div></div></section>
      ${leaverBox(r.leavers)}
      ${checkBox(list, r)}
      ${moved.length ? `<div class="notice">${icon.clock}<div>확정한 뒤 출퇴근이나 급여 기준이 바뀐 직원: ${moved.map(x => `<a href="${slipUrl(x)}">${esc(x.name)}</a>`).join(', ')}. 확정한 금액은 그대로입니다.</div></div>` : ''}
      ${r.unknown.length && r.items.length ? `<details class="card"><summary style="padding:14px 20px;cursor:pointer"><b>이 기간에 출근했지만 급여 설정이 없는 이름 ${r.unknown.length}명</b> <span class="sub">협력사 인원이면 그대로 두고, 우리 직원이면 설정을 넣어 주세요</span></summary><div class="scroll-x"><table class="t"><thead><tr><th>이름</th><th>소속</th><th>근무지</th><th class="r">출근일</th></tr></thead><tbody>${r.unknown.map(x => `<tr><td>${esc(x.name)}</td><td>${esc(x.company === '없음' ? '소속 없음' : x.company || '—')}</td><td>${esc(x.center || '—')}</td><td class="r">${x.days}일</td></tr>`).join('')}</tbody></table></div></details>` : ''}
      ${list.length ? `<div class="kpis" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">
        <div class="kpi"><span class="l">직원</span><span class="v">${list.length}<small>명</small></span><span class="sub">확정 ${list.filter(x => x.status === 'confirmed').length}명 · 보류 ${list.length - live.length}명</span></div>
        <div class="kpi"><span class="l">지급 합계</span><span class="v">${T(x => x.gross)}<small>원</small></span><span class="sub">보류 제외</span></div>
        <div class="kpi"><span class="l">공제 합계</span><span class="v">${T(x => x.off)}<small>원</small></span></div>
        <div class="kpi dark"><span class="l">차인지급액</span><span class="v">${T(x => x.net)}<small>원</small></span><span class="sub">회사 부담금 ${T(x => x.company_total)}원 별도${crew.length ? `<br>설치팀 임시직 ${won(sum(crew, x => x.net))}원 별도` : ''}</span></div>
        <div class="kpi${warn.length ? ' warn' : ''}"><span class="l">확인 필요</span><span class="v">${warn.length}<small>명</small></span><span class="sub">이름을 눌러 확인</span></div></div>
      <section class="card"><div class="card-h"><h2>${md(r.pay_on)}(${wd(r.pay_on)}) 지급</h2><button type="button" class="btn sm" data-transfer disabled title="확정한 직원을 골라 주세요">${icon.down}급여이체 엑셀 (기업은행)</button><button type="button" class="btn sm" data-send disabled>명세서 공개</button><button type="button" class="btn sm primary" data-confirm disabled>고른 직원 확정</button></div>
      <div class="scroll-x"><table class="t pr-list"><thead><tr><th><input type="checkbox" data-all aria-label="모두 고르기"></th><th>직원</th><th>상태</th><th>사원번호</th><th>정산기간</th><th class="r">근무일수</th><th class="r">지각·조퇴</th><th class="r">기본급</th><th class="r">식대</th><th class="r">차량유지비</th><th class="r">급여합계</th><th class="r">추가수당</th><th class="r">그 밖</th><th class="r">지급 합계</th>${DED.map(([, l]) => `<th class="r">${l}</th>`).join('')}<th class="r">그 밖의 공제</th><th class="r">공제 합계</th><th class="r">차인지급액</th><th>확인할 것</th></tr></thead><tbody>
      ${list.map(x => { const p = x.pay, extra = EXTRA.reduce((a, k) => a + (p[k] || 0), 0); return `<tr class="click" data-k="${key(x)}"><td data-stop><input type="checkbox" data-pick aria-label="${esc(x.name)} 고르기"${x.status === 'hold' ? ' disabled' : ''}></td><td><div class="stack"><b>${esc(x.name)}</b>${x.left_on ? `<span class="pill violet" style="align-self:flex-start">퇴사 정산 ${md(x.left_on)}</span>` : ''}<span class="sub">${esc([x.belong, KINDS[x.kind]].filter(Boolean).join(' · '))}</span><span class="sub">지급처 ${esc(x.employer)}</span></div></td><td>${status(x)}</td><td>${esc(x.emp_no || '—')}</td><td>${md(x.from)} ~ ${md(x.to)}</td><td class="r">${workDays(x.work)}</td><td class="r">${x.qty.late ? `${n(x.qty.late)}분` : '—'}</td><td class="r">${won(p.base || 0)}</td><td class="r">${won(p.meal || 0)}</td><td class="r">${won(p.car || 0)}</td><td class="r"><b>${won((p.base || 0) + (p.meal || 0) + (p.car || 0))}</b></td><td class="r">${won(extra)}</td><td class="r">${won((p.late || 0) + (p.add || 0))}</td><td class="r"><b>${won(x.gross)}</b></td>${DED.map(([k]) => `<td class="r">${won(x.deduct[k] || 0)}</td>`).join('')}<td class="r">${won(x.deduct.cut || 0)}</td><td class="r">${won(x.off)}</td><td class="r"><b>${won(x.net)}</b></td><td class="wrap" style="min-width:440px">${x.changed.length || x.redo ? `${x.changed.length ? `<div class="sub o">확정 뒤 출퇴근 ${x.changed.length}일 바뀜</div>` : ''}${x.redo ? `<div class="sub o">지금 기준으로 다시 계산하면 실지급 ${won(x.redo.net)}</div>` : ''}` : x.status === 'confirmed' ? '' : x.warn.map(w => `<div class="sub o">${esc(w)}</div>`).join('')}</td></tr>`; }).join('')}
      </tbody></table></div></section>` : `<section class="card"><div class="empty">${md(r.pay_on)}에 지급할 직원이 없습니다.<br>[직원 급여 설정]에서 직원마다 정산 기준을 정하면 그 지급일에 나타납니다.</div></section>`}${crewBox(crew, r)}`;
    bindCrew(box, crew, r, load);
    const $ = q => box.querySelector(q);
    box.querySelectorAll('[data-left]').forEach(b => { b.onclick = () => leaveModal(r.leavers.gone.find(x => x.user_id === Number(b.dataset.left)), load); });
    $('[name=pay_on]').onchange = e => e.target.value && (location.hash = `#/payroll/run/${e.target.value}`);
    $('[name=near]').onchange = e => e.target.value && (location.hash = `#/payroll/run/${e.target.value}`);
    for (const k of ['employer', 'kind']) $(`[name=${k}]`).onchange = e => { f[k] = e.target.value; draw(); };
    if (!list.length) return;
    const of = k => list.find(x => key(x) === k);
    const sync = () => {
      const p = [...pick].map(of);
      $('[data-confirm]').disabled = !p.some(x => x.status === 'draft');
      $('[data-transfer]').disabled = !p.some(x => x.status === 'confirmed');
      $('[data-send]').disabled = !p.some(x => x.status === 'confirmed' && !x.sent_at);
    };
    box.querySelectorAll('[data-k]').forEach(tr => {
      tr.onclick = e => { if (!e.target.closest('[data-stop]')) location.hash = slipUrl(of(tr.dataset.k)); };
      tr.querySelector('[data-pick]').onchange = e => { e.target.checked ? pick.add(tr.dataset.k) : pick.delete(tr.dataset.k); sync(); };
    });
    $('[data-all]').onchange = e => box.querySelectorAll('[data-pick]:not(:disabled)').forEach(c => { c.checked = e.target.checked; c.onchange({ target: c }); });
    $('[data-confirm]').onclick = () => confirmPay([...pick].map(of).filter(x => x.status === 'draft'), r.pay_on, load);
    $('[data-transfer]').onclick = () => transferFile([...pick].map(of), r.pay_on);
    $('[data-send]').onclick = () => sendSlips([...pick].map(of).filter(x => x.status === 'confirmed' && !x.sent_at), load);
  }
}
/* ---------- 임시직 설치팀 (12-30 사용자): 설치팀 정산에서 확정한 임시직(3.3%) 팀. 금액은 설치팀 정산에서만 고침 ---------- */
function crewBox(list, r) {
  const lost = r.crew_lost.length ? `<div class="notice">${icon.clock}<div><b>지급일이 없는 임시직 설치팀 ${r.crew_lost.length}팀</b> 설치팀 정산에서 지급일을 넣어 주세요. 확정한 달은 확정을 풀고 넣습니다: ${r.crew_lost.map(x => `<a href="#/crew/month/${x.ym}">${esc(x.name)} (${Number(x.ym.slice(5))}월)</a>`).join(', ')}</div></div>` : '';
  if (!list.length) return lost;
  const T = f => won(sum(list, f)), pill = { confirmed: '<span class="pill teal">확정</span>', draft: '<span class="pill orange">확정 전</span>', wait: '<span class="pill">설치팀 정산 확정 전</span>' };
  const payer = x => x.status === 'confirmed' ? esc(x.employer) : `<select class="inp sm" data-payer="${x.partner_id}" aria-label="${esc(x.name)} 지급처" style="width:150px">${options(r.payers.map(p => ({ id: p, name: p })), x.employer, { empty: '고르기' })}</select>`;
  return `${lost}<section class="card" data-crew><div class="card-h"><h2>설치팀 임시직 ${list.length}팀</h2><span class="sub">설치팀 정산에서 넘어온 3.3% 팀</span><button type="button" class="btn sm" data-crew-transfer disabled title="확정한 팀을 골라 주세요. 위에서 고른 직원도 함께 들어갑니다">${icon.down}급여이체 엑셀 (기업은행)</button><button type="button" class="btn sm primary" data-crew-confirm disabled>고른 팀 확정</button></div>
    <div class="scroll-x"><table class="t"><thead><tr><th><input type="checkbox" data-crew-all aria-label="설치팀 모두 고르기"></th><th>설치팀</th><th>상태</th><th>정산월</th><th>지급처</th><th class="r">지급액(공급가액)</th><th class="r">소득세</th><th class="r">지방소득세</th><th class="r">착불비</th><th class="r">차인지급액</th><th>확인할 것</th><th></th></tr></thead><tbody>
    ${list.map(x => `<tr data-c="${esc(x.id)}"><td><input type="checkbox" data-crew-pick aria-label="${esc(x.name)} 고르기"${x.status === 'wait' ? ' disabled' : ''}></td><td><b>${esc(x.name)}</b></td><td>${pill[x.status]}</td><td><a href="#/crew/month/${x.ym}">${Number(x.ym.slice(0, 4))}년 ${Number(x.ym.slice(5))}월</a></td><td>${payer(x)}</td><td class="r">${won(x.gross)}</td><td class="r">${won(x.deduct.tax)}</td><td class="r">${won(x.deduct.local)}</td><td class="r">${won(x.deduct.cut)}</td><td class="r"><b>${won(x.net)}</b></td><td class="wrap">${x.warn.map(w => `<div class="sub o">${esc(w)}</div>`).join('')}</td><td>${x.status === 'confirmed' ? '<button type="button" class="btn sm" data-crew-release>확정 풀기</button>' : ''}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td></td><td>합계</td><td></td><td></td><td></td><td class="r">${T(x => x.gross)}</td><td class="r">${T(x => x.deduct.tax)}</td><td class="r">${T(x => x.deduct.local)}</td><td class="r">${T(x => x.deduct.cut)}</td><td class="r">${T(x => x.net)}</td><td></td><td></td></tr></tfoot></table></div>
    <div class="card-b"><span class="sub">금액은 설치팀 정산에서 계산한 그대로이고 3.3%는 한 번만 뺍니다. 확정한 팀은 급여대장, 회계법인 메일, 이체 엑셀, 지급내역에 직원과 함께 들어갑니다.</span></div></section>`;
}
function bindCrew(box, list, r, load) {
  const card = box.querySelector('[data-crew]');
  if (!card) return;
  const $ = q => card.querySelector(q), of = el => list.find(x => x.id === el.closest('[data-c]').dataset.c);
  const picked = () => [...card.querySelectorAll('[data-crew-pick]:checked')].map(of);
  const staff = () => [...box.querySelectorAll('[data-pick]:checked')].map(c => r.items.find(x => `${x.user_id}|${x.from}` === c.closest('[data-k]').dataset.k)).filter(Boolean);
  const sync = () => { const p = picked(); $('[data-crew-confirm]').disabled = !p.some(x => x.status === 'draft'); $('[data-crew-transfer]').disabled = !p.some(x => x.status === 'confirmed'); };
  card.querySelectorAll('[data-crew-pick]').forEach(c => { c.onchange = sync; });
  $('[data-crew-all]').onchange = e => { card.querySelectorAll('[data-crew-pick]:not(:disabled)').forEach(c => { c.checked = e.target.checked; }); sync(); };
  card.querySelectorAll('[data-payer]').forEach(s => { s.onchange = async () => { try { await api('/payroll/crew/payer', { method: 'PUT', body: { partner_id: Number(s.dataset.payer), payer: s.value } }); await load(); } catch (e) { toast(e.message, true); } }; });
  card.querySelectorAll('[data-crew-release]').forEach(b => once(b, async () => {
    const x = of(b);
    if (!confirm(`${x.name} 확정을 풀까요?\n이미 이체했다면 두 번 지급되지 않게 확인해 주세요.`)) return;
    await api('/payroll/crew/release', { method: 'POST', body: { id: x.id } }); toast('확정을 풀었습니다.'); await load();
  }));
  $('[data-crew-transfer]').onclick = () => transferFile([...staff(), ...picked()], r.pay_on);
  $('[data-crew-confirm]').onclick = () => {
    const l = picked().filter(x => x.status === 'draft'), w = l.filter(x => x.warn.length);
    const m = modal('설치팀 임시직 확정', `<div>${l.length}팀, 차인지급액 합계 <b>${won(sum(l, x => x.net))}원</b>을 확정합니다. 확정하면 설치팀 정산의 그 달도 고칠 수 없습니다.</div>
      ${w.length ? `<div class="notice">${icon.shield}<div><b>확인할 것이 남은 팀 ${w.length}곳</b>${w.map(x => `<div>${esc(x.name)}: ${esc(x.warn.join(', '))}</div>`).join('')}</div></div>` : ''}
      <label class="field">실제 지급일<input class="inp" type="date" name="paid_on" value="${r.pay_on}"></label>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>확정</button>' });
    once(m.el.querySelector('[data-ok]'), async () => {
      await api('/payroll/crew/confirm', { method: 'POST', body: { pay_on: r.pay_on, paid_on: m.el.querySelector('[name=paid_on]').value, items: l.map(x => ({ id: x.id, gross: x.gross, net: x.net })) } });
      m.close(); toast(`${l.length}팀을 확정했습니다.`); await load();
    });
  };
}
/** 확정 전 점검 (12-29): 확정하지 않은 직원의 흔한 실수를 종류별로 모아 보여 줌. 막지는 않음 (0원만 확정할 때 다시 물음) */
function checkBox(list, r) {
  const draft = list.filter(x => x.status === 'draft');
  if (!draft.length) return '';
  const has = w => x => x.warn.some(t => t.includes(w)), man = v => `${won(Math.round(v / 10000))}만`;
  const jump = x => x.last && x.last.gross > 0 && x.gross > 0 && Math.abs(x.gross / x.last.gross - 1) >= .2;
  const groups = [
    ['지급액이 0원', draft.filter(x => x.gross <= 0), '근태 관리 이름이나 급여 설정을 먼저 보세요', () => '', true],
    ['지난 급여와 20% 넘게 다름', draft.filter(jump), '연장·결근·인상이 맞는지 보세요', x => ` ${man(x.last.gross)} → ${man(x.gross)} (${x.gross > x.last.gross ? '+' : ''}${Math.round((x.gross / x.last.gross - 1) * 100)}%)`, true],
    ['승인을 기다리는 출퇴근·추가 근무', draft.filter(has('승인을 기다리는')), '승인해야 급여에 들어갑니다', () => '', true],
    ['출퇴근 기록을 확인할 날', draft.filter(has('출퇴근 기록을 확인할 날')), '한쪽만 찍힌 날입니다', () => ''],
    ['출근 기록이 없는 평일', draft.filter(has('출근 기록이 없는 평일')), '결근인지 휴가인지 고르세요', () => ''],
    ['정산기간 가운데 급여 설정이 바뀜', draft.filter(has('급여 설정이 바뀌었습니다')), '나눠 계산한 금액을 보세요', () => ''],
    ['계좌번호 없음', draft.filter(x => x.no_account), '이체 파일에서 빠집니다', () => ''],
  ].filter(g => g[1].length);
  const ok = !groups.length && !r.rate_note;
  return `<section class="card"><div class="card-h"><h2>확정 전 점검</h2>${ok ? '<span class="pill green">걸리는 것 없음</span>' : `<span class="pill orange">${groups.length + (r.rate_note ? 1 : 0)}가지 확인</span>`}<span class="sub">확정 전 ${draft.length}명 기준</span></div>
    ${ok ? '' : `<div class="card-b" style="display:grid;gap:10px">${r.rate_note ? `<div><b class="o" style="color:var(--orange)">보험 요율</b> <span>${esc(r.rate_note)}</span></div>` : ''}
    ${groups.map(([name, who, hint, more, hot]) => `<div><b${hot ? ' style="color:var(--orange)"' : ''}>${name} ${who.length}명</b> <span class="sub">${hint}</span><div style="line-height:1.8">${who.map(x => `<a href="${slipUrl(x)}">${esc(x.name)}</a>${more(x)}`).join(', ')}</div></div>`).join('')}</div>`}</section>`;
}
/** 퇴사 정산할 직원과, 퇴사일이 비었는데 출근이 끊긴 직원 (12-28 사용자). 어느 지급일을 보고 있어도 나옴 */
function leaverBox({ final, gone }) {
  if (!final.length && !gone.length) return '';
  const now = today();
  return `<section class="card"><div class="card-h"><h2>퇴사 정산</h2>${final.length ? `<span class="pill violet">확정 전 ${final.length}명</span>` : ''}${gone.length ? `<span class="pill orange">퇴사? ${gone.length}명</span>` : ''}<span class="sub">마지막 근무일까지 한 번에 정산합니다</span></div><div class="scroll-x"><table class="t"><thead><tr><th>직원</th><th>마지막 근무일</th><th>정산할 기간</th><th>지급일</th><th>지급 기한 (퇴사 뒤 14일)</th><th></th></tr></thead><tbody>
    ${final.map(x => `<tr><td><div class="stack"><b>${esc(x.name)}</b><span class="sub">${esc(x.belong || '')}</span></div></td><td>${esc(x.left_on)}</td><td>${md(x.from)} ~ ${md(x.to)}</td><td>${md(x.pay_on)}(${wd(x.pay_on)})</td><td>${md(x.due)}(${wd(x.due)})${x.due < now ? ' <span class="sub o">기한이 지났습니다</span>' : x.pay_on > x.due ? ' <span class="sub o">지급일이 기한보다 늦습니다</span>' : ''}</td><td>${x.hold ? '<span class="pill">보류</span> ' : ''}<a class="btn sm" href="${slipUrl(x)}" style="text-decoration:none">정산 보기</a></td></tr>`).join('')}
    ${gone.map(x => `<tr><td><div class="stack"><b>${esc(x.name)}</b><span class="sub">${esc(x.belong || '')}</span></div></td><td><span class="pill orange">퇴사?</span></td><td colspan="3" class="wrap">마지막 출근 ${md(x.seen)} 뒤로 평일 ${x.idle}일째 기록이 없습니다. 퇴사했으면 퇴사일을 적어 주세요.</td><td><button type="button" class="btn sm" data-left="${x.user_id}">퇴사일 적기</button></td></tr>`).join('')}
    </tbody></table></div></section>`;
}

/** 퇴사일(마지막 근무일)만 적기 */
function leaveModal(x, done) {
  const m = modal(`${x.name} 퇴사일`, `<form data-f><label class="field">마지막 근무일<input class="inp" type="date" name="left_on" value="${esc(x.seen || x.left_on || '')}"></label></form><span class="sub">${x.seen ? `출근 기록이 있는 마지막 날은 ${esc(x.seen)}입니다. ` : ''}이 날까지 일한 급여를 한 번에 정산합니다. 직원 급여 설정의 퇴사일에도 저장됩니다.</span>`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
  once(m.el.querySelector('[data-ok]'), async () => {
    const v = m.el.querySelector('[name=left_on]').value;
    if (!v) throw new Error('날짜를 골라 주세요.');
    await api(`/payroll/staff/${x.user_id}/leave`, { method: 'PUT', body: { left_on: v } });
    m.close(); toast('퇴사일을 적고 다시 계산했습니다.'); await done();
  });
}

/** 처음 열면 가장 가까운 지난 지급일이 아니라, 아직 오지 않은 첫 지급일 */
const defaultDay = r => { const own = r.next.filter(d => !d.crew_only), l = own.length ? own : r.next; return l.find(d => d.pay_on >= r.today)?.pay_on || l.at(-1)?.pay_on || r.pay_on; };

function confirmPay(list, payOn, done) {
  const w = list.filter(x => x.warn.length);
  const m = modal('급여 확정', `<div>${list.length}명, 차인지급액 합계 <b>${won(sum(list, x => x.net))}원</b>을 확정합니다. 확정하면 나중에 출퇴근이나 급여 설정이 바뀌어도 이 금액은 그대로입니다.</div>
    ${w.length ? `<div class="notice">${icon.shield}<div><b>확인할 것이 남은 직원 ${w.length}명</b>${w.map(x => `<div>${esc(x.name)}: ${esc(x.warn.join(', '))}</div>`).join('')}</div></div>` : ''}
    <label class="field">실제 지급일 (명세서에 찍힙니다)<input class="inp" type="date" name="paid_on" value="${payOn}"></label>`,
  { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>확정</button>' });
  once(m.el.querySelector('[data-ok]'), async () => {
    const body = { pay_on: payOn, paid_on: m.el.querySelector('[name=paid_on]').value, items: list.map(x => ({ user_id: x.user_id, from: x.from, to: x.to, gross: x.gross, net: x.net })) };
    const send = () => api('/payroll/confirm', { method: 'POST', body });
    await send().catch(e => {
      if (!e.fields?.zero || !confirm(`${e.message}\n\n그래도 0원으로 확정할까요?`)) throw e;
      body.zero_ok = 1;
      return send();
    });
    m.close(); toast(`${list.length}명을 확정했습니다.`); await done();
  });
}

/** 기업은행 급여이체 파일 (12-28 사용자). 넣을 사람과 합계를 보여 준 뒤 지급처마다 하나씩 받음 */
async function transferFile(list, payOn) {
  if (location.protocol === 'http:' && location.hostname !== 'localhost') return toast('계좌번호가 들어가므로 https 주소로 접속해야 받을 수 있습니다.', true);
  const done = list.filter(x => x.status === 'confirmed'), ids = done.filter(x => !x.crew).map(x => x.id), crew = done.filter(x => x.crew).map(x => x.id), draft = list.filter(x => x.status !== 'confirmed');
  const ask = (more = {}) => api('/payroll/transfer', { method: 'POST', body: { ids, crew, other, ...more } });
  let other = 0, bank = 'name', r;
  const m = modal('기업은행 급여이체 파일', '<div data-t></div>', { wide: true, footer: '<button type="button" class="btn" data-close>닫기</button>' });
  const box = m.el.querySelector('[data-t]');
  box.style.cssText = 'display:grid;gap:14px';
  const load = async () => { try { r = await ask(); draw(); } catch (e) { m.close(); toast(e.message, true); } };
  function draw() {
    const out = [...draft.map(x => ({ name: x.name, why: x.status === 'hold' ? '지급 보류' : '확정하지 않음' })), ...r.skip], differ = r.skip.some(x => x.other) || other;
    const again = r.groups.flatMap(g => g.items).filter(x => x.got);
    box.innerHTML = `${again.length ? `<div class="notice">${icon.shield}<div><b>이미 이체 파일을 받은 직원 ${again.length}명</b>이 들어 있습니다. 두 번 이체되지 않는지 확인해 주세요.</div></div>` : ''}
      ${out.length ? `<div class="notice">${icon.shield}<div><b>파일에서 빠지는 직원 ${out.length}명</b>${out.map(x => `<div>${esc(x.name)}: ${esc(x.why)}</div>`).join('')}</div></div>` : ''}
      ${differ ? `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" data-other${other ? ' checked' : ''}> 예금주가 직원 이름과 다른 사람도 넣기 (받는사람은 예금주로 적음)</label>` : ''}
      ${r.groups.map((g, i) => `<section class="card"><div class="card-h"><h2>${esc(g.payer || '지급처 없음')}</h2><span class="sub">${g.count}명 · 합계 <b>${won(g.sum)}원</b></span><button type="button" class="btn sm primary" data-get="${i}">${icon.down}내려받기</button></div>
        <div class="scroll-x" style="max-height:40vh;overflow:auto"><table class="t"><thead><tr><th>직원</th><th>입금은행</th><th>계좌 (뒤 4자리)</th><th class="r">이체금액</th><th>받는사람</th><th>정산기간</th></tr></thead><tbody>${g.items.map(x => `<tr><td><b>${esc(x.name)}</b>${x.got ? `<div class="sub o">${esc(x.got)} 받음</div>` : ''}</td><td>${esc(x.bank)}</td><td>${esc(x.account)}</td><td class="r">${won(x.amount)}</td><td>${esc(x.holder)}</td><td>${md(x.from)} ~ ${md(x.to)}</td></tr>`).join('')}</tbody></table></div></section>`).join('') || '<div class="empty">파일에 넣을 직원이 없습니다.</div>'}
      ${r.groups.length ? `<label class="field" style="max-width:260px">입금은행 칸<select class="inp sm" data-bank>${options([{ id: 'name', name: '은행 이름 (국민은행)' }, { id: 'code', name: '은행 코드 (004)' }], bank)}</select></label>
      <span class="sub">지급처마다 출금 계좌가 달라 파일을 나눕니다. 금액은 확정한 차인지급액입니다. 파일에는 계좌번호 전체가 들어 있으니 은행에 올린 뒤 지워 주세요. 서버에는 남지 않고, 누가 언제 받았는지만 이력에 남습니다.<br>은행 이름으로 올렸을 때 은행 화면에서 인식하지 못하면 은행 코드로 바꿔 받아 보세요.</span>` : ''}`;
    box.querySelector('[data-other]')?.addEventListener('change', e => { other = e.target.checked ? 1 : 0; load(); });
    box.querySelector('[data-bank]')?.addEventListener('change', e => { bank = e.target.value; });
    box.querySelectorAll('[data-get]').forEach(b => once(b, async () => {
      const g = r.groups[b.dataset.get], x = await ask({ payer: g.payer, count: g.count, sum: g.sum, bank });
      download(new Blob([Uint8Array.from(atob(x.file), c => c.charCodeAt(0))], { type: 'application/vnd.ms-excel' }), `급여이체_${g.payer}_${payOn}.xls`.replace(/[\\/:*?"<>|]/g, ' '));
      toast(`${g.payer} ${g.count}명, ${won(g.sum)}원 파일을 받았습니다.`);
      await load();
    }));
  }
  await load();
}

function sendSlips(list, done) {
  const text = '급여명세서가 올라왔습니다. ERP에 로그인해 [급여명세서]에서 확인해 주세요.\n' + new URL('#/my-payslips', location.href.split('#')[0]).href;
  const m = modal('명세서 공개', `<div>${list.map(x => esc(x.name)).join(', ')} 직원의 [급여명세서]에 명세서가 나타납니다. 본인과 대표·수석매니저만 볼 수 있습니다.</div>
    <div class="notice navy">${icon.chat}<div>카톡이나 문자는 자동으로 나가지 않습니다. 아래 안내를 복사해 단톡방에 알려 주세요. 금액은 들어 있지 않습니다.</div></div><pre class="msg">${esc(text)}</pre>`,
  { footer: '<button type="button" class="btn" data-copy>안내 복사</button><button type="button" class="btn primary" data-ok>공개</button>' });
  m.el.querySelector('[data-copy]').onclick = async () => { try { await navigator.clipboard.writeText(text); toast('복사했습니다.'); } catch { toast('안내 글을 직접 선택해 복사해 주세요.', true); } };
  once(m.el.querySelector('[data-ok]'), async () => {
    await api('/payroll/send', { method: 'POST', body: { ids: list.map(x => x.id) } });
    m.close(); toast(`${list.length}명의 명세서를 공개했습니다.`); await done();
  });
}

/** 급여대장 엑셀. 사용자 엑셀 [급여확정]의 칸 순서와 서식(맑은 고딕 9, 줄 높이 20, 너비 10, 가운데, 회계 서식) */
function ledger(list, payOn) {
  if (!list.length) return toast('내려받을 급여가 없습니다.', true);
  download(ledgerBook(list), `급여대장_${payOn}.xlsx`);
}

function ledgerBook(list) {
  const base = { sz: 9, bd: 'tttt', h: 'center' };
  const money = { ...base, f: '_-* #,##0_-;-* #,##0_-;_-* "-"_-;_-@_-' };
  const p = k => x => x.pay[k] || 0, d = k => x => x.deduct[k] || 0, c = k => x => x.company[k] || 0;
  const cols = [['지급처', x => x.employer], ['구분', kindName], ['상태', x => x.status === 'confirmed' ? '확정' : '확정 전'], ['직원명', x => x.name], ['정산기간', x => `${md(x.from)}-${md(x.to)}`], ['사원번호', x => x.emp_no], ['근무일수', x => x.work.days], ['평일 근무', x => x.work.worked],
    ['기본급', p('base'), 1], ['식대', p('meal'), 1], ['차량유지비', p('car'), 1], ['급여합계', x => p('base')(x) + p('meal')(x) + p('car')(x), 1], ['평일OT시간', x => x.qty.ot], ['토요근무', x => x.qty.sat], ['휴일근무', x => x.qty.hol + x.qty.hol_over],
    ['추가수당합계', x => EXTRA.reduce((a, k) => a + p(k)(x), 0), 1], ['지각·조퇴(분)', x => x.qty.late], ['지각·조퇴 공제', p('late'), 1], ['기타지급', p('add'), 1], ['급여액', x => x.gross, 1], ...DED.map(([k, l]) => [l, d(k), 1]), ['기타공제', d('cut'), 1], ['공제합계', x => x.off, 1], ['차인지급액', x => x.net, 1],
    ['회사_국민연금', c('pension'), 1], ['회사_건강보험', c('health'), 1], ['회사_장기요양보험', c('care'), 1], ['회사_고용보험', c('employ'), 1], ['회사_산재보험', c('accident'), 1], ['회사부담금합계', x => x.company_total, 1], ['확인할 것', x => x.status === 'confirmed' ? '' : x.warn.join(', ')]];
  const cell = (v, s) => ({ v, s });
  const rows = [cols.map(([l]) => cell(l, { ...base, b: true, bg: 'B4C6E7' })), ...list.map(x => cols.map(([, g, m]) => cell(g(x), m ? money : base))),
    cols.map(([l, g, m], i) => cell(i === 0 ? '합계' : m ? sum(list, g) : '', { ...(m ? money : base), b: true }))];
  return makeFormBook([{ name: '급여대장', widths: cols.map(([l]) => l === '확인할 것' ? 50 : l === '사원번호' ? 16 : 10), heights: Array(rows.length + 1).fill(20), merges: [], landscape: true, titles: 1, cells: [null, ...rows.map(r => [null, ...r])] }]);
}

/** 급여대장을 회계법인에 (12-28 사용자): 지급처마다 엑셀 하나씩 첨부한 메일 파일(.eml). 견적서처럼 아웃룩에서 [보내기]를 눌러야 나감.
 *  받는 주소는 거래처 관리의 세무회계 협력사에 등록한 이메일만, 내용은 확정한 급여만. 화면의 지급처·구분 거르기와 상관없이 그 지급일 전체 */
async function mailLedger(payOn) {
  const load = () => api('/payroll/ledger-mail', { query: { pay_on: payOn } });
  let [r, book] = await Promise.all([load(), api('/payroll', { query: { pay_on: payOn } })]);
  const all = [...book.items, ...book.crew], done = all.filter(x => x.status === 'confirmed'), out = all.filter(x => x.status !== 'confirmed');
  if (!done.length) return toast('이 지급일에 확정한 급여가 없습니다. 확정한 뒤 보내 주세요.', true);
  const groups = [...new Set(done.map(x => x.employer || ''))].sort((a, b) => a.localeCompare(b, 'ko')).map(payer => ({ payer: payer || '지급처 없음', list: done.filter(x => (x.employer || '') === payer),
    file: `급여대장_${payer || '지급처없음'}_${payOn}.xlsx`.replace(/[\\/:*?"<>|]/g, ' ') }));
  const day = `${Number(payOn.slice(0, 4))}년 ${Number(payOn.slice(5, 7))}월 ${Number(payOn.slice(8))}일`;
  const sent = new Set(r.logs.flatMap(l => l.slips)), again = done.filter(x => sent.has(x.id));
  const m = modal('급여대장 메일 (회계법인)', `<div style="display:grid;gap:14px">
      ${out.length ? `<div class="notice">${icon.shield}<div><b>빠지는 직원 ${out.length}명</b> <span class="sub">확정한 급여만 들어갑니다</span>${out.map(x => `<div>${esc(x.name)}: ${x.status === 'hold' ? '지급 보류' : '확정하지 않음'}</div>`).join('')}</div></div>` : ''}
      ${again.length ? `<div class="notice">${icon.clock}<div>이 지급일의 급여 ${again.length}명은 이미 메일을 만든 적이 있습니다. 아래 이력을 확인해 주세요.</div></div>` : ''}
      <div data-to-box></div>
      <div class="scroll-x"><table class="t"><thead><tr><th>첨부</th><th>지급처</th><th class="r">인원</th><th class="r">급여액</th><th class="r">공제합계</th><th class="r">차인지급액</th><th>파일</th></tr></thead><tbody>
      ${groups.map((g, i) => `<tr><td><input type="checkbox" data-g="${i}" checked aria-label="${esc(g.payer)} 첨부"></td><td><b>${esc(g.payer)}</b></td><td class="r">${g.list.length}명</td><td class="r">${won(sum(g.list, x => x.gross))}</td><td class="r">${won(sum(g.list, x => x.off))}</td><td class="r">${won(sum(g.list, x => x.net))}</td><td><button type="button" class="btn sm" data-see="${i}">${icon.down}열어 보기</button></td></tr>`).join('')}
      </tbody></table></div>
      <label class="field">제목<input class="inp" data-subject maxlength="200"></label>
      <label class="field">본문<textarea class="inp" data-text rows="10" style="height:auto"></textarea></label>
      ${signatureField}
      <span class="sub">[메일 만들기]를 누르면 급여대장이 첨부된 메일 파일이 내려받아집니다. 열면 아웃룩에 새 메일이 열리고, [보내기]를 눌러야 나갑니다. 급여대장에는 이름·사원번호·급여·공제 금액이 들어 있고 주민번호·주소·계좌번호는 없습니다. 보낸 뒤에는 내려받은 메일 파일을 지워 주세요.</span>
      ${r.logs.length ? `<div><b>이 지급일에 메일을 만든 이력</b><div class="scroll-x"><table class="t"><thead><tr><th>언제</th><th>누가</th><th>받는 곳</th><th>지급처</th></tr></thead><tbody>${r.logs.map(l => `<tr><td>${esc(l.at)}</td><td>${esc(l.by)}</td><td class="wrap">${esc(l.firm)}<div class="sub">${esc(l.to.join(', '))}</div></td><td class="wrap">${esc(Object.entries(l.payers).map(([p, c]) => `${p || '지급처 없음'} ${c}명`).join(', '))}</td></tr>`).join('')}</tbody></table></div></div>` : ''}</div>`,
  { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>메일 만들기</button>' });
  const $ = q => m.el.querySelector(q), chosen = () => [...m.el.querySelectorAll('[data-g]:checked')].map(x => groups[x.dataset.g]);
  const signed = bindSignature(m.el);

  /** 받는 곳. 등록한 곳이 없으면 여기서 바로 등록 */
  function drawTo(firmId) {
    const firm = r.firms.find(x => x.id === firmId) || r.firms[0];
    $('[data-to-box]').innerHTML = `<b>받는 사람</b> <span class="sub">거래처 관리에 등록한 세무회계 협력사의 담당자 이메일</span>
      ${!firm ? '<div class="notice" style="margin-top:6px"><div>등록한 세무회계 협력사가 없습니다. <button type="button" class="btn sm" data-new-firm>세무회계 협력사 등록</button></div></div>' : `
      ${r.firms.length > 1 ? `<div style="margin-top:6px"><select class="inp sm" data-firm-id aria-label="세무회계 협력사" style="width:auto">${options(r.firms, firm.id)}</select></div>` : `<div style="margin-top:6px">${esc(firm.name)}</div>`}
      ${firm.contacts.map(c => `<label class="ck" style="display:flex;gap:8px;margin-top:6px"><input type="checkbox" data-to value="${esc(c.email)}"${Number(c.recv_email) || firm.contacts.length === 1 ? ' checked' : ''}> ${esc([c.name, c.duty].filter(Boolean).join(' · ') || '담당자')} <span class="sub">${esc(c.email)}</span></label>`).join('')
        || '<div class="notice" style="margin-top:6px"><div>담당자 이메일이 없습니다. <button type="button" class="btn sm" data-edit-firm>거래처에 이메일 넣기</button></div></div>'}`}`;
    const reload = async () => { r = { ...await load(), logs: r.logs }; drawTo(firm?.id); };
    const on = (q, f) => $(q)?.addEventListener('click', f);
    on('[data-new-firm]', () => editPartner({ ...newPartner(), is_carrier: 1, roles: ['tax'] }, { onSaved: () => reload() }));
    on('[data-edit-firm]', async () => { try { editPartner(await api(`/transport/partners/${firm.id}`), { onSaved: reload }); } catch (e) { toast(e.message, true); } });
    $('[data-firm-id]')?.addEventListener('change', e => drawTo(Number(e.target.value)));
  }
  drawTo();

  /** 제목 앞에 첨부한 지급 회사 (12-29 사용자) */
  const title = () => `[${chosen().map(g => g.payer).join('·')}] ${day} 지급 급여대장 송부의 건`;
  const write = () => { // 고친 글은 지우지 않음
    const put = (t, next) => { if (!t.value || t.value === t.dataset.auto) t.value = next; t.dataset.auto = next; };
    put($('[data-subject]'), chosen().length ? title() : '');
    put($('[data-text]'), `안녕하세요. ${state.user.name}입니다.\n\n${day} 지급 급여대장을 첨부와 같이 보내 드립니다.\n지급 회사별로 파일을 나누었습니다.\n\n${chosen().map(g => `- ${g.payer} : ${g.list.length}명`).join('\n')}\n\n확인하시고 문의 사항이 있으시면 회신 부탁드립니다.\n감사합니다.`);
  };
  write();
  m.el.querySelectorAll('[data-g]').forEach(x => { x.onchange = write; });
  m.el.querySelectorAll('[data-see]').forEach(b => { b.onclick = () => { const g = groups[b.dataset.see]; download(ledgerBook(g.list), g.file); }; });
  once($('[data-ok]'), async () => {
    const list = chosen(), to = [...m.el.querySelectorAll('[data-to]:checked')].map(x => x.value);
    if (!to.length) return toast('받는 사람을 골라 주세요.', true);
    if (!list.length) return toast('첨부할 지급처를 골라 주세요.', true);
    const file = await eml({ to, subject: $('[data-subject]').value.trim() || title(), ...await signed($('[data-text]').value),
      files: list.map(g => ({ name: g.file, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', blob: ledgerBook(g.list) })) });
    await api('/payroll/ledger-mail', { method: 'POST', body: { pay_on: payOn, firm: Number($('[data-firm-id]')?.value) || r.firms[0].id, to, ids: list.flatMap(g => g.list.filter(x => !x.crew).map(x => x.id)), crew: list.flatMap(g => g.list.filter(x => x.crew).map(x => x.id)) } });
    download(file, `급여대장_${payOn}_메일.eml`);
    m.close(); toast('메일 파일을 내려받았습니다. 열면 아웃룩에 첨부된 새 메일이 열립니다.');
  });
}

/* ---------- 한 사람 ---------- */
const EXTRA_MODES = [['no', '1.5배 없음 (평일과 같은 단가)'], ['sat', '토요일만 1.5배'], ['yes', '토·일·휴무일 모두 1.5배']];
/** 임시직 토·휴일 근무에 1.5배를 줄 날 (12-30 사용자). 기본은 평일과 같은 단가 */
function extraCard(s, e) {
  const base = s.profile.temp_extra === 'sat' ? 'sat' : s.profile.temp_extra ? 'yes' : 'no', on = e.extra_on || [];
  const list = [...new Set([...s.result.days.filter(x => x.type !== 'day').map(x => x.date), ...on])].sort();
  return `<section class="card"><div class="card-h"><h2>임시직 토·휴일 1.5배</h2><span class="sub">이번 지급만</span></div><div class="card-b"><select class="inp sm" name="temp_extra" aria-label="임시직 토·휴일 1.5배">${options([{ id: '', name: `직원 설정대로: ${EXTRA_MODES.find(x => x[0] === base)[1]}` }, ...EXTRA_MODES.map(([id, name]) => ({ id, name })), ...(list.length ? [{ id: 'pick', name: '날짜를 골라서 1.5배' }] : [])], e.temp_extra || '')}</select>
    <div data-extra-days style="display:flex;gap:6px 14px;flex-wrap:wrap"${e.temp_extra === 'pick' ? '' : ' hidden'}>${list.map(x => `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-extra value="${x}"${on.includes(x) ? ' checked' : ''}> ${md(x)}(${wd(x)})</label>`).join('')}</div>
    <span class="sub">${s.profile.weekend_daily ? '이 직원은 주말 하루 금액이 정해져 있어 토·휴일은 그 금액으로 계산합니다. 1.5배를 주려면 [직원 급여 설정]에서 주말 하루 금액을 비워 주세요.' : list.length ? `이번 정산기간에 일한 토·휴일: ${list.map(x => `${md(x)}(${wd(x)})`).join(', ')}. 고른 뒤 [저장하고 다시 계산]을 눌러 주세요.` : '이번 정산기간에는 토·휴일 근무가 없습니다.'}</span></div></section>`;
}

async function slip(page, actions, [user, from, to, payOn]) {
  let s = await api('/payroll/slip', { query: { user_id: user, from, to, pay_on: payOn } });
  draw();

  function draw() {
    // 퇴사 정산의 지급일은 서버가 정하거나 사람이 바꾼 날
    if (s.pay_on !== payOn) { payOn = s.pay_on; window.history.replaceState(null, '', slipUrl(s)); }
    const r = s.result, e = { qty: {}, leave: [], adds: [], cuts: [], ded: {}, memo: '', ...s.edits }, done = s.status === 'confirmed';
    actions.innerHTML = `<a class="btn" href="#/payroll/run/${payOn}" style="text-decoration:none">목록</a><button type="button" class="btn" data-print>인쇄</button><button type="button" class="btn" data-pdf>${icon.down}PDF</button>${done ? `<button type="button" class="btn warn" data-release>확정 풀기</button>${s.sent_at ? '' : '<button type="button" class="btn primary" data-send>명세서 공개</button>'}` : `<button type="button" class="btn" data-hold>${s.status === 'hold' ? '보류 풀기' : '지급 보류'}</button><button type="button" class="btn primary" data-confirm${s.status === 'hold' ? ' disabled' : ''}>확정</button>`}`;
    const money = (name, v, ph) => `<input class="inp sm num" name="${name}" data-won value="${comma(v)}" placeholder="${esc(String(ph))}" inputmode="numeric">`;
    const qty = (k, label, unit = '시간') => `<label class="field">${label}<span class="unit-wrap"><input class="inp sm num" name="q_${k}" value="${e.qty[k] ?? ''}" placeholder="${n(r.auto[k])}" inputmode="decimal"><i>${unit}</i></span></label>`;
    const line = (list, x = {}) => `<div data-line="${list}" style="display:flex;gap:6px;align-items:center"><input class="inp sm" data-n value="${esc(x.name || '')}" placeholder="항목 이름" aria-label="항목 이름"><input class="inp sm num" data-a data-won inputmode="numeric" value="${comma(x.amount)}" placeholder="금액" aria-label="금액" style="max-width:120px">${list === 'adds' ? `<label class="sub" style="white-space:nowrap"><input type="checkbox" data-free${x.free ? ' checked' : ''}> 비과세</label>` : ''}<button type="button" class="btn sm" data-del aria-label="지우기">×</button></div>`;
    page.innerHTML = `
      ${s.changed.length || s.redo ? `<div class="notice">${icon.clock}<div><b>확정한 뒤 ${s.changed.length ? '출퇴근이' : '급여 설정이나 기준이'} 바뀌었습니다.</b> 확정한 금액은 그대로입니다. 다시 계산하려면 확정을 푸세요.${s.changed.map(c => `<div>${md(c.date)} ${esc(c.before)} → ${esc(c.after)}</div>`).join('')}${s.redo ? `<div>지금 기준으로 다시 계산하면 지급 ${won(s.redo.gross)} · 실지급 ${won(s.redo.net)}</div>` : ''}</div></div>` : ''}
      ${!done && r.warn.length ? `<div class="notice">${icon.shield}<div><b>확인 필요</b>${r.warn.map(w => `<div>${esc(w)}</div>`).join('')}</div></div>` : ''}
      ${s.left_on ? `<div class="notice navy">${icon.doc}<div><b>퇴사 정산 · 마지막 근무일 ${esc(s.left_on)}${s.final ? ` · 지급 기한 ${md(s.final.due)}(${wd(s.final.due)})` : ''}</b>${(r.notes || []).map(w => `<div>${esc(w)}</div>`).join('')}</div></div>` : ''}
      <div class="split"><div style="flex:1 1 420px;min-width:0;display:flex;flex-direction:column;gap:16px">
        ${done ? `<section class="card"><div class="card-b">${status(s)}<span class="sub">확정 ${esc(s.confirmed_at)}${s.sent_at ? ` · 공개 ${esc(s.sent_at)}` : ''}${s.seen_at ? ` · 직원 확인 ${esc(s.seen_at)}` : ''}</span>${e.memo ? `<div>메모: ${esc(e.memo)}</div>` : ''}<span class="sub">회사 부담금 ${won(r.company_total)}원 (직원 명세서에는 나오지 않음)</span></div></section>` : `
        <form data-f style="display:flex;flex-direction:column;gap:16px">
        ${s.final ? `<section class="card"><div class="card-h"><h2>퇴사 정산 지급일</h2></div><div class="card-b"><label class="field" style="max-width:220px">지급일<input class="inp sm" type="date" name="pay_on" value="${esc(s.pay_on)}"></label><span class="sub">비워 두면 ${md(s.final.default_on)}(${wd(s.final.default_on)})입니다. 퇴사 뒤 첫 지급일과 14일 기한 가운데 이른 날입니다. 바꾼 뒤 [저장하고 다시 계산]을 눌러 주세요.</span></div></section>` : ''}
        ${r.missing.length || e.leave.length ? `<section class="card"><div class="card-h"><h2>출근 기록이 없는 평일</h2></div><div class="card-b"><span class="sub">연차 등 급여를 주는 날이면 골라 주세요. 고르지 않은 날은 급여에서 빠집니다.</span><div style="display:flex;gap:6px 14px;flex-wrap:wrap">${[...r.missing, ...e.leave].sort().map(x => `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-leave value="${x}"${e.leave.includes(x) ? ' checked' : ''}${['annual', 'paid'].includes(s.off[x]) ? ' disabled' : ''}> ${md(x)}(${wd(x)})${s.off[x] ? ` <span class="pill green">${{ annual: '연차', half: '반차', paid: '유급휴가', unpaid: '무급휴가' }[s.off[x]]} 승인</span>` : ''}</label>`).join('')}</div></div></section>` : ''}
        ${s.profile.kind === 'business' ? extraCard(s, e) : ''}
        <section class="card"><div class="card-h"><h2>시간 고치기</h2><span class="sub">비워 두면 출퇴근으로 계산한 값(흐린 숫자)</span></div><div class="card-b"><div class="grid g3">${qty('ot', '평일 연장')}${qty('sat', '토요일')}${qty('hol', '휴일')}${qty('hol_over', '휴일 8시간 초과')}${qty('night', '야간')}${s.late_cut && s.profile.basis !== 'hour' ? qty('late', '지각·조퇴', '분') : ''}${s.profile.weekly_pay === 'pay' ? qty('weeks', '주휴', '주') : ''}</div></div></section>
        <section class="card"><div class="card-h"><h2>더하고 빼기</h2></div><div class="card-b"><b>더 줄 금액</b><div data-adds style="display:grid;gap:6px">${e.adds.map(x => line('adds', x)).join('')}</div><button type="button" class="btn sm" data-more="adds" style="align-self:flex-start">${icon.plus}항목 추가</button>
          <b>뺄 금액</b><span class="sub">법이나 노사 합의로 정한 것, 직원이 동의한 가불금 등만 뺄 수 있습니다.</span><div data-cuts style="display:grid;gap:6px">${e.cuts.map(x => line('cuts', x)).join('')}</div><button type="button" class="btn sm" data-more="cuts" style="align-self:flex-start">${icon.plus}항목 추가</button></div></section>
        <section class="card"><div class="card-h"><h2>세금·보험 직접 넣기</h2><span class="sub">비워 두면 자동 계산</span></div><div class="card-b"><div class="grid g3">${DED.map(([k, l]) => `<label class="field">${l}${money(`d_${k}`, e.ded[k], won(r.deduct.find(x => x.key === k)?.amount || 0))}</label>`).join('')}</div></div></section>
        <section class="card"><div class="card-b"><label class="field">메모 (직원에게 보이지 않음)<textarea class="inp" name="memo" maxlength="500">${esc(e.memo)}</textarea></label><button class="btn primary">저장하고 다시 계산</button></div></section></form>`}
      </div><div style="flex:1 1 600px;min-width:0" data-paper>${slipHtml(s.slip, { draft: !done })}</div></div>
      <section class="card" data-days></section>`;
    const $ = q => page.querySelector(q), A = q => actions.querySelector(q);
    A('[data-print]').onclick = () => printSlip(s.slip);
    once(A('[data-pdf]'), async () => download(await slipPdf(page), `${slipName(s.slip)}${done ? '' : '_확정전'}.pdf`));
    const reload = async () => { s = await api('/payroll/slip', { query: { user_id: user, from, to, pay_on: payOn } }); draw(); };
    let dirty = false;
    const days = $('[data-days]');
    showDays();
    if (done) {
      A('[data-send]')?.addEventListener('click', () => sendSlips([s], reload));
      once(A('[data-release]'), async () => {
        if (!confirm(`${s.name} 직원의 확정을 풀까요?${s.sent_at ? '\n이미 공개한 명세서는 직원 화면에서 사라지고, 다시 확정해 공개해야 합니다.' : ''}`)) return;
        await api(`/payroll/${s.id}/release`, { method: 'POST' }); toast('확정을 풀었습니다.'); await reload();
      });
      return;
    }
    const form = $('[data-f]');
    moneyFields(form, '[data-won]');
    const read = () => {
      const v = formData(form), lines = k => [...form.querySelectorAll(`[data-line=${k}]`)].map(x => ({ name: x.querySelector('[data-n]').value, amount: x.querySelector('[data-a]').value, free: x.querySelector('[data-free]')?.checked }));
      return { qty: Object.fromEntries(Object.entries(v).filter(([k]) => k.startsWith('q_')).map(([k, x]) => [k.slice(2), x])), ded: Object.fromEntries(DED.map(([k]) => [k, v[`d_${k}`]])), leave: [...form.querySelectorAll('[data-leave]:checked')].map(x => x.value), adds: lines('adds'), cuts: lines('cuts'), temp_extra: v.temp_extra, extra_on: [...form.querySelectorAll('[data-extra]:checked')].map(x => x.value), pay_on: v.pay_on, memo: v.memo };
    };
    const save = async hold => { s = await api('/payroll/slip', { method: 'PUT', body: { user_id: user, from, to, pay_on: payOn, edits: read(), hold } }); draw(); };
    form.addEventListener('input', () => { dirty = true; });
    form.temp_extra?.addEventListener('change', () => { form.querySelector('[data-extra-days]').hidden = form.temp_extra.value !== 'pick'; });
    form.onsubmit = async ev => { ev.preventDefault(); if (days.querySelector('form')) return toast('일자별 현황에서 고치던 것을 먼저 저장하거나 취소해 주세요.', true); try { await save(s.status === 'hold'); toast('저장하고 다시 계산했습니다.'); } catch (err) { toast(err.message, true); } };
    form.querySelectorAll('[data-more]').forEach(b => { b.onclick = () => { form.querySelector(`[data-${b.dataset.more}]`).insertAdjacentHTML('beforeend', line(b.dataset.more)); }; });
    form.addEventListener('click', ev => { if (ev.target.closest('[data-del]')) { ev.target.closest('[data-line]').remove(); dirty = true; } });
    once(A('[data-hold]'), async () => { if (days.querySelector('form')) return toast('일자별 현황에서 고치던 것을 먼저 저장하거나 취소해 주세요.', true); await save(s.status !== 'hold'); toast(s.status === 'hold' ? '보류했습니다. 다음 지급일에 다시 나타납니다.' : '보류를 풀었습니다.'); });
    A('[data-confirm]').onclick = () => dirty || days.querySelector('form') ? toast('고친 값을 먼저 저장해 주세요.', true) : confirmPay([{ ...s, gross: r.gross, net: r.net, warn: r.warn }], payOn, reload);

    /** 보기와 고치기가 같은 표 (12-28 사용자) */
    function showDays(edit = false) {
      const hand = Object.keys(e.qty).some(k => ['ot', 'sat', 'hol', 'hol_over', 'night'].includes(k));
      const shape = list => list.map(x => ({ ...x, work: x.work + x.ot, off: x.sat || x.hol, auto: x.type === 'day' ? x.ot : x.sat || x.hol, dayOff: x.type !== 'day', tail: x.why ? `<span class="sub o">${esc(x.why)}</span>` : '' }));
      const send = more => api('/payroll/days', { method: 'PUT', body: { user_id: user, from, to, pay_on: payOn, ...more } });
      days.innerHTML = `<div class="card-h"><h2>일자별 현황${edit ? ' 고치기' : ''}</h2><span class="sub">${s.result.days.length}일</span>${done ? '<span class="sub">고치려면 확정을 먼저 푸세요</span>' : edit ? '' : '<button type="button" class="btn sm" data-edit>출퇴근·연장 고치기</button>'}</div>
        ${hand && !done ? '<div class="card-b"><span class="sub o">[시간 고치기]에 직접 적은 시간이 있습니다. 급여는 일자별 현황이 아니라 그 시간으로 계산합니다.</span></div>' : ''}<div data-table></div>${edit ? '' : `<div class="card-b"><span class="sub">${WORK_NOTE}</span></div>`}`;
      dayTable(days.querySelector('[data-table]'), {
        edit, from, to, holidays: s.holidays, rows: () => shape(s.result.days),
        ask: { name: s.name, stop: () => done ? '확정한 급여입니다. 확정을 먼저 풀어야 승인하거나 반려할 수 있습니다.' : dirty ? '위에서 고친 값을 먼저 저장해 주세요.' : '' },
        fresh: edit ? async () => { s = await api('/payroll/slip', { query: { user_id: user, from, to, pay_on: payOn } }); } : reload,
        cancel: stale => stale && !dirty ? draw() : showDays(),
        preview: async items => shape((await send({ items, preview: 1 })).result.days),
        save: async body => {
          if (dirty) throw new Error('위에서 고친 값을 먼저 저장해 주세요.');
          s = await send(body); draw(); toast(`${body.items.length}일을 저장하고 다시 계산했습니다.`);
        },
      });
      days.querySelector('[data-edit]')?.addEventListener('click', () => dirty ? toast('위에서 고친 값을 먼저 저장해 주세요.', true) : showDays(true));
    }
  }
}

/* ---------- 직원 급여 설정 ---------- */
/** 시급·일급(8시간)·기본급·연봉. 직접 적은 값이 없으면 계산 기준 금액에서 구함. 서버의 Calc::hourly 와 같은 식
 *  일급·시급 직원은 일급과 시급만 (12-23 사용자). 한 달이나 한 해 금액으로 어림하지 않음 */
function figures(p, set) {
  const v = k => Number(p[k]) || 0;
  const hourly = v('hourly') || Math.round(p.basis === 'day' ? v('daily') / 8 : p.basis === 'month' ? (v('base') + (set.ordinary_all ? v('meal') + v('car') : 0)) / set.month_hours : 0);
  const total = p.basis === 'month' ? v('base') + v('meal') + v('car') : 0;
  return { hourly, daily: p.basis === 'day' ? v('daily') : hourly * 8, total, annual: total && (v('annual') || total * 12) };
}
const NEW = '\u0001'; // 지급처 고르기의 '새로 적기'
let only = ''; // 직원 목록에서 보고 있는 구분
async function staff(box, actions) {
  const r = await api('/payroll/staff');
  const now = today(), rule = k => r.rules.find(x => x.key === k);
  const at = u => u.profiles.find(p => p.effective_on <= now) || u.profiles.at(-1);
  const pay = p => p.basis === 'month' ? `월 ${won(p.base)}` : p.basis === 'day' ? `일급 ${won(p.daily)}` : `시급 ${won(p.hourly)}`;
  /** 같은 지급처에서 사원번호가 같은 다른 직원 */
  const same = (u, p) => r.items.some(x => x.id !== u.id && at(x)?.data.emp_no === p.emp_no && at(x).data.employer === p.employer);
  /** 예금주가 직원 이름과 다른지 (띄어쓰기·대소문자는 보지 않음) */
  const other = (name, holder) => { const k = x => String(x || '').replace(/\s/g, '').toLowerCase(); return !!holder && k(holder) !== k(name); };
  /** 직원 구분 (12-28 사용자): 고른 것. 고르지 않았어도 급여 설정이 있으면 우리 직원, 둘 다 없으면 미정 */
  const kind = u => u.group?.kind || (u.profiles.length ? 'own' : 'none');
  const LABEL = { ...r.kinds, none: '미정' }, PILL = { own: 'navy', outsource: 'green', labor: '', none: 'orange' };
  const none = r.items.filter(u => u.active && kind(u) === 'own' && !u.profiles.length);
  const count = k => r.items.filter(u => kind(u) === k).length;
  if (only && !count(only)) only = '';
  const firmName = g => g.firm || '지운 도급사';
  const toKind = u => { if (u.group.kind === 'labor') goPerson('#/labor/weeks', u.work_name); else goPerson(`#/outsource/rates/${u.group.firm_id}`, u.work_name); };
  /** 급여를 여기서 계산하지 않는 직원의 줄 */
  const awayText = u => {
    if (kind(u) === 'none') return '<span class="sub o">구분을 고르지 않았습니다. 눌러서 골라 주세요.</span>';
    if (kind(u) === 'labor') return '<span class="sub">임시직 관리에서 계산합니다. 누르면 그 메뉴로 갑니다.</span>';
    const t = u.tables.find(x => x.firm_id === u.group.firm_id);
    return `<span class="sub">도급 관리에서 계산합니다. 누르면 ${esc(firmName(u.group))} 단가테이블로 갑니다.</span>${t ? t.left_on ? `<div class="sub o">단가테이블에 퇴사일 ${esc(t.left_on)}</div>` : '' : '<div class="sub o">이 달 단가테이블에 없어 도급비에서 빠집니다.</div>'}`;
  };
  const kindCell = u => `<td data-stop><button type="button" class="pill ${PILL[kind(u)]}" data-kind="${u.id}" style="border:0;cursor:pointer" title="구분 바꾸기">${esc(kind(u) === 'outsource' ? `도급사 (${firmName(u.group)})` : LABEL[kind(u)])}</button>${u.next ? `<div class="sub o">${esc(u.next.from_on)}부터 ${esc(LABEL[u.next.kind])}</div>` : ''}${u.guess ? `<div class="sub">제안: ${esc(LABEL[u.guess.kind])} · ${esc(u.guess.why)}</div>` : ''}</td>`;
  actions.innerHTML = '<button type="button" class="btn" data-payers>지급처 목록</button>';
  actions.querySelector('[data-payers]').onclick = payersModal;
  box.innerHTML = `<div class="notice navy">${icon.shield}<div>목록에 없는 직원은 [직원 등록]에서 먼저 등록해 주세요. 주민등록번호, 주소, 계좌번호는 암호화해 저장하고, 급여 권한이 있는 사람만 봅니다. 명세서와 급여대장에는 나오지 않고, 계좌번호는 급여이체 파일에만 들어갑니다.<br>지급처(급여가 나가는 회사)는 급여 관리와 본인 급여명세서에만 나옵니다. 직원 등록과 근태 관리에는 소속만 보입니다.<br>직원 구분을 도급사나 외국인 임시직으로 고르면 급여에서 빠지고 도급 관리나 임시직 관리에서만 계산합니다. 구분은 언제든 바꿀 수 있습니다.<br>근무일수는 다음 지급일의 정산기간에 근태 관리에서 출근한 날을 센 것입니다. 토·휴일에 나온 날도 들어갑니다.</div></div>
    <section class="card"><div class="card-h"><h2>직원 ${r.items.length}명</h2>${none.length ? `<span class="pill orange">급여 설정 전 ${none.length}명</span>` : ''}<button type="button" class="btn sm" data-kinds disabled>고른 직원 구분 정하기</button><button type="button" class="btn sm" data-rule disabled>고른 직원 정산기간·지급일·지급처 바꾸기</button></div>
    <div class="card-b" style="padding:12px 20px"><div class="seg" role="group" aria-label="직원 구분" style="display:inline-flex;width:auto;flex-wrap:wrap">${['', 'own', 'outsource', 'labor', 'none'].map(k => `<button type="button" data-only="${k}" aria-pressed="${only === k}">${k ? LABEL[k] : '전체'} ${k ? count(k) : r.items.length}</button>`).join('')}</div></div>
    <div class="scroll-x"><table class="t pr-list"><thead><tr><th><input type="checkbox" data-all aria-label="모두 고르기"></th><th>직원</th><th>직원 구분</th><th>사원번호</th><th>지급처</th><th>급여 구분</th><th>정산기간</th><th>지급일</th><th class="r">근무일수</th><th class="r">급여 (계산 기준)</th><th class="r">식대</th><th class="r">차량유지비</th><th class="r">합계</th><th class="r">시급</th><th class="r">일급</th><th class="r">연봉</th><th>입사일</th><th>주민번호</th><th>주소</th><th>급여 계좌</th><th>적용 시작</th></tr></thead><tbody>
    ${r.items.filter(u => !only || kind(u) === only).map(u => { const a = at(u), p = kind(u) === 'own' ? a?.data : null, w = u.work, no = '<span class="sub o">없음</span>'; return `<tr class="click" data-u="${u.id}"><td data-stop><input type="checkbox" data-pick aria-label="${esc(u.name)} 고르기"></td><td><div class="stack"><b>${esc(u.name)}</b><span class="sub">${esc([u.belong, u.role_label].filter(Boolean).join(' · '))}${u.no_login ? ' · 가입 전' : ''}${u.active ? '' : u.no_login ? ' · 퇴사' : ' · 로그인 중지'}</span></div></td>${kindCell(u)}${p ? `<td>${p.emp_no ? `${esc(p.emp_no)}${same(u, p) ? '<div class="sub o">번호 겹침</div>' : ''}` : no}</td><td>${esc(p.employer)}</td><td>${KINDS[p.kind]}</td><td>${esc(rule(p.rule)?.name || '—')}</td><td>${payText(rule(p.rule), p.pay)}</td>
      <td class="r">${w ? `<div class="stack" style="align-items:flex-end"><b>${n(w.days)}일</b><span class="sub">${md(w.from)} ~ ${md(w.to)}</span></div>` : '—'}</td><td class="r">${pay(p)}</td><td class="r">${won(p.meal)}</td><td class="r">${won(p.car)}</td><td class="r">${p.basis === 'month' ? `<b>${won(p.base + p.meal + p.car)}</b>` : w ? `<div class="stack" style="align-items:flex-end"><b>${won(w.sum)}</b><span class="sub">일한 만큼</span></div>` : '—'}</td>${(() => { const x = figures(p, r.set); return `<td class="r">${won(x.hourly)}</td><td class="r">${won(x.daily)}</td><td class="r">${p.basis === 'month' ? won(x.annual) : '—'}</td>`; })()}
      <td>${esc(p.hired_on || '—')}${p.left_on ? `<div class="sub o">퇴사 ${esc(p.left_on)}</div>` : ''}</td><td>${u.private.rrn ? esc(u.private.rrn) : no}</td><td title="${esc(u.private.address || '')}"><div style="max-width:220px;overflow:hidden;text-overflow:ellipsis">${u.private.address ? esc(u.private.address) : no}</div></td><td>${u.private.account ? `<div class="stack"><span>${esc(u.private.bank || '')} ${esc(u.private.account)}</span>${other(u.name, u.private.holder) ? `<span class="sub o">예금주 ${esc(u.private.holder)}</span>` : ''}</div>` : no}</td><td>${esc(a.effective_on)}</td>` : `<td colspan="18">${kind(u) === 'own' ? '<span class="sub">급여 설정 전. 눌러서 넣어 주세요.</span>' : awayText(u)}</td>`}</tr>`; }).join('')}</tbody></table></div></section>`;
  const again = () => staff(box, actions);
  const btn = box.querySelector('[data-rule]');
  /** 정산기간·지급일은 급여 설정이 있는 우리 직원만 골랐을 때 */
  function ready() { const list = picked().map(id => r.items.find(u => u.id === id)); box.querySelector('[data-kinds]').disabled = !list.length; btn.disabled = !list.length || list.some(u => kind(u) !== 'own' || !u.profiles.length); btn.title = list.length && btn.disabled ? '급여 설정이 있는 우리 직원만 골라 주세요.' : ''; }
  const open = u => kind(u) === 'none' ? kindModal([u]) : kind(u) === 'own' ? edit(u) : toKind(u);
  const picked = () => [...box.querySelectorAll('[data-u]')].filter(t => t.querySelector('[data-pick]').checked).map(t => Number(t.dataset.u));
  box.querySelectorAll('[data-u]').forEach(tr => { tr.onclick = e => { if (!e.target.closest('[data-stop]')) open(r.items.find(u => u.id === Number(tr.dataset.u))); }; tr.querySelector('[data-pick]').onchange = ready; });
  box.querySelector('[data-all]').onchange = e => { box.querySelectorAll('[data-pick]:not(:disabled)').forEach(c => { c.checked = e.target.checked; }); ready(); };
  box.querySelectorAll('[data-only]').forEach(b => { b.onclick = () => { only = b.dataset.only; again(); }; });
  box.querySelectorAll('[data-kind]').forEach(b => { b.onclick = () => kindModal([r.items.find(u => u.id === Number(b.dataset.kind))]); });
  box.querySelector('[data-kinds]').onclick = () => kindModal(picked().map(id => r.items.find(u => u.id === id)));
  btn.onclick = () => {
    const ids = picked();
    const types = [...new Set(ids.map(id => rule(at(r.items.find(u => u.id === id)).data.rule)?.type))];
    const m = modal(`직원 ${ids.length}명의 급여 설정 바꾸기`, `<form data-f class="grid g2"><label class="field">정산기간<select class="inp" name="rule">${options(r.rules.map(x => ({ id: x.key, name: x.name })), '', { empty: '그대로' })}</select></label><label class="field">지급일<select class="inp" name="pay"></select></label><label class="field">지급처<select class="inp" name="employer">${nameOptions(r.payers, '', '그대로')}</select></label><label class="field">적용 시작일<input class="inp" type="date" name="effective_on" value="${now}"></label></form><span class="sub">급여액 등 다른 설정은 그대로입니다. 적용 시작일이 들어 있는 정산기간부터 바뀝니다. 새 기간이 지난 급여와 겹치면 확정할 때 막습니다.</span>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>바꾸기</button>' });
    const g = m.el.querySelector('form');
    // 매월과 매주 직원을 섞어 골랐으면 정산기간을 고른 뒤에 지급일을 고름
    const fill = () => { const type = g.rule.value ? rule(g.rule.value).type : types.length === 1 ? types[0] : null; g.pay.innerHTML = options(type ? payDays(type) : [], '', { empty: '그대로' }); g.pay.disabled = !type; };
    g.rule.onchange = fill; fill();
    once(m.el.querySelector('[data-ok]'), async () => { await api('/payroll/staff', { method: 'PUT', body: { ids, ...formData(m.el.querySelector('form')) } }); m.close(); toast('바꾸었습니다.'); await again(); });
  };

  /** 직원 구분 고르기 (12-28 사용자). 한 명이면 저장하고 그 메뉴로 넘어감 */
  function kindModal(list) {
    const one = list.length === 1 ? list[0] : null;
    const same = f => { const v = [...new Set(list.map(f))]; return v.length === 1 ? v[0] : null; };
    const first = same(u => u.group?.kind || u.guess?.kind || (u.profiles.length ? 'own' : '')) || '', firm = same(u => (u.group?.kind === 'outsource' ? u.group : u.guess)?.firm_id || '') || '';
    const firms = r.firms.filter(x => x.active || x.id === firm);
    // 이미 다른 곳에서 계산하던 사람은 언제부터 바꿀지 골라야 겹치지 않음
    const moving = list.some(u => u.group || u.profiles.length || u.tables.some(t => !t.left_on));
    const m = modal(one ? `${one.name} 직원 구분` : `직원 ${list.length}명의 구분 정하기`, `<form data-f style="display:grid;gap:14px">
      ${one?.guess ? `<span class="sub">제안: ${esc(LABEL[one.guess.kind])} (${esc(one.guess.why)}). 맞는지 확인하고 저장해 주세요.</span>` : ''}
      <div style="display:grid;gap:10px" role="radiogroup" aria-label="직원 구분">${[['own', '급여 관리에서 급여를 계산합니다.'], ['outsource', '도급 관리에서 단가테이블로 도급비를 계산합니다.'], ['labor', '임시직 관리에서 센터별 단가로 주급을 계산합니다.']].map(([k, t]) => `<label style="display:flex;gap:10px;align-items:flex-start"><input type="radio" name="kind" value="${k}"${first === k ? ' checked' : ''} style="margin-top:3px"><span><b>${esc(LABEL[k])}</b><br><span class="sub">${t}</span></span></label>`).join('')}</div>
      <div class="grid g2" data-firm><label class="field">도급사<select class="inp" name="firm_id">${options(firms, firm, { empty: '골라 주세요' })}</select></label><label class="field" data-ym>도급비를 계산할 첫 달<input class="inp" type="month" name="ym" value="${now.slice(0, 7)}"></label></div>
      <span class="sub" data-firm>단가테이블에 없는 사람은 피커, 공통 단가로 바로 넣습니다. 이미 있으면 그대로 둡니다.${firms.length ? '' : ' <b class="o">도급사가 없습니다. 도급 관리에서 먼저 등록해 주세요.</b>'}</span>
      <div class="grid g2"><label class="field">적용<select class="inp" name="when">${options([{ id: 'all', name: '처음부터' }, { id: 'date', name: '고른 날부터' }], moving ? 'date' : 'all')}</select></label><label class="field" data-date>바꾸는 날<input class="inp" type="date" name="from_on" value="${now.slice(0, 8)}01"></label></div>
      <span class="sub" data-past>단가를 넣은 달부터 지난 출근도 임시직으로 세어 주급에 나옵니다. 지난 주를 이미 따로 지급했으면 [고른 날부터]로 정해 주세요.</span>
      <span class="sub" data-date>이 날 전은 지금까지의 구분으로, 이 날부터 새 구분으로 계산합니다. 다른 도급사 단가테이블에 있으면 전날을 퇴사일로 넣습니다. 확정한 금액은 바뀌지 않습니다.</span></form>`,
    { footer: `<button type="button" class="btn" data-close>취소</button>${one ? '<button type="button" class="btn" data-ok="stay">저장</button><button type="button" class="btn primary" data-ok="go">저장하고 그 메뉴로 가기</button>' : '<button type="button" class="btn primary" data-ok="stay">저장</button>'}` });
    const g = m.el.querySelector('form');
    const show = () => { const k = g.kind.value, dated = g.when.value === 'date'; g.querySelectorAll('[data-firm]').forEach(x => { x.hidden = k !== 'outsource'; }); g.querySelectorAll('[data-date]').forEach(x => { x.hidden = !dated; }); g.querySelector('[data-ym]').hidden = dated; g.querySelector('[data-past]').hidden = dated || k !== 'labor'; };
    g.onsubmit = e => e.preventDefault();
    g.onchange = show; show();
    m.el.querySelectorAll('[data-ok]').forEach(b => once(b, async () => {
      if (!g.kind.value) throw new Error('구분을 골라 주세요.');
      if (g.when.value === 'date' && !g.from_on.value) throw new Error('바꾸는 날을 골라 주세요.');
      const res = await api('/payroll/groups', { method: 'PUT', body: { ids: list.map(u => u.id), kind: g.kind.value, firm_id: g.kind.value === 'outsource' ? g.firm_id.value : null, from_on: g.when.value === 'date' ? g.from_on.value : null, ym: g.ym.value } });
      m.close();
      toast(['저장했습니다.', ...(res.notes.length > 2 ? [`단가테이블을 함께 고친 직원 ${res.notes.length}건`] : res.notes)].join(' '));
      if (b.dataset.ok === 'stay') return again();
      if (g.kind.value === 'own') { await again(); return void box.querySelector(`[data-u="${one.id}"]`)?.click(); }
      toKind({ ...one, group: { kind: g.kind.value, firm_id: g.firm_id.value } });
    }));
  }

  function payersModal() {
    const used = new Set(r.items.flatMap(x => x.profiles.map(y => y.data.employer)));
    const m = modal('지급처 목록', `<p class="sub" style="margin:0">급여가 나가는 회사입니다. 한 줄에 하나씩 적으세요. 이 목록은 급여 권한이 있는 사람만 봅니다.${used.size ? ` 급여 설정에 쓰고 있는 이름(${[...used].map(esc).join(', ')})은 지워도 다시 나옵니다.` : ''}</p>
      <textarea class="inp" rows="8" data-names aria-label="지급처 목록">${esc(r.payers.join('\n'))}</textarea>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    once(m.el.querySelector('[data-ok]'), async () => { await api('/payroll/payers', { method: 'PUT', body: { items: m.el.querySelector('[data-names]').value.split('\n') } }); m.close(); toast('저장했습니다.'); await again(); });
  }

  async function edit(u) {
    let own;
    try { own = await api(`/payroll/staff/${u.id}/private`); } catch (e) { return toast(e.message, true); }
    const plainHttp = location.protocol === 'http:' && location.hostname !== 'localhost'; // 암호화되지 않은 주소로는 번호를 보내지 않음
    const a = at(u), p = a?.data || { employer: u.payer || '', emp_no: u.emp_no, hired_on: u.hired_on, kind: 'regular', rule: r.rules[0].key, basis: 'month', week_hours: 40, family: 1, children: 0, tax_rate: 100, ins: { pension: 1, health: 1, employ: 1 }, weekly_pay: 'included' };
    const inp = (k, label, more = '') => `<label class="field"${more}>${label}<input class="inp num" name="${k}" value="${p[k] || ''}" inputmode="numeric"></label>`;
    const sel = (k, label, list) => `<label class="field">${label}<select class="inp" name="${k}">${options(list.map(([id, name]) => ({ id, name })), p[k])}</select></label>`;
    const m = modal(`${u.name} 급여 설정`, `<form data-f style="display:grid;gap:16px">
      <div class="grid g3"><label class="field">적용 시작일<input class="inp" type="date" name="effective_on" value="${a ? now.slice(0, 8) + '01' : now.slice(0, 5) + '01-01'}"></label><label class="field">지급처 (급여가 나가는 회사)<select class="inp" name="employer">${nameOptions(r.payers, p.employer, '골라 주세요')}<option value="${NEW}">+ 새 지급처 적기</option></select><input class="inp" data-new-payer maxlength="60" placeholder="새 지급처 이름" aria-label="새 지급처 이름" style="display:none"></label><label class="field">사원번호 (경리나라와 같게)<input class="inp" name="emp_no" value="${esc(p.emp_no || '')}"></label></div>
      <div style="display:grid;gap:10px;border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:14px 0"><b>신고용 개인정보</b>
        <div class="grid g3"><label class="field">주민등록번호 (외국인등록번호)<span style="display:flex;gap:6px"><input class="inp" name="rrn" inputmode="numeric" autocomplete="off" maxlength="14" placeholder="${esc(own.rrn || '000000-0000000')}"${plainHttp ? ' disabled' : ''}>${own.rrn && !plainHttp ? '<button type="button" class="btn" data-reveal>전체 보기</button>' : ''}</span></label>
          <label class="field" style="grid-column:span 2">주소<span style="display:flex;gap:6px"><input class="inp" name="address" autocomplete="off" maxlength="255" value="${esc(own.address || '')}"><button type="button" class="btn" data-find>주소 검색</button></span></label></div>
        <span class="sub">${plainHttp ? '주민등록번호는 https 주소로 접속해야 넣고 볼 수 있습니다.' : `원천세와 4대보험 신고에만 쓰세요. ${own.rrn ? '번호는 비워 두면 그대로이고, 새로 적으면 바뀝니다. 전체를 보면 이력에 남습니다.' : '저장하면 뒷자리는 가려집니다.'}`}</span>
        ${own.rrn ? '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="rrn_delete"> 저장된 주민등록번호 지우기</label>' : ''}</div>
      <div style="display:grid;gap:10px;border-bottom:1px solid var(--line);padding-bottom:14px"><b>급여 받을 계좌</b>
        <div class="grid g3"><label class="field">은행<select class="inp" name="bank"${plainHttp ? ' disabled' : ''}>${nameOptions(r.banks, own.bank, '골라 주세요')}</select></label>
          <label class="field">계좌번호<span style="display:flex;gap:6px"><input class="inp" name="account" inputmode="numeric" autocomplete="off" maxlength="24" placeholder="${esc(own.account || '숫자와 - 만')}"${plainHttp ? ' disabled' : ''}>${own.account && !plainHttp ? '<button type="button" class="btn" data-reveal-account>전체 보기</button>' : ''}</span></label>
          <label class="field">예금주<input class="inp" name="holder" autocomplete="off" maxlength="50" value="${esc(own.holder || u.name)}"${plainHttp ? ' disabled' : ''}></label></div>
        <span class="sub o" data-other hidden>예금주가 직원 이름과 다릅니다. 맞는지 확인해 주세요.</span>
        <span class="sub">${plainHttp ? '계좌번호는 https 주소로 접속해야 넣고 볼 수 있습니다.' : own.account ? '계좌번호는 비워 두면 그대로이고, 새로 적으면 바뀝니다. 전체를 보면 이력에 남습니다.' : '저장하면 뒤 4자리만 보입니다.'}</span>
        ${own.account ? '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="account_delete"> 저장된 계좌 지우기</label>' : ''}</div>
      <div class="grid g3">${sel('kind', '구분', Object.entries(KINDS))}${sel('basis', '급여 형태 (계산 기준)', [['month', '월급'], ['day', '일급'], ['hour', '시급']])}</div>
      <div class="grid g3">${sel('rule', '정산기간', r.rules.map(x => [x.key, x.name]))}<label class="field">지급일<select class="inp" name="pay"></select></label></div>
      <div style="display:grid;gap:10px;border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:14px 0">
        ${(() => { const box = (k, l) => `<label class="field" data-m="${k}"${['base', 'annual'].includes(k) ? ' data-month' : ''}><span>${l} <span class="pill navy" style="padding:0 7px;line-height:1.3" data-main hidden>계산 기준</span></span><input class="inp num" name="${k}" inputmode="numeric"></label>`; return `<div class="grid pr-pay">${box('base', '기본급 (월)')}${inp('meal', '식대 (월)')}${inp('car', '차량유지비 (월)')}<label class="field" data-month>급여 합계<output class="inp num" data-total style="display:flex;align-items:center;justify-content:flex-end;background:var(--th);font-weight:700"></output></label></div>
        <div class="grid g3">${box('hourly', '시급')}${box('daily', '일급 (8시간)')}${box('annual', '연봉')}</div>`; })()}
        <span class="sub" data-how></span><span class="sub">엑셀에서 복사한 금액을 그대로 붙여넣을 수 있습니다. <span data-month>기본급·식대·차량유지비 세 칸을 함께 복사했으면 기본급 칸에 붙여넣으세요.</span></span></div>
      <div class="grid g3">${inp('weekend_daily', '주말 하루 금액 (정한 직원만)')}<label class="field" data-temp>토·일·휴무일 근무<select class="inp" name="temp_extra">${options([{ id: 0, name: '1.5배 없음 (평일과 같은 단가)' }, { id: 'sat', name: '토요일만 1.5배' }, { id: 1, name: '모두 1.5배' }], p.temp_extra === 'sat' ? 'sat' : p.temp_extra ? 1 : 0)}</select><span class="sub">주말 하루 금액을 적었으면 그 금액이 먼저입니다.</span></label></div>
      <div class="grid g3"><label class="field">입사일<input class="inp" type="date" name="hired_on" value="${esc(p.hired_on || '')}"></label><label class="field">퇴사일<input class="inp" type="date" name="left_on" value="${esc(p.left_on || '')}"></label></div>
      <div class="grid g3" data-hourly>${sel('weekly_pay', '주휴수당', [['included', '일급·시급에 포함'], ['pay', '따로 지급']])}<label class="field">1주 정한 근로시간<input class="inp num" name="week_hours" value="${p.week_hours}"></label></div>
      <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="full"${p.full ? ' checked' : ''}> 출퇴근을 찍지 않는 직원 (평일을 모두 출근한 것으로 계산)</label>
      <div data-reg style="display:grid;gap:12px;border-top:1px solid var(--line);padding-top:14px"><b>세금과 4대보험</b>
        <div class="grid g3"><label class="field">공제대상 가족 (본인 포함)<input class="inp num" name="family" value="${p.family}"></label><label class="field">그 가운데 8~20세 자녀<input class="inp num" name="children" value="${p.children}"></label>${sel('tax_rate', '간이세액 비율', [[100, '100%'], [80, '80%'], [120, '120%']])}</div>
        <div style="display:flex;gap:16px;flex-wrap:wrap">${[['pension', '국민연금'], ['health', '건강·장기요양'], ['employ', '고용보험']].map(([k, l]) => `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" name="ins_${k}"${p.ins[k] ? ' checked' : ''}> ${l}</label>`).join('')}</div>
        <div class="grid g2">${inp('pension_base', '국민연금 기준소득월액 (고지된 금액)')}${inp('health_base', '건강보험 보수월액 (고지된 금액)')}</div><span class="sub">비워 두면 이번 급여의 과세 금액으로 계산합니다. 공단 고지서와 맞추려면 고지된 금액을 넣어 주세요.</span></div>
      <span class="sub">급여가 바뀌면 적용 시작일을 바꿔 저장하세요. 이전 급여는 그대로 남습니다.${u.profiles.length > 1 ? ` 지난 설정: ${u.profiles.map(x => x.effective_on).join(', ')}` : ''}</span></form>`,
    { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const f = m.el.querySelector('form'), fresh = m.el.querySelector('[data-new-payer]');
    f.employer.onchange = () => { const on = f.employer.value === NEW; fresh.style.display = on ? '' : 'none'; if (on) fresh.focus(); };
    // 시급·월급·연봉: 하나를 적으면 나머지를 채움. 채운 칸(auto)은 저장하지 않아 다음에도 계산 기준에서 다시 구함
    const MAIN = { month: 'base', day: 'daily', hour: 'hourly' };
    const WON = ['base', 'meal', 'car', 'hourly', 'daily', 'annual', 'weekend_daily', 'pension_base', 'health_base'];
    moneyFields(f, WON.map(k => `[name=${k}]`).join(), ['base', 'meal', 'car']);
    const val = k => Number(parseWon(f[k].value)) || 0;
    const auto = new Set(['hourly', 'daily', 'base', 'annual'].filter(k => !p[k])), typed = new Set();
    const FOUR = ['hourly', 'daily', 'base', 'annual'];
    let last = p.basis, kept = {}, touched = false; // 급여 형태마다 마지막 모습. 금액을 고치지 않고 형태만 바꿨다 되돌리면 그대로 돌아옴
    for (const k of WON) f[k].value = p[k] ? won(p[k]) : '';
    const put = (x, v) => { f[x].value = v > 0 ? won(Math.round(v)) : ''; };
    const sync = e => {
      const b = f.basis.value, main = MAIN[b], k = e?.target?.name;
      if (WON.includes(k) && f[k].value.trim() && parseWon(f[k].value) == null) return; // 아직 다 적지 않음 (예: '원'을 치는 중)
      if (['hourly', 'daily', 'base', 'annual'].includes(k)) {
        if (val(k)) { typed.add(k); auto.delete(k); } else { typed.delete(k); auto.add(k); }
        if (k !== 'annual' && !typed.has('annual')) auto.add('annual');
        // 일급 직원이 아니면 일급은 시급 × 8. 적으면 시급을 바꿈
        if (k === 'daily' && b !== 'day') { put('hourly', val('daily') / 8); typed.delete('daily'); if (val('daily')) { typed.add('hourly'); auto.delete('hourly'); } else { typed.delete('hourly'); auto.add('hourly'); } }
      }
      if (b !== 'day') auto.add('daily');
      if (['meal', 'car'].includes(k) && !typed.has('annual')) auto.add('annual');
      if (FOUR.includes(k)) touched = true;
      if (k === 'basis') {
        if (touched) kept = {};
        kept[last] = { value: FOUR.map(x => f[x].value), auto: [...auto], typed: [...typed] };
        const old = kept[b];
        auto.clear(); typed.clear();
        if (old) { FOUR.forEach((x, i) => { f[x].value = old.value[i]; }); old.auto.forEach(x => auto.add(x)); old.typed.forEach(x => typed.add(x)); }
        // 이전 형태의 시급·일급은 새 형태의 기준 금액에서 다시 구함 (예전 시급이 월급 직원의 수당에 남지 않게)
        else FOUR.filter(x => x !== main ? x !== 'base' : !val(x)).forEach(x => auto.add(x));
        last = b; touched = false;
      }
      const side = val('meal') + val('car');
      // 월급 직원은 연봉을 적으면 월 기본급을 다시 구함. 그 밖에는 계산 기준이 비었을 때만 다른 칸에서 구함
      if (b === 'month' && typed.has('annual') && !typed.has('base')) auto.add('base');
      if (auto.has(main)) {
        const month = b === 'month' && typed.has('annual') ? val('annual') / 12 - side : 0, hour = typed.has('hourly') ? val('hourly') : 0;
        put(main, b === 'month' ? month || (hour ? hour * r.set.month_hours - (r.set.ordinary_all ? side : 0) : 0) : b === 'day' ? hour * 8 : hour);
      }
      const x = figures({ basis: b, meal: val('meal'), car: val('car'), daily: val('daily'), hourly: auto.has('hourly') && b !== 'hour' ? 0 : val('hourly'), base: val('base'), annual: auto.has('annual') ? 0 : val('annual') }, r.set);
      for (const n2 of ['hourly', 'daily', ...(b === 'month' ? ['base', 'annual'] : [])]) if (auto.has(n2) && n2 !== main && n2 !== k) put(n2, x[n2]);
      f.querySelectorAll('[data-m]').forEach(el => { const on = el.dataset.m === main; el.querySelector('[data-main]').hidden = !on; el.querySelector('input').style.cssText = on ? 'border-color:var(--navy);font-weight:700' : ''; });
      f.querySelectorAll('[data-month]').forEach(el => { el.hidden = b !== 'month'; }); // 숨긴 칸의 값은 월급으로 되돌릴 때를 위해 두고, 저장할 때 뺌
      f.querySelector('[data-hourly]').hidden = b === 'month';
      f.querySelector('[data-reg]').hidden = f.kind.value !== 'regular';
      f.querySelector('[data-temp]').hidden = f.kind.value !== 'business';
      f.querySelector('[data-total]').textContent = won(x.total);
      const gap = b === 'month' && Math.abs(x.annual - x.total * 12) >= 12;
      f.querySelector('[data-how]').innerHTML = (b === 'month' ? `급여는 <b>기본급</b>으로 계산하고, 시급(${r.set.ordinary_all ? '급여 합계' : '기본급'} ÷ ${r.set.month_hours}시간)은 연장·토·휴일 수당에 씁니다. 연봉은 합계 × 12이고, 연봉을 적으면 기본급이 바뀝니다.`
        : `급여는 <b>${b === 'day' ? '일급 × 나온 날' : '시급 × 일한 시간'}</b>으로 계산합니다. ${b === 'day' ? '시급은 일급 ÷ 8시간이고' : '일급은 시급 × 8시간이고'}, 시급은 연장·토·휴일 수당에도 씁니다.`) + (gap ? '<div class="sub o"><b>연봉이 합계 × 12와 다릅니다. 급여는 기본급으로 계산합니다.</b></div>' : '');
    };
    f.addEventListener('input', sync); sync();
    const fillPay = v => { const x = rule(f.rule.value); f.pay.innerHTML = options(payDays(x.type), v ?? x.pay); };
    f.rule.onchange = () => fillPay(); fillPay(p.pay);
    f.rrn.addEventListener('input', () => { const x = f.rrn.value.replace(/\D/g, '').slice(0, 13); f.rrn.value = x.length > 6 ? `${x.slice(0, 6)}-${x.slice(6)}` : x; });
    f.account.addEventListener('input', () => { const x = f.account.value.replace(/[^\d-]/g, ''); if (x !== f.account.value) f.account.value = x; });
    const holder = () => { f.querySelector('[data-other]').hidden = !other(u.name, f.holder.value); };
    f.holder.addEventListener('input', holder); holder();
    const acc = f.querySelector('[data-reveal-account]');
    if (acc) once(acc, async () => {
      if (acc.textContent === '가리기') { f.account.placeholder = own.account; acc.textContent = '전체 보기'; return; }
      f.account.placeholder = (await api(`/payroll/staff/${u.id}/account`, { method: 'POST' })).account; acc.textContent = '가리기';
    });
    const find = f.querySelector('[data-find]'), see = f.querySelector('[data-reveal]');
    find.onclick = async () => { try { const x = await searchAddress(); if (x) { f.address.value = `${x.address} `; f.address.focus(); } } catch (e) { toast(e.message, true); } };
    openOnClick(f.address, find);
    if (see) once(see, async () => {
      if (see.textContent === '가리기') { f.rrn.placeholder = own.rrn; see.textContent = '전체 보기'; return; }
      f.rrn.placeholder = (await api(`/payroll/staff/${u.id}/rrn`, { method: 'POST' })).rrn; see.textContent = '가리기';
    });
    const ok = m.el.querySelector('[data-ok]');
    ok.onclick = async () => {
      const { rrn, rrn_delete, address, bank, account, account_delete, holder, ...v } = formData(f);
      for (const k of auto) if (k !== MAIN[v.basis]) v[k] = ''; // 자동으로 채운 칸
      if (v.basis !== 'month') v.base = v.annual = '';
      if (v.employer === NEW) v.employer = fresh.value.trim();
      v.ins = { pension: v.ins_pension, health: v.ins_health, employ: v.ins_employ };
      ok.disabled = true;
      try { await api(`/payroll/staff/${u.id}`, { method: 'PUT', body: { effective_on: v.effective_on, data: v, private: { rrn, rrn_delete, address, bank, account, account_delete, holder } } }); m.close(); toast('저장했습니다.'); await again(); } catch (e) { showErrors(f, e); ok.disabled = false; }
    };
  }
}
const payDays = type => type === 'week' ? [...WEEK].map((w, i) => ({ id: i, name: `매주 ${w}요일` })) : Array.from({ length: 31 }, (_, i) => ({ id: i + 1, name: i === 30 ? '매월 말일' : `매월 ${i + 1}일` }));
const payText = (x, v) => !x ? '—' : payDays(x.type).find(d => d.id === (v ?? x.pay))?.name || '—';

/* ---------- 지급내역 ---------- */
async function history(box, actions, [year]) {
  const r = await api('/payroll/history', { query: { year: year || today().slice(0, 4) } });
  actions.innerHTML = '';
  const months = [...new Set(r.items.map(x => x.pay_on.slice(0, 7)))];
  box.innerHTML = `<div style="display:flex;gap:6px;align-items:center"><button type="button" class="btn sm" data-y="-1" aria-label="지난해">‹</button><b>${r.year}년</b><button type="button" class="btn sm" data-y="1" aria-label="다음 해">›</button></div>
    ${months.map(ym => { const l = r.items.filter(x => x.pay_on.startsWith(ym)); return `<section class="card"><div class="card-h"><h2>${Number(ym.slice(5))}월 지급</h2><span class="sub">${l.length}명 · 지급 ${won(sum(l, x => x.gross))}원 · 회사 부담금 ${won(sum(l, x => x.company_total))}원</span></div><div class="scroll-x"><table class="t"><thead><tr><th>지급일</th><th>직원</th><th>지급처</th><th>정산기간</th><th class="r">지급 합계</th><th class="r">공제 합계</th><th class="r">차인지급액</th><th>명세서</th></tr></thead><tbody>${l.map(x => `<tr class="click" data-h="${slipUrl(x)}"><td>${esc(x.paid_on)}</td><td><b>${esc(x.name)}</b> <span class="sub">${kindName(x)}</span></td><td>${esc(x.employer)}</td><td>${md(x.from)} ~ ${md(x.to)}${x.left_on ? ' <span class="pill violet">퇴사 정산</span>' : ''}</td><td class="r">${won(x.gross)}</td><td class="r">${won(x.off)}</td><td class="r"><b>${won(x.net)}</b></td><td>${x.crew ? '<span class="sub">없음</span>' : x.seen_at ? '직원이 확인함' : x.sent_at ? '공개' : '<span class="sub o">공개 전</span>'}</td></tr>`).join('')}</tbody></table></div></section>`; }).join('') || '<section class="card"><div class="empty">확정한 급여가 없습니다.</div></section>'}`;
  box.querySelectorAll('[data-y]').forEach(b => { b.onclick = () => { location.hash = `#/payroll/history/${r.year + Number(b.dataset.y)}`; }; });
  box.querySelectorAll('[data-h]').forEach(tr => { tr.onclick = () => { location.hash = tr.dataset.h; }; });
}

/* ---------- 급여 기준 ---------- */
const RATES = [['min_wage', '최저임금 (시간)', '원'], ['pension', '국민연금', '%'], ['pension_min', '국민연금 하한', '원'], ['pension_max', '국민연금 상한', '원'], ['health', '건강보험', '%'], ['care', '장기요양 (건강보험료의)', '%'], ['employ', '고용보험', '%'], ['employ_co', '고용보험 회사 몫', '%'], ['accident_co', '산재보험 회사 몫', '%']];
async function settings(box, actions) {
  const r = await api('/payroll/settings');
  actions.innerHTML = '';
  const p = r.policy, last = r.rates.at(-1);
  const num = (k, label, unit) => `<label class="field">${label}<span class="unit-wrap"><input class="inp num" name="${k}" value="${p[k]}" inputmode="decimal"><i>${unit}</i></span></label>`;
  const sel = (k, label, list) => `<label class="field">${label}<select class="inp" name="${k}">${options(list.map(([id, name]) => ({ id, name })), p[k])}</select></label>`;
  const pct = v => Number((v * 100).toFixed(5));
  const ruleRow = x => `<tr data-key="${esc(x.key || '')}"><td><input class="inp sm" data-k="name" value="${esc(x.name || '')}" aria-label="이름" style="min-width:230px"></td><td><select class="inp sm" data-k="type" aria-label="주기" style="width:90px">${options([{ id: 'month', name: '매월' }, { id: 'week', name: '매주' }], x.type)}</select></td><td data-c></td><td data-p></td><td><button type="button" class="btn sm" data-del aria-label="지우기">×</button></td></tr>`;
  const ruleCells = x => x.type === 'week' ? '지난주 월요일 ~ 토요일' : `<input class="inp sm num" data-k="start" value="${x.start}" aria-label="시작일" style="display:inline-block;width:60px">일부터 한 달`;
  const rulePay = x => `<select class="inp sm" data-k="pay" aria-label="기본 지급일" style="width:130px">${options(payDays(x.type), x.pay)}</select>`;
  const holRow = x => `<div data-hol style="display:flex;gap:6px"><input class="inp sm" type="date" value="${esc(x.day || '')}" aria-label="휴무일" style="width:150px"><input class="inp sm" data-n value="${esc(x.name || '')}" placeholder="이름" aria-label="휴무일 이름" style="width:180px"><button type="button" class="btn sm" data-del aria-label="지우기">×</button></div>`;
  box.innerHTML = `
    <section class="card"><div class="card-h"><h2>정산기간과 지급일</h2><span class="sub">정산기간은 직원마다 이 가운데 하나를 고르고, 지급일은 직원마다 따로 바꿀 수 있습니다</span></div><div class="scroll-x"><table class="t"><thead><tr><th>이름</th><th>주기</th><th>정산기간</th><th>기본 지급일</th><th></th></tr></thead><tbody data-rules>${r.rules.map(ruleRow).join('')}</tbody></table></div><div class="card-b"><span class="sub">시작일이 1일이면 지난달 1일부터 말일까지, 21일이면 21일부터 다음 달 20일까지입니다. 지급일 전에 끝난 가장 가까운 기간을 줍니다.</span><div style="display:flex;gap:8px"><button type="button" class="btn sm" data-add-rule>${icon.plus}기준 추가</button><button type="button" class="btn sm primary" data-save-rules>저장</button></div></div></section>
    <section class="card"><div class="card-h"><h2>수당과 시간</h2><span class="sub">토·휴일 1.5배, 지각은 빼지 않음으로 시작합니다. 임시직의 토·일·휴무일은 직원 급여 설정에서 1.5배로 고른 사람만 이 배율을 씁니다</span></div><form class="card-b" data-policy>
      <div class="grid g3">${num('ot_rate', '평일 연장', '배')}${num('sat_rate', '토요일', '배')}${num('hol_rate', '휴일 8시간까지', '배')}${num('hol_over_rate', '휴일 8시간 초과', '배')}${num('night_rate', '야간 더하기', '배')}${num('month_hours', '월급을 시급으로 나누는 시간', '시간')}</div>
      <div class="grid g3">${sel('ordinary_all', '월급 직원의 시급 계산', [[0, '기본급만'], [1, '기본급 + 식대 + 차량유지비']])}${sel('late_cut', '지각·조퇴한 시간', [[1, '실제 분만큼 뺌'], [0, '빼지 않음']])}${num('ot_unit', '연장·토·휴일 시간을 버리는 단위', '분')}${num('late_grace', '지각 봐주는 시간', '분')}${num('early_grace', '조퇴 봐주는 시간', '분')}${sel('night_dawn', '야간으로 세는 시간', [[0, '밤 10시부터 이어서 일한 시간만'], [1, '아침 6시 전에 나온 시간도']])}</div>
      <div class="grid g3">${num('rest_30', '토·휴일 휴게 30분: 머문 시간', '분')}${num('rest_60', '토·휴일 휴게 1시간: 머문 시간', '분')}</div>
      <div class="notice"><div><b>노무사에게 확인할 것</b><div>연장근로를 30분 단위로 버리면 실제 일한 시간보다 적게 줄 수 있습니다. 1로 바꾸면 분 단위로 계산합니다.</div><div>법에서 야간은 밤 10시부터 다음 날 아침 6시까지입니다. 아침 6시 전에 실제로 일을 시켰다면 그 시간도 근무와 야간에 넣어야 합니다. 근무를 세기 시작하는 시각은 근태 관리의 [시트 연결]에서 바꿉니다.</div><div>휴일에 8시간을 넘겨 일한 시간은 5명 이상 사업장이면 2배가 법정 기준입니다.</div><div>임시직도 근로자로 보게 되면 한 주 40시간을 넘긴 시간과 휴일에 일한 시간은 5명 이상 사업장에서 1.5배가 법정 기준입니다.</div><div>매달 똑같이 주는 식대·차량유지비는 통상시급에 넣어야 할 수 있습니다.</div></div></div>
      <button class="btn primary" style="align-self:flex-start">저장</button></form></section>
    <section class="card"><div class="card-h"><h2>최저임금과 보험 요율</h2><span class="sub">간이세액표는 ${r.tax_since} 시행본</span></div><div class="scroll-x"><table class="t"><thead><tr><th>적용 시작</th>${RATES.map(([, l]) => `<th class="r">${l}</th>`).join('')}<th>메모</th></tr></thead><tbody>${r.rates.map((x, i) => `<tr class="click" data-rate="${i}"><td><b>${x.effective_on}</b></td>${RATES.map(([k, , u]) => `<td class="r">${u === '%' ? `${pct(x.data[k])}%` : won(x.data[k])}</td>`).join('')}<td class="wrap" style="min-width:260px">${esc(x.note || '')}</td></tr>`).join('')}</tbody></table></div><div class="card-b"><button type="button" class="btn sm" data-new-rate style="align-self:flex-start">${icon.plus}새 요율</button><span class="sub">보험 요율은 지급일, 최저임금은 정산기간 끝 날로 고릅니다. 확정한 급여는 바뀌지 않습니다.</span></div></section>
    <section class="card"><div class="card-h"><h2>휴무일</h2><span class="sub">이 날 일하면 휴일근무, 쉬면 급여에서 빠지지 않습니다. 일요일은 넣지 않아도 됩니다</span></div><div class="card-b"><div data-hols style="display:grid;gap:6px">${r.holidays.map(holRow).join('')}</div><div style="display:flex;gap:8px"><button type="button" class="btn sm" data-add-hol>${icon.plus}휴무일 추가</button><button type="button" class="btn sm primary" data-save-hols>저장</button></div></div></section>`;
  const $ = q => box.querySelector(q), again = () => settings(box, actions);
  const put = async body => { await api('/payroll/settings', { method: 'PUT', body }); toast('저장했습니다.'); await again(); };
  const bindRule = (tr, x) => { const put = v => { tr.querySelector('[data-c]').innerHTML = ruleCells(v); tr.querySelector('[data-p]').innerHTML = rulePay(v); }; put(x); tr.querySelector('[data-k=type]').onchange = e => put(e.target.value === 'week' ? { type: 'week', pay: 1 } : { type: 'month', start: 1, pay: 25 }); };
  [...$('[data-rules]').children].forEach((tr, i) => bindRule(tr, r.rules[i]));
  $('[data-add-rule]').onclick = () => { const x = { type: 'month', start: 1, pay: 25 }; $('[data-rules]').insertAdjacentHTML('beforeend', ruleRow(x)); bindRule($('[data-rules]').lastElementChild, x); };
  $('[data-add-hol]').onclick = () => $('[data-hols]').insertAdjacentHTML('beforeend', holRow({}));
  box.onclick = e => { if (e.target.closest('[data-del]')) e.target.closest('tr,[data-hol]').remove(); };
  once($('[data-save-rules]'), () => put({ rules: [...$('[data-rules]').children].map(tr => ({ key: tr.dataset.key, ...Object.fromEntries([...tr.querySelectorAll('[data-k]')].map(i => [i.dataset.k, i.value])) })) }));
  once($('[data-save-hols]'), () => put({ holidays: [...box.querySelectorAll('[data-hol]')].map(x => ({ day: x.querySelector('[type=date]').value, name: x.querySelector('[data-n]').value })) }));
  $('[data-policy]').onsubmit = async e => { e.preventDefault(); try { await put({ policy: formData(e.target) }); } catch (err) { showErrors($('[data-policy]'), err); } };
  const rate = x => {
    const m = modal(x ? `${x.effective_on} 요율` : '새 요율', `<form class="grid g3" data-f><label class="field">적용 시작일<input class="inp" type="date" name="effective_on" value="${x ? x.effective_on : ''}"${x ? ' readonly' : ''}></label>${RATES.map(([k, l, u]) => `<label class="field">${l}<span class="unit-wrap"><input class="inp num" name="${k}" value="${u === '%' ? pct((x || last).data[k]) : (x || last).data[k]}" inputmode="decimal"><i>${u}</i></span></label>`).join('')}<label class="field">메모<input class="inp" name="note" value="${esc(x?.note || '')}"></label></form><span class="sub">직원이 내는 몫의 요율입니다. 국민연금·건강보험·장기요양은 회사도 같은 금액을 냅니다.</span>`, { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    m.el.querySelector('[data-ok]').onclick = async () => {
      const v = formData(m.el.querySelector('form'));
      try { await put({ rate: { effective_on: v.effective_on, note: v.note, data: Object.fromEntries(RATES.map(([k, , u]) => [k, u === '%' ? Number(v[k]) / 100 : v[k].replace(/,/g, '')])) } }); m.close(); } catch (e) { showErrors(m.el, e); }
    };
  };
  box.querySelectorAll('[data-rate]').forEach(tr => { tr.onclick = () => rate(r.rates[tr.dataset.rate]); });
  $('[data-new-rate]').onclick = () => rate(null);
}
