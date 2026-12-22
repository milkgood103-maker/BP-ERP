<?php
// 실행: php tests/SettlementCalcTest.php  (업체·금액은 모두 지어낸 값)
declare(strict_types=1);

require dirname(__DIR__) . '/app/src/Modules/Settlement/Calc.php';

use App\Modules\Settlement\Calc;

$fail = 0;
function check(string $name, bool $ok): void
{
    global $fail;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . PHP_EOL;
    $fail += $ok ? 0 : 1;
}

$chain = ['structure' => '2-3', 'tiers' => ['가나로지스', '설치팀', '다라물류']];
$c = ['id' => 1, 'contract_name' => '계약택배', 'chains' => ['install' => $chain, 'delivery' => $chain, 'extra' => $chain, 'storage' => $chain, 'transport' => $chain], 'items' => [
    'install' => [
        ['data' => ['settle' => '피아노', 'item' => '피아노', 'metro' => 100000, 'local' => 120000], 'subs' => ['metro' => [90000, 50000, 60000], 'local' => [110000, 50000, 70000]]],
        ['data' => ['settle' => '의자', 'item' => '의자', 'metro' => 20000], 'subs' => ['metro' => [18000, null, null]]],
    ],
    'delivery' => [
        ['data' => ['kind' => '설치', 'pct' => 100], 'subs' => ['pct' => [100, 100, 100]]],
        ['data' => ['kind' => '출발후취소', 'pct' => 80], 'subs' => ['pct' => [80, 50, 50]]],
    ],
    'extra' => [
        ['data' => ['kind' => '사다리차', 'floor' => '2층', 'price' => 60000], 'subs' => ['price' => [60000, 60000, 60000]]],
        ['data' => ['kind' => '양중비', 'floor' => '2층', 'price' => 20000, 'per_floor' => 10000], 'subs' => ['price' => [20000, 20000, 15000], 'per_floor' => [10000, 10000, 5000]]],
        ['data' => ['kind' => '통행료', 'price' => '실비청구'], 'subs' => ['price' => ['실비청구', '실비청구', '실비청구']]],
    ],
    'storage' => [['data' => ['basis' => '평', 'price' => 40000], 'subs' => ['price' => [38000, null, 30000]]]],
    'transport' => [['data' => ['dest' => '부산센터', 'ton' => '5톤', 'price' => 400000], 'subs' => ['price' => [380000, null, 350000]]]],
]];
$none = fn() => null;
$run = fn(array $row, string $section = 'install', ?callable $t = null) => Calc::row($section, $row, '(주)다라 물류', $c, $t ?? $none);

check('권역: 경기 → 수도권, 제주 → 제주권, 부산 → 지방권, 빈 주소 → 모름', [Calc::region('경기 광주시'), Calc::region('제주특별자치도'), Calc::region('부산 연제구'), Calc::region('')] === ['metro', 'jeju', 'local', null]);
check('2-3차 동급의 3차는 1차에게 받음', Calc::path('2-3', 3) === [0, 1, 3] && Calc::path('seq', 3) === [0, 1, 2, 3]);

$r = $run(['type' => '피아노', 'address' => '인천 서구', 'qty' => 1, 'amount' => 60000, 'status' => '배송완료', 'order_type' => '익일(설치)']);
check('맞는 줄: 오차 없음, 단계별 100,000 → 90,000 → 60,000', !$r['issues'] && array_column($r['levels'], 'amount') === [100000.0, 90000.0, 60000.0]);
$r = $run(['type' => '피아노', 'address' => '인천 서구', 'qty' => 2, 'amount' => 130000]);
check('수량 2, 청구가 10,000 많음', $r['issues'] === ['diff'] && $r['diff'] === 10000.0);
$r = $run(['type' => '피아노', 'address' => '인천 서구', 'amount' => 30000, 'status' => '시공전회수(80%)', 'order_type' => '일반오더']);
check('출발후취소: 고객사 80%, 협력사 50%', !$r['issues'] && $r['expected'] === 30000.0 && $r['levels'][0]['amount'] === 80000.0);
$r = $run(['type' => '피아노', 'address' => '인천 서구', 'amount' => 60000, 'status' => '개봉후회수(150%)']);
check('계약에 없는 청구율은 확인 필요, 계약 금액은 모름', $r['issues'] === ['rate'] && $r['expected'] === null);
$r = $run(['type' => '의자', 'address' => '서울 중구', 'amount' => 10000]);
check('하불 단가가 빈 줄', $r['issues'] === ['price'] && $r['expected'] === null);
check('모르는 품목', $run(['item' => '드럼', 'address' => '서울 중구', 'amount' => 1])['issues'] === ['item']);
check('이어 둔 품목은 그 단가로', !$run(['item' => '드럼', 'address' => '서울 중구', 'amount' => 60000], 'install', fn($k) => $k === 'item' ? '피아노' : null)['issues']);
check('주소가 없으면 권역 확인', $run(['type' => '피아노', 'amount' => 60000])['issues'] === ['region']);
check('권역을 직접 고르면 그 권역', $run(['type' => '피아노', 'region' => 'local', 'amount' => 70000])['issues'] === []);

