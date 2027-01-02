// 거래처 관리: 고객사 · 운영사 · 협력사 · 도급사(labor, 12-31 사용자, 전 이름은 인력업체) 통합 목록 + 등록/수정 팝업 (입력 칸 동일, 담당자 여러 명). 청구처·차량은 배차에서 다룸
import { api, bindBizNo, bindPhone, bizNo, can, esc, fail, formData, icon, lookups, modal, nameOptions, phoneNo, showErrors, state, toast } from '../core.js';
import { photoBox, photoCount } from '../photo-box.js';
import { stampBox } from '../stamp-box.js';
import { openOnClick, regionLabel, searchAddress } from '../address.js';

const TYPES = [['customer', '고객사'], ['operator', '운영사'], ['carrier', '협력사'], ['labor', '도급사']];
// 협력사 종류 (12-26 사용자: 고객사 → 운영사 → 협력사, 협력사 밑에 수송·택배·설치·운영·보관·인력·세무회계·기타, 12-30 직영설치팀, 12-31 인력 → 아웃소싱, 고정비 → 물류기기, 기타 → 기타협력사·기타고정비). 여러 개 가능, 비어 있으면 미분류
const ROLES = [['haul', '수송'], ['parcel', '택배'], ['install', '설치'], ['crew', '직영설치팀'], ['operate', '운영'], ['storage', '보관'], ['labor', '아웃소싱'], ['tax', '세무회계'], ['fixed', '물류기기'], ['etc', '기타협력사'], ['cost', '기타고정비']];
const roleName = (k, l) => ['crew', 'etc', 'cost'].includes(k) ? l : l + '협력사';
const roleText = ks => ROLES.filter(([k]) => ks.includes(k)).map(([k, l]) => roleName(k, l)).join(', ');
const STATUS = { active: ['거래중', 'green'], hold: ['보류', 'orange'], ended: ['거래종료', ''] };
let filter = { type: '', role: '', status: '', q: '' };

// 구분마다 글자색이 다름: 고객사 네이비 · 운영사 청록 · 협력사 보라 (거래상태의 초록·주황과 겹치지 않게)
const TYPE_PILL = { customer: 'navy', operator: 'teal', carrier: 'violet', labor: '' };
const typePills = p => TYPES.filter(([k]) => p['is_' + k] == 1).map(([k, l]) => `<span class="pill ${TYPE_PILL[k]}">${l}${k === 'carrier' && p.carrier_kind === 'own' ? '(자사)' : ''}</span>${k === 'carrier' ? (p.roles?.length ? ` <span class="sub">${esc(p.roles.map(r => ROLES.find(x => x[0] === r)[1]).join('·'))}</span>` : ' <span class="sub" style="color:var(--orange)">미분류</span>') : ''}`).join(' ') || '<span class="pill orange">구분 없음</span>';
const statusPill = s => `<span class="pill ${(STATUS[s] || STATUS.active)[1]}">${(STATUS[s] || STATUS.active)[0]}</span>`;

