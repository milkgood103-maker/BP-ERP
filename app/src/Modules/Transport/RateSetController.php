<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Region;
use App\Core\Request;
use App\Modules\Core\CenterController;

/**
 * 수송 단가 (12-21 사용자 요청): 고객사 + 상차지·경유지·하차지 + 1차 협력사 + 수송협력사(여러 곳) + 톤수별 단가 한 묶음.
 * 저장은 단가표(transport_rates)에 톤수마다 매출 줄(고객사 단가)·매입 줄(1차 협력사 단가)로 나눠 넣고,
 * 수송협력사 단가는 매입 줄에 딸린 transport_rate_subs 에 넣음 (1차가 실제 운송사에 주는 금액, 우리 매입에는 안 더함).
 * 배차 단가 찾기는 RateService 가 센터 → 읍면동 → 시군구 → 시도 순, 정방향 → 역방향 순으로 고름.
 */
class RateSetController
{
    public function index(Request $req): array
    {
        $where = 's.active = 1';
        $p = [];
        // 외부 고객사 계정은 자기 회사 묶음만
        if ($scope = Auth::scope()) {
            if ($scope[0] !== 'customer') {
                return ['items' => []];
            }
            $where .= ' AND s.customer_id = ?';
            $p[] = $scope[1];
        }
        if ($cid = Input::int($_GET, 'customer_id')) {
            $where .= ' AND s.customer_id = ?';
            $p[] = $cid;
        }
        if ($q = trim((string)$req->query('q', ''))) {
            $where .= " AND CONCAT_WS(' ', s.origin, s.destination, s.waypoints, s.origin_sido, s.origin_sigungu, s.origin_dong, s.dest_sido, s.dest_sigungu, s.dest_dong, c.name, s.memo) LIKE ?";
            $p[] = "%$q%";
        }
        // 구간 조회 (12-22 사용자): 상차지·하차지 칸에 센터명이나 주소구분(예: 경기 용인 백암)을 적으면 낱말마다 모두 맞는 묶음. 역방향 포함 선택
        $sideSql = function (string $side, string $text, array &$p): string {
            $cols = $side === 'o' ? "CONCAT_WS(' ', s.origin, s.origin_sido, s.origin_sigungu, s.origin_dong)"
                : "CONCAT_WS(' ', s.destination, s.dest_sido, s.dest_sigungu, s.dest_dong)";
            $parts = [];
            foreach (preg_split('/\s+/u', $text, -1, PREG_SPLIT_NO_EMPTY) as $w) {
                $short = \App\Core\Region::sido($w) ?: $w; // 경기도 → 경기 등 시도 긴 이름
                $parts[] = "($cols LIKE ? OR $cols LIKE ?)";
                $esc = fn(string $v) => '%' . addcslashes($v, '%_\\') . '%'; // % _ 는 글자 그대로
                array_push($p, $esc($w), $esc($short));
            }
            return $parts ? '(' . implode(' AND ', $parts) . ')' : '1=1';
        };
        $from = trim((string)$req->query('from', ''));
        $to = trim((string)$req->query('to', ''));
        if ($from !== '' || $to !== '') {
            $fw = [];
            $pf = [];
            $fw[] = '(' . ($from !== '' ? $sideSql('o', $from, $pf) : '1=1') . ' AND ' . ($to !== '' ? $sideSql('d', $to, $pf) : '1=1') . ')';
            if ($req->query('both')) {
                $fw[] = '(' . ($from !== '' ? $sideSql('d', $from, $pf) : '1=1') . ' AND ' . ($to !== '' ? $sideSql('o', $to, $pf) : '1=1') . ')';
            }
            $where .= ' AND (' . implode(' OR ', $fw) . ')';
            array_push($p, ...$pf);
        }
        $sets = Db::all(
            "SELECT s.*, c.name AS customer_name, fc.name AS first_carrier_name, COALESCE(cp.short_name, cp.name) AS contract_name FROM rate_sets s
             LEFT JOIN partners cp ON cp.id = s.contract_partner_id
             LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN carriers fc ON fc.id = s.first_carrier_id
             WHERE $where ORDER BY c.name, s.origin, s.destination, s.id LIMIT 1000",
            $p
        );
        $canBuy = Auth::can('transport.amount.purchase');
        $names = array_column(Db::all('SELECT id, name FROM carriers'), 'name', 'id');
        foreach ($sets as &$s) {
            $s = $this->present($s, $names, $canBuy);
            $s['tons'] = $this->tonRows((int)$s['id'], $canBuy);
        }
        return ['items' => $sets];
    }

