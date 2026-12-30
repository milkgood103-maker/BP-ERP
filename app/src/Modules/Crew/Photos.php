<?php
declare(strict_types=1);

namespace App\Modules\Crew;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Supply\Photos as Files;

/**
 * 설치팀 사진 (12-30 사용자): 팀마다 10장. 파일 확인·저장·보내기는 비품 사진과 같이 쓰고 폴더만 다름(storage/crew).
 * 카페24가 1분 80회 넘는 접속을 막으므로 목록은 작은 그림을 한 번에 보내고, 원본은 눌렀을 때만 하나씩 보냄
 */
class Photos extends Files
{
    public const MAX = 10;
    protected const FOLDER = 'crew';

    /** @return list<array{id:int,thumb:?string,at:string}> */
    public static function list(int $team): array
    {
        return array_map(fn($p) => ['id' => (int)$p['id'], 'thumb' => $p['thumb'], 'at' => $p['created_at']], Db::all('SELECT id, thumb, created_at FROM crew_photos WHERE partner_id = ? ORDER BY id', [$team]));
    }

    /** @return array<int,int> 팀별 장수 */
    public static function counts(): array
    {
        return array_map('intval', array_column(Db::all('SELECT partner_id, COUNT(*) AS n FROM crew_photos GROUP BY partner_id'), 'n', 'partner_id'));
    }

    public static function upload(int $team, array $files, mixed $thumb): void
    {
        if (count($files) !== 1) {
            throw HttpException::validation(['files' => '사진은 한 장씩 보내 주세요.']);
        }
        $saved = self::take($files);
        try {
            Db::transaction(function () use ($team, $saved, $thumb) {
                Db::query('INSERT IGNORE INTO crew_teams (partner_id) VALUES (?)', [$team]);
                Db::value('SELECT partner_id FROM crew_teams WHERE partner_id = ? FOR UPDATE', [$team]); // 두 곳에서 함께 올려도 10장을 넘지 않게
                if ((int)Db::value('SELECT COUNT(*) FROM crew_photos WHERE partner_id = ?', [$team]) >= self::MAX) {
                    throw HttpException::validation(['files' => '사진은 한 팀에 ' . self::MAX . '장까지 올릴 수 있습니다.']);
                }
                $id = Db::insert('crew_photos', $saved[0] + ['partner_id' => $team, 'thumb' => self::thumb($thumb), 'uploaded_by' => Auth::id()]);
                Audit::log('crew', 'team', $team, 'photo_add', ['photo' => $id]);
            });
        } catch (\Throwable $e) {
            self::drop($saved);
            throw $e;
        }
    }

    public static function one(int $id): array
    {
        return Db::one('SELECT * FROM crew_photos WHERE id = ?', [$id]) ?? throw new HttpException(404, '없는 사진입니다.');
    }

    /** 지운 사진의 팀을 돌려줌 */
    public static function delete(int $id): int
    {
        $p = self::one($id);
        Db::query('DELETE FROM crew_photos WHERE id = ?', [$id]);
        self::drop([$p]);
        Audit::log('crew', 'team', (int)$p['partner_id'], 'photo_delete', ['photo' => $id]);
        return (int)$p['partner_id'];
    }

    /** 화면이 만든 작은 JPG(base64). 그림이 아니거나 크면 버림 */
    private static function thumb(mixed $v): ?string
    {
        $raw = is_string($v) && strlen($v) <= 40000 ? base64_decode($v, true) : false;
        return $raw !== false && $raw !== '' && (@getimagesizefromstring($raw)['mime'] ?? '') === 'image/jpeg' ? base64_encode($raw) : null;
    }
}
