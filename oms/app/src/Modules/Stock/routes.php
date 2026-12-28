<?php
declare(strict_types=1);

use App\Modules\Stock\StockController;

/** @var App\Core\Router $router */
$router->add('GET', '/stocks', [StockController::class, 'index'], 'stock.view');
$router->add('GET', '/stocks/moves', [StockController::class, 'moves'], 'stock.view');
