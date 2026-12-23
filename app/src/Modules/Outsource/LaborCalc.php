<?php
declare(strict_types=1);

namespace App\Modules\Outsource;

/**
 * 외부 인력비 계산 (DB 없음). 센터마다 설정한 단가 × 출퇴근 기록의 일수·시간.
 *  매출은 매출이 발생하는 센터만, 매입은 모든 센터. 금액은 부가세 별도
 */
class LaborCalc
{
    public const UNITS = ['day' => '일당', 'hour' => '시급'];
    public const QTY = ['days', 'hours', 'ot'];
    /** 지급 증빙. 없으면 없다고 그대로 보여 줌 */
    public const PROOFS = ['tax' => '세금계산서', 'withhold' => '원천징수 신고', 'none' => '증빙 없음'];
    public const PRICES = ['sell', 'sell_ot', 'buy', 'buy_ot'];

    /** 센터와 업무가 모두 맞는 설정을 먼저, 없으면 업무를 비운 설정 */
    public static function match(array $rules, ?string $center, ?string $job): ?int
    {
        $any = null;
        foreach ($rules as $i => $r) {
            if ($r['center'] !== $center) {
                continue;
            }
            if ($r['job'] === null) {
                $any ??= $i;
            } elseif ($r['job'] === $job) {
                return $i;
            }
        }
        return $any;
    }

    /**
     * 한 사람이 한 설정에서 일한 날들 → 일수·시간. 연장은 설문에 신청한 것만 하루 30분 단위
     * @param array $days Judge::day 결과들
     */
    public static function hours(array $days, string $today): array
    {
        $q = array_fill_keys(self::QTY, 0);
        $broken = $half = [];
        $over = 0;
        foreach ($days as $x) {
            $label = (int)substr($x['date'], 5, 2) . '/' . (int)substr($x['date'], 8);
            $ot = floor(($x['ot'] + 5) / 30) / 2;
            $q['days']++;
            $q['ot'] += $ot;
            $q['hours'] += round(max(0, ($x['work'] ?? 0) - $x['ot']) / 30) / 2;
            $over += $x['over'];
            if ($x['date'] < $today && ($x['in'] === null || $x['out'] === null || in_array('check', $x['flags'], true))) {
                $broken[] = $label;
            }
            if (in_array('half', $x['flags'], true)) {
                $half[] = $label;
            }
        }
        $warn = [];
        if ($broken) {
            $warn[] = '출근이나 퇴근 기록을 확인할 날 ' . implode(', ', $broken);
        }
        if ($half) {
            $warn[] = '반차로 적은 날도 1일로 셈 ' . implode(', ', $half);
        }
        if ($over) {
            $warn[] = '신청하지 않은 연장 ' . round($over / 60, 1) . '시간은 넣지 않음';
        }
        return ['qty' => $q, 'warn' => $warn];
    }

    /** @param array $q 일수(days), 정규 시간(hours), 연장 시간(ot) */
    public static function money(array $rule, array $q): array
    {
        $n = $rule['unit'] === 'hour' ? $q['hours'] : $q['days'];
        $sell = $rule['sale'] ? (int)round($rule['sell'] * $n + $rule['sell_ot'] * $q['ot']) : 0;
        $buy = (int)round($rule['buy'] * $n + $rule['buy_ot'] * $q['ot']);
        return ['sell' => $sell, 'buy' => $buy, 'gain' => $sell - $buy];
    }

    public static function sum(array $rows): array
    {
        $o = [];
        foreach (['sell', 'buy', 'gain'] as $k) {
            $o[$k] = array_sum(array_column($rows, $k));
        }
        return $o;
    }

    /** 실제 지급 합계, 증빙 없는 금액 */
    public static function paid(array $pays): array
    {
        return ['total' => array_sum(array_column($pays, 'amount')), 'none' => array_sum(array_column(array_filter($pays, fn($p) => $p['proof'] === 'none'), 'amount'))];
    }
}
