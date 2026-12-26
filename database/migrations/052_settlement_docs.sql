-- 거래명세서·정산서 (12-22 사용자: 출력물이 나오고 메일로 보낼 수 있게). 문서 금액은 확정한 정산본에서 그때그때 냄
-- 정산본에 없는 항목(보관료·관리비·패널티·도급비 등)을 문서에 직접 추가한 줄
CREATE TABLE IF NOT EXISTS settlement_doc_lines (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL COMMENT '정산월',
  customer_name VARCHAR(100) NOT NULL COMMENT '고객사 약칭',
  party_name VARCHAR(100) NOT NULL COMMENT '문서의 공급자(계약사 또는 협력사) 약칭',
  party_role VARCHAR(10) NOT NULL COMMENT 'customer 계약사가 고객사에게 / partner 협력사 정산서',
  section VARCHAR(20) NOT NULL COMMENT 'install / parcel / return / transport / storage / handling / etc / labor',
  item VARCHAR(50) NOT NULL COMMENT '정산서의 내역',
  amount DECIMAL(15,0) NOT NULL COMMENT '공급가액. 빼는 금액은 음수',
  note VARCHAR(200) NULL COMMENT '정산서 비고에 나감',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sdl (ym, customer_name, party_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 메일 파일을 만든 기록. 실제 발송은 직원 PC의 아웃룩에서 하므로 "보냄"이 아니라 "만듦"
CREATE TABLE IF NOT EXISTS settlement_doc_logs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL,
  customer_name VARCHAR(100) NOT NULL,
  party_name VARCHAR(100) NOT NULL,
  party_role VARCHAR(10) NOT NULL,
  mail_to VARCHAR(1000) NOT NULL DEFAULT '',
  files VARCHAR(100) NOT NULL DEFAULT '',
  supply DECIMAL(15,0) NOT NULL COMMENT '그때 문서의 공급가액. 지금과 다르면 화면에서 알림',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sdlog (ym, customer_name, party_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
