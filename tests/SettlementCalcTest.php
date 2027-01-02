<?php
// 실행: php tests/SettlementCalcTest.php  (업체·금액은 모두 지어낸 값)
declare(strict_types=1);

require dirname(__DIR__) . '/app/bootstrap.php';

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
$run = fn(array $row, string $section = 'install', ?callable $t = null, ?string $sender = '(주)다라 물류') => Calc::row($section, $row, $sender, $c, $t ?? $none);
$amounts = fn(array $r) => array_column($r['levels'], 'amount', 'level');
$settled = fn(array $r, ?string $how = null, array $data = []) => Calc::settle($r, $how, $data)['settled'];

check('권역: 경기 → 수도권, 제주 → 제주권, 부산 → 지방권, 빈 주소 → 모름', [Calc::region('경기 광주시'), Calc::region('제주특별자치도'), Calc::region('부산 연제구'), Calc::region('')] === ['metro', 'jeju', 'local', null]);
$seq = ['structure' => 'seq'] + $chain;
$with = fn(string $structure, array $tiers) => ['chains' => ['install' => ['structure' => $structure, 'tiers' => $tiers]]] + $c;
check('순차하불은 원자료를 누가 줬는지와 상관없이 모든 단계', Calc::route($with('seq', ['가', '나', '다']), 'install', null, '계약에 없는 회사') === [0, 1, 2, 3]);
check('동급은 일한 한 곳만: 원자료를 준 업체, 사람이 고른 업체가 먼저, 모르면 정해야 함', [Calc::route($c, 'install', null, '다라물류'), Calc::route($c, 'install', '설치팀', '다라물류'), Calc::route($c, 'install', null, '모름')] === [[0, 1, 3], [0, 1, 2], null]);
$low = $with('1-2', ['설치팀', '나', '다']);
check('1-2차 동급 아래의 3차는 2차가 일할 때만', [Calc::route($low, 'install', null, '다'), Calc::route($low, 'install', '설치팀', '다'), Calc::route($low, 'install', null, '설치팀')] === [[0, 2, 3], [0, 1], [0, 1]]);
$five = ['가', '나', '다', '라', '마'];
check('5차 협력사: 순차하불은 5차까지, 2-5차 동급은 일한 한 곳만', [Calc::route($with('seq', $five), 'install', null, null), Calc::route($with('2-5', $five), 'install', '마', null), Calc::route($with('2-5', $five), 'install', '다', '마'), Calc::route($with('4-5', $five), 'install', null, '마'), Calc::peers(['structure' => '1-5', 'tiers' => $five])]
    === [[0, 1, 2, 3, 4, 5], [0, 1, 5], [0, 1, 3], [0, 1, 2, 3, 5], [1, 2, 3, 4, 5]]);
$haul = ['structure' => 'seq', 'tiers' => $five];
$c5 = ['chains' => ['transport' => $haul], 'items' => ['transport' => [['data' => ['dest' => '부산센터', 'ton' => '5톤', 'price' => 400000], 'subs' => ['price' => [390000, 380000, 370000, 360000, 350000]]]]]] + $c;
$r5 = Calc::row('transport', ['from' => '용인', 'to' => '부산센터', 'ton' => '5톤', 'qty' => 1, 'amount' => 350000], '마', $c5, $none);
check('5차까지 단가가 단계마다 계산되고 고객사 청구는 그대로', !$r5['issues'] && $amounts($r5) === [0 => 400000.0, 1 => 390000.0, 2 => 380000.0, 3 => 370000.0, 4 => 360000.0, 5 => 350000.0] && Calc::settle($r5, null, [])['settled'] === 400000.0);
check('협력사가 없는 계약 항목은 계약사만', Calc::route($with('seq', []), 'install', null, '다라물류') === [0]);

$p = ['type' => '피아노', 'address' => '인천 서구', 'qty' => 1, 'amount' => 60000, 'status' => '배송완료', 'order_type' => '익일(설치)'];
$r = $run($p);
check('단계별 100,000 → 90,000 → 60,000, 고객사 청구 100,000', !$r['issues'] && !$r['notes'] && $amounts($r) === [0 => 100000.0, 1 => 90000.0, 3 => 60000.0] && $settled($r) === 100000.0);
$r = $run($p, 'install', null, '계약에 없는 회사');
check('원자료를 준 업체를 모르고 동급이면 일한 협력사를 골라야 하고, 그 위 단계는 보여 줌', $r['issues'] === ['worker'] && $amounts($r) === [0 => 100000.0, 1 => 90000.0] && $settled($r, 'contract') === null && count($r['peers']) === 2);
$r = $run($p + ['worker' => '설치팀'], 'install', null, null);
check('일한 협력사를 고르면 계산됨', !$r['issues'] && $amounts($r) === [0 => 100000.0, 1 => 90000.0, 2 => 50000.0]);
$r = $run(['qty' => 2, 'amount' => 130000] + $p);
check('원자료 금액이 계약과 달라도 정산은 계약대로, 차이는 참고', !$r['issues'] && $r['notes'] === ['diff'] && $r['diff'] === 10000.0 && $settled($r) === 200000.0 && $amounts($r)[3] === 120000.0);
$r = $run(['type' => '피아노', 'address' => '인천 서구', 'amount' => 30000, 'status' => '시공전회수(80%)', 'order_type' => '일반오더']);
check('출발후취소: 고객사 80%, 3차 50%', !$r['issues'] && $amounts($r) === [0 => 80000.0, 1 => 72000.0, 3 => 30000.0]);
$r = $run(['type' => '피아노', 'address' => '인천 서구', 'amount' => 60000, 'status' => '개봉후회수(150%)']);
check('계약에 없는 청구율은 확인 필요, 금액은 모름', $r['issues'] === ['rate'] && $r['expected'] === null && $settled($r, 'contract') === null);
$r = $run(['type' => '의자', 'address' => '서울 중구', 'amount' => 10000]);
check('단가가 빈 단계를 알려 줌', $r['issues'] === ['price'] && $r['blank'] === ['다라물류'] && $r['expected'] === 20000.0 && $settled($r, 'contract') === null);
check('단계별 금액을 직접 적음, 빠진 단계가 있으면 안 됨', $settled($r, 'manual', ['manual' => [0 => 20000, 1 => 18000, 3 => 15000]]) === 20000.0 && $settled($r, 'manual', ['manual' => [0 => 20000]]) === null);
check('모르는 품목', $run(['item' => '드럼', 'address' => '서울 중구', 'amount' => 1])['issues'] === ['item']);
check('이어 둔 품목은 그 단가로', !$run(['item' => '드럼', 'address' => '서울 중구', 'amount' => 60000], 'install', fn($k) => $k === 'item' ? '피아노' : null)['issues']);
check('주소가 없으면 권역 확인', $run(['type' => '피아노', 'amount' => 60000])['issues'] === ['region']);
check('권역을 직접 고르면 그 권역', $amounts($run(['type' => '피아노', 'region' => 'local', 'amount' => 70000]))[0] === 120000.0);

$base = ['type' => '피아노', 'address' => '서울 중구', 'amount' => 60000];
$r = $run($base + ['ladder' => 60000, 'toll' => 7000]);
check('사다리차 정액 + 통행료 실비', !$r['issues'] && $r['claim'] === 127000.0 && $r['levels'][0]['amount'] === 167000.0);
$r = $run($base + ['lift' => 25000]);
check('양중비 2층 추가: 협력사 15,000+5,000×2, 고객사 20,000+10,000×2', !$r['issues'] && $r['levels'][0]['amount'] === 140000.0);
$r = Calc::row('install', $base + ['worker' => '다라물류', 'lift' => 25000], null, $c, $none);
check('누가 준 자료인지 몰라도 같은 추가비 줄을 찾음', !$r['issues'] && $amounts($r) === [0 => 140000.0, 1 => 130000.0, 3 => 85000.0]);
$r = $run($base + ['bs' => 5000]);
$real = Calc::settle($r, 'real', $base + ['bs' => 5000]);
check('계약에 없는 추가비는 확인, 실비로 하면 모든 단계에 그대로 더함', $r['issues'] === ['extra'] && $r['expected'] === null && $amounts($real) === [0 => 105000.0, 1 => 95000.0, 3 => 65000.0] && $real['levels'][0]['extras']['bs'] === 5000.0);

