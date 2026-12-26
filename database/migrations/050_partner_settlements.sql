-- 정산관리 (12-22 사용자, 엑셀 "고객사별 정산 운영 관리 리스트" 참조): 협력사가 보낸 정산본 → 계약 하불 단가와 비교 → 오차 확인 → 확정
-- 협력사마다 양식이 달라 시트·열 지정을 저장해 두고 다시 씀
CREATE TABLE IF NOT EXISTS settlement_formats (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  partner_name VARCHAR(100) NOT NULL COMMENT '이 양식을 보내는 협력사 약칭',
  config TEXT NOT NULL COMMENT '시트별 항목·머리글 줄·열 이름 JSON',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_settlement_format (partner_name, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 정산본 한 건 = 협력사가 보낸 파일 하나
CREATE TABLE IF NOT EXISTS partner_settlements (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL COMMENT '정산월',
  partner_name VARCHAR(100) NOT NULL COMMENT '협력사 약칭',
  customer_list VARCHAR(1000) NOT NULL DEFAULT '' COMMENT '들어 있는 고객사 (목록 표시용)',
  file_name VARCHAR(200) NULL COMMENT '원본 파일 이름 (파일 자체는 보관하지 않음)',
  format_id INT UNSIGNED NULL,
  sheet_supply DECIMAL(15,2) NULL COMMENT '정산본 거래명세표에 적힌 공급가 합계',
  status VARCHAR(10) NOT NULL DEFAULT 'draft' COMMENT 'draft 확인 중 / confirmed 확정',
  summary MEDIUMTEXT NULL COMMENT '확정한 때의 합계·단계별 손익 JSON',
  memo VARCHAR(1000) NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_by INT UNSIGNED NULL,
  confirmed_at DATETIME NULL,
  KEY idx_partner_settlement (ym, partner_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS partner_settlement_rows (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  settlement_id INT UNSIGNED NOT NULL,
  sort INT UNSIGNED NOT NULL DEFAULT 0,
  section VARCHAR(20) NOT NULL COMMENT 'install / transport / handling / storage / parcel / etc',
  customer_name VARCHAR(100) NOT NULL,
  order_no VARCHAR(100) NULL COMMENT '중복 청구 확인용',
  data TEXT NOT NULL COMMENT '정산본의 줄 JSON. 전화번호와 상세 주소는 저장하지 않음',
  resolve_as VARCHAR(10) NULL COMMENT '오차 처리: claim 협력사 청구대로 / contract 계약 단가로 / exclude 제외',
  note VARCHAR(300) NULL,
  calc TEXT NULL COMMENT '확정한 때의 비교 결과 JSON',
  KEY idx_psr (settlement_id, sort),
  KEY idx_psr_order (order_no),
  CONSTRAINT fk_partner_settlement_rows FOREIGN KEY (settlement_id) REFERENCES partner_settlements(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 한 번 이어 준 것을 다음 달에도 그대로 씀. customer 정산본 고객사 이름 → ERP 고객사, item 품목 → 계약 단가 줄, delivery 주문유형·상태 → 청구율 줄
CREATE TABLE IF NOT EXISTS settlement_maps (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(10) NOT NULL,
  customer_name VARCHAR(100) NOT NULL DEFAULT '',
  section VARCHAR(20) NOT NULL DEFAULT '',
  src_hash CHAR(40) NOT NULL,
  src VARCHAR(500) NOT NULL,
  target VARCHAR(700) NOT NULL,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_settlement_map (kind, customer_name, section, src_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
