<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\LoginGuard;
use App\Core\Request;
use App\Modules\Core\Affiliation;
use App\Modules\Core\SignupController;
use App\Modules\Transport\RouteController;

/**
 * 앱에서 출근·퇴근 찍기 (12-22 사용자, GPS)
 * - 시각은 서버 시각. 위치는 누른 순간에만 받아 등록된 근무지와 거리를 비교함. 위도·경도는 따로 동의한 직원 것만 90일 (PunchPoints)
 * - 근무지 반경(기본 50m, 12-22 사용자) 안에서만 바로 인정. 밖이거나 위치를 모르면 사유를 적어 요청하고, 승인하면 누른 시각으로 인정
 * - 구글 설문과 같은 표(attendance_scans, source = 'app')에 쌓음. 이름이 같으면 하루 첫 출근·마지막 퇴근으로 합쳐져 두 번 잡히지 않음
 */
class PunchController
{
    private const SHIFTS = ['08:00~17:00', '09:00~18:00', '10:00~19:00'];

    /** 내 출퇴근 화면 */
    public function me(Request $req): array
    {
        $u = $this->user();
        $key = self::workerKey($u);
        $from = date('Y-m-01', strtotime('-7 days'));
        $group = $recent = [];
        $rows = Db::all('SELECT scanned_at, work_date, worker, worker_key, kind, center, job, company, shift, note, extra, source, place, distance_m
            FROM attendance_scans WHERE worker_key = ? AND work_date >= ? AND removed_at IS NULL ORDER BY work_date, scanned_at', [$key, $from]);
        foreach ($rows as $s) {
            $recent[$s['work_date']][] = $s;
        }
        foreach (Fixes::apply($rows, $from, date('Y-m-d'), $key) as $s) {
            $group[$s['work_date']][] = $s;
        }
        $grace = AttendanceController::graceSet();
        $company = Affiliation::shown($u['company'] ?? null);
        $overtime = Overtime::load($from, date('Y-m-d'));
        $days = array_map(fn($scans) => ['company' => $company] + Judge::day($scans, $grace, time(), $overtime->rule($key, $scans[0]['work_date'])), array_values($group));
        // 본인에게는 고쳤다는 것만 알리고 고친 사람·사유는 보내지 않음
        $days = array_map(fn($x) => isset($x['fix']) ? ['fix' => ['in' => $x['fix']['in'], 'out' => $x['fix']['out'], 'ot' => $x['fix']['ot']]] + $x : $x, $days);
        $last = $this->last($key, (int)$u['id']);
        $names = fn(string $col) => array_column(Db::all("SELECT $col AS v, COUNT(*) n FROM attendance_scans WHERE $col IS NOT NULL AND work_date > CURDATE() - INTERVAL 100 DAY GROUP BY $col ORDER BY n DESC LIMIT 40"), 'v');
        $shifts = $names('shift') ?: self::SHIFTS;
        sort($shifts);
        $places = self::places($u, $shifts);
        return [
            'now' => date('Y-m-d H:i:s'), 'name' => self::workerName($u), 'company' => $company,
            'consent' => !empty($u['location_consent_at']), 'point' => PunchPoints::consent($u), 'point_ready' => PunchPoints::ready(), 'app_from' => Db::value("SELECT value FROM attendance_settings WHERE name = 'app_from'") ?: null,
            'leave' => LeaveController::covers($u), 'leave_wait' => LeaveController::waiting($u),
            'requests' => Db::all("SELECT kind, punched_at, reason, status FROM punch_requests WHERE user_id = ? AND (status = 'wait' OR (status = 'rejected' AND decided_at > NOW() - INTERVAL 7 DAY)) ORDER BY punched_at DESC LIMIT 20", [$u['id']]),
            'to_approve' => Auth::can('attendance.edit') ? (int)Db::value("SELECT COUNT(*) FROM punch_requests WHERE status = 'wait'") : 0,
            'overtime' => Overtime::ready() ? [
                'strict' => $overtime->rule($key, date('Y-m-d'))['strict'], 'to_decide' => Overtime::waiting($u),
                'wait' => (int)Db::value("SELECT COUNT(*) FROM overtime_requests WHERE user_id = ? AND status = 'wait'", [$u['id']]),
            ] : null,
            'shifts' => $shifts, 'centers' => $places, 'center' => self::homeCenter($u, $last, array_column($places, 'name')), 'fixed' => Shifts::fixed($key, date('Y-m-d')),
            'last' => $last ? array_intersect_key($last, array_flip(['kind', 'scanned_at', 'shift', 'work_date'])) : null,
            'days' => array_reverse($days),
            'recent' => array_map(fn($s) => array_intersect_key($s, array_flip(['kind', 'scanned_at', 'center', 'source', 'place', 'distance_m'])), array_reverse(array_merge(...array_slice(array_values($recent), -2) ?: [[]]))),
        ];
    }

    public function consent(Request $req): array
    {
        $u = $this->user();
        if (!Input::bool($req->input(), 'agree_location')) {
            throw new HttpException(422, '위치정보 이용에 동의해야 앱에서 찍을 수 있습니다.');
        }
        Db::query('UPDATE users SET location_consent_at = NOW() WHERE id = ?', [$u['id']]);
        Audit::log('attendance', 'consent', (int)$u['id'], 'create');
        return ['ok' => true];
    }

    /** 찍은 위치를 지도에 표시하는 데 동의하거나 그만두기. 그만두면 저장한 위치도 지움 */
    public function consentPoint(Request $req): array
    {
        $u = $this->user();
        if (!PunchPoints::ready()) {
            throw new HttpException(503, 'setup.php 로 DB 업데이트(164)를 먼저 실행해 주세요.');
        }
        $yes = (bool)Input::bool($req->input(), 'agree');
        PunchPoints::saveConsent((int)$u['id'], $yes);
        Audit::log('attendance', 'consent_point', (int)$u['id'], 'update', ['agree' => $yes]);
        return ['ok' => true];
    }

    public function punch(Request $req): array
    {
        $u = $this->user();
        if (empty($u['location_consent_at'])) {
            throw new HttpException(409, '위치정보 이용 동의가 필요합니다.');
        }
        $in = $req->input();
        $kind = $in['kind'] ?? null;
        if (!in_array($kind, ['in', 'out'], true)) {
            throw new HttpException(422, '출근이나 퇴근을 골라 주세요.');
        }
        $name = self::workerName($u);
        $key = self::workerKey($u);
        $now = date('Y-m-d H:i:s');
        // 두 번 눌렸거나 응답이 늦어 다시 보낸 경우: 1분 안의 같은 기록은 하나로
        $dup = Db::one("SELECT scanned_at, kind, center, place, distance_m FROM attendance_scans WHERE user_id = ? AND source = 'app' AND kind = ? AND scanned_at > ? - INTERVAL 60 SECOND ORDER BY scanned_at DESC LIMIT 1", [$u['id'], $kind, $now]);
        if ($dup) {
            return $dup;
        }
        $last = $this->last($key, (int)$u['id']);
        $shift = Input::str($in, 'shift', 20);
        if ($shift !== null && !preg_match(Shifts::RE, $shift)) {
            throw HttpException::validation(['shift' => '근무조가 올바르지 않습니다.']);
        }
        if ($kind === 'in') {
            $shift = Shifts::fixed($key, date('Y-m-d')) ?? $shift;
        }
        // 퇴근은 20시간 안의 출근과 같은 근무조로 봄
        $open = $last && strtotime($now) - strtotime($last['scanned_at']) < 20 * 3600 ? $last : null;
        if ($kind === 'out' && $open && $open['shift']) {
            $shift = $open['shift'];
        }
        [$place, $site, $distance, $accuracy] = $this->locate($in);
        // 근무지 밖이거나 위치를 모르면 직원이 고른 센터로 봄
        $center = $place === 'in' ? $site : ($kind === 'in' ? self::chosen($in) : null);
        if ($kind === 'in') {
            $shift = $this->allowed($u, $key, $center, $shift);
        }
        $early = SheetRows::previousDay($now, $kind, $shift);
        $extra = array_values(array_intersect(['추가근무', '휴일특근'], is_array($in['extra'] ?? null) ? $in['extra'] : []));
        $row = [
            'scan_key' => sha1("app|{$u['id']}|$now|$kind"), 'source' => 'app', 'scanned_at' => $now,
            'work_date' => date('Y-m-d', strtotime(substr($now, 0, 10) . ($early ? ' -1 day' : ''))),
            'worker' => mb_substr($name, 0, 80), 'worker_key' => mb_substr($key, 0, 80), 'kind' => $kind,
            'center' => $center ?? ($last['center'] ?? null), 'job' => self::lastJob($key),
            'company' => ($u['company'] ?? null) ?: ($last['company'] ?? null), 'shift' => $shift, 'note' => Input::str($in, 'note', 500), 'extra' => $extra ? implode(', ', $extra) : null,
            'user_id' => $u['id'], 'place' => $place, 'distance_m' => $distance, 'accuracy_m' => $accuracy, 'mock' => Input::bool($in, 'mock'),
            'device_hash' => ($h = LoginGuard::deviceHash($in['device_id'] ?? null)) !== '' ? substr($h, 0, 16) : null,
        ];
        if ($place !== 'in' && self::needsApproval()) {
            PunchPoints::dropDrafts((int)$u['id']);
            Db::query("DELETE FROM punch_requests WHERE user_id = ? AND status = 'draft'", [$u['id']]);
            $id = Db::insert('punch_requests', (PunchPoints::ready() && $accuracy === null ? ['why' => PunchPoints::why($in['why'] ?? null)] : []) + ['user_id' => $u['id'], 'kind' => $kind, 'punched_at' => $now, 'place' => $place, 'distance_m' => $distance, 'accuracy_m' => $accuracy, 'center' => $site, 'data' => json_encode($row, JSON_UNESCAPED_UNICODE)]);
            PunchPoints::add($u, $kind, $now, self::point($in), $accuracy);
            return ['request_id' => $id, 'scanned_at' => $now, 'kind' => $kind, 'center' => $site, 'place' => $place, 'distance_m' => $distance];
        }
        Db::insert('attendance_scans', $row);
        PunchPoints::add($u, $kind, $now, self::point($in), $accuracy);
        return array_intersect_key($row, array_flip(['scanned_at', 'kind', 'center', 'place', 'distance_m'])) + ($kind === 'in' ? ['quota' => self::over($key, $row['work_date'])] : []);
    }

    /** 방금 찍은 출근이 정원을 넘었으면 {from, n, none, shift: 인정할 근무조}. 아니면 null */
    private static function over(string $key, string $date): ?array
    {
        $rows = Db::all('SELECT * FROM attendance_scans WHERE worker_key = ? AND work_date = ? AND removed_at IS NULL ORDER BY scanned_at', [$key, $date]);
        $s = Fixes::apply($rows, $date, $date, $key)[0] ?? [];
        return isset($s['quota']) ? $s['quota'] + ['shift' => $s['shift']] : null;
    }

    /** 앱에서 고를 센터와 그 센터의 근무조. 자기 구분에 등록한 것만 나옴 (12-31 사용자). $common 은 업데이트 133 전에만 @return array [{name, shifts, main}] */
    private static function places(array $u, array $common): array
    {
        $rows = Shifts::all();
        $kind = $rows ? Shifts::kindOf($u) : null;
        return array_map(function ($s) use ($rows, $kind, $common) {
            $p = Shifts::pick($rows ?? [], (int)$s['id'], $kind);
            return ['name' => $s['name'], 'shifts' => $rows === null ? $common : $p['shifts'], 'main' => $p['main']];
        }, Db::all('SELECT id, name FROM attendance_sites WHERE active = 1 ORDER BY name'));
    }

    /** 처음 골라 둘 센터: 마지막으로 찍은 곳, 직원 등록의 센터, 하나뿐이면 그곳 */
    private static function homeCenter(array $u, ?array $last, array $names): ?string
    {
        $mine = $u['center_id'] ? Db::value('SELECT name FROM centers WHERE id = ?', [$u['center_id']]) : null;
        foreach ([$last['center'] ?? null, $mine, count($names) === 1 ? $names[0] : null] as $c) {
            if ($c && in_array($c, $names, true)) {
                return $c;
            }
        }
        return null;
    }

    private static function chosen(array $in): ?string
    {
        $name = Input::str($in, 'center', 100);
        return $name === null ? null : (Db::value('SELECT name FROM attendance_sites WHERE active = 1 AND name = ?', [$name]) ?: null);
    }

    /**
     * 그 센터에서 고를 수 있는 근무조만 받음. 다른 센터를 고르고 왔으면 앱이 실제 센터의 근무조로 바꿔 다시 고르게 함.
     * 고를 근무조가 하나도 없는 직원은 막지 않고 근무조 없이 기록함(확인 필요로 보이고, 직원 등록에서 근무조를 지정하면 다시 계산됨)
     */
    private function allowed(array $u, string $key, ?string $center, ?string $shift): ?string
    {
        if (($fixed = Shifts::fixed($key, date('Y-m-d'))) !== null) {
            return $fixed;
        }
        $rows = Shifts::all();
        $places = $rows === null ? [] : self::places($u, []);
        if ($rows === null || !$places || $center === null) {
            if ($shift === null && (!$places || array_filter(array_column($places, 'shifts')))) {
                throw HttpException::validation(['shift' => '근무조를 골라 주세요.']);
            }
            return $shift;
        }
        $list = Shifts::pick($rows, (int)Db::value('SELECT id FROM attendance_sites WHERE name = ?', [$center]), Shifts::kindOf($u))['shifts'];
        if (!$list) {
            return null;
        }
        if (count($list) === 1) {
            return $list[0]; // 하나뿐이면 고르지 않아도 그 근무조 (12-31 사용자)
        }
        if (!in_array($shift, $list, true)) {
            throw new HttpException(422, "지금 계신 곳은 {$center}입니다. {$center}의 근무조를 골라 다시 눌러 주세요.", ['center' => $center]);
        }
        return $shift;
    }

    // ───────── 앱에 나올 근무조 (근태 수정 권한) ─────────

    public function shifts(Request $req): array
    {
        $this->ready();
        return ['ready' => Shifts::all() !== null, 'quotas' => Quota::all(), 'kinds' => Shifts::KINDS, 'items' => Shifts::all() ?? [],
            'sites' => Db::all('SELECT id, name FROM attendance_sites WHERE active = 1 ORDER BY name')];
    }

    public function saveShifts(Request $req): array
    {
        $before = Shifts::all() ?? throw new HttpException(503, '근무조를 저장할 표가 아직 없습니다. setup.php 로 DB 업데이트(133)를 먼저 실행해 주세요.');
        $sites = array_map('intval', array_column(Db::all('SELECT id FROM attendance_sites WHERE active = 1'), 'id'));
        $items = Shifts::clean((array)$req->get('items', []), $sites);
        // 정원(191). 예전 화면은 보내지 않으므로 그때는 그대로 둠
        $was = is_array($req->get('quotas')) ? Quota::all() ?? throw new HttpException(503, '정원을 저장할 표가 아직 없습니다. setup.php 로 DB 업데이트(191)를 먼저 실행해 주세요.') : null;
        $quotas = $was === null ? [] : Quota::clean($req->get('quotas'), $sites);
        Db::transaction(function () use ($items, $sites, $was, $quotas) {
            foreach ($was === null ? [] : $sites as $id) {
                Db::query('DELETE FROM attendance_shift_quotas WHERE site_id = ?', [$id]);
            }
            foreach ($quotas as $x) {
                Db::insert('attendance_shift_quotas', $x);
            }
            foreach ($sites as $id) { // 쓰지 않는 근무지의 근무조는 그대로 둠
                Db::query('DELETE FROM attendance_shifts WHERE site_id = ?', [$id]);
            }
            foreach ($items as $x) {
                Db::insert('attendance_shifts', $x);
            }
        });
        Audit::log('attendance', 'shifts', null, 'update', ['before' => $before, 'after' => $items] + ($was === null ? [] : ['quota_before' => $was, 'quota_after' => $quotas]));
        return ['ok' => true];
    }

    // ───────── 근무지 위치 (근태 수정 권한) ─────────

    public function sites(Request $req): array
    {
        $this->ready();
        return ['approval' => self::needsApproval(false), 'items' => Db::all("SELECT s.id, s.name, s.address, s.lat, s.lng, s.source, s.radius_m, s.active,
                (SELECT COUNT(*) FROM attendance_scans a WHERE a.source = 'app' AND a.place = 'in' AND a.center = s.name AND a.scanned_at > NOW() - INTERVAL 30 DAY) AS in_count,
                (SELECT ROUND(AVG(a.distance_m)) FROM attendance_scans a WHERE a.source = 'app' AND a.place = 'in' AND a.center = s.name AND a.scanned_at > NOW() - INTERVAL 30 DAY) AS in_distance,
                (SELECT ROUND(AVG(a.accuracy_m)) FROM attendance_scans a WHERE a.source = 'app' AND a.place = 'in' AND a.center = s.name AND a.scanned_at > NOW() - INTERVAL 30 DAY) AS in_accuracy,
                (SELECT COUNT(*) FROM punch_requests q WHERE q.center = s.name AND q.status <> 'draft' AND q.punched_at > NOW() - INTERVAL 30 DAY) AS out_count
                FROM attendance_sites s ORDER BY s.active DESC, s.name"),
            'names' => array_column(Db::all('SELECT DISTINCT center FROM attendance_scans WHERE center IS NOT NULL AND work_date > CURDATE() - INTERVAL 100 DAY ORDER BY center LIMIT 100'), 'center')];
    }

    /** 근무지 밖에서 누른 기록에 사유를 붙여 승인 요청. 사유를 적기 전에는 관리자에게 안 보임 */
    public function reason(Request $req): array
    {
        $u = $this->user();
        $reason = Input::str($req->input(), 'reason', 300);
        if (!$reason) {
            throw HttpException::validation(['reason' => '사유를 적어 주세요.']);
        }
        $n = Db::query("UPDATE punch_requests SET reason = ?, status = 'wait' WHERE id = ? AND user_id = ? AND status = 'draft' AND punched_at > NOW() - INTERVAL 30 MINUTE", [$reason, $req->id(), $u['id']])->rowCount();
        if (!$n) {
            throw new HttpException(409, '시간이 지나 요청할 수 없습니다. 출근이나 퇴근을 다시 눌러 주세요.');
        }
        return ['ok' => true];
    }

    /** 승인 기다리는 기록 (근태 수정 권한) */
    public function requests(Request $req): array
    {
        if (!LoginGuard::ready()) {
            return ['items' => []];
        }
        $why = PunchPoints::ready() ? ', q.why' : '';
        $items = PunchPoints::attach(Db::all("SELECT q.id, q.user_id, q.kind, q.punched_at, q.reason, q.place, q.distance_m, q.accuracy_m, q.center, u.name, u.company$why
            FROM punch_requests q JOIN users u ON u.id = q.user_id WHERE q.status = 'wait' ORDER BY q.punched_at"));
        return [
            'items' => array_map(fn($q) => ['company' => Affiliation::shown($q['company'])] + $q, $items),
            'map_key' => RouteController::mapKey(),
            'sites' => Db::all('SELECT name, lat, lng, radius_m FROM attendance_sites WHERE active = 1'),
        ];
    }

    /** 승인하면 누른 시각이 출퇴근 시각이 됨. 본인 것은 본인이 승인할 수 없음 (대표는 됨) */
    public function decide(Request $req): array
    {
        $this->ready();
        $ok = Input::bool($req->input(), 'approve');
        Db::transaction(function () use ($req, $ok) {
            $q = Db::one("SELECT * FROM punch_requests WHERE id = ? AND status = 'wait' FOR UPDATE", [$req->id()]) ?? throw new HttpException(404, '이미 처리했거나 없는 요청입니다.');
            if ((int)$q['user_id'] === Auth::id() && Auth::user()['role'] !== 'ceo') {
                throw new HttpException(403, '본인 기록은 다른 관리자가 승인해야 합니다.');
            }
            if ($ok) {
                Db::insert('attendance_scans', json_decode($q['data'], true));
            }
            Db::query('UPDATE punch_requests SET status = ?, decided_by = ?, decided_at = NOW() WHERE id = ?', [$ok ? 'approved' : 'rejected', Auth::id(), $q['id']]);
            Audit::log('attendance', 'punch_request', (int)$q['id'], $ok ? 'approve' : 'reject', ['user_id' => $q['user_id'], 'kind' => $q['kind'], 'at' => $q['punched_at']]);
        });
        return ['ok' => true];
    }

    /** 근무지 밖에서 찍을 때: 승인받아야 인정(1, 기본) / 찍히고 '센터 밖' 표시만(0) */
    public function saveRule(Request $req): array
    {
        $this->ready();
        $v = Input::bool($req->input(), 'approval');
        Db::query("INSERT INTO attendance_settings (name, value) VALUES ('punch_approval', ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [$v]);
        Audit::log('attendance', 'site_rule', null, 'update', ['approval' => $v]);
        return ['ok' => true];
    }

    /** 사용 중인 근무지가 하나도 없으면 안인지 밖인지 알 수 없으므로 '위치 모름'으로 찍히게 둠 */
    private static function needsApproval(bool $needSite = true): bool
    {
        return Db::value("SELECT value FROM attendance_settings WHERE name = 'punch_approval'") !== '0'
            && (!$needSite || (bool)Db::value('SELECT id FROM attendance_sites WHERE active = 1 LIMIT 1'));
    }

    public function saveSite(Request $req): array
    {
        $this->ready();
        $in = $req->input();
        $id = $req->id();
        $old = $id ? (Db::one('SELECT * FROM attendance_sites WHERE id = ?', [$id]) ?? throw new HttpException(404, '없는 근무지입니다.')) : null;
        $name = Input::str($in, 'name', 100);
        $radius = Input::int($in, 'radius_m') ?? 50;
        $errors = [];
        if (!$name) {
            $errors['name'] = '근무지 이름을 적어 주세요.';
        } elseif (Db::value('SELECT id FROM attendance_sites WHERE name = ? AND id <> ?', [$name, $id])) {
            $errors['name'] = '이미 있는 근무지입니다.';
        }
        if ($radius < 30 || $radius > 3000) {
            $errors['radius_m'] = '범위는 30~3,000m로 적어 주세요.';
        }
        $address = Input::str($in, 'address', 255);
        $point = self::point($in);
        $source = $point ? (($in['source'] ?? '') === 'here' ? 'here' : 'manual') : 'address';
        if (!$point && !$address) {
            $errors['address'] = '주소를 적거나 [지금 위치로]를 눌러 주세요.';
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
        if (!$point && $old && $address === $old['address']) {
            $point = [(float)$old['lat'], (float)$old['lng']];
            $source = $old['source'];
        }
        if (!$point) {
            $point = RouteController::pointOf($address) ?? throw HttpException::validation(['address' => '주소의 위치를 찾지 못했습니다. 근무지에서 [지금 위치로]를 눌러 주세요.']);
        }
        $data = ['name' => $name, 'address' => $address, 'lat' => round($point[0], 6), 'lng' => round($point[1], 6), 'source' => $source, 'radius_m' => $radius, 'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1];
        if ($old) {
            Db::update('attendance_sites', $data, $id);
        } else {
            $id = Db::insert('attendance_sites', $data);
        }
        Audit::log('attendance', 'site', $id, $old ? 'update' : 'create', $old ? Audit::diff($old, $data) : $data);
        return ['id' => $id];
    }

    // ───────── 도우미 ─────────

    /** 근태 관리에 쓰는 이름. 다른 직원과 겹치면 아이디 끝 네 자리를 붙여 섞이지 않게 */
    public static function workerName(array $u): string
    {
        $name = $u['attendance_name'] ?: $u['name'];
        return SignupController::taken($name, (int)$u['id']) ? $name . '(' . substr($u['login_id'], -4) . ')' : $name;
    }

    /** 직원(users 한 줄) → attendance_scans.worker_key. 설문·앱 기록을 함께 찾을 때 씀 */
    public static function workerKey(array $u): string
    {
        return SignupController::nameKey(self::workerName($u));
    }

    /** 근무 형태는 앱에서 받지 않고(12-23 사용자) 설문 등에 마지막으로 적힌 값을 이어 씀 (백암센터 리퍼실 퇴근 시각 판정에 필요) */
    public static function lastJob(string $key): ?string
    {
        return Db::value('SELECT job FROM attendance_scans WHERE worker_key = ? AND job IS NOT NULL AND removed_at IS NULL ORDER BY scanned_at DESC LIMIT 1', [$key]) ?: null;
    }

    /** 마지막으로 찍은 기록. 승인을 기다리는 것도 포함 (출근이 승인 전이어도 퇴근 근무조가 이어지게) */
    private function last(string $key, int $userId): ?array
    {
        $a = Db::one('SELECT kind, scanned_at, work_date, shift, center, company FROM attendance_scans WHERE worker_key = ? AND removed_at IS NULL ORDER BY scanned_at DESC LIMIT 1', [$key]);
        $b = Db::one("SELECT data FROM punch_requests WHERE user_id = ? AND status = 'wait' ORDER BY punched_at DESC LIMIT 1", [$userId]);
        $b = $b ? json_decode($b['data'], true) : null;
        return $b && (!$a || $b['scanned_at'] > $a['scanned_at']) ? $b : $a;
    }

    /** @return array{0:string,1:?string,2:?int,3:?int} [in·out·none, 가장 가까운 근무지, 거리(m), 휴대폰이 알려 준 오차(m)] */
    private function locate(array $in): array
    {
        $p = self::point($in);
        $acc = Input::num($in, 'accuracy');
        $acc = $p && $acc !== null ? (int)min(max(0, round($acc)), 1000000) : null;
        $best = null;
        foreach ($p ? Db::all('SELECT name, lat, lng, radius_m FROM attendance_sites WHERE active = 1') : [] as $s) {
            $m = self::meters($p[0], $p[1], (float)$s['lat'], (float)$s['lng']);
            $over = $m - (int)$s['radius_m'];
            if ($best === null || $over < $best[0]) {
                $best = [$over, $s['name'], (int)round($m)];
            }
        }
        // 오차가 200m 넘으면(기지국으로 짐작한 위치) 안인지 밖인지 알 수 없음
        if (!$best || $acc > 200) {
            return ['none', $best[1] ?? null, null, $acc];
        }
        return [$best[0] <= 0 ? 'in' : 'out', $best[1], $best[2], $acc];
    }

    private static function point(array $in): ?array
    {
        $lat = Input::num($in, 'lat');
        $lng = Input::num($in, 'lng');
        return $lat !== null && $lng !== null && abs($lat) <= 90 && abs($lng) <= 180 && ($lat || $lng) ? [$lat, $lng] : null;
    }

    private static function meters(float $a, float $b, float $c, float $d): float
    {
        $h = sin(deg2rad($c - $a) / 2) ** 2 + cos(deg2rad($a)) * cos(deg2rad($c)) * sin(deg2rad($d - $b) / 2) ** 2;
        return 12742000 * asin(min(1, sqrt($h)));
    }

    private function user(): array
    {
        $this->ready();
        $u = Auth::user();
        if (!Auth::isStaff($u)) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        return $u;
    }

    private function ready(): void
    {
        if (!LoginGuard::ready()) {
            throw new HttpException(503, '앱 출퇴근 준비가 아직 끝나지 않았습니다. setup.php 로 DB 업데이트(080)를 먼저 실행해 주세요.');
        }
    }
}
