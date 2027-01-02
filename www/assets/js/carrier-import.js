// 택배사·수송사 정산서 읽기: 시트·열을 짐작해 줄로 바꿈 (화면 요소를 쓰지 않는 계산만)
// 롯데·한진·경동택배, 유안로지스틱스·포워드엠·유진소닉 정산서의 머리글을 보고 만듦. 짐작이 틀리면 화면에서 고치고, 고친 지정은 업체마다 저장
import { cellDate, cellNum, cellText, courierByHeads, isReturn, payColumn, plain, squash } from './settle-import.js';

export const KINDS = { parcel: '택배', transport: '수송' };
export const SIDES = { buy: ['매입', '협력사 정산서 (매입)'], sell: ['매출', '고객사 정산서 (매출)'] };
/** [열쇠, 이름, 머리글 후보(앞이 먼저, 똑같은 이름만), 꼭 필요한지] */
export const FIELDS = {
  parcel: [
    ['ref_no', '운송장번호', ['운송장번호', '수탁번호', '송장번호', '운송장'], true], ['customer', '고객사', ['고객사명', '고객사', '거래처', '거래처명', '송하인명', '보낸분'], true],
    ['date', '집하일·발송일', ['집하일자', '집하일', '발송일', '발송일자', '접수일', '일자']], ['order_no', '주문번호', ['고객주문번호', '주문번호', '출하번호', '반품전운송장']],
    ['recipient', '받는 분', ['수하인명', '받는분', '수취인', '수령인']], ['address', '주소', ['수하인주소', '주소', '배송지']], ['item', '품목', ['상품명', '품명', '품목명', '화물명', '내품1']],
    ['size', '운임타입', ['운임타입', '타입']], ['cm', '세변합 (cm)', ['박스합계', '세변합', '세변합cm', '세변합(cm)', '삼변합']], ['qty', '수량', ['수량합계', '수량', '박스수량']], ['amount', '금액 (추가 운임 포함)', ['운임합계', '택배비합계', '운임료', '합계금액', '금액', '운임', '택배비'], true],
    ['extra', '금액에 더할 추가비', ['백변금']], ['fee', '그중 기타비용 (제주·도서 추가 운임)', ['기타운임계', '기타운임']], ['levy', '기타비용에서 뺄 사회적합의금', ['사회적합의금']], ['pay_term', '지불조건 (신용·착불)', ['지불조건', '운임지불조건', '지불방법', '지급조건', '결제조건', '결제구분', '운임구분', '신용구분', '선착불', '선착불구분']], ['note', '비고', ['비고', '메모']], // 특기사항·배송메시지는 현관 비밀번호가 들어 있을 수 있어 읽지 않음
  ],
  transport: [
    ['date', '상차일', ['상차일', '상차일자', '배차일', '배차일자', '운행일', '일자', '날짜'], true], ['customer', '고객사', ['고객사', '고객사명', '계약처', '거래처', '거래처명'], true],
    ['bill_raw', '청구처 (없으면 비워 둠)', ['청구처', '청구처명', '청구거래처', '청구업체']],
    ['dispatch_no', '배차번호 (없으면 비워 둠)', ['배차번호', '배차no', '배차no.', '배차관리번호']], ['from_place', '상차지', ['상차지', '상차지명', '출발지']], ['via_place', '경유지', ['경유지', '경유', '경유1', '경유지명']], ['to_place', '하차지', ['하차지', '하차지명', '도착지']],
    ['size', '톤수', ['톤급', '톤수', '차량단위', '차량톤수', '차종']], ['amount', '금액 (추가비 포함, 부가세 제외)', ['매출합계', '공급가액', '공급가', '청구합계', '합계금액', '합계', '운송비', '운반비', '운임', '금액'], true],
    ['extra', '그중 추가비', ['추가비합계', '추가비용', '추가비', '금액', '경유비']], ['reason', '추가비 사유', ['사유', '추가비항목', '추가비구분']], ['note', '비고', ['비고', '특이사항', '메모']],
  ],
};
const RETURN = /반품|회송|회수/;
const TOTAL = /^(총|누)?(합계|소계|총계|계)(금액)?$/;
const refOf = v => cellText(v).replace(/[^0-9A-Za-z]/g, '');
const isRef = v => /^\d{9,14}$/.test(refOf(v)) && !cellDate(v);

