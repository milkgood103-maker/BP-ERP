<?php
declare(strict_types=1);

namespace App\Core;

/** 입력값 정리 도우미 */
class Input
{
    public static function str(array $in, string $key, int $max = 255): ?string
    {
        if (!isset($in[$key])) {
            return null;
        }
        $v = trim((string)$in[$key]);
        return $v === '' ? null : mb_substr($v, 0, $max);
    }

    public static function int(array $in, string $key): ?int
    {
        if (!isset($in[$key]) || $in[$key] === '' || $in[$key] === null) {
            return null;
        }
        return (int)str_replace(',', '', (string)$in[$key]);
    }

    public static function num(array $in, string $key): ?float
    {
        if (!isset($in[$key]) || $in[$key] === '' || $in[$key] === null) {
            return null;
        }
        return (float)str_replace(',', '', (string)$in[$key]);
    }

    public static function bool(array $in, string $key): int
    {
        return !empty($in[$key]) && $in[$key] !== 'false' ? 1 : 0;
    }

    /** 'YYYY-MM-DDTHH:MM' 또는 'YYYY-MM-DD HH:MM[:SS]' → DB datetime */
    public static function datetime(array $in, string $key): ?string
    {
        $v = self::str($in, $key, 30);
        if ($v === null) {
            return null;
        }
        $ts = strtotime(str_replace('T', ' ', $v));
        if ($ts === false) {
            throw HttpException::validation([$key => '날짜 형식이 올바르지 않습니다.']);
        }
        return date('Y-m-d H:i:s', $ts);
    }

    public static function required(array $data, array $labels): void
    {
        $errors = [];
        foreach ($labels as $key => $label) {
            if (!isset($data[$key]) || $data[$key] === '' || $data[$key] === null) {
                $errors[$key] = "$label 입력이 필요합니다.";
            }
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
    }
}
