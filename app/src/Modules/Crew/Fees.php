<?php
declare(strict_types=1);

namespace App\Modules\Crew;

use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Settlement\Calc as Settle;
use App\Modules\Settlement\SettlementController;

/**
 * 설치팀 하불 수수료 (12-31 사용자): 지급단가 = 설치금액 − 설치금액 × 수수료율.
 * 설치단가는 계약 설치비 표의 설치팀 단가(품목 × 권역), 수수료율은 고객사 계약마다 권역별(contract_sections.crew_rates).
 * 월 정산에는 고객사·권역으로 나눈 내역(crew_settlements.fee_lines)과 그때의 요율을 함께 저장해, 계약을 고쳐도 저장한 달은 안 바뀜
 */
class Fees
{
    /** 거래처의 직영설치팀 이름. 계약 구조에 이 이름이나 "설치팀"이 든 단계가 설치팀 단계 (화면 contracts.js 와 같음) @return string[] */
    public static function names(): array
    {
        return array_column(Db::all("SELECT DISTINCT COALESCE(NULLIF(short_name, ''), name) AS name FROM partners WHERE is_carrier = 1 AND FIND_IN_SET('crew', carrier_roles) > 0"), 'name');
    }

    public static function isCrew(string $tier, array $names): bool
    {
        return str_contains(Settle::plain($tier), '설치팀') || in_array(Settle::plain($tier), array_map(Settle::plain(...), $names), true);
    }

    /** 그 달에 쓰는 계약 가운데 계약 구조(설치비)에 설치팀이 있는 것 @return array<array{id:int,customer:string,start:string,rates:array}> */
    public static function rates(string $ym): array
    {
        $first = "$ym-01";
        $end = date('Y-m-t', strtotime($first));
        $crew = self::names();
        $out = [];
        $contracts = SettlementController::contracts(array_column(Db::all('SELECT DISTINCT customer_name FROM contracts'), 'customer_name'));
        foreach ($contracts as $customer => $list) {
            $use = [];
            foreach (array_merge(SettlementController::usable($list, 'install', $end), SettlementController::usable($list, 'install', $first)) as $c) { // 달 중간에 바뀐 계약은 둘 다
                $use[$c['id']] = $c;
            }
            foreach ($use as $c) {
                if (array_filter($c['chains']['install']['tiers'] ?? [], fn($t) => self::isCrew($t, $crew))) {
                    $out[] = ['id' => $c['id'], 'customer' => (string)$customer, 'start' => $c['start_date'], 'rates' => ($c['chains']['install']['crew_rates'] ?? null) ?: array_fill_keys(array_keys(Settle::REGIONS), null)];
                }
            }
        }
        usort($out, fn($a, $b) => strcoll($a['customer'], $b['customer']) ?: $a['id'] <=> $b['id']);
        return $out;
    }

    /**
     * 정산 검증의 설치 주문 → 팀마다 고객사·권역별 설치금액. 추가비(양중비 등)는 수수료를 떼는 설치금액에 넣지 않고 따로 셈
     * @return array{teams:array,open:int,orders:int,no_team:int,no_tier:array}
     */
    public static function orders(string $ym): array
    {
        [$rows, $open] = SettlementController::installRows($ym);
        $crew = self::names();
        $teams = [];
        $noTeam = 0;
        $noTier = [];
        foreach ($rows as $r) {
            $data = (array)$r['data'];
            $name = trim((string)($data['team'] ?? ''));
            if ($name === '') {
                $noTeam++;
                continue;
            }
            $level = null;
            foreach ($r['calc']['levels'] ?? [] as $l) {
                if ($l['level'] > 0 && self::isCrew((string)$l['name'], $crew)) {
                    $level = $l;
                }
            }
            $t = &$teams[Calc::bare($name)];
            $t ??= ['name' => $name, 'orders' => 0, 'missing' => 0, 'extra' => 0, 'lines' => []];
            $t['orders']++;
            $region = $r['calc']['region'] ?? null;
            if ($level === null && ($r['calc']['levels'] ?? [])) {
                $noTier[$r['customer']] = ($noTier[$r['customer']] ?? 0) + 1;
            }
            $pending = ($r['calc']['settled'] ?? null) === null && array_diff($r['calc']['issues'] ?? [], ['crewrate']); // 중복 등 아직 확인할 주문
            $extra = $level ? (float)array_sum(array_map('floatval', $level['extras'] ?? [])) : 0.0;
            $gross = $level ? $level['base'] ?? ($level['amount'] === null ? null : $level['amount'] - $extra) : null; // 수수료를 떼기 전. v416 전에 확정한 줄은 금액이 곧 설치금액
            if ($pending || $gross === null || $r['resolve'] === 'manual' || !isset(Settle::REGIONS[$region ?? '']) || empty($r['calc']['contract_id'])) {
                $t['missing']++; // 단가·권역·계약을 아직 못 찾았거나 금액을 직접 적은 주문
                unset($t);
                continue;
            }
            $t['extra'] += $extra;
            $key = $r['calc']['contract_id'] . '|' . $region;
            $t['lines'][$key] ??= ['contract_id' => (int)$r['calc']['contract_id'], 'customer' => $r['customer'], 'region' => $region, 'amount' => 0.0];
            $t['lines'][$key]['amount'] += $gross;
            unset($t);
        }
        $ids = self::teamNames();
        $out = [];
        foreach ($teams as $bare => $t) {
            $t['id'] = count($ids[$bare] ?? []) === 1 ? array_key_first($ids[$bare]) : null;
            $t['extra'] = (int)round($t['extra']);
            $t['lines'] = array_values(array_map(fn($l) => ['amount' => (int)round($l['amount'])] + $l, $t['lines']));
            $out[] = $t;
        }
        usort($out, fn($a, $b) => strcoll($a['name'], $b['name']));
        arsort($noTier);
        return ['teams' => $out, 'open' => $open, 'orders' => count($rows), 'no_team' => $noTeam, 'no_tier' => (object)$noTier];
    }

