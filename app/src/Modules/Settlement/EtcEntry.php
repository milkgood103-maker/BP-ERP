<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Contract\ContractController;
use App\Modules\Core\Names;

/**
 * 기타 정산을 파일 없이 적어서 만들기 (2027-01-02 사용자 "기타정산을 정산검증에서 만들수가 없는데").
 * 기타 정산은 계약구조가 매번 바뀌므로 줄마다 계약사와 1~5차, 단계별 단가를 data.chain 에 적음 [{level, name, unit, amount}]. 금액은 계약을 보지 않고 이 값 그대로(Calc::row).
 * 직원이 추가 정산 관리와 비품 구매에 적은 것을 담당자가 여기서 기타 정산으로 처리함 (2027-01-02 사용자). 어느 건인지 data.from_extras(추가 정산 줄 id들)·data.supply(비품 id)에 남겨 한 번만 들어가고, 확정하면 정산서와 손익에 들어감
 */
final class EtcEntry
{
    private const FILE = '직접 적은 기타 정산';

    /** ?ym&customer 이 달에 직접 적어 만든 정산의 줄 (고치기), 추가 정산 건수 */
    public function show(Request $req): array
    {
        SettlementController::guard();
        $ym = SettlementController::ym($req->query('ym'));
        $customer = (string)$req->query('customer');
        $made = null;
        $items = [];
        foreach (self::mine($ym, $customer) as $r) {
            $made ??= ['id' => (int)$r['sid'], 'status' => $r['status']];
            if ($made['id'] === (int)$r['sid']) {
                $items[] = ['id' => (int)$r['id']] + (json_decode($r['data'], true) ?: []);
                $items[array_key_last($items)] += self::receipt(end($items));
            }
        }
        ExtraController::ready();
        return ['made' => $made, 'items' => $items, 'supplies' => self::supplies($ym, $customer, $made['id'] ?? 0), 'supply_line' => (bool)Db::value("SELECT id FROM settlement_doc_lines WHERE ym = ? AND customer_name = ? AND party_role = 'customer' AND item LIKE '%비품%' LIMIT 1", [$ym, $customer]), 'extras' => self::extras($ym, $customer, $made['id'] ?? 0),
            'lines' => (int)Db::value('SELECT COUNT(DISTINCT COALESCE(e.chain_id, e.id)) FROM settlement_extras e JOIN settlement_doc_lines l ON l.id = e.line_id WHERE e.ym = ? AND e.customer_name = ?', [$ym, $customer])];
    }

    /** 그 줄의 영수증 묶음과 개수. 추가 정산에서 온 줄은 추가 정산의 것 */
    private static function receipt(array $d): array
    {
        $box = $d['box'] ?? null;
        if (!empty($d['from_extras'])) {
            $box = Db::value('SELECT receipt_box FROM settlement_extras WHERE id IN (' . implode(',', array_map('intval', $d['from_extras'])) . ') AND receipt_box IS NOT NULL LIMIT 1');
        }
        return $box ? ['box' => (int)$box, 'receipts' => (int)Db::value('SELECT COUNT(*) FROM settlement_receipts WHERE box_id = ?', [$box])] : ['receipts' => 0];
    }

