-- 수송관리 모듈

-- 고객사 (화주)
CREATE TABLE IF NOT EXISTS customers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  biz_no VARCHAR(20) NULL,
  center_id INT UNSIGNED NULL COMMENT '주 이용 센터',
  contact_name VARCHAR(50) NULL,
  contact_phone VARCHAR(30) NULL,
  memo VARCHAR(500) NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  KEY idx_customers_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 청구처: 세금계산서를 받는 곳. 고객사 하나에 여러 곳.
CREATE TABLE IF NOT EXISTS billing_accounts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_id INT UNSIGNED NOT NULL,
  name VARCHAR(100) NOT NULL,
  biz_no VARCHAR(20) NULL,
  tax_email VARCHAR(150) NULL,
  closing_rule VARCHAR(50) NULL COMMENT '예: 월말 마감',
  payment_terms VARCHAR(50) NULL COMMENT '예: 익월 25일',
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  note VARCHAR(255) NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_billing_customer (customer_id),
  CONSTRAINT fk_billing_customer FOREIGN KEY (customer_id) REFERENCES customers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 수송사 (협력사 / 자사 차량)
CREATE TABLE IF NOT EXISTS carriers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  kind VARCHAR(10) NOT NULL DEFAULT 'partner' COMMENT 'partner 협력 수송사 / own 자사 차량',
  biz_no VARCHAR(20) NULL,
  contact_name VARCHAR(50) NULL,
  contact_phone VARCHAR(30) NULL,
  bank_info VARCHAR(100) NULL,
  memo VARCHAR(500) NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vehicles (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  carrier_id INT UNSIGNED NOT NULL,
  plate_no VARCHAR(30) NOT NULL,
  vehicle_type VARCHAR(30) NULL COMMENT '예: 11톤 윙',
  driver_name VARCHAR(50) NULL,
  driver_phone VARCHAR(30) NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_vehicles_carrier (carrier_id),
  CONSTRAINT fk_vehicle_carrier FOREIGN KEY (carrier_id) REFERENCES carriers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 배차 (운행 1건)
CREATE TABLE IF NOT EXISTS dispatches (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  dispatch_no VARCHAR(20) NOT NULL,
  center_id INT UNSIGNED NULL,
  customer_id INT UNSIGNED NOT NULL COMMENT '대표 고객사(화주)',
  load_at DATETIME NOT NULL COMMENT '상차 일시',
  requested_arrival_at DATETIME NULL COMMENT '고객 요청 도착 시한',
  eta_at DATETIME NULL COMMENT '예상 도착 시간',
  arrived_at DATETIME NULL COMMENT '실제 도착',
  origin VARCHAR(150) NOT NULL,
  destination VARCHAR(150) NOT NULL,
  distance_km DECIMAL(8,1) NULL,
  vehicle_type VARCHAR(30) NULL COMMENT '요청 차종',
  pallets DECIMAL(8,1) NULL,
  weight_kg DECIMAL(10,1) NULL,
  cbm DECIMAL(8,2) NULL,
  carrier_id INT UNSIGNED NULL,
  vehicle_id INT UNSIGNED NULL,
  plate_no VARCHAR(30) NULL,
  driver_name VARCHAR(50) NULL,
  driver_phone VARCHAR(30) NULL,
  billing_type VARCHAR(20) NOT NULL DEFAULT 'customer' COMMENT 'customer 고객사 청구 / company_fault 당사 귀책',
  fault_reason VARCHAR(100) NULL,
  split_basis VARCHAR(10) NULL COMMENT 'NULL 단일 청구 / pallet / weight / cbm / fixed',
  sale_amount BIGINT NOT NULL DEFAULT 0 COMMENT '매출 합계(청구 라인 합)',
  purchase_amount BIGINT NOT NULL DEFAULT 0 COMMENT '매입(수송사 지급)',
  status VARCHAR(20) NOT NULL DEFAULT 'waiting' COMMENT 'waiting/assigned/in_transit/delivered/cancelled',
  memo VARCHAR(1000) NULL,
  created_by INT UNSIGNED NULL,
  updated_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  UNIQUE KEY uq_dispatch_no (dispatch_no),
  KEY idx_dispatch_load (load_at),
  KEY idx_dispatch_customer (customer_id),
  KEY idx_dispatch_carrier (carrier_id),
  KEY idx_dispatch_status (status),
  CONSTRAINT fk_dispatch_customer FOREIGN KEY (customer_id) REFERENCES customers(id),
  CONSTRAINT fk_dispatch_carrier FOREIGN KEY (carrier_id) REFERENCES carriers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 청구 라인: 단일 청구면 1줄, 합적 분할이면 화주별 여러 줄. 당사 귀책이면 0줄.
CREATE TABLE IF NOT EXISTS dispatch_charges (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  dispatch_id INT UNSIGNED NOT NULL,
  customer_id INT UNSIGNED NOT NULL,
  billing_account_id INT UNSIGNED NULL,
  pallets DECIMAL(8,1) NULL,
  weight_kg DECIMAL(10,1) NULL,
  cbm DECIMAL(8,2) NULL,
  ratio DECIMAL(7,4) NOT NULL DEFAULT 1,
  amount BIGINT NOT NULL DEFAULT 0,
  KEY idx_charge_dispatch (dispatch_id),
  KEY idx_charge_customer (customer_id),
  CONSTRAINT fk_charge_dispatch FOREIGN KEY (dispatch_id) REFERENCES dispatches(id) ON DELETE CASCADE,
  CONSTRAINT fk_charge_customer FOREIGN KEY (customer_id) REFERENCES customers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 사진·인수증 (카톡/문자로 받은 이미지를 직원이 업로드)
CREATE TABLE IF NOT EXISTS dispatch_attachments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  dispatch_id INT UNSIGNED NOT NULL,
  kind VARCHAR(10) NOT NULL DEFAULT 'photo' COMMENT 'pod 인수증 / photo 사진 / other',
  stored_name VARCHAR(100) NOT NULL,
  original_name VARCHAR(255) NULL,
  mime VARCHAR(100) NULL,
  size_bytes INT UNSIGNED NULL,
  uploaded_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_att_dispatch (dispatch_id),
  CONSTRAINT fk_att_dispatch FOREIGN KEY (dispatch_id) REFERENCES dispatches(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 정산: 월 마감 + 거래처별 확정
CREATE TABLE IF NOT EXISTS settlement_closings (
  ym CHAR(7) NOT NULL PRIMARY KEY COMMENT 'YYYY-MM',
  closed_by INT UNSIGNED NULL,
  closed_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS settlement_confirmations (
  ym CHAR(7) NOT NULL,
  party_type VARCHAR(10) NOT NULL COMMENT 'customer / carrier',
  party_id INT UNSIGNED NOT NULL,
  confirmed_by INT UNSIGNED NULL,
  confirmed_at DATETIME NOT NULL,
  PRIMARY KEY (ym, party_type, party_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
