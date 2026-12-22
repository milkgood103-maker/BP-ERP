<?php
use App\Modules\Settlement\SettlementController;

/** @var App\Core\Router $router */
$s = '/partner-settlements';

$router->add('GET', "$s/setup", [SettlementController::class, 'setup'], 'settle.edit');
$router->add('DELETE', "$s/formats/{id}", [SettlementController::class, 'deleteFormat'], 'settle.edit');

$router->add('GET', $s, [SettlementController::class, 'index'], 'settle.view');
$router->add('POST', $s, [SettlementController::class, 'store'], 'settle.edit');
$router->add('GET', "$s/{id}", [SettlementController::class, 'show'], 'settle.view');
$router->add('PUT', "$s/{id}/rows", [SettlementController::class, 'updateRows'], 'settle.edit');
$router->add('POST', "$s/{id}/map", [SettlementController::class, 'map'], 'settle.edit');
$router->add('POST', "$s/{id}/confirm", [SettlementController::class, 'confirm'], 'settle.confirm');
$router->add('DELETE', "$s/{id}", [SettlementController::class, 'destroy'], 'settle.edit');
