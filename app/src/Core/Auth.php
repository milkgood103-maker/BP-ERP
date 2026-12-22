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

    public static function login(string $loginId, string $password, string $device = 'web'): array
    {
        $user = Db::one('SELECT * FROM users WHERE login_id = ? AND active = 1', [$loginId]);
        if (!$user || !password_verify($password, $user['password_hash'])) {
            throw new HttpException(401, '아이디 또는 비밀번호가 맞지 않습니다.');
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
        'settle.view', 'settle.edit', 'settle.confirm', 'settle.unconfirm',
        'attendance.view', 'attendance.edit',
        'master.view', 'master.edit', 'users.manage',
    ];
    /** 외부 계정이 받을 수 있는 권한 (그 밖은 화면에서 켜도 저장·적용 안 됨: 협력사에 매출, 고객사에 매입 금액 금지) */
    public const EXTERNAL_KEYS = [
        'carrier' => ['transport.dispatch.view', 'transport.amount.purchase', 'transport.attachment.upload'],
        'customer' => ['transport.dispatch.view', 'transport.amount.sale', 'transport.attachment.upload'],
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
        if (!$user) {
            return false;
        }
        return self::matches(self::permissionsFor($user['role'], isset($user['id']) ? (int)$user['id'] : null), $permission);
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

    public static function isInternal(?array $user = null): bool
    {
        $user ??= self::$user;
        return $user && in_array($user['role'], self::perm()['internal'], true);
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
            'internal' => self::isInternal($u),
            'permissions' => self::permissionsFor($u['role'], (int)$u['id']),
        ];
    }
}
