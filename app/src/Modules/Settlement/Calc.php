<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

/**
 * 협력사 정산본 한 줄을 계약 단가와 비교 (DB 를 쓰지 않는 계산만).
 * 규칙은 사용자 엑셀 "정산관리" 시트와 같음:
 *   청구율(주문유형·상태 → 계약 청구율)과 품목 단가(품목·권역 → 계약 단가)를 따로 찾아 따로 비교
 *   합계 = 수량 × 청구율 × 단가 + 추가비,  권역 = 주소 앞 글자,  손익 = 받는 금액 − 주는 금액
 * 단계(level): 0 = 계약사(고객사 단가), 1~4 = 1~4차 협력사
 *
 * 계약 모양: ['id', 'chains' => {항목: {structure, tiers[]}}, 'items' => {항목: [{data, subs}]}, 'contract_name']
 */
class Calc
{
    /** 정산 항목 → 단가로 더하는 칸 */
    private const UNIT = ['parcel' => ['fee', 'work', 'pack'], 'handling' => ['price'], 'storage' => ['price'], 'transport' => ['price']];
    /** 정산본의 추가비 칸 => 이름. 양중비·사다리차 등은 계약의 "양중비외 실비"와 비교 */
    public const EXTRAS = ['ladder' => '사다리차', 'lift' => '양중비', 'lower' => '내림서비스', 'toll' => '통행료', 'region_fee' => '권역비', 'bs' => 'BS비용', 'other' => '기타비용'];
    private const EXTRA_WORDS = ['ladder' => '사다리', 'lift' => '양중', 'lower' => '내림', 'toll' => '통행료', 'region_fee' => '권역', 'bs' => 'bs', 'other' => '기타'];
    public const REGIONS = ['metro' => '수도권', 'local' => '지방권', 'jeju' => '제주권'];
    /** 엑셀 "등록구분/배송구분 표준화". 앞에서부터 먼저 맞는 것 */
    private const ORDER_STD = ['/교환.*(반품|회수)/u' => '교환회수', '/교환/u' => '교환배송', '/반품|회수/u' => '회수', '/a\/?s/iu' => 'AS', '/택배/u' => '택배', '/설치|일반|직배|지정|시공|배송|정상|신규/u' => '설치'];
    private const STATUS_STD = ['/취소완료|취소\/보류/u' => '취소완료', '/출발전/u' => '출발전취소', '/시공전회수|출발후/u' => '출발후취소', '/시공후회수|개봉후회수|설치후회수/u' => '설치후회수', '/현장회수/u' => '현장회수', '/기타/u' => '기타완료', '/완료|배송|현장보관|^\s*회수\s*$/u' => '배송완료'];

    /** 업체 이름 비교용: 대소문자·띄어쓰기·(주) 무시 */
    public static function plain(?string $s): string
    {
        return preg_replace('/\(주\)|㈜|주식회사|\s+/u', '', mb_strtolower((string)$s));
    }

    /** 글자 비교용: 띄어쓰기·대소문자 무시 */
    public static function squash($s): string
    {
        return preg_replace('/\s+/u', '', mb_strtolower((string)$s));
    }

    public static function region(?string $address): ?string
    {
        $a = trim((string)$address);
        if ($a === '') {
            return null;
        }
        $two = mb_substr($a, 0, 2);
        return in_array($two, ['서울', '경기', '인천'], true) ? 'metro' : ($two === '제주' ? 'jeju' : 'local');
    }

    /** 주문유형·주문상태 → [등록구분, 배송구분] 표준 이름. 빈칸은 설치·배송완료로 보고, 모르는 이름은 null(미등록) @return array<?string> */
    public static function delivery(array $row): array
    {
        $find = function (array $rules, string $v, string $default) {
            foreach ($rules as $re => $name) {
                if (preg_match($re, $v)) {
                    return $name;
                }
            }
            return trim($v) === '' ? $default : null;
        };
        return [$find(self::ORDER_STD, (string)($row['order_type'] ?? ''), '설치'), $find(self::STATUS_STD, (string)($row['status'] ?? ''), '배송완료')];
    }

