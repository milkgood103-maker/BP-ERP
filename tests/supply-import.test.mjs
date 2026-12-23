// 실행: node tests/supply-import.test.mjs  (사람·금액은 지어낸 값)
import * as S from '../www/assets/js/supply-import.js';

let bad = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`}`); bad += ok ? 0 : 1; };
const H = ['순번', '구매요청일', '센터명', '신청자', '청구처', '품목명', '수량', '비고', '구매 URL', '', '구매일', '쇼핑몰', '수량', '구매가액', '배송비', '청구합계', '개당 단가', '비고'];
const R = (...x) => ['1', ...x];
const book = [{ name: '전체', rows: [['월별', '46143']] }, { name: '9월', rows: [['', '', '합계'], [], ['비품 요청 내역'], H,
  R('2026/09/01(화)', '박곡리센터', '홍길동', 'BP_아껴써라', '종이컵', '1.0', '', '', '', '46267', '네이버쇼핑', '1000', '7990', '3000', '10990', '10.99', ''),
  R('46267', '원삼센터', '홍길동', '가나앤코', '라벨', '5', '3102.0', '빅원 랩 8박스', '', '', '', '', '', '', '', '', '도착했어요'),
  R('46267', '원삼센터', '홍길동', '가나엔코', '라벨', '', '', 'https://example.com/a?b=1', '', '', '네이버쇼핑', '', '', '-', '', '', ''),
  R('46267', '원삼센터', '홍길동', 'BP_아껴써라', '쓰레기통', '1', '', '', '', '', '', '', '', '', '', '', '구매 탈락'),
  R('46267', '원삼센터', '홍길동', 'BP_아껴써라', '쓰레기통', '1', '', '', '', '', '', '', '', '', '', '', ''),
  R('', '원삼센터', '홍길동', 'BP_아껴써라', '우비', '1'), ['7'] ] },
  { name: '마스터', rows: [['구매요청일', '센터명', '신청자', '청구처', '품목명', '중복', '쇼핑몰명'], ['46267', '원삼센터', '홍길동', 'BP_아껴써라', '종이컵', '-', '박스몰']] }];
const { rows, bad: miss } = S.parseSupplies(book);
check('줄 수와 빠진 줄 (마스터 탭은 안 읽음)', [rows.length, miss], [5, ['9월 10행: 구매요청일 없음']]);
check('날짜 두 가지', [rows[0].asked_on, rows[0].bought_on], ['2026-09-01', '2026-09-02']);
check('요청 수량과 구매 수량을 따로', [rows[0].qty, rows[0].buy_qty, rows[0].price, rows[0].shipping], [1, 1000, 7990, 3000]);
check('상태', rows.map(r => r.status), ['arrived', 'arrived', 'wait', 'rejected', 'wait']);
check('주소 칸의 글은 비고로, 주소만 주소로', [rows[1].note, rows[1].url, rows[2].url], ['3102 / 빅원 랩 8박스', '', 'https://example.com/a?b=1']);
check('구매 전 줄의 쇼핑몰은 버림', rows[2].shop, '');
check('똑같은 줄은 순서로 구분', rows.slice(3).map(r => r.n), [0, 1]);
check('청구처: 당사·고객사·이름만', S.guessBills(['BP_아껴써라', '가나앤코', '가나엔코', '없는곳'], [{ id: 7, name: '가나엔코' }]), { BP_아껴써라: '', 가나앤코: '7', 가나엔코: '7', 없는곳: 'name:없는곳' });
check('거래처에 없으면 한 이름으로 모음', S.guessBills(['가나앤코', '가나엔코'], []), { 가나앤코: 'name:가나엔코', 가나엔코: 'name:가나엔코' });
check('예전 센터 이름', [S.guessCenter('박곡리센터'), S.guessCenter('원삼센터')], ['백암센터', '원삼센터']);
process.exit(bad ? 1 : 0);
