// 파레트 출고 내역: 일자별 상차지 → 하차지와 유형별 수량, 줄마다 청구할 고객사 (12-31 사용자). 화면 없이 계산만, tests/fixed-moves.test.mjs 로 시험
export const OWN = '-'; // 당사 부담으로 정함. 빈 값은 아직 안 고름
const flat = s => String(s ?? '').replace(/\s+/g, '');
/** 이름 비교용: 띄어쓰기·(주)·대소문자 무시 (서버 Calc::plain 과 같게) */
export const plain = s => String(s ?? '').toLowerCase().replace(/\(주\)|㈜|주식회사|\s+/g, '');
export const keyOf = r => `${flat(r.to)}|${flat(r.note)}`.slice(0, 191);
/** 비고별 고객사 설정을 기억하는 이름 (12-31 사용자). 하차지와 상관없이 같은 비고면 하나 */
export const noteKey = note => `*|${flat(note)}`.slice(0, 191);
export const EACH = '?'; // 비고 하나에 여러 고객사: 줄마다 고르거나 나눔
const same = r => [r.kind, r.day, flat(r.from), flat(r.to), flat(r.note)].join('|');
/** 저장된 줄과 같은지 볼 때 쓰는 열쇠: 줄·수량·고객사 */
export const rowKey = r => `${same(r)}|${Object.entries(r.qty).map(x => x.join(':')).sort().join(',')}|${r.customer || ''}`;
/** 저장해 둔 줄들 → (줄) => 고객사를 골랐지만 아직 저장하지 않았는지 */
export function drafts(saved) { const keys = new Set(saved.map(rowKey)); return r => !!r.customer && !keys.has(rowKey(r)); }
export const total = r => Object.values(r.qty).reduce((a, v) => a + (v || 0), 0);

/** parseMoves 결과 → 그 달의 줄. 날짜·상차지·하차지·비고가 같으면 한 줄, 유형은 칸으로 */
export function groupMoves(moves, ym) {
  const by = new Map();
  for (const r of moves.rows) {
    if (!r.date.startsWith(`${ym}-`)) continue;
    const row = { kind: moves.type === 'out' ? 'out' : r.kind, day: Number(r.date.slice(8)), from: r.from || '', fromCode: r.fromCode || '', to: r.to || '', toCode: r.toCode || '', note: r.note || '', qty: {}, customer: '' }, k = same(row);
    if (!by.has(k)) by.set(k, row);
    const q = by.get(k).qty;
    q[r.type] = r.qty == null ? q[r.type] ?? null : (q[r.type] || 0) + r.qty;
  }
  return sortRows([...by.values()]);
}
const KIND = { in: 0, ret: 1, out: 2 };
export const sortRows = rows => rows.map((r, i) => [r, i]).sort(([a, i], [b, j]) => a.day - b.day || KIND[a.kind] - KIND[b.kind] || a.to.localeCompare(b.to, 'ko') || a.note.localeCompare(b.note, 'ko') || i - j).map(x => x[0]);