export async function render(page, actions) {
  const editable = can('master.edit');
  if (editable) {
    actions.innerHTML = `<button type="button" class="btn" data-roles title="종류를 정하지 않은 협력사를 한 화면에서 정합니다">협력사 종류 정하기</button><button type="button" class="btn primary" data-new>${icon.plus}거래처 등록</button>`;
    actions.querySelector('[data-new]').onclick = () => open(null);
    actions.querySelector('[data-roles]').onclick = () => pickRoles(loadList).catch(fail);
  }
  page.innerHTML = `<section class="card">
      <div style="padding:14px 16px;border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;gap:10px;align-items:center">
        <div class="seg" data-types aria-label="구분">${[['', '전체'], ...TYPES].map(([k, l]) => `<button type="button" data-t="${k}" aria-pressed="${filter.type === k}">${l}</button>`).join('')}</div>
        <select class="inp" data-role aria-label="협력사 종류" style="width:auto"${filter.type === 'carrier' ? '' : ' hidden'}><option value="">모든 협력사</option>${ROLES.map(([k, l]) => `<option value="${k}"${filter.role === k ? ' selected' : ''}>${roleName(k, l)}</option>`).join('')}<option value="none"${filter.role === 'none' ? ' selected' : ''}>미분류</option></select>
        <input class="inp" data-q placeholder="상호, 약칭, 대표자, 사업자번호, 담당자 검색" aria-label="거래처 검색" value="${esc(filter.q)}" style="flex:1 1 260px;max-width:420px">
        <select class="inp" data-status aria-label="거래상태" style="width:auto"><option value="">모든 상태</option>${Object.entries(STATUS).map(([k, [l]]) => `<option value="${k}"${filter.status === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <span class="sub" data-count style="margin-left:auto"></span>
        <button type="button" class="btn sm" data-unmatched hidden></button>
      </div>
      <div class="scroll-x" data-list></div>
    </section>`;

  async function loadList() {
    const { items } = await api('/transport/partners', { query: { ...filter, role: filter.type === 'carrier' ? filter.role : '' } });
    const box = page.querySelector('[data-list]');
    if (!box) return;
    page.querySelector('[data-count]').textContent = `${items.length}곳 · 사진 등록 ${items.filter(p => p.photos || p.files).length}곳`;
    if (!items.length) {
      box.innerHTML = `<div class="empty">${filter.q || filter.type || filter.status ? '조건에 맞는 거래처가 없습니다.' : '등록된 거래처가 없습니다.'}</div>`;
      return;
    }
    box.innerHTML = `<table class="t"><thead><tr><th class="r">순번</th><th>상태</th><th>약칭</th><th>구분</th><th>상호명</th><th>사업자번호</th><th>대표 담당자</th><th>연락처</th><th>이메일</th><th>주소</th><th>계좌번호</th><th>사진 수량</th></tr></thead><tbody>
      ${items.map((p, i) => `<tr class="click" data-id="${p.id}" tabindex="0">
        <td class="r sub">${i + 1}</td>
        <td>${statusPill(p.status)}</td>
        <td><span style="display:flex;align-items:center;justify-content:space-between;gap:10px"><b style="${p.status === 'active' ? '' : 'color:var(--muted)'}">${esc(p.short_name || p.name)}</b>${editable ? `<button type="button" class="btn sm" data-copy="${p.id}" title="약칭만 바꿔 새 거래처로 등록" aria-label="${esc(p.short_name || p.name)} 복사">복사</button>` : ''}</span></td>
        <td>${typePills(p)}</td>
        <td>${esc(p.name)}</td>
        <td>${esc(p.biz_no || '—')}</td>
        <td>${esc(p.contact_name || '—')}${p.contact_count > 1 ? ` <span class="sub">외 ${p.contact_count - 1}명</span>` : ''}</td>
        <td>${esc(p.contact_phone || '—')}</td>
        <td>${esc(p.contact_email || '—')}</td>
        <td class="wrap" style="min-width:180px">${esc(p.address || '—')}</td>
        <td style="white-space:nowrap">${p.account ? [p.bank, p.account].filter(Boolean).map(esc).join(' ') : '—'}</td>
        <td style="text-align:center">${photoCount(p)}</td></tr>`).join('')}</tbody></table>`;
    box.querySelectorAll('[data-id]').forEach(tr => {
      tr.onclick = () => open(Number(tr.dataset.id));
      tr.onkeydown = e => { if (e.key === 'Enter' && e.target === tr) open(Number(tr.dataset.id)); };
    });
    box.querySelectorAll('[data-copy]').forEach(b => { b.onclick = e => { e.stopPropagation(); open(Number(b.dataset.copy), true); }; });
  }

  // 두 번 눌러도 팝업은 하나만
  let opening = false;
  async function open(id, copy = false) {
    if (opening || document.querySelector('.modal-bg')) return;
    opening = true;
    try {
      const p = id ? await api(`/transport/partners/${id}`) : newPartner();
      edit(copy ? copyPartner(p) : p);
    } catch (e) { fail(e); } finally { opening = false; }
  }

  // 전에 저장된 이름 가운데 등록된 거래처와 맞지 않는 것 (12-31 사용자). 저절로 고치지 않고 고칠 곳만 알려 줌
  const countNames = async () => {
    if (!state.user.internal) return;
    const { items } = await api('/transport/partners-unmatched'), b = page.querySelector('[data-unmatched]');
    if (!b) return;
    b.hidden = !items.length; b.textContent = `맞지 않는 이름 ${items.length}건`; b.onclick = () => unmatched(items);
  };
  countNames().catch(() => {});

  const edit = p => editPartner(p, { editable, onSaved: () => loadList() });

  page.querySelectorAll('[data-t]').forEach(b => b.onclick = () => {
    filter.type = b.dataset.t;
    page.querySelectorAll('[data-t]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    page.querySelector('[data-role]').hidden = filter.type !== 'carrier';
    loadList().catch(fail);
  });
  page.querySelector('[data-role]').onchange = e => { filter.role = e.target.value; loadList().catch(fail); };
  page.querySelector('[data-status]').onchange = e => { filter.status = e.target.value; loadList().catch(fail); };
  let t;
  page.querySelector('[data-q]').oninput = e => { clearTimeout(t); t = setTimeout(() => { const q = e.target.value.trim(); filter.q = /^[1-9]\d{9}$/.test(q) ? bizNo(q) : /^0\d{8,10}$/.test(q) ? phoneNo(q) : q; loadList().catch(fail); }, 200); };
  await loadList().catch(fail);
}

export const newPartner = () => ({ status: 'active', is_customer: 0, is_operator: 0, is_carrier: 0, is_labor: 0, roles: [], contacts: [], billed_for: [], centers: [] });

function unmatched(items) {
  const m = modal('맞지 않는 이름', `<p style="margin:0">등록된 거래처와 맞지 않는 이름이 ${items.length}건 저장되어 있습니다. 저절로 고치지 않으니 화면을 열어 이름을 고치거나, 맞는 이름이면 거래처로 등록해 주세요.</p>
    <div class="scroll-x"><table class="t"><thead><tr><th>화면</th><th>칸</th><th>적힌 이름</th><th>어디에</th><th class="r">건수</th><th></th></tr></thead><tbody>${items.map(x => `<tr><td>${esc(x.place)}</td><td>${esc(x.label)}</td><td><b class="o">${esc(x.name)}</b></td><td class="wrap">${esc(x.of || '—')}</td><td class="r num">${x.cnt}</td><td><a class="btn sm" href="${esc(x.link)}" style="text-decoration:none">열기</a></td></tr>`).join('')}</tbody></table></div>`,
  { wide: true, footer: '<button type="button" class="btn" data-close>닫기</button>' });
  m.el.querySelectorAll('a[href]').forEach(a => a.addEventListener('click', () => m.close()));
}

/** 미분류 협력사의 종류를 한 화면에서 정함. 배차·단가·계약·택배사 이름으로 짐작한 종류는 제안으로만 보임 */
async function pickRoles(onSaved) {
  const { items } = await api('/transport/partners', { query: { type: 'carrier', role: 'none' } });
  if (!items.length) { toast('종류를 정하지 않은 협력사가 없습니다.'); return; }
  const hinted = items.filter(p => p.hint.length);
  const m = modal('협력사 종류 정하기', `<p class="sub" style="margin:0 0 10px">종류를 정하지 않은 협력사 ${items.length}곳입니다. 한 회사가 여러 일을 하면 여러 개를 고르세요. 고르지 않은 곳은 미분류로 남습니다.${hinted.length ? ' "제안"은 배차·수송 단가·계약·청구데이터에 쓰인 곳을 보고 짐작한 것이라 확인하고 고르세요.' : ''}</p>
    <div class="scroll-x"><table class="t tight"><thead><tr><th>약칭</th><th>상호명</th>${ROLES.map(([, l]) => `<th style="text-align:center">${l}</th>`).join('')}<th>제안</th></tr></thead><tbody>
    ${items.map(p => `<tr data-pid="${p.id}"><td><b>${esc(p.short_name || p.name)}</b></td><td class="sub">${esc(p.name)}</td>${ROLES.map(([k, l]) => `<td style="text-align:center"><input type="checkbox" data-r="${k}" aria-label="${esc(p.short_name || p.name)} ${l}협력사" style="width:18px;height:18px;accent-color:var(--navy)"></td>`).join('')}
      <td>${p.hint.length ? `<button type="button" class="btn sm" data-hint="${p.hint.join(',')}" title="제안대로 체크">${esc(p.hint.map(r => ROLES.find(x => x[0] === r)[1]).join('·'))}</button>` : '<span class="sub">—</span>'}</td></tr>`).join('')}</tbody></table></div>`,
  { wide: true, footer: `${hinted.length ? `<button type="button" class="btn" data-all-hint style="margin-right:auto">제안 ${hinted.length}곳 모두 체크</button>` : ''}<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>` });
  const check = b => b.dataset.hint.split(',').forEach(k => { b.closest('tr').querySelector(`[data-r=${k}]`).checked = true; });
  m.el.querySelectorAll('[data-hint]').forEach(b => { b.onclick = () => check(b); });
  const all = m.el.querySelector('[data-all-hint]');
  if (all) all.onclick = () => m.el.querySelectorAll('[data-hint]').forEach(check);
  m.el.querySelector('[data-ok]').onclick = async e => {
    const rows = [...m.el.querySelectorAll('[data-pid]')].map(tr => ({ id: Number(tr.dataset.pid), roles: [...tr.querySelectorAll('[data-r]:checked')].map(x => x.dataset.r) })).filter(x => x.roles.length);
    if (!rows.length) { toast('고른 종류가 없습니다.', true); return; }
    e.target.disabled = true;
    try { await api('/transport/partners-roles', { method: 'PUT', body: { items: rows } }); } catch (err) { fail(err); e.target.disabled = false; return; }
    m.close(); toast(`협력사 ${rows.length}곳의 종류를 정했습니다.`);
    try { await lookups(true); await onSaved?.(); } catch (err) { fail(err); }
  };
}

/** 복사 (12-23 사용자): 한 회사를 약칭만 다르게 여러 거래처로 두고 따로 정산. 배차·센터·외부 계정 연결은 가져오지 않음 */
const copyPartner = p => ({ ...newPartner(), ...Object.fromEntries(['name', 'short_name', 'biz_no', 'ceo_name', 'biz_type', 'biz_item', 'is_customer', 'is_operator', 'is_carrier', 'is_labor', 'roles', 'address', 'sido', 'sigungu', 'dong', 'memo', 'bank_info', 'contacts', 'bank', 'account', 'holder', 'can_account'].map(k => [k, p[k]])),
  ...(p.can_account ? {} : { bank: null, account: null, holder: null }), // 계좌를 다룰 수 없으면 복사되지 않으므로 보이지 않게
  short_name: p.short_name || p.name, carrier_kind: p.carrier?.kind, copy_of: p.id });

/* 지급 계좌 (12-31 사용자). 번호는 뒤 4자리만 오고, 전체는 [전체 보기]를 누를 때만. 직영설치팀은 설치팀 정보의 계좌와 같은 것이라 설치팀 계좌 권한으로 다룸 */
const plainHttp = () => location.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(location.hostname);
const accountFields = (p, editable) => `<label class="field">은행<select class="inp" name="bank" disabled>${nameOptions(state.lookups?.banks || [], p.bank, '고르기')}</select></label>
      <label class="field">계좌번호${p.account && editable ? ' (비우면 그대로)' : ''}<input class="inp" name="account" inputmode="numeric" autocomplete="off" maxlength="24" placeholder="${esc(p.account || '')}" disabled></label>
      <label class="field">예금주<input class="inp" name="holder" maxlength="50" autocomplete="off" value="${esc(p.holder || '')}" disabled></label>
      <div class="field"><span>계좌 관리 <span class="sub" data-acc-crew hidden>설치팀 정보와 같음</span></span><div style="display:flex;gap:6px 12px;flex-wrap:wrap;align-items:center;min-height:36px">${p.id && p.account && p.can_account ? '<button type="button" class="btn sm" data-acc-see>전체 보기</button>' : ''}${p.account && p.can_account && editable ? `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" name="account_delete" disabled style="width:16px;height:16px;accent-color:var(--navy)">${p.copy_of ? '계좌는 복사 안 함' : '저장된 계좌 지우기'}</label>` : ''}<span class="sub" data-acc-note></span></div></div>`;

function bindAccount(form, p, editable) {
  const note = form.querySelector('[data-acc-note]'), see = form.querySelector('[data-acc-see]');
  const isCrew = () => p.account_crew || (form.is_carrier.checked && form.querySelector('[data-crole=crew]').checked);
  const draw = () => {
    const crew = isCrew(), ok = crew ? can('crew.view') && can('crew.account') : can('master.account'), on = editable && ok && !plainHttp();
    const del = form.account_delete;
    if (del) del.disabled = !on;
    for (const k of ['bank', 'account', 'holder']) form[k].disabled = !on || !!del?.checked;
    form.querySelector('[data-acc-crew]').hidden = !crew || !ok;
    note.textContent = crew && !can('crew.view') ? '설치팀 계좌는 권한이 있어야 보입니다' : editable && !ok ? (crew ? '설치팀 계좌는 권한이 있어야 다룹니다' : '계좌는 권한이 있어야 넣고 고칩니다')
      : editable && plainHttp() ? 'https 주소로 접속해야 넣을 수 있습니다'
      : p.bank_info && !p.account ? `전에 적어 둔 계좌: ${p.bank_info}` : '';
  };
  form.querySelectorAll('[name=is_carrier], [data-crole=crew], [name=account_delete]').forEach(x => x.addEventListener('change', draw));
  form.account.oninput = () => { const x = form.account.value.replace(/[^\d-]/g, ''); if (x !== form.account.value) form.account.value = x; };
  if (see) see.onclick = async () => {
    if (see.textContent === '가리기') { form.account.placeholder = p.account; see.textContent = '전체 보기'; return; }
    try { form.account.placeholder = (await api(`/transport/partners/${p.id}/account`, { method: 'POST' })).account; see.textContent = '가리기'; } catch (e) { fail(e); }
  };
  // 은행 목록이 아직 없으면(기준정보를 부르지 않은 메뉴) 받아서 채움
  if (!state.lookups?.banks) lookups().then(L => { const v = form.bank.value; form.bank.innerHTML = nameOptions(L.banks || [], v, '고르기'); }).catch(fail);
  draw();
}

/** 연락처를 적으면 카톡·문자 수신, 이메일을 적으면 이메일 수신을 저절로 체크 (12-31 사용자). 빈칸에서 처음 적을 때만 켜고 비우면 끔: 저장된 담당자를 열거나 번호만 고칠 때는 그대로, 직접 끈 것은 다시 켜지 않음 */
function autoRecv(tr, key, recv) {
  const input = tr.querySelector(`[data-k=${key}]`), box = tr.querySelector(`[data-k=${recv}]`);
  let had = input.value.trim() !== '', off = false;
  box.addEventListener('change', () => { off = !box.checked; });
  input.addEventListener('input', () => {
    const has = input.value.trim() !== '';
    if (has !== had) box.checked = has && !off;
    had = has;
  });
}

/** 거래처 등록·수정 팝업. 배차 등록 팝업에서도 바로 띄움 (onSaved: 저장 뒤 할 일). 새 거래처의 사진·파일은 들고 있다가 등록한 뒤 이어서 올림 (12-31 사용자) */
export function editPartner(p = newPartner(), { editable = can('master.edit'), onSaved } = {}) {
  const dis = editable ? '' : 'disabled';
  const chk = (n, v) => `<input type="checkbox" name="${n}" ${v == 1 ? 'checked' : ''} ${dis} style="width:18px;height:18px;accent-color:var(--navy)">`;
  let saved = '', shots = null, done = false;
  const m = modal(p.id ? (editable ? '거래처 수정' : '거래처 정보') : p.copy_of ? '거래처 복사' : '거래처 등록', `${p.copy_of ? '<div class="notice" style="margin-bottom:14px">약칭만 바꿔서 등록하세요. 배차·견적·계약·정산은 약칭별로 나뉘고, 밖으로 나가는 문서에는 상호명이 적힙니다.</div>' : ''}<div class="crew-cols"><div style="min-width:0"><form data-form id="partner-form" novalidate >
      <div class="grid g4">
        <div class="field" data-types-field><span>구분 (필수)</span>
          <div style="display:flex;gap:18px;flex-wrap:wrap;padding:8px 0">${TYPES.map(([k, l]) => `<label style="display:flex;gap:6px;align-items:center">${chk('is_' + k, p['is_' + k])}${l}</label>`).join('')}</div>
          <input type="hidden" name="types"></div>
        <label class="field">거래상태<select class="inp" name="status" ${dis} title="보류·거래종료는 새 배차의 선택 목록에서 빠집니다">${Object.entries(STATUS).map(([k, [l]]) => `<option value="${k}"${p.status === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
          <span class="sub">보류·거래종료는 새 배차 목록에서 빠짐</span></label>
          <div data-roles-box class="s2" style="display:flex;gap:4px 14px;flex-wrap:wrap;align-items:center;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--th)"${p.is_carrier == 1 ? '' : ' hidden'}><span class="sub" style="width:100%">협력사 종류 <span style="font-weight:400">여러 개 선택 · 물류기기·기타고정비는 고정비 관리에 나옴 · 직영설치팀·물류기기·기타고정비만 고르면 배차·계약 목록에서는 빠짐</span></span>${ROLES.map(([k, l]) => `<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-crole="${k}" ${(p.roles || []).includes(k) ? 'checked' : ''} ${dis} style="width:16px;height:16px;accent-color:var(--navy)">${l}</label>`).join('')}</div>
        <label class="field">상호명<input class="inp" name="name" value="${esc(p.name)}" ${dis} placeholder="사업자등록증의 상호명으로 적어주세요"></label>
        <label class="field">약칭<input class="inp" name="short_name" value="${esc(p.short_name)}" ${dis} placeholder="선택 · 예: 포워드엠"></label>
        <label class="field">사업자번호<input class="inp" name="biz_no" value="${esc(p.biz_no)}" ${dis}></label>
        <label class="field">대표자명<input class="inp" name="ceo_name" value="${esc(p.ceo_name)}" ${dis}></label>
        <label class="field">업태<input class="inp" name="biz_type" value="${esc(p.biz_type)}" ${dis} placeholder="예: 운수 및 창고업"></label>
        <label class="field">종목<input class="inp" name="biz_item" value="${esc(p.biz_item)}" ${dis} placeholder="예: 화물운송주선"></label>
      <div class="field s2"><span>주소</span><div style="display:flex;gap:6px"><input class="inp" name="address" value="${esc(p.address || '')}" ${dis} style="flex:1">${editable ? '<button type="button" class="btn" data-search>주소 검색</button>' : ''}</div>
        <input type="hidden" name="sido" value="${esc(p.sido || '')}"><input type="hidden" name="sigungu" value="${esc(p.sigungu || '')}"><input type="hidden" name="dong" value="${esc(p.dong || '')}">
        <span class="sub" data-region>${p.sido ? esc(regionLabel(p.sido, p.sigungu, p.dong)) : ''}</span></div>
      ${accountFields(p, editable)}
      <label class="field s4">메모<textarea class="inp" name="memo" rows="1" ${dis}>${esc(p.memo)}</textarea></label>
      </div>
      <div class="box"><div class="bh"><span style="flex:1">담당자 <span class="sub">연락처·이메일은 이후 이메일·카톡 발송 대상이 됩니다</span></span>${editable ? '<button type="button" class="btn sm" data-add-ct>+ 담당자 추가</button>' : ''}</div>
        <div class="scroll-x"><table class="t ct"><thead><tr><th>대표</th><th>이름</th><th>연락처</th><th>이메일</th><th>담당 업무</th><th>이메일 수신</th><th>카톡·문자 수신</th><th></th></tr></thead><tbody data-cts></tbody></table></div></div>
    </form>
    ${p.id && (p.billed_for?.length || p.centers?.length || p.portal_users) ? `<div class="notice" style="margin-top:12px"><span>${[
      p.billed_for?.length ? `청구처로 쓰는 고객사: <b>${p.billed_for.map(x => esc(x.customer_name)).join(', ')}</b>` : '',
      p.centers?.length ? `운영 센터: <b>${p.centers.map(x => esc(x.name)).join(', ')}</b>` : '',
      p.portal_users ? `외부 계정 ${p.portal_users}명 (권한 관리에서 발급)` : '',
    ].filter(Boolean).join(' · ')}</span></div>` : ''}</div><div class="st-side"><aside class="crew-photos" data-photos aria-label="사진·파일"></aside>${p.id && editable ? '<aside class="st-box" data-stamp aria-label="도장"></aside>' : ''}</div></div>`, {
    footer: `<button type="button" class="btn" data-close>${editable ? '취소' : '닫기'}</button>${editable ? `<button class="btn primary" form="partner-form" data-ok>${p.id ? '저장' : '등록'}</button>` : ''}`,
    canClose: () => shots?.busy ? confirm('사진이나 파일을 올리는 중입니다. 그만두고 닫을까요?') : !editable || (snapshot() === saved && !shots?.waiting()) || confirm('저장하지 않은 내용이 있습니다. 닫을까요?'),
    onClose: () => { shots?.stop(); if (shots?.changed && !done) Promise.resolve(onSaved?.()).catch(fail); },
  });
  m.el.classList.add('big-pop'); // 스크롤 없이 한눈에 (12-30 사용자)

  const form = m.el.querySelector('[data-form]'), oks = [...m.el.querySelectorAll('[data-ok]')], hold = on => oks.forEach(b => { b.disabled = on; });
  shots = photoBox(m.el.querySelector('[data-photos]'), { name: p.short_name || p.name, at: p.id ? `/transport/partners/${p.id}/photos` : null, one: '/transport/partner-photos' }, hold);
  if (p.id && editable) stampBox(m.el.querySelector('[data-stamp]'), p.id);
  const snapshot = () => JSON.stringify(formData(form)) + [...form.querySelectorAll('[data-crole]')].map(x => x.checked) + [...form.querySelectorAll('[data-k][type=checkbox]')].map(x => x.checked) + [...form.querySelectorAll('[data-k=primary]')].findIndex(x => x.checked);
  // 담당자 행
  const tbody = form.querySelector('[data-cts]');
  let contacts = (p.contacts.length ? p.contacts : [{ is_primary: 1 }]).map(c => ({ ...c }));
  const readRows = () => { contacts = [...tbody.querySelectorAll('tr')].map(tr => ({
    name: tr.querySelector('[data-k=name]').value, phone: tr.querySelector('[data-k=phone]').value, email: tr.querySelector('[data-k=email]').value,
    duty: tr.querySelector('[data-k=duty]').value, is_primary: tr.querySelector('[data-k=primary]').checked ? 1 : 0,
    recv_email: tr.querySelector('[data-k=recv_email]').checked ? 1 : 0, recv_kakao: tr.querySelector('[data-k=recv_kakao]').checked ? 1 : 0 })); };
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
    if (editable) tbody.querySelectorAll('[data-k=phone]').forEach(bindPhone);
    if (editable) tbody.querySelectorAll('tr').forEach(tr => { autoRecv(tr, 'phone', 'recv_kakao'); autoRecv(tr, 'email', 'recv_email'); });
    tbody.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { readRows(); contacts.splice(Number(b.dataset.del), 1); if (!contacts.length) contacts.push({ is_primary: 1 }); drawRows(); });
  };
  drawRows();
  bindAccount(form, p, editable);
  if (!editable) return;

  form.is_carrier.addEventListener('change', () => { form.querySelector('[data-roles-box]').hidden = !form.is_carrier.checked; });
  form.querySelector('[data-add-ct]').onclick = () => { readRows(); contacts.push({}); drawRows(); tbody.querySelector('tr:last-child [data-k=name]').focus(); };
  // 새 거래처: 약칭이 비어 있으면 상호명에서 (주)·㈜·주식회사 등을 뺀 이름을 제안 (고칠 수 있음)
  if (!p.id) form.name.addEventListener('change', () => {
    if (form.short_name.value.trim()) return;
    form.short_name.value = form.name.value.replace(/\(\s*(주|유|합|사|재)\s*\)|㈜|㈲|주식회사|유한회사|유한책임회사|합자회사|합명회사|사단법인|재단법인/g, '').replace(/\s+/g, ' ').trim();
  });
  bindBizNo(form.biz_no);
  openOnClick(form.address, form.querySelector('[data-search]'));
  form.address.oninput = () => { form.sido.value = ''; form.sigungu.value = ''; form.dong.value = ''; form.querySelector('[data-region]').textContent = ''; };
  form.querySelector('[data-search]').onclick = async () => {
    try {
      const a = await searchAddress(); form.address.focus(); if (!a) return;
      form.address.value = a.address; form.sido.value = a.sido; form.sigungu.value = a.sigungu; form.dong.value = a.dong;
      form.querySelector('[data-region]').textContent = regionLabel(a.sido, a.sigungu, a.dong);
    } catch (e) { fail(e); }
  };
  saved = snapshot();
  if (p.copy_of) { form.short_name.focus(); form.short_name.select(); } else if (!p.id) form.name.focus();

  form.onsubmit = async e => {
    e.preventDefault();
    if (oks.some(b => b.disabled)) return;
    readRows();
    const body = formData(form);
    for (const k of Object.keys(body)) if (k.startsWith('contacts.') || k === 'primary' || k === 'types') delete body[k];
    body.contacts = contacts;
    body.carrier_roles = body.is_carrier ? [...form.querySelectorAll('[data-crole]:checked')].map(x => x.dataset.crole) : (p.roles || []);
    if (!p.id && body.is_customer) body.create_default_billing = 1;
    if (p.copy_of) { // 화면에 없는 협력사 종류와 암호화 전 계좌도 원래 거래처와 같게. 계좌번호 칸을 비우면 원래 거래처의 번호를 서버가 옮겨 적음
      if ('bank' in body) body.account_from = p.copy_of;
      if (p.bank_info) body.bank_info = p.bank_info;
      if (p.carrier_kind) body.carrier_kind = p.carrier_kind;
    }
    hold(true);
    let made;
    try {
      if (p.id) await api(`/transport/partners/${p.id}`, { method: 'PUT', body });
      else made = await api('/transport/partners', { method: 'POST', body });
    } catch (err) { showErrors(form, err); hold(false); return; }
    done = true;
    const left = made ? await shots.flush(`/transport/partners/${made.id}/photos`) : 0;
    m.close();
    if (left) toast(`거래처는 등록했지만 사진·파일 ${left}개를 올리지 못했습니다. 거래처를 열어 다시 올려 주세요.`, true);
    else toast(p.id ? '저장했습니다.' : '거래처를 등록했습니다.');
    try { await lookups(true); await onSaved?.(made); } catch (err) { fail(err); }
  };
}
