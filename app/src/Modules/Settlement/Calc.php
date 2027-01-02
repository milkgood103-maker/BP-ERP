<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

/**
 * 원자료 한 줄로 고객사와 1~5차 협력사의 정산 금액을 계약대로 계산 (DB 를 쓰지 않는 계산만).
 * 협력사가 준 파일은 원자료일 뿐 (12-22 사용자). 금액은 모두 계약에서 나오고, 파일에 적힌 금액은 참고로만 대조함.
 * 규칙은 사용자 엑셀 "정산관리" 시트와 같음:
 *   청구율(주문유형·상태 → 계약 청구율)과 품목 단가(품목·권역 → 계약 단가)를 따로 찾음
 *   합계 = 수량 × 청구율 × 단가 + 추가비,  권역 = 주소 앞 글자,  손익 = 받는 금액 − 주는 금액
 * 단계(level): 0 = 계약사(고객사 단가), 1~5 = 1~5차 협력사. 동급 단계는 실제로 일한 한 곳만 받음 (엑셀 "정산데이터"와 같음)
 *
 * 계약 모양: ['id', 'chains' => {항목: {structure, tiers[]}}, 'items' => {항목: [{data, subs}]}, 'contract_name']
 */
class Calc
{
    /** 정산 항목 → 단가로 더하는 칸 */
    private const UNIT = ['parcel' => ['fee', 'work', 'pack'], 'handling' => ['price'], 'storage' => ['price'], 'transport' => ['price']];
    /** 정산 카테고리 → 계약 항목이 다른 것: 반품비는 계약의 택배비, 도급비는 기타처럼 계약 단가가 없음 */
    private const BASE = ['return' => 'parcel', 'labor' => 'etc'];
    /** 정산본의 추가비 칸 => 이름. 양중비·사다리차 등은 계약의 "양중비외 실비"와 비교 */
    public const EXTRAS = ['ladder' => '사다리차', 'lift' => '양중비', 'lower' => '내림서비스', 'toll' => '통행료', 'region_fee' => '권역비', 'bs' => 'BS비용', 'other' => '기타비용'];
    /** 정산에서 쓰는 추가비 종류 (12-24 사용자 "계단배송비 사다리차 통행료 내림서비스 카테고리로 해"). 양중비는 계단배송비. 나머지 열의 금액은 미분류로 보여 주고 이 가운데 하나로 정함 */
    public const EXTRA_CATS = ['lift' => '계단배송비', 'ladder' => '사다리차', 'toll' => '통행료', 'lower' => '내림서비스'];
    /** 택배비의 추가비 종류: 제주·도서 추가 운임처럼 정산단가에 들지 않는 금액 (12-24 사용자 "정산단가와 기타비용을 나누었으면") */
    public const PARCEL_CATS = ['other' => '기타비용'];
    private const EXTRA_WORDS = ['ladder' => '사다리', 'lift' => '양중|계단', 'lower' => '내림', 'toll' => '통행료', 'region_fee' => '권역', 'bs' => 'bs', 'other' => '기타'];
    /** 같은 단가 항목을 다시 나누는 계약 칸 (설치비·택배비). 품목이 아니라 주문마다 다르므로 품목 연결과 따로 정함 (12-24 사용자) */
    public const SPLITS = ['set' => '세트구분', 'ship' => '배송구분', 'grade' => '등급구분'];
    /** 구분을 적은 말을 찾아볼 원자료의 칸 */
    public const WORD_FIELDS = ['recipient' => '고객명', 'msg' => '배송메세지', 'memo' => '기사메모', 'note' => '비고', 'item' => '품목명'];
    /** 계약에서 "특별한 구분 없음"을 뜻하는 말. 빈칸이 먼저 */
    private const NO_MEMO = '이 정산에 배송메세지·기사메모가 저장되어 있지 않음';
    private const SPEC_SHIP = ['설치', '일반설치', '설치배송', '일반배송', '단순배송', '문앞배송', '택배배송'];
    private const NORMAL = ['', '설치', '일반', '일반설치', '설치배송', '일반배송'];
    public const REGIONS = ['metro' => '수도권', 'local' => '지방권', 'jeju' => '제주권'];
    /** 엑셀 "등록구분/배송구분 표준화". 앞에서부터 먼저 맞는 것 */
    private const ORDER_STD = ['/교환.*(반품|회수)/u' => '교환회수', '/교환/u' => '교환배송', '/반품|회수/u' => '회수', '/a\/?s/iu' => 'AS', '/택배/u' => '택배', '/설치|일반|직배|지정|시공|배송|정상|신규/u' => '설치'];
    private const STATUS_STD = ['/취소완료|취소\/보류/u' => '취소완료', '/출발전/u' => '출발전취소', '/시공전회수|출발후/u' => '출발후취소', '/시공후회수|개봉후회수|설치후회수/u' => '설치후회수', '/현장회수/u' => '현장회수', '/기타/u' => '기타완료', '/완료|배송|현장보관|^\s*회수\s*$/u' => '배송완료'];

    public static function base(string $section): string
    {
        return self::BASE[$section] ?? $section;
    }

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

    /** 이 항목의 정산구조와 협력사. 계약에 항목이 없는 기타·도급비는 협력사가 가장 많은 항목의 구조를 따름 @return array{structure?:string,tiers?:string[]} */
    public static function chain(array $contract, string $section): array
    {
        $own = $contract['chains'][$section] ?? null;
        if ($own || $section !== 'etc') {
            return $own ?? [];
        }
        $all = array_diff_key($contract['chains'], ['delivery' => 1, 'extra' => 1]);
        usort($all, fn($a, $b) => count($b['tiers']) <=> count($a['tiers']));
        return $all[0] ?? [];
    }

    /** 이 항목의 협력사 이름 목록 (0 = 계약사) @return string[] */
    public static function names(array $contract, string $section): array
    {
        return array_merge([$contract['contract_name']], self::chain($contract, $section)['tiers'] ?? []);
    }

    /** 동급이라 한 곳만 일하는 단계들. 동급이 아니면 빈 배열 @return int[] */
    public static function peers(array $chain): array
    {
        $n = count($chain['tiers'] ?? []);
        $list = preg_match('/^(\d)-(\d)$/', $chain['structure'] ?? '', $m) ? array_values(array_filter(range((int)$m[1], (int)$m[2]), fn($k) => $k <= $n)) : [];
        return count($list) > 1 ? $list : [];
    }

    /** 택배 운송장번호 1234-5678-9012 → 123456789012 (12-24 사용자: 롯데택배는 하이픈을 빼고). 전에 올린 줄도 같은 번호로 보고 하이픈 없이 보여 줌. 050 안심번호는 그대로 */
    public static function waybill(string $section, ?string $no): ?string
    {
        return $no !== null && self::base($section) === 'parcel' && preg_match('/^(?!050)\d{4}([- ])\d{4}\1\d{4}$/', $no) ? preg_replace('/\D/', '', $no) : $no;
    }

    /** 저장된 모양이 다를 수 있는 같은 운송장번호 [하이픈 없이, 하이픈 넣어] */
    public static function waybillForms(string $no): array
    {
        $plain = self::waybill('parcel', $no);
        return preg_match('/^(\d{4})(\d{4})(\d{4})$/', $plain, $m) ? [$plain, "$m[1]-$m[2]-$m[3]"] : [$no];
    }

