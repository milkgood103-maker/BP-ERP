<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

/**
 * 거래명세서·정산서 금액 (DB 를 쓰지 않는 계산만). 양식은 사용자 엑셀의 "거래명세서"·"정산서" 시트.
 * 문서 하나 = 정산월 + 고객사 + 공급자(party). 공급자가 계약 구조에서 받는 금액만 담고, 다른 단계의 금액은 넣지 않음.
 *   role customer: 계약사(0단계)가 고객사에게 청구하는 문서,  role partner: 협력사(1~5차)의 정산서
 */
class Documents
{
    /** 정산서의 구분 → [이름, 내역] (엑셀 정산서 시트의 칸 그대로). 여기 없는 이름은 금액이 있을 때만 줄이 늘어남 */
    public const FORM = [
        'install' => ['설치비', ['설치수수료', '통행료', '사다리차', '양중비', '내림서비스']],
        'parcel' => ['택배비', ['택배비', '기타비용', '작업비', '합포장비']],
        'return' => ['반품비', ['택배비', '기타비용', '반품비', '작업비', '합포장비']],
        'transport' => ['운송비', ['용차비']],
        'storage' => ['보관비', ['보관료']],
        'handling' => ['입출고비', ['입출고비', '컨테이너', '수작업비', '작업비']],
        'etc' => ['기타 정산', ['패널티', '관리비', '사고처리', '비품구매', '제품변제', '운반비', '인력지원비']],
        'labor' => ['도급비', ['도급비']],
    ];
    private const EXTRA_ITEMS = ['toll' => '통행료', 'ladder' => '사다리차', 'lift' => '양중비', 'lower' => '내림서비스'];
    /** 세부 내역에 내보내는 칸. 협력사가 청구한 단가·금액과 메모는 다른 업체에 보이지 않게 넣지 않음 */
    private const DETAIL = ['date', 'reg_date', 'order_no', 'recipient', 'address', 'item_code', 'item', 'type', 'order_type', 'status', 'from', 'via', 'to', 'ton', 'kind', 'load', 'size', 'qty', 'stock', 'center', 'order_no2', 'sheet'];

    public static function key(string $customer, string $party, string $role): string
    {
        return implode('|', [$role, Calc::plain($customer), Calc::plain($party)]);
    }

    /**
     * 확정한 정산본들의 줄 → 문서별 줄
     * @param array $rows [{settlement_id, partner_name, section, customer_name, order_no, data, calc, resolve_as}]
     * @return array{docs:array<string,array>,missing:array<string,int>} missing = 고객사 금액을 알 수 없는 줄 수
     */
    public static function collect(array $rows): array
    {
        $docs = $missing = [];
        foreach ($rows as $r) {
            if ($r['resolve_as'] === 'exclude') {
                continue;
            }
            $calc = $r['calc'];
            $levels = $calc['levels'] ?? [];
            $old = !isset($calc['v']); // v166 까지 확정한 줄: 마지막 단계는 원자료를 준 협력사, 그 금액은 settled
            if (!$levels) { // 계약 없이 [청구대로] 확정했거나 기타 항목: 이 협력사에게 줄 금액만 앎
                $missing[$r['customer_name']] = ($missing[$r['customer_name']] ?? 0) + 1;
                $levels = [['level' => null, 'name' => $r['partner_name'], 'amount' => $calc['settled'] ?? null]];
            }
            $seen = $from = [];
            $order = $calc['order'] ?? SettlementController::orderKey($r, $r['data'] + array_filter(['order_no' => $r['order_no']]));
            foreach ($levels as $i => $l) {
                $payer = $i > 0 ? (string)$levels[$i - 1]['name'] : ($l['level'] === 0 ? $r['customer_name'] : null);
                $from[Calc::plain($l['name'])] ??= $payer;
                if ($l['level'] === 0 && isset($l['free'])) {
                    continue; // 고객사에 청구하지 않고 협력사에만 주는 기타 정산: 고객사 정산서에 0원 줄을 만들지 않음
                }
                $plain = Calc::plain($l['name']);
                if (isset($seen[$plain])) {
                    continue; // 한 업체가 두 단계를 맡으면 위 단계 하나로
                }
                $seen[$plain] = true;
                $role = $l['level'] === 0 ? 'customer' : 'partner';
                $k = self::key($r['customer_name'], $l['name'], $role);
                $docs[$k] ??= ['customer' => $r['customer_name'], 'party' => $l['name'], 'role' => $role, 'levels' => [], 'payers' => [], 'rows' => []];
                if ($l['level'] !== null) {
                    $docs[$k]['levels'][$l['level']] = true;
                }
                if ($i > 0) {
                    $docs[$k]['payers'][$levels[$i - 1]['name']] = true;
                }
                $docs[$k]['rows'][] = self::line($r, $l, $old && $i === count($levels) - 1, $old)
                    + ['payer' => $payer, 'above' => $payer === null ? null : ($from[Calc::plain($payer)] ?? null), 'order' => $order]; // 누가 주는지, 그 업체는 누구에게 받는지 (pairs)
            }
        }
        foreach ($docs as &$d) {
            $d['rows'] = self::once($d['rows']);
            $d['levels'] = array_keys($d['levels']);
            sort($d['levels']);
            $d['payers'] = array_map('strval', array_keys($d['payers']));
        }
        unset($d);
        return ['docs' => $docs, 'missing' => $missing];
    }