/** 머리글이 두 줄로 나뉜 표(추가 비용 → 금액·사유)는 아랫줄 이름을 먼저 씀 */
export function headsAt(rows, at) {
  const main = rows[at] || [], sub = rows[at + 1] || [];
  const filled = sub.filter(c => String(c).trim());
  const two = filled.length > 0 && filled.every(c => cellNum(c) == null && !cellDate(c)) && filled.length < main.length && sub.some((c, i) => String(c).trim() && !String(main[i] ?? '').trim());
  const heads = Array.from({ length: Math.max(main.length, two ? sub.length : 0) }, (_, i) => String((two && String(sub[i] ?? '').trim()) || main[i] || '').trim());
  return { heads, next: at + (two ? 2 : 1) };
}

export function guessCols(kind, heads) {
  const keys = heads.map(squash), cols = {}, used = new Set();
  for (const [key, , words] of FIELDS[kind]) for (const w of words) {
    const i = keys.findIndex((h, j) => h === squash(w) && !used.has(j));
    if (i >= 0) { cols[key] = i; used.add(i); break; }
  }
  return cols;
}

/** 앞 30줄 가운데 아는 머리글이 가장 많은 줄 */
export function setHeader(sheet, kind, at) {
  let best = at ?? 0, most = -1;
  if (at == null) sheet.rows.slice(0, 30).forEach((_, i) => {
    const n = Object.keys(guessCols(kind, headsAt(sheet.rows, i).heads)).length;
    if (n > most) { most = n; best = i; }
  });
  const { heads, next } = headsAt(sheet.rows, best);
  Object.assign(sheet, { header: best, heads, next, cols: guessCols(kind, heads) });
  if (kind === 'parcel') { const at = payColumn(sheet.rows.slice(next), sheet.cols.pay_term); if (at != null) sheet.cols.pay_term = at; }
  return Object.assign(sheet, { part: guessPart(sheet, kind) });
}

/* 택배비·반품비 나누기 (12-23 사용자: 한 시트에 섞여 있어 시트마다 정함)
   part = { mode: parcel 모두 택배비 | return 모두 반품비 | col 열 값으로 나눔, col, vals: 반품비로 볼 값, off: 반품으로 보이지만 뺀 값, set: 직접 정함 }
   직접 정한 것만 업체마다 저장. 짐작한 것은 달마다 파일을 보고 다시 짐작 */
export const PART_MODES = { parcel: '모두 택배비', return: '모두 반품비', col: '섞여 있음 (열 값으로 나누기)' };
/** 그 열에 적힌 값과 줄 수. 많은 것부터 */
export function partValues(sheet, col) {
  const n = new Map(), ref = sheet.cols.ref_no;
  for (const r of sheet.rows.slice(sheet.next)) if (ref == null || isRef(r[ref])) { const v = cellText(r[col]), k = squash(v); n.set(k, { key: k, label: n.get(k)?.label ?? v, cnt: (n.get(k)?.cnt || 0) + 1 }); }
  return [...n.values()].sort((a, b) => b.cnt - a.cnt);
}
/** 열을 고르면 반품·회송·회수라고 적힌 값을 반품비로 둠. 지난번에 정한 값(saved)이 있으면 그것에, 새로 생긴 반품 값만 더함 */
export function partByCol(sheet, col, saved = {}) {
  const off = saved.off || [];
  const found = partValues(sheet, col).map(v => v.key).filter(k => RETURN.test(k) && !off.includes(k));
  return { mode: 'col', col, vals: [...new Set([...(saved.vals || []), ...found])], off };
}
function guessPart(sheet, kind) {
  if (kind !== 'parcel') return { mode: 'parcel' };
  if (RETURN.test(sheet.name)) return { mode: 'return' };
  const work = sheet.heads.findIndex(h => squash(h) === '작업구분');
  if (work >= 0) return partByCol(sheet, work);
  // 한 칸에 "반품"이라고만 적힌 열. 머리글 없는 칸에 적는 업체도 있어 모든 열을 봄
  const hits = {};
  for (const r of sheet.rows.slice(sheet.next)) r.forEach((c, j) => { if (isReturn(c)) hits[j] = (hits[j] || 0) + 1; });
  const col = Object.entries(hits).sort((a, b) => b[1] - a[1])[0]?.[0];
  return col == null ? { mode: 'parcel' } : partByCol(sheet, Number(col));
}
const ready = (s, kind) => FIELDS[kind].every(f => !f[3] || s.cols[f[0]] != null);

