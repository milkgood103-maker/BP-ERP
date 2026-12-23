<?php
declare(strict_types=1);

namespace App\Modules\Outsource;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Attendance\AttendanceController;
use App\Modules\Attendance\Judge;
use App\Modules\Core\SignupController;

/**
 * 외부 인력비 (12-23 사용자): 백암센터는 고객사에 청구하므로 매출·매입, 원삼센터는 매입만. 센터마다 화면에서 설정함.
 * 급여가 아니라 인력을 보낸 곳에 주는 돈이고, 실제 지급액과 증빙 유무를 사실대로 적음. 이력(audit_logs)에는 금액을 적지 않음
 */
class LaborController
{
    use Fields;

    public function rules(Request $req): array
    {
        $since = date('Y-m-d', strtotime('-120 day'));
        $list = fn(string $col) => array_column(Db::all("SELECT DISTINCT $col AS v FROM attendance_scans WHERE $col IS NOT NULL AND $col <> '' AND removed_at IS NULL AND work_date >= ? ORDER BY $col", [$since]), 'v');
        return ['items' => $this->versions(), 'centers' => $list('center'), 'jobs' => $list('job'), 'units' => LaborCalc::UNITS, 'proofs' => LaborCalc::PROOFS,
            'customers' => array_column(Db::all("SELECT DISTINCT COALESCE(NULLIF(short_name, ''), name) AS v FROM partners WHERE is_customer = 1 AND status = 'active' ORDER BY 1"), 'v')];
    }

    public function saveRules(Request $req): array
    {
        $ym = $this->ym($req->get('from_ym'), 'from_ym');
        $rules = $seen = [];
        foreach ((array)$req->get('rules', []) as $r) {
            $center = is_array($r) ? Input::str($r, 'center', 100) : null;
            if ($center === null) {
                continue;
            }
            $x = ['center' => $center, 'job' => Input::str($r, 'job', 100), 'sale' => Input::bool($r, 'sale'), 'customer' => Input::str($r, 'customer', 100), 'supplier' => Input::str($r, 'supplier', 100), 'unit' => ($r['unit'] ?? '') === 'hour' ? 'hour' : 'day'];
            $x['key'] = $center . '|' . $x['job'];
            if (isset($seen[$x['key']])) {
                throw new HttpException(422, "$center 의 같은 업무가 두 번 있습니다.");
            }
            $seen[$x['key']] = true;
            if ($x['sale'] && $x['customer'] === null) {
                throw new HttpException(422, "$center 은(는) 매출이 발생하는 센터라 고객사를 골라 주세요.");
            }
            foreach (LaborCalc::PRICES as $k) {
                $x[$k] = $this->number($r[$k] ?? '', "$center 단가", 0, 1e7) ?? 0;
            }
            $rules[] = $x;
        }
        $people = [];
        foreach ((array)$req->get('people', []) as $name) {
            $name = Input::str(['n' => $name], 'n', 80);
            if ($name !== null) {
                $people[SignupController::nameKey($name)] = $name;
            }
        }
        $data = ['rules' => $rules, 'people' => array_values($people)];
        Db::query('INSERT INTO labor_rules (from_ym, data, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data), updated_by = VALUES(updated_by)', [$ym, json_encode($data, JSON_UNESCAPED_UNICODE), Auth::id()]);
        Audit::log('labor', 'rule', 0, 'save', ['from_ym' => $ym, 'centers' => array_column($rules, 'center'), 'people' => count($people)]);
        return ['ok' => true];
    }

    public function month(Request $req): array
    {
        return $this->view($this->ym($req->query('ym', date('Y-m'))));
    }

    /** 직접 고친 일수·시간. 빈칸은 출퇴근 기록대로 */
    public function saveMonth(Request $req): array
    {
        $ym = $this->ym($req->get('ym'));
        $qty = [];
        foreach ((array)$req->get('qty', []) as $id => $row) {
            foreach (LaborCalc::QTY as $k) {
                $v = $this->number(((array)$row)[$k] ?? '', '일수·시간', 0, 744);
                if ($v !== null) {
                    $qty[(string)$id][$k] = $v;
                }
            }
        }
        Db::transaction(function () use ($ym, $qty) {
            $this->lock($ym);
            Db::query('UPDATE labor_months SET edits = ? WHERE ym = ?', [json_encode($qty, JSON_UNESCAPED_UNICODE), $ym]);
        });
        Audit::log('labor', 'month', 0, 'update', ['ym' => $ym, 'edited' => count($qty)]);
        return $this->view($ym);
    }

