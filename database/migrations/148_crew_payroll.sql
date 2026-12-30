-- 임시직(3.3%) 설치팀을 급여 관리에서 지급 (12-30 사용자). users 에 직원으로 넣지 않으므로 로그인·근태·연차에는 나오지 않음
CREATE TABLE IF NOT EXISTS crew_payrolls (
  ym CHAR(7) NOT NULL COMMENT '설치팀 정산월',
  partner_id INT UNSIGNED NOT NULL,
  pay_on DATE NOT NULL,
  result TEXT NOT NULL COMMENT 'JSON. 급여 관리에서 확정한 순간의 이름·지급처·금액. 있으면 그 달 설치팀 정산은 확정을 풀지 못함',
  confirmed_at DATETIME NOT NULL,
  confirmed_by INT UNSIGNED NULL,
  PRIMARY KEY (ym, partner_id),
  KEY ix_crew_payroll_pay_on (pay_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE crew_teams ADD COLUMN payer VARCHAR(100) NULL COMMENT '급여 지급처. 급여 관리에서만 고르고 보임';
