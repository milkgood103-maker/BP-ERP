-- 인사관리 > 급여 (12-22 사용자). 직원은 users 하나로 쓰고, 여기에는 급여에만 필요한 값만 둠. 주민등록번호·계좌번호는 넣지 않음
CREATE TABLE IF NOT EXISTS payroll_profiles (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  effective_on DATE NOT NULL COMMENT '이 날이 들어 있는 정산기간부터 적용. 급여가 바뀌면 새 줄을 쌓음',
  data TEXT NOT NULL COMMENT 'JSON. Modules/Payroll/Profile.php',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_payroll_profile (user_id, effective_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS payroll_slips (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  period_from DATE NOT NULL,
  period_to DATE NOT NULL,
  pay_on DATE NOT NULL,
  hold TINYINT(1) NOT NULL DEFAULT 0 COMMENT '지급 보류',
  edits TEXT NULL COMMENT 'JSON. 사람이 고친 값(시간, 유급휴가, 더하고 뺄 금액, 공제액)',
  result MEDIUMTEXT NULL COMMENT 'JSON. 확정한 순간의 급여·근태·요율 전부. NULL 이면 확정 전이라 볼 때마다 다시 계산',
  confirmed_at DATETIME NULL,
  confirmed_by INT UNSIGNED NULL,
  sent_at DATETIME NULL COMMENT '직원이 볼 수 있게 보낸 시각',
  seen_at DATETIME NULL COMMENT '직원이 처음 연 시각',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_payroll_slip (user_id, period_from, period_to),
  KEY ix_payroll_pay_on (pay_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 확정을 풀기 전의 명세서 (이미 보낸 것이 바뀐 이력)
CREATE TABLE IF NOT EXISTS payroll_slip_history (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  slip_id INT UNSIGNED NOT NULL,
  result MEDIUMTEXT NOT NULL,
  confirmed_at DATETIME NULL,
  sent_at DATETIME NULL,
  released_by INT UNSIGNED NULL,
  released_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_payroll_history_slip (slip_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS payroll_settings (
  name VARCHAR(40) PRIMARY KEY,
  value TEXT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS payroll_rates (
  effective_on DATE PRIMARY KEY COMMENT '이 지급일부터 적용 (최저임금은 정산기간 끝 날 기준)',
  data TEXT NOT NULL,
  note VARCHAR(255) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS payroll_holidays (
  day DATE PRIMARY KEY,
  name VARCHAR(60) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT IGNORE INTO payroll_rates (effective_on, data, note) VALUES
('2026-07-01', '{"min_wage":10320,"pension":0.0475,"pension_min":410000,"pension_max":6590000,"health":0.03595,"care":0.1314,"employ":0.009,"employ_co":0.0115,"accident_co":0.0147}', '국민연금 상한·하한은 2027년 6월까지. 산재 요율은 고지서로 확인'),
('2027-01-01', '{"min_wage":10700,"pension":0.05,"pension_min":410000,"pension_max":6590000,"health":0.03595,"care":0.139,"employ":0.009,"employ_co":0.0115,"accident_co":0.0147}', '고용보험은 1.0% 인상안이 있으나 12월 22일 현재 확정을 확인하지 못해 0.9%. 산재 요율은 고지서로 확인');
INSERT IGNORE INTO payroll_holidays (day, name) VALUES
('2026-12-25', '성탄절'), ('2027-01-01', '신정');
