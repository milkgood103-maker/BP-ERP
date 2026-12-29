// 정산 진행 (12-29): 한 달 정산이 고객사마다 어디까지 왔는지. 자료·확정·메일은 저절로, 계산서와 입금(지급)은 여기서 적음
import { api, can, esc, fail, formData, modal, pad, showErrors, toast, today, won } from '../core.js';
import { settleMonth } from '../settle-import.js';
import { liveComma } from './quotes.js';

const STATE = { none: ['자료 전', ''], data: ['자료 있음', 'navy'], draft: ['확인 중', 'orange'], done: ['확정', 'green'] };
const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const md = d => d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '';
const SIDE = { customer: { inv: '계산서 발행', due: '입금 예정일', paid: '입금', wait: '미입금', on: '입금일' }, partner: { ask: '계산서 받기', inv: '계산서 받음', due: '지급 예정일', paid: '지급', wait: '미지급', on: '지급일' } };
let ym = '', side = 'customer', open = false;

export async function render(page, actions) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">정산 진행을 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  ym ||= settleMonth();
  let r, waiting = [];
  const load = async () => {
    const at = ym;
    r = await api('/settlement-progress', { query: { ym } });
    waiting = []; draw();
    // 청구데이터를 하나하나 보는 것이라 표를 먼저 보이고 나중에 붙임
    try { const { items } = await api('/settlement-docs/pending', { query: { ym: at } }); if (at === ym && page.isConnected && items.length) { waiting = items; draw(); } } catch { /* 진행판은 그대로 */ }
  };
  const x = new Date(), months = new Set([ym]);
  x.setDate(1);
  for (let i = 0; i < 12; i++) { months.add(`${x.getFullYear()}-${pad(x.getMonth() + 1)}`); x.setMonth(x.getMonth() - 1); }
  actions.innerHTML = `<select class="inp" data-ym aria-label="정산월" style="width:auto">${[...months].sort().reverse().map(m => `<option value="${m}"${m === ym ? ' selected' : ''}>${ymText(m)}</option>`).join('')}</select>`;
  actions.querySelector('[data-ym]').onchange = e => { ym = e.target.value; load().catch(fail); };
  await load();

  function rows() {
    const list = r.items.map(c => ({ ...c, sections: { ...c.sections } }));
    for (const w of waiting) { // 청구데이터가 올라와 있는데 정산에 아직 안 넣은 것
      if (!w.customer) continue;
      let c = list.find(y => y.customer === w.customer);
      if (!c) list.push(c = { customer: w.customer, sections: {}, docs: [] });
      if (w.state === 'new' && (c.sections[w.section] || 'none') !== 'draft') c.sections[w.section] = 'data';
    }
    return list.sort((a, b) => a.customer.localeCompare(b.customer, 'ko'));
  }
  /** 다음에 할 일. 자료가 먼저, 그다음 문서 순서 */
  function todo(c) {
    const S = SIDE[side], out = [], by = s => Object.entries(c.sections).filter(([, v]) => v === s).map(([k]) => r.names[k] || k).join('·');
    if (by('none')) out.push(`${by('none')} 자료 올리기`);
    if (by('data')) out.push(`${by('data')} 정산에 넣기`);
    if (by('draft')) out.push(`${by('draft')} 확정`);
    if (out.length) return out;
    for (const d of c.docs.filter(y => y.role === side)) {
      const m = d.mark || {}, who = c.docs.filter(y => y.role === side).length > 1 ? `${d.party} ` : '';
      if (m.paid_on) continue;
      if (side === 'customer' && !d.mailed_at && !m.invoiced_on) out.push(`${who}정산서 보내기`);
      else if (d.mail_changed && !m.invoiced_on) out.push(`${who}금액이 바뀜, 정산서 다시 보내기`);
      else if (!m.invoiced_on) out.push(`${who}${S.ask || S.inv}`);
      else out.push(`${who}${S.paid} 확인${m.due_on ? ` (${md(m.due_on)}${m.due_on < today() ? ' 지남' : ''})` : ''}`);
    }
    return out;
  }
  function draw() {
    const S = SIDE[side], list = rows().map(c => ({ ...c, todo: todo(c), mine: c.docs.filter(d => d.role === side) }));
    const docs = list.flatMap(c => c.mine), amount = d => d.mark?.amount ?? d.total;
    const sum = f => docs.filter(f).reduce((a, d) => a + amount(d), 0);
    const settled = list.filter(c => Object.values(c.sections).length && Object.values(c.sections).every(v => v === 'done')).length;
    const shown = open ? list.filter(c => c.todo.length) : list, unlinked = waiting.filter(w => !w.customer).reduce((a, w) => a + w.cnt, 0);
    const step = (d, i) => {
      const m = d.mark || {}, late = m.due_on && !m.paid_on && m.due_on < today();
      return `<tr class="click" data-doc="${i}"><td></td><td style="padding-left:24px"><span class="stack"><b>${esc(d.party)}</b><span class="sub">${side === 'customer' ? '계약사' : esc(d.levels.map(l => `${l}차`).join(', ') || '협력사')}${d.unknown ? ` · 금액 모르는 ${won(d.unknown)}건 제외` : ''}</span></span></td>
        <td class="r"><b>${won(d.total)}</b>${m.amount != null && m.amount !== d.total ? `<div class="sub o">계산서 ${won(m.amount)}</div>` : ''}</td>
        <td>${d.mailed_at ? `${md(d.mailed_at)}${d.mail_changed ? '<div class="sub o">그 뒤 금액 바뀜</div>' : ''}` : '<span class="sub">—</span>'}</td><td>${md(m.invoiced_on) || '<span class="sub">—</span>'}</td>
        <td>${m.paid_on ? `<span class="pill green">${md(m.paid_on)} ${S.paid}</span>` : m.due_on ? `<span class="pill ${late ? 'orange' : ''}">${md(m.due_on)} 예정${late ? ' 지남' : ''}</span>` : '<span class="sub">—</span>'}${m.memo ? `<div class="sub">${esc(m.memo)}</div>` : ''}</td>
        <td class="r">${can('settle.edit') ? '<button type="button" class="btn sm">적기</button>' : ''}</td></tr>`;
    };
    let i = 0; const flat = [];
    const late = r.late.filter(m => m.role === side);
    page.innerHTML = `<section class="kpis" aria-label="정산 진행 요약">
      <div class="kpi"><span class="l">정산 확정</span><span class="v">${settled}<small> / ${list.length}곳</small></span><span class="sub">모든 항목을 확정한 고객사</span></div>
      <div class="kpi"><span class="l">${S.inv} 전</span><span class="v">${won(sum(d => !d.mark?.invoiced_on))}<small> 원</small></span><span class="sub">${docs.filter(d => !d.mark?.invoiced_on).length}건 · 부가세 포함</span></div>
      <div class="kpi${sum(d => d.mark?.invoiced_on && !d.mark.paid_on) ? ' warn' : ''}"><span class="l">${S.wait}</span><span class="v">${won(sum(d => d.mark?.invoiced_on && !d.mark.paid_on))}<small> 원</small></span><span class="sub">계산서는 있고 ${S.paid} 확인 전</span></div>
      <div class="kpi"><span class="l">${S.paid} 확인</span><span class="v">${won(sum(d => d.mark?.paid_on))}<small> 원</small></span><span class="sub">${docs.filter(d => d.mark?.paid_on).length}건</span></div></section>
    ${late.length ? `<section class="card"><div class="card-h"><h2>지난달까지 ${S.wait}</h2><span class="pill orange">${late.length}건</span></div><div class="scroll-x"><table class="t"><tbody>${late.map((m, k) => `<tr class="click" data-late="${k}"><td>${ymText(m.ym)}</td><td><b>${esc(m.customer)}</b> <span class="sub">${esc(m.party)}</span></td><td class="r">${m.amount == null ? '' : won(m.amount)}</td><td>계산서 ${md(m.invoiced_on)}</td><td>${m.due_on ? `${md(m.due_on)} 예정${m.due_on < today() ? ' <span class="sub o">지남</span>' : ''}` : ''}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
    ${unlinked ? `<div class="notice">청구데이터에 고객사를 정하지 않은 줄이 ${unlinked.toLocaleString('ko-KR')}건 있습니다. 청구데이터에서 고객사를 정해야 정산에 들어갑니다.</div>` : ''}
    <section class="card"><div class="card-h"><div class="seg" role="tablist" aria-label="정산 방향"><button type="button" role="tab" data-side="customer" aria-pressed="${side === 'customer'}">고객사 청구</button><button type="button" role="tab" data-side="partner" aria-pressed="${side === 'partner'}">협력사 지급</button></div>
      <label class="ck"><input type="checkbox" data-open${open ? ' checked' : ''}> 할 일이 남은 곳만</label><div class="spacer"></div><span class="sub">자료·확정·메일은 저절로 바뀌고, 계산서와 ${S.paid}은 줄을 눌러 적습니다</span></div>
      ${shown.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>고객사</th><th>정산 항목</th><th class="r">합계 (부가세 포함)</th><th>정산서 메일</th><th>${S.inv}</th><th>${S.paid}</th><th></th></tr></thead><tbody>
      ${shown.map(c => `<tr style="background:#FAFBFC"><td><b>${esc(c.customer)}</b></td><td class="wrap">${Object.entries(c.sections).map(([k, v]) => `<span class="pill ${STATE[v][1]}" style="margin:2px 4px 2px 0">${esc(r.names[k] || k)} ${STATE[v][0]}</span>`).join('') || '<span class="sub">계약 항목 없음</span>'}</td>
        <td colspan="5" class="wrap">${c.todo.length ? `<b style="color:var(--orange)">할 일</b> ${esc(c.todo.join(', '))}` : c.mine.length ? '<span class="pill green">마침</span>' : '<span class="sub">할 일 없음</span>'}</td></tr>${c.mine.map(d => { flat.push({ ...d, customer: c.customer, ym }); return step(d, i++); }).join('')}`).join('')}
      </tbody></table></div>` : `<div class="empty">${list.length ? '남은 할 일이 없습니다.' : '이 달에 정산할 계약이나 자료가 없습니다.'}</div>`}</section>`;
    page.querySelectorAll('[data-side]').forEach(b => { b.onclick = () => { side = b.dataset.side; draw(); }; });
    page.querySelector('[data-open]').onchange = e => { open = e.target.checked; draw(); };
    if (can('settle.edit')) {
      page.querySelectorAll('[data-doc]').forEach(tr => { tr.onclick = () => edit(flat[tr.dataset.doc]); });
      page.querySelectorAll('[data-late]').forEach(tr => { tr.onclick = () => { const m = late[tr.dataset.late]; edit({ ...m, mark: m, total: m.amount }); }; });
    }
  }
  function edit(d) {
    const S = SIDE[d.role], m = d.mark || {}, day = (k, l) => `<label class="field">${l}<input type="date" class="inp" name="${k}" value="${m[k] || ''}"${k === 'due_on' ? '' : ` max="${today()}"`}></label>`;
    const box = modal(`${d.customer} · ${ymText(d.ym)}`, `<form class="grid g2"><span class="sub" style="grid-column:1/-1">${esc(d.party)}${d.total == null ? '' : ` · 정산서 합계 ${won(d.total)}원 (부가세 포함)`}</span>${day('invoiced_on', S.inv)}<label class="field">계산서 금액 (비우면 정산서 합계)<input class="inp num" name="amount" inputmode="numeric" value="${m.amount == null ? '' : won(m.amount)}"></label>
      ${day('due_on', S.due)}${day('paid_on', S.on)}<label class="field" style="grid-column:1/-1">메모<input class="inp" name="memo" maxlength="300" value="${esc(m.memo || '')}"></label></form>`,
    { footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const form = box.el.querySelector('form'), ok = box.el.querySelector('[data-ok]');
    form.elements.amount.oninput = e => liveComma(e.target);
    const go = async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      const v = formData(form);
      if (v.invoiced_on && !v.amount && d.total != null) v.amount = d.total; // 계산서를 낸 뒤 정산이 바뀌어도 낸 금액을 알 수 있게
      try { await api('/settlement-progress', { method: 'PUT', body: { ...v, ym: d.ym, customer: d.customer, party: d.party, role: d.role } }); box.close(); toast('저장했습니다.'); await load(); } catch (e) { showErrors(form, e); }
      ok.disabled = false;
    };
    ok.onclick = go; form.onsubmit = e => { e.preventDefault(); go(); };
  }
}