    /** 입출고비 시트의 구분(입고·출고)과 단가1 이름 (2027-01-02 사용자): 입고로 올리면 입고비, 출고로 올리면 출고비, 혼용이나 모르면 입출고비. 금액은 그대로 */
    private static function move(array $data, string $file): array
    {
        $way = StockMoves::way($data, $file);
        return ['way' => $way, 'fee' => $way === null || (!empty($data['mix']) && !isset($data['stock_way'])) ? '입출고비' : $way . '비'];
    }

    /**
     * 누가 누구에게 정산하는지의 짝마다 매출·매입 (2027-01-02 사용자). 단계 번호가 아니라 주문마다 실제로 이어진 업체를 따름:
     * 같은 업체 아래에 한진은 3차, 롯데는 4차로 적혀 있어도 둘 다 그 업체가 준 것.
     *  - sale: 그 업체가 payer 에게 받는 공급가(문서의 공급가액과 같음), cost: 그 가운데 아래 업체들에게 주는 공급가. 아래가 없으면 null
     *  - 고객사 한 곳의 문서만 넣을 것
     * @param array<string,array> $docs collect() 의 docs, @param array<string,array> $lines 문서마다 직접 추가한 줄. payer·above 가 있으면 그대로, 없으면 그 문서의 주는 곳이 하나뿐일 때만 이음
     * @return array<array{payer:?string,party:string,role:string,levels:int[],sale:float,cost:?float,unknown:int,cost_unknown:int,counts:array<string,int>}>
     */
    public static function pairs(array $docs, array $lines = []): array
    {
        $plain = fn(?string $n) => $n === null ? '' : Calc::plain($n);
        $only = []; // 업체 → 그 업체에 주는 곳 (한 곳뿐일 때)
        foreach ($docs as $d) {
            $from = [];
            foreach ($d['role'] === 'customer' ? [['payer' => $d['customer']]] : $d['rows'] as $r) {
                if (isset($r['payer'])) {
                    $from[$plain($r['payer'])] = $r['payer'];
                }
            }
            $at = &$only[$plain($d['party'])];
            $at = ($at ?? []) + $from;
            unset($at);
        }
        $one = fn(?string $n) => count($only[$plain($n)] ?? []) === 1 ? reset($only[$plain($n)]) : null;
        $out = $below = [];
        foreach ($docs as $k => $d) {
            $mine = [];
            foreach ($d['rows'] as $r) {
                $mine[$plain($r['payer'] ?? null)]['rows'][] = $r;
                $mine[$plain($r['payer'] ?? null)]['payer'] = $r['payer'] ?? null;
                $below[$plain($r['payer'] ?? null)][$plain($r['above'] ?? null)][$k]['rows'][] = $r;
            }
            foreach ($lines[$k] ?? [] as $l) {
                $payer = $l['payer'] ?? ($d['role'] === 'customer' ? $d['customer'] : $one($d['party']));
                $above = $l['above'] ?? ($d['role'] === 'customer' ? null : $one($payer));
                $mine[$plain($payer)]['lines'][] = $l;
                $mine[$plain($payer)]['payer'] = $payer;
                $below[$plain($payer)][$plain($above)][$k]['lines'][] = $l;
            }
            foreach ($mine as $m) {
                $t = self::totals($m['rows'] ?? [], $m['lines'] ?? []);
                $orders = [];
                foreach ($m['rows'] ?? [] as $i => $r) {
                    $orders[$r['group']][$r['order'] ?? "#$i"] = true; // 주문번호가 같은 줄은 한 건 (정산 검증의 주문건수와 같음)
                }
                foreach ($m['lines'] ?? [] as $i => $l) {
                    $orders[$l['section']]["+$i"] = true;
                }
                $out[] = ['payer' => $m['payer'], 'party' => $d['party'], 'role' => $d['role'], 'levels' => $d['levels'], 'sale' => $t['supply'], 'cost' => null, 'unknown' => $t['unknown'], 'cost_unknown' => 0, 'counts' => array_map('count', $orders)];
            }
        }
        $names = [];
        foreach ($docs as $d) {
            $names += [$plain($d['customer']) => $d['customer'], $plain($d['party']) => $d['party']];
            foreach ($d['rows'] as $r) {
                $names += [$plain($r['payer'] ?? null) => $r['payer'] ?? null];
            }
        }
        $customer = $docs ? $plain(reset($docs)['customer']) : '';
        $has = array_fill_keys(array_map(fn($p) => $plain($p['party']) . '|' . $plain($p['payer']), $out), true);
        foreach ($below as $party => $from) { // 받은 것 없이 주기만 한 곳 (고객사에 청구하지 않는 기타 정산)
            foreach (array_keys($from) as $payer) {
                if (!in_array((string)$party, ['', $customer], true) && !isset($has["$party|$payer"])) {
                    $top = $customer === (string)$payer;
                    $out[] = ['payer' => $names[$payer] ?? null, 'party' => $names[$party] ?? (string)$party, 'role' => $top ? 'customer' : 'partner', 'levels' => $top ? [0] : [], 'sale' => 0.0, 'cost' => null, 'unknown' => 0, 'cost_unknown' => 0, 'counts' => []];
                }
            }
        }
        foreach ($out as &$p) {
            foreach ($below[$plain($p['party'])][$plain($p['payer'])] ?? [] as $b) {
                $t = self::totals($b['rows'] ?? [], $b['lines'] ?? []);
                $p['cost'] = ($p['cost'] ?? 0.0) + $t['supply'];
                $p['cost_unknown'] += $t['unknown'];
            }
        }
        unset($p);
        usort($out, fn($a, $b) => [$a['role'], $a['levels'][0] ?? 9, $a['payer'], $a['party']] <=> [$b['role'], $b['levels'][0] ?? 9, $b['payer'], $b['party']]);
        return $out;
    }

