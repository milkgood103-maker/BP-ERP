<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;
use App\Core\Response;

/**
 * 수송 정산 (월 단위, 상차일 기준)
 *  - 고객사 정산(매출): 청구 라인을 청구처별로 합산(청구처 = 고객사로 봄, 12-22 사용자). 합적 분할분은 각 고객사에게 나뉘어 잡힘
 *  - 운영사 정산(매입): 배차별 매입을 1차 협력사별로 합산
 *  - 수송사 정산(참고): 수송협력사별 수송 운임. 1차 운영사가 지급하므로 마진 계산에는 넣지 않음
 *  - 당사 귀책: 매출 0, 매입은 당사 비용으로 따로 집계
 */
class SettlementController
{
    public function index(Request $req): array
    {
        $ym = $this->ym($req);
        [$from, $to] = $this->range($ym);
        $base = "d.load_at >= ? AND d.load_at < ? AND d.status <> 'cancelled'";
        $p = [$from, $to];

        // 고객사 정산 = 청구처별 청구 (12-22 사용자: 청구처가 있으면 그 청구처를 고객사로 봄). 대응 매입은 청구 비율로 배분
        $sales = $this->billingGroups($base, $p);
        // 운영사 정산 = 1차 협력사(배차 협력사)별 지급 (예: DCT로지스·PU로지스)
        $purchases = Db::all(
            "SELECT d.carrier_id AS party_id, ca.name, ca.kind, COUNT(*) AS trips, SUM(d.distance_km) AS distance_km,
                    SUM(d.purchase_amount + d.extra_purchase) AS purchase, SUM(d.extra_purchase) AS extra_purchase,
                    SUM(d.status = 'delivered') AS delivered,
                    SUM(d.status = 'delivered' AND EXISTS (SELECT 1 FROM dispatch_attachments a WHERE a.dispatch_id = d.id AND a.kind = 'pod')) AS pod_ok,
                    SUM(d.billing_type = 'company_fault') AS fault_trips
             FROM dispatches d JOIN carriers ca ON ca.id = d.carrier_id
             WHERE $base GROUP BY d.carrier_id, ca.name, ca.kind ORDER BY purchase DESC",
            $p
        );
        // 수송사 정산 = 수송협력사(실제 운송, 재위탁)별 수송 운임 + 추가비 수송협력사 지급 (예: 포워드엠·유안로지스틱스·홈케어_수송). 1차 운영사가 지급하는 금액이라 마진 계산에는 안 넣음
        $hauls = Db::all(
            "SELECT d.haul_carrier_id AS party_id, ca.name, COUNT(*) AS trips, SUM(d.distance_km) AS distance_km,
                    SUM(COALESCE(d.haul_amount, 0)) + SUM(COALESCE((SELECT SUM(e.haul_amount) FROM dispatch_extras e WHERE e.dispatch_id = d.id), 0)) AS haul,
                    SUM(COALESCE((SELECT SUM(e.haul_amount) FROM dispatch_extras e WHERE e.dispatch_id = d.id), 0)) AS extra_haul,
                    SUM(COALESCE(d.purchase_amount, 0) + d.extra_purchase) AS purchase,
                    SUM(IF(d.billing_type = 'customer', d.sale_amount + d.extra_sale, 0)) AS sale,
                    GROUP_CONCAT(DISTINCT c1.name ORDER BY c1.name SEPARATOR ', ') AS via_names,
                    SUM(d.haul_amount IS NULL) AS no_amount
             FROM dispatches d JOIN carriers ca ON ca.id = d.haul_carrier_id LEFT JOIN carriers c1 ON c1.id = d.carrier_id
             WHERE $base GROUP BY d.haul_carrier_id, ca.name ORDER BY haul DESC",
            $p
        );
        $fault = Db::all(
            "SELECT d.fault_reason AS reason, COUNT(*) AS trips, SUM(d.purchase_amount + d.extra_purchase) AS cost
             FROM dispatches d WHERE $base AND d.billing_type = 'company_fault' GROUP BY d.fault_reason ORDER BY cost DESC",
            $p
        );
        // 당사 귀책 세부 내역 (12-22 사용자): 배차마다 사유·내용·비용
        $faultRows = Db::all(
            "SELECT d.id, d.dispatch_no, d.load_at, c.name AS customer, d.origin, d.waypoints, d.destination, d.vehicle_type, ca.name AS carrier,
                    (SELECT GROUP_CONCAT(CONCAT(e.kind, IF(e.waypoint IS NULL, '', CONCAT('(', e.waypoint, ')'))) ORDER BY e.sort SEPARATOR ', ') FROM dispatch_extras e WHERE e.dispatch_id = d.id) AS extra_kinds,
                    d.fault_reason AS reason, d.fault_note AS note, d.purchase_amount, d.extra_purchase, d.purchase_amount + d.extra_purchase AS cost
             FROM dispatches d JOIN customers c ON c.id = d.customer_id LEFT JOIN carriers ca ON ca.id = d.carrier_id
             WHERE $base AND d.billing_type = 'company_fault' ORDER BY d.load_at, d.dispatch_no",
            $p
        );
        foreach ($faultRows as &$r) {
            $r = $this->ints($r, ['id', 'purchase_amount', 'extra_purchase', 'cost']);
            $r['waypoints'] = DispatchController::waypointList($r['waypoints'] ?? '');
        }
        unset($r);
        $unassigned = (int)Db::value("SELECT COUNT(*) FROM dispatches d WHERE $base AND d.carrier_id IS NULL", $p);

        $conf = [];
        foreach (Db::all('SELECT party_type, party_id, confirmed_at FROM settlement_confirmations WHERE ym = ?', [$ym]) as $r) {
            $conf[$r['party_type']][(int)$r['party_id']] = $r['confirmed_at'];
        }
        foreach ($sales as &$r) {
            $r['margin'] = $r['sale'] - $r['purchase'];
            $r['margin_rate'] = $r['sale'] > 0 ? round($r['margin'] / $r['sale'] * 100, 1) : null;
            // 확정은 청구처 단위(party_type bill, party_id = 청구처 거래처). 그 청구처 청구만 잠김 (같은 고객사의 다른 청구처 청구는 그대로)
            // 예전(고객사 단위) 확정: 청구처에 걸린 고객사가 모두 확정이면 확정으로 봄
            $at = array_map(fn($sh) => $conf['customer'][$sh['customer_id']] ?? null, $r['shippers']);
            $r['party_ids'] = array_column($r['shippers'], 'customer_id');
            $r['confirmed_at'] = ($r['partner_id'] !== null ? ($conf['bill'][$r['partner_id']] ?? null) : null)
                ?? ($at && !in_array(null, $at, true) ? max($at) : null);
        }
        unset($r);
        foreach ($hauls as &$r) {
            $r = $this->ints($r, ['party_id', 'trips', 'haul', 'extra_haul', 'purchase', 'sale', 'no_amount']);
            $r['confirmed_at'] = $conf['haul'][$r['party_id']] ?? null;
        }
        unset($r);
        foreach ($purchases as &$r) {
            $r = $this->ints($r, ['party_id', 'trips', 'purchase', 'extra_purchase', 'delivered', 'pod_ok', 'fault_trips']);
            $r['pod_missing'] = $r['delivered'] - $r['pod_ok'];
            $r['confirmed_at'] = $conf['carrier'][$r['party_id']] ?? null;
        }
        unset($r);
        foreach ($fault as &$r) {
            $r = $this->ints($r, ['trips', 'cost']);
        }
        unset($r);

        $saleTotal = array_sum(array_column($sales, 'sale'));
        $buyTotal = (int)Db::value("SELECT COALESCE(SUM(d.purchase_amount + d.extra_purchase),0) FROM dispatches d WHERE $base", $p);
        $faultCost = array_sum(array_column($fault, 'cost'));
        $closed = Db::one('SELECT c.closed_at, u.name AS closed_by_name FROM settlement_closings c LEFT JOIN users u ON u.id = c.closed_by WHERE c.ym = ?', [$ym]);

        return self::mask([
            'ym' => $ym,
            'closed' => $closed,
            'summary' => [
                'sale' => $saleTotal,
                'purchase' => $buyTotal,
                'margin' => $saleTotal - $buyTotal,
                'margin_rate' => $saleTotal > 0 ? round(($saleTotal - $buyTotal) / $saleTotal * 100, 1) : null,
                'trips' => (int)Db::value("SELECT COUNT(*) FROM dispatches d WHERE $base", $p),
                'customers' => count($sales),
                'carriers' => count($purchases),
                'hauls' => count($hauls),
                'haul' => array_sum(array_column($hauls, 'haul')),
                'fault_cost' => $faultCost,
                'fault_trips' => array_sum(array_column($fault, 'trips')),
                'pod_missing' => array_sum(array_column($purchases, 'pod_missing')),
                'unassigned' => $unassigned,
                'unconfirmed' => count(array_filter($sales, fn($r) => !$r['confirmed_at'])) + count(array_filter($purchases, fn($r) => !$r['confirmed_at'])),
            ],
            'sales' => $sales,
            'purchases' => $purchases,
            'hauls' => $hauls,
            'fault' => $fault,
            'fault_rows' => $faultRows,
        ]);
    }

