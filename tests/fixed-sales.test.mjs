// node tests/fixed-sales.test.mjs (지어낸 값)
import assert from 'node:assert/strict';
import { amountOf, fromCosts, isBlank, sendState, sumSales } from '../www/assets/js/fixed-sales.js';

assert.equal(amountOf({ price: '380,000', qty: '2' }), 760000); assert.equal(amountOf({ price: 1000, qty: '' }), 1000); assert.equal(amountOf({ price: 333, qty: 1.5 }), 500);
assert.ok(isBlank({ customer: ' ', qty: 1 })); assert.ok(!isBlank({ customer: '가', qty: 1 }));
// 같은 품목·단가는 모으고, 포함가는 공급가로, 단가 없는 줄은 뺌
const got = fromCosts([{ category: '지게차', item: '리치', price: 380000, qty: 1 }, { category: '지게차', item: '리치', price: '380,000', qty: 2 }, { category: '지게차', item: '리치', price: 410000, qty: 1 }, { category: '식대', price: 11000, qty: 10, tax: 'in' }, { category: '기타', item: '빈칸', price: '' }]);
assert.deepEqual(got.map(r => [r.item, r.qty, r.price]), [['리치', 3, 380000], ['리치', 1, 410000], ['식대', 10, 10000]]);
const pal = [{ category: '파레트', item: '보관료', fee: 'yard', price: 300, qty: 1 }, { category: '파레트', item: '출고비', fee: 'trans', price: 200, qty: 1 }];
assert.equal(sumSales(fromCosts(pal)), 500); assert.equal(sumSales(fromCosts(pal, true)), 300);
assert.deepEqual([[0, { n: 0 }], [5, { n: 0 }], [5, { n: 1, won: 4, live: 0 }], [5, { n: 1, won: 5, live: 0 }], [5, { n: 2, won: 5, live: 2 }], [0, { n: 1, won: 5, live: 0 }]].map(([w, s]) => sendState(w, s)), ['', 'wait', 'stale', 'sent', 'done', 'stale']);
console.log('fixed-sales ok');
