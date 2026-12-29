-- 지출 관리: 임대료·통신비처럼 다른 메뉴에 없는 비용. 매달 나가는 것은 시작월~끝월 (12-29)
CREATE TABLE IF NOT EXISTS expenses (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  from_ym CHAR(7) NOT NULL COMMENT '시작월 YYYY-MM',
  to_ym CHAR(7) NULL COMMENT '끝월. 한 번만 나가면 시작월과 같음, 비면 계속',
  category VARCHAR(30) NOT NULL,
  item VARCHAR(100) NOT NULL,
  amount DECIMAL(15,0) NOT NULL COMMENT '한 달 금액 (부가세 뺀 금액)',
  center VARCHAR(100) NULL COMMENT '비면 회사 공통',
  customer_name VARCHAR(100) NULL COMMENT '한 고객사 때문에 나가는 비용이면',
  memo VARCHAR(300) NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NULL,
  KEY ix_expense_ym (from_ym, to_ym)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 손익 관리: 고객사가 쓰는 센터와 나누는 비율
CREATE TABLE IF NOT EXISTS profit_links (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  customer_name VARCHAR(100) NOT NULL,
  center VARCHAR(100) NOT NULL,
  sale_pct DECIMAL(5,2) NULL COMMENT '여러 센터를 쓸 때 매출을 나누는 %. 비면 고르게',
  cost_pct DECIMAL(5,2) NULL COMMENT '센터 비용 가운데 이 고객사 몫 %. 비면 매출 비례',
  UNIQUE KEY uq_profit_link (customer_name, center)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS profit_settings (
  name VARCHAR(40) NOT NULL PRIMARY KEY,
  value VARCHAR(1000) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
