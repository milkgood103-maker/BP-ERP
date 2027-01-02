-- 계약마다 정산서를 보내지 않는 업체 (2027-01-02 사용자 "그 옆에 정산서 발송여부를 체크하고 여부에 따라 정산 발송을 막는 내용"). 줄이 없으면 발송
CREATE TABLE IF NOT EXISTS contract_doc_skips (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  contract_id INT UNSIGNED NOT NULL,
  party_name VARCHAR(100) NOT NULL COMMENT '계약사나 1~5차 협력사 이름',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_contract_doc_skip (contract_id, party_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
