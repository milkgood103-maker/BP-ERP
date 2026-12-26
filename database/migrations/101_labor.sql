-- 외부 인력비 (12-23 사용자): 센터마다 매출 발생 여부·고객사·단가를 설정하고, 출퇴근 기록으로 매출·매입을 계산
CREATE TABLE IF NOT EXISTS labor_rules (
  from_ym CHAR(7) PRIMARY KEY COMMENT '적용 시작월 YYYY-MM',
  data MEDIUMTEXT NOT NULL COMMENT '센터별 고객사·단가와 외부 인력 이름 (JSON)',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS labor_months (
  ym CHAR(7) PRIMARY KEY,
  edits MEDIUMTEXT NULL COMMENT '직접 고친 일수·시간 (JSON)',
  pays MEDIUMTEXT NULL COMMENT '실제 지급 내역과 증빙 유무 (JSON). 확정 뒤에도 적을 수 있음',
  result MEDIUMTEXT NULL COMMENT '확정한 순간의 계산 결과 (JSON)',
  confirmed_at DATETIME NULL,
  confirmed_by INT UNSIGNED NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
