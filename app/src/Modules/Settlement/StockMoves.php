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
 * 보관료를 파일 없이 계산 (2027-01-02 사용자 "전월재고 수량에서 입고와 출고건을 계산해서 산출해야해 그래서 올릴파일이 없어").
 * 전월재고에서 시작해 날마다 전일재고 + 입고 − 출고 = 당일재고. 입고·출고는 그 달 입출고비 정산에 올린 줄, 전월재고는 지난달 보관비 정산의 월말 재고이고 처음 한 번만 사람이 적음.
 * 만든 줄은 파일을 올린 것과 같은 모양(data.daily)이고 data.moves = 1. 재고로 세는 줄: 제외하지 않은 줄 모두. 상태가 취소·보류인 줄은 움직이지 않은 것이라 뺌(글로벌심층수 12월 월말 재고와 맞음). 오출고 회송은 청구는 0원이어도 재고는 늘어남
 */
final class StockMoves
{
    private const FILE = '전월재고 + 입고 − 출고';

    /** 입고인지 출고인지: 보관료 화면에서 정한 것(stock_way) → 올릴 때 고른 것 → 구분·내역에 적힌 말 → 시트 이름 → 파일 이름. 모르면 null (짐작하지 않고 화면에 보임) */
    public static function way(array $d, string $file = ''): ?string
    {
        foreach ([...array_map(fn($k) => $d[$k] ?? '', ['stock_way', 'inout', 'kind', 'type', 'sheet']), $file] as $v) {
            $t = preg_replace('#입[·./,]?출고#u', '', Calc::squash($v)); // "입출고"는 어느 쪽도 아님
            $in = str_contains($t, '입고');
            if ($in !== str_contains($t, '출고')) {
                return $in ? '입고' : '출고';
            }
        }
        return null;
    }

    /**
     * 품목마다 날마다의 입고·출고. 출고 자료에는 품목코드가 없기도 해서, 그 품목명의 코드가 하나뿐이면 같은 품목으로 봄. 둘 이상이면 짐작하지 않고 따로 둠
     * @param array $stocks 재고를 아는 품목 [{item_code, item, …}] @param array $moves 입출고비 줄의 data @param array $names 코드와 이름만 참고할 품목. 파일에 품목명이 없으면 같은 코드의 이름을 씀
     * @return array{items:array<string,array>,bad:array<string,int>,left:array} left = 일자가 없거나 이 달이 아니거나 수량·품목이 없어 빠진 줄. 품목 => {item_code, item, by: {일자: [입고, 출고]}, from: $stocks 의 순번들}
     */
    public static function items(array $stocks, array $moves, array $names, string $ym, int $days): array
    {
        $codes = [];
        foreach ([...$stocks, ...$moves, ...$names] as $d) {
            if (($c = Calc::squash($d['item_code'] ?? '')) !== '' && ($n = Calc::squash($d['item'] ?? '')) !== '') {
                $codes[$n][$c] = (string)$d['item_code'];
            }
        }
        $items = [];
        $left = [];
        $bad = ['way' => 0, 'blank' => 0, 'date' => 0, 'qty' => 0, 'item' => 0];
        $put = function (array $d) use (&$items, $codes): ?string {
            $n = Calc::squash($d['item'] ?? '');
            $code = Calc::squash($d['item_code'] ?? '') !== '' ? (string)$d['item_code'] : (count($codes[$n] ?? []) === 1 ? reset($codes[$n]) : '');
            if ($code === '' && $n === '') {
                return null;
            }
            $key = $code !== '' ? 'c:' . Calc::squash($code) : "n:$n";
            $items[$key] ??= ['item_code' => $code, 'item' => '', 'by' => [], 'from' => []];
            $items[$key]['item'] = $items[$key]['item'] ?: (string)($d['item'] ?? '');
            return $key;
        };
        foreach ($stocks as $i => $d) {
            if (($key = $put($d)) !== null) {
                $items[$key]['from'][] = $i;
            }
        }
        foreach ($moves as $d) {
            $way = self::way($d);
            $day = (string)($d['date'] ?? '');
            $why = $way === null ? 'way' : (!is_numeric($d['qty'] ?? null) ? 'qty' : ($day === '' ? 'blank' : (substr($day, 0, 7) !== $ym || (int)substr($day, 8) > $days ? 'date' : null)));
            $key = $why ? null : $put($d);
            if ($key === null) {
                $bad[$why ?? 'item']++;
                if ($why !== 'way') {
                    $left[] = ['why' => $why ?? 'item', 'way' => $way, 'date' => $day, 'item' => (string)($d['item'] ?? $d['item_code'] ?? ''), 'qty' => is_numeric($d['qty'] ?? null) ? (float)$d['qty'] : null];
                }
                continue;
            }
            $items[$key]['by'][$day] ??= [0.0, 0.0];
            $items[$key]['by'][$day][$way === '입고' ? 0 : 1] += (float)$d['qty'];
            $items[$key]['per'] ??= ($d['per_plt'] ?? 0) > 0 ? (float)$d['per_plt'] : null; // 입출고비 파일에 적힌 적재량
        }
        $known = [];
        foreach ([...$moves, ...$names] as $d) { // 품목명 없이 코드만 적힌 품목 (2027-01-02 사용자 "품목명이 안나오는 건 머지"). 앞에 있는 이름이 먼저
            if (trim((string)($d['item'] ?? '')) !== '' && ($c = Calc::squash($d['item_code'] ?? '')) !== '') {
                $known[$c] ??= (string)$d['item'];
            }
        }
        foreach ($items as &$x) {
            $x['item'] = $x['item'] !== '' ? $x['item'] : ($known[Calc::squash($x['item_code'])] ?? '');
        }
        unset($x);
        return ['items' => $items, 'bad' => array_filter($bad), 'left' => $left];
    }

