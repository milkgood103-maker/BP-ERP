<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Payroll\Profile;

/** 연차·휴가 신청 → 수석·대표 승인 (추가 근무와 같은 규칙). 승인한 유급휴가는 급여의 유급일로 들어감 */
class LeaveController
{
    public const KINDS = ['annual' => '연차', 'half' => '반차', 'paid' => '유급휴가', 'unpaid' => '무급휴가'];
    private const BACK = 60;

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
        $mine = $all ? '' : ' AND r.user_id = ' . (int)$me['id'];
        $list = [];
        foreach (Db::all("SELECT r.*, u.name, b.name AS by_name, d.name AS decided_name FROM leave_requests r JOIN users u ON u.id = r.user_id
            LEFT JOIN users b ON b.id = r.created_by LEFT JOIN users d ON d.id = r.decided_by WHERE (r.to_on >= ? OR r.status = 'wait')$mine ORDER BY r.from_on DESC, r.id DESC", [date('Y-m-d', strtotime('-13 month'))]) as $r) {
            $list[] = ['id' => (int)$r['id'], 'user_id' => (int)$r['user_id'], 'dates' => json_decode($r['dates'], true) ?: [], 'days' => (float)$r['days'], 'by' => (int)$r['created_by'] !== (int)$r['user_id'] ? $r['by_name'] : null, 'can_decide' => Overtime::canDecide($me, (int)$r['user_id'])]
                + array_intersect_key($r, array_flip(['name', 'kind', 'from_on', 'to_on', 'reason', 'status', 'answer', 'created_at', 'decided_name', 'decided_at']));
        }
        $adjusts = Db::all('SELECT r.*, u.name AS by_name FROM leave_adjusts r LEFT JOIN users u ON u.id = r.created_by WHERE 1 = 1' . $mine . ' ORDER BY r.on_date DESC, r.id DESC');
        $of = fn(array $rows, int $id) => array_values(array_filter($rows, fn($x) => (int)$x['user_id'] === $id));
        $balances = array_map(fn($u) => ['user_id' => (int)$u['id'], 'name' => $u['name'], 'hired_on' => $hired[(int)$u['id']] ?? null, 'can_edit' => Overtime::canDecide($me, (int)$u['id']),
            'term' => LeaveCalc::balance($hired[(int)$u['id']] ?? null, $today, $of($list, (int)$u['id']), $of($adjusts, (int)$u['id'])),
            'adjusts' => array_map(fn($a) => ['id' => (int)$a['id'], 'on_date' => $a['on_date'], 'days' => (float)$a['days'], 'memo' => $a['memo'], 'by' => $a['by_name']], $of($adjusts, (int)$u['id']))], $people);
        return ['me' => (int)$me['id'], 'role' => $me['role'], 'approver' => $approver, 'all' => $all, 'today' => $today, 'kinds' => self::KINDS, 'items' => $list, 'balances' => $balances,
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
                self::notConfirmed((int)$r['user_id'], json_decode($r['dates'], true) ?: []);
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
        if (!Overtime::canDecide($me, $id) || !Db::value("SELECT id FROM users WHERE id = ? AND role NOT IN ('carrier', 'customer')", [$id])) {
            throw new HttpException(403, '다른 직원의 연차만 수석이나 대표가 고칠 수 있습니다.');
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
        $data = ['user_id' => $id, 'on_date' => $on, 'days' => $days, 'memo' => $memo, 'created_by' => $me['id']];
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

    /** 확정한 급여는 바뀌지 않으므로 그 기간의 승인·승인 취소를 막음 */
    private static function notConfirmed(int $userId, array $dates): void
    {
        foreach ($dates as $d) {
            OvertimeController::notConfirmed($userId, $d);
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
        if (!Auth::isInternal() && $u['role'] !== Auth::WORKER) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        return $u;
    }
}
