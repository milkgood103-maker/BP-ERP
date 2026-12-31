<?php
// 실행: php tests/CrewTest.php  (금액·이름은 시험용 값)
declare(strict_types=1);
require dirname(__DIR__) . '/app/src/Modules/Crew/Calc.php';
require dirname(__DIR__) . '/app/src/Modules/Payroll/CrewPay.php';
require dirname(__DIR__) . '/app/src/Modules/Supply/Photos.php';
require dirname(__DIR__) . '/app/src/Modules/Crew/Photos.php';
require dirname(__DIR__) . '/app/src/Modules/Crew/Fees.php';
require_once dirname(__DIR__) . '/app/src/Modules/Settlement/Calc.php';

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
// 급여 관리로 넘길 때 3.3%를 다시 빼지 않고 실지급이 그대로인지 (12-30)
$okPay = true;
foreach ([[4674000, 2765000], [3506001, 0], [15, 3], [0, 100]] as [$supply, $cod]) {
    $r = Calc::run(['prepaid' => $supply, 'cod' => $cod, 'tax' => 'income']);
    $m = \App\Modules\Payroll\CrewPay::money($r + ['cod' => $cod]);
    $okPay = $okPay && $m['gross'] === $supply && $m['tax'] + $m['local'] === -$r['income'] && $m['gross'] - $m['off'] === $r['pay'] && $m['net'] === $r['pay'];
}
echo ($okPay ? 'PASS ' : 'FAIL ') . "급여로 넘긴 금액이 실지급과 같음\n";
// 설치팀 파일: 받는 형식과 이름 (12-30)
$ole = "\xD0\xCF\x11\xE0";
$bad = fn($n, $h) => \App\Modules\Crew\Photos::problem($n, $h) !== null;
$okDoc = !$bad('계약서.PDF', "%PDF-1.7") && !$bad('표.xlsx', "PK\x03\x04") && !$bad('암호.xlsx', $ole) && !$bad('문서.hwp', $ole) && !$bad('옛표.xls', '<html>') && !$bad('a.txt', '글')
    && $bad('a.exe', 'MZ') && $bad('a.pdf', 'MZ') && $bad('a.txt', "<?php echo 1;") && $bad('a.xlsx', '<html>') && $bad('a.pdf.html', '<html>') && $bad('이름없음', '%PDF')
    && \App\Modules\Crew\Photos::docName("C:\\폴더\\../사업자\u{202E}등록증?.pdf") === '사업자등록증.pdf' && mb_strlen(\App\Modules\Crew\Photos::docName(str_repeat('가', 300) . '.pdf')) === 154;
echo ($okDoc ? 'PASS ' : 'FAIL ') . "설치팀 파일 형식과 이름\n";
// 수수료 = 설치금액 × 수수료율 (12-31 사용자). crew.test.mjs 와 같은 값
$okFee = array_map(fn($x) => Calc::fee(...$x), [[1000000, 13], [333333, 12.5], [150, 1], [-150, 1], [1234567, 0], [99999, 13.333]]) === [130000, 41667, 2, -2, 0, 13333];
$okFee = $okFee && \App\Modules\Crew\Fees::isCrew('설치팀', []) && \App\Modules\Crew\Fees::isCrew('(주)가나 다', ['가나다']) && !\App\Modules\Crew\Fees::isCrew('가나로지스', ['가나다']);
echo ($okFee ? 'PASS ' : 'FAIL ') . "수수료율로 수수료 계산, 설치팀 단계 이름\n";
exit(!$okFee || !$okDoc || $fail || !$ok || !$okDue || !$okPay ? 1 : 0);
