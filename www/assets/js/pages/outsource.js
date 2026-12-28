// 도급 관리 (12-23 사용자): 도급사마다 단가테이블 → 달마다 근태로 공급가액 계산 → 확정. 계산은 모두 서버(Modules/Outsource/Calc.php)
import { api, esc, fail, formData, icon, modal, nameOptions, options, showErrors, showPerson, toast, won } from '../core.js';
import { colName, download, makeFormBook, readBook } from '../xlsx.js';
import { comma, liveComma } from './quotes.js';
import { settleMonth } from '../settle-import.js';
import { once } from '../payslip.js';
import { dayForm } from '../day-form.js';
import { askCell, askClicks, WORK_NOTE, workText, workTotal } from '../day-status.js';

const TABS = [['bill', '월 정산'], ['rates', '단가테이블']];
const QTY = [['absent', '결근', '일'], ['ot', '연장', '시간'], ['night', '심야', '시간'], ['holiday', '휴일', '일'], ['late', '지각·조퇴', '시간']];
const ROLES = { lead: '조장', picker: '피커' };
const WON = [['base', '기본급 (월)'], ['lead', '조장 수당 (조장만 추가)'], ['hourly', '시급'], ['holiday', '휴일근무 1일'], ['fee', '1인당 관리비 (월)']];
const OWN = ['base', 'hourly', 'holiday', 'fee']; // 사람마다 다르게 적을 수 있는 단가
const PCT = [['ot_x', '연장 배수', '배'], ['night_x', '심야 배수', '배'], ['health', '건강보험', '%'], ['care', '요양보험 (건강보험의)', '%'], ['pension', '국민연금', '%'], ['accident', '산재보험', '%'], ['employ', '고용보험', '%'], ['vat', '부가세', '%']];
const n = v => Number(v || 0).toLocaleString('ko-KR', { maximumFractionDigits: 2 });
const w = v => won(Math.round(v || 0));
const md = s => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`;
const wd = s => '일월화수목금토'[new Date(`${s}T00:00:00`).getDay()];
const ymText = s => `${s.slice(0, 4)}년 ${Number(s.slice(5))}월`;

export async function render(page, actions, [tab = 'bill', firmId, month]) {
  const firms = await api('/outsource/firms');
  const f = firms.items.find(x => String(x.id) === firmId) || firms.items[0];
  const ym = /^\d{4}-\d\d$/.test(month || '') ? month : settleMonth();
  const go = (t = tab, id = f?.id, m = ym) => { const h = `#/outsource/${t}/${id}/${m}`; if (location.hash === h) render(page, actions, [t, String(id), m]).catch(fail); else location.hash = h; };
  const firmForm = x => firmModal(firms, x, id => go(tab, id));
  if (!f) {
    actions.innerHTML = '';
    page.innerHTML = `<section class="card"><div class="empty">도급사를 먼저 등록해 주세요. 도급사마다 단가테이블을 따로 둡니다.<br><br><button type="button" class="btn primary" data-new>${icon.plus}도급사 추가</button></div></section>`;
    page.querySelector('[data-new]').onclick = () => firmForm(null);
    return;
  }
  page.innerHTML = `<div class="seg" role="group" aria-label="도급비 메뉴" style="align-self:flex-start">${TABS.map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div>
    <section class="card"><div class="card-b" style="padding:14px 20px"><div class="filters">
      <label class="field">도급사<select class="inp sm" name="firm" style="width:200px">${options(firms.items, f.id, { label: x => x.name + (x.active ? '' : ' (거래 끝)') })}</select></label>
      ${tab === 'bill' ? `<label class="field">정산월<input class="inp sm" type="month" name="ym" value="${ym}" style="width:160px"></label>` : ''}
      <button type="button" class="btn sm" data-edit style="align-self:flex-end">도급사 정보</button><button type="button" class="btn sm" data-new style="align-self:flex-end">${icon.plus}도급사 추가</button>
    </div></div></section><div data-body style="display:flex;flex-direction:column;gap:16px;min-width:0"></div>`;
  page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => go(b.dataset.tab); });
  page.querySelector('[name=firm]').onchange = e => go(tab, e.target.value);
  page.querySelector('[name=ym]')?.addEventListener('change', e => e.target.value && go(tab, f.id, e.target.value));
  page.querySelector('[data-edit]').onclick = () => firmForm(f);
  page.querySelector('[data-new]').onclick = () => firmForm(null);
  await (tab === 'rates' ? rates : bill)(page.querySelector('[data-body]'), actions, f, ym, go);
}

