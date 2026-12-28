<?php
declare(strict_types=1);

namespace App\Modules\Base;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\LoginGuard;
use App\Core\Password;
use App\Core\Request;

/** 사용자 관리. 자기보다 위 권한은 보이지 않고, 정해진 아래 권한만 만들고 고칠 수 있음 (Auth::GRANT) */
class UserController
{
    public function index(): array
    {
        [$where, $args] = $this->scope();
        $rows = Db::all(
            "SELECT u.id, u.login_id, u.name, u.phone, u.role, u.company_id, u.center_id, u.active, u.must_change, u.created_at, u.ended_at, u.last_login_at,
                    c.name AS company_name, t.name AS center_name, m.name AS created_by_name, IFNULL(g.locked, 0) AS locked
             FROM users u LEFT JOIN companies c ON c.id = u.company_id LEFT JOIN centers t ON t.id = u.center_id
             LEFT JOIN users m ON m.id = u.created_by LEFT JOIN login_guards g ON g.guard_key = LOWER(u.login_id) AND g.device_hash = ''
             WHERE $where ORDER BY u.active DESC, u.id",
            $args
        );
        foreach ($rows as &$r) {
            $r['role_label'] = Auth::ROLES[$r['role']] ?? $r['role'];
            $r['editable'] = $this->editable($r);
        }
        // 등록할 때 고를 수 있는 회사와 센터 (외부 계정은 자기 것만)
        $me = Auth::user();
        $staffAll = Auth::isStaff();
        return [
            'rows' => $rows,
            'companies' => $staffAll ? Db::all('SELECT id, name, kind FROM companies WHERE active = 1 ORDER BY name') : Db::all('SELECT id, name, kind FROM companies WHERE id = ?', [(int)$me['company_id']]),
            'centers' => Auth::RANK[$me['role']] >= 3 ? Db::all('SELECT id, name FROM centers WHERE active = 1 ORDER BY name') : Db::all('SELECT id, name FROM centers WHERE id = ?', [(int)$me['center_id']]),
        ];
    }

    public function store(Request $req): array
    {
        $in = $req->input();
        $data = $this->read($in, null);
        $loginId = (string)Input::str($in, 'login_id', 50);
        if (!preg_match('/^[A-Za-z0-9]{6,50}$/', $loginId)) {
            throw HttpException::validation(['login_id' => '아이디는 영문과 숫자로 6자리 이상 적어 주세요.']);
        }
        if (Db::value('SELECT id FROM users WHERE login_id = ?', [$loginId])) {
            throw HttpException::validation(['login_id' => '이미 쓰고 있는 아이디입니다.']);
        }
        $pw = (string)($in['password'] ?? '');
        if ($error = Password::error($pw)) {
            throw HttpException::validation(['password' => $error]);
        }
        $id = Db::insert('users', $data + ['login_id' => $loginId, 'password_hash' => password_hash($pw, PASSWORD_DEFAULT), 'must_change' => 1, 'created_by' => Auth::id()]);
        Audit::log('base', 'user', $id, 'create', $data + ['login_id' => $loginId]);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $old = $this->find($req->id());
        $in = $req->input();
        $data = $this->read($in, $old);
        $data['ended_at'] = $data['active'] ? null : ($old['ended_at'] ?? date('Y-m-d H:i:s'));
        $log = Audit::diff($old, $data);
        $pw = (string)($in['password'] ?? '');
        if ($pw !== '') {
            if ($error = Password::error($pw)) {
                throw HttpException::validation(['password' => $error]);
            }
            $data += ['password_hash' => password_hash($pw, PASSWORD_DEFAULT), 'must_change' => 1];
            $log['password'] = '새로 정함';
        }
        if ($old['role'] === 'head' && ($data['role'] !== 'head' || !$data['active'])
            && !Db::value("SELECT id FROM users WHERE role = 'head' AND active = 1 AND id <> ? LIMIT 1", [$old['id']])) {
            throw HttpException::validation(['role' => '센터장이 한 명도 남지 않아 바꿀 수 없습니다.']);
        }
        Db::update('users', $data, (int)$old['id']);
        // 권한·소속·비밀번호가 바뀌거나 종료하면 로그인을 모두 풂
        if ($pw !== '' || !$data['active'] || array_intersect_key($log, ['role' => 1, 'company_id' => 1, 'center_id' => 1])) {
            Db::query('DELETE FROM api_tokens WHERE user_id = ?', [$old['id']]);
        }
        if ($pw !== '') {
            LoginGuard::forgetDevices((int)$old['id']);
            LoginGuard::unlock($old['login_id']);
        }
        Audit::log('base', 'user', (int)$old['id'], 'update', $log);
        return ['id' => (int)$old['id']];
    }

