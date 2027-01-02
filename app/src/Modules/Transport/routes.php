<?php
use App\Modules\Transport\AnalyticsController;
use App\Modules\Transport\AttachmentController;
use App\Modules\Transport\CarrierController;
use App\Modules\Transport\CustomerController;
use App\Modules\Transport\DashboardController;
use App\Modules\Transport\DispatchController;
use App\Modules\Transport\LookupController;
use App\Modules\Transport\MessageController;
use App\Modules\Transport\PublicLinkController;
use App\Modules\Transport\SettlementController;

/** @var App\Core\Router $router */
$t = '/transport';

$router->add('GET', "$t/dashboard", [DashboardController::class, 'index'], 'transport.dispatch.view');
$router->add('GET', "$t/lookups", [LookupController::class, 'index'], 'transport.dispatch.view');

// 배차
$router->add('GET', "$t/dispatches", [DispatchController::class, 'index'], 'transport.dispatch.view');
$router->add('POST', "$t/dispatches", [DispatchController::class, 'store'], 'transport.dispatch.edit');
$router->add('POST', "$t/dispatches/preview-charges", [DispatchController::class, 'previewCharges'], 'transport.dispatch.edit');
$router->add('GET', "$t/dispatches/{id}", [DispatchController::class, 'show'], 'transport.dispatch.view');
$router->add('PUT', "$t/dispatches/{id}", [DispatchController::class, 'update'], 'transport.dispatch.edit');
$router->add('POST', "$t/dispatches/{id}/status", [DispatchController::class, 'updateStatus'], 'transport.dispatch.view');
$router->add('DELETE', "$t/dispatches/{id}", [DispatchController::class, 'destroy'], 'transport.dispatch.delete');

// 거리·소요 시간 자동 계산
$router->add('POST', "$t/route", [App\Modules\Transport\RouteController::class, 'calc'], 'transport.dispatch.edit');
$router->add('POST', "$t/route/map", [App\Modules\Transport\RouteController::class, 'map'], 'transport.dispatch.view'); // 배차 창 지도 (내부 직원만)
$router->add('POST', "$t/route/fill", [App\Modules\Transport\RouteController::class, 'fill'], 'transport.dispatch.edit'); // 비어 있는 예상 소요 시간 채우기

// 사진·인수증
$router->add('POST', "$t/dispatches/{id}/attachments", [AttachmentController::class, 'store'], 'transport.attachment.upload');
$router->add('GET', "$t/attachments/{id}", [AttachmentController::class, 'show'], 'transport.dispatch.view');
$router->add('DELETE', "$t/attachments/{id}", [AttachmentController::class, 'destroy'], 'transport.dispatch.edit');

// 카톡·문자 보내기, 협력사 입력 링크
$router->add('GET', "$t/dispatches/{id}/message", [MessageController::class, 'text'], 'transport.dispatch.edit');
$router->add('POST', "$t/dispatches/{id}/sms", [MessageController::class, 'sendSms'], 'transport.dispatch.edit');
$router->add('POST', "$t/dispatches/{id}/share-log", [MessageController::class, 'logShare'], 'transport.dispatch.edit');
$router->add('GET', "$t/dispatches/{id}/messages", [MessageController::class, 'logs'], 'transport.dispatch.edit');
$router->add('GET', "$t/dispatches/{id}/carrier-link", [MessageController::class, 'activeLink'], 'transport.dispatch.edit');
$router->add('POST', "$t/dispatches/{id}/carrier-link", [MessageController::class, 'createCarrierLink'], 'transport.dispatch.edit');
$router->add('POST', "$t/dispatches/{id}/submission-check", [MessageController::class, 'checkSubmission'], 'transport.dispatch.edit');
$router->add('GET', "$t/submissions", [MessageController::class, 'pendingSubmissions'], 'transport.dispatch.edit');

// 협력사 입력 링크 (로그인 없음)
$router->add('GET', '/public/carrier-links/{token}', [PublicLinkController::class, 'show'], 'public');
$router->add('POST', '/public/carrier-links/{token}', [PublicLinkController::class, 'submit'], 'public');

