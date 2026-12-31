<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;

/**
 * 수송 단가 노선 (12-31 사용자: "노선은 1개만 나오게 하고 그 안에서 고객사와 1차 협력사의 단가를 추가", "수송사의 단가는 바뀌지 않아").
 * 노선(rate_routes) = 상차지·경유지·하차지가 센터까지 같은 것 하나. 수송협력사 단가와 목표단가는 노선에 공통(rate_route_prices, 181),
 * 고객사·1차 협력사 단가는 그 안의 줄(rate_sets). 저장하면 줄마다 transport_rates·transport_rate_subs 를 써 주므로 배차 단가 찾기(RateService)는 전과 같음.
 * 적용이 끝난 줄과 새 적용일로 바뀐 이전 줄은 그때의 수송협력사 단가를 그대로 둠
 */
class RateRouteController
{
    private const PLACE = ['origin', 'origin_center_id', 'origin_sido', 'origin_sigungu', 'origin_dong', 'destination', 'dest_center_id', 'dest_sido', 'dest_sigungu', 'dest_dong', 'waypoints'];
    private const LINE = ['customer_id', 'contract_partner_id', 'first_carrier_id', 'valid_from', 'valid_to', 'memo'];

    public function index(Request $req): array
    {
        [$where, $p] = RateSetController::filter($req) ?? [null, []];
        if ($where === null) {
            return ['items' => []];
        }
        // 외부 고객사 계정은 자기 줄만, 내부는 조건에 맞는 노선의 모든 줄
        $sets = Db::all("SELECT s.id, s.route_id FROM rate_sets s LEFT JOIN customers c ON c.id = s.customer_id WHERE $where AND s.route_id IS NOT NULL", $p);
        if (!$sets) {
            return ['items' => []];
        }
        return ['items' => $this->read(array_values(array_unique(array_map('intval', array_column($sets, 'route_id')))), Auth::scope() ? array_map('intval', array_column($sets, 'id')) : null)];
    }

    public function show(Request $req): array
    {
        $only = null;
        if ($scope = Auth::scope()) {
            $only = $scope[0] === 'customer' ? array_map('intval', array_column(Db::all('SELECT id FROM rate_sets WHERE route_id = ? AND customer_id = ? AND active = 1', [$req->id(), $scope[1]]), 'id')) : [];
        }
        $r = $only === [] ? null : ($this->read([$req->id()], $only)[0] ?? null);
        if (!$r) {
            throw new HttpException(404, '노선이 없습니다.');
        }
        $r['group_origins'] = $r['group_id'] && Auth::isInternal()
            ? array_column(Db::all('SELECT origin FROM rate_routes WHERE group_id = ? AND id <> ? AND active = 1 ORDER BY id', [$r['group_id'], $r['id']]), 'origin') : [];
        return $r;
    }

    /** 적고 있는 구간의 노선이 이미 있는지 (정방향·역방향) */
    public function find(Request $req): array
    {
        $this->guard();
        $in = $_GET;
        $in['waypoints'] = array_filter(explode('|', (string)($in['waypoints'] ?? '')), 'strlen');
        try {
            [$set] = RateSetController::validate($in);
        } catch (HttpException $e) {
            return ['same' => null, 'reverse' => null]; // 아직 덜 적음
        }
        $skip = (int)($_GET['exclude'] ?? 0);
        return ['same' => $this->idByKey(self::key($set), $skip), 'reverse' => $this->idByKey(self::key(self::flip($set)), $skip)];
    }

