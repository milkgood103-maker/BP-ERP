<?php
declare(strict_types=1);

namespace App\Modules\Supply;

use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Parts;
use App\Modules\Transport\AttachmentController;

/** 비품 도착 사진(arrive)과 구매 화면 캡처(buy). 12-24 사용자: 종류마다 한 건에 4장. 웹에서 바로 열 수 없는 storage 에 두고, 보기는 권한을 확인한 뒤 서버가 보냄 */
class Photos
{
    public const MAX = 4;
    protected const FOLDER = 'supplies'; // 설치팀 사진(Crew/Photos)은 다른 폴더
    private const TYPES = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp'];

    /** @param int[] $ids @return array<int, list<array>> 요청 번호별 사진 */
    public static function of(array $ids, string $kind = 'arrive'): array
    {
        $out = [];
        foreach (array_chunk($ids, 500) as $some) {
            foreach (Db::all('SELECT id, request_id, uploaded_by FROM supply_photos WHERE request_id IN (' . implode(',', array_fill(0, count($some), '?')) . ') AND kind = ? ORDER BY id', [...$some, $kind]) as $p) {
                $out[(int)$p['request_id']][] = ['id' => (int)$p['id'], 'mine' => (int)$p['uploaded_by'] === Auth::id()];
            }
        }
        return $out;
    }

    /** 올린 파일을 확인하고 제자리에 둠. 표에는 아직 안 적음 @return list<array{stored_name:string,mime:string,size_bytes:int}> */
    public static function take(array $files, string $kind = 'arrive'): array
    {
        if (count($files) > static::MAX) {
            throw HttpException::validation(['files' => '사진은 ' . static::MAX . '장까지 올릴 수 있습니다.']);
        }
        $types = [];
        foreach ($files as $f) {
            $mime = $f['error'] === UPLOAD_ERR_OK && $f['size'] <= 15 * 1024 * 1024 ? (new \finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']) : '';
            $types[] = isset(self::TYPES[$mime]) ? $mime : throw HttpException::validation(['files' => $f['name'] . ': 15MB 이하의 사진(JPG·PNG)만 올릴 수 있습니다.']);
        }
        $saved = [];
        try {
            foreach ($files as $i => $f) {
                $name = date('Y/m/') . bin2hex(random_bytes(12)) . '.' . self::TYPES[$types[$i]];
                $path = static::dir() . "/$name";
                if (!is_dir(dirname($path)) && !@mkdir(dirname($path), 0775, true) && !is_dir(dirname($path))) {
                    throw new HttpException(500, '저장 폴더를 만들 수 없습니다.');
                }
                if (!Parts::move($f['tmp_name'], $path)) {
                    throw new HttpException(500, '사진 저장에 실패했습니다.');
                }
                $saved[] = ['stored_name' => $name, 'mime' => $types[$i], 'size_bytes' => 0];
                AttachmentController::shrinkImage($path, $types[$i], $kind === 'buy' ? 4000 : 2000); // 길게 캡처한 화면은 글자가 읽히게 더 크게 둠
                clearstatcache(true, $path);
                $saved[$i]['size_bytes'] = (int)filesize($path);
            }
        } catch (\Throwable $e) {
            self::drop($saved);
            throw $e;
        }
        return $saved;
    }

    /** 요청 줄을 잠근 상태에서 부름 */
    public static function add(int $requestId, array $saved, string $kind = 'arrive'): void
    {
        if ($saved && (int)Db::value('SELECT COUNT(*) FROM supply_photos WHERE request_id = ? AND kind = ?', [$requestId, $kind]) + count($saved) > self::MAX) {
            throw HttpException::validation(['files' => '사진은 한 건에 ' . self::MAX . '장까지 올릴 수 있습니다.']);
        }
        foreach ($saved as $s) {
            Db::insert('supply_photos', $s + ['request_id' => $requestId, 'kind' => $kind, 'uploaded_by' => Auth::id()]);
        }
    }

    public static function drop(array $saved): void
    {
        foreach ($saved as $s) {
            @unlink(static::dir() . '/' . $s['stored_name']);
        }
    }

    public static function find(int $id): array
    {
        return Db::one('SELECT * FROM supply_photos WHERE id = ?', [$id]) ?? throw new HttpException(404, '없는 사진입니다.');
    }

    public static function send(array $p): void
    {
        $path = static::dir() . '/' . $p['stored_name'];
        if (!is_file($path)) {
            throw new HttpException(404, '사진 파일이 없습니다.');
        }
        header('Content-Type: ' . $p['mime']);
        header('Content-Length: ' . filesize($path));
        header('Cache-Control: private, max-age=86400');
        header('X-Content-Type-Options: nosniff');
        readfile($path);
    }

    protected static function dir(): string
    {
        return rtrim((string)config('storage_path'), '/') . '/' . static::FOLDER;
    }
}
