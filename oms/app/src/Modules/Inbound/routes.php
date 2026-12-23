<?php
declare(strict_types=1);

use App\Modules\Inbound\InboundController;

/** @var App\Core\Router $router */
$router->add('GET', '/inbound-lines', [InboundController::class, 'lines'], 'inbound.view');
$router->add('POST', '/inbound-lines/confirm', [InboundController::class, 'confirm'], 'inbound.confirm');
$router->add('POST', '/inbound-lines/cancel', [InboundController::class, 'cancel'], 'inbound.cancel');
$router->add('POST', '/inbounds', [InboundController::class, 'store'], 'inbound.edit');
$router->add('GET', '/inbounds/{id}', [InboundController::class, 'show'], 'inbound.view');
$router->add('PUT', '/inbounds/{id}', [InboundController::class, 'update'], 'inbound.edit');
$router->add('DELETE', '/inbounds/{id}', [InboundController::class, 'destroy'], 'inbound.edit');
