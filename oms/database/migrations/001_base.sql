-- 로그인, 고객·협력사, 센터, 품목, 고르는 항목

CREATE TABLE IF NOT EXISTS companies (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  kind VARCHAR(10) NOT NULL COMMENT 'customer 고객사 / partner 협력사(파레트 공급사 포함)',
  address VARCHAR(255) NULL,
  contact_name VARCHAR(50) NULL,
  phone VARCHAR(30) NULL,
  memo VARCHAR(500) NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_companies_name (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS centers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(50) NOT NULL,
  operator_id INT UNSIGNED NULL COMMENT '운영사 (companies 의 협력사)',
  type VARCHAR(10) NOT NULL DEFAULT 'hub' COMMENT 'hub / fdc / external. external 은 재고를 두지 않음',
  parent_id INT UNSIGNED NULL COMMENT '상위 지점',
  address VARCHAR(255) NULL,
  contact_name VARCHAR(50) NULL,
  phone VARCHAR(30) NULL,
  memo VARCHAR(500) NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_centers_name (name),
  CONSTRAINT fk_centers_operator FOREIGN KEY (operator_id) REFERENCES companies(id),
  CONSTRAINT fk_centers_parent FOREIGN KEY (parent_id) REFERENCES centers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  login_id VARCHAR(50) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  must_change TINYINT(1) NOT NULL DEFAULT 0 COMMENT '관리자가 정한 비밀번호라 바꿔야 함',
  name VARCHAR(50) NOT NULL,
  phone VARCHAR(30) NULL,
  role VARCHAR(20) NOT NULL,
  company_id INT UNSIGNED NULL,
  center_id INT UNSIGNED NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  ended_at DATETIME NULL,
  created_by INT UNSIGNED NULL,
  last_login_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_login (login_id),
  CONSTRAINT fk_users_company FOREIGN KEY (company_id) REFERENCES companies(id),
  CONSTRAINT fk_users_center FOREIGN KEY (center_id) REFERENCES centers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS api_tokens (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL,
  device VARCHAR(100) NULL,
  expires_at DATETIME NOT NULL,
  last_used_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_token_hash (token_hash),
  CONSTRAINT fk_token_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS login_guards (
  guard_key VARCHAR(80) NOT NULL,
  device_hash VARCHAR(64) NOT NULL DEFAULT '',
  fails INT UNSIGNED NOT NULL DEFAULT 0,
  locked TINYINT(1) NOT NULL DEFAULT 0,
  locked_until DATETIME NULL,
  since DATETIME NOT NULL,
  PRIMARY KEY (guard_key, device_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS login_devices (
  user_id INT UNSIGNED NOT NULL,
  device_hash VARCHAR(64) NOT NULL,
  last_at DATETIME NOT NULL,
  PRIMARY KEY (user_id, device_hash),
  CONSTRAINT fk_device_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NULL,
  module VARCHAR(30) NOT NULL,
  entity VARCHAR(40) NOT NULL,
  entity_id INT UNSIGNED NULL,
  action VARCHAR(20) NOT NULL,
  detail TEXT NULL,
  ip VARCHAR(45) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_audit_entity (entity, entity_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 화면에서 고르는 항목. 저장은 이름 글자로 해서, 목록에서 빼도 지난 자료는 그대로 보임
CREATE TABLE IF NOT EXISTS choices (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(20) NOT NULL,
  name VARCHAR(50) NOT NULL,
  sort INT NOT NULL DEFAULT 0,
  active TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uq_choices (kind, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO choices (kind, name, sort) VALUES
('in_method', '파레트', 1), ('in_method', '수작업', 2),
('in_unit', '컨테이너 40Ft', 1), ('in_unit', '컨테이너 20Ft', 2), ('in_unit', '11톤', 3), ('in_unit', '5톤축', 4), ('in_unit', '5톤', 5),
('pallet_type', 'N11', 1), ('pallet_type', 'N14', 2),
('stock_kind', '신규', 1), ('stock_kind', '반입', 2), ('stock_kind', '회수', 3), ('stock_kind', '리퍼', 4), ('stock_kind', '재매출', 5),
('charge', '인건비', 1), ('charge', '용차비', 2);

CREATE TABLE IF NOT EXISTS items (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  company_id INT UNSIGNED NOT NULL,
  code VARCHAR(50) NOT NULL,
  name VARCHAR(200) NOT NULL,
  brand VARCHAR(100) NULL,
  category VARCHAR(50) NULL,
  is_package TINYINT(1) NOT NULL DEFAULT 0,
  barcode VARCHAR(50) NULL,
  serial VARCHAR(50) NULL,
  box_qty INT UNSIGNED NULL COMMENT '박스 입수',
  inner_qty INT UNSIGNED NULL COMMENT '내품 수량',
  pallet_qty INT UNSIGNED NULL COMMENT '파레트 입수',
  width DECIMAL(6,1) NULL,
  depth DECIMAL(6,1) NULL,
  height DECIMAL(6,1) NULL,
  weight DECIMAL(7,1) NULL,
  grade VARCHAR(50) NULL COMMENT '정산 등급',
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  UNIQUE KEY uq_items_code (company_id, code),
  KEY idx_items_barcode (barcode),
  CONSTRAINT fk_items_company FOREIGN KEY (company_id) REFERENCES companies(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
