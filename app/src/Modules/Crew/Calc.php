<?php
declare(strict_types=1);

namespace App\Modules\Crew;

/**
 * 설치팀 정산 식 (DB 없음). 12-30 사용자가 준 표와 같음. 화면의 www/assets/js/crew-calc.js 와 늘 같게 둘 것
 *  합계 = 설치비 + 지급누락 + 비용지원 + 취급하자 + 추가비  (적은 부호대로 더함: 빼려면 - 를 붙여 적음)
 *  공급가액 = 합계 − 수수료 − 기타
 *  실지급 = 공급가액 + 부가세(10%) 또는 기타소득세(−3.3%) − 착불비
 */
class Calc
{
    public const ADD = ['prepaid' => '설치비', 'missed' => '지급누락', 'support' => '비용지원', 'defect' => '취급하자', 'extra' => '추가비'];
    public const INPUT = self::ADD + ['cod' => '착불비', 'fee' => '수수료', 'etc' => '기타'];
    public const RESULT = ['gross', 'supply', 'vat', 'income', 'total', 'pay'];
    public const TAX = ['vat' => '사업자 (부가세 10%)', 'income' => '임시직 (3.3%)', 'none' => '세금 없음'];

    /** @param array $r INPUT 의 정수와 tax @return array RESULT */
    public static function run(array $r): array
    {
        $gross = 0;
        foreach (self::ADD as $k => $_) {
            $gross += (int)($r[$k] ?? 0);
        }
        $supply = $gross - (int)($r['fee'] ?? 0) - (int)($r['etc'] ?? 0);
        $tax = $r['tax'] ?? 'vat';
        $vat = $tax === 'vat' ? (int)round($supply / 10) : 0;
        $income = $tax === 'income' && $supply > 0 ? -(int)round($supply * 33 / 1000) : 0;
        $total = $supply + $vat + $income;
        return ['gross' => $gross, 'supply' => $supply, 'vat' => $vat, 'income' => $income, 'total' => $total, 'pay' => $total - (int)($r['cod'] ?? 0)];
    }

    /** 수수료 = 설치금액 × 수수료율 % (12-31 사용자). 원 단위 반올림. 화면의 feeOf 와 같음 */
    public static function fee(float $amount, float $rate): int
    {
        return (int)round($amount * round($rate * 1000) / 100000);
    }

    /** 정산월과 지급일 조건 → 지급일. 그 달에 없는 날이면 말일 @param ?int $day 31 = 말일 */
    public static function due(string $ym, int $months, ?int $day): ?string
    {
        if (!$day) {
            return null;
        }
        $first = date('Y-m-01', strtotime("$ym-01 +$months month"));
        return substr($first, 0, 8) . sprintf('%02d', min($day, (int)date('t', strtotime($first))));
    }

    /** 이름 앞의 팀 번호("02.")와 띄어쓰기·(주)를 뺀 이름 */
    public static function bare(string $s): string
    {
        return preg_replace('/\s+|\(주\)|㈜|주식회사/u', '', preg_replace('/^\s*\d+\s*[.)_-]\s*/u', '', mb_strtolower($s)));
    }
}