    /** 전월재고와 날마다의 입고·출고 → [[일자, 전일재고, 입고, 출고, 당일재고], …] 1일부터 $days 일까지 */
    public static function daily(float $open, array $by, string $ym, int $days): array
    {
        $out = [];
        for ($i = 1; $i <= $days; $i++) {
            $day = sprintf('%s-%02d', $ym, $i);
            [$in, $ship] = $by[$day] ?? [0.0, 0.0];
            $close = round($open + $in - $ship, 2) + 0;
            $out[] = [$day, round($open, 2) + 0, round($in, 2) + 0, round($ship, 2) + 0, $close];
            $open = $close;
        }
        return $out;
    }

    /** 그 달의 며칠까지 계산하는지: 지난달은 말일, 이번 달은 오늘, 다음 달부터는 0 */
    public static function days(string $ym, string $today): int
    {
        return $ym < substr($today, 0, 7) ? (int)date('t', strtotime("$ym-01")) : ($ym === substr($today, 0, 7) ? (int)substr($today, 8, 2) : 0);
    }

    /** 미리 보기 ?ym&customer */
    public function preview(Request $req): array
    {
        SettlementController::guard();
        return self::look(SettlementController::ym($req->query('ym')), (string)$req->query('customer'));
    }

    private static function look(string $ym, string $customer): array
    {
        $days = self::days($ym, date('Y-m-d'));
        [$moves, $sources] = self::moves($ym, $customer);
        $prevYm = date('Y-m', strtotime("$ym-01 -1 month"));
        $prev = self::stored($prevYm, $customer);
        $now = self::stored($ym, $customer);
        $made = array_values(array_filter($now, fn($r) => !empty($r['data']['moves'])));
        $stocks = array_map(fn($r) => $r['data'], [...$made, ...$prev]);
        $r = self::items($stocks, $moves, self::names($customer), $ym, $days);
        $center = $made[0]['data']['center'] ?? SettlementController::lastCenter($customer);
        $pallets = SettlementController::pallets()[$customer] ?? [];
        [$method, $lines, $contract] = self::lines($customer, $ym);
        $items = [];
        foreach ($r['items'] as $x) {
            $mine = array_map(fn($i) => $stocks[$i], array_filter($x['from'], fn($i) => $i < count($made)));
            $last = array_map(fn($i) => $stocks[$i], array_filter($x['from'], fn($i) => $i >= count($made)));
            $was = $last ? array_sum(array_map(fn($d) => (float)($d['stock'] ?? 0), $last)) : ($prev ? 0.0 : null);
            $d = reset($mine) ?: (reset($last) ?: []);
            $open = $mine ? (float)$mine[array_key_first($mine)]['daily'][0][1] : $was;
            if (!$x['by'] && !$mine && !$open) { // 지난달에 모두 나간 품목
                continue;
            }
            $known = SettlementController::withPallet(['item_code' => $x['item_code'], 'item' => $x['item'], 'center' => $center] + array_intersect_key($d, ['per_plt' => 1, 'factor' => 1]), $pallets);
            $items[] = ['item_code' => $x['item_code'], 'item' => $x['item'], 'by' => (object)$x['by'], 'open' => $open, 'last' => $was,
                'per_plt' => $known['per_plt'] ?? $x['per'] ?? null, 'factor' => $known['factor'] ?? null,
                'price' => isset($d['plt_fee']) ? round($d['plt_fee'] * ($d['file_factor'] ?? 1), 2) : (count($lines) > 1 && !empty($known['factor']) ? self::times($lines, (float)$known['factor']) : null)];
        }
        $s = $made ? $made[0]['settlement'] : null;
        return ['days' => $days, 'month_days' => (int)date('t', strtotime("$ym-01")), 'sources' => $sources, 'bad' => (object)$r['bad'], 'left' => array_slice($r['left'], 0, 100), 'items' => $items, 'prev' => $prev ? $prevYm : null, 'center' => $center, 'centers' => CenterController::labels(),
            'method' => $method, 'contract' => $contract, 'lines' => $lines, 'made' => $s, 'other' => count($now) > count($made)];
    }

