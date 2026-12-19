<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Db;
use App\Core\Region;

/** 배차 조건에 맞는 운송 단가 찾기 */
class RateService
{
    /**
     * @param array $q type(sale|purchase), customer_id, carrier_id, vehicle_type, date,
     *                 origin_sido/sigungu/dong, dest_sido/sigungu/dong
     */
    public static function match(array $q): ?array
    {
        $type = $q['type'] === 'purchase' ? 'purchase' : 'sale';
        $party = $type === 'sale' ? 'customer_id' : 'carrier_id';
        $partyId = $q[$party] ?? null;
        if (empty($q['dest_sido'])) {
            return null;
        }
        $date = $q['date'] ?: date('Y-m-d');
        $sql = "SELECT r.*,
                  ((r.$party IS NOT NULL) * 1000 + (r.vehicle_type IS NOT NULL) * 500
                   + (r.dest_dong IS NOT NULL) * 100 + (r.dest_sigungu IS NOT NULL) * 50
                   + (r.origin_dong IS NOT NULL) * 10 + (r.origin_sigungu IS NOT NULL) * 5 + (r.origin_sido IS NOT NULL) * 2) AS score
                FROM transport_rates r
                WHERE r.active = 1 AND r.rate_type = :type
                  AND (r.$party IS NULL OR r.$party = :party)
                  AND (r.vehicle_type IS NULL OR r.vehicle_type = :vt)
                  AND r.dest_sido = :ds
                  AND (r.dest_sigungu IS NULL OR :dsg LIKE CONCAT(r.dest_sigungu, '%'))
                  AND (r.dest_dong IS NULL OR r.dest_dong = :dd)
                  AND (r.origin_sido IS NULL OR r.origin_sido = :os)
                  AND (r.origin_sigungu IS NULL OR :osg LIKE CONCAT(r.origin_sigungu, '%'))
                  AND (r.origin_dong IS NULL OR r.origin_dong = :od)
                  AND r.valid_from <= :d1 AND (r.valid_to IS NULL OR r.valid_to >= :d2)
                ORDER BY score DESC, r.valid_from DESC, r.id DESC LIMIT 1";
        $r = Db::one($sql, [
            'type' => $type, 'party' => $partyId ?: 0, 'vt' => (string)($q['vehicle_type'] ?? ''),
            'ds' => $q['dest_sido'], 'dsg' => (string)($q['dest_sigungu'] ?? ''), 'dd' => (string)($q['dest_dong'] ?? ''),
            'os' => (string)($q['origin_sido'] ?? ''), 'osg' => (string)($q['origin_sigungu'] ?? ''), 'od' => (string)($q['origin_dong'] ?? ''),
            'd1' => $date, 'd2' => $date,
        ]);
        if (!$r) {
            return null;
        }
        return [
            'rate_id' => (int)$r['id'],
            'amount' => (int)$r['amount'],
            'label' => Region::label($r['origin_sido'], $r['origin_sigungu'], $r['origin_dong']) . ' → '
                . Region::label($r['dest_sido'], $r['dest_sigungu'], $r['dest_dong'])
                . ($r['vehicle_type'] ? ' · ' . $r['vehicle_type'] : ' · 전체 톤수')
                . ($r[$party] ? '' : ' · 공통 단가'),
        ];
    }
}
