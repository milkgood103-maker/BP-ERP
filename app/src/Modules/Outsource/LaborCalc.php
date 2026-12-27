<?php
declare(strict_types=1);

namespace App\Modules\Outsource;

/**
 * 임시직 매출·매입 계산 (DB 없음). 그날 출근을 찍은 센터의 하루 단가(인건비 + 식대) × 일수.
 *  매출은 매출이 발생하는 센터만, 매입은 모든 센터. 금액은 부가세 별도
 */
class LaborCalc
{
    /** 하루 단가: 청구(sell)와 지급(buy)을 인건비·식대로 나눔 */
    public const PRICES = ['sell_pay', 'sell_meal', 'buy_pay', 'buy_meal'];
    /** 지급 증빙. 없으면 없다고 그대로 보여 줌 */
    public const PROOFS = ['tax' => '세금계산서', 'withhold' => '원천징수 신고', 'none' => '증빙 없음'];

    /** v204 에 저장한 설정(업무·연장이 있던 모양) → 지금 모양. 센터와 보낸 곳이 같은 줄은 첫 줄만 */
    public static function upgrade(array $data): array
    {
        $rules = [];
        foreach ($data['rules'] ?? [] as $r) {
            $rules[self::key($r)] ??= ['key' => self::key($r), 'center' => $r['center'], 'sale' => (int)$r['sale'], 'customer_id' => $r['customer_id'] ?? null, 'customer' => $r['customer'] ?? null, 'supplier_id' => $r['supplier_id'] ?? null,
                'sell_pay' => $r['sell_pay'] ?? $r['sell'] ?? 0, 'sell_meal' => $r['sell_meal'] ?? 0, 'buy_pay' => $r['buy_pay'] ?? $r['buy'] ?? 0, 'buy_meal' => $r['buy_meal'] ?? 0];
        }
        return ['rules' => array_values($rules), 'pick' => $data['pick'] ?? array_fill_keys($data['people'] ?? [], 'in')];
    }

    /** 단가 줄 하나를 가리키는 이름: 센터 + 인력을 보낸 곳 */
    public static function key(array $r): string
    {
        return $r['center'] . '|' . ($r['supplier_id'] ?? '');
    }

    /**
     * 한 사람의 하루에 쓸 단가 줄. 보낸 곳이 하나뿐인 센터는 그 줄, 둘 이상이면 사람마다 정해 둔 보낸 곳의 줄.
     * 정해지지 않으면 null (금액에서 조용히 빠지지 않게 화면에 "보낸 곳 필요"로 표시)
     * @param array $rules 그 센터의 단가 줄들
     */
    public static function pick(array $rules, ?int $supplier): ?array
    {
        if (count($rules) === 1) {
            return reset($rules);
        }
        foreach ($rules as $r) {
            if ($supplier !== null && $r['supplier_id'] === $supplier) {
                return $r;
            }
        }
        return null;
    }

    /**
     * 임시직으로 세지 않는 까닭. null 이면 임시직.
     * 설문에서 소속을 고르지 않은 사람이 임시직이고, 직원 등록이나 도급 단가테이블에 있으면 아님. 화면에서 정한 것(in/out)이 먼저
     */
    public static function skip(?string $pick, ?string $listed, ?string $company): ?string
    {
        if ($pick !== null) {
            return $pick === 'in' ? null : '직접 뺌';
        }
        return $listed ?? (in_array(trim((string)$company), ['', '없음'], true) ? null : '소속 ' . trim((string)$company));
    }

    /**
     * 같은 이름이 하루에 두 사람일 수 있는 기록이면 그 두 센터, 아니면 []. 근태 기록은 이름뿐이라 동명이인과 센터를 옮긴 한 사람을 가를 수 없어 사람이 정함 (12-27)
     *  - 단가가 있는 센터 두 곳 이상에 찍힘 → [첫 센터, 다음 센터]
     *  - 한 센터에서 출근 두 번 뒤에 퇴근 두 번(5분 안에 다시 누른 것은 한 번으로 봄) → [그 센터, 그 센터]
     * @param array $scans [{scanned_at, kind, center}] @param string[] $priced 단가가 있는 센터 @return string[]
     */
    public static function spots(array $scans, array $priced): array
    {
        usort($scans, fn($a, $b) => strcmp($a['scanned_at'], $b['scanned_at']));
        $scans = array_values(array_filter($scans, fn($s) => in_array($s['center'], $priced, true)));
        $centers = array_values(array_unique(array_column($scans, 'center')));
        if (count($centers) > 1) {
            return array_slice($centers, 0, 2);
        }
        $kinds = '';
        $last = [];
        foreach ($scans as $s) {
            $at = strtotime($s['scanned_at']);
            if ($at - ($last[$s['kind']] ?? 0) > 300) {
                $kinds .= $s['kind'] === 'in' ? 'i' : 'o';
            }
            $last[$s['kind']] = $at;
        }
        return $kinds === 'iioo' ? [$centers[0], $centers[0]] : [];
    }

