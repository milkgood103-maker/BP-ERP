<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

/**
 * 한 사람의 하루 기록 → 출근·퇴근 시각과 판정.
 *
 * - 출근은 첫 기록, 퇴근은 마지막 기록
 * - 지각: 근무조 시작보다 늦음. 요청사항에 "17시30분 출근"처럼 적었으면 그 시각이 기준
 * - 조기퇴근: 근무조 끝보다 이름. 반차·휴일특근은 제외
 * - 추가근무: 추가근무를 골랐거나 요청사항에 "08:00~18:30"·"잔업"을 적은 날만. 적지 않고 늦게 퇴근하면 over(미신청)로만 표시
 * - 앱에서 신청해 승인된 추가근무($rule)는 실제로 일한 시간과 겹치는 만큼만. 설문에도 적었으면 겹친 시간을 한 번만 셈
 * - $rule 의 strict 인 날은 승인된 것만 셈: 설문의 추가근무는 보지 않고, 토요일·휴일은 승인된 시간만. 나머지는 over(미승인)로 보여 줌
 * - work_from(기본 06:00) 전에 찍은 출근은 그 시각부터 일한 것으로 셈 (12-28 사용자). 찍은 시각은 그대로 보여 줌. 밤을 넘기는 근무조와 그 전에 퇴근한 날은 빼고 셈
 * - 정해진 근무시간(scans 의 hours, Hours::stamp)이 있는 직원은 설문의 근무조 대신 그 시간 안에서만 셈 (12-28 사용자). 끝난 뒤는 연장도 미신청도 아님.
 *   요청사항에 더 늦은 출근이나 더 이른 퇴근을 적었으면 그 시각을 따름. 연장은 앱에서 승인했거나 화면에서 고친 것만
 * - 화면에서 고친 날(scans 의 fix, Fixes::apply): 고친 연장 시간이 있으면 그대로 쓰고, 시각을 고쳤으면 확인 필요를 지움
 * - 지정된 근무조나 정원이 차서 옮겨진 근무조(scans 의 shift_set, Quota)는 요청사항에 더 이른 출근을 적어도 그 근무조의 시작부터 셈 (12-31 사용자)
 * - 근무조보다 일찍 찍어도 근무조 시작부터 셈 (12-31 사용자: 야간조 17시가 15시에 나와도 17시 출근). 이의는 추가 근무 신청으로 받고, 승인된 시간만 더함
 * - 3시간 넘게 차이 나는 기록은 지각으로 치지 않고 확인 필요로 둠 (근무조를 잘못 고른 경우가 많음)
 */
class Judge
{
    private const FAR = 180;

    /** 근무조보다 일찍 끝나는 작업의 정상 퇴근 시각. 설문에 맞는 근무조가 없어 늦은 근무조를 고름 (12-22 사용자: 백암 리퍼실은 오후 5시) */
    public const ENDS = [['center' => '백암센터', 'job' => '리퍼실', 'end' => '17:00']];

    /** 분 단위 [휴게시간 기준 체류, 빼는 시간] */
    private const BREAKS = [[480, 60], [240, 30]];

