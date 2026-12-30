<?php
declare(strict_types=1);

namespace App\Modules\Payroll;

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
use App\Modules\Outsource\Calc as OutsourceCalc;

/**
 * 급여 (12-22 사용자). 엑셀처럼 지급일 하나로 조회 → 확인 → [확정] → [명세서 공개].
 *  - 확정 전에는 볼 때마다 근태로 다시 계산하고, 확정하면 그 순간의 값을 통째로 남겨 나중에 근태·급여·요율이 바뀌어도 금액이 그대로임
 *  - 이력(audit_logs)에는 금액을 적지 않음
 */
class PayrollController
{
    private ?array $scans = null;
    private ?Overtime $overtime = null;
    /** work_from 은 끌 수 있어 전체를 기억 */
    private ?array $grace = null;

    public function index(Request $req): array
    {
        $this->ready();
        $payOn = Settings::day($req->query('pay_on', date('Y-m-26')), '지급일');
        $targets = $this->targets($payOn);
        $this->load($targets);
        $items = [];
        foreach ($targets as $t) {
            $items[] = $this->row($t);
        }
        // 확정 전 점검 (12-29): 지난 확정 급여와 견줄 금액, 계좌가 없는 직원
        $last = $this->lastPaid(array_column($items, 'user_id'), $payOn);
        try {
            $bank = array_flip(array_column(Db::all('SELECT user_id FROM staff_private WHERE account IS NOT NULL'), 'user_id'));
        } catch (\PDOException $e) {
            $bank = null;
        }
        foreach ($items as &$x) {
            $x['last'] = $last[$x['user_id']] ?? null;
            $x['no_account'] = $bank !== null && !isset($bank[$x['user_id']]);
        }
        unset($x);
        $rate = array_filter(Settings::rates(), fn($r) => $r['effective_on'] <= $payOn);
        return ['rate_note' => ($r = end($rate)) && $r['effective_on'] === '2027-01-01' && (float)$r['data']['employ'] === .009 && str_contains((string)$r['note'], '인상안') ? '2027년 고용보험 근로자 요율이 0.9%로 들어 있습니다. 1.0%로 올리는 안이 공포됐는지 확인하고 [급여 기준]의 요율에서 맞춰 주세요. 0.9% 그대로면 그 줄의 비고를 지우면 이 안내가 사라집니다.' : null,
            'pay_on' => $payOn, 'items' => $items, 'unknown' => $this->unknown($targets, $payOn), 'next' => $this->nextDays(), 'leavers' => $this->leavers(), 'today' => date('Y-m-d'),
            'crew' => CrewPay::on($payOn), 'crew_lost' => CrewPay::lost(), 'payers' => Affiliation::payers()];
    }

    /** 직원마다 이 지급일 전에 확정한 마지막 급여 (퇴사 정산 제외) @return array<int,array{gross:int,pay_on:string}> */
    private function lastPaid(array $ids, string $payOn): array
    {
        if (!$ids) {
            return [];
        }
        $out = [];
        foreach (Db::all('SELECT user_id, pay_on, JSON_EXTRACT(result, \'$.gross\') AS gross FROM payroll_slips WHERE result IS NOT NULL AND pay_on < ? AND user_id IN (' . implode(',', array_map('intval', $ids)) . ") AND JSON_EXTRACT(result, '$.final') IS NULL ORDER BY pay_on", [$payOn]) as $r) {
            $out[(int)$r['user_id']] = ['gross' => (int)$r['gross'], 'pay_on' => $r['pay_on']];
        }
        return $out;
    }

    public function show(Request $req): array
    {
        $this->ready();
        $t = $this->target((int)$req->query('user_id', 0), Settings::day($req->query('from'), '시작일'), Settings::day($req->query('to'), '끝일'), Settings::day($req->query('pay_on'), '지급일'));
        return $this->detail($t);
    }

    /** 시간·유급휴가·더하고 뺄 금액·보류 */
    public function save(Request $req): array
    {
        $this->ready();
        $t = $this->fromBody($req);
        $edits = Profile::edits((array)$req->get('edits', []));
        foreach ($edits['leave'] as $d) {
            if ($d < $t['from'] || $d > $t['to']) {
                throw new HttpException(422, '유급휴가 날짜가 정산기간 밖입니다.');
            }
        }
        $edits['leave'] = array_values(array_diff($edits['leave'], array_keys($t['off']))); // 승인된 휴가는 신청에서 읽으므로 따로 저장하지 않음
        if (!$t['final'] || ($edits['pay_on'] ?? null) === $t['final']['default_on']) {
            unset($edits['pay_on']);
        } elseif (isset($edits['pay_on']) && $edits['pay_on'] <= $t['to']) {
            throw new HttpException(422, '지급일은 마지막 근무일 뒤로 골라 주세요.');
        }
        if ($t['final']) {
            $t['pay_on'] = $edits['pay_on'] ?? $t['final']['default_on'];
        }
        $hold = Input::bool($req->input(), 'hold');
        Db::transaction(function () use ($t, $edits, $hold) {
            $slip = $this->lock($t);
            if ($slip['result'] !== null) {
                throw new HttpException(409, '확정한 급여입니다. 확정을 풀고 고쳐 주세요.');
            }
            Db::update('payroll_slips', ['edits' => json_encode($edits, JSON_UNESCAPED_UNICODE), 'hold' => $hold, 'pay_on' => $t['pay_on']], (int)$slip['id']);
            Audit::log('payroll', 'slip', (int)$slip['id'], 'update', ['user_id' => $t['user_id'], 'from' => $t['from'], 'to' => $t['to'], 'edited' => array_keys(array_filter($edits)), 'hold' => $hold]);
        });
        return $this->detail($this->target($t['user_id'], $t['from'], $t['to'], $t['pay_on']));
    }

    /** 일자별 현황에서 고친 출퇴근·연장 시간 (12-28 사용자). 찍힌 기록은 그대로 두고 근태 관리에도 고친 값으로 보임 */
    public function saveDays(Request $req): array
    {
        $this->ready();
        $t = $this->fromBody($req);
        $save = function () use ($t, $req) {
            if ($this->lock($t)['result'] !== null) {
                throw new HttpException(409, '확정한 급여입니다. 확정을 풀고 고쳐 주세요.');
            }
            Fixes::save($t['user'], $t['from'], $t['to'], $req->get('items'), Input::str($req->input(), 'reason', 200));
        };
        $show = function () use ($t) {
            $this->scans = null;
            return $this->detail($this->target($t['user_id'], $t['from'], $t['to'], $t['pay_on']));
        };
        if ($req->get('preview')) {
            // 저장하기 전에 새 값으로 계산한 표 (12-28 사용자). 아무것도 남지 않음
            return Db::dry(function () use ($save, $show) {
                $save();
                return $show();
            });
        }
        Db::transaction($save);
        return $show();
    }

    /** 고른 사람만 확정. 화면에서 본 금액과 다르면 멈춤 */
    public function confirm(Request $req): array
    {
        $this->ready();
        $payOn = Settings::day($req->get('pay_on'), '지급일');
        $paidOn = Settings::day($req->get('paid_on') ?: $payOn, '실제 지급일');
        $items = $req->get('items');
        if (!is_array($items) || !$items) {
            throw new HttpException(422, '확정할 직원을 골라 주세요.');
        }
        $targets = [];
        foreach ($items as $x) {
            $t = $this->target((int)($x['user_id'] ?? 0), Settings::day($x['from'] ?? null, '시작일'), Settings::day($x['to'] ?? null, '끝일'), $payOn);
            if ($t['pay_on'] !== $payOn) {
                throw new HttpException(409, "{$t['user']['name']} 직원의 지급일이 {$t['pay_on']}로 바뀌었습니다. 새로고침하고 다시 확인해 주세요.");
            }
            $targets[$t['user_id'] . '|' . $t['from']] = $t + ['seen' => [(int)($x['gross'] ?? -1), (int)($x['net'] ?? -1)]];
        }
        $this->load($targets);
        $zeroOk = Input::bool($req->input(), 'zero_ok');
        Db::transaction(function () use ($targets, $payOn, $paidOn, $zeroOk) {
            foreach ($targets as $t) {
                $slip = $this->lock($t);
                $name = $t['user']['name'];
                if ($slip['result'] !== null) {
                    throw new HttpException(409, "$name 직원은 이미 확정되어 있습니다.");
                }
                if ((int)$slip['hold']) {
                    throw new HttpException(409, "$name 직원은 지급 보류입니다.");
                }
                if ($t['to'] >= date('Y-m-d')) {
                    throw new HttpException(422, "$name 직원의 정산기간이 아직 끝나지 않았습니다.");
                }
                $other = Db::one('SELECT period_from, period_to FROM payroll_slips WHERE user_id = ? AND id <> ? AND result IS NOT NULL AND period_from <= ? AND period_to >= ?', [$t['user_id'], $slip['id'], $t['to'], $t['from']]);
                if ($other) {
                    throw new HttpException(409, "$name 직원은 {$other['period_from']}~{$other['period_to']} 급여가 이미 확정되어 기간이 겹칩니다.");
                }
                $t['slip'] = $slip;
                $r = $this->calc($t);
                if ([$r['gross'], $r['net']] !== $t['seen']) {
                    throw new HttpException(409, "$name 직원의 금액이 화면을 연 뒤 바뀌었습니다. 새로고침하고 다시 확인해 주세요.");
                }
                // 근태가 이어지지 않아 0원이 된 급여를 모르고 확정하지 않게 (12-29)
                if ($r['gross'] <= 0 && !$zeroOk) {
                    $ask = "$name 직원의 지급액이 0원입니다. 출퇴근 기록이 이어지지 않았을 수 있으니 근태 관리 이름과 날마다 기록을 먼저 확인해 주세요.";
                    throw new HttpException(422, $ask, ['zero' => $ask]);
                }
                if ($r['net'] < 0) {
                    throw new HttpException(422, "$name 직원은 공제가 지급보다 많습니다.");
                }
                $snap = $r + ['name' => $name, 'paid_on' => $paidOn, 'profile' => $t['profile'], 'edits' => $t['edits']] + ($t['final'] ? ['final' => $t['final']] : []);
                Db::update('payroll_slips', ['result' => json_encode($snap, JSON_UNESCAPED_UNICODE), 'pay_on' => $payOn, 'confirmed_at' => date('Y-m-d H:i:s'), 'confirmed_by' => Auth::id()], (int)$slip['id']);
                Audit::log('payroll', 'slip', (int)$slip['id'], 'confirm', ['user_id' => $t['user_id'], 'from' => $t['from'], 'to' => $t['to']]);
            }
        });
        return ['ok' => true, 'count' => count($targets)];
    }

