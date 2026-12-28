<?php
declare(strict_types=1);

namespace App\Modules\Payroll;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Attendance\PunchController;
use App\Modules\Core\Affiliation;
use App\Modules\Outsource\OutsourceController;

/**
 * 직원 구분 (12-28 사용자): 급여 관리에서 우리 직원·도급사·외국인 임시직을 고르면 급여·도급 관리·임시직 관리 가운데 한 곳에서만 계산함.
 * 이름이나 소속으로 짐작한 것은 제안만 하고 자동으로 정하지 않음. 확정한 금액과 겹치면 바꾸지 못함
 */
class Groups
{
    public const KINDS = ['own' => '우리 직원', 'outsource' => '도급사', 'labor' => '외국인 임시직'];
    private const FIRST = '2000-01-01';

    private static ?array $rows = null;

    /** @return array<int, array> 직원 번호 => 최근 것부터 [{from_on, kind, firm_id}]. 표가 없으면(업데이트 전) 빈 배열 */
    public static function all(): array
    {
        if (self::$rows === null) {
            self::$rows = [];
            try {
                foreach (Db::all('SELECT user_id, from_on, kind, firm_id FROM staff_groups ORDER BY from_on DESC') as $r) {
                    self::$rows[(int)$r['user_id']][] = ['from_on' => $r['from_on'], 'kind' => $r['kind'], 'firm_id' => $r['firm_id'] === null ? null : (int)$r['firm_id']];
                }
            } catch (\PDOException $e) {
                // 업데이트 131 전
            }
        }
        return self::$rows;
    }

    /** 그날의 구분. 고르지 않았으면 null */
    public static function at(array $rows, string $day): ?array
    {
        foreach ($rows as $r) {
            if ($r['from_on'] <= $day) {
                return $r;
            }
        }
        return null;
    }

    /** 근태 이름으로 찾기 @return array<string, array{name: string, active: int, rows: array}> */
    public static function byKey(): array
    {
        $all = self::all();
        $out = [];
        foreach ($all ? Db::all("SELECT * FROM users WHERE role NOT IN ('carrier', 'customer') ORDER BY active, id") : [] as $u) {
            if (isset($all[(int)$u['id']])) {
                $out[PunchController::workerKey($u)] = ['name' => PunchController::workerName($u), 'active' => (int)$u['active'], 'rows' => $all[(int)$u['id']]];
            }
        }
        return $out;
    }

    /** 기간 가운데 우리 직원인 첫날과 끝날. 하루도 없으면 null @return string[]|null */
    public static function own(array $rows, string $from, string $to): ?array
    {
        $days = [];
        for ($d = $from; $rows && $d <= $to; $d = date('Y-m-d', strtotime("$d +1 day"))) {
            if ((self::at($rows, $d)['kind'] ?? 'own') === 'own') {
                $days[] = $d;
            }
        }
        return $rows ? ($days ? [$days[0], end($days)] : null) : [$from, $to];
    }

    /** 직원 목록에 붙일 구분, 앞으로 바뀔 구분, 도급 단가테이블에 있는지, 고르기 전이면 제안 @return array<int, array> */
    public static function view(array $users, array $profiles): array
    {
        $today = date('Y-m-d');
        $firms = self::firms();
        $names = array_column($firms, 'name', 'id');
        $tables = (new OutsourceController())->tables(date('Y-m'));
        $norm = fn(?string $s) => Affiliation::key((string)$s);
        $last = [];
        try {
            foreach (Db::all('SELECT worker_key, company FROM attendance_scans WHERE removed_at IS NULL AND work_date >= ? ORDER BY work_date, scanned_at', [date('Y-m-d', strtotime('-60 day'))]) as $s) {
                $last[$s['worker_key']] = trim((string)$s['company']);
            }
        } catch (\PDOException $e) {
            // 근태 표가 없어도 목록은 열려야 함
        }
        $out = [];
        foreach ($users as $id => $u) {
            $rows = self::all()[$id] ?? [];
            $label = fn(?array $g) => $g ? ['kind' => $g['kind'], 'firm_id' => $g['firm_id'], 'firm' => $names[$g['firm_id'] ?? 0] ?? null, 'from_on' => $g['from_on'] === self::FIRST ? null : $g['from_on']] : null;
            $now = self::at($rows, $today);
            $later = array_values(array_filter($rows, fn($r) => $r['from_on'] > $today));
            $key = PunchController::workerKey($u);
            $in = $tables[$key] ?? [];
            $guess = null;
            if (!$now && empty($profiles[$id])) {
                $here = array_values(array_filter($in, fn($t) => !$t['left_on'] || $t['left_on'] >= $today));
                if ($here) {
                    $guess = ['kind' => 'outsource', 'firm_id' => $here[0]['firm_id'], 'why' => $here[0]['firm'] . ' 단가테이블에 있음'];
                } elseif (isset($last[$key])) {
                    if (in_array($last[$key], ['', '없음'], true)) {
                        $guess = ['kind' => 'labor', 'firm_id' => null, 'why' => '출퇴근 소속 없음'];
                    }
                    foreach ($firms as $f) {
                        if ($norm($f['scan_name'] ?: $f['name']) === $norm($last[$key])) {
                            $guess = ['kind' => 'outsource', 'firm_id' => $f['id'], 'why' => '출퇴근 소속 ' . $last[$key]];
                        }
                    }
                }
            }
            $out[$id] = ['group' => $label($now), 'next' => $label(end($later) ?: null), 'tables' => $in, 'guess' => $guess];
        }
        return $out;
    }

