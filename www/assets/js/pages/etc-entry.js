// 정산 검증 > 정산 만들기: 기타 정산을 파일 없이 적기 (2027-01-02 사용자 "기타정산을 정산검증에서 만들수가 없는데", "비품구매도 가져올수 있게 해줘")
// 직원이 추가 정산 관리·비품 구매에 적은 것을 담당자가 여기서 골라 처리함 (2027-01-02 사용자 "추가정산관리 비품구매는 직원들이 입력하는 거구 … 정산검증에서 기타 정산으로 처리")
// 기타 정산은 계약구조가 매번 바뀌므로 건마다 계약사와 1~5차, 단계별 단가를 정함 (추가 정산 관리와 같은 표)
import { api, can, esc, modal, toast, won } from '../core.js';
import { combo } from '../combo.js';
import { receiptPane, receiptsModal } from '../receipts.js';
import { chainBox } from './settlement-extras.js';

const errText = e => Object.values(e.fields || {}).join(' ') || e.message;
const dec = v => Number(v).toLocaleString('ko-KR', { maximumFractionDigits: 2 });
const FROM = { fault: '귀책', fixed: '고정비', extra: '추가 정산' };
const LEVEL = t => t ? `${t}차 협력사` : '계약사';

export function etcCard({ box, st, finish }) {
  let asked = 0, S = null, r = null, items = [], where = '', dirty = false;
  async function load() {
    const turn = ++asked, at = `${st.ym}|${st.customer}`;
    if (!st.cats.has('etc') || !st.customer || !st.ym) { box.innerHTML = ''; return; }
    if (where === at && dirty && box.innerHTML) return; // 다른 카테고리를 눌러도 적던 것을 지우지 않음
    box.innerHTML = '';
    try { const [a, b] = await Promise.all([S || api('/settlement-extras/meta'), api('/partner-settlements/etc', { query: { ym: st.ym, customer: st.customer } })]); if (turn !== asked) return; S = a; r = b; } catch (e) { if (turn === asked) toast(errText(e), true); return; }
    where = at; dirty = false;
    items = r.items.map(d => ({ ...d, levels: d.chain.map(l => ({ tier: l.level, party_name: l.name, unit_price: Math.abs(l.unit) || '' })) })).map(x => ({ ...x, sign: x.chain.some(l => l.unit < 0) ? 'minus' : 'plus', folded: r.items.length > 5 }));
    draw();
  }
  const amount = (x, price) => Math.round((Number(x.qty) || 0) * (Number(price) || 0)) * (x.sign === 'minus' ? -1 : 1);
  /** 고객사에 청구하지 않고 협력사에만 주거나 빼는 건은 계약사 단가가 비어 있음 */
  const ready = x => x.item && x.levels.some(l => l.tier === 0 && l.party_name) && x.levels.some(l => l.unit_price) && x.levels.every(l => !l.tier || (l.party_name && l.unit_price));
  // 가져온 자료를 적는 칸으로 (2027-01-02 사용자 "가져온 데이터를 선택하면 이 화면에 기본데이타가 들어가 있었으면"). 비품의 실제 구매 금액은 고객사에 청구할 단가가 아니므로 비워 두고 창에서 참고로만 보임
  const ofExtra = x => ({ from_extras: x.ids, box: x.box, receipts: x.receipts, date: x.date || '', item: x.item, recipient: x.recipient || '', goods: x.goods || '', remark: x.remark || '', note: x.note || '', qty: x.qty, sign: x.sign, levels: x.levels.map(l => ({ ...l, unit_price: l.unit_price || '' })) });
  const ofSupply = x => ({ supply: x.id, date: x.on, item: '비품구매', goods: x.name, remark: x.center || '', qty: x.qty || 1, sign: 'plus', levels: [{ tier: 0, party_name: S.contracts[st.customer]?.contractor || '', unit_price: '' }] });
  /** 아직 넣지 않은 것 */
  const left = () => ({ extras: r.extras.filter(x => !items.some(i => (i.from_extras || []).some(n => x.ids.includes(n)))), buys: (r.supplies || []).filter(x => !items.some(i => i.supply === x.id)) });
  function draw() {
    const done = r.made?.status === 'confirmed', month = `${Number(st.ym.slice(5))}월`;
    const { extras, buys } = left(), open = buys.filter(x => !x.used), rest = buys.filter(x => x.used);
    const pick = extras.length || open.length, pay = x => x.levels.filter(l => l.tier && l.unit_price);
    box.innerHTML = `<section class="card"><div class="card-h"><h2>2. 기타 정산</h2><span class="sub">파일이 없어도 됩니다 · ${esc(st.customer)} ${month}</span>${done ? '' : '<button type="button" class="btn primary" data-etc-add>항목 추가</button>'}</div>
      ${done ? `<div class="card-b"><div class="notice">이 달 기타 정산을 이미 확정했습니다.${extras.length || open.length ? ` 그 뒤에 직원이 적은 것이 ${won(extras.length + open.length)}건 있습니다.` : ''} 더 넣거나 고치려면 <a href="#/partner-settlements/${r.made.id}">그 정산</a>의 확정을 해제해 주세요.</div></div>` : `
      ${r.lines ? `<div class="card-b"><div class="notice">예전에 추가 정산 관리에서 정산서에 바로 넣은 건이 ${won(r.lines)}건 있습니다. 이미 들어갔으니 여기에 또 적지 마세요. <a href="#/settlement-extras">추가 정산 관리 보기</a></div></div>` : ''}
      ${buys.length || extras.length ? `<div class="card-b"><b>직원이 적은 내용에서 가져오기</b><span class="sub">추가 정산 관리와 비품 구매에 적힌 ${month} ${esc(st.customer)} 건입니다. 확인하며 넣으면 적힌 내용과 영수증이 창에 채워져 나옵니다. 여기서 고쳐도 직원이 적은 원래 금액은 그대로입니다.${buys.length ? ' 비품은 실제 구매 금액(물건값과 배송비)만 보여 드리며, 고객사에 청구할 단가는 직접 적어 주세요.' : ''}</span>
        ${buys.length && r.supply_line ? '<div class="notice">정산서 출력에 비품구매 항목이 이미 있습니다. 같은 비품이면 가져오지 마세요.</div>' : ''}
        <div class="scroll-x"><table class="t"><thead><tr><th></th><th>출처</th><th>날짜</th><th>내역</th><th class="r">고객사 청구</th><th>협력사 지급</th><th></th></tr></thead><tbody>${extras.map(x => `<tr><td><input type="checkbox" data-ex="${x.ids[0]}" aria-label="${esc(x.item)} 가져오기" checked></td><td>${FROM[x.src] || '추가 정산'}</td><td>${x.date ? esc(x.date.slice(5).replace('-', '/')) : '—'}</td><td class="wrap"><b>${esc(x.item)}</b>${[x.open && `수량 ${dec(x.qty)}${x.sign === 'minus' ? ' (공제)' : ''}`, [x.recipient, x.goods].filter(Boolean).join(' · '), x.remark, x.note, x.memo && `내부 메모: ${x.memo}`, x.receipts && `영수증 ${x.receipts}개`].filter(Boolean).map(v => `<div class="sub">${esc(v)}</div>`).join('')}</td><td class="r">${x.open ? '<span class="tag o">단가 없음</span>' : x.levels[0].unit_price ? won(amount(x, x.levels[0].unit_price)) : '—'}</td><td>${pay(x).map(l => `<div>${esc(l.party_name)} ${won(amount(x, l.unit_price))}</div>`).join('') || '—'}</td><td><button type="button" class="btn sm" data-one-ex="${x.ids[0]}">열어서 확인</button>${x.by ? `<div class="sub">${esc(x.by)}</div>` : ''}</td></tr>`).join('')}${[...open, ...rest].map(x => `<tr><td><input type="checkbox" data-buy="${x.id}" aria-label="${esc(x.text)} 가져오기"${x.used ? ' disabled' : ' checked'}></td><td>비품 구매</td><td>${esc(x.on.slice(5).replace('-', '/'))}</td><td class="wrap"><b>${esc(x.text)}</b>${x.center ? `<div class="sub">${esc(x.center)}</div>` : ''}</td><td class="r">${x.amount == null ? '<span class="tag o">금액 없음</span>' : `<span class="sub">구매 금액 ${won(x.amount)}</span>`}</td><td>—</td><td>${x.used ? `<a href="#/partner-settlements/${x.used.id}">${Number(x.used.ym.slice(5))}월 정산에 넣음</a>` : `<button type="button" class="btn sm" data-one-buy="${x.id}">열어서 확인</button>`}</td></tr>`).join('')}</tbody></table></div>
        ${pick ? `<div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap"><button type="button" class="btn primary" data-buy-go>고른 건 확인하며 넣기</button><button type="button" class="btn" data-buy-all>확인 없이 한 번에 넣기</button></div>` : ''}</div>` : ''}
      ${items.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>등록일</th><th>내역</th><th>품목명</th><th class="r">수량</th><th class="r">고객사 청구 (공급가액)</th><th>협력사 지급 (공급가액)</th><th></th></tr></thead><tbody>
      ${items.map((x, i) => `<tr><td>${esc(x.date || '—')}</td><td class="wrap"><b>${esc(x.item)}</b>${x.supply ? ' <span class="tag">비품 구매</span>' : x.from_extras ? ' <span class="tag">추가 정산</span>' : ''}${[x.recipient, x.remark, x.note].filter(Boolean).map(v => `<div class="sub">${esc(v)}</div>`).join('')}</td><td class="wrap">${esc(x.goods || '')}</td><td class="r">${dec(x.qty)}</td><td class="r" data-bill="${i}"></td><td data-pay="${i}"></td>
        <td><button type="button" class="btn sm" data-etc-fold="${i}" aria-expanded="${!x.folded}">${x.folded ? '계약구조·금액 고치기' : '접기'}</button> <button type="button" class="btn sm" data-etc-rc="${i}">${x.receipts ? `영수증 ${x.receipts}${x.no_receipt ? ' (첨부 안 함)' : ''}` : '영수증'}</button> <button type="button" class="btn sm" data-etc-edit="${i}">내역 고치기</button> <button type="button" class="btn sm" data-etc-del="${i}">빼기</button></td></tr>${x.folded ? '' : `<tr><td colspan="7" class="etc-open"><div data-chain-of="${i}"></div></td></tr>`}`).join('')}
      <tr><td colspan="4"><b>합계 ${won(items.length)}건</b></td><td class="r"><b data-bill-sum></b></td><td data-pay-sum></td><td></td></tr></tbody></table></div>` : `<div class="empty">${pick ? '위에서 처리할 건을 골라 [고른 건 확인하며 넣기]를 누르거나, ' : ''}[항목 추가]를 눌러 내역과 하불 구조, 단가를 적으세요.</div>`}
      <div class="card-b"><div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><button type="button" class="btn primary" data-etc-go>${r.made ? '고친 내용 저장' : `${won(items.length)}건으로 기타 정산 만들기`}</button><span class="sub" data-etc-need></span></div></div>`}</section>`;
    const on = (q, f) => box.querySelectorAll(q).forEach(el => { el.onclick = () => f(el); });
    items.forEach((x, i) => { const host = box.querySelector(`[data-chain-of="${i}"]`); if (host) chainOf(x, host); });
    if (!done) sums();
    on('[data-etc-fold]', el => { const x = items[el.dataset.etcFold]; x.folded = !x.folded; draw(); });
    on('[data-etc-rc]', el => {
      const x = items[el.dataset.etcRc];
      receiptsModal({ name: x.item, box: x.box, target: x.from_extras ? { extra: x.from_extras[0] } : {}, attach: !x.no_receipt, supply: x.supply, done: got => {
        if (got.attach === !!x.no_receipt || (!x.from_extras && (got.box || 0) !== (x.box || 0))) dirty = true;
        x.box = got.box; x.receipts = got.count; x.no_receipt = !got.attach; draw();
      } });
    });
    on('[data-etc-add]', () => form()); on('[data-etc-edit]', el => form(Number(el.dataset.etcEdit)));
    on('[data-etc-del]', el => { items.splice(Number(el.dataset.etcDel), 1); dirty = true; draw(); });
    const picked = () => [...extras.filter(x => box.querySelector(`[data-ex="${x.ids[0]}"]`).checked).map(ofExtra), ...open.filter(x => box.querySelector(`[data-buy="${x.id}"]`).checked).map(ofSupply)];
    on('[data-buy-go]', () => { const l = picked(); l.length ? walk(l) : toast('가져올 건을 고르세요.', true); });
    on('[data-buy-all]', () => { const l = picked(); if (!l.length) return toast('가져올 건을 고르세요.', true); items.push(...l); dirty = true; draw(); });
    on('[data-one-ex]', el => form(null, ofExtra(extras.find(x => x.ids[0] === Number(el.dataset.oneEx)))));
    on('[data-one-buy]', el => form(null, ofSupply(open.find(x => x.id === Number(el.dataset.oneBuy)))));
    on('[data-etc-go]', send);
  }
  /** 건마다 바로 고치는 계약사·1~5차와 단가 (2027-01-02 사용자 "계약구조를 선택하고 금액을 수정할 수가 없어"). 적던 칸을 잃지 않게 금액 칸만 다시 그림 */
  function chainOf(x, host) {
    const c = chainBox({ host, S, chain: chainList(x), touched: true, onChange: () => { x.levels = c.levels(); dirty = true; sums(); }, get: () => ({ customer: st.customer, section: 'etc', amount: p => amount(x, p) }) });
    c.draw();
  }
  const chainList = x => { const list = []; for (const l of x.levels) { while (list.length <= l.tier) list.push({ name: '', price: 0 }); list[l.tier] = { name: l.party_name, price: Number(l.unit_price) || 0 }; } return list; };
  function sums() {
    const put = (q, v) => { const el = box.querySelector(q); if (el) el.innerHTML = v; }, none = '<span class="tag o">단가 없음</span>';
    items.forEach((x, i) => {
      const top = x.levels.find(l => !l.tier), pay = x.levels.filter(l => l.tier);
      put(`[data-bill="${i}"]`, top?.unit_price ? `<b>${won(amount(x, top.unit_price))}</b><div class="sub">${esc(top.party_name || '계약사를 고르세요')}</div>` : pay.some(l => l.unit_price) ? '<span class="sub">청구 안 함</span>' : none);
      put(`[data-pay="${i}"]`, pay.map(l => `<div>${esc(l.party_name || `${l.tier}차 업체를 고르세요`)} ${l.unit_price ? `<b>${won(amount(x, l.unit_price))}</b>` : none}</div>`).join('') || '—');
    });
    const sum = t => items.reduce((a, x) => a + amount(x, x.levels.find(l => l.tier === t)?.unit_price), 0), tiers = [...new Set(items.flatMap(x => x.levels.map(l => l.tier)))].filter(Boolean).sort();
    put('[data-bill-sum]', won(sum(0))); put('[data-pay-sum]', tiers.map(t => `<div>${LEVEL(t)} <b>${won(sum(t))}</b></div>`).join('') || '—');
    const go = box.querySelector('[data-etc-go]'), ok = items.length && items.every(ready);
    if (go) go.disabled = !ok || !can('settle.edit');
    put('[data-etc-need]', ok ? '청구 협력사명은 비워 두어도 됩니다. 정산을 확정하면 정산서와 손익에 들어갑니다' : items.length ? '업체와 단가를 모두 적어 주세요. 정산하지 않는 협력사 단계는 업체 이름을 비우세요' : '');
  }
  /** at = 고칠 줄, seed = 가져온 자료, step = 여러 건을 차례로 볼 때 {no, all, next} */
  function form(at = null, seed = null, step = null) {
    const x = at == null ? seed || { qty: 1, sign: 'plus', levels: [], date: '' } : items[at], from = source(x), rest = at == null && !seed ? left() : null, choose = rest ? [...rest.extras.map(y => [`e${y.ids[0]}`, `${FROM[y.src] || '추가 정산'} · ${[y.date?.slice(5).replace('-', '/'), y.item, y.recipient, y.goods].filter(Boolean).join(' · ')}`]), ...rest.buys.filter(y => !y.used).map(y => [`s${y.id}`, `비품 구매 · ${y.on.slice(5).replace('-', '/')} · ${y.text}`])] : [], chain = chainList(x);
    let sign = x.sign;
    const f = (k, l, more = '', style = '') => `<label class="field"${style}>${l}<input class="inp" name="${k}" autocomplete="off" value="${esc(x[k] ?? '')}" ${more}></label>`;
    const m = modal(at != null ? '기타 정산 항목 고치기' : step?.all > 1 ? `기타 정산 항목 확인 (${step.no}/${step.all})` : seed ? '기타 정산 항목 확인' : '기타 정산 항목 추가', `<div class="etc-two"><form class="etc-form">${choose.length ? `<label class="field">직원이 적은 내용에서 고르기<select class="inp" data-choose><option value=""></option>${choose.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select></label>` : ''}${from ? `<div class="etc-from">${from.html}</div>` : ''}<div class="grid g3">${f('item', '내역', 'maxlength="50" list="etc-items" placeholder="고르거나 직접 적기 (예: 패널티, 비품구매)"')}<datalist id="etc-items">${(S.sections.etc?.items || []).map(n => `<option value="${esc(n)}">`).join('')}</datalist>
        ${f('date', '등록일', 'type="date"')}${f('recipient', '고객명', 'maxlength="100"')}${f('goods', '품목명', 'maxlength="200"', ' style="grid-column:span 2"')}${f('qty', '수량', 'inputmode="decimal"')}</div>
      <div class="field">더하기 · 빼기<div class="choice" role="group" aria-label="더하기 빼기"><button type="button" data-sign="plus">더하는 금액</button><button type="button" class="o" data-sign="minus">빼는 금액 (공제)</button></div></div>
      <div class="field"><b>하불 구조</b><span class="sub">${S.contracts[st.customer]?.etc ? '계약에 정한 기타 정산 기본 구조로' : '계약의 구조로'} 처음 채웁니다. 이 건에 맞게 업체와 단가를 바꾸면 이 건에만 적용되고 계약은 그대로입니다. 없는 단계는 업체와 단가를 모두 비우세요. 고객사에 청구하지 않는 건은 계약사 단가만 비웁니다.</span>${noDeal()}<div data-chain></div></div>
      <div class="grid g2">${f('remark', '특이사항 (정산서에 나감)', 'maxlength="200"')}${f('note', '비고 (정산서에 나감)', 'maxlength="200"')}</div></form><div class="etc-rc"><b>영수증 확인</b><div data-rc></div></div></div>`, { wide: true, canClose: () => !busy || confirm('영수증을 올리는 중입니다. 그만두고 닫을까요?'), onClose: shut,
      footer: `<button type="button" class="btn" data-close>닫기</button>${step && step.no < step.all ? '<button type="button" class="btn" data-skip>이 건은 건너뛰기</button>' : ''}<button type="button" class="btn primary" data-ok>${step && step.no < step.all ? '확인하고 다음 건' : '확인'}</button>` });
    m.el.classList.add('etc-pop');
    let busy = false, ended = false, shots = null;
    /** 영수증은 올리는 대로 저장되므로 닫기만 해도 번호와 개수를 남김 */
    function shut() {
      const got = shots.state(); shots.stop();
      if (got.count != null) for (const y of [x, ...(x.from_extras ? r.extras.filter(e => e.ids.some(n => x.from_extras.includes(n))) : [])]) Object.assign(y, { box: got.box, receipts: got.count });
      if (at != null && !x.from_extras && (got.box || 0) !== was) dirty = true;
      if (!ended && step && step.no < step.all) toast(`넣지 않은 건은 목록에 그대로 있습니다.`);
      if (!ended) draw();
    }
    const was = x.box || 0;
    shots = receiptPane(m.el.querySelector('[data-rc]'), { name: x.item || '기타 정산', box: x.box, target: x.from_extras ? { extra: x.from_extras[0] } : {}, attach: !x.no_receipt, supply: x.supply, lock: on => { busy = on; m.el.querySelectorAll('[data-ok], [data-skip]').forEach(b => { b.disabled = on; }); } });
    const fm = m.el.querySelector('form'), el = fm.elements, val = k => fm.querySelector(`[name="${k}"]`).value.trim(), qty = () => Number(el.qty.value.replace(/,/g, '')) || 0;
    const c = chainBox({ host: m.el.querySelector('[data-chain]'), S, chain, touched: chain.length > 0, get: () => ({ customer: st.customer, section: 'etc', amount: p => amount({ qty: qty(), sign }, p) }) });
    chain.length ? c.draw() : c.fill();
    el.qty.addEventListener('input', c.sum);
    // 구매 금액을 단가로. 수량으로 나누어떨어지지 않으면 수량을 1로 두고 개수는 품목명에 적어 금액을 맞춤
    m.el.querySelectorAll('[data-use]').forEach(b => { b.onclick = () => {
      const all = Math.round(from.amount / Number(b.dataset.use)), even = all % from.qty === 0;
      el.qty.value = even ? from.qty : 1;
      if (from.qty > 1) { const goods = fm.querySelector('[name="goods"]'), tail = ` ${from.qty}개`, base = goods.value.endsWith(tail) ? goods.value.slice(0, -tail.length) : goods.value; goods.value = even ? base : base + tail; }
      c.price(0, even ? all / from.qty : all);
      if (!even) toast(`${won(all)}원이 ${from.qty}개로 나누어떨어지지 않아 수량을 1로 바꿨습니다.`);
    }; });
    const choice = m.el.querySelector('[data-choose]');
    if (choice) {
      combo(choice, { placeholder: '내역이나 품목을 적어 찾기' });
      choice.addEventListener('change', () => {
        const id = Number(choice.value.slice(1)), got = choice.value[0] === 'e' ? rest.extras.find(y => y.ids[0] === id) : rest.buys.find(y => y.id === id);
        if (!got || ((val('item') || val('goods') || shots.state().count) && !confirm('적던 내용을 지우고 고른 건으로 채울까요?'))) return;
        ended = true; m.close(); form(null, choice.value[0] === 'e' ? ofExtra(got) : ofSupply(got));
      });
    }
    m.el.querySelector('[data-skip]')?.addEventListener('click', () => { ended = true; m.close(); draw(); step.next(); });
    const press = () => m.el.querySelectorAll('[data-sign]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.sign === sign)); b.onclick = () => { sign = b.dataset.sign; press(); c.sum(); }; });
    press();
    fm.onsubmit = e => { e.preventDefault(); m.el.querySelector('[data-ok]').click(); };
    m.el.querySelector('[data-ok]').onclick = () => {
      const levels = c.levels(), some = levels.some(l => l.unit_price), half = levels.find(l => !l.party_name || (!l.unit_price && (l.tier || !some)));
      const bad = !val('item') ? '내역을 적어 주세요.' : !(qty() > 0) ? '수량을 0보다 큰 숫자로 적어 주세요.' : half ? (half.party_name ? `${LEVEL(half.tier)} ${half.party_name}의 단가를 적어 주세요. 정산하지 않는 단계면 업체도 비워 주세요.` : `${LEVEL(half.tier)}의 업체를 적어 주세요.`) : !levels.some(l => l.tier === 0) ? '계약사를 적어 주세요. 고객사에 청구하지 않는 건이면 계약사 단가만 비우면 됩니다.' : '';
      if (bad) return toast(bad, true);
      const got = shots.state(), row = { ...x, ...(got.count == null ? {} : { box: got.box, receipts: got.count }), no_receipt: !got.attach, ...Object.fromEntries(['item', 'date', 'recipient', 'goods', 'remark', 'note'].map(k => [k, val(k)])), qty: qty(), sign, levels };
      at == null ? items.push(row) : items.splice(at, 1, row);
      dirty = true; ended = true; m.close(); draw(); step?.next();
    };
  }
  /** 계약이 없으면 계약사를 채울 수 없음. 까닭을 알림 (2027-01-02) */
  const noDeal = () => S.contracts[st.customer]?.contractor ? '' : `<div class="notice"><div>${esc(st.customer)}은(는) 등록된 계약이 없어 계약사와 하불 구조를 채우지 못했습니다. 아래에서 직접 골라 주세요. <a href="#/contract-new">계약 등록</a>을 하면 다음부터 채워집니다.</div></div>`;
  /** 가져온 건의 원래 내용: 직원이 적은 금액이나 비품의 실제 구매 금액. 견주어 보기만 함 */
  function source(x) {
    const s = x.supply && (r.supplies || []).find(y => y.id === x.supply), e = x.from_extras && r.extras.find(y => y.ids.some(n => x.from_extras.includes(n)));
    if (s) return { amount: s.amount, qty: s.qty || 1, name: s.name, html: `<b>비품 구매에서 가져온 건</b><div>${esc(s.on.slice(5).replace('-', '/'))} 구매 · ${esc(s.text)}${s.center ? ` · ${esc(s.center)}` : ''}</div>${s.amount == null ? '<div>구매 금액이 적혀 있지 않습니다.</div>' : `<div>실제 구매 금액 <b>${won(s.amount)}원</b>${s.shipping ? ` (물건값 ${won(s.price)} + 배송비 ${won(s.shipping)})` : ''}</div><div class="sub">우리가 산 금액이며 고객사에 청구할 단가가 아닙니다. 청구할 단가는 계약사 칸에 직접 적어 주세요. 산 금액 그대로 청구하면 눌러서 넣을 수 있습니다.</div><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px"><button type="button" class="btn sm" data-use="1">구매 금액으로 청구</button><button type="button" class="btn sm" data-use="1.1">부가세 빼고 청구 (÷1.1)</button></div>`}` };
    if (!e) return null;
    const pays = e.levels.filter(l => l.unit_price);
    return { html: `<b>${FROM[e.src] || '추가 정산'}에서 가져온 건</b>${e.by ? ` <span class="sub">적은 사람 ${esc(e.by)}</span>` : ''}<div>${pays.length ? `적힌 공급가액: ${pays.map(l => `${l.tier ? esc(l.party_name) : '고객사 청구'} <b>${won(amount(e, l.unit_price))}원</b>`).join(' · ')}` : '단가 없이 등록한 건입니다. 단가를 적어 주세요.'}</div>${e.memo ? `<div>내부 메모: ${esc(e.memo)}</div>` : ''}` };
  }
  /** 고른 건을 하나씩 확인. 닫으면 남은 건은 목록에 그대로 */
  const walk = (list, n = 0) => form(null, list[n], { no: n + 1, all: list.length, next: () => { if (n + 1 < list.length) walk(list, n + 1); } });
  async function send() {
    const go = box.querySelector('[data-etc-go]'), body = { ym: st.ym, customer: st.customer, ...(r.made ? { replace: r.made.id } : {}), items: items.map(({ chain, folded, ...x }) => x) }, post = more => api('/partner-settlements/etc', { method: 'POST', body: { ...body, ...more } });
    go.disabled = true;
    try {
      let x;
      try { x = await post(); } catch (e) { if (e.status !== 409 || !confirm(`${e.message}\n그래도 저장할까요?`)) throw e; x = await post({ force: 1 }); }
      dirty = false; finish(x);
    } catch (e) { go.disabled = false; toast(errText(e), true); }
  }
  return load;
}
