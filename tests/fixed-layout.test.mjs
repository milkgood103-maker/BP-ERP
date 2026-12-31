// node tests/fixed-layout.test.mjs
import { BASE, layoutOf, nextExtra, splitRows, term, visible, withSpec } from '../www/assets/js/fixed-layout.js';

let bad = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' → ' + JSON.stringify(got)}`); };
const names = (lay, rows = [{ qty: 1 }]) => visible(lay, rows).map(c => c.name);
const mine = { category: '지게차', columns: [{ k: 'item', name: '장비명', on: 1 }, { k: 'x1', name: '모델', on: 1 }, { k: 'price', name: '월 임대료', on: 0 }, { k: 'zz', name: '모르는 칸', on: 1 }, { k: 'item', name: '두 번', on: 1 }] };
check('저장한 것이 없으면 기본', names(layoutOf(null)), ['센터명', '구분', '품목명', '수량', '메모', '단가', '부가세', '공급가', '비고']);
check('순서·이름, 단가는 못 숨김, 모르는 칸·겹친 칸은 버림', names(layoutOf(mine)), ['장비명', '모델', '월 임대료']);
check('빠진 기본 칸은 숨긴 채 남음', layoutOf(mine).columns.length, BASE.length + 1);
check('수량이 1이 아니면 숨겨도 보임', names(layoutOf(mine), [{ qty: '2' }]).includes('수량'), true);
check('부가세 포함이면 숨겨도 보임', names(layoutOf(mine), [{ qty: 1, tax: 'in' }]).includes('부가세'), true);
check('구분이 다르면 숨겨도 보임', names(layoutOf(mine), [{ qty: 1 }, { qty: 1, category: '파레트' }]).includes('구분'), true);
check('다음 더할 칸', nextExtra(layoutOf(mine).columns), 'x2');
check('모델은 품목 뒤에', withSpec({ item: '리치', extra: { x1: '1.5톤' } }, layoutOf(mine)).item, '리치 1.5톤');
check('전에 저장한 "단위"는 메모로', layoutOf({ columns: [{ k: 'unit', name: '단위', on: 1 }] }).columns[0].name, '메모');
check('지게차는 명세서 양식', names(layoutOf(null, '지게차')), ['센터명', '품목명', 'S/N', '시작일', '종료일', '금액', '비고']);
check('묶어 적은 달은 수량도 보임', names(layoutOf(null, '지게차'), [{ qty: 4 }]).includes('수량'), true);
check('대마다 나누기', splitRows([{ item: 'a', qty: '3', serial: 'S1' }, { item: 'b', qty: 1 }, { item: 'c', qty: 1.5 }]).map(x => [x.item, x.qty, x.serial]), [['a', 1, 'S1'], ['a', 1, ''], ['a', 1, ''], ['b', 1, undefined], ['c', 1.5, undefined]]);
check('임대 기간', [term('2026-11-30', '2026-12'), term('2026-12-31', '2026-12'), term('2028-04-30', '2026-12'), term('', '2026-12')], ['over', 'soon', '', '']);
process.exit(bad ? 1 : 0);
