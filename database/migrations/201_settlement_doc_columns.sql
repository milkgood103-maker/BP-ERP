-- 정산서의 입출고비 시트에 더 넣을 주문 정보 칸 (2027-01-02 사용자 "정산서에도 이 정보들이 들어가는 경우가 있어"). 고객사마다, 고객사 정산서와 협력사 정산서를 따로 기억
CREATE TABLE IF NOT EXISTS settlement_doc_columns (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_name VARCHAR(100) NOT NULL COMMENT '고객사 약칭',
  party_role VARCHAR(10) NOT NULL COMMENT 'customer 고객사 정산서 / partner 협력사 정산서',
  cols VARCHAR(500) NOT NULL COMMENT '고른 칸, 쉼표로 여럿. 아무것도 넣지 않으면 빈칸',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sdc (customer_name, party_role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
