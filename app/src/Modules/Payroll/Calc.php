<?php
declare(strict_types=1);

namespace App\Modules\Payroll;

/**
 * 한 사람의 정산기간 급여 계산. DB 를 쓰지 않음.
 * 기준은 사용자가 만들던 엑셀 "BP_근태 및 급여 관리 내역"(11월)이고, 엑셀에 없는 것은 "정규직 및 임시직 급여 운영 서식"(10월)을 따름.
 *  - 기본급·식대·차량유지비 = 월액 × 출근한 평일 ÷ 기간의 평일(휴무일 제외). 일급·시급은 나온 만큼
 *  - 추가수당 = 시급 × 배율 × 시간. 토요일·휴일은 첫 출근부터 마지막 퇴근까지에서 휴게시간을 빼고 단위 시간 아래는 버림
 *  - 임시직은 토요일·일요일·휴무일에도 계약한 일급·시급만 (12-28 사용자: 1.5배 없음). 직원별 설정이나 그 지급에서 배율을 주도록 고를 수 있고, 토요일만이나 고른 날짜만도 됨(12-30 사용자). 일급은 8시간을 하루로 봄
 *  - 공제: 정규직은 간이세액표와 4대보험, 임시직은 3%와 0.3% (12-22 사용자: 임시직은 3.3%로만). 10원 아래는 버림
 * 엑셀과 다른 것 (12-22 사용자): 지각·조퇴는 규정이 없어 빼지 않고 분만 보여 줌. 빼도록 바꾸면 실제 분만큼만. 신청하지 않은 연장은 넣지 않고 확인할 것에 남김
 */
class Calc
{
    public const KINDS = ['regular' => '정규직', 'business' => '임시직(3.3%)'];
    public const TAX_KEYS = ['tax' => '소득세', 'local' => '지방소득세', 'pension' => '국민연금', 'health' => '건강보험', 'care' => '장기요양보험', 'employ' => '고용보험'];
    private const FREE = 200000; // 식대·차량유지비 비과세 한도 (월, 각각)

