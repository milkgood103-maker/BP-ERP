<?php
declare(strict_types=1);

namespace App\Modules\Inout;

/**
 * 구글 캘린더 일정 제목 → 입출고 칸 (DB 없음). 확실한 것만 읽고, 모르는 것은 비워 사람이 고르게 함.
 * 예: "/ 가나상사 / A4용지 / 4plt" · "오후1시 다라물산(40ft)" · "/ 마바뮤직 / 40피트 컨 / 전자피아노" · "AB26-154-01 소파"
 */
class Title
{
    /** 제목에서 읽는 칸 */
    public const FIELDS = ['customer_name', 'item', 'unit', 'spec', 'pallets', 'boxes', 'handling'];

    /** @param string[] $known 이미 쓰는 고객사 이름 */
    public static function parse(string $title, array $known = [], ?string $customer = null): array
    {
        $out = ['time' => null, 'kind' => null] + array_fill_keys(self::FIELDS, null);
        $s = trim(preg_replace('/\s+/u', ' ', $title));
        $in = mb_strpos($s, '입고') !== false;
        if (!$in && mb_strpos($s, '출고') !== false) {
            $out['kind'] = 'out';
        } elseif ($in && mb_strpos($s, '출고') === false) {
            $out['kind'] = 'in';
        }
        $take = function (string $re) use (&$s): ?array {
            if (!preg_match($re, $s, $m)) {
                return null;
            }
            $s = preg_replace($re, ' ', $s, 1);
            return $m;
        };
        if ($m = $take('/(오전|오후)\s*(\d{1,2})\s*시(?!간)\s*(?:(\d{1,2})\s*분|(반))?\s*(?:이전|까지|경)?\s*(?:도?착)?/u')) {
            $h = (int)$m[2];
            if ($h >= 1 && $h <= 12) {
                $min = ($m[4] ?? '') !== '' ? 30 : (int)($m[3] ?? 0);
                $out['time'] = $min < 60 ? sprintf('%02d:%02d', $h % 12 + ($m[1] === '오후' ? 12 : 0), $min) : null;
            }
        }
        // 컨테이너 피트 → 차량 톤수 차례로 봄
        if ($m = $take('/(?<!\d)(20|40|45)\s*(?:ft|feet|피트|\')\s*(hc|hq|하이큐브)?\s*(?:컨테이너|컨(?![가-힣]))?/iu')) {
            $out['unit'] = 'container';
            $out['spec'] = $m[1] . 'ft' . (($m[2] ?? '') !== '' ? ' HC' : '');
        } elseif ($take('/컨테이너|(?<![가-힣])컨(?![가-힣])/u')) {
            $out['unit'] = 'container';
        } elseif ($m = $take('/(?<![\d.])(\d{1,2}(?:\.\d)?)\s*(?:톤(?:축)?|t(?![a-z]))/iu')) {
            $out['unit'] = 'truck';
            $out['spec'] = $m[1] . '톤';
        } elseif ($m = $take('/다마스|라보/u')) {
            $out['unit'] = 'truck';
            $out['spec'] = $m[0];
        }
        if ($m = $take('/(\d{1,3})\s*(?:plts?|pallets?|파렛트|파레트|팔레트|팔렛트)(?![a-z])/iu')) {
            $out['pallets'] = (int)$m[1];
        }
        if ($m = $take('/(?<!\d)(\d{1,3}(?:,\d{3})+|\d{1,7})\s*(?:box(?:es)?|박스)(?![a-z])/iu')) {
            $out['boxes'] = (int)str_replace(',', '', $m[1]);
        }
        if ($take('/수작업/u')) {
            $out['handling'] = 'hand';
        } elseif ($take('/파렛트|파레트|팔레트|팔렛트|지게차/u')) {
            $out['handling'] = 'lift';
        }
        $s = trim(preg_replace('/입고|출고|(?<![가-힣])[상하]차/u', ' ', $s));

        $parts = array_values(array_filter(array_map(fn($p) => trim(preg_replace('/\s+/u', ' ', $p), " ,.-·:"), preg_split('/[\/\[\]_()]+/u', $s)), fn($p) => $p !== ''));
        // 이미 쓰는 고객사 이름이 있으면 그것 (긴 이름 먼저: "가나"와 "가나상사"가 함께 있을 때)
        usort($known, fn($a, $b) => mb_strlen($b) <=> mb_strlen($a));
        foreach ($known as $name) {
            $k = self::plain($name);
            foreach (mb_strlen($k) < 2 ? [] : $parts as $i => $p) {
                if (self::plain($p) === $k || preg_match('/^' . preg_quote($name, '/') . '(?![가-힣A-Za-z0-9])/iu', $p)) {
                    $out['customer_name'] = $name;
                    $parts[$i] = self::plain($p) === $k ? '' : trim(mb_substr($p, mb_strlen($name)));
                    break 2;
                }
            }
        }
        $parts = array_values(array_filter($parts, fn($p) => $p !== ''));
        if ($out['customer_name'] === null) {
            // 발주번호로 시작하는 제목에는 고객사가 없음. 그 밖에 "/"·"[ ]"·"( )"로 나눈 제목은 맨 앞이 고객사
            $first = $parts[0] ?? '';
            $split = preg_match('/^\s*[\/\[]/u', $title) || count($parts) > 1;
            if ($customer !== null) {
                $out['customer_name'] = $customer;
            } elseif ($split && $first !== '' && !preg_match('/\d{2,}-\d+|^\d/', $first)) {
                $out['customer_name'] = mb_substr(array_shift($parts), 0, 100);
            }
        }
        $item = implode(' · ', $parts);
        $out['item'] = $item === '' ? null : mb_substr($item, 0, 200);
        return $out;
    }

    public static function plain(?string $s): string
    {
        return preg_replace('/\(주\)|㈜|주식회사|\s+/u', '', mb_strtolower((string)$s));
    }
}
