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
use App\Modules\Attendance\LeaveController;
use App\Modules\Attendance\Overtime;
use App\Modules\Attendance\PunchController;
use App\Modules\Core\Affiliation;
use App\Modules\Core\SignupController;
use App\Modules\Payroll\Groups;
use App\Modules\Payroll\Settings;

/**
 * 도급 관리 (12-23 사용자): 도급사마다 단가테이블(적용 시작월별) → 월마다 근태로 공급가액 계산 → 확정.
 * 도급사가 보낸 정산서는 비교용 원자료이고, 금액은 우리 단가테이블로 계산함. 확정하면 결과를 통째로 저장.
 * 이력(audit_logs)에는 금액을 적지 않음
 */
class OutsourceController
{
    use Fields;

    public function firms(Request $req): array
    {
        try {
            $items = Db::all('SELECT * FROM outsource_firms ORDER BY active DESC, name');
        } catch (\PDOException $e) {
            throw new HttpException(503, '도급비 표가 아직 준비되지 않았습니다. setup.php 로 DB 업데이트(100)를 먼저 실행해 주세요.');
        }
        $scans = array_column(Db::all('SELECT DISTINCT company FROM attendance_scans WHERE company IS NOT NULL AND removed_at IS NULL AND work_date >= ? ORDER BY company', [date('Y-m-d', strtotime('-120 day'))]), 'company');
        return ['items' => array_map(fn($f) => ['id' => (int)$f['id'], 'active' => (int)$f['active']] + $f, $items), 'payers' => Affiliation::payers(), 'scan_names' => $scans, 'defaults' => Calc::DEFAULTS];
    }

    public function saveFirm(Request $req): array
    {
        $in = $req->input();
        $id = Input::int($in, 'id');
        $data = ['name' => Input::str($in, 'name', 100), 'scan_name' => Input::str($in, 'scan_name', 100), 'payer' => Affiliation::payer(Input::str($in, 'payer', 100)) ?: null, 'active' => Input::bool($in, 'active')];
        Input::required($data, ['name' => '도급사 이름']);
        if (Db::one('SELECT id FROM outsource_firms WHERE name = ? AND id <> ?', [$data['name'], $id ?? 0])) {
            throw HttpException::validation(['name' => '이미 있는 도급사입니다.']);
        }
        if ($id) {
            $this->firm($id);
            Db::update('outsource_firms', $data, $id);
        } else {
            $id = Db::insert('outsource_firms', $data);
        }
        Audit::log('outsource', 'firm', $id, 'save', ['name' => $data['name']]);
        return ['id' => $id];
    }

    public function rates(Request $req): array
    {
        $f = $this->firm($req->id());
        return ['items' => $this->versions((int)$f['id']), 'defaults' => Calc::DEFAULTS];
    }

    /** 같은 적용 시작월이면 고치고, 다른 달이면 새 단가를 만듦 */
    public function saveRates(Request $req): array
    {
        $f = $this->firm($req->id());
        $ym = $this->ym($req->get('from_ym'), 'from_ym');
        $data = $this->clean((array)$req->get('common', []), (array)$req->get('people', []));
        $this->storeRates((int)$f['id'], $ym, $data);
        Audit::log('outsource', 'rate', (int)$f['id'], 'save', ['from_ym' => $ym, 'people' => count($data['people'])]);
        return ['ok' => true];
    }

    public function dropRates(Request $req): array
    {
        $f = $this->firm($req->id());
        $ym = $this->ym($req->get('from_ym'), 'from_ym');
        Db::query('DELETE FROM outsource_rates WHERE firm_id = ? AND from_ym = ?', [$f['id'], $ym]);
        Audit::log('outsource', 'rate', (int)$f['id'], 'delete', ['from_ym' => $ym]);
        return ['ok' => true];
    }

    public function bill(Request $req): array
    {
        return $this->view($this->firm($req->id()), $this->ym($req->query('ym', date('Y-m'))));
    }

    /** 직접 고친 시간과 시간 기준(scan 근태 / file 도급사 정산서) */
    public function saveBill(Request $req): array
    {
        $f = $this->firm($req->id());
        $ym = $this->ym($req->get('ym'));
        $qty = [];
        foreach ((array)$req->get('qty', []) as $name => $row) {
            foreach (Calc::QTY as $k) {
                $v = $this->number(((array)$row)[$k] ?? '', "$name 시간", 0, 744);
                if ($v !== null) {
                    $qty[(string)$name][$k] = $v;
                }
            }
        }
        $use = in_array($req->get('use'), ['scan', 'file'], true) ? $req->get('use') : null;
        Db::transaction(function () use ($f, $ym, $qty, $use, $req) {
            $b = $this->lock((int)$f['id'], $ym);
            $this->storeEdits($b, ['use' => $use, 'qty' => $qty, 'memo' => Input::str($req->input(), 'memo', 500)]);
        });
        Audit::log('outsource', 'bill', (int)$f['id'], 'update', ['ym' => $ym, 'edited' => array_keys($qty)]);
        return $this->view($f, $ym);
    }

