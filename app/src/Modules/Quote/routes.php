<?php
use App\Modules\Quote\PresetController;
use App\Modules\Quote\QuoteController;

/** @var App\Core\Router $router */
$q = '/quotes';

// 기준 (주소가 {id} 와 겹치지 않게 먼저)
$router->add('GET', "$q/meta", [QuoteController::class, 'meta'], 'quote.view');
$router->add('POST', "$q/presets", [PresetController::class, 'store'], 'quote.edit');
$router->add('PUT', "$q/presets/{id}", [PresetController::class, 'update'], 'quote.edit');
$router->add('DELETE', "$q/presets/{id}", [PresetController::class, 'destroy'], 'quote.edit');
$router->add('PUT', "$q/parcel-rate", [PresetController::class, 'parcelRate'], 'quote.cost');
$router->add('PUT', "$q/preset-order", [PresetController::class, 'order'], 'quote.edit');
$router->add('PUT', "$q/headers", [PresetController::class, 'header'], 'quote.edit');
$router->add('POST', "$q/import", [PresetController::class, 'import'], 'quote.edit');

$router->add('GET', $q, [QuoteController::class, 'index'], 'quote.view');
$router->add('POST', $q, [QuoteController::class, 'store'], 'quote.edit');
$router->add('GET', "$q/won", [QuoteController::class, 'won'], 'quote.view');
$router->add('GET', "$q/{id}", [QuoteController::class, 'show'], 'quote.view');
$router->add('PUT', "$q/{id}", [QuoteController::class, 'update'], 'quote.edit');
$router->add('POST', "$q/{id}/status", [QuoteController::class, 'status'], 'quote.edit');
$router->add('POST', "$q/{id}/revise", [QuoteController::class, 'revise'], 'quote.edit');
$router->add('DELETE', "$q/{id}", [QuoteController::class, 'destroy'], 'quote.delete');
