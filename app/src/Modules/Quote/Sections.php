<?php
declare(strict_types=1);

namespace App\Modules\Quote;

use App\Core\HttpException;

/**
 * 견적 항목 8종과 기준의 칸 정의. 화면(quotes.js)도 GET /quotes/meta 로 받아 그대로 그림.
 *  type: text 글자 / num 금액·숫자 / pct 청구율(%) / any 금액 또는 글자(예: 실비청구)
 *  print: 견적서에 나감   cost: 원가 칸 (quote.cost 권한만 보고, 견적서에는 안 나감)
 */
class Sections
{
    public const SECTIONS = [
        'install' => ['label' => '설치비', 'cols' => [
            ['item', '품목명', 'text', 'print'], ['spec', '규격', 'text', 'print'],
            ['metro', '수도권', 'num', 'print'], ['local', '지방권', 'num', 'print'], ['jeju', '제주권', 'num', 'print'], ['note', '비고', 'text', 'print'],
            ['team', '설치팀 단가', 'num', 'cost'], ['local_base', '지방거점', 'num', 'cost'], ['jeju_base', '제주거점', 'num', 'cost'],
        ]],
        'parcel' => ['label' => '택배비', 'cols' => [
            ['item', '품목명', 'text', 'print'], ['size', '세변합(cm)', 'num', 'print'],
            ['fee', '택배비', 'num', 'print'], ['work', '작업비', 'num', 'print'], ['pack', '합포장비', 'num', 'print'], ['total', '청구합계', 'num', 'print'], ['note', '비고', 'text', 'print'],
            ['courier', '택배사', 'text', 'cost'], ['cost', '택배원가', 'num', 'cost'],
        ]],
        'handling' => ['label' => '입출고비', 'cols' => [
            ['load', '적재기준', 'text', 'print'], ['basis', '사용기준', 'text', 'print'], ['price', '단가', 'num', 'print'], ['note', '비고', 'text', 'print'],
            ['operator', '운영사 단가', 'num', 'cost'], ['sub', '하불 단가', 'num', 'cost'],
        ]],
        'storage' => ['label' => '보관비', 'cols' => [
            ['basis', '사용기준', 'text', 'print'], ['apply', '적용기준', 'text', 'print'], ['price', '단가', 'num', 'print'], ['note', '비고', 'text', 'print'],
        ]],
        'transport' => ['label' => '운송비', 'cols' => [
            ['dest', '하차지명', 'text', 'print'], ['address', '세부주소', 'text', 'print'], ['ton', '차량톤수', 'text', 'print'], ['trip', '회전단위', 'text', 'print'],
            ['price', '단가', 'num', 'print'], ['note', '비고', 'text', 'print'],
            ['haul1', '운송사 1', 'text', 'cost'], ['haul1_price', '견적단가 1', 'num', 'cost'], ['haul2', '운송사 2', 'text', 'cost'], ['haul2_price', '견적단가 2', 'num', 'cost'],
        ]],
        'delivery' => ['label' => '배송구분에 따른 청구율', 'cols' => [
            ['kind', '구분', 'text', 'print'], ['apply', '적용기준', 'text', 'print'], ['pct', '청구율', 'pct', 'print'], ['base', '단가기준', 'text', 'print'], ['note', '비고', 'text', 'print'],
        ]],
        'extra' => ['label' => '양중비외 실비', 'cols' => [
            ['item', '품목명', 'text', 'print'], ['kind', '구분', 'text', 'print'], ['floor', '기준층수', 'text', 'print'], ['payer', '부담주체', 'text', 'print'],
            ['price', '청구단가', 'any', 'print'], ['per_floor', '층당 추가비', 'num', 'print'], ['removal', '내림서비스', 'num', 'print'], ['note', '비고', 'text', 'print'],
        ]],
        'as' => ['label' => 'AS 운영비', 'cols' => [
            ['item', '품목', 'text', 'print'], ['type', '유형', 'text', 'print'], ['part', '구성', 'text', 'print'], ['check', '검사단가', 'num', 'print'], ['note', '비고', 'text', 'print'],
            ['price', '내부 단가', 'num', 'cost'],
        ]],
    ];

