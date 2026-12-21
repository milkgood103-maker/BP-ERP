<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/** 센터 (우리 센터, 고객사 물류센터·DC·공장·항만 등 상차지·하차지) */
class CenterController
{
    public function index(Request $req): array
    {
        return ['items' => Db::all(
            'SELECT ce.*, COALESCE(op.short_name, op.name) AS operator_name FROM centers ce LEFT JOIN partners op ON op.id = ce.operator_id
             ORDER BY ce.active DESC, ce.name'
        )];
    }

    public function store(Request $req): array
    {
        $data = $this->validate($req->input());
        $id = Db::insert('centers', $data);
        Audit::log('core', 'center', $id, 'create', $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM centers WHERE id = ?', [$id]) ?? throw new HttpException(404, '센터가 없습니다.');
        $data = $this->validate($req->input(), $id);
        $data['updated_at'] = date('Y-m-d H:i:s');
        Db::update('centers', $data, $id);
        Audit::log('core', 'center', $id, 'update', Audit::diff($before, $data));
        return ['ok' => true];
    }

    private function validate(array $in, int $id = 0): array
    {
        $data = [
            'name' => Input::str($in, 'name', 100),
            'operator_id' => Input::int($in, 'operator_id'),
            'address' => Input::str($in, 'address'),
            'address_detail' => Input::str($in, 'address_detail', 100),
            'contact_name' => Input::str($in, 'contact_name', 50),
            'contact_phone' => Input::str($in, 'contact_phone', 30),
            'memo' => Input::str($in, 'memo'),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ] + \App\Modules\Transport\PlaceController::regionFrom($in, '', 'address');
        Input::required($data, ['name' => '센터명']);
        if (Db::value('SELECT id FROM centers WHERE name = ? AND id <> ?', [$data['name'], $id])) {
            throw HttpException::validation(['name' => '같은 이름의 센터가 있습니다.']);
        }
        // 운영사 = 구분이 운영사인 거래처. 외부 고객사 계정의 센터 범위용으로 연결된 고객사 번호도 맞춰 둠
        $data['customer_id'] = null;
        if ($data['operator_id']) {
            $op = Db::one('SELECT id, customer_id, is_operator FROM partners WHERE id = ?', [$data['operator_id']]);
            if (!$op || !(int)$op['is_operator']) {
                throw HttpException::validation(['operator_id' => '운영사로 등록된 거래처를 고르세요.']);
            }
            $data['customer_id'] = $op['customer_id'] ? (int)$op['customer_id'] : null;
        }
        return $data;
    }
}
