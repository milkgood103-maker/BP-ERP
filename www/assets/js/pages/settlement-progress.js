// 정산 진행 (12-29): 한 달 정산이 고객사마다 어디까지 왔는지와 고객사별 매출·매입·손익 (계산서·입금은 경리나라, 12-31 사용자)
// 고객사마다 다른 메뉴의 청구건(귀책 포함)을 모아 보이고, 확정 → 정산서 발송 → 정산 마감으로 끝냄 (12-31 사용자)
import { api, can, esc, fail, modal, pad, toast, won } from '../core.js';
import { gate } from '../settle-gate.js';
import { billItem, chargePills, chargeTable } from '../settle-charges.js';
import { settleMonth } from '../settle-import.js';

const STATE = { none: ['자료 전', ''], skip: ['정산없음', 'red'], data: ['자료 있음', 'navy'], draft: ['확인 중', 'orange'], done: ['확정', 'green'] };
const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const md = d => d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '';
const pct = (a, b) => (b > 0 ? `${(a / b * 100).toFixed(1)}%` : '—');
const red = v => (v < 0 ? ' style="color:var(--orange)"' : '');
let ym = '', open = false, unclosed = false;
const opened = new Set(), COLS = 9;

export async function render(page, actions) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">정산 진행을 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  ym ||= settleMonth();
  let r, waiting = [];
  const load = async () => {
    const at = ym;
    r = await api('/settlement-progress', { query: { ym } });
    waiting = []; draw();
    // 청구데이터를 하나하나 보는 것이라 표를 먼저 보이고 나중에 붙임
    try { const { items } = await api('/settlement-docs/pending', { query: { ym: at, done: 1 } }); if (at === ym && page.isConnected && items.length) { waiting = items; draw(); } } catch { /* 진행판은 그대로 */ }
  };
  const x = new Date(), months = new Set([ym]);
  x.setDate(1);
  for (let i = 0; i < 12; i++) { months.add(`${x.getFullYear()}-${pad(x.getMonth() + 1)}`); x.setMonth(x.getMonth() - 1); }
  actions.innerHTML = `<select class="inp" data-ym aria-label="정산월" style="width:auto">${[...months].sort().reverse().map(m => `<option value="${m}"${m === ym ? ' selected' : ''}>${ymText(m)}</option>`).join('')}</select>`;
  actions.querySelector('[data-ym]').onchange = e => { ym = e.target.value; load().catch(fail); };
  await load();

  function rows() {
    const list = r.items.map(c => ({ ...c, sections: { ...c.sections }, charges: [...c.charges] })), plain = n => n.replace(/\s|\(주\)|㈜|주식회사/g, '').toLowerCase();
    for (const w of waiting) { // 청구데이터가 올라와 있는데 정산에 아직 안 넣은 것
      if (!w.customer) continue;
      let c = list.find(y => plain(y.customer) === plain(w.customer));
      if (!c) list.push(c = { customer: w.customer, sections: {}, docs: [], pairs: [], charges: [], closed: null });
      c.charges.push(billItem(w));
      if (w.state === 'new' && (c.sections[w.section] || 'none') !== 'draft') c.sections[w.section] = 'data';
    }
    const order = ['supply', 'trip', 'bill', 'fault', 'extra'];
    list.forEach(c => c.charges.sort((a, b) => order.indexOf(a.src) - order.indexOf(b.src)));
    return list.sort((a, b) => a.customer.localeCompare(b.customer, 'ko'));
  }
  /** 확정하지 않은 정산 항목이 있는 고객사 */
  function left(c) { return Object.values(c.sections).some(v => v !== 'done' && v !== 'skip'); }
  function draw() {
    const list = rows(), planned = list.filter(c => Object.keys(c.sections).length), shown = list.filter(c => (!open || left(c)) && (!unclosed || !c.closed)), shut = list.filter(c => c.closed).length;
    const unlinked = waiting.filter(w => !w.customer).reduce((a, w) => a + w.cnt, 0);
    const total = l => l.reduce(([s, b], c) => [s + (c.money?.sale || 0), b + (c.money?.cost || 0)], [0, 0]);
    const [sale, cost] = total(list), none = '<span class="sub">—</span>', big = v => (r.can_money ? `${won(v)}<small> 원</small>` : '—');
    const cells = (s, b, bold = '') => (r.can_money && (s || b) ? `<td class="r">${won(s)}</td><td class="r">${won(b)}</td><td class="r"${red(s - b)}>${bold ? `<b>${won(s - b)}</b>` : won(s - b)}</td><td class="r"${red(s - b)}>${pct(s - b, s)}</td>` : `<td class="r">${none}</td>`.repeat(4));
    const mail = d => (d.no_send && (!d.mailed_at || d.mail_changed) ? '<span class="pill">발송 안 함</span>' : d.mailed_at ? `${md(d.mailed_at)} 보냄${d.mail_changed ? '<div class="sub o">그 뒤 금액 바뀜</div>' : ''}` : '<span class="sub">보내기 전</span>');
    /** 누가 누구에게 정산하는지의 한 줄 (1-2 사용자: "신도리코-Tw로지스 정산"). 매출 = 그 업체가 앞 업체에게 받는 공급가, 매입 = 아래 업체에 주는 공급가. 아래가 없는 곳은 매입을 알 수 없어 비움 */
    const pairRow = (c, p) => {
      const d = c.docs.find(x => x.party === p.party && x.role === p.role), lost = [p.unknown && `매출 모르는 ${won(p.unknown)}건 제외`, p.cost_unknown && `매입 모르는 ${won(p.cost_unknown)}건 제외`].filter(Boolean);
      const money = !r.can_money || p.cost != null ? cells(p.sale, p.cost || 0) : `<td class="r">${won(p.sale)}</td>${`<td class="r">${none}</td>`.repeat(3)}`;
      return `<tr><td></td><td class="wrap">${p.payer ? `${esc(p.payer)}-` : ''}${esc(p.party)} 정산 <span class="sub" style="white-space:nowrap">${p.role === 'customer' ? '고객사 청구' : esc(p.levels.map(l => `${l}차`).join(', ') || '협력사')}</span>${lost.length ? `<div class="sub o">${lost.join(' · ')}</div>` : ''}</td>${money}<td class="wrap">${Object.entries(p.counts).map(([k, n]) => `<span class="pill" style="margin:2px 4px 2px 0">${esc(r.names[k] || k)} ${won(n)}건</span>`).join('') || none}</td><td colspan="2">${d ? mail(d) : none}</td></tr>`;
    };
    const detail = c => Object.entries(c.money?.kinds || {}).map(([k, [s, b]]) => `<tr><td></td><td class="sub">${esc(r.names[k] || k)}${k === 'transport' && c.sections.transport !== 'done' ? ' (배차에 적은 금액)' : k === 'fault' ? ' (당사 귀책 배차)' : ''}</td>${cells(s, b)}<td colspan="3"></td></tr>`).join('')
      + c.pairs.map(p => pairRow(c, p)).join('')
      + (c.charges.length ? `<tr><td></td><td colspan="${COLS - 1}" style="white-space:normal"><b>고객사 청구건</b>${chargeTable(c.charges)}</td></tr>` : '')
      + (c.closed ? `<tr><td></td><td colspan="${COLS - 1}" class="sub" style="white-space:normal">${esc(c.closed.at.slice(0, 16))} ${esc(c.closed.by || '')} 마감${c.closed.detail.supply ? ` · 정산서 공급가액 ${won(c.closed.detail.supply)}` : ''}${c.closed.detail.left?.length ? `<div>남은 것을 확인하고 마감함: ${c.closed.detail.left.map(esc).join(' / ')}</div>` : ''}</td></tr>` : '');
    /** 확정 → 발송 → 마감 가운데 지금 할 것 */
    const finish = c => {
      if (c.closed) return `<span class="pill navy">마감 ${md(c.closed.at)}</span>${c.closed.changed ? '<div class="sub o">마감 뒤 금액 바뀜</div>' : ''}${r.can_reopen ? `<div><button type="button" class="btn sm" data-reopen="${esc(c.customer)}">마감 해제</button></div>` : ''}`;
      const wait = Object.values(c.sections).includes('draft') ? '확정 전' : c.docs.some(d => d.role === 'customer' && !d.no_send && (!d.mailed_at || d.mail_changed)) ? '발송 전' : '';
      return r.can_close ? `<button type="button" class="btn sm${wait ? '' : ' primary'}" data-close-month="${esc(c.customer)}">정산 마감</button>${wait ? `<div class="sub">${wait}</div>` : ''}` : `<span class="sub">${wait || '마감 전'}</span>`;
    };
    const line = c => {
      const bills = c.docs.filter(d => d.role === 'customer'), more = c.docs.length || c.charges.length || c.closed || Object.keys(c.money?.kinds || {}).length, on = opened.has(c.customer);
      return `<tr${more ? ` class="click" data-c="${esc(c.customer)}" tabindex="0" aria-expanded="${on}"` : ''}><td><b>${esc(c.customer)}</b></td><td class="wrap">${Object.entries(c.sections).map(([k, v]) => `<span class="pill ${STATE[v][1]}" style="margin:2px 4px 2px 0">${esc(r.names[k] || k)} ${STATE[v][0]}</span>`).join('') || '<span class="sub">—</span>'}</td>
        ${cells(c.money?.sale || 0, c.money?.cost || 0, 'b')}<td class="wrap" style="min-width:150px">${chargePills(c.charges)}</td><td>${bills.map(mail).join('<br>') || none}</td><td>${finish(c)}</td></tr>${on ? detail(c) : ''}`;
    };
    const [s1, b1] = total(shown);
    page.innerHTML = `<section class="kpis" aria-label="정산 진행 요약">
      <div class="kpi"><span class="l">정산 확정</span><span class="v">${planned.filter(c => !left(c)).length}<small> / ${planned.length}곳</small></span><span class="sub">모든 항목을 확정한 고객사</span><span class="sub">정산 마감 ${shut}곳</span></div>
      <div class="kpi"><span class="l">매출</span><span class="v">${big(sale)}</span><span class="sub">부가세 제외</span></div>
      <div class="kpi"><span class="l">매입</span><span class="v">${big(cost)}</span><span class="sub">부가세 제외</span></div>
      <div class="kpi dark"><span class="l">손익금</span><span class="v">${big(sale - cost)}</span><span class="sub">손익률 ${r.can_money ? pct(sale - cost, sale) : '—'}</span></div></section>
    ${r.can_money ? '' : '<div class="notice">매출·매입·손익을 보려면 수송의 "매출 금액 보기"와 "매입 금액 보기" 권한도 있어야 합니다.</div>'}
    ${r.gaps.length ? `<div class="notice">매출과 매입에 아직 다 들어가지 않았습니다. ${esc(r.gaps.join(', '))}</div>` : ''}
    ${unlinked ? `<div class="notice">청구데이터에 고객사를 정하지 않은 줄이 ${unlinked.toLocaleString('ko-KR')}건 있습니다. 청구데이터에서 고객사를 정해야 정산에 들어갑니다.</div>` : ''}
    ${r.hidden.length ? `<div class="notice">권한이 없어 청구 건을 볼 수 없는 메뉴: ${esc(r.hidden.join(', '))}</div>` : ''}
    <section class="card"><div class="card-h"><h2>고객사별 정산 현황</h2><label class="ck"><input type="checkbox" data-open${open ? ' checked' : ''}> 미확정</label><label class="ck"><input type="checkbox" data-unclosed${unclosed ? ' checked' : ''}> 미마감</label><div class="spacer"></div><span class="sub">확정한 정산과 배차 금액입니다. 급여·임대료 등은 손익 관리에서 봅니다. 줄을 누르면 항목별 금액, 업체마다 주고받는 정산, 청구건 내역이 나옵니다</span></div>
      ${shown.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>고객사</th><th>정산 항목</th><th class="r">매출</th><th class="r">매입</th><th class="r">손익금</th><th class="r">손익률</th><th>청구건</th><th>정산서 발송</th><th>마감</th></tr></thead><tbody>
      ${shown.map(line).join('')}
      <tr style="background:#FAFBFC"><td><b>합계</b></td><td class="sub">${shown.length}곳</td>${cells(s1, b1, 'b')}<td colspan="3"></td></tr></tbody></table></div>` : `<div class="empty">${list.length ? '조건에 맞는 고객사가 없습니다.' : '이 달에 정산할 계약이나 배차가 없습니다.'}</div>`}</section>`;
    page.querySelector('[data-open]').onchange = e => { open = e.target.checked; draw(); };
    page.querySelector('[data-unclosed]').onchange = e => { unclosed = e.target.checked; draw(); };
    const press = (sel, run) => page.querySelectorAll(sel).forEach(b => { b.onclick = e => { e.stopPropagation(); run(Object.values(b.dataset)[0]).catch(fail); }; b.onkeydown = e => e.stopPropagation(); });
    press('[data-close-month]', finishBox);
    press('[data-reopen]', async customer => {
      if (!confirm(`${customer} ${ymText(ym)} 정산 마감을 해제할까요? 해제하면 정산을 다시 고칠 수 있고, 고친 뒤 다시 마감해야 합니다.`)) return;
      await api('/settlement-progress/close', { method: 'POST', body: { ym, customer, closed: false } });
      toast('마감을 해제했습니다.'); await load();
    });
    page.querySelectorAll('[data-c]').forEach(tr => {
      const go = () => { const k = tr.dataset.c; opened.has(k) ? opened.delete(k) : opened.add(k); draw(); };
      tr.onclick = go; tr.onkeydown = e => { if (e.key === 'Enter') go(); };
    });
  }
  /** 정산 마감 창: 막는 것, 남은 것을 보여 주고 마감 */
  async function finishBox(customer) {
    const at = ym;
    let x = await api('/settlement-progress/check', { query: { ym: at, customer } });
    const m = modal(`${customer} ${ymText(at)} 정산 마감`, '<div data-body></div>', { footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-go>정산 마감</button>' });
    const body = m.el.querySelector('[data-body]'), go = m.el.querySelector('[data-go]');
    const links = { 'partner-settlements': '정산 검증', 'settlement-docs': '정산서 출력', 'carrier-bills': '청구데이터', supplies: '비품 구매', settlement: '수송 정산', 'settlement-extras/faults': '귀책', 'settlement-extras': '추가 정산 관리' };
    const rows = l => `<ul style="margin:6px 0 0;padding-left:18px;line-height:1.9">${l.map(i => `<li>${esc(i.text)}${links[i.to] ? ` <a href="#/${i.to}" data-leave>${links[i.to]}</a>` : ''}</li>`).join('')}</ul>`;
    const show = () => {
      const unsent = x.block.some(b => b.to === 'send'), mails = x.docs.filter(d => d.role === 'customer');
      body.innerHTML = `${mails.length ? `<table class="t"><thead><tr><th>고객사 정산서</th><th class="r">공급가액</th><th>발송</th></tr></thead><tbody>${mails.map(d => `<tr><td>${esc(d.party)}</td><td class="r">${won(d.supply)}</td><td>${d.no_send && (!d.mailed_at || d.mail_changed) ? '발송 안 함' : d.mailed_at ? `${md(d.mailed_at)}${d.mail_changed ? ' <span class="o">그 뒤 금액 바뀜</span>' : ''}` : '보내기 전'}</td></tr>`).join('')}</tbody></table>` : ''}
        ${x.block.length ? `<div style="margin-top:14px"><b class="o">먼저 해야 마감할 수 있습니다</b>${rows(x.block)}</div>` : ''}
        ${unsent ? `<div style="margin-top:10px">${r.can_send ? '<button type="button" class="btn" data-sent>정산서 발송 확정</button>' : ''} <span class="sub">정산서 출력에서 메일을 만들면 저절로 발송으로 적힙니다. 카톡 등 다른 방법으로 이미 보냈으면 발송 확정을 누르세요.</span></div>` : ''}
        ${x.left.length ? `<div style="margin-top:14px"><b>아직 남은 것</b>${rows(x.left)}</div>${x.block.length ? '' : '<label class="ck" style="margin-top:10px"><input type="checkbox" data-know> 남은 것을 확인했고 이대로 마감합니다</label>'}` : x.block.length ? '' : '<div style="margin-top:14px">남은 청구 건이 없습니다.</div>'}
        <div class="sub" style="margin-top:14px">마감하면 이 고객사의 ${ymText(at)} 정산 검증, 정산서 항목, 추가 정산을 고칠 수 없습니다. 고치려면 대표나 수석매니저가 마감을 해제해야 합니다.</div>`;
      const know = body.querySelector('[data-know]');
      go.disabled = !!x.block.length || !!know;
      if (know) know.onchange = () => { go.disabled = !know.checked; };
      body.querySelectorAll('[data-leave]').forEach(a => a.addEventListener('click', () => m.close()));
      body.querySelector('[data-sent]')?.addEventListener('click', async e => {
        e.target.disabled = true;
        try { if (!await gate(at, [customer], 'output')) { e.target.disabled = false; return; } await api('/settlement-progress/sent', { method: 'POST', body: { ym: at, customer } }); x = await api('/settlement-progress/check', { query: { ym: at, customer } }); toast('발송 확정했습니다.'); show(); load().catch(fail); } catch (err) { e.target.disabled = false; fail(err); }
      });
    };
    go.onclick = async () => {
      go.disabled = true;
      try { await api('/settlement-progress/close', { method: 'POST', body: { ym: at, customer, closed: true, left: x.left.map(i => i.text) } }); m.close(); toast(`${customer} 정산을 마감했습니다.`); await load(); } catch (err) { go.disabled = false; fail(err); }
    };
    show();
  }
}
