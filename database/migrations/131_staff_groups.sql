-- 급여 관리에서 고른 직원 구분 (12-28 사용자): 우리 직원 / 도급사 / 외국인 임시직. 한 사람은 하루에 한 구분이라 급여·도급비·임시직에 겹쳐 계산되지 않음
-- 급여 설정이 있고 여기에 없으면 우리 직원, 둘 다 없으면 미정
CREATE TABLE IF NOT EXISTS staff_groups (
  user_id INT UNSIGNED NOT NULL,
  from_on DATE NOT NULL COMMENT '이 날부터. 처음부터면 2000-01-01',
  kind VARCHAR(10) NOT NULL COMMENT 'own 우리 직원, outsource 도급사, labor 외국인 임시직',
  firm_id INT UNSIGNED NULL COMMENT 'outsource_firms.id (도급사일 때)',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, from_on)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