    /** k차 협력사에게 주는 업체의 단계. 동급 a-b 는 모두 a차 바로 위 업체가 줌 (contracts.js payer 와 같음) */
    public static function payer(string $structure, int $k): int
    {
        return preg_match('/^(\d)-(\d)$/', $structure, $m) && $k >= (int)$m[1] && $k <= (int)$m[2] ? (int)$m[1] - 1 : $k - 1;
    }

    /** 계약사에서 이 협력사까지 돈이 내려가는 단계. 예) 2-4차 동급의 4차 → [0, 1, 4] */
    public static function path(string $structure, int $k): array
    {
        $out = [$k];
        while ($k > 0) {
            array_unshift($out, $k = self::payer($structure, $k));
        }
        return $out;
    }

    /** 이 항목의 협력사 이름 목록 (0 = 계약사) @return string[] */
    public static function names(array $contract, string $section): array
    {
        return array_merge([$contract['contract_name']], $contract['chains'][$section]['tiers'] ?? []);
    }

    /** 협력사의 단계. 계약 구조에 없으면 null */
    public static function level(array $contract, string $section, string $partner): ?int
    {
        foreach (self::names($contract, $section) as $i => $n) {
            if ($i > 0 && self::plain($n) === self::plain($partner)) {
                return $i;
            }
        }
        return null;
    }

    /** 품목을 계약 줄과 이을 때의 열쇠 (settlement_maps.src) */
    public static function source(string $section, array $row): string
    {
        $keys = ['install' => ['item_code', 'item', 'type'], 'transport' => ['from', 'to', 'ton'], 'handling' => ['kind', 'load', 'size', 'item'], 'parcel' => ['item', 'size'], 'storage' => ['center', 'item'], 'etc' => ['item']][$section];
        return implode(' | ', array_filter(array_map(fn($k) => trim((string)($row[$k] ?? '')), $keys), 'strlen'));
    }

    /** 계약 단가 줄의 이름표. 계약이 새로 바뀌어도 같은 줄을 찾게 번호 대신 내용으로 기억 */
    public static function label(string $section, array $data): string
    {
        $keys = ['install' => ['settle', 'item', 'spec', 'set', 'ship', 'grade'], 'transport' => ['dest', 'address', 'ton', 'trip'], 'handling' => ['load', 'basis'], 'storage' => ['center', 'basis', 'apply'], 'parcel' => ['item', 'size'], 'delivery' => ['kind', 'apply'], 'extra' => ['kind', 'item', 'floor']][$section] ?? [];
        $out = [];
        foreach ($keys as $k) {
            $v = trim((string)($data[$k] ?? ''));
            // 정산등급은 처음에 "품목명 + 규격"으로 들어가므로 되풀이하지 않음
            if ($v !== '' && !($section === 'install' && in_array($k, ['item', 'spec'], true) && isset($out['settle']) && str_contains(self::squash($out['settle']), self::squash($v)))) {
                $out[$k] = $v;
            }
        }
        return implode(' · ', $out);
    }

    /** 화면에 보이는 이름표: 정산등급이 있으면 품목명·규격은 뺌 (12-22 사용자 "전자피아노는 빼") */
    public static function short(string $section, array $data): string
    {
        return self::label($section, $section === 'install' && trim((string)($data['settle'] ?? '')) !== '' ? array_diff_key($data, ['item' => 1, 'spec' => 1]) : $data);
    }

