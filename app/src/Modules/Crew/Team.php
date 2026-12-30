<?php
declare(strict_types=1);

namespace App\Modules\Crew;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Modules\Transport\PartnerController;
use App\Modules\Payroll\StaffPrivate;

/** 설치팀의 계약일·지급 방식·지급일·지급 계좌 (147). 계좌는 급여 계좌와 같은 키로 암호문만 저장하고 화면에는 뒤 4자리만. 전체를 볼 때는 이력을 남김 */
class Team
{
    /** 차종에서 고르는 이름. 여기 없는 것은 직접 적음 */
    public const CAR_TYPES = ['카고', '탑차', '윙바디'];
    private const EMPTY = ['company' => null, 'company_id' => null, 'company_old' => null, 'team_name' => null, 'cars' => [], 'rep_name' => null, 'birth_on' => null, 'contract_on' => null, 'contract_end' => null, 'pay_type' => null, 'pay_month' => 1, 'pay_day' => null, 'bank' => null, 'account' => null, 'holder' => null, 'rrn' => null];

    /** 설치팀 현황 권한이 없으면 가리는 칸 */
    public const HIDDEN = ['cars' => [], 'rep_name' => null, 'birth_on' => null, 'contract_on' => null, 'contract_end' => null, 'bank' => null, 'account' => null, 'holder' => null, 'rrn' => null];

    /** @return array<int, array> 팀 id => 계약일·은행·계좌(뒤 4자리)·예금주. 풀지 못한 값은 목록을 막지 않고 표시만 */
    public static function all(): array
    {
        $out = [];
        foreach (self::rows() as $id => $r) {
            try {
                $a = self::plain($r, $id);
                $out[$id] = self::terms($r) + ['rrn' => self::rrn($r, $id), 'account' => $a['account'] === null ? null : StaffPrivate::tail($a['account'])] + $a;
            } catch (HttpException $e) {
                $out[$id] = self::terms($r) + ['rrn' => $r['rrn'] === null || !self::seesRrn() ? null : '풀지 못함', 'account' => '풀지 못함'] + self::EMPTY;
            }
        }
        return $out;
    }

    private static function terms(array $r): array
    {
        return ['company' => $r['company_name'], 'company_id' => $r['company_id'] === null ? null : (int)$r['company_id'], 'company_old' => $r['company_id'] === null ? $r['company'] : null, 'team_name' => $r['team_name'], 'cars' => array_map([self::class, 'splitCar'], json_decode((string)$r['cars'], true) ?: []), 'rep_name' => $r['rep_name'], 'birth_on' => $r['birth_on'], 'contract_on' => $r['contract_on'], 'contract_end' => $r['contract_end'], 'pay_type' => $r['tax'], 'pay_month' => (int)$r['pay_month'], 'pay_day' => $r['pay_day'] === null ? null : (int)$r['pay_day']];
    }

    public static function of(array $all, int $id): array
    {
        return array_merge(self::EMPTY, $all[$id] ?? []);
    }

    /** 계약 종료일이 지났는지. 종료일 당일까지는 일하는 팀 */
    public static function ended(array $team): bool
    {
        return $team['contract_end'] !== null && $team['contract_end'] < date('Y-m-d');
    }

    /** 계약이 끝난 팀은 맨 아래로, 나머지 순서는 그대로 (12-30 사용자) @param array[] $rows id 가 있는 줄 */
    public static function endedLast(array $rows, array $all): array
    {
        usort($rows, fn($a, $b) => self::ended(self::of($all, (int)$a['id'])) <=> self::ended(self::of($all, (int)$b['id'])));
        return $rows;
    }

    /** 전체 계좌번호. 이력을 먼저 남김 (번호는 남기지 않음) @param int[] $ids */
    public static function reveal(array $ids): array
    {
        $rows = array_filter(array_intersect_key(self::rows(), array_flip($ids)), fn($r) => $r['account'] !== null);
        if ($rows) {
            Audit::log('crew', 'account', null, 'view', ['teams' => array_keys($rows)]);
        }
        $out = [];
        foreach ($rows as $id => $r) {
            $out[$id] = self::plain($r, $id);
        }
        return $out;
    }

