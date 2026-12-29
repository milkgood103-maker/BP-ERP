<?php
// 실행: php tests/ProfitTest.php
declare(strict_types=1);
date_default_timezone_set('Asia/Seoul');
require dirname(__DIR__) . '/app/src/Modules/Profit/Calc.php';
require dirname(__DIR__) . '/app/src/Modules/Attendance/LeaveCalc.php';

use App\Modules\Attendance\LeaveCalc;
use App\Modules\Profit\Calc;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got == $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}
check('나누기: 차액은 큰 쪽에, 합은 그대로', Calc::split(100, ['a' => 1, 'b' => 2]), ['a' => 33, 'b' => 67]);
check('나누기: 비율이 없으면 나누지 않음', Calc::split(100, ['a' => 0]), []);
check('몫: 적은 %는 그대로, 나머지는 매출대로', Calc::weights(['a' => 40.0, 'b' => null, 'c' => null], ['b' => 1, 'c' => 2]), ['a' => 40, 'b' => 20, 'c' => 40]);
check('몫: 모두 적었는데 100%가 안 되면 남김', Calc::weights(['a' => 40.0]), ['a' => 40, '' => 60]);
$e = fn(string $k, string $c, string $z, int $s, int $b) => ['kind' => $k, 'customer' => $c, 'center' => $z, 'sale' => $s, 'cost' => $b];
$in = [$e('parcel', '가', '', 1000, 800), $e('storage', '나', '', 3000, 1000), $e('transport', '다', '', 500, 400), $e('payroll', '', '원삼', 0, 1001), $e('expense', '', '백암', 0, 300), $e('expense', '', '', 0, 450), $e('supply', '가', '원삼', 0, 10)];
$r = Calc::build($in, ['가' => ['원삼' => [null, null]], '나' => ['원삼' => [null, null]]], true);
check('센터 급여는 매출에 비례', [$r['customers']['가']['center'], $r['customers']['나']['center']], [250, 751]);
check('고객사 없는 센터 비용은 따로', $r['loose'], ['백암' => 300]);
check('공통비는 모든 고객사 매출에 비례', array_map(fn($x) => $x['common'], $r['customers']), ['가' => 100, '나' => 300, '다' => 50]);
check('전체 이익', $r['total']['profit'], 4500 - 2210 - 1301 - 450);
check('고객사 합계 = 전체', array_sum(array_column($r['customers'], 'profit')) - array_sum($r['loose']) - $r['common_left'], $r['total']['profit']);
check('센터 합계 = 전체', array_sum(array_column($r['centers'], 'profit')) - $r['common'], $r['total']['profit']);
$r = Calc::build($in, ['가' => ['원삼' => [70.0, 10.0], '백암' => [null, null]], '나' => ['원삼' => [null, null]]], false);
check('매출 나눔 70%와 남은 30%', $r['customers']['가']['centers'], ['원삼' => 700, '백암' => 300]);
check('비용 몫 10%와 나머지, 공통비는 남김', [$r['customers']['가']['center'], $r['customers']['나']['center'], $r['common_left']], [100 + 300, 901, 450]);
check('합계는 나누는 기준과 상관없음', $r['total']['profit'], 539);

$t = fn(string $h, string $on) => ($x = LeaveCalc::term($h, $on)) ? [$x['given'], $x['from'], $x['to']] : null;
check('연차: 입사 전·당일', [$t('2026-03-02', '2026-03-01'), $t('2026-03-02', '2026-03-02')], [null, [0, '2026-03-02', '2027-03-01']]);
check('연차: 한 달마다 1일, 11일까지', [$t('2026-03-02', '2026-04-01')[0], $t('2026-03-02', '2026-04-02')[0], $t('2026-03-02', '2027-03-01')[0]], [0, 1, 11]);
check('연차: 1년 15, 2년 15, 3년 16, 21년부터 25', array_map(fn($y) => $t('2000-01-10', ($y + 2000) . '-01-10')[0], [1, 2, 3, 5, 21, 24]), [15, 15, 16, 17, 25, 25]);
check('연차: 말일 입사', [LeaveCalc::add('2026-01-31', 1), LeaveCalc::add('2024-02-29', 12)], ['2026-02-28', '2025-02-28']);
check('쉬는 평일: 주말·휴무일 뺌', LeaveCalc::dates('2026-12-24', '2026-12-28', ['2026-12-25' => 1]), ['2026-12-24', '2026-12-28']);
$b = LeaveCalc::balance('2024-01-02', '2026-12-29', [['kind' => 'annual', 'status' => 'approved', 'dates' => ['2026-01-01', '2026-01-05', '2026-02-02']], ['kind' => 'half', 'status' => 'approved', 'dates' => ['2026-03-03']], ['kind' => 'paid', 'status' => 'approved', 'dates' => ['2026-03-04']], ['kind' => 'annual', 'status' => 'wait', 'dates' => ['2026-12-30']]], [['on_date' => '2026-05-01', 'days' => '-3.0'], ['on_date' => '2025-05-01', 'days' => '-9']]);
check('남은 연차: 이 기간 것만, 유급휴가는 안 뺌', [$b['given'], $b['used'], $b['wait'], $b['adjust'], $b['left']], [15, 2.5, 1, -3, 9.5]);
echo $fail ? "$fail 개 실패" . PHP_EOL : '모두 통과' . PHP_EOL;
exit($fail ? 1 : 0);
