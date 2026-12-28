<?php
declare(strict_types=1);

namespace App\Core;

/** 로그인과 권한. 권한표는 사용자 시안("시스템 운영 제안" 엑셀의 사용자관리 시트)을 따름 */
class Auth
{
    public const ROLES = [
        'head' => '센터장', 'manager' => '매니저', 'op' => 'OP', 'field' => '현장운영',
        'customer' => '고객사', 'hub' => '지방거점', 'installer' => '설치팀', 'partner' => '협력사',
    ];
    /** 높을수록 위. 자기보다 위 권한의 사용자는 보이지 않음 */
    public const RANK = ['head' => 4, 'manager' => 3, 'op' => 2, 'field' => 1, 'customer' => 0, 'hub' => 0, 'installer' => 0, 'partner' => 0];
    /** 만들고 고칠 수 있는 권한 */
    public const GRANT = [
        'head' => ['head', 'manager', 'op', 'field', 'customer', 'hub', 'installer', 'partner'],
        'manager' => ['op', 'field', 'customer', 'installer', 'partner'],
        'op' => ['field', 'customer', 'installer', 'partner'],
        'field' => ['field'],
        'customer' => ['customer'],
        'hub' => ['installer'],
        'partner' => ['partner'],
        'installer' => [],
    ];
    private const STAFF = ['head', 'manager', 'op', 'field'];
    private const CAN = [
        'master.view' => ['head', 'manager', 'op'],
        'master.edit' => ['head', 'manager', 'op'],
        'choice.edit' => ['head', 'manager'],          // 정산 등급, 카테고리 등 고르는 항목 만들기
        'item.view' => ['head', 'manager', 'op', 'field', 'customer'],
        'item.edit' => ['head', 'manager', 'op'],
        'inbound.view' => ['head', 'manager', 'op', 'field'],
        'inbound.edit' => ['head', 'manager', 'op'],
        'inbound.confirm' => ['head', 'manager', 'op'],
        'inbound.cancel' => ['head', 'manager'],
        'stock.view' => ['head', 'manager', 'op', 'field', 'customer'],
        'user.manage' => ['head', 'manager', 'op', 'field', 'customer', 'hub', 'partner'],
    ];
    /** 없는 아이디도 비밀번호를 맞춰 보는 시간이 같게 */
    private const NO_USER_HASH = '$2y$10$qxHHQwnH3vhc4D842QWOPOj533H9wbx2EJwXxeHnXcB106n7sIhza';

    private static ?array $user = null;

    public static function login(string $loginId, string $password, string $device = 'web', $deviceId = null): array
    {
        $loginId = trim($loginId);
        $user = Db::one('SELECT * FROM users WHERE login_id = ? AND active = 1', [$loginId]);
        $key = mb_strtolower($user['login_id'] ?? $loginId);
        $deviceHash = LoginGuard::deviceHash($deviceId);
        $bucket = LoginGuard::begin($key, $user, $deviceHash);
        $ok = password_verify($password, $user['password_hash'] ?? self::NO_USER_HASH);
        if (!$user || !$ok) {
            LoginGuard::failed();
            throw new HttpException(401, '아이디 또는 비밀번호가 맞지 않습니다.');
        }
        LoginGuard::passed($key, $bucket, (int)$user['id'], $deviceHash);
        $token = bin2hex(random_bytes(32));
        Db::query('DELETE FROM api_tokens WHERE expires_at < NOW()');
        Db::insert('api_tokens', [
            'user_id' => $user['id'],
            'token_hash' => hash('sha256', $token),
            'device' => substr($device, 0, 100),
            'expires_at' => date('Y-m-d H:i:s', time() + (int)config('token_days', 30) * 86400),
        ]);
        Db::query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [$user['id']]);
        self::$user = $user;
        return ['token' => $token, 'user' => self::publicUser($user)];
    }

    public static function logout(Request $req): void
    {
        if ($t = $req->bearerToken()) {
            Db::query('DELETE FROM api_tokens WHERE token_hash = ?', [hash('sha256', $t)]);
        }
    }

    public static function requireUser(Request $req): array
    {
        if (self::$user) {
            return self::$user;
        }
        $t = $req->bearerToken() ?? throw new HttpException(401, '로그인이 필요합니다.');
        $row = Db::one(
            'SELECT u.*, t.id AS token_id FROM api_tokens t JOIN users u ON u.id = t.user_id
             WHERE t.token_hash = ? AND t.expires_at > NOW() AND u.active = 1',
            [hash('sha256', $t)]
        ) ?? throw new HttpException(401, '로그인이 만료되었습니다. 다시 로그인하세요.');
        Db::query('UPDATE api_tokens SET last_used_at = NOW() WHERE id = ?', [$row['token_id']]);
        unset($row['token_id']);
        return self::$user = $row;
    }

    public static function user(): array
    {
        return self::$user ?? throw new HttpException(401, '로그인이 필요합니다.');
    }

    public static function id(): ?int
    {
        return self::$user ? (int)self::$user['id'] : null;
    }

    public static function role(): string
    {
        return self::user()['role'];
    }

    public static function can(string $permission): bool
    {
        // 관리자가 정해 준 첫 비밀번호는 바꿀 때까지 자료를 볼 수 없음
        return self::$user && !self::$user['must_change'] && in_array(self::$user['role'], self::CAN[$permission] ?? [], true);
    }

    public static function require(string $permission): void
    {
        if (!self::can($permission)) {
            throw new HttpException(403, self::$user && self::$user['must_change'] ? '비밀번호를 먼저 바꿔 주세요.' : '권한이 없습니다.');
        }
    }

    public static function isStaff(): bool
    {
        return in_array(self::role(), self::STAFF, true);
    }

    /** 고객사 계정이면 자기 회사 번호. 직원은 null (전체) */
    public static function companyScope(): ?int
    {
        return self::isStaff() ? null : (int)self::user()['company_id'];
    }

    /** OP·현장운영은 자기 센터만. 센터장·매니저는 null (전체). 고객사는 센터가 아니라 회사로 거름 */
    public static function centerScope(): ?int
    {
        return in_array(self::role(), ['op', 'field'], true) ? (int)self::user()['center_id'] : null;
    }

    public static function publicUser(array $u): array
    {
        return [
            'id' => (int)$u['id'], 'login_id' => $u['login_id'], 'name' => $u['name'],
            'role' => $u['role'], 'role_label' => self::ROLES[$u['role']] ?? $u['role'],
            'company_id' => $u['company_id'] === null ? null : (int)$u['company_id'],
            'center_id' => $u['center_id'] === null ? null : (int)$u['center_id'],
            'must_change' => (bool)$u['must_change'],
            'grant' => array_intersect_key(self::ROLES, array_flip(self::GRANT[$u['role']] ?? [])),
            'can' => $u['must_change'] ? [] : array_keys(array_filter(self::CAN, fn($r) => in_array($u['role'], $r, true))),
        ];
    }
}
