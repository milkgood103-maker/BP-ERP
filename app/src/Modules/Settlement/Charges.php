<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Auth;
use App\Core\Db;

/**
 * 고객사마다 다른 메뉴에 적힌 청구 건과 귀책을 한자리에 모음 (12-31 사용자, 정산 진행). 읽기만 하고 금액을 새로 만들지 않음.
 *  - 정산서에 이미 들어간 것과 아직인 것이 섞여 있으므로 매출에 더하지 않음. 줄마다 상태(state)로만 알림
 *  - 청구데이터(택배비·운송비)는 줄이 많아 화면이 따로 부름 (BillSource::pending)
 *  - 메뉴마다 보는 권한이 달라, 볼 수 없는 것은 빼고 hidden 으로 알림
 */
class Charges
{
    /** in 정산서에 들어감 / draft 정산 확정 전 / out 아직 안 들어감 / check 정해야 함 / own 청구하지 않음 */
    public const OPEN = ['draft', 'out', 'check'];

    /** @return array{0:array<string,array{customer:string,items:array}>,1:string[]} [고객사 키 → 줄, 볼 수 없는 것] */
    public static function of(string $ym): array
    {
        $out = $hidden = [];
        $add = function (string $customer, array $item) use (&$out): void {
            $c = &$out[Calc::plain($customer)];
            $c ??= ['customer' => $customer, 'items' => []];
            $c['items'][] = $item;
        };
        Auth::can('supply.manage') ? self::supplies($ym, $add) : $hidden[] = '비품 구매';
        Auth::can('transport.settlement.view') && Auth::can('transport.amount.sale') ? self::trips($ym, $add) : $hidden[] = '수송 정산';
        $faults = [];
        if (Auth::can('fault.view')) {
            $faults = self::faults($ym, $add);
        } else {
            $hidden[] = '귀책';
        }
        self::extras($ym, $faults, $add);
        return [$out, $hidden];
    }

    /** 청구처가 고객사인 비품. 구매한 달 기준(손익 관리와 같음). 정산 검증의 기타 정산에 가져온 건은 그 정산의 상태로, 나머지는 정산서에 비품구매 항목이 있는지로 봄 */
    private static function supplies(string $ym, callable $add): void
    {
        $lines = [];
        foreach (Db::all("SELECT customer_name FROM settlement_doc_lines WHERE ym = ? AND party_role = 'customer' AND item LIKE '%비품%'", [$ym]) as $l) {
            $lines[Calc::plain($l['customer_name'])] = true;
        }
        $used = EtcEntry::usedSupplies();
        foreach (self::supplyRows($ym) as $r) {
            $in = isset($lines[Calc::plain($r['customer'])]);
            $own = ['confirmed' => ['in', '정산에 넣고 확정함'], 'draft' => ['draft', '정산에 넣고 확정 전']][$used[$r['id']]['status'] ?? ''] ?? null;
            $add($r['customer'], ['src' => 'supply', 'on' => $r['bought_on'], 'text' => $r['item'] . ($r['buy_qty'] === null ? '' : " {$r['buy_qty']}개"), 'sub' => $r['center'], 'cnt' => 1,
                'amount' => $r['price'] === null ? null : (int)$r['price'] + (int)$r['shipping'], 'state' => $own[0] ?? ($in ? 'in' : 'out'), 'say' => $own[1] ?? ($in ? '정산서에 비품구매 항목 있음' : '정산 검증에서 처리 전')]);
        }
    }

