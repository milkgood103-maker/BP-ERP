<?php
// 계약 업체마다 정산서를 보낼지 (가상 자료): php tests/ContractDocSendTest.php
declare(strict_types=1);
require __DIR__ . '/../app/bootstrap.php';

use App\Modules\Contract\DocSend;

$fail = 0;
function check(string $name, bool $ok): void
{
    global $fail;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . "\n";
    $fail += $ok ? 0 : 1;
}
$p = DocSend::parties('가상물류', [
    ['section' => 'parcel', 'tier1_name' => '가상일차', 'tier2_name' => '가상이차', 'tier5_name' => '가상오차'],
    ['section' => 'storage', 'tier1_name' => '가상이차', 'tier2_name' => '가상 물류', 'tier3_name' => null],
]);
check('항목마다 구조가 달라도 업체는 한 번씩', array_column($p, 'name') === ['가상물류', '가상이차', '가상일차', '가상오차']);
check('맡은 단계를 모두 적음', array_column($p, 'roles') === [['계약사', '2차'], ['1차', '2차'], ['1차'], ['5차']]);
$c = fn(int $id, int $prev, array $parties, string $customer = '가상생수') => ['id' => $id, 'prev' => $prev, 'customer' => $customer, 'parties' => $parties];
check('적어 둔 것이 없으면 모두 발송', DocSend::decide([$c(1, 0, ['가', '나'])], []) === []);
check('체크를 끈 업체만 막음', DocSend::decide([$c(1, 0, ['가', '나'])], [1 => ['나' => true]]) === ['가상생수' => ['나' => true]]);
check('계약이 둘이면 하나라도 발송이면 보냄', DocSend::decide([$c(1, 0, ['가']), $c(2, 0, ['가'])], [1 => ['가' => true]]) === []);
check('둘 다 끄면 막음', DocSend::decide([$c(1, 0, ['가']), $c(2, 0, ['가'])], [1 => ['가' => true], 2 => ['가' => true]]) === ['가상생수' => ['가' => true]]);
check('그 업체가 없는 다른 계약은 상관없음', DocSend::decide([$c(1, 0, ['가']), $c(2, 0, ['나'])], [1 => ['가' => true]]) === ['가상생수' => ['가' => true]]);
check('새 계약으로 바뀐 달은 새 계약의 체크', DocSend::decide([$c(1, 0, ['가', '나']), $c(2, 1, ['가'])], [2 => ['가' => true]]) === ['가상생수' => ['가' => true]]);
check('다른 고객사 계약은 막지 않음', !isset(DocSend::decide([$c(1, 0, ['가']), $c(2, 0, ['가'], '가상과자')], [1 => ['가' => true]])['가상과자']));
$l = DocSend::listed('가상물류', [['tier1_name' => '가상일차', 'tier2_name' => '가상 물류']], ['가상물류' => true, '가상일차' => true]);
check('계약사는 늘 발송이고 잠김, 협력사는 끌 수 있음', array_column($l, 'send') === [true, false] && array_column($l, 'locked') === [true, false]);
exit($fail ? 1 : 0);
