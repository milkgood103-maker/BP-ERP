<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Db;
use App\Core\Region;
use App\Modules\Core\CenterController;

/** 배차 조건에 맞는 수송 단가 찾기 */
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
     * 구간 조건 SQL (한 방향). reverse 면 단가의 상차지를 배차의 하차지와, 하차지를 상차지와 비교 (역방향도 같은 단가, 12-21 사용자 요청).
     * 점수: 같은 센터 +3000 (센터에 먼저, 같은 읍면동의 다른 곳에도 적용), 경유지가 적힌 단가는 경유지가 같을 때만
     */
    private static function route(array $q, bool $reverse, string $k): array
    {
        [$o, $d] = $reverse ? ['dest', 'origin'] : ['origin', 'dest'];
        $vias = array_values(array_filter(array_map('trim', explode('|', (string)($q['waypoints'] ?? ''))), 'strlen'));
        if ($reverse) {
            $vias = array_reverse($vias);
        }
        $oc = !empty($q[$o . '_name']) ? CenterController::idByName((string)$q[$o . '_name']) : null;
        $dc = !empty($q[$d . '_name']) ? CenterController::idByName((string)$q[$d . '_name']) : null;
        $score = "((r.origin_center_id IS NOT NULL AND r.origin_center_id = :{$k}oc) * 1500 + (r.dest_center_id IS NOT NULL AND r.dest_center_id = :{$k}dc) * 1500
                   + (r.waypoints IS NOT NULL) * 800
                   + (r.dest_dong IS NOT NULL) * 100 + (r.dest_sigungu IS NOT NULL) * 50
                   + (r.origin_dong IS NOT NULL) * 10 + (r.origin_sigungu IS NOT NULL) * 5 + (r.origin_sido IS NOT NULL) * 2)";
        $where = "r.dest_sido = :{$k}ds
                  AND (r.dest_sigungu IS NULL OR :{$k}dsg LIKE CONCAT(r.dest_sigungu, '%'))
                  AND (r.dest_dong IS NULL OR r.dest_dong = :{$k}dd)
                  AND (r.origin_sido IS NULL OR r.origin_sido = :{$k}os)
                  AND (r.origin_sigungu IS NULL OR :{$k}osg LIKE CONCAT(r.origin_sigungu, '%'))
                  AND (r.origin_dong IS NULL OR r.origin_dong = :{$k}od)
                  AND (r.waypoints IS NULL OR r.waypoints = :{$k}wp)"
                  // 역방향은 상차지가 적힌 단가만 ("어디서든 → 광주" 단가를 "광주 → 어디든" 으로 쓰지 않게)
                  . ($reverse ? ' AND r.origin_sido IS NOT NULL' : '');
        $params = [
            "{$k}oc" => $oc ?? 0, "{$k}dc" => $dc ?? 0, "{$k}wp" => implode('|', $vias),
            "{$k}ds" => (string)($q[$d . '_sido'] ?? ''), "{$k}dsg" => (string)($q[$d . '_sigungu'] ?? ''), "{$k}dd" => (string)($q[$d . '_dong'] ?? ''),
            "{$k}os" => (string)($q[$o . '_sido'] ?? ''), "{$k}osg" => (string)($q[$o . '_sigungu'] ?? ''), "{$k}od" => (string)($q[$o . '_dong'] ?? ''),
        ];
        return [$where, $score, $params];
    }

    /** 정방향 + 역방향 후보를 점수순으로 (같은 점수면 정방향 먼저) */
    private static function candidates(array $q, string $extraWhere, array $extraParams, string $partyScore, array $join = [',', '']): array
    {
        if (empty($q['dest_sido'])) {
            return [];
        }
        $date = $q['date'] ?: date('Y-m-d');
        $rows = [];
        foreach ([false, true] as $rev) {
            if ($rev && empty($q['origin_sido'])) {
                continue; // 상차지를 모르면 역방향은 못 맞춤
            }
            [$w, $score, $p] = self::route($q, $rev, $rev ? 'r_' : 'f_');
            foreach (Db::all("SELECT r.*$join[0] ($partyScore + (r.vehicle_type IS NOT NULL) * 500 + $score) AS score, " . ($rev ? 1 : 0) . " AS reversed
                    FROM transport_rates r $join[1]
                    WHERE r.active = 1 AND $extraWhere AND $w
                      AND r.valid_from <= :d1 AND (r.valid_to IS NULL OR r.valid_to >= :d2)", $extraParams + $p + ['d1' => $date, 'd2' => $date]) as $r) {
                $rows[] = $r;
            }
        }
        usort($rows, fn($a, $b) => [(int)$b['score'], (int)$a['reversed'], $b['valid_from'], (int)$b['id']] <=> [(int)$a['score'], (int)$b['reversed'], $a['valid_from'], (int)$a['id']]);
        return $rows;
    }

    private static function label(array $r): string
    {
        return Region::label($r['origin_sido'], $r['origin_sigungu'], $r['origin_dong']) . ' → '
            . Region::label($r['dest_sido'], $r['dest_sigungu'], $r['dest_dong'])
            . ($r['waypoints'] ? ' (경유 ' . str_replace('|', ', ', $r['waypoints']) . ')' : '')
            . ($r['reversed'] ? ' · 역방향' : '');
    }

    /** 1차 협력사 단가에 딸린 수송협력사 단가 (싼 순서). 참고용: 우리 매입에는 안 더함 */
    private static function subs(int $rateId): array
    {
        return Db::all('SELECT s.carrier_id, ca.name AS carrier_name, s.amount FROM transport_rate_subs s JOIN carriers ca ON ca.id = s.carrier_id
                        WHERE s.rate_id = ? ORDER BY s.amount, ca.name', [$rateId]);
    }

    /**
     * @param array $q type(sale|purchase), customer_id, carrier_id, vehicle_type, date,
     *                 origin_sido/sigungu/dong, dest_sido/sigungu/dong, origin_name, dest_name, waypoints("A|B")
     */
    public static function match(array $q): ?array
    {
        $q = self::normalize($q);
        $type = $q['type'] === 'purchase' ? 'purchase' : 'sale';
        $party = $type === 'sale' ? 'customer_id' : 'carrier_id';
        $partyId = $q[$party] ?? null;
        $where = "r.rate_type = :type AND (r.$party IS NULL OR r.$party = :party) AND (r.vehicle_type IS NULL OR r.vehicle_type = :vt)";
        $params = ['type' => $type, 'party' => $partyId ?: 0, 'vt' => (string)($q['vehicle_type'] ?? '')];
        $score = "(r.$party IS NOT NULL) * 5000";
        if ($type === 'purchase') {
            // 매입: 고객사가 적힌 단가(수송 단가 묶음)는 그 고객사 배차에만, 같은 고객사 단가를 먼저
            $where .= ' AND (r.customer_id IS NULL OR r.customer_id = :cust)';
            $params['cust'] = (int)($q['customer_id'] ?? 0);
            $score .= ' + (r.customer_id IS NOT NULL) * 3000';
        }
        $rows = self::candidates($q, $where, $params, $score, [',', '']);
        $r = $rows[0] ?? null;
        if (!$r) {
            return null;
        }
        return [
            'rate_id' => (int)$r['id'],
            'amount' => (int)$r['amount'],
            'label' => self::label($r) . ($r['vehicle_type'] ? ' · ' . $r['vehicle_type'] : ' · 전체 톤수') . ($r[$party] ? '' : ' · 공통 단가'),
            'common' => !$r[$party],
            'subs' => $type === 'purchase' ? self::subs((int)$r['id']) : [],
        ];
    }

    /** 목표단가: 고객사와 상관없이 구간·톤수가 맞는 것 (같은 점수면 고른 고객사 묶음 → 최근 적용 시작일) */
    public static function target(array $q): ?array
    {
        $q = self::normalize($q);
        $vt = (string)($q['vehicle_type'] ?? '');
        if ($vt === '') {
            return null;
        }
        $rows = self::candidates($q, "r.rate_type = 'target' AND r.vehicle_type = :vt",
            ['vt' => $vt, 'cust' => (int)($q['customer_id'] ?? 0)], '(r.customer_id IS NOT NULL AND r.customer_id = :cust)');
        $r = $rows[0] ?? null;
        return $r ? ['rate_id' => (int)$r['id'], 'amount' => (int)$r['amount'], 'label' => self::label($r) . ' · ' . $r['vehicle_type']] : null;
    }

    /**
     * 구간·톤수에 맞는 협력사별 매입 단가 (협력사가 지정된 단가만, 싼 순서)
     * 톤수를 아직 안 골랐으면 협력사·톤수마다 한 줄씩
     */
    public static function byCarrier(array $q): array
    {
        $q = self::normalize($q);
        $vt = (string)($q['vehicle_type'] ?? '');
        $rows = self::candidates($q,
            "r.rate_type = 'purchase' AND (:vt1 = '' OR r.vehicle_type IS NULL OR r.vehicle_type = :vt2)
             AND (r.customer_id IS NULL OR r.customer_id = :cust)",
            ['vt1' => $vt, 'vt2' => $vt, 'cust' => (int)($q['customer_id'] ?? 0)], '(r.customer_id IS NOT NULL) * 3000',
            [', ca.name AS carrier_name,', 'JOIN carriers ca ON ca.id = r.carrier_id AND ca.active = 1']);
        $out = [];
        foreach ($rows as $r) {
            $key = $r['carrier_id'] . ($vt === '' ? '|' . $r['vehicle_type'] : '');
            $out[$key] ??= [
                'rate_id' => (int)$r['id'],
                'carrier_id' => (int)$r['carrier_id'],
                'carrier_name' => $r['carrier_name'],
                'vehicle_type' => $r['vehicle_type'],
                'amount' => (int)$r['amount'],
                'label' => self::label($r) . ' · ' . ($r['vehicle_type'] ?: '전체 톤수'),
                'subs' => self::subs((int)$r['id']),
            ];
        }
        $out = array_values($out);
        usort($out, fn($a, $b) => [$a['amount'], $a['carrier_name']] <=> [$b['amount'], $b['carrier_name']]);
        return $out;
    }
}
