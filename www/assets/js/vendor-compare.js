// 협력사 견적 단가 비교 표와, 견적 등록 안의 참조 상자 (12-29 사용자). 단가는 서버가 부가세 별도로 맞춰 보냄
import { api, can, esc, fail, today, won } from './core.js';

const key = s => String(s ?? '').replace(/\s+/g, '').toLowerCase();
export const expired = x => !!x.valid_until && x.valid_until < today();

/**
 * 같은 분류·품목·규격·단위끼리 묶음. 협력사마다 가장 최근 견적의 단가만 쓰고, 그 앞 견적의 단가는 prev 로.
 * 최저가는 유효기한이 지나지 않은 단가 가운데서 (모두 지났으면 없음). lines 는 최근 견적부터 옴
 */
export function groupLines(lines) {
  const groups = new Map();
  for (const x of lines) {
    const k = [x.category, x.item, x.spec, x.unit].map(key).join('|');
    if (!groups.has(k)) groups.set(k, { ...x, vendors: new Map() });
    const vendors = groups.get(k).vendors, v = vendors.get(key(x.vendor));
    if (!v) vendors.set(key(x.vendor), { now: [x], old: [] });
    else (v.now[0].quote_id === x.quote_id ? v.now : v.old).push(x);
  }
  return [...groups.values()].map(g => {
    const rows = [...g.vendors.values()].flatMap(v => v.now.map(x => ({ ...x, prev: v.now.length === 1 ? v.old[0] : undefined })));
    const valid = rows.filter(x => !expired(x)).map(x => x.price);
    const low = valid.length ? Math.min(...valid) : null;
    rows.sort((a, b) => expired(a) - expired(b) || a.price - b.price);
    return { category: g.category, item: g.item, spec: g.spec, unit: g.unit, low, many: g.vendors.size > 1, rows };
  }).sort((a, b) => a.category.localeCompare(b.category, 'ko') || a.item.localeCompare(b.item, 'ko', { numeric: true }) || String(a.spec ?? '').localeCompare(String(b.spec ?? ''), 'ko', { numeric: true }));
}

export const STATUS = { review: ['검토중', 'orange'], chosen: ['채택', 'green'], rejected: ['미채택', ''] };
const change = x => {
  if (!x.prev) return '<span class="sub">—</span>';
  const by = x.price - x.prev.price, pct = x.prev.price ? ` (${by > 0 ? '+' : ''}${(by / x.prev.price * 100).toFixed(1)}%)` : '';
  return `<div class="stack"><span>${won(x.prev.price)}</span><span class="sub ${by > 0 ? 'o' : by < 0 ? 'g' : ''}">${by ? `${by > 0 ? '▲' : '▼'} ${won(Math.abs(by))}${pct}` : '변동 없음'}</span></div>`;
};

/** 비교 표. use: 견적 등록에서 단가를 원가로 넣는 버튼 */
export function compareTable(lines, { use = false } = {}) {
  return `<table class="t vq-cmp"><thead><tr><th>분류</th><th>품목 · 규격</th><th>단위</th><th>협력사</th><th class="r">단가 (부가세 별도)</th><th class="r">최저가 대비</th><th class="r">이전 단가</th><th>견적일 · 유효기한</th><th>조건</th>${use ? '<th></th>' : ''}</tr></thead><tbody>
    ${groupLines(lines).map(g => g.rows.map((x, i) => {
      const over = expired(x), st = STATUS[x.status], best = g.many && !over && x.price === g.low;
      return `<tr class="${i ? '' : 'g0'}">${i ? '' : `<td rowspan="${g.rows.length}"><span class="tag">${esc(g.category)}</span></td><td rowspan="${g.rows.length}" class="wrap"><div class="stack"><b>${esc(g.item)}</b>${g.spec ? `<span class="sub">${esc(g.spec)}</span>` : ''}</div></td><td rowspan="${g.rows.length}">${esc(g.unit || '—')}</td>`}
        <td><a href="#/vendor-quotes/${x.quote_id}" title="${esc(x.title)}">${esc(x.vendor)}</a>${x.status === 'review' ? '' : ` <span class="pill ${st[1]}">${st[0]}</span>`}</td>
        <td class="r"><b>${won(x.price)}</b>${best ? ' <span class="pill green">최저</span>' : ''}${x.vat_included ? '<br><span class="sub">포함가 ÷ 1.1</span>' : ''}</td>
        <td class="r">${g.many && g.low != null && !over && x.price > g.low ? `<span class="sub o">+${won(x.price - g.low)}${g.low ? ` (+${((x.price / g.low - 1) * 100).toFixed(1)}%)` : ''}</span>` : '<span class="sub">—</span>'}</td>
        <td class="r">${change(x)}</td>
        <td><div class="stack"><span>${esc(x.quote_date)}</span><span class="sub ${over ? 'o' : ''}">${x.valid_until ? `~ ${esc(x.valid_until)}${over ? ' 기한 지남' : ''}` : '기한 없음'}</span></div></td>
        <td class="wrap" style="min-width:120px">${esc(x.note || '')}</td>${use ? `<td><button type="button" class="btn sm" data-use="${x.id}">원가로 넣기</button></td>` : ''}</tr>`;
    }).join('')).join('')}</tbody></table>`;
}

export const matches = (x, q) => !q || [x.vendor, x.category, x.item, x.spec, x.unit, x.note, x.title, x.customer_name].join(' ').toLowerCase().includes(q.toLowerCase());

/** 견적 항목마다 먼저 보여 줄 분류. 여기 없는 분류도 [분류]에서 고르면 나옴 */
const RELATED = { parcel: ['택배비'], install: ['설치비', '인력비'], handling: ['입출고·작업비', '도급비', '인력비', '지게차'], storage: ['창고·보관 임대', '파레트 임대', '지게차', '시설·장비'] };
/** 원가 칸이 있는 항목: 협력사 단가 → 새 행. 협력사 이름과 단가는 직원만 보는 원가 칸에만 들어감 */
const TO_ROW = {
  parcel: x => ({ size: String(x.spec || x.item).match(/\d+/)?.[0], courier: x.vendor, cost: Math.round(x.price) }),
  install: x => ({ item: x.item, spec: x.spec, team: Math.round(x.price) }),
  handling: x => ({ load: x.item, basis: x.spec || x.unit, sub: Math.round(x.price) }),
  transport: x => ({ dest: x.item, ton: x.spec, haul1: x.vendor, haul1_price: Math.round(x.price) }),
  as: x => ({ item: x.item, type: x.spec, price: Math.round(x.price) }),
};

/** 견적 등록 화면의 참조 상자. 화면을 다시 그려도 고른 분류·검색은 그대로. 원가 권한이 없거나 아직 표(135)가 없으면 아무것도 안 그림 */
export async function vendorRef() {
  if (!can('quote.cost')) return null;
  let lines;
  try { lines = (await api('/vendor-quotes/lines')).items; } catch { return null; }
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
        out.innerHTML = list.length ? compareTable(list, { use }) : '<div class="empty">조건에 맞는 협력사 단가가 없습니다.</div>';
      };
      box.querySelector('[data-cat]').onchange = e => { s.cat = e.target.value; table(); };
      box.querySelector('[data-q]').oninput = e => { s.q = e.target.value.trim(); table(); };
      out.onclick = e => { const b = e.target.closest('[data-use]'); if (b) try { onUse(use(lines.find(x => x.id === Number(b.dataset.use)))); } catch (err) { fail(err); } };
      table();
    },
  };
}
