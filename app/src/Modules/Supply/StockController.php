<?php
declare(strict_types=1);

namespace App\Modules\Supply;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/**
 * 비품 관리 (12-28 사용자: 비품구매 품목은 재고 관리)
 *  - 재고에 들어가는 구매: 구매를 적을 때 [재고 관리]를 켠 것. 처음 값은 품목 카테고리를 따름 (비품구매면 켬, 12-28 사용자)
 *  - 재고 = 도착완료의 받은 수량 - 사용·폐기 ± 센터 이동. 실사하면 그 수량에서 다시 셈 (Stock)
 *  - 사용·이동·폐기는 비품을 요청할 수 있는 직원 누구나, 실사와 남의 기록 취소는 구매 담당만
 */
class StockController
{
    /** 재고에 들어가는 도착 */
    private const STOCKED = "status = 'arrived' AND COALESCE(stock, item IN (SELECT name FROM supply_options WHERE kind = 'item' AND category = 'goods')) = 1";

    public function index(Request $req): array
    {
        [$arrivals, $moves] = $this->load();
        $recent = date('Y-m-d', strtotime('-29 days'));
        $options = Db::all("SELECT id, kind, name, active, category FROM supply_options WHERE kind IN ('item', 'center') ORDER BY name");
        $cats = array_column(array_filter($options, fn($o) => $o['kind'] === 'item'), 'category', 'name');
        $items = [];
        foreach (array_unique([...array_keys($arrivals), ...array_keys($moves)]) as $key) {
            [$item, $center] = explode("\n", (string)$key);
            $in = $arrivals[$key] ?? [];
            $list = $moves[$key] ?? [];
            $at = Stock::lastCount($list);
            $now = Stock::now($in, $list);
            if (!$now && ($cats[$item] ?? null) !== 'goods') {
                continue; // 한때 재고로 넣었지만 다 쓴 다른 카테고리의 품목
            }
            $items[] = [
                'item' => $item, 'center' => $center, 'stock' => $now,
                'last_in' => $in ? max(array_column($in, 0)) : null,
                'used' => -array_sum(array_map(fn($m) => $m['kind'] === 'use' && $m['on_date'] >= $recent ? $m['delta'] : 0, $list)),
                'counted_on' => $at === null ? null : $list[$at]['on_date'], 'diff' => $at === null ? null : $list[$at]['delta'],
            ];
        }
        // 최소 재고 (12-29): 재고와 오는 중인 수량을 더해도 모자라면 short. 한 번도 안 들어온 품목도 최소를 정했으면 나옴
        $min = $coming = [];
        foreach (Db::all('SELECT item, center, qty FROM supply_minimums') as $r) {
            $min["{$r['item']}\n{$r['center']}"] = (int)$r['qty'];
        }
        foreach (Db::all("SELECT item, center, SUM(COALESCE(buy_qty, qty, 0)) AS qty FROM supply_requests WHERE status IN ('wait', 'bought') GROUP BY item, center") as $r) {
            $coming["{$r['item']}\n{$r['center']}"] = (int)$r['qty'];
        }
        $have = array_flip(array_map(fn($x) => "{$x['item']}\n{$x['center']}", $items));
        foreach (array_diff_key($min, $have) as $key => $qty) {
            [$item, $center] = explode("\n", (string)$key);
            $items[] = ['item' => $item, 'center' => $center, 'stock' => 0, 'last_in' => null, 'used' => 0, 'counted_on' => null, 'diff' => null];
        }
        foreach ($items as &$x) {
            $k = "{$x['item']}\n{$x['center']}";
            $x['min'] = $min[$k] ?? null;
            $x['coming'] = $coming[$k] ?? 0;
            $x['short'] = $x['min'] === null ? 0 : Stock::short($x['stock'], $x['coming'], $x['min']);
        }
        unset($x);
        usort($items, fn($a, $b) => [$b['short'] > 0, $a['item'], $a['center']] <=> [$a['short'] > 0, $b['item'], $b['center']]);
        $pick = fn($kind) => array_values(array_filter($options, fn($o) => $o['kind'] === $kind));
        return [
            'items' => $items,
            'options' => array_map(fn($o) => ['id' => (int)$o['id'], 'name' => $o['name'], 'active' => (int)$o['active'], 'category' => $o['category']], $pick('item')),
            'centers' => array_column(array_filter($pick('center'), fn($o) => (int)$o['active'] === 1), 'name'),
        ];
    }

