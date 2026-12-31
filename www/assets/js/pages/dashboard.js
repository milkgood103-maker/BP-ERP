import { api, can, esc, mdhm, today, won } from '../core.js';
import { weekBoard } from './inouts.js';
import { arriveShortcut, installHint, isMobile } from '../mobile.js';

const ISSUE = { stuck: ['orange', '완료 처리 필요 · 상차 대기 30분 경과'], no_car: ['orange', '지연 우려 · 차량 정보 없음'], unassigned: ['orange', '미배정'], late: ['orange', '도착 지연 우려'], no_pod: ['orange', '인수증 누락'] };

export async function render(page, actions) {
  actions.innerHTML = `<label class="field inline">기준일<input type="date" class="inp" data-date value="${today()}"></label>`;
  const input = actions.querySelector('[data-date]');
  input.onchange = () => load(input.value);
  async function load(date) {
    const [r, subs, inouts] = await Promise.all([api('/transport/dashboard', { query: { date } }), can('transport.dispatch.edit') ? api('/transport/submissions').catch(() => ({ items: [] })) : { items: [] }, can('inout.view') ? weekBoard(date).catch(() => null) : null]);
    const c = r.counts, m = r.month;
    const total = c.waiting + c.assigned + (c.in_transit || 0) + c.delivered;
    page.innerHTML = `${isMobile() ? installHint() : ''}${inouts?.html || ''}${isMobile() ? arriveShortcut() : ''}
    <section class="kpis" aria-label="오늘의 배차">
      <a class="kpi" href="#/dispatch"><span class="l">오늘 배차</span><span class="v">${total}<small> 건</small></span><span class="sub">${esc(date)} 상차 기준</span></a>
      <a class="kpi${c.waiting ? ' warn' : ''}" href="#/dispatch"><span class="l">배차 대기 (미배정)</span><span class="v">${c.waiting}<small> 건</small></span><span class="sub">수송사 배정 필요</span></a>
      <a class="kpi" href="#/dispatch"><span class="l">상차 대기</span><span class="v">${c.assigned + (c.in_transit || 0)}<small> 건</small></span><span class="sub">협력사 발송 후 고객사 안내 전</span></a>
      <a class="kpi" href="#/dispatch"><span class="l">완료</span><span class="v">${c.delivered}<small> 건</small></span><span class="sub">도착 처리됨</span></a>
    </section>
    ${m ? `<section class="kpis" aria-label="이번 달 수송 손익">
      <div class="kpi"><span class="l">${esc(m.ym)} 매출</span><span class="v">${won(m.sale)}<small> 원</small></span><span class="sub">${m.trips}건</span></div>
      <div class="kpi"><span class="l">매입</span><span class="v">${won(m.purchase)}<small> 원</small></span><span class="sub">수송사 지급</span></div>
      <div class="kpi dark"><span class="l">수송 마진</span><span class="v">${won(m.margin)}<small> 원</small></span><span class="sub">마진율 ${m.margin_rate ?? '—'}%</span></div>
      <div class="kpi"><span class="l">당사 귀책 비용</span><span class="v" style="color:var(--orange)">${won(m.fault_cost)}<small> 원</small></span><span class="sub">청구 없음 · 당사 부담</span></div>
    </section>` : ''}
    <div class="split">
      <section class="card list">
        <div class="card-h"><h2>확인 필요</h2><span class="sub">최근 7일 · 미배정, 지연 우려, 완료 처리 필요</span></div>
        ${r.attention.length && isMobile() ? `<div class="m-list" style="padding:12px">${r.attention.map(a => `<button type="button" class="m-card" data-go="${a.id}"><span class="m-row"><b class="m-time">${esc(mdhm(a.load_at))}</b><span class="m-cust">${esc(a.customer_name)}</span></span><span class="m-path"><span>${esc(a.origin)}</span><span class="e">${esc(a.destination)}</span></span><span class="tag o" style="align-self:flex-start">${ISSUE[a.issue][1]}</span></button>`).join('')}</div>`
        : r.attention.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>배차번호</th><th>상차</th><th>고객사</th><th>구간</th><th>확인 사항</th></tr></thead><tbody>
        ${r.attention.map(a => `<tr class="click" data-go="${a.id}"><td><b>${esc(a.dispatch_no)}</b></td><td>${esc(mdhm(a.load_at))}</td><td>${esc(a.customer_name)}</td><td class="wrap">${esc(a.origin)} → ${esc(a.destination)}</td><td><span class="pill ${ISSUE[a.issue][0]}">${ISSUE[a.issue][1]}</span></td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty">확인할 배차가 없습니다.</div>'}
      </section>
      <section class="card panel" style="position:static">
        <div class="card-h"><h2>협력사 입력 도착</h2><span class="pill ${subs.items.length ? 'orange' : ''}">${subs.items.length}건</span></div>
        ${subs.items.length ? `<div class="scroll-x"><table class="t"><tbody>
        ${subs.items.map(s => `<tr class="click" data-go="${s.id}"><td><span class="stack"><b>${esc(s.dispatch_no)} · ${esc(s.customer_name)}</b><span class="sub">${esc(s.carrier_name)} · ${esc(s.plate_no)} ${esc(s.driver_name)} · 도착예정 ${esc(mdhm(s.eta_at))}</span></span></td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty">새로 들어온 입력이 없습니다.<br><span class="sub">협력사가 링크로 입력하면 여기에 뜹니다.</span></div>'}
      </section>
    </div>`;
    inouts?.bind(page);
    page.querySelectorAll('[data-go]').forEach(tr => tr.onclick = () => { location.hash = `#/dispatch/${tr.dataset.go}`; });
  }
  await load(input.value);
}
