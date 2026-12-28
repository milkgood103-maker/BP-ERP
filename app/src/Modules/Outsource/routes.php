<?php
use App\Modules\Outsource\LaborController;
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
$router->add('PUT', '/outsource/{id}/skip', [OutsourceController::class, 'skip'], 'payroll.manage');
$router->add('PUT', '/outsource/{id}/mark', [OutsourceController::class, 'mark'], 'payroll.manage');
$router->add('PUT', '/outsource/{id}/days', [OutsourceController::class, 'saveDays'], 'payroll.manage');
$router->add('PUT', '/outsource/{id}/leave', [OutsourceController::class, 'leave'], 'payroll.manage');
$router->add('POST', '/outsource/{id}/import', [OutsourceController::class, 'import'], 'payroll.manage');
$router->add('POST', '/outsource/{id}/confirm', [OutsourceController::class, 'confirm'], 'payroll.manage');
$router->add('POST', '/outsource/{id}/release', [OutsourceController::class, 'release'], 'payroll.manage');
// 임시직 관리: 급여가 아니라 인력을 보낸 곳에 주는 돈. 권한은 같음
$router->add('GET', '/labor/rules', [LaborController::class, 'rules'], 'payroll.manage');
$router->add('PUT', '/labor/rules', [LaborController::class, 'saveRules'], 'payroll.manage');
$router->add('GET', '/labor/month', [LaborController::class, 'month'], 'payroll.manage');
$router->add('GET', '/labor/weeks', [LaborController::class, 'weeks'], 'payroll.manage');
$router->add('PUT', '/labor/day', [LaborController::class, 'saveDay'], 'payroll.manage');
$router->add('PUT', '/labor/people', [LaborController::class, 'savePeople'], 'payroll.manage');
$router->add('PUT', '/labor/pick', [LaborController::class, 'pick'], 'payroll.manage');
$router->add('PUT', '/labor/pays', [LaborController::class, 'savePays'], 'payroll.manage');
$router->add('POST', '/labor/confirm', [LaborController::class, 'confirm'], 'payroll.manage');
$router->add('POST', '/labor/release', [LaborController::class, 'release'], 'payroll.manage');
