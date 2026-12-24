<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Region;
use App\Core\Request;
use App\Core\Response;

/** 운송 단가표 (주소 기반: 시도 / 시군구 / 읍면동) */
class RateController
{
    private const CSV_HEAD = ['구분(매출/매입)', '고객사', '수송사', '출발 시도', '출발 시군구', '출발 읍면동', '도착 시도', '도착 시군구', '도착 읍면동', '톤수', '금액', '적용 시작(YYYY-MM-DD)', '적용 종료', '메모'];

    public function index(Request $req): array
    {
        $where = "r.rate_type <> 'target'"; // 목표단가는 수송 단가 묶음에서만
        if (!Auth::can('transport.amount.purchase')) {
            $where .= " AND r.rate_type = 'sale'";
        }
        $p = [];
        // 외부 계정은 자기 회사 단가만 (다른 고객사·협력사 단가가 보이지 않게)
        if ($scope = Auth::scope()) {
            $where .= " AND r.{$scope[0]}_id = ?";
            $p[] = $scope[1];
        }
        foreach (['rate_type', 'customer_id', 'carrier_id', 'dest_sido', 'vehicle_type'] as $f) {
            if (($v = $req->query($f)) !== null) {
                if (in_array($f, ['customer_id', 'carrier_id'], true) && $v === 'common') {
                    $where .= " AND r.$f IS NULL";
                    continue;
                }
                $where .= " AND r.$f = ?";
                $p[] = $v;
            }
        }
        if ($q = $req->query('q')) {
            $where .= " AND CONCAT_WS(' ', r.origin_sido, r.origin_sigungu, r.origin_dong, r.dest_sido, r.dest_sigungu, r.dest_dong, r.memo) LIKE ?";
            $p[] = "%$q%";
        }
        if (!$req->query('all')) {
            $where .= ' AND r.active = 1 AND (r.valid_to IS NULL OR r.valid_to >= CURDATE())';
        }
        $rows = Db::all(
            "SELECT r.*, c.name AS customer_name, ca.name AS carrier_name FROM transport_rates r
             LEFT JOIN customers c ON c.id = r.customer_id LEFT JOIN carriers ca ON ca.id = r.carrier_id
             WHERE $where ORDER BY r.rate_type, c.name IS NULL, c.name, ca.name, r.dest_sido, r.dest_sigungu, r.dest_dong, r.vehicle_type LIMIT 2000",
            $p
        );
        if ($scope) { // 약칭은 내부에서만
            foreach ($rows as &$r) {
                $r['customer_name'] = PartnerController::official('customer', $r['customer_id'], $r['customer_name']);
                $r['carrier_name'] = PartnerController::official('carrier', $r['carrier_id'], $r['carrier_name']);
            }
            unset($r);
        }
        return ['items' => $rows];
    }

