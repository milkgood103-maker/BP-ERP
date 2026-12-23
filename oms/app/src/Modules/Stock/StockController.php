<?php
declare(strict_types=1);

namespace App\Modules\Stock;

use App\Core\Auth;
use App\Core\Db;
use App\Core\Request;
use App\Modules\Item\ItemController;

/** 재고 현황 (보기만). 수량을 직접 고치는 기능은 일부러 두지 않음 */
class StockController
{
    private const REASONS = ['inbound' => '입고 확정', 'inbound_cancel' => '입고 확정 취소'];

    public function index(Request $req): array
    {
        $where = ['(s.good <> 0 OR s.bad <> 0)'];
        $args = [];
        if (($c = Auth::companyScope()) !== null || ($c = (int)$req->query('company_id', 0))) {
            $where[] = 'i.company_id = ?';
            $args[] = $c;
        }
        if (($t = Auth::centerScope()) !== null || ($t = (int)$req->query('center_id', 0))) {
            $where[] = 's.center_id = ?';
            $args[] = $t;
        }
        if ($q = trim((string)$req->query('q', ''))) {
            $where[] = '(i.name LIKE ? OR i.code LIKE ? OR i.barcode = ?)';
            $like = '%' . addcslashes($q, '%_\\') . '%';
            array_push($args, $like, $like, $q);
        }
        $w = implode(' AND ', $where);
        $from = 'FROM stocks s JOIN items i ON i.id = s.item_id JOIN companies c ON c.id = i.company_id JOIN centers t ON t.id = s.center_id';
        return [
            'rows' => Db::all("SELECT s.item_id, s.center_id, s.stock_kind, s.good, s.bad, i.code, i.name, c.name AS company_name, t.name AS center_name
                $from WHERE $w ORDER BY c.name, i.name, t.name, s.stock_kind LIMIT 2000", $args),
            'sum' => Db::one("SELECT COUNT(*) AS n, IFNULL(SUM(s.good), 0) AS good, IFNULL(SUM(s.bad), 0) AS bad $from WHERE $w", $args),
        ];
    }

    /** 한 품목의 입출고 내역 */
    public function moves(Request $req): array
    {
        $item = ItemController::find((int)$req->query('item_id', 0));
        $where = 'm.item_id = ?';
        $args = [$item['id']];
        if (($t = Auth::centerScope()) !== null || ($t = (int)$req->query('center_id', 0))) {
            $where .= ' AND m.center_id = ?';
            $args[] = $t;
        }
        // 고객사에는 직원 이름을 보이지 않음
        $name = Auth::isStaff() ? 'u.name' : 'NULL';
        $rows = Db::all("SELECT m.id, m.stock_kind, m.good, m.bad, m.good_after, m.bad_after, m.reason, m.ref_no, m.created_at, t.name AS center_name, $name AS user_name
            FROM stock_moves m JOIN centers t ON t.id = m.center_id LEFT JOIN users u ON u.id = m.user_id WHERE $where ORDER BY m.id DESC LIMIT 300", $args);
        foreach ($rows as &$r) {
            $r['reason_label'] = self::REASONS[$r['reason']] ?? $r['reason'];
        }
        return ['item' => $item, 'rows' => $rows];
    }
}
