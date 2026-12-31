// 고정비의 한 행이 협력사 견적의 어느 단가와 맞는지 정함 (12-31 사용자). 화면 없이 계산만, tests/fixed-quotes.test.mjs 로 시험
const flat = s => String(s ?? '').replace(/\s+/g, '').toLowerCase();
/** 직원이 고른 견적을 기억하는 이름. 센터는 넣지 않음(같은 품목이면 센터가 달라도 견적은 하나), 자유롭게 적는 메모도 넣지 않음 */
export const lineKey = l => [l.category, l.item].map(x => flat(x).replace(/\|/g, '/')).join('|');

/** 이름이 같아도 S/N 이 있으면 대마다 다른 견적을 기억할 수 있음 */
export const unitKey = l => flat(l.serial) ? `${lineKey(l)}|#${flat(l.serial).replace(/\|/g, '/')}` : '';
/** 고른 견적을 기억할 이름들. 같은 이름인데 단가가 다른 줄이 있으면 단가가 같은 줄끼리만 S/N 으로, 아니면 이름 하나로. S/N 이 없어 나눌 수 없으면 null */
export function linkKeys(l, rows) {
  const same = rows.filter(x => lineKey(x) === lineKey(l)), won = x => price(x);
  if (same.every(x => won(x) === won(l))) return [lineKey(l), ...same.map(unitKey).filter(k => k)];
  const mine = same.filter(x => won(x) === won(l)).map(unitKey);
  return mine.every(k => k) ? mine : null;
}

