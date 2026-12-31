<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;
use App\Modules\Attendance\AttendanceController;
use App\Modules\Attendance\Fixes;
use App\Modules\Attendance\Judge;
use App\Modules\Attendance\Overtime;
use App\Modules\Core\Affiliation;
use App\Modules\Outsource\LaborController;
use App\Modules\Profit\ProfitController;

/**
 * 고정비 관리 > 식대 맞춰 보기 (12-31 사용자): 식대 정산서의 날짜별 식수 ↔ 그 센터의 근태 출근 인원.
 *  - 외국인 임시직은 식사를 제공하지 않아 뺌. 누가 임시직인지는 임시직 관리와 같은 기준
 *  - 근태를 찍지 않는데 식사하는 사람은 화면에서 인원수로 더함
 */
class FixedMeals
{
    /** 점심을 먹은 것으로 보는 사람: 12시까지 출근했고 12시 30분 전에 퇴근하지 않음 */
    private const LUNCH = [720, 750];
    private const MEALS = ['breakfast', 'lunch', 'dinner', 'night'];

    /** {centers, off: [쉬는 날], today, people: [{d, group: eat|labor|late|early, name, company, in, out}]}. 이름은 근태를 볼 수 있는 직원에게만 */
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
        $labor = (new LaborController())->isLabor(substr($from, 0, 7));
        $names = Auth::can('attendance.view');
        $staff = $names ? Affiliation::byWorker() : [];
        $min = fn(?string $t): ?int => $t === null ? null : (int)substr($t, 0, -3) * 60 + (int)substr($t, -2);
        foreach ($group as $list) {
            $x = Judge::day($list, $grace, time());
            if ((string)$x['center'] !== $center) {
                continue;
            }
            [$in, $out] = [$min($x['in']), $min($x['out'])];
            $g = $labor($x['key'], $x['date'], $x['company']) ? 'labor' : ($in !== null && $in > self::LUNCH[0] ? 'late' : ($out !== null && $out < self::LUNCH[1] ? 'early' : 'eat'));
            $people[] = ['d' => (int)substr($x['date'], 8), 'group' => $g]
                + ($names ? ['name' => $x['worker'], 'company' => array_key_exists($x['key'], $staff) ? $staff[$x['key']] : Affiliation::shown($x['company']), 'in' => $x['in'], 'out' => $x['out']] : []);
        }
        $holidays = Overtime::holidays();
        $off = [];
        for ($d = $from; $d <= $to; $d = date('Y-m-d', strtotime("$d +1 day"))) {
            Overtime::isOff($d, $holidays) && $off[] = (int)substr($d, 8);
        }
        $centers = array_values(array_unique(array_filter([...array_column($scans, 'center'), ...array_column(Db::all('SELECT name FROM attendance_sites WHERE active = 1'), 'name')])));
        sort($centers);
        return ['ym' => $ym, 'center' => $center, 'centers' => $centers, 'off' => $off, 'today' => date('Y-m-d'), 'names' => $names, 'people' => $people];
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
        $rule = ['center' => is_string($r['center'] ?? null) ? mb_substr(trim($r['center']), 0, 100) : '', 'extra' => $int($r['extra'] ?? 0, 999) ?? 0, 'labor' => empty($r['labor']) ? 0 : 1];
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
