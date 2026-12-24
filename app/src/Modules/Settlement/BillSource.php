<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/**
 * 올려 둔 택배·수송 정산서를 원자료로 가져와 정산을 만듦 (12-22 사용자: 협력사가 준 정산서는 원자료일 뿐, 고객사와 1~4차 정산은 우리가 만듦).
 *  - 매입 정산서(협력사가 청구)의 줄이 기준. 그 달·고객사·구분에 매입이 하나도 없을 때만 매출 정산서의 줄을 씀
 *  - 둘 다 있으면 매출에만 있는 줄은 직원이 고른 것만 넣음 (장소 표기가 달라 짝을 못 찾은 같은 운행이 두 번 들어가지 않게)
 *  - 당사 부담·뺀 줄은 가져오지 않음. 금액은 참고라 부가세를 뺀 공급가로 옮김
 */
class BillSource
{
    /** 정산 카테고리 → 정산서 구분 */
    private const KIND = ['parcel' => 'parcel', 'return' => 'parcel', 'transport' => 'transport'];
    private const MAX_EXTRA = 500;
    private const CHUNK = 5000;

    /** 가져올 수 있는 줄 미리 보기 ?ym&customer&sections=parcel,return */
    public function preview(Request $req): array
    {
        [$ym, $customer, $sections] = self::target(['ym' => $req->query('ym'), 'customer' => $req->query('customer'), 'sections' => explode(',', (string)$req->query('sections', ''))]);
        $out = [];
        foreach (self::plan($ym, $customer, $sections) as $section => $p) {
            $supply = fn(array $rows) => round(array_sum(array_column($rows, 'supply')));
            $out[] = ['section' => $section, 'side' => $p['side'], 'cnt' => count($p['rows']), 'supply' => $supply($p['rows']), 'used' => $p['used'],
                'carriers' => $p['side'] === 'buy' ? array_values(array_unique(array_column($p['rows'], 'carrier_name'))) : [],
                'extra_cnt' => count($p['extra']), 'extra' => array_map(fn($r) => ['id' => (int)$r['id'], 'date' => $r['work_date'], 'no' => $r['ref_no'] ?? $r['dispatch_no'], 'from' => $r['from_place'], 'via' => $r['via_place'], 'to' => $r['to_place'], 'item' => $r['item'], 'size' => $r['size'], 'supply' => round((float)$r['supply'])], array_slice(array_values($p['extra']), 0, self::MAX_EXTRA)),
                'made' => (int)Db::value('SELECT COUNT(*) FROM partner_settlements WHERE ym = ? AND customer_list = ? AND category = ?', [$ym, $customer, $section])];
        }
        return ['items' => $out];
    }

    /** 정산 만들기 {ym, customer, sections[], extra[]: 함께 넣을 매출 줄} */
    public function store(Request $req): array
    {
        $in = $req->input();
        [$ym, $customer, $sections] = self::target($in);
        $picked = array_flip(array_map('intval', is_array($in['extra'] ?? null) ? $in['extra'] : []));
        try {
            $ids = Db::transaction(function () use ($ym, $customer, $sections, $picked) {
                $ids = [];
                foreach (self::plan($ym, $customer, $sections) as $section => $p) {
                    $rows = array_merge(array_values($p['rows']), array_values(array_intersect_key($p['extra'], $picked)));
                    $picked = array_diff_key($picked, $p['extra']);
                    $parts = array_chunk($rows, self::CHUNK);
                    foreach ($parts as $n => $part) {
                        $carriers = array_unique(array_column(array_filter($part, fn($r) => $r['side'] === 'buy'), 'carrier_name'));
                        $ids[] = SettlementController::create([
                            'ym' => $ym, 'category' => $section, 'customer_list' => $customer, 'partner_name' => mb_substr(implode(', ', $carriers), 0, 100),
                            'file_name' => '청구데이터 (' . ($section === 'transport' ? '수송' : '택배') . ')' . (count($parts) > 1 ? ' (' . ($n + 1) . '/' . count($parts) . ')' : ''),
                        ], array_map(fn($r, $i) => [$i, $section, $customer, self::data($section, $r), (int)$r['id']], $part, array_keys($part)));
                    }
                }
                if ($picked) {
                    throw new HttpException(409, '고른 매출 줄이 그사이 바뀌었습니다. 새로 열어 다시 골라 주세요.');
                }
                return $ids;
            });
        } catch (\PDOException $e) {
            if ($e->getCode() === '23000') {
                throw new HttpException(409, '다른 직원이 같은 정산서 줄을 먼저 가져갔습니다. 새로 열어 확인해 주세요.');
            }
            throw $e;
        }
        if (!$ids) {
            throw HttpException::validation(['sections' => '가져올 줄이 없습니다.']);
        }
        return ['id' => $ids[0], 'ids' => $ids];
    }

