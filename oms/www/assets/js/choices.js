// 고르는 항목 관리 창 (정산 등급, 카테고리, 입고 방법 …). 센터장·매니저만
import { api, esc, look, modal, opts, pill, run, toast } from './core.js';

export async function choicesModal(kinds, onChange) {
  let { kinds: names, rows } = await api('/choices'), kind = kinds[0];
  const m = modal('항목 관리', '<div data-box></div>', { foot: '<button type="button" class="btn" data-close>닫기</button>' }), box = m.el.querySelector('[data-box]');
  const reload = async () => { rows = (await api('/choices')).rows; await look(true); draw(); onChange?.(); };
  const draw = () => {
    box.innerHTML = `<form class="filter"><label class="field">종류<select data-kind>${opts(kinds.map(k => ({ id: k, name: names[k] })), kind)}</select></label><label class="field grow">새 이름<input name="name" maxlength="50"></label><button class="btn go">만들기</button></form>
      <div style="display:flex;flex-direction:column;margin-top:14px">${rows.filter(r => r.kind === kind).map(r => `<div style="display:flex;align-items:center;gap:10px;padding:8px 0;border-bottom:1px solid var(--soft)"><span style="flex:1">${esc(r.name)}</span>${Number(r.active) ? '' : pill('목록에서 뺌')}<button type="button" class="btn sm" data-id="${r.id}" data-on="${Number(r.active) ? 0 : 1}">${Number(r.active) ? '빼기' : '되돌리기'}</button></div>`).join('') || '<p class="sub">아직 없습니다.</p>'}</div>`;
    box.querySelector('[data-kind]').onchange = e => { kind = e.target.value; draw(); };
    box.querySelector('form').onsubmit = e => { e.preventDefault(); run(box.querySelector('.go'), async () => { await api('/choices', { method: 'POST', body: { kind, name: box.querySelector('[name=name]').value } }); toast('만들었습니다.'); await reload(); }, box); };
    box.querySelectorAll('[data-id]').forEach(b => { b.onclick = () => run(b, async () => { await api('/choices/' + b.dataset.id, { method: 'PUT', body: { active: Number(b.dataset.on) } }); await reload(); }); });
  };
  draw();
}
