<?php
declare(strict_types=1);

namespace App\Modules\Transport;

/** 카톡·문자로 보낼 배차 안내 문구 */
class MessageText
{
    private const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

    /** "12/21(월) 09:00". now 를 주면 시간 대신 그 글자 (예: "12/21(월) 즉시상차") */
    public static function when(?string $dt, ?string $now = null): string
    {
        if (!$dt) {
            return '-';
        }
        $t = strtotime($dt);
        return date('n/j', $t) . '(' . self::WEEK[(int)date('w', $t)] . ') ' . ($now ?? date('H:i', $t));
    }

    /**
     * 배차 요청서 양식 (12-21 사용자 지정)
     * @param string $audience customer 고객사 / driver 기사 / carrier 협력사 / warehouse 입출고 담당자
     */
    public static function build(array $d, string $audience): string
    {
        if ($audience === 'warehouse') {
            return self::confirmed($d);
        }
        $lines = [$audience === 'customer' ? '[배차 안내]' : '[배차 요청서]', ''];
        $lines[] = '* 배차번호 : ' . $d['dispatch_no'];
        if ($audience === 'customer' && !empty($d['customer_name'])) {
            $lines[] = '* 고객사 : ' . $d['customer_name'];
        }
        $lines[] = '* 상차일 : ' . self::when($d['load_at'], !empty($d['load_now']) ? '즉시상차' : null);
        $lines[] = '* 하차일 : ' . ($d['requested_arrival_at'] ? self::when($d['requested_arrival_at'], !empty($d['unload_now']) ? '즉시하차' : null) : '협의');
        // 차량톤수 : 11톤 윙바디 / 파레트 (수작업 여부·파렛트 유형·파렛트 수)
        $car = trim(($d['vehicle_type'] ?? '') . ' ' . ($d['body_type'] ?? ''));
        $cargo = implode(' · ', array_filter([
            $d['handling'] ?? null,
            $d['pallet_type'] ?? null,
            !empty($d['pallets']) ? '파렛트 ' . rtrim(rtrim((string)$d['pallets'], '0'), '.') . '개' : null,
        ]));
        $lines[] = '* 차량톤수 : ' . ($car !== '' ? $car : '-') . ($cargo !== '' ? ' / ' . $cargo : '');
        // 1. 상차지, 2. 경유지…, 마지막 하차지 (경로 순서)
        $stops = [['상차지', $d['origin'], $d['origin_address'] ?? null, $d['origin_contact_name'] ?? null, $d['origin_contact_phone'] ?? null]];
        $via = DispatchController::waypointAddresses($d['waypoints'] ?? '', $d['waypoint_addresses'] ?? '');
        $viaC = DispatchController::waypointContacts($d['waypoints'] ?? '', $d['waypoint_contacts'] ?? '');
        foreach (DispatchController::waypointList($d['waypoints'] ?? '') as $i => $w) {
            $stops[] = ['경유지', $w, $via[$i] ?? null, $viaC[$i]['name'] ?? null, $viaC[$i]['phone'] ?? null];
        }
        $stops[] = ['하차지', $d['destination'], $d['destination_address'] ?? null, $d['destination_contact_name'] ?? null, $d['destination_contact_phone'] ?? null];
        foreach ($stops as $n => [$label, $name, $address, $cname, $cphone]) {
            [$addr, $who] = self::stop((string)$name, $address, $cname, $cphone);
            $lines[] = '';
            $lines[] = ($n + 1) . '. ' . $label . ' : ' . $name;
            $lines[] = '* 주소 : ' . ($addr !== '' ? $addr : '-');
            $lines[] = '* 담당자 : ' . ($who !== '' ? $who : '-');
        }
        // 고객사 [배차 안내]: 맨 아래 차량번호·기사명·연락처·비고 (12-21 사용자 양식). 비고 = 배차 비고 (협력사가 링크로 적은 비고는 안 넣음)
        if ($audience === 'customer') {
            $note = trim((string)($d['dispatch_note'] ?? ''));
            array_push($lines, '',
                '* 차량번호 : ' . trim((string)($d['plate_no'] ?? '')),
                '* 기사명 : ' . trim((string)($d['driver_name'] ?? '')),
                '* 연락처 : ' . trim((string)($d['driver_phone'] ?? '')),
                '* 입차 예정 : ' . (empty($d['entry_at']) ? '' : self::when($d['entry_at'])),
                '* 비  고 : ' . $note);
            return implode("\n", array_map('rtrim', $lines));
        }
        $extra = [];
        if ($audience !== 'driver' && ($d['plate_no'] || $d['driver_name'])) {
            $extra[] = '* 차량 : ' . trim(($d['plate_no'] ?? '') . ($d['driver_name'] ? ' ' . $d['driver_name'] . ' 기사' : '')) . ($d['driver_phone'] ? ' / ' . $d['driver_phone'] : '');
        }
        // 운임은 문구에 넣지 않음 (12-26 사용자: 카톡으로 보낼 때 운임 정보 안 뜨게). 입력 링크 화면의 안내 단가는 따로
        if (trim((string)($d['dispatch_note'] ?? '')) !== '') {
            $extra[] = '* 비고 : ' . trim((string)$d['dispatch_note']);
        }
        if ($extra) {
            $lines[] = '';
            array_push($lines, ...$extra);
        }
        return implode("\n", $lines);
    }

