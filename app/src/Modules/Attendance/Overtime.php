<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

use App\Core\Auth;
use App\Core\Db;
use App\Modules\Payroll\Settings;

/**
 * 승인된 추가 근무를 근태 판정(Judge::day)에 넘겨 주는 곳.
 * 적용 시작일(overtime_from)부터, ERP 에 로그인하는 우리 직원만 승인된 것만 계산. 도급·임시직은 앱 계정 없이 설문으로 찍으므로 지금 방식 그대로
 */
class Overtime
{
    private ?string $start = null;
    /** @var array<string, true> 규칙을 적용하는 직원 (worker_key) */
    private array $staff = [];
    /** @var array<string, array> "이름 키|날짜" => 승인된 [시작, 끝] 분 */
    private array $ok = [];
    private array $holidays = [];

    public static function ready(): bool
    {
        static $ready = null;
        if ($ready === null) {
            try {
                Db::value('SELECT id FROM overtime_requests LIMIT 1');
                $ready = true;
            } catch (\PDOException $e) {
                $ready = false; // setup.php 로 104 를 실행하기 전
            }
        }
        return $ready;
    }

    public static function start(): ?string
    {
        return Db::value("SELECT value FROM attendance_settings WHERE name = 'overtime_from'") ?: null;
    }

    public static function load(string $from, string $to): self
    {
        $o = new self();
        if (!self::ready()) {
            return $o;
        }
        $o->start = self::start();
        $rows = Db::all("SELECT user_id, work_date, from_min, to_min FROM overtime_requests WHERE status = 'approved' AND work_date BETWEEN ? AND ?", [$from, $to]);
        if (!$rows && ($o->start === null || $o->start > $to)) {
            return $o;
        }
        $keys = [];
        // 로그인을 끈 퇴사자도: 끄기 전에 승인한 추가 근무가 마지막 급여에서 빠지지 않게 (12-29)
        foreach (self::people(false) as $u) {
            $keys[(int)$u['id']] = PunchController::workerKey($u);
        }
        $o->staff = array_fill_keys($keys, true);
        foreach ($rows as $r) {
            if (isset($keys[(int)$r['user_id']])) {
                $o->ok[$keys[(int)$r['user_id']] . '|' . $r['work_date']][] = [(int)$r['from_min'], (int)$r['to_min']];
            }
        }
        $o->holidays = self::holidays();
        return $o;
    }

    /**
     * 일자별 현황에 보여 줄 추가 근무 신청 (12-28 사용자). 계산에는 쓰지 않음. 취소한 신청은 뺌
     * @return array<string, array<string, array>> 이름 키 => 날짜 => 신청 목록
     */
    public static function asks(string $from, string $to): array
    {
        $rows = self::ready() ? Db::all("SELECT r.*, d.name AS decided_name FROM overtime_requests r LEFT JOIN users d ON d.id = r.decided_by
            WHERE r.status <> 'canceled' AND r.work_date BETWEEN ? AND ? ORDER BY r.work_date, r.from_min, r.id", [$from, $to]) : [];
        if (!$rows) {
            return [];
        }
        $ids = array_values(array_unique(array_column($rows, 'user_id')));
        $keys = [];
        foreach (Db::all('SELECT * FROM users WHERE id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')', $ids) as $u) {
            $keys[(int)$u['id']] = PunchController::workerKey($u);
        }
        $me = Auth::user();
        $out = [];
        foreach ($rows as $r) {
            if (isset($keys[(int)$r['user_id']])) {
                $out[$keys[(int)$r['user_id']]][$r['work_date']][] = ['id' => (int)$r['id'], 'from' => Judge::hm((int)$r['from_min']), 'to' => Judge::hm((int)$r['to_min']), 'min' => (int)$r['to_min'] - (int)$r['from_min'],
                    'status' => $r['status'], 'reason' => $r['reason'], 'created_at' => $r['created_at'], 'by' => $r['decided_name'], 'at' => $r['decided_at'], 'answer' => $r['answer'], 'can' => $r['status'] === 'wait' && self::canDecide($me, (int)$r['user_id'])];
            }
        }
        return $out;
    }

    /** Judge::day 의 $rule */
    public function rule(string $key, string $date): array
    {
        return [
            'strict' => $this->start !== null && $date >= $this->start && isset($this->staff[$key]),
            'off' => self::isOff($date, $this->holidays),
            'ok' => $this->ok["$key|$date"] ?? [],
        ];
    }

    public static function isOff(string $date, array $holidays): bool
    {
        return date('N', strtotime($date)) >= 6 || isset($holidays[$date]);
    }

    /** 휴일은 급여 관리에 등록한 날 */
    public static function holidays(): array
    {
        try {
            return Settings::holidays();
        } catch (\PDOException $e) {
            return [];
        }
    }

    /** 신청할 수 있는 직원: 로그인하는 우리 직원 (외부 계정과 가입 전 등록만 한 직원은 빠짐) */
    public static function people(bool $active = true): array
    {
        return array_values(array_filter(
            Db::all('SELECT * FROM users WHERE ' . ($active ? 'active = 1 AND ' : '') . " role NOT IN ('carrier', 'customer') ORDER BY name"),
            fn($u) => empty($u['no_login'])
        ));
    }

    /** 승인할 수 있는지: 수석은 다른 사람 것, 대표는 모두 (수석 본인 것은 대표가) */
    public static function canDecide(array $me, int $applicant): bool
    {
        return $me['role'] === 'ceo' || ($me['role'] === 'lead' && (int)$me['id'] !== $applicant);
    }

    /** 이 사람이 처리해야 할 신청 수. 대표는 참조라서 수석 본인 신청만 셈 (수석이 없으면 모두) */
    public static function waiting(array $me): int
    {
        if (!self::ready() || !in_array($me['role'], ['ceo', 'lead'], true)) {
            return 0;
        }
        $sql = "SELECT COUNT(*) FROM overtime_requests r JOIN users u ON u.id = r.user_id WHERE r.status = 'wait'";
        if ($me['role'] === 'lead') {
            return (int)Db::value("$sql AND r.user_id <> ?", [$me['id']]);
        }
        $lead = Db::value("SELECT id FROM users WHERE role = 'lead' AND active = 1 LIMIT 1");
        return (int)Db::value($sql . ($lead ? " AND u.role IN ('lead', 'ceo')" : ''));
    }
}
