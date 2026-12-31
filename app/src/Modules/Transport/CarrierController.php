<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/** 수송사(협력사 · 자사 차량) 조회 · 차량. 수송사 자체 정보는 거래처 화면에서 저장 (PartnerController) */
class CarrierController
{
    public function index(Request $req): array
    {
        // bank_info(암호화 전의 계좌)는 화면에서 쓰지 않으므로 내보내지 않음
        return ['items' => array_map(fn($c) => array_diff_key($c, ['bank_info' => 1]), Db::all(
            "SELECT c.*, (SELECT COUNT(*) FROM vehicles v WHERE v.carrier_id = c.id AND v.active = 1) AS vehicle_count,
                    (SELECT COUNT(*) FROM users u WHERE u.role = 'carrier' AND u.partner_id = c.id AND u.active = 1) AS portal_users
             FROM carriers c ORDER BY c.active DESC, c.kind = 'own' DESC, c.name"
        ))];
    }

    public function show(Request $req): array
    {
        $c = Db::one('SELECT * FROM carriers WHERE id = ?', [$req->id()]) ?? throw new HttpException(404, '수송사가 없습니다.');
        unset($c['bank_info']);
        $c['vehicles'] = Db::all('SELECT * FROM vehicles WHERE carrier_id = ? ORDER BY active DESC, plate_no', [$c['id']]);
        return $c;
    }

    public function storeVehicle(Request $req): array
    {
        $carrierId = $req->id();
        if (!Db::value('SELECT id FROM carriers WHERE id = ?', [$carrierId])) {
            throw new HttpException(404, '수송사가 없습니다.');
        }
        $data = $this->validateVehicle($req->input()) + ['carrier_id' => $carrierId];
        $id = Db::insert('vehicles', $data);
        Audit::log('transport', 'vehicle', $id, 'create', $data);
        return ['id' => $id];
    }

    public function updateVehicle(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM vehicles WHERE id = ?', [$id]) ?? throw new HttpException(404, '차량이 없습니다.');
        $data = $this->validateVehicle($req->input());
        Db::update('vehicles', $data, $id);
        Audit::log('transport', 'vehicle', $id, 'update', Audit::diff($before, $data));
        return ['ok' => true];
    }

    private function validateVehicle(array $in): array
    {
        $data = [
            'plate_no' => Input::str($in, 'plate_no', 30),
            'vehicle_type' => Input::str($in, 'vehicle_type', 30),
            'driver_name' => Input::str($in, 'driver_name', 50),
            'driver_phone' => Input::str($in, 'driver_phone', 30),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        Input::required($data, ['plate_no' => '차량번호']);
        return $data;
    }
}
