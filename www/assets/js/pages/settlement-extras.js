// 정산운영 > 추가 정산 관리 (12-24 사용자). 계약 단가에 없는 청구·지급·공제를 모아 정산서에 넣음
import { combo } from '../combo.js';
import { settleMonth } from '../settle-import.js';
import { api, can, esc, fail, formData, icon, md, modal, num, options, toast, today, won } from '../core.js';
import { download, makeStyledXlsx } from '../xlsx.js';
import { commas, digits, money, monthOptions, named, submit, ymText } from './faults.js';

const ROLE = { customer: ['고객사 청구', 'navy'], partner: ['협력사 지급', 'teal'] };
const SRC = { extra: '', fault: '귀책 관리에서 넘어옴', fixed: '고정비 관리에서 넘어옴', doc: '정산서 출력에서 직접 추가' };
/** 하불 구조가 있는 건은 단계마다 한 줄이라, 화면에서는 한 건으로 묶음. levels = 단계별 [{tier, party_name, unit_price, amount, …}] */
const group = list => {
  const by = new Map();
  list.forEach(x => { const k = x.chain_id ? `c${x.chain_id}` : `${x.src}${x.id ?? by.size}`; by.has(k) ? by.get(k).push(x) : by.set(k, [x]); });
  return [...by.values()].map(a => { a.sort((p, q) => p.tier - q.tier); const on = a.filter(x => x.applied).length; return { ...a[0], levels: a, applied: on === a.length, part: on > 0 && on < a.length, removed: a.some(x => x.removed) }; });
};
const LEVEL = x => x.tier ? `${x.tier}차 협력사` : x.tier === 0 ? '계약사' : ROLE[x.party_role][0];
/**
 * 하불 구조 표: 계약사와 1~5차의 업체·단가 (2027-01-02 사용자 "계약구조가 매번 바뀔수가 있으니 하불 구조를 선택할 수 있게"). 추가 정산과 정산 검증의 기타 정산이 같이 씀
 * get() = { customer, section, amount(단가) → 공급가액 }, chain = [{name, price}] 계약사부터. 계약에 정한 구조로 처음 채우고 건마다 바꿈
 */