    /** 이어 둔 것 → 없으면 글자가 똑같은 줄 하나. @return array|null 계약 단가 줄 */
    public static function match(string $section, array $row, array $items, ?string $target): ?array
    {
        if ($target !== null) {
            foreach ($items as $it) {
                if (self::label($section, $it['data']) === $target) {
                    return $it;
                }
            }
        }
        $eq = fn($a, $b) => self::squash($a) !== '' && self::squash($a) === self::squash($b);
        if ($section === 'storage') { // 그 센터의 단가 줄이 먼저, 없으면 센터를 적지 않은 줄
            $mine = array_filter($items, fn($it) => $eq($it['data']['center'] ?? '', $row['center'] ?? ''));
            $items = array_values($mine ?: array_filter($items, fn($it) => self::squash($it['data']['center'] ?? '') === ''));
        }
        $hits = [];
        foreach ($items as $it) {
            $d = $it['data'];
            $names = [$d['settle'] ?? '', $d['item'] ?? '', ($d['item'] ?? '') . ($d['spec'] ?? '')];
            $rank = null;
            if ($section === 'install') {
                foreach (['item', 'item_code', 'type'] as $n => $k) { // 품목명이 똑같은 줄이 유형만 같은 줄보다 먼저
                    foreach ($names as $name) {
                        if ($eq($row[$k] ?? '', $name)) {
                            $rank = min($rank ?? 9, $n);
                        }
                    }
                }
            } elseif ($section === 'transport') {
                $ok = $eq($row['to'] ?? '', $d['dest'] ?? '') && self::ton($row['ton'] ?? '') !== '' && self::ton($row['ton'] ?? '') === self::ton($d['ton'] ?? '');
                $rank = $ok ? 0 : null;
            } elseif ($section === 'handling') {
                $words = array_filter([$row['load'] ?? '', $row['size'] ?? '', $row['kind'] ?? ''], fn($x) => trim((string)$x) !== '');
                $in = fn($v) => (bool)array_filter($words, fn($w) => $eq($w, $v));
                $rank = $in($d['load'] ?? '') && $in($d['basis'] ?? '') ? 0 : ($in($d['basis'] ?? '') ? 1 : null);
            } elseif ($section === 'parcel') {
                $rank = $eq($row['item'] ?? '', $d['item'] ?? '') && (!isset($d['size']) || $eq($row['size'] ?? '', $d['size'])) ? 0 : null;
            } elseif ($section === 'storage' && count($items) === 1) {
                $rank = 0;
            }
            if ($rank !== null) {
                $hits[$rank][] = $it;
            }
        }
        ksort($hits);
        $best = reset($hits);
        return $best && count($best) === 1 ? $best[0] : null; // 여러 줄이 맞으면 사람이 고름
    }

    private static function ton($v): string
    {
        return preg_match('/\d+(\.\d+)?/', (string)$v, $m) ? (string)(float)$m[0] : '';
    }

    /** 청구율 줄. 이어 둔 것 → 표준 이름이 같은 줄 @return array|null */
    public static function deliveryItem(array $std, array $items, ?string $target): ?array
    {
        foreach ($target !== null ? $items : [] as $it) {
            if (self::label('delivery', $it['data']) === $target) {
                return $it;
            }
        }
        if (in_array(null, $std, true)) {
            return null; // 표준 이름을 모르면 사람이 이음
        }
        [$order, $status] = array_map([self::class, 'squash'], $std);
        $hits = [];
        foreach ($items as $it) {
            $kind = self::squash($it['data']['kind'] ?? '');
            $apply = self::squash($it['data']['apply'] ?? '');
            // 엑셀 "정산등급_청구율": 배송완료면 등록구분 이름(설치·회수·교환배송 …), 아니면 배송구분 이름(출발후취소·설치후회수 …)
            $want = $status === '배송완료' ? $order : $status;
            if ($kind === $want && ($apply === '' || $apply === $order || $apply === $status)) {
                $hits[0][] = $it;
            } elseif ($kind === $order && $apply === $status) {
                $hits[1][] = $it;
            } elseif ($kind === $want) {
                $hits[2][] = $it;
            }
        }
        ksort($hits);
        $best = reset($hits);
        return $best && count($best) === 1 ? $best[0] : null;
    }

