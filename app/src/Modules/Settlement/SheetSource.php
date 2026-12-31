<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Parts;
use App\Core\Request;

/**
 * 구글 시트를 원자료로 택배비 정산을 만듦 (12-31 사용자: 홈케어_택배는 "롯데택배_홈케어" 시트에서 가져옴).
 *  - 시트를 공개하지 않고 구글 쪽 코드(www/assets/js/settle-sheet-script.js)가 보냄. ERP 는 시트에 아무것도 적지 않음
 *  - 예전 정산 엑셀과 같은 방식: 품목명마다 정산등급 하나. 시트의 고객사 이름(shop)과 청구단가(ask)로 계약 단가를 추천하고 사람이 확정
 *  - 시트의 청구단가는 계약사 단가와, 롯데 청구데이터의 금액은 롯데택배 단가와 대조. 둘 다 참고이고 금액은 늘 계약 단가
 *  - 롯데 청구데이터와는 운송장번호로 이음 (세변합·운임타입·지불조건·기타비용)
 */
class SheetSource
{
    private const SECTIONS = ['parcel', 'return'];
    private const MAX_ROWS = 30000;
    private const CHUNK = 5000;
    /** 정산 줄에서 시트를 따라 바뀌는 칸 */
    private const FIELDS = ['date', 'order_no', 'recipient', 'address', 'item', 'shop', 'note', 'ask', 'ask_text'];
    private static ?array $cache = null;

    /* ---------- 구글 시트 연결 ---------- */

    private static function allowed(): bool
    {
        return in_array(Auth::user()['role'] ?? '', ['ceo', 'lead'], true);
    }

    private static function guard(): void
    {
        SettlementController::guard();
        if (!self::allowed()) {
            throw new HttpException(403, '구글 시트 연결은 대표와 수석매니저만 할 수 있습니다.');
        }
    }

    /** 시트로 정산하는 고객사. 연결하지 않았거나 업데이트 전이면 null */
    public static function customer(): ?string
    {
        return self::all()['customer'] ?? null;
    }

    private static function state(): array
    {
        $s = self::all();
        return ['customer' => $s['customer'] ?? null, 'connected' => !empty($s['key_hash']), 'at' => $s['push_at'] ?? null, 'title' => $s['title'] ?? null, 'skipped' => (int)($s['skipped'] ?? 0),
            'stale' => !empty($s['push_at']) && time() - strtotime($s['push_at']) > 3 * 3600, 'can' => self::allowed()];
    }

    /** 연결 코드의 키를 새로 만듦 {customer}. 이전 코드는 멈춤 */
    public function newKey(Request $req): array
    {
        self::guard();
        $customer = (string)Input::str($req->input(), 'customer', 100);
        if (!in_array($customer, SettlementController::customers(), true)) {
            throw HttpException::validation(['customer' => '이 시트로 정산할 고객사를 고르세요.']);
        }
        $key = bin2hex(random_bytes(24));
        self::put(['key_hash' => hash('sha256', $key), 'customer' => $customer]);
        Audit::log('settlement', 'sheet_key', null, 'create', ['customer' => $customer]);
        return ['key' => $key];
    }

    public function dropKey(Request $req): array
    {
        self::guard();
        self::put(['key_hash' => null]);
        Audit::log('settlement', 'sheet_key', null, 'delete');
        return ['ok' => true];
    }

