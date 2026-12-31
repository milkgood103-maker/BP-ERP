// 정산 진행 (12-29): 한 달 정산이 고객사마다 어디까지 왔는지와 고객사별 매출·매입·손익. 적는 것은 없음 (계산서·입금은 경리나라, 12-31 사용자)
import { api, can, esc, fail, pad, won } from '../core.js';
import { settleMonth } from '../settle-import.js';

const STATE = { none: ['자료 전', ''], data: ['자료 있음', 'navy'], draft: ['확인 중', 'orange'], done: ['확정', 'green'] };
const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const md = d => d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : '';
const pct = (a, b) => (b > 0 ? `${(a / b * 100).toFixed(1)}%` : '—');
const red = v => (v < 0 ? ' style="color:var(--orange)"' : '');
let ym = '', open = false;
const opened = new Set();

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
  /** 확정하지 않은 정산 항목이 있는 고객사 */
  function left(c) { return Object.values(c.sections).some(v => v !== 'done'); }
  function draw() {
    const list = rows(), planned = list.filter(c => Object.keys(c.sections).length), shown = open ? list.filter(left) : list;
    const unlinked = waiting.filter(w => !w.customer).reduce((a, w) => a + w.cnt, 0);
    const total = l => l.reduce(([s, b], c) => [s + (c.money?.sale || 0), b + (c.money?.cost || 0)], [0, 0]);
    const [sale, cost] = total(list), none = '<span class="sub">—</span>', big = v => (r.can_money ? `${won(v)}<small> 원</small>` : '—');
    const cells = (s, b, bold = '') => (r.can_money && (s || b) ? `<td class="r">${won(s)}</td><td class="r">${won(b)}</td><td class="r"${red(s - b)}>${bold ? `<b>${won(s - b)}</b>` : won(s - b)}</td><td class="r"${red(s - b)}>${pct(s - b, s)}</td>` : `<td class="r">${none}</td>`.repeat(4));
    const mail = d => (d.mailed_at ? `${md(d.mailed_at)} 보냄${d.mail_changed ? '<div class="sub o">그 뒤 금액 바뀜</div>' : ''}` : '<span class="sub">보내기 전</span>');
    const detail = c => Object.entries(c.money?.kinds || {}).map(([k, [s, b]]) => `<tr><td></td><td class="sub">${esc(r.names[k] || k)}${k === 'transport' && c.sections.transport !== 'done' ? ' (배차에 적은 금액)' : k === 'fault' ? ' (당사 귀책 배차)' : ''}</td>${cells(s, b)}<td></td></tr>`).join('')
      + c.docs.map(d => `<tr><td></td><td colspan="5"><span class="sub">정산서</span> ${esc(d.party)} <span class="sub">${d.role === 'customer' ? '고객사 청구' : esc(d.levels.map(l => `${l}차`).join(', ') || '협력사')} · 부가세 포함 ${won(d.total)}${d.unknown ? ` · 금액 모르는 ${won(d.unknown)}건 제외` : ''}</span></td><td>${mail(d)}</td></tr>`).join('');
    const line = c => {
      const bills = c.docs.filter(d => d.role === 'customer'), more = c.docs.length || Object.keys(c.money?.kinds || {}).length, on = opened.has(c.customer);
      return `<tr${more ? ` class="click" data-c="${esc(c.customer)}" tabindex="0" aria-expanded="${on}"` : ''}><td><b>${esc(c.customer)}</b></td><td class="wrap">${Object.entries(c.sections).map(([k, v]) => `<span class="pill ${STATE[v][1]}" style="margin:2px 4px 2px 0">${esc(r.names[k] || k)} ${STATE[v][0]}</span>`).join('') || '<span class="sub">배차만 있음</span>'}</td>
        ${cells(c.money?.sale || 0, c.money?.cost || 0, 'b')}<td>${bills.map(mail).join('<br>') || none}</td></tr>${on ? detail(c) : ''}`;
    };
    const [s1, b1] = total(shown);
    page.innerHTML = `<section class="kpis" aria-label="정산 진행 요약">
      <div class="kpi"><span class="l">정산 확정</span><span class="v">${planned.filter(c => !left(c)).length}<small> / ${planned.length}곳</small></span><span class="sub">모든 항목을 확정한 고객사</span></div>
      <div class="kpi"><span class="l">매출</span><span class="v">${big(sale)}</span><span class="sub">부가세 제외</span></div>
      <div class="kpi"><span class="l">매입</span><span class="v">${big(cost)}</span><span class="sub">부가세 제외</span></div>
      <div class="kpi dark"><span class="l">손익금</span><span class="v">${big(sale - cost)}</span><span class="sub">손익률 ${r.can_money ? pct(sale - cost, sale) : '—'}</span></div></section>
    ${r.can_money ? '' : '<div class="notice">매출·매입·손익을 보려면 수송의 "매출 금액 보기"와 "매입 금액 보기" 권한도 있어야 합니다.</div>'}
    ${r.gaps.length ? `<div class="notice">매출과 매입에 아직 다 들어가지 않았습니다. ${esc(r.gaps.join(', '))}</div>` : ''}
    ${unlinked ? `<div class="notice">청구데이터에 고객사를 정하지 않은 줄이 ${unlinked.toLocaleString('ko-KR')}건 있습니다. 청구데이터에서 고객사를 정해야 정산에 들어갑니다.</div>` : ''}
    <section class="card"><div class="card-h"><label class="ck"><input type="checkbox" data-open${open ? ' checked' : ''}> 미확정</label><div class="spacer"></div><span class="sub">확정한 정산과 배차 금액입니다. 급여·임대료 등은 손익 관리에서 봅니다. 줄을 누르면 항목별 금액과 정산서가 나옵니다</span></div>
      ${shown.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>고객사</th><th>정산 항목</th><th class="r">매출</th><th class="r">매입</th><th class="r">손익금</th><th class="r">손익률</th><th>정산서 메일</th></tr></thead><tbody>
      ${shown.map(line).join('')}
      <tr style="background:#FAFBFC"><td><b>합계</b></td><td class="sub">${shown.length}곳</td>${cells(s1, b1, 'b')}<td></td></tr></tbody></table></div>` : `<div class="empty">${list.length ? '모두 확정했습니다.' : '이 달에 정산할 계약이나 배차가 없습니다.'}</div>`}</section>`;
    page.querySelector('[data-open]').onchange = e => { open = e.target.checked; draw(); };
    page.querySelectorAll('[data-c]').forEach(tr => {
      const go = () => { const k = tr.dataset.c; opened.has(k) ? opened.delete(k) : opened.add(k); draw(); };
      tr.onclick = go; tr.onkeydown = e => { if (e.key === 'Enter') go(); };
    });
  }
}