    /** 단계별 단가. 값이 하나도 없으면 null, '실비청구' 같은 글자는 'real' @return float|string|null */
    private static function price(array $item, array $keys, int $level)
    {
        $sum = null;
        foreach ($keys as $k) {
            $v = $level === 0 ? ($item['data'][$k] ?? null) : ($item['subs'][$k][$level - 1] ?? null);
            if (is_numeric($v)) {
                $sum = ($sum ?? 0) + (float)$v;
            } elseif (is_string($v) && $v !== '') {
                return 'real';
            }
        }
        return $sum;
    }

    /** 수량에 해당하는 곱: 보관은 엑셀 식대로 평수 × (추가 사용일이 있으면 일수/30, 천원 올림) */
    private static function amount(string $section, array $row, float $unit): float
    {
        if ($section === 'storage') {
            $area = (float)($row['qty'] ?? $row['stock'] ?? 1);
            $days = (float)($row['days'] ?? 0);
            return $days > 0 ? ceil(round($unit * $area * $days / 30, 4) / 1000) * 1000 : round($unit * $area, 2);
        }
        return $unit * (float)($row['qty'] ?? 1);
    }

    /** 금액 칸이 없는 정산본(재고 파일 등)의 줄: 비교할 청구 금액이 없어 계약 단가로 계산한 금액을 씀 */
    public static function noClaim(array $row): bool
    {
        return !empty($row['no_amount']) && !isset($row['amount']) && !isset($row['unit']);
    }

    /**
     * 재고 수량만 있는 보관비 줄의 청구 수량 (12-22 사용자, 엑셀 "보관비(월말)"과 같음):
     *   파렛트 수 = 재고 ÷ 품목의 1파렛트 적재량(올림), 청구 평수 = 파렛트 수 × 파렛트당 평수
     * 계약 사용기준이 PLT 면 파렛트 수, 개·박스면 재고 그대로, 그 밖은 평수로 봄.
     * 재고와 적재 기준으로 계산한 값이 먼저이고(12-22 사용자), 계산할 수 없을 때만 적혀 있는 qty 를 씀
     * @return array{qty:?float,unit:string,plt:?float,auto:bool}
     */
    public static function storageQty(array $row, array $item): array
    {
        $text = self::squash(($item['basis'] ?? '') . ($item['apply'] ?? ''));
        $area = str_contains($text, '평');
        $unit = !$area && preg_match('/plt|파렛|파레|팔레/u', $text) ? 'PLT' : (!$area && preg_match('/개(?!월)|ea|박스|box/u', $text) ? '개' : '평');
        $stock = $row['stock'] ?? null;
        $per = (float)($row['per_plt'] ?? 0);
        $plt = $stock === null ? null : ((float)$stock == 0.0 ? 0.0 : ($per > 0 ? ceil(round($stock / $per, 6)) : null));
        $auto = match (true) {
            $stock !== null && (float)$stock == 0.0 => 0,
            $unit === '개' => $stock,
            $unit === 'PLT' => $plt,
            default => $plt !== null && (float)($row['area'] ?? 0) > 0 ? round($plt * $row['area'], 3) : null,
        };
        $qty = $auto ?? $row['qty'] ?? null;
        return ['qty' => $qty === null ? null : (float)$qty, 'unit' => $unit, 'plt' => $plt, 'auto' => $auto !== null];
    }

    /** 협력사가 이 줄에 청구한 금액 (추가비 포함, 착불비 제외) */
    public static function claim(array $row): float
    {
        return round((float)($row['amount'] ?? 0) + array_sum(array_map(fn($k) => (float)($row[$k] ?? 0), array_keys(self::EXTRAS))), 2);
    }