    /** 원자료 금액과 확정 금액이 다른 까닭 */
    public const REASONS = ['exclude' => '정산에서 제외', 'dup' => '중복이라 제외', 'once' => '추가비를 주문당 한 번만 반영', 'manual' => '금액을 직접 정함', 'rate' => '청구율 다름', 'unit' => '단가 오차', 'none' => '정산 금액 없음', 'other' => '계약 금액과 다름'];

    /** 이 가운데 품목 금액(단가)이 다른 까닭. 한 주문에는 하나만 남음 */
    public const PRICE = ['rate', 'unit', 'other', 'manual'];

    /**
     * 협력사가 준 원자료의 금액과 우리가 확정한 금액 비교 (12-24 사용자 "협력사 정산은 얼마인데 정산확정은 얼마이고 오차가 얼마다").
     * 내부 확인용이라 목록과 오차 창에만 쓰고, 거래명세서·정산서(show)에는 넣지 않음.
     *  - 원자료는 한 업체의 금액이므로 그 업체의 단계와만 비교. 매출 청구데이터는 고객사 청구(계약사 단계)와 따로 비교
     *  - 청구 협력사를 비워 둔 정산은 마지막 단계의 파일로 보고(guess), 계약에 없는 택배사·운송사는 따로 한 줄로 그 주문의 마지막 단계와 비교
     *  - 두 금액 모두 공급가, 착불비를 뺀 금액. 원자료에 금액이 없는 줄은 양쪽 다 뺌
     * @param array $rows collect() 와 같은 줄, @param string[] $sides 볼 수 있는 청구데이터 (buy·sell)
     * @return array{list:array<string,array>,hidden:int}
     */
    public static function compare(array $rows, array $sides): array
    {
        $list = $known = $last = [];
        $hidden = 0;
        $levels = function (array $r): array {
            return ($r['calc']['levels'] ?? []) ?: (isset($r['calc']['v']) || !$r['calc'] ? [] : [['level' => null, 'name' => $r['partner_name'], 'amount' => $r['calc']['settled'] ?? null]]);
        };
        foreach ($rows as $r) {
            $ls = $levels($r);
            foreach ($ls as $l) {
                $known[$r['settlement_id'] . '|' . $r['customer_name']][Calc::plain((string)$l['name'])] ??= $l; // 정산마다: 정산 검증(정산 한 건)과 정산서 출력(한 달)의 비교가 같게
            }
            if ($ls) {
                $name = (string)end($ls)['name'];
                $last[$r['settlement_id'] . '|' . $r['customer_name']][$name] = ($last[$r['settlement_id'] . '|' . $r['customer_name']][$name] ?? 0) + 1;
            }
        }
        foreach ($last as &$names) {
            arsort($names);
            $names = (string)array_key_first($names);
        }
        unset($names);
        foreach ($rows as $r) {
            $calc = $r['calc'];
            $data = Calc::charged($r['data'], $calc);
            $customer = $r['customer_name'];
            $side = $data['side'] ?? null;
            if ($side !== null && !in_array($side, $sides, true)) {
                $hidden++;
                continue;
            }
            $ls = $levels($r);
            $sender = trim((string)($data['carrier'] ?? $r['partner_name']));
            $guess = $side === null && $sender === '';
            if ($guess) {
                $sender = $last[$r['settlement_id'] . '|' . $customer] ?? '';
            }
            $level = null; // 비교할 단계
            if ($side === 'sell') {
                $kind = 'sell';
                $sender = '매출 청구데이터';
                $level = ($ls[0]['level'] ?? null) === 0 ? $ls[0] : null;
            } elseif ($hit = $known[$r['settlement_id'] . '|' . $customer][Calc::plain($sender)] ?? null) {
                $kind = $hit['level'] === 0 ? 'customer' : 'partner';
                $sender = $hit['name'];
                foreach ($ls as $l) {
                    if (Calc::plain((string)$l['name']) === Calc::plain($sender)) {
                        $level = $l;
                        break;
                    }
                }
            } else {
                $kind = 'carrier';
                $level = $ls ? end($ls) : null;
            }
            $k = self::key($customer, $sender, $kind);
            $c = &$list[$k];
            $c ??= ['customer' => $customer, 'party' => $sender, 'kind' => $kind, 'against' => [], 'guess' => false, 'bill' => false, 'no_claim' => 0, 'sources' => [], 'claims' => [], 'cod' => 0.0, 'lines' => [], 'rows' => []];
            $c['guess'] = $c['guess'] || $guess;
            $c['bill'] = $c['bill'] || $side !== null;
            $c['sources'][$r['settlement_id']] = $guess || ($c['sources'][$r['settlement_id']] ?? false);
            if ($level) {
                $c['against'][($level['level'] ?? '') . '|' . $level['name']] = ['level' => $level['level'], 'name' => $level['name']];
            }
            if (($calc['claim'] ?? null) === null) {
                $c['no_claim']++;
                unset($c);
                continue;
            }
            $out = $r['resolve_as'] === 'exclude';
            $old = !isset($calc['v']);
            $line = self::line($r, $level ?? ['name' => $sender, 'amount' => null], $old && $level !== null && $level === end($ls), $old);
            $amount = $out ? null : $line['amount'];
            $cod = $line['cod'];
            $c['claims'][$line['group']] = ($c['claims'][$line['group']] ?? 0) + $calc['claim'];
            $c['cod'] += $cod;
            if ($amount !== null) {
                $c['lines'][] = $line;
            }
            // 까닭마다 나눈 금액을 더하면 이 줄의 오차
            $why = [];
            $extra = 0.0; // 원자료의 추가비(와 부가세를 나눈 끝수). 품목 금액(단가)과 나눠 비교
            $diff = $amount === null ? $calc['claim'] - $cod / 1.1 : $calc['claim'] - $amount;
            if ($out) {
                $why[empty($data['resolved']['dup']) ? 'exclude' : 'dup'] = $diff;
            } elseif ($amount === null) {
                $why['none'] = $diff;
            } else {
                $rest = $diff;
                if ($r['resolve_as'] !== 'manual' && !$line['claimed']) {
                    $extra = array_sum(array_map(fn($x) => (float)($data[$x] ?? 0), array_keys(Calc::EXTRAS)));
                    ['base' => $rest, 'extras' => $gaps, 'cut' => $cut] = Calc::gaps($r['section'], $calc, $data, $level['extras'] ?? [], $diff);
                    foreach ($gaps as $x => $v) {
                        $why[$x === 'once' ? $x : "extra:$x"] = $v;
                    }
                    $extra += $cut;
                }
                $far = fn($a, $b, float $by) => is_numeric($a) && is_numeric($b) && abs($a - $b) >= $by;
                $why[$r['resolve_as'] === 'manual' ? 'manual' : ($far($data['rate'] ?? null, $level['rate'] ?? null, 0.0005) ? 'rate' : ($far($data['unit'] ?? null, $level['unit'] ?? null, 1) ? 'unit' : 'other'))] = $rest;
            }
            $c['rows'][] = ['settlement_id' => $r['settlement_id'], 'id' => $r['id'] ?? null, 'price' => $amount === null ? null : [$calc['claim'] - $extra, $calc['claim'] - $extra - $rest], 'group' => $line['group'], 'order_no' => $r['order_no'], 'order' => SettlementController::orderKey($r, $data + array_filter(['order_no' => $r['order_no']])), 'date' => $data['date'] ?? null, 'recipient' => $data['recipient'] ?? null, 'item' => $data['item'] ?? $data['type'] ?? null,
                'claim' => ($amount === null ? $calc['claim'] : $amount + array_sum($why)) - $cod / 1.1, 'amount' => $amount === null ? 0.0 : $amount - $cod / 1.1, 'why' => array_filter(array_map(fn($v) => round($v, 2), $why), fn($v) => abs($v) >= 0.01)];
            unset($c);
        }
        foreach ($list as &$c) {
            $claim = array_map('round', $c['claims']);
            if ($c['cod']) {
                $claim['install'] = ($claim['install'] ?? 0) - round($c['cod'] / 1.1);
            }
            $amount = array_filter(array_column(self::totals($c['lines'], [])['groups'], 'total', 'key'), fn($v, $k) => isset($claim[$k]), ARRAY_FILTER_USE_BOTH);
            $c['groups'] = [];
            foreach ($claim as $k => $v) {
                $c['groups'][$k] = ['claim' => (float)$v, 'amount' => (float)$amount[$k], 'diff' => (float)($v - $amount[$k])];
            }
            foreach (['claim', 'amount', 'diff'] as $k) {
                $c[$k] = (float)array_sum(array_column($c['groups'], $k));
            }
            $c['against'] = array_values($c['against']);
            unset($c['claims'], $c['cod'], $c['lines']);
        }
        unset($c);
        return ['list' => $list, 'hidden' => $hidden];
    }

