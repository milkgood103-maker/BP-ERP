// 고객 관리: 고객사와 협력사
import { api, can, card, esc, field, modal, num, opts, pill, run, select, state, table, toast, values } from '../core.js';

const KIND = { customer: '고객사', partner: '협력사' };

export async function render({ page, acts }) {
  const { rows } = await api('/companies'), edit = can('master.edit');
  if (edit) acts.innerHTML = '<button type="button" class="btn go" data-new>업체 등록</button>';
  acts.querySelector('[data-new]')?.addEventListener('click', () => form(null));
  let kind = '';
  const draw = () => {
    const list = rows.filter(r => !kind || r.kind === kind);
    page.innerHTML = `<div class="filter">${select('구분', 'kind', opts(Object.entries(KIND).map(([id, name]) => ({ id, name })), kind, '전체'))}</div>`
      + card(`업체 ${list.length}곳`, table([['상호명'], ['구분'], ['주소'], ['담당자'], ['연락처'], ['품목', 'n'], ['로그인 계정', 'n'], ['상태']], list.map(r => `<tr class="${r.active ? '' : 'off'}">
        <td>${edit ? `<button type="button" class="link" data-id="${r.id}">${esc(r.name)}</button>` : esc(r.name)}</td><td>${pill(KIND[r.kind], r.kind === 'customer' ? 'navy' : 'teal')}</td><td>${esc(r.address)}</td><td>${esc(r.contact_name)}</td><td class="nw">${esc(r.phone)}</td>
        <td class="n">${r.kind === 'customer' ? num(r.item_count) : ''}</td><td class="n">${num(r.user_count)}</td><td>${r.active ? pill('거래 중', 'green') : pill('종료')}</td></tr>`), '등록한 업체가 없습니다. [업체 등록]을 눌러 시작하세요.'));
    page.querySelector('[name=kind]').onchange = e => { kind = e.target.value; draw(); };
    page.querySelectorAll('[data-id]').forEach(b => { b.onclick = () => form(rows.find(r => r.id == b.dataset.id)); });
  };
  draw();

  function form(r) {
    const m = modal(r ? r.name : '업체 등록', `<div class="form">${field('상호명', 'name', r?.name)}${select('구분', 'kind', opts([{ id: 'customer', name: '고객사' }, { id: 'partner', name: '협력사 (파레트 공급사 포함)' }], r?.kind || kind || 'customer'))}
      ${field('주소', 'address', r?.address, { cls: 'w2' })}${field('담당자명', 'contact_name', r?.contact_name)}${field('연락처', 'phone', r?.phone)}${field('메모', 'memo', r?.memo, { cls: 'w2' })}
      ${r ? select('상태', 'active', opts([{ id: 1, name: '거래 중' }, { id: 0, name: '종료' }], r.active)) : ''}</div>`, { foot: '<button type="button" class="btn go" data-save>저장</button>' });
    m.el.querySelector('[data-save]').onclick = e => run(e.target, async () => {
      const v = values(m.el);
      if (r) v.active = Number(v.active);
      await api(r ? `/companies/${r.id}` : '/companies', { method: r ? 'PUT' : 'POST', body: v });
      state.look = null; m.close(); toast('저장했습니다.'); acts.innerHTML = ''; render({ page, acts });
    }, m.el);
  }
}
