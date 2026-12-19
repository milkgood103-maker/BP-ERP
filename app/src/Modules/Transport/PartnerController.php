<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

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
    public const TYPES = ['customer' => '고객사', 'operator' => '운영사', 'carrier' => '협력사'];

    public function index(Request $req): array
    {
        $where = ['1=1'];
        $params = [];
        if ($q = trim((string)$req->query('q'))) {
            $where[] = '(p.name LIKE ? OR p.biz_no LIKE ? OR EXISTS (SELECT 1 FROM partner_contacts x WHERE x.partner_id = p.id AND (x.name LIKE ? OR x.phone LIKE ? OR x.email LIKE ?)))';
            array_push($params, "%$q%", "%$q%", "%$q%", "%$q%", "%$q%");
        }
        $type = (string)$req->query('type');
        if (isset(self::TYPES[$type])) {
            $where[] = "p.is_$type = 1";
        } elseif ($type === 'none') {
            $where[] = 'p.is_customer = 0 AND p.is_operator = 0 AND p.is_carrier = 0';
        }
        $status = (string)$req->query('status');
        if (isset(self::STATUSES[$status])) {
            $where[] = 'p.status = ?';
            $params[] = $status;
        }
        $rows = Db::all(
            "SELECT p.id, p.name, p.biz_no, p.is_customer, p.is_operator, p.is_carrier, p.customer_id, p.carrier_id, p.status, p.address,
                    r.kind AS carrier_kind,
                    pc.name AS contact_name, pc.phone AS contact_phone, pc.email AS contact_email,
                    (SELECT COUNT(*) FROM partner_contacts x WHERE x.partner_id = p.id) AS contact_count,
                    (SELECT COUNT(*) FROM vehicles v WHERE p.carrier_id IS NOT NULL AND v.carrier_id = p.carrier_id AND v.active = 1) AS vehicle_count,
                    (SELECT COUNT(*) FROM billing_accounts b WHERE p.customer_id IS NOT NULL AND b.customer_id = p.customer_id AND b.active = 1) AS billing_count
             FROM partners p
             LEFT JOIN carriers r ON r.id = p.carrier_id
             LEFT JOIN partner_contacts pc ON pc.id = (SELECT y.id FROM partner_contacts y WHERE y.partner_id = p.id ORDER BY y.is_primary DESC, y.sort, y.id LIMIT 1)
             WHERE " . implode(' AND ', $where) . "
             ORDER BY p.status = 'active' DESC, p.name",
            $params
        );
        return ['items' => $rows, 'statuses' => self::STATUSES, 'types' => self::TYPES];
    }

    public function show(Request $req): array
    {
        return self::load($req->id());
    }

    public static function load(int $id): array
    {
        $p = Db::one('SELECT * FROM partners WHERE id = ?', [$id]) ?? throw new HttpException(404, '거래처가 없습니다.');
        $p['contacts'] = Db::all('SELECT * FROM partner_contacts WHERE partner_id = ? ORDER BY is_primary DESC, sort, id', [$id]);
        $p['customer'] = $p['customer_id'] ? Db::one('SELECT id, center_id, active FROM customers WHERE id = ?', [$p['customer_id']]) : null;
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
            $p = Db::one('SELECT customer_id FROM partners WHERE id = ?', [$id]);
            if ($p && $p['customer_id'] && !Db::value('SELECT id FROM billing_accounts WHERE customer_id = ?', [$p['customer_id']])) {
                CustomerController::createBilling((int)$p['customer_id'], ['bill_partner_id' => $id, 'is_default' => 1] + $in);
            }
        }
        return ['id' => $id] + self::links($id);
    }

    public function update(Request $req): array
    {
        $id = $req->id();
        self::save($req->input(), $id);
        return ['ok' => true] + self::links($id);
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
            'biz_no' => Input::str($in, 'biz_no', 20),
            'is_customer' => Input::bool($in, 'is_customer'),
            'is_operator' => Input::bool($in, 'is_operator'),
            'is_carrier' => Input::bool($in, 'is_carrier'),
            'address' => Input::str($in, 'address'),
            'bank_info' => Input::str($in, 'bank_info', 100),
            'memo' => Input::str($in, 'memo', 1000),
            'status' => isset(self::STATUSES[$in['status'] ?? '']) ? $in['status'] : 'active',
        ] + PlaceController::regionFrom($in, '', 'address');
        Input::required($data, ['name' => '상호명']);
        $errors = [];
        if (!$data['is_customer'] && !$data['is_operator'] && !$data['is_carrier']) {
            $errors['types'] = '구분(고객사·운영사·협력사)을 하나 이상 고르세요.';
        }
        $contacts = self::validateContacts($in['contacts'] ?? [], $errors);
        if ($errors) {
            throw HttpException::validation($errors);
        }
        $centerId = Input::int($in, 'center_id');
        $kind = ($in['carrier_kind'] ?? '') === 'own' ? 'own' : 'partner';

        return Db::transaction(function () use ($data, $id, $before, $contacts, $centerId, $kind) {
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
            self::syncLinks($id, $centerId, $kind);
            Audit::log('transport', 'partner', $id, $before ? 'update' : 'create', $before ? Audit::diff($before, $data) + ['contacts' => count($contacts)] : $data + ['contacts' => count($contacts)]);
            return $id;
        });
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

    /** 연결된 customers / carriers 줄을 거래처 내용에 맞춤 */
    public static function syncLinks(int $id, ?int $centerId = null, ?string $kind = null): void
    {
        $p = Db::one('SELECT * FROM partners WHERE id = ?', [$id]);
        $pc = Db::one('SELECT name, phone FROM partner_contacts WHERE partner_id = ? ORDER BY is_primary DESC, sort, id LIMIT 1', [$id]);
        $common = [
            'name' => $p['name'],
            'biz_no' => $p['biz_no'],
            'contact_name' => $pc['name'] ?? null,
            'contact_phone' => $pc['phone'] ?? null,
            'memo' => $p['memo'] !== null ? mb_substr($p['memo'], 0, 500) : null,
        ];
        $now = date('Y-m-d H:i:s');

        // 고객사
        if ($p['is_customer']) {
            $row = $common + ['active' => (int)($p['status'] === 'active'), 'center_id' => $centerId];
            if ($p['customer_id']) {
                Db::update('customers', $row + ['updated_at' => $now], (int)$p['customer_id']);
            } else {
                $cid = Db::insert('customers', $row);
                Db::update('partners', ['customer_id' => $cid], $id);
            }
        } elseif ($p['customer_id']) {
            Db::query('UPDATE customers SET active = 0, updated_at = ? WHERE id = ?', [$now, $p['customer_id']]);
        }

        // 협력사
        if ($p['is_carrier']) {
            $row = $common + ['active' => (int)($p['status'] === 'active'), 'bank_info' => $p['bank_info'], 'kind' => $kind ?? 'partner'];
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
        Db::query('UPDATE billing_accounts SET name = ?, biz_no = ? WHERE bill_partner_id = ?', [$p['name'], $p['biz_no'], $id]);
        // 운영사로 지정된 센터: 고객사 연결 맞춤 (외부 고객사 계정의 센터 범위에 씀)
        Db::query('UPDATE centers SET customer_id = (SELECT customer_id FROM partners WHERE id = ?) WHERE operator_id = ?', [$id, $id]);
    }
}
