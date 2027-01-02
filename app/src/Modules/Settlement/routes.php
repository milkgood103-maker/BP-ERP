<?php
use App\Modules\Settlement\BillSource;
use App\Modules\Settlement\BlankFill;
use App\Modules\Settlement\CarrierBillController;
use App\Modules\Settlement\DocumentController;
use App\Modules\Settlement\EtcEntry;
use App\Modules\Settlement\ExtraController;
use App\Modules\Settlement\ExtraNotes;
use App\Modules\Settlement\FaultController;
use App\Modules\Settlement\FixedController;
use App\Modules\Settlement\FixedMeals;
use App\Modules\Settlement\FixedMoves;
use App\Modules\Settlement\FixedPlaces;
use App\Modules\Settlement\FixedQuotes;
use App\Modules\Settlement\FixedSales;
use App\Modules\Settlement\MapController;
use App\Modules\Settlement\OriginalController;
use App\Modules\Settlement\ProgressController;
use App\Modules\Settlement\Receipts;
use App\Modules\Settlement\SettlementController;
use App\Modules\Settlement\SheetSource;
use App\Modules\Settlement\NoneMark;
use App\Modules\Settlement\StockMoves;
use App\Modules\Settlement\TripMatch;

/** @var App\Core\Router $router */
$s = '/partner-settlements';

$router->add('GET', "$s/setup", [SettlementController::class, 'setup'], 'settle.edit');
$router->add('DELETE', "$s/formats/{id}", [SettlementController::class, 'deleteFormat'], 'settle.edit');

$router->add('GET', $s, [SettlementController::class, 'index'], 'settle.view');
$router->add('GET', "$s/none", [NoneMark::class, 'index'], 'settle.view');
$router->add('POST', "$s/none", [NoneMark::class, 'save'], 'settle.edit'); // 이 달에 정산할 것이 없는 항목
$router->add('GET', "$s/search", [SettlementController::class, 'search'], 'settle.view');
$router->add('GET', "$s/bills", [BillSource::class, 'preview'], 'settle.edit');
$router->add('POST', "$s/bills", [BillSource::class, 'store'], 'settle.edit');
// 기타 정산을 파일 없이 적어서 만들기
$router->add('GET', "$s/etc", [EtcEntry::class, 'show'], 'settle.edit');
$router->add('GET', "$s/etc-waiting", [EtcEntry::class, 'waiting'], 'settle.view');
$router->add('POST', "$s/etc", [EtcEntry::class, 'store'], 'settle.edit');
// 입출고비 자료로 보관료 계산 (올릴 파일이 없음)
$router->add('GET', "$s/stock-moves", [StockMoves::class, 'preview'], 'settle.edit');
$router->add('POST', "$s/stock-moves", [StockMoves::class, 'store'], 'settle.edit');
$router->add('POST', "$s/{id}/stock-way", [StockMoves::class, 'setWay'], 'settle.edit');
$router->add('POST', "$s/{id}/private", [SettlementController::class, 'reveal'], 'settle.edit'); // 주문의 연락처·전체 주소. 본 기록이 남음
$router->add('GET', "$s/{id}/blanks", [BlankFill::class, 'show'], 'settle.edit'); // 일자·내역이 빈 줄 채우기
$router->add('POST', "$s/{id}/blanks", [BlankFill::class, 'save'], 'settle.edit');
$router->add('POST', "$s/{id}/reread", [BlankFill::class, 'reread'], 'settle.edit'); // 열을 지정하지 않고 올린 칸을 원본에서 다시 읽기
$router->add('GET', "$s/sheet", [SheetSource::class, 'preview'], 'settle.edit');
$router->add('POST', "$s/sheet", [SheetSource::class, 'make'], 'settle.edit');
$router->add('POST', "$s/sheet/key", [SheetSource::class, 'newKey'], 'settle.edit'); // 연결은 대표·수석 (컨트롤러에서 확인)
$router->add('DELETE', "$s/sheet/key", [SheetSource::class, 'dropKey'], 'settle.edit');
$router->add('POST', "$s/sheet/push", [SheetSource::class, 'push'], 'public'); // 구글의 Apps Script 가 보냄: 로그인 대신 연결 키로 확인
$router->add('POST', $s, [SettlementController::class, 'store'], 'settle.edit');
$router->add('GET', "$s/{id}", [SettlementController::class, 'show'], 'settle.view');
$router->add('PUT', "$s/{id}/rows", [SettlementController::class, 'updateRows'], 'settle.edit');
$router->add('POST', "$s/{id}/map", [SettlementController::class, 'map'], 'settle.edit');
$router->add('POST', "$s/{id}/sheet", [SheetSource::class, 'refresh'], 'settle.edit');
$router->add('POST', "$s/{id}/suggest", [SheetSource::class, 'applySuggest'], 'settle.edit');
$router->add('POST', "$s/{id}/vat", [SettlementController::class, 'vat'], 'settle.edit');
$router->add('POST', "$s/{id}/by-type", [SettlementController::class, 'byType'], 'settle.edit');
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
$router->add('GET', "$c/trips", [TripMatch::class, 'index'], 'settle.view');
$router->add('PUT', "$c/trips", [TripMatch::class, 'save'], 'settle.edit');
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

