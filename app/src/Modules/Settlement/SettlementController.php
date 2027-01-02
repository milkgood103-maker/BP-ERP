<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Payroll\StaffPrivate;
use App\Modules\Crew\Fees;
use App\Modules\Core\CenterController;
use App\Modules\Quote\QuoteController;

/**
 * 정산관리 (12-22 사용자): 정산월·고객사·정산 카테고리를 정하고 원자료(협력사가 준 파일 등)를 올리면,
 * 고객사 청구 금액과 1~5차 협력사 지급 금액을 계약대로 계산하고, 확인할 주문을 처리한 뒤 확정.
 *  - 원자료를 준 협력사는 계약에 없어도 됨. 파일에 적힌 금액은 참고로만 대조함
 *  - 엑셀은 브라우저가 읽어 줄만 보냄. 원본 파일·전화번호·상세 주소는 저장하지 않음
 *  - 금액이 모두 하불 단가라 settle.* 와 함께 contract.cost 권한이 있어야 볼 수 있음
 *  - 확인 중(draft)에는 열 때마다 지금 계약으로 다시 비교, 확정하면 그때 결과를 저장해 고정
 */
class SettlementController
{
    public const SECTIONS = ['install' => '설치비', 'parcel' => '택배비', 'return' => '반품비', 'transport' => '운송비', 'storage' => '보관비', 'handling' => '입출고비', 'etc' => '기타 정산', 'labor' => '도급비'];
    private const TEXT = ['date', 'reg_date', 'order_no', 'order_no2', 'recipient', 'address', 'addr', 'item_code', 'item', 'type', 'order_type', 'status', 'center', 'team', 'from', 'via', 'to', 'ton', 'kind', 'load', 'size', 'note', 'msg', 'memo', 'cod_text', 'set', 'ship', 'grade', 'sheet', 'pay', 'ea', 'inout', 'mix', 'fix_date', 'mall', 'ship_by', 'driver', 'cont', 'reg_kind', 'ship_kind'];
    /** 입출고비에서 한 주문을 가르는 번호. 둘 다 있으면 앞의 것이 먼저 (2027-01-02 주문번호와 오더번호를 나눔). 순서를 바꾸면 주문 건수와 주문 건 청구의 기준이 바뀜 */
    private const ORDER_BY = ['order_no', 'order_no2'];
    /** 입출고비 주문의 연락처·전체 주소를 묶은 암호문의 열쇠 말 (2027-01-02) */
    private const SEAL = 'settlement_order';
    private const NUM = ['qty', 'rate', 'unit', 'amount', 'cod', 'days', 'ladder', 'lift', 'lower', 'toll', 'region_fee', 'bs', 'other', 'stock', 'per_plt', 'plt', 'no_amount'];
    private const RESOLVE = ['contract', 'real', 'manual', 'exclude'];
    private const MAX_ROWS = 5000;

    /** 그 달 설치비 정산의 주문. 확정한 정산은 저장한 결과, 아니면 지금 계약으로 계산 (설치팀 정산 Crew/Fees.php) @return array{0:array,1:int} [줄, 확정 전 정산 수] */
    public static function installRows(string $ym): array
    {
        self::guard();
        $rows = [];
        $open = 0;
        foreach (Db::all("SELECT s.* FROM partner_settlements s WHERE s.ym = ? AND EXISTS (SELECT 1 FROM partner_settlement_rows r WHERE r.settlement_id = s.id AND r.section = 'install') ORDER BY s.id", [$ym]) as $s) {
            $done = $s['status'] === 'confirmed';
            $open += $done ? 0 : 1;
            foreach ($done ? self::fixed($s, true)[0] : self::evaluate($s)['rows'] as $r) {
                if ($r['section'] === 'install' && $r['resolve'] !== 'exclude') {
                    $rows[] = $r;
                }
            }
        }
        return [$rows, $open];
    }

    /** 정산월 목록 + 합계 */
    public function index(Request $req): array
    {
        self::guard();
        $ym = self::ym($req->query('ym', date('Y-m')));
        $items = [];
        foreach (Db::all('SELECT s.*, u.name AS created_name, c.name AS confirmed_name FROM partner_settlements s LEFT JOIN users u ON u.id = s.created_by LEFT JOIN users c ON c.id = s.confirmed_by WHERE s.ym = ? ORDER BY s.customer_list, s.id', [$ym]) as $s) {
            $sum = $s['status'] === 'confirmed' ? self::fixed($s)[1] : self::evaluate($s)['summary'];
            $items[] = self::head($s) + ['summary' => $sum];
        }
        return ['ym' => $ym, 'items' => $items, 'plan' => self::plan($ym), 'none' => NoneMark::listed($ym), 'sections' => self::SECTIONS, 'months' => array_column(Db::all('SELECT DISTINCT ym FROM partner_settlements ORDER BY ym DESC LIMIT 60'), 'ym')];
    }

    /** 그 달에 쓸 수 있는 계약의 고객사와 계약 항목 = 이 달에 정산할 것 (엑셀 "대시보드"의 정산 진행 표) @return array<array{customer:string,sections:string[]}> */
    public static function plan(string $ym): array
    {
        $out = [];
        foreach (Db::all("SELECT DISTINCT c.customer_name, s.section FROM contracts c JOIN contract_sections s ON s.contract_id = c.id
            WHERE c.start_date <= ? AND (c.end_date IS NULL OR c.end_date >= ? OR (c.status <> 'ended' AND NOT EXISTS (SELECT 1 FROM contracts n WHERE n.prev_contract_id = c.id))) ORDER BY c.customer_name",
            [date('Y-m-t', strtotime("$ym-01")), "$ym-01"]) as $r) {
            if (isset(self::SECTIONS[$r['section']]) && $r['section'] !== 'etc') { // 기타 정산은 기본 구조만 정해 둔 것이라 달마다 할 일이 아님
                $out[$r['customer_name']][] = $r['section'];
            }
        }
        return array_map(fn($c, $s) => ['customer' => (string)$c, 'sections' => array_values(array_intersect(array_keys(self::SECTIONS), $s))], array_keys($out), $out);
    }

