// node tests/fixed-places.test.mjs  (이름·주소·코드·전화는 지어낸 값)
import { addressOf, placeBook, placeList, sameAddress, suggest } from '../www/assets/js/fixed-places.js';
import { drafts, groupMoves, mergeMoves, pairs } from '../www/assets/js/fixed-moves.js';
import { parseMoves } from '../www/assets/js/fixed-pallet.js';
let bad = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' → ' + JSON.stringify(got)}`); };
check('주소만 읽고 담당자·전화는 버림', [addressOf('11:가람 (부산)-(01000000000)경남 김해시 상동면 우계리 10-1'), addressOf('12:나루-광주-.(010-0000-0000)광주 광산구 진곡동 6'), addressOf('13:다온_LHC-홍길동(01000000000)강원 원주시 소초면 장양리 3'), addressOf('14:라온-홍길동'), addressOf(undefined)],
  ['경남 김해시 상동면 우계리 10-1', '광주 광산구 진곡동 6', '강원 원주시 소초면 장양리 3', '', '']);
check('주소 비교', [sameAddress('경남 김해시 상동면 우계리 10-1', '경상남도 김해시 상동면 우계리 10-1 (가람)'), sameAddress('경남 김해시 상동면 우계리 10-1', '경남 김해시 상동면 우계리 99'), sameAddress('경남 김해시 우계리 1', '경남 양산시 우계리 1'), sameAddress('', '경남')], [2, 1, 0, 0]);
const C = [{ id: 1, name: '가람 김해센터', address: '경남 김해시 상동면 우계로 5', alt: '경남 김해시 상동면 우계리 10-1', memo: '', active: 1 }, { id: 2, name: '물류 이천2', address: '경기 이천시 1', alt: '', memo: 'XHB2', active: 1 }, { id: 3, name: '가람(동명)', address: '', alt: '', memo: '', active: 1 }, { id: 4, name: '가람 옛 센터', address: '', alt: '', memo: '', active: 0 }];
check('추천: 주소', suggest({ name: '가람 (부산)', addr: '경남 김해시 상동면 우계리 10-1' }, C).map(x => [x.id, x.why]), [[1, '주소 같음']]);
check('추천: 센터 코드', suggest({ name: '물류-XHB2(EL유형)', addr: '' }, C).map(x => [x.id, x.why]), [[2, '센터 코드 같음']]);
check('추천: 이름', suggest({ name: '가람 (동명)', addr: '' }, C)[0].why, '이름 같음');
const H = ['상태', '상차지', '상차지명', '출하일자', '하차지', '하차지명', '유형', '수량', '비고', ''], r = (code, to, t, q) => ['승인', '1', '우리창고', '20270302', code, to, t, q, '', `${code}:${to}-(01000000000)경남 김해시 상동면 우계리 10-1`];
const file = parseMoves([H, r('11', '물류-XHB2(EL)', 'A', 3), r('12', '물류-XHB2(N)', 'B', 2), r('13', '가람', 'A', 1)]), rows = groupMoves(file, '2027-03');
check('곳 목록', placeList(file.rows).map(x => [x.key, x.side, x.rows, x.qty, x.addr]), [['c:1', ['상차지'], 3, 6, ''], ['c:11', ['하차지'], 1, 3, '경남 김해시 상동면 우계리 10-1'], ['c:12', ['하차지'], 1, 2, '경남 김해시 상동면 우계리 10-1'], ['c:13', ['하차지'], 1, 1, '경남 김해시 상동면 우계리 10-1']]);
check('저장할 줄에는 주소가 없음', JSON.stringify(rows).includes('김해'), false);
const find = placeBook([{ code: '11', name: '물류-XHB2(EL)', center_id: 2, center: '물류 이천2' }, { code: '12', name: '물류-XHB2(N)', center_id: 2, center: '물류 이천2' }, { code: '', name: '가람', center_id: 1, center: '가람 김해센터' }]);
check('코드로, 이름이 바뀌어도', [find('11', '새 이름')?.id, find('', '물류-XHB2 (EL)')?.id, find('99', '물류-XHB2(EL)'), find('13', '가람')?.id, find('', '모름')], [2, 2, null, 1, null]);
check('두 이름이 한 센터면 한 짝', pairs(rows, { A: 1, B: 1 }, { find }).map(x => [x.to, x.raws.to, x.total]), [['물류 이천2', ['물류-XHB2(EL)', '물류-XHB2(N)'], 5], ['가람 김해센터', ['가람'], 1]]);
const old = rows.map(({ toCode, fromCode, ...x }) => ({ ...x, customer: '바다' }));
check('코드 없이 저장한 줄도 고객사 그대로, 코드가 붙음', mergeMoves(old, rows, ['out']).map(x => [x.toCode, x.customer]), [['13', '바다'], ['11', '바다'], ['12', '바다']]);
const d = drafts(old);
check('저장 전', [d(old[0]), d({ ...old[0], customer: '하늘' }), d({ ...old[0], customer: '' })], [false, true, false]);
process.exit(bad ? 1 : 0);
