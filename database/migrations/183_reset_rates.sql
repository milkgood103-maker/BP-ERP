-- 183: 수송 단가를 모두 비움 (12-31 사용자 "지금 입력된 단가 모두 리셋", 처음부터 다시 입력하기로 함)
--      노선, 노선 공통 금액, 고객사 줄, 배차가 찾는 단가가 대상. 단가 규칙·센터·거래처·기준정보·계약·배차·정산은 그대로
--      먼저 *_v419 표에 사본을 남기고, 건수와 금액이 하나라도 다르면 아래 @stop 에서 오류를 내고 멈춤 (한 트랜잭션이라 지운 것 없이 되돌아감)
--      사본이 이미 있으면 처음에 멈추므로 새로 넣은 단가가 다시 비워지지 않음. 되돌리기는 database/restore/restore_rates_v419.sql
CREATE TABLE IF NOT EXISTS rate_routes_v419 LIKE rate_routes;
CREATE TABLE IF NOT EXISTS rate_route_prices_v419 LIKE rate_route_prices;
CREATE TABLE IF NOT EXISTS rate_sets_v419 LIKE rate_sets;
CREATE TABLE IF NOT EXISTS transport_rates_v419 LIKE transport_rates;
CREATE TABLE IF NOT EXISTS transport_rate_subs_v419 LIKE transport_rate_subs;

-- 이미 한 번 비웠으면 멈춤 (두 줄짜리 결과를 한 칸에 넣으면 나는 오류를 멈춤으로 씀)
SET @done = (SELECT COUNT(*) FROM rate_routes_v419) + (SELECT COUNT(*) FROM rate_route_prices_v419) + (SELECT COUNT(*) FROM rate_sets_v419) + (SELECT COUNT(*) FROM transport_rates_v419) + (SELECT COUNT(*) FROM transport_rate_subs_v419);
SET @stop = (SELECT 1 FROM (SELECT 1 AS n UNION ALL SELECT 2) two WHERE @done > 0);

SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
START TRANSACTION;
INSERT INTO rate_routes_v419 SELECT * FROM rate_routes;
INSERT INTO rate_route_prices_v419 SELECT * FROM rate_route_prices;
INSERT INTO rate_sets_v419 SELECT * FROM rate_sets;
INSERT INTO transport_rates_v419 SELECT * FROM transport_rates;
INSERT INTO transport_rate_subs_v419 SELECT * FROM transport_rate_subs;

-- 사본이 원본과 같은지: 건수, 그리고 번호·금액까지 같은 줄의 수
SET @bad = 0;
SET @bad = @bad + ((SELECT COUNT(*) FROM rate_routes) <> (SELECT COUNT(*) FROM rate_routes_v419)) + ((SELECT COUNT(*) FROM rate_routes) <> (SELECT COUNT(*) FROM rate_routes a JOIN rate_routes_v419 b ON a.id = b.id AND a.route_key = b.route_key));
SET @bad = @bad + ((SELECT COUNT(*) FROM rate_route_prices) <> (SELECT COUNT(*) FROM rate_route_prices_v419)) + ((SELECT COUNT(*) FROM rate_route_prices) <> (SELECT COUNT(*) FROM rate_route_prices a JOIN rate_route_prices_v419 b ON a.route_id = b.route_id AND a.carrier_id = b.carrier_id AND a.vehicle_type = b.vehicle_type AND a.amount = b.amount));
SET @bad = @bad + ((SELECT COUNT(*) FROM rate_sets) <> (SELECT COUNT(*) FROM rate_sets_v419)) + ((SELECT COUNT(*) FROM rate_sets) <> (SELECT COUNT(*) FROM rate_sets a JOIN rate_sets_v419 b ON a.id = b.id AND a.route_id <=> b.route_id AND a.customer_id <=> b.customer_id));
SET @bad = @bad + ((SELECT COUNT(*) FROM transport_rates) <> (SELECT COUNT(*) FROM transport_rates_v419)) + ((SELECT COUNT(*) FROM transport_rates) <> (SELECT COUNT(*) FROM transport_rates a JOIN transport_rates_v419 b ON a.id = b.id AND a.amount = b.amount AND a.set_id <=> b.set_id));
SET @bad = @bad + ((SELECT COUNT(*) FROM transport_rate_subs) <> (SELECT COUNT(*) FROM transport_rate_subs_v419)) + ((SELECT COUNT(*) FROM transport_rate_subs) <> (SELECT COUNT(*) FROM transport_rate_subs a JOIN transport_rate_subs_v419 b ON a.rate_id = b.rate_id AND a.carrier_id = b.carrier_id AND a.amount = b.amount));
SET @stop = (SELECT 1 FROM (SELECT 1 AS n UNION ALL SELECT 2) two WHERE @bad > 0);

DELETE FROM transport_rate_subs;
DELETE FROM transport_rates;
DELETE FROM rate_sets;
DELETE FROM rate_route_prices;
DELETE FROM rate_routes;
COMMIT;