    /**
     * 한 줄 비교.
     * @param array|null $contract 적용할 계약
     * @param callable $target fn(kind, section, src): ?string  이어 둔 계약 줄
     * @return array{claim:float,expected:?float,levels:array,issues:string[],...}
     */
    public static function row(string $section, array $row, string $partner, ?array $contract, callable $target): array
    {
        $noClaim = self::noClaim($row);
        $out = ['claim' => $noClaim ? null : self::claim($row), 'expected' => null, 'diff' => null, 'levels' => [], 'issues' => [], 'grade' => null, 'region' => null, 'unit' => null, 'rate' => null, 'rate_name' => null, 'std' => null, 'claim_unit' => $row['unit'] ?? null, 'claim_rate' => $row['rate'] ?? null, 'unit_diff' => null, 'rate_diff' => null, 'extras' => []];
        // 정산본 안에서 단가 × 수량 × 청구율이 금액과 맞는지
        if (isset($row['unit'], $row['amount'])) {
            $self = self::amount($section, $row, (float)$row['unit']) * (float)($row['rate'] ?? 1);
            if (abs($self - (float)$row['amount']) > 1) {
                $out['issues'][] = 'math';
            }
        }
        if ($section === 'install') {
            $out['region'] = $row['region'] ?? self::region($row['address'] ?? null);
        }
        if ($section === 'etc') {
            $out['issues'][] = 'etc'; // 비교할 계약 단가가 없는 항목은 사람이 확인
            return $out;
        }
        if (!$contract) {
            $out['issues'][] = 'contract';
            return $out;
        }
        $items = $contract['items'][$section] ?? [];
        $level = self::level($contract, $section, $partner);
        if ($level === null) {
            $out['issues'][] = 'chain';
            return $out;
        }
        $path = self::path($contract['chains'][$section]['structure'] ?? 'seq', $level);
        $names = self::names($contract, $section);
        $base = array_fill_keys($path, 0.0);
        $units = $extras = []; // 단계별 단가·추가비 (거래명세서·정산서의 내역)

        $hasBase = $noClaim || (float)($row['amount'] ?? 0) != 0.0 || isset($row['unit']);
        if ($hasBase || !array_filter(array_intersect_key($row, self::EXTRAS))) {
            // 보관료는 어느 센터의 재고인지 정해야 함 (12-22 사용자). 청구 금액이 있는 줄은 계약 단가가 센터별일 때만
            $noCenter = $section === 'storage' && self::squash($row['center'] ?? '') === '' && ($noClaim || array_filter($items, fn($it) => self::squash($it['data']['center'] ?? '') !== ''));
            if ($noCenter) {
                $out['issues'][] = 'center';
            }
            // 청구율과 품목 단가는 서로 기다리지 않고 따로 찾음. 한쪽을 못 찾아도 다른 쪽은 보여 줌
            $it = self::match($section, $row, $items, $target('item', $section, self::source($section, $row)));
            if ($it) {
                $out['grade'] = self::label($section, $it['data']);
            } elseif (!$noCenter) {
                $out['issues'][] = 'item';
            }
            if ($section === 'install' && !$out['region']) {
                $out['issues'][] = 'region';
            }
            $rates = $section === 'install' ? self::rates($contract, $row, $names, $path, $target, $out) : array_fill_keys($path, 1.0);
            if ($section === 'install') {
                $out['rate'] = $rates[$level];
                if ($out['rate'] !== null && isset($row['rate'])) {
                    $out['rate_diff'] = round((float)$row['rate'] - $out['rate'], 4);
                    if (abs($out['rate_diff']) >= 0.0005) {
                        $out['issues'][] = 'ratio';
                    }
                }
            }
            if (!$it || ($section === 'install' && !$out['region'])) {
                return $out;
            }
            if ($noClaim && $section === 'storage') {
                $q = self::storageQty($row, $it['data']);
                $out['qty'] = $row['qty'] = $q['qty'];
                $out['qty_unit'] = $q['unit'];
                $out['pallet'] = ['plt' => $q['plt'], 'per_plt' => $row['per_plt'] ?? null, 'area' => $row['area'] ?? null, 'auto' => $q['auto']];
                if ($row['qty'] === null || (isset($row['stock']) && !$q['auto'])) { // 재고가 있는데 적재 기준이 없으면 적힌 수량이 있어도 확인
                    $out['issues'][] = 'qty';
                }
            }
            $lost = $noClaim && $section === 'storage' && $row['qty'] === null;
            $keys = $section === 'install' ? [$out['region']] : self::UNIT[$section];
            foreach ($path as $k) {
                $p = self::price($it, $keys, $k);
                $units[$k] = $p === 'real' ? null : $p;
                if ($p === 'real') {
                    $base[$k] = $noClaim ? null : (float)($row['amount'] ?? 0); // 실비로 정한 단가는 청구 금액 그대로. 청구 금액이 없으면 모름
                } else {
                    $base[$k] = $p === null || $rates[$k] === null || $lost ? null : self::amount($section, $row, $p) * $rates[$k];
                }
                if ($k === $level) {
                    $out['unit'] = $p === 'real' ? null : $p;
                    if ($p === null || ($p === 'real' && $noClaim)) {
                        $out['issues'][] = 'price';
                    } elseif ($p !== 'real' && isset($row['unit']) && $section !== 'parcel') { // 택배비 단가는 운임만 적는 곳이 많아 합계로만 비교
                        $gap = round((float)$row['unit'] - $p, 2);
                        // 청구율 칸이 없는 양식은 단가에 청구율을 미리 곱해 적기도 함
                        $applied = !isset($row['rate']) && $rates[$k] !== null && abs((float)$row['unit'] - $p * $rates[$k]) < 1;
                        $out['unit_diff'] = $applied ? 0.0 : $gap;
                        if (!$applied && abs($gap) >= 1) {
                            $out['issues'][] = 'unit';
                        }
                    }
                }
            }
        }
        // 추가비: 협력사 금액과 같은 계약 줄을 찾음 (엑셀 "추가비등급"과 같은 방식)
        foreach (self::EXTRAS as $k => $name) {
            $v = (float)($row[$k] ?? 0);
            if ($v == 0.0) {
                continue;
            }
            $hit = self::extra($contract, $k, $v, $partner, $names, $path);
            $out['extras'][] = ['key' => $k, 'name' => $name, 'claim' => $v, 'found' => (bool)$hit, 'label' => $hit['label'] ?? null];
            if (!$hit) {
                $out['issues'][] = 'extra';
            }
            foreach ($path as $l) {
                $e = $hit ? $hit['levels'][$l] : null;
                $extras[$l][$k] = $e;
                $base[$l] = $base[$l] === null || $e === null ? null : $base[$l] + $e;
            }
        }
        $out['levels'] = array_map(fn($k) => ['level' => $k, 'name' => $names[$k], 'amount' => $base[$k] === null ? null : round($base[$k], 2),
            'unit' => $units[$k] ?? null, 'rate' => $section === 'install' ? ($rates[$k] ?? null) : null] + (isset($extras[$k]) ? ['extras' => $extras[$k]] : []), $path);
        $out['expected'] = $base[$level] === null ? null : round($base[$level], 2);
        if ($out['expected'] !== null && !$noClaim) {
            $out['diff'] = round($out['claim'] - $out['expected'], 2);
            if (abs($out['diff']) >= 1) {
                $out['issues'][] = 'diff';
            }
        }
        $out['issues'] = array_values(array_unique($out['issues']));
        return $out;
    }

