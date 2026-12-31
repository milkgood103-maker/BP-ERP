// 직원 등록 (12-23 사용자): 가입 전에 직원을 먼저 등록하고, 가입하면 [권한 관리]에서 확인하고 연결. 급여·주민번호는 급여 관리에서
import { addCompany, companiesModal } from '../companies.js';
import { api, bindPhone, can, esc, fail, formData, icon, lookups, modal, nameOptions, options, phoneNo, saveStaff, showErrors, state, toast, today } from '../core.js';
import { LIMITED } from '../account.js';
import { assignModal, assignedText, shiftSetup } from '../shift-setup.js';
import { photoBox, photoCount } from '../photo-box.js';
import { profileFields } from '../signature.js';

/** 근무연수 (12-23 사용자). 입사한 날부터 오늘까지, 퇴사일이 있으면 그날까지 일한 것으로 셈. 예) 2024-09-18 → 2026-12-23 = 2년 3개월 5일 */
export function tenure(from, left, now = today()) {
  if (!from) return '';
  if (from > now) return '입사 전';
  const day = 86400000, [y, m, d] = from.split('-').map(Number), gone = left && left < now;
  const end = Date.parse(gone ? left : now) + (gone ? day : 0); // 퇴사일은 마지막으로 일한 날이라 하루를 넣음
  const at = k => Date.UTC(y, m - 1 + k, Math.min(d, new Date(Date.UTC(y, m + k, 0)).getUTCDate())); // k개월 뒤 같은 날 (없으면 그달 말일)
  let k = 0;
  while (at(k + 1) <= end) k++;
  const days = Math.round((end - at(k)) / day);
  return [k >= 12 && `${Math.floor(k / 12)}년`, k % 12 && `${k % 12}개월`, (days || !k) && `${days}일`].filter(Boolean).join(' ');
}

const filter = { q: '', state: 'all' };
/** 퇴사가 진행된 직원(퇴사일이 적힌 사람, 그다음 퇴사 처리된 사람)은 맨 아래 (12-31 사용자). 나머지 순서는 서버가 준 소속 순 그대로 */
export const leavingRank = u => !u.active ? 2 : u.left_on ? 1 : 0;

