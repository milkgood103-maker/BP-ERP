<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Region;
use App\Core\Request;

/** 배차 등록 · 현황 */
class DispatchController
{
    /** 청구 줄 x 의 청구처(거래처)가 고객사 번호 ? 와 연결된 거래처인지 */
    private const BILLED_TO = 'EXISTS (SELECT 1 FROM billing_accounts bb JOIN partners bp ON bp.id = bb.bill_partner_id WHERE bb.id = x.billing_account_id AND bp.customer_id = ?)';

    public const STATUSES = [
        'waiting' => '배차 대기',
        'assigned' => '상차 대기',
        // 'in_transit' 운행중은 12-21 사용자 요청으로 없앰 (022 에서 상차 대기로 옮김)
        'delivered' => '완료',
        'cancelled' => '취소',
    ];
    public const FAULT_REASONS = ['오배송 재배송', '파손 재배송', '지연 보상 운행', '기타'];

    public const BODY_TYPES = ['윙바디', '카고'];

    /** 하차 기한 (SQL). 즉시 하차는 그 날 끝까지 */
    public const DUE_SQL = "IF(d.unload_now = 1, DATE(d.requested_arrival_at) + INTERVAL 86399 SECOND, d.requested_arrival_at)";
    /**
     * 차량 정보 늦음 → 지연 우려, 목록 맨 위 (12-30 사용자): 하차 시간 - 예상 소요 시간 - 1시간까지 차량번호가 안 들어온 배차.
     * 하차 시간이 없거나(즉시 하차 포함) 소요 시간을 모르면 전 기준: 상차 1시간 뒤, 즉시 상차는 등록 시각(상차일 0시보다 늦으면) 1시간 뒤
     */
    public const NO_CAR_SQL = "(d.status IN ('waiting','assigned') AND (d.plate_no IS NULL OR d.plate_no = '')
        AND IF(d.unload_now = 0 AND d.requested_arrival_at IS NOT NULL AND d.duration_min > 0,
               d.requested_arrival_at - INTERVAL (d.duration_min + 60) MINUTE,
               IF(d.load_now = 1, GREATEST(d.created_at, d.load_at), d.load_at) + INTERVAL 1 HOUR) <= NOW())";
    /** 소요 시간을 아직 계산하지 않아 위 기준을 쓸 수 없는 배차. 배차마다 한 번만 계산해 저장 (RouteController::fill) */
    public const NEED_MINUTES_SQL = "(d.status IN ('waiting','assigned') AND (d.plate_no IS NULL OR d.plate_no = '') AND d.duration_min IS NULL
        AND d.unload_now = 0 AND d.requested_arrival_at IS NOT NULL AND d.load_at >= CURDATE() - INTERVAL 7 DAY)";
    /** 상차 대기로 바뀐 뒤 30분이 지나도 완료가 안 됨 (12-21 사용자 요청, 목록 맨 위). 상차일 전에는 띄우지 않고 상차일 당일부터 (12-26 사용자) */
    public const STUCK_SQL = "(d.status = 'assigned' AND d.load_at < CURDATE() + INTERVAL 1 DAY AND COALESCE(d.assigned_at, d.updated_at, d.created_at) + INTERVAL 30 MINUTE < NOW())";
    /** 목록 맨 위로 올릴 배차 */
    public const TOP_SQL = '(' . self::NO_CAR_SQL . ' OR ' . self::STUCK_SQL . ')';
    /** 도착 예정이 하차 기한보다 늦음 */
    public const LATE_ETA_SQL = "(d.status = 'assigned' AND d.eta_at IS NOT NULL AND d.requested_arrival_at IS NOT NULL AND d.eta_at > " . self::DUE_SQL . ")";
    /** 인수증 누락은 하차 기한(없으면 상차일 끝)이 지난 완료 배차만 (고객사 안내를 보내 완료가 돼도 운송 전이면 안 셈) */
    public const POD_DUE_SQL = "COALESCE(" . self::DUE_SQL . ", DATE(d.load_at) + INTERVAL 86399 SECOND) < NOW()";

    private const LIST_SELECT = "SELECT d.*, c.name AS customer_name, ce.name AS center_name, ca.name AS carrier_name, ca.kind AS carrier_kind, hc.name AS haul_carrier_name,
            (SELECT CONCAT(cp.is_operator, '|', COALESCE(cp.carrier_roles, '-')) FROM partners cp WHERE cp.carrier_id = d.carrier_id ORDER BY cp.id LIMIT 1) AS carrier_class,
            (SELECT COUNT(*) FROM dispatch_charges x WHERE x.dispatch_id = d.id) AS charge_count,
            (SELECT GROUP_CONCAT(DISTINCT COALESCE(bp.short_name, bp.name, b.name, xc.name) ORDER BY x.id SEPARATOR ', ')
                FROM dispatch_charges x JOIN customers xc ON xc.id = x.customer_id
                LEFT JOIN billing_accounts b ON b.id = x.billing_account_id LEFT JOIN partners bp ON bp.id = b.bill_partner_id
                WHERE x.dispatch_id = d.id) AS billing_names,
            (SELECT COUNT(*) FROM dispatch_attachments a WHERE a.dispatch_id = d.id AND a.kind = 'pod') AS pod_count, (" . self::POD_DUE_SQL . ") AS pod_due, " . self::NO_CAR_SQL . " AS no_car, " . self::STUCK_SQL . " AS stuck,
            (SELECT COUNT(*) FROM dispatch_attachments a WHERE a.dispatch_id = d.id) AS attachment_count
        FROM dispatches d
        JOIN customers c ON c.id = d.customer_id
        LEFT JOIN centers ce ON ce.id = d.center_id
        LEFT JOIN carriers ca ON ca.id = d.carrier_id
        LEFT JOIN carriers hc ON hc.id = d.haul_carrier_id";

    public function index(Request $req): array
    {
        [$where, $params] = $this->filters($req);
        $statusCounts = [];
        foreach (Db::all("SELECT d.status, COUNT(*) n FROM dispatches d WHERE $where GROUP BY d.status", $params) as $r) {
            $statusCounts[$r['status']] = (int)$r['n'];
        }
        if ($status = $req->query('status')) {
            if ($status === 'delayed') {
                $where .= ' AND (' . self::NO_CAR_SQL . ' OR ' . self::STUCK_SQL . ' OR ' . self::LATE_ETA_SQL . ')';
            } elseif ($status === 'no_pod') {
                $where .= " AND d.status = 'delivered' AND " . self::POD_DUE_SQL . " AND NOT EXISTS (SELECT 1 FROM dispatch_attachments a WHERE a.dispatch_id = d.id AND a.kind = 'pod')";
            } else {
                $where .= ' AND d.status = ?';
                $params[] = $status;
            }
        }
        $limit = min(500, max(1, (int)$req->query('limit', 200)));
        // 지연 우려(차량 정보 없음)·완료 처리 필요 배차는 처리될 때까지 날짜·검색·탭 조건과 상관없이 늘 맨 위에 (12-21 사용자 요청). 볼 수 있는 범위(scope)는 그대로
        [$scope, $scopeParams] = $this->scopeWhere();
        $where = "(($where) OR ($scope AND " . self::TOP_SQL . '))';
        $params = array_merge($params, $scopeParams);
        $rows = Db::all(self::LIST_SELECT . " WHERE $where ORDER BY " . self::NO_CAR_SQL . " DESC, " . self::STUCK_SQL . " DESC, d.status = 'waiting' DESC, d.load_at DESC, d.id DESC LIMIT $limit", $params);
        return [
            'items' => array_map([$this, 'present'], $rows),
            'status_counts' => $statusCounts,
            // 소요 시간을 계산할 배차가 있으면 화면이 목록을 그린 뒤 한 번 요청함
            'need_minutes' => Auth::isInternal() && Auth::can('transport.dispatch.edit') && RouteController::enabled()
                && Db::value('SELECT 1 FROM dispatches d WHERE ' . self::NEED_MINUTES_SQL . ' LIMIT 1') !== null,
        ];
    }

    public function show(Request $req): array
    {
        $d = $this->find($req->id());
        $out = $this->present($d);
        $out['charges'] = $this->charges((int)$d['id']);
        $out['extras'] = self::presentExtras(self::extras((int)$d['id']));
        if (Auth::user()['role'] === 'customer') {
            $out['extras'] = $this->customerExtras((int)$d['id'], $out['extras']);
        }
        $out['attachments'] = AttachmentController::listFor((int)$d['id']);
        if (Auth::isInternal()) {
            $out['history'] = DispatchHistory::of($d);
        }
        $out['locked'] = $this->isClosed($d['load_at']);
        $out['rev'] = $this->rev((int)$d['id']);
        if (Auth::isInternal()) {
            $out['extras_mark'] = self::extrasMark((int)$d['id']);
        }
        return $out;
    }

    /** 저장 없이 분할 청구 금액만 미리 계산 (화면 실시간 표시용) */
    public function previewCharges(Request $req): array
    {
        $in = $req->input();
        $basis = (string)($in['split_basis'] ?? '');
        $r = ChargeCalculator::allocate($basis, (int)Input::int($in, 'sale_amount'), (array)($in['charges'] ?? []));
        return $r;
    }

    public function store(Request $req): array
    {
        $this->requireInternal();
        $in = $req->input();
        [$data, $charges] = $this->validate($in);
        $this->assertOpenMonth($data['load_at']);
        $extras = self::syncWaypointExtras([], $data);
        $data = self::withExtraSums($data, $extras);
        $saved = 0;
        $done = false;
        $id = Db::transaction(function () use ($data, $charges, $extras, $in, &$saved, &$done) {
            $saved = $this->saveCenterContacts($in);
            $data['dispatch_no'] = $this->nextNumber($data['load_at']);
            if ($data['status'] === 'assigned') {
                $data['assigned_at'] = date('Y-m-d H:i:s');
            }
            $data['created_by'] = Auth::id();
            $id = Db::insert('dispatches', $data);
            $this->saveCharges($id, $charges);
            self::saveExtras($id, $extras);
            // 이미 확정한 정산에 새 배차가 더해지는 것도 확정 후 수정과 같음 (12-27)
            $names = $this->confirmedNames($data + ['id' => $id]);
            $this->allowConfirmed($names, $data['load_at'], $in);
            Audit::log('transport', 'dispatch', $id, 'create', ['dispatch_no' => $data['dispatch_no'], 'sale' => $data['sale_amount'], 'purchase' => $data['purchase_amount']] + ($names ? ['confirmed_edit' => implode(', ', $names)] : []));
            $done = self::autoFinish($id, null);
            return $id;
        }, 3);
        return ['id' => $id, 'dispatch_no' => Db::value('SELECT dispatch_no FROM dispatches WHERE id = ?', [$id]), 'suggest_centers' => $this->suggestCenters($data), 'center_contacts_saved' => $saved, 'auto_done' => $done];
    }

    public function update(Request $req): array
    {
        $this->requireInternal();
        $before = $this->find($req->id());
        $this->assertOpenMonth($before['load_at']);
        $in = $this->keepCarrierInput($req->input(), $before);
        // 매입 권한이 없으면 가려진 협력사 운임도 저장돼 있던 그대로
        if (!Auth::can('transport.amount.purchase')) {
            $in['purchase_amount'] = $before['purchase_amount'];
            $in['purchase_rate_id'] = $before['purchase_rate_id'];
        }
        // 매출 권한이 없으면 화면에서 가려진 매출·청구 정보는 보낸 값과 상관없이 저장돼 있던 그대로
        if (!Auth::can('transport.amount.sale')) {
            $old = Db::all('SELECT customer_id, billing_account_id, pallets, weight_kg, cbm, amount FROM dispatch_charges WHERE dispatch_id = ? ORDER BY id', [$before['id']]);
            $in['billing_type'] = $before['billing_type'];
            $in['fault_reason'] = $before['fault_reason'];
            $in['fault_note'] = $before['fault_note'];
            $in['split_basis'] = $before['split_basis'] ?? '';
            $in['sale_amount'] = $before['sale_amount'];
            $in['charges'] = $before['split_basis'] !== null ? $old : [];
            $in['billing_account_id'] = $before['split_basis'] === null ? ($old[0]['billing_account_id'] ?? null) : null;
            unset($in['bill_partner_id']);
        }
        [$data, $charges] = $this->validate($in, $before);
        $this->assertOpenMonth($data['load_at']);
        $oldExtras = self::extras((int)$before['id']);
        $extras = $oldExtras;
        if ($before['billing_type'] === 'company_fault' && $data['billing_type'] !== 'company_fault') {
            // 당사 귀책 → 고객사 청구로 되돌리면 0원이 된 추가비 청구를 다시 기본값(협력사 지급 + 추가금액)으로
            $markup = self::extraMarkup();
            foreach ($extras as &$x) {
                if ((int)$x['sale_amount'] === 0 && (int)$x['purchase_amount'] > 0) {
                    $x['sale_amount'] = (int)$x['purchase_amount'] + $markup;
                }
            }
            unset($x);
        }
        $extras = self::syncWaypointExtras($extras, $data);
        $data = self::withExtraSums($data, $extras);
        $saved = 0;
        $done = false;
        $centerIn = $req->input();
        Db::transaction(function () use ($before, $data, $charges, $extras, $oldExtras, $centerIn, &$saved, &$done) {
            $id = (int)$before['id'];
            // 저장하는 사이에 협력사나 다른 직원이 먼저 저장했는지
            $now = Db::one('SELECT * FROM dispatches WHERE id = ? FOR UPDATE', [$id]);
            if (!$now || array_diff_assoc(array_map('strval', $now), array_map('strval', array_intersect_key($before, $now)))) {
                throw self::stale();
            }
            $confirmed = $this->confirmedNames($before); // 청구 라인을 바꾸기 전에 읽어야 원래 청구처의 확정을 알 수 있음
            $saved = $this->saveCenterContacts($centerIn);
            $oldCharges = $this->charges($id);
            $data['updated_by'] = Auth::id();
            $data['updated_at'] = date('Y-m-d H:i:s');
            if ($data['status'] === 'assigned' && $before['status'] !== 'assigned') {
                $data['assigned_at'] = $data['updated_at'];
            }
            Db::update('dispatches', $data, $id);
            $this->saveCharges($id, $charges);
            self::saveExtras($id, $extras);
            $diff = Audit::diff($before, $data);
            if (self::extraSig($oldExtras) !== self::extraSig($extras)) {
                $diff['extras'] = [self::extraSig($oldExtras), self::extraSig($extras)];
            }
            unset($diff['updated_at'], $diff['updated_by']);
            $newCharges = $this->charges($id);
            if ($this->chargeSig($oldCharges) !== $this->chargeSig($newCharges)) {
                $diff['charges'] = [$this->chargeSig($oldCharges), $this->chargeSig($newCharges)];
            }
            // 정산 확정 후 운임 수정 (12-22 사용자: 확정 후는 운임 수정 불가, 권한자만 수정 가능)
            // 정산에 들어가는 값(운임·청구 라인·추가비·거래처·상차월·청구 구분)이 바뀌었고 확정된 거래처가 걸려 있으면
            // transport.settlement.unconfirm 권한(확정 해제·확정 후 수정, 12-22 사용자: 대표·수석만)이 있는 직원만 저장, 아니면 되돌림(트랜잭션 취소)
            $monthMoved = substr((string)$before['load_at'], 0, 7) !== substr((string)$data['load_at'], 0, 7);
            $cancelMoved = ($before['status'] === 'cancelled') !== ($data['status'] === 'cancelled');
            if ($monthMoved || $cancelMoved || array_intersect_key($diff, array_flip(self::AMOUNT_KEYS))) {
                $after = array_merge($before, $data, ['id' => $id]);
                $names = array_values(array_unique(array_merge($confirmed, $this->confirmedNames($after))));
                if ($names) {
                    $this->allowConfirmed($names, $before['load_at'], $centerIn);
                    $diff['confirmed_edit'] = implode(', ', $names);
                }
            }
            if ($diff) {
                Audit::log('transport', 'dispatch', $id, 'update', $diff);
            }
            $done = self::autoFinish($id, $before);
        });
        return ['ok' => true, 'suggest_centers' => $this->suggestCenters($data), 'center_contacts_saved' => $saved, 'auto_done' => $done];
    }

    /**
     * 완료 조건 "차량등록시 자동완료" (12-30 사용자): 차량번호·기사명·기사 연락처가 모두 등록되면 완료로 바꿈. 저장한 뒤 같은 트랜잭션 안에서 부름.
     * 이미 갖춰져 있던 배차는 차량번호가 바뀔 때만 다시 완료 → [완료 되돌리기] 뒤 다른 칸을 고쳐도 되돌린 상태가 유지됨
     * @param array|null $before 저장하기 전의 배차 (새 배차는 null)
     */
    public static function autoFinish(int $id, ?array $before): bool
    {
        $d = Db::one('SELECT * FROM dispatches WHERE id = ? FOR UPDATE', [$id]);
        $ready = fn(array $x) => !empty($x['auto_done']) && trim((string)$x['plate_no']) !== '' && trim((string)$x['driver_name']) !== '' && trim((string)$x['driver_phone']) !== '';
        $plate = fn(array $x) => preg_replace('/\s+/u', '', (string)$x['plate_no']);
        if (!$d || !$ready($d) || !$d['carrier_id'] || !in_array($d['status'], ['waiting', 'assigned'], true)
            || ($before && $ready($before) && $plate($before) === $plate($d))) {
            return false;
        }
        $set = ['status' => 'delivered', 'updated_at' => date('Y-m-d H:i:s')];
        if ($d['carrier_submitted_at']) {
            $set['submission_checked_at'] = max($set['updated_at'], $d['carrier_submitted_at']); // 고객사에 알릴 것이 없으므로 "협력사 입력 도착" 알림에서도 뺌
        }
        Db::update('dispatches', $set, $id);
        Audit::log('transport', 'dispatch', $id, 'auto_done', ['status' => [$d['status'], 'delivered']]);
        return true;
    }

    /**
     * 배차 창에서 고친 등록 센터의 담당자·연락처를 센터 등록 정보에도 저장 (12-21 사용자 요청).
     * center_contacts: [{id, contact_name?, contact_phone?}]. 센터 수정 권한(master.edit)이 있을 때만, 바뀐 값만, 빈칸은 무시(센터 값을 지우지 않음)
     */
    private function saveCenterContacts(array $in): int
    {
        $list = is_array($in['center_contacts'] ?? null) ? $in['center_contacts'] : [];
        if (!$list || !Auth::can('master.edit')) {
            return 0;
        }
        $n = 0;
        foreach (array_slice($list, 0, 10) as $c) {
            $id = is_array($c) ? (int)($c['id'] ?? 0) : 0;
            $old = $id ? Db::one('SELECT id, contact_name, contact_phone FROM centers WHERE id = ?', [$id]) : null;
            if (!$old) {
                continue;
            }
            $set = [];
            foreach (['contact_name' => 50, 'contact_phone' => 30] as $k => $max) {
                $v = Input::str($c, $k, $max);
                if ($v !== null && $v !== '' && $v !== $old[$k]) {
                    $set[$k] = $v;
                }
            }
            if ($set) {
                Db::update('centers', $set, $id);
                $diff = [];
                foreach ($set as $k => $v) {
                    $diff[$k] = [$old[$k], $v];
                }
                Audit::log('core', 'center', $id, 'update', $diff + ['via' => 'dispatch']);
                $n++;
            }
        }
        return $n;
    }

    /** 같은 주소로 배차가 이만큼 쌓이면 센터 등록을 권함 (12-21 사용자 요청) */
    private const SUGGEST_CENTER_AT = 3;

    /**
     * 등록 센터가 아닌 상차지·하차지 주소가 배차에 SUGGEST_CENTER_AT 번 이상 나오면 센터로 등록하자고 알려 줄 목록.
     * 같은 주소(주소+상세)의 센터가 이미 있으면 뺌
     */
    private function suggestCenters(array $data): array
    {
        $out = [];
        foreach (['origin' => '상차지', 'destination' => '하차지'] as $k => $label) {
            $full = trim((string)($data["{$k}_address"] ?? ''));
            if ($full === '' || \App\Modules\Core\CenterController::idByName((string)$data[$k])) {
                continue;
            }
            $count = (int)Db::value("SELECT COUNT(*) FROM dispatches WHERE status <> 'cancelled' AND (origin_address = ? OR destination_address = ?)", [$full, $full]);
            if ($count < self::SUGGEST_CENTER_AT) {
                continue;
            }
            $key = Region::addressKey($full);
            foreach (Db::all("SELECT address, address_detail FROM centers WHERE address IS NOT NULL AND address <> ''") as $c) {
                if (Region::addressKey(trim($c['address'] . ' ' . $c['address_detail'])) === $key) {
                    continue 2;
                }
            }
            $p = $k === 'origin' ? 'origin_' : 'dest_';
            $out[] = [
                'side' => $label, 'name' => $data[$k], 'address' => $full, 'count' => $count,
                'contact_name' => $data["{$k}_contact_name"] ?? null, 'contact_phone' => $data["{$k}_contact_phone"] ?? null,
                'sido' => $data[$p . 'sido'] ?? null, 'sigungu' => $data[$p . 'sigungu'] ?? null, 'dong' => $data[$p . 'dong'] ?? null,
            ];
        }
        return $out;
    }

    /** 상태만 빠르게 변경 (앱 / 목록에서) */
    public function updateStatus(Request $req): array
    {
        $d = $this->find($req->id());
        $status = (string)$req->get('status');
        if (!isset(self::STATUSES[$status])) {
            throw HttpException::validation(['status' => '상태가 올바르지 않습니다.']);
        }
        // 협력사는 자기 배차의 완료만 바꿀 수 있음. 고객사 계정은 보기만 (12-29)
        if (!Auth::isInternal() && ($status !== 'delivered' || Auth::user()['role'] !== 'carrier')) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        if (Auth::isInternal() && !Auth::can('transport.dispatch.edit')) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        $this->assertOpenMonth($d['load_at']);
        // 취소·되돌리기는 정산 금액이 바뀜: 확정된 고객사·수송사가 걸려 있으면 확정을 먼저 풀어야 함
        if (($status === 'cancelled') !== ($d['status'] === 'cancelled')) {
            $this->assertNotConfirmed($d);
        }
        if ($status !== 'waiting' && $status !== 'cancelled' && !$d['carrier_id']) {
            throw HttpException::validation(['status' => '수송사를 먼저 배정하세요.']);
        }
        $data = ['status' => $status, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')];
        if ($status === 'assigned' && $d['status'] !== 'assigned') {
            $data['assigned_at'] = $data['updated_at'];
        }
        if ($status === 'delivered') {
            // 실제 도착은 적어 준 경우만 (완료 처리 시각을 도착으로 남기지 않음)
            if ($at = Input::datetime($req->input(), 'arrived_at')) {
                $data['arrived_at'] = $at;
            }
        }
        if ($eta = Input::datetime($req->input(), 'eta_at')) {
            $data['eta_at'] = $eta;
        }
        Db::update('dispatches', $data, (int)$d['id']);
        Audit::log('transport', 'dispatch', (int)$d['id'], 'status', Audit::diff($d, array_diff_key($data, ['updated_by' => 1, 'updated_at' => 1])));
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        $d = $this->find($req->id());
        $this->assertOpenMonth($d['load_at']);
        if ($d['status'] !== 'cancelled') {
            $this->assertNotConfirmed($d);
        }
        $files = AttachmentController::filesOf((int)$d['id']);
        Db::transaction(function () use ($d) {
            Db::query('DELETE FROM dispatches WHERE id = ?', [$d['id']]);
            Audit::log('transport', 'dispatch', (int)$d['id'], 'delete', ['dispatch_no' => $d['dispatch_no'], 'customer_id' => $d['customer_id'], 'sale' => $d['sale_amount'], 'purchase' => $d['purchase_amount']]);
        });
        AttachmentController::deleteFiles($files); // DB에서 지워진 것이 확실한 뒤에
        return ['ok' => true];
    }

    // ───────────────────────── 내부 도우미 ─────────────────────────

    /** 조회 권한 범위까지 확인한 배차 1건 */
    public function find(int $id): array
    {
        [$where, $params] = $this->scopeWhere();
        $params[] = $id;
        $d = Db::one(self::LIST_SELECT . " WHERE $where AND d.id = ?", $params);
        if (!$d) {
            throw new HttpException(404, '배차가 없거나 볼 수 없습니다.');
        }
        return $d;
    }

    private function scopeWhere(): array
    {
        $scope = Auth::scope();
        if ($scope === null) {
            return ['1=1', []];
        }
        [$type, $pid] = $scope;
        if ($type === 'carrier') {
            return ['d.carrier_id = ?', [$pid]];
        }
        // 고객사 계정: 자기가 고객사이거나 청구처(거래처)인 건
        return ["d.billing_type = 'customer' AND (d.customer_id = ? OR EXISTS (SELECT 1 FROM dispatch_charges x WHERE x.dispatch_id = d.id AND (x.customer_id = ? OR "
            . self::BILLED_TO . ')))', [$pid, $pid, $pid]];
    }

    private function filters(Request $req): array
    {
        [$where, $params] = $this->scopeWhere();
        if ($date = $req->query('date')) {
            $where .= ' AND d.load_at >= ? AND d.load_at < ? + INTERVAL 1 DAY';
            array_push($params, $date, $date);
        } else {
            if ($from = $req->query('from')) {
                $where .= ' AND d.load_at >= ?';
                $params[] = $from;
            }
            if ($to = $req->query('to')) {
                $where .= ' AND d.load_at < ? + INTERVAL 1 DAY';
                $params[] = $to;
            }
        }
        foreach (['center_id', 'carrier_id'] as $f) {
            if ($v = $req->query($f)) {
                $where .= " AND d.$f = ?";
                $params[] = (int)$v;
            }
        }
        if ($v = $req->query('customer_id')) {
            $where .= ' AND (d.customer_id = ? OR EXISTS (SELECT 1 FROM dispatch_charges x WHERE x.dispatch_id = d.id AND x.customer_id = ?))';
            array_push($params, (int)$v, (int)$v);
        }
        // 조회 칸에 적은 글자가 든 배차 (12-23 사용자: 목록에서 고르지 않고 적어서 찾기, 비우면 전체)
        if (($v = trim((string)$req->query('center_q'))) !== '') {
            $where .= ' AND (d.center_id IN (SELECT ce.id FROM centers ce WHERE ce.name LIKE ?) OR d.origin LIKE ? OR d.destination LIKE ? OR d.waypoints LIKE ?)';
            array_push($params, ...array_fill(0, 4, "%$v%"));
        }
        // 고객사·수송사 이름(약칭·상호명). 외부 계정은 이 칸이 없고, 가려진 약칭을 알아낼 수 있어 받지 않음
        if (Auth::isInternal()) {
            if (($v = trim((string)$req->query('customer_q'))) !== '') {
                $ids = 'SELECT pa.customer_id FROM partners pa WHERE pa.customer_id IS NOT NULL AND (pa.name LIKE ? OR pa.short_name LIKE ?) UNION SELECT cu.id FROM customers cu WHERE cu.name LIKE ?';
                $where .= " AND (d.customer_id IN ($ids) OR EXISTS (SELECT 1 FROM dispatch_charges x WHERE x.dispatch_id = d.id AND x.customer_id IN ($ids)))";
                array_push($params, ...array_fill(0, 6, "%$v%"));
            }
            if (($v = trim((string)$req->query('carrier_q'))) !== '') {
                $ids = 'SELECT pa.carrier_id FROM partners pa WHERE pa.carrier_id IS NOT NULL AND (pa.name LIKE ? OR pa.short_name LIKE ?) UNION SELECT cr.id FROM carriers cr WHERE cr.name LIKE ?';
                // 수송협력사는 볼 수 있는 직원만 (못 보는 직원이 조회로 알아내지 않게)
                $haul = self::canHaul();
                $where .= " AND (d.carrier_id IN ($ids)" . ($haul ? " OR d.haul_carrier_id IN ($ids)" : '') . ')';
                array_push($params, ...array_fill(0, $haul ? 6 : 3, "%$v%"));
            }
        }
        if ($v = $req->query('billing_type')) {
            $where .= ' AND d.billing_type = ?';
            $params[] = $v;
        }
        if ($q = $req->query('q')) {
            $or = 'd.dispatch_no LIKE ? OR d.origin LIKE ? OR d.destination LIKE ? OR d.waypoints LIKE ? OR d.plate_no LIKE ? OR d.driver_name LIKE ?'
                . ' OR d.origin_address LIKE ? OR d.destination_address LIKE ? OR d.waypoint_addresses LIKE ?';
            $n = 9;
            // 직원은 거래처 이름(상호명·약칭)으로도 찾음: 고객사(합적 고객사 포함), 협력사, 센터의 운영사.
            // 외부 계정은 가려진 이름을 검색으로 알아낼 수 있어 제외
            if (Auth::isInternal()) {
                $or .= ' OR d.customer_id IN (SELECT pa.customer_id FROM partners pa WHERE pa.customer_id IS NOT NULL AND (pa.name LIKE ? OR pa.short_name LIKE ?))'
                    . ' OR EXISTS (SELECT 1 FROM dispatch_charges x JOIN partners pa ON pa.customer_id = x.customer_id WHERE x.dispatch_id = d.id AND (pa.name LIKE ? OR pa.short_name LIKE ?))'
                    . ' OR d.carrier_id IN (SELECT pa.carrier_id FROM partners pa WHERE pa.carrier_id IS NOT NULL AND (pa.name LIKE ? OR pa.short_name LIKE ?))'
                    . ' OR d.center_id IN (SELECT ce.id FROM centers ce JOIN partners pa ON pa.id = ce.operator_id WHERE pa.name LIKE ? OR pa.short_name LIKE ?)';
                $n += 8;
            }
            $where .= " AND ($or)";
            array_push($params, ...array_fill(0, $n, "%$q%"));
        }
        return [$where, $params];
    }

    /** 경유지 목록(배열 또는 줄바꿈 글자) → 빈 줄을 뺀 배열 */
    /** 요청서·입력 링크를 받는 협력사: 수송협력사가 있으면 수송협력사(실제 운송, 12-21 사용자 결정), 없으면 1차 협력사 */
    public static function linkCarrierId(array $d): ?int
    {
        return !empty($d['haul_carrier_id']) ? (int)$d['haul_carrier_id'] : (!empty($d['carrier_id']) ? (int)$d['carrier_id'] : null);
    }

    /** 받는 협력사에게 보여 줄 운임: 수송협력사면 수송 운임, 1차 협력사면 1차 단가 */
    public static function linkAmount(array $d): ?int
    {
        $v = !empty($d['haul_carrier_id']) ? ($d['haul_amount'] ?? null) : ($d['purchase_amount'] ?? null);
        return $v !== null && (int)$v > 0 ? (int)$v : null;
    }

    private static function canHaul(): bool
    {
        return Auth::can('transport.amount.purchase') && Auth::isInternal();
    }

    public static function waypointList($v): array
    {
        $out = [];
        foreach (is_array($v) ? $v : explode("\n", (string)$v) as $w) {
            $w = is_scalar($w) ? mb_substr(trim((string)preg_replace('/\s+/u', ' ', (string)$w)), 0, 150) : '';
            if ($w !== '') {
                $out[] = $w;
            }
        }
        if (count($out) > 5) {
            throw HttpException::validation(['waypoints' => '경유지는 5곳까지 넣을 수 있습니다.'], '경유지는 5곳까지 넣을 수 있습니다.');
        }
        return $out;
    }

    /** 경유지 이름 순서대로 [['name'=>, 'phone'=>], ...]. 저장 값은 줄마다 "이름<TAB>연락처" */
    public static function waypointContacts($names, $contacts): array
    {
        $names = is_array($names) ? array_values($names) : explode("\n", (string)$names);
        $contacts = is_array($contacts) ? array_values($contacts) : explode("\n", (string)$contacts);
        $clean = fn($v, $len) => is_scalar($v) ? mb_substr(trim((string)preg_replace('/\s+/u', ' ', (string)$v)), 0, $len) : '';
        $out = [];
        foreach ($names as $i => $n) {
            if (!is_scalar($n) || trim((string)$n) === '') {
                continue;
            }
            $c = $contacts[$i] ?? '';
            [$name, $phone] = is_array($c) ? [$c['name'] ?? '', $c['phone'] ?? ''] : array_pad(explode("\t", is_scalar($c) ? (string)$c : ''), 2, '');
            $out[] = ['name' => $clean($name, 50), 'phone' => $clean($phone, 30)];
        }
        return $out;
    }

    /** 경유지마다 짝이 되는 주소 목록 (없으면 빈 글자). 이름이 빈 줄은 waypointList 와 똑같이 뺌 */
    public static function waypointAddresses($names, $addresses): array
    {
        $names = is_array($names) ? array_values($names) : explode("\n", (string)$names);
        $addresses = is_array($addresses) ? array_values($addresses) : explode("\n", (string)$addresses);
        $out = [];
        foreach ($names as $i => $n) {
            if (!is_scalar($n) || trim((string)$n) === '') {
                continue;
            }
            $a = $addresses[$i] ?? '';
            $out[] = is_scalar($a) ? mb_substr(trim((string)preg_replace('/\s+/u', ' ', (string)$a)), 0, 200) : '';
        }
        return $out;
    }

    /** 안내 문구용: 등록 센터가 아닌 곳은 센터명 칸에 지역만 있으므로 전체 주소를 붙임 */
    /** 현장 담당자·연락처 한 줄 (없으면 '') */
    public static function contactText(?string $name, ?string $phone): string
    {
        return trim(trim((string)$name) . ' ' . trim((string)$phone));
    }

    public static function placeText(?string $name, ?string $address): string
    {
        $name = (string)$name;
        $address = (string)$address;
        if ($address === '') {
            return $name;
        }
        return str_starts_with($address, $name) ? $address : "$name ($address)";
    }

    /** 권한에 따라 금액·내부 정보를 가린 응답 */
    private function present(array $d): array
    {
        $canSale = Auth::can('transport.amount.sale');
        $canBuy = Auth::can('transport.amount.purchase');
        foreach (['id', 'center_id', 'customer_id', 'carrier_id', 'vehicle_id', 'charge_count', 'pod_count', 'attachment_count'] as $k) {
            $d[$k] = $d[$k] === null ? null : (int)$d[$k];
        }
        foreach (['sale_amount', 'purchase_amount'] as $k) {
            $d[$k] = (int)$d[$k];
        }
        $d['status_label'] = self::STATUSES[$d['status']] ?? $d['status'];
        $d['waypoint_contacts'] = self::waypointContacts($d['waypoints'] ?? '', $d['waypoint_contacts'] ?? '');
        $d['waypoint_addresses'] = self::waypointAddresses($d['waypoints'] ?? '', $d['waypoint_addresses'] ?? '');
        $d['waypoints'] = self::waypointList($d['waypoints'] ?? '');
        $d['is_split'] = $d['split_basis'] !== null;
        $d['pod_missing'] = $d['status'] === 'delivered' && $d['pod_count'] === 0 && !empty($d['pod_due']);
        $d['load_now'] = (int)($d['load_now'] ?? 0);
        $d['auto_done'] = (int)($d['auto_done'] ?? 0);
        $d['unload_now'] = (int)($d['unload_now'] ?? 0);
        // 즉시 하차는 그 날 안에만 도착하면 됨
        $due = $d['requested_arrival_at'] && $d['unload_now'] ? substr($d['requested_arrival_at'], 0, 10) . ' 23:59:59' : $d['requested_arrival_at'];
        $d['no_car'] = !empty($d['no_car']);
        $d['stuck'] = !empty($d['stuck']);
        $d['late_risk'] = in_array($d['status'], ['assigned', 'in_transit'], true)
            && $d['eta_at'] && $due && $d['eta_at'] > $due;
        $d['extra_sale'] = (int)($d['extra_sale'] ?? 0);
        $d['extra_purchase'] = (int)($d['extra_purchase'] ?? 0);
        $d['margin'] = $canSale && $canBuy ? ($d['sale_amount'] + $d['extra_sale']) - ($d['purchase_amount'] + $d['extra_purchase']) : null;
        if (!$canSale) {
            $d['extra_sale'] = null;
        }
        if (!$canBuy) {
            $d['extra_purchase'] = null;
        }
        if (!$canSale) {
            $d['sale_amount'] = null;
        }
        // 청구처명은 매출을 볼 수 있는 내부 직원에게만
        if (!$canSale || !Auth::isInternal()) {
            unset($d['billing_names']);
        }
        $d['target_amount'] = isset($d['target_amount']) ? (int)$d['target_amount'] : null;
        if (!$canSale || !Auth::isInternal()) {
            unset($d['target_amount']);
        }
        if (!$canBuy) {
            $d['purchase_amount'] = null;
        }
        // 수송협력사·수송 운임: 매입 권한이 있는 내부 직원만
        $d['haul_amount'] = isset($d['haul_amount']) ? (int)$d['haul_amount'] : null;
        if (!$canBuy || !Auth::isInternal()) {
            unset($d['haul_carrier_id'], $d['haul_carrier_name'], $d['haul_amount']);
        }
        if (!Auth::isInternal()) {
            // 약칭은 내부에서만 (12-23 사용자)
            $d['customer_name'] = PartnerController::official('customer', $d['customer_id'], $d['customer_name'] ?? null);
            $d['carrier_name'] = PartnerController::official('carrier', $d['carrier_id'], $d['carrier_name'] ?? null);
            unset($d['carrier_class'], $d['auto_done'], $d['fault_note'], $d['vehicle_note'], $d['carrier_note'], $d['purpose'], $d['memo'], $d['created_by'], $d['updated_by']);
            if (Auth::user()['role'] === 'customer') {
                unset($d['fault_reason'], $d['carrier_name'], $d['carrier_id']);
                // 고객사는 자기 몫의 청구액만
                [$mine, $ratios] = $this->customerPart($d['id']);
                $d['sale_amount'] = $canSale ? array_sum(array_column($mine, 'amount')) : null;
                // 추가비도 자기 몫만 (12-29: 합적 배차에서 다른 고객사 몫까지 보였음)
                $d['extra_sale'] = $canSale ? self::partOf((int)$d['extra_sale'], $mine, $ratios) : null;
                // 합적의 대표 고객사가 남이면 그 이름 대신 자기 몫의 고객사
                if ($mine && !in_array($d['customer_id'], array_column($mine, 'customer_id'), true)) {
                    $d['customer_id'] = $mine[0]['customer_id'];
                    $d['customer_name'] = PartnerController::official('customer', $d['customer_id'], $mine[0]['name']);
                }
            }
        }
        return $d;
    }

    /** 고객사 계정에 보이는 청구 줄(자기 고객사이거나 자기가 청구처)과 배차 전체의 비율 @return array{0:array,1:array<int,float>} */
    private function customerPart(int $dispatchId): array
    {
        $pid = (int)Auth::user()['partner_id'];
        $mine = $ratios = [];
        foreach (Db::all('SELECT x.id, x.customer_id, x.amount, x.ratio, c.name, (x.customer_id = ? OR ' . self::BILLED_TO . ') AS mine
                          FROM dispatch_charges x JOIN customers c ON c.id = x.customer_id WHERE x.dispatch_id = ? ORDER BY x.id', [$pid, $pid, $dispatchId]) as $x) {
            $ratios[(int)$x['id']] = (float)$x['ratio'];
            if ($x['mine']) {
                $mine[] = ['id' => (int)$x['id'], 'customer_id' => (int)$x['customer_id'], 'amount' => (int)$x['amount'], 'name' => $x['name']];
            }
        }
        return [$mine, $ratios];
    }

    private static function partOf(int $total, array $mine, array $ratios): int
    {
        return array_sum(array_intersect_key(ChargeCalculator::share($total, $ratios), array_flip(array_column($mine, 'id'))));
    }

    /** 추가비 줄의 청구 금액을 고객사 계정 몫으로. 원 단위 차액은 마지막 줄에 붙여 합계(extra_sale)와 맞춤 */
    private function customerExtras(int $dispatchId, array $rows): array
    {
        [$mine, $ratios] = $this->customerPart($dispatchId);
        $left = self::partOf(array_sum(array_column($rows, 'sale_amount')), $mine, $ratios);
        foreach ($rows as $i => &$x) {
            if ($x['sale_amount'] !== null) {
                $x['sale_amount'] = $i === count($rows) - 1 ? $left : self::partOf($x['sale_amount'], $mine, $ratios);
                $left -= $x['sale_amount'];
            }
        }
        unset($x);
        return $rows;
    }

    private function charges(int $dispatchId): array
    {
        $rows = Db::all(
            'SELECT x.*, c.name AS customer_name, COALESCE(COALESCE(bp.short_name, bp.name), b.name) AS billing_name, bp.name AS bill_name, b.bill_partner_id, bp.customer_id AS bill_customer_id
             FROM dispatch_charges x
             JOIN customers c ON c.id = x.customer_id LEFT JOIN billing_accounts b ON b.id = x.billing_account_id
             LEFT JOIN partners bp ON bp.id = b.bill_partner_id
             WHERE x.dispatch_id = ? ORDER BY x.id',
            [$dispatchId]
        );
        $scope = Auth::scope();
        if ($scope && $scope[0] === 'customer') {
            $rows = array_values(array_filter($rows, fn($r) => (int)$r['customer_id'] === $scope[1] || (int)$r['bill_customer_id'] === $scope[1]));
        }
        // 매출 권한이 없는 직원(임시직 등): 합적 금액·청구처는 가림
        $hide = Auth::isInternal() && !Auth::can('transport.amount.sale');
        foreach ($rows as &$r) {
            if ($scope) { // 외부 계정에는 약칭 대신 상호명
                $r['customer_name'] = PartnerController::official('customer', $r['customer_id'], $r['customer_name']);
                $r['billing_name'] = $r['bill_name'] ?? $r['billing_name'];
            }
            unset($r['bill_customer_id'], $r['bill_name']);
            if ($hide) {
                $r['amount'] = null;
                $r['billing_name'] = $r['billing_account_id'] = $r['bill_partner_id'] = null;
            }
        }
        unset($r);
        if ($scope && $scope[0] === 'carrier') {
            return [];
        }
        return $rows;
    }

    private function chargeSig(array $charges): string
    {
        return implode(' / ', array_map(fn($c) => ($c['customer_name'] ?? $c['customer_id']) . (($c['billing_name'] ?? null) && $c['billing_name'] !== ($c['customer_name'] ?? null) ? "(청구처 {$c['billing_name']})" : '') . ' ' . number_format((int)$c['amount']), $charges));
    }

    // ---- 추가비 (경유비·회차비·대기비 등) ----

    /** 배차 관리 목록·배차 창의 [추가비] 창에서 저장 (배차 저장 없이) */
    public function saveExtrasOnly(Request $req): array
    {
        $this->requireInternal();
        $d = $this->find($req->id());
        $this->assertOpenMonth($d['load_at']);
        // 추가비는 정산 금액이 바뀜: 확정된 거래처가 걸려 있으면 확정 해제 권한자(대표·수석)만 (12-22 사용자)
        $confirmedEdit = $this->confirmedNames($d);
        $in = $req->input();
        $this->allowConfirmed($confirmedEdit, $d['load_at'], $in);
        $old = self::extras((int)$d['id']);
        $extras = self::extrasFrom($in, $old, $d);
        $sums = self::withExtraSums([], $extras);
        Db::transaction(function () use ($d, $extras, $old, $sums, $confirmedEdit, $in) {
            Db::value('SELECT id FROM dispatches WHERE id = ? FOR UPDATE', [$d['id']]);
            // 창을 연 뒤에 다른 직원이 추가비를 먼저 고쳤으면 지우지 않고 알림 (12-29)
            if (isset($in['extras_mark']) && $in['extras_mark'] !== self::extrasMark((int)$d['id'])) {
                throw self::stale();
            }
            self::saveExtras((int)$d['id'], $extras);
            Db::update('dispatches', $sums + ['updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$d['id']);
            if (self::extraSig($old) !== self::extraSig($extras)) {
                Audit::log('transport', 'dispatch', (int)$d['id'], 'update', ['extras' => [self::extraSig($old), self::extraSig($extras)]] + ($confirmedEdit ? ['confirmed_edit' => implode(', ', $confirmedEdit)] : []));
            }
        });
        return ['ok' => true, 'extras' => self::presentExtras(self::extras((int)$d['id'])), 'rev' => $this->rev((int)$d['id']), 'extras_mark' => self::extrasMark((int)$d['id'])];
    }

    public static function extras(int $dispatchId): array
    {
        return Db::all('SELECT id, kind, waypoint, sale_amount, purchase_amount, haul_amount, note FROM dispatch_extras WHERE dispatch_id = ? ORDER BY sort, id', [$dispatchId]);
    }

    /** 권한에 맞게 금액을 가림: 고객사 청구=매출 권한, 협력사 지급=매입 권한, 수송협력사=매입 권한 내부 직원 */
    public static function presentExtras(array $rows): array
    {
        $sale = Auth::can('transport.amount.sale');
        $buy = Auth::can('transport.amount.purchase');
        $role = Auth::user()['role'] ?? '';
        return array_map(function ($x) use ($sale, $buy, $role) {
            $x = ['id' => (int)$x['id'], 'kind' => $x['kind'], 'waypoint' => $x['waypoint'] ?? null, 'sale_amount' => (int)$x['sale_amount'], 'purchase_amount' => (int)$x['purchase_amount'],
                'haul_amount' => $x['haul_amount'] !== null ? (int)$x['haul_amount'] : null, 'note' => $x['note']];
            if (!$sale || $role === 'carrier') {
                $x['sale_amount'] = null;
            }
            if (!$buy || $role === 'customer') {
                $x['purchase_amount'] = null;
            }
            if (!$buy || !Auth::isInternal()) {
                $x['haul_amount'] = null;
            }
            if (!Auth::isInternal()) {
                $x['note'] = null;
            }
            return $x;
        }, $rows);
    }

    /**
     * 화면에서 온 추가비 줄. 안 보내면(예전 화면) 저장된 그대로.
     * 권한이 없어 가려진 금액은 같은 줄(id)의 저장된 값을 유지. 당사 귀책 배차는 고객사 청구 0
     */
    private static function extrasFrom(array $in, array $old, array $data): array
    {
        if (!array_key_exists('extras', $in) || !is_array($in['extras'])) {
            $rows = $old;
        } else {
            $sale = Auth::can('transport.amount.sale');
            $buy = Auth::can('transport.amount.purchase');
            $byId = [];
            foreach ($old as $o) {
                $byId[(int)$o['id']] = $o;
            }
            $amt = fn($v) => max(0, (int)preg_replace('/[^\d]/', '', (string)($v ?? '')));
            $rows = [];
            $errors = [];
            foreach (array_slice($in['extras'], 0, 20) as $i => $x) {
                if (!is_array($x)) {
                    continue;
                }
                $kind = trim((string)($x['kind'] ?? ''));
                $prev = $byId[(int)($x['id'] ?? 0)] ?? null;
                $row = [
                    'kind' => mb_substr($kind, 0, 30),
                    'waypoint' => $prev['waypoint'] ?? null,
                    'sale_amount' => $sale ? $amt($x['sale_amount'] ?? 0) : (int)($prev['sale_amount'] ?? 0),
                    'purchase_amount' => $buy ? $amt($x['purchase_amount'] ?? 0) : (int)($prev['purchase_amount'] ?? 0),
                    'haul_amount' => $buy && Auth::isInternal() ? (($h = $amt($x['haul_amount'] ?? 0)) > 0 ? $h : null) : ($prev['haul_amount'] ?? null),
                    'note' => ($n = trim((string)($x['note'] ?? ''))) !== '' ? mb_substr($n, 0, 200) : null,
                ];
                if ($row['kind'] === '' && !$row['sale_amount'] && !$row['purchase_amount'] && !$row['haul_amount'] && !$row['note']) {
                    continue; // 빈 줄
                }
                if ($row['kind'] === '') {
                    $errors['extras'] = '추가비 항목을 골라 주세요.';
                }
                $rows[] = $row;
            }
            if ($errors) {
                throw HttpException::validation($errors);
            }
        }
        return self::syncWaypointExtras($rows, $data);
    }

    /**
     * 경유비: 경유지 1곳마다 경유비 한 줄 (12-22 사용자). 경유지를 빼면 그 줄도 없어지고, 남은 경유지의 금액은 그대로.
     * 당사 귀책 배차는 고객사 청구 0
     */
    private static function syncWaypointExtras(array $rows, array $data): array
    {
        $wps = self::waypointList($data['waypoints'] ?? '');
        $byWp = [];
        $other = [];
        foreach ($rows as $r) {
            if (!empty($r['waypoint'])) {
                $byWp[$r['waypoint']][] = $r; // 같은 이름 경유지가 여러 번이면 순서대로 하나씩
            } else {
                $other[] = $r;
            }
        }
        $out = [];
        foreach ($wps as $i => $w) {
            if (!empty($byWp[$w])) {
                $out[] = array_shift($byWp[$w]);
                continue;
            }
            $fee = self::viaFee($data, $i);
            $out[] = ['kind' => '경유비', 'waypoint' => $w, 'sale_amount' => $fee['sale'], 'purchase_amount' => $fee['purchase'], 'haul_amount' => $fee['haul'], 'note' => null];
        }
        $rows = array_merge($out, $other);
        if (($data['billing_type'] ?? '') === 'company_fault') {
            foreach ($rows as &$r) {
                $r['sale_amount'] = 0; // 당사 귀책: 고객사에 청구하지 않음
            }
            unset($r);
        }
        return $rows;
    }

    /**
     * 새 경유지의 경유비 기본값 (12-22 사용자): 경유지와 바로 앞 지점(상차지 또는 앞 경유지)의 시도로 구분
     * 둘 다 수도권이면 같은 시도 = 수도권 동일권역, 다른 시도 = 수도권 타권역 / 그 밖은 지방 동일권역·지방 타권역.
     * 금액은 배차 기준정보 "기본 경유비"에서 고침
     */
    /** 추가비 고객사 청구(목표가) = 협력사 지급 + 이 금액 (12-22 사용자, 기준정보 "고객사 청구 추가금액", 기본 1만 원) */
    public static function extraMarkup(): int
    {
        $v = Db::value("SELECT via_fee FROM transport_options WHERE kind = 'via' AND name = '고객사 청구 추가금액' AND active = 1");
        return $v === null || $v === false ? 10000 : (int)$v;
    }

    private static function viaFee(array $data, int $i): array
    {
        $addrs = self::waypointAddresses($data['waypoints'] ?? '', $data['waypoint_addresses'] ?? '');
        $names = self::waypointList($data['waypoints'] ?? '');
        $here = Region::parse($addrs[$i] ?? $names[$i] ?? '')[0];
        $prev = $i === 0 ? ($data['origin_sido'] ?? null) ?: Region::parse($data['origin_address'] ?? $data['origin'] ?? '')[0]
            : Region::parse($addrs[$i - 1] ?? $names[$i - 1] ?? '')[0];
        if (!$here || !$prev) {
            return ['sale' => 0, 'purchase' => 0, 'haul' => null]; // 주소를 몰라 구분할 수 없으면 빈칸 → 직접 입력
        }
        $metro = ['서울', '경기', '인천'];
        $name = (in_array($here, $metro, true) && in_array($prev, $metro, true) ? '수도권 ' : '지방 ') . ($here === $prev ? '동일권역' : '타권역');
        $fee = (int)Db::value("SELECT via_fee FROM transport_options WHERE kind = 'via' AND name = ? AND active = 1", [$name]);
        // 기준 금액 = 협력사 지급. 1차 협력사는 그대로 넘기고(수송협력사도 같은 금액), 고객사 청구는 1만 원 더함 (12-22 사용자)
        return ['sale' => $fee ? $fee + self::extraMarkup() : 0, 'purchase' => $fee, 'haul' => $fee && !empty($data['haul_carrier_id']) ? $fee : null];
    }

    private static function withExtraSums(array $data, array $extras): array
    {
        $data['extra_sale'] = array_sum(array_map(fn($x) => (int)$x['sale_amount'], $extras));
        $data['extra_purchase'] = array_sum(array_map(fn($x) => (int)$x['purchase_amount'], $extras));
        return $data;
    }

    private static function saveExtras(int $dispatchId, array $extras): void
    {
        Db::query('DELETE FROM dispatch_extras WHERE dispatch_id = ?', [$dispatchId]);
        foreach (array_values($extras) as $i => $x) {
            Db::insert('dispatch_extras', [
                'dispatch_id' => $dispatchId, 'kind' => $x['kind'], 'waypoint' => $x['waypoint'] ?? null, 'sale_amount' => (int)$x['sale_amount'],
                'purchase_amount' => (int)$x['purchase_amount'], 'haul_amount' => $x['haul_amount'], 'note' => $x['note'], 'sort' => $i,
            ]);
        }
    }

    /** 추가비 창을 연 때와 저장할 때가 같은지 보는 표시 */
    private static function extrasMark(int $id): string
    {
        return md5(json_encode(self::extras($id)));
    }

    private static function extraSig(array $rows): string
    {
        return implode(' / ', array_map(fn($x) => $x['kind'] . (!empty($x['waypoint']) ? "({$x['waypoint']})" : '') . ' ' . number_format((int)$x['sale_amount']) . '·' . number_format((int)$x['purchase_amount']), $rows)) ?: '없음';
    }

    private function saveCharges(int $dispatchId, array $charges): void
    {
        Db::query('DELETE FROM dispatch_charges WHERE dispatch_id = ?', [$dispatchId]);
        foreach ($charges as $c) {
            Db::insert('dispatch_charges', [
                'dispatch_id' => $dispatchId,
                'customer_id' => $c['customer_id'],
                'billing_account_id' => $c['billing_account_id'],
                'pallets' => $c['pallets'] ?? null,
                'weight_kg' => $c['weight_kg'] ?? null,
                'cbm' => $c['cbm'] ?? null,
                'ratio' => $c['ratio'] ?? 1,
                'amount' => $c['amount'],
            ]);
        }
    }

    private function nextNumber(string $loadAt): string
    {
        $prefix = 'TR-' . date('ymd', strtotime($loadAt)) . '-';
        $day = date('Y-m-d', strtotime($loadAt));
        $max = (int)Db::value('SELECT MAX(CAST(SUBSTRING(dispatch_no, ?) AS UNSIGNED)) FROM dispatches WHERE dispatch_no LIKE ?', [strlen($prefix) + 1, $prefix . '%']);
        // 그 날의 줄 하나만 잠가 차례로 받음. 지운 배차의 번호도 다시 쓰지 않음 (12-29)
        Db::query('INSERT INTO dispatch_numbers (day, last) VALUES (?, ?) ON DUPLICATE KEY UPDATE last = GREATEST(last, ?) + 1', [$day, $max + 1, $max]);
        $seq = (int)Db::value('SELECT last FROM dispatch_numbers WHERE day = ?', [$day]);
        return $prefix . str_pad((string)$seq, 3, '0', STR_PAD_LEFT);
    }

    private function requireInternal(): void
    {
        if (!Auth::isInternal() || !Auth::can('transport.dispatch.edit')) {
            throw new HttpException(403, '권한이 없습니다.');
        }
    }

    public function isClosed(string $loadAt): bool
    {
        return (bool)Db::value('SELECT ym FROM settlement_closings WHERE ym = ?', [substr($loadAt, 0, 7)]);
    }

    /** 바뀌면 정산 금액이 달라지는 배차 값 (+ 청구 라인 charges, 추가비 extras) */
    private const AMOUNT_KEYS = ['sale_amount', 'purchase_amount', 'haul_amount', 'extra_sale', 'extra_purchase', 'billing_type', 'split_basis',
        'customer_id', 'carrier_id', 'haul_carrier_id', 'billing_account_id', 'charges', 'extras'];

    /** 이 배차가 들어간 정산(고객사·합적 고객사·수송사)이 그 달에 확정돼 있으면 막음 */
    private function assertNotConfirmed(array $d): void
    {
        $names = $this->confirmedNames($d);
        if ($names) {
            throw new HttpException(409, substr($d['load_at'], 0, 7) . ' 정산이 확정된 거래처(' . implode(', ', $names) . ')의 배차입니다. 수송 정산에서 확정을 먼저 해제하세요.');
        }
    }

    /** 확정한 정산의 금액이 바뀌는 저장: 대표·수석만, 그것도 알고 저장한다고 답한 때만 (confirmed_ok) */
    private function allowConfirmed(array $names, string $loadAt, array $in): void
    {
        if (!$names) {
            return;
        }
        $what = substr($loadAt, 0, 7) . ' 정산이 확정된 거래처(' . implode(', ', $names) . ')';
        if (!Auth::can('transport.settlement.unconfirm')) {
            throw new HttpException(409, $what . '의 배차라 새로 등록하거나 운임·청구·추가비를 고칠 수 없습니다. 확정 후 금액 수정은 대표·수석매니저만 할 수 있습니다.');
        }
        if (empty($in['confirmed_ok'])) {
            $ask = $what . '가 있습니다. 저장하면 확정한 금액이 바뀝니다.';
            throw new HttpException(409, $ask, ['confirmed' => $ask]);
        }
    }

    private static function stale(): HttpException
    {
        $say = '이 배차를 연 뒤에 협력사나 다른 직원이 먼저 고쳤습니다. 다시 열어 바뀐 내용을 확인한 뒤 고쳐 주세요.';
        return new HttpException(409, $say, ['stale' => $say]);
    }

    /** 협력사가 입력 링크로 바꾸는 값 (+ 그때 함께 바뀌는 상태) */
    private const CARRIER_KEYS = ['carrier_id', 'vehicle_id', 'plate_no', 'driver_name', 'driver_phone', 'entry_at', 'eta_at', 'purchase_amount', 'haul_amount', 'status'];

    /** 배차 창을 연 때와 저장할 때가 같은 배차인지 보는 표시. 협력사가 바꾸는 값은 keepCarrierInput 이 칸마다 따로 봄 */
    private function rev(int $id): string
    {
        $row = array_diff_key(Db::one('SELECT * FROM dispatches WHERE id = ?', [$id]) ?? [], array_flip(self::CARRIER_KEYS),
            ['duration_min' => 1, 'carrier_note' => 1, 'carrier_submitted_at' => 1, 'assigned_at' => 1, 'updated_at' => 1, 'updated_by' => 1, 'submission_checked_at' => 1, 'submission_checked_by' => 1]);
        return md5(json_encode([$row, self::extraSig(self::extras($id)), $this->chargeSig($this->charges($id))], JSON_UNESCAPED_UNICODE));
    }

    /**
     * 창을 열어 둔 사이 협력사가 링크로 넣은 값을 지우지 않게 (12-27).
     * was = 창을 열 때의 값. 그 뒤 바뀐 칸은 직원이 손대지 않았으면 지금 저장된 값을 쓰고, 둘 다 고쳤으면 저장하지 않고 알림. was·rev 를 안 보내는 예전 화면은 그대로
     */
    private function keepCarrierInput(array $in, array $before): array
    {
        if (!is_array($in['was'] ?? null) || !isset($in['rev'])) {
            return $in;
        }
        if ($in['rev'] !== $this->rev((int)$before['id'])) {
            throw self::stale();
        }
        $same = function (string $k, $a, $b): bool {
            $v = fn($x) => match (true) {
                in_array($k, ['entry_at', 'eta_at'], true) => substr(str_replace('T', ' ', (string)$x), 0, 16),
                in_array($k, ['carrier_id', 'vehicle_id', 'purchase_amount', 'haul_amount'], true) => (string)(int)str_replace(',', '', (string)$x),
                default => trim((string)$x),
            };
            return $v($a) === $v($b);
        };
        foreach (self::CARRIER_KEYS as $k) {
            if (!array_key_exists($k, $in['was']) || !array_key_exists($k, $before) || $same($k, $before[$k], $in['was'][$k])) {
                continue;
            }
            if (array_key_exists($k, $in) && !$same($k, $in[$k], $in['was'][$k]) && !$same($k, $in[$k], $before[$k])) {
                throw self::stale();
            }
            $in[$k] = $before[$k];
            if ($k === 'purchase_amount') {
                $in['purchase_rate_id'] = $before['purchase_rate_id'];
            }
        }
        return $in;
    }

    /** 이 배차가 걸린 그 달 확정 거래처 이름들 */
    public function confirmedNames(array $d): array
    {
        $names = Db::all(
            "SELECT DISTINCT CASE sc.party_type WHEN 'customer' THEN c.name WHEN 'bill' THEN COALESCE(bp.short_name, bp.name) ELSE r.name END AS name
             FROM settlement_confirmations sc
             LEFT JOIN customers c ON sc.party_type = 'customer' AND c.id = sc.party_id
             LEFT JOIN carriers r ON sc.party_type IN ('carrier', 'haul') AND r.id = sc.party_id
             LEFT JOIN partners bp ON sc.party_type = 'bill' AND bp.id = sc.party_id
             WHERE sc.ym = ? AND ((sc.party_type = 'customer' AND (sc.party_id = ? OR sc.party_id IN (SELECT customer_id FROM dispatch_charges WHERE dispatch_id = ?)))
                OR (sc.party_type = 'bill' AND sc.party_id IN (
                    SELECT COALESCE(b.bill_partner_id, pc.id) FROM dispatch_charges x
                    LEFT JOIN billing_accounts b ON b.id = x.billing_account_id LEFT JOIN partners pc ON pc.customer_id = x.customer_id
                    WHERE x.dispatch_id = ?))
                OR (sc.party_type = 'carrier' AND sc.party_id = ?)
                OR (sc.party_type = 'haul' AND sc.party_id = ?))",
            [substr($d['load_at'], 0, 7), (int)$d['customer_id'], (int)$d['id'], (int)$d['id'], (int)($d['carrier_id'] ?? 0), (int)($d['haul_carrier_id'] ?? 0)]
        );
        return array_column($names, 'name');
    }

    private function assertOpenMonth(string $loadAt): void
    {
        if ($this->isClosed($loadAt)) {
            throw new HttpException(409, substr($loadAt, 0, 7) . ' 정산이 마감되어 수정할 수 없습니다. 마감을 먼저 해제하세요.');
        }
    }

    /** 예상 소요 시간(분). 안 보내면(예전 화면) 장소가 그대로일 때만 저장된 값 유지, 비면 NULL(다시 계산) */
    private function minutesFrom(array $in, ?array $before): ?int
    {
        if (array_key_exists('duration_min', $in)) {
            $m = Input::int($in, 'duration_min');
            return $m > 0 ? min($m, 14400) : null;
        }
        $same = $before && $before['origin'] === Input::str($in, 'origin', 150) && $before['destination'] === Input::str($in, 'destination', 150)
            && (!array_key_exists('waypoints', $in) || implode("\n", self::waypointList($in['waypoints'])) === (string)$before['waypoints']);
        return $same && $before['duration_min'] !== null ? (int)$before['duration_min'] : null;
    }

    /** @return array{0: array, 1: array} [배차 데이터, 청구 라인] */
    private function validate(array $in, ?array $before = null): array
    {
        // 주소를 안 보낸 요청(예전 화면)이면 장소가 그대로일 때만 적혀 있던 주소를 유지
        $address = fn(string $k) => array_key_exists("{$k}_address", $in) ? Input::str($in, "{$k}_address", 200)
            : (($before[$k] ?? null) === Input::str($in, $k, 150) ? ($before["{$k}_address"] ?? null) : null);
        $wpAddr = $before['waypoint_addresses'] ?? null;
        if (array_key_exists('waypoints', $in)) {
            if (array_key_exists('waypoint_addresses', $in)) {
                $list = self::waypointAddresses($in['waypoints'], $in['waypoint_addresses']);
                $wpAddr = implode('', $list) === '' ? null : implode("\n", $list);
            } elseif (implode("\n", self::waypointList($in['waypoints'])) !== (string)($before['waypoints'] ?? '')) {
                $wpAddr = null;
            }
        }
        $wpContacts = $before['waypoint_contacts'] ?? null;
        if (array_key_exists('waypoints', $in)) {
            $list = array_key_exists('waypoint_contacts', $in) ? self::waypointContacts($in['waypoints'], $in['waypoint_contacts']) : [];
            $wpContacts = implode('', array_map(fn($c) => $c['name'] . $c['phone'], $list)) === '' ? null
                : implode("\n", array_map(fn($c) => $c['name'] . "\t" . $c['phone'], $list));
        }
        // 일회성 장소의 현장 담당자·연락처. 안 보내면(예전 화면) 적혀 있던 값 유지
        $contact = fn(string $k, int $len) => array_key_exists($k, $in) ? Input::str($in, $k, $len) : ($before[$k] ?? null);
        $data = [
            'origin_contact_name' => $contact('origin_contact_name', 50),
            'origin_contact_phone' => $contact('origin_contact_phone', 30),
            'destination_contact_name' => $contact('destination_contact_name', 50),
            'destination_contact_phone' => $contact('destination_contact_phone', 30),
            'waypoint_contacts' => $wpContacts,
            'origin_address' => $address('origin'),
            'destination_address' => $address('destination'),
            'waypoint_addresses' => $wpAddr,
            'center_id' => Input::int($in, 'center_id'),
            'customer_id' => Input::int($in, 'customer_id'),
            'load_at' => Input::datetime($in, 'load_at'),
            // 즉시 상차·하차: 시간 없이 날짜만 (그 날 00:00 으로 저장). 안 보내면(예전 화면) 적혀 있던 값 유지
            'load_now' => array_key_exists('load_now', $in) ? (int)Input::bool($in, 'load_now') : (int)($before['load_now'] ?? 0),
            'unload_now' => array_key_exists('unload_now', $in) ? (int)Input::bool($in, 'unload_now') : (int)($before['unload_now'] ?? 0),
            'requested_arrival_at' => Input::datetime($in, 'requested_arrival_at'),
            'eta_at' => Input::datetime($in, 'eta_at'),
            'arrived_at' => Input::datetime($in, 'arrived_at'),
            'origin' => Input::str($in, 'origin', 150),
            // 경유지를 안 보낸 요청(예전 화면)이면 적혀 있던 값을 유지
            'waypoints' => array_key_exists('waypoints', $in) ? (implode("\n", self::waypointList($in['waypoints'])) ?: null) : ($before['waypoints'] ?? null),
            'destination' => Input::str($in, 'destination', 150),
            'distance_km' => Input::num($in, 'distance_km'),
            'duration_min' => $this->minutesFrom($in, $before),
            'vehicle_type' => Input::str($in, 'vehicle_type', 30),
            // 차량 구분: 윙바디 / 카고. 안 보내면(예전 화면) 저장된 값 유지
            'body_type' => array_key_exists('body_type', $in) ? Input::str($in, 'body_type', 20) : ($before['body_type'] ?? null),
            'pallet_type' => array_key_exists('pallet_type', $in) ? Input::str($in, 'pallet_type', 30) : ($before['pallet_type'] ?? null),
            'pallets' => Input::num($in, 'pallets'),
            'handling' => Input::str($in, 'handling', 30),
            // 중량·CBM 은 화면에서 뺌: 안 보내면 예전에 적힌 값을 유지
            'weight_kg' => array_key_exists('weight_kg', $in) ? Input::num($in, 'weight_kg') : ($before['weight_kg'] ?? null),
            'cbm' => array_key_exists('cbm', $in) ? Input::num($in, 'cbm') : ($before['cbm'] ?? null),
            'carrier_id' => Input::int($in, 'carrier_id'),
            // 완료 조건: 1 = 차량등록시 자동완료. 안 보내면(예전 화면) 저장된 값 유지
            'auto_done' => array_key_exists('auto_done', $in) ? Input::bool($in, 'auto_done') : (int)($before['auto_done'] ?? 0),
            'vehicle_id' => Input::int($in, 'vehicle_id'),
            'plate_no' => Input::str($in, 'plate_no', 30),
            'driver_name' => Input::str($in, 'driver_name', 50),
            'driver_phone' => Input::str($in, 'driver_phone', 30),
            'billing_type' => ($in['billing_type'] ?? 'customer') === 'company_fault' ? 'company_fault' : 'customer',
            'fault_reason' => Input::str($in, 'fault_reason', 100),
            'fault_note' => Input::str($in, 'fault_note', 500),
            'vehicle_note' => Input::str($in, 'vehicle_note', 300),
            // 입차 예정 시간 (협력사 링크 입력, 직원도 고칠 수 있음). 안 보내면(예전 화면) 적혀 있던 값 유지
            'entry_at' => array_key_exists('entry_at', $in) ? Input::datetime($in, 'entry_at') : ($before['entry_at'] ?? null),
            'split_basis' => Input::str($in, 'split_basis', 10),
            'sale_amount' => max(0, (int)Input::int($in, 'sale_amount')),
            'purchase_amount' => max(0, (int)Input::int($in, 'purchase_amount')),
            // 목표단가: 다른 고객사가 같은 구간을 물을 때 안내할 참고 금액 (내부 직원·매출 권한만, 계산에는 안 씀)
            'target_amount' => Auth::can('transport.amount.sale') && Auth::isInternal() && array_key_exists('target_amount', $in)
                ? (($t = Input::int($in, 'target_amount')) > 0 ? $t : null) : ($before['target_amount'] ?? null),
            // 수송협력사(실제 운송)·수송 운임: 매입 권한 내부 직원만 고침, 아니면 저장된 값 유지. 정산 매입은 1차 협력사 단가(purchase_amount)
            'haul_carrier_id' => self::canHaul() && array_key_exists('haul_carrier_id', $in) ? Input::int($in, 'haul_carrier_id') : (isset($before['haul_carrier_id']) ? (int)$before['haul_carrier_id'] : null),
            'haul_amount' => self::canHaul() && array_key_exists('haul_amount', $in)
                ? (($h = Input::int($in, 'haul_amount')) > 0 ? $h : null) : ($before['haul_amount'] ?? null),
            'status' => str_replace('in_transit', 'assigned', Input::str($in, 'status', 20) ?? ($before['status'] ?? 'waiting')), // 운행중은 없앰
            'memo' => Input::str($in, 'memo', 1000),
            // 배차 비고: 보내기 문구에 들어감. 안 보내면(예전 화면) 적혀 있던 값 유지
            'dispatch_note' => array_key_exists('dispatch_note', $in) ? Input::str($in, 'dispatch_note', 500) : ($before['dispatch_note'] ?? null),
            'purpose' => array_key_exists('purpose', $in) ? Input::str($in, 'purpose', 30) : ($before['purpose'] ?? null),
            'sale_rate_id' => Input::int($in, 'sale_rate_id'),
            'purchase_rate_id' => Input::int($in, 'purchase_rate_id'),
        ]
            + PlaceController::regionFrom($in, 'origin_', 'origin')
            + PlaceController::regionFrom($in, 'dest_', 'destination');
        if ($data['load_now'] && $data['load_at']) {
            $data['load_at'] = substr($data['load_at'], 0, 10) . ' 00:00:00';
        }
        if ($data['unload_now'] && $data['requested_arrival_at']) {
            $data['requested_arrival_at'] = substr($data['requested_arrival_at'], 0, 10) . ' 00:00:00';
        }
        Input::required($data, [
            'customer_id' => '고객사', 'load_at' => '상차 일시', 'origin' => '상차지', 'destination' => '하차지',
            'carrier_id' => '협력사', // 12-21 사용자: 협력사 선택 필수 (자사 차량도 협력사 목록에서 고름)
        ]);
        if (!array_key_exists('entry_at', $in) && !array_key_exists('entry_at', $before ?? [])) {
            unset($data['entry_at']); // 123 전 서버·예전 화면: 칸이 없으면 건드리지 않음
        }
        $errors = [];
        if (!isset(self::STATUSES[$data['status']])) {
            $errors['status'] = '상태가 올바르지 않습니다.';
        }
        if (!Db::value('SELECT id FROM customers WHERE id = ?', [$data['customer_id']])) {
            $errors['customer_id'] = '고객사를 선택하세요.';
        }
        if ($data['carrier_id'] && !Db::value('SELECT id FROM carriers WHERE id = ?', [$data['carrier_id']])) {
            $errors['carrier_id'] = '수송사가 올바르지 않습니다.';
        }
        if ($data['haul_carrier_id'] && !Db::value('SELECT id FROM carriers WHERE id = ?', [$data['haul_carrier_id']])) {
            $errors['haul_carrier_id'] = '수송협력사가 올바르지 않습니다.';
        }
        if ($data['vehicle_id']) {
            $v = Db::one('SELECT * FROM vehicles WHERE id = ?', [$data['vehicle_id']]);
            // 차량은 1차 협력사 또는 수송협력사 소속
            if (!$v || !in_array((int)$v['carrier_id'], array_filter([$data['carrier_id'], $data['haul_carrier_id']]), true)) {
                $errors['vehicle_id'] = '선택한 수송사의 차량이 아닙니다.';
            } else {
                // 차량을 고르면 차량번호·기사 정보는 차량 기준정보에서 채움 (비어 있을 때만)
                $data['plate_no'] ??= $v['plate_no'];
                $data['driver_name'] ??= $v['driver_name'];
                $data['driver_phone'] ??= $v['driver_phone'];
            }
        }
        if ($data['body_type'] !== null && !in_array($data['body_type'], self::BODY_TYPES, true)) {
            $errors['body_type'] = '구분은 윙바디 또는 카고로 골라 주세요.';
        }
        if ($data['eta_at'] && $data['eta_at'] < $data['load_at']) {
            $errors['eta_at'] = '도착 예정이 상차보다 빠릅니다.';
        }
        // 즉시 하차는 날짜만 있으므로(00:00 저장) 같은 날이면 통과
        $unloadBy = $data['requested_arrival_at'] && $data['unload_now'] ? substr($data['requested_arrival_at'], 0, 10) . ' 23:59:59' : $data['requested_arrival_at'];
        if ($unloadBy && $unloadBy < $data['load_at']) {
            $errors['requested_arrival_at'] = '하차 일시가 상차보다 빠릅니다.';
        }
        // 수송사 배정 여부로 상태 자동 보정
        if (!$data['carrier_id'] && in_array($data['status'], ['assigned', 'delivered'], true)) {
            $errors['carrier_id'] = '운행 상태로 바꾸려면 수송사를 배정하세요.';
        }
        // 협력사가 정해져도 배차 대기로 둠: 협력사에 요청서를 보내면 상차 대기로 넘어감 (12-21 사용자 흐름. 협력사가 필수가 되어 자동으로 올리면 대기 단계가 없어짐)

        $charges = [];
        if ($data['billing_type'] === 'company_fault') {
            if (!$data['fault_reason']) {
                $errors['fault_reason'] = '당사 귀책 사유를 선택하세요.';
            }
            if (!$data['fault_note']) {
                $errors['fault_note'] = '귀책 내용을 적어 주세요.';
            }
            $data['split_basis'] = null;
            $data['sale_amount'] = 0;
            $data['sale_rate_id'] = null;
        } else {
            $data['fault_reason'] = null;
            $data['fault_note'] = null;
            if ($data['split_basis'] === null) {
                $charges[] = [
                    'customer_id' => $data['customer_id'],
                    'billing_account_id' => Input::int($in, 'billing_account_id'),
                    'bill_partner_id' => Input::int($in, 'bill_partner_id'),
                    'pallets' => $data['pallets'], 'weight_kg' => $data['weight_kg'], 'cbm' => $data['cbm'],
                    'ratio' => 1,
                    'amount' => $data['sale_amount'],
                ];
            } else {
                if (!isset(ChargeCalculator::LABELS[$data['split_basis']])) {
                    $errors['split_basis'] = '분할 기준이 올바르지 않습니다.';
                } else {
                    $lines = [];
                    foreach ((array)($in['charges'] ?? []) as $l) {
                        $lines[] = [
                            'customer_id' => Input::int($l, 'customer_id'),
                            'billing_account_id' => Input::int($l, 'billing_account_id'),
                            'bill_partner_id' => Input::int($l, 'bill_partner_id'),
                            'pallets' => Input::num($l, 'pallets'),
                            'weight_kg' => Input::num($l, 'weight_kg'),
                            'cbm' => Input::num($l, 'cbm'),
                            'amount' => Input::int($l, 'amount'),
                        ];
                    }
                    if (count($lines) < 2) {
                        $errors['charges'] = '합적은 청구처가 2곳 이상이어야 합니다.';
                    } else {
                        $r = ChargeCalculator::allocate($data['split_basis'], $data['sale_amount'], $lines);
                        $data['sale_amount'] = $r['total'];
                        $charges = $r['lines'];
                    }
                }
            }
            foreach ($charges as $i => &$c) {
                if (!$c['customer_id'] || !Db::value('SELECT id FROM customers WHERE id = ?', [$c['customer_id']])) {
                    $errors["charges.$i.customer_id"] = '청구할 고객사를 선택하세요.';
                    continue;
                }
                if (!$c['billing_account_id'] && !empty($c['bill_partner_id'])) {
                    // 청구처를 거래처 목록에서 바로 고른 경우: 이 고객사에 그 거래처 청구처가 있으면 그것, 없으면 저장할 때 추가
                    if (!Db::value("SELECT id FROM partners WHERE id = ? AND status = 'active'", [$c['bill_partner_id']])) {
                        $errors["charges.$i.billing_account_id"] = '청구처 거래처가 없거나 거래중이 아닙니다.';
                        continue;
                    }
                    $found = Db::value('SELECT id FROM billing_accounts WHERE customer_id = ? AND bill_partner_id = ? AND active = 1 ORDER BY is_default DESC, id LIMIT 1', [$c['customer_id'], $c['bill_partner_id']]);
                    $c['billing_account_id'] = $found ? (int)$found : null;
                    continue;
                }
                if ($c['billing_account_id']) {
                    $owner = Db::value('SELECT customer_id FROM billing_accounts WHERE id = ?', [$c['billing_account_id']]);
                    if ((int)$owner !== $c['customer_id']) {
                        $errors["charges.$i.billing_account_id"] = '해당 고객사의 청구처가 아닙니다.';
                    }
                } else {
                    $def = Db::value('SELECT id FROM billing_accounts WHERE customer_id = ? AND is_default = 1 AND active = 1', [$c['customer_id']]);
                    $c['billing_account_id'] = $def ? (int)$def : null;
                }
            }
            unset($c);
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
        foreach ($charges as &$c) {
            if (!$c['billing_account_id'] && !empty($c['bill_partner_id'])) {
                $c['billing_account_id'] = CustomerController::createBilling((int)$c['customer_id'], ['bill_partner_id' => $c['bill_partner_id'], 'is_default' => 0, 'note' => '배차에서 추가']);
            }
            unset($c['bill_partner_id']);
        }
        unset($c);
        return [$data, $charges];
    }
}
