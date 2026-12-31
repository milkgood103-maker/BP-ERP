<?php
// php tests/FixedTest.php
require __DIR__ . '/../app/src/Modules/Settlement/FixedMath.php';

use App\Modules\Settlement\FixedMath;

$fail = 0;
foreach (json_decode(file_get_contents(__DIR__ . '/fixed-cases.json'), true) as $c) {
    $got = FixedMath::total($c['lines']);
    $ok = $got === ['supply' => $c['supply'], 'vat' => $c['vat']];
    echo ($ok ? 'PASS ' : 'FAIL ') . $c['name'] . ($ok ? '' : ' → ' . json_encode($got)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}
exit($fail ? 1 : 0);
