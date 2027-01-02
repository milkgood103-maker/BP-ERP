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
 * 정산운영 > 추가 정산 관리 (12-24 사용자): 계약 단가에 없는 청구·지급·공제를 직원이 적는 곳
 *  - 정산 검증에서 담당자가 기타 정산으로 처리함 (2027-01-02 사용자, EtcEntry). 정산 줄의 data.from_extras 에 여기 id 가 남아 한 건은 한 정산에만 들어감. 그 정산에서 빼거나 정산을 지우면 처리 전으로 돌아옴
 *  - 예전에 [정산서에 넣기]로 넣은 줄(settlement_doc_lines, line_id)은 그대로 두고, 빼면 처리 전이 됨. 새로 넣는 길은 없음
 *  - 한 건을 계약사와 1~5차로 나눠 적을 수 있음 (2027-01-02 사용자: 기타 정산은 계약구조가 매번 바뀜). 단계마다 한 줄이고 chain_id 로 묶여 함께 고치고 지움
 *  - 정산서 출력에서 바로 적은 항목도 같은 목록에 보여 줌 (읽기만)
 *  - 배차 추가비(경유비·회차비 등)는 수송 정산에 이미 들어 있어 참고로만 보여 줌
 */
class ExtraController
{
    /** 정산서의 기타정산 시트에 나가는 칸 */
    private const SHEET = ['item_date' => 1, 'recipient' => 1, 'goods' => 1, 'remark' => 1];

    /** ?ym : 그 달의 줄(rows), 달과 상관없이 정산에 안 들어간 줄(wait), 그 달의 배차 추가비(dispatch) */
    public function index(Request $req): array
    {
        self::guard();
        $ym = self::ym($req->query('ym', date('Y-m')));
        [$rows, $wait] = self::month($ym);
        return ['ym' => $ym, 'rows' => $rows, 'wait' => $wait, 'dispatch' => $this->dispatchExtras($ym)];
    }

