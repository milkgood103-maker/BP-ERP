<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\HttpException;
use App\Core\Input;

/** 메일 서명에 들어가는 직원 정보 (12-26 사용자). 직원 등록과 메일 쓰기의 [내 서명 정보]가 같은 규칙을 씀 */
class MailProfile
{
    private const FIELDS = ['mail_bp' => 150, 'mail_chunil' => 150, 'chunil_title' => 60];

    /** BP프렌즈 메일은 도메인 고정 (12-26 사용자). 화면에서는 앞부분만 적음 */
    public const DOMAIN = '@bpfriends.co.kr';

    /** 보낸 칸만 돌려줌. 보내지 않은 칸은 그대로 두려고 (옛 화면이 열려 있어도 지워지지 않게) */
    public static function clean(array $in): array
    {
        $data = $errors = [];
        foreach (array_intersect_key(self::FIELDS, $in) as $k => $max) {
            $v = Input::str($in, $k, $max);
            $data[$k] = $v === null ? null : trim(preg_replace('/\s+/u', ' ', $v));
            if ($data[$k] === null || !str_starts_with($k, 'mail_')) {
                continue;
            }
            if ($k === 'mail_bp') {
                $data[$k] = strtolower(str_contains($data[$k], '@') ? $data[$k] : $data[$k] . self::DOMAIN);
                if (!str_ends_with($data[$k], self::DOMAIN) || !filter_var($data[$k], FILTER_VALIDATE_EMAIL)) {
                    $errors[$k] = self::DOMAIN . ' 앞부분만 적어 주세요. 예: hong';
                }
            } elseif (!filter_var($data[$k], FILTER_VALIDATE_EMAIL)) {
                $errors[$k] = '메일 주소를 확인해 주세요. 예: hong@chunil.co.kr';
            }
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
        return $data;
    }

    public static function of(array $u): array
    {
        return array_map(fn($k) => $u[$k] ?? null, array_combine(array_keys(self::FIELDS), array_keys(self::FIELDS)));
    }
}
