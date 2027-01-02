<?php
use App\Modules\Contract\ContractController;

/** @var App\Core\Router $router */
$c = '/contracts';

// 새 계약: 고를 견적, 첫 내용 (주소가 {id} 와 겹치지 않게 먼저)
$router->add('GET', "$c/quotes", [ContractController::class, 'quotes'], 'contract.edit');
$router->add('GET', "$c/blank", [ContractController::class, 'blank'], 'contract.edit');
$router->add('GET', "$c/draft/{id}", [ContractController::class, 'draft'], 'contract.edit');
$router->add('PUT', "$c/rules", [ContractController::class, 'saveRules'], 'contract.edit');
$router->add('GET', "$c/parcel-prices", [ContractController::class, 'parcelPrices'], 'contract.edit');
$router->add('POST', "$c/haul-prices", [ContractController::class, 'haulPrices'], 'contract.edit');

$router->add('GET', $c, [ContractController::class, 'index'], 'contract.view');
$router->add('POST', $c, [ContractController::class, 'store'], 'contract.edit');
$router->add('GET', "$c/{id}", [ContractController::class, 'show'], 'contract.view');
$router->add('PUT', "$c/{id}", [ContractController::class, 'update'], 'contract.edit');
$router->add('POST', "$c/{id}/end", [ContractController::class, 'end'], 'contract.edit');
$router->add('POST', "$c/{id}/renew", [ContractController::class, 'renew'], 'contract.edit');
$router->add('PUT', "$c/{id}/doc-send", [ContractController::class, 'docSend'], 'contract.edit');
// 계약서 첨부 (196)
$router->add('GET', "$c/{id}/files", [ContractController::class, 'files'], 'contract.edit');
$router->add('POST', "$c/{id}/files", [ContractController::class, 'addFile'], 'contract.edit');
$router->add('GET', "$c/{id}/files/zip", [ContractController::class, 'fileZip'], 'contract.edit');
$router->add('GET', '/contract-files/{id}', [ContractController::class, 'file'], 'contract.edit');
$router->add('DELETE', '/contract-files/{id}', [ContractController::class, 'deleteFile'], 'contract.edit');
$router->add('DELETE', "$c/{id}", [ContractController::class, 'destroy'], 'contract.delete');
