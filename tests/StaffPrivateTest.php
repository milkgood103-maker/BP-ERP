<?php
// 실행: php tests/StaffPrivateTest.php  (번호·주소는 모두 지어낸 값, 키는 임시 폴더에 만듦)
declare(strict_types=1);
date_default_timezone_set('Asia/Seoul');
define('APP_ROOT', sys_get_temp_dir() . '/bp-private-' . getmypid());
mkdir(APP_ROOT . '/config', 0700, true);
file_put_contents(APP_ROOT . '/config/private_key.php', "<?php return '" . base64_encode(str_repeat('k', 32)) . "';");
foreach (['Core/HttpException', 'Modules/Payroll/StaffPrivate'] as $f) {
    require dirname(__DIR__) . "/app/src/$f.php";
}

use App\Core\HttpException;
use App\Modules\Payroll\StaffPrivate;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got === $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}
$bad = function (callable $f): bool {
    try {
        $f();
        return false;
    } catch (HttpException $e) {
        return true;
    }
};

$c = StaffPrivate::seal('9001011234567', 'rrn:1');
check('암호문에 평문이 없음', str_contains($c, '9001011234567') || str_contains((string)base64_decode(substr($c, 3)), '900101'), false);
check('같은 값도 암호문이 매번 다름', $c === StaffPrivate::seal('9001011234567', 'rrn:1'), false);
check('다시 풀림', StaffPrivate::open($c, 'rrn:1'), '9001011234567');
check('다른 직원 줄로 옮기면 안 풀림', $bad(fn() => StaffPrivate::open($c, 'rrn:2')), true);
check('바뀐 암호문은 안 풀림', $bad(fn() => StaffPrivate::open(substr($c, 0, -6) . 'AAAA==', 'rrn:1')), true);
check('하이픈을 빼고 받음', StaffPrivate::clean(['rrn' => '900101-1234567']), ['rrn' => '9001011234567']);
check('외국인등록번호', StaffPrivate::clean(['rrn' => '900101-5234567']), ['rrn' => '9001015234567']);
check('빈 번호는 그대로 둠, 빈 주소는 지움', StaffPrivate::clean(['rrn' => '', 'address' => ' ']), ['address' => null]);
check('지우기', StaffPrivate::clean(['rrn' => '', 'rrn_delete' => 1]), ['rrn' => null]);
foreach (['900101-123456', '901301-1234567', '900101-9234567', '990101-3234567', '900101-*******'] as $x) {
    check("틀린 번호 $x", $bad(fn() => StaffPrivate::clean(['rrn' => $x])), true);
}
// 급여 계좌 (12-28)
check('계좌', StaffPrivate::clean(['bank' => '국민은행', 'account' => '123-456-789012', 'holder' => ' 김  가상 ']), ['bank' => '국민은행', 'holder' => '김 가상', 'account' => '123-456-789012']);
check('번호를 비우면 번호는 그대로', StaffPrivate::clean(['bank' => '신협', 'account' => '', 'holder' => '']), ['bank' => '신협', 'holder' => null]);
check('계좌 지우기', StaffPrivate::clean(['account_delete' => 1, 'bank' => '신협', 'account' => '12345678']), ['holder' => null, 'account' => null, 'bank' => null]);
check('뒤 4자리만', StaffPrivate::tail('123-456-78-9012'), '****9012');
foreach ([['없는은행', '123-456-789012'], ['', '123-456-789012'], ['국민은행', '123-45'], ['국민은행', '12345678901234567'], ['국민은행', '1234가5678'], ['국민은행', '****9012']] as [$b, $a]) {
    check("틀린 계좌 $b $a", $bad(fn() => StaffPrivate::clean(['bank' => $b, 'account' => $a])), true);
}
unlink(APP_ROOT . '/config/private_key.php');
rmdir(APP_ROOT . '/config');
rmdir(APP_ROOT);
echo $fail ? "$fail 개 실패\n" : "모두 통과\n";
exit($fail ? 1 : 0);
