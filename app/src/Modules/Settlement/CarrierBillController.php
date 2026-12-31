<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Core\Response;
use App\Modules\Quote\QuoteController;

/**
 * 택배사·수송사 정산서 (12-22 사용자): 롯데택배·수송사가 보낸 정산서에는 여러 고객사가 섞여 있음.
 *  - 고객사 정산과 따로 올려 두고, 정산서의 고객사 이름을 ERP 고객사와 이어 고객사별로 나눔
 *  - 나중에 고객사 정산에서 운송장번호·주문번호·상차일로 찾아 맞춤 (rows 의 ym + customer 조회)
 *  - 고객사에 청구한 정산서(매출, side sell)도 올려 같은 운행끼리 매출·매입을 이음. 매출은 비용 합계에 넣지 않음
 *  - 수송사 정산서에 배차번호가 있으면 배차와 바로 맞춤 (고객사는 배차에서 가져오고 금액을 견줌). 없으면 이름으로만 이음
 *  - 엑셀은 브라우저가 읽어 줄만 1,000줄씩 나눠 보냄. 원본 파일·전화번호·상세 주소는 저장하지 않음
 *  - 정산 검증과 같게 settle.* 와 contract.cost 권한이 함께 있어야 함. 매출 정산서는 transport.amount.sale, 매입 정산서는 transport.amount.purchase
 *    권한이 있는 직원에게만 존재 자체를 보임 (배차에서 매출·매입을 숨기는 규칙과 같음). 조회·수정·삭제 모두 sides() 로 거름
 */
class CarrierBillController
{
    private const KINDS = ['parcel' => '택배', 'transport' => '수송'];
    private const PARTS = ['parcel' => '택배비', 'return' => '반품비', 'transport' => '운송비'];
    private const SIDES = ['buy' => '매입', 'sell' => '매출'];
    private const OWN = '당사 부담';
    /** 청구처가 당사인 것 (배차의 당사 귀책과 같음). bill_to·bill_raw 에 이 글자로 적고 is_own 도 함께 맞춤 */
    private const FAULT = '당사 귀책';
    private const TEXT = ['bill_raw' => 100, 'reason' => 100, 'order_no' => 100, 'dispatch_no' => 40, 'recipient' => 100, 'address' => 100, 'item' => 200, 'size' => 20, 'from_place' => 100, 'via_place' => 100, 'to_place' => 100, 'note' => 200, 'pay_term' => 30];
    private const CHUNK = 1000;
    private const MAX_ROWS = 100000;
    private const PAGE = 100;
    /** 부가세를 뺀 공급가. 줄마다 반올림하면 합계가 어긋나므로 합한 뒤 나눔 */
    private const SUPPLY = 'ROUND(SUM(IF(r.excluded IS NULL, r.amount / IF(b.vat_included = 1, 1.1, 1), 0)))';

    /** 택배 정산서 안의 반품 줄 (12-22 사용자: 택배비와 반품비로 나눔). 건수와 공급가 */
    private const RETURNS = "SUM(r.excluded IS NULL AND r.is_return = 1 AND b.kind = 'parcel') AS ret_cnt, ROUND(SUM(IF(r.excluded IS NULL AND r.is_return = 1 AND b.kind = 'parcel', r.amount / IF(b.vat_included = 1, 1.1, 1), 0))) AS ret";

    private const FROM = 'carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id LEFT JOIN dispatches d ON d.dispatch_no = r.dispatch_no
        LEFT JOIN carriers c1 ON c1.id = d.carrier_id LEFT JOIN carriers c2 ON c2.id = d.haul_carrier_id LEFT JOIN customers cu ON cu.id = d.customer_id';
    /** 배차에 적힌 금액 (추가비 포함). 매출은 고객사 운임(당사 귀책은 0), 매입은 수송협력사면 수송 운임, 1차 협력사면 매입 운임.
     *  운임 칸은 기본값이 0이라, 0원은 아직 안 적은 것(배차에 금액 없음)으로 봄 */
    private const DUE = "(CASE WHEN b.side = 'sell' THEN IF(d.billing_type = 'customer', NULLIF(d.sale_amount + d.extra_sale, 0), 0) WHEN c2.name = b.carrier_name THEN NULLIF(d.haul_amount + (SELECT COALESCE(SUM(e.haul_amount), 0) FROM dispatch_extras e WHERE e.dispatch_id = d.id), 0) WHEN c1.name = b.carrier_name THEN NULLIF(d.purchase_amount + d.extra_purchase, 0) END)";
    /** 이 업체가 같은 배차번호로 청구한 금액. 여러 줄·여러 정산서를 합해야 이중 청구가 드러남 */
    /** 배차번호가 없는 줄(택배)은 건너뜀: 그대로 두면 줄마다 정산서 전체를 훑어 2만 줄 택배 정산서 조회가 몇 분씩 걸림. 배차번호 색인을 쓰게 함 */
    private const BILLED = "(CASE WHEN r.dispatch_no IS NULL THEN NULL ELSE (SELECT SUM(x.amount / IF(y.vat_included = 1, 1.1, 1)) FROM carrier_bill_rows x FORCE INDEX (idx_cbr_dispatch) JOIN carrier_bills y ON y.id = x.bill_id WHERE x.dispatch_no = r.dispatch_no AND x.excluded IS NULL AND y.side = b.side AND y.carrier_name = b.carrier_name AND y.status = 'ready') END)";
    /** 배차 맞춤 결과. 화면의 DISPATCH 와 같은 이름 */
    private const CHECK = "(CASE WHEN r.dispatch_no IS NULL THEN NULL WHEN d.id IS NULL THEN 'missing' WHEN d.status = 'cancelled' THEN 'cancelled' WHEN b.side = 'sell' AND NOT (cu.name <=> b.carrier_name) THEN 'customer' WHEN b.side = 'buy' AND NOT (c1.name <=> b.carrier_name OR c2.name <=> b.carrier_name) THEN 'carrier'
        WHEN " . self::DUE . " IS NULL THEN 'blank' WHEN ABS(COALESCE(" . self::BILLED . ', 0) - ' . self::DUE . ") > 1 THEN 'diff' ELSE 'ok' END)";
    private const CHECK_TEXT = ['ok' => '맞음', 'missing' => '없는 배차번호', 'cancelled' => '취소된 배차', 'carrier' => '배차의 협력사와 다름', 'customer' => '배차의 고객사와 다름', 'blank' => '배차에 금액 없음', 'diff' => '금액 다름'];

