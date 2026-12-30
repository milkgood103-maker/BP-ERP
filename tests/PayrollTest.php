<?php
// 실행: php tests/PayrollTest.php  (이름·금액·시각은 모두 지어낸 값, 세액은 2026-03-01 간이세액표의 공개된 값)
declare(strict_types=1);
date_default_timezone_set('Asia/Seoul');
foreach (['Core/HttpException', 'Modules/Payroll/TaxTable', 'Modules/Payroll/Calc', 'Modules/Payroll/Settings', 'Modules/Payroll/Profile', 'Modules/Payroll/Leaving'] as $f) {
    require dirname(__DIR__) . "/app/src/$f.php";
}

use App\Modules\Payroll\Calc;
use App\Modules\Payroll\Leaving;
use App\Modules\Payroll\Settings;
use App\Modules\Payroll\TaxTable;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got === $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}

$won = fn(array $list) => array_combine(array_column($list, 'key'), array_column($list, 'amount'));
$rate = ['min_wage' => 10320, 'pension' => .0475, 'pension_min' => 410000, 'pension_max' => 6590000, 'health' => .03595, 'care' => .1314, 'employ' => .009, 'employ_co' => .0115, 'accident_co' => .0147];
$base = ['employer' => '시험물류', 'emp_no' => '', 'kind' => 'regular', 'rule' => 'm21', 'basis' => 'month', 'base' => 3135000, 'daily' => 0, 'hourly' => 0, 'meal' => 200000, 'car' => 0, 'weekend_daily' => 0,
    'week_hours' => 40, 'weekly_pay' => 'included', 'full' => false, 'family' => 1, 'children' => 0, 'tax_rate' => 100, 'ins' => ['pension' => true, 'health' => true, 'employ' => true], 'pension_base' => 0, 'health_base' => 0, 'hired_on' => null, 'left_on' => null];
$day = fn(string $date, string $in = '08:00', string $out = '17:00', array $more = []) => $more + ['date' => $date, 'in' => $in, 'out' => $out, 'late' => 0, 'early' => 0, 'ot' => 0, 'over' => 0, 'work' => 480, 'holiday' => false, 'flags' => []];
// 2026-11-21(토) ~ 12-20(일): 평일 20일
$week = [];
for ($t = strtotime('2026-11-23'); $t <= strtotime('2026-12-18'); $t += 86400) {
    if (date('N', $t) < 6) {
        $week[date('Y-m-d', $t)] = $day(date('Y-m-d', $t));
    }
}
$run = fn(array $p, array $days, array $edits = [], array $set = [], array $hol = []) => Calc::run($p + $base, '2026-11-21', '2026-12-20', array_values($days), $edits, $set + ['ordinary_all' => 0] + Settings::DEFAULTS, $rate, $hol);

check('간이세액표', [TaxTable::tax(2000000, 1, 0), TaxTable::tax(3000000, 2, 0), TaxTable::tax(5000000, 1, 0), TaxTable::tax(10000000, 1, 0)], [19520, 56850, 335470, 1507400]);

$r = $run([], $week);
check('만근 월급', [$won($r['pay']), $r['hourly'], $r['warn']], [['base' => 3135000, 'meal' => 200000], 15000, []]);
check('4대보험 (식대 비과세)', array_diff_key($won($r['deduct']), ['tax' => 1, 'local' => 1]), ['pension' => 148910, 'health' => 112700, 'care' => 14800, 'employ' => 28210]);
check('합계', $r['net'], $r['gross'] - $r['off']);

$d = $week;
unset($d['2026-12-01'], $d['2026-12-02']);
$r = $run([], $d);
check('결근 2일은 날수만큼', [$won($r['pay'])['base'], $r['missing'], $r['warn']], [2821500, ['2026-12-01', '2026-12-02'], ['출근 기록이 없는 평일 2일']]);
check('유급휴가로 고르면 다시 들어감', $won($run([], $d, ['leave' => ['2026-12-01']])['pay'])['base'], 2978250);
check('휴무일은 평일에서 뺌', $won($run([], $d, [], [], ['2026-12-01' => '휴무', '2026-12-02' => '휴무'])['pay'])['base'], 3135000);

