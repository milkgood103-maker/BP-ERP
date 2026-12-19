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

    public static function permissionsFor(string $role): array
    {
        return self::perm()['roles'][$role] ?? [];
    }

    public static function can(string $permission, ?array $user = null): bool
    {
        $user ??= self::$user;
        if (!$user) {
            return false;
        }
        foreach (self::permissionsFor($user['role']) as $p) {
            if ($p === '*' || $p === $permission) {
                return true;
            }
            if (substr($p, -2) === '.*' && strncmp($permission, substr($p, 0, -1), strlen($p) - 1) === 0) {
                return true;
            }
        }
        return false;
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
            'permissions' => self::permissionsFor($u['role']),
        ];
    }
}
