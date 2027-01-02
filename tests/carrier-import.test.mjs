import { compareStock } from '../www/assets/js/stock-check.js';
import * as I from '../www/assets/js/settle-import.js';
// 실행: node tests/carrier-import.test.mjs  (업체·금액·운송장번호는 모두 지어낸 값)
import * as C from '../www/assets/js/carrier-import.js';

let bad = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`}`); bad += ok ? 0 : 1; };
const book = sheets => Object.entries(sheets).map(([name, rows]) => ({ name, hidden: false, rows }));

// 택배: 여러 고객사, 부가세 포함, 가운데 칸이 하나 밀린 줄, 배송 메시지는 읽지 않음
const H = ['집하일자', '집하점소', '운송장번호', '작업구분', '거래처', '수량_A타입', '수량_B타입', '수량합계', '기본운임', '기타운임계', '운임합계', '송하인명', '수하인명', '수하인주소', '상품명', '배달점소', '고객주문번호', '특기사항'];
const R = (no, cust, amt, kind = '출고') => ['2026-11-02', '가나(대)', no, kind, cust, '0', '1', '1', String(amt - 170), '170', String(amt), cust, '홍길동', '서울 강북구 번동 12-3 101호', '의자', '번동(대)', '4510', '현관 1234*'];
const shifted = R('1111-2222-3335', '한빛식품', 2200); shifted.splice(2, 0, '');
const parcel = book({ 출고: [H, R('1111-2222-3333', '한빛식품', 2200), R('1111-2222-3334', '그린마트', 3300), shifted], 반품: [H, R('1111-2222-3336', '그린마트', 1100, '반품')] });
let g = C.guessBook(parcel), e = C.extract(g.sheets, g.kind);
check('택배로 짐작', [g.kind, C.guessCarrier(parcel, g.sheets, '마감.xlsx', []), C.guessVat(g.sheets)], ['parcel', '롯데택배', true]);
check('줄 수·합계·밀린 줄', [e.rows.length, C.sumOf(e.rows), e.moved, e.bad.length], [4, 8800, 1, 0]);
check('밀린 줄 바로잡기', [e.rows[2].ref_no, e.rows[2].customer, e.rows[2].amount, e.rows[2].size], ['111122223335', '한빛식품', 2200, 'B']);
{ // 세변합 열 (12-24 사용자): 타입은 수량_A타입 열에서, 세변합은 따로. 세변합만 있으면 크기로 씀
  const at = 7, add = (r, v) => [...r.slice(0, at), v, ...r.slice(at)], rows = [add(H, '박스합계'), add(R('1111-2222-3341', '한빛식품', 2200), '76'), add(R('1111-2222-3342', '한빛식품', 2200), ':')];
  const x = C.guessBook(book({ 출고: rows })), y = C.extract(x.sheets, x.kind);
  check('타입과 세변합을 따로 읽음', [y.rows.map(r => [r.size, r.cm ?? null]), y.bad], [[['B', 76], ['B', null]], []]);
  const only = C.guessBook(book({ 발송: [['운송장번호', '고객사', '집하일', '세변합', '금액'], ['111122223351', '한빛식품', '2026-11-02', '76', '2200'], ['111122223352', '한빛식품', '2026-11-02', '120', '3300']] })), z = C.extract(only.sheets, only.kind);
  check('세변합만 있는 파일', z.rows.map(r => [r.size, r.cm]), [['76', 76], ['120', 120]]);
}
check('반품 표시', e.rows.map(r => r.is_return), [0, 0, 0, 1]);
const KH = ['거래처', '고객사', '발송일', '수탁번호', '도착지영업소', '받는분', '품명', '수량', '운임', '백변금', ''];
const ret = book({ 가상악기: [KH, ['가', '가상악기', '2026-11-03', '1234567890123', '가상', '홍길동', '의자', '1', '5000', '', ''], ['가', '가상악기', '2026-11-04', '1234567890124', '가상', '홍길동', '반품 상자', '1', '7000', '', '회송']] });
const rg = C.guessBook(ret);
check('머리글 없는 칸의 회송도 반품, 품명에 든 글자는 아님', C.extract(rg.sheets, rg.kind).rows.map(r => r.is_return), [0, 1]);
check('상세 주소·배송 메시지 안 보냄', [e.rows[0].address, JSON.stringify(e.rows).includes('1234*')], ['서울 강북구 번동', false]);
const again = C.applyConfig(parcel, JSON.parse(JSON.stringify(C.toConfig(g.kind, g.sheets, true))));
check('저장한 지정 다시 쓰기', [again.vat, C.extract(again.sheets, again.kind).rows.length], [true, 4]);
check('다른 양식에는 안 씀', C.applyConfig(book({ 출고: [['가', '나'], ['1', '2']] }), C.toConfig(g.kind, g.sheets, true)), null);