    /** 모든 정산월에서 주문 찾기 (12-22 사용자: 추후 정산을 고칠 때 필요). 낱말이 모두 들어 있는 줄만, 최근 정산월부터 */
    public function search(Request $req): array
    {
        self::guard();
        $fields = ['recipient' => ['recipient'], 'item' => ['item', 'item_code', 'type'], 'order_no' => ['order_no', 'order_no2']];
        $keys = $fields[(string)$req->query('in', 'all')] ?? ['recipient', 'item', 'item_code', 'type', 'order_no', 'order_no2', 'from', 'to', 'note'];
        $words = preg_split('/\s+/u', mb_substr((string)$req->query('q', ''), 0, 100), -1, PREG_SPLIT_NO_EMPTY) ?: [];
        if (!$words) {
            return ['items' => [], 'more' => false];
        }
        $words = array_map(fn($w) => Calc::waybillForms($w), $words); // 운송장번호는 하이픈이 있든 없든 같이 찾음
        // DB 에서는 줄 JSON 전체로 넓게 거르고, 어느 칸에 있는지는 아래에서 확인
        $like = array_map(fn($w) => '%' . addcslashes(substr((string)json_encode($w, JSON_UNESCAPED_UNICODE), 1, -1), '\\%_') . '%', array_merge(...$words));
        $items = [];
        $max = 200;
        for ($offset = 0, $size = 1000; count($items) <= $max; $offset += $size) {
            $rows = Db::all('SELECT r.settlement_id, r.section, r.customer_name, r.data, s.ym, s.status FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id
                WHERE ' . implode(' AND ', array_map(fn($forms) => '(' . implode(' OR ', array_fill(0, count($forms), 'r.data LIKE ?')) . ')', $words)) . " ORDER BY s.ym DESC, s.id DESC, r.sort LIMIT $size OFFSET $offset", $like);
            foreach ($rows as $r) {
                $d = self::json($r['data']);
                $text = implode(' ', array_map(fn($k) => (string)($d[$k] ?? ''), $keys));
                foreach ($words as $forms) {
                    if (!array_filter($forms, fn($w) => mb_stripos($text, $w) !== false)) {
                        continue 2;
                    }
                }
                $route = implode(' → ', array_filter([$d['from'] ?? '', $d['via'] ?? '', $d['to'] ?? '']));
                $items[] = ['settlement_id' => (int)$r['settlement_id'], 'ym' => $r['ym'], 'status' => $r['status'], 'customer' => $r['customer_name'], 'date' => $d['date'] ?? null,
                    'recipient' => $d['recipient'] ?? null, 'item' => $d['item'] ?? $d['type'] ?? ($route ?: null), 'qty' => $d['stock'] ?? $d['qty'] ?? null, 'order_no' => self::shownNo($r['section'], $d)];
            }
            if (count($rows) < $size) {
                break;
            }
        }
        return ['items' => array_slice($items, 0, $max), 'more' => count($items) > $max];
    }

    /** 올리기 화면에 필요한 것: 협력사·고객사 이름, 저장한 양식, 이어 둔 고객사 이름 */
    public function setup(Request $req): array
    {
        self::guard();
        $short = "COALESCE(NULLIF(short_name, ''), name)";
        $tiers = [];
        for ($i = 1; $i <= \App\Modules\Contract\ContractController::TIERS; $i++) {
            $tiers = array_merge($tiers, array_column(Db::all("SELECT DISTINCT tier{$i}_name AS n FROM contract_sections WHERE tier{$i}_name IS NOT NULL"), 'n'));
        }
        return [
            'partners' => self::names(array_merge($tiers, array_column(Db::all("SELECT DISTINCT $short AS n FROM partners WHERE status = 'active' AND " . \App\Modules\Transport\PartnerController::WORKS), 'n'))),
            'customers' => self::customers(),
            // 상호명으로 적어도 찾게: 약칭 → 상호명
            'full_names' => (object)array_column(Db::all("SELECT $short AS n, name FROM partners WHERE status = 'active'"), 'name', 'n'),
            'sections' => self::SECTIONS,
            'formats' => array_map(fn($f) => ['id' => (int)$f['id'], 'name' => $f['name'], 'partner_name' => $f['partner_name'], 'config' => (object)self::json($f['config'])],
                Db::all('SELECT * FROM settlement_formats ORDER BY updated_at DESC, id DESC')),
            'customer_maps' => (object)array_column(Db::all("SELECT src, target FROM settlement_maps WHERE kind = 'customer'"), 'target', 'src'),
        ];
    }

    /** 보관비 줄의 센터: 파일에 적힌 이름을 등록된 센터와 맞추고, 파일에 없으면 지난 정산본의 센터. 모르는 이름은 메모 칸에 남기고 사람이 고름 */
    private static function center(array $data, array $centers, string $last): array
    {
        $raw = $data['center'] ?? '';
        unset($data['center']);
        $hit = $raw === '' ? ($centers[Calc::squash($last)] ?? null) : ($centers[Calc::squash($raw)] ?? null);
        if ($hit !== null) {
            return $data + ['center' => $hit];
        }
        return $raw === '' ? $data : ['note' => mb_substr(implode(' · ', array_filter([$data['note'] ?? '', "파일의 센터: $raw"], 'strlen')), 0, 200)] + $data;
    }

    /** 이 고객사의 가장 최근 보관비 정산본이 센터 한 곳이면 그 센터, 아니면 '' */
    public static function lastCenter(string $customer): string
    {
        $id = Db::value("SELECT s.id FROM partner_settlements s WHERE EXISTS (SELECT 1 FROM partner_settlement_rows r WHERE r.settlement_id = s.id AND r.section = 'storage' AND r.customer_name = ?) ORDER BY s.ym DESC, s.id DESC LIMIT 1", [$customer]);
        $names = $id ? array_unique(array_map(fn($r) => (string)(self::json($r['data'])['center'] ?? ''), Db::all("SELECT data FROM partner_settlement_rows WHERE settlement_id = ? AND section = 'storage' AND customer_name = ?", [$id, $customer]))) : [];
        return count($names) === 1 ? reset($names) : '';
    }

    public function deleteFormat(Request $req): array
    {
        self::guard();
        $f = Db::one('SELECT * FROM settlement_formats WHERE id = ?', [$req->id()]);
        if (!$f) {
            throw new HttpException(404, '양식을 찾을 수 없습니다.');
        }
        Db::query('DELETE FROM settlement_formats WHERE id = ?', [$f['id']]);
        Audit::log('settlement', 'format', (int)$f['id'], 'delete', ['name' => $f['name'], 'partner' => $f['partner_name'], 'config' => self::json($f['config'])]);
        return ['ok' => true];
    }

    /** 원자료 올리기. 정산은 고객사와 정산 카테고리마다 한 건씩 만듦 */
    public function store(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $ym = self::ym($in['ym'] ?? '');
        $partner = (string)Input::str($in, 'partner_name', 100); // 청구 협력사 = 원자료를 준 업체. 계약에 없어도 되지만 등록된 업체
        if (trim($partner) === '') { // 12-26 사용자: 필수. 전에 비워 둔 정산은 그대로 열림
            throw HttpException::validation(['partner_name' => '청구 협력사명을 적어 주세요.']);
        }
        $partner = (string)\App\Modules\Core\Names::partner(trim($partner), 'partner_name', '청구 협력사', null, ExtraController::partners()); // 12-31 사용자: 등록된 이름만
        $list = is_array($in['rows'] ?? null) ? array_values($in['rows']) : [];
        if (!$list) {
            throw HttpException::validation(['rows' => '파일에서 읽은 줄이 없습니다. 시트와 열 지정을 확인해 주세요.']);
        }
        if (count($list) > self::MAX_ROWS) {
            throw HttpException::validation(['rows' => '한 번에 ' . number_format(self::MAX_ROWS) . '줄까지 올릴 수 있습니다. 파일을 나눠 올려 주세요.']);
        }
        // 고객사 이름: 화면에서 이어 준 것 → 전에 이어 둔 것 → 이름이 같은 고객사
        $known = [];
        foreach (self::customers() as $n) {
            $known[Calc::plain($n)] ??= $n;
        }
        $given = is_array($in['customer_map'] ?? null) ? $in['customer_map'] : [];
        $saved = array_column(Db::all("SELECT src, target FROM settlement_maps WHERE kind = 'customer'"), 'target', 'src');
        $groups = $learn = $unknown = $lastCenter = [];
        $centers = [];
        foreach (CenterController::labels() as $n) {
            $centers[Calc::squash($n)] = $n;
        }
        foreach ($list as $i => $r) {
            $r = is_array($r) ? $r : [];
            $section = (string)($r['section'] ?? '');
            if (!isset(self::SECTIONS[$section])) {
                throw HttpException::validation(['rows' => ($i + 1) . '번째 줄의 정산 항목이 올바르지 않습니다.']);
            }
            $raw = (string)Input::str($r, 'customer', 100);
            $pick = is_string($given[$raw] ?? null) ? $given[$raw] : ($saved[$raw] ?? $raw);
            $name = $known[Calc::plain($pick)] ?? null;
            if ($name === null) {
                $unknown[$raw === '' ? '(빈칸)' : $raw] = true;
                continue;
            }
            if ($raw !== '' && Calc::plain($raw) !== Calc::plain($name)) {
                $learn[$raw] = $name;
            }
            $data = self::clean($r, $i + 1);
            if (isset($data['inout']) && ($section !== 'handling' || !in_array($data['inout'], ['입고', '출고'], true))) {
                unset($data['inout']);
            }
            if ($section === 'storage') {
                $data = self::daily($r, $ym, $i + 1) + $data;
                $data = self::center($data, $centers, $lastCenter[$name] ??= self::lastCenter($name));
            }
            $groups[$name][$section][] = [count($groups[$name][$section] ?? []), $section, $name, $data, null];
        }
        if ($unknown) {
            throw HttpException::validation(['customer_map' => '파일의 고객사 이름을 ERP 고객사와 이어 주세요: ' . implode(', ', array_slice(array_keys($unknown), 0, 10))]);
        }
        $file = Input::str($in, 'file_name', 200);
        foreach (empty($in['force']) ? $groups : [] as $customer => $by) {
            foreach ($by as $section => $_) {
                if (Db::value('SELECT id FROM partner_settlements WHERE ym = ? AND customer_list = ? AND category = ? AND file_name <=> ? LIMIT 1', [$ym, (string)$customer, $section, $file])) {
                    throw new HttpException(409, "같은 달 {$customer} " . self::SECTIONS[$section] . ' 정산에 이름이 같은 파일이 이미 올라와 있습니다.');
                }
            }
        }
        $format = self::format($in['format'] ?? null);
        $ids = Db::transaction(function () use ($in, $ym, $partner, $file, $groups, $learn, $format) {
            $formatId = null;
            if ($format) {
                Db::query('INSERT INTO settlement_formats (partner_name, name, config, updated_by, updated_at) VALUES (?,?,?,?,NOW())
                    ON DUPLICATE KEY UPDATE config = VALUES(config), updated_by = VALUES(updated_by), updated_at = NOW()', [$partner, $format['name'], $format['config'], Auth::id()]);
                $formatId = (int)Db::value('SELECT id FROM settlement_formats WHERE partner_name = ? AND name = ?', [$partner, $format['name']]);
            }
            foreach ($learn as $src => $name) {
                self::saveMap('customer', '', '', (string)$src, $name);
            }
            $single = count($groups) === 1 && count(reset($groups)) === 1;
            $ids = [];
            foreach ($groups as $customer => $by) {
                foreach ($by as $section => $rows) {
                    $ids[] = self::create([
                        'ym' => $ym, 'category' => $section, 'partner_name' => $partner, 'customer_list' => (string)$customer, 'file_name' => $file, 'format_id' => $formatId,
                        'sheet_supply' => $single ? Input::num($in, 'sheet_supply') : null, // 명세표 합계는 파일 전체의 금액이라 나눠 만들 때는 대조하지 않음
                        'memo' => Input::str($in, 'memo', 1000),
                    ], $rows);
                }
            }
            return $ids;
        });
        return ['id' => $ids[0], 'ids' => $ids];
    }

    /** 정산 한 건 저장. 트랜잭션 안에서 부름 @param array $rows [순서, 카테고리, 고객사, 원자료 칸, 가져온 정산서 줄 번호, 수송 정산에서 불러온 배차 id(없으면 생략)] */
    public static function create(array $head, array $rows): int
    {
        Closing::assertOpen($head['ym'], $head['customer_list'], ...array_values(array_unique(array_map('strval', array_column($rows, 2)))));
        $id = Db::insert('partner_settlements', $head + ['created_by' => Auth::id()]);
        self::addRows($id, $rows);
        Audit::log('settlement', 'partner_settlement', $id, 'create', ['ym' => $head['ym'], 'customer' => $head['customer_list'], 'category' => $head['category'], 'source' => $head['partner_name'], 'rows' => count($rows)]);
        return $id;
    }

    /** 정산에 줄 넣기. @param array $rows create 와 같고, 일곱째는 구글 시트의 줄 열쇠(없으면 생략) */
    public static function addRows(int $id, array $rows): void
    {
        NoneMark::lift($id, $rows);
        $sheet = (bool)array_filter($rows, fn($r) => isset($r[6])); // 178 을 실행하기 전에도 다른 정산은 만들 수 있게
        foreach (array_chunk($rows, 200) as $part) {
            $p = [];
            foreach ($part as $r) {
                [$sort, $section, $customer, $data, $billRow] = $r;
                array_push($p, $id, $sort, $section, $customer, $section === 'handling' ? null : $data['order_no'] ?? null, // 입출고비는 한 주문의 품목이 여러 줄이라 주문번호로 중복을 보지 않음
                     $billRow, $r[5] ?? null, json_encode((object)$data, JSON_UNESCAPED_UNICODE), ...($sheet ? [$r[6] ?? null] : []));
            }
            Db::query('INSERT INTO partner_settlement_rows (settlement_id, sort, section, customer_name, order_no, bill_row_id, dispatch_id, data' . ($sheet ? ', sheet_key' : '') . ') VALUES ' . implode(',', array_fill(0, count($part), $sheet ? '(?,?,?,?,?,?,?,?,?)' : '(?,?,?,?,?,?,?,?)')), $p);
        }
    }

    public function show(Request $req): array
    {
        self::guard();
        $s = self::find($req->id());
        if ($s['status'] === 'confirmed') {
            [$rows, $sum] = self::fixed($s, true);
            $r = ['rows' => $rows, 'summary' => $sum, 'choices' => (object)[]];
        } else {
            $r = self::evaluate($s);
            $r['choices'] = (object)$r['choices'];
            $r['suggest'] = (object)$r['suggest'];
            $r['sheet'] = SheetSource::gapCount($s, self::rows((int)$s['id']));
        }
        // 협력사 청구 단가와 정산 단가가 다른 주문 (12-24 사용자). 정산서 출력의 오차 창과 같은 계산
        $compare = [];
        foreach (Documents::compare(array_map(fn($x) => ['id' => $x['id'], 'settlement_id' => (int)$s['id'], 'partner_name' => $s['partner_name'], 'section' => $x['section'], 'customer_name' => $x['customer'], 'order_no' => self::shownNo($x['section'], (array)$x['data']),
            'data' => (array)$x['data'], 'calc' => $x['calc'] + ['v' => 1], 'resolve_as' => $x['resolve']], $r['rows']), CarrierBillController::sides())['list'] as $c) {
            $compare[] = array_intersect_key($c, array_flip(['customer', 'party', 'kind', 'against', 'guess', 'no_claim', 'claim', 'amount', 'diff'])) + ['cnt' => count($c['rows'])] + Documents::causes($c['rows'], $c['diff']);
        }
        // 입출고비는 줄마다 청구하므로 주문건수가 줄 수와 다름. 주문번호·오더번호로 센 주문 수를 따로 보임 (2027-01-02)
        $orders = self::moveOrders(array_map(fn($x) => ['id' => $x['id'], 'section' => $x['section'], 'customer_name' => $x['customer'], 'data' => (array)$x['data']], $r['rows']));
        $r['move_orders'] = $orders && !in_array(false, array_column($orders, 1), true) ? count(array_unique(array_column($orders, 0))) : null;
        $r += ['compare' => $compare, 'price_reasons' => Documents::PRICE, 'stock_gaps' => StockMoves::gaps($s['ym'], array_map(fn($x) => ['customer' => $x['customer'], 'data' => (array)$x['data']], $r['rows']))];
        $bills = array_filter(array_column($r['rows'], 'bill_row', 'id'));
        $changes = $bills ? BillSource::changes(array_map(fn($x) => [$x['bill_row'], $x['customer'], $x['section']], array_intersect_key(array_column($r['rows'], null, 'id'), $bills))) : [];
        // 확정한 뒤 수송 정산이 바뀌었는지. 확정한 금액은 그대로 두고 알려만 줌
        $trips = $s['status'] === 'confirmed' ? TripMatch::attach(array_map(fn($x) => ['id' => $x['id'], 'dispatch_id' => $x['dispatch'], 'customer_name' => $x['customer']], $r['rows']), $s['ym']) : [];
        $r['rows'] = self::stacks($r['rows']);
        foreach ($r['rows'] as &$x) {
            $x['data'] = (object)StockMoves::named($x['section'], $x['customer'], (array)$x['data']); // 금액을 계산한 뒤라 단가와 확정 금액은 그대로
            $now = $trips[$x['id']] ?? null;
            $was = $x['calc']['trip'] ?? null;
            $x['source'] = $changes[$x['id']] ?? ($now && $x['resolve'] !== 'exclude' && (!$now['trip'] || ($was && array_intersect_key($now['trip'], $was) != array_diff_key($was, ['billed_by' => 1]))) ? 'tripchanged' : null);
        }
        unset($x);
        $r = self::hideSides($r);
        $short = $rates = $extraShort = [];
        foreach ($contracts = self::contracts(array_values(array_unique(array_column($r['rows'], 'customer')))) as $list) {
            foreach (['install', 'parcel'] as $sec) {
                foreach (array_merge(...array_map(fn($c) => $c['items'][$sec] ?? [], $list)) as $it) {
                    foreach ([$it['data'], array_diff_key($it['data'], Calc::SPLITS)] as $d) {
                        $short[Calc::label($sec, $d)] = Calc::short($sec, $d);
                    }
                    $short[Calc::baseLabel($sec, $it['data'])] = Calc::baseLabel($sec, $it['data']);
                }
            }
        }
        // 택배비 정산등급은 60-S-2164 모양으로. 이 정산에 쓴 계약의 단가
        $used = array_flip(array_filter(array_map(fn($x) => $x['calc']['contract_id'] ?? null, $r['rows'])));
        $short = Calc::gradeNames(array_merge([], ...array_map(fn($c) => isset($used[$c['id']]) ? $c['items']['parcel'] ?? [] : [], array_merge([], ...array_values($contracts))))) + $short;
        foreach ($contracts as $customer => $list) { // 청구율 연결 창에서 고른 항목의 고객사 청구율을 보여 줌
            foreach (array_merge(...array_map(fn($c) => $c['items']['delivery'] ?? [], $list)) as $it) {
                $rates[$customer][Calc::label('delivery', $it['data'])] ??= Calc::prices('delivery', $it)[0][1];
            }
        }
        foreach ($contracts as $list) {
            foreach (array_merge(...array_map(fn($c) => $c['items']['extra'] ?? [], $list)) as $it) {
                $extraShort[Calc::label('extra', $it['data'])] = Calc::short('extra', $it['data']);
            }
        }
        $storage = in_array('storage', array_column($r['rows'], 'section'), true);
        return self::head($s) + $r + ['short' => (object)$short, 'rates' => (object)$rates, 'extra_short' => (object)$extraShort, 'extra_kinds' => array_filter(array_map(fn($x) => Calc::base($x['section']), $r['rows']), fn($x) => $x === 'parcel') ? Calc::cats('parcel') : Calc::EXTRA_CATS, 'centers' => $storage ? CenterController::options() : [], 'sections' => self::SECTIONS, 'regions' => Calc::REGIONS];
    }

    /**
     * 택배·수송 정산서에서 가져온 줄의 원자료 금액은 그 정산서의 매출·매입 금액이므로, 그쪽 금액 권한이 없는 직원에게는 지움 (CarrierBillController 와 같은 기준).
     * 계약으로 계산한 단계별 금액은 그대로 보임. 원자료 금액 합계는 보이는 줄만으로 다시 셈
     */
    private static function hideSides(array $r): array
    {
        $sides = CarrierBillController::sides();
        $hidden = 0;
        foreach ($r['rows'] as &$x) {
            $side = $x['data']->side ?? null;
            if ($side === null || in_array($side, $sides, true)) {
                continue;
            }
            $hidden++;
            $x['data'] = (object)array_diff_key((array)$x['data'], array_flip(['amount', 'other', 'unit']));
            foreach (['claim', 'diff', 'claim_unit', 'claim_rate'] as $k) {
                if (array_key_exists($k, $x['calc'])) {
                    $x['calc'][$k] = null;
                }
            }
            if (isset($x['calc']['pay'])) {
                $x['calc']['pay']['file'] = null;
            }
            $x['calc']['extras'] = array_map(fn($e) => ['claim' => null] + $e, $x['calc']['extras'] ?? []);
            $x['calc']['notes'] = array_values(array_diff($x['calc']['notes'] ?? [], ['diff']));
        }
        unset($x);
        if ($hidden) {
            $claim = $diff = $cod = 0.0;
            $diffOrders = $noClaim = [];
            foreach ($r['rows'] as $x) {
                $claim += (float)($x['calc']['claim'] ?? 0);
                $cod += (float)($x['data']->cod ?? 0);
                if (in_array('diff', $x['calc']['notes'], true)) {
                    $diff += (float)($x['calc']['diff'] ?? 0);
                    $diffOrders[self::order($x)] = true;
                }
                if (($x['calc']['claim'] ?? null) === null) {
                    $noClaim[self::order($x)] = true;
                }
            }
            $notes = (array)($r['summary']['notes'] ?? []);
            unset($notes['diff']);
            if ($diffOrders) {
                $notes['diff'] = count($diffOrders);
            }
            $r['summary'] = ['claim' => $claim, 'diff' => $diff, 'diff_orders' => count($diffOrders), 'no_claim_orders' => count($noClaim), 'notes' => (object)$notes,
                'claim_total' => Calc::totals($claim, $cod), 'claim_hidden' => $hidden] + $r['summary'];
        }
        return $r;
    }

    /** 주문 처리·권역·메모·보관 청구 수량·보관 센터·일한 협력사 {ids, resolve?, manual?, note?, region?, qty?, center?, worker?, pick?: {set|ship|grade: 값, '-' 일반, '' 자동},
     * base?: 이 주문에만 쓸 정산등급('' 자동), dup?: 'ok' 중복 아님 | 'drop' 중복이라 제외 | '' 되돌리기, extra?: {key, as?, levels?, none?, undo?} 추가비의 종류와 단계별 금액, free?: 오출고 회송이라 0원(입출고비), held?: 'charge' 취소·보류지만 청구 | '' 되돌리기}. 보낸 칸만 바꿈 */
    public function updateRows(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $ids = array_values(array_unique(array_map('intval', is_array($in['ids'] ?? null) ? $in['ids'] : [])));
        if (!$ids || count($ids) > self::MAX_ROWS) {
            throw HttpException::validation(['ids' => '처리할 주문을 고르세요.']);
        }
        $resolve = $in['resolve'] ?? null;
        if ($resolve !== null && $resolve !== '' && !in_array($resolve, self::RESOLVE, true)) {
            throw HttpException::validation(['resolve' => '처리 방법을 고르세요.']);
        }
        $region = $in['region'] ?? null;
        if ($region !== null && $region !== '' && !isset(Calc::REGIONS[$region])) {
            throw HttpException::validation(['region' => '권역을 고르세요.']);
        }
        $center = array_key_exists('center', $in) ? (string)Input::str($in, 'center', 200) : null;
        if ($center !== null && $center !== '' && !in_array($center, CenterController::labels(), true)) {
            throw HttpException::validation(['center' => '센터 등록에 있는 센터를 골라 주세요.']);
        }
        $qty = array_key_exists('qty', $in) ? Input::num($in, 'qty') : null;
        if ($qty !== null && (!is_numeric(str_replace(',', '', (string)$in['qty'])) || $qty < 0 || $qty > 1e7)) {
            throw HttpException::validation(['qty' => '청구 수량은 0 이상의 숫자로 적어 주세요.']);
        }
        $worker = array_key_exists('worker', $in) ? (string)Input::str($in, 'worker', 100) : null;
        $base = array_key_exists('base', $in) ? (string)Input::str($in, 'base', 700) : null;
        $pick = [];
        foreach (is_array($in['pick'] ?? null) ? $in['pick'] : [] as $k => $v) {
            if (!isset(Calc::SPLITS[$k]) || !is_string($v) || mb_strlen($v) > 100) {
                throw HttpException::validation(['pick' => '구분을 다시 골라 주세요.']);
            }
            $pick[$k] = trim($v);
        }
        $manual = [];
        foreach ($resolve === 'manual' && is_array($in['manual'] ?? null) ? $in['manual'] : [] as $k => $v) {
            $v = is_scalar($v) ? str_replace([',', ' '], '', (string)$v) : '';
            if (!preg_match('/^[0-5]$/', (string)$k) || !is_numeric($v) || abs((float)$v) > 1e11) {
                throw HttpException::validation(['manual' => '단계마다 금액을 숫자로 적어 주세요. 주지 않는 단계는 0을 적습니다.']);
            }
            $manual[(int)$k] = round((float)$v, 2);
        }
        $dup = $in['dup'] ?? null;
        if ($dup !== null && !in_array($dup, ['ok', 'drop', ''], true)) {
            throw HttpException::validation(['dup' => '중복인지 아닌지 골라 주세요.']);
        }
        $extra = isset($in['extra']) ? self::extraInput(is_array($in['extra']) ? $in['extra'] : []) : null;
        $stamp = ['by' => Auth::user()['name'] ?? '', 'at' => date('Y-m-d H:i')];
        Db::transaction(function () use ($req, $in, $ids, $resolve, $manual, $region, $qty, $center, $worker, $base, $pick, $dup, $extra, $stamp) {
            $s = self::draft($req->id());
            $rows = array_filter(self::rows((int)$s['id']), fn($r) => in_array((int)$r['id'], $ids, true));
            if (count($rows) !== count($ids)) {
                throw new HttpException(409, '정산본이 바뀌었습니다. 새로 열어 확인해 주세요.');
            }
            $noClaim = array_column(array_filter($rows, fn($r) => Calc::noClaim(self::json($r['data']))), null, 'id');
            if (array_key_exists('qty', $in) && array_filter($rows, fn($r) => $r['section'] !== 'storage' || !isset($noClaim[$r['id']]))) {
                throw HttpException::validation(['qty' => '청구 수량은 금액이 적혀 있지 않은 보관비에만 적을 수 있습니다.']);
            }
            if ($center !== null && array_filter($rows, fn($r) => $r['section'] !== 'storage')) {
                throw HttpException::validation(['center' => '센터는 보관비에만 정할 수 있습니다.']);
            }
            if (!empty($in['free']) && array_filter($rows, fn($r) => $r['section'] !== 'handling')) {
                throw HttpException::validation(['free' => '오출고 0원은 입출고비에만 쓸 수 있습니다.']);
            }
            $held = $in['held'] ?? null;
            if ($held !== null && (!in_array($held, ['charge', ''], true) || array_filter($rows, fn($r) => $r['section'] !== 'handling' || !Calc::held(array_diff_key(self::json($r['data']), ['held_ok' => 1]))))) {
                throw HttpException::validation(['held' => '상태가 취소나 보류인 입출고 줄에만 쓸 수 있습니다.']);
            }
            $dups = $dup === 'ok' || $dup === 'drop' ? self::duplicates($s, self::rows((int)$s['id'])) : [];
            $log = [];
            foreach ($rows as $r) {
                $set = [];
                $data = $old = self::json($r['data']);
                if ($resolve !== null) {
                    $set['resolve_as'] = $resolve ?: null;
                    unset($data['manual'], $data['resolved']);
                    $data += ($manual ? ['manual' => (object)$manual] : []) + ($resolve ? ['resolved' => $stamp] : []);
                    if ($resolve === '') { // 처리 취소는 중복·추가비를 정한 것까지 모두 처음으로
                        unset($data['dup_ok'], $data['fix'], $data['free'], $data['held_ok']);
                    }
                }
                if (!empty($in['free'])) { // 금액을 직접 적거나 제외한 처리는 풀고 0원으로
                    unset($data['manual'], $data['resolved']);
                    $set['resolve_as'] = null;
                    $data['free'] = $stamp;
                }
                if ($held !== null) {
                    unset($data['held_ok']);
                    $data += $held === 'charge' ? ['held_ok' => $stamp] : [];
                }
                if ($dup !== null) {
                    if ($dup !== '' && !isset($dups[$r['id']])) {
                        throw HttpException::validation(['dup' => '순번 ' . ((int)$r['sort'] + 1) . ': 중복 주문이 아닙니다. 새로 열어 확인해 주세요.']);
                    }
                    if (!empty($data['resolved']['dup']) || ($dup === 'ok' && $r['resolve_as'] === 'exclude')) {
                        $set['resolve_as'] = null;
                        unset($data['resolved']);
                    }
                    unset($data['dup_ok']);
                    if ($dup === 'ok') {
                        $data['dup_ok'] = ['of' => self::dupScope($dups[$r['id']])] + $stamp;
                    } elseif ($dup === 'drop') {
                        $set['resolve_as'] = 'exclude';
                        unset($data['manual']);
                        $data['resolved'] = ['dup' => true] + $stamp;
                    }
                }
                if ($extra) {
                    self::fixExtra($r, $data, $set, $extra, $stamp);
                }
                if (array_key_exists('note', $in)) {
                    $set['note'] = Input::str($in, 'note', 300);
                }
                foreach (['region' => $region, 'qty' => array_key_exists('qty', $in) ? (string)$qty : null, 'center' => $center, 'worker' => $worker, 'base' => $base] as $k => $v) {
                    if ($v !== null) {
                        unset($data[$k]);
                        $data += $v === '' ? [] : [$k => $k === 'qty' ? $qty : $v];
                    }
                }
                if ($pick) {
                    $mine = array_filter($pick + ($data['pick'] ?? []), 'strlen');
                    unset($data['pick']);
                    $data += $mine ? ['pick' => $mine] : [];
                }
                if ($data != $old) {
                    $set['data'] = json_encode((object)$data, JSON_UNESCAPED_UNICODE);
                }
                if ($d = Audit::diff($r, $set)) {
                    Db::update('partner_settlement_rows', $set, (int)$r['id']);
                    $log[$r['id']] = isset($d['data']) ? array_filter(['free' => !empty($in['free']) ?: null, 'held' => $held, 'region' => $region, 'qty' => $qty, 'center' => $center, 'worker' => $worker, 'base' => $base, 'pick' => $pick ?: null, 'manual' => $manual ?: null, 'dup' => $dup, 'extra' => $extra], fn($x) => $x !== null) + array_diff_key($d, ['data' => 1]) : $d;
                }
            }
            if ($resolve || $worker || $base || $pick || ($extra && !$extra['undo'])) { // 고친 결과로 금액이 정해지는지 확인. 안 되면 되돌림
                foreach (self::evaluate($s)['rows'] as $r) {
                    if (!in_array($r['id'], $ids, true)) {
                        continue;
                    }
                    if ($worker && !in_array(Calc::plain($worker), array_map(fn($p) => Calc::plain($p['name']), $r['calc']['peers']), true)) {
                        throw HttpException::validation(['worker' => "순번 {$r['no']}: 계약의 동급 협력사가 아닙니다."]);
                    }
                    if ($base && ($r['calc']['base'] ?? $r['calc']['grade'] ?? null) !== $base) {
                        throw HttpException::validation(['base' => "순번 {$r['no']}: 계약에 없는 정산등급입니다. 새로 열어 다시 골라 주세요."]);
                    }
                    if ($extra && !$r['calc']['levels']) {
                        throw HttpException::validation(['extra' => "순번 {$r['no']}: 쓸 수 있는 계약이나 청구 협력사가 정해지지 않아 단계를 알 수 없습니다. 먼저 정해 주세요."]);
                    }
                    foreach ($extra && !$extra['none'] && !$extra['undo'] ? $r['calc']['levels'] : [] as $l) {
                        if (!isset($extra['levels'][$l['level']])) {
                            throw HttpException::validation(['extra' => "순번 {$r['no']}: 모든 단계의 추가비를 적어 주세요. 없는 단계는 0을 적습니다."]);
                        }
                    }
                    foreach ($pick as $k => $v) { // 계약에 없는 구분은 고를 수 없음
                        $of = array_column($r['calc']['split'] ?? [], null, 'key')[$k] ?? null;
                        if ($v !== '' && (!$of || $of['lack'])) {
                            throw HttpException::validation(['pick' => "순번 {$r['no']}: 계약의 이 품목에는 " . Calc::SPLITS[$k] . ($v === '-' ? ' 일반' : " \"$v\"") . ' 단가가 없습니다.']);
                        }
                    }
                    if ($resolve && $r['calc']['settled'] === null) {
                        throw HttpException::validation(['resolve' => "순번 {$r['no']}: " . match (true) {
                            in_array('worker', $r['calc']['issues'], true) => '동급 협력사 가운데 청구 협력사를 먼저 골라 주세요.',
                            $resolve === 'contract' && in_array('split', $r['calc']['issues'], true) => '세트·배송·등급구분을 먼저 정해 주세요.',
                            !$r['calc']['levels'] => '쓸 수 있는 계약이 없어 단계를 알 수 없습니다. 계약을 먼저 등록하거나 [제외]를 눌러 주세요.',
                            $resolve === 'manual' => '모든 단계의 금액을 적어 주세요.',
                            $resolve === 'real' => '계약 단가를 모르는 단계가 있습니다. 계약 단가를 먼저 매칭해 주세요.',
                            default => '계약 금액을 모르는 단계가 있습니다. 계약 단가를 채우거나 [금액 입력]을 눌러 주세요.',
                        }]);
                    }
                }
            }
            if ($log) {
                self::touch($s);
                // 몇천 줄을 한 번에 처리하면 줄마다의 기록이 이력 칸(TEXT 64KB)을 넘어 저장이 막힘. 그때는 처음 200줄과 줄 수만
                $big = strlen(json_encode($log, JSON_UNESCAPED_UNICODE)) > 60000;
                Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'rows', $big ? ['rows' => count($log), 'first' => array_slice($log, 0, 200, true)] : $log);
            }
        });
        return ['ok' => true];
    }

    /** 추가비를 정하는 입력 확인 @return array{key:string,as:string,levels:array,none:bool,undo:bool} */
    private static function extraInput(array $x): array
    {
        $key = (string)($x['key'] ?? '');
        $as = (string)($x['as'] ?? $key);
        if (!isset(Calc::EXTRAS[$key]) || (!isset(Calc::cats('parcel')[$as]) && empty($x['none']) && empty($x['undo']))) {
            throw HttpException::validation(['extra' => '추가비 종류를 골라 주세요.']);
        }
        $out = ['key' => $key, 'as' => $as, 'levels' => [], 'none' => !empty($x['none']), 'undo' => !empty($x['undo'])];
        foreach (!$out['none'] && !$out['undo'] && is_array($x['levels'] ?? null) ? $x['levels'] : [] as $k => $v) {
            $v = is_scalar($v) ? str_replace([',', ' '], '', (string)$v) : '';
            if (!preg_match('/^[0-5]$/', (string)$k) || !is_numeric($v) || abs((float)$v) > 1e9) {
                throw HttpException::validation(['extra' => '단계마다 추가비를 숫자로 적어 주세요. 없는 단계는 0을 적습니다.']);
            }
            $out['levels'][(int)$k] = round((float)$v, 2);
        }
        return $out;
    }

    /** 한 주문의 추가비를 정한 대로 적음. 주문 전체 금액을 적어 둔 처리(금액 입력·실비로)는 이 금액으로 바뀜 */
    private static function fixExtra(array $r, array &$data, array &$set, array $extra, array $stamp): void
    {
        $no = (int)$r['sort'] + 1;
        ['key' => $key, 'as' => $as] = $extra;
        if ((float)($data[$key] ?? 0) == 0.0) {
            throw HttpException::validation(['extra' => "순번 $no: 원자료에 " . Calc::EXTRAS[$key] . ' 금액이 없습니다.']);
        }
        if ($r['resolve_as'] === 'exclude') {
            throw HttpException::validation(['extra' => "순번 $no: 제외한 주문입니다. 제외를 먼저 되돌려 주세요."]);
        }
        $fix = $data['fix'] ?? [];
        unset($data['fix'], $fix[$key]);
        if (!$extra['undo']) {
            if (!$extra['none'] && !isset(Calc::cats($r['section'])[$as])) {
                throw HttpException::validation(['extra' => "순번 $no: 추가비 종류를 골라 주세요."]);
            }
            foreach (array_keys(Calc::EXTRAS) as $k) { // 같은 종류가 두 번이면 정산서에서 나눌 수 없음
                if ($k !== $key && (float)($data[$k] ?? 0) != 0.0 && ($fix[$k]['as'] ?? $k) === $as) {
                    throw HttpException::validation(['extra' => "순번 $no: 이 주문에는 " . (Calc::cats($r['section'])[$as] ?? Calc::EXTRAS[$as]) . ' 금액이 이미 있습니다. 다른 종류를 골라 주세요.']);
                }
            }
            $fix[$key] = ['as' => $as, 'levels' => (object)($extra['none'] ? array_fill(0, \App\Modules\Contract\ContractController::TIERS + 1, 0) : $extra['levels']), 'none' => $extra['none']] + $stamp;
        }
        if ($fix) {
            $data['fix'] = $fix;
        }
        if (in_array($r['resolve_as'], ['manual', 'real'], true)) {
            $set['resolve_as'] = null;
            unset($data['manual'], $data['resolved']);
        }
    }

    /** 정산본의 품목(또는 배송구분)을 계약 줄과 이음. 다음 달에도 그대로 씀 {kind, customer, section, src, target} */
    public function map(Request $req): array
    {
        self::guard();
        $in = $req->input();
        Db::transaction(function () use ($req, $in) {
            $s = self::draft($req->id());
            $kind = (string)($in['kind'] ?? '');
            $customer = (string)Input::str($in, 'customer', 100);
            $section = $kind === 'delivery' ? 'delivery' : (string)($in['section'] ?? '');
            $src = (string)Input::str($in, 'src', 500);
            $target = (string)Input::str($in, 'target', 700);
            if (!in_array($kind, ['item', 'delivery', 'extra'], true) || $src === '') {
                throw HttpException::validation(['src' => '매칭할 품목을 다시 골라 주세요.']);
            }
            if ($target !== '' && !in_array($target, self::evaluate($s)['choices']["$customer|" . ($kind === 'extra' ? 'extra' : $section)] ?? [], true)) {
                throw HttpException::validation(['target' => '계약에 없는 단가 항목입니다. 새로 열어 다시 골라 주세요.']);
            }
            self::saveMap($kind, $customer, Calc::base($section), $src, $target);
            self::touch($s);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'map', ['kind' => $kind, 'customer' => $customer, 'section' => $section, 'src' => $src, 'target' => $target]);
        });
        return ['ok' => true];
    }

