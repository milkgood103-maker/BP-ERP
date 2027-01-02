<?php
declare(strict_types=1);

namespace App\Modules\Profit;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Attendance\PunchController;
use App\Modules\Settlement\Calc as Settle;
use App\Modules\Settlement\DocumentController;
use App\Modules\Settlement\Documents;
use App\Modules\Settlement\SettlementController;
use App\Modules\Transport\ChargeCalculator;

/**
 * 손익 관리 (12-29): 고객사별·센터별 월 손익. 다른 메뉴에서 확정한 금액을 모으기만 하고 새로 적는 것은 지출과 나누는 비율뿐.
 *  - 모두 공급가. 확정하지 않은 것은 넣지 않고 빠진 것(gaps)으로 알림
 *  - 급여가 센터별로 보이므로 권한은 profit.view (기본 대표만)
 */
class ProfitController
{
    public const KINDS = SettlementController::SECTIONS + ['fault' => '귀책 비용', 'payroll' => '급여·회사 부담금', 'outsource' => '도급비 지급', 'temp' => '임시직', 'supply' => '비품', 'fixed' => '고정비', 'expense' => '지출'];

    public function index(Request $req): array
    {
        self::guard();
        $ym = self::ym((string)$req->query('ym', date('Y-m')));
        [$entries, $names, $gaps] = $this->collect($ym);
        [$links, $rows] = $this->links($names);
        $set = self::settings();
        $r = Calc::build($entries, $links, $set['common']);
        $cust = $cent = [];
        foreach ($r['customers'] as $k => $x) {
            $cust[] = ['name' => $names[$k] ?? (string)$k, 'linked' => !empty($links[$k])] + $x;
        }
        foreach ($r['centers'] as $k => $x) {
            $cent[] = ['name' => (string)$k, 'loose' => $r['loose'][$k] ?? 0] + $x;
        }
        usort($cust, fn($a, $b) => $b['sale'] <=> $a['sale'] ?: strcmp($a['name'], $b['name']));
        usort($cent, fn($a, $b) => ($a['name'] === '') <=> ($b['name'] === '') ?: $b['sale'] <=> $a['sale'] ?: strcmp($a['name'], $b['name']));
        return ['ym' => $ym, 'customers' => $cust, 'centers' => $cent, 'gaps' => $gaps, 'labels' => self::KINDS, 'settings' => $set, 'links' => $rows, 'can_edit' => Auth::can('profit.edit'),
            'center_names' => self::centers(), 'customer_names' => SettlementController::customers(), 'level_names' => $this->levelNames()]
            + array_intersect_key($r, ['total' => 1, 'kinds' => 1, 'common' => 1, 'common_left' => 1]);
    }

    /** 최근 여섯 달 합계 */
    public function trend(Request $req): array
    {
        self::guard();
        $ym = self::ym((string)$req->query('ym', date('Y-m')));
        $common = self::settings()['common'];
        $out = [];
        for ($i = 5; $i >= 0; $i--) {
            $at = date('Y-m', strtotime("$ym-01 -$i month"));
            [$entries, $names] = $this->collect($at);
            $out[] = ['ym' => $at] + Calc::build($entries, $this->links($names)[0], $common)['total'];
        }
        return ['items' => $out];
    }

