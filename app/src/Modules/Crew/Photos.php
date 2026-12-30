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
 * 카페24가 1분 80회 넘는 접속을 막으므로 목록은 작은 그림을 한 번에 보내고, 원본은 눌렀을 때만 하나씩 보냄. 여러 장 내려받기는 압축 파일 하나로 묶어 접속 한 번에 보냄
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

    /** 한 팀에서 고른 사진(없으면 전부) @param int[]|null $ids */
    public static function sendZip(int $team, string $name, ?array $ids): void
    {
        $files = [];
        foreach (self::files($team) as $no => $p) {
            if ($ids === null || in_array((int)$p['id'], $ids, true)) {
                if (!is_file($p['path'])) {
                    throw new HttpException(404, "{$no}번째 사진 파일이 서버에 없습니다. 그 사진을 빼고 골라 받아 주세요.");
                }
                $files[(int)$p['id']] = ['name' => self::fileName($name, $no, $p['path'])] + $p;
            }
        }
        if (!$files || ($ids !== null && count($files) !== count(array_unique($ids)))) {
            throw new HttpException(404, '사진이 바뀌었습니다. 창을 닫고 다시 열어 주세요.');
        }
        Audit::log('crew', 'team', $team, 'photo_download', ['photos' => array_keys($files)]);
        self::zip($files);
    }

    /** 여러 팀의 사진을 팀별 폴더로 (12-30 사용자) @param array<int,string> $teams 팀 id => 이름 */
    public static function sendTeams(array $teams): void
    {
        $files = $lost = $used = [];
        foreach ($teams as $id => $name) {
            $folder = self::safe($name);
            $folder = isset($used[$folder]) ? "$folder ($id)" : $folder; // 이름이 같은 팀
            $used[$folder] = true;
            foreach (self::files($id) as $no => $p) {
                if (is_file($p['path'])) {
                    $files[] = ['name' => "$folder/" . self::fileName($name, $no, $p['path'])] + $p;
                } else {
                    $lost[] = "$name {$no}번째";
                }
            }
        }
        if ($lost) {
            throw new HttpException(404, '사진 파일이 서버에 없습니다: ' . implode(', ', $lost) . '. 팀 정보 창에서 그 사진을 지우고 다시 받아 주세요.');
        }
        if (!$files) {
            throw new HttpException(404, '등록한 사진이 없습니다.');
        }
        Audit::log('crew', 'team', null, 'photo_download', ['teams' => array_keys($teams), 'count' => count($files)]);
        self::zip($files);
    }

    /** @return array<int, array{id:int,path:string,at:int}> 번호(1부터) => 사진 */
    private static function files(int $team): array
    {
        $out = [];
        foreach (Db::all('SELECT id, stored_name, created_at FROM crew_photos WHERE partner_id = ? ORDER BY id', [$team]) as $i => $p) {
            $out[$i + 1] = ['id' => (int)$p['id'], 'path' => self::dir() . '/' . $p['stored_name'], 'at' => strtotime($p['created_at'])];
        }
        return $out;
    }

    /** 윈도우에서 쓸 수 없는 글자를 뺀 이름. 폴더 이름은 점으로 끝날 수 없음 */
    private static function safe(string $name): string
    {
        return rtrim(trim(preg_replace('~[\\\\/:*?"<>|\x00-\x1f]+~u', ' ', $name)), '. ') ?: '설치팀';
    }

    private static function fileName(string $team, int $no, string $path): string
    {
        return self::safe($team) . sprintf('_사진%02d.', $no) . pathinfo($path, PATHINFO_EXTENSION);
    }

    /**
     * 압축 파일 하나로 보냄. 사진은 이미 압축되어 있어 그대로 담고(서버에 zip 기능이 없어도 됨),
     * 한 장씩 읽어 바로 내보내므로 장수가 많아도 메모리를 쓰지 않음
     */
    private static function zip(array $files): void
    {
        @set_time_limit(300);
        $list = '';
        $at = 0;
        foreach ($files as &$f) {
            $len = filesize($f['path']);
            $day = getdate($f['at']);
            // 0x800 = 파일 이름이 UTF-8, 압축 방식 0 = 그대로 담음
            $info = pack('vvvvvVVVvv', 20, 0x800, 0, $day['hours'] << 11 | $day['minutes'] << 5 | $day['seconds'] >> 1, ($day['year'] - 1980) << 9 | $day['mon'] << 5 | $day['mday'], hexdec(hash_file('crc32b', $f['path'])), $len, $len, strlen($f['name']), 0);
            $f['head'] = "PK\x03\x04" . $info . $f['name'];
            $list .= "PK\x01\x02" . pack('v', 20) . $info . pack('vvvVV', 0, 0, 0, 0, $at) . $f['name'];
            $at += strlen($f['head']) + $len;
        }
        unset($f);
        $end = "PK\x05\x06" . pack('vvvvVVv', 0, 0, count($files), count($files), strlen($list), $at, 0);
        while (ob_get_level() > 0) {
            ob_end_clean();
        }
        header('Content-Type: application/zip');
        header('Content-Length: ' . ($at + strlen($list) + strlen($end)));
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        foreach ($files as $f) {
            echo $f['head'];
            readfile($f['path']);
        }
        echo $list, $end;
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
