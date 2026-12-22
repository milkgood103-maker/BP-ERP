// 수송 정산: 월별 고객사(청구처)·운영사(1차)·수송사(수송협력사) 정산, 당사 귀책 내역, 확정, 월 마감, 엑셀(CSV)
import { api, can, esc, fail, icon, num, toast, won } from '../core.js';

let ym = new Date().toISOString().slice(0, 7);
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

const pillConf = (c, type, id, canConfirm) => c
  ? `<span class="pill green">확정</span>${canConfirm ? ` <button type="button" class="btn link sm" data-confirm="${type}:${id}:0">해제</button>` : ''}`
  : canConfirm ? `<button type="button" class="btn sm" data-confirm="${type}:${id}:1">확정</button>` : '<span class="pill orange">미확정</span>';

const TYPE_LABEL = { customer: '고객사', operator: '운영사', carrier: '협력사' };
/** 고객사 정산 = 청구처별 (12-22 사용자: 청구처가 따로 있으면 청구처를 고객사로 봄). 청구처에 고객사가 여러 곳이면 아래에 내역 */
function salesTable(rows, canConfirm) {
  if (!rows.length) return '<div class="empty">이 달 매출이 없습니다.</div>';
  const t = rows.reduce((a, r) => ({ trips: a.trips + r.trips, km: a.km + r.distance_km, sale: a.sale + r.sale, buy: a.buy + r.purchase }), { trips: 0, km: 0, sale: 0, buy: 0 });
  return `<table class="t"><thead><tr><th>고객사 (청구처)</th><th class="r">건수</th><th class="r">운송거리</th><th class="r">매출</th><th class="r">대응 매입</th><th class="r">마진율</th><th>상태</th></tr></thead><tbody>
  ${rows.map(r => {
    const other = r.shippers.length > 1 || (r.shippers[0] && r.shippers[0].name !== r.name);
    return `<tr><td><span class="stack"><b>${esc(r.name)}</b>${r.types.filter(x => x !== 'customer').map(x => `<span class="tag">${TYPE_LABEL[x]}</span>`).join('')}${r.split_trips ? `<span class="tag">합적 분할 ${r.split_trips}건 포함</span>` : ''}${r.extra_sale ? `<span class="sub">그중 추가비 ${won(r.extra_sale)}원</span>` : ''}${other ? `<span class="sub">배차 고객사: ${r.shippers.map(sh => `${esc(sh.name)} ${sh.trips}건 ${won(sh.sale)}원`).join(' · ')}</span>` : ''}</span></td>
    <td class="r">${r.trips}</td><td class="r">${num(r.distance_km)} km</td><td class="r"><b>${won(r.sale)}</b></td><td class="r">${won(r.purchase)}</td>
    <td class="r" style="font-weight:600;color:${r.margin_rate != null && r.margin_rate < 15 ? 'var(--orange)' : 'var(--navy)'}">${r.margin_rate ?? '—'}%</td><td>${r.partner_id != null ? pillConf(r.confirmed_at, 'bill', r.partner_id, canConfirm) : pillConf(r.confirmed_at, 'customer', r.party_ids.join(','), canConfirm)}</td></tr>`;
  }).join('')}
  </tbody><tfoot><tr><td>합계</td><td class="r">${t.trips}</td><td class="r">${num(t.km)} km</td><td class="r">${won(t.sale)}</td><td class="r">${won(t.buy)}</td><td class="r" style="color:var(--navy)">${t.sale ? ((t.sale - t.buy) / t.sale * 100).toFixed(1) : '—'}%</td><td></td></tr></tfoot></table>`;
}