    /** 이 달 도급비에서만 사람을 빼거나(out = 1) 되돌림. 단가테이블과 출퇴근 기록은 그대로 */
    public function skip(Request $req): array
    {
        $f = $this->firm($req->id());
        $ym = $this->ym($req->get('ym'));
        $out = (bool)$req->get('out');
        $name = Db::transaction(function () use ($f, $ym, $req, $out) {
            $b = $this->lock((int)$f['id'], $ym);
            $p = $this->who($this->at($this->versions((int)$f['id']), $ym), $req);
            $list = array_values(array_diff((json_decode($b['edits'] ?? '', true) ?: [])['out'] ?? [], [$p['key']]));
            $this->storeEdits($b, ['out' => $out ? [...$list, $p['key']] : $list]);
            return $p['name'];
        });
        Audit::log('outsource', 'bill', (int)$f['id'], $out ? 'skip' : 'unskip', ['ym' => $ym, 'name' => $name]);
        return $this->view($f, $ym);
    }

    /** 퇴사일(마지막 근무일) 적기·지우기. 단가테이블의 퇴사일을 고치므로 다음 달부터는 나오지 않음 */
    public function leave(Request $req): array
    {
        $f = $this->firm($req->id());
        $ym = $this->ym($req->get('ym'));
        $name = Db::transaction(function () use ($f, $ym, $req) {
            $b = $this->lock((int)$f['id'], $ym);
            $all = $this->versions((int)$f['id']);
            $p = $this->who($this->at($all, $ym), $req);
            $on = $this->day($req->get('left_on'), $p['name']);
            if ($on && ($p['hired_on'] ?? null) && $on < $p['hired_on']) {
                throw new HttpException(422, "{$p['name']} 의 퇴사일이 입사일보다 빠릅니다.");
            }
            $old = $p['left_on'] ?? null;
            foreach ($all as $v) {
                $hit = false;
                foreach ($v['data']['people'] as &$x) {
                    // 다른 적용월의 단가에도 같이 적음. 다시 입사해 따로 적은 줄은 그대로
                    if ($x['key'] === $p['key'] && ($x['left_on'] ?? null) === $old && ($x['hired_on'] ?? null) === ($p['hired_on'] ?? null)) {
                        $x['left_on'] = $on;
                        $hit = true;
                    }
                }
                unset($x);
                if ($hit) {
                    $this->storeRates((int)$f['id'], $v['from_ym'], $this->clean($v['data']['common'], $v['data']['people']));
                }
            }
            // 직접 적은 결근은 퇴사 뒤의 날까지 센 숫자일 수 있어 지움 (두 번 빠지지 않게)
            $qty = (json_decode($b['edits'] ?? '', true) ?: [])['qty'] ?? [];
            unset($qty[$p['key']]['absent']);
            $this->storeEdits($b, ['qty' => array_filter($qty)]);
            return $p['name'];
        });
        Audit::log('outsource', 'rate', (int)$f['id'], 'leave', ['ym' => $ym, 'name' => $name, 'left_on' => $req->get('left_on') ?: null]);
        return $this->view($f, $ym);
    }

    /** 날마다 출퇴근·연장 고치기 (12-28 사용자). 찍힌 기록은 그대로 두고 급여 관리와 같은 곳(attendance_fixes)에 적음 */
    public function saveDays(Request $req): array
    {
        $f = $this->firm($req->id());
        $ym = $this->ym($req->get('ym'));
        try {
            Db::value('SELECT worker_key FROM attendance_fixes LIMIT 1');
        } catch (\PDOException $e) {
            throw new HttpException(503, '시간 고치기 준비가 아직 끝나지 않았습니다. setup.php 로 DB 업데이트(129)를 먼저 실행해 주세요.');
        }
        $save = function () use ($f, $ym, $req) {
            $this->lock((int)$f['id'], $ym);
            $p = $this->who($this->at($this->versions((int)$f['id']), $ym), $req);
            // 앱으로 출퇴근을 찍으려고 가입한 도급 직원은 직원 번호로 (근태 관리에서 고친 것과 한 줄)
            $user = ['name' => $p['name']];
            foreach (Db::all("SELECT * FROM users WHERE role NOT IN ('carrier', 'customer') ORDER BY active, id") as $u) {
                if (PunchController::workerKey($u) === $p['key']) {
                    $user = $u;
                }
            }
            [$from, $to] = Calc::span($p, $ym);
            Fixes::save($user, $from, $to, $req->get('items'), Input::str($req->input(), 'reason', 200));
        };
        if ($req->get('preview')) {
            // 저장하기 전에 새 값으로 계산한 표 (12-28 사용자). 아무것도 남지 않음
            return Db::dry(function () use ($save, $f, $ym) {
                $save();
                return $this->view($f, $ym);
            });
        }
        Db::transaction($save);
        return $this->view($f, $ym);
    }

