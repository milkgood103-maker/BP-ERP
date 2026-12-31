<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Settlement\Calc;

/**
 * 거래처 (고객사 · 운영사 · 협력사 통합)
 *
 * 배차·정산·단가·외부 계정은 예전처럼 customers.id / carriers.id 를 씁니다.
 * 거래처는 그 위에 얹혀 있어, 저장하면 연결된 customers / carriers 줄을 만들거나 함께 고칩니다.
 * 구분을 빼도 연결된 줄은 지우지 않고 거래 중지로만 바꿉니다 (과거 배차·정산 유지).
 */
class PartnerController
{
    public const STATUSES = ['active' => '거래중', 'hold' => '보류', 'ended' => '거래종료'];
    public const TYPES = ['customer' => '고객사', 'operator' => '운영사', 'carrier' => '협력사', 'labor' => '도급사'];
    /** 협력사 종류 (12-26 사용자). 여러 개 가능, partners.carrier_roles 에 쉼표로. 비어 있으면 미분류 */
    public const ROLES = ['haul' => '수송', 'parcel' => '택배', 'install' => '설치', 'crew' => '직영설치팀', 'operate' => '운영', 'storage' => '보관', 'labor' => '아웃소싱', 'tax' => '세무회계', 'fixed' => '물류기기', 'etc' => '기타협력사', 'cost' => '기타고정비'];
    /** 고정비 관리에 나오는 종류: 물류기기, 기타고정비(식대·복합기 등, 12-31 사용자가 "기타"를 둘로 나눔). 표 이름은 p */
    public const FIXED = "(p.is_carrier = 1 AND (FIND_IN_SET('fixed', p.carrier_roles) > 0 OR FIND_IN_SET('cost', p.carrier_roles) > 0))";
    /** 물류 일을 맡는 곳: 운영사 + 협력사. 세무회계만 하는 곳(12-28)과 직영설치팀으로만 등록한 곳(12-30, 기사 이름이라 많음), 물류기기·기타고정비로만 등록한 곳(12-31 고정비 관리의 업체, 지게차·복합기·식당 등)은 배차·단가·계약·정산의 고르는 목록에 나오지 않게 뺌 */
    public const WORKS = "(is_operator = 1 OR (is_carrier = 1 AND COALESCE(carrier_roles, '') NOT IN ('tax', 'crew', 'fixed', 'cost', 'fixed,cost')))";
    /** 이 종류뿐이면 수송사(carriers)로 고르지 않음. WORKS 와 같게 */
    private const NOT_WORKS = ['tax', 'crew', 'fixed', 'cost', 'fixed,cost'];
    /** 계약 항목 → 짐작되는 협력사 종류 (제안으로만) */
    private const SECTION_ROLE = ['transport' => 'haul', 'parcel' => 'parcel', 'return' => 'parcel', 'install' => 'install', 'storage' => 'storage', 'handling' => 'operate', 'labor' => 'labor'];

