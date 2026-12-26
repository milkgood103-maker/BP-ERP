<?php
declare(strict_types=1);

namespace App\Modules\Outsource;

use App\Core\HttpException;

/** 도급 관리와 임시직 관리가 같이 쓰는 입력값 확인 */
trait Fields
{
    /** 빈칸은 null, 숫자가 아니면 오류. 정수면 int 로 (저장한 값이 화면에 그대로 나오게) */
    private function number($v, string $label, float $min, float $max, ?string $field = null)
    {
        $v = is_scalar($v) ? str_replace([',', ' '], '', (string)$v) : '';
        if ($v === '') {
            return null;
        }
        if (!is_numeric($v) || $v < $min || $v > $max) {
            $msg = "$label: " . number_format($min) . '~' . number_format($max) . ' 사이의 숫자를 적어 주세요.';
            throw $field ? HttpException::validation([$field => $msg]) : new HttpException(422, $msg);
        }
        return (float)$v == (int)$v ? (int)$v : (float)$v;
    }

    private function day($v, string $name): ?string
    {
        if ($v === null || $v === '') {
            return null;
        }
        if (!is_string($v) || !preg_match('/^(\d{4})-(\d\d)-(\d\d)$/', $v, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
            throw new HttpException(422, "$name 의 날짜를 확인해 주세요.");
        }
        return $v;
    }

    private function ym($v, string $field = 'ym'): string
    {
        if (!is_string($v) || !preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $v)) {
            throw HttpException::validation([$field => '달을 골라 주세요.']);
        }
        return $v;
    }
}
