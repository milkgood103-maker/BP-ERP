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
 * 비품관리 (12-23 사용자: 구글 시트 "비품 구매 요청 리스트" 참조. 12-19: 구매·구매 리드타임·비용)
 *  - 요청(supply.request) → 구매 입력(supply.manage) → 도착 확인(누구나) 순서. 사지 않기로 하면 이유를 적고 '구매 안 함'
 *  - 청구처가 비면 당사 부담, 고객사를 고르면 그 고객사에 청구할 비용
 *  - 금액은 supply.manage 가 있어야 보임. 요청만 하는 직원에게는 서버가 빼고 보냄
 */
class SupplyController
{
    public const OWN = 'BP프렌즈';
    private const KINDS = ['item' => '품목', 'center' => '센터', 'shop' => '쇼핑몰'];
    private const IMPORT_MAX = 200;
    /** 고객사 약칭이 바뀌면 따라가고, 고객사가 없어졌으면 적어 둔 이름 */
    private const BILL = "COALESCE(c.name, r.bill_name, '" . self::OWN . "')";
    private const FROM = 'FROM supply_requests r LEFT JOIN customers c ON c.id = r.customer_id';

    public function index(Request $req): array
    {
        $in = $_GET;
        $money = Auth::can('supply.manage');
        [$where, $args] = $this->filter($in);
        // 처리할 줄(구매 대기·도착 대기·금액 없음)은 기간과 상관없이 끝날 때까지 보임
        $period = [];
        $periodArgs = [];
        foreach (['from' => '>=', 'to' => '<='] as $k => $op) {
            if ($d = $this->date($in, $k)) {
                $period[] = "r.asked_on $op ?";
                $periodArgs[] = $d;
            }
        }
        $period = $period ? implode(' AND ', $period) : '1=1';
        $noCost = "(r.status IN ('bought', 'arrived') AND r.price IS NULL)";
        $counts = Db::one(
            "SELECT COALESCE(SUM(r.status = 'wait'), 0) AS wait, COALESCE(SUM(r.status = 'bought'), 0) AS bought, COALESCE(SUM($noCost), 0) AS nocost,
                    COALESCE(SUM($period), 0) AS total, COALESCE(SUM(r.status = 'arrived' AND $period), 0) AS arrived, COALESCE(SUM(r.status = 'rejected' AND $period), 0) AS rejected
             " . self::FROM . " WHERE $where",
            array_merge($periodArgs, $periodArgs, $periodArgs, $args)
        );
        $tab = (string)($in['status'] ?? '');
        [$more, $moreArgs] = match ($tab) {
            'wait', 'bought' => ["r.status = '$tab'", []],
            'nocost' => [$noCost, []],
            'arrived', 'rejected' => ["r.status = '$tab' AND $period", $periodArgs],
            default => [$period, $periodArgs],
        };
        $order = in_array($tab, ['wait', 'bought', 'nocost'], true) ? 'r.asked_on, r.id' : 'r.asked_on DESC, r.id DESC';
        $rows = Db::all('SELECT r.*, ' . self::BILL . ' AS bill ' . self::FROM . " WHERE $where AND $more ORDER BY $order LIMIT 2000", array_merge($args, $moreArgs));
        if (!$money) {
            unset($counts['nocost']);
        }
        return ['items' => array_map(fn($r) => $this->view($r, $money), $rows), 'counts' => array_map('intval', $counts), 'today' => date('Y-m-d')];
    }

