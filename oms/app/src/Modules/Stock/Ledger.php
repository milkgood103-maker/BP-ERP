<?php
declare(strict_types=1);

namespace App\Modules\Stock;

use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;

/** 재고 장부. 재고는 이 함수로만 바꾸고, 바뀔 때마다 까닭과 남은 수량을 stock_moves 에 남김 */
class Ledger
{
    /** 트랜잭션 안에서 부를 것 */
    public static function move(int $center, int $item, string $kind, int $good, int $bad, string $reason, string $refNo, int $refId): void
    {
        if ($good === 0 && $bad === 0) {
            return;
        }
        Db::query('INSERT IGNORE INTO stocks (center_id, item_id, stock_kind) VALUES (?, ?, ?)', [$center, $item, $kind]);
        $s = Db::one('SELECT good, bad FROM stocks WHERE center_id = ? AND item_id = ? AND stock_kind = ? FOR UPDATE', [$center, $item, $kind]);
        $g = (int)$s['good'] + $good;
        $b = (int)$s['bad'] + $bad;
        if ($g < 0 || $b < 0) {
            $name = Db::value('SELECT name FROM items WHERE id = ?', [$item]);
            throw new HttpException(409, "$name: 이미 나간 수량이 있어 재고가 모자랍니다. (양품 {$s['good']}, 불량 {$s['bad']})");
        }
        Db::query('UPDATE stocks SET good = ?, bad = ?, updated_at = NOW() WHERE center_id = ? AND item_id = ? AND stock_kind = ?', [$g, $b, $center, $item, $kind]);
        Db::insert('stock_moves', ['center_id' => $center, 'item_id' => $item, 'stock_kind' => $kind, 'good' => $good, 'bad' => $bad,
            'good_after' => $g, 'bad_after' => $b, 'reason' => $reason, 'ref_no' => $refNo, 'ref_id' => $refId, 'user_id' => Auth::id()]);
    }
}
