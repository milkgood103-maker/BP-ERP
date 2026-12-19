<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/** 배차 기준정보: 톤수, 수작업 여부 */
class OptionController
{
    public const KINDS = ['ton' => '톤수', 'handling' => '수작업 여부'];

    public function index(Request $req): array
    {
        return ['items' => Db::all('SELECT id, kind, name, sort, active FROM transport_options ORDER BY kind DESC, active DESC, sort, name')];
    }

    /** 배차 화면에서 고르는 이름 목록 (사용 중인 것만) */
    public static function names(string $kind): array
    {
        return array_column(Db::all('SELECT name FROM transport_options WHERE kind = ? AND active = 1 ORDER BY sort, name', [$kind]), 'name');
    }

    public function store(Request $req): array
    {
        $in = $req->input();
        $kind = (string)Input::str($in, 'kind', 20);
        if (!isset(self::KINDS[$kind])) {
            throw HttpException::validation(['kind' => '구분이 올바르지 않습니다.']);
        }
        $data = ['kind' => $kind] + $this->validate($in, $kind);
        $id = Db::insert('transport_options', $data);
        Audit::log('transport', 'option', $id, 'create', $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM transport_options WHERE id = ?', [$id]) ?? throw new HttpException(404, '기준정보가 없습니다.');
        $data = $this->validate($req->input(), $before['kind'], $id);
        $data['updated_at'] = date('Y-m-d H:i:s');
        Db::transaction(function () use ($id, $before, $data) {
            Db::update('transport_options', $data, $id);
            // 톤수 이름이 바뀌면 단가표와 등록 차량도 같이 바꿈 (지난 배차는 그때 이름 그대로)
            if ($before['kind'] === 'ton' && $before['name'] !== $data['name']) {
                Db::query('UPDATE transport_rates SET vehicle_type = ? WHERE vehicle_type = ?', [$data['name'], $before['name']]);
                Db::query('UPDATE vehicles SET vehicle_type = ? WHERE vehicle_type = ?', [$data['name'], $before['name']]);
            }
            $diff = Audit::diff($before, $data);
            unset($diff['updated_at']);
            if ($diff) {
                Audit::log('transport', 'option', $id, 'update', $diff);
            }
        });
        return ['ok' => true];
    }

    private function validate(array $in, string $kind, int $id = 0): array
    {
        $data = [
            'name' => Input::str($in, 'name', 30),
            'sort' => max(0, min(9999, (int)Input::int($in, 'sort'))),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        Input::required($data, ['name' => '이름']);
        $dup = Db::one('SELECT id, active FROM transport_options WHERE kind = ? AND name = ? AND id <> ?', [$kind, $data['name'], $id]);
        if ($dup) {
            throw HttpException::validation(['name' => $dup['active'] ? '같은 이름이 이미 있습니다.' : '사용 안 함으로 둔 같은 이름이 있습니다. 그 항목을 다시 사용으로 바꿔 주세요.']);
        }
        return $data;
    }
}