/** 비고에 적힌 이름을 고객사와 맞춤 → {pick: 처음 값, hints: 추천}. 두 곳이 적혔으면 고르지 않고 추천만 */
export function readNote(note, customers) {
  const parts = [...new Set(String(note || '').replace(/\(주\)|㈜/g, '').split(/[()[\]&,/+·]/).map(plain).filter(p => p.length > 1))], hints = [];
  let pick = '';
  const names = customers.map(c => ({ name: c.name, keys: [c.name, ...(c.also || [])].map(plain).filter(k => k.length > 1) }));
  for (const p of parts) {
    const exact = names.filter(c => c.keys.includes(p)), near = exact.length ? exact : names.filter(c => c.keys.some(k => k.includes(p) || p.includes(k)));
    near.slice(0, 3).forEach(c => { if (!hints.includes(c.name)) hints.push(c.name); });
    if (parts.length === 1 && exact.length === 1) pick = exact[0].name;
  }
  return { pick, hints };
}
/** 안 고른 줄의 처음 값. 비고가 있으면 비고별 설정 → 전에 고른 것 → 비고 이름, 비고가 없으면 같은 하차지에서 전에 고른 것 */
export function prefill(rows, memory, customers) {
  for (const r of rows) if (r.kind === 'out' && !r.customer) {
    const set = (r.note && memory[noteKey(r.note)]) || memory[keyOf(r)] || readNote(r.note, customers).pick;
    r.customer = set === EACH ? '' : set;
  }
  return rows;
}
/** 비고 이름마다: {note, rows, qty, to: [하차지], customers: [고른 고객사, 안 고른 줄은 '']} */
export function noteList(rows) {
  const by = new Map();
  for (const r of rows) if (r.kind === 'out' && r.note) {
    const k = noteKey(r.note), x = by.get(k) || by.set(k, { key: k, note: r.note, rows: 0, qty: 0, to: [], customers: [] }).get(k);
    x.rows++; x.qty += total(r);
    if (!x.to.includes(r.to)) x.to.push(r.to);
    if (!x.customers.includes(r.customer)) x.customers.push(r.customer);
  }
  return [...by.values()].sort((a, b) => a.note.localeCompare(b.note, 'ko'));
}
/** 파일을 다시 읽어도 골라 둔 고객사와 나눈 줄은 수량이 같으면 그대로 */
export function mergeMoves(old, fresh, kinds) {
  const by = new Map();
  old.forEach(r => by.set(same(r), [...(by.get(same(r)) || []), r]));
  return sortRows([...old.filter(r => !kinds.includes(r.kind)), ...fresh.flatMap(r => {
    const was = by.get(same(r)) || [], sum = addUp(was), eq = Object.keys({ ...sum, ...r.qty }).every(t => (sum[t] || 0) === (r.qty[t] || 0));
    if (was.length && eq) return was.map(x => ({ ...x, fromCode: r.fromCode || x.fromCode || '', toCode: r.toCode || x.toCode || '' }));
    return [{ ...r, customer: was.length && was.every(x => x.customer === was[0].customer) ? was[0].customer : '' }];
  })]);
}
export function addUp(rows) { const q = {}; for (const r of rows) for (const [t, n] of Object.entries(r.qty)) q[t] = (q[t] || 0) + (n || 0); return q; }
/** 한 줄에서 take {유형: 수량} 만큼을 다른 고객사 줄로 떼어 냄. 되면 [남은 줄, 새 줄], 안 되면 null */
export function splitRow(row, take, customer) {
  const q = Object.entries(row.qty), n = q.map(([t]) => Number(take[t]) || 0);
  if (n.some((v, i) => !Number.isInteger(v) || v < 0 || v > (q[i][1] || 0)) || !n.some(Boolean) || n.every((v, i) => v === (q[i][1] || 0))) return null;
  const only = f => Object.fromEntries(q.map(([t, v], i) => [t, f(v, i)]).filter(x => x[1]));
  return [{ ...row, qty: only((v, i) => v - n[i]) }, { ...row, qty: only((v, i) => n[i]), customer }];
}
/** 날짜마다 표의 합계와 정산서: {일: {out, in, ret, stmt: {out, in, ret}|null, ok}} */
export function dayTotals(rows, days) {
  const out = {};
  for (const r of rows) { const d = out[r.day] ||= { out: 0, in: 0, ret: 0 }; d[r.kind] += total(r); }
  for (const d of Object.keys(days || {})) if (days[d].out || days[d].in || days[d].ret) out[d] ||= { out: 0, in: 0, ret: 0 };
  for (const [d, x] of Object.entries(out)) { x.stmt = days ? days[d] || { out: 0, in: 0, ret: 0 } : null; x.ok = !x.stmt || x.out === x.stmt.out; }
  return out;
}
/** 입고 파일에 수량이 없을 때: 그날 그 종류가 한 줄·한 유형이면 정산서 수량으로 (보기용 사본) */
export function fillQty(rows, days) {
  return rows.map(r => {
    const ts = Object.keys(r.qty), n = days?.[r.day]?.[r.kind];
    return r.kind !== 'out' && ts.length === 1 && r.qty[ts[0]] == null && n && rows.filter(x => x.kind === r.kind && x.day === r.day).length === 1 ? { ...r, qty: { [ts[0]]: n } } : r;
  });
}
/** 상차지 → 하차지 짝마다 한 달 합계 (12-31 사용자): {kind, from, to, qty: {유형: 수량}, total, days: [일], notes: [비고], customers: [고른 고객사, 안 고른 것은 ''], fee: 출고비|null(단가 모름), raws: {from, to: [파일에 적힌 이름]}, draft: 저장 전 고객사가 있음}
 *  find = placeBook 의 결과. 등록 센터로 이어진 곳은 센터가 같으면 파일의 이름이 달라도 한 짝 */