    /** 기록 없는 평일이 결근인지 연차인지 (12-28 사용자). 빈 값이면 고르기 전으로 */
    public function mark(Request $req): array
    {
        $f = $this->firm($req->id());
        $ym = $this->ym($req->get('ym'));
        $set = [];
        foreach ((array)$req->get('days', []) as $d => $v) {
            $d = $this->day($d, '날짜');
            if (!$d || substr($d, 0, 7) !== $ym || !in_array($v, ['leave', 'absent', ''], true)) {
                throw new HttpException(422, '이 달의 날짜에서 결근이나 연차를 골라 주세요.');
            }
            $set[$d] = $v;
        }
        $name = Db::transaction(function () use ($f, $ym, $req, $set) {
            $b = $this->lock((int)$f['id'], $ym);
            $p = $this->who($this->at($this->versions((int)$f['id']), $ym), $req);
            $marks = (json_decode($b['edits'] ?? '', true) ?: [])['marks'] ?? [];
            $marks[$p['key']] = array_filter($set + ($marks[$p['key']] ?? []));
            $this->storeEdits($b, ['marks' => array_filter($marks)]);
            return $p['name'];
        });
        Audit::log('outsource', 'bill', (int)$f['id'], 'mark', ['ym' => $ym, 'name' => $name, 'days' => $set]);
        return $this->view($f, $ym);
    }

    /** 도급사 정산서: 시간과 금액은 비교용으로 두고, 단가테이블에 없는 사람만 파일의 단가로 넣음. 이미 있는 사람의 단가는 바꾸지 않음 */
    public function import(Request $req): array
    {
        $f = $this->firm($req->id());
        $ym = $this->ym($req->get('ym'));
        $rows = [];
        foreach ((array)$req->get('rows', []) as $r) {
            $name = is_array($r) ? Input::str($r, 'name', 80) : null;
            if ($name === null) {
                continue;
            }
            $key = SignupController::nameKey($name);
            if (isset($rows[$key])) {
                throw new HttpException(422, "정산서에 $name 이름이 두 번 있습니다. 구분되게 적어 다시 올려 주세요.");
            }
            $x = ['name' => $name, 'hired_on' => $this->day($r['hired_on'] ?? null, $name), 'left_on' => $this->day($r['left_on'] ?? null, $name)];
            foreach (['base', 'allow', 'hourly', 'fee', 'total', ...Calc::QTY] as $k) {
                $x[$k] = $this->number($r[$k] ?? '', "$name 의 숫자", 0, 1e9) ?? 0;
            }
            $rows[$key] = $x;
        }
        if (!$rows || count($rows) > 500) {
            throw new HttpException(422, '정산서에서 직원을 찾지 못했습니다.');
        }
        $added = Db::transaction(function () use ($f, $ym, $rows) {
            $b = $this->lock((int)$f['id'], $ym);
            $all = $this->versions((int)$f['id']);
            $now = $this->at($all, $ym);
            $v = $now['data'] ?? ['common' => $all ? end($all)['data']['common'] : Calc::DEFAULTS, 'people' => []];
            $have = array_column($v['people'], 'name', 'key');
            $added = [];
            foreach ($rows as $key => $x) {
                if (isset($have[$key])) {
                    continue;
                }
                $p = ['name' => $x['name'], 'hired_on' => $x['hired_on'], 'left_on' => $x['left_on'], 'role' => $x['allow'] > 0 ? 'lead' : 'picker', 'since' => $x['hired_on'] ? null : $ym];
                foreach (['base', 'hourly', 'fee'] as $k) {
                    if ($x[$k] > 0 && $x[$k] != $v['common'][$k]) {
                        $p[$k] = $x[$k];
                    }
                }
                $v['people'][] = $p;
                $added[] = $x['name'];
            }
            if ($added) {
                $this->storeRates((int)$f['id'], $now['from_ym'] ?? $ym, $this->clean($v['common'], $v['people']));
            }
            Db::update('outsource_bills', ['billed' => json_encode(array_values($rows), JSON_UNESCAPED_UNICODE)], (int)$b['id']);
            return $added;
        });
        Audit::log('outsource', 'bill', (int)$f['id'], 'import', ['ym' => $ym, 'rows' => count($rows), 'added' => count($added)]);
        return ['added' => $added, 'rows' => count($rows)];
    }

    public function confirm(Request $req): array
    {
        $f = $this->firm($req->id());
        $ym = $this->ym($req->get('ym'));
        if ($ym >= date('Y-m')) {
            throw new HttpException(422, '이 달이 아직 끝나지 않았습니다.');
        }
        Db::transaction(function () use ($f, $ym, $req) {
            $b = $this->lock((int)$f['id'], $ym);
            $r = $this->calc($f, $ym, $b);
            if (!$r['rows']) {
                throw new HttpException(422, '정산할 사람이 없습니다.');
            }
            if ($r['total']['supply'] !== (int)$req->get('supply')) {
                throw new HttpException(409, '금액이 화면을 연 뒤 바뀌었습니다. 새로고침하고 다시 확인해 주세요.');
            }
            Db::update('outsource_bills', ['result' => json_encode($r, JSON_UNESCAPED_UNICODE), 'confirmed_at' => date('Y-m-d H:i:s'), 'confirmed_by' => Auth::id()], (int)$b['id']);
        });
        Audit::log('outsource', 'bill', (int)$f['id'], 'confirm', ['ym' => $ym]);
        return $this->view($f, $ym);
    }

