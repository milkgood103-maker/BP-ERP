// 손익 관리 (12-29): 고객사별·센터별 월 손익. 다른 메뉴에서 확정한 금액을 모아 보임
import { api, esc, fail, icon, modal, showErrors, toast, today, won } from '../core.js';
import { isMobile } from '../mobile.js';
import { download, makeStyledBook } from '../xlsx.js';

const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const pct = (a, b) => (b > 0 ? `${(a / b * 100).toFixed(1)}%` : '—');
const cls = v => (v < 0 ? ' style="color:var(--orange)"' : '');
let ym = '', view = 'customer', opened = new Set();

export async function render(page, actions) {
  if (!ym) { const x = new Date(); x.setDate(1); x.setMonth(x.getMonth() - 1); ym = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`; } // 이 달은 확정 전이 많아 지난달부터
  let r, trend = null;
  const load = async () => {
    const at = ym;
    r = await api('/profit', { query: { ym } }); trend = null; draw();
    try { const t = await api('/profit/trend', { query: { ym } }); if (at === ym && page.isConnected) { trend = t.items; draw(); } } catch { /* 표는 그대로 */ }
  };
  function draw() {
    const t = r.total, noLink = r.customers.filter(c => !c.linked && (c.sale || c.direct)).length, loose = r.centers.filter(c => c.loose);
    const cost = t.direct + t.center + t.common, common = r.common_left;
    page.innerHTML = `<section class="kpis"><div class="kpi"><span class="l">매출</span><span class="v">${won(t.sale)}<small> 원</small></span><span class="sub">공급가</span></div><div class="kpi"><span class="l">비용</span><span class="v">${won(cost)}<small> 원</small></span><span class="sub">고객사 직접 ${won(t.direct)} · 센터 ${won(t.center)} · 공통 ${won(t.common)}</span></div>
      <div class="kpi dark"><span class="l">이익</span><span class="v">${won(t.profit)}<small> 원</small></span><span class="sub">이익률 ${pct(t.profit, t.sale)}</span></div></section>
    ${r.gaps.length ? `<div class="notice">${icon.shield}<div><b>아직 손익에 다 들어가지 않았습니다.</b> 확정한 금액만 셉니다.${r.gaps.map(g => `<div><a href="#/${esc(g.to)}">${esc(g.text)}</a></div>`).join('')}</div></div>` : ''}
    ${noLink ? `<div class="notice navy">${icon.doc}<div>쓰는 센터를 정하지 않은 고객사가 ${noLink}곳 있습니다. ${r.can_edit ? '[나누는 기준]에서 정하면 ' : '정하면 '}센터 급여와 임대료가 그 고객사로 나뉩니다.</div></div>` : ''}
    <section class="card"><div class="card-h"><div class="seg" role="group" aria-label="보기">${[['customer', '고객사별'], ['center', '센터별'], ['kind', '항목별']].map(([k, l]) => `<button type="button" data-view="${k}" aria-pressed="${view === k}">${l}</button>`).join('')}</div><div class="spacer"></div><span class="sub">${view === 'customer' ? '줄을 누르면 항목별 매출과 매입이 나옵니다' : ''}</span></div>
      <div class="scroll-x">${view === 'customer' ? customers(loose, common) : view === 'center' ? centers() : kinds()}</div></section>
    <section class="card"><div class="card-h"><h2>최근 6개월</h2></div>${trend ? chart() : '<div class="empty">불러오는 중입니다.</div>'}</section>`;
    page.querySelectorAll('[data-view]').forEach(b => { b.onclick = () => { view = b.dataset.view; draw(); }; });
    page.querySelectorAll('[data-c]').forEach(tr => { tr.onclick = () => { const k = tr.dataset.c; opened.has(k) ? opened.delete(k) : opened.add(k); draw(); }; });
  }
  const td = v => `<td class="r">${v ? won(v) : '<span class="sub">—</span>'}</td>`;
  const last = (label, cells) => `<tr style="background:#FAFBFC"><td><b>${label}</b></td>${cells.map(v => `<td class="r"><b${cls(v)}>${typeof v === 'number' ? won(v) : v}</b></td>`).join('')}</tr>`;
  function customers(loose, common) {
    const t = r.total, rest = loose.reduce((a, c) => a + c.loose, 0);
    return `<table class="t"><thead><tr><th>고객사</th><th class="r">매출</th><th class="r">직접 비용</th><th class="r">센터 비용 몫</th><th class="r">공통비 몫</th><th class="r">이익</th><th class="r">이익률</th></tr></thead><tbody>
      ${r.customers.map(c => `<tr class="click" data-c="${esc(c.name)}"><td><b>${esc(c.name)}</b>${c.linked ? '' : ' <span class="sub">센터 미정</span>'}</td>${td(c.sale)}${td(c.direct)}${td(c.center)}${td(c.common)}<td class="r"><b${cls(c.profit)}>${won(c.profit)}</b></td><td class="r"${cls(c.profit)}>${pct(c.profit, c.sale)}</td></tr>${opened.has(c.name) ? Object.entries(c.kinds).map(([k, [s, b]]) => `<tr><td class="sub" style="padding-left:28px">${esc(r.labels[k] || k)}</td>${td(s)}${td(b)}<td></td><td></td><td class="r">${won(s - b)}</td><td class="r">${pct(s - b, s)}</td></tr>`).join('') : ''}`).join('')}
      ${loose.map(c => `<tr><td>${esc(c.name)} <span class="sub">나눌 고객사 없음</span></td><td></td><td></td>${td(c.loose)}<td></td><td class="r"${cls(-c.loose)}>${won(-c.loose)}</td><td></td></tr>`).join('')}
      ${common ? `<tr><td>회사 공통 <span class="sub">나누지 않음</span></td><td></td><td></td><td></td>${td(common)}<td class="r"${cls(-common)}>${won(-common)}</td><td></td></tr>` : ''}
      ${last('합계', [t.sale, t.direct, t.center, t.common, t.profit, pct(t.profit, t.sale)])}</tbody></table>`;
  }
  const OWN = ['payroll', 'outsource', 'temp', 'supply', 'fixed', 'expense'];
  const other = c => c.own - OWN.reduce((a, k) => a + (c.kinds[k] || 0), 0);
  function centers() {
    const t = r.total;
    return `<table class="t"><thead><tr><th>센터</th><th class="r">매출</th><th class="r">고객사 직접 비용</th>${OWN.map(k => `<th class="r">${esc(r.labels[k])}</th>`).join('')}<th class="r">그 밖</th><th class="r">이익</th><th class="r">이익률</th></tr></thead><tbody>
      ${r.centers.map(c => `<tr><td><b>${esc(c.name || '센터 미정')}</b></td>${td(c.sale)}${td(c.direct)}${OWN.map(k => td(c.kinds[k] || 0)).join('')}${td(other(c))}<td class="r"><b${cls(c.profit)}>${won(c.profit)}</b></td><td class="r">${pct(c.profit, c.sale)}</td></tr>`).join('')}
      ${r.common ? `<tr><td>회사 공통</td>${'<td></td>'.repeat(OWN.length + 2)}${td(r.common)}<td class="r"${cls(-r.common)}>${won(-r.common)}</td><td></td></tr>` : ''}
      ${last('합계', [t.sale, t.direct, ...OWN.map(k => r.centers.reduce((a, c) => a + (c.kinds[k] || 0), 0)), r.centers.reduce((a, c) => a + other(c), 0) + r.common, t.profit, pct(t.profit, t.sale)])}</tbody></table>`;
  }
  function kinds() {
    return `<table class="t"><thead><tr><th>항목</th><th class="r">매출</th><th class="r">비용</th><th class="r">차이</th></tr></thead><tbody>${Object.keys(r.labels).filter(k => r.kinds[k]).map(k => { const [s, b] = r.kinds[k]; return `<tr><td>${esc(r.labels[k])}</td>${td(s)}${td(b)}<td class="r"${cls(s - b)}>${won(s - b)}</td></tr>`; }).join('')}${last('합계', [r.total.sale, r.total.direct + r.total.center + r.total.common, r.total.profit])}</tbody></table>`;
  }
  function chart() {
    const max = Math.max(1, ...trend.map(x => x.sale));
    return `<div class="scroll-x"><table class="t"><thead><tr><th>달</th><th style="width:40%">매출</th><th class="r">매출</th><th class="r">이익</th><th class="r">이익률</th></tr></thead><tbody>${trend.map(x => `<tr><td>${ymText(x.ym)}</td><td><div aria-hidden="true" style="height:10px;border-radius:0 4px 4px 0;background:var(--navy);width:${Math.max(0, x.sale / max * 100)}%"></div></td><td class="r">${won(x.sale)}</td><td class="r"><b${cls(x.profit)}>${won(x.profit)}</b></td><td class="r">${pct(x.profit, x.sale)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  function excel() {
    const h = v => ({ v, s: 'head' }), c = v => ({ v, s: 'cell' }), n = v => ({ v, s: 'num' });
    download(makeStyledBook([
      { sheet: '고객사별', widths: [24, 15, 15, 15, 15, 15], rows: [['고객사', '매출', '직접 비용', '센터 비용 몫', '공통비 몫', '이익'].map(h), ...r.customers.map(x => [c(x.name), n(x.sale), n(x.direct), n(x.center), n(x.common), n(x.profit)]), ...r.centers.filter(x => x.loose).map(x => [c(`${x.name} (나눌 고객사 없음)`), n(null), n(null), n(x.loose), n(null), n(-x.loose)]), ...(r.common_left ? [[c('회사 공통 (나누지 않음)'), n(null), n(null), n(null), n(r.common_left), n(-r.common_left)]] : []), [h('합계'), n(r.total.sale), n(r.total.direct), n(r.total.center), n(r.total.common), n(r.total.profit)]] },
      { sheet: '센터별', widths: [20, ...Array(10).fill(15)], landscape: true, rows: [['센터', '매출', '고객사 직접 비용', ...OWN.map(k => r.labels[k]), '그 밖', '이익'].map(h), ...r.centers.map(x => [c(x.name || '센터 미정'), n(x.sale), n(x.direct), ...OWN.map(k => n(x.kinds[k] || null)), n(other(x) || null), n(x.profit)]), ...(r.common ? [[c('회사 공통'), n(null), n(null), ...OWN.map(() => n(null)), n(r.common), n(-r.common)]] : [])] },
    ]), `손익_${ym}.xlsx`);
  }
  function setup() {
    const s = r.settings, names = [...new Set([...r.customers.map(c => c.name), ...r.links.map(l => l.customer), ...r.customer_names])];
    let rows = r.links.map(l => ({ ...l }));
    const m = modal('손익 나누는 기준', `<form style="display:flex;flex-direction:column;gap:14px"><div class="field">우리 회사로 볼 이름<div style="display:flex;gap:6px 16px;flex-wrap:wrap">${r.level_names.map(n => `<label class="ck"><input type="checkbox" data-our value="${esc(n)}"${s.ours.includes(n) ? ' checked' : ''}> ${esc(n)}</label>`).join('') || '<span class="sub">계약이 없습니다</span>'}</div><span class="sub">매출은 우리 회사가 받는 금액, 매입은 우리가 바로 아래 업체에 주는 금액입니다. 고르지 않으면 계약사를 우리 회사로 봅니다.</span></div>
      <label class="ck"><input type="checkbox" name="common"${s.common ? ' checked' : ''}> 회사 공통비(센터를 정하지 않은 급여·지출)도 매출에 비례해 고객사로 나누기</label>
      <div class="field">고객사가 쓰는 센터<div data-rows></div><button type="button" class="btn sm" data-add style="align-self:flex-start">${icon.plus}줄 추가</button><span class="sub">비용 몫을 비우면 그 센터 고객사들의 매출에 비례해 나눕니다. 매출 나눔은 한 고객사가 여러 센터를 쓸 때만 적고, 비우면 고르게 나눕니다.</span></div></form>`,
    { wide: true, footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const box = m.el.querySelector('[data-rows]'), pick = (list, v, e) => `<option value="">${e}</option>${[...new Set([...list, ...(v ? [v] : [])])].map(o => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}`;
    const read = () => { rows = [...box.querySelectorAll('[data-r]')].map(t => Object.fromEntries([...t.querySelectorAll('[data-k]')].map(i => [i.dataset.k, i.value]))); };
    const show = () => {
      box.innerHTML = rows.length ? `<table class="t"><thead><tr><th>고객사</th><th>센터</th><th>비용 몫 %</th><th>매출 나눔 %</th><th></th></tr></thead><tbody>${rows.map((l, i) => `<tr data-r><td><select class="inp sm" data-k="customer" aria-label="고객사">${pick(names, l.customer, '고객사 선택')}</select></td><td><select class="inp sm" data-k="center" aria-label="센터">${pick(r.center_names, l.center, '센터 선택')}</select></td><td><input class="inp sm" data-k="cost_pct" inputmode="decimal" value="${l.cost_pct ?? ''}" placeholder="매출 비례" aria-label="비용 몫" style="width:100px"></td><td><input class="inp sm" data-k="sale_pct" inputmode="decimal" value="${l.sale_pct ?? ''}" placeholder="고르게" aria-label="매출 나눔" style="width:90px"></td><td><button type="button" class="btn sm" data-x="${i}">빼기</button></td></tr>`).join('')}</tbody></table>` : '<span class="sub">아직 정한 것이 없습니다.</span>';
      box.querySelectorAll('[data-x]').forEach(b => { b.onclick = () => { read(); rows.splice(b.dataset.x, 1); show(); }; });
    };
    show();
    m.el.querySelector('[data-add]').onclick = () => { read(); rows.push({}); show(); };
    m.el.querySelector('form').onsubmit = e => e.preventDefault();
    m.el.querySelector('[data-ok]').onclick = async e => {
      read(); e.target.disabled = true;
      try { await api('/profit/settings', { method: 'PUT', body: { ours: [...m.el.querySelectorAll('[data-our]:checked')].map(x => x.value), common: m.el.querySelector('[name=common]').checked ? 1 : 0, links: rows } }); m.close(); toast('저장했습니다.'); await load(); } catch (err) { e.target.disabled = false; showErrors(m.el, err); }
    };
  }

  actions.innerHTML = `<input type="month" class="inp" data-ym value="${ym}" max="${today().slice(0, 7)}" aria-label="달" style="width:160px">`;
  await load();
  actions.innerHTML += `${isMobile() ? '' : `<button type="button" class="btn" data-xlsx>${icon.down}엑셀</button>`}${r.can_edit ? '<button type="button" class="btn" data-set>나누는 기준</button>' : ''}`;
  actions.querySelector('[data-ym]').onchange = e => { if (e.target.value) { ym = e.target.value; opened = new Set(); load().catch(fail); } };
  actions.querySelector('[data-set]')?.addEventListener('click', setup);
  actions.querySelector('[data-xlsx]')?.addEventListener('click', excel);
}