// 택배: 원본 시트와 고객사별 시트가 함께 있으면 고객사별 시트만, 따로 적힌 추가 운임은 더함
const K = ['거래처', '고객사', '발송일', '수탁번호', '받는분', '품명', '수량', '운임', '백변금'], k = (c, no) => ['보내는곳', c, '2026-11-02', no, '홍길동', '의자', '1', '4000', '100'];
const kd = book({ RAW: [K, k('', '8026110030001'), k('', '8026110030002'), k('한빛식품', '8026110030003')], 한빛: [K, k('한빛식품', '8026110030003')], 그린: [K, k('그린마트', '8026110030001'), k('그린마트', '8026110030002')] });
g = C.guessBook(kd); e = C.extract(g.sheets, g.kind);
check('겹치는 원본 시트 빼기', [g.sheets.map(s => s.use), e.rows.length, C.sumOf(e.rows), C.guessVat(g.sheets)], [[false, true, true], 3, 12300, false]);

// 수송: 두 줄 머리글, 합계 줄 확인, 금액 없는 빈 줄은 뺌
const T = [['NO.', '상차일', '고객사', '상차지', '경유', '하차지명', '톤급', '운송비', '추가 비용', '', '매출 합계', '비고'], ['', '', '', '', '', '', '', '', '금액', '사유'],
  ['1', '46328', '한빛식품', '가나센터', '', '다라센터', '5톤', '100000', '20000', '경유비', '120000', ''], ['2', '46329', '9팀', '가나센터', '0', '마바', '1톤', '80000', '', '', '80000', ''],
  ['3', '', '', '', '', '', '', '', '', '', '0', ''], ['합 계', '', '', '', '', '', '', '180000', '20000', '', '200000', '']];
g = C.guessBook(book({ 상세: T })); e = C.extract(g.sheets, g.kind);
check('수송으로 짐작', g.kind, 'transport');
check('수송 줄·합계', [e.rows.length, C.sumOf(e.rows), e.stated, e.rows[0].date], [2, 200000, 200000, '2026-11-02']);
check('추가비 사유는 따로', [e.rows[0].extra, e.rows[0].reason, e.rows[0].note, e.rows[1].via_place], [20000, '경유비', undefined, undefined]);

// 배차번호: 없던 열이 다음 달에 생겨도 저장한 지정과 함께 읽고, 빈칸이면 그냥 올라감
const D = T.map((r, i) => [...r, i === 0 ? '배차번호' : i === 2 ? 'TR-261102-001' : '']);
const next = C.applyConfig(book({ 상세: D }), C.toConfig(g.kind, g.sheets, false)); e = C.extract(next.sheets, next.kind);
check('배차번호 새 열 읽기', [e.rows.length, e.rows[0].dispatch_no, e.rows[1].dispatch_no, C.sumOf(e.rows)], [2, 'TR-261102-001', undefined, 200000]);
const P = T.map((r, i) => [...r, i === 0 ? '청구처' : i === 2 ? '그린마트' : '']);
const paid = C.applyConfig(book({ 상세: P }), C.toConfig(g.kind, g.sheets, false)), pr = C.extract(paid.sheets, paid.kind).rows;
check('청구처 새 열 읽기', [pr[0].bill_raw, pr[0].customer, pr[1].bill_raw], ['그린마트', '한빛식품', undefined]);
// 고객사 한 곳뿐인 수송 정산서는 매출로 짐작. 다른 협력사 이름이 파일에 있거나 고객사가 섞이면 매입
const one = [{ customer: '한빛식품' }, { customer: '한빛식품' }];
check('매출 정산서 짐작', [C.guessSell(one, 'transport', ''), C.guessSell(one, 'transport', '한빛 식품'), C.guessSell(one, 'transport', '새길운수'), C.guessSell(one, 'parcel', ''), C.guessSell(e.rows, 'transport', '')], ['한빛식품', '한빛식품', '', '', '']);

// 카페24 요청 크기 한도(128KB)를 넘지 않게 나누고, 빠지거나 겹치는 줄이 없음
const many = Array.from({ length: 2500 }, (_, i) => ({ ref_no: String(100000000000 + i), customer: '한빛식품', recipient: '홍길동'.repeat(i % 7), address: '서울 강북구 번동', amount: 2200 }));
const packs = C.batches(many), bytes = packs.map(([start, rows]) => new TextEncoder().encode(JSON.stringify({ start, rows })).length);
check('크기로 나눠 보내기', [packs.length > 3, Math.max(...bytes) < 100000, packs.every(([at, r]) => r[0] === many[at]), packs.flatMap(x => x[1]).length, C.batches(many, 1e9).map(x => x[1].length), C.batches([])], [true, true, true, 2500, [1000, 1000, 500], []]);

