// 권한 관리: 사용자 계정 + 직급별·직원별 권한 (수정은 대표만, 12-22 사용자)
import { RULE } from '../account.js';
import { companiesModal } from '../companies.js';
import { isMobile } from '../mobile.js';
import { api, bindPhone, esc, fail, formData, icon, lookups, mdhm, modal, nameOptions, options, phoneNo, saveStaff, showErrors, state, toast } from '../core.js';

const PERM_ROWS = [
  ['transport.dispatch.view', '배차 조회'], ['transport.dispatch.edit', '배차 등록·수정'], ['transport.dispatch.delete', '배차 삭제'],
  ['transport.amount.sale', '매출 금액 보기'], ['transport.amount.purchase', '매입 금액 보기'], ['transport.attachment.upload', '사진·인수증 업로드'], ['transport.rate.edit', '수송 단가 등록·수정'],
  ['transport.settlement.view', '정산 조회'], ['transport.settlement.confirm', '정산 확정'], ['transport.settlement.unconfirm', '정산 확정 해제·확정 후 금액 수정'], ['transport.settlement.close', '월 마감'],
  ['quote.view', '견적 조회'], ['quote.edit', '견적 등록·수정'], ['quote.cost', '견적 원가·손익, 협력사 견적 보기'], ['quote.delete', '견적 삭제'], ['quote.unconfirm', '견적 확정 풀기'],
  ['contract.view', '계약 조회 (고객사 단가·계약 구조)'], ['contract.cost', '계약 하불 단가·손익 보기'], ['contract.edit', '계약 등록·수정 (하불 단가 보기도 켜야 함)'], ['contract.delete', '계약 삭제'],
  ['settle.view', '정산 검증 조회 (하불 단가 보기도 켜야 함)'], ['settle.edit', '정산 원자료 올리기·주문 처리'], ['settle.confirm', '정산 확정'], ['settle.unconfirm', '정산 확정 해제'],
  ['fault.view', '귀책 관리 조회 (배상·청구 금액 포함)'], ['fault.edit', '귀책 등록·수정·삭제'],
  ['attendance.view', '근태 관리 보기 (전 직원 출퇴근)'], ['attendance.edit', '근태 시트 연결·판정 기준·근무지 위치·출퇴근 승인'], ['payroll.manage', '급여 관리·도급 관리 (전 직원 급여 보기·설정·확정)'],
  ['payslip.view', '급여명세서 전 직원 보기 (공개한 명세서만)'],
  ['crew.manage', '설치팀 정산 (팀별 지급액 보기·입력·확정, 연도별 누계)'],
  ['supply.request', '비품 요청·도착 확인 (금액은 안 보임)'], ['supply.manage', '비품 구매 입력·비용 보기·품목 관리'], ['supply.login', '비품 쇼핑몰 아이디·패스워드 보기'],
  ['inout.view', '입출고 관리 보기'], ['inout.edit', '입출고 등록·수정·완료 처리'], ['inout.amount', '입출고 단가·금액 보기와 입력'],
  ['expense.view', '지출 관리 보기'], ['expense.edit', '지출 등록·수정·삭제'], ['profit.view', '손익 관리 보기 (센터별 급여 합계 포함)'], ['profit.edit', '손익 나누는 기준 정하기'],
  ['master.view', '기준정보 조회'], ['master.edit', '기준정보 등록·수정'], ['users.manage', '사용자 계정 관리'],
];
const has = (list, p) => list.some(x => x === '*' || x === p || (x.endsWith('.*') && p.startsWith(x.slice(0, -1))));

