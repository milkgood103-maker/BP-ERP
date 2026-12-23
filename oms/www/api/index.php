<?php
declare(strict_types=1);

// 서버: oms/api → oms/app. 개발 PC(저장소 그대로): oms/www/api → oms/app
$appDir = null;
foreach ([__DIR__ . '/../app', __DIR__ . '/../../app'] as $d) {
    if (is_file($d . '/bootstrap.php')) {
        $appDir = $d;
        break;
    }
}
if ($appDir === null) {
    http_response_code(500);
    header('Content-Type: application/json; charset=utf-8');
    exit(json_encode(['error' => 'app 폴더를 찾을 수 없습니다.'], JSON_UNESCAPED_UNICODE));
}
require $appDir . '/bootstrap.php';

use App\Core\HttpException;
use App\Core\Request;
use App\Core\Response;
use App\Core\Router;

$router = new Router();
foreach (['Base', 'Item', 'Inbound', 'Stock'] as $module) {
    require APP_ROOT . "/src/Modules/$module/routes.php";
}

try {
    $router->dispatch(new Request());
} catch (HttpException $e) {
    Response::json(['error' => $e->getMessage(), 'fields' => $e->fields], $e->getCode());
} catch (\Throwable $e) {
    error_log('[bp-oms] ' . $e);
    Response::json(['error' => config('debug') ? $e->getMessage() : '서버 오류가 발생했습니다. 잠시 후 다시 시도하세요.'], 500);
}
