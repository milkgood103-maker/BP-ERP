-- 고정비의 매출(고객사 청구)과 지급 주체 (1-2 사용자: 고정비 정산도 매입과 매출이 있어야 하고 지급 주체도 정해야 함)
CREATE TABLE IF NOT EXISTS fixed_cost_sales (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  bill_id INT UNSIGNED NOT NULL,
  sort SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  customer_name VARCHAR(100) NOT NULL COMMENT '청구할 고객사 약칭',
  party_name VARCHAR(100) NULL COMMENT '계약사(고객사에 청구하는 곳). 추가 정산으로 넘길 때 필요',
  item VARCHAR(50) NOT NULL COMMENT '고객사 정산서에 나가는 품목명',
  qty DECIMAL(12,2) NOT NULL DEFAULT 1,
  price DECIMAL(15,0) NOT NULL COMMENT '청구 단가 (부가세 별도)',
  amount DECIMAL(15,0) NOT NULL COMMENT '공급가액',
  note VARCHAR(200) NULL COMMENT '고객사 정산서 비고에 나감',
  KEY ix_fixed_sale (bill_id, sort),
  CONSTRAINT fk_fixed_sale FOREIGN KEY (bill_id) REFERENCES fixed_cost_bills (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE fixed_cost_bills
  ADD COLUMN payer VARCHAR(100) NULL COMMENT '지급 주체: 이 업체에 돈을 주는 회사' AFTER partner_name;
ALTER TABLE settlement_extras
  ADD COLUMN fixed_sale TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = 고정비의 매출 표에서 넘어온 줄, 0 = 파레트 출고 내역의 전표비' AFTER fixed_bill_id;
