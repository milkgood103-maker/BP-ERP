-- 계약관리 (12-22 사용자, 엑셀 "고객사별 정산 운영 관리 리스트" 참조): 확정 견적 → 계약 구조(계약사~4차협력사) + 하불 단가
-- 고객사 단가(계약사 단가)는 확정 견적에서 그대로 복사해 고정, 하불 단가만 계약에서 적음
CREATE TABLE IF NOT EXISTS contracts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  contract_no VARCHAR(20) NOT NULL,
  quote_id INT UNSIGNED NULL COMMENT '이 계약의 바탕이 된 확정 견적',
  customer_partner_id INT UNSIGNED NULL,
  customer_name VARCHAR(100) NOT NULL,
  contract_partner_id INT UNSIGNED NULL,
  contract_name VARCHAR(100) NOT NULL COMMENT '계약사 약칭',
  title VARCHAR(200) NOT NULL,
  contract_date DATE NULL COMMENT '계약일',
  start_date DATE NOT NULL COMMENT '단가 적용 시작일',
  end_date DATE NULL COMMENT '비우면 계속',
  status VARCHAR(10) NOT NULL DEFAULT 'active' COMMENT 'active / ended 직접 종료',
  memo VARCHAR(1000) NULL COMMENT '계약을 보는 직원 모두에게 보임',
  section_order VARCHAR(255) NOT NULL DEFAULT '',
  remarks TEXT NULL COMMENT '항목별 운영 비고 JSON (견적에서 복사)',
  labels TEXT NULL COMMENT '견적에서 바꾼 머리글 이름 JSON',
  prev_contract_id INT UNSIGNED NULL COMMENT '이 계약이 대체한 이전 계약',
  version INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '동시에 고칠 때 덮어쓰기 방지',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NULL,
  UNIQUE KEY uq_contract_no (contract_no),
  UNIQUE KEY uq_contract_quote (quote_id),
  KEY idx_contract_customer (customer_name, contract_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 항목(설치비·운송비 …)마다 정산구조와 1~4차 협력사가 다를 수 있음
CREATE TABLE IF NOT EXISTS contract_sections (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  contract_id INT UNSIGNED NOT NULL,
  section VARCHAR(20) NOT NULL,
  structure VARCHAR(5) NOT NULL DEFAULT 'seq' COMMENT 'seq 순차하불 / 2-3 = 2-3차 동급',
  tier1_name VARCHAR(100) NULL,
  tier1_id INT UNSIGNED NULL,
  tier2_name VARCHAR(100) NULL,
  tier2_id INT UNSIGNED NULL,
  tier3_name VARCHAR(100) NULL,
  tier3_id INT UNSIGNED NULL,
  tier4_name VARCHAR(100) NULL,
  tier4_id INT UNSIGNED NULL,
  UNIQUE KEY uq_contract_section (contract_id, section),
  CONSTRAINT fk_contract_sections FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS contract_items (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  contract_id INT UNSIGNED NOT NULL,
  section VARCHAR(20) NOT NULL,
  sort SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  data TEXT NOT NULL COMMENT '확정 견적의 줄 (고객사 단가, 원가 칸 제외) JSON',
  subs TEXT NULL COMMENT '하불 단가 JSON {칸: [1차, 2차, 3차, 4차]}',
  KEY idx_contract_items (contract_id, section, sort),
  CONSTRAINT fk_contract_items FOREIGN KEY (contract_id) REFERENCES contracts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
