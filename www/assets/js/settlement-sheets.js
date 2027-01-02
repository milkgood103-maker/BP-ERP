// 정산서 출력: 문서 자료를 사용자 엑셀 양식(settlement-form.js)에 채움. 같은 시트로 화면·인쇄·PDF(HTML)와 엑셀 파일을 만들어 모양이 어긋나지 않게 함
// 시트 = { sheet, widths, heights, merges, cells: [줄][열] = { v, s, fx(엑셀 수식) }, landscape, head(쪽마다 되풀이할 윗줄 수), pages? }
import { esc } from './core.js';
import { colName } from './xlsx.js';
import { FORMS, STYLES } from './settlement-form.js';

const ref = a => { const m = /^([A-Z]+)(\d+)$/.exec(a); let c = 0; for (const ch of m[1]) c = c * 26 + ch.charCodeAt(0) - 64; return [Number(m[2]), c]; };
const range = m => { const [a, b = a] = m.split(':').map(ref); return [...a, ...b]; };

function start(name, sheet = name) {
  const f = FORMS[name], cells = [];
  for (const [r, list] of Object.entries(f.rows)) for (const [c, s, v] of list) (cells[r] ||= [])[c] = { v: v ?? '', s: STYLES[s] };
  return { sheet, widths: f.widths, heights: [0, ...f.heights], merges: [...f.merges], cells, landscape: false };
}
const put = (sh, a, v, style) => { const [r, c] = ref(a), row = sh.cells[r] ||= [], x = row[c] || { s: {} }; row[c] = { v: v ?? '', s: style ? { ...x.s, ...style } : x.s }; };
/** 엑셀에서 수식이 되는 칸 (12-22 사용자: 합계는 모두 함수로). 값 v 는 화면·PDF 와, 엑셀을 처음 열 때 보임 */
const calc = (sh, a, fx, v, style) => { put(sh, a, v, style); const [r, c] = ref(a); sh.cells[r][c].fx = fx; };
/** 부가세를 더한 금액. 엑셀 ROUND 처럼 음수도 0에서 먼 쪽으로 반올림 */
export const withVat = v => Math.sign(v) * Math.round(Math.abs(v) * 11 / 10);

/** 거래명세서. rows = [구분, 공급가액, 합계, 비고] 7줄. linked = 같은 파일에 정산서 시트가 있으면 금액을 그 시트에서 가져옴 (양식과 같음) */
export function billSheet({ from, to, ym, supply, vat, total, rows, linked }) {
  const sh = start('거래명세서');
  put(sh, 'B5', from.name, { fit: 1 });
  for (const [a, k] of [['F5', 'name'], ['H5', 'ceo_name'], ['F6', 'address'], ['H6', 'biz_no'], ['F7', 'biz_type'], ['H7', 'biz_item']]) put(sh, a, from[k]);
  calc(sh, 'C9', '$F$27', supply); calc(sh, 'C10', 'ROUND($C$9*0.1,0)', vat); calc(sh, 'C11', '$C$9+$C$10', total);
  const [y, m] = ym.split('-').map(Number);
  put(sh, 'F9', to); put(sh, 'F10', `${ym}-01`, { date: 1 }); put(sh, 'F11', `${y}-${m}-1 ~ ${y}-${m}-${new Date(y, m, 0).getDate()}`, { fit: 1 }); // 작성일은 늘 정산월 1일부터 말일까지 (2027-01-02 사용자)
  rows.forEach(([label, v, sum, note], i) => {
    const r = 16 + i, others = rows.map((_, k) => `G${16 + k}`).filter((_, k) => k !== i).join('+');
    put(sh, `B${r}`, label); put(sh, `E${r}`, 1); put(sh, `H${r}`, note, { fit: 1 });
    if (linked) calc(sh, `F${r}`, i === 6 ? '정산서!$P$14+정산서!$P$15' : `정산서!$P$${8 + i}`, v); else put(sh, `F${r}`, v);
    calc(sh, `G${r}`, sum === withVat(v) ? `ROUND($F${r}*1.1,0)` : `$C$11-(${others})`, sum); // 1원 차이를 맞춘 줄은 합계에서 나머지 줄을 뺌
  });
  for (const [c, v] of [['E', rows.length], ['F', supply], ['G', total]]) calc(sh, `${c}27`, `SUM(${c}16:${c}26)`, v);
  return sh;
}

/** 정산서 양식에서 구분마다 [내역 첫 줄, 내역 끝 줄, 그 아래 고정 줄(소계 등)] */
const LEFT = [['install', 8, 12, [13, 14, 15]], ['parcel', 16, 19, [20]], ['return', 21, 25, [26]]];
const RIGHT = [['transport', 8, 8, [9]], ['storage', 10, 10, [11]], ['handling', 12, 15, [16]], ['etc', 17, 23, [24]], ['labor', 25, 25, [26]]];

/** 정산서 비고 칸(여섯 줄, 줄마다 반각 56자쯤)에 맞춰 정산비고의 긴 줄을 나눔. 여섯 줄을 넘으면 한 줄에 더 담고, 그만큼 글자가 작아짐 */
export function wrapMemo(memo, room = 6) {
  if (!memo) return [];
  const size = t => [...t].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2000 ? 2 : 1), 0);
  const wrap = (t, max) => {
    const out = [''];
    for (const word of t.split(/(?<= )/)) {
      if (out.at(-1) && size((out.at(-1) + word).trimEnd()) > max) out.push('');
      for (const ch of word) { if (size(out.at(-1) + ch) > max && ch !== ' ') out.push(''); out[out.length - 1] += ch; }
    }
    return out.map(x => x.trimEnd());
  };
  const lines = memo.split('\n');
  for (let max = 56; ; max += 4) { const out = lines.flatMap(t => wrap(t, max)); if (out.length <= Math.max(room, lines.length)) return out; }
}

