<?php
// 실행: php tests/AttendanceTest.php  (이름·시각은 모두 지어낸 값)
declare(strict_types=1);
date_default_timezone_set('Asia/Seoul');
require dirname(__DIR__) . '/app/src/Modules/Attendance/SheetRows.php';
require dirname(__DIR__) . '/app/src/Modules/Attendance/Judge.php';
require dirname(__DIR__) . '/app/src/Core/HttpException.php';
require dirname(__DIR__) . '/app/src/Modules/Attendance/Fixes.php';
require dirname(__DIR__) . '/app/src/Modules/Attendance/Hours.php';
require dirname(__DIR__) . '/app/src/Core/Auth.php';
require dirname(__DIR__) . '/app/src/Modules/Attendance/Shifts.php';
require dirname(__DIR__) . '/app/src/Modules/Attendance/Quota.php';

use App\Core\HttpException;
use App\Modules\Attendance\Fixes;
use App\Modules\Attendance\Hours;
use App\Modules\Attendance\Judge;
use App\Modules\Attendance\Quota;
use App\Modules\Attendance\SheetRows;
use App\Modules\Attendance\Shifts;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got === $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}

$head = ['타임스탬프', '근무자명 ( ismingiz)', '근무지 센터 선택 (markaz)', '  근무 형태를 선택 (Ish turi)', '소속 형태를 선택 (Bandlik)', '근무조 선택 (smena)', '출퇴근 선택 (kelish)', '요청사항 (izoh)', '추가 근무 선택 ', '추가 근무 선택 [행 2]'];
$row = fn($at, $kind, $shift = '08:00 ~ 17:00', $note = '', $extra = '', $name = '홍길동') => [$at, $name, '원삼면 맹리 센터 (Vonsam)', '컨테이너 상하차 (Kont)', '없음 (yo‘q)', $shift, $kind === 'in' ? '출근 (kelish)' : '퇴근 (ketish)', $note, $extra];
$day = function (array $rows, string $now = '2026-12-10 12:00:00', array $rule = []) use ($head): array {
    return Judge::day(array_values(SheetRows::parse(array_merge([$head], $rows))['rows']), ['late_grace' => 0, 'early_grace' => 10], strtotime($now), $rule);
};

$p = SheetRows::parse([$head, $row('2026. 12. 1 오전 7:15:14', 'in', '08:00 ~ 17:00', 'No', '추가근무(Over Time), 휴일특근', ' Ali  Kim '), $row('2026. 12. 1 오후 12:05:00', 'out'), $row('', 'in'), ['', '', '']]);
$r = array_values($p['rows']);
check('칸 읽기', [$r[0]['scanned_at'], $r[0]['worker'], $r[0]['worker_key'], $r[0]['center'], $r[0]['job'], $r[0]['company'], $r[0]['shift'], $r[0]['kind'], $r[0]['note'], $r[0]['extra']], ['2026-12-01 07:15:14', 'Ali Kim', 'alikim', '원삼센터', '컨테이너 상하차', '없음', '08:00~17:00', 'in', null, '추가근무, 휴일특근']);
check('오후 12시·못 읽은 줄', [$r[1]['scanned_at'], $p['skipped']], ['2026-12-01 12:05:00', 1]);
check('시각 형식', [SheetRows::time('46357.5'), SheetRows::time('2026-12-01 00:10:00'), SheetRows::time('2026. 12. 1 오전 12:10:00'), SheetRows::time('어제')], ['2026-12-01 12:00:00', '2026-12-01 00:10:00', '2026-12-01 00:10:00', null]);
check('엑셀 시각의 초 아래는 버림', [SheetRows::time((string)(46357 + 26114.7 / 86400)), SheetRows::time((string)(46357 + 26114 / 86400))], ['2026-12-01 07:15:14', '2026-12-01 07:15:14']);
check('다른 시트', SheetRows::parse([['이름', '금액'], ['가', '1']]), null);