// 올린 정산서의 원본 파일: 보관은 올리는 사람, 목록·내려받기·삭제는 대표·수석매니저
$router->add('GET', '/settlement-originals', [OriginalController::class, 'index'], 'settle.original');
$router->add('POST', '/settlement-originals', [OriginalController::class, 'store'], 'settle.edit');
$router->add('POST', '/settlement-originals/download', [OriginalController::class, 'download'], 'settle.original');
$router->add('POST', '/settlement-originals/delete', [OriginalController::class, 'destroy'], 'settle.original');

// 거래명세서·정산서
$d = '/settlement-docs';
$router->add('GET', $d, [DocumentController::class, 'index'], 'settle.view');
$router->add('GET', "$d/view", [DocumentController::class, 'show'], 'settle.view');
$router->add('GET', "$d/compare", [DocumentController::class, 'compare'], 'settle.view'); // 원자료와 확정 금액의 오차 (내부 확인용)
$router->add('GET', "$d/pending", [DocumentController::class, 'pending'], 'settle.view');
$router->add('PUT', "$d/sender/{id}", [DocumentController::class, 'sender'], 'settle.edit');
$router->add('PUT', "$d/columns", [DocumentController::class, 'saveColumns'], 'settle.edit'); // 입출고비 시트에 더 넣을 칸
$router->add('PUT', "$d/memos", [DocumentController::class, 'saveMemos'], 'settle.edit');
$router->add('POST', "$d/lines", [DocumentController::class, 'addLine'], 'settle.edit');
$router->add('DELETE', "$d/lines/{id}", [DocumentController::class, 'deleteLine'], 'settle.edit');
$router->add('POST', "$d/logs", [DocumentController::class, 'log'], 'settle.view');

// 월 정산 진행판
$router->add('GET', '/settlement-progress', [ProgressController::class, 'index'], 'settle.view');
$router->add('GET', '/settlement-progress/check', [ProgressController::class, 'check'], 'settle.confirm');
$router->add('POST', '/settlement-progress/sent', [ProgressController::class, 'sent'], 'settle.edit');
$router->add('POST', '/settlement-progress/close', [ProgressController::class, 'close'], 'settle.confirm'); // 해제는 settle.unconfirm (컨트롤러에서 확인)