export function settleSheet({ customer, from, ym, groups, cod, supply, vat, total, notes }) {
  const sh = start('정산서'), src = sh.cells, form = src.map(r => r && [...r]);
  const g = k => groups.find(x => x.key === k);
  put(sh, 'C4', customer, { fit: 1 }); put(sh, 'I4', `${ym}-01`, { date: 1 }); put(sh, 'O4', from, { fit: 1 });
  /** 한쪽 표의 줄 [양식 줄, 내역 이름, 금액]. 양식에 없는 내역은 그 구분의 끝에 줄을 더함 */
  const side = defs => defs.map(([key, a, b, tail]) => {
    const { items } = g(key), size = b - a + 1;
    const list = items.map((it, i) => ({ from: i < size ? a + i : b, name: it.name, amounts: it.amounts, more: i >= size }));
    const subs = [0, 1, 2].map(i => list.reduce((n, x) => n + x.amounts[i], 0));
    return { key, list, tail: tail.map((from, i) => ({ from, amounts: key === 'install' ? [subs, cod.map(v => -v || 0), subs.map((v, k) => v - cod[k])][i] : subs })) };
  });
  const L = side(LEFT), R = side(RIGHT), len = x => x.reduce((n, p) => n + p.list.length + p.tail.length, 0), rows = Math.max(len(L), len(R)), add = rows - 19;
  const end = {}; // 구분 → 합계 줄
  const place = (parts, col) => {
    const three = (line, f) => { for (let c = col + 2; c < col + 5; c++) line[c].fx = f(colName(c - 1)); }; // 청구금액 세 칸
    /** 청구금액 1·2·3열 = 세부 시트 1·2·3. 양식의 2·3열에는 가운데 맞춤인 칸이 있어 금액이 있으면 오른쪽으로 */
    const fill = (line, amounts) => [0, 1, 2].forEach(i => { const x = line[col + 2 + i]; x.v = amounts ? amounts[i] : ''; if (x.v && x.s.h) x.s = { ...x.s, h: undefined }; });
    for (let k = len(parts); k < rows; k++) { const p = parts.at(-1); p.list.push({ from: p.list.at(-1).from, name: '', more: true }); }
    let r = 8;
    for (const x of parts.flatMap(p => [...p.list, ...p.tail.map((t, i) => ({ ...t, part: p, i }))])) {
      const line = sh.cells[r] = r in sh.cells && col > 2 ? sh.cells[r] : [...(sh.cells[r] || [])];
      for (let c = col; c < col + 5; c++) line[c] = { ...form[x.from][c] };
      if (x.more) { line[col].v = ''; for (let c = col; c < col + 5; c++) line[c].s = { ...line[c].s, bd: (line[c].s.bd || '----').replace(/^(..)./, '$1-') }; }
      if (x.name !== undefined) line[col + 1].v = x.name;
      fill(line, x.amounts);
      if (x.part) {
        const { key, list } = x.part, a = r - x.i - list.length, b = r - x.i - 1;
        if (key !== 'install' || x.i === 0) three(line, c => `SUM(${c}${a}:${c}${b})`);
        else if (x.i === 2) three(line, c => `${c}${r - 2}+${c}${r - 1}`); // 소계 + 착불비(음수)
        end[key] = r;
      }
      r++;
    }
    const line = sh.cells[r] = r === 27 || col > 2 ? sh.cells[r] : [];
    for (let c = col; c < col + 5; c++) line[c] = { ...form[27][c] };
    fill(line, [0, 1, 2].map(i => parts.reduce((n, p) => n + p.tail.at(-1).amounts[i], 0)));
    three(line, c => parts.map(p => `${c}${end[p.key]}`).join('+'));
  };
  const right = form.map(r => r && r.slice(14)); // 요약·비고(N~P)는 제자리에 둠
  if (add) {
    for (let r = 28; r <= 27 + add; r++) sh.cells[r] = [];
    sh.heights.splice(27, 0, ...Array(add).fill(20.1));
    sh.merges = sh.merges.map(m => /^(B|H)27:/.test(m) ? m.replace(/27/g, String(27 + add)) : m);
  }
  place(L, 2); place(R, 8);
  for (let r = 8; r <= 27; r++) (right[r] || []).forEach((x, i) => { sh.cells[r][14 + i] = x; });
  ['install', 'parcel', 'return', 'transport', 'storage', 'handling', 'etc', 'labor'].forEach((k, i) => { put(sh, `O${8 + i}`, g(k).label); const [a, b] = LEFT.some(x => x[0] === k) ? 'DF' : 'JL'; calc(sh, `P${8 + i}`, `SUM(${a}${end[k]}:${b}${end[k]})`, g(k).total); });
  const neg = v => v < 0 ? { c: 'FF0000' } : undefined; // 양식의 조건부 서식
  for (const [a, v, fx] of [['P16', supply, 'SUM(P8:P15)'], ['P17', supply, '$P$16'], ['P18', vat, 'ROUND($P$17*0.1,0)'], ['P19', total, 'SUM(P17:P18)']]) calc(sh, a, fx, v, neg(v));
  notes.forEach((n, i) => { const r = 22 + Math.min(i, 5); put(sh, `N${r}`, i > 5 ? `${sh.cells[r][14].v} / ${n}` : n, { fit: 1, sz: 10 }); });
  sh.landscape = true;
  return sh;
}

