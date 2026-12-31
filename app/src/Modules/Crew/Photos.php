<?php
declare(strict_types=1);

namespace App\Modules\Crew;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Parts;
use App\Modules\Supply\Photos as Files;

/**
 * 설치팀 사진 (12-30 사용자): 팀마다 10장. 파일 확인·저장·보내기는 비품 사진과 같이 쓰고 폴더만 다름(storage/crew).
 * 카페24가 1분 80회 넘는 접속을 막으므로 목록은 작은 그림을 한 번에 보내고, 원본은 눌렀을 때만 하나씩 보냄. 여러 장 내려받기는 압축 파일 하나로 묶어 접속 한 번에 보냄
 * 문서 파일도 같은 표에 둠(162, name 이 있는 줄): 팀마다 10개, 원본 그대로. 사업자등록증·계약서·통장 사본이 들어오므로
 * 전자계약처럼 crew.edit 가 있어야 이름을 보고 열 수 있음. 서버에서 실행되거나 브라우저에서 열리지 않게 .bin 으로 두고 늘 내려받기로 보냄
 * 직원(Core/StaffPhotos)과 거래처(Transport/PartnerPhotos)도 이 규칙을 그대로 쓰고 아래 상수만 바꿈 (12-31 사용자)
 */
class Photos extends Files
{
    public const MAX = 10;
    public const MAX_FILES = 10;
    public const MAX_MB = 10;
    private const ZIP_MB = 500;
    /** 받는 파일과 앞머리. PK = 새 오피스·한글, OLE = 옛 오피스·한글과 암호를 건 새 오피스 */
    private const DOCS = ['pdf' => ['%PDF'], 'xlsx' => ['PK', self::OLE], 'docx' => ['PK', self::OLE], 'pptx' => ['PK', self::OLE], 'hwpx' => ['PK', self::OLE], 'doc' => [self::OLE, '{\rtf', 'PK'], 'ppt' => [self::OLE, 'PK'], 'hwp' => [self::OLE, 'HWP Document', 'PK'], 'xls' => [], 'csv' => [], 'txt' => []];
    private const OLE = "\xD0\xCF\x11\xE0";
    protected const FOLDER = 'crew';
    protected const TABLE = 'crew_photos';
    protected const OWNER = 'partner_id';
    protected const OWNERS = 'partners'; // 두 곳에서 함께 올릴 때 잠글 줄
    protected const LOG = ['crew', 'team'];
    protected const EACH = '한 팀';

    /** 파일을 보고, 사진과 파일을 올리고 지울 수 있는지 */
    public static function seesFiles(int $owner): bool
    {
        return Auth::can('crew.edit');
    }

    /** 창에 보낼 것. 파일을 볼 권한이 없으면 개수만 */
    public static function list(int $team): array
    {
        $all = Db::all('SELECT id, name, size_bytes, thumb, created_at FROM ' . static::TABLE . ' WHERE ' . static::OWNER . ' = ? ORDER BY id', [$team]);
        $edits = static::seesFiles($team);
        $see = $edits ? $all : array_values(array_filter($all, fn($p) => $p['name'] === null));
        return ['items' => array_map(fn($p) => ['id' => (int)$p['id'], 'name' => $p['name'], 'size' => (int)$p['size_bytes'], 'thumb' => $p['thumb'], 'at' => $p['created_at']], $see), 'hidden' => count($all) - count($see), 'edits' => $edits];
    }

    /** @return array<int,array{photos:int,files:int}> 팀별 사진 장수와 파일 개수 */
    public static function counts(): array
    {
        return array_map(fn($r) => ['photos' => (int)$r['n'] - (int)$r['f'], 'files' => (int)$r['f']], array_column(Db::all('SELECT ' . static::OWNER . ', COUNT(*) AS n, COUNT(name) AS f FROM ' . static::TABLE . ' GROUP BY ' . static::OWNER), null, static::OWNER));
    }

