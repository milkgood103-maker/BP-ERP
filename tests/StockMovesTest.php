<?php
// 실행: php tests/StockMovesTest.php  (품목·수량·업체는 모두 지어낸 값)
declare(strict_types=1);

require dirname(__DIR__) . '/app/bootstrap.php';

use App\Modules\Settlement\BlankFill;
use App\Modules\Settlement\Calc;
use App\Modules\Settlement\StockMoves;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got == $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}

$stock = [['item_code' => 'A1', 'item' => '상자 대'], ['item_code' => 'A3', 'item' => '안 움직인 품목']];
$moves = [
    ['date' => '2026-11-02', 'item_code' => 'A1', 'item' => '상자 대', 'qty' => 20, 'kind' => '입고'],
    ['date' => '2026-11-02', 'item' => '상자대', 'qty' => 5, 'inout' => '출고', 'type' => '입고센터행'], // 출고 자료에는 코드가 없음. 고른 값이 먼저
    ['date' => '2026-11-30', 'item' => '상자 대', 'qty' => 30, 'sheet' => '출고Data'],
    ['date' => '2026-11-05', 'item' => '봉투', 'qty' => 7, 'inout' => '입고'],
    ['date' => '2026-11-05', 'item' => '봉투', 'qty' => 7, 'kind' => '회송'],
    ['date' => '2026-12-01', 'item' => '봉투', 'qty' => 7, 'inout' => '입고'],
    ['date' => '2026-11-06', 'item' => '봉투', 'inout' => '입고'],
    ['item' => '봉투', 'qty' => 3, 'inout' => '입고'],
];
$r = StockMoves::items($stock, $moves, [], '2026-11', 30);
check('품목은 코드로, 코드가 없으면 이름으로', array_keys($r['items']), ['c:a1', 'c:a3', 'n:봉투']);
check('넣지 못한 줄은 까닭마다', $r['bad'], ['way' => 1, 'blank' => 1, 'date' => 1, 'qty' => 1]);
check('빠진 줄은 까닭과 일자를 보여 줌', array_column($r['left'], 'date', 'why'), ['date' => '2026-12-01', 'qty' => '2026-11-06', 'blank' => '']);
check('단서가 없으면 파일 이름, 정한 값이 가장 먼저', [StockMoves::way(['item' => '봉투'], '12월 출고 내역.xlsx'), StockMoves::way(['kind' => '입고'], '12월 출고 내역.xlsx'), StockMoves::way([], '12월 입출고 내역.xlsx'), StockMoves::way([], '입고 및 출고.xlsx'), StockMoves::way(['stock_way' => '출고', 'kind' => '입고'])], ['출고', '입고', null, null, '출고']);
$blank = fn($id, $d) => ['id' => $id, 'sort' => $id - 1, 'data' => $d + ['sheet' => '출고', 'item' => '상자', 'qty' => 1]];
$f = BlankFill::find([$blank(1, []), $blank(2, ['date' => '2026-11-02', 'type' => '밀크런', 'kind' => '기타']), $blank(3, ['kind' => '직접']), $blank(4, ['date' => '2026-11-02', 'date_from' => 2]), $blank(5, ['date' => '2026-11-03']), $blank(6, ['sheet' => '입고'])]);
check('빈칸: 같은 시트의 위 줄 값, 적힌 칸은 그대로, 위 줄이 없으면 비워 둠', array_map(fn($x) => [$x['no'], $x['from'], (array)$x['fill']], $f), [[1, null, []], [3, 2, ['date' => '2026-11-02', 'type' => '밀크런']], [4, 2, ['type' => '밀크런', 'kind' => '기타']], [6, null, []]]);
$o = ['date' => '2026-12-01', 'order_no' => 'T1', 'recipient' => '가상매장', 'memo' => '앞문', 'priv' => 'v1:x'];
$f = BlankFill::find([$blank(1, $o), $blank(2, ['date' => '2026-12-01']), $blank(3, ['date' => '2026-12-01', 'recipient' => '다른매장']), $blank(4, ['recipient' => '셋째매장']), $blank(5, ['date' => '2026-12-02'])]);
check('빈칸: 이어진 줄만 주문 정보를 모두, 고객명이 적힌 다른 주문은 일자만', array_map(fn($x) => [$x['no'], (array)$x['fill']], $f), [[2, array_diff_key($o, ['date' => 1])], [4, ['date' => '2026-12-01']]]);
$clean = new ReflectionMethod(App\Modules\Settlement\SettlementController::class, 'clean');
if (is_file(APP_ROOT . '/config/private_key.php')) {
    $v = $clean->invoke(null, ['section' => 'handling', 'item' => '상자', 'phone' => '010-0000-1234', 'full' => '가상시 가상구 가상로 1 101동 202호', 'address' => '가상시 가상구 가상로', 'mall' => '가상몰'], 1);
    check('연락처·전체 주소는 암호문으로, 화면에는 뒤 네 자리', [$v['phone'], str_starts_with($v['priv'], 'v1:'), str_contains(json_encode($v, JSON_UNESCAPED_UNICODE), '202호'), App\Modules\Settlement\SettlementController::openOrder($v)], ['****1234', true, false, ['phone' => '010-0000-1234', 'address' => '가상시 가상구 가상로 1 101동 202호']]);
}
$d = StockMoves::daily(10, $r['items']['c:a1']['by'], '2026-11', 30);
check('전일재고 + 입고 − 출고', [$d[0], $d[1], $d[2], $d[29]], [['2026-11-01', 10, 0, 0, 10], ['2026-11-02', 10, 20, 5, 25], ['2026-11-03', 25, 0, 0, 25], ['2026-11-30', 25, 0, 30, -5]]);
check('파레트는 날마다 올림, 음수인 날은 0', Calc::dailyPlt($d, 10), 1 + 28 * 3);
$two = StockMoves::items([], [['date' => '2026-11-02', 'item' => '컵', 'qty' => 1, 'inout' => '출고']], [['item_code' => 'C1', 'item' => '컵'], ['item_code' => 'C2', 'item' => '컵']], '2026-11', 30);
check('이름이 같은 코드가 둘이면 짐작하지 않음', array_keys($two['items']), ['n:컵']);
$name = StockMoves::items([], [['date' => '2026-11-02', 'item_code' => 'D1', 'qty' => 1, 'inout' => '출고'], ['date' => '2026-11-02', 'item_code' => 'D2', 'qty' => 1, 'inout' => '출고'], ['date' => '2026-12-02', 'item_code' => 'D2', 'item' => '뚜껑', 'qty' => 1, 'inout' => '출고'], ['date' => '2026-11-02', 'item_code' => 'D3', 'qty' => 1, 'inout' => '출고']], [['item_code' => 'd1', 'item' => '접시']], '2026-11', 30);
check('품목명이 없으면 같은 코드의 이름, 아는 이름이 없으면 비워 둠', array_column($name['items'], 'item', 'item_code'), ['D1' => '접시', 'D2' => '뚜껑', 'D3' => '']);
check('계산하는 날수', [StockMoves::days('2026-11', '2026-12-05'), StockMoves::days('2026-12', '2026-12-05'), StockMoves::days('2027-01', '2026-12-05')], [30, 5, 0]);

