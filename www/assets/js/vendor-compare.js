// 협력사 견적 단가 비교 표와, 견적 등록 안의 참조 상자 (12-29 사용자). 단가는 서버가 부가세 별도로 맞춰 보냄
import { api, can, esc, fail, today, won } from './core.js';

const key = s => String(s ?? '').replace(/\s+/g, '').toLowerCase();
export const expired = x => !!x.valid_until && x.valid_until < today();

const groupKey = x => [x.category, x.item, x.spec, x.price_kind, x.unit].map(key).join('|');

/**
 * 같은 분류·품목·규격·단가 카테고리·단위끼리 묶음. 협력사마다 가장 최근 견적의 단가만 쓰고, 그 앞 견적의 단가는 prev 로.
 * 최저가는 유효기한이 지나지 않은 단가 가운데서 (모두 지났으면 없음). lines 는 최근 견적부터 옴.
 * currents = 현재 운영 단가. extra 에 맞는 것은 받은 견적이 없어도 묶음으로 나옴
 */
export function groupLines(lines, currents = [], extra = () => false) {
  const groups = new Map();
  const at = x => { const k = groupKey(x); if (!groups.has(k)) groups.set(k, { ...x, vendors: new Map(), currents: [] }); return groups.get(k); };
  for (const x of lines) {
    const vendors = at(x).vendors, v = vendors.get(key(x.vendor));
    if (!v) vendors.set(key(x.vendor), { now: [x], old: [] });
    else (v.now[0].quote_id === x.quote_id ? v.now : v.old).push(x);
  }
  for (const c of currents) if (groups.has(groupKey(c)) || extra(c)) at(c).currents.push(c);
  return [...groups.values()].map(g => {
    const rows = [...g.vendors.values()].flatMap(v => v.now.map(x => ({ ...x, prev: v.now.length === 1 ? v.old[0] : undefined })));
    const valid = rows.filter(x => !expired(x)).map(x => x.price);
    const low = valid.length ? Math.min(...valid) : null;
    rows.sort((a, b) => expired(a) - expired(b) || a.price - b.price);
    return { category: g.category, item: g.item, spec: g.spec, price_kind: g.price_kind, unit: g.unit, low, many: g.vendors.size > 1, rows, currents: g.currents };
  }).sort((a, b) => a.category.localeCompare(b.category, 'ko') || a.item.localeCompare(b.item, 'ko', { numeric: true }) || String(a.spec ?? '').localeCompare(String(b.spec ?? ''), 'ko', { numeric: true }));
}

/**
 * 협력사마다: 월 사용량을 적은 현재 단가와 견적이 겹치는 품목만 골라, 지금 월 비용과 바꿨을 때 월 비용.
 * 기한 지난 단가와 미채택 견적은 빼고, 같은 품목에 조건이 여럿이면 낮은 단가로
 */
export function monthly(groups) {
  const out = new Map();
  let total = 0;
  for (const g of groups) for (const c of g.currents) {
    if (c.hidden || !c.qty) continue;
    total++;
    const best = new Map();
    for (const x of g.rows) if (!expired(x) && x.status !== 'rejected' && !(best.get(key(x.vendor))?.price <= x.price)) best.set(key(x.vendor), x);
    for (const [k, x] of best) {
      const v = out.get(k) || { vendor: x.vendor, count: 0, now: 0, next: 0 };
      v.count++; v.now += c.price * c.qty; v.next += x.price * c.qty;
      out.set(k, v);
    }
  }
  return { total, items: [...out.values()].map(v => ({ ...v, now: Math.round(v.now), next: Math.round(v.next) })).sort((a, b) => (a.next - a.now) - (b.next - b.now)) };
}

const signed = v => `${v > 0 ? '+' : v < 0 ? '−' : ''}${won(Math.abs(v))}`;
const tone = v => v > 0 ? 'o' : v < 0 ? 'g' : '';
const pct = (v, base) => base ? ` (${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v / base * 100).toFixed(1)}%)` : '';

export function monthlyTable(groups) {
  const { total, items } = monthly(groups);
  if (!items.length) return '';
  return `<table class="t"><thead><tr><th>협력사로 바꾸면</th><th class="r">비교한 품목</th><th class="r">지금 월 비용</th><th class="r">바꾼 월 비용</th><th class="r">월 차이</th></tr></thead><tbody>
    ${items.map(v => { const d = v.next - v.now; return `<tr><td><b>${esc(v.vendor)}</b></td><td class="r">${v.count} / ${total}</td><td class="r">${won(v.now)}</td><td class="r">${won(v.next)}</td><td class="r"><b class="vq-${tone(d)}">${d ? signed(d) + pct(d, v.now) : '같음'}</b></td></tr>`; }).join('')}</tbody></table>`;
}

