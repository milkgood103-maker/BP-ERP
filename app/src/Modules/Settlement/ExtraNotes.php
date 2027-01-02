<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Core\Names;
use App\Modules\Quote\QuoteController;

/**
 * 추가 정산을 단가 없이 등록만 (2027-01-02 사용자, 권한 extra.write). 본인이 등록한 건만 보이고 단가·금액·업체는 내려주지 않음.
 * 줄은 settlement_extras 에 계약사 단계 하나, 단가 NULL·금액 0 으로 저장. 담당자가 추가 정산 관리나 정산 검증의 기타 정산에서 단가를 적음
 */
final class ExtraNotes
{
    /** ?ym 그 달에 본인이 등록한 건과, 달과 상관없이 본인의 처리 전 건 */
    public function index(Request $req): array
    {
        self::guard();
        $ym = ExtraController::ym($req->query('ym', date('Y-m')));
        $done = ExtraController::done();
        $receipts = Receipts::counts();
        $rows = [];
        foreach (Db::all('SELECT * FROM settlement_extras WHERE created_by = ? AND fault_id IS NULL AND fixed_bill_id IS NULL AND (chain_id IS NULL OR chain_id = id) ORDER BY ym DESC, id DESC', [Auth::id()]) as $r) {
            $state = $done[(int)$r['id']] ?? 'wait';
            if ($r['ym'] === $ym || $state === 'wait') {
                $rows[] = ['id' => (int)$r['id'], 'qty' => $r['qty'] === null ? null : (float)$r['qty'], 'box' => $r['receipt_box'] === null ? null : (int)$r['receipt_box'], 'receipts' => $receipts[$r['receipt_box'] ?? 0] ?? 0, 'sign' => $r['minus'] || $r['amount'] < 0 ? 'minus' : 'plus', 'state' => $state, 'open' => $state === 'wait' && ExtraController::isOpen($r)]
                    + array_intersect_key($r, array_flip(['ym', 'customer_name', 'item', 'item_date', 'recipient', 'goods', 'remark', 'note', 'memo']));
            }
        }
        return ['ym' => $ym, 'rows' => $rows, 'customers' => SettlementController::customers(), 'items' => Documents::FORM['etc'][1]];
    }

    public function store(Request $req): array
    {
        self::guard();
        $row = self::data($req->input());
        return ['id' => Db::transaction(fn() => ExtraController::insert([$row], ['created_by' => Auth::id(), 'receipt_box' => Receipts::claim($req->input()['box'] ?? null)], 'create'))];
    }

    public function update(Request $req): array
    {
        self::guard();
        Db::transaction(function () use ($req) {
            $old = self::mine($req->id());
            $row = self::data($req->input(), $old);
            Closing::assertOpen($row['ym'], $row['customer_name']);
            Db::update('settlement_extras', $row + ['updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$old['id']);
            Audit::log('settlement', 'extra', (int)$old['id'], 'update', Audit::diff($old, $row));
        });
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        self::guard();
        Db::transaction(function () use ($req) {
            $old = self::mine($req->id());
            Db::query('DELETE FROM settlement_extras WHERE id = ?', [$old['id']]);
            Audit::log('settlement', 'extra', (int)$old['id'], 'delete', $old);
        });
        return ['ok' => true];
    }

    private static function guard(): void
    {
        QuoteController::internal();
        ExtraController::ready();
    }

    /** 본인이 등록했고 아직 아무도 단가를 적지 않은 줄 (잠금) */
    private static function mine(int $id): array
    {
        $r = Db::one('SELECT * FROM settlement_extras WHERE id = ? AND created_by = ? FOR UPDATE', [$id, Auth::id()]) ?? throw new HttpException(404, '본인이 등록한 건이 아니거나 이미 삭제한 건입니다.');
        if (!ExtraController::isOpen($r) || isset(ExtraController::done()[$id])) {
            throw new HttpException(409, '담당자가 이미 처리를 시작한 건입니다. 바꿀 내용은 담당자에게 알려 주세요.');
        }
        Closing::assertOpen($r['ym'], $r['customer_name']);
        return $r;
    }

    private static function data(array $in, ?array $was = null): array
    {
        $name = Input::str($in, 'customer_name', 100) ?? throw HttpException::validation(['customer_name' => '고객사를 적어 주세요.']);
        $customers = SettlementController::customers();
        foreach ($customers as $n) { // 띄어쓰기만 다른 이름은 계약에 적힌 이름으로
            if (Calc::plain($n) === Calc::plain($name)) {
                $name = $n;
                break;
            }
        }
        $d = ['ym' => ExtraController::ym($in['ym'] ?? ''), 'customer_name' => (string)Names::partner($name, 'customer_name', '고객사', $was['customer_name'] ?? null, $customers), 'party_role' => 'customer', 'tier' => 0, 'section' => 'etc',
            'item' => Input::str($in, 'item', 50), 'item_date' => ExtraController::date($in, 'item_date'), 'recipient' => Input::str($in, 'recipient', 100), 'goods' => Input::str($in, 'goods', 200),
            'remark' => Input::str($in, 'remark', 200), 'note' => Input::str($in, 'note', 200), 'memo' => Input::str($in, 'memo', 500)];
        Input::required($d, ['item' => '내역']);
        $d['party_name'] = ExtraController::usual($d['customer_name'])[0] ?? '';
        return $d + ['qty' => ExtraController::qty($in), 'unit_price' => null, 'amount' => 0, 'minus' => ($in['sign'] ?? '') === 'minus' ? 1 : 0];
    }
}