    /** 금액 권한이 없는 직원에게는 그 금액을 빼고 보냄 (정산 보기 권한만 받은 경우, 12-29) */
    private static function mask(array $d): array
    {
        $keys = [];
        if (!Auth::can('transport.amount.sale')) {
            array_push($keys, 'sale', 'extra_sale');
        }
        if (!Auth::can('transport.amount.purchase')) {
            array_push($keys, 'purchase', 'extra_purchase', 'purchase_amount', 'haul', 'extra_haul', 'cost', 'fault_cost');
        }
        if (!$keys) {
            return $d;
        }
        $keys = array_flip(array_merge($keys, ['margin', 'margin_rate']));
        $walk = function (array $a) use (&$walk, $keys): array {
            foreach ($a as $k => $v) {
                if (is_array($v)) {
                    $a[$k] = $walk($v);
                } elseif (is_string($k) && isset($keys[$k])) {
                    $a[$k] = null;
                }
            }
            return $a;
        };
        foreach (['summary', 'sales', 'purchases', 'hauls', 'fault', 'fault_rows'] as $k) {
            $d[$k] = $walk($d[$k]);
        }
        return $d;
    }

    /** 청구처별 묶음. 청구처가 비어 있는 옛 줄은 고객사 본인을 청구처로 봄 */
    private function billingGroups(string $base, array $p): array
    {
        $exSale = ChargeCalculator::shareSql('d.extra_sale');
        $buy = ChargeCalculator::shareSql('d.purchase_amount + d.extra_purchase');
        $rows = Db::all(
            "SELECT COALESCE(b.bill_partner_id, pc.id) AS partner_id, IF(bp.id IS NULL, COALESCE(b.name, c.name), COALESCE(bp.short_name, bp.name)) AS name,
                    IF(bp.id IS NULL, COALESCE(b.biz_no, c.biz_no), bp.biz_no) AS biz_no,
                    bp.is_customer, bp.is_operator, bp.is_carrier,
                    x.customer_id, c.name AS customer_name,
                    COUNT(DISTINCT d.id) AS trips, SUM(x.amount) + SUM($exSale) AS sale,
                    SUM($exSale) AS extra_sale, SUM($buy) AS purchase,
                    SUM(d.distance_km * x.ratio) AS distance_km, SUM(d.split_basis IS NOT NULL) AS split_trips
             FROM dispatch_charges x JOIN dispatches d ON d.id = x.dispatch_id
             JOIN customers c ON c.id = x.customer_id
             LEFT JOIN billing_accounts b ON b.id = x.billing_account_id
             LEFT JOIN partners pc ON pc.customer_id = x.customer_id
             LEFT JOIN partners bp ON bp.id = COALESCE(b.bill_partner_id, pc.id)
             WHERE $base AND d.billing_type = 'customer'
             GROUP BY COALESCE(b.bill_partner_id, pc.id), IF(bp.id IS NULL, COALESCE(b.name, c.name), COALESCE(bp.short_name, bp.name)), IF(bp.id IS NULL, COALESCE(b.biz_no, c.biz_no), bp.biz_no),
                      bp.is_customer, bp.is_operator, bp.is_carrier, x.customer_id, c.name
             ORDER BY name, customer_name",
            $p
        );
        $out = [];
        foreach ($rows as $r) {
            $k = $r['partner_id'] ?? ('n:' . $r['name']);
            if (!isset($out[$k])) {
                $out[$k] = [
                    'partner_id' => $r['partner_id'] === null ? null : (int)$r['partner_id'],
                    'name' => $r['name'], 'biz_no' => $r['biz_no'],
                    'types' => array_keys(array_filter(['customer' => $r['is_customer'], 'operator' => $r['is_operator'], 'carrier' => $r['is_carrier']], fn($v) => (int)$v === 1)),
                    'trips' => 0, 'sale' => 0, 'extra_sale' => 0, 'purchase' => 0, 'distance_km' => 0, 'split_trips' => 0, 'shippers' => [],
                ];
            }
            foreach (['sale', 'extra_sale', 'purchase', 'split_trips'] as $f) {
                $out[$k][$f] += (int)$r[$f];
            }
            $out[$k]['distance_km'] += (float)$r['distance_km'];
            $out[$k]['shippers'][] = ['customer_id' => (int)$r['customer_id'], 'name' => $r['customer_name'], 'trips' => (int)$r['trips'], 'sale' => (int)$r['sale'], 'purchase' => (int)$r['purchase']];
        }
        // 청구처별 운행 수는 고객사가 겹쳐도 한 번만
        foreach ($out as &$g) {
            $g['trips'] = array_sum(array_column($g['shippers'], 'trips'));
        }
        unset($g);
        usort($out, fn($a, $b) => $b['sale'] <=> $a['sale']);
        return $out;
    }