/** 파일을 처음 열었을 때: 택배인지 수송인지와 읽을 시트를 짐작 */
export function guessBook(book) {
  const make = kind => {
    const sheets = book.map(s => setHeader({ ...s }, kind));
    for (const s of sheets) {
      s.use = !s.hidden && ready(s, kind);
      // 반품 시트에서 보낸 분은 돌려보낸 사람이라, 받는 쪽이 고객사 (한진)
      if (kind === 'parcel' && s.use && RETURN.test(s.name) && /^(송하인명|보낸분)$/.test(squash(s.heads[s.cols.customer]))) {
        const to = s.heads.findIndex(h => /^(수하인명|받는분)$/.test(squash(h)));
        if (to >= 0) [s.cols.customer, s.cols.recipient] = [to, s.cols.customer];
      }
    }
    return sheets;
  };
  const parcel = make('parcel'), transport = make('transport');
  const hits = list => Math.max(0, ...list.map(s => Object.keys(s.cols).length));
  const kind = parcel.some(s => s.use) ? 'parcel' : transport.some(s => s.use) || hits(transport) > hits(parcel) ? 'transport' : 'parcel';
  const sheets = kind === 'parcel' ? parcel : transport;
  // 고객사를 나누기 전 원본 시트가 고객사별로 나눈 시트와 겹치면 원본은 읽지 않음 (경동택배 "고객사 표기" 파일). 큰 시트부터 봄
  if (kind === 'parcel') {
    const refs = new Map(sheets.filter(s => s.use).map(s => [s, s.rows.slice(s.next).filter(r => isRef(r[s.cols.ref_no]))]));
    for (const [s, body] of [...refs].sort((a, b) => b[1].length - a[1].length)) {
      if (!body.length || new Set(body.map(r => String(r[s.cols.customer] ?? '').trim()).filter(Boolean)).size > 1) continue;
      const others = new Set([...refs].filter(([x]) => x !== s && x.use).flatMap(([x, list]) => list.map(r => refOf(r[x.cols.ref_no]))));
      if (body.filter(r => others.has(refOf(r[s.cols.ref_no]))).length >= body.length * 0.9) s.use = false;
    }
  }
  return { kind, sheets };
}

/** 업체 짐작: 택배사는 머리글 모양, 수송사는 파일 이름과 표 바깥 글자(받는 쪽 "수신" 줄은 빼고) */
export function guessCarrier(book, sheets, fileName, names) {
  const known = courierByHeads(sheets.flatMap(s => s.heads));
  if (known) return names.find(n => plain(n) === known) || known;
  const texts = [fileName, ...book.filter((_, i) => !sheets[i].use).flatMap(s => s.rows.slice(0, 60).filter(r => !r.some(c => /수\s*신/.test(c))).flat())].map(plain);
  return [...names].sort((a, b) => plain(b).length - plain(a).length).find(n => plain(n).length > 1 && texts.some(t => t.includes(plain(n)))) || '';
}
/** 고객사에 청구한 정산서인지: 수송 줄의 고객사가 모두 한 곳이고, 파일에서 다른 협력사 이름을 찾지 못했을 때 그 고객사. 아니면 '' */
export function guessSell(rows, kind, carrier) {
  const names = [...new Set(rows.map(r => r.customer || ''))];
  return kind === 'transport' && rows.length > 1 && names.length === 1 && names[0] && (!carrier || plain(carrier) === plain(names[0])) ? names[0] : '';
}
/** 택배사 정산서는 부가세가 든 금액 (롯데·한진). 경동은 부가세를 따로 적음 */
export const guessVat = sheets => sheets.some(s => s.use && s.heads.some(h => ['집하일자', 'isd번호'].includes(squash(h))));

