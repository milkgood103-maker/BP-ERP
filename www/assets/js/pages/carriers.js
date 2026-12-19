// 협력사(수송사) · 차량
import { api, can, esc, fail, formData, icon, lookups, modal, showErrors, toast } from '../core.js';

let selected = null;

export async function render(page, actions) {
  const editable = can('master.edit');
  if (editable) {
    actions.innerHTML = `<button type="button" class="btn primary" data-new>${icon.plus}새 수송사 등록</button>`;
    actions.querySelector('[data-new]').onclick = () => { selected = 'new'; drawList(); drawDetail(); };
  }
  page.innerHTML = `<div class="split">
    <section class="card scroll-x" style="flex:1 1 380px;min-width:0" data-list></section>
    <section style="flex:999 1 560px;min-width:0;display:flex;flex-direction:column;gap:20px" data-detail></section></div>`;
  let items = [];
  async function loadList() { items = (await api('/transport/carriers')).items; drawList(); }
  function drawList() {
    const box = page.querySelector('[data-list]');
    if (!items.length) { box.innerHTML = '<div class="empty">등록된 수송사가 없습니다.</div>'; return; }
    box.innerHTML = `<table class="t"><thead><tr><th>수송사</th><th>구분</th><th class="r">차량</th><th>담당</th></tr></thead><tbody>
    ${items.map(c => `<tr class="click${String(c.id) === String(selected) ? ' sel' : ''}" data-id="${c.id}"><td><b style="${c.active == 1 ? '' : 'color:var(--muted)'}">${esc(c.name)}</b></td><td>${c.kind === 'own' ? '<span class="pill navy">자사 차량</span>' : '<span class="pill">협력사</span>'}</td><td class="r">${c.vehicle_count}대</td><td><span class="stack"><span>${esc(c.contact_name || '—')}</span><span class="sub">${esc(c.contact_phone || '')}</span></span></td></tr>`).join('')}</tbody></table>`;
    box.querySelectorAll('[data-id]').forEach(tr => tr.onclick = () => { selected = Number(tr.dataset.id); drawList(); drawDetail(); });
  }
  async function drawDetail() {
    const box = page.querySelector('[data-detail]');
    if (!selected) { box.innerHTML = '<div class="card empty">왼쪽에서 수송사를 고르세요.</div>'; return; }
    const c = selected === 'new' ? { active: 1, kind: 'partner', vehicles: [] } : await api(`/transport/carriers/${selected}`);
    const dis = editable ? '' : 'disabled';
    box.innerHTML = `<form class="card" data-form><div class="card-h"><h2>${c.id ? esc(c.name) : '새 수송사'}</h2></div><div class="card-b"><div class="grid">
      <label class="field">수송사명<input class="inp" name="name" value="${esc(c.name)}" ${dis}></label>
      <label class="field">구분<select class="inp" name="kind" ${dis}><option value="partner"${c.kind === 'own' ? '' : ' selected'}>협력 수송사</option><option value="own"${c.kind === 'own' ? ' selected' : ''}>자사 차량</option></select></label>
      <label class="field">사업자번호<input class="inp" name="biz_no" value="${esc(c.biz_no)}" ${dis}></label>
      <label class="field">배차 담당자<input class="inp" name="contact_name" value="${esc(c.contact_name)}" ${dis}></label>
      <label class="field">담당자 연락처<input class="inp" name="contact_phone" value="${esc(c.contact_phone)}" ${dis}></label>
      <label class="field">지급 계좌<input class="inp" name="bank_info" value="${esc(c.bank_info)}" ${dis}></label>
      <label class="field">거래 상태<select class="inp" name="active" ${dis}><option value="1"${c.active == 1 ? ' selected' : ''}>거래 중</option><option value="0"${c.active == 1 ? '' : ' selected'}>거래 중지</option></select></label>
    </div><label class="field">메모<textarea class="inp" name="memo" rows="2" ${dis}>${esc(c.memo)}</textarea></label>
    ${editable ? `<div style="display:flex;justify-content:flex-end"><button class="btn primary">${c.id ? '저장' : '등록'}</button></div>` : ''}</div></form>
    ${c.id ? `<div class="card"><div class="card-h"><h2>차량</h2>${editable ? '<button type="button" class="btn sm" data-add-v>+ 차량 추가</button>' : ''}</div>
      <div class="scroll-x">${c.vehicles.length ? `<table class="t"><thead><tr><th>차량번호</th><th>차종</th><th>기사</th><th>연락처</th><th>상태</th></tr></thead><tbody>
      ${c.vehicles.map(v => `<tr class="${editable ? 'click' : ''}" data-v="${v.id}"><td><b>${esc(v.plate_no)}</b></td><td>${esc(v.vehicle_type || '—')}</td><td>${esc(v.driver_name || '—')}</td><td>${esc(v.driver_phone || '—')}</td><td>${v.active == 1 ? '<span class="pill green">사용</span>' : '<span class="pill">중지</span>'}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">등록된 차량이 없습니다. 협력사 입력 링크로 들어온 차량번호도 여기 등록해 두면 다음부터 고를 수 있습니다.</div>'}</div></div>` : ''}`;
    const form = box.querySelector('[data-form]');
    form.onsubmit = async e => {
      e.preventDefault();
      try {
        if (c.id) await api(`/transport/carriers/${c.id}`, { method: 'PUT', body: formData(form) });
        else selected = (await api('/transport/carriers', { method: 'POST', body: formData(form) })).id;
        toast('저장했습니다.'); await lookups(true); await loadList(); drawDetail();
      } catch (err) { showErrors(form, err); }
    };
    box.querySelector('[data-add-v]')?.addEventListener('click', () => vehicleModal(c, null));
    box.querySelectorAll('[data-v]').forEach(tr => editable && (tr.onclick = () => vehicleModal(c, c.vehicles.find(v => String(v.id) === tr.dataset.v))));
  }
  function vehicleModal(c, v) {
    v = v || { active: 1 };
    const m = modal(v.id ? '차량 수정' : '차량 추가', `<form class="grid g2" data-vf>
      <label class="field">차량번호<input class="inp" name="plate_no" value="${esc(v.plate_no || '')}" placeholder="예: 경기81바6610"></label>
      <label class="field">차종<input class="inp" name="vehicle_type" value="${esc(v.vehicle_type || '')}" placeholder="예: 11톤 윙"></label>
      <label class="field">기사명<input class="inp" name="driver_name" value="${esc(v.driver_name || '')}"></label>
      <label class="field">기사 연락처<input class="inp" name="driver_phone" value="${esc(v.driver_phone || '')}"></label>
      <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" name="active" ${v.active == 1 ? 'checked' : ''}>사용</label>
    </form>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    m.el.querySelector('[data-ok]').onclick = async () => {
      const f = m.el.querySelector('[data-vf]');
      try {
        if (v.id) await api(`/transport/vehicles/${v.id}`, { method: 'PUT', body: formData(f) });
        else await api(`/transport/carriers/${c.id}/vehicles`, { method: 'POST', body: formData(f) });
        m.close(); toast('저장했습니다.'); await lookups(true); loadList(); drawDetail();
      } catch (err) { showErrors(f, err); }
    };
  }
  await loadList().catch(fail);
  drawDetail();
}
