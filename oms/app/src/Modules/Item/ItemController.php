<?php
declare(strict_types=1);

namespace App\Modules\Item;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Base\ChoiceController;
use App\Modules\Base\CompanyController;

/** 품목 관리. 세변합과 CBM 은 저장하지 않고 크기로 계산 */
class ItemController
{
    private const PAGE = 100;
    private const COLS = 'i.*, c.name AS company_name, ROUND(i.width + i.depth + i.height, 1) AS girth, ROUND(i.width * i.depth * i.height / 1000000, 3) AS cbm';

    public function index(Request $req): array
    {
        $where = ['1 = 1'];
        $args = [];
        $company = Auth::companyScope() ?? (int)$req->query('company_id', 0);
        if ($company || Auth::companyScope() !== null) {
            $where[] = 'i.company_id = ?';
            $args[] = $company;
        }
        foreach (['brand', 'grade', 'category'] as $k) {
            if ($v = $req->query($k)) {
                $where[] = "i.$k = ?";
                $args[] = $v;
            }
        }
        foreach (['is_package', 'active'] as $k) {
            if (($v = $req->query($k)) !== null) {
                $where[] = "i.$k = ?";
                $args[] = (int)$v;
            }
        }
        if ($q = trim((string)$req->query('q', ''))) {
            $where[] = '(i.name LIKE ? OR i.code LIKE ? OR i.barcode = ?)';
            $like = '%' . addcslashes($q, '%_\\') . '%';
            array_push($args, $like, $like, $q);
        }
        $w = implode(' AND ', $where);
        $all = $req->query('all') ? 5000 : self::PAGE; // 엑셀 받기는 5,000줄까지
        $page = max(1, (int)$req->query('page', 1));
        $rows = Db::all('SELECT ' . self::COLS . ", (SELECT COUNT(*) FROM uploads f WHERE f.owner = 'item' AND f.owner_id = i.id) AS file_count
            FROM items i JOIN companies c ON c.id = i.company_id WHERE $w ORDER BY c.name, i.name, i.id LIMIT $all OFFSET " . ($page - 1) * $all, $args);
        return ['rows' => $rows, 'total' => (int)Db::value("SELECT COUNT(*) FROM items i WHERE $w", $args), 'page' => $page, 'size' => $all];
    }

    /** 영문·숫자 10자리. 헷갈리는 0·O·1·I 는 뺌 */
    public function newCode(): array
    {
        $chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        do {
            $code = '';
            for ($i = 0; $i < 10; $i++) {
                $code .= $chars[random_int(0, strlen($chars) - 1)];
            }
        } while (Db::value('SELECT id FROM items WHERE code = ? LIMIT 1', [$code]));
        return ['code' => $code];
    }

    public function store(Request $req): array
    {
        $data = self::read($req->input(), null);
        if (Db::value('SELECT id FROM items WHERE company_id = ? AND code = ?', [$data['company_id'], $data['code']])) {
            throw HttpException::validation(['code' => '이 고객사에 이미 있는 품목코드입니다.']);
        }
        $id = Db::insert('items', $data);
        Audit::log('item', 'item', $id, 'create', $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $old = self::find($req->id());
        $data = self::read(['company_id' => $old['company_id']] + $req->input(), $old);
        if (Db::value('SELECT id FROM items WHERE company_id = ? AND code = ? AND id <> ?', [$data['company_id'], $data['code'], $old['id']])) {
            throw HttpException::validation(['code' => '이 고객사에 이미 있는 품목코드입니다.']);
        }
        Db::update('items', $data + ['updated_at' => date('Y-m-d H:i:s')], (int)$old['id']);
        Audit::log('item', 'item', (int)$old['id'], 'update', Audit::diff($old, $data));
        return ['id' => (int)$old['id']];
    }

    /**
     * 엑셀 일괄 등록. 같은 품목코드가 있으면 최신 내용으로 바꿈 (파일에 없는 칸은 그대로 둠).
     * 한 줄이라도 틀리면 아무것도 저장하지 않고 틀린 줄을 모두 알려 줌
     */
    public function bulk(Request $req): array
    {
        $company = Input::int($req->input(), 'company_id');
        $rows = $req->get('rows');
        if (!CompanyController::exists($company, 'customer')) {
            throw HttpException::validation(['company_id' => '고객사를 고르세요.']);
        }
        if (!is_array($rows) || !$rows || count($rows) > 5000) {
            throw HttpException::validation(['rows' => '한 번에 1줄부터 5,000줄까지 올릴 수 있습니다.']);
        }
        $errors = [];
        $seen = [];
        $result = Db::transaction(function () use ($rows, $company, &$errors, &$seen) {
            $have = [];
            foreach (Db::all('SELECT * FROM items WHERE company_id = ? FOR UPDATE', [$company]) as $r) {
                $have[mb_strtolower($r['code'])] = $r;
            }
            $new = $changed = 0;
            foreach ($rows as $r) {
                $r = is_array($r) ? $r : [];
                $line = (int)($r['line'] ?? 0);
                $key = mb_strtolower(trim((string)($r['code'] ?? '')));
                $old = $have[$key] ?? null;
                try {
                    if ($key !== '' && isset($seen[$key])) {
                        throw HttpException::validation(['code' => "품목코드가 {$seen[$key]}번째 줄과 같습니다."]);
                    }
                    $seen[$key] = $line;
                    $data = self::read(['company_id' => $company] + $r + ($old ?? []), $old);
                } catch (HttpException $e) {
                    $errors[] = ['line' => $line, 'message' => implode(' ', $e->fields) ?: $e->getMessage()];
                    continue;
                }
                if ($errors) {
                    continue; // 나머지 줄은 확인만
                }
                if (!$old) {
                    Db::insert('items', $data);
                    $new++;
                } elseif (Audit::diff($old, $data)) {
                    Db::update('items', $data + ['updated_at' => date('Y-m-d H:i:s')], (int)$old['id']);
                    $changed++;
                }
            }
            if ($errors) {
                throw new HttpException(422, count($errors) . '줄을 고쳐야 합니다. 아직 저장하지 않았습니다.', ['rows' => array_slice($errors, 0, 200)]);
            }
            return ['new' => $new, 'changed' => $changed, 'same' => count($rows) - $new - $changed];
        });
        Audit::log('item', 'item', null, 'bulk', ['company_id' => $company] + $result);
        return $result;
    }

    public static function find(int $id): array
    {
        $scope = Auth::companyScope();
        return Db::one('SELECT * FROM items WHERE id = ?' . ($scope !== null ? ' AND company_id = ' . $scope : ''), [$id]) ?? throw new HttpException(404, '없는 품목입니다.');
    }

    private static function read(array $in, ?array $old): array
    {
        $data = ['company_id' => Input::int($in, 'company_id'), 'code' => Input::str($in, 'code', 50), 'name' => Input::str($in, 'name', 200),
            'brand' => Input::str($in, 'brand', 100), 'category' => Input::str($in, 'category', 50), 'grade' => Input::str($in, 'grade', 50),
            'barcode' => Input::str($in, 'barcode', 50), 'serial' => Input::str($in, 'serial', 50), 'is_package' => Input::bool($in, 'is_package'),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1];
        $err = [];
        if (!$old && !CompanyController::exists($data['company_id'], 'customer')) {
            $err['company_id'] = '고객사를 고르세요.';
        }
        foreach (['code' => '품목코드', 'name' => '품목명'] as $k => $label) {
            if ($data[$k] === null) {
                $err[$k] = "{$label}를 적어 주세요.";
            }
        }
        if (isset($err['name'])) {
            $err['name'] = '품목명을 적어 주세요.';
        }
        foreach (['box_qty' => '박스 입수', 'inner_qty' => '내품 수량', 'pallet_qty' => '파레트 입수'] as $k => $label) {
            $v = self::number($in[$k] ?? null);
            if ($v === false || ($v !== null && ($v < 1 || $v > 1000000 || floor($v) != $v))) {
                $err[$k] = "{$label}는 1 이상의 정수로 적어 주세요.";
            }
            $data[$k] = $v === null || $v === false ? null : (int)$v;
        }
        foreach (['width' => '가로', 'depth' => '세로', 'height' => '높이', 'weight' => '무게'] as $k => $label) {
            $v = self::number($in[$k] ?? null);
            if ($v === false || ($v !== null && ($v <= 0 || $v > 99999))) {
                $err[$k] = "$label 값이 숫자가 아니거나 너무 큽니다.";
            }
            $data[$k] = $v === null || $v === false ? null : round($v, 1);
        }
        foreach (['category' => '카테고리', 'grade' => '정산 등급'] as $k => $label) {
            if (!ChoiceController::check($k, $data[$k], $old[$k] ?? null)) {
                $err[$k] = "$label '{$data[$k]}' 는 목록에 없습니다. [항목 관리]에서 먼저 만드세요.";
            }
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        return $data;
    }

    /** 빈칸 null, 숫자가 아니면 false */
    private static function number($v): float|false|null
    {
        $v = str_replace([',', ' '], '', trim((string)$v));
        return $v === '' ? null : (is_numeric($v) ? (float)$v : false);
    }
}