    public function store(Request $req): array
    {
        $this->guard();
        $in = $req->input();
        $todo = [];
        $origins = [['origin' => $in['origin'] ?? '', 'origin_sido' => $in['origin_sido'] ?? '', 'origin_sigungu' => $in['origin_sigungu'] ?? '', 'origin_dong' => $in['origin_dong'] ?? '']];
        foreach (array_slice(is_array($in['extra_origins'] ?? null) ? $in['extra_origins'] : [], 0, 19) as $o) {
            if (is_array($o) && trim((string)($o['origin'] ?? '')) !== '') {
                $origins[] = ['origin' => trim((string)$o['origin']), 'origin_sido' => $o['origin_sido'] ?? '', 'origin_sigungu' => $o['origin_sigungu'] ?? '', 'origin_dong' => $o['origin_dong'] ?? ''];
            }
        }
        foreach ($origins as $i => $o) {
            try {
                $x = $this->parse($o + $in);
                $key = self::key($x['base']);
                if (isset($todo[$key])) {
                    continue; // 같은 상차지를 두 번 적음
                }
                if ($this->idByKey($key)) {
                    throw HttpException::validation(['destination' => '이미 등록된 노선입니다. 그 노선을 열어 고객사 단가를 추가해 주세요.']);
                }
                $todo[$key] = $x;
            } catch (HttpException $e) {
                throw $i ? HttpException::validation(['extra_origins' => "상차지 '{$o['origin']}': " . (reset($e->fields) ?: $e->getMessage())]) : $e;
            }
        }
        $first = reset($todo);
        if (!$first['cells'] && !array_filter($first['lines'], fn($l) => $l['tons'])) {
            throw HttpException::validation(['tons' => '톤수별 단가를 한 칸 이상 넣으세요.']);
        }
        $ids = Db::transaction(function () use ($todo) {
            $ids = [];
            $lineIds = [];
            foreach ($todo as $x) {
                [$ids[], $lineIds[]] = $this->write(null, $x['base'], $x['hauls'], $x['cells'], $x['lines'], []);
            }
            if (count($ids) > 1) {
                Db::query('UPDATE rate_routes SET group_id = ? WHERE id IN (' . implode(',', $ids) . ')', [$ids[0]]);
                foreach (array_keys($lineIds[0]) as $i) {
                    $col = array_column($lineIds, $i);
                    Db::query('UPDATE rate_sets SET group_id = ? WHERE id IN (' . implode(',', $col) . ')', [$col[0]]);
                }
            }
            return $ids;
        });
        foreach (array_values($todo) as $i => $x) {
            Audit::log('transport', 'rate_route', $ids[$i], 'create', $x);
        }
        return ['id' => $ids[0], 'ids' => $ids];
    }