// 정산운영: 귀책 관리, 추가 정산 관리
$f = '/faults';
$router->add('GET', $f, [FaultController::class, 'index'], 'fault.view');
$router->add('GET', "$f/meta", [FaultController::class, 'meta'], 'fault.view');
$router->add('POST', $f, [FaultController::class, 'store'], 'fault.edit');
$router->add('PUT', "$f/{id}", [FaultController::class, 'update'], 'fault.edit');
$router->add('DELETE', "$f/{id}", [FaultController::class, 'destroy'], 'fault.edit');
$n = '/extra-notes'; // 추가 정산을 단가 없이 등록만
$router->add('GET', $n, [ExtraNotes::class, 'index'], 'extra.write');
$router->add('POST', $n, [ExtraNotes::class, 'store'], 'extra.write');
$router->add('PUT', "$n/{id}", [ExtraNotes::class, 'update'], 'extra.write');
$router->add('DELETE', "$n/{id}", [ExtraNotes::class, 'destroy'], 'extra.write');
$b = '/settlement-receipts'; // 추가 정산·기타 정산의 영수증. 등록만 하는 직원도 쓰므로 권한은 컨트롤러에서 확인
$router->add('POST', $b, [Receipts::class, 'open']);
$router->add('GET', "$b/bundle", [Receipts::class, 'bundle'], 'settle.view');
$router->add('GET', "$b/{id}", [Receipts::class, 'files']);
$router->add('POST', "$b/{id}", [Receipts::class, 'add']);
$router->add('GET', "$b/{id}/zip", [Receipts::class, 'zip']);
$router->add('GET', '/receipt-files/{id}', [Receipts::class, 'file']);
$router->add('DELETE', '/receipt-files/{id}', [Receipts::class, 'destroy']);
$e = '/settlement-extras';
$router->add('GET', $e, [ExtraController::class, 'index'], 'settle.view');
$router->add('GET', "$e/meta", [ExtraController::class, 'meta'], 'settle.view');
$router->add('POST', $e, [ExtraController::class, 'store'], 'settle.edit');
$router->add('POST', "$e/fault/{id}", [ExtraController::class, 'fromFault'], 'settle.edit');
$router->add('PUT', "$e/{id}", [ExtraController::class, 'update'], 'settle.edit');
$router->add('DELETE', "$e/{id}", [ExtraController::class, 'destroy'], 'settle.edit');
$router->add('POST', "$e/{id}/unapply", [ExtraController::class, 'unapply'], 'settle.edit');

// 정산운영: 고정비 관리 (12-31)
$x = '/fixed-costs';
$router->add('GET', $x, [FixedController::class, 'index'], 'fixed.view');
$router->add('GET', '/fixed-cost-meals', [FixedMeals::class, 'people'], 'fixed.view'); // 식대 맞춰 보기
$router->add('PUT', '/fixed-cost-meals/kind', [FixedMeals::class, 'pick'], 'fixed.edit');
$router->add('GET', "$x/year", [FixedController::class, 'year'], 'fixed.view');
$router->add('GET', "$x/bill", [FixedController::class, 'show'], 'fixed.view');
$router->add('PUT', "$x/bill", [FixedController::class, 'save'], 'fixed.edit');
$router->add('PUT', "$x/layout", [FixedController::class, 'layout'], 'fixed.edit');
$router->add('GET', "$x/quotes", [FixedQuotes::class, 'index'], 'fixed.view');
$router->add('PUT', "$x/quotes", [FixedQuotes::class, 'save'], 'fixed.edit');
$router->add('DELETE', "$x/{id}", [FixedController::class, 'destroy'], 'fixed.edit');
$router->add('GET', "$x/{id}/moves", [FixedMoves::class, 'show'], 'fixed.view');
$router->add('PUT', "$x/{id}/moves", [FixedMoves::class, 'save'], 'fixed.edit');
$router->add('POST', "$x/{id}/moves/send", [FixedMoves::class, 'send'], 'settle.edit');
$router->add('PUT', "$x/{id}/sales", [FixedSales::class, 'save'], 'fixed.edit'); // 매출·지급 주체
$router->add('POST', "$x/{id}/sales/send", [FixedSales::class, 'send'], 'settle.edit');
$router->add('GET', '/fixed-cost-places/{id}', [FixedPlaces::class, 'show'], 'fixed.view'); // {id} = 거래처
$router->add('PUT', '/fixed-cost-places/{id}', [FixedPlaces::class, 'save'], 'fixed.edit');
$router->add('POST', "$x/{id}/confirm", [FixedController::class, 'confirm'], 'fixed.edit');
$router->add('POST', "$x/{id}/paid", [FixedController::class, 'paid'], 'fixed.edit');
$router->add('POST', "$x/{id}/files", [FixedController::class, 'addFiles'], 'fixed.edit');
$router->add('GET', '/fixed-cost-files/{id}', [FixedController::class, 'file'], 'fixed.view');
$router->add('DELETE', '/fixed-cost-files/{id}', [FixedController::class, 'removeFile'], 'fixed.edit');