    /** 구글에서 받음. {title, from, skipped, rows: [[일자, 택배사, 운송장번호, 비고, 고객사, 받는 분, 주소 앞부분, 품목명, 수량, 청구단가, 선불·착불]]}. ?same=1 은 바뀐 것이 없다는 알림 */
    public function push(Request $req): array
    {
        $hash = self::all()['key_hash'] ?? null;
        if (!$hash || !hash_equals($hash, hash('sha256', $_SERVER['HTTP_X_ERP_KEY'] ?? ''))) {
            throw new HttpException(403, '연결 키가 맞지 않습니다. ERP 정산 검증의 [구글 시트 연결]에서 새 코드를 받아 주세요.');
        }
        if ($req->query('same')) {
            self::put(['push_at' => date('Y-m-d H:i:s')]);
            return ['ok' => true];
        }
        $id = (string)$req->query('id', '');
        $of = (int)$req->query('of', 1);
        Parts::put('psheet', $id, $n = (int)$req->query('n', -1), (string)file_get_contents('php://input'));
        if ($n < $of - 1) {
            return ['ok' => true];
        }
        $in = json_decode((string)file_get_contents(Parts::join('psheet', $id, $of)), true);
        $from = self::day($in['from'] ?? null);
        if (!$from || !is_array($in['rows'] ?? null) || !$in['rows']) {
            throw new HttpException(422, '보낸 자료를 읽지 못했습니다.');
        }
        if (count($in['rows']) > self::MAX_ROWS) {
            throw new HttpException(422, '한 번에 ' . number_format(self::MAX_ROWS) . '줄까지 받을 수 있습니다.');
        }
        return Db::transaction(function () use ($in, $from) {
            self::all(true); // 겹쳐 와도 차례로 처리
            $rows = self::read($in['rows'], $from);
            if (!$rows) {
                throw new HttpException(422, '시트에서 읽을 수 있는 줄이 없습니다.');
            }
            $sum = self::store($rows, $from);
            self::put(['push_at' => date('Y-m-d H:i:s'), 'title' => Input::str($in, 'title', 100), 'skipped' => (string)(int)($in['skipped'] ?? 0)]);
            return ['ok' => true] + $sum;
        }, 3);
    }

    /** 시트의 줄 → [열쇠 => {date, section, sort, data}] */
    public static function read(array $list, string $from): array
    {
        $out = $seen = [];
        foreach (array_values($list) as $i => $r) {
            if (!is_array($r)) {
                continue;
            }
            [$date, $courier, $no, $note, $shop, $name, $addr, $item, $qty, $ask, $pay] = array_map(fn($v) => is_scalar($v) ? trim((string)preg_replace('/\s+/u', ' ', (string)$v)) : '', array_pad(array_slice(array_values($r), 0, 11), 11, ''));
            $date = self::day($date);
            if (!$date || $date < $from || ($item === '' && $no === '')) {
                continue;
            }
            $section = preg_match('/반품|회수/u', $courier) ? 'return' : 'parcel';
            $digits = preg_replace('/[\s-]/', '', $no);
            $real = preg_match('/^\d{10,14}$/', $digits) === 1; // "택배반품", "미출고"처럼 번호 대신 적은 말은 비고로
            $data = ['date' => $date, 'carrier' => trim(preg_replace('/\s*-?\s*(반품|회수)\s*$/u', '', $courier)), 'shop' => mb_substr($shop, 0, 100), 'recipient' => mb_substr($name, 0, 100),
                'address' => mb_substr(implode(' ', array_slice(explode(' ', $addr), 0, 3)), 0, 200), 'item' => mb_substr($item, 0, 200)];
            $data['order_no'] = $real ? $digits : '';
            $price = str_replace(['₩', '￦', '원', ',', ' '], '', $ask);
            if (is_numeric($price) && abs((float)$price) < 1e9) {
                $data['ask'] = round((float)$price, 2) + 0;
            } else {
                $data['ask_text'] = mb_substr($ask, 0, 50);
            }
            $more = [$real ? '' : $no, $note, is_numeric($qty) && (float)$qty > 1 ? "수량 $qty" : '', preg_match('/착불|후불/u', $pay) ? $pay : ''];
            $data['note'] = mb_substr(SettlementController::mask(implode(' · ', array_filter($more, 'strlen'))), 0, 200);
            $data = array_filter($data, fn($v) => $v !== '') + ['no_amount' => 1];
            $key = $real ? substr($date, 0, 7) . "|$section|$digits" : implode('|', [$date, $section, $shop, $name, $item, $no]); // 달마다 따로 세어야 지난달부터만 받아도 열쇠가 같음
            $n = $seen[$key] = ($seen[$key] ?? 0) + 1;
            $out[sha1("$key|$n")] = ['date' => $date, 'section' => $section, 'sort' => $i, 'data' => $data];
        }
        return $out;
    }