// 정산
$router->add('GET', "$t/analytics", [AnalyticsController::class, 'index'], 'transport.settlement.view');
$router->add('GET', "$t/settlement", [SettlementController::class, 'index'], 'transport.settlement.view');
$router->add('GET', "$t/settlement/details", [SettlementController::class, 'details'], 'transport.settlement.view');
$router->add('GET', "$t/settlement/export", [SettlementController::class, 'export'], 'transport.settlement.view');
$router->add('POST', "$t/settlement/confirm", [SettlementController::class, 'confirm'], 'transport.settlement.confirm');
$router->add('POST', "$t/settlement/close", [SettlementController::class, 'close'], 'transport.settlement.close');

// 거래처 (고객사·운영사·협력사 통합). 고객사·협력사 자체 정보는 여기서 저장
$router->add('GET', "$t/partners", [App\Modules\Transport\PartnerController::class, 'index'], 'master.view');
$router->add('POST', "$t/partners", [App\Modules\Transport\PartnerController::class, 'store'], 'master.edit');
$router->add('GET', "$t/partners-unmatched", [App\Modules\Transport\PartnerController::class, 'unmatched'], 'master.view');
$router->add('GET', "$t/partners/{id}", [App\Modules\Transport\PartnerController::class, 'show'], 'master.view');
$router->add('PUT', "$t/partners-roles", [App\Modules\Transport\PartnerController::class, 'saveRoles'], 'master.edit');
$router->add('PUT', "$t/partners/{id}", [App\Modules\Transport\PartnerController::class, 'update'], 'master.edit');
$router->add('POST', "$t/partners/{id}/account", [App\Modules\Transport\PartnerController::class, 'account'], 'master.view'); // 계좌 권한은 PartnerAccount::reveal
// 도장 (204): 재고확인증에 찍힘
$router->add('GET', "$t/partners/{id}/stamp", [App\Modules\Transport\PartnerStamp::class, 'show'], 'master.edit');
$router->add('PUT', "$t/partners/{id}/stamp", [App\Modules\Transport\PartnerStamp::class, 'save'], 'master.edit');
$router->add('DELETE', "$t/partners/{id}/stamp", [App\Modules\Transport\PartnerStamp::class, 'destroy'], 'master.edit');
$router->add('GET', "$t/partners/{id}/photos", [App\Modules\Transport\PartnerController::class, 'photos'], 'master.view');
$router->add('POST', "$t/partners/{id}/photos", [App\Modules\Transport\PartnerController::class, 'addPhoto'], 'master.view'); // 고치는 권한은 PartnerPhotos::guard
$router->add('GET', "$t/partners/{id}/photos/zip", [App\Modules\Transport\PartnerController::class, 'photoZip'], 'master.view');
$router->add('GET', "$t/partner-photos/{id}", [App\Modules\Transport\PartnerController::class, 'photo'], 'master.view');
$router->add('DELETE', "$t/partner-photos/{id}", [App\Modules\Transport\PartnerController::class, 'deletePhoto'], 'master.view'); // 위와 같음
$router->add('POST', "$t/partners/{id}/operator", [App\Modules\Transport\PartnerController::class, 'makeOperator'], 'master.edit');

// 기준정보: 고객사(조회·빠른 등록)·청구처, 수송사(조회)·차량
$router->add('GET', "$t/customers", [CustomerController::class, 'index'], 'master.view');
$router->add('POST', "$t/customers", [CustomerController::class, 'store'], 'master.edit');
$router->add('GET', "$t/customers/{id}", [CustomerController::class, 'show'], 'master.view');
$router->add('POST', "$t/customers/{id}/billing-accounts", [CustomerController::class, 'storeBilling'], 'master.edit');
$router->add('PUT', "$t/billing-accounts/{id}", [CustomerController::class, 'updateBilling'], 'master.edit');
$router->add('GET', "$t/carriers", [CarrierController::class, 'index'], 'master.view');
$router->add('GET', "$t/carriers/{id}", [CarrierController::class, 'show'], 'master.view');
$router->add('POST', "$t/carriers/{id}/vehicles", [CarrierController::class, 'storeVehicle'], 'master.edit');
$router->add('PUT', "$t/vehicles/{id}", [CarrierController::class, 'updateVehicle'], 'master.edit');

// 톤수·수작업 기준
$router->add('GET', "$t/options", [App\Modules\Transport\OptionController::class, 'index'], 'master.view');
$router->add('POST', "$t/options", [App\Modules\Transport\OptionController::class, 'store'], 'master.edit');
$router->add('PUT', "$t/options/{id}", [App\Modules\Transport\OptionController::class, 'update'], 'master.edit');

