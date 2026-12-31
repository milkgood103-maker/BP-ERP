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
use App\Modules\Attendance\Fixes;
use App\Modules\Attendance\Judge;
use App\Modules\Core\Affiliation;
use App\Modules\Core\SignupController;
use App\Modules\Payroll\Groups;

/**
 * 임시직 관리 (12-23 사용자, v204 의 이름은 외부 인력비): 센터마다 청구·지급 단가를 두고, 그날 출근을 찍은 센터의 단가로 매출·매입을 계산.
 * 한 센터에 인력을 보낸 곳마다 단가 줄을 둘 수 있음. 보낸 곳이 둘 이상인 센터만 사람마다 보낸 곳을 한 번 정하고 기억함(labor_people).
 * 이름을 미리 적지 않음(오늘은 원삼, 내일은 백암일 수 있음). 직원 등록의 직급 '임시직'이나 급여 관리의 임시직(3.3%)과는 다른 사람들.
 * 지급은 주급: 월~토를 그 주 토요일에(일요일에 일한 것은 다음 토요일). 월 손익은 날짜대로 나눔.
 * 급여가 아니라 인력을 보낸 곳에 주는 돈이고, 실제 지급액과 증빙 유무를 사실대로 적음. 이력(audit_logs)에는 금액을 적지 않음
 */
class LaborController
{
    use Fields;

    private const WEEKS = 53; // 지급 목록은 최근 1년

    public function rules(Request $req): array
    {
        return ['items' => $this->versions(), 'proofs' => LaborCalc::PROOFS, 'customers' => $this->partners('customer'), 'suppliers' => $this->partners('labor'),
            'centers' => array_column(Db::all("SELECT DISTINCT center AS v FROM attendance_scans WHERE center IS NOT NULL AND center <> '' AND removed_at IS NULL AND work_date >= ? ORDER BY center", [date('Y-m-d', strtotime('-120 day'))]), 'v')];
    }

    public function saveRules(Request $req): array
    {
        $ym = $this->ym($req->get('from_ym'), 'from_ym');
        $rules = [];
        $names = array_column($this->partners('customer'), 'name', 'id');
        $suppliers = array_column($this->partners('labor'), 'name', 'id');
        foreach ((array)$req->get('rules', []) as $r) {
            $center = is_array($r) ? Input::str($r, 'center', 100) : null;
            if ($center === null) {
                continue;
            }
            $x = ['center' => $center, 'sale' => Input::bool($r, 'sale'), 'customer_id' => Input::int($r, 'customer_id'), 'supplier_id' => Input::int($r, 'supplier_id')];
            if (!$x['sale']) {
                $x['customer_id'] = null;
            } elseif ($x['customer_id'] && !isset($names[$x['customer_id']])) {
                throw new HttpException(422, "$center 의 고객사를 다시 골라 주세요.");
            }
            if ($x['supplier_id'] && !isset($suppliers[$x['supplier_id']])) {
                throw new HttpException(422, "$center 의 인력을 보낸 곳을 다시 골라 주세요.");
            }
            foreach (LaborCalc::PRICES as $k) {
                $x[$k] = $this->number($r[$k] ?? '', "$center 단가", 0, 1e7) ?? 0;
            }
            if (isset($rules[LaborCalc::key($x)])) {
                throw new HttpException(422, "$center 에 인력을 보낸 곳이 같은 행이 두 개 있습니다. 보낸 곳을 다르게 골라 주세요.");
            }
            $rules[LaborCalc::key($x)] = $x;
        }
        // 화면에서 넣고 뺀 이름은 그 달에 쓰던 설정에서 이어 감
        $this->store($ym, ['rules' => array_values($rules), 'pick' => (object)($this->at($ym)['data']['pick'] ?? [])]);
        Audit::log('labor', 'rule', 0, 'save', ['from_ym' => $ym, 'centers' => array_column($rules, 'center')]);
        return ['ok' => true];
    }

