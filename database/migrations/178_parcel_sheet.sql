-- 정산 검증: 홈케어 택배 구글 시트에서 가져오기 (12-31 사용자). 시트의 줄을 그대로 비춰 두고, 정산을 만들 때 복사함
-- 전화번호·상세 주소·요청란은 구글에서 보내지 않음
CREATE TABLE IF NOT EXISTS parcel_sheet_rows (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  row_key CHAR(40) NOT NULL COMMENT '운송장번호로 만든 열쇠. 번호가 없으면 일자·고객사·받는 분·품목',
  work_date DATE NOT NULL,
  section VARCHAR(10) NOT NULL COMMENT 'parcel 택배비 / return 반품비',
  sort INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '시트의 줄 번호',
  data TEXT NOT NULL COMMENT '정산 원자료 칸(JSON)',
  UNIQUE KEY uq_parcel_sheet_key (row_key),
  KEY ix_parcel_sheet_date (work_date, section)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS parcel_sheet_settings (
  name VARCHAR(40) NOT NULL PRIMARY KEY,
  value TEXT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 시트의 한 줄은 정산 한 곳에만
ALTER TABLE partner_settlement_rows
  ADD COLUMN sheet_key CHAR(40) NULL COMMENT '구글 시트에서 가져온 줄 (parcel_sheet_rows.row_key)',
  ADD UNIQUE KEY uq_settlement_sheet_key (sheet_key);
