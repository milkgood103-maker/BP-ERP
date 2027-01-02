// 실행: node tests/settlement-sheets.test.mjs  (업체·금액은 모두 지어낸 값)
globalThis.document = { createElement: () => ({ getContext: () => ({ measureText: () => ({ width: 0 }) }) }), addEventListener() {}, querySelector: () => null, documentElement: { dataset: {}, style: {} } };
globalThis.window = globalThis; globalThis.addEventListener ||= () => {}; globalThis.localStorage ||= { getItem: () => null, setItem() {}, removeItem() {} }; globalThis.location ||= { hash: '', pathname: '/', search: '' };
const { detailSheets, settleSheet, splitColumns, stockSheet, wrapMemo } = await import('../www/assets/js/settlement-sheets.js');
let bad = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : `\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); };

const FORM = { install: ['설치비', ['설치수수료', '통행료', '사다리차', '양중비', '내림서비스']], parcel: ['택배비', ['택배비', '기타비용', '작업비', '합포장비']], return: ['반품비', ['택배비', '기타비용', '반품비', '작업비', '합포장비']], transport: ['운송비', ['용차비']], storage: ['보관비', ['보관료']], handling: ['입출고비', ['입출고비', '컨테이너', '수작업비', '작업비']], etc: ['기타 정산', ['패널티', '관리비', '사고처리', '비품구매', '제품변제', '운반비', '인력지원비']], labor: ['도급비', ['도급비']] };
/** 세부 줄로 정산서를 만듦. 서버 Documents::totals 와 같은 모양 */
function make(details) {
  const cod = Math.round((details.install || []).reduce((a, x) => a + (x.cod || 0), 0) / 1.1);
  const groups = Object.entries(FORM).map(([key, [label, names]]) => {
    const list = details[key] || [], all = [...new Set([...names, ...list.flatMap(x => Object.keys(x.items))])];
    const items = all.map(name => ({ name, amount: Math.round(list.reduce((a, x) => a + (x.items[name] || 0), 0)) })), subtotal = items.reduce((a, x) => a + x.amount, 0);
    return { key, label, items, subtotal, total: subtotal - (key === 'install' ? cod : 0) };
  });
  const supply = groups.reduce((a, g) => a + g.total, 0), vat = Math.round(supply * 0.1);
  const sh = settleSheet({ customer: '가상상사', from: '가상물류', ym: '2026-11', groups: groups.map(g => ({ ...g, items: splitColumns(g.key, g.items, details[g.key] || []).items })), cod: splitColumns('install', [], details.install || [], cod).cod, supply, vat, total: supply + vat, notes: [] });
  return { sh, supply, vat };
}
const at = (sh, a) => { const [, c, r] = /^([A-Z])(\d+)$/.exec(a); return sh.cells[r]?.[c.charCodeAt(0) - 64]; };
/** 엑셀이 다시 계산했을 때의 값 */
function excel(sh, a) {
  const x = at(sh, a);
  if (!x?.fx) return Number(x?.v) || 0;
  const sum = (_, c1, r1, c2, r2) => { let n = 0; for (let c = c1.charCodeAt(0); c <= c2.charCodeAt(0); c++) for (let r = +r1; r <= +r2; r++) n += excel(sh, String.fromCharCode(c) + r); return `(${n})`; };
  const text = x.fx.replace(/\$/g, '').replace(/SUM\(([A-Z])(\d+):([A-Z])(\d+)\)/g, sum).replace(/ROUND\((.+),0\)/, 'Math.round($1)').replace(/\b([A-Z]\d+)\b/g, m => `(${excel(sh, m)})`);
  return Function(`return ${text}`)();
}
const wrong = sh => sh.cells.flatMap((r, i) => (r || []).flatMap((x, c) => x?.fx && Math.abs(excel(sh, String.fromCharCode(64 + c) + i) - x.v) > 0.001 ? [String.fromCharCode(64 + c) + i] : []));
const names = (sh, c) => { const out = []; for (let r = 8; r < sh.cells.length; r++) { const v = at(sh, c + r)?.v; if (v) out.push(v); } return out; };
const three = (sh, c, name, col = 'DEF', nth = 0) => { for (let r = 8, n = 0; r < sh.cells.length; r++) if (at(sh, c + r)?.v === name && n++ === nth) return [...col].map(k => at(sh, k + r).v); };

const p = (carrier, fee, other = 0, more = {}) => ({ carrier, amount: fee + other, items: { 택배비: fee, ...(other ? { 기타비용: other } : {}) }, ...more });
const parcel = [p('롯데택배', 2345), p('한진택배', 2300, 2727.27), p('한진택배', 3200.4, 3500)];
const blank = make({}), two = make({ parcel });
check('내역 줄은 양식 그대로, 줄을 늘리지 않음', [names(two.sh, 'C'), names(two.sh, 'I'), two.sh.cells.length], [names(blank.sh, 'C'), names(blank.sh, 'I'), blank.sh.cells.length]);
check('택배비1 한진은 1열, 택배비2 롯데는 2열. 기타비용도 같은 열', [three(two.sh, 'C', '택배비'), three(two.sh, 'C', '기타비용')], [[5500, 2345, 0], [6227, 0, 0]]);
check('소계·합계·총액이 수식으로 맞음', [wrong(two.sh), three(two.sh, 'C', '소계', 'DEF', 1), excel(two.sh, 'P16'), excel(two.sh, 'P19')], [[], [11727, 2345, 0], two.supply, two.supply + two.vat]);
const sheets = detailSheets('parcel', '택배비', [...parcel, p('한진택배', 0, 0, { item: '의자', pay: '착불', rate: 0 })]);
check('열 순서 = 세부 시트 순서', sheets.map(s => [s.sheet, at(s, 'F5').v]), [['택배비1', '한진택배'], ['택배비2', '롯데택배']]);
check('양식에 없는 표시를 더하지 않음', [sheets.map(s => [at(s, 'B2')?.v ?? '', at(s, 'H2').v]), at(sheets[0], 'H7').v, at(sheets[0], 'M7').v, [22, 23, 24, 25, 26, 27].map(r => at(two.sh, `N${r}`)?.v || '')], [[['', '합계'], ['', '합계']], '의자', 0, ['', '', '', '', '', '']]);
{ // 12-26 사용자: 주문건 대신 신용·착불
  const own = { amount: 1000, items: { 택배비: 1000 }, manual: 1 }, list = [p('한진택배', 2300, 0, { pay: '신용', rate: 1 }), p('한진택배', 0, 0, { pay: '착불', rate: 0 }), p('한진택배', 100), own];
  check('택배비·반품비의 지불조건 칸, 자료에 없으면 빈칸, 위 칸은 청구율과 합쳐 합계', ['parcel', 'return'].map(k => { const x = detailSheets(k, '택배비', list)[0]; return [at(x, 'L4').v, [5, 6, 7, 8].map(r => at(x, `L${r}`).v), at(x, 'L2').v ?? '', at(x, 'L2').fx ?? '', at(x, 'M4').v, at(x, k === 'parcel' ? 'Q2' : 'R2').v]; }), [2, 2].map(() => ['지불조건', ['신용', '착불', '', ''], '합계', '', '청구율', 3400]));
}
check('지불조건·청구율 위 합계는 셀 병합, 품목명 위에도 합계 (12-26 사용자)', [['parcel', 'H2'], ['return', 'I2']].map(([k, c]) => { const x = detailSheets(k, '택배비', [p('한진택배', 100)])[0]; return [x.merges, at(x, c).v, at(x, 'M2').v ?? '']; }), [2, 2].map(() => [['L2:M2'], '합계', '']));
check('한 장이면 1열만', three(make({ parcel: [p('한진택배', 100)] }).sh, 'C', '택배비'), [100, 0, 0]);

const s = (sheet, name, v, more = {}) => ({ sheet, settlement: 1, amount: v, items: { [name]: v }, ...more });
const all = {
  install: [s('가', '설치수수료', 100000, { cod: 11000 }), s('나', '설치수수료', 50000, { cod: 5000 }), s('나', '통행료', 7000)], transport: [s('가', '용차비', 300000), s('나', '용차비', 200000), s('다', '용차비', 100000)],
  storage: [s('가', '보관료', 900000, { center: '가센터' }), s('가', '보관료', 400000, { center: '나센터' })], handling: [s('가', '컨테이너', 250000), s('나', '입출고비', 30000)],
  etc: [s('가', '관리비', 10000), s('나', '관리비', 20000), { manual: 1, amount: -5000, items: { 패널티: -5000 } }], labor: [s('가', '도급비', 1000), s('나', '도급비', 2000)], return: [s('가', '반품비', 3000), s('나', '반품비', 4000)],
};
const every = make(all);
check('모든 구분에 같은 방식', [three(every.sh, 'C', '설치수수료'), three(every.sh, 'C', '통행료'), three(every.sh, 'C', '반품비'), ...['용차비', '보관료', '컨테이너', '관리비', '패널티', '도급비'].map(n => three(every.sh, 'I', n, 'JKL'))], [[100000, 50000, 0], [0, 7000, 0], [3000, 4000, 0], [300000, 200000, 100000], [900000, 400000, 0], [250000, 0, 0], [10000, 20000, 0], [0, -5000, 0], [1000, 2000, 0]]);
check('착불비도 그 시트의 열에서 빼고, 합계는 전과 같음', [three(every.sh, 'C', '착불비'), three(every.sh, 'C', '합계'), wrong(every.sh), excel(every.sh, 'P16')], [[-10000, -4545, 0], [90000, 52455, 0], [], every.supply]);
check('보관비는 센터 시트 순서', detailSheets('storage', '보관비', all.storage).map(s => [s.sheet, s.source]), [['보관비1', '가센터'], ['보관비2', '나센터']]);
const five = [1, 2, 3, 4, 5].map(i => s(`시트${i}`, '용차비', i * 1000)), many = make({ transport: five });
check('네 장 이상이면 3열에 나머지를 모두 더함', [three(many.sh, 'I', '용차비', 'JKL'), excel(many.sh, 'P16')], [[1000, 2000, 12000], 15000]);
const odd = make({ parcel: [p('한진택배', 0.5), p('롯데택배', 0.5), p('로젠택배', 0.5)] });
check('원 단위 반올림이 있어도 세 칸의 합 = 내역 금액', [three(odd.sh, 'C', '택배비').reduce((a, x) => a + x, 0), wrong(odd.sh)], [2, []]);
check('양식에 없는 내역은 줄을 더하고 열도 나눔', [three(make({ etc: [s('가', '주차비', 700), s('나', '주차비', 300)] }).sh, 'I', '주차비', 'JKL')], [[700, 300, 0]]);
check('정산비고: 적은 줄 그대로, 긴 줄은 여섯 줄 안에서 나눔', [wrapMemo(''), wrapMemo('가\n\n나'), wrapMemo('가나다 '.repeat(20)).length, wrapMemo('가'.repeat(500), 5).length, wrapMemo('가'.repeat(500)).join('')], [[], ['가', '', '나'], 3, 5, '가'.repeat(500)]);
const heads = Object.entries({ ...all, install: [s('가', '설치수수료', 1)], parcel: [p('한진택배', 1)], return: [p('한진택배', 1)] }).flatMap(([k, l]) => detailSheets(k, k, l));
check('세부 시트의 4행 머리글은 모두 위쪽 테두리가 있음', heads.filter(h => h.cells[4].some(c => c && c.s.bd?.[2] !== 't')).map(h => h.sheet), []);
check('택배비 시트의 칸 이름은 운임타입', at(heads.find(h => h.sheet.startsWith('parcel')), 'J4').v, '운임타입');
// 일별 파레트 보관비와 기타정산 (2027-01-02 사용자 양식)
const daily = [['2026-11-01', 0, 100, 0, 100], ['2026-11-02', 100, 0, 1, 99], ['2026-11-04', 90, 0, 90, 0]], dd = (item, more) => ({ item, daily, per_plt: 50, unit: 140, amount: 560, factor: 1, items: { 보관료: 560 }, ...more });
const ds = detailSheets('storage', '보관비', [dd('가'), dd('나', { factor: 2, amount: 1120 }), dd('다', { amount: 500 }), { item: '직접', manual: 1, amount: 10, items: {} }]), d1 = ds[0], v = (r, c) => d1.cells[r][c];
check('일별 보관비는 양식이 다른 시트, 나머지는 전과 같은 시트', ds.map(x => [x.sheet, Boolean(x.lead)]), [['보관비1', true], ['보관비2', false]]);
check('일별: 파레트 수·청구합계·배수·직접 정한 금액', [v(7, 8).v, v(7, 9).v, v(7, 16).v, v(4, 8).v, v(4, 15).v, v(4, 22).v, v(4, 2).v], [2, 280, 560, 560, 1120, 500, 2180]);
check('일별: 수식. 이어지지 않는 날의 전일재고는 값 그대로', [v(7, 7).fx, v(7, 8).fx, v(7, 9).fx, v(7, 16).fx, v(8, 4).fx, v(10, 4).fx, v(4, 2).fx], ['D7+E7-F7', 'IF(G7>0,ROUNDUP(G7/$I$2,0),0)', 'H7*($B$1+$B$2)', 'O7*($B$1+$B$2)*2', 'G7', null, 'H4+O4+V4']);
check('단가가 다르면 시트를 나눔', detailSheets('storage', '보관비', [dd('가'), dd('나', { unit: 150 })]).map(x => x.cells[2][2].v), [140, 150]);
const et = detailSheets('etc', '기타정산', [{ manual: 1, form: '패널티', date: '2026-11-03', recipient: '홍가상', goods: '상자', qty: 2, remark: '파손', note: '비고', amount: 100, items: {} }, { manual: 1, form: '야간비', amount: -30, items: {} }, { form: '기타', item: '검수', date: '2026-11-04', qty: 1, amount: 5, items: {} }])[0];
check('기타정산: 칸 순서', et.cells[6].slice(1, 10).map(x => x.v), [2, '2026-11-03', '패널티', '홍가상', '상자', 2, '파손', '비고', 100]);
check('기타정산: 왼쪽 합계 = 항목별 합계, 양식에 없는 항목은 줄을 더함', [et.cells[2][9].v, et.cells[2][12].v, et.cells[14][11].v, et.cells[14][12].v, et.cells[12][12].v, et.cells[5][5].v], [75, 75, '야간비', -30, 5, '검수']);
// 품목코드 칸 (2027-01-02 사용자)
const code = detailSheets('install', '설치비', [{ item: '의자', item_code: 'A-1', qty: 2, rate: 1, unit: 100, extra: 30, amount: 230, items: {} }, { item: '책상', qty: 1, rate: 1, unit: 50, amount: 50, items: {} }])[0], plain = detailSheets('install', '설치비', [{ item: '의자', qty: 2, rate: 1, unit: 100, amount: 200, items: {} }])[0];
check('설치비: 품목명 앞에 품목코드, 없는 자료는 양식 그대로', [code.cells[4].slice(15, 17).map(c => c.v), code.cells[5].slice(15, 17).map(c => c.v), code.cells[6][15].v, plain.cells[4][15].v, code.widths.length - plain.widths.length], [['품목코드', '품목명'], ['A-1', '의자'], '', '품목명', 1]);
check('설치비: 밀린 칸의 수식', [code.cells[5][24].fx, code.cells[2][24].fx, code.cells[2][24].v, plain.cells[5][23].fx], ['U5*V5*W5+S5', 'SUM(X5:X6)', 280, 'T5*U5*V5+R5']);
check('입출고비: 합친 칸도 밀림', detailSheets('handling', '입출고비', [{ item: '상자', item_code: 'B', qty: 1, unit: 5, amount: 5, items: {} }])[0].merges, ['B2:F2', 'B4:G4', 'H4:L4', 'M4:Q4']);
const both = detailSheets('storage', '보관비', [dd('가', { item_code: 'C-1' }), dd('나', { unit: 280, amount: 1120 })]);
check('일별: 품목코드 칸, 두 배 단가는 같은 시트에서 2를 곱함', [both.length, both[0].cells[1].slice(4, 7).map(c => c.v), both[0].cells[2].slice(4, 7).map(c => c.v), both[0].cells[7][16].fx, both[0].cells[4][15].v], [1, ['순번', '품목코드', '품목명'], [1, 'C-1', '가'], 'O7*($B$1+$B$2)*2', 1120]);
// 파레트로 청구하는 입출고비 (2027-01-02 사용자)
const mo = { handling_plt: true, per_plt: 50, qty: 101, charge_qty: 3, grade: '입출고비 · PLT', unit: 300, form: '입출고비', amount: 900, items: { 입출고비: 900 }, sheet: '입고Data', date: '2026-11-02' };
const ms = detailSheets('handling', '입출고비', [mo, { ...mo, sheet: '출고Data', type: '밀크런', works: [{ label: '작업비 · 단포장', qty: 3, unit: 100 }], amount: 1200, items: { 작업비: 300, 입출고비: 900 } }, { ...mo, note: '오출고', amount: 0, items: {} }, { manual: 1, form: '컨테이너', date: '2026-11-05', amount: 70, items: { 컨테이너: 70 } }]), m1 = ms[0].cells;
check('입출고비: 입고·출고를 한 장에, 단가1·단가2', [ms.length, ms[0].sheet, m1[7].slice(10, 20).map(c => c.v)], [1, '입출고비', [3, '입출고비', 'PLT', 300, 900, '작업비', '단포장', 100, 300, 1200]]);
const mm = detailSheets('handling', '입출고비', [{ ...mo, more: { recipient: '가상매장', address: '가상로 1' } }], [['recipient', '수취인'], ['address', '주소']])[0], gen = detailSheets('handling', '입출고비', [{ item: '상자', item_code: 'B', qty: 2, unit: 5, amount: 10, items: {}, more: { phone: '010-0000-1234' } }], [['phone', '연락처']])[0];
check('입출고비: 고른 칸은 품목명 앞에, 수식도 밀림', [mm.cells[5].slice(3, 7).map(c => c.v), mm.cells[6].slice(4, 6).map(c => c.v), mm.cells[6][12].fx, mm.cells[2][16].fx], [['센터명', '수취인', '주소', '품목명'], ['가상매장', '가상로 1'], 'ROUNDUP(K6/50,0)', 'SUM(P6:P27)']);
check('입출고비 양식: 고른 칸 다음에 품목코드', gen.cells[6].slice(5, 8).map(c => c.v), ['010-0000-1234', 'B', '상자']);
check('입출고비: 수식, 0원 줄은 값 그대로', [m1[7][10].fx, m1[7][14].fx, m1[7][18].fx, m1[7][19].fx, m1[8][14].fx, m1[8][14].v], ['ROUNDUP(I7/50,0)', 'J7*M7', 'J7*Q7', 'N7+R7', undefined, 0]);
check('입출고비: 합계와 항목별 합계', [m1[2][14].v, m1[2][18].v, m1[2][19].v, m1.slice(6, 11).map(r => [r[21].v, r[22].v])], [1870, 300, 2170, [['입출고비', 1800], ['컨테이너', 70], ['수작업비', 0], ['작업비', 300], ['청구합계', 2170]]]);
const mw = detailSheets('handling', '입출고비', [{ ...mo, way: '입고', fee: '입고비' }, { ...mo, way: '출고', fee: '출고비', kind: '기타' }, { ...mo, way: '출고', fee: '출고비' }])[0].cells;
check('입고비·출고비: 고른 구분대로 이름과 항목 합계', [mw.slice(6, 8).map(r => [r[6].v, r[11].v]), mw.slice(6, 8).map(r => [r[21].v, r[22].v])], [[['입고', '입고비'], ['출고', '출고비']], [['입고비', 900], ['출고비', 1800]]]);
// 영수증 시트 (2027-01-02 사용자): 앞 영수증이 끝난 행 + 3 에서 다음 것이 시작, 쪽 경계에 걸리면 다음 쪽으로
{
  globalThis.matchMedia ||= () => ({ matches: false, addEventListener() {} });
  const { receiptSheet } = await import('../www/assets/js/receipts.js');
  const pic = (w, h) => ({ url: 'blob:x', item: '지어낸 건', date: '', n: 1, w, h, blob: new Blob([new Uint8Array(3)], { type: 'image/png' }) });
  const sh = await receiptSheet([pic(600, 290), pic(400, 100), pic(1200, 1560), pic(50, 20)]);
  check('영수증 시작 행', sh.images.map(g => g.row - 1), [1, 15, 22, 55]);
  check('영수증 쪽 나눔', sh.rowBreaks, [21]);
  const many = await receiptSheet(Array.from({ length: 30 }, (_, i) => pic(300 + i * 37 % 500, 60 + i * 211 % 900)));
  const ends = many.images.map(g => g.row - 1 + Math.ceil(g.h / 26.8)), cuts = [0, ...many.rowBreaks, 1e9];
  check('늘 3행 뒤', many.images.slice(1).every((g, i) => g.row - 1 === ends[i] + 3), true);
  check('쪽에서 잘리지 않음', many.images.every((g, i) => { const p = cuts.findIndex(c => c >= g.row - 1); return ends[i] <= cuts[p] && ends[i] - cuts[p - 1] <= 41; }), true);
}
// 거래명세서 작성일: 정산월 1일 ~ 말일
{
  const { billSheet } = await import('../www/assets/js/settlement-sheets.js');
  const at = ym => billSheet({ from: {}, to: '', ym, supply: 0, vat: 0, total: 0, rows: [] }).cells[11][6].v;
  check('작성일', ['2026-12', '2027-02', '2028-02'].map(at), ['2026-12-1 ~ 2026-12-31', '2027-2-1 ~ 2027-2-28', '2028-2-1 ~ 2028-2-29']);
}
// 단계별 정산 내역 엑셀: 긴 글은 줄이지 않고 칸 안에서 자름
{
  const { text9 } = await import('../www/assets/js/xlsx.js');
  check('글자 9 칸', ['보관비', '161100000084', '가상 품목 500ml 20입', null].map(v => text9(v).s), ['cell9', 'long9', 'long9', 'cell9']);
}
// 도장 (204): 등록한 업체만, 첫 쪽에만
{
  const a = { from: { name: '가상물류(주)', ceo_name: '이가상' }, ym: '2026-12', items: Array.from({ length: 80 }, (_, i) => ({ code: `${i}`, name: '가상 품목', qty: i })) };
  const { pages } = await import('../www/assets/js/settlement-sheets.js');
  const count = s => pages(stockSheet({ ...a, stamp: s })).map(p => p.html.split('sf-st').length - 1);
  check('도장 없으면 그림 없음', count(null).every(n => n === 0), true);
  const got = count({ url: 'data:image/png;base64,AAAA', w: 200, h: 180 });
  check('도장은 첫 쪽에만', [got[0], got.slice(1).every(n => n === 0), got.length > 1], [1, true, true]);
}
console.log(bad ? `실패 ${bad}` : '모두 통과');
{ // 2027-01-02 사용자: 비고 칸 중간 줄 없음, 재고확인증 머리글 바탕색과 파란 선
  const { sh } = make({});
  check('정산서 비고 칸은 위·아래에만 줄', [22, 23, 24, 25, 26, 27].map(r => (sh.cells[r][14].s.bd || '----').slice(2)), ['t-', '--', '--', '--', '--', '-t']);
  const st = stockSheet({ from: { name: '가상물류', ceo_name: '이가상' }, ym: '2026-12', items: Array.from({ length: 10 }, (_, i) => ({ code: `A${i}`, name: '가상 품목', qty: i })) });
  check('재고확인증 머리글', [3, 4, 5, 6].map(c => [st.cells[13][c].v, st.cells[13][c].s.bg, st.cells[13][c].s.bd[2]]), ['순번', '품목코드', '품목명', '재고수량'].map(v => [v, 'D0CECE', 'b']));
  check('재고확인증은 적어도 15줄, 합계', [st.cells.length - 1, st.cells[11][6].v, st.cells[14][6].s.f], [28, 45, '#,##0']);
}
process.exit(bad ? 1 : 0);