const PLUS = (x, k) => x.items?.[k] ?? 0;
const one = x => x.qty ?? 1;
const load = x => [x.kind, x.size].filter(Boolean).join(' ');
/** 카테고리 → [양식, 첫 자료 줄, 칸, 합계 칸]. ERP 에 저장하지 않는 칸(전화번호·메모 등)은 비워 둠 */
const REG = x => x.reg_date || x.date; // 양식의 등록일. 따로 지정한 등록일이 없으면 일자
const DETAIL = {
  install: ['설치비', 5, { C: 'reg_date', D: 'date', E: 'recipient', H: 'address', K: 'order_no2', L: 'order_no', M: 'order_type', N: 'status', O: x => x.item || x.type, P: 'cod', Q: 'extra_names', R: 'extra', S: 'region', T: one, U: x => x.manual ? '' : x.rate ?? 1, V: 'unit', W: 'amount' }, 'PRTVW'],
  parcel: ['택배비', 5, { B: REG, C: 'recipient', E: 'address', F: 'carrier', G: 'order_no', H: 'item', I: one, J: 'size', K: 'extra', L: 'pay', M: x => x.manual ? '' : x.rate ?? 1, N: x => x.amount - (x.extra || 0) - PLUS(x, '작업비') - PLUS(x, '합포장비'), O: x => PLUS(x, '작업비'), P: x => PLUS(x, '합포장비'), Q: 'amount' }, 'IKNOPQ'],
  return: ['반품비', 5, { B: REG, C: 'recipient', E: 'address', F: 'carrier', G: 'order_no2', H: 'order_no', I: 'item', J: one, K: 'extra', L: 'pay', M: x => x.manual ? '' : x.rate ?? 1, O: x => x.amount - (x.extra || 0) - PLUS(x, '작업비') - PLUS(x, '합포장비'), P: x => PLUS(x, '작업비'), Q: x => PLUS(x, '합포장비'), R: 'amount' }, 'JKNOPQR'],
  transport: ['운송비', 5, { C: 'date', D: 'from', E: 'via', F: 'to', G: x => x.ton || x.item, H: x => x.amount - (x.extra || 0), I: 'extra_names', J: 'extra', K: 'amount' }, 'HJK'],
  storage: ['보관비', 5, { C: 'item_code', D: 'item', E: 'stock', G: 'per_plt', H: x => x.plt ?? (x.qty_unit === 'PLT' ? x.charge_qty : ''), I: x => !x.qty_unit || x.qty_unit === '평' ? x.charge_qty ?? x.qty : '', J: 'unit', K: 'amount' }, 'EFHIK'],
  handling: ['입출고비', 6, { C: REG, D: 'center', E: 'item', G: one, H: 'load', I: load, J: x => x.handling_order && !x.charge_qty ? '' : x.unit, K: x => x.amount - (x.extra || 0), M: x => x.extra_names || x.held, O: 'extra', P: 'extra', Q: 'amount' }, 'KLPQ'],
  labor: ['기타청구', 5, { C: REG, D: x => x.form || x.item, F: x => x.manual ? x.note : x.item, I: 'amount' }, 'I'],
};
/** 줄마다 합계금액 = 다른 칸으로 계산되는 식. 값이 식과 다르면(직접 적은 금액 등) 값 그대로 둠 */
const ROW_SUM = { install: ['W', 'T*U*V+R'], parcel: ['Q', 'K+N+O+P'], return: ['R', 'K+O+P+Q'], transport: ['K', 'H+J'], storage: ['K', 'I*J'], handling: ['Q', 'K+P'] };

const groupBy = (list, f) => { const by = new Map(); list.forEach(x => { const k = f(x); by.set(k, [...(by.get(k) || []), x]); }); return [...by]; };
/** 택배사의 번호 순서. 달마다 바뀌지 않게 정해 둠. 여기 없는 택배사는 그 뒤에 이름순 */
const COURIERS = [/한진/, /롯데/, /대한통운|cj/i, /로젠/, /경동/, /우체국|우편/];
const courierNo = n => { const i = COURIERS.findIndex(x => x.test(n)); return i < 0 ? COURIERS.length : i; };
/**
 * 세부 시트로 나눌 묶음 [{ rows, carrier, source }]. 택배비·반품비는 택배사마다 (12-24 사용자: 한진·롯데면 택배비1·택배비2), 그 안에서 원자료의 시트마다.
 * 택배사를 모르는 줄은 그 뒤에, 직접 추가한 항목은 마지막 묶음에 넣음. carrier 는 택배사가 둘 이상일 때만
 */
export function splitParts(key, list) {
  const named = ['parcel', 'return'].includes(key) ? x => x.carrier || '' : () => '', auto = list.filter(x => !x.manual), added = list.filter(x => x.manual);
  const many = new Set(auto.map(named).filter(Boolean)).size > 1;
  const parts = groupBy(auto, x => JSON.stringify([many ? named(x) : '', x.sheet ? `${x.settlement}|${x.sheet}` : ''])).map(([, rows]) => ({ rows, carrier: many ? named(rows[0]) : '', source: rows[0].sheet || '' }));
  if (many) parts.sort((a, b) => !a.carrier - !b.carrier || courierNo(a.carrier) - courierNo(b.carrier) || a.carrier.localeCompare(b.carrier, 'ko'));
  if (!parts.length) return [{ rows: added, carrier: '', source: '' }];
  parts.at(-1).rows = [...parts.at(-1).rows, ...added];
  return parts;
}
/**
 * 카테고리의 세부 시트 [{ name, rows, source }]. 원자료의 시트가 여러 장이면 설치비1, 설치비2 로 나눔 (12-24 사용자). 한 장이면 번호 없음.
 * 재고가 여러 센터면 보관비는 센터마다 한 장. 직접 추가한 항목은 마지막 장에 넣음.
 * 원래 시트 이름과 센터(source)는 협력사 이름이 들어 있을 수 있어 화면에만 보이고 문서에는 넣지 않음
 */
const times = (v, u) => { const n = (Number(v) || 0) / u; return n === Math.round(n) ? n : Number(v) === u || !Number(v) && !u ? 1 : 0; };
function sheetsOf(key, label, list) {
  if (key === 'handling' && list.some(x => x.handling_plt)) return [{ name: label, rows: list, source: '' }]; // 파레트로 청구하는 입출고비는 사용자 양식처럼 입고와 출고를 한 장에
  const parts = splitParts(key, list);
  const centers = key === 'storage' && new Set(list.map(x => x.center || '')).size > 1;
  // 일별 파레트로 정산한 보관비는 양식이 다르고, 단가 칸이 시트에 하나라 단가마다 따로 (2027-01-02 사용자)
  const daily = key === 'storage' && list.some(x => x.daily), units = [...new Set(list.filter(x => x.daily).map(x => Number(x.unit) || 0))].sort((a, b) => a - b);
  const kind = x => x.daily ? `d${units.find(u => times(x.unit, u))}` : ''; // 두 배 단가(2단 적재 불가)는 양식처럼 같은 시트에서 식 뒤에 2를 곱함
  const sheets = (daily ? parts.flatMap(p => groupBy(p.rows, kind).map(([, rows]) => ({ ...p, rows }))) : parts).flatMap(({ rows, carrier, source }) => (centers ? groupBy(rows, x => x.center || '') : [['', rows]])
    .map(([c, some]) => ({ rows: some, source: [parts.length > 1 && !(carrier && !source) ? source || '시트 이름 없음' : '', centers ? c || '센터 없음' : ''].filter(Boolean).join(' · ') })));
  return sheets.map((x, i) => ({ name: sheets.length > 1 ? `${label}${i + 1}` : label, ...x }));
}
/** 카테고리 세부 정산서. more = 입출고비 시트에 더 넣을 주문 정보 칸 [[열쇠, 머리글], …] (2027-01-02 사용자). 고르지 않으면 양식 그대로 */
export const detailSheets = (key, label, list, more = []) => sheetsOf(key, label, list).map(p => {
  const sh = key === 'etc' ? etcSheet(p.name, p.rows) : key === 'handling' && p.rows.some(x => x.handling_plt) ? moveSheet(p.name, p.rows) : p.rows[0]?.daily ? dailySheet(p.name, p.rows) : detail(key, p.name, p.rows);
  if (key === 'handling') for (const [k, head] of more) addColumn(sh, 6, p.rows, ['품목코드', '품목명'], head, x => x.more?.[k], { address: 34, phone: 14, msg: 20, memo: 20, order_no: 16, order_no2: 16 }[k] || 11, /date$/.test(k));
  return Object.assign(sh, { source: p.source });
});