const NOISE = new Set(['임대', '임대료', '렌탈', '렌탈료', '대여', '월']);
/** "전동 1.5톤 리치" 와 품목 "전동리치"가 아닌 "리치 전동" + 규격 "1.5t" 를 같게: 낱말의 순서와 톤 표기는 보지 않음 */
export function words(text, category = '') {
  const cat = flat(category);
  return [...new Set(String(text ?? '').toLowerCase().replace(/(\d+(?:\.\d+)?)\s*(?:톤|ton|t)(?![a-z])/g, ' $1톤 ').split(/[\s,·/()[\]_+-]+/).filter(w => w && !NOISE.has(w) && w !== cat))];
}
const cat = s => flat(s).replace(/임대|렌탈/g, '').replace(/파렛트|팔레트|팔렛트/g, '파레트');
export const sameCategory = (a, b) => { const x = cat(a), y = cat(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };

/** 견적 줄들을 같은 협력사·품목(ref)끼리 묶고, 그 달에 맞는 견적 하나를 고름: 그 달 말까지 받은 것 가운데 가장 최근, 없으면 그 뒤 가장 이른 것 */
export function groupQuotes(items, ym) {
  const by = new Map();
  for (const x of items) by.has(x.ref) ? by.get(x.ref).push(x) : by.set(x.ref, [x]);
  return [...by.values()].map(list => {
    const past = list.filter(x => x.quote_date <= `${ym}-31`), pool = past.length ? past : list;
    const date = pool.reduce((a, x) => past.length ? (x.quote_date > a ? x.quote_date : a) : (x.quote_date < a ? x.quote_date : a), pool[0].quote_date);
    const quote = pool.find(x => x.quote_date === date).quote_id, rows = pool.filter(x => x.quote_id === quote);
    // 단가 카테고리(구내용·수송용 등)는 규격 뒤에 붙여 이름·검색·비슷한 정도에 함께 쓰임
    return { ...rows[0], base: rows[0].spec, spec: [rows[0].spec, rows[0].price_kind].filter(Boolean).join(' · '), rows, expired: !!rows[0].valid_until && rows[0].valid_until < `${ym}-01`, later: !past.length };
  });
}

const price = l => { const n = Number(String(l.price ?? '').replace(/,/g, '')); return String(l.price ?? '').trim() === '' || Number.isNaN(n) ? null : l.tax === 'in' ? Math.round(n / 1.1) : n; };
/** 얼마나 비슷한지. 고르는 창의 순서에만 씀 */
export function score(l, g) {
  const a = words(l.item, l.category), b = words(`${g.item} ${g.spec ?? ''}`, g.category), hit = a.filter(w => b.includes(w)).length;
  return (g.mine ? 100 : 0) + (sameCategory(l.category, g.category) ? 50 : 0) + (a.length ? hit / Math.max(a.length, b.length) * 40 : 0);
}
/** 조건에 "1.8톤 동일" 이라고 적힌 견적: 톤수를 그 값으로 바꾼 이름들 */
const twins = g => [...new Set(g.rows.flatMap(x => [...String(x.note ?? '').matchAll(/(\d+(?:\.\d+)?)\s*(?:톤|t)\s*(?:과|와)?\s*(?:동일|같음)/gi)].map(m => Number(m[1]))))].map(n => words(`${g.item} ${g.spec ?? ''}`, g.category).map(w => /^\d+(\.\d+)?톤$/.test(w) ? `${n}톤` : w).sort().join('|'));
/** 저절로 맞출 것: 이 업체의 견적 가운데 구분·낱말이 같은 것이 꼭 하나일 때만. 정산서에는 단위 칸이 없어(메모, 12-31) 단위는 보지 않음 */
function auto(l, groups) {
  const a = words(l.item, l.category).sort().join('|'), memo = flat([l.unit, l.note].filter(Boolean).join(' '));
  // 카테고리가 있는 견적은 정산서의 품목명이나 메모·비고에 그 카테고리가 적혀 있을 때만. 규격은 안 적혀 있어도 됨
  const names = g => (g.price_kind ? [[g.item, g.base, g.price_kind], [g.item, g.price_kind], ...(memo.includes(flat(g.price_kind)) ? [[g.item, g.base], [g.item]] : [])] : [[g.item, g.spec]]).map(t => words(t.filter(Boolean).join(' '), g.category).sort().join('|'));
  const list = groups.filter(g => g.mine && sameCategory(l.category, g.category) && names(g).includes(a));
  const now = price(l), fits = g => g.rows.some(x => x.price === now);
  // "2.0톤 동일" 처럼 조건에 같은 값이라고 적힌 톤수도, 단가가 꼭 맞는 것이 하나면 맞춤
  if (a && now != null && !(list.length === 1 && fits(list[0]))) {
    const same = groups.filter(g => g.mine && sameCategory(l.category, g.category) && fits(g) && twins(g).includes(a));
    if (same.length === 1) return same[0];
  }
  // 이름은 맞아도 단가가 다르고, 단가가 꼭 맞는 다른 견적이 있으면 직원이 고름
  if (list.length === 1 && now != null && !fits(list[0]) && groups.some(g => g.mine && sameCategory(l.category, g.category) && fits(g))) return null;
  return a && list.length === 1 ? list[0] : null;
}
/**
 * @returns {{state: 'match'|'off'|'pick'|'none', quote?, price?, diff?, picked?: boolean}} diff = 정산서 단가 − 견적 단가 (모두 부가세 별도), 단가를 안 적었으면 null.
 * 한 견적에 조건이 다른 단가가 여럿이면 정산서와 같은 것, 없으면 가장 낮은 것
 */
export function compare(l, groups, links) {
  const ref = links[unitKey(l)] ?? links[lineKey(l)];
  if (ref === '') return { state: 'off' };
  const linked = ref && groups.find(g => g.ref === ref), g = linked || auto(l, groups);
  if (!g) return { state: groups.some(x => x.mine || sameCategory(l.category, x.category)) ? 'pick' : 'none' };
  const now = price(l), best = g.rows.find(x => x.price === now) || g.rows.reduce((a, x) => x.price < a.price ? x : a);
  return { state: 'match', quote: g, price: best.price, diff: now == null ? null : Math.round((now - best.price) * 100) / 100, picked: !!linked };
}

const firm = s => flat(s).replace(/\(주\)|㈜|주식회사/g, '');
/** 이름이 이어지는 업체: "KPP_지게차" 와 "KPP". 저절로 맞추지는 않고 견적 품목 목록에만 보여 줌 */
export function sameFirm(a, b) {
  const [x, y] = [firm(a), firm(b)].sort((p, q) => p.length - q.length);
  return x.length >= 2 && y.startsWith(x);
}
/**
 * 이 창에서 견줄 견적만 남김 (12-31 사용자: 파레트 창에 지게차 견적이 같이 나옴). 이 거래처의 견적이 있으면 그것만(구분이 맞는 것 먼저),
 * 없으면 같은 구분의 견적만. 직원이 이미 맞춘 견적(refs)은 늘 남김
 */
export function scopeQuotes(groups, categories, refs = []) {
  const kind = g => categories.some(c => sameCategory(c, g.category)), own = groups.filter(g => g.own), kept = own.some(kind) ? own.filter(kind) : own.length ? own : groups.filter(kind);
  return groups.filter(g => kept.includes(g) || refs.includes(g.ref)).map(g => ({ ...g, mine: kept.includes(g) && g.mine }));
}
/** 창 위쪽에 늘어놓을 견적 품목: 이 업체 것과 이미 맞춘 것. 하나도 없으면 이름이 이어지는 업체, 그것도 없으면 같은 구분의 다른 협력사 */
export function quoteList(groups, name, category, usedRefs = []) {
  const used = new Set(usedRefs), order = l => [...l].sort((a, z) => used.has(z.ref) - used.has(a.ref) || sameCategory(z.category, category) - sameCategory(a.category, category));
  for (const [from, list] of [['mine', groups.filter(g => g.mine)], ['near', groups.filter(g => sameFirm(name, g.vendor))], ['kind', groups.filter(g => sameCategory(g.category, category))]]) {
    if (list.length) return { from, list: order(new Set([...list, ...groups.filter(g => used.has(g.ref))])) };
  }
  return { from: 'none', list: groups.filter(g => used.has(g.ref)) };
}
