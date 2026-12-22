// 권한 관리: 사용자 계정 + 직급별·직원별 권한 (수정은 대표만, 12-22 사용자)
import { api, bindPhone, esc, fail, formData, icon, lookups, mdhm, modal, options, showErrors, state, toast } from '../core.js';

const PERM_ROWS = [
  ['transport.dispatch.view', '배차 조회'], ['transport.dispatch.edit', '배차 등록·수정'], ['transport.dispatch.delete', '배차 삭제'],
  ['transport.amount.sale', '매출 금액 보기'], ['transport.amount.purchase', '매입 금액 보기'], ['transport.attachment.upload', '사진·인수증 업로드'], ['transport.rate.edit', '수송단가 등록·수정'],
  ['transport.settlement.view', '정산 조회'], ['transport.settlement.confirm', '정산 확정'], ['transport.settlement.unconfirm', '정산 확정 해제·확정 후 금액 수정'], ['transport.settlement.close', '월 마감'],
  ['quote.view', '견적 조회'], ['quote.edit', '견적 등록·수정'], ['quote.cost', '견적 원가·손익 보기'], ['quote.delete', '견적 삭제'], ['quote.unconfirm', '견적 확정 풀기'],
  ['contract.view', '계약 조회 (고객사 단가·계약 구조)'], ['contract.cost', '계약 하불 단가·손익 보기'], ['contract.edit', '계약 등록·수정 (하불 단가 보기도 켜야 함)'], ['contract.delete', '계약 삭제'],
  ['settle.view', '정산검증 조회 (하불 단가 보기도 켜야 함)'], ['settle.edit', '정산 원자료 올리기·주문 처리'], ['settle.confirm', '정산 확정'], ['settle.unconfirm', '정산 확정 해제'],
  ['attendance.view', '근태현황 보기 (전 직원 출퇴근)'], ['attendance.edit', '근태 시트 연결·판정 기준'],
  ['master.view', '기준정보 조회'], ['master.edit', '기준정보 등록·수정'], ['users.manage', '사용자 계정 관리'],
];
const has = (list, p) => list.some(x => x === '*' || x === p || (x.endsWith('.*') && p.startsWith(x.slice(0, -1))));

