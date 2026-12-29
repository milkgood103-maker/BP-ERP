-- 협력사 견적 (12-29 사용자): 협력사에서 받은 견적을 등록·관리하고, 고객사 견적을 낼 때 원가로 참조
CREATE TABLE IF NOT EXISTS vendor_quotes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  vendor_partner_id INT UNSIGNED NULL COMMENT '거래처에 등록된 협력사 (아직 거래처가 아니면 빈 값)',
  vendor_name VARCHAR(100) NOT NULL COMMENT '견적을 준 곳',
  title VARCHAR(200) NOT NULL,
  quote_date DATE NOT NULL,
  valid_until DATE NULL COMMENT '비면 기한 없음',
  vat_included TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1이면 적힌 단가가 부가세 포함. 비교할 때 1.1로 나눔',
  customer_name VARCHAR(100) NULL COMMENT '어느 고객사 건으로 받았는지 (선택)',
  contact VARCHAR(100) NULL,
  memo VARCHAR(1000) NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'review' COMMENT 'review 검토중 / chosen 채택 / rejected 미채택',
  version INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '동시에 고칠 때 덮어쓰기 방지',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NULL,
  KEY ix_vendor_quote_date (quote_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vendor_quote_items (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  quote_id INT UNSIGNED NOT NULL,
  sort SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  category VARCHAR(30) NOT NULL COMMENT '택배비, 도급비, 지게차, 파레트 임대 등',
  item VARCHAR(100) NOT NULL,
  spec VARCHAR(100) NULL,
  unit VARCHAR(30) NULL COMMENT '단가의 단위: 건, 대/월, 인/일 등',
  price DECIMAL(14,2) NULL COMMENT '적힌 그대로. 비면 별도 협의',
  note VARCHAR(300) NULL COMMENT '최소 수량, 약정 기간 같은 조건',
  KEY ix_vendor_item (quote_id, sort),
  CONSTRAINT fk_vendor_item FOREIGN KEY (quote_id) REFERENCES vendor_quotes (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vendor_quote_files (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  quote_id INT UNSIGNED NOT NULL,
  stored_name VARCHAR(100) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  mime VARCHAR(100) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  uploaded_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_vendor_file (quote_id),
  CONSTRAINT fk_vendor_file FOREIGN KEY (quote_id) REFERENCES vendor_quotes (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
