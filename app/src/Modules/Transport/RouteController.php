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
        return $this->route($req->input());
    }

    /**
     * 배차 창 지도용 (12-24 사용자 "여기 밑에 지도를 표시"): 저장된 배차를 열 때 상차·경유·하차 위치와 길.
     * 보기 권한만 있어도 되지만 내부 직원만. 같은 구간은 며칠 동안 저장해 둔 결과를 써서 지도 API 호출을 줄임
     */
    public function map(Request $req): array
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        if (!self::enabled()) {
            throw new HttpException(409, '지도 키가 아직 등록되지 않았습니다.');
        }
        return array_intersect_key($this->route($req->input()), ['map' => 1, 'duration_min' => 1]);
    }

    /**
     * 소요 시간이 비어 있는 배차를 계산해 저장 (12-30 사용자: 지연 우려 기준). 저장했으면 다시 지도를 부르지 않음.
     * 길을 못 찾은 배차는 0 으로 남겨 되풀이하지 않고, 지도 서비스 자체가 안 되면 그대로 두고 멈춤
     */
    public function fill(Request $req): array
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        if (!self::enabled()) {
            return ['filled' => 0, 'more' => false];
        }
        $where = DispatchController::NEED_MINUTES_SQL;
        $filled = 0;
        $until = microtime(true) + 8;
        foreach (Db::all("SELECT d.id, d.origin, d.destination, d.waypoints, d.origin_address, d.destination_address, d.waypoint_addresses
                          FROM dispatches d WHERE $where ORDER BY d.requested_arrival_at LIMIT 10") as $d) {
            if (microtime(true) > $until) {
                break;
            }
            try {
                $min = min($this->route($d)['duration_min'], 14400);
            } catch (HttpException $e) {
                if ($e->getCode() !== 422) {
                    return ['filled' => $filled, 'more' => false];
                }
                $min = 0;
            }
            // 계산하는 사이 장소를 바꿔 저장했으면 넣지 않음
            Db::query('UPDATE dispatches SET duration_min = ? WHERE id = ? AND duration_min IS NULL AND origin = ? AND destination = ? AND waypoints <=> ?
                       AND origin_address <=> ? AND destination_address <=> ? AND waypoint_addresses <=> ?',
                [$min, $d['id'], $d['origin'], $d['destination'], $d['waypoints'], $d['origin_address'], $d['destination_address'], $d['waypoint_addresses']]);
            $filled++;
        }
        return ['filled' => $filled, 'more' => $filled > 0 && Db::value("SELECT 1 FROM dispatches d WHERE $where LIMIT 1") !== null];
    }

    /** 화면 지도(Dynamic Map)를 띄울 때 쓰는 Client ID. 화면에 나가도 되는 값(비밀 키는 서버에만) */
    public static function mapKey(): ?string
    {
        $k = self::key();
        return $k && ($k['map'] ?? true) !== false ? (string)$k['id'] : null;
    }

    /** 길찾기 한 번: 거리·시간 + 지도에 그릴 점·길. 같은 장소 묶음은 7일 동안 저장한 결과를 씀 */
    private function route(array $in): array
    {
        $names = DispatchController::waypointList($in['waypoints'] ?? []);
        $addresses = DispatchController::waypointAddresses($in['waypoints'] ?? [], $in['waypoint_addresses'] ?? []);
        array_unshift($addresses, (string)Input::str($in, 'origin_address', 200));
        $addresses[] = (string)Input::str($in, 'destination_address', 200);
        array_unshift($names, (string)Input::str($in, 'origin', 150));
        $names[] = (string)Input::str($in, 'destination', 150);
        $file = self::cacheFile([$names, $addresses]);
        if ($file && is_file($file) && filemtime($file) > time() - 7 * 86400) {
            $hit = json_decode((string)file_get_contents($file), true);
            if (is_array($hit) && isset($hit['distance_km'], $hit['map'])) {
                return $hit;
            }
        }
        $points = array_map([$this, 'locate'], $names, $addresses);
        $marks = $points;
        $q = ['start' => array_shift($points), 'goal' => array_pop($points), 'option' => 'traoptimal'];
        if ($points) {
            $q['waypoints'] = implode('|', $points);
        }
        $r = $this->get('/map-direction/v1/driving', $q);
        $best = $r['route']['traoptimal'][0] ?? null;
        $s = $best['summary'] ?? null;
        if ((int)($r['code'] ?? -1) !== 0 || !$s) {
            $why = [1 => '출발지와 도착지가 같습니다.', 2 => '출발지나 도착지가 도로 근처가 아닙니다.', 3 => '자동차 길을 찾을 수 없습니다.',
                4 => '경유지가 도로 근처가 아닙니다.', 5 => '경유지를 지나는 거리가 너무 깁니다(1,500km 이상).'][(int)($r['code'] ?? -1)] ?? '';
            throw new HttpException(422, trim('이 구간의 길을 찾지 못했습니다. ' . $why));
        }
        $last = count($marks) - 1;
        $out = [
            'distance_km' => round((int)$s['distance'] / 1000, 1),
            'duration_min' => (int)ceil((int)$s['duration'] / 60000),
            // 점: [위도, 경도, 종류(o 상차 / v 경유 / d 하차), 이름]. 길: [위도, 경도] 목록 (화면이 무겁지 않게 300점 안쪽으로 줄임)
            'map' => [
                'points' => array_map(function ($p, $i) use ($last, $names) {
                    [$x, $y] = array_map('floatval', explode(',', $p));
                    return [$y, $x, $i === 0 ? 'o' : ($i === $last ? 'd' : 'v'), $names[$i]];
                }, $marks, array_keys($marks)),
                'path' => self::thin($best['path'] ?? [], 300),
            ],
        ];
        if ($file) {
            @file_put_contents($file, json_encode($out, JSON_UNESCAPED_UNICODE), LOCK_EX);
        }
        return $out;
    }

    /** 길 좌표([경도, 위도] 목록)를 많아야 $max 개로 고르게 줄이고 [위도, 경도]로 바꿈. 처음과 끝은 꼭 남김 */
    public static function thin(array $path, int $max): array
    {
        $path = array_values(array_filter($path, fn($p) => is_array($p) && isset($p[0], $p[1]) && is_numeric($p[0]) && is_numeric($p[1])));
        $n = count($path);
        if ($n === 0) {
            return [];
        }
        $step = max(1, (int)ceil($n / $max));
        $out = [];
        for ($i = 0; $i < $n; $i += $step) {
            $out[] = [round((float)$path[$i][1], 6), round((float)$path[$i][0], 6)];
        }
        if (($n - 1) % $step !== 0) {
            $out[] = [round((float)$path[$n - 1][1], 6), round((float)$path[$n - 1][0], 6)];
        }
        return $out;
    }

    /** 길찾기 결과를 잠깐 저장해 둘 파일 (storage/routes, 웹에서는 403). 폴더를 못 만들면 저장 없이 진행 */
    private static function cacheFile(array $key): ?string
    {
        $dir = rtrim((string)config('storage_path'), '/') . '/routes';
        if (!is_dir($dir) && !@mkdir($dir, 0775, true) && !is_dir($dir)) {
            return null;
        }
        return $dir . '/' . sha1(json_encode($key, JSON_UNESCAPED_UNICODE)) . '.json';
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