    /** 직원이 적은 것 가운데 이 달 기타 정산으로 처리할 건을 모두 (정산 검증 목록) ?ym. older = 지난 달에 남은 추가 정산 */
    public function waiting(Request $req): array
    {
        SettlementController::guard();
        $ym = SettlementController::ym($req->query('ym'));
        $items = $older = [];
        if (Auth::can('contract.cost')) {
            ExtraController::ready();
            foreach (ExtraController::pending() as $e) {
                if ($e['ym'] === $ym) {
                    $items[] = ['customer' => $e['customer'], 'src' => $e['src'], 'on' => $e['date'], 'text' => $e['item'], 'sub' => implode(' · ', array_filter([$e['open'] ? '수량 ' . (float)$e['qty'] . ($e['sign'] === 'minus' ? ' (공제)' : '') : null, $e['recipient'], $e['goods'], $e['note'], $e['memo']])), 'by' => $e['by'],
                        'levels' => array_map(fn($l) => ['tier' => $l['tier'], 'name' => $l['party_name'], 'amount' => round($l['unit_price'] * $e['qty']) * ($e['sign'] === 'minus' ? -1 : 1)], array_values(array_filter($e['levels'], fn($l) => $l['unit_price'])))];
                } elseif ($e['ym'] < $ym) {
                    $older[$e['ym']] = ($older[$e['ym']] ?? 0) + 1;
                }
            }
        }
        if (Auth::can('supply.manage')) {
            $used = self::usedSupplies();
            $lines = array_flip(array_map([Calc::class, 'plain'], array_column(Db::all("SELECT DISTINCT customer_name FROM settlement_doc_lines WHERE ym = ? AND party_role = 'customer' AND item LIKE '%비품%'", [$ym]), 'customer_name')));
            foreach (Charges::supplyRows($ym) as $r) {
                if (!isset($used[$r['id']]) && !isset($lines[Calc::plain($r['customer'])])) { // 예전에 정산서에 비품구매로 적은 고객사는 뺌
                    $won = $r['price'] === null ? null : (int)$r['price'] + (int)$r['shipping'];
                    $items[] = ['customer' => $r['customer'], 'src' => 'supply', 'on' => $r['bought_on'], 'text' => $r['item'] . ($r['buy_qty'] === null ? '' : " {$r['buy_qty']}개"), 'sub' => (string)$r['center'], 'by' => null, 'levels' => $won === null ? [] : [['tier' => 0, 'name' => '', 'amount' => $won]]];
                }
            }
        }
        // 비품의 청구처 이름은 띄어쓰기가 다를 수 있어 정산의 고객사 이름으로 맞춤. 없는 이름이면 바로 처리할 수 없음
        $known = [];
        foreach (SettlementController::customers() as $n) {
            $known[Calc::plain($n)] = $n;
        }
        $items = array_map(fn($x) => ['customer' => $known[Calc::plain($x['customer'])] ?? $x['customer'], 'ok' => isset($known[Calc::plain($x['customer'])])] + $x, $items);
        ksort($older);
        return ['ym' => $ym, 'items' => $items, 'older' => (object)$older];
    }

    /** 이 달 이 고객사의 추가 정산 가운데 아직 처리하지 않은 것. */
    private static function extras(string $ym, string $customer, int $own): array
    {
        return array_values(array_filter(ExtraController::pending($own), fn($e) => $e['ym'] === $ym && Calc::plain($e['customer']) === Calc::plain($customer)));
    }

    /**
     * 비품 구매에서 이 고객사에 청구할 건 (2027-01-02 사용자 "비품구매도 가져올수 있게 해줘"). 구매한 달 기준이고 금액 = 물건값 + 배송비. 다른 정산에 넣은 건은 used 로 알림. 비품 금액을 볼 수 없으면 null
     * @return array<array{id:int,on:string,text:string,name:string,qty:?int,center:?string,price:?int,shipping:int,amount:?int,used:?array}>|null
     */
    private static function supplies(string $ym, string $customer, int $own): ?array
    {
        if (!Auth::can('supply.manage')) {
            return null;
        }
        $used = self::usedSupplies();
        $out = [];
        foreach (Charges::supplyRows($ym) as $r) {
            if (Calc::plain($r['customer']) === Calc::plain($customer)) {
                $u = $used[$r['id']] ?? null;
                $out[] = ['id' => (int)$r['id'], 'on' => $r['bought_on'], 'text' => $r['item'] . ($r['buy_qty'] === null ? '' : " {$r['buy_qty']}개"), 'name' => $r['item'], 'qty' => $r['buy_qty'] === null ? null : (int)$r['buy_qty'], 'center' => $r['center'], 'price' => $r['price'] === null ? null : (int)$r['price'], 'shipping' => (int)$r['shipping'], 'amount' => $r['price'] === null ? null : (int)$r['price'] + (int)$r['shipping'],
                    'used' => $u && $u['id'] !== $own ? $u : null];
            }
        }
        return $out;
    }

    /** 정산에 넣은 비품 구매 건 => 그 정산 @return array<int,array{id:int,ym:string,status:string}> */
    public static function usedSupplies(): array
    {
        $out = [];
        foreach (Db::all("SELECT r.data, s.id, s.ym, s.status FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE r.section = 'etc' AND COALESCE(r.resolve_as, '') <> 'exclude' AND r.data LIKE '%\"supply\"%'") as $r) {
            if ($n = (int)((json_decode($r['data'], true) ?: [])['supply'] ?? 0)) {
                $out[$n] = ['id' => (int)$r['id'], 'ym' => $r['ym'], 'status' => $r['status']];
            }
        }
        return $out;
    }