    /** 단계별 청구율. 정상 배송인데 계약에 청구율 항목이 없으면 100% */
    private static function rates(array $contract, array $row, array $names, array $path, callable $target, array &$out): array
    {
        $std = self::delivery($row);
        $src = trim(($row['order_type'] ?? '') . ' | ' . ($row['status'] ?? ''), ' |');
        $it = self::deliveryItem($std, $contract['items']['delivery'] ?? [], $target('delivery', 'delivery', $src));
        $out['std'] = $std;
        $out['rate_name'] = $it ? self::label('delivery', $it['data']) : null;
        if (!$it) {
            if ($std === ['설치', '배송완료']) {
                return array_fill_keys($path, 1.0);
            }
            $out['issues'][] = 'rate';
            return array_fill_keys($path, null);
        }
        $rates = [];
        foreach ($path as $k) {
            $l = $k === 0 ? 0 : self::level($contract, 'delivery', $names[$k]);
            $p = $l === null ? null : self::price($it, ['pct'], $l);
            $rates[$k] = is_float($p) ? $p / 100 : null;
        }
        if ($rates[end($path)] === null) {
            $out['issues'][] = 'rate';
        }
        return $rates;
    }

    /** 추가비가 계약의 실비 줄과 맞는지 (층당 추가비는 여러 층까지) @return array{label:string,levels:array}|null */
    private static function extra(array $contract, string $key, float $v, string $partner, array $names, array $path): ?array
    {
        $mine = self::level($contract, 'extra', $partner);
        if ($mine === null) {
            return null;
        }
        $at = [];
        foreach ($path as $k) {
            $at[$k] = $k === 0 ? 0 : self::level($contract, 'extra', $names[$k]);
        }
        $real = null;
        foreach ($contract['items']['extra'] ?? [] as $it) {
            $text = self::squash(($it['data']['kind'] ?? '') . ($it['data']['item'] ?? ''));
            $lower = $key === 'lower' && self::price($it, ['removal'], $mine) !== null; // 내림서비스는 별도 칸에 적기도 함
            if (!$lower && !str_contains($text, self::EXTRA_WORDS[$key])) {
                continue;
            }
            $cols = $lower ? ['removal'] : ['price'];
            $p = self::price($it, $cols, $mine);
            if ($p === 'real') {
                $real ??= ['label' => self::label('extra', $it['data']) . ' (실비)', 'levels' => array_fill_keys($path, $v)];
                continue;
            }
            $step = $lower ? null : self::price($it, ['per_floor'], $mine);
            for ($n = 0; $p !== null && $n <= (is_float($step) && $step > 0 ? 30 : 0); $n++) {
                if (abs($p + $n * (float)$step - $v) >= 1) {
                    continue;
                }
                $levels = [];
                foreach ($path as $k) {
                    $x = $at[$k] === null ? null : self::price($it, $cols, $at[$k]);
                    $s = $n && $at[$k] !== null ? self::price($it, ['per_floor'], $at[$k]) : 0.0;
                    $levels[$k] = is_float($x) && is_float($s) ? $x + $n * $s : ($x === 'real' ? $v : null);
                }
                return ['label' => self::label('extra', $it['data']) . ($n ? " +{$n}층" : ''), 'levels' => $levels];
            }
        }
        return $real;
    }

    /** 확정 금액: 오차 처리 방법대로. 아직 처리하지 않은 오차 줄은 null */
    public static function settled(array $calc, ?string $resolve): ?float
    {
        return match ($resolve) {
            'claim' => $calc['claim'],
            'contract' => $calc['expected'],
            'exclude' => 0.0,
            default => $calc['issues'] ? null : $calc['claim'] ?? $calc['expected'], // 청구 금액이 없는 줄은 계약 단가로
        };
    }

    /** 공급가·부가세·합계. 착불비(현금수금)는 부가세가 든 금액이라 1.1 로 나눠 뺌 (정산본 거래명세표와 같은 식) */
    public static function totals(float $sum, float $cod): array
    {
        $supply = round($sum - $cod / 1.1);
        $vat = round($supply * 0.1);
        return ['supply' => $supply, 'vat' => $vat, 'total' => $supply + $vat];
    }
}