/** 시트들 → { rows, bad, moved, stated }. bad 읽지 못한 것, moved 칸이 밀려 바로잡은 줄 수, stated 수송 표의 합계 줄 금액 */
export function extract(sheets, kind) {
  const rows = [], bad = [], back = [];
  let moved = 0, stated = null;
  for (const s of sheets.filter(x => x.use)) {
    const c = s.cols, boxes = s.heads.map((h, i) => [/^수량_(.+)타입$/.exec(squash(h))?.[1]?.toUpperCase(), i]).filter(x => x[0]);
    s.rows.slice(s.next).forEach((cells, i) => {
      const line = s.next + 1 + i;
      let get = k => c[k] == null ? '' : cellText(cells[c[k]]), shift = 0;
      if (cells.slice(0, 12).some(x => TOTAL.test(squash(x)))) {
        const n = cellNum(get('amount'));
        if (kind === 'transport' && n != null) stated = (stated || 0) + n;
        return;
      }
      if (kind === 'parcel') {
        if (!isRef(get('ref_no'))) {
          shift = [1, -1, 2, -2].find(d => isRef(cells[c.ref_no + d])) || 0;
          if (!shift) {
            if (cellNum(get('amount'))) bad.push(`${s.name} ${line}행 운송장번호가 없어 읽지 않음`);
            return;
          }
          // 운송장번호부터 뒤쪽 칸이 밀린 줄 (롯데 파일에 실제로 있음)
          moved++;
          get = k => c[k] == null ? '' : cellText(cells[c[k] >= c.ref_no ? c[k] + shift : c[k]]);
        }
      } else if (!get('date') && !get('from_place') && !get('to_place') && !get('customer')) {
        if (cellNum(get('amount'))) bad.push(`${s.name} ${line}행 일자·상하차지·고객사가 없어 읽지 않음`);
        return;
      }
      const p = s.part, r = { is_return: kind === 'parcel' && (p.mode === 'return' || (p.mode === 'col' && p.vals.includes(squash(cells[p.col + (p.col >= c.ref_no ? shift : 0)])))) ? 1 : 0 };
      for (const [k, label] of FIELDS[kind]) {
        const v = get(k);
        if (v === '') continue;
        if (k === 'date') { const d = cellDate(v); if (d) r.date = d; else bad.push(`${s.name} ${line}행 ${label}: ${v}`); }
        else if (['amount', 'extra', 'fee', 'levy', 'qty'].includes(k)) { const n = cellNum(v); if (n == null) bad.push(`${s.name} ${line}행 ${label}: ${v}`); else r[k] = n; }
        else if (k === 'cm') { const n = cellNum(v.replace(/(cm|㎝)$/i, '')); if (n > 0) r.cm = n; } // 못 읽어도 금액과 상관없어 알리지 않음
        else if (k === 'address') r.address = v.split(/\s+/).slice(0, 3).join(' '); // 상세 주소는 서버로 보내지 않음
        else if (v !== '0') r[k] = v; // 빈칸 대신 0 이 적힌 글자 칸
      }
      r.ref_no = r.ref_no && refOf(r.ref_no);
      r.amount ||= 0;
      if (kind === 'parcel') {
        const fee = r.fee == null ? 0 : r.fee - (r.levy || 0); // 금액에 이미 든 추가 운임. 롯데의 사회적합의금은 모든 줄에 있어 정산단가에 둠
        delete r.fee; delete r.levy;
        if (r.extra) r.amount += r.extra; // 백변금처럼 금액에 들어 있지 않은 것
        if (fee) r.extra = (r.extra || 0) + fee;
        if (!r.size && boxes.length) r.size = boxes.filter(([, j]) => cellNum(cells[j + (j >= c.ref_no ? shift : 0)])).map(x => x[0]).join('+');
        if (!r.size && r.cm) r.size = String(r.cm); // 타입 없이 세변합만 있는 파일
      } else {
        if (!r.amount && !r.from_place && !r.to_place) return;
      }
      if (!r.extra) delete r.extra;
      rows.push(r);
      if (r.is_return && /^(송하인명|보낸분)$/.test(squash(s.heads[c.customer]))) back.push(r);
    });
  }
  // 반품은 보낸 분이 돌려보낸 사람이라, 받는 분이 이 파일의 고객사이면 서로 바꿈
  const known = new Set(back.length ? rows.filter(r => !r.is_return).map(r => r.customer) : []);
  for (const r of back) if (!known.has(r.customer) && r.recipient && known.has(r.recipient)) [r.customer, r.recipient] = [r.recipient, r.customer];
  return { rows, bad, moved, stated };
}
/** 나눠 보낼 묶음 [[시작 번호, 줄들]]. 카페24는 요청 본문이 128KB(131,072바이트)를 넘으면 PHP에 닿기 전에 502로 막으므로 크기로 나눔. 서버는 한 번에 1,000줄까지 */
export function batches(rows, maxBytes = 90000, maxRows = 1000) {
  const out = [], size = r => new TextEncoder().encode(JSON.stringify(r)).length + 1;
  let from = 0, bytes = 0;
  rows.forEach((r, i) => {
    const n = size(r);
    if (i > from && (bytes + n > maxBytes || i - from >= maxRows)) { out.push([from, rows.slice(from, i)]); from = i; bytes = 0; }
    bytes += n;
  });
  if (rows.length) out.push([from, rows.slice(from)]);
  return out;
}
export const sumOf = rows => Math.round(rows.reduce((a, r) => a + r.amount, 0));
/** 가장 많은 달 */
export function guessMonth(rows) {
  const n = {};
  for (const r of rows) if (r.date) n[r.date.slice(0, 7)] = (n[r.date.slice(0, 7)] || 0) + 1;
  return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}