    public function release(Request $req): array
    {
        $f = $this->firm($req->id());
        $ym = $this->ym($req->get('ym'));
        Db::query('UPDATE outsource_bills SET result = NULL, confirmed_at = NULL, confirmed_by = NULL WHERE firm_id = ? AND ym = ?', [$f['id'], $ym]);
        Audit::log('outsource', 'bill', (int)$f['id'], 'release', ['ym' => $ym]);
        return $this->view($f, $ym);
    }

    // ---- 아래는 급여 관리에서 직원 구분을 고를 때 (12-28 사용자) ----

    /** 이 달 단가테이블에 있는 사람 @return array<string, array> 이름 키 => [{firm_id, firm, left_on}] */
    public function tables(string $ym): array
    {
        $out = [];
        foreach (Groups::firms() as $f) {
            foreach ($this->at($this->versions($f['id']), $ym)['data']['people'] ?? [] as $p) {
                $out[$p['key']][] = ['firm_id' => $f['id'], 'firm' => $f['name'], 'left_on' => $p['left_on'] ?? null];
            }
        }
        return $out;
    }

    /**
     * 연차·휴가 화면: 그날 단가테이블에 있는 사람과 도급비에서 연차로 고른 날 (기록이 있는 날은 빼고)
     * @return array<string, array> 이름 키 => {key, name, hired_on, dates}
     */
    public function leaves(string $day): array
    {
        $out = $days = [];
        foreach (Groups::firms() as $f) {
            foreach ($f['active'] ? $this->at($this->versions($f['id']), substr($day, 0, 7))['data']['people'] ?? [] : [] as $p) {
                if ((!($p['left_on'] ?? null) || $p['left_on'] >= $day) && (!($p['hired_on'] ?? null) || $p['hired_on'] <= $day)) {
                    $out[$p['key']] = ['key' => (string)$p['key'], 'name' => $p['name'], 'hired_on' => $p['hired_on'] ?? null, 'dates' => []];
                }
            }
        }
        foreach ($out ? Db::all('SELECT edits FROM outsource_bills WHERE ym >= ? AND edits IS NOT NULL', [date('Y-m', strtotime("$day -13 month"))]) : [] as $b) {
            foreach ((json_decode($b['edits'], true) ?: [])['marks'] ?? [] as $key => $marks) {
                foreach (isset($out[$key]) ? array_keys($marks, 'leave', true) : [] as $d) {
                    $days[$key][$d] = true;
                }
            }
        }
        if ($days) {
            $all = array_merge(...array_map('array_keys', array_values($days)));
            foreach (Db::all('SELECT DISTINCT worker_key, work_date FROM attendance_scans WHERE removed_at IS NULL AND work_date BETWEEN ? AND ?', [min($all), max($all)]) as $s) {
                unset($days[$s['worker_key']][$s['work_date']]);
            }
        }
        foreach ($days as $key => $x) {
            $out[$key]['dates'] = array_keys($x);
        }
        return $out;
    }

    /** 근태 달력: 도급 관리에서 고른 연차·결근 @return array<int, array> [{key, name, firm, date, mark}] */
    public function picked(string $from, string $to): array
    {
        $out = [];
        $firms = array_column(Groups::firms(), null, 'id');
        foreach (Db::all('SELECT firm_id, ym, edits FROM outsource_bills WHERE ym BETWEEN ? AND ? AND edits IS NOT NULL', [substr($from, 0, 7), substr($to, 0, 7)]) as $b) {
            $marks = (json_decode($b['edits'], true) ?: [])['marks'] ?? [];
            $names = $marks ? array_column($this->at($this->versions((int)$b['firm_id']), $b['ym'])['data']['people'] ?? [], 'name', 'key') : [];
            foreach ($marks as $key => $days) {
                foreach (isset($names[$key]) ? $days : [] as $d => $mark) {
                    if ($d >= $from && $d <= $to && in_array($mark, ['leave', 'absent'], true)) {
                        $out[] = ['key' => (string)$key, 'name' => $names[$key], 'firm' => $firms[(int)$b['firm_id']]['name'] ?? null, 'date' => $d, 'mark' => $mark];
                    }
                }
            }
        }
        return $out;
    }

    /** 도급비를 확정한 달에 들어 있는 사람 @return string[] 이름 키 */
    public function confirmed(array $months): array
    {
        $out = [];
        foreach ($months as $ym) {
            foreach (Db::all('SELECT result FROM outsource_bills WHERE ym = ? AND result IS NOT NULL', [$ym]) as $b) {
                $out = [...$out, ...array_map('strval', array_column(json_decode($b['result'], true)['rows'] ?? [], 'key'))];
            }
        }
        return $out;
    }

