-- 183 으로 비운 수송 단가를 사본(*_v419)에서 되돌림. 평소에는 실행하지 않음 (migrations 폴더에 두지 말 것)
-- 쓰는 법: 다음 번호를 붙여 서버의 database/migrations 에 올리고(예: 190_restore_rates_v419.sql) setup.php 실행
-- 지금 단가가 하나라도 있으면 덮어쓰지 않고 멈춤. 새로 넣은 단가를 버리고 되돌릴지는 먼저 사용자에게 확인
SET @now = (SELECT COUNT(*) FROM rate_routes) + (SELECT COUNT(*) FROM rate_route_prices) + (SELECT COUNT(*) FROM rate_sets) + (SELECT COUNT(*) FROM transport_rates) + (SELECT COUNT(*) FROM transport_rate_subs);
SET @stop = (SELECT 1 FROM (SELECT 1 AS n UNION ALL SELECT 2) two WHERE @now > 0);
START TRANSACTION;
INSERT INTO rate_routes SELECT * FROM rate_routes_v419;
INSERT INTO rate_route_prices SELECT * FROM rate_route_prices_v419;
INSERT INTO rate_sets SELECT * FROM rate_sets_v419;
INSERT INTO transport_rates SELECT * FROM transport_rates_v419;
INSERT INTO transport_rate_subs SELECT * FROM transport_rate_subs_v419;
SET @bad = 0;
SET @bad = @bad + ((SELECT COUNT(*) FROM rate_routes_v419) <> (SELECT COUNT(*) FROM rate_routes)) + ((SELECT COUNT(*) FROM rate_routes_v419) <> (SELECT COUNT(*) FROM rate_routes_v419 a JOIN rate_routes b ON a.id = b.id AND a.route_key = b.route_key));
SET @bad = @bad + ((SELECT COUNT(*) FROM rate_route_prices_v419) <> (SELECT COUNT(*) FROM rate_route_prices)) + ((SELECT COUNT(*) FROM rate_route_prices_v419) <> (SELECT COUNT(*) FROM rate_route_prices_v419 a JOIN rate_route_prices b ON a.route_id = b.route_id AND a.carrier_id = b.carrier_id AND a.vehicle_type = b.vehicle_type AND a.amount = b.amount));
SET @bad = @bad + ((SELECT COUNT(*) FROM rate_sets_v419) <> (SELECT COUNT(*) FROM rate_sets)) + ((SELECT COUNT(*) FROM rate_sets_v419) <> (SELECT COUNT(*) FROM rate_sets_v419 a JOIN rate_sets b ON a.id = b.id AND a.route_id <=> b.route_id AND a.customer_id <=> b.customer_id));
SET @bad = @bad + ((SELECT COUNT(*) FROM transport_rates_v419) <> (SELECT COUNT(*) FROM transport_rates)) + ((SELECT COUNT(*) FROM transport_rates_v419) <> (SELECT COUNT(*) FROM transport_rates_v419 a JOIN transport_rates b ON a.id = b.id AND a.amount = b.amount AND a.set_id <=> b.set_id));
SET @bad = @bad + ((SELECT COUNT(*) FROM transport_rate_subs_v419) <> (SELECT COUNT(*) FROM transport_rate_subs)) + ((SELECT COUNT(*) FROM transport_rate_subs_v419) <> (SELECT COUNT(*) FROM transport_rate_subs_v419 a JOIN transport_rate_subs b ON a.rate_id = b.rate_id AND a.carrier_id = b.carrier_id AND a.amount = b.amount));
SET @stop = (SELECT 1 FROM (SELECT 1 AS n UNION ALL SELECT 2) two WHERE @bad > 0);
COMMIT;
