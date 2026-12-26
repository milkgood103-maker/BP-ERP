// 직원 소속 목록 (companies 표). 화면에 보이는 이름이고, 급여가 나가는 지급처는 급여 관리에만 있음. 권한 관리와 직원 등록이 같은 목록을 씀
import { api, esc, fail, modal, toast } from './core.js';

/** 목록 전체 고치기. 열 때마다 서버에서 새로 받음 */
export async function companiesModal(done) {
  let r;
  try { r = await api('/signups'); } catch (e) { fail(e); return; }
  const more = r.used.filter(x => x !== '없음' && !r.companies.includes(x));
  const m = modal('소속 목록', `<p class="sub" style="margin:0">직원 등록과 근태 관리 화면에 보이는 이름입니다. 한 줄에 하나씩 적으세요. 급여가 나가는 회사는 여기가 아니라 급여 관리의 지급처에 적습니다. 지급처 이름을 여기서 지우면 다른 화면에서도 보이지 않습니다.</p>
    <textarea class="inp" rows="10" data-names aria-label="소속 목록">${esc(r.companies.join('\n'))}</textarea>
    ${more.length ? `<div class="sub">출퇴근 설문에 있는 소속: ${more.map(x => `<button type="button" class="btn sm" data-put="${esc(x)}">+ ${esc(x)}</button>`).join(' ')}</div>` : ''}`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
  const ta = m.el.querySelector('[data-names]');
  m.el.querySelectorAll('[data-put]').forEach(b => { b.onclick = () => { ta.value = `${ta.value.trim()}\n${b.dataset.put}`.trim(); b.remove(); }; });
  m.el.querySelector('[data-ok]').onclick = async () => {
    try { await api('/signup/companies', { method: 'PUT', body: { items: ta.value.split('\n') } }); m.close(); toast('저장했습니다.'); done(); } catch (e) { fail(e); }
  };
}

/** 소속 하나 더하기. 그 사이 다른 사람이 고친 것을 덮지 않게 지금 목록을 받아 뒤에 붙임 @return {items, name} */
export async function addCompany(name) {
  name = name.replace(/\s+/g, ' ').trim();
  const { items } = await api('/signup/companies');
  const same = items.find(x => x.toLowerCase() === name.toLowerCase());
  return same ? { items, name: same } : { items: (await api('/signup/companies', { method: 'PUT', body: { items: [...items, name] } })).items, name };
}