    /** 실제 지급 내역. 확정한 뒤에 지급하는 경우가 많아 언제나 적을 수 있음 */
    public function savePays(Request $req): array
    {
        $ym = $this->ym($req->get('ym'));
        $pays = [];
        foreach ((array)$req->get('pays', []) as $p) {
            $p = (array)$p;
            $amount = $this->number($p['amount'] ?? '', '지급액', 0, 1e10);
            if ($amount === null) {
                continue;
            }
            $day = $this->day($p['paid_on'] ?? null, '지급');
            if ($day === null) {
                throw new HttpException(422, '지급일을 적어 주세요.');
            }
            if (!isset(LaborCalc::PROOFS[$p['proof'] ?? ''])) {
                throw new HttpException(422, '증빙을 골라 주세요. 없으면 [증빙 없음]을 고르면 됩니다.');
            }
            $pays[] = ['paid_on' => $day, 'payee' => Input::str($p, 'payee', 100), 'amount' => $amount, 'proof' => $p['proof'], 'memo' => Input::str($p, 'memo', 200)];
        }
        usort($pays, fn($a, $b) => strcmp($a['paid_on'], $b['paid_on']));
        Db::query('INSERT INTO labor_months (ym, pays) VALUES (?, ?) ON DUPLICATE KEY UPDATE pays = VALUES(pays)', [$ym, json_encode($pays, JSON_UNESCAPED_UNICODE)]);
        Audit::log('labor', 'pay', 0, 'save', ['ym' => $ym, 'rows' => count($pays), 'no_proof' => count(array_filter($pays, fn($p) => $p['proof'] === 'none'))]);
        return $this->view($ym);
    }

    public function confirm(Request $req): array
    {
        $ym = $this->ym($req->get('ym'));
        if ($ym >= date('Y-m')) {
            throw new HttpException(422, '이 달이 아직 끝나지 않았습니다.');
        }
        Db::transaction(function () use ($ym, $req) {
            $r = $this->calc($ym, $this->lock($ym));
            if (!$r['rows']) {
                throw new HttpException(422, '정산할 사람이 없습니다.');
            }
            if ($r['total']['sell'] !== (int)$req->get('sell') || $r['total']['buy'] !== (int)$req->get('buy')) {
                throw new HttpException(409, '금액이 화면을 연 뒤 바뀌었습니다. 새로고침하고 다시 확인해 주세요.');
            }
            Db::query('UPDATE labor_months SET result = ?, confirmed_at = ?, confirmed_by = ? WHERE ym = ?', [json_encode($r, JSON_UNESCAPED_UNICODE), date('Y-m-d H:i:s'), Auth::id(), $ym]);
        });
        Audit::log('labor', 'month', 0, 'confirm', ['ym' => $ym]);
        return $this->view($ym);
    }

    public function release(Request $req): array
    {
        $ym = $this->ym($req->get('ym'));
        Db::query('UPDATE labor_months SET result = NULL, confirmed_at = NULL, confirmed_by = NULL WHERE ym = ?', [$ym]);
        Audit::log('labor', 'month', 0, 'release', ['ym' => $ym]);
        return $this->view($ym);
    }

    // ---- 아래는 계산 준비 ----

    private function view(string $ym): array
    {
        $this->versions(); // 표가 없으면 안내
        $m = Db::one('SELECT * FROM labor_months WHERE ym = ?', [$ym]);
        $r = ($m['result'] ?? null) !== null ? json_decode($m['result'], true) : $this->calc($ym, $m);
        $pays = json_decode($m['pays'] ?? '', true) ?: [];
        return $r + ['ym' => $ym, 'edits' => (object)(json_decode($m['edits'] ?? '', true) ?: []), 'pays' => $pays, 'paid' => LaborCalc::paid($pays), 'confirmed_at' => $m['confirmed_at'] ?? null, 'open' => $ym >= date('Y-m')];
    }