export async function render(page, actions) {
  // 근무조 지정은 근태를 고칠 수 있는 직원만
  const [r, L, A] = await Promise.all([api('/staff'), lookups(), can('attendance.edit') ? api('/attendance/assign').catch(e => { fail(e); return null; }) : null]);
  const reload = () => render(page, actions);
  actions.innerHTML = `${A ? `<button type="button" class="btn" data-shifts>${icon.clock}근무조 관리</button>` : ''}<button type="button" class="btn" data-companies>소속 목록</button><button type="button" class="btn primary" data-new>${icon.plus}직원 등록</button>`;
  actions.querySelector('[data-shifts]')?.addEventListener('click', () => shiftSetup(reload).catch(fail));
  actions.querySelector('[data-companies]').onclick = () => companiesModal(reload);
  actions.querySelector('[data-new]').onclick = () => edit({});
  const count = { all: r.items.length, on: r.items.filter(u => u.active).length, before: r.items.filter(u => u.active && u.no_login).length, off: r.items.filter(u => !u.active).length };
  page.innerHTML = `${r.waiting ? `<a class="notice navy" href="#/users" style="text-decoration:none">${icon.shield}<div><b>새로 가입한 사람 ${r.waiting}명</b>이 있습니다. 눌러서 누구인지 확인하고 등록한 직원과 연결해 주세요.</div></a>` : ''}
  ${r.missing.length ? `<section class="card"><div class="card-h"><h2>미등록 출퇴근 이름 ${r.missing.length}명</h2><span class="sub">최근 60일 · 누르면 등록</span></div><div class="card-b"><div style="display:flex;gap:8px;flex-wrap:wrap">${r.missing.map((x, i) => `<button type="button" class="btn sm" data-miss="${i}" style="flex:none">+ ${esc(x.name)}${x.company ? ` <span class="sub">${esc(x.company)}</span>` : ''}</button>`).join('')}</div></div></section>` : ''}
  <section class="card"><div class="card-h"><h2>직원</h2><span class="pill">사진 등록 ${r.items.filter(u => u.active && (u.photos || u.files)).length}/${count.on}명</span><button type="button" class="btn sm" data-bulk disabled>고른 직원 소속 바꾸기</button>${A ? '<button type="button" class="btn sm" data-assign disabled>고른 직원 구분·근무조</button>' : ''}<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input class="inp sm" type="search" data-q placeholder="이름, 사원번호, 소속, 연락처" aria-label="직원 찾기" value="${esc(filter.q)}" style="width:230px">
    <div class="seg" role="group" aria-label="상태">${[['all', `전체 ${count.all}`], ['on', `재직 ${count.on}`], ['before', `가입 전 ${count.before}`], ['off', `퇴사 ${count.off}`]].map(([k, l]) => `<button type="button" data-s="${k}">${l}</button>`).join('')}</div></div></div>
  <div class="scroll-x"><table class="t"><thead><tr><th><input type="checkbox" data-all aria-label="모두 고르기"></th><th>이름</th><th>사원번호</th><th>소속</th><th>직급</th><th>센터</th>${A ? '<th>구분·근무조</th>' : ''}<th>연락처</th><th>입사일</th><th>근무연수</th><th>앱 가입</th><th>급여 설정</th><th>사진 수량</th></tr></thead><tbody data-rows></tbody></table></div></section>`;

  const rows = page.querySelector('[data-rows]');
  const draw = () => {
    const words = filter.q.toLowerCase().split(/\s+/).filter(Boolean);
    const list = r.items.filter(u => (filter.state === 'all' || (filter.state === 'off' ? !u.active : u.active && (filter.state === 'on' || u.no_login)))
      && words.every(w => [u.name, u.emp_no, u.company, u.phone, (u.phone || '').replace(/\D/g, ''), u.center_name, u.role_label].join(' ').toLowerCase().includes(w))).sort((a, b) => leavingRank(a) - leavingRank(b));
    page.querySelectorAll('[data-s]').forEach(b => b.setAttribute('aria-pressed', b.dataset.s === filter.state));
    rows.innerHTML = list.map(u => `<tr class="click" data-u="${u.id}"${u.active ? '' : ' style="background:#F4F5F7;color:var(--muted)"'}><td data-stop><input type="checkbox" data-pick aria-label="${esc(u.name)} 고르기"></td><td><div class="stack"><b>${esc(u.name)}</b>${u.active ? '' : '<span class="pill">퇴사</span>'}${u.attendance_name && u.attendance_name !== u.name ? `<span class="sub">근태 이름 ${esc(u.attendance_name)}</span>` : ''}</div></td><td>${esc(u.emp_no || '—')}</td><td>${esc(u.company || '—')}</td><td>${esc(u.role_label)}</td><td>${esc(u.center_name || '—')}</td>${A ? `<td data-stop><button type="button" data-shift-of title="누르면 구분과 근무조를 정합니다" aria-label="${esc(u.name)} 구분·근무조" style="border:0;background:none;padding:4px 6px;margin:-4px -6px;font:inherit;color:inherit;text-align:left;cursor:pointer">${u.active ? assignedText(A.items[u.id], u.id, A) : '—'}</button></td>` : ''}<td>${esc(u.phone ? phoneNo(u.phone) : '—')}</td><td>${esc(u.hired_on || '—')}</td><td>${u.active || u.left_on ? tenure(u.hired_on, u.left_on) || '—' : '—'}${u.left_on ? `<div class="sub">퇴사 ${esc(u.left_on)}</div>` : ''}</td>
      <td>${u.no_login ? '<span class="pill">가입 전</span>' : '<span class="pill green">연결됨</span>'}</td><td>${u.payroll ? '<span class="pill green">있음</span>' : '<span class="pill orange">없음</span>'}</td><td style="text-align:center">${photoCount(u)}</td></tr>`).join('') || '<tr><td colspan="13"><div class="empty">맞는 직원이 없습니다.</div></td></tr>';
    rows.querySelectorAll('[data-u]').forEach(tr => { tr.onclick = e => { if (!e.target.closest('[data-stop]')) edit(r.items.find(u => String(u.id) === tr.dataset.u)); }; tr.querySelector('[data-pick]').onchange = mark; tr.querySelector('[data-shift-of]')?.addEventListener('click', () => assign([Number(tr.dataset.u)])); });
    all.checked = false; mark();
  };
  const all = page.querySelector('[data-all]'), bulk = page.querySelector('[data-bulk]');
  const picked = () => [...rows.querySelectorAll('[data-u]')].filter(t => t.querySelector('[data-pick]').checked).map(t => Number(t.dataset.u));
  const assignBtn = page.querySelector('[data-assign]');
  const mark = () => { bulk.disabled = !picked().length; if (assignBtn) assignBtn.disabled = bulk.disabled; };
  const assign = ids => assignModal(r.items.filter(u => ids.includes(u.id)), A, reload);
  assignBtn?.addEventListener('click', () => assign(picked()));
  all.onchange = () => { rows.querySelectorAll('[data-pick]').forEach(c => { c.checked = all.checked; }); mark(); };
  bulk.onclick = () => {
    const ids = picked();
    if (!r.companies.length) { toast('[소속 목록]에 이름을 먼저 넣어 주세요.', true); return; }
    const m = modal(`직원 ${ids.length}명의 소속`, `<form data-f><label class="field">소속<select class="inp" name="company">${nameOptions(r.companies, '', '골라 주세요')}</select></label></form><span class="sub">직원 등록과 근태 관리에 보이는 이름만 바뀝니다. 급여 지급처는 그대로입니다.</span>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>바꾸기</button>' });
    const f = m.el.querySelector('form'), ok = m.el.querySelector('[data-ok]');
    ok.onclick = async () => { ok.disabled = true; try { await api('/staff/company', { method: 'PUT', body: { ids, ...formData(f) } }); m.close(); toast('바꾸었습니다.'); reload(); } catch (e) { ok.disabled = false; showErrors(f, e); } };
  };
  page.querySelector('[data-q]').oninput = e => { filter.q = e.target.value; draw(); };
  page.querySelectorAll('[data-s]').forEach(b => { b.onclick = () => { filter.state = b.dataset.s; draw(); }; });
  page.querySelectorAll('[data-miss]').forEach(b => { b.onclick = () => {
    const x = r.missing[b.dataset.miss];
    edit({ name: x.name, company: x.company === '없음' ? '' : x.company, center_id: L.centers.find(c => c.name === x.center)?.id });
  }; });
  draw();

  function edit(u) {
    const joined = u.id && !u.no_login, ceo = state.user.role === 'ceo';
    // 계정이 있는 직원의 직급은 [권한 관리]와 같은 규칙 (12-24 사용자). 서버도 같은 규칙으로 막음
    const fixed = !joined ? '' : u.id === Number(state.user.id) ? '본인 직급은 스스로 바꿀 수 없습니다.' : u.role === 'ceo' && !ceo ? '대표의 직급은 대표만 바꿀 수 있습니다.' : '';
    const roles = [...Object.entries(r.roles).reverse(), ...(joined && ceo ? [['ceo', '대표']] : [])].map(([id, name]) => ({ id, name }));
    let shots = null, done = false;
    const lock = u.payroll ? ' disabled title="급여 관리에서 바꿉니다"' : '';
    const m = modal(u.id ? `${u.name} 직원 정보` : '직원 등록', `<div class="crew-cols"><form data-f style="display:grid;gap:14px;min-width:0"><div class="grid g3">
      <label class="field">이름<input class="inp" name="name" maxlength="50" value="${esc(u.name || '')}"></label>
      <label class="field">휴대폰 번호<input class="inp" name="phone" maxlength="13" value="${esc(u.phone || '')}" placeholder="가입할 번호와 같게"></label>
      <div class="field"><label for="st-company">소속</label><div style="display:flex;gap:6px"><select class="inp" id="st-company" name="company" style="flex:1;min-width:0">${nameOptions(r.companies, u.company, '선택 안 함')}</select><button type="button" class="btn" data-add-company>+ 추가</button></div>
        <div data-company-box style="display:flex;gap:6px"><input class="inp" maxlength="100" placeholder="새 소속 이름" aria-label="새 소속 이름" style="flex:1;min-width:0"><button type="button" class="btn primary" data-put-company>넣기</button></div></div>
      <label class="field">직급<select class="inp" name="role"${fixed ? ' disabled' : ''}>${fixed ? `<option>${esc(u.role_label)}</option>` : options(roles, u.role || 'worker')}</select>${fixed ? `<span class="sub">${fixed}</span>` : ''}</label>
      <label class="field">사원번호 (경리나라와 같게)<input class="inp" name="emp_no" maxlength="40" value="${esc(u.emp_no || '')}"${lock}></label>
      <label class="field">입사일<input class="inp" type="date" name="hired_on" value="${esc(u.hired_on || '')}"${lock}></label>
      <label class="field">센터<select class="inp" name="center_id">${options(L.centers, u.center_id, { empty: '—' })}</select></label>
      <label class="field">근태 관리 이름<input class="inp" name="attendance_name" maxlength="80" value="${esc(u.attendance_name || '')}" placeholder="비우면 이름과 같음"></label>
      ${u.id ? `<label class="field">재직 상태<select class="inp" name="active"><option value="1">재직</option><option value="0"${u.active ? '' : ' selected'}>퇴사${joined ? ' (로그인 차단)' : ''}</option></select></label>` : ''}</div>
      <fieldset data-mail-info style="border:0;margin:0;padding:0;min-width:0;display:grid;gap:8px"><b>메일 주소 (정규직)</b><div class="grid g2">${profileFields(u, ['mail_bp', 'mail_chunil'])}</div><span class="sub">메일 서명에 들어갑니다. BP프렌즈 서명의 부서는 모두 "운영본부", 직책은 위의 직급으로 자동으로 나옵니다.</span></fieldset>
      <span class="sub" data-mail-none>메일 주소는 정규직만 적습니다. ${u.regular === false ? '이 직원은 급여 설정이 임시직(3.3%)입니다.' : '직급을 매니저 이상으로 고르면 칸이 나옵니다.'}</span>
      <span class="sub">근태 관리 이름은 출퇴근 설문에 적는 이름과 같아야 근무일수가 이어집니다.${u.payroll ? ' 사원번호와 입사일은 급여 관리에서 바꿉니다.' : ''}${joined ? ' 비밀번호는 권한 관리에서 바꿉니다.' : ' 직원이 나중에 앱에서 가입하면 권한 관리에서 확인하고 이 직원과 연결합니다.'}</span><div class="notice" data-role-note role="status" hidden></div></form><aside class="crew-photos" data-photos aria-label="사진·파일"></aside></div>`,
    { canClose: () => shots?.busy ? confirm('사진이나 파일을 올리는 중입니다. 그만두고 닫을까요?') : !shots?.waiting() || confirm('고른 사진·파일이 저장되지 않았습니다. 닫을까요?'), onClose: () => { shots?.stop(); if (shots?.changed && !done) reload().catch(fail); },
      footer: `${u.id && u.no_login && !u.payroll ? '<button type="button" class="btn" data-del style="margin-right:auto">삭제</button>' : ''}${u.id && can('payroll.manage') ? '<a class="btn" href="#/payroll/staff" data-pay>급여 설정으로</a>' : ''}<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>` });
    const f = m.el.querySelector('[data-f]'), oks = [...m.el.querySelectorAll('[data-ok]')], hold = on => oks.forEach(b => { b.disabled = on; });
    m.el.classList.add('big-pop');
    shots = photoBox(m.el.querySelector('[data-photos]'), { name: u.name, at: u.id ? `/staff/${u.id}/photos` : null, one: '/staff-photos', tip: '주민등록증·등본은 주민번호 뒷자리를 가리고 올려 주세요.' }, hold);
    bindPhone(f.phone);
    // 메일 주소는 정규직만, 직책은 직급을 쓰고 부서는 모두 운영본부라 칸이 없음 (12-26 사용자). 급여 설정이 있으면 그 구분, 없으면 매니저 이상을 정규직으로 봄. 감춘 칸은 보내지 않아 적어 둔 값이 지워지지 않음
    const mailInfo = () => {
      const regular = u.regular ?? !LIMITED.includes(fixed ? u.role : f.role.value);
      m.el.querySelector('[data-mail-info]').hidden = m.el.querySelector('[data-mail-info]').disabled = !regular;
      f.querySelectorAll('[data-mail-info] input').forEach(x => { x.disabled = !regular; });
      m.el.querySelector('[data-mail-none]').hidden = regular;
    };
    mailInfo();
    f.role.addEventListener('change', mailInfo);
    // 직급을 바꾸면 저장하기 전에 무엇이 달라지는지 알림
    const changed = () => joined && !fixed && f.role.value !== u.role;
    if (joined && !fixed) f.role.onchange = () => {
      const note = m.el.querySelector('[data-role-note]'), strong = !LIMITED.includes(f.role.value);
      note.hidden = !changed();
      note.innerHTML = `${icon.shield}<div>저장하면 <b>${esc(u.role_label)}</b>에서 <b>${esc(f.role.selectedOptions[0].text)}</b>(으)로 바뀌고, 이 직원이 볼 수 있는 메뉴도 함께 바뀝니다.${u.custom && f.role.value !== 'ceo' ? ' 이 직원에게 따로 정해 둔 권한이 있어 메뉴는 그 권한을 따릅니다. 권한 관리에서 확인해 주세요.' : ''}${strong ? ' 비밀번호가 간단하면 새 비밀번호로 바꾼 뒤에 메뉴가 열립니다.' : ''}</div>`;
    };
    // 새 소속: 넣으면 바로 [소속 목록]에 저장되고 이 직원의 소속으로 골라짐
    const box = m.el.querySelector('[data-company-box]'), name = box.querySelector('input'), put = box.querySelector('button');
    const show = on => { box.style.display = on ? 'flex' : 'none'; if (on) name.focus(); };
    show(false);
    m.el.querySelector('[data-add-company]').onclick = () => show(box.style.display === 'none');
    put.onclick = async () => {
      if (!name.value.trim()) { name.focus(); return; }
      put.disabled = true;
      try {
        const x = await addCompany(name.value);
        r.companies = x.items;
        f.company.innerHTML = nameOptions(x.items, x.name, '선택 안 함');
        name.value = ''; show(false); toast(`소속 목록에 ${x.name}을(를) 넣었습니다.`);
      } catch (e) { fail(e); }
      put.disabled = false;
    };
    name.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); put.click(); } };
    m.el.querySelector('[data-pay]')?.addEventListener('click', () => m.close());
    m.el.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!confirm(`${u.name} 직원 등록을 지울까요?`)) return;
      try { await api(`/staff/${u.id}`, { method: 'DELETE' }); done = true; m.close(); toast('지웠습니다.'); reload(); } catch (e) { fail(e); }
    });
    oks.forEach(b => { b.onclick = async () => {
      if (box.style.display !== 'none' && name.value.trim()) { name.focus(); toast('새 소속은 [넣기]를 눌러야 저장됩니다.', true); return; }
      hold(true);
      const body = formData(f);
      if (joined && !changed()) delete body.role; // 그대로 둔 직급은 보내지 않음 (그사이 권한 관리에서 바꾼 것을 되돌리지 않게)
      try {
        const x = await saveStaff(u.id ? `/staff/${u.id}` : '/staff', u.id ? 'PUT' : 'POST', body);
        done = true;
        const left = u.id ? 0 : await shots.flush(`/staff/${x.id}/photos`);
        m.close();
        toast(left ? `직원은 등록했지만 사진·파일 ${left}개를 올리지 못했습니다. 직원을 열어 다시 올려 주세요.` : '저장했습니다.', !!left);
        reload();
      } catch (e) { hold(false); showErrors(f, e); }
    }; });
  }
}
