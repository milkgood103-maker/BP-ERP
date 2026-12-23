<?php
declare(strict_types=1);

namespace App\Modules\Base;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/** 고객 관리: 고객사와 협력사. 정산 비율·단가는 ERP 에서 관리 */
class CompanyController
{
    public function index(): array
    {
        return ['rows' => Db::all(
            'SELECT c.*, (SELECT COUNT(*) FROM users u WHERE u.company_id = c.id AND u.active = 1) AS user_count,
                    (SELECT COUNT(*) FROM items i WHERE i.company_id = c.id AND i.active = 1) AS item_count
             FROM companies c ORDER BY c.active DESC, c.kind, c.name'
        )];
    }

    public function store(Request $req): array
    {
        $data = $this->read($req);
        $id = Db::insert('companies', $data);
        Audit::log('base', 'company', $id, 'create', $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $old = Db::one('SELECT * FROM companies WHERE id = ?', [$req->id()]) ?? throw new HttpException(404, '없는 업체입니다.');
        $data = $this->read($req, (int)$old['id']);
        if ($data['kind'] !== $old['kind'] && $this->used((int)$old['id'])) {
            throw HttpException::validation(['kind' => '이미 쓰고 있는 업체라 구분을 바꿀 수 없습니다. 새로 등록해 주세요.']);
        }
        Db::update('companies', $data, (int)$old['id']);
        Audit::log('base', 'company', (int)$old['id'], 'update', Audit::diff($old, $data));
        return ['id' => (int)$old['id']];
    }

    private function read(Request $req, int $id = 0): array
    {
        $in = $req->input();
        $data = [
            'name' => Input::str($in, 'name', 100), 'kind' => (string)($in['kind'] ?? ''), 'address' => Input::str($in, 'address'),
            'contact_name' => Input::str($in, 'contact_name', 50), 'phone' => Input::str($in, 'phone', 30), 'memo' => Input::str($in, 'memo', 500),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        Input::required($data, ['name' => '상호명']);
        if (!in_array($data['kind'], ['customer', 'partner'], true)) {
            throw HttpException::validation(['kind' => '고객사인지 협력사인지 고르세요.']);
        }
        if (Db::value('SELECT id FROM companies WHERE name = ? AND id <> ?', [$data['name'], $id])) {
            throw HttpException::validation(['name' => '이미 등록한 상호명입니다.']);
        }
        return $data;
    }

    private function used(int $id): bool
    {
        foreach (['items WHERE company_id', 'users WHERE company_id', 'inbounds WHERE company_id', 'inbounds WHERE pallet_supplier_id', 'centers WHERE operator_id'] as $t) {
            if (Db::value("SELECT 1 FROM $t = ? LIMIT 1", [$id])) {
                return true;
            }
        }
        return false;
    }

    /** 쓰는 중인 업체인지 확인 (종류까지) */
    public static function exists(?int $id, string $kind): bool
    {
        return $id !== null && (bool)Db::value('SELECT id FROM companies WHERE id = ? AND kind = ? AND active = 1', [$id, $kind]);
    }
}
