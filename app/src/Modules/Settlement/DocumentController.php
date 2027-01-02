<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Contract\DocSend;
use App\Modules\Transport\PartnerStamp;
use App\Modules\Quote\QuoteController;

/**
 * 거래명세서·정산서 (12-22 사용자): 확정한 정산본으로 고객사용·협력사용 문서를 냄. 확정 전 정산본은 넣지 않음.
 * 문서마다 그 공급자의 금액만 응답에 담음 (협력사 문서에 고객사 단가·다른 단계 금액이 섞이지 않게).
 */
class DocumentController
{
    /** 정산월의 문서 목록 */
    public function index(Request $req): array
    {
        return self::month((string)$req->query('ym', date('Y-m')));
    }

    /** 정산 진행(ProgressController)도 씀 */
    public static function month(string $ym, bool $pairs = false): array
    {
        self::guard();
        $ym = self::ym($ym);
        ['docs' => $docs, 'missing' => $missing] = Documents::collect($rows = self::rows($ym));
        ['list' => $compares, 'hidden' => $hidden] = Documents::compare($rows, CarrierBillController::sides());
        $lines = $logs = [];
        foreach (Db::all('SELECT * FROM settlement_doc_lines WHERE ym = ? ORDER BY id', [$ym]) as $l) {
            $k = Documents::key($l['customer_name'], $l['party_name'], $l['party_role']);
            $docs[$k] ??= self::blank($l['customer_name'], $l['party_name'], $l['party_role']);
            $lines[$k][] = $l;
        }
        foreach (Db::all('SELECT * FROM settlement_doc_logs WHERE ym = ? ORDER BY id', [$ym]) as $l) {
            $logs[Documents::key($l['customer_name'], $l['party_name'], $l['party_role'])] = $l; // 마지막 기록
        }
        $items = [];
        $blocked = DocSend::blocked($ym);
        foreach ($docs as $k => $d) {
            $t = Documents::totals($d['rows'], $lines[$k] ?? []);
            $log = $logs[$k] ?? null;
            $items[] = ['customer' => $d['customer'], 'party' => $d['party'], 'role' => $d['role'], 'levels' => $d['levels'], 'rows' => count($d['rows']), 'lines' => count($lines[$k] ?? []),
                'groups' => array_column($t['groups'], 'total', 'key'), // 카테고리별 금액, 더하면 공급가액 (12-22 사용자)
                'supply' => $t['supply'], 'vat' => $t['vat'], 'total' => $t['total'], 'unknown' => $t['unknown'],
                'compare' => isset($compares[$k]) ? self::compareOut($compares[$k]) : null,
                'mailed_at' => $log['created_at'] ?? null, 'mail_changed' => $log && (float)$log['supply'] !== $t['supply'],
                'no_send' => $d['role'] === 'partner' && isset($blocked[Calc::plain($d['customer'])][Calc::plain($d['party'])])]; // 계약에서 정산서를 보내지 않기로 한 업체 (203)
        }
        usort($items, fn($a, $b) => [$a['customer'], $a['role'], $a['levels'][0] ?? 9, $a['party']] <=> [$b['customer'], $b['role'], $b['levels'][0] ?? 9, $b['party']]);
        $others = array_values(array_map([self::class, 'compareOut'], array_diff_key($compares, $docs))); // 계약에 없는 택배사·운송사, 매출 청구데이터, 모두 제외한 업체
        usort($others, fn($a, $b) => [$a['customer'], $a['party']] <=> [$b['customer'], $b['party']]);
        return ($pairs ? ['pairs' => self::pairs($ym, $docs, $lines)] : []) + ['ym' => $ym, 'items' => $items, 'others' => $others, 'hidden' => $hidden, 'missing' => (object)$missing, 'closed' => array_column(Closing::of($ym), 'customer_name'),
            'drafts' => Db::all("SELECT id, category, partner_name, customer_list FROM partner_settlements WHERE ym = ? AND status <> 'confirmed' ORDER BY id", [$ym]),
            'months' => array_column(Db::all('SELECT DISTINCT ym FROM partner_settlements ORDER BY ym DESC LIMIT 60'), 'ym')];
    }

