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

/**
 * 고정비의 매출(고객사 청구)과 지급 주체 (1-2 사용자).
 *  - 매입은 업체 정산서(fixed_cost_lines), 매출은 그 비용을 고객사에 청구하는 줄(fixed_cost_sales). 파레트 출고의 전표비(FixedMoves)도 매출에 더해 보여 줌
 *  - 손익에는 여기 금액이 바로 들어가지 않음: 추가 정산으로 넘긴 것을 정산 검증에서 기타 정산으로 처리하고 확정할 때 한 번만 매출이 됨 (매입은 확정한 고정비로 한 번)
 *  - 매출은 매입을 확정하거나 지급한 뒤에도 고칠 수 있음. 금액은 계약 조회 권한이 있는 직원만 봄
 */
class FixedSales
{
    private const MAX_ROWS = 100;

    /** 고정비 창에 보낼 것 @param ?array $b 저장한 달이면 그 줄 */
    public static function show(?array $b, int $pid, string $ym): array
    {
        $price = Auth::can('contract.view');
        $was = Db::one("SELECT payer FROM fixed_cost_bills WHERE partner_id = ? AND payer IS NOT NULL ORDER BY ym < ? DESC, ABS(DATEDIFF(CONCAT(ym, '-01'), ?)) LIMIT 1", [$pid, $ym, "$ym-01"]);
        $out = ['payer' => $b['payer'] ?? null, 'payer_last' => $was['payer'] ?? null,
            'payers' => array_values(array_unique([...array_column(Db::all('SELECT payer AS n, COUNT(*) AS c FROM fixed_cost_bills WHERE payer IS NOT NULL GROUP BY payer ORDER BY c DESC, payer'), 'n'),
                ...array_column(Db::all("SELECT DISTINCT COALESCE(NULLIF(short_name, ''), name) AS n FROM partners WHERE status = 'active' ORDER BY 1"), 'n')])),
            'can_sale' => $price, 'can_send' => $price && Auth::can('fixed.edit') && Auth::can('settle.edit') && Auth::can('contract.cost')];
        if (!$price) {
            return $out;
        }
        $prev = Db::one('SELECT id, ym FROM fixed_cost_bills b WHERE partner_id = ? AND ym < ? AND EXISTS (SELECT 1 FROM fixed_cost_sales s WHERE s.bill_id = b.id) ORDER BY ym DESC LIMIT 1', [$pid, $ym]);
        return $out + ['sales' => $b ? self::rows((int)$b['id']) : [], 'sales_prev' => $prev ? ['ym' => $prev['ym'], 'rows' => self::rows((int)$prev['id'])] : null,
            'fee_sale' => $b ? self::fees([(int)$b['id']])[(int)$b['id']] ?? 0 : 0, 'sale_sent' => $b ? self::sent((int)$b['id'], 1) : ['n' => 0, 'won' => 0, 'live' => 0],
            'customers' => array_values(array_map('strval', SettlementController::customers())), 'parties' => (object)self::parties(),
            'contractors' => array_column(Db::all("SELECT contract_name AS n FROM contracts UNION SELECT contract_name FROM quotes WHERE status IN ('won', 'sent') ORDER BY 1"), 'n')];
    }

