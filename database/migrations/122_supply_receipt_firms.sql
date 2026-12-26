-- 간이 영수증의 공급자: 계약만으로 계약사 한 곳을 정할 수 없는 고객사에서 사람이 고른 곳 (12-24 사용자)
CREATE TABLE supply_receipt_firms (
  customer_partner_id INT UNSIGNED NOT NULL COMMENT '받는 고객사 거래처',
  firm_partner_id INT UNSIGNED NOT NULL COMMENT '고른 계약사 거래처',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (customer_partner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