    /**
     * 오차가 있는 주문. 본체·하체로 나뉜 줄은 한 주문이라 (12-24 사용자) 주문 합계로 비교함: 파일은 한 줄에 다 적고 계약은 두 줄에 나눠도 합계가 같으면 오차가 아님.
     * 품목 금액과 추가비, 추가비의 종류끼리는 서로 지우지 않으므로, 우연히 상쇄되어 합계가 같은 주문은 까닭과 함께 남음
     * @param float $total 전체 오차. 주문별 오차의 합과 다르면 그 차이가 rounding (원 단위 반올림)
     * @return array{reasons:array,orders:array,rounding:float}
     */
    public static function causes(array $rows, float $total): array
    {
        $orders = $reasons = [];
        $base = array_flip(self::PRICE);
        foreach ($rows as $i => $r) {
            $id = implode('|', $r['order'] === null ? ['#', $i] : [$r['settlement_id'], $r['group'], $r['order'], $r['date']]); // 같은 주문번호라도 다른 날 다시 간 것은 따로
            $o = &$orders[$id];
            $o ??= array_intersect_key($r, array_flip(['settlement_id', 'group', 'order_no', 'date', 'recipient'])) + ['ids' => [], 'items' => [], 'prices' => [], 'claim' => 0.0, 'amount' => 0.0, 'why' => []];
            $o['ids'][] = $r['id'];
            if ($r['price']) {
                $o['prices'][] = array_map('round', $r['price']);
            }
            $o['items'][] = $r['item'];
            $o['claim'] += $r['claim'];
            $o['amount'] += $r['amount'];
            foreach ($r['why'] as $k => $v) {
                $o['why'][$k] = ($o['why'][$k] ?? 0) + $v;
            }
            unset($o);
        }
        foreach ($orders as &$o) {
            if ($prices = array_intersect_key($o['why'], $base)) {
                uasort($prices, fn($a, $b) => abs($b) <=> abs($a));
                $o['why'] = array_diff_key($o['why'], $base) + [array_key_first($prices) => array_sum($prices)];
            }
            $claim = round($o['claim']);
            $amount = round($o['amount']);
            $why = array_filter(array_map('round', $o['why']));
            if ($left = $claim - $amount - array_sum($why)) { // 원 단위로 반올림하며 생긴 1원
                $k = $why ? array_key_first($why) : 'other';
                $why[$k] = ($why[$k] ?? 0) + $left;
            }
            $o = ['items' => implode(', ', array_unique(array_filter($o['items'], 'is_string'))), 'claim' => $claim, 'amount' => $amount, 'diff' => $claim - $amount, 'why' => array_filter($why)] + $o;
        }
        unset($o);
        $orders = array_values(array_filter($orders, fn($o) => $o['why']));
        foreach ($orders as $o) {
            foreach ($o['why'] as $k => $v) {
                $reasons[$k] ??= ['key' => $k, 'name' => self::REASONS[$k] ?? (Calc::cats('parcel')[substr($k, 6)] ?? Calc::EXTRAS[substr($k, 6)] ?? '추가비') . ' 다름', 'orders' => 0, 'amount' => 0.0];
                $reasons[$k]['orders']++;
                $reasons[$k]['amount'] += $v;
            }
        }
        usort($orders, fn($a, $b) => abs($b['diff']) <=> abs($a['diff']));
        usort($reasons, fn($a, $b) => abs($b['amount']) <=> abs($a['amount']));
        return ['reasons' => $reasons, 'orders' => $orders, 'rounding' => $total - array_sum(array_column($orders, 'diff'))];
    }

