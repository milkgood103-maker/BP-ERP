<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Password;
use App\Core\Request;

/**
 * 직원 등록 (12-23 사용자: 직원을 따로 등록하고, 추후 가입된 내용과 연결).
 * 직원도 users 한 줄. 가입 전에는 no_login = 1 이고, 가입한 사람을 확인(SignupController::link)할 때 같은 줄에 아이디·비밀번호가 붙음
 */
class StaffController
{
    public static function ready(): bool
    {
        static $ready = null;
        if ($ready === null) {
            try {
                Db::value('SELECT no_login FROM users LIMIT 1');
                $ready = true;
            } catch (\PDOException $e) {
                $ready = false; // 093 전
            }
        }
        return $ready;
    }

    public function index(Request $req): array
    {
        $this->assertReady();
        $labels = Auth::perm()['labels'];
        $profiles = $this->profiles();
        $custom = Auth::overrides()['user'] ?? [];
        $photos = StaffPhotos::counts();
        $items = $names = [];
        foreach (Db::all("SELECT u.*, c.name AS center_name FROM users u LEFT JOIN centers c ON c.id = u.center_id WHERE u.role NOT IN ('carrier', 'customer') ORDER BY u.active DESC, u.name, u.id") as $u) {
            $p = $profiles[(int)$u['id']] ?? null;
            $names[SignupController::nameKey($u['attendance_name'] ?: $u['name'])] = true;
            if (!empty($u['link_pending'])) {
                continue; // 새로 가입한 사람은 권한 관리에서 확인한 뒤에 나옴
            }
            $items[] = [
                'id' => (int)$u['id'], 'name' => $u['name'], 'phone' => $u['phone'], 'role' => $u['role'], 'role_label' => $labels[$u['role']] ?? '직원',
                'company' => Affiliation::shown($u['company']), 'center_id' => $u['center_id'], 'center_name' => $u['center_name'], 'attendance_name' => $u['attendance_name'],
                'active' => (int)$u['active'], 'no_login' => (int)$u['no_login'], 'login_id' => $u['no_login'] ? null : $u['login_id'], 'custom' => $u['role'] !== 'ceo' && isset($custom[(string)$u['id']]),
                'emp_no' => $p ? $p['emp_no'] : $u['emp_no'], 'hired_on' => $p ? $p['hired_on'] : $u['hired_on'], 'left_on' => $p['left_on'] ?? null, 'payroll' => (bool)$p,
                'regular' => $p ? $p['regular'] : null, // 급여 설정의 정규직·임시직. 설정이 없으면 화면이 직급으로 봄
            ] + ($photos[(int)$u['id']] ?? ['photos' => 0, 'files' => 0]) + MailProfile::of($u);
        }
        // 출퇴근 기록에는 있는데 등록하지 않은 이름
        $missing = [];
        foreach (Db::all('SELECT worker, worker_key, company, center, work_date FROM attendance_scans WHERE removed_at IS NULL AND work_date > CURDATE() - INTERVAL 60 DAY ORDER BY scanned_at DESC') as $s) {
            if (!isset($names[$s['worker_key']])) {
                $missing[$s['worker_key']] ??= ['name' => $s['worker'], 'company' => Affiliation::shown($s['company']), 'center' => $s['center'], 'last_on' => $s['work_date']];
            }
        }
        return [
            'items' => Affiliation::sortStaff($items), 'missing' => array_values($missing), 'companies' => SignupController::companyNames(),
            'roles' => array_diff_key($labels, ['ceo' => 1, 'carrier' => 1, 'customer' => 1]),
            'waiting' => SignupController::newcomers(),
        ];
    }

    public function store(Request $req): array
    {
        $this->assertReady();
        $data = $this->clean($req->input(), null);
        $id = Db::insert('users', $data + ['login_id' => 'staff-' . bin2hex(random_bytes(8)), 'password_hash' => '!', 'no_login' => 1, 'active' => 1]);
        Audit::log('core', 'staff', $id, 'create', ['role' => $data['role']]);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $before = $this->staff($req);
        $data = $this->clean($req->input(), $before);
        $note = SignupController::keepName($before, $data, (bool)Input::bool($req->input(), 'name_ok'));
        Db::update('users', $data + ['updated_at' => date('Y-m-d H:i:s')], (int)$before['id']);
        if (!$data['active']) {
            Db::query('DELETE FROM api_tokens WHERE user_id = ?', [$before['id']]);
        }
        $role = [];
        if (!$before['no_login'] && isset($data['role'])) {
            $role = Audit::diff($before, ['role' => $data['role']]);
            unset($data['role']);
        }
        Audit::log('core', 'staff', (int)$before['id'], 'update', Audit::diff($before, $data));
        if ($role) {
            Audit::log('core', 'user', (int)$before['id'], 'update', $role); // 권한이 바뀌는 일이라 [권한 관리]와 같은 이력으로
        }
        return ['ok' => true, 'note' => $note];
    }

