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
 * 고정비 관리 > 파레트 출고 내역·고객사 청구 (12-31 사용자).
 *  - 출고 줄마다 청구할 고객사를 고르고, 고객사 견적의 "전표비"로 청구 금액을 만듦
 *  - 넘기면 추가 정산(settlement_extras)에 "넣기 전" 줄이 생김. 매출은 정산서에 넣을 때 한 번, 비용은 확정한 고정비로 한 번만 손익에 들어감
 *  - 고객사 문서로 가는 줄에는 유형·수량·전표비만 넣고 파레트 업체의 비용은 넣지 않음
 */
class FixedMoves
{
    private const OWN = '-';
    private const EACH = '?'; // 비고 하나에 고객사가 여럿이라 줄마다 고름
    private const MAX_ROWS = 2000;
    private const TYPE = '/^[\p{L}\p{N}._\-]{1,20}$/u';

    public function show(Request $req): array
    {
        self::guard();
        $b = self::find($req->id());
        $price = Auth::can('contract.view');
        $charge = json_decode((string)$b['charge'], true) ?: [];
        $moves = array_map(fn($m) => ['kind' => $m['kind'], 'day' => (int)$m['day'], 'from' => (string)$m['from_name'], 'fromCode' => (string)$m['from_code'], 'to' => (string)$m['to_name'], 'toCode' => (string)$m['to_code'], 'note' => (string)$m['note'], 'qty' => (object)json_decode($m['qty'], true), 'customer' => (string)$m['customer_name']],
            Db::all('SELECT * FROM fixed_cost_moves WHERE bill_id = ? ORDER BY sort, id', [$b['id']]));
        $customers = self::customers();
        $parties = [];
        foreach (Db::all("SELECT customer_name, party_name FROM settlement_extras WHERE party_role = 'customer' AND fixed_bill_id IS NOT NULL ORDER BY id") as $r) {
            $parties[$r['customer_name']] = $r['party_name'];
        }
        foreach (Db::all("SELECT customer_name, contract_name FROM quotes WHERE status IN ('won', 'sent') ORDER BY quote_date, id") as $r) { // 계약 전이면 견적의 계약사
            $parties[$r['customer_name']] = $r['contract_name'];
        }
        foreach (Db::all('SELECT customer_name, contract_name FROM contracts ORDER BY start_date, id') as $r) {
            $parties[$r['customer_name']] = $r['contract_name'];
        }
        $stmt = json_decode((string)$b['pallet'], true)['stmt']['days'] ?? null;
        return ['id' => (int)$b['id'], 'partner_id' => (int)$b['partner_id'], 'version' => (int)$b['version'], 'ym' => $b['ym'], 'name' => $b['partner_name'], 'supply' => (int)$b['supply'],
            'days' => $stmt ? (object)array_map(fn($d) => array_intersect_key($d, ['in' => 1, 'out' => 1, 'ret' => 1]), $stmt) : null,
            'moves' => $moves, 'customers' => $customers, 'memory' => (object)array_column(Db::all('SELECT match_key, customer_name FROM fixed_cost_move_customers WHERE partner_id = ?', [$b['partner_id']]), 'customer_name', 'match_key'),
            'files' => array_map(fn($f) => ['id' => (int)$f['id'], 'name' => $f['original_name']], Db::all('SELECT id, original_name FROM fixed_cost_files WHERE bill_id = ? ORDER BY id', [$b['id']])),
            'can_price' => $price, 'can_edit' => Auth::can('fixed.edit'), 'can_send' => $price && Auth::can('fixed.edit') && Auth::can('settle.edit') && Auth::can('contract.cost'),
            'prices' => (object)($price ? $charge['prices'] ?? [] : []), 'parties' => (object)array_merge($parties, $charge['parties'] ?? []), 'contractors' => array_column(Db::all("SELECT contract_name AS n FROM contracts UNION SELECT contract_name FROM quotes WHERE status IN ('won', 'sent') ORDER BY 1"), 'n'),
            'quotes' => $price ? self::quotes($b['ym']) : [], 'sent' => $price ? self::sent((int)$b['id']) : null];
    }

