<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;
use App\Modules\Transport\DispatchController;

/**
 * 청구데이터의 운송비 ↔ 수송 정산의 배차 (12-24 사용자: "운송비 데이터를 청구처에서 줄꺼구 우리가 하는 수송정산과 매칭하여 표현").
 *  - 배차번호가 같으면 이은 것. 번호가 없으면 날짜·구간·톤수·업체가 모두 같고 서로 하나뿐일 때만 자동, 그 밖에 비슷한 배차가 있으면 사람이 고름
 *  - 정산 검증의 운송비(BillSource)는 배차가 먼저이고, 배차가 없는 운행만 청구데이터에서 가져옴. 고를 배차가 남은 줄은 두 번 들어갈 수 있어 정할 때까지 넣지 않음
 *  - 수송 정산의 금액과 확정은 여기서 바꾸지 않음
 */
class TripMatch
{
    private const SIDES = ['buy', 'sell'];
    private const LINKED = 1;
    private const NONE = 2;
    private static array $cache = [];

    /** 운행마다 견준 결과 ?ym&side */
    public function index(Request $req): array
    {
        self::guard();
        $ym = SettlementController::ym($req->query('ym', ''));
        $sides = CarrierBillController::sides();
        $side = (string)$req->query('side', '') ?: $sides[0];
        CarrierBillController::requireSide($side);
        $m = self::match($ym);
        $trips = $m['trips'];
        $items = $linked = [];
        foreach ($m['rows'] as $id => $r) {
            if ($r['side'] !== $side || ($r['bill_ym'] !== $ym && $m['state'][$id]['dispatch'] === null)) {
                continue;
            }
            ['dispatch' => $d, 'auto' => $auto, 'cand' => $cand] = $m['state'][$id];
            if ($d !== null) { // 한 배차를 여러 줄로 나눠 청구하기도 해 업체마다 합해서 견줌
                $linked[$d][$r['carrier_name']][] = $r + ['auto' => $auto];
                continue;
            }
            $items[] = ['state' => $cand ? 'pick' : 'nodispatch', 'none' => (int)$r['trip_mark'] === self::NONE, 'cand' => $cand, 'due' => null] + self::billOut([$r]);
        }
        $names = array_map([Calc::class, 'plain'], array_unique(array_column(array_filter($m['rows'], fn($r) => $r['side'] === $side && $r['bill_ym'] === $ym), 'carrier_name')));
        foreach ($trips as $id => $t) {
            foreach ($linked[$id] ?? [] as $carrier => $rows) {
                $due = self::due($t, $side, (string)$carrier);
                $billed = array_sum(array_column($rows, 'supply'));
                $state = match (true) {
                    $t['status'] === 'cancelled' => 'cancelled',
                    $due === false => $side === 'sell' ? 'customer' : 'carrier',
                    $due === null => 'blank',
                    abs($billed - $due) > 1 => 'diff',
                    default => 'ok',
                };
                $items[] = ['state' => $state, 'dispatch' => $id, 'due' => $due === false || $state === 'cancelled' ? null : $due, 'auto' => in_array(true, array_column($rows, 'auto'), true)] + self::billOut($rows);
            }
            if (isset($linked[$id]) || $t['ym'] !== $ym || $t['status'] === 'cancelled' || ($side === 'sell' && $t['fault'])) {
                continue;
            }
            foreach ($side === 'sell' ? array_unique(array_column($t['shares'], 'name')) : array_filter([$t['haul_name'] ?? $t['carrier_name']]) as $name) {
                $items[] = ['state' => in_array(Calc::plain($name), $names, true) ? 'notbilled' : 'nofile', 'dispatch' => $id, 'party' => $name, 'due' => self::due($t, $side, $name) ?: null, 'rows' => [], 'billed' => null, 'date' => $t['date']];
            }
        }
        usort($items, fn($a, $b) => [$a['date'] ?? '', $a['dispatch'] ?? 0] <=> [$b['date'] ?? '', $b['dispatch'] ?? 0]);
        return ['ym' => $ym, 'side' => $side, 'sides' => $sides, 'items' => $items,
            'trips' => (object)array_map(fn($t) => ['id' => $t['id'], 'no' => $t['no'], 'date' => $t['date'], 'from' => $t['from'], 'via' => $t['via'], 'to' => $t['to'], 'ton' => $t['ton'], 'fault' => $t['fault'], 'customers' => array_values(array_unique(array_column($t['shares'], 'name'))),
                'carrier' => $t['haul_name'] ?? $t['carrier_name'], 'cancelled' => $t['status'] === 'cancelled', 'linked' => isset($linked[$t['id']])], $trips)];
    }

