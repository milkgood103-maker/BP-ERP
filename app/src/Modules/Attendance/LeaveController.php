<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Outsource\OutsourceController;
use App\Modules\Payroll\Groups;
use App\Modules\Payroll\Profile;

/**
 * 연차·휴가 신청 → 수석·대표 승인 (추가 근무와 같은 규칙). 승인한 유급휴가는 급여의 유급일로 들어감
 * 대상은 정규직과 도급사 직원 (12-29 사용자). 임시직·외국인 임시직은 신청도 계산도 하지 않음.
 * 도급사 직원의 연차는 도급 관리에서 고른 연차와 합치고, 직원 등록이 없는 사람도 단가테이블에서 찾아 보여 줌
 */
class LeaveController
{
    public const KINDS = ['annual' => '연차', 'half' => '반차', 'paid' => '유급휴가', 'unpaid' => '무급휴가'];
    private const BACK = 60;
    private const FOR = ['regular', 'outsource'];
    private const NOT_FOR = '연차·휴가는 정규직과 도급사 직원만 씁니다. 임시직과 외국인 임시직은 대상이 아닙니다.';

    public static function ready(): bool
    {
        static $ready = null;
        if ($ready === null) {
            try {
                Db::value('SELECT id FROM leave_requests LIMIT 1');
                $ready = true;
            } catch (\PDOException $e) {
                $ready = false; // setup.php(139) 전
            }
        }
        return $ready;
    }

    /** 급여 계산에 넣을 승인된 휴가 @return array<string,string> 날짜 → 종류 */
    public static function approved(int $userId): array
    {
        static $all = null;
        if ($all === null) {
            $all = [];
            foreach (self::ready() ? Db::all("SELECT user_id, kind, dates FROM leave_requests WHERE status = 'approved'") : [] as $r) {
                foreach (json_decode($r['dates'], true) ?: [] as $d) {
                    $all[(int)$r['user_id']][$d] = $r['kind'];
                }
            }
        }
        return $all[$userId] ?? [];
    }

