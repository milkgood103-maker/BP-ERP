<?php
// 거래명세서·정산서 금액 (가상 자료): php tests/SettlementDocumentsTest.php
declare(strict_types=1);
require __DIR__ . '/../app/bootstrap.php';

use App\Modules\Settlement\Documents;

$fail = 0;
function check(string $name, bool $ok): void
{
    global $fail;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . "\n";
    $fail += $ok ? 0 : 1;
}
$lv = fn(int $l, string $n, ?float $a, array $x = []) => ['level' => $l, 'name' => $n, 'amount' => $a, 'extras' => $x];
$row = fn(array $o) => $o + ['settlement_id' => 1, 'partner_name' => '다라물류', 'section' => 'install', 'customer_name' => '소리악기', 'order_no' => null, 'resolve_as' => null, 'data' => [], 'calc' => []];
$doc = fn(array $r, string $party, string $role) => $r['docs'][Documents::key('소리악기', $party, $role)] ?? null;

$a = $row(['order_no' => 'A1', 'data' => ['item' => '피아노', 'amount' => 60000, 'unit' => 60000, 'ladder' => 60000, 'cod' => 11000, 'note' => '메모'],
    'calc' => ['claim' => 120000.0, 'settled' => 120000.0, 'levels' => [$lv(0, '계약택배', 170000, ['ladder' => 70000]), $lv(1, '가나로지스', 150000, ['ladder' => 60000]), $lv(3, '다라물류', 118000)]]]);
$r = Documents::collect([$a, $row(['resolve_as' => 'exclude', 'calc' => ['levels' => [$lv(0, '계약택배', 9e6)], 'settled' => 0.0]])]);
$t = Documents::totals($doc($r, '계약택배', 'customer')['rows'], []);
check('고객사 문서: 계약사 금액 170,000에서 착불비 11,000÷1.1을 뺌', $t['supply'] === 160000.0 && $t['vat'] === 16000.0 && $t['total'] === 176000.0);
check('설치비 내역: 설치수수료 100,000 + 사다리차 70,000', array_column($t['groups'][0]['items'], 'amount', 'name')['설치수수료'] === 100000.0 && array_column($t['groups'][0]['items'], 'amount', 'name')['사다리차'] === 70000.0);
$p = $doc($r, '다라물류', 'partner');
check('협력사 정산서는 확정 금액, 추가비는 청구한 칸', Documents::totals($p['rows'], [])['groups'][0]['subtotal'] === 120000.0 && $p['rows'][0]['items']['사다리차'] === 60000.0 && $p['payers'] === ['가나로지스']);
$json = json_encode($doc($r, '계약택배', 'customer')['rows'], JSON_UNESCAPED_UNICODE);
check('고객사 문서에 협력사 금액·메모가 없음', !str_contains($json, '120000') && !str_contains($json, '150000') && !str_contains($json, '메모'));
$json = json_encode($p['rows'], JSON_UNESCAPED_UNICODE);
check('협력사 정산서에 위 단계 금액이 없음', !str_contains($json, '170000') && !str_contains($json, '150000'));

$up = $row(['settlement_id' => 2, 'partner_name' => '가나로지스', 'order_no' => 'A1', 'data' => ['item' => '피아노'], 'calc' => ['claim' => 151000.0, 'settled' => 151000.0, 'levels' => [$lv(0, '계약택배', 170000), $lv(1, '가나로지스', 150000)]]]);
$r = Documents::collect([$a, $up]);
check('1차와 3차 정산본에 같은 주문이 있으면 한 번만, 1차는 자기 정산본 금액', count($doc($r, '계약택배', 'customer')['rows']) === 1 && $doc($r, '가나로지스', 'partner')['rows'][0]['amount'] === 151000.0 && count($doc($r, '가나로지스', 'partner')['rows']) === 1);
$r = Documents::collect([$a, $a]);
check('한 정산본 안에서 중복을 인정하고 확정한 줄은 둘 다', count($doc($r, '계약택배', 'customer')['rows']) === 2);