export function pairs(rows, rates = {}, { find = () => null, isDraft = () => false } = {}) {
  const by = new Map();
  for (const r of rows) {
    const a = find(r.fromCode, r.from), b = find(r.toCode, r.to), k = [r.kind, a ? `#${a.id}` : flat(r.from), b ? `#${b.id}` : flat(r.to)].join('|'), x = by.get(k) || by.set(k, { kind: r.kind, from: a?.name ?? r.from, to: b?.name ?? r.to, list: [] }).get(k);
    x.list.push(r);
  }
  const uniq = l => [...new Set(l)];
  return [...by.values()].map(({ list, ...x }) => {
    const qty = addUp(list), ts = Object.keys(qty).filter(t => qty[t]);
    return { ...x, qty, total: total({ qty }), days: uniq(list.map(r => r.day)).sort((a, b) => a - b), notes: uniq(list.map(r => r.note).filter(Boolean)), customers: uniq(list.map(r => r.customer)), raws: { from: uniq(list.map(r => r.from)), to: uniq(list.map(r => r.to)) }, draft: list.some(isDraft),
      fee: x.kind !== 'out' || ts.some(t => rates[t] == null) ? null : ts.reduce((a, t) => a + qty[t] * rates[t], 0) };
  }).sort((a, b) => (a.kind !== 'out') - (b.kind !== 'out') || b.total - a.total || a.to.localeCompare(b.to, 'ko'));
}
/** 견적에서 찾은 전표비 [{customer, types: [유형]|[], price, from}] 가운데 이 고객사·유형의 것 */
export const quoted = (list, customer, type) => { const mine = list.filter(x => plain(x.customer) === plain(customer)); return mine.find(x => x.types.includes(type)) || mine.find(x => !x.types.length) || null; };
/**
 * 고객사별 청구. 단가는 적어 둔 것, 없으면 견적의 전표비
 * @returns {{ customers: {name, lines: {type, qty, price|null, quote|null, amount}[], qty, amount}[], out, own, blank, won, missing }}
 */
export function bill(rows, prices, quotes) {
  const by = new Map(), outs = rows.filter(r => r.kind === 'out'), sum = f => outs.filter(f).reduce((a, r) => a + total(r), 0);
  for (const r of outs) if (r.customer && r.customer !== OWN) by.set(r.customer, [...(by.get(r.customer) || []), r]);
  const customers = [...by].sort((a, b) => a[0].localeCompare(b[0], 'ko')).map(([name, list]) => {
    const lines = Object.entries(addUp(list)).filter(x => x[1]).sort((a, b) => a[0].localeCompare(b[0])).map(([type, qty]) => { const quote = quoted(quotes, name, type), price = prices[name]?.[type] ?? quote?.price ?? null; return { type, qty, price, quote, amount: price == null ? 0 : qty * price }; });
    return { name, lines, qty: lines.reduce((a, l) => a + l.qty, 0), amount: lines.reduce((a, l) => a + l.amount, 0) };
  });
  return { customers, out: sum(() => true), own: sum(r => r.customer === OWN), blank: sum(r => !r.customer), won: customers.reduce((a, c) => a + c.amount, 0), missing: customers.flatMap(c => c.lines).filter(l => l.price == null).length };
}