    /** 단가테이블에 없으면 공통 단가의 피커로 넣음. 이미 있으면 단가를 바꾸지 않음 @return bool 새로 넣었는지 */
    public function place(int $firm, string $key, string $name, ?string $from, string $ym): bool
    {
        $f = $this->firm($firm);
        $all = $this->versions($firm);
        $now = $this->at($all, $ym);
        if (!$now) {
            throw new HttpException(422, "{$f['name']}에 {$ym}에 쓰는 단가테이블이 없습니다. 도급 관리에서 단가테이블을 먼저 저장해 주세요.");
        }
        if (in_array($key, array_column($now['data']['people'], 'key'), true)) {
            return false;
        }
        if (Db::one('SELECT id FROM outsource_bills WHERE firm_id = ? AND ym >= ? AND result IS NOT NULL', [$firm, $ym])) {
            throw new HttpException(409, "{$f['name']} {$ym} 이후 도급비를 이미 확정했습니다. 그 다음 달부터로 고르거나 확정을 풀고 바꿔 주세요.");
        }
        foreach ($all as $v) {
            if ($v['from_ym'] >= $now['from_ym'] && !in_array($key, array_column($v['data']['people'], 'key'), true)) {
                $v['data']['people'][] = ['name' => $name, 'hired_on' => $from, 'left_on' => null, 'role' => 'picker', 'since' => $from ? null : $ym];
                $this->storeRates($firm, $v['from_ym'], $this->clean($v['data']['common'], $v['data']['people']));
            }
        }
        Audit::log('outsource', 'rate', $firm, 'place', ['name' => $name, 'from' => $from ?? $ym]);
        return true;
    }

    /** 다른 구분으로 바꾸는 날의 전날을 퇴사일로. 그 뒤 도급비에서 빠짐 @return string[] 퇴사일을 넣은 도급사 */
    public function endRates(string $key, string $name, ?string $from, ?int $except): array
    {
        $done = [];
        foreach (Groups::firms() as $f) {
            if ($f['id'] === $except) {
                continue;
            }
            foreach ($this->versions($f['id']) as $v) {
                $hit = false;
                foreach ($v['data']['people'] as &$p) {
                    if ($p['key'] !== $key || (($p['left_on'] ?? null) && $from && $p['left_on'] < $from)) {
                        continue;
                    }
                    if (!$from || (string)($p['hired_on'] ?? '') >= $from) {
                        throw new HttpException(409, "$name 직원은 {$f['name']} 단가테이블에 있습니다. 바꾸는 날을 " . ($from ? '입사일보다 뒤로 ' : '') . '고르거나, 도급 관리의 단가테이블에서 먼저 지워 주세요.');
                    }
                    $p['left_on'] = date('Y-m-d', strtotime("$from -1 day"));
                    $hit = true;
                }
                unset($p);
                if ($hit) {
                    $this->storeRates($f['id'], $v['from_ym'], $this->clean($v['data']['common'], $v['data']['people']));
                    $done[$f['id']] = $f['name'];
                }
            }
            if (!isset($done[$f['id']])) {
                continue;
            }
            $ym = substr($from, 0, 7);
            foreach (Db::all('SELECT ym, result FROM outsource_bills WHERE firm_id = ? AND ym >= ? AND result IS NOT NULL', [$f['id'], $ym]) as $b) {
                if (in_array($key, array_map('strval', array_column(json_decode($b['result'], true)['rows'] ?? [], 'key')), true)) {
                    throw new HttpException(409, "$name 직원은 {$f['name']} {$b['ym']} 도급비를 확정했습니다. 그 다음 달부터로 고르거나 확정을 풀고 바꿔 주세요.");
                }
            }
            // 직접 적은 결근은 퇴사 뒤의 날까지 센 숫자일 수 있어 지움 (퇴사일 적기와 같음)
            $b = Db::one('SELECT * FROM outsource_bills WHERE firm_id = ? AND ym = ?', [$f['id'], $ym]);
            $qty = (json_decode($b['edits'] ?? '', true) ?: [])['qty'] ?? [];
            if (isset($qty[$key]['absent'])) {
                unset($qty[$key]['absent']);
                $this->storeEdits($b, ['qty' => array_filter($qty)]);
            }
            Audit::log('outsource', 'rate', $f['id'], 'leave', ['name' => $name, 'left_on' => date('Y-m-d', strtotime("$from -1 day"))]);
        }
        return array_values($done);
    }

    // ---- 아래는 계산 준비 ----

    private function view(array $f, string $ym): array
    {
        $b = Db::one('SELECT * FROM outsource_bills WHERE firm_id = ? AND ym = ?', [$f['id'], $ym]);
        $r = ($b['result'] ?? null) !== null ? json_decode($b['result'], true) : $this->calc($f, $ym, $b);
        $edits = json_decode($b['edits'] ?? '', true) ?: [];
        // 추가 근무 신청은 볼 때마다 붙임 (도급비는 설문에 적은 연장으로 계산하므로 금액과는 상관없음)
        $asks = Overtime::asks("$ym-01", date('Y-m-t', strtotime("$ym-01")));
        foreach ($asks ? $r['rows'] : [] as $i => $x) {
            foreach ($x['list'] ?? [] as $j => $d) {
                $r['rows'][$i]['list'][$j]['asks'] = $asks[$x['key']][$d['date']] ?? [];
            }
        }
        return $r + ['now' => null, 'out' => [], 'ym' => $ym, 'edits' => (object)($edits['qty'] ?? []), 'memo' => $edits['memo'] ?? '', 'confirmed_at' => $b['confirmed_at'] ?? null, 'open' => $ym >= date('Y-m')];
    }

