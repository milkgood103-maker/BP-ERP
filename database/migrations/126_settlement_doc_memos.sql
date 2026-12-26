-- 정산비고 (12-26 사용자): 정산서의 비고 칸에 직원이 적는 문구. 문서(정산월 + 고객사 + 공급자)마다 따로. 금액과 상관없어 확정한 정산에도 적음
CREATE TABLE IF NOT EXISTS settlement_doc_memos (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL COMMENT '정산월',
  customer_name VARCHAR(100) NOT NULL COMMENT '고객사 약칭',
  party_name VARCHAR(100) NOT NULL COMMENT '문서의 공급자(계약사 또는 협력사) 약칭',
  party_role VARCHAR(10) NOT NULL COMMENT 'customer 계약사가 고객사에게 / partner 협력사 정산서',
  memo VARCHAR(500) NOT NULL COMMENT '여러 줄. 정산서 비고에 나감',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_sdm (ym, customer_name, party_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
