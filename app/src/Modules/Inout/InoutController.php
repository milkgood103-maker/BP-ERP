<?php
declare(strict_types=1);

namespace App\Modules\Inout;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Attendance\LeaveController;
use App\Modules\Core\Names;
use App\Modules\Profit\ProfitController;
use App\Modules\Settlement\SettlementController;

/** 입출고 관리 (12-29 사용자): 차량·컨테이너 단위 입고·출고 일정과 비용 청구 방식 */
class InoutController
{
    public const KINDS = ['in' => '입고', 'out' => '출고'];
    public const STATUSES = ['plan' => '예정', 'done' => '완료', 'cancel' => '취소'];
    public const UNITS = ['truck' => '차량', 'container' => '컨테이너'];
    public const FEET = ['20ft', '40ft', '40ft HC', '45ft'];
    public const HANDLING = ['lift' => '지게차 (파레트)', 'hand' => '수작업'];
    /** 청구 방식 => [이름, 곱하는 수량 칸(null = 건당), 금액이 있는지] */
    public const METHODS = [
        'unit' => ['차량·컨테이너 대당', 'unit_qty', true],
        'pallet' => ['파레트당', 'pallets', true],
        'box' => ['박스당', 'boxes', true],
        'flat' => ['건당 정액', null, true],
        'month' => ['월 계약에 포함', null, false],
        'none' => ['청구 안 함', null, false],
    ];

    public function index(Request $req): array
    {
        self::guard();
        $ym = ProfitController::ym((string)$req->query('ym', date('Y-m')));
        // 달력은 앞뒤 달의 날짜도 보이므로 일요일부터 토요일까지 채워 읽음
        $first = strtotime("$ym-01");
        $last = strtotime(date('Y-m-t', $first));
        $from = date('Y-m-d', strtotime('-' . date('w', $first) . ' days', $first));
        $to = date('Y-m-d', strtotime('+' . (6 - (int)date('w', $last)) . ' days', $last));
        // 구글에서 지운 일정은 숨김. 이미 완료했거나 금액을 적은 것은 확인하도록 남김
        $rows = Db::all("SELECT * FROM inouts WHERE work_date BETWEEN ? AND ? AND (removed_at IS NULL OR status = 'done' OR unit_price IS NOT NULL) ORDER BY work_date, work_time IS NULL, work_time, id", [$from, $to]);
        $used = fn(string $c) => array_column(Db::all("SELECT DISTINCT $c AS n FROM inouts WHERE $c IS NOT NULL AND removed_at IS NULL"), 'n');
        $centers = array_values(array_unique([...ProfitController::centers(), ...$used('center')]));
        sort($centers);
        $trucks = array_column(Db::all("SELECT name FROM transport_options WHERE kind = 'ton' AND active = 1 ORDER BY sort, id"), 'name');
        return [
            'ym' => $ym, 'from' => $from, 'to' => $to,
            'items' => array_map([self::class, 'shown'], $rows),
            'leaves' => $req->query('leaves') ? LeaveController::board($from, $to) : [], // 대시보드만 물음
            'can_edit' => Auth::can('inout.edit'), 'can_amount' => Auth::can('inout.amount'), 'can_link' => SyncController::allowed(),
            'sync' => SyncController::state(),
            'centers' => $centers,
            'customers' => SettlementController::names([...SettlementController::customers(), ...$used('customer_name')]),
            'trucks' => array_values(array_unique(['다마스', '라보', ...$trucks])),
            'feet' => self::FEET, 'handling' => self::HANDLING,
            'methods' => array_map(fn($m) => ['name' => $m[0], 'by' => $m[1], 'paid' => $m[2]], self::METHODS),
        ];
    }

    /** 같은 고객사의 지난 청구 방식과 단가 (등록할 때 미리 채움). 규격이 같은 것만 */
    public function price(Request $req): array
    {
        self::guard();
        $kind = (string)$req->query('kind', '');
        $name = trim((string)$req->query('customer', ''));
        $spec = trim((string)$req->query('spec', ''));
        $method = (string)$req->query('method', '');
        if ($name === '' || !isset(self::KINDS[$kind])) {
            return ['found' => null];
        }
        $sql = "SELECT bill_method, unit_price, spec, work_date FROM inouts WHERE customer_name = ? AND kind = ? AND bill_method IS NOT NULL AND status <> 'cancel' AND removed_at IS NULL AND (bill_method NOT IN ('unit','flat') OR COALESCE(spec, '') = ?)";
        $args = [$name, $kind, $spec];
        if (isset(self::METHODS[$method])) {
            $sql .= ' AND bill_method = ?';
            $args[] = $method;
        }
        $r = Db::one("$sql ORDER BY work_date DESC, id DESC LIMIT 1", $args);
        return ['found' => $r ? ['unit_price' => $r['unit_price'] === null ? null : (float)$r['unit_price']] + $r : null];
    }