    /** 고른 직원들의 소속을 한 번에 바꿈 */
    public function company(Request $req): array
    {
        $this->assertReady();
        $name = Input::str($req->input(), 'company', 100);
        if ($name === null || !in_array($name, SignupController::companyNames(), true)) {
            throw HttpException::validation(['company' => '소속을 골라 주세요.']);
        }
        $ids = array_values(array_unique(array_map('intval', (array)$req->get('ids', []))));
        Db::transaction(function () use ($ids, $name) {
            foreach ($ids as $id) {
                $u = Db::one("SELECT id, role, company FROM users WHERE id = ? AND role NOT IN ('carrier', 'customer')", [$id]) ?? throw new HttpException(404, '직원이 없습니다.');
                if ($u['role'] === 'ceo' && Auth::user()['role'] !== 'ceo') {
                    throw new HttpException(403, '대표 정보는 대표만 고칠 수 있습니다.');
                }
                Db::update('users', ['company' => $name, 'updated_at' => date('Y-m-d H:i:s')], $id);
                Audit::log('core', 'staff', $id, 'update', Audit::diff($u, ['company' => $name]));
            }
        });
        return ['ok' => true, 'count' => count($ids)];
    }

    /** 잘못 등록한 직원 지우기. 가입했거나 급여 자료가 있으면 지우지 않음 */
    public function destroy(Request $req): array
    {
        $u = $this->staff($req);
        $id = (int)$u['id'];
        if (!$u['no_login']) {
            throw new HttpException(409, '로그인 계정이 있는 직원은 지울 수 없습니다. 퇴사로 바꿔 주세요.');
        }
        foreach (['payroll_profiles', 'payroll_slips', 'staff_private'] as $t) {
            if (Db::value("SELECT user_id FROM $t WHERE user_id = ? LIMIT 1", [$id])) {
                throw new HttpException(409, '급여 관리에 자료가 있는 직원은 지울 수 없습니다. 퇴사로 바꿔 주세요.');
            }
        }
        Db::query('DELETE FROM users WHERE id = ? AND no_login = 1', [$id]);
        StaffPhotos::clear($id);
        Audit::log('core', 'staff', $id, 'delete', ['name' => $u['name']]);
        return ['ok' => true];
    }

    /** 직원 사진·파일 (12-31 사용자). 대표 것은 대표만: staff() */
    public function photos(Request $req): array
    {
        return StaffPhotos::list((int)$this->staff($req)['id']);
    }

    public function addPhoto(Request $req): array
    {
        $id = (int)$this->staff($req)['id'];
        StaffPhotos::upload($id, $req->files('files') ?: throw HttpException::validation(['files' => '올릴 사진이나 파일을 골라 주세요.']), $req->get('thumb'), (bool)$req->get('doc'));
        return StaffPhotos::list($id);
    }

    public function photoZip(Request $req): void
    {
        $u = $this->staff($req);
        $ids = (string)$req->query('ids', '');
        StaffPhotos::sendZip((int)$u['id'], $u['name'], $ids === '' ? null : array_map('intval', explode(',', $ids)));
    }

    public function photo(Request $req): void
    {
        $p = StaffPhotos::one($req->id());
        $this->allowed((int)$p['user_id']);
        StaffPhotos::send($p);
    }

    public function deletePhoto(Request $req): array
    {
        $this->allowed((int)StaffPhotos::one($req->id())['user_id']);
        return StaffPhotos::list(StaffPhotos::delete($req->id()));
    }

    /** 새 가입자와 이을 수 있는 직원 (등록만 하고 아직 가입 전) */
    public static function waiting(): array
    {
        return self::ready() ? Db::all("SELECT id, name, phone, role, company, attendance_name FROM users WHERE no_login = 1 AND active = 1 ORDER BY name, id") : [];
    }

    /** @return ?string phone 번호가 같음, name 이름만 같음 */
    public static function match(array $signup, array $staff): ?string
    {
        if (Password::mobile((string)$staff['phone']) === $signup['phone']) {
            return 'phone';
        }
        $key = SignupController::nameKey($signup['name']);
        return in_array($key, [SignupController::nameKey($staff['name']), SignupController::nameKey((string)$staff['attendance_name'])], true) ? 'name' : null;
    }

