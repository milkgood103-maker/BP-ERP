<?php
declare(strict_types=1);

namespace App\Modules\Supply;

use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Payroll\StaffPrivate;

/**
 * 비품 배송 조회 (12-24 사용자: 스마트택배 조회 API, 무료 이용권 월 100건)
 *  - 규격: https://info.sweettracker.co.kr/v2/api-docs (POST 만 사용. GET 은 인증키가 주소에 남아 없어질 예정)
 *  - 사람이 [조회]를 눌렀을 때만 물음. 배달 완료된 것은 다시 묻지 않고, 방금 조회한 것은 저장한 결과를 씀
 *  - 인증키는 암호문만 저장하고 화면·이력·오류 글에 내보내지 않음. 키가 없으면 택배사 조회 화면 링크만
 */
class Tracking
{
    /** 이름, 스마트택배 택배사 코드, 택배사 조회 화면(끝에 운송장번호). 주소는 12-24 에 열어서 확인 */
    public const CARRIERS = [
        'cj' => ['CJ대한통운', '04', 'https://www.cjlogistics.com/ko/tool/parcel/newTracking?gnbInvcNo='],
        'hanjin' => ['한진택배', '05', 'https://www.hanjin.com/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&schLang=KR&wblnumText2='],
        'lotte' => ['롯데택배', '08', 'https://www.lotteglogis.com/home/reservation/tracking/linkView?InvNo='],
        'logen' => ['로젠택배', '06', 'https://www.ilogen.com/web/personal/trace/'],
        'epost' => ['우체국택배', '01', 'https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm?displayHeader=N&sid1='],
        'kdexp' => ['경동택배', '23', 'https://kdexp.com/service/delivery/etc/delivery.do?barcode='],
        'daesin' => ['대신택배', '22', 'https://www.ds3211.co.kr/freight/internalFreightSearch.ht?billno='],
        'etc' => ['기타 (쿠팡·직접 배송 등)', null, null],
    ];
    public const DONE = 6;
    private const BASE = 'https://info.sweettracker.co.kr/api/v1/';
    private const FRESH = 300; // 이 초 안에 다시 누르면 저장한 결과 (같은 운송장은 하루 10번까지만 물을 수 있음)
    private const EMPTY = ['track_level' => null, 'track_text' => null, 'track_on' => null, 'track_log' => null, 'track_at' => null];

