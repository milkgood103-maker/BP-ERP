<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/** 고객사 · 청구처 */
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

    public function store(Request $req): array
    {
        $in = $req->input();
        $data = $this->validate($in);
        $id = Db::transaction(function () use ($data, $in) {
            $id = Db::insert('customers', $data);
            // 첫 청구처는 고객사 본인으로 자동 생성 (원치 않으면 수정/추가)
            // 고객사 등록 화면에서 청구처 정보도 같이 받음
            if (!empty($in['create_default_billing'])) {
                $email = Input::str($in, 'tax_email', 150);
                if ($email && !filter_var($email, FILTER_VALIDATE_EMAIL)) {
                    throw HttpException::validation(['tax_email' => '이메일 형식이 올바르지 않습니다.']);
                }
                Db::insert('billing_accounts', [
                    'customer_id' => $id,
                    'name' => Input::str($in, 'billing_name', 100) ?? $data['name'],
                    'biz_no' => Input::str($in, 'billing_biz_no', 20) ?? $data['biz_no'],
                    'tax_email' => $email,
                    'closing_rule' => Input::str($in, 'closing_rule', 50),
                    'payment_terms' => Input::str($in, 'payment_terms', 50),
                    'is_default' => 1,
                ]);
            }
            return $id;
        });
        Audit::log('transport', 'customer', $id, 'create', $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM customers WHERE id = ?', [$id]) ?? throw new HttpException(404, '고객사가 없습니다.');
        $data = $this->validate($req->input());
        $data['updated_at'] = date('Y-m-d H:i:s');
        Db::update('customers', $data, $id);
        Audit::log('transport', 'customer', $id, 'update', Audit::diff($before, $data));
        return ['ok' => true];
    }

    public function storeBilling(Request $req): array
    {
        $customerId = $req->id();
        if (!Db::value('SELECT id FROM customers WHERE id = ?', [$customerId])) {
            throw new HttpException(404, '고객사가 없습니다.');
        }
        $data = $this->validateBilling($req->input()) + ['customer_id' => $customerId];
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
        return ['id' => $id];
    }

    public function updateBilling(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM billing_accounts WHERE id = ?', [$id]) ?? throw new HttpException(404, '청구처가 없습니다.');
        $data = $this->validateBilling($req->input());
        Db::transaction(function () use ($data, $before, $id) {
            if ($data['is_default']) {
                Db::query('UPDATE billing_accounts SET is_default = 0 WHERE customer_id = ?', [$before['customer_id']]);
            }
            Db::update('billing_accounts', $data, $id);
        });
        Audit::log('transport', 'billing_account', $id, 'update', Audit::diff($before, $data));
        return ['ok' => true];
    }

    private function validate(array $in): array
    {
        $data = [
            'name' => Input::str($in, 'name', 100),
            'biz_no' => Input::str($in, 'biz_no', 20),
            'center_id' => Input::int($in, 'center_id'),
            'contact_name' => Input::str($in, 'contact_name', 50),
            'contact_phone' => Input::str($in, 'contact_phone', 30),
            'memo' => Input::str($in, 'memo', 500),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        Input::required($data, ['name' => '상호']);
        return $data;
    }

    private function validateBilling(array $in): array
    {
        $data = [
            'name' => Input::str($in, 'name', 100),
            'biz_no' => Input::str($in, 'biz_no', 20),
            'tax_email' => Input::str($in, 'tax_email', 150),
            'closing_rule' => Input::str($in, 'closing_rule', 50),
            'payment_terms' => Input::str($in, 'payment_terms', 50),
            'is_default' => Input::bool($in, 'is_default'),
            'note' => Input::str($in, 'note'),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ];
        Input::required($data, ['name' => '청구처명']);
        if ($data['tax_email'] && !filter_var($data['tax_email'], FILTER_VALIDATE_EMAIL)) {
            throw HttpException::validation(['tax_email' => '이메일 형식이 올바르지 않습니다.']);
        }
        return $data;
    }
}
