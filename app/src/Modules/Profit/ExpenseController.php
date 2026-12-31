<?php
declare(strict_types=1);

namespace App\Modules\Profit;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Settlement\SettlementController;

/** 지출 관리 (12-29): 다른 메뉴에 없는 비용(임대료·통신비 등). 매달 나가는 것은 한 번만 적음 */
class ExpenseController
{
    private const CATEGORIES = ['임대료', '관리비·공과금', '통신·프로그램', '장비·수리', '차량·유류', '보험·세금', '수수료', '복리후생', '기타'];

    public function index(Request $req): array
    {
        ProfitController::guard();
        $ym = ProfitController::ym((string)$req->query('ym', date('Y-m')));
        $items = array_map(fn($r) => ['id' => (int)$r['id'], 'amount' => (int)$r['amount'], 'monthly' => $r['to_ym'] !== $r['from_ym']] + array_intersect_key($r, array_flip(['from_ym', 'to_ym', 'category', 'item', 'center', 'customer_name', 'memo'])),
            Db::all('SELECT * FROM expenses WHERE from_ym <= ? AND (to_ym IS NULL OR to_ym >= ?) ORDER BY category, item, id', [$ym, $ym]));
        return ['ym' => $ym, 'items' => $items, 'can_edit' => Auth::can('expense.edit'), 'centers' => ProfitController::centers(), 'customers' => SettlementController::customers(),
            'categories' => array_values(array_unique([...self::CATEGORIES, ...array_column(Db::all('SELECT DISTINCT category FROM expenses'), 'category')]))];
    }

    public function store(Request $req): array
    {
        ProfitController::guard();
        $data = $this->data($req->input()) + ['created_by' => Auth::id()];
        $id = Db::insert('expenses', $data);
        Audit::log('profit', 'expense', $id, 'create', $data);
        return ['id' => $id];
    }

    /** {since} 가 있으면 그 달부터 새 금액으로: 앞 달까지는 예전 줄로 남김 */
    public function update(Request $req): array
    {
        ProfitController::guard();
        $in = $req->input();
        $data = $this->data($in, Db::one('SELECT center, customer_name FROM expenses WHERE id = ?', [$req->id()]) ?? []);
        $since = Input::str($in, 'since', 7);
        Db::transaction(function () use ($req, $data, $since) {
            $old = $this->lock($req->id());
            if ($since !== null && ProfitController::ym($since) > $old['from_ym']) {
                if ($old['to_ym'] !== null && $since > $old['to_ym']) {
                    throw HttpException::validation(['from_ym' => '이미 끝난 지출입니다.']);
                }
                Db::update('expenses', ['to_ym' => date('Y-m', strtotime("$since-01 -1 month")), 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$old['id']);
                $id = Db::insert('expenses', ['from_ym' => $since] + $data + ['created_by' => Auth::id()]);
                Audit::log('profit', 'expense', (int)$old['id'], 'change', ['since' => $since, 'new' => $id] + Audit::diff($old, $data));
                return;
            }
            Db::update('expenses', $data + ['updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$old['id']);
            Audit::log('profit', 'expense', (int)$old['id'], 'update', Audit::diff($old, $data));
        });
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        ProfitController::guard();
        Db::transaction(function () use ($req) {
            $old = $this->lock($req->id());
            Db::query('DELETE FROM expenses WHERE id = ?', [$old['id']]);
            Audit::log('profit', 'expense', (int)$old['id'], 'delete', $old);
        });
        return ['ok' => true];
    }

    private function lock(int $id): array
    {
        return Db::one('SELECT * FROM expenses WHERE id = ? FOR UPDATE', [$id]) ?? throw new HttpException(404, '없는 지출입니다.');
    }

    private function data(array $in, array $was = []): array
    {
        $err = [];
        $from = (string)Input::str($in, 'from_ym', 7);
        $to = Input::str($in, 'to_ym', 7);
        $ok = fn(?string $v) => preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', (string)$v);
        if (!$ok($from)) {
            $err['from_ym'] = '달을 골라 주세요.';
        }
        if (!Input::bool($in, 'monthly')) {
            $to = $from;
        } elseif ($to !== null && (!$ok($to) || $to < $from)) {
            $err['to_ym'] = '끝월은 시작월보다 뒤여야 합니다.';
        }
        $won = str_replace([',', ' '], '', (string)($in['amount'] ?? ''));
        if (!preg_match('/^\d{1,12}$/', $won) || !(int)$won) {
            $err['amount'] = '금액을 적어 주세요.';
        }
        $item = Input::str($in, 'item', 100);
        if ($item === null) {
            $err['item'] = '무엇에 쓴 돈인지 적어 주세요.';
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        // 등록된 이름만 (12-31 사용자)
        $center = \App\Modules\Core\Names::center(Input::str($in, 'center', 100), 'center', '센터', $was['center'] ?? null);
        $customer = \App\Modules\Core\Names::partner(Input::str($in, 'customer_name', 100), 'customer_name', '고객사', $was['customer_name'] ?? null, SettlementController::customers());
        return ['from_ym' => $from, 'to_ym' => $to, 'category' => Input::str($in, 'category', 30) ?? '기타', 'item' => $item, 'amount' => (int)$won, 'center' => $center, 'customer_name' => $customer, 'memo' => Input::str($in, 'memo', 300)];
    }
}
