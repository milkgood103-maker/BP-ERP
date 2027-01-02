// 실행: node tests/choice-text.test.mjs  계약 단가 항목을 고르는 목록의 글. 값은 모두 지어낸 것
import assert from 'node:assert/strict';
import { choiceText } from '../www/assets/js/choice-text.js';

assert.equal(choiceText('파레트당 · 일별 기준', { price: '140원', note: '' }), '파레트당 · 일별 기준 · 140원');
assert.equal(choiceText('파레트당 · 일별기준', { price: '280원', note: '2단 적재 불가' }), '파레트당 · 일별기준 · 280원 · 2단 적재 불가');
assert.equal(choiceText('60-S-2164', { price: '2,164원', note: '' }), '60-S-2164');
assert.equal(choiceText('60-S-2164', { price: '2,464원', note: '' }), '60-S-2164 · 2,464원');
assert.equal(choiceText('가', { price: '', note: '비고' }), '가 · 비고');
assert.equal(choiceText('없는 항목', undefined), '없는 항목');
console.log('통과');