/** 정산서의 청구금액은 세 칸 */
const COLS = 3;
const colOf = i => Math.min(i, COLS - 1);
/** 금액 하나를 세 칸으로. 원 단위로 반올림한 차이는 가장 큰 칸에서 맞추므로 세 칸을 더하면 늘 total */
function spread(total, parts, pick) {
  const v = Array(COLS).fill(0);
  parts.forEach((p, i) => { v[colOf(i)] += p.rows.reduce((a, x) => a + pick(x), 0); });
  const out = v.map(x => Math.round(x) || 0);
  out[out.reduce((b, x, i) => Math.abs(x) > Math.abs(out[b]) ? i : b, 0)] += total - out.reduce((a, x) => a + x, 0);
  return out;
}
/**
 * 정산서의 내역은 양식대로 두고, 세부 시트가 여러 장이면 1·2·3번 시트의 금액을 청구금액 1·2·3열에 넣음 (12-26 사용자, 모든 구분).
 * 한 장이면 1열만. 문서에는 양식에 없는 표시를 더하지 않음 (12-26 사용자). 네 장 이상이면 3열에 세 번째부터 모두 더함
 * @return {{ items: { name, amounts }[], cod: number[] }} cod = 착불비 공급가
 */
export function splitColumns(key, items, list, cod = 0) {
  const parts = sheetsOf(key, '', list);
  return { items: items.map(it => ({ name: it.name, amounts: spread(it.amount, parts, x => x.items?.[it.name] || 0) })), cod: spread(cod, parts, x => (x.cod || 0) / 1.1) };
}
function detail(key, sheet, list) {
  const [name, first, cols, sums] = DETAIL[key], sh = start(name, sheet), base = sh.cells[first], get = (x, f) => typeof f === 'function' ? f(x) : x[f];
  sh.cells[4].forEach((c, i) => { if (c) sh.cells[4][i] = { ...c, s: { ...c.s, bd: (c.s.bd || '----').replace(/^(..)-/, '$1t') } }; }); // 양식의 4행 머리글에는 위쪽 테두리가 없는 칸이 있음 (12-26 사용자)
  const no = name === '택배비' || name === '반품비' ? 1 : 2, total = {}, col = k => ref(`${k}1`)[1], [to, terms] = ROW_SUM[key] || [];
  list.forEach((x, i) => {
    const row = sh.cells[first + i] = base.map(c => c && { v: '', s: { ...c.s, fit: 1 } });
    row[no].v = i + 1;
    for (const [k, f] of Object.entries(cols)) {
      const c = col(k);
      let v = get(x, f);
      if (v == null || v === '') continue;
      if (sums.includes(k)) v = Number(v); // 글자로 두면 엑셀 SUM 이 빼놓음
      row[c].v = v;
      if (['date', 'reg_date', REG].includes(f)) row[c].s.date = 1;
      if (typeof v === 'number' && !row[c].s.f) row[c].s.f = '#,##0'; // 기타청구(도급비)의 금액은 양식에 형식이 없음
      if (sums.includes(k)) total[k] = (total[k] || 0) + v;
    }
    if (to) {
      const r = first + i, v = row[col(to)].v, got = terms.split('+').reduce((n, t) => n + t.split('*').reduce((m, k) => m * (Number(row[col(k)].v) || 0), 1), 0), fx = terms.replace(/[A-Z]/g, k => k + r);
      if (v !== '' && got === v) row[col(to)].fx = fx;
      else if (v !== '' && Math.sign(got) * Math.round(Math.abs(got)) === v) row[col(to)].fx = `ROUND(${fx},0)`;
    }
    sh.heights[first + i] = 20.1;
  });
  for (const k of sums) calc(sh, `${k}2`, `SUM(${k}${first}:${k}${first + Math.max(list.length, 1) - 1})`, total[k] || 0, { fit: 1 });
  Object.assign(sh, { landscape: true, head: first - 1 });
  return key !== 'storage' && list.some(x => x.item_code) ? codeColumn(sh, first, list) : sh; // 보관비는 양식에 품목코드 칸이 있음
}
/** 품목명 앞에 품목코드 칸을 끼움 (2027-01-02 사용자) */
const codeColumn = (sh, first, list) => addColumn(sh, first, list, ['품목명'], '품목코드', x => x.item_code, 12);
/** 머리글이 before 가운데 하나인 첫 칸 앞에 칸을 끼움. 뒤 칸을 가리키는 합친 칸과 수식도 한 칸씩 밈 */
function addColumn(sh, first, list, before, head, value, width, date = false) {
  const at = sh.cells.slice(0, first).flatMap(r => r ? [r.findIndex(c => before.includes(c?.v))] : []).find(c => c > 0);
  if (!at) return sh;
  const move = t => t.replace(/([A-Z]+)(?=\$?\d)/g, a => { const c = ref(`${a}1`)[1]; return c >= at ? colName(c) : a; }); // colName 은 0부터라 한 칸 뒤 이름이 됨
  sh.widths = [...sh.widths.slice(0, at - 1), width, ...sh.widths.slice(at - 1)];
  sh.merges = sh.merges.map(m => { const [r1, c1, r2, c2] = range(m), n = c => colName(c - 1); return `${n(c1 >= at ? c1 + 1 : c1)}${r1}:${n(c2 >= at ? c2 + 1 : c2)}${r2}`; });
  sh.cells.forEach((row, r) => {
    if (!row) return;
    row.forEach(c => { if (c?.fx) c.fx = move(c.fx); });
    const was = row[at], x = r >= first ? list[r - first] && value(list[r - first]) : before.includes(was?.v) ? head : '';
    if (row.length > at) row.splice(at, 0, was && { v: x || '', s: { ...was.s, ...(date && r >= first ? { f: 'yyyy/mm/dd;@', date: 1 } : {}) } });
  });
  return sh;
}

