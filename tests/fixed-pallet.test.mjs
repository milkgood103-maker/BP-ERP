// node tests/fixed-pallet.test.mjs  (수량·단가는 지어낸 값)
import { checkPallet, isPalletLine, pack, palletLines, palletRates, parseMoves, parseStatement, textLines, toLines, typesOf } from '../www/assets/js/fixed-pallet.js';

let bad = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' → ' + JSON.stringify(got)}`); };
// A: 구내 10·수송 1,000·운반 500(100매 기준) / B: 구내 20·수송 2,000·운반 700 / Z: 견적에 없음(구내 15, 수송 0)
const TEXT = `구 분\t합계\t합계\t소계\t재고\t수송용
전월\t1,000
03/01\t0\t10\t0\t990\t10,000\t9,900\t0\t0\t19,900
03/02\t100\t0\t0\t1,090\t0\t11,900\t70,000\t0\t81,900
03/03\t0\t5\t0\t1,085\t0\t11,825\t0\t0\t11,825
03/04\t0\t7\t0\t1,078\t2,000\t11,730\t0\t0\t13,730
03/05\t20\t0\t0\t1,098\t0\t11,930\t20,000\t0\t31,930
03/06\t0\t0\t0\t1,098\t0\t11,930\t0\t0\t11,930
합 계\t120\t22\t0\t12,000\t69,215\t90,000\t0\t171,215
공급가액 171,215 부 가 세 17,117`;
const s = parseStatement(textLines(TEXT)).ok;
check('정산서: 전월·날짜·합계·공급가액', [s.month, s.open, Object.keys(s.days).length, s.days[2].freight, s.totals.total, s.supply], [3, 1000, 6, 70000, 171215, 171215]);
check('정산서: 못 읽은 줄은 알림', parseStatement(textLines('03/01\t0\t10\t990')).error.includes('03/01'), true);
check('정산서가 아님', !!parseStatement([['이름', '수량']]).error, true);
check('PDF 줄: 높이가 조금 어긋난 칸도 한 줄', toLines([{ x: 50, y: 14, s: 'b' }, { x: 10, y: 10.5, s: 'a' }, { x: 10, y: 26, s: 'c' }]), [['a', 'b'], ['c']]);

const outFile = parseMoves([['', '번호', '상태', '출하일자', '유형', '유형추가', '수량'], ['', 1, '승인', '20270301', 'A', '', 10], ['', 2, '승인', '20270303', 'z', '', 5], ['', 3, '승인', '20270304', 'A', '', 2], ['', 4, '승인', '20270304', 'Z', '', 5], ['', 5, '취소', '20270304', 'A', '', 9], ['', 6, '승인', '20270401', 'A', '', 9]]);
const inFile = parseMoves([['요청구분', '하차요청일자', '유형', '차량'], ['입고', '20270302', 'B', 'x'], ['입고', '20270305', 'A', 'x']]);
const out = pack(outFile, '2027-03'), ins = pack(inFile, '2027-03');
check('출고: 취소와 다른 달은 뺌', out, { 1: { A: 10 }, 3: { Z: 5 }, 4: { A: 2, Z: 5 } });
check('입고: 수량 칸이 없음', ins, { 2: { in: { B: null } }, 5: { in: { A: null } } });
check('입고·출고 파일이 아님', parseMoves([['이름', '금액']]), null);

const g = (item, kind, price, note = '') => ({ item, base: '규격 ' + item + '-1', price_kind: kind, rows: [{ price, note }] });
const rates = palletRates([g('A', '구내용', 10), g('A', '수송용', 1000), g('A', '입고/반납 운반비', 500, '100매 기준, 이하 실비'), g('B', '구내용', 20), g('B', '수송용', 2000), g('B', '입고/반납 운반비', 700)], ['A', 'B', 'Z']);
check('견적 단가', rates, { A: { yard: 10, trans: 1000, freight: 500, min: 100 }, B: { yard: 20, trans: 2000, freight: 700 } });

check('카테고리 이름이 출고비·입고/반품비·임대료여도', palletRates([g('A', '임대료', 10), g('A', '출고비', 1000), g('A', '입고/반품비', 500)], ['A']), { A: { yard: 10, trans: 1000, freight: 500 } });
const p = { stmt: s, out, ins }, r = checkPallet(p, rates, { stock: 1000, yard: 10000 }), st = x => Object.fromEntries(x.checks.map(c => [c.name, c.state]));
check('유형 목록', typesOf(p), ['A', 'B', 'Z']);
check('판정', st(r), { '전월 재고': 'ok', '월말 재고': 'ok', '정산서 합계': 'ok', '출고 수량': 'ok', '입고 내역': 'ok', '출고비 금액': 'ok', '입고/반품비 금액': 'bad', '보관료 금액': 'ok' });
check('기준보다 적은 입고의 운반비', r.days.filter(d => d.issues.length).map(d => [d.d, d.issues.map(i => [i.k, i.won])]), [[5, [['freight', 10000]]]]);
check('견적에 없는 유형은 정산서에서 구한 단가', r.notes.length, 2);
check('지난달 말과 다름', checkPallet(p, rates, { stock: 990, yard: null }).checks[0].state, 'bad');
check('지난달 자료 없음', checkPallet(p, rates, null).checks[0].state, 'skip');

const s2 = structuredClone(s); s2.days[5].freight = 0; s2.days[5].total -= 20000; s2.days[6].trans = 300; s2.days[6].total += 300; s2.days[3].stock = 1080; s2.supply = 1;
const r2 = checkPallet({ stmt: s2, out: { ...out, 1: { A: 9 } }, ins: { 2: ins[2] } }, rates, null);
check('틀린 곳: 출고·재고·입고 누락·출고 없는 수송용', r2.days.map(d => d.issues.map(i => i.k).join('+')), ['out', '', 'stock', 'stock', 'in', 'odd']);
check('파일이 없으면 비교 못 함', st(checkPallet({ stmt: s, out: null, ins: null }, rates, null)), { '전월 재고': 'skip', '월말 재고': 'ok', '정산서 합계': 'ok', '출고 수량': 'skip', '입고 내역': 'skip', '출고비 금액': 'skip', '입고/반품비 금액': 'skip', '보관료 금액': 'skip' });
const only = checkPallet(p, { ...rates, B: { yard: 20, trans: 2000 } }, { stock: 1000, yard: 10000 });
check('견적에 단가 없는 날은 따로', [only.days.map(d => d.norate.length), only.days[1].norate, only.days[2].byStmt, only.days.some(d => d.unread.length)], [[0, 1, 0, 0, 0, 0], [{ k: 'freight', types: ['B'], billed: 70000 }], [{ k: 'trans', types: ['Z'] }, { k: 'yard', types: ['Z'] }], false]);
check('쓴 단가', only.used.trans, { Z: 0, A: 1000, B: 2000 });
const lines = palletLines(s, '센터');
check('품목으로', lines.map(l => [l.item, l.price, l.unit]), [['보관료', 69215, '하루 평균 재고 1,073매 × 6일'], ['출고비', 12000, '출고 22매'], ['입고/반품비', 90000, '입고 120매']]);
check('옛 이름으로 저장된 줄도 알아봄', [isPalletLine({ category: '파레트', item: '구내용' }), isPalletLine({ category: '파레트', item: '1100 각재' }), isPalletLine({ category: '지게차', item: '운반비' })], [true, false, false]);
check('품목 합계 = 공급가액', [lines.reduce((a, l) => a + l.price, 0), lines.every(isPalletLine), palletLines({ ...s, supply: 171000 }).at(-1).price], [171215, true, -215]);
process.exit(bad ? 1 : 0);
