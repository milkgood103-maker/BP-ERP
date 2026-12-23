<?php
declare(strict_types=1);

namespace App\Core;

/**
 * 나눠 받은 큰 요청을 합침. 카페24는 요청 본문이 128KB(131,072바이트)를 넘으면 PHP에 닿기 전에 502로 막음.
 * 화면(core.js)이 90KB씩 POST /parts 로 보낸 뒤, 본문 없이 X-Parts: "id:개수" 만 붙여 원래 요청을 보냄.
 * 조각은 storage/parts 에 보낸 사람마다 따로 두고, 합치면 바로 지움
 */
class Parts
{
    private const MAX_SIZE = 131072;
    private const MAX_COUNT = 400;
    private const KEEP = 7200; // 보내다 만 조각은 두 시간 뒤 지움

    public static function put(string $owner, string $id, int $n, string $data): void
    {
        if (!self::valid($id) || $n < 0 || $n >= self::MAX_COUNT || $data === '' || strlen($data) > self::MAX_SIZE) {
            throw new HttpException(422, '나눠 보낸 자료를 읽지 못했습니다. 다시 해 주세요.');
        }
        $dir = self::dir();
        if (!is_dir($dir) && !@mkdir($dir, 0775, true) && !is_dir($dir)) {
            throw new HttpException(500, '저장 폴더를 만들 수 없습니다.');
        }
        if ($n === 0) {
            self::purge();
        }
        // 한 사람당, 그리고 모두 합쳐서 (약 128KB × 3,000 = 384MB) 넘으면 받지 않음
        if (count(glob("$dir/{$owner}_*") ?: []) >= self::MAX_COUNT * 3 || count(glob("$dir/*") ?: []) >= self::MAX_COUNT * 3 * 2.5) {
            throw new HttpException(429, '한꺼번에 보낸 자료가 너무 많습니다. 잠시 뒤 다시 해 주세요.');
        }
        if (@file_put_contents(self::path($owner, $id, $n), $data) !== strlen($data)) {
            throw new HttpException(500, '파일 저장에 실패했습니다.');
        }
    }

    /** 조각을 합친 임시 파일 경로. 옮기지 않으면 요청이 끝날 때 지움 */
    public static function join(string $owner, string $id, int $count): string
    {
        if (!self::valid($id) || $count < 1 || $count > self::MAX_COUNT) {
            throw new HttpException(422, '나눠 보낸 자료를 읽지 못했습니다. 다시 해 주세요.');
        }
        $parts = array_map(fn($n) => self::path($owner, $id, $n), range(0, $count - 1));
        foreach ($parts as $p) {
            if (!is_file($p)) {
                throw new HttpException(422, '나눠 보낸 자료 가운데 빠진 것이 있습니다. 다시 해 주세요.');
            }
        }
        $file = self::dir() . "/{$owner}_{$id}_all";
        register_shutdown_function(static fn() => is_file($file) && @unlink($file));
        $out = fopen($file, 'wb') ?: throw new HttpException(500, '파일 저장에 실패했습니다.');
        foreach ($parts as $p) {
            fwrite($out, (string)file_get_contents($p));
            @unlink($p);
        }
        fclose($out);
        return $file;
    }

    /** 올린 파일을 제자리로. 한 번에 받은 파일과 나눠 받은 파일 모두 */
    public static function move(string $tmp, string $path): bool
    {
        if (is_uploaded_file($tmp)) {
            return move_uploaded_file($tmp, $path);
        }
        return dirname($tmp) === self::dir() && rename($tmp, $path);
    }

    private static function valid(string $id): bool
    {
        return preg_match('/^[a-f0-9]{32}$/', $id) === 1;
    }

    private static function path(string $owner, string $id, int $n): string
    {
        return self::dir() . "/{$owner}_{$id}_$n";
    }

    private static function purge(): void
    {
        foreach (glob(self::dir() . '/*') ?: [] as $f) {
            if ((int)@filemtime($f) < time() - self::KEEP) {
                @unlink($f);
            }
        }
    }

    private static function dir(): string
    {
        return rtrim((string)config('storage_path'), '/') . '/parts';
    }
}