    /** 가장 싼 단가의 몇 배인 단가 (전에 청구 배수로 적어 둔 품목) */
    private static function times(array $lines, float $factor): ?float
    {
        $min = min(array_column($lines, 'price'));
        foreach ($lines as $l) {
            if (abs($l['price'] - $min * $factor) < 0.01) {
                return $l['price'];
            }
        }
        return null;
    }

    /** 그 달 입출고비 정산의 줄. 정산에서 제외한 줄은 뺌 @return array{0:array,1:array} [줄의 data, 정산마다 건수] */
    private static function moves(string $ym, string $customer): array
    {
        $rows = $from = [];
        foreach (Db::all("SELECT r.data, s.id, s.file_name FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE s.ym = ? AND r.customer_name = ? AND r.section = 'handling' AND COALESCE(r.resolve_as, '') <> 'exclude' ORDER BY s.id, r.sort", [$ym, $customer]) as $r) {
            $d = json_decode($r['data'], true) ?: [];
            $own = self::way(array_diff_key($d, ['stock_way' => 1]));
            $way = self::way($d, (string)$r['file_name']);
            $from[$r['id']] ??= ['id' => (int)$r['id'], 'file' => $r['file_name'], 'in' => 0, 'out' => 0, 'none' => 0, 'blank' => 0, 'by_file' => 0, 'by_hand' => 0, 'vague' => 0, 'held' => 0];
            $s = &$from[$r['id']];
            if (Calc::held($d)) {
                $s['held']++;
                unset($s);
                continue;
            }
            $s[['입고' => 'in', '출고' => 'out'][$way ?? ''] ?? 'none']++;
            $s['blank'] += ($d['date'] ?? '') === '' && is_numeric($d['qty'] ?? null) ? 1 : 0;
            $s['by_hand'] += isset($d['stock_way']) ? 1 : 0;
            $s['by_file'] += $own === null && $way !== null && !isset($d['stock_way']) ? 1 : 0; // 파일 이름으로 정한 줄
            $s['vague'] += $own === null ? 1 : 0; // 자료에 입고·출고가 적혀 있지 않은 줄
            unset($s);
            $rows[] = ($way === null ? [] : ['stock_way' => $way]) + $d;
        }
        return [$rows, array_values($from)];
    }