check('원자료 안의 계산 오류는 참고', in_array('math', $run(['type' => '피아노', 'address' => '서울', 'unit' => 60000, 'qty' => 2, 'amount' => 60000])['notes'], true));
$r = $run(['qty' => 10, 'days' => 7, 'unit' => 30000, 'amount' => 70000], 'storage');
check('창고비: 평수 × 일수/30, 천원 올림', !$r['issues'] && !$r['notes'] && $amounts($r)[3] === 70000.0);
$stock = ['no_amount' => 1, 'stock' => 12, 'item' => '가상 품목', 'center' => '가상센터'];
$r = $run($stock, 'storage');
check('금액 없는 재고 파일: 평 단가는 적재 기준이 필요, 0원으로 보지 않음', $r['issues'] === ['qty'] && $r['claim'] === null && $r['expected'] === null && $settled($r) === null);
$r = $run(array_diff_key($stock, ['stock' => 1]) + ['qty' => 2.5], 'storage');
check('청구 수량을 적으면 계약 단가로 계산, 오차 없음', !$r['issues'] && $r['diff'] === null && $amounts($r) === [0 => 100000.0, 1 => 95000.0, 3 => 75000.0] && $settled($r) === 100000.0);
$r = $run(array_diff_key($stock, ['center' => 1]) + ['per_plt' => 5, 'area' => 0.3], 'storage');
check('센터를 고르기 전에는 미리 계산만 하고 확인 필요', $r['issues'] === ['center'] && $r['expected'] === 36000.0 && $settled($r) === null);
$c2 = $c;
$c2['items']['storage'][] = ['data' => ['center' => '용인 센터', 'basis' => '평', 'price' => 50000], 'subs' => ['price' => [45000, null, 35000]]];
$at = fn($row, $c) => Calc::row('storage', $row, '다라물류', $c, $none);
check('센터별 단가: 그 센터 줄 먼저, 없으면 센터를 안 적은 줄', $at(['center' => '용인센터', 'qty' => 1] + $stock, $c2)['expected'] === 50000.0 && $at($stock + ['qty' => 1], $c2)['expected'] === 40000.0);
$only = ['items' => ['storage' => [$c2['items']['storage'][1]]]] + $c;
check('다른 센터 단가만 있으면 쓰지 않음', $at($stock + ['qty' => 1], $only)['issues'] === ['item'] && $at(['no_amount' => 1, 'item' => '가상', 'qty' => 1], $only)['issues'] === ['center']);
check('이름표에서 품목명 빼기', [Calc::short('install', ['settle' => '일체형', 'item' => '전자악기', 'ship' => '설치']), Calc::short('install', ['item' => '의자', 'ship' => '설치'])] === ['일체형 · 설치', '의자 · 설치']);
check('적힌 수량보다 적재 기준이 먼저', $run($stock + ['per_plt' => 5, 'area' => 0.3, 'qty' => 4], 'storage')['qty'] === 0.9);
$c4 = $c;
$c4['items']['extra'] = [['data' => ['kind' => '계단배송비', 'price' => 33000], 'subs' => ['price' => [31000, null, 30000]]]];
$r = Calc::row('install', $base + ['lift' => 33000], null, $c4, $none);
check('계약에 계단배송비로 적은 줄은 양중비', $r['extras'][0]['found'] === true);
$c3 = $c; // 계약 단가 줄의 반영평수 (12-24): 품목에 따로 적은 평수가 없을 때만 씀
$c3['items']['storage'][0]['data']['area'] = 0.8;
$r = $at($stock + ['per_plt' => 5], $c3);
check('계약 반영평수로 청구 평수', $r['qty'] === 2.4 && $r['expected'] === 96000.0 && $r['pallet']['contract_area'] === 0.8 && !in_array('qty', $r['issues'], true));
$c3['items']['storage'][0]['subs']['area'] = [0.7, null, null]; // 협력사마다 다른 반영평수 (12-24)
$r = $at($stock + ['per_plt' => 5], $c3);
check('협력사 반영평수: 적은 곳만 그 평수, 비우면 고객사와 같음', $amounts($r) === [0 => 96000.0, 1 => 79800.0, 3 => 72000.0] && array_column($r['levels'], 'qty', 'level') === [0 => 2.4, 1 => 2.1, 3 => 2.4] && $r['qty'] === 2.4);
check('품목에 적은 평수는 협력사에 따로 적은 평수를 바꾸지 않음', $amounts($at($stock + ['per_plt' => 5, 'area' => 0.3], $c3)) === [0 => 36000.0, 1 => 79800.0, 3 => 27000.0]);
check('품목에 적은 평수가 먼저', $at($stock + ['per_plt' => 5, 'area' => 0.3], $c3)['qty'] === 0.9);
check('적재량이 없으면 반영평수만으로 계산 안 함', in_array('qty', $at($stock, $c3)['issues'], true));
check('재고가 있는데 적재 기준이 없으면 적힌 수량이 있어도 확인 필요', $run($stock + ['qty' => 4], 'storage')['issues'] === ['qty']);
check('재고 0개는 0원', $run(['stock' => 0] + $stock, 'storage')['expected'] === 0.0);
$r = $run($stock + ['per_plt' => 5, 'area' => 0.3], 'storage');
check('재고 12개 ÷ 적재량 5 = 3파렛트, × 0.3평 = 0.9평, × 평당 30,000', !$r['issues'] && $r['qty'] === 0.9 && $r['pallet']['plt'] === 3.0 && $amounts($r)[3] === 27000.0);
check('보관 단위: PLT는 적재량으로 올림, 개는 재고 그대로, 적재 기준이 없으면 비움', [Calc::storageQty(['stock' => 12, 'per_plt' => 5], ['basis' => 'PLT', 'apply' => '1개월'])['qty'], Calc::storageQty(['stock' => 12], ['basis' => '개당'])['qty'], Calc::storageQty(['stock' => 12], ['basis' => '보관료'])['qty'], Calc::storageQty(['stock' => 12], ['basis' => 'PLT'])['qty']] === [3.0, 12.0, null, null]);
$r = $run(['no_amount' => 1, 'type' => '피아노', 'address' => '서울 중구', 'qty' => 2], 'install');
check('금액 없는 설치비도 계약 단가로', !$r['issues'] && $r['claim'] === null && $amounts($r)[3] === 120000.0);
$r = $run(['from' => '용인', 'to' => '부산 센터', 'ton' => '5T', 'amount' => 350000], 'transport');
check('용차비: 하차지·톤수로 찾음', !$r['issues'] && $amounts($r) === [0 => 400000.0, 1 => 380000.0, 3 => 350000.0]);
$trip = ['no' => 'T-1', 'ym' => '2026-11', 'sale' => 330000.0, 'purchase' => 310000.0, 'haul' => 300000.0, 'extra' => [30000.0, 20000.0, 10000.0], 'carrier' => '가나로지스', 'haul_carrier' => '다라물류', 'ratio' => 1.0];
$tr = fn(array $t = [], array $row = []) => $run($row + ['from' => '용인', 'to' => '부산 센터', 'ton' => '5T', 'qty' => 1, 'no_amount' => 1, 'trip' => $t + $trip], 'transport');
$r = $tr();
check('수송 정산의 배차 금액이 계약 단가보다 먼저, 추가비는 따로 표시', !$r['issues'] && $amounts($r) === [0 => 330000.0, 1 => 310000.0, 3 => 300000.0] && $r['levels'][0]['unit'] === 300000.0 && $r['levels'][0]['extras'] === ['other' => 30000.0]);
check('배차 금액을 다 알면 계약에 없는 구간이어도 됨', !$tr([], ['to' => '없는곳'])['issues']);
check('운송사 청구 금액은 참고로만 견줌', [($r = $tr([], ['no_amount' => null, 'amount' => 305000.0]))['diff'], $settled($r)] === [5000.0, 330000.0]);
check('배차에 0원이면 확인', ($r = $tr(['sale' => 0.0]))['issues'] === ['tripblank'] && $settled($r) === null && $settled($r, 'contract') === 400000.0);
check('계약에 없는 협력사면 확인', in_array('tripwho', $tr(['carrier' => '모르는곳'])['issues'], true));
$r = $run(['item' => '폐기비', 'amount' => 1000], 'etc');
check('기타·도급비는 실비로 하면 모든 단계 같은 금액', $r['issues'] === ['etc'] && $settled($r) === null && $amounts(Calc::settle($r, 'real', ['amount' => 1000])) === [0 => 1000.0, 1 => 1000.0, 3 => 1000.0] && $run(['item' => '인력', 'amount' => 1], 'labor')['issues'] === ['etc']);
check('계약 없음', Calc::row('install', $base, '다라물류', null, $none)['issues'] === ['contract']);

$p = ['type' => '피아노', 'address' => '서울 중구', 'order_type' => '일반오더', 'status' => '배송완료', 'qty' => 1];
check('원자료 단가만 다름', $run($p + ['unit' => 62000, 'rate' => 1, 'amount' => 62000])['notes'] === ['unit', 'diff']);
$r = $run(['status' => '출발후취소'] + $p + ['unit' => 60000, 'rate' => 0.8, 'amount' => 48000]);
check('원자료 청구율만 다름', !$r['issues'] && $r['notes'] === ['ratio', 'diff'] && $r['ref']['rate'] === 0.5 && $r['rate'] === 0.8);
check('청구율 칸이 없고 단가에 청구율을 곱해 적은 줄은 같음', $run(['status' => '출발후취소'] + $p + ['unit' => 30000, 'amount' => 30000])['notes'] === []);
$r = $run(['type' => '드럼'] + $p + ['rate' => 1, 'amount' => 1000]);
check('품목을 몰라도 청구율은 찾음', $r['issues'] === ['item'] && $r['rate'] === 1.0 && $r['rate_name'] === '설치');
$r = $run(['status' => '알수없음'] + $p + ['unit' => 60000, 'amount' => 60000]);
check('청구율을 몰라도 단가는 찾음, 모르는 상태는 100%로 치지 않음', $r['issues'] === ['rate'] && $r['unit'] === 100000.0);

$r = $run($p + ['amount' => 60000]);
$r['issues'][] = 'dup';
check('중복은 확인해야 하고, 계약대로 하면 그대로 청구, 제외하면 0원', [$settled($r), $settled($r, 'contract'), $settled($r, 'exclude')] === [null, 100000.0, 0.0]);
$old = Calc::upgrade(['claim' => 65000.0, 'settled' => 65000.0, 'issues' => [], 'levels' => [['level' => 0, 'name' => '계약택배', 'amount' => 100000.0], ['level' => 3, 'name' => '다라물류', 'amount' => 60000.0]]]);
check('예전에 확정한 줄: 협력사 지급액은 확정한 금액, 고객사 금액이 정산 금액', $old['settled'] === 100000.0 && $amounts($old)[3] === 65000.0);
check('착불비는 1.1 로 나눠 뺌', Calc::totals(1000000, 110000) === ['supply' => 900000.0, 'vat' => 90000.0, 'total' => 990000.0]);