    /** 정산 진행(Charges)도 씀. 권한은 부르는 쪽에서 확인 @return array{0:array,1:array} [그 달의 줄, 아직 정산에 안 들어간 줄]. applied = 들어감, settled = 그 정산(예전에 정산서에 바로 넣은 것은 null) */
    public static function month(string $ym, int $own = 0): array
    {
        $rows = $wait = [];
        $used = array_filter(self::used(), fn($s) => $s['id'] !== $own);
        $closed = [];
        $receipts = Receipts::counts();
        foreach (Db::all('SELECT e.*, l.id AS live, u.name AS created_name FROM settlement_extras e LEFT JOIN settlement_doc_lines l ON l.id = e.line_id LEFT JOIN users u ON u.id = e.created_by
            WHERE e.ym = ? OR l.id IS NULL ORDER BY e.ym DESC, e.id DESC', [$ym]) as $r) {
            $v = ['id' => (int)$r['id'], 'src' => $r['fault_id'] !== null ? 'fault' : (($r['fixed_bill_id'] ?? null) !== null ? 'fixed' : 'extra'), 'fault_id' => $r['fault_id'] === null ? null : (int)$r['fault_id'], 'state' => self::stateOf($r, $used, $closed), 'applied' => $r['live'] !== null || isset($used[$r['id']]), 'settled' => $used[$r['id']] ?? null, 'removed' => $r['line_id'] !== null && $r['live'] === null && !isset($used[$r['id']]),
                'qty' => $r['qty'] === null ? null : (float)$r['qty'], 'unit_price' => $r['unit_price'] === null ? null : (float)$r['unit_price'], 'memo' => $r['memo'], 'created_name' => $r['created_name'],
                'chain_id' => $r['chain_id'] === null ? null : (int)$r['chain_id'], 'tier' => $r['tier'] === null ? null : (int)$r['tier'], 'open' => self::isOpen($r), 'minus' => (bool)$r['minus'], 'box' => $r['receipt_box'] === null ? null : (int)$r['receipt_box'], 'receipts' => $receipts[$r['receipt_box'] ?? 0] ?? 0] + array_intersect_key($r, self::SHEET) + self::line($r);
            if (!$v['applied']) {
                $wait[] = $v;
            }
            if ($r['ym'] === $ym) {
                $rows[] = $v;
            }
        }
        foreach (Db::all('SELECT l.*, u.name AS created_name FROM settlement_doc_lines l LEFT JOIN users u ON u.id = l.created_by WHERE l.ym = ? AND NOT EXISTS (SELECT 1 FROM settlement_extras e WHERE e.line_id = l.id) ORDER BY l.id DESC', [$ym]) as $r) {
            $rows[] = ['id' => null, 'src' => 'doc', 'fault_id' => null, 'applied' => true, 'settled' => null, 'removed' => false, 'qty' => null, 'unit_price' => null, 'memo' => null, 'created_name' => $r['created_name']] + self::line($r);
        }
        return [$rows, $wait];
    }

    /** 단가 없이 등록만 한 줄 (ExtraNotes). 담당자가 단가를 적어야 정산에 들어감 */
    public static function isOpen(array $r): bool
    {
        return $r['unit_price'] === null && (float)$r['amount'] === 0.0 && $r['fault_id'] === null && $r['fixed_bill_id'] === null;
    }

    /** 정산 검증의 기타 정산에 넣은 추가 정산 줄 => 그 정산 @return array<int,array{id:int,ym:string,status:string}> */
    public static function used(): array
    {
        $out = [];
        foreach (Db::all("SELECT r.data, s.id, s.ym, s.status FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE r.section = 'etc' AND r.data LIKE '%\"from_extras\"%'") as $r) {
            foreach ((json_decode($r['data'], true) ?: [])['from_extras'] ?? [] as $n) {
                $out[(int)$n] = ['id' => (int)$r['id'], 'ym' => $r['ym'], 'status' => $r['status']];
            }
        }
        return $out;
    }

    /** 목록에 적는 정산 상태 (2027-01-02 사용자): none 정산미처리, draft 정산처리, confirmed 정산확정. 예전에 정산서에 바로 넣은 줄은 그 달 정산을 마감했으면 확정으로 봄 */
    private static function stateOf(array $r, array $used, array &$closed): string
    {
        if ($r['live'] === null) {
            return !isset($used[$r['id']]) ? 'none' : ($used[$r['id']]['status'] === 'confirmed' ? 'confirmed' : 'draft');
        }
        $closed[$r['ym']] ??= Closing::of($r['ym']);
        return isset($closed[$r['ym']][Calc::plain($r['customer_name'])]) ? 'confirmed' : 'draft';
    }

    /** 정산에 들어간 줄의 상태 @return array<int,string> id => in 정산서에 넣었거나 확정한 정산 / draft 확정 전 */
    public static function done(): array
    {
        return array_fill_keys(array_map('intval', array_column(Db::all('SELECT e.id FROM settlement_extras e JOIN settlement_doc_lines l ON l.id = e.line_id'), 'id')), 'in')
            + array_map(fn($s) => $s['status'] === 'confirmed' ? 'in' : 'draft', self::used());
    }

    /**
     * 정산 검증에서 처리할 건. $own = 고치고 있는 정산: 거기 넣은 것도 함께(화면에서 빼면 다시 고를 수 있게). 한 건의 단계를 묶고, 단계를 안 적은 협력사 줄은 계약의 단계에 둠. 귀책은 고객사 줄과 협력사 줄이 한 건
     * @return array<array{ids:int[],ym:string,customer:string,src:string,item:string,levels:array<array{tier:int,party_name:string,unit_price:?int}>,...}>
     */
    public static function pending(int $own = 0): array
    {
        $contracts = self::contracts();
        $by = [];
        foreach (array_reverse(self::month('', $own)[1]) as $e) {
            $by[$e['chain_id'] !== null ? "c{$e['chain_id']}" : ($e['fault_id'] !== null ? "f{$e['fault_id']}|{$e['ym']}|{$e['item']}" : "e{$e['id']}")][] = $e;
        }
        return array_values(array_map(function (array $list) use ($contracts): array {
            $e = $list[0];
            $c = $contracts[$e['customer_name']] ?? null;
            $qty = $e['qty'] ?? 1.0;
            $sum = array_sum(array_column($list, 'amount'));
            $ids = array_column($list, 'id');
            $levels = [0 => ['tier' => 0, 'party_name' => $c['contractor'] ?? '', 'unit_price' => null]]; // 고객사에 청구하지 않는 건은 계약사 단가가 비어 있음
            if ($e['open']) { // 단가 없이 등록만 한 건: 계약에 정한 구조로 채우고 단가는 담당자가 적음
                foreach (self::chainOf($c) as $i => $n) {
                    $levels[$i] = ['tier' => $i, 'party_name' => $n, 'unit_price' => null];
                }
                $list = [];
            }
            foreach ($list as $x) {
                $tier = $x['tier'] ?? ($x['party_role'] === 'customer' ? 0 : self::tierOf(($c['tiers'] ?? []) + (isset($c['etc']) ? ['etc' => $c['etc']['tiers']] : []), $x['party_name']));
                while ($tier && isset($levels[$tier]) && $tier < \App\Modules\Contract\ContractController::TIERS) {
                    $tier++;
                }
                $levels[$tier] = ['tier' => $tier, 'party_name' => $x['party_name'], 'unit_price' => (int)abs($x['unit_price'] ?? $x['amount'])];
            }
            ksort($levels);
            return ['ids' => $ids, 'box' => $e['box'], 'receipts' => $e['receipts'], 'open' => $e['open'], 'ym' => $e['ym'], 'customer' => $e['customer_name'], 'src' => $e['src'], 'item' => $e['item'], 'date' => $e['item_date'], 'recipient' => $e['recipient'], 'goods' => $e['goods'], 'remark' => $e['remark'], 'note' => $e['note'], 'memo' => $e['memo'], 'by' => $e['created_name'],
                'qty' => $qty, 'sign' => $sum < 0 || $e['minus'] ? 'minus' : 'plus', 'levels' => array_values($levels)];
        }, $by));
    }

    /** 계약에서 이 협력사가 맡은 단계. 없으면 1차 */
    private static function tierOf(array $tiers, string $name): int
    {
        foreach ($tiers as $list) {
            foreach ($list as $i => $n) {
                if ($n !== null && Calc::plain($n) === Calc::plain($name)) {
                    return $i + 1;
                }
            }
        }
        return 1;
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
        $rows = $this->chain($req->input());
        return ['id' => Db::transaction(fn() => self::insert($rows, ['created_by' => Auth::id(), 'receipt_box' => Receipts::claim($req->input()['box'] ?? null)], 'create'))];
    }

    public function update(Request $req): array
    {
        self::guard();
        $in = $req->input();
        Db::transaction(function () use ($req, $in) {
            $old = self::own($this->waiting($req->id()));
            if ($old['fault_id'] === null) { // 단계가 늘거나 줄 수 있어 묶음을 통째로 바꿈
                $all = $this->mates($old);
                Closing::assertOpen($old['ym'], $old['customer_name']);
                $rows = $this->chain($in, $all);
                Db::query('DELETE FROM settlement_extras WHERE id IN (' . implode(',', array_map('intval', array_column($all, 'id'))) . ')');
                self::insert($rows, ['receipt_box' => $old['receipt_box'], 'created_by' => $old['created_by'], 'created_at' => $old['created_at'], 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], 'update', $all);
                return;
            }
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
            foreach ($this->mates($old) as $r) {
                Db::query('DELETE FROM settlement_extras WHERE id = ?', [$r['id']]);
                Audit::log('settlement', 'extra', (int)$r['id'], 'delete', $r);
            }
        });
        return ['ok' => true];
    }

    /** 정산서에서 빼기 */
    public function unapply(Request $req): array
    {
        self::guard();
        Db::transaction(function () use ($req) {
            $one = $this->lock($req->id());
            foreach ($one['chain_id'] === null ? [$one] : Db::all('SELECT * FROM settlement_extras WHERE chain_id = ? ORDER BY tier FOR UPDATE', [$one['chain_id']]) as $r) {
                if ($r['line_id'] === null) {
                    continue;
                }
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
            Db::value('SELECT receipt_box FROM settlement_extras LIMIT 1'); // 200
            Db::value('SELECT 1 FROM fault_cases LIMIT 1');
        } catch (\PDOException $e) {
            if (in_array($e->getCode(), ['42S02', '42S22'], true)) {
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

    /** 이 고객사의 기타 정산을 처음 채울 계약사와 1차부터의 협력사. 계약에 정한 기타 정산 기본 구조, 없으면 계약 첫 항목의 구조 @return array<int,string> 단계 => 업체 */
    public static function usual(string $customer): array
    {
        return self::chainOf(self::contracts()[$customer] ?? null);
    }

    private static function chainOf(?array $c): array
    {
        if (!$c) {
            return [];
        }
        $out = [];
        foreach (isset($c['etc']) ? [$c['etc']['contractor'], ...$c['etc']['tiers']] : [$c['contractor'], ...(array_values($c['tiers'])[0] ?? [])] as $i => $n) {
            if ($n !== null && $n !== '' && !in_array($n, $out, true)) { // 같은 업체가 두 단계면 위 단계만
                $out[$i] = $n;
            }
        }
        return $out;
    }

    /** 고객사 → 가장 최근 계약의 계약사와 협력사. etc = 기타 정산 기본 구조 (2027-01-02 사용자). 계약이 여러 건이면 그것을 정한 계약의 것, 시작한 계약 먼저 */
    private static function contracts(): array
    {
        $out = [];
        foreach (Db::all('SELECT c.id, c.customer_name, c.contract_name, c.start_date, c.status, s.section, s.tier1_name, s.tier2_name, s.tier3_name, s.tier4_name, s.tier5_name FROM contracts c LEFT JOIN contract_sections s ON s.contract_id = c.id ORDER BY c.start_date DESC, c.id DESC, s.id') as $r) {
            $o = &$out[$r['customer_name']];
            $o ??= ['id' => $r['id'], 'contractor' => $r['contract_name'], 'partners' => [], 'tiers' => []];
            if ($r['section'] === 'etc') {
                $wait = $r['start_date'] > date('Y-m-d');
                if ($r['status'] !== 'ended' && (!isset($o['etc']) || ($o['etc']['wait'] && !$wait))) {
                    $o['etc'] = ['contractor' => $r['contract_name'], 'wait' => $wait, 'tiers' => array_map(fn($i) => $r["tier{$i}_name"], range(1, \App\Modules\Contract\ContractController::TIERS))];
                }
                unset($o);
                continue;
            }
            if ($o['id'] === $r['id']) {
                $tiers = array_map(fn($i) => $r["tier{$i}_name"], range(1, \App\Modules\Contract\ContractController::TIERS));
                if ($r['section'] !== null) { // 처음에 채울 하불 구조. 계약은 항목마다 구조가 다를 수 있음
                    $o['tiers'][$r['section']] = $tiers;
                }
                foreach (range(1, \App\Modules\Contract\ContractController::TIERS) as $i) {
                    if ($r["tier{$i}_name"] !== null && !in_array($r["tier{$i}_name"], $o['partners'], true)) {
                        $o['partners'][] = $r["tier{$i}_name"];
                    }
                }
            }
            unset($o);
        }
        // 거래처에 적은 이름이 계약의 이름과 띄어쓰기나 (주)만 다르면 같은 고객사로 봄 (2027-01-02: 기타 정산 창의 계약사가 비어 나옴)
        $plain = [];
        foreach ($out as $n => $c) {
            $plain[Calc::plain((string)$n)] ??= $c;
        }
        foreach (array_column(Db::all("SELECT COALESCE(NULLIF(short_name, ''), name) AS n FROM partners WHERE is_customer = 1 UNION SELECT customer_name FROM settlement_extras UNION SELECT DISTINCT customer_name FROM partner_settlement_rows"), 'n') as $n) {
            $n = (string)$n;
            if (!isset($out[$n]) && isset($plain[Calc::plain($n)])) {
                $out[$n] = $plain[Calc::plain($n)];
            }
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

    /**
     * 한 건의 단계마다 저장할 줄. levels = [{tier: 0 계약사 | 1~5차, party_name, unit_price}]. levels 가 없으면 예전처럼 한 줄
     * @param array $old 고치기 전의 줄들 @return array[]
     */
    private function chain(array $in, array $old = []): array
    {
        if (!isset($in['levels'])) {
            return [$this->data($in, $old[0] ?? null) + ['tier' => null]];
        }
        $levels = [];
        foreach (is_array($in['levels']) ? $in['levels'] : [] as $l) {
            $tier = is_array($l) && is_numeric($l['tier'] ?? null) ? (int)$l['tier'] : -1;
            if ($tier < 0 || $tier > \App\Modules\Contract\ContractController::TIERS || isset($levels[$tier])) {
                throw HttpException::validation(['levels' => '하불 구조의 단계가 올바르지 않습니다. 새로 고쳐 주세요.']);
            }
            $levels[$tier] = $l;
        }
        ksort($levels);
        if (!$levels) {
            throw HttpException::validation(['levels' => '계약사나 협력사를 한 곳 이상 골라 주세요.']);
        }
        $rows = $seen = [];
        foreach ($levels as $tier => $l) {
            $name = $tier ? "{$tier}차 협력사" : '계약사';
            $was = array_values(array_filter($old, fn($r) => $r['tier'] !== null && (int)$r['tier'] === $tier))[0] ?? null;
            if (Input::str($l, 'party_name', 100) === null) {
                throw HttpException::validation(['levels' => "{$name}를 골라 주세요. 없는 단계면 금액도 비워 주세요."]);
            }
            if (!self::whole($l, 'unit_price')) {
                throw HttpException::validation(['levels' => "{$name}의 단가를 적어 주세요. 정산하지 않는 단계면 업체도 비워 주세요."]);
            }
            $row = $this->data(['party_role' => $tier ? 'partner' : 'customer', 'party_name' => $l['party_name'], 'unit_price' => $l['unit_price']] + $in, $was ?? ($old ? ['fault_id' => null, 'customer_name' => $old[0]['customer_name'], 'party_name' => $old[0]['party_name']] : null));
            $key = Calc::plain($row['party_name']);
            if (isset($seen[$key])) {
                throw HttpException::validation(['levels' => "{$row['party_name']}이(가) 두 단계에 있습니다. 한 업체는 한 단계에만 넣을 수 있습니다."]);
            }
            $seen[$key] = true;
            $rows[] = $row + ['tier' => $tier];
        }
        return $rows;
    }

    /** @param array $old 바꾸기 전의 줄들 (이력) @return int 첫 줄 id */
    public static function insert(array $rows, array $by, string $action, array $old = []): int
    {
        Closing::assertOpen($rows[0]['ym'], $rows[0]['customer_name']);
        $first = null;
        foreach ($rows as $r) {
            $id = Db::insert('settlement_extras', $r + $by + ['chain_id' => $first]);
            $first ??= $id;
        }
        if (count($rows) > 1) {
            Db::update('settlement_extras', ['chain_id' => $first], $first);
        }
        Audit::log('settlement', 'extra', $first, $action, $old ? ['before' => $old, 'after' => $rows] : $rows);
        return $first;
    }

    /** 같은 건의 모든 단계 (잠금). 하나라도 이미 정산에 들어갔으면 거절 */
    private function mates(array $r): array
    {
        return $r['chain_id'] === null ? [$r] : array_map(fn($m) => $this->waiting((int)$m['id']), Db::all('SELECT id FROM settlement_extras WHERE chain_id = ? ORDER BY tier FOR UPDATE', [$r['chain_id']]));
    }

    private function data(array $in, ?array $old = null): array
    {
        $data = $this->target($old && $old['fault_id'] !== null ? ['customer_name' => $old['customer_name'], 'party_role' => $old['party_role']] + ($old['party_role'] === 'partner' ? ['party_name' => $old['party_name']] : []) + $in : $in, 'party_name', $old ?? []);
        $data += ['section' => (string)($in['section'] ?? ''), 'item' => Input::str($in, 'item', 50), 'note' => Input::str($in, 'note', 200), 'memo' => Input::str($in, 'memo', 500),
            'item_date' => self::date($in, 'item_date'), 'recipient' => Input::str($in, 'recipient', 100), 'goods' => Input::str($in, 'goods', 200), 'remark' => Input::str($in, 'remark', 200)];
        if (!isset(Documents::FORM[$data['section']])) {
            throw HttpException::validation(['section' => '구분을 골라 주세요.']);
        }
        Input::required($data, ['item' => '내역']);
        if ($old && $old['fault_id'] !== null) {
            return $data; // 금액은 귀책 건에서 정함
        }
        $qty = self::qty($in);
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

    public static function qty(array $in): string
    {
        $qty = str_replace([',', ' '], '', is_scalar($in['qty'] ?? null) ? (string)$in['qty'] : '');
        if (!preg_match('/^\d{1,7}(\.\d{1,2})?$/', $qty) || (float)$qty <= 0) {
            throw HttpException::validation(['qty' => '수량을 0보다 큰 숫자로 적어 주세요 (소수 둘째 자리까지).']);
        }
        return $qty;
    }

    private function lock(int $id): array
    {
        return Db::one('SELECT * FROM settlement_extras WHERE id = ? FOR UPDATE', [$id]) ?? throw new HttpException(404, '이미 삭제한 줄입니다. 새로 고쳐 주세요.');
    }

    /** 고정비에서 넘어온 줄(전표비·매출)은 고정비 관리에서만 고침 */
    private static function own(array $r): array
    {
        if (($r['fixed_bill_id'] ?? null) !== null) {
            throw new HttpException(409, '고정비 관리에서 넘어온 줄입니다. 고정비 관리에서 고친 뒤 다시 넘겨 주세요.');
        }
        return $r;
    }

    /** 아직 정산에 없는 줄 */
    private function waiting(int $id): array
    {
        $r = $this->lock($id);
        if ($r['line_id'] !== null && Db::value('SELECT id FROM settlement_doc_lines WHERE id = ?', [$r['line_id']])) {
            throw new HttpException(409, '이미 정산서에 들어간 줄입니다. [정산서에서 빼기]를 먼저 눌러 주세요.');
        }
        if ($u = self::used()[$id] ?? null) {
            throw new HttpException(409, (int)substr($u['ym'], 5) . '월 기타 정산에 넣은 건입니다. 정산 검증의 그 정산에서 먼저 빼 주세요.');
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
