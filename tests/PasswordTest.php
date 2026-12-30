<?php
// 실행: php tests/PasswordTest.php  (번호는 모두 지어낸 값)
declare(strict_types=1);
require dirname(__DIR__) . '/app/src/Core/Auth.php';
require dirname(__DIR__) . '/app/src/Core/Password.php';

use App\Core\Password;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got === $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}

foreach (['010-1234-5678' => '01012345678', '010 1234 5678' => '01012345678', '+82 10-1234-5678' => '01012345678', '011-234-5678' => '0112345678',
    '02-1234-5678' => null, '010-123-456' => null, 'hong1234' => null, '01012345678a' => null, '' => null] as $in => $want) {
    check("휴대폰번호 '$in'", Password::mobile((string)$in), $want);
}
foreach (['worker', 'outsource'] as $role) {
    check("$role 0000 됨", Password::error('0000', $role), null);
    check("$role 세 자리 거절", Password::error('123', $role) !== null, true);
}
foreach (['manager', 'senior', 'lead', 'ceo'] as $role) {
    check("$role 섞은 8자 됨", Password::error('abcd123!', $role), null);
}
foreach (['12345678', 'abcd1234', 'abcdefg!', '1234567!', 'ab12!', '비밀번호1234!'] as $pw) {
    check("매니저 '$pw' 거절", Password::error($pw, 'manager') !== null, true);
}
check('협력사는 예전처럼 8자', [Password::error('abcdefgh', 'carrier'), Password::error('1234', 'carrier') !== null], [null, true]);
echo $fail ? "$fail 건 실패\n" : "모두 통과\n";
exit($fail ? 1 : 0);