    private static function store(array $rows, string $from): array
    {
        $have = array_column(Db::all('SELECT row_key, work_date, section, sort, data FROM parcel_sheet_rows WHERE work_date >= ?', [$from]), null, 'row_key');
        $save = [];
        foreach ($rows as $key => $r) {
            $new = [(string)$key, $r['date'], $r['section'], $r['sort'], json_encode($r['data'], JSON_UNESCAPED_UNICODE)];
            $old = $have[$key] ?? null;
            if (!$old || [$old['work_date'], $old['section'], (int)$old['sort'], $old['data']] !== array_slice($new, 1)) {
                $save[] = $new;
            }
        }
        foreach (array_chunk($save, 200) as $part) {
            Db::query('INSERT INTO parcel_sheet_rows (row_key, work_date, section, sort, data) VALUES ' . implode(',', array_fill(0, count($part), '(?,?,?,?,?)')) . '
                ON DUPLICATE KEY UPDATE work_date = VALUES(work_date), section = VALUES(section), sort = VALUES(sort), data = VALUES(data)', array_merge(...$part));
        }
        $gone = array_map('strval', array_keys(array_diff_key($have, $rows)));
        foreach (array_chunk($gone, 500) as $part) {
            Db::query('DELETE FROM parcel_sheet_rows WHERE row_key IN (' . implode(',', array_fill(0, count($part), '?')) . ')', $part);
        }
        return ['rows' => count($rows), 'saved' => count($save), 'removed' => count($gone)];
    }

    /* ---------- 정산 만들기 ---------- */

    /** 가져올 수 있는 줄 ?ym&customer. customer 를 비우면 연결 상태만 */
    public function preview(Request $req): array
    {
        SettlementController::guard();
        $out = ['sheet' => self::state(), 'items' => []];
        $customer = (string)$req->query('customer', '');
        if ($customer === '' || $customer !== self::customer()) {
            return $out;
        }
        $ym = SettlementController::ym($req->query('ym'));
        foreach (self::SECTIONS as $section) {
            $all = self::month($ym, $section);
            $free = self::unused($all, $customer, $section);
            $out['items'][] = ['section' => $section, 'cnt' => count($free), 'used' => count($all) - count($free), 'bills' => count(self::bills($free, $customer)),
                'made' => (int)Db::value('SELECT COUNT(*) FROM partner_settlements WHERE ym = ? AND customer_list = ? AND category = ?', [$ym, $customer, $section])];
        }
        return $out;
    }

    /** 정산 만들기 {ym, customer, sections[]} */
    public function make(Request $req): array
    {
        SettlementController::guard();
        $in = $req->input();
        $customer = (string)Input::str($in, 'customer', 100);
        if ($customer === '' || $customer !== self::customer()) {
            throw HttpException::validation(['customer' => '구글 시트를 연결한 고객사가 아닙니다.']);
        }
        $ym = SettlementController::ym($in['ym'] ?? '');
        $sections = array_values(array_intersect(self::SECTIONS, is_array($in['sections'] ?? null) ? $in['sections'] : []));
        $ids = self::once(fn() => Db::transaction(function () use ($ym, $customer, $sections) {
            $ids = [];
            foreach ($sections as $section) {
                $rows = self::joined(self::unused(self::month($ym, $section), $customer, $section), $customer);
                $parts = array_chunk($rows, self::CHUNK, true);
                foreach ($parts as $n => $part) {
                    $ids[] = self::create($ym, $customer, $section, $part, count($parts) > 1 ? ' (' . ($n + 1) . '/' . count($parts) . ')' : '');
                }
            }
            return $ids;
        }));
        if (!$ids) {
            throw HttpException::validation(['sections' => '가져올 줄이 없습니다.']);
        }
        return ['id' => $ids[0], 'ids' => $ids];
    }

    private static function create(string $ym, string $customer, string $section, array $part, string $suffix): int
    {
        $carriers = array_unique(array_filter(array_map(fn($r) => $r['data']['carrier'] ?? '', $part), 'strlen'));
        $i = 0;
        return SettlementController::create([
            'ym' => $ym, 'category' => $section, 'customer_list' => $customer, 'partner_name' => mb_substr(implode(', ', $carriers), 0, 100),
            'file_name' => mb_substr('구글 시트 ' . (self::all()['title'] ?? ''), 0, 180) . $suffix,
        ], array_map(function ($r, $key) use (&$i, $section, $customer) {
            return [$i++, $section, $customer, $r['data'], $r['bill'], null, (string)$key];
        }, $part, array_keys($part)));
    }

    /** 확정 전 정산이 시트·롯데 청구데이터와 달라진 것. 시트로 만든 정산이 아니면 null @return array{new:array,changed:array,gone:array,bills:array}|null 열쇠 => 줄 (gone 은 줄 번호) */
    private static function gap(array $s, array $rows): ?array
    {
        $mine = array_column(array_filter($rows, fn($r) => ($r['sheet_key'] ?? null) !== null), null, 'sheet_key');
        $customer = (string)$s['customer_list'];
        if (!$mine || $s['status'] === 'confirmed' || $customer !== self::customer()) {
            return null;
        }
        $now = self::month($s['ym'], (string)$s['category']);
        if (!$now) {
            return null; // 연결이 끊겨 비었을 수 있으므로 모두 빠진 것으로 보지 않음
        }
        $out = ['new' => self::unused($now, $customer, (string)$s['category']), 'changed' => [], 'gone' => [], 'bills' => []];
        $open = [];
        foreach ($mine as $key => $r) {
            $data = json_decode((string)$r['data'], true) ?: [];
            $new = $now[$key]['data'] ?? null;
            if ($new === null) {
                $out['gone'][] = (int)$r['id'];
                continue;
            }
            $pick = fn(array $d) => array_replace(array_fill_keys(self::FIELDS, null), array_intersect_key($d, array_flip(self::FIELDS)));
            if ($pick($data) != $pick($new)) {
                $out['changed'][$key] = array_diff_key($data, array_flip(self::FIELDS)) + array_intersect_key($new, array_flip(self::FIELDS));
            }
            if ($r['bill_row_id'] === null) {
                $open[$key] = ['data' => $new];
            }
        }
        $out['bills'] = self::bills($open, $customer);
        return $out;
    }

    /** 화면에 보일 건수 */
    public static function gapCount(array $s, array $rows): ?array
    {
        $g = self::gap($s, $rows);
        return $g ? array_map('count', $g) : null;
    }

    /** 확정 전 정산을 지금 시트와 맞춤: 새 줄은 넣고, 바뀐 칸은 고치고, 시트에서 없어진 줄은 뺌. 롯데 청구데이터도 이음. 처리해 둔 내용은 그대로 */
    public function refresh(Request $req): array
    {
        SettlementController::guard();
        return self::once(fn() => Db::transaction(function () use ($req) {
            $s = SettlementController::draft($req->id());
            $rows = SettlementController::rows((int)$s['id']);
            $g = self::gap($s, $rows);
            if (!$g) {
                throw new HttpException(409, '구글 시트로 만든 확정 전 정산이 아니거나, 받아 둔 시트 자료가 없습니다.');
            }
            foreach ($rows as $r) {
                $key = $r['sheet_key'];
                $bill = $key === null ? null : $g['bills'][$key] ?? null;
                if (!$bill && !isset($g['changed'][$key ?? ''])) {
                    continue;
                }
                $data = $g['changed'][$key] ?? (json_decode((string)$r['data'], true) ?: []);
                $data = $bill ? self::withBill($data, $bill) : $data;
                Db::update('partner_settlement_rows', ['data' => json_encode((object)$data, JSON_UNESCAPED_UNICODE), 'order_no' => $data['order_no'] ?? null] + ($bill ? ['bill_row_id' => (int)$bill['id']] : []), (int)$r['id']);
            }
            foreach (array_chunk($g['gone'], 500) as $part) {
                Db::query('DELETE FROM partner_settlement_rows WHERE id IN (' . implode(',', $part) . ')');
            }
            if ($g['new']) {
                $sort = $rows ? max(array_map(fn($r) => (int)$r['sort'], $rows)) + 1 : 0;
                $add = [];
                foreach (self::joined($g['new'], (string)$s['customer_list']) as $key => $r) {
                    $add[] = [$sort++, $s['category'], $s['customer_list'], $r['data'], $r['bill'], null, (string)$key];
                }
                SettlementController::addRows((int)$s['id'], $add);
            }
            SettlementController::touch($s);
            $n = array_map('count', $g);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'sheet', $n);
            return ['ok' => true] + $n;
        }));
    }