    /**
     * 입출고 담당자에게 보내는 [배차확정] (12-26 사용자 양식). 운임 없음, 장소는 이름만
     */
    private static function confirmed(array $d): string
    {
        $car = trim(($d['vehicle_type'] ?? '') . ' ' . ($d['body_type'] ?? ''));
        $lines = ['[배차확정]', '',
            '* 배차번호 : ' . $d['dispatch_no'],
            '* 상차일 : ' . self::when($d['load_at'], !empty($d['load_now']) ? '즉시상차' : null),
            '* 하차일 : ' . ($d['requested_arrival_at'] ? self::when($d['requested_arrival_at'], !empty($d['unload_now']) ? '즉시하차' : null) : '협의'),
            '* 차량톤수 : ' . ($car !== '' ? $car : '-'),
            ''];
        $stops = array_merge([['상차지', $d['origin']]], array_map(fn($w) => ['경유지', $w], DispatchController::waypointList($d['waypoints'] ?? '')), [['하차지', $d['destination']]]);
        foreach ($stops as $n => [$label, $name]) {
            $lines[] = ($n + 1) . '. ' . $label . ' : ' . $name;
        }
        array_push($lines, '', '',
            '* 차량번호 : ' . trim((string)($d['plate_no'] ?? '')),
            '* 기사명 : ' . trim((string)($d['driver_name'] ?? '')),
            '* 연락처 : ' . trim((string)($d['driver_phone'] ?? '')),
            '* 입차 예정 : ' . (empty($d['entry_at']) ? '' : self::when($d['entry_at'])),
            '* 비  고 : ' . trim((string)($d['dispatch_note'] ?? '')));
        return implode("\n", array_map('rtrim', $lines));
    }

    /**
     * 장소 하나의 [주소, "담당자 / 연락처"]. 일회성 장소는 배차에 적은 주소·현장 담당자, 등록 센터는 센터의 주소·담당자
     */
    private static function stop(string $name, ?string $address, ?string $cname, ?string $cphone): array
    {
        $who = fn($n, $p) => implode(' / ', array_filter([trim((string)$n), trim((string)$p)], fn($x) => $x !== ''));
        if (trim((string)$address) !== '') {
            return [trim((string)$address), $who($cname, $cphone)];
        }
        $cid = \App\Modules\Core\CenterController::idByName($name);
        $c = $cid ? \App\Core\Db::one('SELECT address, address_detail, contact_name, contact_phone FROM centers WHERE id = ?', [$cid]) : null;
        if (!$c) {
            return ['', $who($cname, $cphone)];
        }
        return [trim($c['address'] . ' ' . $c['address_detail']), $who($c['contact_name'], $c['contact_phone'])];
    }

    /** 협력사 입력 요청 (카톡 텍스트 템플릿 200자 제한 안쪽) */
    public static function carrierRequest(array $d): string
    {
        $s = "[BP프렌즈 배차 요청] {$d['dispatch_no']}\n"
            . self::when($d['load_at'], !empty($d['load_now']) ? '즉시상차' : null) . " {$d['origin']} → " . (($w = count(DispatchController::waypointList($d['waypoints'] ?? ''))) ? "경유 {$w}곳 → " : '') . $d['destination']
            . ($d['vehicle_type'] ? " · {$d['vehicle_type']}" : '')
            . (!empty($d['body_type']) ? " {$d['body_type']}" : '')
            . "\n링크에서 차량번호·기사명·기사 연락처·비고·안내 단가를 입력해 주세요.";
        return mb_substr($s, 0, 190);
    }
}
