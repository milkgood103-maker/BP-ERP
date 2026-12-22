-- 023: 수송단가 (12-21 사용자 요청). 고객사 + 상차지·경유지·하차지(센터 또는 주소) + 1차 협력사 + 수송협력사(여러 곳) + 톤수별 단가를 한 묶음으로
-- 매출 = 고객사 단가, 매입 = 1차 협력사 단가. 수송협력사 단가는 1차 협력사가 실제 운송사에 주는 금액(참고)
CREATE TABLE IF NOT EXISTS rate_sets (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id INT UNSIGNED NOT NULL,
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
  waypoints VARCHAR(500) NULL COMMENT '경유지 이름, | 로 구분 (순서대로)',
  first_carrier_id INT UNSIGNED NULL COMMENT '1차 협력사',
  haul_carrier_ids VARCHAR(200) NULL COMMENT '수송협력사 번호, 쉼표 (화면 열 순서)',
  valid_from DATE NOT NULL,
  valid_to DATE NULL,
  memo VARCHAR(255) NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  KEY idx_rate_sets_customer (customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 수송협력사별 톤수 단가 (1차 협력사 매입 단가 줄에 딸림)
CREATE TABLE IF NOT EXISTS transport_rate_subs (
  rate_id INT UNSIGNED NOT NULL,
  carrier_id INT UNSIGNED NOT NULL,
  amount BIGINT NOT NULL,
  PRIMARY KEY (rate_id, carrier_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE transport_rates
  ADD COLUMN set_id INT UNSIGNED NULL AFTER id,
  ADD COLUMN origin_center_id INT UNSIGNED NULL AFTER carrier_id,
  ADD COLUMN dest_center_id INT UNSIGNED NULL AFTER origin_center_id,
  ADD COLUMN waypoints VARCHAR(500) NULL AFTER dest_dong,
  ADD KEY idx_rate_set (set_id);