$base = ['type' => '피아노', 'address' => '서울 중구', 'amount' => 60000];
$r = $run($base + ['ladder' => 60000, 'toll' => 7000]);
check('사다리차 정액 + 통행료 실비', !$r['issues'] && $r['claim'] === 127000.0 && $r['levels'][0]['amount'] === 167000.0);
$r = $run($base + ['lift' => 25000]);
check('양중비 2층 추가: 협력사 15,000+5,000×2, 고객사 20,000+10,000×2', !$r['issues'] && $r['levels'][0]['amount'] === 140000.0);
$r = $run($base + ['bs' => 5000]);
check('계약에 없는 추가비', $r['issues'] === ['extra'] && $r['expected'] === null);

check('정산본 안의 계산 오류', in_array('math', $run(['type' => '피아노', 'address' => '서울', 'unit' => 60000, 'qty' => 2, 'amount' => 60000])['issues'], true));
$r = $run(['qty' => 10, 'days' => 7, 'unit' => 30000, 'amount' => 70000], 'storage');
check('창고비: 평수 × 일수/30, 천원 올림', !$r['issues'] && $r['expected'] === 70000.0);
$stock = ['no_amount' => 1, 'stock' => 12, 'item' => '가상 품목', 'center' => '가상센터'];
$r = $run($stock, 'storage');
check('금액 없는 재고 파일: 평 단가는 청구 수량을 적어야 함, 0원 청구로 보지 않음', $r['issues'] === ['qty'] && $r['claim'] === null && $r['expected'] === null && Calc::settled($r, null) === null);
$r = $run(array_diff_key($stock, ['stock' => 1]) + ['qty' => 2.5], 'storage');
check('청구 수량을 적으면 계약 단가로 계산, 오차 없음', !$r['issues'] && $r['diff'] === null && $r['expected'] === 75000.0 && Calc::settled($r, null) === 75000.0 && $r['levels'][0]['amount'] === 100000.0);
$r = $run(array_diff_key($stock, ['center' => 1]) + ['per_plt' => 5, 'area' => 0.3], 'storage');
check('센터를 고르기 전에는 미리 계산만 하고 확인 필요', $r['issues'] === ['center'] && $r['expected'] === 27000.0 && Calc::settled($r, null) === null);
$c2 = $c;
$c2['items']['storage'][] = ['data' => ['center' => '용인 센터', 'basis' => '평', 'price' => 50000], 'subs' => ['price' => [45000, null, 35000]]];
$at = fn($row, $c) => Calc::row('storage', $row, '다라물류', $c, $none);
check('센터별 단가: 그 센터 줄 먼저, 없으면 센터를 안 적은 줄', $at(['center' => '용인센터', 'qty' => 1] + $stock, $c2)['expected'] === 35000.0 && $at($stock + ['qty' => 1], $c2)['expected'] === 30000.0);
$only = ['items' => ['storage' => [$c2['items']['storage'][1]]]] + $c;
check('다른 센터 단가만 있으면 쓰지 않음', $at($stock + ['qty' => 1], $only)['issues'] === ['item'] && $at(['no_amount' => 1, 'item' => '가상', 'qty' => 1], $only)['issues'] === ['center']);
check('이름표에서 품목명 빼기', [Calc::short('install', ['settle' => '일체형', 'item' => '전자악기', 'ship' => '설치']), Calc::short('install', ['item' => '의자', 'ship' => '설치'])] === ['일체형 · 설치', '의자 · 설치']);
check('적힌 수량보다 적재 기준이 먼저', $run($stock + ['per_plt' => 5, 'area' => 0.3, 'qty' => 4], 'storage')['qty'] === 0.9);
check('재고가 있는데 적재 기준이 없으면 적힌 수량이 있어도 확인 필요', $run($stock + ['qty' => 4], 'storage')['issues'] === ['qty']);
check('재고 0개는 0원', $run(['stock' => 0] + $stock, 'storage')['expected'] === 0.0);
$r = $run($stock + ['per_plt' => 5, 'area' => 0.3], 'storage');
check('재고 12개 ÷ 적재량 5 = 3파렛트, × 0.3평 = 0.9평, × 평당 30,000', !$r['issues'] && $r['qty'] === 0.9 && $r['pallet']['plt'] === 3.0 && $r['expected'] === 27000.0);
check('보관 단위: PLT는 적재량으로 올림, 개는 재고 그대로, 적재 기준이 없으면 비움', [Calc::storageQty(['stock' => 12, 'per_plt' => 5], ['basis' => 'PLT', 'apply' => '1개월'])['qty'], Calc::storageQty(['stock' => 12], ['basis' => '개당'])['qty'], Calc::storageQty(['stock' => 12], ['basis' => '보관료'])['qty'], Calc::storageQty(['stock' => 12], ['basis' => 'PLT'])['qty']] === [3.0, 12.0, null, null]);
$r = $run(['no_amount' => 1, 'type' => '피아노', 'address' => '서울 중구', 'qty' => 2], 'install');
check('금액 없는 설치비도 계약 단가로', !$r['issues'] && $r['claim'] === null && Calc::settled($r, null) === 120000.0);
$r = $run(['from' => '용인', 'to' => '부산 센터', 'ton' => '5T', 'amount' => 350000], 'transport');
check('용차비: 하차지·톤수로 찾음', !$r['issues'] && $r['expected'] === 350000.0);
check('기타는 사람이 확인', $run(['item' => '폐기비', 'amount' => 1000], 'etc')['issues'] === ['etc']);
check('계약 없음', Calc::row('install', $base, '다라물류', null, $none)['issues'] === ['contract']);
check('구조에 없는 협력사', Calc::row('install', $base, '없는회사', $c, $none)['issues'] === ['chain']);

