<?php
declare(strict_types=1);

namespace App\Modules\Outsource;

/**
 * 임시직 매출·매입 계산 (DB 없음). 그날 출근을 찍은 센터의 하루 단가(인건비 + 식대) × 일수.
 *  매출은 매출이 발생하는 센터만, 매입은 모든 센터. 금액은 부가세 별도
 */
class LaborCalc
{
    /** 하루 단가: 청구(sell)와 지급(buy)을 인건비·식대로 나눔 */
    public const PRICES = ['sell_pay', 'sell_meal', 'buy_pay', 'buy_meal'];
    /** 지급 증빙. 없으면 없다고 그대로 보여 줌 */
    public const PROOFS = ['tax' => '세금계산서', 'withhold' => '원천징수 신고', 'none' => '증빙 없음'];

    /** v204 에 저장한 설정(업무·연장이 있던 모양) → 지금 모양. 같은 센터는 첫 줄만 */
    public static function upgrade(array $data): array
    {
        $rules = [];
        foreach ($data['rules'] ?? [] as $r) {
            $rules[$r['center']] ??= ['center' => $r['center'], 'sale' => (int)$r['sale'], 'customer_id' => $r['customer_id'] ?? null, 'customer' => $r['customer'] ?? null, 'supplier_id' => $r['supplier_id'] ?? null,
                'sell_pay' => $r['sell_pay'] ?? $r['sell'] ?? 0, 'sell_meal' => $r['sell_meal'] ?? 0, 'buy_pay' => $r['buy_pay'] ?? $r['buy'] ?? 0, 'buy_meal' => $r['buy_meal'] ?? 0];
        }
        return ['rules' => array_values($rules), 'pick' => $data['pick'] ?? array_fill_keys($data['people'] ?? [], 'in')];
    }

    /**
     * 임시직으로 세지 않는 까닭. null 이면 임시직.
     * 설문에서 소속을 고르지 않은 사람이 임시직이고, 직원 등록이나 도급 단가테이블에 있으면 아님. 화면에서 정한 것(in/out)이 먼저
     */
    public static function skip(?string $pick, ?string $listed, ?string $company): ?string
    {
        if ($pick !== null) {
            return $pick === 'in' ? null : '직접 뺌';
        }
        return $listed ?? (in_array(trim((string)$company), ['', '없음'], true) ? null : '소속 ' . trim((string)$company));
    }

    /** 하루 기록(Judge::day)에서 확인할 것. 기록이 모자라도 일한 날은 1일로 셈 */
    public static function warn(array $x, string $today): array
    {
        $warn = [];
        if ($x['date'] < $today && ($x['in'] === null || $x['out'] === null || in_array('check', $x['flags'], true))) {
            $warn[] = $x['in'] === null ? '출근 기록 없음' : ($x['out'] === null ? '퇴근 기록 없음' : '출퇴근 시각 확인');
        }
        if (in_array('half', $x['flags'], true)) {
            $warn[] = '반차로 적음';
        }
        if ($x['ot'] >= 30) {
            $warn[] = '신청한 연장 ' . round($x['ot'] / 60, 1) . '시간은 금액에 없음';
        }
        return $warn;
    }

    /** 이 날 일한 것을 주는 토요일. 일요일은 다음 토요일에 */
    public static function due(string $date): string
    {
        return date('Y-m-d', strtotime($date . ' +' . (6 - (int)date('w', strtotime($date))) . ' day'));
    }

    /** 지급 상태: none 줄 것 없음 / paid 지급 완료 / part 일부 지급 / unpaid 미지급 / wait 지급일 전 */
    public static function state(int $buy, int $paid, string $due, string $today): string
    {
        if ($paid >= $buy) {
            return $buy || $paid ? 'paid' : 'none';
        }
        return $paid > 0 ? 'part' : ($due < $today ? 'unpaid' : 'wait');
    }

    public static function money(array $rule, float $days): array
    {
        $sell = $rule['sale'] ? (int)round(($rule['sell_pay'] + $rule['sell_meal']) * $days) : 0;
        $buy = (int)round(($rule['buy_pay'] + $rule['buy_meal']) * $days);
        return ['sell' => $sell, 'buy' => $buy, 'gain' => $sell - $buy];
    }

    public static function sum(array $rows): array
    {
        $o = [];
        foreach (['sell', 'buy', 'gain'] as $k) {
            $o[$k] = array_sum(array_column($rows, $k));
        }
        return $o;
    }

    /** 실제 지급 합계, 증빙 없는 금액 */
    public static function paid(array $pays): array
    {
        $sum = fn(array $list) => (int)round(array_sum(array_column($list, 'amount')));
        return ['total' => $sum($pays), 'none' => $sum(array_filter($pays, fn($p) => $p['proof'] === 'none'))];
    }
}