    /** {version, moves, prices, parties, notes: {비고: 고객사 / - 당사 부담 / ? 줄마다 고르기}} */
    public function save(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $moves = self::moves($in['moves'] ?? null);
        $known = array_column(self::customers(), 'name');
        $version = Db::transaction(function () use ($req, $in, $moves, $known) {
            $b = self::find($req->id(), true);
            if ((int)($in['version'] ?? 0) !== (int)$b['version']) {
                throw new HttpException(409, '다른 직원이 먼저 고쳤습니다. 닫았다가 다시 열어 확인해 주세요.');
            }
            $known = array_merge($known, array_column(Db::all('SELECT DISTINCT customer_name AS n FROM fixed_cost_moves WHERE bill_id = ? AND customer_name IS NOT NULL', [$b['id']]), 'n'), [self::OWN]);
            $last = (int)date('t', strtotime($b['ym'] . '-01'));
            $memory = [];
            foreach ($moves as $m) {
                if ($m['day'] > $last) {
                    throw new HttpException(422, '날짜를 확인해 주세요. 파일을 다시 읽어 주세요.');
                }
                if ($m['customer_name'] !== null && !in_array($m['customer_name'], $known, true)) {
                    throw HttpException::validation(['moves' => $m['customer_name'] . ': 거래처 관리에 등록된 고객사가 아닙니다. 목록에서 골라 주세요.']);
                }
                if ($m['kind'] === 'out' && $m['customer_name'] !== null) {
                    $memory[self::key($m)][$m['customer_name']] = true;
                }
            }
            $old = json_decode((string)$b['charge'], true) ?: [];
            $charge = ['prices' => Auth::can('contract.view') ? self::prices($in['prices'] ?? null) : ($old['prices'] ?? []), 'parties' => self::names($in['parties'] ?? null)];
            Db::query('DELETE FROM fixed_cost_moves WHERE bill_id = ?', [$b['id']]);
            foreach (array_chunk($moves, 100, true) as $part) {
                $args = [];
                foreach ($part as $i => $m) {
                    array_push($args, $b['id'], $i, $m['kind'], $m['day'], $m['from_code'], $m['from_name'], $m['to_code'], $m['to_name'], $m['note'], $m['qty'], $m['customer_name']);
                }
                Db::query('INSERT INTO fixed_cost_moves (bill_id, sort, kind, day, from_code, from_name, to_code, to_name, note, qty, customer_name) VALUES ' . implode(', ', array_fill(0, count($part), '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')), $args);
            }
            foreach (Db::all('SELECT match_key FROM fixed_cost_move_customers WHERE partner_id = ? AND customer_name = ?', [$b['partner_id'], self::EACH]) as $x) {
                unset($memory[$x['match_key']]); // 줄마다 고르기로 정한 비고는 이 달에 고른 것으로 바꾸지 않음
            }
            foreach (is_array($in['notes'] ?? null) ? array_slice($in['notes'], 0, 500, true) : [] as $note => $name) { // 비고별 고객사로 직접 정한 것
                if (!is_string($name) || ($name !== self::EACH && !in_array($name, $known, true))) {
                    throw HttpException::validation(['notes' => $note . ': 비고별 고객사를 목록에서 골라 주세요.']);
                }
                $memory[self::key(['to_name' => '', 'note' => (string)$note])] = [$name => true];
            }
            foreach ($memory as $k => $names) { // 같은 하차지를 이 달에 여러 고객사로 골랐으면 다음 달에 짐작하지 않음
                if (count($names) > 1 && str_starts_with((string)$k, '*|')) {
                    continue; // 비고별로 정해 둔 것은 예외 줄이 있어도 그대로
                }
                if (count($names) === 1) {
                    Db::query('INSERT INTO fixed_cost_move_customers (partner_id, match_key, customer_name, updated_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE customer_name = VALUES(customer_name), updated_by = VALUES(updated_by)', [$b['partner_id'], $k, (string)array_key_first($names), Auth::id()]);
                } else {
                    Db::query('DELETE FROM fixed_cost_move_customers WHERE partner_id = ? AND match_key = ?', [$b['partner_id'], $k]);
                }
            }
            $v = (int)$b['version'] + 1;
            Db::update('fixed_cost_bills', ['charge' => json_encode($charge, JSON_UNESCAPED_UNICODE), 'version' => $v, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$b['id']);
            Audit::log('settlement', 'fixed_cost', (int)$b['id'], 'moves', ['ym' => $b['ym'], 'partner' => $b['partner_name'], 'rows' => count($moves)] + $charge);
            return $v;
        });
        return ['version' => $version];
    }

    /** 저장해 둔 줄로 고객사·유형마다 추가 정산 한 줄. 이미 넘긴 것이 있으면 바꿈(정산서에 넣은 뒤면 거절) */
    public function send(Request $req): array
    {
        self::guard();
        Auth::require('contract.view');
        Auth::require('contract.cost');
        ExtraController::ready();
        return Db::transaction(function () use ($req) {
            $b = self::find($req->id(), true);
            if ((int)($req->input()['version'] ?? 0) !== (int)$b['version']) {
                throw new HttpException(409, '다른 직원이 먼저 고쳤습니다. 닫았다가 다시 열어 확인해 주세요.');
            }
            self::clear((int)$b['id']);
            $charge = json_decode((string)$b['charge'], true) ?: [];
            $sum = [];
            foreach (Db::all("SELECT customer_name, qty FROM fixed_cost_moves WHERE bill_id = ? AND kind = 'out' AND customer_name IS NOT NULL AND customer_name <> ?", [$b['id'], self::OWN]) as $m) {
                foreach (json_decode($m['qty'], true) as $t => $n) {
                    $sum[$m['customer_name']][$t] = ($sum[$m['customer_name']][$t] ?? 0) + (int)$n;
                }
            }
            if (!$sum) {
                throw new HttpException(422, '청구할 고객사를 고른 출고가 없습니다.');
            }
            $won = $count = 0;
            foreach ($sum as $name => $types) {
                $name = (string)$name;
                $party = $charge['parties'][$name] ?? null;
                if (!$party) {
                    throw HttpException::validation(['parties' => $name . ': 계약사(고객사에 청구하는 곳)를 골라 주세요.']);
                }
                ksort($types);
                foreach (array_filter($types) as $t => $n) {
                    $p = $charge['prices'][$name][$t] ?? null;
                    if ($p === null) {
                        throw HttpException::validation(['prices' => "$name $t: 청구 단가 없음. 단가를 적어 주세요."]);
                    }
                    if ((int)$p === 0) {
                        continue; // 0원으로 정한 유형은 청구할 것이 없음
                    }
                    $data = ['ym' => $b['ym'], 'customer_name' => $name, 'party_name' => $party, 'party_role' => 'customer', 'section' => 'etc', 'item' => "전표비 $t", 'qty' => $n, 'unit_price' => $p, 'amount' => $n * $p,
                        'note' => '파레트 ' . number_format($n) . '매 × ' . number_format($p) . '원', 'fixed_bill_id' => (int)$b['id'], 'created_by' => Auth::id()];
                    Closing::assertOpen($data['ym'], $data['customer_name']);
                    Audit::log('settlement', 'extra', Db::insert('settlement_extras', $data), 'create', $data);
                    $won += $n * $p;
                    $count++;
                }
            }
            return ['count' => $count, 'won' => $won, 'sent' => self::sent((int)$b['id'])];
        });
    }

    /** 넘긴 줄 지우기 (고정비를 지울 때도 씀). 정산서에 들어간 것이 있으면 거절 */
    public static function clear(int $bill): void
    {
        if (Db::value('SELECT 1 FROM settlement_extras e JOIN settlement_doc_lines l ON l.id = e.line_id WHERE e.fixed_bill_id = ? LIMIT 1', [$bill])) {
            throw new HttpException(409, '이미 고객사 정산서에 들어간 전표비가 있습니다. 추가 정산 관리에서 [정산서에서 빼기]를 먼저 눌러 주세요.');
        }
        Db::query('DELETE FROM settlement_extras WHERE fixed_bill_id = ?', [$bill]);
    }

    // ───────── 도우미 ─────────

    private static function sent(int $bill): array
    {
        $r = Db::one('SELECT COUNT(*) AS n, COALESCE(SUM(e.amount), 0) AS won, COUNT(l.id) AS live FROM settlement_extras e LEFT JOIN settlement_doc_lines l ON l.id = e.line_id WHERE e.fixed_bill_id = ?', [$bill]);
        return array_map('intval', $r);
    }

    /** 고객사 약칭과, 비고에서 알아볼 정식 상호 */
    private static function customers(): array
    {
        $also = [];
        foreach (Db::all("SELECT COALESCE(NULLIF(short_name, ''), name) AS n, name FROM partners WHERE is_customer = 1") as $p) {
            if ($p['n'] !== $p['name']) {
                $also[Calc::plain($p['n'])][] = $p['name'];
            }
        }
        return array_map(fn($n) => ['name' => $n, 'also' => $also[Calc::plain($n)] ?? []], SettlementController::customers());
    }

    /** 고객사마다 "전표비" 줄: 그 달에 유효한 계약 먼저, 계약에 없으면 확정·발송한 견적(최근 것). 견적 기준값은 대신 쓰지 않음 */
    private static function quotes(string $ym): array
    {
        $end = date('Y-m-t', strtotime("$ym-01"));
        $out = $seen = [];
        $take = function (array $rows, string $label) use (&$out, &$seen) {
            foreach ($rows as $r) {
                $k = Calc::plain($r['customer_name']);
                if (($seen[$k] ?? $r['doc']) !== $r['doc']) {
                    continue; // 더 앞선 계약·견적에서 이미 찾은 고객사
                }
                if (!($got = self::fee($r['section'], json_decode((string)$r['data'], true) ?: []))) {
                    continue;
                }
                $seen[$k] = $r['doc'];
                $out[] = $got + ['customer' => $r['customer_name'], 'from' => $label . ' ' . $r['no']];
            }
        };
        $take(Db::all("SELECT CONCAT('c', c.id) AS doc, c.contract_no AS no, c.customer_name, i.section, i.data FROM contracts c JOIN contract_items i ON i.contract_id = c.id
            WHERE c.start_date <= ? AND (c.end_date IS NULL OR c.end_date >= ?) AND i.data LIKE '%전표%' ORDER BY c.start_date DESC, c.id DESC, i.sort", [$end, "$ym-01"]), '계약');
        $take(Db::all("SELECT CONCAT('q', q.id) AS doc, q.quote_no AS no, q.customer_name, i.section, i.data FROM quotes q JOIN quote_items i ON i.quote_id = q.id
            WHERE q.status IN ('won', 'sent') AND q.quote_date <= ? AND i.data LIKE '%전표%' ORDER BY FIELD(q.status, 'won', 'sent'), q.quote_date DESC, q.id DESC, i.sort", [$end]), '견적');
        return $out;
    }

    /** 견적 한 줄에서 전표비 단가와 유형(N11, EL19 …). 유형이 안 적혀 있으면 모든 유형에 씀 */
    public static function fee(string $section, array $row): ?array
    {
        // 실서버 견적은 입출고비의 적재기준 "파레트전표비", 사용기준 = 유형, 단가 = 금액. 원가 칸(운영사·하불 단가)은 보지도 내보내지도 않음
        $row = array_intersect_key($row, array_flip(['load', 'basis', 'item', 'spec', 'kind', 'apply', 'note', 'price', 'fee', 'total', 'metro']));
        $text = mb_strtoupper(implode(' ', array_filter(array_diff_key($row, ['note' => 1]), 'is_string')));
        $price = null;
        foreach (['price', 'fee', 'total', 'metro'] as $k) {
            $v = str_replace([',', ' ', '원'], '', is_scalar($row[$k] ?? null) ? (string)$row[$k] : '');
            if (preg_match('/^\d{1,9}(\.0+)?$/', $v)) {
                $price = (int)$v;
                break;
            }
        }
        if ($price === null || !str_contains(preg_replace('/\s+/u', '', $text), '전표')) {
            return null;
        }
        preg_match_all('/(?<![A-Z0-9])(?:N|EL|L|A)\d{1,3}(?!\d)/', $text, $m);
        return ['types' => array_values(array_unique($m[0])), 'price' => $price, 'text' => mb_substr(implode(' · ', array_filter(array_diff_key($row, ['price' => 1, 'fee' => 1, 'total' => 1, 'metro' => 1]), fn($v) => is_string($v) && $v !== '')), 0, 120)];
    }

    private static function key(array $m): string
    {
        $f = fn($s) => preg_replace('/\s+/u', '', (string)$s);
        return mb_substr(((string)$m['note'] === '' ? $f($m['to_name']) : '*') . '|' . $f($m['note']), 0, 191); // 비고가 있으면 하차지와 상관없이 비고로
    }

    private static function moves($list): array
    {
        $list = is_array($list) ? array_values($list) : [];
        if (count($list) > self::MAX_ROWS) {
            throw HttpException::validation(['moves' => '한 달에 ' . self::MAX_ROWS . '줄까지 저장할 수 있습니다.']);
        }
        $out = [];
        foreach ($list as $r) {
            $day = is_array($r) ? (int)($r['day'] ?? 0) : 0;
            $qty = [];
            foreach (is_array($r) && is_array($r['qty'] ?? null) ? array_slice($r['qty'], 0, 30, true) : [] as $t => $n) {
                if (preg_match(self::TYPE, (string)$t) && ($n === null || (is_int($n) && $n >= 0 && $n < 1000000))) {
                    $qty[$t] = $n;
                }
            }
            if ($day < 1 || $day > 31 || !$qty || !in_array($r['kind'] ?? '', ['out', 'in', 'ret'], true)) {
                throw new HttpException(422, '출고 내역을 다시 읽어 주세요.');
            }
            $r = array_filter($r, 'is_scalar');
            $out[] = ['kind' => $r['kind'], 'day' => $day, 'from_code' => Input::str($r, 'fromCode', 40), 'from_name' => Input::str($r, 'from', 100), 'to_code' => Input::str($r, 'toCode', 40), 'to_name' => Input::str($r, 'to', 100), 'note' => Input::str($r, 'note', 100), 'qty' => json_encode($qty, JSON_UNESCAPED_UNICODE), 'customer_name' => $r['kind'] === 'out' ? Input::str($r, 'customer', 100) : null];
        }
        return $out;
    }

    private static function prices($in): array
    {
        $out = [];
        foreach (is_array($in) ? array_slice($in, 0, 300, true) : [] as $name => $types) {
            foreach (is_array($types) ? array_slice($types, 0, 30, true) : [] as $t => $p) {
                if (preg_match(self::TYPE, (string)$t) && is_int($p) && $p >= 0 && $p < 10000000) {
                    $out[mb_substr((string)$name, 0, 100)][$t] = $p;
                }
            }
        }
        return $out;
    }

    private static function names($in): array
    {
        $out = [];
        foreach (is_array($in) ? array_slice($in, 0, 300, true) : [] as $k => $v) {
            if (is_string($v) && trim($v) !== '') {
                $out[mb_substr((string)$k, 0, 100)] = mb_substr(trim($v), 0, 100);
            }
        }
        return $out;
    }

    private static function find(int $id, bool $lock = false): array
    {
        return Db::one('SELECT * FROM fixed_cost_bills WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id]) ?: throw new HttpException(404, '없는 고정비입니다.');
    }

    private static function guard(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        try { // 업로드 뒤 setup.php(173·175) 전
            Db::value('SELECT charge FROM fixed_cost_bills LIMIT 1');
            Db::value('SELECT to_code FROM fixed_cost_moves LIMIT 1');
        } catch (\PDOException $e) {
            throw in_array($e->getCode(), ['42S02', '42S22'], true) ? new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.') : $e;
        }
    }
}
