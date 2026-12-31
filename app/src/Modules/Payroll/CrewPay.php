<?php
declare(strict_types=1);

namespace App\Modules\Payroll;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;
use App\Modules\Core\Affiliation;
use App\Modules\Crew\Calc as CrewCalc;
use App\Modules\Crew\Team;

/**
 * 임시직(3.3%) 설치팀을 급여 관리에서 지급 (12-30 사용자).
 *  - 설치팀 정산에서 확정한 달의 임시직 팀이 지급일에 나옴. 금액은 설치팀 정산에서 계산한 그대로 (3.3%를 다시 빼지 않음)
 *  - 지급액 = 공급가액, 공제 = 소득세·지방소득세(합이 3.3%)와 착불비(이미 받은 돈), 차인지급액 = 설치팀 정산의 실지급
 *  - 여기서 확정하면 그때 값을 굳히고, 그 달 설치팀 정산은 확정을 풀지 못함. 이력에는 금액을 적지 않음
 */
class CrewPay
{
    private const NAME = "COALESCE(NULLIF(p.short_name, ''), p.name)";

    /** 이 지급일의 임시직 설치팀. 급여대장에 그대로 넣을 수 있게 급여 목록과 같은 모양 */
    public static function on(string $payOn): array
    {
        $out = [];
        foreach (self::rows() as $x) {
            if ($x['pay_on'] === $payOn) {
                $out[] = $x;
            }
        }
        return $out;
    }

    /** 지급일이 비어 어느 지급일에도 나오지 않는 팀 */
    public static function lost(): array
    {
        return array_values(array_map(fn($x) => ['name' => $x['name'], 'ym' => $x['ym']], array_filter(self::rows(), fn($x) => $x['pay_on'] === null && $x['ym'] >= self::since())));
    }

    /** 이보다 앞선 달은 누계를 보려고 옮겨 적은 것으로 보고 지급일을 따지지 않음 */
    public static function since(): string
    {
        return date('Y-m', strtotime(date('Y-m-01') . ' -2 month'));
    }

    /** 가까운 지급일 목록에 더할 날 @return array<string, array> */
    public static function days(): array
    {
        $out = [];
        [$a, $b] = [date('Y-m-d', strtotime('-35 day')), date('Y-m-d', strtotime('+62 day'))];
        foreach (self::rows() as $x) {
            if ($x['pay_on'] !== null && $x['pay_on'] >= $a && $x['pay_on'] <= $b) {
                $out[$x['pay_on']] = ['name' => '설치팀 임시직', 'from' => $x['from'], 'to' => $x['to']];
            }
        }
        return $out;
    }

    /** 한 해에 확정한 것 (지급내역) */
    public static function year(string $y): array
    {
        return array_values(array_filter(self::rows(), fn($x) => $x['status'] === 'confirmed' && str_starts_with($x['pay_on'], "$y-")));
    }

    /** 확정한 것만 열쇠(정산월|팀)로 찾기 @param string[] $keys @return array<string, array> */
    public static function confirmed(array $keys): array
    {
        return array_filter(array_intersect_key(self::rows(), array_flip($keys)), fn($x) => $x['status'] === 'confirmed');
    }

    /** 보낸 열쇠 정리 @return string[] */
    public static function keys(mixed $in): array
    {
        return array_values(array_unique(array_filter(is_array($in) ? $in : [], fn($k) => is_string($k) && preg_match('/^20\d\d-(0[1-9]|1[0-2])\|\d{1,10}$/', $k))));
    }

