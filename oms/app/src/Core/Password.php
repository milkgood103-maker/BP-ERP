<?php
declare(strict_types=1);

namespace App\Core;

/** 비밀번호 규칙. 고객 주소·전화번호를 다루는 사이트라 모든 권한이 같은 규칙 */
class Password
{
    public const RULE = '비밀번호는 영문·숫자·특수기호를 모두 섞어 8자 이상으로 정해 주세요.';

    public static function error(string $pw): ?string
    {
        if (strlen($pw) > 72) {
            return '비밀번호가 너무 깁니다.';
        }
        $ok = mb_strlen($pw) >= 8 && preg_match('/[A-Za-z]/', $pw) && preg_match('/\d/', $pw) && preg_match('/[^\p{L}\p{N}\s]/u', $pw);
        return $ok ? null : self::RULE;
    }
}
