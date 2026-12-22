// 정산관리 > 협력사 정산 (12-22 사용자, 엑셀 "정산관리·정산검증" 시트 참조)
// 협력사가 보낸 정산본 올리기 → 계약 하불 단가와 줄마다 비교 → 오차 처리 → 확정. 금액이 모두 하불 단가라 contract.cost 권한도 필요
import { api, can, esc, fail, icon, modal, nameOptions, pad, toast, won } from '../core.js';
import { colName, makeStyledXlsx, readBook } from '../xlsx.js';
import * as I from '../settle-import.js';

const ISSUES = {
  diff: ['금액 다름', '계약 단가로 계산한 금액과 정산본 금액이 다릅니다'],
  dup: ['중복 청구', '같은 주문번호·품목이 이미 정산본에 있습니다'],
  item: ['단가 연결 필요', '정산본의 품목이 계약의 어느 단가인지 이어 주세요'],
  price: ['하불 단가 없음', '계약에 이 협력사의 단가가 비어 있습니다'],
  rate: ['청구율 연결 필요', '주문유형·상태에 맞는 청구율을 이어 주세요'],
  region: ['권역 확인', '주소가 없어 권역을 정하지 못했습니다'],
  extra: ['추가비 확인', '계약의 양중비외 실비에 같은 금액이 없습니다'],
  math: ['정산본 계산 오류', '정산본 안에서 단가 × 수량 × 청구율이 금액과 다릅니다'],
  contract: ['계약 없음', '이 고객사와 이 협력사가 함께 들어 있는 계약이 없습니다'],
  chain: ['계약 구조 확인', '계약 구조에 이 협력사가 없습니다'],
  etc: ['기타 항목', '비교할 계약 단가가 없는 항목입니다'],
};
const RESOLVE = { claim: '청구대로', contract: '계약 단가로', exclude: '제외' };
const REGIONS = { metro: '수도권', local: '지방권', jeju: '제주권' };
const PAGE = 200;
const thisMonth = () => { const x = new Date(); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; };
const lastMonth = () => { const x = new Date(); x.setDate(0); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; };
const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const pct = v => v == null ? '' : `${+(v * 100).toFixed(1)}%`;
const errText = e => Object.values(e.fields || {}).join(' ') || e.message;
const statusPill = s => s.status === 'confirmed' ? '<span class="pill green">확정</span>' : s.summary.pending ? `<span class="pill orange">확인할 줄 ${s.summary.pending}</span>` : '<span class="pill navy">확정 대기</span>';
let ym = '';

export async function render(page, actions, rest) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">협력사 정산을 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  if (rest[0] === 'new' && can('settle.edit')) return upload(page, actions);
  if (Number(rest[0])) return detail(page, actions, Number(rest[0]));
  return list(page, actions);
}

/* ---------- 목록 ---------- */
async function list(page, actions) {
  ym ||= lastMonth();
  let r = await api('/partner-settlements', { query: { ym } });
  const months = [...new Set([ym, thisMonth(), lastMonth(), ...r.months])].sort().reverse();
  actions.innerHTML = `<select class="inp" data-ym aria-label="정산월" style="width:auto">${months.map(m => `<option value="${m}"${m === ym ? ' selected' : ''}>${ymText(m)}</option>`).join('')}</select>
    ${can('settle.edit') ? `<a class="btn primary" href="#/partner-settlements/new" style="text-decoration:none;color:#fff">${icon.plus}정산본 올리기</a>` : ''}`;
  actions.querySelector('[data-ym]').onchange = async e => { ym = e.target.value; try { r = await api('/partner-settlements', { query: { ym } }); draw(); } catch (err) { fail(err); } };
  function draw() {
    const sum = f => r.items.reduce((a, s) => a + f(s.summary), 0), open = r.items.filter(s => s.status !== 'confirmed').length;
    page.innerHTML = r.items.length ? `<section class="kpis" aria-label="정산 요약">
        <div class="kpi"><span class="l">협력사 청구</span><span class="v">${won(sum(s => s.claim_total.supply))}<small> 원</small></span><span class="sub">공급가 · 정산본 ${r.items.length}건</span></div>
        <div class="kpi"><span class="l">계약과 다른 금액</span><span class="v">${won(Math.round(sum(s => s.diff)))}<small> 원</small></span><span class="sub">${sum(s => s.diff_rows)}줄 · 더 청구하면 +, 덜 청구하면 −</span></div>
        <div class="kpi${open ? ' warn' : ''}"><span class="l">확정 전</span><span class="v">${open}<small> 건</small></span><span class="sub">확인할 줄 ${sum(s => s.pending)}줄</span></div>
        <div class="kpi dark"><span class="l">확정 지급액</span><span class="v">${won(r.items.filter(s => s.status === 'confirmed').reduce((a, s) => a + s.summary.settled_total.total, 0))}<small> 원</small></span><span class="sub">부가세 포함</span></div>
      </section>
      <section class="card"><div class="scroll-x"><table class="t"><thead><tr><th>협력사</th><th>고객사</th><th class="r">줄</th><th class="r">청구 공급가</th><th class="r">계약과 차이</th><th class="r">정산 공급가</th><th>상태</th><th>올린 직원</th></tr></thead><tbody>
      ${r.items.map(s => `<tr class="click" data-id="${s.id}" tabindex="0"><td><span class="stack"><b>${esc(s.partner_name)}</b><span class="sub">${esc(s.file_name || '')}</span></span></td><td class="wrap" style="min-width:140px">${esc(s.customer_list)}</td><td class="r">${won(s.summary.rows)}</td><td class="r">${won(s.summary.claim_total.supply)}</td>
        <td class="r">${diffText(s.summary.diff, s.summary.diff_rows)}</td><td class="r"><b>${won(s.summary.settled_total.supply)}</b></td><td>${statusPill(s)}</td><td><span class="stack"><span>${esc(s.created_name || '')}</span><span class="sub">${esc(s.created_at.slice(0, 10))}</span></span></td></tr>`).join('')}</tbody></table></div></section>`
      : `<section class="card"><div class="empty">${ymText(r.ym)}에 올린 협력사 정산본이 없습니다.${can('settle.edit') ? ' 위 [정산본 올리기]를 눌러 시작하세요.' : ''}</div></section>`;
    page.querySelectorAll('[data-id]').forEach(tr => {
      tr.onclick = () => { location.hash = `#/partner-settlements/${tr.dataset.id}`; };
      tr.onkeydown = e => { if (e.key === 'Enter') tr.onclick(); };
    });
  }
  draw();
}
const diffText = (v, rows) => rows ? `<b style="color:var(--orange)">${v > 0 ? '+' : ''}${won(Math.round(v))}</b>` : '<span class="sub">없음</span>';

