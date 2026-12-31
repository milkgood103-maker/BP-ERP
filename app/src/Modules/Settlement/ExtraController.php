<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Core\Names;
use App\Modules\Quote\QuoteController;

/**
 * 정산운영 > 추가 정산 관리 (12-24 사용자): 계약 단가에 없는 청구·지급·공제를 모아 두었다가 정산서에 넣음
 *  - 정산서에 넣으면 정산서 출력의 "직접 추가한 항목"(settlement_doc_lines)에 한 줄이 생김. 금액이 들어가는 길은 그 한 곳뿐이라 두 번 더해지지 않음
 *  - 정산서 출력에서 바로 적은 항목도 같은 목록에 보여 줌 (읽기만)
 *  - 배차 추가비(경유비·회차비 등)는 수송 정산에 이미 들어 있어 참고로만 보여 줌
 */
class ExtraController
{
    /** ?ym : 그 달의 줄(rows), 달과 상관없이 정산서에 안 들어간 줄(wait), 그 달의 배차 추가비(dispatch) */
    public function index(Request $req): array
    {
        self::guard();
        $ym = self::ym($req->query('ym', date('Y-m')));
        [$rows, $wait] = self::month($ym);
        return ['ym' => $ym, 'rows' => $rows, 'wait' => $wait, 'dispatch' => $this->dispatchExtras($ym)];
    }