export function chainBox({ host, S, get, chain = [], touched = false, onChange = () => {} }) {
  const MAX = 5, blank = () => ({ name: '', price: 0 }), contractors = [...new Set(Object.values(S.contracts).map(o => o.contractor))], withOld = (list, v) => v && !list.includes(v) ? [...list, v] : list;
  /** 계약에 정한 구조. 기타 정산처럼 계약에 없는 항목이면 첫 항목의 것, 같은 업체가 두 단계면 위 단계만 */
  const usual = () => { const c = S.contracts[get().customer], t = c?.tiers || {}, seen = new Set(), list = [c?.contractor, ...(t[get().section] || Object.values(t)[0] || [])].map(n => { if (!n || seen.has(n)) return ''; seen.add(n); return n; }); while (list.length > 2 && !list.at(-1)) list.pop(); return list.map(n => ({ name: n, price: 0 })); };
  /** 금액과 위 단계와의 차이 */
  const sum = () => chain.forEach((l, i) => {
    const up = chain.slice(0, i).filter(u => u.name && u.price).at(-1), v = get().amount(l.price), gap = up && l.name && l.price ? get().amount(up.price) - v : null;
    host.querySelector(`[data-won="${i}"]`).innerHTML = `<b>${l.price ? `${won(v)}원` : '—'}</b>${gap == null ? '' : ` <span class="sub${gap < 0 ? ' o' : ''}">위 단계와 차이 ${won(gap)}원</span>`}`;
  });
  function draw() {
    const mine = S.contracts[get().customer], group2 = (l, a, cur) => a.length ? `<optgroup label="${l}">${options(named(a), cur)}</optgroup>` : '', edited = () => { touched = true; onChange(); sum(); };
    host.innerHTML = `<table class="t ex-chain"><thead><tr><th>단계</th><th>업체</th><th class="r">단가 (원, 부가세 별도)</th><th class="r">공급가액</th></tr></thead><tbody>${chain.map((l, i) => {
      const near = i ? mine?.partners || [] : mine ? [mine.contractor] : [], rest = withOld(i ? S.partners : contractors, l.name).filter(n => !near.includes(n));
      return `<tr><td>${i ? `${i}차 협력사` : '계약사'}</td><td><select class="inp sm" data-party="${i}" aria-label="${i ? `${i}차 협력사` : '계약사'}"><option value="">없음</option>${group2('이 고객사의 계약', near, l.name)}${group2('그 밖', rest, l.name)}</select></td><td><input class="inp sm num" data-price="${i}" inputmode="numeric" value="${l.price ? won(l.price) : ''}" aria-label="${i ? `${i}차 협력사` : '계약사'} 단가"></td><td class="r" data-won="${i}"></td></tr>`;
    }).join('')}</tbody></table>${chain.length <= MAX ? `<button type="button" class="btn sm" data-tier style="margin-top:8px">${icon.plus}${chain.length}차 협력사 추가</button>` : ''}`;
    host.querySelectorAll('[data-party]').forEach(s => { s.value = chain[s.dataset.party].name; combo(s, { placeholder: '이름을 적어 찾기' }); s.addEventListener('change', () => { chain[s.dataset.party].name = s.value; edited(); }); });
    host.querySelectorAll('[data-price]').forEach(i => commas(i, () => { chain[i.dataset.price].price = digits(i); edited(); }));
    host.querySelector('[data-tier]')?.addEventListener('click', () => { chain.push(blank()); onChange(); draw(); });
    sum();
  }
  /** 고객사를 바꾸면 그 계약의 구조로. 단가까지 적었으면 업체를 바꾸지 않음 */
  const fill = () => { if (!touched || !chain.some(l => l.price)) { const c = usual(); chain = c.length > 1 ? c : [c[0] || blank(), blank()]; } draw(); };
  if (!chain.length) chain = [blank(), blank()];
  return { sum, draw, fill, get touched() { return touched; }, levels: () => chain.map((l, tier) => ({ tier, party_name: l.name, unit_price: l.price || '' })).filter(l => l.party_name || l.unit_price) };
}

const f = { ym: '', tab: 'wait', role: '', q: '' };

