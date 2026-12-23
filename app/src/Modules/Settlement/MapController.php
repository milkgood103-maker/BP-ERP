<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Core\CenterController;

/**
 * 정산관리 > 매칭 관리 (12-23 사용자: 품목매칭·등록구분·배송구분이 매칭된 것을 확인하고 싶다).
 * 최근 정산에 나온 품목과 주문유형·주문상태가 지금 계약의 어느 단가·청구율에 이어지는지 고객사 전체를 모아 보여 줌.
 *  - 정산 검증과 같은 계산(Calc)으로 찾으므로, 사람이 이은 것과 이름이 같아 자동으로 찾은 것이 모두 나옴
 *  - 확정한 정산은 확정할 때의 결과를 저장해 두므로 여기서 바꿔도 금액이 그대로임. 확인 중인 정산은 열 때 다시 계산됨
 */
class MapController
{
    private const MONTHS = 12;

    public function index(Request $req): array
    {
        SettlementController::guard();
        $since = date('Y-m', strtotime(date('Y-m-01') . ' -' . (self::MONTHS - 1) . ' months'));
        $found = [];
        $centers = array_flip(CenterController::labels(true));
        foreach (Db::all('SELECT id, ym, status FROM partner_settlements WHERE ym >= ? ORDER BY ym, id', [$since]) as $s) {
            self::collect($s, $centers, $found);
        }
        $saved = [];
        foreach (Db::all("SELECT m.*, u.name AS by_name FROM settlement_maps m LEFT JOIN users u ON u.id = m.updated_by WHERE m.kind IN ('item', 'delivery')") as $m) {
            $saved["{$m['kind']}|{$m['customer_name']}|{$m['section']}|{$m['src_hash']}"] = $m;
        }
        foreach (array_diff_key($saved, $found) as $key => $m) { // 이어 두었지만 최근 정산에는 안 나온 것
            $parts = explode(' | ', $m['src']);
            $found[$key] = ['kind' => $m['kind'], 'customer' => $m['customer_name'], 'section' => $m['section'] === 'parcel' && $parts[0] === '반품' ? 'return' : $m['section'], 'src' => $m['src'],
                'data' => $m['kind'] === 'delivery' && count($parts) === 2 ? ['order_type' => $parts[0], 'status' => $parts[1]] : null, 'last' => null, 'date' => date('Y-m-d'), 'orders' => 0, 'drafts' => 0];
        }
        $contracts = SettlementController::contracts(array_values(array_unique(array_column($found, 'customer'))));
        $items = $choices = $short = [];
        foreach ($found as $key => $f) {
            $section = $f['kind'] === 'delivery' ? 'delivery' : Calc::base($f['section']);
            $usable = SettlementController::usable($contracts[$f['customer']] ?? [], $f['kind'] === 'delivery' ? 'install' : $section, $f['date']);
            foreach ($usable as $c) {
                foreach ($c['items'][$section] ?? [] as $it) {
                    $label = Calc::label($section, $it['data']);
                    if ($label !== '') {
                        $choices["{$f['customer']}|{$f['section']}"][$label] = true;
                        $short[$label] = Calc::short($section, $it['data']);
                    }
                }
            }
            $items[] = self::resolve($f, $section, $usable, $saved[$key] ?? null);
        }
        usort($items, fn($a, $b) => [$a['customer'], $a['section'], $a['src']] <=> [$b['customer'], $b['section'], $b['src']]);
        return ['items' => $items, 'choices' => (object)array_map('array_keys', $choices), 'short' => (object)$short, 'sections' => SettlementController::SECTIONS, 'since' => $since];
    }

    /** 이어 주기·바꾸기. target 이 빈칸이면 이어 둔 것을 지우고 자동으로 찾음 {kind, customer, section, src, target} */
    public function save(Request $req): array
    {
        SettlementController::guard();
        $in = $req->input();
        $kind = (string)($in['kind'] ?? '');
        $customer = (string)Input::str($in, 'customer', 100);
        $section = $kind === 'delivery' ? 'delivery' : (string)($in['section'] ?? '');
        $src = (string)Input::str($in, 'src', 500);
        $target = (string)Input::str($in, 'target', 700);
        if (!in_array($kind, ['item', 'delivery'], true) || $src === '' || ($kind === 'item' && !isset(SettlementController::SECTIONS[$section]))) {
            throw HttpException::validation(['src' => '이을 품목을 다시 골라 주세요.']);
        }
        if ($target !== '' && !in_array($target, ((array)$this->index($req)['choices'])["$customer|$section"] ?? [], true)) {
            throw HttpException::validation(['target' => '계약에 없는 항목입니다. 새로 열어 다시 골라 주세요.']);
        }
        Db::transaction(function () use ($kind, $customer, $section, $src, $target) {
            // 같은 고객사의 확인 중인 정산을 열어 둔 사람이 예전 금액으로 확정하지 않게 판 번호를 올림
            Db::query("UPDATE partner_settlements SET version = version + 1 WHERE status <> 'confirmed' AND id IN (SELECT settlement_id FROM partner_settlement_rows WHERE customer_name = ?)", [$customer]);
            SettlementController::saveMap($kind, $customer, Calc::base($section), $src, $target);
            Audit::log('settlement', 'settlement_map', 0, 'map', ['kind' => $kind, 'customer' => $customer, 'section' => $section, 'src' => $src, 'target' => $target]);
        });
        return ['ok' => true];
    }