    public function meta(Request $req): array
    {
        $money = Auth::can('supply.manage');
        $last = [];
        // 품목마다 마지막 구매: 요청할 때 상품 주소를 다시 쓰고, 구매할 때 지난 단가와 비교
        foreach (Db::all('SELECT item, bought_on, shop, buy_qty, price, shipping, url, note FROM supply_requests WHERE bought_on IS NOT NULL ORDER BY bought_on, id') as $r) {
            $last[$r['item']] = ['on' => $r['bought_on'], 'shop' => $r['shop'], 'qty' => $r['buy_qty'] === null ? null : (int)$r['buy_qty'], 'url' => $r['url'] ?? ($last[$r['item']]['url'] ?? null), 'note' => $r['note']]
                + ($money && $r['price'] !== null ? ['unit' => $this->unit($r)] : []);
        }
        $out = [
            'options' => array_map(fn($o) => ['id' => (int)$o['id'], 'active' => (int)$o['active']] + $o, Db::all('SELECT id, kind, name, active FROM supply_options ORDER BY kind, name')),
            'customers' => array_map(fn($c) => ['id' => (int)$c['id'], 'name' => $c['name']], Db::all('SELECT id, name FROM customers WHERE active = 1 ORDER BY name')),
            'bills' => array_column(Db::all('SELECT DISTINCT ' . self::BILL . ' AS b ' . self::FROM . ' WHERE r.customer_id IS NOT NULL OR r.bill_name IS NOT NULL ORDER BY b'), 'b'),
            'last' => (object)$last,
            'open' => Db::all("SELECT id, center, item, asked_on, asked_by, status FROM supply_requests WHERE status IN ('wait', 'bought') ORDER BY asked_on"),
            'my_center' => Db::value('SELECT center FROM supply_requests WHERE user_id = ? ORDER BY id DESC LIMIT 1', [Auth::id()]),
        ];
        if ($money) {
            $in = Auth::perm()['internal'];
            $out['people'] = array_map(fn($u) => ['id' => (int)$u['id'], 'name' => $u['name']], Db::all('SELECT id, name FROM users WHERE active = 1 AND role IN (' . implode(',', array_fill(0, count($in) + 1, '?')) . ') ORDER BY name', [...$in, Auth::WORKER]));
        }
        return $out;
    }

    public function count(Request $req): array
    {
        return ['n' => (int)Db::value("SELECT COUNT(*) FROM supply_requests WHERE status = 'wait'")];
    }

    /** 센터·신청자·청구처는 한 번만 고르고 품목은 여러 줄 */
    public function store(Request $req): array
    {
        $in = $req->input();
        $head = $this->head($in);
        $lines = is_array($in['lines'] ?? null) ? array_values(array_filter($in['lines'], 'is_array')) : [];
        if (!$lines || count($lines) > 30) {
            throw new HttpException(422, $lines ? '한 번에 30줄까지 요청할 수 있습니다.' : '품목을 한 줄 이상 적어 주세요.');
        }
        $rows = [];
        foreach ($lines as $i => $l) {
            $rows[] = $head + $this->line($l, count($lines) > 1 ? ($i + 1) . '번째 줄: ' : '') + ['created_by' => Auth::id()];
        }
        $ids = Db::transaction(fn() => array_map(function ($r) {
            $id = Db::insert('supply_requests', $r);
            Audit::log('supply', 'request', $id, 'create', $r);
            return $id;
        }, $rows));
        return ['ids' => $ids];
    }

    public function update(Request $req): array
    {
        $r = $this->own($req, '고칠');
        $in = $req->input();
        $data = $this->head($in, $r) + $this->line($in, '', $r);
        $this->save($r, $data, 'update');
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        $r = $this->own($req, '지울');
        if (in_array($r['status'], ['bought', 'arrived'], true)) {
            throw new HttpException(409, '구매한 줄은 바로 지울 수 없습니다. [되돌리기]로 구매 대기로 바꾼 뒤 지워 주세요.');
        }
        Db::query('DELETE FROM supply_requests WHERE id = ?', [$r['id']]);
        Audit::log('supply', 'request', (int)$r['id'], 'delete', array_filter($r, fn($v) => $v !== null));
        return ['ok' => true];
    }

    /** 구매 내역 입력. 이미 산 줄은 내용만 고침 */
    public function buy(Request $req): array
    {
        $r = $this->find($req);
        $this->must($r, ['wait', 'bought', 'arrived']);
        $data = $this->purchase($req->input());
        if ($r['arrived_on'] && $r['arrived_on'] < $data['bought_on']) {
            throw HttpException::validation(['bought_on' => "도착일({$r['arrived_on']})보다 늦습니다."]);
        }
        $this->save($r, $data + ['status' => $r['status'] === 'wait' ? 'bought' : $r['status']], 'buy');
        return ['ok' => true];
    }

    public function arrive(Request $req): array
    {
        $r = $this->find($req);
        $this->must($r, ['bought', 'arrived']);
        // 이미 도착한 줄의 날짜를 고치는 것은 구매 담당만
        if ($r['status'] === 'arrived') {
            Auth::require('supply.manage');
        }
        $on = $this->date($req->input(), 'arrived_on') ?? throw HttpException::validation(['arrived_on' => '도착일 입력이 필요합니다.']);
        $this->notFuture($on, 'arrived_on');
        if ($r['bought_on'] && $on < $r['bought_on']) {
            throw HttpException::validation(['arrived_on' => "구매일({$r['bought_on']})보다 빠릅니다."]);
        }
        $this->save($r, ['status' => 'arrived', 'arrived_on' => $on], 'arrive');
        return ['ok' => true];
    }