    /**
     * 이 주문의 돈이 내려가는 단계. 동급이면 일한 업체를 정해야 함: 사람이 고른 업체 → 원자료를 준 업체로 앎 → 모르면 null
     * 예) 1-2차 동급에 3차가 있으면 2차가 일할 때만 3차까지 내려감
     */
    public static function route(array $contract, string $section, ?string $worker, ?string $sender): ?array
    {
        $chain = self::chain($contract, $section);
        $n = count($chain['tiers'] ?? []);
        $peers = self::peers($chain);
        if (!$peers) {
            return range(0, $n);
        }
        $last = end($peers);
        $w = trim((string)$worker) === '' ? null : self::level($contract, $section, $worker);
        if (!in_array($w, $peers, true)) {
            $s = trim((string)$sender) === '' ? null : self::level($contract, $section, $sender);
            $w = $s !== null && $s > $last ? $last : $s;
        }
        if (!in_array($w, $peers, true)) {
            return null;
        }
        return array_merge(range(0, $peers[0] - 1), [$w], $w === $last && $n > $last ? range($last + 1, $n) : []);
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

    /** 품목을 계약 줄과 이을 때의 열쇠 (settlement_maps.src). 롯데택배는 크기 숫자 대신 운임타입. asIs = 파일에 적힌 그대로 */
    public static function source(string $section, array $row, bool $asIs = false): string
    {
        $return = $section === 'return' ? '반품' : ''; // 반품비는 같은 품목이어도 택배비와 다른 계약 줄일 수 있음
        $section = self::base($section);
        if ($section === 'parcel' && isset($row['shop'])) { // 구글 시트에서 온 줄: 품목명마다 정산등급 하나 (반품도 같은 단가)
            return $row['shop'] . ' | ' . ($row['item'] ?? '');
        }
        if (!$asIs && $section === 'parcel' && !empty($row['by_type']) && ($type = self::rowType($row)) !== null) { // 운임타입으로 매칭하는 고객사는 품목번호·택배사로 나누지 않음 (12-24 사용자 "운임타입만 가져와")
            return ($return !== '' ? "$return | " : '') . $type;
        }
        $keys = ['install' => ['item_code', 'item', 'type'], 'transport' => ['from', 'via', 'to', 'ton'], 'handling' => ['kind', 'load', 'size', 'item'], 'parcel' => ['item', 'size'], 'storage' => ['center', 'item'], 'etc' => ['item']][$section];
        if ($section === 'parcel' && isset($row['carrier'])) { // 택배사 정산서: 품목은 상품명이라 제각각이고, 운임은 택배사의 크기 타입으로 정해짐. 타입이 없으면 품목
            $keys = isset($row['size']) ? ['carrier', 'size'] : ['carrier', 'item'];
            $row['size'] = ($asIs ? null : self::parcelType($row['carrier'], $row['size'] ?? null)['type'] ?? null) ?? $row['size'] ?? null;
        }
        return implode(' | ', array_filter(array_merge([$return], array_map(fn($k) => trim((string)($row[$k] ?? '')), $keys)), 'strlen'));
    }

    /** 이 카테고리에서 고를 수 있는 추가비 종류 @return array<string,string> */
    public static function cats(string $section): array
    {
        return self::base($section) === 'parcel' ? self::PARCEL_CATS + self::EXTRA_CATS : self::EXTRA_CATS;
    }

    /** 계약의 "택배비 추가비용" 행의 정산등급 (협력사 청구 금액 claim = 기타비용 부가합계가 적힌 행. v275 까지는 정산등급이나 품목명에 "기타비용"이 든 행). 아니면 null */
    public static function feeName(array $data): ?string
    {
        if (is_numeric($data['claim'] ?? null)) {
            $name = trim((string)(trim((string)($data['settle'] ?? '')) !== '' ? $data['settle'] : $data['item'] ?? ''));
            return $name !== '' ? $name : '기타비용 ' . number_format((float)$data['claim']);
        }
        foreach (['settle', 'item'] as $k) {
            if (str_contains(self::squash($data[$k] ?? ''), '기타비용')) {
                return trim((string)(trim((string)($data['settle'] ?? '')) !== '' ? $data['settle'] : $data['item']));
            }
        }
        return null;
    }

    /**
     * 택배비의 기타비용을 계약의 기타비용 줄과 매칭 (12-24 사용자 "이것도 정산등급을 설정해서 매칭"). 단계별 금액은 그 줄의 고객사 단가와 하불 단가.
     * 협력사가 청구한 금액이 "기타비용(부가합계)" 칸과 같은 행 (12-24 사용자 "정산등급 매칭은 부가합계로"). $v 는 공급가액이라 1.1을 곱해 비교하고, 원 단위로 반올림한 공급가액(2,727)도 맞도록 1원 안쪽은 같은 금액으로 봄.
     * 그 칸이 같은 행이 여럿이고 정산등급이나 금액이 다르면 고르지 않음. 칸이 빈 예전 행은 아래 차례대로
     * 담당자가 골라 둔 줄 → 원자료를 준 협력사(모르면 아래 단계부터)의 금액이 같은 줄. 금액이 같은 줄이 여럿이고 단계별 금액이 다르면 고르지 않음
     * @return array{label:string,levels:array}|null
     */
    private static function fee(array $lines, float $v, ?int $ref, array $path, ?string $saved): ?array
    {
        $of = fn(array $it) => ['label' => (string)self::feeName($it['data']), 'levels' => array_map(fn($p) => $p === 'real' ? $v : $p, array_combine($path, array_map(fn($k) => self::price($it, self::UNIT['parcel'], $k), $path)))];
        $one = function (array $its) use ($of): ?array {
            $hits = array_map($of, $its);
            return $hits && count(array_unique(array_map(fn($h) => json_encode($h['levels']), $hits))) === 1 ? $hits[0] : null;
        };
        $at = fn(array $its, int $k) => array_values(array_filter($its, fn($it) => is_float($p = self::price($it, self::UNIT['parcel'], $k)) && abs($p - $v) < 1));
        if ($saved !== null) {
            $lines = array_values(array_filter($lines, fn($it) => self::squash(self::feeName($it['data'])) === self::squash($saved)));
        }
        $claim = fn(array $it) => is_numeric($it['data']['claim'] ?? null) ? (float)$it['data']['claim'] : null;
        if ($hits = array_filter($lines, fn($it) => ($c = $claim($it)) !== null && abs($c - $v * 1.1) < 1)) {
            $hits = array_map($of, array_values($hits));
            return count(array_unique(array_map(fn($h) => json_encode($h), $hits))) === 1 ? $hits[0] : null;
        }
        $old = array_values(array_filter($lines, fn($it) => $claim($it) === null));
        foreach ($ref !== null ? [$ref] : array_reverse($path) as $k) {
            if ($hits = $at($old, $k)) {
                return $one($hits);
            }
        }
        return $saved !== null ? $one($lines) : null; // 금액이 달라도 고른 줄의 계약 금액으로
    }

    /** 이어 둔 계약 항목. 타입으로 이은 것이 먼저이고, 없으면 크기 숫자로 이어 둔 예전 것 */
    public static function linked(string $raw, array $row, callable $target): ?string
    {
        if (isset($row['base'])) { // 이 주문에만 직접 고른 정산등급 (12-24 사용자 "단가 다른 주문에서도 정산등급을 수정")
            return (string)$row['base'];
        }
        $section = self::base($raw);
        if (!empty($row['by_type']) && $section === 'parcel' && self::rowType($row) !== null) { // 전에 품목번호마다 이어 둔 것은 쓰지 않음
            return $target('item', $section, self::source($raw, $row));
        }
        $old = self::source($raw, $row, true);
        // no_carrier = 파일에 택배사가 없어 청구 협력사로 채운 줄. 전에는 택배사 없이 이어 두었음
        $older = empty($row['no_carrier']) ? $old : self::source($raw, array_diff_key($row, ['carrier' => 1]), true);
        $noVia = $section === 'transport' && isset($row['via']) ? $target('item', $section, self::source($raw, array_diff_key($row, ['via' => 1]))) : null; // 경유지를 저장하기 전에 이어 둔 것
        return $target('item', $section, $src = self::source($raw, $row)) ?? $noVia ?? ($old !== $src ? $target('item', $section, $old) : null) ?? ($older !== $old ? $target('item', $section, $older) : null);
    }

    /** 롯데택배 운임타입 (12-24 사용자): [이 크기 미만, 타입]. 마지막 구간 이상은 F. 구간이 바뀌면 여기만 고침 */
    public const LOTTE = [[60, 'S'], [80, 'A'], [100, 'B'], [120, 'C'], [140, 'D'], [160, 'E'], [165, 'E-1']];
    public const LOTTE_MAX = 'F';

    /**
     * 롯데택배 줄의 운임타입과 크기(cm). 롯데가 아니면 null
     * by = 파일에 적힌 타입이 세변합의 구간과 다를 때 구간으로 본 타입 (알리기만 하고 파일의 타입을 씀)
     * @return array{type:?string,cm:?float,by?:string}|null type 이 null 이면 크기가 없거나 읽을 수 없어 사람이 확인할 것. S·A 같은 글자는 그대로
     */
    public static function parcelType(?string $carrier, $size, ?float $cm = null): ?array
    {
        if (!preg_match('/롯데(택배|글로벌로지스)/u', self::plain($carrier))) {
            return null;
        }
        $v = self::squash($size);
        if (preg_match('/^(\d+(?:\.\d+)?)(?:cm|㎝)?$/u', $v, $m)) {
            $cm = (float)$m[1];
            return ['type' => $cm > 0 ? self::sizeType($cm) : null, 'cm' => $cm ?: null];
        }
        $cm = $cm > 0 ? $cm : null;
        $type = self::typeName($v) ?? ($v === '' ? ($cm ? self::sizeType($cm) : null) : trim((string)$size));
        return ['type' => $type, 'cm' => $cm] + ($cm && self::typeName($v) !== null && $type !== self::sizeType($cm) ? ['by' => self::sizeType($cm)] : []);
    }

    /** 견적 기준의 "이 크기까지" 줄이 뜻하는 운임타입: 60 → S, 80 → A … 165보다 크면 F. 롯데가 아니면 null */
    public static function typeUpTo(string $courier, $size): ?string
    {
        return is_numeric($size) && $size > 0 ? self::parcelType($courier, $size - 0.1)['type'] ?? null : null;
    }

    private static function sizeType(float $cm): string
    {
        foreach (self::LOTTE as [$under, $type]) {
            if ($cm < $under) {
                return $type;
            }
        }
        return self::LOTTE_MAX;
    }

    /** "A"·"a타입"·"롯데택배 E1" → 타입 이름. 타입이 아닌 글자는 null */
    private static function typeName($v): ?string
    {
        return preg_match('/^(?:롯데(?:택배)?)?(s|a|b|c|d|e|e-?1|f)(?:타입|type)?$/u', self::squash($v), $m) ? (str_starts_with($m[1], 'e') && strlen($m[1]) > 1 ? 'E-1' : strtoupper($m[1])) : null;
    }

    /** 이 줄에서 계약의 정산등급과 맞춰 볼 운임타입. 롯데는 늘, 다른 택배사는 운임타입으로 매칭하기로 한 고객사(by_type)만이고 파일에 적힌 글자만 씀 */
    private static function rowType(array $row): ?string
    {
        $lotte = self::parcelType($row['carrier'] ?? null, $row['size'] ?? null);
        return $lotte ? $lotte['type'] : (empty($row['by_type']) ? null : self::typeName($row['size'] ?? ''));
    }

    /** 택배비 줄의 [정산등급의 이름, 운임타입]. "A 80"·"60-S-2164"처럼 세변합이나 단가를 함께 적은 정산등급에서 타입만 */
    private static function gradeType(array $data): array
    {
        $name = trim((string)($data['settle'] ?? ''));
        $name = preg_match('/^\d+(?:\.\d+)?\s*-\s*(.+?)\s*-\s*[\d,]{3,}$/u', $name, $m) ? $m[1] : preg_replace('/\s+\d+(?:\.\d+)?(?:cm)?$/iu', '', $name);
        return [$name, self::typeName($name) ?? self::typeName($data['item'] ?? '')];
    }

    /**
     * 택배비 정산등급을 "세변합-운임타입-계약단가"로 (12-24 사용자, 예: 60-S-2164). 계약 등록 화면(contracts.js gradeText)과 같은 모양이고 저장된 이름은 바꾸지 않음.
     * 같은 이름의 줄끼리 세변합이나 단가가 다르면 그 부분은 뺌
     * @param array $items 계약의 택배비 줄 @return array<string,string> 이름표 => 보이는 이름
     */
    public static function gradeNames(array $items): array
    {
        $groups = $out = [];
        foreach ($items as $it) {
            $d = $it['data'];
            if (trim((string)($d['settle'] ?? '')) !== '') {
                $groups[self::baseLabel('parcel', $d)][self::baseLabel('parcel', $d)][] = $d;
                $groups[self::baseLabel('parcel', $d)][self::label('parcel', $d)][] = $d;
            }
        }
        foreach ($groups as $labels) {
            foreach ($labels as $label => $list) {
                $one = function (string $k) use ($list): ?string {
                    $v = array_unique(array_map(fn($d) => is_numeric($d[$k] ?? null) ? (string)(float)$d[$k] : '', $list));
                    return count($v) === 1 && reset($v) !== '' ? reset($v) : null;
                };
                $split = array_filter(array_map(fn($k) => trim((string)($list[0][$k] ?? '')), array_keys(self::SPLITS)), 'strlen');
                $base = $label === self::baseLabel('parcel', $list[0]);
                if (($size = $one('size')) !== null) {
                    $out[$label] = implode('-', array_filter([$size, self::gradeType($list[0])[0], $one('fee')], fn($x) => $x !== null)) . ($split && !$base ? ' · ' . implode(' · ', $split) : '');
                }
            }
        }
        return $out;
    }

    /** 원자료 금액을 공급가로 (12-24 사용자 "/1.1"). 저장된 값은 그대로 두고 읽을 때 나눔 */
    public static function withoutVat(array $data): array
    {
        foreach (array_intersect_key($data, self::EXTRAS + ['amount' => 1, 'unit' => 1]) as $k => $v) {
            $data[$k] = is_numeric($v) ? round($v / 1.1, 4) : $v;
        }
        return $data;
    }

    /** 택배사가 직접 준 파일의 업체 이름인지 */
    public static function isCourier(?string $name): bool
    {
        return (bool)preg_match('/택배|통운|로젠|우체국|우편|한진|경동/u', (string)$name);
    }

    /** 계약의 세변합이 이 타입인지. 60·80 같은 구간의 경계는 "까지"인지 "부터"인지 알 수 없어 짐작하지 않음 */
    private static function sameType(?string $type, $size): bool
    {
        return $type !== null && is_numeric($size) && (float)$size > 0 && !in_array((float)$size, array_map(fn($x) => (float)$x[0], self::LOTTE), true) && self::sizeType((float)$size) === $type;
    }

    /** 계약 단가 줄의 이름표. 계약이 새로 바뀌어도 같은 줄을 찾게 번호 대신 내용으로 기억 */
    public static function label(string $section, array $data): string
    {
        $keys = ['install' => ['settle', 'item', 'spec', 'set', 'ship', 'grade'], 'transport' => ['dest', 'address', 'ton', 'trip'], 'handling' => ['load', 'basis'], 'storage' => ['center', 'method', 'basis', 'apply'], 'parcel' => ['settle', 'item', 'size', 'set', 'ship', 'grade'], 'delivery' => ['kind', 'apply'], 'extra' => ['kind', 'settle', 'item', 'floor']][$section] ?? [];
        $out = [];
        foreach ($section === 'transport' ? ['from' => '상차', 'via' => '경유'] : [] as $k => $word) { // 상차지를 적은 줄만 이름표에 붙음 (12-27)
            if (($v = trim((string)($data[$k] ?? ''))) !== '') {
                $out[$k] = "$word $v";
            }
        }
        foreach ($keys as $k) {
            $v = trim((string)($data[$k] ?? ''));
            // 정산등급은 처음에 "품목명 + 규격"으로 들어가므로 되풀이하지 않음
            if ($v !== '' && !(self::splits($section) && in_array($k, ['item', 'spec', 'size'], true) && isset($out['settle']) && str_contains(self::squash($out['settle']), self::squash($v)))) {
                $out[$k] = $v;
            }
        }
        return implode(' · ', $out);
    }

    /** 화면에 보이는 이름표: 정산등급이 있으면 품목명·규격은 뺌 (12-22 사용자 "전자피아노는 빼"). 추가비도 구분·정산등급·기준층수만 (12-24 사용자) */
    public static function short(string $section, array $data): string
    {
        if ($section === 'extra') {
            return self::label($section, array_diff_key($data, ['item' => 1])) ?: self::label($section, $data);
        }
        return self::label($section, self::splits($section) && trim((string)($data['settle'] ?? '')) !== '' ? array_diff_key($data, ['item' => 1, 'spec' => 1, 'size' => 1]) : $data);
    }

    /**
     * 품목을 이어 두는 이름표. 세트·배송·등급구분은 빼고 주문마다 pick 이 정함.
     * 정산등급만 (12-24 사용자 "여기에는 정산등급만 나오게", "택배비도 동일"), 정산등급을 적지 않은 줄은 품목명·규격(세변합)
     */
    public static function baseLabel(string $section, array $data): string
    {
        $settle = self::splits($section) ? trim((string)($data['settle'] ?? '')) : '';
        return $settle !== '' ? $settle : self::label($section, self::splits($section) ? array_diff_key($data, self::SPLITS) : $data);
    }

    /** 전에 이어 둔 이름표: v238 까지는 구분까지, v246 까지는 품목명·규격까지 붙어 있었음. 보관비는 계약에서 정산방식을 나중에 골라도 이어지게 그 앞의 이름도 @return string[] */
    public static function oldLabels(string $section, array $data): array
    {
        $out = [];
        foreach (isset($data['_settle']) ? [$data, ['settle' => $data['_settle']] + $data] : [$data] as $d) {
            array_push($out, self::label($section, $d), self::label($section, array_diff_key($d, self::SPLITS)), ...($section === 'storage' ? [self::label($section, array_diff_key($d, ['method' => 1]))] : []));
            if (isset($data['_settle'])) {
                $out[] = trim((string)$d['settle']);
            }
        }
        return array_values(array_unique($out));
    }

    /** 청구율 항목의 "정상 배송완료"는 "배송완료"로 부름 (12-24 사용자). 예전 견적에서 만든 계약에 다시 들어와도 같게 */
    public static function plainRate(array $data): array
    {
        return array_map(fn($v) => is_string($v) ? preg_replace('/정상\s*배송\s*완료/u', '배송완료', $v) : $v, $data);
    }

    /** 구분으로 쓰는 말이면 그 구분의 열쇠 */
    private static function splitWord(string $v): ?string
    {
        $v = self::squash($v);
        return in_array($v, self::SPEC_SHIP, true) ? 'ship' : (in_array($v, ['세트', '단품'], true) ? 'set' : null);
    }

    /**
     * 정산등급은 품목마다 고정, 세트·배송·등급구분은 주문마다 다름 (12-24 사용자). 견적에서 온 계약은 배송구분을 규격 칸에 적거나("전자피아노", "단순배송")
     * 정산등급의 첫 값이 "품목명 규격"이라 "일체형 단순배송"처럼 붙어 있음. 구분 칸이 비어 있거나 같은 말이면 떼어서 구분으로 읽음. _settle = 떼기 전 이름(전에 이어 둔 것을 찾을 때)
     */
    public static function specSplit(array $data): array
    {
        $take = function (string $word) use (&$data): bool {
            $key = self::splitWord($word);
            $now = $key === null ? '' : self::squash($data[$key] ?? '');
            if ($key === null || ($now !== '' && $now !== self::squash($word))) {
                return false;
            }
            $data[$key] = trim($now === '' ? $word : (string)$data[$key]);
            return true;
        };
        if ($take((string)($data['spec'] ?? ''))) {
            unset($data['spec']);
        }
        while (preg_match('/^(.*\S)[\s·]+(\S+)$/u', trim((string)($data['settle'] ?? '')), $m) && self::splitWord($m[1]) === null && $take($m[2])) {
            $data['_settle'] ??= $data['settle'];
            $data['settle'] = rtrim($m[1], " ·");
        }
        return $data;
    }

    public static function splits(string $section): bool
    {
        return $section === 'install' || $section === 'parcel';
    }

    /** 계약 줄들에 적힌 그 구분의 값 {비교용 글자: 적힌 글자}. 두 가지 이상일 때만 정할 필요가 있음 @return array<string,string> */
    public static function splitValues(array $items, string $key): array
    {
        $out = [];
        foreach ($items as $it) {
            $v = trim((string)($it['data'][$key] ?? ''));
            $out[self::squash($v)] ??= $v;
        }
        return $out;
    }

    /**
     * 같은 단가 항목의 줄 가운데 이 주문의 구분에 맞는 줄.
     * 구분은 주문에 직접 고른 값 → 원자료의 구분 칸 → 고객사 규칙의 말이 적힌 것 → "적힌 말이 없을 때" 순서로 정하고, 모르면 정하지 않음
     * @return array{item:?array,split:array<array{key:string,value:?string,from:?string,lack:bool}>,twin:bool}
     */
    public static function pick(string $section, array $row, array $items, array $hit, callable $target, bool $exact = true): array
    {
        $family = [$hit];
        $split = [];
        $open = false;
        if (self::splits($section)) {
            $base = self::baseLabel($section, $hit['data']);
            $family = array_values(array_filter($items, fn($it) => self::baseLabel($section, $it['data']) === $base));
        }
        foreach (self::splits($section) ? self::SPLITS : [] as $key => $_) {
            $all = self::splitValues($items, $key);
            if (count($all) < 2) {
                continue;
            }
            [$value, $from] = self::splitOf($section, $key, $row, $all, $target);
            $mine = self::splitValues($family, $key);
            if ($value === null) {
                if (count($mine) > 1) { // 그 품목에 구분이 한 가지뿐이면(구분 없는 사은품, 등급 A 줄 하나뿐인 품목 등) 물을 필요가 없음
                    $open = true;
                    $split[] = ['key' => $key, 'value' => null, 'from' => $from, 'lack' => false];
                }
                continue;
            }
            $only = fn(string $v) => array_values(array_filter($family, fn($it) => self::squash($it['data'][$key] ?? '') === $v));
            $list = $value === '-' ? [] : $only(self::squash($value));
            $lack = !$list && $value !== '-' && !in_array(self::squash($value), self::NORMAL, true); // 계약의 이 품목에는 그 구분의 단가가 따로 없음
            foreach ($list ? [] : self::NORMAL as $n) {
                $list = $list ?: $only($n);
            }
            $split[] = ['key' => $key, 'value' => $value === '-' ? '' : $value, 'from' => $from, 'lack' => $lack || !$list];
            if ($list) {
                $family = $list;
            } else {
                $open = true;
            }
        }
        if ($section === 'parcel' && ($sized = array_values(array_filter($family, fn($it) => self::squash($row['size'] ?? '') !== '' && self::squash($it['data']['size'] ?? '') === self::squash($row['size']))))) {
            $family = $sized; // 같은 정산등급에서 세변합마다 단가가 다른 택배비
        }
        // 롯데택배: 똑같은 크기가 없으면 같은 타입의 세변합
        $type = $section === 'parcel' && empty($sized) ? self::rowType($row) : null;
        $family = ($type !== null ? array_values(array_filter($family, fn($it) => self::sameType($type, $it['data']['size'] ?? null))) : []) ?: $family;
        // 정산등급과 구분이 같은데 단가가 다른 줄: 이 품목으로 찾은 줄이 있으면 그 줄, 아니면 조용히 고르지 않음
        if ($section === 'transport') { // 이름표가 같은 줄이 또 있으면 어느 줄을 이어 둔 것인지 알 수 없음
            $family = array_values(array_filter($items, fn($it) => self::label($section, $it['data']) === self::label($section, $hit['data'])));
        }
        $prices = fn(array $list) => count(array_unique(array_map(fn($it) => json_encode([array_intersect_key($it['data'], self::REGIONS + ['fee' => 1, 'work' => 1, 'pack' => 1] + ($section === 'transport' ? ['price' => 1] : [])), $it['subs']]), $list)));
        $twin = false;
        if (!$open && $prices($family) > 1) {
            $name = fn(array $d) => self::squash(($d['item'] ?? '') . '|' . ($d['spec'] ?? ''));
            $same = array_values(array_filter($family, fn($it) => $exact && $name($it['data']) === $name($hit['data'])));
            $twin = !$same || $prices($same) > 1;
            $family = $same ?: $family;
        }
        return ['item' => $open || $twin ? null : $family[0], 'split' => $split, 'twin' => $twin];
    }

    /** 이 주문의 구분 하나 @return array{0:?string,1:?string} [값('-' = 일반), 근거]. 여러 구분의 말이 함께 적혀 있으면 정하지 않음 */
    private static function splitOf(string $section, string $key, array $row, array $all, callable $target): array
    {
        if (isset($row['pick'][$key])) {
            return [(string)$row['pick'][$key], '직접 선택'];
        }
        if (self::squash($row[$key] ?? '') !== '') {
            $v = self::squash($row[$key]);
            return isset($all[$v]) ? [$all[$v], '원자료의 ' . self::SPLITS[$key] . ' 칸'] : (in_array($v, self::NORMAL, true) ? ['-', '원자료의 ' . self::SPLITS[$key] . ' 칸'] : [null, "원자료의 \"{$row[$key]}\" 은(는) 계약에 없는 구분"]);
        }
        $found = $ruled = $in = [];
        foreach (array_diff_key($all, ['' => 1]) as $text) {
            $rule = json_decode((string)$target('word', $section, self::wordSource($key, $text)), true);
            if (!empty($rule['words'])) {
                $ruled[] = $text;
                $in = array_merge($in, $rule['in'] ?? []);
            }
            foreach ($rule['in'] ?? [] as $field) {
                foreach ($rule['words'] ?? [] as $word) {
                    if (self::squash($word) !== '' && str_contains(self::squash($row[$field] ?? ''), self::squash($word))) {
                        $found[$text] ??= (self::WORD_FIELDS[$field] ?? $field) . "의 \"{$word}\"";
                    }
                }
            }
        }
        if (count($found) > 1) {
            return [null, implode(', ', $found) . '이(가) 함께 적혀 있음'];
        }
        if ($found) {
            return [(string)array_key_first($found), reset($found)];
        }
        $none = $target('wordnone', $section, $key);
        if ($none === null) {
            return [null, null];
        }
        if (!empty($row['no_memo']) && array_intersect($in, ['msg', 'memo'])) { // 메모 없이 올린 정산은 말이 없는 것인지 알 수 없음
            return [null, self::NO_MEMO];
        }
        return self::uselessNone($none, $ruled) ? [null, '말이 있어도 없어도 같은 구분으로 정해져 있음'] : [$none, '적힌 말 없음'];
    }

    /** "단순배송"이라는 말을 찾게 해 놓고 말이 없어도 단순배송으로 정한 규칙: 모든 주문이 단순배송이 됨 (12-24 다이나톤에서 생김) */
    public static function uselessNone(string $none, array $ruled): bool
    {
        return $ruled && !array_filter($ruled, fn($v) => self::squash($v) !== self::squash($none));
    }

    /** 구분 규칙의 열쇠 (settlement_maps.src, kind = word) */
    public static function wordSource(string $key, string $value): string
    {
        return "$key | $value";
    }

    /** 이어 둔 것 → 없으면 글자가 똑같은 줄 하나. 설치비·택배비는 구분만 다른 줄 가운데 첫 줄을 주고, 구분은 pick 이 정함 @return array|null 계약 단가 줄 */
    public static function match(string $section, array $row, array $items, ?string $target, ?bool &$exact = null): ?array
    {
        if ($section === 'handling') { // 따로 더하는 작업비 줄은 입출고비 단가가 아님
            $items = array_values(array_filter($items, fn($it) => !self::isWork($it['data'])));
        }
        $exact = true; // 계약의 그 줄을 짚은 것인지. 정산등급으로만 찾았으면 false
        $eq = fn($a, $b) => self::squash($a) !== '' && self::squash($a) === self::squash($b);
        if ($section === 'transport') {
            return self::matchTrip($row, $items, $target, $eq, $exact);
        }
        if ($section === 'storage' && ($it = self::matchDaily($row, $items, $target, $eq))) {
            return $it;
        }
        if ($target !== null) {
            foreach ($items as $it) {
                if (self::baseLabel($section, $it['data']) === $target) {
                    $exact = !self::splits($section);
                    return $it;
                }
            }
            foreach (self::splits($section) || $section === 'storage' ? $items : [] as $it) {
                if (in_array($target, self::oldLabels($section, $it['data']), true)) {
                    return $it;
                }
            }
        }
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
            } elseif ($section === 'handling') {
                $words = array_filter([$row['load'] ?? '', $row['size'] ?? '', $row['kind'] ?? ''], fn($x) => trim((string)$x) !== '');
                $in = fn($v) => (bool)array_filter($words, fn($w) => $eq($w, $v));
                $rank = $in($d['load'] ?? '') && $in($d['basis'] ?? '') ? 0 : ($in($d['basis'] ?? '') ? 1 : null);
                if ($rank === null && self::moveUnit($d) !== '수량') { // 파레트 단가 줄: 구분(입고·출고)이 같은 줄, 그다음은 크기·수작업여부를 적지 않은 줄의 하나뿐인 파레트 단가
                    $rank = $in($d['load'] ?? '') ? 2 : (self::squash(($row['load'] ?? '') . ($row['size'] ?? '')) === '' ? 3 : null);
                }
            } elseif ($section === 'parcel') {
                $type = self::rowType($row);
                $rank = $type !== null && $type === self::gradeType($d)[1] ? 0 // 계약의 정산등급이나 품목명이 타입 이름
                    : ($eq($row['item'] ?? '', $d['item'] ?? '') && (!isset($d['size']) || $eq($row['size'] ?? '', $d['size'])) ? 0 : ($eq($row['item'] ?? '', $d['settle'] ?? '') ? 1 : null));
            } elseif ($section === 'storage' && count($items) === 1) {
                $rank = 0;
            }
            if ($rank !== null) {
                $hits[$rank][] = $it;
            }
        }
        ksort($hits);
        $best = reset($hits);
        $names = $best ? array_unique(array_map(fn($it) => self::baseLabel($section, $it['data']), self::splits($section) ? $best : [])) : [];
        $exact = $best && count($best) === 1;
        return $best && (count($best) === 1 || count($names) === 1) ? $best[0] : null; // 여러 줄이 맞으면 사람이 고름
    }

    /**
     * 일별 파레트 보관비의 단가 줄이 둘 이상일 때(예: 2단 적재 불가 품목은 두 배 단가): 파일에서 1파레트 하루로 청구한 금액과 단가가 같은 줄 하나.
     * 이어 둔 줄이 있으면 그 이름의 줄 가운데서만 고름. 하나로 정해지지 않으면 null (사람이 고름)
     */
    private static function matchDaily(array $row, array $items, ?string $target, callable $eq): ?array
    {
        $fee = (float)($row['plt_fee'] ?? 0) * ((float)($row['file_factor'] ?? 0) ?: 1);
        if (empty($row['daily']) || $fee <= 0) {
            return null;
        }
        $items = $target !== null ? array_filter($items, fn($it) => in_array($target, self::oldLabels('storage', $it['data']), true)) : $items;
        $mine = array_filter($items, fn($it) => $eq($it['data']['center'] ?? '', $row['center'] ?? ''));
        $hits = array_filter($mine ?: array_filter($items, fn($it) => $target !== null || self::squash($it['data']['center'] ?? '') === ''),
            fn($it) => self::isDaily($it['data']) && abs((float)($it['data']['price'] ?? 0) - $fee) < $fee * 0.005);
        return count($hits) === 1 ? reset($hits) : null;
    }

    /**
     * 일별 파레트에서 실제로 곱할 배수. 계약 단가가 이미 두 배인 줄(2단 적재 불가 280원)에 파일의 2배를 또 곱하지 않게 (2027-01-02).
     * 기준 단가(파일의 1파레트 하루 단가, 계약의 다른 일별 단가)의 몇 배인 단가면 그만큼을 배수에서 뺌
     */
    public static function dailyTimes(array $row, array $item, array $items): float
    {
        $factor = (float)($row['factor'] ?? 0) ?: 1.0;
        $price = (float)($item['price'] ?? 0);
        $bases = [(float)($row['plt_fee'] ?? 0), ...array_map(fn($it) => self::isDaily($it['data']) ? (float)($it['data']['price'] ?? 0) : 0.0, array_values($items))];
        foreach ($factor > 1 && $price > 0 ? $bases : [] as $base) {
            $in = $base > 0 ? $price / $base : 0;
            if ($in > 1.005 && $factor / $in > 0.995 && abs($factor / $in - round($factor / $in)) < 0.005) {
                return round($factor / $in);
            }
        }
        return $factor;
    }

    /**
     * 운송비 줄 (12-27). 이어 둔 줄이 먼저이고, 상차지·경유지를 적기 전에 이어 둔 이름이면 그 구간의 줄 가운데서 다시 찾음.
     * 줄에 상차지(경유지)가 적혀 있으면 그 상차지일 때만, 비어 있으면 모든 상차지. 단가가 다른 줄이 겹치면 여기서 첫 줄을 주어도 pick 이 정하지 않게 함
     */
    private static function matchTrip(array $row, array $items, ?string $target, callable $eq, ?bool &$exact): ?array
    {
        $exact = true;
        $saved = [];
        foreach ($target !== null ? $items : [] as $it) {
            $plain = self::label('transport', array_diff_key($it['data'], ['from' => 1, 'via' => 1])) === $target;
            if (!$plain && self::label('transport', $it['data']) === $target) {
                return $it;
            }
            if ($plain) { // 상차지를 비운 줄로 이어 두었어도 그 상차지의 줄이 따로 있으면 그것이 먼저
                $saved[] = $it;
            }
        }
        $hits = [];
        foreach ($saved ?: $items as $it) {
            $d = $it['data'];
            if (!$saved && !($eq($row['to'] ?? '', $d['dest'] ?? '') && self::ton($row['ton'] ?? '') !== '' && self::ton($row['ton'] ?? '') === self::ton($d['ton'] ?? ''))) {
                continue;
            }
            $rank = 0;
            foreach (['from' => 2, 'via' => 1] as $k => $w) {
                if (self::squash($d[$k] ?? '') === '') {
                    $rank += $w;
                } elseif (!$eq($row[$k] ?? '', $d[$k])) {
                    continue 2;
                }
            }
            $hits[$rank][] = $it;
        }
        ksort($hits);
        $best = reset($hits) ?: [];
        return count($best) === 1 || ($saved && $best) ? $best[0] : null; // 여러 줄이 맞으면 사람이 고름. 이어 둔 것이 겹치면 pick 이 단가를 보고 정함
    }

    public static function ton($v): string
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

    /**
     * 운송비의 단계별 계약 단가 (청구데이터에 참고로 보임). 동급은 누가 일했는지와 상관없이 모두
     * @return array<int,array{0:string,1:float|string|null}> 단계 => [이름, 단가 | 'real' 실비 | null 단가 없음]
     */
    public static function tripPrices(array $contract, array $row, callable $target): array
    {
        $items = $contract['items']['transport'] ?? [];
        $it = self::match('transport', $row, $items, $target('item', 'transport', self::source('transport', $row)), $exact);
        $it = $it ? self::pick('transport', $row, $items, $it, $target, $exact)['item'] : null;
        $out = [];
        foreach (self::names($contract, 'transport') as $k => $name) {
            $out[$k] = [$name, $it ? self::price($it, self::UNIT['transport'], $k) : null];
        }
        return $out;
    }

    /** 고객사 단가(청구율은 %)를 화면에 보일 모양으로. 설치비는 권역마다 @return array<array{0:string,1:float|string|null}> */
    public static function prices(string $section, array $item): array
    {
        if ($section === 'install') {
            return array_values(array_filter(array_map(fn($k, $name) => [$name, self::price($item, [$k], 0)], array_keys(self::REGIONS), self::REGIONS), fn($x) => $x[1] !== null));
        }
        return [['', self::price($item, $section === 'delivery' ? ['pct'] : self::UNIT[$section], 0)]];
    }

    /**
     * 계약 단가 항목을 고르는 목록에서 이름 옆에 보일 단가와 비고 (2027-01-02 사용자 "이렇게 나오면 어떤 건지 모르겠는데"). 이름이 같은 계약 줄이 여럿이면 함께 적음
     * @param array<int,array> $items 이름이 같은 계약 줄들. 택배비의 기타비용 줄은 fee 를 붙임
     * @param bool $price 고객사 단가를 볼 수 있는 직원인지. 없으면 단가와, 금액을 적은 비고를 뺌
     * @return array{price:string,note:string}
     */
    public static function choiceInfo(string $section, array $items, bool $price): array
    {
        $by = $notes = [];
        foreach ($items as $it) {
            $d = $it['data'];
            $unit = $section === 'delivery' ? '%' : '원' . ($section === 'handling' && self::moveUnit($d) !== '수량' ? '/' . self::moveUnit($d) : '');
            foreach ($section === 'extra' && empty($it['fee']) ? [['', self::extraPrice($it)]] : self::prices($section === 'extra' ? 'parcel' : $section, $it) as [$name, $v]) {
                if ($v !== null) {
                    $by[$name][$v === 'real' ? '실비' : rtrim(rtrim(number_format((float)$v, 2), '0'), '.') . $unit] = $v === 'real' ? INF : (float)$v;
                }
            }
            $note = trim((string)preg_replace('/\s+/u', ' ', (string)($d['note'] ?? '')));
            if ($note !== '' && !str_contains(self::squash(self::baseLabel($section, $d)), self::squash($note)) && ($price || !preg_match('/\d\s*(원|%)|\d,\d{3}/u', $note))) {
                $notes[$note] = true;
            }
        }
        $out = [];
        foreach ($price ? $by : [] as $name => $list) {
            asort($list);
            $list = array_keys($list);
            $out[] = trim("$name " . (count($list) > 3 ? "$list[0] ~ " . end($list) : implode(' / ', $list)));
        }
        $note = implode(', ', array_keys($notes));
        return ['price' => implode(' · ', $out), 'note' => mb_strlen($note) > 40 ? mb_substr($note, 0, 40) . '…' : $note];
    }

    /** 품목 단가를 찾아야 하는 줄인지. 추가비만 적힌 줄은 아님 */
    public static function priced(array $row): bool
    {
        return self::noClaim($row) || (float)($row['amount'] ?? 0) != 0.0 || isset($row['unit']) || !array_filter(array_intersect_key($row, self::EXTRAS));
    }

    /** 주문유형·상태를 청구율 줄과 이을 때의 열쇠 (settlement_maps.src) */
    public static function deliverySource(array $row): string
    {
        return trim(($row['order_type'] ?? '') . ' | ' . ($row['status'] ?? ''), ' |');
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

    /** 계약 입출고비의 청구단위 (2027-01-02 사용자 "주문수량을 파레트 수로 변환"). 비워 두면 전처럼 파일의 수량 × 단가 */
    public const PER_PLT = '파레트';

    public static function perPallet(array $item): bool
    {
        return self::squash($item['per'] ?? '') === self::PER_PLT;
    }

    /** 주문 건마다 한 번 청구 (2027-01-02 사용자 "주문 정산도 있어"). 한 주문의 품목이 여러 줄이면 첫 줄에 1건, 나머지는 0건 */
    public const PER_ORDER = '주문 건';

    public static function perOrder(array $item): bool
    {
        return self::squash($item['per'] ?? '') === self::squash(self::PER_ORDER);
    }

    /** 입출고비 줄의 청구단위 */
    private static function moveUnit(array $item): string
    {
        return self::perPallet($item) ? self::PER_PLT : (self::perOrder($item) ? self::PER_ORDER : '수량');
    }

    /** 입출고비에 따로 더하는 작업비 줄인지: 작업 대상(밀크런 등)을 적은 줄 (2027-01-02 사용자 "밀크런은 작업비를 별도 청구") */
    public static function isWork(array $item): bool
    {
        return self::squash($item['work'] ?? '') !== '';
    }

    /** 오출고 회송처럼 수량이 있어도 청구하지 않는 입출고 줄 (사용자 11월 파일의 정산율 0) */
    public static function freeMove(array $row): bool
    {
        return !empty($row['free']) || str_contains(self::squash(($row['note'] ?? '') . ($row['memo'] ?? '') . ($row['type'] ?? '')), '오출고');
    }

    /**
     * 상태가 취소나 보류인 입출고 줄 (2027-01-02 사용자 "취소/보류인 경우는 청구율이 0% … 정산서에는 노출되고 청구는 없는 걸로"). 파일에는 "취소/보류" 한 낱말로 적힘.
     * 취소요청처럼 끝나지 않은 말은 짐작하지 않음. 담당자가 청구하기로 한 줄(held_ok)은 보통 줄로 봄
     */
    public static function held(array $row): bool
    {
        $words = array_filter(preg_split('#[/,·|]+#u', self::squash($row['status'] ?? '')), 'strlen');
        return $words && empty($row['held_ok']) && !preg_grep('/^(주문|출고|입고|배송)?(취소|보류)(됨|완료|건)?$/u', $words, PREG_GREP_INVERT);
    }

    /** 이 줄의 내역·비고에 작업 대상이 적혀 있는 작업비 줄들. 대상은 쉼표로 여럿 @return array<int,array> */
    public static function works(array $row, array $items): array
    {
        $text = self::squash(implode('|', array_map(fn($k) => $row[$k] ?? '', ['type', 'note', 'memo', 'msg', 'kind', 'load', 'size', 'mall']))); // 쇼핑몰: 11월 파일은 "쿠팡-밀크런"을 구매처에 적음
        return array_values(array_filter($items, fn($it) => self::isWork($it['data'])
            && array_filter(preg_split('/[,\/]+/u', self::squash($it['data']['work'])), fn($w) => $w !== '' && str_contains($text, $w))));
    }

    /** 주문수량을 파레트 수로(올림). 적재량을 모르면 파일에 적힌 파레트 수, 그것도 없으면 null */
    public static function movePlt(array $row): ?float
    {
        $qty = $row['qty'] ?? null;
        return ($qty === null ? null : self::plt($qty, $row['per_plt'] ?? 0)) ?? (isset($row['plt']) ? (float)$row['plt'] : null);
    }

    /** 계약 보관비의 정산방식 (2027-01-02 사용자). 비워 두면 월말재고로, 예전 계약은 모두 비어 있음 */
    public const MONTHLY = '월말재고';
    public const DAILY = '일별 파레트';

    public static function isDaily(array $item): bool
    {
        return self::squash($item['method'] ?? '') === self::squash(self::DAILY);
    }

    /** 일별 단가로 보이는데(사용기준에 "일별" 등) 정산방식은 정하지 않은 계약 줄 */
    public static function looksDaily(array $item): bool
    {
        return self::squash($item['method'] ?? '') === '' && preg_match('/일별|일자별|하루/u', self::squash(($item['basis'] ?? '') . ($item['apply'] ?? ''))) === 1;
    }

    /** 평수를 적어야 계산되는 계약 줄인지. 파레트·개수로 청구하면 필요 없음 (2027-01-02 사용자 "일자별로 계산할때는 평수는 필요 없는데") */
    public static function needsArea(array $item): bool
    {
        return self::storageQty([], $item)['unit'] === '평';
    }

    /**
     * 정산방식을 정하지 않은 계약이라 월말재고로 계산한 보관비인지: 일별 단가로 보이거나 일자별 재고가 있는 줄. 계약에서 월말재고나 일별 파레트를 고르면 null (2027-01-02)
     * @return array{plt:?float,amount:?float}|null 일별 파레트로 계산하면 나올 파레트 수와 고객사 금액
     */
    private static function unsetMethod(array $row, ?array $it, array $items): ?array
    {
        $look = array_filter($it ? [$it] : $items, fn($x) => self::squash($x['data']['method'] ?? '') === '' && (!empty($row['daily']) || self::looksDaily($x['data'])));
        if (!$look) {
            return null;
        }
        $as = fn(array $x) => ['data' => ['method' => self::DAILY] + $x['data']] + $x;
        $unit = $it['data']['price'] ?? null;
        if (!$it || empty($row['daily']) || !is_numeric($unit) || !self::looksDaily($it['data'])) { // 평당 단가 등은 일별 금액을 짐작하지 않음
            return ['plt' => null, 'amount' => null];
        }
        $q = self::storageQty(['times' => self::dailyTimes($row, $as($it)['data'], array_map($as, $items))] + $row, $as($it)['data']);
        return ['plt' => $q['plt'], 'amount' => $q['qty'] === null ? null : round($q['qty'] * (float)$unit, 2)];
    }

    /** 재고를 파레트 수로(올림). 적재량을 모르면 null */
    public static function plt($stock, $per): ?float
    {
        return (float)$stock <= 0 ? 0.0 : ((float)$per > 0 ? ceil(round($stock / $per, 6)) : null);
    }

    /** 일자별 재고 [[일자, 전일재고, 입고, 출고, 당일재고], …] → 날마다의 파레트 수를 더한 값. 자료나 적재량이 없으면 null */
    public static function dailyPlt(array $daily, $per): ?float
    {
        $list = array_map(fn($d) => self::plt($d[4], $per), $daily);
        return !$list || in_array(null, $list, true) ? null : (float)array_sum($list);
    }

    /**
     * 재고 수량만 있는 보관비 줄의 청구 수량 (12-22 사용자, 엑셀 "보관비(월말)"과 같음):
     *   파렛트 수 = 재고 ÷ 품목의 1파렛트 적재량(올림), 청구 평수 = 파렛트 수 × 파렛트당 평수
     * 파렛트당 평수는 품목에 따로 적은 값이 먼저, 없으면 계약 단가 줄의 반영평수 (12-24 사용자)
     * 계약 사용기준이 PLT 면 파렛트 수, 개·박스면 재고 그대로, 그 밖은 평수로 봄.
     * 재고와 적재 기준으로 계산한 값이 먼저이고(12-22 사용자), 계산할 수 없을 때만 적혀 있는 qty 를 씀
     * 정산방식이 일별 파레트면(2027-01-02 사용자): 날마다 재고 ÷ 적재량(올림)을 더한 파레트 수 × 품목의 청구 배수. 단가는 1파레트 하루. 평수와 월말 재고는 쓰지 않음
     * @return array{qty:?float,unit:string,plt:?float,auto:bool}
     */
    public static function storageQty(array $row, array $item): array
    {
        if (self::isDaily($item)) {
            $plt = self::dailyPlt($row['daily'] ?? [], $row['per_plt'] ?? 0);
            return ['qty' => $plt === null ? null : round($plt * ((float)($row['times'] ?? $row['factor'] ?? 0) ?: 1), 3), 'unit' => '파레트', 'plt' => $plt, 'auto' => $plt !== null];
        }
        $text = self::squash(($item['basis'] ?? '') . ($item['apply'] ?? ''));
        $area = str_contains($text, '평');
        $unit = !$area && preg_match('/plt|파렛|파레|팔레/u', $text) ? 'PLT' : (!$area && preg_match('/개(?!월)|ea|박스|box/u', $text) ? '개' : (!$area && empty($item['area']) && self::looksDaily($item) ? 'PLT' : '평'));
        $stock = $row['stock'] ?? null;
        $per = (float)($row['per_plt'] ?? 0);
        $size = (float)($row['area'] ?? 0) ?: (float)($item['area'] ?? 0);
        $plt = $stock === null ? null : ((float)$stock == 0.0 ? 0.0 : ($per > 0 ? ceil(round($stock / $per, 6)) : null));
        $auto = match (true) {
            $stock !== null && (float)$stock == 0.0 => 0,
            $unit === '개' => $stock,
            $unit === 'PLT' => $plt,
            default => $plt !== null && $size > 0 ? round($plt * $size, 3) : null,
        };
        $qty = $auto ?? $row['qty'] ?? null;
        return ['qty' => $qty === null ? null : (float)$qty, 'unit' => $unit, 'plt' => $plt, 'auto' => $auto !== null];
    }

    /**
     * 택배사마다 파일에 적는 지불조건 => [화면에 보일 이름, 청구율] (12-26 사용자). 택배사마다 표현이 달라 사용자가 정해 준 것만 적음.
     * 한진 청구 파일의 코드 CD·CT는 모두 신용. 롯데는 "운임구분" 열의 신용·착불이고 1 도 100%(12-31 사용자). 열쇠는 띄어쓰기 없이 소문자로 적음
     * 다음 택배사는 여기에 한 묶음을 더하면 됨. 표에 없는 택배사는 청구율을 따지지 않고, 표에 없는 값은 짐작하지 않고 확인하게 함
     */
    private const PAY = [
        '한진택배' => ['발지신용' => ['신용', 1.0], '신용' => ['신용', 1.0], 'cd' => ['신용', 1.0], 'ct' => ['신용', 1.0], '착불' => ['착불', 0.0]],
        '롯데택배' => ['신용' => ['신용', 1.0], '1' => ['신용', 1.0], '착불' => ['착불', 0.0]],
    ];

    /**
     * 택배 줄의 지불조건과 청구율. 규칙이 없는 택배사이거나 지불조건이 비어 있으면 null
     * @param array<?string> $names 택배사를 알 수 있는 이름들. 앞의 것이 먼저
     * @return array{raw:string,label:?string,rate:?float}|null label 이 null 이면 아직 정하지 않은 값
     */
    public static function pay(array $names, $raw): ?array
    {
        $raw = trim((string)$raw);
        if ($raw === '') {
            return null;
        }
        foreach ($names as $name) {
            if (($carrier = Documents::nationwide((string)$name)) !== null) {
                $rules = self::PAY[$carrier] ?? null;
                return $rules === null ? null : ['raw' => $raw, 'label' => $rules[self::squash($raw)][0] ?? null, 'rate' => $rules[self::squash($raw)][1] ?? null];
            }
        }
        return null;
    }

    /** 계산에 쓴 원자료. 청구율 0%(착불)인 줄은 받는 분이 택배사에 낸 돈이라 금액과 기타비용이 없는 줄로 봄 */
    public static function charged(array $data, array $calc): array
    {
        return ($calc['pay']['rate'] ?? null) === null || (float)$calc['pay']['rate'] !== 0.0 ? $data : ['amount' => 0] + array_diff_key($data, self::EXTRAS, ['amount' => 1, 'unit' => 1]);
    }

    /** 원자료에 적힌 이 줄의 금액 (추가비 포함, 착불비 제외) */
    public static function claim(array $row): float
    {
        return round((float)($row['amount'] ?? 0) + array_sum(array_map(fn($k) => (float)($row[$k] ?? 0), array_keys(self::EXTRAS))), 2);
    }

    /**
     * 한 줄 계산.
     *   issues = 처리해야 확정할 수 있는 것, notes = 원자료와 다른 점(참고, 정산 금액에는 영향 없음)
     * @param string|null $sender 원자료를 준 협력사 (없어도 됨)
     * @param array|null $contract 적용할 계약
     * @param callable $target fn(kind, section, src): ?string  이어 둔 계약 줄
     * @return array{claim:?float,expected:?float,levels:array,issues:string[],notes:string[],...}
     */
    public static function row(string $section, array $row, ?string $sender, ?array $contract, callable $target): array
    {
        $raw = $section;
        $section = self::base($section);
        if ($raw === 'labor') { // 계약의 기타 정산 기본 구조는 도급비에 쓰지 않음
            unset($contract['chains']['etc']);
        }
        $noClaim = self::noClaim($row);
        $out = ['v' => 2, 'claim' => $noClaim ? null : self::claim($row), 'expected' => null, 'diff' => null, 'levels' => [], 'issues' => [], 'notes' => [], 'peers' => [], 'blank' => [], 'grade' => null, 'region' => null, 'unit' => null, 'rate' => null, 'rate_name' => null, 'std' => null,
            'claim_unit' => $row['unit'] ?? null, 'claim_rate' => $row['rate'] ?? null, 'ref' => null, 'extras' => []];
        // 원자료 안에서 단가 × 수량 × 청구율이 금액과 맞는지
        if (isset($row['unit'], $row['amount'])) {
            $self = self::amount($section, $row, (float)$row['unit']) * (float)($row['rate'] ?? 1);
            if (abs($self - (float)$row['amount']) > 1) {
                $out['notes'][] = 'math';
            }
        }
        if ($section === 'install') {
            $out['region'] = $row['region'] ?? self::region($row['address'] ?? null);
        }
        if ($section === 'etc' && !empty($row['chain'])) { // 직접 적은 기타 정산: 건마다 정한 하불 구조와 단가 그대로, 계약은 보지 않음 (2027-01-02 사용자)
            $out['levels'] = array_map(fn($l) => ['level' => (int)$l['level'], 'name' => $l['name'], 'amount' => (float)$l['amount'], 'known' => null, 'unit' => (float)$l['unit'], 'rate' => null] + ($l['unit'] ? [] : ['free' => 1]), $row['chain']);
            $out['expected'] = $out['levels'][0]['amount'];
            return $out;
        }
        if (!$contract) {
            self::applyPay($section, $row, [$sender, $row['worker'] ?? null], $out);
            $out['issues'][] = 'contract';
            return $out;
        }
        $items = $contract['items'][$section] ?? [];
        $names = self::names($contract, $section);
        $peers = self::peers(self::chain($contract, $section));
        $out['peers'] = array_map(fn($k) => ['level' => $k, 'name' => $names[$k]], $peers);
        $trip = $row['trip'] ?? null; // 수송 정산에서 불러온 운행 (TripMatch)
        $path = $trip ? self::route($contract, $section, $row['worker'] ?? $trip['haul_carrier'] ?? $trip['carrier'], $trip['haul_carrier'] ?? $trip['carrier'])
            : self::route($contract, $section, $row['worker'] ?? null, $sender);
        if ($path === null) { // 동급 가운데 누가 일했는지 모르면 그 위 단계까지만 계산
            $out['issues'][] = 'worker';
            $path = range(0, $peers[0] - 1);
        }
        self::applyPay($section, $row, [$sender, $row['worker'] ?? null, implode('|', array_intersect_key($names, array_flip($path)))], $out);
        if ($section === 'etc') { // 계약 단가가 없는 항목: 실비로 반영하거나 단계별 금액을 적음
            $out['issues'][] = 'etc';
            $out['levels'] = array_map(fn($k) => ['level' => $k, 'name' => $names[$k], 'amount' => null, 'known' => $out['claim'], 'unit' => null, 'rate' => null], $path);
            return $out;
        }
        $base = array_fill_keys($path, 0.0);
        $qtys = []; // 단계별 청구 평수
        $units = $extras = $parts = []; // 단계별 단가·추가비·단가를 이루는 칸 (거래명세서·정산서의 내역)
        $pay = $out['pay']['rate'] ?? null; // 택배비의 청구율 (신용 100%, 착불 0%). 모든 단계에 같이 적용
        $rates = array_fill_keys($path, $pay ?? 1.0);

        if (self::priced($row)) {
            // 보관료는 어느 센터의 재고인지 정해야 함 (12-22 사용자). 금액이 적힌 줄은 계약 단가가 센터별일 때만
            $noCenter = $section === 'storage' && self::squash($row['center'] ?? '') === '' && ($noClaim || array_filter($items, fn($it) => self::squash($it['data']['center'] ?? '') !== ''));
            if ($noCenter) {
                $out['issues'][] = 'center';
            }
            // 청구율과 품목 단가는 서로 기다리지 않고 따로 찾음. 한쪽을 못 찾아도 다른 쪽은 보여 줌
            $it = self::match($section, $row, $items, self::linked($raw, $row, $target), $exact);
            if ($it && isset($row['base']) && self::baseLabel($section, $it['data']) !== $row['base'] && !($section === 'storage' && in_array($row['base'], self::oldLabels($section, $it['data']), true))) {
                $it = null; // 직접 고른 정산등급이 계약에서 없어짐. 다른 등급으로 조용히 계산하지 않음
            }
            if ($it) {
                $out['base'] = self::baseLabel($section, $it['data']);
                ['item' => $it, 'split' => $split, 'twin' => $twin] = self::pick($section, $row, $items, $it, $target, $exact);
                $out['grade'] = $it ? self::label($section, $it['data']) : $out['base'];
                if ($split) {
                    $out['split'] = $split;
                }
                if (!$it) {
                    $out['issues'][] = $twin ? 'twin' : 'split';
                } elseif (array_filter(array_column($split, 'lack'))) {
                    $out['notes'][] = 'lacksplit';
                }
            } elseif (!$noCenter) {
                $out['issues'][] = 'item';
            }
            if ($section === 'install') {
                if (!$out['region']) {
                    $out['issues'][] = 'region';
                }
                $rates = self::rates($contract, $row, $names, $path, $target, $out);
                $out['rate'] = $rates[0];
            }
            if ($it && $noClaim && $section === 'storage') {
                $times = self::isDaily($it['data']) ? self::dailyTimes($row, $it['data'], $items) : null;
                $q = self::storageQty(['times' => $times] + $row, $it['data']);
                $out['qty'] = $row['qty'] = $q['qty'];
                $out['qty_unit'] = $q['unit'];
                $out['pallet'] = ['plt' => $q['plt'], 'per_plt' => $row['per_plt'] ?? null, 'area' => $row['area'] ?? null, 'contract_area' => $it['data']['area'] ?? null, 'auto' => $q['auto']]
                    + (self::isDaily($it['data']) ? ['daily' => true, 'factor' => $row['factor'] ?? null, 'times' => $times] : []);
                if (self::isDaily($it['data']) && empty($row['daily'])) { // 월말 재고만 있는 파일로는 일별로 계산할 수 없음
                    $out['issues'][] = 'daily';
                } elseif ($row['qty'] === null || (isset($row['stock']) && !$q['auto'])) { // 재고가 있는데 적재 기준이 없으면 적힌 수량이 있어도 확인
                    $out['issues'][] = 'qty';
                }
            }
            if ($noClaim && $section === 'storage') {
                $out['areas'] = (bool)array_filter($it ? [$it] : $items, fn($x) => self::needsArea($x['data']));
                if ($unset = self::unsetMethod($row, $it, $items)) {
                    $out['notes'][] = 'method';
                    $out['as_daily'] = $unset;
                }
            }
            $lost = $noClaim && $section === 'storage' && ($row['qty'] ?? null) === null;
            $works = $moves = [];
            if ($section === 'handling' && $it) {
                $works = self::works($row, $items);
                $moves = ['수량' => (float)($row['qty'] ?? 1), self::PER_PLT => null, self::PER_ORDER => empty($row['order_done']) ? 1.0 : 0.0];
                if (self::perPallet($it['data']) || array_filter($works, fn($w) => self::perPallet($w['data']))) {
                    $moves[self::PER_PLT] = $plt = self::movePlt($row);
                    $out['pallet'] = ['plt' => $plt, 'per_plt' => $row['per_plt'] ?? null, 'area' => $row['area'] ?? null, 'auto' => !empty($row['per_plt']), 'center' => $row['per_center'] ?? null, 'code' => $row['per_code'] ?? null];
                    if ($plt === null) {
                        $out['issues'][] = 'qty';
                    } elseif (isset($row['plt'], $row['qty']) && !empty($row['per_plt']) && abs($row['plt'] - $plt) >= 0.01) {
                        $out['notes'][] = 'pltgap';
                    }
                }
                if (self::moveUnit($it['data']) !== '수량') {
                    $out['qty'] = $row['qty'] = $moves[self::moveUnit($it['data'])];
                    $out['qty_unit'] = self::moveUnit($it['data']);
                    $lost = $row['qty'] === null;
                    if (!$works && str_contains(self::squash(($row['type'] ?? '') . ($row['note'] ?? '') . ($row['memo'] ?? '')), '밀크런')) {
                        $out['notes'][] = 'nowork';
                    }
                }
                $workQty = [self::PER_ORDER => empty($row['work_done']) ? 1.0 : 0.0] + $moves; // 작업비가 붙는 첫 줄은 입출고비의 첫 줄과 다를 수 있음
                $out['works'] = array_map(fn($w) => ['label' => self::label($section, $w['data']), 'qty' => $workQty[self::moveUnit($w['data'])], 'unit' => $w['data']['price'] ?? null] + (self::perOrder($w['data']) ? ['order' => 1] : []), $works);
                if ($out['free_move'] = !empty($row['free']) || (self::perPallet($it['data']) && self::freeMove($row))) { // 비고만 보고 0원으로 하는 것은 청구단위가 파레트인 계약에서만. 그 밖의 계약은 금액이 저절로 바뀌지 않게
                    $out['notes'][] = 'freemove';
                }
            }
            $keys = $section === 'install' ? [$out['region'] ?? ''] : self::UNIT[$section];
            $priced = $it && ($section !== 'install' || $out['region']);
            foreach ($path as $k) {
                if (isset($q) && $q['auto'] && $q['unit'] === '평' && $q['plt'] !== null) { // 협력사에 따로 적은 반영평수 (12-24 사용자). 없으면 고객사와 같은 평수
                    $own = $k > 0 ? (float)($it['subs']['area'][$k - 1] ?? 0) : 0.0;
                    $row['qty'] = $own > 0 ? round($q['plt'] * $own, 3) : $q['qty'];
                    $qtys[$k] = $row['qty'];
                }
                $p = $priced ? self::price($it, $keys, $k) : null;
                $units[$k] = $p === 'real' ? null : $p;
                if ($p === 'real') {
                    $base[$k] = $noClaim ? null : (float)($row['amount'] ?? 0) * ($pay ?? 1); // 실비로 정한 단가는 원자료 금액 그대로. 금액이 없으면 모름
                } else {
                    $base[$k] = $p === null || $rates[$k] === null || $lost ? null : self::amount($section, $row, $p) * $rates[$k];
                    if ($section === 'parcel' && $base[$k] !== null) { // 택배비·작업비·합포장비를 정산서에 나눠 적음
                        $parts[$k] = array_map(fn($key) => round(self::amount($section, $row, (float)self::price($it, [$key], $k)) * $rates[$k], 2), array_combine($keys, $keys));
                    }
                }
                foreach ($works as $w) { // 작업비: 입출고비와 나눠 적음
                    $wp = self::price($w, $keys, $k);
                    $n = $workQty[self::moveUnit($w['data'])];
                    $parts[$k] ??= ['price' => $base[$k], 'work' => 0.0, 'work_units' => []];
                    $parts[$k]['work_units'][] = is_float($wp) ? $wp : null;
                    if (!is_float($wp)) { // 비어 있거나 실비인 작업비는 0원으로 넘기지 않음
                        $out['issues'][] = 'price';
                        $out['blank'][] = $names[$k] . ' 작업비';
                    }
                    $add = is_float($wp) && $n !== null ? round($wp * $n, 2) : null;
                    $parts[$k]['work'] = $add === null || $parts[$k]['work'] === null ? null : $parts[$k]['work'] + $add;
                    $base[$k] = $base[$k] === null || $add === null ? null : $base[$k] + $add;
                }
                if (!empty($out['free_move']) && $base[$k] !== null) {
                    $base[$k] = 0.0;
                    unset($parts[$k]);
                }
                if ($priced && ($p === null || ($p === 'real' && $noClaim))) {
                    $out['issues'][] = 'price';
                    $out['blank'][] = $names[$k];
                } elseif ($p === 0.0) { // 아직 안 적은 단가인지 무상인지 알 수 없어 확정할 때 물음 (12-27)
                    $out['notes'][] = 'zero';
                    $out['free'][] = $names[$k];
                }
            }
            if ($qtys) {
                $row['qty'] = $q['qty'];
            }
            $out['unit'] = $units[0];
        }
        if ($trip) {
            self::trip($contract, $trip, $path, $base, $units, $extras, $out);
        }
        $ref = trim((string)$sender) === '' ? null : self::level($contract, $section, $sender);
        $ref = in_array($ref, $path, true) ? $ref : null;
        // 추가비: 원자료의 금액과 같은 계약 줄을 찾음 (엑셀 "추가비등급"과 같은 방식)
        $known = $base;
        $cats = self::cats($section);
        foreach (self::EXTRAS as $k => $name) {
            $v = (float)($row[$k] ?? 0);
            if ($v == 0.0) {
                continue;
            }
            $fix = $row['fix'][$k] ?? null; // 담당자가 정한 종류와 단계별 금액 (12-24 사용자)
            // 본체·하체처럼 한 주문이 여러 줄이어도 추가비는 한 번 (12-24 사용자). 직접 정한 금액은 그대로 따름
            $once = $fix ? null : $row['once'][$k] ?? null;
            $many = $fix ? null : $row['many'][$k] ?? null;
            $hit = $once ? ['label' => "순번 {$once}에 한 번만 넣음", 'levels' => array_fill_keys($path, 0.0)] : ($many ? null : ($fix ? ['label' => empty($fix['none']) ? '직접 정함' : '추가비 없음', 'levels' => array_replace(array_fill_keys($path, null), array_intersect_key(array_map('floatval', $fix['levels']), array_flip($path)))]
                : ($section === 'parcel' && $k === 'other' ? self::fee($contract['items']['fee'] ?? [], $v, $ref, $path, $target('extra', $section, self::extraSource($k, $v))) : null)
                    ?? self::extra($contract, $k, $v, $ref, $names, $path, $target('extra', $section, self::extraSource($k, $v)), $out['base'] ?? null)));
            $as = $fix['as'] ?? $k;
            if (!$fix && !$once && $hit && !isset($cats[$k])) { // 미분류 금액을 계약 항목과 매칭했으면 그 항목의 종류로. 같은 종류가 이 주문에 이미 있으면 그대로 둠
                foreach (['lift' => '계단|양중'] + self::EXTRA_WORDS as $c => $word) {
                    if (isset(self::EXTRA_CATS[$c]) && preg_match("/$word/u", $hit['label']) && (float)($row[$c] ?? 0) == 0.0 && !isset($extras[$path[0]][$c])) {
                        $as = $c;
                        break;
                    }
                }
            }
            $out['extras'][] = ['key' => $k, 'name' => $cats[$k] ?? $name, 'as' => $as, 'as_name' => $cats[$as] ?? null, 'claim' => $v, 'src' => self::extraSource($k, $v), 'found' => (bool)$hit, 'label' => $hit['label'] ?? null]
                + ($once ? ['once' => $once] : []) + ($many ? ['many' => $many] : []) + ($fix ? ['by' => $fix['by'] ?? null, 'at' => $fix['at'] ?? null, 'none' => !empty($fix['none'])] : []);
            foreach ($path as $l) {
                $e = $hit ? $hit['levels'][$l] : null;
                $extras[$l][$as] = $e;
                $base[$l] = $base[$l] === null || $e === null ? null : $base[$l] + $e;
                $known[$l] = $known[$l] === null ? null : $known[$l] + ($e ?? 0);
                if ($e === null) {
                    $out['issues'][] = 'extra';
                }
            }
        }
        if ($section === 'handling' && self::held($row)) { // 취소·보류: 모든 단계 0원. 단가나 수량을 몰라도 확인할 것이 없음. 줄은 정산서에 남음
            $base = $known = array_fill_keys($path, 0.0);
            $extras = $parts = [];
            $out['issues'] = array_intersect($out['issues'], ['contract', 'worker']);
            $out['notes'] = ['held'];
            $out['blank'] = [];
            $out['free_move'] = $out['held'] = true;
        }
        if ($pay === 0.0) { // 0원이므로 단가를 찾지 못해도 확인할 것이 없음
            $base = $known = array_fill_keys($path, 0.0);
            $out['issues'] = array_intersect($out['issues'], ['contract', 'worker']);
            $out['notes'] = array_values(array_diff($out['notes'], ['zero']));
            $out['blank'] = [];
        }
        $round = fn($v) => $v === null ? null : round($v, 2);
        $out['levels'] = array_map(fn($k) => ['level' => $k, 'name' => $names[$k], 'amount' => $round($base[$k]), 'known' => $round($known[$k]),
            'unit' => $units[$k] ?? null, 'rate' => $section === 'install' ? $rates[$k] : $pay] + (isset($extras[$k]) ? ['extras' => $extras[$k]] : []) + (isset($parts[$k]) ? ['parts' => $parts[$k]] : []) + (isset($qtys[$k]) ? ['qty' => $qtys[$k]] : []), $path);
        self::crewFee(self::chain($contract, $section), $base, $extras, $out);
        $out['expected'] = $round($base[0]);
        if ($ref !== null) {
            self::compare($section, $row, $ref, $names[$ref], $units[$ref] ?? null, $section === 'install' ? $rates[$ref] : null, $round($base[$ref]), $out);
        }
        $out['issues'] = array_values(array_unique($out['issues']));
        $out['blank'] = array_values(array_unique($out['blank']));
        $out['notes'] = array_values(array_unique($out['notes']));
        return $out;
    }

    /**
     * 설치팀 단계는 설치금액에서 그 고객사 계약의 권역별 수수료율을 뺀 실지급액으로 (12-31 사용자 "수수료율을 뺀 금액으로 손익율이 나오게").
     * 추가비는 수수료를 떼지 않음. 요율이 비어 있으면 0%로 보지 않고 확인할 것으로 둠. base = 수수료를 떼기 전 설치금액, unit 은 계약 단가 그대로
     */
    private static function crewFee(array $chain, array $base, array $extras, array &$out): void
    {
        foreach ($out['levels'] as &$l) {
            $k = $l['level'];
            if (!in_array($k, $chain['crew'] ?? [], true) || !$out['region']) {
                continue;
            }
            $gross = $l['known'] === null ? null : round($l['known'] - array_sum(array_map('floatval', $extras[$k] ?? [])), 2);
            $rate = $chain['crew_rates'][$out['region']] ?? null;
            $l['base'] = $gross;
            if ($gross === null) {
                continue;
            }
            if ($rate === null && $gross != 0.0) {
                $l['amount'] = $l['known'] = null;
                $out['issues'][] = 'crewrate';
                continue;
            }
            $l['fee_rate'] = (float)$rate;
            $l['fee'] = round($gross * (float)$rate / 100, 2);
            foreach (['amount', 'known'] as $n) {
                $l[$n] = $l[$n] === null ? null : round($l[$n] - $l['fee'], 2);
            }
        }
        unset($l);
    }

    /** 택배 줄에 지불조건의 청구율을 적용: 원자료 금액에 곱하고, 0%면 기타비용도 청구하지 않음. file = 파일에 적힌 금액 */
    private static function applyPay(string $section, array &$row, array $names, array &$out): void
    {
        $pay = $section === 'parcel' ? self::pay($names, $row['pay'] ?? null) : null;
        if (!$pay) {
            return;
        }
        $out['pay'] = $pay + ['file' => $out['claim']];
        if ($pay['rate'] === null) {
            $out['notes'][] = 'payterm';
            return;
        }
        $out['rate'] = $pay['rate'];
        if ($pay['rate'] === 0.0) {
            $row = array_diff_key($row, self::EXTRAS);
        }
        if ($out['claim'] !== null) {
            $out['claim'] = self::claim(['amount' => (float)($row['amount'] ?? 0) * $pay['rate']] + $row);
        }
    }

    /**
     * 수송 정산의 배차 금액이 계약 단가보다 먼저 (12-24 사용자): 고객사 운임 = 계약사, 매입 운임 = 1차 협력사, 수송 운임 = 수송협력사.
     * 배차에 없는 단계만 계약 단가로 계산. 배차에 아직 0원이거나 계약에 없는 협력사면 조용히 넘기지 않고 확인하게 함
     */
    private static function trip(array $contract, array $trip, array $path, array &$base, array &$units, array &$extras, array &$out): void
    {
        $at = [];
        $lost = [];
        foreach ([['purchase', $trip['carrier'], 1], ['haul', $trip['haul_carrier'], 2]] as [$k, $name, $i]) {
            if ($name === null) {
                continue;
            }
            $l = self::level($contract, 'transport', $name);
            if ($l !== null && in_array($l, $path, true)) {
                $at[$l] ??= [$trip[$k], $trip['extra'][$i], $name];
            } else {
                $lost[] = $name;
            }
        }
        $at[0] = [$trip['sale'], $trip['extra'][0], '고객사'];
        $zero = [];
        foreach ($at as $l => [$amount, $extra, $name]) {
            if ((float)$amount == 0.0) {
                $zero[] = $name;
                continue;
            }
            $base[$l] = (float)$amount;
            $units[$l] = (float)$amount - (float)$extra;
            $extras[$l] = (float)$extra != 0.0 ? ['other' => (float)$extra] : [];
        }
        $names = self::names($contract, 'transport');
        $blank = array_values(array_filter($path, fn($l) => $base[$l] === null));
        if (!array_diff($blank, array_keys($at))) { // 배차에 없는 단계의 금액을 모두 알면 계약 단가를 찾지 못한 것은 문제가 아님
            $out['issues'] = array_values(array_diff($out['issues'], ['item', 'split', 'twin', 'price']));
        }
        $out['blank'] = array_values(array_intersect($out['blank'], array_map(fn($l) => $names[$l], $blank)));
        $out['unit'] = $units[0] ?? null;
        $out['trip'] = array_intersect_key($trip, array_flip(['no', 'sale', 'purchase', 'haul', 'carrier', 'haul_carrier']));
        $free = array_values(array_intersect($out['free'] ?? [], array_map(fn($l) => $names[$l], array_filter($path, fn($l) => $base[$l] === 0.0))));
        $out['notes'] = $free ? $out['notes'] : array_values(array_diff($out['notes'], ['zero']));
        $out['free'] = $free;
        if ($zero) {
            $out['issues'][] = 'tripblank';
            $out['why'] = '수송 정산에 운임이 0원입니다: ' . implode(', ', $zero);
        }
        if ($lost) {
            $out['issues'][] = 'tripwho';
            $out['why'] = '배차의 협력사가 계약의 운송비 정산구조에 없습니다: ' . implode(', ', $lost);
        }
    }

    /** 원자료를 준 협력사가 계약에 있으면 파일의 단가·청구율·금액을 그 협력사의 계약 금액과 대조 (엑셀 "정산검증"의 오차). 참고일 뿐 확정을 막지 않음 */
    private static function compare(string $section, array $row, int $level, string $name, ?float $unit, ?float $rate, ?float $amount, array &$out): void
    {
        $out['ref'] = ['level' => $level, 'name' => $name, 'unit' => $unit, 'rate' => $rate, 'amount' => $amount];
        if ($rate !== null && isset($row['rate']) && abs((float)$row['rate'] - $rate) >= 0.0005) {
            $out['notes'][] = 'ratio';
        }
        // 택배비 단가는 운임만 적는 곳이 많아 합계로만 비교. 청구율 칸이 없는 양식은 단가에 청구율을 미리 곱해 적기도 함
        if ($unit !== null && isset($row['unit']) && $section !== 'parcel' && abs((float)$row['unit'] - $unit) >= 1
            && (isset($row['rate']) || $rate === null || abs((float)$row['unit'] - $unit * $rate) >= 1)) {
            $out['notes'][] = 'unit';
        }
        if ($amount !== null && $out['claim'] !== null) {
            $out['diff'] = round($out['claim'] - $amount, 2);
            $gap = self::gaps($section, $out, $row, array_column($out['levels'], null, 'level')[$level]['extras'] ?? [], $out['diff']);
            if (abs($out['diff']) >= 1 && abs($gap['base'] + array_sum($gap['extras'])) >= 1) {
                $out['notes'][] = 'diff';
            }
        }
    }

    /** 단계별 청구율. 정상 배송인데 계약에 청구율 항목이 없으면 100% */
    private static function rates(array $contract, array $row, array $names, array $path, callable $target, array &$out): array
    {
        $std = self::delivery($row);
        $src = self::deliverySource($row);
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
        if (in_array(null, $rates, true)) {
            $out['issues'][] = 'rate';
        }
        return $rates;
    }

    /** 추가비 항목의 고객사 금액. 'real' = 실비 */
    public static function extraPrice(array $it): float|string|null
    {
        return self::price($it, ['price'], 0) ?? self::price($it, ['removal'], 0);
    }

    /**
     * 한 주문(본체·하체 등 여러 줄)에 같은 추가비가 되풀이해 적혔을 때 (12-24 사용자 "하나의 주문건으로 봐야해").
     * 금액이 같으면 한 줄에만 넣고(once = 넣은 순번), 다르면 확인할 주문으로 남김(many = 적힌 금액들). 한 줄에만 적힌 금액은 그대로
     * @param array<int|string,array{order:?string,no:int,data:array}> $rows 제외하지 않은 줄. order 가 null 이면 묶지 않음
     * @return array<int|string,array{once?:array,many?:array}>
     */
    public static function onceExtras(array $rows): array
    {
        $by = $out = [];
        foreach ($rows as $id => $r) {
            foreach ($r['order'] === null ? [] : array_keys(self::EXTRAS) as $k) {
                if ((float)($r['data'][$k] ?? 0) != 0.0) {
                    $by[$r['order']][$k][$id] = (float)$r['data'][$k];
                }
            }
        }
        foreach ($by as $kinds) {
            foreach ($kinds as $k => $list) {
                if (count($list) < 2) {
                    continue;
                }
                $fixed = array_filter(array_keys($list), fn($id) => isset($rows[$id]['data']['fix'][$k]));
                $first = reset($fixed) ?: array_key_first($list); // 직접 정한 줄이 있으면 그 줄이 이 주문의 추가비
                foreach ($list as $id => $_) {
                    if (count(array_unique($list)) > 1) {
                        $out[$id]['many'][$k] = implode(', ', array_map(fn($i) => "순번 {$rows[$i]['no']}: " . number_format($list[$i]), array_keys($list)));
                    } elseif ($id !== $first) {
                        $out[$id]['once'][$k] = $rows[$first]['no'];
                    }
                }
            }
        }
        return $out;
    }

    /** 원자료의 추가비 − 그 단계의 추가비, 종류마다. once = 같은 주문에 되풀이해 적혀 한 번만 넣은 금액 @return array<string,float> */
    public static function extraDiff(array $calc, array $data, array $extras): array
    {
        $out = [];
        $list = $calc['extras'] ?? array_map(fn($k) => ['key' => $k, 'claim' => (float)($data[$k] ?? 0)], array_keys(self::EXTRAS));
        foreach ($list as $e) {
            $k = empty($e['once']) ? $e['as'] ?? $e['key'] : 'once';
            $out[$k] = ($out[$k] ?? 0.0) + (float)$e['claim'];
        }
        foreach ($extras as $k => $v) {
            $out[$k] = ($out[$k] ?? 0.0) - (float)$v;
        }
        return array_filter(array_map(fn($v) => round($v, 2), $out));
    }

    /**
     * 파일의 부가세 포함 금액을 1.1로 나눈 값과 계약 금액이 같은 단가인지 (12-26 사용자 "단가 오차 1원도 1.1나누기 오차").
     * 계약에는 원 단위로 적으므로 2,350 ÷ 1.1 = 2,136.36 이 2,136 또는 2,137 로 적혀 있으면 같음. 부가세를 더해 비교하면 1.1원 안쪽.
     * 1.1을 곱해 원 단위로 떨어지지 않는 값은 부가세를 나눈 금액이 아니므로 1원 차이도 진짜 차이. $qty 개를 곱한 금액이면 한 개로 비교
     */
    public static function sameNet(float $claim, float $amount, float $qty = 1.0): bool
    {
        $qty = $qty > 0 ? $qty : 1.0;
        $gross = $claim / $qty * 1.1;
        return abs($gross - round($gross)) < 0.02 && abs(round($gross) - $amount / $qty * 1.1) < 1.1 - 0.02;
    }

    /**
     * 원자료 − 그 단계의 정산 금액을 품목 금액(base)과 추가비 종류로 나눔. 택배비·반품비는 부가세를 나누며 생긴 끝수를 차이로 보지 않음 (정산 금액은 늘 계약 금액 그대로)
     * @param float $diff 나누기 전의 차이
     * @return array{base:float,extras:array<string,float>,cut:float} cut = 품목 금액에서 끝수로 보고 뺀 차이
     */
    public static function gaps(string $section, array $calc, array $data, array $extras, float $diff): array
    {
        $gap = self::extraDiff($calc, $data, $extras);
        $base = $diff - array_sum($gap);
        if (self::base($section) !== 'parcel') {
            return ['base' => $base, 'extras' => $gap, 'cut' => 0.0];
        }
        $asked = self::extraDiff($calc, $data, []); // 원자료의 추가비
        $claim = (float)($calc['claim'] ?? 0) - array_sum($asked);
        foreach ($gap as $k => $v) {
            if ($k !== 'once' && isset($asked[$k]) && self::sameNet($asked[$k], $asked[$k] - $v)) {
                unset($gap[$k]);
            }
        }
        $same = self::sameNet($claim, $claim - $base, (float)($data['qty'] ?? 1));
        return ['base' => $same ? 0.0 : $base, 'extras' => $gap, 'cut' => $same ? $base : 0.0];
    }

    /** 추가비를 계약의 추가비 줄과 매칭할 때의 열쇠 (settlement_maps.src, kind = extra): 종류와 금액. 금액이 다르면 계약의 다른 등급 */
    public static function extraSource(string $key, float $v): string
    {
        return self::EXTRAS[$key] . ' | ' . number_format($v, floor($v) == $v ? 0 : 2, '.', '');
    }

    /** 추가비가 계약의 실비 줄과 맞는지 (층당 추가비는 여러 층까지). $saved = 담당자가 골라 둔 계약 줄 @return array{label:string,levels:array}|null */
    private static function extra(array $contract, string $key, float $v, ?int $ref, array $names, array $path, ?string $saved = null, ?string $grade = null): ?array
    {
        $at = [];
        foreach ($path as $k) {
            $at[$k] = $k === 0 ? 0 : self::level($contract, 'extra', $names[$k]);
        }
        $lines = $contract['items']['extra'] ?? [];
        $tiers = $ref !== null ? [$ref] : array_reverse($path);
        $find = function (array $its, bool $any) use ($tiers, $key, $v, $at, $path): ?array {
            foreach ($tiers as $k) {
                if ($at[$k] !== null && ($hit = self::extraAt(['items' => ['extra' => $its]], $key, $v, $at[$k], $at, $path, $any))) {
                    return $hit;
                }
            }
            return null;
        };
        // 금액이 원자료와 달라도 고른 줄의 계약 금액으로 (원자료는 참고)
        $of = function (array $it) use ($key, $v, $at): array {
            $cols = $key === 'lower' && self::price($it, ['removal'], 0) !== null ? ['removal'] : ['price'];
            return ['label' => self::label('extra', $it['data']), 'levels' => array_map(fn($l) => ($p = $l === null ? null : self::price($it, $cols, $l)) === 'real' ? $v : $p, $at)];
        };
        if ($saved !== null && ($mine = array_values(array_filter($lines, fn($it) => self::squash(self::label('extra', $it['data'])) === self::squash($saved))))) {
            return $find($mine, true) ?? (count($mine) === 1 ? $of($mine[0]) : null); // 이름표가 같은 줄이 여럿이면 금액이 맞는 줄만
        }
        // 정산등급을 적은 줄은 그 정산등급의 품목에만 (12-24 사용자 "양중비외 실비도 정산등급을 만드는게"). 비운 줄은 모든 품목
        $settle = fn(array $it) => self::squash((string)($it['data']['settle'] ?? ''));
        $same = array_values(array_filter($lines, fn($it) => $settle($it) !== '' && $settle($it) === self::squash((string)$grade)
            && (($key === 'lower' && self::price($it, ['removal'], 0) !== null) || preg_match('/' . self::EXTRA_WORDS[$key] . '/u', self::squash(($it['data']['kind'] ?? '') . ($it['data']['item'] ?? ''))))));
        if ($same) {
            $hit = $find($same, false);
            if ($hit || (count($same) === 1 && !self::price($same[0], ['per_floor'], 0) && !in_array(null, ($one = $of($same[0]))['levels'], true))) {
                return $hit ?? $one;
            }
        }
        // 계약 품목의 정산등급(적지 않은 품목은 품목명·규격, $grade 와 같은 이름)에 붙인 줄은 다른 품목에 쓰지 않음
        $goods = [];
        foreach (['install', 'parcel'] as $sec) {
            foreach ($contract['items'][$sec] ?? [] as $it) {
                $goods[] = self::squash(self::baseLabel($sec, $it['data']));
            }
        }
        $contract['items']['extra'] = array_values(array_filter($lines, fn($it) => $settle($it) === '' || !in_array($settle($it), $goods, true)));
        // 원자료를 준 협력사의 단가와 맞는 줄. 누가 준 자료인지 모르면 아래 단계부터 같은 금액을 찾음
        return $find($contract['items']['extra'], false);
    }

    private static function extraAt(array $contract, string $key, float $v, int $mine, array $at, array $path, bool $any = false): ?array
    {
        $real = null;
        foreach ($contract['items']['extra'] ?? [] as $it) {
            $text = self::squash(($it['data']['kind'] ?? '') . ($it['data']['item'] ?? ''));
            $lower = $key === 'lower' && self::price($it, ['removal'], $mine) !== null; // 내림서비스는 별도 칸에 적기도 함
            if (!$any && !$lower && !preg_match('/' . self::EXTRA_WORDS[$key] . '/u', $text)) {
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

    /**
     * 처리 방법대로 단계별 금액을 정함. settled = 고객사 청구 금액(계약사가 받는 금액), 아직 정할 수 없으면 null
     *   contract 계약대로(중복 등 확인만 필요한 줄) / real 계약에 없는 추가비·기타를 모든 단계에 실비로 / manual 단계별 금액을 직접 적음 / exclude 제외
     */
    public static function settle(array $calc, ?string $resolve, array $data = []): array
    {
        $calc['settled'] = null;
        if (in_array($resolve, ['exclude', 'manual'], true)) { // 빼거나 금액을 직접 적은 줄은 계약 단가 0원과 상관없음
            $calc['notes'] = array_values(array_diff($calc['notes'] ?? [], ['zero']));
        }
        if ($resolve === 'exclude') {
            return ['settled' => 0.0] + $calc;
        }
        if (!$calc['levels'] || in_array('worker', $calc['issues'], true) || ($calc['issues'] && !in_array($resolve, ['contract', 'real', 'manual'], true))) {
            return $calc;
        }
        foreach ($calc['levels'] as &$l) {
            if ($resolve === 'manual') {
                $v = $data['manual'][$l['level']] ?? null;
                unset($l['base'], $l['fee'], $l['fee_rate']); // 직접 적은 금액이 곧 지급 금액
                $l = ['amount' => is_numeric($v) ? round((float)$v, 2) : null, 'unit' => null, 'rate' => null, 'extras' => [], 'parts' => null] + $l;
            } elseif ($resolve === 'real' && $l['known'] !== null) {
                $l['amount'] = $l['known'];
                foreach ($l['extras'] ?? [] as $k => $e) {
                    if ($e === null && isset($data[$k])) {
                        $l['extras'][$k] = (float)$data[$k];
                        $l['amount'] = round($l['amount'] + (float)$data[$k], 2);
                    }
                }
            }
        }
        unset($l);
        $calc['settled'] = in_array(null, array_column($calc['levels'], 'amount'), true) ? null : $calc['levels'][0]['amount'];
        return $calc;
    }

    /** v166 까지 확정한 줄: 마지막 단계가 원자료를 준 협력사이고 settled 가 그 협력사 지급액이었음 → 지금 모양으로 */
    public static function upgrade(array $calc): array
    {
        if (isset($calc['v']) || !$calc) {
            return $calc;
        }
        $levels = $calc['levels'] ?? [];
        if ($levels) {
            $levels[count($levels) - 1]['amount'] = $calc['settled'] ?? null;
        }
        return ['levels' => $levels, 'settled' => $levels[0]['amount'] ?? null, 'notes' => [], 'peers' => [], 'blank' => []] + $calc;
    }

    /** 공급가·부가세·합계. 착불비(현금수금)는 부가세가 든 금액이라 1.1 로 나눠 뺌 (정산본 거래명세표와 같은 식) */
    public static function totals(float $sum, float $cod): array
    {
        $supply = round($sum - $cod / 1.1);
        $vat = round($supply * 0.1);
        return ['supply' => $supply, 'vat' => $vat, 'total' => $supply + $vat];
    }
}
