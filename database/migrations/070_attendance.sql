-- 근태현황 (12-22 사용자): 구글 설문 응답 시트의 출퇴근 기록을 그대로 쌓고, 지각·조기퇴근·추가근무는 볼 때 계산
CREATE TABLE IF NOT EXISTS attendance_scans (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  scan_key CHAR(40) NOT NULL COMMENT '시각+이름+출퇴근. 같은 응답은 한 번만',
  source VARCHAR(100) NOT NULL COMMENT '구글 시트 id 또는 file(직접 올린 파일)',
  scanned_at DATETIME NOT NULL,
  work_date DATE NOT NULL COMMENT '새벽 5시 전 퇴근은 전날 근무',
  worker VARCHAR(80) NOT NULL,
  worker_key VARCHAR(80) NOT NULL COMMENT '띄어쓰기·대소문자를 뺀 이름',
  kind VARCHAR(4) NOT NULL COMMENT 'in 출근 / out 퇴근',
  center VARCHAR(100) NULL,
  job VARCHAR(100) NULL COMMENT '근무 형태',
  company VARCHAR(100) NULL COMMENT '소속',
  shift VARCHAR(20) NULL COMMENT '근무조 HH:MM~HH:MM',
  note VARCHAR(500) NULL COMMENT '요청사항',
  extra VARCHAR(100) NULL COMMENT '추가근무·휴일특근',
  UNIQUE KEY uq_attendance_scan (scan_key),
  KEY ix_attendance_date (work_date),
  KEY ix_attendance_source (source, scanned_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS attendance_settings (
  name VARCHAR(40) PRIMARY KEY,
  value VARCHAR(255) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
