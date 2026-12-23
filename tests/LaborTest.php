<?php
// 실행: php tests/LaborTest.php  (단가는 시험용 값)
declare(strict_types=1);
date_default_timezone_set('Asia/Seoul');
require dirname(__DIR__) . '/app/src/Modules/Outsource/LaborCalc.php';

use App\Modules\Outsource\LaborCalc;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got === $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}
$both = ['center' => '백암센터', 'sale' => 1, 'sell_pay' => 150000, 'sell_meal' => 8000, 'buy_pay' => 120000, 'buy_meal' => 7000];
check('매출·매입 센터', LaborCalc::money($both, 2.5), ['sell' => 395000, 'buy' => 317500, 'gain' => 77500]);
check('매입만 있는 센터는 청구 단가가 있어도 매출 0', LaborCalc::money(['sale' => 0] + $both, 1), ['sell' => 0, 'buy' => 127000, 'gain' => -127000]);
check('소속이 없으면 임시직', [LaborCalc::skip(null, null, null), LaborCalc::skip(null, null, '없음')], [null, null]);
check('임시직이 아닌 사람', [LaborCalc::skip(null, null, '가회사'), LaborCalc::skip(null, '직원 등록', null)], ['소속 가회사', '직원 등록']);
check('화면에서 정한 것이 먼저', [LaborCalc::skip('in', '직원 등록', '가회사'), LaborCalc::skip('out', null, null)], [null, '직접 뺌']);
$d = fn(string $on, array $x = []) => $x + ['date' => $on, 'in' => '08:00', 'out' => '17:00', 'ot' => 0, 'flags' => []];
check('하루에서 확인할 것', [LaborCalc::warn($d('2026-12-01', ['ot' => 90]), '2026-12-10'), LaborCalc::warn($d('2026-12-02', ['out' => null]), '2026-12-10'), LaborCalc::warn($d('2026-12-10', ['out' => null]), '2026-12-10')], [['신청한 연장 1.5시간은 금액에 없음'], ['퇴근 기록 없음'], []]);
// 2026-12-21(월) ~ 26(토), 20·27일은 일요일
check('월~토는 그 주 토요일, 일요일은 다음 토요일', array_map([LaborCalc::class, 'due'], ['2026-12-20', '2026-12-21', '2026-12-26', '2026-12-27', '2026-12-31']), ['2026-12-26', '2026-12-26', '2026-12-26', '2027-01-02', '2027-01-02']);
$st = fn(int $buy, int $paid, string $due) => LaborCalc::state($buy, $paid, $due, '2026-12-23');
check('지급 상태', [$st(100, 0, '2026-12-19'), $st(100, 40, '2026-12-19'), $st(100, 100, '2026-12-19'), $st(100, 0, '2026-12-26'), $st(0, 0, '2026-12-19')], ['unpaid', 'part', 'paid', 'wait', 'none']);
$row = fn(?int $s) => ['center' => '백암센터', 'supplier_id' => $s];
$two = [$row(1), $row(2)];
check('보낸 곳이 하나면 사람을 정하지 않아도 됨', [LaborCalc::pick([$row(1)], null), LaborCalc::pick([$row(null)], 2)], [$row(1), $row(null)]);
check('보낸 곳이 둘이면 사람마다 정한 줄', [LaborCalc::pick($two, 2), LaborCalc::pick($two, null), LaborCalc::pick($two, 3)], [$row(2), null, null]);
$u = LaborCalc::upgrade(['rules' => [['center' => '백암센터', 'job' => null, 'sale' => 1, 'sell' => 100, 'buy' => 90]], 'people' => ['가']]);
check('v204 설정 읽기', [$u['rules'][0]['sell_pay'], $u['rules'][0]['buy_pay'], $u['rules'][0]['buy_meal'], $u['pick']], [100, 90, 0, ['가' => 'in']]);
check('증빙 없는 지급액', LaborCalc::paid([['amount' => 100, 'proof' => 'tax'], ['amount' => 50, 'proof' => 'none']]), ['total' => 150, 'none' => 50]);
exit($fail ? 1 : 0);