    private function clean(array $in, ?array $before): array
    {
        $id = (int)($before['id'] ?? 0);
        $data = [
            'name' => trim(preg_replace('/\s+/u', ' ', (string)Input::str($in, 'name', 50))),
            'phone' => Input::str($in, 'phone', 30), 'company' => Affiliation::kept(Input::str($in, 'company', 100), $before['company'] ?? null), 'center_id' => Input::int($in, 'center_id'),
            'attendance_name' => Input::str($in, 'attendance_name', 80), 'active' => $before && array_key_exists('active', $in) ? Input::bool($in, 'active') : (int)($before['active'] ?? 1),
        ] + MailProfile::clean($in);
        $errors = [];
        if (mb_strlen($data['name']) < 2) {
            $errors['name'] = '이름을 적어 주세요.';
        }
        if ($data['phone'] !== null) {
            $mobile = Password::mobile($data['phone']);
            if (!$mobile) {
                $errors['phone'] = '휴대폰 번호를 확인해 주세요. 예: 010-1234-5678';
            }
            foreach ($mobile ? Db::all("SELECT * FROM users WHERE id <> ? AND role NOT IN ('carrier', 'customer')", [$id]) : [] as $u) {
                if (!empty($u['link_pending'])) {
                    continue; // 먼저 가입한 사람을 나중에 등록하고 연결할 수 있게
                }
                if ($u['login_id'] === $mobile || Password::mobile((string)$u['phone']) === $mobile) {
                    $errors['phone'] = "이미 {$u['name']} 직원의 번호입니다.";
                }
            }
        }
        if ($data['center_id'] && !Db::value('SELECT id FROM centers WHERE id = ?', [$data['center_id']])) {
            $errors['center_id'] = '센터를 다시 골라 주세요.';
        }
        // 직급: 계정이 있는 직원은 권한이 바뀌므로 [권한 관리]와 같은 규칙으로만 (12-24 사용자). 보내지 않으면 그대로 둠
        if ($before && !$before['no_login']) {
            $role = Input::str($in, 'role', 20);
            if ($role !== null && $role !== $before['role']) {
                if (!isset(Auth::perm()['labels'][$role]) || in_array($role, ['carrier', 'customer'], true)) {
                    $errors['role'] = '직급이 올바르지 않습니다.';
                } else {
                    UserController::assertRole($role, $id, $before['role']);
                    $data['role'] = $role;
                }
            }
        } else {
            $data['role'] = Input::str($in, 'role', 20) ?? Auth::WORKER;
            if (!isset(Auth::perm()['labels'][$data['role']]) || in_array($data['role'], ['ceo', 'carrier', 'customer'], true)) {
                $errors['role'] = '직급이 올바르지 않습니다.';
            }
        }
        // 급여 설정이 있으면 사원번호·입사일은 급여 관리에서만 바꿈
        if (!$before || !isset($this->profiles()[$id])) {
            $data['emp_no'] = Input::str($in, 'emp_no', 40);
            $data['hired_on'] = Input::str($in, 'hired_on', 10);
            $d = $data['hired_on'] === null ? null : \DateTime::createFromFormat('!Y-m-d', $data['hired_on']);
            if ($d === false || ($d && $d->format('Y-m-d') !== $data['hired_on'])) {
                $errors['hired_on'] = '입사일을 확인해 주세요.';
            }
        }
        if ($before && $id === Auth::id() && !$data['active']) {
            $errors['active'] = '본인은 퇴사로 바꿀 수 없습니다.';
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
        if (!$before) {
            SignupController::assertName($data['attendance_name'] ?? $data['name'], 0); // 고칠 때는 SignupController::keepName
        }
        return $data;
    }

    private function staff(Request $req): array
    {
        return $this->allowed($req->id());
    }

    private function allowed(int $id): array
    {
        $this->assertReady();
        $u = Db::one("SELECT * FROM users WHERE id = ? AND role NOT IN ('carrier', 'customer')", [$id]) ?? throw new HttpException(404, '직원이 없습니다.');
        if (!empty($u['link_pending'])) {
            throw new HttpException(409, '새로 가입한 사람입니다. 권한 관리에서 먼저 확인해 주세요.');
        }
        if ($u['role'] === 'ceo' && Auth::user()['role'] !== 'ceo') {
            throw new HttpException(403, '대표 정보는 대표만 고칠 수 있습니다.');
        }
        return $u;
    }

    /** 직원마다 오늘 적용되는 급여 설정에서 사원번호·입사일·퇴사일과 정규직인지만. 금액과 지급처는 이 화면으로 보내지 않음 @return array<int, array> */
    private function profiles(): array
    {
        static $out = null;
        if ($out === null) {
            $out = [];
            foreach (Db::all('SELECT user_id, effective_on, data FROM payroll_profiles ORDER BY effective_on') as $r) {
                if (!isset($out[(int)$r['user_id']]) || $r['effective_on'] <= date('Y-m-d')) {
                    $d = json_decode($r['data'], true);
                    $out[(int)$r['user_id']] = ['emp_no' => $d['emp_no'] ?? null, 'hired_on' => $d['hired_on'] ?? null, 'left_on' => $d['left_on'] ?? null, 'regular' => ($d['kind'] ?? 'regular') === 'regular'];
                }
            }
        }
        return $out;
    }

    private function assertReady(): void
    {
        if (!self::ready()) {
            throw new HttpException(503, '직원 등록 준비가 아직 끝나지 않았습니다. setup.php 로 DB 업데이트(093)를 먼저 실행해 주세요.');
        }
    }
}
