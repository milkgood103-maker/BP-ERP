<?php
declare(strict_types=1);

namespace App\Modules\Payroll;

/**
 * 근로소득 간이세액표 (소득세법 시행령 별표 2, 2026-03-01 이후 원천징수분).
 * 표를 통째로 넣는 대신 표를 만드는 계산식을 씀. 표 전체(77만~1,000만원, 가족 1~11명, 7,117칸)와 대조했고, 끝자리 처리 때문에 10원 다른 8칸은 ODD 에 표의 값을 적음.
 * 표가 개정되면 CHILD 와 아래 식을 바꾸고 tests/PayrollTest.php 의 표 값도 새 표로 바꿀 것.
 */
class TaxTable
{
    public const SINCE = '2026-03-01';
    /** 8~20세 자녀 1명, 2명, 그 뒤 한 명마다 */
    private const CHILD = [20830, 45830, 33330];
    /** 표의 값이 식보다 10원 큰 칸 [구간 시작][가족 수] */
    private const ODD = [2270000 => [3 => 11960, 5 => 5210], 2520000 => [4 => 13580, 6 => 6830], 2680000 => [1 => 46540], 2700000 => [5 => 14020, 7 => 7270], 2750000 => [1 => 52530]];
    /** 월급여 1,000만원 초과: [기준, 더하는 금액, 초과분 세율] */
    private const OVER = [[87000000, 31034600, 0.45], [45000000, 13394600, 0.42], [30000000, 7394600, 0.4], [28000000, 6610600, 0.392], [14000000, 1397000, 0.3724], [10000000, 25000, 0.343]];

    /** @param int $pay 비과세를 뺀 월급여, $family 본인 포함 공제대상 가족 수, $children 그 가운데 8~20세 자녀 수 */
    public static function tax(int $pay, int $family = 1, int $children = 0): int
    {
        $family = max(1, $family);
        if ($family > 11) {
            $t = self::base($pay, 11) - (self::base($pay, 10) - self::base($pay, 11)) * ($family - 11);
        } else {
            $t = self::base($pay, $family);
        }
        if ($children > 0) {
            $t -= $children === 1 ? self::CHILD[0] : self::CHILD[1] + self::CHILD[2] * ($children - 2);
        }
        return max(0, $t);
    }

    private static function base(int $pay, int $n): int
    {
        if ($pay < 770000) {
            return 0;
        }
        if ($pay <= 10000000) {
            // 표의 한 줄은 구간 가운데 금액으로 계산되어 있음
            $step = $pay < 1500000 ? 5000 : ($pay < 3000000 ? 10000 : 20000);
            $from = intdiv($pay, $step) * $step;
            return self::ODD[$from][$n] ?? self::formula($pay === 10000000 ? $pay : $from + intdiv($step, 2), $n);
        }
        foreach (self::OVER as [$from, $add, $rate]) {
            if ($pay > $from) {
                return (int)(floor((self::formula(10000000, $n) + $add + ($pay - $from) * $rate) / 10 + 1e-6) * 10);
            }
        }
        return 0;
    }

    private static function formula(int $month, int $n): int
    {
        $g = $month * 12;
        // 근로소득공제
        $earned = $g <= 5e6 ? $g * .7 : ($g <= 15e6 ? 3.5e6 + ($g - 5e6) * .4 : ($g <= 45e6 ? 7.5e6 + ($g - 15e6) * .15
            : ($g <= 1e8 ? 12e6 + ($g - 45e6) * .05 : 14.75e6 + ($g - 1e8) * .02)));
        // 연금보험료공제
        $pension = floor(min($month, 4490000) / 1000) * 1000 * .045 * 12;
        // 특별소득공제 등: 가족 1명, 2명, 3명 이상
        $k = min($n, 3) - 1;
        $rate = $g <= 45e6 ? [.04, .04, .07] : ($g <= 70e6 ? [.015, .02, .05] : [.005, .01, .03]);
        $special = [3.1e6, 3.6e6, 5e6][$k] + $g * $rate[$k] - ($g > 30e6 && $g <= 45e6 ? ($g - 30e6) * .05 : 0) + ($k === 2 ? max(0, $g - 40e6) * .04 : 0);
        $base = max(0, $g - $earned - $n * 1.5e6 - $pension - $special);
        $tax = $base <= 14e6 ? $base * .06 : ($base <= 50e6 ? .84e6 + ($base - 14e6) * .15 : ($base <= 88e6 ? 6.24e6 + ($base - 50e6) * .24 : 15.36e6 + ($base - 88e6) * .35));
        // 근로소득세액공제와 한도
        $limit = $g <= 33e6 ? 740000 : ($g <= 55e6 ? 660000 : ($g <= 70e6 ? max(630000, 660000 - ($g - 55e6) / 2) : max(500000, 630000 - ($g - 70e6) / 2)));
        $credit = min($limit, $tax <= 5e5 ? $tax * .55 : 275000 + ($tax - 5e5) * .3);
        $won = (int)(floor(($tax - $credit) / 120 + 1e-6) * 10);
        return $won < 1000 ? 0 : $won;
    }
}
