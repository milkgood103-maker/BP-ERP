<?php
// 실행: php tests/ChargeCalculatorTest.php
declare(strict_types=1);

define('APP_ROOT', dirname(__DIR__) . '/app');
require APP_ROOT . '/src/Core/HttpException.php';
require APP_ROOT . '/src/Modules/Transport/ChargeCalculator.php';

use App\Modules\Transport\ChargeCalculator;

$fail = 0;
function check(string $name, bool $ok): void
{
    global $fail;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . PHP_EOL;
    if (!$ok) {
        $fail++;
    }
}

// 시안 예시: 520,000원을 파렛트 10:6 으로
$r = ChargeCalculator::allocate('pallet', 520000, [['customer_id' => 1, 'pallets' => 10], ['customer_id' => 2, 'pallets' => 6]]);
check('파렛트 10:6 → 325,000 / 195,000', $r['lines'][0]['amount'] === 325000 && $r['lines'][1]['amount'] === 195000);
check('비율 62.5%', abs($r['lines'][0]['ratio'] - 0.625) < 0.0001);

// 나누어떨어지지 않는 금액: 합계가 반드시 맞아야 함
$r = ChargeCalculator::allocate('weight', 100000, [['weight_kg' => 1], ['weight_kg' => 1], ['weight_kg' => 1]]);
check('3등분 합계 보존', array_sum(array_column($r['lines'], 'amount')) === 100000);

$r = ChargeCalculator::allocate('cbm', 333333, [['cbm' => 1.3], ['cbm' => 2.7], ['cbm' => 0.5]]);
check('CBM 합계 보존', array_sum(array_column($r['lines'], 'amount')) === 333333);

$r = ChargeCalculator::allocate('fixed', 0, [['amount' => 120000], ['amount' => 80000]]);
check('고정금액 합계 = 200,000', $r['total'] === 200000);

try {
    ChargeCalculator::allocate('pallet', 1000, [['pallets' => 0]]);
    check('수량 0 거부', false);
} catch (\App\Core\HttpException $e) {
    check('수량 0 거부', $e->getCode() === 422);
}

exit($fail ? 1 : 0);
