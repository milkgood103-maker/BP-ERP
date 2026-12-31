// node tests/fixed-year.test.mjs (지어낸 값)
import assert from 'node:assert/strict';
import { deltaText, prevMonth, yearDelta } from '../www/assets/js/fixed-year.js';

assert.equal(prevMonth('2026-01'), '2025-12'); assert.equal(prevMonth('2026-12'), '2026-11');
const cat = (k, ym, won) => ({ k, name: k, ym, won }), q = (category, k, ym, won = 1) => ({ category, k, firm: `업체${k}`, ym, won });
const d = yearDelta({
  categories: [cat('식대', '2025-12', 100), cat('식대', '2026-01', 150), cat('식대', '2026-02', 120), cat('지게차', '2026-02', 300), cat('식대', '2026-03', 120), cat('지게차', '2026-03', 330), cat('식대', '2026-04', 60), cat('지게차', '2026-04', 0), cat('식대', '2026-06', 60), cat('식대', '2026-07', 90)],
  fees: [{ k: '식대', fee: 'a', ym: '2026-02', won: 50 }, { k: '식대', fee: 'a', ym: '2026-03', won: 25 }],
  qty: [q('식대', 1, '2025-12'), q('식대', 1, '2026-01'), q('식대', 1, '2026-02'), q('지게차', 2, '2026-02'), q('식대', 1, '2026-03'), q('지게차', 2, '2026-03'), q('식대', 1, '2026-04'), q('지게차', 2, '2026-04', 0), q('식대', 1, '2026-06'), q('식대', 1, '2026-07'), q('식대', 3, '2026-07')],
});
// 1월은 지난해 12월과 견줌
assert.deepEqual(d.category('식대', '2026-01'), { pct: 50 }); assert.deepEqual(d.total('2026-01'), { pct: 50 });
assert.deepEqual(d.category('식대', '2026-02'), { pct: -20 });
// 바로 앞달에 없으면 빈칸, 합계는 구분이 다르다고 알림
assert.equal(d.category('지게차', '2026-02'), null); assert.equal(d.total('2026-02').skip, '구분 다름'); assert.match(d.total('2026-02').why, /지게차 지난달 없음/);
assert.equal(d.category('지게차', '2026-03').pct, 10); assert.ok(Math.abs(d.total('2026-03').pct - 30 / 420 * 100) < 1e-9);
assert.deepEqual(d.fee('식대', 'a', '2026-03'), { pct: -50 }); assert.equal(d.fee('식대', 'a', '2026-02'), null);
// 정산서가 아직 없는 달(0원)은 -100%로 보이지 않음
assert.equal(d.category('지게차', '2026-04'), null); assert.equal(d.category('지게차', '2026-05'), null); assert.match(d.total('2026-04').why, /지게차 이번 달 없음/); assert.equal(d.total('2026-05'), null);
assert.equal(d.category('식대', '2026-06'), null);
// 업체가 늘어난 달
assert.equal(d.category('식대', '2026-07').skip, '업체 다름'); assert.equal(d.total('2026-07').skip, '업체 다름');
assert.deepEqual([1.83, -20, 319.6, 0.04, -0.06, 2000, -99.97].map(deltaText), ['▲ 1.8%', '▼ 20%', '▲ 320%', '0%', '▼ 0.1%', '▲ 2,000%', '▼ 99.9%']);
console.log('fixed-year ok');