    /** 최소 재고 정하기 {item, center, qty}. 0이나 빈칸이면 지움 */
    public function minimum(Request $req): array
    {
        $in = $req->input();
        $item = Input::str($in, 'item', 50) ?? '';
        $center = Input::str($in, 'center', 50) ?? '';
        $qty = $this->qty($in['qty'] ?? '') ?? 0;
        foreach (['item' => $item, 'center' => $center] as $kind => $name) {
            if (!Db::value('SELECT id FROM supply_options WHERE kind = ? AND name = ?', [$kind, $name])) {
                throw HttpException::validation([$kind => $kind === 'item' ? '품목을 골라 주세요.' : '센터를 골라 주세요.']);
            }
        }
        if ($qty) {
            Db::query('INSERT INTO supply_minimums (item, center, qty, updated_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE qty = VALUES(qty), updated_by = VALUES(updated_by)', [$item, $center, $qty, Auth::id()]);
        } else {
            Db::query('DELETE FROM supply_minimums WHERE item = ? AND center = ?', [$item, $center]);
        }
        Audit::log('supply', 'minimum', null, 'update', compact('item', 'center', 'qty'));
        return ['ok' => true];
    }

    /** 입출고 내역. 품목·센터를 주지 않으면 전체 (엑셀) */
    public function log(Request $req): array
    {
        $item = Input::str($_GET, 'item', 50);
        $center = Input::str($_GET, 'center', 50);
        $where = '1=1';
        $args = [];
        foreach (['item' => $item, 'center' => $center] as $k => $v) {
            if ($v !== null) {
                $where .= " AND $k = ?";
                $args[] = $v;
            }
        }
        $last = [];
        $rows = [];
        foreach (Db::all("SELECT * FROM supply_moves WHERE $where ORDER BY id", $args) as $m) {
            if ($m['kind'] === 'count') {
                $last["{$m['item']}\n{$m['center']}"] = (int)$m['id'];
            }
            $rows[] = $m;
        }
        $pairs = array_column($rows, 'center', 'id');
        $missing = array_diff(array_filter(array_column($rows, 'pair_id')), array_keys($pairs));
        if ($missing) {
            $pairs += array_column(Db::all('SELECT id, center FROM supply_moves WHERE id IN (' . implode(',', array_map('intval', $missing)) . ')'), 'center', 'id');
        }
        $out = array_map(fn($m) => ['id' => (int)$m['id'], 'item' => $m['item'], 'center' => $m['center'], 'kind' => $m['kind'], 'delta' => (int)$m['delta'], 'counted' => $m['counted'] === null ? null : (int)$m['counted'],
            'on' => $m['on_date'], 'at' => $m['created_at'], 'by' => $m['by_name'], 'note' => $m['note'], 'other' => $pairs[$m['pair_id']] ?? null,
            'can_cancel' => (Auth::can('supply.manage') || ($m['kind'] !== 'count' && (int)$m['created_by'] === Auth::id())) && (int)$m['id'] >= ($last["{$m['item']}\n{$m['center']}"] ?? 0)], $rows);
        foreach (Db::all('SELECT id, item, center, ' . self::ARRIVED . ' AS qty, ' . self::ARRIVED_ON . ' AS on_date, arrived_by, arrive_note FROM supply_requests WHERE ' . self::STOCKED . " AND $where", $args) as $r) {
            $out[] = ['id' => null, 'item' => $r['item'], 'center' => $r['center'], 'kind' => 'arrive', 'delta' => (int)$r['qty'], 'counted' => null, 'on' => $r['on_date'], 'at' => '', 'by' => $r['arrived_by'] ?? '', 'note' => $r['arrive_note'], 'other' => null, 'can_cancel' => false];
        }
        usort($out, fn($a, $b) => [$b['on'], $b['at'], $b['id']] <=> [$a['on'], $a['at'], $a['id']]);
        return ['items' => array_slice($out, 0, 5000)];
    }