export async function render(page, actions) {
  const L = await lookups();
  const [r, customers, carriers] = await Promise.all([api('/users'), api('/transport/customers'), api('/transport/carriers')]);
  actions.innerHTML = `<button type="button" class="btn primary" data-new>${icon.plus}사용자 추가</button>`;
  actions.querySelector('[data-new]').onclick = () => edit(null);
  const roles = Object.entries(r.roles);
  const canEdit = !!r.can_edit_permissions;
  page.innerHTML = `
  <section class="card"><div class="card-h"><h2>사용자</h2><span class="sub">직원 · 외부 협력사 · 고객사 계정</span></div><div class="scroll-x">
  <table class="t"><thead><tr><th>이름</th><th>아이디</th><th>역할</th><th>소속</th><th>연락처</th><th>최근 로그인</th><th>상태</th></tr></thead><tbody>
  ${r.items.map(u => `<tr class="click" data-u="${u.id}"><td><b>${esc(u.name)}</b></td><td>${esc(u.login_id)}</td><td>${esc(r.roles[u.role] || u.role)}${u.custom ? ' <span class="tag">개별 권한</span>' : ''}</td><td>${esc(u.partner_name || u.center_name || '—')}</td><td>${esc(u.phone || '—')}</td><td>${esc(mdhm(u.last_login_at) || '—')}</td><td>${u.active == 1 ? '<span class="pill green">사용</span>' : '<span class="pill">중지</span>'}</td></tr>`).join('')}
  </tbody></table></div></section>
  <section class="card" data-matrix><div class="card-h"><h2>직급별 권한</h2>${canEdit ? '<span class="sub">대표만 바꿀 수 있습니다 · 칸을 누르고 [직급 권한 저장]</span>' : '<span class="sub">권한 변경은 대표만 할 수 있습니다</span>'}</div><div class="scroll-x">
  <table class="t"><thead><tr><th>권한</th>${roles.map(([k, l]) => `<th style="text-align:center">${esc(l)}${r.role_custom.includes(k) ? `<br><span class="tag">변경됨</span>${canEdit ? ` <button type="button" class="btn link sm" data-reset-role="${k}">기본값</button>` : ''}` : ''}</th>`).join('')}</tr></thead><tbody>
  ${PERM_ROWS.map(([p, label]) => `<tr><td>${label}</td>${roles.map(([k]) => {
    const on = has(r.matrix[k] || [], p), locked = k === 'ceo' || (r.external_keys[k] && !r.external_keys[k].includes(p));
    return `<td style="text-align:center">${canEdit && !locked ? `<input type="checkbox" data-rp="${k}|${p}"${on ? ' checked' : ''}>` : on ? '<span style="color:var(--navy);font-weight:700">●</span>' : '<span class="sub">—</span>'}</td>`;
  }).join('')}</tr>`).join('')}
  </tbody></table></div>
  <div class="card-b" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">${canEdit ? '<button type="button" class="btn primary" data-save-roles>직급 권한 저장</button>' : ''}<span class="sub">대표는 항상 모든 권한을 가집니다. 협력사는 매입 금액만, 고객사는 매출 금액만 켤 수 있습니다(자기 회사 배차만 봄). 직원 한 사람만 다르게 주려면 위 사용자 줄을 눌러 [이 직원만 따로]를 고르세요.</span></div></section>`;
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

  function edit(u) {
    u = u || { active: 1, role: 'manager' };
    const m = modal(u.id ? '사용자 수정' : '사용자 추가', `<form class="grid g2" data-f>
      <label class="field">이름<input class="inp" name="name" value="${esc(u.name || '')}"></label>
      <label class="field">아이디<input class="inp" name="login_id" value="${esc(u.login_id || '')}" autocomplete="off"></label>
      <label class="field">역할<select class="inp" name="role">${options(roles.filter(([k]) => k !== 'ceo' || state.user.role === 'ceo').map(([id, name]) => ({ id, name })), u.role)}</select></label>
      <label class="field">${u.id ? '새 비밀번호 (바꿀 때만)' : '비밀번호 (8자 이상)'}<input class="inp" name="password" type="password" autocomplete="new-password"></label>
      <label class="field" data-partner>소속 회사<select class="inp" name="partner_id"></select></label>
      <label class="field" data-center>센터<select class="inp" name="center_id">${options(L.centers, u.center_id, { empty: '—' })}</select></label>
      <label class="field">연락처<input class="inp" name="phone" value="${esc(u.phone || '')}"></label>
      <label class="field">상태<select class="inp" name="active"><option value="1"${u.active == 1 ? ' selected' : ''}>사용</option><option value="0"${u.active == 1 ? '' : ' selected'}>중지 (로그인 차단)</option></select></label>
    </form>${canEdit && u.id && u.role !== 'ceo' ? `<div data-up style="margin-top:14px;border-top:1px solid var(--line,#E5E7EB);padding-top:12px">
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
      f.partner_id.innerHTML = options((f.role.value === 'carrier' ? carriers : customers).items, u.partner_id, { empty: '선택' });
    };
    const up = m.el.querySelector('[data-up]');
    if (up) {
      const pm = () => { const own = up.querySelector('[name=pmode]:checked').value === 'user'; up.querySelectorAll('[data-pp]').forEach(c => { c.disabled = !own; }); };
      up.querySelectorAll('[name=pmode]').forEach(x => x.onchange = pm); pm();
    }
    bindPhone(f.phone);
    f.role.onchange = sync; sync();
    m.el.querySelector('[data-ok]').onclick = async () => {
      try {
        if (u.id) {
          await api(`/users/${u.id}`, { method: 'PUT', body: formData(f) });
          const up = m.el.querySelector('[data-up]');
          if (up && f.role.value === u.role) {
            const mode = up.querySelector('[name=pmode]:checked').value;
            const list = [...up.querySelectorAll('[data-pp]')].filter(c => c.checked).map(c => c.dataset.pp);
            if (mode === 'user') await api('/permissions', { method: 'PUT', body: { scope: 'user', target: u.id, permissions: list } });
            else if (u.custom) await api('/permissions', { method: 'PUT', body: { scope: 'user', target: u.id, permissions: null } });
          }
        }
        else await api('/users', { method: 'POST', body: formData(f) });
        m.close(); toast('저장했습니다.'); render(page, actions);
      } catch (err) { showErrors(f, err); }
    };
  }
}