    /**
     * 이미 올린 입출고비 정산의 줄이 입고인지 출고인지 정하기 {way: 입고|출고|'' 자료에 적힌 대로, only: 1 = 자료에 적혀 있지 않은 줄만}. 재고 계산에만 쓰는 표시라 확정한 정산도 되고 금액은 바뀌지 않음 (2027-01-02)
     */
    public function setWay(Request $req): array
    {
        SettlementController::guard();
        $in = $req->input();
        $way = (string)($in['way'] ?? '');
        if (!in_array($way, ['', '입고', '출고'], true)) {
            throw HttpException::validation(['way' => '입고와 출고 중에 골라 주세요.']);
        }
        $n = Db::transaction(function () use ($req, $in, $way) {
            $id = $req->id();
            Db::one('SELECT id FROM partner_settlements WHERE id = ? FOR UPDATE', [$id]) ?? throw new HttpException(404, '정산본을 찾을 수 없습니다.');
            $n = 0;
            foreach (Db::all("SELECT id, data FROM partner_settlement_rows WHERE settlement_id = ? AND section = 'handling' FOR UPDATE", [$id]) as $r) {
                $d = json_decode($r['data'], true) ?: [];
                $was = $d['stock_way'] ?? '';
                unset($d['stock_way']);
                if ($was === $way || (!empty($in['only']) && self::way($d) !== null)) {
                    continue;
                }
                Db::query('UPDATE partner_settlement_rows SET data = ? WHERE id = ?', [json_encode((object)($d + ($way === '' ? [] : ['stock_way' => $way])), JSON_UNESCAPED_UNICODE), $r['id']]);
                $n++;
            }
            if ($n) {
                Audit::log('settlement', 'partner_settlement', $id, 'stock_way', ['way' => $way, 'only' => !empty($in['only']), 'rows' => $n]);
            }
            return $n;
        });
        return ['count' => $n];
    }

    /** 그 달 보관비 정산의 재고 줄 */
    private static function stored(string $ym, string $customer): array
    {
        $out = [];
        foreach (Db::all("SELECT r.id, r.data, s.id AS sid, s.status, s.version FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE s.ym = ? AND r.customer_name = ? AND r.section = 'storage' AND COALESCE(r.resolve_as, '') <> 'exclude' ORDER BY s.id, r.sort", [$ym, $customer]) as $r) {
            $d = json_decode($r['data'], true) ?: [];
            if (isset($d['stock'])) {
                $out[] = ['id' => (int)$r['id'], 'data' => $d, 'settlement' => ['id' => (int)$r['sid'], 'status' => $r['status'], 'version' => (int)$r['version']]];
            }
        }
        return $out;
    }

    /**
     * 품목명 없이 품목코드만 올라온 입출고비·보관비 줄에 같은 코드의 이름을 붙임 (2027-01-02). 보여 줄 때만 쓰고 저장하지 않음.
     * 계약 단가를 찾는 데에도 품목명을 쓰므로 반드시 금액을 계산한 뒤에 부를 것
     */
    public static function named(string $section, string $customer, array $data): array
    {
        static $known = [];
        $code = Calc::squash($data['item_code'] ?? '');
        if ($code === '' || trim((string)($data['item'] ?? '')) !== '' || !in_array($section, ['handling', 'storage'], true)) {
            return $data;
        }
        if (!isset($known[$customer])) {
            $known[$customer] = [];
            foreach (self::names($customer) as $d) {
                if (trim((string)$d['item']) !== '' && ($c = Calc::squash($d['item_code'])) !== '') {
                    $known[$customer][$c] ??= (string)$d['item'];
                }
            }
        }
        return isset($known[$customer][$code]) ? ['item' => $known[$customer][$code]] + $data : $data;
    }