    /** 이름만으로 알 수 있는 전국 택배사 => 문서에 적는 이름. 천일택배처럼 계약사나 협력사이기도 한 업체는 넣지 않음 */
    private const COURIERS = ['한진택배' => '/(^|\|)한진($|\|)|한진택배/u', '롯데택배' => '/(^|\|)롯데($|\|)|롯데(택배|글로벌로지스)/u', 'CJ대한통운' => '/대한통운/u', '로젠택배' => '/로젠/u', '경동택배' => '/경동택배/u', '우체국택배' => '/우체국/u'];

    /** 글자에 전국 택배사가 하나만 들어 있으면 그 이름 */
    public static function nationwide(string $text): ?string
    {
        $hit = array_keys(array_filter(self::COURIERS, fn($re) => preg_match($re, str_replace(' ', '', $text))));
        return count($hit) === 1 ? $hit[0] : null;
    }

    /**
     * 이 줄의 택배사 (세부 시트를 택배사마다 나누는 데 씀). 청구데이터에서 온 줄은 그 자료의 택배사(carrier)를 쓰므로 여기는 직접 올린 파일.
     * 주문의 청구 협력사 → 청구데이터 작성 → 이 줄이 지나는 계약 단계(동급이면 고른 곳 하나) → 파일 이름 차례로 전국 택배사를 찾음.
     * 한진·롯데 같은 전국 택배사는 계약의 협력사로 적혀 있어도 적음 (12-24 사용자: 신도리코 한진 = 택배비1, 롯데 = 택배비2).
     * 그 밖의 협력사는 문서에 나가면 안 되므로, 이름에 택배가 들어 있고 계약 단계에 없는 곳만 적음
     */
    private static function courier(array $r): ?string
    {
        if (isset($r['data']['side'])) {
            return null;
        }
        $name = trim((string)$r['partner_name']);
        $levels = array_map(fn($l) => (string)$l['name'], $r['calc']['levels'] ?? []);
        $hit = self::nationwide((string)($r['data']['worker'] ?? '')) ?? self::nationwide($name);
        if ($hit !== null) {
            return $hit;
        }
        if (Calc::isCourier($name) && !in_array(Calc::plain($name), array_map([Calc::class, 'plain'], $levels), true)) {
            return $name;
        }
        return self::nationwide(implode('|', $levels)) ?? self::nationwide((string)($r['file_name'] ?? ''));
    }