    /** 번호·띄어쓰기를 뺀 이름 → 팀 id 들. 원자료에는 기사 이름이 적히므로 대표자·팀명으로도 찾고, 여럿이면 고르지 않음 */
    private static function teamNames(): array
    {
        $out = [];
        foreach (Db::all("SELECT p.id, p.name, p.short_name, p.ceo_name, t.rep_name, t.team_name FROM partners p LEFT JOIN crew_teams t ON t.partner_id = p.id WHERE p.is_carrier = 1 AND FIND_IN_SET('crew', p.carrier_roles) > 0") as $p) {
            foreach (['name', 'short_name', 'ceo_name', 'rep_name', 'team_name'] as $k) {
                if (($b = Calc::bare((string)$p[$k])) !== '') {
                    $out[$b][(int)$p['id']] = true;
                }
            }
        }
        return $out;
    }

    /** 저장할 내역 검사. 바뀌지 않았으면 저장된 그대로(그때의 요율), 바뀌었으면 지금 계약의 요율과 같아야 함 @return ?string JSON */
    public static function lines($in, ?string $old, array $row, string $team, string $ym): ?string
    {
        if ($in === true) { // 원가 권한이 없는 직원의 화면에는 내역 대신 true 만 있음: 두 금액을 고치지 않았으면 그대로 둠
            $was = json_decode((string)$old, true) ?: [];
            return array_sum(array_column($was, 'amount')) === $row['prepaid'] && array_sum(array_column($was, 'fee')) === $row['fee'] ? $old : null;
        }
        if (!is_array($in) || !$in) {
            return null;
        }
        $stop = fn(string $why) => throw new HttpException(422, "$team: $why");
        if (count($in) > 300) {
            $stop('설치금액 내역이 너무 많습니다.');
        }
        $out = [];
        foreach ($in as $l) {
            $amount = is_array($l) ? $l['amount'] ?? null : null;
            $rate = is_array($l) ? $l['rate'] ?? null : null;
            if (!is_int($amount) || abs($amount) > 99999999999 || !(is_int($rate) || is_float($rate)) || $rate < 0 || $rate > 100 || !isset(Settle::REGIONS[(string)($l['region'] ?? '')])) {
                $stop('설치금액 내역을 읽지 못했습니다. 수수료율이 없는 고객사는 계약에서 먼저 정해 주세요.');
            }
            $out[] = ['contract_id' => (int)($l['contract_id'] ?? 0), 'customer' => mb_substr((string)($l['customer'] ?? ''), 0, 100), 'region' => $l['region'], 'amount' => $amount, 'rate' => (float)$rate, 'fee' => Calc::fee($amount, (float)$rate)];
        }
        if (array_sum(array_column($out, 'amount')) !== $row['prepaid'] || array_sum(array_column($out, 'fee')) !== $row['fee']) {
            $stop('설치비나 수수료가 고객사별 내역의 합계와 다릅니다. 화면을 새로 열어 주세요.');
        }
        if ($out == json_decode((string)$old, true)) {
            return $old;
        }
        Auth::require('contract.cost');
        static $now = [];
        $now[$ym] ??= array_column(self::rates($ym), null, 'id');
        foreach ($out as $l) {
            $c = $now[$ym][$l['contract_id']] ?? null;
            if (!$c || $c['customer'] !== $l['customer'] || !isset($c['rates'][$l['region']]) || abs($c['rates'][$l['region']] - $l['rate']) > 0.0001) {
                throw new HttpException(409, "$team: {$l['customer']} 계약의 수수료율이 화면을 연 뒤 바뀌었습니다. 새로고침하고 다시 채워 주세요.");
            }
        }
        return json_encode($out, JSON_UNESCAPED_UNICODE);
    }
}
