<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Core\SignupController;

/**
 * 화면에서 고친 출퇴근·연장 시간 (12-28 사용자).
 * attendance_scans 의 원래 기록은 바꾸지 않고, 읽은 줄을 판정(Judge::day)에 넘기기 전에 apply 로 고친 시각을 씌움.
 * 그래서 근태 관리·급여·도급·임시직·내 출퇴근이 모두 같은 값을 보고, 구글 시트가 다시 들어와도 덮이지 않음
 */
class Fixes
{
    public static function ready(): bool
    {
        static $ready = null;
        if ($ready === null) {
            try {
                Db::value('SELECT id FROM attendance_fixes LIMIT 1');
                $ready = true;
            } catch (\PDOException $e) {
                $ready = false; // setup.php 로 128 을 실행하기 전
            }
        }
        return $ready;
    }

    /**
     * 이 기간의 고친 값을 씌운 줄. 기록이 없던 날은 그 사람의 가까운 날 근무조로 줄을 만듦
     * @param array $rows attendance_scans 의 줄 (worker_key, work_date, kind, scanned_at 필요)
     * @param string|null $only 한 사람만 볼 때 그 worker_key
     */
    public static function apply(array $rows, string $from, string $to, ?string $only = null): array
    {
        $rows = Hours::stamp($rows);
        $fixes = self::ready() ? Db::all('SELECT f.*, b.name AS by_name FROM attendance_fixes f LEFT JOIN users b ON b.id = f.updated_by WHERE f.work_date BETWEEN ? AND ?', [$from, $to]) : [];
        if (!$fixes) {
            return Quota::apply($rows, $only);
        }
        $ids = array_values(array_unique(array_filter(array_column($fixes, 'user_id'))));
        $who = [];
        foreach ($ids ? Db::all('SELECT * FROM users WHERE id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')', $ids) : [] as $u) {
            $who[(int)$u['id']] = [PunchController::workerKey($u), PunchController::workerName($u)];
        }
        $group = [];
        foreach ($rows as $s) {
            $group[$s['work_date'] . '|' . $s['worker_key']][] = $s;
        }
        // 이름으로 고친 뒤 직원으로 등록했으면 직원 쪽에 고친 값을 씀
        usort($fixes, fn($a, $b) => ($a['user_id'] === null) <=> ($b['user_id'] === null));
        $done = [];
        foreach ($fixes as $f) {
            [$key, $name] = $f['user_id'] === null ? [$f['worker_key'], $f['worker']] : $who[(int)$f['user_id']] ?? [null, null];
            $id = $f['work_date'] . '|' . $key;
            if ($key === null || ($only !== null && $only !== $key) || isset($done[$id])) {
                continue;
            }
            $done[$id] = true;
            $like = null;
            if (!isset($group[$id])) {
                $like = (self::like($key, $f) ?? ['center' => null, 'job' => null, 'company' => null, 'shift' => null])
                    + ['worker' => $name, 'worker_key' => $key, 'work_date' => $f['work_date'], 'note' => null, 'extra' => null];
            }
            $group[$id] = self::day($group[$id] ?? [], $f, $like);
        }
        $out = Hours::stamp(array_merge(...array_values($group))); // 기록이 없던 날에 새로 만든 줄에도
        usort($out, fn($a, $b) => [$a['work_date'], $a['scanned_at']] <=> [$b['work_date'], $b['scanned_at']]);
        return Quota::apply($out, $only);
    }

    /** 기록이 없던 날의 본보기 줄: 그 사람의 앞선 기록(없으면 뒤 기록) 가운데 적은 출근 시각에 가장 가까운 근무조, 같으면 가까운 날 */
    private static function like(string $key, array $fix): ?array
    {
        $sql = 'SELECT center, job, company, shift FROM attendance_scans WHERE worker_key = ? AND removed_at IS NULL AND work_date ';
        $rows = Db::all($sql . '< ? ORDER BY scanned_at DESC LIMIT 60', [$key, $fix['work_date']]) ?: Db::all($sql . '> ? ORDER BY scanned_at LIMIT 60', [$key, $fix['work_date']]);
        return self::nearest($rows, $fix['in_min'] === null ? null : (int)$fix['in_min']);
    }

