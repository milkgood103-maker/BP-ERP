<?php
use App\Modules\Core\AuthController;
use App\Modules\Core\CenterController;
use App\Modules\Core\UserController;

/** @var App\Core\Router $router */
$router->add('POST', '/auth/login', [AuthController::class, 'login'], 'public');
$router->add('POST', '/auth/logout', [AuthController::class, 'logout']);
$router->add('GET', '/auth/me', [AuthController::class, 'me']);
$router->add('POST', '/auth/password', [AuthController::class, 'changePassword']);
$router->add('GET', '/auth/signature', [AuthController::class, 'signature']);
$router->add('PUT', '/auth/signature', [AuthController::class, 'saveSignature']);

$router->add('GET', '/users', [UserController::class, 'index'], 'users.manage');
$router->add('POST', '/users', [UserController::class, 'store'], 'users.manage');
$router->add('PUT', '/users/{id}', [UserController::class, 'update'], 'users.manage');

$router->add('GET', '/centers', [CenterController::class, 'index'], 'master.view');
$router->add('POST', '/centers', [CenterController::class, 'store'], 'master.edit');
$router->add('POST', '/centers/import', [CenterController::class, 'import'], 'master.edit');
$router->add('POST', '/centers/fill-alt', [CenterController::class, 'fillAlt'], 'master.edit');
$router->add('PUT', '/centers/{id}', [CenterController::class, 'update'], 'master.edit');

// 화면에서 쓰는 공개 설정 (비밀값 없음)
$router->add('GET', '/config', function () {
    return [
        'company' => 'BP프렌즈',
        'kakao_js_key' => (string)config('kakao_js_key', ''),
        'sms_enabled' => \App\Core\Sms\SmsSender::enabled(),
    ];
}, 'public');

// 권한 관리: 대표만 수정 (컨트롤러에서 확인)
$router->add('PUT', '/permissions', [\App\Modules\Core\PermissionController::class, 'save'], 'users.manage');