    /** 하루 기록(Judge::day)에서 확인할 것. 기록이 모자라도 일한 날은 1일로 셈 */
    public static function warn(array $x, string $today): array
    {
        $warn = [];
        if ($x['date'] < $today && ($x['in'] === null || $x['out'] === null || in_array('check', $x['flags'], true))) {
            $warn[] = $x['in'] === null ? '출근 기록 없음' : ($x['out'] === null ? '퇴근 기록 없음' : '출퇴근 시각 확인');
        }
        if (in_array('half', $x['flags'], true)) {
            $warn[] = '반차로 적음';
        }
        if ($x['ot'] >= 30) {
            $warn[] = '신청한 연장 ' . round($x['ot'] / 60, 1) . '시간은 금액에 없음';
        }
        return $warn;
    }

    /** 이 날 일한 것을 주는 토요일. 일요일은 다음 토요일에 */
    public static function due(string $date): string
    {
        return date('Y-m-d', strtotime($date . ' +' . (6 - (int)date('w', strtotime($date))) . ' day'));
    }

    /** 지급 상태: none 줄 것 없음 / paid 지급 완료 / part 일부 지급 / unpaid 미지급 / wait 지급일 전 */
    public static function state(int $buy, int $paid, string $due, string $today): string
    {
        if ($paid >= $buy) {
            return $buy || $paid ? 'paid' : 'none';
        }
        return $paid > 0 ? 'part' : ($due < $today ? 'unpaid' : 'wait');
    }

    public static function money(array $rule, float $days): array
    {
        $sell = $rule['sale'] ? (int)round(($rule['sell_pay'] + $rule['sell_meal']) * $days) : 0;
        $buy = (int)round(($rule['buy_pay'] + $rule['buy_meal']) * $days);
        return ['sell' => $sell, 'buy' => $buy, 'gain' => $sell - $buy];
    }

    public static function sum(array $rows): array
    {
        $o = [];
        foreach (['sell', 'buy', 'gain'] as $k) {
            $o[$k] = array_sum(array_column($rows, $k));
        }
        return $o;
    }

    /**
     * 한 주의 지급을 센터·보낸 곳마다 맞춤. 센터를 적지 않은 지급(여러 센터 몫을 한 번에 준 것)은 그 보낸 곳의 남은 금액에 센터 순서대로 채우고,
     * 남으면 마지막 센터에 더 준 것으로 둠. 일한 기록이 없는 곳에 준 돈도 줄을 만들어 사라지지 않게 함
     * @param array $parts [{center, supplier_id, days, buy}]
     * @param array $pays [{center, supplier_id, amount, proof}]
     * @return array parts + {paid, none(증빙 없는 지급), left}
     */
    public static function settle(array $parts, array $pays): array
    {
        $parts = array_map(fn($p) => $p + ['paid' => 0, 'none' => 0], array_values($parts));
        $put = function (int $i, int $won, string $proof) use (&$parts): void {
            $parts[$i]['paid'] += $won;
            $parts[$i]['none'] += $proof === 'none' ? $won : 0;
        };
        usort($pays, fn($a, $b) => (($a['center'] ?? null) === null) <=> (($b['center'] ?? null) === null)); // 센터를 적은 것부터
        foreach ($pays as $p) {
            $center = $p['center'] ?? null;
            $from = (int)($p['supplier_id'] ?? 0);
            $won = (int)round($p['amount']);
            $mine = array_keys(array_filter($parts, fn($x) => $x['supplier_id'] === $from && ($center === null || $x['center'] === $center)));
            if (!$mine) {
                $parts[] = ['center' => $center ?? '', 'supplier_id' => $from, 'days' => 0, 'buy' => 0, 'paid' => 0, 'none' => 0];
                $mine = [count($parts) - 1];
            }
            foreach ($mine as $i) {
                $part = min($won, max(0, $parts[$i]['buy'] - $parts[$i]['paid']));
                $put($i, $part, $p['proof']);
                $won -= $part;
            }
            $put(end($mine), $won, $p['proof']);
        }
        return array_map(fn($x) => $x + ['left' => $x['buy'] - $x['paid']], $parts);
    }
}
