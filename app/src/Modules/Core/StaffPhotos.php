<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Db;
use App\Modules\Crew\Photos;

/** 직원 사진·파일 (12-31 사용자, 163). 규칙은 설치팀 사진과 같고 표와 폴더만 다름. 직원 등록 화면(users.manage)에서만 보고 올림 */
class StaffPhotos extends Photos
{
    protected const FOLDER = 'staff';
    protected const TABLE = 'staff_photos';
    protected const OWNER = 'user_id';
    protected const OWNERS = 'users';
    protected const LOG = ['core', 'staff'];
    protected const EACH = '직원 한 명';

    public static function seesFiles(int $owner): bool
    {
        return true; // 이 화면에 들어온 사람은 모두 봄 (routes: users.manage, 대표 것은 대표만)
    }

    public static function counts(): array
    {
        try {
            return parent::counts();
        } catch (\PDOException $e) {
            return []; // 163 전에도 직원 목록은 열리게
        }
    }

    /** 직원을 지울 때 함께 지움 */
    public static function clear(int $user): void
    {
        try {
            $all = Db::all('SELECT stored_name FROM staff_photos WHERE user_id = ?', [$user]);
        } catch (\PDOException $e) {
            return;
        }
        Db::query('DELETE FROM staff_photos WHERE user_id = ?', [$user]);
        self::drop($all);
    }
}