    /** 정산월의 정산서 목록 + 고객사별 합계 */
    public function index(Request $req): array
    {
        self::guard();
        $ym = self::ym($req->query('ym', date('Y-m')));
        $bills = Db::all('SELECT b.*, u.name AS created_name, ' . self::SUPPLY . ' AS supply, ' . self::RETURNS . ", SUM(r.excluded IS NULL) AS cnt, SUM(r.excluded IS NOT NULL) AS excluded_cnt,
                SUM(r.excluded IS NULL AND r.customer_name IS NULL AND r.is_own = 0) AS unlinked, COUNT(DISTINCT IF(r.excluded IS NULL AND r.is_own = 0, r.customer_name, NULL)) AS customer_cnt
            FROM carrier_bills b LEFT JOIN carrier_bill_rows r ON r.bill_id = b.id LEFT JOIN users u ON u.id = b.created_by
            WHERE b.ym = ? AND b.status = 'ready' AND " . self::seen('b.side') . " GROUP BY b.id, u.name ORDER BY b.side DESC, b.kind, b.carrier_name, b.id", [$ym]);
        $split = Db::all('SELECT IF(r.is_own = 1, NULL, r.customer_name) AS customer_name, r.is_own, b.carrier_name, b.kind, b.side, COUNT(*) AS cnt, ' . self::SUPPLY . ' AS supply, ' . self::RETURNS . "
            FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id WHERE b.ym = ? AND b.status = 'ready' AND " . self::seen('b.side') . " AND r.excluded IS NULL
            GROUP BY 1, r.is_own, b.carrier_name, b.kind, b.side", [$ym]);
        return [
            'ym' => $ym,
            'sides' => self::sides(),
            'items' => array_map([self::class, 'head'], $bills),
            'split' => array_map(fn($s) => ['customer' => $s['customer_name'], 'own' => (int)$s['is_own'], 'carrier' => $s['carrier_name'], 'kind' => $s['kind'], 'side' => $s['side'], 'cnt' => (int)$s['cnt'], 'supply' => (float)$s['supply'], 'ret_cnt' => (int)$s['ret_cnt'], 'ret' => (float)$s['ret']], $split),
            'months' => array_column(Db::all("SELECT DISTINCT ym FROM carrier_bills WHERE status = 'ready' AND " . self::seen('side') . ' ORDER BY ym DESC LIMIT 60'), 'ym'),
        ];
    }

    /** 올리기 화면: 택배사·수송사 이름, 업체마다 지난번에 쓴 열 지정 */
    public function setup(Request $req): array
    {
        self::guard();
        return [
            'sides' => self::sides(),
            'carriers' => SettlementController::names(array_column(Db::all("SELECT DISTINCT COALESCE(NULLIF(short_name, ''), name) AS n FROM partners WHERE status = 'active' AND " . \App\Modules\Transport\PartnerController::WORKS . " UNION SELECT DISTINCT carrier_name FROM carrier_bills WHERE status = 'ready' AND side = 'buy'"), 'n')),
            'customers' => SettlementController::customers(),
            'formats' => array_map(fn($name) => (object)array_map(fn($c) => json_decode($c, true), array_column(Db::all('SELECT partner_name, config FROM settlement_formats WHERE name = ?', [$name]), 'config', 'partner_name')), self::FORMATS),
        ];
    }

    private const FORMATS = ['buy' => '택배·수송 정산서', 'sell' => '택배·수송 정산서 (매출)']; // settlement_formats 에 업체마다 하나

    /** 1단계: 정산서 만들기. 줄은 rows 로 나눠 받고 finish 로 마침 */
    public function store(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $ym = self::ym($in['ym'] ?? '');
        $side = (string)($in['side'] ?? 'buy');
        if (!isset(self::SIDES[$side])) {
            throw HttpException::validation(['side' => '협력사 정산서인지 고객사 정산서인지 고르세요.']);
        }
        self::requireSide($side);
        $carrier = Input::str($in, 'carrier_name', 100);
        if (!$carrier) {
            throw HttpException::validation(['carrier_name' => $side === 'sell' ? '정산서를 받는 고객사를 적어 주세요.' : '정산서를 보낸 택배사나 수송사를 적어 주세요.']);
        }
        $carrier = \App\Modules\Core\Names::partner($carrier, 'carrier_name', $side === 'sell' ? '정산서를 받는 고객사' : '정산서를 보낸 업체', null, $side === 'sell' ? SettlementController::customers() : ExtraController::partners());
        $kind = (string)($in['kind'] ?? '');
        if (!isset(self::KINDS[$kind])) {
            throw HttpException::validation(['kind' => '택배인지 수송인지 고르세요.']);
        }
        $file = Input::str($in, 'file_name', 200);
        if (empty($in['force']) && Db::value("SELECT id FROM carrier_bills WHERE ym = ? AND carrier_name = ? AND file_name <=> ? AND status = 'ready'", [$ym, $carrier, $file])) {
            throw new HttpException(409, '같은 달, 같은 업체로 이름이 같은 파일이 이미 올라와 있습니다.');
        }
        // 올리다 끊긴 것 정리
        Db::query("DELETE FROM carrier_bills WHERE status = 'loading' AND created_at < NOW() - INTERVAL 1 DAY");
        $config = is_array($in['format'] ?? null) ? json_encode($in['format'], JSON_UNESCAPED_UNICODE) : null;
        if ($config !== null && strlen($config) < 30000) {
            Db::query('INSERT INTO settlement_formats (partner_name, name, config, updated_by, updated_at) VALUES (?,?,?,?,NOW())
                ON DUPLICATE KEY UPDATE config = VALUES(config), updated_by = VALUES(updated_by), updated_at = NOW()', [$carrier, self::FORMATS[$side], $config, Auth::id()]);
        }
        return ['id' => Db::insert('carrier_bills', ['ym' => $ym, 'carrier_name' => $carrier, 'kind' => $kind, 'side' => $side, 'file_name' => $file, 'vat_included' => Input::bool($in, 'vat_included'), 'created_by' => Auth::id()])];
    }

    /** 2단계: 줄 추가 {start, rows} */
    public function addRows(Request $req): array
    {
        self::guard();
        $b = self::loading($req->id());
        $list = $req->get('rows');
        $start = max(0, (int)$req->get('start'));
        if (!is_array($list) || !$list || count($list) > self::CHUNK || $start + count($list) > self::MAX_ROWS) {
            throw HttpException::validation(['rows' => '한 번에 보낼 수 있는 줄 수를 넘었거나 줄이 없습니다. 다시 올려 주세요.']);
        }
        $cols = array_merge(['bill_id', 'sort', 'is_return', 'raw_name', 'work_date', 'ref_no', 'qty', 'amount', 'extra', 'size_cm'], array_keys(self::TEXT));
        $rows = [];
        foreach (array_values($list) as $i => $r) {
            $rows[] = array_merge([(int)$b['id'], $start + $i], self::clean(is_array($r) ? $r : [], $start + $i + 1));
        }
        Db::transaction(function () use ($rows, $cols) {
            foreach (array_chunk($rows, 200) as $part) {
                Db::query('INSERT INTO carrier_bill_rows (' . implode(',', $cols) . ') VALUES ' . implode(',', array_fill(0, count($part), '(' . implode(',', array_fill(0, count($cols), '?')) . ')')), array_merge(...$part));
            }
        });
        return ['ok' => true];
    }

    /** 3단계: 받은 줄 수 확인 → 중복 빼기 → 고객사 잇기 {count} */
    public function finish(Request $req): array
    {
        self::guard();
        return Db::transaction(function () use ($req) {
            $b = self::loading($req->id(), true);
            $n = (int)Db::value('SELECT COUNT(*) FROM carrier_bill_rows WHERE bill_id = ?', [$b['id']]);
            if (!$n || $n !== (int)$req->get('count')) {
                throw new HttpException(409, '올리는 중에 빠진 줄이 있습니다. 파일을 다시 올려 주세요.');
            }
            $dup = self::excludeDuplicates($b);
            if ($dup === $n) { // 이름만 다른 복사본. 화면이 올리던 것을 지움
                throw new HttpException(409, "{$n}줄이 모두 이미 올라와 있는 내용이라 올리지 않았습니다. 이름만 다른 같은 파일인지 확인해 주세요.");
            }
            self::link($b);
            if ($b['side'] === 'buy') {
                self::linkDispatches('r.bill_id', [$b['id']]);
            }
            self::payers((int)$b['id']);
            Db::update('carrier_bills', ['status' => 'ready'], (int)$b['id']);
            Audit::log('settlement', 'carrier_bill', (int)$b['id'], 'create', ['ym' => $b['ym'], 'side' => $b['side'], 'carrier' => $b['carrier_name'], 'file' => $b['file_name'], 'rows' => $n, 'duplicates' => $dup]);
            return ['id' => (int)$b['id'], 'duplicates' => $dup];
        });
    }

    /** 정산서 한 건: 합계 + 정산서에 적힌 고객사 이름별 묶음 */
    public function show(Request $req): array
    {
        self::guard();
        $id = $req->id();
        $b = Db::one('SELECT b.*, u.name AS created_name, ' . self::SUPPLY . ' AS supply, ' . self::RETURNS . ", SUM(r.excluded IS NULL) AS cnt, SUM(r.excluded IS NOT NULL) AS excluded_cnt,
                SUM(r.excluded IS NULL AND r.customer_name IS NULL AND r.is_own = 0) AS unlinked, COUNT(DISTINCT IF(r.excluded IS NULL AND r.is_own = 0, r.customer_name, NULL)) AS customer_cnt,
                ROUND(SUM(IF(r.excluded IS NULL, r.amount, 0))) AS total
            FROM carrier_bills b LEFT JOIN carrier_bill_rows r ON r.bill_id = b.id LEFT JOIN users u ON u.id = b.created_by WHERE b.id = ? AND b.status = 'ready' AND " . self::seen('b.side') . " GROUP BY b.id, u.name", [$id]);
        if (!$b) {
            throw new HttpException(404, '정산서를 찾을 수 없습니다.');
        }
        // 이름별로 이은 고객사가 하나로 정해지면 그 값, 줄마다 따로 정한 것은 manual 로 셈
        $groups = Db::all('SELECT r.raw_name, COUNT(*) AS cnt, SUM(r.is_manual > 0) AS manual, ' . self::SUPPLY . ' AS supply, ' . self::RETURNS . ',
                MAX(IF(r.is_manual = 0, r.customer_name, NULL)) AS customer, MAX(IF(r.is_manual = 0 AND COALESCE(r.bill_to, r.bill_raw) IS NULL, r.is_own, 0)) AS own
            FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id WHERE r.bill_id = ? AND r.excluded IS NULL GROUP BY r.raw_name ORDER BY supply DESC, r.raw_name', [$id]);
        $check = array_column(Db::all('SELECT ' . self::CHECK . ' AS state, COUNT(*) AS cnt FROM ' . self::FROM . ' WHERE r.bill_id = ? AND r.excluded IS NULL AND r.dispatch_no IS NOT NULL GROUP BY state', [$id]), 'cnt', 'state');
        return self::head($b) + [
            'dispatch' => ['cnt' => array_sum($check), 'issues' => array_sum($check) - (int)($check['ok'] ?? 0)],
            'total' => (float)$b['total'],
            'groups' => array_map(fn($g) => ['raw' => $g['raw_name'], 'cnt' => (int)$g['cnt'], 'ret_cnt' => (int)$g['ret_cnt'], 'ret' => (float)$g['ret'], 'manual' => (int)$g['manual'], 'supply' => (float)$g['supply'], 'customer' => $g['customer'], 'own' => (int)$g['own']], $groups),
            'customer_names' => SettlementController::customers(),
            'payer_names' => $b['kind'] === 'transport' ? self::partners() : [],
            // 약칭 → 상호명 (글자로 찾을 때)
            'full_names' => (object)array_column(Db::all("SELECT COALESCE(NULLIF(short_name, ''), name) AS n, name FROM partners WHERE is_customer = 1 OR " . (int)($b['kind'] === 'transport')), 'name', 'n'),
        ];
    }

    /** 줄 조회: bill(정산서 한 건) 또는 ym(그 달 전체). customer·state(own|none|excluded|dispatch)·part(parcel 택배비|return 반품비)·carrier·q 로 거름 */
    public function rows(Request $req): array
    {
        self::guard();
        [$where, $p] = self::filter($req);
        $page = max(1, (int)$req->query('page', 1));
        $sum = Db::one('SELECT COUNT(*) AS cnt, ' . str_replace('IF(r.excluded IS NULL, r.amount / IF(b.vat_included = 1, 1.1, 1), 0)', 'r.amount / IF(b.vat_included = 1, 1.1, 1)', self::SUPPLY) . ' AS supply FROM ' . self::FROM . " WHERE $where", $p);
        $rows = Db::all(self::select() . " WHERE $where " . self::ORDER . ' LIMIT ' . self::PAGE . ' OFFSET ' . (($page - 1) * self::PAGE), $p);
        return ['total' => (int)$sum['cnt'], 'supply' => (float)$sum['supply'], 'page' => $page, 'size' => self::PAGE, 'rows' => self::withPrices(array_map([self::class, 'rowOut'], $rows))];
    }

    /**
     * 한 고객사의 그 달 매출 줄과 매입 줄을 같은 운행끼리 이음 {ym, customer}
     * 배차번호 → 운송장번호 → 날짜·구간·톤수 순서로 하나씩 짝지음. 저장하지 않고 볼 때마다 다시 계산
     */
    public function pairs(Request $req): array
    {
        self::guard();
        self::requireSide('sell'); // 손익은 매출과 매입을 모두 볼 수 있어야 함
        self::requireSide('buy');
        $list = ['sell' => [], 'buy' => []];
        foreach (Db::all("SELECT r.id, r.work_date, r.dispatch_no, r.ref_no, r.from_place, r.via_place, r.to_place, r.size, r.amount / IF(b.vat_included = 1, 1.1, 1) AS supply, b.side, b.kind, b.carrier_name
            FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id WHERE b.ym = ? AND r.customer_name = ? AND r.is_own = 0 AND b.status = 'ready' AND r.excluded IS NULL ORDER BY r.work_date, r.id", [self::ym($req->query('ym', '')), (string)$req->query('customer', '')]) as $r) {
            $list[$r['side']][(int)$r['id']] = $r;
        }
        // 고객사 정산서가 수송뿐이면 택배 매입은 짝이 없는 것이 당연하므로 뺌
        $sold = array_flip(array_column($list['sell'], 'kind'));
        $list['buy'] = array_filter($list['buy'], fn($r) => isset($sold[$r['kind']]));
        $sum = fn($rows) => ['cnt' => count($rows), 'supply' => round(array_sum(array_column($rows, 'supply')))];
        [$pairs, $list['sell'], $list['buy']] = self::match($list['sell'], $list['buy']);
        $all = array_merge($pairs, array_map(fn($r) => [$r, null], array_values($list['sell'])), array_map(fn($r) => [null, $r], array_values($list['buy'])));
        // 짝이 없는 것을 먼저 봐야 하므로 위로
        usort($all, fn($a, $b) => [$a[0] && $a[1], ($a[0] ?? $a[1])['work_date']] <=> [$b[0] && $b[1], ($b[0] ?? $b[1])['work_date']]);
        $row = fn($r) => $r ? ['carrier' => $r['carrier_name'], 'supply' => round((float)$r['supply'])] : null;
        return [
            'paired' => ['cnt' => count($pairs), 'sell' => round(array_sum(array_map(fn($p) => $p[0]['supply'], $pairs))), 'buy' => round(array_sum(array_map(fn($p) => $p[1]['supply'], $pairs)))],
            'only_sell' => $sum($list['sell']), 'only_buy' => $sum($list['buy']), 'total' => count($all),
            'rows' => array_map(function ($p) use ($row) {
                $r = $p[0] ?? $p[1];
                return ['date' => $r['work_date'], 'dispatch_no' => $r['dispatch_no'] ?? ($p[1]['dispatch_no'] ?? null), 'ref_no' => $r['ref_no'], 'from' => $r['from_place'], 'via' => $r['via_place'], 'to' => $r['to_place'], 'size' => $r['size'], 'sell' => $row($p[0]), 'buy' => $row($p[1])];
            }, array_slice($all, 0, 500)),
        ];
    }

    /**
     * 매출 줄과 매입 줄을 같은 운행끼리 하나씩 짝지음: 배차번호 → 운송장번호 → 날짜·구간·톤수. BillSource 도 함께 씀
     * @param array<int,array> $sell 줄 번호 => 줄 @return array{0:array<array{0:array,1:array}>,1:array<int,array>,2:array<int,array>} [짝, 매출에만, 매입에만]
     */
    public static function match(array $sell, array $buy): array
    {
        // "용인(백암센터)"와 "용인 백암"처럼 적는 방식만 다른 곳은 같은 곳으로 봄
        $place = fn($v) => preg_replace('/센터|[^\p{L}\p{N}]/u', '', Calc::squash((string)$v));
        $keys = [
            fn($r) => $r['dispatch_no'],
            fn($r) => $r['ref_no'],
            fn($r) => $r['work_date'] && $r['from_place'] && $r['to_place'] ? implode('|', [$r['work_date'], $place($r['from_place']), $place($r['to_place']), $place($r['size'])]) : null,
        ];
        $pairs = [];
        foreach ($keys as $key) {
            $open = [];
            foreach ($buy as $id => $r) {
                if (($k = $key($r)) !== null) {
                    $open[$k][] = $id;
                }
            }
            foreach ($sell as $id => $r) {
                if (($k = $key($r)) !== null && !empty($open[$k])) {
                    $to = array_shift($open[$k]);
                    $pairs[] = [$r, $buy[$to]];
                    unset($sell[$id], $buy[$to]);
                }
            }
        }
        return [$pairs, $sell, $buy];
    }

    /** rows 와 같은 조건으로 전부 내려받기 */
    public function export(Request $req): void
    {
        self::guard();
        [$where, $p] = self::filter($req);
        $rows = self::withPrices(array_map([self::class, 'rowOut'], Db::all(self::select() . " WHERE $where " . self::ORDER . ' LIMIT ' . self::MAX_ROWS, $p)));
        // 단가는 쓰는 단계만, 볼 수 있는 쪽만 (없는 단계는 열을 만들지 않음)
        $stages = array_unique(array_merge([], ...array_map(fn($r) => array_keys((array)($r['prices'] ?? [])), $rows)));
        sort($stages);
        $price = function (array $r) use ($stages): array {
            $out = [];
            foreach ($stages as $k) {
                $x = ((array)($r['prices'] ?? []))[$k] ?? null;
                array_push($out, ...($k ? [self::safe($x['name'] ?? null)] : []), ...[$x ? ($x['price'] === 'real' ? '실비' : $x['price'] ?? '단가 없음') : '', $x && $x['from'] ? TripPrice::FROM[$x['from']] : '']);
            }
            return $out;
        };
        $heads = array_merge([], ...array_map(fn($k) => $k ? ["{$k}차 협력사", "{$k}차 단가", "{$k}차 단가 기준"] : ['고객사 단가', '고객사 단가 기준'], $stages));
        // 긴 번호는 엑셀이 숫자로 바꾸지 않게 ="…" 로, 수식으로 읽힐 글자는 앞에 ' 를 붙임
        $no = fn($v) => $v === null ? '' : (ctype_alnum($v) ? '="' . $v . '"' : self::safe($v));
        $out = array_map(fn($r) => array_merge([$r['ym'], self::SIDES[$r['side']], self::safe($r['carrier']), self::PARTS[$r['kind'] === 'parcel' && $r['is_return'] ? 'return' : $r['kind']], $r['customer'] !== null ? self::safe($r['customer']) : ($r['own'] ? self::OWN : '미지정'), self::safe($r['raw']), $r['kind'] === 'transport' ? ($r['payer']['own'] ? self::FAULT : self::safe($r['payer']['name'])) : '', $r['is_return'] ? '반품' : '',
            $r['date'], $no($r['ref_no']), $no($r['order_no']), self::safe($r['dispatch_no']), $r['dispatch'] ? self::CHECK_TEXT[$r['dispatch']['state']] : '', self::safe($r['recipient']), self::safe($r['address']), self::safe($r['item']), self::safe($r['from']), self::safe($r['via']), self::safe($r['to']), $r['cm'], $r['ptype'] ? ($r['ptype']['type'] === null ? '타입 확인' : self::safe($r['ptype']['type'])) : ($r['kind'] === 'parcel' && is_numeric($r['size']) ? '' : self::safe($r['size'])), $r['qty'], round($r['supply'] - (float)$r['extra'], 2), $r['extra'], $r['supply'], self::safe($r['reason']), self::safe($r['note'])], $price($r), [self::safe($r['excluded'])]), $rows);
        Response::csv('택배수송정산서_' . date('Ymd') . '.csv', array_merge(['정산월', '매출·매입', '업체', '구분', '고객사', '정산서의 고객사 이름', '청구처', '반품', '일자', '운송장번호', '주문번호', '배차번호', '배차 맞춤', '받는 분', '주소', '품목', '상차지', '경유지', '하차지', '세변합(cm)', '운임타입·톤수', '수량', '운송비', '추가비', '청구합계', '사유', '비고'], $heads, ['뺀 이유']), $out);
    }

    /** 정산서의 고객사 이름을 ERP 고객사와 이음. 같은 업체의 다음 달 정산서에도 그대로 씀 {raw, customer, own} */
    public function map(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $b = self::find($req->id());
        $raw = mb_substr(trim((string)($in['raw'] ?? '')), 0, 100);
        [$name, $own] = self::target($in);
        Db::transaction(function () use ($b, $raw, $name, $own) {
            if ($raw !== '') { // 이름이 없는 줄은 이 정산서에만 적용
                $key = ['bill', $b['carrier_name'], '', self::hash($raw)];
                if ($name === null && !$own) {
                    Db::query('DELETE FROM settlement_maps WHERE kind = ? AND customer_name = ? AND section = ? AND src_hash = ?', $key);
                } else {
                    Db::query('INSERT INTO settlement_maps (kind, customer_name, section, src_hash, src, target, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,NOW())
                        ON DUPLICATE KEY UPDATE target = VALUES(target), updated_by = VALUES(updated_by), updated_at = NOW()', array_merge($key, [$raw, $own ? self::OWN : $name, Auth::id()]));
                }
            }
            Db::query('UPDATE carrier_bill_rows SET customer_name = ?, is_own = ' . self::OWNED . ' WHERE bill_id = ? AND raw_name = ? AND is_manual = 0', [$name, $own, $b['id'], $raw]);
            Audit::log('settlement', 'carrier_bill', (int)$b['id'], 'map', ['raw' => $raw, 'customer' => $own ? self::OWN : $name]);
        });
        return ['ok' => true];
    }

    /** 고른 줄만 고치기 {ids, action: customer|payer|exclude|include|return|parcel, customer?, own?}. payer = 청구처 {payer: 거래처 이름, own: 당사 귀책, 둘 다 없으면 처음으로}. return·parcel = 반품비·택배비로 바꾸기 (정산서에 반품 표시가 없는 업체) */
    public function updateRows(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $b = self::find($req->id());
        $ids = array_values(array_unique(array_filter(array_map('intval', is_array($in['ids'] ?? null) ? $in['ids'] : []))));
        $every = (int)($in['every'] ?? 0); // 찾은 줄 모두 (화면에 보인 줄 수)
        if ($every > 0) {
            if (!in_array($in['action'] ?? '', ['return', 'parcel'], true) || (int)$req->query('bill', 0) !== (int)$b['id']) {
                throw HttpException::validation(['action' => '할 일을 고르세요.']);
            }
            [$where, $q] = self::filter($req);
            $ids = array_map('intval', array_column(Db::all('SELECT r.id FROM ' . self::FROM . " WHERE $where", $q), 'id'));
            if (count($ids) !== $every) {
                throw new HttpException(409, '그 사이 찾은 줄이 바뀌었습니다. 다시 찾아 주세요.');
            }
        } elseif (!$ids || count($ids) > self::CHUNK) {
            throw HttpException::validation(['ids' => '고칠 줄을 고르세요.']);
        }
        $action = (string)($in['action'] ?? '');
        if ($action === 'customer') {
            [$name, $own] = self::target($in);
            // 청구처를 정한 줄에서 당사 부담을 고르면 청구처도 당사로 (두 칸이 서로 다른 말을 하지 않게)
            [$set, $p] = $own ? ['customer_name = NULL, bill_to = IF(COALESCE(bill_to, bill_raw) IS NULL, NULL, ?), is_own = 1, is_manual = 1', [self::FAULT]]
                : ['customer_name = ?, is_own = ' . self::OWNED . ', is_manual = 1', [$name, 0]];
        } elseif ($action === 'payer' && $b['kind'] === 'transport') {
            $name = Input::str($in, 'payer', 100);
            if (!empty($in['own'])) {
                [$set, $p] = ['bill_to = ?, is_own = 1', [self::FAULT]];
            } elseif ($name === null) { // 파일의 청구처 → 이은 배차 → 고객사로 되돌림
                [$set, $p] = ["bill_to = NULL, is_own = IF(bill_raw IS NOT NULL, bill_raw = ?, EXISTS (SELECT 1 FROM dispatches d WHERE d.dispatch_no = carrier_bill_rows.dispatch_no AND d.status <> 'cancelled' AND d.billing_type = 'company_fault'))", [self::FAULT]];
            } elseif (in_array($name, self::partners(), true)) {
                [$set, $p] = ['bill_to = ?, is_own = 0', [$name]];
            } else {
                throw HttpException::validation(['payer' => '거래처 관리에 등록한 청구처를 고르세요.']);
            }
        } elseif ($action === 'exclude' || $action === 'include') {
            [$set, $p] = ['excluded = ?', [$action === 'exclude' ? '직접 뺌' : null]];
        } elseif (($action === 'return' || $action === 'parcel') && $b['kind'] === 'parcel') {
            [$set, $p] = ['is_return = ?', [(int)($action === 'return')]];
        } else {
            throw HttpException::validation(['action' => '할 일을 고르세요.']);
        }
        Db::transaction(function () use ($b, $ids, $set, $p, $action, $in, $every) {
            Db::query("UPDATE carrier_bill_rows SET $set WHERE bill_id = ? AND id IN (" . implode(',', $ids) . ')', array_merge($p, [$b['id']]));
            Audit::log('settlement', 'carrier_bill', (int)$b['id'], 'rows', ['action' => $action, 'customer' => $in['customer'] ?? $in['payer'] ?? null, 'own' => !empty($in['own'])] + ($every ? ['count' => $every, 'find' => (string)$req->query('q', '')] : ['ids' => $ids]));
        });
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        self::guard();
        Db::transaction(function () use ($req) {
            $b = Db::one('SELECT * FROM carrier_bills WHERE id = ? FOR UPDATE', [$req->id()]);
            if (!$b || !in_array($b['side'], self::sides(), true)) {
                throw new HttpException(404, '정산서를 찾을 수 없습니다.');
            }
            $n = (int)Db::value('SELECT COUNT(*) FROM carrier_bill_rows WHERE bill_id = ?', [$b['id']]);
            Db::query('DELETE FROM carrier_bills WHERE id = ?', [$b['id']]);
            if ($b['status'] === 'ready') {
                Audit::log('settlement', 'carrier_bill', (int)$b['id'], 'delete', ['ym' => $b['ym'], 'carrier' => $b['carrier_name'], 'file' => $b['file_name'], 'rows' => $n]);
            }
        });
        return ['ok' => true];
    }

    /** 같은 업체에서 운송장번호가 이미 있으면 뺌. 파일 안에서는 고객사 이름이 있는 줄을 남김 */
    private static function excludeDuplicates(array $b): int
    {
        $out = [];
        foreach (Db::all("SELECT r.id, MIN(o.ym) AS ym FROM carrier_bill_rows r JOIN carrier_bill_rows x ON x.ref_no = r.ref_no AND x.excluded IS NULL
            JOIN carrier_bills o ON o.id = x.bill_id AND o.id <> r.bill_id AND o.carrier_name = ? AND o.side = ? AND o.status = 'ready' WHERE r.bill_id = ? GROUP BY r.id", [$b['carrier_name'], $b['side'], $b['id']]) as $r) {
            $out[str_replace('-', '년 ', $r['ym']) . '월 정산서에 있는 운송장'][] = (int)$r['id'];
        }
        $seen = [];
        $taken = array_flip(array_merge([], ...array_values($out)));
        foreach (Db::all("SELECT id, ref_no FROM carrier_bill_rows WHERE bill_id = ? AND ref_no IS NOT NULL ORDER BY raw_name = '', sort", [$b['id']]) as $r) {
            if (isset($taken[(int)$r['id']])) {
                continue;
            }
            if (isset($seen[$r['ref_no']])) {
                $out['이 파일에 두 번 있는 운송장'][] = (int)$r['id'];
            }
            $seen[$r['ref_no']] = true;
        }
        if ($b['kind'] === 'transport') {
            $out += self::sameTrips($b);
        }
        $n = 0;
        foreach ($out as $why => $ids) {
            $n += count($ids);
            foreach (array_chunk($ids, 1000) as $part) {
                Db::query('UPDATE carrier_bill_rows SET excluded = ? WHERE id IN (' . implode(',', $part) . ')', [$why]);
            }
        }
        return $n;
    }

    /**
     * 수송은 운송장번호가 없어 파일 이름만 바꾼 복사본을 막으려면 운행 내용으로 비교.
     * 같은 날 같은 구간을 두 번 뛴 줄이 한 파일에 있을 수 있어, 파일 안에서는 빼지 않고 다른 정산서에 있는 수만큼만 뺌
     */
    private static function sameTrips(array $b): array
    {
        $key = fn($r) => implode('|', array_map(fn($k) => Calc::squash((string)$r[$k]), ['work_date', 'raw_name', 'from_place', 'via_place', 'to_place', 'size', 'amount']));
        $old = [];
        foreach (Db::all("SELECT r.*, b.ym FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id WHERE b.carrier_name = ? AND b.side = ? AND b.kind = 'transport' AND b.status = 'ready' AND b.id <> ? AND r.excluded IS NULL
            AND r.work_date IN (SELECT x.work_date FROM carrier_bill_rows x WHERE x.bill_id = ?)", [$b['carrier_name'], $b['side'], $b['id'], $b['id']]) as $r) {
            $old[$key($r)][] = $r;
        }
        $out = [];
        foreach ($old ? Db::all('SELECT * FROM carrier_bill_rows WHERE bill_id = ? AND work_date IS NOT NULL ORDER BY sort', [$b['id']]) : [] as $r) {
            foreach ($old[$key($r)] ?? [] as $i => $o) {
                if ($r['dispatch_no'] !== null && $o['dispatch_no'] !== null && $r['dispatch_no'] !== $o['dispatch_no']) {
                    continue; // 배차번호가 다르면 다른 운행
                }
                $out[str_replace('-', '년 ', $o['ym']) . '월 정산서에 있는 같은 운행'][] = (int)$r['id'];
                unset($old[$key($r)][$i]);
                break;
            }
        }
        return $out;
    }

    /** 배차번호가 맞는 줄은 정산서의 이름 대신 배차의 고객사를 씀. 당사 귀책 배차는 당사 부담 */
    public static function linkDispatches(string $col, array $ids): void
    {
        if (!$ids) {
            return;
        }
        $known = [];
        foreach (SettlementController::customers() as $n) {
            $known[Calc::plain($n)] ??= $n;
        }
        foreach (Db::all("SELECT r.id, d.billing_type, c.name FROM carrier_bill_rows r JOIN carrier_bills b ON b.id = r.bill_id JOIN dispatches d ON d.dispatch_no = r.dispatch_no JOIN customers c ON c.id = d.customer_id WHERE $col IN (" . implode(',', array_map('intval', $ids)) . ") AND d.status <> 'cancelled'") as $r) {
            $own = $r['billing_type'] === 'company_fault';
            $name = $known[Calc::plain($r['name'])] ?? null;
            if ($own || $name !== null) {
                // 청구처를 따로 정한 줄은 그대로 두고, 화면에서 배차와 다르다고 알려 줌
                Db::query('UPDATE carrier_bill_rows SET customer_name = IF(COALESCE(bill_to, bill_raw) IS NULL, ?, COALESCE(?, customer_name)), is_own = ' . self::OWNED . ', is_manual = 2 WHERE id = ?', [$own ? null : $name, $name, (int)$own, $r['id']]);
            }
        }
    }

    /** 고객사 이름: 이 업체 정산서에서 전에 이어 둔 것 → 이름이 같은 ERP 고객사 → 빈칸(미지정) */
    private static function link(array $b): void
    {
        $known = [];
        foreach (SettlementController::customers() as $n) {
            $known[Calc::plain($n)] ??= $n;
        }
        if ($b['side'] === 'sell' && ($name = $known[Calc::plain($b['carrier_name'])] ?? null) !== null) { // 고객사 정산서는 한 고객사 것
            Db::query('UPDATE carrier_bill_rows SET customer_name = ? WHERE bill_id = ?', [$name, $b['id']]);
            return;
        }
        $saved = array_column(Db::all("SELECT src_hash, target FROM settlement_maps WHERE kind = 'bill' AND customer_name = ?", [$b['carrier_name']]), 'target', 'src_hash');
        foreach (Db::all("SELECT DISTINCT raw_name FROM carrier_bill_rows WHERE bill_id = ? AND raw_name <> ''", [$b['id']]) as $r) {
            $to = $saved[self::hash($r['raw_name'])] ?? $r['raw_name'];
            $own = $to === self::OWN;
            $name = $own ? null : ($known[Calc::plain($to)] ?? null);
            if ($own || $name !== null) {
                Db::query('UPDATE carrier_bill_rows SET customer_name = ?, is_own = ? WHERE bill_id = ? AND raw_name = ?', [$name, (int)$own, $b['id'], $r['raw_name']]);
            }
        }
    }

    /** 고객사를 바꿀 때의 is_own: 청구처를 정한 줄은 청구처를 따르고, 아니면 받은 값 (? 하나) */
    private const OWNED = "IF(COALESCE(bill_to, bill_raw) IS NULL, ?, COALESCE(bill_to, bill_raw) = '" . self::FAULT . "')";

    /** 파일에 적힌 청구처를 등록된 이름으로 맞춤. 당사라고 적혀 있으면 당사 귀책 */
    private static function payers(int $bill): void
    {
        $known = [];
        foreach (self::partners() as $n) {
            $known[Calc::plain($n)] ??= $n;
        }
        foreach (Db::all('SELECT DISTINCT bill_raw FROM carrier_bill_rows WHERE bill_id = ? AND bill_raw IS NOT NULL', [$bill]) as $r) {
            $own = in_array(Calc::squash($r['bill_raw']), ['당사', '당사귀책', '당사부담'], true);
            Db::query('UPDATE carrier_bill_rows SET is_own = ?, bill_raw = ? WHERE bill_id = ? AND bill_raw = ?', [(int)$own, $own ? self::FAULT : ($known[Calc::plain($r['bill_raw'])] ?? $r['bill_raw']), $bill, $r['bill_raw']]);
        }
    }

    /** 청구처로 고를 수 있는 이름: 배차의 청구처처럼 모든 거래처 (고객사·운영사·협력사) */
    private static function partners(): array
    {
        return SettlementController::names(array_merge(SettlementController::customers(), array_column(Db::all("SELECT DISTINCT COALESCE(NULLIF(short_name, ''), name) AS n FROM partners WHERE status = 'active'"), 'n')));
    }

    /** 화면에서 고른 고객사 {customer, own} → [이름|null, 당사 부담 0|1] */
    private static function target(array $in): array
    {
        if (!empty($in['own'])) {
            return [null, 1];
        }
        $name = Input::str($in, 'customer', 100);
        if ($name !== null && !in_array($name, SettlementController::customers(), true)) {
            throw HttpException::validation(['customer' => '거래처 관리에 등록한 고객사를 고르세요.']);
        }
        return [$name, 0];
    }

    /** @return array{string, array} */
    private static function filter(Request $req): array
    {
        $w = ["b.status = 'ready'", self::seen('b.side')];
        $p = [];
        if ($bill = (int)$req->query('bill', 0)) {
            $w[] = 'r.bill_id = ?';
            $p[] = $bill;
        } else {
            $w[] = 'b.ym = ?';
            $p[] = self::ym($req->query('ym', ''));
        }
        $state = (string)$req->query('state', '');
        $w[] = $state === 'excluded' ? 'r.excluded IS NOT NULL' : 'r.excluded IS NULL';
        if ($state === 'own') {
            $w[] = 'r.is_own = 1';
        } elseif ($state === 'none') {
            $w[] = 'r.customer_name IS NULL AND r.is_own = 0';
        } elseif ($state === 'dispatch') {
            $w[] = self::CHECK . " <> 'ok'";
        }
        if (in_array($part = (string)$req->query('part', ''), ['parcel', 'return'], true)) {
            $w[] = "b.kind = 'parcel' AND r.is_return = " . (int)($part === 'return');
        }
        foreach (['customer' => 'r.customer_name', 'carrier' => 'b.carrier_name', 'side' => 'b.side'] as $k => $col) {
            if (($v = (string)$req->query($k, '')) !== '') {
                $w[] = "$col = ?" . ($k === 'customer' ? ' AND r.is_own = 0' : '');
                $p[] = $v;
            }
        }
        if (($q = trim((string)$req->query('q', ''))) !== '') {
            $like = '%' . addcslashes($q, '%_\\') . '%';
            $or = ['r.order_no LIKE ?', 'r.dispatch_no LIKE ?', 'r.recipient LIKE ?', 'r.item LIKE ?', 'r.size LIKE ?', 'r.raw_name LIKE ?', 'r.from_place LIKE ?', 'r.via_place LIKE ?', 'r.to_place LIKE ?', 'r.note LIKE ?', 'r.reason LIKE ?', 'r.bill_to LIKE ?', 'r.bill_raw LIKE ?'];
            array_push($p, ...array_fill(0, count($or), $like));
            if (($ref = self::ref($q)) !== null) {
                $or[] = 'r.ref_no LIKE ?';
                $p[] = "%$ref%";
            }
            $w[] = '(' . implode(' OR ', $or) . ')';
        }
        return [implode(' AND ', $w), $p];
    }

    private const ORDER = 'ORDER BY b.kind, b.carrier_name, b.id, r.sort';

    private static function select(): string
    {
        return 'SELECT r.*, b.ym, b.carrier_name, b.kind, b.side, b.vat_included, d.id AS dispatch_id, ' . self::DUE . ' AS due, ' . self::BILLED . ' AS billed, ' . self::CHECK . ' AS state, ' . BillSource::PAYER . ' AS settle_to FROM ' . self::FROM;
    }

    private static function rowOut(array $r): array
    {
        $div = (int)$r['vat_included'] ? 1.1 : 1;
        $match = null;
        if ($r['dispatch_no'] !== null) {
            $match = ['state' => $r['state'], 'id' => $r['dispatch_id'] === null ? null : (int)$r['dispatch_id'], 'due' => $r['due'] !== null ? (float)$r['due'] : null, 'billed' => round((float)$r['billed'])];
        }
        // 세변합: 파일의 세변합 열, 없으면 타입 칸에 적힌 숫자
        $parcel = $r['kind'] === 'parcel';
        $cm = !$parcel ? null : ($r['size_cm'] !== null ? (float)$r['size_cm'] : (is_numeric($r['size']) && (float)$r['size'] > 0 ? (float)$r['size'] : null));
        $type = $parcel ? Calc::parcelType($r['carrier_name'], $r['size'], $cm) : null;
        return ['id' => (int)$r['id'], 'no' => (int)$r['sort'] + 1, 'ym' => $r['ym'], 'carrier' => $r['carrier_name'], 'kind' => $r['kind'], 'side' => $r['side'], 'is_return' => (int)$r['is_return'], 'raw' => $r['raw_name'], 'customer' => $r['customer_name'], 'own' => (int)$r['is_own'], 'manual' => (int)$r['is_manual'],
            'excluded' => $r['excluded'], 'date' => $r['work_date'], 'ref_no' => $r['ref_no'], 'order_no' => $r['order_no'], 'dispatch_no' => $r['dispatch_no'], 'dispatch' => $match, 'recipient' => $r['recipient'], 'address' => $r['address'], 'item' => $r['item'], 'size' => $r['size'], 'cm' => $type['cm'] ?? $cm, 'ptype' => $type, 'pay' => $parcel ? Calc::pay([$r['carrier_name']], $r['pay_term']) : null, 'qty' => $r['qty'] === null ? null : (float)$r['qty'],
            'from' => $r['from_place'], 'via' => $r['via_place'], 'to' => $r['to_place'], 'supply' => round((float)$r['amount'] / $div, 2), 'extra' => $r['extra'] === null ? null : round((float)$r['extra'] / $div, 2), 'reason' => $r['reason'], 'note' => $r['note']]
            + ($r['kind'] === 'transport' ? ['payer' => self::payer($r)] : []);
    }

    /**
     * 운송비 줄의 청구처. from = hand 직원이 정함 | file 파일 | dispatch 이은 배차 | customer 고객사
     *   dispatch = 정한 청구처와 다른 배차의 청구처 (정산은 배차를 따름). settle = 청구처 이름의 계약이 없어 대신 정산할 고객사
     */
    private static function payer(array $r): array
    {
        $m = TripMatch::match($r['ym']);
        $t = $m['trips'][$m['state'][(int)$r['id']]['dispatch'] ?? 0] ?? null;
        $t = $t && $t['status'] !== 'cancelled' ? $t : null;
        $there = !$t ? null : ($t['fault'] ? self::FAULT : implode(', ', array_unique(array_column($t['shares'], 'bill'))));
        $set = $r['bill_to'] ?? $r['bill_raw'];
        [$name, $from] = $set !== null ? [$set, $r['bill_to'] !== null ? 'hand' : 'file'] : ($there ? [$there, 'dispatch'] : [(int)$r['is_own'] ? self::FAULT : $r['customer_name'], 'customer']);
        $own = $name === self::FAULT;
        $differs = $set !== null && $there && Calc::plain($there) !== Calc::plain($set) ? $there : null;
        $trip = $t && !$t['fault'] ? implode(', ', array_unique(array_column($t['shares'], 'name'))) : null;
        $to = $t ? $trip : ($own ? null : $r['settle_to']);
        return ['name' => $own ? null : $name, 'own' => (int)$own, 'from' => $from, 'dispatch' => $differs, 'settle' => !$own && !$differs && $to !== null && Calc::plain($to) !== Calc::plain($name) ? $to : null, 'to' => $to];
    }

    /** 운송비 줄에 고객사·1~5차 협력사 단가를 붙임 (볼 수 있는 쪽만) */
    private static function withPrices(array $rows): array
    {
        $trips = array_filter($rows, fn($r) => $r['kind'] === 'transport');
        $prices = $trips ? TripPrice::of(array_map(fn($r) => ['customer' => $r['payer']['to'] ?? $r['customer'], 'base' => $r['supply'] - (float)$r['extra']] + $r, $trips), self::sides()) : [];
        return array_map(fn($r) => $r['kind'] === 'transport' ? $r + ['prices' => (object)($prices[$r['id']] ?? [])] : $r, $rows);
    }

    private static function head(array $b): array
    {
        return ['id' => (int)$b['id'], 'original' => (int)($b['original_id'] ?? 0), 'ym' => $b['ym'], 'carrier' => $b['carrier_name'], 'kind' => $b['kind'], 'side' => $b['side'], 'file_name' => $b['file_name'], 'vat_included' => (int)$b['vat_included'], 'created_name' => $b['created_name'], 'created_at' => $b['created_at'],
            'cnt' => (int)$b['cnt'], 'excluded' => (int)$b['excluded_cnt'], 'unlinked' => (int)$b['unlinked'], 'customers' => (int)$b['customer_cnt'], 'supply' => (float)$b['supply'], 'ret_cnt' => (int)$b['ret_cnt'], 'ret' => (float)$b['ret']];
    }

    /** 한 줄 정리 → [is_return, raw_name, work_date, ref_no, qty, amount, extra, ...TEXT] */
    private static function clean(array $r, int $no): array
    {
        $text = function (string $k, int $max) use ($r): ?string {
            $v = is_scalar($r[$k] ?? null) ? trim(preg_replace('/\s+/u', ' ', (string)$r[$k])) : '';
            if ($k === 'address') { // 상세 주소는 남기지 않음
                $v = implode(' ', array_slice(explode(' ', $v), 0, 3));
            }
            if ($k === 'dispatch_no') {
                $v = strtoupper(str_replace(' ', '', $v));
            }
            return $v === '' ? null : mb_substr($v, 0, $max);
        };
        $num = function (string $k) use ($r, $no): ?float {
            $v = is_scalar($r[$k] ?? null) ? (string)$r[$k] : '';
            if ($v === '') {
                return null;
            }
            if (!is_numeric($v) || abs((float)$v) > 1e8) {
                throw HttpException::validation(['rows' => "{$no}번째 줄의 금액이나 수량을 확인해 주세요. ({$v})"]);
            }
            return round((float)$v, 2);
        };
        $date = $text('date', 10);
        if ($date !== null && !(preg_match('/^(\d{4})-(\d\d)-(\d\d)$/', $date, $m) && checkdate((int)$m[2], (int)$m[3], (int)$m[1]))) {
            throw HttpException::validation(['rows' => "{$no}번째 줄의 날짜를 읽지 못했습니다. ({$date})"]);
        }
        $out = [empty($r['is_return']) ? 0 : 1, (string)$text('customer', 100), $date, self::ref((string)$text('ref_no', 60)), $num('qty'), $num('amount') ?? 0, $num('extra'), ($cm = $num('cm')) > 0 && $cm < 10000 ? $cm : null];
        foreach (self::TEXT as $k => $max) {
            $out[] = $text($k, $max);
        }
        return $out;
    }

    /** 운송장번호는 하이픈·띄어쓰기를 빼고 비교 */
    private static function ref(string $v): ?string
    {
        $v = strtoupper(preg_replace('/[^0-9A-Za-z]/', '', $v));
        return $v === '' ? null : substr($v, 0, 40);
    }

    private static function safe(?string $v): string
    {
        return $v !== null && preg_match('/^[=+\-@\t]/', $v) ? "'" . $v : (string)$v;
    }

    private static function hash(string $src): string
    {
        return sha1(Calc::squash($src));
    }

    private static function find(int $id): array
    {
        $b = Db::one("SELECT * FROM carrier_bills WHERE id = ? AND status = 'ready' AND " . self::seen('side'), [$id]);
        if (!$b) {
            throw new HttpException(404, '정산서를 찾을 수 없습니다.');
        }
        return $b;
    }

    private static function loading(int $id, bool $lock = false): array
    {
        $b = Db::one("SELECT * FROM carrier_bills WHERE id = ? AND status = 'loading' AND created_by <=> ?" . ($lock ? ' FOR UPDATE' : ''), [$id, Auth::id()]);
        if (!$b) {
            throw new HttpException(409, '올리는 중인 정산서가 없습니다. 파일을 다시 올려 주세요.');
        }
        return $b;
    }

    private static function ym($v): string
    {
        if (!is_string($v) || !preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $v)) {
            throw HttpException::validation(['ym' => '정산월을 고르세요.']);
        }
        return $v;
    }

    /** 이 직원이 볼 수 있는 쪽. SettlementController 도 씀 */
    public static function sides(): array
    {
        return array_values(array_filter(array_keys(self::SIDES), fn($s) => Auth::can($s === 'sell' ? 'transport.amount.sale' : 'transport.amount.purchase')));
    }

    /** 볼 수 있는 쪽만 고르는 SQL 조건 */
    private static function seen(string $col): string
    {
        return "$col IN ('" . implode("','", self::sides()) . "')";
    }

    public static function requireSide(string $side): void
    {
        if (!in_array($side, self::sides(), true)) {
            throw new HttpException(403, self::SIDES[$side] . ' 금액을 볼 권한이 없습니다. 대표에게 요청하세요.');
        }
    }

    public static function guard(): void
    {
        QuoteController::internal();
        Auth::require('contract.cost');
        if (!self::sides()) {
            throw new HttpException(403, '매출이나 매입 금액을 볼 권한이 없습니다. 대표에게 요청하세요.');
        }
        try { // 업로드 뒤 setup.php(060·061) 전: 서버 오류 대신 안내
            Db::value('SELECT side FROM carrier_bills LIMIT 1');
            Db::value('SELECT pay_term FROM carrier_bill_rows LIMIT 1'); // 124
        } catch (\PDOException $e) {
            if (in_array($e->getCode(), ['42S02', '42S22'], true)) {
                throw new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.');
            }
            throw $e;
        }
    }
}
