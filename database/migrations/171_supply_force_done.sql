-- 비품 도착 완료에는 사진이 꼭 있어야 함. 사진 없이 끝내는 강제 완료(supply.force)는 대표·수석매니저만 (12-31 사용자)
ALTER TABLE supply_requests
  ADD COLUMN arrived_forced VARCHAR(50) NULL COMMENT '사진 없이 강제 완료한 사람. 비면 사진을 올리고 완료했거나 171 전에 완료한 줄';
-- 수석의 권한을 화면에서 바꿔 둔 경우에는 파일 기본값이 쓰이지 않으므로 저장된 목록에도 넣음 (비품 도착 확인이 켜져 있을 때만)
UPDATE permission_overrides SET permissions = CONCAT('["supply.force",', SUBSTRING(permissions, 2))
WHERE permissions LIKE '[%' AND permissions LIKE '%"supply.request"%' AND permissions NOT LIKE '%"supply.force"%'
  AND ((scope = 'role' AND target = 'lead') OR (scope = 'user' AND target IN (SELECT CONVERT(id USING utf8mb4) COLLATE utf8mb4_unicode_ci FROM users WHERE role = 'lead')));