/* ---------- 정산본 올리기 ---------- */
async function upload(page, actions) {
  const S = await api('/partner-settlements/setup');
  const st = { ym: lastMonth(), partner: '', customer: '', file: null, book: null, sheets: [], format: null, name: '', map: { ...S.customer_maps }, busy: false };
  actions.innerHTML = '<a class="btn" href="#/partner-settlements" style="text-decoration:none">목록</a>';
  page.innerHTML = `<section class="card"><div class="card-h"><h2>1. 정산본 고르기</h2></div><div class="card-b"><div class="grid">
      <label class="field">협력사가 보낸 엑셀 파일<input class="inp" type="file" data-file accept=".xlsx,.csv" style="padding:7px"></label>
      <label class="field">정산월<input class="inp" type="month" data-ym value="${st.ym}"></label>
      <label class="field">협력사<select class="inp" data-partner>${nameOptions(S.partners, '', '선택')}</select></label>
      <label class="field">고객사<select class="inp" data-customer>${nameOptions(S.customers, '', '파일의 고객사 열을 따름')}</select></label>
    </div><span class="sub">원본 파일은 저장하지 않습니다. 전화번호와 상세 주소도 저장하지 않고, 권역을 정하는 데 필요한 주소 앞부분만 남깁니다.</span></div></section>
    <div data-body class="stack-cards"></div>`;
  const $ = q => page.querySelector(q), body = $('[data-body]');
  $('[data-ym]').onchange = e => { st.ym = e.target.value; };
  $('[data-partner]').onchange = e => { st.partner = e.target.value; if (st.book && !st.touched) useBest(); draw(); };
  $('[data-customer]').onchange = e => { st.customer = e.target.value; draw(); };
  $('[data-file]').onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    body.innerHTML = '<section class="card"><div class="empty">파일을 읽는 중입니다.</div></section>';
    try {
      if (!/\.(xlsx|csv)$/i.test(f.name)) throw new Error('엑셀 통합 문서(.xlsx)로 저장한 파일만 올릴 수 있습니다. 엑셀에서 [다른 이름으로 저장] 후 다시 골라 주세요.');
      st.book = (await readBook(f)).filter(s => s.rows.some(r => r.some(c => String(c).trim())));
      st.file = f.name; st.touched = false;
      // 파일 이름과 명세표에서 협력사·고객사·정산월 짐작
      const texts = [f.name, ...I.guessBook(st.book).filter(s => s.section === 'statement').flatMap(s => s.rows.flat())];
      const partner = I.findName(S.partners, texts), customer = I.findName(S.customers.filter(c => I.plain(c) !== I.plain(partner)), [f.name]);
      if (partner && !st.partner) $('[data-partner]').value = st.partner = partner;
      if (customer) $('[data-customer]').value = st.customer = customer;
      const m = /(?:20)?(\d\d)\s*년\s*(\d{1,2})\s*월/.exec(f.name);
      if (m && m[2] >= 1 && m[2] <= 12) $('[data-ym]').value = st.ym = `20${m[1]}-${pad(m[2])}`;
      useBest();
      draw();
    } catch (err) { st.book = null; body.innerHTML = ''; e.target.value = ''; fail(err); }
  };
  /** 저장한 양식이 맞으면 그대로, 없으면 머리글로 짐작 */
  function useBest() {
    const hit = I.findFormat(st.book, S.formats, st.partner);
    st.format = hit?.f || null;
    st.sheets = hit ? hit.r.sheets : I.guessBook(st.book);
    st.name = hit && I.plain(hit.f.partner_name) === I.plain(st.partner) ? hit.f.name : [st.customer, '정산 양식'].filter(Boolean).join(' ');
  }
  const read = () => {
    const parts = st.sheets.map(s => ({ s, ...I.extract(s, st.customer) }));
    return { parts, rows: parts.flatMap(p => p.rows), bad: parts.flatMap(p => p.bad) };
  };
  const erpName = raw => { const n = st.map[raw] || raw; return S.customers.find(c => I.plain(c) === I.plain(n)) || ''; };

  function draw() {
    if (!st.book) return;
    const { parts, rows, bad } = read(), supply = I.supplyOf(rows), stated = I.statementSupply(st.sheets);
    const raws = [...new Set(rows.map(r => r.customer))], lost = raws.filter(c => !erpName(c));
    const missing = st.sheets.filter(s => I.FIELDS[s.section]).flatMap(s => I.FIELDS[s.section].filter(f => f[3] && s.cols[f[0]] == null && !(f[0] === 'amount' && s.cols.unit != null)).map(f => `${s.name}: ${f[1]}`));
    const openSheets = new Set([...body.querySelectorAll('details[open]')].map(d => d.dataset.sheet));
    body.innerHTML = `<section class="card"><div class="card-h"><h2>2. 시트와 열 확인</h2><span class="sub">${st.format ? `저장한 양식 "${esc(st.format.name)}"을 적용했습니다` : '머리글을 보고 짐작한 지정입니다. 다르면 고쳐 주세요'}</span>${st.format ? '<button type="button" class="btn sm" data-guess>양식 없이 다시 읽기</button>' : ''}</div>
      <div class="scroll-x"><table class="t"><thead><tr><th>시트</th><th>정산 항목</th><th class="r">읽은 줄</th><th class="r">금액 합계</th><th></th></tr></thead><tbody>
      ${parts.map((p, i) => `<tr><td><b>${esc(p.s.name)}</b>${p.s.hidden ? ' <span class="tag">숨긴 시트</span>' : ''}</td><td><select class="inp sm" data-sec="${i}" aria-label="${esc(p.s.name)} 정산 항목" style="width:auto"><option value="">읽지 않음</option>${Object.entries(I.SECTIONS).map(([k, l]) => `<option value="${k}"${p.s.section === k ? ' selected' : ''}>${l}</option>`).join('')}</select></td>
        <td class="r">${I.FIELDS[p.s.section] ? won(p.rows.length) : '—'}</td><td class="r">${p.s.section === 'statement' ? (stated == null ? '<span class="sub">합계 줄 없음</span>' : won(stated)) : I.FIELDS[p.s.section] ? won(I.supplyOf(p.rows)) : '—'}</td>
        <td>${I.FIELDS[p.s.section] ? `<button type="button" class="btn sm" data-toggle="${i}">열 지정</button>` : ''}</td></tr>`).join('')}</tbody></table></div>
      ${st.sheets.map((s, i) => I.FIELDS[s.section] ? mapping(s, i, openSheets.has(String(i)) || missing.some(m => m.startsWith(s.name + ':'))) : '').join('')}</section>
      <section class="card"><div class="card-h"><h2>3. 확인하고 올리기</h2></div><div class="card-b">
        ${stated != null ? (Math.abs(stated - supply) <= 1 ? `<div class="notice navy">거래명세표 공급가 ${won(stated)}원과 줄 합계가 같습니다.</div>` : `<div class="notice">거래명세표 공급가는 ${won(stated)}원인데 읽은 줄의 합계는 ${won(supply)}원입니다. 차이 ${won(stated - supply)}원. 빠진 시트나 열이 없는지 확인해 주세요.</div>`) : ''}
        ${missing.length ? `<div class="notice">열을 지정해 주세요: ${esc(missing.join(', '))}</div>` : ''}
        ${bad.length ? `<div class="notice">읽지 못한 칸 ${bad.length}개는 비워 둡니다. ${esc(bad.slice(0, 5).join(' / '))}${bad.length > 5 ? ' …' : ''}</div>` : ''}
        ${lost.length ? `<div><b>정산본의 고객사 이름을 ERP 고객사와 이어 주세요</b><div class="grid" style="margin-top:8px">${lost.map(c => `<label class="field">${esc(c || '(고객사 이름 없음)')}<select class="inp" data-map="${esc(c)}">${nameOptions(S.customers, '', '선택')}</select></label>`).join('')}</div></div>` : ''}
        <div style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap"><label class="field" style="flex:0 1 320px">양식 이름 (다음 달에 그대로 다시 씁니다)<input class="inp" data-name maxlength="100" value="${esc(st.name)}"></label>
          <button type="button" class="btn primary" data-send${!rows.length || missing.length || lost.length ? ' disabled' : ''}>${won(rows.length)}줄 올리고 계약과 비교</button><span class="sub">공급가 합계 ${won(supply)}원</span></div>
      </div></section>`;
    bind(rows);
  }
  function mapping(s, i, open) {
    const heads = s.rows[s.header] || [], width = Math.min(200, Math.max(...s.rows.slice(0, 30).map(r => r.length)));
    const opts = sel => `<option value="">없음</option>${Array.from({ length: width }, (_, c) => String(heads[c] ?? '').trim() || c === sel ? `<option value="${c}"${c === sel ? ' selected' : ''}>${colName(c)}열 ${esc(String(heads[c] ?? '').trim().slice(0, 30))}</option>` : '').join('')}`;
    return `<details data-sheet="${i}"${open ? ' open' : ''} style="border-top:1px solid var(--line)"><summary style="padding:12px 20px;cursor:pointer;font-weight:600">${esc(s.name)} 열 지정</summary><div style="padding:0 20px 18px">
      <label class="field" style="width:140px;margin-bottom:12px">머리글이 있는 줄<input class="inp sm" type="number" min="1" max="${s.rows.length}" data-head="${i}" value="${s.header + 1}"></label>
      <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(170px,1fr))">${I.FIELDS[s.section].map(([k, l, , need]) => `<label class="field">${l}${need ? ' (필수)' : ''}<select class="inp sm" data-col="${i}:${k}">${opts(s.cols[k])}</select></label>`).join('')}</div></div></details>`;
  }
  function bind(rows) {
    const each = (q, f) => body.querySelectorAll(q).forEach(f), change = f => { st.touched = true; f(); draw(); };
    each('[data-sec]', el => { el.onchange = () => change(() => I.setSection(st.sheets[el.dataset.sec], el.value)); });
    each('[data-toggle]', el => { el.onclick = () => { const d = body.querySelector(`details[data-sheet="${el.dataset.toggle}"]`); d.open = !d.open; if (d.open) d.scrollIntoView({ block: 'nearest' }); }; });
    each('[data-head]', el => { el.onchange = () => change(() => { const s = st.sheets[el.dataset.head]; s.header = Math.max(0, Math.min(s.rows.length, Number(el.value) || 1) - 1); s.cols = I.guessCols(s.section, s.rows[s.header]); }); });
    each('[data-col]', el => { el.onchange = () => change(() => { const [i, k] = el.dataset.col.split(':'); if (el.value === '') delete st.sheets[i].cols[k]; else st.sheets[i].cols[k] = Number(el.value); }); });
    each('[data-map]', el => { el.onchange = () => { st.map[el.dataset.map] = el.value; draw(); }; });
    body.querySelector('[data-name]').oninput = e => { st.name = e.target.value; };
    body.querySelector('[data-guess]')?.addEventListener('click', () => change(() => { st.format = null; st.sheets = I.guessBook(st.book); }));
    const btn = body.querySelector('[data-send]');
    btn.onclick = async () => {
      if (!st.partner) { toast('정산본을 보낸 협력사를 고르세요.', true); $('[data-partner]').focus(); return; }
      if (!st.name.trim()) { toast('양식 이름을 적어 주세요.', true); return; }
      const send = { ym: st.ym, partner_name: st.partner, file_name: st.file, sheet_supply: I.statementSupply(st.sheets), rows, customer_map: Object.fromEntries([...new Set(rows.map(r => r.customer))].map(c => [c, erpName(c)])), format: { name: st.name.trim(), config: I.toConfig(st.sheets) } };
      btn.disabled = true;
      try {
        let r;
        try { r = await api('/partner-settlements', { method: 'POST', body: send }); }
        catch (e) {
          if (e.status !== 409 || !confirm(`${e.message} 그래도 하나 더 올릴까요?`)) throw e;
          r = await api('/partner-settlements', { method: 'POST', body: { ...send, force: 1 } });
        }
        ym = st.ym;
        location.hash = `#/partner-settlements/${r.id}`;
      } catch (e) { btn.disabled = false; toast(errText(e), true); }
    };
  }
}

