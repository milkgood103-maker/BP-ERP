<?php
use App\Modules\Settlement\BillSource;
use App\Modules\Settlement\CarrierBillController;
use App\Modules\Settlement\DocumentController;
use App\Modules\Settlement\MapController;
use App\Modules\Settlement\SettlementController;

/** @var App\Core\Router $router */
$s = '/partner-settlements';

$router->add('GET', "$s/setup", [SettlementController::class, 'setup'], 'settle.edit');
$router->add('DELETE', "$s/formats/{id}", [SettlementController::class, 'deleteFormat'], 'settle.edit');

$router->add('GET', $s, [SettlementController::class, 'index'], 'settle.view');
$router->add('GET', "$s/search", [SettlementController::class, 'search'], 'settle.view');
$router->add('GET', "$s/bills", [BillSource::class, 'preview'], 'settle.edit');
$router->add('POST', "$s/bills", [BillSource::class, 'store'], 'settle.edit');
$router->add('POST', $s, [SettlementController::class, 'store'], 'settle.edit');
$router->add('GET', "$s/{id}", [SettlementController::class, 'show'], 'settle.view');
$router->add('PUT', "$s/{id}/rows", [SettlementController::class, 'updateRows'], 'settle.edit');
$router->add('POST', "$s/{id}/map", [SettlementController::class, 'map'], 'settle.edit');
$router->add('POST', "$s/{id}/storage-items", [SettlementController::class, 'storageItems'], 'settle.edit');
$router->add('POST', "$s/{id}/confirm", [SettlementController::class, 'confirm'], 'settle.confirm');
$router->add('DELETE', "$s/{id}", [SettlementController::class, 'destroy'], 'settle.edit');

// 매칭 관리: 품목 → 계약 단가, 주문유형·상태 → 청구율
$router->add('GET', '/settlement-maps', [MapController::class, 'index'], 'settle.view');
$router->add('PUT', '/settlement-maps', [MapController::class, 'save'], 'settle.edit');
$router->add('GET', '/settlement-maps/words', [MapController::class, 'words'], 'settle.view');
$router->add('PUT', '/settlement-maps/words', [MapController::class, 'saveWords'], 'settle.edit');
$router->add('PUT', '/settlement-maps/pallet', [MapController::class, 'pallet'], 'settle.edit');

// 택배·수송 정산서: 협력사가 보낸 것(매입, 여러 고객사가 섞임)과 고객사에 청구한 것(매출)
$c = '/carrier-bills';
$router->add('GET', "$c/setup", [CarrierBillController::class, 'setup'], 'settle.edit');
$router->add('GET', "$c/rows", [CarrierBillController::class, 'rows'], 'settle.view');
$router->add('GET', "$c/pairs", [CarrierBillController::class, 'pairs'], 'settle.view');
$router->add('GET', "$c/export", [CarrierBillController::class, 'export'], 'settle.view');
$router->add('GET', $c, [CarrierBillController::class, 'index'], 'settle.view');
$router->add('POST', $c, [CarrierBillController::class, 'store'], 'settle.edit');
$router->add('GET', "$c/{id}", [CarrierBillController::class, 'show'], 'settle.view');
$router->add('POST', "$c/{id}/rows", [CarrierBillController::class, 'addRows'], 'settle.edit');
$router->add('POST', "$c/{id}/finish", [CarrierBillController::class, 'finish'], 'settle.edit');
$router->add('POST', "$c/{id}/map", [CarrierBillController::class, 'map'], 'settle.edit');
$router->add('PUT', "$c/{id}/rows", [CarrierBillController::class, 'updateRows'], 'settle.edit');
$router->add('DELETE', "$c/{id}", [CarrierBillController::class, 'destroy'], 'settle.edit');

// 거래명세서·정산서
$d = '/settlement-docs';
$router->add('GET', $d, [DocumentController::class, 'index'], 'settle.view');
$router->add('GET', "$d/view", [DocumentController::class, 'show'], 'settle.view');
$router->add('POST', "$d/lines", [DocumentController::class, 'addLine'], 'settle.edit');
$router->add('DELETE', "$d/lines/{id}", [DocumentController::class, 'deleteLine'], 'settle.edit');
$router->add('POST', "$d/logs", [DocumentController::class, 'log'], 'settle.view');
