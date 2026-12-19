// 운송 단가표: 주소(시도·시군구·읍면동) × 차종 × 고객사/수송사 → 금액
import { api, can, esc, fail, formData, icon, lookups, modal, options, showErrors, toast, today, won } from '../core.js';
import { regionLabel, searchAddress } from '../address.js';

let f = { rate_type: '', customer_id: '', dest_sido: '', q: '' };

export async function render(page, actions) {
  const L = await lookups();
  const editable = can('transport.rate.edit');
  actions.innerHTML = `<button type="button" class="btn" data-tpl>${icon.down}양식 받기</button>
    ${editable ? `<label class="btn">엑셀(CSV) 일괄 등록<input type="file" accept=".csv,text/csv" data-import hidden></label><button type="button" class="btn primary" data-new>${icon.plus}단가 추가</button>` : ''}`;
  page.innerHTML = `
  <div class="notice navy"><span>배차를 등록할 때 <b>상차지·하차지 주소, 고객사(또는 수송사), 차종</b>에 맞는 단가를 자동으로 찾아 넣습니다. 빈 칸은 "전체"로 보고, 여러 줄이 맞으면 더 자세한 줄(읍면동 &gt; 시군구 &gt; 시도, 고객사 지정 &gt; 공통)이 적용됩니다. 시군구를 "용인시"로 넣으면 처인구·기흥구·수지구 모두에 맞습니다.</span></div>
  <div class="filters">
    <label class="field inline">구분<select class="inp" name="rate_type"><option value="">전체</option><option value="sale"${f.rate_type === 'sale' ? ' selected' : ''}>매출 (고객사 청구)</option>${can('transport.amount.purchase') ? `<option value="purchase"${f.rate_type === 'purchase' ? ' selected' : ''}>매입 (수송사 지급)</option>` : ''}</select></label>
    <label class="field inline">고객사<select class="inp" name="customer_id"><option value="">전체</option><option value="common"${f.customer_id === 'common' ? ' selected' : ''}>공통 단가</option>${options(L.customers, f.customer_id)}</select></label>
    <label class="field inline">도착 시도<select class="inp" name="dest_sido">${options(L.sidos.map(x => ({ id: x, name: x })), f.dest_sido, { empty: '전체' })}</select></label>
    <label class="field inline">지역 검색<input class="inp" name="q" value="${esc(f.q)}" placeholder="예: 백암면, 강서구"></label>
  </div>
  <section class="card scroll-x" data-list></section>`;
  page.querySelector('.filters').addEventListener('change', e => { f[e.target.name] = e.target.value; load(); });
  let qt; page.querySelector('[name=q]').addEventListener('input', e => { clearTimeout(qt); qt = setTimeout(() => { f.q = e.target.value; load(); }, 300); });
  actions.querySelector('[data-tpl]').onclick = async () => {
    try {
      const res = await api('/transport/rates/template', { raw: true });
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await res.blob()), download: '운송단가_양식.csv' }); a.click();
    } catch (e) { fail(e); }
  };
  actions.querySelector('[data-import]')?.addEventListener('change', async e => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    const fd = new FormData(); fd.append('file', file);
    try { const r = await api('/transport/rates/import', { method: 'POST', body: fd }); toast(`${r.count}건 등록했습니다.`); load(); }
    catch (err) { toast(`${err.message} ${Object.values(err.fields || {}).join(' ')}`, true); }
  });
  actions.querySelector('[data-new]')?.addEventListener('click', () => edit(null));

  let items = [];
  async function load() {
    try { items = (await api('/transport/rates', { query: f })).items; } catch (e) { fail(e); return; }
    const box = page.querySelector('[data-list]');
    if (!items.length) { box.innerHTML = '<div class="empty">등록된 단가가 없습니다. "단가 추가" 또는 엑셀 일괄 등록으로 넣어 주세요.</div>'; return; }
    box.innerHTML = `<table class="t"><thead><tr><th>구분</th><th>고객사 / 수송사</th><th>출발</th><th>도착</th><th>차종</th><th class="r">금액</th><th>적용 기간</th><th>메모</th></tr></thead><tbody>
    ${items.map(r => `<tr class="${editable ? 'click' : ''}" data-id="${r.id}">
      <td>${r.rate_type === 'sale' ? '<span class="pill navy">매출</span>' : '<span class="pill orange">매입</span>'}</td>
      <td>${esc(r.rate_type === 'sale' ? (r.customer_name || '공통') : (r.carrier_name || '공통'))}</td>
      <td class="wrap">${esc(regionLabel(r.origin_sido, r.origin_sigungu, r.origin_dong) || '전국')}</td>
      <td class="wrap"><b>${esc(regionLabel(r.dest_sido, r.dest_sigungu, r.dest_dong))}</b></td>
      <td>${esc(r.vehicle_type || '전 차종')}</td><td class="r"><b>${won(r.amount)}</b></td>
      <td>${esc(r.valid_from)}${r.valid_to ? ' ~ ' + esc(r.valid_to) : ' ~'}</td><td class="wrap sub">${esc(r.memo || '')}</td></tr>`).join('')}
    </tbody></table>`;
    box.querySelectorAll('[data-id]').forEach(tr => editable && (tr.onclick = () => edit(items.find(x => String(x.id) === tr.dataset.id))));
  }

  function regionInputs(side, r) {
    const t = side === 'origin' ? '출발지 (비우면 전국)' : '도착지';
    return `<div class="field" style="grid-column:1/-1"><span style="display:flex;align-items:center;gap:8px">${t}<button type="button" class="btn sm" data-search="${side}">주소 검색으로 채우기</button></span>
      <div class="grid g3">
        <select class="inp" name="${side}_sido" aria-label="시도">${options(L.sidos.map(x => ({ id: x, name: x })), r[`${side}_sido`], { empty: side === 'origin' ? '전국' : '시도 선택' })}</select>
        <input class="inp" name="${side}_sigungu" value="${esc(r[`${side}_sigungu`] || '')}" placeholder="시군구 (예: 용인시 처인구)" aria-label="시군구">
        <input class="inp" name="${side}_dong" value="${esc(r[`${side}_dong`] || '')}" placeholder="읍면동 (예: 백암면)" aria-label="읍면동">
      </div></div>`;
  }
  function edit(r) {
    r = r || { rate_type: f.rate_type || 'sale', customer_id: f.customer_id !== 'common' ? f.customer_id : '', valid_from: today().slice(0, 8) + '01', active: 1 };
    const m = modal(r.id ? '단가 수정' : '단가 추가', `<form class="grid g2" data-f>
      <label class="field">구분<select class="inp" name="rate_type"><option value="sale"${r.rate_type === 'sale' ? ' selected' : ''}>매출 (고객사 청구)</option>${can('transport.amount.purchase') ? `<option value="purchase"${r.rate_type === 'purchase' ? ' selected' : ''}>매입 (수송사 지급)</option>` : ''}</select></label>
      <label class="field" data-cust>고객사<select class="inp" name="customer_id">${options(L.customers, r.customer_id, { empty: '공통 (모든 고객사)' })}</select></label>
      <label class="field" data-carr>수송사<select class="inp" name="carrier_id">${options(L.carriers, r.carrier_id, { empty: '공통 (모든 수송사)' })}</select></label>
      ${regionInputs('origin', r)}
      ${regionInputs('dest', r)}
      <label class="field">차종<input class="inp" name="vehicle_type" list="vt2" value="${esc(r.vehicle_type || '')}" placeholder="비우면 전 차종"><datalist id="vt2">${L.vehicle_types.map(x => `<option value="${esc(x)}">`).join('')}</datalist></label>
      <label class="field">금액 (원)<input class="inp num" name="amount" inputmode="numeric" value="${r.amount != null ? won(r.amount) : ''}"></label>
      <label class="field">적용 시작<input class="inp" type="date" name="valid_from" value="${esc(r.valid_from || '')}"></label>
      <label class="field">적용 종료 (비우면 계속)<input class="inp" type="date" name="valid_to" value="${esc(r.valid_to || '')}"></label>
      <label class="field" style="grid-column:1/-1">메모<input class="inp" name="memo" value="${esc(r.memo || '')}"></label>
      ${r.id ? `<label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" name="active" ${r.active == 1 ? 'checked' : ''}>사용</label>` : ''}
    </form>`, { wide: true, footer: `${r.id ? '<button type="button" class="btn warn" data-del style="margin-right:auto">삭제</button>' : ''}<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>` });
    const form = m.el.querySelector('[data-f]');
    const sync = () => { const sale = form.rate_type.value === 'sale'; m.el.querySelector('[data-cust]').hidden = !sale; m.el.querySelector('[data-carr]').hidden = sale; };
    form.rate_type.onchange = sync; sync();
    form.amount.oninput = () => { const n = form.amount.value.replace(/[^\d]/g, ''); form.amount.value = n ? Number(n).toLocaleString('ko-KR') : ''; };
    m.el.querySelectorAll('[data-search]').forEach(b => b.onclick = async () => {
      try {
        const a = await searchAddress(); if (!a) return;
        const side = b.dataset.search;
        const sido = L.sidos.find(x => a.sido.startsWith(x.slice(0, 2))) || a.sido;
        form[`${side}_sido`].value = sido; form[`${side}_sigungu`].value = a.sigungu; form[`${side}_dong`].value = a.dong;
        toast('읍면동까지 채웠습니다. 넓게 적용하려면 읍면동을 지우세요.');
      } catch (e) { fail(e); }
    });
    m.el.querySelector('[data-ok]').onclick = async () => {
      const body = formData(form); body.amount = String(body.amount).replace(/[^\d]/g, '');
      try {
        if (r.id) await api(`/transport/rates/${r.id}`, { method: 'PUT', body });
        else await api('/transport/rates', { method: 'POST', body });
        m.close(); toast('저장했습니다.'); load();
      } catch (e) { showErrors(form, e); }
    };
    m.el.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!confirm('이 단가를 삭제할까요? 배차에 쓰인 단가는 사용 중지로 바뀝니다.')) return;
      try { const x = await api(`/transport/rates/${r.id}`, { method: 'DELETE' }); m.close(); toast(x.deactivated ? '배차에 쓰인 단가라 사용 중지했습니다.' : '삭제했습니다.'); load(); } catch (e) { fail(e); }
    });
  }
  await load();
}