    /** 한 줄에서 이 공급자가 받는 금액과 내역별 나눔 */
    private static function line(array $r, array $level, bool $last, bool $old): array
    {
        $calc = $r['calc'];
        $data = Calc::charged($r['data'], $calc);
        $claimed = $last && isset($calc['claim']) && ($calc['settled'] ?? null) == $calc['claim'];
        $amount = $last ? ($calc['settled'] ?? null) : $level['amount'];
        // 추가비: 청구대로 확정한 금액이면 정산본의 칸, 계약 금액이면 이 단계의 계약 실비
        $extras = array_filter(array_map('floatval', $claimed ? array_intersect_key($data, Calc::EXTRAS) : ($level['extras'] ?? [])));
        $section = $r['section'];
        $text = Calc::squash(implode(' ', array_map(fn($k) => $data[$k] ?? '', ['order_type', 'status', 'kind', 'load', 'size'])));
        $group = $section === 'parcel' && preg_match('/반품|회수/u', $text) ? 'return' : $section;
        $items = $parts = [];
        if ($amount !== null) {
            foreach ($extras as $k => $v) {
                $name = $section === 'install' ? (self::EXTRA_ITEMS[$k] ?? '기타 추가비') : ($section === 'parcel' || $section === 'return' ? '기타비용' : null); // 운송 추가비는 엑셀 정산서에 칸이 없어 용차비에 들어가고, 운송비 시트에 나눠 적음
                if ($name) {
                    $items[$name] = ($items[$name] ?? 0) + $v;
                }
            }
            // 택배비 단가를 이루는 작업비·합포장비. 직접 고친 금액이면 나누지 않음
            $parts = (!$claimed || $section === 'handling') && isset($level['parts']) && abs(array_sum(array_filter($level['parts'], 'is_numeric')) + array_sum($extras) - $amount) < 1 ? $level['parts'] : [];
            foreach (['work' => '작업비', 'pack' => '합포장비'] as $k => $name) {
                if (!empty($parts[$k])) {
                    $items[$name] = $parts[$k];
                }
            }
            $main = match ($group) {
                'install' => '설치수수료', 'parcel' => '택배비', 'return' => '반품비', 'transport' => '용차비', 'labor' => '도급비', 'storage' => '보관료',
                'handling' => preg_match('/cont|컨테이너|컨/u', $text) ? '컨테이너' : (preg_match('/수작업|벌크/u', $text) ? '수작업비' : '입출고비'),
                default => self::etc((string)($data['item'] ?? '')),
            };
            $items[$main] = ($items[$main] ?? 0) + $amount - array_sum($items);
        }
        $region = $calc['region'] ?? null;
        // 롯데택배의 크기는 파일의 세변합 숫자 대신 변환한 운임타입 (12-26 사용자). 직접 올린 파일에는 줄마다 택배사가 없으므로 이 줄의 택배사를 찾아서 정함
        $parcel = $section === 'parcel' || $section === 'return';
        $courier = !$parcel ? null : (isset($data['carrier']) ? self::nationwide((string)$data['carrier']) ?? $data['carrier'] : self::courier($r));
        $type = $parcel ? Calc::parcelType($courier, $data['size'] ?? null) : null;
        return [
            'settlement_id' => $r['settlement_id'], 'own' => $last, 'claimed' => $claimed, 'group' => $group, 'amount' => $amount, 'items' => $items,
            'cod' => $group === 'install' ? (float)($data['cod'] ?? 0) : 0.0,
            'dup' => !$old || ($r['order_no'] ?? null) === null ? null : implode('|', [$section, Calc::waybill($section, $r['order_no']), Calc::squash(Calc::source($section, $data, true)), Calc::squash(($data['order_type'] ?? '') . '|' . ($data['status'] ?? ''))]),
            'detail' => (empty($data['chain']) ? [] : ['entry' => 1, 'form' => $data['item']] + array_intersect_key($data, array_flip(['goods', 'remark', 'note']))) + ($section !== 'handling' ? [] : self::move($data, (string)($r['file_name'] ?? '')) + ['more' => DocColumns::raw($data), 'handling_plt' => ($calc['qty_unit'] ?? null) === Calc::PER_PLT, 'handling_order' => ($calc['qty_unit'] ?? null) === Calc::PER_ORDER, 'grade' => $calc['grade'] ?? null, 'note' => empty($calc['held']) ? $data['note'] ?? (empty($data['free']) ? null : '오출고 회송건') : implode(' · ', array_filter([$data['status'] ?? null, $data['note'] ?? null])), 'held' => empty($calc['held']) ? null : ($data['status'] ?? null), 'type' => $data['type'] ?? null, 'ea' => $data['ea'] ?? null, 'works' => $parts ? array_map(fn($w, $u) => ['label' => $w['label'], 'qty' => $w['qty'], 'unit' => $u], $calc['works'] ?? [], $level['parts']['work_units'] ?? []) : []])
                + ($type ? ['size' => $type['type']] : []) + (empty($calc['pallet']['daily']) || !isset($data['daily']) ? [] : ['daily' => $data['daily'], 'factor' => $calc['pallet']['times'] ?? $calc['pallet']['factor'] ?? 1]) + array_intersect_key($data, array_flip(self::DETAIL)) + ['settlement' => $r['settlement_id'], 'form' => $items ? array_key_last($items) : null, 'items' => $items, 'carrier' => $courier,
                'extra_names' => implode(', ', array_intersect_key(Calc::EXTRAS, $extras)), 'plt' => $calc['pallet']['plt'] ?? null, 'per_plt' => $calc['pallet']['per_plt'] ?? null, 'qty_unit' => $calc['qty_unit'] ?? null] + [
                'region' => $region ? Calc::REGIONS[$region] : null, 'cod' => $group === 'install' ? ($data['cod'] ?? null) : null, 'extra' => array_sum($extras) ?: null,
                'unit' => $claimed ? ($data['unit'] ?? null) : (isset($level['unit'], $level['fee_rate']) ? round($level['unit'] * (1 - $level['fee_rate'] / 100), 2) : ($level['unit'] ?? null)), 'rate' => $claimed && !isset($calc['pay']['rate']) ? ($data['rate'] ?? $level['rate'] ?? null) : ($level['rate'] ?? null), 'pay' => $calc['pay']['label'] ?? null,
                'charge_qty' => $level['qty'] ?? $calc['qty'] ?? null, 'amount' => $amount,
            ],
        ];
    }