// 한 시트에 섞인 택배비·반품비: 열 값으로 나누고, 다음 달에도 같은 기준
const mixed = (name, rows, head = '지불조건') => ({ name, rows: [['운송장번호', '집하일자', '송하인명', '수하인명', head, '금액'], ...rows] });
const nov = mixed('11월 발송', [['510000000001', '2026-11-02', '한빛식품', '김하나', 'CD', '2200'], ['510000000002', '2026-11-03', '이두리', '한빛식품', 'CT', '3300'], ['510000000003', '2026-11-03', '한빛식품', '박세나', 'CD', '2200']]);
const m1 = C.guessBook([nov]), s1 = m1.sheets[0];
check('표시가 없으면 모두 택배비', [s1.part.mode, C.extract(m1.sheets, 'parcel').rows.filter(r => r.is_return).length], ['parcel', 0]);
check('열에 적힌 값', C.partValues(s1, 4), [{ key: 'cd', label: 'CD', cnt: 2 }, { key: 'ct', label: 'CT', cnt: 1 }]);
s1.part = { ...C.partByCol(s1, 4), vals: ['ct'], set: 1 };
check('고른 값만 반품비, 돌려보낸 사람 대신 고객사', C.extract(m1.sheets, 'parcel').rows.map(r => [r.is_return, r.customer]), [[0, '한빛식품'], [1, '한빛식품'], [0, '한빛식품']]);
const kept = C.toConfig('parcel', m1.sheets, true);
const m2 = C.applyConfig([mixed('12월 발송', [['510000000011', '2026-12-02', '한빛식품', '김하나', 'CT', '3300'], ['510000000012', '2026-12-02', '한빛식품', '김하나', 'CD', '2200'], ['510000000013', '2026-12-02', '한빛식품', '김하나', '반품', '3300']])], JSON.parse(JSON.stringify(kept)));
check('다음 달에도 같은 기준, 새 반품 값은 더함', C.extract(m2.sheets, 'parcel').rows.map(r => r.is_return), [1, 0, 1]);
const m3 = C.applyConfig([mixed('반품', [['510000000021', '2026-12-02', '이두리', '한빛식품', 'CD', '3300']])], C.toConfig('parcel', C.guessBook([nov]).sheets, true));
check('처음 보는 반품 시트는 이름대로 반품비', m3.sheets[0].part.mode, 'return');
const old = JSON.parse(JSON.stringify(kept)); delete old.sheets[0].part;
const auto = C.toConfig('parcel', C.guessBook([nov]).sheets, true), dec = mixed('12월 발송', [['510000000031', '2026-12-02', '한빛식품', '김하나', '반품', '3300']]);
check('직접 정하지 않은 시트는 달마다 다시 짐작', C.extract(C.applyConfig([dec], auto).sheets, 'parcel').rows[0].is_return, 1);
check('나누기 전에 저장한 지정도 그대로 씀', C.applyConfig([nov], old).sheets[0].part.mode, 'parcel');

