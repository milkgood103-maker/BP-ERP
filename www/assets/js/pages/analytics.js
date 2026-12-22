// 손익 분석 (12-22 사용자): 고객사별·운영사별·수송사별 연간·월간 매출·매입·손익·귀책, 전월·전년 대비 증감, 차트
import { api, esc, fail, icon, toast, won } from '../core.js';

const now = new Date();
let year = now.getFullYear();
let month = 0; // 0 = 연간(누계), 1~12 = 그 달
let dim = 'customers';
const DIMS = { customers: '고객사별', operators: '운영사별', hauls: '수송사별' };
// 차트 색 (검증된 기본 팔레트 1·2번 + 손실/귀책)
const C = { sale: '#257de0', buy: '#f47230', profit: '#0B2F6B', loss: '#ec4647', fault: '#C2410C', prev: '#98A2B3' };
const pad = n => String(n).padStart(2, '0');
const ymOf = (y, m) => `${y}-${pad(m)}`;
const short = v => v == null ? '—' : Math.abs(v) >= 1e8 ? (v / 1e8).toFixed(1) + '억' : Math.abs(v) >= 1e4 ? Math.round(v / 1e4).toLocaleString('ko-KR') + '만' : won(v);

export async function render(page, actions) {
  actions.innerHTML = `
    <label class="field inline" style="flex-direction:row;align-items:center;gap:8px">연도<select class="inp" data-year style="width:auto">${[0, 1, 2, 3].map(i => now.getFullYear() - i).map(y => `<option value="${y}"${y === year ? ' selected' : ''}>${y}년</option>`).join('')}</select></label>
    <label class="field inline" style="flex-direction:row;align-items:center;gap:8px">기간<select class="inp" data-month style="width:auto"><option value="0">연간 누계</option>${Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}"${i + 1 === month ? ' selected' : ''}>${i + 1}월</option>`).join('')}</select></label>
    <button type="button" class="btn" data-export>${icon.down}엑셀 내보내기</button>`;
  let data = null;
  actions.querySelector('[data-year]').onchange = e => { year = Number(e.target.value); load(); };
  actions.querySelector('[data-month]').onchange = e => { month = Number(e.target.value); draw(); };
  actions.querySelector('[data-export]').onclick = () => data && exportCsv(data);
  async function load() {
    try { data = await api('/transport/analytics', { query: { year } }); } catch (e) { fail(e); return; }
    draw();
  }
  function draw() {
    actions.querySelector('[data-month]').value = String(month);
    page.innerHTML = view(data);
    page.querySelectorAll('[data-dim]').forEach(b => b.onclick = () => { dim = b.dataset.dim; draw(); });
    page.querySelectorAll('[data-pick-month]').forEach(b => b.onclick = () => { month = Number(b.dataset.pickMonth); draw(); });
    bindTips(page);
  }
  await load();
}

/* ---------- 집계 ---------- */
// 금액 권한이 없어 null 로 받은 칸은 null 그대로(화면에 —)
const add = (a, b) => { for (const k of Object.keys(b)) a[k] = b[k] === null || a[k] === null ? null : (a[k] ?? 0) + b[k]; return a; };
/** 기간 합계: month=0 이면 1월~(올해면 이번 달까지) 누계 */
function sumMonths(months, y, m, upto) {
  const out = {};
  const list = m ? [m] : Array.from({ length: upto }, (_, i) => i + 1);
  for (const i of list) add(out, months?.[ymOf(y, i)] || {});
  return out;
}
const lastMonth = y => y === now.getFullYear() ? now.getMonth() + 1 : 12;
const profitOf = (v, d) => { const [a, b] = d === 'hauls' ? [v.purchase, v.haul] : [v.sale, v.purchase]; return a === null || b === null ? null : (a ?? 0) - (b ?? 0); };
const rate = (p, base) => base && p != null ? (p / base * 100) : null;
function delta(cur, prev) {
  if (cur == null || prev == null) return '';
  const diff = cur - prev;
  if (!prev && !cur) return '<span class="sub">—</span>';
  const pct = prev ? (diff / Math.abs(prev) * 100) : null;
  const up = diff > 0, flat = diff === 0;
  return `<span style="font-weight:600;color:${flat ? 'var(--muted)' : up ? 'var(--green)' : 'var(--orange)'}">${flat ? '–' : up ? '▲' : '▼'} ${short(Math.abs(diff))}${pct != null && !flat ? ` <small>(${pct > 0 ? '+' : ''}${pct.toFixed(1)}%)</small>` : ''}</span>`;
}

/* ---------- 화면 ---------- */
function view(r) {
  const upto = lastMonth(year);
  const T = r.total;
  const cur = sumMonths(T, year, month, upto), prevY = sumMonths(T, year - 1, month, upto);
  const prevM = month ? (month > 1 ? T[ymOf(year, month - 1)] : T[ymOf(year - 1, 12)]) || {} : null;
  const pf = v => v.sale === null || v.purchase === null ? null : (v.sale ?? 0) - (v.purchase ?? 0);
  const label = month ? `${year}년 ${month}월` : `${year}년 1~${upto}월 누계`;
  const cmp = month ? '전월 / 전년 같은 달' : '전년 같은 기간';
  const tile = (l, v, prevs, extra = '') => `<div class="kpi"><span class="l">${l}</span><span class="v">${won(v)}<small> 원</small></span><span class="sub">${prevs.join(' · ')}${extra}</span></div>`;
  const cmps = (k, f = x => x[k]) => [month ? `전월 ${delta(f(cur), f(prevM))}` : null, `전년 ${delta(f(cur), f(prevY))}`].filter(Boolean);
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const series = k => months.map(m => (T[ymOf(year, m)] || {})[k] ?? 0);
  const prevSeries = f => months.map(m => f(T[ymOf(year - 1, m)] || {}));
  const profit = months.map(m => pf(T[ymOf(year, m)] || {}));
  const rows = r[dim].map(e => {
    const c = sumMonths(e.months, year, month, upto), py = sumMonths(e.months, year - 1, month, upto);
    const pm = month ? (month > 1 ? e.months[ymOf(year, month - 1)] : e.months[ymOf(year - 1, 12)]) || {} : null;
    return { e, c, py, pm, p: profitOf(c, dim) };
  }).filter(x => x.c.trips || x.py.trips || (x.pm && x.pm.trips)).sort((a, b) => (b.c.sale ?? b.c.purchase ?? 0) - (a.c.sale ?? a.c.purchase ?? 0));
  const reasons = {};
  for (const f of r.fault_reasons) {
    const [y, m] = f.ym.split('-').map(Number);
    if (y === year && (month ? m === month : m <= upto)) add(reasons[f.reason] ??= {}, { trips: f.trips, cost: f.cost ?? 0 });
  }
  const reasonList = Object.entries(reasons).sort((a, b) => b[1].cost - a[1].cost);
  const reasonTotal = reasonList.reduce((a, [, v]) => a + v.cost, 0);

  return `
  <p class="sub" style="margin:0 0 12px">${esc(label)} · 상차일 기준, 취소 제외, 추가비 포함. 당사 귀책은 매출 없이 비용만 잡힙니다. 증감은 ${cmp} 대비.</p>
  <section class="kpis" aria-label="요약">
    ${tile('매출', cur.sale, cmps('sale'), `<br>${cur.trips ?? 0}건`)}
    ${tile('매입 (운영사 지급)', cur.purchase, cmps('purchase'))}
    <div class="kpi dark"><span class="l">손익</span><span class="v">${won(pf(cur))}<small> 원</small></span><span class="sub">손익률 ${rate(pf(cur), cur.sale)?.toFixed(1) ?? '—'}% · ${cmps(null, pf).join(' · ')}</span></div>
    ${tile('당사 귀책 비용', cur.fault_cost, cmps('fault_cost'), `<br>${cur.fault_trips ?? 0}건`)}
  </section>

  <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(460px,1fr));gap:16px;margin-top:16px">
    <section class="card" style="padding:16px">
      <div class="card-h" style="padding:0 0 8px"><b>월별 매출·매입</b><div class="spacer"></div>${legend([['매출', C.sale], ['매입', C.buy]])}</div>
      ${bars({ labels: months.map(m => m + '월'), series: [{ name: '매출', color: C.sale, values: series('sale') }, { name: '매입', color: C.buy, values: series('purchase') }], pick: true })}
    </section>
    <section class="card" style="padding:16px">
      <div class="card-h" style="padding:0 0 8px"><b>월별 손익</b><div class="spacer"></div>${legend([['손익', C.profit], ['손실', C.loss], ['전년', C.prev, true]])}</div>
      ${bars({ labels: months.map(m => m + '월'), series: [{ name: '손익', color: C.profit, neg: C.loss, values: profit, rates: months.map(m => rate(profit[m - 1], (T[ymOf(year, m)] || {}).sale)) }], line: { name: '전년 손익', color: C.prev, values: prevSeries(pf) }, pick: true })}
    </section>
    <section class="card" style="padding:16px">
      <div class="card-h" style="padding:0 0 8px"><b>월별 당사 귀책 비용</b><div class="spacer"></div><span class="sub">막대 위 숫자 = 건수</span></div>
      ${bars({ labels: months.map(m => m + '월'), series: [{ name: '귀책 비용', color: C.fault, values: series('fault_cost'), counts: series('fault_trips') }], pick: true })}
    </section>
    <section class="card" style="padding:16px">
      <div class="card-h" style="padding:0 0 8px"><b>귀책 사유별</b><div class="spacer"></div><span class="sub">${esc(label)}</span></div>
      ${reasonList.length ? hbars(reasonList.map(([k, v]) => ({ name: k, value: v.cost, note: `${v.trips}건 · ${reasonTotal ? (v.cost / reasonTotal * 100).toFixed(0) : 0}%` })), C.fault) : '<div class="empty">이 기간 당사 귀책이 없습니다.</div>'}
    </section>
  </div>

  <section class="card" style="margin-top:16px">
    <div class="card-h">
      <div class="seg" role="tablist" aria-label="구분">${Object.entries(DIMS).map(([k, v]) => `<button type="button" role="tab" data-dim="${k}" aria-pressed="${dim === k}" aria-selected="${dim === k}">${v}</button>`).join('')}</div>
      <div class="spacer"></div><span class="sub">${dim === 'hauls' ? '수송사 손익 = 운영사 지급 − 수송 운임(실비 포함), 운영사 몫' : dim === 'operators' ? '운영사(1차 협력사)가 맡은 배차의 매출·매입' : '배차 고객사 기준 (합적 분할분은 나뉘어 잡힘)'}</span>
    </div>
    ${rows.length ? `<div style="padding:16px 16px 0"><b>${esc(DIMS[dim])} 손익 상위 10</b>${hbars(rows.slice().sort((a, b) => b.p - a.p).slice(0, 10).map(x => ({ name: x.e.name, value: x.p, note: `${x.c.trips}건` })), C.profit, C.loss)}</div>` : ''}
    <div class="scroll-x">${dimTable(rows, months)}</div>
  </section>`;
}

function dimTable(rows, months) {
  if (!rows.length) return '<div class="empty">이 기간 데이터가 없습니다.</div>';
  const h = dim === 'hauls';
  const heatMax = Math.max(1, ...rows.flatMap(x => months.map(m => Math.abs(profitOf(x.e.months[ymOf(year, m)] || {}, dim)))));
  return `<table class="t"><thead><tr><th>${esc(DIMS[dim].replace('별', ''))}</th><th class="r">건수</th><th class="r">${h ? '고객사 청구' : '매출'}</th><th class="r">${h ? '운영사 지급' : '매입'}</th>${h ? '<th class="r">수송 운임</th>' : ''}
    <th class="r">추가비</th><th class="r">손익</th><th class="r">손익률</th><th class="r">귀책</th>${month ? '<th class="r">전월 대비 손익</th>' : ''}<th class="r">전년 대비 손익</th><th>월별 손익 (1~12월)</th></tr></thead><tbody>
  ${rows.map(x => `<tr><td><b>${esc(x.e.name)}</b></td><td class="r">${x.c.trips ?? 0}</td><td class="r">${won(x.c.sale)}</td><td class="r">${won(x.c.purchase)}</td>${h ? `<td class="r">${won(x.c.haul)}</td>` : ''}
    <td class="r">${x.c.extra ? won(x.c.extra) : '—'}</td><td class="r"><b style="color:${x.p < 0 ? 'var(--orange)' : 'var(--navy)'}">${won(x.p)}</b></td>
    <td class="r">${rate(x.p, h ? x.c.purchase : x.c.sale)?.toFixed(1) ?? '—'}%</td><td class="r">${x.c.fault_trips ? `${x.c.fault_trips}건 · ${won(x.c.fault_cost)}` : '—'}</td>
    ${month ? `<td class="r">${delta(x.p, profitOf(x.pm, dim))}</td>` : ''}<td class="r">${delta(x.p, profitOf(x.py, dim))}</td>
    <td>${heat(months.map(m => profitOf(x.e.months[ymOf(year, m)] || {}, dim)), heatMax)}</td></tr>`).join('')}
  </tbody></table>`;
}

/* ---------- 차트 (SVG, 외부 라이브러리 없음) ---------- */
function legend(items) {
  return `<span style="display:inline-flex;gap:12px;font-size:12px;color:var(--muted-2)">${items.map(([n, c, dash]) => `<span style="display:inline-flex;align-items:center;gap:5px">${dash ? `<svg width="16" height="4" aria-hidden="true"><line x1="0" y1="2" x2="16" y2="2" stroke="${c}" stroke-width="2" stroke-dasharray="4 3"/></svg>` : `<i style="width:10px;height:10px;border-radius:3px;background:${c};display:inline-block"></i>`}${esc(n)}</span>`).join('')}</span>`;
}
function niceMax(v) { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); return Math.ceil(v / p * 2) / 2 * p; }

/** 세로 막대(묶음) + 선택적 전년 점선. 칸 전체가 마우스 대상, 누르면 그 달로 */
function bars({ labels, series, line, pick }) {
  const W = 640, H = 220, L = 52, R = 8, Tp = 14, B = 24, iw = W - L - R, ih = H - Tp - B;
  const all = series.flatMap(s => s.values).concat(line ? line.values : []);
  const max = niceMax(Math.max(0, ...all)), min = Math.min(0, ...all) < 0 ? -niceMax(-Math.min(...all)) : 0;
  const y = v => Tp + (max - v) / (max - min) * ih;
  const cw = iw / labels.length, n = series.length, bw = Math.min(18, (cw - 10) / n);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(t => min + (max - min) * t);
  let svg = ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="${t === 0 ? '#D0D5DD' : '#EEF0F3'}"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end" font-size="10" fill="#5B6576">${short(t)}</text>`).join('');
  labels.forEach((lab, i) => {
    const x0 = L + i * cw, sel = month === i + 1;
    if (sel) svg += `<rect x="${x0}" y="${Tp}" width="${cw}" height="${ih}" fill="#EEF3FF"/>`;
    series.forEach((s, j) => {
      const v = s.values[i] || 0, bx = x0 + (cw - n * bw - (n - 1) * 2) / 2 + j * (bw + 2);
      if (v) {
        const top = y(Math.max(v, 0)), hgt = Math.max(1, Math.abs(y(v) - y(0)));
        svg += `<path d="${roundBar(bx, top, bw, hgt, v >= 0)}" fill="${v < 0 && s.neg ? s.neg : s.color}"/>`;
        if (s.counts && s.counts[i]) svg += `<text x="${bx + bw / 2}" y="${top - 4}" text-anchor="middle" font-size="10" fill="#344054">${s.counts[i]}</text>`;
      }
    });
    svg += `<text x="${x0 + cw / 2}" y="${H - 6}" text-anchor="middle" font-size="11" fill="${sel ? '#0B2F6B' : '#5B6576'}"${sel ? ' font-weight="700"' : ''}>${lab}</text>`;
  });
  if (line && line.values.some(v => v)) {
    svg += `<polyline fill="none" stroke="${line.color}" stroke-width="2" stroke-dasharray="4 3" points="${line.values.map((v, i) => `${L + i * cw + cw / 2},${y(v || 0)}`).join(' ')}"/>`;
  }
  labels.forEach((lab, i) => {
    const tip = [`<b>${year}년 ${lab}</b>`, ...series.map(s => `${esc(s.name)} ${won(s.values[i] || 0)}원${s.counts ? ` · ${s.counts[i] || 0}건` : ''}${s.rates && s.rates[i] != null ? ` (${s.rates[i].toFixed(1)}%)` : ''}`), ...(line ? [`${esc(line.name)} ${won(line.values[i] || 0)}원`] : [])].join('<br>');
    svg += `<rect x="${L + i * cw}" y="${Tp}" width="${cw}" height="${ih + B}" fill="transparent" data-tip="${esc(tip)}"${pick ? ` data-pick-month="${i + 1}" style="cursor:pointer"` : ''}/>`;
  });
  return `<div style="position:relative"><svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(series.map(s => s.name).join(', '))} 월별 막대 차트">${svg}</svg></div>`;
}
function roundBar(x, yTop, w, h, up) {
  const r = Math.min(4, w / 2, h);
  return up
    ? `M${x},${yTop + h}V${yTop + r}Q${x},${yTop} ${x + r},${yTop}H${x + w - r}Q${x + w},${yTop} ${x + w},${yTop + r}V${yTop + h}Z`
    : `M${x},${yTop}V${yTop + h - r}Q${x},${yTop + h} ${x + r},${yTop + h}H${x + w - r}Q${x + w},${yTop + h} ${x + w},${yTop + h - r}V${yTop}Z`;
}
/** 가로 막대 (이름·값·메모) */
function hbars(items, color, neg) {
  const max = Math.max(1, ...items.map(i => Math.abs(i.value)));
  return `<div style="display:grid;grid-template-columns:minmax(90px,180px) 1fr auto;gap:6px 10px;align-items:center;padding:10px 0 16px">${items.map(i => `
    <span style="font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${esc(i.name)}">${esc(i.name)}</span>
    <span style="height:14px;background:#F4F5F7;border-radius:4px;position:relative" data-tip="${esc(`<b>${esc(i.name)}</b><br>${won(i.value)}원 · ${esc(i.note || '')}`)}"><i style="position:absolute;left:0;top:0;bottom:0;width:${Math.abs(i.value) / max * 100}%;background:${i.value < 0 && neg ? neg : color};border-radius:4px"></i></span>
    <span style="font-size:12px;font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap"><b>${won(i.value)}</b> <span class="sub">${esc(i.note || '')}</span></span>`).join('')}</div>`;
}
/** 12칸 히트맵: 손익 크기(진할수록 큼), 손실은 주황 */
function heat(values, max) {
  return `<span style="display:inline-grid;grid-template-columns:repeat(12,14px);gap:2px">${values.map((v, i) => {
    const a = v ? 0.15 + 0.85 * Math.min(1, Math.abs(v) / max) : 0;
    return `<i data-tip="${esc(`<b>${i + 1}월</b><br>손익 ${won(v)}원`)}" style="width:14px;height:14px;border-radius:3px;display:block;background:${v ? (v < 0 ? `rgba(194,65,12,${a})` : `rgba(11,47,107,${a})`) : '#F4F5F7'}"></i>`;
  }).join('')}</span>`;
}
function bindTips(root) {
  let tip = document.querySelector('.viz-tip');
  if (!tip) {
    tip = Object.assign(document.createElement('div'), { className: 'viz-tip' });
    tip.style.cssText = 'position:fixed;z-index:1000;pointer-events:none;background:#101828;color:#fff;font-size:12px;line-height:1.5;padding:6px 10px;border-radius:8px;display:none;box-shadow:0 4px 12px rgba(0,0,0,.15)';
    document.body.appendChild(tip);
  }
  root.querySelectorAll('[data-tip]').forEach(el => {
    el.addEventListener('mousemove', e => { tip.innerHTML = el.dataset.tip; tip.style.display = 'block'; tip.style.left = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8) + 'px'; tip.style.top = (e.clientY + 14) + 'px'; });
    el.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
  });
}

