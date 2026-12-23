<?php
use App\Modules\Outsource\OutsourceController;

/** @var App\Core\Router $router */
// 사람마다 급여가 나오고 지급처가 보이므로 급여와 같은 권한 (기본은 대표만)
$router->add('GET', '/outsource/firms', [OutsourceController::class, 'firms'], 'payroll.manage');
$router->add('POST', '/outsource/firms', [OutsourceController::class, 'saveFirm'], 'payroll.manage');
$router->add('GET', '/outsource/{id}/rates', [OutsourceController::class, 'rates'], 'payroll.manage');
$router->add('PUT', '/outsource/{id}/rates', [OutsourceController::class, 'saveRates'], 'payroll.manage');
$router->add('DELETE', '/outsource/{id}/rates', [OutsourceController::class, 'dropRates'], 'payroll.manage');
$router->add('GET', '/outsource/{id}/bill', [OutsourceController::class, 'bill'], 'payroll.manage');
$router->add('PUT', '/outsource/{id}/bill', [OutsourceController::class, 'saveBill'], 'payroll.manage');
$router->add('POST', '/outsource/{id}/import', [OutsourceController::class, 'import'], 'payroll.manage');
$router->add('POST', '/outsource/{id}/confirm', [OutsourceController::class, 'confirm'], 'payroll.manage');
$router->add('POST', '/outsource/{id}/release', [OutsourceController::class, 'release'], 'payroll.manage');
