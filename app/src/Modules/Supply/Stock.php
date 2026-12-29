<?php
declare(strict_types=1);

namespace App\Modules\Supply;

/** 한 센터·한 품목의 재고 계산 (DB 없음) */
class Stock
{
    /**
     * 마지막 실사 수량에서 시작해 그 뒤의 도착과 기록만 더함. 실사가 없으면 처음부터.
     * 실사 전날까지 도착한 것은 나중에 등록해도 이미 세어 넣은 것이라 다시 더하지 않음. 실사 당일은 실사한 뒤 새로 등록된 만큼만
     * @param array<array{0:string,1:int}> $arrivals [도착일, 받은 수량]
     * @param array<array{kind:string, delta:int, counted:?int, same_day:?int, on_date:string}> $moves 적은 순서
     */
    public static function now(array $arrivals, array $moves): int
    {
        $at = self::lastCount($moves);
        $last = $at === null ? null : $moves[$at];
        $sum = $last ? (int)$last['counted'] - (int)$last['same_day'] : 0;
        foreach ($arrivals as [$on, $qty]) {
            $sum += !$last || $on >= $last['on_date'] ? $qty : 0;
        }
        return $sum + array_sum(array_column($last ? array_slice($moves, $at + 1) : $moves, 'delta'));
    }

    /** 최소 재고까지 더 사야 할 수량. 이미 요청했거나 오는 중인 것은 뺌 */
    public static function short(int $stock, int $coming, int $min): int
    {
        return max(0, $min - max(0, $stock) - $coming);
    }

    /** 마지막 실사의 자리 */
    public static function lastCount(array $moves): ?int
    {
        for ($i = count($moves) - 1; $i >= 0; $i--) {
            if ($moves[$i]['kind'] === 'count') {
                return $i;
            }
        }
        return null;
    }

    /** 그 날 도착한 수량 @param array<array{0:string,1:int}> $arrivals */
    public static function arrivedOn(array $arrivals, string $on): int
    {
        return array_sum(array_map(fn($a) => $a[0] === $on ? $a[1] : 0, $arrivals));
    }
}
