// 계약관리 (12-22 사용자, 엑셀 "고객사별 정산 운영 관리 리스트" 참조): 확정 견적 → 계약 구조(정산구조, 1~5차 협력사) → 하불 단가, 직원 조회
// 하불 단가·손익은 contract.cost 권한만 서버가 내려줌. 등록·수정은 contract.edit + contract.cost
import { api, can, esc, fail, icon, modal, toast } from '../core.js';
import { comma, liveComma } from './quotes.js';
import { bindSuggest, onePlace } from '../address.js';
import { photoBox } from '../photo-box.js';
import { sendBox, sendCount } from '../contract-send.js';

// extended = 종료일이 지나 정한 년수만큼 연장된 계약. 그 연장도 끝나면 다시 expired 가 되어 연장할지 물음 (12-24 사용자)
// expired = 종료일이 지났지만 아직 [계약 종료]를 누르지 않은 계약. 저절로 종료되지 않고 [진행중]에도 함께 보임 (12-22 사용자: 갱신 협의 중인 계약이 있음)
const STATE = { active: ['진행중', 'green'], extended: ['자동연장', 'green'], expired: ['연장 확인', 'orange'], planned: ['시작 전', 'navy'], ended: ['종료', ''] };
const TIERS = 5; // ContractController::TIERS 와 같아야 함
const canEdit = () => can('contract.edit') && can('contract.cost');
const period = c => `${c.start_date} ~ ${c.last_end || c.end_date || '계속'}`; // last_end: 계약 한 건 화면에서 연장까지 더한 마지막 날
const EXPIRED_TEXT = '이 계약을 종료할까요? 갱신 협의 중이면 그대로 두세요. 종료한 계약은 목록의 [종료]에서 계속 볼 수 있습니다.';
/** 계약일부터 오늘까지 지난 기간 (12-22 사용자). 예) 2026-01-31 → 2026-03-05 = 1개월 5일. 종료한 계약은 종료일까지 */
export function elapsed(from, to) {
  const day = s => s.split('-').map(Number);
  if (!from || !to || from > to) return '';
  const [y, m, d] = day(from), [y2, m2, d2] = day(to);
  const at = k => Date.UTC(y, m - 1 + k, Math.min(d, new Date(Date.UTC(y, m + k, 0)).getUTCDate())); // k개월 뒤 같은 날 (없으면 그달 말일)
  const end = Date.UTC(y2, m2 - 1, d2);
  let k = (y2 - y) * 12 + m2 - m;
  if (at(k) > end) k--;
  const days = Math.round((end - at(k)) / 864e5);
  return [k && `${k}개월`, (days || !k) && `${days}일`].filter(Boolean).join(' ');
}
const since = (c, today) => c.state !== 'ended' ? elapsed(c.contract_date, today) : c.end_date && c.end_date < today ? elapsed(c.contract_date, c.end_date) : '';
/** 상태 표시. 연장한 계약은 몇 차인지 함께 */
const pill = c => `<span class="pill ${STATE[c.state][1]}">${c.state === 'extended' ? `${c.renew_no}차 자동연장` : c.state === 'expired' && c.renewals.length ? `${c.renewals.length}차 연장 끝남` : STATE[c.state][0]}</span>`;
let filter = { q: '', state: 'active', section: '', biz: '' };
const bizTags = list => list.map(b => `<span class="tag">${esc(b)}</span>`).join(' ') || '—';
/** 보관비 정산방식: 날마다의 파레트 수 × 하루 단가 (서버 Calc::DAILY) */
const DAILY = '일별 파레트', MONTHLY = '월말재고';

export async function render(page, actions, rest) {
  if (rest[0]) return detail(page, actions, await api(`/contracts/${Number(rest[0])}`), rest[1]);
  if (canEdit()) actions.innerHTML = `<a class="btn primary" href="#/contract-new" style="text-decoration:none;color:#fff">${icon.plus}계약 등록</a>`;
  page.innerHTML = `<div data-due></div><div data-wait></div><section class="card">
    <div style="padding:14px 16px;border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;gap:10px;align-items:center">
      <div class="seg" aria-label="상태">${[['', '전체'], ...Object.entries(STATE).map(([k, [l]]) => [k, l])].map(([k, l]) => `<button type="button" data-s="${k}" aria-pressed="${filter.state === k}">${l}</button>`).join('')}</div>
      <input class="inp" data-q placeholder="고객사, 계약사, 협력사 검색" aria-label="계약 검색" value="${esc(filter.q)}" style="flex:1 1 260px;max-width:420px">
      <select class="inp" data-biz aria-label="사업 구분" style="width:auto"><option value="">모든 사업 구분</option></select>
      <select class="inp" data-sec aria-label="계약 항목" style="width:auto"><option value="">모든 항목</option></select>
      <span class="sub" data-count style="margin-left:auto"></span>
    </div><div class="scroll-x" data-list></div></section>`;
  let seq = 0;
  async function load() {
    const my = ++seq, r = await api('/contracts', { query: filter });
    const box = page.querySelector('[data-list]');
    if (my !== seq || !box) return;
    const biz = page.querySelector('[data-biz]');
    if (biz.options.length === 1) biz.insertAdjacentHTML('beforeend', r.biz_types.map(b => `<option${filter.biz === b ? ' selected' : ''}>${esc(b)}</option>`).join(''));
    const sel = page.querySelector('[data-sec]');
    if (sel.options.length === 1) sel.insertAdjacentHTML('beforeend', Object.entries(r.section_labels).map(([k, l]) => `<option value="${k}"${filter.section === k ? ' selected' : ''}>${esc(l)}</option>`).join(''));
    page.querySelector('[data-count]').textContent = `${r.items.length}건`;
    const due = page.querySelector('[data-due]');
    due.innerHTML = r.expired_count && filter.state !== 'expired' ? `<div class="notice navy"><span>기간이 끝나 연장할지 정할 계약이 ${r.expired_count}건 있습니다. <button type="button" class="ct-link" data-go>보기</button></span></div>` : '';
    due.querySelector('[data-go]')?.addEventListener('click', () => page.querySelector('[data-s="expired"]').click());
    page.querySelector('[data-wait]').innerHTML = r.waiting.length ? `<section class="card"><div class="card-h"><h2>계약 등록을 기다리는 확정 견적 ${r.waiting.length}건</h2></div><div class="scroll-x"><table class="t"><tbody>
      ${r.waiting.map(x => `<tr><td><b>${esc(x.customer_name)}</b></td><td>${esc(x.contract_name)}</td><td class="wrap">${esc(x.title)}</td><td>${esc(x.quote_date)} · ${x.revision}차</td><td class="r"><a class="btn sm primary" href="#/contract-new/${x.id}" style="text-decoration:none;color:#fff">계약 등록</a></td></tr>`).join('')}</tbody></table></div></section>` : '';
    box.innerHTML = r.items.length ? `<table class="t"><thead><tr><th>고객사</th><th>계약사</th><th>사업 구분</th><th>항목별 협력사</th><th>계약일부터</th><th>적용 기간</th>${canEdit() ? '<th>계약서</th><th>정산서 발송</th>' : ''}<th>상태</th></tr></thead><tbody>
      ${r.items.map(c => `<tr class="click" data-id="${c.id}" tabindex="0"><td><b>${esc(c.customer_name)}</b></td><td>${esc(c.contract_name)}</td><td class="wrap" style="min-width:96px">${bizTags(c.biz)}</td>
        <td class="wrap" style="min-width:210px"><div class="stack">${groupChains(c.sections).map(([names, tiers, structure]) => `<span><span class="tag">${names.map(k => esc(r.section_labels[k])).join(' · ')}</span> ${tiers.length ? esc(chainText(structure, tiers)) : '<span class="sub">협력사 없음</span>'}</span>`).join('')}</div></td>
        <td><div class="stack"><b>${since(c, r.today) || '—'}</b><span class="sub">${esc(c.contract_date || '계약일 없음')}</span></div></td>
        <td><div class="stack"><span>${esc(c.start_date)}</span><span>~ ${esc(c.end_date || '계속')}</span></div></td>
        ${canEdit() ? `<td>${c.files ? `${c.files}개` : '<span class="sub">없음</span>'}</td><td>${sendCount(c)}</td>` : ''}
        <td>${pill(c)}${c.state === 'expired' && can('contract.edit') ? ` <button type="button" class="btn sm" data-renew="${c.id}">연장</button> <button type="button" class="btn sm" data-end="${c.id}">종료</button>` : ''}</td></tr>`).join('')}</tbody></table>`
      : `<div class="empty">${filter.q || filter.state || filter.section || filter.biz ? '조건에 맞는 계약이 없습니다.' : '등록된 계약이 없습니다. 위 [계약 등록]을 눌러 시작하세요.'}</div>`;
    box.querySelectorAll('[data-id]').forEach(tr => {
      tr.onclick = () => { location.hash = `#/contracts/${tr.dataset.id}`; };
      tr.onkeydown = e => { if (e.key === 'Enter' && e.target === tr) tr.onclick(); };
    });
    box.querySelectorAll('[data-send-open]').forEach(b => b.onclick = e => {
      e.stopPropagation();
      const c = r.items.find(x => x.id === Number(b.dataset.sendOpen));
      const m = modal(`${c.customer_name} 정산서 발송`, '<div class="ct-send"></div>', { footer: '<button type="button" class="btn" data-close>닫기</button>' });
      sendBox(m.el.querySelector('.ct-send'), c, () => load().catch(fail));
    });
    box.querySelectorAll('[data-renew]').forEach(b => b.onclick = e => { e.stopPropagation(); renew(r.items.find(c => c.id === Number(b.dataset.renew)), r.today, load); });
    box.querySelectorAll('[data-end]').forEach(b => b.onclick = async e => {
      e.stopPropagation();
      if (!confirm(EXPIRED_TEXT)) return;
      b.disabled = true;
      try { await api(`/contracts/${b.dataset.end}/end`, { method: 'POST', body: { ended: true } }); toast('종료했습니다.'); await load(); } catch (err) { b.disabled = false; fail(err); }
    });
  }
  page.querySelectorAll('[data-s]').forEach(b => b.onclick = () => {
    filter.state = b.dataset.s;
    page.querySelectorAll('[data-s]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    load().catch(fail);
  });
  page.querySelector('[data-biz]').onchange = e => { filter.biz = e.target.value; load().catch(fail); };
  page.querySelector('[data-sec]').onchange = e => { filter.section = e.target.value; load().catch(fail); };
  let t;
  page.querySelector('[data-q]').oninput = e => { clearTimeout(t); t = setTimeout(() => { filter.q = e.target.value.trim(); load().catch(fail); }, 200); };
  await load();
}

/** 메뉴 [계약 등록] (12-22 사용자): 견적을 고르면 바로 등록 화면. 확정 전 견적은 확정까지 함께 */
export const create = { async render(page, actions, rest) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">계약을 등록하려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  if (rest[0] === 'direct') return detail(page, actions, await api('/contracts/blank', { query: { from: Number(rest[1]) || '' } }));
  if (rest[0]) return detail(page, actions, await api(`/contracts/draft/${Number(rest[0])}`));
  const { items } = await api('/contracts/quotes');
  page.innerHTML = `<section class="card"><div class="card-h"><h2>견적 없이 등록</h2><span class="sub">고객사, 항목, 단가를 직접 적습니다</span><a class="btn primary" href="#/contract-new/direct" style="text-decoration:none;color:#fff">직접 등록</a></div></section>
    <section class="card"><div class="card-h"><h2>견적으로 등록</h2><span class="sub">고객사 단가가 견적에서 그대로 들어옵니다</span></div><div style="padding:14px 16px;border-bottom:1px solid var(--line);display:flex;gap:10px;align-items:center"><input class="inp" data-q placeholder="고객사, 계약사, 제목, 견적번호 검색" aria-label="견적 검색" style="max-width:420px"></div><div class="scroll-x" data-list></div></section>`;
  const box = page.querySelector('[data-list]'), inp = page.querySelector('[data-q]');
  const ST = { won: ['확정', 'green'], sent: ['발송', 'navy'], draft: ['작성중', 'orange'] };
  const draw = () => {
    const q = inp.value.trim().toLowerCase();
    const list = items.filter(x => [x.customer_name, x.contract_name, x.title, x.quote_no].join(' ').toLowerCase().includes(q));
    box.innerHTML = list.length ? `<table class="t"><thead><tr><th>상태</th><th>고객사</th><th>계약사</th><th>제목</th><th>견적일</th><th></th></tr></thead><tbody>${list.map(x => `<tr><td><span class="pill ${ST[x.status][1]}">${ST[x.status][0]}</span></td><td><b>${esc(x.customer_name)}</b></td><td>${esc(x.contract_name)}</td><td class="wrap" style="min-width:160px">${esc(x.title)}</td><td>${esc(x.quote_date)} · ${x.revision}차</td>
      <td class="r">${x.status === 'won' ? `<a class="btn sm primary" href="#/contract-new/${x.id}" style="text-decoration:none;color:#fff">계약 등록</a>` : can('quote.edit') ? `<button type="button" class="btn sm" data-win="${x.id}">확정하고 계약 등록</button>` : '<span class="sub">견적 확정 필요</span>'}</td></tr>`).join('')}</tbody></table>`
      : `<div class="empty">${q ? '조건에 맞는 견적이 없습니다.' : '계약할 견적이 없습니다. 위 [직접 등록]으로 견적 없이 등록할 수 있습니다.'}</div>`;
    box.querySelectorAll('[data-win]').forEach(b => b.onclick = async () => {
      if (!confirm('이 견적을 확정하고 계약을 등록할까요? 확정하면 견적은 고칠 수 없습니다.')) return;
      b.disabled = true;
      try { await api(`/quotes/${b.dataset.win}/status`, { method: 'POST', body: { status: 'won' } }); location.hash = `#/contract-new/${b.dataset.win}`; }
      catch (e) { toast(Object.values(e.fields || {}).join(' ') || e.message, true); b.disabled = false; }
    });
  };
  inp.oninput = draw;
  draw();
} };

/** 순차는 →, 같은 단계(동급)는 / 로 이음. 예) 1차 → 2차 / 3차 */
const chainText = (structure, tiers) => tiers.map((t, i) => (i ? payer(structure, i + 1) === payer(structure, i) ? ' / ' : ' → ' : '') + t).join('');
/** 구조와 협력사가 같은 항목끼리 한 줄로 */
function groupChains(sections) {
  const m = new Map();
  for (const s of sections) { const k = JSON.stringify([s.structure, s.tiers]); if (!m.has(k)) m.set(k, [[], s.tiers, s.structure]); m.get(k)[0].push(s.key); }
  return [...m.values()];
}

const empty = v => v == null || v === '';
const n = v => empty(v) || Number.isNaN(Number(v)) ? null : Number(v);
/** k차 협력사에게 주는 업체의 단계 (0 = 계약사). 동급 a-b 는 a~b차 모두 a차 바로 위 업체가 줌 (엑셀 손익 계산식과 같음) */
export function payer(structure, k) {
  const m = /^(\d)-(\d)$/.exec(structure);
  return m && k >= Number(m[1]) && k <= Number(m[2]) ? Number(m[1]) - 1 : k - 1;
}
const pctText = v => (v * 100).toFixed(1) + '%';
const ROUND = { 100: ['100원 올림', v => Math.ceil(v / 100) * 100], 500: ['500원 올림', v => Math.ceil(v / 500) * 500], 1000: ['1,000원 올림', v => Math.ceil(v / 1000) * 1000], '-100': ['100원 내림', v => Math.floor(v / 100) * 100], '-500': ['500원 내림', v => Math.floor(v / 500) * 500], '-1000': ['1,000원 내림', v => Math.floor(v / 1000) * 1000], 1: ['원 단위 반올림', v => Math.round(v)] };

