<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;

/**
 * 정산서의 입출고비 세부 시트에 더 넣을 주문 정보 칸 (2027-01-02 사용자). 처음에는 아무것도 더하지 않고, 고객사마다 고객사 정산서와 협력사 정산서를 따로 기억.
 * 연락처와 주소는 암호문으로 저장되어 있어 고른 문서에서만 풀고, 본 기록을 남김
 */
final class DocColumns
{
    /** 칸 => 머리글. 시트에는 이 순서로 나감 */
    public const ALL = ['reg_date' => '주문수집일', 'fix_date' => '확정일', 'date' => '배송일', 'order_no' => '주문번호', 'order_no2' => '오더번호', 'reg_kind' => '등록구분', 'ship_kind' => '배송구분', 'mall' => '쇼핑몰', 'status' => '상태', 'recipient' => '수취인', 'phone' => '연락처', 'address' => '주소', 'ship_by' => '배송사', 'driver' => '배송기사', 'msg' => '요구사항', 'memo' => '기사메모'];

    /** @return string[] 고른 칸 */
    public static function of(string $customer, string $role): array
    {
        $cols = (string)Db::value('SELECT cols FROM settlement_doc_columns WHERE customer_name = ? AND party_role = ?', [$customer, $role]);
        return array_values(array_intersect(array_keys(self::ALL), explode(',', $cols)));
    }

    public static function save(string $customer, string $role, mixed $cols): void
    {
        $cols = is_array($cols) ? array_values(array_intersect(array_keys(self::ALL), array_filter($cols, 'is_string'))) : throw HttpException::validation(['cols' => '정산서에 넣을 칸을 골라 주세요.']);
        $was = self::of($customer, $role);
        if ($was === $cols) {
            return;
        }
        Db::query('INSERT INTO settlement_doc_columns (customer_name, party_role, cols, updated_by) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE cols = VALUES(cols), updated_by = VALUES(updated_by)', [$customer, $role, implode(',', $cols), Auth::id()]);
        Audit::log('settlement', 'doc_columns', null, 'update', ['customer' => $customer, 'role' => $role, 'from' => $was, 'to' => $cols]);
    }

    /** 저장된 줄에서 이 시트에 쓸 수 있는 값 (암호문 포함). fill 로 고른 칸만 남긴 뒤에만 화면으로 보냄 */
    public static function raw(array $data): array
    {
        return array_intersect_key($data, self::ALL + ['addr' => 1, 'priv' => 1]);
    }

    /** 세부 내역의 more 를 고른 칸의 값만으로 @param array<int,array> $rows */
    public static function fill(array $rows, array $cols, string $customer, string $role): array
    {
        $open = array_intersect($cols, ['phone', 'address']) && array_filter($rows, fn($r) => isset($r['more']['priv']));
        if ($open) {
            Audit::log('settlement', 'doc_columns', null, 'view_private', ['customer' => $customer, 'role' => $role, 'rows' => count($rows)]);
        }
        foreach ($rows as &$r) {
            $d = $r['more'] ?? [];
            $r['more'] = (object)array_intersect_key(($open ? SettlementController::openOrder($d) : []) + array_diff_key(['address' => $d['addr'] ?? $d['address'] ?? null] + $d, ['priv' => 1, 'addr' => 1]), array_flip($cols));
        }
        return $rows;
    }
}