    public function store(Request $req): array
    {
        self::guard();
        $data = $this->data($req->input(), null) + ['created_by' => Auth::id()];
        $id = Db::insert('inouts', $data);
        Audit::log('inout', 'inout', $id, 'create', $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        self::guard();
        Db::transaction(function () use ($req) {
            $old = $this->lock($req->id());
            $this->write($old, $this->data($req->input(), $old));
        });
        return ['ok' => true];
    }

    /** 고른 줄에 적은 칸만 한꺼번에 넣음. 수량이 없어 금액을 못 내는 줄은 건너뛰고 알림 */
    public function bulk(Request $req): array
    {
        self::guard();
        $ids = array_slice(array_values(array_unique(array_map('intval', array_filter((array)$req->get('ids'), 'is_scalar')))), 0, 500);
        $set = array_filter(array_intersect_key((array)$req->get('set'), array_flip(['status', 'center', 'customer_name', 'bill_method', 'unit_price'])), fn($v) => is_scalar($v) && trim((string)$v) !== '');
        if (!$ids || !$set) {
            throw new HttpException(422, '바꿀 줄과 내용을 골라 주세요.');
        }
        if (isset($set['bill_method']) && !isset($set['unit_price']) && (self::METHODS[$set['bill_method']][2] ?? false)) {
            $set['unit_price'] = ''; // 방식이 바뀌면 앞 방식의 단가를 이어 쓰지 않음
        }
        return Db::transaction(function () use ($ids, $set) {
            $done = 0;
            $skipped = [];
            foreach ($ids as $id) {
                $old = $this->lock($id);
                try {
                    $done += $this->write($old, $this->data($set + $old, $old)) ? 1 : 0;
                } catch (HttpException $e) {
                    if ($e->getCode() !== 422) {
                        throw $e;
                    }
                    $skipped[] = ['id' => $id, 'why' => implode(' ', $e->fields) ?: $e->getMessage()];
                }
            }
            return ['done' => $done, 'skipped' => $skipped];
        });
    }

    public function destroy(Request $req): array
    {
        self::guard();
        Db::transaction(function () use ($req) {
            $old = $this->lock($req->id());
            if (SyncController::locked($old)) {
                throw new HttpException(422, '구글 캘린더의 일정은 여기서 지워도 다시 들어옵니다. 구글에서 지우거나 상태를 [취소]로 바꿔 주세요.');
            }
            Db::query('DELETE FROM inouts WHERE id = ?', [$old['id']]);
            Audit::log('inout', 'inout', (int)$old['id'], 'delete', $old);
        });
        return ['ok' => true];
    }

    /** 금액 = 수량 x 단가. 저장하지 않아 구글에서 수량이 바뀌어도 늘 맞음. 정하지 않았거나 수량이 없으면 null */
    public static function amount(array $r): ?int
    {
        $m = self::METHODS[$r['bill_method'] ?? ''] ?? null;
        if (!$m || ($m[2] && $r['unit_price'] === null)) {
            return null;
        }
        if (!$m[2]) {
            return 0;
        }
        $qty = $m[1] === null ? 1 : $r[$m[1]];
        return $qty === null ? null : (int)round((int)$qty * (float)$r['unit_price']);
    }

    private static function shown(array $r): array
    {
        $out = array_intersect_key($r, array_flip(['kind', 'work_date', 'work_time', 'status', 'center', 'customer_name', 'item', 'unit', 'spec', 'handling', 'plate_no', 'bill_method', 'memo', 'g_title', 'g_note']));
        foreach (['id', 'unit_qty', 'pallets', 'boxes'] as $k) {
            $out[$k] = $r[$k] === null ? null : (int)$r[$k];
        }
        $out['google'] = $r['source'] !== null;
        $out['lock'] = SyncController::locked($r);
        $out['outgoing'] = SyncController::outgoing($r);
        $out['removed'] = $r['removed_at'] !== null;
        if (Auth::can('inout.amount')) {
            $out['unit_price'] = $r['unit_price'] === null ? null : (float)$r['unit_price'];
            $out['amount'] = $r['status'] === 'cancel' ? 0 : self::amount($r);
        }
        return $out;
    }

    private function lock(int $id): array
    {
        return Db::one('SELECT * FROM inouts WHERE id = ? FOR UPDATE', [$id]) ?? throw new HttpException(404, '없는 입출고입니다.');
    }

    private function write(array $old, array $data): bool
    {
        $diff = Audit::diff($old, $data);
        if (!$diff) {
            return false;
        }
        Db::update('inouts', $data + ['updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$old['id']);
        Audit::log('inout', 'inout', (int)$old['id'], 'update', $diff);
        return true;
    }

    private function data(array $in, ?array $old): array
    {
        $err = [];
        $pick = function (string $k, array $list, ?string $default = null) use ($in, &$err) {
            $v = Input::str($in, $k, 30) ?? $default;
            if ($v !== null && !isset($list[$v])) {
                $err[$k] = '목록에서 골라 주세요.';
            }
            return $v;
        };
        $count = function (string $k, int $max) use ($in, &$err): ?int {
            $v = str_replace([',', ' '], '', (string)($in[$k] ?? ''));
            if ($v === '') {
                return null;
            }
            if (!preg_match('/^\d{1,7}$/', $v) || (int)$v > $max) {
                $err[$k] = '숫자로 적어 주세요. (최대 ' . number_format($max) . ')';
                return null;
            }
            return (int)$v ?: null;
        };
        $d = [
            'kind' => $pick('kind', self::KINDS),
            'work_date' => (string)Input::str($in, 'work_date', 10),
            'work_time' => Input::str($in, 'work_time', 5),
            'status' => $pick('status', self::STATUSES, 'plan'),
            'center' => Input::str($in, 'center', 100),
            'customer_name' => Input::str($in, 'customer_name', 100),
            'item' => Input::str($in, 'item', 200),
            'unit' => $pick('unit', self::UNITS),
            'spec' => Input::str($in, 'spec', 30),
            'unit_qty' => $count('unit_qty', 100) ?? 1,
            'pallets' => $count('pallets', 5000),
            'boxes' => $count('boxes', 1000000),
            'handling' => $pick('handling', self::HANDLING),
            'plate_no' => Input::str($in, 'plate_no', 30),
            'bill_method' => $pick('bill_method', self::METHODS),
            'memo' => Input::str($in, 'memo', 500),
        ];
        if ($old && SyncController::locked($old)) {
            // 날짜·시간은 구글 캘린더가 원본 (여기서 바꿔도 10분 뒤 되돌아감)
            $d = ['work_date' => $old['work_date'], 'work_time' => $old['work_time']] + $d;
        }
        // 고객사는 꼭 고름(12-30 사용자). 구글에서 온 줄과 전부터 비어 있던 줄은 다른 칸을 고칠 때 막지 않음
        if ($d['customer_name'] === null && (!$old || ($old['source'] === null && $old['customer_name'] !== null))) {
            $err['customer_name'] = '고객사를 골라 주세요.';
        }
        foreach (['customer_name' => '고객사', 'center' => '센터'] as $k => $l) { // 등록된 이름만 (12-31 사용자)
            try {
                $d[$k] = $k === 'center' ? Names::center($d[$k], $k, $l, $old[$k] ?? null) : Names::partner($d[$k], $k, $l, $old[$k] ?? null, SettlementController::customers());
            } catch (HttpException $e) {
                $err += $e->fields;
            }
        }
        if ($d['kind'] === null) {
            $err['kind'] = '입고인지 출고인지 골라 주세요.';
        }
        if (!preg_match('/^(20\d\d)-(\d\d)-(\d\d)$/', $d['work_date'], $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
            $err['work_date'] = '날짜를 골라 주세요.';
        }
        if ($d['work_time'] !== null && !preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $d['work_time'])) {
            $err['work_time'] = '시간을 확인해 주세요.';
        }
        if ($d['unit'] === null) {
            $d['spec'] = null;
        } elseif ($d['unit'] === 'container' && $d['spec'] !== null && !in_array($d['spec'], self::FEET, true)) {
            $err['spec'] = '피트를 골라 주세요.';
        }
        if ($d['customer_name'] === null && $d['item'] === null && !($old && $old['source'] !== null)) {
            $err['customer_name'] ??= '고객사나 품목을 적어 주세요.';
        }
        // 금액: 볼 권한이 없으면 단가는 건드리지 않음 (청구 방식이 바뀌면 비워 다시 정하게 함)
        $m = self::METHODS[$d['bill_method'] ?? ''] ?? null;
        if (!$m || !$m[2]) {
            $d['unit_price'] = null;
        } elseif (Auth::can('inout.amount')) {
            $won = str_replace([',', ' '], '', (string)($in['unit_price'] ?? ''));
            if ($won !== '' && !preg_match('/^\d{1,9}(\.\d)?$/', $won)) {
                $err['unit_price'] = '단가를 숫자로 적어 주세요.';
            }
            $d['unit_price'] = $won === '' ? null : (float)$won;
            if ($won !== '' && $m[1] !== null && $d[$m[1]] === null) {
                $err[$m[1]] = $m[0] . '으로 청구하려면 ' . ($m[1] === 'pallets' ? '파레트' : '박스') . ' 수가 필요합니다.';
            }
        } else {
            $d['unit_price'] = $old && $old['bill_method'] === $d['bill_method'] ? $old['unit_price'] : null;
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        return $d;
    }

    public static function guard(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        self::ready();
    }

    public static function ready(): void
    {
        try { // 업로드 뒤 setup.php(142) 전
            Db::value('SELECT 1 FROM inouts LIMIT 1');
        } catch (\PDOException $e) {
            throw $e->getCode() === '42S02' ? new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.') : $e;
        }
    }
}