const NUM = '_-* #,##0_-;\\-* #,##0_-;_-* \\-_-;_-@_-', FILL = { gray: 'D0CECE', yellow: 'FFF2CC', green: 'E2EFDA', light: 'F2F2F2' };
/** 글꼴 9, 가운데 맞춤, 얇은 테두리인 칸 (아래 두 양식이 같음) */
const box = (v, bg, f = NUM, more) => ({ v: v ?? '', s: { sz: 9, bd: 'tttt', h: 'center', f, fit: 1, ...(bg ? { bg: FILL[bg] } : {}), ...more } });

/** 기타정산 (2027-01-02 사용자가 준 양식의 "기타정산" 시트). 오른쪽은 항목별 합계. 양식에 없는 내역은 그 아래에 줄을 더해 왼쪽 합계와 늘 같게 함 */
const ETC = ['패널티', '관리비', '사고처리', '비품구매', '제품변제', '장비임대료', '인력지원비', '기타', '이월금액'];
function etcSheet(sheet, list) {
  const sh = { sheet, widths: [9, 10.63, 10.63, 12.25, 15, 10.63, 20.63, 20.63, 10.63, 1.62, 10.63, 10.63], heights: [0, 5.1, 20.1, 5.1, 20.1], merges: [], cells: [], landscape: true, head: 4 };
  const names = [...new Set([...ETC, ...list.map(x => x.form || x.item || '기타')])], last = 4 + Math.max(list.length, names.length, 22), end = 4 + names.length;
  sh.cells[1] = []; sh.cells[3] = [];
  sh.cells[2] = Object.assign([], { 8: box('합계', 'yellow'), 9: box('', 'yellow'), 11: box('합계', 'yellow'), 12: box('', 'yellow') });
  sh.cells[4] = [, ...['순번', '등록일', '항목', '고객명', '품목명', '수량', '특이사항', '비고', '청구금액'].map(t => box(t, 'green', '')), , box('항목', 'gray', ''), box('청구금액', 'gray', '')];
  for (let r = 5; r <= last; r++) {
    const x = list[r - 5], k = names[r - 5], form = x && (x.form || x.item || '기타');
    // 파일로 올린 줄은 내용이 항목 이름과 다르면 품목명에 적음
    sh.cells[r] = [, ...(x ? [r - 4, x.manual ? x.date : REG(x), form, x.recipient, x.manual || x.entry ? x.goods : x.item !== form ? x.item : '', x.qty, x.remark, x.manual || x.entry ? x.note : '', Number(x.amount)] : Array(9).fill('')).map((v, i) => box(v, '', [5, 8].includes(i) ? i === 8 ? NUM : '#,##0' : '', i === 1 ? { f: 'yyyy/mm/dd;@', date: 1 } : {}))];
    if (k) {
      sh.cells[r][11] = box(k, '', ''); sh.cells[r][12] = box('', '');
      calc(sh, `L${r}`, `SUMIF($C$5:$C$${last},$K${r},$I$5:$I$${last})`, list.reduce((n, y) => n + ((y.form || y.item || '기타') === k ? Number(y.amount) : 0), 0));
    }
    sh.heights[r] = 20.1;
  }
  const total = list.reduce((n, x) => n + Number(x.amount), 0);
  calc(sh, 'I2', `SUM($I$5:$I$${last})`, total); calc(sh, 'L2', `SUM($L$5:$L$${end})`, total);
  return sh;
}

/**
 * 파레트로 청구하는 입출고비 (2027-01-02 사용자가 준 양식의 "입출고비" 시트): 단가1 = 입출고비(PLT수량 × 단가), 단가2 = 밀크런 등의 작업비.
 * 정산 단가와 수량으로 계산되는 금액은 식으로, 오출고 0원이나 직접 적은 금액은 값 그대로 둠
 */