    public function index(Request $req): array
    {
        $where = ['1=1'];
        $params = [];
        if ($q = trim((string)$req->query('q'))) {
            $where[] = '(p.name LIKE ? OR p.short_name LIKE ? OR p.biz_no LIKE ? OR p.ceo_name LIKE ? OR EXISTS (SELECT 1 FROM partner_contacts x WHERE x.partner_id = p.id AND (x.name LIKE ? OR x.phone LIKE ? OR x.email LIKE ?)))';
            array_push($params, ...array_fill(0, 7, "%$q%"));
        }
        $type = (string)$req->query('type');
        if (isset(self::TYPES[$type])) {
            $where[] = "p.is_$type = 1";
        } elseif ($type === 'none') {
            $where[] = 'p.is_customer = 0 AND p.is_operator = 0 AND p.is_carrier = 0 AND p.is_labor = 0';
        }
        $role = (string)$req->query('role');
        if (isset(self::ROLES[$role])) {
            $where[] = 'p.is_carrier = 1 AND FIND_IN_SET(?, p.carrier_roles)';
            $params[] = $role;
        } elseif ($role === 'none') {
            $where[] = "p.is_carrier = 1 AND (p.carrier_roles IS NULL OR p.carrier_roles = '')";
        }
        $status = (string)$req->query('status');
        if (isset(self::STATUSES[$status])) {
            $where[] = 'p.status = ?';
            $params[] = $status;
        }
        $rows = Db::all(
            "SELECT p.id, p.name, p.short_name, p.biz_no, p.is_customer, p.is_operator, p.is_carrier, p.is_labor, p.carrier_roles, p.customer_id, p.carrier_id, p.status, p.address,
                    r.kind AS carrier_kind,
                    pc.name AS contact_name, pc.phone AS contact_phone, pc.email AS contact_email,
                    (SELECT COUNT(*) FROM partner_contacts x WHERE x.partner_id = p.id) AS contact_count,
                    (SELECT COUNT(*) FROM vehicles v WHERE p.carrier_id IS NOT NULL AND v.carrier_id = p.carrier_id AND v.active = 1) AS vehicle_count,
                    (SELECT COUNT(*) FROM billing_accounts b WHERE p.customer_id IS NOT NULL AND b.customer_id = p.customer_id AND b.active = 1) AS billing_count
             FROM partners p
             LEFT JOIN carriers r ON r.id = p.carrier_id
             LEFT JOIN partner_contacts pc ON pc.id = (SELECT y.id FROM partner_contacts y WHERE y.partner_id = p.id ORDER BY y.is_primary DESC, y.sort, y.id LIMIT 1)
             WHERE " . implode(' AND ', $where) . "
             ORDER BY p.status = 'active' DESC, p.name, p.short_name, p.id",
            $params
        );
        $hints = self::hints();
        $photos = PartnerPhotos::counts();
        $accounts = PartnerAccount::all();
        foreach ($rows as &$r) {
            $r += $photos[(int)$r['id']] ?? ['photos' => 0, 'files' => 0];
            $r += $accounts[(int)$r['id']] ?? ['bank' => null, 'account' => null, 'holder' => null];
            $r['roles'] = self::roles($r['carrier_roles']);
            $r['hint'] = $r['is_carrier'] ? array_values(array_diff($hints[$r['id']] ?? [], $r['roles'])) : [];
            unset($r['carrier_roles']);
        }
        unset($r);
        return ['items' => $rows, 'statuses' => self::STATUSES, 'types' => self::TYPES, 'roles' => self::ROLES];
    }

    /** @return string[] 저장된 협력사 종류 (정해진 순서) */
    public static function roles(?string $v): array
    {
        $have = array_filter(explode(',', (string)$v));
        return array_values(array_filter(array_keys(self::ROLES), fn($k) => in_array($k, $have, true)));
    }

    /** 협력사 종류를 짐작한 것 [partner_id => [종류]]: 배차·수송 단가의 수송협력사, 택배사 이름·택배 청구데이터, 계약 항목의 협력사 이름. 저장하지 않고 제안으로만 */
    private static function hints(): array
    {
        $out = [];
        $partners = Db::all('SELECT id, name, short_name, carrier_id FROM partners WHERE is_carrier = 1');
        $byCarrier = $byName = [];
        foreach ($partners as $p) {
            if ($p['carrier_id']) {
                $byCarrier[(int)$p['carrier_id']][] = (int)$p['id'];
            }
            foreach ([$p['name'], $p['short_name']] as $n) {
                if ($n !== null && $n !== '') {
                    $byName[self::squash($n)][] = (int)$p['id'];
                }
            }
            if (\App\Modules\Settlement\Documents::nationwide((string)$p['name'] . '|' . (string)$p['short_name']) !== null) {
                $out[(int)$p['id']][] = 'parcel';
            }
        }
        $add = function (array $ids, string $role) use (&$out) {
            foreach ($ids as $id) {
                $out[$id][] = $role;
            }
        };
        try {
            foreach (Db::all('SELECT DISTINCT haul_carrier_id AS id FROM dispatches WHERE haul_carrier_id IS NOT NULL') as $r) {
                $add($byCarrier[(int)$r['id']] ?? [], 'haul');
            }
            foreach (Db::all("SELECT haul_carrier_ids FROM rate_sets WHERE haul_carrier_ids IS NOT NULL AND haul_carrier_ids <> ''") as $r) {
                foreach (explode(',', $r['haul_carrier_ids']) as $id) {
                    $add($byCarrier[(int)$id] ?? [], 'haul');
                }
            }
            foreach (Db::all('SELECT DISTINCT carrier_name, kind FROM carrier_bills') as $r) {
                $add($byName[self::squash($r['carrier_name'])] ?? [], $r['kind'] === 'transport' ? 'haul' : 'parcel');
            }
            foreach (Db::all('SELECT section, tier1_name, tier2_name, tier3_name, tier4_name, tier5_name FROM contract_sections') as $r) {
                $role = self::SECTION_ROLE[$r['section']] ?? null;
                if ($role) {
                    foreach (\App\Modules\Contract\ContractController::tierNames($r) as $n) {
                        if ($n !== null && $n !== '') {
                            $add($byName[self::squash($n)] ?? [], $role);
                        }
                    }
                }
            }
        } catch (\PDOException $e) { // 표가 아직 없는 서버
        }
        return array_map(fn($x) => self::roles(implode(',', $x)), $out);
    }

