<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

use App\Core\Db;
use App\Core\HttpException;

/**
 * 근무조 정원(TO) (12-31 사용자): 06:00~15:00 조가 1명인데 2명이 찍으면 먼저 찍은 사람만 인정하고, 넘친 사람은 그 뒤 시간조의 출근으로 인정함.
 * - 센터와 근무조마다, 하루 단위로 셈. 구분을 모두 합쳐서 셈
 * - 자리 순서: 그 근무조로 지정된 직원 → 그 근무조를 고른 사람 → 앞 근무조에서 넘어온 사람. 같은 순서끼리는 먼저 출근한 사람
 * - 넘친 사람은 자기 구분이 고를 수 있는 근무조 가운데 시작이 바로 다음인 것으로. 그 조도 차 있으면 또 다음으로, 더 없으면 확인 필요로 둠
 * - 늦은 근무조를 고르고 요청사항에 이른 출근("06:00 출근")을 적은 사람도 그 근무조에 온 것으로 셈. 넘치면 고른 근무조대로
 * - 찍은 기록은 그대로 두고, 읽은 줄의 shift 만 바꿔 Judge 에 넘김 (Fixes::apply 끝에서)
 */
class Quota
{
    /** @return ?array 등록한 줄. 표가 없으면(업데이트 191 전) null */
    public static function all(): ?array
    {
        try {
            return array_map(fn($r) => ['site_id' => (int)$r['site_id'], 'shift' => $r['shift'], 'from_on' => $r['from_on'], 'quota' => (int)$r['quota']],
                Db::all('SELECT site_id, shift, from_on, quota FROM attendance_shift_quotas ORDER BY site_id, shift, from_on'));
        } catch (\PDOException $e) {
            return null;
        }
    }

    /** 그날 한 센터의 정원 [근무조 => 사람 수]. 제한 없는 근무조는 빠짐 @param array $rows all() 의 줄 (날짜 순서) */
    public static function on(array $rows, int $site, string $date): array
    {
        $out = [];
        foreach ($rows as $r) {
            if ($r['site_id'] === $site && $r['from_on'] <= $date) {
                $out[$r['shift']] = $r['quota'];
            }
        }
        return array_filter($out);
    }

    /**
     * 한 센터의 하루 자리 나누기
     * @param array $people [이름 키 => ['shift' => 온 근무조, 'at' => 출근 시각, 'fixed' => 지정된 직원인지, 'back' => 넘치면 돌아갈 근무조(없으면 다음 근무조를 찾음)]]
     * @param array<string, int> $limits
     * @param callable $shifts 이름 키 → 그 사람이 고를 수 있는 근무조 목록
     * @return array [이름 키 => ['shift' => 인정할 근무조, 'from' => 처음 찬 근무조, 'n' => 그 정원, 'none' => 옮길 근무조가 없었는지]] 넘친 사람만
     */
    public static function seats(array $people, array $limits, callable $shifts): array
    {
        uksort($limits, fn($a, $b) => self::span($a) <=> self::span($b));
        $out = [];
        foreach ($limits as $shift => $n) {
            [$start, $long] = self::span($shift);
            $here = [];
            foreach ($people as $key => $p) {
                if (($out[$key]['shift'] ?? $p['shift']) === $shift) {
                    $here[] = [isset($out[$key]) ? 2 : ($p['fixed'] ? 0 : 1), $p['at'], (string)$key];
                }
            }
            sort($here);
            foreach (array_slice($here, $n) as [, , $key]) {
                $next = $people[$key]['back'] ?? null;
                if ($next === null || isset($out[$key])) {
                    $later = array_filter($shifts($key), fn($s) => self::span($s)[0] > $start);
                    usort($later, fn($a, $b) => [self::span($a)[0], abs(self::span($a)[1] - $long)] <=> [self::span($b)[0], abs(self::span($b)[1] - $long)]);
                    $next = $later[0] ?? null;
                }
                $out[$key] = ['shift' => $next ?? $shift, 'none' => $next === null] + ($out[$key] ?? ['from' => $shift, 'n' => $n]);
            }
        }
        return $out;
    }

    /** "06:00~15:00" → [시작 분, 길이 분] */
    private static function span(string $shift): array
    {
        $a = (int)substr($shift, 0, 2) * 60 + (int)substr($shift, 3, 2);
        $b = (int)substr($shift, 6, 2) * 60 + (int)substr($shift, 9, 2);
        return [$a, $b <= $a ? $b + 1440 - $a : $b - $a];
    }

    /**
     * 한 사람의 하루 줄에서 자리 계산에 쓸 값. 출근을 알 수 없으면 null (자리를 차지하지 않음)
     * @param array<string, int> $limits
     */
    public static function person(array $scans, array $limits): ?array
    {
        usort($scans, fn($a, $b) => strcmp($a['scanned_at'], $b['scanned_at']));
        $in = array_values(array_filter($scans, fn($s) => $s['kind'] === 'in'))[0] ?? (count($scans) > 1 ? $scans[0] : null);
        if (!$in) {
            return null;
        }
        $h = $in['hours'] ?? null;
        $shift = $h ? Shifts::text($h) : (string)$in['shift'];
        if (!preg_match(Shifts::RE, $shift)) {
            return null;
        }
        $fixed = $h || !empty($in['shift_set']);
        $back = null;
        foreach ($fixed ? [] : $scans as $s) {
            $said = $s['note'] ? Judge::noted((string)$s['note'], $s['kind'])['in'] ?? null : null;
            foreach ($said === null || $said >= self::span($shift)[0] ? [] : $limits as $early => $n) {
                if (self::span($early)[0] === $said) {
                    [$back, $shift] = [$shift, $early];
                    break 2;
                }
            }
        }
        return ['shift' => $shift, 'at' => $in['scanned_at'], 'fixed' => $fixed, 'back' => $back, 'center' => (string)$in['center']];
    }