const MOVE = ['입출고비', '컨테이너', '수작업비', '작업비'];
function moveSheet(sheet, list) {
  const sh = { sheet, widths: [6.5, 10.63, 14, 30, 13, 7, 14, 7, 9, 9, 10.63, 10.63, 10.63, 12, 10.63, 13, 10.63, 12, 13, 1.62, 10.63, 13], heights: [0, 5.1, 20.1, 5.1, 20.1, 20.1], merges: ['A4:J4', 'K4:N4', 'O4:R4', 'S4:S5', 'U4:U5', 'V4:V5'], cells: [], landscape: true, head: 5 };
  const fee = x => (x.form || '입출고비') === '입출고비' ? x.fee || '입출고비' : x.form, fees = [...new Set(list.map(fee))].filter(n => /^(입고|출고|입출고)비$/.test(n)).sort((a, b) => '입출'.indexOf(a[0]) - '입출'.indexOf(b[0]) || b.length - a.length);
  const names = [...new Set([...(fees.length ? fees : ['입출고비']), ...MOVE.slice(1), ...list.map(fee)])], last = 5 + Math.max(list.length, names.length + 1, 22), sum = f => list.reduce((n, x) => n + (Number(f(x)) || 0), 0);
  const name = t => String(t || '').split(' · ').at(-1), work = x => x.works?.length ? PLUS(x, '작업비') : 0, main = x => Number(x.amount) - work(x);
  sh.cells[1] = []; sh.cells[3] = [];
  sh.cells[2] = Object.assign([], Object.fromEntries([1, 9, 10, 14, 18, 19].map(c => [c, box(c === 1 ? '합계' : '', 'yellow')])));
  const heads = { 1: '기본사항', 11: '정산 단가1', 15: '정산 단가2', 19: '총 청구금액', 21: '항목', 22: '금액' }, cols = ['순번', '일자', '센터명', '품목명', '내역', '구분', '비고', '단위', '수량', 'PLT수량', '구분', '항목', '청구단가', '청구합계', '구분', '항목', '청구단가', '청구합계'];
  sh.cells[4] = []; sh.cells[5] = [];
  for (let c = 1; c <= 22; c++) if (c !== 20) { // 합친 칸은 끝 칸에도 테두리가 있어야 함
    const bg = c < 11 || c > 20 ? 'gray' : 'green';
    sh.cells[4][c] = box(heads[c], bg, ''); sh.cells[5][c] = box(cols[c - 1], bg, '');
  }
  for (let r = 6; r <= last; r++) {
    const x = list[r - 6], line = sh.cells[r] = [], set = (c, v) => { line[c].v = v ?? ''; };
    for (let c = 1; c <= 19; c++) line[c] = box('', '', c > 8 && ![11, 12, 15, 16].includes(c) ? NUM : '', c === 2 ? { f: 'yyyy/mm/dd;@', date: 1 } : {});
    sh.heights[r] = 20.1;
    if (x) {
      const w = x.works || [], unit2 = w.length && w.every(y => y.qty === w[0].qty && y.unit != null) ? w.reduce((a, y) => a + y.unit, 0) : null;
      const plt = x.handling_plt ? x.charge_qty : x.plt, n = x.qty ?? (x.manual ? 1 : plt);
      const money = (to, at, unit, from, v) => { if (unit != null && unit !== '' && Math.abs(Number(line[from === 'J' ? 10 : 9].v) * unit - v) < .01) calc(sh, `${to}${r}`, `${from}${r}*${at}${r}`, v); else put(sh, `${to}${r}`, v); };
      [r - 5, x.manual ? x.date : REG(x), x.center, x.item, x.type, x.way || x.kind, x.note, x.ea, n].forEach((v, i) => set(i + 1, v));
      if (plt != null && Number(x.per_plt) > 0 && Math.ceil(Math.round(n / x.per_plt * 1e6) / 1e6) === plt) calc(sh, `J${r}`, `ROUNDUP(I${r}/${Number(x.per_plt)},0)`, plt); else set(10, plt);
      set(11, fee(x)); set(12, x.manual ? '' : name(x.grade)); set(13, x.unit);
      money('N', 'M', x.unit, x.handling_plt ? 'J' : 'I', main(x));
      if (w.length) {
        set(15, '작업비'); set(16, w.map(y => name(y.label)).join(', ')); set(17, unit2);
        money('R', 'Q', unit2, w[0].qty === plt ? 'J' : 'I', work(x));
      }
      calc(sh, `S${r}`, `N${r}+R${r}`, Number(x.amount));
    }
    const k = names[r - 6];
    if (k || r === 6 + names.length) {
      line[21] = box(k || '청구합계', k ? '' : 'yellow', ''); line[22] = box('', k ? '' : 'yellow');
      if (k) calc(sh, `V${r}`, `SUMIF($K$6:$K$${last},$U${r},$N$6:$N$${last})${k === '작업비' ? `+SUM($R$6:$R$${last})` : ''}`, sum(x => (fee(x) === k ? main(x) : 0) + (k === '작업비' ? work(x) : 0)));
      else calc(sh, `V${r}`, `SUM(V6:V${r - 1})`, sum(x => x.amount));
    }
  }
  const total = (c, v) => calc(sh, `${c}2`, `SUM(${c}6:${c}${last})`, v), down = c => sh.cells.slice(6).reduce((n, l) => n + (Number(l[c].v) || 0), 0);
  total('I', down(9)); total('J', down(10)); total('N', sum(main)); total('R', sum(work)); total('S', sum(x => x.amount));
  return sh;
}

/**
 * 일별 파레트 보관비 (2027-01-02 사용자가 준 양식의 "보관비" 시트): 품목마다 전일재고·입고·출고·당일재고·PLT수량·청구합계 여섯 칸이 옆으로 이어짐.
 * PLT수량 = 당일재고 ÷ 적재량(올림), 청구합계 = PLT수량 × (PLT임대료 + 보관료). 배수가 있는 품목은 엑셀처럼 식 뒤에 곱함
 */
