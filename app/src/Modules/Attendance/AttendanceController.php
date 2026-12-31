<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\LoginGuard;
use App\Core\Parts;
use App\Core\Request;
use App\Modules\Core\Affiliation;
use App\Modules\Outsource\OutsourceController;
use App\Modules\Payroll\Calc;
use App\Modules\Payroll\Settings;

/** 근태 관리: 구글 시트에서 받은 출퇴근 기록 조회. 찍힌 기록은 구글 시트에서 고치고, 급여 관리에서 고친 시간(Fixes)은 따로 저장해 겹쳐 봄 */
class AttendanceController
{
    private const GRACE = ['late_grace' => 0, 'early_grace' => 10, 'work_from' => 360]; // work_from: 이보다 일찍 찍은 출근은 이 시각부터 셈 (12-28 사용자: 6시)
    private const MAX_ROWS = 50000;

    /** 기간 안의 사람별·날짜별 판정 (from, to: YYYY-MM-DD, 최대 두 달) */
    public function index(Request $req): array
    {
        $this->ready();
        $from = $this->date($req->query('from'), date('Y-m-01'));
        $to = $this->date($req->query('to'), date('Y-m-d'));
        if ($from > $to || strtotime($to) - strtotime($from) > 62 * 86400) {
            throw new HttpException(422, '기간은 두 달 안으로 골라 주세요.');
        }
        $set = $this->all();
        return [
            'items' => $this->items($from, $to, $set),
            // 시트에서 사라져 계산에서 빠진 기록
            'removed' => Db::all('SELECT scanned_at, work_date, worker, kind, center, removed_at FROM attendance_scans
                WHERE work_date BETWEEN ? AND ? AND removed_at IS NOT NULL ORDER BY removed_at DESC, scanned_at', [$from, $to]),
            'today' => date('Y-m-d'),
            'holidays' => array_values(array_filter(array_keys(Overtime::holidays()), fn($d) => $d >= $from && $d <= $to)),
            'leaves' => $this->leaves($from, $to),
            'sync' => $this->sync($set),
            'grace' => $this->grace($set),
            'users' => Auth::can('attendance.edit') ? $this->fixable() : (object)[],
            'hours' => Auth::can('attendance.edit') ? (object)Hours::all() : (object)[],
            'paid' => Auth::can('payslip.view') ? (object)$this->paid($from, $to) : (object)[],
            'me' => PunchController::workerKey(Auth::user()),
        ];
    }

    /** 달력에 보일 승인된 휴가와 도급 관리에서 고른 연차·결근 (12-30 사용자) [{key, worker, company, date, kind}]. 사유는 보내지 않음 */
    private function leaves(string $from, string $to): array
    {
        $staff = Affiliation::byWorker();
        $out = [];
        $add = function (string $key, string $name, string $date, string $kind, ?string $firm = null) use (&$out, $staff) {
            $out["$date|$key"] ??= ['key' => $key, 'worker' => $name, 'company' => $staff[$key] ?? $firm ?? '없음', 'date' => $date, 'kind' => $kind];
        };
        if (LeaveController::ready()) {
            foreach (Db::all("SELECT u.*, r.kind AS leave_kind, r.dates AS leave_dates FROM leave_requests r JOIN users u ON u.id = r.user_id
                WHERE r.status = 'approved' AND r.from_on <= ? AND r.to_on >= ? ORDER BY r.id", [$to, $from]) as $r) {
                foreach (json_decode($r['leave_dates'], true) ?: [] as $d) {
                    if ($d >= $from && $d <= $to) {
                        $add(PunchController::workerKey($r), PunchController::workerName($r), $d, $r['leave_kind']);
                    }
                }
            }
        }
        try {
            foreach ((new OutsourceController())->picked($from, $to) as $x) {
                $add($x['key'], $x['name'], $x['date'], $x['mark'], Affiliation::shown($x['firm']));
            }
        } catch (\PDOException $e) {
            // 도급 표(100) 전
        }
        ksort($out);
        return array_values($out);
    }

    /** 이 기간과 겹치는, 명세서 공개까지 끝난 급여 {근태 이름 키: [{from, to, pay_on, sent}]} (12-29 사용자). 금액과 지급처는 보내지 않음 */
    private function paid(string $from, string $to): array
    {
        try {
            $slips = Db::all('SELECT user_id, period_from, period_to, pay_on, sent_at FROM payroll_slips
                WHERE result IS NOT NULL AND sent_at IS NOT NULL AND period_from <= ? AND period_to >= ? ORDER BY period_from', [$to, $from]);
        } catch (\PDOException $e) {
            return []; // 급여 표(090)가 없는 곳
        }
        $out = $keys = [];
        foreach ($slips as $s) {
            $id = (int)$s['user_id'];
            $keys[$id] ??= ($u = Db::one('SELECT * FROM users WHERE id = ?', [$id])) ? PunchController::workerKey($u) : '';
            $out[$keys[$id]][] = ['from' => $s['period_from'], 'to' => $s['period_to'], 'pay_on' => $s['pay_on'], 'sent' => substr($s['sent_at'], 0, 10)];
        }
        return $out;
    }

    /** 사람별·날짜별 판정. $only 는 한 사람만 볼 때 그 근태 이름 키 */
    private function items(string $from, string $to, array $set, ?string $only = null): array
    {
        $group = $phones = [];
        $app = LoginGuard::ready() ? ', user_id, place, distance_m, mock, device_hash' : ''; // 앱에서 찍은 기록 (080)
        foreach (Fixes::apply(Db::all("SELECT scanned_at, work_date, worker, worker_key, kind, center, job, company, shift, note, extra$app
            FROM attendance_scans WHERE work_date BETWEEN ? AND ? AND removed_at IS NULL ORDER BY work_date, scanned_at", [$from, $to]), $from, $to) as $s) {
            if (!empty($s['device_hash'])) {
                $phones[$s['work_date'] . $s['device_hash']][$s['user_id']] = true;
            }
            if ($only === null || $only === $s['worker_key']) {
                $group[$s['work_date'] . '|' . $s['worker_key']][] = $s;
            }
        }
        $now = time();
        $overtime = Overtime::load($from, $to);
        $asks = Overtime::asks($from, $to);
        // 등록한 직원은 직원 등록의 소속, 아니면 설문에 적은 소속. 급여 지급처 이름은 보내지 않음
        $staff = Affiliation::byWorker();
        $company = fn(array $s) => (array_key_exists($s['worker_key'], $staff) ? $staff[$s['worker_key']] : Affiliation::shown($s['company'])) ?? '없음';
        $grace = $this->grace($set);
        $holidays = Overtime::holidays();
        try {
            $dawn = !empty(Settings::policy()['night_dawn']);
        } catch (\PDOException $e) {
            $dawn = false; // 급여 표(090)가 없는 곳
        }
        $out = [];
        foreach ($group as $scans) {
            [$key, $date] = [$scans[0]['worker_key'], $scans[0]['work_date']];
            $x = Judge::day($scans, $grace, $now, $overtime->rule($key, $date));
            if (isset($x['fix'])) {
                $raw = $scans[0]['fix']['raw'];
                $x['fix']['was'] = $raw ? array_intersect_key(Judge::day($raw, $grace, $now), ['in' => 1, 'out' => 1]) : null;
            }
            $off = $x['holiday'] || Overtime::isOff($date, $holidays);
            $out[] = ['company' => $co = $company($scans[0]), 'rank' => Affiliation::rank($co === '없음' ? null : $co)] + $x + ['off' => $off, 'night' => Calc::night($x, !$off, $dawn), 'asks' => $asks[$key][$date] ?? [], 'app' => self::appInfo($scans, $phones)];
        }
        // 날짜 안에서는 소속 순 (12-28 사용자), 같은 소속은 근무지, 이름 순
        usort($out, fn($a, $b) => [$a['date'], $a['rank'], $a['company'], (string)$a['center'], $a['worker']] <=> [$b['date'], $b['rank'], $b['company'], (string)$b['center'], $b['worker']]);
        return $out;
    }

    /** 출퇴근·연장 시간을 고칠 수 있는 직원 {근태 이름 키: 직원 번호}. 직원 등록이 없는 사람은 빠짐 */
    private function fixable(): object
    {
        $out = [];
        if (Fixes::ready()) {
            foreach (Db::all("SELECT * FROM users WHERE role NOT IN ('carrier', 'customer')") as $u) {
                if ($this->mayFix((int)$u['id'])) {
                    $out[PunchController::workerKey($u)] = (int)$u['id'];
                }
            }
        }
        return (object)$out;
    }

    /** 추가 근무 승인과 같은 규칙: 수석 본인의 시간은 다른 수석이나 대표가 고침 */
    private function mayFix(int $userId): bool
    {
        return Auth::user()['role'] === 'ceo' || $userId !== Auth::id();
    }

    /** 근태 관리에서 고친 출퇴근·연장 시간 (12-28 사용자: 수석도). 급여 금액은 오가지 않음 */
    public function saveDays(Request $req): array
    {
        $this->ready();
        $user = Db::one("SELECT * FROM users WHERE id = ? AND role NOT IN ('carrier', 'customer')", [(int)$req->get('user_id')]);
        if (!$user) {
            throw new HttpException(404, '없는 직원입니다.');
        }
        if (!$this->mayFix((int)$user['id'])) {
            throw new HttpException(403, '본인 시간은 다른 수석이나 대표가 고쳐야 합니다.');
        }
        $from = $this->date($req->get('from'), date('Y-m-01'));
        $to = $this->date($req->get('to'), date('Y-m-t'));
        $save = fn() => Fixes::save($user, $from, $to, $req->get('items'), Input::str($req->input(), 'reason', 200));
        if ($req->get('preview')) {
            // 저장하기 전에 새 값으로 계산한 그 직원의 줄 (12-28 사용자). 아무것도 남지 않음
            return Db::dry(function () use ($save, $from, $to, $user) {
                $save();
                return ['items' => $this->items($from, $to, $this->all(), PunchController::workerKey($user))];
            });
        }
        Db::transaction($save);
        return ['ok' => true];
    }

    /** 직원마다 정해진 근무시간 (12-28 사용자). 시작을 비우면 그날부터 다시 설문의 근무조로 */
    public function saveHours(Request $req): array
    {
        $this->ready();
        $user = Db::one("SELECT * FROM users WHERE id = ? AND role NOT IN ('carrier', 'customer')", [(int)$req->get('user_id')]);
        if (!$user) {
            throw new HttpException(404, '없는 직원입니다.');
        }
        if (!$this->mayFix((int)$user['id'])) {
            throw new HttpException(403, '본인 근무시간은 다른 수석이나 대표가 정해야 합니다.');
        }
        $from = $this->date($req->get('from'), date('Y-m-01'));
        $start = Fixes::minutes($req->get('start'), '근무 시작');
        $end = Fixes::minutes($req->get('end'), '근무 끝');
        if (($start === null) !== ($end === null)) {
            throw new HttpException(422, '시작과 끝 시각을 함께 적어 주세요. 설문의 근무조로 되돌리려면 둘 다 비워 주세요.');
        }
        if ($start !== null && $end <= $start) {
            $end += 1440; // 자정을 넘기는 근무
        }
        if ($start !== null && $end - $start > 1200) {
            throw new HttpException(422, '시작과 끝 시각을 확인해 주세요.');
        }
        $name = 'hours_' . $user['id'];
        Db::transaction(function () use ($name, $from, $start, $end, $user) {
            $old = json_decode((string)Db::value('SELECT value FROM attendance_settings WHERE name = ? FOR UPDATE', [$name]), true) ?: [];
            $new = Hours::put($old, $from, $start, $end);
            if (count($new) > Hours::MAX) {
                throw new HttpException(422, '근무시간을 바꾼 기록이 너무 많습니다. 같은 시작일로 고쳐 주세요.');
            }
            $this->save([$name => $new ? json_encode($new) : null]);
            Audit::log('attendance', 'hours', (int)$user['id'], 'update', ['before' => $old, 'after' => $new]);
        });
        return ['ok' => true];
    }

    /** 직원마다 지정한 근무조와 고를 수 있는 근무조 (12-31 사용자, 직원 등록 화면) */
    public function assigned(Request $req): array
    {
        $this->ready();
        $items = [];
        foreach (Db::all("SELECT name, value FROM attendance_settings WHERE name LIKE 'hours\\_%'") as $r) {
            if ($list = json_decode((string)$r['value'], true)) {
                $items[(int)substr($r['name'], 6)] = $list;
            }
        }
        // 지정한 근무조도, 자기 구분에 만들어 둔 근무조도 없는 직원 (앱에서 고를 것이 없음)
        $shifts = Shifts::all() ?? [];
        $users = Db::all("SELECT * FROM users WHERE role NOT IN ('carrier', 'customer')");
        $kinds = Shifts::kindsOf($users, date('Y-m-d'));
        $picked = array_filter(array_combine(array_column($users, 'id'), array_map(fn($u) => Shifts::picked()[PunchController::workerKey($u)] ?? null, $users)));
        return ['items' => (object)$items, 'shifts' => $shifts, 'kinds' => (object)$kinds, 'picked' => (object)$picked, 'labels' => Shifts::KINDS, 'sites' => Db::all('SELECT id, name FROM attendance_sites WHERE active = 1 ORDER BY name')];
    }

    /**
     * 고른 직원들의 구분과 지정 근무조. kind 나 shift 를 보내지 않으면 그것은 그대로 둠
     * kind: 구분, 비우면 자동(급여 설정 기준). 식대 맞춰 보기와 같이 씀. shift: 적용일자부터의 근무조, 비우면 그날부터 다시 직접 고름
     */
    public function assign(Request $req): array
    {
        $this->ready();
        $ids = array_values(array_unique(array_filter(array_map('intval', (array)$req->get('ids', [])))));
        $in = $req->input();
        $shift = array_key_exists('shift', $in) ? (string)$in['shift'] : null;
        $kind = array_key_exists('kind', $in) ? (string)$in['kind'] : null;
        if ($kind !== null && $kind !== '' && !isset(Shifts::KINDS[$kind])) {
            throw new HttpException(422, '구분을 다시 골라 주세요.');
        }
        if ($shift === null && $kind === null) {
            throw new HttpException(422, '바꿀 구분이나 근무조를 골라 주세요.');
        }
        if (!$ids || count($ids) > 300) {
            throw new HttpException(422, '근무조를 지정할 직원을 골라 주세요.');
        }
        if ($shift !== null && !$req->get('from')) {
            throw new HttpException(422, '적용일자를 적어 주세요.');
        }
        $from = $this->date($req->get('from'), date('Y-m-d'));
        if ((string)$shift !== '' && !in_array($shift, array_column(Shifts::all() ?? [], 'shift'), true)) {
            throw new HttpException(422, '등록한 근무조에서 골라 주세요. 없으면 [근무조 관리]에서 먼저 만들어 주세요.');
        }
        $start = $end = null;
        if ((string)$shift !== '') {
            [$start, $end] = array_map(fn($t) => Fixes::minutes($t, '근무조'), explode('~', $shift));
            $end += $end <= $start ? 1440 : 0;
        }
        Db::transaction(function () use ($ids, $from, $start, $end, $shift, $kind) {
            foreach ($ids as $id) {
                $user = Db::one("SELECT * FROM users WHERE id = ? AND role NOT IN ('carrier', 'customer')", [$id]);
                if (!$user) {
                    throw new HttpException(404, '없는 직원입니다. 새로고침한 뒤 다시 해 주세요.');
                }
                if (!$this->mayFix($id)) {
                    throw new HttpException(403, '본인 근무조는 다른 수석이나 대표가 지정해야 합니다.');
                }
                if ($kind !== null) {
                    $key = PunchController::workerKey($user);
                    $was = Shifts::picked()[$key] ?? null;
                    if ($was !== ($kind ?: null)) {
                        Db::query('DELETE FROM meal_kinds WHERE worker_key = ?', [$key]);
                        if ($kind !== '') {
                            Db::insert('meal_kinds', ['worker_key' => $key, 'kind' => $kind, 'updated_by' => Auth::id()]);
                        }
                        Audit::log('attendance', 'kind', $id, 'update', ['kind' => [$was, $kind ?: null]]);
                    }
                }
                if ($shift === null) {
                    continue;
                }
                $old = json_decode((string)Db::value('SELECT value FROM attendance_settings WHERE name = ? FOR UPDATE', ["hours_$id"]), true) ?: [];
                $new = Hours::put($old, $from, $start, $end, true);
                if (count($new) > Hours::MAX) {
                    throw new HttpException(422, "{$user['name']}님의 근무조를 바꾼 기록이 너무 많습니다. 같은 적용일자로 고쳐 주세요.");
                }
                $this->save(["hours_$id" => $new ? json_encode($new) : null]);
                Audit::log('attendance', 'hours', $id, 'update', ['before' => $old, 'after' => $new]);
            }
        });
        return ['ok' => true];
    }

    public function settings(Request $req): array
    {
        $this->ready();
        $set = $this->all();
        return ['grace' => $this->grace($set), 'sync' => $this->sync($set), 'sheet_id' => $set['sheet_id'] ?? null, 'ends' => Judge::ENDS];
    }

    public function saveSettings(Request $req): array
    {
        $this->ready();
        $before = $this->grace($this->all());
        $data = [];
        foreach (['late_grace' => '지각', 'early_grace' => '조기퇴근'] as $k => $label) {
            $v = trim((string)$req->get($k, ''));
            if (!ctype_digit($v) || (int)$v > 120) {
                throw HttpException::validation([$k => "$label 기준은 0~120분으로 적어 주세요."]);
            }
            $data[$k] = (int)$v;
        }
        $v = Fixes::minutes($req->get('work_from'), '근무를 세기 시작하는');
        if ($v === null || $v > 720) {
            throw HttpException::validation(['work_from' => '00:00~12:00 사이의 시각을 적어 주세요.']);
        }
        $data['work_from'] = $v;
        $this->save($data);
        Audit::log('attendance', 'settings', null, 'update', Audit::diff($before, $data));
        return ['ok' => true];
    }

    /** 앱과 설문 가운데 무엇으로 찍는지 최근 14일을 사람마다 (12-29: 앱 출퇴근 통일). 앱 전용 시작일은 알리기만 하고 설문 기록을 버리지 않음 */
    public function usage(Request $req): array
    {
        $this->ready();
        $from = date('Y-m-d', strtotime('-13 day'));
        $start = $this->all()['app_from'] ?? null ?: null;
        $who = [];
        foreach (Overtime::people() as $u) {
            $who[PunchController::workerKey($u)] = ['name' => $u['name'], 'account' => true, 'consent' => !empty($u['location_consent_at'])];
        }
        $rows = [];
        foreach (Db::all("SELECT worker_key, MAX(worker) AS worker, MAX(company) AS company, MAX(center) AS center, COUNT(DISTINCT IF(source = 'app', work_date, NULL)) AS app, COUNT(DISTINCT IF(source <> 'app', work_date, NULL)) AS survey,
            COUNT(DISTINCT IF(source <> 'app' AND work_date >= ?, work_date, NULL)) AS late, MAX(work_date) AS last FROM attendance_scans WHERE work_date >= ? AND removed_at IS NULL GROUP BY worker_key", [$start ?? '9999-12-31', $from]) as $r) {
            $a = $who[$r['worker_key']] ?? ['name' => $r['worker'], 'account' => false, 'consent' => false];
            $rows[] = $a + ['company' => Affiliation::shown($r['company']), 'center' => $r['center'], 'app' => (int)$r['app'], 'survey' => (int)$r['survey'], 'late' => $a['account'] ? (int)$r['late'] : 0, 'last' => $r['last']];
        }
        return ['from' => $from, 'today' => date('Y-m-d'), 'start' => $start, 'items' => $rows, 'can_edit' => Auth::can('attendance.edit')];
    }

    public function saveUsage(Request $req): array
    {
        $this->ready();
        $v = trim((string)$req->get('start', ''));
        if ($v !== '' && (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $v, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1]))) {
            throw HttpException::validation(['start' => '날짜를 확인해 주세요.']);
        }
        $old = $this->all()['app_from'] ?? null;
        $this->save(['app_from' => $v === '' ? null : $v]);
        Audit::log('attendance', 'app_from', null, 'update', ['from' => $old, 'to' => $v]);
        return ['ok' => true];
    }

    /** 새 연결 키. 서버에는 해시만 남기고 이전 키는 바로 못 쓰게 됨 */
    public function newKey(Request $req): array
    {
        $this->ready();
        $sheet = (string)Input::str($req->input(), 'sheet_id', 100);
        if (!preg_match('/^[\w\-]{20,100}$/', $sheet)) {
            throw HttpException::validation(['sheet' => '구글 시트 주소를 그대로 붙여넣어 주세요.']);
        }
        $key = bin2hex(random_bytes(24));
        $this->save(['key_hash' => hash('sha256', $key), 'sheet_id' => $sheet]);
        Audit::log('attendance', 'key', null, 'create');
        return ['key' => $key];
    }

    public function dropKey(Request $req): array
    {
        $this->ready();
        $this->save(['key_hash' => null]);
        Audit::log('attendance', 'key', null, 'delete');
        return ['ok' => true];
    }

    /** 구글 시트에서 보낸 전체 줄. 시트에서 고친 줄은 맞춰지고, 사라진 줄은 표시만 해서 남김. 시트에서 비운 지난 기간은 그대로 남음 */
    public function push(Request $req): array
    {
        $this->ready();
        $set = $this->all();
        $hash = $set['key_hash'] ?? null;
        $of = (int)$req->query('of', 0); // 128KB가 넘으면 시트가 나눠 보냄
        $key = $of ? ($_SERVER['HTTP_X_ERP_KEY'] ?? null) : $req->get('key');
        if (!$hash || !is_string($key) || !hash_equals($hash, hash('sha256', $key))) {
            throw new HttpException(403, '연결 키가 맞지 않습니다. ERP 근태 관리의 [시트 연결]에서 새 코드를 받아 주세요.');
        }
        if ($of) {
            $id = (string)$req->query('id', '');
            Parts::put('sheet', $id, $n = (int)$req->query('n', -1), (string)file_get_contents('php://input'));
            if ($n < $of - 1) {
                return ['ok' => true];
            }
            $req->setInput((array)json_decode((string)file_get_contents(Parts::join('sheet', $id, $of)), true));
        }
        $source = Input::str($req->input(), 'sheet_id', 100);
        if ($source === null || $source !== ($set['sheet_id'] ?? null)) {
            throw new HttpException(422, '연결한 시트가 아닙니다.');
        }
        // 최근 며칠만 보낸 경우 그 앞의 기록은 시트에서 지운 것이 아니므로 지우지 않음. 시각 칸이 글자인 오래된 줄이 섞여 와도 그 사이 기록이 지워지지 않게
        $since = $req->get('since');
        $since = is_string($since) && SheetRows::time($since) === $since ? $since : null;
        $r = $this->store($this->parse($req), $source, $since);
        $this->save(['push_at' => date('Y-m-d H:i:s'), 'push_title' => Input::str($req->input(), 'title', 200), 'push_skipped' => $r['skipped']]);
        return $r;
    }

    /** 시트를 내려받은 엑셀·CSV 올리기 (지난달 기록 등). 이미 있는 기록은 건너뛰고 지우지 않음 */
    public function upload(Request $req): array
    {
        $this->ready();
        $r = $this->store($this->parse($req), 'file');
        Audit::log('attendance', 'file', null, 'import', $r);
        return $r;
    }

    private function parse(Request $req): array
    {
        $tabs = $req->get('tabs');
        $rows = [];
        $skipped = 0;
        $found = false;
        foreach (is_array($tabs) ? $tabs : [] as $values) {
            $p = is_array($values) ? SheetRows::parse($values) : null;
            if ($p) {
                $found = true;
                $rows += $p['rows'];
                $skipped += $p['skipped'];
            }
        }
        if (!$found) {
            throw new HttpException(422, '출퇴근 시트가 아닙니다. 첫 줄에 "타임스탬프", "근무자명", "출퇴근" 칸이 있어야 합니다.');
        }
        if (count($rows) > self::MAX_ROWS) {
            throw new HttpException(422, '한 번에 ' . number_format(self::MAX_ROWS) . '줄까지 받을 수 있습니다.');
        }
        return ['rows' => $rows, 'skipped' => $skipped];
    }

    private function store(array $p, string $source, ?string $since = null): array
    {
        $rows = $p['rows'];
        if (!$rows) {
            return ['rows' => 0, 'removed' => 0, 'skipped' => $p['skipped']];
        }
        $removed = Db::transaction(function () use ($rows, $source, $since) {
            foreach (array_chunk(array_values($rows), 200) as $chunk) {
                $cols = array_merge(array_keys($chunk[0]), ['source']);
                $args = [];
                foreach ($chunk as $r) {
                    array_push($args, ...array_values($r), ...[$source]);
                }
                $set = implode(', ', array_map(fn($c) => "`$c` = VALUES(`$c`)", ['work_date', 'worker', 'center', 'job', 'company', 'shift', 'note', 'extra']));
                Db::query('INSERT INTO attendance_scans (`' . implode('`,`', $cols) . '`) VALUES '
                    . implode(',', array_fill(0, count($chunk), '(' . implode(',', array_fill(0, count($cols), '?')) . ')'))
                    . " ON DUPLICATE KEY UPDATE $set, removed_at = IF(VALUES(source) = 'file', removed_at, NULL), source = IF(VALUES(source) = 'file', source, VALUES(source))", $args);
            }
            if ($source === 'file') {
                return 0;
            }
            // 시트에 남아 있는 기간 안에서 사라진 줄 = 시트에서 지우거나 고친 기록
            $times = array_column($rows, 'scanned_at');
            $from = $since !== null ? max(min($times), $since) : min($times);
            $gone = array_filter(
                Db::all('SELECT id, scan_key FROM attendance_scans WHERE source = ? AND removed_at IS NULL AND scanned_at BETWEEN ? AND ?', [$source, $from, max($times)]),
                fn($x) => !isset($rows[$x['scan_key']])
            );
            foreach (array_chunk(array_column($gone, 'id'), 200) as $ids) {
                Db::query('UPDATE attendance_scans SET removed_at = NOW() WHERE id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')', $ids);
            }
            if ($gone) {
                Audit::log('attendance', 'scan', null, 'removed_in_sheet', ['count' => count($gone), 'ids' => array_slice(array_column($gone, 'id'), 0, 500)]);
            }
            return count($gone);
        });
        return ['rows' => count($rows), 'removed' => $removed, 'skipped' => $p['skipped']];
    }

    /** 앱에서 찍은 기록의 위치. 구글 설문 기록은 빠짐 */
    private static function appInfo(array $scans, array $phones): array
    {
        $out = [];
        foreach ($scans as $s) {
            if (!empty($s['user_id'])) {
                $out[] = ['kind' => $s['kind'], 'at' => substr($s['recorded_at'] ?? $s['scanned_at'], 11, 5), 'place' => $s['place'], 'distance' => $s['distance_m'], 'mock' => (int)$s['mock'] === 1,
                    'shared' => $s['device_hash'] !== null && count($phones[$s['work_date'] . $s['device_hash']]) > 1];
            }
        }
        return $out;
    }

    /** 지각·조기퇴근 기준 (앱의 내 출퇴근도 같은 기준) */
    public static function graceSet(): array
    {
        $c = new self();
        return $c->grace($c->all());
    }

    private function ready(): void
    {
        try {
            Db::value('SELECT removed_at FROM attendance_scans LIMIT 1');
        } catch (\PDOException $e) {
            throw new HttpException(503, '근태 관리 표가 아직 준비되지 않았습니다. setup.php 로 DB 업데이트(070·071)를 먼저 실행해 주세요.');
        }
    }

    private function all(): array
    {
        return array_column(Db::all('SELECT name, value FROM attendance_settings'), 'value', 'name');
    }

    private function save(array $data): void
    {
        foreach ($data as $k => $v) {
            Db::query('INSERT INTO attendance_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [$k, $v]);
        }
    }

    private function grace(array $set): array
    {
        return array_map('intval', array_intersect_key($set, self::GRACE)) + self::GRACE;
    }

    private function sync(array $set): array
    {
        return [
            'connected' => !empty($set['key_hash']),
            'at' => $set['push_at'] ?? null,
            'title' => $set['push_title'] ?? null,
            'skipped' => (int)($set['push_skipped'] ?? 0),
            'stale' => !empty($set['push_at']) && time() - strtotime($set['push_at']) > 3600,
        ];
    }

    private function date($v, string $default): string
    {
        $v = is_string($v) ? $v : $default;
        if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $v, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
            throw new HttpException(422, '날짜 형식이 올바르지 않습니다.');
        }
        return $v;
    }
}
