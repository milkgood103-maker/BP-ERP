<?php
declare(strict_types=1);

namespace App\Modules\Outsource;

/**
 * 도급비 계산 (DB 없음). 도급사가 보내는 [청구서] 시트와 같은 식.
 *  지급액 = 기본급(직책수당 포함) × 근무일 ÷ 그달 일수 + 연장 + 심야 + 휴일(하루 정액) − 지각·조퇴
 *  공급가액 = 지급액 + 보험(지급액의 %, 요양은 건강보험의 %) + 1인당 관리비
 * 사람마다 원 단위로 자르지 않고 합계에서 한 번만 반올림 (도급사 엑셀과 1원도 다르지 않게)
 */
class Calc
{
    /** 새 도급사의 처음 값. 디앤비로지스 2026년 10월 정산서의 단가 */
    public const DEFAULTS = ['base' => 3200000, 'lead' => 300000, 'hourly' => 10320, 'holiday' => 190000, 'fee' => 125044, 'ot_x' => 1.5, 'night_x' => 2.0,
        'health' => 3.595, 'care' => 13.14, 'pension' => 4.75, 'accident' => 2.0, 'employ' => 0.9, 'vat' => 10.0, 'fee_days' => 1];
    /** 평일로 이만큼 이어서 출근 기록이 없으면 퇴사했는지 물음 */
    public const GONE = 5;
    /** 구분 (12-23 사용자): 조장은 기본급에 조장 수당(lead)을 더하고 나머지는 피커와 같음 */
    public const ROLES = ['lead' => '조장', 'picker' => '피커'];
    /** 사람마다 다르게 적을 수 있는 단가. 비우면 공통 단가 */
    public const OWN = ['base', 'hourly', 'holiday', 'fee'];
    public const QTY = ['absent', 'ot', 'night', 'holiday', 'late'];

    /**
     * @param array $p 인원 {name, hired_on, left_on, allow, base?, hourly?, holiday?, fee?}
     * @param array $q 결근(일), 연장·심야(시간), 휴일(일), 지각·조퇴(시간)
     */
    public static function person(array $common, array $p, string $ym, array $q): array
    {
        $r = $common;
        foreach (self::OWN as $k) {
            $r[$k] = $p[$k] ?? $common[$k];
        }
        [$from, $to, $total] = self::span($p, $ym);
        $inside = $from > $to ? 0 : (int)round((strtotime($to) - strtotime($from)) / 86400) + 1;
        $days = max(0, $inside - $q['absent']);
        $o = [
            'month_days' => $total, 'days' => $days,
            'base' => ($r['base'] + ($p['allow'] ?? 0)) / $total * $days,
            'ot' => $r['hourly'] * $r['ot_x'] * $q['ot'],
            'night' => $r['hourly'] * $r['night_x'] * $q['night'],
            'holiday' => $r['holiday'] * $q['holiday'],
            'late' => -$r['hourly'] * $q['late'],
        ];
        $o['wage'] = $o['base'] + $o['ot'] + $o['night'] + $o['holiday'] + $o['late'];
        $o['health'] = $o['wage'] * $r['health'] / 100;
        $o['care'] = $o['health'] * $r['care'] / 100;
        foreach (['pension', 'accident', 'employ'] as $k) {
            $o[$k] = $o['wage'] * $r[$k] / 100;
        }
        $o['ins'] = $o['health'] + $o['care'] + $o['pension'] + $o['accident'] + $o['employ'];
        $o['fee'] = $days > 0 || $q['holiday'] > 0 ? $r['fee'] * ($r['fee_days'] ? $days / $total : 1) : 0; // 하루도 일하지 않은 사람은 관리비도 없음. fee_days = 근무일만큼 (12-28 사용자: 일할계산, 결근일도 뺌. 연차는 근무일)
        $o['total'] = $o['wage'] + $o['ins'] + $o['fee'];
        return $o;
    }

    /** @param array $rows person() 결과들 */
    public static function total(array $rows, float $vat): array
    {
        $supply = (int)round(array_sum(array_column($rows, 'total')));
        $tax = (int)round($supply * $vat / 100);
        return ['supply' => $supply, 'vat' => $tax, 'sum' => $supply + $tax];
    }

    /** 이 달에 일한 기간 [시작, 끝, 그달 일수]. 입사 전과 퇴사 뒤는 뺌 */
    public static function span(array $p, string $ym): array
    {
        $first = "$ym-01";
        $last = date('Y-m-t', strtotime($first));
        return [max($first, $p['hired_on'] ?? '' ?: $first), min($last, $p['left_on'] ?? '' ?: $last), (int)substr($last, 8)];
    }