/* ---------- 엑셀(CSV) ---------- */
function exportCsv(r) {
  const months = Array.from({ length: 12 }, (_, i) => i + 1);
  const head = ['구분', '업체', '항목', ...months.map(m => `${m}월`), '합계'];
  const lines = [head];
  for (const [k, label] of Object.entries(DIMS)) {
    for (const e of r[k]) {
      const items = k === 'hauls' ? [['건수', v => v.trips], ['고객사 청구', v => v.sale], ['운영사 지급', v => v.purchase], ['수송 운임', v => v.haul], ['손익', v => profitOf(v, k)], ['귀책 비용', v => v.fault_cost]]
        : [['건수', v => v.trips], ['매출', v => v.sale], ['매입', v => v.purchase], ['추가비', v => v.extra], ['손익', v => profitOf(v, k)], ['귀책 비용', v => v.fault_cost]];
      for (const [n, f] of items) {
        const vals = months.map(m => { const v = e.months[ymOf(year, m)]; return v ? (f(v) ?? '') : 0; });
        lines.push([label, e.name, n, ...vals, vals.reduce((a, b) => a + (Number(b) || 0), 0)]);
      }
    }
  }
  const csv = '\ufeff' + lines.map(l => l.map(v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\r\n');
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: `손익분석_${year}.csv` });
  a.click(); URL.revokeObjectURL(a.href);
  toast('손익 분석 엑셀을 내려받습니다.');
}