    /**
     * @param array $p 급여 설정 (Profile::clean)
     * @param array $days Judge::day 결과 목록 (기간 앞의 주 시작일부터)
     * @param array $edits 사람이 고친 값 (Edits)
     * @param array $set 계산 기준 (Settings::DEFAULTS)
     * @param array $rate payroll_rates 의 data. min_wage 는 정산기간 끝 날의 것
     * @param array<string,string> $holidays 날짜 => 이름
     * @param array|null $final 퇴사 정산 (Leaving::plan). segs: 이어 붙인 정산기간들, taken: 보험료를 이미 뺀 지급일
     * @param array $olds 정산기간 가운데 금액이 바뀌었으면 그 앞의 설정들 [{to: 그 설정의 마지막 날, p: 급여 설정}] 이른 것부터. 바뀐 날을 기준으로 나눠 계산 (12-29)
     */
    public static function run(array $p, string $from, string $to, array $days, array $edits, array $set, array $rate, array $holidays, ?array $final = null, array $olds = []): array
    {
        $vers = array_merge($olds, [['to' => '9999-12-31', 'p' => $p]]);
        $ver = function (string $date) use ($vers): int {
            foreach ($vers as $i => $v) {
                if ($date <= $v['to']) {
                    return $i;
                }
            }
            return count($vers) - 1;
        };
        $byDate = [];
        foreach ($days as $d) {
            $byDate[$d['date']] = $d;
        }
        $start = max($from, $p['hired_on'] ?? $from);
        $end = min($to, $p['left_on'] ?? $to);
        $hour = self::hourly($p, $set);
        $temp = $p['kind'] === 'business';
        // 임시직 토·휴일에 배율을 주는 날: no 없음(계약 단가만), sat 토요일만, pick 고른 날짜만, yes 모두. 정규직은 늘 모두
        $extra = !$temp ? 'yes' : ($edits['temp_extra'] ?? (($p['temp_extra'] ?? '') === 'sat' ? 'sat' : (empty($p['temp_extra']) ? 'no' : 'yes')));
        $picked = array_flip($extra === 'pick' ? $edits['extra_on'] ?? [] : []);
        $up = fn(string $date): bool => $extra === 'yes' || ($extra === 'sat' && date('N', strtotime($date)) === '6') || isset($picked[$date]);
        $leave = array_flip($edits['leave'] ?? []);

        $n = ['weekdays' => 0, 'worked' => 0.0, 'leave' => 0, 'late' => 0, 'regular' => 0, 'ot' => 0, 'sat' => 0, 'hol' => 0, 'hol_over' => 0, 'night' => 0, 'over' => 0, 'days' => 0, 'total' => 0, 'sat_up' => 0, 'hol_up' => 0, 'hol_over_up' => 0];
        $nv = array_fill(0, count($vers), $n); // 설정이 바뀌기 앞뒤로 나눈 몫
        $weeks = array_fill(0, count($vers), 0);
        $missing = $check = $rows = [];
        // 일할계산은 정산기간마다. 퇴사 정산은 두 기간을 이어 붙이거나 기간의 일부만 셈
        $segs = array_map(fn($s) => ['from' => $s[0], 'to' => $s[1], 'weekdays' => 0, 'came' => 0.0, 'by' => array_fill(0, count($vers), 0.0)], $final['segs'] ?? [[$from, $to]]);
        foreach ($segs as &$s) {
            for ($t = strtotime($s['from']); $t <= strtotime($s['to']); $t = strtotime('+1 day', $t)) {
                $s['weekdays'] += date('N', $t) < 6 && !isset($holidays[date('Y-m-d', $t)]) ? 1 : 0;
            }
        }
        unset($s);
        $seg = function (string $date) use ($segs): int {
            foreach ($segs as $i => $s) {
                if ($date <= $s['to']) {
                    return $i;
                }
            }
            return count($segs) - 1;
        };
        for ($t = strtotime($from); $t <= strtotime($to); $t = strtotime('+1 day', $t)) {
            $date = date('Y-m-d', $t);
            $dow = (int)date('w', $t);
            $weekday = $dow >= 1 && $dow <= 5 && !isset($holidays[$date]);
            $n['weekdays'] += $weekday ? 1 : 0;
            if ($date < $start || $date > $end) {
                continue;
            }
            $x = $byDate[$date] ?? null;
            $v = $ver($date);
            if (!$x) {
                if ($weekday) {
                    if ($p['full']) {
                        $n['worked']++;
                        $nv[$v]['worked']++;
                        $segs[$seg($date)]['came']++;
                        $segs[$seg($date)]['by'][$v]++;
                        $n['days']++;
                        $n['total'] += 480;
                    } elseif (isset($leave[$date])) {
                        $n['leave']++;
                        $nv[$v]['leave']++;
                        $segs[$seg($date)]['came']++;
                        $segs[$seg($date)]['by'][$v]++;
                    } else {
                        $missing[] = $date;
                    }
                }
                continue;
            }
            $row = ['date' => $date, 'in' => $x['in'], 'out' => $x['out'], 'late' => 0, 'ot' => 0, 'sat' => 0, 'hol' => 0, 'night' => 0, 'over' => $x['over'], 'work' => 0, 'type' => 'day', 'check' => (bool)array_intersect($x['flags'], ['check', 'no_in', 'no_out', 'working'])];
            if ($row['check']) {
                $check[] = $date;
            }
            $a = self::min($x['count_from'] ?? $x['in']); // 이른 출근은 근무를 세기 시작하는 시각부터
            $b = self::min($x['out']);
            $fixed = $x['fix']['ot'] ?? null; // 화면에서 고친 시간은 단위로 버리지 않고 그대로
            $n['days']++;
            $row['type'] = $dow === 0 || isset($holidays[$date]) || ($x['holiday'] && $dow !== 6) ? 'hol' : ($dow === 6 ? 'sat' : 'day');
            if ($row['type'] === 'day') {
                // 토요일·휴일은 머문 시간 전부를 주므로 신청하지 않은 연장이 없음
                $n['over'] += $x['over'];
                $half = in_array('half', $x['flags'], true);
                $n['worked'] += $one = $half && $p['basis'] !== 'month' ? 0.5 : 1;
                $nv[$v]['worked'] += $one;
                $segs[$seg($date)]['came'] += $one;
                $segs[$seg($date)]['by'][$v] += $one;
                $row['ot'] = $fixed ?? self::down((int)$x['ot'], $set['ot_unit']);
                $row['work'] = max(0, (int)$x['work'] - (int)$x['ot']);
                $row['late'] = ($x['late'] > $set['late_grace'] ? $x['late'] : 0) + ($x['early'] > $set['early_grace'] ? $x['early'] : 0);
            } else {
                // 승인된 것만 계산하는 날(paid)은 승인되지 않은 시간을 알림
                $row['over'] = isset($x['paid']) ? $x['over'] : 0;
                $n['over'] += $row['over'];
            }
            if ($row['type'] !== 'day' && $fixed !== null) {
                $row['work'] = $row[$row['type']] = $fixed;
            } elseif ($row['type'] !== 'day' && $a !== null && $b !== null && $b > $a) {
                $row['work'] = self::down(self::rest(isset($x['paid']) ? array_sum(array_map(fn($s) => $s[1] - $s[0], $x['paid'])) : $b - $a, $set), $set['ot_unit']);
                $row[$row['type']] = $row['work'];
            }
            $row['night'] = self::night($x, $row['type'] === 'day', !empty($set['night_dawn']));
            if (isset($x['fix'])) {
                $row['fix'] = $x['fix'] + ['was' => $x['was'] ?? null];
            }
            $one = ['late' => $row['late'], 'regular' => $row['type'] === 'day' ? $row['work'] : 0, 'ot' => $row['ot'], 'sat' => $row['sat'],
                'hol' => min(480, $row['hol']), 'hol_over' => max(0, $row['hol'] - 480), 'night' => $row['night']];
            foreach (['sat', 'hol', 'hol_over'] as $k) {
                $one["{$k}_up"] = $up($date) ? $one[$k] : 0; // 그 가운데 배율을 주는 시간
            }
            foreach ($one as $k => $m) {
                $n[$k] += $m;
                $nv[$v][$k] += $m;
            }
            $n['total'] += $row['work'] + $row['ot'];
            $rows[] = $row;
        }
        $auto = ['ot' => self::h($n['ot']), 'sat' => self::h($n['sat']), 'hol' => self::h($n['hol']), 'hol_over' => self::h($n['hol_over']), 'night' => self::h($n['night']), 'late' => $n['late'], 'weeks' => 0];

        // 주휴 (주휴수당을 따로 주는 시급·일급만): 월~금 평일에 모두 나온 주. 토요일이 이번 기간에 든 주를 셈
        $hours = min(40, (float)$p['week_hours']);
        if ($p['basis'] !== 'month' && $p['weekly_pay'] === 'pay' && $hours >= 15) {
            for ($t = strtotime($from); $t <= strtotime($to); $t = strtotime('+1 day', $t)) {
                if ((int)date('w', $t) !== 6) {
                    continue;
                }
                $need = $came = 0;
                for ($i = 5; $i >= 1; $i--) {
                    $date = date('Y-m-d', strtotime("-$i day", $t));
                    if (isset($holidays[$date])) {
                        continue;
                    }
                    $need++;
                    $came += isset($byDate[$date]) || isset($leave[$date]) || $p['full'] ? 1 : 0;
                }
                $first = date('Y-m-d', strtotime('-5 day', $t));
                $full = $need > 0 && $came === $need && $first >= ($p['hired_on'] ?? $first) && date('Y-m-d', $t) <= ($p['left_on'] ?? '9999-12-31') ? 1 : 0;
                $auto['weeks'] += $full;
                $weeks[$ver(date('Y-m-d', $t))] += $full;
            }
        }
        $q = array_replace($auto, array_intersect_key($edits['qty'] ?? [], $auto));
        // 바뀌기 앞뒤의 몫. 사람이 시간을 고쳤으면 그 차이는 마지막 설정에
        $qv = [];
        foreach ($q as $k => $total) {
            $left = $total;
            for ($i = 0; $i < count($vers) - 1; $i++) {
                $qv[$i][$k] = min($left, $k === 'weeks' ? $weeks[$i] : ($k === 'late' ? $nv[$i]['late'] : self::h($nv[$i][$k])));
                $left -= $qv[$i][$k];
            }
            $qv[count($vers) - 1][$k] = is_float($left) ? round($left, 2) : $left;
        }
        /** 금액이 같은 설정끼리 묶음: [[설정, 번호들, 이름 뒤에 붙일 기간]] */
        $parts = function (callable $val) use ($vers, $start, $end): array {
            $out = [];
            foreach ($vers as $i => $v) {
                $key = json_encode($val($v['p']));
                if ($out && $out[count($out) - 1]['key'] === $key) {
                    $out[count($out) - 1]['v'][] = $i;
                } else {
                    $out[] = ['key' => $key, 'p' => $v['p'], 'v' => [$i]];
                }
            }
            foreach ($out as &$g) {
                $a = $g['v'][0] ? date('Y-m-d', strtotime($vers[$g['v'][0] - 1]['to'] . ' +1 day')) : $start;
                $g['tag'] = count($out) > 1 ? ' (' . self::md(max($a, $start)) . '~' . self::md(min($vers[end($g['v'])]['to'], $end)) . ')' : '';
            }
            return $out;
        };
        $of = fn(array $g, string $k) => array_sum(array_map(fn($i) => $qv[$i][$k], $g['v']));
        $hr = fn(array $p): int => self::hourly($p, $set);

        // 지급
        $pay = [];
        $add = function (string $key, string $name, float $amount, string $how, array $more = []) use (&$pay) {
            $won = (int)($amount >= 0 ? floor($amount + 1e-6) : ceil($amount - 1e-6));
            if ($won !== 0) {
                $pay[] = ['key' => $key, 'name' => $name, 'amount' => $won, 'how' => $how] + $more;
            }
        };
        $inc = $p['weekly_pay'] === 'included' && $hours >= 15 ? ' (주휴수당 포함)' : '';
        // 월로 정한 금액: 정산기간마다 나온 평일 ÷ 그 기간의 평일. 가운데 금액이 바뀌었으면 바뀌기 앞뒤로 나온 날만큼씩
        $monthly = function (string $key, string $name) use ($segs, $p, $add, $parts, $vers): void {
            $list = $parts(fn($p) => $p[$key]);
            foreach ($segs as $s) {
                $tag = count($segs) > 1 ? ' (' . self::md($s['from']) . '~' . self::md(min($s['to'], $p['left_on'] ?? $s['to'])) . ')' : '';
                foreach ($list as $g) {
                    $came = array_sum(array_map(fn($i) => $s['by'][$i], $g['v']));
                    if (count($list) > 1 && !$came) {
                        continue;
                    }
                    $part = count($list) > 1 ? $came / max($s['weekdays'], $s['came'], 1) : self::part($s);
                    $add($key, $name . ($g['tag'] ?: $tag), $g['p'][$key] * $part, '월 ' . self::won($g['p'][$key]) . ($part < 1 ? " × {$came}일 ÷ {$s['weekdays']}일" : ''));
                }
            }
        };
        if ($p['basis'] === 'month') {
            $monthly('base', '기본급');
        } elseif ($p['basis'] === 'day') {
            foreach ($parts(fn($p) => $p['daily']) as $g) {
                $came = array_sum(array_map(fn($i) => $nv[$i]['worked'] + $nv[$i]['leave'], $g['v']));
                $add('base', '기본급' . $g['tag'], $g['p']['daily'] * $came, self::won($g['p']['daily']) . " × {$came}일" . $inc);
            }
        } else {
            foreach ($parts($hr) as $g) {
                $sum = fn(string $k) => array_sum(array_map(fn($i) => $nv[$i][$k], $g['v']));
                $came = count(array_filter($rows, fn($r) => $r['type'] === 'day' && in_array($ver($r['date']), $g['v'], true)));
                $time = self::h((int)$sum('regular')) + ($sum('leave') + ($p['full'] ? $sum('worked') - $came : 0)) * 8;
                $add('base', '기본급' . $g['tag'], $hr($g['p']) * $time, self::won($hr($g['p'])) . ' × ' . self::num($time) . '시간' . $inc);
            }
        }
        $monthly('meal', '식대');
        $monthly('car', '차량유지비');
        // 비과세는 한 달치(정산기간)마다
        $worth = fn(array $s, string $k): int => (int)floor(array_sum(array_map(fn($v, $i) => $v['p'][$k] * $s['by'][$i], $vers, array_keys($vers))) / max($s['weekdays'], $s['came'], 1) + 1e-6);
        $exempt = fn(array $s): int => min(self::FREE, $worth($s, 'meal')) + min(self::FREE, $worth($s, 'car'));
        $free = array_sum(array_map($exempt, $segs));
        $times = function (string $key, string $name, float $rate) use ($add, $parts, $of, $hr) {
            foreach ($parts($hr) as $g) {
                $h = $hr($g['p']);
                $add($key, $name . $g['tag'], $h * $rate * $of($g, $key), self::won($h) . ($rate == 1 ? '' : " × $rate") . ' × ' . self::num($of($g, $key)) . '시간', ['hours' => $of($g, $key)]);
            }
        };
        $times('ot', '평일 연장근무', $set['ot_rate']);
        // 토·휴일: 직원별로 정한 주말 하루 금액(8시간을 하루로), 임시직 일급(시급으로 나누며 생기는 우수리 없이 8시간이면 일급 그대로), 아니면 시급
        $raised = function (array $g, string $key, float $total) use ($extra, $nv): float {
            if ($extra === 'yes' || ($extra === 'sat' && $key === 'sat')) {
                return $total;
            }
            $sum = fn(string $k): float => self::h((int)array_sum(array_map(fn($i) => $nv[$i][$k], $g['v'])));
            $some = $sum("{$key}_up");
            return $some > 0 && $some >= $sum($key) ? $total : min($total, $some); // 시간을 직접 고쳤으면 고른 날의 시간까지만
        };
        $weekend = function (string $key, string $name, float $full) use ($add, $parts, $of, $hr, $temp, $raised): void {
            $fixed = fn(array $p) => $key !== 'hol_over' && $p['weekend_daily'] > 0 ? $p['weekend_daily'] : 0;
            $daily = fn(array $p) => $temp && $p['basis'] === 'day';
            foreach ($parts(fn($p) => $fixed($p) ? ['w', $fixed($p)] : ($daily($p) ? ['d', $p['daily']] : ['h', $hr($p)])) as $g) {
                $total = $of($g, $key);
                $high = $fixed($g['p']) ? $total : $raised($g, $key, $total);
                foreach ([[round($total - $high, 2), 1], [$high, $full]] as [$h, $rate]) {
                    $r = $rate == 1 || $fixed($g['p']) ? '' : " × $rate";
                    if ($one = $fixed($g['p']) ?: ($daily($g['p']) ? $g['p']['daily'] : 0)) {
                        $add($key, $name . $g['tag'], $one * ($fixed($g['p']) ? 1 : $rate) * $h / 8, self::won($one) . $r . ' × ' . self::num($h) . '시간 ÷ 8시간', ['hours' => $h]);
                    } else {
                        $add($key, $name . $g['tag'], $hr($g['p']) * $rate * $h, self::won($hr($g['p'])) . $r . ' × ' . self::num($h) . '시간', ['hours' => $h]);
                    }
                }
            }
        };
        $weekend('sat', '토요일 근무', $set['sat_rate']);
        $weekend('hol', '휴일근무', $set['hol_rate']);
        $weekend('hol_over', '휴일 8시간 초과', $set['hol_over_rate']);
        $times('night', '야간근무 가산', $set['night_rate']);
        foreach ($parts($hr) as $g) {
            $w = $of($g, 'weeks');
            $add('weekly', '주휴수당' . $g['tag'], $hr($g['p']) * $hours / 5 * $w, self::won($hr($g['p'])) . ' × ' . self::num($hours / 5) . "시간 × {$w}주");
            if ($p['basis'] !== 'hour' && $set['late_cut']) {
                $m = $of($g, 'late');
                $add('late', '지각·조퇴 시간' . $g['tag'], -$hr($g['p']) * $m / 60, self::won($hr($g['p'])) . " × {$m}분 ÷ 60 (일하지 않은 시간)");
            }
        }
        foreach ($edits['adds'] ?? [] as $x) {
            $add('add', $x['name'], (float)$x['amount'], '직접 입력', $x['free'] ? ['free' => true] : []);
            $free += $x['free'] ? max(0, (int)$x['amount']) : 0;
        }
        $gross = array_sum(array_column($pay, 'amount'));
        $taxable = max(0, $gross - $free);

        // 공제
        $cut = fn(float $v): int => (int)(floor($v / 10 + 1e-6) * 10);
        $ded = array_fill_keys(array_keys(self::TAX_KEYS), 0);
        $why = [];
        $co = [];
        if ($p['kind'] === 'business') {
            $ded['tax'] = $cut($gross * .03);
            $why['tax'] = '지급액 × 3%';
        } else {
            $ded['tax'] = (int)$cut(TaxTable::tax($taxable, $p['family'], $p['children']) * $p['tax_rate'] / 100);
            $why['tax'] = "근로소득 간이세액표 (가족 {$p['family']}명" . ($p['children'] ? ", 자녀 {$p['children']}명" : '') . ($p['tax_rate'] !== 100 ? ", {$p['tax_rate']}%" : '') . ')';
        }
        $notes = [];
        // 국민연금·건강보험은 한 달에 한 번. 두 정산기간을 이어 붙였으면 큰 쪽 한 달치로 봄 (신고한 금액이 있으면 그 금액)
        $insured = $taxable;
        if (count($segs) > 1 && $p['basis'] === 'month') {
            $each = array_map(fn($s) => array_sum(array_map(fn($k) => $worth($s, $k), ['base', 'meal', 'car'])) - $exempt($s), $segs);
            $insured = max(0, $taxable - (array_sum($each) - max($each)));
        }
        if ($p['kind'] !== 'business' && $taxable > 0) {
            $pct = fn(float $r) => rtrim(rtrim(number_format($r * 100, 4), '0'), '.') . '%';
            if ($p['ins']['pension'] && empty($final['taken'])) {
                $base = (int)min(max(intdiv($p['pension_base'] ?: $insured, 1000) * 1000, $rate['pension_min']), $rate['pension_max']);
                $ded['pension'] = $cut($base * $rate['pension']);
                $co['pension'] = $ded['pension'];
                $why['pension'] = '기준소득월액 ' . self::won($base) . ' × ' . $pct($rate['pension']);
            }
            if ($p['ins']['health'] && empty($final['taken'])) {
                $base = $p['health_base'] ?: $insured;
                $ded['health'] = $cut($base * $rate['health']);
                $ded['care'] = $cut($ded['health'] * $rate['care']);
                $co['health'] = $ded['health'];
                $co['care'] = $ded['care'];
                $why['health'] = '보수월액 ' . self::won($base) . ' × ' . $pct($rate['health']);
                $why['care'] = '건강보험료 × ' . $pct($rate['care']);
            }
            if ($p['ins']['employ']) {
                $ded['employ'] = $cut($taxable * $rate['employ']);
                $co['employ'] = $cut($taxable * $rate['employ_co']);
                $why['employ'] = self::won($taxable) . ' × ' . $pct($rate['employ']);
            }
            $co['accident'] = $cut($taxable * $rate['accident_co']);
            if ($final && ($p['ins']['pension'] || $p['ins']['health'])) {
                $month = (int)substr($final['left_on'], 5, 2) . '월';
                $notes[] = !empty($final['taken']) ? "$month 국민연금·건강보험은 " . self::md($final['taken']) . ' 급여에서 빼므로 여기서는 빼지 않았습니다' : "국민연금·건강보험은 $month 한 달치만 뺐습니다";
                if (($p['hired_on'] ?? '') > substr($final['left_on'], 0, 7) . '-01') {
                    $notes[] = '1일이 아닌 날 입사해 같은 달에 퇴사했습니다. 그달 국민연금·건강보험이 부과되지 않을 수 있으니 고지서를 확인해 주세요';
                }
            }
            if ($final) {
                $notes[] = '건강보험 퇴직 정산과 소득세 중도퇴사 정산은 자동으로 계산하지 않습니다. 고지서나 세무사 확인 뒤 [세금·보험 직접 넣기]에 적어 주세요';
            }
        }
        $fixed = $edits['ded'] ?? [];
        foreach ($fixed as $k => $v) {
            $ded[$k] = (int)$v;
            $why[$k] = '직접 입력';
        }
        if (!isset($fixed['local'])) {
            $ded['local'] = $cut($ded['tax'] * .1);
            $why['local'] = '소득세 × 10%';
        }
        $deduct = [];
        foreach (self::TAX_KEYS as $k => $name) {
            if ($ded[$k]) {
                $deduct[] = ['key' => $k, 'name' => $name, 'amount' => $ded[$k], 'how' => $why[$k] ?? ''];
            }
        }
        foreach ($edits['cuts'] ?? [] as $x) {
            $deduct[] = ['key' => 'cut', 'name' => $x['name'], 'amount' => (int)$x['amount'], 'how' => '직접 입력'];
        }
        $off = array_sum(array_column($deduct, 'amount'));

        // 확인할 것
        $warn = [];
        // 주휴수당이 일급·시급에 들어 있으면 하루치 주휴까지 합친 금액이어야 함 (주 40시간이면 1.2배)
        $with = $p['basis'] !== 'month' && $p['weekly_pay'] === 'included' && $hours >= 15;
        $least = (int)ceil($rate['min_wage'] * ($with ? 1.2 : 1));
        if ($with && $hour > 0 && $hour < $least) {
            $warn[] = '주휴수당을 포함한 시급 ' . self::won($hour) . '이 최저 기준 ' . self::won($least) . '보다 적습니다 (최저임금 ' . self::won($rate['min_wage']) . ' × 1.2)';
        } elseif ($hour > 0 && $hour < $rate['min_wage']) {
            $warn[] = '시급 ' . self::won($hour) . '이 최저임금 ' . self::won($rate['min_wage']) . '보다 적습니다' . (!$set['ordinary_all'] && $p['basis'] === 'month' ? ' (식대·차량유지비를 뺀 계산)' : '');
        }
        if ($missing) {
            $warn[] = '출근 기록이 없는 평일 ' . count($missing) . '일';
        }
        if ($check) {
            $warn[] = '출퇴근 기록을 확인할 날 ' . count($check) . '일';
        }
        if ($n['over'] >= 30) {
            $warn[] = '신청하거나 승인되지 않은 근무 ' . self::num(self::h($n['over'])) . '시간은 넣지 않았습니다';
        }
        if (($extra === 'yes' ? $q['hol_over'] : $n['hol_over_up']) > 0 && $set['hol_over_rate'] < 2) {
            $warn[] = '휴일에 8시간을 넘긴 ' . self::num($extra === 'yes' ? $q['hol_over'] : self::h($n['hol_over_up'])) . "시간을 {$set['hol_over_rate']}배로 계산했습니다 (5명 이상 사업장은 법정 2배)";
        }
        if ($extra !== 'yes' && !isset($edits['temp_extra']) && ($long = self::long($days, $rows, $start, $end))) {
            $warn[] = '임시직이 ' . implode(', ', $long) . ' 일했습니다. ' . ($extra === 'sat' ? '토요일만 1.5배로' : '토·휴일을 1.5배 없이') . ' 계산했으니, 더 주려면 [임시직 토·휴일]에서 고르세요';
        }
        if ($gross - $off < 0) {
            $warn[] = '공제가 지급보다 많습니다';
        }
        return [
            'from' => $from, 'to' => $to,
            'pay' => $pay, 'deduct' => $deduct, 'gross' => $gross, 'taxable' => $taxable, 'off' => $off, 'net' => $gross - $off,
            'company' => $co, 'company_total' => array_sum($co),
            'hourly' => $hour, 'auto' => $auto, 'qty' => $q,
            'work' => ['weekdays' => $n['weekdays'], 'worked' => $n['worked'], 'leave' => $n['leave'], 'days' => $n['days'], 'total' => self::h($n['total']), 'over' => $n['over']],
            'missing' => $missing, 'days' => $rows, 'warn' => $warn,
        ] + ($final ? ['left_on' => $final['left_on'], 'notes' => $notes] : []);
    }

