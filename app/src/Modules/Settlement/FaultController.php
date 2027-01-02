<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Quote\QuoteController;
use App\Modules\Transport\DispatchController;

/**
 * 정산운영 > 추가 정산 관리 > 귀책 (12-24 사용자, 2027-01-02 귀책 관리 메뉴를 추가 정산 관리로 합침)
 *  - 당사 귀책 배차는 배차에서 그대로 읽어 보여 줌(따로 등록하지 않음). 처리 내용을 적으면 그 배차에 이어진 건이 하나 생기고 목록에는 한 줄로만 나옴
 *  - 배차 운송비는 저장하지 않고 배차에서 읽음 → 수송 정산의 당사 귀책 비용과 늘 같고 두 번 더해지지 않음
 *  - 금액은 여기서 정하고, 추가 정산(ExtraController)으로 넘기면 정산 검증에서 기타 정산으로 처리함
 */
class FaultController
{
    public const BY = ['unknown' => '확인 중', 'own' => '당사', 'partner' => '협력사', 'customer' => '고객사'];
    private const WORKS = ['입고', '출고', '피킹·포장', '택배', '설치', '수송', '보관·재고', '반품', '기타'];
    private const REASONS = ['오출고', '오배송', '수량 부족·누락', '파손', '분실', '재고 차이', '배송 지연', '송장·라벨 오류', '기타'];
    private const FAULT = "d.billing_type = 'company_fault' AND d.status <> 'cancelled'";

    /** ?ym : 그 달의 건(rows)과 날짜에 상관없이 처리 중인 건(open) */
    public function index(Request $req): array
    {
        self::guard();
        $ym = ExtraController::ym($req->query('ym', date('Y-m')));
        [$rows, $open] = self::load($ym);
        return ['ym' => $ym, 'rows' => $rows, 'open' => $open, 'can_send' => self::canSend()];
    }

    /** 그 달의 건 (정산 진행 Charges). 권한은 부르는 쪽에서 확인 */
    public static function month(string $ym): array
    {
        return self::load($ym)[0];
    }