// 수송 단가 (주소 기반 단가 줄)
$router->add('GET', "$t/rates", [App\Modules\Transport\RateController::class, 'index'], 'transport.amount.sale');
$router->add('GET', "$t/rates/match", [App\Modules\Transport\RateController::class, 'match'], 'transport.dispatch.view');
$router->add('GET', "$t/rates/by-carrier", [App\Modules\Transport\RateController::class, 'byCarrier'], 'transport.amount.purchase');
$router->add('GET', "$t/rates/template", [App\Modules\Transport\RateController::class, 'template'], 'master.view');
$router->add('GET', "$t/address/parse", [App\Modules\Transport\RateController::class, 'parseAddress'], 'transport.dispatch.view');
$router->add('POST', "$t/rates", [App\Modules\Transport\RateController::class, 'store'], 'transport.rate.edit');
$router->add('POST', "$t/rates/import", [App\Modules\Transport\RateController::class, 'import'], 'transport.rate.edit');
$router->add('PUT', "$t/rates/{id}", [App\Modules\Transport\RateController::class, 'update'], 'transport.rate.edit');
$router->add('DELETE', "$t/rates/{id}", [App\Modules\Transport\RateController::class, 'destroy'], 'transport.rate.edit');

// 수송 단가 묶음 (고객사 + 상차·경유·하차 + 1차 협력사 + 수송협력사 + 톤수별 단가, 12-21)
$router->add('GET', "$t/rate-sets", [App\Modules\Transport\RateSetController::class, 'index'], 'transport.amount.sale');
$router->add('GET', "$t/rate-sets/carrier-prices", [App\Modules\Transport\RateSetController::class, 'carrierPrices'], 'transport.amount.purchase');
$router->add('GET', "$t/rate-sets/conflicts", [App\Modules\Transport\RateSetController::class, 'conflicts'], 'transport.amount.purchase');
// 노선 하나에 고객사·1차 협력사 단가 여러 줄 (12-31 사용자)
$router->add('GET', "$t/rate-routes", [App\Modules\Transport\RateRouteController::class, 'index'], 'transport.amount.sale');
$router->add('GET', "$t/rate-routes/find", [App\Modules\Transport\RateRouteController::class, 'find'], 'transport.rate.edit');
$router->add('GET', "$t/rate-routes/{id}", [App\Modules\Transport\RateRouteController::class, 'show'], 'transport.amount.sale');
$router->add('POST', "$t/rate-routes", [App\Modules\Transport\RateRouteController::class, 'store'], 'transport.rate.edit');
$router->add('POST', "$t/rate-routes/apply", [App\Modules\Transport\RateRouteController::class, 'apply'], 'transport.rate.edit');
$router->add('PUT', "$t/rate-routes/{id}", [App\Modules\Transport\RateRouteController::class, 'update'], 'transport.rate.edit');
$router->add('DELETE', "$t/rate-routes/{id}", [App\Modules\Transport\RateRouteController::class, 'destroy'], 'transport.rate.edit');
$router->add('GET', "$t/rate-rules", [App\Modules\Transport\RateRules::class, 'show'], 'transport.amount.purchase');
$router->add('PUT', "$t/rate-rules", [App\Modules\Transport\RateRules::class, 'save'], 'transport.rate.edit');
$router->add('PUT', "$t/dispatches/{id}/extras", [App\Modules\Transport\DispatchController::class, 'saveExtrasOnly'], 'transport.dispatch.edit');
// 자주쓰는 배차 (12-22 사용자)
$router->add('GET', "$t/dispatch-templates", [App\Modules\Transport\TemplateController::class, 'index'], 'transport.dispatch.view');
$router->add('POST', "$t/dispatch-templates", [App\Modules\Transport\TemplateController::class, 'store'], 'transport.dispatch.edit');
$router->add('PUT', "$t/dispatch-templates/{id}", [App\Modules\Transport\TemplateController::class, 'update'], 'transport.dispatch.edit');
$router->add('POST', "$t/dispatch-templates/{id}/used", [App\Modules\Transport\TemplateController::class, 'used'], 'transport.dispatch.view');
$router->add('DELETE', "$t/dispatch-templates/{id}", [App\Modules\Transport\TemplateController::class, 'destroy'], 'transport.dispatch.edit');
