// node tests/rate-rules.test.mjs
import assert from 'node:assert/strict';
import { arrange, DEFAULTS, firstOf, saleOf, targetOf } from '../www/assets/js/rate-rules.js';
// 12-21 규칙과 같은 값 (예전 식: ceil(고객사 × 985 / 500000) × 500)
for (let v = 0; v <= 2000000; v += 500) assert.equal(firstOf(v), v ? Math.ceil(v * 985 / 500000) * 500 : 0);
assert.equal(targetOf(130000), 150000); assert.equal(saleOf(130000), 150000); assert.equal(targetOf(0), 0);
assert.equal(saleOf(130000, { ...DEFAULTS, sale: 'none' }), 0);
assert.equal(saleOf(130000, { ...DEFAULTS, sale: 'add', sale_add: 30000 }), 160000);
assert.equal(firstOf(150000, { ...DEFAULTS, first_round: 'down' }), 147500);
assert.equal(firstOf(150000, { ...DEFAULTS, first_pct: 98.33, first_unit: 1000, first_round: 'near' }), 147000);
const R = (id, origin, sido, sigungu, dong = '', x = {}) => ({ id, origin, dest_sido: sido, dest_sigungu: sigungu, dest_dong: dong, destination: `${sido} ${sigungu} ${dong}`.trim(), waypoints: [], ...x });
const rows = [R(1, '백암센터', '서울', '강남구'), R(2, '원삼센터', '전남', '여수시'), R(3, '원삼센터', '경기', '가평군', '설악면'), R(4, '원삼센터', '경기', '가평군'),
  R(5, '원삼센터', '서울', '강남구'), R(6, '원삼센터', '경기', '용인시 처인구', '백암면'), R(7, '원삼센터', '경기', '용인시 기흥구'), R(8, '원삼센터', '강원', '춘천시'),
  R(9, '원삼센터', '경기', '가평군', '', { customer_id: 1, customer_name: '가' }), R(10, '원삼센터', '인천', '서구'), R(11, '원삼센터', '세종', '')];
const a = arrange(rows);
assert.deepEqual(a.filter(x => x.row).map(x => x.row.id), [5, 4, 9, 3, 7, 6, 10, 8, 11, 2, 1]);
assert.deepEqual(a.filter(x => x.type === 'child').map(x => x.row.id), [3, 7, 6]);
assert.deepEqual(a.filter(x => x.type === 'head2').map(x => x.city), ['용인시']);
assert.deepEqual(a.filter(x => x.type === 'head').map(x => `${x.origin} ${x.sido} ${x.count}`)[1], '원삼센터 경기 5');
console.log('rate-rules ok');