    public function update(Request $req): array
    {
        $this->guard();
        $id = $req->id();
        $in = $req->input();
        $x = $this->parse($in);
        $removed = array_map('intval', is_array($in['removed'] ?? null) ? $in['removed'] : []);
        if ($removed && !Auth::can('transport.amount.purchase')) {
            throw new HttpException(403, '매입 단가가 함께 지워지므로 매입 권한이 있어야 삭제할 수 있습니다.');
        }
        $count = Db::transaction(function () use ($id, $in, $x, $removed) {
            $route = $this->lock($id);
            if ((int)($in['version'] ?? 0) !== (int)$route['version']) {
                throw new HttpException(409, '그 사이 다른 직원이 이 노선을 고쳤습니다. 닫고 다시 열어 주세요.');
            }
            if ($this->idByKey(self::key($x['base']), $id)) {
                throw HttpException::validation(['destination' => '이미 등록된 노선입니다. 그 노선을 열어 고객사 단가를 추가해 주세요.']);
            }
            $mine = array_column($this->sets($id), null, 'id');
            foreach ($x['lines'] as $l) {
                if ($l['id'] && !isset($mine[$l['id']])) {
                    throw new HttpException(409, '그 사이 지워진 고객사 단가가 있습니다. 닫고 다시 열어 주세요.');
                }
            }
            $old = $this->cells($id);
            [, $lineIds] = $this->write($route, $x['base'], $x['hauls'], $x['cells'], $x['lines'], $removed);
            if (!$route['group_id']) {
                return 1;
            }
            // 상차지 여러 곳을 한 번에 넣은 노선: 상차지만 각자 두고 함께 고침. 그 노선에서 따로 고친 공통 금액은 그대로
            $sibs = Db::all('SELECT * FROM rate_routes WHERE group_id = ? AND id <> ? AND active = 1 FOR UPDATE', [$route['group_id'], $id]);
            $groups = []; // 새로 넣은 줄끼리 묶을 번호
            foreach ($sibs as $s) {
                $sid = (int)$s['id'];
                $theirs = $this->cells($sid);
                $clash = $this->clashes($sid);
                $cells = $theirs;
                foreach (array_unique(array_merge(array_keys($old), array_keys($x['cells']))) as $k) {
                    if (($theirs[$k] ?? null) === ($old[$k] ?? null) && !isset($clash[$k])) {
                        $cells[$k] = $x['cells'][$k] ?? null;
                    }
                }
                $has = $this->sets($sid);
                $lines = [];
                foreach ($x['lines'] as $i => $l) {
                    if ($l['id']) {
                        $g = $mine[$l['id']]['group_id'];
                        foreach ($g ? $has : [] as $h) {
                            if ($h['group_id'] === $g) {
                                $lines[] = ['id' => (int)$h['id']] + $l;
                            }
                        }
                    } elseif (!array_filter($has, fn($h) => (int)$h['customer_id'] === (int)$l['set']['customer_id'] && (int)$h['first_carrier_id'] === (int)$l['set']['first_carrier_id'] && $h['valid_from'] === $l['set']['valid_from'])) {
                        $lines[] = $l + ['new' => $i];
                    }
                }
                $place = array_intersect_key($s, array_flip(['origin', 'origin_center_id', 'origin_sido', 'origin_sigungu', 'origin_dong'])) + $x['base'];
                if ($this->idByKey(self::key($place), $sid)) {
                    throw HttpException::validation(['destination' => "함께 묶인 상차지 '{$s['origin']}'에는 이미 등록된 노선입니다."]);
                }
                $hauls = array_values(array_unique(array_merge(array_diff(self::ids($s['haul_carrier_ids']), array_diff(self::ids($route['haul_carrier_ids']), $x['hauls'])), $x['hauls'])));
                [, $made] = $this->write($s, $place, $hauls, array_filter($cells, fn($v) => $v !== null), $lines, []);
                foreach ($lines as $j => $l) {
                    if (isset($l['new'])) {
                        $groups[$l['new']][] = $made[$j];
                    }
                }
            }
            foreach ($groups as $i => $made) {
                Db::query('UPDATE rate_sets SET group_id = ? WHERE id IN (' . implode(',', [$lineIds[$i], ...$made]) . ')', [$lineIds[$i]]);
            }
            return 1 + count($sibs);
        });
        Audit::log('transport', 'rate_route', $id, 'update', $x + ['removed' => $removed, 'count' => $count]);
        return ['ok' => true, 'count' => $count];
    }

    public function destroy(Request $req): array
    {
        $this->guard();
        if (!Auth::can('transport.amount.purchase')) {
            throw new HttpException(403, '매입 단가가 함께 지워지므로 매입 권한이 있어야 삭제할 수 있습니다.');
        }
        $id = $req->id();
        Db::transaction(function () use ($id) {
            $this->lock($id);
            foreach ($this->sets($id) as $s) {
                $this->drop((int)$s['id']);
            }
            Db::query('UPDATE rate_routes SET active = 0, updated_at = NOW() WHERE id = ?', [$id]);
        });
        Audit::log('transport', 'rate_route', $id, 'delete', null);
        return ['ok' => true];
    }

