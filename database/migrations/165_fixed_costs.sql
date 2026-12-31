-- 정산운영 > 고정비 관리 (12-31 사용자: 지게차·파레트·복합기·식대 등. 거래처 관리에서 등록한 업체마다 달마다 정산서를 붙이고 단가를 적음)
-- 업체 한 곳의 한 달 = 한 줄. 새 달의 품목과 단가는 화면이 지난번 것을 가져와 보여 주고, 저장해야 줄이 생김
CREATE TABLE IF NOT EXISTS fixed_cost_bills (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL COMMENT '정산월',
  partner_id INT UNSIGNED NOT NULL,
  partner_name VARCHAR(100) NOT NULL COMMENT '저장할 때의 거래처 이름 (거래처가 없어져도 남김)',
  supply DECIMAL(15,0) NOT NULL DEFAULT 0 COMMENT '공급가 합계. 줄에서 계산해 저장',
  vat DECIMAL(15,0) NOT NULL DEFAULT 0 COMMENT '부가세',
  vat_manual TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1이면 정산서에 맞춰 부가세를 직접 적음',
  memo VARCHAR(500) NULL,
  confirmed_at DATETIME NULL COMMENT '확정한 때. 확정한 것만 손익에 들어감',
  confirmed_by INT UNSIGNED NULL,
  paid_on DATE NULL COMMENT '지급한 날 (표시일 뿐 이체는 아님)',
  version INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '동시에 고칠 때 덮어쓰기 방지',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NULL,
  UNIQUE KEY uq_fixed_bill (ym, partner_id),
  KEY ix_fixed_partner (partner_id, ym)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fixed_cost_lines (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  bill_id INT UNSIGNED NOT NULL,
  sort SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  category VARCHAR(30) NOT NULL COMMENT '지게차, 파레트, 복합기, 식대 등',
  item VARCHAR(100) NULL COMMENT '품목·규격',
  center VARCHAR(100) NULL COMMENT '비면 회사 공통',
  qty DECIMAL(12,2) NOT NULL DEFAULT 1,
  unit VARCHAR(20) NULL,
  price DECIMAL(14,2) NULL COMMENT '단가. 비면 아직 안 적음 (확정 못 함). 할인은 음수',
  tax VARCHAR(5) NOT NULL DEFAULT 'add' COMMENT 'add 부가세 별도 / in 단가에 포함 / free 면세',
  supply DECIMAL(15,0) NOT NULL DEFAULT 0 COMMENT '공급가',
  note VARCHAR(200) NULL,
  KEY ix_fixed_line (bill_id, sort),
  CONSTRAINT fk_fixed_line FOREIGN KEY (bill_id) REFERENCES fixed_cost_bills (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fixed_cost_files (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  bill_id INT UNSIGNED NOT NULL,
  stored_name VARCHAR(100) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  mime VARCHAR(100) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  uploaded_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_fixed_file (bill_id),
  CONSTRAINT fk_fixed_file FOREIGN KEY (bill_id) REFERENCES fixed_cost_bills (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