// 세트·배송·등급구분 (12-24 사용자): 품목은 정산등급까지만 잇고, 구분은 주문에 적힌 말로 정함
$row = fn(string $settle, int $v, array $more = []) => ['data' => ['settle' => $settle, 'metro' => $v] + $more, 'subs' => ['metro' => [$v - 10000, $v - 20000, $v - 20000]]];
$sc = $with('seq', ['가', '나', '다']);
$sc['chains']['delivery'] = $sc['chains']['install'];
$sc['items']['install'] = [$row('본체', 100000), $row('본체', 50000, ['ship' => ' 단순배송 ']), $row('사은품', 10000), $row('의자', 30000), $row('의자', 20000, ['set' => '세트'])];
$rules = fn(array $map) => fn(string $kind, string $sec, string $src) => $map["$kind|$sec|$src"] ?? null;
$word = json_encode(['in' => ['recipient', 'msg', 'memo'], 'words' => ['단순배송', '문앞배송']], JSON_UNESCAPED_UNICODE);
$dt = $rules(['word|install|ship | 단순배송' => $word, 'wordnone|install|ship' => '-']);
$go = fn(array $row, callable $t, string $section = 'install', ?array $use = null) => Calc::row($section, $row + ['address' => '서울 강서구'], null, $use ?? $sc, $t);
$top = fn(array $r) => $r['levels'][0]['amount'] ?? null;
check('구분만 다른 줄은 품목으로 하나로 이어지고, 규칙이 없으면 확인할 주문', ($r = $go(['item' => '본체'], $none))['issues'] === ['split'] && $r['base'] === '본체' && $top($r) === null);
check('고객명·배송메세지·기사메모 어디든 말이 있으면 단순배송 (띄어쓰기 무시)', array_map($top, [$go(['item' => '본체', 'recipient' => '홍길동(단순배송)'], $dt), $go(['item' => '본체', 'msg' => '문앞 배송 부탁'], $dt), $go(['item' => '본체', 'memo' => '단순배송'], $dt)]) === [50000.0, 50000.0, 50000.0]);
check('말이 없으면 정한 대로 일반 단가, 고르지 않은 칸(비고)은 보지 않음', [$top($go(['item' => '본체'], $dt)), $top($go(['item' => '본체', 'note' => '단순배송'], $dt))] === [100000.0, 100000.0]);
$old = fn(string $kind, string $sec, string $src) => $kind === 'item' ? '본체 · 단순배송' : $dt($kind, $sec, $src);
check('전에 "본체 · 단순배송"으로 이어 둔 품목도 주문마다 구분을 찾음', [$top($go(['item' => 'X-1'], $old)), $top($go(['item' => 'X-1', 'memo' => '문앞배송'], $old))] === [100000.0, 50000.0]);
$r = $go(['item' => '사은품', 'memo' => '단순배송'], $dt);
check('계약에 그 구분 단가가 없는 품목은 일반 단가로 하고 알림. 말이 없어도 묻지 않음', $top($r) === 10000.0 && in_array('lacksplit', $r['notes'], true) && !$go(['item' => '사은품'], $none)['issues']);
check('직접 고른 구분이 규칙보다 먼저, 원자료의 구분 칸이 그다음', [$top($go(['item' => '본체', 'memo' => '단순배송', 'pick' => ['ship' => '-']], $dt)), $top($go(['item' => '본체', 'ship' => '단순 배송'], $dt)), $go(['item' => '본체', 'ship' => '야간배송'], $dt)['issues']] === [100000.0, 50000.0, ['split']]);
check('세트구분도 같은 방식', [$top($go(['item' => '의자', 'set' => '세트'], $dt)), $go(['item' => '의자'], $dt)['issues']] === [20000.0, ['split']]);
$two = $sc; $two['items']['install'][] = $row('본체', 70000, ['ship' => '택배배송']);
$t2 = $rules(['word|install|ship | 단순배송' => $word, 'word|install|ship | 택배배송' => '{"in":["memo"],"words":["택배"]}', 'wordnone|install|ship' => '-']);
check('두 구분의 말이 함께 있으면 확인할 주문', [$go(['item' => '본체', 'memo' => '택배로 단순배송'], $t2, 'install', $two)['issues'], $top($go(['item' => '본체', 'memo' => '택배'], $t2, 'install', $two))] === [['split'], 70000.0]);
$sets = $sc; $sets['items']['install'][0]['data']['ship'] = '설치';
check('일반 단가가 빈칸이 아니라 "설치"로 적힌 계약', $top($go(['item' => '본체'], $dt, 'install', $sets)) === 100000.0);
$one = $sc; $one['items']['install'][] = $row('소파', 80000, ['grade' => 'A']); $one['items']['install'][] = $row('본체', 90000, ['grade' => 'B']);
check('그 품목에 구분 값이 하나뿐이면(소파는 등급 A 한 줄) 묻지 않고 그 줄', ($r = $go(['item' => '소파'], $none, 'install', $one))['issues'] === [] && $top($r) === 80000.0);
$bad = $rules(['word|install|ship | 단순배송' => $word, 'wordnone|install|ship' => '단순배송']);
check('말이 없어도 단순배송이라는 규칙은 쓰지 않고 확인할 주문으로', [$go(['item' => '본체'], $bad)['issues'], $top($go(['item' => '본체', 'memo' => '단순배송'], $bad))] === [['split'], 50000.0]);
check('두 구분에 모두 찾을 말이 있으면 말이 없을 때 그중 하나로 정해도 됨', [Calc::uselessNone('A', ['A', 'B']), Calc::uselessNone('A', ['B']), Calc::uselessNone('-', ['A']), Calc::uselessNone('A', [])] === [false, false, false, false]);
check('메모 없이 올린 정산은 일반으로 정하지 않음. 고객명에 말이 있거나 직접 고르면 정함', [$go(['item' => '본체', 'no_memo' => true], $dt)['issues'], $top($go(['item' => '본체', 'recipient' => '홍길동 단순배송', 'no_memo' => true], $dt)), $top($go(['item' => '본체', 'pick' => ['ship' => '-'], 'no_memo' => true], $dt)), $go(['item' => '사은품', 'no_memo' => true], $dt)['issues']] === [['split'], 50000.0, 100000.0, []]);
// 연결 창에는 정산등급만 (12-24 사용자). 견적에서 온 계약은 품목명 "전자피아노", 규격 "설치"·"단순배송"
$sp = $sc; $line = fn(string $settle, string $item, string $spec, int $v) => ['data' => Calc::specSplit(['settle' => $settle, 'item' => $item, 'spec' => $spec, 'metro' => $v]), 'subs' => []];
$sp['items']['install'] = [$line('일체형', '전자피아노', '설치', 40000), $line('일체형', '전자피아노', '단순배송', 20000), $line('본체/하체', '전자피아노', '설치', 30000)];
check('이름표는 정산등급만, 규격의 설치·단순배송은 배송구분으로 읽음', [array_map(fn($it) => Calc::baseLabel('install', $it['data']), $sp['items']['install']), $sp['items']['install'][1]['data']['ship']] === [['일체형', '일체형', '본체/하체'], '단순배송']);
foreach (['일체형', '일체형 · 전자피아노 · 단순배송', '일체형 · 전자피아노'] as $saved) {
    $m = fn(string $kind, string $sec, string $src) => $kind === 'item' ? $saved : $dt($kind, $sec, $src);
    check("\"$saved\"(으)로 이어 둔 품목", [$top($go(['item' => 'X-9'], $m, 'install', $sp)), $top($go(['item' => 'X-9', 'msg' => '문앞배송'], $m, 'install', $sp))] === [40000.0, 20000.0]);
}
$g = fn(array $d) => Calc::specSplit($d);
check('정산등급에 붙은 구분을 떼어 읽음', [$g(['settle' => '일체형 단순배송']) === ['settle' => '일체형', 'ship' => '단순배송', '_settle' => '일체형 단순배송'], $g(['settle' => '본체 세트 설치', 'set' => '', 'ship' => '설치'])['settle'], $g(['settle' => '일체형 설치', 'ship' => '단순배송'])['settle'], $g(['settle' => '설치'])['settle'], $g(['settle' => '전자피아노 88건반'])['settle']] === [true, '본체', '일체형 설치', '설치', '전자피아노 88건반']);
$mx = $sc; $mx['items']['install'] = [$line('일체형 설치', '일체형', '설치', 40000), $line('일체형 단순배송', '일체형', '단순배송', 20000)];
$old = fn(string $kind, string $sec, string $src) => $kind === 'item' ? '일체형 단순배송' : $dt($kind, $sec, $src);
check('"일체형 단순배송"으로 이어 둔 품목도 정산등급은 일체형, 구분은 주문마다', [($r = $go(['item' => 'X-9'], $old, 'install', $mx))['base'], $top($r), $top($go(['item' => 'X-9', 'memo' => '단순배송'], $old, 'install', $mx))] === ['일체형', 40000.0, 20000.0]);
// 네 값이 모두 맞는 줄: 정산등급 고정 + 주문의 세트·배송·등급구분
$four = $sc; $four['items']['install'] = [];
foreach (['', '세트'] as $i => $a1) foreach (['설치', '단순배송'] as $j => $b1) foreach (['A', 'B'] as $k => $c1) $four['items']['install'][] = $row('일체형', 10000 + $i * 1000 + $j * 100 + $k * 10, ['set' => $a1, 'ship' => $b1, 'grade' => $c1]);
$wd = fn(string $x) => json_encode(['in' => ['memo'], 'words' => [$x]], JSON_UNESCAPED_UNICODE);
$fr = $rules(['word|install|set | 세트' => $wd('의자포함'), 'wordnone|install|set' => '-', 'word|install|ship | 단순배송' => $wd('문앞'), 'wordnone|install|ship' => '-', 'word|install|grade | A' => $wd('A급'), 'word|install|grade | B' => $wd('B급')]);
check('세트·배송·등급구분이 모두 맞는 줄의 단가', [$top($go(['item' => '일체형', 'memo' => 'A급'], $fr, 'install', $four)), $top($go(['item' => '일체형', 'memo' => '의자포함 문앞 B급'], $fr, 'install', $four)), $go(['item' => '일체형', 'memo' => '문앞'], $fr, 'install', $four)['issues'], $top($go(['item' => '일체형', 'memo' => '문앞', 'pick' => ['grade' => 'B']], $fr, 'install', $four))] === [10000.0, 11110.0, ['split'], 10110.0]);
$tw = $sc; $tw['items']['install'] = [$line('A', '의자', '', 10000), $line('A', '책상', '', 20000)];
$ma = fn(string $kind, string $sec, string $src) => $kind === 'item' ? 'A' : null;
check('정산등급이 같고 단가가 다른 줄: 품목이 맞으면 그 줄, 정산등급만 고르면 확인', [$top($go(['item' => '책상'], $none, 'install', $tw)), $go(['item' => 'X-9'], $ma, 'install', $tw)['issues']] === [20000.0, ['twin']]);
check('"정상 배송완료"는 "배송완료"로 읽고 설치 주문에 저절로 이어짐', ($d = Calc::plainRate(['kind' => '설치', 'apply' => '정상 배송완료', 'pct' => 100]))['apply'] === '배송완료' && Calc::deliveryItem(['설치', '배송완료'], [['data' => ['kind' => '설치', 'apply' => '야간']], ['data' => $d]], null)['data'] === $d);
$pc = $sc; $pc['chains']['parcel'] = $pc['chains']['install'];
$pc['items']['parcel'] = [['data' => ['item' => '본체', 'fee' => 9000], 'subs' => []], ['data' => ['item' => '본체', 'ship' => '단순배송', 'fee' => 5000], 'subs' => []]];
$pt = $rules(['word|parcel|ship | 단순배송' => $word, 'wordnone|parcel|ship' => '-']);
check('택배비·반품비도 같은 방식', [$top($go(['item' => '본체', 'msg' => '문앞배송'], $pt, 'parcel', $pc)), $top($go(['item' => '본체'], $pt, 'return', $pc))] === [5000.0, 9000.0]);
// 택배비도 같음 (12-24 사용자)
$pg = $pc; $pg['items']['parcel'] = [];
foreach ([['소형', '', 5000], ['소형', '단순배송', 4000]] as [$st, $sh, $fee]) $pg['items']['parcel'][] = ['data' => Calc::specSplit(['settle' => $st, 'ship' => $sh, 'fee' => $fee]), 'subs' => []];
foreach ([['80', 6000], ['120', 7000]] as [$sz, $fee]) $pg['items']['parcel'][] = ['data' => ['settle' => '대형', 'size' => $sz, 'fee' => $fee], 'subs' => []];
$pm = fn(string $to) => fn(string $kind, string $sec, string $src) => $kind === 'item' ? $to : $pt($kind, $sec, $src);
check('택배비도 정산등급은 품목에, 구분은 주문에', [$top($go(['item' => 'P-1'], $pm('소형'), 'parcel', $pg)), $top($go(['item' => 'P-1', 'msg' => '문앞배송'], $pm('소형'), 'parcel', $pg)), $top($go(['item' => '소형'], $pt, 'return', $pg)), ($go(['item' => 'P-1'], $pm('소형'), 'parcel', $pg))['base']] === [5000.0, 4000.0, 5000.0, '소형']);
check('택배비 정산등급 안에서 세변합마다 단가가 다르면 세변합으로', [$top($go(['item' => 'P-2', 'size' => '120'], $pm('대형'), 'parcel', $pg)), $go(['item' => 'P-2'], $pm('대형'), 'parcel', $pg)['issues']] === [7000.0, ['twin']]);
// 롯데택배 운임타입 (12-24 사용자): 60미만 S, 80미만 A, 100미만 B, 120미만 C, 140미만 D, 160미만 E, 165미만 E-1, 165이상 F
$lt = fn($v, $who = '롯데택배') => Calc::parcelType($who, $v)['type'] ?? null;
check('롯데 크기 → 타입 경계', array_map($lt, ['1', '59.9', '60', '76', '79.9', '80', '99', '100', '119', '120', '139', '140', '159.9', '160', '164.9', '165', '300']) === ['S', 'S', 'A', 'A', 'A', 'B', 'B', 'C', 'C', 'D', 'D', 'E', 'E', 'E-1', 'E-1', 'F', 'F']);
check('글자 타입은 그대로, 없거나 0이면 확인', [$lt('b타입'), $lt('E1'), $lt('76 cm'), $lt('0'), $lt(''), $lt(null), Calc::parcelType('롯데택배', '76'), Calc::parcelType('한진택배', '76')] === ['B', 'E-1', 'A', null, null, null, ['type' => 'A', 'cm' => 76.0], null]);
check('파일에 타입과 세변합이 다 있으면 파일의 타입, 구간과 다르면 알림', [Calc::parcelType('롯데택배', 'A', 70.0), Calc::parcelType('롯데택배', 'A', 164.0), Calc::parcelType('롯데택배', null, 76.0)] === [['type' => 'A', 'cm' => 70.0], ['type' => 'A', 'cm' => 164.0, 'by' => 'E-1'], ['type' => 'A', 'cm' => 76.0]]);
check('이을 때의 열쇠: 롯데는 타입, 한진은 그대로', [Calc::source('parcel', ['carrier' => '롯데택배', 'size' => '76']), Calc::source('return', ['carrier' => '롯데택배', 'size' => '76']), Calc::source('parcel', ['carrier' => '한진택배', 'size' => '76']), Calc::source('parcel', ['carrier' => '롯데택배', 'item' => '의자'])] === ['롯데택배 | A', '반품 | 롯데택배 | A', '한진택배 | 76', '롯데택배 | 의자']);
$pl = $pc; $pl['items']['parcel'] = [['data' => ['settle' => 'A타입', 'fee' => 2000], 'subs' => []], ['data' => ['settle' => 'B', 'fee' => 3000], 'subs' => []]];
foreach ([['50', 1000], ['75', 1500], ['80', 1800], ['130', 2500]] as [$sz, $fee]) $pl['items']['parcel'][] = ['data' => ['settle' => '크기별', 'size' => $sz, 'fee' => $fee], 'subs' => []];
$lr = fn($sz) => ['item' => '아무 상품', 'carrier' => '롯데택배', 'size' => $sz];
check('계약의 정산등급이 타입 이름이면 저절로', [$top($go($lr('76'), $pt, 'parcel', $pl)), $top($go($lr('80'), $pt, 'parcel', $pl)), $go($lr('130'), $pt, 'parcel', $pl)['issues']] === [2000.0, 3000.0, ['item']]);
check('견적 기준의 "이 크기까지" 줄의 운임타입', array_map(fn($x) => Calc::typeUpTo('롯데택배', $x), [60, 80, 100, 120, 140, 160, 165, 180, null]) === ['S', 'A', 'B', 'C', 'D', 'E', 'E-1', 'F', null] && Calc::typeUpTo('한진택배', 80) === null);
// 견적 기준에서 가져온 줄: 정산등급은 타입, 세변합은 "이 크기까지" (v266)
$pq = $pc; $pq['items']['parcel'] = [];
foreach ([['S', 60, 1000], ['A', 80, 2000], ['B', 100, 3000]] as [$st, $sz, $fee]) $pq['items']['parcel'][] = ['data' => ['settle' => $st, 'size' => $sz, 'fee' => $fee], 'subs' => []];
check('견적 기준에서 가져온 줄은 크기로 저절로 매칭', [$top($go($lr('59'), $pt, 'parcel', $pq)), $top($go($lr('60'), $pt, 'parcel', $pq)), $top($go($lr('76'), $pt, 'parcel', $pq)), $top($go($lr('80'), $pt, 'return', $pq))] === [1000.0, 2000.0, 2000.0, 3000.0]);
// 운임타입 = 정산등급으로 매칭하는 고객사 (12-24 사용자). 택배사와 상관없이 파일에 적힌 글자만
$bt = $pc; $bt['items']['parcel'] = array_map(fn($d) => ['data' => $d, 'subs' => []], [['settle' => '60-S-2164', 'size' => '60', 'fee' => 2164], ['settle' => 'A 80', 'item' => 'A', 'size' => '80', 'fee' => 2300], ['settle' => 'B', 'size' => '100', 'fee' => 2700]]);
$hj = fn($sz, $by = true) => ['carrier' => '한진택배', 'size' => $sz, 'by_type' => $by];
check('운임타입으로 정산등급 매칭: 켠 고객사만, 숫자는 짐작하지 않음', [$top($go($hj('S'), $pt, 'parcel', $bt)), $top($go($hj('A'), $pt, 'parcel', $bt)), $top($go(['size' => 'B', 'by_type' => true], $pt, 'return', $bt)), $go($hj('76'), $pt, 'parcel', $bt)['issues'], $go($hj('A', false), $pt, 'parcel', $bt)['issues']] === [2164.0, 2300.0, 2700.0, ['item'], ['item']]);
check('정산등급 이름은 세변합-운임타입-계약단가', Calc::gradeNames(array_merge($bt['items']['parcel'], [['data' => ['settle' => 'C 120', 'size' => '120']], ['data' => ['settle' => '소형', 'fee' => 100]], ['data' => ['settle' => 'E-1', 'size' => 165, 'fee' => 5000]], ['data' => ['settle' => 'E-1', 'size' => 165, 'fee' => 4000, 'ship' => '단순배송']]])) === ['60-S-2164' => '60-S-2164', 'A 80' => '80-A-2300', 'B' => '100-B-2700', 'B · 100' => '100-B-2700', 'C 120' => '120-C', 'E-1' => '165-E-1', 'E-1 · 165' => '165-E-1-5000', 'E-1 · 165 · 단순배송' => '165-E-1-4000 · 단순배송']);
check('원자료 금액을 1.1로 나눔', Calc::claim(Calc::withoutVat(['amount' => 2050, 'other' => 110, 'qty' => 1])) === 1963.64);
// 택배비의 기타비용(제주·도서): 계약 택배비 표의 "기타비용" 줄과 매칭, 단계마다 그 줄의 단가 (12-24 사용자)
$fee = ['items' => ['fee' => [['data' => ['settle' => '기타비용 제주', 'fee' => 2800], 'subs' => ['fee' => [2750, 2727]]], ['data' => ['settle' => '기타비용 도서', 'fee' => 5000], 'subs' => ['fee' => [4900, 4545]]]]] + $bt['items'],
    'chains' => ['parcel' => ['structure' => 'seq', 'tiers' => ['가물류', '나택배']]]] + $bt;