export const STATUS = { review: ['검토중', 'orange'], chosen: ['채택', 'green'], rejected: ['미채택', ''] };
const change = x => {
  if (!x.prev) return '<span class="sub">—</span>';
  const by = x.price - x.prev.price, pct = x.prev.price ? ` (${by > 0 ? '+' : ''}${(by / x.prev.price * 100).toFixed(1)}%)` : '';
  return `<div class="stack"><span>${won(x.prev.price)}</span><span class="sub ${by > 0 ? 'o' : by < 0 ? 'g' : ''}">${by ? `${by > 0 ? '▲' : '▼'} ${won(Math.abs(by))}${pct}` : '변동 없음'}</span></div>`;
};

/** 현재 운영 단가와의 차이. 적용처마다 단가가 다르면 한 줄씩 */
const versus = (x, currents) => currents.filter(c => !c.hidden).map(c => {
  const d = x.price - c.price;
  return `<div class="stack"><span class="vq-${tone(d)}">${currents.length > 1 ? `<span class="sub">${esc(c.place || c.vendor)}</span> ` : ''}<b>${d ? signed(d) : '같음'}</b>${d ? pct(d, c.price) : ''}</span>${c.qty && d ? `<span class="sub">월 ${signed(Math.round(d * c.qty))}원</span>` : ''}</div>`;
}).join('') || '<span class="sub">—</span>';

/** 비교 표. use: 견적 등록에서 단가를 원가로 넣는 버튼, edit: 현재 운영 단가를 적고 고치는 버튼 */
export function compareTable(groups, { use = false, edit = false } = {}) {
  const row = (g, i, cells, cls = '') => `<tr class="${i ? '' : 'g0'} ${cls}">${i ? '' : (n => `<td rowspan="${n}"><span class="tag">${esc(g.category)}</span></td><td rowspan="${n}" class="wrap"><div class="stack"><b>${esc(g.item)}</b>${g.spec ? `<span class="sub">${esc(g.spec)}</span>` : ''}${g.price_kind ? `<span><span class="pill">${esc(g.price_kind)}</span></span>` : ''}</div></td><td rowspan="${n}">${esc(g.unit || '—')}</td>`)(g.currents.length + g.rows.length)}${cells}</tr>`;
  return `<table class="t vq-cmp"><thead><tr><th>분류</th><th>품목 · 규격</th><th>단위</th><th>협력사</th><th class="r">단가 (부가세 별도)</th><th class="r">현재 운영 대비</th><th class="r">최저가 대비</th><th class="r">이전 단가</th><th>견적일 · 유효기한</th><th>조건</th>${use ? '<th></th>' : ''}</tr></thead><tbody>
    ${groups.map((g, gi) => g.currents.map((c, i) => row(g, i, c.hidden
      ? `<td><span class="pill navy">현재</span></td><td colspan="6"><span class="sub">${esc(c.source_name)} 단가를 볼 수 있는 직원에게만 보입니다${c.place ? ` · ${esc(c.place)}` : ''}</span></td>${use ? '<td></td>' : ''}`
      : `<td><span class="pill navy">현재</span> <b>${esc(c.vendor)}</b>${c.place ? `<br><span class="sub">${esc(c.place)}</span>` : ''}</td><td class="r"><b>${won(c.price)}</b></td>
        <td class="r">${c.qty ? `<div class="stack"><span>월 ${won(Math.round(c.price * c.qty))}원</span><span class="sub">${won(c.qty)} 사용</span></div>` : '<span class="sub">기준</span>'}</td><td colspan="2" class="r">${edit ? `<button type="button" class="btn sm" data-cur="${c.id}">고치기</button>` : ''}</td>
        <td class="wrap"><span class="sub" title="${esc(c.source_label || '')}">${c.lost ? '<span class="sub o">이어진 단가가 없어져 저장할 때 값</span>' : c.source_name ? `${esc(c.source_name)}에서` : '직접 적음'}</span></td><td class="wrap" style="min-width:120px">${esc(c.note || '')}</td>${use ? '<td></td>' : ''}`, 'cur')).join('')
    + g.rows.map((x, i) => {
      const over = expired(x), st = STATUS[x.status], best = g.many && !over && x.price === g.low;
      return row(g, i + g.currents.length, `<td><a href="#/vendor-quotes/${x.quote_id}" title="${esc(x.title)}">${esc(x.vendor)}</a>${x.status === 'review' ? '' : ` <span class="pill ${st[1]}">${st[0]}</span>`}</td>
        <td class="r"><b>${won(x.price)}</b>${best ? ' <span class="pill green">최저</span>' : ''}${x.vat_included ? '<br><span class="sub">포함가 ÷ 1.1</span>' : ''}</td>
        <td class="r">${g.currents.length ? versus(x, g.currents) : edit && !i ? `<button type="button" class="btn sm" data-new="${gi}">현재 단가 적기</button>` : '<span class="sub">—</span>'}</td>
        <td class="r">${g.many && g.low != null && !over && x.price > g.low ? `<span class="sub o">+${won(x.price - g.low)}${g.low ? ` (+${((x.price / g.low - 1) * 100).toFixed(1)}%)` : ''}</span>` : '<span class="sub">—</span>'}</td>
        <td class="r">${change(x)}</td>
        <td><div class="stack"><span>${esc(x.quote_date)}</span><span class="sub ${over ? 'o' : ''}">${x.valid_until ? `~ ${esc(x.valid_until)}${over ? ' 기한 지남' : ''}` : '기한 없음'}</span></div></td>
        <td class="wrap" style="min-width:120px">${esc(x.note || '')}</td>${use ? `<td><button type="button" class="btn sm" data-use="${x.id}">원가로 넣기</button></td>` : ''}`);
    }).join('')).join('')}</tbody></table>`;
}