    /** 정산 진행(Charges)도 씀. 권한은 부르는 쪽에서 확인 @return array{0:array,1:array} [그 달의 줄, 아직 정산서에 안 들어간 줄] */
    public static function month(string $ym): array
    {
        $rows = $wait = [];
        foreach (Db::all('SELECT e.*, l.id AS live, u.name AS created_name FROM settlement_extras e LEFT JOIN settlement_doc_lines l ON l.id = e.line_id LEFT JOIN users u ON u.id = e.created_by
            WHERE e.ym = ? OR l.id IS NULL ORDER BY e.ym DESC, e.id DESC', [$ym]) as $r) {
            $v = ['id' => (int)$r['id'], 'src' => $r['fault_id'] !== null ? 'fault' : (($r['fixed_bill_id'] ?? null) !== null ? 'fixed' : 'extra'), 'fault_id' => $r['fault_id'] === null ? null : (int)$r['fault_id'], 'applied' => $r['live'] !== null, 'removed' => $r['line_id'] !== null && $r['live'] === null,
                'qty' => $r['qty'] === null ? null : (float)$r['qty'], 'unit_price' => $r['unit_price'] === null ? null : (float)$r['unit_price'], 'memo' => $r['memo'], 'created_name' => $r['created_name']] + self::line($r);
            if (!$v['applied']) {
                $wait[] = $v;
            }
            if ($r['ym'] === $ym) {
                $rows[] = $v;
            }
        }
        foreach (Db::all('SELECT l.*, u.name AS created_name FROM settlement_doc_lines l LEFT JOIN users u ON u.id = l.created_by WHERE l.ym = ? AND NOT EXISTS (SELECT 1 FROM settlement_extras e WHERE e.line_id = l.id) ORDER BY l.id DESC', [$ym]) as $r) {
            $rows[] = ['id' => null, 'src' => 'doc', 'fault_id' => null, 'applied' => true, 'removed' => false, 'qty' => null, 'unit_price' => null, 'memo' => null, 'created_name' => $r['created_name']] + self::line($r);
        }
        return [$rows, $wait];
    }

    public function meta(Request $req): array
    {
        self::guard();
        $used = [];
        foreach (Db::all('SELECT DISTINCT section, item FROM settlement_extras UNION SELECT DISTINCT section, item FROM settlement_doc_lines') as $r) {
            $used[$r['section']][] = $r['item'];
        }
        $form = [];
        foreach (Documents::FORM as $k => [$label, $items]) {
            $form[$k] = ['label' => $label, 'items' => array_values(array_unique(array_merge($items, $used[$k] ?? [])))];
        }
        return ['customers' => SettlementController::customers(), 'partners' => self::partners(), 'contracts' => (object)self::contracts(), 'sections' => $form];
    }

    public function store(Request $req): array
    {
        self::guard();
        $data = $this->data($req->input()) + ['created_by' => Auth::id()];
        $id = Db::transaction(function () use ($data) {
            Closing::assertOpen($data['ym'], $data['customer_name']);
            $id = Db::insert('settlement_extras', $data);
            Audit::log('settlement', 'extra', $id, 'create', $data);
            return $id;
        });
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        self::guard();
        $in = $req->input();
        Db::transaction(function () use ($req, $in) {
            $old = self::own($this->waiting($req->id()));
            $data = $this->data($in, $old);
            Closing::assertOpen($data['ym'], $data['customer_name']);
            Db::update('settlement_extras', $data + ['updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$old['id']);
            Audit::log('settlement', 'extra', (int)$old['id'], 'update', Audit::diff($old, $data));
        });
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        self::guard();
        Db::transaction(function () use ($req) {
            $old = self::own($this->waiting($req->id()));
            Closing::assertOpen($old['ym'], $old['customer_name']);
            Db::query('DELETE FROM settlement_extras WHERE id = ?', [$old['id']]);
            Audit::log('settlement', 'extra', (int)$old['id'], 'delete', $old);
        });
        return ['ok' => true];
    }

    /** 정산서에 넣기 {ids:[]}. 하나라도 이미 들어갔으면 모두 넣지 않음 */
    public function apply(Request $req): array
    {
        self::guard();
        $ids = $req->input()['ids'] ?? null;
        $ids = is_array($ids) ? array_values(array_unique(array_filter(array_map('intval', array_filter($ids, 'is_scalar'))))) : [];
        if (!$ids || count($ids) > 200) {
            throw new HttpException(422, $ids ? '한 번에 200줄까지 넣을 수 있습니다.' : '정산서에 넣을 줄을 골라 주세요.');
        }
        sort($ids);
        Db::transaction(function () use ($ids) {
            foreach ($ids as $id) {
                $r = $this->waiting($id);
                Closing::assertOpen($r['ym'], $r['customer_name']);
                $line = Db::insert('settlement_doc_lines', array_intersect_key($r, array_flip(['ym', 'customer_name', 'party_name', 'party_role', 'section', 'item', 'amount', 'note'])) + ['created_by' => Auth::id()]);
                Db::update('settlement_extras', ['line_id' => $line], $id);
                Audit::log('settlement', 'extra', $id, 'apply', ['line_id' => $line, 'ym' => $r['ym'], 'amount' => $r['amount']]);
            }
        });
        return ['count' => count($ids)];
    }

    /** 정산서에서 빼기 */
    public function unapply(Request $req): array
    {
        self::guard();
        Db::transaction(function () use ($req) {
            $r = $this->lock($req->id());
            if ($r['line_id'] !== null) {
                Closing::assertOpen($r['ym'], $r['customer_name']);
                Db::query('DELETE FROM settlement_doc_lines WHERE id = ?', [$r['line_id']]);
                Db::update('settlement_extras', ['line_id' => null], (int)$r['id']);
                Audit::log('settlement', 'extra', (int)$r['id'], 'unapply', ['line_id' => $r['line_id']]);
            }
        });
        return ['ok' => true];
    }

    /** 귀책 건을 추가 정산으로 {ym, contractor, item, note}. 금액은 서버가 귀책 건에서 계산 */
    public function fromFault(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $n = Db::transaction(function () use ($req, $in) {
            $f = Db::one('SELECT f.*, COALESCE(c.name, f.customer_name) AS customer FROM fault_cases f LEFT JOIN customers c ON c.id = f.customer_id WHERE f.id = ? FOR UPDATE', [$req->id()]) ?? throw new HttpException(404, '이미 삭제한 건입니다.');
            if (Db::value('SELECT id FROM settlement_extras WHERE fault_id = ? LIMIT 1', [$f['id']])) {
                throw new HttpException(409, '이미 추가 정산으로 넘긴 건입니다.');
            }
            $lines = FaultMath::lines($f['fault_by'], (int)$f['comp_amount'], (int)$f['recover_amount']);
            if (!$lines) {
                throw new HttpException(422, '고객사 배상이나 귀책처 청구 금액이 없어 넘길 것이 없습니다. 처리 비용은 당사 비용이라 정산서에 들어가지 않습니다.');
            }
            foreach ($lines as $role => $amount) {
                $data = $this->target(['ym' => $in['ym'] ?? '', 'customer_name' => $f['customer'], 'party_role' => $role, 'party_name' => $role === 'partner' ? $f['party_name'] : ($in['contractor'] ?? '')], 'contractor')
                    + ['section' => 'etc', 'item' => Input::str($in, 'item', 50) ?? '사고처리', 'amount' => $amount, 'note' => Input::str($in, 'note', 200), 'fault_id' => (int)$f['id'], 'created_by' => Auth::id()];
                Closing::assertOpen($data['ym'], $data['customer_name']);
                $id = Db::insert('settlement_extras', $data);
                Audit::log('settlement', 'extra', $id, 'create', $data);
            }
            return count($lines);
        });
        return ['count' => $n];
    }

    // ───────── 도우미 (귀책 관리도 씀) ─────────

    /** 협력사 이름: 계약의 1~5차와 거래처의 협력사·운영사 */
    public static function partners(): array
    {
        $tiers = [];
        for ($i = 1; $i <= \App\Modules\Contract\ContractController::TIERS; $i++) {
            $tiers = array_merge($tiers, array_column(Db::all("SELECT DISTINCT tier{$i}_name AS n FROM contract_sections WHERE tier{$i}_name IS NOT NULL"), 'n'));
        }
        return SettlementController::names(array_merge($tiers, array_column(Db::all("SELECT DISTINCT COALESCE(NULLIF(short_name, ''), name) AS n FROM partners WHERE status = 'active' AND " . \App\Modules\Transport\PartnerController::WORKS), 'n')));
    }

    public static function ym($v): string
    {
        if (!is_string($v) || !preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $v)) {
            throw HttpException::validation(['ym' => '정산월을 골라 주세요.']);
        }
        return $v;
    }

    public static function date(array $in, string $k): ?string
    {
        $v = Input::str($in, $k, 10);
        if ($v !== null && (!preg_match('/^(20\d\d)-(\d\d)-(\d\d)$/', $v, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1]))) {
            throw HttpException::validation([$k => '날짜 형식이 올바르지 않습니다.']);
        }
        return $v;
    }

    /** 0 이상 정수 금액. 쉼표 허용 */
    public static function whole(array $in, string $k): ?int
    {
        $v = str_replace([',', ' '], '', is_scalar($in[$k] ?? null) ? (string)$in[$k] : '');
        if ($v === '') {
            return null;
        }
        if (!preg_match('/^\d{1,9}$/', $v)) {
            throw HttpException::validation([$k => '0 이상의 숫자만 적을 수 있습니다.']);
        }
        return (int)$v;
    }

    /** 업로드 뒤 setup.php(111) 전: 서버 오류 대신 안내 */
    public static function ready(): void
    {
        try {
            Db::value('SELECT 1 FROM settlement_extras LIMIT 1');
            Db::value('SELECT 1 FROM fault_cases LIMIT 1');
        } catch (\PDOException $e) {
            if ($e->getCode() === '42S02') {
                throw new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.');
            }
            throw $e;
        }
    }

    private static function guard(): void
    {
        QuoteController::internal();
        Auth::require('contract.cost');
        self::ready();
    }

    private static function line(array $r): array
    {
        return ['amount' => (float)$r['amount']] + array_intersect_key($r, array_flip(['ym', 'customer_name', 'party_name', 'party_role', 'section', 'item', 'note']));
    }

    /** 고객사 → 가장 최근 계약의 계약사와 협력사 */
    private static function contracts(): array
    {
        $out = [];
        foreach (Db::all('SELECT c.id, c.customer_name, c.contract_name, s.tier1_name, s.tier2_name, s.tier3_name, s.tier4_name, s.tier5_name FROM contracts c LEFT JOIN contract_sections s ON s.contract_id = c.id ORDER BY c.start_date DESC, c.id DESC') as $r) {
            $o = &$out[$r['customer_name']];
            $o ??= ['id' => $r['id'], 'contractor' => $r['contract_name'], 'partners' => []];
            if ($o['id'] === $r['id']) {
                foreach (range(1, \App\Modules\Contract\ContractController::TIERS) as $i) {
                    if ($r["tier{$i}_name"] !== null && !in_array($r["tier{$i}_name"], $o['partners'], true)) {
                        $o['partners'][] = $r["tier{$i}_name"];
                    }
                }
            }
            unset($o);
        }
        return $out;
    }

    /**
     * 어느 정산서에 들어갈지. 정산서는 이름 글자로 묶이므로 띄어쓰기만 다른 이름은 계약에 적힌 이름으로 맞춤
     */
    private function target(array $in, string $partyField = 'party_name', array $was = []): array
    {
        $role = (string)($in['party_role'] ?? '');
        $d = ['ym' => self::ym($in['ym'] ?? ''), 'customer_name' => Input::str($in, 'customer_name', 100), 'party_name' => Input::str($in, 'party_name', 100), 'party_role' => $role];
        $err = [];
        if (!in_array($role, ['customer', 'partner'], true)) {
            $err['party_role'] = '고객사 청구와 협력사 지급 중에 골라 주세요.';
        }
        if ($d['customer_name'] === null) {
            $err['customer_name'] = '고객사를 골라 주세요.';
        }
        if ($d['party_name'] === null) {
            $err[$partyField] = $role === 'partner' ? '협력사를 골라 주세요.' : '계약사를 골라 주세요.';
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        $same = function (string $name, array $list): string {
            foreach ($list as $n) {
                if (Calc::plain($n) === Calc::plain($name)) {
                    return $n;
                }
            }
            return $name;
        };
        $d['customer_name'] = $same($d['customer_name'], SettlementController::customers());
        $c = self::contracts()[$d['customer_name']] ?? null;
        $d['party_name'] = $same($d['party_name'], $role === 'partner' ? array_merge($c['partners'] ?? [], self::partners()) : array_merge($c ? [$c['contractor']] : [], array_column(Db::all('SELECT DISTINCT contract_name FROM contracts'), 'contract_name')));
        // 등록된 거래처나 계약에 적힌 업체만 (12-31 사용자)
        $d['customer_name'] = Names::partner($d['customer_name'], 'customer_name', '고객사', $was['customer_name'] ?? null, SettlementController::customers());
        $d['party_name'] = Names::partner($d['party_name'], $partyField, $role === 'partner' ? '협력사' : '계약사', $was['party_name'] ?? null, $role === 'partner' ? self::partners() : array_column(Db::all('SELECT DISTINCT contract_name FROM contracts'), 'contract_name'));
        return $d;
    }

    private function data(array $in, ?array $old = null): array
    {
        $data = $this->target($old && $old['fault_id'] !== null ? ['customer_name' => $old['customer_name'], 'party_role' => $old['party_role']] + ($old['party_role'] === 'partner' ? ['party_name' => $old['party_name']] : []) + $in : $in, 'party_name', $old ?? []);
        $data += ['section' => (string)($in['section'] ?? ''), 'item' => Input::str($in, 'item', 50), 'note' => Input::str($in, 'note', 200), 'memo' => Input::str($in, 'memo', 500)];
        if (!isset(Documents::FORM[$data['section']])) {
            throw HttpException::validation(['section' => '구분을 골라 주세요.']);
        }
        Input::required($data, ['item' => '내역']);
        if ($old && $old['fault_id'] !== null) {
            return $data; // 금액은 귀책 건에서 정함
        }
        $qty = str_replace([',', ' '], '', is_scalar($in['qty'] ?? null) ? (string)$in['qty'] : '');
        if (!preg_match('/^\d{1,7}(\.\d{1,2})?$/', $qty) || (float)$qty <= 0) {
            throw HttpException::validation(['qty' => '수량을 0보다 큰 숫자로 적어 주세요 (소수 둘째 자리까지).']);
        }
        $price = self::whole($in, 'unit_price');
        if (!$price) {
            throw HttpException::validation(['unit_price' => '단가를 적어 주세요.']);
        }
        $amount = round((float)$qty * $price);
        if ($amount < 1 || $amount > 1e11) {
            throw HttpException::validation(['unit_price' => '금액이 너무 작거나 큽니다. 수량과 단가를 확인해 주세요.']);
        }
        return $data + ['qty' => $qty, 'unit_price' => $price, 'amount' => ($in['sign'] ?? '') === 'minus' ? -$amount : $amount];
    }

    private function lock(int $id): array
    {
        return Db::one('SELECT * FROM settlement_extras WHERE id = ? FOR UPDATE', [$id]) ?? throw new HttpException(404, '이미 삭제한 줄입니다. 새로 고쳐 주세요.');
    }

    /** 고정비에서 넘어온 전표비는 고정비 관리에서만 고침 */
    private static function own(array $r): array
    {
        if (($r['fixed_bill_id'] ?? null) !== null) {
            throw new HttpException(409, '고정비 관리에서 넘어온 전표비입니다. 고정비 관리의 [출고 내역·고객사 청구]에서 고친 뒤 다시 넘겨 주세요.');
        }
        return $r;
    }

    /** 아직 정산서에 없는 줄 */
    private function waiting(int $id): array
    {
        $r = $this->lock($id);
        if ($r['line_id'] !== null && Db::value('SELECT id FROM settlement_doc_lines WHERE id = ?', [$r['line_id']])) {
            throw new HttpException(409, '이미 정산서에 들어간 줄입니다. [정산서에서 빼기]를 먼저 눌러 주세요.');
        }
        return $r;
    }

    private function dispatchExtras(string $ym): ?array
    {
        if (!Auth::can('transport.dispatch.view')) {
            return null;
        }
        $sale = Auth::can('transport.amount.sale');
        $buy = Auth::can('transport.amount.purchase');
        return array_map(fn($r) => ['dispatch_id' => (int)$r['id'], 'sale' => $sale ? (int)$r['sale_amount'] : null, 'purchase' => $buy ? (int)$r['purchase_amount'] : null]
            + array_intersect_key($r, array_flip(['dispatch_no', 'load_at', 'customer', 'carrier', 'kind', 'waypoint', 'note'])), Db::all(
            "SELECT d.id, d.dispatch_no, d.load_at, c.name AS customer, ca.name AS carrier, e.kind, e.waypoint, e.note, e.sale_amount, e.purchase_amount
             FROM dispatch_extras e JOIN dispatches d ON d.id = e.dispatch_id JOIN customers c ON c.id = d.customer_id LEFT JOIN carriers ca ON ca.id = d.carrier_id
             WHERE d.load_at >= ? AND d.load_at < ? AND d.status <> 'cancelled' ORDER BY d.load_at DESC, d.id DESC, e.sort",
            ["$ym-01", date('Y-m-d', strtotime("$ym-01 +1 month"))]
        ));
    }
}
