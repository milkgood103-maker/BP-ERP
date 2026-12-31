<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;
use App\Modules\Attendance\AttendanceController;
use App\Modules\Attendance\Hours;
use App\Modules\Attendance\LeaveController;
use App\Modules\Attendance\Fixes;
use App\Modules\Attendance\Judge;
use App\Modules\Attendance\Overtime;
use App\Modules\Attendance\PunchController;
use App\Modules\Core\Affiliation;
use App\Modules\Outsource\LaborController;
use App\Modules\Outsource\OutsourceController;
use App\Modules\Payroll\Groups;
use App\Modules\Profit\ProfitController;

/**
 * 고정비 관리 > 식대 맞춰 보기 (12-31 사용자): 식대 정산서의 날짜별 식수 ↔ 그 센터의 근태 출근 인원.
 *  - 구분은 정규직·도급사·내국인 임시직·외국인 임시직·야간 임시직. 외국인·야간 임시직은 식수 대상이 아님
 *  - 토·일·공휴일은 식수를 신청하지 않음 (화면의 계산에서 0으로 봄)
 *  - 근태를 찍지 않는데 식사하는 사람은 화면에서 인원수로 더함
 */
class FixedMeals
{
    /** 점심을 먹은 것으로 보는 사람: 12시까지 출근했고 12시 30분 전에 퇴근하지 않음 */
    private const LUNCH = [720, 750];
    public const KINDS = ['regular' => '정규직', 'outsource' => '도급사', 'temp' => '내국인 임시직', 'foreign' => '외국인 임시직', 'night' => '야간 임시직'];
    /** 식수 대상이 아닌 구분 (12-31 사용자) */
    private const NO_MEAL = ['foreign', 'night'];
    private const MEALS = ['breakfast', 'lunch', 'dinner', 'night'];

