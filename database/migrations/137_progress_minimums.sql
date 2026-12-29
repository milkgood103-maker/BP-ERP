-- 월 정산 진행판: 문서(고객사 청구 / 협력사 지급)마다 계산서와 입금·지급을 적음 (12-29)
CREATE TABLE IF NOT EXISTS settlement_marks (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL COMMENT '정산월',
  customer_name VARCHAR(100) NOT NULL COMMENT '고객사 약칭',
  party_name VARCHAR(100) NOT NULL COMMENT '문서의 공급자 약칭',
  party_role VARCHAR(10) NOT NULL COMMENT 'customer 고객사 청구 / partner 협력사 지급',
  invoiced_on DATE NULL COMMENT '계산서 발행일(협력사는 받은 날)',
  due_on DATE NULL COMMENT '입금(지급) 예정일',
  paid_on DATE NULL COMMENT '입금(지급)한 날',
  amount DECIMAL(15,0) NULL COMMENT '계산서 합계(부가세 포함). 비면 정산서 합계',
  memo VARCHAR(300) NULL,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_settlement_mark (ym, customer_name, party_name, party_role)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 비품 최소 재고: 센터·품목마다 이 수량 아래면 부족으로 표시 (12-29)
CREATE TABLE IF NOT EXISTS supply_minimums (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  item VARCHAR(50) NOT NULL,
  center VARCHAR(50) NOT NULL,
  qty INT UNSIGNED NOT NULL,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_supply_minimum (item, center)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
