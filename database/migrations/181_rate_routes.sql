-- 181: 수송 단가를 노선 하나로 (12-31 사용자). 노선(상차지·경유지·하차지, 센터까지 같을 때만) 하나에 수송협력사 단가·목표단가가 공통이고,
--      고객사·1차 협력사 단가(rate_sets)는 그 안의 줄. 배차가 찾는 transport_rates·transport_rate_subs 는 그대로 두므로 단가 찾기 결과는 안 바뀜
-- 되돌리기용 사본 (고치기 전 그대로)
CREATE TABLE IF NOT EXISTS rate_sets_v417 LIKE rate_sets;
INSERT IGNORE INTO rate_sets_v417 SELECT * FROM rate_sets;
CREATE TABLE IF NOT EXISTS transport_rates_v417 LIKE transport_rates;
INSERT IGNORE INTO transport_rates_v417 SELECT * FROM transport_rates;
CREATE TABLE IF NOT EXISTS transport_rate_subs_v417 LIKE transport_rate_subs;
INSERT IGNORE INTO transport_rate_subs_v417 SELECT * FROM transport_rate_subs;

CREATE TABLE IF NOT EXISTS rate_routes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  route_key VARCHAR(700) NOT NULL COMMENT '상차지>경유지>하차지 (센터 번호 c.. 또는 주소구분 r..). RateRouteController::key 와 같은 식',
  group_id INT UNSIGNED NULL COMMENT '상차지 여러 곳을 한 번에 넣은 노선끼리 같은 번호',
  origin VARCHAR(150) NULL,
  origin_center_id INT UNSIGNED NULL,
  origin_sido VARCHAR(20) NULL,
  origin_sigungu VARCHAR(40) NULL,
  origin_dong VARCHAR(40) NULL,
  destination VARCHAR(150) NOT NULL,
  dest_center_id INT UNSIGNED NULL,
  dest_sido VARCHAR(20) NOT NULL,
  dest_sigungu VARCHAR(40) NULL,
  dest_dong VARCHAR(40) NULL,
  waypoints VARCHAR(500) NULL,
  haul_carrier_ids VARCHAR(1000) NULL COMMENT '수송협력사 번호, 쉼표 (화면 열 순서)',
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '저장할 때마다 1씩. 오래된 창에서 저장하는 것을 막음',
  KEY idx_rate_routes_key (route_key(180)),
  KEY idx_rate_routes_group (group_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 노선에 공통인 톤수별 금액. carrier_id 0 = 목표단가, 아니면 그 수송협력사 단가. 줄이 없는데 고객사 줄끼리 금액이 다르면 화면에서 고르게 함
CREATE TABLE IF NOT EXISTS rate_route_prices (
  route_id INT UNSIGNED NOT NULL,
  carrier_id INT UNSIGNED NOT NULL DEFAULT 0,
  vehicle_type VARCHAR(30) NOT NULL,
  amount BIGINT NOT NULL,
  PRIMARY KEY (route_id, carrier_id, vehicle_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE rate_sets ADD COLUMN route_id INT UNSIGNED NULL AFTER group_id, ADD COLUMN route_key VARCHAR(700) NULL, ADD KEY idx_rate_sets_route (route_id);
UPDATE rate_sets SET route_key = CONCAT(
    IF(origin_center_id IS NOT NULL, CONCAT('c', origin_center_id), CONCAT('r', COALESCE(origin_sido, ''), '/', COALESCE(origin_sigungu, ''), '/', COALESCE(origin_dong, ''))), '>',
    COALESCE(waypoints, ''), '>',
    IF(dest_center_id IS NOT NULL, CONCAT('c', dest_center_id), CONCAT('r', COALESCE(dest_sido, ''), '/', COALESCE(dest_sigungu, ''), '/', COALESCE(dest_dong, ''))))
  WHERE active = 1;
INSERT INTO rate_routes (route_key, group_id, origin, origin_center_id, origin_sido, origin_sigungu, origin_dong, destination, dest_center_id, dest_sido, dest_sigungu, dest_dong, waypoints, haul_carrier_ids, created_by, created_at)
  SELECT s.route_key, g.group_id, s.origin, s.origin_center_id, s.origin_sido, s.origin_sigungu, s.origin_dong, s.destination, s.dest_center_id, s.dest_sido, s.dest_sigungu, s.dest_dong, s.waypoints, g.hauls, s.created_by, g.first_at
  FROM rate_sets s JOIN (SELECT MAX(id) AS id, MIN(group_id) AS group_id, GROUP_CONCAT(haul_carrier_ids ORDER BY id) AS hauls, MIN(created_at) AS first_at FROM rate_sets WHERE active = 1 GROUP BY route_key) g ON g.id = s.id;
UPDATE rate_sets s JOIN rate_routes r ON r.route_key = s.route_key SET s.route_id = r.id WHERE s.active = 1;
ALTER TABLE rate_sets DROP COLUMN route_key;

-- 지금 쓰는 고객사 줄끼리 금액이 모두 같은 칸만 공통 금액으로 (다르면 짐작하지 않고 비워 둠)
INSERT INTO rate_route_prices (route_id, carrier_id, vehicle_type, amount)
  SELECT s.route_id, x.carrier_id, r.vehicle_type, MIN(x.amount)
  FROM rate_sets s JOIN transport_rates r ON r.set_id = s.id AND r.active = 1 AND r.rate_type = 'purchase' AND r.vehicle_type IS NOT NULL
  JOIN transport_rate_subs x ON x.rate_id = r.id
  WHERE s.active = 1 AND (s.valid_to IS NULL OR s.valid_to >= CURDATE())
    AND NOT EXISTS (SELECT 1 FROM rate_sets n WHERE n.route_id = s.route_id AND n.active = 1 AND n.customer_id <=> s.customer_id AND n.first_carrier_id <=> s.first_carrier_id AND n.valid_from > s.valid_from AND n.valid_from <= CURDATE())
  GROUP BY s.route_id, x.carrier_id, r.vehicle_type HAVING COUNT(DISTINCT x.amount) = 1;
INSERT INTO rate_route_prices (route_id, carrier_id, vehicle_type, amount)
  SELECT s.route_id, 0, r.vehicle_type, MIN(r.amount)
  FROM rate_sets s JOIN transport_rates r ON r.set_id = s.id AND r.active = 1 AND r.rate_type = 'target' AND r.vehicle_type IS NOT NULL
  WHERE s.active = 1 AND (s.valid_to IS NULL OR s.valid_to >= CURDATE())
    AND NOT EXISTS (SELECT 1 FROM rate_sets n WHERE n.route_id = s.route_id AND n.active = 1 AND n.customer_id <=> s.customer_id AND n.first_carrier_id <=> s.first_carrier_id AND n.valid_from > s.valid_from AND n.valid_from <= CURDATE())
  GROUP BY s.route_id, r.vehicle_type HAVING COUNT(DISTINCT r.amount) = 1;
