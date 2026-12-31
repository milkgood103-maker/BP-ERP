<?php
use App\Modules\Quote\CurrentController;
use App\Modules\Quote\PresetController;
use App\Modules\Quote\QuoteController;
use App\Modules\Quote\VendorQuoteController;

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
$router->add('GET', "$q/transport", [QuoteController::class, 'transport'], 'quote.view');
$router->add('GET', "$q/{id}", [QuoteController::class, 'show'], 'quote.view');
$router->add('PUT', "$q/{id}", [QuoteController::class, 'update'], 'quote.edit');
$router->add('POST', "$q/{id}/status", [QuoteController::class, 'status'], 'quote.edit');
$router->add('POST', "$q/{id}/revise", [QuoteController::class, 'revise'], 'quote.edit');
$router->add('DELETE', "$q/{id}", [QuoteController::class, 'destroy'], 'quote.delete');

// 협력사 견적 (12-29). 원가라 조회부터 quote.cost
$v = '/vendor-quotes';
$router->add('GET', "$v/meta", [VendorQuoteController::class, 'meta'], 'quote.cost');
$router->add('GET', "$v/lines", [VendorQuoteController::class, 'lines'], 'quote.cost');
$router->add('GET', $v, [VendorQuoteController::class, 'index'], 'quote.cost');
$router->add('POST', $v, [VendorQuoteController::class, 'store'], 'quote.edit');
$router->add('GET', "$v/{id}", [VendorQuoteController::class, 'show'], 'quote.cost');
$router->add('PUT', "$v/{id}", [VendorQuoteController::class, 'update'], 'quote.edit');
$router->add('POST', "$v/{id}/status", [VendorQuoteController::class, 'status'], 'quote.edit');
$router->add('POST', "$v/{id}/files", [VendorQuoteController::class, 'addFiles'], 'quote.edit');
$router->add('DELETE', "$v/{id}", [VendorQuoteController::class, 'destroy'], 'quote.delete');
$router->add('GET', '/vendor-quote-files/{id}', [VendorQuoteController::class, 'file'], 'quote.cost');
$router->add('DELETE', '/vendor-quote-files/{id}', [VendorQuoteController::class, 'removeFile'], 'quote.edit');

// 현재 운영 단가 (12-29): 협력사 견적과 비교할 기준
$router->add('GET', '/vendor-currents/sources', [CurrentController::class, 'sources'], 'quote.edit');
$router->add('POST', '/vendor-currents', [CurrentController::class, 'store'], 'quote.edit');
$router->add('PUT', '/vendor-currents/{id}', [CurrentController::class, 'update'], 'quote.edit');
$router->add('DELETE', '/vendor-currents/{id}', [CurrentController::class, 'destroy'], 'quote.edit');