    private function calc(array $f, string $ym, ?array $b): array
    {
        $v = $this->at($this->versions((int)$f['id']), $ym);
        $billed = [];
        foreach (json_decode($b['billed'] ?? '', true) ?: [] as $x) {
            $billed[SignupController::nameKey($x['name'])] = $x;
        }
        $edits = json_decode($b['edits'] ?? '', true) ?: [];
        // 이 달에 하루도 없는 사람(입사 전·퇴사 뒤)은 뺌
        $people = array_values(array_filter($v['data']['people'] ?? [], fn($p) => ($s = Calc::span($p, $ym))[0] <= $s[1]));
        [$days, $others] = $this->scans($people, $f['scan_name'] ?: $f['name'], $ym);
        $kinds = Groups::byKey();
        // 급여 관리에서 다른 구분으로 고른 사람은 빠뜨린 것이 아님
        $others = array_values(array_filter($others, fn($x) => !($g = Groups::at($kinds[SignupController::nameKey($x['name'])]['rows'] ?? [], date('Y-m-t', strtotime("$ym-01")))) || ($g['kind'] === 'outsource' && $g['firm_id'] === (int)$f['id'])));
        // 입사일 없이 나중에 넣은 사람은 넣은 달부터. 그 전 달은 일한 기록이 있을 때만
        $people = array_values(array_filter($people, fn($p) => ($p['since'] ?? '') <= $ym || isset($days[$p['key']]) || isset($billed[$p['key']]) || !empty($edits['qty'][$p['key']])));
        // 근태를 받기 전 달은 도급사 정산서의 시간으로
        $use = $edits['use'] ?? ($billed && !$days ? 'file' : 'scan');
        if (!$billed) {
            $use = 'scan';
        }
        $holidays = Settings::holidays();
        $today = date('Y-m-d');
        // 이 달에서 뺀 사람 (12-28 사용자)
        $skip = array_flip($edits['out'] ?? []);
        $out = [];
        foreach ($people as $p) {
            if (isset($skip[$p['key']])) {
                $out[] = ['key' => $p['key'], 'name' => $p['name'], 'days' => count($days[$p['key']] ?? [])];
            }
        }
        $keys = array_column($people, 'key');
        $people = array_values(array_filter($people, fn($p) => !isset($skip[$p['key']])));
        $last = $this->lastDays(array_column($people, 'key'), $days);
        // 전송이 멈춘 날을 퇴사로 보지 않게, 근태를 마지막으로 받은 날까지만
        $until = min(date('Y-m-d', strtotime('-1 day')), date('Y-m-t', strtotime("$ym-01")), Db::value('SELECT MAX(work_date) FROM attendance_scans WHERE removed_at IS NULL') ?: $today);
        $paid = $this->elsewhere((int)$f['id'], $ym);
        $asked = LeaveController::marks(); // 연차·휴가에서 승인한 날. 여기서 고른 것이 먼저
        $rows = [];
        foreach ($people as $p) {
            $key = $p['key'];
            $file = $billed[$key] ?? null;
            $scan = isset($days[$key]) ? Calc::hours($days[$key], $p, $ym, $holidays, $today, ($edits['marks'][$key] ?? []) + ($asked[$key] ?? [])) : null;
            $warn = $use === 'scan' ? ($scan['warn'] ?? ['이 달 출퇴근 기록이 없습니다. 시간을 적거나 일하지 않았으면 퇴사일을 적어 주세요']) : ($file ? [] : ['도급사 정산서에 없는 사람입니다']);
            $auto = $use === 'scan' ? ($scan['qty'] ?? null) : ($file ? array_intersect_key($file, array_flip(Calc::QTY)) : null);
            // 시간을 모르는 사람은 금액이 나가지 않게 모두 결근으로
            $auto ??= ['absent' => Calc::span($p, $ym)[2]] + array_fill_keys(Calc::QTY, 0);
            $q = ($edits['qty'][$key] ?? []) + $auto;
            if (isset($paid[$key])) {
                $warn[] = $paid[$key];
            }
            if ($file && !empty($v['data'])) {
                foreach (['base' => '기본급', 'allow' => '조장 수당', 'hourly' => '시급', 'fee' => '관리비'] as $k => $label) {
                    $ours = $p[$k] ?? ($k === 'allow' ? 0 : $v['data']['common'][$k]);
                    if (abs($file[$k] - $ours) >= 1) {
                        $warn[] = "$label 정산서 " . number_format($file[$k]) . ' / 단가테이블 ' . number_format($ours);
                    }
                }
            }
            $seen = $last[$key] ?? null;
            $idle = $seen && empty($p['left_on']) ? Calc::idle($seen, $until, $holidays) : 0;
            $gone = $idle >= Calc::GONE;
            if ($gone) {
                $warn = $use === 'scan' && !$scan ? [] : $warn; // 이 달 기록이 없다는 말과 겹침
                array_unshift($warn, '마지막 출근 ' . (int)substr($seen, 5, 2) . '/' . (int)substr($seen, 8) . " 뒤로 평일 {$idle}일째 기록이 없습니다. 퇴사했으면 [퇴사일]을 적어 주세요");
            }
            $upto = ['left_on' => min($today, $p['left_on'] ?? '' ?: $today)] + $p;
            $rows[] = ['key' => $key, 'name' => $p['name'], 'seen' => $seen, 'worked' => count($days[$key] ?? []), 'list' => $scan['list'] ?? null, 'leave' => $use === 'scan' ? $scan['leave'] ?? 0 : 0, 'unset' => $use === 'scan' ? $scan['unset'] ?? 0 : 0, 'span' => array_slice(Calc::span($p, $ym), 0, 2), 'gone' => $gone, 'now' => $ym === date('Y-m') ? Calc::person($v['data']['common'], $upto, $ym, $q) : null, 'auto' => $auto, 'qty' => $q, 'scan' => $scan['qty'] ?? null, 'file' => $file, 'warn' => $warn] + ['pay' => Calc::person($v['data']['common'], $p, $ym, $q)]
                + ['rate' => array_intersect_key($p, array_flip(['role', 'hired_on', 'left_on', 'allow'])) + array_combine(Calc::OWN, array_map(fn($k) => $p[$k] ?? $v['data']['common'][$k], Calc::OWN))];
        }
        return ['firm' => $f['name'], 'payer' => $f['payer'], 'from_ym' => $v['from_ym'] ?? null, 'common' => $v['data']['common'] ?? null, 'use' => $use, 'rows' => $rows, 'out' => $out,
            // 이 달은 아직 끝나지 않아 total 은 남은 날도 근무로 본 월말 예상, now 는 오늘까지
            'now' => $ym === date('Y-m') ? Calc::total(array_column($rows, 'now'), (float)($v['data']['common']['vat'] ?? 10)) : null,
            'total' => Calc::total(array_column($rows, 'pay'), (float)($v['data']['common']['vat'] ?? 10)),
            'billed' => $billed ? (int)round(array_sum(array_column($billed, 'total'))) : null,
            // 단가테이블에 없는 사람: 정산서에만 있거나, 이 도급사 소속으로 출퇴근한 사람
            'only_file' => array_values(array_map(fn($x) => $x['name'], array_diff_key($billed, array_flip($keys)))), 'only_scan' => $others];
    }

