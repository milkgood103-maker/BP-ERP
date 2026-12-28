-- 입고(등록 → 확정)와 재고. 재고는 확정할 때만 바뀌고, 바뀐 까닭은 모두 stock_moves 에 남음

CREATE TABLE IF NOT EXISTS inbounds (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  slip_no VARCHAR(20) NOT NULL COMMENT 'IN261223-001',
  company_id INT UNSIGNED NOT NULL,
  center_id INT UNSIGNED NOT NULL,
  reg_date DATE NOT NULL,
  due_date DATE NOT NULL,
  method VARCHAR(50) NULL,
  unit VARCHAR(50) NULL,
  pallet_supplier_id INT UNSIGNED NULL,
  note_customer VARCHAR(500) NULL COMMENT '고객사용 비고',
  note_internal VARCHAR(500) NULL COMMENT '내부 공유용 비고',
  note_charge VARCHAR(500) NULL COMMENT '추가비 비고',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_inbounds_no (slip_no),
  KEY idx_inbounds_due (due_date),
  CONSTRAINT fk_inbounds_company FOREIGN KEY (company_id) REFERENCES companies(id),
  CONSTRAINT fk_inbounds_center FOREIGN KEY (center_id) REFERENCES centers(id),
  CONSTRAINT fk_inbounds_supplier FOREIGN KEY (pallet_supplier_id) REFERENCES companies(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS inbound_lines (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  inbound_id INT UNSIGNED NOT NULL,
  item_id INT UNSIGNED NOT NULL,
  stock_kind VARCHAR(50) NOT NULL,
  qty INT UNSIGNED NOT NULL COMMENT '입고(예정) 수량',
  good_qty INT UNSIGNED NULL COMMENT '확정 양품. 확정 전에는 NULL',
  bad_qty INT UNSIGNED NULL COMMENT '확정 불량',
  expires_on DATE NULL COMMENT '유통기한',
  confirmed_at DATETIME NULL,
  confirmed_by INT UNSIGNED NULL,
  KEY idx_inbound_lines_item (item_id),
  CONSTRAINT fk_inbound_lines_slip FOREIGN KEY (inbound_id) REFERENCES inbounds(id) ON DELETE CASCADE,
  CONSTRAINT fk_inbound_lines_item FOREIGN KEY (item_id) REFERENCES items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 파레트 종류와 수량은 품목과 맞지 않아 전표에 따로 적음
CREATE TABLE IF NOT EXISTS inbound_pallets (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  inbound_id INT UNSIGNED NOT NULL,
  type VARCHAR(50) NOT NULL,
  qty INT UNSIGNED NOT NULL,
  CONSTRAINT fk_inbound_pallets_slip FOREIGN KEY (inbound_id) REFERENCES inbounds(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 추가비: 항목과 수량만. 단가와 정산은 ERP 에서 (사용자 결정 2026-12-23)
CREATE TABLE IF NOT EXISTS inbound_charges (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  inbound_id INT UNSIGNED NOT NULL,
  name VARCHAR(50) NOT NULL,
  grade VARCHAR(50) NULL,
  qty DECIMAL(9,2) NOT NULL,
  CONSTRAINT fk_inbound_charges_slip FOREIGN KEY (inbound_id) REFERENCES inbounds(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stocks (
  center_id INT UNSIGNED NOT NULL,
  item_id INT UNSIGNED NOT NULL,
  stock_kind VARCHAR(50) NOT NULL,
  good INT NOT NULL DEFAULT 0,
  bad INT NOT NULL DEFAULT 0,
  updated_at DATETIME NULL,
  PRIMARY KEY (center_id, item_id, stock_kind),
  KEY idx_stocks_item (item_id),
  CONSTRAINT fk_stocks_center FOREIGN KEY (center_id) REFERENCES centers(id),
  CONSTRAINT fk_stocks_item FOREIGN KEY (item_id) REFERENCES items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS stock_moves (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  center_id INT UNSIGNED NOT NULL,
  item_id INT UNSIGNED NOT NULL,
  stock_kind VARCHAR(50) NOT NULL,
  good INT NOT NULL COMMENT '양품 증감',
  bad INT NOT NULL COMMENT '불량 증감',
  good_after INT NOT NULL,
  bad_after INT NOT NULL,
  reason VARCHAR(20) NOT NULL COMMENT 'inbound 입고 확정 / inbound_cancel 입고 확정 취소',
  ref_no VARCHAR(30) NULL,
  ref_id INT UNSIGNED NULL,
  user_id INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_stock_moves_item (item_id, id),
  CONSTRAINT fk_stock_moves_center FOREIGN KEY (center_id) REFERENCES centers(id),
  CONSTRAINT fk_stock_moves_item FOREIGN KEY (item_id) REFERENCES items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 사진·파일: 입고 사진, 품목의 조립 매뉴얼
CREATE TABLE IF NOT EXISTS uploads (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  owner VARCHAR(10) NOT NULL COMMENT 'inbound / item',
  owner_id INT UNSIGNED NOT NULL,
  stored_name VARCHAR(100) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  mime VARCHAR(100) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_uploads_owner (owner, owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
