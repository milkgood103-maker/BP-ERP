<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Auth;
use App\Core\Db;
use App\Core\LoginGuard;

/**
 * 소속과 지급처를 나눔 (12-23 사용자: 같이 일하는 직원의 급여가 어느 회사에서 나가는지는 시스템에 드러내지 않음).
 * - 소속: 화면에 보이는 이름. companies 표 = [소속 목록]
 * - 지급처: 급여가 나가는 회사. 급여 설정의 employer 와 payroll_payers 표. 급여 권한(payroll.manage)과 급여명세서(본인, payslip.view)에만 나감
 */
class Affiliation
{
    /** 급여 관리 밖으로 내보내도 되는 소속 이름. 지급처이면서 소속 목록에는 없는 이름은 null */
    public static function shown(?string $name): ?string
    {
        static $hidden = null;
        if ($name === null || $name === '') {
            return null;
        }
        if ($hidden === null) {
            $keys = fn(array $names) => array_fill_keys(array_map([self::class, 'key'], $names), true);
            $hidden = array_diff_key($keys(self::payers()), $keys(LoginGuard::ready() ? SignupController::companyNames() : []));
        }
        return isset($hidden[self::key($name)]) ? null : $name;
    }

    /** 저장할 소속. 가려진 이름은 화면에 빈칸으로 나갔으므로, 빈칸으로 돌아오면 그대로 둠 */
    public static function kept(?string $new, ?string $before): ?string
    {
        return $new === null && self::shown($before) === null ? $before : $new;
    }

    /** 지급처 이름: 목록에 적은 것 + 급여 설정에 이미 쓴 것. 대소문자·띄어쓰기만 다르면 같은 회사로 보고 목록에 적은 표기 하나만 둠 @return string[] */
    public static function payers(): array
    {
        $names = [];
        try {
            $names = array_column(Db::all('SELECT name FROM payroll_payers ORDER BY sort, name'), 'name');
        } catch (\PDOException $e) {
            // 095 전
        }
        try {
            foreach (Db::all('SELECT data FROM payroll_profiles') as $r) {
                $names[] = json_decode($r['data'], true)['employer'] ?? '';
            }
        } catch (\PDOException $e) {
            // 090 전
        }
        $out = [];
        foreach ($names as $n) {
            if ($n !== '') {
                $out[self::key($n)] ??= $n;
            }
        }
        return array_values($out);
    }

    /** 지급처 이름을 목록의 표기로 맞춤 (PU로지스 → Pu로지스). 목록에 없으면 그대로 */
    public static function payer(?string $name): string
    {
        static $list = null;
        $list ??= array_combine(array_map([self::class, 'key'], self::payers()), self::payers());
        return $list[self::key((string)$name)] ?? (string)$name;
    }

    /** 등록한 직원의 소속 {근태 이름 키: 소속 또는 null}. 설문에 직원이 적은 회사보다 먼저 씀 @return array<string, ?string> */
    public static function byWorker(): array
    {
        $out = [];
        foreach (LoginGuard::ready() ? Db::all("SELECT name, attendance_name, company FROM users WHERE role NOT IN ('carrier', 'customer') ORDER BY active, id") : [] as $u) {
            $out[SignupController::nameKey($u['attendance_name'] ?: $u['name'])] = self::shown($u['company']);
        }
        return $out;
    }

    /** 소속의 차례: [소속 목록]에 적은 순서, 목록에 없는 이름은 그 뒤, 소속 없음은 맨 뒤. 급여 지급처는 소속 없음으로 봄 */
    public static function rank(?string $name): int
    {
        static $order = null;
        $order ??= array_flip(array_map([self::class, 'key'], LoginGuard::ready() ? SignupController::companyNames() : []));
        return ($name = self::shown($name)) === null ? 9999 : $order[self::key($name)] ?? 9000;
    }

    /** 직원 목록의 순서 (12-28 사용자): 소속 순. 같은 소속은 직급 순(12-23 사용자), 이름 순. 퇴사는 뒤로 */
    public static function sortStaff(array $users): array
    {
        $role = array_flip(array_keys(Auth::perm()['labels']));
        $at = fn(array $u) => [-(int)$u['active'], self::rank($u['company'] ?? null), self::shown($u['company'] ?? null) ?? '', $role[$u['role']] ?? 99, $u['name'], (int)$u['id']];
        usort($users, fn($a, $b) => $at($a) <=> $at($b));
        return $users;
    }

    /** 이름 비교용: 띄어쓰기·대소문자·(주) 무시 */
    public static function key(string $name): string
    {
        return mb_strtolower(preg_replace('/\s+|\(주\)|㈜|주식회사/u', '', $name));
    }
}