$d = $week;
$d['2026-12-03'] = $day('2026-12-03', '08:20', '19:10', ['late' => 20, 'ot' => 100, 'over' => 0]);
$d['2026-12-04'] = $day('2026-12-04', '08:00', '18:30', ['over' => 90]);
$r = $run([], $d);
check('연장 30분 단위, 지각은 빼지 않고 보여 줌, 미신청은 확인할 것', [$won($r['pay'])['ot'], $r['qty']['late'], isset($won($r['pay'])['late']), $r['warn']], [33750, 20, false, ['신청하거나 승인되지 않은 근무 1.5시간은 넣지 않았습니다']]);
check('지각을 빼도록 바꾸면 실제 분만큼', $won($run([], $d, [], ['late_cut' => 1])['pay'])['late'], -5000);

$d = $week + ['2026-11-28' => $day('2026-11-28', '08:00', '17:00'), '2026-11-29' => $day('2026-11-29', '08:00', '19:00')];
$r = $run([], $d);
check('토·휴일 1.5배, 휴일 8시간 초과는 확인할 것', [$won($r['pay'])['sat'], $won($r['pay'])['hol'], $won($r['pay'])['hol_over'], count($r['warn'])], [180000, 180000, 45000, 1]);
check('시간을 고치면 고친 값', $won($run([], $d, ['qty' => ['sat' => 4.0]])['pay'])['sat'], 90000);

$d = $week;
$d['2026-12-03'] = $day('2026-12-03', '14:00', '23:30', ['ot' => 30]);
check('야간 가산', $won($run([], $d)['pay'])['night'], 11250);

// 12-28 사용자: 야간은 밤 10시부터, 이른 출근은 야간이 아님
$d['2026-12-03'] = $day('2026-12-03', '05:35', '18:36', ['ot' => 216, 'count_from' => '06:00']);
check('이른 출근은 야간이 아님', [$run([], $d)['qty']['night'], $run([], $d)['qty']['ot'], $run([], $d, [], ['night_dawn' => 1])['qty']['night']], [0.0, 3.5, 0.0]);
$d['2026-12-03'] = $day('2026-12-03', '05:35', '17:00');
check('설정을 바꾸면 새벽도 야간', [$run([], $d)['qty']['night'], $run([], $d, [], ['night_dawn' => 1])['qty']['night']], [0.0, 0.42]);
$d['2026-12-03'] = $day('2026-12-03', '14:00', '익일 07:00', ['ot' => 480]);
check('밤 10시부터 이어서 일하면 아침 6시까지', $run([], $d)['qty']['night'], 8.0);
$d['2026-12-03'] = $day('2026-12-03', '14:00', '23:30', ['ot' => 0, 'unpaid' => 90, 'fix' => ['ot' => 0]]);
check('연장을 0으로 고치면 야간도 빠짐', $run([], $d)['qty']['night'], 0.0);
$d['2026-12-03'] = $day('2026-12-03', '08:00', '18:20', ['ot' => 75, 'fix' => ['ot' => 75]]);
$d['2026-11-28'] = $day('2026-11-28', '08:00', '17:00', ['fix' => ['ot' => 240], 'unpaid' => 240]);
check('고친 시간은 버리지 않음, 토요일도 고친 대로', [$run([], $d)['qty']['ot'], $run([], $d)['qty']['sat']], [1.25, 4.0]);

