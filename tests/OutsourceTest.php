<?php
// 실행: php tests/OutsourceTest.php  (이름은 넣지 않음. 단가와 시간은 도급사 정산서 양식의 식을 확인하는 값)
declare(strict_types=1);
date_default_timezone_set('Asia/Seoul');
require dirname(__DIR__) . '/app/src/Modules/Outsource/Calc.php';

use App\Modules\Outsource\Calc;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got === $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}
$q = fn(array $x = []) => $x + array_fill_keys(Calc::QTY, 0);
$c = Calc::DEFAULTS;

// 도급사 엑셀 식 그대로: 3,200,000 + 10,320×1.5×20 + 190,000×2 − 10,320×3 = 3,858,640
$r = Calc::person($c, [], '2026-10', $q(['ot' => 20, 'holiday' => 2, 'late' => 3]));
check('지급액', round($r['wage']), 3858640.0);
$ins = 3858640 * (.03595 * 1.1314 + .0475 + .02 + .009);
check('공급가액', round($r['total'], 4), round(3858640 + $ins + 125044, 4));
$r = Calc::person($c, ['allow' => 300000, 'fee' => 90000, 'base' => 3000000], '2026-10', $q(['night' => 2]));
check('인원별 단가', [round($r['wage']), $r['fee']], [3341280.0, 90000]);
check('결근 1일', round(Calc::person($c, [], '2026-10', $q(['absent' => 1]))['base']), round(3200000 / 31 * 30));
$r = Calc::person($c, ['hired_on' => '2026-10-11', 'left_on' => '2026-10-20'], '2026-10', $q());
check('입사·퇴사한 달', [$r['days'], round($r['base'])], [10, round(3200000 / 31 * 10)]);
check('하루도 일하지 않으면 0', (float)Calc::person($c, [], '2026-10', $q(['absent' => 31]))['total'], 0.0);
check('반올림은 합계에서 한 번', Calc::total([['total' => 100.4], ['total' => 100.4], ['total' => 100.4]], 10), ['supply' => 301, 'vat' => 30, 'sum' => 331]);

// 2026-12-01(화) ~ 12-06(일)
$d = fn(array $x = []) => $x + ['in' => '07:55', 'out' => '17:00', 'late' => 0, 'early' => 0, 'ot' => 0, 'over' => 0, 'flags' => []];
$days = ['2026-12-01' => $d(['ot' => 26, 'out' => '17:26']), '2026-12-02' => $d(['ot' => 360, 'out' => '23:00']), '2026-12-03' => $d(['late' => 26, 'over' => 90]), '2026-12-05' => $d(['ot' => 60])];
$h = Calc::hours($days, [], '2026-12', [], '2026-12-07');
check('근태로 세기', array_map('floatval', $h['qty']), ['absent' => 1.0, 'ot' => 5.5, 'night' => 1.0, 'holiday' => 1.0, 'late' => .5]);
check('기록 없는 평일·미신청 연장 알림', [count($h['warn']), str_contains($h['warn'][0], '12/4 '), str_contains($h['warn'][1], '1.5시간')], [2, true, true]);
check('휴무일은 결근이 아님', Calc::hours($days, [], '2026-12', ['2026-12-04' => '휴무'], '2026-12-07')['qty']['absent'], 0);
check('퇴근 기록 없음', Calc::hours(['2026-12-01' => $d(['out' => null])], ['left_on' => '2026-12-01'], '2026-12', [], '2026-12-07')['warn'], ['출근이나 퇴근 기록을 확인할 날 12/1']);
exit($fail ? 1 : 0);