    private static function once(callable $f): array
    {
        try {
            return $f();
        } catch (\PDOException $e) {
            if ($e->getCode() === '23000') {
                throw new HttpException(409, '다른 직원이 같은 줄을 먼저 가져갔습니다. 새로 열어 확인해 주세요.');
            }
            throw $e;
        }
    }

    /** 그 달 시트의 줄 @return array<string,array{data:array}> */
    private static function month(string $ym, string $section): array
    {
        $out = [];
        foreach (Db::all('SELECT row_key, data FROM parcel_sheet_rows WHERE work_date BETWEEN ? AND ? AND section = ? ORDER BY work_date, sort, id', ["$ym-01", date('Y-m-t', strtotime("$ym-01")), $section]) as $r) {
            $out[$r['row_key']] = ['data' => json_decode($r['data'], true) ?: []];
        }
        return $out;
    }

    /** 아직 어느 정산에도 넣지 않은 줄. 파일이나 청구데이터로 넣은 같은 운송장번호도 넣은 것으로 봄 */
    private static function unused(array $rows, string $customer, string $section): array
    {
        foreach (array_chunk(array_map('strval', array_keys($rows)), 500) as $part) {
            $marks = implode(',', array_fill(0, count($part), '?'));
            foreach (Db::all("SELECT sheet_key FROM partner_settlement_rows WHERE sheet_key IN ($marks)", $part) as $r) {
                unset($rows[$r['sheet_key']]);
            }
        }
        $by = [];
        foreach ($rows as $key => $r) {
            foreach (isset($r['data']['order_no']) ? Calc::waybillForms($r['data']['order_no']) : [] as $form) {
                $by[$form][] = $key;
            }
        }
        foreach (array_chunk(array_map('strval', array_keys($by)), 500) as $part) {
            $marks = implode(',', array_fill(0, count($part), '?'));
            foreach (Db::all("SELECT DISTINCT order_no FROM partner_settlement_rows WHERE customer_name = ? AND section = ? AND sheet_key IS NULL AND order_no IN ($marks)", array_merge([$customer, $section], $part)) as $r) {
                foreach ($by[$r['order_no']] ?? [] as $key) {
                    unset($rows[$key]);
                }
            }
        }
        return $rows;
    }

