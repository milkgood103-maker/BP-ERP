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

class UserController
{
    public function index(Request $req): array
    {
        $rows = Db::all(
            'SELECT u.id, u.login_id, u.name, u.role, u.partner_id, u.center_id, u.phone, u.active, u.last_login_at,
                    c.name AS center_name,
                    CASE u.role WHEN "carrier" THEN (SELECT name FROM carriers WHERE id = u.partner_id)
                                WHEN "customer" THEN (SELECT name FROM customers WHERE id = u.partner_id) END AS partner_name
             FROM users u LEFT JOIN centers c ON c.id = u.center_id ' . (StaffController::ready() ? 'WHERE u.no_login = 0 ' . (SignupController::instant() ? 'AND u.link_pending = 0 ' : '') : '') . '
             ORDER BY u.active DESC, FIELD(u.role,"ceo","lead","senior","manager","outsource","worker","carrier","customer"), u.name'
        );
        if (LoginGuard::ready()) {
            $more = array_column(Db::all('SELECT u.id, u.self_signup, u.weak_password, u.company, u.attendance_name, MAX(g.locked) AS locked, MAX(g.locked_until > NOW()) AS waiting
                FROM users u LEFT JOIN login_guards g ON g.guard_key = LOWER(u.login_id) GROUP BY u.id'), null, 'id');
            foreach ($rows as &$u) {
                $u += $more[$u['id']] ?? [];
                $u['company'] = Affiliation::shown($u['company'] ?? null);
            }
            unset($u);
        }
        $perm = Auth::perm();
        $ov = Auth::overrides();
        $matrix = [];
        foreach (array_keys($perm['labels']) as $role) {
            $matrix[$role] = Auth::expand(Auth::roleDefault($role));
        }
        foreach ($rows as &$u) {
            $u['permissions'] = Auth::expand(Auth::permissionsFor($u['role'], (int)$u['id']));
            $u['custom'] = $u['role'] !== 'ceo' && isset($ov['user'][(string)$u['id']]);
        }
        unset($u);
        return [
            'items' => $rows, 'roles' => $perm['labels'], 'matrix' => $matrix,
            'role_custom' => array_keys($ov['role'] ?? []),
            'keys' => Auth::KEYS, 'external_keys' => Auth::EXTERNAL_KEYS,
            'can_edit_permissions' => Auth::user()['role'] === 'ceo',
        ];
    }

    public function store(Request $req): array
    {
        $data = $this->validate($req->input(), true);
        $note = $this->ownName($data, 0);
        $id = Db::insert('users', $data);
        Audit::log('core', 'user', $id, 'create', ['login_id' => $data['login_id'], 'role' => $data['role']]);
        return ['id' => $id, 'note' => $note];
    }

    public function update(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM users WHERE id = ?', [$id]);
        if (!$before) {
            throw new HttpException(404, '사용자가 없습니다.');
        }
        if (!empty($before['no_login'])) {
            throw new HttpException(409, '아직 가입하지 않은 직원입니다. [직원 등록]에서 고쳐 주세요.');
        }
        if (!empty($before['link_pending'])) {
            throw new HttpException(409, '새로 가입한 사람입니다. 누구인지 먼저 확인해 주세요.');
        }
        // 대표 계정(비밀번호·역할 포함)은 대표만 고침
        if ($before['role'] === 'ceo' && Auth::user()['role'] !== 'ceo') {
            throw new HttpException(403, '대표 계정은 대표만 수정할 수 있습니다.');
        }
        $data = $this->validate($req->input(), false, $id, $before);
        $data['updated_at'] = date('Y-m-d H:i:s');
        if ($id === Auth::id() && isset($data['active']) && !$data['active']) {
            throw HttpException::validation(['active' => '본인 계정은 비활성화할 수 없습니다.']);
        }
        $note = null;
        if (LoginGuard::ready() && !in_array($data['role'], ['carrier', 'customer'], true)) {
            $note = in_array($before['role'], ['carrier', 'customer'], true) ? $this->ownName($data, $id) : SignupController::keepName($before, $data, (bool)Input::bool($req->input(), 'name_ok'));
        }
        Db::update('users', $data, $id);
        if (isset($data['password_hash']) || (isset($data['active']) && !$data['active'])) {
            Db::query('DELETE FROM api_tokens WHERE user_id = ?', [$id]); // 비밀번호 변경·비활성화 시 강제 로그아웃
        }
        if (isset($data['password_hash'])) {
            LoginGuard::unlock($data['login_id']);
            LoginGuard::forgetDevices($id);
        }
        $logged = $data;
        unset($logged['password_hash'], $logged['updated_at'], $logged['weak_password']);
        Audit::log('core', 'user', $id, 'update', Audit::diff($before, $logged) + (isset($data['password_hash']) ? ['password' => '변경'] : []));
        return ['ok' => true, 'note' => $note];
    }

    /** 이름이 같은 직원이 있으면 새 계정의 근태 관리 이름을 "홍길동B"로 나눔. 나누지 않으면 두 사람 모두 출퇴근 기록을 못 찾음 (12-29) */
    private function ownName(array &$data, int $id): ?string
    {
        if (!LoginGuard::ready() || in_array($data['role'], ['carrier', 'customer'], true) || !empty($data['attendance_name'])) {
            return null;
        }
        $free = SignupController::freeName($data['name'], $id);
        if ($free === $data['name']) {
            return null;
        }
        $data['attendance_name'] = $free;
        return "이름이 같은 직원이 있어 이 계정의 근태 관리 이름을 \"{$free}\"(으)로 했습니다. 출퇴근 설문에도 \"{$free}\"(으)로 적어야 합니다. 같은 사람이면 이 계정을 끄고 원래 직원과 연결해 주세요.";
    }

    /** 비밀번호를 여러 번 틀려 잠긴 계정 풀기 */
    public function unlock(Request $req): array
    {
        $u = Db::one('SELECT id, login_id FROM users WHERE id = ?', [$req->id()]) ?? throw new HttpException(404, '사용자가 없습니다.');
        LoginGuard::unlock($u['login_id']);
        Audit::log('core', 'user', (int)$u['id'], 'unlock');
        return ['ok' => true];
    }

    private function validate(array $in, bool $create, int $id = 0, array $before = []): array
    {
        $roles = array_keys(Auth::perm()['labels']);
        $data = [
            'login_id' => Input::str($in, 'login_id', 50),
            'name' => Input::str($in, 'name', 50),
            'role' => Input::str($in, 'role', 20),
            'partner_id' => Input::int($in, 'partner_id'),
            'center_id' => Input::int($in, 'center_id'),
            'phone' => Input::str($in, 'phone', 30),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        Input::required($data, ['login_id' => '아이디', 'name' => '이름', 'role' => '역할']);
        $errors = [];
        if (!empty($before['self_signup']) && $data['login_id'] !== $before['login_id']) {
            $data['login_id'] = Password::mobile($data['login_id']) ?? '';
            if ($data['login_id'] === '') {
                $errors['login_id'] = '앱에서 가입한 직원의 아이디는 휴대폰 번호만 됩니다.';
            }
        }
        if (array_key_exists('attendance_name', $before) && array_key_exists('attendance_name', $in)) {
            $data['company'] = Affiliation::kept(Input::str($in, 'company', 100), $before['company'] ?? null);
            $data['attendance_name'] = Input::str($in, 'attendance_name', 80);
            if ($data['attendance_name'] !== null && $data['attendance_name'] !== $before['attendance_name']) {
                SignupController::assertName($data['attendance_name'], $id);
            }
        }
        if (!in_array($data['role'], $roles, true)) {
            $errors['role'] = '역할이 올바르지 않습니다.';
        }
        if (isset($errors['login_id'])) {
            // 위에서 이미 안내함
        } elseif (!preg_match('/^[A-Za-z0-9._-]{3,50}$/', $data['login_id'])) {
            $errors['login_id'] = '아이디는 영문·숫자 3자 이상입니다.';
        } elseif (Db::value('SELECT id FROM users WHERE login_id = ? AND id <> ?', [$data['login_id'], $id])) {
            $errors['login_id'] = '이미 쓰는 아이디입니다.';
        }
        if (in_array($data['role'], ['carrier', 'customer'], true)) {
            $table = $data['role'] === 'carrier' ? 'carriers' : 'customers';
            if (!$data['partner_id'] || !Db::value("SELECT id FROM $table WHERE id = ?", [$data['partner_id']])) {
                $errors['partner_id'] = '소속 회사를 선택하세요.';
            }
        } else {
            $data['partner_id'] = null;
        }
        $pw = (string)($in['password'] ?? '');
        if ($create || $pw !== '') {
            $error = Password::error($pw, (string)$data['role']);
            if ($error) {
                $errors['password'] = $error;
            } else {
                if (LoginGuard::ready()) {
                    $data['weak_password'] = Password::strong($pw) ? 0 : 1;
                }
                $data['password_hash'] = password_hash($pw, PASSWORD_DEFAULT);
            }
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
        self::assertRole((string)$data['role'], $id, $before['role'] ?? null);
        return $data;
    }

    /**
     * 직급을 바꿀 때의 규칙. [권한 관리]와 [직원 등록]이 같이 씀.
     * 대표 계정은 대표만 고치고 본인 직급은 못 바꾸므로, 마지막 대표가 없어지는 일은 생기지 않음
     */
    public static function assertRole(string $role, int $id, ?string $before): void
    {
        $ceo = Auth::user()['role'] === 'ceo';
        if ($before === 'ceo' && !$ceo) {
            throw new HttpException(403, '대표 계정은 대표만 수정할 수 있습니다.');
        }
        if ($role === 'ceo' && !$ceo) {
            throw new HttpException(403, '대표 권한은 대표만 지정할 수 있습니다.');
        }
        if ($before !== null && $id === Auth::id() && $role !== $before) {
            throw HttpException::validation(['role' => '본인 직급은 스스로 바꿀 수 없습니다.']);
        }
    }
}
