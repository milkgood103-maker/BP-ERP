<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

use App\Core\Db;

/**
 * 출퇴근을 찍은 위치(좌표). 승인하는 사람이 지도로 확인하는 데만 씀 (12-31 사용자)
 * - 따로 동의한 직원(users.point_consent = 1)이 찍은 것만 남기고, DAYS 일이 지나거나 동의를 거두면 지움
 * - 근태·급여 자료에 섞이지 않게 표를 따로 둠. 저장하지 못해도 출퇴근은 그대로 찍힘
 */
class PunchPoints
{
    public const DAYS = 90;
    private const WHY = ['denied', 'off', 'slow', 'none'];

    public static function ready(): bool
    {
        static $ok = null;
        if ($ok === null) {
            try {
                Db::value('SELECT id FROM punch_points LIMIT 1');
                $ok = true;
            } catch (\PDOException) {
                $ok = false;
            }
        }
        return $ok;
    }

    /** 동의 상태: null 아직 안 물음, true 동의, false 저장 안 함 */
    public static function consent(array $u): ?bool
    {
        return isset($u['point_consent']) ? (bool)$u['point_consent'] : null;
    }

    public static function saveConsent(int $userId, bool $yes): void
    {
        Db::transaction(function () use ($userId, $yes) {
            Db::query('UPDATE users SET point_consent = ?, point_consent_at = NOW() WHERE id = ?', [(int)$yes, $userId]);
            if (!$yes) {
                Db::query('DELETE FROM punch_points WHERE user_id = ?', [$userId]);
            }
        });
    }

    /** @param ?array $p [위도, 경도] */
    public static function add(array $u, string $kind, string $at, ?array $p, ?int $accuracy): void
    {
        if (!$p || !self::ready() || self::consent($u) !== true) {
            return;
        }
        try {
            Db::query('INSERT IGNORE INTO punch_points (user_id, kind, punched_at, lat, lng, accuracy_m) VALUES (?, ?, ?, ?, ?, ?)',
                [$u['id'], $kind, $at, round($p[0], 6), round($p[1], 6), $accuracy]);
            self::purge();
        } catch (\PDOException $e) {
            error_log('punch_points: ' . $e->getMessage());
        }
    }

    public static function purge(): void
    {
        Db::query('DELETE FROM punch_points WHERE punched_at < NOW() - INTERVAL ' . self::DAYS . ' DAY');
    }

    /** 사유를 보내지 않고 닫은 기록을 지우기 전에 그 위치도 지움 */
    public static function dropDrafts(int $userId): void
    {
        if (self::ready()) {
            foreach (Db::all("SELECT kind, punched_at FROM punch_requests WHERE user_id = ? AND status = 'draft'", [$userId]) as $q) {
                Db::query('DELETE FROM punch_points WHERE user_id = ? AND punched_at = ? AND kind = ?', [$userId, $q['punched_at'], $q['kind']]);
            }
        }
    }

    public static function why(mixed $v): ?string
    {
        return in_array($v, self::WHY, true) ? $v : null;
    }

    /** 승인 요청에 지도에 그릴 위치를 붙임. at 이번에 찍은 곳, last 이번 위치가 없을 때 그 전에 마지막으로 찍은 곳 */
    public static function attach(array $items): array
    {
        if (!self::ready()) {
            return $items;
        }
        self::purge();
        return array_map(function ($q) {
            $at = Db::one('SELECT kind, punched_at, lat, lng, accuracy_m FROM punch_points WHERE user_id = ? AND punched_at = ? AND kind = ?', [$q['user_id'], $q['punched_at'], $q['kind']]);
            $last = $at ? null : Db::one("SELECT p.kind, p.punched_at, p.lat, p.lng, p.accuracy_m FROM punch_points p
                WHERE p.user_id = ? AND p.punched_at < ? AND NOT EXISTS (SELECT 1 FROM punch_requests d WHERE d.user_id = p.user_id AND d.punched_at = p.punched_at AND d.kind = p.kind AND d.status = 'draft')
                ORDER BY p.punched_at DESC LIMIT 1", [$q['user_id'], $q['punched_at']]);
            return $q + ['at' => $at, 'last' => $last];
        }, $items);
    }
}