    /** 확정한 뒤에도 쓰는 저장 {version, payer, sales} */
    public function save(Request $req): array
    {
        $in = $req->input();
        $version = Db::transaction(function () use ($req, $in) {
            $b = self::find($req->id(), (int)($in['version'] ?? 0));
            $data = self::payer($in, $b);
            if ($b['confirmed_at'] && ($data['payer'] ?? null) === null) {
                throw HttpException::validation(['payer' => '지급 주체를 적어 주세요.']);
            }
            $v = (int)$b['version'] + 1;
            Db::update('fixed_cost_bills', $data + ['version' => $v, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$b['id']);
            $sales = self::store((int)$b['id'], $in);
            Audit::log('settlement', 'fixed_cost', (int)$b['id'], 'sales', ['ym' => $b['ym'], 'partner' => $b['partner_name'], 'payer' => [$b['payer'], $data['payer'] ?? null]] + $sales);
            return $v;
        });
        return ['version' => $version];
    }

    /** 저장한 매출 줄마다 추가 정산 한 줄. 이미 넘긴 것은 바꿈. 매출을 모두 지웠으면 넘긴 것도 지움 */
    public function send(Request $req): array
    {
        foreach (['fixed.edit', 'contract.view', 'contract.cost'] as $p) {
            Auth::require($p);
        }
        ExtraController::ready();
        return Db::transaction(function () use ($req) {
            $b = self::find($req->id(), (int)($req->input()['version'] ?? 0));
            $id = (int)$b['id'];
            $rows = array_filter(self::rows($id), fn($r) => $r['amount'] !== 0);
            if (!$rows && !self::sent($id, 1)['n']) {
                throw new HttpException(422, '고객사에 청구할 매출이 없습니다.');
            }
            self::clear($id, 1);
            foreach ($rows as $r) {
                if ($r['party'] === '') {
                    throw HttpException::validation(['sales' => $r['customer'] . ': 계약사(고객사에 청구하는 곳)를 골라 주세요.']);
                }
                Closing::assertOpen($b['ym'], $r['customer']);
                // 고객사 문서로 가는 줄이라 매입 업체와 매입 금액은 넣지 않음
                $data = ['ym' => $b['ym'], 'customer_name' => $r['customer'], 'party_name' => $r['party'], 'party_role' => 'customer', 'section' => 'etc', 'item' => $r['item'], 'qty' => $r['qty'], 'unit_price' => $r['price'], 'amount' => $r['amount'],
                    'note' => $r['note'] === '' ? null : $r['note'], 'fixed_bill_id' => $id, 'fixed_sale' => 1, 'created_by' => Auth::id()];
                Audit::log('settlement', 'extra', Db::insert('settlement_extras', $data), 'create', $data);
            }
            return self::sent($id, 1);
        });
    }

    // ───────── FixedController·FixedMoves 도 씀 ─────────

    /** 저장할 지급 주체. 등록된 거래처 이름만(전에 저장한 이름은 그대로) @return array{payer?: ?string} */
    public static function payer(array $in, ?array $b): array
    {
        return array_key_exists('payer', $in) ? ['payer' => Names::partner(Input::str($in, 'payer', 100), 'payer', '지급 주체', $b['payer'] ?? null)] : ['payer' => $b['payer'] ?? null];
    }

    /** 매출 줄을 통째로 바꿈. 금액을 볼 수 없는 직원이 저장하면 건드리지 않음 @return array 이력에 남길 것 */
    public static function store(int $bill, array $in): array
    {
        if (!array_key_exists('sales', $in) || !Auth::can('contract.view')) {
            return [];
        }
        $before = self::rows($bill);
        $rows = self::validate($in['sales'], array_column($before, 'customer'));
        if (array_map(fn($r) => [$r['customer_name'], (string)$r['party_name'], $r['item'], $r['qty'], $r['price'], (string)$r['note']], $rows) === array_map(fn($r) => [$r['customer'], $r['party'], $r['item'], $r['qty'], $r['price'], $r['note']], $before)) {
            return [];
        }
        Db::query('DELETE FROM fixed_cost_sales WHERE bill_id = ?', [$bill]);
        foreach ($rows as $i => $r) {
            Db::insert('fixed_cost_sales', ['bill_id' => $bill, 'sort' => $i] + $r);
        }
        return ['sales' => $rows, 'sales_before' => $before];
    }

    /** 넘긴 줄 지우기. $sale 1 = 매출 표, 0 = 파레트 전표비. 정산서에 들어간 것이 있거나 그 고객사를 마감했으면 거절 */
    public static function clear(int $bill, int $sale): void
    {
        $list = Db::all('SELECT id, ym, customer_name FROM settlement_extras WHERE fixed_bill_id = ? AND fixed_sale = ? FOR UPDATE', [$bill, $sale]);
        if ($list && array_intersect_key(ExtraController::done(), array_column($list, null, 'id'))) {
            throw new HttpException(409, '이미 고객사 정산에 들어간 ' . ($sale ? '고정비 매출이' : '전표비가') . ' 있습니다. 정산 검증의 기타 정산에서 빼거나, 예전에 정산서에 넣은 것이면 추가 정산 관리에서 [정산서에서 빼기]를 먼저 눌러 주세요.');
        }
        if ($list) {
            Closing::assertOpen($list[0]['ym'], ...array_values(array_unique(array_column($list, 'customer_name'))));
        }
        Db::query('DELETE FROM settlement_extras WHERE fixed_bill_id = ? AND fixed_sale = ?', [$bill, $sale]);
    }

    /** @return array{n:int,won:int,live:int} 넘긴 줄 수, 금액, 그 가운데 정산에 넣은 줄 수 */
    public static function sent(int $bill, int $sale): array
    {
        $won = array_column(Db::all('SELECT id, amount FROM settlement_extras WHERE fixed_bill_id = ? AND fixed_sale = ?', [$bill, $sale]), 'amount', 'id');
        return ['n' => count($won), 'won' => (int)array_sum($won), 'live' => $won ? count(array_intersect_key($won, ExtraController::done())) : 0];
    }

    /** 고정비마다 매출 합계와 넘긴 상태 @return array<int, array{won:int, state:string}> state: '' 매출 없음 / wait 넘기기 전 / sent 정산 검증에서 처리 전 / done 정산에 넣음 */
    public static function totals(array $ids): array
    {
        if (!$ids || !Auth::can('contract.view')) {
            return [];
        }
        $in = implode(',', array_map('intval', $ids));
        $out = array_fill_keys($ids, 0);
        foreach (Db::all("SELECT bill_id, SUM(amount) AS won FROM fixed_cost_sales WHERE bill_id IN ($in) GROUP BY bill_id") as $r) {
            $out[(int)$r['bill_id']] += (int)$r['won'];
        }
        foreach (self::fees($ids) as $id => $won) {
            $out[$id] += $won;
        }
        $sent = [];
        $done = ExtraController::done();
        foreach (Db::all("SELECT id, fixed_bill_id, amount FROM settlement_extras WHERE fixed_bill_id IN ($in)") as $r) {
            $x = &$sent[(int)$r['fixed_bill_id']];
            $x = [($x[0] ?? 0) + (int)$r['amount'], ($x[1] ?? 0) + (isset($done[$r['id']]) ? (int)$r['amount'] : 0)];
            unset($x);
        }
        return array_combine($ids, array_map(function ($id) use ($out, $sent) {
            [$won, [$got, $live]] = [$out[$id], $sent[$id] ?? [0, 0]];
            return ['won' => $won, 'state' => !$won && !$got ? '' : ($won !== $got ? 'wait' : ($won === $live ? 'done' : 'sent'))];
        }, $ids));
    }

    /** 파레트 출고 내역에서 저장한 고객사 청구(전표비) 합계 @return array<int, int> */
    private static function fees(array $ids): array
    {
        $in = implode(',', array_map('intval', $ids));
        $prices = [];
        foreach (Db::all("SELECT id, charge FROM fixed_cost_bills WHERE id IN ($in) AND charge IS NOT NULL") as $b) {
            $prices[(int)$b['id']] = json_decode((string)$b['charge'], true)['prices'] ?? [];
        }
        $out = [];
        foreach ($prices ? Db::all("SELECT bill_id, customer_name, qty FROM fixed_cost_moves WHERE bill_id IN ($in) AND kind = 'out' AND customer_name IS NOT NULL AND customer_name <> '-'") : [] as $m) {
            foreach (json_decode($m['qty'], true) ?: [] as $t => $n) {
                $out[(int)$m['bill_id']] = ($out[(int)$m['bill_id']] ?? 0) + (int)$n * (int)($prices[(int)$m['bill_id']][$m['customer_name']][$t] ?? 0);
            }
        }
        return $out;
    }

    /** 고객사마다 청구하는 곳: 최근 계약의 계약사, 없으면 견적의 계약사 @return array<string, string> */
    public static function parties(): array
    {
        $out = [];
        foreach (["SELECT customer_name, party_name AS n FROM settlement_extras WHERE party_role = 'customer' AND fixed_bill_id IS NOT NULL ORDER BY id",
            "SELECT customer_name, contract_name AS n FROM quotes WHERE status IN ('won', 'sent') ORDER BY quote_date, id",
            'SELECT customer_name, contract_name AS n FROM contracts ORDER BY start_date, id'] as $sql) {
            foreach (Db::all($sql) as $r) {
                $out[$r['customer_name']] = $r['n'];
            }
        }
        return $out;
    }

    // ───────── 도우미 ─────────

    private static function rows(int $bill): array
    {
        return array_map(fn($r) => ['customer' => $r['customer_name'], 'party' => (string)$r['party_name'], 'item' => $r['item'], 'qty' => (float)$r['qty'], 'price' => (int)$r['price'], 'amount' => (int)$r['amount'], 'note' => (string)$r['note']],
            Db::all('SELECT * FROM fixed_cost_sales WHERE bill_id = ? ORDER BY sort, id', [$bill]));
    }

    private static function validate($list, array $was): array
    {
        $list = is_array($list) ? array_values($list) : [];
        if (count($list) > self::MAX_ROWS) {
            throw HttpException::validation(['sales' => '매출은 ' . self::MAX_ROWS . '행까지 적을 수 있습니다.']);
        }
        $known = [];
        foreach ([...array_map('strval', SettlementController::customers()), ...$was] as $n) {
            $known[Calc::plain($n)] = $n;
        }
        $clean = fn($v) => str_replace([',', ' ', '원'], '', is_scalar($v) ? (string)$v : '');
        $out = [];
        foreach ($list as $i => $r) {
            $r = is_array($r) ? array_filter($r, 'is_scalar') : [];
            $at = '매출 ' . ($i + 1) . '번째 행: ';
            $bad = fn(string $m) => HttpException::validation(['sales' => $at . $m]);
            [$name, $item, $price, $qty] = [Input::str($r, 'customer', 100), Input::str($r, 'item', 50), $clean($r['price'] ?? ''), $clean($r['qty'] ?? '')];
            if ($name === null && $item === null && $price === '') {
                continue; // 빈 행
            }
            $name = $known[Calc::plain((string)$name)] ?? throw $bad($name === null ? '청구할 고객사를 적어 주세요.' : "\"$name\"은(는) 등록된 고객사가 아닙니다. 거래처 관리에 먼저 등록해 주세요.");
            if ($item === null) {
                throw $bad('품목명을 적어 주세요. 고객사 정산서에 나가는 이름입니다.');
            }
            if (!preg_match('/^-?\d{1,11}$/D', $price)) {
                throw $bad($price === '' ? '청구 단가를 적어 주세요.' : '청구 단가는 원 단위 숫자로 적어 주세요.');
            }
            if ($qty !== '' && !preg_match('/^\d{1,9}(\.\d{1,2})?$/D', $qty)) {
                throw $bad('수량은 숫자로 적어 주세요. 소수는 둘째 자리까지입니다.');
            }
            $n = $qty === '' ? 1.0 : (float)$qty;
            if (abs((int)$price * $n) >= 1e12) {
                throw $bad('금액이 너무 큽니다. 단가와 수량을 확인해 주세요.');
            }
            $out[] = ['customer_name' => $name, 'party_name' => Input::str($r, 'party', 100), 'item' => $item, 'qty' => $n, 'price' => (int)$price, 'amount' => FixedMath::line((float)$price, $n, 'add')[0], 'note' => Input::str($r, 'note', 200)];
        }
        return $out;
    }

    private static function find(int $id, int $version): array
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        $b = Db::one('SELECT * FROM fixed_cost_bills WHERE id = ? FOR UPDATE', [$id]) ?: throw new HttpException(404, '없는 고정비입니다.');
        if (!array_key_exists('payer', $b)) { // 업로드 뒤 setup.php(195) 전
            throw new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.');
        }
        if ($version !== (int)$b['version']) {
            throw new HttpException(409, '다른 직원이 먼저 고쳤습니다. 닫았다가 다시 열어 확인해 주세요.');
        }
        return $b;
    }
}