    /** {centers, off: [쉬는 날], today, people: [{d, kind: KINDS|unknown, eat, why: ''|late|early, key, name, in, out, by: 구분을 정한 근거}]}. 이름은 근태를 볼 수 있는 직원에게만 */
    public function people(Request $req): array
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        $ym = ProfitController::ym((string)$req->query('ym', ''));
        $center = trim((string)$req->query('center', ''));
        [$from, $to] = ["$ym-01", date('Y-m-t', strtotime("$ym-01"))];
        $scans = $group = $people = [];
        try {
            $scans = Db::all('SELECT * FROM attendance_scans WHERE work_date BETWEEN ? AND ? AND removed_at IS NULL ORDER BY work_date, scanned_at', [$from, $to]);
        } catch (\PDOException $e) {
            throw new HttpException(409, '근태 관리를 먼저 준비해 주세요.');
        }
        foreach (Fixes::apply($scans, $from, $to) as $s) {
            $group[$s['work_date'] . '|' . $s['worker_key']][] = $s;
        }
        $grace = AttendanceController::graceSet();
        $kind = self::kinds($from, $to);
        $names = Auth::can('attendance.view');
        $min = fn(?string $t): ?int => $t === null ? null : (int)substr($t, 0, -3) * 60 + (int)substr($t, -2);
        foreach ($group as $list) {
            $x = Judge::day($list, $grace, time());
            if ((string)$x['center'] !== $center) {
                continue;
            }
            [$in, $out] = [$min($x['in']), $min($x['out'])];
            $why = $in !== null && $in > self::LUNCH[0] ? 'late' : ($out !== null && $out < self::LUNCH[1] ? 'early' : '');
            [$k, $by] = $kind($x['key'], $x['date'], $x['company'], $x['shift'], $in);
            $people[] = ['d' => (int)substr($x['date'], 8), 'kind' => $k, 'eat' => $why === '' && !in_array($k, self::NO_MEAL, true), 'why' => $why]
                + ($names ? ['key' => $x['key'], 'name' => $x['worker'], 'in' => $x['in'], 'out' => $x['out'], 'by' => $by] : []);
        }
        $holidays = Overtime::holidays();
        $off = [];
        for ($d = $from; $d <= $to; $d = date('Y-m-d', strtotime("$d +1 day"))) {
            Overtime::isOff($d, $holidays) && $off[] = (int)substr($d, 8);
        }
        $centers = array_values(array_unique(array_filter([...array_column($scans, 'center'), ...array_column(Db::all('SELECT name FROM attendance_sites WHERE active = 1'), 'name')])));
        sort($centers);
        return ['ym' => $ym, 'center' => $center, 'centers' => $centers, 'off' => $off, 'today' => date('Y-m-d'), 'names' => $names, 'can_pick' => $names && Auth::can('fixed.edit'), 'people' => $people];
    }

    /**
     * 그날의 구분과 근거. 순서: 이 화면에서 고른 것 → 외국인 임시직(급여 관리의 직원 구분, 임시직 관리) → 직원 구분·급여 설정·도급 단가테이블·직급(연차와 같은 규칙) → 출퇴근 소속이 도급사 이름.
     * 임시직이 저녁 근무이면 야간 임시직: 직원마다 정한 근무시간이 먼저, 없으면 오후에 시작하는 근무조이거나 12시 뒤에 출근한 날
     */
    private static function kinds(string $from, string $to): callable
    {
        $labor = (new LaborController())->isLabor(substr($from, 0, 7));
        $pick = $users = $tables = $firms = [];
        try {
            $pick = array_column(Db::all('SELECT worker_key, kind FROM meal_kinds'), 'kind', 'worker_key');
        } catch (\PDOException $e) { // 업데이트 190 전
        }
        try {
            $tables = (new OutsourceController())->tables(substr($from, 0, 7));
            foreach (Groups::firms() as $f) {
                $firms[Affiliation::key($f['scan_name'] ?: $f['name'])] = true;
            }
        } catch (\PDOException $e) { // 도급 표가 없는 곳
        }
        foreach (Db::all("SELECT * FROM users WHERE role NOT IN ('carrier', 'customer') ORDER BY active, id") as $u) {
            $users[PunchController::workerKey($u)] = $u;
        }
        $hours = Hours::all();
        // 달의 첫날과 끝날의 구분이 같으면 그대로, 달 가운데 바뀐 사람만 날마다 봄
        $of = fn(string $day) => LeaveController::kindsOf(array_values($users), $day);
        [$first, $last] = $users ? [$of($from), $of($to)] : [[], []];
        $days = [];
        return function (string $key, string $date, ?string $company, ?string $shift, ?int $in) use ($labor, $pick, $users, $tables, $firms, $hours, $of, $first, $last, &$days): array {
            $by = '';
            if (isset($pick[$key])) {
                [$k, $by] = [$pick[$key], '이 화면에서 고름'];
            } elseif ($labor($key, $date, $company)) {
                [$k, $by] = ['foreign', isset($users[$key]) ? '직원 구분·임시직 관리' : '직원 등록 없음, 출퇴근 소속 없음'];
            } else {
                $k = null;
                if (isset($users[$key])) {
                    $id = (int)$users[$key]['id'];
                    $k = $first[$id] === $last[$id] ? $first[$id] : ($days[$date] ??= $of($date))[$id];
                    $by = '직원 구분·급여 설정·직급';
                }
                if ($k === null && (isset($tables[$key]) || isset($firms[Affiliation::key((string)$company)]))) {
                    [$k, $by] = ['outsource', isset($tables[$key]) ? '도급 단가테이블' : '출퇴근 소속'];
                }
            }
            if ($k === 'temp') {
                $h = Hours::on($hours[$key] ?? [], $date);
                $start = $h ? $h[0] : (preg_match('/^(\d+):(\d+)~/', (string)$shift, $m) ? $m[1] * 60 + $m[2] : null);
                if ($start !== null && $start >= self::LUNCH[0] || !$h && $in !== null && $in > self::LUNCH[0]) {
                    $k = 'night';
                }
            }
            return $k === null ? ['unknown', '직원 구분이 없음'] : [$k, $by];
        };
    }

    /** {key, kind} 구분을 직접 고름. kind 가 비면 자동으로 되돌림. 모든 달에 같이 쓰임 */
    public function pick(Request $req): array
    {
        if (!Auth::isInternal() || !Auth::can('attendance.view')) {
            throw new HttpException(403, '직원 구분은 근태를 볼 수 있는 직원만 고칩니다.');
        }
        $in = $req->input();
        $key = is_string($in['key'] ?? null) ? $in['key'] : '';
        $kind = is_string($in['kind'] ?? null) ? $in['kind'] : '';
        if ($key === '' || !Db::value('SELECT 1 FROM attendance_scans WHERE worker_key = ? LIMIT 1', [$key]) || ($kind !== '' && !isset(self::KINDS[$kind]))) {
            throw new HttpException(422, '직원과 구분을 다시 골라 주세요.');
        }
        try {
            $before = Db::value('SELECT kind FROM meal_kinds WHERE worker_key = ?', [$key]) ?: null;
        } catch (\PDOException $e) {
            throw new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.');
        }
        Db::transaction(function () use ($key, $kind, $before) {
            Db::query('DELETE FROM meal_kinds WHERE worker_key = ?', [$key]);
            if ($kind !== '') {
                Db::query('INSERT INTO meal_kinds (worker_key, kind, updated_by) VALUES (?, ?, ?)', [$key, $kind, Auth::id()]);
            }
            Audit::log('settlement', 'meal_kind', 0, 'update', ['worker' => $key, 'kind' => [$before, $kind ?: null]]);
        });
        return ['ok' => true];
    }

    /** 저장할 모양으로. 숫자와 센터 이름만 남김 */
    public static function clean($in, string $ym): ?string
    {
        if (!is_array($in)) {
            return null;
        }
        $int = fn($v, int $max) => (is_int($v) || (is_float($v) && floor($v) === $v)) && $v >= 0 && $v <= $max ? (int)$v : null;
        $day = fn($d) => ctype_digit((string)$d) && checkdate((int)substr($ym, 5), (int)$d, (int)substr($ym, 0, 4));
        $s = is_array($in['stmt'] ?? null) ? $in['stmt'] : [];
        $days = $adj = [];
        foreach (is_array($s['days'] ?? null) ? $s['days'] : [] as $d => $x) {
            if ($day($d) && is_array($x)) {
                $n = [];
                foreach (self::MEALS as $k) {
                    $n[$k] = $int($x[$k] ?? 0, 9999) ?? throw new HttpException(422, '식대 정산서를 다시 읽어 주세요.');
                }
                $days[(int)$d] = array_filter($n) + ['price' => $int($x['price'] ?? 0, 9999999) ?? 0];
            }
        }
        foreach (is_array($in['adj'] ?? null) ? $in['adj'] : [] as $d => $n) {
            if ($day($d) && $int($n, 999) !== null) {
                $adj[(int)$d] = (int)$n;
            }
        }
        $r = is_array($in['rule'] ?? null) ? $in['rule'] : [];
        $rule = ['center' => is_string($r['center'] ?? null) ? mb_substr(trim($r['center']), 0, 100) : '', 'extra' => $int($r['extra'] ?? 0, 999) ?? 0];
        ksort($days);
        $stmt = $days ? ['days' => (object)$days] + array_map(fn($k) => $int($s[$k] ?? null, 999999999999), ['supply' => 'supply', 'vat' => 'vat', 'total' => 'total']) : null;
        return json_encode(['stmt' => $stmt, 'rule' => $rule, 'adj' => (object)$adj], JSON_UNESCAPED_UNICODE);
    }

    /** 새 달의 처음 값: 이 업체에서 마지막으로 쓴 센터와 인원 */
    public static function lastRule(int $pid, string $ym): ?array
    {
        $m = Db::value('SELECT meals FROM fixed_cost_bills WHERE partner_id = ? AND ym < ? AND meals IS NOT NULL ORDER BY ym DESC LIMIT 1', [$pid, $ym]);
        return $m ? json_decode((string)$m, true)['rule'] ?? null : null;
    }
}