/** 금액 × 비율(%) → 끝수 처리. 곱셈의 소수 오차는 먼저 없앰 */
const applyRate = (v, rate, round) => { const x = Math.round(v * rate * 1e4) / 1e6; return round === 'none' ? x : ROUND[round][1](x); };
/** 단가 규칙 적용. 청구율(%)은 끝수 처리 없이 그대로 */
const ruleValue = (key, v, rule) => applyRate(v, rule.rate, key === 'pct' ? 'none' : rule.round);
/** 업체 이름 비교: 대소문자·띄어쓰기·(주) 무시. 예) Dct로지스 = DCT로지스 */
const plainName = s => (s || '').toLowerCase().replace(/\(주\)|㈜|주식회사|\s/g, '');

/** 배송구분 청구율·양중비외 실비의 하불 기준 (12-22 사용자: 참조 엑셀에서 가장 많이 쓴 값). 1차는 고객사와 같고, cap 이 있으면 2차부터 그 비율까지만.
 *  엑셀에 정해진 기준이 없는 줄(통행료, 이동 설치 등)은 null = 빈칸 */
const USUAL = {
  delivery: [[/설치후회수/, 150], [/출발후취소/, 50], [/교환회수/, 50], [/이동|출발전/, null], [/설치|교환배송|회수|as|배송완료/i, Infinity]],
  extra: [[/양중|계단|층당|사다리|내림/, Infinity]],
};
function usualRule(k, data, b = 0) {
  if (!USUAL[k]) return null;
  const text = [data.kind, data.apply].join(' ').replace(/\s/g, '');
  const cap = k === 'delivery' && !empty(data.pct) && Number(data.pct) === 0 ? Infinity : USUAL[k].find(([re]) => re.test(text))?.[1] ?? null;
  return cap == null ? null : { usual: true, b, cap: cap === Infinity ? null : cap };
}

/** 계약 년수 → 종료일 (12-22 사용자): 시작일부터 N년 뒤의 전날. 예) 2027-01-01 + 1년 = 2027-12-31 */
const YEARS = [1, 2, 3, 4, 5];
const endAfter = (start, years) => {
  const [y, m, d] = (start || '').split('-').map(Number);
  return y > 999 && m && d ? new Date(Date.UTC(y + years, m - 1, d - 1)).toISOString().slice(0, 10) : '';
};
/** 저장된 날짜에서 년수를 알아냄. '' = 계속, 'date' = 년수로 떨어지지 않는 날짜 */
const termOf = c => !c.end_date ? '' : String(YEARS.find(y => endAfter(c.start_date, y) === c.end_date) || 'date');

/** 종료일(end) 다음 날부터 N년 뒤의 마지막 날 */
const extendTo = (end, years) => endAfter(nextDay(end), years);
const nextDay = day => new Date(Date.parse(day) + 864e5).toISOString().slice(0, 10);
/** 연장 차수마다 "1차 연장 ~ 2027-04-20" */
const renewText = c => { let end = c.end_date; return c.renewals.map((y, i) => `${i + 1}차 연장 ~ ${end = extendTo(end, y)}`); };