    private static function names(string $customer): array
    {
        $list = Db::all('SELECT DISTINCT item_code, item_name AS item FROM settlement_storage_items WHERE customer_name = ?', [$customer]);
        $has = array_flip(array_map(fn($d) => Calc::squash($d['item_code']), array_filter($list, fn($d) => trim((string)$d['item']) !== '')));
        $seen = [];
        // 적재 기준에 없는 코드는 앞선 입출고비·보관비 정산에 적힌 이름. 최근 것이 먼저이고 코드마다 하나
        foreach (Db::all("SELECT r.data FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE r.customer_name = ? AND r.section IN ('handling', 'storage') AND s.ym >= ? ORDER BY s.ym DESC, s.id DESC, r.sort", [$customer, date('Y-m', strtotime('-13 months'))]) as $r) {
            $d = json_decode($r['data'], true) ?: [];
            $c = Calc::squash($d['item_code'] ?? '');
            if ($c !== '' && trim((string)($d['item'] ?? '')) !== '' && !isset($has[$c]) && !isset($seen[$c])) {
                $seen[$c] = true;
                $list[] = ['item_code' => (string)$d['item_code'], 'item' => (string)$d['item']];
            }
        }
        return $list;
    }

    /** 이 달 계약의 보관비 정산방식(open = 정하지 않아 월말재고로 계산)과 하루 단가들, 계약 번호 @return array{0:?string,1:array,2:?int} */
    private static function lines(string $customer, string $ym): array
    {
        $c = SettlementController::usable(SettlementController::contracts([$customer])[$customer] ?? [], 'storage', date('Y-m-t', strtotime("$ym-01")))[0] ?? null;
        $all = $c['items']['storage'] ?? [];
        $open = (bool)array_filter($all, fn($it) => trim((string)($it['data']['method'] ?? '')) === '');
        $out = [];
        foreach ($all as $it) {
            $p = $it['data']['price'] ?? null;
            if ((Calc::isDaily($it['data']) || Calc::looksDaily($it['data'])) && is_numeric($p) && $p > 0) {
                $out[(string)(float)$p] ??= ['price' => (float)$p, 'name' => trim((string)($it['data']['apply'] ?? '')) ?: (string)($it['data']['basis'] ?? '')];
            }
        }
        return [!$all ? null : ($open ? 'open' : ($out ? 'daily' : 'month')), array_values($out), $c['id'] ?? null];
    }

