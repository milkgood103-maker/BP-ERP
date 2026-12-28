// 급여명세서: 확정하고 공개한 것만. 직원은 본인 것만, 대표·수석매니저(payslip.view)는 전 직원 것 (12-28 사용자)
import { api, can, esc, icon, options, won } from '../core.js';
import { isMobile } from '../mobile.js';
import { download } from '../xlsx.js';
import { once, printSlip, slipHtml, slipName, slipPdf } from '../payslip.js';

const seen = { year: '', paid: '', name: '' }; // 명세서를 보고 돌아와도 고른 조건 그대로

export async function render(page, actions, [tab, id]) {
  const all = can('payslip.view');
  if (tab === 'staff' && id && all) return paper(page, actions, `/payroll/slips/${encodeURIComponent(id)}`, '#/my-payslips');
  if (tab && !['staff', 'mine'].includes(tab)) return paper(page, actions, `/payroll/my/${encodeURIComponent(tab)}`, all ? '#/my-payslips/mine' : '#/my-payslips');
  actions.innerHTML = '';
  const mine = !all || tab === 'mine';
  page.innerHTML = `${all ? `<div class="seg" role="group" aria-label="급여명세서 범위" style="align-self:flex-start">${[['staff', '전 직원'], ['mine', '내 명세서']].map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${mine === (k === 'mine')}">${l}</button>`).join('')}</div>` : ''}<div data-body style="display:flex;flex-direction:column;gap:16px;min-width:0"></div>`;
  page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { location.hash = b.dataset.tab === 'mine' ? '#/my-payslips/mine' : '#/my-payslips'; }; });
  await (mine ? own : staff)(page.querySelector('[data-body]'));
}

async function paper(page, actions, path, back) {
  const { slip } = await api(path);
  actions.innerHTML = `<a class="btn" href="${back}" style="text-decoration:none">목록</a><button type="button" class="btn" data-print>인쇄</button><button type="button" class="btn primary" data-pdf>${icon.down}PDF</button>`;
  page.innerHTML = slipHtml(slip);
  actions.querySelector('[data-print]').onclick = () => printSlip(slip);
  once(actions.querySelector('[data-pdf]'), async () => download(await slipPdf(page), `${slipName(slip)}.pdf`));
}

const NEW = '<span class="pill navy">새 명세서</span>';
async function own(box) {
  const { items } = await api('/payroll/my');
  box.innerHTML = `<section class="card"><div class="card-h"><h2>급여명세서</h2><span class="sub">본인과 대표·수석매니저만 볼 수 있습니다</span></div>
    ${items.length && isMobile() ? `<div class="m-list" style="padding:12px">${items.map(x => `<button type="button" class="m-card" data-id="${x.id}"><span class="m-row"><b class="m-cust">${esc(x.paid_on)} 지급</b>${x.seen_at ? '' : NEW}<b>${won(x.net)}원</b></span><span class="sub">정산기간 ${esc(x.from)} ~ ${esc(x.to)}</span></button>`).join('')}</div>`
    : items.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>지급일</th><th>정산기간</th><th class="r">차인지급액</th><th></th></tr></thead><tbody>
    ${items.map(x => `<tr class="click" data-id="${x.id}"><td><b>${esc(x.paid_on)}</b></td><td>${esc(x.from)} ~ ${esc(x.to)}</td><td class="r">${won(x.net)}원</td><td>${x.seen_at ? '' : NEW}</td></tr>`).join('')}</tbody></table></div>`
    : '<div class="empty">아직 받은 급여명세서가 없습니다.</div>'}</section>`;
  box.querySelectorAll('[data-id]').forEach(tr => { tr.onclick = () => { location.hash = `#/my-payslips/${tr.dataset.id}`; }; });
}

