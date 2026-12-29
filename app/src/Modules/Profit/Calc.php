<?php
declare(strict_types=1);

namespace App\Modules\Profit;

/**
 * 고객사별·센터별 손익 나누기 (DB 없음, 12-29).
 *  줄 하나 = {kind, customer, center, sale, cost}. 고객사와 센터 가운데 모르는 것은 빈 문자열
 *  - 고객사만 앎: 그 고객사가 쓰는 센터로 나눔   - 센터만 앎(급여·임대료 등): 그 센터의 고객사들이 나눠 짐   - 둘 다 모름: 회사 공통
 *  어떻게 나눠도 고객사 합계 = 센터 합계 = 전체 합계
 */
class Calc
{
    /** 금액을 비율대로 원 단위로 나눔. 차액은 비율이 가장 큰 곳에. 비율 합이 0이면 나누지 않음 @return array<string,int> */
    public static function split(int $won, array $weights): array
    {
        $weights = array_filter($weights, fn($w) => $w > 0);
        $all = array_sum($weights);
        if (!$weights || $all <= 0) {
            return [];
        }
        $out = array_map(fn($w) => (int)round($won * $w / $all), $weights);
        arsort($weights);
        $out[array_key_first($weights)] += $won - array_sum($out);
        return $out;
    }

    /** 적은 %는 그대로, 비운 곳은 남은 %를 $by(없으면 고르게)로 나눔. 남으면 '' 몫 @param array<string,?float> $pct */
    public static function weights(array $pct, ?array $by = null): array
    {
        $set = array_filter($pct, fn($p) => $p !== null);
        $open = array_diff_key($pct, $set);
        $left = max(0.0, 100 - array_sum($set));
        if ($open && $left > 0) {
            $w = array_map(fn($k) => $by === null ? 1.0 : max(0.0, (float)($by[$k] ?? 0)), array_combine(array_keys($open), array_keys($open)));
            $sum = array_sum($w);
            foreach ($w as $k => $v) {
                $set[$k] = $sum > 0 ? $left * $v / $sum : 0.0;
            }
            $left = $sum > 0 ? 0.0 : $left;
        }
        return $set + ($left > 0.0001 ? ['' => $left] : []);
    }

    /**
     * @param array $entries [{kind, customer, center, sale, cost}]
     * @param array $links 고객사 => 센터 => [sale %|null, cost %|null]
     * @param bool $common 회사 공통비도 고객사 매출에 비례해 나눌지
     */
    public static function build(array $entries, array $links, bool $common): array
    {
        $c = $z = $pool = [];
        $kinds = [];
        $shared = 0;
        $put = function (string $customer, string $center, string $kind, int $sale, int $cost) use (&$c, &$z): void {
            $c[$customer] ??= ['sale' => 0, 'direct' => 0, 'center' => 0, 'common' => 0, 'kinds' => [], 'centers' => []];
            $c[$customer]['sale'] += $sale;
            $c[$customer]['direct'] += $cost;
            $c[$customer]['kinds'][$kind] = [($c[$customer]['kinds'][$kind][0] ?? 0) + $sale, ($c[$customer]['kinds'][$kind][1] ?? 0) + $cost];
            $c[$customer]['centers'][$center] = ($c[$customer]['centers'][$center] ?? 0) + $sale;
            $z[$center] ??= ['sale' => 0, 'direct' => 0, 'own' => 0, 'kinds' => []];
            $z[$center]['sale'] += $sale;
            $z[$center]['direct'] += $cost;
        };
        foreach ($entries as $e) {
            [$who, $where, $kind, $sale, $cost] = [(string)$e['customer'], (string)$e['center'], $e['kind'], (int)$e['sale'], (int)$e['cost']];
            $kinds[$kind] = [($kinds[$kind][0] ?? 0) + $sale, ($kinds[$kind][1] ?? 0) + $cost];
            if ($who === '' && $where !== '') {
                $z[$where] ??= ['sale' => 0, 'direct' => 0, 'own' => 0, 'kinds' => []];
                $z[$where]['own'] += $cost - $sale;
                $z[$where]['kinds'][$kind] = ($z[$where]['kinds'][$kind] ?? 0) + $cost - $sale;
                $pool[$where] = ($pool[$where] ?? 0) + $cost - $sale;
            } elseif ($who === '') {
                $shared += $cost - $sale;
            } elseif ($where !== '' || empty($links[$who])) {
                $put($who, $where, $kind, $sale, $cost);
            } else {
                $w = self::weights(array_map(fn($l) => $l[0], $links[$who]));
                $s = self::split($sale, $w);
                $b = self::split($cost, $w);
                foreach ($s + $b as $at => $_) {
                    $put($who, (string)$at, $kind, $s[$at] ?? 0, $b[$at] ?? 0);
                }
            }
        }
        $loose = []; // 나눌 고객사가 없는 센터 비용
        foreach ($pool as $where => $won) {
            $where = (string)$where;
            $pct = $sales = [];
            foreach ($c as $who => $x) {
                if (isset($x['centers'][$where]) || isset($links[$who][$where])) {
                    $pct[$who] = $links[$who][$where][1] ?? null;
                    $sales[$who] = $x['centers'][$where] ?? 0;
                }
            }
            foreach ($links as $who => $l) { // 이 달 매출이 없어도 정한 몫은 짐
                if (isset($l[$where][1]) && !isset($pct[$who])) {
                    $pct[$who] = $l[$where][1];
                }
            }
            foreach (($pct ? self::split($won, self::weights($pct, $sales)) : []) ?: ['' => $won] as $who => $part) {
                if ((string)$who === '') {
                    $loose[$where] = $part;
                    continue;
                }
                $c[$who] ??= ['sale' => 0, 'direct' => 0, 'center' => 0, 'common' => 0, 'kinds' => [], 'centers' => []];
                $c[$who]['center'] += $part;
            }
        }
        $left = $shared;
        if ($common && $shared) {
            foreach (self::split($shared, array_map(fn($x) => (float)$x['sale'], $c)) as $who => $part) {
                $c[$who]['common'] = $part;
                $left -= $part;
            }
        }
        $sale = array_sum(array_column($c, 'sale'));
        $direct = array_sum(array_column($c, 'direct'));
        $own = array_sum($pool);
        foreach ($c as &$x) {
            $x['profit'] = $x['sale'] - $x['direct'] - $x['center'] - $x['common'];
        }
        unset($x);
        foreach ($z as &$x) {
            $x['profit'] = $x['sale'] - $x['direct'] - $x['own'];
        }
        unset($x);
        return ['customers' => $c, 'centers' => $z, 'kinds' => $kinds, 'loose' => $loose, 'common' => $shared, 'common_left' => $left,
            'total' => ['sale' => $sale, 'direct' => $direct, 'center' => $own, 'common' => $shared, 'profit' => $sale - $direct - $own - $shared]];
    }
}