    private static function squash(string $s): string
    {
        return preg_replace('/\s+|\(주\)|㈜|주식회사/u', '', mb_strtolower($s));
    }

    /** 미분류 협력사의 종류를 한꺼번에 정함 {items:[{id, roles:[]}]} */
    public function saveRoles(Request $req): array
    {
        $items = $req->input()['items'] ?? null;
        if (!is_array($items) || !$items || count($items) > 500) {
            throw new HttpException(422, '정할 협력사가 없습니다.');
        }
        Db::transaction(function () use ($items) {
            foreach ($items as $it) {
                $id = (int)($it['id'] ?? 0);
                $before = Db::one('SELECT id, carrier_roles FROM partners WHERE id = ? AND is_carrier = 1', [$id]);
                if (!$before) {
                    continue;
                }
                $roles = self::rolesIn($it['roles'] ?? []);
                if ($roles !== $before['carrier_roles']) {
                    Db::update('partners', ['carrier_roles' => $roles, 'updated_at' => date('Y-m-d H:i:s')], $id);
                    PartnerAccount::settle($id);
                    if (in_array($roles, self::NOT_WORKS, true) || in_array($before['carrier_roles'], self::NOT_WORKS, true)) {
                        self::syncLinks($id);
                    }
                    Audit::log('transport', 'partner', $id, 'update', ['carrier_roles' => [$before['carrier_roles'], $roles]]);
                }
            }
        });
        return ['ok' => true];
    }

    /** 화면에서 받은 종류 → 저장 값. 하나도 없으면 NULL(미분류) */
    private static function rolesIn($v): ?string
    {
        $v = is_array($v) ? $v : explode(',', (string)$v);
        $r = self::roles(implode(',', array_map('strval', $v)));
        return $r ? implode(',', $r) : null;
    }