    public static function upload(int $team, array $files, mixed $thumb, bool $doc): void
    {
        if (count($files) !== 1) {
            throw HttpException::validation(['files' => '하나씩 보내 주세요.']);
        }
        $saved = $doc ? [self::takeDoc($files[0])] : static::take($files);
        try {
            Db::transaction(function () use ($team, $saved, $thumb, $doc) {
                if (static::class === self::class) {
                    Db::query('INSERT IGNORE INTO crew_teams (partner_id) VALUES (?)', [$team]);
                }
                Db::value('SELECT id FROM ' . static::OWNERS . ' WHERE id = ? FOR UPDATE', [$team]); // 두 곳에서 함께 올려도 10개를 넘지 않게
                if ((int)Db::value('SELECT COUNT(*) FROM ' . static::TABLE . ' WHERE ' . static::OWNER . ' = ? AND name IS ' . ($doc ? 'NOT NULL' : 'NULL'), [$team]) >= ($doc ? self::MAX_FILES : self::MAX)) {
                    throw HttpException::validation(['files' => $doc ? '파일은 ' . static::EACH . '에 ' . self::MAX_FILES . '개까지 올릴 수 있습니다.' : '사진은 ' . static::EACH . '에 ' . self::MAX . '장까지 올릴 수 있습니다.']);
                }
                $id = Db::insert(static::TABLE, $saved[0] + [static::OWNER => $team, 'thumb' => $doc ? null : self::thumb($thumb), 'uploaded_by' => Auth::id()]);
                Audit::log(static::LOG[0], static::LOG[1], $team, $doc ? 'file_add' : 'photo_add', [$doc ? 'file' : 'photo' => $id]);
            });
        } catch (\Throwable $e) {
            static::drop($saved);
            throw $e;
        }
    }

    /** 파일 이름과 앞머리가 맞는지 보고 원본 그대로 둠 */
    private static function takeDoc(array $f): array
    {
        $name = self::docName((string)$f['name']);
        if ($f['error'] !== UPLOAD_ERR_OK || $f['size'] < 1 || $f['size'] > self::MAX_MB * 1024 * 1024) {
            throw HttpException::validation(['files' => "$name: " . self::MAX_MB . 'MB 이하의 파일만 올릴 수 있습니다. 빈 파일은 올릴 수 없습니다.']);
        }
        if ($why = self::problem($name, (string)file_get_contents($f['tmp_name'], false, null, 0, 1024))) {
            throw HttpException::validation(['files' => "$name: $why"]);
        }
        $stored = date('Y/m/') . bin2hex(random_bytes(12)) . '.bin';
        $path = static::dir() . "/$stored";
        if (!is_dir(dirname($path)) && !@mkdir(dirname($path), 0775, true) && !is_dir(dirname($path))) {
            throw new HttpException(500, '저장 폴더를 만들 수 없습니다.');
        }
        if (!Parts::move($f['tmp_name'], $path)) {
            throw new HttpException(500, '파일 저장에 실패했습니다.');
        }
        return ['stored_name' => $stored, 'mime' => 'application/octet-stream', 'size_bytes' => (int)filesize($path), 'name' => $name];
    }

    /** 받을 수 없는 까닭. 괜찮으면 null */
    public static function problem(string $name, string $head): ?string
    {
        $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        if (!isset(self::DOCS[$ext])) {
            return '올릴 수 없는 형식입니다. PDF, 엑셀, 워드, 한글, 파워포인트, CSV, TXT 파일을 올려 주세요.';
        }
        if (str_starts_with($head, 'MZ') || str_starts_with($head, "\x7fELF") || str_starts_with($head, '#!') || stripos($head, '<?php') !== false) {
            return '실행 파일은 올릴 수 없습니다.';
        }
        foreach (self::DOCS[$ext] as $sign) {
            if ($ext === 'pdf' ? str_contains($head, $sign) : str_starts_with($head, $sign)) {
                return null;
            }
        }
        return self::DOCS[$ext] ? '파일 내용이 ' . strtoupper($ext) . ' 형식이 아닙니다. 원래 프로그램에서 다시 저장해 올려 주세요.' : null;
    }