    /**
     * @param array $scans 같은 사람·같은 날의 attendance_scans 줄
     * @param array $set late_grace, early_grace, work_from (분)
     * @param array $rule Overtime::rule: strict, off(토·일·휴일), ok(승인된 [시작, 끝] 분)
     */
    public static function day(array $scans, array $set, int $now, array $rule = []): array
    {
        $strict = !empty($rule['strict']);
        $off = $strict && !empty($rule['off']);
        $ok = $rule['ok'] ?? [];
        usort($scans, fn($a, $b) => strcmp($a['scanned_at'], $b['scanned_at']));
        $date = $scans[0]['work_date'];
        $zero = strtotime($date . ' 00:00:00');
        $min = fn(array $s): int => intdiv(strtotime($s['scanned_at']) - $zero, 60);
        $ins = array_values(array_filter($scans, fn($s) => $s['kind'] === 'in'));
        $outs = array_values(array_filter($scans, fn($s) => $s['kind'] === 'out'));
        $first = $scans[0];
        $last = $scans[count($scans) - 1];
        $flags = [];
        $why = [];

        $in = $ins[0] ?? null;
        $out = $outs ? $outs[count($outs) - 1] : null;
        if ((!$in || !$out || $min($out) < $min($in)) && count($scans) > 1) {
            if ($min($last) - $min($first) >= self::FAR) {
                // 출근만 두 번, 퇴근만 두 번 등: 처음과 끝을 출근·퇴근으로 봄
                [$in, $out] = [$first, $last];
                $flags[] = 'check';
                $why[] = '출근·퇴근을 잘못 고른 듯함';
            } elseif ($in && $out) {
                $out = null;
            }
        }
        $inAt = $in ? $min($in) : null;
        $outAt = $out ? $min($out) : null;
        $base = $in ?? $out;

        // 근무조와 요청사항에 적은 시각
        $start = $end = null;
        if (preg_match('/^(\d+):(\d+)~(\d+):(\d+)$/', (string)$base['shift'], $m)) {
            $start = $m[1] * 60 + $m[2];
            $end = $m[3] * 60 + $m[4];
            if ($end <= $start) {
                $end += 1440;
            }
        }
        // 이른 출근
        $clock = $inAt;
        $dayFrom = (int)($set['work_from'] ?? 0);
        if ($inAt !== null && $inAt < $dayFrom && ($end === null || $end <= 1440) && ($outAt === null || $outAt > $dayFrom)) {
            $inAt = $dayFrom;
        }
        $ruleEnd = null;
        foreach (self::ENDS as $r) {
            $t = (int)substr($r['end'], 0, 2) * 60 + (int)substr($r['end'], 3, 2);
            if ($end !== null && $start < $t && $end > $t && $base['center'] === $r['center'] && mb_strpos((string)$base['job'], $r['job']) !== false) {
                $end = $t;
                $ruleEnd = $r['end'];
            }
        }
        $shiftEnd = $end;
        $said = ['in' => null, 'out' => null];
        $notes = [];
        foreach ($scans as $s) {
            if ($s['note'] === null || $s['note'] === '') {
                continue;
            }
            $notes[] = $s['note'];
            foreach (self::noted($s['note'], $s['kind']) as $k => $t) {
                $said[$k] = $t;
            }
        }
        if (!empty($base['shift_set']) && !$strict && $start !== null && $said['in'] !== null && $said['in'] < $start) {
            $said['in'] = null;
        }
        $noteText = implode(' ', $notes);
        $extra = implode(' ', array_filter(array_column($scans, 'extra')));
        $holiday = mb_strpos($extra, '휴일') !== false;
        $half = (bool)preg_match('/반차|반반차/u', $noteText);
        $claimed = mb_strpos($extra, '추가근무') !== false || mb_strpos($noteText, '잔업') !== false;

        // 설문으로 신청했는지 (승인이 필요한 날에도 보여 주기만 함)
        $survey = $claimed || $holiday ? ['min' => null] : null;
        if ($said['out'] !== null && $shiftEnd !== null && $said['out'] > $shiftEnd && ($said['in'] === null || abs($said['in'] - $start) < 60)) {
            $survey = ['min' => $said['out'] - $shiftEnd];
        }

        $hours = $off ? null : $base['hours'] ?? null;
        if ($hours) {
            [$start, $end] = $hours;
            $start = $said['in'] !== null && $said['in'] > $start && $said['in'] < $end ? $said['in'] : $start;
            $end = $said['out'] !== null && $said['out'] > $start && $said['out'] < $end ? $said['out'] : $end;
            $shiftEnd = $end;
            $base['shift'] = self::hm($start) . '~' . self::hm($end);
            $ruleEnd = $survey = $said['in'] = $said['out'] = null;
            $claimed = false;
        }

        $sooner = false; // 근무조보다 일찍 나온다고 적었지만 승인이 필요한 날
        if ($strict) {
            $claimed = false;
            $holiday = $off && $ok; // 평일에 '휴일특근'을 골라도 평일로 봄
            if ($off) {
                $start = $end = $shiftEnd = $said['in'] = $said['out'] = null;
            } elseif ($start !== null && $said['in'] !== null && $said['in'] < $start) {
                $said['in'] = null;
                $sooner = true;
            }
        }

        // 근무조와 다른 시간에 일하는 사람 (예: 10~19시 근무조를 고르고 "17시출근")
        $own = $said['in'] !== null && ($start === null || abs($said['in'] - $start) >= 60);
        if ($said['in'] !== null) {
            $start = $said['in'];
        }
        if ($own) {
            $shiftEnd = $end = $said['out'];
        }

        $late = 0;
        if ($inAt !== null && $start !== null && !$half && $clock - $start > (int)$set['late_grace']) {
            $late = $clock - $start;
            if ($late >= self::FAR) {
                $late = 0;
                $flags[] = 'check';
                $why[] = '근무조' . ($said['in'] === null ? "({$base['shift']})" : '') . ' 시작과 출근 시각이 3시간 넘게 차이 남';
            } else {
                $flags[] = 'late';
            }
        }
        $early = 0;
        if ($outAt !== null && $end !== null && !$half && !$holiday && $end - $outAt > (int)$set['early_grace']) {
            $early = $end - $outAt;
            $flags[] = 'early';
        }
        if ($half) {
            $flags[] = 'half';
        }

        // 일찍 찍은 출근: 세기 시작하는 때는 근무조 시작. 근무조가 시작하기도 전에 퇴근했으면 근무조를 잘못 고른 것으로 보고 찍은 때부터
        $from = $inAt;
        $ahead = 0;
        if ($inAt !== null && $start !== null && $inAt < $start) {
            $far = $start - $inAt >= self::FAR && empty($base['shift_set']) && !$hours;
            $from = $far && $outAt !== null && $outAt <= $start ? $inAt : $start;
            $ahead = $from - $inAt;
            if ($far) {
                $flags[] = 'check';
                $why[] = '근무조' . ($said['in'] === null ? "({$base['shift']})" : '') . ' 시작보다 3시간 넘게 일찍 출근함';
            }
        }

        // 추가근무
        $ot = $over = 0;
        $payEnd = $outAt;
        $until = null;
        // 근무조가 끝난 뒤에 나온 날은 나온 때부터 셈 (있지 않던 시간이 연장으로 잡히지 않게)
        $after = $shiftEnd === null ? null : max($shiftEnd, $inAt ?? $shiftEnd);
        if ($outAt !== null && $shiftEnd !== null && !$own) {
            if ($said['out'] !== null && $said['out'] > $shiftEnd && !$strict) {
                $until = $said['out'] - $outAt > 15 ? $outAt : $said['out'];
            } elseif ($claimed) {
                $until = $outAt;
            }
            if ($until !== null) {
                $ot = $holiday ? 0 : max(0, $until - $after);
                $payEnd = max($until, min($outAt, $shiftEnd));
            } elseif ($outAt > $shiftEnd) {
                $over = $outAt - $after >= 30 ? $outAt - $after : 0;
                $payEnd = $shiftEnd;
            }
        } elseif ($own && $outAt !== null && $end !== null) {
            $payEnd = min($outAt, $end);
        }

        // 승인된 추가근무
        $paid = null;
        if ($inAt !== null && $outAt !== null && ($strict || ($ok && !$holiday && empty($rule['off'])))) {
            $done = self::merge(array_map(fn($x) => [max($x[0], $inAt), min($x[1], $outAt)], $ok));
            if ($off) {
                $paid = $done;
                $over = $outAt - $inAt - self::sum($paid);
            } else {
                $extraAt = $until !== null ? [[$after, $until]] : [];
                foreach ($done as [$a, $b]) {
                    if ($start !== null) {
                        $extraAt[] = [$a, min($b, $start)];
                    }
                    $extraAt[] = [max($a, $shiftEnd ?? $start ?? $a), $b];
                }
                $extraAt = self::merge($extraAt);
                $ot = self::sum($extraAt);
                $paid = self::merge(array_merge([[$from, $payEnd]], $extraAt));
                if ($until === null) {
                    $over = $shiftEnd !== null ? max(0, $outAt - $after) - self::sum(self::merge(array_map(fn($x) => [max($x[0], $shiftEnd), $x[1]], $extraAt))) : 0;
                    $over += $sooner ? max(0, $start - $inAt) - self::sum(self::merge(array_map(fn($x) => [$x[0], min($x[1], $start)], $extraAt))) : 0;
                }
            }
            $over = $over >= 30 ? $over : 0;
        }

        if ($hours && $inAt !== null && $outAt !== null) {
            // 정해진 시간보다 일찍 오거나 늦게 간 시간은 세지 않음
            $over = 0;
            $paid = self::merge(array_merge([[max($inAt, $start), min($outAt, $end)]], $extraAt ?? []));
        }

        // 인정 시간: 근무 시작 전 대기와 신청하지 않은 연장은 빼고, 휴게시간도 뺌
        $work = null;
        if ($inAt !== null && $payEnd !== null) {
            $work = $paid !== null ? self::sum($paid) : max(0, $payEnd - $from);
            foreach (self::BREAKS as [$over8, $rest]) {
                if ($work > $over8) {
                    $work -= $rest;
                    break;
                }
            }
        }

        // 신청한 시간과 견줄 실제 시간: 평일은 더 일한 시간, 토·휴일은 있던 시간 전부
        $real = $holiday || !empty($rule['off']) || date('N', $zero) >= 6 ? ($inAt !== null && $outAt !== null ? max(0, $outAt - $inAt) : null) : $ot + $over;

        $fix = $first['fix'] ?? null;
        $unpaid = null;
        if ($fix && $fix['ot'] !== null) {
            if ($holiday || !empty($rule['off']) || date('N', $zero) >= 6) {
                // 토·휴일은 고친 값이 일한 시간 전부
                $unpaid = $inAt !== null && $outAt !== null ? max(0, $outAt - $inAt - $fix['ot'] - 60) : 0;
                [$work, $ot] = [$fix['ot'], 0];
            } else {
                $unpaid = max(0, $over + $ot - $fix['ot']);
                $work = $work === null ? null : max(0, $work - $ot) + $fix['ot'];
                $ot = $fix['ot'];
            }
            [$over, $paid] = [0, null];
        }
        if ($fix && ($fix['in'] || $fix['out'])) {
            $flags = array_diff($flags, ['check']);
            $why = [];
        }

        if (!$off && !$hours && (string)($base['shift'] ?? '') === '') {
            // 고를 근무조가 없던 직원. 직원 등록에서 근무조를 지정하면 그 근무조로 다시 계산됨
            $flags[] = 'check';
            $why[] = '근무조 없음';
        }
        $quota = $base['quota'] ?? null;
        if ($quota) {
            $why[] = "{$quota['from']} 정원 {$quota['n']}명이 차서 " . ($quota['none'] ? '넘쳤는데 옮길 다음 근무조가 없음' : "{$base['shift']} 근무조로 인정");
            if ($quota['none'] && !($fix && ($fix['in'] || $fix['out']))) {
                $flags[] = 'check';
            }
        }

        if ($outAt === null) {
            $nowMin = intdiv($now - $zero, 60);
            $flags[] = $nowMin < max(1440, ($end ?? 0) + self::FAR) && $date === date('Y-m-d', $now) ? 'working' : 'no_out';
        }
        if ($inAt === null) {
            $flags[] = 'no_in';
        }

        // 급여의 주말·야간도 같은 때부터. 승인된 이른 시간이 있으면 그때부터
        $countAt = $ahead ? min([$from, ...array_map(fn($x) => max($x[0], $inAt), $ok)]) : $inAt;

        return [
            'date' => $date,
            'worker' => $base['worker'],
            'key' => $base['worker_key'],
            'center' => $base['center'],
            'company' => $base['company'],
            'job' => $base['job'],
            'shift' => $base['shift'],
            'start' => $own ? self::hm($start) : null,
            'end' => $own ? null : $ruleEnd,
            'in' => $clock === null ? null : self::hm($clock),
            'out' => $outAt === null ? null : self::hm($outAt),
            'late' => $late,
            'early' => $early,
            'ot' => $ot,
            'over' => $over,
            'real' => $real,
            'work' => $work,
            'holiday' => $holiday,
            'flags' => array_values(array_unique($flags)),
            'why' => implode(', ', array_unique($why)),
            'note' => implode(' / ', array_unique($notes)),
        ] + ($paid !== null ? ['paid' => $paid] : []) // 급여에서 밤·주말 시간을 셀 때 씀
          + ($ok ? ['approved' => implode(', ', array_map(fn($x) => self::hm($x[0]) . '~' . self::hm($x[1]), $ok))] : [])
          + ($survey ? ['survey' => $survey] : [])
          + ($strict ? ['strict' => true] : [])
          + ($quota ? ['quota' => $quota] : [])
          + (!empty($base['shift_set']) && !$quota && ($base['shift_was'] ?? null) && $base['shift_was'] !== $base['shift'] ? ['picked' => $base['shift_was']] : []) // 지정 근무조와 다르게 고른 것
          + ($countAt !== $clock ? ['count_from' => self::hm($countAt)] : [])
          + ($ahead >= 30 ? ['ahead' => ['from' => self::hm($inAt), 'to' => self::hm($from)]] : []) // 일찍 나와서 세지 않은 시간
          + ($unpaid !== null ? ['unpaid' => $unpaid] : []) // 고친 연장에 들지 않은 시간 (급여의 야간 계산에서 뺌)
          + ($fix ? ['fix' => array_diff_key($fix, ['raw' => 1])] : []);
    }