    /** 저장된 이름 가운데 거래처와 맞지 않는 것 (12-31). 보여 주기만 하고 고치지 않음 */
    public function unmatched(Request $req): array
    {
        if (!\App\Core\Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        return ['items' => \App\Modules\Core\Names::unmatched()];
    }

    public function show(Request $req): array
    {
        return self::load($req->id());
    }

    public static function load(int $id): array
    {
        $p = Db::one('SELECT * FROM partners WHERE id = ?', [$id]) ?? throw new HttpException(404, '거래처가 없습니다.');
        $p += PartnerAccount::show($id);
        // 전에 글자로 적어 둔 계좌(암호화 전)는 계좌를 다룰 수 있고 새 계좌가 없을 때만 참고로
        if (!$p['can_account'] || $p['account'] !== null) {
            $p['bank_info'] = null;
        }
        $p['contacts'] = Db::all('SELECT * FROM partner_contacts WHERE partner_id = ? ORDER BY is_primary DESC, sort, id', [$id]);
        $p['roles'] = self::roles($p['carrier_roles'] ?? null);
        $p['customer'] = $p['customer_id'] ? Db::one('SELECT id, active FROM customers WHERE id = ?', [$p['customer_id']]) : null;
        $p['carrier'] = $p['carrier_id'] ? Db::one('SELECT id, kind, active FROM carriers WHERE id = ?', [$p['carrier_id']]) : null;
        $p['vehicles'] = $p['carrier_id'] ? Db::all('SELECT * FROM vehicles WHERE carrier_id = ? ORDER BY active DESC, plate_no', [$p['carrier_id']]) : [];
        $p['billing_accounts'] = $p['customer_id'] ? Db::all(
            'SELECT b.*, bp.name AS bill_partner_name FROM billing_accounts b LEFT JOIN partners bp ON bp.id = b.bill_partner_id
             WHERE b.customer_id = ? ORDER BY b.active DESC, b.is_default DESC, b.name',
            [$p['customer_id']]
        ) : [];
        // 이 거래처가 다른 고객사의 청구처로 쓰이는 곳
        $p['billed_for'] = Db::all(
            'SELECT b.id, c.name AS customer_name FROM billing_accounts b JOIN customers c ON c.id = b.customer_id
             WHERE b.bill_partner_id = ? AND b.active = 1 AND (? IS NULL OR b.customer_id <> ?) ORDER BY c.name',
            [$id, $p['customer_id'], $p['customer_id']]
        );
        $p['portal_users'] = (int)Db::value(
            "SELECT COUNT(*) FROM users u WHERE u.active = 1 AND ((u.role = 'customer' AND u.partner_id = ?) OR (u.role = 'carrier' AND u.partner_id = ?))",
            [$p['customer_id'] ?? 0, $p['carrier_id'] ?? 0]
        );
        $p['centers'] = Db::all('SELECT id, name FROM centers WHERE operator_id = ? ORDER BY name', [$id]);
        return $p;
    }

    public function store(Request $req): array
    {
        $in = $req->input();
        $id = self::save($in);
        // 고객사 등록 때 기본 청구처(본인)도 같이
        if (!empty($in['create_default_billing'])) {
            self::ensureSelfBilling($id);
        }
        return ['id' => $id] + self::links($id);
    }

    public function update(Request $req): array
    {
        $id = $req->id();
        self::save($req->input(), $id);
        // 나중에 고객사로 바꾼 거래처: 청구처가 하나도 없으면 본인을 기본 청구처로 (화면에서 청구처를 고칠 곳이 없음)
        self::ensureSelfBilling($id);
        return ['ok' => true] + self::links($id);
    }

    /** 전체 계좌번호. 본 사람은 이력에 남음 */
    public function account(Request $req): array
    {
        return ['account' => PartnerAccount::reveal($req->id())];
    }

    /** 거래처 사진·파일 (12-31 사용자) */
    public function photos(Request $req): array
    {
        return PartnerPhotos::list(PartnerPhotos::guard($req->id()));
    }

    public function addPhoto(Request $req): array
    {
        $id = PartnerPhotos::guard($req->id(), true);
        PartnerPhotos::upload($id, $req->files('files') ?: throw \App\Core\HttpException::validation(['files' => '올릴 사진이나 파일을 골라 주세요.']), $req->get('thumb'), (bool)$req->get('doc'));
        return PartnerPhotos::list($id);
    }

    public function photoZip(Request $req): void
    {
        $id = PartnerPhotos::guard($req->id());
        $ids = (string)$req->query('ids', '');
        PartnerPhotos::sendZip($id, (string)Db::value("SELECT COALESCE(NULLIF(short_name, ''), name) FROM partners WHERE id = ?", [$id]), $ids === '' ? null : array_map('intval', explode(',', $ids)));
    }

    public function photo(Request $req): void
    {
        $p = PartnerPhotos::one($req->id());
        PartnerPhotos::guard((int)$p['partner_id']);
        PartnerPhotos::send($p);
    }

    public function deletePhoto(Request $req): array
    {
        PartnerPhotos::guard((int)PartnerPhotos::one($req->id())['partner_id'], true);
        return PartnerPhotos::list(PartnerPhotos::delete($req->id()));
    }

    /** 운영사 구분만 더함 (센터 일괄 등록에서 고객사로만 등록된 거래처를 운영사로도 지정, 12-21 사용자 요청) */
    public function makeOperator(Request $req): array
    {
        $id = $req->id();
        $p = Db::one('SELECT id, is_operator FROM partners WHERE id = ?', [$id]) ?? throw new \App\Core\HttpException(404, '거래처가 없습니다.');
        if (!(int)$p['is_operator']) {
            Db::query('UPDATE partners SET is_operator = 1, updated_at = NOW() WHERE id = ?', [$id]);
            \App\Core\Audit::log('transport', 'partner', $id, 'update', ['is_operator' => [0, 1], 'via' => '센터 일괄 등록']);
        }
        return ['ok' => true];
    }

    /** 고객사인데 청구처가 하나도 없으면(사용 안 함 포함) 본인을 기본 청구처로 만듦. 이미 있으면 손대지 않음 */
    private static function ensureSelfBilling(int $id): void
    {
        $p = Db::one('SELECT customer_id, is_customer, status FROM partners WHERE id = ?', [$id]);
        if ($p && $p['is_customer'] && $p['customer_id'] && $p['status'] === 'active'
            && !Db::value('SELECT id FROM billing_accounts WHERE customer_id = ? LIMIT 1', [$p['customer_id']])) {
            CustomerController::createBilling((int)$p['customer_id'], ['bill_partner_id' => $id, 'is_default' => 1]);
        }
    }

    private static function links(int $id): array
    {
        $p = Db::one('SELECT customer_id, carrier_id FROM partners WHERE id = ?', [$id]);
        return ['customer_id' => $p['customer_id'] ? (int)$p['customer_id'] : null, 'carrier_id' => $p['carrier_id'] ? (int)$p['carrier_id'] : null];
    }

    /** 거래처 저장 + 담당자 + 연결된 고객사·협력사 줄 맞추기. @return int 거래처 id */
    public static function save(array $in, ?int $id = null): int
    {
        $before = $id ? (Db::one('SELECT * FROM partners WHERE id = ?', [$id]) ?? throw new HttpException(404, '거래처가 없습니다.')) : null;
        $data = [
            'name' => Input::str($in, 'name', 100),
            'biz_no' => self::bizNo(Input::str($in, 'biz_no', 20)),
            'short_name' => Input::str($in, 'short_name', 50),
            'ceo_name' => Input::str($in, 'ceo_name', 50),
            'biz_type' => Input::str($in, 'biz_type', 100),
            'biz_item' => Input::str($in, 'biz_item', 100),
            'is_customer' => Input::bool($in, 'is_customer'),
            'is_operator' => Input::bool($in, 'is_operator'),
            'is_carrier' => Input::bool($in, 'is_carrier'),
            'is_labor' => Input::bool($in, 'is_labor'),
            'address' => Input::str($in, 'address'),
            'memo' => Input::str($in, 'memo', 1000),
            'status' => isset(self::STATUSES[$in['status'] ?? '']) ? $in['status'] : 'active',
        ] + PlaceController::regionFrom($in, '', 'address', true);
        if (array_key_exists('carrier_roles', $in)) { // 보낸 경우에만 고침 (배차 창 등에서 띄운 예전 화면은 그대로)
            $data['carrier_roles'] = $data['is_carrier'] ? self::rolesIn($in['carrier_roles']) : ($before['carrier_roles'] ?? null);
        }
        // 암호화 전의 계좌 칸: 지금 계좌는 PartnerAccount 가 저장. 보낸 경우(복사)에만 고침
        if (array_key_exists('bank_info', $in)) {
            $data['bank_info'] = Input::str($in, 'bank_info', 100);
        }
        Input::required($data, ['name' => '상호명']);
        $errors = [];
        if (!$data['is_customer'] && !$data['is_operator'] && !$data['is_carrier'] && !$data['is_labor']) {
            $errors['types'] = '구분(고객사·운영사·협력사·도급사)을 하나 이상 고르세요.';
        }
        self::checkAlias($data, $before, $errors);
        $contacts = self::validateContacts($in['contacts'] ?? [], $errors);
        if ($errors) {
            throw HttpException::validation($errors);
        }
        // 협력사 종류(협력 수송사/자사 차량)도 화면에서 뺐음: 보낸 경우에만 고침. 새 협력사는 '협력 수송사'
        $kind = array_key_exists('carrier_kind', $in) ? (($in['carrier_kind'] ?? '') === 'own' ? 'own' : 'partner') : null;

        return Db::transaction(function () use ($in, $data, $id, $before, $contacts, $kind) {
            if ($id) {
                $data['updated_at'] = date('Y-m-d H:i:s');
                Db::update('partners', $data, $id);
            } else {
                $id = Db::insert('partners', $data);
            }
            Db::query('DELETE FROM partner_contacts WHERE partner_id = ?', [$id]);
            foreach ($contacts as $i => $c) {
                Db::insert('partner_contacts', $c + ['partner_id' => $id, 'sort' => $i]);
            }
            self::syncLinks($id, $kind);
            PartnerAccount::save($id, $in);
            Audit::log('transport', 'partner', $id, $before ? 'update' : 'create', $before ? Audit::diff($before, $data) + ['contacts' => count($contacts)] : $data + ['contacts' => count($contacts)]);
            return $id;
        });
    }

    /**
     * 한 회사를 약칭만 다르게 여러 거래처로 두고 따로 정산함 (12-23 사용자, 예: 로지스올홈케어).
     * 견적·계약·정산은 약칭(없으면 상호명)으로 거래처를 구분하므로, 새로 등록하거나 이름을 바꿀 때 겹치면 한 곳으로 섞임 → 막음 (다른 회사끼리도).
     * 이미 겹쳐 있던 거래처는 이름을 바꾸지 않는 한 그대로 저장됨
     */
    private static function checkAlias(array $data, ?array $before, array &$errors): void
    {
        $show = fn(array $p) => Calc::plain(($p['short_name'] ?? '') !== '' ? $p['short_name'] : $p['name']);
        $mine = $show($data);
        if ($before && $show($before) === $mine) {
            return;
        }
        foreach (Db::all('SELECT name, short_name FROM partners WHERE id <> ?', [$before['id'] ?? 0]) as $p) {
            if ($show($p) === $mine) {
                $errors['short_name'] = '"' . ($p['short_name'] ?: $p['name']) . '" 이름을 쓰는 거래처가 이미 있습니다' . ($p['short_name'] && $p['short_name'] !== $p['name'] ? ' (' . $p['name'] . ')' : '') . '. 견적·계약·정산은 약칭으로 거래처를 구분해서, 약칭이 같으면 두 곳의 정산이 섞입니다. 약칭을 다르게 적어 주세요.'
                    . (!$before && in_array('crew', explode(',', (string)($data['carrier_roles'] ?? '')), true) ? ' 그 거래처를 설치팀으로 쓰려면 새로 등록하지 말고, 거래처 관리에서 그 거래처의 협력사 종류에 "직영설치팀"을 체크해 주세요.' : '');
                return;
            }
        }
    }

    /**
     * 밖으로 나가는 문구·외부 계정 화면에 쓰는 정식 상호명 (12-23 사용자: 약칭은 내부에서만).
     * @param string $type customer | carrier, @param ?string $name 거래처가 없을 때 쓸 이름
     */
    public static function official(string $type, $id, ?string $name = null): ?string
    {
        static $all = [];
        $all[$type] ??= array_column(Db::all("SELECT {$type}_id AS id, name FROM partners WHERE {$type}_id IS NOT NULL"), 'name', 'id');
        return $all[$type][(int)$id] ?? $name;
    }

    /** 담당자 목록 검사. 이름·연락처·이메일이 모두 빈 줄은 버림. 대표가 없으면 첫 줄을 대표로 */
    private static function validateContacts($rows, array &$errors): array
    {
        $out = [];
        foreach (is_array($rows) ? array_values($rows) : [] as $i => $r) {
            if (!is_array($r)) {
                continue;
            }
            $c = [
                'name' => Input::str($r, 'name', 50),
                'phone' => Input::str($r, 'phone', 30),
                'email' => Input::str($r, 'email', 150),
                'duty' => Input::str($r, 'duty', 50),
                'is_primary' => Input::bool($r, 'is_primary'),
                'recv_email' => Input::bool($r, 'recv_email'),
                'recv_kakao' => Input::bool($r, 'recv_kakao'),
            ];
            if ($c['name'] === null && $c['phone'] === null && $c['email'] === null) {
                continue;
            }
            if ($c['email'] !== null && !filter_var($c['email'], FILTER_VALIDATE_EMAIL)) {
                $errors["contacts.$i.email"] = '이메일 형식이 올바르지 않습니다.';
            }
            if ($c['recv_email'] && $c['email'] === null) {
                $errors["contacts.$i.email"] = '이메일 수신에는 이메일이 필요합니다.';
            }
            if ($c['recv_kakao'] && $c['phone'] === null) {
                $errors["contacts.$i.phone"] = '카톡·문자 수신에는 연락처가 필요합니다.';
            }
            $out[] = $c;
        }
        $primary = array_keys(array_filter($out, fn($c) => $c['is_primary']));
        foreach ($out as $k => $c) {
            $out[$k]['is_primary'] = $primary ? (int)($k === $primary[0]) : (int)($k === 0);
        }
        // 대표 담당자를 맨 앞으로
        usort($out, fn($a, $b) => $b['is_primary'] <=> $a['is_primary']);
        return $out;
    }

    /** 사업자번호 숫자 10자리는 000-00-00000 으로 맞춤. 그 밖의 값은 적힌 그대로 */
    public static function bizNo(?string $v): ?string
    {
        $n = preg_replace('/\D/', '', (string)$v);
        return strlen($n) === 10 ? substr($n, 0, 3) . '-' . substr($n, 3, 2) . '-' . substr($n, 5) : $v;
    }

    /** 연결된 customers / carriers 줄을 거래처 내용에 맞춤 */
    public static function syncLinks(int $id, ?string $kind = null): void
    {
        $p = Db::one('SELECT * FROM partners WHERE id = ?', [$id]);
        $pc = Db::one('SELECT name, phone FROM partner_contacts WHERE partner_id = ? ORDER BY is_primary DESC, sort, id LIMIT 1', [$id]);
        // 배차·정산·카톡 문구 등에는 약칭(없으면 상호명). 정식 상호명은 partners.name 에만
        $display = ($p['short_name'] ?? '') !== '' ? $p['short_name'] : $p['name'];
        $common = [
            'name' => $display,
            'biz_no' => $p['biz_no'],
            'contact_name' => $pc['name'] ?? null,
            'contact_phone' => $pc['phone'] ?? null,
            'memo' => $p['memo'] !== null ? mb_substr($p['memo'], 0, 500) : null,
        ];
        $now = date('Y-m-d H:i:s');

        // 고객사
        if ($p['is_customer']) {
            $row = $common + ['active' => (int)($p['status'] === 'active')];
            if ($p['customer_id']) {
                Db::update('customers', $row + ['updated_at' => $now], (int)$p['customer_id']);
            } else {
                $cid = Db::insert('customers', $row);
                Db::update('partners', ['customer_id' => $cid], $id);
            }
        } elseif ($p['customer_id']) {
            Db::query('UPDATE customers SET active = 0, updated_at = ? WHERE id = ?', [$now, $p['customer_id']]);
        }

        // 협력사 (세무회계만 하는 곳, 직영설치팀은 수송사로 고르지 않음)
        if ($p['is_carrier'] && !in_array($p['carrier_roles'], self::NOT_WORKS, true)) {
            $row = $common + ['active' => (int)($p['status'] === 'active'), 'bank_info' => $p['bank_info']];
            if ($kind !== null) {
                $row['kind'] = $kind;
            }
            if ($p['carrier_id']) {
                Db::update('carriers', $row + ['updated_at' => $now], (int)$p['carrier_id']);
            } else {
                $rid = Db::insert('carriers', $row);
                Db::update('partners', ['carrier_id' => $rid], $id);
            }
        } elseif ($p['carrier_id']) {
            Db::query('UPDATE carriers SET active = 0, updated_at = ? WHERE id = ?', [$now, $p['carrier_id']]);
        }

        // 이 거래처를 청구처로 쓰는 곳의 이름·사업자번호
        Db::query('UPDATE billing_accounts SET name = ?, biz_no = ? WHERE bill_partner_id = ?', [$display, $p['biz_no'], $id]);
        // 운영사로 지정된 센터: 고객사 연결 맞춤 (외부 고객사 계정의 센터 범위에 씀)
        Db::query('UPDATE centers SET customer_id = (SELECT customer_id FROM partners WHERE id = ?) WHERE operator_id = ?', [$id, $id]);
    }
}
