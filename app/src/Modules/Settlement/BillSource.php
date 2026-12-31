<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/**
 * 올려 둔 택배·수송 정산서를 원자료로 가져와 정산을 만듦 (12-22 사용자: 협력사가 준 정산서는 원자료일 뿐, 고객사와 1~5차 정산은 우리가 만듦).
 *  - 매입 정산서(협력사가 청구)의 줄이 기준. 그 달·고객사·구분에 매입이 하나도 없을 때만 매출 정산서의 줄을 씀
 *  - 둘 다 있으면 매출에만 있는 줄은 직원이 고른 것만 넣음 (장소 표기가 달라 짝을 못 찾은 같은 운행이 두 번 들어가지 않게)
 *  - 운송비는 수송 정산의 배차가 먼저 (12-24 사용자): 배차 금액으로 정산하고, 배차가 없는 운행만 청구데이터에서 가져옴. 맞추는 규칙은 TripMatch
 *  - 운송비는 청구데이터에서 정한 청구처의 정산으로 들어감 (PAYER, 12-24 사용자). 배차와 이은 줄은 배차의 청구처를 따름
 *  - 당사 부담·뺀 줄은 가져오지 않음. 금액은 참고라 부가세를 뺀 공급가로 옮김
 */
class BillSource
{
    /** 정산 카테고리 → 정산서 구분 */
    private const KIND = ['parcel' => 'parcel', 'return' => 'parcel', 'transport' => 'transport'];
    /** 이 줄을 정산할 고객사: 정한 청구처 이름의 계약이 있으면 그 이름, 없으면 줄의 고객사 (배차의 청구처와 같은 규칙) */
    public const PAYER = '(CASE WHEN COALESCE(r.bill_to, r.bill_raw) IS NULL THEN r.customer_name ELSE COALESCE((SELECT k.customer_name FROM contracts k WHERE k.customer_name = COALESCE(r.bill_to, r.bill_raw) LIMIT 1), r.customer_name) END)';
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
                'made' => (int)Db::value('SELECT COUNT(*) FROM partner_settlements WHERE ym = ? AND customer_list = ? AND category = ?', [$ym, $customer, $section]),
                'trips' => $section !== 'transport' ? null : ['cnt' => count($p['trips']), 'sale' => array_sum(array_map(fn($t) => TripMatch::share($t, $customer)['sale'], $p['trips'])), 'used' => $p['trips_used'], 'hold' => $p['hold'], 'away' => $p['away'], 'exists' => $p['trips_any']]];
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
                    // 배차 줄은 [배차], 청구데이터 줄은 [줄]로 표시해 일자 순서로
                    $rows = array_merge(array_map(fn($t) => ['trip' => $t, 'work_date' => $t['date'], 'side' => 'buy', 'carrier_name' => $t['haul_name'] ?? $t['carrier_name']], array_values($p['trips'])), $rows);
                    if ($p['trips']) {
                        usort($rows, fn($a, $b) => ($a['work_date'] ?? '') <=> ($b['work_date'] ?? ''));
                        TripMatch::link($p['links']); // 자동으로 맞춘 것을 적어 둠: 나중에 배차를 고쳐도 같은 운행이 청구데이터로 다시 들어오지 않게
                    }
                    $parts = array_chunk($rows, self::CHUNK);
                    foreach ($parts as $n => $part) {
                        $carriers = array_unique(array_column(array_filter($part, fn($r) => $r['side'] === 'buy' && $r['carrier_name'] !== null), 'carrier_name'));
                        $ids[] = SettlementController::create([
                            'ym' => $ym, 'category' => $section, 'customer_list' => $customer, 'partner_name' => mb_substr(implode(', ', $carriers), 0, 100),
                            'file_name' => implode('·', array_filter([$p['trips'] ? '수송 정산' : null, count($p['trips']) < count($rows) ? '청구데이터' : null])) . ' (' . ($section === 'transport' ? '수송' : '택배') . ')' . (count($parts) > 1 ? ' (' . ($n + 1) . '/' . count($parts) . ')' : ''),
                        ], array_map(fn($r, $i) => isset($r['trip']) ? [$i, $section, $customer, TripMatch::data($r['trip']), null, $r['trip']['id']] : [$i, $section, $customer, self::data($section, $r), (int)$r['id']], $part, array_keys($part)));
                    }
                }
                if ($picked) {
                    throw new HttpException(409, '고른 매출 줄이 그사이 바뀌었습니다. 새로 열어 다시 골라 주세요.');
                }
                return $ids;
            });
        } catch (\PDOException $e) {
            if ($e->getCode() === '23000') {
                throw new HttpException(409, '다른 직원이 같은 운행이나 정산서 줄을 먼저 가져갔습니다. 새로 열어 확인해 주세요.');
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
     * $done 이면 확정한 정산에 든 것(done)도 함께 (정산 진행). $only 고객사의 아직 안 만든 것만 (정산 마감)
     */
    public static function pending(string $ym, bool $done = false, ?string $only = null): array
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
        foreach ($only !== null ? [] : ['draft' => '<>'] + ($done ? ['done' => '='] : []) as $state => $is) {
            foreach (Db::all("SELECT " . self::PAYER . " AS customer_name, $sum JOIN partner_settlement_rows p ON p.bill_row_id = r.id JOIN partner_settlements s ON s.id = p.settlement_id WHERE $live AND s.status $is 'confirmed' GROUP BY 1, b.kind, b.side, b.carrier_name, r.is_return", [$ym]) as $r) {
                $add($state, $r['customer_name'], $r, (float)$r['supply'], (int)$r['cnt']);
            }
            // 배차로 정산에 넣은 운행을 청구한 줄
            foreach (Db::all("SELECT " . self::PAYER . " AS customer_name, $sum JOIN dispatches d ON d.dispatch_no = r.dispatch_no JOIN partner_settlement_rows p ON p.dispatch_id = d.id AND p.customer_name = " . self::PAYER . " JOIN partner_settlements s ON s.id = p.settlement_id WHERE $live AND b.side = 'buy' AND s.status $is 'confirmed' GROUP BY 1, b.kind, b.side, b.carrier_name, r.is_return", [$ym]) as $r) {
                $add($state, $r['customer_name'], $r, (float)$r['supply'], (int)$r['cnt']);
            }
        }
        foreach ($only !== null ? [] : Db::all("SELECT $sum WHERE $live AND " . self::PAYER . " IS NULL GROUP BY b.kind, b.side, b.carrier_name, r.is_return", [$ym]) as $r) {
            $add('unlinked', null, $r, (float)$r['supply'], (int)$r['cnt']);
        }
        foreach (Db::all("SELECT DISTINCT " . self::PAYER . " AS customer_name, b.kind FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id LEFT JOIN partner_settlement_rows p ON p.bill_row_id = r.id WHERE $live AND p.id IS NULL HAVING customer_name IS NOT NULL", [$ym]) as $c) {
            if ($only !== null && Calc::plain($c['customer_name']) !== Calc::plain($only)) {
                continue;
            }
            foreach (self::plan($ym, $c['customer_name'], array_keys(self::KIND, $c['kind'], true)) as $p) {
                foreach ($p['rows'] + $p['waiting'] as $r) {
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
            foreach (Db::all('SELECT r.id, ' . self::PAYER . ' AS customer_name, r.is_own, r.is_return, r.excluded FROM carrier_bill_rows r WHERE r.id IN (' . implode(',', $ids) . ')') as $r) {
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
            [$side, $base, $extra, $pairs, $moved] = $kinds[$kind];
            $trip = ['trips' => [], 'trips_used' => 0, 'trips_any' => false, 'links' => [], 'waiting' => [], 'hold' => 0, 'away' => 0];
            if ($section === 'transport') {
                [$base, $extra, $trip] = self::trips($ym, $customer, $base, $extra, $pairs);
                $trip['away'] += $moved;
            }
            $mine = fn(array $rows) => array_filter($rows, fn($r) => $section === 'transport' || (bool)$r['is_return'] === ($section === 'return'));
            [$base, $extra] = [$mine($base), $mine($extra)];
            $used = self::used($customer, $section, $base + $extra);
            $used += self::moved($ym, $customer, $section, [$base, array_diff_key($extra, $used)], $base + $extra);
            $out[$section] = ['side' => $side, 'rows' => array_diff_key($base, $used), 'used' => count(array_intersect_key($base, $used)), 'extra' => array_diff_key($extra, $used)] + $trip;
        }
        return $out;
    }

    /**
     * 운송비: 배차를 먼저 넣고, 배차와 이은 청구 줄은 빼서 같은 운행이 한 번만 들어가게 함
     *   waiting = 아직 정산에 넣지 않은 배차를 청구했거나 hold 인 줄 (정산서 출력의 '아직 확정하지 않은 청구데이터')
     *   hold = 비슷한 배차가 있어 사람이 정해야 하는 줄 수, away = 이은 배차가 이 고객사의 이 달 청구 대상이 아닌 줄 수 (다른 달, 당사 귀책, 다른 청구처)
     * @param array $pairs 매출 줄 번호 => 짝인 매입 줄 번호. 한쪽만 배차와 이었어도 같은 운행
     * @return array{0:array,1:array,2:array}
     */
    private static function trips(string $ym, string $customer, array $base, array $extra, array $pairs): array
    {
        $m = TripMatch::match($ym);
        [$open, $used] = TripMatch::open($ym, $customer, $m);
        $all = $base;
        $links = $hold = $away = $waiting = [];
        // 배차 없이 이미 정산에 넣은 청구 줄과 비슷한 배차(나중에 만든 배차 등)는 그 줄을 잇거나 "배차 없는 운행"으로 정할 때까지 넣지 않음. 넣으면 같은 운행이 두 번
        $picks = array_filter($m['state'], fn($s) => $s['dispatch'] === null && $s['cand'] && array_intersect($s['cand'], array_keys($open)));
        foreach (array_chunk(array_keys($picks), 1000) as $ids) {
            foreach (Db::all('SELECT DISTINCT bill_row_id FROM partner_settlement_rows WHERE customer_name = ? AND COALESCE(resolve_as, \'\') <> \'exclude\' AND bill_row_id IN (' . implode(',', $ids) . ')', [$customer]) as $r) {
                $id = (int)$r['bill_row_id'];
                $hold[$id] = true;
                $open = array_diff_key($open, array_flip($picks[$id]['cand']));
            }
        }
        $mine = fn(int $d) => $m['trips'][$d]['ym'] === $ym && TripMatch::share($m['trips'][$d], $customer) !== null;
        $mate = $pairs + array_flip($pairs);
        foreach ($m['state'] as $id => $s) {
            if ($s['dispatch'] !== null && $s['auto'] && $mine($s['dispatch'])) {
                $links[$id] = $s['dispatch'];
            }
        }
        foreach (array_keys($base + $extra) as $id) {
            $own = $m['state'][$id] ?? null;
            $other = isset($mate[$id]) ? ($m['state'][$mate[$id]] ?? null) : null;
            $d = $own['dispatch'] ?? $other['dispatch'] ?? null;
            if ($d !== null) {
                // 취소된 배차를 청구한 줄은 정말 있었던 운행인지 사람이 정해야 함
                if ($m['trips'][$d]['status'] === 'cancelled') {
                    $hold[$id] = true;
                } else {
                    $waiting += isset($open[$d]) && isset($all[$id]) ? [$id => $all[$id]] : [];
                    $away += $mine($d) ? [] : [$id => true];
                    unset($base[$id], $extra[$id]);
                }
            } elseif (!empty($own['cand']) || !empty($other['cand'])) {
                $hold[$id] = true;
            }
        }
        return [array_diff_key($base, $hold), array_diff_key($extra, $hold), ['trips' => $open, 'trips_used' => $used, 'trips_any' => $open || $used, 'links' => $links, 'waiting' => $waiting + array_intersect_key($base, $hold), 'hold' => count($hold), 'away' => count($away)]];
    }

    /** 기준이 되는 줄과, 매출에만 있는 줄 @return array{0:string,1:array,2:array,3:array<int,int>,4:int} 짝지은 매출 줄 => 매입 줄, 반대쪽 줄의 청구처를 바꿔 뺀 줄 수 */
    private static function kind(string $ym, string $customer, string $kind): array
    {
        $list = ['sell' => [], 'buy' => []];
        foreach (Db::all("SELECT r.*, r.amount / IF(b.vat_included = 1, 1.1, 1) AS supply, r.extra / IF(b.vat_included = 1, 1.1, 1) AS extra_supply, b.side, b.kind, b.carrier_name
            FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id WHERE b.ym = ? AND " . ($kind === 'transport' ? self::PAYER : 'r.customer_name') . " = ? AND b.kind = ? AND b.status = 'ready' AND r.excluded IS NULL AND r.is_own = 0 ORDER BY r.work_date, r.id", [$ym, $customer, $kind]) as $r) {
            $list[$r['side']][(int)$r['id']] = $r;
        }
        // 매입 줄만 다른 청구처로 바꿨는데 같은 운행의 매출 줄이 이 고객사에 남아 있으면(또는 그 반대) 두 곳에 청구되므로 뺌
        $moved = 0;
        foreach ($kind === 'transport' ? Db::all('SELECT r.*, b.side FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id WHERE b.ym = ? AND r.customer_name = ? AND b.kind = \'transport\' AND b.status = \'ready\' AND r.excluded IS NULL
            AND COALESCE(r.bill_to, r.bill_raw) IS NOT NULL AND (r.is_own = 1 OR NOT (' . self::PAYER . ' <=> ?)) ORDER BY r.work_date, r.id', [$ym, $customer, $customer]) : [] as $r) {
            $gone[$r['side']][(int)$r['id']] = $r;
        }
        foreach ($gone ?? [] as $side => $rows) {
            $to = $side === 'buy' ? 'sell' : 'buy';
            $left = CarrierBillController::match($rows, $list[$to])[2];
            $moved += count($list[$to]) - count($left);
            $list[$to] = $left;
        }
        if (!$list['buy']) {
            return ['sell', $list['sell'], [], [], $moved];
        }
        [$pairs, $extra] = CarrierBillController::match($list['sell'], $list['buy']);
        return ['buy', $list['buy'], $extra, array_column(array_map(fn($p) => [(int)$p[0]['id'], (int)$p[1]['id']], $pairs), 1, 0), $moved];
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
                    foreach ($section === 'transport' ? [$no] : Calc::waybillForms($no) as $form) { // 전에 하이픈을 넣어 저장한 정산과도 같은 번호
                        $by[$form][] = $id;
                    }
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
                $old[(int)$r['id']] = ['dispatch_no' => $section === 'transport' ? $no : null, 'ref_no' => $section === 'transport' ? null : Calc::waybill($section, $no), 'work_date' => $d['date'] ?? null,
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
    public static function data(string $section, array $r): array
    {
        $extra = round((float)$r['extra_supply'], 2);
        $data = ['date' => $r['work_date'], 'order_no' => self::number($section, $r), 'order_no2' => $r['order_no'], 'recipient' => $r['recipient'], 'address' => $r['address'], 'item' => $r['item'],
            ($section === 'transport' ? 'ton' : 'size') => $r['size'], 'from' => $r['from_place'], 'via' => $r['via_place'], 'to' => $r['to_place'], 'note' => mb_substr(implode(' · ', array_filter([$r['reason'], $r['note']], fn($v) => $v !== null)), 0, 200),
            'qty' => $r['qty'] === null ? null : (float)$r['qty'], 'amount' => round((float)$r['supply'] - $extra, 2), 'other' => $extra ?: null,
            'carrier' => $r['side'] === 'buy' ? $r['carrier_name'] : null, 'side' => $r['side'], 'cm' => $section === 'transport' || ($r['size_cm'] ?? null) === null ? null : (float)$r['size_cm'], 'pay' => $r['pay_term'] ?? null];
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