    /** 폴더와 보이지 않는 글자를 빼고, 길면 확장자를 남기고 자름 */
    public static function docName(string $name): string
    {
        $name = preg_replace('~^.*[\\\\/]~us', '', mb_scrub($name, 'UTF-8'));
        $name = trim(preg_replace(['~\p{C}+~u', '~[\\\\/:*?"<>|]+~u'], ['', ' '], $name));
        $ext = pathinfo($name, PATHINFO_EXTENSION);
        $base = $ext === '' ? $name : mb_substr($name, 0, mb_strlen($name) - mb_strlen($ext) - 1);
        return (mb_substr(trim($base), 0, 150) ?: '파일') . ($ext === '' ? '' : '.' . mb_substr($ext, 0, 10));
    }

    public static function one(int $id): array
    {
        return Db::one('SELECT * FROM ' . static::TABLE . ' WHERE id = ?', [$id]) ?? throw new HttpException(404, '이미 지웠거나 없는 사진·파일입니다.');
    }

    public static function send(array $p): void
    {
        if ($p['name'] === null) {
            parent::send($p);
            return;
        }
        if (!static::seesFiles((int)$p[static::OWNER])) {
            throw new HttpException(403, '파일은 등록·수정 권한이 있어야 열 수 있습니다.');
        }
        $path = static::dir() . '/' . $p['stored_name'];
        if (!is_file($path)) {
            throw new HttpException(404, '파일이 서버에 없습니다.');
        }
        Audit::log(static::LOG[0], static::LOG[1], (int)$p[static::OWNER], 'file_download', ['file' => (int)$p['id']]);
        header('Content-Type: application/octet-stream');
        header("Content-Disposition: attachment; filename*=UTF-8''" . rawurlencode($p['name']));
        header('Content-Length: ' . filesize($path));
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        readfile($path);
    }

    /** 한 팀에서 고른 사진과 파일(없으면 전부) @param int[]|null $ids */
    public static function sendZip(int $team, string $name, ?array $ids): void
    {
        $files = [];
        foreach (static::files($team, $name) as $p) {
            if ($ids === null || in_array((int)$p['id'], $ids, true)) {
                if (!is_file($p['path'])) {
                    throw new HttpException(404, "서버에 없는 파일입니다: {$p['name']}. 빼고 골라 받아 주세요.");
                }
                $files[$p['id']] = $p;
            }
        }
        if (!$files || ($ids !== null && count($files) !== count(array_unique($ids)))) {
            throw new HttpException(404, '사진이나 파일이 바뀌었습니다. 창을 닫고 다시 열어 주세요.');
        }
        Audit::log(static::LOG[0], static::LOG[1], $team, 'photo_download', ['photos' => array_keys($files)]);
        self::zip($files);
    }

    /** 여러 팀의 사진과 파일을 팀별 폴더로 (12-30 사용자) @param array<int,string> $teams 팀 id => 이름 */
    public static function sendTeams(array $teams): void
    {
        $files = $lost = $used = [];
        foreach ($teams as $id => $name) {
            $folder = self::safe($name);
            $folder = isset($used[$folder]) ? "$folder ($id)" : $folder; // 이름이 같은 팀
            $used[$folder] = true;
            foreach (static::files($id, $name) as $p) {
                if (is_file($p['path'])) {
                    $files[] = ['name' => "$folder/{$p['name']}"] + $p;
                } else {
                    $lost[] = "$name {$p['name']}";
                }
            }
        }
        if ($lost) {
            throw new HttpException(404, '서버에 없는 파일이 있습니다: ' . implode(', ', $lost) . '. 팀 정보 창에서 지우고 다시 받아 주세요.');
        }
        if (!$files) {
            throw new HttpException(404, '등록한 사진이나 파일이 없습니다.');
        }
        Audit::log(static::LOG[0], static::LOG[1], null, 'photo_download', ['teams' => array_keys($teams), 'count' => count($files)]);
        self::zip($files);
    }

