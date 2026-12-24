<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Db;
use App\Modules\Core\CenterController;
use App\Modules\Transport\RateService;

/**
 * 청구데이터 운송비 줄마다 고객사 단가와 1~4차 협력사 단가 (12-24 사용자: "고객사 1차_4차 협력사 단가도 표현").
 * 찾는 순서는 정산 검증과 같게 이은 배차의 운임(추가비 제외) → 계약 운송비 → 수송 단가. 저장하지 않고 볼 때마다 지금 값으로 찾음
 */
class TripPrice
{
    public const FROM = ['dispatch' => '배차', 'contract' => '계약', 'rate' => '수송 단가'];
    private static array $places = [];
    private static array $rates = [];

    /**
     * @param array $rows [{id, ym, customer: 정산할 고객사, carrier, side, date, from, via, to, size, supply: 청구합계, base: 추가비를 뺀 운송비}]
     * @param string[] $sides 볼 수 있는 쪽. 매출(sell)이 없으면 고객사 단가를, 매입(buy)이 없으면 협력사 단가를 넣지 않음
     * @return array<int,array<int,array{name:?string,price:float|string|null,from:?string,diff:?float}>> 줄 번호 => 단계(0 = 고객사) => 단가. price 'real' = 실비
     */
    public static function of(array $rows, array $sides): array
    {
        $contracts = SettlementController::contracts(array_values(array_unique(array_filter(array_column($rows, 'customer'), fn($n) => $n !== null))));
        $maps = SettlementController::maps();
        $out = [];
        foreach ($rows as $r) {
            $data = ['from' => $r['from'], 'via' => $r['via'], 'to' => $r['to'], 'ton' => $r['size'], 'date' => $r['date']];
            $target = fn(string $kind, string $sec, string $src): ?string => $maps["$kind|{$r['customer']}|$sec|" . SettlementController::hash($src)] ?? null;
            $levels = [];
            $usable = SettlementController::usable($contracts[$r['customer'] ?? ''] ?? [], 'transport', $r['date'] ?? date('Y-m-t', strtotime($r['ym'] . '-01')));
            foreach ($usable as $c) { // 같은 기간 계약이 여럿이면 이 구간이 있는 계약
                $found = Calc::tripPrices($c, $data, $target);
                $hit = (bool)array_filter($found, fn($x) => $x[1] !== null);
                if (!$levels || $hit) {
                    $levels = array_map(fn($x) => ['name' => $x[0], 'price' => $x[1], 'from' => $x[1] === null ? null : 'contract'], $found);
                }
                if ($hit) {
                    break;
                }
            }
            $m = TripMatch::match($r['ym']);
            $t = $m['trips'][$m['state'][$r['id']]['dispatch'] ?? 0] ?? null;
            if ($t && $t['status'] !== 'cancelled') {
                self::dispatch($levels, $t);
            }
            if (!$levels || in_array(null, array_column($levels, 'price'), true)) {
                self::rate($levels, $r);
            }
            $levels += [0 => ['name' => null, 'price' => null, 'from' => null]];
            $levels[0]['name'] = $r['customer'];
            ksort($levels);
            $mine = $r['side'] === 'sell' ? 0 : self::level($levels, $r['carrier']);
            foreach ($levels as $k => $l) {
                if (in_array($k ? 'buy' : 'sell', $sides, true)) {
                    $gap = $k === $mine && is_float($l['price']) ? round($r['base'] - $l['price']) : 0.0;
                    // 파일에 추가비를 나눠 적지 않았어도 배차의 추가비까지 더한 금액과 같으면 맞는 것
                    $same = isset($l['extra']) && abs($r['supply'] - $l['price'] - $l['extra']) <= 1;
                    $out[$r['id']][$k] = array_diff_key($l, ['extra' => 1]) + ['diff' => abs($gap) > 1 && !$same ? $gap : null];
                }
            }
        }
        return $out;
    }

    private static function level(array $levels, string $name): ?int
    {
        foreach ($levels as $k => $l) {
            if ($k > 0 && $l['name'] !== null && Calc::plain($l['name']) === Calc::plain($name)) {
                return $k;
            }
        }
        return null;
    }

    /** 배차의 운임. 합적은 나누기 전 한 대 금액. 0원은 아직 적지 않은 것이라 계약 단가를 그대로 둠 */
    private static function dispatch(array &$levels, array $t): void
    {
        $set = function (int $k, ?string $name, float $total, float $extra) use (&$levels): void {
            if ($total - $extra != 0.0) {
                $levels[$k] = ['name' => $name, 'price' => $total - $extra, 'from' => 'dispatch', 'extra' => $extra];
            }
        };
        if (!$t['fault']) {
            $set(0, null, array_sum(array_column($t['shares'], 'sale')), array_sum(array_map(fn($x) => (float)$x['extra'][0], $t['shares'])));
        }
        foreach ([[$t['carrier_name'], $t['purchase'], $t['extra'][1], 1], [$t['haul_name'], $t['haul'], $t['extra'][2], 2]] as [$name, $total, $extra, $k]) {
            if ($name !== null) {
                $at = self::level($levels, $name) ?? $k;
                if (($levels[$at]['from'] ?? null) !== 'dispatch') { // 1차가 직접 실으면 두 운임이 같은 단계. 매입 운임이 먼저
                    $set($at, $name, $total, $extra);
                }
            }
        }
    }

