-- 급여 지급처 목록 (12-23 사용자): 급여가 나가는 회사는 급여 관리에서만 보고, 다른 화면에는 [소속 목록]의 이름만 보임
-- 지금까지 소속 목록에 적은 회사 이름을 지급처 후보로 복사함. 소속 목록에서 지우면 그 이름은 급여 관리 밖에서 가려짐
CREATE TABLE IF NOT EXISTS payroll_payers (
  name VARCHAR(100) NOT NULL PRIMARY KEY,
  sort INT NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT IGNORE INTO payroll_payers (name, sort) SELECT name, sort FROM companies;