$r = Documents::collect([$row(['section' => 'etc', 'data' => ['item' => '비품구매 박스'], 'calc' => ['claim' => 5000.0, 'settled' => 5000.0, 'levels' => []]])]);
check('계약 단계가 없는 줄은 협력사 문서에만, 고객사 쪽은 빠진 건수로', $r['missing'] === ['소리악기' => 1] && count($r['docs']) === 1 && $doc($r, '다라물류', 'partner')['rows'][0]['items'] === ['비품구매' => 5000.0]);
$r = Documents::collect([$row(['section' => 'parcel', 'data' => ['order_type' => '반품'], 'calc' => ['settled' => 3000.0, 'levels' => [$lv(0, '계약택배', null), $lv(1, '다라물류', 3000)]]])]);
check('반품 택배는 반품비, 금액 모르는 줄은 세어 알림', $doc($r, '다라물류', 'partner')['rows'][0]['group'] === 'return' && Documents::totals($doc($r, '계약택배', 'customer')['rows'], [])['unknown'] === 1);
$v2 = $row(['order_no' => 'B1', 'section' => 'return', 'data' => ['item' => '상자', 'amount' => 900], 'calc' => ['v' => 2, 'claim' => 900.0, 'settled' => 3000.0, 'levels' => [$lv(0, '계약택배', 3000), $lv(1, '다라물류', 2500)]]]);
$r = Documents::collect([$v2, ['settlement_id' => 2] + $v2]);
check('지금 방식: 모든 단계가 계약 금액, 확인하고 확정한 중복은 둘 다 청구', array_column($doc($r, '다라물류', 'partner')['rows'], 'amount') === [2500.0, 2500.0] && Documents::totals($doc($r, '계약택배', 'customer')['rows'], [])['supply'] === 6000.0 && $doc($r, '계약택배', 'customer')['rows'][0]['items'] === ['반품비' => 3000.0]);
$r = Documents::collect([$row(['section' => 'labor', 'calc' => ['v' => 2, 'settled' => 100.0, 'levels' => [$lv(0, '계약택배', 100)]]])]);
check('도급비 카테고리', $doc($r, '계약택배', 'customer')['rows'][0]['items'] === ['도급비' => 100.0]);
$pc = $row(['section' => 'parcel', 'data' => ['item' => '상자', 'other' => 200, 'carrier' => '가상택배', 'center' => ''], 'calc' => ['v' => 2, 'settled' => 3700.0, 'levels' => [$lv(0, '계약택배', 3700, ['other' => 200]) + ['parts' => ['fee' => 3000.0, 'work' => 500.0, 'pack' => 0.0]]]]]);
$i = $doc(Documents::collect([$pc]), '계약택배', 'customer')['rows'][0];
check('택배비를 엑셀 칸대로 나눔: 택배비 3,000 + 작업비 500 + 기타비용 200', $i['items']['택배비'] === 3000.0 && $i['items']['작업비'] === 500.0 && $i['items']['기타비용'] === 200.0 && $i['detail']['carrier'] === '가상택배');
$t = Documents::totals([], [['section' => 'storage', 'item' => '보관료', 'amount' => 50000], ['section' => 'etc', 'item' => '패널티', 'amount' => -20000]]);
check('직접 추가한 보관료와 음수 패널티', $t['supply'] === 30000.0 && $t['total'] === 33000.0);
$st = fn($code, $qty, $as = null) => $row(['section' => 'storage', 'resolve_as' => $as, 'data' => ['item_code' => $code, 'item' => "품목$code", 'stock' => $qty], 'calc' => ['v' => 2, 'levels' => [$lv(0, '계약택배', null), $lv(1, '가나로지스', 100)]]]);
$rows = [$st('A', 3), $st('B', 0), $st('A', 4), $st('C', 9, 'exclude'), $row(['section' => 'storage', 'data' => ['qty' => 5], 'calc' => ['v' => 2, 'levels' => [$lv(0, '계약택배', 1)]]])];
$k = Documents::stock($rows, '계약택배', 'customer');
check('재고확인증: 품목별로 더하고, 금액을 몰라도 넣고, 제외한 줄은 세어 알림', array_column($k['items'], 'qty', 'code') === ['A' => 7.0, 'B' => 0.0] && $k['excluded'] === 1);
check('재고확인증: 보관을 맡지 않은 업체는 없음', Documents::stock($rows, '다라물류', 'partner')['items'] === [] && count(Documents::stock($rows, '가나로지스', 'partner')['items']) === 2);
$sh = $doc(Documents::collect([$row(['settlement_id' => 7, 'data' => ['item' => '의자', 'sheet' => '배송비(가)'], 'calc' => ['v' => 2, 'settled' => 100.0, 'levels' => [$lv(0, '계약택배', 100)]]])]), '계약택배', 'customer')['rows'][0]['detail'];
check('세부 정산서를 나눌 원래 시트와 정산 번호', $sh['sheet'] === '배송비(가)' && $sh['settlement'] === 7);