    /** 보관 품목의 파렛트 적재 기준 {customer, items: [{center, item_code, item, per_plt, area}]}. 센터마다 따로, 다음 달에도 그대로 씀 */
    public function storageItems(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $customer = (string)Input::str($in, 'customer', 100);
        $save = self::palletInput(array_slice(is_array($in['items'] ?? null) ? array_values($in['items']) : [], 0, self::MAX_ROWS));
        Db::transaction(function () use ($req, $customer, $save) {
            $s = self::draft($req->id());
            if (!Db::value("SELECT id FROM partner_settlement_rows WHERE settlement_id = ? AND customer_name = ? AND section IN ('storage', 'handling') LIMIT 1", [$s['id'], $customer])) {
                throw HttpException::validation(['customer' => '이 정산본에 없는 고객사입니다.']);
            }
            self::savePallets($customer, $save);
            self::touch($s);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'storage_items', ['customer' => $customer, 'items' => array_values($save)]);
        });
        return ['ok' => true];
    }

    /** 적재 기준 입력값 확인 [{center, item_code, item, per_plt, area}] @return array<string,array> 품목 열쇠 => 저장할 값 */
    public static function palletInput(array $items): array
    {
        $save = [];
        foreach ($items as $it) {
            $it = is_array($it) ? $it : [];
            $row = ['center' => Input::str($it, 'center', 200), 'item_code' => Input::str($it, 'item_code', 200), 'item_name' => Input::str($it, 'item', 200)];
            if (($hash = self::storageHash($row['item_code'], $row['item_name'], $row['center'])) === null) {
                throw HttpException::validation(['item' => '품목코드나 품목명이 없는 품목입니다.']);
            }
            foreach (['per_plt' => ['1파렛트 적재량', 1e7], 'area' => ['파렛트당 평수', 1000], 'factor' => ['청구 배수', 1000]] as $k => [$label, $max]) {
                if ($k === 'factor' && !array_key_exists($k, $it)) { // 일별 파레트의 청구 배수. 보내지 않은 화면에서는 저장해 둔 값을 그대로 둠
                    continue;
                }
                $v = is_scalar($it[$k] ?? null) ? str_replace([',', ' '], '', (string)$it[$k]) : '';
                if ($v !== '' && (!is_numeric($v) || (float)$v <= 0 || (float)$v > $max)) {
                    throw HttpException::validation([$k => "{$label}: 0보다 큰 숫자로 적어 주세요."]);
                }
                $row[$k] = $v === '' ? null : round((float)$v, $k === 'per_plt' ? 2 : 3);
            }
            $save[$hash] = $row;
        }
        if (!$save) {
            throw HttpException::validation(['items' => '저장할 품목이 없습니다.']);
        }
        return $save;
    }

    /** 적재 기준 저장. 정산 검증의 [보관 적재 기준]과 매칭 관리가 같은 값을 씀 */
    public static function savePallets(string $customer, array $save): void
    {
        foreach ($save as $hash => $r) {
            Db::query('INSERT INTO settlement_storage_items (customer_name, center_name, item_hash, item_code, item_name, per_plt, area, factor, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,NOW())
                ON DUPLICATE KEY UPDATE item_code = VALUES(item_code), item_name = VALUES(item_name), per_plt = VALUES(per_plt), area = VALUES(area), factor = ' . (array_key_exists('factor', $r) ? 'VALUES(factor)' : 'factor') . ', updated_by = VALUES(updated_by), updated_at = NOW()',
                [$customer, $r['center'], $hash, $r['item_code'], $r['item_name'], $r['per_plt'], $r['area'], $r['factor'] ?? null, Auth::id()]);
        }
    }

    /** 저장해 둔 적재 기준 모두 [고객사][품목 열쇠] => {per_plt, area} */
    public static function pallets(): array
    {
        $out = [];
        foreach (Db::all('SELECT customer_name, item_hash, per_plt, area, factor FROM settlement_storage_items') as $p) {
            $out[$p['customer_name']][$p['item_hash']] = array_map('floatval', array_filter(['per_plt' => $p['per_plt'], 'area' => $p['area'], 'factor' => $p['factor']], fn($x) => $x !== null));
        }
        return $out;
    }

    /** 이 센터의 적재 기준 → 센터 없이 적어 둔 공통 기준 → 파일의 적재량 순으로 채운 줄. $saved = 그 고객사의 pallets() */
    public static function withPallet(array $data, array $saved): array
    {
        $find = fn(?string $center) => $saved[self::storageHash($data['item_code'] ?? null, $data['item'] ?? null, $center) ?? ''] ?? [];
        return $find($data['center'] ?? null) + $find(null) + $data;
    }

    /**
     * 입출고비 줄의 1파렛트 적재량 (2027-01-02 사용자). 보관비에 적어 둔 값을 그대로 씀. 출고 자료는 센터 칸이 납품처이고 품목코드가 없기도 해서
     * 코드나 품목명이 같은 기준을 찾음: 이 센터의 것 → 센터 없이 적은 것 → 센터마다 적재량이 모두 같으면 그 값. 다르면 짐작하지 않고 적게 함
     * @param array $list 그 고객사의 settlement_storage_items 줄
     */
    public static function handlingPallet(array $data, array $list): array
    {
        $same = fn($a, $b) => Calc::squash($a) !== '' && Calc::squash($a) === Calc::squash($b);
        $hits = array_filter($list, fn($p) => $same($p['item_code'], $data['item_code'] ?? '')) ?: array_filter($list, fn($p) => (Calc::squash($p['item_code']) === '' || Calc::squash($data['item_code'] ?? '') === '') && $same($p['item_name'], $data['item'] ?? ''));
        $hits = array_values(array_filter($hits, fn($p) => (float)$p['per_plt'] > 0));
        $hit = current(array_filter($hits, fn($p) => $same($p['center_name'], $data['center'] ?? ''))) ?: current(array_filter($hits, fn($p) => Calc::squash($p['center_name']) === ''));
        if (!$hit && count(array_unique(array_map(fn($p) => (float)$p['per_plt'], $hits))) === 1) {
            $hit = ['center_name' => null, 'area' => null] + $hits[0];
        }
        return $hit ? ['per_plt' => (float)$hit['per_plt'], 'area' => $hit['area'] === null ? null : (float)$hit['area'], 'per_center' => $hit['center_name'], 'per_code' => $hit['item_code']] + $data : $data;
    }

    /**
     * 파레트로 청구하지 않는 계약의 입출고비에도 품목별 적재량과 파레트 수를 참고로 붙임 (2027-01-02 사용자 "품목별 파레트 적재가 왜 안나오지").
     * 금액을 계산한 뒤 화면에만 쓰는 값(stack)이라 청구 금액도 확정한 금액도 바뀌지 않음. 적재량은 지금 저장된 기준
     */
    private static function stacks(array $rows): array
    {
        $need = array_filter($rows, fn($x) => $x['section'] === 'handling' && !isset($x['calc']['pallet']));
        $list = $filed = [];
        foreach ($need ? Db::all('SELECT customer_name, center_name, item_code, item_name, per_plt, area FROM settlement_storage_items ORDER BY updated_at DESC') : [] as $p) {
            $list[$p['customer_name']][] = $p;
        }
        foreach ($need ? $rows : [] as $x) { // 같은 정산의 보관비 파일에 적힌 적재량
            $d = (array)$x['data'];
            if ($x['section'] === 'storage' && !empty($d['per_plt'])) {
                $filed[$x['customer']][] = ['center_name' => null, 'item_code' => $d['item_code'] ?? null, 'item_name' => $d['item'] ?? null, 'per_plt' => $d['per_plt'], 'area' => null];
            }
        }
        foreach ($need as $i => $x) {
            $d = self::handlingPallet((array)$x['data'], $list[$x['customer']] ?? []);
            $d = empty($d['per_plt']) ? self::handlingPallet($d, $filed[$x['customer']] ?? []) : $d;
            $rows[$i]['stack'] = ['plt' => Calc::movePlt($d), 'per_plt' => $d['per_plt'] ?? null, 'area' => $d['area'] ?? null, 'center' => $d['per_center'] ?? null, 'code' => $d['per_code'] ?? null];
        }
        return $rows;
    }

    /** 지난달 보관비 정산의 품목별 월말 재고 [고객사|품목 열쇠] => 수량. 제외한 줄은 뺌 */
    private static function lastStock(string $ym): array
    {
        $out = [];
        foreach (Db::all("SELECT r.customer_name, r.data FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE s.ym = ? AND r.section = 'storage' AND COALESCE(r.resolve_as, '') <> 'exclude'", [date('Y-m', strtotime("$ym-01 -1 month"))]) as $r) {
            $d = self::json($r['data']);
            if (isset($d['stock'])) {
                $k = $r['customer_name'] . '|' . self::storageHash($d['item_code'] ?? null, $d['item'] ?? null, $d['center'] ?? null);
                $out[$k] = ($out[$k] ?? 0) + $d['stock'];
            }
        }
        return $out;
    }

    public static function storageHash(?string $code, ?string $name, ?string $center = null): ?string
    {
        $key = Calc::squash($code) !== '' ? $code : $name;
        return Calc::squash($key) === '' ? null : self::hash(Calc::squash($center) === '' ? (string)$key : "center|$center|$key");
    }

    /** 확정 / 확정 해제 {confirmed, version} */
    public function confirm(Request $req): array
    {
        self::guard();
        $on = (bool)$req->get('confirmed');
        if (!$on) {
            Auth::require('settle.unconfirm');
        }
        Db::transaction(function () use ($req, $on) {
            $s = self::find($req->id(), true);
            if ((int)$req->get('version') !== (int)$s['version']) {
                throw new HttpException(409, '다른 직원이 먼저 고쳤습니다. 새로 열어 확인한 뒤 다시 눌러 주세요.');
            }
            if (($s['status'] === 'confirmed') === $on) {
                return;
            }
            if ($on) {
                $r = self::evaluate($s);
                if ($r['summary']['pending']) {
                    throw HttpException::validation(['rows' => "확인할 주문이 {$r['summary']['pending_orders']}건 있습니다. 모두 처리한 뒤 확정해 주세요."]);
                }
                foreach (array_unique(array_column($r['rows'], 'customer')) as $c) {
                    NoneMark::assertNone($c, NoneMark::waiting($s['ym'], $c), '확정');
                }
                // 계약 단가 0원: 안 적은 것인지 무상인지 알고 확정하게 함 (12-27)
                $free = count(array_filter($r['rows'], fn($row) => in_array('zero', $row['calc']['notes'], true)));
                if ($free && !$req->get('zero_ok')) {
                    $say = "계약 단가가 0원인 줄이 {$free}개 있습니다. 확인하고 다시 확정해 주세요.";
                    throw new HttpException(409, $say, ['zero' => $say]);
                }
                // 계약의 보관비 정산방식을 정하지 않아 월말재고로 계산한 줄: 알고 확정하게 함 (2027-01-02)
                $month = count(array_filter($r['rows'], fn($row) => $row['resolve'] !== 'exclude' && in_array('method', $row['calc']['notes'], true)));
                if ($month && !$req->get('month_ok')) {
                    $say = "계약의 보관비 정산방식을 정하지 않아 월말재고로 계산한 줄이 {$month}개 있습니다. 확인하고 다시 확정해 주세요.";
                    throw new HttpException(409, $say, ['method' => $say]);
                }
                foreach ($r['rows'] as $row) {
                    Db::query('UPDATE partner_settlement_rows SET calc = ? WHERE id = ?', [json_encode($row['calc'], JSON_UNESCAPED_UNICODE), $row['id']]);
                }
                $set = ['status' => 'confirmed', 'summary' => json_encode($r['summary'], JSON_UNESCAPED_UNICODE), 'confirmed_by' => Auth::id(), 'confirmed_at' => date('Y-m-d H:i:s'), 'vat_in' => (int)$r['vat']['on']]; // 저절로 정한 것도 확정하면 그대로 굳힘
            } else {
                Db::query('UPDATE partner_settlement_rows SET calc = NULL WHERE settlement_id = ?', [$s['id']]);
                $set = ['status' => 'draft', 'summary' => null, 'confirmed_by' => null, 'confirmed_at' => null];
            }
            Db::update('partner_settlements', $set + ['version' => (int)$s['version'] + 1], (int)$s['id']);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], $on ? 'confirm' : 'unconfirm', ['settled' => ($on ? $r['summary'] : self::json($s['summary']))['settled'] ?? null]);
        });
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        self::guard();
        Db::transaction(function () use ($req) {
            $s = self::draft($req->id());
            $n = (int)Db::value('SELECT COUNT(*) FROM partner_settlement_rows WHERE settlement_id = ?', [$s['id']]);
            Db::query('DELETE FROM partner_settlements WHERE id = ?', [$s['id']]);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'delete', ['ym' => $s['ym'], 'category' => $s['category'], 'partner' => $s['partner_name'], 'customers' => $s['customer_list'], 'file' => $s['file_name'], 'rows' => $n]);
        });
        return ['ok' => true];
    }

    /** 모든 줄을 지금 계약으로 계산 @return array{rows:array,summary:array,choices:array} */
    public static function evaluate(array $s): array
    {
        $sender = $s['partner_name'];
        $rows = self::rows((int)$s['id']);
        $contracts = self::contracts(array_values(array_unique(array_column($rows, 'customer_name'))));
        $maps = self::maps();
        $dups = self::duplicates($s, $rows); // 다른 정산의 저장된 줄과 견주므로 저장된 그대로 봄
        ['on' => $vat, 'rows' => $rows] = $vatInfo = self::prepare($s, $rows);
        $monthEnd = date('Y-m-t', strtotime($s['ym'] . '-01'));
        $pallets = in_array('storage', array_column($rows, 'section'), true) ? self::pallets() : [];
        $moves = [];
        foreach (in_array('handling', array_column($rows, 'section'), true) ? Db::all('SELECT customer_name, center_name, item_code, item_name, per_plt, area FROM settlement_storage_items ORDER BY updated_at DESC') : [] as $p) {
            $moves[$p['customer_name']][] = $p;
        }
        $filed = [];
        foreach (in_array('handling', array_column($rows, 'section'), true) ? $rows : [] as $r) { // 같은 정산의 보관비 파일에 적힌 적재량. 저장해 둔 기준이 먼저
            $d = $r['section'] === 'storage' ? self::json($r['data']) : [];
            if (!empty($d['per_plt'])) {
                $filed[$r['customer_name']][] = ['center_name' => null, 'item_code' => $d['item_code'] ?? null, 'item_name' => $d['item'] ?? null, 'per_plt' => $d['per_plt'], 'area' => null];
            }
        }
        $centers = array_flip(CenterController::labels(true));
        $orders = self::moveOrders($rows);
        $billed = []; // 주문 건으로 청구한 주문: [주문] => {base, work, unit}
        $out = $choices = [];
        $kinds = $seen = [];
        $memo = []; // 배송메세지나 기사메모가 하나라도 저장된 카테고리
        foreach ($rows as $r) {
            $d = self::json($r['data']);
            $memo[$r['section']] = ($memo[$r['section']] ?? false) || isset($d['msg']) || isset($d['memo']);
        }
        $visits = [];
        foreach ($rows as $r) { // 추가비는 주문마다 한 번. 같은 주문번호라도 다른 날 다시 간 것은 따로
            if ($r['section'] === 'install' && $r['resolve_as'] !== 'exclude') {
                $key = self::orderKey($r, $d = self::json($r['data']));
                $visits[$r['id']] = ['order' => $key === null ? null : $key . '|' . ($d['date'] ?? ''), 'no' => (int)$r['sort'] + 1, 'data' => $d];
            }
        }
        $once = Calc::onceExtras($visits);
        $trips = TripMatch::attach($rows, $s['ym']);
        foreach ($rows as $r) {
            $data = self::json($r['data']);
            if ($r['section'] === 'storage' && !isset($centers[$data['center'] ?? ''])) { // 센터 등록에서 이름이 바뀌었으면 다시 고르게
                unset($data['center']);
            }
            $raw = $r['section'];
            $section = Calc::base($raw);
            $customer = $r['customer_name'];
            $trip = $trips[$r['id']] ?? null; // 배차 금액은 저장하지 않고 확정할 때까지 늘 지금 값으로 (수송 정산과 어긋나지 않게)
            if ($trip) {
                $data = array_diff_key($data, $trip['claim'] ? ['no_amount' => 1] : []) + ($trip['trip'] ? ['trip' => $trip['trip']] : []) + ($trip['claim'] ?? []);
            }
            if ($section === 'storage' && Calc::noClaim($data)) {
                $data = self::withPallet($data, $pallets[$customer] ?? []);
            }
            if ($section === 'handling') {
                $data = self::handlingPallet($data, $moves[$customer] ?? []);
                $data = empty($data['per_plt']) ? self::handlingPallet($data, $filed[$customer] ?? []) : $data;
            }
            $target = fn(string $kind, string $sec, string $src): ?string => $maps["$kind|$customer|$sec|" . self::hash($src)] ?? null;
            if ($section === 'parcel' && $target('bytype', 'parcel', 'type') === '1') { // 운임타입으로 정산등급을 매칭하는 고객사
                $data['by_type'] = $byType[$customer] = true;
            }
            $usable = self::usable($contracts[$customer] ?? [], $section, $data['date'] ?? $monthEnd);
            $contract = $usable[0] ?? null;
            if (count($usable) > 1) { // 같은 기간 계약이 여럿이면 이 품목이 있는 계약
                foreach ($usable as $c) {
                    if (Calc::match($section, $data, $c['items'][$section] ?? [], Calc::linked($raw, $data, $target))) {
                        $contract = $c;
                        break;
                    }
                }
            }
            [$order, $known] = $orders[$r['id']] ?? [null, true];
            $calc = Calc::row($raw, $data + array_filter(['order_done' => isset($billed[$order]['base']), 'work_done' => isset($billed[$order]['work'])]) + ['no_memo' => !$memo[$raw]] + ($once[$r['id']] ?? []), $data['carrier'] ?? $sender, $contract, $target);
            if (($dup = $dups[$r['id']] ?? null) && empty($calc['held']) && ($data['dup_ok']['of'] ?? null) !== self::dupScope($dup)) { // [중복 아님]으로 정한 주문은 다시 묻지 않음
                $calc['issues'][] = 'dup';
                $calc['dup'] = $dup;
            }
            $calc['contract_id'] = $contract['id'] ?? null;
            if (isset($data['daily']) && min(array_column($data['daily'], 4)) < 0) { // 음수 재고는 파레트 0으로 계산되므로 꼭 알림 (2027-01-02)
                $calc['notes'][] = 'minus';
            }
            if (isset($data['daily'])) { // 재고 오차: 이 달 첫 전일재고가 지난달 정산의 월말 재고와 다르면 알림 (2027-01-02, Claude)
                $lastStock ??= self::lastStock($s['ym']);
                $was = $lastStock[$customer . '|' . self::storageHash($data['item_code'] ?? null, $data['item'] ?? null, $data['center'] ?? null)] ?? null;
                if ($was !== null && abs($was - $data['daily'][0][1]) >= 0.01) {
                    $calc['notes'][] = 'opening';
                    $calc['last_stock'] = $was;
                }
            }
            if ($section === 'parcel') {
                SheetSource::check($data, $raw, $calc, $contract['items']['parcel'] ?? []);
                if (isset($data['shop']) && $contract && in_array('item', $calc['issues'], true)) {
                    $unmapped[Calc::source($raw, $data)][] = $data;
                    $lines[Calc::source($raw, $data)] = $contract['items']['parcel'] ?? [];
                }
            }
            if ($trip && !$trip['trip']) {
                $calc['issues'] = ['tripgone'];
                $calc['levels'] = array_map(fn($l) => ['amount' => null, 'known' => null] + $l, $calc['levels']);
                $calc['expected'] = null;
            }
            if ($section === 'storage' && $contract && isset($data['center'])) {
                $named = array_filter(array_map(fn($it) => trim((string)($it['data']['center'] ?? '')), $contract['items']['storage'] ?? []), 'strlen');
                $lost = array_diff($named, array_keys($centers));
                if ($lost && !in_array($data['center'], $named, true)) { // 조용히 공통 단가로 계산하지 않게
                    $calc['issues'][] = 'ctcenter';
                    $calc['why'] = '계약 보관비의 센터 "' . implode(', ', $lost) . '" 은(는) 센터 등록에 없는 이름입니다. 계약에서 다시 골라 주세요';
                }
            }
            if ($why = self::why($calc, $contract, $contracts[$customer] ?? [], $section, $data['date'] ?? $monthEnd)) {
                $calc['contract_id'] = $why[1];
                $calc['why'] = $why[0];
            }
            if ($trip && !$trip['trip']) {
                $calc['why'] = $trip['why'];
            }
            if ($trip && isset($calc['trip'])) {
                $calc['trip']['billed_by'] = $trip['claim']['carrier'] ?? null; // 정산서 출력의 오차 비교에서 어느 업체의 청구인지
            }
            if ($order !== null && ($calc['qty_unit'] ?? null) === Calc::PER_ORDER) {
                $calc['order'] = $order;
                if (!$known) {
                    $calc['notes'][] = 'noorder';
                } elseif (isset($billed[$order]['unit']) && abs($billed[$order]['unit'] - (float)($calc['unit'] ?? 0)) >= 0.01) { // 한 주문의 품목마다 건당 단가가 다르면 첫 줄 단가로만 계산되므로 알림
                    $calc['notes'][] = 'ordermix';
                }
            }
            if ($order !== null && $r['resolve_as'] !== 'exclude' && empty($calc['free_move'])) { // 제외하거나 오출고로 0원인 줄은 그 주문의 한 건으로 세지 않고 다음 줄로
                if (($calc['qty_unit'] ?? null) === Calc::PER_ORDER) {
                    $billed[$order] = ($billed[$order] ?? []) + ['base' => true, 'unit' => (float)($calc['unit'] ?? 0)];
                }
                if (array_filter($calc['works'] ?? [], fn($w) => isset($w['order']))) {
                    $billed[$order]['work'] = true;
                }
            }
            $calc = Calc::settle($calc, $r['resolve_as'], $data);
            foreach ($usable as $c) {
                foreach ([$section, 'delivery', 'extra'] as $sec) {
                    if ($sec !== 'delivery' || $section === 'install') {
                        if (!isset($choices[$at = "$customer|" . ($sec === $section ? $raw : $sec)][$c['id']])) {
                            foreach ($sec === 'extra' && $section === 'parcel' ? $c['items']['fee'] ?? [] : [] as $it) {
                                $facts[$at][Calc::feeName($it['data'])][] = $it + ['fee' => true];
                            }
                            foreach ($c['items'][$sec] ?? [] as $it) {
                                if ($sec !== 'handling' || !Calc::isWork($it['data'])) {
                                    $facts[$at][Calc::baseLabel($sec, $it['data'])][] = $it;
                                }
                            }
                        }
                        $choices[$at][$c['id']] ??= array_merge($sec === 'extra' && $section === 'parcel' ? array_map(fn($it) => Calc::feeName($it['data']), $c['items']['fee'] ?? []) : [], array_map(fn($it) => Calc::baseLabel($sec, $it['data']), array_filter($c['items'][$sec] ?? [], fn($it) => $sec !== 'handling' || !Calc::isWork($it['data']))));
                    }
                }
            }
            foreach (Calc::splits($section) ? $usable : [] as $c) { // 품목 단가 매칭 창에서 이 주문의 구분을 고를 때: 정산등급마다 계약에 있는 구분
                if (isset($seen["$customer|$raw|{$c['id']}"])) {
                    continue;
                }
                $seen["$customer|$raw|{$c['id']}"] = true;
                foreach ($c['items'][$section] ?? [] as $it) {
                    foreach (Calc::SPLITS as $k => $_) {
                        $v = trim((string)($it['data'][$k] ?? ''));
                        $kinds["$customer|$raw"][Calc::baseLabel($section, $it['data'])][$k][Calc::squash($v)] ??= $v;
                    }
                }
            }
            $out[] = self::rowOut($r, $calc, !empty($data['by_type']));
        }
        foreach ($kinds as &$grades) {
            $grades = array_map(fn($keys) => array_map('array_values', $keys), $grades);
        }
        unset($grades);
        $out = self::orderNotes($out);
        $suggest = [];
        foreach ($unmapped ?? [] as $src => $list) { // 구글 시트로 만든 정산: 정산등급을 정하지 않은 품목의 추천
            $suggest[$src] = SheetSource::suggest($list, $lines[$src]);
        }
        return ['rows' => $out, 'suggest' => $suggest, 'summary' => self::summary($out), 'vat' => ['on' => $vat, 'can' => $vatInfo['can']], 'by_type' => array_keys($byType ?? []), 'kinds' => (object)$kinds, 'choice_info' => self::choiceInfo($facts ?? []), 'choices' => array_map(fn($by) => array_values(array_unique(array_filter(array_merge(...array_values($by)), 'strlen'))), $choices)];
    }

    /** 고르는 목록에 이름과 함께 보일 단가·비고. 단가는 매출 금액을 보는 직원에게만 @param array<string,array<string,array>> $facts [고객사|구분][항목 이름] => 계약 줄들 */
    public static function choiceInfo(array $facts): object
    {
        $price = in_array('sell', CarrierBillController::sides(), true);
        foreach ($facts as $at => $list) {
            $section = Calc::base(substr($at, strrpos($at, '|') + 1));
            foreach ($list as $label => $items) {
                $list[$label] = Calc::choiceInfo($section, $items, $price);
            }
            $facts[$at] = (object)$list;
        }
        return (object)$facts;
    }

    /** 계약 단가가 나오지 않는 까닭과 고칠 계약 (12-22 사용자 "계약단가도 안나오고"). 단가가 나왔으면 null @return array{0:string,1:?int}|null */
    private static function why(array $calc, ?array $contract, array $contracts, string $section, string $date): ?array
    {
        $label = self::SECTIONS[$section];
        if ($contract) {
            return match (true) {
                in_array('item', $calc['issues'], true) && empty($contract['items'][$section]) => ["계약의 {$label} 항목에 단가 줄이 없습니다", $contract['id']],
                in_array('twin', $calc['issues'], true) && Calc::base($section) === 'transport' => ["계약에 \"{$calc['base']}\" 운송비가 단가가 다르게 여러 줄 있습니다. 계약에서 줄마다 상차지명을 적어 주세요", $contract['id']],
                in_array('twin', $calc['issues'], true) => ["계약의 정산등급 \"{$calc['base']}\"에 단가가 다른 줄이 여러 개 있습니다. 정산등급이나 구분을 다르게 적어 주세요", $contract['id']],
                in_array('price', $calc['issues'], true) => ["계약의 {$label} 항목에 " . implode(', ', $calc['blank']) . ' 단가가 비어 있습니다', $contract['id']],
                in_array('crewrate', $calc['issues'], true) => ['계약에 설치팀 ' . Calc::REGIONS[$calc['region']] . ' 수수료율이 없습니다. 계약의 설치비 표에서 적어 주세요 (없으면 0)', $contract['id']],
                default => null,
            };
        }
        if (!in_array('contract', $calc['issues'], true)) {
            return null;
        }
        if (!$contracts) {
            return ['이 고객사 이름으로 등록한 계약이 없습니다', null];
        }
        $mine = array_values(array_filter($contracts, fn($c) => self::covers($c, $section)));
        if (!$mine) {
            return ["계약은 있지만 {$label} 항목이 없습니다. 계약에 {$label} 항목을 추가해 주세요", $contracts[0]['id']];
        }
        $late = array_values(array_filter($mine, fn($c) => $c['start_date'] > $date));
        return count($late) === count($mine) ? ['계약의 적용 시작일(' . min(array_column($late, 'start_date')) . ")이 정산 기준일({$date})보다 늦습니다", $late[count($late) - 1]['id']] : ['이 정산월에 쓸 수 있는 계약이 없습니다. 이미 종료된 계약입니다', $mine[0]['id']];
    }

    /** 이 항목이 들어 있는 계약인지. 기타·도급비는 계약 항목이 없어 어느 계약이든 됨 */
    private static function covers(array $c, string $section): bool
    {
        return $section === 'etc' || isset($c['chains'][$section]) || !empty($c['items'][$section]);
    }

    /** 그 날짜에 쓸 수 있는 계약. 기간 안 → 기간은 지났지만 종료하지 않은 계약(갱신 협의 중) 순서, 가장 앞선 묶음만 */
    public static function usable(array $contracts, string $section, string $date): array
    {
        $best = [];
        foreach ($contracts as $c) {
            if ($c['start_date'] > $date || !self::covers($c, $section)) {
                continue;
            }
            $over = $c['end_date'] && $c['end_date'] < $date;
            if ($over && ($c['status'] === 'ended' || $c['replaced'])) {
                continue;
            }
            $best[$over ? 2 : ($c['status'] === 'ended' ? 1 : 0)][] = $c;
        }
        ksort($best);
        return reset($best) ?: [];
    }

    /** 확정한 정산: 저장해 둔 결과. v166 까지 확정한 것은 저장한 줄로 합계만 지금 모양으로 다시 냄 @return array{0:array,1:array} */
    /**
     * 택배비·반품비 원자료를 계산에 쓸 모양으로. 저장된 줄은 그대로 두고 읽을 때만 바꿈.
     *  - 금액에 부가세가 들어 있으면 1.1로 나눔. 정하지 않았으면(NULL) 택배사가 준 파일일 때만: 청구 협력사가 택배사이거나 받는 분 이름을 *로 가린 파일
     *  - 청구데이터에서 가져온 줄은 그때 이미 공급가로 옮겼으므로 나누지 않음. 부가세 별도로 올린 청구데이터만 사람이 켤 수 있음
     *  - 롯데택배가 준 파일이면 크기를 운임타입으로 읽게 택배사를 채움
     * @return array{on:bool,can:bool,rows:array}
     */
    private static function prepare(array $s, array $rows): array
    {
        $parcel = array_filter($rows, fn($r) => Calc::base($r['section']) === 'parcel');
        if (!$parcel) {
            return ['on' => false, 'can' => false, 'rows' => $rows];
        }
        $net = []; // 이미 부가세를 뺀 줄. 원래 정산서가 지워졌으면 뺀 것으로 봄
        foreach (array_chunk(array_filter(array_column($parcel, 'bill_row_id')), 1000) as $ids) {
            $raw = array_column(Db::all('SELECT r.id FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id WHERE b.vat_included = 0 AND r.id IN (' . implode(',', array_map('intval', $ids)) . ')'), 'id', 'id');
            $net += array_diff_key(array_flip($ids), $raw);
        }
        $mine = array_filter($parcel, fn($r) => $r['bill_row_id'] === null && ($r['sheet_key'] ?? null) === null); // 구글 시트의 줄에는 원자료 금액이 없음
        $masked = count(array_filter($mine, fn($r) => str_contains(self::json($r['data'])['recipient'] ?? '', '*')));
        $auto = $s['status'] !== 'confirmed' && $mine && (Calc::isCourier($s['partner_name']) || $masked * 2 > count($mine));
        $on = $s['vat_in'] === null ? $auto : (bool)$s['vat_in'];
        $can = false;
        foreach ($parcel as $i => $r) {
            $data = self::json($r['data']);
            $open = $r['bill_row_id'] === null || !isset($net[$r['bill_row_id']]);
            $can = $can || ($open && !Calc::noClaim($data));
            if ($on && $open && ($s['vat_in'] !== null || $r['bill_row_id'] === null)) {
                $data = Calc::withoutVat($data);
            }
            if (!isset($data['carrier']) && !isset($data['side']) && Calc::parcelType($s['partner_name'], null)) {
                $data = ['carrier' => $s['partner_name'], 'no_carrier' => 1] + $data;
            }
            $rows[$i]['data'] = json_encode((object)$data, JSON_UNESCAPED_UNICODE);
        }
        return ['on' => $on && $can, 'can' => $can, 'rows' => $rows];
    }

    /** 원자료 금액에 부가세가 들어 있는지 정함 {on} */
    public function vat(Request $req): array
    {
        self::guard();
        $on = (int)(bool)$req->get('on');
        Db::transaction(function () use ($req, $on) {
            $s = self::draft($req->id());
            if (!self::prepare($s, self::rows((int)$s['id']))['can']) {
                throw HttpException::validation(['on' => '부가세를 나눌 택배비 금액이 없는 정산입니다.']);
            }
            Db::update('partner_settlements', ['vat_in' => $on, 'version' => (int)$s['version'] + 1], (int)$s['id']);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'vat', ['on' => $on]);
        });
        return ['ok' => true];
    }

    /** 이 고객사의 택배비를 운임타입으로 정산등급에 매칭할지 {customer, on} */
    public function byType(Request $req): array
    {
        self::guard();
        $in = $req->input();
        Db::transaction(function () use ($req, $in) {
            $s = self::draft($req->id());
            $customer = (string)Input::str($in, 'customer', 100);
            if (!array_filter(self::rows((int)$s['id']), fn($r) => $r['customer_name'] === $customer && Calc::base($r['section']) === 'parcel')) {
                throw HttpException::validation(['customer' => '이 정산에 택배비가 있는 고객사가 아닙니다.']);
            }
            self::saveMap('bytype', $customer, 'parcel', 'type', empty($in['on']) ? '' : '1');
            // 같은 고객사의 확인 중인 다른 정산도 금액이 달라지므로 판 번호를 올림
            Db::query("UPDATE partner_settlements SET version = version + 1 WHERE status <> 'confirmed' AND id IN (SELECT settlement_id FROM partner_settlement_rows WHERE customer_name = ?)", [$customer]);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'bytype', ['customer' => $customer, 'on' => !empty($in['on'])]);
        });
        return ['ok' => true];
    }

    /** 확정한 정산의 줄 (확정한 때의 금액 그대로) */
    public static function frozen(array $s): array
    {
        return self::fixed($s, true)[0];
    }

    /** 확정한 정산에서 고친 줄만 다시 계산해 굳힘. 다른 줄의 금액은 그대로. 트랜잭션 안에서 부름 (BlankFill) @param int[] $ids @return array 고친 뒤의 모든 줄 */
    public static function refreeze(array $s, array $ids): array
    {
        $new = array_intersect_key(array_column(self::evaluate($s)['rows'], null, 'id'), array_flip($ids));
        if (array_filter($new, fn($r) => $r['calc']['settled'] === null)) {
            throw HttpException::validation(['rows' => '채운 뒤 금액을 정할 수 없는 줄이 있습니다. 확정을 해제하고 채운 다음, 확인할 주문을 처리해 다시 확정해 주세요.']);
        }
        $rows = array_map(fn($r) => $new[$r['id']] ?? $r, self::frozen($s));
        foreach ($new as $r) {
            Db::query('UPDATE partner_settlement_rows SET calc = ? WHERE id = ?', [json_encode($r['calc'], JSON_UNESCAPED_UNICODE), $r['id']]);
        }
        Db::update('partner_settlements', ['summary' => json_encode(self::summary($rows), JSON_UNESCAPED_UNICODE), 'version' => (int)$s['version'] + 1], (int)$s['id']);
        return $rows;
    }

    private static function fixed(array $s, bool $withRows = false): array
    {
        $sum = self::json($s['summary']);
        $old = !isset($sum['stages']);
        $rows = $withRows || $old ? array_map(fn($r) => self::rowOut($r, Calc::upgrade(self::json($r['calc']))), self::prepare($s, self::rows((int)$s['id']))['rows']) : [];
        if ($rows) {
            $rows = self::orderNotes($rows);
            $new = self::summary($rows);
            $sum = $old ? $new : array_intersect_key($new, ['diff' => 1, 'diff_orders' => 1, 'notes' => 1]) + $sum; // 참고 표시만 다시 셈. 확정한 금액은 저장한 그대로
        }
        return [$rows, $sum];
    }

    /**
     * 본체·하체로 나뉜 줄은 한 주문이라 (12-24 사용자), 줄마다 원자료와 달라도 주문 합계가 같으면 "단가 오차·금액 다름"을 붙이지 않음.
     * 추가비가 종류마다 다르거나 품목 금액과 추가비가 서로 상쇄된 주문은 그대로 둠
     */
    private static function orderNotes(array $rows): array
    {
        $by = [];
        foreach ($rows as $i => $r) {
            if ($r['order'] !== null && $r['resolve'] !== 'exclude') {
                $by[implode('|', [$r['section'], $r['order'], $r['data']->date ?? ''])][] = $i;
            }
        }
        foreach ($by as $list) {
            $sum = ['base' => 0.0];
            $levels = [];
            foreach ($list as $i) {
                $c = $rows[$i]['calc'];
                $level = $c['ref']['level'] ?? null;
                if ($level === null || ($c['diff'] ?? null) === null) { // 비교할 금액을 모르는 줄이 있으면 그대로
                    continue 2;
                }
                $levels[$level] = true;
                ['base' => $base, 'extras' => $extras] = Calc::gaps($rows[$i]['section'], $c, (array)$rows[$i]['data'], array_column($c['levels'], null, 'level')[$level]['extras'] ?? [], (float)$c['diff']);
                $sum['base'] += $base;
                foreach ($extras as $k => $v) {
                    $sum[$k] = ($sum[$k] ?? 0.0) + $v;
                }
            }
            if (count($list) < 2 || count($levels) > 1 || array_filter($sum, fn($v) => abs($v) >= 1)) {
                continue;
            }
            foreach ($list as $i) {
                $rows[$i]['calc']['notes'] = array_values(array_diff($rows[$i]['calc']['notes'], ['unit', 'diff']));
            }
        }
        return $rows;
    }

    /**
     * 단계별 합계: 계약사(0)는 고객사에게, 1~5차는 위 단계에게 받는 금액. 현금수금은 부가세를 뺀 금액만큼 모든 단계에서 뺌 (거래명세서·정산서와 같음)
     * @return array<array{level:int,name:string,orders:int,supply:float,vat:float,total:float,gain:?float}>
     */
    private static function stages(array $rows): array
    {
        $out = [];
        foreach ($rows as $r) {
            if ($r['resolve'] === 'exclude' || $r['calc']['settled'] === null) {
                continue;
            }
            $levels = $r['calc']['levels'];
            foreach ($levels as $i => $l) {
                $s = &$out[$l['level'] . '|' . Calc::plain($l['name'])];
                $s ??= ['level' => $l['level'], 'name' => $l['name'], 'orders' => [], 'sum' => 0.0, 'cod' => 0.0, 'gain' => null];
                $s['orders'][self::order($r)] = true;
                $s['sum'] += $l['amount'];
                $s['cod'] += (float)($r['data']->cod ?? 0);
                if (isset($levels[$i + 1])) {
                    $s['gain'] = ($s['gain'] ?? 0) + $l['amount'] - $levels[$i + 1]['amount'];
                } elseif ($i === 0 && !empty($r['data']->chain)) { // 협력사 없이 청구만 하는 기타 정산은 모두 계약사 손익
                    $s['gain'] = ($s['gain'] ?? 0) + $l['amount'];
                }
                unset($s);
            }
        }
        usort($out, fn($a, $b) => [$a['level'], $a['name']] <=> [$b['level'], $b['name']]);
        return array_map(fn($s) => ['level' => $s['level'], 'name' => $s['name'], 'orders' => count($s['orders']), 'gain' => $s['gain'] === null ? null : round($s['gain'])] + Calc::totals($s['sum'], $s['cod']), $out);
    }

    /** 주문건수를 셀 때의 열쇠: 같은 주문의 줄(본체·하체 등)은 한 건, 어느 주문인지 모르는 줄은 줄마다 한 건 */
    private static function order(array $r): string
    {
        return $r['order'] ?? $r['customer'] . '|#' . $r['id'];
    }

    private static function summary(array $rows): array
    {
        $sum = ['rows' => count($rows), 'orders' => 0, 'pending' => 0, 'pending_orders' => 0, 'unknown_orders' => 0, 'no_claim_orders' => 0, 'diff_orders' => 0, 'claim' => 0.0, 'settled' => 0.0, 'cod' => 0.0, 'diff' => 0.0, 'issues' => [], 'notes' => [], 'sections' => []];
        $claimCod = 0.0;
        $orders = [];
        foreach ($rows as $r) {
            $c = $r['calc'];
            $order = self::order($r);
            $cod = (float)($r['data']->cod ?? 0);
            $diff = in_array('diff', $c['notes'], true);
            foreach (['orders' => true, 'unknown_orders' => $c['expected'] === null, 'no_claim_orders' => $c['claim'] === null, 'pending_orders' => $c['settled'] === null, 'diff_orders' => $diff] as $k => $on) {
                if ($on) {
                    $orders[$k][$order] = true;
                }
            }
            $claimCod += $cod;
            $sum['claim'] += $c['claim'];
            $sum['diff'] += $diff ? $c['diff'] : 0;
            foreach (['issues', 'notes'] as $k) {
                foreach ($c[$k] as $i) {
                    $sum[$k][$i] = ($sum[$k][$i] ?? 0) + 1;
                }
            }
            $sum['sections'][$r['section']] = ($sum['sections'][$r['section']] ?? 0) + 1;
            if ($c['settled'] === null) {
                $sum['pending']++;
            } elseif ($r['resolve'] !== 'exclude') { // 제외한 줄은 착불비도 정산에서 뺌
                $sum['settled'] += $c['settled'];
                $sum['cod'] += $cod;
            }
        }
        foreach ($orders as $k => $set) {
            $sum[$k] = count($set);
        }
        foreach (['issues', 'notes', 'sections'] as $k) {
            $sum[$k] = (object)$sum[$k];
        }
        $sum['stages'] = self::stages($rows);
        $sum['claim_total'] = Calc::totals($sum['claim'], $claimCod);
        $sum['settled_total'] = Calc::totals($sum['settled'], $sum['cod']);
        return $sum;
    }

    /** 같은 주문이 이 정산 안이나 다른 정산에 또 있는지. 원자료를 누가 줬는지와 상관없이 고객사에 두 번 청구하지 않게 @return array<int,string> 줄 번호 => 어디에 있는지 */
    /** 무엇과 겹치는지. 이 정산 안이면 순번이 달라져도 같은 것으로 보고, 나중에 다른 달 정산과 겹치면 다시 물음 */
    private static function dupScope(string $of): string
    {
        return str_starts_with($of, '이 정산') ? 'own' : $of;
    }

    private static function duplicates(array $s, array $rows): array
    {
        $key = fn($r) => implode('|', [$r['customer_name'], $r['section'], Calc::waybill($r['section'], $r['order_no']), Calc::squash(Calc::source($r['section'], $d = self::json($r['data']), true)), self::realNo($d) ? '' : $d['date'] ?? '', implode('|', array_map(fn($std, $raw) => $std ?? Calc::squash($raw), Calc::delivery($d), [$d['order_type'] ?? '', $d['status'] ?? '']))]);
        $seen = $out = [];
        $nos = array_unique(array_merge([], ...array_map(fn($r) => $r['order_no'] === null ? [] : (Calc::base($r['section']) === 'parcel' ? Calc::waybillForms($r['order_no']) : [$r['order_no']]), $rows)));
        foreach (array_chunk($nos, 5000) as $part) {
            foreach (Db::all('SELECT r.section, r.customer_name, r.order_no, r.data, s.ym FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id
                WHERE s.id <> ? AND COALESCE(r.resolve_as, \'\') <> \'exclude\' AND r.order_no IN (' . implode(',', array_fill(0, count($part), '?')) . ')', array_merge([$s['id']], $part)) as $r) {
                $seen[$key($r)] = str_replace('-', '년 ', $r['ym']) . '월 정산';
            }
        }
        foreach ($rows as $r) {
            if ($r['order_no'] === null) {
                continue;
            }
            $k = $key($r);
            if (isset($seen[$k])) {
                $out[$r['id']] = $seen[$k];
            } elseif ($r['resolve_as'] !== 'exclude') { // 제외한 줄은 다른 줄의 중복 근거가 되지 않음
                $seen[$k] = '이 정산의 순번 ' . ((int)$r['sort'] + 1);
            }
        }
        return $out;
    }

    /** 고객사별 계약(구조·단가 포함), 최근 시작 먼저 @return array<string, array> */
    public static function contracts(array $customers): array
    {
        if (!$customers) {
            return [];
        }
        $in = implode(',', array_fill(0, count($customers), '?'));
        $list = [];
        foreach (Db::all("SELECT c.id, c.customer_name, c.contract_name, c.start_date, c.end_date, c.status, EXISTS (SELECT 1 FROM contracts n WHERE n.prev_contract_id = c.id) AS replaced
            FROM contracts c WHERE c.customer_name IN ($in) ORDER BY c.start_date DESC, c.id DESC", $customers) as $c) {
            $list[(int)$c['id']] = ['id' => (int)$c['id'], 'chains' => [], 'items' => []] + $c;
        }
        if (!$list) {
            return [];
        }
        $ids = implode(',', array_keys($list));
        foreach (Db::all("SELECT * FROM contract_sections WHERE contract_id IN ($ids)") as $s) {
            $list[(int)$s['contract_id']]['chains'][$s['section']] = ['structure' => $s['structure'],
                'tiers' => $tiers = \App\Modules\Contract\ContractController::tierNames($s)];
            if ($s['section'] === 'install') { // 설치팀 단계는 권역별 수수료율을 뺀 금액이 매입
                $crew ??= Fees::names();
                $list[(int)$s['contract_id']]['chains']['install'] += ['crew' => array_keys(array_filter(['', ...$tiers], fn($t) => $t !== '' && Fees::isCrew($t, $crew))), 'crew_rates' => self::json($s['crew_rates'] ?? null) ?: null];
            }
        }
        foreach (Db::all("SELECT contract_id, section, data, subs FROM contract_items WHERE contract_id IN ($ids) ORDER BY sort, id") as $r) {
            // 택배비 표의 기타비용 줄은 정산단가가 아니므로 따로 (12-24 사용자)
            $sec = $r['section'] === 'parcel' && Calc::feeName(self::json($r['data'])) !== null ? 'fee' : $r['section'];
            $list[(int)$r['contract_id']]['items'][$sec][] = ['data' => match (true) {
                Calc::splits($r['section']) => Calc::specSplit(self::json($r['data'])),
                $r['section'] === 'delivery' => Calc::plainRate(self::json($r['data'])),
                default => self::json($r['data']),
            }, 'subs' => self::json($r['subs'])];
        }
        $out = [];
        $sheet = SheetSource::customer();
        foreach ($list as $c) {
            if ($sheet !== null && $c['customer_name'] === $sheet && isset($c['items']['parcel'])) {
                $c['items']['parcel'] = SheetSource::uniqueGrades($c['items']['parcel']);
            }
            $out[$c['customer_name']][] = $c;
        }
        return $out;
    }

    /** 받는 분의 연락처와 상세 주소 (2027-01-02 사용자 "개인정보도 넣어야 해"): 화면에는 뒤 네 자리만, 전체는 암호문으로 @return array{phone?:string,priv?:string} */
    private static function sealOrder(array $r): array
    {
        $v = [];
        foreach (['phone' => [$r['phone'] ?? null, 50], 'address' => [$r['full'] ?? null, 300]] as $k => [$x, $max]) {
            $v[$k] = is_scalar($x) ? mb_substr(trim(preg_replace('/\s+/u', ' ', (string)$x)), 0, $max) : '';
        }
        if (!$v = array_filter($v, 'strlen')) {
            return [];
        }
        $tail = substr(preg_replace('/\D/', '', $v['phone'] ?? ''), -4);
        return (isset($v['phone']) ? ['phone' => strlen($tail) === 4 ? '****' . $tail : '****'] : []) + ['priv' => StaffPrivate::seal(json_encode($v, JSON_UNESCAPED_UNICODE), self::SEAL)];
    }

    /** 저장한 연락처와 전체 주소 @return array{phone?:string,address?:string} */
    public static function openOrder(array $data): array
    {
        return isset($data['priv']) ? json_decode((string)StaffPrivate::open($data['priv'], self::SEAL), true) ?: [] : [];
    }

    /** 주문 한 건의 연락처와 전체 주소. 누가 언제 봤는지 먼저 이력에 남김 (값은 남기지 않음) */
    public function reveal(Request $req): array
    {
        self::guard();
        $row = (int)($req->input()['row'] ?? 0);
        $d = self::json(Db::value('SELECT data FROM partner_settlement_rows WHERE id = ? AND settlement_id = ?', [$row, $req->id()]) ?: null);
        if (!isset($d['priv'])) {
            throw new HttpException(404, '저장한 연락처나 주소가 없습니다.');
        }
        Audit::log('settlement', 'partner_settlement', $req->id(), 'view_private', ['row' => $row]);
        return self::openOrder($d);
    }

    /** 입출고비 한 줄을 올릴 때와 똑같이 정리 (원본에서 다시 읽기) */
    public static function cleanMove(array $r, int $no): array
    {
        return self::clean(['section' => 'handling'] + $r, $no);
    }

    /** 정산본 한 줄 정리: 아는 칸만. 주소는 권역 확인에 필요한 앞부분만 남김 */
    private static function clean(array $r, int $no): array
    {
        $out = [];
        foreach (self::TEXT as $k) {
            $v = is_scalar($r[$k] ?? null) ? trim(preg_replace('/\s+/u', ' ', (string)$r[$k])) : '';
            if ($k === 'address') {
                $v = implode(' ', array_slice(explode(' ', $v), 0, 3));
            } elseif ($k === 'addr') {
                $v = self::street($v);
            } elseif (in_array($k, ['msg', 'memo', 'note'], true)) {
                $v = self::mask($v);
            }
            if ($v !== '') {
                $out[$k] = mb_substr($v, 0, $k === 'order_no' ? 100 : ($k === 'msg' || $k === 'memo' ? 500 : 200));
            }
        }
        if (($r['section'] ?? '') === 'handling') {
            $out += self::sealOrder($r);
        }
        if (($r['section'] ?? '') === 'handling') {
            foreach ([['order_no', 'order_no2'], ['order_no2', 'order_no']] as [$k, $other]) { // 전화번호는 저장하지 않음 (settle-import.js 와 같음)
                if (isset($out[$k]) && self::isPhone($out[$k])) {
                    if (isset($out[$other]) && !self::isPhone($out[$other])) {
                        unset($out[$k]);
                    } else {
                        $out[$k] = trim(($out['recipient'] ?? '') . ' ' . substr($out[$k], -4));
                    }
                }
            }
        } elseif (isset($out['order_no']) && ($r['section'] ?? '') === 'install') {
            $out['order_no'] = self::orderNo($out);
        } elseif (isset($out['order_no'])) {
            $out['order_no'] = Calc::waybill((string)($r['section'] ?? ''), $out['order_no']);
        }
        foreach (['date', 'reg_date', 'fix_date'] as $k) {
            if (isset($out[$k]) && !(preg_match('/^(\d{4})-(\d\d)-(\d\d)$/', $out[$k], $m) && checkdate((int)$m[2], (int)$m[3], (int)$m[1]))) {
                throw HttpException::validation(['rows' => "{$no}번째 줄의 날짜를 읽지 못했습니다. ({$out[$k]})"]);
            }
        }
        foreach (self::NUM as $k) {
            $v = is_scalar($r[$k] ?? null) ? str_replace([',', ' '], '', (string)$r[$k]) : '';
            if ($v === '') {
                continue;
            }
            if (!is_numeric($v) || abs((float)$v) > 1e11) {
                throw HttpException::validation(['rows' => "{$no}번째 줄에 숫자가 아닌 금액이나 수량이 있습니다. ({$v})"]);
            }
            $out[$k] = round((float)$v, 4) + 0;
        }
        return $out;
    }

    /**
     * 일별 파레트로 정산하는 보관비의 일자별 재고 (2027-01-02 사용자). daily = [[일자, 전일재고, 입고, 출고, 당일재고], …] 일자순.
     * 월말 재고(stock)는 마지막 날의 당일재고. factor = 파일의 청구합계가 파레트 수 × 단가의 몇 배인지 (1이면 없음)
     * plt_fee = 파일의 1파레트 하루 단가, file_factor = 파일에서 읽은 배수 (품목에 저장한 배수로 바뀌어도 남김). 계약 단가 줄을 찾고 두 배를 두 번 곱하지 않는 데 씀
     * @return array{daily?:array,stock?:float,factor?:float,plt_fee?:float,file_factor?:float}
     */
    public static function daily(array $r, string $ym, int $no): array
    {
        if (!isset($r['daily'])) {
            return [];
        }
        $bad = fn(string $say) => HttpException::validation(['rows' => "{$no}번째 품목의 일자별 재고: $say"]);
        $out = [];
        foreach (is_array($r['daily']) ? $r['daily'] : [] as $d) {
            $day = is_array($d) && is_string($d[0] ?? null) ? $d[0] : '';
            if (!preg_match('/^\d{4}-\d\d-(\d\d)$/', $day, $m) || substr($day, 0, 7) !== $ym || (int)$m[1] < 1 || (int)$m[1] > (int)date('t', strtotime("$ym-01"))) {
                throw $bad("정산월({$ym})의 일자가 아닙니다. ({$day})");
            }
            $nums = [];
            foreach ([1, 2, 3, 4] as $k) {
                if (!is_numeric($d[$k] ?? null) || abs((float)$d[$k]) > 1e9) {
                    throw $bad("{$day}의 재고 수량을 읽지 못했습니다.");
                }
                $nums[] = round((float)$d[$k], 2) + 0;
            }
            if (isset($out[$day])) {
                throw $bad("{$day}이(가) 두 번 있습니다.");
            }
            $out[$day] = [$day, ...$nums];
        }
        if (!$out) {
            throw $bad('읽은 일자가 없습니다.');
        }
        ksort($out);
        $out = array_values($out);
        $factor = is_numeric($r['factor'] ?? null) ? round((float)$r['factor'], 3) : 1.0;
        return ['daily' => $out, 'stock' => end($out)[4], 'no_amount' => 1.0] + ($factor > 0 && $factor <= 1000 && $factor != 1.0 ? ['factor' => $factor, 'file_factor' => $factor] : [])
            + (is_numeric($r['plt_fee'] ?? null) && $r['plt_fee'] > 0 && $r['plt_fee'] < 1e7 ? ['plt_fee' => round((float)$r['plt_fee'], 2)] : []);
    }

    private static function isPhone(string $v): bool
    {
        return (preg_match('/^(\+?82[-. ]?)?0?1[016789][-. ]?\d{3,4}[-. ]?\d{4}$/', $v) && preg_match('/^(\+|0|82)|[-. ]/', $v))
            || preg_match('/^(\+?82[-. ]?\(?0?|\(?0)(2|3[1-3]|4[1-4]|5[0-5]\d?|6[1-4]|70)\)?[-. ]?\d{3,4}[-. ]?\d{4}$/', $v) // 유선·인터넷·안심번호
            || preg_match('/^(15(22|33|44|66|77|88|99)|16(00|11|22|33|44|55|61|66|70|88|99)|18(00|11|33|44|55|66|77|99))[-. ]\d{4}$/', $v); // 대표번호
    }

    /** 주문번호로 주문을 가릴 수 있는지. 전화번호나 그것을 바꾼 "고객명 1234"는 여러 번 주문한 고객을 가리지 못함 */
    private static function realNo(array $d, string $k = 'order_no'): bool
    {
        $no = (string)($d[$k] ?? '');
        return $no !== '' && !self::isPhone($no) && !(isset($d['recipient']) && preg_match('/^' . preg_quote($d['recipient'], '/') . ' \d{4}$/u', $no));
    }

    /**
     * 입출고비에서 한 주문인 줄들 (2027-01-02 사용자 "주문 정산도 있어"): 주문번호가 같은 줄, 주문번호가 없으면 위 주문에 이어진 줄(cont). 입고와 출고는 따로.
     * 둘 다 없으면 줄마다 한 건으로 세고 알림 @return array<int,array{0:string,1:bool}> 줄 id => [주문, 주문을 알아봤는지]
     */
    public static function moveOrders(array $rows): array
    {
        $out = $last = $same = [];
        $rows = array_map(fn($r) => ['data' => is_array($r['data']) ? $r['data'] : self::json($r['data'])] + $r, array_filter($rows, fn($r) => $r['section'] === 'handling'));
        [$first, $second] = self::ORDER_BY;
        $no = fn($r, $k) => $r['customer_name'] . '|' . ($r['data']['inout'] ?? '') . '|' . Calc::squash($r['data'][$k]);
        foreach ($rows as $r) { // 번호가 둘 다 적힌 줄. 뒤의 번호만 적힌 줄도 같은 주문으로 묶음
            if (self::realNo($r['data'], $first) && self::realNo($r['data'], $second)) {
                $same[$no($r, $second)] ??= $no($r, $first);
            }
        }
        foreach ($rows as $r) {
            $d = $r['data'];
            $at = implode('|', [$r['customer_name'], $d['sheet'] ?? '', $d['inout'] ?? '']);
            $who = self::realNo($d, $first) ? [$no($r, $first), true] : (self::realNo($d, $second) ? [$same[$no($r, $second)] ?? $no($r, $second), true]
                : (!empty($d['cont']) && isset($last[$at]) ? $last[$at] : [$r['customer_name'] . '|#' . $r['id'], isset($d['recipient']) || isset($d['order_no']) || isset($d['order_no2'])]));
            $out[(int)$r['id']] = $last[$at] = $who;
            if (!empty($d['cont'])) { // 이어진 줄이 있으면 그 파일은 주문마다 첫 줄에만 적는 양식
                $out[(int)$r['id']][1] = true;
            }
        }
        return $out;
    }

    /** 목록에 보여 줄 번호. 입출고비는 주문번호와 오더번호가 다르면 둘 다 */
    public static function shownNo(string $section, array $d): ?string
    {
        return $section === 'handling' ? (implode(' / ', array_unique(array_filter([$d['order_no'] ?? '', $d['order_no2'] ?? ''], fn($v) => $v !== ''))) ?: null) : Calc::waybill($section, $d['order_no'] ?? null);
    }

    /** 한 주문을 묶는 열쇠. 주문번호가 없거나 전화번호면 고객명·주소·배송일로. [중복 아님]으로 정한 것은 다른 주문. null = 알 수 없음 */
    public static function orderKey(array $r, array $d): ?string
    {
        if ($r['section'] === 'handling') { // 입출고비의 건수는 전처럼 줄마다. 주문번호는 보여 주고 찾는 데 씀
            return null;
        }
        $dup = isset($d['dup_ok']) ? '|중복 아님' : '';
        if (self::realNo($d)) {
            return "{$r['customer_name']}|" . Calc::waybill($r['section'], (string)$d['order_no']) . $dup;
        }
        if ($r['section'] === 'install' && isset($d['recipient'], $d['date'])) {
            return implode('|', [$r['customer_name'], $d['recipient'], $d['order_no'] ?? '', $d['date'], Calc::squash($d['addr'] ?? $d['address'] ?? '')]) . $dup;
        }
        return isset($d['order_no']) ? "{$r['customer_name']}|{$d['order_no']}$dup" : null;
    }

    /** 주문번호 칸에 전화번호를 적는 고객사가 있음. 전화번호는 저장하지 않으므로 다른 주문번호 → 고객명과 뒤 네 자리로 바꿈 (settle-import.js orderNo 와 같음) */
    private static function orderNo(array $d): string
    {
        if (!self::isPhone($d['order_no'])) {
            return $d['order_no'];
        }
        return isset($d['order_no2']) && !self::isPhone($d['order_no2']) ? $d['order_no2'] : trim(($d['recipient'] ?? '') . ' ' . substr($d['order_no'], -4));
    }

    /** 배송메세지·기사메모에 섞여 있는 전화번호, 현관 비밀번호, 동·호수를 가림. 화면(settle-import.js mask)에서도 보내기 전에 가림 */
    public static function mask(string $v): string
    {
        $v = preg_replace('/(?<!\d)(?:\+?82[-. ]?0?|0)(?:1[016789]|2|[3-6]\d|70|50\d)[-.) ]*\d{3,4}[-. ]*\d{4}(?!\d)/u', '***', $v);
        $v = preg_replace('/((?:비번|비밀번호|패스워드|현관|출입|공동|경비|열쇠|도어락|번호키)[^\d#*]{0,12})[\d#*][\d#* ]{2,}/u', '$1***', $v);
        $v = preg_replace('/[#*]\s*\d{3,}[#*]?|\d{3,}\s*[#*]/u', '***', $v);
        return preg_replace('/\d+\s*동\s*\d+\s*호|\d{2,}\s*호(?![가-힣])/u', '***', $v);
    }

    /**
     * 정산 검증 화면에서만 보는 주소 (12-24 사용자). 도로명·지번의 번호까지만 남기고 그 뒤의 동·호수·건물 이름은 저장하지 않음. 번호를 못 찾으면 앞 세 마디 (settle-import.js street 와 같음)
     * 문서와 권역에는 앞 세 마디인 address 를 그대로 씀
     */
    public static function street(string $v): string
    {
        $v = trim(preg_replace('/\s+/u', ' ', $v));
        $hit = preg_match('/^.*?(?:로|길|(?<=[가-힣])(?<!\s[가나다라마바사아자차])동|리|가|읍|면) ?(?:지하 ?|산 ?)?\d+(?:-\d+)?(?:번지)?(?=[ ,(]|$)/u', $v, $m);
        return self::mask($hit ? $m[0] : implode(' ', array_slice(explode(' ', $v), 0, 3)));
    }

    /** 저장할 양식 {name, config} */
    private static function format($in): ?array
    {
        if (!is_array($in) || !is_array($in['config'] ?? null)) {
            return null;
        }
        $name = Input::str($in, 'name', 100);
        $json = json_encode($in['config'], JSON_UNESCAPED_UNICODE);
        if (!$name || strlen($json) > 30000) {
            throw HttpException::validation(['format' => '양식 이름을 적어 주세요.']);
        }
        return ['name' => $name, 'config' => $json];
    }

    /** 이어 둔 것 저장. target 이 빈칸이면 지움 */
    public static function saveMap(string $kind, string $customer, string $section, string $src, string $target): void
    {
        if ($target === '') {
            Db::query('DELETE FROM settlement_maps WHERE kind = ? AND customer_name = ? AND section = ? AND src_hash = ?', [$kind, $customer, $section, self::hash($src)]);
            return;
        }
        Db::query('INSERT INTO settlement_maps (kind, customer_name, section, src_hash, src, target, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,NOW())
            ON DUPLICATE KEY UPDATE target = VALUES(target), updated_by = VALUES(updated_by), updated_at = NOW()', [$kind, $customer, $section, self::hash($src), $src, $target, Auth::id()]);
    }

    public static function maps(): array
    {
        $out = [];
        foreach (Db::all("SELECT kind, customer_name, section, src_hash, target FROM settlement_maps WHERE kind <> 'customer'") as $m) {
            $out["{$m['kind']}|{$m['customer_name']}|{$m['section']}|{$m['src_hash']}"] = $m['target'];
        }
        return $out;
    }

    public static function hash(string $src): string
    {
        return sha1(Calc::squash($src));
    }

    public static function rows(int $id): array
    {
        return Db::all('SELECT * FROM partner_settlement_rows WHERE settlement_id = ? ORDER BY sort, id', [$id]);
    }

    private static function rowOut(array $r, array $calc, bool $byType = false): array
    {
        $data = self::json($r['data']);
        if (isset($data['order_no'])) {
            $data['order_no'] = Calc::waybill($r['section'], (string)$data['order_no']);
        }
        if (isset($data['priv'])) { // 암호문은 화면으로 보내지 않음
            $data = ['sealed' => 1] + array_diff_key($data, ['priv' => 1]);
        }
        // 세변합과 운임타입 (12-24 사용자). 롯데는 크기로 타입을 정하고, 다른 택배사는 파일에 적힌 그대로. need = 타입이 있어야 단가를 찾는데 없음
        $type = null;
        if (Calc::base($r['section']) === 'parcel') {
            $size = trim((string)($data['size'] ?? ''));
            $cm = isset($data['cm']) ? (float)$data['cm'] : (is_numeric($size) && $size > 0 ? (float)$size : null);
            $type = Calc::parcelType($data['carrier'] ?? null, $size, $cm);
            $type = $type ? $type + ['need' => $type['type'] === null] : ['type' => $size === '' || is_numeric($size) ? null : $size, 'cm' => $cm, 'need' => $byType && ($size === '' || is_numeric($size))];
            if (isset($data['shop'])) { // 구글 시트는 품목으로 단가를 찾으므로 타입이 없어도 됨
                $type['need'] = false;
            }
        }
        return ['id' => (int)$r['id'], 'no' => (int)$r['sort'] + 1, 'order' => $calc['order'] ?? self::orderKey($r, $data), 'section' => $r['section'], 'customer' => $r['customer_name'], 'data' => (object)$data,
            'src' => Calc::source($r['section'], $data + ['by_type' => $byType]), 'delivery_src' => Calc::deliverySource($data),
            'ptype' => $type,
            'bill_row' => $r['bill_row_id'] === null ? null : (int)$r['bill_row_id'], 'dispatch' => $r['dispatch_id'] === null ? null : (int)$r['dispatch_id'], 'resolve' => $r['resolve_as'], 'note' => $r['note'], 'calc' => $calc];
    }

    private static function head(array $s): array
    {
        return ['id' => (int)$s['id'], 'original' => (int)($s['original_id'] ?? 0), 'version' => (int)$s['version'], 'sheet_supply' => $s['sheet_supply'] === null ? null : (float)$s['sheet_supply']]
            + array_intersect_key($s, array_flip(['ym', 'category', 'partner_name', 'customer_list', 'file_name', 'status', 'memo', 'created_at', 'confirmed_at', 'created_name', 'confirmed_name']));
    }

    /** 거래처 고객사 + 계약에 있는 고객사 */
    public static function customers(): array
    {
        return self::names(array_column(Db::all("SELECT DISTINCT customer_name AS n FROM contracts UNION SELECT DISTINCT COALESCE(NULLIF(short_name, ''), name) FROM partners WHERE is_customer = 1"), 'n'));
    }

    /** 같은 업체(띄어쓰기·대소문자·(주) 차이)는 하나만, 가나다순 */
    public static function names(array $list): array
    {
        $out = [];
        foreach ($list as $n) {
            $out[Calc::plain($n)] ??= $n;
        }
        $out = array_values($out);
        sort($out);
        return $out;
    }

    public static function touch(array $s): void
    {
        Db::update('partner_settlements', ['version' => (int)$s['version'] + 1], (int)$s['id']);
    }

    public static function draft(int $id): array
    {
        $s = self::find($id, true);
        if ($s['status'] === 'confirmed') {
            throw new HttpException(409, '확정한 정산본입니다. 확정을 해제한 뒤 고칠 수 있습니다.');
        }
        return $s;
    }

    public static function find(int $id, bool $lock = false): array
    {
        $s = Db::one('SELECT * FROM partner_settlements WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id]);
        if (!$s) {
            throw new HttpException(404, '정산본을 찾을 수 없습니다.');
        }
        if ($lock) { // 고치려고 여는 것
            Closing::assertOpen($s['ym'], ...array_map('strval', array_column(Db::all('SELECT DISTINCT customer_name FROM partner_settlement_rows WHERE settlement_id = ?', [$id]), 'customer_name')));
        }
        return $s;
    }

    public static function ym($v): string
    {
        if (!is_string($v) || !preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $v)) {
            throw HttpException::validation(['ym' => '정산월을 고르세요.']);
        }
        return $v;
    }

    public static function guard(): void
    {
        QuoteController::internal();
        Auth::require('contract.cost');
        try { // 업로드 뒤 setup.php(050) 전: 서버 오류 대신 안내
            Db::value('SELECT 1 FROM partner_settlements LIMIT 1');
            Db::value('SELECT 1 FROM settlement_storage_items WHERE center_name IS NULL LIMIT 1'); // 051, 053
            Db::value('SELECT category FROM partner_settlements LIMIT 1'); // 054
            Db::value('SELECT bill_row_id FROM partner_settlement_rows LIMIT 1'); // 055
            Db::value('SELECT dispatch_id FROM partner_settlement_rows LIMIT 1'); // 116
            Db::value('SELECT vat_in FROM partner_settlements LIMIT 1'); // 119
            Db::value('SELECT factor FROM settlement_storage_items LIMIT 1'); // 197
        } catch (\PDOException $e) {
            if (in_array($e->getCode(), ['42S02', '42S22'], true)) {
                throw new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.');
            }
            throw $e;
        }
    }

    private static function json(?string $s): array
    {
        return json_decode((string)$s, true) ?: [];
    }
}