    /**
     * 하루 8시간이나 한 주(월~일) 40시간을 넘긴 날과 주. 기간 앞에서 시작한 주는 그 앞의 날도 셈
     * @return string[]
     */
    private static function long(array $days, array $rows, string $start, string $end): array
    {
        $min = [];
        foreach ($days as $x) {
            if ($x['date'] < $start) {
                $min[$x['date']] = (int)$x['work'];
            }
        }
        $out = [];
        foreach ($rows as $x) {
            $min[$x['date']] = $x['work'] + $x['ot'];
            if ($min[$x['date']] > 480) {
                $out[] = date('n/j', strtotime($x['date'])) . ' ' . self::num(self::h($min[$x['date']])) . '시간';
            }
        }
        $week = [];
        foreach ($min as $date => $m) {
            $t = strtotime($date);
            $monday = date('Y-m-d', strtotime('-' . ((int)date('N', $t) - 1) . ' day', $t));
            $week[$monday] = ($week[$monday] ?? 0) + $m;
        }
        ksort($week);
        foreach ($week as $monday => $m) {
            if ($m > 2400 && $monday <= $end && date('Y-m-d', strtotime('+6 day', strtotime($monday))) >= $start) {
                $out[] = date('n/j', strtotime($monday)) . ' 주 ' . self::num(self::h($m)) . '시간';
            }
        }
        return $out;
    }

