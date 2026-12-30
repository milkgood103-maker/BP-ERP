<?php
declare(strict_types=1);

// 카페24 폴더 구조: 웹 erp/, 코드 erp/app (app + database, .htaccess 로 차단), 업로드 erp/storage
// 서버: erp/api → erp/app. 개발 PC(저장소 그대로): www/api → app/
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
// 모듈별 라우트. 새 모듈(견적·근태·비품·지출·손익)은 여기에 한 줄씩 추가
foreach (['Core', 'Transport', 'Quote', 'Contract', 'Settlement', 'Attendance', 'Payroll', 'Outsource', 'Supply', 'Profit', 'Inout', 'Crew'] as $module) {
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