    /** 정산 한 건의 줄에서 품목과 주문유형·상태를 모음. 뒤에 나온(최근) 줄의 내용으로 계약을 찾음 */
    private static function collect(array $s, array $centers, array &$found): void
    {
        $orders = [];
        foreach (Db::all('SELECT id, section, customer_name, order_no, data FROM partner_settlement_rows WHERE settlement_id = ? ORDER BY sort, id', [$s['id']]) as $r) {
            $data = json_decode((string)$r['data'], true) ?: [];
            $base = Calc::base($r['section']);
            if ($base === 'storage' && !isset($centers[$data['center'] ?? ''])) { // 정산 검증과 같음: 센터 등록에 없는 이름은 버림
                unset($data['center']);
            }
            $list = [];
            if ($base !== 'etc' && Calc::priced($data)) { // 기타 정산·도급비는 계약 단가가 없음
                $list[] = ['item', $r['section'], $base, Calc::source($r['section'], $data)];
            }
            if ($base === 'install' && $list) {
                $list[] = ['delivery', 'delivery', 'delivery', Calc::deliverySource($data)];
            }
            foreach ($list as [$kind, $section, $mapSection, $src]) {
                $key = "$kind|{$r['customer_name']}|$mapSection|" . SettlementController::hash($src);
                $date = $data['date'] ?? date('Y-m-t', strtotime($s['ym'] . '-01'));
                if (!isset($found[$key]) || $found[$key]['last'] < $s['ym'] || $found[$key]['date'] <= $date) {
                    $found[$key] = ['kind' => $kind, 'customer' => $r['customer_name'], 'section' => $section, 'src' => $src, 'data' => $data, 'last' => $s['ym'], 'date' => $date] + ($found[$key] ?? ['orders' => 0, 'drafts' => 0]);
                }
                $orders[$key][$r['order_no'] ?: "#{$r['id']}"] = true;
            }
        }
        foreach ($orders as $key => $set) {
            $found[$key]['orders'] += count($set);
            $found[$key]['drafts'] += (int)($s['status'] !== 'confirmed');
        }
    }

    /**
     * 지금 계약에서 이어지는 항목.
     * state: saved 직접 연결 / auto 자동 / none 연결 필요 / lost 이어 둔 항목이 계약에서 없어짐 / contract 쓸 수 있는 계약 없음
     */
    private static function resolve(array $f, string $section, array $usable, ?array $map): array
    {
        $data = $f['data'];
        $target = $map['target'] ?? null;
        $rate = $f['kind'] === 'delivery';
        $std = $rate && $data !== null ? Calc::delivery($data) : null;
        $hit = null;
        foreach ($usable as $c) {
            $list = $c['items'][$section] ?? [];
            $hit = $rate ? Calc::deliveryItem($std ?? [null, null], $list, $target) : Calc::match($section, $data ?? [], $list, $target);
            if ($hit) {
                break;
            }
        }
        $label = $hit ? Calc::label($section, $hit['data']) : null;
        $plain = $rate && !$hit && $std === ['설치', '배송완료']; // 계약에 청구율이 없으면 설치·배송완료는 100%
        return ['kind' => $f['kind'], 'customer' => $f['customer'], 'section' => $f['section'], 'src' => $f['src'], 'data' => (object)array_intersect_key($data ?? [], array_flip(['item', 'item_code', 'type', 'order_type', 'status'])),
            'std' => $std, 'target' => $label, 'price' => $hit ? Calc::prices($section, $hit) : ($plain && $usable ? [['', 100.0]] : []),
            'state' => match (true) {
                !$usable => 'contract',
                $target !== null && $label === $target => 'saved',
                $target !== null => 'lost',
                $hit !== null || $plain => 'auto',
                default => 'none',
            },
            'saved' => $target, 'by' => $map['by_name'] ?? null, 'at' => $map['updated_at'] ?? null, 'last' => $f['last'], 'orders' => $f['orders'], 'drafts' => $f['drafts']];
    }
}
