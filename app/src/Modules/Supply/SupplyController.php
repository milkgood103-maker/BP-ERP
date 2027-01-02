<?php
declare(strict_types=1);

namespace App\Modules\Supply;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Settlement\Charges;
use App\Modules\Payroll\StaffPrivate;
use App\Modules\Settlement\Calc;
use App\Modules\Settlement\SettlementController;

/**
 * 비품관리 (12-23 사용자: 구글 시트 "비품 구매 요청 리스트" 참조. 12-19: 구매·구매 리드타임·비용)
 *  - 요청(supply.request) → 구매 입력(supply.manage) → 도착 확인(누구나) 순서. 사지 않기로 하면 이유를 적고 '승인취소'
 *  - 화면의 다섯 단계(12-24 사용자): 구매대기 wait / 구매확정 bought 이고 택배 정보 없음 / 도착대기 bought 이고 택배 정보 있음 / 도착완료 arrived / 승인취소 rejected
 *  - 청구처가 비면 당사 부담, 고객사를 고르면 그 고객사에 청구할 비용
 *  - 신청자는 로그인한 사람 (12-24 사용자). 상품 주소를 비우면 고른 쇼핑몰의 주소, 쇼핑몰도 안 고르면 네이버 쇼핑
 *  - 쇼핑몰 아이디·패스워드는 supply.login 이 있어야 보임. 패스워드는 암호문만 저장하고 [보기]를 누를 때만 보내며 이력에 남김
 *  - 배송 조회는 Tracking(스마트택배), 도착 사진은 Photos. 같은 센터·품목의 이전 구매일부터 이번 구매일까지를 줄마다 보냄 (12-24 사용자)
 *  - 도착 완료에는 도착 사진이 한 장 이상 있어야 함. 사진 없이 끝내는 강제 완료는 supply.force (12-31 사용자: 대표·수석매니저만)
 *  - 금액은 supply.manage 가 있어야 보임. 요청만 하는 직원에게는 서버가 빼고 보냄
 */
class SupplyController
{
    public const OWN = 'BP프렌즈';
    private const KINDS = ['item' => '품목', 'center' => '센터', 'shop' => '쇼핑몰'];
    /** 품목 카테고리 (12-28 사용자). goods 만 재고를 관리 (StockController) */
    public const CATEGORIES = ['welfare' => '복리후생비', 'expendable' => '소모품비', 'goods' => '비품구매'];
    private const NAVER = 'https://shopping.naver.com/';
    /** 고객사 약칭이 바뀌면 따라가고, 고객사가 없어졌으면 적어 둔 이름 */
    private const BILL = "COALESCE(c.name, r.bill_name, '" . self::OWN . "')";
    private const FROM = 'FROM supply_requests r LEFT JOIN customers c ON c.id = r.customer_id';

