// 실행: node tests/attendance-cal.test.mjs  (이름·시각은 모두 지어낸 값)
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window ??= globalThis; globalThis.document ??= { addEventListener() {}, querySelector: () => null, documentElement: { style: {} } }; globalThis.addEventListener ??= () => {};
const { addDays, dayBook, weekOf } = await import('../www/assets/js/attendance-cal.js');
let bad = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` → ${JSON.stringify(got)}`}`); };
const rec = (date, key, flags = [], more = {}) => ({ date, key, worker: key, company: '가', center: '원삼센터', flags, late: 0, early: 0, ot: 0, ...more });
const data = {
  holidays: ['2026-12-25'],
  items: [rec('2026-12-14', '하'), rec('2026-12-18', '나'), rec('2026-12-18', '다'), rec('2026-12-18', '라'), rec('2026-12-21', '나', ['late'], { late: 7 }), rec('2026-12-22', '나', ['half']), rec('2026-12-22', '다', ['no_out'], { center: '백암센터' }), rec('2026-12-25', '나', [], { ot: 60 }), rec('2026-12-28', '나', ['working'])],
  leaves: [{ date: '2026-12-21', key: '다', worker: '다', company: '가', kind: 'annual' }, { date: '2026-12-22', key: '나', worker: '나', company: '가', kind: 'half' }, { date: '2026-12-22', key: '라', worker: '라', company: '가', kind: 'absent' }, { date: '2026-12-18', key: '나', worker: '나', company: '가', kind: 'annual' }],
};
const days = ['2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-25', '2026-12-26', '2026-12-28'], keys = l => l.map(x => x.key).sort();
const b = dayBook(data, days, '2026-12-28');
check('주의 첫날은 일요일, 달을 넘어가는 날', [weekOf('2026-12-28'), weekOf('2026-12-27'), addDays('2026-12-31', 1), addDays('2027-03-01', -1)], ['2026-12-27', '2026-12-27', '2027-01-01', '2027-02-28']);
check('휴가인 사람은 기록 없음에서 빠짐', [keys(b['2026-12-21'].miss), keys(b['2026-12-21'].leave), keys(b['2026-12-21'].late)], [['라', '하'], ['다'], ['나']]);
check('앞 7일이 지난 사람은 기록 없음이 아님', keys(b['2026-12-22'].miss), []);
check('반차는 신청과 설문에 모두 있어도 한 번, 결근은 따로', [keys(b['2026-12-22'].leave), keys(b['2026-12-22'].absent), keys(b['2026-12-22'].needs)], [['나'], ['라'], ['다']]);
check('아무도 없는 날·휴일·토요일·오늘은 기록 없음을 내지 않음', ['2026-12-23', '2026-12-25', '2026-12-26', '2026-12-28'].map(d => b[d].miss.length), [0, 0, 0, 0]);
check('나온 날에 남은 연차는 세지 않음', b['2026-12-18'].leave.length, 0);
check('근무지로 고르면 휴가는 최근 근무지로', keys(dayBook(data, days, '2026-12-28', x => x.center === '백암센터')['2026-12-21'].leave), ['다']);
console.log(bad ? `${bad} 개 실패` : '모두 통과');
process.exit(bad ? 1 : 0);