    /** 수송 단가에서 빈 단계만 채움. 배차 화면과 같은 방식(RateService)으로 찾고, 협력사가 여럿인데 금액이 갈리면 채우지 않음 */
    private static function rate(array &$levels, array $r): void
    {
        $q = self::query($r);
        if (!$q) {
            return;
        }
        $key = json_encode($q);
        self::$rates[$key] ??= [RateService::match(['type' => 'sale'] + $q), RateService::byCarrier($q)];
        [$sale, $firsts] = self::$rates[$key];
        if ($sale && ($levels[0]['price'] ?? null) === null) {
            $levels[0] = ['name' => null, 'price' => (float)$sale['amount'], 'from' => 'rate'];
        }
        $list = [1 => array_map(fn($x) => [$x['carrier_name'], (float)$x['amount']], $firsts), 2 => []];
        foreach ($firsts as $x) {
            foreach ($x['subs'] as $s) {
                $list[2][] = [$s['carrier_name'], (float)$s['amount']];
            }
        }
        $named = max(array_keys($levels) ?: [0]) > 0; // 계약이나 배차로 협력사를 알면 그 협력사의 단가만
        if ($named) {
            foreach ($levels as $k => $l) {
                $hit = $k > 0 && $l['price'] === null ? array_unique(array_column(array_filter(array_merge($list[1], $list[2]), fn($x) => Calc::plain($x[0]) === Calc::plain($l['name'])), 1)) : [];
                if (count($hit) === 1) {
                    $levels[$k] = ['name' => $l['name'], 'price' => reset($hit), 'from' => 'rate'];
                }
            }
            return;
        }
        foreach ($list as $k => $all) {
            $mine = array_filter($all, fn($x) => $r['side'] === 'buy' && Calc::plain($x[0]) === Calc::plain($r['carrier']));
            $use = $mine ?: $all;
            if ($use && count(array_unique(array_column($use, 1))) === 1) {
                $names = array_values(array_unique(array_column($use, 0)));
                $levels[$k] = ['name' => $names[0] . (count($names) > 1 ? ' 외 ' . (count($names) - 1) . '곳' : ''), 'price' => reset($use)[1], 'from' => 'rate'];
            }
        }
    }

    /** 파일의 상차지·하차지 이름 → 수송 단가를 찾을 조건. 센터 등록이나 수송 단가에 같은 이름이 없으면 null (비슷한 곳으로 짐작하지 않음) */
    private static function query(array $r): ?array
    {
        if (!self::$places) {
            self::$places = ['ton' => [], 'party' => [], 'at' => []];
            foreach (Db::all('SELECT DISTINCT vehicle_type AS t FROM transport_rates WHERE vehicle_type IS NOT NULL AND active = 1') as $x) {
                self::$places['ton'][self::ton($x['t'])] ??= $x['t'];
            }
            foreach (Db::all("SELECT customer_id, COALESCE(NULLIF(short_name, ''), name) AS n FROM partners WHERE customer_id IS NOT NULL UNION ALL SELECT id, name FROM customers") as $x) {
                self::$places['party'][Calc::plain($x['n'])] ??= (int)$x['customer_id'];
            }
            foreach (Db::all('SELECT origin AS n, origin_sido AS sido, origin_sigungu AS sigungu, origin_dong AS dong FROM rate_sets WHERE active = 1 AND origin_sido IS NOT NULL
                UNION SELECT destination, dest_sido, dest_sigungu, dest_dong FROM rate_sets WHERE active = 1') as $x) {
                self::$places['at'][Calc::squash($x['n'])] ??= $x;
            }
        }
        $at = function (?string $name): ?array {
            $k = Calc::squash((string)$name);
            if ($k !== '' && !isset(self::$places['center'][$k])) {
                $id = CenterController::idByName((string)$name);
                self::$places['center'][$k] = ($id ? Db::one('SELECT name AS n, sido, sigungu, dong FROM centers WHERE id = ? AND sido IS NOT NULL', [$id]) : null) ?: (self::$places['at'][$k] ?? false);
            }
            return $k === '' ? null : (self::$places['center'][$k] ?: null);
        };
        [$from, $to, $ton] = [$at($r['from']), $at($r['to']), self::$places['ton'][self::ton((string)$r['size'])] ?? null];
        if (!$from || !$to || $ton === null) {
            return null;
        }
        return ['customer_id' => self::$places['party'][Calc::plain($r['customer'])] ?? 0, 'carrier_id' => null, 'vehicle_type' => $ton, 'date' => $r['date'] ?? $r['ym'] . '-01',
            'origin_name' => trim((string)$r['from']), 'origin_sido' => $from['sido'], 'origin_sigungu' => $from['sigungu'], 'origin_dong' => $from['dong'],
            'dest_name' => trim((string)$r['to']), 'dest_sido' => $to['sido'], 'dest_sigungu' => $to['sigungu'], 'dest_dong' => $to['dong'],
            'waypoints' => implode('|', array_map('trim', preg_split('/→|\|/u', (string)$r['via'], -1, PREG_SPLIT_NO_EMPTY)))];
    }

    /** "5T"·"5 톤"·"5" 는 같은 톤수, "5톤 축" 은 다른 톤수 */
    private static function ton(string $v): string
    {
        $v = Calc::squash($v);
        return preg_match('/^(\d+(?:\.\d+)?)(?:톤|t|ton)?$/u', $v, $m) ? (string)(float)$m[1] : $v;
    }
}
