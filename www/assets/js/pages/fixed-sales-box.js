// 고정비 창의 매출(고객사 청구) 표 (1-2 사용자). 매입을 확정한 뒤에도 고칠 수 있음. 계산은 fixed-sales.js
import { esc, toast, won } from '../core.js';
import { amountOf, fromCosts, isBlank, sendState, sumSales } from '../fixed-sales.js';
import { ymText } from './faults.js';
import { comma, liveComma } from './quotes.js';

const STATE = { wait: '고객사 정산서로 넘기기 전입니다.', stale: '넘긴 뒤 금액이 바뀌었습니다. 다시 넘겨 주세요.', sent: '추가 정산으로 넘겼습니다. 추가 정산 관리에서 [정산서에 넣기]를 눌러야 고객사 정산서와 손익에 들어갑니다.', done: '고객사 정산서에 넣었습니다.' };

/** @param o {b, edit, auto 새 달이면 지난 매출을 미리 채움, costs() 매입 품목, supply() 매입 공급가, changed(), send()} */
export function salesBox(el, o) {
  const { b, edit } = o, dis = edit ? '' : 'disabled', blank = () => ({ customer: '', party: '', item: '', qty: 1, price: '', note: '' });
  let rows = (o.auto ? b.sales_prev?.rows || [] : b.sales).map(r => ({ ...r }));
  const was = [...new Set(rows.map(r => r.customer))].join('\n');
  const btn = (k, l, c = '') => `<button type="button" class="btn sm ${c}" data-s="${k}">${l}</button>`;
  el.innerHTML = `<div class="card-h" style="padding:0 0 8px;border:0;flex-wrap:wrap"><h2>매출 · 고객사 청구 <span class="sub" style="font-weight:400">부가세 별도</span></h2><div class="spacer"></div>${edit ? `${b.sales_prev ? btn('prev', `${ymText(b.sales_prev.ym)} 매출 불러오기`) : ''}${btn('cost', '매입 품목 가져오기')}${btn('add', '+ 행 추가')}` : ''}</div>
    <div data-t></div><div data-sum style="margin-top:10px"></div><datalist id="fx-cust">${b.customers.map(n => `<option value="${esc(n)}">`).join('')}</datalist>`;
  const $ = s => el.querySelector(s);
  function sum() {
    const sale = sumSales(rows), all = sale + b.fee_sale, cost = o.supply(), gain = all - cost, st = sendState(sale, b.sale_sent);
    el.querySelectorAll('[data-amt]').forEach((td, i) => { td.textContent = won(amountOf(rows[i])); });
    const cell = (l, v, c = '') => `<div style="text-align:right"><div class="sub">${l}</div><b style="font-size:17px${c}">${v}</b></div>`;
    $('[data-sum]').innerHTML = `<div style="display:flex;flex-wrap:wrap;gap:10px 32px;justify-content:flex-end;align-items:flex-end;font-variant-numeric:tabular-nums">
        ${b.fee_sale ? cell('출고 전표비', `${won(b.fee_sale)}원`) : ''}${cell('매입', `${won(cost)}원`)}${cell('매출', `${won(all)}원`)}${cell('손익', `${gain < 0 ? '−' : ''}${won(Math.abs(gain))}원${all ? ` <small>(${gain < 0 ? '−' : ''}${Math.abs(gain / all * 100).toFixed(1)}%)</small>` : ''}`, `;color:var(--${gain < 0 ? 'orange' : 'green'})`)}</div>
      ${st ? `<div class="notice${['sent', 'done'].includes(st) ? ' navy' : ''}" style="margin-top:10px"><div style="flex:1">${STATE[st]}</div>${b.can_send && st !== 'done' && st !== 'sent' ? btn('send', b.sale_sent.n ? '다시 넘기기' : '추가 정산으로 넘기기', 'primary') : ''}</div>` : ''}`;
  }
  function draw() {
    const inp = (r, i, k, a = '') => `<input class="inp sm${['qty', 'price'].includes(k) ? ' num' : ''}" data-f="${k}" value="${esc(['qty', 'price'].includes(k) ? comma(r[k]) ?? '' : r[k])}" autocomplete="off" ${a} ${dis}>`;
    $('[data-t]').innerHTML = rows.length ? `<div class="scroll-x"><table class="t q-grid fx"><thead><tr><th></th><th style="min-width:150px">고객사</th><th style="min-width:150px">계약사 (청구하는 곳)</th><th style="min-width:170px">품목명</th><th style="min-width:80px">수량</th><th style="min-width:110px">청구 단가</th><th class="r" style="min-width:100px">공급가</th><th style="min-width:140px">비고</th><th></th></tr></thead><tbody>${rows.map((r, i) => `<tr data-r="${i}"><td class="sub r">${i + 1}</td>
      <td>${inp(r, i, 'customer', `list="fx-cust" data-known="customer" data-was="${esc(was)}" maxlength="100" aria-label="매출 ${i + 1}행 고객사"`)}</td>
      <td><select class="inp sm" data-party aria-label="매출 ${i + 1}행 계약사" ${dis}><option value=""></option>${[...new Set([...b.contractors, ...(r.party ? [r.party] : [])])].map(n => `<option${n === r.party ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></td>
      <td>${inp(r, i, 'item', `maxlength="50" aria-label="매출 ${i + 1}행 품목명"`)}</td><td>${inp(r, i, 'qty', `inputmode="decimal" aria-label="매출 ${i + 1}행 수량"`)}</td><td>${inp(r, i, 'price', `inputmode="numeric" aria-label="매출 ${i + 1}행 청구 단가"`)}</td>
      <td class="r" data-amt style="line-height:36px"></td><td>${inp(r, i, 'note', `maxlength="200" aria-label="매출 ${i + 1}행 비고" title="고객사 정산서의 비고에 나갑니다"`)}</td><td class="act">${edit ? `<button type="button" class="btn sm" data-s="rm" aria-label="매출 ${i + 1}번째 행 삭제">×</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="sub">고객사에 청구하지 않으면 비워 둡니다.</div>';
    sum();
  }
  const row = e => rows[e.target.closest('[data-r]')?.dataset.r];
  const setParty = (r, tr) => { const p = b.parties[r.customer]; if (!p || r.party) return; r.party = p; const s = tr.querySelector('[data-party]'); if (s) { if (![...s.options].some(x => x.value === p)) s.add(new Option(p, p)); s.value = p; } };
  el.oninput = e => { const k = e.target.dataset.f, r = row(e); if (!k || !r) return; if (['qty', 'price'].includes(k)) liveComma(e.target); r[k] = e.target.value; o.changed(); sum(); };
  el.onchange = e => {
    const r = row(e);
    if (!r) return;
    if (e.target.matches('[data-party]')) { r.party = e.target.value; o.changed(); }
    if (e.target.dataset.f === 'customer') { r.customer = e.target.value.trim(); setParty(r, e.target.closest('tr')); o.changed(); }
  };
  el.onclick = async e => {
    const t = e.target.closest('[data-s]');
    if (!t || t.disabled) return;
    const k = t.dataset.s, put = (list, msg) => { rows = [...rows.filter(r => !isBlank(r)), ...list]; o.changed(); draw(); toast(msg); };
    if (k === 'add') { const l = rows.at(-1); rows.push({ ...blank(), customer: l?.customer || '', party: l?.party || '' }); o.changed(); draw(); el.querySelector(`[data-r="${rows.length - 1}"] [data-f=item]`).focus(); }
    if (k === 'rm') { rows.splice(t.closest('[data-r]').dataset.r, 1); o.changed(); draw(); }
    if (k === 'prev') { if (rows.some(r => !isBlank(r)) && !confirm(`지금 적힌 매출 ${rows.length}행을 ${ymText(b.sales_prev.ym)} 매출로 바꿀까요?`)) return; rows = []; put(b.sales_prev.rows.map(r => ({ ...r })), '매출을 불러왔습니다. 수량과 단가를 확인하고 저장하세요.'); }
    if (k === 'cost') { const got = fromCosts(o.costs(), b.fee_sale > 0); if (!got.length) { toast('단가를 적은 매입 품목이 없습니다.', true); return; } put(got, `매입 단가로 ${got.length}행을 가져왔습니다. 고객사와 청구 단가를 정하고 저장하세요.`); }
    if (k === 'send') { t.disabled = true; try { await o.send(); } finally { t.disabled = false; } sum(); }
  };
  draw();
  return { rows: () => rows.filter(r => !isBlank(r)), sum };
}