    public function reject(Request $req): array
    {
        $r = $this->find($req);
        $this->must($r, ['wait']);
        $why = Input::str($req->input(), 'reason', 500) ?? throw HttpException::validation(['reason' => '신청자가 볼 이유를 적어 주세요.']);
        $this->save($r, ['status' => 'rejected', 'buy_note' => $why], 'reject');
        return ['ok' => true];
    }

    /** 한 단계 앞으로: 도착 → 도착 대기, 도착 대기 → 구매 대기(구매 내역 지움), 구매 안 함 → 구매 대기 */
    public function undo(Request $req): array
    {
        $r = $this->find($req);
        $this->must($r, ['bought', 'arrived', 'rejected']);
        $clear = ['status' => 'wait', 'bought_on' => null, 'shop' => null, 'buy_qty' => null, 'price' => null, 'shipping' => 0, 'buy_note' => null, 'arrived_on' => null];
        // 구매 내역 없이 들어온 줄(시트)은 도착 대기로 가면 살 때 적을 칸이 비므로 바로 구매 대기로
        $this->save($r, $r['status'] === 'arrived' && $r['bought_on'] ? ['status' => 'bought', 'arrived_on' => null] : $clear, 'undo');
        return ['ok' => true];
    }

    /** 한 해 비용(센터·청구처·품목 × 달)과 걸린 날수. base: asked 요청일이 든 달(시트와 같음) / bought 구매일이 든 달 */
    public function stats(Request $req): array
    {
        $year = (int)($_GET['year'] ?? 0) ?: (int)date('Y');
        $col = ($_GET['base'] ?? '') === 'bought' ? 'bought_on' : 'asked_on';
        [$where, $args] = $this->filter($_GET);
        $rows = Db::all(
            "SELECT MONTH(r.$col) AS m, r.center, r.item, r.buy_qty, r.price, r.price + r.shipping AS amount, r.customer_id, r.bill_name, r.asked_on, r.bought_on, r.arrived_on, " . self::BILL . ' AS bill '
            . self::FROM . " WHERE $where AND r.$col BETWEEN ? AND ? AND r.status IN ('bought', 'arrived')",
            [...$args, "$year-01-01", "$year-12-31"]
        );
        $cost = array_values(array_filter($rows, fn($r) => $r['price'] !== null));
        $lead = [];
        foreach ($rows as $r) {
            if ($r['bought_on']) {
                $lead[$r['item']][] = [Lead::days($r['asked_on'], $r['bought_on']), Lead::days($r['bought_on'], $r['arrived_on']), Lead::days($r['asked_on'], $r['arrived_on'])];
            }
        }
        $line = fn(string $name, array $l) => ['name' => $name, 'count' => count($l), 'buy' => Lead::avg(array_column($l, 0)), 'ship' => Lead::avg(array_column($l, 1)), 'all' => Lead::avg(array_column($l, 2)), 'max' => max(array_column($l, 0))];
        $items = array_map($line, array_map('strval', array_keys($lead)), $lead);
        usort($items, fn($a, $b) => [$b['buy'], $b['count']] <=> [$a['buy'], $a['count']]);
        $own = fn($r) => $r['customer_id'] === null && $r['bill_name'] === null;
        $years = Db::one('SELECT MIN(YEAR(asked_on)) AS a, MAX(YEAR(COALESCE(bought_on, asked_on))) AS b FROM supply_requests');
        return [
            'year' => $year,
            'years' => range(max((int)date('Y'), (int)$years['b'], $year), min((int)($years['a'] ?: date('Y')), $year)),
            'total' => array_sum(array_column($cost, 'amount')),
            'own' => array_sum(array_column(array_filter($cost, $own), 'amount')),
            'count' => count($cost),
            'nocost' => count($rows) - count($cost),
            'months' => Lead::months($cost),
            'lead' => $lead ? $line('전체', array_merge(...array_values($lead))) : null,
            'lead_items' => $items,
        ];
    }

