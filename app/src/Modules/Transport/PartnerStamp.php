<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;
use App\Modules\Payroll\StaffPrivate;

/**
 * 거래처 도장 (2027-01-02 사용자, 204). 법인 도장이라 암호문으로만 저장하고 주소로 바로 열 수 있는 파일을 만들지 않음.
 *  - 등록·삭제·거래처 창에서 보기: master.edit. 바꾼 기록을 남김
 *  - 쓰는 곳은 재고확인증 하나(DocumentController::show). 확인자(공급자)가 그 거래처일 때만
 */
class PartnerStamp
{
    private const MAX_KB = 90; // 카페24가 128KB 넘는 요청을 막음
    private const MAX_PX = 600;

    /** @return ?array{url:string,w:int,h:int} */
    public static function of(?int $partner): ?array
    {
        if (!$partner) {
            return null;
        }
        try {
            $r = Db::one('SELECT * FROM partner_stamps WHERE partner_id = ?', [$partner]);
        } catch (\PDOException $e) {
            return $e->getCode() === '42S02' ? null : throw $e; // 204 전
        }
        return $r ? ['url' => 'data:image/png;base64,' . base64_encode((string)StaffPrivate::open($r['image'], "partner-stamp:$partner")), 'w' => (int)$r['width'], 'h' => (int)$r['height']] : null;
    }

    public function show(Request $req): array
    {
        return ['stamp' => self::of(self::partner($req->id()))];
    }

    /** {image: PNG data 주소} */
    public function save(Request $req): array
    {
        $id = self::partner($req->id());
        [$png, $w, $h] = self::read($req->input()['image'] ?? null);
        $sealed = StaffPrivate::seal($png, "partner-stamp:$id");
        try {
            Db::query('INSERT INTO partner_stamps (partner_id, image, width, height, updated_by) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE image = VALUES(image), width = VALUES(width), height = VALUES(height), updated_by = VALUES(updated_by)', [$id, $sealed, $w, $h, Auth::id()]);
        } catch (\PDOException $e) {
            throw $e->getCode() === '42S02' ? new HttpException(409, '프로그램 업데이트(setup.php 204)를 마친 뒤 쓸 수 있습니다.') : $e;
        }
        Audit::log('transport', 'partner', $id, 'update', ['stamp' => 'save']);
        return ['stamp' => self::of($id)];
    }

    public function destroy(Request $req): array
    {
        $id = self::partner($req->id());
        if (self::exists($id)) {
            Db::query('DELETE FROM partner_stamps WHERE partner_id = ?', [$id]);
            Audit::log('transport', 'partner', $id, 'update', ['stamp' => 'delete']);
        }
        return ['stamp' => null];
    }

    /** @return array{0:string,1:int,2:int} */
    public static function read(mixed $v): array
    {
        $png = is_string($v) && str_starts_with($v, 'data:image/png;base64,') ? base64_decode(substr($v, 22), true) : false;
        $size = $png ? @getimagesizefromstring($png) : false;
        if (!$size || $size[2] !== IMAGETYPE_PNG || $size[0] < 20 || $size[1] < 20 || max($size[0], $size[1]) > self::MAX_PX || strlen($png) > self::MAX_KB * 1024) {
            throw HttpException::validation(['image' => '도장 그림을 읽지 못했습니다. JPG·PNG 그림을 다시 골라 주세요.']);
        }
        return [$png, $size[0], $size[1]];
    }

    private static function exists(int $id): bool
    {
        try {
            return (bool)Db::value('SELECT 1 FROM partner_stamps WHERE partner_id = ?', [$id]);
        } catch (\PDOException $e) {
            return $e->getCode() === '42S02' ? false : throw $e;
        }
    }

    private static function partner(int $id): int
    {
        return Db::value('SELECT id FROM partners WHERE id = ?', [$id]) ? $id : throw new HttpException(404, '거래처가 없습니다.');
    }
}