    /**
     * 비품 구매 목록의 정산 상태 (2027-01-02 사용자 "고객사로 청구한 여부를 표시해줘 정산미처리 / 정산처리 / 정산확정"). 고객사에 청구하는, 구매한 건만
     * @param array<array{id:mixed,status:string,bought_on:?string,bill:string,own:bool}> $rows @return array<int,array{state:string,id:?int,ym:?string,line:bool}> state = none|draft|confirmed, line = 예전처럼 정산서 출력에 비품구매 항목을 바로 적은 달
     */
    public static function supplyStates(array $rows): array
    {
        $rows = array_filter($rows, fn($r) => !$r['own'] && $r['bought_on'] !== null && in_array($r['status'], ['bought', 'arrived'], true));
        if (!$rows) {
            return [];
        }
        try {
            $used = EtcEntry::usedSupplies();
            $lines = $closed = [];
            foreach (Db::all("SELECT DISTINCT ym, customer_name FROM settlement_doc_lines WHERE party_role = 'customer' AND item LIKE '%비품%'") as $l) {
                $lines[$l['ym'] . '|' . Calc::plain($l['customer_name'])] = true;
            }
        } catch (\PDOException $e) {
            return []; // 정산 표가 아직 없어도 비품 목록은 열리게
        }
        $out = [];
        foreach ($rows as $r) {
            $ym = substr($r['bought_on'], 0, 7);
            $s = $used[(int)$r['id']] ?? null;
            $line = !$s && isset($lines[$ym . '|' . Calc::plain($r['bill'])]);
            $closed[$ym] ??= Closing::of($ym);
            $out[(int)$r['id']] = ['state' => $s ? ($s['status'] === 'confirmed' ? 'confirmed' : 'draft') : ($line ? (isset($closed[$ym][Calc::plain($r['bill'])]) ? 'confirmed' : 'draft') : 'none'), 'id' => $s['id'] ?? null, 'ym' => $s['ym'] ?? ($line ? $ym : null), 'line' => $line];
        }
        return $out;
    }

