-- 주소 기반 운송 단가표
-- 주소는 시도 / 시군구 / 읍면동 3단계로 나눠 저장 (예: 경기 / 용인시 처인구 / 백암면, 서울 / 강서구 / 마곡동)

ALTER TABLE dispatches
  ADD COLUMN origin_sido VARCHAR(20) NULL AFTER origin,
  ADD COLUMN origin_sigungu VARCHAR(40) NULL AFTER origin_sido,
  ADD COLUMN origin_dong VARCHAR(40) NULL AFTER origin_sigungu,
  ADD COLUMN dest_sido VARCHAR(20) NULL AFTER destination,
  ADD COLUMN dest_sigungu VARCHAR(40) NULL AFTER dest_sido,
  ADD COLUMN dest_dong VARCHAR(40) NULL AFTER dest_sigungu,
  ADD COLUMN sale_rate_id INT UNSIGNED NULL COMMENT '적용된 매출 단가' AFTER sale_amount,
  ADD COLUMN purchase_rate_id INT UNSIGNED NULL COMMENT '적용된 매입 단가' AFTER purchase_amount;

ALTER TABLE centers
  ADD COLUMN sido VARCHAR(20) NULL AFTER address,
  ADD COLUMN sigungu VARCHAR(40) NULL AFTER sido,
  ADD COLUMN dong VARCHAR(40) NULL AFTER sigungu;

-- 단가: 비어 있는 칸은 "전체"로 취급. 여러 줄이 맞으면 더 구체적인 줄이 이김
--  (고객사/수송사 지정 > 차종 지정 > 도착 읍면동 > 도착 시군구 > 출발 읍면동 > 출발 시군구 > 출발 시도)
CREATE TABLE IF NOT EXISTS transport_rates (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rate_type VARCHAR(10) NOT NULL COMMENT 'sale 매출(고객사 청구) / purchase 매입(수송사 지급)',
  customer_id INT UNSIGNED NULL COMMENT '매출 단가의 고객사 (NULL = 공통)',
  carrier_id INT UNSIGNED NULL COMMENT '매입 단가의 수송사 (NULL = 공통)',
  origin_sido VARCHAR(20) NULL,
  origin_sigungu VARCHAR(40) NULL,
  origin_dong VARCHAR(40) NULL,
  dest_sido VARCHAR(20) NOT NULL,
  dest_sigungu VARCHAR(40) NULL,
  dest_dong VARCHAR(40) NULL,
  vehicle_type VARCHAR(30) NULL,
  amount BIGINT NOT NULL,
  valid_from DATE NOT NULL,
  valid_to DATE NULL,
  memo VARCHAR(255) NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  KEY idx_rate_lookup (rate_type, dest_sido, dest_sigungu),
  KEY idx_rate_customer (customer_id),
  KEY idx_rate_carrier (carrier_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
;
-- 자주 쓰는 장소 (상차지·하차지: 고객사 물류센터, DC, 공장, 항만 등). 배차 등록 때 골라서 바로 입력
CREATE TABLE IF NOT EXISTS places (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL COMMENT '예: 다온 부산 사상 DC',
  customer_id INT UNSIGNED NULL COMMENT '특정 고객사 장소면 지정',
  address VARCHAR(255) NULL,
  sido VARCHAR(20) NULL,
  sigungu VARCHAR(40) NULL,
  dong VARCHAR(40) NULL,
  contact_name VARCHAR(50) NULL,
  contact_phone VARCHAR(30) NULL,
  memo VARCHAR(255) NULL COMMENT '예: 하차 07~16시, 도크 3번',
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  KEY idx_places_customer (customer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