    /** 내려받을 것과 그 이름(겹치면 번호를 붙임). 파일은 볼 권한이 있을 때만 @return list<array{id:int,name:string,path:string,at:int}> */
    protected static function files(int $team, string $name): array
    {
        $out = $used = [];
        $no = 0;
        $see = static::seesFiles($team);
        foreach (Db::all('SELECT id, name, stored_name, created_at FROM ' . static::TABLE . ' WHERE ' . static::OWNER . ' = ? ORDER BY id', [$team]) as $p) {
            if ($p['name'] !== null && !$see) {
                continue;
            }
            $as = $p['name'] ?? self::fileName($name, ++$no, $p['stored_name']);
            for ($n = 2, $base = $as; isset($used[mb_strtolower($as)]); $n++) {
                $as = preg_replace('~(\.[^.]*)?$~u', " ($n)$1", $base, 1);
            }
            $used[mb_strtolower($as)] = true;
            $out[] = ['id' => (int)$p['id'], 'name' => $as, 'path' => static::dir() . '/' . $p['stored_name'], 'at' => strtotime($p['created_at'])];
        }
        return $out;
    }

    /** 윈도우에서 쓸 수 없는 글자를 뺀 이름. 폴더 이름은 점으로 끝날 수 없음 */
    private static function safe(string $name): string
    {
        return rtrim(trim(preg_replace('~[\\\\/:*?"<>|\x00-\x1f]+~u', ' ', $name)), '. ') ?: '이름 없음';
    }

    private static function fileName(string $team, int $no, string $path): string
    {
        return self::safe($team) . sprintf('_사진%02d.', $no) . pathinfo($path, PATHINFO_EXTENSION);
    }

    /**
     * 압축 파일 하나로 보냄. 사진은 이미 압축되어 있어 그대로 담고(서버에 zip 기능이 없어도 됨),
     * 한 장씩 읽어 바로 내보내므로 장수가 많아도 메모리를 쓰지 않음.
     * 암호화한 파일(정산서 원본)은 path 대신 size·crc·write(내보내는 함수)를 줌
     */
    public static function zip(array $files): void
    {
        if (array_sum(array_map(fn($f) => $f['size'] ?? filesize($f['path']), $files)) > self::ZIP_MB * 1024 * 1024) {
            throw new HttpException(422, '한 번에 받기에는 너무 큽니다(' . self::ZIP_MB . 'MB까지). 소속사를 고르거나 팀마다 나누어 받아 주세요.');
        }
        @set_time_limit(300);
        $list = '';
        $at = 0;
        foreach ($files as &$f) {
            $len = $f['size'] ?? filesize($f['path']);
            $day = getdate($f['at']);
            // 0x800 = 파일 이름이 UTF-8, 압축 방식 0 = 그대로 담음
            $info = pack('vvvvvVVVvv', 20, 0x800, 0, $day['hours'] << 11 | $day['minutes'] << 5 | $day['seconds'] >> 1, ($day['year'] - 1980) << 9 | $day['mon'] << 5 | $day['mday'], $f['crc'] ?? hexdec(hash_file('crc32b', $f['path'])), $len, $len, strlen($f['name']), 0);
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
            isset($f['write']) ? $f['write']() : readfile($f['path']);
        }
        echo $list, $end;
    }

    /** 지운 사진·파일의 주인을 돌려줌 */
    public static function delete(int $id): int
    {
        $p = static::one($id);
        Db::query('DELETE FROM ' . static::TABLE . ' WHERE id = ?', [$id]);
        static::drop([$p]);
        Audit::log(static::LOG[0], static::LOG[1], (int)$p[static::OWNER], $p['name'] === null ? 'photo_delete' : 'file_delete', ['photo' => $id]);
        return (int)$p[static::OWNER];
    }

    /** 화면이 만든 작은 JPG(base64). 그림이 아니거나 크면 버림 */
    private static function thumb(mixed $v): ?string
    {
        $raw = is_string($v) && strlen($v) <= 40000 ? base64_decode($v, true) : false;
        return $raw !== false && $raw !== '' && (@getimagesizefromstring($raw)['mime'] ?? '') === 'image/jpeg' ? base64_encode($raw) : null;
    }
}