    public const PRESETS = [
        'title' => ['label' => '견적 제목', 'cols' => [['text', '제목', 'text', '']]],
        'remark' => ['label' => '운영 비고', 'cols' => [['section', '항목', 'section', ''], ['text', '비고', 'text', '']]],
        'handling' => ['label' => '입출고비 기준운임', 'cols' => [['load', '적재기준', 'text', ''], ['basis', '사용기준', 'text', ''], ['price', '기준운임', 'num', '']]],
        'delivery' => ['label' => '배송구분에 따른 청구율', 'cols' => [['kind', '구분', 'text', ''], ['apply', '적용기준', 'text', ''], ['base', '단가기준', 'text', ''], ['pct', '청구율', 'pct', '']]],
        'extra' => ['label' => '양중비외 실비', 'cols' => [['kind', '구분', 'text', ''], ['floor', '기준층수', 'text', ''], ['payer', '부담주체', 'text', ''], ['price', '청구단가', 'any', ''], ['per_floor', '층당 추가비', 'num', ''], ['removal', '내림서비스', 'num', '']]],
        'pallet' => ['label' => '팔레트 환산 (보관비 참고)', 'cols' => [['name', '팔레트', 'text', ''], ['size', '사이즈', 'text', ''], ['pyeong', '평수환산', 'num', ''], ['rent', '임대료', 'num', 'cost'], ['out', '출고비', 'num', 'cost'], ['inout', '입출고비', 'num', 'cost']]],
        'parcel' => ['label' => '택배 원가', 'cost' => true, 'cols' => [['courier', '택배사', 'text', ''], ['size', '세변합(cm)', 'num', ''], ['type', '운임타입', 'text', ''], ['total', '부가합계', 'num', ''], ['supply', '공급가액', 'num', ''], ['deduct', '수수료 제외금액', 'num', ''], ['rate', '집화수수료율', 'pct', ''], ['fee', '집화수수료', 'num', ''], ['cost', '택배원가', 'num', '']]],
        'as' => ['label' => 'AS 단계', 'cols' => [['step', 'AS 구분', 'text', ''], ['detail', '세부 내역', 'text', ''], ['price', '기준단가', 'num', '']]],
    ];

    public const MAX_ROWS = 300;

    /** 화면용 정의. 원가 권한이 없으면 원가 칸을 뺌 */
    public static function describe(array $defs, bool $cost): array
    {
        $out = [];
        foreach ($defs as $key => $d) {
            if (!$cost && !empty($d['cost'])) {
                continue;
            }
            $cols = [];
            foreach ($d['cols'] as [$k, $label, $type, $flag]) {
                if ($cost || $flag !== 'cost') {
                    $cols[] = ['key' => $k, 'label' => $label, 'type' => $type, 'print' => $flag === 'print', 'cost' => $flag === 'cost'];
                }
            }
            $out[] = ['key' => $key, 'label' => $d['label'], 'cols' => $cols];
        }
        return $out;
    }

    /** @return string[] */
    public static function costKeys(array $def): array
    {
        return array_column(array_filter($def['cols'], fn($c) => $c[3] === 'cost'), 0);
    }

    /** 바꾼 머리글 정리: 있는 항목·칸만, 원래 이름과 같거나 빈 값은 뺌. {항목: {칸: 이름}} */
    public static function labels($in, bool $cost = true): array
    {
        $out = [];
        foreach (self::SECTIONS as $s => $def) {
            foreach ($def['cols'] as [$k, $label, , $flag]) {
                if (!$cost && $flag === 'cost') {
                    continue; // 원가 칸 이름은 원가 권한이 있을 때만
                }
                $v = is_array($in) && is_array($in[$s] ?? null) ? ($in[$s][$k] ?? null) : null;
                $v = is_string($v) ? mb_substr(trim($v), 0, 30) : '';
                if ($v !== '' && $v !== $label) {
                    $out[$s][$k] = $v;
                }
            }
        }
        return $out;
    }

    /** 한 줄 정리: 정의에 있는 칸만, 빈 값은 뺌. 모두 비었으면 [] */
    public static function clean(array $def, array $row, string $where): array
    {
        $out = [];
        foreach ($def['cols'] as [$k, $label, $type]) {
            $v = $row[$k] ?? null;
            if (!is_scalar($v) || is_bool($v)) {
                continue;
            }
            $v = trim((string)$v);
            if ($v === '') {
                continue;
            }
            $n = str_replace([',', ' '], '', $v);
            $isNum = (bool)preg_match('/^\d{1,11}(\.\d+)?$/', $n);
            if ($type === 'num' || $type === 'pct') {
                if (!$isNum) {
                    throw HttpException::validation(['items' => "$where: {$label}에는 0 이상의 숫자만 적을 수 있습니다. ({$v})"]);
                }
                $out[$k] = $n + 0;
            } elseif ($type === 'any' && $isNum) {
                $out[$k] = $n + 0;
            } elseif ($type === 'section') {
                if (!isset(self::SECTIONS[$v])) {
                    throw HttpException::validation(['items' => "$where: 항목을 고르세요."]);
                }
                $out[$k] = $v;
            } else {
                $out[$k] = mb_substr($v, 0, 300);
            }
        }
        return $out;
    }
}