    /** 품목·센터·쇼핑몰 추가·이름 바꾸기·사용 끄기. 이름을 바꾸면 지난 줄도 같이 바뀜 */
    public function saveOption(Request $req): array
    {
        $in = $req->input();
        $kind = (string)($in['kind'] ?? '');
        $label = self::KINDS[$kind] ?? throw new HttpException(422, '종류가 올바르지 않습니다.');
        $name = Input::str($in, 'name', 50) ?? throw HttpException::validation(['name' => "$label 이름 입력이 필요합니다."]);
        $id = Input::int($in, 'id') ?? 0;
        $old = $id ? (Db::one('SELECT * FROM supply_options WHERE id = ? AND kind = ?', [$id, $kind]) ?? throw new HttpException(404, '없는 항목입니다.')) : null;
        foreach (Db::all('SELECT id, name FROM supply_options WHERE kind = ? AND id <> ?', [$kind, $id]) as $o) {
            if (self::key($o['name']) === self::key($name)) {
                throw HttpException::validation(['name' => "이미 있는 {$label}입니다: {$o['name']}"]);
            }
        }
        $data = ['kind' => $kind, 'name' => $name, 'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1];
        return Db::transaction(function () use ($old, $id, $data, $kind, $name) {
            if (!$old) {
                $id = Db::insert('supply_options', $data);
            } else {
                Db::update('supply_options', $data, $id);
                if ($old['name'] !== $name) {
                    Db::query("UPDATE supply_requests SET `$kind` = ? WHERE `$kind` = ?", [$name, $old['name']]);
                }
            }
            Audit::log('supply', 'option', $id, $old ? 'update' : 'create', $old ? Audit::diff($old, $data) : $data);
            return ['id' => $id];
        });
    }

    /** 고르기 목록에서만 지움. 지난 줄은 이름을 글자로 갖고 있어 그대로 남음 */
    public function deleteOption(Request $req): array
    {
        $id = $req->id();
        $old = Db::one('SELECT * FROM supply_options WHERE id = ?', [$id]) ?? throw new HttpException(404, '없는 항목입니다.');
        Db::query('DELETE FROM supply_options WHERE id = ?', [$id]);
        Audit::log('supply', 'option', $id, 'delete', $old);
        return ['ok' => true];
    }

    /**
     * 구글 시트에서 가져오기. 같은 줄은 한 번만 넣고, 전에 가져온 줄이 아직 구매 대기인데 시트에 구매 내역이 적혔으면 그 내용만 채움.
     * commit 이 없으면 넣어 본 뒤 되돌려 결과만 알려 줌
     */
    public function import(Request $req): array
    {
        $in = $req->input();
        $rows = is_array($in['rows'] ?? null) ? array_values(array_filter($in['rows'], 'is_array')) : [];
        if (!$rows || count($rows) > self::IMPORT_MAX) {
            throw new HttpException(422, $rows ? '한 번에 ' . self::IMPORT_MAX . '줄까지 보낼 수 있습니다.' : '가져올 줄이 없습니다.');
        }
        $commit = !empty($in['commit']);
        $users = [];
        foreach (Db::all('SELECT id, name FROM users ORDER BY active, id DESC') as $u) {
            $users[$u['name']] = (int)$u['id'];
        }
        $done = ['added' => 0, 'filled' => 0, 'same' => 0, 'amount' => 0];
        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            foreach ($rows as $n => $l) {
                $at = Input::str($l, 'at', 40) ?? ($n + 1) . '번째 줄';
                $status = (string)($l['status'] ?? '');
                if (!in_array($status, ['wait', 'arrived', 'rejected'], true)) {
                    throw new HttpException(422, "$at: 형식이 올바르지 않습니다.");
                }
                try {
                    $buy = ['status' => $status, 'bought_on' => $this->date($l, 'bought_on'), 'shop' => Input::str($l, 'shop', 50), 'buy_qty' => $this->whole($l, 'buy_qty'),
                        'price' => $this->whole($l, 'price'), 'shipping' => $this->whole($l, 'shipping') ?? 0, 'buy_note' => Input::str($l, 'buy_note', 500)];
                    $data = ['asked_on' => $this->date($l, 'asked_on'), 'center' => Input::str($l, 'center', 50), 'asked_by' => Input::str($l, 'asked_by', 50), 'item' => Input::str($l, 'item', 50)];
                    Input::required($data, ['asked_on' => '구매 요청일', 'center' => '센터', 'asked_by' => '신청자', 'item' => '품목']);
                    $data += $this->bill($l, null, true) + ['qty' => $this->whole($l, 'qty'), 'note' => Input::str($l, 'note', 500), 'url' => $this->url($l)];
                } catch (HttpException $e) {
                    throw new HttpException(422, "$at: " . ($e->fields ? implode(' ', $e->fields) : $e->getMessage()));
                }
                // n: 날짜·센터·신청자·품목·비고가 모두 같은 줄이 시트에 여러 개일 때의 순서
                $key = sha1(json_encode([$data['asked_on'], Input::str($l, 'raw_center', 50) ?? $data['center'], $data['asked_by'], $data['item'], $data['note'], (int)($l['n'] ?? 0)], JSON_UNESCAPED_UNICODE));
                $old = Db::one('SELECT id, status FROM supply_requests WHERE src_key = ?', [$key]);
                if ($old && ($old['status'] !== 'wait' || $status === 'wait')) {
                    $done['same']++;
                    continue;
                }
                $done['amount'] += (int)$buy['price'] + $buy['shipping'];
                if ($old) {
                    Db::update('supply_requests', $buy + ['updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$old['id']);
                    $done['filled']++;
                    continue;
                }
                foreach (['item' => $data['item'], 'center' => $data['center'], 'shop' => $buy['shop']] as $kind => $name) {
                    if ($name !== null) {
                        Db::query('INSERT IGNORE INTO supply_options (kind, name) VALUES (?, ?)', [$kind, $name]);
                    }
                }
                Db::insert('supply_requests', $data + $buy + ['user_id' => $users[$data['asked_by']] ?? null, 'src_key' => $key, 'created_by' => Auth::id()]);
                $done['added']++;
            }
            if ($commit) {
                Audit::log('supply', 'import', null, 'create', $done);
            }
            $commit ? $pdo->commit() : $pdo->rollBack();
        } catch (\Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
        return $done;
    }

    // ───────── 도우미 ─────────

    /** @return array{0:string,1:array} 기간·상태를 뺀 조건 */
    private function filter(array $in): array
    {
        $w = ['1=1'];
        $a = [];
        foreach (['center', 'item'] as $k) {
            if ($v = Input::str($in, $k, 50)) {
                $w[] = "r.$k = ?";
                $a[] = $v;
            }
        }
        $bill = Input::str($in, 'bill', 110);
        if ($bill === 'own') {
            $w[] = 'r.customer_id IS NULL AND r.bill_name IS NULL';
        } elseif ($bill === 'customers') {
            $w[] = '(r.customer_id IS NOT NULL OR r.bill_name IS NOT NULL)';
        } elseif ($bill !== null) {
            $w[] = '(r.customer_id IS NOT NULL OR r.bill_name IS NOT NULL) AND ' . self::BILL . ' = ?';
            $a[] = $bill;
        }
        if ($q = Input::str($in, 'q', 50)) {
            $w[] = "CONCAT_WS('|', r.item, r.note, r.asked_by, r.shop, r.buy_note) LIKE ?";
            $a[] = '%' . addcslashes($q, '%_\\') . '%';
        }
        return [implode(' AND ', $w), $a];
    }

    private function view(array $r, bool $money): array
    {
        $out = ['id' => (int)$r['id'], 'own_bill' => $r['customer_id'] === null && $r['bill_name'] === null, 'mine' => (int)$r['user_id'] === Auth::id() || (int)$r['created_by'] === Auth::id()];
        foreach (['asked_on', 'center', 'asked_by', 'bill', 'bill_name', 'item', 'note', 'url', 'status', 'bought_on', 'shop', 'buy_note', 'arrived_on'] as $k) {
            $out[$k] = $r[$k];
        }
        foreach (['user_id', 'customer_id', 'qty', 'buy_qty'] as $k) {
            $out[$k] = $r[$k] === null ? null : (int)$r[$k];
        }
        if ($money) {
            $has = $r['price'] !== null;
            $out += ['price' => $has ? (int)$r['price'] : null, 'shipping' => (int)$r['shipping'], 'amount' => $has ? $r['price'] + $r['shipping'] : null, 'unit' => $has ? $this->unit($r) : null];
        }
        $out['wait_days'] = $r['status'] === 'wait' ? Lead::days($r['asked_on'], date('Y-m-d')) : null;
        $out['buy_days'] = Lead::days($r['asked_on'], $r['bought_on']);
        $out['ship_days'] = Lead::days($r['bought_on'], $r['arrived_on']);
        return $out;
    }

    /** 배송비까지 넣은 개당 단가 */
    private function unit(array $r): ?float
    {
        return $r['buy_qty'] ? round(($r['price'] + $r['shipping']) / $r['buy_qty'], 1) : null;
    }

    /** 요청일·센터·신청자·청구처. $old: 고치는 줄 (안 바뀐 값은 목록에서 빠졌어도 그대로 둠) */
    private function head(array $in, ?array $old = null): array
    {
        $data = ['asked_on' => $this->date($in, 'asked_on'), 'center' => Input::str($in, 'center', 50)];
        Input::required($data, ['asked_on' => '구매 요청일', 'center' => '센터']);
        if ($data['asked_on'] !== ($old['asked_on'] ?? null)) {
            $this->notFuture($data['asked_on'], 'asked_on');
        }
        $this->option('center', $data['center'], $old['center'] ?? null);
        $me = Auth::user();
        $who = Auth::can('supply.manage') ? Input::int($in, 'user_id') : null; // 다른 사람 대신 적는 것은 구매 담당만
        if ($old && ($who === null || $who === (int)$old['user_id'])) {
            $data += ['user_id' => $old['user_id'], 'asked_by' => $old['asked_by']];
        } elseif ($who !== null && $who !== (int)$me['id']) {
            $u = Db::one('SELECT id, name, partner_id FROM users WHERE id = ? AND active = 1', [$who]);
            if (!$u || $u['partner_id'] !== null) {
                throw HttpException::validation(['user_id' => '신청자를 다시 골라 주세요.']);
            }
            $data += ['user_id' => (int)$u['id'], 'asked_by' => $u['name']];
        } else {
            $data += ['user_id' => (int)$me['id'], 'asked_by' => $me['name']];
        }
        return $data + $this->bill($in, $old);
    }

    private function bill(array $in, ?array $old = null, bool $anyName = false): array
    {
        $id = Input::int($in, 'customer_id');
        if ($id) {
            if ($old && (int)$old['customer_id'] === $id) {
                return ['customer_id' => $id, 'bill_name' => $old['bill_name']];
            }
            $name = Db::value('SELECT name FROM customers WHERE id = ?', [$id]) ?? throw HttpException::validation(['customer_id' => '청구처를 다시 골라 주세요.']);
            return ['customer_id' => $id, 'bill_name' => $name];
        }
        // 거래처에 없는 이름은 시트에서 가져온 줄에만 있음
        $name = Input::str($in, 'bill_name', 100);
        return ['customer_id' => null, 'bill_name' => $anyName || ($old && $old['customer_id'] === null && $name === $old['bill_name']) ? $name : null];
    }

    private function line(array $l, string $at = '', ?array $old = null): array
    {
        try {
            $data = ['item' => Input::str($l, 'item', 50), 'qty' => $this->whole($l, 'qty')];
            if (!$old || $data['qty'] !== ($old['qty'] === null ? null : (int)$old['qty'])) {
                Input::required($data, ['item' => '품목', 'qty' => '수량']);
                if ($data['qty'] < 1) {
                    throw HttpException::validation(['qty' => '수량은 1 이상이어야 합니다.']);
                }
            }
            Input::required($data, ['item' => '품목']);
            $this->option('item', $data['item'], $old['item'] ?? null);
            return $data + ['note' => Input::str($l, 'note', 500), 'url' => $this->url($l)];
        } catch (HttpException $e) {
            throw $at === '' ? $e : new HttpException(422, $at . implode(' ', $e->fields));
        }
    }

    private function purchase(array $in): array
    {
        $data = ['bought_on' => $this->date($in, 'bought_on'), 'shop' => Input::str($in, 'shop', 50), 'buy_qty' => $this->whole($in, 'buy_qty'), 'price' => $this->whole($in, 'price')];
        Input::required($data, ['bought_on' => '구매일', 'shop' => '쇼핑몰', 'buy_qty' => '구매 수량', 'price' => '구매가액']);
        if ($data['buy_qty'] < 1) {
            throw HttpException::validation(['buy_qty' => '구매 수량은 1 이상이어야 합니다.']);
        }
        $this->notFuture($data['bought_on'], 'bought_on');
        // 처음 쓰는 쇼핑몰은 목록에 넣어 다음부터 고르게 함
        $same = array_filter(Db::all("SELECT name FROM supply_options WHERE kind = 'shop'"), fn($o) => self::key($o['name']) === self::key($data['shop']));
        if ($same) {
            $data['shop'] = reset($same)['name'];
        } else {
            Db::insert('supply_options', ['kind' => 'shop', 'name' => $data['shop']]);
        }
        return $data + ['shipping' => $this->whole($in, 'shipping') ?? 0, 'buy_note' => Input::str($in, 'buy_note', 500)];
    }

    private function option(string $kind, string $name, ?string $old): void
    {
        if ($name !== $old && !Db::value('SELECT id FROM supply_options WHERE kind = ? AND name = ? AND active = 1', [$kind, $name])) {
            throw HttpException::validation([$kind => self::KINDS[$kind] . '을(를) 목록에서 골라 주세요.']);
        }
    }

    private static function key(string $s): string
    {
        return mb_strtolower(preg_replace('/\s+/u', '', $s));
    }

    private function date(array $in, string $k): ?string
    {
        $v = Input::str($in, $k, 10);
        if ($v === null) {
            return null;
        }
        if (!preg_match('/^(20\d\d)-(\d\d)-(\d\d)$/', $v, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
            throw HttpException::validation([$k => '날짜 형식이 올바르지 않습니다.']);
        }
        return $v;
    }

    private function notFuture(string $on, string $k): void
    {
        if ($on > date('Y-m-d')) {
            throw HttpException::validation([$k => '오늘보다 뒤 날짜는 적을 수 없습니다.']);
        }
    }

    /** 0 이상 정수. 쉼표 허용 */
    private function whole(array $in, string $k): ?int
    {
        $v = str_replace([',', ' '], '', (string)($in[$k] ?? ''));
        if ($v === '') {
            return null;
        }
        if (!preg_match('/^\d{1,9}$/', $v)) {
            throw HttpException::validation([$k => '0 이상의 숫자만 적을 수 있습니다.']);
        }
        return (int)$v;
    }

    /** 화면에서 바로 여는 주소라 http(s) 만 */
    private function url(array $in): ?string
    {
        $v = Input::str($in, 'url', 1000);
        if ($v !== null && !preg_match('#^https?://[^\s"<>]+$#i', $v)) {
            throw HttpException::validation(['url' => 'http:// 또는 https:// 로 시작하는 주소를 붙여 넣어 주세요.']);
        }
        return $v;
    }

    private function find(Request $req): array
    {
        return Db::one('SELECT * FROM supply_requests WHERE id = ?', [$req->id()]) ?? throw new HttpException(404, '없는 요청입니다.');
    }

    /** 고치기·지우기: 구매 담당이거나, 본인 요청이 아직 구매 대기일 때 */
    private function own(Request $req, string $verb): array
    {
        $r = $this->find($req);
        if (!Auth::can('supply.manage')) {
            if (!in_array(Auth::id(), [(int)$r['user_id'], (int)$r['created_by']], true)) {
                throw new HttpException(403, "본인이 올린 요청만 $verb 수 있습니다.");
            }
            if ($r['status'] !== 'wait') {
                throw new HttpException(409, "이미 처리한 요청은 $verb 수 없습니다. 구매 담당에게 말씀해 주세요.");
            }
        }
        return $r;
    }

    private function must(array $r, array $status): void
    {
        if (!in_array($r['status'], $status, true)) {
            throw new HttpException(409, '다른 사람이 먼저 처리했습니다. 새로 고친 뒤 다시 해 주세요.');
        }
    }

    /** 읽은 뒤 상태가 바뀌었으면 저장하지 않음 (두 사람이 같은 줄을 처리) */
    private function save(array $r, array $data, string $action): void
    {
        Db::transaction(function () use ($r, $data, $action) {
            $now = Db::one('SELECT * FROM supply_requests WHERE id = ? FOR UPDATE', [$r['id']]);
            $this->must($now ?? ['status' => ''], [$r['status']]);
            Db::update('supply_requests', $data + ['updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$r['id']);
            Audit::log('supply', 'request', (int)$r['id'], $action, Audit::diff($now, $data));
        });
    }
}