/* ---------- 정산본 한 건: 비교·오차 처리·확정 ---------- */
async function detail(page, actions, id) {
  let s, view = 'open', issue = '', shown = PAGE;
  const picked = new Set();
  const load = async () => { s = await api(`/partner-settlements/${id}`); ym = s.ym; for (const x of picked) if (!s.rows.some(r => r.id === x)) picked.delete(x); draw(); };
  const act = async f => { try { await f(); await load(); return true; } catch (e) { toast(errText(e), true); if (e.status === 409) load().catch(fail); return false; } };
  const editable = () => s.status !== 'confirmed' && can('settle.edit');

  function draw() {
    const m = s.summary, done = s.status === 'confirmed', edit = editable();
    actions.innerHTML = `<a class="btn" href="#/partner-settlements" style="text-decoration:none">목록</a><button type="button" class="btn" data-xlsx>${icon.down}오차 내역 엑셀</button>
      ${edit ? '<button type="button" class="btn warn" data-del>삭제</button>' : ''}
      ${done ? (can('settle.unconfirm') ? '<button type="button" class="btn warn" data-confirm="0">확정 해제</button>' : '') : can('settle.confirm') ? `<button type="button" class="btn primary" data-confirm="1"${m.pending ? ' disabled title="확인할 줄을 모두 처리하면 확정할 수 있습니다"' : ''}>정산 확정</button>` : ''}`;
    const gap = s.sheet_supply == null ? 0 : s.sheet_supply - m.claim_total.supply;
    page.innerHTML = `<section class="card"><div class="card-h" style="border-bottom:0"><h2>${esc(s.partner_name)} · ${ymText(s.ym)}</h2><span class="sub">${esc(s.customer_list)}${s.file_name ? ` · ${esc(s.file_name)}` : ''}</span>${statusPill(s)}${done ? `<span class="sub">${esc(s.confirmed_name || '')} ${esc((s.confirmed_at || '').slice(0, 16))}</span>` : ''}</div></section>
    <section class="kpis" aria-label="정산 요약">
      <div class="kpi"><span class="l">협력사 청구 공급가</span><span class="v">${won(m.claim_total.supply)}<small> 원</small></span><span class="sub">${won(m.rows)}줄${m.cod ? ` · 현금수금 ${won(m.cod)}원 뺌` : ''}</span></div>
      <div class="kpi"><span class="l">계약 단가 기준</span><span class="v">${won(Math.round(m.expected))}<small> 원</small></span><span class="sub">${m.unknown ? `비교 못 한 ${m.unknown}줄 제외` : '모든 줄 비교함'}</span></div>
      <div class="kpi${m.diff_rows ? ' warn' : ''}"><span class="l">계약과 다른 금액</span><span class="v">${m.diff > 0 ? '+' : ''}${won(Math.round(m.diff))}<small> 원</small></span><span class="sub">${m.diff_rows}줄 · 더 청구하면 +, 덜 청구하면 −</span></div>
      <div class="kpi dark"><span class="l">정산 공급가</span><span class="v">${won(m.settled_total.supply)}<small> 원</small></span><span class="sub">부가세 ${won(m.settled_total.vat)} · 합계 ${won(m.settled_total.total)}${m.pending ? ` · 확인할 ${m.pending}줄 제외` : ''}</span></div>
    </section>
    ${Math.abs(gap) > 1 ? `<div class="notice">정산본의 거래명세표 공급가는 ${won(s.sheet_supply)}원으로, 줄 합계와 ${won(gap)}원 다릅니다. 협력사에 확인해 주세요.</div>` : ''}
    ${edit ? links() : ''}
    ${rowsCard(edit)}
    ${profitCard()}`;
    bind();
  }

  /** 계약 줄과 이어야 하는 품목·청구율. 한 번 이으면 다음 달에도 그대로 */
  function links() {
    const groups = new Map();
    for (const r of s.rows) for (const [kind, sec, src] of [['item', r.section, r.src], ['delivery', 'delivery', r.delivery_src]]) {
      if (!r.calc.issues.includes(kind === 'item' ? 'item' : 'rate') || !src || (kind === 'delivery' && !(s.choices[`${r.customer}|delivery`] || []).length)) continue;
      const k = [kind, r.customer, sec, src].join('\n');
      if (!groups.has(k)) groups.set(k, { kind, customer: r.customer, sec, src, n: 0, claim: 0 });
      const g = groups.get(k); g.n++; g.claim += r.calc.claim;
    }
    if (!groups.size) return '';
    return `<section class="card"><div class="card-h"><h2>계약 단가와 이을 항목 ${groups.size}개</h2><span class="sub">한 번 이으면 다음 달 정산본에도 그대로 적용됩니다</span></div><div class="scroll-x"><table class="t"><thead><tr><th>고객사</th><th>정산본 표기</th><th class="r">줄</th><th class="r">청구 금액</th><th>계약의 단가 줄</th></tr></thead><tbody>
      ${[...groups.values()].map(g => { const list = s.choices[`${g.customer}|${g.sec}`] || []; return `<tr><td>${esc(g.customer)}</td><td class="wrap" style="min-width:220px"><span class="tag">${g.kind === 'delivery' ? '청구율' : esc(s.sections[g.sec])}</span> ${esc(g.src)}</td><td class="r">${g.n}</td><td class="r">${won(g.claim)}</td>
        <td>${list.length ? `<select class="inp sm" data-link="${esc(JSON.stringify([g.kind, g.customer, g.sec, g.src]))}" aria-label="${esc(g.src)} 계약 단가" style="min-width:240px">${nameOptions(list, '', '고르세요')}</select>` : '<span class="sub">계약에 이 항목의 단가가 없습니다. 계약 조회에서 추가하세요</span>'}</td></tr>`; }).join('')}</tbody></table></div></section>`;
  }

  const filtered = () => s.rows.filter(r => (view === 'all' || (view === 'open' ? r.calc.settled == null : r.resolve)) && (!issue || r.calc.issues.includes(issue)));
  function rowsCard(edit) {
    const many = new Set(s.rows.map(r => r.customer)).size > 1, m = s.summary;
    if (s.status === 'confirmed' && view === 'open') view = 'all';
    if (issue && !m.issues[issue]) issue = '';
    const rows = filtered(), handled = s.rows.filter(r => r.resolve).length;
    return `<section class="card"><div style="padding:14px 16px;border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;gap:10px;align-items:center">
        <div class="seg" aria-label="줄 보기">${[['open', '확인할 줄', m.pending], ['done', '처리한 줄', handled], ['all', '전체', m.rows]].map(([k, l, c]) => `<button type="button" data-view="${k}" aria-pressed="${view === k}">${l} ${c}</button>`).join('')}</div>
        <select class="inp" data-issue aria-label="확인 내용" style="width:auto"><option value="">모든 확인 내용</option>${Object.entries(m.issues).map(([k, c]) => `<option value="${k}"${issue === k ? ' selected' : ''}>${ISSUES[k][0]} ${c}</option>`).join('')}</select>
        ${edit ? `<div style="margin-left:auto;display:flex;gap:6px;align-items:center;flex-wrap:wrap"><span class="sub" data-picked></span>${Object.entries(RESOLVE).map(([k, l]) => `<button type="button" class="btn sm" data-bulk="${k}">${l}</button>`).join('')}<button type="button" class="btn sm" data-bulk="">처리 취소</button></div>` : ''}
      </div><div class="scroll-x">${rows.length ? `<table class="t ps"><thead><tr>${edit ? '<th><input type="checkbox" data-all aria-label="보이는 줄 모두 고르기"></th>' : ''}<th>줄</th><th>일자</th>${many ? '<th>고객사</th>' : ''}<th>주문·내용</th><th>적용 단가</th><th class="r">협력사 청구</th><th class="r">계약 금액</th><th class="r">차이</th><th>확인 내용</th><th>처리</th></tr></thead><tbody>${rows.slice(0, shown).map(r => rowHtml(r, edit, many)).join('')}</tbody></table>
        ${rows.length > shown ? `<div style="padding:14px;text-align:center"><button type="button" class="btn" data-more>${won(rows.length - shown)}줄 더 보기</button></div>` : ''}`
        : `<div class="empty">${view === 'open' && !issue ? '확인할 줄이 없습니다. 모든 줄이 계약과 맞거나 처리됐습니다.' : '조건에 맞는 줄이 없습니다.'}</div>`}</div></section>`;
  }
  function rowHtml(r, edit, many) {
    const d = r.data, c = r.calc, what = r.section === 'install' || r.section === 'parcel' ? [[d.order_no, d.recipient].filter(Boolean).join(' · '), d.item || d.type] : r.section === 'transport' ? [[d.from, d.to].filter(Boolean).join(' → '), [d.ton, d.note].filter(Boolean).join(' · ')] : [[d.item, d.kind].filter(Boolean).join(' · ') || s.sections[r.section], [d.load, d.size, d.note].filter(Boolean).join(' · ')];
    const extras = c.extras?.map(e => `${esc(e.name)} ${won(e.claim)}${e.found ? '' : ' (계약에 없음)'}`).join(', ');
    return `<tr${picked.has(r.id) ? ' class="sel"' : ''}>${edit ? `<td><input type="checkbox" data-pick="${r.id}" aria-label="${r.no}번째 줄"${picked.has(r.id) ? ' checked' : ''}></td>` : ''}<td>${r.no}</td><td>${esc(d.date?.slice(5) || '—')}</td>${many ? `<td>${esc(r.customer)}</td>` : ''}
      <td class="wrap" style="min-width:210px"><span class="stack"><span>${esc(what[0] || '—')}</span><span class="sub">${esc(what[1] || '')}</span></span></td>
      <td class="wrap" style="min-width:170px"><span class="stack"><span>${esc(c.grade || '—')}${c.unit != null ? ` <b>${won(c.unit)}</b>` : ''}${edit && r.src && (s.choices[`${r.customer}|${r.section}`] || []).length ? ` <button type="button" class="ct-link" data-relink="${r.id}">단가 연결</button>` : ''}</span><span class="sub">${r.section === 'install' ? (edit ? `<select class="ps-region" data-region="${r.id}" aria-label="권역"><option value="">${d.region ? '주소대로' : REGIONS[c.region] || '권역 없음'}</option>${Object.entries(REGIONS).filter(([k]) => d.region === k || k !== c.region).map(([k, l]) => `<option value="${k}"${d.region === k ? ' selected' : ''}>${l}</option>`).join('')}</select> ` : `${REGIONS[c.region] || ''} `) : ''}${[(d.qty ?? 1) !== 1 ? `수량 ${won(d.qty)}` : '', c.rate_name ? `${esc(c.rate_name)} ${pct(c.rate)}` : '', extras].filter(Boolean).join(' · ')}</span></span></td>
      <td class="r">${won(c.claim)}</td><td class="r">${c.expected == null ? '<span class="sub">모름</span>' : won(c.expected)}</td><td class="r">${c.diff == null ? '—' : Math.abs(c.diff) >= 1 ? `<b style="color:var(--orange)">${c.diff > 0 ? '+' : ''}${won(c.diff)}</b>` : '0'}</td>
      <td class="wrap" style="min-width:130px">${c.issues.length ? c.issues.map(i => `<span class="tag o" title="${esc(ISSUES[i][1])}">${ISSUES[i][0]}</span>`).join(' ') + (c.dup ? `<div class="sub">${esc(c.dup)}</div>` : '') : '<span class="pill green">맞음</span>'}</td>
      <td>${r.resolve ? `<span class="stack"><span class="pill navy">${RESOLVE[r.resolve]}</span><span class="sub">${won(c.settled)}원</span></span>` : c.settled == null ? '<span class="sub">처리 전</span>' : ''}${edit && (r.resolve || r.note || c.issues.length) ? `<input class="inp sm" data-note="${r.id}" maxlength="300" placeholder="메모" aria-label="${r.no}번째 줄 메모" value="${esc(r.note || '')}" style="display:block;margin-top:6px;width:150px">` : r.note ? `<div class="sub">${esc(r.note)}</div>` : ''}</td></tr>`;
  }

  /** 계약사 → 1차 → … → 이 협력사 순서로 받는 금액과 손익 */
  function profitCard() {
    const list = s.summary.profit.filter(p => p.names.length);
    if (!list.length) return '';
    return `<section class="card"><div class="card-h"><h2>단계별 손익</h2><span class="sub">받는 금액 − 다음 단계에 주는 금액. 마지막 단계는 정산 금액입니다</span></div><div class="scroll-x"><table class="t"><thead><tr><th>고객사</th><th>항목</th><th class="r">줄</th><th>단계별 금액과 손익</th></tr></thead><tbody>
      ${list.map(p => `<tr><td><b>${esc(p.customer)}</b></td><td>${esc(s.sections[p.section])}</td><td class="r">${p.rows}${p.unknown ? `<div class="sub o">단가 없는 ${p.unknown}줄 제외</div>` : ''}</td><td><div class="ps-chain">${p.names.map((n, i) => {
        const v = p.amounts[i], next = p.amounts[i + 1], gain = next == null ? null : v - next;
        return `<div><span class="sub">${i ? '' : '계약사 '}${esc(n)}</span><b>${won(Math.round(v))}</b><small${gain < 0 ? ' class="neg"' : ''}>${gain == null ? '지급액' : `손익 ${won(Math.round(gain))}${v ? ` (${(gain / v * 100).toFixed(1)}%)` : ''}`}</small></div>`;
      }).join('<i aria-hidden="true">→</i>')}</div></td></tr>`).join('')}</tbody></table></div></section>`;
  }

  function bind() {
    const each = (q, f) => page.querySelectorAll(q).forEach(f), put = b => act(() => api(`/partner-settlements/${id}/rows`, { method: 'PUT', body: b }));
    const count = () => { const el = page.querySelector('[data-picked]'); if (!el) return; el.textContent = picked.size ? `${picked.size}줄 선택` : '줄을 골라 처리하세요'; each('[data-bulk]', b => { b.disabled = !picked.size; }); };
    each('[data-view]', b => { b.onclick = () => { view = b.dataset.view; shown = PAGE; picked.clear(); draw(); }; });
    each('[data-issue]', el => { el.onchange = () => { issue = el.value; shown = PAGE; picked.clear(); draw(); }; });
    each('[data-more]', b => { b.onclick = () => { shown += PAGE; draw(); }; });
    each('[data-pick]', c => { c.onchange = () => { c.checked ? picked.add(Number(c.dataset.pick)) : picked.delete(Number(c.dataset.pick)); c.closest('tr').classList.toggle('sel', c.checked); count(); }; });
    each('[data-all]', a => { a.onchange = () => each('[data-pick]', c => { if (c.checked !== a.checked) { c.checked = a.checked; c.onchange(); } }); });
    each('[data-bulk]', b => { b.onclick = async () => { if (await put({ ids: [...picked], resolve: b.dataset.bulk })) { picked.clear(); draw(); } }; });
    each('[data-region]', el => { el.onchange = () => put({ ids: [Number(el.dataset.region)], region: el.value }); });
    each('[data-note]', el => { el.onchange = () => put({ ids: [Number(el.dataset.note)], note: el.value }); });
    each('[data-relink]', b => { b.onclick = () => relink(s.rows.find(r => r.id === Number(b.dataset.relink))); });
    each('[data-link]', el => { el.onchange = () => { const [kind, customer, section, src] = JSON.parse(el.dataset.link); if (el.value) act(() => api(`/partner-settlements/${id}/map`, { method: 'POST', body: { kind, customer, section, src, target: el.value } })); }; });
    count();
    actions.querySelector('[data-xlsx]').onclick = () => exportDiff();
    actions.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!confirm('이 정산본을 삭제할까요? 처리한 내용도 함께 지워지며 되돌릴 수 없습니다. 원본 파일은 다시 올릴 수 있습니다.')) return;
      try { await api(`/partner-settlements/${id}`, { method: 'DELETE' }); toast('삭제했습니다.'); location.hash = '#/partner-settlements'; } catch (e) { fail(e); }
    });
    actions.querySelector('[data-confirm]')?.addEventListener('click', e => {
      const on = e.currentTarget.dataset.confirm === '1', gap = s.sheet_supply == null ? 0 : s.sheet_supply - s.summary.claim_total.supply;
      const text = on ? `${Math.abs(gap) > 1 ? `거래명세표와 줄 합계가 ${won(gap)}원 다릅니다.\n` : ''}공급가 ${won(s.summary.settled_total.supply)}원으로 확정할까요? 확정하면 나중에 계약 단가가 바뀌어도 이 금액은 그대로입니다.` : '확정을 해제할까요? 지금 계약 단가로 다시 비교합니다.';
      if (confirm(text)) act(() => api(`/partner-settlements/${id}/confirm`, { method: 'POST', body: { confirmed: on, version: s.version } })).then(ok => ok && toast(on ? '확정했습니다.' : '확정을 해제했습니다.'));
    });
  }

  /** 한 줄에서 품목·청구율 연결 바꾸기. 자동으로 찾은 단가가 틀렸을 때. 같은 표기의 다른 줄에도 함께 적용 */
  function relink(r) {
    const list = s.choices[`${r.customer}|${r.section}`] || [], rates = r.section === 'install' && r.delivery_src ? s.choices[`${r.customer}|delivery`] || [] : [];
    const m = modal('계약 단가 연결', `<div class="grid" style="grid-template-columns:1fr"><label class="field">${esc(r.src)}<select class="inp" data-k="item">${nameOptions(list, r.calc.grade || '', '자동으로 찾기')}</select></label>
      ${rates.length ? `<label class="field">청구율: ${esc(r.delivery_src)}<select class="inp" data-k="delivery">${nameOptions(rates, rates.includes(r.calc.rate_name) ? r.calc.rate_name : '', '자동으로 찾기')}</select></label>` : ''}
      <span class="sub">같은 표기의 모든 줄과 다음 달 정산본에도 적용됩니다.</span></div>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const sels = [...m.el.querySelectorAll('[data-k]')], was = sels.map(x => x.value);
    m.el.querySelector('[data-ok]').onclick = async () => {
      const changed = sels.filter((x, i) => x.value !== was[i]);
      const ok = await act(async () => { for (const x of changed) { const d = x.dataset.k === 'delivery'; await api(`/partner-settlements/${id}/map`, { method: 'POST', body: { kind: x.dataset.k, customer: r.customer, section: d ? 'delivery' : r.section, src: d ? r.delivery_src : r.src, target: x.value } }); } });
      if (ok) m.close();
    };
  }

  /** 협력사에 보낼 오차 내역. 위 단계 단가·손익은 넣지 않음 */
  function exportDiff() {
    const rows = s.rows.filter(r => r.calc.issues.length || r.resolve);
    if (!rows.length) { toast('오차가 있는 줄이 없습니다.'); return; }
    const h = v => ({ v, s: 'head' }), t = v => ({ v: v ?? '', s: 'cell' }), n = v => ({ v: v ?? '', s: 'num' });
    const out = [[{ v: `${s.partner_name} ${ymText(s.ym)} 정산 확인 내역`, s: 'bold' }], [], ['줄', '항목', '일자', '고객사', '주문번호', '품목·구간', '청구 금액', '계약 금액', '차이', '확인 내용', '처리', '정산 금액', '메모'].map(h),
      ...rows.map(r => { const d = r.data, c = r.calc; return [n(r.no), t(s.sections[r.section]), t(d.date), t(r.customer), t(d.order_no), t(r.src), n(c.claim), n(c.expected), n(c.diff), t(c.issues.map(i => ISSUES[i][0]).join(', ')), t(RESOLVE[r.resolve]), n(c.settled), t(r.note)]; })];
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(makeStyledXlsx(out, { sheet: '정산 확인', widths: [6, 14, 12, 14, 20, 40, 12, 12, 12, 24, 12, 12, 24], landscape: true })), download: `${s.partner_name}_${s.ym}_정산확인.xlsx` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  await load();
}