$fr = fn($v, $more = [], $map = null) => $go(['size' => 'A', 'by_type' => true, 'amount' => 1864, 'other' => $v] + $more, $map ?? $pt, 'parcel', $fee);
$ex = fn($c) => array_map(fn($l) => $l['extras']['other'] ?? null, $c['levels']);
check('기타비용은 금액이 같은 계약 줄의 단계별 단가로', [$ex($fr(2727.27)), $ex($fr(4545.45)), $fr(2727.27)['extras'][0]['label'], $fr(2727.27)['extras'][0]['as_name']] === [[2800.0, 2750.0, 2727.0], [5000.0, 4900.0, 4545.0], '기타비용 제주', '기타비용']);
check('계약에 없는 기타비용은 확인할 주문', in_array('extra', $fr(1300)['issues'], true) && $ex($fr(1300)) === [null, null, null]);
check('담당자가 고른 기타비용 줄은 금액이 달라도 그 줄로', $ex($fr(1300, [], fn($k, $s, $src) => $k === 'extra' && $src === '기타비용 | 1300' ? '기타비용 제주' : null)) === [2800.0, 2750.0, 2727.0]);
$line = fn($claim, $name, $sell, ...$subs) => ['data' => ['claim' => $claim, 'settle' => $name, 'fee' => $sell], 'subs' => ['fee' => $subs]];
$with = fn(float $v, array ...$lines) => Calc::row('parcel', ['size' => 'A', 'qty' => 1, 'amount' => 2000, 'other' => $v], null, ['items' => ['fee' => $lines] + $fee['items']] + $fee, fn($k, $s, $src) => $k === 'item' ? 'A 80' : null);
check('기타비용은 부가합계로 찾고, 공급가액이 원 단위로 반올림돼 있어도 같은 행', array_map(fn($v) => $ex($with($v, $line(3000, '제주', 3500, 3300, 3100), $line(5000, '도서', 6000, 5500, 5200))), [2727.27, 2727.2727, 2727, 2730]) === array_fill(0, 3, [3500.0, 3300.0, 3100.0]) + [3 => [null, null, null]]);
check('공급가액으로 적은 행은 찾지 않음', in_array('extra', $with(2727.27, $line(2727, '제주', 3500, 3300, 3100))['issues'], true));
check('청구 금액이 같은 행이 둘이면 정산등급을 짐작하지 않음', in_array('extra', $with(2727.27, $line(3000, '제주', 3500, 3300, 3100), $line(3000, '산간', 3500, 3300, 3100))['issues'], true));
check('청구 금액을 적은 행은 단가가 같아도 그 금액으로만', in_array('extra', $with(3500, $line(3000, '제주', 3500, 3300, 3100))['issues'], true));
check('3,000 행과 3,300 행이 함께 있어도 부가합계가 같은 행만', $ex($with(2727.27, $line(3000, '제주', 3500, 3300, 3100), $line(3300, '도서', 6000, 5500, 5200))) === [3500.0, 3300.0, 3100.0] && $ex($with(3000, $line(3000, '제주', 3500, 3300, 3100), $line(3300, '도서', 6000, 5500, 5200))) === [6000.0, 5500.0, 5200.0]);
check('청구 금액만 적은 행의 이름', [Calc::feeName(['claim' => 3000, 'settle' => '제주']), Calc::feeName(['claim' => 3000])] === ['제주', '기타비용 3,000']);
check('기타비용 줄 이름', [Calc::feeName(['settle' => '기타비용 제주']), Calc::feeName(['item' => '기타 비용']), Calc::feeName(['settle' => 'A', 'item' => '박스'])] === ['기타비용 제주', '기타 비용', null]);
check('직접 고른 정산등급은 그 주문만, 계약에 없으면 확인', [$go(['size' => 'A', 'by_type' => true, 'base' => 'B'], $pt, 'parcel', $bt)['base'], $go(['size' => 'A', 'by_type' => true, 'base' => '없는 등급'], $pt, 'parcel', $bt)['issues']] === ['B', ['item']]);
check('운임타입으로 매칭하는 고객사는 품목번호 없이 타입만', [Calc::source('parcel', ['item' => '100200', 'size' => 'A', 'by_type' => true]), Calc::source('return', ['item' => '100200', 'size' => 'a', 'carrier' => '한진택배', 'by_type' => true]), Calc::source('parcel', ['item' => '100200', 'size' => 'A']), Calc::source('parcel', ['item' => '100200', 'size' => '', 'by_type' => true])] === ['A', '반품 | A', '100200 | A', '100200']);
check('품목번호마다 이어 둔 것보다 운임타입', $go(['item' => '100200', 'size' => 'A', 'by_type' => true], fn($k, $s, $src) => $src === '100200 | A' ? 'B' : null, 'parcel', $bt)['base'] === 'A 80');
check('롯데 운송장번호는 하이픈 없이, 주문번호와 050 번호는 그대로', array_map(fn($x) => Calc::waybill(...$x), [['parcel', '1234-5678-9012'], ['return', '1234 5678 9012'], ['install', '1234-5678-9012'], ['parcel', '2026-11-03-001'], ['parcel', '0505-1234-5678'], ['parcel', null]]) === ['123456789012', '123456789012', '1234-5678-9012', '2026-11-03-001', '0505-1234-5678', null]);
check('저장 모양이 달라도 같은 번호', Calc::waybillForms('1234-5678-9012') === Calc::waybillForms('123456789012') && Calc::waybillForms('AB-1') === ['AB-1']);
$bySrc = fn(array $m) => fn(string $kind, string $sec, string $src) => $kind === 'item' ? ($m[$src] ?? null) : $pt($kind, $sec, $src);
check('타입으로 이은 것 먼저, 예전에 숫자로 이은 것도 씀', [$top($go($lr('99'), $bySrc(['롯데택배 | B' => 'A타입', '롯데택배 | 99' => 'B']), 'parcel', $pl)), $top($go($lr('130'), $bySrc(['롯데택배 | 130' => 'B']), 'parcel', $pl))] === [2000.0, 3000.0]);
$sz = $bySrc(['롯데택배 | A' => '크기별', '롯데택배 | B' => '크기별', '롯데택배 | D' => '크기별']);
check('세변합마다 단가가 다르면 같은 타입, 구간 경계의 숫자는 짐작하지 않음', [$top($go($lr('70'), $sz, 'parcel', $pl)), $top($go($lr('125'), $sz, 'parcel', $pl)), $go($lr('90'), $sz, 'parcel', $pl)['issues']] === [1500.0, 2500.0, ['twin']]);