$biz = ['kind' => 'business', 'basis' => 'day', 'daily' => 100000, 'meal' => 0];
$r = $run($biz, $week);
check('임시직 3.3%', [$r['gross'], $won($r['deduct']), $r['company_total']], [2000000, ['tax' => 60000, 'local' => 6000], 0]);
check('일당에 주휴 포함 표시와 최저임금', [$r['pay'][0]['how'], $r['warn']], ['100,000 × 20일 (주휴수당 포함)', []]);
check('주휴 포함이 최저 기준에 모자라면 경고', count($run(['daily' => 98000] + $biz, $week)['warn']), 1);
// 12-28 사용자: 임시직은 토요일도 공휴일도 계약 단가만
$d = $week + ['2026-11-28' => $day('2026-11-28', '08:00', '17:00'), '2026-11-29' => $day('2026-11-29', '08:00', '19:00')];
$hol = ['2026-12-01' => '휴무'];
$r = $run(['daily' => 125500] + $biz, $d, [], [], $hol);
check('임시직 일급: 토·일·휴무일 1배, 8시간이면 일급 그대로', [array_diff_key($won($r['pay']), ['base' => 1]), $r['pay'][1]['how']], [['sat' => 125500, 'hol' => 251000, 'hol_over' => 31375], '125,500 × 8시간 ÷ 8시간']);
$r = $run(['basis' => 'hour', 'daily' => 0, 'hourly' => 13000] + $biz, $d, [], [], $hol);
check('임시직 시급: 토·일·휴무일 1배', [array_diff_key($won($r['pay']), ['base' => 1]), $r['pay'][1]['how']], [['sat' => 104000, 'hol' => 208000, 'hol_over' => 26000], '13,000 × 8시간']);
$d['2026-12-03'] = $day('2026-12-03', '08:00', '18:00', ['ot' => 60, 'work' => 540]);
check('임시직 평일 연장은 그대로 1.5배', $won($run($biz, $d)['pay'])['ot'], 18750);
check('8시간·40시간을 넘긴 임시직 알림', $run($biz, $d)['warn'], ['임시직이 11/29 10시간, 12/3 9시간, 11/23 주 58시간, 11/30 주 41시간 일했습니다. 토·휴일을 1.5배 없이 계산했으니, 더 주려면 [임시직 토·휴일]에서 고르세요']);
$sat = fn(array $p, array $e = []) => $won($run($p + $biz, $d, $e)['pay'])['sat'];
check('1.5배 고르기: 직원 설정, 이번 지급만', [$sat(['temp_extra' => true]), $sat([], ['temp_extra' => 'yes']), $sat(['temp_extra' => true], ['temp_extra' => 'no'])], [150000, 150000, 100000]);
$w2 = $d + ['2026-12-05' => $day('2026-12-05', '08:00', '17:00')]; // 토요일 두 번(11/28, 12/5)과 일요일 11/29
$ex = function (array $p, array $e = [], array $h = []) use ($run, $biz, $w2): array { // 배율이 다른 날은 줄이 나뉘므로 합쳐서 봄
    $out = [];
    foreach ($run($p + $biz, $w2, $e, [], $h)['pay'] as $x) {
        if (in_array($x['key'], ['sat', 'hol', 'hol_over'], true)) {
            $out[$x['key']] = ($out[$x['key']] ?? 0) + $x['amount'];
        }
    }
    return $out;
};
check('토요일만 1.5배: 직원 설정과 이번 지급이 같음', [$ex(['temp_extra' => 'sat']), $ex([], ['temp_extra' => 'sat'])], array_fill(0, 2, ['sat' => 300000, 'hol' => 100000, 'hol_over' => 25000]));
check('고른 토요일 하루만', $ex([], ['temp_extra' => 'pick', 'extra_on' => ['2026-12-05']]), ['sat' => 250000, 'hol' => 100000, 'hol_over' => 25000]);
check('고른 일요일만', $ex([], ['temp_extra' => 'pick', 'extra_on' => ['2026-11-29']]), ['sat' => 200000, 'hol' => 150000, 'hol_over' => 37500]);
check('모두와 없음은 그대로', [$ex(['temp_extra' => true]), $ex([])], [['sat' => 300000, 'hol' => 150000, 'hol_over' => 37500], ['sat' => 200000, 'hol' => 100000, 'hol_over' => 25000]]);
check('휴무일인 토요일도 토요일만에 듦', $ex([], ['temp_extra' => 'sat'], ['2026-12-05' => '휴무']), ['sat' => 150000, 'hol' => 250000, 'hol_over' => 25000]);
check('시간을 고치면 고른 날의 시간까지만', [$ex([], ['temp_extra' => 'pick', 'extra_on' => ['2026-12-05'], 'qty' => ['sat' => 12]])['sat'], $ex([], ['temp_extra' => 'sat', 'qty' => ['sat' => 12]])['sat']], [200000, 225000]);
check('계약 단가만으로 고르면 알림 없음', $run($biz, $d, ['temp_extra' => 'no'])['warn'], []);
check('정규직에는 고른 값이 영향 없음', $won($run([], $d, ['temp_extra' => 'no'])['pay'])['sat'], 180000);
check('임시직에게 따로 정한 주말 하루 금액은 그 금액', $won($run(['weekend_daily' => 140000] + $biz, $d)['pay'])['sat'], 140000);
check('정규직은 휴무일도 1.5배 그대로', $won($run([], $d, [], [], $hol)['pay'])['hol'], 360000);
check('주휴 따로', $won($run(['weekly_pay' => 'pay'] + $biz, $week)['pay'])['weekly'], 400000);

