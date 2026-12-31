<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/**
 * 고정비 단가를 협력사 견적과 비교 (12-31 사용자, 167). 어느 견적과 맞는지는 화면(fixed-quotes.js)이 정하고, 여기서는 견적 단가와 직원이 고른 것만 줌.
 * 견적 단가는 원가라 fixed.view 말고 quote.cost 도 있어야 함
 */
class FixedQuotes
{
    /** 미채택이 아닌 견적 줄 전부. price 는 부가세 별도로 맞춘 값, mine = 이 업체(같은 사업자번호나 상호명으로 약칭만 다른 거래처 포함)의 견적 */
    public function index(Request $req): array
    {
        self::guard();
        $pid = (int)$req->query('partner_id', 0);
        $me = Db::one('SELECT id, name, short_name, biz_no FROM partners WHERE id = ?', [$pid]) ?? throw new HttpException(404, '거래처가 없습니다.');
        $names = array_filter([self::plain($me['name']), self::plain($me['short_name'])], 'strlen');
        $items = [];
        foreach (Db::all("SELECT i.id, i.quote_id, i.category, i.item, i.spec, i.price_kind, i.unit, i.price, i.note, v.vat_included, v.quote_date, v.valid_until, v.status, v.vendor_partner_id, v.vendor_name,
                COALESCE(NULLIF(p.short_name, ''), p.name, v.vendor_name) AS vendor, p.name AS full_name, p.biz_no
            FROM vendor_quote_items i JOIN vendor_quotes v ON v.id = i.quote_id LEFT JOIN partners p ON p.id = v.vendor_partner_id
            WHERE i.price IS NOT NULL AND v.status <> 'rejected' ORDER BY v.quote_date DESC, v.id DESC, i.sort LIMIT 5000") as $r) {
            $mine = (int)$r['vendor_partner_id'] === $pid || ($me['biz_no'] && $me['biz_no'] === $r['biz_no'])
                || in_array(self::plain($r['full_name'] ?? $r['vendor_name']), $names, true);
            // own = 바로 이 거래처의 견적. 한 회사를 KPP_파레트·KPP_지게차 처럼 나눠 등록하면 사업자번호가 같아 mine 은 둘 다 참 (12-31 사용자)
            $own = $r['vendor_partner_id'] ? (int)$r['vendor_partner_id'] === $pid : self::plain($r['vendor_name']) === self::plain($me['short_name'] ?: $me['name']);
            $items[] = ['id' => (int)$r['id'], 'quote_id' => (int)$r['quote_id'], 'ref' => self::ref($r), 'mine' => $mine, 'own' => $own, 'vat_included' => (int)$r['vat_included'],
                'price' => $r['vat_included'] ? (int)round($r['price'] / 1.1) : $r['price'] + 0] + array_intersect_key($r, array_flip(['vendor', 'category', 'item', 'spec', 'price_kind', 'unit', 'note', 'quote_date', 'valid_until', 'status']));
        }
        return ['items' => $items] + $this->links($pid);
    }

    /** {partner_id, line_key, item_id: 견적 줄 / 0 비교 안 함 / null 다시 자동으로}. 단가를 고치는 것이 아니라 확정한 달에서도 고를 수 있음 */
    public function save(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $pid = (int)($in['partner_id'] ?? 0);
        $key = (string)Input::str($in, 'line_key', 1000);
        if ($key === '' || mb_strlen($key) > 160 || !Db::value('SELECT 1 FROM partners WHERE id = ?', [$pid])) {
            throw new HttpException(422, '비교할 품목을 다시 골라 주세요.');
        }
        $id = Input::int($in, 'item_id');
        $ref = '';
        if ($id) {
            $r = Db::one('SELECT i.category, i.item, i.spec, i.price_kind, i.unit, v.vendor_partner_id, v.vendor_name FROM vendor_quote_items i JOIN vendor_quotes v ON v.id = i.quote_id WHERE i.id = ?', [$id])
                ?? throw new HttpException(409, '그 사이 견적이 바뀌었습니다. 창을 닫았다가 다시 골라 주세요.');
            $ref = self::ref($r);
        }
        if ($id === null) {
            Db::query('DELETE FROM fixed_cost_quotes WHERE partner_id = ? AND line_key = ?', [$pid, $key]);
        } else {
            Db::query('INSERT INTO fixed_cost_quotes (partner_id, line_key, quote_ref, updated_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE quote_ref = VALUES(quote_ref), updated_by = VALUES(updated_by)', [$pid, $key, $ref, Auth::id()]);
        }
        Audit::log('settlement', 'fixed_quote', $pid, 'update', ['line' => $key, 'quote_item' => $id]);
        return $this->links($pid);
    }

    private function links(int $pid): array
    {
        return ['links' => (object)array_column(Db::all('SELECT line_key, quote_ref FROM fixed_cost_quotes WHERE partner_id = ?', [$pid]), 'quote_ref', 'line_key')];
    }

    /** 카테고리(170)는 있을 때만 넣어, 전에 골라 둔 견적의 표시가 바뀌지 않게 함 */
    private static function ref(array $r): string
    {
        $who = $r['vendor_partner_id'] ? '#' . (int)$r['vendor_partner_id'] : self::plain($r['vendor_name']);
        return md5(implode('|', [$who, ...array_map(fn($k) => mb_strtolower(preg_replace('/\s+/u', '', (string)$r[$k])), ['category', 'item', 'spec', 'unit', ...((string)$r['price_kind'] === '' ? [] : ['price_kind'])])]));
    }

    private static function plain(?string $s): string
    {
        return preg_replace('/\s+|\(주\)|㈜|주식회사/u', '', mb_strtolower((string)$s));
    }

    private static function guard(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        Auth::require('quote.cost');
    }
}