    /** 규칙대로 계산한 금액 넣기: 화면이 계산해 확인받은 칸만. from 이 지금 금액과 다르면(그 사이 바뀜) 저장하지 않음. 한 번에 노선 40곳까지 */
    public function apply(Request $req): array
    {
        $this->guard();
        if (!Auth::can('transport.amount.purchase')) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        $items = $req->input()['items'] ?? null;
        $by = [];
        foreach (is_array($items) ? $items : [] as $c) {
            if (is_array($c) && in_array($c['kind'] ?? '', ['target', 'sale', 'first'], true) && is_int($c['to'] ?? null) && $c['to'] > 0) {
                $by[(int)($c['route_id'] ?? 0)][] = $c;
            }
        }
        if (!$by || count($by) > 40) {
            throw new HttpException(422, '바꿀 단가를 다시 확인해 주세요.');
        }
        $n = Db::transaction(function () use ($by) {
            $n = 0;
            foreach ($by as $id => $list) {
                $route = $this->lock((int)$id);
                $cells = $this->cells((int)$id);
                $lines = $this->lines((int)$id);
                foreach ($list as $c) {
                    $vt = (string)($c['vehicle_type'] ?? '');
                    if ($c['kind'] === 'target') {
                        $at = &$cells["0|$vt"];
                    } else {
                        $li = array_search((int)($c['line_id'] ?? 0), array_column($lines, 'id'), true);
                        if ($li === false) {
                            throw new HttpException(409, '그 사이 단가가 바뀌었습니다. 목록을 새로 열어 다시 계산해 주세요.');
                        }
                        $lines[$li]['tons'][$vt] ??= ['sale' => null, 'first' => null];
                        $at = &$lines[$li]['tons'][$vt][$c['kind']];
                    }
                    if ($at !== ($c['from'] ?? null)) {
                        throw new HttpException(409, '그 사이 단가가 바뀌었습니다. 목록을 새로 열어 다시 계산해 주세요.');
                    }
                    $at = $c['to'];
                    unset($at);
                    $n++;
                }
                $this->write($route, array_intersect_key($route, array_flip(self::PLACE)), self::ids($route['haul_carrier_ids']), $cells, $lines, []);
            }
            return $n;
        });
        foreach ($by as $id => $list) {
            Audit::log('transport', 'rate_route', (int)$id, 'update', ['rule' => $list]);
        }
        return ['ok' => true, 'count' => $n];
    }

    // ───────────────────────── 내부 도우미 ─────────────────────────

    private function guard(): void
    {
        // 못 보는 매출 금액을 덮어쓰지 않게 고치기도 매출 권한 필요
        if (!Auth::isInternal() || !Auth::can('transport.amount.sale')) {
            throw new HttpException(403, '매출 권한이 있어야 수송 단가를 고칠 수 있습니다.');
        }
    }

    /** 노선 열쇠: 센터면 센터 번호, 아니면 주소구분. 방향이 다르면 다른 노선 (181 의 식과 같아야 함) */
    public static function key(array $s): string
    {
        $end = fn($p) => $s[$p . '_center_id'] ? 'c' . (int)$s[$p . '_center_id'] : 'r' . implode('/', [$s[$p . '_sido'] ?? '', $s[$p . '_sigungu'] ?? '', $s[$p . '_dong'] ?? '']);
        return $end('origin') . '>' . ($s['waypoints'] ?? '') . '>' . $end('dest');
    }

    private static function flip(array $s): array
    {
        $x = $s;
        foreach (['center_id', 'sido', 'sigungu', 'dong'] as $k) {
            [$x["origin_$k"], $x["dest_$k"]] = [$s["dest_$k"], $s["origin_$k"]];
        }
        $x['waypoints'] = $s['waypoints'] ? implode('|', array_reverse(explode('|', $s['waypoints']))) : null;
        return $x;
    }

    private function idByKey(string $key, int $skip = 0): ?int
    {
        $id = Db::value('SELECT id FROM rate_routes WHERE route_key = ? AND active = 1 AND id <> ? ORDER BY id LIMIT 1', [$key, $skip]);
        return $id ? (int)$id : null;
    }

    private function lock(int $id): array
    {
        return Db::one('SELECT * FROM rate_routes WHERE id = ? AND active = 1 FOR UPDATE', [$id]) ?? throw new HttpException(404, '노선이 없습니다.');
    }

    /** @return int[] */
    private static function ids(?string $list): array
    {
        return array_values(array_unique(array_filter(array_map('intval', explode(',', (string)$list)))));
    }

    private function sets(int $routeId): array
    {
        return Db::all('SELECT * FROM rate_sets WHERE route_id = ? AND active = 1 ORDER BY id', [$routeId]);
    }