// 협력사 정산(원자료)과 정산 확정의 오차
$cmp = fn(array $rows, array $sides = ['buy', 'sell']) => Documents::compare($rows, $sides);
$lv2 = fn(float $a, float $b, array $x = []) => ['v' => 2, 'settled' => $a, 'levels' => [$lv(0, '계약택배', $a, $x), $lv(4, '다라물류', $b, $x) + ['unit' => $b - ($x['toll'] ?? 0)]]];
$k = Documents::key('소리악기', '다라물류', 'partner');
$rows = [
    $row(['order_no' => 'C1', 'data' => ['item' => '본체', 'amount' => 50000, 'unit' => 50000, 'toll' => 7000, 'cod' => 11000], 'calc' => ['claim' => 57000.0, 'extras' => [['key' => 'toll', 'claim' => 7000.0]]] + $lv2(70000, 55000, ['toll' => 7000])]),
    $row(['order_no' => 'C1', 'data' => ['item' => '하체', 'amount' => 20000, 'unit' => 20000, 'toll' => 7000], 'calc' => ['claim' => 27000.0, 'extras' => [['key' => 'toll', 'claim' => 7000.0, 'once' => 1]]] + $lv2(30000, 20000, ['toll' => 0])]),
    $row(['order_no' => 'C2', 'data' => ['item' => '의자', 'amount' => 9000], 'resolve_as' => 'exclude', 'calc' => ['claim' => 9000.0] + $lv2(12000, 9000)]),
    $row(['section' => 'storage', 'data' => ['stock' => 3], 'calc' => ['claim' => null] + $lv2(500, 400)]),
];
$c = $cmp($rows)['list'];
check('원자료는 준 업체의 단계와만 비교, 다른 단계는 없음', array_keys($c) === [$k]);
check('오차 = 원자료 − 확정, 둘 다 착불비를 뺀 공급가', $c[$k]['claim'] === 83000.0 && $c[$k]['amount'] === 65000.0 && $c[$k]['diff'] === 18000.0 && $c[$k]['no_claim'] === 1);
['reasons' => $w, 'orders' => $o] = Documents::causes($c[$k]['rows'], $c[$k]['diff']);
check('까닭: 제외 9,000 + 추가비 한 번 7,000 + 단가 오차 2,000 = 오차', array_column($w, 'amount', 'key') === ['exclude' => 9000.0, 'once' => 7000.0, 'unit' => 2000.0]);
check('본체·하체는 한 주문', count($o) === 2 && array_column($o, 'diff', 'order_no')['C1'] === 9000.0);
$pair = function (array $a, array $b) use ($row, $lv, $cmp, $k) { // [원자료 단가, 원자료 추가비, 계약 단가, 계약 추가비]
    $mk = fn($n, $x) => $row(['order_no' => 'D1', 'data' => ['item' => $n, 'unit' => $x[0], 'amount' => $x[0]] + $x[1], 'calc' => ['v' => 2, 'claim' => (float)($x[0] + array_sum($x[1])), 'settled' => 1.0, 'extras' => array_map(fn($e, $v) => ['key' => $e, 'claim' => $v], array_keys($x[1]), $x[1]),
        'levels' => [$lv(0, '계약택배', 1.0), $lv(4, '다라물류', (float)($x[2] + array_sum($x[3])), $x[3]) + ['unit' => $x[2]]]]]);
    $c = $cmp([$mk('본체', $a), $mk('하체', $b)])['list'][$k];
    return Documents::causes($c['rows'], $c['diff']);
};
$z = $pair([37000, [], 30000, []], [0, [], 7000, []]);
check('본체에 다 적은 파일과 나눠 적은 계약: 주문 합계가 같으면 까닭도 주문도 없음', $z['orders'] === [] && $z['reasons'] === [] && $z['rounding'] === 0.0);
$z = $pair([40000, [], 30000, []], [0, [], 7000, []]);
check('주문 합계가 다르면 주문의 차이만', array_column($z['reasons'], 'amount', 'key') === ['unit' => 3000.0] && count($z['orders']) === 1);
$z = $pair([37000, ['toll' => 7000], 30000, ['lift' => 7000]], [0, [], 7000, []]);
check('추가비끼리 상쇄된 주문은 숨기지 않음', $z['orders'][0]['diff'] === 0.0 && $z['orders'][0]['why'] == ['extra:toll' => 7000.0, 'extra:lift' => -7000.0]);
$z = $pair([44000, [], 30000, ['lift' => 7000]], [0, [], 7000, []]);
check('품목 금액과 추가비가 상쇄된 주문도 숨기지 않음', count($z['orders'][0]['why']) === 2 && $z['orders'][0]['diff'] === 0.0);
$c = $cmp(array_map(fn($r) => ['partner_name' => ''] + $r, $rows))['list'];
check('청구 협력사를 비워 두면 마지막 단계로 보고 표시', $c[$k]['guess'] && $c[$k]['diff'] === 18000.0);
$bill = fn(string $side, ?string $carrier, float $claim) => $row(['partner_name' => '가상택배, 나상택배', 'section' => 'parcel', 'data' => array_filter(['side' => $side, 'carrier' => $carrier, 'amount' => $claim]), 'calc' => ['claim' => $claim] + $lv2(4000, 3000)]);
$rows = [$bill('buy', '가상택배', 3100), $bill('buy', '나상택배', 3000), $bill('sell', null, 4100)];
$c = $cmp($rows)['list'];
check('계약에 없는 택배사는 업체마다 따로, 매출은 고객사 청구와', $c[Documents::key('소리악기', '가상택배', 'carrier')]['diff'] === 100.0 && $c[Documents::key('소리악기', '나상택배', 'carrier')]['diff'] === 0.0 && $c[Documents::key('소리악기', '매출 청구데이터', 'sell')]['diff'] === 100.0 && $c[Documents::key('소리악기', '매출 청구데이터', 'sell')]['against'][0]['level'] === 0);
$c = $cmp($rows, ['sell']);
check('매입을 볼 수 없는 직원에게는 매입 금액이 없음', $c['hidden'] === 2 && count($c['list']) === 1 && !str_contains(json_encode($c, JSON_UNESCAPED_UNICODE), '가상택배'));
$cr = fn(string $partner, array $data = []) => $doc(Documents::collect([$row(['partner_name' => $partner, 'section' => 'parcel', 'data' => $data, 'calc' => ['v' => 2, 'settled' => 100.0, 'levels' => [$lv(0, '천일택배', 100)]]])]), '천일택배', 'customer')['rows'][0]['detail']['carrier'];
check('택배사가 준 파일은 그 택배사, 계약 단계의 업체·협력사 이름은 문서에 적지 않음', $cr('한진택배') === '한진택배' && $cr('천일택배') === null && $cr('유안로지스틱스') === null && $cr('한진택배, 롯데택배', ['side' => 'buy', 'carrier' => '롯데택배']) === '롯데택배' && $cr('한진택배, 롯데택배', ['side' => 'sell']) === null);
$tier = fn(string $partner, string $file = '', ?string $worker = null, array $peer = ['한진택배', '롯데택배']) => $doc(Documents::collect([$row(['partner_name' => $partner, 'file_name' => $file, 'section' => 'parcel', 'data' => array_filter(['worker' => $worker]), 'calc' => ['v' => 2, 'settled' => 80.0, 'levels' => array_merge([$lv(0, '천일택배', 100), $lv(1, '가물류', 90)], array_map(fn($n, $i) => $lv($i + 2, $n, 80), $peer, array_keys($peer)))]])]), '천일택배', 'customer')['rows'][0]['detail']['carrier'];
check('전국 택배사는 계약의 협력사로 적혀 있어도 그 택배사로 나눔', $tier('한진택배') === '한진택배' && $tier('롯데택배') === '롯데택배' && $tier('가물류') === null && $tier('천일택배') === null);
check('청구데이터 작성에 고객사를 적었으면 주문의 청구 협력사, 동급이면 고른 단계', $tier('소리악기', '', '롯데택배') === '롯데택배' && $tier('소리악기', '', null, ['한진택배']) === '한진택배' && $tier('', '', null, ['유안로지스틱스']) === null);
check('그래도 모르면 파일 이름의 택배사', $tier('', '롯데택배 11월.xlsx') === '롯데택배' && $tier('', '한진택배 롯데택배.xlsx') === null && $tier('', '11월.xlsx') === null);
// 착불 0% (12-26 사용자)
$cod = fn(string $partner, ?string $resolve = null, float $won = 0.0) => $row(['partner_name' => $partner, 'section' => 'parcel', 'resolve_as' => $resolve, 'data' => ['item' => '피아노 의자', 'amount' => 2300, 'other' => 2727, 'pay' => '착불'], 'calc' => ['v' => 2, 'claim' => 0.0, 'settled' => $won, 'extras' => [], 'notes' => [], 'pay' => ['raw' => '착불', 'label' => '착불', 'rate' => 0.0, 'file' => 5027.0],
    'levels' => [['rate' => $resolve ? null : 0.0] + $lv(0, '계약택배', $won), ['rate' => $resolve ? null : 0.0] + $lv(1, '한진택배', $won)]]]);
