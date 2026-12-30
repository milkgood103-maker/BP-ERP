-- 설치팀 소속사를 등록된 협력사에서 고름 (12-30 사용자). company 는 149 때 직접 적은 이름으로, 협력사와 이어지면 비움. 남아 있으면 화면에서 다시 고르라고 표시
ALTER TABLE crew_teams ADD COLUMN company_id INT UNSIGNED NULL COMMENT '소속사 = partners.id (협력사)' AFTER company;
-- 적어 둔 이름이 협력사 한 곳의 약칭이나 상호명과 같으면 이음 (띄어쓰기·대소문자·(주) 무시). 두 곳 이상이면 그대로 둠
UPDATE crew_teams t JOIN (
  SELECT k, MIN(id) AS id FROM (
    SELECT id, LOWER(REPLACE(REPLACE(REPLACE(REPLACE(name, ' ', ''), '(주)', ''), '㈜', ''), '주식회사', '')) AS k FROM partners WHERE is_carrier = 1 AND status = 'active' AND COALESCE(carrier_roles, '') <> 'crew'
    UNION
    SELECT id, LOWER(REPLACE(REPLACE(REPLACE(REPLACE(short_name, ' ', ''), '(주)', ''), '㈜', ''), '주식회사', '')) FROM partners WHERE is_carrier = 1 AND status = 'active' AND COALESCE(carrier_roles, '') <> 'crew' AND short_name <> ''
  ) x WHERE k <> '' GROUP BY k HAVING COUNT(DISTINCT id) = 1
) m ON m.k = LOWER(REPLACE(REPLACE(REPLACE(REPLACE(t.company, ' ', ''), '(주)', ''), '㈜', ''), '주식회사', ''))
SET t.company_id = m.id, t.company = NULL WHERE t.company_id IS NULL AND m.id <> t.partner_id;
