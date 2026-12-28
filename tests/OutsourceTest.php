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
check('관리비는 근무일만큼, 결근일도 뺌', array_map(fn($x) => round(Calc::person(['fee_days' => $x] + $c, ['left_on' => '2026-10-08'], '2026-10', $q(['absent' => 1]))['fee'], 2), [1, 0]), [round(125044 / 31 * 7, 2), 125044.0]);
check('관리비 기본은 근무일만큼', round(Calc::person($c, ['hired_on' => '2026-10-22'], '2026-10', $q())['fee'], 2), round(125044 / 31 * 10, 2));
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
// 12-28 사용자: 퇴사한 사람의 근무일수가 채워짐. 12/4(금)이 마지막이면 뒤의 토·일과 남은 날은 근무가 아님
$gone = ['2026-12-01' => $d(), '2026-12-02' => $d(), '2026-12-03' => $d(), '2026-12-04' => $d()];
$run = function (array $p, array $days) use ($c) { $h = Calc::hours($days, $p, '2026-12', ['2026-12-25' => '성탄절'], '2026-12-28'); return [Calc::person($c, $p, '2026-12', $h['qty'])['days'], $h['qty']['absent']]; };
check('퇴사일이 없으면 주말·남은 날이 근무로 남음', $run([], $gone), [17, 14]);
check('퇴사일을 적으면 그날까지', $run(['left_on' => '2026-12-04'], $gone), [4, 0]);
check('퇴사일 뒤 출근 기록을 알림', Calc::hours($gone, ['left_on' => '2026-12-03'], '2026-12', [], '2026-12-28')['warn'], ['퇴사일 뒤에 출근 기록이 있음: 12/4 (금액에 넣지 않음)']);
check('이어서 기록이 없는 평일', [Calc::idle('2026-12-04', '2026-12-27', ['2026-12-25' => '성탄절']), Calc::idle('2026-12-24', '2026-12-27', ['2026-12-25' => '성탄절'])], [14, 0]);
// 12-28 사용자: 급여처럼 일자별 현황
$l = Calc::hours($days + ['2026-12-07' => $d(['ot' => 75, 'fix' => ['ot' => 75]])], ['left_on' => '2026-12-07'], '2026-12', [], '2026-12-08')['list'];
check('일자별 현황의 구분', array_column($l, 'type'), ['day', 'day', 'day', 'absent', 'holiday', 'off', 'day']);
check('고친 연장은 적은 대로', [$l[6]['ot'], $l[1]['ot'], $l[1]['night']], [1.25, 5.0, 1.0]);
// 12-28 사용자: 기록 없는 평일은 결근과 연차 가운데 고름
$m = fn(array $x) => Calc::hours($days, ['left_on' => '2026-12-04'], '2026-12', [], '2026-12-07', $x);
check('고르기 전에는 결근', [$m([])['qty']['absent'], $m([])['unset'], $m([])['leave']], [1, 1, 0]);
check('연차는 결근이 아님', [$m(['2026-12-04' => 'leave'])['qty']['absent'], $m(['2026-12-04' => 'leave'])['unset'], $m(['2026-12-04' => 'leave'])['leave']], [0, 0, 1]);
check('결근으로 고르면 확인 끝', [$m(['2026-12-04' => 'absent'])['qty']['absent'], $m(['2026-12-04' => 'absent'])['unset']], [1, 0]);
check('출근한 날의 표시는 쓰지 않음', $m(['2026-12-01' => 'absent'])['qty']['absent'], 1);
exit($fail ? 1 : 0);