$x = $day([$row('2026-12-01 07:50:00', 'in'), $row('2026-12-01 17:03:00', 'out')]);
check('정상', [$x['in'], $x['out'], $x['flags'], $x['ot'], $x['over'], $x['work']], ['07:50', '17:03', [], 0, 0, 480]);
$x = $day([$row('2026-12-01 08:07:00', 'in'), $row('2026-12-01 16:00:00', 'out')]);
check('지각·조기퇴근', [$x['late'], $x['early'], $x['flags']], [7, 60, ['late', 'early']]);
$x = $day([$row('2026-12-01 07:50:00', 'in'), $row('2026-12-01 16:52:00', 'out')]);
check('10분 안쪽 이른 퇴근은 정상', $x['flags'], []);
$x = $day([$row('2026-12-01 07:50:00', 'in'), $row('2026-12-01 18:32:00', 'out', '08:00 ~ 17:00', '8시 ~ 18시 30분')]);
check('요청사항으로 신청한 추가근무', [$x['ot'], $x['over'], $x['work']], [90, 0, 570]);
$x = $day([$row('2026-12-01 07:50:00', 'in'), $row('2026-12-01 18:00:00', 'out', '08:00 ~ 17:00', '08:00~19:00')]);
check('신청보다 일찍 퇴근', $x['ot'], 60);
$x = $day([$row('2026-12-01 07:50:00', 'in'), $row('2026-12-01 18:20:00', 'out', '08:00 ~ 17:00', '', '추가근무(Over Time)')]);
check('추가근무 선택', [$x['ot'], $x['over']], [80, 0]);
$x = $day([$row('2026-12-01 07:50:00', 'in'), $row('2026-12-01 18:20:00', 'out')]);
check('미신청 연장', [$x['ot'], $x['over'], $x['work']], [0, 80, 480]);
$x = $day([$row('2026-12-01 17:35:00', 'in', '10:00 ~ 19:00', '17시30분 출근'), $row('2026-12-01 20:59:00', 'out', '10:00 ~ 19:00', '21시퇴근')]);
check('저녁 근무자', [$x['start'], $x['late'], $x['early'], $x['ot'], $x['flags'], $x['work']], ['17:30', 5, 0, 0, ['late'], 204]);
$x = $day([$row('2026-12-01 07:50:00', 'in'), $row('2026-12-01 17:01:00', 'in')]);
check('퇴근을 출근으로 고름', [$x['in'], $x['out'], $x['flags']], ['07:50', '17:01', ['check']]);
$x = $day([$row('2026-12-01 16:51:00', 'in', '09:00 ~ 18:00')]);
check('혼자 남은 늦은 출근 기록은 지각 아님', [$x['late'], $x['flags']], [0, ['check', 'no_out']]);
$x = $day([$row('2026-12-01 07:50:00', 'in')], '2026-12-01 13:00:00');
check('근무 중', $x['flags'], ['working']);
$x = $day([$row('2026-12-01 17:00:00', 'out')]);
check('출근 기록 없음', [$x['flags'], $x['work']], [['no_in'], null]);
$x = $day([$row('2026-12-01 08:08:00', 'in', '09:00 ~ 18:00'), $row('2026-12-01 13:00:00', 'out', '09:00 ~ 18:00', '오후반차')]);
check('반차', $x['flags'], ['half']);
$x = $day([$row('2026-12-05 08:38:00', 'in', '09:00 ~ 18:00', '', '휴일특근'), $row('2026-12-05 15:32:00', 'out', '09:00 ~ 18:00', '', '휴일특근')]);
check('휴일특근', [$x['holiday'], $x['flags'], $x['ot']], [true, [], 0]);
$x = $day([$row('2026-12-01 18:00:00', 'in', '18:00 ~ 02:00'), $row('2026-12-02 02:03:00', 'out', '18:00 ~ 02:00')]);
check('자정 넘긴 퇴근', [$x['date'], $x['out'], $x['flags']], ['2026-12-01', '익일 02:03', []]);

$ref = fn(array $r) => array_replace($r, [2 => '백암면 박곡리 센터 (B)', 3 => '리퍼실 작업 (Q)']);
$x = $day([$ref($row('2026-12-01 08:55:00', 'in', '09:00 ~ 18:00')), $ref($row('2026-12-01 16:56:00', 'out', '09:00 ~ 18:00'))]);
check('백암 리퍼실 5시 퇴근은 정상', [$x['flags'], $x['early'], $x['end'], $x['over']], [[], 0, '17:00', 0]);
$x = $day([$ref($row('2026-12-01 08:55:00', 'in', '09:00 ~ 18:00')), $ref($row('2026-12-01 16:00:00', 'out', '09:00 ~ 18:00'))]);
check('백암 리퍼실도 4시 퇴근은 조기퇴근', [$x['flags'], $x['early']], [['early'], 60]);
$x = $day([$ref($row('2026-12-01 08:55:00', 'in', '09:00 ~ 18:00')), $ref($row('2026-12-01 18:00:00', 'out', '09:00 ~ 18:00', '', '추가근무(Over Time)'))]);
check('백암 리퍼실 추가근무는 5시부터', $x['ot'], 60);
$x = $day([$row('2026-12-01 08:55:00', 'in', '09:00 ~ 18:00'), $row('2026-12-01 16:56:00', 'out', '09:00 ~ 18:00')]);
check('다른 작업은 그대로 6시', [$x['early'], $x['end']], [64, null]);

