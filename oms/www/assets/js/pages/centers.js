// 센터 관리
import { api, can, card, esc, field, look, modal, opts, pill, run, select, state, table, toast, values } from '../core.js';

export async function render({ page, acts }) {
  const [{ rows, types }, l] = await Promise.all([api('/centers'), look(true)]), edit = can('master.edit');
  acts.innerHTML = edit ? '<button type="button" class="btn go" data-new>센터 등록</button>' : '';
  acts.querySelector('[data-new]')?.addEventListener('click', () => form(null));
  page.innerHTML = card(`센터 ${rows.length}곳`, table([['센터명'], ['운영사'], ['구분'], ['주소'], ['담당자'], ['연락처'], ['상위 지점'], ['상태']], rows.map(r => `<tr class="${r.active ? '' : 'off'}">
    <td>${edit ? `<button type="button" class="link" data-id="${r.id}">${esc(r.name)}</button>` : esc(r.name)}</td><td>${esc(r.operator_name)}</td><td>${esc(types[r.type])}</td><td>${esc(r.address)}</td><td>${esc(r.contact_name)}</td><td class="nw">${esc(r.phone)}</td><td>${esc(r.parent_name)}</td>
    <td>${r.active ? pill('운영', 'green') : pill('종료')}</td></tr>`), '등록한 센터가 없습니다. [센터 등록]을 눌러 시작하세요.'), { note: '운영사는 입고 확인서에, 담당자는 입고 등록에 자동으로 들어갑니다.' });
  page.querySelectorAll('[data-id]').forEach(b => { b.onclick = () => form(rows.find(r => r.id == b.dataset.id)); });

  function form(r) {
    const partners = l.companies.filter(c => c.kind === 'partner' && (Number(c.active) || c.id == r?.operator_id));
    const m = modal(r ? r.name : '센터 등록', `<div class="form">${field('센터명', 'name', r?.name)}${select('운영사', 'operator_id', opts(partners, r?.operator_id, partners.length ? '고르세요' : '협력사를 먼저 등록하세요'))}
      ${select('구분', 'type', opts(Object.entries(types).map(([id, name]) => ({ id, name })), r?.type || 'hub'))}${select('상위 지점', 'parent_id', opts(rows.filter(x => x.id !== r?.id), r?.parent_id, '없음'))}
      ${field('주소', 'address', r?.address, { cls: 'w2' })}${field('담당자명', 'contact_name', r?.contact_name)}${field('연락처', 'phone', r?.phone)}${field('비고', 'memo', r?.memo, { cls: 'w2' })}
      ${r ? select('운영 여부', 'active', opts([{ id: 1, name: '운영' }, { id: 0, name: '종료' }], r.active)) : ''}</div>`, { foot: '<button type="button" class="btn go" data-save>저장</button>' });
    m.el.querySelector('[data-save]').onclick = e => run(e.target, async () => {
      const v = values(m.el);
      if (r) v.active = Number(v.active);
      await api(r ? `/centers/${r.id}` : '/centers', { method: r ? 'PUT' : 'POST', body: v });
      state.look = null; m.close(); toast('저장했습니다.'); render({ page, acts });
    }, m.el);
  }
}
