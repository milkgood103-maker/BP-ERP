<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Crew\Photos;

/**
 * 거래처 사진·파일 (12-31 사용자). 설치팀도 거래처라 같은 표(crew_photos)를 씀: 거래처 관리에서 올린 것과 설치팀 정보에서 올린 것이 같음.
 * 직영설치팀(이었던 곳 포함)에는 기사 개인 서류가 있으므로 거래처 화면에서도 설치팀 권한(crew.view / crew.edit)으로만 봄.
 * 다른 거래처의 사진은 master.view, 파일은 master.edit
 */
class PartnerPhotos extends Photos
{
    protected const LOG = ['transport', 'partner'];
    protected const EACH = '거래처 한 곳';

    /** 거래처가 있고 볼(고칠) 수 있는지 확인 */
    public static function guard(int $id, bool $edit = false): int
    {
        if (!Db::value('SELECT id FROM partners WHERE id = ?', [$id])) {
            throw new HttpException(404, '거래처가 없습니다.');
        }
        if (self::isCrew($id)) {
            if (!Auth::can('crew.view') || ($edit && !Auth::can('crew.edit'))) {
                throw new HttpException(403, $edit ? '직영설치팀의 사진과 파일은 설치팀 등록·수정 권한이 있어야 바꿀 수 있습니다.' : '직영설치팀의 사진과 파일은 설치팀 현황 권한이 있어야 볼 수 있습니다.');
            }
        } elseif ($edit && !Auth::can('master.edit')) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        return $id;
    }

    public static function seesFiles(int $owner): bool
    {
        return Auth::can(self::isCrew($owner) ? 'crew.edit' : 'master.edit');
    }

    /** 지금 직영설치팀이거나, 설치팀 정보·정산이 남아 있는 곳 */
    private static function isCrew(int $id): bool
    {
        return (bool)Db::value("SELECT p.id FROM partners p WHERE p.id = ? AND ((p.is_carrier = 1 AND COALESCE(FIND_IN_SET('crew', p.carrier_roles), 0) > 0)
            OR p.id IN (SELECT partner_id FROM crew_teams) OR p.id IN (SELECT partner_id FROM crew_settlements))", [$id]);
    }
}