$d = Documents::collect([$cod('한진택배')])['docs'];
foreach ([['계약택배', 'customer'], ['한진택배', 'partner']] as [$who, $role]) {
    $x = $d[Documents::key('소리악기', $who, $role)]['rows'][0];
    check("착불은 {$who} 문서에서 택배비·기타비용 0원, 청구율 0%", (float)$x['amount'] === 0.0 && array_filter($x['items']) === [] && $x['detail']['rate'] === 0.0 && $x['detail']['pay'] === '착불' && $x['detail']['extra'] === null);
}
$c = array_values($cmp([$cod('한진택배')])['list'])[0];
check('착불은 청구 비교에서도 차이 없음', $c['diff'] === 0.0 && $c['rows'][0]['why'] === [] && $c['rows'][0]['price'] == [0, 0]);
check('직접 금액을 적은 착불은 그 금액, 청구율 표시 없음', ($x = Documents::collect([$cod('한진택배', 'manual', 1000.0)])['docs'][Documents::key('소리악기', '계약택배', 'customer')]['rows'][0])['items'] === ['택배비' => 1000.0] && $x['detail']['rate'] === null);
// 부가세를 1.1로 나눈 끝수 (12-26 사용자 "단가 오차 1원도 1.1나누기 오차"): [부가세 포함 운임, 부가세 포함 기타비용, 계약 단가, 계약 기타비용, 수량]
$net = function (float $g, float $f, float $u, float $e, int $q = 1, bool $vat = true) use ($row, $lv, $cmp) {
    $div = $vat ? 1.1 : 1;
    $data = ['item' => '상자', 'qty' => $q, 'amount' => round($g / $div, 4), 'other' => round($f / $div, 4)];
    $c = array_values($cmp([$row(['partner_name' => '한진택배', 'section' => 'parcel', 'order_no' => 'V1', 'data' => $data, 'calc' => ['v' => 2, 'claim' => App\Modules\Settlement\Calc::claim($data), 'settled' => 9.0, 'extras' => $f ? [['key' => 'other', 'claim' => $data['other']]] : [],
        'levels' => [$lv(0, '계약택배', 9.0), $lv(1, '한진택배', $u + $e, $f ? ['other' => $e] : [])]]])])['list'])[0];
    return Documents::causes($c['rows'], $c['diff']);
};
check('운임과 기타비용의 끝수가 모여 1원이 되어도 단가 오차 아님', $net(2350, 3000, 2136, 2727)['orders'] === []);
check('계약 단가를 올리거나 버려 적었어도 같은 단가', $net(2350, 0, 2137, 0)['orders'] === [] && $net(2380, 0, 2163, 0)['orders'] === [] && $net(4700, 0, 4274, 0, 2)['orders'] === []);
check('진짜로 1원 넘게 다르면 그대로 오차', $net(2380, 0, 2165, 0)['orders'][0]['why'] === ['other' => -1.0] && $net(2380, 0, 2162, 0)['orders'][0]['diff'] === 2.0 && $net(2380, 3000, 2064, 2727)['orders'][0]['why'] === ['other' => 100.0]);
check('기타비용만 다르면 기타비용만', array_keys($net(2350, 3000, 2136, 2700)['orders'][0]['why']) === ['extra:other']);
check('부가세 별도 파일은 1원 차이도 오차', $net(2137, 0, 2136, 0, 1, false)['orders'][0]['diff'] === 1.0);
$size = fn(string $partner, $v, array $d = []) => $doc(Documents::collect([$row(['partner_name' => $partner, 'section' => 'parcel', 'data' => ['size' => $v] + $d, 'calc' => ['v' => 2, 'settled' => 80.0, 'levels' => [$lv(0, '계약택배', 100.0), $lv(1, $partner, 80.0)]]])]), '계약택배', 'customer')['rows'][0]['detail']['size'];
check('롯데택배는 직접 올린 파일도 세변합 대신 운임타입', $size('롯데택배', '76') === 'A' && $size('롯데택배', '59.5') === 'S' && $size('롯데택배', '164') === 'E-1' && $size('가물류', '100', ['worker' => '롯데택배']) === 'C' && $size('롯데택배', 'B') === 'B' && $size('롯데택배', '0') === null);
check('다른 택배사는 파일에 적힌 그대로', $size('한진택배', 'A') === 'A' && $size('경동택배', '76') === '76');
// 누가 누구에게 정산하는지의 짝 (1-2 사용자)
$ship = fn(string $no, array $lv) => $row(['section' => 'parcel', 'order_no' => $no, 'data' => ['order_no' => $no], 'calc' => ['v' => 2, 'settled' => $lv[0]['amount'], 'levels' => $lv]]);
$rows = [
    $ship('H1', [$lv(0, '계약택배', 1000), $lv(1, '가나로지스', 1000), $lv(2, '사아교역', 800), $lv(3, '한진택배', 790)]),
    $ship('H1', [$lv(0, '계약택배', 500), $lv(1, '가나로지스', 500), $lv(2, '사아교역', 400), $lv(3, '한진택배', 400)]),
    $ship('L1', [$lv(0, '계약택배', 100), $lv(1, '가나로지스', 90), $lv(2, '사아교역', 70), $lv(4, '롯데택배', 60)]),
];
$docs = Documents::collect($rows)['docs'];
$say = fn(array $ps) => array_map(fn($p) => "{$p['payer']}-{$p['party']} {$p['sale']} " . ($p['cost'] ?? '없음'), $ps);
$ps = Documents::pairs($docs);
check('짝마다 매출·매입: 4차 롯데도 실제로 준 2차 아래로', $say($ps) === ['소리악기-계약택배 1600 1590', '계약택배-가나로지스 1590 1270', '가나로지스-사아교역 1270 1250', '사아교역-한진택배 1190 없음', '사아교역-롯데택배 60 없음']);
check('청구건은 주문건수 (같은 주문번호는 한 건)', $ps[0]['counts'] === ['parcel' => 2] && $ps[4]['counts'] === ['parcel' => 1]);
$docs = Documents::collect([$rows[0], $ship('D1', [$lv(0, '계약택배', 300), $lv(3, '한진택배', 200)])])['docs'];
check('같은 업체라도 주는 곳이 다르면 따로', $say(Documents::pairs($docs)) === ['소리악기-계약택배 1300 1200', '계약택배-가나로지스 1000 800', '가나로지스-사아교역 800 790', '계약택배-한진택배 200 없음', '사아교역-한진택배 790 없음']);
$line = fn(string $role, string $party, int $won, array $o = []) => [Documents::key('소리악기', $party, $role) => [['section' => 'etc', 'item' => '기타', 'amount' => $won] + $o]];
$docs = Documents::collect([$rows[0]])['docs'];
check('직접 추가한 줄도 주는 곳 아래로, 매출·매입 모두', $say(Documents::pairs($docs, $line('customer', '계약택배', 50) + $line('partner', '가나로지스', 30))) === ['소리악기-계약택배 1050 1030', '계약택배-가나로지스 1030 800', '가나로지스-사아교역 800 790', '사아교역-한진택배 790 없음']);
$docs = Documents::collect([$row(['section' => 'etc', 'calc' => ['v' => 2, 'settled' => 0.0, 'levels' => [$lv(0, '계약택배', 0) + ['free' => 1], $lv(1, '가나로지스', 70)]]])])['docs'];
check('고객사에 청구하지 않고 협력사에만 준 것', $say(Documents::pairs($docs)) === ['소리악기-계약택배 0 70', '계약택배-가나로지스 70 없음']);

echo $fail ? "실패 $fail\n" : "모두 통과\n";
exit($fail ? 1 : 0);
