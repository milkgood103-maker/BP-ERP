// 센터 · 자주 쓰는 장소 (상차지·하차지)
import { api, can, esc, fail, formData, icon, lookups, modal, options, showErrors, toast } from '../core.js';
import { regionLabel, searchAddress } from '../address.js';

export async function render(page, actions) {
  const editable = can('master.edit');
  const L = await lookups(true);
  if (editable) {
    actions.innerHTML = `<button type="button" class="btn" data-new-center>${icon.plus}센터 추가</button><button type="button" class="btn primary" data-new-place>${icon.plus}자주 쓰는 장소 추가</button>`;
    actions.querySelector('[data-new-center]').onclick = () => edit('center', null);
    actions.querySelector('[data-new-place]').onclick = () => edit('place', null);
  }
  async function load() {
    const [centers, places] = await Promise.all([api('/centers'), api('/transport/places')]);
    page.innerHTML = `
    <section class="card"><div class="card-h"><h2>우리 센터</h2><span class="sub">배차의 센터·상차지로 씁니다</span></div><div class="scroll-x">
      ${centers.items.length ? `<table class="t"><thead><tr><th>센터</th><th>주소</th><th>단가 지역</th><th>상태</th></tr></thead><tbody>
      ${centers.items.map(c => `<tr class="${editable ? 'click' : ''}" data-c="${c.id}"><td><b>${esc(c.name)}</b></td><td class="wrap">${esc(c.address || '—')}</td><td>${esc(regionLabel(c.sido, c.sigungu, c.dong) || '—')}</td><td>${c.active == 1 ? '<span class="pill green">사용</span>' : '<span class="pill">중지</span>'}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">센터가 없습니다.</div>'}</div></section>
    <section class="card"><div class="card-h"><h2>자주 쓰는 장소</h2><span class="sub">고객사 물류센터·DC·공장·항만 등. 배차 등록 때 이름만 고르면 주소와 단가 지역이 채워집니다</span></div><div class="scroll-x">
      ${places.items.length ? `<table class="t"><thead><tr><th>장소</th><th>고객사</th><th>주소</th><th>단가 지역</th><th>연락처</th><th>메모</th></tr></thead><tbody>
      ${places.items.map(p => `<tr class="${editable ? 'click' : ''}" data-p="${p.id}"><td><b style="${p.active == 1 ? '' : 'color:var(--muted)'}">${esc(p.name)}</b></td><td>${esc(p.customer_name || '공통')}</td><td class="wrap">${esc(p.address || '—')}</td><td>${esc(regionLabel(p.sido, p.sigungu, p.dong) || '—')}</td><td>${esc([p.contact_name, p.contact_phone].filter(Boolean).join(' ') || '—')}</td><td class="wrap sub">${esc(p.memo || '')}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">등록된 장소가 없습니다.</div>'}</div></section>`;
    page.querySelectorAll('[data-c]').forEach(tr => editable && (tr.onclick = () => edit('center', centers.items.find(x => String(x.id) === tr.dataset.c))));
    page.querySelectorAll('[data-p]').forEach(tr => editable && (tr.onclick = () => edit('place', places.items.find(x => String(x.id) === tr.dataset.p))));
  }
  function edit(kind, x) {
    x = x || { active: 1 };
    const isPlace = kind === 'place';
    const m = modal(`${isPlace ? '자주 쓰는 장소' : '센터'} ${x.id ? '수정' : '추가'}`, `<form class="grid g2" data-f>
      <label class="field">${isPlace ? '장소명' : '센터명'}<input class="inp" name="name" value="${esc(x.name || '')}" placeholder="${isPlace ? '예: 다온 부산 사상 DC' : '예: 이천센터'}"></label>
      ${isPlace ? `<label class="field">고객사<select class="inp" name="customer_id">${options(L.customers, x.customer_id, { empty: '공통' })}</select></label>` : '<span></span>'}
      <div class="field" style="grid-column:1/-1"><span>주소</span><div style="display:flex;gap:6px"><input class="inp" name="address" value="${esc(x.address || '')}" style="flex:1"><button type="button" class="btn" data-search>주소 검색</button></div>
        <input type="hidden" name="sido" value="${esc(x.sido || '')}"><input type="hidden" name="sigungu" value="${esc(x.sigungu || '')}"><input type="hidden" name="dong" value="${esc(x.dong || '')}">
        <span class="sub" data-region>${x.sido ? '단가 지역: ' + esc(regionLabel(x.sido, x.sigungu, x.dong)) : '주소 검색을 쓰면 단가 지역(시도·시군구·읍면동)이 정확히 잡힙니다'}</span></div>
      ${isPlace ? `<label class="field">담당자<input class="inp" name="contact_name" value="${esc(x.contact_name || '')}"></label>
      <label class="field">연락처<input class="inp" name="contact_phone" value="${esc(x.contact_phone || '')}"></label>
      <label class="field" style="grid-column:1/-1">메모<input class="inp" name="memo" value="${esc(x.memo || '')}" placeholder="예: 하차 07~16시, 도크 3번"></label>` : ''}
      <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" name="active" ${x.active == 1 ? 'checked' : ''}>사용</label>
    </form>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const form = m.el.querySelector('[data-f]');
    form.address.oninput = () => { form.sido.value = ''; form.sigungu.value = ''; form.dong.value = ''; m.el.querySelector('[data-region]').textContent = '저장할 때 주소에서 지역을 읽습니다'; };
    m.el.querySelector('[data-search]').onclick = async () => {
      try {
        const a = await searchAddress(); if (!a) return;
        form.address.value = a.address; form.sido.value = a.sido; form.sigungu.value = a.sigungu; form.dong.value = a.dong;
        m.el.querySelector('[data-region]').textContent = '단가 지역: ' + regionLabel(a.sido, a.sigungu, a.dong);
      } catch (e) { fail(e); }
    };
    m.el.querySelector('[data-ok]').onclick = async () => {
      const url = isPlace ? '/transport/places' : '/centers';
      try {
        if (x.id) await api(`${url}/${x.id}`, { method: 'PUT', body: formData(form) });
        else await api(url, { method: 'POST', body: formData(form) });
        m.close(); toast('저장했습니다.'); await lookups(true); load();
      } catch (e) { showErrors(form, e); }
    };
  }
  await load().catch(fail);
}
