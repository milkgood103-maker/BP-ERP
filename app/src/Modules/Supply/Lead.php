<?php
declare(strict_types=1);

namespace App\Modules\Supply;

/** 구매에 걸린 날수와 비용 집계 (DB 없음) */
class Lead
{
    /** 두 날짜 사이 날수. 먼저 사고 요청을 나중에 적은 줄은 0일 */
    public static function days(?string $from, ?string $to): ?int
    {
        return $from && $to ? max(0, (int)round((strtotime($to) - strtotime($from)) / 86400)) : null;
    }

    /** @param array<?int> $list 비어 있는 값은 빼고 평균 (소수 첫째 자리) */
    public static function avg(array $list): ?float
    {
        $list = array_filter($list, fn($v) => $v !== null);
        return $list ? round(array_sum($list) / count($list), 1) : null;
    }

    /**
     * 한 해의 줄을 카테고리·센터·청구처·품목마다 달별 금액·수량으로
     * @param array $rows [{m 1~12, category, center, bill, item, amount, buy_qty}]
     * @return array<string, array<array{name:string, won:int[], qty:int[], won_sum:int, qty_sum:int}>>
     */
    public static function months(array $rows): array
    {
        $out = ['category' => [], 'center' => [], 'bill' => [], 'item' => []];
        foreach ($rows as $r) {
            foreach (array_keys($out) as $by) {
                $x = $out[$by][$r[$by]] ?? ['name' => (string)$r[$by], 'won' => array_fill(0, 12, 0), 'qty' => array_fill(0, 12, 0), 'won_sum' => 0, 'qty_sum' => 0];
                $x['won'][$r['m'] - 1] += (int)$r['amount'];
                $x['qty'][$r['m'] - 1] += (int)$r['buy_qty'];
                $x['won_sum'] += (int)$r['amount'];
                $x['qty_sum'] += (int)$r['buy_qty'];
                $out[$by][$r[$by]] = $x;
            }
        }
        return array_map(function ($list) {
            $list = array_values($list);
            usort($list, fn($a, $b) => [$b['won_sum'], $a['name']] <=> [$a['won_sum'], $b['name']]);
            return $list;
        }, $out);
    }
}