    /** @param array $rows 가까운 날부터 */
    public static function nearest(array $rows, ?int $in): ?array
    {
        $best = null;
        $gap = PHP_INT_MAX;
        foreach ($in === null ? [] : $rows as $r) {
            if (preg_match('/^(\d+):(\d+)~/', (string)$r['shift'], $m) && abs($m[1] * 60 + $m[2] - $in) < $gap) {
                $gap = abs($m[1] * 60 + $m[2] - $in);
                $best = $r;
            }
        }
        return $best ?? $rows[0] ?? null;
    }

    /**
     * 하루 줄에 고친 값을 씌움. 줄마다 fix(고친 값과 원래 줄)를 붙여 Judge 가 읽게 함
     * @param array $like 기록이 없는 날에 줄을 만들 본보기
     */
    public static function day(array $scans, array $fix, ?array $like = null): array
    {
        $raw = $scans;
        $zero = strtotime($fix['work_date'] . ' 00:00:00');
        foreach (['in', 'out'] as $kind) {
            if ($fix[$kind . '_min'] === null) {
                continue;
            }
            $at = date('Y-m-d H:i:s', $zero + (int)$fix[$kind . '_min'] * 60);
            $hit = false;
            foreach ($scans as &$s) {
                if ($s['kind'] === $kind) {
                    $s = ['scanned_at' => $at, 'recorded_at' => $s['scanned_at']] + $s;
                    $hit = true;
                }
            }
            unset($s);
            if (!$hit) {
                // 요청사항은 옮기지 않음: "17시 출근"을 퇴근 쪽에서 다시 읽지 않게. 위치도 찍은 것이 아니므로 비움
                $scans[] = ['kind' => $kind, 'scanned_at' => $at, 'note' => null, 'extra' => null, 'user_id' => null, 'place' => null, 'distance_m' => null, 'mock' => 0, 'device_hash' => null] + ($raw[0] ?? $like);
            }
        }
        $mark = ['in' => $fix['in_min'] !== null, 'out' => $fix['out_min'] !== null, 'ot' => $fix['ot_min'] === null ? null : (int)$fix['ot_min'],
            'by' => $fix['by_name'] ?? null, 'at' => $fix['updated_at'] ?? null, 'reason' => $fix['reason'] ?? null, 'raw' => $raw];
        return array_map(fn($s) => $s + ['fix' => $mark], $scans);
    }

    /** "07:57", "757", "익일 02:10", "26:10" → 그날 0시부터 분. 빈칸은 null */
    public static function minutes($v, string $label): ?int
    {
        $v = trim(is_scalar($v) ? (string)$v : '');
        if ($v === '') {
            return null;
        }
        if (!preg_match('/^(익일\s*)?(\d{1,2}):?(\d{2})$/u', $v, $m) || (int)$m[3] > 59 || (int)$m[2] > ($m[1] !== '' ? 23 : 35)) {
            throw new HttpException(422, "$label 시각을 08:00처럼 적어 주세요.");
        }
        return ($m[1] !== '' ? 1440 : 0) + (int)$m[2] * 60 + (int)$m[3];
    }

    /**
     * 화면에서 적은 하루 → 저장할 값. 찍힌 것과 같으면 null (고치지 않은 것)
     * @param array $x in, out, ot(시간)
     * @param array{0:?int,1:?int} $raw 원래 기록의 출근·퇴근 (분)
     * @return array{in_min:?int,out_min:?int,ot_min:?int}|null
     */
    public static function clean(array $x, array $raw, string $label): ?array
    {
        $in = self::minutes($x['in'] ?? null, "$label 출근") ?? $raw[0];
        $out = self::minutes($x['out'] ?? null, "$label 퇴근") ?? $raw[1];
        if ($in !== null && $out !== null) {
            if ($out <= $in && $out < 1440) {
                $out += 1440; // 자정을 넘긴 퇴근
            }
            if ($out <= $in || $out - $in > 1200) {
                throw new HttpException(422, "$label 출근과 퇴근 시각을 확인해 주세요. 하루 근무가 20시간을 넘거나 퇴근이 출근보다 빠릅니다.");
            }
        }
        $ot = trim(is_scalar($x['ot'] ?? null) ? (string)$x['ot'] : '');
        if ($ot !== '' && (!is_numeric($ot) || $ot < 0 || $ot > 20)) {
            throw new HttpException(422, "$label 연장 시간을 0~20 사이의 숫자로 적어 주세요. 1시간 30분은 1.5입니다.");
        }
        $ot = $ot === '' ? null : (int)round((float)$ot * 60);
        if ($in === null && $out === null) {
            if ($ot !== null) {
                throw new HttpException(422, "$label 은 출퇴근 기록이 없습니다. 출근과 퇴근 시각을 함께 적어 주세요.");
            }
            return null;
        }
        // 한쪽만 고쳐도 둘 다 남김: 출근을 두 번 찍은 날처럼 원래 기록의 구분이 틀린 날도 화면에 보이던 대로 계산됨
        $same = [$in, $out] === $raw;
        return $same && $ot === null ? null : ['in_min' => $same ? null : $in, 'out_min' => $same ? null : $out, 'ot_min' => $ot];
    }

