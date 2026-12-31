// node tests/fixed-quotes.test.mjs
import { compare, groupQuotes, lineKey, linkKeys, quoteList, sameFirm, words } from '../www/assets/js/fixed-quotes.js';

let bad = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' → ' + JSON.stringify(got)}`); };
const q = (ref, price, x = {}) => ({ id: 1, quote_id: 1, ref, mine: true, category: '지게차', item: '전동 리치', spec: '1.5톤', unit: '대/월', price, quote_date: '2026-10-01', valid_until: null, ...x });
const l = (x = {}) => ({ category: '지게차', item: '전동 1.5톤 리치', unit: '개', price: '360,000', tax: 'add', ...x });
const run = (line, items, links = {}, ym = '2026-12') => { const r = compare(line, groupQuotes(items, ym), links); return [r.state, r.price, r.diff]; };

check('낱말: 순서·톤 표기·임대', words('리치 임대 1.5T 전동').sort(), ['1.5톤', '리치', '전동']);
check('이름 순서와 단위 표기가 달라도 맞음', run(l(), [q('a', 350000)]), ['match', 350000, 10000]);
check('톤수가 다르면 안 맞음', run(l(), [q('a', 350000, { spec: '2.5톤' })]), ['pick', undefined, undefined]);
check('메모가 무엇이든 맞음', run(l({ unit: '11월 신규 투입' }), [q('a', 350000)]), ['match', 350000, 10000]);
check('메모를 바꿔도 고른 견적은 그대로', run(l({ unit: '교체' }), [q('b', 340000, { mine: false })], { [lineKey(l())]: 'b' }), ['match', 340000, 20000]);
check('월·일 견적이 둘 다 있으면 직원이 고름', run(l(), [q('a', 350000), q('b', 20000, { unit: '대/일' })]), ['pick', undefined, undefined]);
check('다른 업체 견적은 저절로 안 맞음', run(l(), [q('a', 350000, { mine: false })]), ['pick', undefined, undefined]);
check('맞는 것이 둘이면 직원이 고름', run(l(), [q('a', 1), q('b', 2)]), ['pick', undefined, undefined]);
check('견적이 없음', run(l(), [q('a', 1, { mine: false, category: '택배비' })]), ['none', undefined, undefined]);
check('직접 고른 것이 먼저', run(l(), [q('a', 350000), q('b', 340000, { mine: false })], { [lineKey(l())]: 'b' }), ['match', 340000, 20000]);
check('비교 안 함', run(l(), [q('a', 350000)], { [lineKey(l())]: '' }), ['off', undefined, undefined]);
check('부가세 포함 단가는 1.1로 나눔', run(l({ price: 385000, tax: 'in' }), [q('a', 350000)]), ['match', 350000, 0]);
check('단가를 안 적음', run(l({ price: '' }), [q('a', 350000)]), ['match', 350000, null]);
const two = [q('a', 370000, { quote_id: 3, quote_date: '2027-01-05' }), q('a', 350000, { quote_id: 2, quote_date: '2026-11-01' }), q('a', 330000)];
check('그 달까지 받은 가장 최근 견적', [run(l(), two)[1], run(l(), two, {}, '2027-01')[1], run(l(), two, {}, '2026-10')[1], run(l(), two, {}, '2026-08')[1]], [350000, 370000, 330000, 330000]);
check('조건이 여럿이면 같은 단가, 없으면 낮은 단가', [run(l(), [q('a', 380000), q('a', 360000)]), run(l(), [q('a', 380000), q('a', 350000)])], [['match', 360000, 0], ['match', 350000, 10000]]);
check('기한 지남은 그 달 기준', [groupQuotes([q('a', 1, { valid_until: '2026-11-30' })], '2026-12')[0].expired, groupQuotes([q('a', 1, { valid_until: '2026-11-30' })], '2026-11')[0].expired], [true, false]);
check('이름이 이어지는 업체', [sameFirm('KPP_지게차', 'KPP'), sameFirm('KPP_지게차', '대한지게차(주)'), sameFirm('KPP', '')], [true, false, false]);
const g = (ref, x) => groupQuotes([q(ref, 1, { vendor: '다른곳', mine: false, ...x })], '2026-12')[0], pickList = (gs, used) => { const r = quoteList(gs, 'KPP_지게차', '지게차', used); return [r.from, r.list.map(x => x.ref).join('')]; };
check('견적 품목: 이 업체 것과 맞춘 것', pickList([g('a', { mine: true }), g('b', {}), g('c', {})], ['c']), ['mine', 'ca']);
check('견적 품목: 없으면 이름이 이어지는 곳, 그다음 같은 구분', [pickList([g('a', { vendor: 'KPP' }), g('b', {})]), pickList([g('b', {}), g('c', { category: '택배비' })]), pickList([g('c', { category: '택배비' })])], [['near', 'a'], ['kind', 'b'], ['none', '']]);
check('명세서 이름 붙여 쓰기', run(l({ item: '전동1.5톤리치' }), [q('a', 350000)]), ['match', 350000, 10000]);
check('단가가 꼭 맞는 다른 견적이 있으면 직원이 고름', run(l({ item: '전동2톤리치', price: 380000 }), [q('a', 410000, { spec: '2톤' }), q('b', 380000, { spec: '1.8톤' })]), ['pick', undefined, undefined]);
const u = (serial, price) => l({ item: '전동2톤리치', serial, price }), key2 = lineKey(u('', 0));
check('기억: 단가가 모두 같으면 이름으로', linkKeys(u('A', 1), [u('A', 1), u('', 1)]), [key2, `${key2}|#a`]);
check('기억: 단가가 다르면 같은 단가의 S/N 으로', linkKeys(u('A', 1), [u('A', 1), u('B', 1), u('C', 2)]), [`${key2}|#a`, `${key2}|#b`]);
check('기억: 단가가 다른데 S/N 이 없으면 못 나눔', linkKeys(u('', 1), [u('', 1), u('C', 2)]), null);
check('S/N 으로 고른 것이 이름보다 먼저', run(u('A', 380000), [q('a', 410000), q('b', 380000)], { [key2]: 'a', [`${key2}|#a`]: 'b' }), ['match', 380000, 0]);
process.exit(bad ? 1 : 0);
