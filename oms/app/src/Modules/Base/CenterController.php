<?php
declare(strict_types=1);

namespace App\Modules\Base;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/** 센터 관리. Hub·FDC 만 재고를 가짐 */
class CenterController
{
    public const TYPES = ['hub' => 'Hub', 'fdc' => 'FDC', 'external' => 'External'];

    public function index(): array
    {
        return ['types' => self::TYPES, 'rows' => Db::all(
            'SELECT c.*, o.name AS operator_name, p.name AS parent_name
             FROM centers c LEFT JOIN companies o ON o.id = c.operator_id LEFT JOIN centers p ON p.id = c.parent_id
             ORDER BY c.active DESC, c.name'
        )];
    }

    public function store(Request $req): array
    {
        $data = $this->read($req, null);
        $id = Db::insert('centers', $data);
        Audit::log('base', 'center', $id, 'create', $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $old = Db::one('SELECT * FROM centers WHERE id = ?', [$req->id()]) ?? throw new HttpException(404, '없는 센터입니다.');
        $data = $this->read($req, $old);
        $holds = Db::value('SELECT 1 FROM stocks WHERE center_id = ? AND (good <> 0 OR bad <> 0) LIMIT 1', [$old['id']]);
        if ($holds && ($data['type'] === 'external' || !$data['active'])) {
            throw HttpException::validation([$data['active'] ? 'type' : 'active' => '재고가 남아 있는 센터라 바꿀 수 없습니다. 재고를 먼저 비워 주세요.']);
        }
        Db::update('centers', $data, (int)$old['id']);
        Audit::log('base', 'center', (int)$old['id'], 'update', Audit::diff($old, $data));
        return ['id' => (int)$old['id']];
    }

    private function read(Request $req, ?array $old): array
    {
        $in = $req->input();
        $id = (int)($old['id'] ?? 0);
        $data = [
            'name' => Input::str($in, 'name', 50), 'operator_id' => Input::int($in, 'operator_id'), 'type' => (string)($in['type'] ?? 'hub'),
            'parent_id' => Input::int($in, 'parent_id'), 'address' => Input::str($in, 'address'), 'contact_name' => Input::str($in, 'contact_name', 50),
            'phone' => Input::str($in, 'phone', 30), 'memo' => Input::str($in, 'memo', 500),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        Input::required($data, ['name' => '센터명']);
        $err = [];
        if (!isset(self::TYPES[$data['type']])) {
            $err['type'] = '구분을 고르세요.';
        }
        if (Db::value('SELECT id FROM centers WHERE name = ? AND id <> ?', [$data['name'], $id])) {
            $err['name'] = '이미 등록한 센터명입니다.';
        }
        if ($data['operator_id'] !== null && $data['operator_id'] !== (int)($old['operator_id'] ?? 0) && !CompanyController::exists($data['operator_id'], 'partner')) {
            $err['operator_id'] = '운영사는 등록한 협력사에서 고르세요.';
        }
        // 상위 지점이 돌고 돌아 자기 자신이 되지 않게
        for ($p = $data['parent_id'], $n = 0; $p !== null; $n++) {
            $row = Db::one('SELECT id, parent_id FROM centers WHERE id = ?', [$p]);
            if (!$row || $p === $id || $n > 20) {
                $err['parent_id'] = '상위 지점으로 고를 수 없는 센터입니다.';
                break;
            }
            $p = $row['parent_id'] === null ? null : (int)$row['parent_id'];
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        return $data;
    }

    /** 재고를 두는 센터이고 내가 쓸 수 있는 센터인지 */
    public static function requireStockCenter(?int $id): array
    {
        $own = Auth::centerScope();
        $c = $id === null || ($own !== null && $own !== $id) ? null : Db::one("SELECT * FROM centers WHERE id = ? AND active = 1 AND type <> 'external'", [$id]);
        return $c ?? throw HttpException::validation(['center_id' => $own !== null ? '내 센터만 고를 수 있습니다.' : '재고를 두는 센터(Hub, FDC)를 고르세요.']);
    }
}
