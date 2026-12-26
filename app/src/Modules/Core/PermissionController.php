<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;

/**
 * 권한 관리 (12-22 사용자: 대표가 직급별·직원별로 권한 부여)
 *  - 수정은 대표(ceo)만. 대표 직급·대표 계정은 바꿀 수 없음(항상 전체, 잠김 방지)
 *  - 외부 계정(협력사·고객사)은 Auth::EXTERNAL_KEYS 안에서만
 *  - 직원별 설정이 있으면 직급 기본보다 먼저 적용, permissions = null 이면 설정을 지워 기본값으로
 */
class PermissionController
{
    public function save(Request $req): array
    {
        if ((Auth::user()['role'] ?? '') !== 'ceo') {
            throw new HttpException(403, '권한 관리는 대표만 할 수 있습니다.');
        }
        $scope = (string)$req->get('scope');
        $target = (string)$req->get('target');
        $labels = Auth::perm()['labels'];
        if ($scope === 'role') {
            if (!isset($labels[$target])) {
                throw HttpException::validation(['target' => '직급이 올바르지 않습니다.']);
            }
            $role = $target;
            $name = $labels[$target];
        } elseif ($scope === 'user') {
            $u = Db::one('SELECT id, name, role FROM users WHERE id = ?', [(int)$target]);
            if (!$u) {
                throw new HttpException(404, '사용자가 없습니다.');
            }
            $target = (string)(int)$u['id'];
            $role = $u['role'];
            $name = $u['name'];
        } else {
            throw HttpException::validation(['scope' => '대상이 올바르지 않습니다.']);
        }
        if ($role === 'ceo') {
            throw HttpException::validation(['target' => '대표는 항상 모든 권한을 가집니다. 바꿀 수 없습니다.']);
        }
        $before = $scope === 'role' ? Auth::roleDefault($role) : Auth::permissionsFor($role, (int)$target);
        $in = $req->get('permissions');
        if ($in === null) {
            Db::query('DELETE FROM permission_overrides WHERE scope = ? AND target = ?', [$scope, $target]);
            $after = null;
        } else {
            if (!is_array($in)) {
                throw HttpException::validation(['permissions' => '권한 목록이 올바르지 않습니다.']);
            }
            $after = array_values(array_intersect(Auth::KEYS, array_map('strval', $in)));
            $after = Auth::clampExternal($role, $after);
            Db::query(
                'INSERT INTO permission_overrides (scope, target, permissions, updated_by, updated_at) VALUES (?,?,?,?,NOW())
                 ON DUPLICATE KEY UPDATE permissions = VALUES(permissions), updated_by = VALUES(updated_by), updated_at = NOW()',
                [$scope, $target, json_encode($after), Auth::id()]
            );
        }
        Auth::clearOverrides();
        Audit::log('core', 'permission', $scope === 'user' ? (int)$target : null, 'update', [
            'scope' => $scope, 'target' => $name,
            'before' => implode(',', Auth::expand($before)), 'after' => $after === null ? '기본값' : implode(',', $after),
        ]);
        return ['ok' => true];
    }
}