    /** 급여에서 확정하지 않고 설치팀 정산에서 이미 지급 완료한 것(옮겨 적은 지난 달)은 다시 지급하지 않게 뺌 @return array<string, array> */
    private static function rows(): array
    {
        try {
            $list = Db::all('SELECT s.*, ' . self::NAME . ' AS name, p.name AS full_name, m.confirmed_at AS closed, t.payer, cp.name AS company_name, cp.short_name AS company_short, t.pay_month, t.pay_day, t.account IS NOT NULL AS has_account, c.result, c.pay_on AS paid_day
                FROM crew_settlements s JOIN partners p ON p.id = s.partner_id LEFT JOIN crew_months m ON m.ym = s.ym LEFT JOIN crew_teams t ON t.partner_id = s.partner_id LEFT JOIN partners cp ON cp.id = t.company_id
                LEFT JOIN crew_payrolls c ON c.ym = s.ym AND c.partner_id = s.partner_id
                WHERE s.tax = \'income\' AND (c.result IS NOT NULL OR s.paid_on IS NULL) ORDER BY s.ym, name, s.partner_id');
        } catch (\PDOException $e) {
            if (in_array($e->getCode(), ['42S02', '42S22'], true)) {
                return []; // 업데이트 151 전
            }
            throw $e;
        }
        $staff = [];
        foreach ($list ? Db::all("SELECT name FROM users WHERE active = 1 AND role NOT IN ('carrier', 'customer')") : [] as $u) {
            $staff[CrewCalc::bare($u['name'])] = true;
        }
        $out = [];
        foreach ($list as $s) {
            $key = $s['ym'] . '|' . $s['partner_id'];
            $done = $s['result'] === null ? null : json_decode($s['result'], true);
            $m = $done ?? self::money($s) + ['name' => $s['name'], 'employer' => self::employer($s)];
            $payOn = $done ? $s['paid_day'] : ($s['pay_on'] ?? ($s['closed'] ? null : CrewCalc::due($s['ym'], (int)($s['pay_month'] ?? 1), $s['pay_day'] === null ? null : (int)$s['pay_day'])));
            $warn = $done ? [] : array_keys(array_filter([
                '설치팀 정산을 먼저 확정해 주세요' => !$s['closed'], '지급처를 골라 주세요' => $m['employer'] === '', '계좌 없음' => !$s['has_account'], '착불비가 지급액보다 많음' => $m['net'] < 0,
                '같은 이름의 직원이 있음 (두 번 지급하지 않는지 확인)' => isset($staff[CrewCalc::bare($s['name'])]) || isset($staff[CrewCalc::bare($s['full_name'])]),
            ]));
            $out[$key] = [
                'crew' => true, 'id' => $key, 'ym' => $s['ym'], 'partner_id' => (int)$s['partner_id'], 'name' => $m['name'], 'full_name' => $s['full_name'], 'kind' => 'crew', 'employer' => $m['employer'],
                'status' => $done ? 'confirmed' : ($s['closed'] ? 'draft' : 'wait'), 'pay_on' => $payOn, 'paid_on' => $m['paid_on'] ?? null, 'from' => $s['ym'] . '-01', 'to' => date('Y-m-t', strtotime($s['ym'] . '-01')),
                'gross' => $m['gross'], 'off' => $m['off'], 'net' => $m['net'], 'pay' => ['add' => $m['gross']], 'deduct' => ['tax' => $m['tax'], 'local' => $m['local'], 'cut' => $m['cod']],
                'company' => (object)[], 'company_total' => 0, 'emp_no' => '', 'work' => ['days' => 0, 'worked' => 0, 'weekdays' => 0], 'qty' => array_fill_keys(['late', 'ot', 'sat', 'hol', 'hol_over'], 0), 'warn' => $warn,
            ];
        }
        return $out;
    }

    /** 지급처: 급여 관리에서 고른 것, 없으면 소속사(협력사)의 약칭이나 상호명이 지급처 목록에 있을 때 그 회사. 둘이 서로 다른 지급처를 가리키면 비워 두고 고르게 함 */
    private static function employer(array $s): string
    {
        if ($s['payer'] !== null) {
            return Affiliation::payer($s['payer']);
        }
        $names = array_unique(array_intersect(array_map([Affiliation::class, 'payer'], array_filter([$s['company_short'], $s['company_name']])), Affiliation::payers()));
        return count($names) === 1 ? reset($names) : '';
    }

    /** 설치팀 정산에 저장한 값 → 급여 모양. 3.3%를 소득세 10 : 지방소득세 1 로 나누기만 하고 합은 그대로 */
    public static function money(array $s): array
    {
        $all = -(int)$s['income'];
        $local = (int)round($all / 11);
        return ['gross' => (int)$s['supply'], 'tax' => $all - $local, 'local' => $local, 'cod' => (int)$s['cod'], 'off' => $all + (int)$s['cod'], 'net' => (int)$s['pay']];
    }

    /** 팀의 지급처 {partner_id, payer} */
    public function payer(Request $req): array
    {
        self::ready();
        $id = (int)$req->get('partner_id', 0);
        $name = (string)$req->get('payer', '');
        if ($name !== '' && !in_array($name, Affiliation::payers(), true)) {
            throw new HttpException(422, '지급처 목록에 있는 이름을 골라 주세요.');
        }
        if (!Db::value("SELECT 1 FROM crew_settlements WHERE partner_id = ? AND tax = 'income' LIMIT 1", [$id])) {
            throw new HttpException(404, '임시직 설치팀이 아닙니다.');
        }
        Db::transaction(function () use ($id, $name) {
            Db::query('INSERT IGNORE INTO crew_teams (partner_id) VALUES (?)', [$id]);
            Db::query('UPDATE crew_teams SET payer = ?, updated_by = ? WHERE partner_id = ?', [$name === '' ? null : $name, Auth::id(), $id]);
            Audit::log('crew', 'team', $id, 'update', ['changed' => ['payer']]);
        });
        return ['ok' => true];
    }

