<?php
declare(strict_types=1);

namespace App\Modules\Crew;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Modules\Core\Affiliation;
use App\Modules\Core\SignupController;
use App\Modules\Payroll\StaffPrivate;

/** 설치팀의 계약일·지급 방식·지급일·지급 계좌 (147). 계좌는 급여 계좌와 같은 키로 암호문만 저장하고 화면에는 뒤 4자리만. 전체를 볼 때는 이력을 남김 */
class Team
{
    private const EMPTY = ['company' => null, 'team_name' => null, 'contract_on' => null, 'pay_type' => null, 'pay_month' => 1, 'pay_day' => null, 'bank' => null, 'account' => null, 'holder' => null];

    /** @return array<int, array> 팀 id => 계약일·은행·계좌(뒤 4자리)·예금주. 풀지 못한 값은 목록을 막지 않고 표시만 */
    public static function all(): array
    {
        $out = [];
        foreach (self::rows() as $id => $r) {
            try {
                $a = self::plain($r, $id);
                $out[$id] = self::terms($r) + ['account' => $a['account'] === null ? null : StaffPrivate::tail($a['account'])] + $a;
            } catch (HttpException $e) {
                $out[$id] = self::terms($r) + ['account' => '풀지 못함'] + self::EMPTY;
            }
        }
        return $out;
    }

    private static function terms(array $r): array
    {
        return ['company' => $r['company'], 'team_name' => $r['team_name'], 'contract_on' => $r['contract_on'], 'pay_type' => $r['tax'], 'pay_month' => (int)$r['pay_month'], 'pay_day' => $r['pay_day'] === null ? null : (int)$r['pay_day']];
    }

    public static function of(array $all, int $id): array
    {
        return array_merge(self::EMPTY, $all[$id] ?? []);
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
    public static function date(array $in, string $key, string $label): ?string
    {
        $on = Input::str($in, $key, 10);
        if ($on !== null && (!preg_match('/^(\d{4})-(\d\d)-(\d\d)$/', $on, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1]) || $m[1] < '1990' || $m[1] > '2100')) {
            throw HttpException::validation([$key => "{$label}을 확인해 주세요."]);
        }
        return $on;
    }

    /** 소속사로 고를 이름: 이미 적은 것, 직원 소속 목록, 급여 지급처(급여 관리 권한이 있을 때만). 띄어쓰기·대소문자만 다르면 하나로 @return string[] */
    public static function companies(): array
    {
        $out = [];
        foreach ([...array_column(Db::all('SELECT DISTINCT company FROM crew_teams WHERE company IS NOT NULL ORDER BY company'), 'company'), ...SignupController::companyNames(), ...(Auth::can('payroll.manage') ? Affiliation::payers() : [])] as $n) {
            $out[Affiliation::key($n)] ??= $n;
        }
        return array_values($out);
    }

    /** {company, team_name, contract_on, pay_type, pay_month, pay_day, bank, account, holder, account_delete}. 계좌번호 칸이 비면 저장한 번호 그대로 */
    public static function save(int $id, array $in): void
    {
        $day = Input::int($in, 'pay_day');
        $company = Input::str($in, 'company', 100);
        foreach ($company === null ? [] : self::companies() as $n) { // 이미 있는 회사면 그 표기로
            $company = Affiliation::key($n) === Affiliation::key($company) ? $n : $company;
        }
        $plain = ['company' => $company, 'team_name' => Input::str($in, 'team_name', 100), 'contract_on' => self::date($in, 'contract_on', '계약일'), 'tax' => isset(Calc::TAX[$in['pay_type'] ?? '']) ? $in['pay_type'] : null, 'pay_month' => max(0, min(3, Input::int($in, 'pay_month') ?? 1)), 'pay_day' => $day];
        if ($day !== null && ($day < 1 || $day > 31)) {
            throw HttpException::validation(['pay_day' => '지급일을 확인해 주세요.']);
        }
        $v = StaffPrivate::clean(array_intersect_key($in, array_flip(['bank', 'account', 'holder', 'account_delete'])));
        $r = Db::one('SELECT * FROM crew_teams WHERE partner_id = ?', [$id]) ?? ['company' => null, 'team_name' => null, 'contract_on' => null, 'tax' => null, 'pay_month' => 1, 'pay_day' => null, 'bank' => null, 'account' => null, 'holder' => null];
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
        return array_column(Db::all('SELECT * FROM crew_teams'), null, 'partner_id');
    }
}