    /**
     * 대시보드 주간 입출고에 보일 승인된 연차·휴가 (12-31 사용자). 사유와 유급·무급은 사생활이라 보내지 않음.
     * 도급사·임시직에게는 본인 것만 @return array<int, array{date: string, name: string, kind: string}>
     */
    public static function board(string $from, string $to): array
    {
        $me = Auth::user();
        if (!self::ready() || !Auth::isStaff($me)) {
            return [];
        }
        $own = in_array($me['role'], ['outsource', 'worker'], true) ? ' AND r.user_id = ' . (int)$me['id'] : '';
        $out = [];
        foreach (Db::all("SELECT r.kind, r.dates, u.name FROM leave_requests r JOIN users u ON u.id = r.user_id
            WHERE r.status = 'approved' AND u.active = 1 AND r.from_on <= ? AND r.to_on >= ?$own ORDER BY u.name, r.id", [$to, $from]) as $r) {
            foreach (json_decode($r['dates'], true) ?: [] as $d) {
                if ($d >= $from && $d <= $to) {
                    $out[] = ['date' => $d, 'name' => $r['name'], 'kind' => ['annual' => '연차', 'half' => '반차'][$r['kind']] ?? '휴가'];
                }
            }
        }
        return $out;
    }

    /**
     * 그날의 구분. 근무조와 같은 규칙(Shifts::kind)이고, 구분과 급여 설정이 모두 없으면 도급 단가테이블을 봄
     * @return array<int, ?string> 직원 번호 => regular, temp, outsource, 알 수 없으면 null
     */
    public static function kindsOf(array $users, string $day): array
    {
        $groups = $pays = $table = [];
        try {
            $groups = Groups::all();
            $pays = Profile::all();
            $table = (new OutsourceController())->leaves($day);
        } catch (\PDOException $e) {
            // 급여·도급 표 전에는 직급으로만
        }
        $out = [];
        foreach ($users as $u) {
            $id = (int)$u['id'];
            $pay = null;
            foreach ($pays[$id] ?? [] as $p) {
                if ($p['effective_on'] <= $day) {
                    $pay = $p['data']['kind'] ?? 'regular';
                    break;
                }
            }
            $group = Groups::at($groups[$id] ?? [], $day)['kind'] ?? ($pay === null && $table && isset($table[PunchController::workerKey($u)]) ? 'outsource' : null);
            $out[$id] = Shifts::kind($group, $pay, $u['role']);
        }
        return $out;
    }

    /** 오늘 연차·휴가를 쓰는 사람인지 (출퇴근 화면의 단추) */
    public static function covers(array $u): bool
    {
        return self::ready() && in_array(self::kindsOf([$u], date('Y-m-d'))[(int)$u['id']], self::FOR, true);
    }

    /** 메뉴를 볼 사람: 대상 직원과 승인·근태를 보는 사람 */
    public static function opens(array $u): bool
    {
        return in_array($u['role'], ['ceo', 'lead'], true) || Auth::can('attendance.view', $u) || self::covers($u);
    }

    /** 도급비 계산에 넣을 승인된 휴가. 반차는 나온 날이라 넣지 않음 @return array<string, array<string, string>> 근태 이름 키 => [날짜 => leave|absent] */
    public static function marks(): array
    {
        $out = [];
        foreach (Db::all("SELECT * FROM users WHERE role NOT IN ('carrier', 'customer')") as $u) {
            foreach (self::approved((int)$u['id']) as $d => $kind) {
                if ($kind !== 'half') {
                    $out[PunchController::workerKey($u)][$d] = $kind === 'unpaid' ? 'absent' : 'leave';
                }
            }
        }
        return $out;
    }

    /** 내가 승인할 신청 수 */
    public static function waiting(array $me): int
    {
        if (!self::ready() || !in_array($me['role'], ['ceo', 'lead'], true)) {
            return 0;
        }
        return (int)Db::value("SELECT COUNT(*) FROM leave_requests WHERE status = 'wait'" . ($me['role'] === 'lead' ? ' AND user_id <> ' . (int)$me['id'] : ''));
    }

    public function index(Request $req): array
    {
        $me = $this->me();
        $approver = in_array($me['role'], ['ceo', 'lead'], true);
        $all = $approver || Auth::can('attendance.view');
        $people = $all ? Overtime::people() : [$me];
        $hired = $this->hired();
        $today = date('Y-m-d');
        $kinds = self::kindsOf($people, $today);
        $unknown = array_values(array_map(fn($u) => $u['name'], array_filter($people, fn($u) => $kinds[(int)$u['id']] === null)));
        $people = array_values(array_filter($people, fn($u) => in_array($kinds[(int)$u['id']], self::FOR, true)));
        $firm = $this->table($today);
        $mine = $all ? '' : ' AND r.user_id = ' . (int)$me['id'];
        $list = [];
        foreach (Db::all("SELECT r.*, u.name, b.name AS by_name, d.name AS decided_name FROM leave_requests r JOIN users u ON u.id = r.user_id
            LEFT JOIN users b ON b.id = r.created_by LEFT JOIN users d ON d.id = r.decided_by WHERE (r.to_on >= ? OR r.status = 'wait')$mine ORDER BY r.from_on DESC, r.id DESC", [date('Y-m-d', strtotime('-13 month'))]) as $r) {
            $list[] = ['id' => (int)$r['id'], 'user_id' => (int)$r['user_id'], 'dates' => json_decode($r['dates'], true) ?: [], 'days' => (float)$r['days'], 'by' => (int)$r['created_by'] !== (int)$r['user_id'] ? $r['by_name'] : null, 'can_decide' => Overtime::canDecide($me, (int)$r['user_id'])]
                + array_intersect_key($r, array_flip(['name', 'kind', 'from_on', 'to_on', 'reason', 'status', 'answer', 'created_at', 'decided_name', 'decided_at']));
        }
        $adjusts = Db::all('SELECT r.*, u.name AS by_name FROM leave_adjusts r LEFT JOIN users u ON u.id = r.created_by ORDER BY r.on_date DESC, r.id DESC');
        $row = function (?array $u, ?array $t) use ($me, $kinds, $hired, $list, $adjusts, $today) {
            $id = $u ? (int)$u['id'] : null;
            $key = $u ? PunchController::workerKey($u) : $t['key'];
            $items = $id ? array_values(array_filter($list, fn($x) => $x['user_id'] === $id)) : [];
            if ($t) {
                // 신청으로 이미 센 날은 두 번 세지 않음
                $asked = array_merge([], ...array_column(array_filter($items, fn($x) => $x['status'] === 'approved'), 'dates'));
                $items[] = ['kind' => 'annual', 'status' => 'approved', 'dates' => array_values(array_diff($t['dates'], $asked))];
            }
            $mine = array_values(array_filter($adjusts, fn($a) => ($id && (int)$a['user_id'] === $id) || ($a['user_id'] === null && (string)$a['worker_key'] === (string)$key)));
            $on = $hired[$id ?? 0] ?? $t['hired_on'] ?? null;
            return ['user_id' => $id, 'key' => $id ? null : $key, 'name' => $u['name'] ?? $t['name'], 'kind' => $id ? $kinds[$id] : 'outsource', 'hired_on' => $on, 'can_edit' => Overtime::canDecide($me, $id ?? 0),
                'term' => LeaveCalc::balance($on, $today, $items, $mine),
                'adjusts' => array_map(fn($a) => ['id' => (int)$a['id'], 'on_date' => $a['on_date'], 'days' => (float)$a['days'], 'memo' => $a['memo'], 'by' => $a['by_name']], $mine)];
        };
        $balances = [];
        foreach ($people as $u) {
            $key = PunchController::workerKey($u);
            $balances[] = $row($u, $kinds[(int)$u['id']] === 'outsource' ? $firm[$key] ?? null : null);
        }
        if ($all) {
            // 단가테이블에만 있는 사람. 계정이 있는 사람은 위에서 구분대로 이미 나왔거나 빠졌음
            foreach (Db::all("SELECT * FROM users WHERE role NOT IN ('carrier', 'customer')") as $u) {
                if (empty($u['no_login']) && $u['active']) {
                    unset($firm[PunchController::workerKey($u)]);
                }
            }
            foreach ($firm as $t) {
                $balances[] = $row(null, $t);
            }
        }
        return ['me' => (int)$me['id'], 'role' => $me['role'], 'approver' => $approver, 'all' => $all, 'able' => in_array($me['id'], array_column($balances, 'user_id')), 'today' => $today, 'kinds' => self::KINDS, 'items' => $list, 'balances' => $balances, 'unknown' => $unknown,
            'holidays' => array_keys(Overtime::holidays())];
    }

    public function create(Request $req): array
    {
        $me = $this->me();
        $in = $req->input();
        $id = Input::int($in, 'user_id') ?: (int)$me['id'];
        if ($id !== (int)$me['id'] && (!Overtime::canDecide($me, $id) || !in_array($id, array_map(fn($u) => (int)$u['id'], Overtime::people()), true))) {
            throw new HttpException(403, '다른 직원의 휴가는 수석이나 대표만 넣을 수 있습니다.');
        }
        $err = [];
        $kind = (string)($in['kind'] ?? '');
        if (!isset(self::KINDS[$kind])) {
            $err['kind'] = '종류를 골라 주세요.';
        }
        $from = self::day($in, 'from');
        $to = $kind === 'half' ? $from : (self::day($in, 'to') ?? $from);
        if ($from === null) {
            $err['from'] = '날짜를 골라 주세요.';
        } elseif ($from < date('Y-m-d', strtotime('-' . self::BACK . ' day')) || $to > date('Y-m-d', strtotime('+1 year'))) {
            $err['from'] = '지난 ' . self::BACK . '일부터 앞으로 1년까지만 넣을 수 있습니다.';
        } elseif ($to < $from) {
            $err['to'] = '끝나는 날은 시작하는 날보다 뒤여야 합니다.';
        } elseif (strtotime($to) - strtotime($from) > 45 * 86400) {
            $err['to'] = '한 번에 45일까지만 넣을 수 있습니다.';
        } elseif (!($dates = LeaveCalc::dates($from, $to, Overtime::holidays()))) {
            $err['from'] = '고른 날이 모두 주말이나 휴무일입니다.';
        }
        $reason = Input::str($in, 'reason', 300);
        if (in_array($kind, ['paid', 'unpaid'], true) && $reason === null) {
            $err['reason'] = '사유를 적어 주세요. 예: 결혼, 가족상';
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        self::target($id, $dates);
        $approve = Input::bool($in, 'approve') && Overtime::canDecide($me, $id);
        if ($approve) {
            self::notConfirmed($id, $dates);
        }
        $new = Db::transaction(function () use ($me, $id, $kind, $from, $to, $dates, $reason, $approve) {
            Db::one('SELECT id FROM users WHERE id = ? FOR UPDATE', [$id]);
            foreach (Db::all("SELECT dates FROM leave_requests WHERE user_id = ? AND status IN ('wait', 'approved') AND from_on <= ? AND to_on >= ?", [$id, $to, $from]) as $r) {
                if (array_intersect(json_decode($r['dates'], true) ?: [], $dates)) {
                    throw new HttpException(409, '같은 날의 휴가 신청이 이미 있습니다.');
                }
            }
            $new = Db::insert('leave_requests', ['user_id' => $id, 'kind' => $kind, 'from_on' => $from, 'to_on' => $to, 'dates' => json_encode($dates), 'days' => $kind === 'half' ? 0.5 : count($dates), 'reason' => $reason, 'created_by' => $me['id']]
                + ($approve ? ['status' => 'approved', 'decided_by' => $me['id'], 'decided_at' => date('Y-m-d H:i:s')] : []));
            Audit::log('attendance', 'leave', $new, $approve ? 'approve' : 'create', ['user_id' => $id, 'kind' => $kind, 'from' => $from, 'to' => $to]);
            return $new;
        });
        return ['id' => $new, 'status' => $approve ? 'approved' : 'wait'];
    }

    /** approve 승인 / reject 반려 / revoke 승인 취소 / cancel 신청한 사람이 거둠 */
    public function decide(Request $req): array
    {
        $me = $this->me();
        $do = (string)$req->get('action', '');
        [$from, $to] = ['approve' => ['wait', 'approved'], 'reject' => ['wait', 'rejected'], 'revoke' => ['approved', 'rejected'], 'cancel' => ['wait', 'canceled']][$do] ?? throw new HttpException(422, '처리할 내용을 골라 주세요.');
        $answer = Input::str($req->input(), 'answer', 300);
        if (in_array($do, ['reject', 'revoke'], true) && !$answer) {
            throw HttpException::validation(['answer' => '직원이 볼 사유를 적어 주세요.']);
        }
        Db::transaction(function () use ($req, $me, $do, $from, $to, $answer) {
            $r = Db::one('SELECT * FROM leave_requests WHERE id = ? FOR UPDATE', [$req->id()]);
            if (!$r || ($do === 'cancel' && (int)$r['user_id'] !== (int)$me['id'])) {
                throw new HttpException(404, '없는 신청입니다.');
            }
            if ($do !== 'cancel' && !Overtime::canDecide($me, (int)$r['user_id'])) {
                throw new HttpException(403, $me['role'] === 'lead' ? '본인 신청은 다른 수석이나 대표가 승인해야 합니다.' : '승인은 수석이나 대표만 할 수 있습니다.');
            }
            if ($r['status'] !== $from) {
                throw new HttpException(409, '이미 처리한 신청입니다. 새로고침해 주세요.');
            }
            if (in_array($do, ['approve', 'revoke'], true)) {
                $dates = json_decode($r['dates'], true) ?: [];
                if ($do === 'approve') {
                    self::target((int)$r['user_id'], $dates);
                }
                self::notConfirmed((int)$r['user_id'], $dates);
            }
            Db::update('leave_requests', ['status' => $to, 'answer' => $answer, 'decided_by' => $me['id'], 'decided_at' => date('Y-m-d H:i:s')], (int)$r['id']);
            Audit::log('attendance', 'leave', (int)$r['id'], $do, ['user_id' => (int)$r['user_id'], 'from' => $r['from_on'], 'to' => $r['to_on']]);
        });
        return ['ok' => true];
    }

    /** 날수 고치기: ERP 를 쓰기 전에 쓴 날(-), 더 준 날(+) */
    public function adjust(Request $req): array
    {
        $me = $this->me();
        $in = $req->input();
        $id = (int)Input::int($in, 'user_id');
        $key = $id ? null : Input::str($in, 'key', 80); // 단가테이블에만 있는 도급사 직원
        if (!Overtime::canDecide($me, $id) || ($key === null && !Db::value("SELECT id FROM users WHERE id = ? AND role NOT IN ('carrier', 'customer')", [$id]))) {
            throw new HttpException(403, '다른 직원의 연차만 수석이나 대표가 고칠 수 있습니다.');
        }
        if ($key !== null && !isset($this->table(date('Y-m-d'))[$key])) {
            throw new HttpException(404, '도급 관리의 단가테이블에 없는 사람입니다.');
        }
        if ($id) {
            self::target($id, [date('Y-m-d')]);
        }
        $err = [];
        $days = Input::num($in, 'days');
        if (!$days || abs($days) > 40 || fmod($days * 2, 1.0) != 0) {
            $err['days'] = '0.5일 단위로 적어 주세요. 이미 쓴 날은 -3처럼 적습니다.';
        }
        $on = self::day($in, 'on_date');
        if ($on === null) {
            $err['on_date'] = '날짜를 골라 주세요.';
        }
        $memo = Input::str($in, 'memo', 200);
        if ($memo === null) {
            $err['memo'] = '까닭을 적어 주세요.';
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        $data = ($id ? ['user_id' => $id] : ['user_id' => null, 'worker_key' => $key]) + ['on_date' => $on, 'days' => $days, 'memo' => $memo, 'created_by' => $me['id']];
        $new = Db::insert('leave_adjusts', $data);
        Audit::log('attendance', 'leave_adjust', $new, 'create', $data);
        return ['id' => $new];
    }

    public function dropAdjust(Request $req): array
    {
        $me = $this->me();
        $r = Db::one('SELECT * FROM leave_adjusts WHERE id = ?', [$req->id()]);
        if (!$r || !Overtime::canDecide($me, (int)$r['user_id'])) {
            throw new HttpException(404, '없는 기록입니다.');
        }
        Db::query('DELETE FROM leave_adjusts WHERE id = ?', [$r['id']]);
        Audit::log('attendance', 'leave_adjust', (int)$r['id'], 'delete', $r);
        return ['ok' => true];
    }

    // ───────── 도우미 ─────────

    /** 입사일: 직원 등록, 없으면 급여 설정 @return array<int,string> */
    private function hired(): array
    {
        $out = [];
        try {
            foreach (Profile::all() as $id => $list) {
                foreach ($list as $p) { // 최근 설정부터
                    if (!empty($p['data']['hired_on'])) {
                        $out[(int)$id] = $p['data']['hired_on'];
                        break;
                    }
                }
            }
        } catch (\PDOException $e) {
            // 급여 표(090) 전
        }
        foreach (Db::all('SELECT id, hired_on FROM users WHERE hired_on IS NOT NULL') as $u) {
            $out[(int)$u['id']] = $u['hired_on'];
        }
        return $out;
    }

    /** 도급 단가테이블의 사람과 도급 관리에서 고른 연차 @return array<string, array> */
    private function table(string $day): array
    {
        try {
            return (new OutsourceController())->leaves($day);
        } catch (\PDOException $e) {
            return []; // 도급 표(100) 전
        }
    }

    /** 쉬는 날에 정규직이나 도급사 직원이어야 함 */
    private static function target(int $userId, array $dates): void
    {
        $u = Db::one('SELECT * FROM users WHERE id = ?', [$userId]);
        foreach ($u && $dates ? array_unique([min($dates), max($dates)]) : [] as $d) {
            $kind = self::kindsOf([$u], $d)[$userId];
            if ($kind === null) {
                throw new HttpException(409, $u['name'] . ' 직원의 구분을 몰라 연차 대상인지 알 수 없습니다. 급여 관리에서 직원 구분을 먼저 골라 주세요.');
            }
            if (!in_array($kind, self::FOR, true)) {
                throw new HttpException(409, self::NOT_FOR);
            }
        }
    }

    /** 확정한 급여와 도급비는 바뀌지 않으므로 그 기간의 승인·승인 취소를 막음 */
    private static function notConfirmed(int $userId, array $dates): void
    {
        foreach ($dates as $d) {
            OvertimeController::notConfirmed($userId, $d);
        }
        try {
            $done = (new OutsourceController())->confirmed(array_unique(array_map(fn($d) => substr($d, 0, 7), $dates)));
        } catch (\PDOException $e) {
            return;
        }
        if ($done && in_array(PunchController::workerKey(Db::one('SELECT * FROM users WHERE id = ?', [$userId])), $done, true)) {
            throw new HttpException(409, '이 날이 든 달의 도급비를 이미 확정했습니다. 도급 관리에서 확정을 푼 뒤 처리하고 다시 확정해 주세요.');
        }
    }

    private static function day(array $in, string $k): ?string
    {
        $v = Input::str($in, $k, 10);
        return $v !== null && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $v, $m) && checkdate((int)$m[2], (int)$m[3], (int)$m[1]) ? $v : null;
    }

    private function me(): array
    {
        if (!self::ready()) {
            throw new HttpException(503, '연차 신청 준비가 아직 끝나지 않았습니다. setup.php 로 DB 업데이트(139)를 먼저 실행해 주세요.');
        }
        $u = Auth::user();
        if (!Auth::isStaff($u)) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        return $u;
    }
}