$p = ['type' => '피아노', 'address' => '서울 중구', 'order_type' => '일반오더', 'status' => '배송완료', 'qty' => 1];
$r = $run($p + ['unit' => 62000, 'rate' => 1, 'amount' => 62000]);
check('단가만 다름', $r['issues'] === ['unit', 'diff'] && $r['unit_diff'] === 2000.0 && $r['rate_diff'] === 0.0);
$r = $run(['status' => '출발후취소'] + $p + ['unit' => 60000, 'rate' => 0.8, 'amount' => 48000]);
check('청구율만 다름', $r['issues'] === ['ratio', 'diff'] && $r['unit_diff'] === 0.0 && $r['rate_diff'] === 0.3);
$r = $run(['status' => '출발후취소'] + $p + ['unit' => 30000, 'rate' => 1, 'amount' => 30000]);
check('합계는 같아도 단가와 청구율이 다르면 확인', $r['issues'] === ['ratio', 'unit'] && $r['diff'] === 0.0);
check('청구율 칸이 없고 단가에 청구율을 곱해 적은 줄은 맞음', $run(['status' => '출발후취소'] + $p + ['unit' => 30000, 'amount' => 30000])['issues'] === []);
$r = $run(['type' => '드럼'] + $p + ['rate' => 1, 'amount' => 1000]);
check('품목을 몰라도 청구율은 찾음', $r['issues'] === ['item'] && $r['rate'] === 1.0 && $r['rate_name'] === '설치');
$r = $run(['status' => '알수없음'] + $p + ['unit' => 60000, 'amount' => 60000]);
check('청구율을 몰라도 단가는 비교, 모르는 상태는 100%로 치지 않음', $r['issues'] === ['rate'] && $r['unit'] === 60000.0 && $r['unit_diff'] === 0.0);

$bad = $run(['type' => '피아노', 'address' => '서울', 'amount' => 65000]);
check('처리 전 null, 청구대로·계약 단가로·제외', [Calc::settled($bad, null), Calc::settled($bad, 'claim'), Calc::settled($bad, 'contract'), Calc::settled($bad, 'exclude')] === [null, 65000.0, 60000.0, 0.0]);
check('착불비는 1.1 로 나눠 뺌', Calc::totals(1000000, 110000) === ['supply' => 900000.0, 'vat' => 90000.0, 'total' => 990000.0]);

echo $fail ? "실패 $fail\n" : "모두 통과\n";
exit($fail ? 1 : 0);