    /** 확정 풀기. 풀기 전 명세서는 이력에 남고, 다시 보낼 때까지 직원에게 보이지 않음 */
    public function release(Request $req): array
    {
        $this->ready();
        Db::transaction(function () use ($req) {
            $s = Db::one('SELECT * FROM payroll_slips WHERE id = ? FOR UPDATE', [$req->id()]);
            if (!$s || $s['result'] === null) {
                throw new HttpException(404, '확정한 급여가 없습니다.');
            }
            Db::insert('payroll_slip_history', ['slip_id' => $s['id'], 'result' => $s['result'], 'confirmed_at' => $s['confirmed_at'], 'sent_at' => $s['sent_at'], 'released_by' => Auth::id()]);
            Db::update('payroll_slips', ['result' => null, 'confirmed_at' => null, 'confirmed_by' => null, 'sent_at' => null, 'seen_at' => null], (int)$s['id']);
            Audit::log('payroll', 'slip', (int)$s['id'], 'release', ['user_id' => (int)$s['user_id'], 'sent' => $s['sent_at'] !== null]);
        });
        return ['ok' => true];
    }

    /** 직원이 본인 화면에서 볼 수 있게 함. 직원이 처음 연 시각은 seen_at 에 남아 명세서를 준 기록이 됨 */
    public function send(Request $req): array
    {
        $this->ready();
        $ids = array_values(array_unique(array_map('intval', (array)$req->get('ids', []))));
        if (!$ids) {
            throw new HttpException(422, '공개할 명세서를 골라 주세요.');
        }
        Db::transaction(function () use ($ids) {
            foreach ($ids as $id) {
                $s = Db::one('SELECT id, user_id, sent_at, result IS NOT NULL AS done FROM payroll_slips WHERE id = ? FOR UPDATE', [$id]);
                if (!$s || !(int)$s['done']) {
                    throw new HttpException(409, '확정한 명세서만 공개할 수 있습니다.');
                }
                if ($s['sent_at'] === null) {
                    Db::update('payroll_slips', ['sent_at' => date('Y-m-d H:i:s')], $id);
                    Audit::log('payroll', 'slip', $id, 'send', ['user_id' => (int)$s['user_id']]);
                }
            }
        });
        return ['ok' => true];
    }

    /**
     * 기업은행 급여이체 파일 (12-28 사용자). payer 가 없으면 지급처별로 넣을 사람·뺄 사람을 보여 주고, 있으면 그 지급처의 파일을 만듦.
     * 금액은 확정한 실지급액. 지급처마다 출금 계좌가 달라 파일을 나눔. 파일은 서버에 저장하지 않고 이력에는 금액·계좌를 적지 않음
     */
    public function transfer(Request $req): array
    {
        $this->ready();
        header('Cache-Control: no-store');
        $ids = array_values(array_unique(array_map('intval', (array)$req->get('ids', []))));
        $crew = CrewPay::keys($req->get('crew'));
        if ((!$ids && !$crew) || count($ids) + count($crew) > 1000) {
            throw new HttpException(422, '확정한 직원을 골라 주세요.');
        }
        $other = Input::bool($req->input(), 'other'); // 예금주가 직원 이름과 다른 사람도 넣기
        $marks = implode(',', array_fill(0, max(1, count($ids)), '?'));
        $key = fn(?string $s) => mb_strtolower(preg_replace('/\s+/u', '', (string)$s));
        $before = $this->transferred();
        $groups = $skip = $files = [];
        $slips = Db::all("SELECT id, user_id, result FROM payroll_slips WHERE id IN ($marks) ORDER BY id", $ids ?: [0]);
        usort($slips, fn($a, $b) => $this->place((int)$a['user_id']) <=> $this->place((int)$b['user_id']));
        foreach ($slips as $s) {
            $r = json_decode($s['result'] ?? '', true);
            $id = (int)$s['user_id'];
            $name = $r['name'] ?? $this->users()[$id]['name'] ?? '';
            $why = !$r ? '확정하지 않음' : ($r['net'] <= 0 ? '줄 금액이 0원 이하' : null);
            $a = null;
            if ($why === null) {
                try {
                    $a = StaffPrivate::forTransfer($id);
                    $why = $a ? ($a['holder'] === '' ? '예금주 없음' : null) : '급여 계좌 없음';
                } catch (HttpException $e) {
                    $why = '저장한 계좌를 풀지 못함';
                }
            }
            $differs = $a && !in_array($key($a['holder']), [$key($name), $key($this->users()[$id]['name'] ?? '')], true);
            if ($why === null && $differs && !$other) {
                $why = '예금주가 직원 이름과 다름 (' . $a['holder'] . ')';
            }
            if ($why !== null) {
                $skip[] = ['name' => $name, 'why' => $why, 'other' => $differs];
                continue;
            }
            $payer = Affiliation::payer($r['profile']['employer']);
            $groups[$payer][] = ['name' => $name, 'holder' => $a['holder'], 'bank' => $a['bank'], 'account' => StaffPrivate::tail($a['account']), 'amount' => $r['net'], 'from' => $r['from'], 'to' => $r['to'], 'got' => $before[(int)$s['id']] ?? null];
            $files[$payer][] = ['slip' => (int)$s['id'], 'amount' => $r['net']] + $a;
        }
        // 임시직 설치팀 (12-30 사용자): 급여 관리에서 확정한 것만
        foreach (CrewPay::confirmed($crew) as $k => $x) {
            [$a, $why, $differs] = $x['net'] <= 0 ? [null, '줄 금액이 0원 이하', false] : CrewPay::account($x);
            if ($why === null && $differs && !$other) {
                $why = '예금주가 팀 이름과 다름 (' . $a['holder'] . ')';
            }
            if ($why !== null) {
                $skip[] = ['name' => $x['name'], 'why' => $why, 'other' => $differs];
                continue;
            }
            $payer = Affiliation::payer($x['employer']);
            $groups[$payer][] = ['name' => $x['name'], 'holder' => $a['holder'], 'bank' => $a['bank'], 'account' => StaffPrivate::tail($a['account']), 'amount' => $x['net'], 'from' => $x['from'], 'to' => $x['to'], 'got' => $before[$k] ?? null];
            $files[$payer][] = ['crew' => $k, 'amount' => $x['net']] + $a;
        }
        ksort($groups);
        if ($req->get('payer') === null) {
            return ['groups' => array_map(fn($p, $l) => ['payer' => (string)$p, 'count' => count($l), 'sum' => array_sum(array_column($l, 'amount')), 'items' => $l], array_keys($groups), $groups), 'skip' => $skip];
        }
        $list = $files[(string)$req->get('payer')] ?? [];
        if (!$list || count($list) !== (int)$req->get('count') || array_sum(array_column($list, 'amount')) !== (int)$req->get('sum')) {
            throw new HttpException(409, '인원이나 금액이 화면을 연 뒤 바뀌었습니다. 창을 닫고 다시 확인해 주세요.');
        }
        $code = $req->get('bank') === 'code';
        $file = TransferFile::make($list, $code);
        Audit::log('payroll', 'transfer', null, 'download', ['slips' => array_column($list, 'slip')] + (($c = array_column($list, 'crew')) ? ['crew' => $c] : []) + ['count' => count($list), 'bank' => $code ? 'code' : 'name']);
        return ['file' => base64_encode($file)];
    }

