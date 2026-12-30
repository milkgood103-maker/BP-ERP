<?php
// 실행: php tests/CrewTest.php  (금액·이름은 시험용 값)
declare(strict_types=1);
require dirname(__DIR__) . '/app/src/Modules/Crew/Calc.php';

use App\Modules\Crew\Calc;

$cases = json_decode((string)file_get_contents(__DIR__ . '/crew-cases.json'), true);
$fail = 0;
foreach ($cases as $c) {
    $got = Calc::run($c['in']);
    $ok = $got === $c['out'];
    echo ($ok ? 'PASS ' : 'FAIL ') . $c['name'] . ($ok ? '' : ' → ' . json_encode($got)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}
$ok = array_map([Calc::class, 'bare'], ['02.가나다', '3) 가 나다', '(주)가나다', '365물류']) === ['가나다', '가나다', '가나다', '365물류'];
echo ($ok ? 'PASS ' : 'FAIL ') . "이름에서 번호 빼기\n";
$due = [Calc::due('2026-12', 1, 10), Calc::due('2027-01', 1, 31), Calc::due('2027-01', 1, 30), Calc::due('2026-11', 0, 31), Calc::due('2026-12', 1, null)];
$okDue = $due === ['2027-01-10', '2027-02-28', '2027-02-28', '2026-11-30', null];
echo ($okDue ? 'PASS ' : 'FAIL ') . "지급일 조건" . ($okDue ? '' : json_encode($due)) . PHP_EOL;
exit($fail || !$ok || !$okDue ? 1 : 0);