/** [연장] 창 (12-24 사용자): 종료일이 지난 계약을 몇 년 이어 갈지. c.end_date 는 지난 연장까지 더한 마지막 날 */
function renew(c, today, done) {
  const no = c.renewals.length + 1;
  const m = modal(`${no}차 자동연장`, `<p style="margin:0"><b>${esc(c.customer_name)}</b> · ${esc(c.contract_name)}<br><span class="sub">${esc(c.end_date)}에 끝난 계약을 같은 단가로 이어 갑니다.</span></p>
    <label class="field">연장 년수<select class="inp" name="years">${YEARS.map(y => `<option value="${y}">${y}년</option>`).join('')}</select></label><p style="margin:0" data-r></p>`,
  { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>연장</button>' });
  const sel = m.el.querySelector('[name=years]'), ok = m.el.querySelector('[data-ok]');
  sel.onchange = () => {
    const to = extendTo(c.end_date, Number(sel.value));
    m.el.querySelector('[data-r]').innerHTML = `연장 기간 <b>${nextDay(c.end_date)} ~ ${to}</b><br><span class="sub${to < today ? ' o' : ''}">${to < today ? '이 기간도 이미 지났습니다. 더 긴 년수를 고르거나, 연장한 뒤 한 번 더 연장하세요.' : '이 기간이 끝나면 다시 안내합니다.'}</span>`;
  };
  sel.onchange();
  ok.onclick = async () => {
    ok.disabled = true;
    try {
      const r = await api(`/contracts/${c.id}/renew`, { method: 'POST', body: { years: Number(sel.value) } });
      m.close(); toast(`${r.count}차 자동연장했습니다. ${r.end_date}까지입니다.`); await done();
    } catch (e) { ok.disabled = false; fail(e); }
  };
}

/* ---------- 계약 한 건: 새로 등록 · 조회 · 수정 ---------- */
/** open = 바로 고칠 계약 항목 (정산 화면에서 정산방식을 고르러 올 때) */
function detail(page, actions, c, open = '') {
  c.renewals ||= [];
  c.last_end = c.end_date;
  if (c.first_end) c.end_date = c.first_end; // 이 화면의 종료일은 연장 전 원래 종료일
  // 이미 저장된 이름은 등록되지 않았어도 표시만 하고 저장을 막지 않음 (12-31 사용자)
  const was = c.id ? [...new Set([c.customer_name, c.contract_name, ...Object.values(c.chains).flatMap(x => x.tiers)].filter(Boolean))].join('\n') : '';
  const isNew = !c.id, cost = can('contract.cost'), free = !!c.free; // free = 견적 없이 직접 적은 계약: 고객사 단가도 여기서 고침
  let newId = Math.min(0, ...Object.values(c.items).flat().map(r => r.id));
  // added = 견적으로 만든 계약에 직접 추가한 줄 (12-22 사용자). 견적에서 온 줄과 달리 품목·고객사 단가도 적고 지울 수 있음
  const newRow = () => ({ id: --newId, data: {}, subs: {}, ...(free ? {} : { added: true }) });
  let region = ''; // 설치비에서 보고 있는 지역 칸 (metro·local·jeju), 'all' = 전체
  const picked = new Set(); // 체크한 줄 (12-22 사용자): 있으면 그 줄만 다시 계산
  let startSync = isNew; // 적용 시작일은 계약일을 따라감. 시작일을 직접 고치면 멈춤
  let bizSync = isNew && !c.biz.length; // 직접 등록은 고른 계약 항목에 맞춰 사업 구분도 켜짐. 직접 누르면 멈춤
  let edit = isNew || (!!open && canEdit()), cur = c.sections.includes(open) ? open : c.sections[0] || '', dirty = false, busy = false;
  const touch = () => { dirty = true; };
  for (const k of c.sections) { c.chains[k] ||= { structure: 'seq', tiers: [] }; c.items[k] ||= []; }
  /* 택배비 추가비용 (12-24 사용자): 제주·도서 운임처럼 택배비에 더 붙는 금액. 저장은 택배비 행으로 하고(claim = 협력사 청구 금액) 화면에서만 따로 둠.
     구조와 협력사는 택배비를 그대로 따라감. v275 까지 택배비 표에 적은 "기타비용" 행도 여기에 보임 */
  const FEE = 'parcel_fee', SUPPLY = 'claim_supply'; // 공급가액 = 부가합계 ÷ 1.1. 저장하지 않고 보여 주기만 (12-24 사용자)
  const isFee = r => r.fee || !empty(r.data.claim) || ['settle', 'item'].some(k => String(r.data[k] ?? '').replace(/\s/g, '').includes('기타비용'));
  const allParcel = c.items.parcel || [], oldFee = allParcel.filter(isFee);
  if (c.sections.includes('parcel')) { c.items.parcel = allParcel.filter(r => !isFee(r)); c.items[FEE] = oldFee; }
  Object.defineProperty(c.chains, FEE, { get: () => c.chains.parcel });
  c.defs = c.defs.map(d => d.key === 'parcel' ? { ...d, cols: d.cols.filter(x => x.key !== 'claim') } : d);
  c.grade_keys = { ...c.grade_keys, parcel: (c.grade_keys.parcel || []).filter(k => k !== 'claim'), [FEE]: ['claim', 'settle'] };
  c.price_keys = { ...c.price_keys, [FEE]: ['fee', ...['work', 'pack'].filter(k => oldFee.some(r => !empty(r.data[k]) || r.subs?.[k]?.some(v => !empty(v))))] };
  const feeDef = { key: FEE, label: '택배비 추가비용', cols: [{ key: 'claim', label: '기타비용 (부가합계)', type: 'num' }, { key: SUPPLY, label: '기타비용 (공급가액)', type: 'num' }, ...(oldFee.some(r => !empty(r.data.item)) ? [{ key: 'item', label: '품목명', type: 'text' }] : []), { key: 'settle', label: '정산등급', type: 'text' },
    ...c.defs.find(d => d.key === 'parcel').cols.filter(x => c.price_keys[FEE].includes(x.key)).map(x => x.key === 'fee' ? { ...x, label: '단가 (부가세 별도)' } : x)] };
  /** 단가 표의 차례: 택배비 바로 뒤에 택배비 추가비용 */
  const tables = () => c.sections.flatMap(k => k === 'parcel' ? [k, FEE] : [k]);
  /** 저장할 때는 다시 택배비 행으로 */
  const rowsOf = k => k === 'parcel' ? [...c.items.parcel, ...c.items[FEE]] : c.items[k];
  const def = k => k === FEE ? feeDef : c.defs.find(d => d.key === k);
  const head = (k, col) => c.labels[k]?.[col.key] || col.label;
  const tiersOf = k => { const t = c.chains[k].tiers.map(x => (x || '').trim()); while (t.length && !t[t.length - 1]) t.pop(); return t; };

  /* 단가 규칙 (12-22 사용자): 기준 업체 단가 × 비율로 하불 단가를 자동 계산.
     규칙대로 들어 있는 칸과 빈 칸만 따라 바뀌고, 직접 고친 칸은 그대로 둠 */
  c.rules ||= {};
  /** 기타비용(공급가액). 부가합계가 없으면 null */
  const supplyOf = r => n(r.data.claim) == null ? null : Math.round(n(r.data.claim) / 1.1);
  const cell = (r, key, t) => t ? r.subs?.[key]?.[t - 1] : r.data[key];
  const setCell = (r, key, t, v) => {
    if (!t) { // 계약사 단가에 규칙이 있는 것은 택배비 추가비용뿐
      r.data[key] = v ?? '';
      const sum = c.price_keys[FEE].map(x => n(r.data[x])).filter(x => x != null);
      r.data.total = sum.length ? sum.reduce((a, b) => a + b, 0) : '';
      return;
    }
    const arr = ((r.subs ||= {})[key] ||= []);
    while (arr.length < TIERS) arr.push(null);
    arr[t - 1] = v;
  };
  /** 규칙을 나누는 단위: 보통은 단가 칸마다, 양중비외 실비는 줄의 구분(사다리차·계단배송비·통행료 …)마다 (12-24 사용자) */
  const ruleKinds = k => c.rule_kinds[k] || c.price_keys[k].map(key => ({ key, label: head(k, def(k).cols.find(x => x.key === key)), cols: [key], words: '' }));
  /** 이 줄의 단가 칸 key 에 쓰는 규칙 이름. 층당·내림 칸은 그 칸의 규칙, 청구단가는 구분(없으면 품목명)에 맞는 규칙 */
  const kindOf = (k, key, r) => {
    const list = c.rule_kinds[k];
    if (!list || key !== 'price') return key;
    const text = String(r?.data.kind || r?.data.item || '').replace(/\s/g, '');
    return (list.find(x => x.words && new RegExp(x.words).test(text)) || { key }).key;
  };
  /** 단가 칸 key(수도권·지방권·제주권)에서 t차 협력사에 맞는 규칙과 기준 단계(b)·기준 칸(from).
     다른 지역을 기준으로 한 규칙(12-22 사용자: 지방권 설치팀 = 수도권 설치팀)이 먼저, 그다음 가까운 위 단계의 업체 */
  const ruleAt = (k, key, t, row) => {
    if (k === FEE) { // 택배비 추가비용은 단계마다: 기타비용(공급가액)이나 앞 단계 단가에 몇 %를 더하거나 뺌 (12-24 사용자). 계약마다 따로
      const r = key === 'fee' && t <= tiersOf(k).length && (t || !row || row.added || c.free) ? c.chains.parcel.fee_rules?.[t] : null;
      return r ? { rate: 100 + r.rate, plus: r.rate, round: r.round, b: r.base === 'supply' ? 0 : r.base, from: r.base === 'supply' ? 'claim' : key } : null;
    }
    const names = [c.contract_name, ...tiersOf(k)].map(plainName);
    if (!names[t]) return null;
    const mine = (c.rules[k]?.[kindOf(k, key, row)] || []).filter(x => plainName(x.target) === names[t]).map(x => x.base_col === key ? { ...x, base_col: '' } : x);
    for (const r of mine.filter(x => x.base_col)) {
      const b = plainName(r.base) === names[t] ? t : names.indexOf(plainName(r.base)); // 같은 업체면 같은 단계
      if (b >= 0) return { ...r, b, from: r.base_col };
    }
    for (let b = t - 1; b >= 0; b--) {
      const r = names[b] && mine.find(x => !x.base_col && plainName(x.base) === names[b]);
      if (r) return { ...r, b, from: key };
    }
    return null;
  };
  /** 다른 칸을 기준으로 삼는 칸이 뒤에 오게 한 계산 순서. 서로 물리는 규칙은 서버가 막음 */
  const calcOrder = k => {
    const out = [], visit = (key, path) => {
      if (out.includes(key) || path.includes(key)) return;
      ruleKinds(k).filter(x => x.cols.includes(key)).forEach(x => (c.rules[k]?.[x.key] || []).forEach(r => r.base_col && visit(r.base_col, [...path, key])));
      out.push(key);
    };
    c.price_keys[k].forEach(key => visit(key, []));
    return out;
  };
  const known = v => n(v) ?? (empty(v) ? null : String(v)); // 숫자 또는 '실비청구' 같은 글자
  /** 규칙의 기준 단가. 다른 칸에서는 숫자만 가져오고, 고객사 단가가 없는 칸은 채우지 않음 */
  const baseOf = (r, key, rule, get = cell) => {
    if (rule.from === 'claim') return supplyOf(r);
    if (!rule.from || rule.from === key) return known(get(r, key, rule.b));
    return empty(r.data[key]) ? null : n(get(r, rule.from, rule.b));
  };
  /** 줄마다 맞는 규칙: 사용자가 정한 단가 규칙이 먼저, 없으면 엑셀에서 많이 쓴 값 */
  // 기본값은 주는 업체(바로 위 단계) 단가를 이어받음: 1차에 단가 규칙이 있으면 2차부터는 그 1차 단가를 따라감 (규칙이 없으면 모두 고객사 단가와 같음)
  const ruleFor = (k, r, key, t) => ruleAt(k, key, t, r) || (tiersOf(k)[t - 1] ? usualRule(k, r.data, payer(c.chains[k].structure, t)) : null);
  const byRule = (r, key, rule, t, get) => {
    const v = rule ? baseOf(r, key, rule, get) : null;
    if (v == null) return null;
    if (rule.usual) return t > 1 && rule.cap != null && typeof v === 'number' ? Math.min(v, rule.cap) : v;
    return typeof v === 'number' ? ruleValue(key, v, rule) : v; // '실비청구' 같은 글자는 비율을 곱하지 않고 그대로
  };
  /** 규칙으로 채우는 첫 단계. 계약사(고객사) 단가까지 채우는 것은 택배비 추가비용뿐 */
  const firstTier = k => k === FEE ? 0 : 1;
  /** fn 으로 단가·협력사·규칙을 바꾼 뒤 규칙 칸을 다시 계산. rows 를 주면 그 줄만 */
  function withRules(k, fn, rows, alone) {
    if (k === 'parcel' && !rows && !alone && c.items[FEE]) return withRules(FEE, () => withRules(k, fn, undefined, true)); // 협력사를 같이 쓰는 추가비용 표도 함께
    const keys = calcOrder(k), was = new Map(), first = firstTier(k);
    for (const r of rows || c.items[k]) was.set(r, keys.map(key => Array.from({ length: TIERS + 1 }, (_, t) => {
      const v = cell(r, key, t), rule = t < first ? null : ruleFor(k, r, key, t);
      return { v, rule, base: rule && baseOf(r, key, rule), derived: !empty(v) && rule != null && known(v) === byRule(r, key, rule, t) };
    })));
    fn();
    const order = calcOrder(k); // fn 이 규칙을 바꿨을 수 있음
    for (const r of rows || c.items[k]) order.forEach(key => {
      for (let t = first; t <= TIERS; t++) {
        const old = was.get(r)?.[keys.indexOf(key)][t] || {}, v = cell(r, key, t), rule = ruleFor(k, r, key, t);
        if ((empty(v) ? '' : String(v)) !== (empty(old.v) ? '' : String(old.v))) continue; // 방금 직접 적은 칸
        if (!rule) { if (old.derived) setCell(r, key, t, null); continue; }
        if (!old.derived && (!empty(v) || (JSON.stringify(rule) === JSON.stringify(old.rule) && baseOf(r, key, rule) === old.base))) continue;
        setCell(r, key, t, byRule(r, key, rule, t));
      }
    });
  }
  /* 배송구분 청구율·양중비외 실비는 설치비의 계약 구조를 그대로 따라감 (12-22 사용자). [따로 정하기]를 누른 항목(apart)만 예외.
     이미 다르게 저장된 계약은 몰래 바꾸지 않고 따로 정한 것으로 봄 */
  /* 설치팀 수수료율 (12-31 사용자): 고객사 계약마다 권역별로 정하고, 설치팀 단가 옆에 수수료를 뺀 실지급액을 보여 줌. 손익도 실지급액으로.
     비어 있으면 0%로 보지 않고 "수수료율 없음" */
  const isCrew = name => !!name && (plainName(name).includes('설치팀') || (c.crew_names || []).some(x => plainName(x) === plainName(name)));
  const crewRate = key => { const v = c.chains.install?.crew_rates?.[key]; return empty(v) ? null : Number(v); };
  const crewNet = (key, v) => crewRate(key) == null || n(v) == null ? null : Math.round(n(v) * (100 - crewRate(key))) / 100;
  const FOLLOW = ['delivery', 'extra'];
  const same = (a, b) => c.chains[a].structure === c.chains[b].structure && JSON.stringify(tiersOf(a)) === JSON.stringify(tiersOf(b));
  const apart = new Set(c.sections.includes('install') ? FOLLOW.filter(k => c.sections.includes(k) && tiersOf(k).length && !same(k, 'install')) : []);
  const follows = k => FOLLOW.includes(k) && c.sections.includes(k) && c.sections.includes('install') && !apart.has(k);
  const syncFollow = () => FOLLOW.filter(follows).forEach(k => withRules(k, () => { c.chains[k] = structuredClone(c.chains.install); }));
  if (isNew) syncFollow();
  if (isNew && canEdit()) tables().forEach(k => { const list = c.items[k]; c.items[k] = []; withRules(k, () => { c.items[k] = list; }); }); // 견적에서 온 단가의 빈 칸 채우기

  /* 계약서 첨부 (2027-01-02 사용자). 등록 전에는 들고 있다가 [계약 등록] 뒤 올리고, 등록한 계약은 [수정]을 누르지 않아도 바로 올림.
     draw() 가 화면을 다시 그려도 고른 파일이 남도록 칸은 한 번만 만들어 옮겨 붙임 */
  const filesCard = canEdit() ? document.createElement('section') : null;
  let shots = null;
  if (filesCard) {
    filesCard.className = 'card';
    filesCard.innerHTML = `<div class="ct-side"><div class="card-b ct-files"></div>${isNew ? '' : '<div class="ct-send"></div>'}</div>`;
    if (!isNew) sendBox(filesCard.querySelector('.ct-send'), c);
    shots = photoBox(filesCard.querySelector('.ct-files'), { name: `${c.customer_name || '새 계약'} 계약서`, at: isNew ? null : `/contracts/${c.id}/files`, one: '/contract-files', title: '계약서', tip: '계약을 등록·수정하는 사람만 볼 수 있습니다.' }, () => {});
  }

  const leaveOk = () => (!dirty && !shots?.waiting()) || confirm('저장하지 않은 내용이 있습니다. 나갈까요?');
  const onLink = e => {
    if (!page.isConnected) { off(); return; }
    const a = e.target.closest?.('a[href^="#/"]');
    if (a && !leaveOk()) { e.preventDefault(); e.stopPropagation(); }
  };
  const onUnload = e => { if (page.isConnected && (dirty || shots?.busy || shots?.waiting())) e.preventDefault(); };
  const off = () => { document.removeEventListener('click', onLink, true); window.removeEventListener('beforeunload', onUnload); };
  document.addEventListener('click', onLink, true);
  window.addEventListener('beforeunload', onUnload);
  const reload = async () => { dirty = false; const next = await api(`/contracts/${c.id}`); off(); detail(page, actions, next); };

  function drawActions() {
    actions.innerHTML = `<a class="btn" href="#/contracts" style="text-decoration:none">목록</a>
      ${edit ? `${isNew ? '' : '<button type="button" class="btn" data-cancel>취소</button>'}<button type="button" class="btn primary" data-save>${isNew ? '계약 등록' : '저장'}</button>` : `
      ${can('contract.delete') ? '<button type="button" class="btn" data-del>삭제</button>' : ''}
      ${can('contract.edit') && c.state === 'expired' ? '<button type="button" class="btn primary" data-renew>연장</button>' : ''}
      ${can('contract.edit') && (c.ended || c.state !== 'ended') ? `<button type="button" class="btn" data-end>${c.ended ? '종료 취소' : '계약 종료'}</button>` : ''}
      ${free && canEdit() ? `<a class="btn" href="#/contract-new/direct/${c.id}" style="text-decoration:none">복사해 새 계약</a>` : ''}
      ${canEdit() ? '<button type="button" class="btn primary" data-edit>수정</button>' : ''}`}`;
    const on = (k, fn) => actions.querySelector(`[data-${k}]`)?.addEventListener('click', fn);
    on('save', save);
    on('edit', () => { edit = true; syncFollow(); draw(); });
    on('cancel', () => { if (leaveOk()) reload().catch(fail); });
    on('renew', () => renew({ ...c, end_date: c.last_end }, c.today, reload));
    on('end', async () => {
      if (!confirm(c.ended ? '이 계약을 다시 진행중으로 되돌릴까요?' : c.state === 'expired' ? EXPIRED_TEXT : '이 계약을 지금 종료할까요? 목록의 [종료]에서 계속 볼 수 있습니다.')) return;
      try { await api(`/contracts/${c.id}/end`, { method: 'POST', body: { ended: !c.ended } }); await reload(); } catch (e) { fail(e); }
    });
    on('del', async () => {
      if (!confirm(`${c.customer_name} 계약(${c.biz.join('·') || c.title})을 지울까요? 적어 둔 하불 단가와 첨부한 계약서도 함께 지워집니다.${c.prev ? `\n이전 계약(${period(c.prev)})의 종료일은 그대로 남습니다.` : ''}`)) return;
      try { await api(`/contracts/${c.id}`, { method: 'DELETE' }); toast('지웠습니다.'); location.hash = '#/contracts'; } catch (e) { fail(e); }
    });
  }

  const opts = list => list.map(p => `<option value="${esc(p)}">`).join('');
  function draw() {
    drawActions();
    const text = (l, v) => `<div class="field">${l}<span class="ct-v">${v || '—'}</span></div>`;
    const quote = c.quote ? `${esc(c.quote.quote_no)} (${c.quote.revision}차, ${esc(c.quote.quote_date)})` : '';
    page.innerHTML = `
    ${isNew ? free ? '<div class="notice navy"><span>① 고객사와 계약사를 적고 ② 계약 항목을 고른 뒤 ③ 협력사와 단가를 적고 [계약 등록]을 누르세요.</span></div>' : '<div class="notice navy"><span>확정 견적의 고객사 단가를 그대로 가져왔습니다. ① 항목별 협력사를 정하고 ② 하불 단가를 적은 뒤 [계약 등록]을 누르세요. 견적에 없는 행은 단가 표 아래 [+ 행 추가]로 넣습니다.</span></div>' : ''}
    ${c.next ? `<div class="notice"><span><a href="#/contracts/${c.next.id}">새 계약(${esc(period(c.next))})</a>으로 바뀐 이전 계약입니다.</span></div>` : ''}
    ${!isNew && c.state === 'expired' ? `<div class="notice"><span>${c.renewals.length ? `${c.renewals.length}차 연장이` : '계약 기간이'} ${esc(c.last_end)}에 끝났습니다. 계속하는 계약이면 위 [연장], 끝난 계약이면 [계약 종료]를 누르세요.</span></div>` : ''}
    <section class="card"><div class="card-h"><h2>계약 정보</h2>${isNew ? '' : pill(c)}</div>
      <form class="card-b" data-head onsubmit="return false"><div class="grid g3">
        ${edit && free ? `<label class="field">고객사<input class="inp" name="customer_name" list="ct-cust" data-known="customer" data-was="${esc(was)}" value="${esc(c.customer_name)}" maxlength="100" autocomplete="off" placeholder="이름을 적어 찾기"></label>
        <label class="field">계약사<input class="inp" name="contract_name" list="ct-all" data-known="carrier" data-was="${esc(was)}" value="${esc(c.contract_name)}" maxlength="100" autocomplete="off" placeholder="고객사와 계약한 회사"></label>
        ` : `${text('고객사', `<b>${esc(c.customer_name)}</b>`)}${text('계약사', `<b>${esc(c.contract_name)}</b>`)}`}
        ${edit ? '<div class="field" style="grid-column:1/-1;order:-1">사업 구분 (여러 개 고를 수 있습니다)<div class="q-chips" data-biz></div></div>' : text('사업 구분', bizTags(c.biz))}
        ${edit ? `<label class="field">계약일<input class="inp" type="date" name="contract_date" value="${esc(c.contract_date || '')}"></label>
        <label class="field">적용 시작일<input class="inp" type="date" name="start_date" value="${esc(c.start_date)}" required></label>
        <div class="field">계약 년수 · 종료일<div class="ct-term"><select class="inp" name="term" aria-label="계약 년수">${[['', '계속 (종료일 없음)'], ...YEARS.map(y => [String(y), `${y}년`]), ['date', '직접 입력']].map(([v, l]) => `<option value="${v}"${termOf(c) === v ? ' selected' : ''}>${l}</option>`).join('')}</select><input class="inp" type="date" name="end_date" value="${esc(c.end_date || '')}" aria-label="종료일"></div></div>`
        : `${text('계약일', c.contract_date ? `${esc(c.contract_date)}${since(c, c.today) ? ` <span class="sub">(${since(c, c.today)} 지남)</span>` : ''}` : '')}${text('적용 기간', `${esc(period(c))}${c.renewals.length ? `<br><span class="sub">원래 종료일 ${esc(c.end_date)}, ${renewText(c).map(esc).join(', ')}</span>` : ''}`)}`}
        ${edit ? '<div class="field" data-renewals></div>' : ''}
        ${free ? isNew ? '' : text('바탕 견적', '없음 (직접 등록)') : text('바탕 견적', c.quote && can('quote.view') ? `<a href="#/quotes/${c.quote.id}">${quote}</a>` : quote)}
        ${!edit && c.title && c.title !== c.biz.join('·') ? text(free ? '기존 제목' : '견적 제목', esc(c.title)) : ''}
        ${c.prev ? text('이전 계약', `<a href="#/contracts/${c.prev.id}">${esc(period(c.prev))}</a>`) : ''}
        ${isNew && c.replaceable.length ? `<label class="field" style="grid-column:span 2">대체할 이전 계약<select class="inp" name="replace_id"><option value="">대체하지 않음 (이전 계약도 계속 진행)</option>${c.replaceable.map(o => `<option value="${o.id}"${o.id === c.replace_id ? ' selected' : ''}>${esc(o.biz.join('·') || o.title)}${o.title !== o.biz.join('·') ? ` · ${esc(o.title)}` : ''} · ${esc(period(o))}</option>`).join('')}</select><span class="sub" style="font-weight:400">${c.replace_id ? '' : `진행 중인 이전 계약이 ${c.replaceable.length}건 있습니다. 갱신이면 골라 주세요. `}고르면 이전 계약은 새 계약 시작 전날에 끝납니다.</span></label>` : ''}
        </div>
        ${edit ? `<label class="field">메모 (계약을 보는 직원 모두에게 보입니다. 하불 단가는 적지 마세요)<textarea class="inp" name="memo" maxlength="1000" style="min-height:56px">${esc(c.memo || '')}</textarea></label>` : c.memo ? `<div class="field">메모<span class="ct-v" style="white-space:pre-line">${esc(c.memo)}</span></div>` : ''}
      </form></section>
    ${edit && free ? '<section class="card"><div class="card-h"><h2>계약 항목</h2><span class="sub">누르면 추가되고, 한 번 더 누르면 빠집니다</span></div><div class="card-b"><div class="q-chips" data-pick></div></div></section>' : ''}
    <section class="card"><div class="card-h"><h2>계약 구조</h2><span class="sub">${edit ? '동급은 같은 단계라는 뜻입니다. 예) 2-3차 동급 = 2차와 3차 모두 1차에게 받음' : '왼쪽 업체가 오른쪽 업체에 맡깁니다. 동급끼리는 바로 위의 같은 업체에게 받습니다'}</span></div><div class="scroll-x" data-chains></div>
      ${edit ? '<div class="card-b" data-copy-box><div><button type="button" class="btn sm" data-copy>첫 행을 모든 항목에 똑같이</button></div></div>' : ''}</section>
    <section class="card"><div class="card-h"><h2>계약 단가</h2><span class="sub">VAT 별도 (단위 : 원)</span></div>
      <div class="card-b" style="padding-bottom:16px"><div class="ct-top"><div class="q-chips" data-chips></div>${edit ? `<button type="button" class="btn primary" data-save2>${isNew ? '계약 등록' : '저장'}</button>` : ''}</div></div><div data-prices></div></section>
    ${edit ? Object.entries(c.grade_words).map(([k, list]) => `<datalist id="ct-g-${k}">${opts(list)}</datalist>`).join('') : ''}
    <datalist id="ct-partners">${opts([...new Set([...c.partners, ...(c.all_partners || [])])])}</datalist>
    ${edit && free ? `<datalist id="ct-cust">${opts(c.customers)}</datalist><datalist id="ct-all">${opts(c.all_partners)}</datalist>` : ''}`;
    if (filesCard) page.querySelector('section.card').after(filesCard);
    const f = page.querySelector('[data-head]');
    // 년수를 고르면 종료일은 시작일을 따라가고, [직접 입력]일 때만 날짜를 적음
    const syncTerm = () => {
      const term = f.elements.term?.value, end = f.elements.end_date;
      if (term == null) return;
      if (term !== 'date') end.value = c.end_date = term ? endAfter(c.start_date, Number(term)) : '';
      end.readOnly = term !== 'date';
      end.hidden = term === '';
      drawRenewals();
    };
    syncTerm();
    if (edit) drawBiz();
    f.oninput = e => {
      if (e.target.name !== 'term') c[e.target.name] = e.target.value;
      touch();
      if (e.target.name === 'start_date') startSync = isNew && c.start_date === c.contract_date;
      if (e.target.name === 'contract_date' && startSync && c.contract_date) f.elements.start_date.value = c.start_date = c.contract_date;
      syncTerm();
    };
    if (edit && free) {
      const el = f.elements.contract_name;
      let old = c.contract_name;
      el.onchange = () => {
        const name = el.value;
        // 이전 이름의 규칙으로 채운 칸을 알아보려고 잠깐 되돌렸다가 바꿈
        c.sections.forEach(k => { c.contract_name = old; withRules(k, () => { c.contract_name = name; }); });
        old = c.contract_name = name;
        drawChains(); drawPrices();
      };
      drawPick();
    }
    drawChains();
    drawPrices();
    page.querySelector('[data-save2]')?.addEventListener('click', save);
    page.querySelector('[data-copy]')?.addEventListener('click', () => {
      const from = c.chains[c.sections[0]];
      const rest = c.sections.slice(1).filter(k => !follows(k));
      if (rest.some(k => tiersOf(k).length) && !confirm('다른 항목에 적힌 협력사도 첫 행과 똑같이 바뀝니다. 바꿀까요?')) return;
      rest.forEach(k => withRules(k, () => { c.chains[k] = { ...structuredClone(from), fee_rules: c.chains[k].fee_rules, crew_rates: c.chains[k].crew_rates }; }));
      syncFollow();
      touch(); drawChains(); drawPrices();
    });
  }

  /** 자동연장 년수 (12-24 사용자). 다음 연장은 하나만 미리 정하고, 그 연장이 끝나면 다시 정함 */
  function drawRenewals() {
    const box = page.querySelector('[data-renewals]');
    box.hidden = !c.end_date;
    if (!c.end_date) return;
    const next = !c.renewals.length || (c.state === 'expired' && c.renewals.length < 20), list = next ? [...c.renewals, 0] : c.renewals;
    const texts = renewText(c), hint = texts.length ? texts.join(', ') : '종료일이 지나면 연장할지 다시 안내합니다';
    box.innerHTML = `종료일 뒤 자동연장<div class="ct-term">${list.map((v, i) => `<select class="inp" data-rn="${i}" aria-label="${i + 1}차 자동연장 년수">${i === list.length - 1 ? '<option value="0">연장 안 함</option>' : ''}${YEARS.map(y => `<option value="${y}"${y === v ? ' selected' : ''}>${i + 1}차 ${y}년</option>`).join('')}</select>`).join('')}</div><span class="sub" style="font-weight:400">${esc(hint)}</span>`;
    box.querySelectorAll('[data-rn]').forEach(s => s.onchange = () => {
      const i = Number(s.dataset.rn), v = Number(s.value);
      if (v) c.renewals[i] = v; else c.renewals.splice(i);
      touch(); drawRenewals();
      box.querySelector(`[data-rn="${i}"]`)?.focus();
    });
  }

  /** 직접 등록: 계약에 넣을 항목 고르기 */
  function drawBiz() {
    if (bizSync) c.biz = Object.keys(c.biz_types).filter(b => c.biz_types[b].some(k => c.sections.includes(k)));
    const box = page.querySelector('[data-biz]');
    box.innerHTML = Object.keys(c.biz_types).map(b => `<button type="button" class="q-chip" data-b="${b}" aria-pressed="${c.biz.includes(b)}">${b}</button>`).join('');
    box.querySelectorAll('[data-b]').forEach(el => el.onclick = () => {
      const b = el.dataset.b, on = !c.biz.includes(b);
      c.biz = Object.keys(c.biz_types).filter(x => x === b ? on : c.biz.includes(x));
      bizSync = false;
      touch(); drawBiz();
      box.querySelector(`[data-b="${b}"]`).focus();
    });
  }
  function drawPick() {
    const box = page.querySelector('[data-pick]');
    box.innerHTML = c.defs.map(d => `<button type="button" class="q-chip${c.sections.includes(d.key) ? ' on' : ''}" data-k="${d.key}" aria-pressed="${c.sections.includes(d.key)}">${c.sections.includes(d.key) ? '' : '+ '}${esc(d.label)}</button>`).join('');
    box.querySelectorAll('[data-k]').forEach(b => b.onclick = () => {
      const k = b.dataset.k, i = c.sections.indexOf(k);
      if (i >= 0) {
        if (rowsOf(k).some(filled) && !confirm(`${def(k).label}에 적은 단가를 계약에서 뺄까요?`)) return;
        c.sections.splice(i, 1); delete c.items[k]; delete c.chains[k]; delete c.remarks[k];
        if (k === 'parcel') delete c.items[FEE];
        if (cur === k || (k === 'parcel' && cur === FEE)) cur = c.sections[0] || '';
      } else {
        c.sections.push(k); c.items[k] = [newRow()]; if (k === 'parcel') c.items[FEE] = []; c.chains[k] = { structure: 'seq', tiers: [] }; cur = k;
      }
      syncFollow(); touch(); drawBiz(); drawPick(); drawChains(); drawPrices();
    });
  }
  const filled = r => Object.values(r.data).some(v => !empty(v)) || Object.values(r.subs || {}).flat().some(v => !empty(v));

  /** 기타 정산의 기본 구조 (2027-01-02 사용자 "계약구조에서도 기타정산의 기본 계약구조를 만들었으면 해"). 단가는 건마다 달라 업체만 정함. 정하지 않으면 첫 항목의 구조로 채움 */
  const etcRow = (etc, most) => !etc ? (edit ? `<tr><td><b>기타 정산</b></td><td colspan="${most + 2}"><span class="sub">정하지 않음. 첫 항목의 구조로 채웁니다.</span> <button type="button" class="btn sm" data-etc-on>기본 구조 정하기</button></td></tr>` : '')
    : `<tr><td><b>기타 정산</b>${edit ? '<br><button type="button" class="ct-link" data-etc-off>정하지 않기</button>' : ''}</td><td>순차하불</td><td>${esc(c.contract_name)}</td>${Array.from({ length: most }, (_, i) => `<td>${edit ? `<input class="inp sm" list="ct-partners" data-known="carrier" data-was="${esc(was)}" data-e="${i}" value="${esc(etc.tiers[i] || '')}" maxlength="100" autocomplete="off" aria-label="기타 정산 ${i + 1}차 협력사" style="min-width:112px">` : esc(etc.tiers[i] || '')}</td>`).join('')}</tr>`;
  function drawChains() {
    const box = page.querySelector('[data-chains]'), copy = page.querySelector('[data-copy-box]');
    if (copy) copy.hidden = c.sections.length < 2;
    if (!c.sections.length) { box.innerHTML = '<div class="empty">위에서 계약 항목을 먼저 고르세요.</div>'; return; }
    const etc = c.chains.etc, most = edit ? TIERS : Math.max(0, ...[...c.sections, ...(etc ? ['etc'] : [])].map(k => tiersOf(k).length));
    box.innerHTML = `<table class="t ct-chain"><thead><tr><th>항목</th><th>정산구조</th><th>계약사</th>${Array.from({ length: most }, (_, i) => `<th>${i + 1}차 협력사</th>`).join('')}</tr></thead><tbody>
      ${c.sections.map(k => `<tr${edit && follows(k) ? ' class="follow"' : ''}><td><b>${esc(def(k).label)}</b>${edit && FOLLOW.includes(k) && c.sections.includes('install') ? `<br><button type="button" class="ct-link" data-follow="${k}">${follows(k) ? '설치비와 같음 · 따로 정하기' : '설치비에 맞추기'}</button>` : ''}</td>
        <td>${edit ? `<select class="inp sm" data-st="${k}" aria-label="${esc(def(k).label)} 정산구조" style="min-width:116px"${follows(k) ? ' disabled' : ''}>${Object.entries(c.structures).map(([v, l]) => `<option value="${v}"${c.chains[k].structure === v ? ' selected' : ''}>${l}</option>`).join('')}</select>` : esc(c.structures[c.chains[k].structure])}</td>
        <td>${esc(c.contract_name)}</td>
        ${Array.from({ length: most }, (_, i) => `<td>${edit ? `<input class="inp sm" list="ct-partners" data-known="carrier" data-was="${esc(was)}" data-t="${k}" data-i="${i}" value="${esc(c.chains[k].tiers[i] || '')}" maxlength="100" autocomplete="off" aria-label="${esc(def(k).label)} ${i + 1}차 협력사" style="min-width:112px"${follows(k) ? ' readonly tabindex="-1"' : ''}>` : esc(c.chains[k].tiers[i] || '')}</td>`).join('')}</tr>`).join('')}${etcRow(etc, most)}</tbody></table>${etc || edit ? '<div class="sub" style="padding:10px 16px">기타 정산은 정산할 때 처음 채우는 기본 구조입니다. 정산 검증에서 건마다 바꿀 수 있고, 거기서 바꿔도 이 계약은 그대로입니다.</div>' : ''}`;
    box.querySelector('[data-etc-on]')?.addEventListener('click', () => { c.chains.etc = { structure: 'seq', tiers: [...tiersOf(c.sections[0])] }; touch(); drawChains(); });
    box.querySelector('[data-etc-off]')?.addEventListener('click', () => { c.chains.etc = null; touch(); drawChains(); });
    box.querySelectorAll('[data-e]').forEach(i => i.onchange = () => { c.chains.etc.tiers[i.dataset.e] = i.value.trim(); touch(); });
    box.querySelectorAll('[data-st]').forEach(s => s.onchange = () => { c.chains[s.dataset.st].structure = s.value; mirror(); touch(); drawPrices(); });
    box.querySelectorAll('[data-t]').forEach(i => i.onchange = () => { withRules(i.dataset.t, () => { c.chains[i.dataset.t].tiers[i.dataset.i] = i.value.trim(); }); mirror(); touch(); drawPrices(); });
    // 표를 다시 그리면 다음 칸으로 넘어가던 커서를 잃으므로 따라가는 줄의 값만 바꿈
    function mirror() {
      syncFollow();
      FOLLOW.filter(follows).forEach(k => {
        box.querySelector(`[data-st="${k}"]`).value = c.chains[k].structure;
        box.querySelectorAll(`[data-t="${k}"]`).forEach(x => { x.value = c.chains[k].tiers[x.dataset.i] || ''; });
      });
    }
    box.querySelectorAll('[data-follow]').forEach(b => b.onclick = () => {
      const k = b.dataset.follow;
      if (follows(k)) apart.add(k);
      else {
        if (tiersOf(k).length && !same(k, 'install') && !confirm(`${def(k).label}의 협력사를 설치비와 똑같이 바꿀까요? 적어 둔 하불 단가는 단계 순서대로 남습니다.`)) return;
        apart.delete(k); syncFollow();
      }
      touch(); drawChains(); drawPrices();
    });
  }

  function drawPrices() {
    page.querySelector('[data-chips]').innerHTML = tables().map((k, i) => `<button type="button" class="q-chip on" data-open="${k}" aria-pressed="${k === cur}"><b>${i + 1}</b>${esc(def(k).label)}<small>${c.items[k].length}행</small></button>`).join('');
    page.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { cur = b.dataset.open; drawPrices(); });
    const box = page.querySelector('[data-prices]');
    if (!cur) { box.innerHTML = `<div class="empty">${edit && free ? '계약 항목을 고르면 단가를 적는 표가 나옵니다.' : '단가가 없습니다.'}</div>`; return; }
    const list = c.items[cur], keys = c.price_keys[cur], tiers = cost ? tiersOf(cur) : [], st = c.chains[cur].structure;
    const own = r => edit && (free || !!r?.added); // 고객사 단가·품목 칸도 고치는 줄
    const open1 = edit && (free || list.some(own));
    const grades = c.grade_keys[cur] || [];
    // 설치비(엑셀 계약단가 모양, 12-22 사용자): 지역마다 1~5단계 단가 뒤에 손익 1~4. 수정 중에는 협력사가 없는 단계도 잠근 칸으로 보여 줌
    const wide = cur === 'install', slots = wide && edit && cost ? Math.max(4, tiers.length) : tiers.length; // 5차 칸은 5차가 있는 계약만: 4차까지의 엑셀 표를 그대로 붙여 넣을 수 있게
    const used = col => (wide && edit ? grades.includes(col.key) || (open1 && !['item', 'spec'].includes(col.key)) : open1 || (edit && grades.includes(col.key))) || list.some(r => !empty(r.data[col.key === SUPPLY ? 'claim' : col.key])); // 공급가액은 저장하지 않으므로 부가합계로 봄
    // 협력사마다 따로 적는 칸 (반영평수, 12-24 사용자). 비우면 고객사와 같음
    const tierKeys = c.tier_keys[cur] || [], allDaily = cur === 'storage' && list.length > 0 && list.every(r => r.data.method === DAILY), perTier = allDaily ? [] : def(cur).cols.filter(x => tierKeys.includes(x.key) && (used(x) || (cost && list.some(r => r.subs?.[x.key]?.some(v => !empty(v))))));
    const info = def(cur).cols.filter(x => !keys.includes(x.key) && !tierKeys.includes(x.key) && x.key !== 'note' && x.key !== 'total' && used(x));
    const every = def(cur).cols.filter(x => (keys.includes(x.key) || x.key === 'total') && used(x));
    // 한 지역씩 적기 (12-22 사용자): 수도권 → 지방권 → 제주권 탭
    const byRegion = wide && slots > 0 && every.length > 1;
    if (byRegion && region !== 'all' && !every.some(x => x.key === region)) region = every[0].key;
    const prices = byRegion && region !== 'all' ? every.filter(x => x.key === region) : every;
    const note = def(cur).cols.filter(x => x.key === 'note' && used(x));
    const steps = (from, make) => Array.from({ length: slots + 1 - from }, (_, i) => make(i + from));
    const crewAt = t => wide && t > 0 && isCrew(tiers[t - 1]), nets = tiers.filter((_, i) => crewAt(i + 1)).length; // 설치팀 단계 (단가 옆에 실지급 칸)
    const split = list => list.flatMap(p => [...steps(0, t => crewAt(t) ? [{ p, t }, { p, t, net: true }] : [{ p, t }]).flat(), ...(wide ? steps(1, t => ({ p, t, m: true })) : [])]);
    // 표의 칸 전체. t: -1 품목 등 설명 칸 / 0 계약사(고객사) 단가 / 1~5 하불 단가. m: 그 단계의 손익 칸
    const layout = list => [...info.map(p => ({ p, t: -1 })), ...split(perTier), ...split(list), ...note.map(p => ({ p, t: -1 }))];
    const pcols = [...split(perTier), ...split(prices)], cols = layout(prices);
    const canType = ({ p, t, m, net }, r) => edit && !m && !net && p.key !== 'total' && p.key !== SUPPLY && (t > 0 ? t <= tiers.length : own(r) || grades.includes(p.key));
    const fmt = (p, v) => empty(v) ? '' : n(v) == null || p.type === 'text' ? String(v) : comma(n(v)) + (p.type === 'pct' ? '%' : '');
    /** 택배비 정산등급은 "세변합-운임타입-계약단가"로 보여 줌. 예) 60-S-2164 (12-24 사용자). 저장하는 값은 운임타입 그대로라 정산 검증의 매칭은 바뀌지 않음.
     *  계약단가는 고객사(계약사) 택배비. 비어 있으면 세변합과 타입만 */
    const gradeText = r => {
      const name = String(r.data.settle ?? '').trim(), size = n(r.data.size);
      if (cur !== 'parcel' || !name || size == null) return name;
      const type = name.replace(new RegExp(`\\s+${size}$`), '');
      return [size, type, n(r.data.fee)].filter(x => x != null).join('-');
    };
    /** 보이는 모양 그대로 적거나 붙여 넣어도 운임타입만 저장 */
    const gradeName = text => cur === 'parcel' ? /^\d+(?:\.\d+)?-(.+)-[\d,]+$/.exec(text.trim())?.[1] ?? text : text;
    /** 한 칸의 값. 청구합계의 하불은 택배비+작업비+합포장비 */
    const val = (r, p, t) => {
      if (p.key === SUPPLY) return n(r.data.claim) == null ? null : supplyOf(r);
      if (t <= 0) return r.data[p.key];
      if (p.key !== 'total') return r.subs?.[p.key]?.[t - 1];
      const v = keys.map(k => n(r.subs?.[k]?.[t - 1])).filter(x => x != null);
      return v.length ? v.reduce((a, b) => a + b, 0) : null;
    };
    /** t차에 적용되는 반영평수. 평 단위로 청구하는 줄만 */
    const areaOf = (r, t) => r.data.method === DAILY ? null : (/평/.test(`${r.data.basis || ''}${r.data.apply || ''}`) || !/plt|파렛|파레|팔레|개(?!월)|ea|박스|box/i.test(`${r.data.basis || ''}${r.data.apply || ''}`)) ? n(t && !empty(r.subs?.area?.[t - 1]) ? r.subs.area[t - 1] : r.data.area) : null;
    /** 손익에 쓰는 금액: 설치팀이 받는 단가는 수수료를 뺀 실지급액 */
    const money = (r, p, t) => crewAt(t) ? crewNet(p.key, val(r, p, t)) : n(val(r, p, t));
    const marginOf = (r, p, t) => {
      if (tierKeys.includes(p.key)) return null;
      const from = payer(st, t), a = tierKeys.length ? areaOf(r, from) : null, b = tierKeys.length ? areaOf(r, t) : null, w = a && b && a !== b ? b / a : 1; // 평수가 다르면 평수까지 곱한 금액으로 비교
      const get = money(r, p, from), raw = money(r, p, t), pay = raw == null ? null : raw * w; return get && pay != null ? (get - pay) / get : null;
    };
    const marginHtml = (r, p, t) => { const m = marginOf(r, p, t); return m == null ? '' : `<small class="${m < 0 ? 'neg' : ''}">${pctText(m)}</small>`; };
    const profitHtml = (r, p, t) => { const m = marginOf(r, p, t); return m == null ? '' : `<b class="${m < 0 ? 'neg' : ''}">${pctText(m)}</b><small class="${m < 0 ? 'neg' : ''}">${comma(Math.round((money(r, p, payer(st, t)) - money(r, p, t)) * 100) / 100)}</small>`; };
    const netHtml = (r, p, t) => n(val(r, p, t)) == null ? '—' : crewRate(p.key) == null ? '<span class="sub o">수수료율 없음</span>' : `<b>${comma(crewNet(p.key, val(r, p, t)))}</b>`;
    const netHead = key => crewRate(key) == null ? '<em>수수료율 없음</em>' : `수수료 ${crewRate(key)}%`;
    const names = [c.contract_name, ...tiers];
    const checks = edit && cost && list.length > 0; // 고른 행만 규칙대로 계산할 때 씀
    [...picked].forEach(r => { if (!list.includes(r)) picked.delete(r); });
    const chosen = () => picked.size ? list.filter(r => picked.has(r)) : list;
    const group = slots > 0;
    const tierName = t => t ? `${t}차` : '계약사';
    const th2 = ({ p, t, m, net }) => net ? `<th class="net">실지급<br><span>${esc(names[t])}<br><span data-net-h="${p.key}">${netHead(p.key)}</span></span></th>` : tierKeys.includes(p.key) ? `<th class="${t ? 'cost' : 'g'} tk" title="${esc(names[t] || '')}">${tierName(t)}</th>` : m ? `<th class="mg${t === 1 ? ' first' : ''}">손익${t}<br><span>${tierName(payer(st, t))}→${t}차</span></th>`
      : `<th class="${t ? 'cost' : 'g'}">${wide ? `${esc(head(cur, p))}${t + 1}` : tierName(t)}<br><span>${wide ? `${tierName(t)}<br>` : ''}${names[t] ? esc(names[t]) : t ? '미입력' : ''}${ruleText(p, t)}</span></th>`;
    const ruleText = (p, t) => {
      const all = edit && t >= firstTier(cur) && keys.includes(p.key) ? list.map(x => ruleAt(cur, p.key, t, x)) : [], r = all.find(Boolean);
      if (!r) return '';
      if (new Set(all.map(x => JSON.stringify(x && [x.b, x.from, x.rate, x.round]))).size > 1) return '<br><em title="행의 구분마다 정한 규칙이 다릅니다">구분별 규칙</em>';
      if (cur === FEE) return `<br><em title="${ROUND[r.round][0]}">${r.from === 'claim' ? '공급가액' : tierName(r.b)}${r.plus ? ` ${r.plus > 0 ? '+' : '−'}${Math.abs(r.plus)}%` : r.from === 'claim' ? ' 그대로' : '와 같음'}</em>`;
      const from = r.from === p.key ? '' : `${esc(head(cur, def(cur).cols.find(x => x.key === r.from)))} `; return `<br><em title="${from}${esc(r.base)} 단가 × ${r.rate}%${p.key === 'pct' ? '' : `, ${ROUND[r.round][0]}`}">${from}${tierName(r.b)}×${r.rate}%</em>`;
    };
    /** 보관비의 센터: 등록된 센터에서만 고름. 등록에 없는 이름이면 알려 줌 */
    const centerCell = (r, x, y, type) => {
      const v = r.data.center || '', lost = v && !c.center_names.includes(v), warn = lost ? '<div class="sub o">센터 등록에 없는 이름</div>' : '';
      return type ? `<input class="inp sm" data-x="${x}" data-center value="${esc(v)}" placeholder="모든 센터" aria-label="${y + 1}번째 행 센터" autocomplete="off" maxlength="200">${warn}` : (esc(v) || '모든 센터') + warn;
    };
    /** 입출고비 청구단위 (2027-01-02 사용자): 파레트면 주문수량 ÷ 1파렛트 적재량 */
    const perCell = (r, x, y, type) => {
      const now = ['파레트', '주문 건'].find(v => v === r.data.per) || '', hint = now ? `<div class="sub">${now === '파레트' ? '주문수량 ÷ 적재량' : '한 주문에 한 번'}</div>` : '';
      return (type ? `<select class="inp sm" data-x="${x}" aria-label="${y + 1}번째 행 청구단위" style="min-width:96px"><option value="">수량</option>${['파레트', '주문 건'].map(v => `<option value="${v}"${now === v ? ' selected' : ''}>${v}</option>`).join('')}</select>` : now || '수량') + hint;
    };
    /** 보관비의 정산방식 (2027-01-02 사용자): 고르지 않으면 월말재고로 계산하고, 정산에서 맞는지 물음 */
    const methodCell = (r, x, y, type) => {
      const now = [DAILY, MONTHLY].find(v => v === r.data.method) || '', hint = now === DAILY ? '<div class="sub">단가 = 1파렛트 하루</div>' : now ? '' : '<div class="sub o">지금은 월말재고로 계산</div>';
      return (type ? `<select class="inp sm" data-x="${x}" aria-label="${y + 1}번째 행 정산방식" style="min-width:112px"><option value="">고르세요</option>${[DAILY, MONTHLY].map(v => `<option${now === v ? ' selected' : ''}>${v}</option>`).join('')}</select>` : now || '안 고름') + hint;
    };
    const stick = p => p.key === 'settle' ? ' stick' : '';
    const recalcText = () => picked.size ? `선택 ${picked.size}행 규칙대로 계산` : '규칙대로 다시 계산';
    const tabs = byRegion ? [...every.map(p => [p.key, head(cur, p), `${list.filter(r => !empty(r.data[p.key])).length}/${list.length}행`]), ['all', '전체', '']].map(([k, l, cnt]) => `<button type="button" class="btn sm${k === region ? ' primary' : ''}" data-region="${k}" aria-pressed="${k === region}">${esc(l)}${cnt ? ` <small>${cnt}</small>` : ''}</button>`).join('') : '';
    // 단가 규칙은 모든 항목에 (12-22 사용자)
    const hasRule = ['', ...tiers].some((_, t) => t >= firstTier(cur) && keys.some(key => list.some(r => ruleAt(cur, key, t, r)))) || (USUAL[cur] && tiers.length);
    const haul = cur === 'transport' && canEdit() && can('transport.amount.purchase') && tiers.length > 1 && list.length > 0;
    const parcel = cur === 'parcel' && canEdit() && can('quote.cost');
    const haulBtn = haul ? '<button type="button" class="btn sm" data-haul>수송 단가에서 가져오기</button>' : parcel ? '<button type="button" class="btn sm" data-parcel>견적 기준에서 가져오기</button>' : '';
    const ruleBar = !edit && haulBtn ? `<span class="ct-rule">${haulBtn}</span>` : edit && cost ? `<span class="ct-rule">${haulBtn}<button type="button" class="btn sm" data-rules>단가 규칙</button>${hasRule ? `<button type="button" class="btn sm" data-recalc>${recalcText()}</button>` : ''}</span>` : '';
    const regionTabs = tabs || ruleBar ? `<div class="ct-region"${tabs ? ' role="group" aria-label="지역"' : ''}>${tabs}${ruleBar}</div>` : '';
    // 수수료율은 설치팀이 계약 구조에 있을 때만. 원가 권한이 없으면 tiers 가 비어 있어 나오지 않음
    const rateBar = !nets ? '' : `<div class="ct-region ct-crew"><b>설치팀 수수료율</b>${every.map(p => `<label>${esc(head(cur, p))} ${edit ? `<input class="inp sm num" data-crew-rate="${p.key}" value="${crewRate(p.key) ?? ''}" inputmode="decimal" autocomplete="off" aria-label="${esc(head(cur, p))} 설치팀 수수료율"> %` : `<b>${crewRate(p.key) == null ? '<span class="sub o">수수료율 없음</span>' : `${crewRate(p.key)}%`}</b>`}</label>`).join('')}<span class="sub">이 고객사에만 적용됩니다. 실지급 = 설치팀 단가 − 단가 × 수수료율${edit ? '. 수수료가 없는 권역은 0을 적으세요' : ''}</span></div>`;
    box.innerHTML = `${gapBar()}${regionTabs}${rateBar}
      ${list.length ? `<div class="scroll-x"><table class="t ct-price${wide ? ' wide' : ''}"><thead>
        <tr>${checks ? `<th class="ck"${group ? ' rowspan="2"' : ''}><input type="checkbox" data-all aria-label="모든 행 선택"></th>` : ''}${info.map(x => `<th class="${stick(x)}"${group ? ' rowspan="2"' : ''}>${esc(head(cur, x))}</th>`).join('')}${perTier.map(p => `<th class="g" colspan="${slots + 1}">${esc(head(cur, p))}</th>`).join('')}${prices.map(p => `<th class="g" colspan="${slots + 1 + nets}">${esc(head(cur, p))}${wide ? ' 단가' : ''}</th>${wide && slots ? `<th class="mg first" colspan="${slots}">${esc(head(cur, p))} 손익</th>` : ''}`).join('')}${note.map(x => `<th${group ? ' rowspan="2"' : ''}>${esc(head(cur, x))}</th>`).join('')}${open1 ? `<th${group ? ' rowspan="2"' : ''}></th>` : ''}</tr>
        ${group ? `<tr>${pcols.map(th2).join('')}</tr>` : ''}</thead><tbody>
        ${list.map((r, y) => `<tr data-y="${y}">${checks ? `<td class="ck"><input type="checkbox" data-pick-row="${y}"${picked.has(r) ? ' checked' : ''} aria-label="${y + 1}번째 행 선택"></td>` : ''}${cols.map((col, x) => {
          const { p, t, m, net } = col, v = p.key === 'settle' ? gradeText(r) : fmt(p, val(r, p, t));
          if (m) return `<td class="mg${t === 1 ? ' first' : ''}" data-c="${x}">${profitHtml(r, p, t)}</td>`;
          if (net) return `<td class="net" data-c="${x}">${netHtml(r, p, t)}</td>`;
          if (t > tiers.length) return `<td class="off" data-c="${x}"></td>`;
          return `<td class="${tierKeys.includes(p.key) ? 'tk ' : ''}${t > 0 ? 'cost' : t === 0 ? 'g' : p.type === 'text' ? `tx${stick(p)}` : ''}" data-c="${x}">${p.key === 'center' ? centerCell(r, x, y, canType(col, r)) : p.key === 'method' ? methodCell(r, x, y, canType(col, r)) : p.key === 'per' ? perCell(r, x, y, canType(col, r)) : canType(col, r) ? `<input class="inp sm${p.type === 'text' ? '' : ' num'}" data-x="${x}"${grades.includes(p.key) ? ` list="ct-g-${p.key}" maxlength="300"${cur === 'parcel' && p.key === 'settle' ? ' style="min-width:136px"' : ''}` : ''} value="${esc(v)}"${t > 0 && tierKeys.includes(p.key) ? ` placeholder="${esc(fmt(p, r.data[p.key]))}"` : ''} aria-label="${y + 1}번째 행 ${esc(head(cur, p))}${t >= 0 ? ` ${esc(names[t])}` : ''}" autocomplete="off">` : t < 0 ? esc(v) : t > 0 && tierKeys.includes(p.key) && !v ? `<span class="sub">${esc(fmt(p, r.data[p.key])) || '—'}</span>` : `<b>${esc(v) || '—'}</b>`}${t > 0 && !wide ? `<span data-m>${marginHtml(r, p, t)}</span>` : ''}</td>`;
        }).join('')}${open1 ? `<td>${own(r) ? `<button type="button" class="btn sm" data-rm="${y}" aria-label="${y + 1}번째 행 삭제" title="행 삭제">×</button>` : ''}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<div class="empty">이 항목에는 단가 행이 없습니다.</div>'}
      <div class="card-b">${edit && USUAL[cur] && tiers.length ? `<div><button type="button" class="btn sm" data-usual>빈 칸을 기본값으로 채우기</button></div><span class="sub">${cur === 'delivery' ? '기본값: 1차는 고객사 청구율과 같고, 2차부터 출발 후 취소와 교환회수는 50%, 설치 후 회수는 150%까지입니다. 이동 설치는 직접 적어 주세요.' : '기본값: 양중비(계단배송비), 사다리차, 내림서비스는 모든 단계가 고객사 단가와 같습니다. 통행료 등 나머지는 직접 적어 주세요.'}</span>` : ''}${edit && cur === 'transport' ? '<span class="sub">하차지와 톤수가 같은데 단가가 다르면 상차지명을 적어 나눠 주세요. 정산 파일의 상차지와 같은 이름이어야 하고, 비우면 모든 상차지에 씁니다.</span>' : ''}${edit && cur === 'storage' ? allDaily ? '<span class="sub">날마다 (전일재고 + 입고 − 출고) ÷ 적재량(올림) = 파렛트 수, 파렛트 수 × 하루 단가로 계산합니다.</span>' : '<span class="sub">정산방식이 월말재고면 월말 재고로 한 달 보관료를, 일별 파레트면 날마다 재고 ÷ 1파렛트 적재량(올림)을 더한 파렛트 수 × 단가로 계산합니다. 일별 파레트의 단가는 1파렛트 하루 값이고 반영평수는 쓰지 않습니다. 반영평수는 파렛트 1개를 몇 평으로 청구할지 정한 값입니다 (예: 0.8). 보관비 정산에서 파렛트 수 × 반영평수 × 단가로 계산합니다. 정산 검증이나 매칭 관리에서 품목에 따로 적은 평수가 있으면 고객사 평수 대신 그 값을 씁니다. 협력사 칸은 고객사와 다를 때만 적으세요. 비우면 고객사와 같은 평수로 계산합니다. 평수가 다르면 손익률도 평수를 곱한 금액으로 계산합니다.</span>' : ''}${edit ? `<div><button type="button" class="btn sm" data-row${list.length >= 300 ? ' disabled' : ''}>+ 행 추가</button></div>${cur === FEE ? '<span class="sub">기타비용(부가합계)에는 택배사가 청구하는 추가 운임을 부가세까지 넣어 적습니다. 공급가액은 부가합계 ÷ 1.1로 저절로 나옵니다. 정산 검증은 부가합계가 같은 행의 정산등급을 가져와 계약사와 1~5차 단가를 넣습니다. 협력사는 택배비의 계약 구조를 따릅니다.</span>' : ''}` : ''}${wide && edit && tiers.length < TIERS ? '<span class="sub">회색 칸은 협력사가 없는 단계입니다. 위 계약 구조에 협력사를 적으면 열립니다.</span>' : ''}${group ? `<span class="sub">${wide ? '손익의 금액은 한 건에 남는 돈,' : '금액 아래'} %는 손익률입니다. (주는 업체가 받는 단가 − 주는 단가) ÷ 받는 단가${nets ? '. 설치팀은 수수료를 뺀 실지급액으로 계산합니다' : ''}${edit ? ' · 엑셀에서 복사한 금액을 칸에 붙여 넣으면 여러 행이 한 번에 들어갑니다' : ''}</span>` : edit ? `<span class="sub">위 계약 구조에 협력사를 적으면 하불 단가 칸이 생깁니다.${free ? ' 엑셀에서 복사한 표를 붙여 넣으면 여러 행이 한 번에 들어갑니다.' : ''}</span>` : ''}</div>`;
    box.querySelectorAll('[data-region]').forEach(b => b.onclick = () => { region = b.dataset.region; drawPrices(); });
    box.querySelector('[data-haul]')?.addEventListener('click', () => haulPrices(chosen()).catch(fail));
    box.querySelector('[data-parcel]')?.addEventListener('click', () => parcelPrices().catch(fail));
    if (!edit) return;
    box.querySelector('[data-usual]')?.addEventListener('click', () => {
      let done = 0;
      list.forEach(r => keys.forEach(key => tiers.forEach((_, i) => {
        const v = empty(cell(r, key, i + 1)) ? byRule(r, key, ruleFor(cur, r, key, i + 1), i + 1) : null;
        if (v != null) { setCell(r, key, i + 1, v); done++; }
      })));
      if (done) { touch(); drawPrices(); }
      toast(done ? `${done}칸을 채웠습니다.` : '기본값으로 채울 빈 칸이 없습니다.');
    });
    box.querySelector('[data-rules]')?.addEventListener('click', () => cur === FEE ? editFeeRules() : editRules(cur));
    box.querySelector('[data-recalc]')?.addEventListener('click', () => {
      // 단가 규칙과 기본값(청구율·실비) 모두. 기준이 되는 단가가 먼저 바뀌면 바뀐 값으로 계산. '실비청구' 같은 글자는 그대로 따라감
      const next = [], order = calcOrder(cur);
      chosen().forEach(r => {
        const now = Object.fromEntries(order.map(key => [key, Array.from({ length: TIERS + 1 }, (_, t) => known(cell(r, key, t)))]));
        order.forEach(key => ['', ...tiers].forEach((_, t) => {
          if (t < firstTier(cur)) return;
          const was = now[key][t], v = byRule(r, key, ruleFor(cur, r, key, t), t, (_, from, b) => now[from][b]);
          if (v == null || v === was) return;
          next.push([r, key, t, v, was != null]);
          now[key][t] = v;
        }));
      });
      const typed = next.filter(x => x[4]).length;
      if (typed && !confirm(`${picked.size ? `선택한 ${picked.size}행의 ` : ''}${byRegion ? '모든 지역에서 ' : ''}규칙과 다른 단가 ${typed}칸이 규칙대로 바뀝니다. 바꿀까요?`)) return;
      withRules(cur, () => next.forEach(([r, key, t, v]) => setCell(r, key, t, v))); // 기준 단가가 없어진 자동 칸은 비움
      if (next.length) { touch(); drawPrices(); }
      toast(next.length ? `${next.length}칸을 규칙대로 맞췄습니다.` : '이미 모두 규칙대로입니다.');
    });

    const all = box.querySelector('[data-all]');
    const syncPicked = () => {
      if (all) { all.checked = picked.size === list.length; all.indeterminate = picked.size > 0 && picked.size < list.length; }
      const b = box.querySelector('[data-recalc]');
      if (b) b.textContent = recalcText();
    };
    box.querySelectorAll('[data-pick-row]').forEach(i => i.onchange = () => { const r = list[i.dataset.pickRow]; if (i.checked) picked.add(r); else picked.delete(r); syncPicked(); });
    if (all) all.onchange = () => { picked.clear(); if (all.checked) list.forEach(r => picked.add(r)); box.querySelectorAll('[data-pick-row]').forEach(i => { i.checked = all.checked; }); syncPicked(); };
    syncPicked();

    const tbody = box.querySelector('tbody');
    const refresh = y => tbody.querySelectorAll(`tr[data-y="${y}"] [data-c]`).forEach(td => {
      const { p, t, m, net } = cols[td.dataset.c];
      if (net) { td.innerHTML = netHtml(list[y], p, t); return; }
      if (m) { td.innerHTML = profitHtml(list[y], p, t); return; }
      if (t > 0 && !wide) td.querySelector('[data-m]').innerHTML = marginHtml(list[y], p, t);
      if (p.key === 'settle') { const i = td.querySelector('input'); if (i && i !== document.activeElement) i.value = gradeText(list[y]); return; }
      if (p.key === SUPPLY) { td.textContent = fmt(p, val(list[y], p, t)); return; }
      if (p.key === 'total') { td.querySelector('b').textContent = fmt(p, val(list[y], p, t)) || '—'; return; }
      const inp = t >= firstTier(cur) && td.querySelector('input'); // 규칙으로 바뀐 칸
      if (inp && tierKeys.includes(p.key)) inp.placeholder = fmt(p, list[y].data[p.key]);
      if (inp && inp !== document.activeElement) inp.value = fmt(p, val(list[y], p, t));
    });
    box.querySelectorAll('[data-crew-rate]').forEach(i => i.oninput = () => {
      const key = i.dataset.crewRate, text = i.value.replace(/[\s%]/g, ''), bad = text !== '' && !(/^\d+(\.\d{1,3})?$/.test(text) && Number(text) <= 100);
      i.classList.toggle('bad', bad);
      if (bad) return;
      c.chains.install.crew_rates = { ...c.chains.install.crew_rates, [key]: text === '' ? null : Number(text) };
      touch();
      box.querySelectorAll(`[data-net-h="${key}"]`).forEach(x => { x.innerHTML = netHead(key); });
      list.forEach((_, y) => refresh(y));
    });
    box.querySelectorAll('[data-crew-rate]').forEach(i => i.onblur = () => { if (i.classList.contains('bad')) { toast('수수료율은 0에서 100 사이의 숫자로 적어 주세요.', true); i.classList.remove('bad'); i.value = crewRate(i.dataset.crewRate) ?? ''; } });
    const put = (y, { p, t }, text) => {
      const raw = (p.key === 'settle' ? gradeName(String(text)) : String(text)).trim(), plain = raw.replace(/[,\s원%]/g, '');
      const v = p.type === 'text' || (p.type === 'any' && !/^\d+(\.\d+)?$/.test(plain)) ? raw : plain;
      if (t <= 0) {
        list[y].data[p.key] = v;
        if ((cur === 'parcel' || cur === FEE) && t === 0) { // 청구합계 = 택배비 + 작업비 + 합포장비
          const sum = keys.map(k => n(list[y].data[k])).filter(x => x != null);
          list[y].data.total = sum.length ? sum.reduce((a, b) => a + b, 0) : '';
        }
        touch();
        return;
      }
      const arr = ((list[y].subs ||= {})[p.key] ||= []);
      while (arr.length < TIERS) arr.push(null);
      arr[t - 1] = v === '' ? null : v;
      touch();
    };
    if (tbody) {
      tbody.querySelectorAll('[data-center]').forEach(el => {
        bindSuggest(el, c.centers, true);
        el.addEventListener('change', () => { // 일부만 적었으면 맞는 센터가 하나일 때 그 이름으로
          const text = el.value.trim(), hit = onePlace(c.centers, text);
          if (text && !hit && !c.center_names.includes(text)) toast(`"${text}"에 맞는 센터를 하나로 정할 수 없습니다. 목록에서 선택해 주세요.`, true);
          if (hit) el.value = hit.name;
          put(Number(el.closest('tr').dataset.y), cols[el.dataset.x], el.value);
        });
      });
      const at = e => { const inp = e.target.closest('[data-x]'); return inp && { inp, y: Number(inp.closest('tr').dataset.y), x: Number(inp.dataset.x) }; };
      tbody.addEventListener('focusin', e => { const a = at(e); if (!a) return; if (cols[a.x].p.key === 'settle') a.inp.value = list[a.y].data.settle ?? ''; a.inp.select?.(); });
      tbody.addEventListener('change', e => { const a = at(e); if (a && ['method', 'per'].includes(cols[a.x].p.key)) { put(a.y, cols[a.x], a.inp.value); drawPrices(); } }); // 정산등급을 고칠 때는 저장된 타입만
      tbody.addEventListener('input', e => { const a = at(e); if (!a) return; if (!['pct', 'text'].includes(cols[a.x].p.type)) liveComma(a.inp); withRules(cur, () => put(a.y, cols[a.x], a.inp.value), [list[a.y]]); refresh(a.y); });
      tbody.addEventListener('focusout', e => {
        const a = at(e); if (!a) return;
        const { p, t } = cols[a.x], v = val(list[a.y], p, t), bad = !['any', 'text'].includes(p.type) && !empty(v) && n(v) == null;
        a.inp.classList.toggle('bad', bad);
        if (!bad) a.inp.value = p.key === 'settle' ? gradeText(list[a.y]) : fmt(p, v);
      });
      tbody.addEventListener('keydown', e => {
        const a = at(e); if (!a || e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault();
        if (own(list[a.y]) && a.y === list.length - 1 && list.length < 300) { list.push(newRow()); touch(); drawPrices(); }
        page.querySelector(`[data-prices] tr[data-y="${a.y + 1}"] [data-x="${a.x}"]`)?.focus();
      });
      tbody.addEventListener('paste', e => {
        const a = at(e), text = e.clipboardData.getData('text/plain').replace(/\r/g, '').replace(/\n+$/, '');
        if (!a || !/[\t\n]/.test(text)) return;
        e.preventDefault();
        const lines = text.split('\n').map(l => l.split('\t'));
        let to = cols.slice(a.x).filter(x => canType(x, list[a.y]) || (x.p.key === SUPPLY && lines.some(l => l[1]?.trim() && Math.abs(n(l[1].replace(/[,\s원]/g, '')) - n((l[0] || '').replace(/[,\s원]/g, '')) / 1.1) < 1))); // 입력할 수 있는 칸에만 차례로. 공급가액까지 복사한 표면 그 칸은 건너뜀
        if (wide) { // 화면과 엑셀의 칸 순서가 같으므로 자리 그대로(한 지역만 보고 있어도 다음 지역까지). 손익 자리에 금액이 오면 손익 없이 복사한 표로 봄
          const full = layout(every).filter(x => !x.net), me = cols[a.x], all = full.slice(full.findIndex(x => x.p === me.p && x.t === me.t && !x.m));
          const isRate = v => { const x = n((v || '').trim().replace(/,/g, '')); return x == null || Math.abs(x) <= 1; };
          to = lines.every(l => l.every((v, dx) => !all[dx]?.m || isRate(v))) ? all : all.filter(x => !x.m);
        }
        let over = 0, shut = 0;
        const others = new Set();
        withRules(cur, () => lines.forEach((line, dy) => {
          if (!list[a.y + dy] && own(list[a.y]) && list.length < 300) list.push(newRow());
          if (!list[a.y + dy]) { over++; return; }
          line.forEach((v, dx) => {
            const col = to[dx];
            if (!col) return;
            if (canType(col, list[a.y + dy])) {
              put(a.y + dy, col, v);
              if (v.trim() && col.t >= 0 && !prices.includes(col.p)) others.add(head(cur, col.p));
            } else if (!col.m && col.t > tiers.length && v.trim()) shut++;
          });
        }));
        drawPrices();
        if (shut) toast(`협력사가 없는 단계의 금액 ${shut}칸은 넣지 않았습니다. 계약 구조에 협력사를 적고 다시 붙여 넣으세요.`, true);
        else if (over) toast(own(list[a.y]) ? `한 항목은 300행까지라 ${over}행은 넣지 않았습니다.` : `견적에 없는 ${over}행은 넣지 않았습니다. [+ 행 추가]로 행을 만든 뒤 붙여 넣으세요.`, true);
        else if (others.size) toast(`${[...others].join('·')} 단가도 함께 넣었습니다.`);
      });
    }
    box.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { list.splice(Number(b.dataset.rm), 1); if (!list.length && free) list.push(newRow()); touch(); drawPrices(); });
    box.querySelector('[data-row]')?.addEventListener('click', () => { list.push(newRow()); touch(); drawPrices(); page.querySelector('[data-prices] tbody tr:last-child [data-x]').focus(); });
  }

  /** 운송비 2~5차 단가를 수송 단가의 수송협력사 운임에서 가져오기 (12-24 사용자). 하차지·톤수·업체 이름으로 찾음.
   *  상차지가 여럿이면 고르게 하고, 계약 줄에 상차지가 적혀 있으면 그 상차지의 줄에만 넣음 */
  async function haulPrices(rows) {
    const k = 'transport', tiers = tiersOf(k);
    const { rows: found } = await api('/contracts/haul-prices', { method: 'POST', body: { customer_name: c.customer_name, rows: rows.map(r => ({ dest: r.data.dest, ton: r.data.ton })) } });
    const origins = [...new Set(found.flat().map(x => x.origin))].sort((a, b) => a.localeCompare(b, 'ko'));
    if (!origins.length) { toast('이 하차지와 톤수로 등록된 수송협력사 단가가 없습니다. 수송 단가에서 먼저 확인해 주세요.', true); return; }
    // 견적에서 온 비고의 "출발지 : 센터명 / 지역"과 같은 상차지가 하나면 미리 고름
    const noted = (Array.isArray(c.remarks[k]) ? c.remarks[k] : []).map(t => /출발지\s*:\s*([^/]+)/.exec(t)?.[1].trim()).filter(Boolean), hit = origins.filter(o => noted.includes(o));
    const first = origins.length === 1 ? origins[0] : hit.length === 1 ? hit[0] : '';
    const once = r => /^(1회전?|편도)?$/.test(String(r.data.trip || '').replace(/\s/g, '')); // 수송 단가는 한 번 운행 금액
    /** 고른 상차지에서 채울 칸과 못 채우는 칸 수 */
    const plan = origin => {
      const out = { fill: [], change: [], same: 0, none: tiers.map(() => 0), split: 0, trips: rows.filter(r => !once(r)).length };
      rows.forEach((r, y) => once(r) && (empty(r.data.from) || plainName(r.data.from) === plainName(origin)) && tiers.forEach((name, i) => {
        if (i < 1 || !name) return;
        const list = found[y].filter(x => x.origin === origin && plainName(x.carrier) === plainName(name)), old = cell(r, 'price', i + 1);
        if (!list.length) { if (empty(old)) out.none[i]++; return; }
        const amounts = [...new Set(list.map(x => x.amount))];
        if (amounts.length > 1 || amounts[0] == null) out.split++;
        else if (empty(old)) out.fill.push([r, i + 1, amounts[0]]);
        else if (n(old) === amounts[0]) out.same++;
        else out.change.push([r, i + 1, amounts[0]]);
      }));
      return out;
    };
    const m = modal('수송 단가에서 가져오기', `<p style="margin:0">수송 단가에 적힌 수송협력사 운임을 하차지, 톤수, 업체 이름으로 찾아 2~5차 단가에 넣습니다. 1차 단가는 바뀌지 않습니다.</p>
      <label class="field">상차지<select class="inp" name="origin">${first ? '' : '<option value="">상차지를 선택하세요</option>'}${origins.map(o => `<option value="${esc(o)}"${o === first ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
      <div data-r></div>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>넣기</button>' });
    const sel = m.el.querySelector('[name=origin]'), box = m.el.querySelector('[data-r]'), ok = m.el.querySelector('[data-ok]');
    const show = () => {
      const p = sel.value ? plan(sel.value) : null;
      ok.disabled = !p || !(p.fill.length + p.change.length);
      if (!p) { box.innerHTML = '<p class="sub" style="margin:0">같은 하차지라도 상차지마다 운임이 다를 수 있어 먼저 골라야 합니다.</p>'; return; }
      const count = (list, i) => list.filter(x => x[1] === i + 1).length;
      box.innerHTML = `<table class="t"><thead><tr><th>협력사</th><th>빈칸에 넣기</th><th>적힌 단가와 다름</th><th>수송 단가에 없음</th></tr></thead><tbody>${tiers.map((t, i) => i && t ? `<tr><td>${i + 1}차 ${esc(t)}</td><td>${count(p.fill, i)}칸</td><td>${count(p.change, i)}칸</td><td>${p.none[i]}칸</td></tr>` : '').join('')}</tbody></table>
        ${p.change.length ? `<label class="chk" style="margin-top:10px;display:flex;gap:6px"><input type="checkbox" name="over"> 이미 적힌 단가 ${p.change.length}칸도 수송 단가로 바꾸기</label>` : ''}
        ${p.split ? `<p class="sub o" style="margin:10px 0 0">같은 구간인데 운임이 여러 가지로 적힌 ${p.split}칸은 넣지 않습니다. 수송 단가의 [협력사 운임 점검]에서 확인해 주세요.</p>` : ''}
        ${p.trips ? `<p class="sub" style="margin:10px 0 0">회전단위가 1회전이 아닌 ${p.trips}행은 넣지 않습니다. 직접 적어 주세요.</p>` : ''}`;
      const over = box.querySelector('[name=over]'), sync = () => { ok.disabled = !(p.fill.length || over?.checked); };
      over?.addEventListener('change', sync);
      sync();
    };
    sel.onchange = show;
    show();
    ok.onclick = () => {
      const p = plan(sel.value), next = [...p.fill, ...(box.querySelector('[name=over]')?.checked ? p.change : [])];
      const opened = !edit;
      if (!edit) { edit = true; syncFollow(); }
      withRules(k, () => next.forEach(([r, t, v]) => setCell(r, 'price', t, v)));
      touch(); m.close();
      if (opened) { draw(); page.querySelector('[data-prices]').scrollIntoView({ block: 'start' }); } else drawPrices();
      toast(`${next.length}칸을 넣었습니다. 확인하고 [저장]을 누르세요.`);
    };
  }

  /** 택배비 단가를 견적 기준의 "택배 원가"에서 가져오기 (12-24 사용자). 적어 둔 줄은 정산등급이나 세변합으로 찾아 채우고, 없는 크기는 줄을 만듦.
   *  택배사에 주는 원가라 그 택배사의 하불 칸에 넣고, 계약 구조에 없으면 협력사로 추가할지 고르게 함 */
  async function parcelPrices() {
    const k = 'parcel', { rows: prices } = await api('/contracts/parcel-prices');
    if (!prices.length) { toast('견적 기준의 "택배 원가"에 등록된 단가가 없습니다. 견적 기준에서 먼저 등록해 주세요.', true); return; }
    const tiers = tiersOf(k), couriers = [...new Set(prices.map(p => p.courier))], word = s => String(s ?? '').replace(/타입|\s/g, '').toUpperCase();
    const own = r => free || r.added, has = tiers.length;
    const m = modal('견적 기준에서 가져오기', `<p style="margin:0">견적 기준의 "택배 원가"에서 공급가액을 크기별로 넣습니다. 택배원가는 참고로만 보여 줍니다.</p>
      <div class="grid g2"><label class="field">택배사<select class="inp" name="courier">${couriers.map(x => `<option>${esc(x)}</option>`).join('')}</select></label>
      <label class="field">넣을 칸<select class="inp" name="to"></select></label></div><div data-r></div>`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>넣기</button>' });
    const $ = q => m.el.querySelector(q), who = $('[name=courier]'), to = $('[name=to]'), box = $('[data-r]'), ok = $('[data-ok]');
    /** 원가이므로 그 택배사가 있는 단계가 기본. 협력사가 하나도 없으면 1차로 추가, 다른 협력사만 있으면 고르게 함 */
    const places = () => {
      const at = tiers.findIndex(t => plainName(t) === plainName(who.value)) + 1, add = !at && has < TIERS, pick = at || (has ? '' : 1);
      to.innerHTML = `${pick ? '' : '<option value="">선택하세요</option>'}${tiers.map((t, i) => `<option value="${i + 1}">${i + 1}차 ${esc(t)} 단가</option>`).join('')}${add ? `<option value="${has + 1}">${has + 1}차 ${esc(who.value)} (협력사 추가)</option>` : ''}<option value="0">고객사 단가</option>`;
      to.value = String(pick);
    };
    const plan = () => {
      const t = Number(to.value), mine = prices.filter(p => p.courier === who.value), others = new Set(prices.filter(p => p.courier !== who.value).map(p => word(p.settle)));
      const out = { t, mine, fill: [], change: [], same: 0, bySize: 0, make: [] }, used = new Set();
      c.items[k].filter(filled).forEach(r => {
        const exact = mine.find(p => word(p.settle) === word(r.data.settle));
        const p = exact || (n(r.data.size) && !others.has(word(r.data.settle)) ? mine.find(x => x.size >= n(r.data.size)) : null);
        if (!p) return;
        if (exact || (empty(r.data.settle) && empty(r.data.item))) used.add(p); else out.bySize++;
        if (!t && !own(r)) return; // 견적에서 온 고객사 단가는 고정
        const old = cell(r, 'fee', t);
        if (empty(old)) out.fill.push([r, p]); else if (n(old) === p.price) out.same++; else out.change.push([r, p]);
      });
      out.make = mine.filter(p => !used.has(p));
      return out;
    };
    const show = () => {
      if (to.value === '') { ok.disabled = true; box.innerHTML = '<p class="sub" style="margin:0">택배사에 주는 단가이므로 어느 단계의 단가인지 골라 주세요.</p>'; return; }
      const p = plan();
      box.innerHTML = `<table class="t"><thead><tr><th>정산등급</th><th class="r">세변합(cm)</th><th class="r">공급가액</th><th class="r">택배원가</th></tr></thead><tbody>${p.mine.map(x => `<tr><td><b>${esc(x.settle)}</b></td><td class="r">${comma(x.size)}</td><td class="r"><b>${comma(x.price)}</b></td><td class="r sub">${comma(x.cost)}</td></tr>`).join('')}</tbody></table>
        ${p.t ? '' : '<p class="sub o" style="margin:10px 0 0">택배사에 주는 원가입니다. 고객사 단가에 넣으면 남는 금액이 없으니 넣은 뒤 청구할 금액으로 고쳐 주세요.</p>'}
        ${p.make.length ? `<label class="chk" style="margin-top:10px;display:flex;gap:6px"><input type="checkbox" name="make"${p.bySize ? '' : ' checked'}> 크기별 행 ${p.make.length}개 새로 만들기</label>` : ''}
        ${p.fill.length ? `<p style="margin:10px 0 0">적어 둔 행의 빈칸 ${p.fill.length}칸을 채웁니다.</p>` : ''}
        ${p.change.length ? `<label class="chk" style="margin-top:10px;display:flex;gap:6px"><input type="checkbox" name="over"> 이미 적힌 단가 ${p.change.length}칸도 이 단가로 바꾸기</label>` : ''}
        ${!p.make.length && !p.fill.length && !p.change.length ? '<p style="margin:10px 0 0">이미 모두 같은 단가입니다.</p>' : ''}
        <p class="sub" style="margin:10px 0 0">${comma(p.mine.at(-1).size)}cm가 넘는 크기는 견적 기준에 없습니다. 필요하면 견적 기준에 추가한 뒤 다시 가져오세요.</p>`;
      const sync = () => { ok.disabled = !(p.fill.length || box.querySelector('[name=make]')?.checked || box.querySelector('[name=over]')?.checked); };
      box.querySelectorAll('input').forEach(x => { x.onchange = sync; });
      sync();
    };
    who.onchange = () => { places(); show(); };
    to.onchange = show;
    places(); show();
    ok.onclick = () => {
      const p = plan(), make = box.querySelector('[name=make]')?.checked ? p.make : [], over = box.querySelector('[name=over]')?.checked ? p.change : [];
      const list = c.items[k], keep = make.length ? list.filter(r => filled(r) || !own(r)) : list;
      if (keep.length + make.length > 300) { toast('한 항목은 300행까지 적을 수 있습니다.', true); return; }
      const opened = !edit;
      if (!edit) { edit = true; syncFollow(); }
      const set = (r, x) => {
        if (p.t) { setCell(r, 'fee', p.t, x.price); return; }
        r.data.fee = x.price;
        r.data.total = c.price_keys[k].reduce((a, key) => a + (n(r.data[key]) || 0), 0); // 청구합계 = 택배비 + 작업비 + 합포장비
      };
      const made = make.map(x => { const r = newRow(); r.data = { settle: x.settle, size: x.size }; return [r, x]; });
      c.items[k] = [...keep, ...made.map(x => x[0])];
      withRules(k, () => {
        if (p.t > has) c.chains[k].tiers = [...tiers, who.value];
        [...p.fill, ...over, ...made].forEach(([r, x]) => set(r, x));
      });
      touch(); m.close();
      if (opened) { draw(); page.querySelector('[data-prices]').scrollIntoView({ block: 'start' }); } else { drawChains(); drawPrices(); }
      toast(`${p.fill.length + over.length + made.length}칸을 넣었습니다. 확인하고 [${isNew ? '계약 등록' : '저장'}]을 누르세요.`);
    };
  }

  /** 택배비 추가비용의 [단가 규칙] 창: 단계마다 기준과 더하거나 뺄 %. 이 계약에만 쓰고 계약을 저장할 때 함께 저장 */
  function editFeeRules() {
    const tiers = tiersOf(FEE), names = [c.contract_name, ...tiers], stage = t => t ? `${t}차` : '계약사', now = c.chains.parcel.fee_rules || [];
    const m = modal('택배비 추가비용 단가 규칙', `<p style="margin:0">단계마다 기준 금액을 고르고 몇 %를 더하거나 뺄지 적습니다. 0%면 기준과 같은 금액입니다. 뺄 때는 -3처럼 적습니다.</p>
      <div class="scroll-x"><table class="t ct-rules"><thead><tr><th>단계</th><th>기준</th><th>더하기·빼기</th><th>끝수</th></tr></thead><tbody>${names.map((name, t) => { const r = now[t]; return `<tr><td><b>${stage(t)}</b> ${esc(name || '')}</td>
        <td><select class="inp sm" name="base" aria-label="${stage(t)} 기준"><option value="">규칙 없음 (직접 적기)</option><option value="supply"${r?.base === 'supply' ? ' selected' : ''}>기타비용(공급가액)</option>${names.slice(0, t).map((x, b) => `<option value="${b}"${r?.base === b ? ' selected' : ''}>${stage(b)} ${esc(x || '')}</option>`).join('')}</select></td>
        <td><span class="unit-wrap" style="width:96px"><input class="inp sm num" name="rate" value="${r?.rate ?? ''}" placeholder="0" aria-label="${stage(t)} 더하거나 뺄 비율"${r ? '' : ' disabled'}><i>%</i></span></td>
        <td><select class="inp sm" name="round" aria-label="${stage(t)} 끝수"${r ? '' : ' disabled'}>${Object.entries(ROUND).map(([v, [l]]) => `<option value="${v}"${Number(v) === (r?.round ?? 1) ? ' selected' : ''}>${l}</option>`).join('')}</select></td></tr>`; }).join('')}</tbody></table></div>
      <p class="sub" style="margin:0">이 계약의 택배비 추가비용에만 씁니다. 빈 칸과 규칙대로 들어 있던 칸만 바뀌고, 직접 고친 칸은 그대로입니다.${tiers.length ? '' : ' 1~5차는 계약 구조에 협력사를 적으면 나옵니다.'}</p>`,
      { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>적용</button>' });
    const trs = [...m.el.querySelectorAll('tbody tr')], at = (tr, name) => tr.querySelector(`[name=${name}]`);
    trs.forEach(tr => { at(tr, 'base').onchange = e => { ['rate', 'round'].forEach(x => { at(tr, x).disabled = !e.target.value; }); }; });
    m.el.querySelector('[data-ok]').onclick = () => {
      const rules = trs.map(tr => { const base = at(tr, 'base').value; return base === '' ? null : { base: base === 'supply' ? base : Number(base), rate: Number(at(tr, 'rate').value.replace(/[%\s]/g, '') || 0), round: Number(at(tr, 'round').value) }; });
      const bad = rules.findIndex(r => r && !(r.rate > -100 && r.rate < 1000));
      if (bad >= 0) { toast(`${stage(bad)}의 비율은 -100보다 크고 1000보다 작은 숫자로 적어 주세요.`, true); return; }
      withRules(FEE, () => { c.chains.parcel.fee_rules = rules.some(Boolean) ? rules : null; });
      touch(); m.close(); drawPrices(); toast(`단가 규칙을 적용했습니다. [${isNew ? '계약 등록' : '저장'}]을 눌러야 저장됩니다.`);
    };
  }

  /** [단가 규칙] 창. 모든 계약의 새 단가 계산에 같이 쓰고, 이미 저장한 계약의 단가는 바뀌지 않음 */
  function editRules(k) {
    const cols = c.price_keys[k].map(key => def(k).cols.find(x => x.key === key)); // 단가 칸(설치비는 지역)마다 따로 (12-22 사용자)
    const kinds = ruleKinds(k), split = !!c.rule_kinds[k], main = key => kinds.find(x => x.key === key).cols[0]; // 양중비외 실비는 구분마다 (12-24 사용자)
    let at = c.price_keys[k].includes(region) ? region : kinds[0].key;
    const what = k === 'install' ? '지역' : '칸', group = split ? '구분' : what, pct = k === 'delivery';
    // 기준 지역: 다른 지역의 단가를 가져다 쓸 때만 고름 (12-22 사용자)
    const fromCell = (r, col) => cols.length < 2 ? '' : `<td><select class="inp sm" name="base_col" aria-label="기준 ${what}"><option value="">같은 ${what}</option>${cols.filter(x => x.key !== main(col)).map(x => `<option value="${x.key}"${x.key === r.base_col ? ' selected' : ''}>${esc(head(k, x))}</option>`).join('')}</select></td>`;
    const row = (r, col) => `<tr><td><input class="inp sm" name="target" list="ct-partners" data-known="carrier" data-was="${esc(r.target || '')}" value="${esc(r.target || '')}" maxlength="100" autocomplete="off" aria-label="단가를 받는 협력사"></td>
      <td><input class="inp sm" name="base" list="ct-rule-base" data-known="carrier" data-was="${esc(r.base || '')}" value="${esc(r.base || '')}" maxlength="100" autocomplete="off" aria-label="기준 업체"></td>${fromCell(r, col)}
      <td><span class="unit-wrap" style="width:96px"><input class="inp sm num" name="rate" value="${r.rate ?? ''}" inputmode="decimal" aria-label="비율"><i>%</i></span></td>
      <td><select class="inp sm" name="round" aria-label="끝수">${(pct ? [[1, ['그대로']]] : Object.entries(ROUND)).map(([v, [l]]) => `<option value="${v}"${Number(v) === (r.round ?? 1) ? ' selected' : ''}>${l}</option>`).join('')}</select></td>
      <td><button type="button" class="btn sm" data-x aria-label="규칙 삭제">×</button></td></tr>`;
    const m = modal(`${def(k).label} 단가 규칙`, `<p style="margin:0">받는 협력사 단가 = 기준 업체 단가 × 비율. 기준 업체는 계약 구조에서 더 위 단계에 있을 때만 적용됩니다.${k === 'install' ? ' 기준 지역을 다른 지역으로 고르면 그 지역의 단가를 가져옵니다. 예) 지방권 설치팀 = 수도권 설치팀 × 100%' : ''}${split ? ' 행의 구분에 적힌 이름으로 규칙을 찾습니다. 계단배송비는 구분이 "계단배송비"나 "양중비"인 행에, 내림서비스와 층당 배송비는 그 단가 칸에 적용됩니다.' : ''}</p>
      <div class="ct-region" role="group" aria-label="${k === 'install' ? '지역' : split ? '구분' : '단가 칸'}" style="padding:0"${kinds.length < 2 ? ' hidden' : ''}>${kinds.map(x => `<button type="button" class="btn sm" data-at="${x.key}">${esc(x.label)} <small></small></button>`).join('')}</div>
      <div class="scroll-x"><table class="t ct-rules"><thead><tr><th>받는 협력사</th><th>기준 업체</th>${cols.length < 2 ? '' : `<th>기준 ${what}</th>`}<th>비율</th><th>끝수</th><th></th></tr></thead>${kinds.map(x => `<tbody data-col="${x.key}">${(c.rules[k]?.[x.key] || []).map(r => row(r, x.key)).join('')}</tbody>`).join('')}</table></div>
      <div style="display:flex;flex-wrap:wrap;gap:8px"><button type="button" class="btn sm" data-add>+ 규칙 추가</button><button type="button" class="btn sm" data-same${kinds.length < 2 ? ' hidden' : ''}></button>${k !== 'install' && c.rules.install?.metro?.length ? '<button type="button" class="btn sm" data-from>설치비 규칙 가져오기</button>' : ''}</div>
      <p class="sub" style="margin:0">모든 계약의 ${esc(def(k).label)}에 같이 씁니다. 이미 저장한 계약의 단가는 바뀌지 않습니다.</p>
      <datalist id="ct-rule-base">${opts([...new Set([c.contract_name, ...c.all_partners])].filter(Boolean))}</datalist>`,
      { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const bodies = [...m.el.querySelectorAll('tbody')], name = key => kinds.find(x => x.key === key).label;
    const read = body => [...body.rows].map(tr => Object.fromEntries([...tr.querySelectorAll('[name]')].map(i => [i.name, i.name === 'round' ? Number(i.value) : i.value.trim()]))).filter(r => r.target || r.base || r.rate);
    const open = () => bodies.find(b => b.dataset.col === at);
    const sync = () => {
      bodies.forEach(b => { b.hidden = b.dataset.col !== at; });
      m.el.querySelectorAll('[data-at]').forEach(b => {
        b.classList.toggle('primary', b.dataset.at === at);
        b.setAttribute('aria-pressed', String(b.dataset.at === at));
        b.querySelector('small').textContent = `${bodies.find(x => x.dataset.col === b.dataset.at).rows.length}개`;
      });
      m.el.querySelector('[data-same]').textContent = `${name(at)} 규칙을 다른 ${group}에도 똑같이`;
    };
    m.el.querySelectorAll('[data-at]').forEach(b => b.onclick = () => { at = b.dataset.at; sync(); });
    m.el.querySelector('[data-add]').onclick = () => { open().insertAdjacentHTML('beforeend', row({}, at)); sync(); open().lastElementChild.querySelector('input').focus(); };
    m.el.querySelector('[data-same]').onclick = () => {
      const from = read(open()), others = bodies.filter(b => b !== open());
      if (!confirm(`${others.map(b => name(b.dataset.col)).join('·')} 규칙을 지우고 ${name(at)} 규칙으로 바꿀까요? [저장]을 눌러야 반영됩니다.`)) return;
      others.forEach(b => { b.innerHTML = from.filter(r => r.base_col !== main(b.dataset.col)).map(r => row(r, b.dataset.col)).join(''); }); // 자기 지역을 기준으로 한 규칙은 뺌
      sync();
    };
    m.el.querySelector('[data-from]')?.addEventListener('click', () => { // 이미 적은 짝(받는 협력사·기준 업체)은 그대로 두고 없는 것만
      const pair = r => plainName(r.target) + '|' + plainName(r.base), have = new Set(read(open()).map(pair));
      const more = c.rules.install.metro.filter(r => !r.base_col && !have.has(pair(r)));
      open().insertAdjacentHTML('beforeend', more.map(r => row(r, at)).join(''));
      sync();
      toast(more.length ? `설치비 규칙 ${more.length}개를 가져왔습니다. 비율과 끝수를 확인하고 저장하세요.` : '가져올 규칙이 이미 모두 있습니다.');
    });
    m.el.querySelector('table').onclick = e => { if (e.target.closest('[data-x]')) { e.target.closest('tr').remove(); sync(); } };
    sync();
    m.el.querySelector('[data-ok]').onclick = async e => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const rules = Object.fromEntries(bodies.map(b => [b.dataset.col, read(b)]));
      try {
        const res = await api('/contracts/rules', { method: 'PUT', body: { section: k, rules } });
        withRules(k, () => { c.rules = res.rules; });
        touch(); m.close(); drawPrices(); toast('단가 규칙을 저장했습니다.');
      } catch (err) { toast(Object.values(err.fields || {}).join(' ') || err.message, true); btn.disabled = false; }
    };
  }

  /** 견적에는 없고 계약에서만 적는 칸이 비어 금액이 달라질 수 있는 것 (2027-01-02: 새 계약의 청구단위가 비어 파레트 대신 낱개 수량으로 계산됨). 값은 짐작해 채우지 않음.
   *  say = 지금 어떻게 계산하는지, odd = 적힌 말과 맞지 않아 보임 */
  function unitGaps() {
    const on = k => c.sections.includes(k) ? (c.items[k] || []).filter(filled) : [], text = r => ['load', 'basis', 'apply', 'note'].map(k => r.data[k] || '').join(' '), out = [];
    const per = on('handling').filter(r => empty(r.data.per)), odd = per.some(r => /plt|파렛|파레|팔레|\bn-?1[12]\b/i.test(text(r)));
    if (per.length) out.push({ k: 'handling', odd, say: `입출고비 ${per.length}줄의 청구단위가 "수량"입니다. 파일의 주문수량 × 단가로 계산합니다.${odd ? ' 사용기준에는 파레트로 보이는 말이 적혀 있습니다.' : ''} 파레트 수로 청구하면 "파레트"로 바꿔 주세요` });
    const work = on('handling').filter(r => empty(r.data.work) && /작업/.test(`${r.data.load || ''}${r.data.basis || ''}`));
    if (work.length) out.push({ k: 'handling', odd: true, say: `작업비로 보이는 ${work.length}줄에 작업비 대상이 비어 있습니다. 작업비로 따로 더하지 않고 일반 입출고비 단가로 봅니다. 밀크런처럼 작업비를 받을 출고의 내역을 적어 주세요` });
    const month = on('storage').filter(r => ![DAILY, MONTHLY].includes(r.data.method)), day = month.some(r => /일별|하루|1일|일당/.test(text(r)));
    if (month.length) out.push({ k: 'storage', odd: day, say: `보관비 ${month.length}줄의 정산방식을 고르지 않아 월말 재고로 한 번만 계산합니다. 날마다의 파레트로 청구하면 "일별 파레트", 월말 재고가 맞으면 "월말재고"를 골라 주세요` });
    return out;
  }
  const gapBar = () => { const l = unitGaps().filter(x => edit || x.odd); return l.length ? `<div style="padding:12px 20px;display:flex;flex-direction:column;gap:8px">${l.map(x => `<div class="notice${x.odd ? '' : ' navy'}"><div>${esc(x.say)}.${edit ? '' : ' [수정]에서 고칠 수 있습니다.'}</div></div>`).join('')}</div>` : ''; };

  async function save() {
    if (busy) return;
    if (shots?.busy) { toast('계약서를 올리는 중입니다. 끝난 뒤 저장해 주세요.', true); return; }
    if (!c.biz.length) { toast('사업 구분을 하나 이상 고르세요.', true); page.querySelector('[data-biz]').scrollIntoView({ block: 'center' }); return; }
    // 협력사 없이, 또는 하불 단가를 비운 채 등록하는 것은 막지 않고 한 번 알려 줌
    const lone = (c.items[FEE] || []).findIndex(r => filled(r) && !isFee(r)); // 기타비용이 없으면 추가비용인지 알 수 없음
    if (c.sections.includes('parcel') && lone >= 0) { toast(`택배비 추가비용 ${lone + 1}번째 행에 기타비용(부가합계)을 적어 주세요.`, true); cur = FEE; drawPrices(); return; }
    const blank = tables().filter(k => c.items[k].length && tiersOf(k).length && tiersOf(k).some((_, i) => c.items[k].some(r => c.price_keys[k].some(p => !empty(r.data[p]) && empty(r.subs?.[p]?.[i])))));
    const none = c.sections.filter(k => c.items[k].length && !tiersOf(k).length);
    const msg = [none.length && `협력사가 없는 항목: ${none.map(k => def(k).label).join(', ')}`, blank.length && `하불 단가가 비어 있는 항목: ${blank.map(k => def(k).label).join(', ')}`, ...(isNew ? unitGaps() : unitGaps().filter(x => x.odd)).map(x => `${x.say}.`)].filter(Boolean);
    if (msg.length && !confirm(`${msg.join('\n')}\n\n이대로 저장할까요? 나중에 [수정]에서 채울 수 있습니다.`)) return;
    busy = true;
    try {
      const f = page.querySelector('[data-head]').elements;
      const body = {
        contract_date: f.contract_date.value, start_date: f.start_date.value, end_date: f.end_date.value, renewals: c.renewals, memo: f.memo.value,
        grades: free ? undefined : Object.fromEntries(Object.entries(c.grade_keys).flatMap(([k, keys]) => (c.items[k] || []).map(r => [r.id, Object.fromEntries(keys.map(x => [x, r.data[x] ?? '']))]))),
        biz: c.biz, chains: c.chains, subs: Object.fromEntries(Object.values(c.items).flat().filter(r => r.subs).map(r => [r.id, r.subs])),
        ...(free ? { customer_name: c.customer_name, contract_name: c.contract_name, sections: c.sections, remarks: c.remarks, labels: c.labels,
          items: Object.fromEntries(c.sections.map(k => [k, rowsOf(k).map(r => ({ ...r.data, id: r.id }))])) }
          : { added: Object.fromEntries(c.sections.map(k => [k, rowsOf(k).filter(r => r.added).map(r => ({ ...r.data, id: r.id }))])) }),
        ...(isNew ? { quote_id: c.quote?.id, replace_id: f.replace_id?.value || null } : { version: c.version }),
      };
      const r = await api(isNew ? '/contracts' : `/contracts/${c.id}`, { method: isNew ? 'POST' : 'PUT', body });
      dirty = false;
      if (!isNew) { toast('저장했습니다.'); await reload(); return; }
      const left = shots ? await shots.flush(`/contracts/${r.id}/files`) : 0;
      if (left) toast(`계약은 등록했지만 계약서 ${left}개를 올리지 못했습니다. 이 계약에서 다시 올려 주세요.`, true);
      else toast('계약을 등록했습니다.');
      off();
      if (page.isConnected) location.hash = `#/contracts/${r.id}`;
    } catch (e) { toast(Object.values(e.fields || {}).join(' ') || e.message, true); } finally { busy = false; }
  }
  draw();
  if (open) requestAnimationFrame(() => page.querySelector('[data-prices]')?.scrollIntoView({ block: 'start' }));
}

/** 견적을 확정한 직후: 계약 등록으로 이어 갈지 물어봄. 등록하러 가면 true */
export function askContract(quoteId, done) {
  if (!canEdit()) { done?.(); return; }
  let go = false;
  const m = modal('견적을 확정했습니다', '<p style="margin:0">이어서 계약을 등록할까요? 협력사 구조와 하불 단가를 적으면 직원들이 계약 조회에서 볼 수 있습니다.</p><p class="sub" style="margin:0">나중에 계약관리 &gt; 계약 조회 맨 위에서 등록해도 됩니다.</p>',
    { footer: '<button type="button" class="btn" data-close>나중에</button><button type="button" class="btn primary" data-ok>계약 등록</button>', onClose: () => { if (!go) done?.(); } });
  m.el.querySelector('[data-ok]').onclick = () => { go = true; m.close(); location.hash = `#/contract-new/${quoteId}`; };
}
