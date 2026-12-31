// 수송 단가: 노선(상차지·경유지·하차지) 하나에 수송협력사 단가·목표단가가 공통, 그 안에 고객사·1차 협력사 단가를 더함 (12-21, 12-31 사용자 요청)
// 예전 한 줄 단가(엑셀 일괄 등록)는 아래 "개별 단가"에 그대로 보임
import { api, can, state, esc, fail, formData, icon, lookups, modal, nameOptions, options, showErrors, toast, today, won } from '../core.js';
import { combo } from '../combo.js';
import { arrange, DEFAULTS, firstOf, saleOf, targetOf } from '../rate-rules.js';
import { addrField, addressRow, bindAddr, bindPlace, findPlace, placeList, regionLabel, searchAddress } from '../address.js';

let f = { rate_type: '', customer_id: '', dest_sido: '', q: '' };
let sf = { customer_id: '', from: '', to: '', both: '', q: '' }; // 수송 단가 묶음 조회 (구간: 상차지·하차지 주소구분)
let editSetOpen = () => {}; // 점검 창에서 단가 열기
let rules = { ...DEFAULTS }; // 단가 규칙 ([단가 규칙]에서 바꿈)

export async function render(page, actions) {
  const L = await lookups(true); // 기준정보(톤수 등)를 방금 고쳤어도 바로 반영
  const editable = can('transport.rate.edit');
  const canQuote = can('quote.view') && can('transport.amount.sale') && state.user.internal; // 견적의 계약단가 가져오기
  const canRule = can('transport.amount.purchase') && can('transport.amount.sale') && state.user.internal;
  if (canRule) try { rules = (await api('/transport/rate-rules')).rules; } catch (e) { fail(e); }
  actions.innerHTML = `${canRule ? '<button type="button" class="btn" data-rules>단가 규칙</button>' : ''}${can('transport.amount.purchase') && state.user.internal ? '<button type="button" class="btn" data-check>협력사 운임 점검</button>' : ''}
    ${editable ? `<button type="button" class="btn primary" data-new>${icon.plus}단가 추가</button>` : ''}`;
  page.innerHTML = `
  <div class="notice navy"><span>노선(상차지·경유지·하차지)은 하나만 두고, 그 안에 고객사마다 <b>계약단가(매출)</b>와 <b>1차 협력사 단가(매입)</b>를 추가합니다. <b>수송협력사 단가</b>와 <b>목표단가</b>는 노선에 하나로 공통입니다. 배차를 등록하면 같은 센터 단가를 먼저, 없으면 같은 읍면동·시군구 단가를 찾고, 상차지와 하차지가 바뀐 역방향 배차에도 적용합니다.</span></div>
  <div class="filters" data-sf>
    <label class="field inline">고객사<select class="inp" name="customer_id">${options(L.customers, sf.customer_id, { empty: '전체' })}</select></label>
    <label class="field inline">상차지<input class="inp" name="from" value="${esc(sf.from)}" placeholder="센터명·주소구분 (예: 용인 백암)" style="width:200px"></label>
    <span aria-hidden="true" style="align-self:end;padding-bottom:10px">→</span>
    <label class="field inline">하차지<input class="inp" name="to" value="${esc(sf.to)}" placeholder="센터명·주소구분 (예: 강남구)" style="width:200px"></label>
    <label class="field inline" style="flex-direction:row;align-items:center;gap:6px"><input type="checkbox" name="both"${sf.both ? ' checked' : ''}> 역방향 포함</label>
    <label class="field inline">검색<input class="inp" name="q" value="${esc(sf.q)}" placeholder="센터명, 지역, 고객사, 메모"></label>
    ${canRule && editable ? '<button type="button" class="btn sm" data-apply-rules style="align-self:end;height:40px;margin-left:auto" title="아래 목록에 나온 노선의 단가를 지금 단가 규칙으로 다시 계산해 보고 고칩니다">목록에 규칙 적용</button>' : ''}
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
  // 고객사는 센터처럼 이름을 적어 찾음 (12-31 사용자). 상호명으로 적어도 찾고, 비우면 전체·공통
  const custFull = o => (L.partners || []).find(p => String(p.customer_id) === o.value)?.full_name || '';
  const custCombo = sel => combo(sel, { extra: custFull });
  const carrCombo = (sel, placeholder) => combo(sel, { placeholder, extra: o => (L.partners || []).find(p => String(p.carrier_id) === o.value)?.full_name || '' });
  custCombo(sfBox.querySelector('[name=customer_id]'));
  sfBox.addEventListener('change', e => { if (e.target.type === 'checkbox' || !e.target.name) return; sf[e.target.name] = e.target.name === 'customer_id' ? e.target.value : e.target.value.trim(); loadSets(); });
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
      ? `<p class="sub" style="margin:0 0 8px">같은 구간(역방향 포함)·톤수·수송협력사인데 운임이 다른 곳 ${items.length}건입니다. 금액을 누르면 그 노선이 열립니다.</p>
        <div class="scroll-x"><table class="t"><thead><tr><th>구간</th><th>톤수</th><th>수송협력사</th><th>고객사별 운임</th></tr></thead><tbody>
        ${items.map(c => `<tr><td class="wrap">${esc(c.route)}</td><td>${esc(c.vehicle_type)}</td><td><b>${esc(c.carrier_name)}</b></td>
          <td class="wrap">${c.items.map(x => `<button type="button" class="btn link sm" data-open="${x.route_id}" style="height:24px">${esc(x.customer_name)} ${won(x.amount)}원</button>`).join(' ')}</td></tr>`).join('')}
        </tbody></table></div>`
      : '<div class="empty">고객사마다 다르게 적힌 수송협력사 운임이 없습니다.</div>', { wide: true });
    m.el.addEventListener('click', async e => {
      const b = e.target.closest('[data-open]'); if (!b) return;
      m.close(); try { editSetOpen(await api(`/transport/rate-routes/${b.dataset.open}`)); } catch (er) { fail(er); }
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
  actions.querySelector('[data-rules]')?.addEventListener('click', editRules);
  page.querySelector('[data-apply-rules]')?.addEventListener('click', applyRules);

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
    custCombo(form.customer_id); carrCombo(form.carrier_id);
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
  let setsSeq = 0, shownRoutes = [];
  const subsOf = r => Object.fromEntries(r.prices.map(p => [p.vehicle_type, Object.values(p.subs || {}).map(Number).filter(v => v > 0)]));
  const tonsOf = r => { const have = new Set([...r.prices, ...r.lines.flatMap(l => l.tons)].map(t => t.vehicle_type)); return [...tonList().filter(t => have.has(t)), ...[...have].filter(t => !tonList().includes(t))]; };
  async function loadSets() {
    const box = page.querySelector('[data-sets]');
    const seq = ++setsSeq; // 빨리 입력할 때 늦게 온 이전 검색 결과가 덮어쓰지 않게
    let rows; try { rows = (await api('/transport/rate-routes', { query: sf })).items; } catch (e) { fail(e); return; }
    if (seq !== setsSeq) return;
    shownRoutes = rows;
    if (!rows.length) { box.innerHTML = `<div class="empty">${sf.from || sf.to || sf.q || sf.customer_id ? '조건에 맞는 수송 단가가 없습니다.' : '등록된 수송 단가가 없습니다. 오른쪽 위 [단가 추가]로 넣어 주세요.'}</div>`; return; }
    const span = v => !v.length ? '—' : Math.min(...v) === Math.max(...v) ? won(v[0]) : `${won(Math.min(...v))} ~ ${won(Math.max(...v))}`;
    const range = (t, k) => span(t.map(x => x[k]).filter(x => x != null));
    // 손익 금액 범위 + 손익률 범위 (받는 단가 대비)
    const pnlRange = list => { const v = list.filter(x => x.p != null && x.b); if (!v.length) return '—'; const q = v.map(x => x.p / x.b * 100), lo = Math.min(...q).toFixed(1), hi = Math.max(...q).toFixed(1); return `${span(v.map(x => x.p))}<br><span class="sub">${lo === hi ? lo : lo + ' ~ ' + hi}%</span>`; };
    const region = (r, k) => regionLabel(r[`${k}_sido`], r[`${k}_sigungu`], r[`${k}_dong`]);
    const same = (name, label) => name.replace(/\s/g, '') === label.replace(/[\s›]/g, '');
    const lineCells = (r, l, subs) => `<td class="wrap">${l.customer_id ? `<b>${esc(l.customer_name)}</b>` : '<span class="pill">공통</span>'}${l.contract_name ? `<br><span class="sub">계약사 ${esc(l.contract_name)}</span>` : ''}</td>
      ${canBuy ? `<td>${esc(l.first_carrier_name || '—')}</td>` : ''}<td class="r">${range(l.tons, 'sale')}</td>
      ${canBuy ? `<td class="r">${range(l.tons, 'first')}</td><td class="r">${pnlRange(l.tons.map(t => ({ p: t.sale != null && t.first != null ? t.sale - t.first : null, b: t.sale })))}</td><td class="r">${l.past ? '—' : pnlRange(l.tons.flatMap(t => (subs[t.vehicle_type] || []).map(v => ({ p: t.first != null ? t.first - v : null, b: t.first }))))}</td>` : ''}
      <td>${esc(l.valid_from)} ~${l.valid_to ? ' ' + esc(l.valid_to) : ''}${l.past ? '<br><span class="sub">지난 단가</span>' : ''}</td><td class="wrap sub">${esc(l.memo || '')}</td>`;
    let no = 0;
    const clash = rows.filter(r => r.clashes.length);
    box.innerHTML = `${clash.length ? `<div class="notice" style="margin:12px"><span>고객사마다 수송협력사 단가나 목표단가가 다르게 적힌 노선이 ${clash.length}곳 있습니다. 노선을 열어 맞는 금액을 골라 주세요: ${clash.slice(0, 20).map(r => `<button type="button" class="btn link sm" data-route="${r.id}" style="height:24px">${esc(r.origin)} → ${esc(r.destination)}</button>`).join(' ')}</span></div>` : ''}
    <table class="t rt"><thead><tr><th class="r">순번</th><th>하차지</th><th>경유지</th>${canBuy ? '<th>수송협력사</th><th class="r">수송협력사 단가</th>' : ''}${canTarget ? '<th class="r">목표단가</th>' : ''}<th>톤수</th><th>고객사</th>${canBuy ? '<th>1차 협력사</th>' : ''}<th class="r">계약단가</th>${canBuy ? '<th class="r">1차 협력사 단가</th><th class="r" title="계약단가 − 1차 협력사 단가">계약사 손익</th><th class="r" title="1차 협력사 단가 − 수송협력사 단가 (업체별, 최소 ~ 최대)">1차 손익</th>' : ''}<th>적용 기간</th><th>메모</th></tr></thead>
    ${arrange(rows).map(x => {
      if (x.type === 'head') return `<tbody><tr class="rt-head"><td colspan="99"><b>${esc(x.origin || '상차지 없음')} → ${esc(x.sido || '지역 없음')}</b> <span class="sub">${x.count}개 노선</span></td></tr></tbody>`;
      if (x.type === 'head2') return `<tbody><tr class="rt-city"><td colspan="99"><b>${esc(x.city)}</b></td></tr></tbody>`;
      const r = x.row, n = Math.max(1, r.lines.length), subs = subsOf(r), rs = n > 1 ? ` rowspan="${n}"` : '', dest = region(r, 'dest');
      return `<tbody class="${editable ? 'rt-route' : ''}">${(r.lines.length ? r.lines : [null]).map((l, i) => `<tr class="${editable ? 'click' : ''}${x.type === 'child' ? ' rt-child' : ''}" data-route="${r.id}" data-line="${l?.id || ''}">
        ${i ? '' : `<td class="r sub"${rs}>${++no}</td>
        <td class="wrap rt-dest"${rs}><span class="stack"><b>${esc(r.destination)}</b>${same(r.destination, dest) ? '' : `<span class="sub">${esc(dest)}</span>`}${editable ? `<button type="button" class="btn link sm" data-add-line="${r.id}" style="height:22px;align-self:flex-start;padding:0">+ 고객사 단가</button>` : ''}</span></td>
        <td class="wrap"${rs}>${r.waypoints.length ? esc(r.waypoints.join(' → ')) : '<span class="sub">—</span>'}</td>
        ${canBuy ? `<td class="wrap"${rs}>${r.haul_carriers.length ? esc(r.haul_carriers.map(c => c.name).join(', ')) : '<span class="sub">—</span>'}</td><td class="r"${rs}>${span(Object.values(subs).flat())}</td>` : ''}
        ${canTarget ? `<td class="r"${rs}>${range(r.prices, 'target')}</td>` : ''}<td class="wrap"${rs}>${esc(tonsOf(r).join(', '))}</td>`}
        ${l ? lineCells(r, l, subs) : '<td colspan="99" class="sub">고객사 단가 없음</td>'}</tr>`).join('')}</tbody>`;
    }).join('')}</table>`;
    if (editable) box.onclick = async e => {
      const el = e.target.closest('[data-add-line], [data-route]'); if (!el) return;
      try { const r = await api(`/transport/rate-routes/${el.dataset.addLine || el.dataset.route}`); editSet(r, el.dataset.addLine ? { add: {} } : { line: el.dataset.line }); } catch (er) { fail(er); }
    };
  }

  /** 목록에 나온 노선의 단가를 지금 규칙으로 다시 계산 → 바뀔 금액을 보여 주고 확인하면 저장 (12-31 사용자 "규칙관리") */
  function applyRules() {
    const m = modal('목록에 규칙 적용', `<form data-f style="display:flex;flex-direction:column;gap:12px">
      <p class="sub" style="margin:0">${esc(ruleText())}</p>
      <p style="margin:0">지금 목록에 나온 <b>노선 ${shownRoutes.length}곳</b>에서 바꿀 단가를 고르세요. 일부만 바꾸려면 창을 닫고 먼저 조회해 주세요.</p>
      <label class="rt-ck"><input type="checkbox" name="target" checked> 목표단가</label>
      <label class="rt-ck"><input type="checkbox" name="common"${rules.sale === 'none' ? ' disabled' : ''}> 계약단가 (공통 단가)</label>
      <label class="rt-ck"><input type="checkbox" name="sale"${rules.sale === 'none' ? ' disabled' : ''}> 계약단가 (고객사별) <span class="sub">고객사와 정한 금액이 바뀌니 주의하세요</span></label>
      <label class="rt-ck"><input type="checkbox" name="first"> 1차 협력사 단가</label>
      <div data-preview></div></form>`, { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok disabled>바꾸기</button>' });
    const form = m.el.querySelector('[data-f]'), ok = m.el.querySelector('[data-ok]');
    let items = [];
    const NAME = { target: '목표단가', sale: '계약단가', first: '1차 협력사' };
    function calc() {
      const on = k => form[k].checked;
      items = [];
      for (const r of shownRoutes) {
        const subs = subsOf(r);
        for (const p of r.prices) {
          const vt = p.vehicle_type, top = Math.max(0, ...(subs[vt] || [])); if (!top) continue;
          const want = targetOf(top, rules), target = on('target') ? want : p.target;
          const add = (kind, from, to, l) => { if (to && from !== to) items.push({ route_id: r.id, line_id: l?.id || null, vehicle_type: vt, kind, from, to, route: `${r.origin} → ${r.destination}`, who: l ? l.customer_name || '공통' : '' }); };
          if (on('target') && !r.clashes.some(c => !c.carrier_id && c.vehicle_type === vt)) add('target', p.target, want);
          for (const l of r.lines.filter(x => !x.past)) {
            const t = l.tons.find(x => x.vehicle_type === vt) || { sale: null, first: null };
            const sale = t.sale != null && on(l.customer_id ? 'sale' : 'common') ? saleOf(top, rules) || t.sale : t.sale; // 비워 둔 계약단가는 그대로
            add('sale', t.sale, sale, l);
            if (on('first') && t.first != null) add('first', t.first, firstOf(sale || target || want, rules), l);
          }
        }
      }
      ok.disabled = !items.length; ok.textContent = items.length ? `${items.length.toLocaleString('ko-KR')}칸 바꾸기` : '바꾸기';
      form.querySelector('[data-preview]').innerHTML = !items.length ? '<div class="empty">바뀌는 단가가 없습니다.</div>'
        : `<p class="sub" style="margin:0 0 6px">바뀌는 단가 ${items.length.toLocaleString('ko-KR')}칸${items.length > 200 ? ' (앞 200칸만 표시)' : ''}</p><div class="scroll-x" style="max-height:340px;overflow:auto"><table class="t"><thead><tr><th>노선</th><th>톤수</th><th>단가</th><th class="r">지금</th><th class="r">바뀔 금액</th></tr></thead><tbody>
          ${items.slice(0, 200).map(x => `<tr><td class="wrap">${esc(x.route)}</td><td>${esc(x.vehicle_type)}</td><td>${NAME[x.kind]}${x.who ? ` <span class="sub">${esc(x.who)}</span>` : ''}</td><td class="r">${x.from == null ? '빈칸' : won(x.from)}</td><td class="r"><b>${won(x.to)}</b></td></tr>`).join('')}</tbody></table></div>`;
    }
    form.addEventListener('change', calc); form.addEventListener('submit', e => e.preventDefault()); calc();
    ok.onclick = async () => {
      const ids = [...new Set(items.map(x => x.route_id))];
      if (!confirm(`노선 ${ids.length}곳의 단가 ${items.length}칸을 바꿀까요?`)) return;
      ok.disabled = true;
      let done = 0;
      try {
        for (let i = 0; i < ids.length; i += 20) { // 카페24는 큰 요청을 막으므로 나눠 보냄
          const part = new Set(ids.slice(i, i + 20));
          ok.textContent = `저장 중 ${done} / ${items.length}`;
          done += (await api('/transport/rate-routes/apply', { method: 'POST', body: { items: items.filter(x => part.has(x.route_id)).map(({ route, who, ...x }) => x) } })).count;
        }
        m.close(); toast(`${done.toLocaleString('ko-KR')}칸을 바꿨습니다.`);
      } catch (e) { m.close(); fail(e); if (done) toast(`${done}칸까지 바꾸고 멈췄습니다. ${e.message}`, true); }
      loadSets();
    };
  }

  /** 규칙을 한 줄 글로 */
  function ruleText(r = rules) {
    const up = { up: '올림', near: '반올림', down: '내림' }[r.first_round];
    return `목표단가 = 수송협력사(여러 곳이면 가장 큰 금액) + ${won(r.target_add)}원, 계약단가 ${r.sale === 'none' ? '자동 입력 안 함' : r.sale === 'add' ? `= 수송협력사 + ${won(r.sale_add)}원` : '= 목표단가'}, 1차 협력사 = 계약단가(비었으면 목표단가) × ${r.first_pct}% 를 ${won(r.first_unit)}원 단위 ${up}`;
  }
  // 단가 규칙 (12-31 사용자). 이미 저장된 단가는 그대로, 단가 창에서 [규칙대로 계산]을 눌러 저장해야 바뀜
  function editRules() {
    const n = (k, v, unit, w = 120) => `<span style="display:inline-flex;align-items:center;gap:6px"><input class="inp num sm" name="${k}" inputmode="decimal" value="${esc(v)}" style="width:${w}px;height:36px" aria-label="${k === 'first_pct' ? '비율' : k === 'first_unit' ? '끝수 단위' : '더할 금액'}"${editable ? '' : ' disabled'}>${unit}</span>`;
    const pick = (k, list, v) => `<select class="inp sm" name="${k}" style="width:auto;height:36px"${editable ? '' : ' disabled'}>${list.map(([a, b]) => `<option value="${a}"${a === v ? ' selected' : ''}>${b}</option>`).join('')}</select>`;
    const row = (t, body) => `<div class="field"><span>${t}</span><div style="font-weight:400;color:var(--ink,#222);display:flex;gap:10px;align-items:center;flex-wrap:wrap">${body}</div></div>`;
    const m = modal('단가 규칙', `<form data-f style="display:flex;flex-direction:column;gap:16px">
      <p class="sub" style="margin:0">수송협력사 단가를 넣으면 이 식으로 나머지 칸이 채워집니다. 수송협력사가 여러 곳이면 가장 큰 금액을 씁니다.</p>
      ${row('목표단가', `수송협력사 단가 + ${n('target_add', won(rules.target_add), '원')}`)}
      ${row('계약단가', `${pick('sale', [['target', '목표단가와 같게'], ['add', '수송협력사 단가 + 금액'], ['none', '자동으로 넣지 않음']], rules.sale)}<span data-sale-add>${n('sale_add', won(rules.sale_add), '원')}</span>`)}
      ${row('1차 협력사 단가', `계약단가(비었으면 목표단가) × ${n('first_pct', rules.first_pct, '%', 90)} 를 ${n('first_unit', won(rules.first_unit), '원 단위', 90)} ${pick('first_round', [['up', '올림'], ['near', '반올림'], ['down', '내림']], rules.first_round)}`)}
      <div class="notice navy"><span data-sample></span></div>
      <p class="sub" style="margin:0">규칙을 바꿔도 이미 저장된 단가는 바뀌지 않습니다. 바꾸려면 단가를 열어 [규칙대로 계산]을 누르고 저장하세요.</p>
    </form>`, { footer: `<button type="button" class="btn" data-close>${editable ? '취소' : '닫기'}</button>${editable ? '<button type="button" class="btn primary" data-ok>저장</button>' : ''}` });
    const form = m.el.querySelector('[data-f]');
    const read = () => { const x = formData(form); return { ...rules, ...x, target_add: num(x.target_add), sale_add: num(x.sale_add), first_unit: num(x.first_unit) || 1, first_pct: Number(x.first_pct) || 0 }; };
    const num = v => Number(String(v || '').replace(/[^\d]/g, '')) || 0;
    const draw = () => {
      const r = editable ? read() : rules, top = 200000, target = targetOf(top, r), sale = saleOf(top, r);
      form.querySelector('[data-sale-add]').hidden = r.sale !== 'add';
      form.querySelector('[data-sample]').textContent = `예: 수송협력사 ${won(top)}원 → 목표단가 ${won(target)}원, 계약단가 ${sale ? won(sale) + '원' : '빈칸'}, 1차 협력사 ${won(firstOf(sale || target, r))}원`;
    };
    form.addEventListener('input', e => { if (e.target.matches('.num') && e.target.name !== 'first_pct') { const v = num(e.target.value); e.target.value = e.target.value === '' ? '' : v.toLocaleString('ko-KR'); } draw(); });
    form.addEventListener('submit', e => e.preventDefault());
    draw();
    m.el.querySelector('[data-ok]')?.addEventListener('click', async () => {
      try { rules = (await api('/transport/rate-rules', { method: 'PUT', body: formData(form) })).rules; m.close(); toast('단가 규칙을 저장했습니다. 저장된 단가는 그대로입니다.'); } catch (e) { showErrors(form, e); }
    });
  }

  /** 노선 창. r = 노선(없으면 새로), open = { line: 처음 볼 줄 번호 } 또는 { add: 새 줄에 넣을 값 } */
  function editSet(r, open = {}) {
    const newLine = (x = {}) => ({ id: 0, customer_id: '', contract_partner_id: '', first_carrier_id: '', valid_from: today().slice(0, 8) + '01', valid_to: '', memo: '', ...x, tons: x.tons || new Map() });
    r = r || { waypoints: [], haul_carriers: [], prices: [], lines: [], clashes: [] };
    const lines = r.lines.map(l => ({ ...l, tons: new Map(l.tons.map(t => [t.vehicle_type, { sale: t.sale, first: t.first }])) }));
    // 새 고객사 줄의 1차 협력사는 이 노선에서 쓰던 곳을 기본으로
    const freshLine = x => newLine({ first_carrier_id: lines.find(l => l.first_carrier_id)?.first_carrier_id || '', ...x });
    if (!lines.length || open.add) lines.push(freshLine({ customer_id: sf.customer_id || '', ...open.add }));
    let cur = open.add || !open.line ? (open.add ? lines.length - 1 : 0) : Math.max(0, lines.findIndex(l => String(l.id) === String(open.line)));
    const removed = [], quotesOf = new Map(); // 고객사마다 운송비 견적
    let hauls = (r.haul_carriers || []).map(c => String(c.id));
    let vias = (r.waypoints || []).map(name => ({ name }));
    const tonMap = new Map(r.prices.map(t => [t.vehicle_type, { vehicle_type: t.vehicle_type, target: t.target, subs: { ...t.subs } }])); // 노선 공통: 목표단가·수송협력사
    const tons = [...new Set([...tonList(), ...tonMap.keys(), ...lines.flatMap(l => [...l.tons.keys()])])]; // 기준정보 톤수(1~18톤) 전부 + 예전에 넣은 톤수
    // 표에 보일 톤수: 기준정보 톤수 전부 (견적 없는 톤수는 톤수 버튼으로 빼기)
    const shown = new Set(tons);
    const carrierOpts = sel => options(L.carriers, sel, { empty: '선택' });
    const m = modal(r.id ? `수송 단가 · ${r.origin} → ${r.destination}` : '수송 단가 추가', `<form data-f data-no-contact-edit>
      <div class="grid g2" style="margin-top:10px">
        ${addrField('origin', '상차지', r, places, '', true)}
        ${addrField('dest', '하차지', r, places, '', true)}
      </div>
      <div data-found></div>
      ${r.group_origins?.length ? `<p class="sub" style="margin:6px 0 0;color:var(--navy)">함께 넣은 상차지: ${esc(r.group_origins.join(', '))}. 금액·하차지·협력사·기간을 고치거나 고객사를 더하면 이 상차지들에도 함께 반영됩니다 (상차지와 삭제는 각자).</p>` : ''}
      ${r.id ? '' : `<div data-origins style="display:flex;flex-direction:column;gap:10px;margin-top:10px"></div>
      <button type="button" class="btn link" data-add-origin style="height:30px;margin-top:4px" title="상차지마다 같은 하차지·단가로 노선이 따로 만들어집니다">+ 상차지 추가</button>`}
      <div data-vias style="display:flex;flex-direction:column;gap:10px;margin-top:10px"></div>
      <button type="button" class="btn link" data-add-via style="height:30px;margin-top:4px" title="경유지가 있으면 경유지가 같은 배차에만 적용됩니다">+ 경유지 추가</button>
      ${canBuy ? `<div class="field" style="margin-top:12px"><span>수송 협력사 선택</span>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><select class="inp" data-haul-pick style="width:260px">${carrierOpts('')}</select>
          <span data-hauls style="display:flex;gap:6px;flex-wrap:wrap"></span></div></div>` : ''}
      <div class="rt-lines"><div data-tabs class="rt-tabs"></div>
        <div class="grid" style="grid-template-columns:repeat(auto-fit, minmax(170px, 1fr));margin-top:10px">
          <label class="field">고객사<select class="inp" name="customer_id">${options(L.customers, '', { empty: '공통 (모든 고객사)' })}</select></label>
          <label class="field">계약사<select class="inp" name="contract_partner_id">${options(L.partners || [], '', { empty: '없음' })}</select></label>
          ${canBuy ? `<label class="field">1차 협력사<select class="inp" name="first_carrier_id">${carrierOpts('')}</select></label>` : ''}
          <label class="field">적용 시작<input class="inp" type="date" name="valid_from"></label>
          <label class="field" title="비우면 계속 적용됩니다">적용 종료<input class="inp" type="date" name="valid_to"></label>
          <label class="field">메모<input class="inp" name="memo"></label>
        </div>${canQuote ? '<div data-quotes style="gap:8px;align-items:center;margin-top:8px;min-height:32px;display:none"></div>' : ''}<p class="sub" data-line-note style="margin:6px 0 0"></p></div>
      <div data-ton-chips style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:12px"></div>
      <div class="scroll-x" style="margin-top:8px" data-ton-table></div>
      <p class="sub" data-known-note style="margin:4px 0 0"></p>
    </form>`, { wide: true, footer: `${r.id && canBuy ? '<button type="button" class="btn warn" data-del style="margin-right:auto">노선 삭제</button>' : ''}<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>` });
    m.el.classList.add('xwide');
    const form = m.el.querySelector('[data-f]');
    custCombo(form.customer_id);
    combo(form.contract_partner_id, { extra: o => (L.partners || []).find(p => String(p.id) === o.value)?.full_name || '' });
    carrCombo(form.first_carrier_id);
    carrCombo(form.querySelector('[data-haul-pick]'), '이름을 적어 추가');
    // 고객사 줄 (탭 하나 = 고객사 + 1차 협력사). 표의 계약단가·1차 칸은 지금 보는 줄 것
    const FIELDS = ['customer_id', 'contract_partner_id', 'first_carrier_id', 'valid_from', 'valid_to', 'memo'];
    const line = () => lines[cur];
    const custName = l => (l.customer_id ? L.customers.find(c => String(c.id) === String(l.customer_id))?.name || l.customer_name || '' : '공통');
    const readLine = () => FIELDS.forEach(k => { if (form[k]) line()[k] = form[k].value; });
    function drawTabs() {
      form.querySelector('[data-tabs]').innerHTML = `<b style="margin-right:4px">고객사 단가</b>` + lines.map((l, i) => `<button type="button" class="btn sm" data-tab="${i}" aria-pressed="${i === cur}">${esc(custName(l))}${canBuy && l.first_carrier_id ? ` <span>· ${esc(nameOf(l.first_carrier_id))}</span>` : ''}${l.past ? ' <span>(지난 단가)</span>' : ''}</button>`).join('')
        + `<button type="button" class="btn link sm" data-tab-add>+ 고객사 추가</button>${lines.length > 1 && (canBuy || !line().id) ? '<button type="button" class="btn link sm" data-tab-rm style="margin-left:auto;color:var(--orange)">이 고객사 단가 빼기</button>' : ''}`;
      form.querySelector('[data-line-note]').textContent = line().past ? '새 적용일로 바뀌었거나 기간이 끝난 단가입니다. 수송협력사 단가를 고쳐도 이 단가에는 그때 금액이 그대로 남습니다.' : '';
    }
    function showLine() {
      FIELDS.forEach(k => { if (form[k]) form[k].value = line()[k] ?? ''; });
      autoContract = null; drawTabs(); drawTable(); loadQuotes();
    }
    form.querySelector('[data-tabs]').addEventListener('click', e => {
      const t = e.target.closest('[data-tab]');
      if (t) { if (+t.dataset.tab === cur) return; readTable(); readLine(); cur = +t.dataset.tab; showLine(); return; }
      if (e.target.closest('[data-tab-add]')) { readTable(); readLine(); lines.push(freshLine()); cur = lines.length - 1; showLine(); form.customer_id.previousElementSibling.querySelector('input').focus(); return; }
      if (e.target.closest('[data-tab-rm]')) {
        if (line().id && !confirm(`${custName(line())} 단가를 뺄까요? 저장을 누르면 지워지고, 배차에 쓰인 단가는 기록으로 남습니다.`)) return;
        readTable(); readLine();
        if (line().id) removed.push(line().id);
        lines.splice(cur, 1); autoVals.clear(); cur = Math.max(0, cur - 1); showLine();
      }
    });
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
        const lt = line().tons.get(tr.dataset.ton) || {};
        lt.sale = tr.querySelector('[data-k=sale]')?.value ?? lt.sale;
        if (canTarget) t.target = tr.querySelector('[data-k=target]')?.value ?? t.target;
        if (canBuy) {
          lt.first = tr.querySelector('[data-k=first]').value;
          t.subs = Object.fromEntries([...tr.querySelectorAll('[data-sub]')].map(x => [x.dataset.sub, x.value]));
        }
        tonMap.set(t.vehicle_type, t); line().tons.set(t.vehicle_type, lt);
      });
    }
    function drawChips() {
      form.querySelector('[data-ton-chips]').innerHTML = `<span class="sub" style="margin-right:4px">톤수 (눌러서 빼기·넣기)</span>`
        + tons.map(vt => `<button type="button" class="btn sm" data-ton-chip="${esc(vt)}" aria-pressed="${shown.has(vt)}" style="height:28px;${shown.has(vt) ? 'background:var(--navy);color:#fff;border-color:var(--navy)' : 'color:var(--muted,#888)'}">${esc(vt)}</button>`).join('')
        + `<button type="button" class="btn link sm" data-ton-all style="height:28px">모두 넣기</button><button type="button" class="btn link sm" data-ton-none style="height:28px">모두 빼기</button>${canRule ? '<button type="button" class="btn sm" data-by-rule style="height:28px;margin-left:auto" title="직접 고친 칸도 지금 단가 규칙으로 다시 계산합니다">규칙대로 계산</button>' : ''}`;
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
    // 지금 규칙으로 다시 계산: 수송협력사 단가가 있는 톤수만, 직접 고친 칸까지 (12-31 사용자 "규칙관리"). 저장해야 남음
    form.querySelector('[data-ton-chips]').addEventListener('click', e => {
      if (!e.target.closest('[data-by-rule]')) return;
      const jobs = [];
      form.querySelectorAll('[data-ton]').forEach(tr => {
        const top = topOf(tr); if (!top) return;
        const target = targetOf(top, rules), cur = numOf(tr.querySelector('[data-k=sale]')?.value);
        const sale = saleOf(top, rules) || cur; // 계약단가를 자동으로 넣지 않는 규칙이면 적힌 값 그대로
        for (const [k, v] of [['target', target], ['sale', sale], ['first', firstOf(sale || target, rules)]]) {
          const inp = tr.querySelector(`[data-k=${k}]`);
          if (inp && inp.value !== fmt(v)) jobs.push([tr, k, inp, v]);
        }
      });
      if (!jobs.length) { toast('이미 규칙과 같습니다. (수송협력사 단가가 있는 톤수만 계산합니다)'); return; }
      const over = jobs.filter(j => j[2].value !== '').length;
      if (over && !confirm(`이미 적힌 칸 ${over}곳의 금액이 지금 규칙대로 바뀝니다. 계산할까요? (저장을 눌러야 반영됩니다)`)) return;
      jobs.forEach(([tr, k, inp, v]) => { inp.value = fmt(v); const a = autoVals.get(akey(tr)) || {}; a[k] = inp.value; delete a['m_' + k]; autoVals.set(akey(tr), a); });
      form.querySelectorAll('[data-ton]').forEach(drawPnl);
      toast(`${jobs.length}칸을 규칙대로 계산했습니다. 저장을 눌러야 반영됩니다.`);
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
      const hauls = [...tr.querySelectorAll('[data-sub]')].filter(x => x.dataset.sub !== form.first_carrier_id?.value).map(x => ({ id: x.dataset.sub, v: Number(x.value.replace(/[^\d]/g, '')) || 0 })).filter(h => h.v);
      cell.innerHTML = `<span class="stack" style="align-items:flex-end;gap:2px">
        <span style="white-space:nowrap">${form.contract_partner_id?.value ? '계약사' : '고객사'}→1차 ${w(ours)} ${pct(ours, sale)}</span>
        ${hauls.length ? hauls.map(h => `<span style="white-space:nowrap">1차→${esc(nameOf(h.id) || '수송')} ${w(first - h.v)} ${pct(first - h.v, first)}</span>`).join('') : '<span class="sub">1차→수송 —</span>'}</span>`;
    }
    const autoVals = new Map(), akey = tr => `${cur}|${tr.dataset.ton}`; // 줄마다 자동으로 넣은 칸
    const fmt = n => n ? n.toLocaleString('ko-KR') : '';
    const numOf = x => Number(String(x || '').replace(/[^\d]/g, '')) || 0;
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
      // 이미 있는 노선이면 새로 만들지 않고 그 노선을 열게
      try {
        const f = await api('/transport/rate-routes/find', { query: q });
        form.querySelector('[data-found]').innerHTML = f.same || f.reverse ? `<div class="notice${f.same ? '' : ' navy'}" style="margin-top:8px"><span>${f.same ? '이미 등록된 노선입니다. 그 노선 안에 고객사 단가를 추가해 주세요.' : '반대 방향 노선이 이미 있습니다. 배차에는 그 단가가 양쪽 방향에 모두 적용됩니다.'} <button type="button" class="btn sm" data-goto="${f.same || f.reverse}">그 노선 열기</button></span></div>` : '';
      } catch { /* 안내만 */ }
      try { known = (await api('/transport/rate-sets/carrier-prices', { query: q })).items; } catch { known = []; }
      form.querySelectorAll('[data-ton] [data-sub]').forEach(inp => {
        // 여러 금액이 있으면 가장 많이 쓰인 금액으로
        const cnt = new Map(); knownOf(inp.dataset.sub, inp.closest('[data-ton]').dataset.ton).forEach(k => cnt.set(k.amount, (cnt.get(k.amount) || 0) + 1));
        const best = [...cnt.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
        if (fill && best && inp.value === '') { inp.value = won(best); filledN++; inp.dispatchEvent(new Event('input', { bubbles: true })); }
      });
      markKnown();
    }
    let pulled = null; // 가져온 견적·계약. 이미 있는 노선으로 옮기면 그 노선의 금액과 비교해 고르도록 창을 다시 띄움
    form.querySelector('[data-found]').addEventListener('click', async e => {
      const b = e.target.closest('[data-goto]'); if (!b) return;
      try {
        const x = await api(`/transport/rate-routes/${b.dataset.goto}`); readTable(); readLine(); // 적어 둔 계약단가·1차 단가도 가지고 감
        const l = line(), has = x.lines.find(y => !y.past && String(y.customer_id || '') === String(l.customer_id || ''));
        m.close(); editSet(x, has ? { line: has.id, pull: pulled } : { pull: pulled, add: { customer_id: l.customer_id, contract_partner_id: l.contract_partner_id, tons: l.tons, ...(l.first_carrier_id ? { first_carrier_id: l.first_carrier_id } : {}) } });
      } catch (er) { fail(er); }
    });
    const knownSoon = () => { clearTimeout(knownTimer); knownTimer = setTimeout(loadKnown, 300); };
    function markKnown() {
      let n = 0;
      form.querySelectorAll('[data-ton] [data-sub]').forEach(inp => {
        const ks = knownOf(inp.dataset.sub, inp.closest('[data-ton]').dataset.ton);
        const v = Number(inp.value.replace(/[^\d]/g, '')) || 0;
        const diff = v && ks.some(k => k.amount !== v);
        inp.style.outline = diff ? '2px solid var(--orange,#C2410C)' : '';
        inp.title = ks.length ? '반대 방향 노선: ' + ks.map(k => `${k.customer_name} ${won(k.amount)}원`).join(', ') : '';
        if (diff) n++;
      });
      const note = form.querySelector('[data-known-note]');
      if (note) note.innerHTML = n ? `<span style="color:var(--orange,#C2410C)">주황색 칸 ${n}곳: 같은 구간·톤수의 수송협력사 운임이 반대 방향 노선과 다릅니다. 칸에 마우스를 올리면 금액이 보입니다.</span>` : (filledN ? `반대 방향 노선의 수송협력사 운임으로 빈칸 ${filledN}곳을 채웠습니다. 견적 없는 톤수는 톤수 버튼으로 빼 주세요.` : '');
      return n;
    }
    const contractName = () => (L.partners || []).find(x => String(x.id) === form.contract_partner_id?.value)?.name || '';
    function drawTable() {
      drawChips();
      const cell = (k, v, extra = '') => `<td><input class="inp num sm" data-k="${k}" ${extra} inputmode="numeric" value="${esc(money(v))}" style="height:32px;min-width:110px"></td>`;
      // 고객사 줄끼리 금액이 달라 공통 금액을 못 정한 칸: 적힌 금액을 버튼으로 보여 주고 고르게
      const pick = (cid, vt, v) => { const c = v == null || v === '' ? r.clashes.find(x => x.carrier_id === Number(cid) && x.vehicle_type === vt) : null; return c ? `<span class="rt-clash">${c.items.map(x => `<button type="button" class="btn sm" data-use="${x.amount}" title="${esc(x.customers.join(', '))}">${won(x.amount)}</button>`).join('')}</span>` : ''; };
      const common = (canBuy ? hauls.length : 0) + (canTarget ? 1 : 0), own = canBuy ? 3 : 1;
      form.querySelector('[data-ton-table]').innerHTML = `<table class="t rt-form"><thead><tr><th rowspan="2">톤수</th>${common ? `<th colspan="${common}" class="rt-c">노선 공통</th>` : ''}<th colspan="${own}" class="rt-c rt-own">${esc(custName(line()))} 단가${form.contract_partner_id?.value ? ` <span class="sub">(계약사 ${esc(contractName())})</span>` : ''}</th></tr>
        <tr>${canBuy ? hauls.map(h => `<th class="r">수송 · ${esc(nameOf(h))}</th>`).join('') : ''}${canTarget ? '<th class="r" title="다른 고객사가 같은 구간을 문의할 때 안내하는 단가 (내부 직원만)">목표단가</th>' : ''}
        <th class="r rt-own" title="고객사에 청구하는 단가. 아직 계약 전이면 비워 두고 저장해도 됩니다">계약단가</th>${canBuy ? `<th class="r">1차 협력사${form.first_carrier_id?.value ? ' · ' + esc(nameOf(form.first_carrier_id.value)) : ''}</th><th class="r">손익</th>` : ''}</tr></thead><tbody>
        ${tons.filter(vt => shown.has(vt)).map(vt => { const t = tonMap.get(vt) || {}, lt = line().tons.get(vt) || {}; return `<tr data-ton="${esc(vt)}"><td><b>${esc(vt)}</b></td>${canBuy ? hauls.map(h => `<td><input class="inp num sm" data-sub="${h}" inputmode="numeric" value="${esc(money(t.subs?.[h]))}" style="height:32px;min-width:110px">${pick(h, vt, t.subs?.[h])}</td>`).join('') : ''}${canTarget ? cell('target', t.target).replace('</td>', pick(0, vt, t.target) + '</td>') : ''}${cell('sale', lt.sale).replace('<td>', '<td class="rt-own">')}${canBuy ? cell('first', lt.first) + '<td class="r" data-pnl style="min-width:130px"></td>' : ''}</tr>`; }).join('')}
      </tbody></table><p class="sub" style="margin:6px 0 0">금액은 원, 부가세 별도</p>`;
      form.querySelectorAll('[data-ton]').forEach(tr => { seedAuto(tr); recalc(tr); });
      markKnown();
    }
    function drawHauls() {
      const box = form.querySelector('[data-hauls]'); if (!box) return;
      box.innerHTML = hauls.length ? hauls.map(h => `<span class="tag">${esc(nameOf(h))} <button type="button" class="x-btn" data-haul-rm="${h}" aria-label="빼기" style="width:18px;height:18px">×</button></span>`).join('') : '<span class="sub">아직 없음</span>';
    }
    let autoContract = null;
    drawHauls(); showLine(); loadKnown(!r.id); // 저장된 단가는 열기만 해서 새 금액이 생기지 않게 (구간·수송협력사를 바꿀 때만 채움)
    // 이름을 고르면 바로 추가하고 칸을 비워 다음 업체를 이어 적게 함
    form.querySelector('[data-haul-pick]')?.addEventListener('change', e => {
      const v = e.target.value;
      if (!v) return;
      e.target.value = '';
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
    form.querySelector('[data-ton-table]').addEventListener('click', e => {
      const b = e.target.closest('[data-use]'); if (!b) return;
      const inp = b.closest('td').querySelector('input'); inp.value = won(Number(b.dataset.use)); inp.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // 고객사를 고르면 그 고객사의 다른 단가에 적힌 계약사를 기본으로 (직접 고른 계약사는 그대로, 자동으로 넣은 것만 바꾸거나 비움)
    form.contract_partner_id?.addEventListener('change', () => { autoContract = null; });
    form.customer_id.addEventListener('change', async () => {
      readTable(); readLine(); drawTabs(); drawTable(); loadQuotes();
      const sel = form.contract_partner_id;
      if (!sel || (sel.value && sel.value !== autoContract)) return;
      let next = '';
      if (form.customer_id.value) {
        try { next = String((await api('/transport/rate-sets', { query: { customer_id: form.customer_id.value } })).items.find(x => x.contract_partner_id)?.contract_partner_id || ''); } catch { /* 없으면 비움 */ }
      }
      if (sel.value && sel.value !== autoContract) return; // 기다리는 사이 직접 고름
      sel.value = next; autoContract = next || null; readTable(); drawTable();
    });
    // 견적·계약에서 가져오기 (12-31 사용자): 고객사를 고르면 그 고객사의 운송비 견적·계약을 보여 주고, 고른 금액만 넣음. 계약의 1차 = 1차 협력사 칸, 2차부터 = 수송협력사 칸. 저장해야 남음
    async function loadQuotes() {
      const box = form.querySelector('[data-quotes]'), cid = form.customer_id.value; if (!box) return;
      box.innerHTML = ''; box.style.display = cid ? 'flex' : 'none'; if (!cid) return;
      try {
        if (!quotesOf.has(cid)) quotesOf.set(cid, (await api('/quotes/transport', { query: { customer_id: cid } })).items);
      } catch { return; } // 견적을 못 불러와도 단가는 그대로 입력
      if (form.customer_id.value !== cid) return;
      const got = quotesOf.get(cid), n = got.length, cn = got.filter(x => x.kind === 'contract').length;
      box.innerHTML = n ? `<button type="button" class="btn sm" data-from-quote>견적·계약에서 가져오기</button><span class="sub">이 고객사의 운송비 ${[cn && `계약 ${cn}건`, n - cn && `견적 ${n - cn}건`].filter(Boolean).join(', ')}</span>` : '<span class="sub">이 고객사는 운송비가 들어간 견적이나 계약이 없습니다. 단가를 직접 입력하세요.</span>';
      if (open.pull) { const at = Math.max(0, got.findIndex(x => x.kind + x.id === open.pull)); open.pull = null; if (n) pickQuote(got, at); }
    }
    form.querySelector('[data-quotes]')?.addEventListener('click', e => { if (e.target.closest('[data-from-quote]')) { const got = quotesOf.get(form.customer_id.value) || []; pickQuote(got, Math.max(0, got.findIndex(x => x.rows.length))); } });
    function pickQuote(list, start = 0) {
      readTable(); readLine(); readOrigins(); readVias();
      const flat = v => String(v || '').replace(/\s+/g, '').toLowerCase();
      // 가져올 구간이 지금 창의 노선과 같은 곳인지: 같은 센터, 같은 이름, 같은 주소구분 이름
      const samePlace = (side, name, address) => {
        const now = form[side === 'dest' ? 'destination' : side].value.trim(), region = ['sido', 'sigungu', 'dong'].map(k => form[`${side}_${k}`].value).filter(Boolean).join(' ');
        const a = findPlace(places, now), b = findPlace(places, name);
        return a || b ? a === b : [flat(now), flat(region)].some(x => x && (x === flat(name) || x === flat(address)));
      };
      const viaOf = g => String(g.via || '').split(/→|\|/).map(x => x.trim()).filter(Boolean);
      // 견적에는 경유지 칸이 없어 비교하지 않음
      const isNow = g => samePlace('dest', g.dest, g.address) && (!g.from || !form.origin.value.trim() || samePlace('origin', g.from)) && (q.kind === 'quote' || viaOf(g).map(flat).join('|') === vias.map(v => flat(v.name)).filter(Boolean).join('|'));
      const w = modal(`견적·계약에서 가져오기 · ${custName(line())}`, `<form data-qf style="display:flex;flex-direction:column;gap:12px">
        <label class="field">견적·계약<select class="inp" name="quote">${list.map((q, i) => `<option value="${i}"${i === start ? ' selected' : ''}>${esc(`[${q.status_label}] ${q.title} · ${q.date}${q.quote_no ? ` · 견적 ${q.quote_no} (${q.revision}차)` : ' · 견적 없음'}${q.old && q.kind === 'quote' ? ' 이전 차수' : ''}`)}</option>`).join('')}</select></label>
        <div data-qinfo style="display:flex;flex-direction:column;gap:4px"></div>
        <label class="field" data-qdest>구간<select class="inp" name="dest"></select></label>
        <div class="scroll-x" data-qrows></div><div data-qnotes></div></form>`,
        { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>가져오기</button>' });
      w.el.classList.add('xwide');
      const qf = w.el.querySelector('[data-qf]'); qf.addEventListener('submit', e => e.preventDefault());
      let q, groups = [], cols = [], bare = false; // bare = 구간·단가 줄이 없는 계약: 계약사와 협력사 이름만
      const tonOf = t => tons.find(vt => flat(vt) === flat(t));
      const auto = (vt, k) => { const a = autoVals.get(`${cur}|${vt}`), v = numOf(line().tons.get(vt)?.[k]); return !!a?.[k] && numOf(a[k]) === v; };
      const had = (c, vt) => (c.k === 'sub' ? numOf(tonMap.get(vt)?.subs?.[c.cid]) : numOf(line().tons.get(vt)?.[c.k]));
      const amount = (c, x) => numOf(c.k === 'sale' ? x.price : x.subs?.[c.i]);
      // 1차 협력사가 이미 다른 곳이고 직접 적은 1차 단가가 있으면 체크해야 바뀜
      const firstClash = c => c.k === 'first' && line().first_carrier_id && String(line().first_carrier_id) !== c.cid && [...line().tons].some(([vt, t]) => numOf(t.first) && !auto(vt, 'first'));
      const makeCols = () => {
        const seen = new Set();
        cols = [{ k: 'sale', label: '계약단가' }, ...(canBuy && !q.hidden ? q.chain.map((c, i) => {
          const k = q.kind === 'contract' && !i ? 'first' : 'sub', cid = c.carrier_id ? String(c.carrier_id) : '', off = !cid || !L.carriers.some(x => String(x.id) === cid) ? '협력사 등록 필요' : seen.has(cid) ? '위 단계와 같은 업체' : '';
          if (cid) seen.add(cid);
          return { k, i, cid, off, label: `${c.label} ${c.name}` };
        }) : [])];
      };
      const drawRows = () => {
        const g = groups[qf.dest.value], box = w.el.querySelector('[data-qrows]'), notes = w.el.querySelector('[data-qnotes]');
        notes.innerHTML = '';
        if (bare) {
          const list = [...(q.contract_name ? [['계약사', q.contract_name, '계약사 칸', !q.contract_partner_id]] : []), ...cols.slice(1).map(c => [c.label.split(' ')[0], q.chain[c.i].name, c.off || (c.k === 'first' ? '1차 협력사 칸' : '수송협력사 칸'), !!c.off])];
          box.innerHTML = `<table class="t"><thead><tr><th>단계</th><th>업체</th><th>들어가는 칸</th></tr></thead><tbody>${list.map(([a, b, c, bad]) => `<tr><td>${esc(a)}</td><td><b>${esc(b)}</b></td><td${bad ? ' class="o"' : ''}>${esc(bad && a === '계약사' ? '거래처 등록 필요' : c)}</td></tr>`).join('')}</tbody></table>`;
          return;
        }
        if (!g) { box.innerHTML = `<div class="empty">${r.id && !groups.length ? `이 ${q.kind === 'contract' ? '계약' : '견적'}에는 이 노선의 구간이 없습니다.` : '구간을 고르세요.'}</div>`; return; }
        const blank = cols.map(() => 0);
        box.innerHTML = `<table class="t"><thead><tr><th></th><th>톤수</th><th>회전단위</th>${cols.map(c => `<th class="r">${esc(c.label)}<div class="sub${c.off || firstClash(c) ? ' o' : ''}">${c.off || (firstClash(c) ? `지금 1차는 ${esc(nameOf(line().first_carrier_id))}` : { sale: '고객사 단가', first: '1차 협력사 칸', sub: '수송협력사 칸' }[c.k])}</div></th>`).join('')}<th>비고</th></tr></thead><tbody>${g.rows.map((x, i) => {
          const vt = tonOf(x.ton), once = !x.trip || /^(1회전?|편도)$/.test(flat(x.trip)), why = !vt ? '기준정보에 없는 톤수' : !once ? '1회전 단가가 아님' : '';
          return `<tr><td><input type="checkbox" data-row aria-label="${esc(x.ton)} 모두"${vt ? '' : ' disabled'}></td><td><b>${esc(x.ton || '')}</b></td><td>${esc(x.trip || '')}</td>${cols.map((c, ci) => {
            const v = amount(c, x), same = g.rows.filter(y => flat(y.ton) === flat(x.ton) && amount(c, y)), was = vt ? had(c, vt) : 0;
            if (!v) { blank[ci]++; return '<td class="r"><span class="sub">빈칸</span></td>'; }
            const many = new Set(same.map(y => amount(c, y))).size > 1, diff = was && was !== v && !(c.k !== 'sub' && auto(vt, c.k)); // 같은 톤수에 금액이 여럿이거나 다른 금액이 적혀 있으면 직접 고르게
            const on = vt && once && !c.off && !many && !diff && !firstClash(c) && same[0] === x;
            return `<td class="r"><label style="display:inline-flex;gap:6px;align-items:center;white-space:nowrap"><input type="checkbox" data-q="${i}" data-ci="${ci}" aria-label="${esc(`${x.ton} ${c.label}`)}"${on ? ' checked' : ''}${!vt || c.off ? ' disabled' : ''}>${won(v)}</label>${diff || many ? `<div class="sub o">${diff ? `지금 ${won(was)}` : '금액이 여럿'}</div>` : ''}</td>`;
          }).join('')}<td class="wrap">${esc(x.note || '')}${why ? ` <span class="sub o">${why}</span>` : ''}</td></tr>`;
        }).join('')}</tbody></table>`;
        const off = cols.filter(c => c.off === '협력사 등록 필요'), empty = cols.map((c, i) => blank[i] && !c.off ? `${c.label} ${blank[i]}칸` : '').filter(Boolean);
        const say = [
          empty.length && `금액이 없어 빈칸으로 두는 곳: ${empty.join(', ')}`,
          off.length && `거래처 관리에 협력사로 등록되지 않아 넣지 못하는 곳: ${off.map(c => c.label).join(', ')}`,
        ].filter(Boolean);
        notes.innerHTML = say.map(t => `<p class="sub o" style="margin:0 0 4px">${esc(t)}</p>`).join('');
      };
      const drawQuote = () => {
        q = list[qf.quote.value]; makeCols(); const by = new Map();
        for (const x of q.rows) {
          if (!x.dest) continue;
          const k = [x.from, x.via, x.dest, x.address].map(flat).join('|');
          if (!by.has(k)) by.set(k, { from: (x.from || '').trim(), via: (x.via || '').trim(), dest: x.dest.trim(), address: (x.address || '').trim(), rows: [] });
          by.get(k).rows.push(x);
        }
        bare = q.kind === 'contract' && !by.size; w.el.querySelector('[data-qdest]').style.display = bare ? 'none' : '';
        groups = [...by.values()].filter(g => !r.id || isNow(g));
        const at = q.origins.map(o => o.split(' / ')), other = form.origin.value.trim() && at.length && !at.some(o => samePlace('origin', o[0].trim(), (o[1] || '').trim()));
        const chain = q.kind === 'contract' ? [q.contract_name, ...q.chain.map(c => `${c.label} ${c.name}`)].filter(Boolean).join(' → ') : '';
        w.el.querySelector('[data-qinfo]').innerHTML = (q.kind === 'contract' ? `<div>계약구조: <b>${esc(chain || '없음')}</b>${q.structure && q.chain.length > 1 ? ` <span class="sub">${esc(q.structure)}</span>` : ''}</div>${bare ? '<div class="sub o">이 계약의 운송비에는 구간과 단가가 적혀 있지 않아 업체 이름만 가져옵니다. 구간과 금액은 직접 넣어 주세요.</div>' : q.chain.length ? '' : '<div class="sub o">이 계약의 운송비에는 협력사가 적혀 있지 않아 계약단가와 계약사만 가져옵니다.</div>'}`
          : `<div>계약사: <b>${esc(q.contract_name || '없음')}</b></div><div class="sub o">아직 계약으로 등록하지 않은 견적이라 1차~5차 협력사가 없습니다. ${q.chain.length ? '계약단가와 견적에 적힌 운송사 단가만 가져옵니다.' : '계약단가만 가져옵니다.'}</div>`)
          + (q.hidden && canBuy ? `<div class="sub o">협력사 단가를 볼 권한이 없어 ${bare ? '계약사' : '계약단가'}만 가져옵니다.</div>` : '')
          + `<div class="sub${other ? ' o' : ''}">출발지: ${esc(q.origins.join(', ') || '적혀 있지 않음')}${other ? ' (지금 상차지와 다릅니다)' : ''}</div>`;
        const hit = groups.findIndex(isNow), pick = hit >= 0 ? hit : groups.length === 1 ? 0 : '';
        qf.dest.innerHTML = '<option value="">선택</option>' + groups.map((g, i) => `<option value="${i}"${i === pick ? ' selected' : ''}>${esc([g.from, ...viaOf(g), g.dest].filter(Boolean).join(' → ') + (g.address && flat(g.address) !== flat(g.dest) ? ` (${g.address})` : ''))}</option>`).join('');
        drawRows();
      };
      drawQuote();
      combo(qf.quote); combo(qf.dest, { placeholder: '하차지를 적어 찾기' });
      qf.quote.addEventListener('change', drawQuote); qf.dest.addEventListener('change', drawRows);
      w.el.querySelector('[data-qrows]').addEventListener('change', e => {
        const t = e.target, rows = groups[qf.dest.value].rows, cells = [...w.el.querySelectorAll('[data-q]')];
        const touched = t.matches('[data-row]') ? [...t.closest('tr').querySelectorAll('[data-q]:not(:disabled)')] : [t];
        touched.forEach(c => {
          c.checked = t.checked;
          if (c.checked) cells.forEach(o => { if (o !== c && o.dataset.ci === c.dataset.ci && flat(rows[o.dataset.q].ton) === flat(rows[c.dataset.q].ton)) o.checked = false; }); // 같은 톤수는 하나만
        });
      });
      const takeContract = notes => {
        const sel = form.contract_partner_id, cp = String(q.contract_partner_id || '');
        if (!cp || !sel || sel.value === cp) return;
        if (sel.value && sel.value !== autoContract) notes.push(`계약사는 이미 고른 ${contractName()} 그대로 두었습니다.`);
        else if ([...sel.options].some(o => o.value === cp)) { sel.value = cp; autoContract = null; line().contract_partner_id = cp; }
        else notes.push(`계약사 ${q.contract_name}은(는) 고를 수 있는 거래처에 없어 비워 두었습니다.`);
      };
      // 구간·단가 줄이 없는 계약: 비어 있는 업체 칸만 채우고, 이미 고른 업체는 그대로 둠
      const takeNames = () => {
        w.close(); pulled = q.kind + q.id;
        const notes = [], first = cols.find(c => c.k === 'first' && !c.off), now = String(line().first_carrier_id || '');
        takeContract(notes);
        if (first && !now) { form.first_carrier_id.value = first.cid; line().first_carrier_id = first.cid; }
        else if (first && now !== first.cid) notes.push(`1차 협력사는 이미 고른 ${nameOf(now)} 그대로 두었습니다.`);
        cols.filter(c => c.k === 'sub' && !c.off && c.cid !== String(line().first_carrier_id) && !hauls.includes(c.cid)).forEach(c => hauls.push(c.cid));
        drawHauls(); drawTabs(); drawTable();
        if (!r.id && !form.origin.value.trim() && q.origins.length === 1) { const [name, ...rest] = q.origins[0].split(' / '); setPlace('origin', name.trim(), rest.join(' / ').trim()); }
        toast(`계약의 업체 이름을 가져왔습니다. ${notes.join(' ')} 구간과 금액은 직접 넣어 주세요.`.replace(/\s+/g, ' '));
      };
      w.el.querySelector('[data-ok]').onclick = () => {
        if (bare) { takeNames(); return; }
        const g = groups[qf.dest.value], picked = [...w.el.querySelectorAll('[data-q]:checked')].map(c => [g.rows[c.dataset.q], cols[c.dataset.ci]]);
        if (!picked.length) { toast(g ? '가져올 단가를 고르세요.' : '구간을 고르세요.', true); return; }
        const first = cols.find(c => c.k === 'first' && !c.off), useFirst = first && (!firstClash(first) || picked.some(([, c]) => c === first));
        w.close(); pulled = q.kind + q.id;
        const notes = [];
        if (useFirst && String(line().first_carrier_id) !== first.cid) {
          if (firstClash(first)) notes.push('1차 협력사가 바뀌어 앞 업체의 1차 단가는 비웠습니다.');
          form.first_carrier_id.value = first.cid; line().first_carrier_id = first.cid;
          line().tons.forEach(t => { t.first = ''; }); // 앞 업체의 1차 단가가 새 업체 단가로 남지 않게
        }
        // 계약이면 금액이 빈 단계도 업체는 넣음
        cols.filter(c => c.k === 'sub' && !c.off && c.cid !== String(line().first_carrier_id) && (q.kind === 'contract' || picked.some(p => p[1] === c))).forEach(c => { if (!hauls.includes(c.cid)) hauls.push(c.cid); });
        for (const [x, c] of picked) {
          const vt = tonOf(x.ton), lt = line().tons.get(vt) || {}, t = tonMap.get(vt) || { vehicle_type: vt, subs: {} }, a = autoVals.get(`${cur}|${vt}`) || {}, v = won(amount(c, x));
          if (c.k === 'sub') t.subs = { ...t.subs, [c.cid]: v }; else lt[c.k] = v;
          // 가져온 칸과 가져오지 않아 빈 칸은 단가 규칙으로 채우지 않음 (짐작한 금액이 들어가지 않게)
          if (c.k !== 'sub') { delete a[c.k]; a['m_' + c.k] = true; }
          for (const k of q.kind === 'contract' ? ['sale', 'first'] : ['sale']) if (!numOf(lt[k])) a['m_' + k] = true;
          line().tons.set(vt, lt); tonMap.set(vt, t); autoVals.set(`${cur}|${vt}`, a); shown.add(vt);
        }
        takeContract(notes);
        drawHauls(); drawTabs(); drawTable(); // 구간을 넣기 전에 그려야 표의 금액이 그대로 이어짐
        if (!r.id) {
          const from = g.from || (q.origins.length === 1 ? q.origins[0] : '');
          if (!samePlace('dest', g.dest, g.address)) setPlace('dest', g.dest, g.address);
          if (q.kind === 'contract') { vias = viaOf(g).map(name => ({ name })); renderVias(); }
          if (!form.origin.value.trim() && from) { const [name, ...rest] = from.split(' / '); setPlace('origin', name.trim(), rest.join(' / ').trim()); }
          else if (!form.origin.value.trim()) notes.push('상차지는 하나로 적혀 있지 않아 직접 넣어 주세요.');
        }
        const n = k => picked.filter(([, c]) => c.k === k).length;
        toast(`${[n('sale') && `계약단가 ${n('sale')}칸`, n('first') && `1차 단가 ${n('first')}칸`, n('sub') && `수송협력사 단가 ${n('sub')}칸`].filter(Boolean).join(', ')}을 가져왔습니다. ${notes.join(' ')} 저장을 눌러야 남습니다.`.replace(/\s+/g, ' '));
      };
    }
    /** 견적의 이름·주소를 상차지·하차지 칸에 넣음. 등록 센터면 센터로, 아니면 주소에서 주소구분을 잡음 */
    function setPlace(side, name, address) {
      const box = form.querySelector(`[data-addr="${side}"]`), text = box.querySelector('[data-pl-name]'), ad = box.querySelector('[data-pl-ad] input:not([data-pl-detail])');
      const known = findPlace(places, name); ad.value = known ? '' : address;
      text.value = known ? known.name : address.endsWith(' ' + name) ? address : name; // "강남구" 는 "서울 강남구" 로
      text.dispatchEvent(new Event('input', { bubbles: true }));
      if (!known && address) ad.dispatchEvent(new Event('change', { bubbles: true }));
    }
    form.first_carrier_id?.addEventListener('change', () => { readTable(); readLine(); drawTabs(); drawTable(); });
    form.addEventListener('input', e => { if (e.target.matches('.num')) { const n = e.target.value.replace(/[^\d]/g, ''); e.target.value = n ? Number(n).toLocaleString('ko-KR') : ''; } });
    // 수송협력사 단가 → 자동 계산 (그 줄에서 가장 큰 수송협력사 단가 기준)
    //   식은 [단가 규칙] (rate-rules.js). 직접 고친 칸은 그대로 두고, 비어 있거나 앞서 자동으로 넣은 칸만 바꿈
    //   1차는 그 시점의 계약단가 칸 기준, 계약단가가 비었으면 목표단가 기준
    function recalc(tr) {
      const auto = autoVals.get(akey(tr)) || {};
      const top = topOf(tr), num = k => numOf(tr.querySelector(`[data-k=${k}]`)?.value);
      // 직접 고친(지운) 칸은 그대로
      const put = (k, v) => { const inp = tr.querySelector(`[data-k=${k}]`); if (!inp || auto['m_' + k] || (inp.value !== '' && inp.value !== auto[k])) return; inp.value = fmt(v); auto[k] = inp.value; };
      put('target', targetOf(top, rules)); put('sale', saleOf(top, rules));
      // 1차 협력사를 골랐을 때만 (고르지 않았는데 금액이 들어가면 저장이 안 됨)
      if (form.first_carrier_id?.value) put('first', firstOf(num('sale') || num('target') || targetOf(top, rules), rules));
      autoVals.set(akey(tr), auto);
      drawPnl(tr);
    }
    // 저장된 단가를 열 때: 식과 맞는 칸은 자동값으로 봄 (수송협력사 금액을 바꾸면 따라 바뀌게)
    function seedAuto(tr) {
      if (autoVals.has(akey(tr))) return;
      const auto = {}, top = topOf(tr), v = k => tr.querySelector(`[data-k=${k}]`)?.value ?? '';
      if (top && v('sale') !== '' && v('sale') === fmt(saleOf(top, rules))) auto.sale = v('sale');
      if (top && v('target') === fmt(targetOf(top, rules))) auto.target = v('target');
      if (v('first') && v('first') === fmt(firstOf(numOf(v('sale')) || numOf(v('target')), rules))) auto.first = v('first');
      // 값이 하나라도 있는 줄(저장된 단가): 식과 맞은 칸만 자동, 나머지는 빈칸까지 직접 적은 값 (일부러 비운 칸이 열기만 해도 채워지지 않게)
      const filled = ['sale', 'target', 'first'].some(k => v(k) !== '') || top > 0;
      // 새로 더한 고객사 줄의 빈칸은 규칙대로 채움
      if (filled) for (const k of ['sale', 'target', 'first']) if (auto[k] === undefined && (v(k) !== '' || (k === 'target' ? r.id : line().id))) auto['m_' + k] = true;
      autoVals.set(akey(tr), auto);
    }
    form.addEventListener('input', e => {
      const tr = e.target.closest('[data-ton]');
      if (!tr) return;
      if (e.target.matches('[data-k]')) { const auto = autoVals.get(akey(tr)) || {}; delete auto[e.target.dataset.k]; auto['m_' + e.target.dataset.k] = true; autoVals.set(akey(tr), auto); }
      if (e.target.matches('[data-k], [data-sub]')) recalc(tr);
      if (e.target.matches('[data-sub]')) markKnown();
    });
    m.el.querySelector('[data-ok]').onclick = async () => {
      if (canBuy && markKnown() && !confirm('같은 구간·톤수의 수송협력사 운임이 반대 방향 노선과 다른 칸이 있습니다 (주황색). 그대로 저장할까요?')) return;
      readTable(); readLine(); readVias(); readOrigins();
      const amt = v => String(v ?? '').replace(/[^\d]/g, '');
      const on = vt => shown.has(vt);
      // 이미 저장된 수송협력사 단가를 바꾸면 이 노선의 다른 고객사에도 바뀌므로 그때만 알림 (12-31 사용자: 칸 옆 설명은 지움)
      const others = [...new Set(lines.filter((l, i) => i !== cur && l.id && !l.past).map(custName))];
      const moved = !canBuy || !others.length ? [] : r.prices.flatMap(t => Object.entries(t.subs || {}).filter(([cid, v]) => numOf(v) && numOf(on(t.vehicle_type) && hauls.includes(cid) ? tonMap.get(t.vehicle_type)?.subs?.[cid] : '') !== numOf(v))
        .map(([cid, v]) => `${nameOf(cid)} ${t.vehicle_type} ${won(v)} → ${won(numOf(on(t.vehicle_type) && hauls.includes(cid) ? tonMap.get(t.vehicle_type)?.subs?.[cid] : '')) || 0}`));
      if (moved.length && !confirm(`수송협력사 단가 ${moved.length}칸이 바뀝니다. 이 노선의 다른 고객사(${others.join(', ')})에도 적용됩니다.\n\n${moved.slice(0, 8).join('\n')}${moved.length > 8 ? '\n…' : ''}\n\n저장할까요?`)) return;
      const body = {
        ...(r.id ? { version: r.version, removed } : {}),
        origin: form.origin.value.trim(), origin_sido: form.origin_sido.value, origin_sigungu: form.origin_sigungu.value, origin_dong: form.origin_dong.value,
        destination: form.destination.value.trim(), dest_sido: form.dest_sido.value, dest_sigungu: form.dest_sigungu.value, dest_dong: form.dest_dong.value,
        waypoints: vias.map(w => w.name).filter(Boolean),
        extra_origins: origins.filter(o => o.name).map(o => ({ origin: o.name, origin_sido: o.sido || '', origin_sigungu: o.sigungu || '', origin_dong: o.dong || '' })),
        haul_carrier_ids: hauls,
        prices: [...tonMap.values()].filter(t => on(t.vehicle_type)).map(t => ({ vehicle_type: t.vehicle_type, target: canTarget ? amt(t.target) : null, subs: Object.fromEntries(Object.entries(t.subs || {}).map(([k, v]) => [k, amt(v)])) })),
        lines: lines.map(l => ({ id: l.id, ...Object.fromEntries(FIELDS.map(k => [k, l[k] ?? ''])), tons: [...l.tons].filter(([vt]) => on(vt)).map(([vt, t]) => ({ vehicle_type: vt, sale: amt(t.sale), first: amt(t.first) })) })),
      };
      const ok = m.el.querySelector('[data-ok]'); ok.disabled = true;
      try {
        const res = await api(`/transport/rate-routes${r.id ? '/' + r.id : ''}`, { method: r.id ? 'PUT' : 'POST', body });
        const n = res.count || (res.ids || []).length;
        m.close(); toast(n > 1 ? `상차지 ${n}곳에 함께 저장했습니다.` : '저장했습니다.'); loadSets();
      } catch (e) { ok.disabled = false; showErrors(form, e); const x = e.fields?.lines || e.fields?.tons || e.fields?.extra_origins; if (x) toast(x, true); }
    };
    m.el.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!confirm(`${r.group_origins?.length ? '이 상차지의 노선만 삭제합니다. ' : ''}이 노선과 안에 있는 고객사 단가 ${r.lines.length}건을 모두 삭제할까요? 배차에 쓰인 단가는 기록을 위해 사용 중지로 남습니다.`)) return;
      try { await api(`/transport/rate-routes/${r.id}`, { method: 'DELETE' }); m.close(); toast('삭제했습니다.'); loadSets(); } catch (e) { fail(e); }
    });
  }
  editSetOpen = editSet;
  await loadSets();
  await load();
}
