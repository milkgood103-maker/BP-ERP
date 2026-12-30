<?php
// 실행: php tests/InoutTest.php  (고객사 이름은 모두 지어낸 값)
declare(strict_types=1);
require dirname(__DIR__) . '/app/src/Modules/Inout/Title.php';
require dirname(__DIR__) . '/app/src/Modules/Inout/InoutController.php';
require dirname(__DIR__) . '/app/src/Modules/Inout/SyncController.php';

use App\Modules\Inout\InoutController;
use App\Modules\Inout\SyncController;
use App\Modules\Inout\Title;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got === $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}
/** 읽은 값에서 빈 칸을 뺀 것 */
$t = fn(string $s, array $known = [], ?string $c = null) => array_filter(Title::parse($s, $known, $c), fn($v) => $v !== null);
check('파레트', $t('/ 가나상사 / A4용지 / 4plt'), ['customer_name' => '가나상사', 'item' => 'A4용지', 'pallets' => 4]);
check('톤수', $t('/ 가나상사/A4 용지 / 11톤 '), ['customer_name' => '가나상사', 'item' => 'A4 용지', 'unit' => 'truck', 'spec' => '11톤']);
check('톤수와 파레트', $t('/ 다라물산 / 2.5톤 (3PLT)'), ['customer_name' => '다라물산', 'unit' => 'truck', 'spec' => '2.5톤', 'pallets' => 3]);
check('컨테이너 피트', $t('/ 다라물산 / 40피트 컨 / 전자피아노'), ['customer_name' => '다라물산', 'item' => '전자피아노', 'unit' => 'container', 'spec' => '40ft']);
check('20피트컨', $t('/ 다라물산 / 20피트컨'), ['customer_name' => '다라물산', 'unit' => 'container', 'spec' => '20ft']);
check('하이큐브', $t('/ 다라물산 / 40FT HC'), ['customer_name' => '다라물산', 'unit' => 'container', 'spec' => '40ft HC']);
check('피트를 안 적은 컨테이너, 수작업', $t('/ 다라물산 / 컨 / 수작업'), ['customer_name' => '다라물산', 'unit' => 'container', 'handling' => 'hand']);
check('컨과 파레트', $t('/마바뮤직/컨 /16PLT'), ['customer_name' => '마바뮤직', 'unit' => 'container', 'pallets' => 16]);
check('파레트 하차', $t('/ 마바뮤직 / 40피트 (팔레트)하차'), ['customer_name' => '마바뮤직', 'unit' => 'container', 'spec' => '40ft', 'handling' => 'lift']);
check('제목의 시간', $t('오후2시 [사아퍼니처] 소파12조 입고(파렛트)'), ['time' => '14:00', 'kind' => 'in', 'customer_name' => '사아퍼니처', 'item' => '소파12조', 'handling' => 'lift']);
check('이전착', $t('오후3시이전착/ 가나상사 / A4용지 / 11톤')['time'], '15:00');
check('낮 12시 반', $t('오후 12시 반 [가나상사] 입고')['time'], '12:30');
check('오전 12시', $t('오전 12시 [가나상사] 입고')['time'], '00:00');
check('박스', $t('오후 1시 자차(SN-0928,700BOX)/컨'), ['time' => '13:00', 'customer_name' => '자차', 'item' => 'SN-0928', 'unit' => 'container', 'boxes' => 700]);
check('다마스', $t('/ 다라물산 / 다마스(25박스)'), ['customer_name' => '다라물산', 'unit' => 'truck', 'spec' => '다마스', 'boxes' => 25]);
check('밑줄로 나눔', $t('자차_탁상등(1톤 2PLT)'), ['customer_name' => '자차', 'item' => '탁상등', 'unit' => 'truck', 'spec' => '1톤', 'pallets' => 2]);
check('발주번호는 고객사가 아님', $t('OD26-269-01 아벤/알몬트'), ['item' => 'OD26-269-01 아벤 · 알몬트']);
check('캘린더의 기본 고객사', $t('OD26-154-01 소파', [], '카타가구'), ['customer_name' => '카타가구', 'item' => 'OD26-154-01 소파']);
check('모르는 이름 하나는 고객사로 짐작하지 않음', $t('40FT 루루'), ['item' => '루루', 'unit' => 'container', 'spec' => '40ft']);
check('이미 쓰는 고객사', $t('파하인터내셔날 11T_9PLT', ['파하인터내셔날']), ['customer_name' => '파하인터내셔날', 'unit' => 'truck', 'spec' => '11톤', 'pallets' => 9]);
check('이름 뒤에 붙은 말', $t('오전11시 / 다라물산 2.5톤 수작업 하차', ['다라물산']), ['time' => '11:00', 'customer_name' => '다라물산', 'unit' => 'truck', 'spec' => '2.5톤', 'handling' => 'hand']);
check('다른 이름의 앞부분은 아님', $t('가나상사물류 입고', ['가나상사']), ['kind' => 'in', 'item' => '가나상사물류']);
check('출고', $t('[가나상사] 출고 5톤')['kind'], 'out');
check('컨으로 시작하는 말', $t('/ 가나상사 / 컨버터 / 3plt'), ['customer_name' => '가나상사', 'item' => '컨버터', 'pallets' => 3]);

$r = ['bill_method' => 'pallet', 'unit_price' => '3500.0', 'unit_qty' => 2, 'pallets' => 16, 'boxes' => null];
check('파레트당', InoutController::amount($r), 56000);
check('대당', InoutController::amount(['bill_method' => 'unit', 'unit_price' => '150000.0'] + $r), 300000);
check('박스 수가 없으면 금액 없음', InoutController::amount(['bill_method' => 'box'] + $r), null);
check('박스당 소수 단가', InoutController::amount(['bill_method' => 'box', 'unit_price' => '50.5', 'boxes' => 701] + $r), 35401);
check('건당', InoutController::amount(['bill_method' => 'flat'] + $r), 3500);
check('월 계약에 포함', InoutController::amount(['bill_method' => 'month', 'unit_price' => null] + $r), 0);
check('방식 미정', InoutController::amount(['bill_method' => null] + $r), null);

$g = ['item' => 'OD26-154-01 소파', 'unit' => 'container', 'spec' => '40ft', 'unit_qty' => '2', 'pallets' => '16', 'boxes' => null, 'handling' => 'hand', 'status' => 'plan', 'unit_price' => '3500.0', 'memo' => '내부 메모'];
check('구글로 보내는 제목', SyncController::title($g), 'OD26-154-01 소파 / 40ft 컨테이너 2대 / 16파레트 / 수작업');
check('취소는 제목 앞에', SyncController::title(['status' => 'cancel', 'unit' => 'truck', 'spec' => '5톤', 'unit_qty' => 1, 'pallets' => null, 'handling' => null] + $g), '[취소] OD26-154-01 소파 / 5톤');
check('품목을 안 적은 입고', SyncController::title(['item' => null, 'unit' => 'truck', 'spec' => null, 'unit_qty' => 1, 'pallets' => null, 'handling' => null] + $g), '입고 / 차량');
exit($fail ? 1 : 0);
