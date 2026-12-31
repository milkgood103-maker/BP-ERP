// 협력사 견적의 단가 카테고리(구내용·수송용 등, 12-31 사용자)와 엑셀 표 읽기. 화면 없이 계산만, tests/price-table.test.mjs 로 시험
const text = s => String(s ?? '').replace(/\s+/g, ' ').trim();
const flat = s => text(s).replace(/\s/g, '').toLowerCase();
const unitOf = s => text(s).replace(/^원\s*\/?\s*/, '').replace(/^\/\s*/, '').replace(/\s*([/,])\s*/g, '$1');

/** "30 원/매,일" → {price: '30', unit: '매,일'}. 단가로 읽을 수 없으면 null */
export function parsePrice(s) {
  const m = text(s).match(/^[₩\\]?\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s*(원)?\s*(?:\/\s*(.+))?$/);
  return m && { price: m[1].replace(/,/g, '') + (m[2] || ''), unit: unitOf(m[4]) };
}
/** "구내용 (원/매,일)" → {name: '구내용', unit: '매,일'} */
export function parseHead(s) {
  const m = text(s).match(/^(.+?)\s*[(\[]\s*(원\s*\/[^)\]]+|\/[^)\]]+)[)\]]$/);
  return m ? { name: m[1], unit: unitOf(m[2]) } : { name: text(s), unit: '' };
}