/** 수송사 정산: 수송협력사(실제 운송)별 수송 운임 + 추가비. 운영사(1차)가 지급하므로 참고 */
function haulTable(rows, canConfirm) {
  if (!rows.length) return '<div class="empty">이 달 수송협력사가 지정된 배차가 없습니다. 배차 창의 "수송협력사"를 고르면 여기에 잡힙니다.</div>';
  const t = rows.reduce((a, r) => ({ trips: a.trips + r.trips, km: a.km + r.distance_km, haul: a.haul + r.haul, buy: a.buy + r.purchase }), { trips: 0, km: 0, haul: 0, buy: 0 });
  return `<table class="t"><thead><tr><th>수송사</th><th>운영사 (1차)</th><th class="r">건수</th><th class="r">운송거리</th><th class="r">수송 운임</th><th class="r">운영사 지급</th><th>상태</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td><span class="stack"><b>${esc(r.name)}</b>${r.extra_haul ? `<span class="sub">그중 추가비 ${won(r.extra_haul)}원</span>` : ''}${r.no_amount ? `<span class="tag o">운임 미입력 ${r.no_amount}건</span>` : ''}</span></td>
    <td>${esc(r.via_names || '—')}</td><td class="r">${r.trips}</td><td class="r">${num(r.distance_km)} km</td><td class="r"><b>${won(r.haul)}</b></td><td class="r">${won(r.purchase)}</td>
    <td>${pillConf(r.confirmed_at, 'haul', r.party_id, canConfirm)}</td></tr>`).join('')}
  </tbody><tfoot><tr><td>합계</td><td></td><td class="r">${t.trips}</td><td class="r">${num(t.km)} km</td><td class="r">${won(t.haul)}</td><td class="r">${won(t.buy)}</td><td></td></tr></tfoot></table>`;
}

/** 당사 귀책 세부 내역 (12-22 사용자): 사유별 소계 + 배차 건별. 줄을 누르면 배차 창 */
function faultTable(rows, sums) {
  if (!rows.length) return '<div class="empty">이 달 당사 귀책 배차가 없습니다.</div>';
  const total = rows.reduce((a, r) => a + r.cost, 0);
  return `<div style="display:flex;gap:8px;flex-wrap:wrap;padding:12px 16px">${sums.map(f => `<span class="pill">${esc(f.reason || '사유 없음')} ${f.trips}건 · ${won(f.cost)}원</span>`).join('')}</div>
  <table class="t"><thead><tr><th>상차일</th><th>배차번호</th><th>고객사</th><th>구간</th><th>톤수</th><th>운영사 (1차)</th><th>귀책 사유</th><th>귀책 내용</th><th class="r">운임</th><th class="r">추가비</th><th class="r">당사 비용</th></tr></thead><tbody>
  ${rows.map(r => `<tr data-open="${r.id}" style="cursor:pointer"><td>${esc(String(r.load_at).slice(5, 16))}</td><td>${esc(r.dispatch_no)}</td><td>${esc(r.customer)}</td>
    <td>${esc(r.origin || '')} → ${esc(r.destination || '')}</td><td>${esc(r.vehicle_type || '')}</td><td>${esc(r.carrier || '미배정')}</td>
    <td>${esc(r.reason || '')}</td><td style="max-width:280px;white-space:pre-wrap">${esc(r.note || '')}</td>
    <td class="r">${won(r.purchase_amount)}</td><td class="r">${r.extra_purchase ? won(r.extra_purchase) : '—'}</td><td class="r"><b style="color:var(--orange)">${won(r.cost)}</b></td></tr>`).join('')}
  </tbody><tfoot><tr><td colspan="10">합계 ${rows.length}건</td><td class="r">${won(total)}</td></tr></tfoot></table>`;
}

function buyTable(rows, canConfirm) {
  if (!rows.length) return '<div class="empty">이 달 매입이 없습니다.</div>';
  const t = rows.reduce((a, r) => ({ trips: a.trips + r.trips, km: a.km + r.distance_km, buy: a.buy + r.purchase, ok: a.ok + r.pod_ok, done: a.done + r.delivered }), { trips: 0, km: 0, buy: 0, ok: 0, done: 0 });
  return `<table class="t"><thead><tr><th>운영사 (1차 협력사)</th><th>구분</th><th class="r">건수</th><th class="r">운송거리</th><th class="r">지급액</th><th>인수증 확인</th><th>상태</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td><span class="stack"><b>${esc(r.name)}</b>${r.fault_trips ? `<span class="tag o">당사 귀책 운행 ${r.fault_trips}건</span>` : ''}</span></td>
    <td>${r.kind === 'own' ? '직영 (유류·톨비)' : '협력사'}</td><td class="r">${r.trips}</td><td class="r">${num(r.distance_km)} km</td><td class="r"><b>${won(r.purchase)}</b></td>
    <td>${r.pod_ok} / ${r.delivered}</td><td>${pillConf(r.confirmed_at, 'carrier', r.party_id, canConfirm)}</td></tr>`).join('')}
  </tbody><tfoot><tr><td>합계</td><td></td><td class="r">${t.trips}</td><td class="r">${num(t.km)} km</td><td class="r">${won(t.buy)}</td><td>${t.ok} / ${t.done}</td><td></td></tr></tfoot></table>`;
}