function firmModal(firms, f, done) {
  const m = modal(f ? '도급사 정보' : '도급사 추가', `<form data-f class="grid g2">
    <label class="field">도급사 이름<input class="inp" name="name" value="${esc(f?.name || '')}" maxlength="100"></label>
    <label class="field">도급비를 주는 회사<select class="inp" name="payer">${nameOptions(firms.payers, f?.payer || '', '고르지 않음')}</select></label>
    <label class="field">출퇴근 설문의 소속 이름<select class="inp" name="scan_name">${nameOptions(firms.scan_names, f?.scan_name || '', '도급사 이름과 같음')}</select></label>
    <label class="field">상태<select class="inp" name="active">${options([{ id: 1, name: '거래 중' }, { id: 0, name: '거래 끝' }], f?.active ?? 1)}</select></label></form>
    <span class="sub">설문의 소속 이름은 단가테이블에 빠진 사람을 찾을 때 씁니다. 주는 회사는 이 화면에만 나옵니다.</span>`,
  { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
  const form = m.el.querySelector('form');
  form.onsubmit = e => e.preventDefault();
  m.el.querySelector('[data-ok]').onclick = async () => {
    try { const r = await api('/outsource/firms', { method: 'POST', body: { ...formData(form), id: f?.id } }); m.close(); toast('저장했습니다.'); done(r.id); } catch (e) { showErrors(form, e); }
  };
}

/* ---------- 월 정산 ---------- */
async function bill(box, actions, f, ym, go) {
  let r = await api(`/outsource/${f.id}/bill`, { query: { ym } }), dirty = false;
  draw();

  /** 한 사람의 일자별 현황 (12-28 사용자: 급여처럼). 확정한 달은 확정할 때의 기록 */
  function dayModal(key) {
    const done = !!r.confirmed_at;
    let x = r.rows.find(y => y.key === key);
    if (!x) return;
    let typed = false;
    const tag = { off: '쉬는 날', wait: '아직 기록 없음', holiday: '휴일근무 1일' };
    const hour = v => v ? `${n(v)}시간` : '—';
    const was = y => { const w = y.fix.was, t = y.fix.in || y.fix.out ? `원래 ${w ? `${w.in || '기록 없음'} ~ ${w.out || '기록 없음'}` : '기록 없음'}` : '연장 시간만 고침'; return [t, y.fix.by, y.fix.reason].filter(Boolean).join(' · '); };
    /** 기록 없는 평일: 결근과 연차 가운데 고르기 (12-28 사용자). 고르기 전에는 결근으로 계산 */
    const pick = y => done ? `<b class="sub${y.mark === 'leave' ? '' : ' o'}">${y.mark === 'leave' ? '연차' : '결근'}</b>` : `<span class="seg" role="group" aria-label="${md(y.date)} 결근·연차" style="display:inline-flex;width:auto;vertical-align:middle">${[['absent', '결근'], ['leave', '연차']].map(([k, l]) => `<button type="button" data-mark="${k}" data-date="${y.date}" aria-pressed="${y.mark === k}">${l}</button>`).join('')}</span>${y.mark ? '' : ' <span class="pill orange">확인 필요</span>'}`;
    const body = () => { const list = x.list || [], hand = Object.keys(r.edits[key] || {}).length, unset = list.filter(y => y.type === 'absent' && !y.mark); return `<div class="sub">근무 ${x.pay.days}/${x.pay.month_days}일 = ${md(x.span?.[0] || `${ym}-01`)}부터 ${md(x.span?.[1] || `${ym}-${x.pay.month_days}`)}까지의 날수에서 결근 ${n(x.qty.absent)}일을 뺀 것. 쉬는 토·일·휴무일${r.open ? ', 아직 오지 않은 날' : ''}, 연차는 근무일에 들어갑니다.</div>
      ${unset.length && !done ? `<div class="notice">${icon.shield}<div>기록이 없는 평일 <b>${unset.length}일</b>을 결근으로 계산하고 있습니다. 날마다 결근이나 연차를 골라 주세요. 누르면 바로 저장됩니다.<div style="display:flex;gap:6px;margin-top:8px"><button type="button" class="btn sm" data-all="absent">남은 날 모두 결근</button><button type="button" class="btn sm" data-all="leave">남은 날 모두 연차</button></div></div></div>` : ''}
      ${hand && !done ? '<div class="sub o">표에 직접 적은 시간이 있습니다. 그 칸은 일자별 현황이 아니라 적은 숫자로 계산합니다.</div>' : ''}${r.use === 'file' ? '<div class="sub o">이 달 금액은 도급사 정산서의 시간으로 계산했습니다. 아래는 ERP 근태입니다.</div>' : ''}
      ${list.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>날짜</th><th>출근</th><th>퇴근</th><th class="r">지각·조퇴</th><th class="r">연장</th><th>신청·승인</th><th class="r">심야</th><th class="r">근무시간</th><th>구분</th></tr></thead><tbody>${list.map(y => `<tr><td>${md(y.date)}(${wd(y.date)})</td><td>${esc(y.in || '—')}</td><td>${esc(y.out || '—')}</td><td class="r">${hour(y.late)}</td><td class="r">${hour(y.ot)}</td><td>${askCell(y)}</td><td class="r">${hour(y.night)}</td><td class="r">${workText(y)}</td><td class="wrap">${y.type === 'absent' ? pick(y) : tag[y.type] ? `<span class="sub">${tag[y.type]}</span>` : ''} ${y.check ? '<span class="pill orange">확인 필요</span>' : ''} ${y.why ? `<span class="sub o">${esc(y.why)}</span>` : ''} ${y.fix ? `<span class="pill navy">고침</span> <span class="sub">${esc(was(y))}</span>` : ''}</td></tr>`).join('')}</tbody><tfoot><tr><td><b>합계</b></td><td colspan="2">${list.filter(y => y.in || y.out).length}일 출근</td>${['late', 'ot'].map(k => `<td class="r"><b>${hour(sum(list, y => y[k]))}</b></td>`).join('')}<td></td><td class="r"><b>${hour(sum(list, y => y.night))}</b></td><td class="r">${workTotal(list)}</td><td>${n(sum(list, y => y.type === 'holiday' ? 1 : 0))}일 휴일근무</td></tr></tfoot></table></div><span class="sub">${WORK_NOTE} 도급비 금액은 근무일과 연장·심야·휴일로 계산합니다.</span>` : `<div class="empty">${done ? '확정할 때 일자별 현황을 남기지 않은 달입니다.' : '이 달 출퇴근 기록이 없습니다.'}</div>`}`; };
    const m = modal(`${x.name} · ${ymText(ym)} 일자별 현황`, body(),
    { wide: true, footer: `<button type="button" class="btn" data-close>닫기</button>${done ? '' : '<button type="button" class="btn primary" data-fix>출퇴근·연장 고치기</button>'}`, canClose: () => !typed || confirm('적던 내용을 버리고 닫을까요?') });
    m.el.style.maxWidth = '1080px';
    const asks = () => askClicks(m.el, { name: x.name, find: d => x.list.find(y => y.date === d), leave: m.close, note: '도급비의 연장은 설문에 적은 시간으로 계산합니다. 여기서 승인해도 도급비 금액은 바뀌지 않습니다.', stop: () => dirty ? '표에서 고친 시간을 먼저 저장해 주세요.' : '', done: async () => {
      r = await api(`/outsource/${f.id}/bill`, { query: { ym } }); draw(); x = r.rows.find(y => y.key === key) || x; m.el.querySelector('.mb').innerHTML = body(); asks();
    } });
    asks();
    m.el.querySelector('.mb').onclick = async e => {
      const b = e.target.closest('[data-mark], [data-all]');
      if (!b || b.disabled) return;
      if (dirty) return toast('표에서 고친 시간을 먼저 저장해 주세요.', true);
      const days = b.dataset.all ? Object.fromEntries(x.list.filter(y => y.type === 'absent' && !y.mark).map(y => [y.date, b.dataset.all])) : { [b.dataset.date]: b.getAttribute('aria-pressed') === 'true' ? '' : b.dataset.mark };
      m.el.querySelectorAll('[data-mark], [data-all]').forEach(i => { i.disabled = true; });
      try { r = await api(`/outsource/${f.id}/mark`, { method: 'PUT', body: { ym, key, days } }); draw(); x = r.rows.find(y => y.key === key) || x; } catch (err) { fail(err); }
      m.el.querySelector('.mb').innerHTML = body();
      asks();
    };
    m.el.querySelector('[data-fix]')?.addEventListener('click', () => {
      if (dirty) return toast('표에서 고친 시간을 먼저 저장해 주세요.', true);
      const mb = m.el.querySelector('.mb');
      mb.onclick = null;
      m.el.querySelector('.mf').remove();
      mb.addEventListener('input', () => { typed = true; });
      const again = () => { typed = false; m.close(); dayModal(key); };
      dayForm(mb, { from: x.span[0], to: x.span[1], days: (x.list || []).filter(y => y.in || y.out), cancel: again, offNote: '토·일·휴무일은 나오면 시간과 상관없이 휴일 1일입니다.', save: async b => {
        r = await api(`/outsource/${f.id}/days`, { method: 'PUT', body: { ym, key, ...b } });
        draw(); again(); toast(`${b.items.length}일을 저장하고 다시 계산했습니다.`);
      } });
    });
  }

  function draw() {
    const done = !!r.confirmed_at, T = r.total, diff = r.billed == null ? null : r.billed - T.supply;
    const warn = r.rows.filter(x => x.warn.length);
    const used = r.use === 'file' ? '도급사 정산서' : 'ERP 근태';
    actions.innerHTML = `${done ? '<button type="button" class="btn warn" data-release>확정 풀기</button>' : '<label class="btn" style="cursor:pointer">도급사 정산서 올리기<input type="file" accept=".xlsx" data-file hidden></label>'}<button type="button" class="btn" data-xlsx${r.rows.length ? '' : ' disabled'}>${icon.down}엑셀</button>${done ? '' : `<button type="button" class="btn primary" data-confirm${r.open || !r.rows.length ? ' disabled' : ''}${r.open ? ' title="달이 끝난 뒤 확정할 수 있습니다"' : ''}>확정</button>`}`;
    const lost = [...r.only_scan.map(x => `${x.name} (출근 ${x.days}일)`), ...r.only_file.map(x => `${x} (정산서에만)`)];
    /** 근태와 정산서의 시간이 다르면 쓰지 않은 쪽을 아래에 보여 줌 */
    const other = (x, k) => { const o = r.use === 'file' ? x.scan : x.file; return o && Number(o[k]) !== Number(x.qty[k]) ? `<span class="sub o">${r.use === 'file' ? '근태' : '정산서'} ${n(o[k])}</span>` : ''; };
    box.innerHTML = `
      ${done ? `<div class="notice navy">${icon.shield}<div>${esc(r.confirmed_at)}에 확정했습니다. 단가테이블이나 근태가 바뀌어도 이 금액은 그대로입니다.</div></div>` : ''}
      ${!r.common ? `<div class="notice">${icon.shield}<div>${ymText(ym)}에 적용할 단가테이블이 없습니다. <a href="#/outsource/rates/${f.id}/${ym}">[단가테이블]</a>에 단가를 넣거나, 도급사 정산서를 올리면 파일의 인원과 단가로 채웁니다.</div></div>` : ''}
      ${lost.length && !done ? `<div class="notice">${icon.shield}<div><b>단가테이블에 없어 금액에서 빠진 사람 ${lost.length}명</b><div>${lost.map(esc).join(', ')}</div>${r.common ? '<button type="button" class="btn sm" data-add style="margin-top:8px">단가테이블에 공통 단가로 넣기</button>' : ''}</div></div>` : ''}
      ${r.rows.length ? `<div class="kpis" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr))">
        <div class="kpi dark"><span class="l">${r.open ? '월말 예상 공급가액' : '공급가액'}</span><span class="v">${won(T.supply)}<small>원</small></span><span class="sub">${esc(r.payer || '주는 회사 미정')} → ${esc(r.firm)}</span></div>
        <div class="kpi"><span class="l">부가세</span><span class="v">${won(T.vat)}<small>원</small></span><span class="sub">합계 ${won(T.sum)}원</span></div>
        ${r.now ? `<div class="kpi"><span class="l">오늘까지 공급가액</span><span class="v">${won(r.now.supply)}<small>원</small></span><span class="sub">남은 날은 빼고 계산</span></div>` : ''}
        <div class="kpi"><span class="l">인원</span><span class="v">${r.rows.filter(x => x.pay.total > 0).length}<small>명</small></span><span class="sub">단가 ${ymText(r.from_ym)}부터</span></div>
        ${diff == null ? '' : `<div class="kpi${diff ? ' warn' : ''}"><span class="l">도급사 청구와 차이</span><span class="v">${diff > 0 ? '+' : ''}${won(diff)}<small>원</small></span><span class="sub">청구 공급가액 ${won(r.billed)}원</span></div>`}
        <div class="kpi${warn.length && !done ? ' warn' : ''}"><span class="l">확인 필요</span><span class="v">${warn.length}<small>명</small></span></div></div>
      <section class="card"><div class="card-h"><h2>${ymText(ym)} 도급비</h2>${r.billed != null && !done ? `<label class="sub">시간 기준 <select class="inp sm" data-use style="width:auto;display:inline-block">${options([{ id: 'scan', name: 'ERP 근태' }, { id: 'file', name: '도급사 정산서' }], r.use)}</select></label>` : `<span class="sub">시간은 ${used} 기준</span>`}${done ? '' : '<button type="button" class="btn sm primary" data-save disabled>고친 시간 저장</button>'}</div>
      <form data-f><div class="scroll-x"><table class="t os-list"><thead><tr><th>이름</th>${QTY.map(([, l, u]) => `<th class="r">${l}<br><span class="sub">${u}</span></th>`).join('')}<th class="r">기본급</th><th class="r">연장</th><th class="r">심야</th><th class="r">휴일</th><th class="r">지각·조퇴</th><th class="r">지급액</th><th class="r">보험</th><th class="r">관리비</th><th class="r">공급가액</th>${r.billed == null ? '' : '<th class="r">청구 금액</th><th class="r">차이</th>'}<th>확인할 것</th></tr></thead><tbody>
      ${r.rows.map(x => { const p = x.pay, d = x.file ? Math.round(x.file.total) - Math.round(p.total) : null; return `<tr data-k="${esc(x.key)}"><td><div class="stack"><button type="button" class="btn link" data-days style="padding:0;height:auto;justify-content:flex-start;font-weight:700" title="일자별 현황 보기">${esc(x.name)}</button><span class="sub">${x.rate.role ? `${ROLES[x.rate.role]} · ` : ''}근무 ${p.days}/${p.month_days}일${x.leave ? ` · 연차 ${x.leave}일` : ''}</span>${x.now && x.now.days !== p.days ? `<span class="sub">오늘까지 ${x.now.days}일</span>` : ''}${x.rate.left_on ? `<span class="sub">퇴사 ${esc(x.rate.left_on)}</span>` : x.gone && !done ? '<b class="sub o">퇴사?</b>' : ''}${done ? '' : `<span style="display:flex;gap:4px;margin-top:4px"><button type="button" class="btn sm" data-leave>퇴사일</button><button type="button" class="btn sm" data-skip>빼기</button></span>`}</div></td>
        ${QTY.map(([k, l]) => `<td class="r">${done ? n(x.qty[k]) : `<input class="inp sm num" data-q="${k}" value="${esc(r.edits[x.key]?.[k] ?? '')}" placeholder="${n(x.auto[k])}" inputmode="decimal" aria-label="${esc(x.name)} ${l}" style="width:58px">`}<div>${other(x, k)}</div></td>`).join('')}
        ${['base', 'ot', 'night', 'holiday', 'late'].map(k => `<td class="r">${w(p[k])}</td>`).join('')}<td class="r"><b>${w(p.wage)}</b></td><td class="r" title="건강 ${w(p.health)} · 요양 ${w(p.care)} · 연금 ${w(p.pension)} · 산재 ${w(p.accident)} · 고용 ${w(p.employ)}">${w(p.ins)}</td><td class="r">${w(p.fee)}</td><td class="r"><b>${w(p.total)}</b>${x.now && x.now.days !== p.days ? `<div class="sub">오늘까지 ${w(x.now.total)}</div>` : ''}</td>
        ${r.billed == null ? '' : `<td class="r">${x.file ? w(x.file.total) : '—'}</td><td class="r">${d == null ? '—' : d ? `<b class="sub o">${d > 0 ? '+' : ''}${won(d)}</b>` : '0'}</td>`}<td class="wrap" style="min-width:320px">${x.warn.map(t => `<div class="sub o">${esc(t)}</div>`).join('') || '<span class="sub">없음</span>'}${x.unset && !done ? `<button type="button" class="btn sm" data-days style="margin-top:6px">결근·연차 고르기 (${x.unset}일)</button>` : ''}</td></tr>`; }).join('')}
      </tbody><tfoot><tr><td><b>합계</b></td>${QTY.map(([k]) => `<td class="r"><b>${n(sum(r.rows, x => x.qty[k]))}</b></td>`).join('')}${['base', 'ot', 'night', 'holiday', 'late', 'wage', 'ins', 'fee'].map(k => `<td class="r"><b>${w(sum(r.rows, x => x.pay[k]))}</b></td>`).join('')}<td class="r"><b>${won(T.supply)}</b></td>${r.billed == null ? '' : `<td class="r"><b>${won(r.billed)}</b></td><td class="r"><b>${won(diff)}</b></td>`}<td></td></tr></tfoot></table></div>
      <div class="card-b">${done ? (r.memo ? `<div>메모: ${esc(r.memo)}</div>` : '') : `<label class="field">메모<input class="inp" name="memo" maxlength="500" value="${esc(r.memo)}"></label><span class="sub">시간 칸을 비우면 흐린 숫자(${used})로 계산합니다. ERP 근태의 연장은 설문 요청사항에 적은 것만 하루 30분 단위로 세고, 토·일·휴무일에 나오면 휴일 1일로 봅니다.</span>`}</div></form></section>`
    : r.common && !lost.length ? '<section class="card"><div class="empty">이 달에 정산할 사람이 없습니다. 단가테이블에 인원을 넣어 주세요.</div></section>' : ''}
      ${r.out.length ? `<section class="card"><div class="card-h"><h2>이번 달에서 뺀 사람 ${r.out.length}명</h2><span class="sub">금액에 들어가지 않음. 출퇴근 기록은 그대로 있음</span></div><div class="card-b">${r.out.map(x => `<div style="display:flex;align-items:center;gap:10px"><b>${esc(x.name)}</b><span class="sub">출근 ${x.days}일</span>${done ? '' : `<button type="button" class="btn sm" data-back="${esc(x.key)}">되돌리기</button>`}</div>`).join('')}</div></section>` : ''}`;

    const $ = q => box.querySelector(q), A = q => actions.querySelector(q);
    if (r.rows.length) once(A('[data-xlsx]'), async () => sheet(r, ym));
    box.querySelectorAll('[data-days]').forEach(b => { b.onclick = () => dayModal(b.closest('[data-k]').dataset.k); });
    if (done) {
      once(A('[data-release]'), async () => { if (confirm(`${ymText(ym)} 도급비 확정을 풀까요?`)) { r = await api(`/outsource/${f.id}/release`, { method: 'POST', body: { ym } }); draw(); } });
      return;
    }
    A('[data-file]').onchange = async e => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        const p = readBill(await readBook(file));
        const m = p.ym || ym;
        if (m !== ym && !confirm(`${ymText(m)} 정산서입니다. ${ymText(m)}로 올릴까요?`)) return;
        const x = await api(`/outsource/${f.id}/import`, { method: 'POST', body: { ym: m, rows: p.rows } });
        toast(`${x.rows}명을 읽었습니다.${x.added.length ? ` 단가테이블에 새로 넣은 사람 ${x.added.length}명, 단가를 확인해 주세요.` : ''}`);
        go('bill', f.id, m);
      } catch (err) { fail(err); }
    };
    $('[data-add]')?.addEventListener('click', async () => {
      try {
        const v = (await api(`/outsource/${f.id}/rates`)).items.find(x => x.from_ym === r.from_ym);
        const names = [...r.only_scan.map(x => x.name), ...r.only_file];
        await api(`/outsource/${f.id}/rates`, { method: 'PUT', body: { from_ym: v.from_ym, common: v.data.common, people: [...v.data.people, ...names.filter((x, i) => names.indexOf(x) === i).map(name => ({ name, role: 'picker', since: ym }))] } });
        toast('넣었습니다. 단가와 입사일이 다른 사람은 단가테이블에서 고쳐 주세요.'); go();
      } catch (e) { fail(e); }
    });
    dirty = false;
    const put = async (path, body, msg) => { r = await api(`/outsource/${f.id}/${path}`, { method: 'PUT', body: { ym, ...body } }); draw(); toast(msg); };
    const row = b => r.rows.find(x => x.key === b.closest('[data-k]').dataset.k);
    const clean = () => !dirty || (toast('고친 시간을 먼저 저장해 주세요.', true), false);
    box.querySelectorAll('[data-back]').forEach(b => once(b, async () => { if (clean()) await put('skip', { key: b.dataset.back, out: 0 }, '되돌렸습니다.'); }));
    box.querySelectorAll('[data-skip]').forEach(b => once(b, async () => {
      const x = row(b), days = x.worked;
      if (clean() && confirm(`${x.name}: ${ymText(ym)} 도급비에서 뺄까요?\n${days ? `이 달에 ${days}일 출근한 기록이 있습니다. 빼면 이 사람의 도급비가 0원이 됩니다. 중간에 그만뒀으면 [퇴사일]을 적어 주세요.\n` : ''}이 달에서만 빠지고, 표 아래에서 되돌릴 수 있습니다.`)) await put('skip', { key: x.key, out: 1 }, '이번 달에서 뺐습니다.');
    }));
    box.querySelectorAll('[data-leave]').forEach(b => { b.onclick = () => { if (clean()) leave(row(b)); }; });
    const leave = x => {
      const on = x.rate.left_on;
      const m = modal(`${esc(x.name)} 퇴사일`, `<label class="field">마지막 근무일<input class="inp" type="date" name="left_on" value="${esc(on || x.seen || '')}"></label>
        <span class="sub">${x.seen ? `출근 기록이 있는 마지막 날은 ${esc(x.seen)}입니다. ` : '출근 기록이 없습니다. '}${r.common.fee_days ? '기본급과 관리비를' : '기본급을'} 이 날까지의 날짜만큼만 계산하고, 다음 달부터는 표에 나오지 않습니다. 단가테이블의 퇴사일에도 적힙니다.${r.edits[x.key]?.absent != null ? ' 직접 적은 결근 일수는 지우고 다시 셉니다.' : ''}</span>`,
      { footer: `${on ? '<button type="button" class="btn warn" data-none>퇴사일 지우기</button>' : ''}<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>` });
      const save = async v => { await put('leave', { key: x.key, left_on: v }, v ? '퇴사일을 적고 다시 계산했습니다.' : '퇴사일을 지웠습니다.'); m.close(); };
      once(m.el.querySelector('[data-ok]'), async () => { const v = m.el.querySelector('[name=left_on]').value; if (v) await save(v); else toast('마지막 근무일을 골라 주세요.', true); });
      if (on) once(m.el.querySelector('[data-none]'), () => save(''));
    };
    if (!r.rows.length) return;
    const form = $('[data-f]'), save = $('[data-save]');
    form.oninput = () => { dirty = true; save.disabled = false; };
    const store = async use => {
      const qty = {};
      form.querySelectorAll('[data-k]').forEach(tr => tr.querySelectorAll('[data-q]').forEach(i => { if (i.value.trim() !== '') (qty[tr.dataset.k] ??= {})[i.dataset.q] = i.value; }));
      r = await api(`/outsource/${f.id}/bill`, { method: 'PUT', body: { ym, use, qty, memo: form.memo.value } });
      draw(); toast('저장하고 다시 계산했습니다.');
    };
    form.onsubmit = e => { e.preventDefault(); store(r.use).catch(fail); };
    save.onclick = () => store(r.use).catch(fail);
    $('[data-use]')?.addEventListener('change', e => store(e.target.value).catch(fail));
    A('[data-confirm]').onclick = () => {
      if (dirty) return toast('고친 시간을 먼저 저장해 주세요.', true);
      const m = modal('도급비 확정', `<div>${ymText(ym)} ${esc(r.firm)} ${r.rows.filter(x => x.pay.total > 0).length}명, 공급가액 <b>${won(T.supply)}원</b>을 확정합니다. 부가세 ${won(T.vat)}원은 따로입니다. 이 화면은 돈을 이체하지 않습니다.</div>
        ${r.out.length ? `<div>이번 달에서 뺀 사람: ${r.out.map(x => `${esc(x.name)} (출근 ${x.days}일)`).join(', ')}</div>` : ''}
        ${sum(r.rows, x => x.unset) ? `<div class="notice">${icon.shield}<div><b>결근인지 연차인지 고르지 않은 날이 ${sum(r.rows, x => x.unset)}일 있습니다.</b><div>이대로 확정하면 모두 결근으로 계산합니다: ${r.rows.filter(x => x.unset).map(x => `${esc(x.name)} ${x.unset}일`).join(', ')}</div></div></div>` : ''}
        ${warn.length || lost.length ? `<div class="notice">${icon.shield}<div><b>확인할 것이 남아 있습니다.</b>${lost.length ? `<div>금액에서 빠진 사람: ${lost.map(esc).join(', ')}</div>` : ''}${warn.map(x => `<div>${esc(x.name)}: ${esc(x.warn.join(', '))}</div>`).join('')}</div></div>` : ''}`,
      { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>확정</button>' });
      once(m.el.querySelector('[data-ok]'), async () => { r = await api(`/outsource/${f.id}/confirm`, { method: 'POST', body: { ym, supply: T.supply } }); m.close(); draw(); toast('확정했습니다.'); });
    };
  }
}
const sum = (list, f) => list.reduce((a, x) => a + (Number(f(x)) || 0), 0);

/** 도급사 정산서에서 직원별 줄 읽기: '성명'과 '기본급' 칸이 있는 두 줄짜리 머리글 */
export function readBill(book) {
  const clean = v => String(v ?? '').replace(/\s/g, '');
  for (const s of book) {
    const h = s.rows.findIndex(r => r.some(c => clean(c) === '성명') && r.some(c => clean(c) === '기본급') && r.some(c => clean(c) === '시급'));
    if (h < 0) continue;
    const top = s.rows[h].map(clean), sub = (s.rows[h + 1] || []).map(clean);
    const at = (list, re, last) => { const i = list.map((c, k) => re.test(c) ? k : -1).filter(k => k >= 0); return (last ? i.at(-1) : i[0]) ?? -1; };
    // 총지급액계·관리비계는 같은 이름의 칸이 둘이고 뒤의 것이 실제 금액
    const col = { name: at(top, /^성명$/), hired_on: at(top, /^입사일$/), left_on: at(top, /^퇴사일$/), base: at(top, /^기본급$/), allow: at(top, /^직책수당$/), hourly: at(top, /^시급$/), fee: at(top, /^관리비계$/, true), total: at(top, /^총지급액계$/, true),
      absent: at(sub, /^결근$/), ot: at(sub, /^연장OT$/i), night: at(sub, /^심야(OT)?$/i), holiday: at(sub, /^휴일$/), late: at(sub, /^(지각·조퇴|조퇴·지각|지각\.조퇴|조퇴\.지각)$/) };
    if (['total', 'ot', 'holiday'].some(k => col[k] < 0)) throw new Error('정산서의 칸 이름이 다릅니다. "연장OT", "휴일", "총지급액계" 칸이 있어야 합니다.');
    const rows = [];
    for (const r of s.rows.slice(h + 2)) {
      if (!clean(r[col.name])) { if (rows.length) break; continue; }
      const x = {};
      for (const [k, i] of Object.entries(col)) {
        const v = i < 0 ? '' : String(r[i] ?? '').trim();
        x[k] = k === 'name' ? v : k.endsWith('_on') ? day(v) : v === '-' ? '' : v;
      }
      rows.push(x);
    }
    const t = s.rows.slice(0, h).flat().join(' ').match(/(20\d\d)\s*년\s*(\d{1,2})\s*월/);
    return { ym: t && `${t[1]}-${t[2].padStart(2, '0')}`, rows };
  }
  throw new Error('직원별 도급비 시트를 찾지 못했습니다. "성명", "기본급", "시급" 칸이 있는 정산서를 올려 주세요.');
}
/** 엑셀 날짜(일련번호 또는 글자) → YYYY-MM-DD */
function day(v) {
  if (/^\d{5}(\.\d+)?$/.test(v)) return new Date(Date.UTC(1899, 11, 30 + Math.floor(Number(v)))).toISOString().slice(0, 10);
  const m = v.match(/^(20\d\d)\D+(\d{1,2})\D+(\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : '';
}

/** 도급비 현황 엑셀. 도급사 [청구서] 시트와 같은 칸 순서, 합계는 수식 */
function sheet(r, ym) {
  const base = { sz: 9, bd: 'tttt', h: 'center' }, money = { ...base, f: '_-* #,##0_-;-* #,##0_-;_-* "-"_-;_-@_-' };
  const q = k => x => x.qty[k], p = k => x => x.pay[k];
  const cols = [['번호', (x, i) => i + 1], ['성명', x => x.name], ['구분', x => ROLES[x.rate.role] || ''], ['입사일', x => x.rate.hired_on || ''], ['퇴사일', x => x.rate.left_on || ''], ['기본급', x => x.rate.base, 1], ['조장 수당', x => x.rate.allow || 0, 1], ['시급', x => x.rate.hourly, 1],
    ['근무일', x => x.pay.days, 2], ['결근', q('absent'), 2], ['연차', x => x.leave || 0, 2], ['연장(시간)', q('ot'), 2], ['심야(시간)', q('night'), 2], ['휴일(일)', q('holiday'), 2], ['지각·조퇴(시간)', q('late'), 2],
    ['기본급 지급', p('base'), 1], ['연장수당', p('ot'), 1], ['심야수당', p('night'), 1], ['휴일수당', p('holiday'), 1], ['지각·조퇴 공제', p('late'), 1], ['지급액계', p('wage'), 1, ['기본급 지급', '지각·조퇴 공제']],
    ['건강보험', p('health'), 1], ['요양보험', p('care'), 1], ['국민연금', p('pension'), 1], ['산재보험', p('accident'), 1], ['고용보험', p('employ'), 1], ['간접비계', p('ins'), 1, ['건강보험', '고용보험']], ['관리비', p('fee'), 1], ['공급가액', p('total'), 1, 'total']];
  const L = name => colName(cols.findIndex(c => c[0] === name));
  const cell = (v, s, fx) => ({ v, s, ...(fx ? { fx } : {}) }), first = 4, end = first + r.rows.length - 1;
  const rows = [[cell(`${ymText(ym)} 도급비 현황 (${r.firm})`, { sz: 14, b: true })], [cell(`공급가액 ${won(r.total.supply)}원 · 부가세 ${won(r.total.vat)}원 · 합계 ${won(r.total.sum)}원${r.confirmed_at ? '' : ` · 확정 전${r.open ? ' (월말 예상)' : ''}`}`, { sz: 9 })],
    cols.map(([l]) => cell(l, { ...base, b: true, bg: 'B4C6E7' })),
    ...r.rows.map((x, i) => cols.map(([, g, m, fx]) => cell(g(x, i), m === 1 ? money : base, !fx ? null : fx === 'total' ? `${L('지급액계')}${first + i}+${L('간접비계')}${first + i}+${L('관리비')}${first + i}` : `SUM(${L(fx[0])}${first + i}:${L(fx[1])}${first + i})`))),
    cols.map(([l, g, m], i) => i === 1 ? cell('합계', { ...base, b: true }) : m && i > 7 ? cell(sum(r.rows, x => g(x)), { ...(m === 1 ? money : base), b: true }, `SUM(${colName(i)}${first}:${colName(i)}${end})`) : cell('', base))];
  download(makeFormBook([{ name: '도급비 현황', widths: cols.map(([l], i) => i ? 11.5 : 5), heights: Array(rows.length + 1).fill(20), merges: [], landscape: true, titles: 3, cells: [null, ...rows.map(x => [null, ...x])] }]), `도급비_${r.firm}_${ym}.xlsx`.replace(/[\\/:*?"<>|]/g, ' '));
}

/* ---------- 단가테이블 ---------- */
async function rates(box, actions, f, ym, go) {
  const r = await api(`/outsource/${f.id}/rates`);
  let cur = r.items.find(x => x.from_ym <= ym) || r.items.at(-1) || { from_ym: ym, data: { common: r.defaults, people: [] }, fresh: true };
  draw();

  function draw() {
    const c = cur.data.common;
    const row = (p = {}) => `<tr data-p><td><input class="inp sm" data-k="name" value="${esc(p.name || '')}" maxlength="80" aria-label="이름" style="width:110px"><input type="hidden" data-k="since" value="${esc(p.since || '')}"></td><td><select class="inp sm" data-k="role" aria-label="구분" style="width:90px">${options(Object.entries(ROLES).map(([id, name]) => ({ id, name })), p.role || 'picker')}</select></td>${[['hired_on', '입사일'], ['left_on', '퇴사일']].map(([k, l]) => `<td><input class="inp sm" type="date" data-k="${k}" value="${esc(p[k] || '')}" aria-label="${l}" style="width:140px"></td>`).join('')}
      ${OWN.map(k => `<td data-own><input class="inp sm num" data-k="${k}" data-won value="${comma(p[k])}" placeholder="${comma(c[k])}" inputmode="numeric" aria-label="${WON.find(x => x[0] === k)[1]}" style="width:110px"></td>`).join('')}<td><button type="button" class="btn sm" data-del aria-label="${esc(p.name || '')} 지우기">×</button></td></tr>`;
    actions.innerHTML = `<button type="button" class="btn" data-next${cur.fresh ? ' disabled' : ''}>새 적용월로 저장</button><button type="button" class="btn primary" data-save>저장</button>`;
    box.innerHTML = `${cur.fresh ? `<div class="notice navy">${icon.shield}<div>아직 단가테이블이 없습니다. 디앤비로지스 2026년 10월 정산서의 단가를 먼저 채워 두었으니 이 도급사에 맞게 고쳐 저장해 주세요.</div></div>` : ''}
      <form data-f style="display:flex;flex-direction:column;gap:16px">
      <section class="card"><div class="card-h"><h2>공통 단가</h2><span class="sub">조장은 조장 수당만 더해지고 나머지는 같습니다</span></div><div class="card-b">
        <div class="filters">${r.items.length ? `<label class="field">저장한 단가<select class="inp sm" data-v style="width:190px">${options(r.items.map(x => ({ id: x.from_ym, name: `${ymText(x.from_ym)}부터` })), cur.from_ym)}</select></label>` : ''}${r.items.length > 1 ? '<button type="button" class="btn sm" data-drop style="align-self:flex-end">이 단가 지우기</button>' : ''}</div>
        <div class="grid g3">${cur.fresh ? `<label class="field">적용 시작월<input class="inp sm" type="month" name="from_ym" value="${cur.from_ym}"></label>` : ''}${WON.map(([k, l]) => `<label class="field">${l}<span class="unit-wrap"><input class="inp sm num" name="${k}" data-won value="${comma(c[k])}" inputmode="numeric"><i>원</i></span></label>`).join('')}${PCT.map(([k, l, u]) => `<label class="field">${l}<span class="unit-wrap"><input class="inp sm num" name="${k}" value="${c[k]}" inputmode="decimal"><i>${u}</i></span></label>`).join('')}<label class="field">관리비 계산<select class="inp sm" name="fee_days">${options([{ id: 1, name: '근무일만큼 (결근·입사 전·퇴사 뒤는 뺌)' }, { id: 0, name: '한 달치 전액' }], c.fee_days)}</select></label></div>
        <span class="sub">공급가액 = 지급액(기본급 + 조장 수당을 근무일만큼 + 연장 + 심야 + 휴일 − 지각·조퇴) + 지급액의 보험 % + 관리비</span></div></section>
      <section class="card"><div class="card-h"><h2>인원</h2><span class="sub">${Object.entries(ROLES).map(([k, l]) => `${l} ${cur.data.people.filter(p => (p.role || 'picker') === k).length}명`).join(' · ')}</span><label class="sub" style="white-space:nowrap"><input type="checkbox" data-diff${cur.data.people.some(p => OWN.some(k => p[k] != null)) ? ' checked' : ''}> 사람마다 다른 단가</label><button type="button" class="btn sm" data-more>${icon.plus}인원 추가</button></div>
        <div class="scroll-x"><table class="t"><thead><tr><th>이름 (출퇴근 설문과 같게)</th><th>구분</th><th>입사일</th><th>퇴사일</th><th data-own>기본급</th><th data-own>시급</th><th data-own>휴일 1일</th><th data-own>관리비</th><th></th></tr></thead><tbody data-people>${cur.data.people.map(row).join('') || row()}</tbody></table></div>
        <div class="card-b"><span class="sub">그만둔 사람은 지우지 말고 퇴사일을 적어 주세요. [사람마다 다른 단가]의 칸을 비우면 공통 단가를 씁니다. 입사·퇴사한 달은 기본급을 날짜만큼만 계산하고, 관리비는 공통 단가의 [관리비 계산]을 따릅니다.</span></div></section></form>`;
    const $ = q => box.querySelector(q), form = $('[data-f]');
    const own = () => form.querySelectorAll('[data-own]').forEach(x => { x.hidden = !$('[data-diff]').checked; });
    // 끄면 칸만 숨기고 적은 값은 남김
    $('[data-diff]').onchange = own;
    own();
    showPerson(form.querySelectorAll('[data-p]'), tr => tr.querySelector('[data-k=name]').value, `${f.name} 단가테이블에 없습니다. [인원 추가]로 넣어 주세요.`);
    form.onsubmit = e => e.preventDefault();
    form.addEventListener('input', e => { if (e.target.matches('[data-won]') && !e.isComposing) liveComma(e.target); if (WON.some(([k]) => k === e.target.name)) form.querySelectorAll(`[data-people] [data-k=${e.target.name}]`).forEach(i => { i.placeholder = e.target.value; }); });
    form.addEventListener('click', e => { if (e.target.closest('[data-del]')) e.target.closest('tr').remove(); });
    $('[data-more]').onclick = () => { $('[data-people]').insertAdjacentHTML('beforeend', row()); own(); $('[data-people]').lastElementChild.querySelector('input').focus(); };
    $('[data-v]')?.addEventListener('change', e => { cur = r.items.find(x => x.from_ym === e.target.value); draw(); });
    $('[data-drop]')?.addEventListener('click', async () => {
      if (!confirm(`${ymText(cur.from_ym)}부터 쓰는 단가를 지울까요? 확정하지 않은 달은 그 전 단가로 다시 계산합니다.`)) return;
      try { await api(`/outsource/${f.id}/rates`, { method: 'DELETE', body: { from_ym: cur.from_ym } }); toast('지웠습니다.'); go(); } catch (e) { fail(e); }
    });
    const save = async from => {
      const v = formData(form), people = [...form.querySelectorAll('[data-p]')].map(tr => Object.fromEntries([...tr.querySelectorAll('[data-k]')].map(i => [i.dataset.k, i.value])));
      if (people.some(p => !p.name.trim() && Object.entries(p).some(([k, x]) => !['since', 'role'].includes(k) && x.trim()))) return toast('이름이 빈 줄이 있습니다.', true);
      await api(`/outsource/${f.id}/rates`, { method: 'PUT', body: { from_ym: from, common: v, people } });
      toast(`${ymText(from)}부터 쓰는 단가를 저장했습니다.`); go('rates', f.id, from);
    };
    const A = q => actions.querySelector(q);
    A('[data-save]').onclick = () => save(cur.fresh ? form.from_ym.value : cur.from_ym).catch(e => showErrors(form, e));
    A('[data-next]').onclick = () => {
      const m = modal('새 적용월로 저장', '<label class="field">적용 시작월<input class="inp" type="month" name="ym"></label><span class="sub">지금 화면의 단가를 이 달부터 씁니다. 그 전 달은 예전 단가 그대로입니다.</span>', { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
      const i = m.el.querySelector('[name=ym]');
      m.el.querySelector('[data-ok]').onclick = async () => {
        if (!i.value) return toast('적용 시작월을 골라 주세요.', true);
        if (r.items.some(x => x.from_ym === i.value) && !confirm(`${ymText(i.value)} 단가가 이미 있습니다. 바꿀까요?`)) return;
        m.close();
        try { await save(i.value); } catch (e) { showErrors(form, e); }
      };
    };
  }
}
