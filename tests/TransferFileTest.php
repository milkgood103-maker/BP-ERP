<?php
// 실행: php tests/TransferFileTest.php   기업은행 급여이체 파일 (지어낸 자료)
declare(strict_types=1);
require __DIR__ . '/../app/src/Modules/Payroll/TransferFile.php';
require __DIR__ . '/../app/src/Modules/Payroll/StaffPrivate.php';
use App\Modules\Payroll\StaffPrivate;
use App\Modules\Payroll\TransferFile;

$fail = 0;
$ok = function (string $n, $got, $want) use (&$fail) {
    $pass = $got === $want;
    $fail += $pass ? 0 : 1;
    echo $pass ? 'PASS ' : 'FAIL ', $n, $pass ? '' : ' → ' . var_export($got, true), "\n";
};
$names = array_keys(TransferFile::CODES);
$banks = StaffPrivate::BANKS;
sort($names);
sort($banks);
$ok('은행 목록과 코드 목록이 같음', $names, $banks);
$ok('코드가 겹치지 않음', count(array_unique(TransferFile::CODES)), count(TransferFile::CODES));
$u = fn(string $s) => mb_convert_encoding($s, 'UTF-16LE', 'UTF-8');
$f = TransferFile::make([['bank' => '국민은행', 'account' => '012-34-5678', 'amount' => 2345678, 'holder' => '가상인']], false);
$ok('엑셀 97-2003 파일', [substr($f, 0, 8), strlen($f) % 512], ["\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1", 0]);
$ok('머리글·은행 이름·앞자리 0·예금주', array_map(fn($s) => str_contains($f, $u($s)), ['입금은행', '입금계좌번호', '이체금액', '받는사람', '국민은행', '012345678', '가상인', '012-34']), [true, true, true, true, true, true, true, false]);
$ok('금액은 숫자', str_contains($f, pack('e', 2345678)), true);
$ok('은행 코드로', str_contains(TransferFile::make([['bank' => '국민은행', 'account' => '1', 'amount' => 1, 'holder' => 'a']], true), $u('004')), true);
$b = TransferFile::bulk([['bank' => '국민은행', 'account' => '012-34-5678', 'amount' => 2345678, 'mine' => '가상팀', 'yours' => '보낸곳']], false);
$ok('대량이체: 양식의 여섯 칸과 값', array_map(fn($s) => str_contains($b, $u($s)), ['Sheet1', ...TransferFile::BULK_HEAD, '국민은행', '012345678', '가상팀', '보낸곳', '받는사람']), [...array_fill(0, 11, true), false]);
echo $fail ? "$fail 실패\n" : "모두 통과\n";
exit($fail ? 1 : 0);