export async function render(page, actions) {
  const L = await lookups();
  const [r, wait, customers, carriers] = await Promise.all([api('/users'), api('/signups'), api('/transport/customers'), api('/transport/carriers')]);
  actions.innerHTML = `<button type="button" class="btn" data-companies>소속 목록</button><button type="button" class="btn primary" data-new>${icon.plus}사용자 추가</button>`;
  actions.querySelector('[data-new]').onclick = () => edit(null);
  actions.querySelector('[data-companies]').onclick = () => companiesModal(() => render(page, actions));
  const roles = Object.entries(r.roles);
  const canEdit = !!r.can_edit_permissions;
  const lock = u => Number(u.locked) ? ' <span class="pill orange">잠김</span>' : Number(u.waiting) ? ' <span class="pill orange">잠시 잠김</span>' : '';
  const status = u => (u.active == 1 ? '<span class="pill green">사용</span>' : '<span class="pill">중지</span>') + lock(u);
  const where = u => u.partner_name || u.company || u.center_name || '—';
  page.innerHTML = `
  ${wait.items.length ? `<section class="card"><div class="card-h"><h2>새로 가입한 사람</h2><span class="pill orange">${wait.items.length}</span></div><div class="card-b"><p class="sub" style="margin:0 0 10px">지금은 본인 출퇴근과 추가 근무 신청만 할 수 있습니다. 누구인지 확인하면 그동안 찍은 출퇴근이 직원의 근태와 급여로 이어집니다.</p><div class="m-list">${wait.items.map(s => `<div class="m-card" data-wait="${s.id}"><span class="m-row"><b class="m-cust">${esc(s.name)}${Number(s.locked) ? ' <span class="pill orange">잠김</span>' : ''}</b><span class="sub">${esc(mdhm(s.created_at))} 가입</span></span>
    <span>${esc(phoneNo(s.phone))}${Number(s.punches) ? ` <span class="sub">· 출퇴근 ${s.punches}번 찍음</span>` : ''}</span>
    ${[s.same_phone && `ERP 아이디 ${s.same_phone}의 연락처와 같은 번호입니다. 같은 사람이면 그 아이디로 로그인하게 하고 여기서는 막아 주세요.`, s.same_name && `같은 이름의 사용자가 있습니다(${s.same_name}).`].filter(Boolean).map(t => `<span class="sub o">${esc(t)}</span>`).join('')}
    ${Object.keys(s.matches || {}).length ? '<b class="sub" style="color:var(--navy)">등록해 둔 직원과 번호나 이름이 같습니다. 확인하고 연결해 주세요.</b>' : ''}
    ${s.in_sheet ? '<span class="sub">출퇴근 설문에 같은 이름의 기록이 있습니다.</span>' : ''}
    <span class="m-row" style="justify-content:flex-end;gap:8px">${Number(s.locked) ? `<button type="button" class="btn" data-open="${s.id}">잠금 풀기</button>` : ''}<button type="button" class="btn" data-no="${s.id}">사용 막기</button><button type="button" class="btn primary" data-yes="${s.id}">확인하고 연결</button></span></div>`).join('')}</div></div></section>` : ''}
  ${wait.blocked.length ? `<details class="card" style="padding:12px 16px"><summary>사용을 막은 가입 ${wait.blocked.length}명</summary><div class="m-list" style="margin-top:10px">${wait.blocked.map((s, i) => `<div class="m-card"><span class="m-row"><span><b>${esc(s.name)}</b> ${esc(phoneNo(s.phone))}</span><button type="button" class="btn sm" data-allow="${i}">${s.kind === 'user' ? '다시 쓰게 하기' : '다시 가입할 수 있게'}</button></span></div>`).join('')}</div></details>` : ''}
  <section class="card"><div class="card-h"><h2>사용자</h2><span class="sub">직원 · 외부 협력사 · 고객사 계정</span></div>${isMobile() ? `<div class="card-b m-list">${r.items.map(u => `<button type="button" class="m-card" data-u="${u.id}"><span class="m-row"><b class="m-cust">${esc(u.name)}</b><span>${status(u)}</span></span><span class="sub">${esc([r.roles[u.role] || u.role, where(u), u.login_id].join(' · '))}</span></button>`).join('')}</div>` : `<div class="scroll-x">
  <table class="t"><thead><tr><th>이름</th><th>아이디</th><th>역할</th><th>소속</th><th>연락처</th><th>최근 로그인</th><th>상태</th></tr></thead><tbody>
  ${r.items.map(u => `<tr class="click" data-u="${u.id}"><td><b>${esc(u.name)}</b></td><td>${esc(u.login_id)}</td><td>${esc(r.roles[u.role] || u.role)}${u.custom ? ' <span class="tag">개별 권한</span>' : ''}</td><td>${esc(where(u))}</td><td>${esc(u.phone || '—')}</td><td>${esc(mdhm(u.last_login_at) || '—')}</td><td>${status(u)}</td></tr>`).join('')}
  </tbody></table></div>`}</section>
  <section class="card" data-matrix><div class="card-h"><h2>직급별 권한</h2>${canEdit ? '<span class="sub">대표만 바꿀 수 있습니다 · 칸을 누르고 [직급 권한 저장]</span>' : '<span class="sub">권한 변경은 대표만 할 수 있습니다</span>'}</div><div class="scroll-x">
  <table class="t"><thead><tr><th>권한</th>${roles.map(([k, l]) => `<th style="text-align:center">${esc(l)}${r.role_custom.includes(k) ? `<br><span class="tag">변경됨</span>${canEdit ? ` <button type="button" class="btn link sm" data-reset-role="${k}">기본값</button>` : ''}` : ''}</th>`).join('')}</tr></thead><tbody>
  ${PERM_ROWS.map(([p, label]) => `<tr><td>${label}</td>${roles.map(([k]) => {
    const on = has(r.matrix[k] || [], p), locked = k === 'ceo' || (r.external_keys[k] && !r.external_keys[k].includes(p));
    return `<td style="text-align:center">${canEdit && !locked ? `<input type="checkbox" data-rp="${k}|${p}"${on ? ' checked' : ''}>` : on ? '<span style="color:var(--navy);font-weight:700">●</span>' : '<span class="sub">—</span>'}</td>`;
  }).join('')}</tr>`).join('')}
  </tbody></table></div>
  <div class="card-b" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">${canEdit ? '<button type="button" class="btn primary" data-save-roles>직급 권한 저장</button>' : ''}<span class="sub">대표는 항상 모든 권한을 가집니다. 도급사와 임시직은 처음에 본인 출퇴근만 되고, 배차·사진·비품 요청·입출고·기준정보만 켤 수 있습니다. 협력사는 매입 금액만, 고객사는 매출 금액만 켤 수 있습니다(자기 회사 배차만 봄). 직원 한 사람만 다르게 주려면 위 사용자 줄을 눌러 [이 직원만 따로]를 고르세요.</span></div></section>`;
  page.querySelector('[data-save-roles]')?.addEventListener('click', async () => {
    try {
      for (const [k] of roles) {
        if (k === 'ceo') continue;
        const list = [...page.querySelectorAll(`[data-rp^="${k}|"]`)].filter(c => c.checked).map(c => c.dataset.rp.split('|')[1]);
        const before = (r.matrix[k] || []).filter(p => PERM_ROWS.some(([x]) => x === p));
        if (list.slice().sort().join() === before.slice().sort().join()) continue;
        await api('/permissions', { method: 'PUT', body: { scope: 'role', target: k, permissions: list } });
      }
      toast('직급 권한을 저장했습니다.'); render(page, actions);
    } catch (e) { fail(e); }
  });
  page.querySelectorAll('[data-reset-role]').forEach(b => b.onclick = async () => {
    if (!confirm(`${r.roles[b.dataset.resetRole]} 권한을 처음 기본값으로 되돌릴까요?`)) return;
    try { await api('/permissions', { method: 'PUT', body: { scope: 'role', target: b.dataset.resetRole, permissions: null } }); toast('기본값으로 되돌렸습니다.'); render(page, actions); } catch (e) { fail(e); }
  });
  page.querySelectorAll('[data-u]').forEach(tr => tr.onclick = () => edit(r.items.find(u => String(u.id) === tr.dataset.u)));

  const act = async (path, done) => { try { await api(path, { method: 'POST', body: {} }); toast(done); window.dispatchEvent(new Event('bp:overtime')); render(page, actions); } catch (e) { fail(e); } };
  page.querySelectorAll('[data-no]').forEach(b => { b.onclick = () => {
    const s = wait.items.find(x => String(x.id) === b.dataset.no);
    if (confirm(`${s.name} 님의 사용을 막을까요?\n바로 로그아웃되고, 이 번호로 다시 가입할 수 없습니다. 나중에 다시 풀 수 있습니다.`)) act(`/signups/${s.id}/block`, '사용을 막았습니다.');
  }; });
  page.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => act(`/users/${b.dataset.open}/unlock`, '잠금을 풀었습니다.'); });
  page.querySelectorAll('[data-allow]').forEach(b => { b.onclick = () => { const s = wait.blocked[b.dataset.allow]; act(`/signups/${s.id}/${s.kind === 'user' ? 'allow' : 'release'}`, '풀었습니다.'); }; });
  page.querySelectorAll('[data-yes]').forEach(b => { b.onclick = () => link(wait.items.find(x => String(x.id) === b.dataset.yes)); });

  const staffRoles = roles.filter(([k]) => !['carrier', 'customer'].includes(k) && (k !== 'ceo' || state.user.role === 'ceo'));
  function link(s) {
    const found = Object.entries(s.matches || {}), sure = found.find(([, how]) => how === 'phone')?.[0] || '';
    const staff = wait.staff || [], HOW = { phone: '번호 같음', name: '이름만 같음' };
    const m = modal(`${s.name} 님은 누구인가요?`, `<form class="grid" data-f>
      ${staff.length ? `<label class="field" style="grid-column:1 / -1">등록한 직원 가운데 연결할 사람<select class="inp" name="staff_id">${options([...staff].sort((x, y) => !!s.matches[y.id] - !!s.matches[x.id]).map(x => ({ id: x.id, name: [x.name, x.company, x.phone && phoneNo(x.phone), HOW[s.matches[x.id]]].filter(Boolean).join(' · ') })).concat({ id: 'new', name: '등록한 직원이 아님 (새 직원으로 추가)' }), sure || '', sure ? {} : { empty: '골라 주세요' })}</select></label><span class="sub" data-linked style="grid-column:1 / -1"></span>` : ''}
      <label class="field">직급<select class="inp" name="role">${options([...staffRoles].reverse().map(([id, name]) => ({ id, name })), 'worker')}</select></label>
      <span class="sub">직급은 나중에 사용자 수정에서 바꿀 수 있습니다. 매니저 이상은 처음 로그인할 때 8자 이상 비밀번호로 바꿔야 메뉴가 열립니다.</span>
      <label class="field">소속<select class="inp" name="company">${nameOptions(wait.companies, '', '선택 안 함')}</select></label>
      <label class="field">근태 관리 이름<input class="inp" name="attendance_name"></label>
      <span class="sub">출퇴근 설문에 적는 이름과 같으면 기록이 한 사람으로 이어집니다. 같은 이름이 둘이면 "홍길동B"처럼 구분하세요.</span></form>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>확인</button>' });
    const f = m.el.querySelector('[data-f]');
    // 연결할 직원을 고르면 등록할 때 정한 직급·소속·근태 이름을 가져옴
    const fill = () => {
      const x = staff.find(v => String(v.id) === f.staff_id?.value);
      f.role.value = x?.role || 'worker';
      f.company.innerHTML = nameOptions(wait.companies, x?.company || s.company || (s.sheet_company === '없음' ? '' : s.sheet_company), '선택 안 함');
      f.attendance_name.value = x ? x.attendance_name || x.name : s.name;
      const note = m.el.querySelector('[data-linked]');
      if (note) note.innerHTML = !x ? '' : `이 직원의 근태와 급여가 가입한 계정으로 이어지고, 공개한 급여명세서도 볼 수 있게 됩니다. <b>번호 인증이 없으니 본인이 가입했는지 확인하고 연결해 주세요.</b>${s.matches[x.id] === 'phone' ? '' : ` <b class="sub o">등록된 번호와 다릅니다(가입한 번호 ${esc(phoneNo(s.phone))}).</b>`}`;
    };
    if (f.staff_id) f.staff_id.onchange = fill;
    fill();
    m.el.querySelector('[data-ok]').onclick = async () => {
      try { if (f.staff_id && !f.staff_id.value) { showErrors(f, { fields: { staff_id: '연결할 직원을 고르거나 새 직원을 골라 주세요.' }, message: '입력값을 확인하세요.' }); return; }
        await api(`/signups/${s.id}/link`, { method: 'POST', body: formData(f) }); m.close(); toast(`${s.name} 님을 확인했습니다.`); window.dispatchEvent(new Event('bp:overtime')); render(page, actions); } catch (e) { showErrors(f, e); }
    };
  }

  function edit(u) {
    u = u || { active: 1, role: 'manager' };
    const m = modal(u.id ? '사용자 수정' : '사용자 추가', `<form class="grid g2" data-f>
      <label class="field">이름<input class="inp" name="name" value="${esc(u.name || '')}"></label>
      <label class="field">아이디<input class="inp" name="login_id" value="${esc(u.login_id || '')}" autocomplete="off"></label>
      <label class="field">역할<select class="inp" name="role">${options(roles.filter(([k]) => u.id === state.user.id ? k === u.role : k !== 'ceo' || state.user.role === 'ceo').map(([id, name]) => ({ id, name })), u.role)}</select></label>
      <label class="field">${u.id ? '새 비밀번호 (바꿀 때만)' : '비밀번호'}<input class="inp" name="password" type="password" autocomplete="new-password"><span class="sub" data-rule></span></label>
      <label class="field" data-partner>소속 회사<select class="inp" name="partner_id"></select></label>
      <label class="field" data-center>센터<select class="inp" name="center_id">${options(L.centers, u.center_id, { empty: '—' })}</select></label>
      <label class="field">연락처<input class="inp" name="phone" value="${esc(u.phone || '')}"></label>
      <label class="field">상태<select class="inp" name="active"><option value="1"${u.active == 1 ? ' selected' : ''}>사용</option><option value="0"${u.active == 1 ? '' : ' selected'}>중지 (로그인 차단)</option></select></label>
      ${u.id && 'attendance_name' in u ? `<label class="field" data-staff>소속<select class="inp" name="company">${nameOptions(wait.companies, u.company, '선택 안 함')}</select></label><label class="field" data-staff>근태 관리 이름<input class="inp" name="attendance_name" value="${esc(u.attendance_name || '')}" placeholder="비우면 ${esc(u.name)}"></label>` : ''}
    </form>${lock(u) ? '<div class="notice"><div>비밀번호를 여러 번 틀려 잠긴 계정입니다. <button type="button" class="btn sm" data-unlock>잠금 풀기</button></div></div>' : ''}${canEdit && u.id && u.role !== 'ceo' ? `<div data-up style="margin-top:14px;border-top:1px solid var(--line,#E5E7EB);padding-top:12px">
      <div style="display:flex;gap:16px;align-items:center;margin-bottom:8px"><b>권한</b>
        <label style="display:flex;gap:6px;align-items:center"><input type="radio" name="pmode" value="role"${u.custom ? '' : ' checked'}> 직급 기본 따름</label>
        <label style="display:flex;gap:6px;align-items:center"><input type="radio" name="pmode" value="user"${u.custom ? ' checked' : ''}> 이 직원만 따로</label></div>
      <div class="grid g2" data-plist style="gap:4px 16px">${PERM_ROWS.filter(([p]) => !r.external_keys[u.role] || r.external_keys[u.role].includes(p)).map(([p, label]) => `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-pp="${p}"${has(u.permissions || [], p) ? ' checked' : ''}> ${label}</label>`).join('')}</div>
      <p class="sub" style="margin:6px 0 0">역할을 바꾸면 저장 후 다시 열어 권한을 확인하세요.</p></div>` : ''}`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const f = m.el.querySelector('[data-f]');
    const sync = () => {
      const ext = f.role.value === 'carrier' || f.role.value === 'customer';
      m.el.querySelector('[data-partner]').hidden = !ext;
      m.el.querySelector('[data-center]').hidden = ext;
      m.el.querySelectorAll('[data-staff]').forEach(x => { x.hidden = ext; });
      m.el.querySelector('[data-rule]').textContent = RULE(f.role.value);
      f.partner_id.innerHTML = options((f.role.value === 'carrier' ? carriers : customers).items, u.partner_id, { empty: '선택' });
    };
    const up = m.el.querySelector('[data-up]');
    if (up) {
      const pm = () => { const own = up.querySelector('[name=pmode]:checked').value === 'user'; up.querySelectorAll('[data-pp]').forEach(c => { c.disabled = !own; }); };
      up.querySelectorAll('[name=pmode]').forEach(x => x.onchange = pm); pm();
    }
    bindPhone(f.phone);
    m.el.querySelector('[data-unlock]')?.addEventListener('click', async () => { try { await api(`/users/${u.id}/unlock`, { method: 'POST', body: {} }); m.close(); toast('잠금을 풀었습니다.'); render(page, actions); } catch (e) { fail(e); } });
    f.role.onchange = sync; sync();
    m.el.querySelector('[data-ok]').onclick = async () => {
      try {
        if (u.id) {
          await saveStaff(`/users/${u.id}`, 'PUT', formData(f));
          const up = m.el.querySelector('[data-up]');
          if (up && f.role.value === u.role) {
            const mode = up.querySelector('[name=pmode]:checked').value;
            const list = [...up.querySelectorAll('[data-pp]')].filter(c => c.checked).map(c => c.dataset.pp);
            if (mode === 'user') await api('/permissions', { method: 'PUT', body: { scope: 'user', target: u.id, permissions: list } });
            else if (u.custom) await api('/permissions', { method: 'PUT', body: { scope: 'user', target: u.id, permissions: null } });
          }
        }
        else await saveStaff('/users', 'POST', formData(f));
        m.close(); toast('저장했습니다.'); render(page, actions);
      } catch (err) { showErrors(f, err); }
    };
  }
}