    /** 운송장번호가 같은 택배사 청구데이터(매입). 이미 정산에 쓴 줄은 뺌 @return array<string,array> 시트 줄의 열쇠 => 청구 줄 */
    private static function bills(array $rows, string $customer): array
    {
        $by = $out = [];
        foreach ($rows as $key => $r) {
            foreach (isset($r['data']['order_no']) ? Calc::waybillForms($r['data']['order_no']) : [] as $form) {
                $by[$form] ??= $key;
            }
        }
        foreach (array_chunk(array_map('strval', array_keys($by)), 500) as $part) {
            foreach (Db::all("SELECT r.*, r.amount / IF(b.vat_included = 1, 1.1, 1) AS supply, r.extra / IF(b.vat_included = 1, 1.1, 1) AS extra_supply, b.side, b.kind, b.carrier_name
                FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id LEFT JOIN partner_settlement_rows p ON p.bill_row_id = r.id
                WHERE b.kind = 'parcel' AND b.side = 'buy' AND b.status = 'ready' AND r.excluded IS NULL AND r.is_own = 0 AND p.id IS NULL AND r.customer_name = ?
                AND r.ref_no IN (" . implode(',', array_fill(0, count($part), '?')) . ') ORDER BY r.id', array_merge([$customer], $part)) as $r) {
                $out[$by[$r['ref_no']]] ??= $r;
            }
        }
        return $out;
    }

    /** @return array<string,array{data:array,bill:?int}> */
    private static function joined(array $rows, string $customer): array
    {
        $bills = self::bills($rows, $customer);
        foreach ($rows as $key => $r) {
            $bill = $bills[$key] ?? null;
            $rows[$key] = ['data' => $bill ? self::withBill($r['data'], $bill) : $r['data'], 'bill' => $bill ? (int)$bill['id'] : null];
        }
        return $rows;
    }

    /** 택배사 청구데이터의 금액·크기·지불조건을 붙임. 날짜·품목·받는 분은 시트가 기준 */
    private static function withBill(array $data, array $bill): array
    {
        return array_intersect_key(BillSource::data('parcel', $bill), array_flip(['size', 'cm', 'amount', 'other', 'pay', 'carrier', 'side'])) + array_diff_key($data, ['no_amount' => 1]);
    }

    /* ---------- 계산에서 쓰는 것 (SettlementController::evaluate) ---------- */

    private static function norm(?string $v): string
    {
        return preg_replace('/[_\-.★]+/u', '', Calc::squash($v));
    }

    /** 정산등급에서 뒤에 붙은 세변합을 뺀 이름: "로지샵 60" → "로지샵" */
    private static function name(array $d): string
    {
        $settle = trim((string)($d['settle'] ?? ''));
        return preg_replace('/\s+\d+(?:\.\d+)?(?:cm)?$/iu', '', $settle !== '' ? $settle : trim((string)($d['item'] ?? '')));
    }

    /** 이 고객사의 계약은 정산등급이 "로지샵"처럼 이름만이고 세변합마다 줄이 있음 → 줄마다 다른 이름이 되게 세변합을 붙임 */
    public static function uniqueGrades(array $items): array
    {
        return array_map(function ($it) {
            $size = $it['data']['size'] ?? null;
            return is_numeric($size) && self::name($it['data']) !== '' ? ['data' => ['settle' => self::name($it['data']) . ' ' . (float)$size] + $it['data']] + $it : $it;
        }, $items);
    }

    /** 확인할 것과 참고할 것을 계산 결과에 더함 @param array $items 쓴 계약의 택배비 줄 */
    public static function check(array $data, string $section, array &$calc, array $items): void
    {
        if (!isset($data['shop']) && !isset($data['ask']) && !isset($data['ask_text'])) {
            return;
        }
        if (($section === 'parcel' && !isset($data['order_no'])) || str_contains($data['note'] ?? '', '취소')) {
            $calc['issues'][] = 'noship';
        }
        if (isset($data['ask_text']) || !isset($data['ask'])) {
            $calc['notes'][] = 'noask';
            return;
        }
        foreach (isset($calc['base']) ? $items : [] as $it) {
            if (Calc::baseLabel('parcel', $it['data']) === $calc['base']) {
                if (is_numeric($it['data']['fee'] ?? null) && abs((float)$it['data']['fee'] - (float)$data['ask']) >= 1) {
                    $calc['notes'][] = 'ask';
                    $calc['ask_fee'] = (float)$it['data']['fee'];
                }
                return;
            }
        }
    }

    /**
     * 정산등급을 아직 정하지 않은 품목의 추천 (엑셀 "품목 매칭 등록"의 방식). 비고에 "리퍼실"이 있으면 리퍼실, 시트의 고객사 이름과 같은 등급, 없으면 기타 가운데
     * 시트 청구단가가 똑같은 줄. 여럿이면 롯데 청구 금액 → 운임타입으로 좁히고, 그래도 하나가 아니면 추천하지 않음
     * @param array<array> $rows 같은 품목의 원자료 @return array{target:?string,why:string}
     */
    public static function suggest(array $rows, array $items): array
    {
        $most = function (array $v) {
            $n = array_count_values(array_map('strval', $v));
            arsort($n);
            return $n ? (string)array_key_first($n) : null;
        };
        $of = fn(string $k) => $most(array_filter(array_column($rows, $k), fn($v) => $v !== null && $v !== ''));
        $lines = fn(string $name) => array_values(array_filter($items, fn($it) => $name !== '' && in_array(self::norm($name), [self::norm(self::name($it['data'])), self::norm($it['data']['grade'] ?? '')], true)));
        $refurb = (bool)array_filter($rows, fn($r) => str_contains($r['note'] ?? '', '리퍼실'));
        $shop = (string)$of('shop');
        $list = $lines($refurb ? '리퍼실' : $shop);
        if (!$list && $refurb) {
            return ['target' => null, 'why' => '계약에 리퍼실 정산등급이 없습니다'];
        }
        $list = $list ?: $lines('기타');
        if (!$list) {
            return ['target' => null, 'why' => "계약에 \"$shop\" 정산등급이 없습니다"];
        }
        $ask = $of('ask');
        if ($ask === null) {
            return ['target' => null, 'why' => '시트에 청구단가가 없습니다'];
        }
        $hits = array_values(array_filter($list, fn($it) => is_numeric($it['data']['fee'] ?? null) && abs((float)$it['data']['fee'] - (float)$ask) < 1));
        if (!$hits) {
            return ['target' => null, 'why' => '시트 청구단가 ' . number_format((float)$ask) . '원과 같은 계약 단가가 없습니다'];
        }
        if (count($hits) > 1 && ($cost = $of('amount')) !== null) {
            $same = array_values(array_filter($hits, function ($it) use ($cost) {
                $subs = array_filter($it['subs']['fee'] ?? [], 'is_numeric');
                return $subs && abs((float)end($subs) - (float)$cost) < 1;
            }));
            $hits = count($same) === 1 ? $same : $hits;
        }
        if (count($hits) > 1 && ($type = $of('size')) !== null) {
            $same = array_values(array_filter($hits, fn($it) => Calc::typeUpTo('롯데택배', $it['data']['size'] ?? null) === $type));
            $hits = count($same) === 1 ? $same : $hits;
        }
        $sizes = implode('·', array_map(fn($it) => (string)($it['data']['size'] ?? '?'), $hits));
        return count($hits) === 1 ? ['target' => Calc::baseLabel('parcel', $hits[0]['data']), 'why' => '']
            : ['target' => null, 'why' => "세변합 {$sizes}의 청구단가가 같아 하나로 정할 수 없습니다" . ($of('size') === null ? '. 롯데 청구데이터를 올리면 크기로 정합니다' : '')];
    }

    /** 추천한 정산등급을 한 번에 저장 {srcs: 화면에서 본 품목들} */
    public function applySuggest(Request $req): array
    {
        SettlementController::guard();
        $srcs = $req->input()['srcs'] ?? null;
        $want = array_flip(array_filter(is_array($srcs) ? $srcs : [], 'is_string'));
        return Db::transaction(function () use ($req, $want) {
            $s = SettlementController::draft($req->id());
            $save = array_filter(array_intersect_key(SettlementController::evaluate($s)['suggest'], $want), fn($x) => $x['target'] !== null);
            if (!$save) {
                throw HttpException::validation(['srcs' => '추천할 품목이 없습니다. 새로 열어 확인해 주세요.']);
            }
            foreach ($save as $src => $x) {
                SettlementController::saveMap('item', (string)$s['customer_list'], 'parcel', (string)$src, $x['target']);
            }
            SettlementController::touch($s);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'map_suggest', ['items' => array_map(fn($x) => $x['target'], $save)]);
            return ['saved' => count($save)];
        });
    }

    private static function all(bool $lock = false): array
    {
        if (self::$cache !== null && !$lock) {
            return self::$cache;
        }
        try {
            return self::$cache = array_column(Db::all('SELECT name, value FROM parcel_sheet_settings' . ($lock ? ' FOR UPDATE' : '')), 'value', 'name');
        } catch (\PDOException $e) {
            if ($e->getCode() === '42S02') { // 178 을 실행하기 전. 다른 고객사의 정산은 그대로 쓸 수 있게
                return self::$cache = [];
            }
            throw $e;
        }
    }

    private static function put(array $data): void
    {
        self::$cache = null;
        foreach ($data as $k => $v) {
            Db::query('INSERT INTO parcel_sheet_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [$k, $v]);
        }
    }

    private static function day($v): ?string
    {
        return is_string($v) && preg_match('/^(20\d\d)-(\d\d)-(\d\d)$/', $v, $m) && checkdate((int)$m[2], (int)$m[3], (int)$m[1]) ? $v : null;
    }
}
