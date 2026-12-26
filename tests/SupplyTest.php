<?php
// 실행: php tests/SupplyTest.php
declare(strict_types=1);
date_default_timezone_set('Asia/Seoul');
require dirname(__DIR__) . '/app/src/Modules/Supply/Lead.php';

use App\Modules\Supply\Lead;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got === $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}
check('날수: 달을 넘김·같은 날·먼저 산 줄·날짜 없음', [Lead::days('2026-12-30', '2027-01-02'), Lead::days('2026-12-01', '2026-12-01'), Lead::days('2026-09-10', '2026-09-09'), Lead::days('2026-09-10', null)], [3, 0, 0, null]);
check('평균은 빈 값을 빼고', [Lead::avg([1, null, 2, 2]), Lead::avg([null]), Lead::avg([])], [1.7, null, null]);
$row = fn(int $m, string $c, string $b, int $won, int $qty) => ['m' => $m, 'center' => $c, 'bill' => $b, 'item' => '컵', 'amount' => $won, 'buy_qty' => $qty];
$got = Lead::months([$row(1, '가', '당사', 100, 1), $row(12, '나', '고객', 300, 2), $row(1, '가', '고객', 50, 3)]);
check('금액이 큰 순서', array_column($got['center'], 'won_sum', 'name'), ['나' => 300, '가' => 150]);
check('달별 금액·수량', [$got['item'][0]['won'][0], $got['item'][0]['won'][11], $got['item'][0]['qty'][0], $got['item'][0]['qty_sum']], [150, 300, 4, 6]);
check('청구처별 합', array_column($got['bill'], 'won_sum', 'name'), ['고객' => 350, '당사' => 100]);
exit($fail ? 1 : 0);
