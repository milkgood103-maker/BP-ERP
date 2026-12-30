<?php
use App\Modules\Crew\CrewController;

/** @var App\Core\Router $router */
// 팀마다 지급액이 보이므로 기본은 대표만. 권한 관리에서 켤 수 있음
$router->add('GET', '/crew/month', [CrewController::class, 'month'], 'crew.manage');
$router->add('PUT', '/crew/month', [CrewController::class, 'save'], 'crew.manage');
$router->add('POST', '/crew/confirm', [CrewController::class, 'confirm'], 'crew.manage');
$router->add('POST', '/crew/release', [CrewController::class, 'release'], 'crew.manage');
$router->add('POST', '/crew/paid', [CrewController::class, 'paid'], 'crew.manage');
$router->add('POST', '/crew/unpaid', [CrewController::class, 'unpaid'], 'crew.manage');
$router->add('POST', '/crew/transfer', [CrewController::class, 'transfer'], 'crew.manage');
$router->add('GET', '/crew/year', [CrewController::class, 'year'], 'crew.manage');
$router->add('GET', '/crew/teams', [CrewController::class, 'teams'], 'crew.manage');
$router->add('PUT', '/crew/teams/{id}', [CrewController::class, 'saveTeam'], 'crew.manage');
$router->add('POST', '/crew/teams/{id}/rrn', [CrewController::class, 'rrn'], 'crew.manage'); // 급여 관리 권한도 봄
$router->add('GET', '/crew/teams/{id}/photos', [CrewController::class, 'photos'], 'crew.manage');
$router->add('POST', '/crew/teams/{id}/photos', [CrewController::class, 'addPhoto'], 'crew.manage');
$router->add('GET', '/crew/photos/{id}', [CrewController::class, 'photo'], 'crew.manage');
$router->add('DELETE', '/crew/photos/{id}', [CrewController::class, 'deletePhoto'], 'crew.manage');
$router->add('POST', '/crew/accounts', [CrewController::class, 'accounts'], 'crew.manage');
$router->add('POST', '/crew/teams', [CrewController::class, 'addTeams'], 'crew.manage');
