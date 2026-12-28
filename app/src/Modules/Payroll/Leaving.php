<?php
declare(strict_types=1);

namespace App\Modules\Payroll;

/**
 * 퇴사 정산 (12-28 사용자: 퇴사자는 정산기간에서 끊지 말고 모두 처리). DB 를 쓰지 않음.
 *  - 마지막 근무일 뒤에 오는 첫 지급일에, 그날까지 일한 것을 모두 넣음. 앞 정산기간이 아직 확정 전이면 이어 붙이고, 확정했으면 남은 날만
 *  - 이어 붙여도 일할계산의 분모는 정산기간마다 따로(segs). 한 기간으로 합치면 하루 금액이 달라짐
 *  - 지급일은 기한(퇴사 뒤 14일, 근로기준법 제36조)을 넘기지 않게 당김. 사람이 바꿀 수 있음
 *  - 국민연금·건강보험은 상실월(마지막 근무일이 든 달)에 한 번. 그달 지급일의 급여에서 이미 빼면 또 빼지 않음
 */
class Leaving
{
    /** 임금을 모두 주어야 하는 날수 */
    private const DUE = 14;

    /**
     * @param array $rule 지급 조건 (Settings::ruleOf)
     * @param string $since 우리 직원으로 일하기 시작한 날
     * @param array<int, array{from:string,to:string,pay_on:string,insured:bool}> $slips 그 직원의 확정한 급여
     * @return array|null start: 합치기 전 시작일, from~to: 정산할 기간(to = 마지막 근무일), segs: 정산기간들, taken: 보험료를 이미 뺀 지급일
     */
    public static function plan(array $rule, string $left, string $since, array $slips): ?array
    {
        $in = self::at($rule, $left);
        $first = self::next($rule, $left);
        if (!$in || !$first) {
            return null;
        }
        $segs = [$in];
        if ($first[1] < $left && $first[1] < $in[0] && $since <= $first[1]) {
            array_unshift($segs, $first);
        }
        $start = $from = $segs[0][0];
        $due = self::add($left, self::DUE);
        $out = ['left_on' => $left, 'due' => $due, 'start' => $start, 'done' => false];
        $over = array_filter($slips, fn($s) => $s['from'] <= $left && $s['to'] >= $start);
        if ($over) {
            $last = max(array_column($over, 'to'));
            if ($last >= $left) {
                return ['done' => true] + $out;
            }
            $from = self::add($last, 1);
            $segs = array_values(array_filter($segs, fn($s) => $s[1] >= $from)) ?: [$in];
        }
        return $out + ['from' => $from, 'to' => $left, 'pay_on' => min($first[2], $due), 'segs' => array_map(fn($s) => [$s[0], $s[1]], $segs), 'taken' => $rule['type'] === 'week' ? null : self::taken($rule, $left, $since, $segs[0][0], $slips)];
    }

    /** 상실월의 보험료를 이미 뺀(뺄) 지급일. 없으면 null */
    private static function taken(array $rule, string $left, string $since, string $from, array $slips): ?string
    {
        $month = substr($left, 0, 7);
        foreach ($slips as $s) {
            if ($s['insured'] && substr($s['pay_on'], 0, 7) === $month) {
                return $s['pay_on'];
            }
        }
        // 앞 정산기간이 같은 달에 지급되면 거기서 뺌
        $prev = self::at($rule, self::add($from, -1));
        if (!$prev || substr($prev[2], 0, 7) !== $month || $since > $prev[1]) {
            return null;
        }
        foreach ($slips as $s) {
            if ($s['from'] <= $prev[1] && $s['to'] >= $prev[0]) {
                return null; // 확정했는데 보험료를 빼지 않은 급여
            }
        }
        return $prev[2];
    }

    /** 그날이 든 정산기간 [시작, 끝, 지급일]. 주급은 월~토라 일요일은 앞 주에 넣음 */
    public static function at(array $rule, string $day): ?array
    {
        if ($rule['type'] === 'week' && date('w', strtotime($day)) === '0') {
            $day = self::add($day, -1);
        }
        for ($i = 0; $i <= 75; $i++) {
            $pay = self::add($day, $i);
            $p = Settings::period($rule, $pay);
            if ($p && $p[0] <= $day && $p[1] >= $day) {
                return [$p[0], $p[1], $pay];
            }
        }
        return null;
    }

    /** 그날 뒤 첫 지급일의 정산기간 */
    private static function next(array $rule, string $day): ?array
    {
        for ($i = 1; $i <= 45; $i++) {
            $pay = self::add($day, $i);
            if ($p = Settings::period($rule, $pay)) {
                return [$p[0], $p[1], $pay];
            }
        }
        return null;
    }

    public static function add(string $day, int $n): string
    {
        return date('Y-m-d', strtotime("$day $n day"));
    }
}
