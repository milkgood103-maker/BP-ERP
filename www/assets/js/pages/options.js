// 톤수·수작업 기준: 배차 등록에서 고르는 목록 관리
import { api, can, esc, fail, formData, icon, lookups, modal, showErrors, toast } from '../core.js';

const KINDS = [['ton', '톤수', '예: 5톤 윙', '배차와 운송 단가표에서 고릅니다. 이름을 바꾸면 단가표와 등록 차량의 톤수도 같이 바뀝니다.'],
  ['handling', '수작업 여부', '예: 상차만 수작업', '배차에서 고릅니다.']];

export async function render(page) {
  const editable = can('master.edit');
  let items = [];
  async function load() {
    items = (await api('/transport/options')).items;
    page.innerHTML = `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;align-items:start">${KINDS.map(([kind, title, , note]) => {
      const list = items.filter(x => x.kind === kind);
      return `<section class="card"><div class="card-h"><div style="flex:1"><h2>${title}</h2><span class="sub">${note}</span></div>${editable ? `<button type="button" class="btn sm" data-new="${kind}">${icon.plus}추가</button>` : ''}</div>
        ${list.length ? `<table class="t"><thead><tr><th>이름</th><th class="r">순서</th><th>상태</th></tr></thead><tbody>
        ${list.map(x => `<tr class="${editable ? 'click' : ''}" data-o="${x.id}"><td><b style="${x.active == 1 ? '' : 'color:var(--muted)'}">${esc(x.name)}</b></td><td class="r">${esc(x.sort)}</td><td>${x.active == 1 ? '<span class="pill green">사용</span>' : '<span class="pill">중지</span>'}</td></tr>`).join('')}
        </tbody></table>` : '<div class="empty">등록된 항목이 없습니다.</div>'}</section>`;
    }).join('')}</div>`;
    if (!editable) return;
    page.querySelectorAll('[data-new]').forEach(b => { b.onclick = () => edit({ kind: b.dataset.new }); });
    page.querySelectorAll('[data-o]').forEach(tr => { tr.onclick = () => edit(items.find(x => String(x.id) === tr.dataset.o)); });
  }
  function edit(x) {
    const [, title, hint] = KINDS.find(([k]) => k === x.kind);
    const next = Math.max(0, ...items.filter(i => i.kind === x.kind).map(i => Number(i.sort))) + 10;
    const m = modal(`${title} ${x.id ? '수정' : '추가'}`, `<form class="grid g2" data-f>
      <label class="field">이름<input class="inp" name="name" maxlength="30" value="${esc(x.name || '')}" placeholder="${hint}"></label>
      <label class="field">순서<input class="inp" type="number" min="0" max="9999" name="sort" value="${esc(x.sort ?? next)}"><span class="sub">작은 숫자가 먼저 나옵니다</span></label>
      <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" name="active" ${x.id && x.active != 1 ? '' : 'checked'}>사용</label>
    </form>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const f = m.el.querySelector('[data-f]'), ok = m.el.querySelector('[data-ok]');
    f.elements.name.focus();
    f.onsubmit = e => { e.preventDefault(); if (!ok.disabled) ok.click(); };
    ok.onclick = async () => {
      ok.disabled = true;
      try {
        const body = { ...formData(f), kind: x.kind };
        await api(x.id ? `/transport/options/${x.id}` : '/transport/options', { method: x.id ? 'PUT' : 'POST', body });
        m.close(); toast('저장했습니다.'); await lookups(true); await load();
      } catch (e) { showErrors(f, e); ok.disabled = false; }
    };
  }
  await load().catch(fail);
}
