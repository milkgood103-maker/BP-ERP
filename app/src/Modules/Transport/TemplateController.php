<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/**
 * 자주쓰는 배차 (12-22 사용자): 배차 등록 창에서 저장하고 불러옴. 전 직원 공유.
 * 운임·날짜·기사·차량·상태는 담지 않음(불러올 때 단가표에서 다시 채움)
 */
class TemplateController
{
    /** 담지 않는 값 */
    private const DROP = ['load_at', 'unload_at', 'eta_at', 'arrived_at', 'status', 'plate_no', 'driver_name', 'driver_phone', 'vehicle_id',
        'sale_amount', 'purchase_amount', 'target_amount', 'haul_amount', 'sale_rate_id', 'purchase_rate_id', 'load_now', 'unload_now',
        'fault_reason', 'fault_note', 'charges', 'split_basis', 'center_contacts', 'vehicle_note', 'duration_min', 'eta_h', 'eta_m', 'unload_date', 'unload_time', 'load_date', 'load_time',
        'extras', 'extra_sale', 'extra_purchase', 'id', 'dispatch_no', 'assigned_at', 'carrier_note', 'entry_at', 'carrier_submitted_at', 'submission_checked_at', 'submission_checked_by',
        'created_by', 'created_at', 'updated_by', 'updated_at'];

    public function index(Request $req): array
    {
        $this->internal();
        $rows = Db::all('SELECT t.id, t.name, t.customer_id, c.name AS customer_name, t.data, t.use_count
                         FROM dispatch_templates t LEFT JOIN customers c ON c.id = t.customer_id ORDER BY t.use_count DESC, t.name');
        foreach ($rows as &$r) {
            $r['data'] = json_decode((string)$r['data'], true) ?: [];
            // 매출 권한이 없으면 배차 창처럼 청구처 정보는 빼고 보냄
            if (!Auth::can('transport.amount.sale')) {
                unset($r['data']['billing_account_id'], $r['data']['bill_partner_id'], $r['data']['billing_type']);
            }
            $r['id'] = (int)$r['id'];
            $r['use_count'] = (int)$r['use_count'];
        }
        unset($r);
        return ['items' => $rows];
    }

    public function store(Request $req): array
    {
        $this->internal();
        $in = $req->input();
        [$name, $data] = $this->validate($in);
        $id = Db::insert('dispatch_templates', ['name' => $name, 'customer_id' => (int)($data['customer_id'] ?? 0) ?: null,
            'data' => json_encode($data, JSON_UNESCAPED_UNICODE), 'created_by' => Auth::id()]);
        Audit::log('transport', 'dispatch_template', $id, 'create', ['name' => $name]);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $this->internal();
        $id = $req->id();
        $this->find($id);
        $in = $req->input();
        $set = ['updated_at' => date('Y-m-d H:i:s')];
        if (array_key_exists('data', $in)) {
            [$name, $data] = $this->validate($in);
            $set += ['name' => $name, 'customer_id' => (int)($data['customer_id'] ?? 0) ?: null, 'data' => json_encode($data, JSON_UNESCAPED_UNICODE)];
        } else {
            $name = Input::str($in, 'name', 100);
            if (!$name) {
                throw HttpException::validation(['name' => '이름을 적어 주세요.']);
            }
            $set['name'] = $name;
        }
        Db::update('dispatch_templates', $set, $id);
        Audit::log('transport', 'dispatch_template', $id, 'update', ['name' => $set['name'] ?? null]);
        return ['ok' => true];
    }

    /** 불러온 횟수 (자주 쓰는 순서로 보여 주려고) */
    public function used(Request $req): array
    {
        $this->internal();
        Db::query('UPDATE dispatch_templates SET use_count = use_count + 1 WHERE id = ?', [$req->id()]);
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        $this->internal();
        $id = $req->id();
        $t = $this->find($id);
        Db::query('DELETE FROM dispatch_templates WHERE id = ?', [$id]);
        Audit::log('transport', 'dispatch_template', $id, 'delete', ['name' => $t['name']]);
        return ['ok' => true];
    }

    private function validate(array $in): array
    {
        $name = Input::str($in, 'name', 100);
        if (!$name) {
            throw HttpException::validation(['name' => '이름을 적어 주세요.']);
        }
        $data = is_array($in['data'] ?? null) ? $in['data'] : [];
        foreach (self::DROP as $k) {
            unset($data[$k]);
        }
        // 값은 글자·숫자·글자 목록만 (경유지 담당자는 {name, phone} 목록)
        $clean = [];
        foreach ($data as $k => $v) {
            if (!is_string($k) || !preg_match('/^[a-z_]{1,40}$/', $k)) {
                continue;
            }
            if (is_scalar($v) || $v === null) {
                $clean[$k] = is_string($v) ? mb_substr($v, 0, 500) : $v;
            } elseif (is_array($v) && count($v) <= 20) {
                $clean[$k] = array_map(fn($x) => is_array($x) ? array_map(fn($y) => is_scalar($y) ? mb_substr((string)$y, 0, 200) : '', array_slice($x, 0, 10)) : (is_scalar($x) ? mb_substr((string)$x, 0, 300) : ''), array_values($v));
            }
        }
        if (strlen(json_encode($clean)) > 20000) {
            throw HttpException::validation(['data' => '저장할 내용이 너무 깁니다.']);
        }
        return [$name, $clean];
    }

    private function find(int $id): array
    {
        $t = Db::one('SELECT * FROM dispatch_templates WHERE id = ?', [$id]);
        if (!$t) {
            throw new HttpException(404, '자주쓰는 배차를 찾을 수 없습니다.');
        }
        return $t;
    }

    private function internal(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
    }
}
