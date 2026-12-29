<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\HttpException;

/**
 * 합적 분할 청구 계산
 *  - pallet / weight / cbm : 총 매출을 각 고객사의 수량 비율로 나눔. 원 단위 반올림 차액은 가장 큰 줄에 붙여 합계를 맞춤
 *  - fixed                 : 줄마다 입력한 금액 그대로, 총 매출 = 합계
 */
class ChargeCalculator
{
    public const BASES = ['pallet' => 'pallets', 'weight' => 'weight_kg', 'cbm' => 'cbm'];
    public const LABELS = ['pallet' => '파렛트 수', 'weight' => '중량', 'cbm' => 'CBM', 'fixed' => '고정 금액'];

    /**
     * @param array<int, array> $lines 각 줄: customer_id, billing_account_id, pallets|weight_kg|cbm|amount
     * @return array{total:int, lines: array<int, array>}
     */
    public static function allocate(string $basis, int $total, array $lines): array
    {
        if (!$lines) {
            throw HttpException::validation(['charges' => '분할 청구할 고객사를 1곳 이상 넣으세요.']);
        }
        if ($basis === 'fixed') {
            $sum = 0;
            foreach ($lines as &$l) {
                $l['amount'] = max(0, (int)round((float)($l['amount'] ?? 0)));
                $sum += $l['amount'];
            }
            unset($l);
            foreach ($lines as &$l) {
                $l['ratio'] = $sum > 0 ? round($l['amount'] / $sum, 6) : 0;
            }
            unset($l);
            return ['total' => $sum, 'lines' => $lines];
        }
        if (!isset(self::BASES[$basis])) {
            throw HttpException::validation(['split_basis' => '분할 기준이 올바르지 않습니다.']);
        }
        $field = self::BASES[$basis];
        $qtySum = 0.0;
        foreach ($lines as $l) {
            $q = (float)($l[$field] ?? 0);
            if ($q < 0) {
                throw HttpException::validation(['charges' => '수량은 0 이상이어야 합니다.']);
            }
            $qtySum += $q;
        }
        if ($qtySum <= 0) {
            throw HttpException::validation(['charges' => self::LABELS[$basis] . ' 값을 고객사별로 입력하세요.']);
        }
        $allocated = 0;
        $maxIdx = 0;
        foreach ($lines as $i => &$l) {
            $ratio = (float)($l[$field] ?? 0) / $qtySum;
            $l['ratio'] = round($ratio, 6);
            $l['amount'] = (int)floor($total * $ratio + 0.5);
            $allocated += $l['amount'];
            if ($l['amount'] > $lines[$maxIdx]['amount']) {
                $maxIdx = $i;
            }
        }
        unset($l);
        $lines[$maxIdx]['amount'] += $total - $allocated; // 반올림 차액 보정
        return ['total' => $total, 'lines' => $lines];
    }

    /**
     * 배차 한 건의 금액(추가비·매입 등)을 청구 비율로 나눔. 원 단위 차액은 비율이 가장 큰 줄(같으면 먼저 적은 줄)에 붙여 합계를 맞춤 (12-29)
     * @param array<int|string,float> $ratios 청구 줄 번호 => 비율 (번호 순서) @return array<int|string,int>
     */
    public static function share(int $total, array $ratios): array
    {
        if (!$ratios) {
            return [];
        }
        $out = array_map(fn($r) => (int)round($total * (float)$r), $ratios);
        $top = array_search(max($ratios), $ratios, false);
        $out[$top] += $total - array_sum($out);
        return $out;
    }

    /**
     * share 와 같은 규칙의 SQL. 청구 줄은 x, 배차는 d 로 부르는 조회에서만
     * @param string $value 나눌 금액 (예: d.extra_sale). 비어 있으면 0
     */
    public static function shareSql(string $value): string
    {
        $v = "COALESCE($value, 0)";
        return "(ROUND($v * x.ratio) + IF(x.id = (SELECT y.id FROM dispatch_charges y WHERE y.dispatch_id = x.dispatch_id ORDER BY y.ratio DESC, y.id LIMIT 1),
            $v - (SELECT SUM(ROUND($v * z.ratio)) FROM dispatch_charges z WHERE z.dispatch_id = x.dispatch_id), 0))";
    }
}
