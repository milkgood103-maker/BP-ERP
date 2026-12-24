<?php
// 실행: php tests/RouteMapTest.php  (배차 창 지도: 길 좌표 줄이기)
declare(strict_types=1);
foreach (['Core/Region.php', 'Core/Auth.php', 'Core/Db.php', 'Core/HttpException.php', 'Core/Input.php', 'Core/Request.php', 'Modules/Transport/RouteController.php'] as $f) {
    if (is_file($p = dirname(__DIR__) . '/app/src/' . $f)) {
        require_once $p;
    }
}

use App\Modules\Transport\RouteController;

$fail = 0;
$check = function (string $name, bool $ok) use (&$fail) {
    $fail += $ok ? 0 : 1;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . PHP_EOL;
};
$path = [];
for ($i = 0; $i < 1001; $i++) {
    $path[] = [127.0 + $i / 1000, 37.0 + $i / 2000]; // 네이버 길찾기 path = [경도, 위도]
}
$t = RouteController::thin($path, 300);
$check('300점 안쪽', count($t) <= 301);
$check('첫 점은 [위도, 경도]', $t[0] === [37.0, 127.0]);
$check('마지막 점 남김', end($t) === [37.5, 128.0]);
$check('짧은 길은 그대로', count(RouteController::thin([[127, 37], [127.1, 37.1]], 300)) === 2);
$check('이상한 값은 뺌', RouteController::thin([[127, 37], 'x', [null, 1]], 300) === [[37.0, 127.0]]);
$check('빈 길', RouteController::thin([], 300) === []);
exit($fail ? 1 : 0);