    /** 자동으로 가려지지 않는 사람을 임시직에 넣거나(in) 뺌(out). 비우면 자동 */
    public function pick(Request $req): array
    {
        $due = $this->week($req->get('due'));
        $name = Input::str($req->input(), 'name', 80);
        $v = $this->at(substr($due, 0, 7));
        if ($name === null || !$v) {
            throw new HttpException(422, '단가를 먼저 저장해 주세요.');
        }
        $pick = $v['data']['pick'];
        $key = SignupController::nameKey($name);
        if (Groups::at(Groups::byKey()[$key]['rows'] ?? [], $due)) {
            throw new HttpException(409, '급여 관리에서 직원 구분을 정한 사람입니다. 급여 관리 > 직원 급여 설정에서 바꿔 주세요.');
        }
        unset($pick[$key]);
        if (in_array($req->get('to'), ['in', 'out'], true)) {
            $pick[$key] = $req->get('to');
        }
        $this->store($v['from_ym'], ['rules' => $v['data']['rules'], 'pick' => (object)$pick]);
        Audit::log('labor', 'pick', 0, 'save', ['name' => $name, 'to' => $req->get('to')]);
        return $this->weekView($due);
    }

    /** 인력을 보낸 곳을 여러 명 한 번에. 이미 정한 사람을 바꾸면 이 주부터(week) 또는 처음부터(all) */
    public function savePeople(Request $req): array
    {
        $due = $this->week($req->get('due'));
        $suppliers = array_column($this->partners('labor'), 'name', 'id');
        $rows = [];
        foreach ((array)$req->get('people', []) as $p) {
            $p = (array)$p;
            $key = SignupController::nameKey((string)Input::str($p, 'name', 80));
            $from = Input::int($p, 'supplier_id');
            if ($key === '' || !isset($suppliers[$from ?? 0])) {
                throw new HttpException(422, '이름과 인력을 보낸 곳을 다시 확인해 주세요.');
            }
            $rows[$key] = $from;
        }
        if (!$rows) {
            throw new HttpException(422, '사람을 골라 주세요.');
        }
        $all = $req->get('from') === 'all';
        Db::transaction(function () use ($rows, $all, $due) {
            foreach ($rows as $key => $from) {
                $key = (string)$key;
                if ($all) {
                    Db::query('DELETE FROM labor_people WHERE worker_key = ?', [$key]);
                }
                $on = Db::one('SELECT from_on FROM labor_people WHERE worker_key = ? LIMIT 1', [$key]) ? date('Y-m-d', strtotime("$due -6 day")) : '2000-01-01';
                Db::query('INSERT INTO labor_people (worker_key, from_on, supplier_id, updated_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE supplier_id = VALUES(supplier_id), updated_by = VALUES(updated_by)', [$key, $on, $from, Auth::id()]);
            }
        });
        Audit::log('labor', 'people', 0, 'save', ['due' => $due, 'people' => count($rows), 'from' => $all ? 'all' : 'week']);
        return $this->weekView($due);
    }

    public function month(Request $req): array
    {
        return $this->view($this->ym($req->query('ym', date('Y-m'))));
    }

    public function weeks(Request $req): array
    {
        return $this->weekView($this->week($req->query('due', LaborCalc::due(date('Y-m-d')))));
    }

