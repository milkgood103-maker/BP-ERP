// 사용자 관리
import { api, card, esc, field, modal, opts, pill, run, select, state, table, toast, values } from '../core.js';
import { download, makeXlsx } from '../xlsx.js';

export async function render({ page, acts }) {
  const { rows, companies, centers } = await api('/users'), grant = Object.entries(state.user.grant).map(([id, name]) => ({ id, name }));
  acts.innerHTML = `<button type="button" class="btn" data-xlsx>엑셀 받기</button>${grant.length ? '<button type="button" class="btn go" data-new>사용자 등록</button>' : ''}`;
  acts.querySelector('[data-new]')?.addEventListener('click', () => form(null));
  acts.querySelector('[data-xlsx]').onclick = () => download(makeXlsx([['아이디', '사용자명', '전화번호', '권한', '센터', '업체', '사용 여부', '생성일', '종료일', '등록자'],
    ...rows.map(r => [r.login_id, r.name, r.phone, r.role_label, r.center_name, r.company_name, r.active ? '사용' : '종료', r.created_at.slice(0, 10), r.ended_at?.slice(0, 10), r.created_by_name])], { sheet: '사용자' }), '사용자.xlsx');
  page.innerHTML = card(`사용자 ${rows.length}명`, table([['아이디'], ['사용자명'], ['전화번호'], ['권한'], ['센터'], ['업체'], ['상태'], ['생성일'], ['등록자']], rows.map(r => `<tr class="${r.active ? '' : 'off'}">
    <td>${r.editable ? `<button type="button" class="link" data-id="${r.id}">${esc(r.login_id)}</button>` : esc(r.login_id)}</td><td>${esc(r.name)}</td><td class="nw">${esc(r.phone)}</td><td>${pill(r.role_label, ['head', 'manager'].includes(r.role) ? 'navy' : ['op', 'field'].includes(r.role) ? '' : 'teal')}</td>
    <td>${esc(r.center_name)}</td><td>${esc(r.company_name)}</td><td>${!r.active ? pill('종료') : Number(r.locked) ? pill('잠김', 'orange') : Number(r.must_change) ? pill('첫 로그인 전') : pill('사용', 'green')}</td><td class="nw">${esc(r.created_at.slice(0, 10))}</td><td>${esc(r.created_by_name)}</td></tr>`)));
  page.querySelectorAll('[data-id]').forEach(b => { b.onclick = () => form(rows.find(r => r.id == b.dataset.id)); });

  function form(r) {
    const m = modal(r ? `${r.name} (${r.login_id})` : '사용자 등록', `<div class="form">
      ${r ? '' : field('아이디', 'login_id', '', { attr: 'autocomplete="off" placeholder="영문·숫자 6자리 이상"' })}${field('사용자명', 'name', r?.name)}${field('전화번호', 'phone', r?.phone)}
      ${select('권한', 'role', opts(grant, r?.role, r ? null : '고르세요'))}${select('센터', 'center_id', opts(centers, r?.center_id ?? (centers.length === 1 ? centers[0].id : ''), '없음'))}<div class="field" data-company></div>
      ${field(r ? '새 비밀번호 (바꿀 때만)' : '첫 비밀번호', 'password', '', { type: 'password', cls: 'w2', attr: 'autocomplete="new-password" placeholder="영문, 숫자, 특수기호를 섞어 8자 이상"' })}
      ${r ? select('사용 여부', 'active', opts([{ id: 1, name: '사용' }, { id: 0, name: '종료' }], r.active)) : ''}</div>
      <div class="note">비밀번호를 정해 주면 본인이 처음 로그인할 때 새 비밀번호로 바꿉니다.</div>`, { foot: `${r && Number(r.locked) ? '<button type="button" class="btn" data-unlock>잠금 풀기</button>' : ''}<button type="button" class="btn go" data-save>저장</button>` });
    // 고객사·협력사 계정은 그 구분의 업체만 고름
    const box = m.el.querySelector('[data-company]'), role = m.el.querySelector('[name=role]');
    const fill = () => {
      const kind = { customer: 'customer', partner: 'partner' }[role.value], list = companies.filter(c => !kind || c.kind === kind);
      box.innerHTML = `${kind === 'partner' ? '협력사' : '고객사'}<select name="company_id" aria-label="업체">${opts(list.filter(c => kind || c.kind === 'customer'), r?.company_id ?? (list.length === 1 && kind ? list[0].id : ''), kind ? '고르세요' : '없음')}</select>`;
    };
    role.onchange = fill; fill();
    m.el.querySelector('[data-unlock]')?.addEventListener('click', e => run(e.target, async () => { await api(`/users/${r.id}/unlock`, { method: 'POST' }); m.close(); toast('잠금을 풀었습니다.'); render({ page, acts }); }));
    m.el.querySelector('[data-save]').onclick = e => run(e.target, async () => {
      const v = values(m.el);
      if (r) v.active = Number(v.active);
      await api(r ? `/users/${r.id}` : '/users', { method: r ? 'PUT' : 'POST', body: v });
      m.close(); toast('저장했습니다.'); render({ page, acts });
    }, m.el);
  }
}