    private static function mine(string $ym, string $customer): array
    {
        return array_values(array_filter(Db::all("SELECT r.id, r.data, s.id AS sid, s.status FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE s.ym = ? AND r.customer_name = ? AND r.section = 'etc' ORDER BY s.id, r.sort", [$ym, $customer]),
            fn($r) => str_contains($r['data'], '"chain"')));
    }

    /** {ym, customer, items: [{id?, date, item, recipient, goods, remark, note, qty, sign, levels: [{tier, party_name, unit_price}]}], replace?, force?} */
    public function store(Request $req): array
    {
        SettlementController::guard();
        $in = $req->input();
        $ym = SettlementController::ym($in['ym'] ?? '');
        $customer = (string)Input::str($in, 'customer', 100);
        if (!in_array($customer, SettlementController::customers(), true)) {
            throw HttpException::validation(['customer' => '고객사명을 적어 주세요.']);
        }
        $replace = (int)($in['replace'] ?? 0);
        $list = is_array($in['items'] ?? null) ? array_values($in['items']) : [];
        if (!$list || count($list) > 500) {
            throw HttpException::validation(['items' => $list ? '한 번에 500건까지 적을 수 있습니다.' : '정산할 항목을 한 건 이상 적어 주세요.']);
        }
        $contractors = array_column(Db::all('SELECT DISTINCT contract_name FROM contracts'), 'contract_name');
        $partners = ExtraController::partners();
        $rows = [];
        foreach ($list as $i => $x) {
            $rows[] = ['id' => (int)(is_array($x) ? $x['id'] ?? 0 : 0), 'data' => self::entry(is_array($x) ? $x : [], $i + 1, $contractors, $partners)];
        }
        $supplies = array_filter(array_map(fn($r) => $r['data']['supply'] ?? 0, $rows)); // 한 비품은 한 정산에만
        if ($supplies) {
            Auth::require('supply.manage');
            $bought = array_column(self::supplies($ym, $customer, $replace) ?? [], null, 'id');
            foreach ($supplies as $i => $n) {
                $say = count(array_keys($supplies, $n, true)) > 1 ? '같은 비품 구매 건이 두 번 들어 있습니다.' : (!isset($bought[$n]) ? '이 달 이 고객사의 비품 구매 건이 아닙니다. 빼고 다시 가져와 주세요.' : (!empty($bought[$n]['used']) ? "이미 {$bought[$n]['used']['ym']} 정산에 넣은 비품 구매 건입니다." : ''));
                if ($say !== '') {
                    throw HttpException::validation(['items' => ($i + 1) . "번째 항목: $say"]);
                }
            }
        }
        $boxes = array_filter(array_map(fn($r) => $r['data']['box'] ?? 0, $rows));
        if (count($boxes) !== count(array_unique($boxes))) {
            throw HttpException::validation(['items' => '같은 영수증이 두 항목에 붙어 있습니다. 화면을 새로 고쳐 주세요.']);
        }
        $seen = [];
        foreach ($rows as $i => $r) {
            foreach ($r['data']['from_extras'] ?? [] as $n) {
                if (isset($seen[$n])) {
                    throw HttpException::validation(['items' => ($i + 1) . '번째 항목: 같은 추가 정산 건이 두 번 들어 있습니다.']);
                }
                $seen[$n] = true;
            }
        }
        if (empty($in['force']) && ($twice = self::twice($ym, $customer, array_column($rows, 'data')))) {
            throw new HttpException(409, '직원이 추가 정산 관리에 적은 것과 내역·금액이 같은 항목을 따로 적었습니다: ' . implode(', ', array_slice($twice, 0, 5)) . '. 둘 다 처리하면 정산서에 두 번 들어갑니다.');
        }
        if (!$replace && self::mine($ym, $customer) && empty($in['force'])) {
            throw new HttpException(409, "같은 달 {$customer} 직접 적은 기타 정산이 이미 있습니다. 새로 고치면 그 정산에 이어 적을 수 있습니다.");
        }
        $id = Db::transaction(function () use ($seen, $replace, $ym, $customer, $rows) {
            self::claim(array_keys($seen), $ym, $customer, $replace);
            return $replace ? self::renew($replace, $ym, $customer, $rows) : SettlementController::create(['ym' => $ym, 'category' => 'etc', 'partner_name' => '', 'customer_list' => $customer, 'file_name' => self::FILE], array_map(fn($i, $r) => [$i, 'etc', $customer, $r['data'], null], array_keys($rows), $rows));
        });
        return ['id' => $id, 'ids' => [$id]];
    }