    /** 청구데이터 한 줄을 배차와 잇기 {row, dispatch: 배차 번호(id)} / 배차 없는 운행으로 {row, none: true, sure: 두 번 들어갈 수 있다는 안내를 보고 확인함} / 처음으로 {row} */
    public function save(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $id = (int)($in['row'] ?? 0);
        $to = (int)($in['dispatch'] ?? 0);
        return Db::transaction(function () use ($in, $id, $to) {
            $r = Db::one("SELECT r.id, r.bill_id, r.dispatch_no, r.trip_mark, b.side, b.ym FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id WHERE r.id = ? AND b.kind = 'transport' AND b.status = 'ready' AND r.excluded IS NULL FOR UPDATE", [$id]);
            if (!$r) {
                throw new HttpException(409, '청구데이터가 바뀌었습니다. 새로 열어 확인해 주세요.');
            }
            CarrierBillController::requireSide($r['side']);
            $twice = false;
            if ($to) {
                $no = Db::value("SELECT dispatch_no FROM dispatches WHERE id = ? AND status <> 'cancelled'", [$to]);
                if ($no === null || $no === false) {
                    throw HttpException::validation(['dispatch' => '없거나 취소된 배차입니다. 새로 열어 다시 골라 주세요.']);
                }
                self::link([$id => $to]);
                // 잇기 전에 이미 양쪽이 따로 정산에 들어간 경우: 금액을 바꾸지는 않고 알려 줌
                $twice = (bool)Db::value('SELECT 1 FROM partner_settlement_rows x JOIN partner_settlement_rows y ON y.dispatch_id = ? AND y.id <> x.id WHERE x.bill_row_id = ? AND COALESCE(x.resolve_as, \'\') <> \'exclude\' AND COALESCE(y.resolve_as, \'\') <> \'exclude\' LIMIT 1', [$to, $id]);
            } else {
                $none = !empty($in['none']);
                if ($none && empty($in['sure']) && ($risk = self::risk($id, $r['ym']))) { // 저장하지 않고 먼저 알림
                    return ['ok' => false, 'risk' => $risk];
                }
                // 파일에 적힌 배차번호는 지우지 않음. 여기서 이은 번호만 되돌림
                Db::query('UPDATE carrier_bill_rows SET dispatch_no = ?, trip_mark = ? WHERE id = ?', [(int)$r['trip_mark'] === self::LINKED ? null : $r['dispatch_no'], $none ? self::NONE : 0, $id]);
            }
            Audit::log('settlement', 'carrier_bill', (int)$r['bill_id'], 'trip', ['row' => $id, 'dispatch' => $to ?: null, 'none' => !$to && !empty($in['none']), 'before' => $r['dispatch_no']]);
            return ['ok' => true, 'twice' => $twice];
        });
    }

