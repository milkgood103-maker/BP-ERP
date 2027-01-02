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
        $byType = array_flip(array_column(Db::all("SELECT customer_name FROM settlement_maps WHERE kind = 'bytype' AND target = '1'"), 'customer_name'));
        foreach (Db::all('SELECT id, ym, status, partner_name FROM partner_settlements WHERE ym >= ? ORDER BY ym, id', [$since]) as $s) {
            self::collect($s, $centers, $byType, $found);
        }
        $saved = [];
        foreach (Db::all("SELECT m.*, u.name AS by_name FROM settlement_maps m LEFT JOIN users u ON u.id = m.updated_by WHERE m.kind IN ('item', 'delivery', 'bytype')") as $m) {
            $saved["{$m['kind']}|{$m['customer_name']}|{$m['section']}|{$m['src_hash']}"] = $m;
        }
        foreach (array_diff_key($saved, array_flip(array_column($found, 'map'))) as $key => $m) { // 이어 두었지만 최근 정산에는 안 나온 것
            if ($m['kind'] === 'bytype') {
                continue;
            }
            $parts = explode(' | ', $m['src']);
            $found[$key] = ['map' => $key, 'kind' => $m['kind'], 'customer' => $m['customer_name'], 'section' => $m['section'] === 'parcel' && $parts[0] === '반품' ? 'return' : $m['section'], 'src' => $m['src'],
                'data' => $m['kind'] === 'delivery' && count($parts) === 2 ? ['order_type' => $parts[0], 'status' => $parts[1]] : null, 'last' => null, 'date' => date('Y-m-d'), 'orders' => 0, 'drafts' => 0];
        }
        $contracts = SettlementController::contracts(array_values(array_unique(array_column($found, 'customer'))));
        $items = $choices = $short = [];
        $pallets = SettlementController::pallets();
        foreach ($found as $f) {
            $section = $f['kind'] === 'delivery' ? 'delivery' : Calc::base($f['section']);
            $usable = SettlementController::usable($contracts[$f['customer']] ?? [], $f['kind'] === 'delivery' ? 'install' : $section, $f['date']);
            foreach ($usable as $c) {
                foreach ($c['items'][$section] ?? [] as $n => $it) {
                    $data = Calc::splits($section) ? array_diff_key($it['data'], Calc::SPLITS) : $it['data'];
                    $label = $f['kind'] === 'delivery' ? Calc::label($section, $data) : Calc::baseLabel($section, $data);
                    if ($label !== '') {
                        $choices[$at = "{$f['customer']}|{$f['section']}"][$label] = true;
                        $facts[$at][$label]["{$c['id']}-$n"] = $it;
                        $short[$label] = Calc::splits($section) ? $label : Calc::short($section, $data);
                    }
                }
            }
            if ($section === 'parcel' && $usable) {
                $names[$f['customer']] ??= Calc::gradeNames($usable[0]['items']['parcel'] ?? []);
            }
            $items[] = self::resolve($f, $section, $usable, $saved[$f['map']] ?? $saved[$f['old'] ?? ''] ?? null, $pallets[$f['customer']] ?? []);
        }
        usort($items, fn($a, $b) => [$a['customer'], $a['section'], $a['src'], $a['data']->item_code ?? ''] <=> [$b['customer'], $b['section'], $b['src'], $b['data']->item_code ?? '']);
        return ['items' => $items, 'choices' => (object)array_map('array_keys', $choices), 'choice_info' => SettlementController::choiceInfo($facts ?? []), 'short' => (object)$short, 'names' => (object)($names ?? []), 'sections' => SettlementController::SECTIONS, 'since' => $since];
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
            self::touchDrafts($customer);
            SettlementController::saveMap($kind, $customer, Calc::base($section), $src, $target);
            Audit::log('settlement', 'settlement_map', 0, 'map', ['kind' => $kind, 'customer' => $customer, 'section' => $section, 'src' => $src, 'target' => $target]);
        });
        return ['ok' => true];
    }

    /** 보관비 품목의 파렛트 적재 기준 (12-23 사용자: 보관비 연결은 파레트 적재량을 넣을 수 있어야). 정산 검증의 [보관 적재 기준]과 같은 값 {customer, center, item_code, item, per_plt, area} */
    public function pallet(Request $req): array
    {
        SettlementController::guard();
        $in = $req->input();
        $customer = (string)Input::str($in, 'customer', 100);
        $save = SettlementController::palletInput([$in]);
        if (!Db::value("SELECT id FROM partner_settlement_rows WHERE customer_name = ? AND section = 'storage' LIMIT 1", [$customer])) {
            throw HttpException::validation(['customer' => '보관비 정산이 없는 고객사입니다.']);
        }
        Db::transaction(function () use ($customer, $save) {
            self::touchDrafts($customer);
            SettlementController::savePallets($customer, $save);
            Audit::log('settlement', 'settlement_map', 0, 'storage_items', ['customer' => $customer, 'items' => array_values($save)]);
        });
        return ['ok' => true];
    }

    /** 세트·배송·등급구분 규칙 (12-24 사용자: 고객명·배송메세지·기사메모에 적힌 말로 구분을 정함). 고객사와 카테고리마다 따로 ?customer=&section= */
    public function words(Request $req): array
    {
        SettlementController::guard();
        $customer = (string)trim((string)$req->query('customer', ''));
        $section = Calc::base((string)$req->query('section', ''));
        $items = array_merge([], ...array_map(fn($c) => $c['items'][$section] ?? [], SettlementController::contracts([$customer])[$customer] ?? []));
        $keys = [];
        foreach (Calc::splits($section) ? Calc::SPLITS : [] as $k => $label) {
            $all = Calc::splitValues($items, $k);
            if (count($all) < 2) {
                continue;
            }
            $values = [];
            foreach (array_diff_key($all, ['' => 1]) as $v) {
                $rule = json_decode((string)self::rule('word', $customer, $section, Calc::wordSource($k, $v)), true);
                $values[] = ['value' => $v, 'in' => $rule['in'] ?? [], 'words' => $rule['words'] ?? []];
            }
            $keys[] = ['key' => $k, 'label' => $label, 'values' => $values, 'none' => self::rule('wordnone', $customer, $section, $k)];
        }
        return ['customer' => $customer, 'section' => $section, 'keys' => $keys, 'fields' => Calc::WORD_FIELDS];
    }

    /** {customer, section, keys: [{key, none, values: [{value, in[], words[]}]}]}. 말을 비우면 그 규칙을 지움. none: '' 확인할 주문으로 / '-' 일반 / 구분 값 */
    public function saveWords(Request $req): array
    {
        SettlementController::guard();
        $in = $req->input();
        $customer = (string)Input::str($in, 'customer', 100);
        $section = Calc::base((string)($in['section'] ?? ''));
        $save = [];
        foreach (is_array($in['keys'] ?? null) ? $in['keys'] : [] as $k) {
            $key = (string)($k['key'] ?? '');
            if (!isset(Calc::SPLITS[$key]) || !Calc::splits($section) || $customer === '') {
                throw HttpException::validation(['keys' => '구분을 다시 골라 주세요.']);
            }
            foreach (is_array($k['values'] ?? null) ? $k['values'] : [] as $v) {
                $value = trim((string)($v['value'] ?? ''));
                $words = array_values(array_unique(array_filter(array_map(fn($w) => is_string($w) ? trim($w) : '', is_array($v['words'] ?? null) ? $v['words'] : []), 'strlen')));
                $fields = array_values(array_intersect(array_keys(Calc::WORD_FIELDS), is_array($v['in'] ?? null) ? $v['in'] : []));
                $json = json_encode(['in' => $fields, 'words' => $words], JSON_UNESCAPED_UNICODE);
                if ($value === '' || mb_strlen($value) > 100 || mb_strlen($json) > 700) {
                    throw HttpException::validation(['words' => '찾을 말이 너무 많습니다. 줄여서 적어 주세요.']);
                }
                if ($words && !$fields) {
                    throw HttpException::validation(['words' => "\"$value\"을(를) 찾아볼 칸을 하나 이상 고르세요."]);
                }
                $save[] = ['word', Calc::wordSource($key, $value), $words ? $json : ''];
            }
            $none = (string)Input::str($k, 'none', 100);
            $ruled = array_column(array_filter(is_array($k['values'] ?? null) ? $k['values'] : [], fn($v) => array_filter((array)($v['words'] ?? []), fn($w) => is_string($w) && trim($w) !== '')), 'value');
            if ($none !== '' && Calc::uselessNone($none, $ruled)) {
                throw HttpException::validation(['none' => "말이 있어도 없어도 모두 \"$none\"이 됩니다. 찾을 말이 하나도 없는 주문은 \"일반 단가로 계산\"이나 다른 구분을 골라 주세요."]);
            }
            $save[] = ['wordnone', $key, $none];
        }
        Db::transaction(function () use ($customer, $section, $save) {
            self::touchDrafts($customer);
            foreach ($save as [$kind, $src, $target]) {
                SettlementController::saveMap($kind, $customer, $section, $src, $target);
            }
            Audit::log('settlement', 'settlement_map', 0, 'words', ['customer' => $customer, 'section' => $section, 'rules' => $save]);
        });
        return ['ok' => true];
    }

    private static function rule(string $kind, string $customer, string $section, string $src): ?string
    {
        $v = Db::value('SELECT target FROM settlement_maps WHERE kind = ? AND customer_name = ? AND section = ? AND src_hash = ?', [$kind, $customer, $section, SettlementController::hash($src)]);
        return $v === null || $v === false ? null : (string)$v;
    }

    /** 같은 고객사의 확인 중인 정산을 열어 둔 사람이 예전 금액으로 확정하지 않게 판 번호를 올림 */
    private static function touchDrafts(string $customer): void
    {
        Db::query("UPDATE partner_settlements SET version = version + 1 WHERE status <> 'confirmed' AND id IN (SELECT settlement_id FROM partner_settlement_rows WHERE customer_name = ?)", [$customer]);
    }

    /** 정산 한 건의 줄에서 품목과 주문유형·상태를 모음. 뒤에 나온(최근) 줄의 내용으로 계약을 찾음 */
    private static function collect(array $s, array $centers, array $byType, array &$found): void
    {
        $orders = [];
        foreach (Db::all('SELECT id, section, customer_name, order_no, data FROM partner_settlement_rows WHERE settlement_id = ? ORDER BY sort, id', [$s['id']]) as $r) {
            $data = json_decode((string)$r['data'], true) ?: [];
            $base = Calc::base($r['section']);
            if ($base === 'parcel' && !isset($data['carrier']) && !isset($data['side']) && Calc::parcelType($s['partner_name'], null)) { // 정산 검증과 같음
                $data = ['carrier' => $s['partner_name'], 'no_carrier' => 1] + $data;
            }
            if ($base === 'parcel' && isset($byType[$r['customer_name']])) {
                $data['by_type'] = true;
            }
            if ($base === 'storage' && !isset($centers[$data['center'] ?? ''])) { // 정산 검증과 같음: 센터 등록에 없는 이름은 버림
                unset($data['center']);
            }
            $list = [];
            if ($base !== 'etc' && Calc::priced($data) && !isset($data['base'])) { // 정산등급을 직접 고른 주문은 매칭과 따로. 기타 정산·도급비는 계약 단가가 없음
                $list[] = ['item', $r['section'], $base, Calc::source($r['section'], $data), $base === 'transport' && isset($data['via']) ? Calc::source($r['section'], array_diff_key($data, ['via' => 1])) : Calc::source($r['section'], $data, true)]; // 운송은 경유지를 저장하기 전에 이어 둔 것
            }
            if ($base === 'install' && $list) {
                $list[] = ['delivery', 'delivery', 'delivery', Calc::deliverySource($data)];
            }
            foreach ($list as $one) {
                [$kind, $section, $mapSection, $src] = $one;
                $key = $map = "$kind|{$r['customer_name']}|$mapSection|" . SettlementController::hash($src);
                if ($base === 'storage' && Calc::noClaim($data)) { // 적재 기준은 품목코드마다라, 이름이 같아도 코드가 다르면 따로 보여 줌
                    $key .= '|' . SettlementController::storageHash($data['item_code'] ?? null, $data['item'] ?? null);
                }
                $date = $data['date'] ?? date('Y-m-t', strtotime($s['ym'] . '-01'));
                if (!isset($found[$key]) || $found[$key]['last'] < $s['ym'] || $found[$key]['date'] <= $date) {
                    $found[$key] = ['map' => $map, 'kind' => $kind, 'customer' => $r['customer_name'], 'section' => $section, 'src' => $src, 'data' => $data, 'last' => $s['ym'], 'date' => $date, 'old' => "$kind|{$r['customer_name']}|$mapSection|" . SettlementController::hash($one[4] ?? $src)] + ($found[$key] ?? ['orders' => 0, 'drafts' => 0]);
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
    private static function resolve(array $f, string $section, array $usable, ?array $map, array $pallets): array
    {
        $data = $f['data'];
        $target = $map['target'] ?? null;
        $rate = $f['kind'] === 'delivery';
        $std = $rate && $data !== null ? Calc::delivery($data) : null;
        $hit = null;
        $list = [];
        foreach ($usable as $c) {
            $list = $c['items'][$section] ?? [];
            $hit = $rate ? Calc::deliveryItem($std ?? [null, null], $list, $target) : Calc::match($section, $data ?? [], $list, $target);
            if ($hit) {
                break;
            }
        }
        $twin = $hit && $section === 'transport' && Calc::pick($section, $data ?? [], $list, $hit, fn() => null)['twin']; // 단가가 다른 줄이 겹치면 첫 줄 단가를 보이지 않음
        $label = $hit ? Calc::baseLabel($section, $hit['data']) : null;
        $kinds = []; // 같은 항목이 세트·배송·등급구분으로 나뉘어 있으면 구분마다의 단가
        foreach ($hit && Calc::splits($section) ? $list : [] as $it) {
            if (Calc::baseLabel($section, $it['data']) === $label) {
                $kinds[] = ['name' => implode(' · ', array_filter(array_map(fn($k) => trim((string)($it['data'][$k] ?? '')), array_keys(Calc::SPLITS)), 'strlen')), 'price' => Calc::prices($section, $it)];
            }
        }
        $plain = $rate && !$hit && $std === ['설치', '배송완료']; // 계약에 청구율이 없으면 설치·배송완료는 100%
        $pallet = null;
        if ($section === 'storage' && $data !== null && Calc::noClaim($data)) { // 재고 수량으로 계산하는 보관비
            $p = SettlementController::withPallet($data, $pallets);
            $unit = $hit ? (Calc::isDaily($hit['data']) ? 'PLT' : Calc::storageQty([], $hit['data'])['unit']) : ($list && !array_filter($list, fn($it) => Calc::needsArea($it['data'])) ? 'PLT' : '평'); // 일별 파레트도 적재량만 있으면 됨
            $area = $hit['data']['area'] ?? null; // 계약의 반영평수. 품목에 따로 적은 평수가 없을 때 씀
            $pallet = ['per_plt' => $p['per_plt'] ?? null, 'area' => $p['area'] ?? null, 'contract_area' => $area, 'unit' => $unit, 'missing' => $unit !== '개' && (empty($p['per_plt']) || ($unit === '평' && empty($p['area']) && empty($area)))];
        }
        return ['pallet' => $pallet, 'kind' => $f['kind'], 'customer' => $f['customer'], 'section' => $f['section'], 'src' => $f['src'], 'data' => (object)array_intersect_key($data ?? [], array_flip(['item', 'item_code', 'type', 'order_type', 'status', 'center'])),
            'std' => $std, 'target' => $label, 'kinds' => count($kinds) > 1 ? $kinds : [], 'price' => $twin ? [] : ($hit ? Calc::prices($section, $hit) : ($plain && $usable ? [['', 100.0]] : [])),
            'state' => match (true) {
                !$usable => 'contract',
                $target !== null && ($label === $target || ($hit && $section === 'transport' && Calc::label($section, array_diff_key($hit['data'], ['from' => 1, 'via' => 1])) === $target) || in_array($target, array_merge([], ...array_map(fn($it) => Calc::oldLabels($section, $it['data']), $list)), true)) => 'saved', // 예전 이름으로 이어 둔 것
                $target !== null => 'lost',
                $hit !== null || $plain => 'auto',
                default => 'none',
            },
            'saved' => $target, 'by' => $map['by_name'] ?? null, 'at' => $map['updated_at'] ?? null, 'last' => $f['last'], 'orders' => $f['orders'], 'drafts' => $f['drafts']];
    }
}
