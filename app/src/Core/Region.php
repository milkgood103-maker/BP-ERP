<?php
declare(strict_types=1);

namespace App\Core;

/**
 * 한국 주소 → 시도 / 시군구 / 읍면동
 *  "경기도 용인시 처인구 백암면 백암리 123" → [경기, 용인시 처인구, 백암면]
 *  "서울특별시 강서구 마곡동 760"           → [서울, 강서구, 마곡동]
 *  "세종특별자치시 조치원읍 ..."            → [세종, '', 조치원읍]
 * 시도는 카카오(다음) 우편번호 서비스와 같은 짧은 이름으로 맞춤.
 */
class Region
{
    public const SIDO = [
        '서울' => ['서울특별시', '서울시', '서울'],
        '부산' => ['부산광역시', '부산시', '부산'],
        '대구' => ['대구광역시', '대구시', '대구'],
        '인천' => ['인천광역시', '인천시', '인천'],
        '광주' => ['광주광역시', '광주'],
        '대전' => ['대전광역시', '대전시', '대전'],
        '울산' => ['울산광역시', '울산시', '울산'],
        '세종' => ['세종특별자치시', '세종시', '세종'],
        '경기' => ['경기도', '경기'],
        '강원' => ['강원특별자치도', '강원도', '강원'],
        '충북' => ['충청북도', '충북'],
        '충남' => ['충청남도', '충남'],
        '전북' => ['전북특별자치도', '전라북도', '전북'],
        '전남' => ['전라남도', '전남'],
        '경북' => ['경상북도', '경북'],
        '경남' => ['경상남도', '경남'],
        '제주' => ['제주특별자치도', '제주도', '제주'],
    ];

    /** 광주광역시였던 구 (통합특별시 주소에서 광주/전남을 가르는 기준) */
    public const GWANGJU_GU = ['동구', '서구', '남구', '북구', '광산구'];

    /**
     * 시도 이름 → 짧은 이름. 광주·전남 통합특별시(예: "전남광주통합특별시")는 단가표·주소구분이 광주/전남으로 되어 있어
     * 시군구로 갈라 맞춤: 광주의 5개 구면 광주, 나머지는 전남
     */
    public static function sido(?string $s, ?string $sigungu = null): ?string
    {
        $s = trim((string)$s);
        if ($s === '') {
            return null;
        }
        if (self::isMergedGwangju($s)) {
            $first = preg_split('/\s+/u', trim((string)$sigungu))[0] ?? '';
            return in_array($first, self::GWANGJU_GU, true) ? '광주' : ($first === '' ? null : '전남');
        }
        foreach (self::SIDO as $short => $names) {
            if (in_array($s, $names, true)) {
                return $short;
            }
        }
        return null;
    }

    /** 광주·전남 통합 시도 이름인지 ("전남광주통합특별시", "광주전남통합특별시" 등) */
    public static function isMergedGwangju(string $s): bool
    {
        return (bool)preg_match('/^(전남광주|광주전남)[가-힣]*특별시$/u', $s);
    }

    /** @return array{0:?string,1:?string,2:?string} */
    public static function parse(?string $address): array
    {
        $tokens = preg_split('/\s+/u', trim(preg_replace('/[(),]/u', ' ', (string)$address)));
        $tokens = array_values(array_filter($tokens, 'strlen'));
        if (!$tokens) {
            return [null, null, null];
        }
        $sido = self::sido($tokens[0], $tokens[1] ?? null);
        $i = $sido ? 1 : 0;
        // 광주는 광주광역시와 경기 광주시가 겹침: "광주시"는 경기로
        if (!$sido && preg_match('/^광주시$/u', $tokens[0])) {
            $sido = '경기';
        }
        $sigungu = [];
        while (isset($tokens[$i]) && count($sigungu) < 2 && preg_match('/(시|군|구)$/u', $tokens[$i])) {
            $sigungu[] = $tokens[$i++];
        }
        $dong = null;
        if (isset($tokens[$i]) && preg_match('/(읍|면|동|가|\d가)$/u', $tokens[$i]) && !preg_match('/(로|길)$/u', $tokens[$i])) {
            $dong = $tokens[$i];
        }
        return [$sido, $sigungu ? implode(' ', $sigungu) : null, $dong];
    }

    /** 같은 주소인지 비교용 열쇠: 시도 이름을 짧게 맞추고 괄호(건물명)·띄어쓰기·쉼표를 뺌. 예: "서울특별시 송파구 송파대로 55 (서울복합물류)" = "서울 송파구 송파대로55" */
    public static function addressKey(?string $address): string
    {
        $a = trim(preg_replace('/\([^)]*\)/u', ' ', (string)$address));
        $tokens = preg_split('/\s+/u', $a, 2);
        if ($tokens && ($short = self::sido($tokens[0], $tokens[1] ?? null))) {
            $a = $short . ' ' . ($tokens[1] ?? '');
        }
        return preg_replace('/[\s,]+/u', '', $a);
    }

    public static function label(?string $sido, ?string $sigungu, ?string $dong): string
    {
        $parts = array_filter([$sido, $sigungu, $dong]);
        return $parts ? implode(' ', $parts) : '전국';
    }
}
