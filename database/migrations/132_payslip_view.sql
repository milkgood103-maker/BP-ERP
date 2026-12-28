-- 급여명세서 전 직원 보기(payslip.view)를 수석매니저에게 (12-28 사용자). 직급 권한을 화면에서 바꿔 둔 경우에는 파일 기본값이 쓰이지 않으므로 저장된 목록에도 넣음
UPDATE permission_overrides SET permissions = CASE WHEN REPLACE(permissions, ' ', '') = '[]' THEN '["payslip.view"]' ELSE CONCAT('["payslip.view",', SUBSTRING(permissions, 2)) END
WHERE permissions LIKE '[%' AND permissions NOT LIKE '%"payslip.view"%'
  AND ((scope = 'role' AND target = 'lead') OR (scope = 'user' AND target IN (SELECT CONVERT(id USING utf8mb4) COLLATE utf8mb4_unicode_ci FROM users WHERE role = 'lead')));