    /**
     * 재고확인증 (12-22 사용자, 엑셀 "재고확인증"): 이 공급자가 보관비를 받는 재고를 품목별로 더함. 센터가 달라도 한 줄 (엑셀과 같음)
     * @return array{items:array<int,array{code:string,name:string,qty:float}>,excluded:int} excluded = 정산에서 제외해 빠진 재고 줄 수
     */
    public static function stock(array $rows, string $party, string $role): array
    {
        $items = [];
        $excluded = 0;
        foreach ($rows as $r) {
            if ($r['section'] !== 'storage' || !isset($r['data']['stock'])) {
                continue;
            }
            $mine = false;
            foreach ($r['calc']['levels'] ?? [] as $l) {
                $mine = $mine || (Calc::plain((string)$l['name']) === Calc::plain($party) && ($l['level'] === 0) === ($role === 'customer'));
            }
            if (!$mine) {
                continue;
            }
            if ($r['resolve_as'] === 'exclude') {
                $excluded++;
                continue;
            }
            if (!empty($r['calc']['pallet']['daily']) && (float)$r['data']['stock'] == 0.0) { // 일별 파레트는 한 달 사이 다 나간 품목도 있음. 재고확인증에는 남은 것만 (사용자 엑셀과 같음)
                continue;
            }
            $code = trim((string)($r['data']['item_code'] ?? ''));
            $name = trim((string)($r['data']['item'] ?? $r['data']['type'] ?? ''));
            $k = $code !== '' ? 'c' . $code : 'n' . $name;
            $items[$k] ??= ['code' => $code, 'name' => $name, 'qty' => 0.0];
            $items[$k]['qty'] += (float)$r['data']['stock'];
        }
        return ['items' => array_values($items), 'excluded' => $excluded];
    }

