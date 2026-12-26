-- 택배사·수송사 정산서 (12-22 사용자): 롯데택배·수송사가 보내는 정산서는 여러 고객사가 섞여 있음
-- 고객사 정산과 따로 올려 두고, 줄마다 고객사를 이어 나중에 고객사 정산에서 배차번호·운송장번호·주문번호·상차일로 찾아 맞춤
CREATE TABLE IF NOT EXISTS carrier_bills (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL COMMENT '정산월',
  carrier_name VARCHAR(100) NOT NULL COMMENT '정산서를 보낸 택배사·수송사 약칭',
  kind VARCHAR(10) NOT NULL COMMENT 'parcel 택배 / transport 수송',
  file_name VARCHAR(200) NULL COMMENT '원본 파일 이름 (파일 자체는 보관하지 않음)',
  vat_included TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = 줄 금액에 부가세가 들어 있음 (공급가 = 금액 / 1.1)',
  status VARCHAR(10) NOT NULL DEFAULT 'loading' COMMENT 'loading 올리는 중 / ready 완료',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_carrier_bill (ym, carrier_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS carrier_bill_rows (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  bill_id INT UNSIGNED NOT NULL,
  sort INT UNSIGNED NOT NULL DEFAULT 0,
  is_return TINYINT(1) NOT NULL DEFAULT 0 COMMENT '반품·회송',
  raw_name VARCHAR(100) NOT NULL DEFAULT '' COMMENT '정산서에 적힌 고객사 이름',
  customer_name VARCHAR(100) NULL COMMENT '이어 준 ERP 고객사 약칭. NULL = 아직 안 이음 또는 당사 부담',
  is_own TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = 당사 부담 (고객사에 청구하지 않음)',
  is_manual TINYINT(1) NOT NULL DEFAULT 0 COMMENT '이름과 상관없이 고객사를 정한 줄: 1 = 직원이 고름, 2 = 배차번호로 찾음',
  excluded VARCHAR(100) NULL COMMENT '뺀 이유. NULL = 정산에 넣음',
  work_date DATE NULL COMMENT '집하일 / 상차일',
  ref_no VARCHAR(40) NULL COMMENT '운송장번호 (숫자·영문만)',
  order_no VARCHAR(100) NULL,
  dispatch_no VARCHAR(40) NULL COMMENT 'ERP 배차번호. 배차관리를 쓰기 전 정산서에는 없음',
  recipient VARCHAR(100) NULL,
  address VARCHAR(100) NULL COMMENT '앞 세 낱말만',
  item VARCHAR(200) NULL,
  size VARCHAR(20) NULL COMMENT '운임 타입 / 톤수',
  qty DECIMAL(10,2) NULL,
  from_place VARCHAR(100) NULL,
  via_place VARCHAR(100) NULL,
  to_place VARCHAR(100) NULL,
  amount DECIMAL(13,2) NOT NULL DEFAULT 0 COMMENT '추가비를 포함한 금액. 부가세 여부는 carrier_bills.vat_included',
  extra DECIMAL(13,2) NULL COMMENT 'amount 안에 든 추가비',
  note VARCHAR(200) NULL,
  KEY idx_cbr_bill (bill_id, sort),
  KEY idx_cbr_customer (customer_name, bill_id),
  KEY idx_cbr_ref (ref_no),
  KEY idx_cbr_order (order_no),
  KEY idx_cbr_dispatch (dispatch_no),
  CONSTRAINT fk_carrier_bill_rows FOREIGN KEY (bill_id) REFERENCES carrier_bills(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