check('요청사항 시각', array_map(fn($a) => Judge::noted(...$a), [['08;:00~17:30', 'out'], ['08시ㅡ19시', 'out'], ['17시 30분  퇴근 30분잔업', 'out'], ['08시~19시 2시간 잔업', 'out'], ['병원때문에 1시간 일찍 퇴근', 'out'], ['170시출근', 'in'], ['16시30분', 'in']]),
    [['in' => 480, 'out' => 1050], ['in' => 480, 'out' => 1140], ['out' => 1050], ['in' => 480, 'out' => 1140], [], [], ['in' => 990]]);
$n = SheetRows::parse([$head, $row('2026-12-21 22:00:00', 'in', '22:00 ~ 06:00'), $row('2026-12-22 06:10:00', 'out', '22:00 ~ 06:00'), $row('2026-12-23 00:20:00', 'in', '22:00 ~ 06:00'), $row('2026-12-23 07:00:00', 'out', '08:00 ~ 17:00')])['rows'];
check('밤 근무조: 06:10 퇴근·00:20 늦은 출근은 전날 근무, 낮 근무조 07:00 퇴근은 그날', array_column(array_values($n), 'work_date'), ['2026-12-21', '2026-12-21', '2026-12-22', '2026-12-23']);
// 추가 근무 신청 (12-23). 12-01 은 화요일, 12-05 는 토요일
$ok = fn(array $ok, bool $strict = true, bool $off = false) => ['strict' => $strict, 'off' => $off, 'ok' => $ok];
$in = $row('2026-12-01 07:50:00', 'in');
$late = [$in, $row('2026-12-01 20:00:00', 'out', '08:00 ~ 17:00', '08:00~20:00', '추가근무(Over Time)')];
$x = $day($late, rule: $ok([]));
check('승인 없으면 설문에 적어도 미승인', [$x['ot'], $x['over'], $x['work']], [0, 180, 480]);
$x = $day($late, rule: $ok([[1020, 1140]]));
check('승인된 만큼만, 나머지는 미승인', [$x['ot'], $x['over'], $x['work'], $x['paid']], [120, 60, 600, [[480, 1140]]]);
$x = $day([$in, $row('2026-12-01 18:00:00', 'out')], rule: $ok([[1020, 1200]]));
check('승인보다 일찍 퇴근하면 실제 시간만', [$x['ot'], $x['over']], [60, 0]);
$x = $day([$in, $row('2026-12-01 18:32:00', 'out', '08:00 ~ 17:00', '08:00~18:30')], rule: $ok([[1020, 1080]], false));
check('시작일 전: 설문과 승인이 겹치면 한 번만', [$x['ot'], $x['work']], [90, 570]);
$x = $day([$in, $row('2026-12-01 18:00:00', 'out')], rule: $ok([[1020, 1080]], false));
check('시작일 전: 승인만 있어도 인정', [$x['ot'], $x['over']], [60, 0]);
$x = $day([$row('2026-12-01 05:55:00', 'in', '08:00 ~ 17:00', '6시 출근'), $row('2026-12-01 17:00:00', 'out')], rule: $ok([[360, 480]]));
check('일찍 나온 승인 근무', [$x['ot'], $x['work'], $x['late']], [120, 600, 0]);
$x = $day([$row('2026-12-01 05:55:00', 'in', '08:00 ~ 17:00', '6시 출근'), $row('2026-12-01 17:00:00', 'out')], rule: $ok([]));
check('승인 없이 일찍 나옴', [$x['ot'], $x['over'], $x['work']], [0, 125, 480]);
$x = $day([$in, $row('2026-12-01 23:59:00', 'out')], rule: $ok([[1200, 1320]]));
check('승인 시간이 근무 끝과 떨어져 있음', [$x['ot'], $x['over'], $x['paid']], [120, 299, [[480, 1020], [1200, 1320]]]);
$sat = [$row('2026-12-05 08:55:00', 'in', '09:00 ~ 18:00', '', '휴일특근'), $row('2026-12-05 15:00:00', 'out', '09:00 ~ 18:00', '', '휴일특근')];
$x = $day($sat, rule: $ok([], true, true));
check('승인 없는 토요일', [$x['work'], $x['over'], $x['paid'], $x['flags'], $x['holiday']], [0, 365, [], [], false]);
$x = $day($sat, rule: $ok([[540, 1080]], true, true));
check('승인된 토요일은 실제 일한 시간만', [$x['work'], $x['over'], $x['paid'], $x['holiday'], $x['ot']], [330, 0, [[540, 900]], true, 0]);
check('시작일 전 토요일은 그대로', $day($sat, rule: $ok([], false, true)), $day($sat));
check('시작일 전 평일은 그대로', $day($late, rule: $ok([], false)), $day($late));
// 12-28 사용자: 출근은 6시부터. 그 전에 찍은 시간은 근무가 아님
$six = function (array $rows, array $rule = [], array $fix = []) use ($head): array {
    $scans = array_values(SheetRows::parse(array_merge([$head], $rows))['rows']);
    if ($fix) {
        $scans = Fixes::day($scans, $fix + ['work_date' => $scans[0]['work_date'], 'in_min' => null, 'out_min' => null, 'ot_min' => null]);
    }
    return Judge::day($scans, ['late_grace' => 0, 'early_grace' => 10, 'work_from' => 360], strtotime('2026-12-10 12:00:00'), $rule);
};
$x = $six([$row('2026-12-03 05:35:00', 'in', '06:00 ~ 15:00'), $row('2026-12-03 18:36:00', 'out', '06:00 ~ 15:00', '', '추가근무')]);
check('6시 전 출근: 찍은 시각은 그대로, 연장은 퇴근 쪽만', [$x['in'], $x['count_from'], $x['ot'], $x['late']], ['05:35', '06:00', 216, 0]);
$x = $six([$row('2026-12-05 05:30:00', 'in'), $row('2026-12-05 12:00:00', 'out')], ['strict' => true, 'off' => true, 'ok' => [[300, 720]]]);
check('승인된 휴일 근무도 6시부터', $x['paid'], [[360, 720]]);
$x = $six([$row('2026-12-03 05:35:00', 'in', '05:30 ~ 14:30'), $row('2026-12-03 14:31:00', 'out', '05:30 ~ 14:30')]);
check('6시 기준 때문에 지각이 되지 않음', $x['late'], 5);
$x = $six([$row('2026-12-03 22:00:00', 'in', '22:00 ~ 06:00'), $row('2026-12-04 06:10:00', 'out', '22:00 ~ 06:00')]);
check('밤 근무는 그대로', [$x['in'], $x['out'], isset($x['count_from'])], ['22:00', '익일 06:10', false]);
// 12-28: 근무조(10~19시)가 끝난 뒤에 나왔는데 요청사항에 출근 시각이 없는 날. 있던 시간보다 긴 연장이 나오면 안 됨
$x = $six([$row('2026-12-03 19:24:00', 'in', '10:00 ~ 19:00'), $row('2026-12-03 21:00:00', 'out', '10:00 ~ 19:00')]);
check('근무조가 끝난 뒤에 나온 날의 연장은 나온 때부터', [$x['over'], $x['real'], $x['flags']], [96, 96, ['check']]);
$x = $six([$row('2026-12-03 19:24:00', 'in', '10:00 ~ 19:00'), $row('2026-12-03 21:00:00', 'out', '10:00 ~ 19:00', '', '추가근무')]);
check('설문으로 신청했으면 연장도 나온 때부터', [$x['ot'], $x['work'], $x['survey']], [96, 96, ['min' => null]]);
$x = $six([$row('2026-12-03 09:00:00', 'in'), $row('2026-12-03 19:10:00', 'out', '08:00 ~ 17:00', '08:00~19:00')]);
check('설문에 적은 시간과 실제 시간', [$x['survey'], $x['real']], [['min' => 120], 120]);
$x = $six([$row('2026-12-03 17:02:00', 'in', '10:00 ~ 19:00', '17시출근'), $row('2026-12-03 21:00:00', 'out', '10:00 ~ 19:00', '21시퇴근')]);
check('근무조와 다른 시간에 일하는 사람은 신청으로 보지 않음', [isset($x['survey']), $x['real'], $x['late']], [false, 0, 2]);
// 화면에서 고친 시간
$a = [$row('2026-12-02 18:55:00', 'out')];
$x = $six($a, [], ['in_min' => 480, 'out_min' => 1135]);
check('빠진 출근을 넣으면 확인할 것이 없어짐', [$x['in'], $x['out'], $x['flags'], $x['over'], $x['fix']['in']], ['08:00', '18:55', [], 115, true]);
$x = $six($a, [], ['in_min' => 480, 'out_min' => 1135, 'ot_min' => 90]);
check('연장을 고치면 그대로', [$x['ot'], $x['over'], $x['work'], $x['unpaid']], [90, 0, 570, 25]);
$x = $six([$row('2026-12-02 07:50:00', 'in'), $row('2026-12-02 17:58:00', 'in')], [], ['in_min' => 480, 'out_min' => 1080]);
check('출근을 두 번 찍은 날', [$x['in'], $x['out'], $x['flags']], ['08:00', '18:00', []]);
$x = $six([$row('2026-12-05 08:00:00', 'in'), $row('2026-12-05 17:00:00', 'out')], [], ['ot_min' => 240]);
check('토요일은 고친 시간이 일한 시간', [$x['ot'], $x['work']], [0, 240]);
$near = [['shift' => '06:00~15:00'], ['shift' => '09:00~18:00'], ['shift' => null]];
check('기록 없던 날은 적은 출근 시각에 가까운 근무조', [Fixes::nearest($near, 540)['shift'], Fixes::nearest($near, 350)['shift'], Fixes::nearest($near, null)['shift'], Fixes::nearest([], 540)], ['09:00~18:00', '06:00~15:00', '06:00~15:00', null]);
check('적은 시각 읽기', [Fixes::minutes('7:57', ''), Fixes::minutes('0757', ''), Fixes::minutes('익일 02:10', ''), Fixes::minutes('26:10', ''), Fixes::minutes(' ', '')], [477, 477, 1570, 1570, null]);
check('저장할 값', [Fixes::clean(['in' => '08:00', 'out' => '18:55'], [480, 1135], ''), Fixes::clean(['in' => '08:00', 'out' => '18:55'], [null, 1135], ''), Fixes::clean(['in' => '13:00', 'out' => '01:00', 'ot' => '1.5'], [780, null], '')],
    [null, ['in_min' => 480, 'out_min' => 1135, 'ot_min' => null], ['in_min' => 780, 'out_min' => 1500, 'ot_min' => 90]]);
