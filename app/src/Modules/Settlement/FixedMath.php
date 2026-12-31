<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

/** 고정비 계산 (DB 없음). 화면의 fixed-calc.js 와 같은 식이고 같은 tests/fixed-cases.json 으로 시험 */
class FixedMath
{
    public const TAX = ['add' => '별도', 'in' => '포함', 'free' => '면세'];

    /** @return array{0:int,1:int} [공급가, 부가세] */
    public static function line(?float $price, float $qty, string $tax): array
    {
        $won = self::round(($price ?? 0) * $qty);
        if ($tax === 'free') {
            return [$won, 0];
        }
        if ($tax === 'in') {
            $supply = self::round($won / 1.1);
            return [$supply, $won - $supply];
        }
        return [$won, 0]; // 별도: 부가세는 합계에서 한 번만
    }

    /** @return array{supply:int,vat:int} 부가세 별도 줄은 공급가를 모아 10% (원 미만 버림, 세금계산서와 같게) */
    public static function total(array $lines): array
    {
        $supply = $vat = $base = 0;
        foreach ($lines as $l) {
            [$s, $v] = self::line($l['price'] === null ? null : (float)$l['price'], (float)$l['qty'], $l['tax']);
            $supply += $s;
            $vat += $v;
            $base += $l['tax'] === 'add' ? $s : 0;
        }
        return ['supply' => $supply, 'vat' => $vat + intdiv($base, 10)];
    }

    private static function round(float $v): int
    {
        return (int)round(round($v, 4));
    }
}