const FIELDS = [['item', /^(품목|품명|품목명|제품명|유형|종류|모델|모델명|타입|명칭)$/], ['spec', /^(규격|사이즈|크기|사양|규격및사양)$/], ['unit', /^단위$/], ['note', /^(비고|조건|참고|적요|메모)$/], ['price', /(단가|금액|가격)$/], ['category', /^(분류|구분|항목)$/]];
const fieldOf = s => FIELDS.find(([, re]) => re.test(flat(s).replace(/[(\[].*$/, '')))?.[0];

/**
 * 머리글이 있는 표를 읽음. 아는 머리글(품목·규격·비고 등)이 아니면서 아래가 단가인 열은 단가 카테고리로, 단가가 아닌 열은 조건에 이어 적음.
 * @returns null(머리글이 없는 표) 또는 {kinds: [{name, unit}], rows: [{category?, item, spec, unit, price, note, prices: []}]}
 */
export function readTable(grid) {
  const lines = grid.map(l => l.map(text)).filter(l => l.some(Boolean)), head = lines[0] || [], body = lines.slice(1);
  if (!body.length || head.some(c => parsePrice(c))) return null;
  const cols = head.map((c, i) => ({ i, name: c, field: fieldOf(c) })).filter(c => c.name || body.some(l => l[c.i]));
  const has = f => cols.some(c => c.field === f);
  if (!has('item') && has('category')) cols.find(c => c.field === 'category').field = 'item'; // "구분"만 있는 표는 그것이 품목
  if (cols.filter(c => c.field === 'price').length > 1) cols.forEach(c => { if (c.field === 'price') c.field = undefined; }); // "구내용 단가"와 "수송용 단가"
  const seen = new Set();
  for (const c of cols) { if (c.field && seen.has(c.field)) c.field = undefined; if (c.field) seen.add(c.field); }
  for (const c of cols) if (!c.field) { const v = body.map(l => l[c.i]).filter(Boolean); c.kind = !!c.name && v.length > 0 && v.filter(parsePrice).length * 2 > v.length && !/수량|번호|^no\.?$|순번|합계/i.test(flat(c.name)); }
  if (![...seen].some(f => f === 'item' || f === 'spec') || (seen.size < 2 && !cols.some(c => c.kind))) return null;
  const kinds = [], at = (name, unit) => { let k = kinds.findIndex(x => x.name === name && x.unit === unit); if (k < 0) k = kinds.push({ name, unit }) - 1; return k; };
  const rows = body.map(l => {
    const r = { item: '', spec: '', unit: '', price: '', note: '', prices: [] }, more = [];
    for (const c of cols) {
      const v = l[c.i] || '';
      if (!v) continue;
      const p = (c.kind || c.field === 'price') && parsePrice(v), h = parseHead(c.name);
      if (c.kind && p) r.prices[at(h.name, p.unit || h.unit)] = p.price;
      else if (c.field === 'price' && p) { r.price = p.price; r.unit ||= p.unit || h.unit; }
      else if (c.field && c.field !== 'price') r[c.field] = c.field === 'note' ? v : c.field === 'unit' ? unitOf(v) : v;
      else more.push(c.name ? `${c.name}: ${v}` : v);
    }
    r.note = [r.note, ...more].filter(Boolean).join(', ');
    return r;
  });
  return { kinds, rows };
}

const same = (a, b, keys) => keys.every(k => text(a[k]) === text(b[k]));
/** 저장된 줄(단가 하나에 한 줄) → 화면의 표. 카테고리가 없는 견적은 그대로 */
export function toGrid(items) {
  if (!items.some(x => x.price_kind)) return { kinds: [], rows: items.map(({ price_kind, ...x }) => x) };
  const kinds = [], rows = [];
  for (const x of items) {
    let k = -1;
    if (x.price_kind || (x.price != null && x.price !== '')) {
      const kind = { name: x.price_kind || '', unit: x.unit || '' };
      k = kinds.findIndex(y => y.name === kind.name && y.unit === kind.unit);
      if (k < 0) k = kinds.push(kind) - 1;
    }
    const last = rows.at(-1);
    if (last && k >= 0 && last[`p${k}`] === undefined && same(last, x, ['category', 'item', 'spec', 'note'])) last[`p${k}`] = x.price;
    else rows.push({ category: x.category, item: x.item, spec: x.spec, note: x.note, ...(k >= 0 ? { [`p${k}`]: x.price } : {}) });
  }
  return { kinds, rows };
}
/** 화면의 표 → 저장할 줄. row 는 직원이 보는 행 번호(안내에 씀) */
export function toItems(kinds, rows) {
  if (!kinds.length) return rows.map((r, i) => ({ ...r, row: i + 1 }));
  return rows.flatMap((r, i) => {
    const base = { category: r.category, item: r.item, spec: r.spec, note: r.note, row: i + 1 };
    const list = kinds.map((k, n) => ({ ...base, price_kind: k.name, unit: k.unit, price: r[`p${n}`] })).filter(x => String(x.price ?? '') !== '');
    return list.length ? list : [{ ...base, unit: '', price: '' }];
  });
}
/** 카테고리를 처음 더함: 적어 둔 단가를 첫 카테고리로. 단위가 다르면 단위마다 하나씩이라 잃는 것이 없음 */
export function split(rows) {
  const kinds = [];
  const out = rows.map(({ unit, price, ...r }) => {
    if (String(price ?? '') === '' && !text(unit)) return r;
    let k = kinds.findIndex(x => x.unit === text(unit));
    if (k < 0) k = kinds.push({ name: '', unit: text(unit) }) - 1;
    return { ...r, [`p${k}`]: price };
  });
  if (!kinds.length) kinds.push({ name: '', unit: '' });
  return { kinds, rows: out };
}
/** 카테고리 하나를 뺌. 마지막 하나면 단가가 하나인 표로 되돌림(단가와 단위는 남김) */
export function dropKind(kinds, rows, n) {
  if (kinds.length === 1) return { kinds: [], rows: rows.map(({ p0, ...r }) => ({ ...r, unit: kinds[0].unit, price: p0 })) };
  return { kinds: kinds.filter((_, i) => i !== n), rows: rows.map(r => {
    const out = { category: r.category, item: r.item, spec: r.spec, note: r.note };
    kinds.forEach((_, i) => { if (i !== n && r[`p${i}`] !== undefined) out[`p${i > n ? i - 1 : i}`] = r[`p${i}`]; });
    return out;
  }) };
}
