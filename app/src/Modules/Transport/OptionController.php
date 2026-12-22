<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/** 배차 기준정보: 톤수(차량 길이, 파렛트 유형별 적재 개수), 파렛트 유형, 수작업 여부 */
class OptionController
{
    public const KINDS = ['ton' => '톤수', 'pallet' => '파렛트 유형', 'handling' => '수작업 여부', 'purpose' => '배차 목적', 'extra' => '추가비 항목', 'via' => '기본 경유비'];

    public function index(Request $req): array
    {
        return [
            'items' => Db::all('SELECT id, kind, name, length_m, via_fee, length_mm, width_mm, sort, active FROM transport_options ORDER BY kind DESC, active DESC, sort, name'),
            'loads' => Db::all('SELECT ton_id, pallet_id, qty FROM transport_loads'),
        ];
    }

    /** 배차 화면 참고용: 톤수별 차량 길이와 파렛트 유형별 적재 개수 */
    public static function guide(): array
    {
        return [
            'tons' => Db::all("SELECT name, length_m FROM transport_options WHERE kind = 'ton'"),
            'pallets' => Db::all("SELECT name, length_mm, width_mm FROM transport_options WHERE kind = 'pallet'"),
            'loads' => Db::all('SELECT t.name AS ton, p.name AS pallet, l.qty FROM transport_loads l
                JOIN transport_options t ON t.id = l.ton_id JOIN transport_options p ON p.id = l.pallet_id AND p.active = 1
                ORDER BY p.sort, p.name'),
        ];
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
        $loads = $kind === 'ton' ? $this->loads($in) : [];
        $id = Db::transaction(function () use ($data, $loads) {
            $id = Db::insert('transport_options', $data);
            $this->saveLoads($id, $loads);
            Audit::log('transport', 'option', $id, 'create', $data);
            return $id;
        });
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM transport_options WHERE id = ?', [$id]) ?? throw new HttpException(404, '기준정보가 없습니다.');
        $in = $req->input();
        $data = $this->validate($in, $before['kind'], $id);
        $loads = $before['kind'] === 'ton' ? $this->loads($in) : [];
        $data['updated_at'] = date('Y-m-d H:i:s');
        Db::transaction(function () use ($id, $before, $data, $loads) {
            Db::update('transport_options', $data, $id);
            $this->saveLoads($id, $loads);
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

    /** 보낸 적재 개수 [파렛트 유형 id => 개수, 비우면 null]. 안 보낸 유형은 건드리지 않음 */
    private function loads(array $in): array
    {
        $out = [];
        $ids = array_column(Db::all("SELECT id FROM transport_options WHERE kind = 'pallet'"), 'id');
        foreach (is_array($in['loads'] ?? null) ? $in['loads'] : [] as $pid => $qty) {
            if (!in_array((int)$pid, array_map('intval', $ids), true)) {
                continue;
            }
            $qty = trim((string)$qty);
            if ($qty !== '' && (!ctype_digit($qty) || (int)$qty < 1 || (int)$qty > 999)) {
                throw HttpException::validation(["load_$pid" => '1~999 사이의 숫자로 적어 주세요.']);
            }
            $out[(int)$pid] = $qty === '' ? null : (int)$qty;
        }
        return $out;
    }

    private function saveLoads(int $tonId, array $loads): void
    {
        foreach ($loads as $pid => $qty) {
            if ($qty === null) {
                Db::query('DELETE FROM transport_loads WHERE ton_id = ? AND pallet_id = ?', [$tonId, $pid]);
            } else {
                Db::query('INSERT INTO transport_loads (ton_id, pallet_id, qty) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE qty = VALUES(qty)', [$tonId, $pid, $qty]);
            }
        }
    }

    private function validate(array $in, string $kind, int $id = 0): array
    {
        $data = [
            'name' => Input::str($in, 'name', 30),
            'sort' => max(0, min(9999, (int)Input::int($in, 'sort'))),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        Input::required($data, ['name' => '이름']);
        if ($kind === 'ton') {
            $data['length_m'] = Input::num($in, 'length_m');
            if ($data['length_m'] !== null && ($data['length_m'] <= 0 || $data['length_m'] > 30)) {
                throw HttpException::validation(['length_m' => '길이는 미터로 적어 주세요. 예: 6.2']);
            }
        }
        if ($kind === 'via') {
            $data['via_fee'] = max(0, (int)Input::int($in, 'via_fee')); // 기본 경유비 금액 (경유 1곳당)
        }
        if ($kind === 'pallet') {
            foreach (['length_mm' => '가로', 'width_mm' => '세로'] as $k => $label) {
                $data[$k] = Input::int($in, $k);
                if ($data[$k] !== null && ($data[$k] < 100 || $data[$k] > 5000)) {
                    throw HttpException::validation([$k => "{$label}는 밀리미터로 적어 주세요. 예: 1100"]);
                }
            }
        }
        $dup = Db::one('SELECT id, active FROM transport_options WHERE kind = ? AND name = ? AND id <> ?', [$kind, $data['name'], $id]);
        if ($dup) {
            throw HttpException::validation(['name' => $dup['active'] ? '같은 이름이 이미 있습니다.' : '사용 안 함으로 둔 같은 이름이 있습니다. 그 항목을 다시 사용으로 바꿔 주세요.']);
        }
        return $data;
    }
}
