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
use App\Modules\Core\Affiliation;
use App\Modules\Core\SignupController;
use App\Modules\Payroll\Settings;

/**
 * 도급 관리 (12-23 사용자): 도급사마다 단가테이블(적용 시작월별) → 월마다 근태로 공급가액 계산 → 확정.
 * 도급사가 보낸 정산서는 비교용 원자료이고, 금액은 우리 단가테이블로 계산함. 확정하면 결과를 통째로 저장.
 * 이력(audit_logs)에는 금액을 적지 않음
 */
class OutsourceController
{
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
            Db::update('outsource_bills', ['edits' => json_encode(['use' => $use, 'qty' => $qty, 'memo' => Input::str($req->input(), 'memo', 500)], JSON_UNESCAPED_UNICODE)], (int)$b['id']);
        });
        Audit::log('outsource', 'bill', (int)$f['id'], 'update', ['ym' => $ym, 'edited' => array_keys($qty)]);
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

    // ---- 아래는 계산 준비 ----

    private function view(array $f, string $ym): array
    {
        $b = Db::one('SELECT * FROM outsource_bills WHERE firm_id = ? AND ym = ?', [$f['id'], $ym]);
        $r = ($b['result'] ?? null) !== null ? json_decode($b['result'], true) : $this->calc($f, $ym, $b);
        $edits = json_decode($b['edits'] ?? '', true) ?: [];
        return $r + ['ym' => $ym, 'edits' => (object)($edits['qty'] ?? []), 'memo' => $edits['memo'] ?? '', 'confirmed_at' => $b['confirmed_at'] ?? null, 'open' => $ym >= date('Y-m')];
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
        // 입사일 없이 나중에 넣은 사람은 넣은 달부터. 그 전 달은 일한 기록이 있을 때만
        $people = array_values(array_filter($people, fn($p) => ($p['since'] ?? '') <= $ym || isset($days[$p['key']]) || isset($billed[$p['key']]) || !empty($edits['qty'][$p['key']])));
        // 근태를 받기 전 달은 도급사 정산서의 시간으로
        $use = $edits['use'] ?? ($billed && !$days ? 'file' : 'scan');
        if (!$billed) {
            $use = 'scan';
        }
        $holidays = Settings::holidays();
        $paid = $this->onPayroll();
        $rows = [];
        foreach ($people as $p) {
            $key = $p['key'];
            $file = $billed[$key] ?? null;
            $scan = isset($days[$key]) ? Calc::hours($days[$key], $p, $ym, $holidays, date('Y-m-d')) : null;
            $warn = $use === 'scan' ? ($scan['warn'] ?? ['이 달 출퇴근 기록이 없습니다. 시간을 적거나 일하지 않았으면 퇴사일을 적어 주세요']) : ($file ? [] : ['도급사 정산서에 없는 사람입니다']);
            $auto = $use === 'scan' ? ($scan['qty'] ?? null) : ($file ? array_intersect_key($file, array_flip(Calc::QTY)) : null);
            // 시간을 모르는 사람은 금액이 나가지 않게 모두 결근으로
            $auto ??= ['absent' => Calc::span($p, $ym)[2]] + array_fill_keys(Calc::QTY, 0);
            $q = ($edits['qty'][$key] ?? []) + $auto;
            if (isset($paid[$key])) {
                $warn[] = '급여 관리에도 있는 이름입니다. 두 번 지급되지 않는지 확인해 주세요';
            }
            if ($file && !empty($v['data'])) {
                foreach (['base' => '기본급', 'allow' => '조장 수당', 'hourly' => '시급', 'fee' => '관리비'] as $k => $label) {
                    $ours = $p[$k] ?? ($k === 'allow' ? 0 : $v['data']['common'][$k]);
                    if (abs($file[$k] - $ours) >= 1) {
                        $warn[] = "$label 정산서 " . number_format($file[$k]) . ' / 단가테이블 ' . number_format($ours);
                    }
                }
            }
            $rows[] = ['key' => $key, 'name' => $p['name'], 'auto' => $auto, 'qty' => $q, 'scan' => $scan['qty'] ?? null, 'file' => $file, 'warn' => $warn] + ['pay' => Calc::person($v['data']['common'], $p, $ym, $q)]
                + ['rate' => array_intersect_key($p, array_flip(['role', 'hired_on', 'left_on', 'allow'])) + array_combine(Calc::OWN, array_map(fn($k) => $p[$k] ?? $v['data']['common'][$k], Calc::OWN))];
        }
        $keys = array_column($people, 'key');
        return ['firm' => $f['name'], 'payer' => $f['payer'], 'from_ym' => $v['from_ym'] ?? null, 'common' => $v['data']['common'] ?? null, 'use' => $use, 'rows' => $rows,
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
        foreach (Db::all('SELECT * FROM attendance_scans WHERE work_date BETWEEN ? AND ? AND removed_at IS NULL ORDER BY work_date, scanned_at', ["$ym-01", date('Y-m-t', strtotime("$ym-01"))]) as $s) {
            if (isset($keys[$s['worker_key']])) {
                $group[$s['worker_key']][$s['work_date']][] = $s;
            } elseif ($norm($s['company']) === $norm($company)) {
                $others[$s['worker_key']]['name'] = $s['worker'];
                $others[$s['worker_key']]['on'][$s['work_date']] = true;
            }
        }
        $grace = AttendanceController::graceSet(); // 봐주는 시간은 근태 관리의 판정 기준과 같게
        foreach ($group as $k => $days) {
            $group[$k] = array_map(fn($x) => Judge::day($x, $grace, time()), $days);
        }
        return [$group, array_values(array_map(fn($x) => ['name' => $x['name'], 'days' => count($x['on'])], $others))];
    }

    /** 급여 설정이 있는 우리 직원의 근태 이름 */
    private function onPayroll(): array
    {
        $out = [];
        foreach (Db::all('SELECT DISTINCT u.name, u.attendance_name FROM users u JOIN payroll_profiles p ON p.user_id = u.id WHERE u.active = 1') as $u) {
            $out[SignupController::nameKey($u['attendance_name'] ?: $u['name'])] = true;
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

    /** 빈칸은 null, 숫자가 아니면 오류. 정수면 int 로 (저장한 값이 화면에 그대로 나오게) */
    private function number($v, string $label, float $min, float $max, ?string $field = null)
    {
        $v = is_scalar($v) ? str_replace([',', ' '], '', (string)$v) : '';
        if ($v === '') {
            return null;
        }
        if (!is_numeric($v) || $v < $min || $v > $max) {
            $msg = "$label: " . number_format($min) . '~' . number_format($max) . ' 사이의 숫자를 적어 주세요.';
            throw $field ? HttpException::validation([$field => $msg]) : new HttpException(422, $msg);
        }
        return (float)$v == (int)$v ? (int)$v : (float)$v;
    }

    private function day($v, string $name): ?string
    {
        if ($v === null || $v === '') {
            return null;
        }
        if (!is_string($v) || !preg_match('/^(\d{4})-(\d\d)-(\d\d)$/', $v, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
            throw new HttpException(422, "$name 의 날짜를 확인해 주세요.");
        }
        return $v;
    }

    private function ym($v, string $field = 'ym'): string
    {
        if (!is_string($v) || !preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $v)) {
            throw HttpException::validation([$field => '달을 골라 주세요.']);
        }
        return $v;
    }
}