    /** 명세서마다 마지막으로 이체 파일을 받은 때와 사람 (두 번 이체하지 않게 알림) @return array<int|string, string> */
    private function transferred(): array
    {
        $out = [];
        foreach (Db::all("SELECT a.detail, a.created_at, u.name FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id WHERE a.entity = 'transfer' AND a.module = 'payroll' AND a.created_at >= ? ORDER BY a.id", [date('Y-m-d', strtotime('-400 day'))]) as $x) {
            $d = json_decode($x['detail'] ?? '', true) ?: [];
            foreach ([...$d['slips'] ?? [], ...$d['crew'] ?? []] as $id) { // 직원은 명세서 번호, 설치팀은 정산월|팀
                $out[$id] = substr($x['created_at'], 0, 16) . ' ' . $x['name'];
            }
        }
        return $out;
    }

    /** 급여대장을 받을 세무회계 협력사와 담당자 이메일, 이 지급일에 보낸 이력 (12-28 사용자) */
    public function ledgerTo(Request $req): array
    {
        $this->ready();
        $on = Settings::day($req->query('pay_on'), '지급일');
        $firms = Db::all("SELECT id, COALESCE(NULLIF(short_name, ''), name) AS name FROM partners WHERE status = 'active' AND is_carrier = 1 AND FIND_IN_SET('tax', carrier_roles) ORDER BY name, id");
        foreach ($firms as &$f) {
            $f['contacts'] = Db::all("SELECT name, email, duty, recv_email FROM partner_contacts WHERE partner_id = ? AND COALESCE(email, '') <> '' ORDER BY recv_email DESC, is_primary DESC, sort, id", [$f['id']]);
        }
        unset($f);
        $logs = [];
        foreach (Db::all("SELECT a.detail, a.created_at, u.name FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id WHERE a.entity = 'ledger' AND a.module = 'payroll' AND a.action = 'mail' AND a.created_at >= ? ORDER BY a.id DESC", [date('Y-m-d', strtotime("$on -90 day"))]) as $x) {
            $d = json_decode($x['detail'] ?? '', true) ?: [];
            if (($d['pay_on'] ?? '') === $on) {
                $logs[] = ['at' => substr($x['created_at'], 0, 16), 'by' => (string)$x['name'], 'firm' => $d['firm'], 'to' => $d['to'], 'payers' => $d['payers'], 'slips' => [...$d['slips'], ...$d['crew'] ?? []]];
            }
        }
        return ['firms' => $firms, 'logs' => $logs];
    }

    /** 급여대장 메일을 만든 이력. 거래처에 등록한 주소로, 확정한 급여만. 엑셀은 화면에서 만들고 서버에 남기지 않음. 이력에 금액은 적지 않음 */
    public function ledgerMail(Request $req): array
    {
        $this->ready();
        $on = Settings::day($req->get('pay_on'), '지급일');
        $ids = array_values(array_unique(array_map('intval', (array)$req->get('ids', []))));
        $to = array_values(array_unique(array_map('strval', (array)$req->get('to', []))));
        $firm = Db::one("SELECT id, COALESCE(NULLIF(short_name, ''), name) AS name FROM partners WHERE id = ? AND status = 'active' AND is_carrier = 1 AND FIND_IN_SET('tax', carrier_roles)", [(int)$req->get('firm')])
            ?? throw new HttpException(422, '받는 세무회계 협력사를 골라 주세요.');
        $mine = array_column(Db::all('SELECT email FROM partner_contacts WHERE partner_id = ?', [$firm['id']]), 'email');
        if (!$to || array_diff($to, $mine)) {
            throw new HttpException(422, '거래처 관리에 등록한 이메일을 골라 주세요.');
        }
        $crew = CrewPay::keys($req->get('crew'));
        if ((!$ids && !$crew) || count($ids) + count($crew) > 1000) {
            throw new HttpException(422, '보낼 급여가 없습니다.');
        }
        $marks = implode(',', array_fill(0, max(1, count($ids)), '?'));
        $slips = Db::all("SELECT id, result FROM payroll_slips WHERE id IN ($marks) AND pay_on = ? AND result IS NOT NULL", [...($ids ?: [0]), $on]);
        $teams = array_filter(CrewPay::confirmed($crew), fn($x) => $x['pay_on'] === $on);
        if (count($slips) !== count($ids) || count($teams) !== count($crew)) {
            throw new HttpException(409, '창을 연 뒤 확정이 풀린 직원이 있습니다. 창을 닫고 다시 확인해 주세요.');
        }
        $payers = [];
        foreach ($slips as $s) {
            $p = Affiliation::payer(json_decode($s['result'], true)['profile']['employer']);
            $payers[$p] = ($payers[$p] ?? 0) + 1;
        }
        foreach ($teams as $x) {
            $p = Affiliation::payer($x['employer']);
            $payers[$p] = ($payers[$p] ?? 0) + 1;
        }
        ksort($payers);
        Audit::log('payroll', 'ledger', null, 'mail', ['pay_on' => $on, 'firm' => $firm['name'], 'to' => $to, 'payers' => $payers, 'slips' => $ids] + ($crew ? ['crew' => $crew] : []));
        return ['ok' => true];
    }

    /** 지급내역: 한 해에 확정한 급여 */
    public function history(Request $req): array
    {
        $this->ready();
        $y = (string)$req->query('year', date('Y'));
        if (!preg_match('/^20\d\d$/', $y)) {
            throw new HttpException(422, '연도를 확인해 주세요.');
        }
        $slips = Db::all('SELECT * FROM payroll_slips WHERE result IS NOT NULL AND pay_on BETWEEN ? AND ? ORDER BY id', ["$y-01-01", "$y-12-31"]);
        usort($slips, fn($a, $b) => [$b['pay_on'], $this->place((int)$a['user_id'])] <=> [$a['pay_on'], $this->place((int)$b['user_id'])]);
        $items = array_map(function ($s) {
            $r = json_decode($s['result'], true);
            return ['id' => (int)$s['id'], 'user_id' => (int)$s['user_id'], 'name' => $r['name'], 'employer' => Affiliation::payer($r['profile']['employer']), 'kind' => $r['profile']['kind'], 'pay_on' => $s['pay_on'], 'paid_on' => $r['paid_on'], 'left_on' => $r['left_on'] ?? null,
                'from' => $s['period_from'], 'to' => $s['period_to'], 'gross' => $r['gross'], 'off' => $r['off'], 'net' => $r['net'], 'company_total' => $r['company_total'], 'sent_at' => $s['sent_at'], 'seen_at' => $s['seen_at']];
        }, $slips);
        foreach (CrewPay::year($y) as $x) {
            $items[] = array_intersect_key($x, array_flip(['crew', 'id', 'ym', 'name', 'employer', 'kind', 'pay_on', 'paid_on', 'from', 'to', 'gross', 'off', 'net', 'company_total'])) + ['sent_at' => null, 'seen_at' => null];
        }
        usort($items, fn($a, $b) => $b['pay_on'] <=> $a['pay_on']); // 같은 지급일은 직원 먼저, 설치팀은 뒤에
        return ['year' => (int)$y, 'items' => $items];
    }

    public function staff(Request $req): array
    {
        $this->ready();
        $prof = Profile::all();
        header('Cache-Control: no-store');
        $private = StaffPrivate::all();
        $work = $this->workNow($prof);
        $payers = Affiliation::payers();
        $groups = Groups::view($this->users(), $prof);
        $items = [];
        foreach ($this->users() as $u) {
            $items[] = ['id' => (int)$u['id'], 'name' => $u['name'], 'work_name' => PunchController::workerName($u), 'belong' => Affiliation::shown($u['company'] ?? null), 'role_label' => Auth::perm()['labels'][$u['role']] ?? '직원', 'phone' => $u['phone'], 'payer' => in_array($co = Affiliation::payer($u['company'] ?? null), $payers, true) ? $co : null, 'emp_no' => $u['emp_no'] ?? null, 'hired_on' => $u['hired_on'] ?? null, 'no_login' => (int)($u['no_login'] ?? 0), 'active' => (int)$u['active'], 'profiles' => $prof[(int)$u['id']] ?? [],
                'private' => $private[(int)$u['id']] ?? ['rrn' => null, 'address' => null, 'bank' => null, 'account' => null, 'holder' => null], 'work' => $work[(int)$u['id']] ?? null] + $groups[(int)$u['id']];
        }
        return ['items' => $items, 'rules' => Settings::rules(), 'set' => array_intersect_key(Settings::policy(), ['month_hours' => 1, 'ordinary_all' => 1]), 'payers' => $payers, 'banks' => StaffPrivate::BANKS, 'kinds' => Groups::KINDS, 'firms' => Groups::firms()];
    }