foreach ([['in' => '8시'], ['in' => '08:00', 'ot' => '-1'], ['ot' => '2'], ['in' => '09:00', 'out' => '08:00']] as $bad) {
    try {
        Fixes::clean($bad, [null, null], '');
        check('틀린 값은 거절 ' . json_encode($bad, JSON_UNESCAPED_UNICODE), true, false);
    } catch (HttpException $e) {
        check('틀린 값은 거절', $e->getCode(), 422);
    }
}

// 정해진 근무시간 17~21시, 연장 없음 (12-28 사용자)
$fixed = function (string $in, ?string $out, string $note = '', string $extra = '', array $rule = [], array $fix = []) use ($head, $row): array {
    $r = array_values(SheetRows::parse(array_merge([$head, $row("2026-12-01 $in:00", 'in', '10:00 ~ 19:00', $note, $extra)], $out ? [$row("2026-12-01 $out:00", 'out', '10:00 ~ 19:00')] : []))['rows']);
    $r = array_map(fn($s) => $s + ['hours' => [1020, 1260]], $r);
    $x = Judge::day($fix ? Fixes::day($r, $fix + ['work_date' => '2026-12-01', 'in_min' => null, 'out_min' => null, 'reason' => null, 'by_name' => null, 'updated_at' => '2026-12-02 09:00:00']) : $r, ['late_grace' => 0, 'early_grace' => 10, 'work_from' => 360], strtotime('2026-12-10'), $rule);
    return [$x['shift'], $x['late'], $x['early'], $x['ot'], $x['over'], $x['work'], $x['flags']];
};
check('요청사항 없이도 17~21시로', $fixed('16:26', '21:00'), ['17:00~21:00', 0, 0, 0, 0, 240, []]);
check('늦게 찍어도 연장·미신청 없음', $fixed('16:50', '22:40'), ['17:00~21:00', 0, 0, 0, 0, 240, []]);
check('21시 뒤 퇴근이나 추가근무를 적어도 연장 없음', $fixed('17:00', '22:00', '17시출근 / 22시퇴근', '추가근무'), ['17:00~21:00', 0, 0, 0, 0, 240, []]);
check('지각', $fixed('17:14', '20:54'), ['17:00~21:00', 14, 0, 0, 0, 220, ['late']]);
check('늦은 출근을 적은 날은 그 시각부터', $fixed('18:15', '21:00', '18시출근'), ['18:00~21:00', 15, 0, 0, 0, 165, ['late']]);
check('이른 출근을 적어도 17시부터', $fixed('16:35', '20:54', '16시30분출근'), ['17:00~21:00', 0, 0, 0, 0, 234, []]);
check('승인한 추가 근무만 연장', $fixed('17:00', '22:30', '', '', ['strict' => true, 'ok' => [[1260, 1320]]]), ['17:00~21:00', 0, 0, 60, 0, 270, []]);
check('화면에서 고친 연장은 그대로', $fixed('17:00', '22:30', '', '', [], ['ot_min' => 60]), ['17:00~21:00', 0, 0, 60, 0, 300, []]);
check('퇴근 전', array_slice($fixed('16:34', null), 0, 5), ['17:00~21:00', 0, 0, 0, 0]);
$h = Hours::put(Hours::put([], '2026-12-01', 1020, 1260), '2027-01-01', null, null);
check('날짜마다 정해진 시간', [Hours::on($h, '2026-11-30'), Hours::on($h, '2026-12-31'), Hours::on($h, '2027-01-02'), Hours::put([], '2026-12-01', null, null)], [null, [1020, 1260], null, []]);
echo $fail ? "$fail 건 실패\n" : "모두 통과\n";
// 앱에 나올 근무조
$list = [['site_id' => 1, 'kind' => 'regular', 'shift' => '09:00~18:00', 'main' => 1], ['site_id' => 1, 'kind' => 'regular', 'shift' => '08:00~17:00', 'main' => 0], ['site_id' => 1, 'kind' => 'temp', 'shift' => '09:00~18:00', 'main' => 0], ['site_id' => 2, 'kind' => 'temp', 'shift' => '22:00~06:00', 'main' => 0]];
check('근무조: 기본이 골라짐', Shifts::pick($list, 1, 'regular'), ['shifts' => ['08:00~17:00', '09:00~18:00'], 'main' => '09:00~18:00']);
check('근무조: 하나면 고정', Shifts::pick($list, 1, 'temp'), ['shifts' => ['09:00~18:00'], 'main' => '09:00~18:00']);
check('근무조: 구분을 모르면 고를 것 없음', Shifts::pick([['kind' => 'regular'] + $list[0]], 1, null), ['shifts' => [], 'main' => null]);
check('근무조 없음은 확인 필요', $day([$row('2026. 12. 1 오전 7:50:00', 'in', ''), $row('2026. 12. 1 오후 5:00:00', 'out', '')])['why'], '근무조 없음');
check('근무조: 등록 안 한 구분', Shifts::pick($list, 2, 'outsource'), ['shifts' => [], 'main' => null]);
check('구분', [Shifts::kind('outsource', null, 'worker'), Shifts::kind('labor', null, 'worker'), Shifts::kind('own', 'regular', 'worker'), Shifts::kind(null, 'daily', 'worker'), Shifts::kind(null, null, 'worker'), Shifts::kind(null, null, 'outsource'), Shifts::kind(null, null, 'lead')], ['outsource', 'temp', 'regular', 'temp', null, 'outsource', 'regular']);
// 근무조 정원 (12-31)
$six = '06:00~15:00';
$who = fn(string $shift, string $at, bool $fixed = false, ?string $back = null) => ['shift' => $shift, 'at' => "2026-12-10 $at", 'fixed' => $fixed, 'back' => $back];
$can = fn(string $k) => $k === 'reg' ? ['06:00~15:00', '09:00~18:00'] : ['06:00~15:00', '08:00~17:00', '09:00~18:00'];
$to = fn(array $people, array $limits) => array_map(fn($x) => $x['shift'] . ($x['none'] ? ' 없음' : ''), Quota::seats($people, $limits, $can));
check('정원: 먼저 찍은 사람만, 넘친 사람은 다음 근무조', $to(['b' => $who($six, '05:55:00'), 'a' => $who($six, '05:50:00')], [$six => 1]), ['b' => '08:00~17:00']);
check('정원: 자기 구분의 다음 근무조', $to(['a' => $who($six, '05:50:00'), 'reg' => $who($six, '05:55:00')], [$six => 1]), ['reg' => '09:00~18:00']);
check('정원: 지정된 직원이 먼저', $to(['a' => $who($six, '05:50:00'), 'b' => $who($six, '06:05:00', true)], [$six => 1]), ['a' => '08:00~17:00']);
check('정원: 지정된 직원끼리는 먼저 찍은 사람', $to(['a' => $who($six, '05:50:00', true), 'b' => $who($six, '06:05:00', true)], [$six => 1]), ['b' => '08:00~17:00']);
check('정원: 다음 근무조도 차 있으면 그다음', $to(['a' => $who($six, '05:50:00'), 'b' => $who($six, '05:55:00'), 'c' => $who('08:00~17:00', '07:50:00')], ['08:00~17:00' => 1, $six => 1]), ['b' => '09:00~18:00']);
check('정원: 더 없으면 표시', $to(['a' => $who('09:00~18:00', '08:50:00'), 'b' => $who('09:00~18:00', '08:55:00')], ['09:00~18:00' => 1]), ['b' => '09:00~18:00 없음']);
check('정원: 안 넘으면 그대로', $to(['a' => $who($six, '05:50:00'), 'b' => $who('08:00~17:00', '05:40:00')], [$six => 1]), []);
check('정원: 적은 이른 출근이 넘치면 고른 근무조로', $to(['a' => $who($six, '05:50:00'), 'b' => $who($six, '05:55:00', false, '09:00~18:00')], [$six => 1]), ['b' => '09:00~18:00']);
$q = [['site_id' => 1, 'shift' => $six, 'from_on' => '2026-12-10', 'quota' => 1], ['site_id' => 1, 'shift' => $six, 'from_on' => '2027-01-05', 'quota' => 0]];
check('정원: 적용일자', [Quota::on($q, 1, '2026-12-09'), Quota::on($q, 1, '2026-12-10'), Quota::on($q, 1, '2027-01-05'), Quota::on($q, 2, '2026-12-10')], [[], [$six => 1], [], []]);
$scan = fn(string $kind, string $at, array $more = []) => $more + ['scanned_at' => "2026-12-10 $at", 'work_date' => '2026-12-10', 'worker' => '가', 'worker_key' => '가', 'kind' => $kind, 'center' => '원삼센터', 'job' => null, 'company' => null, 'shift' => $six, 'note' => null, 'extra' => null];
$moved = ['shift' => '08:00~17:00', 'shift_set' => 1, 'shift_was' => $six, 'quota' => ['from' => $six, 'n' => 1, 'none' => false]];
$judge = fn(array $s) => Judge::day($s, ['late_grace' => 0, 'early_grace' => 10, 'work_from' => 360], strtotime('2026-12-11'));
$x = $judge([$scan('in', '05:55:00', $moved), $scan('out', '17:02:00', $moved)]);
check('정원: 넘친 사람은 다음 근무조 시작부터 셈', [$x['shift'], $x['work'], $x['late'], $x['early'], $x['ot'], $x['flags'], $x['why']], ['08:00~17:00', 480, 0, 0, 0, [], '06:00~15:00 정원 1명이 차서 08:00~17:00 근무조로 인정']);
$x = $judge([$scan('in', '05:55:00', $moved + ['note' => '06:00~17:00']), $scan('out', '17:02:00', $moved)]);
check('정원: 넘친 사람이 적은 이른 출근은 안 셈', [$x['work'], $x['start'], $x['ot']], [480, null, 0]);
$x = $judge([$scan('in', '05:55:00', $moved), $scan('out', '15:00:00', $moved)]);
check('정원: 15시에 가면 조기퇴근', [$x['work'], $x['early']], [390, 120]);
$none = ['quota' => ['from' => $six, 'n' => 1, 'none' => true]];
check('정원: 옮길 곳이 없으면 확인 필요', $judge([$scan('in', '05:55:00', $none), $scan('out', '15:00:00', $none)])['flags'], ['check']);
check('정원: 요청사항의 이른 출근도 자리로 셈', array_intersect_key(Quota::person([$scan('in', '05:55:00', ['shift' => '09:00~18:00', 'note' => '06:00 출근'])], [$six => 1]), ['shift' => 1, 'back' => 1]), ['shift' => $six, 'back' => '09:00~18:00']);
check('정원: 퇴근만 있는 사람은 자리 없음', Quota::person([$scan('out', '15:00:00')], [$six => 1]), null);
$h = Hours::put(Hours::put([], '2026-12-01', 1020, 1260), '2026-12-10', 480, 1020, true);
check('지정 근무조 기록', [$h, Hours::on($h, '2026-12-10')], [[['2026-12-01', 1020, 1260], ['2026-12-10', 480, 1020, 1]], [480, 1020]]);
// 일찍 찍은 출근 (12-31)
$pm = ['shift' => '17:00~21:00'];
$late = fn(string $in, string $out, array $rule = [], array $more = []) => Judge::day([$scan('in', $in, $more + $pm), $scan('out', $out, $more + $pm)], ['late_grace' => 0, 'early_grace' => 10, 'work_from' => 360], strtotime('2026-12-11'), $rule);
$x = $late('15:00:00', '21:00:00');
check('일찍 출근: 근무조 시작부터', [$x['in'], $x['work'], $x['ot'], $x['ahead'], $x['count_from'], $x['flags']], ['15:00', 240, 0, ['from' => '15:00', 'to' => '17:00'], '17:00', []]);
foreach ([false, true] as $strict) {
    $x = $late('15:00:00', '21:00:00', ['strict' => $strict, 'off' => false, 'ok' => [[930, 1020]]]);
    check('일찍 출근: 승인된 시간만 더함' . ($strict ? ' (승인제)' : ''), [$x['work'], $x['ot'], $x['count_from']], [300, 90, '15:30']);
}
$x = $late('13:00:00', '21:00:00');
check('3시간 넘게 일찍: 시작부터 세고 확인 필요', [$x['work'], $x['flags']], [240, ['check']]);
$x = $late('08:00:00', '16:00:00');
check('근무조 시작 전에 퇴근: 찍은 때부터 세고 확인 필요', [$x['work'], in_array('check', $x['flags'], true)], [450, true]);
$x = $judge([$scan('in', '05:55:00', $moved), $scan('out', '17:02:00', $moved)]);
check('정원 초과: 승인되면 이른 시간도 인정', Judge::day([$scan('in', '05:55:00', $moved), $scan('out', '17:02:00', $moved)], ['late_grace' => 0, 'early_grace' => 10, 'work_from' => 360], strtotime('2026-12-11'), ['strict' => true, 'off' => false, 'ok' => [[360, 480]]])['ot'], 120);
$badQ = function (array $x): string { try { Quota::clean([$x + ['site_id' => 1, 'shift' => '06:00~15:00', 'from_on' => '2026-12-10', 'quota' => '1']], [1]); return 'ok'; } catch (HttpException $e) { return (string)$e->getCode(); } };
check('정원 확인', [$badQ([]), $badQ(['quota' => '']), $badQ(['quota' => '-1']), $badQ(['from_on' => '2026-02-30']), $badQ(['shift' => '']), $badQ(['site_id' => 9])], ['ok', '422', '422', '422', '422', '422']);
$bad = function (array $x): string { try { Shifts::clean($x, [1]); return 'ok'; } catch (HttpException $e) { return (string)$e->getCode(); } };
$one = ['site_id' => 1, 'kind' => 'temp', 'shift' => '09:00~18:00'];
check('근무조 저장 확인', [$bad([$one]), $bad([$one, $one]), $bad([['site_id' => 9] + $one]), $bad([['kind' => 'x'] + $one]), $bad([['shift' => '~'] + $one]), $bad([['shift' => '09:00~09:00'] + $one])], ['ok', '422', '422', '422', '422', '422']);
check('기본은 하나만', array_column(Shifts::clean([['main' => 1] + $one, ['main' => 1, 'shift' => '10:00~19:00'] + $one], [1]), 'main'), [1, 0]);

exit($fail ? 1 : 0);
