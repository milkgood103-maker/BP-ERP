// 실행: node tests/settle-address.test.mjs  정산 검증에서 보는 주소는 번지까지만. 주소는 모두 지어낸 값. 화면과 서버가 같은 결과인지도 봄 (php 필요)
import { execFileSync } from 'node:child_process';
import { isPhone, street } from '../www/assets/js/settle-import.js';

const list = [
  ['서울 가상구 가상로 12-3 101동 1203호', '서울 가상구 가상로 12-3'], ['경기도 가상시 가상구 가상대로102길 8, 시험빌딩 5층', '경기도 가상시 가상구 가상대로102길 8'],
  ['서울 가상구 가상로123번길 45(가상동)', '서울 가상구 가상로123번길 45'], ['서울 가상구 가상로 12길 5 지층', '서울 가상구 가상로 12길 5'], ['서울 종로구 종로3가 12', '서울 종로구 종로3가 12'],
  ['인천 가상구 가상동 123-4번지 가동 302호', '인천 가상구 가상동 123-4번지'], ['강원 가상군 가상면 가상리 산 12-1', '강원 가상군 가상면 가상리 산 12-1'], ['서울  가상구 가상로 지하 7 상가', '서울 가상구 가상로 지하 7'],
  ['서울 가상구 시험아파트 101동 1203호', '서울 가상구 시험아파트'], ['서울 가상구 시험아파트 101동 1203', '서울 가상구 시험아파트'], ['서울 가상구 시험빌라 가동 302', '서울 가상구 시험빌라'], ['서울 가상구 시험빌라 B동 302', '서울 가상구 시험빌라'],
  ['서울 010-1234-5678 부재시', '서울 *** 부재시'], ['부산', '부산'], ['', ''],
];
const php = JSON.parse(execFileSync('php', ['-r', `spl_autoload_register(function ($c) { require __DIR__ . '/app/src/' . str_replace('\\\\', '/', substr($c, 4)) . '.php'; }); echo json_encode(array_map([App\\Modules\\Settlement\\SettlementController::class, 'street'], json_decode(stream_get_contents(STDIN), true)));`.replace('__DIR__', JSON.stringify(process.cwd()))], { input: JSON.stringify(list.map(x => x[0])) }));
let bad = 0;
list.forEach(([raw, want], i) => { const js = street(raw), ok = js === want && php[i] === want; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${raw || '(빈칸)'}${ok ? '' : ` 화면 "${js}" 서버 "${php[i]}" ≠ "${want}"`}`); });
// 주문번호 칸의 전화번호: 휴대폰·유선·대표번호는 전화, 주문번호는 그대로. 화면과 서버가 같아야 함
const nos = [['010-0000-0000', 1], ['031-000-1234', 1], ['02)000-1234', 1], ['070-0000-1234', 1], ['0310001234', 1], ['1588-0000', 1], ['2610290436', 0], ['2611160021', 0], ['1511-0021', 0], ['26-1116-0021', 0], ['A031-000-1234', 0]];
const out = JSON.parse(execFileSync('php', ['-r', `spl_autoload_register(function ($c) { require ${JSON.stringify(process.cwd())} . '/app/src/' . str_replace('\\\\', '/', substr($c, 4)) . '.php'; }); $m = new ReflectionMethod('App\\Modules\\Settlement\\SettlementController', 'orderNo'); $m->setAccessible(true); echo json_encode(array_map(fn($n) => $m->invoke(null, ['order_no' => $n, 'recipient' => '가상']) !== $n, json_decode(stream_get_contents(STDIN), true)));`], { input: JSON.stringify(nos.map(x => x[0])) }));
nos.forEach(([no, want], i) => { const ok = isPhone(no) === !!want && out[i] === !!want; if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} 주문번호 칸 ${no}`); });
console.log(bad ? `실패 ${bad}` : '모두 통과');
process.exit(bad ? 1 : 0);
