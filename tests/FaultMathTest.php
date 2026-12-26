<?php
// 실행: php tests/FaultMathTest.php
declare(strict_types=1);
require dirname(__DIR__) . '/app/src/Modules/Settlement/FaultMath.php';

use App\Modules\Settlement\FaultMath;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got === $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}
check('당사 부담 = 배상 + 처리 비용 + 배차 운송비 - 청구', FaultMath::burden(100, 20, 30, 40), 110);
check('운송비를 볼 수 없으면 합계도 모름', FaultMath::burden(100, 0, null, 0), null);
check('당사 귀책: 고객사 청구에서 배상만 뺌', FaultMath::lines('own', 100, 0), ['customer' => -100]);
check('협력사 귀책: 고객사와 협력사에서 각각 뺌', FaultMath::lines('partner', 100, 80), ['customer' => -100, 'partner' => -80]);
check('고객사 귀책: 고객사 청구에 더함', FaultMath::lines('customer', 0, 50), ['customer' => 50]);
check('금액이 없으면 넘길 줄 없음', FaultMath::lines('partner', 0, 0), []);
check('협력사 이름이 필요', array_keys(FaultMath::check('partner', null, 0, 0, 'open')), ['party_name']);
check('고객사 귀책에 배상, 당사 귀책에 청구는 안 됨', [array_keys(FaultMath::check('customer', null, 1, 0, 'open')), array_keys(FaultMath::check('own', null, 0, 1, 'open'))], [['comp_amount'], ['recover_amount']]);
check('귀책처를 모르면 완료 안 됨', array_keys(FaultMath::check('unknown', null, 0, 0, 'done')), ['fault_by']);
exit($fail ? 1 : 0);
