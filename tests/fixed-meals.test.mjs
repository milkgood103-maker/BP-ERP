// node tests/fixed-meals.test.mjs (지어낸 값)
import assert from 'node:assert/strict';
import { amounts, compareMeals, mealLines, parseMeals } from '../www/assets/js/fixed-meals.js';

const serial = d => String((Date.UTC(2026, 11, d) - Date.UTC(1899, 11, 30)) / 864e5);
const HEAD = ['일 자', '중식인원', '석식인원', '총 원', '단 가', '공급가', '합 계'];
const sheet = (list, foot = []) => [['거래명세서'], HEAD, ...list.map(([d, l, e = '']) => [serial(d), l, e, l, '7,000', '', '']), ['계', '', '', '', '', '', ''], ...foot];
const good = sheet([[1, 5], [2, 6], [3, 4], [4, ''], [5, 0], [31, 3, 2]], [['', '', '', '', '공급가액', 140000], ['', '', '', '', '부가세(10%)', '', ''], ['', '', '', '', '총액', 154000]]);

// 숨긴 시트는 보지 않음
let r = parseMeals([{ name: '옛', hidden: true, rows: sheet([[1, 99]]) }, { name: '이번', hidden: false, rows: good }], '2026-12').ok;
assert.equal(r.days[1].lunch, 5); assert.equal(r.days[31].dinner, 2); assert.equal(r.supply, 140000); assert.equal(r.total, 154000);
assert.deepEqual(amounts(r), { won: 140000, tax: 'add', ok: true });
assert.deepEqual(amounts({ ...r, supply: 127273, total: 140000 }).tax, 'in');
assert.match(parseMeals([{ rows: good }], '2026-11').error, /2026-12/);
assert.equal(parseMeals([{ rows: [['품목', '수량'], ['복합기', 1]] }], '2026-12'), null);
assert.match(parseMeals([{ rows: good }, { rows: good }], '2026-12').error, /여러 장/);
assert.equal(parseMeals([{ rows: [['날짜', '식수', '단가'], ['12월 3일', '8명', '7000원'], ['4일(금)', 9, 7000]] }], '2026-12').ok.days[4].lunch, 9);

const p = (d, kind, n = 1, eat = true) => Array.from({ length: n }, () => ({ d, kind, eat }));
const att = { off: [5, 6], today: '2026-12-30', people: [...p(1, 'regular', 2), ...p(1, 'temp'), ...p(1, 'foreign', 4, false), ...p(2, 'outsource', 3), ...p(3, 'regular', 3), ...p(3, 'night', 1, false), ...p(5, 'regular', 2), ...p(31, 'regular', 9)] };
const data = { stmt: r, rule: { center: '가', extra: 2 }, adj: {} };
let c = compareMeals(data, att, '2026-12');
// 5일은 토요일: 출근한 사람이 있어도 식수 0
assert.deepEqual(c.days.slice(0, 5).map(d => [d.want, d.diff, d.state]), [[5, 0, 'ok'], [5, -1, 'over'], [5, 1, 'under'], [0, 0, 'none'], [0, 0, 'none']]);
assert.equal(c.days[30].state, 'wait');
assert.deepEqual([c.sum.over, c.sum.overWon, c.sum.under, c.sum.underWon, c.sum.bad, c.sum.stmt, c.sum.want], [1, 7000, 1, 7000, 2, 15, 15]);
c = compareMeals({ ...data, adj: { 3: 1, 5: 2 } }, att, '2026-12');
assert.deepEqual([c.days[2].state, c.days[4].want], ['ok', 0]);
// 쉬는 날에 청구되면 모두 차이
c = compareMeals({ ...data, stmt: { days: { 5: { lunch: 4, price: 7000 } } } }, att, '2026-12');
assert.deepEqual([c.days[4].state, c.days[4].diff], ['over', -4]);

// 출근 기록이 한 건도 없는 평일은 차이가 아니라 "근태 기록 없음". 인원을 직접 적으면 비교
const gone = { ...att, people: att.people.filter(x => x.d !== 2) };
c = compareMeals(data, gone, '2026-12');
assert.deepEqual([c.days[1].state, c.sum.blank, c.sum.blankMeals, c.sum.over, c.sum.stmt], ['blank', 1, 6, 0, 9]);
c = compareMeals({ ...data, adj: { 2: 4 } }, gone, '2026-12');
assert.deepEqual([c.days[1].state, c.days[1].diff, c.sum.blank], ['over', -2, 0]);

assert.deepEqual(mealLines(r, '가센터').map(l => [l.item, l.qty, l.price, l.tax, l.center]), [['중식', 18, 7000, 'add', '가센터'], ['석식', 2, 7000, 'add', '가센터']]);
console.log('fixed-meals ok');
