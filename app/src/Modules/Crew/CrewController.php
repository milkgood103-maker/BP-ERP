<?php
declare(strict_types=1);

namespace App\Modules\Crew;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Payroll\CrewPay;
use App\Modules\Payroll\StaffPrivate;
use App\Modules\Profit\ProfitController;
use App\Modules\Transport\OptionController;
use App\Modules\Transport\PartnerController;

/**
 * 설치팀 정산 (12-30 사용자): 거래처 관리에서 협력사 종류가 "직영설치팀"인 곳을 불러와 달마다 정산하고 연도별 누계를 봄.
 * 저장할 때 계산한 값을 함께 적어 두므로, 나중에 식이 바뀌어도 이미 저장한 달은 그대로. 이력(audit_logs)에는 금액을 적지 않음
 */
class CrewController
{
    private const NAME = "COALESCE(NULLIF(p.short_name, ''), p.name)";
    private const TEAM = "(p.is_carrier = 1 AND COALESCE(FIND_IN_SET('crew', p.carrier_roles), 0) > 0)";

    public function month(Request $req): array
    {
        self::guard();
        $ym = ProfitController::ym((string)$req->query('ym', date('Y-m')));
        // 직영설치팀이 아니게 되었거나 거래가 끝난 팀도 그 달에 저장한 것이 있으면 나옴
        $teams = Db::all('SELECT p.id, ' . self::NAME . ' AS name, p.name AS full_name, p.ceo_name, p.biz_no, ' . self::TEAM . " AS is_team, p.status FROM partners p
             WHERE (p.status = 'active' AND " . self::TEAM . ') OR p.id IN (SELECT partner_id FROM crew_settlements WHERE ym = ?) ORDER BY 2, p.id', [$ym]);
        $rows = array_column(Db::all('SELECT s.*, u.name AS paid_name FROM crew_settlements s LEFT JOIN users u ON u.id = s.paid_by WHERE s.ym = ?', [$ym]), null, 'partner_id');
        // 처음 적는 달의 지급 방식은 팀에 정한 것, 없으면 지난 달 것을 따름
        $last = array_column(Db::all('SELECT s.partner_id, s.tax FROM crew_settlements s JOIN (SELECT partner_id, MAX(ym) AS ym FROM crew_settlements WHERE ym < ? GROUP BY partner_id) m ON m.partner_id = s.partner_id AND m.ym = s.ym', [$ym]), 'tax', 'partner_id');
        $month = Db::one('SELECT m.confirmed_at, u.name FROM crew_months m LEFT JOIN users u ON u.id = m.confirmed_by WHERE m.ym = ?', [$ym]);
        $info = Team::all();
        $paid = array_column(Db::all('SELECT partner_id, pay_on, result FROM crew_payrolls WHERE ym = ?', [$ym]), null, 'partner_id');
        return [
            'ym' => $ym, 'banks' => StaffPrivate::BANKS, 'companies' => Team::companies(), 'others' => Team::others(), 'car_tons' => OptionController::names('ton'), 'car_types' => Team::CAR_TYPES, 'can_rrn' => Team::seesRrn(),
            'confirmed_at' => $month['confirmed_at'] ?? null, 'confirmed_by' => $month['name'] ?? null,
            'can_add' => Auth::can('master.edit'), 'by_payroll' => $ym >= CrewPay::since(), // 임시직은 급여 관리에서 확정한 뒤 지급 완료
            'items' => array_map(function ($t) use ($ym, $rows, $last, $info, $month, $paid) {
                $team = Team::of($info, (int)$t['id']);
                $row = $rows[$t['id']] ?? null;
                $due = Calc::due($ym, $team['pay_month'], $team['pay_day']);
                return [
                'id' => (int)$t['id'], 'name' => $t['name'], 'full_name' => $t['full_name'], 'ceo_name' => $t['ceo_name'], 'biz_no' => $t['biz_no'],
                'due' => $due, 'pay_on' => $row['pay_on'] ?? (empty($month['confirmed_at']) ? $due : null), // 확정한 달은 적힌 그대로
                'off' => !$t['is_team'] ? '직영설치팀 아님' : ($t['status'] !== 'active' ? PartnerController::STATUSES[$t['status']] : null),
                'saved' => $row !== null, 'payroll' => $paid[$t['id']]['pay_on'] ?? null, 'payroll_day' => isset($paid[$t['id']]) ? self::payrollDay($paid[$t['id']]) : null, // 급여 관리에서 확정한 임시직과 거기 적은 실제 지급일
                'paid_on' => $row['paid_on'] ?? null, 'paid_at' => $row['paid_at'] ?? null, 'paid_by' => $row['paid_name'] ?? null,
                ] + ['company' => $row['company'] ?? $team['company'], 'team_name' => $row['team_name'] ?? $team['team_name']] + $team + self::row($row ?? ['tax' => $team['pay_type'] ?? $last[$t['id']] ?? 'vat']);
            }, $teams),
        ];
    }

    /** 설치팀 목록: 계약일·지급 방식·지급일·계좌 (147). 거래가 끝난 팀도 나옴 */
    public function teams(Request $req): array
    {
        self::guard();
        $info = Team::all();
        return ['banks' => StaffPrivate::BANKS, 'companies' => Team::companies(), 'others' => Team::others(), 'car_tons' => OptionController::names('ton'), 'car_types' => Team::CAR_TYPES, 'can_rrn' => Team::seesRrn(), 'can_add' => Auth::can('master.edit'), 'items' => array_map(fn($t) => [
            'id' => (int)$t['id'], 'name' => $t['name'], 'full_name' => $t['full_name'], 'ceo_name' => $t['ceo_name'], 'biz_no' => $t['biz_no'], 'phone' => $t['phone'],
            'status' => $t['status'] === 'active' ? null : PartnerController::STATUSES[$t['status']],
        ] + Team::of($info, (int)$t['id']), Db::all('SELECT p.id, ' . self::NAME . ' AS name, p.name AS full_name, p.ceo_name, p.biz_no, p.status,
                (SELECT c.phone FROM partner_contacts c WHERE c.partner_id = p.id ORDER BY c.is_primary DESC, c.sort, c.id LIMIT 1) AS phone
             FROM partners p WHERE ' . self::TEAM . " ORDER BY p.status = 'active' DESC, 2, p.id"))];
    }

    public function saveTeam(Request $req): array
    {
        self::guard();
        $id = $req->id();
        if (!Db::value('SELECT p.id FROM partners p WHERE p.id = ? AND (' . self::TEAM . ' OR p.id IN (SELECT partner_id FROM crew_settlements))', [$id])) {
            throw new HttpException(404, '직영설치팀이 아닙니다.');
        }
        Team::save($id, $req->input());
        return ['ok' => true];
    }

    /** 임시직 팀의 전체 주민등록번호. 본 사람은 이력에 남음 */
    public function rrn(Request $req): array
    {
        self::guard();
        return ['rrn' => Team::revealRrn($req->id())];
    }

    /** 전체 계좌번호 {ids:[]}: [계좌번호 전체 보기]와 이체용 엑셀. 본 사람은 이력에 남음 */
    public function accounts(Request $req): array
    {
        self::guard();
        $ids = $req->get('ids');
        return ['items' => (object)Team::reveal(is_array($ids) ? array_map('intval', $ids) : [])];
    }

    /** DB 줄 → 화면으로 보내는 값 */
    private static function row(array $r): array
    {
        $out = [];
        foreach ([...array_keys(Calc::INPUT), ...Calc::RESULT] as $k) {
            $out[$k] = (int)($r[$k] ?? 0);
        }
        return $out + ['tax' => $r['tax'], 'memo' => $r['memo'] ?? null];
    }

    /** 바뀐 팀만 저장 {ym, rows:[{partner_id, 금액 칸, tax, pay_on, memo}]}. 금액도 메모도 없으면 그 달에서 지움 */
    public function save(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $ym = ProfitController::ym((string)($in['ym'] ?? ''));
        $rows = $in['rows'] ?? null;
        if (!is_array($rows) || !$rows || count($rows) > 500) {
            throw new HttpException(422, '저장할 내용이 없습니다.');
        }
        Db::transaction(function () use ($ym, $rows) {
            if (self::lock($ym)) {
                throw new HttpException(409, '이미 확정한 달입니다. 확정을 풀고 고쳐 주세요.');
            }
            $names = array_column(Db::all('SELECT p.id, ' . self::NAME . ' AS name FROM partners p WHERE ' . self::TEAM . ' OR p.id IN (SELECT partner_id FROM crew_settlements WHERE ym = ?)', [$ym]), 'name', 'id');
            $ids = [];
            foreach ($rows as $r) {
                $id = is_array($r) ? (int)($r['partner_id'] ?? 0) : 0;
                if (!isset($names[$id])) {
                    throw new HttpException(422, '직영설치팀이 아닌 곳이 있습니다. 화면을 새로 열어 주세요.');
                }
                $data = ['tax' => isset(Calc::TAX[$r['tax'] ?? '']) ? $r['tax'] : 'vat', 'memo' => Input::str($r, 'memo', 300), 'pay_on' => Team::date($r, 'pay_on', '지급일')];
                $empty = $data['memo'] === null;
                foreach (Calc::INPUT as $k => $label) {
                    $v = str_replace([',', ' '], '', (string)($r[$k] ?? ''));
                    if ($v !== '' && !preg_match('/^-?\d{1,11}$/', $v)) {
                        throw new HttpException(422, "{$names[$id]}의 $label 금액을 확인해 주세요.");
                    }
                    $data[$k] = (int)$v;
                    $empty = $empty && $data[$k] === 0;
                }
                $ids[] = $id;
                if ($empty) {
                    Db::query('DELETE FROM crew_settlements WHERE ym = ? AND partner_id = ?', [$ym, $id]);
                    continue;
                }
                $data += Calc::run($data) + ['updated_by' => Auth::id()];
                $cols = array_keys($data);
                Db::query('INSERT INTO crew_settlements (ym, partner_id, ' . implode(', ', $cols) . ') VALUES (?, ?' . str_repeat(', ?', count($cols)) . ')
                    ON DUPLICATE KEY UPDATE ' . implode(', ', array_map(fn($c) => "$c = VALUES($c)", $cols)), [$ym, $id, ...array_values($data)]);
            }
            Audit::log('crew', 'settlement', null, 'update', ['ym' => $ym, 'teams' => $ids]);
        });
        return ['ok' => true];
    }

    public function confirm(Request $req): array
    {
        self::guard();
        $ym = ProfitController::ym((string)$req->get('ym'));
        Db::transaction(function () use ($ym) {
            if (self::lock($ym)) {
                throw new HttpException(409, '이미 확정한 달입니다.');
            }
            if (!Db::value('SELECT 1 FROM crew_settlements WHERE ym = ? LIMIT 1', [$ym])) {
                throw new HttpException(422, '저장한 정산이 없습니다.');
            }
            // 지급일을 따로 적지 않은 팀은 지금 조건의 날짜로 굳힘
            $info = Team::all();
            foreach (Db::all('SELECT id, partner_id FROM crew_settlements WHERE ym = ? AND pay_on IS NULL', [$ym]) as $r) {
                $t = Team::of($info, (int)$r['partner_id']);
                Db::update('crew_settlements', ['pay_on' => Calc::due($ym, $t['pay_month'], $t['pay_day'])], (int)$r['id']);
            }
            // 임시직은 지급일에 급여 관리에서 지급하므로 지급일이 있어야 함
            $none = $ym < CrewPay::since() ? [] : array_column(Db::all('SELECT ' . self::NAME . " AS name FROM crew_settlements s JOIN partners p ON p.id = s.partner_id WHERE s.ym = ? AND s.tax = 'income' AND s.pay_on IS NULL ORDER BY 1", [$ym]), 'name');
            if ($none) {
                throw new HttpException(422, '임시직은 지급일이 있어야 급여 관리로 넘어갑니다. 지급일을 넣고 저장해 주세요: ' . implode(', ', $none));
            }
            Db::query('UPDATE crew_settlements s JOIN crew_teams t ON t.partner_id = s.partner_id LEFT JOIN partners cp ON cp.id = t.company_id SET s.company = ' . Team::COMPANY . ', s.team_name = t.team_name WHERE s.ym = ?', [$ym]);
            Db::query('UPDATE crew_months SET confirmed_at = ?, confirmed_by = ? WHERE ym = ?', [date('Y-m-d H:i:s'), Auth::id(), $ym]);
            Audit::log('crew', 'month', null, 'confirm', ['ym' => $ym]);
        });
        return ['ok' => true];
    }

    public function release(Request $req): array
    {
        self::guard();
        $ym = ProfitController::ym((string)$req->get('ym'));
        Db::transaction(function () use ($ym) {
            if (!self::lock($ym)) {
                throw new HttpException(409, '확정하지 않은 달입니다.');
            }
            $done = array_column(Db::all('SELECT ' . self::NAME . ' AS name FROM crew_settlements s JOIN partners p ON p.id = s.partner_id WHERE s.ym = ? AND s.paid_on IS NOT NULL ORDER BY 1', [$ym]), 'name');
            if ($done) {
                throw new HttpException(409, '지급 완료한 팀이 있어 풀 수 없습니다. 지급 완료를 먼저 취소해 주세요: ' . implode(', ', $done));
            }
            $paid = array_column(Db::all('SELECT ' . self::NAME . ' AS name FROM crew_payrolls c JOIN partners p ON p.id = c.partner_id WHERE c.ym = ? ORDER BY 1', [$ym]), 'name');
            if ($paid) {
                throw new HttpException(409, '급여 관리에서 이미 확정한 임시직 팀이 있어 풀 수 없습니다. 급여 관리에서 먼저 확정을 풀어 주세요: ' . implode(', ', $paid));
            }
            Db::query('UPDATE crew_settlements SET company = NULL, team_name = NULL WHERE ym = ?', [$ym]);
            Db::query('UPDATE crew_months SET confirmed_at = NULL, confirmed_by = NULL WHERE ym = ?', [$ym]);
            Audit::log('crew', 'month', null, 'release', ['ym' => $ym]);
        });
        return ['ok' => true];
    }

    /** 지급 완료 {ym, items:[{id, pay, paid_on}]}. 이체는 하지 않고 표시만. 화면에서 본 금액과 다르면 멈춤 */
    public function paid(Request $req): array
    {
        self::guard();
        $ym = ProfitController::ym((string)$req->get('ym'));
        $items = [];
        foreach (is_array($req->get('items')) ? $req->get('items') : [] as $x) {
            if (is_array($x) && (int)($x['id'] ?? 0) > 0) {
                $items[(int)$x['id']] = ['pay' => (int)($x['pay'] ?? 0), 'on' => Team::date($x, 'paid_on', '실제 지급한 날')];
            }
        }
        if (!$items || count($items) > 500) {
            throw new HttpException(422, '지급 완료할 팀을 골라 주세요.');
        }
        Db::transaction(function () use ($ym, $items) {
            if (!self::lock($ym)) {
                throw new HttpException(409, '확정한 달만 지급 완료로 처리할 수 있습니다.');
            }
            $rows = array_column(Db::all('SELECT s.*, ' . self::NAME . ' AS name FROM crew_settlements s JOIN partners p ON p.id = s.partner_id WHERE s.ym = ?', [$ym]), null, 'partner_id');
            $payroll = array_column(Db::all('SELECT partner_id, pay_on, result FROM crew_payrolls WHERE ym = ?', [$ym]), null, 'partner_id');
            foreach ($items as $id => $x) {
                $r = $rows[$id] ?? null;
                if (!$r || (int)$r['pay'] !== $x['pay']) {
                    throw new HttpException(409, ($r['name'] ?? '고른 팀') . '의 금액이 화면을 연 뒤 바뀌었습니다. 새로고침하고 다시 확인해 주세요.');
                }
                // 임시직은 급여 관리에 적은 실제 지급일을 그대로 써서 두 곳의 날짜가 달라지지 않게 함
                $on = isset($payroll[$id]) ? self::payrollDay($payroll[$id]) : $x['on'];
                $why = $r['paid_on'] !== null ? '이미 지급 완료했습니다.' : ((int)$r['pay'] <= 0 ? '지급할 금액이 없습니다.'
                    : ($r['tax'] === 'income' && !isset($payroll[$id]) && $ym >= CrewPay::since() ? '급여 관리에서 먼저 확정해 주세요.'
                    : ($on === null ? '실제 지급한 날을 넣어 주세요.' : ($on > date('Y-m-d') ? "실제 지급한 날($on)이 아직 오지 않았습니다." : null))));
                if ($why) {
                    throw new HttpException($r['paid_on'] !== null ? 409 : 422, "{$r['name']}: $why");
                }
                Db::query('UPDATE crew_settlements SET paid_on = ?, paid_at = ?, paid_by = ? WHERE id = ?', [$on, date('Y-m-d H:i:s'), Auth::id(), $r['id']]);
                $items[$id] = $on;
            }
            Audit::log('crew', 'settlement', null, 'paid', ['ym' => $ym, 'teams' => $items]);
        });
        return ['ok' => true, 'count' => count($items)];
    }

    /** 지급 완료 취소 {ym, id} */
    public function unpaid(Request $req): array
    {
        self::guard();
        $ym = ProfitController::ym((string)$req->get('ym'));
        $id = (int)$req->get('id', 0);
        Db::transaction(function () use ($ym, $id) {
            self::lock($ym);
            $on = Db::value('SELECT paid_on FROM crew_settlements WHERE ym = ? AND partner_id = ?', [$ym, $id]);
            if (!$on) {
                throw new HttpException(409, '지급 완료한 팀이 아닙니다. 새로고침해 주세요.');
            }
            Db::query('UPDATE crew_settlements SET paid_on = NULL, paid_at = NULL, paid_by = NULL WHERE ym = ? AND partner_id = ?', [$ym, $id]);
            Audit::log('crew', 'settlement', null, 'unpaid', ['ym' => $ym, 'teams' => [$id => $on]]);
        });
        return ['ok' => true];
    }

    /** 급여 관리에서 확정할 때 적은 실제 지급일 */
    private static function payrollDay(array $c): string
    {
        return json_decode((string)$c['result'], true)['paid_on'] ?? $c['pay_on'];
    }

    /** 연도별 누계: 그 해 저장한 줄 전부(화면에서 팀별·월별·항목별로 모음)와 해마다의 합계 */
    public function year(Request $req): array
    {
        self::guard();
        $year = (string)$req->query('year', date('Y'));
        ProfitController::ym("$year-01");
        $sums = implode(', ', array_map(fn($k) => "SUM($k) AS $k", [...array_keys(Calc::INPUT), ...Calc::RESULT]));
        return [
            'year' => (int)$year,
            'items' => array_map(fn($r) => ['id' => (int)$r['partner_id'], 'name' => $r['name'], 'company' => $r['co'], 'team_name' => $r['tn'], 'month' => (int)substr($r['ym'], 5)] + self::row($r),
                Db::all('SELECT s.*, ' . self::NAME . ' AS name, COALESCE(s.company, ' . Team::COMPANY . ') AS co, COALESCE(s.team_name, t.team_name) AS tn FROM crew_settlements s JOIN partners p ON p.id = s.partner_id LEFT JOIN crew_teams t ON t.partner_id = s.partner_id LEFT JOIN partners cp ON cp.id = t.company_id WHERE s.ym BETWEEN ? AND ? ORDER BY name, s.partner_id, s.ym', ["$year-01", "$year-12"])),
            'confirmed' => array_map(fn($r) => (int)substr($r['ym'], 5), Db::all('SELECT ym FROM crew_months WHERE confirmed_at IS NOT NULL AND ym BETWEEN ? AND ? ORDER BY ym', ["$year-01", "$year-12"])),
            'years' => array_map(fn($r) => ['year' => (int)$r['y'], 'teams' => (int)$r['teams'], 'months' => (int)$r['months']] + self::row($r + ['tax' => 'none']),
                Db::all("SELECT LEFT(ym, 4) AS y, COUNT(DISTINCT partner_id) AS teams, COUNT(DISTINCT ym) AS months, $sums FROM crew_settlements GROUP BY LEFT(ym, 4) ORDER BY y DESC")),
        ];
    }

    /** 붙여넣은 표에 있는데 거래처에 없는 팀을 직영설치팀으로 새로 등록 {names:["02.이름"]}. 이미 있는 거래처는 바꾸지 않고 알리기만 함 */
    public function addTeams(Request $req): array
    {
        self::guard();
        if (!Auth::can('master.edit')) {
            throw new HttpException(403, '거래처를 등록할 권한이 없습니다.');
        }
        $names = $req->input()['names'] ?? null;
        if (!is_array($names) || !$names || count($names) > 100) {
            throw new HttpException(422, '등록할 팀이 없습니다.');
        }
        $have = [];
        foreach (Db::all('SELECT name, short_name FROM partners') as $p) {
            foreach ([$p['name'], $p['short_name']] as $x) {
                $have[Calc::bare((string)$x)] = $p['short_name'] ?: $p['name'];
            }
        }
        $added = 0;
        $skipped = [];
        foreach ($names as $n) {
            $n = Input::str(['n' => is_string($n) ? $n : ''], 'n', 50);
            $bare = $n === null ? '' : Calc::bare($n);
            if ($bare === '') {
                continue;
            }
            if (isset($have[$bare])) {
                $skipped[] = ['name' => $n, 'partner' => $have[$bare]];
                continue;
            }
            // 약칭은 표의 이름 그대로("02.이름"), 상호명은 번호를 뺀 이름. 사업자번호 등은 거래처 관리에서 채움
            PartnerController::save(['name' => trim(preg_replace('/^\s*\d+\s*[.)_-]\s*/u', '', $n)), 'short_name' => $n, 'is_carrier' => 1, 'carrier_roles' => ['crew']]);
            $have[$bare] = $n;
            $added++;
        }
        return ['added' => $added, 'skipped' => $skipped];
    }

    /**
     * 설치팀을 창 하나에서 등록 (12-30 사용자): 거래처(직영설치팀)와 팀 정보를 함께 저장.
     * 이름이나 사업자번호가 같은 거래처가 있으면 만들지 않고 {matches, can_new}를 돌려줌 → 화면에서 고른 것을 partner_id(그 거래처를 씀) 또는 add_new(사업자번호만 같을 때 따로 등록)로 다시 보냄
     */
    public function newTeam(Request $req): array
    {
        self::guard();
        if (!Auth::can('master.edit')) {
            throw new HttpException(403, '거래처를 등록할 권한이 없습니다.');
        }
        $in = $req->input();
        $name = Input::str($in, 'name', 50);
        $bare = $name === null ? '' : Calc::bare($name);
        if ($bare === '') {
            throw HttpException::validation(['name' => '설치팀 이름을 적어 주세요.']);
        }
        $biz = PartnerController::bizNo(Input::str($in, 'biz_no', 20));
        if ($biz !== null && strlen(preg_replace('/\D/', '', $biz)) !== 10) {
            throw HttpException::validation(['biz_no' => '사업자번호는 숫자 10자리입니다. 없으면 비워 두세요.']);
        }
        $found = [];
        foreach (Db::all('SELECT p.*, ' . self::TEAM . ' AS is_team FROM partners p ORDER BY p.id') as $p) {
            $byName = Calc::bare($p['name']) === $bare || ($p['short_name'] ?? '') !== '' && Calc::bare($p['short_name']) === $bare;
            if ($byName || ($biz !== null && $p['biz_no'] !== null && PartnerController::bizNo($p['biz_no']) === $biz)) {
                if ($byName && $p['is_team']) {
                    throw HttpException::validation(['name' => '"' . ($p['short_name'] ?: $p['name']) . '" 이름으로 이미 등록된 설치팀입니다' . ($p['status'] === 'active' ? '. 설치팀 정보에서 고치거나, 다른 팀이면 이름을 다르게 적어 주세요.' : "(거래상태 '" . PartnerController::STATUSES[$p['status']] . "'). 거래처 관리에서 거래중으로 바꿔 주세요.")]);
                }
                $found[(int)$p['id']] = $p + ['by_name' => $byName];
            }
        }
        $use = Input::int($in, 'partner_id');
        $canNew = !array_filter($found, fn($p) => $p['by_name']);
        if ($found && !($use !== null && isset($found[$use])) && !($canNew && Input::bool($in, 'add_new'))) {
            return ['can_new' => $canNew, 'matches' => array_values(array_map(fn($p) => ['id' => (int)$p['id'], 'name' => $p['short_name'] ?: $p['name'], 'full_name' => $p['name'], 'biz_no' => $p['biz_no'], 'by_name' => $p['by_name'],
                'why_not' => $p['is_team'] ? '이미 등록된 설치팀' : ($p['status'] === 'active' ? null : "거래상태가 '" . PartnerController::STATUSES[$p['status']] . "'")], $found))];
        }
        $old = $use === null ? null : ($found[$use] ?? null);
        if ($old && ($old['is_team'] || $old['status'] !== 'active')) {
            throw HttpException::validation(['name' => '이 거래처는 설치팀으로 새로 등록할 수 없습니다. 거래처 관리에서 상태를 확인해 주세요.']);
        }
        $contact = ['name' => Input::str($in, 'rep_name', 50), 'phone' => Input::str($in, 'phone', 30)];
        return ['id' => Db::transaction(function () use ($in, $name, $biz, $old, $contact) {
            if ($old) {
                $id = (int)$old['id'];
                $in = self::keepOld($id, $in);
                self::makeTeam($old, $biz, $contact);
            } else {
                try { // 약칭은 적은 이름 그대로("02.이름"), 상호명은 번호를 뺀 이름
                    $id = PartnerController::save(['name' => trim(preg_replace('/^\s*\d+\s*[.)_-]\s*/u', '', $name)), 'short_name' => $name, 'biz_no' => $biz, 'is_carrier' => 1, 'carrier_roles' => ['crew'], 'contacts' => $contact['phone'] === null ? [] : [$contact]]);
                } catch (HttpException $e) {
                    throw isset($e->fields['short_name']) ? HttpException::validation(['name' => $e->fields['short_name']]) : $e;
                }
            }
            if (($in['company_id'] ?? null) === 'self') {
                $in['company_id'] = $id;
            }
            Team::save($id, $in);
            return $id;
        })];
    }

    /** 이미 있는 거래처를 직영설치팀으로도 씀. 다른 내용은 그대로 두고 비어 있는 사업자번호·담당자만 채움 */
    private static function makeTeam(array $p, ?string $biz, array $contact): void
    {
        $id = (int)$p['id'];
        // 종류를 정하지 않은 협력사는 "직영설치팀" 하나만 되면 배차·계약의 협력사 목록에서 빠지므로 "설치"도 함께
        $roles = PartnerController::roles(($p['carrier_roles'] ?: ($p['is_carrier'] ? 'install' : '')) . ',crew');
        $set = ['is_carrier' => 1, 'carrier_roles' => implode(',', $roles)] + (($p['biz_no'] ?? '') === '' && $biz !== null ? ['biz_no' => $biz] : []);
        Db::update('partners', $set + ['updated_at' => date('Y-m-d H:i:s')], $id);
        if ($contact['phone'] !== null && !Db::value('SELECT id FROM partner_contacts WHERE partner_id = ? LIMIT 1', [$id])) {
            Db::insert('partner_contacts', $contact + ['partner_id' => $id, 'is_primary' => 1, 'sort' => 0]);
        }
        PartnerController::syncLinks($id);
        Audit::log('transport', 'partner', $id, 'update', Audit::diff($p, $set) + ['via' => '설치팀 등록']);
    }

    /** 전에 설치팀이었던 거래처면 이번에 비워 둔 칸은 전에 적은 것을 살림 */
    private static function keepOld(int $id, array $in): array
    {
        $old = Team::of(Team::all(), $id);
        foreach (['company_id', 'team_name', 'rep_name', 'birth_on', 'contract_on', 'pay_type', 'pay_day'] as $k) {
            if (($in[$k] ?? '') === '' && $old[$k] !== null) {
                $in[$k] = $old[$k];
            }
        }
        if (Team::cars($in['cars'] ?? []) === null) {
            $in['cars'] = $old['cars'];
        }
        return $in;
    }

    /** 그 달을 잠그고 확정했는지 돌려줌 (트랜잭션 안에서) */
    private static function lock(string $ym): bool
    {
        Db::query('INSERT IGNORE INTO crew_months (ym) VALUES (?)', [$ym]);
        return Db::value('SELECT confirmed_at FROM crew_months WHERE ym = ? FOR UPDATE', [$ym]) !== null;
    }

    private static function guard(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        try { // 업로드 뒤 setup.php(146~152) 전
            Db::value('SELECT birth_on FROM crew_teams LIMIT 1');
            Db::value('SELECT paid_on FROM crew_settlements LIMIT 1');
        } catch (\PDOException $e) {
            throw in_array($e->getCode(), ['42S02', '42S22'], true) ? new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.') : $e;
        }
    }
}
