<?php
// 로컬 개발용: php -S localhost:8080 -t www tools/dev-router.php
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if (strpos($path, '/api/') === 0) {
    require __DIR__ . '/../www/api/index.php';
    return true;
}
return false;
