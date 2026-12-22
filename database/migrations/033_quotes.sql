-- 견적관리 (12-22 사용자, 엑셀 "고객사별 견적 관리 내역" 참조): 견적 등록 + 항목 8종 단가 + 운영 비고 + 기준값
-- 항목마다 칸이 달라 줄 내용은 JSON 으로 저장 (칸 정의는 Modules/Quote/Sections.php)
CREATE TABLE IF NOT EXISTS quotes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  quote_no VARCHAR(30) NOT NULL COMMENT '연월일시분-차수',
  quote_date DATE NOT NULL,
  revision SMALLINT UNSIGNED NOT NULL DEFAULT 1 COMMENT '견적차수',
  customer_partner_id INT UNSIGNED NULL COMMENT '거래처에 등록된 고객사 (아직 거래처가 아니면 빈 값)',
  customer_name VARCHAR(100) NOT NULL COMMENT '수신',
  contract_partner_id INT UNSIGNED NULL,
  contract_name VARCHAR(100) NOT NULL COMMENT '계약사 약칭',
  sender_name VARCHAR(100) NULL COMMENT '견적서 발신 상호',
  sender_address VARCHAR(255) NULL,
  title VARCHAR(200) NOT NULL,
  section_order VARCHAR(255) NOT NULL DEFAULT '' COMMENT '견적서에 나가는 항목 순서 (쉼표)',
  remarks TEXT NULL COMMENT '항목별 운영 비고 JSON',
  status VARCHAR(10) NOT NULL DEFAULT 'draft' COMMENT 'draft 작성중 / sent 발송 / won 확정 / lost 미채택',
  version INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '동시에 고칠 때 덮어쓰기 방지',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NULL,
  UNIQUE KEY uq_quote_no (quote_no),
  KEY idx_quote_customer (customer_name, contract_name),
  KEY idx_quote_date (quote_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS quote_items (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  quote_id INT UNSIGNED NOT NULL,
  section VARCHAR(20) NOT NULL,
  sort SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  KEY idx_quote_items (quote_id, section, sort),
  CONSTRAINT fk_quote_items FOREIGN KEY (quote_id) REFERENCES quotes(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 견적 기준값: 견적 제목, 운영 비고, 입출고 기준운임, 팔레트 환산, 배송구분 청구율, 양중비 실비, 택배 원가, AS 단계
CREATE TABLE IF NOT EXISTS quote_presets (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(20) NOT NULL,
  data TEXT NOT NULL,
  sort SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NULL,
  KEY idx_quote_presets (kind, sort)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
