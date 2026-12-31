// 실행: node tests/crew.test.mjs  (금액·이름은 시험용 값). 식은 서버(CrewTest.php)와 같은 crew-cases.json 으로 견줌
import { readFileSync } from 'node:fs';
import { calc, cells, feeOf, fromLines, match, money, parse, whyNot } from '../www/assets/js/crew-calc.js';

let bad = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' → ' + JSON.stringify(got)}`); };
for (const c of JSON.parse(readFileSync(new URL('crew-cases.json', import.meta.url)))) check(c.name, calc(c.in), c.out);
check('금액 읽기', ['1,000', '', ' - ', '(1,000)', '△500', '-20', '12.6', '가'].map(money), [1000, 0, 0, -1000, -500, -20, 13, null]);
const H = '설치비\t지급누락\t비용지원\t취급하자\t추가비\t합계\t착불비\t수수료\t기타\t공급가액\t부가세\t기타소득세\t합계\t실지급';
const A = '02.가나다\t1,000,000\t\t50,000\t\t\t1,050,000\t300,000\t200,000\t\t850,000\t85,000\t\t935,000\t635,000', B = '16.라마바\t2,000,000\t\t\t\t\t2,000,000\t500,000\t400,000\t\t1,600,000\t\t-52,800\t1,547,200\t1,047,200';
const T = '합계\t3,000,000\t\t50,000\t\t\t3,050,000\t800,000\t600,000\t\t2,450,000\t85,000\t-52,800\t2,482,200\t1,682,200';
const brief = rows => parse(rows).map(x => [x.name, x.prepaid, x.support, x.cod, x.fee, x.tax, x.diff.length, x.bad.length]);
const want = [['02.가나다', 1000000, 50000, 300000, 200000, 'vat', 0, 0], ['16.라마바', 2000000, 0, 500000, 400000, 'income', 0, 0]];
check('이름 머리글 없이 복사한 표', brief(cells([H, A, B, T].join('\r\n'))), want);
check('이름 머리글까지 복사한 표', brief(cells(['설치팀\t' + H, A, B, T].join('\n'))), want);
const OLD = H.replace('설치비', '선불비').replace('추가비', '추가공제').replace('착불비', '착불비(기지급금)');
check('옛 이름 선불비·추가공제·착불비(기지급금)로 된 표', brief(cells([OLD, A, B, T].join('\n'))), want);
check('추가비를 새 이름과 옛 이름으로 읽음', [H, OLD].map(h => { const x = parse(cells([h, '02.가나다\t1,000,000\t\t\t\t30,000\t1,030,000'].join('\n')))[0]; return [x.extra, x.diff.length]; }), [[30000, 0], [30000, 0]]);
check('머리글 없는 표', brief(cells([A, B].join('\n'))), want);
check('순번 칸이 앞에 있는 표', brief(cells(['순번\t설치팀\t' + H, '1\t' + A, '2\t' + B, '\t' + T].join('\n'))), want);
check('표의 계산과 다르면 알림', parse(cells([H, A.replace('635,000', '535,000')].join('\n')))[0].diff, [{ k: 'pay', l: '실지급', want: 535000, mine: 635000 }]);
check('읽지 못한 칸', parse(cells([H, A.replace('300,000', '미정')].join('\n')))[0].bad, ['착불비']);
const teams = [{ id: 1, name: '02.가나다', full_name: '가나다' }, { id: 2, name: '05.라마바', full_name: '라마바' }, { id: 3, name: '사아자', full_name: '사아자' }, { id: 4, name: '07.김철', full_name: '김철' }, { id: 5, name: '08.김철', full_name: '김철' }];
check('이름으로 팀 찾기', ['02.가나다', '가나다', '02. 가나다', '9.사아자', '08.김철', '김철', '16.라마바', '없음'].map(x => match(x, teams)?.id ?? null), [1, 1, 1, 3, 5, null, null, null]);
const co = [{ name: '가온', full_name: '(주)가온물류' }, { name: '나래', full_name: '나래' }, { name: '나래', full_name: '나래설치' }], no = [{ name: '다온', full_name: '다온상사', why: '구분에 협력사가 없음' }];
check('소속사를 못 고른 까닭', ['다온', '(주)다온상사', '나래', '가온물', '라온'].map(x => whyNot(x, co, no)).map(x => ['고를 수 없습니다', '이름이 같은', '비슷한', '등록되지 않은'].findIndex(w => x.includes(w))), [0, 0, 1, 2, 3]);
// 수수료 = 설치금액 × 수수료율 (12-31). CrewTest.php 와 같은 값
check('수수료율로 수수료 계산', [[1000000, 13], [333333, 12.5], [150, 1], [-150, 1], [1234567, 0], [99999, 13.333]].map(([a, r]) => feeOf(a, r)), [130000, 41667, 2, -2, 0, 13333]);
check('고객사별 내역의 합계', fromLines([{ amount: 1000, fee: 130 }, { amount: 500, fee: 50 }]), { prepaid: 1500, fee: 180 });
process.exit(bad ? 1 : 0);
