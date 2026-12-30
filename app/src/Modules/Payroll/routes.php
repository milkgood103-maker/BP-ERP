<?php
use App\Modules\Payroll\CrewPay;
use App\Modules\Payroll\PayrollController;

/** @var App\Core\Router $router */
// 본인 명세서: 권한 키 없이 로그인만. 본인 것인지는 컨트롤러에서 확인
$router->add('GET', '/payroll/my', [PayrollController::class, 'my']);
$router->add('GET', '/payroll/my/{id}', [PayrollController::class, 'mySlip']);
// 전 직원의 공개한 명세서 (12-28 사용자: 대표·수석)
$router->add('GET', '/payroll/slips', [PayrollController::class, 'slips'], 'payslip.view');
$router->add('GET', '/payroll/slips/{id}', [PayrollController::class, 'slipOf'], 'payslip.view');
// 나머지는 payroll.manage (기본은 대표만)
$router->add('GET', '/payroll', [PayrollController::class, 'index'], 'payroll.manage');
$router->add('GET', '/payroll/slip', [PayrollController::class, 'show'], 'payroll.manage');
$router->add('PUT', '/payroll/slip', [PayrollController::class, 'save'], 'payroll.manage');
$router->add('PUT', '/payroll/days', [PayrollController::class, 'saveDays'], 'payroll.manage');
$router->add('POST', '/payroll/confirm', [PayrollController::class, 'confirm'], 'payroll.manage');
$router->add('POST', '/payroll/send', [PayrollController::class, 'send'], 'payroll.manage');
$router->add('GET', '/payroll/ledger-mail', [PayrollController::class, 'ledgerTo'], 'payroll.manage');
$router->add('POST', '/payroll/ledger-mail', [PayrollController::class, 'ledgerMail'], 'payroll.manage');
$router->add('POST', '/payroll/transfer', [PayrollController::class, 'transfer'], 'payroll.manage');
// 임시직 설치팀 (12-30). {id}/release 보다 앞에 둘 것
$router->add('PUT', '/payroll/crew/payer', [CrewPay::class, 'payer'], 'payroll.manage');
$router->add('POST', '/payroll/crew/confirm', [CrewPay::class, 'confirm'], 'payroll.manage');
$router->add('POST', '/payroll/crew/release', [CrewPay::class, 'release'], 'payroll.manage');
$router->add('POST', '/payroll/{id}/release', [PayrollController::class, 'release'], 'payroll.manage');
$router->add('GET', '/payroll/history', [PayrollController::class, 'history'], 'payroll.manage');
$router->add('GET', '/payroll/staff', [PayrollController::class, 'staff'], 'payroll.manage');
$router->add('PUT', '/payroll/groups', [PayrollController::class, 'saveGroups'], 'payroll.manage');
$router->add('PUT', '/payroll/staff', [PayrollController::class, 'saveRule'], 'payroll.manage');
$router->add('PUT', '/payroll/staff/{id}', [PayrollController::class, 'saveStaff'], 'payroll.manage');
$router->add('PUT', '/payroll/staff/{id}/leave', [PayrollController::class, 'saveLeave'], 'payroll.manage');
$router->add('GET', '/payroll/staff/{id}/private', [PayrollController::class, 'staffPrivate'], 'payroll.manage');
$router->add('POST', '/payroll/staff/{id}/rrn', [PayrollController::class, 'revealRrn'], 'payroll.manage');
$router->add('POST', '/payroll/staff/{id}/account', [PayrollController::class, 'revealAccount'], 'payroll.manage');
$router->add('PUT', '/payroll/payers', [PayrollController::class, 'savePayers'], 'payroll.manage');
$router->add('GET', '/payroll/settings', [PayrollController::class, 'settings'], 'payroll.manage');
$router->add('PUT', '/payroll/settings', [PayrollController::class, 'saveSettings'], 'payroll.manage');