    /** 직원 구분 정하기 (12-28 사용자): 우리 직원·도급사·외국인 임시직. 여러 명을 한 번에 */
    public function saveGroups(Request $req): array
    {
        $this->ready();
        $users = array_values(array_intersect_key($this->users(), array_flip(array_map('intval', (array)$req->get('ids', [])))));
        if (!$users) {
            throw new HttpException(422, '직원을 골라 주세요.');
        }
        $from = ($req->get('from_on') ?? '') === '' ? null : Settings::day($req->get('from_on'), '바꾸는 날');
        $ym = (string)($req->get('ym') ?: date('Y-m'));
        if (!preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $ym)) {
            throw HttpException::validation(['ym' => '달을 골라 주세요.']);
        }
        return ['ok' => true, 'count' => count($users), 'notes' => Groups::save($users, (string)$req->get('kind', ''), Input::int($req->input(), 'firm_id'), $from, $from ? substr($from, 0, 7) : $ym)];
    }

    /** 지급처 목록 고치기. 급여 설정에 쓰고 있는 이름은 지워도 목록에 다시 나옴 */
    public function savePayers(Request $req): array
    {
        $this->ready();
        $names = [];
        foreach ((array)$req->get('items', []) as $v) {
            $v = is_string($v) ? mb_substr(trim(preg_replace('/\s+/u', ' ', $v)), 0, 60) : '';
            if ($v !== '') {
                $names[mb_strtolower($v)] ??= $v;
            }
        }
        if (count($names) > 50) {
            throw new HttpException(422, '지급처는 50개까지 넣을 수 있습니다.');
        }
        Db::transaction(function () use ($names) {
            Db::query('DELETE FROM payroll_payers');
            foreach (array_values($names) as $i => $n) {
                Db::query('INSERT INTO payroll_payers (name, sort) VALUES (?, ?)', [$n, $i]);
            }
        });
        Audit::log('payroll', 'payers', null, 'update', ['count' => count($names)]);
        return ['payers' => Affiliation::payers()];
    }

    /** 직원마다 다음 지급일(오늘 포함)의 정산기간에 근태로 센 근무일수와 기본급·식대·차량유지비 합계 @return array<int, array> */
    private function workNow(array $prof): array
    {
        $targets = [];
        foreach ($this->users() as $id => $u) {
            $final = $this->final($id, $prof[$id] ?? []);
            if ($final && !$final['done']) {
                $targets[$id] = $this->make($u, $final['from'], $final['to'], $final['pay_on'], $prof[$id], $this->slip($id, $final['from'], $final['to']), $final);
            }
            for ($i = 0; $i <= 62 && !isset($targets[$id]) && isset($prof[$id]); $i++) {
                $payOn = date('Y-m-d', strtotime("+$i day"));
                foreach ($prof[$id] as $row) {
                    $rule = Settings::ruleOf($row['data']);
                    $per = $rule ? Settings::period($rule, $payOn) : null;
                    $p = $per ? $this->profileAt($prof[$id], $per[1]) : null;
                    if ($p && $p['effective_on'] === $row['effective_on']) {
                        $slip = Db::one('SELECT * FROM payroll_slips WHERE user_id = ? AND period_from = ? AND period_to = ?', [$id, ...$per]);
                        $targets[$id] = $this->make($u, $per[0], $per[1], $payOn, $prof[$id], $slip);
                        break;
                    }
                }
            }
        }
        $targets = array_filter($targets, fn($t) => $t['profile'] || ($t['slip']['result'] ?? null) !== null);
        $out = [];
        try {
            $this->load($targets);
            foreach ($targets as $id => $t) {
                $done = ($t['slip']['result'] ?? null) !== null;
                $r = $done ? json_decode($t['slip']['result'], true) : $this->calc($t);
                $sum = array_sum(array_column(array_filter($r['pay'], fn($x) => in_array($x['key'], ['base', 'meal', 'car'], true)), 'amount'));
                $out[$id] = ['from' => $t['from'], 'to' => $t['to'], 'days' => $r['work']['days'], 'worked' => $r['work']['worked'], 'weekdays' => $r['work']['weekdays'], 'sum' => $sum];
            }
        } catch (HttpException $e) {
            // 근태 표나 요율이 없어도 직원 설정은 열려야 함
        }
        return $out;
    }

    /** 주민등록번호는 뒷자리를 가려서 */
    public function staffPrivate(Request $req): array
    {
        header('Cache-Control: no-store');
        return StaffPrivate::show($this->staffId($req));
    }

    public function revealRrn(Request $req): array
    {
        header('Cache-Control: no-store');
        return ['rrn' => StaffPrivate::reveal($this->staffId($req))];
    }

    public function revealAccount(Request $req): array
    {
        header('Cache-Control: no-store');
        return ['account' => StaffPrivate::revealAccount($this->staffId($req))];
    }

    private function staffId(Request $req): int
    {
        $this->ready();
        $id = $req->id();
        if (!isset($this->users()[$id])) {
            throw new HttpException(404, '직원이 없습니다.');
        }
        return $id;
    }

    public function saveStaff(Request $req): array
    {
        $id = $this->staffId($req);
        $on = Settings::day($req->get('effective_on'), '적용 시작일');
        $p = Profile::clean((array)$req->get('data', []));
        $private = StaffPrivate::clean((array)$req->get('private', []));
        $before = Db::value('SELECT data FROM payroll_profiles WHERE user_id = ? AND effective_on <= ? ORDER BY effective_on DESC LIMIT 1', [$id, $on]);
        Db::transaction(function () use ($id, $on, $p, $before, $private) {
            Db::query('INSERT INTO payroll_profiles (user_id, effective_on, data, created_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data), created_by = VALUES(created_by)', [$id, $on, json_encode($p, JSON_UNESCAPED_UNICODE), Auth::id()]);
            $old = $before ? json_decode($before, true) : [];
            Audit::log('payroll', 'profile', $id, 'update', ['effective_on' => $on, 'changed' => array_keys(array_filter($p, fn($v, $k) => ($old[$k] ?? null) !== $v, ARRAY_FILTER_USE_BOTH))]);
            if ($private) {
                StaffPrivate::save($id, $private);
            }
        });
        return ['ok' => true];
    }

    /** 여러 직원의 정산기간·지급일·지급처를 한 번에 바꿈. 고르지 않은 쪽과 나머지 설정은 그대로 */
    public function saveRule(Request $req): array
    {
        $this->ready();
        $on = Settings::day($req->get('effective_on'), '적용 시작일');
        $key = (string)$req->get('rule', '');
        $pay = (string)$req->get('pay', '');
        $payer = Affiliation::payer(mb_substr(trim((string)$req->get('employer', '')), 0, 60));
        if ($key === '' && $pay === '' && $payer === '') {
            throw new HttpException(422, '바꿀 것을 하나 이상 골라 주세요.');
        }
        if (($key !== '' && !Settings::rule($key)) || ($pay !== '' && !ctype_digit($pay))) {
            throw HttpException::validation(['rule' => '정산기간과 지급일을 확인해 주세요.']);
        }
        $ids = array_values(array_unique(array_map('intval', (array)$req->get('ids', []))));
        $prof = Profile::all();
        Db::transaction(function () use ($ids, $prof, $on, $key, $pay, $payer) {
            foreach ($ids as $id) {
                $at = $this->profileAt($prof[$id] ?? [], $on);
                $name = $this->users()[$id]['name'] ?? '고른';
                if (!$at || !isset($this->users()[$id])) {
                    throw new HttpException(422, "$name 직원은 $on 에 적용되는 급여 설정이 없습니다.");
                }
                $new = ['rule' => $key ?: $at['data']['rule'], 'pay' => $pay !== '' ? (int)$pay : (Settings::ruleOf($at['data'])['pay'] ?? null)];
                $rule = Settings::rule($new['rule']);
                if ($key === '' && $pay === '') {
                    $new = []; // 지급처만 바꿈
                } elseif (!$rule || $new['pay'] === null || !Settings::payOk($rule, $new['pay']) || ($pay === '' && $rule['type'] !== Settings::rule($at['data']['rule'])['type'])) {
                    throw new HttpException(422, "$name 직원은 매월과 매주가 달라 지급일을 함께 골라야 합니다.");
                }
                Db::query('INSERT INTO payroll_profiles (user_id, effective_on, data, created_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data), created_by = VALUES(created_by)', [$id, $on, json_encode(($payer !== '' ? ['employer' => $payer] : []) + $new + $at['data'], JSON_UNESCAPED_UNICODE), Auth::id()]);
                Audit::log('payroll', 'profile', $id, 'update', ['effective_on' => $on, 'changed' => array_keys(array_filter(['rule' => $key !== '', 'pay' => $pay !== '', 'employer' => $payer !== '']))]);
            }
        });
        return ['ok' => true, 'count' => count($ids)];
    }

    /** 퇴사일(마지막 근무일)만 적기·지우기. 퇴사 정산은 가장 나중 급여 설정의 퇴사일을 봄 */
    public function saveLeave(Request $req): array
    {
        $id = $this->staffId($req);
        $left = ($req->get('left_on') ?? '') === '' ? null : Settings::day($req->get('left_on'), '퇴사일');
        $row = (Profile::all()[$id] ?? [])[0] ?? null;
        if (!$row) {
            throw new HttpException(422, '급여 설정이 없는 직원입니다.');
        }
        if ($left && $left < ($row['data']['hired_on'] ?? '')) {
            throw HttpException::validation(['left_on' => '퇴사일이 입사일보다 빠릅니다.']);
        }
        Db::transaction(function () use ($id, $left, $row) {
            Db::query('UPDATE payroll_profiles SET data = ? WHERE user_id = ? AND effective_on = ?', [json_encode(['left_on' => $left] + $row['data'], JSON_UNESCAPED_UNICODE), $id, $row['effective_on']]);
            Audit::log('payroll', 'profile', $id, 'update', ['effective_on' => $row['effective_on'], 'changed' => ['left_on'], 'left_on' => $left]);
        });
        return ['ok' => true];
    }

    public function settings(Request $req): array
    {
        $this->ready();
        return ['policy' => Settings::policy(), 'rules' => Settings::rules(), 'rates' => Settings::rates(), 'tax_since' => TaxTable::SINCE,
            'holidays' => array_map(fn($d, $n) => ['day' => $d, 'name' => $n], array_keys($h = Settings::holidays()), $h)];
    }

    public function saveSettings(Request $req): array
    {
        $this->ready();
        $done = Db::transaction(fn() => Settings::save($req->input()));
        Audit::log('payroll', 'settings', null, 'update', ['changed' => $done]);
        return ['ok' => true];
    }

    /** 본인 명세서 목록: 확정하고 보낸 것만 */
    public function my(Request $req): array
    {
        $this->mine();
        try {
            $rows = Db::all('SELECT id, result, sent_at, seen_at FROM payroll_slips WHERE user_id = ? AND result IS NOT NULL AND sent_at IS NOT NULL ORDER BY pay_on DESC, id DESC', [Auth::id()]);
        } catch (\PDOException $e) {
            return ['items' => []];
        }
        return ['items' => array_map(function ($s) {
            $r = json_decode($s['result'], true);
            return ['id' => (int)$s['id'], 'paid_on' => $r['paid_on'], 'from' => $r['from'], 'to' => $r['to'], 'net' => $r['net'], 'seen_at' => $s['seen_at']];
        }, $rows)];
    }

    public function mySlip(Request $req): array
    {
        $this->mine();
        $this->ready();
        $s = Db::one('SELECT * FROM payroll_slips WHERE id = ? AND user_id = ? AND result IS NOT NULL AND sent_at IS NOT NULL', [$req->id(), Auth::id()]);
        if (!$s) {
            throw new HttpException(404, '명세서가 없습니다.');
        }
        if ($s['seen_at'] === null) {
            Db::update('payroll_slips', ['seen_at' => date('Y-m-d H:i:s')], (int)$s['id']);
        }
        return ['slip' => self::paper(json_decode($s['result'], true), (int)$s['user_id'])];
    }

    /** 전 직원의 공개한 명세서: 한 해 (12-28 사용자: 대표·수석) */
    public function slips(Request $req): array
    {
        $this->ready();
        header('Cache-Control: no-store');
        $y = (string)$req->query('year', date('Y'));
        if (!preg_match('/^20\d\d$/', $y)) {
            throw new HttpException(422, '연도를 확인해 주세요.');
        }
        $items = array_map(function ($s) {
            $r = json_decode($s['result'], true);
            return ['id' => (int)$s['id'], 'place' => $this->place((int)$s['user_id']), 'belong' => Affiliation::shown($this->users()[(int)$s['user_id']]['company'] ?? null), 'mine' => (int)$s['user_id'] === (int)Auth::id(), 'name' => $r['name'], 'paid_on' => $r['paid_on'], 'from' => $r['from'], 'to' => $r['to'], 'gross' => $r['gross'], 'off' => $r['off'], 'net' => $r['net'], 'seen_at' => $s['seen_at']];
        }, Db::all('SELECT id, user_id, result, seen_at FROM payroll_slips WHERE result IS NOT NULL AND sent_at IS NOT NULL AND pay_on BETWEEN ? AND ?', ["$y-01-01", "$y-12-31"]));
        usort($items, fn($a, $b) => [$b['paid_on'], $a['place'], $a['id']] <=> [$a['paid_on'], $b['place'], $b['id']]);
        return ['year' => (int)$y, 'items' => $items];
    }

    /** 다른 직원의 명세서 한 장. 본인이 확인한 시각(seen_at)은 건드리지 않고, 누가 봤는지는 이력에 남김 */
    public function slipOf(Request $req): array
    {
        $this->ready();
        header('Cache-Control: no-store');
        $s = Db::one('SELECT * FROM payroll_slips WHERE id = ? AND result IS NOT NULL AND sent_at IS NOT NULL', [$req->id()]);
        if (!$s) {
            throw new HttpException(404, '명세서가 없습니다.');
        }
        if ((int)$s['user_id'] !== (int)Auth::id()) {
            Audit::log('payroll', 'slip', (int)$s['id'], 'view', ['user_id' => (int)$s['user_id']]);
        }
        return ['slip' => self::paper(json_decode($s['result'], true), (int)$s['user_id'])];
    }

    /** 명세서에 찍히는 것만 (회사 부담금·확인할 것·메모는 직원에게 보이지 않음) */
    private static function paper(array $r, int $userId): array
    {
        $r['days'] = array_map(fn($x) => array_diff_key($x, ['fix' => 1]), $r['days'] ?? []); // 고친 사람·사유는 본인에게 보내지 않음
        return array_intersect_key($r, array_flip(['name', 'paid_on', 'from', 'to', 'pay', 'deduct', 'gross', 'off', 'net', 'hourly', 'qty', 'work', 'days', 'left_on']))
            + ['employer' => $r['profile']['employer'], 'emp_no' => $r['profile']['emp_no'] ?: (string)$userId, 'kind' => Calc::KINDS[$r['profile']['kind']], 'basis' => $r['profile']['basis']];
    }

    private function mine(): void
    {
        if (in_array(Auth::user()['role'], ['carrier', 'customer'], true)) {
            throw new HttpException(403, '직원만 볼 수 있습니다.');
        }
        if (Auth::mustChangePassword(Auth::user())) {
            throw new HttpException(403, '비밀번호를 새 규칙에 맞게 바꾼 뒤 볼 수 있습니다.');
        }
    }

    // ---- 아래는 계산 준비 ----

    private function ready(): void
    {
        try {
            Db::value('SELECT 1 FROM payroll_holidays LIMIT 1');
        } catch (\PDOException $e) {
            throw new HttpException(503, '급여 표가 아직 준비되지 않았습니다. setup.php 로 DB 업데이트(090)를 먼저 실행해 주세요.');
        }
    }

    /** @return array<int, array> 외부 계정을 뺀 직원. 퇴사해 로그인을 막은 직원도 마지막 급여가 있으므로 넣음 */
    private function users(): array
    {
        static $list = null;
        if ($list === null) {
            $list = [];
            foreach (Affiliation::sortStaff(Db::all("SELECT * FROM users WHERE role NOT IN ('carrier', 'customer')")) as $u) {
                if (!empty($u['link_pending'])) {
                    continue; // 앱에서 가입했지만 누구인지 아직 확인하지 않음
                }
                unset($u['password_hash']);
                $list[(int)$u['id']] = $u;
            }
        }
        return $list;
    }

    /** 직원 목록과 같은 차례 (소속 순). 목록에 없는 직원은 맨 뒤 */
    private function place(int $userId): int
    {
        static $at = null;
        $at ??= array_flip(array_keys($this->users()));
        return $at[$userId] ?? count($at);
    }

    /** 이 날 지급할 사람: 지급 조건이 맞는 직원 + 이 지급일로 확정한 직원 + 지난 지급일에 보류한 직원 */
    private function targets(string $payOn): array
    {
        $prof = Profile::all();
        $slips = [];
        foreach (Db::all('SELECT * FROM payroll_slips WHERE pay_on = ? OR (hold = 1 AND result IS NULL AND pay_on < ?)', [$payOn, $payOn]) as $s) {
            $slips[$s['user_id'] . '|' . $s['period_from'] . '|' . $s['period_to']] = $s;
        }
        $out = [];
        foreach ($this->users() as $id => $u) {
            $done = [];
            $final = $this->final($id, $prof[$id] ?? []);
            foreach ($prof[$id] ?? [] as $row) {
                $rule = Settings::ruleOf($row['data']);
                $per = $rule ? Settings::period($rule, $payOn) : null;
                // 정산기간 끝 날에 적용되는 설정 하나만
                if (!$per || $row['effective_on'] > $per[1]) {
                    continue;
                }
                if ($final && $per[0] <= $final['left_on'] && $per[1] >= $final['start']) {
                    continue; // 퇴사 정산에 들어감. 이미 확정한 것은 아래에서 넣음
                }
                $p = $this->profileAt($prof[$id], $per[1]);
                if ($p['effective_on'] === $row['effective_on'] && ($p['data']['hired_on'] ?? '') <= $per[1] && ($p['data']['left_on'] ?? '9999-12-31') >= $per[0]) {
                    $done[$id . '|' . $per[0] . '|' . $per[1]] = $per;
                }
            }
            foreach ($slips as $k => $s) {
                $covered = $final && $s['period_from'] <= $final['left_on'] && $s['period_to'] >= $final['start'];
                if ((int)$s['user_id'] === $id && ($s['result'] !== null || ((int)$s['hold'] && !$covered))) {
                    $done[$k] = [$s['period_from'], $s['period_to']];
                }
            }
            foreach ($done as $k => [$from, $to]) {
                $t = $this->make($u, $from, $to, $payOn, $prof[$id] ?? [], $slips[$k] ?? $this->slip($id, $from, $to));
                if (!$t['away'] || ($t['slip']['result'] ?? null) !== null) {
                    $out[$k] = $t;
                }
            }
            if ($final && !$final['done']) {
                $s = $this->slip($id, $final['from'], $final['to']);
                if ($final['pay_on'] === $payOn || ((int)($s['hold'] ?? 0) && $final['pay_on'] < $payOn)) {
                    $out["$id|{$final['from']}|{$final['to']}"] = $this->make($u, $final['from'], $final['to'], $payOn, $prof[$id], $s, $final);
                }
            }
        }
        return $out;
    }

    /** 이 기간의 명세서. 퇴사일을 적거나 고쳐 끝 날이 바뀌었으면 시작일이 같은 확정 전 명세서(적어 둔 시간·메모·보류)를 이어 씀 */
    private function slip(int $userId, string $from, string $to): ?array
    {
        return Db::one('SELECT * FROM payroll_slips WHERE user_id = ? AND period_from = ? AND (period_to = ? OR result IS NULL) ORDER BY period_to = ? DESC, id DESC LIMIT 1', [$userId, $from, $to, $to]) ?: null;
    }

    /** 퇴사 정산 (12-28 사용자). 퇴사일이 없거나 그때 우리 직원이 아니면 null. done 이면 더 줄 것이 없음 */
    private function final(int $id, array $prof): ?array
    {
        $left = $prof[0]['data']['left_on'] ?? null;
        $at = $left ? $this->profileAt($prof, $left) ?? end($prof) : null;
        $rule = $at ? Settings::ruleOf($at['data']) : null;
        $own = $rule ? Groups::own(Groups::all()[$id] ?? [], Leaving::add($left, -100), $left) : null;
        if (!$own) {
            return null;
        }
        $slips = array_map(function ($s) {
            $r = json_decode($s['result'], true);
            return ['from' => $s['period_from'], 'to' => $s['period_to'], 'pay_on' => $s['pay_on'], 'insured' => (bool)array_intersect(['pension', 'health'], array_column($r['deduct'], 'key'))];
        }, Db::all('SELECT period_from, period_to, pay_on, result FROM payroll_slips WHERE user_id = ? AND result IS NOT NULL', [$id]));
        $f = Leaving::plan($rule, $left, max($prof[0]['data']['hired_on'] ?? '', $own[0]), $slips);
        if (!$f || $f['done']) {
            return $f;
        }
        $f['default_on'] = $f['pay_on'];
        $set = json_decode($this->slip($id, $f['from'], $f['to'])['edits'] ?? '[]', true)['pay_on'] ?? null;
        if ($set && $set > $left) {
            $f['pay_on'] = $set;
        }
        return $f;
    }

    /** 확정하지 않은 퇴사 정산과, 퇴사일이 비었는데 출근 기록이 끊긴 직원 */
    private function leavers(): array
    {
        $today = date('Y-m-d');
        $last = array_column(Db::all('SELECT worker_key, MAX(work_date) AS d FROM attendance_scans WHERE removed_at IS NULL AND work_date BETWEEN ? AND ? GROUP BY worker_key', [Leaving::add($today, -60), $today]), 'd', 'worker_key');
        $until = min(Leaving::add($today, -1), $last ? max($last) : $today); // 근태 전송이 멈춘 날을 퇴사로 보지 않게
        $holidays = Settings::holidays();
        $out = ['final' => [], 'gone' => []];
        $prof = Profile::all();
        foreach ($this->users() as $id => $u) {
            $p = $prof[$id][0]['data'] ?? null;
            if (!$p) {
                continue;
            }
            $row = ['user_id' => $id, 'name' => $u['name'], 'belong' => Affiliation::shown($u['company'] ?? null)];
            if (!empty($p['left_on'])) {
                $f = $p['left_on'] >= Leaving::add($today, -90) ? $this->final($id, $prof[$id]) : null;
                if ($f && !$f['done']) {
                    $out['final'][] = $row + array_intersect_key($f, ['left_on' => 1, 'due' => 1, 'from' => 1, 'to' => 1, 'pay_on' => 1]) + ['hold' => (int)($this->slip($id, $f['from'], $f['to'])['hold'] ?? 0)];
                }
                continue;
            }
            $seen = $last[PunchController::workerKey($u)] ?? null;
            if ($seen && !$p['full'] && (Groups::at(Groups::all()[$id] ?? [], $today)['kind'] ?? 'own') === 'own' && ($idle = OutsourceCalc::idle($seen, $until, $holidays)) >= OutsourceCalc::GONE) {
                $out['gone'][] = $row + ['seen' => $seen, 'idle' => $idle];
            }
        }
        return $out;
    }

    private function profileAt(array $list, string $day): ?array
    {
        foreach ($list as $r) {
            if ($r['effective_on'] <= $day) {
                return $r;
            }
        }
        return null;
    }

    private function make(array $u, string $from, string $to, string $payOn, array $prof, ?array $slip, ?array $final = null): array
    {
        $at = $this->profileAt($prof, $to);
        // 확정한 퇴사 정산은 그때의 방식으로 다시 견줌
        $final ??= isset($slip['result']) ? json_decode($slip['result'], true)['final'] ?? null : null;
        if ($final && ($at ??= end($prof) ?: null)) {
            $at['data']['left_on'] = $prof[0]['data']['left_on'] ?? $final['left_on'];
        }
        $changed = $at && $at['effective_on'] > $from && $this->profileAt($prof, $from);
        [$olds, $same] = $changed ? $this->olds($prof, $from, $to, $at['data']) : [[], false];
        if (($slip['result'] ?? null) !== null && !isset(json_decode($slip['result'], true)['olds'])) {
            $olds = []; // 나눠 계산하기 전(v334 앞)에 확정한 것은 그때 방식으로 견줌
        }
        // 도급사나 외국인 임시직으로 고른 날은 급여에서 뺌 (12-28 사용자)
        $own = Groups::own(Groups::all()[(int)$u['id']] ?? [], $from, $to);
        // 승인된 휴가: 연차·유급휴가는 유급일로, 반차는 나온 날이라 그대로 두고 알리기만 (12-29)
        $off = array_filter(LeaveController::approved((int)$u['id']), fn($d) => $d >= $from && $d <= $to, ARRAY_FILTER_USE_KEY);
        $edits = json_decode($slip['edits'] ?? '[]', true) ?: [];
        $edits['leave'] = array_values(array_unique(array_merge($edits['leave'] ?? [], array_keys(array_intersect($off, ['annual', 'paid'])))));
        return ['off' => $off, 'olds' => $olds, 'same' => $same, 'user_id' => (int)$u['id'], 'user' => $u, 'from' => $from, 'to' => $to, 'pay_on' => $payOn, 'slip' => $slip, 'final' => $final, 'profile' => $own ? $at['data'] ?? null : null, 'own' => $own, 'away' => !$own,
            'changed_on' => $changed ? $at['effective_on'] : null, 'edits' => $edits];
    }

    private const MONEY = ['base' => 1, 'daily' => 1, 'hourly' => 1, 'meal' => 1, 'car' => 1, 'weekend_daily' => 1];

    /**
     * 정산기간 가운데 급여 금액이 바뀌었으면 바뀌기 앞의 설정들 (12-29: 인상한 날부터만 새 금액으로).
     * 급여 형태나 구분이 바뀐 것은 나눠 계산할 수 없어 빈 값 @return array{0:array,1:bool} [앞의 설정들, 금액이 모두 같은지]
     */
    private function olds(array $prof, string $from, string $to, array $last): array
    {
        $list = array_values(array_filter(array_reverse($prof), fn($x) => $x['effective_on'] > $from && $x['effective_on'] <= $to));
        $out = [];
        $now = $this->profileAt($prof, $from)['data'];
        $same = true;
        foreach ($list as $x) {
            if ([$now['basis'], $now['kind'], $now['weekly_pay']] !== [$last['basis'], $last['kind'], $last['weekly_pay']]) {
                return [[], false];
            }
            if (array_intersect_key($now, self::MONEY) != array_intersect_key($x['data'], self::MONEY)) {
                $out[] = ['to' => date('Y-m-d', strtotime('-1 day', strtotime($x['effective_on']))), 'p' => $now];
                $same = false;
            }
            $now = $x['data'];
        }
        return [$out, $same];
    }

    private function target(int $userId, string $from, string $to, string $payOn): array
    {
        $u = $this->users()[$userId] ?? null;
        if (!$u) {
            throw new HttpException(404, '직원이 없습니다.');
        }
        $slip = Db::one('SELECT * FROM payroll_slips WHERE user_id = ? AND period_from = ? AND period_to = ?', [$userId, $from, $to]);
        $prof = Profile::all()[$userId] ?? [];
        $final = ($slip['result'] ?? null) === null ? $this->final($userId, $prof) : null;
        if ($final && ($final['done'] || [$final['from'], $final['to']] !== [$from, $to])) {
            $final = null;
        }
        if ($final) {
            $payOn = $final['pay_on'];
        }
        $t = $this->make($u, $from, $to, $payOn, $prof, $slip ?: $this->slip($userId, $from, $to), $final);
        if (!$t['profile'] && ($slip['result'] ?? null) === null) {
            throw new HttpException(422, $t['away'] ? "{$u['name']} 직원은 이 기간에 도급사나 외국인 임시직으로 정해져 급여를 계산하지 않습니다." : "{$u['name']} 직원의 급여 설정이 없습니다.");
        }
        // 주소를 바꿔 아무 기간이나 만들지 못하게: 지급 조건에 맞는 기간이거나 이미 있는 명세서(보류)만
        if (!$slip && !$final && Settings::period(Settings::ruleOf($t['profile']) ?? ['type' => 'month', 'start' => 1, 'pay' => 0], $payOn) !== [$from, $to]) {
            throw new HttpException(422, '이 지급일의 정산기간이 아닙니다.');
        }
        return $t;
    }

    private function fromBody(Request $req): array
    {
        return $this->target((int)$req->get('user_id'), Settings::day($req->get('from'), '시작일'), Settings::day($req->get('to'), '끝일'), Settings::day($req->get('pay_on'), '지급일'));
    }

    private function lock(array $t): array
    {
        if ($t['slip'] && $t['slip']['result'] === null && $t['slip']['period_to'] !== $t['to']) {
            Db::query('UPDATE payroll_slips SET period_to = ?, pay_on = ? WHERE id = ? AND result IS NULL', [$t['to'], $t['pay_on'], $t['slip']['id']]); // 퇴사일이 바뀐 확정 전 명세서
        }
        Db::query('INSERT IGNORE INTO payroll_slips (user_id, period_from, period_to, pay_on) VALUES (?, ?, ?, ?)', [$t['user_id'], $t['from'], $t['to'], $t['pay_on']]);
        return Db::one('SELECT * FROM payroll_slips WHERE user_id = ? AND period_from = ? AND period_to = ? FOR UPDATE', [$t['user_id'], $t['from'], $t['to']]);
    }

    /** 필요한 기간의 출퇴근을 한 번에 읽음. 주휴는 주 단위라 앞 주부터 */
    private function load(array $targets): void
    {
        $this->scans = [];
        if (!$targets) {
            return;
        }
        $from = date('Y-m-d', strtotime('-7 day', strtotime(min(array_column($targets, 'from')))));
        $this->overtime = Overtime::load($from, max(array_column($targets, 'to')));
        try {
            $rows = Db::all('SELECT * FROM attendance_scans WHERE work_date BETWEEN ? AND ? AND removed_at IS NULL ORDER BY work_date, scanned_at', [$from, max(array_column($targets, 'to'))]);
        } catch (\PDOException $e) {
            throw new HttpException(503, '근태 관리 표가 아직 준비되지 않았습니다. setup.php 로 DB 업데이트(070·071)를 먼저 실행해 주세요.');
        }
        foreach (Fixes::apply($rows, $from, max(array_column($targets, 'to'))) as $s) {
            $this->scans[$s['worker_key']][$s['work_date']][] = $s;
        }
    }

    private function days(array $t): array
    {
        if ($this->scans === null) {
            $this->load([$t]);
        }
        $out = [];
        $from = date('Y-m-d', strtotime('-7 day', strtotime($t['from'])));
        $key = PunchController::workerKey($t['user']);
        $workFrom = ($this->grace ??= AttendanceController::graceSet())['work_from'];
        foreach ($this->scans[$key] ?? [] as $day => $scans) {
            if ($day >= $from && $day <= $t['to']) {
                // 봐주는 시간은 급여 기준에서 따로 봄
                $judge = fn(array $s) => Judge::day($s, ['late_grace' => 0, 'early_grace' => 0, 'work_from' => $workFrom], time(), $this->overtime->rule($key, $day));
                $raw = $scans[0]['fix']['raw'] ?? [];
                $out[] = $judge($scans) + ($raw ? ['was' => array_intersect_key($judge($raw), ['in' => 1, 'out' => 1])] : []);
            }
        }
        return $out;
    }

    private function calc(array $t): array
    {
        $r = Calc::run($this->within($t['profile'], $t), $t['from'], $t['to'], $this->days($t), $t['edits'], Settings::policy(), Settings::rate($t['pay_on'], $t['to']), Settings::holidays(), $t['final'], $t['olds']);
        if ($t['olds']) {
            $r['olds'] = array_column($t['olds'], 'to');
        }
        if ($t['final'] && $t['pay_on'] > $t['final']['due']) {
            $r['warn'][] = "지급일이 퇴사 뒤 14일({$t['final']['due']})을 넘습니다. 직원과 합의한 것이 아니면 지급일을 당겨 주세요";
        }
        if ($t['final'] && ($t['profile']['hired_on'] ?? '') !== '' && Leaving::add($t['final']['left_on'], -364) >= $t['profile']['hired_on']) {
            $r['notes'][] = '1년 이상 일한 직원이라 퇴직금이 따로 있을 수 있습니다. 이 정산에는 들어 있지 않습니다';
        }
        if ($t['own'] !== [$t['from'], $t['to']]) {
            $r['warn'][] = "직원 구분이 바뀌어 우리 직원인 {$t['own'][0]}~{$t['own'][1]}만 계산했습니다";
        }
        if ($t['changed_on']) {
            $r['warn'][] = "정산기간 가운데({$t['changed_on']}) 급여 설정이 바뀌었습니다. " . ($t['olds'] ? '바뀐 날 앞뒤로 나눠 계산했으니 금액을 확인해 주세요'
                : ($t['same'] ? '급여 금액은 같고 나머지는 새 설정으로 계산했습니다' : '새 설정으로 전체를 계산했습니다'));
        }
        $last = Db::value('SELECT MAX(period_to) FROM payroll_slips WHERE user_id = ? AND result IS NOT NULL AND period_to < ?', [$t['user_id'], $t['from']]);
        if ($last && date('Y-m-d', strtotime('+1 day', strtotime($last))) < $t['from'] && !($t['profile']['hired_on'] > $last) && $this->gap($last, $t['from'])) {
            $r['warn'][] = "지난번 확정한 급여가 {$last}까지라 그 사이가 비어 있습니다";
        }
        $other = Db::one('SELECT period_from, period_to FROM payroll_slips WHERE user_id = ? AND result IS NOT NULL AND NOT (period_from = ? AND period_to = ?) AND period_from <= ? AND period_to >= ?', [$t['user_id'], $t['from'], $t['to'], $t['to'], $t['from']]);
        if ($other) {
            $r['warn'][] = "{$other['period_from']}~{$other['period_to']} 급여가 이미 확정되어 기간이 겹칩니다 (확정할 수 없음)";
        }
        $wait = (int)Db::value("SELECT COUNT(*) FROM punch_requests WHERE user_id = ? AND status = 'wait' AND punched_at BETWEEN ? AND ?", [$t['user_id'], $t['from'], $t['to'] . ' 23:59:59']);
        if ($wait) {
            $r['warn'][] = "승인을 기다리는 출퇴근이 {$wait}건 있습니다 (승인하면 급여에 들어감)";
        }
        if (($half = count(array_intersect($t['off'], ['half']))) && $t['profile']['basis'] !== 'month') {
            $r['warn'][] = "반차가 {$half}일 있습니다. 일급·시급 직원의 반차 유급분은 저절로 들어가지 않으니 더할 금액에 적어 주세요";
        }
        if (LeaveController::ready() && ($n = (int)Db::value("SELECT COUNT(*) FROM leave_requests WHERE user_id = ? AND status = 'wait' AND from_on <= ? AND to_on >= ?", [$t['user_id'], $t['to'], $t['from']]))) {
            $r['warn'][] = "승인을 기다리는 휴가 신청이 {$n}건 있습니다 (승인하면 급여에 들어감)";
        }
        $wait = Overtime::ready() ? (int)Db::value("SELECT COUNT(*) FROM overtime_requests WHERE user_id = ? AND status = 'wait' AND work_date BETWEEN ? AND ?", [$t['user_id'], $t['from'], $t['to']]) : 0;
        if ($wait) {
            $r['warn'][] = "승인을 기다리는 추가 근무 신청이 {$wait}건 있습니다 (승인하면 급여에 들어감)";
        }
        $name = $t['user']['attendance_name'] ?: $t['user']['name'];
        if (SignupController::taken($name, $t['user_id'])) {
            $r['warn'][] = "근태 관리 이름이 \"{$name}\"(으)로 같은 직원이 있어(퇴사자 포함) 출퇴근 기록을 찾지 못합니다. 직원 등록에서 한 명의 근태 관리 이름을 \"{$name}B\"처럼 나눠 주세요";
        }
        return $r;
    }

    /** 우리 직원인 날까지만 계산하게 (입사·퇴사와 같은 방식으로 나눔) */
    private function within(array $p, array $t): array
    {
        if (!$t['own'] || $t['own'] === [$t['from'], $t['to']]) {
            return $p;
        }
        return ['hired_on' => max($t['own'][0], $p['hired_on'] ?? ''), 'left_on' => min($t['own'][1], $p['left_on'] ?? '9999-12-31')] + $p;
    }

    /** 두 정산기간 사이에 일요일 말고 빈 날이 있는지 (주급은 월~토라 일요일이 비어 있음) */
    private function gap(string $last, string $from): bool
    {
        for ($t = strtotime('+1 day', strtotime($last)); date('Y-m-d', $t) < $from; $t = strtotime('+1 day', $t)) {
            if (date('w', $t) !== '0') {
                return true;
            }
        }
        return false;
    }

    private function detail(array $t): array
    {
        $s = $t['slip'];
        $done = ($s['result'] ?? null) !== null;
        $r = $done ? json_decode($s['result'], true) : $this->calc($t);
        $out = ['user_id' => $t['user_id'], 'name' => $done ? $r['name'] : $t['user']['name'], 'from' => $t['from'], 'to' => $t['to'], 'pay_on' => $t['pay_on'],
            'id' => $s ? (int)$s['id'] : null, 'status' => $done ? 'confirmed' : ((int)($s['hold'] ?? 0) ? 'hold' : 'draft'),
            'confirmed_at' => $s['confirmed_at'] ?? null, 'sent_at' => $s['sent_at'] ?? null, 'seen_at' => $s['seen_at'] ?? null,
            'left_on' => $r['left_on'] ?? null, 'final' => $t['final'] ? array_intersect_key($t['final'], ['left_on' => 1, 'due' => 1, 'default_on' => 1]) : null,
            'edits' => $done ? $r['edits'] : $t['edits'], 'profile' => $done ? $r['profile'] : $t['profile'], 'result' => ['days' => $this->asked($t, $r['days'] ?? [])] + $r, 'changed' => $done ? $this->changed($t, $r) : [], 'redo' => $done ? $this->redo($t, $r) : null, 'off' => (object)$t['off'], 'late_cut' => Settings::policy()['late_cut'], 'holidays' => array_values(array_filter(array_keys(Settings::holidays()), fn($d) => $d >= $t['from'] && $d <= $t['to'])),
            'slip' => self::paper($r + ['name' => $t['user']['name'], 'paid_on' => $t['pay_on'], 'profile' => $t['profile']], $t['user_id'])];
        return $out;
    }

    /** 일자별 현황에 연장 신청·승인과 확인할 까닭을 붙임. 볼 때마다 읽고, 확정한 결과와 본인 명세서에는 넣지 않음 */
    private function asked(array $t, array $days): array
    {
        if (!$days) {
            return [];
        }
        $asks = Overtime::asks($t['from'], $t['to'])[PunchController::workerKey($t['user'])] ?? [];
        $now = array_column($this->days($t), null, 'date');
        return array_map(fn($x) => $x + ['asks' => $asks[$x['date']] ?? [], 'survey' => $now[$x['date']]['survey'] ?? null, 'real' => $now[$x['date']]['real'] ?? null, 'why' => $x['check'] ? $now[$x['date']]['why'] ?? '' : ''], $days);
    }

    /** 확정한 뒤 급여 설정·계산 기준·요율·휴무일·출퇴근이 바뀌어 지금 다시 계산하면 금액이 달라질 때 그 금액. 확정한 금액은 그대로 */
    private function redo(array $t, array $r): ?array
    {
        if (!$t['profile']) {
            return null;
        }
        try {
            $now = $this->calc($t);
        } catch (HttpException $e) {
            return null;
        }
        return [$now['gross'], $now['net']] === [$r['gross'], $r['net']] ? null : ['gross' => $now['gross'], 'net' => $now['net']];
    }

    /** 확정한 뒤 출퇴근이 바뀐 날 */
    private function changed(array $t, array $r): array
    {
        $now = Calc::run($this->within($r['profile'], $t), $r['from'], $r['to'], $this->days($t), $r['edits'], Settings::policy(), Settings::rate($t['pay_on'], $r['to']), Settings::holidays());
        $a = $b = [];
        foreach ($r['days'] as $x) {
            $a[$x['date']] = $x;
        }
        foreach ($now['days'] as $x) {
            $b[$x['date']] = $x;
        }
        $out = [];
        foreach (array_keys($a + $b) as $d) {
            if (($a[$d]['in'] ?? null) !== ($b[$d]['in'] ?? null) || ($a[$d]['out'] ?? null) !== ($b[$d]['out'] ?? null) || ($a[$d]['over'] ?? 0) !== ($b[$d]['over'] ?? 0)) {
                $f = fn($x) => $x ? ($x['in'] ?? '기록 없음') . ' ~ ' . ($x['out'] ?? '기록 없음') : '기록 없음';
                $out[] = ['date' => $d, 'before' => $f($a[$d] ?? null), 'after' => $f($b[$d] ?? null)];
            }
        }
        sort($out);
        return $out;
    }

    private function row(array $t): array
    {
        $d = $this->detail($t);
        $r = $d['result'];
        $by = fn(array $list) => array_reduce($list, function ($o, $x) {
            $o[$x['key']] = ($o[$x['key']] ?? 0) + $x['amount'];
            return $o;
        }, []);
        unset($d['result'], $d['slip'], $d['profile'], $d['edits'], $d['late_cut'], $d['off']); // detail 의 off 는 승인된 휴가, 아래 off 는 공제 합계
        $p = $t['slip']['result'] ?? null ? $r['profile'] : $t['profile'];
        return $d + ['belong' => Affiliation::shown($t['user']['company'] ?? null), 'employer' => Affiliation::payer($p['employer']), 'kind' => $p['kind'], 'emp_no' => $p['emp_no'], 'late_hold' => $d['status'] === 'hold' && $t['slip']['pay_on'] < $t['pay_on'],
            'gross' => $r['gross'], 'off' => $r['off'], 'net' => $r['net'], 'taxable' => $r['taxable'], 'pay' => $by($r['pay']), 'deduct' => $by($r['deduct']), 'company' => $r['company'], 'company_total' => $r['company_total'],
            'qty' => $r['qty'], 'work' => $r['work'], 'warn' => $r['warn'], 'open' => $t['to'] >= date('Y-m-d')];
    }

    /** 이 지급일의 기간에 출퇴근이 있는데 급여 설정이 없는 이름 (빠뜨린 직원, 협력사 인원) */
    private function unknown(array $targets, string $payOn): array
    {
        if (!$targets) {
            return [];
        }
        $prof = Profile::all();
        $known = [];
        foreach ($this->users() as $id => $u) {
            if (isset($prof[$id])) {
                $known[PunchController::workerKey($u)] = true;
            }
        }
        $from = min(array_column($targets, 'from'));
        $groups = Groups::byKey();
        $out = [];
        foreach ($this->scans as $key => $days) {
            // 도급사·외국인 임시직으로 고른 날은 빠뜨린 것이 아님
            $days = array_filter($days, fn($d) => $d >= $from && (Groups::at($groups[$key]['rows'] ?? [], $d)['kind'] ?? 'own') === 'own', ARRAY_FILTER_USE_KEY);
            if (!isset($known[$key]) && $days) {
                $last = end($days)[0];
                $out[] = ['name' => $last['worker'], 'company' => $last['company'], 'center' => $last['center'], 'days' => count($days)];
            }
        }
        usort($out, fn($a, $b) => [$a['company'], $a['name']] <=> [$b['company'], $b['name']]);
        return $out;
    }

    /** 앞뒤로 가까운 지급일 (화면에서 고르는 단추) */
    private function nextDays(): array
    {
        $used = [];
        foreach (Profile::all() as $id => $list) {
            if ((Groups::at(Groups::all()[$id] ?? [], date('Y-m-d'))['kind'] ?? 'own') !== 'own') {
                continue;
            }
            if ($rule = Settings::ruleOf($list[0]['data'])) {
                $used[$rule['key'] . '|' . $rule['pay']] = $rule;
            }
        }
        $out = [];
        foreach ($used as $rule) {
            for ($i = -35; $i <= 35; $i++) {
                $d = date('Y-m-d', strtotime("$i day"));
                if ($p = Settings::period($rule, $d)) {
                    $out[$d][] = ['name' => $rule['name'], 'from' => $p[0], 'to' => $p[1]];
                }
            }
        }
        foreach (Profile::all() as $id => $list) {
            $f = isset($this->users()[$id]) && ($list[0]['data']['left_on'] ?? '') >= Leaving::add(date('Y-m-d'), -90) ? $this->final($id, $list) : null;
            if ($f && !$f['done']) {
                $out[$f['pay_on']][] = ['name' => "퇴사 정산 {$this->users()[$id]['name']}", 'from' => $f['from'], 'to' => $f['to']];
            }
        }
        $crew = CrewPay::days();
        $own = $out;
        foreach ($crew as $d => $r) {
            $out[$d][] = $r;
        }
        ksort($out);
        return array_map(fn($d, $l) => ['pay_on' => $d, 'rules' => $l, 'crew_only' => !isset($own[$d])], array_keys($out), $out);
    }
}
