-- 급여 관리의 [날마다 기록]에서 고친 출퇴근·연장 시간 (12-28 사용자). 찍힌 기록(attendance_scans)은 그대로 두고 계산할 때만 이 값을 씀
-- 시트가 다시 들어와도 덮이지 않음. 고친 내역은 audit_logs (entity = day_fix)
CREATE TABLE IF NOT EXISTS attendance_fixes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  work_date DATE NOT NULL,
  in_min SMALLINT UNSIGNED NULL COMMENT '그날 0시부터 분. NULL 이면 찍힌 대로',
  out_min SMALLINT UNSIGNED NULL COMMENT '자정을 넘기면 1440 보다 큼',
  ot_min SMALLINT UNSIGNED NULL COMMENT '평일은 연장, 토·휴일은 일한 시간. NULL 이면 자동 계산',
  reason VARCHAR(200) NULL,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY ux_attendance_fixes (user_id, work_date),
  KEY ix_attendance_fixes_day (work_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
