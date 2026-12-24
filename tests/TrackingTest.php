<?php
// 실행: php tests/TrackingTest.php  (스마트택배 문서 https://info.sweettracker.co.kr/v2/api-docs 의 응답 모양)
declare(strict_types=1);
date_default_timezone_set('Asia/Seoul');
require dirname(__DIR__) . '/app/src/Core/HttpException.php';
require dirname(__DIR__) . '/app/src/Modules/Supply/Tracking.php';

use App\Core\HttpException;
use App\Modules\Supply\Tracking;

$fail = 0;
function check(string $name, $got, $want): void
{
    global $fail;
    $ok = $got === $want;
    echo ($ok ? 'PASS ' : 'FAIL ') . $name . ($ok ? '' : ' → ' . json_encode($got, JSON_UNESCAPED_UNICODE)) . PHP_EOL;
    $fail += $ok ? 0 : 1;
}
$bad = function (?string $c, ?string $n): array {
    try {
        Tracking::clean($c, $n, ['carrier' => null, 'tracking_no' => null]);
        return [];
    } catch (HttpException $e) {
        return array_keys($e->fields);
    }
};
$old = ['carrier' => 'cj', 'tracking_no' => '123456789012'];
check('줄표·빈칸을 빼고, 같은 번호면 조회 결과를 그대로 둠', Tracking::clean('cj', '1234-5678 9012', $old), $old);
check('번호가 바뀌면 조회 결과를 비움', array_key_exists('track_level', Tracking::clean('cj', '999988887777', $old)), true);
check('택배사 없음·모르는 택배사·짧은 번호', [$bad(null, '12345678'), $bad('x', '12345678'), $bad('cj', '12')], [['carrier'], ['carrier'], ['tracking_no']]);
check('택배사만 고름: 기타는 되고 나머지는 번호 필요. 둘 다 비우면 지움', [$bad('cj', null), $bad('etc', null), $bad(null, null)], [['tracking_no'], [], []]);
check('조회 화면 주소', Tracking::url(['carrier' => 'logen', 'tracking_no' => '12345678901']), 'https://www.ilogen.com/web/personal/trace/12345678901');
check('기타 택배사는 주소 없음', Tracking::url(['carrier' => 'etc', 'tracking_no' => 'A1234567']), null);
$r = Tracking::parse(['complete' => true, 'level' => 6, 'trackingDetails' => [['timeString' => '2026-12-24 08:31:00', 'where' => '용인', 'kind' => '배달완료', 'manName' => '홍길동', 'telno2' => '01012345678']]]);
check('배달 완료', [$r['track_level'], $r['track_text'], $r['track_on']], [6, '배달완료 용인', '2026-12-24 08:31:00']);
check('기사 이름·전화번호는 저장하지 않음', preg_match('/홍길동|0101234/u', (string)$r['track_log']), 0);
$r = Tracking::parse(['result' => 'N', 'level' => 0, 'trackingDetails' => null]);
check('아직 배송 정보 없음', [$r['track_level'], $r['track_text'], $r['track_log']], [0, null, '[]']);
exit($fail ? 1 : 0);