    /** 급여이체 파일에 넣을 계좌. 없으면 null. 부르는 쪽에서 이력을 남김 @return array{bank:string,account:string,holder:string}|null */
    public static function forTransfer(int $id): ?array
    {
        $r = Db::one('SELECT * FROM crew_teams WHERE partner_id = ?', [$id]);
        $v = $r ? array_map('strval', self::plain($r, $id)) : null;
        return !$v || $v['bank'] === '' || $v['account'] === '' ? null : $v;
    }

    /** 'YYYY-MM-DD' 또는 null */
    public static function date(array $in, string $key, string $label, string $min = '1990'): ?string
    {
        $on = Input::str($in, $key, 10);
        if ($on !== null && (!preg_match('/^(\d{4})-(\d\d)-(\d\d)$/', $on, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1]) || $m[1] < $min || $m[1] > '2100')) {
            throw HttpException::validation([$key => "{$label}을 확인해 주세요."]);
        }
        return $on;
    }

    /** 소속사 이름: 이어진 협력사의 지금 이름(약칭 먼저), 아직 잇지 못했으면 전에 적은 이름. t = crew_teams, cp = 소속사 partners */
    public const COMPANY = "COALESCE(NULLIF(cp.short_name, ''), cp.name, t.company)";

    /** 소속사로 고를 협력사 (12-30 사용자). 자기 회사 이름으로 일하는 팀이 있어 직영설치팀과 팀 자신도 넣음. 이미 고른 곳은 거래가 끝났어도 넣음 @return array [{id, name, full_name, crew}] */
    public static function companies(): array
    {
        return array_map(fn($p) => ['id' => (int)$p['id'], 'name' => $p['short_name'] ?: $p['name'], 'full_name' => $p['name'], 'crew' => in_array('crew', explode(',', (string)$p['carrier_roles']), true)],
            Db::all('SELECT id, name, short_name, carrier_roles FROM partners WHERE ' . self::PICK . " ORDER BY COALESCE(NULLIF(short_name, ''), name), id"));
    }

    private const PICK = "((is_carrier = 1 AND status = 'active') OR id IN (SELECT company_id FROM crew_teams WHERE company_id IS NOT NULL))";

    /** 거래처에는 있지만 소속사로 고를 수 없는 곳과 그 까닭. 찾는 이름이 왜 안 나오는지 알려 주는 데만 씀 @return array [{name, full_name, why}] */
    public static function others(): array
    {
        return array_map(fn($p) => ['name' => $p['short_name'] ?: $p['name'], 'full_name' => $p['name'],
            'why' => implode(', ', array_filter([$p['is_carrier'] ? null : "구분에 '협력사'가 체크되지 않았습니다", $p['status'] === 'active' ? null : "거래상태가 '" . (PartnerController::STATUSES[$p['status']] ?? $p['status']) . "'입니다"]))],
            Db::all('SELECT name, short_name, is_carrier, status FROM partners WHERE NOT ' . self::PICK . ' ORDER BY id'));
    }

    /** {company_id, company_clear, team_name, contract_on, pay_type, pay_month, pay_day, bank, account, holder, account_delete}. 계좌번호 칸이 비면 저장한 번호 그대로 */
    public static function save(int $id, array $in): void
    {
        $day = Input::int($in, 'pay_day');
        $plain = ['team_name' => Input::str($in, 'team_name', 100), 'contract_on' => self::date($in, 'contract_on', '계약일'), 'tax' => isset(Calc::TAX[$in['pay_type'] ?? '']) ? $in['pay_type'] : null, 'pay_month' => max(0, min(3, Input::int($in, 'pay_month') ?? 1)), 'pay_day' => $day];
        if ($day !== null && ($day < 1 || $day > 31)) {
            throw HttpException::validation(['pay_day' => '지급일을 확인해 주세요.']);
        }
        $v = StaffPrivate::clean(array_intersect_key($in, array_flip(['bank', 'account', 'holder', 'account_delete', 'rrn', 'rrn_delete'])));
        $r = Db::one('SELECT * FROM crew_teams WHERE partner_id = ?', [$id]) ?? ['company' => null, 'company_id' => null, 'team_name' => null, 'cars' => null, 'rep_name' => null, 'birth_on' => null, 'contract_on' => null, 'contract_end' => null, 'tax' => null, 'pay_month' => 1, 'pay_day' => null, 'bank' => null, 'account' => null, 'holder' => null, 'rrn' => null];
        // 계좌를 바꾸면 돈이 나가는 곳이 바뀌므로 팀 정보 수정과 따로 켬
        if (array_intersect_key($v, array_flip(['bank', 'account', 'holder'])) && !Auth::can('crew.account')) {
            throw new HttpException(403, '지급 계좌를 다룰 권한이 없습니다.');
        }
        if (array_key_exists('rrn', $v)) {
            if (!self::seesRrn()) {
                throw new HttpException(403, '주민등록번호를 다룰 권한이 없습니다.');
            }
            // 원천세 신고에만 쓰는 번호라 임시직만 새로 받음. 사업자로 바꾼 팀은 지우기만 됨
            if ($v['rrn'] !== null && $plain['tax'] !== 'income') {
                throw HttpException::validation(['rrn' => '주민등록번호는 지급 방식이 임시직(3.3%)인 팀만 넣습니다.']);
            }
        }
        if (array_key_exists('company_id', $in)) {
            $company = Input::int($in, 'company_id');
            if ($company !== null && !in_array($company, array_column(self::companies(), 'id'), true)) {
                throw HttpException::validation(['company_id' => '등록된 협력사에서 골라 주세요.']);
            }
            // 전에 직접 적은 이름은 협력사를 고르거나 지우기를 고를 때까지 남김
            $plain += ['company_id' => $company, 'company' => $company !== null || Input::bool($in, 'company_clear') ? null : $r['company']];
        }
        if (array_key_exists('rep_name', $in)) {
            $birth = self::date($in, 'birth_on', '생년월일', '1900');
            if ($birth !== null && $birth > date('Y-m-d')) {
                throw HttpException::validation(['birth_on' => '생년월일을 확인해 주세요.']);
            }
            $plain += ['rep_name' => Input::str($in, 'rep_name', 50), 'birth_on' => $birth];
        }
        if (array_key_exists('contract_end', $in)) {
            $plain['contract_end'] = self::date($in, 'contract_end', '계약 종료일');
            if ($plain['contract_end'] !== null && $plain['contract_on'] !== null && $plain['contract_end'] < $plain['contract_on']) {
                throw HttpException::validation(['contract_end' => '계약 종료일이 계약일보다 빠릅니다.']);
            }
        }
        if (array_key_exists('cars', $in)) {
            $plain['cars'] = self::cars($in['cars']);
        }
        if (array_key_exists('bank', $v) && !array_key_exists('account', $v)) {
            if ($r['account'] !== null && $v['bank'] === null) {
                throw HttpException::validation(['bank' => '은행을 골라 주세요. 계좌를 지우려면 [저장된 계좌 지우기]를 고르세요.']);
            }
            if ($r['account'] === null && ($v['bank'] !== null || $v['holder'] !== null)) {
                throw HttpException::validation(['account' => '계좌번호를 적어 주세요.']);
            }
        }
        $set = [];
        foreach ($v as $k => $x) {
            if ($x === null ? $r[$k] !== null : ($r[$k] === null || StaffPrivate::open($r[$k], "crew-$k:$id") !== $x)) {
                $set[$k] = $x === null ? null : StaffPrivate::seal($x, "crew-$k:$id");
            }
        }
        foreach ($plain as $k => $x) {
            if ((string)$x !== (string)$r[$k]) {
                $set[$k] = $x;
            }
        }
        if (!$set) {
            return;
        }
        Db::transaction(function () use ($id, $set) {
            Db::query('INSERT IGNORE INTO crew_teams (partner_id) VALUES (?)', [$id]);
            Db::query('UPDATE crew_teams SET ' . implode(', ', array_map(fn($k) => "$k = ?", array_keys($set))) . ', updated_by = ? WHERE partner_id = ?', [...array_values($set), Auth::id(), $id]);
            Audit::log('crew', 'team', $id, 'update', ['changed' => array_keys($set)]);
        });
    }

    /** 톤수 칸이 생기기 전(v367)에는 차종에 톤수를 함께 적음. "1톤 탑차" → 톤수 1톤, 차종 탑차 */
    public static function splitCar(array $c): array
    {
        $ton = (string)($c['ton'] ?? '');
        $type = trim((string)($c['type'] ?? ''));
        if (!isset($c['ton']) && preg_match('/^(\d+(?:\.\d+)?)\s*(?:톤|t(?![a-z]))\s*(.*)$/iu', $type, $m)) {
            [$ton, $type] = [$m[1] . '톤', $m[2]];
        }
        return ['ton' => $ton, 'type' => $type, 'no' => (string)($c['no'] ?? '')];
    }

    /** 톤수·차종·차량번호 [{ton, type, no}] → 저장할 글자. 번호는 배차의 차량번호처럼 띄어쓰기 없이(경기81바6610). 모두 빈 줄은 뺌 */
    public static function cars(mixed $in): ?string
    {
        $out = [];
        foreach (is_array($in) ? $in : [] as $x) {
            if (!is_array($x)) {
                continue;
            }
            $car = ['type' => (string)Input::str($x, 'type', 30), 'no' => preg_replace('/\s+/u', '', (string)Input::str($x, 'no', 30))];
            $car = self::splitCar($car + (array_key_exists('ton', $x) ? ['ton' => (string)Input::str($x, 'ton', 30)] : []));
            if (implode('', $car) !== '') {
                $out[] = $car;
            }
        }
        if (count($out) > 5) {
            throw HttpException::validation(['cars' => '차량은 5대까지 넣을 수 있습니다.']);
        }
        return $out ? json_encode($out, JSON_UNESCAPED_UNICODE) : null;
    }

    /** 주민등록번호는 직원 번호와 같은 권한(급여 관리)이 있어야 보고 넣음 */
    public static function seesRrn(): bool
    {
        return Auth::can('payroll.manage');
    }

    private static function rrn(array $r, int $id): ?string
    {
        $v = $r['rrn'] === null || !self::seesRrn() ? null : StaffPrivate::open($r['rrn'], "crew-rrn:$id");
        return $v === null ? null : StaffPrivate::hide($v);
    }

    /** 전체 주민등록번호. 이력을 먼저 남기고 보여 줌 */
    public static function revealRrn(int $id): string
    {
        if (!self::seesRrn()) {
            throw new HttpException(403, '주민등록번호를 다룰 권한이 없습니다.');
        }
        $v = StaffPrivate::open(Db::value('SELECT rrn FROM crew_teams WHERE partner_id = ?', [$id]) ?: null, "crew-rrn:$id") ?? throw new HttpException(404, '저장한 주민등록번호가 없습니다.');
        Audit::log('crew', 'team', $id, 'view', ['item' => 'rrn']);
        return substr($v, 0, 6) . '-' . substr($v, 6);
    }

    private static function plain(array $r, int $id): array
    {
        $out = [];
        foreach (['bank', 'account', 'holder'] as $k) {
            $out[$k] = StaffPrivate::open($r[$k], "crew-$k:$id");
        }
        return $out;
    }

    private static function rows(): array
    {
        return array_column(Db::all('SELECT t.*, ' . self::COMPANY . ' AS company_name FROM crew_teams t LEFT JOIN partners cp ON cp.id = t.company_id'), null, 'partner_id');
    }
}