$r = $run(['hired_on' => '2026-12-07'], $week);
check('중간 입사는 다닌 날만', [$won($r['pay'])['base'], $r['missing']], [1567500, []]);
check('공제 직접 입력', $won($run([], $week, ['ded' => ['tax' => 0, 'health' => 100000]])['deduct'])['health'], 100000);
$r = $run(['full' => true], []);
check('찍지 않는 직원', [$won($r['pay'])['base'], $r['work']['days'], $r['work']['total']], [3135000, 20, 160.0]);

$rules = array_column(Settings::RULES, null, 'key');
check('정산기간', [Settings::period($rules['m21'], '2027-01-26'), Settings::period($rules['m1'], '2027-03-26'), Settings::period($rules['w1'], '2026-12-21'), Settings::period($rules['w6'], '2026-12-26'), Settings::period($rules['m21'], '2027-01-25')],
    [['2026-12-21', '2027-01-20'], ['2027-02-01', '2027-02-28'], ['2026-12-14', '2026-12-19'], ['2026-12-14', '2026-12-19'], null]);
$late = ['pay' => 5] + $rules['m21'];
check('지급일을 따로 정하면 그 전에 끝난 기간', [Settings::period($late, '2027-01-05'), Settings::period($late, '2027-01-26'), Settings::period(['pay' => 20] + $rules['m21'], '2027-01-20'), Settings::period(['pay' => 31] + $rules['m1'], '2027-02-28')],
    [['2026-11-21', '2026-12-20'], null, ['2026-12-21', '2027-01-20'], ['2027-01-01', '2027-01-31']]);