// 기타비용 (12-24 사용자): 금액에 든 추가 운임을 나누고 합계는 그대로. 롯데의 사회적합의금은 정산단가에 둠
const far = (head, row) => [{ name: '발송', rows: [['운송장번호', '집하일자', '송하인명', '수하인명', '운임타입', '주소', ...head], ['510000000041', '2026-11-02', '한빛식품', '김하나', 'A', '제주 제주시 한천로 22', ...row]] }];
const hanjin = far(['금액', '기타운임'], ['5050', '3000']), lotte = far(['기본운임', '기타운임계', '운임합계', '사회적합의금', '기타운임'], ['1900', '3170', '5070', '170', '0']);
check('청구데이터의 기타비용', [hanjin, lotte].map(b => { const r = C.extract(C.guessBook(b).sheets, 'parcel').rows[0]; return [r.amount, r.extra, 'fee' in r, 'levy' in r]; }), [[5050, 3000, false, false], [5070, 3000, false, false]]);
const read = b => { const s = { ...b[0], header: 0 }; I.setSection(s, 'parcel'); const r = I.extract(s).rows[0]; return [r.amount, r.other, I.supplyOf([r]), 'levy' in r]; };
check('정산 원자료의 기타비용', [read(hanjin), read(lotte), read(far(['금액', '기타운임'], ['2050', '0']))], [[2050, 3000, 5050, false], [2070, 3000, 5070, false], [2050, 0, 2050, false]]);
// 한진 운임료와 지불조건 (12-26 사용자). 청구율은 서버가 정하고, 파일에 적힌 글자만 보냄
const focus = far(['운임료', '기타운임', '지불조건'], ['5050', '3000', '착불']);
check('운임료는 총 청구 금액, 지불조건은 적힌 그대로', (r => [r.amount, r.extra, r.pay_term])(C.extract(C.guessBook(focus).sheets, 'parcel').rows[0]), [5050, 3000, '착불']);
check('정산 원자료도 단가 = 운임료 - 기타비용', read(focus), [2050, 3000, 5050, false]);
const before = C.toConfig('parcel', C.guessBook(focus).sheets, true); delete before.sheets[0].cols.pay_term;
check('전에 저장한 열 지정에도 지불조건이 붙음', C.extract(C.applyConfig(focus, before).sheets, 'parcel').rows[0].pay_term, '착불');
// 지불조건을 못 읽던 경우 (12-26 사용자): 같은 열을 기사메모로 저장해 둔 양식, 낯선 머리글
const settled = (b, cols) => { const s = I.setSection({ ...b[0] }, 'parcel'); if (cols) { Object.assign(s.cols, cols); delete s.cols.pay; } const x = cols ? I.applyConfig(b, I.toConfig([s])).sheets[0] : s; return I.extract(x).rows[0]; };
const at = focus[0].rows[0].indexOf('지불조건');
check('지불조건 열을 메모로 골라 둔 양식도 읽음', ['msg', 'memo', 'grade'].map(k => settled(focus, { [k]: at }).pay), ['착불', '착불', '착불']);
const odd = far(['운임료', '기타운임', '정산방식'], ['5050', '3000', '발지신용']);
check('머리글이 낯설면 값으로 찾음', [settled(odd).pay, C.extract(C.guessBook(odd).sheets, 'parcel').rows[0].pay_term], ['발지신용', '발지신용']);
check('화면에는 신용으로', [['발지신용'], ['발지 신용'], ['CD', '한진택배'], ['CD', '롯데택배'], ['1', '롯데택배'], ['1', '한진택배'], ['착불']].map(x => I.payName(...x)), ['신용', '신용', '신용', 'CD', '신용', '1', '착불']);
check('신용·착불이 없는 파일은 비워 둠', settled(hanjin).pay ?? null, null);
check('머리글로 아는 택배사', [['사합비', '배송집배점'], ['집하점소', '배달점소'], ['ISD번호'], ['운송장번호']].map(I.courierByHeads), ['한진택배', '롯데택배', '한진택배', '']);
check('정산월: 10일까지 전월, 11일부터 당월 (한국 시간)', ['2026-12-10T14:59Z', '2026-12-10T15:00Z', '2027-01-10T03:00Z', '2026-12-31T15:00Z', '2027-01-11T03:00Z'].map(x => I.settleMonth(Date.parse(x))), ['2026-11', '2026-12', '2026-12', '2026-12', '2027-01']);
// 일별 파레트 보관비 시트 (2027-01-02)
const block = (n, per, rows) => [['순번', '품목명', '', '', '', '적재량/1P당', ''], [n, n === 3 ? '' : `품목${n}`, '', '', '', per, ''], [], [], [], ['전일재고', '입고', '출고', '당일재고', 'PLT수량', '청구합계', ''], ...rows.map(r => [...r, ''])];
const side = [['PLT임대료', ''], ['보관료', 100], [], [], [], ['일자', '청구합계'], ['2026-11-01', ''], ['2026-11-02', '']].map(r => [...r, ...Array(3 - r.length).fill('')]);
const blocks = [block(1, 10, [[0, 15, 0, 15, 2, 200], [15, 0, 5, 10, 1, 100]]), block(2, 10, [[5, 0, 0, 5, 1, 200], [4, 0, 4, 0, 0, 0]]), block(3, '', [[0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]])];
const db = [{ name: '보관비', rows: side.map((r, i) => [...r, ...blocks.flatMap(b => b[i].length ? b[i] : Array(7).fill(''))]) }, { name: '재고확인증', rows: [['품목코드', '품목명'], ['A-1', '품목1']] }];
const dg = I.guessBook(db), de = I.extract(dg[0], '가상');
check('일별 시트를 알아보고 다른 재고 시트는 읽지 않음', dg.map(s => [s.section, Boolean(s.daily)]), [['storage', true], ['', false]]);
check('일별 재고 읽기: 코드, 월말 재고, 배수', de.rows.map(r => [r.item, r.item_code, r.per_plt, r.stock, r.daily.length, r.factor]), [['품목1', 'A-1', 10, 10, 2, undefined], ['품목2', undefined, 10, 0, 2, 2]]);
check('일별 재고가 이어지지 않는 곳', [de.info.billed, de.info.breaks.length, de.bad.length], [500, 1, 0]);
{ // 2027-01-02: 거래명세표 시트가 함께 있는 파일은 양식을 적다가 멈춰 정산을 만들지 못했음. 한 열을 추가비 두 칸에 지정하면 하나만
  const h = ['주문번호', '상품명', '수량', 'BS비용', '배송비 청구합'], two = [{ name: '배송비', rows: [h, ['A1', '가상 피아노', 1, 15000, 65000]] }, { name: '거래명세표', rows: [['공급가', 65000]] }];
  const ss = [I.setSection({ ...two[0] }, 'install'), I.setSection({ ...two[1] }, 'statement')], cfg = I.toConfig(ss);
  check('거래명세표가 있는 파일의 양식', [cfg.sheets.map(x => x.section), I.applyConfig(two, cfg)?.sheets.map(x => x.section)], [['install', 'statement'], ['install', 'statement']]);
  check('같은 열은 방금 고른 추가비 칸만', I.oneFee({ bs: 3, lower: 3, ladder: 1 }, 'bs'), { bs: 3, ladder: 1 });
  check('양식에 둘 다 있으면 내림서비스만', I.oneFee({ bs: 3, lower: 3, toll: 2, region_fee: 2 }), { lower: 3, toll: 2 });
}
check('일별 양식을 저장했다 다시 씀', I.applyConfig(db, I.toConfig(dg))?.sheets.map(s => Boolean(s.daily)), [true, false]);
// 입고·출고 자료로 입출고비 (2027-01-02 사용자)
const mh = ['일자', '센터명', '품목명', '내역', '단위', '구분', '수량', 'PLT수량', '비고'], mb = [{ name: '입출고비', rows: [[...mh, '청구단가', '청구합계'], ['2026.11.02', '가', '상자', '', '팩', '입고', 100, 2, '', 300, 600]] }, { name: '입고Data', rows: [mh, ['2026.11.02', '가', '상자', '', '팩', '', 100, 2, '오출고 회송건'], ['2026.11.02', '', '', '', '', '', '', '', '']] }, { name: '출고Data', rows: [mh, ['2026.11.03', '납품처', '상자', '가상-밀크런', '팩', '출고', 50, 1, '']] }];
const mg = I.guessBook(mb), mx = mg.flatMap(s => I.extract(s, '가상').rows);
check('입고·출고 자료가 있으면 정리한 입출고비 시트는 읽지 않음', mg.map(s => s.section), ['', 'handling', 'handling']);
check('내역·센터·수량·PLT 수량·비고, 빠진 구분은 시트 이름으로', mx.map(r => [r.kind, r.center, r.type, r.qty, r.plt, r.note, r.ea, r.no_amount]), [['입고', '가', undefined, 100, 2, '오출고 회송건', '팩', 1], ['출고', '납품처', '가상-밀크런', 50, 1, undefined, '팩', 1]]);
check('PLT 수량 열만 있으면 전처럼 수량', I.guessCols('handling', ['일자', 'PLT수량', '단가']), { date: 0, unit: 2, qty: 1 });
check('입출고비: 고객명은 납품받는 곳, 고객사는 화주', I.guessCols('handling', ['등록일', '화주명', '품목명', '수량', '수화주명']), { date: 0, recipient: 4, item: 2, qty: 3, customer: 1, reg_date: 0 });
{ // 입출고비 시트마다 입고·출고 (2027-01-02 사용자)
  const h = ['일자', '품목명', '수량', '처리'], one = (n, rows) => I.guessBook([{ name: n, rows: [h, ...rows] }])[0], mixed = [['2026-11-02', '상자', 10, '입고'], ['2026-11-03', '상자', 4, '출고'], ['2026-11-04', '상자', 1, '회송']];
  const a = one('입고내역', mixed.slice(0, 1)), b = one('입출고', mixed);
  check('시트 이름으로 입고', [a.move, I.extract(a).rows.map(r => r.inout)], ['in', ['입고']]);
  check('섞인 시트는 구분 열로, 모르는 값은 비워 둠', [b.move, b.move_col, I.extract(b).rows.map(r => r.inout || ''), I.moveValues(b).length], ['both', 3, ['입고', '출고', ''], 3]);
  b.move_map = { 회송: '입고' };
  const again = I.applyConfig([{ name: '입출고', rows: [h, ...mixed] }], I.toConfig([b])).sheets[0];
  check('고른 구분은 양식에 저장', I.extract(again).rows.map(r => r.inout), ['입고', '출고', '입고']);
  const g = { ...one('출고', [['2026-11-02', '상자', 10, '밀크런'], ['', '봉투', 4, ''], ['', '', '', ''], ['', '끈', 2, '']]), merges: [{ top: 1, end: 3, col: 0 }, { top: 1, end: 3, col: 3 }, { top: 1, end: 2, col: 2 }] };
  g.cols.type = 3;
  const x = I.extract(g);
  check('합쳐진 칸만 채우고 수량은 그대로, 그냥 빈칸은 알림', [x.rows.map(r => [r.date, r.type, r.qty]), x.merged, x.lack], [[['2026-11-02', '밀크런', 10], ['2026-11-02', '밀크런', 4], [undefined, undefined, 2]], 1, [5]]);
  const c = one('입출고', mixed.map(r => r.slice(0, 3)));
  check('모르면 고르게', c.move, undefined);
  const parts = [one('입출고', mixed), one('출고정리', mixed.slice(1, 2))].map(s => ({ s, ...I.extract(s) }));
  check('같은 입출고가 두 시트에', I.sameMoves(parts), [['입출고', '출고정리', 1]]);
  check('재고확인증에서 월말 재고', I.stockList([{ name: '재고확인증', rows: [['재고 확인증'], ['합계', 30], ['순번', '품목코드', '품목명', '재고수량'], [1, 'A1', '상자', '30'], [2, 'A2', '봉투', 0], ['', '', '', '']] }]).items.map(x => [x.item_code, x.item, x.stock]), [['A1', '상자', 30], ['A2', '봉투', 0]]);
  // 한 주문에 품목이 여러 줄인 파일 (2027-01-02 사용자)
  const oh = ['구분', '주문수집일', '확정일', '배송일', '쇼핑몰', '상태', '수취인', '연락처', '주소', '배송사', '요구사항', '기사메모', '배송기사', '물류센터', '오더번호', '품목코드', '품목명', '수량', '비고'];
  const order = (no, who, ask) => ['택배', '2026-12-01', '2026-12-02', '2026-12-03', '가상몰', '완료', who, '010-0000-1234', '가상시 가상구 가상로 1 101호', '가상택배', ask, '', '가상기사', '가상센터', no], line = (o, c, n, note = '') => [...o, c, `품목${c}`, n, note], none = Array(15).fill('');
  const big = I.setSection({ name: '출고', rows: [oh, line(order('T-1', '가상매장', '밀크런'), 'A', 1, '첫 줄'), line(none, 'B', 2), line(order('T-2', '둘째매장', ''), 'C', 3), line(none, 'D', 4), Array(19).fill(''), line(none, 'E', 5)] }, 'handling');
  check('주문 정보 칸을 모두 알아봄', Object.fromEntries(Object.entries(big.cols).sort((a, b) => a[1] - b[1]).map(([k, i]) => [oh[i], k])), { 구분: 'kind', 주문수집일: 'reg_date', 확정일: 'fix_date', 배송일: 'date', 쇼핑몰: 'mall', 상태: 'status', 수취인: 'recipient', 연락처: 'phone', 주소: 'address', 배송사: 'ship_by', 요구사항: 'msg', 기사메모: 'memo', 배송기사: 'driver', 물류센터: 'center', 오더번호: 'order_no2', 품목코드: 'item_code', 품목명: 'item', 수량: 'qty', 비고: 'note' });
  const bx = I.extract(big);
  check('이어진 줄만 위 주문으로 채우고, 새 주문의 빈 요구사항과 비고는 그대로', bx.rows.map(r => [r.order_no2 || '', r.recipient || '', r.date || '', r.msg || '', r.note || '', r.cont || '']), [['T-1', '가상매장', '2026-12-03', '밀크런', '첫 줄', ''], ['T-1', '가상매장', '2026-12-03', '밀크런', '', '1'], ['T-2', '둘째매장', '2026-12-03', '', '', ''], ['T-2', '둘째매장', '2026-12-03', '', '', '1'], ['', '', '', '', '', '']]);
  // 주문번호와 오더번호를 나눔, 등록구분·배송구분 (2027-01-02 사용자)
  const th = ['구분', '등록구분', '배송구분', '배송일', '주문번호', '오더번호', '수취인', '품목명', '수량'], tb = [{ name: '출고', rows: [th, ['출고', '정상', '새벽', '2026-12-01', 'N-1', 'O-1', '가', '상자', 1], ['', '', '', '', '', '', '', '끈', 2], ['출고', '정상', '', '2026-12-01', '010-0000-1234', 'O-2', '나', '상자', 1]] }];
  const ts = I.setSection({ ...tb[0] }, 'handling'), pick = c => [c.kind, c.reg_kind, c.ship_kind, c.order_no, c.order_no2];
  check('번호와 구분 칸을 따로 알아봄', pick(ts.cols), [0, 1, 2, 4, 5]);
  check('따로 읽고 채움, 전화번호는 저장하지 않음', I.extract(ts).rows.map(r => [r.order_no || '', r.order_no2, r.kind, r.reg_kind, r.ship_kind || '']), [['N-1', 'O-1', '출고', '정상', '새벽'], ['N-1', 'O-1', '출고', '정상', '새벽'], ['', 'O-2', '출고', '정상', '']]);
  const was = I.toConfig([ts]); delete was.sheets[0].two_no; was.sheets[0].cols = { date: '배송일', order_no: '오더번호', item: '품목명', qty: '수량' };
  check('한 칸이던 양식은 오더번호 칸으로 옮김', pick(I.applyConfig(tb, was).sheets[0].cols), [0, 1, 2, 4, 5]);
  const mine = { ...ts, cols: { ...ts.cols, order_no: 5 } }; delete mine.cols.order_no2;
  check('나눈 뒤 직원이 고른 것은 그대로', I.applyConfig(tb, I.toConfig([mine])).sheets[0].cols.order_no, 5);
  // 일자가 비어 올라가지 않게 (2027-01-02)
  const dh = ['주문수집일', '확정일', '배송일', '오더번호', '품목명', '수량'], db2 = [{ name: 'S', rows: [dh, ['2026-12-01', '2026-12-02', '', 'O-1', '상자', 1], ['2026-12-01', '2026-12-03', '', 'O-2', '끈', 2]] }], ds = I.setSection({ ...db2[0] }, 'handling');
  check('배송일이 모두 비면 확정일을 일자로', [I.extract(ds).rows.map(r => r.date), ds.day], [['2026-12-02', '2026-12-03'], { at: 1, was: '배송일', name: '확정일' }]);
  const offd = I.toConfig([ds]); offd.sheets[0].cols = { item: '품목명', qty: '수량' }; offd.sheets[0].off = ['date'];
  check('일자를 비운 양식이 맞아도 일자를 읽음', I.extract(I.applyConfig(db2, offd).sheets[0]).rows.map(r => r.date), ['2026-12-02', '2026-12-03']);
  const full = I.setSection({ name: 'S', rows: [dh, ['2026-12-01', '2026-12-02', '2026-12-05', 'O-1', '상자', 40000]] }, 'handling');
  check('배송일이 있으면 그대로, 수량 같은 숫자 열은 날짜로 보지 않음', [full.cols.date, full.day ?? null, I.dayCols(full)], [2, null, [2, 1, 0]]);
  const both = I.toConfig([{ ...ds, cols: { ...ds.cols, date: 0, reg_date: 0 } }]), kept = I.applyConfig(db2, both).sheets[0];
  check('양식에 일자 = 주문수집일이면 확정일이 있어도 그대로', [kept.cols.date, kept.cols.reg_date, kept.day ?? null, I.extract(kept).rows.map(r => r.date)], [0, 0, null, ['2026-12-01', '2026-12-01']]);
  check('입고만·출고만 읽는 양식 가르기', [[{ section: 'handling', move: 'in' }], [{ section: 'handling', move: 'in' }, { section: 'handling', move: 'out' }], [{ section: 'parcel' }]].map(sheets => I.formatWay({ sheets })), ['in', '', '']);
  check('채운 줄과 못 채운 줄을 행 번호로', [bx.follow, bx.lack, bx.merged], [[3, 5], [7], 0]);
  const inn = I.setSection({ name: '입고', rows: [['입고예정일', '지점', '품목코드', '품목명', '수량'], ['2026-12-01', '가상지점', 'A', '상자', 1], ['', '', 'B', '봉투', 2], ['2026-12-01', '', 'C', '끈', 3]] }, 'handling');
  check('입고 파일: 지점과 입고예정일', I.extract(inn).rows.map(r => [r.date, r.center || '', r.inout]), [['2026-12-01', '가상지점', '입고'], ['2026-12-01', '가상지점', '입고'], ['2026-12-01', '', '입고']]);
  check('기사·주문자 연락처는 받는 분의 것이 아님', I.guessCols('handling', ['일자', '배송기사', '배송기사연락처', '주문자연락처', '수량']).phone ?? null, null);
  // 말없이 빠지는 줄이 없게 (2027-01-02)
  const sh = ['일자', '품목코드', '품목명', '수량', '처리', '비고'], f = (rows, head = sh) => [{ name: 'Sheet1', rows: [head, ...rows] }], rows = [['2026-12-01', 'A1', '상자', 10, '', ''], ['', 'A2', '봉투', 4, '', ''], ['', '', '', 3, '', ''], ['', '', '', '', '', ''], ['합계', '', '', 17, '', ''], ['2026-12-02', 'A1', '상자', '', '', '']];
  const t = I.setSection(f(rows)[0], 'handling'); delete t.cols.item;
  const y = I.extract(t);
  check('품목명 열이 없어도 품목코드와 수량이 있으면 남김', [y.rows.map(r => [r.item_code, r.qty]), y.lack], [[['A1', 10], ['A2', 4]], [3]]);
  check('읽지 않은 줄은 행 번호와 까닭', y.skipped, [{ line: 4, why: 'name' }, { line: 6, why: 'total' }, { line: 7, why: 'qty' }]);
  const inHead = ['일자', '품목코드', '수량', '비고'], saved = I.toConfig([I.setSection(f([['2026-12-01', 'A1', 1, '']], inHead)[0], 'handling')]);
  check('품목명 없는 파일의 양식이 맞아도 품목명을 찾아 채움', I.applyConfig(f(rows), saved).sheets[0].cols.item, 2);
  const nt = I.setSection(f(rows)[0], 'handling'); delete nt.cols.note;
  check('직원이 [없음]으로 둔 칸은 양식에서도 비워 둠', I.applyConfig(f(rows), I.toConfig([nt])).sheets[0].cols.note ?? null, null);
  check('품목명은 [없음]으로 저장한 양식에서도 채움', I.applyConfig(f(rows), I.toConfig([t])).sheets[0].cols.item, 2);
  const nm = (head, body, cols) => { const z = [{ name: 'Sheet1', rows: [head, ...body] }], s0 = I.setSection({ ...z[0] }, 'handling'), c0 = I.toConfig([s0]); if (cols) c0.sheets[0].cols = cols; return [s0.cols.item ?? null, I.applyConfig(z, c0).sheets[0].cols.item ?? null]; };
  const b3 = [['2026-12-01', 'A1', '', 1, '상자'], ['2026-12-01', 'A2', '', 1, '봉투'], ['2026-12-02', 'A1', '', 1, '상자'], ['2026-12-02', 'A3', '', 1, '끈끈']];
  check('품목명 열이 비어 있으면 글이 있는 같은 이름의 열', nm(['일자', '품목코드', '품목명', '수량', '품목명'], b3), [4, 4]);
  check('다른 칸으로 골라 둔 품목명 열도 품목명으로', nm(['일자', '품목코드', '', '수량', '품목명'], b3, { date: '일자', item_code: '품목코드', qty: '수량', note: '품목명' }), [4, 4]);
  check('머리글이 낯설면 코드마다 글이 하나인 열', nm(['일자', '품목코드', '', '수량', '내품'], b3), [4, 4]);
  check('코드와 짝이 안 맞는 열은 품목명으로 보지 않음', nm(['일자', '품목코드', '', '수량', '받는곳'], b3.map((r, i) => [...r.slice(0, 4), `거래처${i}`])), [null, null]);
  const old = I.toConfig([t]); delete old.sheets[0].off;
  check('전에 저장한 양식은 품목명을 채움', I.applyConfig(f(rows), old).sheets[0].cols.item, 2);
  const u = I.extract(I.setSection(f([['2026-12-01', '상자', 10, 500], ['2026-12-01', '봉투', 4, '']], ['일자', '품목명', '수량', '금액'])[0], 'handling'));
  check('금액만 빈 입출고는 남기고 계약 단가로', u.rows.map(r => [r.qty, r.amount, r.no_amount]), [[10, 500, undefined], [4, undefined, 1]]);
  const e = I.extract(I.setSection({ name: '운송', rows: [['일자', '상차지', '하차지', '금액'], ['2026-12-01', '가', '나', 100], ['', '', '', 200], ['2026-12-02', '가', '나', '']] }, 'transport'));
  check('운송비도 읽지 않은 줄을 알림', [e.rows.length, e.skipped], [1, [{ line: 3, why: 'name' }, { line: 4, why: 'money' }]]);
  // 일별재고현황으로 검증 (2027-01-02 사용자)
  const sb = I.stockStatus([{ name: '일별재고현황', rows: [['순번', '업체명', '센터명', '품목코드', '품목명', '전일재고', '', '입고', '반품', '', '출고', '조정', '이동', '당일재고', '', ''], ['', '', '', '', '', '양품', '불량', '', '정상', '불량', '', '', '', '양품', '불량', '합계'],
    [1, '가상', '가', 'A1', '상자', 10, 0, 5, 0, 0, 3, 0, 0, 12, 0, 12], [2, '가상', '가', 'A2', '봉투', 4, 1, 0, 2, 0, 0, '-1', 0, 5, 1, 6], [3, '가상', '가', 'A9', '컵', 0, 0, 0, 0, 0, 0, 0, 0, 7, 0, 7], ['합계', '', '', '', '', 14, 1, 5, 2, 0, 3, -1, 0, 24, 1, 25]] }]);
  check('일별재고현황: 두 줄 머리글, 합계 칸, 합계 줄은 뺌', sb.rows.map(r => [r.item_code, r.prev, r.in, r.back, r.out, r.adjust, r.bad, r.stock]), [['A1', 10, 5, 0, 3, 0, 0, 12], ['A2', 5, 0, 2, 0, -1, 1, 6], ['A9', 0, 0, 0, 0, 0, 0, 7]]);
  const c2 = compareStock([{ item_code: 'A1', item: '상자', open: 10, by: { '2026-12-02': [5, 3] } }, { item_code: 'A2', item: '', open: 5, by: {} }, { item_code: 'A3', item: '끈', open: 2, by: {} }, { item_code: 'A4', item: '없음', open: 0, by: {} }], sb.rows, '2026-12', 2);
  check('계산한 재고와 파일 재고: 다른 품목이 먼저', c2.map(x => [x.item_code, x.calc, x.file, x.ok]), [['A2', 5, 6, false], ['A3', 2, null, false], ['A9', 0, 7, false], ['A1', 12, 12, true]]);
  check('다른 까닭: 반품·조정·불량', [c2[0].item, c2[0].why], ['봉투', ['전일재고까지는 같고 이 날 달라짐', '이 날 반품 +2', '이 날 조정 -1', '파일 재고에 불량 1개 포함']]);
}

process.exit(bad ? 1 : 0);