    public function unlock(Request $req): array
    {
        $u = $this->find($req->id());
        LoginGuard::unlock($u['login_id']);
        Audit::log('base', 'user', (int)$u['id'], 'unlock');
        return ['ok' => true];
    }

    /** 볼 수 있는 사용자 */
    private function scope(): array
    {
        $me = Auth::user();
        $rank = Auth::RANK[$me['role']];
        if ($rank >= 3) { // 센터장, 매니저
            $roles = array_keys(array_filter(Auth::RANK, fn($r) => $r <= $rank));
            return ["u.role IN ('" . implode("','", $roles) . "')", []];
        }
        if (in_array($me['role'], ['op', 'field'], true)) { // 자기 센터
            $roles = array_keys(array_filter(Auth::RANK, fn($r) => $r <= $rank));
            return ["u.role IN ('" . implode("','", $roles) . "') AND u.center_id = ?", [(int)$me['center_id']]];
        }
        if ($me['role'] === 'customer') {
            return ["u.role = 'customer' AND u.company_id = ?", [(int)$me['company_id']]];
        }
        $roles = array_unique([$me['role'], ...Auth::GRANT[$me['role']]]); // 지방거점, 협력사: 같은 센터
        return ["u.role IN ('" . implode("','", $roles) . "') AND u.center_id = ?", [(int)$me['center_id']]];
    }

    /** 자기 계정은 여기서 못 고침 (비밀번호는 본인 메뉴에서) */
    private function editable(array $u): bool
    {
        return (int)$u['id'] !== Auth::id() && in_array($u['role'], Auth::GRANT[Auth::role()], true);
    }

    private function find(int $id): array
    {
        [$where, $args] = $this->scope();
        $u = Db::one("SELECT u.* FROM users u WHERE u.id = ? AND $where", [$id, ...$args]) ?? throw new HttpException(404, '없는 사용자입니다.');
        if (!$this->editable($u)) {
            throw new HttpException(403, '고칠 수 없는 사용자입니다.');
        }
        return $u;
    }

    private function read(array $in, ?array $old): array
    {
        $me = Auth::user();
        $data = [
            'name' => Input::str($in, 'name', 50), 'phone' => Input::str($in, 'phone', 30), 'role' => (string)($in['role'] ?? ''),
            'company_id' => Input::int($in, 'company_id'), 'center_id' => Input::int($in, 'center_id'),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        Input::required($data, ['name' => '사용자명', 'phone' => '전화번호']);
        if (!in_array($data['role'], Auth::GRANT[$me['role']], true)) {
            throw HttpException::validation(['role' => '줄 수 없는 권한입니다.']);
        }
        // 센터장·매니저가 아니면 자기 센터(고객사는 자기 회사)로만 등록
        if (Auth::RANK[$me['role']] < 3) {
            $data['center_id'] = $me['center_id'] === null ? null : (int)$me['center_id'];
        }
        if (!Auth::isStaff()) {
            $data['company_id'] = $me['company_id'] === null ? null : (int)$me['company_id'];
        }
        $kind = ['customer' => 'customer', 'partner' => 'partner'][$data['role']] ?? null;
        if ($kind && !CompanyController::exists($data['company_id'], $kind)) {
            throw HttpException::validation(['company_id' => ($kind === 'customer' ? '고객사' : '협력사') . '를 고르세요.']);
        }
        if (!$kind && $data['company_id'] !== null && !Db::value('SELECT id FROM companies WHERE id = ?', [$data['company_id']])) {
            throw HttpException::validation(['company_id' => '없는 업체입니다.']);
        }
        if ($data['center_id'] === null ? $data['role'] !== 'head' && $data['role'] !== 'customer' : !Db::value('SELECT id FROM centers WHERE id = ?', [$data['center_id']])) {
            throw HttpException::validation(['center_id' => '센터를 고르세요.']);
        }
        return $data;
    }
}
