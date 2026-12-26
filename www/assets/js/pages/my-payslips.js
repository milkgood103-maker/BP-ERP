// 급여명세서: 본인 것만. 확정하고 보낸 것만 보임
import { api, esc, icon, won } from '../core.js';
import { isMobile } from '../mobile.js';
import { download } from '../xlsx.js';
import { once, printSlip, slipHtml, slipName, slipPdf } from '../payslip.js';

export async function render(page, actions, [id]) {
  if (id) {
    const { slip } = await api(`/payroll/my/${encodeURIComponent(id)}`);
    actions.innerHTML = `<a class="btn" href="#/my-payslips" style="text-decoration:none">목록</a><button type="button" class="btn" data-print>인쇄</button><button type="button" class="btn primary" data-pdf>${icon.down}PDF</button>`;
    page.innerHTML = slipHtml(slip);
    actions.querySelector('[data-print]').onclick = () => printSlip(slip);
    once(actions.querySelector('[data-pdf]'), async () => download(await slipPdf(page), `${slipName(slip)}.pdf`));
    return;
  }
  const { items } = await api('/payroll/my');
  page.innerHTML = `<section class="card"><div class="card-h"><h2>급여명세서</h2><span class="sub">나만 볼 수 있습니다</span></div>
    ${items.length && isMobile() ? `<div class="m-list" style="padding:12px">${items.map(x => `<button type="button" class="m-card" data-id="${x.id}"><span class="m-row"><b class="m-cust">${esc(x.paid_on)} 지급</b>${x.seen_at ? '' : '<span class="pill navy">새 명세서</span>'}<b>${won(x.net)}원</b></span><span class="sub">정산기간 ${esc(x.from)} ~ ${esc(x.to)}</span></button>`).join('')}</div>`
    : items.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>지급일</th><th>정산기간</th><th class="r">차인지급액</th><th></th></tr></thead><tbody>
    ${items.map(x => `<tr class="click" data-id="${x.id}"><td><b>${esc(x.paid_on)}</b></td><td>${esc(x.from)} ~ ${esc(x.to)}</td><td class="r">${won(x.net)}원</td><td>${x.seen_at ? '' : '<span class="pill navy">새 명세서</span>'}</td></tr>`).join('')}</tbody></table></div>`
    : '<div class="empty">아직 받은 급여명세서가 없습니다.</div>'}</section>`;
  page.querySelectorAll('[data-id]').forEach(tr => { tr.onclick = () => { location.hash = `#/my-payslips/${tr.dataset.id}`; }; });
}