export const matches = (x, q) => !q || [x.vendor, x.category, x.item, x.spec, x.price_kind, x.unit, x.note, x.title, x.customer_name].join(' ').toLowerCase().includes(q.toLowerCase());

/** 견적 항목마다 먼저 보여 줄 분류. 여기 없는 분류도 [분류]에서 고르면 나옴 */
const RELATED = { parcel: ['택배비'], install: ['설치비', '인력비'], handling: ['입출고·작업비', '도급비', '인력비', '지게차'], storage: ['창고·보관 임대', '파레트 임대', '지게차', '시설·장비'] };
/** 원가 칸이 있는 항목: 협력사 단가 → 새 행. 협력사 이름과 단가는 직원만 보는 원가 칸에만 들어감 */
const named = x => [x.item, x.price_kind].filter(Boolean).join(' ');
const TO_ROW = {
  parcel: x => ({ size: String(x.spec || x.item).match(/\d+/)?.[0], courier: x.vendor, cost: Math.round(x.price) }),
  install: x => ({ item: named(x), spec: x.spec, team: Math.round(x.price) }),
  handling: x => ({ load: named(x), basis: x.spec || x.unit, sub: Math.round(x.price) }),
  transport: x => ({ dest: named(x), ton: x.spec, haul1: x.vendor, haul1_price: Math.round(x.price) }),
  as: x => ({ item: named(x), type: x.spec, price: Math.round(x.price) }),
};

/** 견적 등록 화면의 참조 상자. 화면을 다시 그려도 고른 분류·검색은 그대로. 원가 권한이 없거나 아직 표(135)가 없으면 아무것도 안 그림 */
export async function vendorRef() {
  if (!can('quote.cost')) return null;
  let lines, currents;
  try { ({ items: lines, currents } = await api('/vendor-quotes/lines')); } catch { return null; }
  const keep = {};
  return {
    draw(box, section, onUse) {
      const s = keep[section] ||= { cat: lines.some(x => RELATED[section]?.includes(x.category)) ? 'rel' : '', q: '' }, rel = RELATED[section];
      s.open ??= s.cat === 'rel';
      const cats = [...new Set(lines.map(x => x.category))].sort((a, b) => a.localeCompare(b, 'ko')), use = onUse && TO_ROW[section];
      box.innerHTML = `<details class="card" ${s.open ? 'open' : ''}><summary style="padding:14px 20px;cursor:pointer;font-weight:600">협력사 견적 참조 <span class="sub" style="font-weight:400">직원만 보며 견적서에 나가지 않습니다</span></summary>
        ${lines.length ? `<div class="vq-bar"><select class="inp sm" data-cat aria-label="분류" style="width:auto">${rel ? `<option value="rel"${s.cat === 'rel' ? ' selected' : ''}>관련 분류 (${esc(rel.join(', '))})</option>` : ''}<option value=""${s.cat ? '' : ' selected'}>모든 분류</option>${cats.map(c => `<option value="=${esc(c)}"${s.cat === '=' + c ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>
          <input class="inp sm" data-q value="${esc(s.q)}" placeholder="협력사, 품목, 규격 검색" aria-label="협력사 견적 검색" style="flex:1 1 200px;max-width:320px"><span class="sub">${use ? '[원가로 넣기]를 누르면 새 행의 원가 칸에 들어갑니다.' : onUse ? '이 항목에는 원가 칸이 없어 참고로만 보입니다.' : ''}</span></div>
        <div class="scroll-x" data-out></div>` : '<div class="empty">등록된 협력사 견적이 없습니다. <a href="#/vendor-quotes/new">협력사 견적 등록</a></div>'}</details>`;
      box.querySelector('details').ontoggle = e => { s.open = e.target.open; };
      if (!lines.length) return;
      const out = box.querySelector('[data-out]');
      const table = () => {
        const list = lines.filter(x => (s.cat === 'rel' ? rel.includes(x.category) : !s.cat || x.category === s.cat.slice(1)) && matches(x, s.q));
        out.innerHTML = list.length ? compareTable(groupLines(list, currents), { use }) : '<div class="empty">조건에 맞는 협력사 단가가 없습니다.</div>';
      };
      box.querySelector('[data-cat]').onchange = e => { s.cat = e.target.value; table(); };
      box.querySelector('[data-q]').oninput = e => { s.q = e.target.value.trim(); table(); };
      out.onclick = e => { const b = e.target.closest('[data-use]'); if (b) try { onUse(use(lines.find(x => x.id === Number(b.dataset.use)))); } catch (err) { fail(err); } };
      table();
    },
  };
}
