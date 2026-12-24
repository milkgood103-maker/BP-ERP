<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

/** 귀책 건의 금액 계산 (DB 없음) */
class FaultMath
{
    /** 당사 부담 = 고객사 배상 + 처리 비용 + 배차 운송비 − 귀책처 청구. 배차 운송비를 볼 수 없으면(null) 합계도 모름 */
    public static function burden(int $comp, int $cost, ?int $dispatch, int $recover): ?int
    {
        return $dispatch === null ? null : $comp + $cost + $dispatch - $recover;
    }

    /**
     * 추가 정산으로 넘길 줄: 역할 → 정산서에 들어갈 금액
     *  - 고객사 배상은 고객사 청구에서 뺌, 협력사 귀책은 그 협력사 정산에서 뺌, 고객사 귀책은 고객사 청구에 더함
     * @return array{customer?:int,partner?:int}
     */
    public static function lines(string $by, int $comp, int $recover): array
    {
        $out = ['customer' => ($by === 'customer' ? $recover : 0) - $comp, 'partner' => $by === 'partner' ? -$recover : 0];
        return array_filter($out, fn($v) => $v !== 0);
    }

    /** @return array<string,string> 칸 → 고칠 점 */
    public static function check(string $by, ?string $party, int $comp, int $recover, string $status): array
    {
        $err = [];
        if ($by === 'partner' && $party === null) {
            $err['party_name'] = '귀책 협력사를 골라 주세요.';
        }
        if ($by === 'customer' && $comp > 0) {
            $err['comp_amount'] = '고객사 귀책이면 고객사 배상 금액을 비워 주세요.';
        }
        if (in_array($by, ['own', 'unknown'], true) && $recover > 0) {
            $err['recover_amount'] = '귀책처가 협력사나 고객사일 때만 청구할 수 있습니다.';
        }
        if ($status === 'done' && $by === 'unknown') {
            $err['fault_by'] = '귀책처를 정해야 처리 완료로 바꿀 수 있습니다.';
        }
        return $err;
    }
}
