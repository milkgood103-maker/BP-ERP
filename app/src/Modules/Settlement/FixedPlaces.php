<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;

/** 파레트 업체 파일의 상차지·하차지 ↔ 등록 센터 (12-31 사용자). 업체마다 한 번 고르면 모든 달에 쓰이고, 센터 번호로 이어 이름이 바뀌어도 따라감 */
class FixedPlaces
{
    private const MAX = 500;

    public function show(Request $req): array
    {
        self::guard();
        $centers = Db::all('SELECT c.id, c.name, c.address, c.address_alt, c.memo, c.active, COALESCE(NULLIF(p.short_name, \'\'), p.name) AS operator FROM centers c LEFT JOIN partners p ON p.id = c.operator_id ORDER BY c.name, c.id');
        $same = array_count_values(array_column($centers, 'name'));
        $label = [];
        foreach ($centers as $c) { // 이름이 같은 센터는 운영사까지
            $label[(int)$c['id']] = $c['name'] . ($same[$c['name']] > 1 ? ' (' . ($c['operator'] ?: '운영사 없음') . ')' : '');
        }
        $edit = Auth::can('fixed.edit');
        return ['can_edit' => $edit,
            'places' => array_map(fn($r) => ['code' => (string)$r['code'], 'name' => $r['name'], 'center_id' => (int)$r['center_id'], 'center' => $label[(int)$r['center_id']] ?? ''],
                Db::all('SELECT code, name, center_id FROM fixed_cost_places WHERE partner_id = ? ORDER BY match_key', [$req->id()])),
            'centers' => $edit ? array_values(array_map(fn($c) => ['id' => (int)$c['id'], 'name' => $label[(int)$c['id']], 'address' => (string)$c['address'], 'alt' => (string)$c['address_alt'], 'memo' => (string)$c['memo'], 'active' => (int)$c['active']], $centers)) : []];
    }

    /** {items: [{code, name, center_id|null(풀기)}]} */
    public function save(Request $req): array
    {
        self::guard();
        $items = $req->input()['items'] ?? null;
        if (!is_array($items) || count($items) > self::MAX) {
            throw new HttpException(422, '센터 맞추기를 다시 열어 주세요.');
        }
        $pid = $req->id();
        if (!Db::value('SELECT id FROM partners WHERE id = ?', [$pid])) {
            throw new HttpException(404, '없는 거래처입니다.');
        }
        $ids = array_flip(array_map('intval', array_column(Db::all('SELECT id FROM centers'), 'id')));
        Db::transaction(function () use ($items, $pid, $ids) {
            foreach ($items as $r) {
                $code = is_array($r) && is_scalar($r['code'] ?? null) ? mb_substr(trim((string)$r['code']), 0, 40) : '';
                $name = is_array($r) && is_scalar($r['name'] ?? null) ? mb_substr(trim((string)$r['name']), 0, 100) : '';
                $center = is_array($r) ? $r['center_id'] ?? null : null;
                if ($code === '' && $name === '') {
                    continue;
                }
                if ($center !== null && (!is_int($center) || !isset($ids[$center]))) {
                    throw HttpException::validation(['items' => ($name ?: $code) . ': 등록된 센터에서 골라 주세요.']);
                }
                $plain = 'n:' . mb_substr((string)preg_replace('/\s+/u', '', $name), 0, 180);
                $key = $code !== '' ? 'c:' . $code : $plain;
                Db::query('DELETE FROM fixed_cost_places WHERE partner_id = ? AND match_key IN (?, ?)', [$pid, $key, $plain]); // 코드 없이 이름으로 이어 둔 것도 함께 바꿈
                if ($center !== null) {
                    Db::query('INSERT INTO fixed_cost_places (partner_id, match_key, code, name, center_id, updated_by) VALUES (?, ?, ?, ?, ?, ?)', [$pid, $key, $code ?: null, $name, $center, Auth::id()]);
                }
            }
        });
        Audit::log('settlement', 'fixed_cost_places', $pid, 'save', ['items' => $items]);
        return $this->show($req);
    }

    private static function guard(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        try { // 업로드 뒤 setup.php(175) 전
            Db::value('SELECT 1 FROM fixed_cost_places LIMIT 1');
        } catch (\PDOException $e) {
            throw $e->getCode() === '42S02' ? new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.') : $e;
        }
    }
}
