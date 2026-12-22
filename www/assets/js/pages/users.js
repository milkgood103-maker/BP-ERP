// 권한 관리: 사용자 계정 + 역할별 권한표(초안)
import { api, bindPhone, esc, formData, icon, lookups, mdhm, modal, options, showErrors, state, toast } from '../core.js';

const PERM_ROWS = [
  ['transport.dispatch.view', '배차 조회'], ['transport.dispatch.edit', '배차 등록·수정'], ['transport.dispatch.delete', '배차 삭제'],
  ['transport.amount.sale', '매출 금액 보기'], ['transport.amount.purchase', '매입 금액 보기'], ['transport.attachment.upload', '사진·인수증 업로드'],
  ['transport.settlement.view', '정산 조회'], ['transport.settlement.confirm', '정산 확정'], ['transport.settlement.unconfirm', '정산 확정 해제·확정 후 금액 수정'], ['transport.settlement.close', '월 마감'],
  ['master.view', '기준정보 조회'], ['master.edit', '기준정보 등록·수정'], ['users.manage', '사용자·권한 관리'],
];
const has = (list, p) => list.some(x => x === '*' || x === p || (x.endsWith('.*') && p.startsWith(x.slice(0, -1))));

export async function render(page, actions) {
  const L = await lookups();
  const [r, customers, carriers] = await Promise.all([api('/users'), api('/transport/customers'), api('/transport/carriers')]);
  actions.innerHTML = `<button type="button" class="btn primary" data-new>${icon.plus}사용자 추가</button>`;
  actions.querySelector('[data-new]').onclick = () => edit(null);
  const roles = Object.entries(r.roles);
  page.innerHTML = `
  <section class="card"><div class="card-h"><h2>사용자</h2><span class="sub">직원 · 외부 협력사 · 고객사 계정</span></div><div class="scroll-x">
  <table class="t"><thead><tr><th>이름</th><th>아이디</th><th>역할</th><th>소속</th><th>연락처</th><th>최근 로그인</th><th>상태</th></tr></thead><tbody>
  ${r.items.map(u => `<tr class="click" data-u="${u.id}"><td><b>${esc(u.name)}</b></td><td>${esc(u.login_id)}</td><td>${esc(r.roles[u.role] || u.role)}</td><td>${esc(u.partner_name || u.center_name || '—')}</td><td>${esc(u.phone || '—')}</td><td>${esc(mdhm(u.last_login_at) || '—')}</td><td>${u.active == 1 ? '<span class="pill green">사용</span>' : '<span class="pill">중지</span>'}</td></tr>`).join('')}
  </tbody></table></div></section>
  <section class="card"><div class="card-h"><h2>역할별 권한</h2><span class="pill orange">초안 · 확인 필요</span></div><div class="scroll-x">
  <table class="t"><thead><tr><th>권한</th>${roles.map(([, l]) => `<th style="text-align:center">${esc(l)}</th>`).join('')}</tr></thead><tbody>
  ${PERM_ROWS.map(([p, label]) => `<tr><td>${label}</td>${roles.map(([k]) => `<td style="text-align:center">${has(r.matrix[k] || [], p) ? '<span style="color:var(--navy);font-weight:700">●</span>' : '<span class="sub">—</span>'}</td>`).join('')}</tr>`).join('')}
  </tbody></table></div>
  <div class="card-b"><span class="sub">외부 협력사는 자기 회사에 배정된 배차와 운임만, 고객사는 자기 화물과 청구액만 봅니다. 권한 조정은 app/config/permissions.php 에서 합니다.</span></div></section>`;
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
    </form>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const f = m.el.querySelector('[data-f]');
    const sync = () => {
      const ext = f.role.value === 'carrier' || f.role.value === 'customer';
      m.el.querySelector('[data-partner]').hidden = !ext;
      m.el.querySelector('[data-center]').hidden = ext;
      f.partner_id.innerHTML = options((f.role.value === 'carrier' ? carriers : customers).items, u.partner_id, { empty: '선택' });
    };
    bindPhone(f.phone);
    f.role.onchange = sync; sync();
    m.el.querySelector('[data-ok]').onclick = async () => {
      try {
        if (u.id) await api(`/users/${u.id}`, { method: 'PUT', body: formData(f) });
        else await api('/users', { method: 'POST', body: formData(f) });
        m.close(); toast('저장했습니다.'); render(page, actions);
      } catch (err) { showErrors(f, err); }
    };
  }
}
