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
    $ok = $got == $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}
$rule = ['center' => '백암센터', 'job' => null, 'sale' => 1, 'unit' => 'day', 'sell' => 150000, 'sell_ot' => 20000, 'buy' => 120000, 'buy_ot' => 15000];
$only = ['center' => '원삼센터', 'sale' => 0, 'unit' => 'hour', 'buy' => 12000] + $rule;
check('매출·매입 센터', LaborCalc::money($rule, ['days' => 3, 'hours' => 24, 'ot' => 1.5]), ['sell' => 480000, 'buy' => 382500, 'gain' => 97500]);
check('매입만 있는 센터', LaborCalc::money($only, ['days' => 1, 'hours' => 8, 'ot' => 0]), ['sell' => 0, 'buy' => 96000, 'gain' => -96000]);
$rules = [$rule, ['job' => '리퍼실'] + $rule, $only];
check('업무까지 맞는 설정 먼저', [LaborCalc::match($rules, '백암센터', '리퍼실'), LaborCalc::match($rules, '백암센터', '피킹'), LaborCalc::match($rules, '박곡리센터', null)], [1, 0, null]);
$d = fn(string $on, array $x = []) => $x + ['date' => $on, 'in' => '08:00', 'out' => '17:00', 'work' => 480, 'ot' => 0, 'over' => 0, 'flags' => []];
$h = LaborCalc::hours([$d('2026-12-01', ['ot' => 86, 'work' => 566]), $d('2026-12-02', ['out' => null, 'work' => null]), $d('2026-12-03', ['over' => 60])], '2026-12-10');
check('근태로 세기', $h['qty'], ['days' => 3, 'hours' => 16, 'ot' => 1.5]);
check('확인할 것', $h['warn'], ['출근이나 퇴근 기록을 확인할 날 12/2', '신청하지 않은 연장 1시간은 넣지 않음']);
check('증빙 없는 지급액', LaborCalc::paid([['amount' => 100, 'proof' => 'tax'], ['amount' => 50, 'proof' => 'none']]), ['total' => 150, 'none' => 50]);
exit($fail ? 1 : 0);
