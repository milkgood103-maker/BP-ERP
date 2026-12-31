// 견적 등록 (12-22 사용자, 엑셀 "고객사별 견적 관리 내역" 참조): 목록 · 작성(항목별 단가 + 원가·손익) · 견적서 미리보기/인쇄(PDF)
// 항목별 칸은 서버(Modules/Quote/Sections.php)가 알려 준 대로 그림. 원가 칸은 quote.cost 권한만 내려옴
import { api, can, esc, fail, icon, modal, nameOptions, state, toast, today, won } from '../core.js';
import { bindSuggest, joinAddress, roadFirst } from '../address.js';
import { askContract } from './contracts.js';
import { editPartner } from './partners.js';
import { bindSignature, signatureField } from '../signature.js';
import { vendorRef } from '../vendor-compare.js';
import { download, makeStyledXlsx } from '../xlsx.js';

export const STATUS_PILL = { draft: 'orange', sent: 'green', won: 'yellow', lost: '' };
const ROW_TINT = { draft: 'st-late', sent: 'st-done', won: 'st-wait', lost: 'st-cancel' }; // 줄 바탕 (12-31 사용자): 작성중 주황, 발송 녹색, 확정 노랑, 미채택 회색
let filter = { q: '', status: '', section: '', latest: '1' };

/** 확정 견적의 계약: 있으면 보기, 없으면 등록 */
const contractLink = x => x.contract_id ? (can('contract.view') ? `<a class="btn sm" href="#/contracts/${x.contract_id}" style="text-decoration:none">계약 보기</a>` : '')
  : x.status === 'won' && can('contract.edit') && can('contract.cost') ? `<a class="btn sm warn" href="#/contract-new/${x.id}" style="text-decoration:none">계약 등록</a>` : '';

export async function render(page, actions, rest) {
  if (rest[0]) return editor(page, actions, rest[0]);
  const meta = await api('/quotes/meta');
  if (can('quote.edit')) actions.innerHTML = `<a class="btn primary" href="#/quotes/new" style="text-decoration:none;color:#fff">${icon.plus}견적 등록</a>`;
  const label = Object.fromEntries(meta.sections.map(s => [s.key, s.label]));
  page.innerHTML = `<section class="card">
    <div style="padding:14px 16px;border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;gap:10px;align-items:center">
      <div class="seg" aria-label="상태">${[['', '전체'], ...Object.entries(meta.statuses)].map(([k, l]) => `<button type="button" data-s="${k}" aria-pressed="${filter.status === k}">${l}</button>`).join('')}</div>
      <input class="inp" data-q placeholder="고객사, 계약사, 제목, 견적번호 검색" aria-label="견적 검색" value="${esc(filter.q)}" style="flex:1 1 260px;max-width:420px">
      <select class="inp" data-sec aria-label="견적 항목" style="width:auto"><option value="">모든 항목</option>${meta.sections.map(s => `<option value="${s.key}"${filter.section === s.key ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}</select>
      <label style="display:flex;gap:6px;align-items:center;font-size:13px"><input type="checkbox" data-latest ${filter.latest ? 'checked' : ''}>마지막 차수만</label>
      <span class="sub" data-count style="margin-left:auto"></span>
    </div><div class="scroll-x" data-list></div></section>`;
  let seq = 0;
  async function load() {
    const my = ++seq, { items } = await api('/quotes', { query: filter });
    const box = page.querySelector('[data-list]');
    if (my !== seq || !box) return;
    const order = Object.keys(meta.statuses); // 작성중 → 발송 → 확정 → 미채택 (12-31 사용자). 같은 상태끼리는 최근 견적부터
    items.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
    page.querySelector('[data-count]').textContent = `${items.length}건`;
    box.innerHTML = items.length ? `<table class="t"><thead><tr><th>견적일</th><th>견적번호</th><th>차수</th><th>고객사</th><th>계약사</th><th>제목</th><th>견적 항목</th><th>상태</th><th>작성자</th><th>계약</th></tr></thead><tbody>
      ${items.map(x => `<tr class="click ${ROW_TINT[x.status] || ''}" data-id="${x.id}" tabindex="0"><td>${esc(x.quote_date)}</td><td>${esc(x.quote_no)}</td><td>${x.revision}차</td><td><b>${esc(x.customer_name)}</b></td><td>${esc(x.contract_name)}</td>
        <td class="wrap" style="min-width:200px">${esc(x.title)}</td><td class="wrap" style="min-width:220px">${x.sections.map(s => `<span class="tag" style="margin:1px 0">${esc(label[s])}</span>`).join(' ')}</td>
        <td>${can('quote.edit') && (x.status !== 'won' || can('quote.unconfirm')) ? `<select class="inp sm q-st ${STATUS_PILL[x.status]}" data-st="${x.id}" aria-label="${esc(x.quote_no)} 상태" style="width:auto">${Object.entries(meta.statuses).map(([k, l]) => `<option value="${k}"${x.status === k ? ' selected' : ''}>${l}</option>`).join('')}</select>` : `<span class="pill ${STATUS_PILL[x.status]}">${esc(meta.statuses[x.status])}</span>`}</td><td>${esc(x.created_name || '—')}</td><td>${contractLink(x)}</td></tr>`).join('')}</tbody></table>`
      : `<div class="empty">${filter.q || filter.status || filter.section ? '조건에 맞는 견적이 없습니다.' : '등록된 견적이 없습니다. [견적 등록]을 눌러 시작하세요.'}</div>`;
    // 목록에서 바로 상태 바꾸기 (사용자 12-22). 줄 클릭(열기)과 겹치지 않게 막음
    box.querySelectorAll('[data-st]').forEach(sel => {
      const was = sel.value;
      ['click', 'keydown'].forEach(ev => sel.addEventListener(ev, e => e.stopPropagation()));
      sel.addEventListener('change', async () => {
        const msg = was === 'won' ? '확정을 풀면 이 견적을 다시 고칠 수 있게 됩니다. 바꿀까요?' : { won: '확정하면 이 견적은 고칠 수 없습니다. 확정할까요?', lost: '미채택으로 바꿀까요?' }[sel.value];
        if (msg && !confirm(msg)) { sel.value = was; return; }
        sel.disabled = true;
        try { await api(`/quotes/${sel.dataset.st}/status`, { method: 'POST', body: { status: sel.value } }); toast('상태를 바꿨습니다.'); load().catch(fail); if (sel.value === 'won') askContract(sel.dataset.st); }
        catch (e) { fail(e); sel.value = was; sel.disabled = false; }
      });
    });
    box.querySelectorAll('[data-id]').forEach(tr => {
      tr.onclick = e => { if (!e?.target?.closest?.('a')) location.hash = `#/quotes/${tr.dataset.id}`; };
      tr.onkeydown = e => { if (e.key === 'Enter') tr.onclick(); };
    });
  }
  page.querySelectorAll('[data-s]').forEach(b => b.onclick = () => {
    filter.status = b.dataset.s;
    page.querySelectorAll('[data-s]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    load().catch(fail);
  });
  page.querySelector('[data-sec]').onchange = e => { filter.section = e.target.value; load().catch(fail); };
  page.querySelector('[data-latest]').onchange = e => { filter.latest = e.target.checked ? '1' : ''; load().catch(fail); };
  let t;
  page.querySelector('[data-q]').oninput = e => { clearTimeout(t); t = setTimeout(() => { filter.q = e.target.value.trim(); load().catch(fail); }, 200); };
  await load();
}

/* ---------- 계산 규칙 (엑셀 함수 그대로) ---------- */
const n = v => v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v);
const tidy = v => Math.round(v * 1e6) / 1e6; // 0.98 곱셈의 소수 오차 제거
const mul = (v, r) => n(v) == null ? null : Math.round(tidy(n(v) * r));
const margin = (get, pay) => n(get) && n(pay) != null ? (n(get) - n(pay)) / n(get) : null; // 손익률 = 받는 단가 대비

