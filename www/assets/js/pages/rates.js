// 수송 단가: 고객사 + 상차지·경유지·하차지(센터 조회) + 1차 협력사 + 수송협력사(여러 곳) + 톤수별 단가 (12-21 사용자 요청)
// 예전 한 줄 단가(엑셀 일괄 등록)는 아래 "개별 단가"에 그대로 보임
import { api, can, state, esc, fail, formData, icon, lookups, modal, nameOptions, options, showErrors, toast, today, won } from '../core.js';
import { addrField, addressRow, bindAddr, bindPlace, placeList, regionLabel, searchAddress } from '../address.js';

let f = { rate_type: '', customer_id: '', dest_sido: '', q: '' };
let sf = { customer_id: '', from: '', to: '', both: 1, q: '' }; // 수송 단가 묶음 조회 (구간: 상차지·하차지 주소구분)
let editSetOpen = () => {}; // 점검 창에서 단가 열기

export async function render(page, actions) {
  const L = await lookups(true); // 기준정보(톤수 등)를 방금 고쳤어도 바로 반영
  const editable = can('transport.rate.edit');
  actions.innerHTML = `${can('transport.amount.purchase') && state.user.internal ? '<button type="button" class="btn" data-check>협력사 운임 점검</button>' : ''}
    ${editable ? `<button type="button" class="btn primary" data-new>${icon.plus}단가 추가</button>` : ''}`;
  page.innerHTML = `
  <div class="notice navy"><span>고객사와 상차지·경유지·하차지를 고르고, 톤수마다 <b>고객사 단가(매출)</b>, <b>1차 협력사 단가(매입)</b>, <b>수송협력사 단가(1차 협력사가 지급, 참고)</b>를 넣습니다. 배차를 등록하면 같은 센터 단가를 먼저, 없으면 같은 읍면동·시군구 단가를 찾고, 상차지와 하차지가 바뀐 역방향 배차에도 적용합니다.</span></div>
  <div class="filters" data-sf>
    <label class="field inline">고객사<select class="inp" name="customer_id">${options(L.customers, sf.customer_id, { empty: '전체' })}</select></label>
    <label class="field inline">상차지<input class="inp" name="from" value="${esc(sf.from)}" placeholder="센터명·주소구분 (예: 용인 백암)" style="width:200px"></label>
    <span aria-hidden="true" style="align-self:end;padding-bottom:10px">→</span>
    <label class="field inline">하차지<input class="inp" name="to" value="${esc(sf.to)}" placeholder="센터명·주소구분 (예: 강남구)" style="width:200px"></label>
    <label class="field inline" style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" name="both"${sf.both ? ' checked' : ''}> 역방향 포함</label>
    <label class="field inline">검색<input class="inp" name="q" value="${esc(sf.q)}" placeholder="센터명, 지역, 메모"></label>
  </div>
  <section class="card scroll-x" data-sets></section>
  <div data-indiv hidden>
  <h3 style="margin:22px 0 8px;font-size:15px">개별 단가 <span class="sub">엑셀 일괄 등록으로 넣은 한 줄 단가</span></h3>
  <div class="filters">
    <label class="field inline">구분<select class="inp" name="rate_type"><option value="">전체</option><option value="sale"${f.rate_type === 'sale' ? ' selected' : ''}>매출 (고객사 청구)</option>${can('transport.amount.purchase') ? `<option value="purchase"${f.rate_type === 'purchase' ? ' selected' : ''}>매입 (수송사 지급)</option>` : ''}</select></label>
    <label class="field inline">고객사<select class="inp" name="customer_id"><option value="">전체</option><option value="common"${f.customer_id === 'common' ? ' selected' : ''}>공통 단가</option>${options(L.customers, f.customer_id)}</select></label>
    <label class="field inline">도착 시도<select class="inp" name="dest_sido">${options(L.sidos.map(x => ({ id: x, name: x })), f.dest_sido, { empty: '전체' })}</select></label>
    <label class="field inline">지역 검색<input class="inp" name="q" value="${esc(f.q)}" placeholder="예: 백암면, 강서구"></label>
  </div>
  <section class="card scroll-x" data-list></section>
  </div>`;
  const sfBox = page.querySelector('[data-sf]');
  sfBox.addEventListener('change', e => { if (e.target.type === 'checkbox') return; sf[e.target.name] = e.target.name === 'customer_id' ? e.target.value : e.target.value.trim(); loadSets(); });
  let sqt; ['q', 'from', 'to'].forEach(n => sfBox.querySelector(`[name=${n}]`).addEventListener('input', e => { sf[n] = e.target.value.trim(); clearTimeout(sqt); sqt = setTimeout(loadSets, 300); }));
  sfBox.querySelector('[name=both]').addEventListener('change', e => { sf.both = e.target.checked ? 1 : ''; loadSets(); });
  const rf = page.querySelectorAll('.filters')[1];
  rf.addEventListener('change', e => { f[e.target.name] = e.target.value; load(); });
  let qt; rf.querySelector('[name=q]').addEventListener('input', e => { clearTimeout(qt); qt = setTimeout(() => { f.q = e.target.value; load(); }, 300); });
  if (actions.querySelector('[data-tpl]')) actions.querySelector('[data-tpl]').onclick = async () => {
    try {
      const res = await api('/transport/rates/template', { raw: true });
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await res.blob()), download: '수송 단가_양식.csv' }); a.click();
    } catch (e) { fail(e); }
  };
  // 같은 구간·톤수·수송협력사인데 고객사 단가마다 운임이 다른 곳
  actions.querySelector('[data-check]')?.addEventListener('click', async () => {
    let items; try { items = (await api('/transport/rate-sets/conflicts')).items; } catch (e) { fail(e); return; }
    const m = modal('협력사 운임 점검', items.length
      ? `<p class="sub" style="margin:0 0 8px">같은 구간(역방향 포함)·톤수·수송협력사인데 고객사 단가마다 운임이 다른 곳 ${items.length}건입니다. 줄을 누르면 그 단가가 열립니다.</p>
        <div class="scroll-x"><table class="t"><thead><tr><th>구간</th><th>톤수</th><th>수송협력사</th><th>고객사별 운임</th></tr></thead><tbody>
        ${items.map(c => `<tr><td class="wrap">${esc(c.route)}</td><td>${esc(c.vehicle_type)}</td><td><b>${esc(c.carrier_name)}</b></td>
          <td class="wrap">${c.items.map(x => `<button type="button" class="btn link sm" data-open="${x.set_id}" style="height:24px">${esc(x.customer_name)} ${won(x.amount)}원</button>`).join(' ')}</td></tr>`).join('')}
        </tbody></table></div>`
      : '<div class="empty">고객사마다 다르게 적힌 수송협력사 운임이 없습니다.</div>', { wide: true });
    m.el.addEventListener('click', async e => {
      const b = e.target.closest('[data-open]'); if (!b) return;
      m.close(); try { editSetOpen(await api(`/transport/rate-sets/${b.dataset.open}`)); } catch (er) { fail(er); }
    });
  });
  actions.querySelector('[data-import]')?.addEventListener('change', async e => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    const fd = new FormData(); fd.append('file', file);
    try { const r = await api('/transport/rates/import', { method: 'POST', body: fd }); toast(`${r.count}건 등록했습니다.`); load(); }
    catch (err) { toast(`${err.message} ${Object.values(err.fields || {}).join(' ')}`, true); }
  });
  actions.querySelector('[data-new]')?.addEventListener('click', () => editSet(null));

  let items = [];
  async function load() {
    try { items = (await api('/transport/rates', { query: f })).items; } catch (e) { fail(e); return; }
    const box = page.querySelector('[data-list]');
    items = items.filter(r => !r.set_id); // 수송 단가 묶음에 딸린 줄은 위 표에서
    // 예전 개별 단가가 하나도 없으면 이 칸은 숨김 (12-21 사용자: 수송 단가 묶음으로 충분)
    if (!Object.values(f).some(Boolean)) page.querySelector('[data-indiv]').hidden = !items.length;
    if (!items.length) { box.innerHTML = '<div class="empty">개별 단가가 없습니다.</div>'; return; }
    box.innerHTML = `<table class="t"><thead><tr><th>구분</th><th>고객사 / 수송사</th><th>출발</th><th>도착</th><th>톤수</th><th class="r">금액</th><th>적용 기간</th><th>메모</th></tr></thead><tbody>
    ${items.map(r => `<tr class="${editable ? 'click' : ''}" data-id="${r.id}">
      <td>${r.rate_type === 'sale' ? '<span class="pill navy">매출</span>' : '<span class="pill orange">매입</span>'}</td>
      <td>${esc(r.rate_type === 'sale' ? (r.customer_name || '공통') : (r.carrier_name || '공통'))}</td>
      <td class="wrap">${esc(regionLabel(r.origin_sido, r.origin_sigungu, r.origin_dong) || '전국')}</td>
      <td class="wrap"><b>${esc(regionLabel(r.dest_sido, r.dest_sigungu, r.dest_dong))}</b></td>
      <td>${esc(r.vehicle_type || '전체')}</td><td class="r"><b>${won(r.amount)}</b></td>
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
      <label class="field">톤수<select class="inp" name="vehicle_type">${nameOptions(L.vehicle_types, r.vehicle_type, '전체 톤수')}</select></label>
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

  // ── 수송 단가 묶음 ──
  const canBuy = can('transport.amount.purchase');
  const canTarget = can('transport.amount.sale') && state.user.internal; // 목표단가: 내부 직원만
  const places = placeList(L);
  const tonList = () => L.vehicle_types || [];
  let setsSeq = 0;
  async function loadSets() {
    const box = page.querySelector('[data-sets]');
    const seq = ++setsSeq; // 빨리 입력할 때 늦게 온 이전 검색 결과가 덮어쓰지 않게
    let rows; try { rows = (await api('/transport/rate-sets', { query: sf })).items; } catch (e) { fail(e); return; }
    if (seq !== setsSeq) return;
    if (!rows.length) { box.innerHTML = `<div class="empty">${sf.from || sf.to || sf.q || sf.customer_id ? '조건에 맞는 수송 단가가 없습니다.' : '등록된 수송 단가가 없습니다. 오른쪽 위 [단가 추가]로 넣어 주세요.'}</div>`; return; }
    // 손익 금액 범위 + 손익률 범위 (받는 단가 대비)
    const pnlRange = list => { const v = list.filter(x => x.p != null && x.b); if (!v.length) return '—'; const r = v.map(x => x.p / x.b * 100); const lo = Math.min(...r).toFixed(1), hi = Math.max(...r).toFixed(1); return `${range(v, 'p')}<br><span class="sub">${lo === hi ? lo : lo + ' ~ ' + hi}%</span>`; };
    const range = (t, k) => { const v = t.map(x => x[k]).filter(x => x != null); return v.length ? (Math.min(...v) === Math.max(...v) ? won(v[0]) : `${won(Math.min(...v))} ~ ${won(Math.max(...v))}`) : '—'; };
    box.innerHTML = `<table class="t"><thead><tr><th class="r">순번</th><th>고객사</th><th>계약사</th><th>상차지</th><th>경유지</th><th>하차지</th>${canBuy ? '<th>1차 협력사</th><th>수송협력사</th>' : ''}<th>톤수</th><th class="r">고객사 단가</th>${canTarget ? '<th class="r">목표단가</th>' : ''}${canBuy ? '<th class="r">1차 협력사 단가</th><th class="r" title="고객사(계약사) 단가 − 1차 협력사 단가">계약사 손익</th><th class="r" title="1차 협력사 단가 − 수송협력사 단가 (업체별, 최소 ~ 최대)">1차 손익</th>' : ''}<th>적용 기간</th><th>메모</th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr class="${editable ? 'click' : ''}" data-set="${r.id}">
      <td class="r sub">${i + 1}</td><td>${r.customer_id ? `<b>${esc(r.customer_name)}</b>` : '<span class="pill">공통</span>'}</td><td>${esc(r.contract_name || '—')}</td>
      <td class="wrap"><span class="stack"><b>${esc(r.origin || '')}</b><span class="sub">${esc(regionLabel(r.origin_sido, r.origin_sigungu, r.origin_dong))}</span></span></td>
      <td class="wrap">${r.waypoints.length ? esc(r.waypoints.join(' → ')) : '<span class="sub">—</span>'}</td>
      <td class="wrap"><span class="stack"><b>${esc(r.destination)}</b><span class="sub">${esc(regionLabel(r.dest_sido, r.dest_sigungu, r.dest_dong))}</span></span></td>
      ${canBuy ? `<td>${esc(r.first_carrier_name || '—')}</td><td class="wrap">${r.haul_carriers.length ? esc(r.haul_carriers.map(c => c.name).join(', ')) : '<span class="sub">—</span>'}</td>` : ''}
      <td class="wrap">${esc(r.tons.map(t => t.vehicle_type).join(', '))}</td>
      <td class="r">${range(r.tons, 'sale')}</td>${canTarget ? `<td class="r">${range(r.tons, 'target')}</td>` : ''}${canBuy ? `<td class="r">${range(r.tons, 'first')}</td><td class="r">${pnlRange(r.tons.map(t => ({ p: t.sale != null && t.first != null ? t.sale - t.first : null, b: t.sale })))}</td><td class="r">${pnlRange(r.tons.flatMap(t => Object.values(t.subs || {}).map(Number).filter(v => v > 0).map(v => ({ p: t.first != null ? t.first - v : null, b: t.first }))))}</td>` : ''}
      <td>${esc(r.valid_from)}${r.valid_to ? ' ~ ' + esc(r.valid_to) : ' ~'}</td><td class="wrap sub">${esc(r.memo || '')}</td></tr>`).join('')}
    </tbody></table>`;
    if (editable) box.querySelectorAll('[data-set]').forEach(tr => tr.onclick = async () => { try { editSet(await api(`/transport/rate-sets/${tr.dataset.set}`)); } catch (e) { fail(e); } });
  }

  function editSet(r) {
    r = r || { customer_id: sf.customer_id || '', waypoints: [], haul_carriers: [], tons: [], valid_from: today().slice(0, 8) + '01' };
    let hauls = (r.haul_carriers || []).map(c => String(c.id));
    let vias = (r.waypoints || []).map(name => ({ name }));
    const tonMap = new Map((r.tons || []).map(t => [t.vehicle_type, t]));
    const tons = [...new Set([...tonList(), ...tonMap.keys()])]; // 기준정보 톤수(1~18톤) 전부 + 예전에 넣은 톤수
    // 표에 보일 톤수: 기준정보 톤수 전부 (견적 없는 톤수는 톤수 버튼으로 빼기)
    const shown = new Set(tons);
    const carrierOpts = sel => options(L.carriers, sel, { empty: '선택' });
    const m = modal(r.id ? '수송 단가 수정' : '수송 단가 추가', `<form data-f data-no-contact-edit>
      <div class="grid" style="grid-template-columns:repeat(4, minmax(0, 1fr))">
        <label class="field">고객사 <span class="sub">비우면 모든 고객사 공통</span><select class="inp" name="customer_id">${options(L.customers, r.customer_id, { empty: '공통 (모든 고객사)' })}</select></label>
        <label class="field">계약사 <span class="sub">고객사와 계약한 곳 (있을 때만)</span><select class="inp" name="contract_partner_id">${options(L.partners || [], r.contract_partner_id, { empty: '없음' })}</select></label>
        <label class="field">적용 시작<input class="inp" type="date" name="valid_from" value="${esc(r.valid_from || '')}"></label>
        <label class="field">적용 종료 (비우면 계속)<input class="inp" type="date" name="valid_to" value="${esc(r.valid_to || '')}"></label>
      </div>
      <div class="grid g2" style="margin-top:10px">
        ${addrField('origin', '상차지', r, places, '', true)}
        ${addrField('dest', '하차지', r, places, '', true)}
      </div>
      ${r.group_origins?.length ? `<p class="sub" style="margin:6px 0 0;color:var(--navy)">함께 넣은 상차지: ${esc(r.group_origins.join(', '))}. 금액·하차지·협력사·기간 등을 고치면 이 상차지들에도 함께 반영됩니다 (상차지는 각자 그대로).</p>` : ''}
      ${r.id ? '' : `<div data-origins style="display:flex;flex-direction:column;gap:10px;margin-top:10px"></div>
      <button type="button" class="btn link" data-add-origin style="height:30px;margin-top:4px">+ 상차지 추가</button>
      <p class="sub" style="margin:2px 0 0">상차지를 여러 곳 넣으면 상차지마다 같은 하차지·단가로 따로 저장됩니다.</p>`}
      <div data-vias style="display:flex;flex-direction:column;gap:10px;margin-top:10px"></div>
      <button type="button" class="btn link" data-add-via style="height:30px;margin-top:4px">+ 경유지 추가</button>
      <p class="sub" style="margin:4px 0 0">상차지와 하차지를 바꾼 역방향 배차에도 같은 단가가 들어갑니다. 경유지가 있으면 경유지가 같은 배차에만 적용됩니다.</p>
      ${canBuy ? `<div class="grid g2" style="margin-top:12px">
        <label class="field">1차 협력사 <span class="sub">배차를 받는 협력사 (우리가 지급)</span><select class="inp" name="first_carrier_id">${carrierOpts(r.first_carrier_id)}</select></label>
        <div class="field"><span>수송협력사 <span class="sub">실제 운송, 여러 곳 (1차 협력사가 지급)</span></span>
          <div style="display:flex;gap:6px"><select class="inp" data-haul-pick style="flex:1">${carrierOpts('')}</select><button type="button" class="btn sm" data-haul-add style="height:40px">추가</button></div>
          <div data-hauls style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"></div></div>
      </div>` : ''}
      <div data-ton-chips style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:12px"></div>
      <div class="scroll-x" style="margin-top:8px" data-ton-table></div>
      <p class="sub" data-known-note style="margin:4px 0 0"></p>
      <label class="field" style="margin-top:10px">메모<input class="inp" name="memo" value="${esc(r.memo || '')}"></label>
    </form>`, { wide: true, footer: `${r.id && canBuy ? '<button type="button" class="btn warn" data-del style="margin-right:auto">삭제</button>' : ''}<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>` });
    m.el.classList.add('xwide');
    const form = m.el.querySelector('[data-f]');
    bindAddr(form, 'origin', places, () => knownSoon());
    bindAddr(form, 'dest', places, () => knownSoon());
    // 경유지 (센터 조회)
    const viaBox = form.querySelector('[data-vias]'), addVia = form.querySelector('[data-add-via]');
    const readVias = () => { vias = [...viaBox.querySelectorAll('[data-via]')].map(x => ({ name: x.querySelector('[data-pl-name]').value.trim() })); };
    function renderVias() {
      viaBox.innerHTML = vias.map((w, i) => `<div class="field" data-via="${i}"><span>경유지${vias.length > 1 ? ' ' + (i + 1) : ''} 센터명</span>
        <div style="display:flex;gap:6px"><input class="inp" data-pl-name value="${esc(w.name)}" placeholder="센터명 또는 주소" autocomplete="off" style="flex:1">
        <button type="button" class="btn sm" data-addr-search style="height:40px">주소 검색</button><button type="button" class="x-btn" data-via-rm aria-label="경유지 빼기">×</button></div>
        ${addressRow(places, w.name, '', '', '', {}, true)}</div>`).join('');
      viaBox.querySelectorAll('[data-via]').forEach(x => bindPlace(x, places, {}));
      addVia.hidden = vias.length >= 5;
    }
    renderVias();
    viaBox.addEventListener('change', () => knownSoon());
    viaBox.addEventListener('click', e => { if (e.target.closest('[data-via-rm]')) knownSoon(); });
    addVia.addEventListener('click', () => knownSoon());
    // 상차지 여러 곳 (새로 넣을 때만): 상차지마다 묶음 하나씩 저장
    let origins = [];
    const orgBox = form.querySelector('[data-origins]'), addOrg = form.querySelector('[data-add-origin]');
    const readOrigins = () => { if (orgBox) orgBox.querySelectorAll('[data-org]').forEach(x => { origins[Number(x.dataset.org)].name = x.querySelector('[data-pl-name]').value.trim(); }); };
    function renderOrigins() {
      if (!orgBox) return;
      orgBox.innerHTML = origins.map((o, i) => `<div class="field" data-org="${i}"><span>상차지 ${i + 2} 센터명</span>
        <div style="display:flex;gap:6px"><input class="inp" data-pl-name value="${esc(o.name)}" placeholder="센터명 또는 주소" autocomplete="off" style="flex:1">
        <button type="button" class="btn sm" data-addr-search style="height:40px">주소 검색</button><button type="button" class="x-btn" data-org-rm aria-label="상차지 빼기">×</button></div>
        ${addressRow(places, o.name, '', '', '', {}, true)}</div>`).join('');
      orgBox.querySelectorAll('[data-org]').forEach(x => {
        const o = origins[Number(x.dataset.org)];
        bindPlace(x, places, { onRegion: (sido, sigungu, dong) => { o.sido = sido || ''; o.sigungu = sigungu || ''; o.dong = dong || ''; }, onChange: () => { const n = x.querySelector('[data-pl-name]').value.trim(); if (n !== o.name) { o.name = n; } } });
      });
      addOrg.hidden = origins.length >= 19;
    }
    if (addOrg) {
      addOrg.onclick = () => { readOrigins(); origins.push({ name: '' }); renderOrigins(); orgBox.querySelector('[data-org]:last-child input').focus(); };
      orgBox.addEventListener('click', e => { if (!e.target.closest('[data-org-rm]')) return; readOrigins(); origins.splice(Number(e.target.closest('[data-org]').dataset.org), 1); renderOrigins(); });
      orgBox.addEventListener('input', e => { const x = e.target.closest('[data-org]'); if (x && e.target.matches('[data-pl-name]') && !x.querySelector('[data-pl-ad] input:not([data-pl-detail])')?.value) Object.assign(origins[Number(x.dataset.org)], { sido: '', sigungu: '', dong: '' }); }); // 주소 검색으로 넣은 주소가 있으면 지역은 그대로
    }
    addVia.onclick = () => { readVias(); vias.push({ name: '' }); renderVias(); viaBox.querySelector('[data-via]:last-child input').focus(); };
    viaBox.addEventListener('click', e => { if (!e.target.closest('[data-via-rm]')) return; readVias(); vias.splice(Number(e.target.closest('[data-via]').dataset.via), 1); renderVias(); });
    // 톤수별 단가 표 (수송협력사마다 칸 하나)
    const nameOf = id => L.carriers.find(c => String(c.id) === String(id))?.name || '';
    const money = v => (v == null || v === '' ? '' : won(Number(String(v).replace(/[^\d]/g, '')) || 0)); // 표를 다시 그릴 때 "340,000" 같은 글자도 받음
    function readTable() {
      form.querySelectorAll('[data-ton]').forEach(tr => {
        const t = tonMap.get(tr.dataset.ton) || { vehicle_type: tr.dataset.ton, subs: {} };
        t.sale = tr.querySelector('[data-k=sale]')?.value ?? t.sale;
        if (canTarget) t.target = tr.querySelector('[data-k=target]')?.value ?? t.target;
        if (canBuy) {
          t.first = tr.querySelector('[data-k=first]').value;
          t.subs = Object.fromEntries([...tr.querySelectorAll('[data-sub]')].map(x => [x.dataset.sub, x.value]));
        }
        tonMap.set(t.vehicle_type, t);
      });
    }
    function drawChips() {
      form.querySelector('[data-ton-chips]').innerHTML = `<span class="sub" style="margin-right:4px">톤수 (눌러서 빼기·넣기)</span>`
        + tons.map(vt => `<button type="button" class="btn sm" data-ton-chip="${esc(vt)}" aria-pressed="${shown.has(vt)}" style="height:28px;${shown.has(vt) ? 'background:var(--navy);color:#fff;border-color:var(--navy)' : 'color:var(--muted,#888)'}">${esc(vt)}</button>`).join('')
        + `<button type="button" class="btn link sm" data-ton-all style="height:28px">모두 넣기</button><button type="button" class="btn link sm" data-ton-none style="height:28px">모두 빼기</button>`;
    }
    form.querySelector('[data-ton-chips]').addEventListener('click', e => {
      const c = e.target.closest('[data-ton-chip]'), all = e.target.closest('[data-ton-all]'), none = e.target.closest('[data-ton-none]');
      if (!c && !all && !none) return;
      readTable();
      if (c) shown.has(c.dataset.tonChip) ? shown.delete(c.dataset.tonChip) : shown.add(c.dataset.tonChip);
      if (all) tons.forEach(vt => shown.add(vt));
      if (none) shown.clear();
      drawChips(); drawTable();
    });
    // 손익(각각): 고객사→1차 (고객사 − 1차, % 는 고객사 단가 대비), 1차→수송협력사 업체별 (1차 − 그 업체, % 는 1차 단가 대비)
    function drawPnl(tr) {
      const cell = tr.querySelector('[data-pnl]'); if (!cell) return;
      const n = k => Number((tr.querySelector(`[data-k=${k}]`)?.value || '').replace(/[^\d]/g, '')) || 0;
      const sale = n('sale'), first = n('first');
      if (!sale || !first) { cell.innerHTML = '<span class="sub">—</span>'; return; }
      const w = v => `<b style="color:${v < 0 ? 'var(--orange,#C2410C)' : 'var(--navy)'}">${v.toLocaleString('ko-KR')}원</b>`;
      const pct = (v, base) => `<span class="sub">(${(v / base * 100).toFixed(1)}%)</span>`;
      const ours = sale - first;
      const hauls = [...tr.querySelectorAll('[data-sub]')].map(x => ({ id: x.dataset.sub, v: Number(x.value.replace(/[^\d]/g, '')) || 0 })).filter(h => h.v);
      cell.innerHTML = `<span class="stack" style="align-items:flex-end;gap:2px">
        <span style="white-space:nowrap">${form.contract_partner_id?.value ? '계약사' : '고객사'}→1차 ${w(ours)} ${pct(ours, sale)}</span>
        ${hauls.length ? hauls.map(h => `<span style="white-space:nowrap">1차→${esc(nameOf(h.id) || '수송')} ${w(first - h.v)} ${pct(first - h.v, first)}</span>`).join('') : '<span class="sub">1차→수송 —</span>'}</span>`;
    }
    const autoVals = new Map();
    const fmt = n => n ? n.toLocaleString('ko-KR') : '';
    const numOf = x => Number(String(x || '').replace(/[^\d]/g, '')) || 0;
    const firstOf = sale => sale ? Math.ceil(sale * 985 / 500000) * 500 : 0; // 정수로 계산 (소수 오차 방지)
    const topOf = tr => Math.max(0, ...[...tr.querySelectorAll('[data-sub]')].map(x => numOf(x.value)));
    // 같은 구간(역방향 포함)에 다른 고객사 단가로 이미 적힌 수송협력사 운임: 빈칸은 채우고, 다르면 표시 (협력사 운임은 고객사가 달라도 같아야 함)
    let known = [], knownTimer;
    const knownOf = (cid, vt) => known.filter(k => k.kind === 'haul' && String(k.carrier_id) === String(cid) && k.vehicle_type === vt);
    let filledN = 0;
    async function loadKnown(fill = true) { // fill: 빈 수송협력사 칸 채우기 (저장된 단가를 처음 열 때는 표시만)
      if (!canBuy) return;
      const q = {
        origin: form.origin.value.trim(), origin_sido: form.origin_sido.value, origin_sigungu: form.origin_sigungu.value, origin_dong: form.origin_dong.value,
        destination: form.destination.value.trim(), dest_sido: form.dest_sido.value, dest_sigungu: form.dest_sigungu.value, dest_dong: form.dest_dong.value,
        waypoints: [...form.querySelectorAll('[data-via] [data-pl-name]')].map(x => x.value.trim()).filter(Boolean).join('|'), exclude: r.id || '',
      };
      if (!q.origin || !q.destination) { known = []; markKnown(); return; }
      try { known = (await api('/transport/rate-sets/carrier-prices', { query: q })).items; } catch { known = []; }
      form.querySelectorAll('[data-ton] [data-sub]').forEach(inp => {
        // 여러 금액이 있으면 가장 많이 쓰인 금액으로
        const cnt = new Map(); knownOf(inp.dataset.sub, inp.closest('[data-ton]').dataset.ton).forEach(k => cnt.set(k.amount, (cnt.get(k.amount) || 0) + 1));
        const best = [...cnt.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
        if (fill && best && inp.value === '') { inp.value = won(best); filledN++; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      });
      markKnown();
    }
    const knownSoon = () => { clearTimeout(knownTimer); knownTimer = setTimeout(loadKnown, 300); };
    function markKnown() {
      let n = 0;
      form.querySelectorAll('[data-ton] [data-sub]').forEach(inp => {
        const ks = knownOf(inp.dataset.sub, inp.closest('[data-ton]').dataset.ton);
        const v = Number(inp.value.replace(/[^\d]/g, '')) || 0;
        const diff = v && ks.some(k => k.amount !== v);
        inp.style.outline = diff ? '2px solid var(--orange,#C2410C)' : '';
        inp.title = ks.length ? '같은 구간 다른 단가: ' + ks.map(k => `${k.customer_name} ${won(k.amount)}원`).join(', ') : '';
        if (diff) n++;
      });
      const note = form.querySelector('[data-known-note]');
      if (note) note.innerHTML = n ? `<span style="color:var(--orange,#C2410C)">주황색 칸 ${n}곳: 같은 구간·톤수의 수송협력사 운임이 다른 고객사 단가와 다릅니다. 칸에 마우스를 올리면 금액이 보입니다.</span>` : (filledN ? `같은 구간에 이미 적힌 수송협력사 운임으로 빈칸 ${filledN}곳을 채웠습니다. 견적 없는 톤수는 톤수 버튼으로 빼 주세요.` : '');
      return n;
    }
    const contractName = () => (L.partners || []).find(x => String(x.id) === form.contract_partner_id?.value)?.name || '';
    function drawTable() {
      drawChips();
      const cell = (k, v, extra = '') => `<td><input class="inp num sm" data-k="${k}" ${extra} inputmode="numeric" value="${esc(money(v))}" style="height:32px;min-width:110px"></td>`;
      form.querySelector('[data-ton-table]').innerHTML = `<table class="t"><thead><tr><th>톤수</th><th class="r">고객사 단가${form.contract_partner_id?.value ? ` <span class="sub">(계약사 ${esc(contractName())})</span>` : ''}</th>${canTarget ? '<th class="r" title="다른 고객사가 같은 구간을 문의할 때 안내하는 단가 (내부 직원만)">목표단가</th>' : ''}${canBuy ? `<th class="r">1차 협력사${form.first_carrier_id?.value ? ' · ' + esc(nameOf(form.first_carrier_id.value)) : ''}</th>${hauls.map(h => `<th class="r">수송 · ${esc(nameOf(h))}</th>`).join('')}<th class="r">손익</th>` : ''}</tr></thead><tbody>
        ${tons.filter(vt => shown.has(vt)).map(vt => { const t = tonMap.get(vt) || {}; return `<tr data-ton="${esc(vt)}"><td><b>${esc(vt)}</b></td>${cell('sale', t.sale)}${canTarget ? cell('target', t.target) : ''}${canBuy ? cell('first', t.first) + hauls.map(h => `<td><input class="inp num sm" data-sub="${h}" inputmode="numeric" value="${esc(money(t.subs?.[h]))}" style="height:32px;min-width:110px"></td>`).join('') + '<td class="r" data-pnl style="min-width:130px"></td>' : ''}</tr>`; }).join('')}
      </tbody></table><p class="sub" style="margin:6px 0 0">빈칸과 뺀 톤수는 저장하지 않습니다. 금액은 원, 부가세 별도.${canBuy ? ' 수송협력사 단가를 넣으면 (가장 큰 금액 + 2만 원)이 고객사 단가·목표단가로, 그 금액 × 0.985 를 500원 단위로 올린 값이 1차 협력사 단가로 자동으로 들어갑니다 (직접 고친 칸은 그대로). 손익은 계약사(고객사)→1차, 1차→수송협력사(업체별)를 각각 금액과 손익률(받는 단가 대비)로 보여 줍니다.' : ''}${canTarget ? ' 목표단가는 다른 고객사가 같은 구간을 문의할 때 안내하는 금액으로, 배차 등록에서 구간·톤수에 맞춰 자동으로 나옵니다 (내부 직원만).' : ''}</p>`;
      form.querySelectorAll('[data-ton]').forEach(tr => { seedAuto(tr); recalc(tr); });
      markKnown();
    }
    function drawHauls() {
      const box = form.querySelector('[data-hauls]'); if (!box) return;
      box.innerHTML = hauls.length ? hauls.map(h => `<span class="tag">${esc(nameOf(h))} <button type="button" class="x-btn" data-haul-rm="${h}" aria-label="빼기" style="width:18px;height:18px">×</button></span>`).join('') : '<span class="sub">아직 없음</span>';
    }
    drawHauls(); drawTable(); loadKnown(!r.id); // 저장된 단가는 열기만 해서 새 금액이 생기지 않게 (구간·수송협력사를 바꿀 때만 채움)
    form.querySelector('[data-haul-add]')?.addEventListener('click', () => {
      const v = form.querySelector('[data-haul-pick]').value;
      if (!v) return;
      if (v === form.first_carrier_id.value) { toast('1차 협력사와 같은 업체는 수송협력사로 넣을 수 없습니다.', true); return; }
      if (!hauls.includes(v)) { readTable(); hauls.push(v); drawHauls(); drawTable(); loadKnown(); }
    });
    form.querySelector('[data-hauls]')?.addEventListener('click', e => {
      const b = e.target.closest('[data-haul-rm]'); if (!b) return;
      readTable();
      const has = [...tonMap.values()].some(t => t.subs?.[b.dataset.haulRm]);
      if (has && !confirm(`${nameOf(b.dataset.haulRm)}의 단가도 함께 지워집니다. 뺄까요?`)) return;
      hauls = hauls.filter(h => h !== b.dataset.haulRm); drawHauls(); drawTable();
    });
    form.contract_partner_id?.addEventListener('change', () => { readTable(); drawTable(); });
    // 고객사를 고르면 그 고객사의 다른 단가에 적힌 계약사를 기본으로 (직접 고른 계약사는 그대로, 자동으로 넣은 것만 바꾸거나 비움)
    let autoContract = null;
    form.contract_partner_id?.addEventListener('change', () => { autoContract = null; });
    form.customer_id.addEventListener('change', async () => {
      const sel = form.contract_partner_id;
      if (!sel || (sel.value && sel.value !== autoContract)) return;
      let next = '';
      if (form.customer_id.value) {
        try { next = String((await api('/transport/rate-sets', { query: { customer_id: form.customer_id.value } })).items.find(x => x.contract_partner_id)?.contract_partner_id || ''); } catch { /* 없으면 비움 */ }
      }
      if (sel.value && sel.value !== autoContract) return; // 기다리는 사이 직접 고름
      sel.value = next; autoContract = next || null; readTable(); drawTable();
    });
    form.first_carrier_id?.addEventListener('change', () => { readTable(); hauls = hauls.filter(h => h !== form.first_carrier_id.value); drawHauls(); drawTable(); });
    form.addEventListener('input', e => { if (e.target.matches('.num')) { const n = e.target.value.replace(/[^\d]/g, ''); e.target.value = n ? Number(n).toLocaleString('ko-KR') : ''; } });
    // 수송협력사 단가 → 자동 계산 (그 줄에서 가장 큰 수송협력사 단가 기준)
    //   고객사 단가 = 목표단가 = 수송협력사 + 20,000원, 1차 협력사 = 고객사 단가 × 0.985 를 500원 단위로 올림
    //   직접 고친 칸은 그대로 두고, 비어 있거나 앞서 자동으로 넣은 칸만 바꿈. 1차는 그 시점의 고객사 단가 칸 기준
    function recalc(tr) {
      const auto = autoVals.get(tr.dataset.ton) || {};
      const top = topOf(tr), base = top ? top + 20000 : 0;
      // 직접 고친(지운) 칸은 그대로
      const put = (k, v) => { const inp = tr.querySelector(`[data-k=${k}]`); if (!inp || auto['m_' + k] || (inp.value !== '' && inp.value !== auto[k])) return; inp.value = fmt(v); auto[k] = inp.value; };
      put('sale', base); put('target', base);
      // 1차 협력사 단가는 수송협력사 금액이 있거나 1차 협력사를 골랐을 때만 (매출 단가만 넣을 때 저장 오류가 나지 않게)
      if (top || form.first_carrier_id?.value) put('first', firstOf(numOf(tr.querySelector('[data-k=sale]')?.value)));
      autoVals.set(tr.dataset.ton, auto);
      drawPnl(tr);
    }
    // 저장된 단가를 열 때: 식과 맞는 칸은 자동값으로 봄 (수송협력사 금액을 바꾸면 따라 바뀌게)
    function seedAuto(tr) {
      if (autoVals.has(tr.dataset.ton)) return;
      const auto = {}, top = topOf(tr), v = k => tr.querySelector(`[data-k=${k}]`)?.value ?? '';
      if (top && v('sale') === fmt(top + 20000)) auto.sale = v('sale');
      if (top && v('target') === fmt(top + 20000)) auto.target = v('target');
      if (v('first') && v('first') === fmt(firstOf(numOf(v('sale'))))) auto.first = v('first');
      // 값이 하나라도 있는 줄(저장된 단가): 식과 맞은 칸만 자동, 나머지는 빈칸까지 직접 적은 값 (일부러 비운 칸이 열기만 해도 채워지지 않게)
      const filled = ['sale', 'target', 'first'].some(k => v(k) !== '') || top > 0;
      if (filled) for (const k of ['sale', 'target', 'first']) if (auto[k] === undefined) auto['m_' + k] = true;
      autoVals.set(tr.dataset.ton, auto);
    }
    form.addEventListener('input', e => {
      const tr = e.target.closest('[data-ton]');
      if (!tr) return;
      if (e.target.matches('[data-k]')) { const auto = autoVals.get(tr.dataset.ton) || {}; delete auto[e.target.dataset.k]; auto['m_' + e.target.dataset.k] = true; autoVals.set(tr.dataset.ton, auto); }
      if (e.target.matches('[data-k], [data-sub]')) recalc(tr);
      if (e.target.matches('[data-sub]')) markKnown();
    });
    m.el.querySelector('[data-ok]').onclick = async () => {
      if (canBuy && markKnown() && !confirm('같은 구간·톤수의 수송협력사 운임이 다른 고객사 단가와 다른 칸이 있습니다 (주황색). 그대로 저장할까요?')) return;
      readTable(); readVias(); readOrigins();
      const amt = v => String(v ?? '').replace(/[^\d]/g, '');
      const body = {
        customer_id: form.customer_id.value, contract_partner_id: form.contract_partner_id?.value || '', valid_from: form.valid_from.value, valid_to: form.valid_to.value, memo: form.memo.value,
        origin: form.origin.value.trim(), origin_sido: form.origin_sido.value, origin_sigungu: form.origin_sigungu.value, origin_dong: form.origin_dong.value,
        destination: form.destination.value.trim(), dest_sido: form.dest_sido.value, dest_sigungu: form.dest_sigungu.value, dest_dong: form.dest_dong.value,
        waypoints: vias.map(w => w.name).filter(Boolean),
        extra_origins: origins.filter(o => o.name).map(o => ({ origin: o.name, origin_sido: o.sido || '', origin_sigungu: o.sigungu || '', origin_dong: o.dong || '' })),
        first_carrier_id: form.first_carrier_id?.value || '', haul_carrier_ids: hauls,
        tons: [...tonMap.values()].filter(t => shown.has(t.vehicle_type)).map(t => ({ vehicle_type: t.vehicle_type, sale: amt(t.sale), target: canTarget ? amt(t.target) : null, first: amt(t.first), subs: Object.fromEntries(Object.entries(t.subs || {}).map(([k, v]) => [k, amt(v)])) })),
      };
      try {
        if (r.id) { const res = await api(`/transport/rate-sets/${r.id}`, { method: 'PUT', body }); if (res.count > 1) { m.close(); toast(`상차지 ${res.count}곳에 함께 저장했습니다.`); loadSets(); return; } }
        else { const res = await api('/transport/rate-sets', { method: 'POST', body }); if ((res.ids || []).length > 1) { m.close(); toast(`상차지 ${res.ids.length}곳으로 저장했습니다.`); loadSets(); return; } }
        m.close(); toast('저장했습니다.'); loadSets();
      } catch (e) { showErrors(form, e); if (e.fields?.tons) toast(e.fields.tons, true); if (e.fields?.extra_origins) toast(e.fields.extra_origins, true); }
    };
    m.el.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!confirm((r.group_origins?.length ? '이 상차지의 단가만 삭제합니다. ' : '') + '이 수송 단가를 삭제할까요? 배차에 쓰인 단가는 기록을 위해 사용 중지로 남습니다.')) return;
      try { await api(`/transport/rate-sets/${r.id}`, { method: 'DELETE' }); m.close(); toast('삭제했습니다.'); loadSets(); } catch (e) { fail(e); }
    });
  }
  editSetOpen = editSet;
  await loadSets();
  await load();
}
