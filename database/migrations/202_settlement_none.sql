-- 이 달에 정산할 것이 없다고 정한 항목 (2027-01-02 사용자 "항목별로 정산이 없는 경우 정산없음을 처리하고 싶어"). 줄이 있으면 정산없음, 되돌리거나 그 항목의 정산을 만들면 지움
CREATE TABLE IF NOT EXISTS settlement_nones (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL COMMENT '정산월',
  customer_name VARCHAR(100) NOT NULL COMMENT '고객사 약칭',
  section VARCHAR(20) NOT NULL COMMENT '정산 카테고리 (parcel, storage …)',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_settlement_none (ym, customer_name, section)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
