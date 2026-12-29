<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Auth;
use App\Core\Db;
use App\Core\Request;

/** 오늘의 수송 현황 */
class DashboardController
{
    public function index(Request $req): array
    {
        if (!Auth::isInternal()) {
            throw new \App\Core\HttpException(403, '권한이 없습니다.');
        }
        $date = $req->query('date', date('Y-m-d'));
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $date)) {
            $date = date('Y-m-d');
        }
        $day = "d.load_at >= ? AND d.load_at < ? + INTERVAL 1 DAY AND d.status <> 'cancelled'";
        $counts = ['waiting' => 0, 'assigned' => 0, 'in_transit' => 0, 'delivered' => 0];
        foreach (Db::all("SELECT d.status, COUNT(*) n FROM dispatches d WHERE $day GROUP BY d.status", [$date, $date]) as $r) {
            $counts[$r['status']] = (int)$r['n'];
        }
        $attention = Db::all(
            "SELECT d.id, d.dispatch_no, d.load_at, d.eta_at, d.requested_arrival_at, d.origin, d.destination, d.status, c.name AS customer_name,
                    CASE WHEN " . DispatchController::NO_CAR_SQL . " THEN 'no_car'
                         WHEN " . DispatchController::STUCK_SQL . " THEN 'stuck'
                         WHEN d.carrier_id IS NULL THEN 'unassigned'
                         ELSE 'late' END AS issue
             FROM dispatches d JOIN customers c ON c.id = d.customer_id
             WHERE d.status <> 'cancelled' AND d.load_at >= ? - INTERVAL 7 DAY AND d.load_at < ? + INTERVAL 1 DAY AND (
                   (d.carrier_id IS NULL) OR " . DispatchController::TOP_SQL . "
                OR " . DispatchController::LATE_ETA_SQL . ")
             ORDER BY " . DispatchController::NO_CAR_SQL . " DESC, " . DispatchController::STUCK_SQL . " DESC, d.load_at LIMIT 30",
            [$date, $date]
        );
        $out = ['date' => $date, 'counts' => $counts, 'attention' => $attention];
        if (Auth::can('transport.settlement.view')) {
            $ym = substr($date, 0, 7);
            $from = "$ym-01";
            $m = Db::one(
                "SELECT COUNT(*) trips, COALESCE(SUM(sale_amount + extra_sale),0) sale, COALESCE(SUM(purchase_amount + extra_purchase),0) purchase,
                        COALESCE(SUM(CASE WHEN billing_type = 'company_fault' THEN purchase_amount + extra_purchase END),0) fault_cost
                 FROM dispatches WHERE load_at >= ? AND load_at < ? + INTERVAL 1 MONTH AND status <> 'cancelled'",
                [$from, $from]
            );
            $m = array_map('intval', $m);
            $m['margin'] = $m['sale'] - $m['purchase'];
            $m['margin_rate'] = $m['sale'] > 0 ? round($m['margin'] / $m['sale'] * 100, 1) : null;
            // 금액 권한이 없으면 그 금액은 보내지 않음 (12-29)
            $hide = array_merge(Auth::can('transport.amount.sale') ? [] : ['sale'], Auth::can('transport.amount.purchase') ? [] : ['purchase', 'fault_cost']);
            $hide = $hide ? array_merge($hide, ['margin', 'margin_rate']) : [];
            $out['month'] = ['ym' => $ym] + array_fill_keys($hide, null) + $m;
        }
        return $out;
    }
}