    /**
     * 정산 만들기·다시 계산 {ym, customer, partner_name, center, items: [{item_code, item, open, per_plt, factor?, price?}], replace?: 정산 번호, force?}
     * 날마다의 입고·출고는 화면이 보낸 값을 쓰지 않고 여기서 다시 읽음. 다시 계산은 같은 정산의 재고만 바꾸고 처리한 내용은 그대로 둠
     */
    public function store(Request $req): array
    {
        SettlementController::guard();
        $in = $req->input();
        $ym = SettlementController::ym($in['ym'] ?? '');
        $customer = (string)Input::str($in, 'customer', 100);
        if (!in_array($customer, SettlementController::customers(), true)) {
            throw HttpException::validation(['customer' => '고객사명을 적어 주세요.']);
        }
        $replace = (int)($in['replace'] ?? 0);
        $partner = trim((string)Input::str($in, 'partner_name', 100));
        if (!$replace) {
            if ($partner === '') {
                throw HttpException::validation(['partner_name' => '청구 협력사명을 적어 주세요.']);
            }
            $partner = (string)\App\Modules\Core\Names::partner($partner, 'partner_name', '청구 협력사', null, ExtraController::partners());
        }
        $center = (string)Input::str($in, 'center', 200);
        if ($center !== '' && !in_array($center, CenterController::labels(), true)) {
            throw HttpException::validation(['center' => '센터 등록에 있는 센터를 골라 주세요.']);
        }
        $given = [];
        foreach (array_slice(is_array($in['items'] ?? null) ? array_values($in['items']) : [], 0, 2000) as $x) {
            $x = is_array($x) ? $x : [];
            $row = ['item_code' => (string)Input::str($x, 'item_code', 200), 'item' => (string)Input::str($x, 'item', 200)];
            $name = $row['item'] ?: $row['item_code'];
            if ($name === '') {
                throw HttpException::validation(['items' => '품목코드나 품목명을 적어 주세요.']);
            }
            foreach (['open' => '전월재고', 'per_plt' => '1파렛트 적재량', 'factor' => '청구 배수', 'price' => '계약 단가'] as $k => $label) {
                $v = is_scalar($x[$k] ?? null) ? str_replace([',', ' '], '', (string)$x[$k]) : '';
                if ($v === '' && $k !== 'open') {
                    continue;
                }
                if (!is_numeric($v) || abs((float)$v) > 1e8 || ($k !== 'open' && (float)$v <= 0)) {
                    throw HttpException::validation(['items' => "$name: {$label}를 숫자로 적어 주세요." . ($k === 'open' ? ' 재고가 없었으면 0을 적습니다.' : '')]);
                }
                $row[$k] = (float)$v;
            }
            $given[] = $row;
        }
        $days = self::days($ym, date('Y-m-d'));
        if (!$days) {
            throw HttpException::validation(['ym' => '아직 오지 않은 달입니다.']);
        }
        [$moves] = self::moves($ym, $customer);
        $now = self::stored($ym, $customer);
        if (!$replace && $now && empty($in['force'])) {
            throw new HttpException(409, "같은 달 {$customer} 보관비 정산이 이미 있습니다. 하나 더 만들면 보관료가 두 번 청구됩니다.");
        }
        $rows = $save = [];
        $pallets = SettlementController::pallets()[$customer] ?? [];
        $calc = self::items($given, $moves, self::names($customer), $ym, $days);
        if (!empty($calc['bad']['way'])) { // 빼고 계산하면 재고와 보관료가 틀림
            throw HttpException::validation(['items' => "입고인지 출고인지 모르는 줄이 {$calc['bad']['way']}건 있습니다. 입고·출고를 정한 뒤 계산해 주세요."]);
        }
        if (!empty($calc['bad']['blank'])) {
            throw HttpException::validation(['items' => "일자가 빈 줄이 {$calc['bad']['blank']}건 있습니다. 일자를 채운 뒤 계산해 주세요."]);
        }
        foreach ($calc['items'] as $key => $x) {
            $name = $x['item'] ?: $x['item_code'];
            if (!$x['from']) {
                throw HttpException::validation(['items' => "$name: 전월재고를 적어 주세요. 입출고비 자료가 바뀌었으면 화면을 새로 고친 뒤 다시 눌러 주세요."]);
            }
            if (count($x['from']) > 1) {
                throw HttpException::validation(['items' => "$name: 같은 품목이 두 줄 있습니다. 한 줄로 합쳐 주세요."]);
            }
            $g = $given[$x['from'][0]];
            if (!$x['by'] && !$g['open']) {
                continue;
            }
            $data = array_filter(['item_code' => $x['item_code'], 'item' => $x['item'], 'center' => $center], 'strlen') + (isset($g['per_plt']) ? ['per_plt' => $g['per_plt']] : [])
                + SettlementController::daily(['daily' => self::daily($g['open'], $x['by'], $ym, $days), 'plt_fee' => $g['price'] ?? null], $ym, count($rows) + 1) + ['moves' => 1];
            $rows[$key] = $data;
            if (isset($g['per_plt'])) { // 적재량·배수는 다음 달에도 쓰게 품목에 저장. 평수는 그대로 둠
                $was = SettlementController::withPallet(['item_code' => $x['item_code'], 'item' => $x['item'], 'center' => $center], $pallets);
                $factor = isset($g['price']) ? null : ($g['factor'] ?? null); // 계약 단가 줄을 골랐으면 배수는 그 단가에 들어 있음
                if (($was['per_plt'] ?? null) !== $g['per_plt'] || ($was['factor'] ?? 1.0) !== ($factor ?? 1.0)) {
                    $save[] = ['center' => $center, 'item_code' => $x['item_code'], 'item' => $x['item'], 'per_plt' => $g['per_plt'], 'area' => $was['area'] ?? null, 'factor' => $factor === 1.0 ? null : $factor];
                }
            }
        }
        if (!$rows) {
            throw HttpException::validation(['items' => '재고나 입출고가 있는 품목이 없습니다.']);
        }
        $id = Db::transaction(function () use ($ym, $customer, $partner, $rows, $save, $replace) {
            if ($save) {
                SettlementController::savePallets($customer, SettlementController::palletInput($save));
            }
            if ($replace) {
                return self::renew($replace, $ym, $customer, $rows);
            }
            $list = [];
            foreach ($rows as $data) {
                $list[] = [count($list), 'storage', $customer, $data, null];
            }
            return SettlementController::create(['ym' => $ym, 'category' => 'storage', 'partner_name' => $partner, 'customer_list' => $customer, 'file_name' => self::FILE], $list);
        });
        return ['id' => $id, 'ids' => [$id]];
    }

