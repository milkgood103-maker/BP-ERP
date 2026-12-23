<?php
/**
 * API 시험: 권한, 품목 일괄 등록, 입고 확정과 재고.
 * 비어 있는 시험용 DB가 필요합니다 (안의 oms_ 테이블을 지우고 다시 만듦).
 *   OMS_TEST_DB=oms_test php oms/tests/ApiTest.php
 */
declare(strict_types=1);
$db = getenv('OMS_TEST_DB') ?: '';
if (!str_ends_with($db, '_test')) {
    exit("OMS_TEST_DB 에 이름이 _test 로 끝나는 DB를 지정하세요.\n");
}
require __DIR__ . '/../app/bootstrap.php';

use App\Core\Db;
use App\Core\Migrator;

$pdo = Db::pdo();
$pdo->exec('SET FOREIGN_KEY_CHECKS = 0');
foreach ($pdo->query("SHOW TABLES LIKE 'oms\\_%'")->fetchAll(PDO::FETCH_COLUMN) as $t) {
    $pdo->exec("DROP TABLE `$t`");
}
$pdo->exec('SET FOREIGN_KEY_CHECKS = 1');
Migrator::run();
const PW = 'Test1234!';
Migrator::createAdmin('head001', PW, '시험센터장');

$port = random_int(20000, 40000);
$server = proc_open([PHP_BINARY, '-S', "127.0.0.1:$port", '-t', __DIR__ . '/../www', __DIR__ . '/../tools/dev-router.php'], [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes, null, ['PHP_CLI_SERVER_WORKERS' => '6'] + getenv());
register_shutdown_function(function () use ($server) { proc_terminate($server); });
for ($i = 0; $i < 50 && !@fsockopen('127.0.0.1', $port); $i++) {
    usleep(100000);
}

function request(string $token, string $method, string $path, $body = null)
{
    global $port;
    $c = curl_init("http://127.0.0.1:$port/api$path");
    curl_setopt_array($c, [CURLOPT_CUSTOMREQUEST => $method, CURLOPT_RETURNTRANSFER => true, CURLOPT_HTTPHEADER => ['Content-Type: application/json', "Authorization: Bearer $token"]]);
    if ($body !== null) {
        curl_setopt($c, CURLOPT_POSTFIELDS, json_encode($body));
    }
    return $c;
}
function call(string $token, string $method, string $path, $body = null): array
{
    $c = request($token, $method, $path, $body);
    $out = json_decode((string)curl_exec($c), true) ?? [];
    return [curl_getinfo($c, CURLINFO_HTTP_CODE), $out];
}
$n = $bad = 0;
function ok(string $name, bool $pass, $got = null): void
{
    global $n, $bad;
    $n++;
    if (!$pass) {
        $bad++;
        echo "실패: $name " . json_encode($got, JSON_UNESCAPED_UNICODE) . "\n";
    }
}
function login(string $id, string $pw = PW): string
{
    return call('', 'POST', '/auth/login', ['login_id' => $id, 'password' => $pw])[1]['token'] ?? '';
}
/** 사용자를 만들고 첫 비밀번호까지 바꾼 토큰 */
function person(string $by, string $id, string $role, array $more): string
{
    $r = call($by, 'POST', '/users', ['login_id' => $id, 'password' => 'First123!', 'name' => $id, 'phone' => '010-0000-0000', 'role' => $role] + $more);
    ok("사용자 등록 $id", $r[0] === 200, $r);
    $t = login($id, 'First123!');
    ok("$id 첫 비밀번호로는 자료를 못 봄", call($t, 'GET', '/items')[0] === 403);
    call($t, 'POST', '/auth/password', ['old' => 'First123!', 'new' => PW]);
    return $t;
}

$head = login('head001');
ok('로그인', $head !== '');
ok('틀린 비밀번호', call('', 'POST', '/auth/login', ['login_id' => 'head001', 'password' => 'x'])[0] === 401);
ok('로그인 없이는 못 봄', call('', 'GET', '/items')[0] === 401);

$gana = call($head, 'POST', '/companies', ['name' => '가나리빙', 'kind' => 'customer'])[1]['id'];
$dara = call($head, 'POST', '/companies', ['name' => '다라식품', 'kind' => 'customer'])[1]['id'];
$part = call($head, 'POST', '/companies', ['name' => '가온로지스', 'kind' => 'partner'])[1]['id'];
ok('같은 상호명 거절', call($head, 'POST', '/companies', ['name' => '가나리빙', 'kind' => 'customer'])[0] === 422);
$c1 = call($head, 'POST', '/centers', ['name' => '1센터', 'type' => 'hub', 'operator_id' => $part, 'contact_name' => '김담당'])[1]['id'];
$c2 = call($head, 'POST', '/centers', ['name' => '2센터', 'type' => 'fdc', 'parent_id' => $c1])[1]['id'];
$ext = call($head, 'POST', '/centers', ['name' => '외부거점', 'type' => 'external'])[1]['id'];
ok('상위 지점이 서로 물리면 거절', call($head, 'PUT', "/centers/$c1", ['name' => '1센터', 'type' => 'hub', 'parent_id' => $c2])[0] === 422);
ok('운영사는 협력사만', call($head, 'PUT', "/centers/$c2", ['name' => '2센터', 'type' => 'fdc', 'operator_id' => $gana])[0] === 422);

// 권한
$manager = person($head, 'manager1', 'manager', ['center_id' => $c1]);
$op = person($manager, 'op00001', 'op', ['center_id' => $c1]);
$field = person($op, 'field01', 'field', ['center_id' => $c1]);
$cust = person($op, 'gana001', 'customer', ['company_id' => $gana, 'center_id' => $c1]);
ok('매니저는 매니저를 못 만듦', call($manager, 'POST', '/users', ['login_id' => 'manager2', 'password' => PW, 'name' => 'x', 'phone' => '1', 'role' => 'manager', 'center_id' => $c1])[0] === 422);
ok('OP는 센터장을 못 만듦', call($op, 'POST', '/users', ['login_id' => 'head002', 'password' => PW, 'name' => 'x', 'phone' => '1', 'role' => 'head'])[0] === 422);
$seen = array_column(call($op, 'GET', '/users')[1]['rows'], 'role');
ok('OP에게 위 권한 사용자는 안 보임', !array_intersect($seen, ['head', 'manager']), $seen);
ok('고객사가 만든 계정은 자기 회사로 고정', (function () use ($cust, $dara, $gana, $head) {
    call($cust, 'POST', '/users', ['login_id' => 'gana002', 'password' => PW, 'name' => 'x', 'phone' => '1', 'role' => 'customer', 'company_id' => $dara]);
    return array_column(call($head, 'GET', '/users')[1]['rows'], 'company_id', 'login_id')['gana002'] === $gana;
})());
$headId = array_column(call($head, 'GET', '/users')[1]['rows'], 'id', 'login_id')['head001'];
ok('매니저는 센터장을 못 고침', call($manager, 'PUT', "/users/$headId", ['name' => 'x', 'phone' => '1', 'role' => 'op', 'center_id' => $c1])[0] === 404);
ok('고객사는 업체 목록을 못 봄', call($cust, 'GET', '/companies')[0] === 403);
ok('OP는 항목을 못 만듦', call($op, 'POST', '/choices', ['kind' => 'grade', 'name' => 'A'])[0] === 403);
ok('매니저는 항목을 만듦', call($manager, 'POST', '/choices', ['kind' => 'grade', 'name' => 'A'])[0] === 200);

// 품목
$r = call($op, 'POST', '/items', ['company_id' => $gana, 'code' => 'GN-1', 'name' => '옷걸이', 'grade' => 'A', 'width' => '120', 'depth' => '30', 'height' => '15', 'pallet_qty' => 40]);
$item = $r[1]['id'];
$row = call($op, 'GET', '/items?q=GN-1')[1]['rows'][0];
ok('세변합·CBM 계산', (float)$row['girth'] === 165.0 && (float)$row['cbm'] === 0.054, $row);
ok('같은 코드 거절', call($op, 'POST', '/items', ['company_id' => $gana, 'code' => 'gn-1', 'name' => 'x'])[0] === 422);
$r = call($op, 'POST', '/items/bulk', ['company_id' => $gana, 'rows' => [['line' => 2, 'code' => 'GN-1', 'name' => '옷걸이 새이름'], ['line' => 3, 'code' => 'GN-2', 'name' => '바구니', 'width' => '열두']]]);
ok('일괄 등록: 틀린 줄이 있으면 모두 취소', $r[0] === 422 && $r[1]['fields']['rows'][0]['line'] === 3 && call($op, 'GET', '/items?q=GN-1')[1]['rows'][0]['name'] === '옷걸이', $r);
$r = call($op, 'POST', '/items/bulk', ['company_id' => $gana, 'rows' => [['line' => 2, 'code' => 'GN-1', 'name' => '옷걸이 새이름'], ['line' => 3, 'code' => 'GN-2', 'name' => '바구니']]]);
$row = call($op, 'GET', '/items?q=GN-1')[1]['rows'][0];
ok('일괄 등록: 다시 올리면 최신으로, 없는 칸은 그대로', $r[1] === ['new' => 1, 'changed' => 1, 'same' => 0] && $row['name'] === '옷걸이 새이름' && (float)$row['width'] === 120.0, [$r, $row]);
$other = call($op, 'POST', '/items', ['company_id' => $dara, 'code' => 'DR-1', 'name' => '과자'])[1]['id'];
ok('고객사는 자기 품목만', array_unique(array_column(call($cust, 'GET', "/items?company_id=$dara")[1]['rows'], 'company_id')) === [$gana]);
ok('고객사는 품목을 못 고침', call($cust, 'PUT', "/items/$item", ['code' => 'GN-1', 'name' => 'x'])[0] === 403);

// 입고
$slip = ['company_id' => $gana, 'center_id' => $c1, 'due_date' => date('Y-m-d'), 'method' => '파레트', 'unit' => '컨테이너 40Ft',
    'lines' => [['item_id' => $item, 'stock_kind' => '신규', 'qty' => 100]], 'pallets' => [['type' => 'N11', 'qty' => 3]], 'charges' => [['name' => '인건비', 'grade' => 'A', 'qty' => 2]]];
ok('현장운영은 입고를 못 올림', call($field, 'POST', '/inbounds', $slip)[0] === 403);
ok('다른 고객사 품목 거절', call($op, 'POST', '/inbounds', ['lines' => [['item_id' => $other, 'stock_kind' => '신규', 'qty' => 1]]] + $slip)[0] === 422);
ok('다른 센터 거절', call($op, 'POST', '/inbounds', ['center_id' => $c2] + $slip)[0] === 422);
ok('외부 거점 거절', call($head, 'POST', '/inbounds', ['center_id' => $ext] + $slip)[0] === 422);
ok('수량 0 거절', call($op, 'POST', '/inbounds', ['lines' => [['item_id' => $item, 'stock_kind' => '신규', 'qty' => 0]]] + $slip)[0] === 422);
$r = call($op, 'POST', '/inbounds', $slip);
ok('입고 등록', $r[0] === 200 && str_ends_with($r[1]['slip_no'], '-001'), $r);
$in = $r[1]['id'];
$sum = fn() => array_map('intval', array_slice(call($head, 'GET', '/stocks')[1]['sum'], 1));
ok('등록만으로는 재고가 안 바뀜', $sum() === ['good' => 0, 'bad' => 0], $sum());
$line = call($op, 'GET', "/inbounds/$in")[1]['inbound']['lines'][0]['id'];
ok('현장운영은 확정을 못 함', call($field, 'POST', '/inbound-lines/confirm', ['lines' => [['id' => $line, 'good_qty' => 97, 'bad_qty' => 2]]])[0] === 403);
ok('음수 거절', call($op, 'POST', '/inbound-lines/confirm', ['lines' => [['id' => $line, 'good_qty' => -1, 'bad_qty' => 0]]])[0] === 422);

// 같은 줄을 동시에 여러 번 확정해도 한 번만 들어감
$m = curl_multi_init();
$cs = [];
for ($i = 0; $i < 6; $i++) {
    curl_multi_add_handle($m, $cs[] = request($op, 'POST', '/inbound-lines/confirm', ['lines' => [['id' => $line, 'good_qty' => 97, 'bad_qty' => 2]]]));
}
do {
    curl_multi_exec($m, $run);
    curl_multi_select($m, 0.1);
} while ($run);
$codes = array_map(fn($c) => curl_getinfo($c, CURLINFO_HTTP_CODE), $cs);
sort($codes);
ok('동시에 확정해도 한 번만', $codes === [200, 409, 409, 409, 409, 409], $codes);
ok('확정하면 재고에 들어감', $sum() === ['good' => 97, 'bad' => 2], $sum());
ok('확정한 전표는 못 고침', call($op, 'PUT', "/inbounds/$in", $slip)[0] === 409);
ok('확정한 전표는 못 지움', call($op, 'DELETE', "/inbounds/$in")[0] === 409);
ok('재고가 있는 센터는 종료 못 함', call($head, 'PUT', "/centers/$c1", ['name' => '1센터', 'type' => 'hub', 'active' => 0])[0] === 422);
ok('OP는 확정 취소를 못 함', call($op, 'POST', '/inbound-lines/cancel', ['ids' => [$line]])[0] === 403);
$moves = call($cust, 'GET', "/stocks/moves?item_id=$item")[1]['rows'];
ok('고객사는 자기 재고 내역을 보고 직원 이름은 못 봄', count($moves) === 1 && $moves[0]['user_name'] === null, $moves);
ok('고객사는 남의 재고 내역을 못 봄', call($cust, 'GET', "/stocks/moves?item_id=$other")[0] === 404);

// 이미 나간 재고가 있으면 취소를 막음 (출고 기능 전이라 직접 줄여 봄)
Db::query('UPDATE stocks SET good = 50 WHERE item_id = ?', [$item]);
ok('나간 수량이 있으면 취소 거절', call($manager, 'POST', '/inbound-lines/cancel', ['ids' => [$line]])[0] === 409 && $sum() === ['good' => 50, 'bad' => 2], $sum());
Db::query('UPDATE stocks SET good = 97 WHERE item_id = ?', [$item]);
ok('매니저는 확정을 취소함', call($manager, 'POST', '/inbound-lines/cancel', ['ids' => [$line]])[0] === 200 && $sum() === ['good' => 0, 'bad' => 0], $sum());
ok('취소를 두 번 못 함', call($manager, 'POST', '/inbound-lines/cancel', ['ids' => [$line]])[0] === 409);
ok('취소한 뒤에는 고칠 수 있음', call($op, 'PUT', "/inbounds/$in", ['lines' => [['item_id' => $item, 'stock_kind' => '리퍼', 'qty' => 5]]] + $slip)[0] === 200);
ok('장부 합계 = 재고', (int)Db::value('SELECT IFNULL(SUM(good), 0) FROM stock_moves') === $sum()['good']);
ok('지우기', call($op, 'DELETE', "/inbounds/$in")[0] === 200 && call($op, 'GET', "/inbounds/$in")[0] === 404);

// 종료한 사용자는 바로 로그아웃
$fid = array_column(call($head, 'GET', '/users')[1]['rows'], 'id', 'login_id')['field01'];
call($head, 'PUT', "/users/$fid", ['name' => 'field01', 'phone' => '1', 'role' => 'field', 'center_id' => $c1, 'active' => 0]);
ok('종료한 사용자는 바로 막힘', call($field, 'GET', '/items')[0] === 401 && login('field01') === '');
for ($i = 0; $i < 5; $i++) {
    login('op00001', 'wrong');
}
ok('다섯 번 틀리면 잠김', call('', 'POST', '/auth/login', ['login_id' => 'op00001', 'password' => PW])[0] === 429);

echo $bad ? "$n 개 중 $bad 개 실패\n" : "$n 개 모두 통과\n";
exit($bad ? 1 : 0);