    /** 구매확정에서 받은 택배사·운송장번호. 둘 다 비우면 지움. 번호가 바뀌면 저장해 둔 조회 결과를 비움 */
    public static function clean(?string $carrier, ?string $no, array $old): array
    {
        $no = $no === null ? null : strtoupper((string)preg_replace('/[\s-]+/', '', $no));
        if ($no === '') {
            $no = null;
        }
        $err = [];
        if ($no !== null && !preg_match('/^[A-Z0-9]{8,30}$/', $no)) {
            $err['tracking_no'] = '운송장번호는 숫자·영문 8~30자리로 적어 주세요.';
        }
        if ($carrier !== null && !isset(self::CARRIERS[$carrier])) {
            $err['carrier'] = '택배사를 목록에서 골라 주세요.';
        } elseif ($no !== null && $carrier === null) {
            $err['carrier'] = '택배사를 골라 주세요.';
        } elseif ($no === null && $carrier !== null && self::CARRIERS[$carrier][1] !== null) {
            $err['tracking_no'] = '운송장번호를 적어 주세요.';
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        $data = ['carrier' => $carrier, 'tracking_no' => $no];
        return $data + ($carrier !== $old['carrier'] || $no !== $old['tracking_no'] ? self::EMPTY : []);
    }

    /** 되돌리기에서 비울 칸 */
    public static function none(): array
    {
        return ['order_no' => null, 'carrier' => null, 'tracking_no' => null] + self::EMPTY;
    }

    public static function url(array $r): ?string
    {
        $base = self::CARRIERS[$r['carrier'] ?? ''][2] ?? null;
        return $base && $r['tracking_no'] ? $base . rawurlencode($r['tracking_no']) : null;
    }

    /** 화면용 설정. 키는 있는지만 */
    public static function status(): array
    {
        $s = self::row();
        $n = fn($k) => ($s[$k] ?? null) === null ? null : (int)$s[$k];
        return ['ready' => !empty($s['api_key']), 'total' => $n('used_total'), 'left' => $n('used_left'), 'end' => $s['used_end'] ?? null, 'checked_at' => $s['used_at'] ?? null];
    }

    /** 새 조회 결과가 있으면 저장할 칸, 지금 저장한 결과를 그대로 쓰면 [] */
    public static function fetch(array $r): array
    {
        $code = self::CARRIERS[$r['carrier'] ?? ''][1] ?? null;
        if (!$code || !$r['tracking_no']) {
            throw new HttpException(422, $r['tracking_no'] ? '이 택배사는 ERP에서 조회할 수 없습니다. 쇼핑몰에서 확인해 주세요.' : '운송장번호가 없습니다. [택배사 선택]에서 먼저 적어 주세요.');
        }
        if ((int)$r['track_level'] === self::DONE || ($r['track_at'] && strtotime($r['track_at']) > time() - self::FRESH)) {
            return [];
        }
        $key = self::key() ?? throw new HttpException(422, '배송 조회 인증키가 아직 등록되지 않았습니다. 운송장번호를 누르면 택배사 화면에서 볼 수 있습니다.');
        [$http, $d] = self::post('trackingInfo', ['t_key' => $key, 't_code' => $code, 't_invoice' => $r['tracking_no']]);
        self::usage($key);
        self::fail($http, $d);
        return self::parse($d);
    }

    /** 조회 응답 → 저장할 칸 */
    public static function parse(array $d): array
    {
        $log = [];
        foreach (is_array($d['trackingDetails'] ?? null) ? $d['trackingDetails'] : [] as $x) {
            if (is_array($x)) {
                $at = strtotime((string)($x['timeString'] ?? ''));
                $log[] = ['at' => $at ? date('Y-m-d H:i:s', $at) : null, 'where' => self::text($x['where'] ?? '', 60), 'kind' => self::text($x['kind'] ?? '', 100)];
            }
        }
        $log = array_slice($log, -30);
        $last = $log ? $log[array_key_last($log)] : null;
        $done = ($d['complete'] ?? null) === true || ($d['completeYN'] ?? '') === 'Y';
        return [
            'track_level' => $done ? self::DONE : max(0, min(self::DONE, (int)($d['level'] ?? 0))),
            'track_text' => $last ? self::text(trim("{$last['kind']} {$last['where']}"), 200) : null,
            'track_on' => $last['at'] ?? null,
            'track_log' => json_encode($log, JSON_UNESCAPED_UNICODE),
            'track_at' => date('Y-m-d H:i:s'),
        ];
    }

    /** 키 저장. 스마트택배가 모르는 키면 저장하지 않음 @return bool 스마트택배에서 확인했는지 */
    public static function saveKey(#[\SensitiveParameter] string $key): bool
    {
        [$http, $d] = self::post('key/usage', ['t_key' => $key], false);
        if ($http >= 400 && $http < 500) {
            throw HttpException::validation(['api_key' => '스마트택배에서 찾을 수 없는 키입니다. 발급받은 키를 다시 확인해 주세요.']);
        }
        Db::query('INSERT INTO supply_tracker (id, api_key) VALUES (1, ?) ON DUPLICATE KEY UPDATE api_key = VALUES(api_key), used_total = NULL, used_left = NULL, used_end = NULL, used_at = NULL', [StaffPrivate::seal($key, 'supply_tracker')]);
        self::saveUsage($http, $d);
        return $http === 200;
    }

    public static function deleteKey(): void
    {
        Db::query('DELETE FROM supply_tracker');
    }

    private static function usage(#[\SensitiveParameter] string $key): void
    {
        self::saveUsage(...self::post('key/usage', ['t_key' => $key], false));
    }

    private static function saveUsage(int $http, array $d): void
    {
        if ($http === 200 && isset($d['totalAmount'], $d['leftAmount'])) {
            Db::query('UPDATE supply_tracker SET used_total = ?, used_left = ?, used_end = ?, used_at = ?', [max(0, (int)$d['totalAmount']), max(0, (int)$d['leftAmount']), self::text($d['endDate'] ?? '', 30) ?: null, date('Y-m-d H:i:s')]);
        }
    }

    /** 문서에는 404, 실제로는 400 으로도 옴. 어느 쪽이든 본문의 code 로 알려 줌 */
    private static function fail(int $http, array $d): void
    {
        $code = (string)($d['code'] ?? $d['Code'] ?? '');
        if ($http === 200 && $code === '' && ($d['status'] ?? true) !== false) {
            return;
        }
        throw new HttpException(502, match ($code) {
            '101' => '배송 조회 인증키가 맞지 않습니다. [품목·센터] > [배송 조회]에서 키를 다시 등록해 주세요.',
            '102' => '배송 조회 이용권 기간이 끝났습니다. 스마트택배에서 이용권을 다시 받아 주세요.',
            '103' => '이번 이용권의 조회 건수를 다 썼습니다. 운송장번호를 누르면 택배사 화면에서 볼 수 있습니다.',
            '104' => '택배사 또는 운송장번호가 맞지 않습니다. 택배사와 번호를 확인해 고쳐 주세요.',
            '105' => '같은 운송장은 하루에 정해진 횟수만 조회할 수 있습니다. 내일 다시 조회해 주세요.',
            default => '배송 정보를 가져오지 못했습니다. 잠시 뒤 다시 조회해 주세요.',
        });
    }

    private static function row(): array
    {
        return Db::one('SELECT * FROM supply_tracker WHERE id = 1') ?? [];
    }

    private static function key(): ?string
    {
        return StaffPrivate::open(self::row()['api_key'] ?? null, 'supply_tracker');
    }

    private static function text(mixed $v, int $max): string
    {
        return is_scalar($v) ? mb_substr(trim((string)preg_replace('/\s+/u', ' ', (string)$v)), 0, $max) : '';
    }

    /** @return array{0:int,1:array} HTTP 상태(연결 실패는 0)와 본문 */
    private static function post(string $path, #[\SensitiveParameter] array $body, bool $must = true): array
    {
        $ch = curl_init((string)(config('sweettracker_url') ?: self::BASE) . $path);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 4, CURLOPT_TIMEOUT => $must ? 12 : 5,
            CURLOPT_POST => true, CURLOPT_POSTFIELDS => json_encode($body),
            CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Accept: application/json'],
        ]);
        $raw = curl_exec($ch);
        $http = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $data = is_string($raw) ? json_decode($raw, true) : null;
        if ($must && ($http === 0 || ($http === 200 && !is_array($data)))) {
            throw new HttpException(502, '배송 조회 서비스에 연결하지 못했습니다. 잠시 뒤 다시 조회해 주세요.');
        }
        return [$http, is_array($data) ? $data : []];
    }
}
