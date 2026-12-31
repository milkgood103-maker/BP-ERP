<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Auth;
use App\Core\Db;
use App\Core\Request;

/** 배차 화면 드롭다운용 기준정보 한 번에 */
class LookupController
{
    public function index(Request $req): array
    {
        $scope = Auth::scope();
        $out = [
            'centers' => [],
            'sidos' => array_keys(\App\Core\Region::SIDO),
            'statuses' => DispatchController::STATUSES,
            'split_bases' => ChargeCalculator::LABELS,
            'fault_reasons' => DispatchController::FAULT_REASONS,
            'vehicle_types' => OptionController::names('ton'),
            'handling_types' => OptionController::names('handling'),
            'pallet_types' => OptionController::names('pallet'),
        ];
        if ($scope === null) {
            $out['banks'] = \App\Modules\Payroll\StaffPrivate::BANKS; // 거래처 계좌의 은행 고르기
            $out['load_guide'] = OptionController::guide();
            $out['purposes'] = OptionController::names('purpose');
            $out['extra_kinds'] = OptionController::names('extra'); // 추가비 항목 (경유비·회차비·대기비 등)
            $out['extra_markup'] = DispatchController::extraMarkup(); // 추가비 고객사 청구 = 협력사 지급 + 이 금액
            $out['route_enabled'] = RouteController::enabled();
            $out['map_key'] = RouteController::mapKey(); // 배차 창 지도 (Client ID만, 비밀 키는 안 내보냄)
            // operator = 운영사 약칭 (배차 센터명 조회 목록에 함께 표시)
            $out['centers'] = Db::all('SELECT c.id, c.name, c.customer_id, c.address, c.address_detail, c.address_alt, c.sido, c.sigungu, c.dong, c.contact_name, c.contact_phone, c.memo,
                COALESCE(o.short_name, o.name) AS operator FROM centers c LEFT JOIN partners o ON o.id = c.operator_id WHERE c.active = 1 ORDER BY c.name');
            // 같은 센터명이 운영사별로 여럿이면 "센터명 (운영사)"로 구분 (배차에서 센터명으로 찾을 때 헷갈리지 않게)
            $out['centers'] = self::distinct($out['centers'], fn($r) => $r['operator']);
            $out['customers'] = Db::all('SELECT id, name, center_id FROM customers WHERE active = 1 ORDER BY name');
            $out['billing_accounts'] = Db::all('SELECT id, customer_id, bill_partner_id, name, is_default FROM billing_accounts WHERE active = 1 ORDER BY is_default DESC, name');
            $out['carriers'] = Db::all('SELECT id, name, kind FROM carriers WHERE active = 1 ORDER BY kind = "own" DESC, name');
            $out['vehicles'] = Db::all('SELECT id, carrier_id, plate_no, vehicle_type, driver_name, driver_phone FROM vehicles WHERE active = 1 ORDER BY plate_no');
            // 청구처·운영사 고르기용 거래처 목록 (내부 직원만)
            $out['partners'] = Db::all("SELECT id, COALESCE(short_name, name) AS name, name AS full_name, biz_no, is_customer, is_operator, is_carrier, customer_id, carrier_id FROM partners WHERE status = 'active' ORDER BY 2");
            // 화면 이름은 약칭(없으면 상호명). 약칭이 같은 곳은 상호명을 붙여 구분
            $full = Db::all('SELECT customer_id, carrier_id, name FROM partners');
            $cust = array_column(array_filter($full, fn($r) => $r['customer_id']), 'name', 'customer_id');
            $carr = array_column(array_filter($full, fn($r) => $r['carrier_id']), 'name', 'carrier_id');
            $out['partners'] = self::distinct($out['partners'], fn($r) => $r['full_name']);
            $out['customers'] = self::distinct($out['customers'], fn($r) => $cust[$r['id']] ?? null);
            $out['carriers'] = self::distinct($out['carriers'], fn($r) => $carr[$r['id']] ?? null);
            // 센터 운영사로 고를 수 있는 곳 = 고객사·운영사·협력사 모두 (12-26 사용자)
            $out['operators'] = array_values(array_filter($out['partners'], fn($p) => (int)$p['is_customer'] === 1 || (int)$p['is_operator'] === 1 || (int)$p['is_carrier'] === 1));
        } else {
            [$type, $pid] = $scope;
            // 외부 사용자에게는 다른 고객사의 센터가 보이지 않게, 자기와 관련된 센터만
            $out['centers'] = $type === 'customer'
                ? Db::all('SELECT id, name, address, address_detail, sido, sigungu, dong FROM centers WHERE active = 1 AND (customer_id = ? OR id = (SELECT center_id FROM customers WHERE id = ?)
                    OR id IN (SELECT center_id FROM dispatches WHERE customer_id = ? OR id IN (SELECT dispatch_id FROM dispatch_charges WHERE customer_id = ?))) ORDER BY name', [$pid, $pid, $pid, $pid])
                : Db::all('SELECT id, name, address, address_detail, sido, sigungu, dong FROM centers WHERE active = 1 AND id IN (SELECT center_id FROM dispatches WHERE carrier_id = ?) ORDER BY name', [$pid]);
            $out['customers'] = $type === 'customer' ? Db::all('SELECT id, name, center_id FROM customers WHERE id = ?', [$pid]) : [];
            $out['customers'] = array_map(fn($r) => ['name' => PartnerController::official('customer', $r['id'], $r['name'])] + $r, $out['customers']); // 약칭은 내부에서만
            $out['billing_accounts'] = [];
            $out['carriers'] = $type === 'carrier' ? Db::all('SELECT id, name, kind FROM carriers WHERE id = ?', [$pid]) : [];
            $out['carriers'] = array_map(fn($r) => ['name' => PartnerController::official('carrier', $r['id'], $r['name'])] + $r, $out['carriers']);
            $out['vehicles'] = $type === 'carrier' ? Db::all('SELECT id, carrier_id, plate_no, vehicle_type, driver_name, driver_phone FROM vehicles WHERE carrier_id = ? AND active = 1', [$pid]) : [];
        }
        return $out;
    }

    /** 같은 이름이 둘 이상이면 "약칭 (상호명)" 으로 바꿈 */
    private static function distinct(array $rows, callable $full): array
    {
        $count = array_count_values(array_map(fn($r) => (string)$r['name'], $rows));
        foreach ($rows as &$r) {
            $f = $full($r);
            if ($count[(string)$r['name']] > 1 && $f && $f !== $r['name']) {
                $r['name'] .= " ($f)";
            }
        }
        return $rows;
    }
}
