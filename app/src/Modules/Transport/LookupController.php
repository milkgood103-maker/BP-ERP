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
            'centers' => Db::all('SELECT id, name, address, sido, sigungu, dong FROM centers WHERE active = 1 ORDER BY name'),
            'sidos' => array_keys(\App\Core\Region::SIDO),
            'statuses' => DispatchController::STATUSES,
            'split_bases' => ChargeCalculator::LABELS,
            'fault_reasons' => DispatchController::FAULT_REASONS,
            'vehicle_types' => ['1톤', '2.5톤', '3.5톤', '5톤 카고', '5톤 윙', '11톤 카고', '11톤 윙', '18톤 윙', '25톤 윙', '냉장·냉동'],
        ];
        if ($scope === null) {
            $out['customers'] = Db::all('SELECT id, name, center_id FROM customers WHERE active = 1 ORDER BY name');
            $out['billing_accounts'] = Db::all('SELECT id, customer_id, name, is_default FROM billing_accounts WHERE active = 1 ORDER BY is_default DESC, name');
            $out['carriers'] = Db::all('SELECT id, name, kind FROM carriers WHERE active = 1 ORDER BY kind = "own" DESC, name');
            $out['vehicles'] = Db::all('SELECT id, carrier_id, plate_no, vehicle_type, driver_name, driver_phone FROM vehicles WHERE active = 1 ORDER BY plate_no');
            $out['places'] = Db::all('SELECT id, name, customer_id, address, sido, sigungu, dong, memo FROM places WHERE active = 1 ORDER BY name');
        } else {
            $out['places'] = [];
            [$type, $pid] = $scope;
            $out['customers'] = $type === 'customer' ? Db::all('SELECT id, name, center_id FROM customers WHERE id = ?', [$pid]) : [];
            $out['billing_accounts'] = [];
            $out['carriers'] = $type === 'carrier' ? Db::all('SELECT id, name, kind FROM carriers WHERE id = ?', [$pid]) : [];
            $out['vehicles'] = $type === 'carrier' ? Db::all('SELECT id, carrier_id, plate_no, vehicle_type, driver_name, driver_phone FROM vehicles WHERE carrier_id = ? AND active = 1', [$pid]) : [];
        }
        return $out;
    }
}