    /** 공통 금액 ["수송협력사 번호|톤수" => 금액], 0 = 목표단가 */
    private function cells(int $routeId): array
    {
        $out = [];
        foreach (Db::all('SELECT carrier_id, vehicle_type, amount FROM rate_route_prices WHERE route_id = ?', [$routeId]) as $p) {
            $out[$p['carrier_id'] . '|' . $p['vehicle_type']] = (int)$p['amount'];
        }
        return $out;
    }

    /** 저장된 줄을 parse() 의 줄 모양으로 */
    private function lines(int $routeId): array
    {
        $sets = $this->sets($routeId);
        $tons = RateSetController::tonRows(array_column($sets, 'id'), true);
        return array_map(fn($s) => ['id' => (int)$s['id'], 'set' => array_intersect_key($s, array_flip(self::LINE)),
            'tons' => array_map(fn($t) => ['sale' => $t['sale'], 'first' => $t['first']], array_column($tons[(int)$s['id']] ?? [], null, 'vehicle_type'))], $sets);
    }

    /** 적용이 끝났거나, 같은 고객사·1차 협력사의 새 줄이 이미 시작된 줄. 이때의 수송협력사 단가는 바꾸지 않음 */
    private static function past(array $s, array $all): bool
    {
        $today = date('Y-m-d');
        if ($s['valid_to'] && $s['valid_to'] < $today) {
            return true;
        }
        foreach ($all as $n) {
            if ((int)$n['customer_id'] === (int)$s['customer_id'] && (int)$n['first_carrier_id'] === (int)$s['first_carrier_id'] && $n['valid_from'] > $s['valid_from'] && $n['valid_from'] <= $today) {
                return true;
            }
        }
        return false;
    }

    /** 공통 금액이 정해지지 않았고 고객사 줄끼리 금액이 다른 칸 ["번호|톤수" => [금액 => [고객사…]]] */
    private function clashes(int $routeId): array
    {
        $sets = Db::all('SELECT s.*, c.name AS customer_name FROM rate_sets s LEFT JOIN customers c ON c.id = s.customer_id WHERE s.route_id = ? AND s.active = 1', [$routeId]);
        return self::clash($sets, RateSetController::tonRows(array_column($sets, 'id'), true), $this->cells($routeId));
    }

    private static function clash(array $sets, array $tons, array $cells): array
    {
        $seen = [];
        foreach ($sets as $s) {
            if (self::past($s, $sets)) {
                continue;
            }
            foreach ($tons[(int)$s['id']] ?? [] as $t) {
                foreach ([0 => $t['target'] ?? null] + (array)$t['subs'] as $cid => $v) {
                    if ($v !== null && !isset($cells["$cid|{$t['vehicle_type']}"])) {
                        $seen["$cid|{$t['vehicle_type']}"][$v][] = $s['customer_name'] ?? '공통';
                    }
                }
            }
        }
        return array_filter($seen, fn($x) => count($x) > 1);
    }

