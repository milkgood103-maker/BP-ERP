<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

/**
 * 연차 날수 (DB 없음, 12-29). 근로기준법 제60조, 입사일 기준
 *  - 1년 미만: 한 달 개근마다 1일, 모두 11일까지. 입사 1년이 되면 못 쓴 날은 없어짐
 *  - 1년부터: 15일, 3년부터 2년마다 1일씩 더해 25일까지. 1년 안에 씀
 *  개근과 80% 출근은 확인하지 않고 채운 것으로 봄 (다르면 [날수 고치기])
 */
class LeaveCalc
{
    /** @return array{from:string,to:string,given:int,years:int}|null 그날이 든 연차 기간과 받은 날수. 입사 전이면 null */
    public static function term(string $hired, string $on): ?array
    {
        if ($on < $hired) {
            return null;
        }
        $years = 0;
        while (self::add($hired, ($years + 1) * 12) <= $on) {
            $years++;
        }
        $from = self::add($hired, $years * 12);
        $to = date('Y-m-d', strtotime('-1 day', strtotime(self::add($hired, ($years + 1) * 12))));
        if ($years > 0) {
            return ['from' => $from, 'to' => $to, 'given' => min(25, 15 + intdiv($years - 1, 2)), 'years' => $years];
        }
        $months = 0;
        while ($months < 11 && self::add($hired, $months + 1) <= $on) {
            $months++;
        }
        return ['from' => $from, 'to' => $to, 'given' => $months, 'years' => 0];
    }

    /** 몇 달 뒤 같은 날. 없는 날이면 그달 마지막 날 (1/31 → 2/28) */
    public static function add(string $day, int $months): string
    {
        [$y, $m, $d] = array_map('intval', explode('-', $day));
        $n = $y * 12 + $m - 1 + $months;
        $first = sprintf('%04d-%02d-01', intdiv($n, 12), $n % 12 + 1);
        return substr($first, 0, 8) . sprintf('%02d', min($d, (int)date('t', strtotime($first))));
    }

    /** 쉬는 평일 @return string[] */
    public static function dates(string $from, string $to, array $holidays): array
    {
        $out = [];
        for ($t = strtotime($from); $t <= strtotime($to); $t = strtotime('+1 day', $t)) {
            $d = date('Y-m-d', $t);
            if (date('N', $t) < 6 && !isset($holidays[$d])) {
                $out[] = $d;
            }
        }
        return $out;
    }

    /**
     * @param array $list 신청 [{kind, dates, status}] @param array $adjusts [{on_date, days}]
     * @return array|null term + {adjust, used, wait, left}
     */
    public static function balance(?string $hired, string $on, array $list, array $adjusts): ?array
    {
        $t = $hired ? self::term($hired, $on) : null;
        if (!$t) {
            return null;
        }
        $sum = ['approved' => 0.0, 'wait' => 0.0];
        foreach ($list as $r) {
            $one = ['annual' => 1.0, 'half' => 0.5][$r['kind']] ?? 0;
            if ($one && isset($sum[$r['status']])) {
                $sum[$r['status']] += $one * count(array_filter($r['dates'], fn($d) => $d >= $t['from'] && $d <= $t['to']));
            }
        }
        $adjust = (float)array_sum(array_map(fn($a) => $a['on_date'] >= $t['from'] && $a['on_date'] <= $t['to'] ? (float)$a['days'] : 0, $adjusts));
        return $t + ['adjust' => $adjust, 'used' => $sum['approved'], 'wait' => $sum['wait'], 'left' => $t['given'] + $adjust - $sum['approved']];
    }
}
