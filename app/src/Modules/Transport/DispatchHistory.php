<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Auth;
use App\Core\Db;

/** 배차 상세의 변경 이력: 처음 등록부터 차례로, 번호·코드는 이름으로 바꾸고 권한 없는 금액은 뺌 (12-30 사용자) */
class DispatchHistory
{
    private const LIMIT = 200;
    /** 사람이 볼 필요 없는 값 */
    private const SKIP = ['updated_by', 'updated_at', 'assigned_at', 'duration_min', 'sale_rate_id', 'purchase_rate_id', 'vehicle_id', 'weight_kg', 'cbm', 'waypoint_contacts', 'carrier_submitted_at',
        'origin_sido', 'origin_sigungu', 'origin_dong', 'dest_sido', 'dest_sigungu', 'dest_dong'];
    private const SALE = ['sale', 'sale_amount', 'extra_sale', 'target_amount', 'charges', 'split_basis', 'confirmed_edit'];
    private const BUY = ['purchase', 'purchase_amount', 'extra_purchase', 'haul_amount', 'haul_carrier_id', 'carrier'];
    private const MONEY = ['sale', 'sale_amount', 'extra_sale', 'target_amount', 'purchase', 'purchase_amount', 'extra_purchase', 'haul_amount'];
    private const TABLES = ['customer_id' => 'customers', 'carrier_id' => 'carriers', 'haul_carrier_id' => 'carriers', 'center_id' => 'centers'];
    private const BASES = ['pallet' => '파렛트', 'weight' => '중량', 'cbm' => 'CBM', 'fixed' => '고정 금액'];

    /** @return array<int,array{action:string,detail:?string,created_at:string,user_name:?string}> */
    public static function of(array $d): array
    {
        $rows = Db::all(
            "SELECT l.id, l.action, l.detail, l.created_at, u.name AS user_name FROM audit_logs l LEFT JOIN users u ON u.id = l.user_id
             WHERE l.entity = 'dispatch' AND l.entity_id = ? ORDER BY l.action = 'create' DESC, l.id DESC LIMIT " . self::LIMIT,
            [$d['id']]
        );
        usort($rows, fn($a, $b) => [$a['action'] !== 'create', (int)$a['id']] <=> [$b['action'] !== 'create', (int)$b['id']]);
        if (!$rows || $rows[0]['action'] !== 'create') {
            // 등록 기록이 없는 배차는 배차에 적힌 등록자·등록 시각으로
            array_unshift($rows, ['action' => 'create', 'detail' => null, 'created_at' => $d['created_at'],
                'user_name' => $d['created_by'] ? Db::value('SELECT name FROM users WHERE id = ?', [$d['created_by']]) : null]);
        }
        $sale = Auth::can('transport.amount.sale');
        $buy = Auth::can('transport.amount.purchase');
        $names = [];
        foreach ($rows as &$r) {
            unset($r['id']);
            $o = $r['detail'] ? json_decode($r['detail'], true) : null;
            if (is_array($o)) {
                $o = self::readable($o, $r['action'], $sale, $buy, $names);
                $r['detail'] = $o ? json_encode($o, JSON_UNESCAPED_UNICODE) : null;
            }
        }
        unset($r);
        return $rows;
    }

    private static function readable(array $o, string $action, bool $sale, bool $buy, array &$names): array
    {
        $drop = array_merge(self::SKIP, $sale ? [] : self::SALE, $buy ? [] : self::BUY, $sale && $buy ? [] : ['extras']);
        if ($action === 'carrier_input' && !$buy) {
            $drop[] = 'by'; // 수송협력사 이름은 매입 권한이 있어야 보임
        }
        if (isset($o['extras'])) {
            array_push($drop, 'extra_sale', 'extra_purchase'); // 추가비 내역에 같은 금액이 있음
        }
        $out = [];
        foreach (array_diff_key($o, array_flip($drop)) as $k => $v) {
            $out[$k] = is_array($v) ? array_map(fn($x) => self::word($k, $x, $names), $v) : self::word($k, $v, $names);
        }
        return $out;
    }

    private static function word(string $k, $v, array &$names)
    {
        if ($v === null || $v === '') {
            return null;
        }
        if (isset(self::TABLES[$k])) {
            $t = self::TABLES[$k];
            return $names["$t:$v"] ??= Db::value("SELECT name FROM $t WHERE id = ?", [$v]) ?: "삭제된 곳({$v}번)";
        }
        if (in_array($k, self::MONEY, true)) {
            return number_format((float)$v) . '원';
        }
        switch ($k) {
            case 'status':
                return DispatchController::STATUSES[$v] ?? ($v === 'in_transit' ? '운행중' : $v);
            case 'billing_type':
                return $v === 'company_fault' ? '당사 귀책' : '고객사 청구';
            case 'split_basis':
                return self::BASES[$v] ?? $v;
            case 'auto_done':
                return (int)$v ? '차량등록시 자동완료' : '빈칸';
            case 'load_now':
            case 'unload_now':
                return (int)$v ? '예' : '아니오';
        }
        if (is_string($v) && preg_match('/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/', $v)) {
            return substr($v, 0, 16);
        }
        return $v;
    }
}
