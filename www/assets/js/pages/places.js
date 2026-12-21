// 센터 등록 (우리 센터, 고객사 물류센터·DC·공장·항만 등). 배차의 센터·상차지·하차지, 직원 소속에 같이 씀
import { api, bindPhone, can, esc, fail, formData, icon, lookups, modal, options, showErrors, toast } from '../core.js';
import { joinAddress, openOnClick, regionLabel, searchAddress } from '../address.js';

export async function render(page, actions) {
  const editable = can('master.edit');
  const L = await lookups(true);
  if (editable) {
    actions.innerHTML = `<button type="button" class="btn primary" data-new>${icon.plus}센터 등록</button>`;
    actions.querySelector('[data-new]').onclick = () => edit(null);
  }
  async function load() {
    const { items } = await api('/centers');
    page.innerHTML = `
    <section class="card"><div class="card-h"><h2>등록된 센터</h2><span class="sub">배차의 센터·상차지·하차지에서 고르면 주소와 주소구분이 채워집니다</span></div><div class="scroll-x">
      ${items.length ? `<table class="t mid"><thead><tr><th>센터명</th><th>운영사</th><th>주소</th><th>주소구분</th><th>담당자</th><th>연락처</th><th>메모</th><th>상태</th></tr></thead><tbody>
      ${items.map(c => `<tr class="${editable ? 'click' : ''}" data-c="${c.id}"><td><b style="${c.active == 1 ? '' : 'color:var(--muted)'}">${esc(c.name)}</b></td><td>${esc(c.operator_name || '공통')}</td><td class="wrap">${esc(joinAddress(c.address, c.address_detail) || '—')}</td><td>${esc(regionLabel(c.sido, c.sigungu, c.dong) || '—')}</td><td>${esc(c.contact_name || '—')}</td><td>${esc(c.contact_phone || '—')}</td><td class="wrap sub">${esc(c.memo || '')}</td><td>${c.active == 1 ? '<span class="pill green">사용</span>' : '<span class="pill">중지</span>'}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">등록된 센터가 없습니다.</div>'}</div></section>`;
    if (editable) page.querySelectorAll('[data-c]').forEach(tr => { tr.onclick = () => edit(items.find(x => String(x.id) === tr.dataset.c)); });
  }
  const edit = x => editCenter(x, { L, onSaved: load });
  await load().catch(fail);
}

/** 센터 등록·수정 팝업. 배차 등록 팝업에서도 바로 띄움 (L: 기준정보, onSaved: 저장 뒤 할 일) */
export function editCenter(x, { L, onSaved } = {}) {
  x = x || { active: 1 };
  const m = modal(`센터 ${x.id ? '수정' : '등록'}`, `<form class="grid g2" data-f>
    <label class="field">센터명<input class="inp" name="name" value="${esc(x.name || '')}" placeholder="예: 이천센터, 다온 부산 사상 DC"></label>
    <label class="field">운영사<select class="inp" name="operator_id">${options(L.operators, x.operator_id, { empty: '공통 (당사)' })}</select><span class="sub">거래처 관리에서 구분을 '운영사'로 등록한 곳</span></label>
    <div class="field" style="grid-column:1/-1"><span>주소</span><div style="display:flex;gap:6px"><input class="inp" name="address" value="${esc(x.address || '')}" style="flex:1"><button type="button" class="btn" data-search>주소 검색</button></div>
      <input type="hidden" name="sido" value="${esc(x.sido || '')}"><input type="hidden" name="sigungu" value="${esc(x.sigungu || '')}"><input type="hidden" name="dong" value="${esc(x.dong || '')}">
      <span class="sub" data-region>${x.sido ? '주소구분: ' + esc(regionLabel(x.sido, x.sigungu, x.dong)) : '주소 검색을 쓰면 주소구분(시도·시군구·읍면동)이 정확히 잡힙니다'}</span></div>
    <label class="field" style="grid-column:1/-1">상세 주소<input class="inp" name="address_detail" maxlength="100" value="${esc(x.address_detail || '')}" placeholder="동·층·호수 등 (예: B동 2층 3번 도크)"></label>
    <label class="field">담당자<input class="inp" name="contact_name" value="${esc(x.contact_name || '')}"></label>
    <label class="field">연락처<input class="inp" name="contact_phone" value="${esc(x.contact_phone || '')}"></label>
    <label class="field" style="grid-column:1/-1">메모<input class="inp" name="memo" value="${esc(x.memo || '')}" placeholder="예: 하차 07~16시, 도크 3번"></label>
    <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" name="active" ${x.active == 1 ? 'checked' : ''}>사용</label>
  </form>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
  const form = m.el.querySelector('[data-f]');
  bindPhone(form.contact_phone);
  openOnClick(form.address, m.el.querySelector('[data-search]'));
  form.address.oninput = () => { form.sido.value = ''; form.sigungu.value = ''; form.dong.value = ''; m.el.querySelector('[data-region]').textContent = '저장할 때 주소에서 지역을 읽습니다'; };
  m.el.querySelector('[data-search]').onclick = async () => {
    try {
      const a = await searchAddress(); form.address.focus(); if (!a) return;
      form.address.value = a.address; form.sido.value = a.sido; form.sigungu.value = a.sigungu; form.dong.value = a.dong; form.address_detail.focus();
      m.el.querySelector('[data-region]').textContent = '주소구분: ' + regionLabel(a.sido, a.sigungu, a.dong);
    } catch (e) { fail(e); }
  };
  m.el.querySelector('[data-ok]').onclick = async () => {
    try {
      if (x.id) await api(`/centers/${x.id}`, { method: 'PUT', body: formData(form) });
      else await api('/centers', { method: 'POST', body: formData(form) });
      m.close(); toast('저장했습니다.'); await lookups(true); await onSaved?.();
    } catch (e) { showErrors(form, e); }
  };
}