    /** 도급사 목록 (급여 관리에서 고르기) @return array [{id, name, scan_name, active}] */
    public static function firms(): array
    {
        try {
            return array_map(fn($f) => ['id' => (int)$f['id'], 'name' => $f['name'], 'scan_name' => $f['scan_name'], 'active' => (int)$f['active']], Db::all('SELECT id, name, scan_name, active FROM outsource_firms ORDER BY active DESC, name'));
        } catch (\PDOException $e) {
            return [];
        }
    }

    /**
     * 여러 명의 구분을 정함.
     * @param array $users 고른 직원 @param ?string $from 이 날부터. null 이면 처음부터 @param string $ym 도급사: 도급비를 계산할 첫 달 (날짜를 고르면 그 달)
     * @return string[] 저장하면서 같이 바뀐 것
     */
    public static function save(array $users, string $kind, ?int $firmId, ?string $from, string $ym): array
    {
        try {
            Db::value('SELECT 1 FROM staff_groups LIMIT 1');
        } catch (\PDOException $e) {
            throw new HttpException(503, '직원 구분을 저장할 표가 아직 없습니다. setup.php 로 DB 업데이트(131)를 먼저 실행해 주세요.');
        }
        if (!isset(self::KINDS[$kind])) {
            throw HttpException::validation(['kind' => '구분을 골라 주세요.']);
        }
        $firm = null;
        if ($kind === 'outsource') {
            $firm = array_column(self::firms(), null, 'id')[$firmId ?? 0] ?? null;
            if (!$firm) {
                throw HttpException::validation(['firm_id' => '도급사를 골라 주세요.']);
            }
        }
        $out = new OutsourceController();
        $notes = [];
        Db::transaction(function () use ($users, $kind, $firm, $from, $ym, $out, &$notes) {
            foreach ($users as $u) {
                $id = (int)$u['id'];
                $on = $from ?? self::FIRST;
                $key = PunchController::workerKey($u);
                $name = PunchController::workerName($u);
                self::free($id, $key, $u['name'], $kind, $on);
                if ($end = $out->endRates($key, $u['name'], $from, $firm['id'] ?? null)) {
                    $notes[] = "{$u['name']}: " . implode(', ', $end) . " 단가테이블에 퇴사일 " . date('Y-m-d', strtotime("$from -1 day")) . '을 넣었습니다';
                }
                if ($firm && $out->place($firm['id'], $key, $name, $from, $ym)) {
                    $notes[] = "{$u['name']}: {$firm['name']} 단가테이블에 피커, 공통 단가로 넣었습니다";
                }
                Db::query('DELETE FROM staff_groups WHERE user_id = ? AND from_on >= ?', [$id, $on]);
                Db::insert('staff_groups', ['user_id' => $id, 'from_on' => $on, 'kind' => $kind, 'firm_id' => $firm['id'] ?? null, 'updated_by' => Auth::id()]);
                Audit::log('payroll', 'group', $id, 'update', ['kind' => $kind, 'firm_id' => $firm['id'] ?? null, 'from_on' => $from]);
            }
        });
        self::$rows = null;
        return $notes;
    }

    /** 바꾸는 날 뒤로 이미 확정한 금액이 있으면 두 번 지급되므로 막음 */
    private static function free(int $id, string $key, string $name, string $kind, string $on): void
    {
        if ($kind !== 'own') {
            $s = Db::one('SELECT period_from, period_to FROM payroll_slips WHERE user_id = ? AND result IS NOT NULL AND period_to >= ? ORDER BY period_to DESC LIMIT 1', [$id, $on]);
            if ($s) {
                throw new HttpException(409, "$name 직원은 {$s['period_from']}~{$s['period_to']} 급여를 확정했습니다. 두 번 지급되지 않게 그 다음 날부터로 골라 주세요.");
            }
        }
        if ($kind !== 'labor') {
            foreach (Db::all('SELECT ym, result FROM labor_months WHERE result IS NOT NULL AND ym >= ? ORDER BY ym DESC', [substr($on, 0, 7)]) as $m) {
                foreach (json_decode($m['result'], true)['list'] ?? [] as $x) {
                    if ((string)$x['key'] === $key && $x['date'] >= $on && $x['days'] > 0) {
                        throw new HttpException(409, "$name 직원은 {$m['ym']} 임시직 관리에서 확정했습니다. 그 다음 달부터로 고르거나 확정을 풀고 바꿔 주세요.");
                    }
                }
            }
        }
    }
}