    /**
     * 정산을 아직 만들지 않았거나(new) 만들고 확정하지 않은(draft), 고객사를 정하지 않은(unlinked) 청구데이터.
     * 업체·카테고리마다 공급가. 고객사마다 매입이 있으면 매입만, 없으면 매출 (정산을 만들 때와 같은 기준)
     */
    public static function pending(string $ym): array
    {
        $out = [];
        $add = function (string $state, ?string $customer, array $r, float $supply, int $cnt) use (&$out): void {
            $section = $r['kind'] === 'transport' ? 'transport' : ($r['is_return'] ? 'return' : 'parcel');
            $o = &$out[implode('|', [$state, $customer, $r['side'], $r['side'] === 'buy' ? $r['carrier_name'] : '', $section])];
            $o ??= ['state' => $state, 'customer' => $customer, 'side' => $r['side'], 'carrier' => $r['side'] === 'buy' ? $r['carrier_name'] : null, 'section' => $section, 'supply' => 0.0, 'cnt' => 0];
            $o['supply'] += $supply;
            $o['cnt'] += $cnt;
        };
        $sum = 'b.kind, b.side, b.carrier_name, r.is_return, COUNT(*) AS cnt, SUM(r.amount / IF(b.vat_included = 1, 1.1, 1)) AS supply FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id';
        $live = "b.ym = ? AND b.status = 'ready' AND r.excluded IS NULL AND r.is_own = 0";
        foreach (Db::all("SELECT r.customer_name, $sum JOIN partner_settlement_rows p ON p.bill_row_id = r.id JOIN partner_settlements s ON s.id = p.settlement_id WHERE $live AND r.customer_name IS NOT NULL AND s.status <> 'confirmed' GROUP BY r.customer_name, b.kind, b.side, b.carrier_name, r.is_return", [$ym]) as $r) {
            $add('draft', $r['customer_name'], $r, (float)$r['supply'], (int)$r['cnt']);
        }
        foreach (Db::all("SELECT $sum WHERE $live AND r.customer_name IS NULL GROUP BY b.kind, b.side, b.carrier_name, r.is_return", [$ym]) as $r) {
            $add('unlinked', null, $r, (float)$r['supply'], (int)$r['cnt']);
        }
        foreach (Db::all("SELECT DISTINCT r.customer_name, b.kind FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id LEFT JOIN partner_settlement_rows p ON p.bill_row_id = r.id WHERE $live AND r.customer_name IS NOT NULL AND p.id IS NULL", [$ym]) as $c) {
            foreach (self::plan($ym, $c['customer_name'], array_keys(self::KIND, $c['kind'], true)) as $p) {
                foreach ($p['rows'] as $r) {
                    $add('new', $c['customer_name'], $r, (float)$r['supply'], 1);
                }
            }
        }
        $out = array_map(fn($o) => ['supply' => round($o['supply'])] + $o, array_values($out));
        usort($out, fn($a, $b) => [$a['customer'] === null, $a['customer'], $a['section'], $a['carrier']] <=> [$b['customer'] === null, $b['customer'], $b['section'], $b['carrier']]);
        return $out;
    }