    /** 고객사마다 누가 누구에게 정산하는지와 그 짝의 매출·매입 (정산 진행) @return array<array{customer:string,...}> */
    private static function pairs(string $ym, array $docs, array $lines): array
    {
        // 하불 구조를 정한 추가 정산은 바로 위 단계가 주는 곳
        $chains = $from = $by = $out = [];
        foreach (Db::all('SELECT chain_id, line_id, customer_name, party_name FROM settlement_extras WHERE ym = ? AND chain_id IS NOT NULL ORDER BY chain_id, tier', [$ym]) as $e) {
            $chains[$e['chain_id']][] = $e;
        }
        foreach ($chains as $list) {
            $names = [null, $list[0]['customer_name'], ...array_column($list, 'party_name')];
            foreach ($list as $i => $e) {
                $from[(int)$e['line_id']] = ['payer' => $names[$i + 1], 'above' => $names[$i]];
            }
        }
        foreach ($docs as $k => $d) {
            $by[Calc::plain($d['customer'])][$k] = $d;
        }
        foreach ($by as $list) {
            $mine = array_map(fn($l) => array_map(fn($x) => $x + ($from[(int)$x['id']] ?? []), $l), array_intersect_key($lines, $list));
            foreach (Documents::pairs($list, $mine) as $p) {
                $out[] = ['customer' => reset($list)['customer']] + $p;
            }
        }
        return $out;
    }

    /** 목록에 보일 원자료·확정·오차 (내부 확인용). 주문 내용은 오차 창에서만 */
    private static function compareOut(array $c): array
    {
        return ['groups' => (object)$c['groups']] + array_diff_key($c, ['rows' => 1, 'sources' => 1]);
    }

    /** 오차 창: 어떤 주문 때문인지 ?ym&customer&party&kind (내부 확인용, 밖으로 나가는 문서에는 쓰지 않음) */
    public function compare(Request $req): array
    {
        self::guard();
        $ym = self::ym($req->query('ym'));
        $customer = (string)$req->query('customer', '');
        $rows = self::rows($ym, $customer);
        $c = Documents::compare($rows, CarrierBillController::sides())['list'][Documents::key($customer, (string)$req->query('party', ''), (string)$req->query('kind', ''))] ?? null;
        if (!$c) {
            throw new HttpException(404, '비교할 금액이 없습니다. 새로 열어 확인해 주세요.');
        }
        ['reasons' => $reasons, 'orders' => $orders, 'rounding' => $rounding] = Documents::causes($c['rows'], $c['diff']);
        $names = []; // 청구 협력사로 고를 수 있는 업체
        foreach ($rows as $r) {
            foreach ($r['calc']['levels'] ?? [] as $l) {
                $names[$r['settlement_id']][$l['level']] ??= $l;
            }
        }
        $ids = array_keys($c['sources']);
        $sources = array_map(fn($s) => ['id' => (int)$s['id'], 'guess' => $c['sources'][$s['id']], 'bill' => (bool)$s['bill'], 'levels' => array_map(fn($l) => ['level' => $l['level'], 'name' => $l['name']], array_values($names[$s['id']] ?? []))] + $s,
            Db::all('SELECT s.id, s.category, s.partner_name, s.file_name, EXISTS(SELECT 1 FROM partner_settlement_rows r WHERE r.settlement_id = s.id AND (r.bill_row_id IS NOT NULL OR r.dispatch_id IS NOT NULL)) AS bill FROM partner_settlements s WHERE s.id IN (' . implode(',', array_fill(0, count($ids), '?')) . ') ORDER BY s.id', $ids));
        return self::compareOut($c) + ['sources' => $sources, 'reasons' => $reasons, 'rounding' => $rounding, 'order_cnt' => count($orders), 'orders' => array_slice($orders, 0, 500)];
    }