    private static function etc(string $item): string
    {
        foreach (self::FORM['etc'][1] as $name) {
            if ($name !== '기타' && str_contains(Calc::squash($item), $name)) {
                return $name;
            }
        }
        return '기타';
    }

    /** v166 까지 확정한 것만 (그 뒤로는 정산 검증에서 중복을 먼저 처리함). 1차와 3차가 정산본을 따로 보내면 같은 주문이 두 번 들어옴. 이 공급자가 직접 보낸 정산본을 쓰고, 없으면 먼저 올린 것 */
    private static function once(array $rows): array
    {
        $pick = [];
        foreach ($rows as $r) {
            if ($r['dup'] !== null) {
                $now = $pick[$r['dup']] ?? null;
                if (!$now || ($r['own'] && !$now[1])) {
                    $pick[$r['dup']] = [$r['settlement_id'], $r['own']];
                }
            }
        }
        return array_values(array_filter($rows, fn($r) => $r['dup'] === null || $pick[$r['dup']][0] === $r['settlement_id']));
    }

    /**
     * 정산서 표와 합계
     * @param array $rows collect() 의 rows, @param array $lines 직접 추가한 줄 [{section, item, amount}]
     * @return array{groups:array,cod:float,supply:float,vat:float,total:float,unknown:int}
     */
    public static function totals(array $rows, array $lines): array
    {
        $sum = [];
        $cod = 0.0;
        $unknown = 0;
        foreach ($rows as $r) {
            if ($r['amount'] === null) {
                $unknown++;
                continue;
            }
            $cod += $r['cod'];
            foreach ($r['items'] as $name => $v) {
                $sum[$r['group']][$name] = ($sum[$r['group']][$name] ?? 0) + $v;
            }
        }
        foreach ($lines as $l) {
            $sum[$l['section']][$l['item']] = ($sum[$l['section']][$l['item']] ?? 0) + (float)$l['amount'];
        }
        $codSupply = round($cod / 1.1); // 착불비는 부가세가 든 금액 (Calc::totals 와 같음)
        $groups = [];
        $supply = 0.0;
        foreach (self::FORM as $k => [$label, $names]) {
            $items = [];
            foreach (array_unique(array_merge($names, array_keys($sum[$k] ?? []))) as $name) {
                $items[] = ['name' => (string)$name, 'amount' => round($sum[$k][$name] ?? 0)];
            }
            $subtotal = array_sum(array_column($items, 'amount'));
            $total = $subtotal - ($k === 'install' ? $codSupply : 0);
            $groups[] = ['key' => $k, 'label' => $label, 'items' => $items, 'subtotal' => $subtotal, 'total' => $total];
            $supply += $total;
        }
        $vat = round($supply * 0.1);
        return ['groups' => $groups, 'cod' => $codSupply, 'supply' => $supply, 'vat' => $vat, 'total' => $supply + $vat, 'unknown' => $unknown];
    }
}
