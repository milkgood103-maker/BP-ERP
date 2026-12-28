<?php
declare(strict_types=1);

use App\Modules\Item\ItemController;

/** @var App\Core\Router $router */
$router->add('GET', '/items', [ItemController::class, 'index'], 'item.view');
$router->add('GET', '/items/new-code', [ItemController::class, 'newCode'], 'item.edit');
$router->add('POST', '/items', [ItemController::class, 'store'], 'item.edit');
$router->add('POST', '/items/bulk', [ItemController::class, 'bulk'], 'item.edit');
$router->add('PUT', '/items/{id}', [ItemController::class, 'update'], 'item.edit');