    /** @return array [이름 키 => [날짜 => 판정], 단가테이블에 없는 사람 [{name, days}]] */
    private function scans(array $people, string $company, string $ym): array
    {
        $keys = array_flip(array_column($people, 'key'));
        $norm = fn(?string $s) => mb_strtolower(preg_replace('/\s+|\(주\)|㈜|주식회사/u', '', (string)$s));
        $group = $others = [];
        $span = ["$ym-01", date('Y-m-t', strtotime("$ym-01"))];
        foreach (Fixes::apply(Db::all('SELECT * FROM attendance_scans WHERE work_date BETWEEN ? AND ? AND removed_at IS NULL ORDER BY work_date, scanned_at', $span), ...$span) as $s) {
            if (isset($keys[$s['worker_key']])) {
                $group[$s['worker_key']][$s['work_date']][] = $s;
            } elseif ($norm($s['company']) === $norm($company)) {
                $others[$s['worker_key']]['name'] = $s['worker'];
                $others[$s['worker_key']]['on'][$s['work_date']] = true;
            }
        }
        $grace = AttendanceController::graceSet(); // 봐주는 시간은 근태 관리의 판정 기준과 같게
        foreach ($group as $k => $days) {
            $group[$k] = array_map(function ($x) use ($grace) {
                $o = Judge::day($x, $grace, time());
                if (isset($o['fix'])) {
                    $raw = $x[0]['fix']['raw'];
                    $o['fix']['was'] = $raw ? array_intersect_key(Judge::day($raw, $grace, time()), ['in' => 1, 'out' => 1]) : null;
                }
                return $o;
            }, $days);
        }
        return [$group, array_values(array_map(fn($x) => ['name' => $x['name'], 'days' => count($x['on'])], $others))];
    }

    /** 사람마다 마지막으로 출근한 날 [이름 키 => 날짜]. 화면에서 고친 날도 봄 */
    private function lastDays(array $keys, array $days): array
    {
        $out = [];
        if ($keys) {
            foreach (Db::all('SELECT worker_key, MAX(work_date) AS d FROM attendance_scans WHERE removed_at IS NULL AND worker_key IN (' . implode(',', array_fill(0, count($keys), '?')) . ') GROUP BY worker_key', $keys) as $r) {
                $out[$r['worker_key']] = $r['d'];
            }
        }
        foreach ($days as $k => $x) {
            $out[$k] = max($out[$k] ?? '', max(array_keys($x)));
        }
        return $out;
    }

    /** 화면에서 고른 사람 (이 달 단가테이블에서) */
    private function who(?array $v, Request $req): array
    {
        foreach ($v['data']['people'] ?? [] as $p) {
            if ($p['key'] === $req->get('key')) {
                return $p;
            }
        }
        throw new HttpException(404, '단가테이블에 없는 사람입니다. 새로고침하고 다시 해 주세요.');
    }

    private function storeEdits(array $b, array $set): void
    {
        Db::update('outsource_bills', ['edits' => json_encode($set + (json_decode($b['edits'] ?? '', true) ?: []), JSON_UNESCAPED_UNICODE)], (int)$b['id']);
    }

