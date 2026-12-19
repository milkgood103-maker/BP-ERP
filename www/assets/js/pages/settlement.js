// 수송 정산: 월별 고객사(매출)·수송사(매입) 정산, 확정, 월 마감, 엑셀(CSV)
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
      <div class="kpi"><span class="l">고객사 매출</span><span class="v">${won(s.sale)}<small> 원</small></span><span class="sub">${s.trips}건 · 고객사 ${s.customers}곳</span></div>
      <div class="kpi"><span class="l">수송사 매입</span><span class="v">${won(s.purchase)}<small> 원</small></span><span class="sub">수송사 ${s.carriers}곳 · 자사차량 포함</span></div>
      <div class="kpi dark"><span class="l">수송 마진</span><span class="v">${won(s.margin)}<small> 원</small></span><span class="sub">마진율 ${s.margin_rate ?? '—'}%</span></div>
      <div class="kpi"><span class="l">당사 귀책 비용 (청구 없음)</span><span class="v" style="color:var(--orange)">${won(s.fault_cost)}<small> 원</small></span><span class="sub">${s.fault_trips}건${r.fault.length ? ' · ' + r.fault.map(f => `${esc(f.reason)} ${f.trips}`).join(' · ') : ''}</span></div>
      <div class="kpi${s.unconfirmed || s.pod_missing || s.unassigned ? ' warn' : ''}"><span class="l">마감 전 확인</span><span class="v">${s.unconfirmed}<small> 곳 미확정</small></span><span class="sub">인수증 누락 ${s.pod_missing}건 · 미배정 ${s.unassigned}건</span></div>
    </section>
    <section class="card">
      <div class="card-h">
        <div class="seg" role="tablist" aria-label="정산 구분">
          <button type="button" role="tab" data-tab="sales" aria-pressed="${tab === 'sales'}" aria-selected="${tab === 'sales'}">고객사 정산 (매출)</button>
          <button type="button" role="tab" data-tab="billing" aria-pressed="${tab === 'billing'}" aria-selected="${tab === 'billing'}">청구처별 청구</button>
          <button type="button" role="tab" data-tab="purchases" aria-pressed="${tab === 'purchases'}" aria-selected="${tab === 'purchases'}">수송사 정산 (매입)</button>
        </div>
        <div class="spacer"></div><span class="sub">상차일 기준 · 합적 분할분은 각 화주에 나뉘어 잡힙니다</span>
      </div>
      <div class="scroll-x">${tab === 'sales' ? salesTable(r.sales, canConfirm) : tab === 'billing' ? billTable(r.billing) : buyTable(r.purchases, canConfirm)}</div>
    </section>`;
    page.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab; load(); });
    page.querySelectorAll('[data-confirm]').forEach(b => b.onclick = async () => {
      const [type, id, on] = b.dataset.confirm.split(':');
      try { await api('/transport/settlement/confirm', { method: 'POST', body: { ym, party_type: type, party_id: Number(id), confirmed: on === '1' } }); load(); } catch (e) { fail(e); }
    });
  }
  function exportMenu() {
    const go = async type => {
      try {
        const res = await api('/transport/settlement/export', { query: { ym, type }, raw: true });
        const blob = await res.blob();
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${{ sales: '고객사정산', billing: '청구처별정산', purchases: '수송사정산', detail: '배차상세' }[type]}_${ym}.csv` });
        a.click(); URL.revokeObjectURL(a.href);
      } catch (e) { fail(e); }
    };
    go(tab === 'purchases' ? 'purchases' : tab);
    go('detail');
    toast('정산표와 배차 상세 2개 파일을 내려받습니다.');
  }
  await load();
}

const pillConf = (c, type, id, canConfirm) => c
  ? `<span class="pill green">확정</span>${canConfirm ? ` <button type="button" class="btn link sm" data-confirm="${type}:${id}:0">해제</button>` : ''}`
  : canConfirm ? `<button type="button" class="btn sm" data-confirm="${type}:${id}:1">확정</button>` : '<span class="pill orange">미확정</span>';

