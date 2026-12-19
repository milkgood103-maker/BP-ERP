// 거래처 관리: 고객사 · 운영사 · 협력사 통합 (담당자 여러 명, 청구처, 차량)
import { api, can, esc, fail, formData, icon, lookups, modal, options, showErrors, toast } from '../core.js';
import { regionLabel, searchAddress } from '../address.js';

const TYPES = [['customer', '고객사'], ['operator', '운영사'], ['carrier', '협력사']];
const STATUS = { active: ['거래중', 'green'], hold: ['보류', 'orange'], ended: ['거래종료', ''] };
let selected = null;
let filter = { type: '', status: '', q: '' };

const typePills = p => TYPES.filter(([k]) => p['is_' + k] == 1).map(([k, l]) => `<span class="pill ${k === 'customer' ? 'navy' : ''}">${l}${k === 'carrier' && p.carrier_kind === 'own' ? '(자사)' : ''}</span>`).join(' ') || '<span class="pill orange">구분 없음</span>';
const statusPill = s => `<span class="pill ${(STATUS[s] || STATUS.active)[1]}">${(STATUS[s] || STATUS.active)[0]}</span>`;

export async function render(page, actions) {
  let L = await lookups(true);
  const editable = can('master.edit');
  if (editable) {
    actions.innerHTML = `<button type="button" class="btn primary" data-new>${icon.plus}거래처 등록</button>`;
    actions.querySelector('[data-new]').onclick = () => { selected = 'new'; drawList(); drawDetail(); };
  }
  page.innerHTML = `<div class="split">
    <section class="card" style="flex:1 1 420px;min-width:0">
      <div style="padding:14px 16px;border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:10px">
        <div class="seg" data-types aria-label="구분">${[['', '전체'], ...TYPES].map(([k, l]) => `<button type="button" data-t="${k}" aria-pressed="${filter.type === k}">${l}</button>`).join('')}</div>
        <div style="display:flex;gap:8px"><input class="inp" data-q placeholder="상호, 사업자번호, 담당자 검색" aria-label="거래처 검색" value="${esc(filter.q)}" style="flex:1">
          <select class="inp" data-status aria-label="거래상태" style="width:auto"><option value="">모든 상태</option>${Object.entries(STATUS).map(([k, [l]]) => `<option value="${k}"${filter.status === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
      </div>
      <div class="scroll-x" data-list></div>
    </section>
    <section style="flex:999 1 600px;min-width:0;display:flex;flex-direction:column;gap:20px" data-detail></section>
  </div>`;
  let items = [];
  async function loadList() { items = (await api('/transport/partners', { query: filter })).items; drawList(); }
  function drawList() {
    const box = page.querySelector('[data-list]');
    if (!items.length) { box.innerHTML = '<div class="empty">거래처가 없습니다.</div>'; return; }
    box.innerHTML = `<table class="t"><thead><tr><th>상호명</th><th>구분</th><th>대표 담당자</th><th>상태</th></tr></thead><tbody>
      ${items.map(p => `<tr class="click${String(p.id) === String(selected) ? ' sel' : ''}" data-id="${p.id}">
        <td><span class="stack"><b style="${p.status === 'active' ? '' : 'color:var(--muted)'}">${esc(p.name)}</b><span class="sub">${esc(p.biz_no || '')}</span></span></td>
        <td>${typePills(p)}</td>
        <td><span class="stack"><span>${esc(p.contact_name || '—')}${p.contact_count > 1 ? ` <span class="sub">외 ${p.contact_count - 1}명</span>` : ''}</span><span class="sub">${esc(p.contact_phone || p.contact_email || '')}</span></span></td>
        <td>${statusPill(p.status)}</td></tr>`).join('')}</tbody></table>`;
    box.querySelectorAll('[data-id]').forEach(tr => tr.onclick = () => { selected = Number(tr.dataset.id); drawList(); drawDetail(); });
  }

  async function drawDetail() {
    const box = page.querySelector('[data-detail]');
    if (!selected) { box.innerHTML = '<div class="card empty">왼쪽에서 거래처를 고르거나 [거래처 등록]을 누르세요.</div>'; return; }
    const p = selected === 'new'
      ? { status: 'active', is_customer: filter.type === 'customer' || !filter.type ? 1 : 0, is_operator: filter.type === 'operator' ? 1 : 0, is_carrier: filter.type === 'carrier' ? 1 : 0, contacts: [{ is_primary: 1 }], vehicles: [], billing_accounts: [], billed_for: [], centers: [] }
      : await api(`/transport/partners/${selected}`);
    const dis = editable ? '' : 'disabled';
    const chk = (n, v) => `<input type="checkbox" name="${n}" ${v == 1 ? 'checked' : ''} ${dis} style="width:18px;height:18px;accent-color:var(--navy)">`;
    box.innerHTML = `<form class="card" data-form novalidate>
      <div class="card-h"><h2>${p.id ? esc(p.name) : '새 거래처'}</h2>${p.id ? statusPill(p.status) : ''}</div>
      <div class="card-b">
        <div class="field" data-types-field><span>구분 (여러 개 가능)</span>
          <div style="display:flex;gap:18px;flex-wrap:wrap;padding:6px 0">${TYPES.map(([k, l]) => `<label style="display:flex;gap:6px;align-items:center">${chk('is_' + k, p['is_' + k])}${l}</label>`).join('')}</div>
          <input type="hidden" name="types"></div>
        <div class="grid">
          <label class="field">상호명<input class="inp" name="name" value="${esc(p.name)}" ${dis}></label>
          <label class="field">사업자번호<input class="inp" name="biz_no" value="${esc(p.biz_no)}" ${dis} placeholder="000-00-00000"></label>
          <label class="field">거래상태<select class="inp" name="status" ${dis}>${Object.entries(STATUS).map(([k, [l]]) => `<option value="${k}"${p.status === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
            <span class="sub">보류·거래종료는 새 배차의 선택 목록에서 빠집니다. 지난 배차·정산은 그대로입니다.</span></label>
        </div>
        <div class="field"><span>주소</span><div style="display:flex;gap:6px"><input class="inp" name="address" value="${esc(p.address || '')}" ${dis} style="flex:1">${editable ? '<button type="button" class="btn" data-search>주소 검색</button>' : ''}</div>
          <input type="hidden" name="sido" value="${esc(p.sido || '')}"><input type="hidden" name="sigungu" value="${esc(p.sigungu || '')}"><input type="hidden" name="dong" value="${esc(p.dong || '')}">
          <span class="sub" data-region>${p.sido ? esc(regionLabel(p.sido, p.sigungu, p.dong)) : ''}</span></div>
        <div class="grid" data-customer-opts ${p.is_customer == 1 ? '' : 'hidden'}>
          <label class="field">주 이용 센터 (고객사)<select class="inp" name="center_id" ${dis}>${options(L.centers, p.customer?.center_id, { empty: '선택' })}</select></label>
        </div>
        <div class="grid" data-carrier-opts ${p.is_carrier == 1 ? '' : 'hidden'}>
          <label class="field">협력사 종류<select class="inp" name="carrier_kind" ${dis}><option value="partner"${p.carrier?.kind === 'own' ? '' : ' selected'}>협력 수송사</option><option value="own"${p.carrier?.kind === 'own' ? ' selected' : ''}>자사 차량</option></select></label>
          <label class="field">지급 계좌<input class="inp" name="bank_info" value="${esc(p.bank_info || '')}" ${dis} placeholder="예: 국민 000-00-0000 (주)○○운수"></label>
        </div>
        <label class="field">메모<textarea class="inp" name="memo" rows="2" ${dis}>${esc(p.memo)}</textarea></label>

        <div class="box"><div class="bh"><span style="flex:1">담당자 <span class="sub">연락처·이메일은 이후 이메일·카톡 발송 대상이 됩니다</span></span>${editable ? '<button type="button" class="btn sm" data-add-ct>+ 담당자 추가</button>' : ''}</div>
          <div class="scroll-x"><table class="t ct"><thead><tr><th>대표</th><th>이름</th><th>연락처</th><th>이메일</th><th>담당 업무</th><th>이메일 수신</th><th>카톡·문자 수신</th><th></th></tr></thead><tbody data-cts></tbody></table></div></div>
        ${editable ? `<div style="display:flex;justify-content:flex-end"><button class="btn primary">${p.id ? '저장' : '등록'}</button></div>` : ''}
      </div></form>
    ${p.id && p.is_customer == 1 && p.customer_id ? `<div class="card">
      <div class="card-h"><div style="flex:1;display:flex;flex-direction:column;gap:2px"><h2>청구처</h2><span class="sub">세금계산서를 받는 곳. 거래처(고객사·운영사·협력사) 중에서 고릅니다. 배차마다 선택하거나 합적으로 나눠 청구합니다.</span></div>
        ${editable ? '<button type="button" class="btn sm" data-add-b>+ 청구처 추가</button>' : ''}</div>
      <div class="scroll-x">${p.billing_accounts.length ? `<table class="t"><thead><tr><th>청구처</th><th>사업자번호</th><th>계산서 이메일</th><th>마감 · 결제</th><th>구분</th></tr></thead><tbody>
        ${p.billing_accounts.map(b => `<tr class="${editable ? 'click' : ''}" data-b="${b.id}"><td><b>${esc(b.bill_partner_name || b.name)}</b>${String(b.bill_partner_id) === String(p.id) ? ' <span class="sub">(본인)</span>' : ''}</td><td>${esc(b.biz_no || '—')}</td><td>${esc(b.tax_email || '—')}</td><td>${esc([b.closing_rule, b.payment_terms].filter(Boolean).join(' · ') || '—')}</td>
        <td>${b.active == 1 ? (b.is_default == 1 ? '<span class="pill navy">기본 청구처</span>' : `<span class="pill">${esc(b.note || '추가 청구처')}</span>`) : '<span class="pill">사용 안 함</span>'}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">청구처가 없습니다.</div>'}</div>
    </div>` : ''}
    ${p.id && p.is_carrier == 1 && p.carrier_id ? `<div class="card"><div class="card-h"><h2>차량</h2>${editable ? '<button type="button" class="btn sm" data-add-v>+ 차량 추가</button>' : ''}</div>
      <div class="scroll-x">${p.vehicles.length ? `<table class="t"><thead><tr><th>차량번호</th><th>차종</th><th>기사</th><th>연락처</th><th>상태</th></tr></thead><tbody>
      ${p.vehicles.map(v => `<tr class="${editable ? 'click' : ''}" data-v="${v.id}"><td><b>${esc(v.plate_no)}</b></td><td>${esc(v.vehicle_type || '—')}</td><td>${esc(v.driver_name || '—')}</td><td>${esc(v.driver_phone || '—')}</td><td>${v.active == 1 ? '<span class="pill green">사용</span>' : '<span class="pill">중지</span>'}</td></tr>`).join('')}
      </tbody></table>` : '<div class="empty">등록된 차량이 없습니다. 협력사 입력 링크로 들어온 차량번호도 여기 등록해 두면 다음부터 고를 수 있습니다.</div>'}</div></div>` : ''}
    ${p.id && (p.billed_for.length || p.centers.length || p.portal_users) ? `<div class="notice"><span>${[
      p.billed_for.length ? `청구처로 쓰는 고객사: <b>${p.billed_for.map(x => esc(x.customer_name)).join(', ')}</b>` : '',
      p.centers.length ? `운영 센터: <b>${p.centers.map(x => esc(x.name)).join(', ')}</b>` : '',
      p.portal_users ? `외부 계정 ${p.portal_users}명 (권한 관리에서 발급)` : '',
    ].filter(Boolean).join(' · ')}</span></div>` : ''}`;

    const form = box.querySelector('[data-form]');
    // 담당자 행
    const tbody = form.querySelector('[data-cts]');
    let contacts = (p.contacts.length ? p.contacts : [{ is_primary: 1 }]).map(c => ({ ...c }));
    const readRows = () => { contacts = [...tbody.querySelectorAll('tr')].map((tr, i) => ({
      name: tr.querySelector('[data-k=name]').value, phone: tr.querySelector('[data-k=phone]').value, email: tr.querySelector('[data-k=email]').value,
      duty: tr.querySelector('[data-k=duty]').value, is_primary: tr.querySelector('[data-k=primary]').checked ? 1 : 0,
      recv_email: tr.querySelector('[data-k=recv_email]').checked ? 1 : 0, recv_kakao: tr.querySelector('[data-k=recv_kakao]').checked ? 1 : 0, _i: i })); };
    const drawRows = () => {
      tbody.innerHTML = contacts.map((c, i) => `<tr>
        <td style="text-align:center"><input type="radio" name="primary" data-k="primary" ${c.is_primary == 1 ? 'checked' : ''} ${dis} aria-label="대표 담당자"></td>
        <td><div class="field"><input class="inp sm" data-k="name" name="contacts.${i}.name" value="${esc(c.name || '')}" ${dis} aria-label="이름"></div></td>
        <td><div class="field"><input class="inp sm" data-k="phone" name="contacts.${i}.phone" value="${esc(c.phone || '')}" ${dis} aria-label="연락처" inputmode="tel"></div></td>
        <td><div class="field"><input class="inp sm" data-k="email" name="contacts.${i}.email" value="${esc(c.email || '')}" ${dis} aria-label="이메일" type="email"></div></td>
        <td><div class="field"><input class="inp sm" data-k="duty" name="contacts.${i}.duty" value="${esc(c.duty || '')}" ${dis} aria-label="담당 업무" placeholder="배차, 정산…"></div></td>
        <td style="text-align:center"><input type="checkbox" data-k="recv_email" ${c.recv_email == 1 ? 'checked' : ''} ${dis} aria-label="이메일 수신"></td>
        <td style="text-align:center"><input type="checkbox" data-k="recv_kakao" ${c.recv_kakao == 1 ? 'checked' : ''} ${dis} aria-label="카톡·문자 수신"></td>
        <td>${editable ? `<button type="button" class="btn sm" data-del="${i}" aria-label="담당자 삭제">삭제</button>` : ''}</td></tr>`).join('');
      tbody.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { readRows(); contacts.splice(Number(b.dataset.del), 1); if (!contacts.length) contacts.push({ is_primary: 1 }); drawRows(); });
    };
    drawRows();
    form.querySelector('[data-add-ct]')?.addEventListener('click', () => { readRows(); contacts.push({}); drawRows(); tbody.querySelector('tr:last-child [data-k=name]').focus(); });
    // 구분에 따라 추가 칸
    form.is_customer.onchange = () => { form.querySelector('[data-customer-opts]').hidden = !form.is_customer.checked; };
    form.is_carrier.onchange = () => { form.querySelector('[data-carrier-opts]').hidden = !form.is_carrier.checked; };
    form.address.oninput = () => { form.sido.value = ''; form.sigungu.value = ''; form.dong.value = ''; box.querySelector('[data-region]').textContent = ''; };
    form.querySelector('[data-search]')?.addEventListener('click', async () => {
      try {
        const a = await searchAddress(); if (!a) return;
        form.address.value = a.address; form.sido.value = a.sido; form.sigungu.value = a.sigungu; form.dong.value = a.dong;
        box.querySelector('[data-region]').textContent = regionLabel(a.sido, a.sigungu, a.dong);
      } catch (e) { fail(e); }
    });
    form.onsubmit = async e => {
      e.preventDefault();
      readRows();
      const body = formData(form);
      for (const k of Object.keys(body)) if (k.startsWith('contacts.') || k === 'primary' || k === 'types') delete body[k];
      body.contacts = contacts.map(({ _i, ...c }) => c);
      if (selected === 'new' && body.is_customer) body.create_default_billing = 1;
      try {
        if (selected === 'new') selected = (await api('/transport/partners', { method: 'POST', body })).id;
        else await api(`/transport/partners/${selected}`, { method: 'PUT', body });
        toast('저장했습니다.'); L = await lookups(true); await loadList(); drawDetail();
      } catch (err) { showErrors(form, err); }
    };
    box.querySelector('[data-add-b]')?.addEventListener('click', () => billingModal(p, null));
    box.querySelectorAll('[data-b]').forEach(tr => editable && (tr.onclick = () => billingModal(p, p.billing_accounts.find(b => String(b.id) === tr.dataset.b))));
    box.querySelector('[data-add-v]')?.addEventListener('click', () => vehicleModal(p, null));
    box.querySelectorAll('[data-v]').forEach(tr => editable && (tr.onclick = () => vehicleModal(p, p.vehicles.find(v => String(v.id) === tr.dataset.v))));
  }

  function billingModal(p, b) {
    b = b || { active: 1, is_default: p.billing_accounts.length ? 0 : 1, bill_partner_id: p.billing_accounts.length ? '' : p.id };
    const list = L.partners.some(x => String(x.id) === String(b.bill_partner_id)) || !b.bill_partner_id ? L.partners : [...L.partners, { id: b.bill_partner_id, name: b.bill_partner_name || b.name }];
    const label = x => `${x.name}${x.biz_no ? ' · ' + x.biz_no : ''}${String(x.id) === String(p.id) ? ' (본인)' : ''}`;
    const m = modal(b.id ? '청구처 수정' : '청구처 추가', `<form class="grid g2" data-bf>
      <label class="field" style="grid-column:1/-1">청구처 (거래처에서 선택)<select class="inp" name="bill_partner_id">${options(list, b.bill_partner_id, { empty: '선택', label })}</select>
        <span class="sub">목록에 없으면 먼저 거래처로 등록하세요 (보류·거래종료 거래처는 목록에서 빠집니다).</span></label>
      <label class="field" style="grid-column:1/-1">계산서 이메일<input class="inp" name="tax_email" type="email" value="${esc(b.tax_email || '')}"></label>
      <label class="field">마감<input class="inp" name="closing_rule" value="${esc(b.closing_rule || '월말 마감')}"></label>
      <label class="field">결제<input class="inp" name="payment_terms" value="${esc(b.payment_terms || '')}" placeholder="예: 익월 25일"></label>
      <label class="field" style="grid-column:1/-1">메모 (구분)<input class="inp" name="note" value="${esc(b.note || '')}" placeholder="예: 부산 하차분만"></label>
      <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" name="is_default" ${b.is_default == 1 ? 'checked' : ''}>기본 청구처</label>
      <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" name="active" ${b.active == 1 ? 'checked' : ''}>사용</label>
    </form>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    m.el.querySelector('[data-ok]').onclick = async () => {
      const f = m.el.querySelector('[data-bf]');
      try {
        if (b.id) await api(`/transport/billing-accounts/${b.id}`, { method: 'PUT', body: formData(f) });
        else await api(`/transport/customers/${p.customer_id}/billing-accounts`, { method: 'POST', body: formData(f) });
        m.close(); toast('저장했습니다.'); L = await lookups(true); drawDetail();
      } catch (err) { showErrors(f, err); }
    };
  }

  function vehicleModal(p, v) {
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
        else await api(`/transport/carriers/${p.carrier_id}/vehicles`, { method: 'POST', body: formData(f) });
        m.close(); toast('저장했습니다.'); L = await lookups(true); loadList(); drawDetail();
      } catch (err) { showErrors(f, err); }
    };
  }

  page.querySelectorAll('[data-t]').forEach(b => b.onclick = () => {
    filter.type = b.dataset.t;
    page.querySelectorAll('[data-t]').forEach(x => x.setAttribute("aria-pressed", String(x === b)));
    loadList().catch(fail);
  });
  page.querySelector('[data-status]').onchange = e => { filter.status = e.target.value; loadList().catch(fail); };
  let t;
  page.querySelector('[data-q]').oninput = e => { clearTimeout(t); t = setTimeout(() => { filter.q = e.target.value; loadList().catch(fail); }, 200); };
  await loadList().catch(fail);
  drawDetail();
}