    /**
     * 출퇴근 판정(Judge::day)으로 한 달 시간 세기
     *  - 연장은 요청사항에 적은(신청한) 것만, 하루마다 30분 단위 (5분 모자란 것은 봐줌). 22시 뒤는 심야로
     *  - 토·일·휴무일에 나오면 휴일 1일(정액)이고 연장·지각은 따로 세지 않음
     *  - 기록이 없는 평일은 결근으로 세고 날짜를 알림. 연차로 고른 날($marks)은 근무일로 침 (12-28 사용자)
     *  - list 는 날마다 어떻게 셌는지 (12-28 사용자: 급여처럼 일자별 기록). 쉬는 날과 결근도 한 줄씩
     * @param array $days 날짜 => Judge 결과
     * @param array $marks 날짜 => leave(연차) | absent(결근). 고르지 않은 날은 결근으로 셈
     */
    public static function hours(array $days, array $p, string $ym, array $holidays, string $today, array $marks = []): array
    {
        $q = array_fill_keys(self::QTY, 0);
        $warn = $missing = $broken = $list = [];
        $over = $leave = 0;
        [$from, $to] = self::span($p, $ym);
        for ($t = strtotime($from); ($d = date('Y-m-d', $t)) <= $to; $t = strtotime('+1 day', $t)) {
            $off = date('N', $t) >= 6 || isset($holidays[$d]);
            $x = $days[$d] ?? null;
            $label = (int)substr($d, 5, 2) . '/' . (int)substr($d, 8);
            if (!$x) {
                $mark = $marks[$d] ?? null;
                if (!$off && $d < $today) {
                    if ($mark === 'leave') {
                        $leave++;
                    } else {
                        $q['absent']++;
                    }
                    if (!$mark) {
                        $missing[] = $label;
                    }
                }
                if ($d <= $today) {
                    $list[] = ['date' => $d, 'type' => $off ? 'off' : ($d < $today ? 'absent' : 'wait'), 'mark' => $mark, 'in' => null, 'out' => null];
                }
                continue;
            }
            $check = $d < $today && ($x['in'] === null || $x['out'] === null || in_array('check', $x['flags'], true));
            if ($check) {
                $broken[] = $label;
            }
            $row = ['date' => $d, 'type' => $off ? 'holiday' : 'day', 'in' => $x['in'], 'out' => $x['out'], 'late' => 0, 'ot' => 0, 'night' => 0, 'over' => $off ? 0 : $x['over'], 'check' => $check, 'fix' => $x['fix'] ?? null, 'auto' => $x['ot'], 'work' => $x['work'] ?? null, 'real' => $x['real'] ?? null, 'survey' => $x['survey'] ?? null, 'why' => $check ? $x['why'] ?? '' : ''];
            if ($off) {
                $q['holiday']++;
                $list[] = $row;
                continue;
            }
            // 화면에서 고친 연장은 30분 단위로 자르지 않고 적은 대로
            $ot = isset($x['fix']['ot']) ? round($x['ot'] / 60, 2) : self::half($x['ot']);
            $night = min($ot, self::half(max(0, self::min($x['out']) - 1320)));
            $late = round(($x['late'] + $x['early']) / 30) / 2;
            $q['ot'] += $ot - $night;
            $q['night'] += $night;
            $q['late'] += $late;
            $over += $x['over'];
            $list[] = ['ot' => $ot - $night, 'night' => $night, 'late' => $late] + $row;
        }
        $after = array_filter(array_keys($days), fn($d) => $d > $to);
        if ($after) {
            sort($after);
            $warn[] = '퇴사일 뒤에 출근 기록이 있음: ' . implode(', ', array_map(fn($d) => (int)substr($d, 5, 2) . '/' . (int)substr($d, 8), $after)) . ' (금액에 넣지 않음)';
        }
        if ($missing) {
            $warn[] = '출근 기록이 없는 평일 ' . implode(', ', $missing) . ' → 결근으로 계산 중. 결근인지 연차인지 골라 주세요';
        }
        if ($broken) {
            $warn[] = '출근이나 퇴근 기록을 확인할 날 ' . implode(', ', $broken);
        }
        if ($over) {
            $warn[] = '신청하지 않은 연장 ' . round($over / 60, 1) . '시간은 넣지 않음';
        }
        return ['qty' => $q, 'warn' => $warn, 'list' => $list, 'leave' => $leave, 'unset' => count($missing)];
    }

    /** 마지막 출근 뒤로 이어서 기록이 없는 평일 수 ($until 까지) */
    public static function idle(string $last, string $until, array $holidays): int
    {
        $n = 0;
        for ($t = strtotime("$last +1 day"); ($d = date('Y-m-d', $t)) <= $until; $t = strtotime('+1 day', $t)) {
            $n += date('N', $t) < 6 && !isset($holidays[$d]) ? 1 : 0;
        }
        return $n;
    }

    private static function half(int $min): float
    {
        return floor(($min + 5) / 30) / 2;
    }

    private static function min(?string $hm): int
    {
        return $hm !== null && preg_match('/(익일 )?(\d+):(\d+)/u', $hm, $m) ? ($m[1] !== '' ? 1440 : 0) + $m[2] * 60 + $m[3] : 0;
    }
}