const LEAD = 3, BLOCK = 7, PER_PAGE = 3;
function dailySheet(sheet, list) {
  const sh = { sheet, widths: [9.75, 9.63, .87], heights: [0, 20.1, 20.1, 5.1, 20.1, 5.1, 20.1, ...Array(31).fill(20.1)], merges: [], cells: Array.from({ length: 38 }, () => []), landscape: true, lead: LEAD, block: BLOCK, perPage: PER_PAGE };
  const unit = Math.min(...list.map(x => Number(x.unit) || 0)), ym = list[0].daily[0][0].slice(0, 7), days = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0).getDate(), at = (r, c, x) => { sh.cells[r][c] = x; }, D = { f: 'm/d/yyyy', date: 1 };
  at(1, 1, box('PLT임대료', 'gray')); at(1, 2, box('')); at(2, 1, box('보관료', 'gray')); at(2, 2, box(unit)); at(4, 1, box('청구합계', 'gray')); at(4, 2, box('')); at(6, 1, box('일자', 'light')); at(6, 2, box('청구합계', 'light'));
  const sum = Array(32).fill(0), heads = [], fixed = [];
  list.forEach((x, i) => {
    const c = LEAD + 1 + i * BLOCK, L = k => colName(c + k - 1), per = Number(x.per_plt) || 0, factor = (Number(x.factor) || 1) * (times(x.unit, unit) || 1), tail = factor === 1 ? '' : `*${factor}`, by = new Map(x.daily.map(d => [d[0], d]));
    sh.widths.push(8.63, 12.5, 8.63, 8.63, 8.63, 9.25, .87); // 둘째 칸은 품목코드가 보이게 양식보다 넓음
    [['순번', i + 1], ['품목코드', x.item_code || ''], ['품목명', x.item || ''], , , ['적재량/1P당', per || '']].forEach((t, k) => { at(1, c + k, box(t[0], 'yellow')); at(2, c + k, box(t[1])); });
    for (const k of [3, 4]) { at(1, c + k, box('', 'yellow')); at(2, c + k, box('')); }
    sh.merges.push(`${L(2)}1:${L(4)}1`, `${L(2)}2:${L(4)}2`, `${L(4)}4:${L(5)}4`);
    ['합계', '', '', '청구합계', '', ''].forEach((t, k) => at(4, c + k, box(t, 'gray')));
    ['전일재고', '입고', '출고', '당일재고', 'PLT수량', '청구합계'].forEach((t, k) => at(6, c + k, box(t, 'light')));
    let total = 0, was = null;
    for (let d = 1; d <= 31; d++) {
      const r = 6 + d, v = by.get(`${ym}-${String(d).padStart(2, '0')}`);
      for (let k = 0; k < 6; k++) at(r, c + k, box(''));
      if (!v) { was = null; continue; }
      const [, open, inn, out, close] = v, plt = close > 0 && per ? Math.ceil(Math.round(close / per * 1e6) / 1e6) : 0, won = plt * unit * factor;
      const set = (k, n, fx) => fx ? calc(sh, `${L(k)}${r}`, fx, n) : put(sh, `${L(k)}${r}`, n);
      set(0, open, was === open ? `${L(3)}${r - 1}` : ''); // 파일의 재고가 이어지지 않는 날은 적힌 값 그대로
      set(1, inn); set(2, out);
      set(3, close, Math.abs(open + inn - out - close) < 1e-6 ? `${L(0)}${r}+${L(1)}${r}-${L(2)}${r}` : '');
      set(4, plt, per ? `IF(${L(3)}${r}>0,ROUNDUP(${L(3)}${r}/$${L(5)}$2,0),0)` : '');
      set(5, won, `${L(4)}${r}*($B$1+$B$2)${tail}`);
      total += won; sum[d] += won; was = close;
    }
    calc(sh, `${L(1)}4`, `SUM(${L(1)}7:${L(1)}37)`, x.daily.reduce((n, d) => n + d[2], 0)); calc(sh, `${L(2)}4`, `SUM(${L(2)}7:${L(2)}37)`, x.daily.reduce((n, d) => n + d[3], 0));
    heads.push(`${L(4)}4`); fixed.push(Math.abs(total - x.amount) >= 1);
    if (fixed.at(-1)) put(sh, `${L(4)}4`, Number(x.amount)); else calc(sh, `${L(4)}4`, `SUM(${L(5)}7:${L(5)}37)`, total); // 금액을 직접 정한 품목은 그 금액
  });
  sh.widths.pop();
  for (let d = 1; d <= 31; d++) {
    at(6 + d, 1, box(d <= days ? `${ym}-${String(d).padStart(2, '0')}` : '', '', '', D)); at(6 + d, 2, box(''));
    if (d <= days) calc(sh, `B${6 + d}`, list.map((_, i) => `${colName(LEAD + i * BLOCK + 5)}${6 + d}`).join('+'), sum[d]);
  }
  calc(sh, 'B4', fixed.some(Boolean) ? heads.join('+') : 'SUM($B$7:$B$37)', list.reduce((n, x) => n + Number(x.amount), 0));
  return sh;
}
/** 옆으로 긴 시트를 쪽마다 앞의 세 칸(일자·청구합계)과 품목 몇 개로 나눔 */
function slices(sh) {
  const n = Math.ceil((sh.widths.length + 1 - sh.lead) / sh.block), out = [];
  for (let i = 0; i < n; i += sh.perPage) {
    const from = sh.lead + i * sh.block, to = Math.min(sh.widths.length, from + sh.perPage * sh.block - 1);
    const shift = m => { const [r1, c1, r2, c2] = range(m); return c1 > from && c2 <= to ? [`${colName(c1 - from + sh.lead - 1)}${r1}:${colName(c2 - from + sh.lead - 1)}${r2}`] : []; };
    out.push({ ...sh, widths: [...sh.widths.slice(0, sh.lead), ...sh.widths.slice(from, to)], merges: sh.merges.flatMap(shift), cells: sh.cells.map(r => r && [, ...Array.from({ length: sh.lead }, (_, k) => r[k + 1]), ...Array.from({ length: to - from }, (_, k) => r[from + k + 1])]) });
  }
  return out;
}

/** 재고확인증 (12-22 사용자). 확인일자는 정산월 말일, 확인자는 공급자. 양식처럼 표는 적어도 15줄 */
export function stockSheet({ from, ym, items, stamp }) {
  const sh = start('재고확인증'), base = sh.cells[14], n = Math.max(items.length, 15), [y, m] = ym.split('-').map(Number);
  put(sh, 'E4', `${ym}-${new Date(y, m, 0).getDate()}`, { date: 1 });
  put(sh, 'E8', [from.name, '대표이사', from.ceo_name].filter(Boolean).join(' '));
  for (let i = 0; i < n; i++) {
    const r = 14 + i, x = items[i];
    sh.cells[r] = base.map(c => c && { ...c }); sh.heights[r] = 18.95;
    if (!x) continue;
    put(sh, `C${r}`, i + 1); put(sh, `D${r}`, x.code, { fit: 1 }); put(sh, `E${r}`, x.name, { fit: 1 }); put(sh, `F${r}`, x.qty);
  }
  calc(sh, 'F11', `SUM($F$14:$F$${13 + n})`, items.reduce((a, x) => a + x.qty, 0));
  if (n > 30) sh.head = 13;
  if (stamp) { // (인) 자리에 겹침. 자리·크기·투명도는 사용자 양식과 같음 (F6 에서 25·20px, 95×89px, 70%)
    const by = Math.min(95 / stamp.w, 89 / stamp.h), w = Math.round(stamp.w * by), h = Math.round(stamp.h * by);
    sh.stamp = { url: stamp.url, row: 6, col: 6, x: 25 + Math.round((95 - w) / 2), y: 20 + Math.round((89 - h) / 2), w, h };
  }
  return sh;
}

/* ---------- 화면·인쇄 ---------- */
const comma = (v, d = 0) => v.toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d });
/** 엑셀 표시 형식을 화면 글자로 (양식에 나오는 것만) @return [글자, 오른쪽 맞춤인지] */
function show({ v, s }) {
  const f = s.f || '';
  if (v === '' || v == null) return ['', false];
  if (s.date) { const [y, m, d] = String(v).split('-'); return [f.includes('년') ? `${y}년 ${Number(m)}월` : f === 'yyyymmdd' ? `${y}${m}${d}` : f.startsWith('yyyy/') ? `${y}/${m}/${d}` : f === 'm/d/yyyy' ? `${y}-${m}-${d}` : `${y}-${Number(m)}-${Number(d)}`, false]; }
  if (typeof v !== 'number') return [String(v), false];
  if (f === '0%') return [`${Math.round(v * 100)}%`, false];
  if (f.startsWith('#,###"')) return [`${v ? comma(v) : ''}${f.slice(6, -1)}`, false];
  if (f.startsWith('_')) return [v ? (f.startsWith('_(') && v < 0 ? `(${comma(-v)})` : comma(v, f.includes('0.0') ? 1 : 0)) : '-', true]; // 회계 형식은 가로 맞춤과 상관없이 오른쪽
  if (f.startsWith('#,##0;')) return [v ? comma(v) : '-', !s.h];
  if (f === '#,##0') return [comma(v), false];
  return [String(v), !s.h];
}
const px = w => Math.round(w * 7 + 5), line = { t: '1px solid #000', m: '2px solid #000', d: '3px double #000', b: '2px solid #4472C4', w: '1px solid #fff' };
const ruler = document.createElement('canvas').getContext('2d');
export const sheetWidth = sh => sh.widths.reduce((a, w) => a + px(w), 0);

