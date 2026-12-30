<?php
// 실행: php tests/CrewContractTest.php  (이름은 시험용 값)
declare(strict_types=1);
require dirname(__DIR__) . '/app/src/Modules/Crew/ContractDoc.php';
require dirname(__DIR__) . '/app/src/Modules/Crew/Talk.php';

use App\Modules\Crew\ContractDoc;
use App\Modules\Crew\Talk;

$fail = 0;
$is = function (string $name, bool $ok) use (&$fail) { echo ($ok ? 'PASS ' : 'FAIL ') . $name . PHP_EOL; $fail += $ok ? 0 : 1; };
$body = ContractDoc::original();
$doc = ['no' => 'T', 'on' => '2026-12-30', 'made_at' => '2026-12-30 09:00:00', 'body' => $body, 'a' => ['name' => '㈜시험<b>', 'ceo' => '김대표', 'biz_no' => '1234567890', 'address' => '주소', 'seal' => 'QUJD'], 'b' => ['name' => '{갑대표}', 'ceo' => '홍길동', 'biz_no' => null, 'address' => '주소']];
$open = ContractDoc::html($doc);
$sign = ['signature' => 'REVG', 'at' => 'a', 'verified_at' => 'v', 'method' => 'm', 'checks' => 14, 'agreed' => ['x'], 'ip' => 'i', 'ua' => '<script>'];
$done = ContractDoc::html($doc, $sign, ContractDoc::record($doc, $sign, 'h1', 'h2'));
$is('처음 양식이 규칙에 맞음', ContractDoc::problem($body) === null);
$is('확인할 곳 14, 문서 4', ContractDoc::checks($body) === 14 && count(ContractDoc::titles($body)) === 4 && ContractDoc::titles($body)[1] === '정보 보호 서약서');
$is('체크 칸 번호가 0~13', preg_match_all('/data-check="(\d+)"/', $open, $m) === 14 && array_map('intval', $m[1]) === range(0, 13));
$is('이름의 태그는 글자로, 이름 속 자리표시는 바꾸지 않음', !str_contains($open, '시험<b>') && str_contains($open, '[ {갑대표} ]') && !str_contains($done, '<script>'));
$is('도장 4곳, 서명 4곳', substr_count($done, 'class="cd-seal"') === 4 && substr_count($done, 'class="cd-sign"') === 4 && !str_contains($open, 'class="cd-sign"') && !str_contains($done, 'data-check'));
$is('빠진 서명란·모르는 자리표시를 막음', ContractDoc::problem("# 가\n[갑]") !== null && ContractDoc::problem("# 가\n[갑]\n[을]\n{없음}") !== null && ContractDoc::problem("# 가\n[갑]\n[을]") === null);
$c = ['doc' => json_encode($doc), 'contract_on' => '2026-12-30', 'expires_at' => '2027-01-13 10:00:00', 'signed_at' => '2026-12-31 09:05:00'];
$ask = Talk::fill(Talk::TEXTS['ask_body'], $c, "박\n담당", '010-0000-0000');
$end = Talk::fill(Talk::TEXTS['done_body'], $c, '박담당', '010-0000-0000');
$is('카톡 문구의 칸이 모두 채워짐', !str_contains($ask . $end, '#{') && str_contains($ask, '서명 기한: 2027년 1월 13일까지') && str_contains($ask, '문의: 박 담당 010-0000-0000') && str_contains($end, '서명일시: 2026년 12월 31일 09:05'));
exit($fail ? 1 : 0);