// 12-23 사용자: 월급 직원의 시급 = (기본급 + 식대 + 차량유지비) ÷ 209시간이 기본
$p = ['base' => 2090000, 'meal' => 200000, 'car' => 200000];
check('통상시급 기본은 합계로', [Calc::hourly($p + $base, Settings::DEFAULTS), Calc::hourly($p + $base, ['ordinary_all' => 0] + Settings::DEFAULTS)], [11914, 10000]);
check('직접 적은 시급과 일급 직원은 그대로', [Calc::hourly(['hourly' => 13000] + $p + $base, Settings::DEFAULTS), Calc::hourly(['basis' => 'day', 'daily' => 100000] + $p + $base, Settings::DEFAULTS)], [13000, 12500]);
$n = fn(array $x, bool $weekday = true, bool $dawn = false) => Calc::night($x + ['in' => '14:00', 'out' => '23:30', 'over' => 0], $weekday, $dawn);
check('근태 관리와 함께 쓰는 야간', [$n([]), $n(['over' => 60]), $n(['over' => 60], false), $n(['in' => '05:00', 'out' => '14:00'], true, true), $n(['out' => null])], [90, 30, 90, 60, 0]);
// 퇴사 정산 (12-28 사용자)
$m21 = ['type' => 'month', 'start' => 21, 'pay' => 26];
$m1 = ['type' => 'month', 'start' => 1, 'pay' => 26];
$w1 = ['type' => 'week', 'start' => 1, 'pay' => 1];
$plan = function (array $rule, string $left, string $since = '2026-01-01', array $slips = []): array {
    $f = Leaving::plan($rule, $left, $since, $slips);
    return $f['done'] ? ['done'] : [$f['from'], $f['to'], $f['pay_on'], $f['due'], count($f['segs']), $f['taken']];
};
$slip = fn(string $from, string $to, string $pay, bool $ins = true) => ['from' => $from, 'to' => $to, 'pay_on' => $pay, 'insured' => $ins];
check('앞 급여가 확정 전이면 퇴사일까지 한 번에', $plan($m21, '2026-12-22', '2026-12-01'), ['2026-11-21', '2026-12-22', '2026-12-26', '2027-01-05', 2, null]);
check('앞 급여를 확정했으면 남은 날만, 보험료는 이미 뺌', $plan($m21, '2026-12-22', '2026-12-01', [$slip('2026-11-21', '2026-12-20', '2026-12-26')]), ['2026-12-21', '2026-12-22', '2026-12-26', '2027-01-05', 1, '2026-12-26']);
check('확정한 앞 급여에서 보험료를 빼지 않았으면 여기서 뺌', $plan($m21, '2026-12-22', '2026-12-01', [$slip('2026-11-21', '2026-12-20', '2026-12-26', false)])[5], null);
check('지급일 뒤 퇴사: 다음 지급일을 기다리지 않고 기한에, 같은 달 보험료는 앞 급여에서', $plan($m21, '2026-12-28'), ['2026-12-21', '2026-12-28', '2027-01-11', '2027-01-11', 1, '2026-12-26']);
check('다음 달로 넘어간 퇴사는 그달 보험료', $plan($m21, '2027-01-05'), ['2026-12-21', '2027-01-05', '2027-01-19', '2027-01-19', 1, null]);
check('정산기간 안의 퇴사', $plan($m21, '2026-12-15'), ['2026-11-21', '2026-12-15', '2026-12-26', '2026-12-29', 1, null]);
check('정산기간 끝 날 퇴사', $plan($m21, '2026-12-20'), ['2026-11-21', '2026-12-20', '2026-12-26', '2027-01-03', 1, null]);
check('두 번째 기간에 입사하면 그 기간만', $plan($m21, '2026-12-24', '2026-12-21'), ['2026-12-21', '2026-12-24', '2026-12-26', '2027-01-07', 1, null]);
check('1일~말일: 기한이 지급일보다 빠르면 기한에', $plan($m1, '2026-12-10'), ['2026-11-01', '2026-12-10', '2026-12-24', '2026-12-24', 2, null]);
check('주급', $plan($w1, '2026-12-23'), ['2026-12-21', '2026-12-23', '2026-12-28', '2027-01-06', 1, null]);
check('주급 일요일 퇴사', $plan($w1, '2026-12-27'), ['2026-12-21', '2026-12-27', '2026-12-28', '2027-01-10', 1, null]);
check('주급 월요일 지급일에 퇴사', $plan($w1, '2026-12-21'), ['2026-12-21', '2026-12-21', '2026-12-28', '2027-01-04', 1, null]);
check('퇴사일까지 확정했으면 끝', $plan($m21, '2026-12-22', '2026-12-01', [$slip('2026-11-21', '2026-12-22', '2026-12-26')]), ['done']);

