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
    /** 센터 운영사로 고를 수 있는 거래처 (12-26 사용자: 고객사·운영사·협력사 모두) */
    private const OPERATOR_SQL = '(is_customer = 1 OR is_operator = 1 OR is_carrier = 1)';

    public function index(Request $req): array
    {
        $photos = CenterPhotos::counts();
        return ['items' => array_map(fn($c) => $c + ($photos[(int)$c['id']] ?? ['photos' => 0, 'files' => 0]), Db::all(
            'SELECT ce.*, COALESCE(op.short_name, op.name) AS operator_name FROM centers ce LEFT JOIN partners op ON op.id = ce.operator_id
             ORDER BY ce.active DESC, ce.name'
        ))];
    }

    public function store(Request $req): array
    {
        $data = $this->validate($req->input());
        $id = Db::insert('centers', $data);
        Audit::log('core', 'center', $id, 'create', $data);
        return ['id' => $id];
    }

    /** 엑셀 일괄 등록은 한 번에 이만큼까지 */
    private const IMPORT_MAX = 50; // 줄마다 지도 검색을 해서 한 번에 많이 보내면 서버 시간 제한에 걸림. 화면이 50줄씩 나눠 보냄

    /**
     * 엑셀 일괄 등록 (12-21 사용자 요청). rows: [{name, operator, address, address_detail, contact_name, contact_phone, memo}]
     * 한 줄 등록과 같은 검사(운영사·주소·읍면동 필수, 같은 이름·같은 주소 막기)를 줄마다 하고 실패한 줄은 이유를 돌려줌.
     * commit 이 false 면 확인만 하고 되돌림(파일 안에서 겹치는 줄도 잡기 위해 실제로 넣어 본 뒤 취소)
     */
    public function import(Request $req): array
    {
        $in = $req->input();
        $rows = is_array($in['rows'] ?? null) ? array_values($in['rows']) : [];
        if (!$rows) {
            throw HttpException::validation(['rows' => '등록할 줄이 없습니다.'], '등록할 줄이 없습니다.');
        }
        if (count($rows) > self::IMPORT_MAX) {
            throw HttpException::validation(['rows' => '한 번에 ' . self::IMPORT_MAX . '줄까지 올릴 수 있습니다.'], '한 번에 ' . self::IMPORT_MAX . '줄까지 올릴 수 있습니다.');
        }
        $commit = !empty($in['commit']);
        @set_time_limit(120);
        // 운영사 이름(약칭 또는 상호명, 띄어쓰기 무시) → 번호
        $key = fn($v) => mb_strtolower(preg_replace('/\s+/u', '', (string)$v));
        $ops = [];
        // 상호명이 같은 거래처가 여럿일 수 있음(약칭만 다르게 복사, 12-23): 약칭 먼저, 상호명은 한 곳일 때만. 여러 곳이면 $many 에 그 약칭들
        $index = function (array $list, array &$many) use ($key): array {
            $short = $full = [];
            foreach ($list as $o) {
                if ((string)$o['short_name'] !== '') {
                    $short[$key($o['short_name'])] ??= $o;
                }
                $full[$key($o['name'])][] = $o;
            }
            foreach ($full as $k => $same) {
                if (isset($short[$k])) {
                    continue;
                }
                if (count($same) > 1) {
                    $many[$k] ??= implode(', ', array_map(fn($o) => $o['short_name'] ?: $o['name'], $same));
                } else {
                    $short[$k] = $same[0];
                }
            }
            return $short;
        };
        $many = [];
        // 운영사 = 고객사·운영사·협력사 거래처 모두 (12-26 사용자, 운영사 구분이 없어도 됨)
        $ops = array_map(fn($o) => (int)$o['id'], $index(Db::all('SELECT id, name, short_name FROM partners WHERE ' . self::OPERATOR_SQL . ' ORDER BY id'), $many));
        $out = [];
        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            foreach ($rows as $i => $r) {
                $r = is_array($r) ? $r : [];
                $res = ['row' => (int)($r['row'] ?? $i + 1), 'name' => trim((string)($r['name'] ?? ''))];
                try {
                    $opName = trim((string)($r['operator'] ?? ''));
                    if ($opName === '') {
                        throw HttpException::validation(['operator_id' => '운영사가 비어 있습니다.']);
                    }
                    if (!isset($ops[$key($opName)]) && isset($many[$key($opName)])) {
                        throw HttpException::validation(['operator_id' => "상호명이 \"$opName\"인 거래처가 여러 곳입니다. 약칭으로 골라 주세요: {$many[$key($opName)]}"]);
                    }
                    if (!isset($ops[$key($opName)])) {
                        throw HttpException::validation(['operator_id' => "운영사 \"$opName\"가 거래처 관리에 고객사·운영사·협력사로 등록되어 있지 않습니다."]);
                    }
                    $data = $this->validate([
                        'name' => $r['name'] ?? null, 'operator_id' => $ops[$key($opName)],
                        'address' => $r['address'] ?? null, 'address_detail' => $r['address_detail'] ?? null,
                        'contact_name' => $r['contact_name'] ?? null, 'contact_phone' => $r['contact_phone'] ?? null,
                        'memo' => $r['memo'] ?? null, 'active' => 1, // 엑셀로 올린 센터는 모두 사용
                        // 확인 단계에서 찾은 주소구분을 등록 때 다시 받아 지도 검색을 한 번만 함
                        'sido' => $r['sido'] ?? null, 'sigungu' => $r['sigungu'] ?? null, 'dong' => $r['dong'] ?? null,
                        'address_alt' => $r['address_alt'] ?? null,
                    ]);
                    $id = Db::insert('centers', $data);
                    if ($commit) {
                        Audit::log('core', 'center', $id, 'create', $data + ['via' => 'excel']);
                    }
                    $res += ['ok' => true, 'sido' => $data['sido'], 'sigungu' => $data['sigungu'], 'dong' => $data['dong'], 'address_alt' => $data['address_alt']];
                } catch (HttpException $e) {
                    $res += ['ok' => false, 'error' => $e->fields ? implode(' ', array_values($e->fields)) : $e->getMessage()];
                }
                $out[] = $res;
            }
            $commit ? $pdo->commit() : $pdo->rollBack();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
        $ok = count(array_filter($out, fn($x) => $x['ok']));
        return ['committed' => $commit, 'ok' => $ok, 'failed' => count($out) - $ok, 'rows' => $out];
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

    /** 센터 사진·파일 (12-31 사용자) */
    public function photos(Request $req): array
    {
        return CenterPhotos::list((int)CenterPhotos::center($req->id())['id']);
    }

    public function addPhoto(Request $req): array
    {
        $id = (int)CenterPhotos::center($req->id())['id'];
        CenterPhotos::upload($id, $req->files('files') ?: throw HttpException::validation(['files' => '올릴 사진이나 파일을 골라 주세요.']), $req->get('thumb'), (bool)$req->get('doc'));
        return CenterPhotos::list($id);
    }

    public function photoZip(Request $req): void
    {
        $c = CenterPhotos::center($req->id());
        $ids = (string)$req->query('ids', '');
        CenterPhotos::sendZip((int)$c['id'], $c['name'], $ids === '' ? null : array_map('intval', explode(',', $ids)));
    }

    public function photo(Request $req): void
    {
        CenterPhotos::send(CenterPhotos::one($req->id()));
    }

    public function deletePhoto(Request $req): array
    {
        return CenterPhotos::list(CenterPhotos::delete($req->id()));
    }

    /**
     * 센터명을 적어 찾는 목록 (정산·계약의 보관 센터). 같은 센터명이 여럿이면 이름이 "센터명 (운영사)"
     * @param bool $all 사용하지 않는 센터까지 (저장된 이름 확인용)
     * @return array<array{name:string,operator:?string,address:?string,address_detail:?string,address_alt:?string}>
     */
    public static function options(bool $all = false): array
    {
        $rows = Db::all('SELECT ce.name, COALESCE(op.short_name, op.name) AS operator, ce.address, ce.address_detail, ce.address_alt FROM centers ce LEFT JOIN partners op ON op.id = ce.operator_id ' . ($all ? '' : 'WHERE ce.active = 1 ') . 'ORDER BY ce.name, ce.id');
        $same = array_count_values(array_column($rows, 'name'));
        $out = [];
        foreach ($rows as $r) {
            $r['name'] = $same[$r['name']] > 1 && $r['operator'] ? "{$r['name']} ({$r['operator']})" : (string)$r['name'];
            $out[$r['name']] ??= $r;
        }
        return array_values($out);
    }

    /** @return string[] options() 의 이름만 */
    public static function labels(bool $all = false): array
    {
        return array_column(self::options($all), 'name');
    }

    /**
     * 배차에 적힌 센터명 → 센터 id. 같은 센터명이 운영사별로 여럿이면 화면에 "센터명 (운영사)"로 나가므로 그 꼴도 찾음
     */
    public static function idByName(string $name): ?int
    {
        $name = trim($name);
        if ($name === '') {
            return null;
        }
        if (preg_match('/^(.+?)\s*\(([^()]+)\)$/u', $name, $m)) {
            $id = Db::value(
                'SELECT c.id FROM centers c JOIN partners o ON o.id = c.operator_id WHERE c.name = ? AND (o.short_name = ? OR o.name = ?) ORDER BY c.active DESC, o.short_name <=> ? DESC LIMIT 1',
                [trim($m[1]), trim($m[2]), trim($m[2]), trim($m[2])]
            );
            if ($id) {
                return (int)$id;
            }
        }
        $id = Db::value('SELECT id FROM centers WHERE name = ? ORDER BY active DESC, id LIMIT 1', [$name]);
        return $id ? (int)$id : null;
    }

    /** 다른 표기(도로명↔지번)가 빈 센터를 한 번에 채움 (40곳씩). 남은 수를 돌려줌 */
    public function fillAlt(Request $req): array
    {
        set_time_limit(120);
        // redo: 다른 표기가 저장 주소와 같은 종류(도로명끼리·지번끼리)로 잘못 들어간 곳도 다시 (12-21 정리)
        if (!empty($req->input()['redo'])) {
            foreach (Db::all("SELECT id, address, address_alt FROM centers WHERE address_alt IS NOT NULL AND address_alt <> ''") as $r) {
                if (\App\Modules\Transport\RouteController::isRoad($r['address']) === \App\Modules\Transport\RouteController::isRoad($r['address_alt'])) {
                    Db::query('UPDATE centers SET address_alt = NULL WHERE id = ?', [$r['id']]);
                }
            }
        }
        $rows = Db::all("SELECT id, address FROM centers WHERE address IS NOT NULL AND address <> '' AND address_alt IS NULL ORDER BY id LIMIT 40");
        $filled = 0;
        foreach ($rows as $r) {
            $alt = \App\Modules\Transport\RouteController::altAddress((string)$r['address']);
            // 못 찾으면 빈 글자로 표시해 다음에 다시 묻지 않음
            Db::query('UPDATE centers SET address_alt = ? WHERE id = ?', [$alt ?? '', $r['id']]);
            $filled += $alt ? 1 : 0;
        }
        return ['checked' => count($rows), 'filled' => $filled, 'left' => (int)Db::value("SELECT COUNT(*) FROM centers WHERE address IS NOT NULL AND address <> '' AND address_alt IS NULL")];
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
        // 도로명↔지번 다른 표기 (주소 검색 창에서 온 값 → 없으면 지도 검색). 조회·중복 검사에 씀
        $data['address_alt'] = $data['address'] ? (Input::str($in, 'address_alt', 255) ?? \App\Modules\Transport\RouteController::altAddress((string)$data['address'])) : null;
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
        // 센터명이 같아도 운영사가 다르면 다른 센터 (12-21 사용자 요청)
        if (Db::value('SELECT id FROM centers WHERE name = ? AND operator_id <=> ? AND id <> ?', [$data['name'], $data['operator_id'], $id])) {
            throw HttpException::validation(['name' => '같은 운영사에 같은 이름의 센터가 있습니다.']);
        }
        self::assertNewAddress($data, $id);
        // 운영사 = 구분이 운영사인 거래처. 외부 고객사 계정의 센터 범위용으로 연결된 고객사 번호도 맞춰 둠
        $data['customer_id'] = null;
        if ($data['operator_id']) {
            $op = Db::one('SELECT id, customer_id FROM partners WHERE id = ? AND ' . self::OPERATOR_SQL, [$data['operator_id']]);
            if (!$op) {
                throw HttpException::validation(['operator_id' => '고객사·운영사·협력사로 등록된 거래처를 고르세요.']);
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
        // 도로명·지번 어느 표기끼리도 같은 주소로 봄
        $keys = array_filter([$key, \App\Core\Region::addressKey($data['address_alt'] ?? '')]);
        $hit = fn(array $r) => (bool)array_intersect($keys, array_filter([\App\Core\Region::addressKey($r['address']), \App\Core\Region::addressKey($r['address_alt'] ?? '')]));
        $detail = preg_replace('/\s+/u', '', (string)($data['address_detail'] ?? ''));
        // 이미 등록된 센터를 주소 그대로 고쳐 저장할 때는 막지 않음 (예전에 같은 주소로 들어간 센터 수정용)
        if ($id > 0) {
            $old = Db::one('SELECT address, address_detail FROM centers WHERE id = ?', [$id]);
            if ($old && \App\Core\Region::addressKey((string)$old['address']) === $key
                && preg_replace('/\s+/u', '', (string)$old['address_detail']) === $detail) {
                return;
            }
        }
        $rows = Db::all("SELECT id, name, address, address_alt, address_detail FROM centers WHERE id <> ? AND address IS NOT NULL AND address <> ''", [$id]);
        $same = array_filter($rows, fn($r) => $hit($r)
            && preg_replace('/\s+/u', '', (string)$r['address_detail']) === $detail);
        if ($same) {
            $names = implode(', ', array_column($same, 'name'));
            throw HttpException::validation([
                $detail === '' ? 'address' : 'address_detail' => "같은 주소에 이미 등록된 센터가 있습니다: $names. 같은 건물의 다른 센터면 상세 주소(동·층)를 다르게 적어 주세요.",
            ]);
        }
    }
}
