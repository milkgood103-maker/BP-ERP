<?php
// CLI: php oms/tools/migrate.php            → 테이블 생성/갱신
//      php oms/tools/migrate.php admin 아이디 비밀번호 이름   → 첫 센터장 계정
declare(strict_types=1);
require __DIR__ . '/../app/bootstrap.php';

use App\Core\Migrator;

$ran = Migrator::run();
echo $ran ? '실행: ' . implode(', ', $ran) . PHP_EOL : "변경 없음\n";
if (($argv[1] ?? '') === 'admin') {
    Migrator::createAdmin($argv[2], $argv[3], $argv[4] ?? '센터장');
    echo "센터장 계정 생성: {$argv[2]}\n";
}