    public function index(Request $req): array
    {
        $in = $_GET;
        $money = Auth::can('supply.manage');
        [$where, $args] = $this->filter($in);
        // 처리할 줄(구매대기·구매확정·도착대기·금액 없음)은 그 탭에서 기간과 상관없이 끝날 때까지 보임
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
            "SELECT COALESCE(SUM(r.status = 'wait'), 0) AS wait, COALESCE(SUM(r.status = 'bought' AND r.carrier IS NULL), 0) AS ordered, COALESCE(SUM(r.status = 'bought' AND r.carrier IS NOT NULL), 0) AS shipping, COALESCE(SUM($noCost), 0) AS nocost,
                    COALESCE(SUM($period), 0) AS total, COALESCE(SUM(r.status = 'arrived' AND $period), 0) AS arrived, COALESCE(SUM(r.status = 'rejected' AND $period), 0) AS rejected
             " . self::FROM . " WHERE $where",
            array_merge($periodArgs, $periodArgs, $periodArgs, $args)
        );
        $tab = (string)($in['status'] ?? '');
        [$more, $moreArgs] = match ($tab) {
            'wait', 'bought' => ["r.status = '$tab'", []], // bought 는 앱의 비품 도착 등록이 씀 (구매확정과 도착대기 모두)
            'ordered' => ["r.status = 'bought' AND r.carrier IS NULL", []],
            'shipping' => ["r.status = 'bought' AND r.carrier IS NOT NULL", []],
            'nocost' => [$noCost, []],
            'arrived', 'rejected' => ["r.status = '$tab' AND $period", $periodArgs],
            default => [$period, $periodArgs],
        };
        // 전체는 상태 순서 (12-28 사용자): 구매대기 → 구매확정 → 도착대기 → 도착완료 → 승인취소. 처리할 것은 오래된 요청부터, 끝난 것은 최근 요청부터 (탭마다의 순서와 같음)
        $done = "r.status IN ('arrived', 'rejected')";
        $order = match ($tab) {
            'wait', 'bought', 'ordered', 'shipping', 'nocost' => 'r.asked_on, r.id',
            'arrived', 'rejected' => 'r.asked_on DESC, r.id DESC',
            default => "CASE r.status WHEN 'wait' THEN 1 WHEN 'bought' THEN IF(r.carrier IS NULL, 2, 3) WHEN 'arrived' THEN 4 ELSE 5 END, IF($done, NULL, r.asked_on), IF($done, NULL, r.id), r.asked_on DESC, r.id DESC",
        };
        $rows = Db::all('SELECT r.*, ' . self::BILL . ' AS bill ' . self::FROM . " WHERE $where AND $more ORDER BY $order LIMIT 2000", array_merge($args, $moreArgs));
        if (!$money) {
            unset($counts['nocost']);
        }
        $ids = array_map('intval', array_column($rows, 'id'));
        $photos = Photos::of($ids);
        $buyPhotos = $money ? Photos::of($ids, 'buy') : [];
        $before = $this->before();
        $settled = Charges::supplyStates(array_map(fn($r) => ['own' => $r['customer_id'] === null && $r['bill_name'] === null] + $r, $rows));
        $items = array_map(fn($r) => ['settled' => $settled[(int)$r['id']] ?? null] + $this->view($r, $money) + ['photos' => $photos[(int)$r['id']] ?? [], 'buy_photos' => $buyPhotos[(int)$r['id']] ?? []] + $this->cycle($r, $before), $rows);
        return ['items' => $items, 'tracker' => Tracking::status(), 'counts' => array_map('intval', $counts), 'today' => date('Y-m-d')];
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
        $login = Auth::can('supply.login');
        $out = [
            'options' => array_map(fn($o) => ['id' => (int)$o['id'], 'kind' => $o['kind'], 'name' => $o['name'], 'active' => (int)$o['active']]
                + ($o['kind'] === 'item' ? ['category' => $o['category']] : []) + ($o['kind'] === 'shop' ? ['url' => $o['url']] + ($login ? ['login_id' => $o['login_id'], 'has_pw' => $o['login_pw'] !== null] : []) : []), Db::all('SELECT * FROM supply_options ORDER BY kind, name')),
            'customers' => array_map(fn($c) => ['id' => (int)$c['id'], 'name' => $c['name']], Db::all('SELECT id, name FROM customers WHERE active = 1 ORDER BY name')),
            'carriers' => array_map(fn($k, $c) => ['id' => $k, 'name' => $c[0]], array_keys(Tracking::CARRIERS), Tracking::CARRIERS),
            'tracker' => Tracking::status(),
            'mail_to' => (string)Db::value('SELECT mail_to FROM supply_mail WHERE id = 1'),
            'bills' => array_column(Db::all('SELECT DISTINCT ' . self::BILL . ' AS b ' . self::FROM . ' WHERE r.customer_id IS NOT NULL OR r.bill_name IS NOT NULL ORDER BY b'), 'b'),
            'last' => (object)$last,
            'open' => Db::all("SELECT id, center, item, asked_on, asked_by, IF(status = 'wait', 'wait', IF(carrier IS NULL, 'ordered', 'shipping')) AS stage FROM supply_requests WHERE status IN ('wait', 'bought') ORDER BY asked_on"),
            'my_center' => Db::value('SELECT center FROM supply_requests WHERE user_id = ? ORDER BY id DESC LIMIT 1', [Auth::id()]),
        ];
        return $out;
    }

    public function count(Request $req): array
    {
        // n 구매대기, ordered 구매확정, shipping 도착대기
        return array_map('intval', Db::one("SELECT COALESCE(SUM(status = 'wait'), 0) AS n, COALESCE(SUM(status = 'bought' AND carrier IS NULL), 0) AS ordered, COALESCE(SUM(status = 'bought' AND carrier IS NOT NULL), 0) AS shipping FROM supply_requests"));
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
            throw new HttpException(409, '구매한 줄은 바로 지울 수 없습니다. [되돌리기]로 구매대기로 바꾼 뒤 지워 주세요.');
        }
        $photos = Db::all('SELECT stored_name FROM supply_photos WHERE request_id = ?', [$r['id']]);
        Db::query('DELETE FROM supply_photos WHERE request_id = ?', [$r['id']]);
        Db::query('DELETE FROM supply_requests WHERE id = ?', [$r['id']]);
        Photos::drop($photos);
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
        $this->savePhotos($r, $data + ['status' => $r['status'] === 'wait' ? 'bought' : $r['status']], 'buy', $req->files('files'), 'buy');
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
        $in = $req->input();
        $qty = $this->whole($in, 'arrived_qty') ?? throw HttpException::validation(['arrived_qty' => '받은 수량 입력이 필요합니다.']);
        $data = ['status' => 'arrived', 'arrived_on' => $on, 'arrived_qty' => $qty, 'arrive_note' => Input::str($in, 'arrive_note', 500)];
        if ($r['status'] !== 'arrived') {
            $force = !empty($in['force']);
            if ($force) {
                Auth::require('supply.force');
            }
            $data['arrived_forced'] = $force ? Auth::user()['name'] : null;
        }
        // 나중에 고쳐도 처음 받은 사람 그대로
        $this->savePhotos($r, $data + ($r['status'] === 'arrived' && $r['arrived_by'] ? [] : ['arrived_by' => Auth::user()['name']]), 'arrive', $req->files('files'));
        return ['ok' => true];
    }

    /** 도착을 등록한 뒤 빠뜨린 사진 더하기 */
    public function addPhotos(Request $req): array
    {
        $r = $this->find($req);
        $this->must($r, ['arrived']);
        $files = $req->files('files') ?: throw HttpException::validation(['files' => '올릴 사진을 골라 주세요.']);
        $this->savePhotos($r, [], 'photo', $files);
        return ['photos' => Photos::of([(int)$r['id']])[(int)$r['id']] ?? []];
    }

    public function photo(Request $req): void
    {
        $p = Photos::find($req->id());
        if ($p['kind'] === 'buy') {
            Auth::require('supply.manage');
        }
        Photos::send($p);
    }

    /** 지우기: 올린 사람이나 구매 담당 */
    public function deletePhoto(Request $req): array
    {
        $p = Photos::find($req->id());
        if (!Auth::can('supply.manage') && (int)$p['uploaded_by'] !== Auth::id()) {
            throw new HttpException(403, '본인이 올린 사진만 지울 수 있습니다.');
        }
        Db::transaction(function () use ($p) {
            $status = Db::value('SELECT status FROM supply_requests WHERE id = ? FOR UPDATE', [$p['request_id']]);
            if ($p['kind'] === 'arrive' && $status === 'arrived' && self::arrivePhotos((int)$p['request_id']) <= 1) {
                throw new HttpException(409, '도착 완료에는 사진이 한 장 이상 있어야 합니다. 새 사진을 먼저 추가한 뒤 지워 주세요.');
            }
            Db::query('DELETE FROM supply_photos WHERE id = ?', [$p['id']]);
        });
        Photos::drop([$p]);
        Audit::log('supply', 'request', (int)$p['request_id'], 'photo_delete', ['photo' => (int)$p['id']]);
        return ['photos' => Photos::of([(int)$p['request_id']], $p['kind'])[(int)$p['request_id']] ?? []];
    }

    /** 고객사 제출용 간이 영수증의 재료 (12-24 사용자): 주문번호가 같은 구매를 묶고 구매 사진을 붙임. 공급자는 당사, 쇼핑몰은 구매처로만 */
    public function receipt(Request $req): array
    {
        $r = $this->find($req);
        $this->must($r, ['bought', 'arrived']);
        $one = $r['order_no'] === null || $r['shop'] === null;
        $rows = Db::all('SELECT r.*, ' . self::BILL . ' AS bill ' . self::FROM . " WHERE r.status IN ('bought', 'arrived') AND " . ($one ? 'r.id = ?' : 'r.shop = ? AND r.order_no = ?') . ' ORDER BY r.bought_on, r.id LIMIT 100', $one ? [$r['id']] : [$r['shop'], $r['order_no']]);
        $photos = Photos::of(array_map('intval', array_column($rows, 'id')), 'buy');
        return [
            'items' => array_map(fn($x) => $this->view($x, true) + ['buy_photos' => $photos[(int)$x['id']] ?? []], $rows),
            'partners' => array_map(fn($p) => ['id' => (int)$p['id'], 'customer_id' => $p['customer_id'] === null ? null : (int)$p['customer_id']] + $p,
                Db::all("SELECT id, name, COALESCE(short_name, name) AS short, customer_id, biz_no, ceo_name, address, biz_type, biz_item FROM partners ORDER BY status = 'active' DESC, name")),
            'contractors' => self::contractors($r['bought_on'] ?? date('Y-m-d')),
            'firms' => (object)array_map('intval', array_column(Db::all('SELECT customer_partner_id, firm_partner_id FROM supply_receipt_firms'), 'firm_partner_id', 'customer_partner_id')),
        ];
    }

    /**
     * 영수증의 공급자 = 그 고객사 계약의 계약사 (12-24 사용자). 구매일에 쓸 수 있는 계약을 정산과 같은 규칙으로 고르고,
     * 없으면 구매일과 가장 가까운 계약을 씀(near = 그 계약의 기간)
     * @return array<array{customer_id:?int,customer:string,partner_id:?int,name:string,near:?string}> 고객사·계약사 쌍. 계약사가 여럿인 고객사는 여러 줄
     */
    private static function contractors(string $date): array
    {
        $by = [];
        foreach (Db::all('SELECT c.*, EXISTS (SELECT 1 FROM contracts n WHERE n.prev_contract_id = c.id) AS replaced FROM contracts c ORDER BY c.start_date DESC, c.id DESC') as $c) {
            $by[Calc::plain($c['customer_name'])][] = $c;
        }
        $out = [];
        foreach ($by as $list) {
            $use = SettlementController::usable($list, 'etc', $date); // etc: 계약 항목을 가리지 않음
            if ($far = !$use) {
                $gap = array_map(fn($c) => abs(strtotime($c['start_date'] > $date ? $c['start_date'] : ($c['end_date'] ?? $c['start_date'])) - strtotime($date)), $list);
                $use = array_intersect_key($list, array_filter($gap, fn($g) => $g === min($gap)));
            }
            foreach ($use as $c) {
                $out[Calc::plain($c['customer_name']) . '|' . Calc::plain($c['contract_name'])] ??= [
                    'customer_id' => $c['customer_partner_id'] === null ? null : (int)$c['customer_partner_id'], 'customer' => $c['customer_name'],
                    'partner_id' => $c['contract_partner_id'] === null ? null : (int)$c['contract_partner_id'], 'name' => $c['contract_name'],
                    'near' => $far ? $c['start_date'] . ' ~ ' . $c['end_date'] : null,
                ];
            }
        }
        return array_values($out);
    }

    /** 계약사가 여럿이거나 계약이 없는 고객사에서 고른 공급자를 기억 */
    public function saveReceiptFirm(Request $req): array
    {
        $ids = [(int)$req->get('customer_id', 0), (int)$req->get('partner_id', 0)];
        foreach ($ids as $id) {
            if (!Db::value('SELECT id FROM partners WHERE id = ?', [$id])) {
                throw new HttpException(422, '거래처를 골라 주세요.');
            }
        }
        Db::query('INSERT INTO supply_receipt_firms (customer_partner_id, firm_partner_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE firm_partner_id = VALUES(firm_partner_id)', $ids);
        Audit::log('supply', 'receipt_firm', $ids[0], 'update', ['firm' => $ids[1]]);
        return ['ok' => true];
    }

    /** 같은 상자로 올 수 있는 다른 줄: 주문번호가 같거나(same), 같은 날 같은 쇼핑몰에서 산, 아직 도착 전인 줄 */
    public function shipWith(Request $req): array
    {
        return ['items' => array_map(fn($x) => ['id' => (int)$x['id'], 'item' => $x['item'], 'center' => $x['center'], 'buy_qty' => (int)$x['buy_qty'], 'order_no' => $x['order_no'], 'same' => $x['same'], 'tracking_no' => $x['tracking_no']], $this->together($this->find($req)))];
    }

    /** 택배사·운송장번호 (12-24 사용자: 주문할 때는 번호가 없으므로 구매확정에서 따로 입력. 넣으면 도착대기, 지우면 다시 구매확정). also: 같은 번호를 넣을 다른 줄 */
    public function ship(Request $req): array
    {
        $r = $this->find($req);
        $this->must($r, ['bought', 'arrived']);
        $in = $req->input();
        $rows = [$r];
        if ($ids = array_map('intval', is_array($in['also'] ?? null) ? $in['also'] : [])) {
            $can = array_column($this->together($r), null, 'id');
            foreach (array_unique($ids) as $id) {
                $rows[] = $can[$id] ?? throw new HttpException(409, '함께 넣을 품목이 바뀌었습니다. 창을 닫고 다시 해 주세요.');
            }
        }
        $carrier = Input::str($in, 'carrier', 20);
        $no = Input::str($in, 'tracking_no', 60);
        Db::transaction(function () use ($rows, $carrier, $no) {
            foreach ($rows as $x) {
                $this->write($x, Tracking::clean($carrier, $no, $x), 'ship');
            }
        });
        return ['count' => count($rows)] + array_diff_key($this->trackView($this->find($req)), ['log' => 1]);
    }

    private function together(array $r): array
    {
        if ($r['status'] !== 'bought' || !$r['shop']) {
            return [];
        }
        $rows = Db::all("SELECT * FROM supply_requests WHERE status = 'bought' AND id <> ? AND shop = ? AND (order_no = ? OR bought_on = ?) ORDER BY id LIMIT 50", [$r['id'], $r['shop'], $r['order_no'], $r['bought_on']]);
        $rows = array_map(fn($x) => $x + ['same' => $r['order_no'] !== null && $x['order_no'] === $r['order_no']], $rows);
        // 주문번호가 서로 다르면 다른 주문
        return array_values(array_filter($rows, fn($x) => $x['same'] || $x['order_no'] === null || $r['order_no'] === null));
    }

    /** 저장해 둔 진행 내역. 새로 묻지 않음 */
    public function trackLog(Request $req): array
    {
        return $this->trackView($this->find($req));
    }

    /** [조회]를 눌렀을 때만 택배사 정보를 새로 물음 */
    public function track(Request $req): array
    {
        $r = $this->find($req);
        $this->must($r, ['bought', 'arrived']);
        $new = Tracking::fetch($r);
        if ($new) {
            // 묻는 사이 운송장번호를 고쳤으면 옛 번호의 결과를 붙이지 않음. 한 상자에 든 다른 품목(같은 번호)에도 같이 적어 조회 건수를 아낌
            Db::query('UPDATE supply_requests SET ' . implode(', ', array_map(fn($k) => "$k = ?", array_keys($new))) . ' WHERE carrier = ? AND tracking_no = ?', [...array_values($new), $r['carrier'], $r['tracking_no']]);
        }
        return $this->trackView($this->find($req)) + ['fresh' => (bool)$new, 'tracker' => Tracking::status()];
    }

    /** 배송 조회 인증키 등록·지우기. 키는 돌려주지 않고 이력에도 남기지 않음 */
    /** 승인 요청 메일을 만들었다고 적어 둠 (12-24 사용자). 보내는 것은 아웃룩에서 하므로 실제로 보냈는지는 알 수 없음 */
    public function mail(Request $req): array
    {
        $in = $req->input();
        $ids = array_values(array_unique(array_map('intval', is_array($in['ids'] ?? null) ? $in['ids'] : [])));
        if (!$ids || count($ids) > 100) {
            throw new HttpException(422, $ids ? '한 번에 100건까지 고를 수 있습니다.' : '승인을 요청할 비품을 골라 주세요.');
        }
        $to = $this->emails((string)($in['to'] ?? ''));
        Db::transaction(function () use ($ids, $to) {
            foreach ($ids as $id) {
                $r = Db::one('SELECT * FROM supply_requests WHERE id = ? FOR UPDATE', [$id]) ?? ['status' => ''];
                $this->must($r, ['wait']);
                Db::update('supply_requests', ['mail_at' => date('Y-m-d H:i:s'), 'mail_by' => Auth::user()['name']], $id);
                Audit::log('supply', 'request', $id, 'mail', ['to' => $to]);
            }
        });
        return ['count' => count($ids)];
    }

    /** 승인 요청 메일의 기본 받는 사람 */
    public function saveMailTo(Request $req): array
    {
        $to = $this->emails((string)$req->get('to', ''));
        if (strlen($to) > 1000) {
            throw HttpException::validation(['to' => '이메일 주소가 너무 많습니다.']);
        }
        Db::query('INSERT INTO supply_mail (id, mail_to) VALUES (1, ?) ON DUPLICATE KEY UPDATE mail_to = VALUES(mail_to)', [$to]);
        Audit::log('supply', 'mail_to', 1, 'update', ['to' => $to]);
        return ['mail_to' => $to];
    }

    private function emails(string $text): string
    {
        $list = preg_split('/[,;\s]+/', $text, -1, PREG_SPLIT_NO_EMPTY);
        if ($bad = array_filter($list, fn($x) => !filter_var($x, FILTER_VALIDATE_EMAIL))) {
            throw HttpException::validation(['to' => '이메일 주소를 확인해 주세요: ' . implode(', ', $bad)]);
        }
        return implode(', ', array_unique($list));
    }

    public function saveTracker(Request $req): array
    {
        $key = trim((string)$req->get('api_key', ''));
        if (!empty($req->get('delete'))) {
            Tracking::deleteKey();
            Audit::log('supply', 'tracker', 1, 'delete', []);
            return ['tracker' => Tracking::status()];
        }
        if (!preg_match('/^[\x21-\x7e]{8,200}$/', $key)) {
            throw HttpException::validation(['api_key' => '발급받은 인증키를 빈칸 없이 붙여 넣어 주세요.']);
        }
        $ok = Tracking::saveKey($key);
        Audit::log('supply', 'tracker', 1, 'update', ['api_key' => '바꿈']);
        return ['checked' => $ok, 'tracker' => Tracking::status()];
    }

    public function reject(Request $req): array
    {
        $r = $this->find($req);
        $this->must($r, ['wait']);
        $why = Input::str($req->input(), 'reason', 500) ?? throw HttpException::validation(['reason' => '신청자가 볼 이유를 적어 주세요.']);
        $this->save($r, ['status' => 'rejected', 'buy_note' => $why], 'reject');
        return ['ok' => true];
    }

    /** 한 단계 앞으로: 도착완료 → 구매확정·도착대기, 구매확정·도착대기 → 구매대기(구매 내역 지움), 승인취소 → 구매대기 */
    public function undo(Request $req): array
    {
        $r = $this->find($req);
        $this->must($r, ['bought', 'arrived', 'rejected']);
        $away = ['arrived_on' => null, 'arrived_qty' => null, 'arrived_by' => null, 'arrive_note' => null, 'arrived_forced' => null];
        $clear = ['status' => 'wait', 'bought_on' => null, 'buy_qty' => null, 'price' => null, 'shipping' => 0, 'buy_note' => null, 'order_no' => null, 'stock' => null] + $away + Tracking::none();
        // 구매 내역 없이 들어온 줄(시트)은 구매확정으로 가면 살 때 적을 칸이 비므로 바로 구매대기로
        $back = $r['status'] === 'arrived' && $r['bought_on'];
        $this->save($r, $back ? ['status' => 'bought'] + $away : $clear, 'undo');
        if (!$back && $photos = Db::all("SELECT stored_name FROM supply_photos WHERE request_id = ? AND kind = 'buy'", [$r['id']])) {
            Db::query("DELETE FROM supply_photos WHERE request_id = ? AND kind = 'buy'", [$r['id']]);
            Photos::drop($photos);
        }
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
        $cats = array_column(Db::all("SELECT name, category FROM supply_options WHERE kind = 'item'"), 'category', 'name');
        $rows = array_map(fn($r) => $r + ['category' => self::CATEGORIES[$cats[$r['item']] ?? ''] ?? '미분류'], $rows);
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
        if ($kind === 'item' && array_key_exists('category', $in)) {
            $data['category'] = self::category($in);
        }
        $pw = '';
        if ($kind === 'shop') {
            if (array_key_exists('url', $in)) {
                $data['url'] = $this->url($in);
            }
            if (Auth::can('supply.login')) {
                if (array_key_exists('login_id', $in)) {
                    $data['login_id'] = Input::str($in, 'login_id', 100);
                }
                $pw = (string)($in['login_pw'] ?? ''); // 앞뒤 빈칸도 패스워드일 수 있어 다듬지 않음. 비우면 지금 값을 그대로 둠
                if (mb_strlen($pw) > 200) {
                    throw HttpException::validation(['login_pw' => '패스워드는 200자까지 적을 수 있습니다.']);
                }
            }
        }
        $clearPw = $pw === '' && !empty($in['pw_delete']) && Auth::can('supply.login');
        return Db::transaction(function () use ($old, $id, $data, $kind, $name, $pw, $clearPw) {
            if (!$old) {
                $id = Db::insert('supply_options', $data);
            } else {
                if (array_key_exists('category', $data)) {
                    StockController::keep($old, $data['category']);
                }
                Db::update('supply_options', $data, $id);
                if ($old['name'] !== $name) {
                    Db::query("UPDATE supply_requests SET `$kind` = ? WHERE `$kind` = ?", [$name, $old['name']]);
                    if ($kind !== 'shop') {
                        Db::query("UPDATE IGNORE supply_minimums SET `$kind` = ? WHERE `$kind` = ?", [$name, $old['name']]);
                        Db::query("UPDATE supply_moves SET `$kind` = ? WHERE `$kind` = ?", [$name, $old['name']]);
                    }
                }
            }
            if ($pw !== '' || $clearPw) {
                Db::update('supply_options', ['login_pw' => $clearPw ? null : StaffPrivate::seal($pw, "supply_shop:$id")], $id);
            }
            Audit::log('supply', 'option', $id, $old ? 'update' : 'create', ($old ? Audit::diff($old, $data) : $data) + ($pw !== '' || $clearPw ? ['login_pw' => $clearPw ? '지움' : '바꿈'] : []));
            return ['id' => $id];
        });
    }

    /** 쇼핑몰 패스워드 한 개. 누가 언제 봤는지 먼저 남김 (패스워드는 남기지 않음) */
    public function shopPassword(Request $req): array
    {
        header('Cache-Control: no-store');
        $o = Db::one("SELECT id, name, login_pw FROM supply_options WHERE id = ? AND kind = 'shop'", [$req->id()]) ?? throw new HttpException(404, '없는 쇼핑몰입니다.');
        $pw = StaffPrivate::open($o['login_pw'], "supply_shop:{$o['id']}") ?? throw new HttpException(404, '저장한 패스워드가 없습니다.');
        Audit::log('supply', 'option', (int)$o['id'], 'view', ['item' => 'login_pw', 'name' => $o['name']]);
        return ['password' => $pw];
    }

    /** 고르기 목록에서만 지움. 지난 줄은 이름을 글자로 갖고 있어 그대로 남음 */
    public function deleteOption(Request $req): array
    {
        $id = $req->id();
        $old = Db::one('SELECT * FROM supply_options WHERE id = ?', [$id]) ?? throw new HttpException(404, '없는 항목입니다.');
        if ($old['kind'] === 'item' && $left = StockController::left($old['name'])) {
            throw new HttpException(409, "재고가 남아 있어 삭제할 수 없습니다 (" . implode(', ', $left) . '). 비품 관리에서 재고를 0으로 맞추거나, 여기서 [사용]을 꺼 주세요.');
        }
        Db::query('DELETE FROM supply_options WHERE id = ?', [$id]);
        if (in_array($old['kind'], ['item', 'center'], true)) {
            try { // 지운 품목·센터가 부족 목록에 남지 않게
                Db::query("DELETE FROM supply_minimums WHERE {$old['kind']} = ?", [$old['name']]);
            } catch (\PDOException) { // setup.php(137) 전
            }
        }
        unset($old['login_pw']);
        Audit::log('supply', 'option', $id, 'delete', $old);
        return ['ok' => true];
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
        $cat = Input::str($in, 'category', 12);
        if ($cat === 'none') {
            $w[] = "r.item NOT IN (SELECT name FROM supply_options WHERE kind = 'item' AND category IS NOT NULL)";
        } elseif ($cat !== null) {
            $w[] = "r.item IN (SELECT name FROM supply_options WHERE kind = 'item' AND category = ?)";
            $a[] = $cat;
        }
        if ($q = Input::str($in, 'q', 50)) {
            $w[] = "CONCAT_WS('|', r.item, r.note, r.asked_by, r.shop, r.buy_note, r.order_no, r.tracking_no) LIKE ?";
            $a[] = '%' . addcslashes($q, '%_\\') . '%';
        }
        return [implode(' AND ', $w), $a];
    }

    private function view(array $r, bool $money): array
    {
        $out = ['id' => (int)$r['id'], 'own_bill' => $r['customer_id'] === null && $r['bill_name'] === null, 'mine' => (int)$r['user_id'] === Auth::id() || (int)$r['created_by'] === Auth::id()];
        foreach (['asked_on', 'center', 'asked_by', 'bill', 'bill_name', 'item', 'note', 'url', 'status', 'bought_on', 'shop', 'buy_note', 'arrived_on', 'arrived_by', 'arrived_forced', 'arrive_note', 'order_no', 'carrier', 'tracking_no', 'mail_at', 'mail_by'] as $k) {
            $out[$k] = $r[$k];
        }
        foreach (['user_id', 'customer_id', 'qty', 'buy_qty', 'arrived_qty'] as $k) {
            $out[$k] = $r[$k] === null ? null : (int)$r[$k];
        }
        if ($money) {
            $has = $r['price'] !== null;
            $out += ['price' => $has ? (int)$r['price'] : null, 'shipping' => (int)$r['shipping'], 'amount' => $has ? $r['price'] + $r['shipping'] : null, 'unit' => $has ? $this->unit($r) : null];
        }
        $out += array_diff_key($this->trackView($r), ['log' => 1]);
        $out['stock'] = $r['stock'] === null ? null : (int)$r['stock'];
        $out['stage'] = $r['status'] !== 'bought' ? $r['status'] : ($r['carrier'] === null ? 'ordered' : 'shipping');
        $out['wait_days'] = $r['status'] === 'wait' ? Lead::days($r['asked_on'], date('Y-m-d')) : null;
        $out['buy_days'] = Lead::days($r['asked_on'], $r['bought_on']);
        $out['ship_days'] = Lead::days($r['bought_on'], $r['arrived_on']);
        return $out;
    }

    private function trackView(array $r): array
    {
        return ['track_url' => Tracking::url($r), 'track_ask' => (Tracking::CARRIERS[$r['carrier'] ?? ''][1] ?? null) !== null && $r['tracking_no'] !== null, 'track_level' => $r['track_level'] === null ? null : (int)$r['track_level'],
            'track_text' => $r['track_text'], 'track_on' => $r['track_on'], 'track_at' => $r['track_at'], 'log' => json_decode((string)$r['track_log'], true) ?: []];
    }

    /** 센터·품목마다 구매일 순서 @return array<string, list<array{0:string,1:int}>> */
    private function before(): array
    {
        $out = [];
        foreach (Db::all("SELECT id, center, item, bought_on FROM supply_requests WHERE bought_on IS NOT NULL AND status IN ('bought', 'arrived') ORDER BY bought_on, id") as $r) {
            $out["{$r['center']}\n{$r['item']}"][] = [$r['bought_on'], (int)$r['id']];
        }
        return $out;
    }

    /** 같은 센터·같은 품목의 이전 구매일과 이번 구매일까지의 날수. 아직 안 샀으면 마지막 구매일부터 오늘까지. 처음이면 prev_on 이 빔 */
    private function cycle(array $r, array $before): array
    {
        if ($r['status'] === 'rejected' || (!$r['bought_on'] && $r['status'] !== 'wait')) {
            return ['prev_on' => null, 'cycle_days' => null];
        }
        $me = [$r['bought_on'] ?? '9999-12-31', $r['bought_on'] ? (int)$r['id'] : PHP_INT_MAX];
        $prev = null;
        foreach ($before["{$r['center']}\n{$r['item']}"] ?? [] as $b) {
            if ($b >= $me) {
                break;
            }
            $prev = $b[0];
        }
        return ['prev_on' => $prev, 'cycle_days' => $prev === null ? null : Lead::days($prev, $r['bought_on'] ?? date('Y-m-d'))];
    }

    /** 배송비까지 넣은 개당 단가. 원 아래는 올림 (12-24 사용자). 보여 주기만 하고 총금액 계산에는 쓰지 않음 */
    private function unit(array $r): ?int
    {
        return $r['buy_qty'] ? (int)ceil(($r['price'] + $r['shipping']) / $r['buy_qty']) : null;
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
        // 신청자는 로그인한 사람. 다른 사람이 고쳐도 처음 신청한 사람 그대로
        $data += $old ? ['user_id' => $old['user_id'], 'asked_by' => $old['asked_by']] : ['user_id' => (int)$me['id'], 'asked_by' => $me['name']];
        return $data + $this->bill($in, $old);
    }

    private function bill(array $in, ?array $old = null): array
    {
        $id = Input::int($in, 'customer_id');
        if ($id) {
            if ($old && (int)$old['customer_id'] === $id) {
                return ['customer_id' => $id, 'bill_name' => $old['bill_name']];
            }
            $name = Db::value('SELECT name FROM customers WHERE id = ?', [$id]) ?? throw HttpException::validation(['customer_id' => '청구처를 다시 골라 주세요.']);
            return ['customer_id' => $id, 'bill_name' => $name];
        }
        // 거래처에 없는 이름은 예전에 시트에서 가져온 줄에만 있음 (가져오기는 12-24 사용자 요청으로 없앰)
        $name = Input::str($in, 'bill_name', 100);
        return ['customer_id' => null, 'bill_name' => $old && $old['customer_id'] === null && $name === $old['bill_name'] ? $name : null];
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
            $data += ['note' => Input::str($l, 'note', 500), 'url' => $this->url($l)];
            if ($old && in_array($old['status'], ['bought', 'arrived'], true)) {
                return $data; // 산 줄의 쇼핑몰은 실제로 산 곳이라 구매 내역에서만 고침
            }
            $data['shop'] = Input::str($l, 'shop', 50);
            if ($data['shop'] !== null) {
                $this->option('shop', $data['shop'], $old['shop'] ?? null);
            }
            $data['url'] ??= $data['shop'] === null ? self::NAVER : Db::value("SELECT url FROM supply_options WHERE kind = 'shop' AND name = ?", [$data['shop']]);
            return $data;
        } catch (HttpException $e) {
            throw $at === '' ? $e : new HttpException(422, $at . implode(' ', $e->fields));
        }
    }

    private function purchase(array $in): array
    {
        $data = ['bought_on' => $this->date($in, 'bought_on'), 'shop' => Input::str($in, 'shop', 50), 'buy_qty' => $this->whole($in, 'buy_qty'), 'price' => $this->whole($in, 'price')];
        Input::required($data, ['bought_on' => '구매일', 'shop' => '쇼핑몰', 'buy_qty' => '구매 수량', 'price' => '금액']);
        if ($data['buy_qty'] < 1) {
            throw HttpException::validation(['buy_qty' => '구매 수량은 1 이상이어야 합니다.']);
        }
        $this->notFuture($data['bought_on'], 'bought_on');
        $data += ['order_no' => Input::str($in, 'order_no', 50)];
        // 처음 쓰는 쇼핑몰은 목록에 넣어 다음부터 고르게 함
        $same = array_filter(Db::all("SELECT name FROM supply_options WHERE kind = 'shop'"), fn($o) => self::key($o['name']) === self::key($data['shop']));
        if ($same) {
            $data['shop'] = reset($same)['name'];
        } else {
            Db::insert('supply_options', ['kind' => 'shop', 'name' => $data['shop']]);
        }
        if (array_key_exists('stock', $in)) { // 재고 관리 여부 (12-28 사용자). 빈 값이면 품목 카테고리를 따름
            $data['stock'] = (string)$in['stock'] === '' ? null : Input::bool($in, 'stock');
        }
        return $data + ['shipping' => $this->whole($in, 'shipping') ?? 0, 'buy_note' => Input::str($in, 'buy_note', 500)];
    }

    /** 고른 카테고리. 비면 미분류 */
    public static function category(array $in): ?string
    {
        $v = Input::str($in, 'category', 12);
        if ($v !== null && !isset(self::CATEGORIES[$v])) {
            throw HttpException::validation(['category' => '카테고리를 다시 골라 주세요.']);
        }
        return $v;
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

    /** 고치기·지우기: 구매 담당이거나, 본인 요청이 아직 구매대기일 때 */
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
    private function save(array $r, array $data, string $action, array $photos = [], string $kind = 'arrive'): void
    {
        Db::transaction(fn() => $this->write($r, $data, $action, $photos, $kind));
    }

    /** 트랜잭션 안에서 부름 */
    private function write(array $r, array $data, string $action, array $photos = [], string $kind = 'arrive'): void
    {
        $now = Db::one('SELECT * FROM supply_requests WHERE id = ? FOR UPDATE', [$r['id']]);
        $this->must($now ?? ['status' => ''], [$r['status']]);
        Db::update('supply_requests', $data + ['updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$r['id']);
        Photos::add((int)$r['id'], $photos, $kind);
        // 새로 완료할 때만 봄: 전에 사진 없이 완료한 줄은 그대로 고칠 수 있음
        if (($data['status'] ?? '') === 'arrived' && $now['status'] !== 'arrived' && empty($data['arrived_forced']) && !self::arrivePhotos((int)$r['id'])) {
            throw HttpException::validation(['files' => '사진이 있어야 완료할 수 있습니다. 받은 비품의 사진을 한 장 이상 올려 주세요.']);
        }
        Audit::log('supply', 'request', (int)$r['id'], $action, Audit::diff($now, $data) + ($photos ? ['photos' => count($photos)] : []));
    }

    private static function arrivePhotos(int $id): int
    {
        return (int)Db::value("SELECT COUNT(*) FROM supply_photos WHERE request_id = ? AND kind = 'arrive'", [$id]);
    }

    /** 사진과 내용을 함께 저장. 저장하지 못하면 올린 파일도 지움 */
    private function savePhotos(array $r, array $data, string $action, array $files, string $kind = 'arrive'): void
    {
        $photos = Photos::take($files, $kind);
        try {
            $this->save($r, $data, $action, $photos, $kind);
        } catch (\Throwable $e) {
            Photos::drop($photos);
            throw $e;
        }
    }
}
