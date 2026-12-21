<?php
declare(strict_types=1);

namespace App\Modules\Transport;

/** 카톡·문자로 보낼 배차 안내 문구 */
class MessageText
{
    private const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

    public static function when(?string $dt): string
    {
        if (!$dt) {
            return '-';
        }
        $t = strtotime($dt);
        return date('n/j', $t) . '(' . self::WEEK[(int)date('w', $t)] . ') ' . date('H:i', $t);
    }

    /**
     * @param string $audience customer 고객사 / driver 기사 / carrier 협력사
     */
    public static function build(array $d, string $audience): string
    {
        $lines = [];
        $lines[] = '[BP프렌즈 배차 안내] ' . $d['dispatch_no'];
        if ($audience === 'customer') {
            $lines[] = '화주: ' . $d['customer_name'];
        }
        // 일회성 장소의 현장 담당자는 협력사·기사에게만 (12-21 사용자 결정)
        $site = function (?string $name, ?string $phone) use (&$lines, $audience) {
            $c = $audience === 'customer' ? '' : DispatchController::contactText($name, $phone);
            if ($c !== '') {
                $lines[] = '  현장 담당: ' . $c;
            }
        };
        $lines[] = '상차: ' . self::when($d['load_at']) . ' ' . DispatchController::placeText($d['origin'], $d['origin_address'] ?? null);
        $site($d['origin_contact_name'] ?? null, $d['origin_contact_phone'] ?? null);
        $via = DispatchController::waypointAddresses($d['waypoints'] ?? '', $d['waypoint_addresses'] ?? '');
        $viaC = DispatchController::waypointContacts($d['waypoints'] ?? '', $d['waypoint_contacts'] ?? '');
        foreach (DispatchController::waypointList($d['waypoints'] ?? '') as $i => $w) {
            $lines[] = '경유: ' . DispatchController::placeText($w, $via[$i] ?? null);
            $site($viaC[$i]['name'] ?? null, $viaC[$i]['phone'] ?? null);
        }
        $lines[] = '하차: ' . ($d['requested_arrival_at'] ? self::when($d['requested_arrival_at']) . ' ' : '') . DispatchController::placeText($d['destination'], $d['destination_address'] ?? null);
        $site($d['destination_contact_name'] ?? null, $d['destination_contact_phone'] ?? null);
        if ($d['eta_at']) {
            $lines[] = '도착 예정: ' . self::when($d['eta_at']);
        }
        $cargo = array_filter([
            $d['vehicle_type'] ?? null,
            $d['body_type'] ?? null,
            $d['pallets'] ? '파렛트 ' . rtrim(rtrim((string)$d['pallets'], '0'), '.') : null,
            $d['handling'] ?? null,
        ]);
        if ($cargo) {
            $lines[] = '화물: ' . implode(' · ', $cargo);
        }
        if ($audience !== 'driver' && ($d['plate_no'] || $d['driver_name'])) {
            $lines[] = '차량: ' . trim(($d['plate_no'] ?? '') . ' ' . ($d['driver_name'] ?? '') . ' 기사');
            if ($d['driver_phone']) {
                $lines[] = '기사 연락처: ' . $d['driver_phone'];
            }
        }
        if ($audience === 'carrier' && isset($d['purchase_amount']) && $d['purchase_amount']) {
            $lines[] = '운임: ' . number_format((int)$d['purchase_amount']) . '원';
        }
        return implode("\n", $lines);
    }

    /** 협력사 입력 요청 (카톡 텍스트 템플릿 200자 제한 안쪽) */
    public static function carrierRequest(array $d): string
    {
        $s = "[BP프렌즈 배차 요청] {$d['dispatch_no']}\n"
            . self::when($d['load_at']) . " {$d['origin']} → " . (($w = count(DispatchController::waypointList($d['waypoints'] ?? ''))) ? "경유 {$w}곳 → " : '') . $d['destination']
            . ($d['vehicle_type'] ? " · {$d['vehicle_type']}" : '')
            . (!empty($d['body_type']) ? " {$d['body_type']}" : '')
            . "\n링크에서 기사명·연락처·차량번호·도착예정·운임을 입력해 주세요.";
        return mb_substr($s, 0, 190);
    }
}
