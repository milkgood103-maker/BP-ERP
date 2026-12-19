// 고객사 · 청구처 등록 (고객사 하나에 청구처 여러 곳)
import { api, can, esc, fail, formData, icon, lookups, modal, options, showErrors, state, toast } from '../core.js';

let selected = null;

export async function render(page, actions) {
  const L = await lookups();
  const editable = can('master.edit');
  if (editable) {
    actions.innerHTML = `<button type="button" class="btn primary" data-new>${icon.plus}새 고객사 등록</button>`;
    actions.querySelector('[data-new]').onclick = () => { selected = 'new'; drawList(); drawDetail(); };
  }
  page.innerHTML = `<div class="split">
    <section class="card" style="flex:1 1 380px;min-width:0">
      <div style="padding:14px 16px;border-bottom:1px solid var(--line)"><input class="inp" data-q placeholder="상호, 사업자번호 검색" aria-label="고객사 검색"></div>
      <div class="scroll-x" data-list></div>
    </section>
    <section style="flex:999 1 560px;min-width:0;display:flex;flex-direction:column;gap:20px" data-detail></section>
  </div>`;
  let items = [];
  async function loadList(q = '') { items = (await api('/transport/customers', { query: { q } })).items; drawList(); }
  function drawList() {
    const box = page.querySelector('[data-list]');
    if (!items.length) { box.innerHTML = '<div class="empty">등록된 고객사가 없습니다.</div>'; return; }
    box.innerHTML = `<table class="t"><thead><tr><th>고객사</th><th class="r">청구처</th><th>주 센터</th><th>포털 계정</th></tr></thead><tbody>
      ${items.map(c => `<tr class="click${String(c.id) === String(selected) ? ' sel' : ''}" data-id="${c.id}"><td><span class="stack"><b style="${c.active == 1 ? '' : 'color:var(--muted)'}">${esc(c.name)}${c.active == 1 ? '' : ' (거래 중지)'}</b><span class="sub">${esc(c.biz_no || '')}</span></span></td>
      <td class="r"><b>${c.billing_count}곳</b></td><td>${esc(c.center_name || '—')}</td><td>${c.portal_users > 0 ? `<span style="color:var(--green);font-weight:600">${c.portal_users}명</span>` : '<span class="sub">미발급</span>'}</td></tr>`).join('')}</tbody></table>`;
    box.querySelectorAll('[data-id]').forEach(tr => tr.onclick = () => { selected = Number(tr.dataset.id); drawList(); drawDetail(); });
  }
  async function drawDetail() {
    const box = page.querySelector('[data-detail]');
    if (!selected) { box.innerHTML = '<div class="card empty">왼쪽에서 고객사를 고르세요.</div>'; return; }
    const c = selected === 'new' ? { active: 1, billing_accounts: [] } : await api(`/transport/customers/${selected}`);
    const dis = editable ? '' : 'disabled';
    box.innerHTML = `<form class="card" data-form>
      <div class="card-h"><h2>${selected === 'new' ? '새 고객사' : '고객사 정보 · ' + esc(c.name)}</h2>${c.id ? `<span class="pill ${c.active == 1 ? 'green' : ''}">${c.active == 1 ? '거래 중' : '거래 중지'}</span>` : ''}</div>
      <div class="card-b"><div class="grid">
        <label class="field">상호<input class="inp" name="name" value="${esc(c.name)}" ${dis}></label>
        <label class="field">사업자등록번호<input class="inp" name="biz_no" value="${esc(c.biz_no)}" ${dis}></label>
        <label class="field">주 이용 센터<select class="inp" name="center_id" ${dis}>${options(L.centers, c.center_id, { empty: '선택' })}</select></label>
        <label class="field">물류 담당자<input class="inp" name="contact_name" value="${esc(c.contact_name)}" ${dis}></label>
        <label class="field">담당자 연락처<input class="inp" name="contact_phone" value="${esc(c.contact_phone)}" ${dis}></label>
        <label class="field">거래 상태<select class="inp" name="active" ${dis}><option value="1"${c.active == 1 ? ' selected' : ''}>거래 중</option><option value="0"${c.active == 1 ? '' : ' selected'}>거래 중지</option></select></label>
      </div>
      <label class="field">메모<textarea class="inp" name="memo" rows="2" ${dis}>${esc(c.memo)}</textarea></label>
      ${selected === 'new' ? `<div class="box"><div class="bh"><label style="display:flex;gap:8px;align-items:center;flex:1"><input type="checkbox" name="create_default_billing" checked style="width:18px;height:18px;accent-color:var(--navy)">청구처도 같이 등록 (기본 청구처)</label></div>
        <div class="card-b" data-billing-fields><div class="grid">
          <label class="field">청구처명 (비우면 상호와 같음)<input class="inp" name="billing_name"></label>
          <label class="field">청구처 사업자번호 (비우면 위와 같음)<input class="inp" name="billing_biz_no"></label>
          <label class="field">계산서 이메일<input class="inp" type="email" name="tax_email"></label>
          <label class="field">마감<input class="inp" name="closing_rule" value="월말 마감"></label>
          <label class="field">결제<input class="inp" name="payment_terms" placeholder="예: 익월 25일"></label>
        </div><span class="sub">청구처가 여러 곳이면 등록 후 "+ 청구처 추가"로 더 넣으세요.</span></div></div>` : ''}
      ${editable ? `<div style="display:flex;justify-content:flex-end"><button class="btn primary">${selected === 'new' ? '등록' : '저장'}</button></div>` : ''}
      </div></form>
    ${c.id ? `<div class="card">
      <div class="card-h"><div style="flex:1;display:flex;flex-direction:column;gap:2px"><h2>청구처</h2><span class="sub">세금계산서를 받는 곳. 고객사와 다를 수 있고, 배차마다 선택하거나 합적으로 나눠 청구합니다.</span></div>
        ${editable ? '<button type="button" class="btn sm" data-add-b>+ 청구처 추가</button>' : ''}</div>
      <div class="scroll-x">${c.billing_accounts.length ? `<table class="t"><thead><tr><th>청구처</th><th>사업자번호</th><th>계산서 이메일</th><th>마감 · 결제</th><th>구분</th></tr></thead><tbody>
        ${c.billing_accounts.map(b => `<tr class="${editable ? 'click' : ''}" data-b="${b.id}"><td><b>${esc(b.name)}</b></td><td>${esc(b.biz_no || '—')}</td><td>${esc(b.tax_email || '—')}</td><td>${esc([b.closing_rule, b.payment_terms].filter(Boolean).join(' · ') || '—')}</td>
        <td>${b.active == 1 ? (b.is_default == 1 ? '<span class="pill navy">기본 청구처</span>' : `<span class="pill">${esc(b.note || '추가 청구처')}</span>`) : '<span class="pill">사용 안 함</span>'}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">청구처가 없습니다.</div>'}</div>
    </div>
    <div class="notice">당사 귀책 운행은 청구처 없이 처리되고, 정산에서 "당사 귀책 비용"으로 따로 모입니다.</div>` : ''}`;
    const form = box.querySelector('[data-form]');
    form.create_default_billing?.addEventListener('change', e => { box.querySelector('[data-billing-fields]').hidden = !e.target.checked; });
    form.onsubmit = async e => {
      e.preventDefault();
      try {
        if (selected === 'new') { const r = await api('/transport/customers', { method: 'POST', body: formData(form) }); selected = r.id; }
        else await api(`/transport/customers/${selected}`, { method: 'PUT', body: formData(form) });
        toast('저장했습니다.'); await lookups(true); await loadList(); drawDetail();
      } catch (err) { showErrors(form, err); }
    };
    box.querySelector('[data-add-b]')?.addEventListener('click', () => billingModal(c, null));
    box.querySelectorAll('[data-b]').forEach(tr => editable && (tr.onclick = () => billingModal(c, c.billing_accounts.find(b => String(b.id) === tr.dataset.b))));
  }
  function billingModal(c, b) {
    b = b || { active: 1, is_default: c.billing_accounts.length ? 0 : 1 };
    const m = modal(b.id ? '청구처 수정' : '청구처 추가', `<form class="grid g2" data-bf>
      <label class="field">청구처명<input class="inp" name="name" value="${esc(b.name || '')}" placeholder="예: 다온유통(주) 부산지점"></label>
      <label class="field">사업자번호<input class="inp" name="biz_no" value="${esc(b.biz_no || '')}"></label>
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
        else await api(`/transport/customers/${c.id}/billing-accounts`, { method: 'POST', body: formData(f) });
        m.close(); toast('저장했습니다.'); await lookups(true); loadList(); drawDetail();
      } catch (err) { showErrors(f, err); }
    };
  }
  await loadList();
  drawDetail();
  page.querySelector('[data-q]').oninput = e => loadList(e.target.value).catch(fail);
  void state;
}