    /** 정산에 가져온 줄의 원래 정산서가 그 뒤 바뀌었는지 @param array<int,array{0:int,1:string,2:string}> $rows 줄 번호 => [원래 줄 번호, 고객사, 카테고리] @return array<int,string> */
    public static function changes(array $rows): array
    {
        $now = [];
        foreach (array_chunk(array_unique(array_column($rows, 0)), 1000) as $ids) {
            foreach (Db::all('SELECT id, customer_name, is_own, is_return, excluded FROM carrier_bill_rows WHERE id IN (' . implode(',', $ids) . ')') as $r) {
                $now[(int)$r['id']] = $r;
            }
        }
        $out = [];
        foreach ($rows as $id => [$src, $customer, $section]) {
            $r = $now[$src] ?? null;
            if (!$r) {
                $out[$id] = 'srcgone';
            } elseif ($r['customer_name'] !== $customer || $r['is_own'] || $r['excluded'] !== null || ($section !== 'transport' && (bool)$r['is_return'] !== ($section === 'return'))) {
                $out[$id] = 'srcchanged';
            }
        }
        return $out;
    }

    /** 카테고리마다 가져올 줄 @return array<string,array{side:string,rows:array,used:int,extra:array}> */
    private static function plan(string $ym, string $customer, array $sections): array
    {
        $out = $kinds = [];
        foreach ($sections as $section) {
            $kind = self::KIND[$section];
            $kinds[$kind] ??= self::kind($ym, $customer, $kind);
            [$side, $base, $extra] = $kinds[$kind];
            $mine = fn(array $rows) => array_filter($rows, fn($r) => $section === 'transport' || (bool)$r['is_return'] === ($section === 'return'));
            [$base, $extra] = [$mine($base), $mine($extra)];
            $used = self::used($customer, $section, $base + $extra);
            $used += self::moved($ym, $customer, $section, [$base, array_diff_key($extra, $used)], $base + $extra);
            $out[$section] = ['side' => $side, 'rows' => array_diff_key($base, $used), 'used' => count(array_intersect_key($base, $used)), 'extra' => array_diff_key($extra, $used)];
        }
        return $out;
    }

