-- 도급비 정산 (12-23 사용자): 도급사마다 단가테이블을 따로 두고, 근태로 도급비(공급가액)를 계산해 확정
CREATE TABLE IF NOT EXISTS outsource_firms (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  scan_name VARCHAR(100) NULL COMMENT '출퇴근 설문의 소속 이름. 단가테이블에 없는 사람을 찾을 때 씀',
  payer VARCHAR(100) NULL COMMENT '도급비를 주는 우리 회사 (급여 지급처와 같은 목록)',
  active TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uq_outsource_firm (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS outsource_rates (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  firm_id INT UNSIGNED NOT NULL,
  from_ym CHAR(7) NOT NULL COMMENT '적용 시작월 YYYY-MM',
  data MEDIUMTEXT NOT NULL COMMENT '공통 단가와 인원별 단가 (JSON)',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_outsource_rate (firm_id, from_ym),
  CONSTRAINT fk_outsource_rate_firm FOREIGN KEY (firm_id) REFERENCES outsource_firms (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS outsource_bills (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  firm_id INT UNSIGNED NOT NULL,
  ym CHAR(7) NOT NULL,
  edits MEDIUMTEXT NULL COMMENT '직접 고친 시간 (JSON)',
  billed MEDIUMTEXT NULL COMMENT '도급사가 보낸 정산서의 시간과 금액 (JSON, 비교용)',
  result MEDIUMTEXT NULL COMMENT '확정한 순간의 계산 결과 (JSON)',
  confirmed_at DATETIME NULL,
  confirmed_by INT UNSIGNED NULL,
  UNIQUE KEY uq_outsource_bill (firm_id, ym),
  CONSTRAINT fk_outsource_bill_firm FOREIGN KEY (firm_id) REFERENCES outsource_firms (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