    /**
     * 같은 구간(상차지·경유지·하차지, 역방향 포함)에 이미 적힌 협력사 운임 (고객사 상관없이)
     * 협력사 운임은 고객사가 달라도 구간·톤수별로 같아야 하므로, 입력 때 채우고 다르면 알려 주는 데 씀
     */
    public function carrierPrices(Request $req): array
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        $in = $_GET;
        [, $oc, $os, $osg, $od] = $this->place($in, 'origin', 'origin_');
        [, $dc, $ds, $dsg, $dd] = $this->place($in, 'destination', 'dest_');
        $vias = array_values(array_filter(array_map('trim', explode('|', (string)($in['waypoints'] ?? ''))), 'strlen'));
        $key = self::routeKey(['origin_center_id' => $oc, 'origin_sido' => $os, 'origin_sigungu' => $osg, 'origin_dong' => $od,
            'dest_center_id' => $dc, 'dest_sido' => $ds, 'dest_sigungu' => $dsg, 'dest_dong' => $dd, 'waypoints' => $vias ? implode('|', $vias) : null]);
        $skip = array_map('intval', array_filter(explode(',', (string)($in['exclude'] ?? ''))));
        $out = [];
        foreach (self::carrierEntries() as $e) {
            if ($e['key'] === $key && !in_array($e['set_id'], $skip, true)) {
                unset($e['key']);
                $out[] = $e;
            }
        }
        return ['items' => $out];
    }

    /** 같은 구간·톤수·협력사인데 금액이 다른 것 (고객사별로 다르게 적힌 협력사 운임) */
    public function conflicts(Request $req): array
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        $groups = [];
        foreach (self::carrierEntries() as $e) {
            if ($e['kind'] !== 'haul') {
                continue; // 1차 협력사 단가는 고객사 단가 × 0.985 라 고객사마다 다를 수 있음
            }
            $groups[$e['key'] . '#' . $e['kind'] . '#' . $e['carrier_id'] . '#' . $e['vehicle_type']][] = $e;
        }
        $out = [];
        foreach ($groups as $g) {
            if (count(array_unique(array_column($g, 'amount'))) < 2) {
                continue;
            }
            usort($g, fn($a, $b) => $a['amount'] <=> $b['amount']);
            $out[] = ['kind' => $g[0]['kind'], 'carrier_name' => $g[0]['carrier_name'], 'vehicle_type' => $g[0]['vehicle_type'], 'route' => $g[0]['route'],
                'items' => array_map(fn($e) => ['set_id' => $e['set_id'], 'customer_name' => $e['customer_name'], 'amount' => $e['amount']], $g)];
        }
        return ['items' => $out];
    }

    /** 구간 열쇠: 센터면 센터 번호, 아니면 시도·시군구·읍면동. 역방향도 같은 열쇠 (양 끝을 정렬하고 경유지 순서도 뒤집음) */
    private static function routeKey(array $s): string
    {
        $end = fn($p) => $s[$p . '_center_id'] ? 'c' . (int)$s[$p . '_center_id'] : 'r' . implode('/', [$s[$p . '_sido'] ?? '', $s[$p . '_sigungu'] ?? '', $s[$p . '_dong'] ?? '']);
        $a = $end('origin');
        $b = $end('dest');
        $w = array_values(array_filter(explode('|', (string)($s['waypoints'] ?? '')), 'strlen'));
        if (strcmp($a, $b) > 0) {
            [$a, $b] = [$b, $a];
            $w = array_reverse($w);
        }
        return $a . '>' . implode('|', $w) . '>' . $b;
    }

    /** 모든 묶음의 1차 협력사(first)·수송협력사(haul) 운임 */
    private static function carrierEntries(): array
    {
        $sets = Db::all("SELECT s.*, c.name AS customer_name FROM rate_sets s LEFT JOIN customers c ON c.id = s.customer_id
                         WHERE s.active = 1 AND (s.valid_to IS NULL OR s.valid_to >= CURDATE())");
        if (!$sets) {
            return [];
        }
        // 같은 고객사·구간을 새 적용 시작일로 다시 넣었으면 가장 최근 것만 비교
        $latest = [];
        foreach ($sets as $s) {
            $k = ($s['customer_id'] ?? 0) . '@' . self::routeKey($s);
            if (!isset($latest[$k]) || [$s['valid_from'], $s['id']] > [$latest[$k]['valid_from'], $latest[$k]['id']]) {
                $latest[$k] = $s;
            }
        }
        $sets = array_values($latest);
        $byId = array_column($sets, null, 'id');
        $names = array_column(Db::all('SELECT id, name FROM carriers'), 'name', 'id');
        $out = [];
        $rows = Db::all("SELECT id, set_id, carrier_id, vehicle_type, amount FROM transport_rates
                         WHERE rate_type = 'purchase' AND active = 1 AND set_id IN (" . implode(',', array_map('intval', array_keys($byId))) . ')');
        $subs = [];
        if ($rows) {
            foreach (Db::all('SELECT rate_id, carrier_id, amount FROM transport_rate_subs WHERE rate_id IN (' . implode(',', array_map(fn($r) => (int)$r['id'], $rows)) . ')') as $x) {
                $subs[(int)$x['rate_id']][] = $x;
            }
        }
        foreach ($rows as $r) {
            $s = $byId[$r['set_id']];
            $base = ['key' => self::routeKey($s), 'set_id' => (int)$s['id'], 'customer_name' => $s['customer_name'] ?? '공통',
                'origin' => (string)$s['origin'], 'origin_center_id' => (int)$s['origin_center_id'], 'destination' => (string)$s['destination'], 'dest_center_id' => (int)$s['dest_center_id'],
                'has_via' => (string)$s['waypoints'] !== '', 'customer_id' => (int)$s['customer_id'],
                'vehicle_type' => (string)$r['vehicle_type'], 'route' => trim($s['origin'] . ' → ' . ($s['waypoints'] ? str_replace('|', ' → ', $s['waypoints']) . ' → ' : '') . $s['destination'])];
            $out[] = $base + ['kind' => 'first', 'carrier_id' => (int)$r['carrier_id'], 'carrier_name' => $names[$r['carrier_id']] ?? '', 'amount' => (int)$r['amount']];
            foreach ($subs[(int)$r['id']] ?? [] as $x) {
                $out[] = $base + ['kind' => 'haul', 'carrier_id' => (int)$x['carrier_id'], 'carrier_name' => $names[$x['carrier_id']] ?? '', 'amount' => (int)$x['amount']];
            }
        }
        return $out;
    }

    /**
     * 계약 운송비의 하차지·톤수마다 수송 단가에 적힌 수송협력사 운임 (12-24 사용자: 2~4차 단가를 가져오기)
     * 계약 줄에는 상차지가 없어 상차지별로 돌려주고 화면에서 고름. 역방향 포함, 경유지가 있는 단가는 뺌.
     * 같은 상차지·협력사에 단가가 여럿이면 이 고객사 → 공통 → 다른 고객사 순. 그래도 금액이 갈리면 amount = null
     * @param array $rows [{dest, ton}] @return array 줄마다 [{origin, carrier, amount}]
     */
    public static function haulPrices(string $customer, array $rows): array
    {
        $flat = fn($v) => mb_strtolower((string)preg_replace('/\s+/u', '', (string)$v));
        $mine = array_map('intval', array_column(Db::all("SELECT customer_id FROM partners WHERE customer_id IS NOT NULL AND COALESCE(NULLIF(short_name, ''), name) = ?", [$customer]), 'customer_id'));
        $entries = array_filter(self::carrierEntries(), fn($e) => $e['kind'] === 'haul' && !$e['has_via']);
        $centers = $out = [];
        foreach ($rows as $row) {
            $dest = trim((string)($row['dest'] ?? ''));
            $ton = $flat($row['ton'] ?? '');
            $found = [];
            if ($dest !== '' && $ton !== '') {
                $centers[$dest] ??= CenterController::idByName($dest) ?? 0;
                foreach ($entries as $e) {
                    if ($flat($e['vehicle_type']) !== $ton) {
                        continue;
                    }
                    $is = fn($end, $name) => ($centers[$dest] && $e[$end] === $centers[$dest]) || $flat($e[$name]) === $flat($dest);
                    $from = $is('dest_center_id', 'destination') ? $e['origin'] : ($is('origin_center_id', 'origin') ? $e['destination'] : null);
                    if ($from === null || $from === '') {
                        continue;
                    }
                    $rank = in_array($e['customer_id'], $mine, true) ? 0 : ($e['customer_id'] ? 2 : 1);
                    $found[$from . "\0" . $e['carrier_name']][$rank][] = $e['amount'];
                }
            }
            $list = [];
            foreach ($found as $k => $ranks) {
                [$from, $carrier] = explode("\0", (string)$k);
                $amounts = array_unique($ranks[min(array_keys($ranks))]);
                $list[] = ['origin' => $from, 'carrier' => $carrier, 'amount' => count($amounts) === 1 ? reset($amounts) : null];
            }
            $out[] = $list;
        }
        return $out;
    }

    public function show(Request $req): array
    {
        $s = Db::one('SELECT s.*, c.name AS customer_name, (SELECT COALESCE(cp.short_name, cp.name) FROM partners cp WHERE cp.id = s.contract_partner_id) AS contract_name FROM rate_sets s LEFT JOIN customers c ON c.id = s.customer_id WHERE s.id = ?', [$req->id()])
            ?? throw new HttpException(404, '단가가 없습니다.');
        if (($scope = Auth::scope()) && ($scope[0] !== 'customer' || (int)$s['customer_id'] !== (int)$scope[1])) {
            throw new HttpException(404, '단가가 없습니다.');
        }
        $canBuy = Auth::can('transport.amount.purchase');
        $out = $this->present($s, array_column(Db::all('SELECT id, name FROM carriers'), 'name', 'id'), $canBuy);
        $out['tons'] = $this->tonRows((int)$s['id'], $canBuy);
        $out['group_origins'] = $s['group_id']
            ? array_column(Db::all('SELECT origin FROM rate_sets WHERE group_id = ? AND id <> ? AND active = 1 ORDER BY id', [$s['group_id'], $s['id']]), 'origin')
            : [];
        return $out;
    }

    public function store(Request $req): array
    {
        $in = $req->input();
        [$set, $tons] = $this->validate($in, null);
        $all = [[$set, $tons]];
        // 상차지 여러 곳: 같은 하차지·단가로 상차지마다 묶음 하나씩
        $seen = [mb_strtolower((string)$set['origin'])];
        foreach (array_slice(is_array($in['extra_origins'] ?? null) ? $in['extra_origins'] : [], 0, 19) as $o) {
            $name = trim((string)($o['origin'] ?? ''));
            if ($name === '' || in_array(mb_strtolower($name), $seen, true)) {
                continue;
            }
            $seen[] = mb_strtolower($name);
            $x = ['origin' => $name, 'origin_sido' => $o['origin_sido'] ?? '', 'origin_sigungu' => $o['origin_sigungu'] ?? '', 'origin_dong' => $o['origin_dong'] ?? ''] + $in;
            try {
                $all[] = $this->validate($x, null);
            } catch (HttpException $e) {
                throw HttpException::validation(['extra_origins' => "상차지 '{$name}': " . ($e->fields['origin'] ?? reset($e->fields) ?: $e->getMessage())]);
            }
        }
        $ids = Db::transaction(function () use ($all) {
            $ids = [];
            foreach ($all as [$set, $tons]) {
                $id = Db::insert('rate_sets', $set + ['created_by' => Auth::id()]);
                $this->writeRates($id, $set, $tons, true);
                $ids[] = $id;
            }
            if (count($ids) > 1) {
                Db::query('UPDATE rate_sets SET group_id = ? WHERE id IN (' . implode(',', array_map('intval', $ids)) . ')', [$ids[0]]);
            }
            return $ids;
        });
        foreach ($all as $i => [$set, $tons]) {
            Audit::log('transport', 'rate_set', $ids[$i], 'create', $set + ['tons' => $tons]);
        }
        return ['id' => $ids[0], 'ids' => $ids];
    }

    public function update(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM rate_sets WHERE id = ?', [$id]) ?? throw new HttpException(404, '단가가 없습니다.');
        $in = $req->input();
        // 고객사 단가는 매출 권한이 있어야 볼 수 있으므로, 못 보는 금액을 덮어쓰지 않게 고치기도 매출 권한 필요
        if (!Auth::can('transport.amount.sale')) {
            throw new HttpException(403, '매출 권한이 있어야 수송 단가를 고칠 수 있습니다.');
        }
        $canBuy = Auth::can('transport.amount.purchase');
        // 상차지 여러 곳을 한 번에 넣은 묶음: 금액·하차지·협력사 등은 묶인 상차지에도 함께 (상차지는 각자 그대로)
        $members = [[$before, $in]];
        if ($before['group_id']) {
            foreach (Db::all('SELECT * FROM rate_sets WHERE group_id = ? AND id <> ? AND active = 1', [$before['group_id'], $id]) as $sib) {
                $members[] = [$sib, ['origin' => $sib['origin'], 'origin_sido' => $sib['origin_sido'], 'origin_sigungu' => $sib['origin_sigungu'], 'origin_dong' => $sib['origin_dong']] + $in];
            }
        }
        $todo = [];
        foreach ($members as $i => [$b, $x]) {
            try {
                [$set, $tons] = $this->validate($x, $b);
            } catch (HttpException $e) {
                if ($i === 0) {
                    throw $e;
                }
                throw HttpException::validation(['tons' => "함께 묶인 상차지 '{$b['origin']}': " . (reset($e->fields) ?: $e->getMessage())]);
            }
            // 매입 권한이 없으면 협력사·매입 단가는 저장돼 있던 그대로
            if (!$canBuy) {
                $set['first_carrier_id'] = $b['first_carrier_id'];
                $set['haul_carrier_ids'] = $b['haul_carrier_ids'];
            }
            $todo[] = [(int)$b['id'], $b, $set, $tons];
        }
        Db::transaction(function () use ($todo, $canBuy) {
            foreach ($todo as [$sid, , $set, $tons]) {
                Db::update('rate_sets', $set + ['updated_at' => date('Y-m-d H:i:s')], $sid);
                $this->clearRates($sid, $canBuy);
                $this->writeRates($sid, $set, $tons, $canBuy);
                if (!$canBuy || !self::canTarget()) {
                    // 남겨 둔 매입·목표단가 줄도 고객사·구간·기간은 새 값으로 (새로 쓴 줄은 이미 같은 값)
                    Db::query(
                        "UPDATE transport_rates SET customer_id = ?, origin_center_id = ?, dest_center_id = ?, origin_sido = ?, origin_sigungu = ?, origin_dong = ?,
                           dest_sido = ?, dest_sigungu = ?, dest_dong = ?, waypoints = ?, valid_from = ?, valid_to = ?, updated_at = NOW()
                         WHERE set_id = ? AND rate_type IN ('purchase', 'target') AND active = 1",
                        [$set['customer_id'], $set['origin_center_id'], $set['dest_center_id'], $set['origin_sido'], $set['origin_sigungu'], $set['origin_dong'],
                            $set['dest_sido'], $set['dest_sigungu'], $set['dest_dong'], $set['waypoints'], $set['valid_from'], $set['valid_to'], $sid]
                    );
                }
            }
        });
        foreach ($todo as [$sid, $b, $set, $tons]) {
            Audit::log('transport', 'rate_set', $sid, 'update', Audit::diff($b, $set) + ['tons' => $tons]);
        }
        return ['ok' => true, 'count' => count($todo)];
    }

    public function destroy(Request $req): array
    {
        $id = $req->id();
        Db::one('SELECT id FROM rate_sets WHERE id = ?', [$id]) ?? throw new HttpException(404, '단가가 없습니다.');
        if (!Auth::can('transport.amount.purchase')) {
            throw new HttpException(403, '매입 단가가 함께 지워지므로 매입 권한이 있어야 삭제할 수 있습니다.');
        }
        Db::transaction(function () use ($id) {
            $this->clearRates($id, true);
            Db::query('UPDATE transport_rates SET active = 0, updated_at = NOW() WHERE set_id = ? AND active = 1', [$id]); // 남은 줄(목표단가 등)도 사용 중지
            Db::query('UPDATE rate_sets SET active = 0, updated_at = NOW() WHERE id = ?', [$id]);
        });
        Audit::log('transport', 'rate_set', $id, 'delete', null);
        return ['ok' => true];
    }

    // ───────────────────────── 내부 도우미 ─────────────────────────

    private function present(array $s, array $names, bool $canBuy): array
    {
        $s['waypoints'] = $s['waypoints'] !== null && $s['waypoints'] !== '' ? explode('|', $s['waypoints']) : [];
        $ids = array_values(array_filter(array_map('intval', explode(',', (string)$s['haul_carrier_ids']))));
        $s['haul_carriers'] = $canBuy ? array_map(fn($i) => ['id' => $i, 'name' => $names[$i] ?? '(삭제된 협력사)'], $ids) : [];
        if (!$canBuy) {
            $s['first_carrier_id'] = null;
            $s['first_carrier_name'] = null;
        } else {
            $s['first_carrier_name'] ??= $s['first_carrier_id'] ? ($names[(int)$s['first_carrier_id']] ?? null) : null;
        }
        unset($s['haul_carrier_ids']);
        if (!Auth::isInternal()) {
            unset($s['contract_partner_id'], $s['contract_name']);
            $s['customer_name'] = PartnerController::official('customer', $s['customer_id'], $s['customer_name']); // 약칭은 내부에서만
        }
        return $s;
    }

    /** 톤수별 [vehicle_type, sale, first, subs{carrier_id: amount}] */
    /** 목표단가(다른 고객사 문의 때 안내할 금액): 내부 직원·매출 권한만 */
    public static function canTarget(): bool
    {
        return Auth::isInternal() && Auth::can('transport.amount.sale');
    }

    private function tonRows(int $setId, bool $canBuy): array
    {
        $out = [];
        foreach (Db::all("SELECT id, rate_type, vehicle_type, amount FROM transport_rates WHERE set_id = ? AND active = 1", [$setId]) as $r) {
            $t = (string)$r['vehicle_type'];
            $out[$t] ??= ['vehicle_type' => $t, 'sale' => null, 'first' => null, 'subs' => (object)[]] + (self::canTarget() ? ['target' => null] : []);
            if ($r['rate_type'] === 'target') {
                if (self::canTarget()) {
                    $out[$t]['target'] = (int)$r['amount'];
                }
            } elseif ($r['rate_type'] === 'sale') {
                $out[$t]['sale'] = (int)$r['amount'];
            } elseif ($canBuy) {
                $out[$t]['first'] = (int)$r['amount'];
                $subs = [];
                foreach (Db::all('SELECT carrier_id, amount FROM transport_rate_subs WHERE rate_id = ?', [$r['id']]) as $x) {
                    $subs[(string)$x['carrier_id']] = (int)$x['amount'];
                }
                $out[$t]['subs'] = (object)$subs;
            }
        }
        return array_values($out);
    }

    /** 묶음의 단가 줄 지우기. 배차에 쓰인 줄은 기록을 위해 사용 중지만 (purchase = false 면 매출 줄만) */
    private function clearRates(int $setId, bool $purchase): void
    {
        $types = "('sale'" . ($purchase ? ",'purchase'" : '') . (self::canTarget() ? ",'target'" : '') . ')';
        foreach (Db::all("SELECT id FROM transport_rates WHERE set_id = ? AND active = 1 AND rate_type IN $types", [$setId]) as $r) {
            $rid = (int)$r['id'];
            if (Db::value('SELECT id FROM dispatches WHERE sale_rate_id = ? OR purchase_rate_id = ? LIMIT 1', [$rid, $rid])) {
                Db::query('UPDATE transport_rates SET active = 0, updated_at = NOW() WHERE id = ?', [$rid]);
            } else {
                Db::query('DELETE FROM transport_rate_subs WHERE rate_id = ?', [$rid]);
                Db::query('DELETE FROM transport_rates WHERE id = ?', [$rid]);
            }
        }
    }

    private function writeRates(int $setId, array $set, array $tons, bool $purchase): void
    {
        $base = [
            'set_id' => $setId, 'origin_center_id' => $set['origin_center_id'], 'dest_center_id' => $set['dest_center_id'],
            'origin_sido' => $set['origin_sido'], 'origin_sigungu' => $set['origin_sigungu'], 'origin_dong' => $set['origin_dong'],
            'dest_sido' => $set['dest_sido'], 'dest_sigungu' => $set['dest_sigungu'], 'dest_dong' => $set['dest_dong'],
            'waypoints' => $set['waypoints'], 'valid_from' => $set['valid_from'], 'valid_to' => $set['valid_to'],
            'memo' => $set['memo'], 'active' => 1, 'created_by' => Auth::id(),
        ];
        foreach ($tons as $t) {
            if (self::canTarget() && ($t['target'] ?? null) !== null) {
                Db::insert('transport_rates', $base + ['rate_type' => 'target', 'customer_id' => $set['customer_id'], 'carrier_id' => null, 'vehicle_type' => $t['vehicle_type'], 'amount' => $t['target']]);
            }
            if ($t['sale'] !== null) {
                Db::insert('transport_rates', $base + ['rate_type' => 'sale', 'customer_id' => $set['customer_id'], 'carrier_id' => null, 'vehicle_type' => $t['vehicle_type'], 'amount' => $t['sale']]);
            }
            if ($purchase && $t['first'] !== null && $set['first_carrier_id']) {
                $rid = Db::insert('transport_rates', $base + ['rate_type' => 'purchase', 'customer_id' => $set['customer_id'], 'carrier_id' => $set['first_carrier_id'], 'vehicle_type' => $t['vehicle_type'], 'amount' => $t['first']]);
                foreach ($t['subs'] as $cid => $amt) {
                    Db::insert('transport_rate_subs', ['rate_id' => $rid, 'carrier_id' => (int)$cid, 'amount' => $amt]);
                }
            }
        }
    }

    /** 상차지·하차지: 등록 센터면 센터 번호와 센터의 주소구분, 아니면 화면이 보낸 주소구분 */
    private function place(array $in, string $nameKey, string $p): array
    {
        $name = Input::str($in, $nameKey, 150);
        $cid = $name ? CenterController::idByName($name) : null;
        $sido = Region::sido(Input::str($in, $p . 'sido', 20), Input::str($in, $p . 'sigungu', 40));
        $sigungu = Input::str($in, $p . 'sigungu', 40);
        $dong = Input::str($in, $p . 'dong', 40);
        if ($cid && !$sido) {
            $c = Db::one('SELECT sido, sigungu, dong, address FROM centers WHERE id = ?', [$cid]);
            [$sido, $sigungu, $dong] = $c['sido'] ? [$c['sido'], $c['sigungu'], $c['dong']] : Region::parse((string)$c['address']);
        }
        if (!$sido && $name) {
            [$sido, $sigungu, $dong] = Region::parse($name);
        }
        return [$name, $cid, $sido, $sigungu, $dong];
    }

    private function validate(array $in, ?array $before): array
    {
        $errors = [];
        [$on, $oc, $os, $osg, $od] = $this->place($in, 'origin', 'origin_');
        [$dn, $dc, $ds, $dsg, $dd] = $this->place($in, 'destination', 'dest_');
        $vias = array_values(array_filter(array_map(fn($w) => trim((string)$w), is_array($in['waypoints'] ?? null) ? $in['waypoints'] : []), 'strlen'));
        $first = Input::int($in, 'first_carrier_id');
        $hauls = array_values(array_unique(array_filter(array_map('intval', is_array($in['haul_carrier_ids'] ?? null) ? $in['haul_carrier_ids'] : []))));
        $hauls = array_values(array_filter($hauls, fn($h) => $h !== $first)); // 1차와 같은 업체는 뺌
        $set = [
            'customer_id' => Input::int($in, 'customer_id'),
            'contract_partner_id' => Input::int($in, 'contract_partner_id'), // 계약사 (고객사 단가 = 계약사 단가)
            'origin' => $on, 'origin_center_id' => $oc, 'origin_sido' => $os, 'origin_sigungu' => $osg, 'origin_dong' => $od,
            'destination' => $dn, 'dest_center_id' => $dc, 'dest_sido' => $ds, 'dest_sigungu' => $dsg, 'dest_dong' => $dd,
            'waypoints' => $vias ? mb_substr(implode('|', array_slice($vias, 0, 5)), 0, 500) : null,
            'first_carrier_id' => $first,
            'haul_carrier_ids' => $hauls ? implode(',', array_slice($hauls, 0, 10)) : null,
            'valid_from' => Input::str($in, 'valid_from', 10) ?? date('Y-m-d'),
            'valid_to' => Input::str($in, 'valid_to', 10),
            'memo' => Input::str($in, 'memo', 255),
            'active' => 1,
        ];
        if ($set['contract_partner_id'] && !Db::value('SELECT id FROM partners WHERE id = ?', [$set['contract_partner_id']])) {
            $errors['contract_partner_id'] = '계약사를 다시 고르세요.';
        }
        // 고객사를 비우면 모든 고객사 공통 단가
        if ($set['customer_id'] && !Db::value('SELECT id FROM customers WHERE id = ?', [$set['customer_id']])) {
            $errors['customer_id'] = '고객사를 다시 고르세요.';
        }
        if (!$on) {
            $errors['origin'] = '상차지를 넣으세요.';
        } elseif (!$os) {
            $errors['origin'] = '상차지 주소구분을 알 수 없습니다. 센터를 고르거나 [주소 검색]으로 넣어 주세요.';
        }
        if (!$dn) {
            $errors['destination'] = '하차지를 넣으세요.';
        } elseif (!$ds) {
            $errors['destination'] = '하차지 주소구분을 알 수 없습니다. 센터를 고르거나 [주소 검색]으로 넣어 주세요.';
        }
        foreach (['valid_from', 'valid_to'] as $k) {
            if ($set[$k] && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $set[$k])) {
                $errors[$k] = '날짜를 확인하세요.';
            }
        }
        // 톤수별 단가: {vehicle_type, sale, first, subs{carrier_id: amount}}
        $amt = function ($v) {
            $v = preg_replace('/[^\d]/', '', (string)$v);
            return $v === '' ? null : (int)$v;
        };
        $tons = [];
        foreach (is_array($in['tons'] ?? null) ? $in['tons'] : [] as $t) {
            $vt = trim((string)($t['vehicle_type'] ?? ''));
            if ($vt === '') {
                continue;
            }
            $subs = [];
            foreach ((array)($t['subs'] ?? []) as $cid => $v) {
                if (in_array((int)$cid, $hauls, true) && ($a = $amt($v)) !== null) {
                    $subs[(int)$cid] = $a;
                }
            }
            $row = ['vehicle_type' => mb_substr($vt, 0, 30), 'sale' => $amt($t['sale'] ?? null), 'first' => $amt($t['first'] ?? null), 'subs' => $subs,
                'target' => self::canTarget() ? $amt($t['target'] ?? null) : null];
            if ($row['sale'] === null && $row['first'] === null && $row['target'] === null && !$subs) {
                continue;
            }
            if ($subs && $row['first'] === null) {
                $errors['tons'] = "{$vt}: 수송협력사 단가는 1차 협력사 단가와 함께 넣어 주세요.";
            }
            $tons[] = $row;
        }
        if (Auth::can('transport.amount.purchase') && array_filter($tons, fn($t) => $t['first'] !== null) && !$first) {
            $errors['first_carrier_id'] = '1차 협력사 단가를 넣었으면 1차 협력사를 고르세요.';
        }
        if (!$tons && !$before) {
            $errors['tons'] = '톤수별 단가를 한 칸 이상 넣으세요.';
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
        return [$set, $tons];
    }
}
