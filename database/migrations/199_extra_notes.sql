-- 단가 없이 추가 정산을 등록만 하는 권한(extra.write, 2027-01-02 사용자). 단가가 없어 금액이 0인 동안 빼는 금액(공제)인지 남겨 둠
ALTER TABLE settlement_extras
  ADD COLUMN minus TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = 빼는 금액. 단가 없이 등록한 줄만 씀 (단가를 적으면 amount 의 부호)';
-- 매니저의 권한을 화면에서 바꿔 둔 경우에는 파일 기본값이 쓰이지 않으므로 저장된 목록에도 넣음 (모두 꺼 둔 직원은 그대로)
UPDATE permission_overrides SET permissions = CONCAT('["extra.write",', SUBSTRING(permissions, 2))
WHERE permissions LIKE '["%' AND permissions NOT LIKE '%"extra.write"%'
  AND ((scope = 'role' AND target = 'manager') OR (scope = 'user' AND target IN (SELECT CONVERT(id USING utf8mb4) COLLATE utf8mb4_unicode_ci FROM users WHERE role = 'manager')));
