<?php
// 실행: php tests/SettleSheetTest.php  (이름·주소·금액은 모두 지어낸 값)
declare(strict_types=1);

require dirname(__DIR__) . '/app/bootstrap.php';

use App\Modules\Settlement\Calc;
use App\Modules\Settlement\SheetSource;

$fail = 0;
function check(string $name, bool $ok): void
{
    global $fail;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . PHP_EOL;
    $fail += $ok ? 0 : 1;
}

/* 시트 읽기 */
$line = fn(array $x = []) => array_replace(['2026-11-03', '롯데택배', '1234-5678-9012', '', '가게A', '홍길동', '경기 용인시 처인구 백암면 1', '상자 A', '1', '₩3,000', '선불택배'], $x);
$rows = SheetSource::read([
    $line(),
    $line([2 => '123456789013 ', 3 => '010-1234-5678로 연락', 8 => '4', 9 => '비용 확인필요 ']),
    $line([1 => '롯데택배-반품', 2 => '택배반품']),
    $line([1 => '롯데택배-반품', 2 => '택배반품']),
    $line([0 => '2026-10-31']),
    $line([0 => '2026-13-01']),
    $line([2 => '', 7 => '']),
    'x',
], '2026-11-01');
$v = array_values($rows);
check('읽은 줄 수: 기간 밖·잘못된 날짜·빈 줄은 뺌', count($rows) === 4);
check('운송장번호는 숫자만', $v[0]['data']['order_no'] === '123456789012' && $v[1]['data']['order_no'] === '123456789013');
check('청구단가 숫자와 글자', $v[0]['data']['ask'] == 3000 && $v[1]['data']['ask_text'] === '비용 확인필요' && !isset($v[1]['data']['ask']));
check('주소는 앞 세 낱말', $v[0]['data']['address'] === '경기 용인시 처인구');
check('비고의 전화번호는 가림, 수량은 비고로', !str_contains($v[1]['data']['note'], '1234') && str_contains($v[1]['data']['note'], '수량 4') && !isset($v[1]['data']['qty']));
check('반품은 반품비, 번호 대신 적은 말은 비고로', $v[2]['section'] === 'return' && !isset($v[2]['data']['order_no']) && $v[2]['data']['note'] === '택배반품' && $v[2]['data']['carrier'] === '롯데택배');
check('똑같은 두 줄도 열쇠가 다름', count(array_unique(array_keys($rows))) === 4);
$a = SheetSource::read([$line([0 => '2026-10-31']), $line()], '2026-10-01');
$b = SheetSource::read([$line()], '2026-11-01');
check('지난달부터 받아도, 이번 달부터 받아도 열쇠가 같음', array_keys($a)[1] === array_keys($b)[0]);

/* 정산등급 추천. 세변합 60·80 의 고객사 단가가 같은 계약 */
$it = fn(string $shop, int $size, int $fee, int $cost) => ['data' => ['settle' => $shop, 'item' => $shop, 'size' => (string)$size, 'fee' => $fee], 'subs' => ['fee' => [$fee - 100, $fee - 200, $cost]]];
$items = SheetSource::uniqueGrades([$it('기타', 60, 3000, 1500), $it('기타', 80, 3000, 1700), $it('기타', 100, 4000, 2500), $it('가게B', 60, 2800, 1500), $it('가게B', 100, 3500, 2500)]);
check('세변합마다 다른 정산등급', array_map(fn($x) => $x['data']['settle'], $items) === ['기타 60', '기타 80', '기타 100', '가게B 60', '가게B 100']);
check('이미 세변합이 붙은 정산등급은 그대로', SheetSource::uniqueGrades([['data' => ['settle' => '기타 60', 'size' => 60]]])[0]['data']['settle'] === '기타 60');
$s = fn(array ...$r) => SheetSource::suggest($r, $items);
check('계약에 있는 고객사는 그 등급 (밑줄은 무시)', $s(['shop' => '가게_B', 'ask' => 3500])['target'] === '가게B 100');
check('계약에 없는 고객사는 기타', $s(['shop' => '가게C', 'ask' => 4000])['target'] === '기타 100');
check('단가가 같은 두 크기는 추천하지 않음', $s(['shop' => '가게C', 'ask' => 3000])['target'] === null);
check('롯데 금액으로 좁힘', $s(['shop' => '가게C', 'ask' => 3000, 'amount' => 1700])['target'] === '기타 80');
check('운임타입으로 좁힘', $s(['shop' => '가게C', 'ask' => 3000, 'amount' => 1, 'size' => Calc::typeUpTo('롯데택배', 60)])['target'] === '기타 60');
check('가까운 단가로 억지로 맞추지 않음', $s(['shop' => '가게B', 'ask' => 3400])['target'] === null);
check('리퍼실은 계약에 등급이 없으면 추천하지 않음', $s(['shop' => '가게B', 'ask' => 3500, 'note' => '리퍼실 출고'])['target'] === null);
check('단가가 글자뿐이면 추천하지 않음', $s(['shop' => '가게B', 'ask_text' => '확인필요'])['target'] === null);
check('택배비와 반품비가 같은 매칭을 씀', Calc::source('parcel', ['shop' => '가게B', 'item' => '상자']) === Calc::source('return', ['shop' => '가게B', 'item' => '상자', 'size' => 'A']));

/* 확인할 것 */
$c = fn(array $d, string $sec = 'parcel') => (function () use ($d, $sec, $items) {
    $calc = ['issues' => [], 'notes' => [], 'base' => '가게B 100'];
    SheetSource::check($d, $sec, $calc, $items);
    return [$calc['issues'], $calc['notes']];
})();
check('맞는 줄', $c(['shop' => '가게B', 'order_no' => '1', 'ask' => 3500]) === [[], []]);
check('시트 단가 다름은 참고', $c(['shop' => '가게B', 'order_no' => '1', 'ask' => 3600]) === [[], ['ask']]);
check('운송장번호가 없으면 확인', $c(['shop' => '가게B', 'ask' => 3500]) === [['noship'], []]);
check('반품은 번호가 없어도 됨', $c(['shop' => '가게B', 'ask' => 3500], 'return') === [[], []]);
check('취소는 확인', $c(['shop' => '가게B', 'order_no' => '1', 'ask' => 3500, 'note' => '반품취소'], 'return') === [['noship'], []]);
check('시트가 아닌 자료는 그대로', $c(['item' => '상자']) === [[], []]);

echo $fail ? "실패 $fail" . PHP_EOL : '모두 통과' . PHP_EOL;
exit($fail ? 1 : 0);
