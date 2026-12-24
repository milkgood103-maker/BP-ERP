<?php
use App\Modules\Supply\SupplyController;

/** @var App\Core\Router $router */
$router->add('GET', '/supplies', [SupplyController::class, 'index'], 'supply.request');
$router->add('GET', '/supplies/meta', [SupplyController::class, 'meta'], 'supply.request');
$router->add('GET', '/supplies/count', [SupplyController::class, 'count'], 'supply.manage');
$router->add('GET', '/supplies/stats', [SupplyController::class, 'stats'], 'supply.manage');
$router->add('POST', '/supplies', [SupplyController::class, 'store'], 'supply.request');
$router->add('POST', '/supplies/options', [SupplyController::class, 'saveOption'], 'supply.manage');
$router->add('POST', '/supplies/options/{id}/password', [SupplyController::class, 'shopPassword'], 'supply.login');
$router->add('DELETE', '/supplies/options/{id}', [SupplyController::class, 'deleteOption'], 'supply.manage');
$router->add('PUT', '/supplies/{id}', [SupplyController::class, 'update'], 'supply.request');
$router->add('DELETE', '/supplies/{id}', [SupplyController::class, 'destroy'], 'supply.request');
$router->add('POST', '/supplies/{id}/buy', [SupplyController::class, 'buy'], 'supply.manage');
$router->add('POST', '/supplies/{id}/arrive', [SupplyController::class, 'arrive'], 'supply.request');
$router->add('POST', '/supplies/{id}/reject', [SupplyController::class, 'reject'], 'supply.manage');
$router->add('POST', '/supplies/{id}/undo', [SupplyController::class, 'undo'], 'supply.manage');
