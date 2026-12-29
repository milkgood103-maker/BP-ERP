<?php
declare(strict_types=1);

namespace App\Modules\Payroll;

use App\Core\Db;
use App\Core\HttpException;

/** 급여 계산 기준, 지급 조건(정산기간·지급일), 요율, 휴무일. 모두 화면에서 바꿈 */
class Settings
{
    /** 사용자 엑셀의 값. 토·휴일 모두 1.5배(임시직은 12-28부터 계약 단가만, 직원·지급마다 고름), 지각은 규정이 없어 빼지 않음 (12-22 사용자). 시간은 분 */
    public const DEFAULTS = [
        'month_hours' => 209, 'ordinary_all' => 1,
        'ot_rate' => 1.5, 'sat_rate' => 1.5, 'hol_rate' => 1.5, 'hol_over_rate' => 1.5, 'night_rate' => 0.5,
        'ot_unit' => 30, 'rest_30' => 270, 'rest_60' => 540,
        'late_cut' => 0, 'late_grace' => 0, 'early_grace' => 10,
        'night_dawn' => 0, // 야간은 밤 10시부터 이어서 일한 것만. 1이면 아침 6시 전에 나온 시간도 셈 (12-28 사용자: 출근 시각과 무관하게)
    ];
    private const LIMITS = [
        'month_hours' => [1, 300], 'ordinary_all' => [0, 1], 'ot_rate' => [1, 5], 'sat_rate' => [1, 5], 'hol_rate' => [1, 5], 'hol_over_rate' => [1, 5], 'night_rate' => [0, 5],
        'ot_unit' => [1, 60], 'rest_30' => [0, 1440], 'rest_60' => [0, 1440], 'late_cut' => [0, 1], 'late_grace' => [0, 120], 'early_grace' => [0, 120], 'night_dawn' => [0, 1],
    ];
    /** 지급 조건. month: start 일부터 한 달(1이면 전월 1일~말일), pay 일 지급. week: 지난주 월~토, pay 요일(0 일 ~ 6 토) 지급 */
    public const RULES = [
        ['key' => 'm21', 'name' => '월급 (전월 21일~당월 20일)', 'type' => 'month', 'start' => 21, 'pay' => 26],
        ['key' => 'm1', 'name' => '월급 (전월 1일~말일)', 'type' => 'month', 'start' => 1, 'pay' => 26],
        ['key' => 'w1', 'name' => '주급 (지난주 월~토)', 'type' => 'week', 'start' => 1, 'pay' => 1],
        ['key' => 'w6', 'name' => '외주비 주급 (지난주 월~토)', 'type' => 'week', 'start' => 1, 'pay' => 6],
    ];
    private const RATE = ['min_wage' => [1, 100000], 'pension' => [0, .5], 'pension_min' => [0, 1e8], 'pension_max' => [0, 1e8], 'health' => [0, .5], 'care' => [0, 1], 'employ' => [0, .5], 'employ_co' => [0, .5], 'accident_co' => [0, .5]];

    /** 직원마다 다시 묻지 않게 한 요청 안에서 기억 (12-29). 저장하면 지움 */
    private static array $memo = [];

    private static function memo(string $key, callable $get): array
    {
        return self::$memo[$key] ??= $get();
    }

    private static function read(string $name): ?array
    {
        $v = Db::value('SELECT value FROM payroll_settings WHERE name = ?', [$name]);
        return $v === null ? null : json_decode((string)$v, true);
    }

