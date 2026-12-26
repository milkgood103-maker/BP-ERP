<?php
// 시연용 예시 데이터 (실데이터 아님): php tools/seed_demo.php
declare(strict_types=1);
require __DIR__ . '/../app/bootstrap.php';

use App\Core\Db;

if (Db::value('SELECT COUNT(*) FROM customers') > 0) {
    exit("이미 데이터가 있어 건너뜁니다.\n");
}
$centers = [];
foreach (['평택센터', '이천센터', '김포센터'] as $n) {
    $centers[$n] = Db::insert('centers', ['name' => $n]);
}
$cust = [];
foreach ([['한빛식품', '평택센터'], ['그린마트', '이천센터'], ['오름전자', '김포센터'], ['다온코스메틱', '이천센터']] as [$n, $c]) {
    $cust[$n] = Db::insert('customers', ['name' => $n, 'center_id' => $centers[$c], 'contact_name' => '물류 담당자', 'contact_phone' => '010-0000-0000']);
    Db::insert('billing_accounts', ['customer_id' => $cust[$n], 'name' => "($n) 본사", 'is_default' => 1, 'closing_rule' => '월말 마감', 'payment_terms' => '익월 25일']);
}
Db::insert('billing_accounts', ['customer_id' => $cust['다온코스메틱'], 'name' => '다온유통(주) 부산지점', 'closing_rule' => '월말 마감', 'payment_terms' => '익월 말일', 'note' => '부산 하차분만']);
$car = [];
foreach ([['자사 차량', 'own'], ['대한익스프레스', 'partner'], ['새길운수', 'partner']] as [$n, $k]) {
    $car[$n] = Db::insert('carriers', ['name' => $n, 'kind' => $k, 'contact_name' => '배차 담당', 'contact_phone' => '010-0000-0001']);
}
Db::insert('vehicles', ['carrier_id' => $car['대한익스프레스'], 'plate_no' => '경기81바6610', 'vehicle_type' => '11톤 윙', 'driver_name' => '한상우', 'driver_phone' => '010-0000-1001']);
Db::insert('vehicles', ['carrier_id' => $car['새길운수'], 'plate_no' => '경기92자7781', 'vehicle_type' => '11톤 윙', 'driver_name' => '오세진', 'driver_phone' => '010-0000-1002']);
Db::insert('vehicles', ['carrier_id' => $car['자사 차량'], 'plate_no' => '경기90사3315', 'vehicle_type' => '5톤 카고', 'driver_name' => '김자사', 'driver_phone' => '010-0000-1003']);
echo "예시 데이터 생성 완료\n";