    /** 가져온 추가 정산을 잠그고, 이 달 이 고객사의 것이며 다른 정산이나 정산서에 들어가지 않았는지 확인 */
    private static function claim(array $ids, string $ym, string $customer, int $own): void
    {
        if (!$ids) {
            return;
        }
        Auth::require('contract.cost');
        $in = implode(',', array_map('intval', $ids));
        $got = Db::all("SELECT e.id, e.ym, e.customer_name, e.item, e.chain_id, e.fault_id, l.id AS live FROM settlement_extras e LEFT JOIN settlement_doc_lines l ON l.id = e.line_id WHERE e.id IN ($in) FOR UPDATE");
        $used = ExtraController::used();
        if (count($got) < count($ids)) {
            throw new HttpException(409, '가져온 추가 정산 가운데 직원이 지우거나 고친 건이 있습니다. 화면을 새로 고쳐 다시 가져와 주세요.');
        }
        foreach ($got as $e) {
            if ($e['ym'] !== $ym || Calc::plain($e['customer_name']) !== Calc::plain($customer)) {
                throw new HttpException(422, "\"{$e['item']}\"은(는) 이 달 이 고객사의 추가 정산이 아닙니다.");
            }
            if ($e['live'] !== null || (isset($used[$e['id']]) && $used[$e['id']]['id'] !== $own)) {
                throw new HttpException(409, "\"{$e['item']}\"은(는) 이미 정산에 들어간 추가 정산입니다. 화면을 새로 고쳐 주세요.");
            }
        }
    }

    /** 한 건 확인 */
    private static function entry(array $x, int $no, array $contractors, array $partners): array
    {
        $bad = fn(string $say) => HttpException::validation(['items' => "{$no}번째 항목: $say"]);
        $out = ['item' => (string)Input::str($x, 'item', 50)];
        if ($out['item'] === '') {
            throw $bad('내역을 적어 주세요.');
        }
        $date = (string)Input::str($x, 'date', 10);
        if ($date !== '' && !(preg_match('/^(\d{4})-(\d\d)-(\d\d)$/', $date, $m) && checkdate((int)$m[2], (int)$m[3], (int)$m[1]))) {
            throw $bad('등록일을 다시 적어 주세요.');
        }
        $out += ['date' => $date];
        foreach (['recipient' => 100, 'goods' => 200, 'remark' => 200, 'note' => 200] as $k => $max) {
            $out[$k] = SettlementController::mask((string)Input::str($x, $k, $max));
        }
        $out = array_filter($out, 'strlen');
        $num = fn($v) => is_scalar($v) ? str_replace([',', ' '], '', (string)$v) : '';
        $qty = $num($x['qty'] ?? 1);
        if (!preg_match('/^\d{1,7}(\.\d{1,2})?$/', $qty) || (float)$qty <= 0) {
            throw $bad('수량을 0보다 큰 숫자로 적어 주세요.');
        }
        $sign = ($x['sign'] ?? '') === 'minus' ? -1 : 1;
        $chain = $seen = [];
        foreach (is_array($x['levels'] ?? null) ? $x['levels'] : [] as $l) {
            $l = is_array($l) ? $l : [];
            $tier = is_numeric($l['tier'] ?? null) ? (int)$l['tier'] : -1;
            if ($tier < 0 || $tier > ContractController::TIERS || isset($chain[$tier])) {
                throw $bad('하불 구조의 단계가 올바르지 않습니다.');
            }
            $label = $tier ? "{$tier}차 협력사" : '계약사';
            $name = (string)Input::str($l, 'party_name', 100);
            $unit = $num($l['unit_price'] ?? '');
            if (!$tier && $name !== '' && $unit === '') {
                $unit = '0'; // 고객사에 청구하지 않고 협력사에만 주거나 빼는 건
            }
            if ($name === '' || !preg_match('/^\d{1,11}$/', $unit) || ($tier && !(int)$unit)) {
                throw $bad($name === '' ? "{$label}를 적어 주세요. 없는 단계면 단가도 비워 주세요." : "{$label}의 단가를 적어 주세요. 정산하지 않는 단계면 업체도 비워 주세요.");
            }
            $name = (string)Names::partner($name, 'items', $tier ? '협력사' : '계약사', null, $tier ? $partners : $contractors);
            if (isset($seen[Calc::plain($name)])) {
                throw $bad("{$name}이(가) 두 단계에 있습니다.");
            }
            $seen[Calc::plain($name)] = true;
            $chain[$tier] = ['level' => $tier, 'name' => $name, 'unit' => (int)$unit * $sign, 'amount' => round((float)$qty * (int)$unit) * $sign ?: 0];
        }
        ksort($chain);
        if (!isset($chain[0]) || !array_filter(array_column($chain, 'unit'))) {
            throw $bad('계약사와 단가를 적어 주세요. 고객사에 청구하지 않는 건은 계약사만 적고 계약사 단가를 비웁니다.');
        }
        $from = array_values(array_unique(array_filter(array_map(fn($n) => is_scalar($n) ? (int)$n : 0, is_array($x['from_extras'] ?? null) ? $x['from_extras'] : []), fn($n) => $n > 0)));
        $box = $from ? 0 : (int)(is_scalar($x['box'] ?? null) ? $x['box'] : 0); // 추가 정산에서 온 건의 영수증은 추가 정산에 달려 있음
        if ($box && !Receipts::exists($box)) {
            throw $bad('붙인 영수증을 찾을 수 없습니다. 영수증을 다시 붙여 주세요.');
        }
        return $out + ($from ? ['from_extras' => $from] : []) + ($box ? ['box' => $box] : []) + (!empty($x['no_receipt']) ? ['no_receipt' => 1] : []) + ((int)($x['supply'] ?? 0) > 0 ? ['supply' => (int)$x['supply']] : []) + ['qty' => (float)$qty, 'no_amount' => 1, 'chain' => array_values($chain)];
    }

