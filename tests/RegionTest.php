<?php
// 실행: php tests/RegionTest.php
declare(strict_types=1);
require dirname(__DIR__) . '/app/src/Core/Region.php';

use App\Core\Region;

$cases = [
    ['서울시 강서구', ['서울', '강서구', null]],
    ['서울특별시 강서구 마곡동 760', ['서울', '강서구', '마곡동']],
    ['경기 용인시 처인구 백암면', ['경기', '용인시 처인구', '백암면']],
    ['경기도 용인시 처인구 백암면 백암리 123', ['경기', '용인시 처인구', '백암면']],
    ['경기 이천시 마장면 서이천로 123', ['경기', '이천시', '마장면']],
    ['경기 평택시 포승읍 평택항로 1', ['경기', '평택시', '포승읍']],
    ['부산광역시 사상구 학장로 100', ['부산', '사상구', null]],
    ['세종특별자치시 조치원읍', ['세종', null, '조치원읍']],
    ['충청남도 천안시 서북구 직산읍', ['충남', '천안시 서북구', '직산읍']],
    ['서울 중구 을지로2가', ['서울', '중구', '을지로2가']],
];
$fail = 0;
foreach ($cases as [$in, $want]) {
    $got = Region::parse($in);
    $ok = $got === $want;
    $fail += $ok ? 0 : 1;
    echo ($ok ? 'PASS ' : 'FAIL ') . $in . ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE) . PHP_EOL;
}
exit($fail ? 1 : 0);
