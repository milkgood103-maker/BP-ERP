// 수송 정산: 월별 고객사(청구처)·운영사(1차)·수송사(수송협력사) 정산, 당사 귀책 내역, 확정, 월 마감, 엑셀(CSV)
import { api, can, esc, fail, icon, modal, num, toast, won } from '../core.js';
import { settleMonth } from '../settle-import.js';

let ym = settleMonth(); // 1~10일은 전월 (2027-01-02 사용자)
let tab = 'sales';

function months() {
  const out = []; const x = new Date(); x.setDate(1);
  for (let i = 0; i < 13; i++) { out.push(`${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`); x.setMonth(x.getMonth() - 1); }
  return out;
}

export async function render(page, actions) {
  actions.innerHTML = `
    <label class="field inline" style="flex-direction:row;align-items:center;gap:8px">정산월<select class="inp" data-ym style="width:auto">${months().map(m => `<option value="${m}"${m === ym ? ' selected' : ''}>${m.replace('-', '년 ')}월</option>`).join('')}</select></label>
    <button type="button" class="btn" data-export>${icon.down}엑셀 내보내기</button>
    ${can('transport.settlement.close') ? '<button type="button" class="btn primary" data-close-month></button>' : ''}`;
  actions.querySelector('[data-ym]').onchange = e => { ym = e.target.value; load(); };
  actions.querySelector('[data-export]').onclick = () => exportMenu();
  async function load() {
    let r;
    try { r = await api('/transport/settlement', { query: { ym } }); } catch (e) { fail(e); return; }
    const s = r.summary, closed = !!r.closed;
    const cm = actions.querySelector('[data-close-month]');
    if (cm) {
      cm.textContent = closed ? '마감 해제' : '월 마감 확정';
      cm.className = closed ? 'btn warn' : 'btn primary';
      cm.onclick = async () => {
        if (!confirm(closed ? `${ym} 마감을 해제할까요? 해제하면 배차 금액을 다시 고칠 수 있습니다.` : `${ym} 정산을 마감할까요? 마감 후에는 이 달 배차를 고칠 수 없습니다.`)) return;
        try { await api('/transport/settlement/close', { method: 'POST', body: { ym, closed: !closed } }); toast(closed ? '마감을 해제했습니다.' : '마감했습니다.'); load(); } catch (e) { fail(e); }
      };
    }
    const canConfirm = can('transport.settlement.confirm') && !closed;
    page.innerHTML = `
    ${closed ? `<div class="notice navy">${esc(ym)} 정산은 ${esc(String(r.closed.closed_at).slice(0, 16))}에 ${esc(r.closed.closed_by_name || '')}님이 마감했습니다. 이 달 배차는 수정할 수 없습니다.</div>` : ''}
    <section class="kpis" aria-label="정산 요약">
      <div class="kpi"><span class="l">고객사 매출</span><span class="v">${won(s.sale)}<small> 원</small></span><span class="sub">${s.trips}건 · 고객사(청구처) ${s.customers}곳</span></div>
      <div class="kpi"><span class="l">운영사 지급 (매입)</span><span class="v">${won(s.purchase)}<small> 원</small></span><span class="sub">운영사 ${s.carriers}곳 · 수송사 운임 ${won(s.haul)}원(참고)</span></div>
      <div class="kpi dark"><span class="l">수송 마진</span><span class="v">${won(s.margin)}<small> 원</small></span><span class="sub">마진율 ${s.margin_rate ?? '—'}%</span></div>
      <div class="kpi"><span class="l">당사 귀책 비용 (청구 없음)</span><span class="v" style="color:var(--orange)">${won(s.fault_cost)}<small> 원</small></span><span class="sub">${s.fault_trips}건${r.fault.length ? ' · ' + r.fault.map(f => `${esc(f.reason)} ${f.trips}`).join(' · ') : ''}</span></div>
      <div class="kpi${s.unconfirmed || s.unassigned ? ' warn' : ''}"><span class="l">마감 전 확인</span><span class="v">${s.unconfirmed}<small> 곳 미확정</small></span><span class="sub">미배정 ${s.unassigned}건</span></div>
    </section>
    ${r.hauls.length ? `<section class="card" style="padding:12px 16px;display:flex;gap:8px;flex-wrap:wrap;align-items:center"><b style="margin-right:4px">수송사별</b>${r.hauls.map(h => `<button type="button" class="btn sm" data-detail="hauls:${h.party_id}" data-name="${esc(h.name)}" title="고객사 청구 ${won(h.sale)}원 · 운영사 지급 ${won(h.purchase)}원"><b>${esc(h.name)}</b>&nbsp;${h.trips}건 · 청구 ${won(h.haul)}원</button>`).join('')}<span class="sub">청구 = 수송 운임 + 실비(추가비)</span></section>` : ''}
    <section class="card">
      <div class="card-h">
        <div class="seg" role="tablist" aria-label="정산 구분">
          <button type="button" role="tab" data-tab="sales" aria-pressed="${tab === 'sales'}" aria-selected="${tab === 'sales'}">고객사 정산</button>
          <button type="button" role="tab" data-tab="purchases" aria-pressed="${tab === 'purchases'}" aria-selected="${tab === 'purchases'}">운영사 정산</button>
          <button type="button" role="tab" data-tab="hauls" aria-pressed="${tab === 'hauls'}" aria-selected="${tab === 'hauls'}">수송사 정산</button>
          <button type="button" role="tab" data-tab="fault" aria-pressed="${tab === 'fault'}" aria-selected="${tab === 'fault'}">당사 귀책${s.fault_trips ? ` ${s.fault_trips}` : ''}</button>
        </div>
        <div class="spacer"></div><span class="sub">상차일 기준 · ${{ sales: '청구처가 따로 있으면 청구처를 고객사로 봅니다 · 합적 분할분은 나뉘어 잡힙니다', purchases: '1차 협력사(운영사)에 지급하는 운임 + 추가비', hauls: '수송협력사 운임 + 추가비 · 운영사가 지급하는 금액이라 마진에는 안 들어갑니다', fault: '고객사 청구 없이 당사가 부담하는 비용' }[tab] || ''}</span>
      </div>
      <div class="scroll-x">${tab === 'sales' ? salesTable(r.sales, canConfirm) : tab === 'hauls' ? haulTable(r.hauls, canConfirm) : tab === 'fault' ? faultTable(r.fault_rows, r.fault) : buyTable(r.purchases, canConfirm)}</div>
    </section>`;
    page.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab; load(); });
    page.querySelectorAll('[data-confirm]').forEach(b => b.onclick = async () => {
      const [type, id, on] = b.dataset.confirm.split(':');
      const ids = id.split(',').map(Number);
      try { await api('/transport/settlement/confirm', { method: 'POST', body: { ym, party_type: type, party_id: ids[0], party_ids: ids, confirmed: on === '1' } }); load(); } catch (e) { fail(e); }
    });
    page.querySelectorAll('[data-open]').forEach(tr => tr.onclick = () => { location.hash = `#/dispatch/${tr.dataset.open}`; });
    fillSubRows(page, ym, tab);
    page.querySelectorAll('[data-detail]').forEach(tr => tr.onclick = e => {
      if (e.target.closest('button') && !e.target.closest('button').dataset.detail) return;
      const [type, key] = tr.dataset.detail.split(':');
      openDetail(ym, type, key, tr.dataset.name);
    });
  }
  function exportMenu() {
    const go = async type => {
      try {
        const res = await api('/transport/settlement/export', { query: { ym, type }, raw: true });
        const blob = await res.blob();
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${{ sales: '고객사정산', purchases: '운영사정산', hauls: '수송사정산', fault: '당사귀책', detail: '배차상세' }[type]}_${ym}.csv` });
        a.click(); URL.revokeObjectURL(a.href);
      } catch (e) { fail(e); }
    };
    go(tab);
    go('detail');
    toast('정산표와 배차 상세 2개 파일을 내려받습니다.');
  }
  await load();
}

/** 금액 권한이 없으면 서버가 금액을 null 로 보냄: 합계도 0 이 아니라 — 로 */
const noAmt = (rows, t, map) => { for (const [k, f] of Object.entries(map)) if (rows.some(r => r[f] === null)) t[k] = null; return t; };
const rateOf = (sale, buy) => sale && buy != null ? ((sale - buy) / sale * 100).toFixed(1) : '—';

const pillConf = (c, type, id, canConfirm) => c
  ? `<span class="pill green">확정</span>${canConfirm && can('transport.settlement.unconfirm') ? ` <button type="button" class="btn link sm" data-confirm="${type}:${id}:0">해제</button>` : ''}`
  : canConfirm ? `<button type="button" class="btn sm" data-confirm="${type}:${id}:1">확정</button>` : '<span class="pill orange">미확정</span>';

const TYPE_LABEL = { customer: '고객사', operator: '운영사', carrier: '협력사' };
/** 고객사 정산 = 청구처별 (12-22 사용자: 청구처가 따로 있으면 청구처를 고객사로 봄). 청구처에 고객사가 여러 곳이면 아래에 내역 */
function salesTable(rows, canConfirm) {
  if (!rows.length) return '<div class="empty">이 달 매출이 없습니다.</div>';
  const t = rows.reduce((a, r) => ({ trips: a.trips + r.trips, km: a.km + r.distance_km, sale: a.sale + r.sale, ex: a.ex + r.extra_sale, buy: a.buy + r.purchase }), { trips: 0, km: 0, sale: 0, ex: 0, buy: 0 });
  noAmt(rows, t, { sale: 'sale', ex: 'extra_sale', buy: 'purchase' });
  return `<table class="t"><thead><tr><th>고객사 (청구처)</th><th class="r">건수</th><th class="r">운송거리</th><th class="r">매출</th><th class="r">그중 추가비</th><th class="r">대응 매입</th><th class="r">마진율</th><th>상태</th></tr></thead><tbody>
  ${rows.map(r => {
    const other = r.shippers.length > 1 || (r.shippers[0] && r.shippers[0].name !== r.name);
    return `<tr data-detail="sales:${r.partner_id ?? 'c' + r.party_ids.join(',')}" data-name="${esc(r.name)}" style="cursor:pointer"><td><span class="stack"><b>${esc(r.name)}</b>${r.types.filter(x => x !== 'customer').map(x => `<span class="tag">${x === 'operator' ? '센터 운영사' : TYPE_LABEL[x]}</span>`).join('')}${r.split_trips ? `<span class="tag">합적 분할 ${r.split_trips}건 포함</span>` : ''}${other ? `<span class="sub">배차 고객사: ${r.shippers.map(sh => `${esc(sh.name)} ${sh.trips}건 ${won(sh.sale)}원`).join(' · ')}</span>` : ''}</span></td>
    <td class="r">${r.trips}</td><td class="r">${num(r.distance_km)} km</td><td class="r"><b>${won(r.sale)}</b></td><td class="r">${r.extra_sale ? won(r.extra_sale) : '—'}</td><td class="r">${won(r.purchase)}</td>
    <td class="r" style="font-weight:600;color:${r.margin_rate != null && r.margin_rate < 15 ? 'var(--orange)' : 'var(--navy)'}">${r.margin_rate ?? '—'}%</td><td>${r.partner_id != null ? pillConf(r.confirmed_at, 'bill', r.partner_id, canConfirm) : pillConf(r.confirmed_at, 'customer', r.party_ids.join(','), canConfirm)}</td></tr>`;
  }).join('')}
  </tbody><tfoot><tr><td>합계</td><td class="r">${t.trips}</td><td class="r">${num(t.km)} km</td><td class="r">${won(t.sale)}</td><td class="r">${won(t.ex)}</td><td class="r">${won(t.buy)}</td><td class="r" style="color:var(--navy)">${rateOf(t.sale, t.buy)}%</td><td></td></tr></tfoot></table>`;
}

/** 수송사 정산: 수송협력사(실제 운송)별 수송 운임 + 실비(추가비). 운영사(1차)가 지급하므로 참고. 위에 수송사별 건수·청구 금액 (12-22 사용자) */
function haulTable(rows, canConfirm) {
  if (!rows.length) return '<div class="empty">이 달 수송협력사가 지정된 배차가 없습니다. 배차 창의 "수송협력사"를 고르면 여기에 잡힙니다.</div>';
  const t = rows.reduce((a, r) => ({ trips: a.trips + r.trips, km: a.km + r.distance_km, sale: a.sale + r.sale, fare: a.fare + r.haul - r.extra_haul, ex: a.ex + r.extra_haul, haul: a.haul + r.haul, buy: a.buy + r.purchase }), { trips: 0, km: 0, sale: 0, fare: 0, ex: 0, haul: 0, buy: 0 });
  noAmt(rows, t, { sale: 'sale', fare: 'haul', ex: 'haul', haul: 'haul', buy: 'purchase' });
  return `<table class="t"><thead><tr><th>수송사</th><th>운영사 (1차)</th><th class="r">건수</th><th class="r">고객사 청구</th><th class="r">수송 운임</th><th class="r">실비 (추가비)</th><th class="r">수송 합계</th><th class="r">운영사 지급</th><th>상태</th></tr></thead><tbody>
  ${rows.map(r => `<tr data-detail="hauls:${r.party_id}" data-name="${esc(r.name)}" style="cursor:pointer"><td><span class="stack"><b>${esc(r.name)}</b>${r.no_amount ? `<span class="tag o">운임 미입력 ${r.no_amount}건</span>` : ''}</span></td>
    <td>${esc(r.via_names || '—')}</td><td class="r">${r.trips}</td><td class="r">${won(r.sale)}</td><td class="r">${won(r.haul == null ? null : r.haul - r.extra_haul)}</td><td class="r">${r.extra_haul ? won(r.extra_haul) : '—'}</td><td class="r"><b>${won(r.haul)}</b></td><td class="r">${won(r.purchase)}</td>
    <td>${pillConf(r.confirmed_at, 'haul', r.party_id, canConfirm)}</td></tr>`).join('')}
  </tbody><tfoot><tr><td>합계</td><td></td><td class="r">${t.trips}</td><td class="r">${won(t.sale)}</td><td class="r">${won(t.fare)}</td><td class="r">${won(t.ex)}</td><td class="r">${won(t.haul)}</td><td class="r">${won(t.buy)}</td><td></td></tr></tfoot></table>`;
}

/** 정산 표 안에 업체 줄 아래로 배차별 줄 (12-22 사용자): 상차지·경유지·하차지·톤수 + 매출·매입·추가비 */
async function fillSubRows(page, ym, tab) {
  if (!['sales', 'purchases', 'hauls'].includes(tab)) return;
  const w = v => v == null ? '' : v ? won(v) : '—';
  const route = x => `<span class="sub" style="color:var(--ink,#0E1A2E)">${esc(String(x.load_at).slice(5, 10))} ${esc(x.dispatch_no)}${x.billing_type === 'company_fault' ? ' <span class="tag o">당사 귀책</span>' : ''}<br>
    ${esc(x.origin || '')}${x.waypoints.length ? ` <span style="color:var(--navy)">→ 경유 ${x.waypoints.map(esc).join(' → ')}</span>` : ''} → ${esc(x.destination || '')} · <b>${esc(x.vehicle_type || '톤수 없음')}</b>${tab !== 'sales' ? ` · ${esc(x.customer)}` : ''}${x.extra_kinds ? `<br>추가비: ${esc(x.extra_kinds)}` : ''}</span>`;
  const cells = x => {
    const sale = x.sale == null ? null : x.sale + x.extra_sale, buy = x.purchase == null ? null : x.purchase + x.extra_purchase;
    if (tab === 'sales') return `<td></td><td class="r sub">${x.distance_km ? num(x.distance_km) + ' km' : ''}</td><td class="r">${w(sale)}</td><td class="r">${w(x.extra_sale)}</td><td class="r">${w(buy)}</td><td class="r sub">${sale && buy != null ? rateOf(sale, buy) + '%' : ''}</td><td></td>`;
    if (tab === 'purchases') return `<td></td><td></td><td class="r sub">${x.distance_km ? num(x.distance_km) + ' km' : ''}</td><td class="r">${w(buy)}</td><td class="r">${w(x.extra_purchase)}</td><td></td>`;
    return `<td class="sub">${esc(x.carrier || '')}</td><td></td><td class="r">${w(sale)}</td><td class="r">${x.haul == null ? '<span class="sub">미입력</span>' : w(x.haul)}</td><td class="r">${w(x.extra_haul)}</td><td class="r">${w((x.haul || 0) + (x.extra_haul || 0))}</td><td class="r">${w(buy)}</td><td></td>`;
  };
  // 업체마다 부르지 않고 그 탭 전체를 한 번에 받아 업체별로 나눔 (업체가 많아도 요청 1번)
  let all;
  try { all = (await api('/transport/settlement/details', { query: { ym, type: tab, all: 1 } })).rows; } catch { return; }
  for (const tr of page.querySelectorAll('tr[data-detail]')) {
    if (!tr.isConnected) return;
    const [, key] = tr.dataset.detail.split(':');
    const cids = key.startsWith('c') ? key.slice(1).split(',').map(Number) : null;
    const rows = all.filter(x => cids ? x.grp == null && cids.includes(x.grp_customer) : x.grp === Number(key));
    tr.insertAdjacentHTML('afterend', rows.map(x => `<tr data-open="${x.id}" style="cursor:pointer;background:#FAFBFC"><td style="padding-left:28px">${route(x)}</td>${cells(x)}</tr>`).join(''));
    tr.nextElementSibling && [...tr.parentNode.querySelectorAll('tr[data-open]')].forEach(s => s.onclick = () => { location.hash = `#/dispatch/${s.dataset.open}`; });
  }
}

/** 정산 줄을 누르면 배차별 내역 (12-22 사용자): 상차지·경유지·하차지·톤수, 매출·매입·추가비 */
async function openDetail(ym, type, key, name) {
  let r;
  try { r = await api('/transport/settlement/details', { query: { ym, type, ...(key.startsWith('c') ? { ids: key.slice(1) } : { id: key }) } }); } catch (e) { fail(e); return; }
  const rows = r.rows, haul = type === 'hauls';
  const sum = k => rows.some(x => x[k] === null) && rows.every(x => x[k] == null) ? null : rows.reduce((a, x) => a + (x[k] || 0), 0);
  const m = modal(`${name} · ${ym.replace('-', '년 ')}월 배차 내역`, rows.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>상차일</th><th>배차번호</th>${type !== 'sales' ? '<th>고객사</th>' : ''}<th>상차지</th><th>경유지</th><th>하차지</th><th>톤수</th>${type !== 'purchases' ? '<th>운영사</th>' : ''}
      <th class="r">매출</th><th class="r">매입</th><th class="r">추가비 청구</th><th class="r">추가비 지급</th>${haul ? '<th class="r">수송 운임</th><th class="r">실비</th><th class="r">수송 합계</th>' : ''}</tr></thead><tbody>
    ${rows.map(x => `<tr data-open="${x.id}" style="cursor:pointer"><td>${esc(String(x.load_at).slice(5, 16))}</td><td>${esc(x.dispatch_no)}${x.billing_type === 'company_fault' ? ' <span class="tag o">당사 귀책</span>' : ''}</td>${type !== 'sales' ? `<td>${esc(x.customer)}</td>` : ''}
      <td>${esc(x.origin || '')}</td><td>${x.waypoints.length ? x.waypoints.map(esc).join('<br>') : '—'}</td><td>${esc(x.destination || '')}</td><td>${esc(x.vehicle_type || '')}</td>${type !== 'purchases' ? `<td>${esc(x.carrier || '—')}</td>` : ''}
      <td class="r">${won(x.sale)}</td><td class="r">${won(x.purchase)}</td><td class="r">${x.extra_sale ? won(x.extra_sale) : '—'}</td><td class="r" title="${esc(x.extra_kinds || '')}">${x.extra_purchase ? won(x.extra_purchase) : '—'}</td>
      ${haul ? `<td class="r">${x.haul == null ? '<span class="sub">미입력</span>' : won(x.haul)}</td><td class="r">${x.extra_haul ? won(x.extra_haul) : '—'}</td><td class="r"><b>${won((x.haul || 0) + x.extra_haul)}</b></td>` : ''}</tr>`).join('')}
    </tbody><tfoot><tr><td colspan="${type === 'hauls' ? 8 : 7}">합계 ${rows.length}건</td><td class="r">${won(sum('sale'))}</td><td class="r">${won(sum('purchase'))}</td><td class="r">${won(sum('extra_sale'))}</td><td class="r">${won(sum('extra_purchase'))}</td>
      ${haul ? `<td class="r">${won(sum('haul'))}</td><td class="r">${won(sum('extra_haul'))}</td><td class="r">${won(sum('haul') + sum('extra_haul'))}</td>` : ''}</tr></tfoot></table></div>
    <p class="sub" style="margin:8px 0 0">매출·매입은 운임, 추가비(경유비·회차비·대기비 등 실비)는 따로 표시합니다. 줄을 누르면 배차 창이 열립니다.</p>` : '<div class="empty">내역이 없습니다.</div>', { wide: true });
  m.el.classList.add('xwide'); // 열이 많아 넓게
  m.el.querySelectorAll('[data-open]').forEach(tr => tr.onclick = () => { m.close(); location.hash = `#/dispatch/${tr.dataset.open}`; });
}

/** 당사 귀책 세부 내역 (12-22 사용자): 사유별 소계 + 배차 건별. 줄을 누르면 배차 창 */
function faultTable(rows, sums) {
  if (!rows.length) return '<div class="empty">이 달 당사 귀책 배차가 없습니다.</div>';
  const total = rows.some(r => r.cost === null) ? null : rows.reduce((a, r) => a + r.cost, 0);
  return `<div style="display:flex;gap:8px;flex-wrap:wrap;padding:12px 16px">${sums.map(f => `<span class="pill">${esc(f.reason || '사유 없음')} ${f.trips}건 · ${won(f.cost)}원</span>`).join('')}</div>
  <table class="t"><thead><tr><th>상차일</th><th>배차번호</th><th>고객사</th><th>구간</th><th>톤수</th><th>운영사 (1차)</th><th>귀책 사유</th><th>귀책 내용</th><th class="r">운임</th><th class="r">추가비</th><th class="r">당사 비용</th></tr></thead><tbody>
  ${rows.map(r => `<tr data-open="${r.id}" style="cursor:pointer"><td>${esc(String(r.load_at).slice(5, 16))}</td><td>${esc(r.dispatch_no)}</td><td>${esc(r.customer)}</td>
    <td>${esc(r.origin || '')}${r.waypoints.length ? ` <span style="color:var(--navy)">→ 경유 ${r.waypoints.map(esc).join(' → ')}</span>` : ''} → ${esc(r.destination || '')}</td><td>${esc(r.vehicle_type || '')}</td><td>${esc(r.carrier || '미배정')}</td>
    <td>${esc(r.reason || '')}</td><td style="max-width:280px;white-space:pre-wrap">${esc(r.note || '')}</td>
    <td class="r">${won(r.purchase_amount)}</td><td class="r">${r.extra_purchase ? `${won(r.extra_purchase)}<br><span class="sub">${esc(r.extra_kinds || '')}</span>` : '—'}</td><td class="r"><b style="color:var(--orange)">${won(r.cost)}</b></td></tr>`).join('')}
  </tbody><tfoot><tr><td colspan="10">합계 ${rows.length}건</td><td class="r">${won(total)}</td></tr></tfoot></table>`;
}

function buyTable(rows, canConfirm) {
  if (!rows.length) return '<div class="empty">이 달 매입이 없습니다.</div>';
  const t = rows.reduce((a, r) => ({ trips: a.trips + r.trips, km: a.km + r.distance_km, buy: a.buy + r.purchase, ex: a.ex + r.extra_purchase, ok: a.ok + r.pod_ok, done: a.done + r.delivered }), { trips: 0, km: 0, buy: 0, ex: 0, ok: 0, done: 0 });
  noAmt(rows, t, { buy: 'purchase', ex: 'purchase' });
  return `<table class="t"><thead><tr><th>운영사 (1차 협력사)</th><th>구분</th><th class="r">건수</th><th class="r">운송거리</th><th class="r">지급액</th><th class="r">그중 추가비</th><th>상태</th></tr></thead><tbody>
  ${rows.map(r => `<tr data-detail="purchases:${r.party_id}" data-name="${esc(r.name)}" style="cursor:pointer"><td><span class="stack"><b>${esc(r.name)}</b>${r.fault_trips ? `<span class="tag o">당사 귀책 운행 ${r.fault_trips}건</span>` : ''}</span></td>
    <td>${r.kind === 'own' ? '직영 (유류·톨비)' : '협력사'}</td><td class="r">${r.trips}</td><td class="r">${num(r.distance_km)} km</td><td class="r"><b>${won(r.purchase)}</b></td><td class="r">${r.extra_purchase ? won(r.extra_purchase) : '—'}</td>
    <td>${pillConf(r.confirmed_at, 'carrier', r.party_id, canConfirm)}</td></tr>`).join('')}
  </tbody><tfoot><tr><td>합계</td><td></td><td class="r">${t.trips}</td><td class="r">${num(t.km)} km</td><td class="r">${won(t.buy)}</td><td class="r">${won(t.ex)}</td><td></td></tr></tfoot></table>`;
}