/** 업체마다 저장: 열 번호가 아니라 머리글 글자로 기억 */
export const toConfig = (kind, sheets, vat) => ({ bill: 1, kind, vat: vat ? 1 : 0, sheets: sheets.map(s => ({ name: s.name, use: s.use ? 1 : 0, cols: s.use ? Object.fromEntries(Object.entries(s.cols).map(([k, i]) => [k, squash(s.heads[i])])) : {}, ...(s.use && kind === 'parcel' && s.part.set ? { part: { ...s.part, ...(s.part.mode === 'col' ? { head: squash(s.heads[s.part.col]) } : {}) } } : {}) })) });
/** 저장한 지정이 이 파일에도 맞으면 입힘. 시트 이름이 달마다 달라도 머리글이 같으면 씀. 맞지 않으면 null */
export function applyConfig(book, config) {
  if (!config?.bill || !FIELDS[config.kind]) return null;
  const used = config.sheets.filter(x => x.use), out = [];
  for (const b of book) {
    const s = setHeader({ ...b, use: false }, config.kind), keys = s.heads.map(squash), same = config.sheets.find(x => squash(x.name) === squash(b.name));
    const like = x => squash(x.name).replace(/\d/g, '') === squash(b.name).replace(/\d/g, ''); // 달만 다른 이름
    const fit = (same ? [same] : [...used.filter(like), ...used]).find(x => x.use && Object.values(x.cols).every(h => keys.includes(h)));
    if (same?.use && !fit) return null;
    if (fit && !b.hidden) {
      s.use = true;
      // 지난번에는 없던 배차번호·청구처·세변합 열이 새로 생기면 바로 읽음
      const now = s.cols, part = fit.part;
      s.cols = Object.fromEntries(Object.entries(fit.cols).map(([k, h]) => [k, keys.indexOf(h)]));
      for (const k of ['dispatch_no', 'bill_raw', 'cm', 'fee', 'levy', 'pay_term']) if (now[k] != null && s.cols[k] == null && (k === 'pay_term' || !Object.values(s.cols).includes(now[k]))) s.cols[k] = now[k];
      if (part?.mode === 'col') { const at = part.head ? keys.indexOf(part.head) : part.col; if (at >= 0) s.part = { ...partByCol(s, at, part), set: 1 }; }
      else if (part && (same || like(fit))) s.part = { mode: part.mode, set: 1 };
    }
    out.push(s);
  }
  return out.some(s => s.use) ? { kind: config.kind, vat: !!config.vat, sheets: out } : null;
}
