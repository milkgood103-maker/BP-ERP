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
 *  - 고객사 정산(매출): 청구 라인을 고객사·청구처별로 합산. 합적 분할분은 각 고객사에게 나뉘어 잡힘
 *  - 수송사 정산(매입): 배차별 매입을 수송사별로 합산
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

        // 고객사별 매출 + 대응 매입(청구 비율로 배분)
        $sales = Db::all(
            "SELECT x.customer_id AS party_id, c.name, ce.name AS center_name,
                    COUNT(DISTINCT d.id) AS trips, SUM(d.distance_km * x.ratio) AS distance_km,
                    SUM(x.amount) + ROUND(SUM(d.extra_sale * x.ratio)) AS sale, ROUND(SUM((d.purchase_amount + d.extra_purchase) * x.ratio)) AS purchase,
                    ROUND(SUM(d.extra_sale * x.ratio)) AS extra_sale,
                    SUM(d.split_basis IS NOT NULL) AS split_trips,
                    COUNT(DISTINCT x.billing_account_id) AS billing_count
             FROM dispatch_charges x JOIN dispatches d ON d.id = x.dispatch_id
             JOIN customers c ON c.id = x.customer_id LEFT JOIN centers ce ON ce.id = c.center_id
             WHERE $base AND d.billing_type = 'customer'
             GROUP BY x.customer_id, c.name, ce.name ORDER BY sale DESC",
            $p
        );
        // 청구처(거래처)별 청구 금액 + 고객사별 내역. 청구처가 운영사·협력사일 수도 있음 (매입과 자동 상계하지 않음)
        $billing = $this->billingGroups($base, $p);
        // 수송사별 매입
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
        $fault = Db::all(
            "SELECT d.fault_reason AS reason, COUNT(*) AS trips, SUM(d.purchase_amount + d.extra_purchase) AS cost
             FROM dispatches d WHERE $base AND d.billing_type = 'company_fault' GROUP BY d.fault_reason ORDER BY cost DESC",
            $p
        );
        $unassigned = (int)Db::value("SELECT COUNT(*) FROM dispatches d WHERE $base AND d.carrier_id IS NULL", $p);

        $conf = [];
        foreach (Db::all('SELECT party_type, party_id, confirmed_at FROM settlement_confirmations WHERE ym = ?', [$ym]) as $r) {
            $conf[$r['party_type']][(int)$r['party_id']] = $r['confirmed_at'];
        }
        foreach ($sales as &$r) {
            $r = $this->ints($r, ['party_id', 'trips', 'sale', 'purchase', 'extra_sale', 'split_trips', 'billing_count']);
            $r['margin'] = $r['sale'] - $r['purchase'];
            $r['margin_rate'] = $r['sale'] > 0 ? round($r['margin'] / $r['sale'] * 100, 1) : null;
            $r['confirmed_at'] = $conf['customer'][$r['party_id']] ?? null;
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

        return [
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
                'fault_cost' => $faultCost,
                'fault_trips' => array_sum(array_column($fault, 'trips')),
                'pod_missing' => array_sum(array_column($purchases, 'pod_missing')),
                'unassigned' => $unassigned,
                'unconfirmed' => count(array_filter($sales, fn($r) => !$r['confirmed_at'])) + count(array_filter($purchases, fn($r) => !$r['confirmed_at'])),
            ],
            'sales' => $sales,
            'billing' => $billing,
            'purchases' => $purchases,
            'fault' => $fault,
        ];
    }

    /** 청구처별 묶음. 청구처가 비어 있는 옛 줄은 고객사 본인을 청구처로 봄 */
    private function billingGroups(string $base, array $p): array
    {
        $rows = Db::all(
            "SELECT COALESCE(b.bill_partner_id, pc.id) AS partner_id, IF(bp.id IS NULL, COALESCE(b.name, c.name), COALESCE(bp.short_name, bp.name)) AS name,
                    IF(bp.id IS NULL, COALESCE(b.biz_no, c.biz_no), bp.biz_no) AS biz_no,
                    bp.is_customer, bp.is_operator, bp.is_carrier,
                    x.customer_id, c.name AS customer_name,
                    COUNT(DISTINCT d.id) AS trips, SUM(x.amount) + ROUND(SUM(d.extra_sale * x.ratio)) AS sale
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
                    'trips' => 0, 'sale' => 0, 'shippers' => [],
                ];
            }
            $out[$k]['sale'] += (int)$r['sale'];
            $out[$k]['shippers'][] = ['customer_id' => (int)$r['customer_id'], 'name' => $r['customer_name'], 'trips' => (int)$r['trips'], 'sale' => (int)$r['sale']];
        }
        // 청구처별 운행 수는 고객사가 겹쳐도 한 번만
        foreach ($out as &$g) {
            $g['trips'] = array_sum(array_column($g['shippers'], 'trips'));
        }
        unset($g);
        usort($out, fn($a, $b) => $b['sale'] <=> $a['sale']);
        return $out;
    }

    public function confirm(Request $req): array
    {
        $ym = $this->ym($req, true);
        $this->assertOpen($ym);
        $type = $req->get('party_type') === 'carrier' ? 'carrier' : 'customer';
        $pid = (int)$req->get('party_id');
        if ($req->get('confirmed', true)) {
            Db::query(
                'INSERT INTO settlement_confirmations (ym, party_type, party_id, confirmed_by, confirmed_at) VALUES (?,?,?,?,NOW())
                 ON DUPLICATE KEY UPDATE confirmed_by = VALUES(confirmed_by), confirmed_at = NOW()',
                [$ym, $type, $pid, Auth::id()]
            );
        } else {
            Db::query('DELETE FROM settlement_confirmations WHERE ym = ? AND party_type = ? AND party_id = ?', [$ym, $type, $pid]);
        }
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
        if ($type === 'billing') {
            $T = ['customer' => '고객사', 'operator' => '운영사', 'carrier' => '협력사'];
            $rows = [];
            foreach ($this->index($req)['billing'] as $g) {
                foreach ($g['shippers'] as $sh) {
                    $rows[] = [$g['name'], $g['biz_no'], implode('·', array_map(fn($t) => $T[$t], $g['types'])), $g['sale'], $sh['name'], $sh['trips'], $sh['sale']];
                }
            }
            Response::csv("청구처별정산_$ym.csv", ['청구처', '사업자번호', '구분', '청구처 합계', '고객사', '고객사 건수', '고객사 청구액'], $rows);
            return;
        }
        if ($type === 'sales' || $type === 'purchases') {
            $data = $this->index($req);
            if ($type === 'sales') {
                $rows = array_map(fn($r) => [$r['name'], $r['trips'], $r['distance_km'], $r['sale'], $r['extra_sale'], $r['purchase'], $r['margin'], $r['margin_rate'], $r['confirmed_at'] ? '확정' : '미확정'], $data['sales']);
                Response::csv("고객사정산_$ym.csv", ['고객사', '건수', '운송거리(km)', '매출(추가비 포함)', '그중 추가비', '대응 매입', '마진', '마진율(%)', '상태'], $rows);
            } else {
                $rows = array_map(fn($r) => [$r['name'], $r['kind'] === 'own' ? '자사 차량' : '협력 수송사', $r['trips'], $r['distance_km'], $r['purchase'], $r['extra_purchase'], $r['pod_ok'] . '/' . $r['delivered'], $r['fault_trips'], $r['confirmed_at'] ? '확정' : '미확정'], $data['purchases']);
                Response::csv("수송사정산_$ym.csv", ['수송사', '구분', '건수', '운송거리(km)', '지급액(추가비 포함)', '그중 추가비', '인수증', '당사귀책 건', '상태'], $rows);
            }
            return;
        }
        $rows = Db::all(
            "SELECT d.dispatch_no, d.load_at, d.eta_at, d.arrived_at, ce.name AS center, d.origin, d.origin_address, d.destination, d.destination_address, d.distance_km,
                    c.name AS customer, xc.name AS bill_customer, COALESCE(COALESCE(bp.short_name, bp.name), b.name) AS billing, x.amount AS charge, x.ratio, d.sale_amount, d.extra_sale, d.extra_purchase,
                    (SELECT GROUP_CONCAT(CONCAT(e.kind, IF(e.waypoint IS NULL, '', CONCAT('(', e.waypoint, ')')), ' ', e.sale_amount, '/', e.purchase_amount) ORDER BY e.sort SEPARATOR ', ') FROM dispatch_extras e WHERE e.dispatch_id = d.id) AS extras,
                    ca.name AS carrier, d.plate_no, d.purchase_amount, d.billing_type, d.fault_reason, d.split_basis, d.status,
                    (SELECT COUNT(*) FROM dispatch_attachments a WHERE a.dispatch_id = d.id AND a.kind = 'pod') AS pod
             FROM dispatches d JOIN customers c ON c.id = d.customer_id
             LEFT JOIN centers ce ON ce.id = d.center_id LEFT JOIN carriers ca ON ca.id = d.carrier_id
             LEFT JOIN dispatch_charges x ON x.dispatch_id = d.id LEFT JOIN customers xc ON xc.id = x.customer_id
             LEFT JOIN billing_accounts b ON b.id = x.billing_account_id LEFT JOIN partners bp ON bp.id = b.bill_partner_id
             WHERE d.load_at >= ? AND d.load_at < ? ORDER BY d.load_at, d.dispatch_no, x.id",
            [$from, $to]
        );
        $out = array_map(fn($r) => [
            $r['dispatch_no'], $r['load_at'], $r['eta_at'], $r['arrived_at'], $r['center'], DispatchController::placeText($r['origin'], $r['origin_address']), DispatchController::placeText($r['destination'], $r['destination_address']), $r['distance_km'],
            $r['customer'], $r['billing_type'] === 'company_fault' ? '당사 귀책' : ($r['split_basis'] ? '합적 분할(' . (ChargeCalculator::LABELS[$r['split_basis']] ?? '') . ')' : '고객사 청구'),
            $r['bill_customer'], $r['billing'], $r['charge'] ?? 0, (int)round($r['extra_sale'] * ($r['ratio'] ?? 1)), $r['sale_amount'], $r['carrier'], $r['plate_no'], $r['purchase_amount'], $r['extra_purchase'], $r['extras'],
            $r['fault_reason'], DispatchController::STATUSES[$r['status']] ?? $r['status'], $r['pod'] > 0 ? 'O' : 'X',
        ], $rows);
        Response::csv("배차상세_$ym.csv", ['배차번호', '상차일시', '도착예정', '도착', '센터', '상차지', '하차지', '거리(km)', '고객사', '청구구분', '청구 고객사', '청구처', '청구액', '추가비 청구', '배차 총매출(운임)', '수송사', '차량번호', '매입(운임)', '추가비 지급', '추가비 내역(청구/지급)', '귀책사유', '상태', '인수증'], $out);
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
