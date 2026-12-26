<?php
declare(strict_types=1);

namespace App\Core\Sms;

/**
 * 문자 발송. 업체는 config('sms.driver') 로 고릅니다.
 * 결과: ['success' => bool, 'message' => string]
 *
 * 카카오 알림톡은 카카오 비즈니스 채널 개설 + 템플릿 승인이 필요해서,
 * 승인 후 같은 방식으로 드라이버를 추가합니다(실패 시 문자 대체발송).
 */
class SmsSender
{
    public static function enabled(): bool
    {
        return in_array(config('sms.driver', 'none'), ['aligo'], true);
    }

    /** @param string[] $to */
    public static function send(array $to, string $text, string $title = ''): array
    {
        $to = array_values(array_unique(array_filter(array_map([self::class, 'normalize'], $to))));
        if (!$to) {
            return ['success' => false, 'message' => '받는 번호가 없습니다.'];
        }
        switch (config('sms.driver', 'none')) {
            case 'aligo':
                return self::aligo($to, $text, $title);
            default:
                return ['success' => false, 'message' => '문자 발송 업체가 설정되지 않았습니다 (config sms.driver).'];
        }
    }

    public static function normalize(string $phone): string
    {
        $d = preg_replace('/\D/', '', $phone);
        return preg_match('/^0\d{8,10}$/', $d) ? $d : '';
    }

    /** 90바이트(EUC-KR 기준) 넘으면 장문(LMS) */
    public static function isLong(string $text): bool
    {
        $len = function_exists('mb_convert_encoding') ? strlen((string)mb_convert_encoding($text, 'EUC-KR', 'UTF-8')) : strlen($text);
        return $len > 90;
    }

    private static function aligo(array $to, string $text, string $title): array
    {
        $c = config('sms.aligo');
        $post = [
            'key' => $c['key'],
            'user_id' => $c['user_id'],
            'sender' => preg_replace('/\D/', '', (string)config('sms.sender')),
            'receiver' => implode(',', $to),
            'msg' => $text,
            'msg_type' => self::isLong($text) ? 'LMS' : 'SMS',
        ];
        if ($post['msg_type'] === 'LMS') {
            $post['title'] = mb_substr($title ?: 'BP프렌즈 배차 안내', 0, 22);
        }
        if (!empty($c['testmode'])) {
            $post['testmode_yn'] = 'Y';
        }
        $ch = curl_init('https://apis.aligo.in/send/');
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $post,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 10,
        ]);
        $raw = curl_exec($ch);
        $err = curl_error($ch);
        curl_close($ch);
        if ($raw === false) {
            return ['success' => false, 'message' => '문자 서버 연결 실패: ' . $err];
        }
        $res = json_decode((string)$raw, true) ?: [];
        $ok = (string)($res['result_code'] ?? '') === '1';
        return ['success' => $ok, 'message' => (string)($res['message'] ?? $raw)];
    }
}
