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
        ] + \App\Modules\Transport\PlaceController::regionFrom($in, '', 'address', true);
        Input::required($data, ['name' => '센터명']);
        // 주소구분은 읍면동까지 잡혀야 등록 (12-21 사용자 요청). 도로명 주소는 저장할 때 지도로 읍면동을 찾아 채움
        // 운영사도 꼭 지정 (12-21 사용자 요청)
        if (!$data['operator_id']) {
            throw HttpException::validation(['operator_id' => '운영사를 선택하세요. 목록에 없으면 거래처 관리에서 구분을 \'운영사\'로 등록하세요.']);
        }
        if (!$data['address']) {
            throw HttpException::validation(['address' => '주소를 입력하세요. 주소 검색으로 고르면 주소구분(시도·시군구·읍면동)이 잡힙니다.']);
        }
        if (!$data['sido'] || !$data['dong']) {
            throw HttpException::validation(['address' => '주소구분이 읍면동까지 잡히지 않았습니다. [주소 검색]으로 주소를 다시 골라 주세요.']);
        }
        if (Db::value('SELECT id FROM centers WHERE name = ? AND id <> ?', [$data['name'], $id])) {
            throw HttpException::validation(['name' => '같은 이름의 센터가 있습니다.']);
        }
        self::assertNewAddress($data, $id);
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

    /**
     * 같은 주소에 다른 센터명이 또 등록되지 않게 막음 (사용자 요청 12-21).
     * 주소 + 상세 주소가 모두 같으면 거절. 한 건물에 센터가 여럿이면 상세 주소(동·층)를 달리 적어야 함
     */
    private static function assertNewAddress(array $data, int $id): void
    {
        $key = \App\Core\Region::addressKey($data['address'] ?? '');
        if ($key === '') {
            return;
        }
        $detail = preg_replace('/\s+/u', '', (string)($data['address_detail'] ?? ''));
        // 이미 등록된 센터를 주소 그대로 고쳐 저장할 때는 막지 않음 (예전에 같은 주소로 들어간 센터 수정용)
        if ($id > 0) {
            $old = Db::one('SELECT address, address_detail FROM centers WHERE id = ?', [$id]);
            if ($old && \App\Core\Region::addressKey((string)$old['address']) === $key
                && preg_replace('/\s+/u', '', (string)$old['address_detail']) === $detail) {
                return;
            }
        }
        $rows = Db::all("SELECT id, name, address, address_detail FROM centers WHERE id <> ? AND address IS NOT NULL AND address <> ''", [$id]);
        $same = array_filter($rows, fn($r) => \App\Core\Region::addressKey($r['address']) === $key
            && preg_replace('/\s+/u', '', (string)$r['address_detail']) === $detail);
        if ($same) {
            $names = implode(', ', array_column($same, 'name'));
            throw HttpException::validation([
                $detail === '' ? 'address' : 'address_detail' => "같은 주소에 이미 등록된 센터가 있습니다: $names. 같은 건물의 다른 센터면 상세 주소(동·층)를 다르게 적어 주세요.",
            ]);
        }
    }
}