export async function render(page, actions) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">추가 정산을 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  const edit = can('settle.edit'), picked = new Set();
  let S = await api('/settlement-extras/meta'), r, seq = 0;
  f.ym ||= settleMonth();
  actions.innerHTML = `<button type="button" class="btn" data-excel>${icon.down}엑셀</button>${edit ? `<button type="button" class="btn primary" data-new>${icon.plus}추가 정산 등록</button>` : ''}`;
  actions.querySelector('[data-excel]').onclick = excel;
  actions.querySelector('[data-new]')?.addEventListener('click', () => form());
  page.innerHTML = `<div class="filters"><div class="seg" role="group" aria-label="상태" data-tabs></div>
      <label class="field inline" data-period>정산월<select class="inp sm" name="ym">${monthOptions(f.ym)}</select></label>
      <label class="field inline" data-role>구분<select class="inp sm" name="role">${options(Object.entries(ROLE).map(([id, [name]]) => ({ id, name })), f.role, { empty: '전체' })}</select></label>
      <label class="field inline">찾기<input type="search" class="inp sm" name="q" placeholder="고객사, 협력사, 내역, 비고" value="${esc(f.q)}"></label></div><div data-body style="display:contents"></div>`;
  page.querySelectorAll('.filters [name]').forEach(el => el.addEventListener(el.type === 'search' ? 'input' : 'change', () => { f[el.name] = el.value; el.name === 'ym' ? load() : draw(); }));
  const body = page.querySelector('[data-body]');

  async function load() {
    const mine = ++seq;
    try { const got = await api('/settlement-extras', { query: { ym: f.ym } }); if (mine === seq) { r = { ...got, rows: group(got.rows), wait: group(got.wait) }; picked.clear(); draw(); } } catch (e) { fail(e); }
  }
  async function again(msg) { if (msg) toast(msg); S = await api('/settlement-extras/meta'); await load(); }
  const has = (...v) => !f.q || v.join('|').toLowerCase().includes(f.q.trim().toLowerCase());
  const shown = () => f.tab === 'dispatch' ? (r.dispatch || []).filter(x => has(x.customer, x.carrier, x.kind, x.note, x.dispatch_no))
    : (f.tab === 'wait' ? r.wait : r.rows).filter(x => (!f.role || x.levels.some(l => l.party_role === f.role)) && has(x.customer_name, ...x.levels.map(l => l.party_name), x.item, x.note, x.memo, x.recipient, x.goods, x.remark));
  const contractors = () => [...new Set(Object.values(S.contracts).map(o => o.contractor))];
  const pill = ([l, c]) => `<span class="pill ${c}">${l}</span>`;

  function draw() {
    const month = `${Number(f.ym.slice(5))}월`;
    page.querySelector('[data-tabs]').innerHTML = [['wait', `정산서에 넣기 전 ${r.wait.length}`], ['', `${month} 전체 ${r.rows.length}`], ...(r.dispatch ? [['dispatch', `${month} 배차 추가비 ${r.dispatch.length}`]] : [])]
      .map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${f.tab === k}">${l}</button>`).join('');
    page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { f.tab = b.dataset.tab; picked.clear(); draw(); }; });
    page.querySelector('[data-period]').hidden = f.tab === 'wait';
    page.querySelector('[data-role]').hidden = f.tab === 'dispatch';
    const list = shown();
    for (const id of picked) if (!list.some(x => x.id === id)) picked.delete(id); // 안 보이는 줄은 넣지 않게
    body.innerHTML = `<section class="card">${f.tab === 'dispatch' ? dispatchTable(list) : extraTable(list)}</section>`;
    body.querySelectorAll('[data-d]').forEach(tr => { tr.onclick = () => { location.hash = `#/dispatch/${tr.dataset.d}`; }; });
    body.querySelectorAll('[data-i]').forEach(tr => { tr.onclick = e => { if (!e.target.closest('.pick')) detail(list[tr.dataset.i]); }; tr.onkeydown = e => { if (e.key === 'Enter' && e.target === tr) detail(list[tr.dataset.i]); }; });
    const btn = body.querySelector('[data-apply]'), all = body.querySelector('[data-all]');
    const count = () => { if (!btn) return; btn.disabled = !picked.size; btn.textContent = picked.size ? `고른 ${picked.size}줄 정산서에 넣기` : '정산서에 넣기'; if (all) all.checked = picked.size > 0 && picked.size === list.length; };
    body.querySelectorAll('[data-pick]').forEach(c => { c.onchange = () => { c.checked ? picked.add(Number(c.dataset.pick)) : picked.delete(Number(c.dataset.pick)); count(); }; });
    if (all) all.onchange = () => { list.forEach(x => all.checked ? picked.add(x.id) : picked.delete(x.id)); body.querySelectorAll('[data-pick]').forEach(c => { c.checked = all.checked; }); count(); };
    if (btn) btn.onclick = async () => { btn.disabled = true; try { const { count: n } = await api('/settlement-extras/apply', { method: 'POST', body: { ids: [...picked] } }); await again(`${n}줄을 정산서에 넣었습니다.`); } catch (e) { fail(e); load(); } };
    count();
  }
  /** 단계마다 서로 겹치는 돈이라 따로 더함 */
  const sums = list => {
    const all = list.flatMap(x => x.levels), name = x => x.party_role === 'customer' ? ROLE.customer[0] : x.tier ? `${x.tier}차 협력사 지급` : ROLE.partner[0];
    return [...new Set(all.map(name))].sort((a, b) => (b === ROLE.customer[0]) - (a === ROLE.customer[0]) || a.localeCompare(b, 'ko')).map(l => [l, all.filter(x => name(x) === l)]);
  };
  const stack = (x, fn) => x.levels.map(l => `<div class="ex-lv">${fn(l)}</div>`).join('');
  function extraTable(list) {
    const wait = f.tab === 'wait', pick = wait && edit;
    return `<div class="card-h"><span class="sub" style="flex:1">${wait ? '등록했지만 아직 정산서에 없는 줄입니다. 모든 달이 보입니다. 하불 구조가 있으면 계약사와 협력사 정산서에 함께 들어갑니다. 넣으면 정산서 출력의 "직접 추가한 항목"에 들어갑니다.' : '정산서 출력에서 직접 추가한 항목도 함께 보입니다.'}</span>${pick && list.length ? '<button type="button" class="btn primary" data-apply>정산서에 넣기</button>' : ''}</div>
      ${!list.length ? `<div class="empty">${wait ? '정산서에 넣을 줄이 없습니다.' : '이 조건의 추가 정산이 없습니다.'}</div>` : `<div class="scroll-x"><table class="t sup-l"><thead><tr>${pick ? '<th class="pick"><input type="checkbox" data-all aria-label="모두 고르기"></th>' : ''}<th>상태</th><th>정산월</th><th>고객사</th><th>하불 구조</th><th>항목 · 내역</th><th class="r">수량</th><th class="r">단가</th><th class="r">공급가액</th></tr></thead><tbody>
      ${list.map((x, i) => `<tr class="click" data-i="${i}" tabindex="0">${pick ? `<td class="pick"><input type="checkbox" data-pick="${x.id}" aria-label="${esc(`${x.customer_name} ${x.item}`)} 고르기"${picked.has(x.id) ? ' checked' : ''}></td>` : ''}
        <td><span class="stack"><span class="pill ${x.applied ? 'green' : 'orange'}">${x.applied ? '정산서에 넣음' : x.part ? '일부만 넣음' : '넣기 전'}</span>${x.removed ? '<span class="sub o">정산서 출력에서 지워짐</span>' : ''}</span></td><td>${ymText(x.ym)}</td>
        <td><b>${esc(x.customer_name)}</b></td><td>${stack(x, l => `${pill([LEVEL(l), ROLE[l.party_role][1]])} ${esc(l.party_name)}`)}</td>
        <td class="wrap"><b>${esc(x.item)}</b> <span class="sub">${esc(S.sections[x.section]?.label || '')}</span>${[[x.recipient, x.goods].filter(Boolean).join(' · '), x.remark, x.note].filter(Boolean).map(v => `<div class="sub">${esc(v)}</div>`).join('')}${SRC[x.src] ? `<div class="sub">${SRC[x.src]}</div>` : ''}</td>
        <td class="r">${num(x.qty)}</td><td class="r">${stack(x, l => l.unit_price == null ? '&nbsp;' : won(l.unit_price))}</td><td class="r">${stack(x, l => `<b${l.amount < 0 ? ' style="color:var(--orange)"' : ''}>${won(l.amount)}</b>`)}</td></tr>`).join('')}</tbody>
      <tfoot>${sums(list).map(([l, a]) => `<tr><td colspan="${pick ? 8 : 7}">${l} ${a.length}줄</td><td class="r">${won(a.reduce((s, x) => s + x.amount, 0))}</td></tr>`).join('')}</tfoot></table></div>`}`;
  }
  function dispatchTable(list) {
    const sum = k => list.some(x => x[k] == null) ? null : list.reduce((a, x) => a + x[k], 0);
    return `<div class="card-h"><span class="sub">배차에 적은 경유비·회차비·대기비 등입니다. 수송 정산에 이미 들어 있으니 여기서 다시 등록하지 마세요. 줄을 누르면 배차가 열립니다.</span></div>
      ${!list.length ? '<div class="empty">이 달의 배차 추가비가 없습니다.</div>' : `<div class="scroll-x"><table class="t"><thead><tr><th>상차일</th><th>배차번호</th><th>고객사</th><th>운영사 (1차)</th><th>항목</th><th class="r">고객사 청구</th><th class="r">협력사 지급</th></tr></thead><tbody>
      ${list.map(x => `<tr class="click" data-d="${x.dispatch_id}"><td>${md(x.load_at)}</td><td>${esc(x.dispatch_no)}</td><td>${esc(x.customer)}</td><td>${esc(x.carrier || '')}</td><td class="wrap"><b>${esc(x.kind)}</b>${[x.waypoint, x.note].filter(Boolean).map(v => `<div class="sub">${esc(v)}</div>`).join('')}</td><td class="r">${money(x.sale)}</td><td class="r">${money(x.purchase)}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td colspan="5">합계 ${list.length}건</td><td class="r">${money(sum('sale'))}</td><td class="r">${money(sum('purchase'))}</td></tr></tfoot></table></div>`}`;
  }

  function detail(x) {
    const kv = (k, v) => v ? `<div><span class="sub">${k}</span><span>${v}</span></div>` : '', b = (k, l, c = '') => `<button type="button" class="btn${c}" data-a="${k}">${l}</button>`;
    const doc = l => `#/settlement-docs/${l.ym}/${l.party_role}/${encodeURIComponent(l.customer_name)}/${encodeURIComponent(l.party_name)}`;
    const m = modal(`${x.customer_name} · ${x.item}`, `<div class="m-kv" style="display:flex;flex-direction:column;gap:9px">${kv('정산월', ymText(x.ym))}${kv('항목', esc(S.sections[x.section]?.label || ''))}
        ${x.levels.map(l => kv(LEVEL(l), `${esc(l.party_name)} <b>${won(l.amount)}원</b>${l.qty == null ? '' : ` <span class="sub">${num(l.qty)} × ${won(l.unit_price)}</span>`}${l.applied ? ` <a href="${doc(l)}" data-go>정산서 보기</a>` : ''}`)).join('')}
        ${kv('등록일', esc(x.item_date || ''))}${kv('고객명', esc(x.recipient || ''))}${kv('품목명', esc(x.goods || ''))}${kv('특이사항', esc(x.remark || ''))}${kv('비고', esc(x.note || ''))}${kv('내부 메모', esc(x.memo || ''))}${kv('출처', SRC[x.src])}${kv('등록', esc(x.created_name || ''))}</div>`,
    { footer: `<button type="button" class="btn" data-close>닫기</button>${edit && x.id && (x.applied || x.part) ? b('out', '정산서에서 빼기') : ''}${edit && x.id && !x.applied ? (x.src === 'fixed' ? '' : x.part ? '' : b('del', '삭제') + b('edit', '고치기')) + b('in', '정산서에 넣기', ' primary') : ''}` });
    const quick = async (path, opt, msg) => { try { await api(path, opt); await again(msg); } catch (e) { fail(e); load(); } };
    m.el.querySelectorAll('[data-go]').forEach(a => a.addEventListener('click', () => m.close()));
    const go = { edit: () => form(x), in: () => quick('/settlement-extras/apply', { method: 'POST', body: { ids: [x.id] } }, '정산서에 넣었습니다.'), out: () => quick(`/settlement-extras/${x.id}/unapply`, { method: 'POST', body: {} }, '정산서에서 뺐습니다.'),
      del: () => { if (confirm(x.levels.length > 1 ? '이 건을 모든 단계에서 삭제할까요?' : '이 줄을 삭제할까요?')) quick(`/settlement-extras/${x.id}`, { method: 'DELETE' }, '삭제했습니다.'); } };
    m.el.querySelectorAll('[data-a]').forEach(el => { el.onclick = () => { m.close(); go[el.dataset.a](); }; });
  }

  function form(x = {}) {
    let el;
    const fault = x.src === 'fault', withOld = (list, v) => v && !list.includes(v) ? [...list, v] : list;
    let sign = x.amount < 0 ? 'minus' : 'plus', dirty = false;
    // 하불 구조: [계약사, 1차, …]. 계약에 정한 구조로 처음 채우고 건마다 바꿈 (2027-01-02 사용자 "계약구조가 매번 바뀔수가 있으니 하불 구조를 선택할 수 있게")
    let chain = [];
    const blank = () => ({ name: '', price: 0 });
    /** 고른 항목의 계약 구조. 기타 정산처럼 계약에 없는 항목이면 첫 항목의 것 */
    const tiersOf = name => { const t = S.contracts[name]?.tiers || {}; return t[el?.section.value] || Object.values(t)[0] || []; };
    if (x.id && !fault) {
      const one = x.levels.length === 1 && x.tier == null; // 단계를 정하지 않고 적은 예전 협력사 줄은 그 고객사 계약의 단계에 둠
      for (const l of x.levels) { const t = l.tier ?? (l.party_role === 'customer' ? 0 : Math.max(1, tiersOf(x.customer_name).indexOf(l.party_name) + 1)); while (chain.length <= t) chain.push(blank()); chain[t] = { name: l.party_name, price: Number(l.unit_price) || 0 }; }
      if (one && chain.length < 2) chain.push(blank());
    }
    const m = modal(x.id ? '추가 정산 고치기' : '추가 정산 등록', `<form style="display:contents">
      ${fault ? `<div class="notice navy">귀책 관리에서 넘어온 줄이라 금액(${won(x.amount)}원)은 귀책 관리에서만 바꿉니다. 바꾸려면 이 줄을 삭제하고 귀책 건을 고친 뒤 다시 넘겨 주세요.</div>` : ''}
      <div class="grid g3"><label class="field">정산월<select class="inp" name="ym">${monthOptions(x.ym || (f.tab === 'wait' ? settleMonth() : f.ym))}</select></label>
        <label class="field">고객사<select class="inp" name="customer_name"${fault ? ' disabled' : ''}>${options(named(withOld(S.customers, x.customer_name)), x.customer_name, { empty: '선택' })}</select></label>
        ${fault ? `<label class="field">${ROLE[x.party_role][0]}<select class="inp" name="party_name"${x.party_role === 'partner' ? ' disabled' : ''}>${options(named(withOld(x.party_role === 'partner' ? S.partners : contractors(), x.party_name)), x.party_name, { empty: '선택' })}</select></label>` : `<label class="field">등록일<input class="inp" type="date" name="item_date" value="${esc(x.item_date || '')}"></label>`}
        <label class="field">항목<select class="inp" name="section">${Object.entries(S.sections).map(([k, s]) => `<option value="${k}"${k === (x.section || 'etc') ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label>
        <label class="field" style="grid-column:span 2">내역<input class="inp" name="item" maxlength="50" list="ex-items" autocomplete="off" placeholder="고르거나 직접 적기 (예: 패널티, 야간 작업비)" value="${esc(x.item || '')}"><datalist id="ex-items"></datalist></label>
        <label class="field">고객명<input class="inp" name="recipient" maxlength="100" autocomplete="off" value="${esc(x.recipient || '')}"></label>
        <label class="field" style="grid-column:span 2">품목명<input class="inp" name="goods" maxlength="200" autocomplete="off" value="${esc(x.goods || '')}"></label></div>
      ${fault ? '' : `<div class="grid g3"><label class="field">수량<input class="inp num" name="qty" inputmode="decimal" value="${x.qty ?? 1}"></label>
        <div class="field" style="grid-column:span 2">더하기 · 빼기<div class="choice" role="group" aria-label="더하기 빼기"><button type="button" data-sign="plus">더하는 금액</button><button type="button" class="o" data-sign="minus">빼는 금액 (공제)</button></div></div></div>
      <div class="field"><b>하불 구조</b><span class="sub">고객사를 고르면 계약의 구조로 채웁니다. 이 건에 맞게 업체와 단가를 바꾸고, 없는 단계는 비우세요. 정산서에 넣으면 업체마다 그 단계의 금액만 들어갑니다.</span>
        <div data-chain></div></div>`}
      <div class="grid g2"><label class="field">특이사항 (정산서에 나감)<input class="inp" name="remark" maxlength="200" value="${esc(x.remark || '')}"></label>
      <label class="field">비고 (정산서에 나감)<input class="inp" name="note" maxlength="200" value="${esc(x.note || '')}"></label></div>
      <label class="field">내부 메모 (밖으로 나가지 않음)<input class="inp" name="memo" maxlength="500" value="${esc(x.memo || '')}"></label></form>`,
    { wide: true, canClose: () => !dirty || confirm('적은 내용을 저장하지 않고 닫을까요?'), footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const fm = m.el.querySelector('form'), $ = q => m.el.querySelector(q);
    el = fm.elements;
    fm.addEventListener('input', () => { dirty = true; });
    const items = () => { $('#ex-items').innerHTML = (S.sections[el.section.value]?.items || []).map(n => `<option value="${esc(n)}">`).join(''); };
    const qty = () => Number(el.qty.value.replace(/,/g, '')) || 0;
    const amount = price => Math.round(qty() * price) * (sign === 'minus' ? -1 : 1);
    const box = fault ? null : chainBox({ host: $('[data-chain]'), S, chain, touched: Boolean(x.id), onChange: () => { dirty = true; }, get: () => ({ customer: el.customer_name.value, section: el.section.value, amount }) });
    const press = () => m.el.querySelectorAll('[data-sign]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sign === sign)));
    combo(el.customer_name, { placeholder: '고객사 이름을 적어 찾기' });
    el.section.addEventListener('change', () => { items(); if (!fault && !box.touched && el.customer_name.value) box.fill(); });
    if (fault) combo(el.party_name, { placeholder: '이름을 적어 찾기' });
    else {
      // 단가까지 적었으면 업체를 바꾸지 않음
      el.customer_name.addEventListener('change', box.fill);
      el.qty.addEventListener('input', box.sum);
      m.el.querySelectorAll('[data-sign]').forEach(b => { b.onclick = () => { sign = b.dataset.sign; dirty = true; press(); box.sum(); }; });
      press(); box.draw();
    }
    items();
    submit(m, async () => {
      await api(x.id ? `/settlement-extras/${x.id}` : '/settlement-extras', { method: x.id ? 'PUT' : 'POST', body: { ...formData(fm), customer_name: el.customer_name.value, ...(fault ? { party_name: el.party_name.value, party_role: x.party_role } : { sign, levels: box.levels() }) } });
      if (!x.id) f.tab = 'wait';
      m.close(); await again('저장했습니다.');
    });
  }

  function excel() {
    const list = r ? shown() : [];
    if (!list.length) return toast('내려받을 줄이 없습니다.', true);
    const h = v => ({ v, s: 'head' }), c = v => ({ v, s: 'cell' }), n = v => ({ v, s: 'num' }), dis = f.tab === 'dispatch';
    const rows = dis ? [['상차일', '배차번호', '고객사', '운영사(1차)', '항목', '경유지', '고객사 청구', '협력사 지급', '비고'].map(h), ...list.map(x => [c(String(x.load_at).slice(0, 10)), c(x.dispatch_no), c(x.customer), c(x.carrier), c(x.kind), c(x.waypoint), n(x.sale), n(x.purchase), c(x.note)])]
      : [['상태', '정산월', '고객사', '구분', '계약사·협력사', '항목', '내역', '등록일', '고객명', '품목명', '특이사항', '수량', '단가', '공급가액', '비고', '내부 메모', '출처'].map(h),
        ...list.flatMap(x => x.levels).map(x => [c(x.applied ? '정산서에 넣음' : '넣기 전'), c(x.ym), c(x.customer_name), c(LEVEL(x)), c(x.party_name), c(S.sections[x.section]?.label), c(x.item), c(x.item_date), c(x.recipient), c(x.goods), c(x.remark), n(x.qty), n(x.unit_price), n(x.amount), c(x.note), c(x.memo), c(SRC[x.src])])];
    download(makeStyledXlsx(rows, { sheet: dis ? '배차 추가비' : '추가 정산', widths: dis ? [12, 16, 16, 16, 12, 24, 13, 13, 24] : [14, 10, 16, 12, 18, 11, 18, 11, 12, 18, 22, 8, 12, 13, 26, 26, 22], landscape: true }), `${dis ? '배차추가비' : '추가정산'}_${f.tab === 'wait' ? `넣기전_${today()}` : f.ym}.xlsx`);
  }
  await load();
}
