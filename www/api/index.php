<?php
declare(strict_types=1);

// 카페24 폴더 구조: ~/www (웹 공개) 와 같은 위치에 ~/app (비공개)
$appDir = is_dir(__DIR__ . '/../../app') ? __DIR__ . '/../../app' : __DIR__ . '/../app';
require $appDir . '/bootstrap.php';

use App\Core\HttpException;
use App\Core\Request;
use App\Core\Response;
use App\Core\Router;

$router = new Router();
// 모듈별 라우트. 새 모듈(견적·근태·비품·지출·손익)은 여기에 한 줄씩 추가
foreach (['Core', 'Transport'] as $module) {
    require APP_ROOT . "/src/Modules/$module/routes.php";
}

try {
    $router->dispatch(new Request());
} catch (HttpException $e) {
    Response::json(['error' => $e->getMessage(), 'fields' => $e->fields], $e->getCode());
} catch (\Throwable $e) {
    error_log('[bp-erp] ' . $e);
    Response::json(['error' => config('debug') ? $e->getMessage() : '서버 오류가 발생했습니다. 잠시 후 다시 시도하세요.'], 500);
}