    /** 기준이 되는 줄과, 매출에만 있는 줄 @return array{0:string,1:array,2:array} */
    private static function kind(string $ym, string $customer, string $kind): array
    {
        $list = ['sell' => [], 'buy' => []];
        foreach (Db::all("SELECT r.*, r.amount / IF(b.vat_included = 1, 1.1, 1) AS supply, r.extra / IF(b.vat_included = 1, 1.1, 1) AS extra_supply, b.side, b.kind, b.carrier_name
            FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id WHERE b.ym = ? AND r.customer_name = ? AND b.kind = ? AND b.status = 'ready' AND r.excluded IS NULL AND r.is_own = 0 ORDER BY r.work_date, r.id", [$ym, $customer, $kind]) as $r) {
            $list[$r['side']][(int)$r['id']] = $r;
        }
        return $list['buy'] ? ['buy', $list['buy'], CarrierBillController::match($list['sell'], $list['buy'])[1]] : ['sell', $list['sell'], []];
    }

    /** 이미 정산에 들어 있는 줄: 같은 줄이거나, 정산서를 지우고 다시 올렸어도 운송장번호·배차번호가 같은 것 */
    private static function used(string $customer, string $section, array $rows): array
    {
        $out = [];
        foreach (array_chunk($rows, 1000, true) as $part) {
            $in = implode(',', array_keys($part));
            foreach (Db::all("SELECT bill_row_id FROM partner_settlement_rows WHERE bill_row_id IN ($in)") as $r) {
                $out[(int)$r['bill_row_id']] = true;
            }
            $by = [];
            foreach ($part as $id => $r) {
                if (($no = self::number($section, $r)) !== null) {
                    $by[$no][] = $id;
                }
            }
            if ($by) {
                $nos = array_map('strval', array_keys($by));
                foreach (Db::all('SELECT DISTINCT order_no FROM partner_settlement_rows WHERE customer_name = ? AND section = ? AND order_no IN (' . implode(',', array_fill(0, count($nos), '?')) . ')', array_merge([$customer, $section], $nos)) as $r) {
                    foreach ($by[$r['order_no']] ?? [] as $id) {
                        $out[$id] = true;
                    }
                }
            }
        }
        return $out;
    }

    /**
     * 번호가 없는 운송 건까지 같은 운행인지 확인: 정산서를 지우고 다시 올렸거나, 매출로 정산을 만든 뒤 매입 정산서가 올라온 경우.
     * 지금 후보에 없는 옛 줄로 만든 정산 줄과 하나씩 짝지어 이미 넣은 것으로 봄. 기준 줄과 먼저 짝짓고, 남은 옛 줄은 매출에만 있는 줄과 짝지음
     * (매출 정산서를 지우고 다시 올리면 이미 넣은 매출 줄이 다시 고를 목록에 나오지 않게). 기준 줄은 번호로 이미 찾은 것도 함께 짝지어, 그 옛 줄이 매출 줄과 잘못 짝지어지지 않게 함
     * @param array{0:array,1:array} $groups [기준 줄, 매출에만 있는 줄]
     */
    private static function moved(string $ym, string $customer, string $section, array $groups, array $known): array
    {
        $open = $groups[0] + $groups[1];
        $old = [];
        foreach ($open ? Db::all('SELECT r.id, r.bill_row_id, r.data FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE s.ym = ? AND r.customer_name = ? AND r.section = ? AND r.bill_row_id IS NOT NULL', [$ym, $customer, $section]) : [] as $r) {
            if (!isset($known[(int)$r['bill_row_id']])) {
                $d = json_decode($r['data'], true);
                $no = $d['order_no'] ?? null;
                $old[(int)$r['id']] = ['dispatch_no' => $section === 'transport' ? $no : null, 'ref_no' => $section === 'transport' ? null : $no, 'work_date' => $d['date'] ?? null,
                    'from_place' => $d['from'] ?? null, 'to_place' => $d['to'] ?? null, 'size' => $d['ton'] ?? $d['size'] ?? null];
            }
        }
        $out = [];
        foreach ($groups as $rows) {
            if (!$old || !$rows) {
                continue;
            }
            [, $old, $left] = CarrierBillController::match($old, $rows);
            $out += array_diff_key($rows, $left);
        }
        return $out;
    }

    private static function number(string $section, array $r): ?string
    {
        return $section === 'transport' ? $r['dispatch_no'] : $r['ref_no'];
    }

    /** 정산서 줄 → 정산 원자료 칸. 추가비는 계약의 추가비와 따로 맞춰야 하므로 운임에서 나눔 */
    private static function data(string $section, array $r): array
    {
        $extra = round((float)$r['extra_supply'], 2);
        $data = ['date' => $r['work_date'], 'order_no' => self::number($section, $r), 'order_no2' => $r['order_no'], 'recipient' => $r['recipient'], 'address' => $r['address'], 'item' => $r['item'],
            ($section === 'transport' ? 'ton' : 'size') => $r['size'], 'from' => $r['from_place'], 'via' => $r['via_place'], 'to' => $r['to_place'], 'note' => $r['note'],
            'qty' => $r['qty'] === null ? null : (float)$r['qty'], 'amount' => round((float)$r['supply'] - $extra, 2), 'other' => $extra ?: null,
            'carrier' => $r['side'] === 'buy' ? $r['carrier_name'] : null, 'side' => $r['side']];
        return array_filter($data, fn($v) => $v !== null && $v !== '');
    }

    /** @return array{0:string,1:string,2:string[]} */
    private static function target(array $in): array
    {
        SettlementController::guard();
        CarrierBillController::guard();
        CarrierBillController::requireSide('buy'); // 매입이 있는지에 따라 기준이 달라지므로 둘 다 볼 수 있어야 함
        CarrierBillController::requireSide('sell');
        $customer = (string)Input::str($in, 'customer', 100);
        if (!in_array($customer, SettlementController::customers(), true)) {
            throw HttpException::validation(['customer' => '고객사를 고르세요.']);
        }
        $sections = array_values(array_intersect(array_keys(self::KIND), array_filter(is_array($in['sections'] ?? null) ? $in['sections'] : [], 'is_string')));
        if (!$sections) {
            throw HttpException::validation(['sections' => '택배비, 반품비, 운송비 가운데 정산 카테고리를 고르세요.']);
        }
        return [SettlementController::ym($in['ym'] ?? ''), $customer, $sections];
    }
}
