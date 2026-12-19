<?php
declare(strict_types=1);

// 카페24 폴더 구조: 웹 ~/www/erp, 비공개 ~/erp_app (app + database), 업로드 ~/erp_storage
// 개발 PC(저장소 그대로)에서는 www/ 옆의 app/ 을 씁니다.
$appDir = null;
foreach ([__DIR__ . '/../../../erp_app', __DIR__ . '/../../app', __DIR__ . '/../app'] as $d) {
    if (is_file($d . '/bootstrap.php')) {
        $appDir = $d;
        break;
    }
}
if ($appDir === null) {
    http_response_code(500);
    header('Content-Type: application/json; charset=utf-8');
    exit(json_encode(['error' => 'erp_app 폴더를 찾을 수 없습니다.'], JSON_UNESCAPED_UNICODE));
}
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