    private function calc(string $ym, ?array $m): array
    {
        $v = null;
        foreach ($this->versions() as $x) {
            if ($x['from_ym'] <= $ym) {
                $v = $x;
                break;
            }
        }
        $rules = $v['data']['rules'] ?? [];
        $people = [];
        foreach ($v['data']['people'] ?? [] as $name) {
            $people[SignupController::nameKey($name)] = $name;
        }
        $edits = json_decode($m['edits'] ?? '', true) ?: [];
        $known = $this->known();
        $grace = AttendanceController::graceSet();
        $days = $others = $lost = [];
        foreach (Db::all('SELECT * FROM attendance_scans WHERE work_date BETWEEN ? AND ? AND removed_at IS NULL ORDER BY work_date, scanned_at', ["$ym-01", date('Y-m-t', strtotime("$ym-01"))]) as $s) {
            $days[$s['worker_key']][$s['work_date']][] = $s;
        }
        $rows = [];
        foreach ($days as $key => $list) {
            $by = [];
            foreach ($list as $date => $scans) {
                $x = Judge::day($scans, $grace, time());
                $i = LaborCalc::match($rules, $x['center'], $x['job']);
                if (isset($people[$key])) {
                    if ($i === null) {
                        $lost[$key]['name'] = $people[$key];
                        $lost[$key]['center'] = $x['center'];
                        $lost[$key]['days'] = ($lost[$key]['days'] ?? 0) + 1;
                    } else {
                        $by[$i][] = $x;
                    }
                } elseif ($i !== null && !isset($known[$key])) {
                    $others[$key] = ['name' => $x['worker'], 'company' => $x['company'], 'center' => $x['center'], 'days' => ($others[$key]['days'] ?? 0) + 1];
                }
            }
            foreach ($by as $i => $xs) {
                $h = LaborCalc::hours($xs, date('Y-m-d'));
                $rows[] = $this->row($key, $people[$key], $rules[$i], $h['qty'], $edits, $h['warn'], isset($known[$key]));
            }
        }
        usort($rows, fn($a, $b) => [$a['center'], $a['job'], $a['name']] <=> [$b['center'], $b['job'], $b['name']]);
        $centers = [];
        foreach ($rules as $r) {
            $mine = array_values(array_filter($rows, fn($x) => $x['rule'] === $r['key']));
            $centers[] = $r + ['count' => count($mine), 'days' => array_sum(array_map(fn($x) => $x['qty']['days'], $mine)), 'sum' => LaborCalc::sum($mine)];
        }
        return ['from_ym' => $v['from_ym'] ?? null, 'rows' => $rows, 'centers' => $centers, 'total' => LaborCalc::sum($rows), 'others' => array_values($others), 'lost' => array_values($lost)];
    }

    private function row(string $key, string $name, array $rule, array $auto, array $edits, array $warn, bool $known): array
    {
        $id = $key . '|' . $rule['key'];
        $q = ($edits[$id] ?? []) + $auto;
        if (!$rule['buy']) {
            $warn[] = '지급 단가가 0원입니다';
        }
        if ($rule['sale'] && !$rule['sell']) {
            $warn[] = '청구 단가가 0원입니다';
        }
        if ($q['ot'] > 0 && (!$rule['buy_ot'] || ($rule['sale'] && !$rule['sell_ot']))) {
            $warn[] = '연장이 있는데 연장 단가가 0원입니다';
        }
        if ($known) {
            $warn[] = '급여 관리나 도급 관리에도 있는 이름입니다. 두 번 지급되지 않는지 확인해 주세요';
        }
        return ['id' => $id, 'name' => $name, 'rule' => $rule['key'], 'center' => $rule['center'], 'job' => $rule['job'], 'unit' => $rule['unit'], 'sale' => $rule['sale'], 'auto' => $auto, 'qty' => $q, 'warn' => $warn] + LaborCalc::money($rule, $q);
    }

    /** 급여 설정이 있는 직원과 도급사 인원의 근태 이름 */
    private function known(): array
    {
        $out = [];
        foreach (Db::all('SELECT DISTINCT u.name, u.attendance_name FROM users u JOIN payroll_profiles p ON p.user_id = u.id WHERE u.active = 1') as $u) {
            $out[SignupController::nameKey($u['attendance_name'] ?: $u['name'])] = true;
        }
        foreach (Db::all('SELECT data FROM outsource_rates') as $r) {
            foreach (json_decode($r['data'], true)['people'] ?? [] as $p) {
                $out[SignupController::nameKey($p['name'])] = true;
            }
        }
        return $out;
    }

    /** 새 설정부터 */
    private function versions(): array
    {
        try {
            $all = Db::all('SELECT from_ym, data FROM labor_rules ORDER BY from_ym DESC');
        } catch (\PDOException $e) {
            throw new HttpException(503, '외부 인력비 표가 아직 준비되지 않았습니다. setup.php 로 DB 업데이트(101)를 먼저 실행해 주세요.');
        }
        return array_map(fn($r) => ['from_ym' => $r['from_ym'], 'data' => json_decode($r['data'], true)], $all);
    }

    /** 확정하지 않은 달만 */
    private function lock(string $ym): array
    {
        Db::query('INSERT IGNORE INTO labor_months (ym) VALUES (?)', [$ym]);
        $m = Db::one('SELECT * FROM labor_months WHERE ym = ? FOR UPDATE', [$ym]);
        if ($m['result'] !== null) {
            throw new HttpException(409, '확정한 달입니다. 확정을 풀고 고쳐 주세요.');
        }
        return $m;
    }
}
