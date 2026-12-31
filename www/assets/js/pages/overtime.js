// 추가 근무·토요일(휴일) 근무 신청 (12-23 사용자: 신청 → 수석 승인, 대표 참조. 승인된 것만 계산). PC 와 휴대폰이 같은 화면을 씀
import { tr } from '../i18n.js';
import { api, d, esc, fail, formData, icon, md, mdhm, modal, options, showErrors, toast } from '../core.js';

const WEEK = '일월화수목금토';
const STATUS = { wait: ['승인 대기', 'navy'], approved: ['승인', 'green'], rejected: ['반려', 'orange'], canceled: ['신청 취소', ''] };
const day = s => `${md(`${s} 00:00:00`)} (${WEEK[d(`${s} 00:00:00`).getDay()]})`;
const dur = m => [Math.floor(m / 60) && `${Math.floor(m / 60)}시간`, m % 60 && `${m % 60}분`].filter(Boolean).join(' ');
const TABS = [['wait', '승인 대기'], ['', '모두'], ['mine', '내 신청']];

/** rest: 출퇴근 화면의 [이의 신청]에서 온 날짜와 시간 (예: 2026-12-31/1500/1700) */
export async function render(page, actions, rest = []) {
  const r = await api('/attendance/overtime');
  const again = async msg => { await render(page, actions); if (msg) toast(msg); window.dispatchEvent(new Event('bp:overtime')); };
  let tab = r.all ? 'wait' : 'mine';

  actions.innerHTML = `${r.can_set ? '<button type="button" class="btn" data-start>적용 시작일</button>' : ''}<button type="button" class="btn primary" data-new>${icon.plus}근무 신청</button>`;
  actions.querySelector('[data-new]').onclick = () => apply();
  actions.querySelector('[data-start]')?.addEventListener('click', startDate);

  const rule = !r.start ? `아직 적용 시작일이 없어 지금까지처럼 설문에 적은 추가 근무로 계산합니다.${r.can_set ? ' [적용 시작일]을 정하면 그날부터 승인된 것만 계산합니다.' : ''}`
    : `${esc(r.start)}부터 승인된 추가 근무와 토요일·휴일 근무만 계산합니다. 실제로 일한 시간과 겹치는 만큼만 인정됩니다.`;
  page.innerHTML = `<div class="notice navy">${icon.clock}<div>${rule}${r.role === 'ceo' ? ' 승인은 수석이 하고, 대표님은 모든 신청과 결과를 봅니다. 수석 본인의 신청은 대표님이 승인합니다.' : ''}</div></div>
    ${r.unapproved.length ? `<section class="card"><div class="card-h"><h2>미승인 근무</h2><span class="pill orange">${r.unapproved.length}</span></div>
      <div class="card-b m-list"><span class="sub">승인 없이 일한 시간이라 급여에 들어가지 않았습니다. 필요한 근무였다면 뒤늦게라도 승인할 수 있습니다.</span>${r.unapproved.map((x, i) => `<div class="m-card"><span class="m-row"><b class="m-cust">${r.all ? `${esc(x.name)} · ` : ''}${day(x.date)}</b><b>${dur(x.over)}</b></span><span class="sub">출근 ${esc(x.in)} · 퇴근 ${esc(x.out)}${x.off ? ' · 토요일·휴일 근무' : ''}</span>
        ${x.user_id === r.me || r.approver ? `<span class="m-row ot-acts"><button type="button" class="btn" data-late="${i}">${x.user_id === r.me && r.role !== 'ceo' ? '뒤늦게 신청' : '확인하고 승인'}</button></span>` : ''}</div>`).join('')}</div></section>` : ''}
    <section class="card"><div class="card-h"><h2>신청 내역</h2><span class="sub">최근 60일</span></div><div class="card-b">
      ${r.all ? `<div class="seg" role="group" aria-label="보기" style="align-self:flex-start">${TABS.map(([k, l]) => `<button type="button" data-tab="${k}">${l}</button>`).join('')}</div>` : ''}
      <div class="m-list" data-list></div></div></section>`;
  page.querySelectorAll('[data-late]').forEach(b => { b.onclick = () => apply(r.unapproved[b.dataset.late]); });
  page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { tab = b.dataset.tab; draw(); }; });
  draw();
  if (/^\d{4}-\d\d-\d\d$/.test(rest[0]) && [rest[1], rest[2]].every(t => /^\d{4}$/.test(t))) {
    history.replaceState(null, '', '#/overtime');
    apply(null, { date: rest[0], from: rest[1].replace(/(..)$/, ':$1'), to: rest[2].replace(/(..)$/, ':$1') });
  }

  function draw() {
    page.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === tab));
    const list = r.items.filter(x => (tab === 'wait' ? x.status === 'wait' : tab === 'mine' ? x.user_id === r.me : true));
    const box = page.querySelector('[data-list]');
    box.innerHTML = list.map(card).join('') || `<div class="empty">${tab === 'wait' ? '승인을 기다리는 신청이 없습니다.' : '신청한 근무가 없습니다.'}</div>`;
    box.querySelectorAll('[data-do]').forEach(b => { b.onclick = () => act(b, b.dataset.do, list.find(x => x.id === Number(b.dataset.id))); });
  }

  function card(x) {
    const [label, color] = STATUS[x.status];
    const btn = (k, l, c = '') => `<button type="button" class="btn${c}" data-do="${k}" data-id="${x.id}">${l}</button>`;
    const buttons = x.status === 'wait' ? (x.can_decide ? btn('reject', '반려') + btn('approve', '승인', ' primary') : '') + (x.user_id === r.me ? btn('cancel', '신청 취소') : '')
      : x.status === 'approved' && x.can_decide ? btn('revoke', '승인 취소') : '';
    return `<div class="m-card"><span class="m-row"><b class="m-cust">${r.all ? `${esc(x.name)} · ` : ''}${day(x.date)}</b><span class="pill ${color}">${label}</span></span>
      <b>${esc(x.from)} ~ ${esc(x.to)}</b><span>${esc(x.reason)}</span>
      <span class="sub">${esc(mdhm(x.created_at))} ${x.by ? `${esc(x.by)}이(가) 대신 신청` : '신청'}${x.decided_at && x.status !== 'canceled' ? ` · ${esc(mdhm(x.decided_at))} ${esc(x.decided_by || '')} ${label}` : ''}</span>
      ${x.answer ? `<span class="o" style="color:var(--orange)">사유: ${esc(x.answer)}</span>` : ''}${buttons ? `<span class="m-row ot-acts">${buttons}</span>` : ''}</div>`;
  }

  async function act(b, action, x) {
    if (action === 'reject' || action === 'revoke') return refuse(action, x);
    if (action === 'cancel' && !confirm(tr('이 신청을 취소할까요?'))) return;
    b.disabled = true;
    try { await api(`/attendance/overtime/${x.id}`, { method: 'POST', body: { action } }); await again(action === 'approve' ? '승인했습니다.' : '신청을 취소했습니다.'); } catch (e) { b.disabled = false; fail(e); }
  }

  function refuse(action, x) {
    const word = action === 'reject' ? '반려' : '승인 취소';
    const m = modal(`${x.name} ${day(x.date)} ${word}`, `<label class="field">직원이 볼 사유<input class="inp" name="answer" maxlength="300"></label>`,
      { footer: `<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>${word}</button>` });
    m.el.querySelector('[data-ok]').onclick = async e => {
      e.target.disabled = true;
      try { await api(`/attendance/overtime/${x.id}`, { method: 'POST', body: { action, answer: m.el.querySelector('[name=answer]').value } }); m.close(); await again(`${word}했습니다.`); } catch (err) { e.target.disabled = false; showErrors(m.el, err); }
    };
  }

  /** late: 미승인 근무 한 줄. 승인하는 사람이 열면 바로 승인됨 */
  function apply(late, first = late) {
    const forOther = late && late.user_id !== r.me, direct = late && (forOther || r.role === 'ceo');
    const m = modal(late ? `${late.name} ${day(late.date)} 근무` : '추가 근무 신청', `<form style="display:contents">
      ${!late && r.approver ? `<label class="field">직원<select class="inp" name="user_id">${options(r.people, r.me)}</select></label>` : ''}
      <label class="field">날짜<input type="date" class="inp" name="date" value="${esc(first?.date || r.today)}"${late ? ' readonly' : ''}></label>
      <div class="grid g2"><label class="field">시작 시각<input type="time" class="inp" name="from" value="${esc(first?.from || '')}"></label><label class="field">끝 시각<input type="time" class="inp" name="to" value="${esc(first?.to || '')}"></label></div>
      <label class="field">사유<input class="inp" name="reason" maxlength="300" placeholder="${first && !late ? '예: 급한 입고로 15시부터 작업' : '예: 물량이 많아 상차 마무리'}"></label>
      <p class="sub" style="margin:0">평일은 근무조가 시작하기 전이나 끝난 뒤의 시간만, 토요일·휴일은 일할 시간 전체를 적어 주세요. 자정을 넘기면 시작한 날짜로 신청합니다.</p></form>`,
    { footer: `<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>${direct ? '승인' : '신청'}</button>` });
    const send = async () => {
      const ok = m.el.querySelector('[data-ok]');
      if (ok.disabled) return;
      ok.disabled = true;
      try {
        const done = await api('/attendance/overtime', { method: 'POST', body: { ...formData(m.el.querySelector('form')), ...(late ? { user_id: late.user_id } : {}), approve: direct ? 1 : 0 } });
        m.close(); await again(done.status === 'approved' ? '승인했습니다.' : '신청했습니다. 승인되면 계산에 들어갑니다.');
      } catch (e) { ok.disabled = false; showErrors(m.el, e); }
    };
    m.el.querySelector('[data-ok]').onclick = send;
    m.el.querySelector('form').onsubmit = e => { e.preventDefault(); send(); };
  }

  function startDate() {
    const m = modal('적용 시작일', `<label class="field">이 날부터 승인된 것만 계산<input type="date" class="inp" name="start" min="${esc(r.today)}" value="${esc(r.start || '')}"></label>
      <p class="sub" style="margin:0;line-height:1.6">그 전 날짜는 지금까지처럼 설문에 적은 대로 계산합니다. 비워 두면 적용하지 않습니다. ERP에 로그인하는 우리 직원에게만 적용되고, 도급사 직원과 임시직은 지금 방식 그대로입니다. 휴일은 급여 관리에 등록한 휴무일을 따릅니다.</p>`,
    { footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>저장</button>' });
    m.el.querySelector('[data-ok]').onclick = async () => {
      const start = m.el.querySelector('[name=start]').value;
      if (r.start && r.start <= r.today && start !== r.start && !confirm(tr('이미 적용 중인 날짜를 바꾸면 확정하지 않은 급여가 다시 계산됩니다. 바꿀까요?'))) return;
      try { await api('/attendance/overtime/start', { method: 'PUT', body: { start } }); m.close(); await again('저장했습니다.'); } catch (e) { showErrors(m.el, e); }
    };
  }
}