    /**
     * 넘친 사람의 줄에 인정할 근무조를 씌움
     * @param array $rows 이 기간의 모든 사람의 줄. $only 가 있으면 그 사람의 줄만이고, 필요한 날은 다른 사람의 줄을 더 읽어 셈
     */
    public static function apply(array $rows, ?string $only = null): array
    {
        $all = $rows ? self::all() : null;
        if (!$all) {
            return $rows;
        }
        $sites = array_map('intval', array_column(Db::all('SELECT id, name FROM attendance_sites'), 'id', 'name'));
        $days = [];
        foreach ($rows as $i => $s) {
            $days[$s['work_date']][$s['worker_key']][$i] = $s;
        }
        $limits = $groups = [];
        foreach ($days as $date => $people) {
            foreach ($people as $key => $scans) {
                $center = array_values($scans)[0]['center'];
                foreach ($scans as $s) {
                    if ($s['kind'] === 'in') {
                        $center = $s['center'];
                        break;
                    }
                }
                $site = $sites[(string)$center] ?? null;
                if ($site === null || !($limits["$date|$site"] ??= self::on($all, $site, $date))) {
                    continue;
                }
                if ($p = self::person(array_values($scans), $limits["$date|$site"])) {
                    $groups["$date|$site"][$key] = $p;
                }
            }
        }
        if ($only !== null) {
            // 본인 화면: 정원이 있는 근무조로 온 날만 모두의 기록을 읽어 다시 셈
            $hit = [];
            foreach ($groups as $id => $people) {
                foreach ($people as $p) {
                    if (isset($limits[$id][$p['shift']])) {
                        $hit[substr($id, 0, 10)] = true;
                    }
                }
            }
            if (!$hit) {
                return $rows;
            }
            $span = [min(array_keys($hit)), max(array_keys($hit))];
            $full = Fixes::apply(Db::all('SELECT * FROM attendance_scans WHERE work_date BETWEEN ? AND ? AND removed_at IS NULL ORDER BY work_date, scanned_at', $span), ...$span);
            $rows = array_merge(array_filter($rows, fn($s) => !isset($hit[$s['work_date']])), array_filter($full, fn($s) => (string)$s['worker_key'] === $only && isset($hit[$s['work_date']])));
            usort($rows, fn($a, $b) => [$a['work_date'], $a['scanned_at']] <=> [$b['work_date'], $b['scanned_at']]);
            return $rows;
        }
        $shifts = Shifts::all() ?? [];
        $users = null;
        $kinds = [];
        foreach ($groups as $id => $people) {
            [$date, $site] = explode('|', $id);
            $pick = function (string $key) use ($shifts, $site, $date, &$users, &$kinds): array {
                if ($users === null) {
                    $users = [];
                    foreach (Db::all("SELECT * FROM users WHERE role NOT IN ('carrier', 'customer') ORDER BY active, id") as $u) {
                        $users[PunchController::workerKey($u)] = $u;
                    }
                }
                $kind = isset($users[$key]) ? ($kinds[$date] ??= Shifts::kindsOf(array_values($users), $date))[(int)$users[$key]['id']] ?? null : null;
                // 구분을 모르거나 고를 것이 없는 사람(설문에서 고른 사람)은 그 센터에 등록한 근무조 모두에서 찾음
                return Shifts::pick($shifts, (int)$site, $kind)['shifts'] ?: array_values(array_unique(array_column(array_filter($shifts, fn($r) => $r['site_id'] === (int)$site), 'shift')));
            };
            foreach (self::seats($people, $limits[$id], $pick) as $key => $x) {
                $mark = ['from' => $x['from'], 'n' => $x['n'], 'none' => $x['none']];
                foreach ($days[$date][$key] as $i => $s) {
                    if ($x['shift'] !== $people[$key]['shift']) {
                        unset($rows[$i]['hours']);
                        $rows[$i] = ['shift' => $x['shift'], 'shift_set' => 1, 'shift_was' => $s['shift_was'] ?? $s['shift']] + $rows[$i];
                    }
                    $rows[$i]['quota'] = $mark;
                }
            }
        }
        return $rows;
    }

    /** 화면에서 보낸 정원을 확인 @param int[] $sites */
    public static function clean(array $items, array $sites): array
    {
        $out = [];
        foreach ($items as $x) {
            $x = is_array($x) ? $x : [];
            $site = (int)($x['site_id'] ?? 0);
            $shift = (string)($x['shift'] ?? '');
            $from = (string)($x['from_on'] ?? '');
            $n = trim((string)($x['quota'] ?? ''));
            if (!in_array($site, $sites, true)) {
                throw new HttpException(422, '없는 센터입니다. 새로고침한 뒤 다시 해 주세요.');
            }
            if (!preg_match(Shifts::RE, $shift)) {
                throw new HttpException(422, '정원(TO)을 정할 근무조를 골라 주세요.');
            }
            if (!preg_match('/^(\d{4})-(\d\d)-(\d\d)$/', $from, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
                throw new HttpException(422, "$shift 정원의 적용일자를 적어 주세요.");
            }
            if (!ctype_digit($n) || (int)$n > 999) {
                throw new HttpException(422, "$shift 정원은 0~999명으로 적어 주세요. 0명은 제한 없음입니다.");
            }
            if (isset($out["$site|$shift|$from"])) {
                throw new HttpException(422, "$shift 정원에 적용일자 {$from}이 두 번 있습니다.");
            }
            $out["$site|$shift|$from"] = ['site_id' => $site, 'shift' => $shift, 'from_on' => $from, 'quota' => (int)$n];
        }
        return array_values($out);
    }
}