    /** 고른 팀 확정 {pay_on, paid_on, items:[{id, gross, net}]}. 화면에서 본 금액과 다르면 멈춤 */
    public function confirm(Request $req): array
    {
        self::ready();
        $payOn = Settings::day($req->get('pay_on'), '지급일');
        $paidOn = Settings::day($req->get('paid_on') ?: $payOn, '실제 지급일');
        $seen = [];
        foreach ((array)$req->get('items', []) as $x) {
            foreach (self::keys([$x['id'] ?? null]) as $k) {
                $seen[$k] = [(int)($x['gross'] ?? -1), (int)($x['net'] ?? -1)];
            }
        }
        if (!$seen) {
            throw new HttpException(422, '확정할 설치팀을 골라 주세요.');
        }
        Db::transaction(function () use ($seen, $payOn, $paidOn) {
            self::lock(array_keys($seen));
            $rows = self::rows();
            foreach ($seen as $k => $money) {
                $x = $rows[$k] ?? null;
                if (!$x || $x['pay_on'] !== $payOn || [$x['gross'], $x['net']] !== $money) {
                    throw new HttpException(409, ($x['name'] ?? '고른 설치팀') . '의 금액이나 지급일이 화면을 연 뒤 바뀌었습니다. 새로고침하고 다시 확인해 주세요.');
                }
                $why = ['confirmed' => '이미 확정되어 있습니다.', 'wait' => "{$x['ym']} 설치팀 정산을 먼저 확정해 주세요."][$x['status']]
                    ?? ($x['employer'] === '' ? '지급처를 골라 주세요.' : ($x['net'] < 0 ? '착불비가 지급액보다 많아 줄 돈이 없습니다.' : null));
                if ($why) {
                    throw new HttpException($x['status'] === 'draft' ? 422 : 409, "{$x['name']}: $why");
                }
                $snap = ['name' => $x['name'], 'employer' => $x['employer'], 'paid_on' => $paidOn, 'gross' => $x['gross'], 'tax' => $x['deduct']['tax'], 'local' => $x['deduct']['local'], 'cod' => $x['deduct']['cut'], 'off' => $x['off'], 'net' => $x['net']];
                Db::query('INSERT INTO crew_payrolls (ym, partner_id, pay_on, result, confirmed_at, confirmed_by) VALUES (?, ?, ?, ?, ?, ?)', [$x['ym'], $x['partner_id'], $payOn, json_encode($snap, JSON_UNESCAPED_UNICODE), date('Y-m-d H:i:s'), Auth::id()]);
            }
            Audit::log('payroll', 'crew', null, 'confirm', ['crew' => array_keys($seen), 'pay_on' => $payOn]);
        });
        return ['ok' => true, 'count' => count($seen)];
    }

    /** 확정 풀기 {id} */
    public function release(Request $req): array
    {
        self::ready();
        $keys = self::keys([$req->get('id')]);
        Db::transaction(function () use ($keys) {
            self::lock($keys);
            if ($keys && (Db::one('SELECT * FROM crew_settlements WHERE ym = ? AND partner_id = ?', explode('|', $keys[0]))['paid_on'] ?? null) !== null) {
                throw new HttpException(409, '설치팀 정산에서 지급 완료한 팀입니다. 설치팀 정산에서 지급 완료를 먼저 취소해 주세요.');
            }
            if (!$keys || !Db::query('DELETE FROM crew_payrolls WHERE ym = ? AND partner_id = ?', explode('|', $keys[0]))->rowCount()) {
                throw new HttpException(404, '확정한 설치팀이 없습니다.');
            }
            Audit::log('payroll', 'crew', null, 'release', ['crew' => $keys]);
        });
        return ['ok' => true];
    }

    /** 이체 파일에 넣을 계좌. 예금주는 팀 이름이나 상호명과 견줌 @return array{0:?array,1:?string,2:bool} [계좌, 못 넣는 까닭, 예금주가 다른지] */
    public static function account(array $x): array
    {
        try {
            $a = Team::forTransfer($x['partner_id']);
        } catch (HttpException $e) {
            return [null, '저장한 계좌를 풀지 못함', false];
        }
        if (!$a) {
            return [null, '지급 계좌 없음', false];
        }
        if ($a['holder'] === '') {
            return [null, '예금주 없음', false];
        }
        return [$a, null, !in_array(CrewCalc::bare($a['holder']), [CrewCalc::bare($x['name']), CrewCalc::bare($x['full_name'])], true)];
    }

    /** 설치팀 정산의 확정 풀기와 겹치지 않게 그 달을 잠금 */
    private static function lock(array $keys): void
    {
        $months = array_unique(array_map(fn($k) => substr($k, 0, 7), $keys));
        sort($months);
        foreach ($months as $ym) {
            Db::query('SELECT ym FROM crew_months WHERE ym = ? FOR UPDATE', [$ym]);
        }
    }

    private static function ready(): void
    {
        try {
            Db::value('SELECT 1 FROM crew_payrolls LIMIT 1');
        } catch (\PDOException $e) {
            throw new HttpException(503, '프로그램 업데이트(setup.php 148)를 마친 뒤 쓸 수 있습니다.');
        }
    }
}