/** 시트 한 쪽 → 표. rows = 자료 줄 [처음, 끝](없으면 전체) */
function table(sh, rows) {
  const last = sh.cells.length - 1, list = [];
  for (let r = 1; r <= last; r++) if (!rows || r <= sh.head || (r >= rows[0] && r <= rows[1])) list.push(r);
  const span = {}, hide = new Set();
  for (const m of sh.merges) { const [r1, c1, r2, c2] = range(m); for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) hide.add(`${r},${c}`); hide.delete(`${r1},${c1}`); span[`${r1},${c1}`] = [r2, c2]; }
  const body = list.map(r => `<tr style="height:${Math.round(sh.heights[r] * 4 / 3)}px">${sh.widths.map((w, i) => {
    const c = i + 1, id = `${r},${c}`;
    if (hide.has(id)) return '';
    const x = sh.cells[r]?.[c] || { v: '', s: {} }, s = x.s, [r2, c2] = span[id] || [r, c], [text, right] = show(x), css = [];
    const end = sh.cells[r2]?.[c2]?.s.bd || '----', bd = s.bd || '----'; // 합친 칸의 오른쪽·아래 선은 끝 칸에 있음
    [['left', bd[0]], ['right', end[1] !== '-' ? end[1] : bd[1]], ['top', bd[2]], ['bottom', end[3] !== '-' ? end[3] : bd[3]]].forEach(([k, b]) => { if (line[b]) css.push(`border-${k}:${line[b]}`); });
    if (s.bg && s.bg !== 'FFFFFF') css.push(`background:#${s.bg}`);
    if (text) {
      let size = s.sz * 4 / 3;
      const room = sh.widths.slice(c - 1, c2).reduce((a, y) => a + px(y), 0) - 8;
      ruler.font = `${s.b ? 700 : 400} ${size}px "Malgun Gothic", "맑은 고딕", sans-serif`;
      const wide = ruler.measureText(text).width;
      if (s.bd && wide > room) size = Math.max(5, size * room / wide); // 셀에 맞춤
      css.push(`font-size:${+size.toFixed(2)}px`, `text-align:${right ? 'right' : { center: 'center', right: 'right'}[s.h] || 'left'}`);
      if (s.b) css.push('font-weight:700');
      if (s.c) css.push(`color:#${s.c}`);
    }
    // 오른쪽 맞춤 글자는 넘치면 왼쪽으로, 균등 분할은 글자 사이를 벌림 (엑셀과 같음)
    const inner = s.h === 'distributed' ? `<div class="sf-d">${[...text].map(ch => `<span>${esc(ch)}</span>`).join('')}</div>` : s.h === 'right' && !s.bd && text ? `<div class="sf-d r"><span>${esc(text)}</span></div>` : esc(text);
    return `<td${r2 > r ? ` rowspan="${r2 - r + 1}"` : ''}${c2 > c ? ` colspan="${c2 - c + 1}"` : ''}${css.length ? ` style="${css.join(';')}"` : ''}>${inner}</td>`;
  }).join('')}</tr>`).join('');
  const st = (!rows || rows[0] === sh.head + 1) && sh.stamp; // 도장은 첫 쪽에만 (엑셀과 같음)
  const pic = st ? `<img class="sf-st" alt="도장" src="${esc(st.url)}" style="left:${sh.widths.slice(0, st.col - 1).reduce((a, w) => a + px(w), 0) + st.x}px;top:${sh.heights.slice(1, st.row).reduce((a, x) => a + Math.round(x * 4 / 3), 0) + st.y}px;width:${st.w}px;height:${st.h}px">` : '';
  return `${pic && '<div class="sf-in">'}<table class="sf-t" style="width:${sheetWidth(sh)}px"><colgroup>${sh.widths.map(w => `<col style="width:${px(w)}px">`).join('')}</colgroup><tbody>${body}</tbody></table>${pic && `${pic}</div>`}`;
}

/** A4 안쪽 크기(px, 여백 10mm) */
const paper = sh => sh.landscape ? [1047, 718] : [718, 1047];
/** 시트 → 쪽마다 { html, scale, landscape }. limit = 화면에 보일 쪽 수 */
export function pages(sh, limit = Infinity) {
  const [w, h] = paper(sh), high = (a, b) => { let n = 0; for (let r = a; r <= b; r++) n += Math.round((sh.heights[r] || 20.1) * 4 / 3); return n; }, last = sh.cells.length - 1;
  const fit = Math.min(1, w / sheetWidth(sh));
  if (sh.lead) { const all = slices(sh); return Object.assign(all.slice(0, limit).map(x => ({ html: table(x), scale: Math.min(w / sheetWidth(all[0]), h / high(1, last), 1), landscape: true })), { total: all.length }); }
  if (!sh.head) return [{ html: table(sh), scale: Math.min(fit, h / high(1, last)), landscape: sh.landscape }];
  const per = Math.max(5, Math.floor((h / fit - high(1, sh.head)) / 27)), out = [];
  for (let r = sh.head + 1; r <= last && out.length < limit; r += per) out.push({ html: table(sh, [r, Math.min(last, r + per - 1)]), scale: fit, landscape: sh.landscape });
  out.total = Math.ceil((last - sh.head) / per);
  return out;
}

/** 엑셀 파일용: 날짜는 엑셀 날짜 번호로 */
export function forExcel(sh) {
  const day = v => Math.round((Date.parse(`${v}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 864e5);
  const t = sh.stamp, images = t && { images: [{ ...t, data: Uint8Array.from(atob(t.url.split(',')[1]), c => c.charCodeAt(0)), ext: 'png', name: '도장', alpha: 70 }] };
  return { ...sh, ...images, ...(sh.lead ? { scale: 70, breaks: slices(sh).slice(1).map((_, i) => sh.lead + (i + 1) * sh.perPage * sh.block) } : {}), cells: sh.cells.map(r => r && r.map(c => c && (c.s.date && c.v ? { ...c, v: day(c.v) } : c))), titles: sh.head, name: sh.sheet, last: colName(sh.widths.length - 1) };
}