    /**
     * 한 직원의 여러 날을 저장. 급여 관리와 근태 관리가 함께 씀. 트랜잭션 안에서 부를 것
     * @param array $user users 한 줄. 직원 등록이 없는 도급사 직원은 id 없이 근태 이름만 ['name' => ..]
     * @param mixed $items [{date, in, out, ot, reset}]
     */
    public static function save(array $user, string $from, string $to, $items, ?string $reason): void
    {
        if (!self::ready()) {
            throw new HttpException(503, '시간 고치기 준비가 아직 끝나지 않았습니다. setup.php 로 DB 업데이트(128)를 먼저 실행해 주세요.');
        }
        if (!is_array($items) || !$items || count($items) > 62) {
            throw new HttpException(422, '고친 날이 없습니다.');
        }
        $id = isset($user['id']) ? (int)$user['id'] : null;
        $key = $id === null ? SignupController::nameKey($user['name']) : PunchController::workerKey($user);
        [$col, $val] = $id === null ? ['worker_key', $key] : ['user_id', $id];
        $scans = [];
        foreach (Db::all('SELECT * FROM attendance_scans WHERE worker_key = ? AND work_date BETWEEN ? AND ? AND removed_at IS NULL ORDER BY scanned_at', [$key, $from, $to]) as $s) {
            $scans[$s['work_date']][] = $s;
        }
        foreach ($items as $x) {
            $day = is_array($x) && is_string($x['date'] ?? null) ? $x['date'] : '';
            if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $day, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1]) || $day < $from || $day > $to || $day > date('Y-m-d')) {
                throw new HttpException(422, '화면에 보이는 기간의 지난 날짜만 고칠 수 있습니다.');
            }
            $label = (int)$m[2] . '/' . (int)$m[3];
            if ($id !== null && self::confirmed($id, $day)) {
                throw new HttpException(409, "$label 이 든 급여를 이미 확정했습니다. 대표가 그 급여의 확정을 풀어야 고칠 수 있습니다.");
            }
            $raw = isset($scans[$day]) ? Judge::day($scans[$day], ['late_grace' => 0, 'early_grace' => 0], time()) : ['in' => null, 'out' => null];
            $new = empty($x['reset']) ? self::clean($x, [self::minutes($raw['in'], ''), self::minutes($raw['out'], '')], $label) : null;
            $old = Db::one("SELECT id, in_min, out_min, ot_min FROM attendance_fixes WHERE $col = ? AND work_date = ? FOR UPDATE", [$val, $day]);
            $before = $old ? array_map(fn($v) => $v === null ? null : (int)$v, array_diff_key($old, ['id' => 1])) : null;
            if ($before === $new) {
                continue;
            }
            if ($new) {
                $row = $new + ['reason' => $reason, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')];
                $old ? Db::update('attendance_fixes', $row, (int)$old['id']) : Db::insert('attendance_fixes', [$col => $val, 'work_date' => $day] + ($id === null ? ['worker' => $user['name']] : []) + $row);
            } else {
                Db::query('DELETE FROM attendance_fixes WHERE id = ?', [$old['id']]);
            }
            Audit::log('attendance', 'day_fix', $id, $new ? 'update' : 'delete', ['date' => $day, 'recorded' => [$raw['in'], $raw['out']], 'before' => $before, 'after' => $new, 'reason' => $reason] + ($id === null ? ['worker' => $user['name']] : []));
        }
    }

    private static function confirmed(int $userId, string $day): bool
    {
        try {
            return (bool)Db::value('SELECT id FROM payroll_slips WHERE user_id = ? AND result IS NOT NULL AND ? BETWEEN period_from AND period_to LIMIT 1 FOR UPDATE', [$userId, $day]);
        } catch (\PDOException $e) {
            if ($e->getCode() !== '42S02') {
                throw $e;
            }
            return false; // 급여 표(090)가 없는 곳
        }
    }
}
