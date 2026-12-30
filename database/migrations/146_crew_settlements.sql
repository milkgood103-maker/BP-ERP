-- 설치팀 정산 (12-30 사용자): 거래처 관리에서 협력사 종류를 "직영설치팀"(crew)으로 고른 곳의 월별 정산. 금액 칸은 사용자 엑셀 양식 그대로
CREATE TABLE IF NOT EXISTS crew_settlements (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL COMMENT '정산월 YYYY-MM',
  partner_id INT UNSIGNED NOT NULL,
  prepaid BIGINT NOT NULL DEFAULT 0 COMMENT '선불비',
  missed BIGINT NOT NULL DEFAULT 0 COMMENT '지급누락',
  support BIGINT NOT NULL DEFAULT 0 COMMENT '비용지원',
  defect BIGINT NOT NULL DEFAULT 0 COMMENT '취급하자 (적은 부호대로 더함)',
  extra BIGINT NOT NULL DEFAULT 0 COMMENT '추가공제 (적은 부호대로 더함)',
  cod BIGINT NOT NULL DEFAULT 0 COMMENT '착불비(기지급금)',
  fee BIGINT NOT NULL DEFAULT 0 COMMENT '수수료',
  etc BIGINT NOT NULL DEFAULT 0 COMMENT '기타 (수수료처럼 뺌)',
  tax VARCHAR(10) NOT NULL DEFAULT 'vat' COMMENT 'vat 부가세 10% / income 기타소득세 3.3% / none',
  gross BIGINT NOT NULL DEFAULT 0 COMMENT '합계 (저장할 때 계산한 값. 아래도 같음)',
  supply BIGINT NOT NULL DEFAULT 0 COMMENT '공급가액',
  vat BIGINT NOT NULL DEFAULT 0 COMMENT '부가세',
  income BIGINT NOT NULL DEFAULT 0 COMMENT '기타소득세 (빼는 금액이라 음수)',
  total BIGINT NOT NULL DEFAULT 0 COMMENT '세금까지 더한 합계',
  pay BIGINT NOT NULL DEFAULT 0 COMMENT '실지급',
  memo VARCHAR(300) NULL,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_crew_month (ym, partner_id),
  KEY ix_crew_partner (partner_id, ym)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS crew_months (
  ym CHAR(7) NOT NULL PRIMARY KEY,
  confirmed_at DATETIME NULL COMMENT '확정하면 그 달은 고칠 수 없음',
  confirmed_by INT UNSIGNED NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