    /**
     * 정산 줄의 배차별 내역 (12-22 사용자): 상차지·경유지·하차지·톤수, 매출·매입·추가비(실비)
     * type = sales(청구처: partner_id 또는 customer_ids) | purchases(carrier_id) | hauls(haul_carrier_id)
     */
    public function details(Request $req): array
    {
        $ym = $this->ym($req);
        [$from, $to] = $this->range($ym);
        $type = (string)$req->query('type', 'sales');
        if (!in_array($type, ['sales', 'purchases', 'hauls'], true)) {
            throw HttpException::validation(['type' => '내역 종류가 올바르지 않습니다.']);
        }
        $canSale = Auth::can('transport.amount.sale');
        $canBuy = Auth::can('transport.amount.purchase');
        // all=1: 그 탭의 업체 전체 배차를 한 번에 (정산 표 안 배차별 줄용, 업체마다 부르지 않게). 줄마다 grp(업체 키)
        $all = (string)$req->query('all', '') === '1';
        $id = (int)$req->query('id', 0);
        $ids = array_values(array_filter(array_map('intval', explode(',', (string)$req->query('ids', '')))));
        $exHaul = "COALESCE((SELECT SUM(e.haul_amount) FROM dispatch_extras e WHERE e.dispatch_id = d.id), 0)";
        $cols = "d.id, d.dispatch_no, d.load_at, d.distance_km, d.origin, d.waypoints, d.destination, d.vehicle_type, d.billing_type, d.fault_reason,
                 c.name AS customer, ca.name AS carrier, hc.name AS haul_carrier,
                 (SELECT GROUP_CONCAT(CONCAT(e.kind, IF(e.waypoint IS NULL, '', CONCAT('(', e.waypoint, ')'))) ORDER BY e.sort SEPARATOR ', ') FROM dispatch_extras e WHERE e.dispatch_id = d.id) AS extra_kinds";
        $joins = "JOIN customers c ON c.id = d.customer_id LEFT JOIN carriers ca ON ca.id = d.carrier_id LEFT JOIN carriers hc ON hc.id = d.haul_carrier_id";
        $base = "d.load_at >= ? AND d.load_at < ? AND d.status <> 'cancelled'";
        $p = [$from, $to];
        if ($type === 'sales') {
            if ($all) {
                $where = '1';
            } elseif ($id) {
                $where = 'COALESCE(b.bill_partner_id, pc.id) = ?';
                $p[] = $id;
            } elseif ($ids) {
                $where = 'b.bill_partner_id IS NULL AND pc.id IS NULL AND x.customer_id IN (' . implode(',', $ids) . ')';
            } else {
                return ['rows' => []];
            }
            $rows = Db::all(
                "SELECT $cols, x.amount AS sale, " . ChargeCalculator::shareSql('d.extra_sale') . " AS extra_sale,
                        " . ChargeCalculator::shareSql('d.purchase_amount + d.extra_purchase') . " - " . ChargeCalculator::shareSql('d.extra_purchase') . " AS purchase, " . ChargeCalculator::shareSql('d.extra_purchase') . " AS extra_purchase,
                        d.haul_amount AS haul, $exHaul AS extra_haul, x.ratio, COALESCE(b.bill_partner_id, pc.id) AS grp, x.customer_id AS grp_customer
                 FROM dispatch_charges x JOIN dispatches d ON d.id = x.dispatch_id $joins
                 LEFT JOIN billing_accounts b ON b.id = x.billing_account_id LEFT JOIN partners pc ON pc.customer_id = x.customer_id
                 WHERE $base AND d.billing_type = 'customer' AND $where ORDER BY d.load_at, d.dispatch_no",
                $p
            );
        } else {
            $col = $type === 'hauls' ? 'd.haul_carrier_id' : 'd.carrier_id';
            if (!$all) {
                $p[] = $id;
            }
            $rows = Db::all(
                "SELECT $cols, IF(d.billing_type = 'customer', d.sale_amount, 0) AS sale, IF(d.billing_type = 'customer', d.extra_sale, 0) AS extra_sale,
                        d.purchase_amount AS purchase, d.extra_purchase, d.haul_amount AS haul, $exHaul AS extra_haul, 1 AS ratio, $col AS grp
                 FROM dispatches d $joins WHERE $base AND " . ($all ? "$col IS NOT NULL" : "$col = ?") . " ORDER BY d.load_at, d.dispatch_no",
                $p
            );
        }
        foreach ($rows as &$r) {
            $r = $this->ints($r, ['id', 'sale', 'extra_sale', 'purchase', 'extra_purchase', 'extra_haul']);
            $r['haul'] = $r['haul'] === null ? null : (int)$r['haul'];
            $r['grp'] = $r['grp'] === null ? null : (int)$r['grp'];
            if (isset($r['grp_customer'])) {
                $r['grp_customer'] = (int)$r['grp_customer'];
            }
            $r['waypoints'] = DispatchController::waypointList($r['waypoints'] ?? '');
            // 금액 권한이 없는 직원에게는 그 금액을 빼고 보냄 (정산 보기 권한만 따로 받은 경우 대비)
            if (!$canSale) {
                $r['sale'] = $r['extra_sale'] = null;
            }
            if (!$canBuy) {
                $r['purchase'] = $r['extra_purchase'] = $r['haul'] = $r['extra_haul'] = null;
            }
        }
        unset($r);
        return ['rows' => $rows];
    }

