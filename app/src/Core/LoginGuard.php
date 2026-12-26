<?php
declare(strict_types=1);

namespace App\Core;

/**
 * 로그인 반복 시도 제한 (12-22: 앱 비밀번호가 숫자 4자리부터라 필요)
 *
 * - 아이디마다 5번 틀리면 10분, 10번이면 30분 잠금. 휴대폰번호 아이디는 15번이면 관리자가 풀 때까지 잠금
 * - 전에 로그인에 성공한 기기는 따로 셈: 남이 다른 기기에서 일부러 틀려도 본인 휴대폰에서는 계속 로그인됨
 * - 없는 아이디도 똑같이 세어, 가입된 번호인지 바깥에서 알 수 없게 함
 * - 접속지(IP)별로는 넉넉하게 막음: 센터 와이파이는 여러 직원이 같은 주소를 씀
 */
class LoginGuard
{
    private const STEP = 5;
    private const LOCK_AT = 15;
    private const IP_FAILS = 60;
    private const IP_MINUTES = 15;

    private static ?bool $ready = null;

    /** 080 적용 전에는 제한 없이 예전처럼 로그인 */
    public static function ready(): bool
    {
        if (self::$ready === null) {
            try {
                Db::value('SELECT fails FROM login_guards LIMIT 1');
                self::$ready = true;
            } catch (\PDOException $e) {
                self::$ready = false;
            }
        }
        return self::$ready;
    }

    public static function deviceHash($id): string
    {
        return is_string($id) && preg_match('/^[a-f0-9]{32,64}$/', $id) ? hash('sha256', $id) : '';
    }

    /** 비밀번호를 맞춰 보기 전에 한 번으로 셈 (동시에 여러 번 보내도 넘지 못하게). 돌려준 값은 passed() 에 넘김 */
    public static function begin(string $key, ?array $user, string $device): string
    {
        if (!self::ready()) {
            return '';
        }
        $key = mb_substr($key, 0, 80);
        $known = $device !== '' && $user && Db::value('SELECT user_id FROM login_devices WHERE user_id = ? AND device_hash = ?', [$user['id'], $device]);
        $bucket = $known ? $device : '';
        // 서버 앞에 중계 서버가 있으면 모두 같은 주소로 보일 수 있으므로, 전에 로그인한 기기는 주소 제한에 안 걸리게 함
        if (!$known) {
            self::assertAddress('ip', self::IP_FAILS, self::IP_MINUTES);
        }
        // 대표는 풀어 줄 사람이 없을 수 있어 시간 잠금만
        $role = $user['role'] ?? '';
        $hard = $role !== 'ceo' && (Password::mobile($key) !== null || in_array($role, [Auth::WORKER, 'temp'], true));
        $error = Db::transaction(function () use ($key, $bucket, $hard) {
            Db::query('INSERT IGNORE INTO login_guards (guard_key, device_hash, since) VALUES (?, ?, NOW())', [$key, $bucket]);
            $g = Db::one('SELECT fails, locked, GREATEST(CEIL(TIMESTAMPDIFF(SECOND, NOW(), locked_until) / 60), 0) AS waiting FROM login_guards WHERE guard_key = ? AND device_hash = ? FOR UPDATE', [$key, $bucket]);
            if ((int)$g['locked'] === 1) {
                return '비밀번호를 여러 번 틀려 잠겼습니다. 대표나 수석매니저에게 풀어 달라고 해 주세요.';
            }
            if ((int)$g['waiting'] > 0) {
                return '비밀번호를 여러 번 틀려 잠시 잠겼습니다. ' . (int)$g['waiting'] . '분 뒤에 다시 해 주세요.';
            }
            $n = (int)$g['fails'] + 1;
            $minutes = $n % self::STEP === 0 ? ($n <= self::STEP ? 10 : 30) : 0;
            Db::query('UPDATE login_guards SET fails = ?, locked = ?, locked_until = IF(? > 0, NOW() + INTERVAL ? MINUTE, NULL) WHERE guard_key = ? AND device_hash = ?',
                [$n, $hard && $n >= self::LOCK_AT ? 1 : 0, $minutes, $minutes, $key, $bucket]);
            return null;
        });
        if ($error) {
            throw new HttpException(429, $error);
        }
        return $bucket;
    }

    public static function failed(): void
    {
        if (self::ready()) {
            self::countAddress('ip', self::IP_MINUTES);
        }
    }

    public static function passed(string $key, string $bucket, int $userId, string $device): void
    {
        if (!self::ready()) {
            return;
        }
        Db::query('DELETE FROM login_guards WHERE guard_key = ? AND device_hash = ?', [mb_substr($key, 0, 80), $bucket]);
        if ($device !== '') {
            Db::query('INSERT INTO login_devices (user_id, device_hash, last_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE last_at = NOW()', [$userId, $device]);
        }
    }

    /** 관리자가 풀어 줌 */
    public static function unlock(string $loginId): void
    {
        if (self::ready()) {
            Db::query('DELETE FROM login_guards WHERE guard_key = ?', [mb_strtolower($loginId)]);
        }
    }

    /** 비밀번호가 바뀌면 전에 로그인한 기기도 처음부터 다시 */
    public static function forgetDevices(int $userId): void
    {
        if (self::ready()) {
            Db::query('DELETE FROM login_devices WHERE user_id = ?', [$userId]);
        }
    }

    public static function assertAddress(string $kind, int $max, int $minutes): void
    {
        $n = Db::value('SELECT fails FROM login_guards WHERE guard_key = ? AND device_hash = "" AND since > NOW() - INTERVAL ' . $minutes . ' MINUTE', [self::address($kind)]);
        if ((int)$n >= $max) {
            throw new HttpException(429, '이 인터넷 주소에서 시도가 너무 많습니다. 잠시 뒤에 다시 해 주세요.');
        }
    }

    public static function countAddress(string $kind, int $minutes): void
    {
        Db::query("INSERT INTO login_guards (guard_key, device_hash, fails, since) VALUES (?, '', 1, NOW())
            ON DUPLICATE KEY UPDATE fails = IF(since > NOW() - INTERVAL $minutes MINUTE, fails + 1, 1), since = IF(since > NOW() - INTERVAL $minutes MINUTE, since, NOW())", [self::address($kind)]);
    }

    private static function address(string $kind): string
    {
        return $kind . ':' . ($_SERVER['REMOTE_ADDR'] ?? '');
    }
}