/** 택배비 줄에 맞는 견적 기준의 택배 원가: 그 택배사에서 이 크기까지인 가장 작은 줄 */
const parcelHit = (meta, r) => (meta.presets.parcel || []).filter(p => p.courier === r.courier && n(r.size) && p.size >= n(r.size)).sort((a, b) => a.size - b.size)[0];
/** 항목별 자동 칸 [칸, 계산]. 비어 있거나 자동값 그대로인 칸만 따라 바뀌고, 직접 고친 값은 유지 */
const autoRules = meta => ({
  install: [['team', r => mul(r.metro, 0.6)], ['local_base', r => n(r.team)], ['jeju_base', r => mul(r.local_base, 2)], ['jeju', r => mul(r.local, 2.5)]],
  parcel: [
    ['total', r => [r.fee, r.work, r.pack].some(v => n(v) != null) ? (n(r.fee) || 0) + (n(r.work) || 0) + (n(r.pack) || 0) : null],
    ['courier', r => n(r.size) ? meta.presets.parcel?.[0]?.courier ?? null : null],
    ['cost', r => {
      const hit = parcelHit(meta, r);
      return hit ? hit.supply : null;
    }],
  ],
  handling: [['operator', r => n(r.price) == null ? null : Math.ceil(tidy(r.price * 0.98 / 500)) * 500], ['sub', r => n(r.operator) == null ? null : Math.floor(tidy(r.operator * 0.75 / 1000)) * 1000]],
  transport: [
    ['trip', r => r.dest ? '1회전' : null],
    ['address', r => { const c = meta.centers.find(x => x.name === r.dest); return c ? centerAddress(c) : null; }],
  ],
});
/** 센터의 세부주소: 고르는 목록에 보이는 것과 같게 도로명 먼저 */
const centerAddress = c => joinAddress(roadFirst(c)[0], c.address_detail);
/** 이름만 적혀 어느 센터인지 모르는 하차지면 그 이름의 센터들 (12-31 사용자: 같은 이름의 센터가 여러 곳이면 고르게) */
const twins = (meta, name) => name && !meta.centers.some(c => c.name === name) ? meta.centers.filter(c => c.base === name) : [];
/** 이름만 적힌 줄도 세부주소가 그중 한 곳과 같으면 그 센터로 */
const settleDest = (meta, r) => { const hit = twins(meta, r.dest).filter(c => [c.address, c.address_alt].some(a => a && joinAddress(a, c.address_detail) === r.address)); if (hit.length === 1) r.dest = hit[0].name; };
const MARGINS = {
  install: [['지방 손익', r => margin(r.local, r.local_base)], ['제주 손익', r => margin(r.jeju, r.jeju_base)]],
  parcel: [['택배 손익', r => margin(r.fee, r.cost)]],
  handling: [['계약사 손익', r => margin(r.price, r.operator)], ['운영사 손익', r => margin(r.operator, r.sub)]],
  transport: [['손익률 1', r => margin(r.price, r.haul1_price)], ['손익률 2', r => margin(r.price, r.haul2_price)]],
  as: [['손익', r => margin(r.check, r.price)]],
};
const AUTO_COST = ['install', 'parcel', 'handling'];
const pctText = v => v == null ? '—' : (v * 100).toFixed(1) + '%';
const empty = v => v == null || v === '';
/** before → row 로 바뀐 뒤 자동 칸 갱신. edited = 방금 직접 고친 칸 */
function applyAuto(rules, before, row, edited) {
  for (const [k, fn] of rules || []) {
    if (k === edited) continue;
    const was = fn(before), now = fn(row);
    if (now !== was && (empty(row[k]) || String(row[k]) === String(was ?? ''))) row[k] = now ?? '';
  }
}
/** 단가 표 칸의 최소 너비 */
const WIDTH = { address: 220, apply: 220, item: 90, note: 70, haul1: 108, haul2: 108, dest: 132, ton: 76, trip: 66, floor: 64, payer: 64, pct: 64 };
const width = c => WIDTH[c.key] || (c.type === 'text' ? 74 : 76);
/** 머리글: 이 견적에서 바꾼 이름이 있으면 그 이름 */
const head = (q, k, c) => q.labels?.[k]?.[c.key] || c.label;
/** 기준에서 견적 줄로 */
const FROM_PRESET = {
  handling: p => ({ load: p.load, basis: p.basis, price: p.price }),
  delivery: p => ({ kind: p.kind, apply: p.apply, base: p.base, pct: p.pct }),
  extra: p => ({ kind: p.kind, floor: p.floor, payer: p.payer, price: p.price, per_floor: p.per_floor, removal: p.removal }),
  as: p => ({ item: 'AS', type: p.step, part: p.detail, check: p.price }),
};