    private static function write(string $name, array $v): void
    {
        Db::query('INSERT INTO payroll_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [$name, json_encode($v, JSON_UNESCAPED_UNICODE)]);
    }

    public static function policy(): array
    {
        return self::memo('policy', fn() => array_replace(self::DEFAULTS, self::read('policy') ?? []));
    }

    public static function rules(): array
    {
        return self::memo('rules', fn() => self::read('rules') ?? self::RULES);
    }

    public static function rule(string $key): ?array
    {
        foreach (self::rules() as $r) {
            if ($r['key'] === $key) {
                return $r;
            }
        }
        return null;
    }

    /** 직원의 지급 조건: 정산기간은 rule, 지급일은 직원에게 따로 정한 pay(없으면 그 기준의 기본 지급일) */
    public static function ruleOf(array $profile): ?array
    {
        $r = self::rule($profile['rule']);
        return $r && isset($profile['pay']) ? ['pay' => $profile['pay']] + $r : $r;
    }

    public static function payOk(array $rule, int $pay): bool
    {
        return $rule['type'] === 'week' ? $pay >= 0 && $pay <= 6 : $pay >= 1 && $pay <= 31;
    }

    /** @return array{0:string,1:string}|null 이 날 지급하는 정산기간 (지급일 전에 끝난 가장 가까운 기간) */
    public static function period(array $rule, string $payOn): ?array
    {
        $t = strtotime($payOn);
        if ($rule['type'] === 'week') {
            if ((int)date('w', $t) !== $rule['pay']) {
                return null;
            }
            // 지급일이 든 주(월~일)의 앞 주
            $monday = strtotime('-' . ((int)date('N', $t) + 6) . ' day', $t);
            return [date('Y-m-d', $monday), date('Y-m-d', strtotime('+5 day', $monday))];
        }
        if ((int)date('j', $t) !== min($rule['pay'], (int)date('t', $t))) {
            return null;
        }
        $prev = strtotime('-1 month', strtotime(date('Y-m-01', $t)));
        // 21일~20일을 다음 달 5일에 주는 경우처럼, 지급일이 이번 달 끝일보다 앞이면 한 달 앞의 기간
        if ($rule['start'] > 1 && $rule['pay'] < $rule['start'] - 1) {
            $t = $prev;
            $prev = strtotime('-1 month', $prev);
        }
        if ($rule['start'] === 1) {
            return [date('Y-m-01', $prev), date('Y-m-t', $prev)];
        }
        return [date('Y-m-', $prev) . sprintf('%02d', $rule['start']), date('Y-m-', $t) . sprintf('%02d', $rule['start'] - 1)];
    }

    /** 보험 요율은 지급일, 최저임금은 정산기간 끝 날 기준 */
    public static function rate(string $payOn, string $to): array
    {
        $all = self::rates();
        $at = function (string $day) use ($all): array {
            $hit = null;
            foreach ($all as $r) {
                if ($r['effective_on'] <= $day) {
                    $hit = $r;
                }
            }
            if (!$hit) {
                throw new HttpException(422, "$day 에 적용할 보험 요율이 없습니다. 급여 기준에서 추가해 주세요.");
            }
            return $hit;
        };
        $r = $at($payOn);
        return ['min_wage' => $at($to)['data']['min_wage'], 'effective_on' => $r['effective_on']] + $r['data'];
    }

    /** @return array<int, array{effective_on:string,data:array,note:?string}> 이른 날부터 */
    public static function rates(): array
    {
        return self::memo('rates', fn() => array_map(fn($r) => ['data' => json_decode($r['data'], true)] + $r, Db::all('SELECT effective_on, data, note FROM payroll_rates ORDER BY effective_on')));
    }

    /** @return array<string,string> */
    public static function holidays(): array
    {
        return self::memo('holidays', fn() => array_column(Db::all('SELECT day, name FROM payroll_holidays ORDER BY day'), 'name', 'day'));
    }

    /** 바뀐 항목 이름을 돌려줌 */
    public static function save(array $in): array
    {
        $done = [];
        if (is_array($in['policy'] ?? null)) {
            $v = [];
            foreach (self::LIMITS as $k => [$min, $max]) {
                $x = $in['policy'][$k] ?? null;
                if (!is_numeric($x) || $x < $min || $x > $max) {
                    throw HttpException::validation([$k => "$min~$max 사이의 숫자를 적어 주세요."]);
                }
                $v[$k] = is_float(self::DEFAULTS[$k]) ? (float)$x : (int)$x;
            }
            self::write('policy', $v);
            $done[] = 'policy';
        }
        if (is_array($in['rules'] ?? null)) {
            $v = [];
            foreach (array_values($in['rules']) as $i => $r) {
                $type = ($r['type'] ?? '') === 'week' ? 'week' : 'month';
                $row = ['key' => (string)($r['key'] ?? ''), 'name' => trim((string)($r['name'] ?? '')), 'type' => $type, 'start' => $type === 'week' ? 1 : (int)($r['start'] ?? 0), 'pay' => (int)($r['pay'] ?? -1)];
                $ok = $row['name'] !== '' && mb_strlen($row['name']) <= 60 && ($type === 'week' ? $row['pay'] >= 0 && $row['pay'] <= 6 : $row['start'] >= 1 && $row['start'] <= 28 && self::payOk($row, $row['pay']));
                if (!$ok) {
                    throw HttpException::validation(['rules' => ($i + 1) . '번째 정산기간을 확인해 주세요. 시작일은 1~28일, 지급일은 1~31일입니다.']);
                }
                if (!preg_match('/^\w{1,20}$/', $row['key'])) {
                    $row['key'] = 'r' . bin2hex(random_bytes(4));
                }
                $v[] = $row;
            }
            $keys = array_column($v, 'key');
            if (!$v || count(array_unique($keys)) !== count($keys)) {
                throw HttpException::validation(['rules' => '정산기간을 확인해 주세요.']);
            }
            $types = array_column($v, 'type', 'key');
            foreach (Db::all('SELECT data FROM payroll_profiles') as $p) {
                $p = json_decode($p['data'], true);
                if (!isset($types[$p['rule']])) {
                    throw HttpException::validation(['rules' => '직원이 쓰고 있는 정산기간은 지울 수 없습니다.']);
                }
                if ($types[$p['rule']] !== self::rule($p['rule'])['type']) {
                    throw HttpException::validation(['rules' => '직원이 쓰고 있는 정산기간은 매월과 매주를 서로 바꿀 수 없습니다. 새로 추가해 주세요.']);
                }
            }
            self::write('rules', $v);
            $done[] = 'rules';
        }
        if (is_array($in['rate'] ?? null)) {
            $r = $in['rate'];
            $on = self::day($r['effective_on'] ?? null, '적용 시작일');
            $v = [];
            foreach (self::RATE as $k => [$min, $max]) {
                $x = $r['data'][$k] ?? null;
                if (!is_numeric($x) || $x < $min || $x > $max) {
                    throw HttpException::validation([$k => '숫자를 확인해 주세요.']);
                }
                $v[$k] = $max > 1 ? (int)$x : round((float)$x, 7);
            }
            if ($v['pension_min'] > $v['pension_max']) {
                throw HttpException::validation(['pension_max' => '상한이 하한보다 작습니다.']);
            }
            Db::query('INSERT INTO payroll_rates (effective_on, data, note) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data), note = VALUES(note)', [$on, json_encode($v), mb_substr(trim((string)($r['note'] ?? '')), 0, 255) ?: null]);
            $done[] = "rate:$on";
        }
        if (is_array($in['holidays'] ?? null)) {
            $v = [];
            foreach ($in['holidays'] as $h) {
                $name = trim((string)($h['name'] ?? ''));
                $v[self::day($h['day'] ?? null, '휴무일')] = $name === '' ? '휴무일' : mb_substr($name, 0, 60);
            }
            Db::query('DELETE FROM payroll_holidays');
            foreach ($v as $day => $name) {
                Db::insert('payroll_holidays', ['day' => $day, 'name' => $name]);
            }
            $done[] = 'holidays';
        }
        self::$memo = [];
        return $done;
    }

    public static function day($v, string $label): string
    {
        if (!is_string($v) || !preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $v, $m) || !checkdate((int)$m[2], (int)$m[3], (int)$m[1])) {
            throw new HttpException(422, "$label 날짜를 확인해 주세요.");
        }
        return $v;
    }
}