    /** 정산기간 가운데 나온 만큼 */
    private static function part(array $seg): float
    {
        return $seg['weekdays'] ? min(1, $seg['came'] / $seg['weekdays']) : 0;
    }

    private static function md(string $day): string
    {
        return (int)substr($day, 5, 2) . '/' . (int)substr($day, 8);
    }

    /** 통상시급. 월급은 209시간(주 40시간)으로 나눔 */
    public static function hourly(array $p, array $set): int
    {
        if ($p['hourly'] > 0) {
            return $p['hourly'];
        }
        if ($p['basis'] === 'day') {
            return (int)round($p['daily'] / 8);
        }
        return (int)round(($p['base'] + ($set['ordinary_all'] ? $p['meal'] + $p['car'] : 0)) / $set['month_hours']);
    }

    private static function rest(int $stay, array $set): int
    {
        return $stay - ($stay >= $set['rest_60'] ? 60 : ($stay >= $set['rest_30'] ? 30 : 0));
    }

    /**
     * 하루의 야간(분): 밤 10시부터 다음 날 오전 6시까지. 신청하지 않은 연장은 뺌. 근태 관리의 일자별 현황도 이것을 씀
     * @param array $x Judge::day 의 결과
     * @param bool $dawn 자정부터 오전 6시 사이에 출근한 시간도 셀지 (계산 기준 night_dawn)
     */
    public static function night(array $x, bool $weekday, bool $dawn): int
    {
        $a = self::min($x['count_from'] ?? $x['in']);
        $b = self::min($x['out']);
        if ($a === null || $b === null) {
            return 0;
        }
        $night = 0;
        foreach ($x['paid'] ?? [[$a, $b - ($x['unpaid'] ?? ($weekday ? $x['over'] : 0))]] as [$s, $e]) {
            $night += ($dawn ? max(0, min($e, 360) - $s) : 0) + max(0, min($e, 1800) - max($s, 1320));
        }
        return $night;
    }

    private static function down(int $min, int $unit): int
    {
        return $unit > 1 ? intdiv($min, $unit) * $unit : $min;
    }

    private static function min(?string $hm): ?int
    {
        return $hm !== null && preg_match('/(익일 )?(\d\d):(\d\d)/', $hm, $m) ? ($m[1] ? 1440 : 0) + $m[2] * 60 + $m[3] : null;
    }

    private static function h(int $min): float
    {
        return round($min / 60, 2);
    }

    private static function num(float $v): string
    {
        return rtrim(rtrim(number_format($v, 2), '0'), '.');
    }

    private static function won($v): string
    {
        return number_format((float)$v);
    }
}
