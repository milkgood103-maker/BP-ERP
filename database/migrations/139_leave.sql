-- 연차·휴가 신청 (12-29). 승인된 유급휴가는 급여 계산에 저절로 들어감
CREATE TABLE IF NOT EXISTS leave_requests (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  kind VARCHAR(10) NOT NULL COMMENT 'annual 연차 / half 반차 / paid 유급휴가(경조사 등) / unpaid 무급휴가',
  from_on DATE NOT NULL,
  to_on DATE NOT NULL,
  dates VARCHAR(600) NOT NULL COMMENT '쉬는 평일 목록 JSON (신청한 때의 휴무일 기준)',
  days DECIMAL(4,1) NOT NULL COMMENT '연차에서 빼는 날수 또는 쉬는 날수',
  reason VARCHAR(300) NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'wait' COMMENT 'wait 승인 대기 / approved 승인 / rejected 반려 / canceled 신청 취소',
  answer VARCHAR(300) NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  decided_by INT UNSIGNED NULL,
  decided_at DATETIME NULL,
  KEY ix_leave_user (user_id, from_on),
  KEY ix_leave_status (status, from_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- ERP 를 쓰기 전에 쓴 연차, 따로 준 날 등
CREATE TABLE IF NOT EXISTS leave_adjusts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  on_date DATE NOT NULL COMMENT '이 날이 든 연차 기간에 반영',
  days DECIMAL(4,1) NOT NULL COMMENT '더 주면 +, 이미 썼으면 -',
  memo VARCHAR(200) NOT NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_leave_adjust (user_id, on_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
