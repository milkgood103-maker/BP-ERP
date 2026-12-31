<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;

/**
 * 수송 단가 규칙 (12-31 사용자: "규칙관리 넣어주고"). 계산은 화면(rate-rules.js)이 하고 여기는 저장만.
 * 규칙을 바꿔도 저장된 단가는 그대로이고, 직원이 [규칙대로 계산]을 눌러 저장해야 바뀜
 */
class RateRules
{
    /** 12-21 사용자 규칙: 목표단가 = 수송협력사 최댓값 + 20,000, 계약단가 = 목표단가, 1차 = 계약단가 × 98.5% 를 500원 올림 */
    public const DEFAULTS = ['target_add' => 20000, 'sale' => 'target', 'sale_add' => 20000, 'first_pct' => 98.5, 'first_unit' => 500, 'first_round' => 'up'];

    public static function get(): array
    {
        $v = json_decode((string)Db::value("SELECT value FROM transport_settings WHERE name = 'rate_rules'"), true);
        return array_merge(self::DEFAULTS, is_array($v) ? array_intersect_key($v, self::DEFAULTS) : []);
    }

    /** 매출·매입 단가가 모두 드러나는 식이라 둘 다 볼 수 있는 내부 직원만 */
    private static function guard(): void
    {
        if (!Auth::isInternal() || !Auth::can('transport.amount.sale') || !Auth::can('transport.amount.purchase')) {
            throw new HttpException(403, '권한이 없습니다.');
        }
    }

    public function show(Request $req): array
    {
        self::guard();
        return ['rules' => self::get(), 'defaults' => self::DEFAULTS];
    }

    public function save(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $errors = [];
        $num = function (string $k, float $min, float $max, string $msg) use ($in, &$errors): float {
            $v = str_replace(',', '', trim((string)($in[$k] ?? '')));
            if (!is_numeric($v) || (float)$v < $min || (float)$v > $max) {
                $errors[$k] = $msg;
                return 0.0;
            }
            return (float)$v;
        };
        $sale = in_array($in['sale'] ?? '', ['target', 'add', 'none'], true) ? $in['sale'] : 'target';
        $rules = [
            'target_add' => (int)$num('target_add', 0, 10000000, '더할 금액을 0원 이상으로 적어 주세요.'),
            'sale' => $sale,
            'sale_add' => $sale === 'add' ? (int)$num('sale_add', 0, 10000000, '더할 금액을 0원 이상으로 적어 주세요.') : self::get()['sale_add'],
            'first_pct' => round($num('first_pct', 1, 200, '비율은 1 ~ 200% 사이로 적어 주세요.'), 2),
            'first_unit' => (int)$num('first_unit', 1, 100000, '끝수 단위를 1원 이상으로 적어 주세요.'),
            'first_round' => in_array($in['first_round'] ?? '', ['up', 'near', 'down'], true) ? $in['first_round'] : 'up',
        ];
        if ($errors) {
            throw HttpException::validation($errors);
        }
        $before = self::get();
        Db::query("INSERT INTO transport_settings (name, value, updated_by, updated_at) VALUES ('rate_rules', ?, ?, NOW())
                   ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by), updated_at = NOW()", [json_encode($rules), Auth::id()]);
        Audit::log('transport', 'rate_rules', null, 'update', Audit::diff($before, $rules));
        return ['rules' => $rules];
    }
}
