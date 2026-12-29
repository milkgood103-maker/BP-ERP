<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/**
 * 월 정산 진행판 (12-29): 한 달 정산이 고객사마다 어디까지 왔는지.
 *  - 자료 → 확인 → 확정은 정산 검증, 메일은 정산서 출력에서 저절로 읽음. 계산서와 입금(지급)만 여기서 적음
 *  - 입금액은 은행과 이어지지 않으므로 사람이 확인해 날짜를 적는 것
 */
class ProgressController
{
    public function index(Request $req): array
    {
        self::guard();
        $docs = (new DocumentController())->index($req);
        $ym = $docs['ym'];
        $marks = [];
        foreach (Db::all('SELECT * FROM settlement_marks WHERE ym = ?', [$ym]) as $m) {
            $marks[Documents::key($m['customer_name'], $m['party_name'], $m['party_role'])] = self::mark($m);
        }
        $out = [];
        $at = function (string $c) use (&$out): void {
            $out[$c] ??= ['customer' => $c, 'sections' => [], 'docs' => []];
        };
        foreach (SettlementController::plan($ym) as $p) {
            $at($p['customer']);
            $out[$p['customer']]['sections'] += array_fill_keys($p['sections'], 'none');
        }
        // 확인 중인 줄이 하나라도 있으면 아직 확정 전
        foreach (Db::all("SELECT r.customer_name, r.section, SUM(s.status = 'confirmed') AS done, SUM(s.status <> 'confirmed') AS open
            FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE s.ym = ? GROUP BY r.customer_name, r.section", [$ym]) as $r) {
            $at($r['customer_name']);
            $out[$r['customer_name']]['sections'][$r['section']] = (int)$r['open'] ? 'draft' : 'done';
        }
        foreach ($docs['items'] as $d) {
            $at($d['customer']);
            $k = Documents::key($d['customer'], $d['party'], $d['role']);
            foreach ($d['groups'] as $section => $won) { // 정산 없이 정산서에 직접 적은 항목도 확정으로 봄
                if ($won && isset(SettlementController::SECTIONS[$section]) && ($out[$d['customer']]['sections'][$section] ?? 'none') === 'none') {
                    $out[$d['customer']]['sections'][$section] = 'done';
                }
            }
            $out[$d['customer']]['docs'][] = ['party' => $d['party'], 'role' => $d['role'], 'levels' => $d['levels'], 'supply' => $d['supply'], 'total' => $d['total'], 'unknown' => $d['unknown'], 'mailed_at' => $d['mailed_at'], 'mail_changed' => $d['mail_changed'],
                'mark' => $marks[$k] ?? null];
        }
        ksort($out);
        $order = array_keys(SettlementController::SECTIONS);
        foreach ($out as &$c) {
            uksort($c['sections'], fn($a, $b) => array_search($a, $order, true) <=> array_search($b, $order, true));
            $c['sections'] = (object)$c['sections'];
        }
        unset($c);
        // 지난 달들에 계산서를 냈는데 아직 입금(지급) 전인 것
        $late = array_map(fn($m) => ['ym' => $m['ym'], 'customer' => $m['customer_name'], 'party' => $m['party_name'], 'role' => $m['party_role']] + self::mark($m),
            Db::all('SELECT * FROM settlement_marks WHERE ym < ? AND invoiced_on IS NOT NULL AND paid_on IS NULL ORDER BY COALESCE(due_on, invoiced_on)', [$ym]));
        return ['ym' => $ym, 'months' => $docs['months'], 'items' => array_values($out), 'late' => $late, 'names' => SettlementController::SECTIONS];
    }

    private static function mark(array $m): array
    {
        return ['invoiced_on' => $m['invoiced_on'], 'due_on' => $m['due_on'], 'paid_on' => $m['paid_on'], 'amount' => $m['amount'] === null ? null : (float)$m['amount'], 'memo' => $m['memo']];
    }

    /** {ym, customer, party, role, invoiced_on, due_on, paid_on, amount, memo} 모두 비우면 지움 */
    public function save(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $key = ['ym' => (string)($in['ym'] ?? ''), 'customer_name' => Input::str($in, 'customer', 100) ?? '', 'party_name' => Input::str($in, 'party', 100) ?? '', 'party_role' => (string)($in['role'] ?? '')];
        if (!preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $key['ym']) || $key['customer_name'] === '' || $key['party_name'] === '' || !in_array($key['party_role'], ['customer', 'partner'], true)) {
            throw new HttpException(422, '어느 정산서인지 알 수 없습니다. 새로 고친 뒤 다시 해 주세요.');
        }
        $data = [];
        foreach (['invoiced_on' => '계산서 날짜', 'due_on' => '예정일', 'paid_on' => '입금일'] as $k => $label) {
            $v = Input::str($in, $k, 10);
            if ($v !== null && (!preg_match('/^(20\d\d)-(\d\d)-(\d\d)$/', $v, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1]))) {
                throw HttpException::validation([$k => "{$label}를 확인해 주세요."]);
            }
            $data[$k] = $v;
        }
        if ($data['paid_on'] !== null && $data['paid_on'] > date('Y-m-d')) {
            throw HttpException::validation(['paid_on' => '실제로 확인한 날짜를 적어 주세요. 앞날은 예정일에 적습니다.']);
        }
        $won = str_replace([',', ' '], '', (string)($in['amount'] ?? ''));
        if ($won !== '' && !preg_match('/^-?\d{1,12}$/', $won)) {
            throw HttpException::validation(['amount' => '금액을 확인해 주세요.']);
        }
        $data += ['amount' => $won === '' ? null : (int)$won, 'memo' => Input::str($in, 'memo', 300)];
        Db::transaction(function () use ($key, $data) {
            $where = 'ym = ? AND customer_name = ? AND party_name = ? AND party_role = ?';
            $old = Db::one("SELECT * FROM settlement_marks WHERE $where FOR UPDATE", array_values($key));
            if (!array_filter($data, fn($v) => $v !== null)) {
                Db::query("DELETE FROM settlement_marks WHERE $where", array_values($key));
            } elseif ($old) {
                Db::update('settlement_marks', $data + ['updated_by' => Auth::id()], (int)$old['id']);
            } else {
                Db::insert('settlement_marks', $key + $data + ['updated_by' => Auth::id()]);
            }
            Audit::log('settlement', 'mark', $old ? (int)$old['id'] : null, 'update', $key + ($old ? Audit::diff($old, $data) : array_filter($data, fn($v) => $v !== null)));
        });
        return ['ok' => true];
    }

    private static function guard(): void
    {
        SettlementController::guard();
        try { // 업로드 뒤 setup.php(136) 전
            Db::value('SELECT 1 FROM settlement_marks LIMIT 1');
        } catch (\PDOException $e) {
            throw $e->getCode() === '42S02' ? new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.') : $e;
        }
    }
}
