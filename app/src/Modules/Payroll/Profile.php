<?php
declare(strict_types=1);

namespace App\Modules\Payroll;

use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Core\Affiliation;

/** 직원별 급여 설정과, 명세서마다 사람이 고친 값의 입력 정리 */
class Profile
{
    public static function clean(array $in): array
    {
        $err = [];
        $won = function (string $k) use ($in, &$err): int {
            $v = str_replace(',', '', (string)($in[$k] ?? ''));
            if ($v !== '' && (!ctype_digit($v) || strlen($v) > 9)) {
                $err[$k] = '0 이상의 금액을 적어 주세요.';
            }
            return (int)$v;
        };
        $pick = function (string $k, array $list) use ($in, &$err): string {
            $v = (string)($in[$k] ?? '');
            if (!in_array($v, $list, true)) {
                $err[$k] = '골라 주세요.';
            }
            return $v;
        };
        $int = function (string $k, int $min, int $max, int $def) use ($in, &$err): int {
            $v = (string)($in[$k] ?? '') === '' ? $def : $in[$k];
            if (!is_numeric($v) || $v < $min || $v > $max) {
                $err[$k] = "$min~$max 사이로 적어 주세요.";
            }
            return (int)$v;
        };
        $day = function (string $k, string $label) use ($in, &$err): ?string {
            try {
                return ($in[$k] ?? '') === '' || $in[$k] === null ? null : Settings::day($in[$k], $label);
            } catch (HttpException $e) {
                $err[$k] = '날짜를 확인해 주세요.';
                return null;
            }
        };
        $p = [
            'employer' => Affiliation::payer(mb_substr(trim((string)($in['employer'] ?? '')), 0, 60)),
            'emp_no' => mb_substr(trim((string)($in['emp_no'] ?? '')), 0, 40),
            'kind' => $pick('kind', array_keys(Calc::KINDS)),
            'rule' => $pick('rule', array_column(Settings::rules(), 'key')),
            'basis' => $pick('basis', ['month', 'day', 'hour']),
            'base' => $won('base'), 'daily' => $won('daily'), 'hourly' => $won('hourly'), 'annual' => $won('annual'), // 연봉은 적어 두는 값이고 계산에는 쓰지 않음
            'meal' => $won('meal'), 'car' => $won('car'),
            'weekend_daily' => $won('weekend_daily'),
            'temp_extra' => ($in['kind'] ?? '') === 'business' ? (($in['temp_extra'] ?? '') === 'sat' ? 'sat' : !empty($in['temp_extra'])) : false, // 임시직 1.5배: 없음(기본, 12-28 사용자), 토요일만(12-30 사용자), 토·휴일 모두
            'week_hours' => $int('week_hours', 1, 52, 40),
            'weekly_pay' => ($in['weekly_pay'] ?? '') === 'pay' ? 'pay' : 'included', // 일당에 포함 (12-22 사용자)
            'full' => !empty($in['full']),
            'family' => $int('family', 1, 20, 1), 'children' => $int('children', 0, 19, 0), 'tax_rate' => $int('tax_rate', 80, 120, 100),
            'ins' => ['pension' => !empty($in['ins']['pension']), 'health' => !empty($in['ins']['health']), 'employ' => !empty($in['ins']['employ'])],
            'pension_base' => $won('pension_base'), 'health_base' => $won('health_base'),
            'hired_on' => $day('hired_on', '입사일'), 'left_on' => $day('left_on', '퇴사일'),
        ];
        if ($p['basis'] !== 'month') {
            $p['base'] = $p['annual'] = 0; // 일급·시급 직원은 일급과 시급만 (12-23 사용자)
        }
        // 지급일은 정산기간과 따로 정함 (12-23 사용자). 비우면 그 기준의 기본 지급일
        $rule = Settings::rule($p['rule']);
        $p['pay'] = ($in['pay'] ?? '') === '' ? null : (int)$in['pay'];
        if ($rule && $p['pay'] !== null && (!is_numeric($in['pay']) || !Settings::payOk($rule, $p['pay']))) {
            $err['pay'] = '지급일을 골라 주세요.';
        }
        $need = ['month' => ['base', '월 기본급'], 'day' => ['daily', '일급'], 'hour' => ['hourly', '시급']][$p['basis']] ?? null;
        if ($need && !$p[$need[0]] && !isset($err[$need[0]])) {
            $err[$need[0]] = "{$need[1]}을 적어 주세요.";
        }
        if (!in_array($p['tax_rate'], [80, 100, 120], true)) {
            $err['tax_rate'] = '80, 100, 120 가운데 골라 주세요.';
        }
        if ($p['children'] >= $p['family']) {
            $err['children'] = '자녀 수는 본인을 포함한 가족 수보다 적어야 합니다.';
        }
        if ($p['employer'] === '') {
            $err['employer'] = '급여가 나가는 지급처를 골라 주세요.';
        }
        if ($p['hired_on'] && $p['left_on'] && $p['left_on'] < $p['hired_on']) {
            $err['left_on'] = '퇴사일이 입사일보다 빠릅니다.';
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        return $p;
    }

    /** 명세서 한 장에서 고친 값 */
    public static function edits(array $in): array
    {
        $bad = fn(string $m) => new HttpException(422, $m);
        $out = ['qty' => [], 'leave' => [], 'adds' => [], 'cuts' => [], 'ded' => [], 'memo' => mb_substr(trim((string)($in['memo'] ?? '')), 0, 500)];
        foreach (['ot', 'sat', 'hol', 'hol_over', 'night', 'late', 'weeks'] as $k) {
            $v = $in['qty'][$k] ?? '';
            if ($v === '' || $v === null) {
                continue;
            }
            if (!is_numeric($v) || $v < 0 || $v > ($k === 'late' ? 20000 : 400)) {
                throw $bad('시간은 0 이상의 숫자로 적어 주세요.');
            }
            $out['qty'][$k] = in_array($k, ['late', 'weeks'], true) ? (int)$v : round((float)$v, 2);
        }
        if (in_array($in['temp_extra'] ?? '', ['yes', 'no', 'sat', 'pick'], true)) {
            $out['temp_extra'] = $in['temp_extra']; // 이번 지급만 임시직 토·휴일 1.5배를 주거나 주지 않음
            if ($in['temp_extra'] === 'pick') {
                $out['extra_on'] = array_values(array_unique(array_map(fn($d) => Settings::day($d, '1.5배로 줄 날'), array_values((array)($in['extra_on'] ?? [])))));
                if (!$out['extra_on']) {
                    throw $bad('1.5배로 줄 날짜를 골라 주세요.');
                }
            }
        }
        if (($in['pay_on'] ?? '') !== '' && $in['pay_on'] !== null) {
            $out['pay_on'] = Settings::day($in['pay_on'], '지급일'); // 퇴사 정산의 지급일을 사람이 정함
        }
        foreach ((array)($in['leave'] ?? []) as $d) {
            $out['leave'][] = Settings::day($d, '유급휴가');
        }
        $out['leave'] = array_values(array_unique($out['leave']));
        foreach (['adds', 'cuts'] as $list) {
            foreach ((array)($in[$list] ?? []) as $x) {
                $name = trim((string)($x['name'] ?? ''));
                $v = str_replace(',', '', (string)($x['amount'] ?? ''));
                if ($name === '' && $v === '') {
                    continue;
                }
                if ($name === '' || !preg_match($list === 'adds' ? '/^-?\d{1,9}$/' : '/^\d{1,9}$/', $v)) {
                    throw $bad('더하고 뺄 항목의 이름과 금액을 모두 적어 주세요.');
                }
                $out[$list][] = ['name' => mb_substr($name, 0, 60), 'amount' => (int)$v] + ($list === 'adds' ? ['free' => !empty($x['free'])] : []);
            }
        }
        foreach (array_keys(Calc::TAX_KEYS) as $k) {
            $v = str_replace(',', '', (string)($in['ded'][$k] ?? ''));
            if ($v === '') {
                continue;
            }
            if (!preg_match('/^\d{1,9}$/', $v)) {
                throw $bad(Calc::TAX_KEYS[$k] . ' 금액을 확인해 주세요.');
            }
            $out['ded'][$k] = (int)$v;
        }
        return $out;
    }

    /** @return array<int, array<int, array>> 직원 id => [적용일이 늦은 것부터 {effective_on, data}] */
    public static function all(): array
    {
        $out = [];
        foreach (Db::all('SELECT user_id, effective_on, data FROM payroll_profiles ORDER BY effective_on DESC') as $r) {
            $data = json_decode($r['data'], true);
            $data['employer'] = Affiliation::payer($data['employer'] ?? '');
            $out[(int)$r['user_id']][] = ['effective_on' => $r['effective_on'], 'data' => $data];
        }
        return $out;
    }
}