function salesTable(rows, canConfirm) {
  if (!rows.length) return '<div class="empty">이 달 매출이 없습니다.</div>';
  const t = rows.reduce((a, r) => ({ trips: a.trips + r.trips, km: a.km + r.distance_km, sale: a.sale + r.sale, buy: a.buy + r.purchase }), { trips: 0, km: 0, sale: 0, buy: 0 });
  return `<table class="t"><thead><tr><th>고객사</th><th>주 센터</th><th class="r">건수</th><th class="r">운송거리</th><th class="r">매출</th><th class="r">대응 매입</th><th class="r">마진율</th><th>상태</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td><span class="stack"><b>${esc(r.name)}</b>${r.split_trips ? `<span class="tag">합적 분할 ${r.split_trips}건 포함</span>` : ''}${r.billing_count > 1 ? `<span class="sub">청구처 ${r.billing_count}곳</span>` : ''}</span></td>
    <td>${esc(r.center_name || '—')}</td><td class="r">${r.trips}</td><td class="r">${num(r.distance_km)} km</td><td class="r"><b>${won(r.sale)}</b></td><td class="r">${won(r.purchase)}</td>
    <td class="r" style="font-weight:600;color:${r.margin_rate != null && r.margin_rate < 15 ? 'var(--orange)' : 'var(--navy)'}">${r.margin_rate ?? '—'}%</td><td>${pillConf(r.confirmed_at, 'customer', r.party_id, canConfirm)}</td></tr>`).join('')}
  </tbody><tfoot><tr><td>합계</td><td></td><td class="r">${t.trips}</td><td class="r">${num(t.km)} km</td><td class="r">${won(t.sale)}</td><td class="r">${won(t.buy)}</td><td class="r" style="color:var(--navy)">${t.sale ? ((t.sale - t.buy) / t.sale * 100).toFixed(1) : '—'}%</td><td></td></tr></tfoot></table>`;
}

const TYPE_LABEL = { customer: '고객사', operator: '운영사', carrier: '협력사' };
/** 청구처(거래처)별 청구 금액과 화주별 내역. 협력사가 청구처여도 매입과 상계하지 않음 */
function billTable(rows) {
  if (!rows.length) return '<div class="empty">이 달 청구가 없습니다.</div>';
  const total = rows.reduce((a, r) => a + r.sale, 0);
  return `<table class="t"><thead><tr><th>청구처</th><th>구분</th><th>화주</th><th class="r">건수</th><th class="r">청구액</th></tr></thead><tbody>
  ${rows.map(r => r.shippers.map((sh, i) => `<tr>${i === 0 ? `<td rowspan="${r.shippers.length}"><span class="stack"><b>${esc(r.name)}</b><span class="sub">${esc(r.biz_no || '')}</span><b style="color:var(--navy)">${won(r.sale)}원</b></span></td>
      <td rowspan="${r.shippers.length}">${r.types.map(t => `<span class="pill">${TYPE_LABEL[t]}</span>`).join(' ') || '—'}</td>` : ''}
      <td>${esc(sh.name)}</td><td class="r">${sh.trips}</td><td class="r">${won(sh.sale)}</td></tr>`).join('')).join('')}
  </tbody><tfoot><tr><td>합계</td><td></td><td></td><td class="r">${rows.reduce((a, r) => a + r.trips, 0)}</td><td class="r">${won(total)}</td></tr></tfoot></table>
  <div class="notice" style="margin:12px 16px"><span>청구처가 협력사여도 매입(지급)과 자동으로 상계하지 않습니다. 확정·마감은 "고객사 정산" 탭에서 화주별로 합니다.</span></div>`;
}

function buyTable(rows, canConfirm) {
  if (!rows.length) return '<div class="empty">이 달 매입이 없습니다.</div>';
  const t = rows.reduce((a, r) => ({ trips: a.trips + r.trips, km: a.km + r.distance_km, buy: a.buy + r.purchase, miss: a.miss + r.pod_missing }), { trips: 0, km: 0, buy: 0, miss: 0 });
  return `<table class="t"><thead><tr><th>수송사</th><th>구분</th><th class="r">건수</th><th class="r">운송거리</th><th class="r">지급액</th><th>인수증 확인</th><th>상태</th></tr></thead><tbody>
  ${rows.map(r => `<tr><td><span class="stack"><b>${esc(r.name)}</b>${r.fault_trips ? `<span class="tag o">당사 귀책 운행 ${r.fault_trips}건</span>` : ''}</span></td>
    <td>${r.kind === 'own' ? '직영 (유류·톨비)' : '협력 수송사'}</td><td class="r">${r.trips}</td><td class="r">${num(r.distance_km)} km</td><td class="r"><b>${won(r.purchase)}</b></td>
    <td style="font-weight:600;color:${r.pod_missing ? 'var(--orange)' : 'var(--green)'}">${r.pod_ok} / ${r.delivered}${r.pod_missing ? ` · ${r.pod_missing}건 누락` : ''}</td><td>${pillConf(r.confirmed_at, 'carrier', r.party_id, canConfirm)}</td></tr>`).join('')}
  </tbody><tfoot><tr><td>합계</td><td></td><td class="r">${t.trips}</td><td class="r">${num(t.km)} km</td><td class="r">${won(t.buy)}</td><td style="color:${t.miss ? 'var(--orange)' : 'inherit'}">${t.miss ? `누락 ${t.miss}건` : '모두 확인'}</td><td></td></tr></tfoot></table>`;
}
