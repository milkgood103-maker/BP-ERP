<?php
// 실행: php tests/SupplyTest.php
declare(strict_types=1);
date_default_timezone_set('Asia/Seoul');
require dirname(__DIR__) . '/app/src/Modules/Supply/Lead.php';
require dirname(__DIR__) . '/app/src/Modules/Supply/Stock.php';

use App\Modules\Supply\Lead;
use App\Modules\Supply\Stock;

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
$row = fn(int $m, string $c, string $b, int $won, int $qty) => ['m' => $m, 'category' => '소모품비', 'center' => $c, 'bill' => $b, 'item' => '컵', 'amount' => $won, 'buy_qty' => $qty];
$got = Lead::months([$row(1, '가', '당사', 100, 1), $row(12, '나', '고객', 300, 2), $row(1, '가', '고객', 50, 3)]);
check('금액이 큰 순서', array_column($got['center'], 'won_sum', 'name'), ['나' => 300, '가' => 150]);
check('달별 금액·수량', [$got['item'][0]['won'][0], $got['item'][0]['won'][11], $got['item'][0]['qty'][0], $got['item'][0]['qty_sum']], [150, 300, 4, 6]);
check('청구처별 합', array_column($got['bill'], 'won_sum', 'name'), ['고객' => 350, '당사' => 100]);
check('카테고리별 합', array_column($got['category'], 'won_sum', 'name'), ['소모품비' => 450]);
$in = [['2026-12-20', 10], ['2026-12-25', 5], ['2026-12-28', 7]];
$m = fn(string $kind, int $delta, string $on, ?int $counted = null, ?int $same = null) => ['kind' => $kind, 'delta' => $delta, 'counted' => $counted, 'same_day' => $same, 'on_date' => $on];
check('재고: 도착에서 사용을 뺌', Stock::now($in, [$m('use', -3, '2026-12-21'), $m('in', 2, '2026-12-22')]), 21);
check('재고: 실사 뒤의 도착과 기록만', Stock::now($in, [$m('use', -3, '2026-12-21'), $m('count', -1, '2026-12-25', 11, 5), $m('use', -2, '2026-12-26')]), 16);
check('재고: 실사 전에 도착한 것을 나중에 등록해도 그대로', Stock::now([...$in, ['2026-12-24', 4]], [$m('count', -1, '2026-12-25', 11, 5)]), 18);
check('재고: 실사 당일 나중에 등록한 도착은 더함', Stock::now($in, [$m('count', 0, '2026-12-28', 15, 0)]), 22);
check('최소 재고: 오는 중인 것을 빼고 모자란 만큼', [Stock::short(3, 0, 10), Stock::short(3, 5, 10), Stock::short(3, 7, 10), Stock::short(-2, 0, 10), Stock::short(12, 0, 10)], [7, 2, 0, 10, 0]);
check('재고: 기록 없음', Stock::now([], []), 0);
exit($fail ? 1 : 0);
