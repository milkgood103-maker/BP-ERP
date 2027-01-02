<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;

/**
 * 이미 올린 입출고비 정산에서 일자·내역·주문 정보가 빈 줄을 위 줄의 값으로 채우기 (2027-01-02). 엑셀에서 일자 칸을 여러 줄에 걸쳐 합치면 첫 줄에만 값이 있음.
 * 어느 줄을 채울지는 직원이 보고 고름. 값은 화면이 보낸 것이 아니라 저장된 위 줄에서 다시 읽음(일자만 직접 고칠 수 있음).
 *  - 일자만: 재고 계산에만 쓰여 금액이 그대로이므로 확정한 정산도 됨
 *  - 내역까지: 밀크런처럼 작업비가 붙어 금액이 달라질 수 있음. 확정한 정산은 확정·확정 해제 권한이 모두 있어야 하고, 채운 줄의 금액만 다시 굳힘
 */
final class BlankFill
{
    private const DATES = ['date', 'reg_date'];
    private const KEYS = ['date' => '일자', 'reg_date' => '등록일', 'type' => '내역', 'kind' => '구분', 'center' => '센터·납품처', 'size' => '기타', 'load' => '수작업여부', 'msg' => '배송메세지·요구사항',
        'fix_date' => '확정일', 'order_no' => '주문번호', 'order_no2' => '오더번호', 'reg_kind' => '등록구분', 'ship_kind' => '배송구분', 'recipient' => '고객명', 'phone' => '연락처', 'address' => '주소', 'addr' => '주소', 'priv' => '연락처·주소', 'mall' => '쇼핑몰', 'status' => '주문상태', 'ship_by' => '배송사', 'driver' => '배송기사', 'memo' => '기사메모'];
    /** 주문을 가르는 칸. 일자가 위 줄과 같고 이 칸이 모두 비었는데 위 줄에는 있으면 위 주문에 이어진 줄 (2027-01-02 사용자). 하나라도 적혀 있으면 다른 주문 */
    private const WHO = ['order_no', 'order_no2', 'recipient', 'phone', 'address'];

    /** 비어 있는 줄과 채울 값. 위 줄 = 같은 시트에서 바로 위의 일자가 적힌 줄 @param array $rows [{id, sort, data(배열)}] 순서대로 */
    public static function find(array $rows): array
    {
        $top = $out = [];
        foreach ($rows as $r) {
            $d = $r['data'];
            $at = ($d['sheet'] ?? '') . '|' . ($d['inout'] ?? '');
            $from = $top[$at] ?? null;
            $who = fn(array $x) => array_filter(array_intersect_key($x, array_flip(self::WHO)), fn($v) => $v !== '');
            $next = $from && ($d['date'] ?? '') === $from['data']['date'] && !$who($d) && $who($from['data']);
            if (($d['date'] ?? '') !== '' && empty($d['date_from']) && !$next) {
                $top[$at] = $r;
                continue;
            }
            if ($from && ($d['date'] ?? '') === '' && $who($d)) { // 일자만 빈 다른 주문: 위 주문의 요구사항 등을 가져오지 않고 일자만
                $from = ['data' => array_intersect_key($from['data'], array_flip(self::DATES))] + $from;
            }
            $fill = $from ? array_filter(array_intersect_key($from['data'], self::KEYS), fn($v, $k) => ($d[$k] ?? '') === '' && $v !== '', ARRAY_FILTER_USE_BOTH) : [];
            if (($d['date'] ?? '') !== '' && !$fill) {
                continue;
            }
            $out[] = ['id' => (int)$r['id'], 'no' => (int)$r['sort'] + 1, 'sheet' => $d['sheet'] ?? '', 'item_code' => $d['item_code'] ?? '', 'item' => $d['item'] ?? '', 'qty' => $d['qty'] ?? null, 'date' => $d['date'] ?? '',
                'from' => $from ? (int)$from['sort'] + 1 : null, 'from_id' => $from ? (int)$from['id'] : null, 'fill' => (object)$fill];
        }
        return $out;
    }

    private static function rows(int $id, bool $lock = false): array
    {
        return array_map(fn($r) => ['data' => json_decode($r['data'], true) ?: []] + $r, Db::all("SELECT id, sort, customer_name, data FROM partner_settlement_rows WHERE settlement_id = ? AND section = 'handling' ORDER BY sort, id" . ($lock ? ' FOR UPDATE' : ''), [$id]));
    }

