-- 현재 운영 단가 (12-29 사용자): 협력사 견적의 단가를 지금 쓰고 있는 조건과 비교
CREATE TABLE IF NOT EXISTS vendor_currents (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  category VARCHAR(30) NOT NULL,
  item VARCHAR(100) NOT NULL,
  spec VARCHAR(100) NULL,
  unit VARCHAR(30) NULL,
  place VARCHAR(100) NULL COMMENT '센터나 고객사마다 조건이 다르면 나눠 적음. 비면 전체',
  vendor_name VARCHAR(100) NOT NULL COMMENT '지금 쓰는 협력사',
  price DECIMAL(14,2) NOT NULL COMMENT '부가세 별도. source 가 있으면 마지막으로 읽은 값',
  source VARCHAR(50) NULL COMMENT 'ERP 단가를 따라감: parcel:/contract:/outsource: + 표시. 비면 직접 적은 단가',
  qty DECIMAL(12,2) NULL COMMENT '월 사용량. 있으면 월 비용으로도 비교',
  note VARCHAR(300) NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