    /**
     * "배차 없는 운행"으로 바꾸면 같은 운송비가 두 번 들어갈 수 있는 배차: 지금 이어져 있는 배차, 그리고 비슷한 배차 가운데 이미 정산에 넣은 것
     * @return array<int,array{no:string,date:string,from:string,to:string,ton:?string,linked:bool,yms:string[]}> yms = 이미 들어 있는 정산월
     */
    private static function risk(int $row, string $ym): array
    {
        $m = self::match($ym);
        $s = $m['state'][$row] ?? ['dispatch' => null, 'cand' => []];
        $ids = $s['dispatch'] !== null ? [$s['dispatch']] : $s['cand'];
        $out = [];
        foreach ($ids as $id) {
            $t = $m['trips'][$id];
            // 배차로 넣은 것과, 이 줄이 아닌 다른 줄(배차번호·청구데이터)로 넣은 것
            $yms = array_column(Db::all("SELECT DISTINCT s.ym FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id LEFT JOIN carrier_bill_rows w ON w.id = r.bill_row_id
                WHERE r.section = 'transport' AND COALESCE(r.resolve_as, '') <> 'exclude' AND (r.bill_row_id IS NULL OR r.bill_row_id <> ?) AND (r.dispatch_id = ? OR r.order_no = ? OR w.dispatch_no = ?) ORDER BY s.ym", [$row, $id, $t['no'], $t['no']]), 'ym');
            if ($yms || ($s['dispatch'] !== null && $t['status'] !== 'cancelled' && !$t['fault'])) {
                $out[] = ['no' => $t['no'], 'date' => $t['date'], 'from' => $t['from'], 'to' => $t['to'], 'ton' => $t['ton'], 'linked' => $s['dispatch'] !== null, 'yms' => $yms];
            }
        }
        return $out;
    }

    /** 청구 줄에 배차번호를 적음. 고객사도 배차를 따름 @param array<int,int> $links 줄 번호 => 배차 id */
    public static function link(array $links): void
    {
        self::$cache = [];
        foreach ($links as $row => $dispatch) {
            Db::query('UPDATE carrier_bill_rows SET dispatch_no = (SELECT d.dispatch_no FROM dispatches d WHERE d.id = ?), trip_mark = ? WHERE id = ?', [$dispatch, self::LINKED, $row]);
        }
        CarrierBillController::linkDispatches("b.side = 'buy' AND r.id", array_keys($links)); // 고객사 정산서는 한 고객사 것이라 그대로
    }

    /**
     * 그 달 운송비 청구 줄마다 이은 배차나 고를 배차
     * @return array{rows:array<int,array>,trips:array<int,array>,state:array<int,array{dispatch:?int,auto:bool,cand:int[]}>}
     */
    public static function match(string $ym): array
    {
        if (isset(self::$cache[$ym])) { // 고객사마다 되풀이해 부르는 화면이 있음 (BillSource::pending)
            return self::$cache[$ym];
        }
        [$from, $to] = [date('Y-m-d', strtotime("$ym-01 -3 days")), date('Y-m-d', strtotime("$ym-01 +1 month +3 days"))];
        $cols = "SELECT r.*, r.amount / IF(b.vat_included = 1, 1.1, 1) AS supply, b.side, b.carrier_name, b.ym AS bill_ym FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id WHERE b.kind = 'transport' AND b.status = 'ready' AND r.excluded IS NULL";
        $rows = array_column(Db::all("$cols AND b.ym = ?", [$ym]), null, 'id');
        // 이 달 배차를 다른 달 정산서에서 청구한 줄, 이 달 정산서가 가리키는 다른 달 배차까지
        $rows += array_column(Db::all("$cols AND r.dispatch_no IN (SELECT d.dispatch_no FROM dispatches d WHERE d.load_at >= ? AND d.load_at < ? + INTERVAL 1 MONTH)", ["$ym-01", "$ym-01"]), null, 'id');
        $trips = self::trips('d.load_at >= ? AND d.load_at < ?', [$from, $to]);
        $known = array_column($trips, 'id', 'no');
        $nos = array_values(array_diff(array_filter(array_unique(array_column($rows, 'dispatch_no')), fn($n) => $n !== null), array_map('strval', array_keys($known))));
        foreach (array_chunk($nos, 500) as $part) {
            $trips += self::trips('d.dispatch_no IN (' . implode(',', array_fill(0, count($part), '?')) . ')', $part);
        }
        $known = array_column($trips, 'id', 'no');
        $state = $busy = $open = $days = [];
        foreach ($rows as $id => $r) {
            $d = $r['dispatch_no'] === null || (int)$r['trip_mark'] === self::NONE ? null : ($known[$r['dispatch_no']] ?? null);
            $state[$id] = ['dispatch' => $d, 'auto' => false, 'cand' => []];
            if ($d !== null) {
                $busy[$r['side'] . '|' . Calc::plain($r['carrier_name'])][$d] = true;
            } elseif ((int)$r['trip_mark'] !== self::NONE && $r['bill_ym'] === $ym) {
                $open[$id] = $r;
            }
        }
        foreach ($trips as $id => $t) {
            if ($t['status'] !== 'cancelled') {
                foreach (array_unique([$t['date'], $t['end']]) as $day) {
                    $days[$day][$id] = true;
                }
            }
        }
        $exact = $back = [];
        foreach ($open as $id => $r) {
            $near = [];
            foreach ($r['work_date'] === null ? [] : [-1, 0, 1] as $n) {
                $near += $days[date('Y-m-d', strtotime($r['work_date'] . " $n days"))] ?? [];
            }
            $score = [];
            foreach (array_keys($near) as $d) {
                [$s, $same] = self::score($r, $trips[$d]);
                if ($s > 0) {
                    $score[$d] = $s;
                }
                if ($same && !isset($busy[$r['side'] . '|' . Calc::plain($r['carrier_name'])][$d])) {
                    $exact[$id][] = $d;
                    $back[$r['side'] . '|' . Calc::plain($r['carrier_name']) . '|' . $d][] = $id;
                }
            }
            arsort($score);
            $state[$id]['cand'] = array_slice(array_keys($score), 0, 20);
        }
        foreach ($exact as $id => $ds) {
            $r = $open[$id];
            if (count($ds) === 1 && count($back[$r['side'] . '|' . Calc::plain($r['carrier_name']) . '|' . $ds[0]]) === 1) {
                $state[$id] = ['dispatch' => $ds[0], 'auto' => true, 'cand' => []];
            }
        }
        return self::$cache[$ym] = ['rows' => $rows, 'trips' => $trips, 'state' => $state];
    }

    /** 같은 운행일 만한 정도와, 자동으로 이어도 되게 모두 같은지 @return array{0:int,1:bool} */
    private static function score(array $r, array $t): array
    {
        $place = fn($v) => preg_replace('/센터|[^\p{L}\p{N}]/u', '', Calc::squash((string)$v));
        $at = function ($bill, $name, $address) use ($place): int {
            [$a, $b, $c] = [$place($bill), $place($name), $place($address)];
            return $a === '' ? 0 : ($a === $b ? 2 : (mb_strlen($a) > 1 && ($b !== '' && (str_contains($a, $b) || str_contains($b, $a)) || str_contains($c, $a)) ? 1 : 0));
        };
        [$from, $to] = [$at($r['from_place'], $t['from'], $t['from_address']), $at($r['to_place'], $t['to'], $t['to_address'])];
        [$a, $b] = [Calc::ton($r['size'] ?? ''), Calc::ton($t['ton'] ?? '')];
        $ton = $a !== '' && $a === $b;
        $plain = Calc::plain($r['carrier_name']);
        $party = in_array($plain, array_map([Calc::class, 'plain'], array_filter($r['side'] === 'sell' ? array_merge(array_column($t['shares'], 'name'), array_column($t['shares'], 'customer')) : [$t['haul_name'], $t['carrier_name']])), true);
        $due = $party ? self::due($t, $r['side'], $r['carrier_name']) : null;
        $money = $due && abs((float)$r['supply'] - $due) <= 1;
        $day = $r['work_date'] === $t['date'];
        // 톤수가 서로 다르게 적혀 있으면 구간과 금액이 모두 맞을 때만
        if ($a !== '' && $b !== '' && !$ton && !($money && $from && $to)) {
            return [0, false];
        }
        $like = ($from && $to) || ($to && ($ton || $party)) || ($from && ($ton && $party)) || ($party && $money) || ($party && $ton && $day && (string)$r['to_place'] === '');
        return [$like ? $from + $to + ($ton ? 2 : 0) + ($party ? 2 : 0) + ($money ? 2 : 0) + ($day ? 1 : 0) : 0, $day && $from === 2 && $to === 2 && $ton && $party];
    }

    /** 이 업체에 걸린 수송 정산 금액 (추가비 포함). false = 이 배차의 업체가 아님, null = 아직 0원 */
    private static function due(array $t, string $side, string $party): float|false|null
    {
        $is = fn($n) => $n !== null && Calc::plain($n) === Calc::plain($party);
        if ($side === 'sell') {
            $mine = array_filter($t['shares'], fn($x) => $is($x['name']) || $is($x['customer']));
            return !$mine ? false : ($t['fault'] ? 0.0 : (array_sum(array_column($mine, 'sale')) ?: null));
        }
        return $is($t['haul_name']) ? ($t['haul'] ?: null) : ($is($t['carrier_name']) ? ($t['purchase'] ?: null) : false);
    }

    /** @param array $rows 같은 배차를 같은 업체가 청구한 줄들 */
    private static function billOut(array $rows): array
    {
        $r = $rows[0];
        return ['rows' => array_map('intval', array_column($rows, 'id')), 'bill' => (int)$r['bill_id'], 'bill_ym' => $r['bill_ym'], 'party' => $r['carrier_name'], 'date' => $r['work_date'], 'from' => $r['from_place'], 'via' => $r['via_place'], 'to' => $r['to_place'], 'ton' => $r['size'],
            'customer' => $r['customer_name'], 'own' => (int)$r['is_own'], 'no' => $r['dispatch_no'], 'mark' => (int)$r['trip_mark'], 'billed' => round(array_sum(array_column($rows, 'supply')))];
    }

    /**
     * 배차와 고객사 몫. 몫의 이름은 청구처(수송 정산과 같음)이고, 청구처 이름의 계약이 없으면 배차의 고객사 (계약사가 청구처인 경우).
     * 합적의 매입·수송 운임은 비율로 나누고 끝전은 마지막 몫에 붙여 합이 배차 금액과 같게 함
     * @return array<int,array>
     */
    public static function trips(string $where, array $p): array
    {
        $contracts = [];
        foreach (Db::all('SELECT DISTINCT customer_name AS n FROM contracts') as $r) {
            $contracts[Calc::plain($r['n'])] = $r['n'];
        }
        $out = [];
        foreach (Db::all("SELECT d.*, c1.name AS carrier_name, c2.name AS haul_name, (SELECT COALESCE(SUM(e.haul_amount), 0) FROM dispatch_extras e WHERE e.dispatch_id = d.id) AS extra_haul
            FROM dispatches d LEFT JOIN carriers c1 ON c1.id = d.carrier_id LEFT JOIN carriers c2 ON c2.id = d.haul_carrier_id WHERE $where ORDER BY d.load_at, d.id", $p) as $d) {
            $end = $d['arrived_at'] ?? $d['eta_at'] ?? $d['requested_arrival_at'] ?? $d['load_at'];
            $out[(int)$d['id']] = ['id' => (int)$d['id'], 'no' => $d['dispatch_no'], 'ym' => substr($d['load_at'], 0, 7), 'date' => substr($d['load_at'], 0, 10), 'end' => substr($end, 0, 10), 'status' => $d['status'], 'fault' => $d['billing_type'] === 'company_fault',
                'from' => $d['origin'], 'from_address' => $d['origin_address'], 'via' => implode(' → ', DispatchController::waypointList($d['waypoints'] ?? '')) ?: null, 'to' => $d['destination'], 'to_address' => $d['destination_address'], 'ton' => $d['vehicle_type'],
                'carrier_name' => $d['carrier_name'], 'haul_name' => $d['haul_name'], 'purchase' => (float)$d['purchase_amount'] + (float)$d['extra_purchase'], 'haul' => (float)$d['haul_amount'] + (float)$d['extra_haul'],
                'extra' => [(float)$d['extra_sale'], (float)$d['extra_purchase'], (float)$d['extra_haul']], 'shares' => []];
        }
        foreach (array_chunk(array_keys($out), 1000) as $ids) {
            $by = [];
            foreach (Db::all('SELECT x.id, x.dispatch_id, x.amount, x.ratio, c.name AS customer, IF(bp.id IS NULL, COALESCE(b.name, c.name), COALESCE(NULLIF(bp.short_name, \'\'), bp.name)) AS bill_name
                FROM dispatch_charges x JOIN customers c ON c.id = x.customer_id LEFT JOIN billing_accounts b ON b.id = x.billing_account_id LEFT JOIN partners bp ON bp.id = b.bill_partner_id
                WHERE x.dispatch_id IN (' . implode(',', $ids) . ') ORDER BY x.dispatch_id, x.id') as $x) {
                $by[(int)$x['dispatch_id']][] = $x;
            }
            foreach ($by as $id => $list) {
                $t = &$out[$id];
                $done = [0.0, 0.0, 0.0, 0.0];
                $sum = array_sum(array_column($list, 'ratio'));
                foreach ($list as $i => $x) {
                    $ratio = (float)$x['ratio'];
                    $last = $i === count($list) - 1 && abs($sum - 1) < 0.01;
                    $part = [];
                    foreach ([$t['purchase'], $t['haul'], $t['extra'][1], $t['extra'][2]] as $k => $v) {
                        $part[$k] = $last ? $v - $done[$k] : round($v * $ratio);
                        $done[$k] += $part[$k];
                    }
                    $extra = round($t['extra'][0] * $ratio);
                    $t['shares'][] = ['name' => $contracts[Calc::plain($x['bill_name'])] ?? $contracts[Calc::plain($x['customer'])] ?? $x['bill_name'], 'customer' => $x['customer'], 'bill' => $x['bill_name'], 'ratio' => $ratio,
                        'sale' => (float)$x['amount'] + $extra, 'purchase' => $part[0], 'haul' => $part[1], 'extra' => [$extra, $part[2], $part[3]]];
                }
                unset($t);
            }
        }
        return $out;
    }

    /** 배차에서 이 고객사 몫만 모음 (청구처를 나눠 적은 같은 고객사는 합함). 청구할 것이 없으면 null */
    public static function share(array $t, string $customer): ?array
    {
        $mine = array_filter($t['shares'], fn($x) => Calc::plain($x['name']) === Calc::plain($customer));
        if (!$mine || $t['fault'] || $t['status'] === 'cancelled') {
            return null;
        }
        $sum = fn(string $k) => array_sum(array_column($mine, $k));
        $extra = array_map(fn($i) => array_sum(array_map(fn($x) => $x['extra'][$i], $mine)), [0, 1, 2]);
        return ['no' => $t['no'], 'ym' => $t['ym'], 'sale' => $sum('sale'), 'purchase' => $sum('purchase'), 'haul' => $sum('haul'), 'extra' => $extra, 'carrier' => $t['carrier_name'], 'haul_carrier' => $t['haul_name'], 'ratio' => $sum('ratio')];
    }

    /** 배차 → 정산 원자료 칸. 금액은 넣지 않고 확정 전까지 배차에서 다시 읽음 (attach) */
    public static function data(array $t): array
    {
        return array_filter(['date' => $t['date'], 'order_no' => $t['no'], 'ton' => $t['ton'], 'from' => $t['from'], 'via' => $t['via'], 'to' => $t['to'], 'qty' => 1, 'side' => 'buy', 'no_amount' => 1], fn($v) => $v !== null && $v !== '');
    }

    /**
     * 정산 줄에 지금의 배차 금액과 협력사 청구 금액을 붙임
     * @param array $rows [{id, dispatch_id, customer_name}] @return array<int,array{trip:?array,why:?string,claim:?array{carrier:string,amount:float}}>
     */
    public static function attach(array $rows, string $ym): array
    {
        $rows = array_filter($rows, fn($r) => $r['dispatch_id'] !== null);
        $trips = $bills = $out = [];
        foreach (array_chunk(array_unique(array_map('intval', array_column($rows, 'dispatch_id'))), 1000) as $ids) {
            $trips += self::trips('d.id IN (' . implode(',', $ids) . ')', []);
        }
        foreach (array_chunk(array_column($trips, 'no'), 500) as $nos) {
            foreach (Db::all("SELECT r.dispatch_no, b.carrier_name, SUM(r.amount / IF(b.vat_included = 1, 1.1, 1)) AS supply FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id
                WHERE b.side = 'buy' AND b.kind = 'transport' AND b.status = 'ready' AND r.excluded IS NULL AND r.dispatch_no IN (" . implode(',', array_fill(0, count($nos), '?')) . ') GROUP BY r.dispatch_no, b.carrier_name', $nos) as $b) {
                $bills[$b['dispatch_no']][Calc::plain($b['carrier_name'])] = ['carrier' => $b['carrier_name'], 'amount' => (float)$b['supply']];
            }
        }
        foreach ($rows as $r) {
            $t = $trips[(int)$r['dispatch_id']] ?? null;
            $trip = $t ? self::share($t, $r['customer_name']) : null;
            $why = match (true) {
                !$t => '배차가 삭제됐습니다',
                $t['status'] === 'cancelled' => '취소된 배차입니다',
                $t['fault'] => '당사 귀책으로 바뀐 배차라 고객사에 청구하지 않습니다',
                !$trip => '배차의 고객사나 청구처가 바뀌었습니다',
                $trip['ym'] !== $ym => '배차의 상차일이 다른 달로 바뀌었습니다',
                default => null,
            };
            $claim = null;
            if ($why === null) {
                $by = $bills[$t['no']] ?? [];
                $claim = $by[Calc::plain($t['haul_name'])] ?? $by[Calc::plain($t['carrier_name'])] ?? (reset($by) ?: null);
                $claim = $claim ? ['amount' => round($claim['amount'] * $trip['ratio'], 2)] + $claim : null;
            }
            $out[(int)$r['id']] = ['trip' => $why === null ? $trip : null, 'why' => $why, 'claim' => $claim];
        }
        return $out;
    }

    /** 이 고객사의 그 달 배차 가운데 아직 정산에 넣지 않은 것과 이미 넣은 수 @param array $m match() @return array{0:array<int,array>,1:int} */
    public static function open(string $ym, string $customer, array $m): array
    {
        $mine = array_filter($m['trips'], fn($t) => $t['ym'] === $ym && self::share($t, $customer) !== null);
        if (!$mine) {
            return [[], 0];
        }
        $used = [];
        $names = []; // 배차마다: 청구처로도 고객사로도 들어갔을 수 있음
        foreach ($mine as $id => $t) {
            foreach ($t['shares'] as $x) {
                if (Calc::plain($x['name']) === Calc::plain($customer)) {
                    $names[$id][Calc::plain($x['name'])] = $names[$id][Calc::plain($x['customer'])] = true;
                }
            }
        }
        $byNo = array_column($mine, 'id', 'no');
        $byRow = [];
        foreach ($m['state'] as $row => $s) {
            if ($s['dispatch'] !== null && isset($mine[$s['dispatch']])) {
                $byRow[$row] = $s['dispatch'];
            }
        }
        $in = fn(array $v) => implode(',', array_fill(0, count($v), '?'));
        foreach (array_chunk($mine, 500, true) as $part) {
            $nos = array_map('strval', array_column($part, 'no'));
            foreach (Db::all("SELECT r.dispatch_id, r.order_no, r.customer_name FROM partner_settlement_rows r WHERE r.section = 'transport' AND (r.dispatch_id IN (" . implode(',', array_keys($part)) . ') OR r.order_no IN (' . $in($nos) . '))', $nos) as $r) {
                $id = $r['dispatch_id'] === null ? $byNo[$r['order_no']] ?? null : (int)$r['dispatch_id'];
                if ($id !== null && isset($names[$id][Calc::plain($r['customer_name'])])) {
                    $used[$id] = true;
                }
            }
        }
        foreach (array_chunk(array_keys($byRow), 1000) as $ids) {
            foreach (Db::all('SELECT bill_row_id, customer_name FROM partner_settlement_rows WHERE bill_row_id IN (' . implode(',', $ids) . ')') as $r) {
                $id = $byRow[(int)$r['bill_row_id']];
                if (isset($names[$id][Calc::plain($r['customer_name'])])) {
                    $used[$id] = true;
                }
            }
        }
        // 엑셀로 올렸거나 원래 청구 줄이 지워진 운송비: 날짜·구간·톤수가 같으면 이미 넣은 것으로 봄
        $old = [];
        foreach (Db::all("SELECT r.id, r.order_no, r.data FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id LEFT JOIN carrier_bill_rows w ON w.id = r.bill_row_id
            WHERE s.ym = ? AND r.customer_name = ? AND r.section = 'transport' AND r.dispatch_id IS NULL AND w.id IS NULL", [$ym, $customer]) as $r) {
            $d = json_decode($r['data'], true) ?: [];
            $old[(int)$r['id']] = ['dispatch_no' => $r['order_no'], 'ref_no' => null, 'work_date' => $d['date'] ?? null, 'from_place' => $d['from'] ?? null, 'to_place' => $d['to'] ?? null, 'size' => Calc::ton($d['ton'] ?? '')];
        }
        if ($old) {
            $rows = array_map(fn($t) => ['dispatch_no' => $t['no'], 'ref_no' => null, 'work_date' => $t['date'], 'from_place' => $t['from'], 'to_place' => $t['to'], 'size' => Calc::ton($t['ton'] ?? '')], array_diff_key($mine, $used));
            $used += array_diff_key($rows, CarrierBillController::match($old, $rows)[2]);
        }
        return [array_diff_key($mine, $used), count($used)];
    }

    private static function guard(): void
    {
        SettlementController::guard();
        CarrierBillController::guard();
    }
}
