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
     * @param array $set late_grace, early_grace (분)
     */
    public static function day(array $scans, array $set, int $now): array
    {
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
        $noteText = implode(' ', $notes);
        $extra = implode(' ', array_filter(array_column($scans, 'extra')));
        $holiday = mb_strpos($extra, '휴일') !== false;
        $half = (bool)preg_match('/반차|반반차/u', $noteText);
        $claimed = mb_strpos($extra, '추가근무') !== false || mb_strpos($noteText, '잔업') !== false;

        // 근무조와 다른 시간에 일하는 사람 (예: 10~19시 근무조를 고르고 "17시출근")
        $own = $said['in'] !== null && ($start === null || abs($said['in'] - $start) >= 60);
        if ($said['in'] !== null) {
            $start = $said['in'];
        }
        if ($own) {
            $shiftEnd = $end = $said['out'];
        }

        $late = 0;
        if ($inAt !== null && $start !== null && !$half && $inAt - $start > (int)$set['late_grace']) {
            $late = $inAt - $start;
            if ($late >= self::FAR) {
                $late = 0;
                $flags[] = 'check';
                $why[] = '근무조 시작과 출근 시각이 3시간 넘게 차이 남';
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

        // 추가근무
        $ot = $over = 0;
        $payEnd = $outAt;
        if ($outAt !== null && $shiftEnd !== null && !$own) {
            $until = null;
            if ($said['out'] !== null && $said['out'] > $shiftEnd) {
                $until = $said['out'] - $outAt > 15 ? $outAt : $said['out'];
            } elseif ($claimed) {
                $until = $outAt;
            }
            if ($until !== null) {
                $ot = $holiday ? 0 : max(0, $until - $shiftEnd);
                $payEnd = max($until, min($outAt, $shiftEnd));
            } elseif ($outAt > $shiftEnd) {
                $over = $outAt - $shiftEnd >= 30 ? $outAt - $shiftEnd : 0;
                $payEnd = $shiftEnd;
            }
        } elseif ($own && $outAt !== null && $end !== null) {
            $payEnd = min($outAt, $end);
        }

        // 인정 시간: 근무 시작 전 대기와 신청하지 않은 연장은 빼고, 휴게시간도 뺌
        $work = null;
        if ($inAt !== null && $payEnd !== null) {
            $from = $start !== null && $start - $inAt < self::FAR ? max($inAt, $start) : $inAt;
            $work = max(0, $payEnd - $from);
            foreach (self::BREAKS as [$over8, $rest]) {
                if ($work > $over8) {
                    $work -= $rest;
                    break;
                }
            }
        }

        if ($outAt === null) {
            $nowMin = intdiv($now - $zero, 60);
            $flags[] = $nowMin < max(1440, ($end ?? 0) + self::FAR) && $date === date('Y-m-d', $now) ? 'working' : 'no_out';
        }
        if ($inAt === null) {
            $flags[] = 'no_in';
        }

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
            'in' => $inAt === null ? null : self::hm($inAt),
            'out' => $outAt === null ? null : self::hm($outAt),
            'late' => $late,
            'early' => $early,
            'ot' => $ot,
            'over' => $over,
            'work' => $work,
            'holiday' => $holiday,
            'flags' => array_values(array_unique($flags)),
            'why' => implode(', ', array_unique($why)),
            'note' => implode(' / ', array_unique($notes)),
        ];
    }

    private static function hm(int $m): string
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