    /** 급여 관리에서 급여를 주거나 다른 구분으로 고른 사람 @return array<string, string> 근태 이름 => 알림 */
    private function elsewhere(int $firm, string $ym): array
    {
        $out = [];
        foreach (Db::all('SELECT DISTINCT u.name, u.attendance_name FROM users u JOIN payroll_profiles p ON p.user_id = u.id WHERE u.active = 1') as $u) {
            $out[SignupController::nameKey($u['attendance_name'] ?: $u['name'])] = '급여 관리에도 있는 이름입니다. 두 번 지급되지 않는지 확인해 주세요';
        }
        foreach (Groups::byKey() as $key => $w) {
            $first = Groups::at($w['rows'], "$ym-01");
            $g = Groups::at($w['rows'], date('Y-m-t', strtotime("$ym-01")));
            $here = fn(?array $x) => $x && $x['kind'] === 'outsource' && $x['firm_id'] === $firm;
            if ($here($g) || $here($first)) {
                unset($out[$key]);
            } elseif ($g) {
                $out[$key] = '급여 관리에서 ' . Groups::KINDS[$g['kind']] . '(으)로 고른 사람입니다. 두 번 지급되지 않는지 확인해 주세요';
            }
        }
        return $out;
    }

    private function firm(int $id): array
    {
        $f = Db::one('SELECT * FROM outsource_firms WHERE id = ?', [$id]);
        if (!$f) {
            throw new HttpException(404, '도급사가 없습니다.');
        }
        return $f;
    }

    /** @return array 새 단가부터 [{from_ym, data: {common, people}}] */
    private function versions(int $firm): array
    {
        return array_map(function ($r) {
            $d = json_decode($r['data'], true);
            $d['common'] += Calc::DEFAULTS;
            // 조장·피커를 나누기 전(v200)에 저장한 것은 직책수당이 있으면 조장
            $d['people'] = array_map(function ($p) use ($d) {
                $role = $p['role'] ?? (($p['allow'] ?? 0) > 0 ? 'lead' : 'picker');
                return ['key' => SignupController::nameKey($p['name']), 'role' => $role, 'allow' => $role === 'lead' ? $d['common']['lead'] : 0] + $p;
            }, $d['people']);
            return ['from_ym' => $r['from_ym'], 'data' => $d];
        }, Db::all('SELECT from_ym, data FROM outsource_rates WHERE firm_id = ? ORDER BY from_ym DESC', [$firm]));
    }

    private function at(array $versions, string $ym): ?array
    {
        foreach ($versions as $v) {
            if ($v['from_ym'] <= $ym) {
                return $v;
            }
        }
        return null;
    }

    private function storeRates(int $firm, string $ym, array $data): void
    {
        Db::query('INSERT INTO outsource_rates (firm_id, from_ym, data, updated_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data), updated_by = VALUES(updated_by)', [$firm, $ym, json_encode($data, JSON_UNESCAPED_UNICODE), Auth::id()]);
    }

    /** 확정하지 않은 달만 */
    private function lock(int $firm, string $ym): array
    {
        Db::query('INSERT IGNORE INTO outsource_bills (firm_id, ym) VALUES (?, ?)', [$firm, $ym]);
        $b = Db::one('SELECT * FROM outsource_bills WHERE firm_id = ? AND ym = ? FOR UPDATE', [$firm, $ym]);
        if ($b['result'] !== null) {
            throw new HttpException(409, '확정한 달입니다. 확정을 풀고 고쳐 주세요.');
        }
        return $b;
    }

    private function clean(array $common, array $people): array
    {
        $c = [];
        foreach (Calc::DEFAULTS as $k => $_) {
            $won = $k === 'lead' || in_array($k, Calc::OWN, true);
            $v = $this->number($common[$k] ?? '', '공통 단가', 0, $won ? 1e8 : 100, $k);
            if ($v === null) {
                throw HttpException::validation([$k => '숫자를 적어 주세요. 없으면 0']);
            }
            $c[$k] = $v;
        }
        $out = [];
        foreach ($people as $p) {
            $name = is_array($p) ? Input::str($p, 'name', 80) : null;
            if ($name === null) {
                continue;
            }
            $key = SignupController::nameKey($name);
            if (isset($out[$key])) {
                throw new HttpException(422, "$name 이름이 두 번 있습니다. 출퇴근 설문과 같게 구분해 적어 주세요 (예: {$name}B).");
            }
            $x = ['name' => $name, 'hired_on' => $this->day($p['hired_on'] ?? null, $name), 'left_on' => $this->day($p['left_on'] ?? null, $name), 'role' => ($p['role'] ?? '') === 'lead' ? 'lead' : 'picker'];
            if ($x['hired_on'] && $x['left_on'] && $x['left_on'] < $x['hired_on']) {
                throw new HttpException(422, "$name 의 퇴사일이 입사일보다 빠릅니다.");
            }
            if (!$x['hired_on'] && !empty($p['since'])) {
                $x['since'] = $this->ym($p['since'], 'since');
            }
            foreach (Calc::OWN as $k) {
                $v = $this->number($p[$k] ?? '', "$name 단가", 0, 1e8);
                if ($v !== null) {
                    $x[$k] = $v;
                }
            }
            $out[$key] = $x;
        }
        return ['common' => $c, 'people' => array_values($out)];
    }
}
