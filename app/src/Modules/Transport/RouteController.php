<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Region;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/**
 * 운송 거리·소요 시간 자동 계산 (네이버 클라우드 Maps: Geocoding + Directions 5)
 * 키는 app/config/naver_maps.php 에서 읽음: return ['id' => Client ID, 'secret' => Client Secret];
 * 키 파일이 없으면 자동 계산 없이 직접 입력
 */
class RouteController
{
    private const BASE = 'https://maps.apigw.ntruss.com';

    public static function enabled(): bool
    {
        return self::key() !== null;
    }

    public function calc(Request $req): array
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        if (!self::enabled()) {
            throw new HttpException(409, '지도 키가 아직 등록되지 않았습니다.');
        }
        $in = $req->input();
        $names = DispatchController::waypointList($in['waypoints'] ?? []);
        $addresses = DispatchController::waypointAddresses($in['waypoints'] ?? [], $in['waypoint_addresses'] ?? []);
        array_unshift($addresses, (string)Input::str($in, 'origin_address', 200));
        $addresses[] = (string)Input::str($in, 'destination_address', 200);
        array_unshift($names, (string)Input::str($in, 'origin', 150));
        $names[] = (string)Input::str($in, 'destination', 150);
        $points = array_map([$this, 'locate'], $names, $addresses);
        $q = ['start' => array_shift($points), 'goal' => array_pop($points), 'option' => 'traoptimal'];
        if ($points) {
            $q['waypoints'] = implode('|', $points);
        }
        $r = $this->get('/map-direction/v1/driving', $q);
        $s = $r['route']['traoptimal'][0]['summary'] ?? null;
        if ((int)($r['code'] ?? -1) !== 0 || !$s) {
            $why = [1 => '출발지와 도착지가 같습니다.', 2 => '출발지나 도착지가 도로 근처가 아닙니다.', 3 => '자동차 길을 찾을 수 없습니다.',
                4 => '경유지가 도로 근처가 아닙니다.', 5 => '경유지를 지나는 거리가 너무 깁니다(1,500km 이상).'][(int)($r['code'] ?? -1)] ?? '';
            throw new HttpException(422, trim('이 구간의 길을 찾지 못했습니다. ' . $why));
        }
        return [
            'distance_km' => round((int)$s['distance'] / 1000, 1),
            'duration_min' => (int)ceil((int)$s['duration'] / 60000),
        ];
    }

    /**
     * 도로명 주소처럼 읍면동이 적혀 있지 않은 주소의 읍·면·동(법정동)을 지도 주소 검색으로 찾음.
     * 키가 없거나 못 찾으면 null (저장은 그대로 진행)
     */
    public static function dongOf(string $address): ?string
    {
        return self::regionOf($address)[2];
    }

    /**
     * 주소 → [시도(짧은 이름), 시군구, 읍면동] (네이버 지오코딩). 도로명·지번 모두. 못 찾으면 [null, null, null]
     * 지번 주소("○○면 ○○리 123-4")나 시도가 빠진 주소도 여기서 주소구분을 잡음
     */
    public static function regionOf(string $address): array
    {
        $g = self::lookup($address);
        return $g ? [$g['sido'], $g['sigungu'], $g['dong']] : [null, null, null];
    }

    /** 주소의 다른 표기: 도로명이면 지번, 지번이면 도로명. 못 찾으면 null (같은 종류끼리 표기만 다른 값은 안 씀) */
    public static function altAddress(string $address): ?string
    {
        $g = self::lookup($address);
        if (!$g) {
            return null;
        }
        $cand = self::isRoad($address) ? $g['jibun'] : $g['road'];
        if (!$cand || self::isRoad($cand) === self::isRoad($address)) {
            return null;
        }
        return Region::addressKey($cand) === Region::addressKey($address) ? null : $cand;
    }

    /** 도로명 주소인지 ("○○로 12", "○○길 3-4"). "종로1가"·"을지로3가" 같은 동 이름은 도로명이 아님 */
    public static function isRoad(?string $address): bool
    {
        return (bool)preg_match('/[가-힣0-9](로|길)\s*\d+(?:-\d+)?(?![\d가])/u', preg_replace('/\([^)]*\)/u', '', (string)$address));
    }

    private static array $cache = [];

    /** 지오코딩 한 번 결과 (같은 요청 안에서는 다시 묻지 않음) */
    private static function lookup(string $address): ?array
    {
        $address = trim(preg_replace('/\s*\([^)]*\)/u', '', $address));
        if ($address === '' || !self::enabled()) {
            return null;
        }
        if (array_key_exists($address, self::$cache)) {
            return self::$cache[$address];
        }
        // "양일로 18번길 24"처럼 번길을 띄워 적은 주소는 붙여서("양일로18번길 24") 먼저 물음
        $norm = preg_replace('/([가-힣0-9]+(?:로|길))\s+(\d+(?:번길|길|가))(?=\s|$)/u', '$1$2', $address);
        $tries = [$norm, $address];
        if (preg_match('/^.*?[가-힣0-9]+(?:로|길|동|리|가)\s+(?:산\s*)?\d+(?:-\d+)?/u', $norm, $m)) {
            $tries[] = $m[0];
        }
        $out = null;
        try {
            foreach (array_unique($tries) as $t) {
                $a = (new self())->get('/map-geocode/v2/geocode', ['query' => $t])['addresses'][0] ?? null;
                $el = [];
                foreach ($a['addressElements'] ?? [] as $e) {
                    foreach ($e['types'] ?? [] as $type) {
                        $el[$type] = trim((string)($e['longName'] ?? ''));
                    }
                }
                if (($el['DONGMYUN'] ?? '') !== '') {
                    $out = [
                        'sido' => Region::sido($el['SIDO'] ?? '', $el['SIGUGUN'] ?? null), 'sigungu' => ($el['SIGUGUN'] ?? '') ?: null, 'dong' => $el['DONGMYUN'],
                        'road' => trim((string)($a['roadAddress'] ?? '')) ?: null, 'jibun' => trim((string)($a['jibunAddress'] ?? '')) ?: null,
                    ];
                    break;
                }
            }
        } catch (\Throwable $e) {
            $out = null;
        }
        return self::$cache[$address] = $out;
    }

    /** 주소 → [위도, 경도]. 키가 없거나 못 찾으면 null */
    public static function pointOf(string $address): ?array
    {
        if (!self::enabled()) {
            return null;
        }
        try {
            [$x, $y] = explode(',', (new self())->locate($address, $address));
            return [(float)$y, (float)$x];
        } catch (\Throwable $e) {
            return null;
        }
    }

    /** 센터명이면 등록된 주소로, 아니면 적은 글자 그대로 찾아 "경도,위도" 로 */
    private function locate(string $name, string $typed = ''): string
    {
        if ($name === '') {
            throw new HttpException(422, '상차지와 하차지를 입력하세요.');
        }
        $address = $typed !== '' ? $typed : ((($cid = \App\Modules\Core\CenterController::idByName($name)) ? Db::value('SELECT address FROM centers WHERE id = ?', [$cid]) : null) ?: $name);
        $tries = [$address];
        // 동·층·상호가 붙어 못 찾으면 도로명+건물번호 또는 지번까지만 잘라 다시 찾음
        if (preg_match('/^.*?[가-힣0-9]+(?:로|길|동|리|가)\s+(?:산\s*)?\d+(?:-\d+)?/u', $address, $m)) {
            $tries[] = $m[0];
        }
        foreach (array_unique($tries) as $t) {
            $a = $this->get('/map-geocode/v2/geocode', ['query' => $t])['addresses'][0] ?? null;
            if ($a && is_numeric($a['x'] ?? null) && is_numeric($a['y'] ?? null)) {
                return $a['x'] . ',' . $a['y'];
            }
        }
        throw new HttpException(422, "\"$name\"의 위치를 찾지 못했습니다. 주소를 확인하세요.");
    }

    private function get(string $path, array $query): array
    {
        $key = self::key();
        $ch = curl_init(self::BASE . $path . '?' . http_build_query($query));
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 4,
            CURLOPT_TIMEOUT => 8,
            CURLOPT_HTTPHEADER => [
                'x-ncp-apigw-api-key-id: ' . $key['id'],
                'x-ncp-apigw-api-key: ' . $key['secret'],
                'Accept: application/json',
            ],
        ]);
        $raw = curl_exec($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        if (in_array($status, [401, 403], true)) {
            throw new HttpException(502, '지도 키가 맞지 않거나 사용 신청이 안 되어 있습니다.');
        }
        if ($status === 429) {
            throw new HttpException(502, '지도 서비스 사용 한도를 넘었습니다.');
        }
        $data = is_string($raw) ? json_decode($raw, true) : null;
        // 길찾기는 길을 못 찾으면 HTTP 400 + code(1~5) 로 답함: 그 내용을 그대로 넘김
        if ($status === 400 && is_array($data) && isset($data['code'])) {
            return $data;
        }
        if ($status !== 200 || !is_array($data)) {
            throw new HttpException(502, '지도 서비스에 연결하지 못했습니다.');
        }
        return $data;
    }

    private static function key(): ?array
    {
        $file = APP_ROOT . '/config/naver_maps.php';
        $k = is_file($file) ? require $file : null;
        return is_array($k) && !empty($k['id']) && !empty($k['secret']) ? $k : null;
    }
}