    /** 파일을 준 협력사를 정함 {partner_name}. 비교할 단계만 바뀌고 확정한 금액은 그대로 */
    public function sender(Request $req): array
    {
        self::guard();
        $name = (string)Input::str($req->input(), 'partner_name', 100);
        Db::transaction(function () use ($req, $name) {
            $s = Db::one("SELECT id, partner_name, ym, customer_list FROM partner_settlements WHERE id = ? AND status = 'confirmed' FOR UPDATE", [$req->id()]);
            if (!$s) {
                throw new HttpException(409, '확정한 정산이 아닙니다. 새로 열어 확인해 주세요.');
            }
            $names = [];
            foreach (Db::all('SELECT calc, COALESCE(bill_row_id, dispatch_id) AS bill_row_id FROM partner_settlement_rows WHERE settlement_id = ?', [$s['id']]) as $r) {
                if ($r['bill_row_id'] !== null) {
                    throw new HttpException(409, '청구데이터로 만든 정산은 청구한 업체가 정해져 있습니다.');
                }
                foreach (json_decode((string)$r['calc'], true)['levels'] ?? [] as $l) {
                    $names[$l['name']] = true;
                }
            }
            if (!isset($names[$name])) {
                throw HttpException::validation(['partner_name' => '이 정산의 계약에 있는 업체를 고르세요.']);
            }
            Closing::assertOpen($s['ym'], ...explode(', ', $s['customer_list']));
            Db::query('UPDATE partner_settlements SET partner_name = ? WHERE id = ?', [$name, $s['id']]);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'sender', ['from' => $s['partner_name'], 'to' => $name]);
        });
        return ['ok' => true];
    }

    /** 청구데이터는 있는데 아직 확정하지 않은 금액 ?ym. 매입이 있는지에 따라 기준이 달라지므로 매입·매출을 모두 볼 수 있어야 함 */
    public function pending(Request $req): array
    {
        self::guard();
        return ['items' => count(CarrierBillController::sides()) === 2 ? BillSource::pending(self::ym($req->query('ym')), (bool)$req->query('done')) : []];
    }

    /** 문서 하나 ?ym&customer&party&role */
    public function show(Request $req): array
    {
        self::guard();
        [$ym, $customer, $party, $role] = self::target(['ym' => $req->query('ym'), 'customer' => $req->query('customer'), 'party' => $req->query('party'), 'role' => $req->query('role')]);
        ['docs' => $docs, 'missing' => $missing] = Documents::collect($rows = self::rows($ym, $customer));
        $d = $docs[Documents::key($customer, $party, $role)] ?? self::blank($customer, $party, $role);
        $args = [$ym, $customer, $party, $role];
        $where = 'ym = ? AND customer_name = ? AND party_name = ? AND party_role = ?';
        $lines = array_map(fn($l) => ['id' => (int)$l['id'], 'section' => $l['section'], 'item' => $l['item'], 'amount' => (float)$l['amount'], 'note' => $l['note'],
            'qty' => $l['qty'] === null ? null : (float)$l['qty'], 'date' => $l['item_date'], 'recipient' => $l['recipient'], 'goods' => $l['goods'], 'remark' => $l['remark']], // 추가 정산에서 넣은 줄이면 기타정산 시트에 나가는 칸 (198)
            Db::all("SELECT l.*, e.qty, e.item_date, e.recipient, e.goods, e.remark FROM settlement_doc_lines l LEFT JOIN settlement_extras e ON e.line_id = l.id WHERE l." . str_replace(' AND ', ' AND l.', $where) . ' ORDER BY l.id', $args));
        $from = self::company($party);
        $to = $role === 'customer' ? [self::company($customer)] : array_map([self::class, 'company'], $d['payers']);
        $mail = $role === 'customer' ? $to[0] : $from; // 고객사 문서는 고객사에게, 협력사 정산서는 그 협력사에게
        $details = [];
        foreach ($d['rows'] as $r) {
            if ($r['amount'] !== null) {
                $details[$r['group']][] = $r['detail'];
            }
        }
        $cols = DocColumns::of($customer, $role);
        if (isset($details['handling'])) {
            $details['handling'] = DocColumns::fill($details['handling'], $cols, $customer, $role);
        }
        $sources = array_values(array_unique(array_column($d['rows'], 'settlement_id')));
        $stock = Documents::stock($rows, $party, $role);
        return ['columns' => ['all' => DocColumns::ALL, 'on' => $cols], 'ym' => $ym, 'customer' => $customer, 'party' => $party, 'role' => $role, 'no_send' => DocSend::isBlocked($ym, $customer, $party, $role), 'closed' => isset(Closing::of($ym)[Calc::plain($customer)]), 'customer_info' => self::company($customer), 'from' => $from, 'to' => $to, 'mail_name' => $mail['short'],
            'contacts' => $mail['id'] ? Db::all("SELECT name, email, duty, recv_email FROM partner_contacts WHERE partner_id = ? AND COALESCE(email, '') <> '' ORDER BY recv_email DESC, is_primary DESC, sort, id", [$mail['id']]) : [],
            'memos' => self::memos($ym, $customer, $docs, [$party, $role]),
            'lines' => $lines, 'receipts' => Receipts::forDoc($ym, $customer, $party, $role), 'details' => (object)$details, 'stock' => $stock, 'stamp' => $stock['items'] ? PartnerStamp::of($from['id']) : null, // 도장은 확인자(공급자)의 것만
             'missing' => $role === 'customer' ? ($missing[$customer] ?? 0) : 0,
            'sources' => $sources ? Db::all('SELECT id, category, partner_name, file_name FROM partner_settlements WHERE id IN (' . implode(',', array_fill(0, count($sources), '?')) . ') ORDER BY id', $sources) : [],
            'logs' => Db::all("SELECT l.created_at, l.mail_to, l.files, l.supply, u.name AS user_name FROM settlement_doc_logs l LEFT JOIN users u ON u.id = l.created_by WHERE l.ym = ? AND l.customer_name = ? AND l.party_name = ? AND l.party_role = ? ORDER BY l.id DESC LIMIT 20", $args),
            'form' => array_map(fn($f) => ['label' => $f[0], 'items' => $f[1]], Documents::FORM)] + Documents::totals($d['rows'], $lines);
    }

    /**
     * 정산비고를 적을 수 있는 이 고객사의 문서들: 확정한 정산에 있는 단계, 직접 만든 문서, 지금 열어 둔 문서
     * @param array{0:string,1:string} $open 지금 열어 둔 문서의 [공급자, 구분]
     * @return array[] [{party, role, levels, open, memo}] 고객사 문서 다음에 1차부터
     */
    private static function memos(string $ym, string $customer, array $docs, array $open): array
    {
        $list = [];
        foreach ($docs as $k => $d) {
            $list[$k] = ['party' => $d['party'], 'role' => $d['role'], 'levels' => $d['levels']];
        }
        foreach ([...array_map('array_values', Db::all('SELECT DISTINCT party_name, party_role FROM settlement_doc_lines WHERE ym = ? AND customer_name = ?', [$ym, $customer])), $open] as [$party, $role]) {
            $list[Documents::key($customer, $party, $role)] ??= ['party' => $party, 'role' => $role, 'levels' => []];
        }
        $memo = [];
        foreach (Db::all('SELECT party_name, party_role, memo FROM settlement_doc_memos WHERE ym = ? AND customer_name = ?', [$ym, $customer]) as $m) {
            $memo[Documents::key($customer, $m['party_name'], $m['party_role'])] = $m['memo'];
        }
        $at = Documents::key($customer, ...$open);
        foreach ($list as $k => &$d) {
            $d += ['open' => $k === $at, 'memo' => $memo[$k] ?? ''];
        }
        unset($d);
        usort($list, fn($a, $b) => [$a['role'], $a['levels'][0] ?? 9, $a['party']] <=> [$b['role'], $b['levels'][0] ?? 9, $b['party']]);
        return $list;
    }

    /** 정산비고 저장 {ym, customer, party, role, memo, targets: [{party, role, before}]}. 고른 문서에 같은 문구를 넣고, 비우면 지움. before = 창을 열 때의 문구 */
    public function saveColumns(Request $req): array
    {
        self::guard();
        $in = $req->input();
        [, $customer, , $role] = self::target($in);
        DocColumns::save($customer, $role, $in['cols'] ?? null);
        return ['ok' => true];
    }

    public function saveMemos(Request $req): array
    {
        self::guard();
        $in = $req->input();
        [$ym, $customer, $party, $role] = self::target($in);
        $clean = fn($v) => is_string($v) ? trim(preg_replace('/[ \t]+$/m', '', str_replace(["\r\n", "\r"], "\n", $v)), "\n") : '';
        $memo = $clean($in['memo'] ?? '');
        if (trim($memo) === '') {
            $memo = '';
        }
        if (mb_strlen($memo) > 500 || substr_count($memo, "\n") > 5) {
            throw HttpException::validation(['memo' => '정산서의 비고 칸은 여섯 줄입니다. 6줄, 500자 안으로 줄여 주세요.']);
        }
        $targets = is_array($in['targets'] ?? null) ? array_slice($in['targets'], 0, 100) : [];
        if (!$targets) {
            throw HttpException::validation(['targets' => '문구를 넣을 문서를 고르세요.']);
        }
        ['docs' => $docs] = Documents::collect(self::rows($ym, $customer));
        Db::transaction(function () use ($ym, $customer, $party, $role, $docs, $targets, $memo, $clean) {
            Closing::assertOpen($ym, $customer);
            $old = [];
            foreach (Db::all('SELECT * FROM settlement_doc_memos WHERE ym = ? AND customer_name = ? FOR UPDATE', [$ym, $customer]) as $m) {
                $old[Documents::key($customer, $m['party_name'], $m['party_role'])] = $m;
            }
            $can = array_column(array_map(fn($d) => [Documents::key($customer, $d['party'], $d['role']), $d], self::memos($ym, $customer, $docs, [$party, $role])), 1, 0);
            foreach ($targets as $t) {
                $k = is_array($t) && is_string($t['party'] ?? null) && is_string($t['role'] ?? null) ? Documents::key($customer, $t['party'], $t['role']) : '';
                if (!isset($can[$k])) {
                    throw HttpException::validation(['targets' => '이 정산에 없는 문서가 들어 있습니다. 새로 열어 다시 골라 주세요.']);
                }
                $was = $old[$k]['memo'] ?? '';
                if ($was !== $clean($t['before'] ?? '')) {
                    throw new HttpException(409, "그사이 {$can[$k]['party']} 문서의 정산비고가 바뀌었습니다. 새로 열어 확인해 주세요.");
                }
                if ($was === $memo) {
                    continue;
                }
                $row = ['ym' => $ym, 'customer_name' => $customer, 'party_name' => $can[$k]['party'], 'party_role' => $can[$k]['role']];
                $id = (int)($old[$k]['id'] ?? 0);
                if ($memo === '') {
                    Db::query('DELETE FROM settlement_doc_memos WHERE id = ?', [$id]);
                } elseif ($id) {
                    Db::query('UPDATE settlement_doc_memos SET memo = ?, updated_by = ? WHERE id = ?', [$memo, Auth::id(), $id]);
                } else {
                    $id = Db::insert('settlement_doc_memos', $row + ['memo' => $memo, 'updated_by' => Auth::id()]);
                }
                $old[$k] = ['id' => $id, 'memo' => $memo];
                Audit::log('settlement', 'doc_memo', $id, $memo === '' ? 'delete' : 'save', $row + ['memo' => [$was, $memo]]);
            }
        });
        return ['ok' => true];
    }

    /** 정산본에 없는 항목 추가 {ym, customer, party, role, section, item, amount, note} */
    public function addLine(Request $req): array
    {
        self::guard();
        $in = $req->input();
        [$ym, $customer, $party, $role] = self::target($in);
        \App\Modules\Core\Names::partner($customer, 'party', '고객사', null, SettlementController::customers()); // 문서는 이름 글자로 묶이므로 고치지 않고 확인만
        \App\Modules\Core\Names::partner($party, 'party', '공급자', null, array_merge(ExtraController::partners(), array_column(Db::all('SELECT DISTINCT contract_name FROM contracts'), 'contract_name')));
        $section = (string)($in['section'] ?? '');
        $item = Input::str($in, 'item', 50);
        $amount = is_scalar($in['amount'] ?? null) ? str_replace([',', ' '], '', (string)$in['amount']) : '';
        $err = [];
        if (!isset(Documents::FORM[$section])) {
            $err['section'] = '구분을 고르세요.';
        }
        if (!$item) {
            $err['item'] = '내역을 적어 주세요.';
        }
        if (!is_numeric($amount) || (float)$amount == 0.0 || abs((float)$amount) > 1e11) {
            $err['amount'] = '금액을 숫자로 적어 주세요. 빼는 금액은 앞에 -를 붙입니다.';
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        $row = ['ym' => $ym, 'customer_name' => $customer, 'party_name' => $party, 'party_role' => $role, 'section' => $section, 'item' => $item, 'amount' => round((float)$amount), 'note' => Input::str($in, 'note', 200)];
        $id = Db::transaction(function () use ($row) {
            Closing::assertOpen($row['ym'], $row['customer_name']);
            $id = Db::insert('settlement_doc_lines', $row + ['created_by' => Auth::id()]);
            Audit::log('settlement', 'doc_line', $id, 'create', $row);
            return $id;
        });
        return ['id' => $id];
    }

    public function deleteLine(Request $req): array
    {
        self::guard();
        $l = Db::one('SELECT * FROM settlement_doc_lines WHERE id = ?', [$req->id()]);
        if (!$l) {
            throw new HttpException(404, '이미 삭제한 항목입니다.');
        }
        Db::transaction(function () use ($l) {
            Closing::assertOpen($l['ym'], $l['customer_name']);
            Db::query('DELETE FROM settlement_doc_lines WHERE id = ?', [$l['id']]);
            Audit::log('settlement', 'doc_line', (int)$l['id'], 'delete', $l);
        });
        return ['ok' => true];
    }

    /** 메일 파일을 만든 기록 {ym, customer, party, role, to[], files, supply} */
    public function log(Request $req): array
    {
        self::guard();
        $in = $req->input();
        [$ym, $customer, $party, $role] = self::target($in);
        if (DocSend::isBlocked($ym, $customer, $party, $role)) {
            throw new HttpException(409, DocSend::SAY);
        }
        NoneMark::assertNone($customer, NoneMark::waitingOutput($ym, $customer), '정산서를 출력');
        $to = array_slice(array_values(array_filter(is_array($in['to'] ?? null) ? $in['to'] : [], fn($x) => is_string($x) && filter_var($x, FILTER_VALIDATE_EMAIL))), 0, 20);
        Db::insert('settlement_doc_logs', ['ym' => $ym, 'customer_name' => $customer, 'party_name' => $party, 'party_role' => $role, 'mail_to' => mb_substr(implode(', ', $to), 0, 1000),
            'files' => (string)Input::str($in, 'files', 100), 'supply' => round((float)Input::num($in, 'supply')), 'created_by' => Auth::id()]);
        return ['ok' => true];
    }

    private static function blank(string $customer, string $party, string $role): array
    {
        return ['customer' => $customer, 'party' => $party, 'role' => $role, 'levels' => [], 'payers' => [], 'rows' => []];
    }

    /** 그 달에 확정한 정산본의 줄 */
    public static function rows(string $ym, ?string $customer = null): array
    {
        $out = [];
        foreach (Db::all("SELECT r.settlement_id, s.partner_name, s.file_name, s.vat_in, r.bill_row_id, r.section, r.customer_name, r.order_no, r.data, r.calc, r.resolve_as FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id
            WHERE s.ym = ? AND s.status = 'confirmed'" . ($customer === null ? '' : ' AND r.customer_name = ?') . ' ORDER BY s.id, r.sort, r.id', $customer === null ? [$ym] : [$ym, $customer]) as $r) {
            $data = json_decode((string)$r['data'], true) ?: [];
            $calc = json_decode((string)$r['calc'], true) ?: [];
            if ((int)$r['vat_in'] === 1 && Calc::base($r['section']) === 'parcel' && ($r['bill_row_id'] === null || (isset($calc['claim']) && abs(Calc::claim($data) - $calc['claim']) > 1))) { // 부가세를 빼고 확정한 원자료
                $data = Calc::withoutVat($data);
            }
            if (isset($data['order_no'])) {
                $r['order_no'] = $data['order_no'] = Calc::waybill($r['section'], (string)$data['order_no']);
            }
            if ($r['section'] === 'handling') {
                $r['order_no'] = SettlementController::shownNo('handling', $data);
            }
            if ($trip = $calc['trip'] ?? null) { // 수송 정산에서 불러온 줄: 확정한 때 청구한 업체. 청구가 없었으면 배차의 운송사
                $data['carrier'] = $trip['billed_by'] ?? $trip['haul_carrier'] ?? $trip['carrier'];
            }
            $data = StockMoves::named($r['section'], $r['customer_name'], $data);
            $out[] = ['settlement_id' => (int)$r['settlement_id'], 'data' => $data, 'calc' => $calc] + $r;
        }
        return $out;
    }

    /** 거래처 정보. 문서에는 약칭이 아니라 정식 상호명을 씀 */
    private static function company(string $name): array
    {
        static $all = null;
        $all ??= Db::all("SELECT id, name, short_name, biz_no, ceo_name, biz_type, biz_item, address FROM partners ORDER BY status = 'active' DESC, id");
        foreach (['short_name', 'name'] as $col) {
            foreach ($all as $p) {
                if (trim((string)$p[$col]) !== '' && Calc::plain($p[$col]) === Calc::plain($name)) {
                    return ['id' => (int)$p['id'], 'short' => $name] + $p;
                }
            }
        }
        return ['id' => null, 'short' => $name, 'name' => $name, 'biz_no' => null, 'ceo_name' => null, 'biz_type' => null, 'biz_item' => null, 'address' => null];
    }

    /** @return array{0:string,1:string,2:string,3:string} */
    private static function target(array $in): array
    {
        $customer = Input::str($in, 'customer', 100);
        $party = Input::str($in, 'party', 100);
        $role = $in['role'] ?? '';
        if (!$customer || !$party || !in_array($role, ['customer', 'partner'], true)) {
            throw HttpException::validation(['party' => '고객사와 공급자를 고르세요.']);
        }
        return [self::ym($in['ym'] ?? ''), $customer, $party, $role];
    }

    private static function ym($v): string
    {
        if (!is_string($v) || !preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $v)) {
            throw HttpException::validation(['ym' => '정산월을 고르세요.']);
        }
        return $v;
    }

    private static function guard(): void
    {
        QuoteController::internal();
        Auth::require('contract.cost');
        try { // 업로드 뒤 setup.php(051) 전: 서버 오류 대신 안내
            Db::value('SELECT 1 FROM settlement_doc_logs LIMIT 1');
            Db::value('SELECT category FROM partner_settlements LIMIT 1'); // 054
            Db::value('SELECT vat_in FROM partner_settlements LIMIT 1'); // 119
            Db::value('SELECT 1 FROM settlement_doc_memos LIMIT 1'); // 126
            Db::value('SELECT chain_id FROM settlement_extras LIMIT 1'); // 198
            Db::value('SELECT 1 FROM settlement_doc_columns LIMIT 1'); // 201
        } catch (\PDOException $e) {
            if (in_array($e->getCode(), ['42S02', '42S22'], true)) {
                throw new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.');
            }
            throw $e;
        }
    }
}