    /** 같은 정산의 재고를 새로 계산한 값으로. 품목의 메모·처리는 그대로, 없어진 품목은 지움 */
    private static function renew(int $id, string $ym, string $customer, array $rows): int
    {
        $s = SettlementController::draft($id);
        $old = Db::all('SELECT id, customer_name, sort, data FROM partner_settlement_rows WHERE settlement_id = ? ORDER BY sort', [$id]);
        $was = array_map(fn($r) => json_decode($r['data'], true) ?: [], $old);
        if ($s['ym'] !== $ym || array_filter($old, fn($r) => $r['customer_name'] !== $customer) || array_filter($was, fn($d) => empty($d['moves']))) {
            throw HttpException::validation(['replace' => '입출고 자료로 만든 정산이 아니라 다시 계산할 수 없습니다.']);
        }
        $sort = $old ? max(array_column($old, 'sort')) + 1 : 0;
        foreach ($old as $i => $r) {
            $key = Calc::squash($was[$i]['item_code'] ?? '') !== '' ? 'c:' . Calc::squash($was[$i]['item_code']) : 'n:' . Calc::squash($was[$i]['item'] ?? '');
            if (!isset($rows[$key])) {
                Db::query('DELETE FROM partner_settlement_rows WHERE id = ?', [$r['id']]);
                continue;
            }
            $data = $rows[$key] + array_diff_key($was[$i], ['per_plt' => 1, 'plt_fee' => 1, 'factor' => 1, 'file_factor' => 1, 'center' => 1]);
            Db::query('UPDATE partner_settlement_rows SET data = ? WHERE id = ?', [json_encode((object)$data, JSON_UNESCAPED_UNICODE), $r['id']]);
            unset($rows[$key]);
        }
        $list = [];
        foreach ($rows as $data) {
            $list[] = [$sort++, 'storage', $customer, $data, null];
        }
        SettlementController::addRows($id, $list);
        SettlementController::touch($s);
        Audit::log('settlement', 'partner_settlement', $id, 'stock_moves', ['customer' => $customer, 'before' => array_map(fn($d) => [$d['item'] ?? $d['item_code'] ?? '', $d['daily'][0][1] ?? null, $d['stock'] ?? null], $was)]);
        return $id;
    }

    /**
     * 정산을 만든 뒤 입출고비 자료가 달라진 품목. 확정한 금액은 그대로 두고 알려만 줌
     * @param array $rows [{customer, data}] 그 정산의 줄 @return string[] 품목명
     */
    public static function gaps(string $ym, array $rows): array
    {
        $by = $out = [];
        foreach ($rows as $r) {
            if (!empty($r['data']['moves'])) {
                $by[$r['customer']][] = $r['data'];
            }
        }
        $days = self::days($ym, date('Y-m-d'));
        foreach ($by as $customer => $list) {
            [$moves] = self::moves($ym, (string)$customer);
            foreach (self::items($list, $moves, self::names((string)$customer), $ym, $days)['items'] as $x) {
                $d = $x['from'] ? $list[$x['from'][0]] : null;
                if (!$d || json_encode(self::daily((float)$d['daily'][0][1], $x['by'], $ym, $days)) !== json_encode(array_map(fn($v) => [$v[0], ...array_map(fn($n) => $n + 0, array_slice($v, 1))], $d['daily']))) {
                    $out[] = $x['item'] ?: $x['item_code'];
                }
            }
        }
        return $out;
    }
}