    public function show(Request $req): array
    {
        SettlementController::guard();
        $s = Db::one('SELECT id, status, version, original_id, file_name FROM partner_settlements WHERE id = ?', [$req->id()]) ?? throw new HttpException(404, '정산본을 찾을 수 없습니다.');
        $rows = self::rows((int)$s['id']);
        $blank = array_map(fn($b) => ['fill' => (object)array_diff_key((array)$b['fill'], ['priv' => 1, 'addr' => 1])] + $b, self::find(array_map(fn($r) => ['data' => StockMoves::named('handling', (string)$r['customer_name'], $r['data'])] + $r, $rows)));
        return ['rows' => $blank, 'status' => $s['status'], 'version' => (int)$s['version'], 'original' => (int)$s['original_id'], 'file' => $s['file_name'],
            'order' => array_map(fn($r) => [$r['data']['sheet'] ?? '', $r['data']['item_code'] ?? '', $r['data']['item'] ?? '', $r['data']['qty'] ?? null, (int)$r['id']], $rows), 'keys' => self::KEYS + ['note' => '비고'], 'undated' => count(array_filter($rows, fn($r) => ($r['data']['date'] ?? '') === ''))];
    }

    /** {rows: [{id, date?}], all: 0 일자만 | 1 내역까지, apply, version}. apply 가 없으면 금액이 얼마나 바뀌는지만 보여 줌 */
    public function save(Request $req): array
    {
        SettlementController::guard();
        $in = $req->input();
        $all = !empty($in['all']);
        $want = [];
        foreach (array_slice(is_array($in['rows'] ?? null) ? $in['rows'] : [], 0, 5000) as $x) {
            $date = is_array($x) ? (string)($x['date'] ?? '') : '';
            if ($date !== '' && !(preg_match('/^(\d{4})-(\d\d)-(\d\d)$/', $date, $m) && checkdate((int)$m[2], (int)$m[3], (int)$m[1]))) {
                throw HttpException::validation(['rows' => '일자를 다시 확인해 주세요.']);
            }
            $want[(int)($x['id'] ?? 0)] = $date;
        }
        if (!$want) {
            throw HttpException::validation(['rows' => '채울 줄을 골라 주세요.']);
        }
        $run = fn() => self::fill($req->id(), $want, $all, isset($in['version']) ? (int)$in['version'] : null);
        return empty($in['apply']) ? Db::dry($run) : Db::transaction($run);
    }

    /**
     * 열을 지정하지 않고 올린 칸을 원본에서 다시 읽어 채우기 (2027-01-02). {rows: [{id, qty, 칸…}], all: 0 일자만 | 1 모두, apply, version}
     * 비어 있는 칸만 채우고 적혀 있는 값, 품목, 수량, 금액은 건드리지 않음. 수량이 다른 줄은 다른 파일로 보고 막음
     */
    public function reread(Request $req): array
    {
        SettlementController::guard();
        $in = $req->input();
        $values = [];
        foreach (array_slice(is_array($in['rows'] ?? null) ? $in['rows'] : [], 0, 20000) as $i => $x) {
            if (is_array($x)) {
                $values[(int)($x['id'] ?? 0)] = ['qty' => $x['qty'] ?? null] + SettlementController::cleanMove($x, $i + 1);
            }
        }
        if (!$values) {
            throw HttpException::validation(['rows' => '원본에서 읽은 줄이 없습니다.']);
        }
        $run = fn() => self::fill($req->id(), $values, !empty($in['all']), isset($in['version']) ? (int)$in['version'] : null, true);
        return empty($in['apply']) ? Db::dry($run) : Db::transaction($run);
    }

    /** 저장된 줄에서 비어 있는 칸에 넣을 원본의 값 */
    private static function missing(array $d, array $new, bool $all): array
    {
        $set = array_filter(array_intersect_key($new, $all ? self::KEYS + ['note' => 1, 'cont' => 1] : array_flip(self::DATES)), fn($v, $k) => ($d[$k] ?? '') === '' && $v !== '', ARRAY_FILTER_USE_BOTH);
        if (isset($d['priv'])) { // 연락처와 주소는 한 암호문이라 이미 있으면 그대로
            unset($set['phone'], $set['priv']);
        }
        if (isset($set['order_no2']) && $set['order_no2'] === ($d['order_no'] ?? null)) { // 오더번호가 주문번호 칸에 들어간 정산: 제 칸으로 옮김
            $set['order_no'] = $new['order_no'] ?? '';
        }
        return $set;
    }