/** 전 직원: 해·지급일·이름으로 찾기 */
async function staff(box) {
  const r = await api('/payroll/slips', { query: { year: seen.year } });
  const now = new Date().getFullYear(), days = [...new Set(r.items.map(x => x.paid_on))];
  if (!days.includes(seen.paid)) seen.paid = '';
  const years = [...new Set([now + 1, now, now - 1, now - 2, r.year])].filter(y => y >= 2026).sort((a, b) => b - a);
  box.innerHTML = `<section class="card"><div class="card-b" style="padding:14px 20px"><div class="filters">
      <label class="field">연도<select class="inp sm" name="year" style="width:110px">${options(years.map(y => ({ id: y, name: `${y}년` })), r.year)}</select></label>
      <label class="field">지급일<select class="inp sm" name="paid" style="width:150px">${options(days.map(d => ({ id: d, name: d })), seen.paid, { empty: '전체' })}</select></label>
      <label class="field">직원 이름<input class="inp sm" name="who" value="${esc(seen.name)}" style="width:150px"></label></div></div></section>
    <section class="card"><div class="card-h"><h2>급여명세서 <span data-n></span></h2><span class="sub">공개한 명세서만 나옵니다. 다른 직원의 명세서를 열면 이력에 남습니다</span></div><div data-list></div></section>`;
  const $ = q => box.querySelector(q);
  const draw = () => {
    const key = s => s.replace(/\s/g, '').toLowerCase(), list = r.items.filter(x => (!seen.paid || x.paid_on === seen.paid) && key(x.name).includes(key(seen.name)));
    const state = x => x.seen_at ? '<span class="pill green">직원이 확인함</span>' : '<span class="pill">확인 전</span>';
    $('[data-n]').textContent = `${list.length}장`;
    $('[data-list]').innerHTML = !list.length ? `<div class="empty">${r.items.length ? '조건에 맞는 명세서가 없습니다.' : '공개한 급여명세서가 없습니다. 급여 관리에서 급여를 확정하고 [명세서 공개]를 누르면 나옵니다.'}</div>`
      : isMobile() ? `<div class="m-list" style="padding:12px">${list.map(x => `<button type="button" class="m-card" data-id="${x.id}" data-mine="${x.mine ? 1 : ''}"><span class="m-row"><b class="m-cust">${esc(x.name)}</b>${state(x)}<b>${won(x.net)}원</b></span><span class="sub">${esc([x.belong, `${x.paid_on} 지급`].filter(Boolean).join(' · '))} · ${esc(x.from)} ~ ${esc(x.to)}</span></button>`).join('')}</div>`
      : `<div class="scroll-x"><table class="t"><thead><tr><th>직원</th><th>소속</th><th>지급일</th><th>정산기간</th><th class="r">지급 합계</th><th class="r">공제 합계</th><th class="r">차인지급액</th><th>확인</th></tr></thead><tbody>${list.map(x => `<tr class="click" data-id="${x.id}" data-mine="${x.mine ? 1 : ''}"><td><b>${esc(x.name)}</b></td><td>${esc(x.belong || '—')}</td><td>${esc(x.paid_on)}</td><td>${esc(x.from)} ~ ${esc(x.to)}</td><td class="r">${won(x.gross)}</td><td class="r">${won(x.off)}</td><td class="r"><b>${won(x.net)}</b></td><td>${state(x)}</td></tr>`).join('')}</tbody></table></div>`;
    // 본인 것은 본인 화면으로 열어야 확인한 시각이 남음
    box.querySelectorAll('[data-id]').forEach(tr => { tr.onclick = () => { location.hash = tr.dataset.mine ? `#/my-payslips/${tr.dataset.id}` : `#/my-payslips/staff/${tr.dataset.id}`; }; });
  };
  $('[name=year]').onchange = e => { seen.year = e.target.value; seen.paid = ''; staff(box); };
  $('[name=paid]').onchange = e => { seen.paid = e.target.value; draw(); };
  $('[name=who]').oninput = e => { seen.name = e.target.value; draw(); };
  draw();
}