    public function confirm(Request $req): array
    {
        $ym = $this->ym($req, true);
        $this->assertOpen($ym);
        $type = in_array($req->get('party_type'), ['carrier', 'haul', 'bill'], true) ? $req->get('party_type') : 'customer';
        // 고객사 정산은 청구처 한 줄에 고객사가 여러 곳일 수 있어 party_ids 로 함께 확정
        // 확정 해제는 대표·수석만 (12-22 사용자: 확정 후 금액 수정 권한자와 같음). 책임매니저는 확정만
        if (!$req->get('confirmed', true) && !Auth::can('transport.settlement.unconfirm')) {
            throw new HttpException(403, '정산 확정 해제는 대표·수석매니저만 할 수 있습니다.');
        }
        $ids = is_array($req->get('party_ids')) ? $req->get('party_ids') : [$req->get('party_id')];
        $ids = array_values(array_unique(array_filter(array_map('intval', $ids))));
        if (!$ids) {
            throw HttpException::validation(['party_id' => '거래처를 고르세요.']);
        }
        // 청구처 확정 해제: 예전 방식(고객사 단위)으로 확정된 것도 풀어야 화면에서 미확정이 됨.
        // 그 고객사가 걸린 다른 청구처가 예전 방식으로 확정돼 있었으면 그 청구처는 청구처 확정으로 옮겨 그대로 유지
        $legacy = [];
        $keep = [];
        if ($type === 'bill' && !$req->get('confirmed', true)) {
            [$from, $to] = $this->range($ym);
            $conf = [];
            foreach (Db::all("SELECT party_id FROM settlement_confirmations WHERE ym = ? AND party_type = 'customer'", [$ym]) as $r) {
                $conf[(int)$r['party_id']] = true;
            }
            $billConf = array_map('intval', array_column(Db::all("SELECT party_id FROM settlement_confirmations WHERE ym = ? AND party_type = 'bill'", [$ym]), 'party_id'));
            $groups = $this->billingGroups("d.load_at >= ? AND d.load_at < ? AND d.status <> 'cancelled'", [$from, $to]);
            foreach ($groups as $g) {
                // 청구처 확정으로 잡혀 있던 줄은 그 확정만 지우면 됨 (예전 고객사 확정은 건드리지 않음)
                if (in_array($g['partner_id'], $ids, true) && !in_array($g['partner_id'], $billConf, true)) {
                    $legacy = array_merge($legacy, array_column($g['shippers'], 'customer_id'));
                }
            }
            $legacy = array_values(array_unique(array_filter($legacy, fn($c) => isset($conf[$c]))));
            foreach ($groups as $g) {
                $cids = array_column($g['shippers'], 'customer_id');
                if (in_array($g['partner_id'], $ids, true) || !array_intersect($cids, $legacy)) {
                    continue;
                }
                $wasConfirmed = !array_filter($cids, fn($c) => !isset($conf[$c]));
                if ($wasConfirmed && $g['partner_id'] !== null) {
                    $keep[] = $g['partner_id'];
                } elseif ($wasConfirmed) {
                    // 청구처 거래처가 없는 줄은 고객사 확정으로만 표시되므로 그 고객사는 풀지 않음
                    $legacy = array_diff($legacy, $cids);
                }
            }
        }
        Db::transaction(function () use ($req, $ym, $type, $ids, $legacy, $keep) {
            foreach ($keep as $bid) {
                Db::query(
                    "INSERT IGNORE INTO settlement_confirmations (ym, party_type, party_id, confirmed_by, confirmed_at) VALUES (?, 'bill', ?, ?, NOW())",
                    [$ym, $bid, Auth::id()]
                );
            }
            foreach (array_unique($legacy) as $cid) {
                Db::query("DELETE FROM settlement_confirmations WHERE ym = ? AND party_type = 'customer' AND party_id = ?", [$ym, $cid]);
            }
            foreach ($ids as $pid) {
                if ($req->get('confirmed', true)) {
                    Db::query(
                        'INSERT INTO settlement_confirmations (ym, party_type, party_id, confirmed_by, confirmed_at) VALUES (?,?,?,?,NOW())
                         ON DUPLICATE KEY UPDATE confirmed_by = VALUES(confirmed_by), confirmed_at = NOW()',
                        [$ym, $type, $pid, Auth::id()]
                    );
                } else {
                    Db::query('DELETE FROM settlement_confirmations WHERE ym = ? AND party_type = ? AND party_id = ?', [$ym, $type, $pid]);
                }
            }
        });
        $pid = implode(',', $ids);
        Audit::log('transport', 'settlement', null, $req->get('confirmed', true) ? 'confirm' : 'unconfirm', compact('ym', 'type', 'pid'));
        return ['ok' => true];
    }