$left = ['hired_on' => '2026-12-01', 'left_on' => '2026-12-22', 'base' => 2310000, 'car' => 200000];
$all = array_filter($week, fn($d) => $d >= '2026-12-01', ARRAY_FILTER_USE_KEY) + ['2026-12-21' => $day('2026-12-21'), '2026-12-22' => $day('2026-12-22')];
$go = fn(string $from, string $to, ?array $f, array $p = []) => Calc::run($p + $left + $base, $from, $to, array_values($all), [], Settings::DEFAULTS, $rate, ['2026-12-25' => '성탄절', '2027-01-01' => '신정'], $f);
$f = Leaving::plan($m21, '2026-12-22', '2026-12-01', []);
$one = $go($f['from'], $f['to'], $f);
$a = $go('2026-11-21', '2026-12-20', null);
$b = $go('2026-12-21', '2027-01-20', null);
check('한 번에 정산해도 지급액은 나눠 계산한 합과 같음', [$one['gross'], $one['taxable']], [$a['gross'] + $b['gross'], $a['taxable'] + $b['taxable']]);
check('기간마다 분모가 따로', array_column($one['pay'], 'how', 'name')['기본급 (12/21~12/22)'], '월 2,310,000 × 2일 ÷ 21일');
$ded = fn(array $r, string $k) => $won($r['deduct'])[$k] ?? 0;
check('국민연금·건강보험은 한 달치만', array_map(fn($k) => $ded($one, $k), ['pension', 'health', 'care']), array_map(fn($k) => $ded($a, $k), ['pension', 'health', 'care']));
check('고용보험은 전체에', $ded($one, 'employ'), (int)(floor($one['taxable'] * .009 / 10) * 10));
$f = Leaving::plan($m21, '2026-12-22', '2026-12-01', [$slip('2026-11-21', '2026-12-20', '2026-12-26')]);
$rest = $go($f['from'], $f['to'], $f);
check('남은 날만 정산: 지급액 같고 보험료 없음', [$rest['gross'], $ded($rest, 'pension'), $ded($rest, 'health'), $ded($rest, 'care')], [$b['gross'], 0, 0, 0]);
check('퇴사 뒤 평일을 빠진 날로 세지 않음', $rest['missing'], []);
$t = $go('2026-11-21', '2026-12-22', Leaving::plan($m21, '2026-12-22', '2026-12-01', []), ['kind' => 'business', 'basis' => 'day', 'daily' => 100000, 'base' => 0, 'meal' => 0, 'car' => 0]);
check('임시직 일급', [$t['gross'], $won($t['deduct'])], [1600000, ['tax' => 48000, 'local' => 4800]]);

// 정산기간 가운데 인상 (12-29): 12/9(수)부터 기본급 313.5만 → 330만. 평일 20일 가운데 앞 12일, 뒤 8일
$old = [['to' => '2026-12-08', 'p' => $base]];
$raise = fn(array $p, array $days, array $olds, array $edits = []) => Calc::run($p + $base, '2026-11-21', '2026-12-20', array_values($days), $edits, ['ordinary_all' => 0] + Settings::DEFAULTS, $rate, [], null, $olds);
$r = $raise(['base' => 3300000], $week, $old);
check('인상: 기본급은 날수만큼 나누고 같은 식대는 한 줄', array_map(fn($x) => [$x['name'], $x['amount']], $r['pay']), [['기본급 (11/21~12/8)', 1881000], ['기본급 (12/9~12/20)', 1320000], ['식대', 200000]]);
$d = $week;
$d['2026-12-03'] = $day('2026-12-03', '08:00', '19:00', ['ot' => 120]);
$d['2026-12-10'] = $day('2026-12-10', '08:00', '18:00', ['ot' => 60]);
$r = $raise(['base' => 3300000], $d, $old);
check('인상: 연장은 그날의 시급으로', array_values(array_map(fn($x) => $x['amount'], array_filter($r['pay'], fn($x) => $x['key'] === 'ot'))), [45000, (int)floor(Calc::hourly(['base' => 3300000] + $base, ['ordinary_all' => 0] + Settings::DEFAULTS) * 1.5)]);
$r = $raise(['base' => 3300000], $d, $old, ['qty' => ['ot' => 4]]);
check('인상: 고친 연장 시간은 합계가 맞게', array_sum(array_column(array_filter($r['pay'], fn($x) => $x['key'] === 'ot'), 'hours')), 4.0);
check('바뀐 금액이 없으면 나누지 않은 것과 같음', $raise([], $d, $old)['pay'], $raise([], $d, [])['pay']);
$day1 = ['kind' => 'business', 'basis' => 'day', 'base' => 0, 'meal' => 0, 'daily' => 100000];
$r = $raise(['daily' => 110000] + $day1, $week + ['2026-12-12' => $day('2026-12-12')], [['to' => '2026-12-08', 'p' => $day1 + $base]]);
check('인상: 임시직 일급과 토요일', array_column($r['pay'], 'amount'), [1200000, 880000, 110000]);

echo $fail ? "$fail 개 실패\n" : "모두 통과\n";
exit($fail ? 1 : 0);