// 추가비 (12-24 사용자): 계단배송비·사다리차·통행료·내림서비스. 계약 항목과 매칭하거나 단계별 금액을 정함
$xc = $sc; $xc['chains']['extra'] = $xc['chains']['install']; $xl = count($xc['chains']['install']['tiers']);
$xi = fn(string $kind, $price, $sub) => ['data' => ['kind' => $kind, 'price' => $price], 'subs' => ['price' => array_fill(0, $xl, $sub)]];
$xc['items']['extra'] = [$xi('통행료', '실비청구', '실비'), $xi('사다리차', 90000, 80000)];
$xr = fn(array $d, array $m = []) => $go($d + ['item' => '본체', 'amount' => 100000], $rules($m + ['wordnone|install|ship' => '-']), 'install', $xc);
$ex = fn(array $r) => array_map(fn($l) => $l['extras'] ?? null, $r['levels']);
$plain = $top($xr([]));
check('원자료 권역비가 계약에 없으면 미분류로 두고 확인', [($r = $xr(['region_fee' => 7000]))['issues'], $r['extras'][0]['as'], $r['extras'][0]['as_name'], $r['extras'][0]['src'], $top($r)] === [['extra'], 'region_fee', null, '권역비 | 7000', null]);
check('통행료 실비와 매칭하면 통행료로 모든 단계에', [($r = $xr(['region_fee' => 7000], ['extra|install|권역비 | 7000' => '통행료']))['issues'], $r['extras'][0]['as_name'], $top($r) - $plain, end($r['levels'])['extras']] === [[], '통행료', 7000.0, ['toll' => 7000.0]]);
check('금액이 다른 계약 항목을 고르면 계약 금액으로', [($r = $xr(['ladder' => 70000], ['extra|install|사다리차 | 70000' => '사다리차']))['issues'], $top($r) - $plain, end($r['levels'])['extras']['ladder']] === [[], 90000.0, 80000.0]);
$lv = array_map(fn($l) => $l['level'], $xr([])['levels']);
$fx = ['region_fee' => ['as' => 'toll', 'levels' => array_combine($lv, array_map(fn($i) => $i ? 15000 : 20000, array_keys($lv))), 'by' => '시험', 'at' => '2026-12-24 13:00']];
check('직접 정한 금액이 매칭보다 먼저', [($r = $xr(['region_fee' => 7000, 'fix' => $fx], ['extra|install|권역비 | 7000' => '통행료']))['issues'], $top($r) - $plain, end($r['levels'])['extras'], $r['extras'][0]['by']] === [[], 20000.0, ['toll' => 15000.0], '시험']);
unset($fx['region_fee']['levels'][end($lv)]);
check('금액을 정하지 않은 단계가 남으면 확인', $xr(['region_fee' => 7000, 'fix' => $fx])['issues'] === ['extra']);
check('추가비 없음', [($r = $xr(['region_fee' => 7000, 'fix' => ['region_fee' => ['as' => 'region_fee', 'none' => true, 'levels' => [0, 0, 0, 0, 0]]]]))['issues'], $top($r)] === [[], $plain]);
// 추가비도 정산등급마다 (12-24 사용자)
$xc['items']['extra'][] = ['data' => ['kind' => '계단배송비', 'settle' => '본체', 'price' => 30000], 'subs' => ['price' => array_fill(0, $xl, 25000)]];
$xc['items']['extra'][] = ['data' => ['kind' => '계단배송비', 'settle' => '사은품', 'price' => 10000], 'subs' => ['price' => array_fill(0, $xl, 8000)]];
$xr = fn(array $d, array $m = []) => $go($d + ['item' => '본체', 'amount' => 100000], $rules($m + ['wordnone|install|ship' => '-']), 'install', $xc);
check('품목과 정산등급이 같은 추가비 줄로 저절로', [($r = $xr(['lift' => 25000]))['extras'][0]['label'], $top($r) - $plain] === ['계단배송비 · 본체', 30000.0]);
check('원자료 금액이 달라도 그 정산등급의 계약 금액', [($r = $xr(['lift' => 27000]))['issues'], $top($r) - $plain] === [[], 30000.0]);
check('다른 품목의 정산등급 줄은 저절로 쓰지 않음. 직접 고르면 씀', [($r = $xr(['lift' => 8000]))['extras'][0]['label'], $xr(['lift' => 8000], ['extra|install|양중비 | 8000' => '계단배송비 · 사은품'])['extras'][0]['label']] === ['계단배송비 · 본체', '계단배송비 · 사은품']);
$xd = $xc; $xd['items']['install'] = [['data' => ['item' => '침대', 'metro' => 100000], 'subs' => ['metro' => [90000, 80000, 80000]]], ['data' => ['item' => '소파', 'metro' => 200000], 'subs' => ['metro' => [190000, 180000, 180000]]]];
$xd['items']['extra'] = [$xi('통행료', '실비청구', '실비'), ['data' => ['kind' => '계단배송비', 'settle' => '소파', 'price' => 30000], 'subs' => ['price' => array_fill(0, $xl, 25000)]]];
check('정산등급을 적지 않은 품목(품목명이 정산등급)도 다른 품목의 줄을 금액만 같다고 쓰지 않음', [($r = $go(['item' => '침대', 'amount' => 80000, 'lift' => 25000], $rules(['wordnone|install|ship' => '-']), 'install', $xd))['issues'], $r['extras'][0]['label'], $go(['item' => '소파', 'amount' => 180000, 'lift' => 25000], $rules(['wordnone|install|ship' => '-']), 'install', $xd)['extras'][0]['label']] === [['extra'], null, '계단배송비 · 소파']);
check('정산등급을 비운 줄은 지금처럼', [($r = $xr(['toll' => 3000, 'ladder' => 80000]))['issues'], $top($r) - $plain] === [[], 93000.0]);
$xb = $xc; $xb['items']['install'][] = ['data' => ['metro' => 1000], 'subs' => []];
check('품목명도 정산등급도 없는 설치비 줄이 있어도 정산등급을 비운 추가비 줄은 그대로', $go(['item' => '본체', 'amount' => 100000, 'toll' => 3000], $rules(['wordnone|install|ship' => '-']), 'install', $xb)['issues'] === []);
check('추가비 항목 이름에서 품목명은 뺌', [Calc::short('extra', ['kind' => '통행료', 'item' => '전자피아노', 'floor' => '영종도']), Calc::short('extra', ['item' => '전자피아노']), Calc::label('extra', ['kind' => '통행료', 'item' => '전자피아노', 'floor' => '영종도'])] === ['통행료 · 영종도', '전자피아노', '통행료 · 전자피아노 · 영종도']);
check('양중비는 계단배송비', $xr(['lift' => 5000])['extras'][0]['as_name'] === '계단배송비');
// 본체·하체로 나뉜 한 주문의 추가비는 한 번 (12-24 사용자 "하나의 주문건으로 봐야해")
$ox = fn(array $l) => Calc::onceExtras(array_map(fn($r, $i) => ['order' => $r[0], 'no' => $i + 1, 'data' => $r[1]], $l, array_keys($l)));
check('한 주문의 두 줄에 같은 금액이면 첫 줄에만', $ox([['A', ['toll' => 7000]], ['A', ['toll' => 7000]]]) === [1 => ['once' => ['toll' => 1]]]);
check('다른 주문의 같은 금액은 각각', $ox([['A', ['toll' => 7000]], ['B', ['toll' => 7000]]]) === []);
check('한 줄에만 적힌 금액과 종류가 다른 금액은 그대로', $ox([['A', ['toll' => 7000]], ['A', []], ['A', ['ladder' => 80000]]]) === []);
check('한 주문에 금액이 다르면 두 줄 모두 확인', array_map(fn($x) => array_keys($x), $ox([['A', ['toll' => 7000]], ['A', ['toll' => 5000]]])) === [['many'], ['many']]);
check('어느 주문인지 모르는 줄은 묶지 않음', $ox([[null, ['toll' => 7000]], [null, ['toll' => 7000]]]) === []);
check('직접 정한 줄이 있으면 그 줄이 그 주문의 추가비', $ox([['A', ['toll' => 7000]], ['A', ['toll' => 7000, 'fix' => ['toll' => ['as' => 'toll']]]]]) === [0 => ['once' => ['toll' => 2]]]);
check('한 번만 넣는 줄은 0원, 금액이 다른 줄은 확인', [($r = $xr(['toll' => 3000, 'once' => ['toll' => 1]]))['issues'], $top($r) - $plain, $xr(['toll' => 3000, 'many' => ['toll' => '순번 1 3,000']])['issues']] === [[], 0.0, ['extra']]);
// 한진택배의 청구율 (12-26 사용자): 운임료 − 기타비용 = 택배 단가, 발지신용 = 신용 100%, 착불 = 0%
$hc = $fee; $hc['items']['parcel'] = [['data' => ['settle' => 'A', 'size' => 80, 'fee' => 2300], 'subs' => ['fee' => [2200, 2091]]]];
$pays = fn(?string $pay, string $from = '한진택배', array $more = []) => Calc::row('parcel', array_filter(['size' => 'A', 'by_type' => true, 'qty' => 1, 'amount' => 2300, 'other' => 2727.27, 'pay' => $pay]) + $more, $from, $hc, $pt);
$sum = fn(array $r) => [$r['claim'], array_column($r['levels'], 'amount'), array_column($r['levels'], 'rate'), $r['issues'], $r['notes']];
check('신용 100%: 단가와 기타비용이 한 번씩만', $sum($pays('발지신용')) === [5027.27, array_column($pays(null)['levels'], 'amount'), [1.0, 1.0, 1.0], [], []] && $pays('발지신용')['levels'][0]['amount'] === 5100.0 && $pays('발지신용')['levels'][2]['amount'] === 4818.0 && $pays('발지 신용')['pay']['label'] === '신용');
check('착불 0%: 모든 단계와 기타비용이 0원, 단가 오차도 없음', $sum($r = $pays('착불')) === [0.0, [0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [], []] && $r['extras'] === [] && $r['pay'] === ['raw' => '착불', 'label' => '착불', 'rate' => 0.0, 'file' => 5027.27] && Calc::settle($r, null)['settled'] === 0.0);
check('착불은 계약에 없는 타입이나 기타비용이어도 확인할 것이 없음', $pays('착불', '한진택배', ['x' => 1])['issues'] === [] && Calc::row('parcel', ['size' => 'Z', 'by_type' => true, 'amount' => 100, 'other' => 77, 'pay' => '착불'], '한진택배', $fee, $pt)['issues'] === []);
check('정하지 않은 값은 100%로 두고 알림', $sum($pays('CX')) === [5027.27, array_column($pays(null)['levels'], 'amount'), [null, null, null], [], ['payterm']] && $pays('CX')['pay']['label'] === null);
check('한진 코드 CD·CT는 모두 신용 100%', array_map(fn($x) => [$pays($x)['pay']['label'], $pays($x)['pay']['rate'], $pays($x)['notes']], ['CD', 'CT', 'ct']) === array_fill(0, 3, ['신용', 1.0, []]));
check('다른 택배사는 지불조건이 있어도 그대로', array_diff_key($pays('착불', '경동택배'), ['claim_unit' => 1]) === array_diff_key($pays(null, '경동택배'), ['claim_unit' => 1]) && !isset($pays('착불', '경동택배')['pay']));
check('롯데택배도 신용과 1은 100%, 착불 0%, 정하지 않은 값은 100%로 두고 알림', $pays('신용', '롯데택배')['pay']['rate'] === 1.0 && array_column($pays('착불', '롯데택배')['levels'], 'amount') === [0.0, 0.0, 0.0] && $pays('1', '롯데택배')['pay']['rate'] === 1.0 && $pays('1', '롯데택배')['notes'] === [] && $pays('2', '롯데택배')['notes'] === ['payterm'] && array_column($pays('1', '롯데택배')['levels'], 'amount') === array_column($pays(null, '롯데택배')['levels'], 'amount'));
check('파일을 준 곳을 모르면 주문의 청구 협력사로', $pays('착불', '', ['worker' => '한진택배'])['pay']['rate'] === 0.0);
check('착불이어도 직접 적은 금액은 그대로', Calc::settle($pays('착불'), 'manual', ['manual' => [0 => 1000, 1 => 900, 2 => 800]])['settled'] === 1000.0);


// 12-27: 계약 단가 0원, 상차지가 다른 운송 단가
$free = $c;
$free['items']['install'] = [['data' => ['settle' => '피아노', 'item' => '피아노', 'metro' => 0], 'subs' => ['metro' => [0, 0, 0]]]];
$r = Calc::row('install', ['item' => '피아노', 'address' => '서울 중구', 'amount' => 1000], '다라물류', $free, $none);
check('계약 단가 0원은 표시하고, 금액을 직접 적거나 빼면 표시도 없앰', in_array('zero', $r['notes'], true) && $r['free'] === ['계약택배', '가나로지스', '다라물류'] && !in_array('zero', Calc::settle($r, 'manual', ['manual' => [0 => 1, 1 => 1, 3 => 1]])['notes'], true) && !in_array('zero', Calc::settle($r, 'exclude')['notes'], true));
check('0원이 아니면 표시 없음', !in_array('zero', $run($p)['notes'], true));
$lane = fn(int $won, array $x = []) => ['data' => $x + ['dest' => '부산센터', 'ton' => '5톤', 'price' => $won], 'subs' => ['price' => [$won - 10000, null, $won - 20000]]];
$lanes = fn(array $list) => ['items' => ['transport' => $list] + $c['items']] + $c;
$ride = fn(array $use, array $row = [], ?callable $t = null) => Calc::row('transport', $row + ['from' => '용인', 'to' => '부산센터', 'ton' => '5톤', 'amount' => 1], '다라물류', $use, $t ?? $none);
$saved = fn(string $k) => $k === 'item' ? '부산센터 · 5톤' : null;
$same = $lanes([$lane(400000), $lane(300000)]);
check('하차지·톤수가 같고 단가가 다른 두 줄: 이어 두어도 첫 줄로 정하지 않음', $ride($same)['issues'] === ['item'] && $ride($same, [], $saved)['issues'] === ['twin'] && $settled($ride($same, [], $saved)) === null);
check('단가까지 같은 두 줄은 이어 둔 대로', $top($ride($lanes([$lane(400000), $lane(400000)]), [], $saved)) === 400000.0);
$from = $lanes([$lane(400000, ['from' => '이천센터']), $lane(300000, ['from' => '용인']), $lane(250000)]);
check('상차지를 적은 줄은 그 상차지에만, 비운 줄은 나머지 상차지에', [$top($ride($from)), $top($ride($from, ['from' => '이천 센터'])), $top($ride($from, ['from' => '평택']))] === [300000.0, 400000.0, 250000.0]);
check('상차지를 적기 전에 이어 둔 것도 상차지로 다시 찾음', $top($ride($from, ['to' => '부산 신항'], $saved)) === 300000.0 && $ride($from)['base'] === '상차 용인 · 부산센터 · 5톤');
$via = $lanes([$lane(500000, ['via' => '대전']), $lane(400000)]);
check('경유지를 적은 줄은 그 경유지일 때만', [$top($ride($via)), $top($ride($via, ['via' => '대전']))] === [400000.0, 500000.0]);
$only = $lanes([$lane(400000, ['from' => '이천센터'])]);
check('다른 상차지 단가만 있으면 쓰지 않음', $ride($only)['issues'] === ['item']);

// 설치팀 단계는 수수료율을 뺀 실지급액 (12-31 사용자)
$fc = fn(?array $rates, array $crew = [2]) => ['id' => 9, 'contract_name' => '계약택배', 'chains' => ['install' => ['structure' => 'seq', 'tiers' => ['가나로지스', '설치팀'], 'crew' => $crew, 'crew_rates' => $rates], 'extra' => ['structure' => 'seq', 'tiers' => ['가나로지스', '설치팀']]], 'items' => [
    'install' => [['data' => ['settle' => '피아노', 'item' => '피아노', 'metro' => 100000], 'subs' => ['metro' => [90000, 50000]]]],
    'extra' => [['data' => ['kind' => '사다리차', 'price' => 60000], 'subs' => ['price' => [60000, 60000]]]]]];
$fr = fn(?array $rates, ?string $how = null, array $data = [], array $crew = [2]) => Calc::settle(Calc::row('install', ['item' => '피아노', 'qty' => 2, 'amount' => 200000, 'order_type' => '설치', 'status' => '배송완료', 'address' => '경기 광주시', 'ladder' => 60000], null, $fc($rates, $crew), fn() => null), $how, $data);
$r = $fr(['metro' => 13, 'local' => 10]);
check('설치팀은 설치금액에서 수수료를 빼고 추가비는 그대로', array_column($r['levels'], 'amount') === [260000.0, 240000.0, 147000.0] && $r['levels'][2]['base'] === 100000.0 && $r['levels'][2]['fee'] === 13000.0 && $r['settled'] === 260000.0 && !isset($r['levels'][1]['fee']));
$r = $fr(['metro' => null, 'local' => 10]);
check('요율이 비었으면 0%로 보지 않고 확인할 것으로', $r['issues'] === ['crewrate'] && $r['settled'] === null && $r['levels'][2]['amount'] === null && $r['levels'][2]['base'] === 100000.0 && $fr(null, 'contract')['settled'] === null);
$r = $fr(['metro' => 0]);
check('0으로 적으면 수수료 없이 그대로', $r['levels'][2]['amount'] === 160000.0 && $r['issues'] === []);
$r = $fr(['metro' => 13], 'manual', ['manual' => [1, 2, 3]]);
check('직접 적은 금액에서는 다시 빼지 않음', array_column($r['levels'], 'amount') === [1.0, 2.0, 3.0] && !isset($r['levels'][2]['fee']) && !isset($r['levels'][2]['base']));
check('설치팀 단계가 없으면 전과 같음', $fr(null, null, [], [])['levels'][2]['amount'] === 160000.0);

// 일별 파레트 보관료 (2027-01-02 사용자): 날마다 재고 ÷ 적재량(올림)을 더함
$days = [['2026-11-01', 0, 100, 0, 100], ['2026-11-02', 100, 0, 1, 99], ['2026-11-03', 99, 0, 99, 0]];
$st = fn(array $item, array $row) => Calc::row('storage', $row + ['center' => '가상센터'], null, ['id' => 1, 'contract_name' => '계약물류', 'chains' => ['storage' => ['structure' => 'seq', 'tiers' => ['일차물류']]], 'items' => ['storage' => [['data' => ['basis' => 'PLT', 'price' => 140] + $item, 'subs' => ['price' => [130]]]]]], $none);
$day = ['method' => '일별 파레트', 'area' => 0.5];
$r = $st($day, ['item' => '가', 'stock' => 0.0, 'per_plt' => 50, 'daily' => $days, 'no_amount' => 1.0]);
check('일별 파레트: 2 + 2 + 0 = 4파레트 × 하루 단가, 반영평수는 쓰지 않음', $r['pallet']['plt'] === 4.0 && array_column($r['levels'], 'amount') == [560, 520] && !$r['issues']);
check('일별 파레트: 청구 배수', array_column($st($day, ['item' => '가', 'stock' => 0.0, 'per_plt' => 50, 'daily' => $days, 'factor' => 2.0, 'no_amount' => 1.0])['levels'], 'amount') == [1120, 1040]);
check('일별 파레트: 일자별 재고가 없으면 월말 재고로 대신하지 않고 확인', $st($day, ['item' => '가', 'stock' => 100.0, 'per_plt' => 50, 'no_amount' => 1.0])['issues'] === ['daily']);
check('일별 파레트: 적재량이 없으면 확인', $st($day, ['item' => '가', 'stock' => 100.0, 'daily' => $days, 'no_amount' => 1.0])['issues'] === ['qty']);
check('월말재고 계약은 일자별 파일이어도 월말 재고로', array_column($st([], ['item' => '가', 'stock' => 99.0, 'per_plt' => 50, 'daily' => $days, 'no_amount' => 1.0])['levels'], 'amount') == [280, 260]);
// 정산방식을 정하지 않은 일별 단가 (2027-01-02): 월말재고로 계산하되 알리고, 일별로 계산하면 얼마인지 함께. 평수는 묻지 않음
$sm = fn(array $item, array $row) => Calc::row('storage', $row + ['center' => '가상센터'], null, ['id' => 1, 'contract_name' => '계약물류', 'chains' => ['storage' => ['structure' => 'seq', 'tiers' => ['일차물류']]], 'items' => ['storage' => [['data' => $item + ['basis' => 'PLT', 'price' => 140], 'subs' => ['price' => [130]]]]]], $none);
$r0 = ['item' => '가', 'stock' => 99.0, 'per_plt' => 50, 'daily' => $days, 'no_amount' => 1.0];
$r = $sm(['basis' => '파레트당', 'apply' => '일별 기준'], $r0);
check('정산방식을 안 고른 일별 단가: 금액은 그대로, 알림과 일별 금액', [array_column($r['levels'], 'amount'), $r['notes'], $r['as_daily'], $r['areas'], $r['issues']] == [[280, 260], ['method'], ['plt' => 4.0, 'amount' => 560.0], false, []]);
check('사용기준에 파레트가 없어도 평수를 묻지 않음', $sm(['basis' => '', 'apply' => '일별 기준'], $r0)['issues'] === [] && $sm(['basis' => '', 'apply' => '일별 기준'], $r0)['qty'] === 2.0);
check('계약에서 고르면 알리지 않음', [$sm(['method' => '월말재고', 'apply' => '일별 기준'], $r0)['notes'], $sm(['method' => '일별 파레트', 'apply' => '일별 기준'], $r0)['notes'], $sm(['method' => '일별 파레트', 'area' => 0.5], $r0)['areas']] == [[], [], false]);
$r = $sm(['basis' => '평당'], ['area' => 0.5] + $r0);
check('평 단위 계약: 평수는 필요, 일자별 재고가 있으면 알리되 일별 금액은 짐작하지 않음', [$r['areas'], $r['notes'], $r['as_daily'], $r['qty']] == [true, ['method'], ['plt' => null, 'amount' => null], 1.0]);
check('월말 재고만 있는 평 단위 계약은 전과 같음', $sm(['basis' => '평당'], ['item' => '가', 'stock' => 99.0, 'per_plt' => 50, 'area' => 0.5, 'no_amount' => 1.0])['notes'] === []);
$un = ['method' => ''] + ['basis' => '파레트당', 'apply' => '일별 기준', 'price' => 140]; $un2 = ['apply' => '일별기준', 'price' => 280] + $un;
$pick2 = fn(string $m, string $to) => Calc::match('storage', $r0, array_map(fn($d) => ['data' => ['method' => $m] + $d], [$un, $un2]), $to)['data']['price'] ?? null;
check('정산방식을 나중에 골라도 이어 둔 항목 그대로', [$pick2('일별 파레트', Calc::label('storage', $un)), $pick2('일별 파레트', Calc::label('storage', $un2)), $pick2('월말재고', Calc::label('storage', $un2))] === [140, 280, 280]);
// 하불 구조를 정한 추가 정산의 손익: 우리 회사 단계가 매출, 그 아래 첫 다른 업체가 매입
$sides = fn(array $n, array $o) => array_values(\App\Modules\Profit\ProfitController::sides($n, array_flip($o)));
check('하불 구조의 매출·매입 단계', [$sides(['가', '나', '다'], []), $sides(['가', '나', '다'], ['나']), $sides(['나', '라', '다'], ['나', '라']), $sides(['가', '나'], ['나'])] === [[0, 1], [1, 2], [0, 2], [1, null]]);

// 2단 적재 불가처럼 단가가 이미 두 배인 계약 줄에는 파일의 2배를 또 곱하지 않음 (2027-01-02)
$two = ['id' => 1, 'contract_name' => '계약물류', 'chains' => ['storage' => ['structure' => 'seq', 'tiers' => ['일차물류']]], 'items' => ['storage' => [
    ['data' => ['method' => '일별 파레트', 'basis' => 'PLT', 'price' => 140], 'subs' => ['price' => [130]]],
    ['data' => ['method' => '일별 파레트', 'basis' => 'PLT', 'apply' => '2단 적재 불가', 'price' => 280], 'subs' => ['price' => [130]]]]]];
$row2 = ['item' => '나', 'center' => '가상센터', 'stock' => 0.0, 'per_plt' => 50, 'daily' => $days, 'no_amount' => 1.0];
$won2 = fn(array $more, ?string $to = null) => array_column(($to === null ? Calc::row('storage', $row2 + $more, null, $two, $none) : Calc::row('storage', $row2 + $more, null, $two, fn() => $to))['levels'], 'amount');
check('파일이 두 배로 청구한 품목은 280원 줄, 배수는 한 번만', $won2(['factor' => 2.0, 'file_factor' => 2.0, 'plt_fee' => 140.0]) == [1120, 520]);
check('파일이 한 배로 청구한 품목은 140원 줄', $won2(['plt_fee' => 140.0]) == [560, 520]);
$lab = array_map(fn($i) => Calc::label('storage', $two['items']['storage'][$i]['data']), [0, 1]);
check('직접 이은 줄: 280원이면 배수를 빼고, 140원이면 배수를 곱함 (파일 단가가 없어도)', [$won2(['factor' => 2.0], $lab[1]), $won2(['factor' => 2.0], $lab[0])] == [[1120, 520], [1120, 1040]]);
check('배수 4, 단가 두 배면 2배만', Calc::dailyTimes(['factor' => 4.0, 'plt_fee' => 140.0], ['price' => 280], []) === 2.0 && Calc::dailyTimes(['factor' => 2.0, 'plt_fee' => 140.0], ['price' => 150], []) === 2.0);

// 입출고비: 주문수량 → 파레트 수, 밀크런 작업비 따로 (2027-01-02 사용자)
$mv = ['id' => 1, 'contract_name' => '계약물류', 'chains' => ['handling' => ['structure' => 'seq', 'tiers' => ['일차물류']]], 'items' => ['handling' => [
    ['data' => ['load' => '입출고비', 'basis' => 'PLT', 'per' => '파레트', 'price' => 300], 'subs' => ['price' => [280]]],
    ['data' => ['load' => '작업비', 'basis' => '단포장', 'per' => '파레트', 'work' => '밀크런', 'price' => 100], 'subs' => ['price' => [90]]]]]];
$mr = fn(array $more, ?array $c = null) => Calc::row('handling', $more + ['item' => '상자', 'qty' => 101.0, 'per_plt' => 50, 'no_amount' => 1.0], null, $c ?? $mv, $none);
$ma = fn(array $r) => array_column($r['levels'], 'amount');
check('입고: 101개 ÷ 50 = 3파레트', $ma($r = $mr(['kind' => '입고'])) == [900, 840] && $r['qty'] == 3 && !$r['issues'] && !$r['notes']);
check('밀크런 출고: 입출고비 + 작업비', $ma($r = $mr(['kind' => '출고', 'type' => '가상-밀크런'])) == [1200, 1110] && array_sum([$r['levels'][0]['parts']['price'], $r['levels'][0]['parts']['work']]) == 1200);
check('다른 내역에는 작업비 없음', $ma($mr(['type' => '마트'])) == [900, 840]);
check('오출고는 0원', $ma($mr(['type' => '밀크런', 'note' => '오출고 회송건'])) == [0, 0]);
check('적재량을 모르면 확인, 파일의 PLT 수량이 있으면 그 수량', $mr(['per_plt' => null])['issues'] === ['qty'] && $ma($mr(['per_plt' => null, 'plt' => 4.0])) == [1200, 1120]);
check('파일의 PLT 수량이 다르면 알림', $mr(['plt' => 2.0])['notes'] === ['pltgap']);
$no = $mv; unset($no['items']['handling'][1]);
check('작업비 줄이 없는 밀크런은 알림', $mr(['type' => '밀크런'], $no)['notes'] === ['nowork']);
$blank = $mv; $blank['items']['handling'][1]['subs'] = [];
check('협력사 작업비 단가가 비면 확인', $mr(['type' => '밀크런'], $blank)['issues'] === ['price'] && $ma($mr(['type' => '밀크런'], $blank)) == [1200, null]);
$box = $mv; unset($box['items']['handling'][1]['data']['per']);
check('작업비를 수량으로 청구', $ma($mr(['type' => '밀크런'], $box)) == [900 + 10100, 840 + 9090]);
$old = $mv; unset($old['items']['handling'][0]['data']['per'], $old['items']['handling'][1]);
check('청구단위를 비우면 전처럼 수량 × 단가, 저절로 잇지 않음', $mr(['kind' => '입고'], $old)['issues'] === ['item'] && $ma($mr(['size' => 'PLT'], $old)) == [30300, 28280]);
check('청구단위를 비운 계약은 오출고라고 적혀 있어도 그대로, 직접 누르면 0원', [$ma($mr(['size' => 'PLT', 'note' => '오출고'], $old)), $ma($mr(['size' => 'PLT', 'free' => ['by' => '가']], $old))] == [[30300, 28280], [0, 0]]);
$od = $mv; $od['items']['handling'][0]['data']['per'] = '주문 건'; $od['items']['handling'][1]['data']['per'] = '주문 건';
check('주문 건: 첫 줄에 1건, 이어진 줄은 0원', [$ma($r = $mr([], $od)), $r['qty'], $r['qty_unit'], $ma($mr(['order_done' => true], $od)), $r['issues']] == [[300, 280], 1, '주문 건', [0, 0], []]);
check('주문 건 작업비도 주문에 한 번', [$ma($mr(['type' => '밀크런', 'order_done' => true], $od)), $ma($mr(['type' => '밀크런', 'order_done' => true, 'work_done' => true], $od))] == [[100, 90], [0, 0]]);
check('취소·보류는 모든 단계 0원, 단가나 적재량을 몰라도 막지 않음', [$ma($r = $mr(['type' => '밀크런', 'status' => '취소/보류'])), $r['settled'] ?? null, $r['held'], $r['free_move'], $r['issues'], $r['notes'], $ma($q = $mr(['status' => '보류', 'item' => '없는 품목', 'per_plt' => null], $old)), $q['issues'], $ma($mr(['status' => '취소'], $od)), $ma($mr(['status' => '취소', 'extra' => 500.0]))] == [[0, 0], null, true, true, [], ['held'], [0, 0], [], [0, 0], [0, 0]]);
check('빈 상태·배송완료·다른 상태는 그대로, 청구하기로 한 취소 줄도 그대로', array_map(fn($x) => $ma($mr($x)), [[], ['status' => ''], ['status' => '배송완료'], ['status' => '배송중'], ['status' => '취소요청'], ['status' => '취소', 'held_ok' => ['by' => '가']]]) == array_fill(0, 6, [900, 840]));
check('취소·보류로 보는 말', array_map(fn($t) => Calc::held(['status' => $t]), ['취소/보류', '취소', ' 보 류 ', '주문취소', '배송보류', '취소완료', '배송완료', '보류해제', '취소/배송완료', null]) === [true, true, true, true, true, true, false, false, false, false]);
$mo = fn(array $ds) => array_map(fn($x) => [preg_replace('/^.*\|/', '', $x[0]), $x[1]], array_values(App\Modules\Settlement\SettlementController::moveOrders(array_map(fn($d, $i) => ['id' => $i + 1, 'section' => 'handling', 'customer_name' => '가', 'data' => $d + ['sheet' => 'S']], $ds, array_keys($ds)))));
check('주문번호와 오더번호: 둘 다 있으면 주문번호, 오더번호만 있으면 그것, 이어지는 번호는 같은 주문', array_column($mo([['order_no' => 'N1', 'order_no2' => 'O1'], ['order_no' => 'N2', 'order_no2' => 'O2'], ['order_no2' => 'O1'], ['order_no2' => 'O9'], ['order_no2' => 'O9'], ['order_no' => 'N1', 'order_no2' => 'O7']]), 0) == ['n1', 'n2', 'n1', 'o9', 'o9', 'n1']);
check('한 주문 묶기: 주문번호 → 이어진 줄 → 줄마다', $mo([['order_no' => 'T1'], ['order_no' => 'T1', 'cont' => '1'], ['order_no' => 'T2'], ['order_no' => 'T1'], ['recipient' => '나'], ['cont' => '1'], []]) == [['t1', true], ['t1', true], ['t2', true], ['t1', true], ['#5', true], ['#5', true], ['#7', false]]);
$hp = [\App\Modules\Settlement\SettlementController::class, 'handlingPallet'];
$sv = fn($center, $per, $code = 'C1') => ['center_name' => $center, 'item_code' => $code, 'item_name' => '상자', 'per_plt' => $per, 'area' => null];
check('보관 적재량 쓰기: 이름으로, 센터가 다르면 같은 값일 때만', [$hp(['item' => '상자', 'center' => '납품처'], [$sv('가', 50), $sv('나', 50)])['per_plt'] ?? 0, $hp(['item' => '상자', 'center' => '납품처'], [$sv('가', 50), $sv('나', 60)])['per_plt'] ?? 0,
    $hp(['item' => '상자', 'center' => '나'], [$sv('가', 50), $sv('나', 60)])['per_plt'] ?? 0, $hp(['item' => '상자', 'item_code' => 'C2'], [$sv('가', 50)])['per_plt'] ?? 0] == [50, 0, 60, 0]);

$ci = fn(string $sec, array $ds, bool $price = true) => array_values(Calc::choiceInfo($sec, array_map(fn($d) => ['data' => $d], $ds), $price));
check('고르기 목록의 단가와 비고', [$ci('storage', [['apply' => '일별기준', 'price' => 280, 'note' => '2단 적재 불가']]), $ci('storage', [['price' => 140], ['price' => 280]]), $ci('handling', [['per' => '파레트', 'price' => 3000]]), $ci('handling', [['price' => 12.5]]), $ci('transport', [['price' => '실비']]),
    $ci('delivery', [['pct' => 50]]), $ci('install', [['metro' => 30000, 'local' => 40000], ['metro' => 35000]]), $ci('parcel', [['fee' => 2164, 'work' => 300]]), $ci('extra', [['price' => 5000]]), $ci('storage', [['price' => null]])]
    == [['280원', '2단 적재 불가'], ['140원 / 280원', ''], ['3,000원/파레트', ''], ['12.5원', ''], ['실비', ''], ['50%', ''], ['수도권 30,000원 / 35,000원 · 지방권 40,000원', ''], ['2,464원', ''], ['5,000원', ''], ['', '']]);
check('단가 권한이 없으면 단가와 금액을 적은 비고를 뺌, 이름에 있는 비고는 되풀이 안 함', [$ci('storage', [['price' => 280, 'note' => '2단 적재 불가']], false), $ci('storage', [['price' => 280, 'note' => '협의 300원']], false), $ci('storage', [['apply' => '일별 기준 2단 적재 불가', 'price' => 280, 'note' => '2단적재불가']])]
    == [['', '2단 적재 불가'], ['', ''], ['280원', '']]);

echo $fail ? "실패 $fail\n" : "모두 통과\n";
exit($fail ? 1 : 0);
