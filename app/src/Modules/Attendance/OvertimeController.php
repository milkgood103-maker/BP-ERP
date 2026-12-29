<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Core\SignupController;

/** 추가 근무·토요일(휴일) 근무 신청 (12-23 사용자: 신청 → 수석 승인, 대표 참조) */
class OvertimeController
{
    private const BACK = 60; // 뒤늦은 신청·승인도 받음 (승인 없이 한 근무도 수당을 줘야 할 수 있음)
    private const AHEAD = 31;

    public function index(Request $req): array
    {
        $me = $this->me();
        $approver = in_array($me['role'], ['ceo', 'lead'], true);
        $all = $approver || Auth::can('attendance.view');
        $since = date('Y-m-d', strtotime('-' . self::BACK . ' day'));
        $list = array_map(fn($r) => [
            'id' => (int)$r['id'], 'user_id' => (int)$r['user_id'], 'name' => $r['name'], 'date' => $r['work_date'], 'from' => Judge::hm((int)$r['from_min']), 'to' => Judge::hm((int)$r['to_min']),
            'reason' => $r['reason'], 'status' => $r['status'], 'answer' => $r['answer'], 'created_at' => $r['created_at'], 'by' => (int)$r['created_by'] !== (int)$r['user_id'] ? $r['by_name'] : null,
            'decided_by' => $r['decided_name'], 'decided_at' => $r['decided_at'], 'can_decide' => Overtime::canDecide($me, (int)$r['user_id']),
        ], Db::all("SELECT r.*, u.name, b.name AS by_name, d.name AS decided_name FROM overtime_requests r JOIN users u ON u.id = r.user_id
            LEFT JOIN users b ON b.id = r.created_by LEFT JOIN users d ON d.id = r.decided_by
            WHERE (r.work_date >= ? OR r.status = 'wait')" . ($all ? '' : ' AND r.user_id = ' . (int)$me['id']) . ' ORDER BY r.work_date DESC, r.from_min DESC, r.id DESC LIMIT 1000', [$since]));
        $people = Overtime::people();
        return [
            'me' => (int)$me['id'], 'role' => $me['role'], 'approver' => $approver, 'all' => $all, 'today' => date('Y-m-d'),
            'start' => Overtime::start(), 'can_set' => Auth::can('attendance.edit'),
            'people' => $approver ? array_map(fn($u) => ['id' => (int)$u['id'], 'name' => $u['name']], $people) : [],
            'items' => $list,
            'unapproved' => $this->unapproved($all ? $people : [$me], $since),
        ];
    }

    /** 메뉴 숫자 표시 */
    public function count(Request $req): array
    {
        return ['n' => Overtime::waiting(Auth::user()), 'leaves' => LeaveController::waiting(Auth::user()), 'newcomers' => Auth::can('users.manage') ? SignupController::newcomers() : 0];
    }

    public function create(Request $req): array
    {
        $me = $this->me();
        $in = $req->input();
        $id = Input::int($in, 'user_id') ?: (int)$me['id'];
        $behalf = $id !== (int)$me['id'];
        if ($behalf && (!Overtime::canDecide($me, $id) || !in_array($id, array_map(fn($u) => (int)$u['id'], Overtime::people()), true))) {
            throw new HttpException(403, '다른 직원의 근무는 수석이나 대표만 넣을 수 있습니다.');
        }
        $errors = [];
        $date = (string)Input::str($in, 'date', 10);
        if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $date, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
            $errors['date'] = '날짜를 골라 주세요.';
        } elseif ($date < date('Y-m-d', strtotime('-' . self::BACK . ' day')) || $date > date('Y-m-d', strtotime('+' . self::AHEAD . ' day'))) {
            $errors['date'] = '지난 ' . self::BACK . '일부터 앞으로 ' . self::AHEAD . '일까지만 신청할 수 있습니다.';
        }
        $t = [];
        foreach (['from' => '시작', 'to' => '끝'] as $k => $label) {
            if (preg_match('/^([01]\d|2[0-3]):([0-5]\d)$/', (string)Input::str($in, $k, 5), $m)) {
                $t[$k] = $m[1] * 60 + $m[2];
            } else {
                $errors[$k] = "$label 시각을 골라 주세요.";
            }
        }
        if (count($t) === 2) {
            if ($t['to'] <= $t['from']) {
                $t['to'] += 1440; // 자정을 넘김
            }
            if ($t['to'] - $t['from'] > 16 * 60) {
                $errors['to'] = '한 번에 16시간까지만 신청할 수 있습니다. 시작과 끝 시각을 확인해 주세요.';
            }
        }
        $reason = Input::str($in, 'reason', 300);
        if (!$reason) {
            $errors['reason'] = '사유를 적어 주세요.';
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
        $approve = Input::bool($in, 'approve') && Overtime::canDecide($me, $id);
        if ($approve) {
            self::notConfirmed($id, $date);
        }
        $new = Db::transaction(function () use ($me, $id, $date, $t, $reason, $approve) {
            Db::one('SELECT id FROM users WHERE id = ? FOR UPDATE', [$id]); // 두 번 눌러도 하나만
            if (Db::value("SELECT id FROM overtime_requests WHERE user_id = ? AND work_date = ? AND status IN ('wait', 'approved') AND from_min < ? AND to_min > ? LIMIT 1", [$id, $date, $t['to'], $t['from']])) {
                throw new HttpException(409, '같은 날 겹치는 시간의 신청이 이미 있습니다.');
            }
            $new = Db::insert('overtime_requests', ['user_id' => $id, 'work_date' => $date, 'from_min' => $t['from'], 'to_min' => $t['to'], 'reason' => $reason, 'created_by' => $me['id']]
                + ($approve ? ['status' => 'approved', 'decided_by' => $me['id'], 'decided_at' => date('Y-m-d H:i:s')] : []));
            Audit::log('attendance', 'overtime', $new, $approve ? 'approve' : 'create', ['user_id' => $id, 'date' => $date, 'from' => $t['from'], 'to' => $t['to']]);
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
            $r = Db::one('SELECT * FROM overtime_requests WHERE id = ? FOR UPDATE', [$req->id()]);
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
                self::notConfirmed((int)$r['user_id'], $r['work_date']);
            }
            Db::update('overtime_requests', ['status' => $to, 'answer' => $answer, 'decided_by' => $me['id'], 'decided_at' => date('Y-m-d H:i:s')], (int)$r['id']);
            Audit::log('attendance', 'overtime', (int)$r['id'], $do, ['user_id' => (int)$r['user_id'], 'date' => $r['work_date']]);
        });
        return ['ok' => true];
    }

    /** 이 날부터 승인된 것만 계산. 비우면 적용 안 함. 이미 지난 날이 갑자기 빠지지 않게 오늘부터만 */
    public function saveStart(Request $req): array
    {
        $this->me();
        $v = Input::str($req->input(), 'start', 10);
        $old = Overtime::start();
        if ($v !== null && $v !== $old && (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $v, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1]) || $v < date('Y-m-d'))) {
            throw HttpException::validation(['start' => '오늘이나 앞으로의 날짜를 골라 주세요.']);
        }
        Db::query("INSERT INTO attendance_settings (name, value) VALUES ('overtime_from', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [$v]);
        Audit::log('attendance', 'overtime_start', null, 'update', ['from' => $old, 'to' => $v]);
        return ['ok' => true];
    }