/* ---------- 작성 화면 ---------- */
async function editor(page, actions, idText) {
  const isNew = idText === 'new';
  let [meta, q, vendors] = await Promise.all([api('/quotes/meta'), isNew ? null : api(`/quotes/${Number(idText)}`), vendorRef()]);
  q ||= { quote_date: today(), customer_name: '', contract_name: '', title: '', sender_name: '', sender_address: '', status: 'draft', sections: [], items: {}, remarks: {}, labels: structuredClone(meta.headers), revisions: [] };
  const editable = can('quote.edit') && q.status !== 'won';
  const cost = can('quote.cost'), dis = editable ? '' : 'disabled';
  const rules = autoRules(meta);
  const sec = k => meta.sections.find(s => s.key === k);
  const rows = k => (q.items[k] ||= []);
  let cur = q.sections[0] || '', view = 'edit', dirty = false, showCost = true, busy = false;
  const touch = () => { dirty = true; };

  const leaveOk = () => !dirty || confirm('저장하지 않은 내용이 있습니다. 나갈까요?');
  const onLink = e => {
    if (!page.isConnected) { document.removeEventListener('click', onLink, true); window.removeEventListener('beforeunload', onUnload); return; }
    const a = e.target.closest?.('a[href^="#/"]');
    if (a && !leaveOk()) { e.preventDefault(); e.stopPropagation(); }
  };
  const onUnload = e => { if (page.isConnected && dirty) e.preventDefault(); };
  document.addEventListener('click', onLink, true);
  window.addEventListener('beforeunload', onUnload);

  // 이미 저장된 이름은 등록되지 않았어도 표시만 하고 저장을 막지 않음
  const firms = ['haul1', 'haul2', 'courier'], was = { customer_name: isNew ? '' : q.customer_name, contract_name: isNew ? '' : q.contract_name, firms: isNew ? '' : [...new Set(Object.values(q.items).flat().flatMap(r => firms.map(k => r[k])).filter(Boolean))].join('\n'), dests: isNew ? new Map() : new Map((q.items.transport || []).map(r => [r.id, r.dest])) };
  const dl = (id, list) => `<datalist id="${id}">${[...new Set(list.filter(Boolean))].map(v => `<option value="${esc(v)}">`).join('')}</datalist>`;
  const partner = name => meta.partners.find(p => p.name === name);

  function drawActions() {
    actions.innerHTML = `<a class="btn" href="#/quotes" style="text-decoration:none">목록</a>
      <div class="seg"><button type="button" data-v="edit" aria-pressed="${view === 'edit'}">작성</button><button type="button" data-v="sheet" aria-pressed="${view === 'sheet'}">견적서 미리보기</button></div>
      ${view === 'sheet' ? `<button type="button" class="btn" data-pdf>${icon.down}PDF</button><button type="button" class="btn" data-xlsx>${icon.down}엑셀</button><button type="button" class="btn" data-print>인쇄</button><button type="button" class="btn" data-mail>메일 쓰기</button>` : ''}
      ${!isNew && can('quote.edit') ? '<button type="button" class="btn" data-revise>새 차수 만들기</button>' : ''}
      ${editable ? `<button type="button" class="btn primary" data-save>${isNew ? '등록' : '저장'}</button>` : ''}`;
    actions.querySelectorAll('[data-v]').forEach(b => b.onclick = () => { view = b.dataset.v; draw(); });
    actions.querySelector('[data-save]')?.addEventListener('click', save);
    actions.querySelector('[data-print]')?.addEventListener('click', print);
    actions.querySelector('[data-mail]')?.addEventListener('click', mail);
    actions.querySelector('[data-pdf]')?.addEventListener('click', e => busyBtn(e.currentTarget, savePdf));
    actions.querySelector('[data-xlsx]')?.addEventListener('click', saveXlsx);
    actions.querySelector('[data-revise]')?.addEventListener('click', async () => {
      if (!leaveOk() || !confirm(`${q.revision}차 견적을 복사해 다음 차수를 만들까요? 지금 견적은 그대로 남습니다.`)) return;
      try { const r = await api(`/quotes/${q.id}/revise`, { method: 'POST' }); dirty = false; toast('새 차수를 만들었습니다.'); location.hash = `#/quotes/${r.id}`; } catch (e) { fail(e); }
    });
  }

  function draw() {
    drawActions();
    if (view === 'sheet') { page.innerHTML = `<div class="quote-paper">${sheet(q, meta)}</div>`; return; }
    page.innerHTML = `
    ${q.status === 'won' ? `<div class="notice navy" style="align-items:center"><span>확정된 견적이라 고칠 수 없습니다. 단가가 바뀌면 [새 차수 만들기]를 쓰세요.</span><span style="margin-left:auto">${contractLink(q)}</span></div>` : ''}
    <section class="card"><div class="card-h"><h2>견적 정보</h2>
        ${isNew ? '<span class="sub">견적번호와 차수는 등록할 때 자동으로 붙습니다</span>' : `<span class="sub">${esc(q.quote_no)}</span>
        ${q.revisions.length > 1 ? `<select class="inp sm" data-rev style="width:auto" aria-label="차수">${q.revisions.map(r => `<option value="${r.id}"${Number(r.id) === q.id ? ' selected' : ''}>${r.revision}차 · ${esc(r.quote_date)} · ${esc(meta.statuses[r.status])}</option>`).join('')}</select>` : `<span class="tag">${q.revision}차</span>`}
        <select class="inp sm" data-status style="width:auto" aria-label="상태" ${can('quote.edit') && (q.status !== 'won' || can('quote.unconfirm')) ? '' : 'disabled'} ${q.status === 'won' && !can('quote.unconfirm') ? 'title="확정을 푸는 것은 대표·수석만 할 수 있습니다"' : ''}>${Object.entries(meta.statuses).map(([k, l]) => `<option value="${k}"${q.status === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
        ${can('quote.delete') && q.status !== 'won' ? '<button type="button" class="btn sm" data-del>삭제</button>' : ''}`}
        ${editable && can('master.edit') ? '<button type="button" class="btn sm" data-partner>+ 거래처 등록</button>' : ''}</div>
      <form class="card-b" data-head onsubmit="return false">
        <div class="grid g3">
          <label class="field">고객사 (수신)<input class="inp" name="customer_name" list="q-cust" data-known="customer" data-was="${esc(was.customer_name)}" value="${esc(q.customer_name)}" ${dis} autocomplete="off" placeholder="이름을 적어 찾기"></label>
          <label class="field">계약사 (발신)<input class="inp" name="contract_name" list="q-cont" data-known="carrier" data-was="${esc(was.contract_name)}" value="${esc(q.contract_name)}" ${dis} autocomplete="off" placeholder="견적을 내는 회사"></label>
          <label class="field">견적일<input class="inp" type="date" name="quote_date" value="${esc(q.quote_date)}" ${dis}></label>
          <label class="field">제목<span data-title-box></span></label>
          <label class="field">견적서 발신 상호<input class="inp" name="sender_name" value="${esc(q.sender_name)}" ${dis} placeholder="계약사를 고르면 거래처의 상호명이 들어옵니다"></label>
          <label class="field">견적서 발신 주소<input class="inp" name="sender_address" value="${esc(q.sender_address)}" ${dis}></label>
        </div>
        ${dl('q-cust', meta.partners.filter(p => p.is_customer == 1).map(p => p.name))}${dl('q-cont', meta.partners.map(p => p.name))}
      </form></section>
    <section class="card"><div class="card-h"><h2>견적 항목</h2><span class="sub">누른 순서대로 견적서에 번호가 붙습니다</span></div>
      <div class="card-b"><div class="q-chips" data-chips></div></div></section>
    <div data-body style="display:flex;flex-direction:column;gap:16px"></div>`;
    bindHead();
    drawChips();
    drawSection();
  }

  /** 제목은 목록에서 고르고(12-22 사용자), 없는 제목만 [새 제목 직접 입력]으로 적음. 적은 제목은 저장하면 다음부터 목록에 나옴 */
  let typing = false;
  function drawTitle(focus) {
    const box = page.querySelector('[data-title-box]');
    box.innerHTML = typing
      ? `<span style="display:flex;gap:6px"><input class="inp" name="title" value="${esc(q.title)}" maxlength="200" autocomplete="off" placeholder="새 제목" aria-label="새 제목"><button type="button" class="btn" data-title-list>목록에서 선택</button></span>`
      : `<select class="inp" name="title" aria-label="제목" ${dis}>${nameOptions(meta.titles, q.title, '제목 선택')}${editable ? '<option value="+new">+ 새 제목 직접 입력</option>' : ''}</select>`;
    const sel = box.querySelector('select');
    if (sel) sel.oninput = e => { if (sel.value === '+new') { e.stopPropagation(); typing = true; q.title = ''; touch(); drawTitle(true); } };
    const back = box.querySelector('[data-title-list]');
    if (back) back.onclick = e => { e.preventDefault(); typing = false; q.title = ''; touch(); drawTitle(true); };
    if (focus) box.querySelector('[name=title]').focus();
  }

  function bindHead() {
    const f = page.querySelector('[data-head]');
    drawTitle();
    f.oninput = e => {
      const k = e.target.name;
      if (k === 'contract_name') {
        // 발신 상호·주소는 계약사를 따라가되 직접 고친 값은 유지
        const was = partner(q.contract_name), now = partner(e.target.value.trim());
        for (const [to, from] of [['sender_name', 'full_name'], ['sender_address', 'address']]) {
          if (now && (!q[to] || q[to] === (was?.[from] ?? '') || q[to] === q.contract_name)) { q[to] = now[from] || ''; f.elements[to].value = q[to]; }
        }
      }
      q[k] = e.target.value.trim();
      touch();
    };
    page.querySelector('[data-partner]')?.addEventListener('click', () => editPartner(undefined, { onSaved: async () => { meta = { ...meta, ...await api('/quotes/meta') }; draw(); } }));
    page.querySelector('[data-rev]')?.addEventListener('change', e => { if (leaveOk()) { dirty = false; location.hash = `#/quotes/${e.target.value}`; } else e.target.value = q.id; });
    page.querySelector('[data-status]')?.addEventListener('change', async e => {
      if (dirty) { toast('먼저 저장한 뒤 상태를 바꿔 주세요.', true); e.target.value = q.status; return; }
      try { await api(`/quotes/${q.id}/status`, { method: 'POST', body: { status: e.target.value } }); toast('상태를 바꿨습니다.'); if (e.target.value === 'won') askContract(q.id, reload); else reload(); }
      catch (err) { fail(err); e.target.value = q.status; }
    });
    page.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!confirm(`${q.customer_name} ${q.revision}차 견적(${q.quote_no})을 지울까요? 되돌릴 수 없습니다.`)) return;
      try { await api(`/quotes/${q.id}`, { method: 'DELETE' }); dirty = false; toast('지웠습니다.'); location.hash = '#/quotes'; } catch (e) { fail(e); }
    });
  }
  const reload = () => { dirty = false; document.removeEventListener('click', onLink, true); window.removeEventListener('beforeunload', onUnload); return editor(page, actions, String(q.id)).catch(fail); };

  function drawChips() {
    const box = page.querySelector('[data-chips]');
    const rest = meta.sections.filter(s => !q.sections.includes(s.key));
    box.innerHTML = q.sections.map((k, i) => `<button type="button" class="q-chip on" data-open="${k}" aria-pressed="${k === cur}"><b>${i + 1}</b>${esc(sec(k).label)}<small>${rows(k).length}행</small></button>`).join('')
      + (editable ? rest.map(s => `<button type="button" class="q-chip" data-add="${s.key}">+ ${esc(s.label)}</button>`).join('') : '');
    box.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { cur = b.dataset.open; drawChips(); drawSection(); });
    box.querySelectorAll('[data-add]').forEach(b => b.onclick = () => {
      cur = b.dataset.add; q.sections.push(cur);
      if (!rows(cur).length) q.items[cur] = [{}];
      touch(); drawChips(); drawSection();
    });
  }

  function drawSection() {
    const box = page.querySelector('[data-body]');
    if (!cur) { box.innerHTML = '<section class="card"><div class="empty">위에서 견적에 넣을 항목을 고르세요.</div></section>'; return; }
    const s = sec(cur), i = q.sections.indexOf(cur), list = rows(cur);
    const cols = s.cols.filter(c => !c.cost || showCost), margins = cost && showCost ? [...(cur === 'parcel' ? [['운임타입', r => parcelHit(meta, r)?.type || '', v => v || '—']] : []), ...(MARGINS[cur] || [])] : []; // 운임타입 = 원가를 가져온 견적 기준 줄의 타입 (12-24 사용자)
    const hasCost = s.cols.some(c => c.cost);
    const firmNames = [...meta.partners].sort((a, b) => b.is_carrier - a.is_carrier).map(p => p.name); // 협력사 먼저
    const presets = FROM_PRESET[cur] ? meta.presets[cur] || [] : [];
    const remarkPresets = (meta.presets.remark || []).filter(r => r.section === cur).map(r => r.text);
    box.innerHTML = `<section class="card"><div class="card-h"><h2>${i + 1}. ${esc(s.label)}</h2>
        ${hasCost ? `<label style="display:flex;gap:6px;align-items:center;font-size:13px"><input type="checkbox" data-showcost ${showCost ? 'checked' : ''}>원가·손익 보기</label>` : ''}
        ${editable ? `${cur === 'transport' && can('transport.amount.sale') ? '<button type="button" class="btn sm" data-rates>수송 단가에서 불러오기</button>' : ''}
        ${presets.length ? '<button type="button" class="btn sm" data-presets>기준 불러오기</button>' : ''}
        <button type="button" class="btn sm" data-prev>이전 견적 불러오기</button>
        ${hasCost && AUTO_COST.includes(cur) ? '<button type="button" class="btn sm" data-fill>빈 원가 채우기</button>' : ''}
        <button type="button" class="btn sm" data-mv="-1" ${i ? '' : 'disabled'} aria-label="견적서에서 앞으로">↑</button><button type="button" class="btn sm" data-mv="1" ${i < q.sections.length - 1 ? '' : 'disabled'} aria-label="견적서에서 뒤로">↓</button>
        <button type="button" class="btn sm" data-out>항목 빼기</button>` : ''}</div>
      <div class="scroll-x"><table class="t q-grid"><thead><tr><th></th>${cols.map(c => `<th class="${c.cost ? 'cost' : ''}" style="min-width:${width(c)}px">${editable ? `<button type="button" data-h="${c.key}" title="눌러서 이름 바꾸기">${esc(head(q, cur, c))}</button>` : esc(head(q, cur, c))}</th>`).join('')}${margins.map(([l]) => `<th class="cost">${l}</th>`).join('')}<th></th></tr></thead><tbody></tbody></table></div>
      <div class="card-b" style="flex-direction:row;align-items:center;flex-wrap:wrap;gap:12px">${editable ? '<button type="button" class="btn sm" data-row>+ 행 추가</button><span class="sub">엑셀에서 복사한 표를 칸에 붙여 넣으면 여러 행이 한 번에 들어갑니다. 머리글을 누르면 이름을 바꿀 수 있습니다.</span>' : ''}${hasCost && showCost ? '<span class="sub">회색 칸(원가·손익)은 직원만 보며 견적서에 나가지 않습니다.</span>' : ''}</div></section>
      ${vendors && showCost ? '<div data-vendor></div>' : ''}
      ${cur === 'storage' ? palletTable() : ''}
      <section class="card"><div class="card-h"><h2>운영 비고</h2><span class="sub">견적서의 ${esc(s.label)} 표 아래에 나갑니다. 한 줄에 하나씩</span></div>
        <div class="card-b"><textarea class="inp" data-remark rows="${Math.max(3, (q.remarks[cur] || []).length + 1)}" ${dis} aria-label="운영 비고">${esc((q.remarks[cur] || []).join('\n'))}</textarea>
        ${editable ? `<div class="q-remarks">${remarkPresets.map((t, x) => `<label><input type="checkbox" data-rp="${x}" ${(q.remarks[cur] || []).includes(t) ? 'checked' : ''}>${esc(t)}</label>`).join('')}</div>
        <div><button type="button" class="btn sm" data-remark-save>새 비고를 기준으로 저장</button></div>` : ''}</div></section>
      ${dl('q-ton', meta.tons)}${dl('q-haul', firmNames)}${dl('q-courier', [...new Set([...(meta.presets.parcel || []).map(p => p.courier), ...firmNames])].filter(Boolean))}`;

    if (vendors && showCost) vendors.draw(box.querySelector('[data-vendor]'), cur, editable ? row => { addRows([row]); toast('새 행의 원가 칸에 넣었습니다. 고객사 단가를 적어 주세요.'); } : null);
    if (editable && cur === 'transport') list.forEach(r => settleDest(meta, r));
    const tbody = box.querySelector('.q-grid tbody');
    const lists = { ton: 'q-ton', haul1: 'q-haul', haul2: 'q-haul', courier: 'q-courier' };
    const shown = (c, v) => empty(v) ? '' : c.type !== 'text' && n(v) != null ? Number(v).toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + (c.type === 'pct' ? '%' : '') : v;
    const markDest = (inp, r) => { const many = twins(meta, r.dest).length; inp.classList.toggle('bad', many > 0); inp.title = many ? `"${r.dest}" 센터가 ${many}곳입니다. 칸을 눌러 어느 센터인지 고르세요.` : r.dest || ''; };
    const drawRows = () => {
      tbody.innerHTML = list.map((r, y) => `<tr data-y="${y}"><td class="sub r">${y + 1}</td>${cols.map((c, x) => `<td class="${c.cost ? 'cost' : ''}"><input class="inp sm${c.type === 'text' ? '' : ' num'}" data-x="${x}" value="${esc(shown(c, r[c.key]))}" ${dis} aria-label="${esc(head(q, cur, c))}" ${lists[c.key] ? `list="${lists[c.key]}"${firms.includes(c.key) ? ` data-known="carrier" data-was="${esc(was.firms)}"` : ''}` : ''} ${c.type === 'num' || c.type === 'pct' ? 'inputmode="numeric"' : ''} title="${esc(shown(c, r[c.key]))}"></td>`).join('')}${margins.map(([, fn], m) => `<td class="r cost m" data-m="${m}">${pctText(fn(r))}</td>`).join('')}
        <td class="act">${editable ? `<button type="button" class="btn sm" data-dup="${y}" aria-label="${y + 1}번째 행 복사" title="행 복사">⧉</button> <button type="button" class="btn sm" data-rm="${y}" aria-label="${y + 1}번째 행 삭제" title="행 삭제">×</button>` : ''}</td></tr>`).join('');
      if (editable && cur === 'transport') {
        const x = cols.findIndex(c => c.key === 'dest');
        tbody.querySelectorAll(`[data-x="${x}"]`).forEach(inp => {
          const y = Number(inp.closest('tr').dataset.y);
          markDest(inp, list[y]);
          bindSuggest(inp, meta.centers, true, p => { list[y].address = centerAddress(p); refresh(y); markDest(inp, list[y]); }); // 고른 센터의 주소로
        });
      }
      const chip = page.querySelector(`[data-open="${cur}"] small`);
      if (chip) chip.textContent = `${list.length}행`;
    };
    const refresh = (y, skip) => {
      const tr = tbody.querySelector(`tr[data-y="${y}"]`);
      cols.forEach((c, x) => { if (c.key !== skip) tr.querySelector(`[data-x="${x}"]`).value = shown(c, list[y][c.key]); });
      margins.forEach(([, fn, text = pctText], m) => { const td = tr.querySelector(`[data-m="${m}"]`), v = fn(list[y]); td.textContent = text(v); td.classList.toggle('neg', v != null && v < 0); });
    };
    /** 칸 값 넣기 + 자동 칸 갱신. 숫자 칸의 쉼표·원은 뺌 */
    const put = (y, c, text) => {
      const before = { ...list[y] }, plain = String(text).trim().replace(/[,\s원%]/g, '');
      list[y][c.key] = c.type === 'text' ? String(text).trim() : c.type === 'any' && !/^\d+(\.\d+)?$/.test(plain) ? String(text).trim() : plain;
      applyAuto(rules[cur], before, list[y], c.key);
      touch();
    };
    drawRows();
    list.forEach((r, y) => refresh(y));
    if (hasCost) box.querySelector('[data-showcost]').onchange = e => { showCost = e.target.checked; drawSection(); };
    if (!editable) return;

    const at = e => { const i2 = e.target.closest('[data-x]'); return i2 && { inp: i2, y: Number(i2.closest('tr').dataset.y), x: Number(i2.dataset.x) }; };
    tbody.addEventListener('focusin', e => { const p = at(e); if (p && cols[p.x].type !== 'text' && n(list[p.y][cols[p.x].key]) != null) { const c = cols[p.x]; p.inp.value = c.type === 'pct' ? list[p.y][c.key] : comma(list[p.y][c.key]); p.inp.select(); } });
    tbody.addEventListener('input', e => { const p = at(e); if (p) { const c = cols[p.x]; if (c.type === 'num' || c.type === 'any') liveComma(p.inp); put(p.y, c, p.inp.value); refresh(p.y, c.key); } });
    tbody.addEventListener('focusout', e => {
      const p = at(e); if (!p || !list[p.y]) return;
      const c = cols[p.x], v = list[p.y][c.key];
      const bad = (c.type === 'num' || c.type === 'pct') && !empty(v) && !/^\d+(\.\d+)?$/.test(v);
      p.inp.classList.toggle('bad', bad);
      if (!bad) p.inp.value = shown(c, v);
      if (cur === 'transport' && c.key === 'dest') markDest(p.inp, list[p.y]);
    });
    tbody.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing || e.defaultPrevented) return; // 센터 목록에서 Enter 로 고른 것은 다음 행으로 넘기지 않음
      const p = at(e); if (!p) return;
      e.preventDefault();
      if (p.y === list.length - 1) { list.push({}); touch(); p.inp.blur(); drawRows(); list.forEach((r, y) => refresh(y)); }
      tbody.querySelector(`tr[data-y="${p.y + 1}"] [data-x="${p.x}"]`).focus();
    });
    tbody.addEventListener('paste', e => {
      const p = at(e), text = e.clipboardData.getData('text/plain').replace(/\r/g, '').replace(/\n+$/, '');
      if (!p || !/[\t\n]/.test(text)) return;
      e.preventDefault();
      const grid = text.split('\n').map(l => l.split('\t'));
      if (p.y + grid.length > 300) { toast('한 항목은 300행까지 적을 수 있습니다.', true); return; }
      grid.forEach((cells, dy) => {
        const y = p.y + dy;
        list[y] ||= {};
        cells.forEach((v, dx) => { const c = cols[p.x + dx]; if (c) put(y, c, v); });
      });
      drawSection();
    });
    tbody.addEventListener('click', e => {
      const rm = e.target.closest('[data-rm]'), dup = e.target.closest('[data-dup]');
      if (rm) { list.splice(Number(rm.dataset.rm), 1); if (!list.length) list.push({}); }
      else if (dup) { const { id, ...copy } = list[Number(dup.dataset.dup)]; list.splice(Number(dup.dataset.dup) + 1, 0, copy); }
      else return;
      touch(); drawRows(); list.forEach((r, y) => refresh(y));
    });
    box.querySelectorAll('[data-h]').forEach(b => b.onclick = () => rename(s, s.cols.find(c => c.key === b.dataset.h)));
    box.querySelector('[data-row]').onclick = () => { list.push({}); touch(); drawRows(); list.forEach((r, y) => refresh(y)); tbody.querySelector('tr:last-child [data-x="0"]').focus(); };
    box.querySelectorAll('[data-mv]').forEach(b => b.onclick = () => { const j = i + Number(b.dataset.mv); [q.sections[i], q.sections[j]] = [q.sections[j], q.sections[i]]; touch(); drawChips(); drawSection(); });
    box.querySelector('[data-out]').onclick = () => {
      if (list.some(filled) && !confirm(`${s.label} ${list.filter(filled).length}행을 견적에서 뺄까요?`)) return;
      q.sections.splice(i, 1); delete q.items[cur]; delete q.remarks[cur];
      cur = q.sections[Math.min(i, q.sections.length - 1)] || ''; touch(); drawChips(); drawSection();
    };
    box.querySelector('[data-fill]')?.addEventListener('click', () => {
      list.forEach(r => (rules[cur] || []).forEach(([k, fn]) => { if (empty(r[k]) && s.cols.find(c => c.key === k)?.cost) r[k] = fn(r) ?? ''; }));
      touch(); drawSection();
    });
    box.querySelector('[data-presets]')?.addEventListener('click', () => pick('기준 불러오기', meta.preset_kinds.find(k => k.key === cur).cols, presets, chosen => addRows(chosen.map(FROM_PRESET[cur]))));
    box.querySelector('[data-prev]').onclick = () => previous();
    box.querySelector('[data-rates]')?.addEventListener('click', rateSets);

    const ta = box.querySelector('[data-remark]');
    const readRemarks = () => { q.remarks[cur] = ta.value.split('\n').map(x => x.trim()).filter(Boolean); touch(); };
    ta.oninput = () => { readRemarks(); box.querySelectorAll('[data-rp]').forEach(c => { c.checked = q.remarks[cur].includes(remarkPresets[c.dataset.rp]); }); };
    box.querySelectorAll('[data-rp]').forEach(c => c.onchange = () => {
      const t = remarkPresets[c.dataset.rp], now = (q.remarks[cur] || []).filter(x => x !== t);
      if (c.checked) now.push(t);
      ta.value = now.join('\n'); readRemarks();
    });
    box.querySelector('[data-remark-save]').onclick = async () => {
      const fresh = (q.remarks[cur] || []).filter(t => !remarkPresets.includes(t));
      if (!fresh.length) { toast('기준에 없는 새 비고가 없습니다.', true); return; }
      try {
        for (const text of fresh) await api('/quotes/presets', { method: 'POST', body: { kind: 'remark', section: cur, text } });
        meta.presets = (await api('/quotes/meta')).presets; toast(`${fresh.length}행을 기준에 저장했습니다.`); drawSection();
      } catch (e) { fail(e); }
    };
  }
  /** 머리글 이름 바꾸기 (12-22 사용자): 이 견적만, 또는 앞으로 만드는 견적에도 */
  function rename(s, c) {
    const m = modal('머리글 이름 바꾸기', `<form data-f style="display:flex;flex-direction:column;gap:14px">
      <label class="field">${esc(s.label)} · 원래 이름 "${esc(c.label)}"<input class="inp" name="label" maxlength="30" value="${esc(head(q, s.key, c))}"></label>
      <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" name="keep">앞으로 만드는 견적에도 이 이름 쓰기</label>
      <span class="sub">${c.cost ? '직원만 보는 칸이라 견적서에는 나가지 않습니다.' : '견적서에도 바뀐 이름으로 나갑니다.'} 이미 만든 다른 견적은 바뀌지 않습니다.</span></form>`,
    { footer: '<button type="button" class="btn" data-reset style="margin-right:auto">원래 이름으로</button><button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>바꾸기</button>' });
    const f = m.el.querySelector('[data-f]');
    f.elements.label.select();
    const apply = async text => {
      const label = text.trim() || c.label;
      try {
        if (f.elements.keep.checked) meta.headers = (await api('/quotes/headers', { method: 'PUT', body: { section: s.key, key: c.key, label } })).headers;
      } catch (e) { fail(e); return; }
      (q.labels[s.key] ||= {})[c.key] = label;
      touch(); m.close(); drawSection();
    };
    f.onsubmit = e => { e.preventDefault(); apply(f.elements.label.value); };
    m.el.querySelector('[data-ok]').onclick = () => apply(f.elements.label.value);
    m.el.querySelector('[data-reset]').onclick = () => apply('');
  }
  const filled = r => Object.entries(r).some(([k, v]) => k !== 'id' && !empty(v));

  /** 고른 줄을 지금 항목에 더함 (빈 줄은 정리). 자동 칸도 계산 */
  function addRows(add) {
    const list = rows(cur).filter(filled);
    for (const r of add) {
      const row = Object.fromEntries(Object.entries(r).filter(([k, v]) => k !== 'id' && !empty(v)));
      applyAuto(rules[cur], {}, row);
      list.push(row);
    }
    q.items[cur] = list.length ? list : [{}];
    touch(); drawChips(); drawSection();
  }

  /** 여러 줄 고르는 창 */
  function pick(title, cols, list, done) {
    const fmt = (c, v) => empty(v) ? '' : c.type === 'pct' ? `${v}%` : c.type !== 'text' && n(v) != null ? won(v) : esc(v);
    const m = modal(title, `<div class="scroll-x"><table class="t"><thead><tr><th><input type="checkbox" data-all checked aria-label="모두 선택"></th>${cols.map(c => `<th class="${c.type === 'text' ? '' : 'r'}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>
      ${list.map((r, i) => `<tr><td><input type="checkbox" data-i="${i}" checked aria-label="${i + 1}번째 행"></td>${cols.map(c => `<td class="${c.type === 'text' ? '' : 'r'}">${fmt(c, r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`,
    { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>넣기</button>' });
    m.el.querySelector('[data-all]').onchange = e => m.el.querySelectorAll('[data-i]').forEach(c => { c.checked = e.target.checked; });
    m.el.querySelector('[data-ok]').onclick = () => { done([...m.el.querySelectorAll('[data-i]')].filter(c => c.checked).map(c => list[c.dataset.i])); m.close(); };
  }

  /** 이전 견적의 같은 항목 불러오기: 같은 고객사 먼저 */
  async function previous() {
    try {
      const { items } = await api('/quotes', { query: { section: cur } });
      const list = items.filter(x => x.id !== q.id).sort((a, b) => (b.customer_name === q.customer_name) - (a.customer_name === q.customer_name));
      if (!list.length) { toast(`${sec(cur).label}가 들어간 다른 견적이 없습니다.`, true); return; }
      const m = modal(`이전 견적의 ${sec(cur).label} 불러오기`, `<div class="scroll-x"><table class="t"><thead><tr><th>고객사</th><th>제목</th><th>차수</th><th>견적일</th><th></th></tr></thead><tbody>${list.slice(0, 50).map(x => `<tr><td><b>${esc(x.customer_name)}</b>${x.customer_name === q.customer_name ? ' <span class="tag">같은 고객사</span>' : ''}</td><td class="wrap">${esc(x.title)}</td><td>${x.revision}차</td><td>${esc(x.quote_date)}</td><td><button type="button" class="btn sm" data-p="${x.id}">불러오기</button></td></tr>`).join('')}</tbody></table></div><p class="sub">지금 적힌 행 아래에 더해집니다. 운영 비고도 함께 들어옵니다.</p>`, { wide: true });
      m.el.querySelectorAll('[data-p]').forEach(b => b.onclick = async () => {
        try {
          const old = await api(`/quotes/${b.dataset.p}`);
          q.remarks[cur] = [...new Set([...(q.remarks[cur] || []), ...(old.remarks[cur] || [])])];
          addRows(old.items[cur] || []); m.close();
        } catch (e) { fail(e); }
      });
    } catch (e) { fail(e); }
  }

  /** 수송 단가 묶음 → 톤수마다 한 줄. 이 고객사·공통 단가는 고객사 단가, 다른 고객사 단가면 목표단가만 씀 */
  function rateSets() {
    const m = modal('수송 단가에서 불러오기', `<form class="filters" data-f><label class="field">상차지<input class="inp" name="from" placeholder="센터명 또는 지역"></label><label class="field">하차지<input class="inp" name="to" placeholder="센터명 또는 지역"></label><button class="btn primary">조회</button></form>
      <div class="scroll-x" data-r style="margin-top:14px"><div class="empty">상차지나 하차지를 적고 조회하세요.</div></div>`, { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>넣기</button>' });
    const f = m.el.querySelector('[data-f]'), box = m.el.querySelector('[data-r]');
    let found = [];
    const place = (s, side) => [s[side === 'o' ? 'origin' : 'destination'], [s[(side === 'o' ? 'origin' : 'dest') + '_sido'], s[(side === 'o' ? 'origin' : 'dest') + '_sigungu'], s[(side === 'o' ? 'origin' : 'dest') + '_dong']].filter(Boolean).join(' ')];
    const mine = s => !s.customer_name || s.customer_name === q.customer_name;
    f.onsubmit = async e => {
      e.preventDefault();
      const from = f.from.value.trim(), to = f.to.value.trim();
      if (!from && !to) { toast('상차지나 하차지를 적어 주세요.', true); return; }
      try {
        found = (await api('/transport/rate-sets', { query: { from, to } })).items.sort((a, b) => mine(b) - mine(a)).slice(0, 100);
        box.innerHTML = found.length ? `<table class="t"><thead><tr><th></th><th>고객사</th><th>상차지</th><th>하차지</th><th>톤수별 견적 단가</th></tr></thead><tbody>${found.map((s, i) => `<tr><td><input type="checkbox" data-i="${i}" aria-label="선택"></td><td>${esc(s.customer_name || '공통')}${mine(s) ? '' : '<br><span class="sub o">목표단가 적용</span>'}</td>
          ${['o', 'd'].map(side => { const [a, b] = place(s, side); return `<td><div class="stack"><b>${esc(a || b)}</b>${a && b ? `<span class="sub">${esc(b)}</span>` : ''}</div></td>`; }).join('')}
          <td class="wrap">${s.tons.map(t => `${esc(t.vehicle_type)} ${won(price(s, t))}`).join(' · ')}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">맞는 수송 단가가 없습니다.</div>';
      } catch (err) { fail(err); }
    };
    const price = (s, t) => mine(s) ? t.sale ?? t.target ?? null : t.target ?? null;
    m.el.querySelector('[data-ok]').onclick = () => {
      const chosen = [...m.el.querySelectorAll('[data-i]')].filter(c => c.checked).map(c => found[c.dataset.i]);
      if (!chosen.length) { toast('불러올 구간을 고르세요.', true); return; }
      const order = t => { const i = meta.tons.indexOf(t.vehicle_type); return i < 0 ? 99 : i; };
      const add = [];
      for (const s of chosen) {
        const [name, region] = place(s, 'd'), c = meta.centers.find(x => Number(x.id) === Number(s.dest_center_id));
        for (const t of [...s.tons].sort((a, b) => order(a) - order(b))) {
          const hauls = cost ? (s.haul_carriers || []).filter(h => t.subs?.[h.id] != null).slice(0, 2) : [];
          add.push({ dest: c?.name || name || region, address: c ? centerAddress(c) : region, ton: t.vehicle_type, trip: '1회전', price: price(s, t),
            haul1: hauls[0]?.name, haul1_price: hauls[0] && t.subs[hauls[0].id], haul2: hauls[1]?.name, haul2_price: hauls[1] && t.subs[hauls[1].id] });
        }
        const [oName, oRegion] = place(s, 'o'), line = `- 출발지 : ${[oName, oRegion].filter(Boolean).join(' / ')}`;
        q.remarks.transport = [...new Set([...(q.remarks.transport || []), line])];
      }
      addRows(add); m.close();
      if (chosen.some(s => s.tons.some(t => price(s, t) == null))) toast('단가가 없는 톤수는 빈칸으로 넣었습니다.', true);
    };
  }

  /** 보관비 참고: 팔레트 → 평수(동선 1.3배) → 보관료 (직원만) */
  function palletTable() {
    const list = meta.presets.pallet || [];
    if (!list.length) return '';
    const last = [...rows('storage')].reverse().find(r => n(r.price))?.price;
    const cell = v => empty(v) ? '' : Number(v).toLocaleString('ko-KR', { maximumFractionDigits: 3 });
    return `<details class="card"><summary style="padding:14px 20px;cursor:pointer;font-weight:600">팔레트 환산표 (직원 참고, 견적서에 안 나감)</summary><div class="scroll-x"><table class="t"><thead><tr><th>팔레트</th><th>사이즈</th><th class="r">평수</th><th class="r">동선 반영 (×1.3)</th><th class="r">보관료 환산</th>${cost ? '<th class="r">임대료</th><th class="r">출고비</th><th class="r">입출고비</th>' : ''}</tr></thead><tbody>
      ${list.map(p => `<tr><td><b>${esc(p.name)}</b></td><td>${esc(p.size)}</td><td class="r">${cell(p.pyeong)}</td><td class="r">${empty(p.pyeong) ? '' : cell(tidy(p.pyeong * 1.3))}</td><td class="r">${last && !empty(p.pyeong) ? won(mul(p.pyeong * 1.3, last)) : '—'}</td>${cost ? `<td class="r">${cell(p.rent)}</td><td class="r">${cell(p.out)}</td><td class="r">${cell(p.inout)}</td>` : ''}</tr>`).join('')}</tbody></table></div>
      <p class="sub" style="padding:0 20px">보관료 환산 = 동선 반영 평수 × 위 표에 마지막으로 적은 단가${last ? ` (${won(last)}원)` : ''}. 단가를 바꾸면 항목을 다시 열 때 반영됩니다.</p></details>`;
  }

  async function save() {
    if (busy) return;
    if (q.sections.includes('transport')) {
      rows('transport').forEach(r => settleDest(meta, r));
      const y = rows('transport').findIndex(r => twins(meta, r.dest).length && !(r.id && was.dests.get(r.id) === r.dest)); // 전에 이름만 저장된 줄은 막지 않음
      if (y >= 0) {
        const { dest } = rows('transport')[y];
        cur = 'transport'; view = 'edit'; draw();
        toast(`운송비 ${y + 1}번째 행: "${dest}" 센터가 여러 곳입니다. 어느 센터인지 골라 주세요.`, true);
        page.querySelector(`.q-grid tr[data-y="${y}"] .bad`)?.focus();
        return;
      }
    }
    busy = true;
    try {
      const body = { ...q, customer_partner_id: partner(q.customer_name)?.id, contract_partner_id: partner(q.contract_name)?.id };
      const r = await api(isNew ? '/quotes' : `/quotes/${q.id}`, { method: isNew ? 'POST' : 'PUT', body });
      dirty = false;
      toast(isNew ? '견적을 등록했습니다.' : '저장했습니다.');
      if (isNew) location.hash = `#/quotes/${r.id}`; else await reload();
    } catch (e) { toast(Object.values(e.fields || {}).join(' ') || e.message, true); } finally { busy = false; }
  }

  const fileBase = () => `${official(meta, q.customer_name) || '견적서'}_${String(q.quote_date).replace(/-/g, '')}_견적서`.replace(/[\\/:*?"<>|]/g, ' ');
  async function busyBtn(b, fn) {
    if (b.disabled) return;
    b.disabled = true;
    try { await fn(); } catch (e) { fail(e); } finally { b.disabled = false; }
  }
  /** 견적서 미리보기 그대로 PDF 파일로 내려받기 (A4) */
  async function savePdf() { download(await pdfBlob(), `${fileBase()}.pdf`); }
  /** 견적서 미리보기 그대로 A4 PDF 만들기 */
  async function pdfBlob() {
    const doc = page.querySelector('.quote-doc');
    if (!doc) throw new Error('견적서 미리보기에서 눌러 주세요.');
    const html2pdf = await loadHtml2pdf();
    doc.classList.add('pdf-out');
    try {
      return await html2pdf().set({
        margin: [10, 10, 12, 10], image: { type: 'jpeg', quality: 0.96 },
        html2canvas: { scale: 2, backgroundColor: '#ffffff', useCORS: true },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
        pagebreak: { mode: ['css', 'legacy'], avoid: ['tr', '.qd-block h3', '.quote-doc dl'] },
      }).from(doc).outputPdf('blob');
    } finally { doc.classList.remove('pdf-out'); }
  }
  /** 견적서 양식 그대로 엑셀(.xlsx) 내려받기. 원가 칸은 넣지 않음 */
  const xlsxBlob = () => { const { rows, merges, widths, heights } = sheetRows(q, meta); return makeStyledXlsx(rows, { sheet: '견적서', widths, merges, heights }); };
  function saveXlsx() { download(xlsxBlob(), `${fileBase()}.xlsx`); }
  function print() {
    const old = document.title;
    document.title = fileBase(); // PDF 파일 이름
    document.body.classList.add('print-quote');
    window.addEventListener('afterprint', () => { document.title = old; document.body.classList.remove('print-quote'); }, { once: true });
    window.print();
  }
  /** 메일 쓰기 (사용자 12-22): 첨부를 PDF·엑셀 중 고르면, 받는 사람·제목·본문·첨부가 들어간 메일 파일(.eml)을 내려받음.
   *  아웃룩(PC)에서 열면 보내기 전 새 메일로 열림(X-Unsent). */
  function mail() {
    const m = modal('메일 쓰기', `<p style="margin:0 0 12px">견적서를 어떤 파일로 첨부할까요?</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="btn primary" data-k="pdf">PDF</button><button type="button" class="btn primary" data-k="xlsx">엑셀</button><button type="button" class="btn" data-k="both">PDF + 엑셀</button></div>
      <p class="sub" style="margin:14px 0 0;font-size:12.5px">고르면 메일 파일이 내려받아집니다. 내려받은 파일을 열면 아웃룩에 받는 사람·제목·본문·첨부가 들어간 새 메일이 열리고, [보내기]만 누르면 됩니다.<br>처음 한 번, 브라우저 다운로드 목록에서 이 파일의 [⋯] → "이 유형의 파일 항상 열기"를 고르면 다음부터 아웃룩이 바로 열립니다.</p>
      <div style="margin-top:14px">${signatureField}</div>`,
    { wide: true, footer: '<button type="button" class="btn" data-close>취소</button>' });
    const signed = bindSignature(m.el);
    m.el.querySelectorAll('[data-k]').forEach(b => b.onclick = async () => {
      if (b.disabled) return;
      m.el.querySelectorAll('[data-k]').forEach(x => { x.disabled = true; });
      b.textContent = '만드는 중…';
      try {
        const k = b.dataset.k, files = [];
        if (k !== 'xlsx') files.push({ name: `${fileBase()}.pdf`, type: 'application/pdf', blob: await pdfBlob() });
        if (k !== 'pdf') files.push({ name: `${fileBase()}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', blob: xlsxBlob() });
        const subject = `${official(meta, q.customer_name)} ${q.title} 송부 件`.replace(/\s+/g, " ");
        const text = `안녕하세요 ${state.user.name}입니다.\n\n요청하신 내용을 기반으로 견적서를 첨부와 같이 송부드립니다.\n검토 부탁드리며 문의 사항이 있으시면 편하게 회신 부탁드립니다.\n\n감사합니다.`;
        download(await eml({ to: q.emails || [], subject, ...await signed(text), files }), `${fileBase()}_메일.eml`);
        m.close();
        toast('메일 파일을 내려받았습니다. 열면 아웃룩에 첨부된 새 메일이 열립니다.');
      } catch (e) { fail(e); m.el.querySelectorAll('[data-k]').forEach(x => { x.disabled = false; }); b.textContent = { pdf: 'PDF', xlsx: '엑셀', both: 'PDF + 엑셀' }[b.dataset.k]; }
    });
  }
  draw();
}

/** 견적서 양식 (엑셀 "견적서" 시트). print 칸만 쓰므로 원가는 들어가지 않음 */
/**
 * 견적서 표 배치 (미리보기·PDF·엑셀 같은 규칙, print 칸만이라 원가 없음)
 * 비고 열은 표마다 칸 수를 맞추려고 둠: 내용이 있거나, 다른 표보다 칸이 적으면 맨 끝에 두고 남는 칸을 채움. 둘 다 아니면 뺌
 */
function layout(q, meta) {
  // 견적서에는 센터를 구분하려고 붙인 "(운영사)" 를 빼고 센터명만. 어느 곳인지는 세부주소로 나감
  const outName = v => meta.centers?.find(c => c.name === v)?.base || v;
  const blocks = q.sections.map(k => {
    const s = meta.sections.find(x => x.key === k), list = (q.items[k] || []).filter(r => s.cols.some(c => c.print && !empty(r[c.key]))).map(r => k === 'transport' ? { ...r, dest: outName(r.dest) } : r);
    const base = s.cols.filter(c => c.print && c.key !== 'note' && list.some(r => !empty(r[c.key])));
    const note = s.cols.find(c => c.print && c.key === 'note');
    return { k, s, list, remarks: q.remarks[k] || [], base, note, noteUsed: !!note && list.some(r => !empty(r.note)) };
  }).filter(b => b.list.length || b.remarks.length);
  const W = Math.max(6, ...blocks.map(b => b.base.length + (b.noteUsed ? 1 : 0)));
  blocks.forEach(b => { b.cols = b.note && b.list.length && (b.noteUsed || b.base.length < W) ? [...b.base, b.note] : b.base; });
  return { blocks, W };
}

/** 견적서·메일·파일 이름에는 약칭 대신 상호명 (12-23 사용자: 약칭은 내부에서만). 거래처가 아니면 적은 그대로 */
const official = (meta, name) => meta.full_names?.[name] || name;

/** 견적서 양식 (엑셀 "견적서" 시트) */
export function sheet(q, meta) {
  const cell = (c, v) => empty(v) ? '' : c.type === 'pct' ? `${v}%` : c.type !== 'text' && n(v) != null ? won(v) : esc(v);
  const { blocks } = layout(q, meta);
  const html = blocks.map(({ k, s, list, remarks, cols }, x) => `<section class="qd-block"><h3><span>${x + 1}. ${esc(s.label)}</span><small>VAT 별도 (단위 : 원)</small></h3>
      ${list.length ? `<table><thead><tr>${cols.map(c => `<th>${esc(head(q, k, c))}</th>`).join('')}</tr></thead><tbody>${list.map(r => `<tr>${cols.map(c => `<td class="${c.type === 'text' ? '' : 'r'}">${cell(c, r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table>` : ''}
      ${remarks.length ? `<ul>${remarks.map(t => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}</section>`).join('');
  return `<article class="quote-doc"><h1>견 적 서</h1>
    <dl><dt>발 신</dt><dd>${esc(official(meta, q.sender_name || q.contract_name))}</dd><dt>주 소</dt><dd>${esc(q.sender_address)}</dd><dt>수 신</dt><dd>${esc(official(meta, q.customer_name))}</dd><dt>제 목</dt><dd><b>${esc(q.title)}</b></dd><dt>견적일</dt><dd>${esc(q.quote_date)}${q.quote_no ? ` <small>(견적번호 ${esc(q.quote_no)})</small>` : ''}</dd></dl>
    <ol><li>귀사의 일익 번창하심을 기원합니다.</li><li>귀사의 제품에 대한 견적서를 첨부하오니 검토 부탁드립니다.</li></ol>
    ${html || '<p class="empty">적힌 단가가 없습니다.</p>'}</article>`;
}

/** 회계 표시: 숫자면 천 단위 쉼표(1,250,000), 숫자가 아니면 그대로 */
export function comma(v) {
  if (v == null || v === '') return '';
  const m = String(v).replace(/,/g, '').match(/^(-?)(\d+)(\.\d*)?$/);
  return m ? m[1] + m[2].replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (m[3] || '') : String(v);
}
/** 입력 중인 칸에 쉼표를 붙이고 커서는 같은 숫자 뒤에 둠 */
export function liveComma(inp) {
  const v = inp.value, next = comma(v);
  if (next === v) return;
  const before = v.slice(0, inp.selectionStart ?? v.length).replace(/,/g, '').length;
  inp.value = next;
  let i = 0, n = 0;
  while (i < next.length && n < before) { if (next[i] !== ',') n++; i++; }
  inp.setSelectionRange(i, i);
}

/** PDF 만들기 도구는 처음 누를 때만 불러옴 (약 0.9MB) */
let h2p;
export function loadHtml2pdf() {
  if (window.html2pdf) return Promise.resolve(window.html2pdf);
  return h2p ||= new Promise((ok, no) => {
    const sc = document.createElement('script');
    sc.src = 'assets/vendor/html2pdf.bundle.min.js?v=0.14.0';
    sc.onload = () => window.html2pdf ? ok(window.html2pdf) : no(new Error('PDF 도구를 불러오지 못했습니다.'));
    sc.onerror = () => { h2p = null; no(new Error('PDF 도구를 불러오지 못했습니다. 새로고침 후 다시 눌러 주세요.')); };
    document.head.appendChild(sc);
  });
}

/**
 * 견적서 엑셀 칸 배치 (사용자 12-22): A열은 여백(너비 5), 내용은 B열부터. 열 너비 B·C 20, D부터 15.
 * 줄 높이: 머리(3~7행) 20, 8행 5, 그 아래 모두 20(여러 줄 비고는 더 높게). 운영 비고 줄은 테두리 없는 글.
 */
export function sheetRows(q, meta) {
  const { blocks, W } = layout(q, meta);
  const L = i => { let t = ''; i += 2; while (i) { const m = (i - 1) % 26; t = String.fromCharCode(65 + m) + t; i = Math.floor((i - 1) / 26); } return t; }; // 0번 칸 = B열
  const rows = [], merges = [], heights = {};
  const span = (r, a, b) => { if (b > a) merges.push(`${L(a)}${r}:${L(b)}${r}`); };
  const pad = (arr, style = 'text') => { while (arr.length < W) arr.push({ v: '', s: style }); return arr; };
  const push = (r, h = 20) => { rows.push(r); heights[rows.length] = h; return rows.length; };
  span(push(pad([{ v: '견 적 서', s: 'title' }], 'title'), 36), 0, W - 1);
  rows.push([]);
  for (const [label, v] of [['발 신', official(meta, q.sender_name || q.contract_name)], ['주 소', q.sender_address], ['수 신', official(meta, q.customer_name)], ['제 목', q.title], ['견적일', `${q.quote_date || ''}${q.quote_no ? `  (견적번호 ${q.quote_no})` : ''}`]]) {
    span(push([{ v: label, s: 'bold' }, { v: v || '', s: label === '제 목' ? 'bold' : 'text' }]), 1, W - 1);
  }
  push([], 5);
  for (const t of ['1. 귀사의 일익 번창하심을 기원합니다.', '2. 귀사의 제품에 대한 견적서를 첨부하오니 검토 부탁드립니다.']) span(push([t]), 0, W - 1);
  const wide = v => [...String(v ?? '')].reduce((a, ch) => a + (/[\u1100-\uFFDC]/.test(ch) ? 2 : 1), 0);
  const widths = Array.from({ length: W }, (_, i) => i < 2 ? 20 : 15);
  const total = widths.reduce((a, w) => a + w, 0) - 2;
  blocks.forEach((b, x) => {
    push([]);
    const hr = [{ v: `${x + 1}. ${b.s.label}`, s: 'section' }]; while (hr.length < W - 2) hr.push(''); hr.push({ v: 'VAT 별도 (단위 : 원)', s: 'muted' }, { v: '', s: 'muted' });
    const r = push(hr); span(r, 0, W - 3); span(r, W - 2, W - 1); // VAT 안내는 오른쪽 두 칸을 합쳐 한 줄로
    if (b.list.length) {
      const last = b.cols.length - 1;
      const line = (cells, style) => { const c = cells.slice(); while (c.length < W) c.push({ v: '', s: style }); span(push(c), last, W - 1); }; // 마지막 칸(보통 비고)이 남는 칸을 채움
      line(b.cols.map(c => ({ v: head(q, b.k, c), s: 'head' })), 'head');
      for (const r of b.list) line(b.cols.map(c => {
        const v = r[c.key];
        if (empty(v)) return { v: '', s: 'cell' };
        if (c.type !== 'text' && n(v) != null) return { v: Number(v), s: c.type === 'pct' ? 'pct' : 'num' };
        return { v: String(v), s: 'cell' };
      }), 'cell');
    }
    for (const t of b.remarks) { // 운영 비고: 테두리 없는 글, 길거나 여러 줄이면 줄바꿈하고 높이를 늘림
      const lines = String(t).split('\n').reduce((a, l) => a + Math.max(1, Math.ceil(wide(l) / total)), 0);
      span(push([{ v: t, s: 'text' }], Math.max(20, lines * 15 + 5)), 0, W - 1);
    }
  });
  if (!blocks.length) push(['적힌 단가가 없습니다.']);
  return { rows: rows.map(r => [null, ...r]), merges, widths: [5, ...widths], heights };
}

/** 메일 본문: 맑은 고딕 9pt (12-22 사용자). 글자만 보내면 글꼴을 정할 수 없어 HTML 로 만듦. 아웃룩이 바깥 글꼴을 잇지 않으므로 줄마다 적음 */
export function mailHtml(text, sign = '') {
  const font = "font-family:'맑은 고딕','Malgun Gothic',sans-serif;font-size:9.0pt";
  return `<html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"><style>body, p.MsoNormal, td, th { ${font}; } p.MsoNormal { margin: 0; }</style></head><body lang="KO" style="${font}">`
    + text.split(/\r?\n/).map(l => `<p class="MsoNormal" style="margin:0;${font}"><span style="${font}">${l.trim() ? esc(l) : '&nbsp;'}</span></p>`).join('\r\n') + sign + '</body></html>';
}

/** sign: 로고가 든 서명 { html, images } (signature.js). 로고는 본문과 한 묶음(multipart/related)으로 넣어 첨부 목록에 나오지 않게 함.
 *  보내기 전 메일(.eml, MIME). X-Unsent: 1 이면 아웃룩이 새 메일 작성 창으로 엶 */
export async function eml({ to, subject, text, sign, files }) {
  const b64 = async blob => { const u8 = new Uint8Array(await blob.arrayBuffer()); let bin = ''; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(bin).replace(/.{76}/g, '$&\r\n'); };
  const utf8b64 = t => btoa(String.fromCharCode(...new TextEncoder().encode(t)));
  const word = t => `=?UTF-8?B?${utf8b64(t)}?=`; // 한글 머리글(RFC 2047)
  const bd = `----=_BP_${Date.now().toString(36)}`;
  const rel = `${bd}_rel`, images = sign?.images || [];
  const body = ['Content-Type: text/html; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', await b64(new Blob([mailHtml(text, sign?.html)])), ''];
  const head = [
    'MIME-Version: 1.0', 'X-Unsent: 1', `To: ${to.filter(e => /^[^\s@<>,;:"()\[\]\\]+@[^\s@<>,;:"()\[\]\\]+$/.test(e)).join(', ')}`, `Subject: ${word(subject)}`,
    `Content-Type: multipart/mixed; boundary="${bd}"`, '',
    `--${bd}`, ...(images.length ? [`Content-Type: multipart/related; type="text/html"; boundary="${rel}"`, '', `--${rel}`, ...body] : body),
  ];
  for (const i of images) head.push(`--${rel}`, `Content-Type: image/png; name="${i.name}"`, 'Content-Transfer-Encoding: base64', `Content-ID: <${i.cid}>`, `Content-Disposition: inline; filename="${i.name}"`, '', await b64(i.blob), '');
  if (images.length) head.push(`--${rel}--`, '');
  for (const f of files) {
    const enc = encodeURIComponent(f.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    head.push(`--${bd}`, `Content-Type: ${f.type}; name="${word(f.name)}"`, 'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${word(f.name)}"; filename*=UTF-8''${enc}`, '', await b64(f.blob), '');
  }
  head.push(`--${bd}--`, '');
  return new Blob([head.join('\r\n')], { type: 'message/rfc822' });
}
