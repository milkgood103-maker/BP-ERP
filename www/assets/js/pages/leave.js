// 연차·휴가 신청 (12-29: 신청 → 수석·대표 승인 → 급여의 유급일). PC 와 휴대폰이 같은 화면을 씀
import { api, d, esc, fail, formData, icon, md, mdhm, modal, options, showErrors, toast } from '../core.js';

const WEEK = '일월화수목금토';
const STATUS = { wait: ['승인 대기', 'navy'], approved: ['승인', 'green'], rejected: ['반려', 'orange'], canceled: ['신청 취소', ''] };
const day = s => `${md(`${s} 00:00:00`)}(${WEEK[d(`${s} 00:00:00`).getDay()]})`;
const span = x => (x.from_on === x.to_on ? day(x.from_on) : `${day(x.from_on)} ~ ${day(x.to_on)}`);
const KIND = { regular: '정규직', outsource: '도급사' };
const n = v => String(Math.round(v * 10) / 10);

export async function render(page, actions) {
  const r = await api('/attendance/leave');
  const again = async msg => { await render(page, actions); if (msg) toast(msg); window.dispatchEvent(new Event('bp:overtime')); };
  let tab = r.all ? 'wait' : 'mine';
  const mine = r.balances.find(b => b.user_id === r.me);
  const people = r.balances.filter(b => b.user_id), can = r.able || (r.approver && people.length);
  actions.innerHTML = can ? `<button type="button" class="btn primary" data-new>${icon.plus}휴가 신청</button>` : '';
  if (can) actions.querySelector('[data-new]').onclick = apply;

  const box = b => `<section class="kpis" aria-label="내 연차"><div class="kpi dark"><span class="l">남은 연차</span><span class="v">${b.term ? n(b.term.left) : '—'}<small> 일</small></span><span class="sub">${b.term ? `${esc(b.term.to)}까지${b.term.wait ? ` · 승인 대기 ${n(b.term.wait)}일` : ''}` : '입사일이 없어 계산하지 못합니다'}</span></div>
    <div class="kpi"><span class="l">받은 연차</span><span class="v">${b.term ? n(b.term.given + b.term.adjust) : '—'}<small> 일</small></span><span class="sub">${b.term ? `${esc(b.term.from)}부터${b.term.years ? ` · ${b.term.years}년 근속` : ' · 1년 미만은 한 달에 1일'}` : ''}</span></div>
    <div class="kpi"><span class="l">쓴 연차</span><span class="v">${b.term ? n(b.term.used) : '—'}<small> 일</small></span><span class="sub">반차는 0.5일</span></div></section>`;
  const soon = r.items.filter(x => x.status === 'approved' && x.to_on >= r.today).sort((a, b) => a.from_on.localeCompare(b.from_on));
  page.innerHTML = `${mine && r.role !== 'ceo' ? box(mine) : ''}${!r.able && !r.all ? `<div class="notice navy">${icon.doc}<div>연차·휴가는 정규직과 도급사 직원만 신청합니다. 구분이 다르게 되어 있으면 관리자에게 말씀해 주세요.</div></div>` : ''}
    ${r.all && soon.length ? `<section class="card"><div class="card-h"><h2>쉬는 사람</h2><span class="sub">오늘부터</span></div><div class="card-b" style="display:flex;gap:6px;flex-wrap:wrap;flex-direction:row">${soon.slice(0, 30).map(x => `<span class="pill${x.from_on <= r.today ? ' orange' : ''}">${esc(x.name)} ${span(x)} ${esc(r.kinds[x.kind])}</span>`).join('')}</div></section>` : ''}
    <section class="card"><div class="card-h"><h2>신청 내역</h2><span class="sub">최근 1년</span></div><div class="card-b">
      ${r.all ? `<div class="seg" role="group" aria-label="보기" style="align-self:flex-start">${[['wait', '승인 대기'], ['', '모두'], ['mine', '내 신청']].map(([k, l]) => `<button type="button" data-tab="${k}">${l}</button>`).join('')}</div>` : ''}<div class="m-list" data-list></div></div></section>
    ${r.all ? `<section class="card"><div class="card-h"><h2>직원별 연차</h2><span class="sub">정규직과 도급사 · 입사일 기준 · 1년 미만은 한 달 개근마다 1일(11일까지), 1년부터 15일, 3년부터 2년마다 1일씩 더해 25일까지</span></div><div class="scroll-x"><table class="t"><thead><tr><th>직원</th><th>구분</th><th>입사일</th><th>연차 기간</th><th class="r">받음</th><th class="r">고침</th><th class="r">씀</th><th class="r">남음</th><th></th></tr></thead><tbody>
      ${r.balances.map((b, i) => (b.term ? `<tr><td><b>${esc(b.name)}</b></td><td>${KIND[b.kind]}</td><td>${esc(b.hired_on)}</td><td>${esc(b.term.from)} ~ ${esc(b.term.to)}</td><td class="r">${b.term.given}</td><td class="r">${b.term.adjust ? (b.term.adjust > 0 ? '+' : '') + n(b.term.adjust) : ''}</td><td class="r">${n(b.term.used)}${b.term.wait ? `<div class="sub">대기 ${n(b.term.wait)}</div>` : ''}</td><td class="r"><b${b.term.left < 0 ? ' style="color:var(--orange)"' : ''}>${n(b.term.left)}</b></td>`
        : `<tr><td><b>${esc(b.name)}</b></td><td>${KIND[b.kind]}</td><td colspan="6" class="sub">${b.user_id ? '직원 등록' : '도급 관리의 단가테이블'}에 입사일을 적으면 나옵니다</td>`) + `<td class="r">${b.can_edit && b.term ? `<button type="button" class="btn sm" data-adj="${i}">날수 고치기</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
      <div class="card-b"><span class="sub">개근과 80% 출근은 채운 것으로 보고 계산합니다. 달리 줘야 하면 [날수 고치기]로 맞춰 주세요. 못 쓴 연차의 수당은 계산하지 않습니다.${r.balances.some(b => b.kind === 'outsource') ? ' 도급사 직원의 쓴 날에는 도급 관리에서 연차로 고른 날도 들어갑니다. 직원 등록이 없는 도급사 직원의 연차는 도급 관리에서 골라 주세요.' : ''}</span>${r.unknown.length ? `<div class="notice">${icon.shield}<div>구분을 몰라 빠진 직원: <b>${r.unknown.map(esc).join(', ')}</b>. 급여 관리에서 직원 구분을 고르면 정규직과 도급사만 여기에 나옵니다.</div></div>` : ''}</div></section>` : ''}`;
  page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { tab = b.dataset.tab; draw(); }; });
  page.querySelectorAll('[data-adj]').forEach(b => { b.onclick = () => adjust(r.balances[b.dataset.adj]); });
  draw();

  function draw() {
    page.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === tab));
    const list = r.items.filter(x => (tab === 'wait' ? x.status === 'wait' : tab === 'mine' ? x.user_id === r.me : true)), el = page.querySelector('[data-list]');
    const btn = (x, k, l, c = '') => `<button type="button" class="btn${c}" data-do="${k}" data-id="${x.id}">${l}</button>`;
    el.innerHTML = list.map(x => {
      const [label, color] = STATUS[x.status], t = r.balances.find(b => b.user_id === x.user_id)?.term, less = x.status === 'wait' && ['annual', 'half'].includes(x.kind) && t && x.from_on <= t.to && t.left < x.days;
      const buttons = x.status === 'wait' ? (x.can_decide ? btn(x, 'reject', '반려') + btn(x, 'approve', '승인', ' primary') : '') + (x.user_id === r.me ? btn(x, 'cancel', '신청 취소') : '') : x.status === 'approved' && x.can_decide ? btn(x, 'revoke', '승인 취소') : '';
      return `<div class="m-card"><span class="m-row"><b class="m-cust">${r.all ? `${esc(x.name)} · ` : ''}${span(x)}</b><span class="pill ${color}">${label}</span></span><b>${esc(r.kinds[x.kind])} ${n(x.days)}일</b>${x.reason ? `<span>${esc(x.reason)}</span>` : ''}
        ${less ? `<span style="color:var(--orange)">남은 연차 ${n(t.left)}일보다 많습니다</span>` : ''}<span class="sub">${esc(mdhm(x.created_at))} ${x.by ? `${esc(x.by)}이(가) 대신 넣음` : '신청'}${x.decided_at && x.status !== 'canceled' ? ` · ${esc(mdhm(x.decided_at))} ${esc(x.decided_name || '')} ${label}` : ''}</span>
        ${x.answer ? `<span style="color:var(--orange)">사유: ${esc(x.answer)}</span>` : ''}${buttons ? `<span class="m-row ot-acts">${buttons}</span>` : ''}</div>`;
    }).join('') || `<div class="empty">${tab === 'wait' ? '승인을 기다리는 신청이 없습니다.' : '신청한 휴가가 없습니다.'}</div>`;
    el.querySelectorAll('[data-do]').forEach(b => { b.onclick = () => act(b, b.dataset.do, list.find(x => x.id === Number(b.dataset.id))); });
  }
  async function act(b, action, x) {
    if (action === 'reject' || action === 'revoke') {
      const word = action === 'reject' ? '반려' : '승인 취소';
      return form(`${x.name} ${span(x)} ${word}`, '<label class="field">직원이 볼 사유<input class="inp" name="answer" maxlength="300"></label>', word, v => api(`/attendance/leave/${x.id}`, { method: 'POST', body: { action, ...v } }).then(() => `${word}했습니다.`));
    }
    if (action === 'cancel' && !confirm('이 신청을 취소할까요?')) return;
    b.disabled = true;
    try { await api(`/attendance/leave/${x.id}`, { method: 'POST', body: { action } }); await again(action === 'approve' ? '승인했습니다.' : '신청을 취소했습니다.'); } catch (e) { b.disabled = false; fail(e); }
  }
  function form(title, html, label, send) {
    const m = modal(title, `<form style="display:flex;flex-direction:column;gap:14px">${html}</form>`, { footer: `<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>${label}</button>` });
    const f = m.el.querySelector('form'), ok = m.el.querySelector('[data-ok]');
    const go = async () => { if (ok.disabled) return; ok.disabled = true; try { const msg = await send(formData(f)); m.close(); await again(msg); } catch (e) { ok.disabled = false; showErrors(f, e); } };
    ok.onclick = go; f.onsubmit = e => { e.preventDefault(); go(); };
    return m;
  }
  function apply() {
    const m = form('휴가 신청', `${r.approver ? `<label class="field">직원<select class="inp" name="user_id">${options(people.map(b => ({ id: b.user_id, name: b.name })), r.able ? r.me : people[0].user_id)}</select></label>` : ''}
      <label class="field">종류<select class="inp" name="kind">${Object.entries(r.kinds).map(([k, l]) => `<option value="${k}">${esc(l)}${{ paid: ' (경조사 등, 연차에서 안 뺌)', unpaid: ' (급여에서 빠짐)', half: ' (0.5일)' }[k] || ''}</option>`).join('')}</select></label>
      <div class="grid g2"><label class="field">시작하는 날<input type="date" class="inp" name="from" value="${esc(r.today)}"></label><label class="field" data-to>끝나는 날<input type="date" class="inp" name="to" value="${esc(r.today)}"></label></div>
      <span class="sub" data-count></span><label class="field">사유<input class="inp" name="reason" maxlength="300" placeholder="연차는 비워도 됩니다. 반차는 오전·오후를 적어 주세요"></label>
      ${r.approver ? `<label class="ck" data-direct><input type="checkbox" name="approve"> 바로 승인</label>` : ''}`, '신청', v => api('/attendance/leave', { method: 'POST', body: v }).then(x => (x.status === 'approved' ? '승인했습니다.' : '신청했습니다.')));
    const f = m.el.querySelector('form'), el = f.elements, off = new Set(r.holidays);
    const show = e => {
      const half = el.kind.value === 'half', who = Number(el.user_id?.value || r.me);
      f.querySelector('[data-to]').hidden = half;
      if (e?.target === el.from && el.to.value < el.from.value) el.to.value = el.from.value;
      let c = 0;
      for (let t = d(`${el.from.value} 00:00:00`), end = half ? el.from.value : el.to.value, i = 0; el.from.value && i < 60; i++, t.setDate(t.getDate() + 1)) {
        const s = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
        if (s > end) break;
        if (t.getDay() % 6 && !off.has(s)) c++;
      }
      const t = r.balances.find(b => b.user_id === who)?.term;
      f.querySelector('[data-count]').textContent = `쉬는 평일 ${half ? c * 0.5 : c}일${t && ['annual', 'half'].includes(el.kind.value) ? ` · 남은 연차 ${n(t.left)}일` : ''}. 주말과 휴무일은 빼고 셉니다.`;
      const direct = f.querySelector('[data-direct]');
      if (direct) direct.hidden = who === r.me && r.role !== 'ceo';
    };
    f.onchange = show; show();
  }
  function adjust(b) {
    const m = form(`${b.name} 연차 날수 고치기`, `${b.adjusts.length ? `<div class="m-list">${b.adjusts.map(a => `<div class="m-card"><span class="m-row"><b>${esc(a.on_date)} · ${a.days > 0 ? '+' : ''}${n(a.days)}일</b><button type="button" class="btn sm" data-drop="${a.id}">지우기</button></span><span class="sub">${esc(a.memo)} · ${esc(a.by || '')}</span></div>`).join('')}</div>` : ''}
      <div class="grid g2"><label class="field">날수<input class="inp" name="days" inputmode="text" placeholder="이미 쓴 날은 -3"></label><label class="field">날짜<input type="date" class="inp" name="on_date" value="${esc(r.today)}"></label></div><label class="field">까닭<input class="inp" name="memo" maxlength="200" placeholder="예: ERP 쓰기 전에 쓴 연차"></label><span class="sub">날짜가 든 연차 기간(지금은 ${esc(b.term.from)} ~ ${esc(b.term.to)})에 반영됩니다.</span>`, '저장', v => api('/attendance/leave/adjust', { method: 'POST', body: { ...v, user_id: b.user_id, key: b.key } }).then(() => '저장했습니다.'));
    m.el.querySelectorAll('[data-drop]').forEach(x => { x.onclick = async () => { if (!confirm('이 기록을 지울까요?')) return; try { await api(`/attendance/leave/adjust/${x.dataset.drop}`, { method: 'DELETE' }); m.close(); await again('지웠습니다.'); } catch (e) { fail(e); } }; });
  }
}
