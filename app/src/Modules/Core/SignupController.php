<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\LoginGuard;
use App\Core\Password;
use App\Core\Request;
use App\Modules\Attendance\Fixes;
use App\Modules\Attendance\PunchPoints;
use App\Modules\Attendance\PunchController;

/**
 * 앱 회원가입 (12-22 사용자: 아이디 = 휴대폰번호, 비밀번호·이름). 승인 없이 바로 로그인되고 임시직으로 시작 (12-23 사용자)
 * 번호 인증이 없어 남의 이름이나 번호로도 가입할 수 있으므로, 어느 직원인지는 관리자가 확인해 연결함(link).
 * 그 전에는 users.link_pending = 1: 근태는 "이름(번호 끝자리)"로 따로 쌓이고 등록한 직원의 근태·급여와 이어지지 않음
 * 소속은 가입할 때 받지 않고 직원 등록이나 확인할 때 관리자가 정함 (12-23 사용자)
 */
class SignupController
{
    private const PER_HOUR = 60;   // 센터 와이파이에서 여러 명이 한꺼번에 가입할 수 있게 넉넉히
    private const MAX_PENDING = 300;

    public function store(Request $req): array
    {
        $this->ready();
        $in = $req->input();
        $errors = [];
        $phone = Password::mobile(is_scalar($in['phone'] ?? null) ? (string)$in['phone'] : '');
        if (!$phone) {
            $errors['phone'] = '휴대폰 번호만 아이디로 쓸 수 있습니다. 예: 010-1234-5678';
        }
        $pw = is_scalar($in['password'] ?? null) ? (string)$in['password'] : '';
        if ($e = Password::error($pw, Auth::WORKER)) {
            $errors['password'] = $e;
        }
        $name = trim(preg_replace('/\s+/u', ' ', (string)Input::str($in, 'name', 50)));
        if (mb_strlen($name) < 2 || !preg_match('/^[\p{L}\p{M}\s.\'‘’`-]+$/u', $name)) {
            $errors['name'] = '이름을 적어 주세요.';
        }
        foreach (['agree_privacy' => '개인정보', 'agree_location' => '위치정보'] as $k => $label) {
            if (!Input::bool($in, $k)) {
                $errors[$k] = "$label 이용에 동의해야 가입할 수 있습니다.";
            }
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
        LoginGuard::assertAddress('signup', self::PER_HOUR, 60);
        LoginGuard::countAddress('signup', 60);
        if (Db::value("SELECT id FROM signups WHERE phone = ? AND status = 'rejected'", [$phone])) {
            throw new HttpException(403, '이 번호로는 가입할 수 없습니다. 관리자에게 알려 주세요.');
        }
        if (Db::value('SELECT id FROM users WHERE login_id = ?', [$phone])) {
            throw HttpException::validation(['phone' => '이미 가입한 번호입니다. 로그인해 주세요. 비밀번호를 모르거나 가입한 적이 없으면 관리자에게 알려 주세요.']);
        }
        if ((int)Db::value('SELECT COUNT(*) FROM users WHERE link_pending = 1 AND active = 1') >= self::MAX_PENDING) {
            throw new HttpException(503, '지금은 새로 가입한 사람이 너무 많습니다. 관리자에게 알려 주세요.');
        }
        try {
            $id = Db::insert('users', [
                'login_id' => $phone, 'password_hash' => password_hash($pw, PASSWORD_DEFAULT), 'name' => $name, 'role' => Auth::WORKER, 'phone' => $phone, 'active' => 1,
                'self_signup' => 1, 'weak_password' => Password::strong($pw) ? 0 : 1, 'attendance_name' => self::tempName($name, $phone), 'location_consent_at' => date('Y-m-d H:i:s'), 'link_pending' => 1,
            ]);
        } catch (\PDOException $e) {
            if ($e->getCode() !== '23000') {
                throw $e;
            }
            throw HttpException::validation(['phone' => '이미 가입한 번호입니다. 로그인해 주세요.']); // 두 번 눌림
        }
        Audit::log('core', 'user', $id, 'create', ['login_id' => $phone, 'role' => Auth::WORKER, 'via' => 'signup']);
        return ['ok' => true];
    }

    /** 확인 전 근태 이름. 가입 이름에는 숫자와 괄호를 쓸 수 없어 다른 직원 이름과 같아질 수 없음 */
    private static function tempName(string $name, string $phone): string
    {
        $short = $name . '(' . substr($phone, -4) . ')';
        try {
            self::assertName($short, 0);
            return $short;
        } catch (HttpException $e) {
            return $name . '(' . substr($phone, -8) . ')';
        }
    }

    /** 소속 목록 (이름만). 사용자 관리 권한만 */
    public function companies(Request $req): array
    {
        return ['items' => LoginGuard::ready() ? self::companyNames() : []];
    }

    public function saveCompanies(Request $req): array
    {
        $this->ready();
        $list = $req->input()['items'] ?? null;
        $names = [];
        foreach (is_array($list) ? $list : [] as $v) {
            $v = is_string($v) ? trim(preg_replace('/\s+/u', ' ', $v)) : '';
            if ($v !== '') {
                $names[mb_strtolower($v)] ??= mb_substr($v, 0, 100);
            }
        }
        if (count($names) > 200) {
            throw new HttpException(422, '소속은 200개까지 넣을 수 있습니다.');
        }
        $before = self::companyNames();
        Db::transaction(function () use ($names) {
            Db::query('DELETE FROM companies');
            foreach (array_values($names) as $i => $n) {
                Db::query('INSERT INTO companies (name, sort) VALUES (?, ?)', [$n, $i]);
            }
        });
        Audit::log('core', 'companies', null, 'update', ['before' => $before, 'after' => array_values($names)]);
        return ['items' => array_values($names)];
    }

    public static function companyNames(): array
    {
        return array_column(Db::all('SELECT name FROM companies ORDER BY sort, name'), 'name');
    }

    /** 새로 가입해 아직 확인하지 않은 사람 + 사용을 막은 사람 */
    public function index(Request $req): array
    {
        if (!self::instant()) {
            return ['items' => [], 'blocked' => [], 'staff' => [], 'companies' => LoginGuard::ready() ? self::companyNames() : [], 'used' => []];
        }
        $rows = Db::all('SELECT u.id, u.login_id AS phone, u.name, u.company, u.active, u.created_at, u.last_login_at, MAX(g.locked) AS locked,
                (SELECT COUNT(*) FROM attendance_scans a WHERE a.user_id = u.id AND a.removed_at IS NULL) AS punches
            FROM users u LEFT JOIN login_guards g ON g.guard_key = u.login_id WHERE u.link_pending = 1 GROUP BY u.id ORDER BY u.id');
        $staff = array_map(fn($s) => ['company' => Affiliation::shown($s['company'])] + $s, StaffController::waiting());
        $users = Db::all('SELECT id, login_id, name, phone, attendance_name FROM users WHERE no_login = 0 AND link_pending = 0');
        $sheet = array_column(Db::all('SELECT worker_key, company FROM attendance_scans WHERE removed_at IS NULL AND work_date > CURDATE() - INTERVAL 100 DAY ORDER BY scanned_at'), 'company', 'worker_key'); // 이름마다 마지막 소속
        foreach ($rows as &$r) {
            $r['same_phone'] = $r['same_name'] = null;
            $r['matches'] = []; // 등록해 둔 직원 가운데 번호나 이름이 같은 사람 {직원 id: phone·name}
            foreach ($staff as $s) {
                if ($m = StaffController::match($r, $s)) {
                    $r['matches'][$s['id']] = $m;
                }
            }
            $r['matches'] = (object)$r['matches'];
            $r['in_sheet'] = array_key_exists(self::nameKey($r['name']), $sheet); // 이 이름으로 확인하면 설문 기록과 이어짐
            $r['company'] = Affiliation::shown($r['company']);
            $r['sheet_company'] = Affiliation::shown($sheet[self::nameKey($r['name'])] ?? null);
            foreach ($users as $u) {
                if (Password::mobile((string)$u['phone']) === $r['phone']) {
                    $r['same_phone'] = $u['login_id'];
                }
                if (self::nameKey($u['attendance_name'] ?: $u['name']) === self::nameKey($r['name'])) {
                    $r['same_name'] = $u['login_id'];
                }
            }
        }
        unset($r);
        return [
            'items' => array_values(array_filter($rows, fn($r) => $r['active'])),
            'blocked' => array_merge(
                array_map(fn($r) => ['id' => $r['id'], 'name' => $r['name'], 'phone' => $r['phone'], 'kind' => 'user'], array_values(array_filter($rows, fn($r) => !$r['active']))),
                Db::all("SELECT id, name, phone, 'signup' AS kind FROM signups WHERE status = 'rejected' ORDER BY id")
            ),
            'staff' => $staff, 'companies' => self::companyNames(),
            'used' => array_values(array_filter(array_column(Db::all('SELECT DISTINCT company FROM attendance_scans WHERE company IS NOT NULL AND work_date > CURDATE() - INTERVAL 100 DAY ORDER BY company LIMIT 100'), 'company'), [Affiliation::class, 'shown'])),
        ];
    }

    /** 누구인지 확인. staff_id 가 있으면 등록해 둔 직원에게 아이디·비밀번호를 붙이고(급여·근태가 그대로 이어짐), 'new' 면 새 직원.
     *  그동안 찍은 출퇴근과 추가 근무 신청도 함께 옮김. 로그인은 풀리지 않음 */
    public function link(Request $req): array
    {
        $u = $this->newcomer($req);
        $in = $req->input();
        $role = Input::str($in, 'role', 20) ?? Auth::WORKER;
        $labels = Auth::perm()['labels'];
        if (!isset($labels[$role]) || in_array($role, ['carrier', 'customer'], true)) {
            throw HttpException::validation(['role' => '직급이 올바르지 않습니다.']);
        }
        if ($role === 'ceo' && Auth::user()['role'] !== 'ceo') {
            throw new HttpException(403, '대표 권한은 대표만 지정할 수 있습니다.');
        }
        $link = (string)($in['staff_id'] ?? '');
        if ($link === '' && array_filter(StaffController::waiting(), fn($x) => StaffController::match(['phone' => $u['login_id'], 'name' => $u['name']], $x))) {
            throw HttpException::validation(['staff_id' => '등록한 직원 가운데 번호나 이름이 같은 사람이 있습니다. 연결할지 골라 주세요.']);
        }
        $link = ctype_digit($link) ? (int)$link : 0;
        $attendance = Input::str($in, 'attendance_name', 80) ?? $u['name'];
        self::assertName($attendance, $link ?: (int)$u['id']);
        $id = Db::transaction(function () use ($u, $role, $in, $attendance, $link) {
            $old = (int)$u['id'];
            $u = Db::one('SELECT * FROM users WHERE id = ? AND link_pending = 1 AND active = 1 FOR UPDATE', [$old]) ?? throw new HttpException(404, '이미 확인했거나 없는 가입자입니다.');
            $data = ['role' => $role, 'attendance_name' => $attendance, 'link_pending' => 0, 'updated_at' => date('Y-m-d H:i:s')];
            if (($company = Input::str($in, 'company', 100) ?? $u['company']) !== null) {
                $data['company'] = $company;
            }
            if ($link) {
                if (!Db::value('SELECT id FROM users WHERE id = ? AND no_login = 1 AND active = 1 FOR UPDATE', [$link])) {
                    throw HttpException::validation(['staff_id' => '이미 연결됐거나 없는 직원입니다. 화면을 새로 열어 주세요.']);
                }
                Db::query('UPDATE users SET login_id = ? WHERE id = ?', ["moved-$old", $old]); // 아이디는 하나뿐이라 먼저 비움
                Db::update('users', $data + ['no_login' => 0, 'self_signup' => 1] + array_intersect_key($u, array_flip(['login_id', 'password_hash', 'phone', 'weak_password', 'location_consent_at', 'point_consent', 'point_consent_at', 'last_login_at'])), $link); // 이름은 회사가 등록한 것을 씀
                foreach (array_merge(['api_tokens', 'login_devices', 'attendance_scans', 'punch_requests', 'overtime_requests'], Fixes::ready() ? ['attendance_fixes'] : [], PunchPoints::ready() ? ['punch_points'] : []) as $t) {
                    Db::query("UPDATE $t SET user_id = ? WHERE user_id = ?", [$link, $old]);
                }
                Db::query("DELETE FROM permission_overrides WHERE scope = 'user' AND target = ?", [(string)$old]);
                Db::query('DELETE FROM users WHERE id = ?', [$old]);
            } else {
                Db::update('users', $data, $old);
            }
            $id = $link ?: $old;
            // 확인 전에 "이름(끝자리)"로 쌓인 출퇴근을 이 직원 이름으로
            $as = ['worker' => $attendance, 'worker_key' => mb_substr(self::nameKey($attendance), 0, 80)];
            $job = PunchController::lastJob($as['worker_key']);
            $now = Db::value('SELECT company FROM users WHERE id = ?', [$id]);
            Db::query("UPDATE attendance_scans SET worker = ?, worker_key = ?, company = COALESCE(company, ?), job = COALESCE(job, ?) WHERE user_id = ? AND source = 'app'", [$as['worker'], $as['worker_key'], $now, $job, $id]);
            foreach (Db::all("SELECT id, data FROM punch_requests WHERE user_id = ? AND status IN ('draft', 'wait')", [$id]) as $q) {
                $row = json_decode($q['data'], true);
                $row = $as + ['user_id' => $id, 'company' => $row['company'] ?? $now, 'job' => $row['job'] ?? $job] + $row;
                Db::query('UPDATE punch_requests SET data = ? WHERE id = ?', [json_encode($row, JSON_UNESCAPED_UNICODE), $q['id']]);
            }
            Audit::log('core', 'user', $id, $link ? 'link' : 'confirm', ['login_id' => $u['login_id'], 'role' => $role, 'from' => $old]);
            return $id;
        });
        return ['id' => $id];
    }

    /** 모르는 사람이 가입했을 때: 바로 로그아웃시키고 같은 번호로 다시 가입하지 못하게 */
    public function block(Request $req): array
    {
        $u = $this->newcomer($req);
        Db::query('UPDATE users SET active = 0 WHERE id = ?', [$u['id']]);
        Db::query('DELETE FROM api_tokens WHERE user_id = ?', [$u['id']]);
        Audit::log('core', 'user', (int)$u['id'], 'block', ['login_id' => $u['login_id']]);
        return ['ok' => true];
    }

    public function allow(Request $req): array
    {
        $u = $this->newcomer($req);
        Db::query('UPDATE users SET active = 1 WHERE id = ?', [$u['id']]);
        Audit::log('core', 'user', (int)$u['id'], 'allow', ['login_id' => $u['login_id']]);
        return ['ok' => true];
    }

    /** 전에 가입을 거절한 번호를 다시 가입할 수 있게 */
    public function release(Request $req): array
    {
        $this->ready();
        if (!Db::query("DELETE FROM signups WHERE id = ? AND status = 'rejected'", [$req->id()])->rowCount()) {
            throw new HttpException(404, '이미 풀었거나 없는 번호입니다.');
        }
        Audit::log('core', 'signup', $req->id(), 'release');
        return ['ok' => true];
    }

    public static function nameKey(string $name): string
    {
        return mb_strtolower(preg_replace('/\s+/u', '', $name));
    }

    /** 근태 관리 이름은 직원마다 달라야 함 (같으면 두 사람 기록이 합쳐짐) */
    public static function assertName(string $name, int $userId): void
    {
        if (self::taken($name, $userId, true)) {
            throw HttpException::validation(['attendance_name' => '같은 근태 이름을 쓰는 직원이 있습니다. "' . $name . 'B"처럼 구분해 주세요.']);
        }
    }

    /** 다른 직원(퇴사자 포함)이 쓰는 근태 이름인지. 직원마다 물으면 전 직원을 그때마다 읽으므로 요청 안에서는 한 번만 읽음. 저장할 때는 $fresh */
    public static function taken(string $name, int $userId, bool $fresh = false): bool
    {
        static $names = null;
        if ($names === null || $fresh) {
            $names = [];
            foreach (Db::all('SELECT id, name, attendance_name FROM users WHERE role NOT IN ("carrier", "customer")') as $u) {
                $names[self::nameKey($u['attendance_name'] ?: $u['name'])][(int)$u['id']] = true;
            }
        }
        return (bool)array_diff_key($names[self::nameKey($name)] ?? [], [$userId => 1]);
    }

    /** 비어 있는 근태 이름: 홍길동 → 홍길동B → 홍길동C */
    public static function freeName(string $name, int $userId): string
    {
        $out = $name;
        for ($c = 'B'; self::taken($out, $userId, $out === $name); $c++) {
            $out = $name . $c;
        }
        return $out;
    }

    /**
     * 직원을 고칠 때 출퇴근 기록이 떨어져 나가지 않게 함 (12-29: 이름만 고쳐도 급여가 0원이 되던 오류).
     * 이름만 고쳤으면 근태 관리 이름에 예전 이름을 남기고, 근태 관리 이름을 바꾸면 한 번 더 물음($ok)
     * @return string|null 저장한 뒤 알릴 말
     */
    public static function keepName(array $before, array &$data, bool $ok): ?string
    {
        $id = (int)$before['id'];
        $was = PunchController::workerName($before);
        $set = array_key_exists('attendance_name', $data) ? $data['attendance_name'] : $before['attendance_name'];
        $now = $set ?: ($data['name'] ?? $before['name']);
        if (self::nameKey($now) === self::nameKey($was)) {
            return null;
        }
        $rows = (int)Db::value('SELECT COUNT(*) FROM attendance_scans WHERE worker_key = ? AND removed_at IS NULL', [self::nameKey($was)]);
        if ($rows && !$set && !$before['attendance_name']) {
            $data['attendance_name'] = $was;
            return "출퇴근 기록 {$rows}건이 \"{$was}\"(으)로 쌓여 있어 근태 관리 이름은 \"{$was}\"(으)로 남겼습니다. 출퇴근 설문에는 전처럼 \"{$was}\"(으)로 적어야 합니다.";
        }
        if (self::nameKey($now) !== self::nameKey($before['attendance_name'] ?: $before['name'])) {
            self::assertName($now, $id);
        }
        if ($rows && !$ok) {
            throw new HttpException(409, "출퇴근 기록 {$rows}건이 \"{$was}\"(으)로 쌓여 있습니다. 근태 관리 이름을 \"{$now}\"(으)로 바꾸면 그 기록이 이 직원의 근태와 급여에서 빠집니다.", ['name_ok' => '1']);
        }
        return null;
    }

    /** 확인을 기다리는 새 가입자 수 */
    public static function newcomers(): int
    {
        return self::instant() ? (int)Db::value('SELECT COUNT(*) FROM users WHERE link_pending = 1 AND active = 1') : 0;
    }

    /** 105 를 실행했는지 */
    public static function instant(): bool
    {
        static $ready = null;
        if ($ready === null) {
            try {
                Db::value('SELECT link_pending FROM users LIMIT 1');
                $ready = true;
            } catch (\PDOException $e) {
                $ready = false;
            }
        }
        return $ready;
    }

    private function newcomer(Request $req): array
    {
        $this->ready();
        return Db::one('SELECT * FROM users WHERE id = ? AND link_pending = 1', [$req->id()]) ?? throw new HttpException(404, '이미 확인했거나 없는 가입자입니다.');
    }

    private function ready(): void
    {
        if (!LoginGuard::ready() || !self::instant()) {
            throw new HttpException(503, '회원가입 준비가 아직 끝나지 않았습니다. 관리자에게 알려 주세요.');
        }
    }
}
