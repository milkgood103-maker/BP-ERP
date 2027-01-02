<?php
declare(strict_types=1);

namespace App\Core;

class Auth
{
    private static ?array $user = null;
    private static ?array $perm = null;

    public static function perm(): array
    {
        return self::$perm ??= require APP_ROOT . '/config/permissions.php';
    }

    /** 임시직. 앱에서 가입한 직원의 처음 직급이고 처음에는 본인 출퇴근만 */
    public const WORKER = 'worker';
    /** 도급사·임시직: 비밀번호가 숫자 4자리부터라 금액·급여·계정 관리는 켤 수 없음 (12-30) */
    public const LIMITED = ['outsource', self::WORKER];
    public const LIMITED_KEYS = [
        'transport.dispatch.view', 'transport.dispatch.edit', 'transport.attachment.upload', 'supply.request', 'inout.view', 'inout.edit', 'master.view',
    ];
    /** 없는 아이디도 비밀번호를 맞춰 보는 시간이 같게 */
    private const NO_USER_HASH = '$2y$10$qxHHQwnH3vhc4D842QWOPOj533H9wbx2EJwXxeHnXcB106n7sIhza';

    public static function login(string $loginId, string $password, string $device = 'web', $deviceId = null): array
    {
        $loginId = trim($loginId);
        $phone = Password::mobile($loginId); // 휴대폰번호 아이디는 하이픈을 넣어도 됨
        $user = Db::one('SELECT * FROM users WHERE login_id = ? AND active = 1', [$loginId])
            ?? ($phone ? Db::one('SELECT * FROM users WHERE login_id = ? AND active = 1', [$phone]) : null);
        $key = mb_strtolower($user['login_id'] ?? $phone ?? $loginId);
        $deviceHash = LoginGuard::deviceHash($deviceId);
        $bucket = LoginGuard::begin($key, $user, $deviceHash);
        $ok = password_verify($password, $user['password_hash'] ?? self::NO_USER_HASH);
        if (!$user || !$ok) {
            LoginGuard::failed();
            throw new HttpException(401, '아이디 또는 비밀번호가 맞지 않습니다.');
        }
        LoginGuard::passed($key, $bucket, (int)$user['id'], $deviceHash);
        // 저장된 비밀번호는 암호화돼 있어 로그인할 때 입력한 값으로만 규칙에 맞는지 알 수 있음
        if (array_key_exists('weak_password', $user) && (int)$user['weak_password'] !== ($weak = Password::strong($password) ? 0 : 1)) {
            Db::query('UPDATE users SET weak_password = ? WHERE id = ?', [$weak, $user['id']]);
            $user['weak_password'] = $weak;
        }
        $token = bin2hex(random_bytes(32));
        $days = (int)config('token_days', 30);
        Db::insert('api_tokens', [
            'user_id' => $user['id'],
            'token_hash' => hash('sha256', $token),
            'device' => substr($device, 0, 100),
            'expires_at' => date('Y-m-d H:i:s', time() + $days * 86400),
        ]);
        Db::query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [$user['id']]);
        self::$user = $user;
        return ['token' => $token, 'user' => self::publicUser($user)];
    }

    public static function logout(Request $req): void
    {
        $t = $req->bearerToken();
        if ($t) {
            Db::query('DELETE FROM api_tokens WHERE token_hash = ?', [hash('sha256', $t)]);
        }
    }

    public static function requireUser(Request $req): array
    {
        if (self::$user) {
            return self::$user;
        }
        $t = $req->bearerToken();
        if (!$t) {
            throw new HttpException(401, '로그인이 필요합니다.');
        }
        $row = Db::one(
            'SELECT u.*, t.id AS token_id FROM api_tokens t JOIN users u ON u.id = t.user_id
             WHERE t.token_hash = ? AND t.expires_at > NOW() AND u.active = 1',
            [hash('sha256', $t)]
        );
        if (!$row) {
            throw new HttpException(401, '로그인이 만료되었습니다. 다시 로그인하세요.');
        }
        Db::query('UPDATE api_tokens SET last_used_at = NOW() WHERE id = ?', [$row['token_id']]);
        unset($row['token_id']);
        return self::$user = $row;
    }

    public static function user(): array
    {
        if (!self::$user) {
            throw new HttpException(401, '로그인이 필요합니다.');
        }
        return self::$user;
    }

    public static function id(): ?int
    {
        return self::$user ? (int)self::$user['id'] : null;
    }

    /** 화면에서 켜고 끄는 권한 키 (권한 관리) */
    public const KEYS = [
        'transport.dispatch.view', 'transport.dispatch.edit', 'transport.dispatch.delete',
        'transport.amount.sale', 'transport.amount.purchase', 'transport.attachment.upload', 'transport.rate.edit',
        'transport.settlement.view', 'transport.settlement.confirm', 'transport.settlement.unconfirm', 'transport.settlement.close',
        'quote.view', 'quote.edit', 'quote.cost', 'quote.delete', 'quote.unconfirm',
        'contract.view', 'contract.edit', 'contract.cost', 'contract.delete',
        'settle.view', 'settle.edit', 'settle.confirm', 'settle.unconfirm', 'settle.original', 'extra.write', 'fault.view', 'fault.edit', 'fixed.view', 'fixed.edit',
        'attendance.view', 'attendance.edit', 'payroll.manage', 'payslip.view', 'crew.view', 'crew.edit', 'crew.account', 'crew.settle.view', 'crew.settle.edit', 'crew.settle.confirm', 'supply.request', 'supply.manage', 'supply.login', 'supply.force', 'inout.view', 'inout.edit', 'inout.amount',
        'expense.view', 'expense.edit', 'profit.view', 'profit.edit', 'master.view', 'master.edit', 'master.account', 'users.manage',
    ];
    /** 외부 계정과 도급사·임시직이 받을 수 있는 권한 (그 밖은 화면에서 켜도 저장·적용 안 됨: 협력사에 매출, 고객사에 매입 금액 금지) */
    public const EXTERNAL_KEYS = [
        'carrier' => ['transport.dispatch.view', 'transport.amount.purchase', 'transport.attachment.upload'],
        'customer' => ['transport.dispatch.view', 'transport.amount.sale', 'transport.attachment.upload'],
        'outsource' => self::LIMITED_KEYS,
        self::WORKER => self::LIMITED_KEYS,
    ];

    private static ?array $overrides = null;

    /** DB 권한 설정 [scope][target] = [키...] (032 전이면 빈 값) */
    public static function overrides(): array
    {
        if (self::$overrides !== null) {
            return self::$overrides;
        }
        self::$overrides = [];
        try {
            foreach (Db::all('SELECT scope, target, permissions FROM permission_overrides') as $r) {
                self::$overrides[$r['scope']][$r['target']] = json_decode((string)$r['permissions'], true) ?: [];
            }
        } catch (\Throwable $e) {
            // 표가 아직 없으면 파일 기본값만
        }
        return self::$overrides;
    }

    public static function clearOverrides(): void
    {
        self::$overrides = null;
    }

    /** 파일 기본값을 화면 키 목록으로 펼침 ('transport.*' 등) */
    public static function expand(array $list): array
    {
        return array_values(array_filter(self::KEYS, fn($k) => self::matches($list, $k)));
    }

    private static function matches(array $list, string $permission): bool
    {
        foreach ($list as $p) {
            if ($p === '*' || $p === $permission) {
                return true;
            }
            if (substr($p, -2) === '.*' && strncmp($permission, substr($p, 0, -1), strlen($p) - 1) === 0) {
                return true;
            }
        }
        return false;
    }

    /** 직급 기본 권한 (DB 설정 > 파일). 대표는 항상 전체(잠김 방지) */
    public static function roleDefault(string $role): array
    {
        if ($role === 'ceo') {
            return ['*'];
        }
        $list = self::overrides()['role'][$role] ?? (self::perm()['roles'][$role] ?? []);
        return self::clampExternal($role, $list);
    }

    /** 사용자 권한: 직원별 설정 > 직급 기본. 대표 직급은 항상 전체 */
    public static function permissionsFor(string $role, ?int $userId = null): array
    {
        if ($role === 'ceo') {
            return ['*'];
        }
        if ($userId !== null && isset(self::overrides()['user'][(string)$userId])) {
            return self::clampExternal($role, self::overrides()['user'][(string)$userId]);
        }
        return self::roleDefault($role);
    }

    public static function can(string $permission, ?array $user = null): bool
    {
        $user ??= self::$user;
        if (!$user || self::mustChangePassword($user)) {
            return false;
        }
        return self::matches(self::granted($user), $permission);
    }

    /** 이 계정에 적용되는 권한. 가입만 하고 아직 누구인지 확인하지 않은 사람(link_pending)은 임시직 권한을 켜 두어도 본인 출퇴근만 */
    private static function granted(array $user): array
    {
        return !empty($user['link_pending']) ? [] : self::permissionsFor($user['role'], isset($user['id']) ? (int)$user['id'] : null);
    }

    /** 매니저 이상은 비밀번호를 규칙에 맞게 바꿀 때까지 회사 자료를 못 봄 (로그인·비밀번호 변경·본인 출퇴근은 됨) */
    public static function mustChangePassword(array $user): bool
    {
        return !empty($user['weak_password']) && in_array($user['role'], Password::STAFF, true);
    }

    /** 외부 역할이면 허용된 키만 남김 */
    public static function clampExternal(string $role, array $list): array
    {
        if (!isset(self::EXTERNAL_KEYS[$role])) {
            return $list;
        }
        return array_values(array_intersect(self::expand($list), self::EXTERNAL_KEYS[$role]));
    }

    public static function require(string $permission): void
    {
        if (!self::can($permission)) {
            throw new HttpException(403, '권한이 없습니다.');
        }
    }

    /** 회사 자료를 보는 직원. 도급사·임시직은 켜 준 권한이 있을 때만 (없으면 본인 출퇴근만) */
    public static function isInternal(?array $user = null): bool
    {
        $user ??= self::$user;
        return $user && (in_array($user['role'], self::perm()['internal'], true) || (in_array($user['role'], self::LIMITED, true) && self::granted($user)));
    }

    /** 출퇴근·추가 근무·연차를 쓰는 직원 (협력사·고객사가 아닌 모두) */
    public static function isStaff(?array $user = null): bool
    {
        $user ??= self::$user;
        return $user && (in_array($user['role'], self::perm()['internal'], true) || in_array($user['role'], self::LIMITED, true));
    }

    /** 외부 사용자의 소속 범위: ['carrier', id] / ['customer', id] / null(내부) */
    public static function scope(): ?array
    {
        $u = self::user();
        if (self::isInternal($u)) {
            return null;
        }
        return [$u['role'], (int)$u['partner_id']];
    }

    public static function publicUser(array $u): array
    {
        $perm = self::perm();
        return [
            'id' => (int)$u['id'],
            'login_id' => $u['login_id'],
            'name' => $u['name'],
            'role' => $u['role'],
            'role_label' => $perm['labels'][$u['role']] ?? $u['role'],
            'partner_id' => $u['partner_id'] !== null ? (int)$u['partner_id'] : null,
            'center_id' => $u['center_id'] !== null ? (int)$u['center_id'] : null,
            'phone' => $u['phone'],
            'mail_bp' => $u['mail_bp'] ?? null,
            'internal' => self::isInternal($u),
            'permissions' => self::mustChangePassword($u) ? [] : self::granted($u),
            'can_punch' => LoginGuard::ready() && self::isStaff($u),
            'can_leave' => self::isStaff($u) && \App\Modules\Attendance\LeaveController::opens($u),
            'must_change_password' => self::mustChangePassword($u),
        ];
    }
}
