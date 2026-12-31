<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

use App\Core\Db;

/**
 * 직원마다 정해진 근무시간 (12-28 사용자: 어떤 직원은 17~21시까지이고 연장은 없음).
 * 설문에 맞는 근무조가 없는 직원의 줄에 hours 를 붙이면 Judge 가 설문의 근무조 대신 이 시간으로 판정함.
 * attendance_settings 의 hours_직원번호 에 [[적용 시작일, 시작 분, 끝 분], ...]. 시작 분이 null 이면 그날부터 다시 설문의 근무조로.
 * 네 번째 값이 1 이면 직원 등록에서 지정한 근무조 (12-31 사용자): 고른 근무조만 이것으로 바꾸고, 지각·연장은 근무조를 고른 사람과 같은 규칙으로 셈
 */
class Hours
{
    public const MAX = 8; // 값 칸이 255자

    /** @return array<string, array> 근태 이름 키 => 날짜 순서의 기록 */
    public static function all(): array
    {
        $set = [];
        foreach (Db::all("SELECT name, value FROM attendance_settings WHERE name LIKE 'hours\\_%'") as $r) {
            $set[(int)substr($r['name'], 6)] = json_decode((string)$r['value'], true) ?: [];
        }
        $set = array_filter($set);
        $out = [];
        foreach ($set ? Db::all('SELECT * FROM users WHERE id IN (' . implode(',', array_fill(0, count($set), '?')) . ')', array_keys($set)) : [] as $u) {
            $out[PunchController::workerKey($u)] = $set[(int)$u['id']];
        }
        return $out;
    }

    /** 그날 쓰는 [시작, 끝] 분. 정하지 않았으면 null */
    public static function on(array $list, string $date): ?array
    {
        $x = self::at($list, $date);
        return $x ? [$x[1], $x[2]] : null;
    }

    /** 그날 쓰는 기록 [적용 시작일, 시작, 끝, 지정 근무조면 1]. 정하지 않았으면 null */
    private static function at(array $list, string $date): ?array
    {
        $hit = null;
        foreach ($list as $x) {
            if ($x[0] <= $date) {
                $hit = $x[1] === null ? null : $x;
            }
        }
        return $hit;
    }

    /** 새로 정한 시간을 넣은 기록. 같은 날부터면 바꿈 */
    public static function put(array $list, string $from, ?int $start, ?int $end, bool $shift = false): array
    {
        $list = array_values(array_filter($list, fn($x) => $x[0] !== $from));
        $list[] = $shift && $start !== null ? [$from, $start, $end, 1] : [$from, $start, $end];
        usort($list, fn($a, $b) => strcmp($a[0], $b[0]));
        // 앞에 정한 시간이 없으면 '설문대로'는 남길 것이 없음
        while ($list && $list[0][1] === null) {
            array_shift($list);
        }
        return $list;
    }

    /** 근태 줄마다 그날의 정해진 시간을 붙임 */
    public static function stamp(array $rows): array
    {
        $all = $rows ? self::all() : [];
        foreach ($all ? $rows : [] as $i => $s) {
            if (!isset($all[$s['worker_key']]) || !($h = self::at($all[$s['worker_key']], $s['work_date']))) {
                continue;
            }
            if (empty($h[3])) {
                $rows[$i]['hours'] = [$h[1], $h[2]];
            } else {
                $rows[$i] = ['shift' => Shifts::text([$h[1], $h[2]]), 'shift_set' => 1, 'shift_was' => $s['shift_was'] ?? $s['shift']] + $s;
            }
        }
        return $rows;
    }
}
