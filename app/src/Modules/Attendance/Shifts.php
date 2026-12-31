<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Payroll\Groups;

/**
 * 앱에 나올 근무조 (12-28 사용자): 센터 안에서 구분(정규직·외국인 임시직·내국인 임시직·야간 임시직·도급사, 12-31)마다 등록하고 직원은 골라서 출근을 찍음.
 * - 자기 구분에 등록한 것만 고를 수 있음. 센터 전체로 등록하던 것은 없앰 (12-31 사용자, 192)
 * - 하나만 등록하면 그것으로 고정되고, 여러 개면 기본으로 정한 것이 골라져 있음
 * - 판정은 바꾸지 않음: 고른 근무조가 attendance_scans.shift 에 들어가고 Judge 가 그대로 읽음
 * - 직원마다 정해진 근무시간(Hours)이 있으면 그것이 먼저
 */
class Shifts
{
    public const KINDS = ['regular' => '정규직', 'foreign' => '외국인 임시직', 'temp' => '내국인 임시직', 'night' => '야간 임시직', 'outsource' => '도급사'];
    private const NOON = 720;
    public const RE = '/^([01]\d|2[0-3]):[0-5]\d~([01]\d|2[0-3]):[0-5]\d$/';

    /** @return ?array 등록한 줄. 표가 없으면(업데이트 133 전) null */
    public static function all(): ?array
    {
        try {
            return array_map(fn($r) => ['site_id' => (int)$r['site_id'], 'kind' => $r['kind'], 'shift' => $r['shift'], 'main' => (int)$r['main']],
                Db::all('SELECT site_id, kind, shift, main FROM attendance_shifts ORDER BY site_id, kind, shift'));
        } catch (\PDOException $e) {
            return null;
        }
    }

    /**
     * 직원이 어느 구분인지. 급여 관리의 직원 구분, 급여 설정, 직급 순서로 보고 알 수 없으면 null
     * @param ?string $group 직원 구분 (own, outsource, labor) @param ?string $pay 급여 설정의 kind
     */
    public static function kind(?string $group, ?string $pay, string $role): ?string
    {
        if ($group === 'outsource') {
            return 'outsource';
        }
        if ($group === 'labor') {
            return 'temp';
        }
        if ($pay !== null) {
            return $pay === 'regular' ? 'regular' : 'temp';
        }
        if ($role === 'outsource') {
            return 'outsource';
        }
        return $role === Auth::WORKER ? ($group === 'own' ? 'regular' : null) : 'regular';
    }

    public static function kindOf(array $u): ?string
    {
        return self::kindsOf([$u], date('Y-m-d'))[(int)$u['id']];
    }

    /**
     * 근무조의 다섯 구분. 식대 맞춰 보기(FixedMeals)와 같은 규칙: 직접 고른 것(meal_kinds, 직원 등록에서도 고름)이 먼저,
     * 없으면 급여 관리의 외국인 임시직 → 직원 구분·급여 설정·직급. 임시직은 정해진 근무시간이 오후에 시작하면 야간. 급여와 연차는 이 구분을 보지 않음
     * @return array<int, ?string> 직원 번호 => KINDS 의 키, 알 수 없으면 null
     */
    public static function kindsOf(array $users, string $day): array
    {
        $picked = self::picked();
        $base = LeaveController::kindsOf($users, $day);
        try {
            $groups = Groups::all();
        } catch (\PDOException $e) {
            $groups = [];
        }
        $hours = Hours::all();
        $out = [];
        foreach ($users as $u) {
            $id = (int)$u['id'];
            $key = PunchController::workerKey($u);
            $k = $picked[$key] ?? $base[$id] ?? null;
            if (!isset($picked[$key]) && $k === 'temp') {
                $h = Hours::on($hours[$key] ?? [], $day);
                $k = (Groups::at($groups[$id] ?? [], $day)['kind'] ?? null) === 'labor' ? 'foreign' : ($h && $h[0] >= self::NOON ? 'night' : 'temp');
            }
            $out[$id] = $k;
        }
        return $out;
    }

    /** 사람이 고른 구분 {근태 이름 키: 구분} */
    public static function picked(): array
    {
        try {
            return array_column(Db::all('SELECT worker_key, kind FROM meal_kinds'), 'kind', 'worker_key');
        } catch (\PDOException $e) {
            return []; // 업데이트 190 전
        }
    }

    /**
     * 한 센터에서 고를 근무조. 자기 구분에 등록한 것만이고, 구분을 모르면 없음
     * @return array{shifts: string[], main: ?string} 등록한 것이 없으면 shifts 가 빈 배열
     */
    public static function pick(array $rows, int $siteId, ?string $kind): array
    {
        $rows = array_filter($rows, fn($r) => $r['site_id'] === $siteId);
        $rows = array_filter($rows, fn($r) => $r['kind'] === $kind);
        $shifts = array_values(array_unique(array_column($rows, 'shift')));
        sort($shifts);
        $main = array_column(array_filter($rows, fn($r) => $r['main']), 'shift')[0] ?? null;
        return ['shifts' => $shifts, 'main' => count($shifts) === 1 ? $shifts[0] : $main];
    }

    /** 직원마다 정해진 근무시간이 있으면 그 근무조 */
    public static function fixed(string $workerKey, string $date): ?string
    {
        $h = Hours::on(Hours::all()[$workerKey] ?? [], $date);
        return $h ? self::text($h) : null;
    }

    /** [시작, 끝] 분 → "08:00~17:00" */
    public static function text(array $h): string
    {
        return self::hm($h[0]) . '~' . self::hm($h[1]);
    }

    private static function hm(int $m): string
    {
        return sprintf('%02d:%02d', intdiv($m, 60) % 24, $m % 60);
    }

    /** 화면에서 보낸 전체 목록을 확인. 같은 센터·구분의 기본은 하나만 @param int[] $sites */
    public static function clean(array $items, array $sites): array
    {
        $out = $main = [];
        foreach ($items as $x) {
            $x = is_array($x) ? $x : [];
            $site = (int)($x['site_id'] ?? 0);
            $kind = (string)($x['kind'] ?? '');
            $shift = (string)($x['shift'] ?? '');
            if (!in_array($site, $sites, true) || !isset(self::KINDS[$kind])) {
                throw new HttpException(422, '없는 센터나 구분입니다. 새로고침한 뒤 다시 해 주세요.');
            }
            if (!preg_match(self::RE, $shift) || substr($shift, 0, 5) === substr($shift, 6)) {
                throw new HttpException(422, '근무조의 시작과 끝 시각을 모두 적어 주세요. 시작과 끝이 같을 수는 없습니다.');
            }
            if (isset($out["$site|$kind|$shift"])) {
                throw new HttpException(422, self::KINDS[$kind] . "에 $shift 근무조가 두 번 있습니다.");
            }
            $on = !empty($x['main']) && !isset($main["$site|$kind"]);
            if ($on) {
                $main["$site|$kind"] = true;
            }
            $out["$site|$kind|$shift"] = ['site_id' => $site, 'kind' => $kind, 'shift' => $shift, 'main' => (int)$on];
        }
        return array_values($out);
    }
}