    public function close(Request $req): array
    {
        $ym = $this->ym($req, true);
        if ($req->get('closed', true)) {
            Db::query('INSERT IGNORE INTO settlement_closings (ym, closed_by, closed_at) VALUES (?,?,NOW())', [$ym, Auth::id()]);
        } else {
            Db::query('DELETE FROM settlement_closings WHERE ym = ?', [$ym]);
        }
        Audit::log('transport', 'settlement', null, $req->get('closed', true) ? 'close' : 'reopen', ['ym' => $ym]);
        return ['ok' => true];
    }

    /** 엑셀(CSV) 내보내기: type = sales | purchases | detail */
    public function export(Request $req): void
    {
        $ym = $this->ym($req);
        [$from, $to] = $this->range($ym);
        $type = $req->query('type', 'detail');
        if (in_array($type, ['sales', 'billing', 'purchases', 'hauls', 'fault'], true)) {
            $data = $this->index($req);
            if ($type === 'fault') {
                $rows = array_map(fn($r) => [$r['dispatch_no'], $r['load_at'], $r['customer'], $r['origin'], implode(' → ', $r['waypoints']), $r['destination'], $r['vehicle_type'], $r['carrier'], $r['reason'], $r['note'], $r['purchase_amount'], $r['extra_purchase'], $r['extra_kinds'], $r['cost']], $data['fault_rows']);
                Response::csv("당사귀책_$ym.csv", ['배차번호', '상차일시', '고객사', '상차지', '경유지', '하차지', '톤수', '운영사(1차)', '귀책 사유', '귀책 내용', '운임', '추가비', '추가비 항목', '당사 비용'], $rows);
                return;
            }
            if ($type === 'sales' || $type === 'billing') {
                $T = ['customer' => '고객사', 'operator' => '운영사', 'carrier' => '협력사'];
                $rows = [];
                foreach ($data['sales'] as $g) {
                    foreach ($g['shippers'] as $sh) {
                        $rows[] = [$g['name'], $g['biz_no'], implode('·', array_map(fn($t) => $T[$t], $g['types'])), $g['trips'], round($g['distance_km']), $g['sale'], $g['extra_sale'], $g['purchase'], $g['margin'], $g['margin_rate'],
                            $g['confirmed_at'] ? '확정' : '미확정', $sh['name'], $sh['trips'], $sh['sale']];
                    }
                }
                Response::csv("고객사정산_$ym.csv", ['고객사(청구처)', '사업자번호', '구분', '건수', '운송거리(km)', '매출(추가비 포함)', '그중 추가비', '대응 매입', '마진', '마진율(%)', '상태', '배차 고객사', '배차 고객사 건수', '배차 고객사 청구액'], $rows);
            } elseif ($type === 'purchases') {
                $rows = array_map(fn($r) => [$r['name'], $r['kind'] === 'own' ? '자사 차량' : '협력사', $r['trips'], $r['distance_km'], $r['purchase'], $r['extra_purchase'], $r['fault_trips'], $r['confirmed_at'] ? '확정' : '미확정'], $data['purchases']);
                Response::csv("운영사정산_$ym.csv", ['운영사(1차 협력사)', '구분', '건수', '운송거리(km)', '지급액(추가비 포함)', '그중 추가비', '당사귀책 건', '상태'], $rows);
            } else {
                $rows = array_map(fn($r) => [$r['name'], $r['via_names'], $r['trips'], $r['distance_km'], $r['sale'], $r['haul'] === null ? null : $r['haul'] - $r['extra_haul'], $r['extra_haul'], $r['haul'], $r['no_amount'], $r['purchase'], $r['confirmed_at'] ? '확정' : '미확정'], $data['hauls']);
                Response::csv("수송사정산_$ym.csv", ['수송사(수송협력사)', '운영사(1차)', '건수', '운송거리(km)', '고객사 청구(추가비 포함)', '수송 운임', '실비(추가비)', '수송 합계', '운임 미입력 건', '운영사 지급액', '상태'], $rows);
            }
            return;
        }
        $rows = Db::all(
            "SELECT d.dispatch_no, d.load_at, d.eta_at, d.arrived_at, ce.name AS center, d.origin, d.origin_address, d.waypoints, d.destination, d.destination_address, d.vehicle_type, d.distance_km,
                    c.name AS customer, xc.name AS bill_customer, COALESCE(COALESCE(bp.short_name, bp.name), b.name) AS billing, x.amount AS charge, " . ChargeCalculator::shareSql('d.extra_sale') . " AS charge_extra, d.sale_amount, d.extra_sale, d.extra_purchase,
                    (SELECT GROUP_CONCAT(CONCAT(e.kind, IF(e.waypoint IS NULL, '', CONCAT('(', e.waypoint, ')')), ' ', e.sale_amount, '/', e.purchase_amount) ORDER BY e.sort SEPARATOR ', ') FROM dispatch_extras e WHERE e.dispatch_id = d.id) AS extras,
                    ca.name AS carrier, hc.name AS haul_carrier, d.haul_amount, d.plate_no, d.purchase_amount, d.billing_type, d.fault_reason, d.split_basis, d.status,
                    (SELECT COUNT(*) FROM dispatch_attachments a WHERE a.dispatch_id = d.id AND a.kind = 'pod') AS pod
             FROM dispatches d JOIN customers c ON c.id = d.customer_id
             LEFT JOIN centers ce ON ce.id = d.center_id LEFT JOIN carriers ca ON ca.id = d.carrier_id LEFT JOIN carriers hc ON hc.id = d.haul_carrier_id
             LEFT JOIN dispatch_charges x ON x.dispatch_id = d.id LEFT JOIN customers xc ON xc.id = x.customer_id
             LEFT JOIN billing_accounts b ON b.id = x.billing_account_id LEFT JOIN partners bp ON bp.id = b.bill_partner_id
             WHERE d.load_at >= ? AND d.load_at < ? ORDER BY d.load_at, d.dispatch_no, x.id",
            [$from, $to]
        );
        // 금액 권한이 없으면 그 금액 칸은 비움. 추가비 내역은 청구/지급이 함께 적혀 있어 둘 다 있을 때만
        $canSale = Auth::can('transport.amount.sale');
        $canBuy = Auth::can('transport.amount.purchase');
        $hide = array_flip(array_merge($canSale ? [] : ['charge', 'extra_sale', 'sale_amount'], $canBuy ? [] : ['purchase_amount', 'extra_purchase', 'haul_amount'], $canSale && $canBuy ? [] : ['extras']));
        $rows = $hide ? array_map(fn($r) => array_merge($r, array_fill_keys(array_keys($hide), null)), $rows) : $rows;
        $out = array_map(fn($r) => [
            $r['dispatch_no'], $r['load_at'], $r['eta_at'], $r['arrived_at'], $r['center'], DispatchController::placeText($r['origin'], $r['origin_address']), implode(' → ', DispatchController::waypointList($r['waypoints'] ?? '')), DispatchController::placeText($r['destination'], $r['destination_address']), $r['vehicle_type'], $r['distance_km'],
            $r['customer'], $r['billing_type'] === 'company_fault' ? '당사 귀책' : ($r['split_basis'] ? '합적 분할(' . (ChargeCalculator::LABELS[$r['split_basis']] ?? '') . ')' : '고객사 청구'),
            $r['bill_customer'], $r['billing'], $canSale ? $r['charge'] ?? 0 : null, $canSale ? (int)($r['charge_extra'] ?? $r['extra_sale']) : null, $r['sale_amount'], $r['carrier'], $r['plate_no'], $r['purchase_amount'], $r['extra_purchase'], $r['extras'], $r['haul_carrier'], $r['haul_amount'],
            $r['fault_reason'], DispatchController::STATUSES[$r['status']] ?? $r['status'],
        ], $rows);
        Response::csv("배차상세_$ym.csv", ['배차번호', '상차일시', '도착예정', '도착', '센터', '상차지', '경유지', '하차지', '톤수', '거리(km)', '고객사', '청구구분', '청구 고객사', '청구처', '청구액', '추가비 청구', '배차 총매출(운임)', '운영사(1차)', '차량번호', '매입(운임)', '추가비 지급', '추가비 내역(청구/지급)', '수송사', '수송 운임', '귀책사유', '상태'], $out);
    }

    private function ym(Request $req, bool $body = false): string
    {
        $ym = (string)($body ? $req->get('ym') : $req->query('ym', date('Y-m')));
        if (!preg_match('/^\d{4}-(0[1-9]|1[0-2])$/', $ym)) {
            throw HttpException::validation(['ym' => '정산월 형식은 YYYY-MM 입니다.']);
        }
        return $ym;
    }

    private function range(string $ym): array
    {
        $from = "$ym-01 00:00:00";
        return [$from, date('Y-m-d H:i:s', strtotime("$from +1 month"))];
    }

    private function assertOpen(string $ym): void
    {
        if (Db::value('SELECT ym FROM settlement_closings WHERE ym = ?', [$ym])) {
            throw new HttpException(409, "$ym 정산은 이미 마감되었습니다.");
        }
    }

    private function ints(array $r, array $keys): array
    {
        foreach ($keys as $k) {
            $r[$k] = (int)$r[$k];
        }
        if (isset($r['distance_km'])) {
            $r['distance_km'] = round((float)$r['distance_km'], 1);
        }
        return $r;
    }
}