    /** 그 달에 산 비품 가운데 청구처가 고객사인 것 */
    public static function supplyRows(string $ym): array
    {
        return Db::all("SELECT r.id, r.bought_on, r.center, r.item, r.buy_qty, r.price, r.shipping, COALESCE(c.name, r.bill_name) AS customer FROM supply_requests r LEFT JOIN customers c ON c.id = r.customer_id
            WHERE r.bought_on >= ? AND r.bought_on < ? AND r.status IN ('bought', 'arrived') AND COALESCE(c.name, r.bill_name) IS NOT NULL ORDER BY r.bought_on, r.id", self::range($ym));
    }

    /** 고객사에 청구할 배차 (추가비 포함, 청구처를 고객사로 봄). 정산에 넣었는지에 따라 한 줄씩 */
    private static function trips(string $ym, callable $add): void
    {
        [$from, $to] = self::range($ym);
        $state = $loose = [];
        // 월말 운행을 앞뒤 달에 정산하기도 함
        foreach (Db::all("SELECT r.customer_name, s.ym, s.status, COALESCE(d.dispatch_no, w.dispatch_no, r.order_no) AS no FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id
            LEFT JOIN dispatches d ON d.id = r.dispatch_id LEFT JOIN carrier_bill_rows w ON w.id = r.bill_row_id
            WHERE r.section = 'transport' AND COALESCE(r.resolve_as, '') <> 'exclude' AND s.ym IN (?, ?, ?)", [date('Y-m', strtotime("$from -1 month")), $ym, date('Y-m', strtotime($to))]) as $r) {
            $state[$r['no'] . '|' . Calc::plain($r['customer_name'])] = $r['status'] === 'confirmed' ? 'in' : 'draft';
            if ($r['ym'] === $ym) {
                $loose[Calc::plain($r['customer_name'])][(string)$r['no']] = true;
            }
        }
        $sum = $names = $known = [];
        foreach (TripMatch::trips("d.load_at >= ? AND d.load_at < ? AND d.status <> 'cancelled' AND d.billing_type = 'customer'", [$from, $to]) as $t) {
            foreach (array_unique(array_column($t['shares'], 'name')) as $name) {
                $s = TripMatch::share($t, $name);
                $key = Calc::plain($name);
                $names[$key] ??= $name;
                $known[$key][$t['no']] = true;
                $x = &$sum[$key][$state[$t['no'] . '|' . $key] ?? 'out'];
                $x ??= ['cnt' => 0, 'won' => 0, 'blank' => 0];
                $x['cnt']++;
                $x['won'] += (int)round($s['sale']);
                $x['blank'] += $s['sale'] ? 0 : 1;
                unset($x);
            }
        }
        $say = ['in' => '정산에 넣고 확정함', 'draft' => '정산에 넣고 확정 전', 'out' => '정산에 아직 안 넣음'];
        foreach ($sum as $key => $by) {
            // 배차번호 없이 정산한 운송비가 있으면 같은 운행인지 알 수 없음
            $other = count(array_diff_key($loose[$key] ?? [], $known[$key]));
            foreach (array_intersect_key($say, $by) as $st => $text) {
                $x = $by[$st];
                $add($names[$key], ['src' => 'trip', 'on' => null, 'text' => "배차 {$x['cnt']}건", 'sub' => $x['blank'] ? "운임을 안 적은 {$x['blank']}건 포함" : null, 'cnt' => $x['cnt'], 'amount' => $x['won'],
                    'state' => $st === 'out' && $other ? 'check' : $st, 'say' => $st === 'out' && $other ? "배차번호가 다른 운송비 정산 {$other}건이 있어 확인 필요" : $text]);
            }
        }
    }

    /** 귀책 관리의 그 달 건. 정산에 들어가는 금액은 추가 정산으로 넘기는 금액과 같음 @return array<int,true> 여기 보인 건 */
    private static function faults(string $ym, callable $add): array
    {
        $seen = [];
        foreach (array_reverse(FaultController::month($ym)) as $f) {
            if ($f['id'] !== null) {
                $seen[$f['id']] = true;
            }
            $lines = FaultMath::lines($f['fault_by'], $f['comp'], $f['recover']);
            [$state, $say] = match (true) {
                $f['fault_by'] === 'unknown' => ['check', '귀책처 확인 중'],
                !$lines => ['own', '고객사에 청구하지 않음'],
                !$f['sent'] => ['out', '추가 정산으로 안 넘김'],
                $f['applied'] < $f['sent'] => ['out', '정산 검증에서 처리 전'],
                $f['draft'] > 0 => ['draft', '정산에 넣고 확정 전'],
                default => ['in', '정산에 들어감'],
            };
            $who = FaultController::BY[$f['fault_by']] . ' 귀책' . ($f['fault_by'] === 'partner' && $f['party_name'] ? " ({$f['party_name']})" : '');
            $won = array_filter(['고객사 배상' => $f['comp'], ($f['fault_by'] === 'customer' ? '고객사 청구' : '협력사 청구') => $f['recover'], '처리 비용' => $f['cost'], '배차 운송비' => (int)$f['dispatch_cost']]);
            $add($f['customer'], ['src' => 'fault', 'on' => $f['on'], 'text' => "$who · {$f['work']} {$f['reason']}", 'sub' => mb_substr((string)$f['detail'], 0, 100), 'cnt' => 1, 'amount' => $lines['customer'] ?? null, 'parts' => (object)$won, 'state' => $state, 'say' => $say]);
        }
        return $seen;
    }

    /** 추가 정산 관리의 고객사 청구와 정산서에 직접 적은 항목. 위에서 보인 귀책은 다시 보이지 않음 */
    private static function extras(string $ym, array $faults, callable $add): void
    {
        $rows = array_reverse(ExtraController::month($ym)[0]);
        $billed = array_flip(array_filter(array_map(fn($e) => $e['party_role'] === 'customer' ? $e['chain_id'] ?? null : null, $rows)));
        foreach ($rows as $e) {
            $pay = $e['party_role'] !== 'customer'; // 고객사에 청구하지 않고 협력사에만 주거나 빼는 건
            if (isset($faults[$e['fault_id'] ?? 0]) || ($pay && ($e['src'] === 'doc' || $e['applied'] || isset($billed[$e['chain_id'] ?? 0])))) {
                continue;
            }
            [$state, $say] = match (true) {
                !$e['applied'] => ['out', empty($e['open']) ? '정산 검증에서 처리 전' : '단가 없음, 정산 검증에서 처리 전'],
                $e['settled'] !== null => $e['settled']['status'] === 'confirmed' ? ['in', '정산에 넣고 확정함'] : ['draft', '정산에 넣고 확정 전'],
                default => ['in', $e['src'] === 'doc' ? '정산서에 직접 적음' : '정산서에 들어감'],
            };
            $add($e['customer_name'], ['src' => 'extra', 'on' => null, 'text' => (Documents::FORM[$e['section']][0] ?? $e['section']) . " · {$e['item']}", 'sub' => $e['note'], 'cnt' => 1, 'amount' => $pay || !empty($e['open']) ? null : (int)$e['amount'], 'parts' => (object)($pay ? ["협력사 지급 ({$e['party_name']})" => (int)$e['amount']] : []), 'state' => $state, 'say' => $say]);
        }
    }

    /** @return string[] [첫날, 다음 달 첫날] */
    private static function range(string $ym): array
    {
        return ["$ym-01", date('Y-m-d', strtotime("$ym-01 +1 month"))];
    }
}