    /** 가져오지 않고 직접 적은 항목 가운데, 추가 정산 관리에 같은 달, 같은 내역, 같은 금액으로 있는 것 @return string[] */
    private static function twice(string $ym, string $customer, array $items): array
    {
        ExtraController::ready();
        $there = [];
        $mine = array_flip(array_merge([], ...array_column($items, 'from_extras')));
        foreach (Db::all('SELECT id, item, amount FROM settlement_extras WHERE ym = ? AND customer_name = ?', [$ym, $customer]) as $r) {
            if (!isset($mine[$r['id']])) {
                $there[Calc::squash($r['item']) . '|' . (int)round((float)$r['amount'])] = true;
            }
        }
        return array_values(array_unique(array_column(array_filter($items, fn($d) => empty($d['from_extras']) && (isset($there[Calc::squash($d['item']) . '|0']) || array_filter($d['chain'], fn($l) => isset($there[Calc::squash($d['item']) . '|' . (int)$l['amount']])))), 'item')));
    }

    private static function renew(int $id, string $ym, string $customer, array $rows): int
    {
        $s = SettlementController::draft($id);
        $old = array_column(Db::all('SELECT id, customer_name, data FROM partner_settlement_rows WHERE settlement_id = ?', [$id]), null, 'id');
        if ($s['ym'] !== $ym || array_filter($old, fn($r) => $r['customer_name'] !== $customer || !str_contains($r['data'], '"chain"'))) {
            throw HttpException::validation(['replace' => '직접 적어 만든 기타 정산이 아니라 여기서 고칠 수 없습니다.']);
        }
        $new = [];
        foreach ($rows as $i => $r) {
            if (isset($old[$r['id']])) {
                Db::query('UPDATE partner_settlement_rows SET data = ?, sort = ? WHERE id = ?', [json_encode((object)$r['data'], JSON_UNESCAPED_UNICODE), $i, $r['id']]);
                unset($old[$r['id']]);
            } else {
                $new[] = [$i, 'etc', $customer, $r['data'], null];
            }
        }
        foreach ($old as $r) {
            Db::query('DELETE FROM partner_settlement_rows WHERE id = ?', [$r['id']]);
        }
        SettlementController::addRows($id, $new);
        SettlementController::touch($s);
        Audit::log('settlement', 'partner_settlement', $id, 'etc_entry', ['rows' => count($rows), 'deleted' => array_map(fn($r) => json_decode($r['data'], true), array_values($old))]);
        return $id;
    }
}
