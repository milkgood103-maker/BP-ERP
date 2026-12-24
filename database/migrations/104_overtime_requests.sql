-- 추가 근무·토요일(휴일) 근무 신청 (12-23 사용자: 미리 신청 → 수석 승인, 대표 참조. 승인된 것만 계산)
-- 언제부터 승인된 것만 계산할지는 attendance_settings 의 overtime_from (비어 있으면 적용 안 함)
CREATE TABLE IF NOT EXISTS overtime_requests (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  work_date DATE NOT NULL,
  from_min SMALLINT UNSIGNED NOT NULL COMMENT '그날 0시부터 분',
  to_min SMALLINT UNSIGNED NOT NULL COMMENT '자정을 넘기면 1440 보다 큼',
  reason VARCHAR(300) NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'wait' COMMENT 'wait / approved / rejected / canceled',
  answer VARCHAR(300) NULL COMMENT '반려 사유',
  created_by INT UNSIGNED NOT NULL COMMENT '관리자가 대신 신청했으면 그 사람',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by INT UNSIGNED NULL,
  decided_at DATETIME NULL,
  KEY ix_overtime_day (work_date, status),
  KEY ix_overtime_user (user_id, work_date),
  KEY ix_overtime_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