    /** 겹치는 시간을 합침. 끝이 시작보다 이른 것은 버림 */
    private static function merge(array $list): array
    {
        $list = array_values(array_filter($list, fn($x) => $x[1] > $x[0]));
        sort($list);
        $out = [];
        foreach ($list as $x) {
            $n = count($out) - 1;
            if ($n >= 0 && $x[0] <= $out[$n][1]) {
                $out[$n][1] = max($out[$n][1], $x[1]);
            } else {
                $out[] = $x;
            }
        }
        return $out;
    }

    private static function sum(array $list): int
    {
        return array_sum(array_map(fn($x) => $x[1] - $x[0], $list));
    }

    public static function hm(int $m): string
    {
        return ($m >= 1440 ? '익일 ' : '') . sprintf('%02d:%02d', intdiv($m, 60) % 24, $m % 60);
    }

    /** 요청사항에 적은 시각: "08:00~18:30", "8시 ~ 18시 30분", "17시30분 출근", "21시퇴근", (출근할 때) "16시30분" */
    public static function noted(string $note, string $kind): array
    {
        $t = '(?<!\d)(\d{1,2})\s*(?:[:;]+|시(?!간))\s*(\d{1,2}(?!\d|\s*시|\s*:))?\s*분?';
        $at = fn($h, $m): ?int => (int)$h <= 24 && (int)$m <= 59 ? (int)$h * 60 + (int)$m : null;
        if (preg_match("/$t\s*[~\-–ㅡ]\s*$t/u", $note, $m)) {
            $r = ['in' => $at($m[1], $m[2] ?? 0), 'out' => $at($m[3], $m[4] ?? 0)];
            return $r['in'] !== null && $r['out'] !== null && $r['out'] > $r['in'] ? $r : [];
        }
        $out = [];
        if (preg_match("/$t\s*출근/u", $note, $m)) {
            $out['in'] = $at($m[1], $m[2] ?? 0);
        }
        if (preg_match("/$t\s*퇴근/u", $note, $m)) {
            $out['out'] = $at($m[1], $m[2] ?? 0);
        }
        if (!$out && preg_match("/^\s*$t\s*$/u", $note, $m)) {
            $out[$kind] = $at($m[1], $m[2] ?? 0);
        }
        return array_filter($out, fn($v) => $v !== null);
    }
}
