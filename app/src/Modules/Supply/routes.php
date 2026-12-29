<?php
use App\Modules\Supply\StockController;
use App\Modules\Supply\SupplyController;

/** @var App\Core\Router $router */
$router->add('GET', '/supplies', [SupplyController::class, 'index'], 'supply.request');
$router->add('GET', '/supplies/meta', [SupplyController::class, 'meta'], 'supply.request');
$router->add('GET', '/supplies/count', [SupplyController::class, 'count'], 'supply.request');
$router->add('GET', '/supplies/stats', [SupplyController::class, 'stats'], 'supply.manage');
$router->add('GET', '/supplies/stock', [StockController::class, 'index'], 'supply.request');
$router->add('GET', '/supplies/stock/log', [StockController::class, 'log'], 'supply.request');
$router->add('POST', '/supplies/stock/move', [StockController::class, 'move'], 'supply.request');
$router->add('POST', '/supplies/stock/count', [StockController::class, 'count'], 'supply.manage');
$router->add('POST', '/supplies/stock/minimum', [StockController::class, 'minimum'], 'supply.manage');
$router->add('DELETE', '/supplies/stock/moves/{id}', [StockController::class, 'cancel'], 'supply.request');
$router->add('POST', '/supplies/categories', [StockController::class, 'categories'], 'supply.manage');
$router->add('POST', '/supplies', [SupplyController::class, 'store'], 'supply.request');
$router->add('POST', '/supplies/options', [SupplyController::class, 'saveOption'], 'supply.manage');
$router->add('POST', '/supplies/options/{id}/password', [SupplyController::class, 'shopPassword'], 'supply.login');
$router->add('DELETE', '/supplies/options/{id}', [SupplyController::class, 'deleteOption'], 'supply.manage');
$router->add('PUT', '/supplies/{id}', [SupplyController::class, 'update'], 'supply.request');
$router->add('DELETE', '/supplies/{id}', [SupplyController::class, 'destroy'], 'supply.request');
$router->add('POST', '/supplies/{id}/buy', [SupplyController::class, 'buy'], 'supply.manage');
$router->add('POST', '/supplies/{id}/arrive', [SupplyController::class, 'arrive'], 'supply.request');
$router->add('POST', '/supplies/{id}/photos', [SupplyController::class, 'addPhotos'], 'supply.request');
$router->add('GET', '/supplies/photos/{id}', [SupplyController::class, 'photo'], 'supply.request');
$router->add('DELETE', '/supplies/photos/{id}', [SupplyController::class, 'deletePhoto'], 'supply.request');
$router->add('GET', '/supplies/{id}/receipt', [SupplyController::class, 'receipt'], 'supply.manage');
$router->add('POST', '/supplies/receipt-firm', [SupplyController::class, 'saveReceiptFirm'], 'supply.manage');
$router->add('GET', '/supplies/{id}/ship', [SupplyController::class, 'shipWith'], 'supply.manage');
$router->add('POST', '/supplies/{id}/ship', [SupplyController::class, 'ship'], 'supply.manage');
$router->add('GET', '/supplies/{id}/track', [SupplyController::class, 'trackLog'], 'supply.request');
$router->add('POST', '/supplies/{id}/track', [SupplyController::class, 'track'], 'supply.request');
$router->add('POST', '/supplies/mail', [SupplyController::class, 'mail'], 'supply.request');
$router->add('POST', '/supplies/mail-to', [SupplyController::class, 'saveMailTo'], 'supply.manage');
$router->add('POST', '/supplies/tracker', [SupplyController::class, 'saveTracker'], 'supply.login');
$router->add('POST', '/supplies/{id}/reject', [SupplyController::class, 'reject'], 'supply.manage');
$router->add('POST', '/supplies/{id}/undo', [SupplyController::class, 'undo'], 'supply.manage');
