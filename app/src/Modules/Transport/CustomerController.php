<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/** 고객사 · 청구처 (고객사 자체 정보는 거래처 화면에서 관리: PartnerController) */
class CustomerController
{
    public function index(Request $req): array
    {
        $where = '1=1';
        $params = [];
        if ($q = $req->query('q')) {
            $where .= ' AND (c.name LIKE ? OR c.biz_no LIKE ?)';
            $params[] = "%$q%";
            $params[] = "%$q%";
        }
        $rows = Db::all(
            "SELECT c.*, ce.name AS center_name,
                    (SELECT COUNT(*) FROM billing_accounts b WHERE b.customer_id = c.id AND b.active = 1) AS billing_count,
                    (SELECT COUNT(*) FROM users u WHERE u.role = 'customer' AND u.partner_id = c.id AND u.active = 1) AS portal_users
             FROM customers c LEFT JOIN centers ce ON ce.id = c.center_id
             WHERE $where ORDER BY c.active DESC, c.name",
            $params
        );
        return ['items' => $rows];
    }

    public function show(Request $req): array
    {
        $c = Db::one('SELECT * FROM customers WHERE id = ?', [$req->id()]) ?? throw new HttpException(404, '고객사가 없습니다.');
        $c['billing_accounts'] = Db::all('SELECT * FROM billing_accounts WHERE customer_id = ? ORDER BY active DESC, is_default DESC, name', [$c['id']]);
        return $c;
    }

    /** 배차 화면의 "새 고객사" 빠른 등록. 거래처(구분: 고객사)로 만들고 고객사 번호를 돌려줌 */
    public function store(Request $req): array
    {
        $in = $req->input();
        $contacts = [];
        if (!empty($in['contact_name']) || !empty($in['contact_phone'])) {
            $contacts[] = ['name' => $in['contact_name'] ?? null, 'phone' => $in['contact_phone'] ?? null, 'is_primary' => 1];
        }
        $pid = PartnerController::save([
            'name' => $in['name'] ?? null, 'biz_no' => $in['biz_no'] ?? null, 'memo' => $in['memo'] ?? null,
            'is_customer' => 1, 'status' => 'active', 'center_id' => $in['center_id'] ?? null, 'contacts' => $contacts,
        ]);
        $cid = (int)Db::value('SELECT customer_id FROM partners WHERE id = ?', [$pid]);
        if (!empty($in['create_default_billing'])) {
            self::createBilling($cid, ['bill_partner_id' => $pid, 'is_default' => 1] + $in);
        }
        return ['id' => $cid, 'partner_id' => $pid];
    }

    public function storeBilling(Request $req): array
    {
        $customerId = $req->id();
        if (!Db::value('SELECT id FROM customers WHERE id = ?', [$customerId])) {
            throw new HttpException(404, '고객사가 없습니다.');
        }
        return ['id' => self::createBilling($customerId, $req->input())];
    }

    /** 청구처 추가: 청구 받는 곳은 거래처 중에서 선택 (bill_partner_id) */
    public static function createBilling(int $customerId, array $in): int
    {
        $data = self::validateBilling($in) + ['customer_id' => $customerId];
        $id = Db::transaction(function () use ($data, $customerId) {
            $hasDefault = Db::value('SELECT id FROM billing_accounts WHERE customer_id = ? AND is_default = 1 AND active = 1', [$customerId]);
            if (!$hasDefault) {
                $data['is_default'] = 1;
            }
            if ($data['is_default']) {
                Db::query('UPDATE billing_accounts SET is_default = 0 WHERE customer_id = ?', [$customerId]);
            }
            return Db::insert('billing_accounts', $data);
        });
        Audit::log('transport', 'billing_account', $id, 'create', $data);
        return $id;
    }

    public function updateBilling(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM billing_accounts WHERE id = ?', [$id]) ?? throw new HttpException(404, '청구처가 없습니다.');
        $data = self::validateBilling($req->input());
        Db::transaction(function () use ($data, $before, $id) {
            if ($data['is_default']) {
                Db::query('UPDATE billing_accounts SET is_default = 0 WHERE customer_id = ?', [$before['customer_id']]);
            }
            Db::update('billing_accounts', $data, $id);
        });
        Audit::log('transport', 'billing_account', $id, 'update', Audit::diff($before, $data));
        return ['ok' => true];
    }

    private static function validateBilling(array $in): array
    {
        $partnerId = Input::int($in, 'bill_partner_id');
        $partner = $partnerId ? Db::one('SELECT id, name, biz_no FROM partners WHERE id = ?', [$partnerId]) : null;
        if (!$partner) {
            throw HttpException::validation(['bill_partner_id' => '청구처를 거래처에서 고르세요.']);
        }
        $data = [
            'bill_partner_id' => (int)$partner['id'],
            'name' => $partner['name'],
            'biz_no' => $partner['biz_no'],
            'tax_email' => Input::str($in, 'tax_email', 150),
            'closing_rule' => Input::str($in, 'closing_rule', 50),
            'payment_terms' => Input::str($in, 'payment_terms', 50),
            'is_default' => Input::bool($in, 'is_default'),
            'note' => Input::str($in, 'note'),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        if ($data['tax_email'] && !filter_var($data['tax_email'], FILTER_VALIDATE_EMAIL)) {
            throw HttpException::validation(['tax_email' => '이메일 형식이 올바르지 않습니다.']);
        }
        return $data;
    }
}