    /** 하루 고치기: 센터와 일수(0, 0.5, 1). 센터를 비우면 출퇴근 기록대로 */
    public function saveDay(Request $req): array
    {
        $date = $this->day($req->get('date'), '근무일');
        $key = SignupController::nameKey((string)Input::str($req->input(), 'name', 80));
        if ($date === null || $key === '') {
            throw new HttpException(422, '이름과 날짜를 확인해 주세요.');
        }
        $center = Input::str($req->input(), 'center', 100);
        $days = $this->number($req->get('days', ''), '일수', 0, 1);
        $centers = array_column($this->at(substr($date, 0, 7))['data']['rules'] ?? [], 'center');
        if ($center !== null && (!in_array($center, $centers, true) || $days === null)) {
            throw new HttpException(422, '단가가 있는 센터를 골라 주세요.');
        }
        // 이름이 같은 다른 사람이거나 한 사람이 두 센터에서 일한 날: 두 번째 센터도 같은 일수로 따로 셈 (12-27)
        $also = $center === null ? null : Input::str($req->input(), 'also', 100);
        if ($also !== null && (!in_array($also, $centers, true) || $days <= 0)) {
            throw new HttpException(422, '두 번째 센터를 다시 골라 주세요.');
        }
        $ym = substr($date, 0, 7);
        Db::transaction(function () use ($ym, $key, $date, $center, $also, $days, $req) {
            $edits = json_decode($this->lock($ym)['edits'] ?? '', true) ?: [];
            unset($edits["$key|$date"]);
            if ($center !== null) {
                $edits["$key|$date"] = ['name' => Input::str($req->input(), 'name', 80), 'center' => $center, 'days' => $days] + ($also !== null ? ['also' => $also] : []);
            }
            Db::query('UPDATE labor_months SET edits = ? WHERE ym = ?', [json_encode((object)$edits, JSON_UNESCAPED_UNICODE), $ym]);
        });
        Audit::log('labor', 'day', 0, 'update', ['date' => $date, 'name' => $key, 'center' => $center, 'days' => $days] + ($also !== null ? ['also' => $also] : []));
        return $this->weekView(LaborCalc::due($date));
    }

    /** 이 주의 실제 지급 내역 */
    public function savePays(Request $req): array
    {
        $due = $this->week($req->get('due'));
        $pays = [];
        foreach ((array)$req->get('pays', []) as $p) {
            $p = (array)$p;
            $amount = $this->number($p['amount'] ?? '', '지급액', 0, 1e10);
            if (!$amount) {
                throw new HttpException(422, '지급액이 빈 행이 있습니다.');
            }
            $on = $this->day($p['paid_on'] ?? null, '지급');
            if ($on === null) {
                throw new HttpException(422, '지급일을 적어 주세요.');
            }
            if (!isset(LaborCalc::PROOFS[$p['proof'] ?? ''])) {
                throw new HttpException(422, '증빙을 골라 주세요. 없으면 [증빙 없음]을 고르면 됩니다.');
            }
            $pays[] = ['paid_on' => $on, 'center' => Input::str($p, 'center', 100), 'supplier_id' => Input::int($p, 'supplier_id'), 'amount' => $amount, 'proof' => $p['proof'], 'memo' => Input::str($p, 'memo', 200)];
        }
        usort($pays, fn($a, $b) => strcmp($a['paid_on'], $b['paid_on']));
        $mark = $req->get('mark');
        Db::transaction(function () use ($due, $pays, $mark) {
            Db::query('INSERT IGNORE INTO labor_weeks (due) VALUES (?)', [$due]);
            $old = Db::one('SELECT w.pays, u.name FROM labor_weeks w LEFT JOIN users u ON u.id = w.updated_by WHERE w.due = ? FOR UPDATE', [$due]);
            // 연 뒤에 다른 직원이 먼저 저장했으면 그 지급 기록을 지우지 않음 (12-29). mark 를 안 보내는 예전 화면은 그대로
            if ($mark !== null && $mark !== self::mark($old['pays'])) {
                throw new HttpException(409, ($old['name'] ?? '다른 직원') . ' 님이 이 주의 지급 내역을 먼저 고쳤습니다. 화면을 새로 열어 바뀐 내용을 확인한 뒤 다시 적어 주세요.');
            }
            Db::query('UPDATE labor_weeks SET pays = ?, updated_by = ? WHERE due = ?', [json_encode($pays, JSON_UNESCAPED_UNICODE), Auth::id(), $due]);
        });
        Audit::log('labor', 'pay', 0, 'save', ['due' => $due, 'rows' => count($pays), 'no_proof' => count(array_filter($pays, fn($p) => $p['proof'] === 'none'))]);
        return $this->weekView($due);
    }