    public function store(Request $req): array
    {
        $data = $this->validate($req->input());
        $data['created_by'] = Auth::id();
        $id = Db::insert('transport_rates', $data);
        Audit::log('transport', 'rate', $id, 'create', $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM transport_rates WHERE id = ?', [$id]) ?? throw new HttpException(404, '단가가 없습니다.');
        $data = $this->validate($req->input());
        $data['updated_at'] = date('Y-m-d H:i:s');
        Db::update('transport_rates', $data, $id);
        Audit::log('transport', 'rate', $id, 'update', Audit::diff($before, $data));
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        $id = $req->id();
        $r = Db::one('SELECT * FROM transport_rates WHERE id = ?', [$id]) ?? throw new HttpException(404, '단가가 없습니다.');
        // 배차에 쓰인 단가는 지우지 않고 사용 중지
        if (Db::value('SELECT id FROM dispatches WHERE sale_rate_id = ? OR purchase_rate_id = ? LIMIT 1', [$id, $id])) {
            Db::query('UPDATE transport_rates SET active = 0, updated_at = NOW() WHERE id = ?', [$id]);
            Audit::log('transport', 'rate', $id, 'deactivate', null);
            return ['ok' => true, 'deactivated' => true];
        }
        Db::query('DELETE FROM transport_rates WHERE id = ?', [$id]);
        Audit::log('transport', 'rate', $id, 'delete', $r);
        return ['ok' => true];
    }

    /** 배차 화면: 조건에 맞는 매출·매입 단가 */
    public function match(Request $req): array
    {
        $q = $_GET;
        foreach (['origin', 'dest'] as $side) {
            if (empty($q[$side . '_sido']) && !empty($q[$side . '_address'])) {
                [$q[$side . '_sido'], $q[$side . '_sigungu'], $q[$side . '_dong']] = Region::parse($q[$side . '_address']);
            } elseif (!empty($q[$side . '_sido'])) {
                // "전남광주통합특별시"·"경기도"처럼 길게 온 시도는 단가표 이름으로 (화면 표시도 같게)
                $q[$side . '_sido'] = Region::sido((string)$q[$side . '_sido'], (string)($q[$side . '_sigungu'] ?? '')) ?? $q[$side . '_sido'];
            }
        }
        // 외부 계정은 자기 회사 단가만 (다른 거래처 번호를 넣어도 바꿔치기)
        if ($scope = Auth::scope()) {
            $q[$scope[0] . '_id'] = $scope[1];
        }
        $q['date'] = isset($q['date']) ? substr((string)$q['date'], 0, 10) : null;
        $out = [
            'origin' => Region::label($q['origin_sido'] ?? null, $q['origin_sigungu'] ?? null, $q['origin_dong'] ?? null),
            'dest' => Region::label($q['dest_sido'] ?? null, $q['dest_sigungu'] ?? null, $q['dest_dong'] ?? null),
            'sale' => Auth::can('transport.amount.sale') ? RateService::match(['type' => 'sale'] + $q) : null,
            'purchase' => Auth::can('transport.amount.purchase') ? RateService::match(['type' => 'purchase'] + $q) : null,
            // 목표단가: 고객사와 상관없이 구간·톤수로 (내부 직원·매출 권한만)
            'target' => RateSetController::canTarget() ? RateService::target($q) : null,
        ];
        // 수송협력사 단가는 다른 업체 금액이므로 내부 직원만
        if ($out['purchase'] && !Auth::isInternal()) {
            $out['purchase']['subs'] = [];
        }
        return $out;
    }

    /** 배차 화면: 구간에 맞는 협력사별 단가. 다른 협력사 단가가 보이므로 내부 직원만 */
    public function byCarrier(Request $req): array
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        $q = $_GET;
        $q['date'] = isset($q['date']) ? substr((string)$q['date'], 0, 10) : null;
        return ['items' => RateService::byCarrier($q)];
    }

    public function parseAddress(Request $req): array
    {
        [$s, $g, $d] = Region::parse((string)$req->query('address', ''));
        return ['sido' => $s, 'sigungu' => $g, 'dong' => $d];
    }

    public function template(Request $req): void
    {
        Response::csv('운송단가_양식.csv', self::CSV_HEAD, [
            ['매출', '다온코스메틱', '', '경기', '이천시', '', '부산', '사상구', '', '11톤', '520000', date('Y-m-01'), '', '예시: 이천→부산 사상'],
            ['매출', '', '', '', '', '', '경기', '용인시 처인구', '백암면', '5톤', '180000', date('Y-m-01'), '', '예시: 고객사 비우면 공통 단가'],
            ['매입', '', '대한익스프레스', '경기', '', '', '서울', '강서구', '', '11톤', '250000', date('Y-m-01'), '', '예시: 수송사 지급 단가'],
        ]);
    }

