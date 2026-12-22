-- 보관비 품목별 파렛트 적재 기준 (12-22 사용자): 재고 ÷ 1파렛트 적재량(올림) = 파렛트 수, × 파렛트당 평수 = 청구 평수, × 계약 평당 단가 = 보관료
CREATE TABLE IF NOT EXISTS settlement_storage_items (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_name VARCHAR(100) NOT NULL COMMENT '고객사 약칭',
  item_hash CHAR(40) NOT NULL COMMENT '품목코드(없으면 품목명)로 찾음',
  item_code VARCHAR(200) NULL,
  item_name VARCHAR(200) NULL,
  per_plt DECIMAL(12,2) NULL COMMENT '1파렛트 적재량(개)',
  area DECIMAL(8,3) NULL COMMENT '파렛트 1개의 청구 평수',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_storage_item (customer_name, item_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
