-- 고정비 파레트: 일자별 상차지 → 하차지 출고 내역, 줄마다 청구할 고객사, 고객사별 전표비 (12-31 사용자)
CREATE TABLE IF NOT EXISTS fixed_cost_moves (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  bill_id INT UNSIGNED NOT NULL,
  sort SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  kind VARCHAR(5) NOT NULL COMMENT 'out 출고 / in 입고 / ret 반납',
  day TINYINT UNSIGNED NOT NULL,
  from_name VARCHAR(100) NULL COMMENT '상차지명',
  to_name VARCHAR(100) NULL COMMENT '하차지명',
  note VARCHAR(100) NULL COMMENT '파일의 비고. 고객사를 고를 때 참고',
  qty VARCHAR(500) NOT NULL COMMENT 'JSON {유형: 수량}. 입고 파일에는 수량이 없어 null',
  customer_name VARCHAR(100) NULL COMMENT '청구할 고객사. 빈 값 = 아직 안 고름, - = 당사 부담',
  KEY ix_fixed_move (bill_id, sort),
  CONSTRAINT fk_fixed_move FOREIGN KEY (bill_id) REFERENCES fixed_cost_bills (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 하차지(와 비고)마다 마지막에 고른 고객사. 다음 달 처음 값
CREATE TABLE IF NOT EXISTS fixed_cost_move_customers (
  partner_id INT UNSIGNED NOT NULL,
  match_key VARCHAR(191) NOT NULL COMMENT '하차지명|비고 (띄어쓰기 없앰)',
  customer_name VARCHAR(100) NOT NULL,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (partner_id, match_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE fixed_cost_bills
  ADD COLUMN charge TEXT NULL COMMENT 'JSON {prices: {고객사: {유형: 단가}}, parties: {고객사: 계약사}}' AFTER stock_close;
ALTER TABLE settlement_extras
  ADD COLUMN fixed_bill_id INT UNSIGNED NULL COMMENT '고정비 관리의 고객사 청구에서 넘어온 줄. 고정비에서만 고침' AFTER fault_id,
  ADD KEY ix_extra_fixed (fixed_bill_id);
