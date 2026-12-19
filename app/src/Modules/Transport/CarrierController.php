<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/** 수송사(협력사 · 자사 차량) · 차량 */
class CarrierController
{
    public function index(Request $req): array
    {
        return ['items' => Db::all(
            "SELECT c.*, (SELECT COUNT(*) FROM vehicles v WHERE v.carrier_id = c.id AND v.active = 1) AS vehicle_count,
                    (SELECT COUNT(*) FROM users u WHERE u.role = 'carrier' AND u.partner_id = c.id AND u.active = 1) AS portal_users
             FROM carriers c ORDER BY c.active DESC, c.kind = 'own' DESC, c.name"
        )];
    }

    public function show(Request $req): array
    {
        $c = Db::one('SELECT * FROM carriers WHERE id = ?', [$req->id()]) ?? throw new HttpException(404, '수송사가 없습니다.');
        $c['vehicles'] = Db::all('SELECT * FROM vehicles WHERE carrier_id = ? ORDER BY active DESC, plate_no', [$c['id']]);
        return $c;
    }

    public function store(Request $req): array
    {
        $data = $this->validate($req->input());
        $id = Db::insert('carriers', $data);
        Audit::log('transport', 'carrier', $id, 'create', $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM carriers WHERE id = ?', [$id]) ?? throw new HttpException(404, '수송사가 없습니다.');
        $data = $this->validate($req->input());
        $data['updated_at'] = date('Y-m-d H:i:s');
        Db::update('carriers', $data, $id);
        Audit::log('transport', 'carrier', $id, 'update', Audit::diff($before, $data));
        return ['ok' => true];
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

    private function validate(array $in): array
    {
        $data = [
            'name' => Input::str($in, 'name', 100),
            'kind' => ($in['kind'] ?? '') === 'own' ? 'own' : 'partner',
            'biz_no' => Input::str($in, 'biz_no', 20),
            'contact_name' => Input::str($in, 'contact_name', 50),
            'contact_phone' => Input::str($in, 'contact_phone', 30),
            'bank_info' => Input::str($in, 'bank_info', 100),
            'memo' => Input::str($in, 'memo', 500),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        Input::required($data, ['name' => '수송사명']);
        return $data;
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
