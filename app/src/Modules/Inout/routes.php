<?php
use App\Modules\Inout\InoutController;
use App\Modules\Inout\SyncController;

/** @var App\Core\Router $router */
$router->add('GET', '/inouts', [InoutController::class, 'index'], 'inout.view');
$router->add('GET', '/inouts/price', [InoutController::class, 'price'], 'inout.amount');
$router->add('POST', '/inouts', [InoutController::class, 'store'], 'inout.edit');
$router->add('PUT', '/inouts/bulk', [InoutController::class, 'bulk'], 'inout.edit');
// 구글 캘린더 연결은 대표·수석 (컨트롤러에서 확인). {id} 보다 먼저 적어야 함
$router->add('GET', '/inouts/sync', [SyncController::class, 'show'], 'inout.edit');
$router->add('PUT', '/inouts/sync', [SyncController::class, 'save'], 'inout.edit');
$router->add('POST', '/inouts/key', [SyncController::class, 'newKey'], 'inout.edit');
$router->add('DELETE', '/inouts/key', [SyncController::class, 'dropKey'], 'inout.edit');
$router->add('PUT', '/inouts/{id}', [InoutController::class, 'update'], 'inout.edit');
$router->add('DELETE', '/inouts/{id}', [InoutController::class, 'destroy'], 'inout.edit');
// 구글의 Apps Script 가 보냄: 로그인 대신 연결 키로 확인
$router->add('POST', '/inouts/push', [SyncController::class, 'push'], 'public');
$router->add('POST', '/inouts/feed', [SyncController::class, 'feed'], 'public');