    public function confirm(Request $req): array
    {
        $ym = $this->ym($req->get('ym'));
        if ($ym >= date('Y-m')) {
            throw new HttpException(422, '이 달이 아직 끝나지 않았습니다.');
        }
        Db::transaction(function () use ($ym, $req) {
            $this->lock($ym);
            $r = $this->calc($ym);
            if (!$r['rows']) {
                throw new HttpException(422, '정산할 사람이 없습니다.');
            }
            if ($r['need']) {
                throw new HttpException(422, '보낸 곳을 정하지 않아 금액에서 빠진 사람이 있습니다. [주급 지급]에서 먼저 정해 주세요.');
            }
            if ($r['two']) {
                throw new HttpException(422, '하루에 두 센터에 찍힌 이름이 있습니다. 한 사람인지 이름이 같은 두 사람인지 [주급 지급]에서 먼저 정해 주세요.');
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
        $r = ($m['result'] ?? null) !== null ? json_decode($m['result'], true) : $this->calc($ym);
        unset($r['list']);
        return $r + ['two' => [], 'ym' => $ym, 'confirmed_at' => $m['confirmed_at'] ?? null, 'open' => $ym >= date('Y-m')];
    }

    /** 한 달 손익. 하루 목록(list)도 같이 저장해, 확정한 달의 날은 주급에서도 그대로 씀 */
    private function calc(string $ym): array
    {
        $d = $this->daily("$ym-01", date('Y-m-t', strtotime("$ym-01")));
        $v = $this->at($ym);
        $names = array_column($this->partners('customer'), 'name', 'id') + array_column($this->partners('labor'), 'name', 'id');
        $rows = $centers = $need = [];
        $two = [];
        foreach ($d['list'] as $x) {
            if ($x['two'] ?? null) {
                $two[] = ['name' => $x['name'], 'date' => $x['date'], 'centers' => $x['two']];
            }
            if ($x['need'] ?? null) {
                $need[$x['name']] = ($need[$x['name']] ?? 0) + $x['days'];
                continue;
            }
            $rule = $x['rule'] ?? $x['center'] . '|' . ($x['supplier_id'] ?: '');
            $r = $rows[$x['key'] . '|' . $rule] ?? ['name' => $x['name'], 'rule' => $rule, 'center' => $x['center'], 'supplier' => $names[$x['supplier_id']] ?? null, 'sale' => $x['sale'], 'days' => 0, 'sell' => 0, 'buy' => 0, 'gain' => 0, 'warn' => 0];
            foreach (['days', 'sell', 'buy', 'gain'] as $k) {
                $r[$k] += $x[$k];
            }
            $r['warn'] += $x['warn'] && !$x['edited'] ? 1 : 0;
            $rows[$x['key'] . '|' . $rule] = $r;
        }
        $rows = array_values(array_filter($rows, fn($r) => $r['days'] > 0));
        usort($rows, fn($a, $b) => [$a['name'], $a['center']] <=> [$b['name'], $b['center']]);
        foreach ($v['data']['rules'] ?? [] as $r) {
            $mine = array_values(array_filter($rows, fn($x) => $x['rule'] === $r['key']));
            $zero = $r['buy_pay'] + $r['buy_meal'] <= 0 || ($r['sale'] && $r['sell_pay'] + $r['sell_meal'] <= 0);
            $centers[] = $r + ['customer' => $names[$r['customer_id'] ?? 0] ?? null, 'supplier' => $names[$r['supplier_id'] ?? 0] ?? null, 'count' => count($mine), 'days' => array_sum(array_column($mine, 'days')), 'zero' => $zero, 'sum' => LaborCalc::sum($mine)];
        }
        return ['from_ym' => $v['from_ym'] ?? null, 'rows' => $rows, 'centers' => $centers, 'total' => LaborCalc::sum($rows), 'lost' => $d['lost'], 'two' => $two, 'need' => array_map(fn($n, $c) => ['name' => (string)$n, 'days' => $c], array_keys($need), $need), 'list' => $d['list']];
    }

    /** 지급 내역을 연 때와 저장할 때가 같은지 보는 표시 */
    private static function mark(?string $pays): string
    {
        return md5(json_encode(json_decode($pays ?? '', true) ?: []));
    }

    private function weekView(string $due): array
    {
        $all = $this->versions();
        $today = date('Y-m-d');
        $now = LaborCalc::due($today);
        $out = ['due' => $due, 'today' => $today, 'ready' => (bool)$all, 'weeks' => [], 'people' => [], 'others' => [], 'lost' => [], 'pays' => [], 'dates' => [], 'mark' => self::mark(Db::value('SELECT pays FROM labor_weeks WHERE due = ?', [$due]))];
        if (!$all) {
            return $out;
        }
        $start = max(end($all)['from_ym'] . '-01', date('Y-m-d', strtotime("$now -" . (self::WEEKS * 7) . ' day')));
        $pays = [];
        foreach (Db::all('SELECT due, pays FROM labor_weeks') as $w) {
            $pays[$w['due']] = json_decode($w['pays'] ?? '', true) ?: [];
        }
        $weeks = [];
        for ($t = LaborCalc::due($start); $t <= $now; $t = date('Y-m-d', strtotime("$t +7 day"))) {
            $weeks[$t] = ['due' => $t, 'from' => date('Y-m-d', strtotime("$t -5 day")), 'by' => [], 'need' => 0];
        }
        foreach ($this->daily($start, $now)['list'] as $x) {
            $k = LaborCalc::due($x['date']);
            if ($x['need'] ?? null) {
                $weeks[$k]['need'] += $x['days'];
                continue;
            }
            $b = &$weeks[$k]['by'][$x['center'] . '|' . $x['supplier_id']];
            $b = ['center' => $x['center'], 'supplier_id' => $x['supplier_id'], 'days' => ($b['days'] ?? 0) + $x['days'], 'buy' => ($b['buy'] ?? 0) + $x['buy']];
            unset($b);
        }
        foreach ($weeks as $k => $w) {
            // 센터와 보낸 곳마다 따로 (보낸 곳 0 은 정하지 않음). 한 곳에 더 준 돈으로 다른 곳의 미지급을 지우지 않음
            ksort($w['by']);
            $by = array_map(fn($x) => $x + ['state' => LaborCalc::state($x['buy'], $x['paid'], $k, $today)], LaborCalc::settle($w['by'], $pays[$k] ?? []));
            $out['weeks'][] = ['by' => $by] + $w;
        }
        $out['weeks'] = array_reverse($out['weeks']);
        // 고른 주
        $sun = date('Y-m-d', strtotime("$due -6 day"));
        $d = $this->daily($sun, $due);
        $locked = array_flip(array_column(Db::all('SELECT ym FROM labor_months WHERE result IS NOT NULL'), 'ym'));
        for ($i = 0; $i < 7; $i++) {
            $date = date('Y-m-d', strtotime("$sun +$i day"));
            $v = $this->at(substr($date, 0, 7));
            $out['dates'][] = ['date' => $date, 'locked' => isset($locked[substr($date, 0, 7)]), 'centers' => array_values(array_unique(array_column($v['data']['rules'] ?? [], 'center')))];
        }
        foreach ($d['list'] as $x) {
            $p = $out['people'][$x['key']] ?? ['name' => $x['name'], 'listed' => $x['listed'], 'picked' => $x['picked'], 'group' => $x['group'] ?? false, 'from' => $x['from'] ?? null, 'need' => false, 'days' => 0, 'buy' => 0, 'cells' => []];
            $p['need'] = $p['need'] || ($x['need'] ?? false);
            $p['days'] += $x['days'];
            $p['buy'] += $x['buy'];
            $cell = array_intersect_key($x, array_flip(['center', 'days', 'auto', 'edited', 'warn', 'need', 'two', 'spots']));
            if (isset($p['cells'][$x['date']])) { // 두 번째 사람(또는 두 번째 센터)
                $p['cells'][$x['date']]['also'] = $x['center'];
                $p['cells'][$x['date']]['need'] = ($p['cells'][$x['date']]['need'] ?? false) || ($x['need'] ?? false);
            } else {
                $p['cells'][$x['date']] = $cell;
            }
            $out['people'][$x['key']] = $p;
        }
        // 급여 관리에서 외국인 임시직으로 고른 사람은 이 주에 기록이 없어도 보임
        foreach (Groups::byKey() as $key => $w) {
            if ($w['active'] && !isset($out['people'][$key]) && (Groups::at($w['rows'], $due)['kind'] ?? null) === 'labor') {
                $out['people'][$key] = ['name' => $w['name'], 'listed' => null, 'picked' => false, 'group' => true, 'from' => null, 'need' => false, 'days' => 0, 'buy' => 0, 'cells' => (object)[]];
            }
        }
        usort($out['people'], fn($a, $b) => $a['name'] <=> $b['name']);
        return ['pays' => $pays[$due] ?? [], 'others' => $d['others'], 'lost' => $d['lost']] + $out;
    }

    /** 임시직의 하루하루: 그날 출근을 찍은 센터의 그달 단가로. 확정한 달은 확정한 때의 값 */
    private function daily(string $from, string $to): array
    {
        $months = [];
        foreach (Db::all('SELECT ym, edits, result FROM labor_months WHERE ym BETWEEN ? AND ?', [substr($from, 0, 7), substr($to, 0, 7)]) as $m) {
            $months[$m['ym']] = ['edits' => json_decode($m['edits'] ?? '', true) ?: [], 'list' => json_decode($m['result'] ?? '', true)['list'] ?? null];
        }
        $rules = [];
        $of = function (string $ym) use (&$rules): ?array {
            return array_key_exists($ym, $rules) ? $rules[$ym] : $rules[$ym] = ($v = $this->at($ym)) ? ['rules' => $this->byCenter($v['data']['rules']), 'pick' => $v['data']['pick']] : null;
        };
        $listed = $this->listed();
        $kinds = Groups::byKey();
        $who = [];
        foreach (Db::all('SELECT * FROM labor_people ORDER BY from_on DESC') as $w) {
            $who[$w['worker_key']][] = $w;
        }
        $grace = AttendanceController::graceSet();
        $today = date('Y-m-d');
        $group = $names = $list = $others = $lost = [];
        foreach (Fixes::apply(Db::all('SELECT * FROM attendance_scans WHERE work_date BETWEEN ? AND ? AND removed_at IS NULL ORDER BY work_date, scanned_at', [$from, $to]), $from, $to) as $s) {
            $group[$s['worker_key'] . '|' . $s['work_date']][] = $s;
            $names[$s['worker_key']] = $s['worker'];
        }
        // 기록이 없는 날을 화면에서 넣은 것
        foreach ($months as $m) {
            foreach ($m['edits'] as $id => $e) {
                $date = substr((string)$id, -10);
                if (is_array($e) && $date >= $from && $date <= $to) {
                    $group[$id] ??= [];
                    $names[substr((string)$id, 0, -11)] ??= $e['name'] ?? substr((string)$id, 0, -11);
                }
            }
        }
        foreach ($group as $id => $scans) {
            $date = substr((string)$id, -10);
            $key = substr((string)$id, 0, -11);
            $m = $months[substr($date, 0, 7)] ?? null;
            $r = $of(substr($date, 0, 7));
            if (!$r || isset($m['list'])) {
                continue;
            }
            $x = $scans ? Judge::day($scans, $grace, time()) : null;
            $edit = is_array($m['edits'][$id] ?? null) ? $m['edits'][$id] : null;
            // 급여 관리에서 고른 구분이 먼저 (12-28 사용자)
            $kind = Groups::at($kinds[$key]['rows'] ?? [], $date)['kind'] ?? null;
            $pick = $kind ? null : $r['pick'][$key] ?? null;
            if ($kind) {
                $why = $kind === 'labor' ? null : '급여 관리에서 ' . Groups::KINDS[$kind] . '(으)로 고름';
            } else {
                $why = $x ? LaborCalc::skip($pick, $listed[$key] ?? null, $x['company']) : null;
            }
            if ($why !== null) {
                if ($x && isset($r['rules'][$x['center']])) {
                    $others[$key] ??= ['name' => $x['worker'], 'why' => $why, 'center' => $x['center'], 'job' => $x['job'], 'days' => 0, 'picked' => $pick !== null, 'group' => $kind !== null];
                    $others[$key]['days']++;
                }
                continue;
            }
            $center = $edit['center'] ?? $x['center'];
            if (empty($r['rules'][$center])) {
                $lost[$center ?? '센터 없음'] = ($lost[$center ?? '센터 없음'] ?? 0) + 1;
                continue;
            }
            $days = $edit['days'] ?? 1;
            $me = null;
            foreach ($who[$key] ?? [] as $w) {
                if ($w['from_on'] <= $date) {
                    $me = (int)$w['supplier_id'];
                    break;
                }
            }
            $spots = LaborCalc::spots($scans, array_keys($r['rules']));
            $warn = array_merge($x ? LaborCalc::warn($x, $today) : [], $spots ? [count(array_unique($spots)) > 1 ? '두 센터에 찍힘, 한 사람인지 확인' : '같은 이름 출퇴근이 두 번'] : []);
            foreach (array_merge([$center], isset($edit['also']) && !empty($r['rules'][$edit['also']]) ? [$edit['also']] : []) as $center) {
            $rule = LaborCalc::pick($r['rules'][$center], $me);
            $list[] = ['date' => $date, 'key' => $key, 'name' => $names[$key], 'center' => $center, 'rule' => $rule['key'] ?? null, 'need' => $rule === null, 'from' => $me, 'sale' => $rule['sale'] ?? 0, 'supplier_id' => (int)($rule['supplier_id'] ?? 0), 'days' => $days, 'auto' => $x['center'] ?? null, 'edited' => $edit !== null,
                'warn' => $warn, 'spots' => $spots, 'two' => $edit === null && count(array_unique($spots)) > 1 ? $spots : null,
                'listed' => $kind ? null : $listed[$key] ?? null, 'picked' => $pick !== null, 'group' => $kind !== null] + ($rule ? LaborCalc::money($rule, (float)$days) : ['sell' => 0, 'buy' => 0, 'gain' => 0]);
            }
        }
        foreach ($months as $m) {
            foreach ($m['list'] ?? [] as $x) {
                if ($x['date'] >= $from && $x['date'] <= $to) {
                    $list[] = $x;
                }
            }
        }
        usort($others, fn($a, $b) => [$a['why'], $a['name']] <=> [$b['why'], $b['name']]);
        return ['list' => $list, 'others' => $others, 'lost' => array_map(fn($c, $n) => ['center' => (string)$c, 'days' => $n], array_keys($lost), $lost)];
    }

    /** @return array<string, array> 센터 => 단가 줄들 */
    private function byCenter(array $rules): array
    {
        $out = [];
        foreach ($rules as $r) {
            $out[$r['center']][] = $r;
        }
        return $out;
    }

    /** 그날 외국인 임시직인지 (식대 맞춰 보기에서 씀, 12-31). 판단은 daily() 와 같게: 급여 관리에서 고른 구분이 먼저, 그다음 직접 넣고 뺀 이름, 직원 등록·도급 단가테이블, 설문의 소속 @return callable(string, string, ?string): bool */
    public function isLabor(string $ym): callable
    {
        $kinds = Groups::byKey();
        try {
            $pick = $this->at($ym)['data']['pick'] ?? [];
            $listed = $this->listed();
        } catch (HttpException | \PDOException $e) { // 임시직·도급 표가 없는 곳
            $pick = [];
            $listed = array_fill_keys(array_keys(Affiliation::byWorker()), '직원 등록');
        }
        return function (string $key, string $date, ?string $company) use ($kinds, $pick, $listed): bool {
            $kind = Groups::at($kinds[$key]['rows'] ?? [], $date)['kind'] ?? null;
            return $kind ? $kind === 'labor' : LaborCalc::skip($pick[$key] ?? null, $listed[$key] ?? null, $company) === null;
        };
    }

    /** 임시직이 아닌 것으로 보는 이름 {근태 이름 키: 어디에 있는지} */
    private function listed(): array
    {
        $out = array_fill_keys(array_keys(Affiliation::byWorker()), '직원 등록');
        foreach (Db::all('SELECT data FROM outsource_rates') as $r) {
            foreach (json_decode($r['data'], true)['people'] ?? [] as $p) {
                $out[SignupController::nameKey($p['name'])] = '도급 관리';
            }
        }
        return $out;
    }

    private function at(string $ym): ?array
    {
        foreach ($this->versions() as $v) {
            if ($v['from_ym'] <= $ym) {
                return $v;
            }
        }
        return null;
    }

    private function store(string $ym, array $data): void
    {
        Db::query('INSERT INTO labor_rules (from_ym, data, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data), updated_by = VALUES(updated_by)', [$ym, json_encode($data, JSON_UNESCAPED_UNICODE), Auth::id()]);
    }

    /** 거래처 관리의 고객사(customer)·도급사(labor, 12-31 전 이름은 인력업체). 화면에는 약칭 @return array [{id, name}] */
    private function partners(string $type): array
    {
        return array_map(fn($p) => ['id' => (int)$p['id'], 'name' => $p['name']], Db::all("SELECT id, COALESCE(NULLIF(short_name, ''), name) AS name FROM partners WHERE is_$type = 1 AND (status = 'active' OR ? = 'labor') ORDER BY 2, id", [$type]));
    }

    /** 새 단가부터 */
    private function versions(): array
    {
        try {
            $all = Db::all('SELECT from_ym, data FROM labor_rules ORDER BY from_ym DESC');
            Db::one('SELECT worker_key FROM labor_people LIMIT 1');
        } catch (\PDOException $e) {
            throw new HttpException(503, '임시직 관리 표가 아직 준비되지 않았습니다. setup.php 로 DB 업데이트(103)를 먼저 실행해 주세요.');
        }
        return array_map(function ($r) {
            $d = LaborCalc::upgrade(json_decode($r['data'], true));
            foreach ($d['rules'] as &$x) {
                // v204 는 고객사를 이름으로 저장함
                if (!$x['customer_id'] && $x['customer']) {
                    $x['customer_id'] = array_column($this->partners('customer'), 'id', 'name')[$x['customer']] ?? null;
                }
                unset($x['customer']);
            }
            unset($x);
            $pick = [];
            foreach ($d['pick'] as $name => $to) {
                $pick[SignupController::nameKey((string)$name)] = $to;
            }
            return ['from_ym' => $r['from_ym'], 'data' => ['rules' => $d['rules'], 'pick' => $pick]];
        }, $all);
    }

    private function week($v): string
    {
        $d = $this->day($v, '지급 주');
        if ($d === null) {
            throw new HttpException(422, '지급할 주를 골라 주세요.');
        }
        return LaborCalc::due($d);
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