    /** 엑셀(CSV) 일괄 등록. 양식은 template 참고 */
    public function import(Request $req): array
    {
        $f = $req->files('file')[0] ?? null;
        if (!$f || $f['error'] !== UPLOAD_ERR_OK) {
            throw HttpException::validation(['file' => 'CSV 파일을 선택하세요.']);
        }
        $raw = (string)file_get_contents($f['tmp_name']);
        $raw = preg_replace('/^\xEF\xBB\xBF/', '', $raw);
        if (!mb_check_encoding($raw, 'UTF-8')) {
            $raw = (string)mb_convert_encoding($raw, 'UTF-8', 'CP949'); // 엑셀 기본 저장(한글 윈도우)
        }
        $lines = array_map('str_getcsv', preg_split('/\r\n|\n|\r/', trim($raw)));
        array_shift($lines);
        $customers = array_column(Db::all('SELECT id, name FROM customers'), 'id', 'name');
        $carriers = array_column(Db::all('SELECT id, name FROM carriers'), 'id', 'name');
        $rows = [];
        $errors = [];
        foreach ($lines as $i => $c) {
            $n = $i + 2;
            if (count(array_filter($c, fn($v) => trim((string)$v) !== '')) === 0) {
                continue;
            }
            $c = array_pad(array_map(fn($v) => trim((string)$v), $c), 14, '');
            try {
                if ($c[1] !== '' && !isset($customers[$c[1]])) {
                    throw new \RuntimeException("고객사 '{$c[1]}' 없음");
                }
                if ($c[2] !== '' && !isset($carriers[$c[2]])) {
                    throw new \RuntimeException("수송사 '{$c[2]}' 없음");
                }
                $rows[] = $this->validate([
                    'rate_type' => str_contains($c[0], '매입') ? 'purchase' : 'sale',
                    'customer_id' => $customers[$c[1]] ?? null, 'carrier_id' => $carriers[$c[2]] ?? null,
                    'origin_sido' => $c[3], 'origin_sigungu' => $c[4], 'origin_dong' => $c[5],
                    'dest_sido' => $c[6], 'dest_sigungu' => $c[7], 'dest_dong' => $c[8],
                    'vehicle_type' => $c[9], 'amount' => $c[10], 'valid_from' => $c[11] ?: date('Y-m-d'), 'valid_to' => $c[12], 'memo' => $c[13],
                ]);
            } catch (HttpException $e) {
                $errors[] = "{$n}행: " . implode(', ', $e->fields ?: [$e->getMessage()]);
            } catch (\RuntimeException $e) {
                $errors[] = "{$n}행: " . $e->getMessage();
            }
        }
        if ($errors) {
            throw new HttpException(422, '확인이 필요한 행이 있어 아무것도 등록하지 않았습니다.', ['file' => implode(' / ', array_slice($errors, 0, 10)) . (count($errors) > 10 ? ' 외 ' . (count($errors) - 10) . '건' : '')]);
        }
        Db::transaction(function () use ($rows) {
            foreach ($rows as $r) {
                Db::insert('transport_rates', $r + ['created_by' => Auth::id()]);
                // 처음 보는 톤수는 기준정보에도 넣어 배차에서 고를 수 있게
                if ($r['vehicle_type']) {
                    Db::query("INSERT IGNORE INTO transport_options (kind, name, sort) VALUES ('ton', ?, 200)", [$r['vehicle_type']]);
                }
            }
        });
        Audit::log('transport', 'rate', null, 'import', ['count' => count($rows)]);
        return ['count' => count($rows)];
    }

    private function validate(array $in): array
    {
        $type = ($in['rate_type'] ?? '') === 'purchase' ? 'purchase' : 'sale';
        $data = [
            'rate_type' => $type,
            'customer_id' => $type === 'sale' ? Input::int($in, 'customer_id') : null,
            'carrier_id' => $type === 'purchase' ? Input::int($in, 'carrier_id') : null,
            'origin_sido' => Region::sido(Input::str($in, 'origin_sido', 20)) ?? null,
            'origin_sigungu' => Input::str($in, 'origin_sigungu', 40),
            'origin_dong' => Input::str($in, 'origin_dong', 40),
            'dest_sido' => Region::sido(Input::str($in, 'dest_sido', 20)),
            'dest_sigungu' => Input::str($in, 'dest_sigungu', 40),
            'dest_dong' => Input::str($in, 'dest_dong', 40),
            'vehicle_type' => Input::str($in, 'vehicle_type', 30),
            'amount' => Input::int($in, 'amount'),
            'valid_from' => Input::str($in, 'valid_from', 10) ?? date('Y-m-d'),
            'valid_to' => Input::str($in, 'valid_to', 10),
            'memo' => Input::str($in, 'memo'),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        $errors = [];
        if (Input::str($in, 'origin_sido') && !$data['origin_sido']) {
            $errors['origin_sido'] = '출발 시도를 확인하세요 (예: 서울, 경기).';
        }
        if (!$data['dest_sido']) {
            $errors['dest_sido'] = '도착 시도를 입력하세요 (예: 서울, 경기).';
        }
        if (($data['origin_dong'] && !$data['origin_sigungu'] && $data['origin_sido'] !== '세종') || ($data['dest_dong'] && !$data['dest_sigungu'] && $data['dest_sido'] !== '세종')) {
            $errors['dest_dong'] = '읍면동을 쓰려면 시군구도 입력하세요.';
        }
        if ($data['amount'] === null || $data['amount'] < 0) {
            $errors['amount'] = '금액을 입력하세요.';
        }
        foreach (['valid_from', 'valid_to'] as $k) {
            if ($data[$k] && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $data[$k])) {
                $errors[$k] = '날짜는 YYYY-MM-DD 형식입니다.';
            }
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
        return $data;
    }
}
