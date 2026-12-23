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

/**
 * 앱 회원가입 (12-22 사용자: 아이디 = 휴대폰번호, 비밀번호·이름). 대표·수석이 승인해야 로그인됨
 * 소속은 가입할 때 받지 않고 직원 등록이나 승인에서 관리자가 정함 (12-23 사용자)
 * 가입 화면은 누구나 볼 수 있으므로 이미 있는 번호인지, 어떤 상태인지는 알려 주지 않음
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
        $hash = password_hash($pw, PASSWORD_DEFAULT); // 이미 있는 번호여도 걸리는 시간이 같게 먼저 만듦
        Db::query("DELETE FROM signups WHERE status = 'rejected' AND decided_at < NOW() - INTERVAL 30 DAY");
        // 대기 중인 번호로 다시 신청하면 처음 신청을 그대로 둠 (남이 비밀번호를 바꿔치기하지 못하게)
        $old = Db::value("SELECT id FROM signups WHERE phone = ? AND status = 'pending'", [$phone]);
        if ($old) {
            Db::query('UPDATE signups SET repeats = repeats + 1 WHERE id = ?', [$old]);
        } elseif ((int)Db::value("SELECT COUNT(*) FROM signups WHERE status = 'pending'") < self::MAX_PENDING) {
            Db::insert('signups', ['phone' => $phone, 'password_hash' => $hash, 'weak_password' => Password::strong($pw) ? 0 : 1, 'name' => $name, 'consent_at' => date('Y-m-d H:i:s')]);
        } else {
            throw new HttpException(503, '지금은 가입 신청이 너무 많습니다. 관리자에게 알려 주세요.');
        }
        return ['ok' => true];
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

    /** 승인 대기 목록 */
    public function index(Request $req): array
    {
        if (!LoginGuard::ready()) {
            return ['items' => [], 'companies' => [], 'used' => []];
        }
        $rows = Db::all("SELECT id, phone, name, company, repeats, created_at FROM signups WHERE status = 'pending' ORDER BY id");
        $staff = array_map(fn($s) => ['company' => Affiliation::shown($s['company'])] + $s, StaffController::waiting());
        $users = Db::all('SELECT id, login_id, name, phone, attendance_name FROM users' . (StaffController::ready() ? ' WHERE no_login = 0' : ''));
        $sheet = array_column(Db::all('SELECT worker_key, company FROM attendance_scans WHERE removed_at IS NULL AND work_date > CURDATE() - INTERVAL 100 DAY ORDER BY scanned_at'), 'company', 'worker_key'); // 이름마다 마지막 소속
        foreach ($rows as &$r) {
            $r['account'] = $r['same_phone'] = $r['same_name'] = null;
            $r['matches'] = []; // 등록해 둔 직원 가운데 번호나 이름이 같은 사람 {직원 id: phone·name}
            foreach ($staff as $s) {
                if ($m = StaffController::match($r, $s)) {
                    $r['matches'][$s['id']] = $m;
                }
            }
            $r['matches'] = (object)$r['matches'];
            $r['in_sheet'] = array_key_exists(self::nameKey($r['name']), $sheet); // 승인하면 설문 기록과 이어짐
            $r['company'] = Affiliation::shown($r['company']);
            $r['sheet_company'] = Affiliation::shown($sheet[self::nameKey($r['name'])] ?? null);
            foreach ($users as $u) {
                if ($u['login_id'] === $r['phone']) {
                    $r['account'] = $u['name'];
                } elseif (Password::mobile((string)$u['phone']) === $r['phone']) {
                    $r['same_phone'] = $u['login_id'];
                }
                if (self::nameKey($u['attendance_name'] ?: $u['name']) === self::nameKey($r['name'])) {
                    $r['same_name'] = $u['login_id'];
                }
            }
        }
        unset($r);
        return ['items' => $rows, 'staff' => $staff, 'companies' => self::companyNames(), 'used' => array_values(array_filter(array_column(Db::all("SELECT DISTINCT company FROM attendance_scans WHERE company IS NOT NULL AND work_date > CURDATE() - INTERVAL 100 DAY ORDER BY company LIMIT 100"), 'company'), [Affiliation::class, 'shown']))];
    }

    /** 승인. staff_id 가 있으면 등록해 둔 직원에게 아이디·비밀번호를 붙이고(급여·근태가 그대로 이어짐), 'new' 면 새 직원.
     *  직급을 고르지 않으면 본인 출퇴근만 되는 '직원'. 직급은 나중에 사용자 수정에서 바꿈 */
    public function approve(Request $req): array
    {
        $s = $this->pending($req);
        $in = $req->input();
        $role = Input::str($in, 'role', 20) ?? Auth::WORKER;
        $labels = Auth::perm()['labels'];
        if (!isset($labels[$role]) || in_array($role, ['carrier', 'customer'], true)) {
            throw HttpException::validation(['role' => '직급이 올바르지 않습니다.']);
        }
        if ($role === 'ceo' && Auth::user()['role'] !== 'ceo') {
            throw new HttpException(403, '대표 권한은 대표만 지정할 수 있습니다.');
        }
        if (Db::value('SELECT id FROM users WHERE login_id = ?', [$s['phone']])) {
            throw new HttpException(409, '이미 계정이 있는 번호입니다. 본인이 맞으면 사용자 목록에서 비밀번호를 다시 정해 주세요.');
        }
        $link = (string)($in['staff_id'] ?? '');
        if ($link === '' && array_filter(StaffController::waiting(), fn($x) => StaffController::match($s, $x))) {
            throw HttpException::validation(['staff_id' => '등록한 직원 가운데 번호나 이름이 같은 사람이 있습니다. 연결할지 골라 주세요.']);
        }
        $link = ctype_digit($link) ? (int)$link : 0;
        $attendance = Input::str($in, 'attendance_name', 80) ?? $s['name'];
        self::assertName($attendance, $link);
        $id = Db::transaction(function () use ($s, $role, $in, $attendance, $link) {
            $data = [
                'login_id' => $s['phone'], 'password_hash' => $s['password_hash'], 'name' => $s['name'], 'role' => $role, 'phone' => $s['phone'], 'active' => 1,
                'self_signup' => 1, 'weak_password' => $s['weak_password'], 'company' => Input::str($in, 'company', 100) ?? $s['company'],
                'attendance_name' => $attendance, 'location_consent_at' => $s['consent_at'],
            ];
            if ($link) {
                if (!StaffController::ready() || !Db::value('SELECT id FROM users WHERE id = ? AND no_login = 1 AND active = 1 FOR UPDATE', [$link])) {
                    throw HttpException::validation(['staff_id' => '이미 연결됐거나 없는 직원입니다. 화면을 새로 열어 주세요.']);
                }
                unset($data['name']); // 이름은 회사가 등록한 것을 씀
                if ($data['company'] === null) {
                    unset($data['company']);
                }
                Db::update('users', $data + ['no_login' => 0, 'updated_at' => date('Y-m-d H:i:s')], $link);
                $id = $link;
            } else {
                $id = Db::insert('users', $data);
            }
            Db::query("UPDATE signups SET status = 'approved', password_hash = NULL, user_id = ?, decided_by = ?, decided_at = NOW() WHERE id = ?", [$id, Auth::id(), $s['id']]);
            Audit::log('core', 'user', $id, $link ? 'link' : 'create', ['login_id' => $s['phone'], 'role' => $role, 'via' => 'signup']);
            return $id;
        });
        LoginGuard::unlock($s['phone']);
        return ['id' => $id];
    }

    public function reject(Request $req): array
    {
        $s = $this->pending($req);
        Db::query("UPDATE signups SET status = 'rejected', password_hash = NULL, decided_by = ?, decided_at = NOW() WHERE id = ?", [Auth::id(), $s['id']]);
        Audit::log('core', 'signup', (int)$s['id'], 'reject');
        return ['ok' => true];
    }

    public static function nameKey(string $name): string
    {
        return mb_strtolower(preg_replace('/\s+/u', '', $name));
    }

    /** 근태 관리 이름은 직원마다 달라야 함 (같으면 두 사람 기록이 합쳐짐) */
    public static function assertName(string $name, int $userId): void
    {
        foreach (Db::all('SELECT id, name, attendance_name FROM users WHERE id <> ? AND role NOT IN ("carrier", "customer")', [$userId]) as $u) {
            if (self::nameKey($u['attendance_name'] ?: $u['name']) === self::nameKey($name)) {
                throw HttpException::validation(['attendance_name' => '같은 근태 이름을 쓰는 직원이 있습니다. "' . $name . 'B"처럼 구분해 주세요.']);
            }
        }
    }

    private function pending(Request $req): array
    {
        $this->ready();
        return Db::one("SELECT * FROM signups WHERE id = ? AND status = 'pending'", [$req->id()]) ?? throw new HttpException(404, '이미 처리했거나 없는 신청입니다.');
    }

    private function ready(): void
    {
        if (!LoginGuard::ready()) {
            throw new HttpException(503, '회원가입 준비가 아직 끝나지 않았습니다. 관리자에게 알려 주세요.');
        }
    }
}