    /** 사용·폐기·센터 이동 */
    public function move(Request $req): array
    {
        $in = $req->input();
        $kind = (string)($in['kind'] ?? '');
        if (!in_array($kind, ['use', 'drop', 'move'], true)) {
            throw new HttpException(422, '무엇을 기록할지 골라 주세요.');
        }
        $item = Input::str($in, 'item', 50) ?? '';
        $center = Input::str($in, 'center', 50) ?? '';
        $qty = $this->qty($in['qty'] ?? '');
        if (!$qty) {
            throw HttpException::validation(['qty' => '수량은 1 이상이어야 합니다.']);
        }
        $on = Input::str($in, 'on_date', 10) ?? date('Y-m-d');
        if (!preg_match('/^(20\d\d)-(\d\d)-(\d\d)$/', $on, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1]) || $on > date('Y-m-d')) {
            throw HttpException::validation(['on_date' => '오늘까지의 날짜를 적어 주세요.']);
        }
        $note = Input::str($in, 'note', 200);
        if ($kind === 'drop' && $note === null) {
            throw HttpException::validation(['note' => '버린 이유를 적어 주세요.']);
        }
        $to = $kind === 'move' ? Input::str($in, 'to_center', 50) : null;
        if ($kind === 'move' && ($to === null || $to === $center || !Db::value("SELECT id FROM supply_options WHERE kind = 'center' AND name = ? AND active = 1", [$to]))) {
            throw HttpException::validation(['to_center' => '받을 센터를 골라 주세요.']);
        }
        return Db::transaction(function () use ($kind, $item, $center, $qty, $on, $note, $to) {
            $this->lock($item);
            foreach (array_filter([$center, $to]) as $c) {
                [$arrivals, $moves] = $this->one($item, $c);
                $at = Stock::lastCount($moves);
                if ($at !== null && $on < $moves[$at]['on_date']) {
                    throw HttpException::validation(['on_date' => "{$c}는 {$moves[$at]['on_date']}에 실사했습니다. 그 전에 쓴 것은 실사 수량에 이미 들어 있습니다."]);
                }
                if ($c === $center && ($now = Stock::now($arrivals, $moves)) < $qty) {
                    throw HttpException::validation(['qty' => "{$center}의 재고는 " . number_format($now) . '개입니다. 실제 수량이 다르면 실사로 먼저 맞춰 주세요.']);
                }
            }
            $id = $this->add($item, $center, $kind === 'move' ? 'out' : $kind, -$qty, $on, $note);
            if ($to !== null) {
                $pair = $this->add($item, $to, 'in', $qty, $on, $note, ['pair_id' => $id]);
                Db::update('supply_moves', ['pair_id' => $pair], $id);
            }
            return ['id' => $id];
        });
    }

    /** 한 센터의 실사 {center, note, counts: [{item, qty, book}]}. book 은 화면에서 본 장부 수량: 세는 사이 바뀌었으면 다시 보게 함 */
    public function count(Request $req): array
    {
        $in = $req->input();
        $center = Input::str($in, 'center', 50) ?? '';
        if (!Db::value("SELECT id FROM supply_options WHERE kind = 'center' AND name = ?", [$center])) {
            throw HttpException::validation(['center' => '센터를 골라 주세요.']);
        }
        $list = [];
        foreach (is_array($in['counts'] ?? null) ? $in['counts'] : [] as $c) {
            if (is_array($c) && ($qty = $this->qty($c['qty'] ?? '')) !== null) {
                $list[(string)($c['item'] ?? '')] = [$qty, (int)($c['book'] ?? 0)];
            }
        }
        if (!$list) {
            throw new HttpException(422, '실제로 센 수량을 하나 이상 적어 주세요.');
        }
        ksort($list); // 두 사람이 함께 저장해도 같은 순서로 잠금
        $note = Input::str($in, 'note', 200);
        return Db::transaction(function () use ($center, $list, $note) {
            $today = date('Y-m-d');
            $diff = 0;
            foreach ($list as $item => [$qty, $book]) {
                $item = (string)$item;
                $this->lock($item);
                [$arrivals, $moves] = $this->one($item, $center);
                $now = Stock::now($arrivals, $moves);
                if ($now !== $book) {
                    throw new HttpException(409, "{$item}의 재고가 그 사이 {$book}개에서 {$now}개로 바뀌었습니다. 창을 닫고 다시 확인해 주세요.");
                }
                $this->add($item, $center, 'count', $qty - $now, $today, $note, ['counted' => $qty, 'same_day' => Stock::arrivedOn($arrivals, $today)]);
                $diff += $qty === $now ? 0 : 1;
            }
            return ['count' => count($list), 'diff' => $diff];
        });
    }

    /** 잘못 적은 기록 취소. 센터 이동은 두 줄을 함께 */
    public function cancel(Request $req): array
    {
        return Db::transaction(function () use ($req) {
            $m = Db::one('SELECT * FROM supply_moves WHERE id = ?', [$req->id()]) ?? throw new HttpException(404, '이미 취소한 기록입니다.');
            if (!Auth::can('supply.manage') && ($m['kind'] === 'count' || (int)$m['created_by'] !== Auth::id())) {
                throw new HttpException(403, '본인이 적은 기록만 취소할 수 있습니다.');
            }
            $this->lock($m['item']);
            $rows = Db::all('SELECT * FROM supply_moves WHERE id = ? OR id = ?', [$m['id'], $m['pair_id'] ?? 0]);
            foreach ($rows as $x) {
                if (Db::value("SELECT id FROM supply_moves WHERE item = ? AND center = ? AND kind = 'count' AND id > ?", [$x['item'], $x['center'], $x['id']])) {
                    throw new HttpException(409, "{$x['center']}에서 그 뒤에 실사해 취소할 수 없습니다. 수량이 다르면 다시 실사해 주세요.");
                }
            }
            foreach ($rows as $x) {
                Db::query('DELETE FROM supply_moves WHERE id = ?', [$x['id']]);
                Audit::log('supply', 'stock', (int)$x['id'], 'delete', array_filter($x, fn($v) => $v !== null));
            }
            return ['ok' => true];
        });
    }

    /** 품목 카테고리를 한 번에 {items: [{id, category}]} */
    public function categories(Request $req): array
    {
        $list = $req->input()['items'] ?? null;
        $list = is_array($list) ? array_filter($list, 'is_array') : [];
        Db::transaction(function () use ($list) {
            foreach ($list as $x) {
                $old = Db::one("SELECT * FROM supply_options WHERE id = ? AND kind = 'item'", [(int)($x['id'] ?? 0)]) ?? throw new HttpException(404, '없는 품목입니다. 새로 고친 뒤 다시 해 주세요.');
                $new = SupplyController::category($x);
                if ($new !== $old['category']) {
                    self::keep($old, $new);
                    Db::update('supply_options', ['category' => $new], (int)$old['id']);
                    Audit::log('supply', 'option', (int)$old['id'], 'update', Audit::diff($old, ['category' => $new]));
                }
            }
        });
        return ['ok' => true];
    }

    /** 비품구매에서 다른 카테고리로 바꿀 때: 이미 사용·실사를 적은 품목이면 도착이 빠져 재고가 어긋나지 않게 재고에 둠 */
    public static function keep(array $old, ?string $new): void
    {
        if ($old['category'] === 'goods' && $new !== 'goods' && Db::value('SELECT id FROM supply_moves WHERE item = ? LIMIT 1', [$old['name']])) {
            Db::query("UPDATE supply_requests SET stock = 1 WHERE item = ? AND status = 'arrived' AND stock IS NULL", [$old['name']]);
        }
    }

    /** 이 품목의 재고가 남은 센터 @return string[] */
    public static function left(string $item): array
    {
        [$arrivals, $moves] = (new self())->load($item);
        $keys = array_unique([...array_keys($arrivals), ...array_keys($moves)]);
        return array_map(fn($k) => explode("\n", (string)$k)[1], array_values(array_filter($keys, fn($k) => Stock::now($arrivals[$k] ?? [], $moves[$k] ?? []) !== 0)));
    }

    // ───────── 도우미 ─────────

    /** 받은 수량·도착일이 없는 줄은 예전에 시트에서 가져온 것 */
    private const ARRIVED = 'COALESCE(arrived_qty, buy_qty, 0)';
    private const ARRIVED_ON = 'COALESCE(arrived_on, bought_on, asked_on)';

    /** 재고에 들어간 도착과 기록 @return array{0:array<string,array>,1:array<string,array>} 품목\n센터 마다 */
    private function load(?string $item = null): array
    {
        $where = $item === null ? '1=1' : 'item = ?';
        $args = $item === null ? [] : [$item];
        $arrivals = $moves = [];
        foreach (Db::all('SELECT item, center, ' . self::ARRIVED_ON . ' AS on_date, ' . self::ARRIVED . ' AS qty FROM supply_requests WHERE ' . self::STOCKED . " AND $where", $args) as $r) {
            $arrivals["{$r['item']}\n{$r['center']}"][] = [$r['on_date'], (int)$r['qty']];
        }
        foreach (Db::all("SELECT item, center, kind, delta, counted, same_day, on_date FROM supply_moves WHERE $where ORDER BY id", $args) as $m) {
            $moves["{$m['item']}\n{$m['center']}"][] = ['delta' => (int)$m['delta']] + $m;
        }
        return [$arrivals, $moves];
    }

    private function one(string $item, string $center): array
    {
        [$arrivals, $moves] = $this->load($item);
        return [$arrivals["$item\n$center"] ?? [], $moves["$item\n$center"] ?? []];
    }

    /** 같은 품목을 두 사람이 함께 기록하면 차례로 */
    private function lock(string $item): void
    {
        if (!Db::one("SELECT id FROM supply_options WHERE kind = 'item' AND name = ? FOR UPDATE", [$item])) {
            throw new HttpException(409, "품목 목록에 없습니다: $item. [품목·센터]에 추가한 뒤 기록해 주세요.");
        }
    }

    private function add(string $item, string $center, string $kind, int $delta, string $on, ?string $note, array $more = []): int
    {
        $row = ['item' => $item, 'center' => $center, 'kind' => $kind, 'delta' => $delta, 'on_date' => $on, 'note' => $note, 'created_by' => Auth::id(), 'by_name' => Auth::user()['name']] + $more;
        $id = Db::insert('supply_moves', $row);
        Audit::log('supply', 'stock', $id, 'create', $row);
        return $id;
    }

    private function qty(mixed $v): ?int
    {
        $v = str_replace([',', ' '], '', is_scalar($v) ? (string)$v : '');
        if ($v === '') {
            return null;
        }
        if (!preg_match('/^\d{1,7}$/', $v)) {
            throw HttpException::validation(['qty' => '0 이상의 숫자만 적을 수 있습니다.']);
        }
        return (int)$v;
    }
}
