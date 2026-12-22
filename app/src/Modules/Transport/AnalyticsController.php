<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;

/**
 * 손익 분석 (12-22 사용자): 고객사별·운영사별·수송사별 연간·월간 매출·매입·손익·귀책과 증감.
 * 정산과 같은 계산: 상차일 기준, 취소 제외, 추가비 포함, 당사 귀책은 매출 0(비용만).
 * 올해와 전년 24개월을 월별로 돌려주고, 증감·차트는 화면에서 계산.
 */
class AnalyticsController
{
    public function index(Request $req): array
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        $year = (int)$req->query('year', date('Y'));
        if ($year < 2020 || $year > 2100) {
            $year = (int)date('Y');
        }
        $from = ($year - 1) . '-01-01 00:00:00';
        $to = ($year + 1) . '-01-01 00:00:00';
        $base = "d.load_at >= ? AND d.load_at < ? AND d.status <> 'cancelled'";
        $p = [$from, $to];
        $ym = "DATE_FORMAT(d.load_at, '%Y-%m')";
        $exHaul = "COALESCE((SELECT SUM(e.haul_amount) FROM dispatch_extras e WHERE e.dispatch_id = d.id), 0)";

        // 월 합계: 매출은 청구 라인(합적 분할 포함), 매입·귀책은 배차
        $total = [];
        foreach (Db::all("SELECT $ym AS ym, SUM(x.amount) + ROUND(SUM(d.extra_sale * x.ratio)) AS sale, ROUND(SUM(d.extra_sale * x.ratio)) AS extra_sale
                          FROM dispatch_charges x JOIN dispatches d ON d.id = x.dispatch_id WHERE $base AND d.billing_type = 'customer' GROUP BY $ym", $p) as $r) {
            $total[$r['ym']]['sale'] = (int)$r['sale'];
            $total[$r['ym']]['extra_sale'] = (int)$r['extra_sale'];
        }
        foreach (Db::all("SELECT $ym AS ym, COUNT(*) AS trips, SUM(d.purchase_amount + d.extra_purchase) AS purchase, SUM(d.extra_purchase) AS extra_purchase,
                                 SUM(d.billing_type = 'company_fault') AS fault_trips, SUM(IF(d.billing_type = 'company_fault', d.purchase_amount + d.extra_purchase, 0)) AS fault_cost
                          FROM dispatches d WHERE $base GROUP BY $ym", $p) as $r) {
            $total[$r['ym']] = ($total[$r['ym']] ?? []) + array_map('intval', array_diff_key($r, ['ym' => 1]));
        }
        $faultReasons = Db::all(
            "SELECT $ym AS ym, COALESCE(NULLIF(d.fault_reason, ''), '사유 없음') AS reason, COUNT(*) AS trips, SUM(d.purchase_amount + d.extra_purchase) AS cost
             FROM dispatches d WHERE $base AND d.billing_type = 'company_fault' GROUP BY $ym, reason",
            $p
        );

        // 고객사별: 청구 라인 기준(청구 비율로 매입 배분)
        $customers = $this->group(Db::all(
            "SELECT x.customer_id AS id, c.name, $ym AS ym, COUNT(DISTINCT d.id) AS trips,
                    SUM(IF(d.billing_type = 'customer', x.amount + ROUND(d.extra_sale * x.ratio), 0)) AS sale,
                    ROUND(SUM((d.purchase_amount + d.extra_purchase) * x.ratio)) AS purchase,
                    SUM(IF(d.billing_type = 'customer', ROUND(d.extra_sale * x.ratio), 0)) AS extra,
                    SUM(d.billing_type = 'company_fault') AS fault_trips,
                    ROUND(SUM(IF(d.billing_type = 'company_fault', (d.purchase_amount + d.extra_purchase) * x.ratio, 0))) AS fault_cost
             FROM dispatch_charges x JOIN dispatches d ON d.id = x.dispatch_id JOIN customers c ON c.id = x.customer_id
             WHERE $base GROUP BY x.customer_id, c.name, $ym",
            $p
        ));
        // 당사 귀책 배차는 청구 라인이 없을 수 있어 배차 고객사로 더함
        foreach (Db::all(
            "SELECT d.customer_id AS id, c.name, $ym AS ym, COUNT(*) AS trips, SUM(d.purchase_amount + d.extra_purchase) AS cost
             FROM dispatches d JOIN customers c ON c.id = d.customer_id
             WHERE $base AND d.billing_type = 'company_fault' AND NOT EXISTS (SELECT 1 FROM dispatch_charges x WHERE x.dispatch_id = d.id)
             GROUP BY d.customer_id, c.name, $ym",
            $p
        ) as $r) {
            $k = (int)$r['id'];
            $customers[$k] ??= ['id' => $k, 'name' => $r['name'], 'months' => []];
            $m = &$customers[$k]['months'][$r['ym']];
            $m ??= self::EMPTY;
            $m['trips'] += (int)$r['trips'];
            $m['purchase'] += (int)$r['cost'];
            $m['fault_trips'] += (int)$r['trips'];
            $m['fault_cost'] += (int)$r['cost'];
            unset($m);
        }
        // 운영사별(1차 협력사): 우리가 지급하는 매입
        $operators = $this->group(Db::all(
            "SELECT d.carrier_id AS id, ca.name, $ym AS ym, COUNT(*) AS trips,
                    SUM(IF(d.billing_type = 'customer', d.sale_amount + d.extra_sale, 0)) AS sale,
                    SUM(d.purchase_amount + d.extra_purchase) AS purchase, SUM(d.extra_purchase) AS extra,
                    SUM(d.billing_type = 'company_fault') AS fault_trips, SUM(IF(d.billing_type = 'company_fault', d.purchase_amount + d.extra_purchase, 0)) AS fault_cost
             FROM dispatches d JOIN carriers ca ON ca.id = d.carrier_id WHERE $base GROUP BY d.carrier_id, ca.name, $ym",
            $p
        ));
        // 수송사별(수송협력사): 수송 운임 + 실비, 손익 = 운영사 지급 - 수송 운임(운영사 몫)
        $hauls = $this->group(Db::all(
            "SELECT d.haul_carrier_id AS id, ca.name, $ym AS ym, COUNT(*) AS trips,
                    SUM(IF(d.billing_type = 'customer', d.sale_amount + d.extra_sale, 0)) AS sale,
                    SUM(d.purchase_amount + d.extra_purchase) AS purchase,
                    SUM(COALESCE(d.haul_amount, 0) + $exHaul) AS haul, SUM($exHaul) AS extra,
                    SUM(d.billing_type = 'company_fault') AS fault_trips, SUM(IF(d.billing_type = 'company_fault', d.purchase_amount + d.extra_purchase, 0)) AS fault_cost
             FROM dispatches d JOIN carriers ca ON ca.id = d.haul_carrier_id WHERE $base GROUP BY d.haul_carrier_id, ca.name, $ym",
            $p
        ));

        $out = [
            'year' => $year,
            'total' => $total,
            'fault_reasons' => array_map(fn($r) => ['ym' => $r['ym'], 'reason' => $r['reason'], 'trips' => (int)$r['trips'], 'cost' => (int)$r['cost']], $faultReasons),
            'customers' => array_values($customers),
            'operators' => array_values($operators),
            'hauls' => array_values($hauls),
        ];
        return $this->mask($out);
    }

    private const EMPTY = ['trips' => 0, 'sale' => 0, 'purchase' => 0, 'haul' => 0, 'extra' => 0, 'fault_trips' => 0, 'fault_cost' => 0];

    /** 업체별로 묶고 월별 값 */
    private function group(array $rows): array
    {
        $out = [];
        foreach ($rows as $r) {
            $k = (int)$r['id'];
            $out[$k] ??= ['id' => $k, 'name' => $r['name'], 'months' => []];
            $m = self::EMPTY;
            foreach ($m as $f => $_) {
                $m[$f] = (int)($r[$f] ?? 0);
            }
            $out[$k]['months'][$r['ym']] = $m;
        }
        return $out;
    }

    /** 금액 권한에 맞게 가림: 매출=매출 권한, 매입·수송·귀책 비용=매입 권한 */
    private function mask(array $out): array
    {
        $sale = Auth::can('transport.amount.sale');
        $buy = Auth::can('transport.amount.purchase');
        if ($sale && $buy) {
            return $out;
        }
        $hide = function (array $m) use ($sale, $buy) {
            foreach ($sale ? [] : ['sale', 'extra_sale'] as $f) {
                if (array_key_exists($f, $m)) $m[$f] = null;
            }
            foreach ($buy ? [] : ['purchase', 'extra_purchase', 'haul', 'fault_cost', 'cost'] as $f) {
                if (array_key_exists($f, $m)) $m[$f] = null;
            }
            if (!$sale || !$buy) {
                $m['extra'] = array_key_exists('extra', $m) ? null : null;
            }
            return $m;
        };
        $out['total'] = array_map($hide, $out['total']);
        $out['fault_reasons'] = array_map($hide, $out['fault_reasons']);
        foreach (['customers', 'operators', 'hauls'] as $g) {
            foreach ($out[$g] as &$e) {
                $e['months'] = array_map($hide, $e['months']);
            }
            unset($e);
        }
        return $out;
    }
}
