<?php
use App\Modules\Crew\ContractController;
use App\Modules\Crew\CrewController;

/** @var App\Core\Router $router */
// 기본은 대표만. 권한 관리에서 현황·등록·계좌·정산을 따로 켬 (12-30 사용자)
$router->add('GET', '/crew/month', [CrewController::class, 'month'], 'crew.settle.view');
$router->add('PUT', '/crew/month', [CrewController::class, 'save'], 'crew.settle.edit');
$router->add('POST', '/crew/confirm', [CrewController::class, 'confirm'], 'crew.settle.confirm');
$router->add('POST', '/crew/release', [CrewController::class, 'release'], 'crew.settle.confirm');
$router->add('POST', '/crew/paid', [CrewController::class, 'paid'], 'crew.settle.confirm');
$router->add('POST', '/crew/unpaid', [CrewController::class, 'unpaid'], 'crew.settle.confirm');
$router->add('POST', '/crew/transfer', [CrewController::class, 'transfer'], 'crew.settle.confirm'); // 계좌 전체가 들어가므로 crew.account 도 봄
$router->add('GET', '/crew/fees', [CrewController::class, 'fees'], 'crew.settle.view'); // 하불 단가라 contract.cost 도 봄
$router->add('GET', '/crew/year', [CrewController::class, 'year'], 'crew.settle.view');
$router->add('GET', '/crew/teams', [CrewController::class, 'teams'], 'crew.view');
$router->add('PUT', '/crew/teams/{id}', [CrewController::class, 'saveTeam'], 'crew.edit');
$router->add('POST', '/crew/teams/{id}/rrn', [CrewController::class, 'rrn'], 'crew.view'); // 급여 관리 권한도 봄
$router->add('GET', '/crew/teams/{id}/photos', [CrewController::class, 'photos'], 'crew.view');
$router->add('POST', '/crew/teams/{id}/photos', [CrewController::class, 'addPhoto'], 'crew.edit');
$router->add('GET', '/crew/teams/{id}/photos/zip', [CrewController::class, 'photoZip'], 'crew.view');
$router->add('GET', '/crew/photos/zip', [CrewController::class, 'photosZip'], 'crew.view'); // {id} 보다 앞에 둘 것
$router->add('GET', '/crew/photos/{id}', [CrewController::class, 'photo'], 'crew.view'); // 문서 파일은 crew.edit 도 봄 (Photos::seesFiles)
$router->add('DELETE', '/crew/photos/{id}', [CrewController::class, 'deletePhoto'], 'crew.edit');
$router->add('POST', '/crew/accounts', [CrewController::class, 'accounts'], 'crew.account');
$router->add('POST', '/crew/teams', [CrewController::class, 'addTeams'], 'crew.edit');
// 전자계약 (155). 계약서에는 대표자 이름·주소·도장이 있어 현황 권한으로는 열지 않음
$router->add('GET', '/crew/contract-form', [ContractController::class, 'form'], 'crew.edit');
$router->add('PUT', '/crew/contract-form', [ContractController::class, 'saveForm'], 'crew.edit');
$router->add('GET', '/crew/contract-talk', [ContractController::class, 'talk'], 'crew.edit');
$router->add('PUT', '/crew/contract-talk', [ContractController::class, 'saveTalk'], 'crew.edit');
$router->add('GET', '/crew/teams/{id}/contracts', [ContractController::class, 'list'], 'crew.edit');
$router->add('POST', '/crew/teams/{id}/contracts', [ContractController::class, 'create'], 'crew.edit');
$router->add('POST', '/crew/teams/{id}/contracts/outside', [ContractController::class, 'outside'], 'crew.edit');
$router->add('GET', '/crew/contracts/{id}', [ContractController::class, 'show'], 'crew.edit');
$router->add('POST', '/crew/contracts/{id}', [ContractController::class, 'change'], 'crew.edit');
$router->add('GET', '/public/crew-contracts/{token}', [ContractController::class, 'greet'], 'public');
$router->add('POST', '/public/crew-contracts/{token}/check', [ContractController::class, 'check'], 'public');
$router->add('POST', '/public/crew-contracts/{token}/sign', [ContractController::class, 'sign'], 'public');
