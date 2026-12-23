<?php
declare(strict_types=1);

namespace App\Core;

/** 휴대폰번호 아이디와 비밀번호 규칙 */
class Password
{
    /** 임시권한(worker)·임시직: 숫자 4자리부터. 0000·1234 도 됨 (12-22 사용자) */
    public const APP_MIN = 4;
    public const ERP_MIN = 8;
    /** 매니저 이상: 8자 이상에 영문·숫자·특수기호를 모두 섞어야 함 (12-22 사용자) */
    public const STAFF = ['ceo', 'lead', 'senior', 'manager'];

    /** 010-1234-5678, +82 10 … → 01012345678. 휴대폰 번호가 아니면 null */
    public static function mobile(string $v): ?string
    {
        $v = trim($v);
        if (!preg_match('/^\+?[\d\s\-.()]+$/', $v)) {
            return null;
        }
        $n = preg_replace('/\D/', '', $v);
        $n = preg_replace('/^(?:00)?820?(?=1\d)/', '0', $n);
        return preg_match('/^(010\d{8}|01[16789]\d{7,8})$/', $n) ? $n : null;
    }

    public static function strong(string $pw): bool
    {
        return mb_strlen($pw) >= self::ERP_MIN && preg_match('/[A-Za-z]/', $pw) && preg_match('/\d/', $pw) && preg_match('/[^\p{L}\p{N}\s]/u', $pw);
    }

    /** 직급에 맞는 비밀번호인지. 문제가 있으면 안내 문구 */
    public static function error(string $pw, string $role): ?string
    {
        if (strlen($pw) > 72) {
            return '비밀번호가 너무 깁니다.';
        }
        if (in_array($role, self::STAFF, true)) {
            return self::strong($pw) ? null : '매니저 이상은 영문·숫자·특수기호를 모두 섞어 8자 이상으로 정해 주세요. 예: 글자와 숫자 뒤에 ! 나 @ 넣기';
        }
        $min = in_array($role, [Auth::WORKER, 'temp'], true) ? self::APP_MIN : self::ERP_MIN;
        return mb_strlen($pw) < $min || preg_match('/\s/u', $pw) ? "비밀번호는 띄어쓰기 없이 {$min}자리 이상으로 정해 주세요." : null;
    }
}