$calc = Calc::settle(Calc::row('etc', ['item' => '야간 작업비', 'qty' => 2, 'no_amount' => 1, 'chain' => [['level' => 0, 'name' => '가', 'unit' => 500, 'amount' => 1000], ['level' => 2, 'name' => '나', 'unit' => 400, 'amount' => 800]]], null, null, fn() => null), null);
check('직접 적은 기타 정산: 계약 없이 적은 하불 구조 그대로', [$calc['issues'], $calc['settled'], array_column($calc['levels'], 'amount', 'level')], [[], 1000, [0 => 1000, 2 => 800]]);

$only = Calc::settle(Calc::row('etc', ['item' => '공제', 'qty' => 1, 'no_amount' => 1, 'chain' => [['level' => 0, 'name' => '가', 'unit' => 0, 'amount' => 0], ['level' => 1, 'name' => '나', 'unit' => -500, 'amount' => -500]]], null, null, fn() => null), null);
$docs = App\Modules\Settlement\Documents::collect([['id' => 1, 'settlement_id' => 1, 'section' => 'etc', 'customer_name' => '고객', 'partner_name' => '', 'order_no' => null, 'resolve_as' => null, 'data' => ['item' => '공제', 'qty' => 1, 'chain' => [1]], 'calc' => ['v' => 1] + $only]])['docs'];
check('고객사에 청구하지 않는 기타 정산은 협력사 정산서에만', array_map(fn($d) => [$d['role'], $d['party'], $d['rows'][0]['amount']], array_values($docs)), [['partner', '나', -500.0]]);

exit($fail ? 1 : 0);
