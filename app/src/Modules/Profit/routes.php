<?php
use App\Modules\Profit\ExpenseController;
use App\Modules\Profit\ProfitController;

/** @var App\Core\Router $router */
$router->add('GET', '/profit', [ProfitController::class, 'index'], 'profit.view');
$router->add('GET', '/profit/trend', [ProfitController::class, 'trend'], 'profit.view');
$router->add('PUT', '/profit/settings', [ProfitController::class, 'save'], 'profit.edit');
$router->add('GET', '/expenses', [ExpenseController::class, 'index'], 'expense.view');
$router->add('POST', '/expenses', [ExpenseController::class, 'store'], 'expense.edit');
$router->add('PUT', '/expenses/{id}', [ExpenseController::class, 'update'], 'expense.edit');
$router->add('DELETE', '/expenses/{id}', [ExpenseController::class, 'destroy'], 'expense.edit');
