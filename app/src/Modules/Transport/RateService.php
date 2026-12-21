<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Db;
use App\Core\Region;

/** 배차 조건에 맞는 운송 단가 찾기 */
class RateService
{
    /** 화면에서 온 시도("전남광주통합특별시"·"경기도" 등)를 단가표의 짧은 이름으로 맞춤 */
    private static function normalize(array $q): array
    {
        foreach (['origin', 'dest'] as $side) {
            if (!empty($q[$side . '_sido'])) {
                $q[$side . '_sido'] = Region::sido((string)$q[$side . '_sido'], isset($q[$side . '_sigungu']) ? (string)$q[$side . '_sigungu'] : null) ?? $q[$side . '_sido'];
            }
        }
        return $q;
    }

    /**
     * @param array $q type(sale|purchase), customer_id, carrier_id, vehicle_type, date,
     *                 origin_sido/sigungu/dong, dest_sido/sigungu/dong
     */
    public static function match(array $q): ?array
    {
        $q = self::normalize($q);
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
            'common' => !$r[$party],
        ];
    }

    /**
     * 구간·톤수에 맞는 협력사별 매입 단가 (협력사가 지정된 단가만, 싼 순서)
     * 톤수를 아직 안 골랐으면 협력사·톤수마다 한 줄씩
     */
    public static function byCarrier(array $q): array
    {
        $q = self::normalize($q);
        if (empty($q['dest_sido'])) {
            return [];
        }
        $date = $q['date'] ?: date('Y-m-d');
        $vt = (string)($q['vehicle_type'] ?? '');
        $rows = Db::all("SELECT r.*, ca.name AS carrier_name,
                  ((r.vehicle_type IS NOT NULL) * 500
                   + (r.dest_dong IS NOT NULL) * 100 + (r.dest_sigungu IS NOT NULL) * 50
                   + (r.origin_dong IS NOT NULL) * 10 + (r.origin_sigungu IS NOT NULL) * 5 + (r.origin_sido IS NOT NULL) * 2) AS score
                FROM transport_rates r JOIN carriers ca ON ca.id = r.carrier_id AND ca.active = 1
                WHERE r.active = 1 AND r.rate_type = 'purchase'
                  AND (:vt1 = '' OR r.vehicle_type IS NULL OR r.vehicle_type = :vt2)
                  AND r.dest_sido = :ds
                  AND (r.dest_sigungu IS NULL OR :dsg LIKE CONCAT(r.dest_sigungu, '%'))
                  AND (r.dest_dong IS NULL OR r.dest_dong = :dd)
                  AND (r.origin_sido IS NULL OR r.origin_sido = :os)
                  AND (r.origin_sigungu IS NULL OR :osg LIKE CONCAT(r.origin_sigungu, '%'))
                  AND (r.origin_dong IS NULL OR r.origin_dong = :od)
                  AND r.valid_from <= :d1 AND (r.valid_to IS NULL OR r.valid_to >= :d2)
                ORDER BY score DESC, r.valid_from DESC, r.id DESC", [
            'vt1' => $vt, 'vt2' => $vt,
            'ds' => $q['dest_sido'], 'dsg' => (string)($q['dest_sigungu'] ?? ''), 'dd' => (string)($q['dest_dong'] ?? ''),
            'os' => (string)($q['origin_sido'] ?? ''), 'osg' => (string)($q['origin_sigungu'] ?? ''), 'od' => (string)($q['origin_dong'] ?? ''),
            'd1' => $date, 'd2' => $date,
        ]);
        $out = [];
        foreach ($rows as $r) {
            $key = $r['carrier_id'] . ($vt === '' ? '|' . $r['vehicle_type'] : '');
            $out[$key] ??= [
                'rate_id' => (int)$r['id'],
                'carrier_id' => (int)$r['carrier_id'],
                'carrier_name' => $r['carrier_name'],
                'vehicle_type' => $r['vehicle_type'],
                'amount' => (int)$r['amount'],
                'label' => Region::label($r['origin_sido'], $r['origin_sigungu'], $r['origin_dong']) . ' → '
                    . Region::label($r['dest_sido'], $r['dest_sigungu'], $r['dest_dong'])
                    . ' · ' . ($r['vehicle_type'] ?: '전체 톤수'),
            ];
        }
        $out = array_values($out);
        usort($out, fn($a, $b) => [$a['amount'], $a['carrier_name']] <=> [$b['amount'], $b['carrier_name']]);
        return $out;
    }
}