    private static function fill(int $id, array $want, bool $all, ?int $version, bool $reread = false): array
    {
        $s = $all ? SettlementController::find($id, true) : (Db::one('SELECT * FROM partner_settlements WHERE id = ? FOR UPDATE', [$id]) ?? throw new HttpException(404, '정산본을 찾을 수 없습니다.')); // 일자만이면 마감한 달도 됨
        if ($version !== null && $version !== (int)$s['version']) {
            throw new HttpException(409, '다른 직원이 먼저 고쳤습니다. 새로 열어 확인해 주세요.');
        }
        $done = $s['status'] === 'confirmed';
        if ($all && $done) {
            Auth::require('settle.unconfirm');
            Auth::require('settle.confirm');
        }
        $before = $all ? ($done ? SettlementController::frozen($s) : SettlementController::evaluate($s)['rows']) : [];
        $rows = self::rows($id, true);
        $byId = array_column($rows, null, 'id');
        $ids = $filled = [];
        foreach ($reread ? $rows : [] as $r) {
            if (!$new = $want[(int)$r['id']] ?? null) {
                continue;
            }
            if (abs((float)($r['data']['qty'] ?? 0) - (float)$new['qty']) > 0.001) {
                throw HttpException::validation(['rows' => ((int)$r['sort'] + 1) . '번 줄의 수량이 원본과 다릅니다. 이 정산을 올린 파일이 맞는지 확인해 주세요.']);
            }
            if (!$set = self::missing($r['data'], $new, $all)) {
                continue;
            }
            foreach (array_diff_key(array_filter($set, 'strlen'), ['priv' => 1, 'addr' => 1, 'cont' => 1]) as $k => $_) {
                $filled[$k] = ($filled[$k] ?? 0) + 1;
            }
            $d = array_filter($set + $r['data'], fn($v) => $v !== '');
            Db::query('UPDATE partner_settlement_rows SET data = ? WHERE id = ?', [json_encode((object)$d, JSON_UNESCAPED_UNICODE), $r['id']]);
            $ids[] = (int)$r['id'];
        }
        foreach ($reread ? [] : self::find($rows) as $b) {
            if (!isset($want[$b['id']])) {
                continue;
            }
            $d = $byId[$b['id']]['data'];
            $set = array_intersect_key((array)$b['fill'], $all ? self::KEYS : array_flip(self::DATES));
            if ($want[$b['id']] !== '' && $b['date'] === '') {
                $set['date'] = $want[$b['id']];
            }
            if (!$set) {
                continue;
            }
            if ($all && array_diff_key($set, array_flip(self::DATES))) {
                $d['cont'] = '1'; // 위 주문에 이어진 줄. 주문 건으로 청구하는 계약에서 한 건으로 셈
            }
            $d = $set + $d + ['date_from' => $b['from'] ?? 0]; // 채운 줄 표시. 다음 번에 위 줄로 쓰지 않음
            Db::query('UPDATE partner_settlement_rows SET data = ? WHERE id = ?', [json_encode((object)$d, JSON_UNESCAPED_UNICODE), $b['id']]);
            $ids[] = $b['id'];
        }
        if (!$ids) {
            throw HttpException::validation(['rows' => $reread ? '원본에서 새로 채울 값이 없습니다. 비어 있는 칸의 열을 골라 주세요.' : '채울 값이 있는 줄이 없습니다. 위 줄도 비어 있으면 일자를 직접 적어 주세요.']);
        }
        $change = [];
        if ($all) {
            $after = $done ? SettlementController::refreeze($s, $ids) : SettlementController::evaluate($s)['rows'];
            $change = self::change($before, $after);
            if (!$done) {
                SettlementController::touch($s);
            }
        }
        Audit::log('settlement', 'partner_settlement', $id, $reread ? 'reread' : 'fill_blank', ['rows' => $ids, 'filled' => $filled, 'all' => $all, 'change' => $change]);
        return ['count' => count($ids), 'filled' => (object)$filled, 'change' => $change];
    }

    /** 단계마다의 금액 합계 @return list<array{level:int,name:string,before:float,after:float}> */
    private static function change(array $before, array $after): array
    {
        $out = [];
        foreach (['before' => $before, 'after' => $after] as $when => $rows) {
            foreach ($rows as $r) {
                foreach ($r['resolve'] === 'exclude' ? [] : ($r['calc']['levels'] ?? []) as $l) {
                    $k = $l['level'] . '|' . $l['name'];
                    $out[$k] ??= ['level' => (int)$l['level'], 'name' => $l['name'], 'before' => 0.0, 'after' => 0.0];
                    $out[$k][$when] += (float)($l['amount'] ?? 0);
                }
            }
        }
        ksort($out);
        return array_values($out);
    }
}
