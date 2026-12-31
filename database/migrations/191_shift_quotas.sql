-- 근무조 정원(TO) (12-31 사용자): 센터의 근무조마다 적용일자부터 하루에 인정할 사람 수. 넘친 사람은 다음 근무조로 인정(Attendance/Quota.php)
-- 줄이 없거나 quota 가 0 이면 그날부터 제한 없음. 바꾼 날마다 한 줄이라 지난 날은 그때의 정원으로 계산됨
CREATE TABLE IF NOT EXISTS attendance_shift_quotas (
  site_id INT UNSIGNED NOT NULL COMMENT 'attendance_sites.id',
  shift CHAR(11) NOT NULL COMMENT '06:00~15:00. 정규직·임시직·도급사를 합쳐서 셈',
  from_on DATE NOT NULL COMMENT '적용일자',
  quota SMALLINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '0 이면 제한 없음',
  PRIMARY KEY (site_id, shift, from_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
