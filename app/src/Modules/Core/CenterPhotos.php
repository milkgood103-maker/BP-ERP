<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Crew\Photos;

/** 센터 사진·파일 (12-31 사용자, 193). 규칙은 거래처와 같음: 사진 보기는 master.view, 파일과 올리기·지우기는 master.edit */
class CenterPhotos extends Photos
{
    protected const FOLDER = 'centers';
    protected const TABLE = 'center_photos';
    protected const OWNER = 'center_id';
    protected const OWNERS = 'centers';
    protected const LOG = ['core', 'center'];
    protected const EACH = '센터 한 곳';

    public static function seesFiles(int $owner): bool
    {
        return Auth::can('master.edit');
    }

    public static function counts(): array
    {
        try {
            return parent::counts();
        } catch (\PDOException $e) {
            return []; // 193 전에도 센터 목록은 열리게
        }
    }

    public static function center(int $id): array
    {
        return Db::one('SELECT id, name FROM centers WHERE id = ?', [$id]) ?? throw new HttpException(404, '센터가 없습니다.');
    }
}