    private static function load(string $ym): array
    {
        $me = new self();
        $from = "$ym-01";
        $to = date('Y-m-d', strtotime("$from +1 month"));
        $on = 'COALESCE(DATE(d.load_at), f.occurred_on)';
        $rows = $open = $sent = [];
        $done = ExtraController::done();
        foreach (Db::all('SELECT id, fault_id FROM settlement_extras WHERE fault_id IS NOT NULL') as $e) {
            $sent[$e['fault_id']][] = $done[$e['id']] ?? 'out';
        }
        foreach (Db::all("SELECT f.*, COALESCE(c.name, f.customer_name) AS customer, $on AS on_date, d.id AS d_id, d.dispatch_no, (" . self::FAULT . ") AS d_fault, d.purchase_amount + d.extra_purchase AS d_cost, u.name AS created_name
            FROM fault_cases f LEFT JOIN customers c ON c.id = f.customer_id LEFT JOIN dispatches d ON d.id = f.dispatch_id LEFT JOIN users u ON u.id = f.created_by
            WHERE f.status = 'open' OR ($on >= ? AND $on < ?) ORDER BY on_date DESC, f.id DESC", [$from, $to]) as $r) {
            $states = $sent[$r['id']] ?? [];
            $v = $me->view($r + ['sent' => count($states), 'applied' => count(array_diff($states, ['out'])), 'draft' => count(array_intersect($states, ['draft']))]);
            if ($r['status'] === 'open') {
                $open[] = $v;
            }
            if ($r['on_date'] >= $from && $r['on_date'] < $to) {
                $rows[] = $v;
            }
        }
        if (Auth::can('transport.dispatch.view')) {
            foreach (Db::all('SELECT d.id AS d_id, d.dispatch_no, d.load_at, d.customer_id, c.name AS customer, d.origin, d.destination, d.fault_reason, d.fault_note, d.purchase_amount + d.extra_purchase AS d_cost
                FROM dispatches d JOIN customers c ON c.id = d.customer_id
                WHERE ' . self::FAULT . ' AND d.load_at >= ? AND d.load_at < ? AND NOT EXISTS (SELECT 1 FROM fault_cases f WHERE f.dispatch_id = d.id)', [$from, $to]) as $r) {
                $cost = $me->dispatchCost($r);
                $rows[] = ['id' => null, 'dispatch_id' => (int)$r['d_id'], 'dispatch_no' => $r['dispatch_no'], 'on' => substr($r['load_at'], 0, 10), 'customer_id' => (int)$r['customer_id'], 'customer' => $r['customer'], 'center' => null,
                    'work' => '수송', 'reason' => $r['fault_reason'] ?: '기타', 'detail' => trim("{$r['fault_note']} ({$r['origin']} → {$r['destination']})"), 'ref_no' => $r['dispatch_no'], 'fault_by' => 'own', 'party_name' => null,
                    'comp' => 0, 'cost' => 0, 'recover' => 0, 'dispatch_cost' => $cost, 'burden' => FaultMath::burden(0, 0, $cost, 0), 'status' => 'dispatch', 'sent' => 0, 'applied' => 0, 'action' => null];
            }
        }
        usort($rows, fn($a, $b) => [$b['on'], $b['id'] ?? 0] <=> [$a['on'], $a['id'] ?? 0]);
        return [$rows, $open];
    }

    public function meta(Request $req): array
    {
        self::guard();
        return [
            'customers' => array_map(fn($c) => ['id' => (int)$c['id'], 'name' => $c['name']], Db::all('SELECT id, name FROM customers WHERE active = 1 ORDER BY name')),
            'centers' => array_column(Db::all('SELECT DISTINCT name FROM centers ORDER BY name'), 'name'),
            'partners' => ExtraController::partners(),
            'works' => self::WORKS,
            // 직접 적은 사유도 다음부터 고를 수 있게
            'reasons' => array_values(array_unique(array_merge(self::REASONS, DispatchController::FAULT_REASONS, array_column(Db::all('SELECT DISTINCT reason FROM fault_cases ORDER BY reason'), 'reason')))),
        ];
    }

    public function store(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $id = Db::transaction(function () use ($in) {
            $d = $this->dispatch(Input::int($in, 'dispatch_id'));
            $data = $this->data($in, null, $d) + ['created_by' => Auth::id()];
            $id = Db::insert('fault_cases', $data);
            Audit::log('settlement', 'fault', $id, 'create', $data);
            return $id;
        });
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        self::guard();
        $in = $req->input();
        Db::transaction(function () use ($req, $in) {
            $old = $this->lock($req->id());
            if ((int)$old['version'] !== Input::int($in, 'version')) {
                throw new HttpException(409, '다른 사람이 먼저 고쳤습니다. 창을 닫고 다시 열어 주세요.');
            }
            $data = $this->data($in, $old, null);
            // 정산으로 넘긴 뒤 금액이 바뀌면 정산서와 어긋나므로 먼저 추가 정산에서 빼야 함
            if (Db::value('SELECT id FROM settlement_extras WHERE fault_id = ? LIMIT 1', [$old['id']])) {
                $money = Audit::diff($old, array_intersect_key($data, array_flip(['customer_id', 'fault_by', 'party_name', 'comp_amount', 'recover_amount'])));
                if ($money) {
                    throw new HttpException(409, '추가 정산으로 넘긴 건은 고객사, 귀책처, 배상·청구 금액을 고칠 수 없습니다. 추가 정산 관리에서 이 건의 줄을 지운 뒤 고쳐 주세요.');
                }
            }
            Db::update('fault_cases', $data + ['version' => $old['version'] + 1, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$old['id']);
            Audit::log('settlement', 'fault', (int)$old['id'], 'update', Audit::diff($old, $data));
        });
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        self::guard();
        Db::transaction(function () use ($req) {
            $old = $this->lock($req->id());
            if (Db::value('SELECT id FROM settlement_extras WHERE fault_id = ? LIMIT 1', [$old['id']])) {
                throw new HttpException(409, '추가 정산으로 넘긴 건입니다. 추가 정산 관리에서 이 건의 줄을 지운 뒤 삭제해 주세요.');
            }
            Db::query('DELETE FROM fault_cases WHERE id = ?', [$old['id']]);
            Audit::log('settlement', 'fault', (int)$old['id'], 'delete', $old);
        });
        return ['ok' => true];
    }

    public static function canSend(): bool
    {
        return Auth::can('settle.edit') && Auth::can('contract.cost');
    }

    // ───────── 도우미 ─────────

    private function view(array $r): array
    {
        // 배차가 고객사 청구로 바뀌었거나 취소되면 당사 비용이 아님 (수송 정산과 같게)
        $linked = $r['dispatch_id'] !== null && (int)$r['d_fault'] === 1;
        $cost = $linked ? $this->dispatchCost($r) : 0;
        [$comp, $etc, $recover] = [(int)$r['comp_amount'], (int)$r['cost_amount'], (int)$r['recover_amount']];
        return ['id' => (int)$r['id'], 'dispatch_id' => $r['d_id'] === null ? null : (int)$r['d_id'], 'dispatch_no' => $r['dispatch_no'], 'dispatch_changed' => $r['dispatch_id'] !== null && !$linked,
            'on' => $r['on_date'], 'customer_id' => $r['customer_id'] === null ? null : (int)$r['customer_id'], 'customer' => $r['customer'], 'comp' => $comp, 'cost' => $etc, 'recover' => $recover, 'dispatch_cost' => $cost,
            'burden' => FaultMath::burden($comp, $etc, $cost, $recover), 'sent' => (int)$r['sent'], 'applied' => (int)$r['applied'], 'draft' => (int)($r['draft'] ?? 0), 'version' => (int)$r['version'], 'created_name' => $r['created_name']]
            + array_intersect_key($r, array_flip(['center', 'work', 'reason', 'detail', 'ref_no', 'fault_by', 'party_name', 'action', 'status']));
    }

    /** 매입 금액 권한이 없으면 null */
    private function dispatchCost(array $r): ?int
    {
        return Auth::can('transport.amount.purchase') ? (int)$r['d_cost'] : null;
    }

    private function dispatch(?int $id): ?array
    {
        if (!$id) {
            return null;
        }
        Auth::require('transport.dispatch.view');
        $d = Db::one('SELECT d.id, d.dispatch_no, d.load_at, d.customer_id, c.name AS customer FROM dispatches d JOIN customers c ON c.id = d.customer_id WHERE d.id = ? AND ' . self::FAULT . ' FOR UPDATE', [$id]);
        if (!$d) {
            throw new HttpException(409, '당사 귀책으로 등록된 배차가 아닙니다. 새로 고친 뒤 다시 해 주세요.');
        }
        if (Db::value('SELECT id FROM fault_cases WHERE dispatch_id = ?', [$id])) {
            throw new HttpException(409, '이미 처리 내용을 적은 배차입니다. 새로 고친 뒤 그 건을 열어 주세요.');
        }
        return $d;
    }

    private function data(array $in, ?array $old, ?array $d): array
    {
        $data = ['occurred_on' => $d ? substr($d['load_at'], 0, 10) : ExtraController::date($in, 'occurred_on'), 'customer_id' => $d ? (int)$d['customer_id'] : Input::int($in, 'customer_id')];
        if ($old && $old['dispatch_id'] !== null) { // 배차에서 온 건의 날짜와 고객사는 배차를 따름
            $data = ['occurred_on' => $old['occurred_on'], 'customer_id' => $old['customer_id'] === null ? null : (int)$old['customer_id']];
        }
        $data += ['center' => Input::str($in, 'center', 100), 'work' => Input::str($in, 'work', 20), 'reason' => Input::str($in, 'reason', 50), 'detail' => Input::str($in, 'detail', 1000), 'ref_no' => Input::str($in, 'ref_no', 100),
            'fault_by' => (string)($in['fault_by'] ?? ''), 'party_name' => Input::str($in, 'party_name', 100), 'action' => Input::str($in, 'action', 1000), 'status' => ($in['status'] ?? '') === 'done' ? 'done' : 'open'];
        Input::required($data, ['occurred_on' => '발생일', 'customer_id' => '고객사', 'work' => '업무 구분', 'reason' => '귀책 사유', 'detail' => '내용']);
        if ($data['occurred_on'] > date('Y-m-d') && $data['occurred_on'] !== ($old['occurred_on'] ?? null) && !$d) {
            throw HttpException::validation(['occurred_on' => '오늘보다 뒤 날짜는 적을 수 없습니다.']);
        }
        if (!isset(self::BY[$data['fault_by']])) {
            throw HttpException::validation(['fault_by' => '귀책처를 골라 주세요.']);
        }
        if (!in_array($data['work'], self::WORKS, true)) {
            throw HttpException::validation(['work' => '업무 구분을 골라 주세요.']);
        }
        if ($data['fault_by'] !== 'partner') {
            $data['party_name'] = null;
        }
        $data['center'] = \App\Modules\Core\Names::center($data['center'], 'center', '센터', $old['center'] ?? null);
        $data['party_name'] = \App\Modules\Core\Names::partner($data['party_name'], 'party_name', '귀책 협력사', $old['party_name'] ?? null, ExtraController::partners());
        foreach (['comp_amount', 'cost_amount', 'recover_amount'] as $k) {
            $data[$k] = ExtraController::whole($in, $k) ?? 0;
        }
        if ($err = FaultMath::check($data['fault_by'], $data['party_name'], $data['comp_amount'], $data['recover_amount'], $data['status'])) {
            throw HttpException::validation($err);
        }
        $name = $old && (int)$old['customer_id'] === $data['customer_id'] ? $old['customer_name'] : Db::value('SELECT name FROM customers WHERE id = ?', [$data['customer_id']]);
        $data['customer_name'] = $name ?? throw HttpException::validation(['customer_id' => '고객사를 다시 골라 주세요.']);
        return $data + ($d ? ['dispatch_id' => (int)$d['id']] : []);
    }

    private function lock(int $id): array
    {
        return Db::one('SELECT * FROM fault_cases WHERE id = ? FOR UPDATE', [$id]) ?? throw new HttpException(404, '이미 삭제한 건입니다.');
    }

    private static function guard(): void
    {
        QuoteController::internal();
        ExtraController::ready();
    }
}
