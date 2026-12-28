<?php
declare(strict_types=1);

define('APP_ROOT', __DIR__);

$configFile = APP_ROOT . '/config/config.php';
if (!is_file($configFile)) {
    http_response_code(500);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['error' => 'app/config/config.php 가 없습니다. config.sample.php 를 복사해 설정하세요.'], JSON_UNESCAPED_UNICODE);
    exit;
}
$GLOBALS['APP_CONFIG'] = require $configFile;
// 시험(tests/ApiTest.php)은 개발용 DB를 건드리지 않게 다른 DB를 씀
if (PHP_SAPI !== 'apache2handler' && ($testDb = getenv('OMS_TEST_DB'))) {
    $GLOBALS['APP_CONFIG']['db']['name'] = $testDb;
}
date_default_timezone_set($GLOBALS['APP_CONFIG']['timezone'] ?? 'Asia/Seoul');

spl_autoload_register(function (string $class): void {
    if (strncmp($class, 'App\\', 4) !== 0) {
        return;
    }
    $file = APP_ROOT . '/src/' . str_replace('\\', '/', substr($class, 4)) . '.php';
    if (is_file($file)) {
        require $file;
    }
});

function config(string $key, $default = null)
{
    $value = $GLOBALS['APP_CONFIG'];
    foreach (explode('.', $key) as $part) {
        if (!is_array($value) || !array_key_exists($part, $value)) {
            return $default;
        }
        $value = $value[$part];
    }
    return $value;
}