    /** 화면에 보낼 노선들. $only = 볼 수 있는 줄 번호 (외부 고객사 계정) */
    private function read(array $ids, ?array $only): array
    {
        $in = implode(',', array_map('intval', $ids));
        $routes = Db::all("SELECT * FROM rate_routes WHERE active = 1 AND id IN ($in)");
        if (!$routes) {
            return [];
        }
        $canBuy = Auth::can('transport.amount.purchase');
        $canTarget = RateSetController::canTarget();
        $names = array_column(Db::all('SELECT id, name FROM carriers'), 'name', 'id');
        $sets = Db::all("SELECT s.*, c.name AS customer_name, fc.name AS first_carrier_name, COALESCE(cp.short_name, cp.name) AS contract_name FROM rate_sets s
            LEFT JOIN partners cp ON cp.id = s.contract_partner_id LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN carriers fc ON fc.id = s.first_carrier_id
            WHERE s.active = 1 AND s.route_id IN ($in)" . ($only !== null ? ' AND s.id IN (' . implode(',', array_map('intval', $only) ?: [0]) . ')' : '') . ' ORDER BY s.customer_id IS NOT NULL, c.name, s.valid_from DESC, s.id');
        $tons = RateSetController::tonRows(array_column($sets, 'id'), $canBuy);
        $by = $cells = [];
        foreach ($sets as $s) {
            $by[(int)$s['route_id']][] = $s;
        }
        if ($only === null) {
            foreach (Db::all("SELECT * FROM rate_route_prices WHERE route_id IN ($in)") as $p) {
                $cells[(int)$p['route_id']][$p['carrier_id'] . '|' . $p['vehicle_type']] = (int)$p['amount'];
            }
        }
        $out = [];
        foreach ($routes as $r) {
            $id = (int)$r['id'];
            $mine = $by[$id] ?? [];
            $prices = [];
            foreach ($cells[$id] ?? [] as $k => $v) {
                [$cid, $vt] = explode('|', $k, 2);
                if ($cid === '0' ? $canTarget : $canBuy) {
                    $prices[$vt] ??= ['vehicle_type' => $vt, 'target' => null, 'subs' => []];
                    $cid === '0' ? $prices[$vt]['target'] = $v : $prices[$vt]['subs'][$cid] = $v;
                }
            }
            $clash = [];
            foreach ($only === null ? self::clash($mine, $tons, $cells[$id] ?? []) : [] as $k => $list) {
                [$cid, $vt] = explode('|', $k, 2);
                if ($cid === '0' ? $canTarget : $canBuy) {
                    $clash[] = ['carrier_id' => (int)$cid, 'vehicle_type' => $vt, 'items' => array_map(fn($v, $who) => ['amount' => (int)$v, 'customers' => array_values(array_unique($who))], array_keys($list), $list)];
                }
            }
            $lines = array_map(function ($s) use ($names, $canBuy, $tons, $mine) {
                $x = RateSetController::present($s, $names, $canBuy);
                return array_intersect_key($x, array_flip(['id', 'customer_id', 'customer_name', 'contract_partner_id', 'contract_name', 'first_carrier_id', 'first_carrier_name', 'valid_from', 'valid_to', 'memo']))
                    + ['past' => self::past($s, $mine), 'tons' => array_map(fn($t) => ['vehicle_type' => $t['vehicle_type'], 'sale' => $t['sale'], 'first' => $t['first']], $tons[(int)$s['id']] ?? [])];
            }, $mine);
            $out[] = array_intersect_key($r, array_flip(['id', 'group_id', 'version', ...self::PLACE]))
                + ['haul_carriers' => $canBuy && $only === null ? array_map(fn($i) => ['id' => $i, 'name' => $names[$i] ?? '(삭제된 협력사)'], self::ids($r['haul_carrier_ids'])) : [],
                    'prices' => array_map(fn($p) => ['subs' => (object)$p['subs']] + $p, array_values($prices)), 'clashes' => $clash, 'lines' => $lines];
            $last = array_key_last($out);
            $out[$last]['waypoints'] = (string)$r['waypoints'] !== '' ? explode('|', $r['waypoints']) : [];
        }
        return $out;
    }

    /** 화면이 보낸 노선 검사 @return array{base:array,hauls:int[],cells:array,lines:array} */
    private function parse(array $in): array
    {
        $place = array_intersect_key($in, array_flip([...self::PLACE, 'haul_carrier_ids']));
        [$set] = RateSetController::validate($place);
        $hauls = self::ids($set['haul_carrier_ids']);
        $amt = function ($v): ?int {
            $v = preg_replace('/[^\d]/', '', is_scalar($v) ? (string)$v : '');
            return $v === '' ? null : (int)$v;
        };
        $cells = [];
        foreach (is_array($in['prices'] ?? null) ? $in['prices'] : [] as $t) {
            $vt = mb_substr(trim((string)($t['vehicle_type'] ?? '')), 0, 30);
            foreach ($vt === '' ? [] : [0 => $t['target'] ?? null] + (array)($t['subs'] ?? []) as $cid => $v) {
                if (($a = $amt($v)) !== null && ($cid === 0 || in_array((int)$cid, $hauls, true))) {
                    $cells[(int)$cid . "|$vt"] = $a;
                }
            }
        }
        $lines = $seen = [];
        foreach (array_values(array_filter(is_array($in['lines'] ?? null) ? array_slice($in['lines'], 0, 60) : [], 'is_array')) as $l) {
            $x = array_intersect_key($l, array_flip([...self::LINE, 'tons']));
            unset($x['haul_carrier_ids']);
            try {
                [$s, $tons] = RateSetController::validate($x + $place);
            } catch (HttpException $e) {
                $name = !empty($l['customer_id']) ? Db::value('SELECT name FROM customers WHERE id = ?', [(int)$l['customer_id']]) : '공통';
                throw HttpException::validation(['lines' => "{$name}: " . (reset($e->fields) ?: $e->getMessage())]);
            }
            $k = implode('|', [(int)$s['customer_id'], (int)$s['first_carrier_id'], $s['valid_from']]);
            if (isset($seen[$k])) {
                throw HttpException::validation(['lines' => '같은 고객사·1차 협력사·적용 시작일이 두 번 들어 있습니다. 하나로 합쳐 주세요.']);
            }
            $seen[$k] = true;
            $lines[] = ['id' => (int)($l['id'] ?? 0), 'set' => array_intersect_key($s, array_flip(self::LINE)),
                'tons' => array_map(fn($t) => ['sale' => $t['sale'], 'first' => $t['first']], array_column($tons, null, 'vehicle_type'))];
        }
        if (!$lines && empty($in['id'])) {
            throw HttpException::validation(['lines' => '고객사 단가를 한 줄 이상 두세요. 고객사를 정하지 않았으면 "공통"으로 두면 됩니다.']);
        }
        return ['base' => array_intersect_key($set, array_flip(self::PLACE)), 'hauls' => $hauls, 'cells' => $cells, 'lines' => $lines];
    }

    private function drop(int $setId): void
    {
        RateSetController::clearRates($setId, true);
        Db::query('UPDATE transport_rates SET active = 0, updated_at = NOW() WHERE set_id = ? AND active = 1', [$setId]);
        Db::query('UPDATE rate_sets SET active = 0, updated_at = NOW() WHERE id = ?', [$setId]);
    }

    /**
     * 노선 하나 저장. 보내지 않은 줄도 노선(구간·공통 금액)은 함께 바뀜.
     * 고객사끼리 금액이 달라 비어 있는 칸(clashes)을 비운 채 저장하면 줄마다 있던 금액을 그대로 둠
     * @return array{0:int,1:int[]} [노선 번호, $lines 순서대로 줄 번호]
     */
    private function write(?array $route, array $base, array $hauls, array $cells, array $lines, array $removed): array
    {
        $canBuy = Auth::can('transport.amount.purchase');
        $data = $base + ['route_key' => self::key($base)];
        if ($route) {
            $id = (int)$route['id'];
            if (!$canBuy) { // 못 보는 수송협력사 단가는 그대로
                $hauls = self::ids($route['haul_carrier_ids']);
                $cells = array_filter($cells, fn($k) => str_starts_with($k, '0|'), ARRAY_FILTER_USE_KEY) + array_filter($this->cells($id), fn($k) => !str_starts_with($k, '0|'), ARRAY_FILTER_USE_KEY);
            }
            $clash = $this->clashes($id);
            foreach ($this->sets($id) as $s) {
                if (in_array((int)$s['id'], $removed, true)) {
                    $this->drop((int)$s['id']);
                }
            }
            Db::update('rate_routes', $data + ['haul_carrier_ids' => implode(',', $hauls) ?: null, 'updated_at' => date('Y-m-d H:i:s'), 'version' => (int)$route['version'] + 1], $id);
        } else {
            $clash = [];
            $cells = $canBuy ? $cells : array_filter($cells, fn($k) => str_starts_with($k, '0|'), ARRAY_FILTER_USE_KEY);
            $id = Db::insert('rate_routes', $data + ['haul_carrier_ids' => $canBuy ? (implode(',', $hauls) ?: null) : null, 'created_by' => Auth::id()]);
        }
        Db::query('DELETE FROM rate_route_prices WHERE route_id = ?', [$id]);
        foreach ($cells as $k => $v) {
            if ($v !== null) {
                [$cid, $vt] = explode('|', (string)$k, 2);
                Db::insert('rate_route_prices', ['route_id' => $id, 'carrier_id' => (int)$cid, 'vehicle_type' => $vt, 'amount' => $v]);
            }
        }
        // 이 노선의 모든 줄: 보낸 줄은 새 값, 나머지는 있던 값
        $old = array_column($this->sets($id), null, 'id');
        $oldTons = array_map(fn($t) => array_column($t, null, 'vehicle_type'), RateSetController::tonRows(array_keys($old), true));
        $stored = array_column($this->lines($id), null, 'id');
        $sent = array_column(array_filter($lines, fn($l) => $l['id']), 'id');
        foreach ($stored as $sid => $l) {
            if (!in_array($sid, $sent, true)) {
                $lines[] = $l;
            }
        }
        if (!$lines) {
            throw HttpException::validation(['lines' => '고객사 단가를 한 줄 이상 두세요. 노선을 지우려면 [노선 삭제]를 누르세요.']);
        }
        $ids = [];
        $all = array_column($lines, 'set');
        foreach ($lines as $l) {
            $sid = $l['id'];
            $was = $sid ? $oldTons[$sid] ?? [] : [];
            $set = $l['set'] + $base + ['route_id' => $id, 'active' => 1];
            if (!$canBuy) {
                $set['first_carrier_id'] = $old[$sid]['first_carrier_id'] ?? null;
            }
            $past = $sid && self::past($set, $all);
            $mine = array_values(array_diff($past ? self::ids($old[$sid]['haul_carrier_ids']) : $hauls, [(int)$set['first_carrier_id']])); // 1차가 직접 싣는 줄은 그 업체를 뺌
            $set['haul_carrier_ids'] = implode(',', array_slice($mine, 0, 20)) ?: null;
            $tons = [];
            foreach (array_unique(array_merge(array_keys($l['tons']), array_map(fn($k) => explode('|', (string)$k, 2)[1], array_keys($cells)), array_keys($was))) as $vt) {
                $vt = (string)$vt;
                $wasSubs = (array)($was[$vt]['subs'] ?? []);
                $common = function (int $cid, ?int $before) use ($cells, $clash, $past, $vt): ?int {
                    return $past ? $before : ($cells["$cid|$vt"] ?? (isset($clash["$cid|$vt"]) ? $before : null));
                };
                $t = ['vehicle_type' => $vt, 'sale' => $l['tons'][$vt]['sale'] ?? null, 'first' => $l['tons'][$vt]['first'] ?? null, 'target' => $common(0, $was[$vt]['target'] ?? null), 'subs' => []];
                foreach ($mine as $cid) {
                    if (($v = $common($cid, $wasSubs[$cid] ?? null)) !== null) {
                        $t['subs'][$cid] = $v;
                    }
                }
                $tons[] = $t;
            }
            if ($sid) {
                Db::update('rate_sets', $set + ['updated_at' => date('Y-m-d H:i:s')], $sid);
                RateSetController::clearRates($sid, $canBuy);
                if (!$canBuy) { // 남겨 둔 매입 줄도 고객사·구간·기간은 새 값으로
                    Db::query("UPDATE transport_rates SET " . implode(', ', array_map(fn($c) => "$c = ?", $cols = ['customer_id', 'origin_center_id', 'dest_center_id', 'origin_sido', 'origin_sigungu', 'origin_dong',
                        'dest_sido', 'dest_sigungu', 'dest_dong', 'waypoints', 'valid_from', 'valid_to'])) . ", updated_at = NOW() WHERE set_id = ? AND rate_type = 'purchase' AND active = 1", [...array_map(fn($c) => $set[$c] ?? null, $cols), $sid]);
                }
            } else {
                $sid = Db::insert('rate_sets', $set + ['created_by' => Auth::id()]);
            }
            RateSetController::writeRates($sid, $set, $tons, $canBuy);
            $ids[] = $sid;
        }
        return [$id, $ids];
    }
}