    /** 승인 없이 일한 시간. 적용 시작일 뒤, 신청을 기다리는 날은 빼고 */
    private function unapproved(array $people, string $since): array
    {
        $start = Overtime::start();
        $today = date('Y-m-d');
        if ($start === null || $start > $today) {
            return [];
        }
        $from = max($start, $since);
        $who = [];
        foreach ($people as $u) {
            $who[PunchController::workerKey($u)] = $u;
        }
        $wait = [];
        foreach (Db::all("SELECT user_id, work_date FROM overtime_requests WHERE status = 'wait' AND work_date >= ?", [$from]) as $r) {
            $wait[$r['user_id'] . '|' . $r['work_date']] = true;
        }
        $group = [];
        foreach (array_reverse(Fixes::apply(Db::all('SELECT * FROM attendance_scans WHERE work_date BETWEEN ? AND ? AND removed_at IS NULL ORDER BY work_date, scanned_at', [$from, $today]), $from, $today)) as $s) {
            if (isset($who[$s['worker_key']]) && !isset($wait[$who[$s['worker_key']]['id'] . '|' . $s['work_date']])) {
                $group[$s['work_date'] . '|' . $s['worker_key']][] = $s;
            }
        }
        $rules = Overtime::load($from, $today);
        $grace = AttendanceController::graceSet();
        $out = [];
        foreach ($group as $scans) {
            [$key, $date] = [$scans[0]['worker_key'], $scans[0]['work_date']];
            $rule = $rules->rule($key, $date);
            $x = Judge::day($scans, $grace, time(), $rule);
            if (!$rule['strict'] || $x['over'] < 30) {
                continue;
            }
            $min = fn(string $t) => (str_starts_with($t, '익일') ? 1440 : 0) + (int)substr($t, -5, 2) * 60 + (int)substr($t, -2);
            $out[] = ['user_id' => (int)$who[$key]['id'], 'name' => $who[$key]['name'], 'date' => $date, 'in' => $x['in'], 'out' => $x['out'], 'over' => $x['over'], 'off' => $rule['off'],
                'from' => substr($rule['off'] ? $x['count_from'] ?? $x['in'] : Judge::hm($min($x['out']) - $x['over']), -5), 'to' => substr($x['out'], -5)];
        }
        return $out;
    }

    /** 확정한 급여는 바뀌지 않으므로, 승인해도 급여에 안 들어가는 일이 없게 막음 */
    public static function notConfirmed(int $userId, string $date): void
    {
        try {
            $done = Db::value('SELECT id FROM payroll_slips WHERE user_id = ? AND result IS NOT NULL AND ? BETWEEN period_from AND period_to LIMIT 1', [$userId, $date]);
        } catch (\PDOException $e) {
            return;
        }
        if ($done) {
            throw new HttpException(409, '이 날이 든 급여를 이미 확정했습니다. 급여 관리에서 확정을 푼 뒤 처리하고 다시 확정해 주세요.');
        }
    }

    private function me(): array
    {
        if (!Overtime::ready()) {
            throw new HttpException(503, '추가 근무 신청 준비가 아직 끝나지 않았습니다. setup.php 로 DB 업데이트(104)를 먼저 실행해 주세요.');
        }
        $u = Auth::user();
        if (!Auth::isInternal() && $u['role'] !== Auth::WORKER) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        return $u;
    }
}