    /** {ours: 우리 회사로 볼 이름들, common, links: [{customer, center, sale_pct, cost_pct}]} */
    public function save(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $ours = array_values(array_unique(array_filter(array_map(fn($v) => mb_substr(trim((string)$v), 0, 100), (array)($in['ours'] ?? [])))));
        $rows = [];
        $was = Db::all('SELECT customer_name, center FROM profit_links');
        foreach ((array)($in['links'] ?? []) as $l) {
            [$who, $where] = [Input::str((array)$l, 'customer', 100), Input::str((array)$l, 'center', 100)];
            if ($who === null || $where === null) {
                continue;
            }
            $who = \App\Modules\Core\Names::partner($who, 'links', '고객사', array_column($was, 'customer_name'), SettlementController::customers());
            $where = \App\Modules\Core\Names::center($where, 'links', '센터', array_column($was, 'center'));
            $r = ['customer_name' => $who, 'center' => $where];
            foreach (['sale_pct', 'cost_pct'] as $k) {
                $v = trim((string)($l[$k] ?? ''));
                if ($v !== '' && (!is_numeric($v) || $v < 0 || $v > 100)) {
                    throw new HttpException(422, "$who · $where 의 비율은 0에서 100 사이로 적어 주세요.");
                }
                $r[$k] = $v === '' ? null : round((float)$v, 2);
            }
            $rows[Settle::plain($who) . '|' . $where] = $r;
        }
        foreach (['sale_pct' => ['customer_name', '매출을 나누는 비율'], 'cost_pct' => ['center', '비용 몫']] as $k => [$by, $label]) {
            $sum = $open = [];
            foreach ($rows as $r) {
                $sum[$r[$by]] = ($sum[$r[$by]] ?? 0) + (float)$r[$k];
                $open[$r[$by]] = ($open[$r[$by]] ?? false) || $r[$k] === null;
            }
            foreach ($sum as $name => $v) {
                if ($v > 100.001 || ($k === 'sale_pct' && !$open[$name] && $v < 99.999)) {
                    throw new HttpException(422, "{$name}의 {$label} 합이 " . rtrim(rtrim(number_format($v, 2), '0'), '.') . '%입니다. ' . ($v > 100 ? '100%를 넘지 않게' : '100%가 되게') . ' 고쳐 주세요.');
                }
            }
        }
        Db::transaction(function () use ($ours, $rows, $in) {
            $old = [self::settings(), Db::all('SELECT customer_name, center, sale_pct, cost_pct FROM profit_links')];
            Db::query('DELETE FROM profit_links');
            foreach ($rows as $r) {
                Db::insert('profit_links', $r);
            }
            foreach (['ours' => json_encode($ours, JSON_UNESCAPED_UNICODE), 'common' => (string)Input::bool($in, 'common')] as $k => $v) {
                Db::query('INSERT INTO profit_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [$k, $v]);
            }
            Audit::log('profit', 'settings', null, 'update', ['before' => $old]);
        });
        return ['ok' => true];
    }

    // ───────── 모으기 ─────────

    /**
     * 정산 진행 화면에 보일 고객사별 매출·매입 (12-31 사용자). 손익 관리와 같은 줄을 써서 금액이 같음. 급여·센터·지출 등은 넣지 않음.
     * 권한은 부르는 쪽에서 확인
     * @return array{0:array<string,array{customer:string,sale:int,cost:int,kinds:array<string,int[]>}>,1:string[]} [고객사 키 → 금액, 빠진 것]
     */
    public static function trade(string $ym): array
    {
        $out = $gaps = [];
        $add = function (string $kind, ?string $customer, ?string $center, $sale, $cost) use (&$out): void {
            [$s, $b] = [(int)round((float)$sale), (int)round((float)$cost)];
            if (!$s && !$b) {
                return;
            }
            $c = &$out[Settle::plain((string)$customer)];
            $c ??= ['customer' => (string)$customer, 'sale' => 0, 'cost' => 0, 'kinds' => []];
            $c['sale'] += $s;
            $c['cost'] += $b;
            $c['kinds'][$kind] = [($c['kinds'][$kind][0] ?? 0) + $s, ($c['kinds'][$kind][1] ?? 0) + $b];
        };
        $me = new self();
        [$trips, $all] = $me->settled($ym, $add, $gaps);
        $me->transport("$ym-01", date('Y-m-t', strtotime("$ym-01")), $trips, $all, $add);
        return [$out, array_column($gaps, 'text')];
    }

    /** @return array{0:array,1:array<string,string>,2:array} [줄, 고객사 키 → 이름, 빠진 것] */
    private function collect(string $ym): array
    {
        $entries = $names = $gaps = [];
        [$from, $to] = ["$ym-01", date('Y-m-t', strtotime("$ym-01"))];
        $add = function (string $kind, ?string $customer, ?string $center, $sale, $cost) use (&$entries, &$names): void {
            $key = $customer === null || $customer === '' ? '' : Settle::plain($customer);
            if ($key !== '') {
                $names[$key] ??= $customer;
            }
            if (round((float)$sale) || round((float)$cost)) {
                $entries[] = ['kind' => $kind, 'customer' => $key, 'center' => trim((string)$center), 'sale' => (int)round((float)$sale), 'cost' => (int)round((float)$cost)];
            }
        };
        [$trips, $all, $labor] = $this->settled($ym, $add, $gaps);
        $this->transport($from, $to, $trips, $all, $add);
        foreach (Db::all("SELECT customer_name, center, SUM(cost_amount) AS won FROM fault_cases WHERE occurred_on BETWEEN ? AND ? AND cost_amount > 0 GROUP BY customer_name, center", [$from, $to]) as $r) {
            $add('fault', $r['customer_name'], $r['center'], 0, $r['won']);
        }
        $this->payroll($ym, $add, $gaps);
        $this->outsource($ym, $add, $gaps);
        $this->temps($ym, $labor, $add, $gaps);
        foreach (Db::all("SELECT r.center, COALESCE(c.name, r.bill_name) AS customer, SUM(r.price + r.shipping) AS won FROM supply_requests r LEFT JOIN customers c ON c.id = r.customer_id
            WHERE r.bought_on BETWEEN ? AND ? AND r.status IN ('bought', 'arrived') AND r.price IS NOT NULL GROUP BY r.center, customer", [$from, $to]) as $r) {
            $add('supply', $r['customer'], $r['center'], 0, $r['won']);
        }
        if ($n = (int)Db::value("SELECT COUNT(*) FROM supply_requests WHERE bought_on BETWEEN ? AND ? AND status IN ('bought', 'arrived') AND price IS NULL", [$from, $to])) {
            $gaps[] = ['to' => 'supplies', 'text' => "금액을 안 적은 비품 구매 {$n}건"];
        }
        foreach (Db::all('SELECT customer_name, center, SUM(amount) AS won FROM expenses WHERE from_ym <= ? AND (to_ym IS NULL OR to_ym >= ?) GROUP BY customer_name, center', [$ym, $ym]) as $r) {
            $add('expense', $r['customer_name'], $r['center'], 0, $r['won']);
        }
        $this->fixed($ym, $add, $gaps);
        $this->outside($ym, $from, $to, $gaps);
        return [$entries, $names, $gaps];
    }

    /** 고정비 관리에서 확정한 것 (12-31). 센터를 적지 않은 줄은 회사 공통 */
    private function fixed(string $ym, callable $add, array &$gaps): void
    {
        try {
            foreach (Db::all('SELECT l.center, SUM(l.supply) AS won FROM fixed_cost_lines l JOIN fixed_cost_bills b ON b.id = l.bill_id WHERE b.ym = ? AND b.confirmed_at IS NOT NULL GROUP BY l.center', [$ym]) as $r) {
                $add('fixed', null, $r['center'], 0, $r['won']);
            }
            // 적었지만 확정 전인 곳 + 지난달에는 있었는데 이 달에 아직 안 적은 곳(거래중인 고정비 협력사만)
            $n = (int)Db::value('SELECT COUNT(*) FROM fixed_cost_bills WHERE ym = ? AND confirmed_at IS NULL', [$ym])
                + (int)Db::value("SELECT COUNT(*) FROM fixed_cost_bills b JOIN partners p ON p.id = b.partner_id WHERE b.ym = ? AND p.status = 'active' AND " . \App\Modules\Transport\PartnerController::FIXED . "
                    AND NOT EXISTS (SELECT 1 FROM fixed_cost_bills c WHERE c.partner_id = b.partner_id AND c.ym = ?)", [date('Y-m', strtotime("$ym-01 -1 month")), $ym]);
            if ($n) {
                $gaps[] = ['to' => 'fixed-costs', 'text' => "확정하지 않은 고정비 {$n}곳"];
            }
            $same = array_column(Db::all("SELECT DISTINCT e.item FROM expenses e JOIN fixed_cost_bills b ON b.ym = ? AND b.confirmed_at IS NOT NULL JOIN fixed_cost_lines l ON l.bill_id = b.id
                WHERE e.from_ym <= ? AND (e.to_ym IS NULL OR e.to_ym >= ?) AND l.category <> '기타' AND (LOCATE(l.category, e.item) > 0 OR LOCATE(l.category, e.category) > 0 OR LOCATE(b.partner_name, e.item) > 0)", [$ym, $ym, $ym]), 'item');
            if ($same) {
                $gaps[] = ['to' => 'expenses', 'text' => '고정비와 지출 관리에 같은 비용이 두 번 있는지 확인: ' . implode(', ', $same)];
            }
        } catch (\PDOException $e) {
            // 고정비(165) 표 전
        }
    }

    /** 아직 손익에 넣지 않는 두 가지. 설치 정산·보관비 정산과 이중 계산될 수 있어 넣는 방법을 정할 때까지 빠졌다고만 알림 (12-30 점검) */
    private function outside(string $ym, string $from, string $to, array &$gaps): void
    {
        try {
            if ($n = (int)Db::value('SELECT COUNT(*) FROM crew_settlements WHERE ym = ? AND supply <> 0', [$ym])) {
                $gaps[] = ['to' => 'crew', 'text' => "설치팀 정산 {$n}팀의 금액은 손익에 넣지 않았습니다"];
            }
            if ($n = (int)Db::value("SELECT COUNT(*) FROM inouts WHERE work_date BETWEEN ? AND ? AND status <> 'cancel' AND removed_at IS NULL AND unit_price > 0 AND bill_method <> 'none'", [$from, $to])) {
                $gaps[] = ['to' => 'inouts', 'text' => "입출고 청구 금액 {$n}건은 손익에 넣지 않았습니다"];
            }
        } catch (\PDOException $e) {
            // 입출고(142)·설치팀 정산(146) 표 전
        }
    }

    /**
     * 확정한 정산. 매출 = 우리 회사(정하지 않으면 계약사) 단계 금액, 매입 = 그 아래 첫 다른 업체 금액. 더 아래 단계는 우리 돈이 아님
     * @return array{0:array<string,true>,1:array<string,true>,2:array<string,true>} [정산에 든 배차 "번호|고객사", 배차번호 없이 운송비를 정산한 고객사, 도급비 매출이 있는 고객사]
     */
    private function settled(string $ym, callable $add, array &$gaps): array
    {
        $ours = array_flip(array_map([Settle::class, 'plain'], self::settings()['ours']));
        $sales = $buys = $trips = $all = $labor = $paid = [];
        $unknown = 0;
        foreach (DocumentController::rows($ym) as $r) {
            $calc = $r['calc'];
            if ($r['resolve_as'] === 'exclude') {
                continue;
            }
            $key = Settle::plain($r['customer_name']);
            if (Settle::base($r['section']) === 'transport') {
                isset($calc['trip']['no']) ? $trips[$calc['trip']['no'] . '|' . $key] = true : $all[$key] = true;
            }
            $levels = array_values($calc['levels'] ?? []);
            if (!$levels) { // 고객사 청구 금액을 모르는 줄
                $unknown++;
                $buys[] = $r;
                continue;
            }
            ['sale' => $i, 'buy' => $j] = self::sides(array_column($levels, 'name'), $ours);
            $one = function (int $n) use ($r, $levels): array {
                $l = $levels[$n];
                if (!isset($r['calc']['v']) && $n < count($levels) - 1) { // 예전 줄은 마지막 단계만 settled 로 읽으므로
                    unset($r['calc']['claim']);
                    $r['calc']['settled'] = $l['amount'];
                }
                $r['calc']['levels'] = [$l];
                return $r;
            };
            $sales[] = $one($i);
            if ($j !== null) {
                $buys[] = $one($j);
                $paid[$key][Settle::plain($levels[$j]['name'])] = true;
            }
        }
        foreach ([[$sales, 1], [$buys, 0]] as [$rows, $isSale]) {
            foreach (Documents::collect($rows)['docs'] as $d) {
                foreach (Documents::totals($d['rows'], [])['groups'] as $g) {
                    $add($g['key'], $d['customer'], null, $isSale ? $g['total'] : 0, $isSale ? 0 : $g['total']);
                    if ($isSale && $g['key'] === 'labor' && $g['total']) {
                        $labor[Settle::plain($d['customer'])] = true;
                    }
                }
            }
        }
        // 정산서에 직접 더한 항목 (추가 정산·귀책 공제 포함)
        $below = 0;
        $chains = [];
        foreach (Db::all('SELECT e.chain_id, e.customer_name, e.party_name, e.section, l.amount AS won FROM settlement_extras e LEFT JOIN settlement_doc_lines l ON l.id = e.line_id WHERE e.ym = ? AND e.chain_id IS NOT NULL ORDER BY e.chain_id, e.tier', [$ym]) as $e) {
            $chains[$e['chain_id']][] = $e;
        }
        foreach ($chains as $list) { // 하불 구조를 정한 건: 우리 회사가 받는 단계가 매출, 그 바로 아래 단계가 매입 (위의 정산 줄과 같음)
            ['sale' => $i, 'buy' => $j] = self::sides(array_column($list, 'party_name'), $ours);
            foreach ([[$i, true], [$j, false]] as [$n, $isSale]) {
                if ($n !== null && $list[$n]['won'] !== null) {
                    $add($list[$n]['section'], $list[$n]['customer_name'], null, $isSale ? $list[$n]['won'] : 0, $isSale ? 0 : $list[$n]['won']);
                    $labor += $isSale && $list[$n]['section'] === 'labor' ? [Settle::plain($list[$n]['customer_name']) => true] : [];
                }
            }
        }
        foreach (Db::all('SELECT customer_name, party_name, party_role, section, SUM(amount) AS won FROM settlement_doc_lines l WHERE ym = ? AND NOT EXISTS (SELECT 1 FROM settlement_extras e WHERE e.line_id = l.id AND e.chain_id IS NOT NULL) GROUP BY customer_name, party_name, party_role, section', [$ym]) as $l) {
            $key = Settle::plain($l['customer_name']);
            $party = Settle::plain($l['party_name']);
            if (isset($ours[$party]) || ($l['party_role'] === 'customer' && !$ours)) {
                $add($l['section'], $l['customer_name'], null, $l['won'], 0);
                $labor += $l['section'] === 'labor' ? [$key => true] : [];
            } elseif ($l['party_role'] === 'partner' && (empty($paid[$key]) || isset($paid[$key][$party]))) {
                $add($l['section'], $l['customer_name'], null, 0, $l['won']);
            } else {
                $below++;
            }
        }
        if ($n = (int)Db::value("SELECT COUNT(*) FROM partner_settlements WHERE ym = ? AND status <> 'confirmed'", [$ym])) {
            $gaps[] = ['to' => 'partner-settlements', 'text' => "확정하지 않은 정산 {$n}건"];
        }
        if ($unknown) {
            $gaps[] = ['to' => 'partner-settlements', 'text' => "고객사 청구 금액을 모르는 정산 줄 {$unknown}건 (매입만 들어감)"];
        }
        if ($below) {
            $gaps[] = ['to' => 'settlement-extras', 'text' => "우리와 직접 주고받지 않는 업체의 추가 항목 {$below}건은 뺐습니다"];
        }
        return [$trips, $all, $labor];
    }

    /** 계약 단계의 이름들에서 매출이 되는 단계(우리 회사, 없으면 맨 위)와 매입이 되는 단계(그 아래 첫 다른 업체) @return array{sale:int,buy:?int} */
    public static function sides(array $names, array $ours): array
    {
        $plain = array_map([Settle::class, 'plain'], array_values($names));
        $i = 0;
        foreach ($plain as $n => $p) {
            if (isset($ours[$p])) {
                $i = $n;
                break;
            }
        }
        $j = $i + 1;
        while (isset($plain[$j]) && (isset($ours[$plain[$j]]) || $plain[$j] === $plain[$i])) {
            $j++;
        }
        return ['sale' => $i, 'buy' => isset($plain[$j]) ? $j : null];
    }

    /** 배차: 확정한 정산에 이미 들어간 운행은 뺌. 당사 귀책 운송비는 늘 여기서 */
    private function transport(string $from, string $to, array $trips, array $all, callable $add): void
    {
        $prev = date('Y-m', strtotime("$from -1 month"));
        $next = date('Y-m', strtotime("$from +1 month"));
        foreach (Db::all("SELECT r.customer_name, r.calc FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id
            WHERE s.ym IN (?, ?) AND s.status = 'confirmed' AND r.section = 'transport' AND COALESCE(r.resolve_as, '') <> 'exclude' AND r.calc LIKE '%\"trip\"%'", [$prev, $next]) as $r) { // 월말 운행을 앞뒤 달에 정산한 것
            if ($no = json_decode((string)$r['calc'], true)['trip']['no'] ?? null) {
                $trips[$no . '|' . Settle::plain($r['customer_name'])] = true;
            }
        }
        $sale = ChargeCalculator::shareSql('d.extra_sale');
        $buy = ChargeCalculator::shareSql('d.purchase_amount + d.extra_purchase');
        $args = ["$from 00:00:00", "$to 23:59:59"];
        $sum = [];
        foreach (Db::all("SELECT d.dispatch_no, c.name, x.amount + $sale AS sale, $buy AS cost FROM dispatch_charges x JOIN dispatches d ON d.id = x.dispatch_id JOIN customers c ON c.id = x.customer_id
            WHERE d.load_at BETWEEN ? AND ? AND d.status <> 'cancelled' AND d.billing_type = 'customer'", $args) as $r) {
            $key = Settle::plain($r['name']);
            if (isset($trips[$r['dispatch_no'] . '|' . $key]) || isset($all[$key])) {
                continue;
            }
            $sum[$r['name']] = [($sum[$r['name']][0] ?? 0) + $r['sale'], ($sum[$r['name']][1] ?? 0) + $r['cost']];
        }
        foreach ($sum as $name => [$s, $b]) {
            $add('transport', (string)$name, null, $s, $b);
        }
        foreach (Db::all("SELECT c.name, SUM(d.purchase_amount + d.extra_purchase) AS cost FROM dispatches d JOIN customers c ON c.id = d.customer_id
            WHERE d.load_at BETWEEN ? AND ? AND d.status <> 'cancelled' AND d.billing_type = 'company_fault' GROUP BY c.id, c.name", $args) as $r) {
            $add('fault', $r['name'], null, 0, $r['cost']);
        }
    }

    /** 정산기간이 이 달에 끝나는, 확정한 급여(지급 합계 + 회사 부담금). 그 기간에 출근한 센터의 날수로 나눔 */
    private function payroll(string $ym, callable $add, array &$gaps): void
    {
        $slips = Db::all("SELECT s.user_id, s.period_from, s.period_to, s.result, u.*, z.name AS home FROM payroll_slips s JOIN users u ON u.id = s.user_id LEFT JOIN centers z ON z.id = u.center_id
            WHERE s.result IS NOT NULL AND s.period_to BETWEEN ? AND ?", ["$ym-01", "$ym-31"]);
        if ($slips) {
            $days = $this->days(min(array_column($slips, 'period_from')), max(array_column($slips, 'period_to')));
        }
        $sum = [];
        foreach ($slips as $s) {
            $r = json_decode($s['result'], true) ?: [];
            $won = (int)($r['gross'] ?? 0) + (int)($r['company_total'] ?? 0);
            $at = [];
            foreach ($days[PunchController::workerKey($s)] ?? [] as $day => $center) {
                if ($day >= $s['period_from'] && $day <= $s['period_to']) {
                    $at[$center] = ($at[$center] ?? 0) + 1;
                }
            }
            foreach (Calc::split($won, $at) ?: [(string)$s['home'] => $won] as $center => $part) {
                $sum[$center] = ($sum[$center] ?? 0) + $part;
            }
        }
        foreach ($sum as $center => $won) {
            $add('payroll', null, (string)$center, 0, $won);
        }
        $done = count(array_unique(array_column($slips, 'user_id')));
        $staff = (int)Db::value('SELECT COUNT(DISTINCT p.user_id) FROM payroll_profiles p JOIN users u ON u.id = p.user_id WHERE u.active = 1 AND p.effective_on <= ?', ["$ym-31"]);
        if ($done < $staff) {
            $gaps[] = ['to' => 'payroll', 'text' => $done ? "급여를 확정한 직원 {$done}명 (급여 설정이 있는 직원 {$staff}명)" : "이 달에 끝나는 급여를 아직 확정하지 않음 (직원 {$staff}명)"];
        }
    }

    private function outsource(string $ym, callable $add, array &$gaps): void
    {
        $days = null;
        $open = [];
        foreach (Db::all('SELECT f.name, f.active, b.result FROM outsource_firms f LEFT JOIN outsource_bills b ON b.firm_id = f.id AND b.ym = ?', [$ym]) as $f) {
            if ($f['result'] === null) {
                $open = array_merge($open, (int)$f['active'] ? [$f['name']] : []);
                continue;
            }
            $r = json_decode($f['result'], true) ?: [];
            $days ??= $this->days("$ym-01", date('Y-m-t', strtotime("$ym-01")));
            $w = [];
            foreach ($r['rows'] ?? [] as $x) {
                $at = array_count_values($days[$x['key']] ?? []) ?: ['' => 1];
                foreach ($at as $center => $n) {
                    $w[$center] = ($w[$center] ?? 0) + max(0, (float)($x['pay']['total'] ?? 0)) * $n / array_sum($at);
                }
            }
            $won = (int)($r['total']['supply'] ?? 0);
            foreach (Calc::split($won, $w) ?: ['' => $won] as $center => $part) {
                $add('outsource', null, (string)$center, 0, $part);
            }
        }
        if ($open) {
            $gaps[] = ['to' => 'outsource', 'text' => '확정하지 않은 도급비: ' . implode(', ', $open)];
        }
    }

    private function temps(string $ym, array $labor, callable $add, array &$gaps): void
    {
        $m = Db::one('SELECT result FROM labor_months WHERE ym = ?', [$ym]);
        if (($m['result'] ?? null) === null) {
            if (Db::value('SELECT 1 FROM labor_rules WHERE from_ym <= ? LIMIT 1', [$ym])) {
                $gaps[] = ['to' => 'labor', 'text' => '확정하지 않은 임시직 비용'];
            }
            return;
        }
        $twice = [];
        foreach (json_decode($m['result'], true)['centers'] ?? [] as $r) {
            $sell = (int)($r['sum']['sell'] ?? 0);
            if ($sell && $r['customer'] && isset($labor[Settle::plain($r['customer'])])) { // 정산서의 도급비로 이미 청구함
                $twice[$r['customer']] = true;
                $sell = 0;
            }
            $add('temp', $r['customer'] ?? null, $r['center'], $sell, $r['sum']['buy'] ?? 0);
        }
        if ($twice) {
            $gaps[] = ['to' => 'labor', 'text' => implode(', ', array_keys($twice)) . '의 임시직 매출은 정산서 도급비에 이미 있어 한 번만 넣었습니다'];
        }
    }

    /** @return array<string,array<string,string>> 근태 이름 키 → 날짜 → 센터 (그날 처음 찍은 곳) */
    private function days(string $from, string $to): array
    {
        $out = [];
        foreach (Db::all('SELECT worker_key, work_date, center FROM attendance_scans WHERE work_date BETWEEN ? AND ? AND removed_at IS NULL AND center IS NOT NULL ORDER BY scanned_at', [$from, $to]) as $s) {
            $out[$s['worker_key']][$s['work_date']] ??= $s['center'];
        }
        return $out;
    }

    // ───────── 설정 ─────────

    /** @return array{0:array,1:array} [고객사 키 → 센터 → [매출 %, 비용 %], 화면에 보일 줄] */
    private function links(array &$names): array
    {
        $map = $rows = [];
        foreach (Db::all('SELECT * FROM profit_links ORDER BY customer_name, center') as $l) {
            $k = Settle::plain($l['customer_name']);
            $names[$k] ??= $l['customer_name'];
            $num = fn($v) => $v === null ? null : (float)$v;
            $map[$k][$l['center']] = [$num($l['sale_pct']), $num($l['cost_pct'])];
            $rows[] = ['customer' => $l['customer_name'], 'center' => $l['center'], 'sale_pct' => $num($l['sale_pct']), 'cost_pct' => $num($l['cost_pct'])];
        }
        return [$map, $rows];
    }

    private static function settings(): array
    {
        $s = array_column(Db::all('SELECT name, value FROM profit_settings'), 'value', 'name');
        return ['ours' => json_decode($s['ours'] ?? '[]', true) ?: [], 'common' => ($s['common'] ?? '1') === '1'];
    }

    /** 계약에 나오는 계약사와 1~5차 이름 */
    private function levelNames(): array
    {
        $out = array_column(Db::all('SELECT DISTINCT contract_name AS n FROM contracts WHERE contract_name IS NOT NULL'), 'n');
        foreach (Db::all("SELECT DISTINCT r.calc FROM (SELECT calc FROM partner_settlement_rows WHERE calc LIKE '%levels%' ORDER BY id DESC LIMIT 500) r") as $r) {
            $out = array_merge($out, array_column(json_decode((string)$r['calc'], true)['levels'] ?? [], 'name'));
        }
        return SettlementController::names(array_values(array_filter(array_merge($out, self::settings()['ours']))));
    }

    /** 근태·비품·지출에서 쓰는 센터 이름 */
    public static function centers(): array
    {
        $out = array_column(Db::all("SELECT name AS n FROM attendance_sites WHERE active = 1 UNION SELECT name FROM supply_options WHERE kind = 'center' UNION SELECT DISTINCT center FROM expenses WHERE center IS NOT NULL UNION SELECT center FROM profit_links"), 'n');
        $out = array_values(array_unique($out));
        sort($out);
        return $out;
    }

    public static function ym(string $v): string
    {
        if (!preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $v)) {
            throw new HttpException(422, '달을 확인해 주세요.');
        }
        return $v;
    }

    public static function guard(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        try { // 업로드 뒤 setup.php(138) 전
            Db::value('SELECT 1 FROM expenses LIMIT 1');
        } catch (\PDOException $e) {
            throw $e->getCode() === '42S02' ? new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.') : $e;
        }
    }
}
