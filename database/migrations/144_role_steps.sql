-- 권한 단계 (12-30 사용자): 대표·수석매니저·책임매니저·매니저·도급사(outsource)·임시직(worker) + 협력사·고객사
-- 전의 임시직(temp)과 임시권한(worker)을 임시직 하나로. 로그인하던 temp 계정이 있으면 쓰던 권한을 그 사람의 개별 권한으로 남긴 뒤 옮김
-- temp 로 저장해 둔 직급 권한은 임시직 모두에게 넓히지 않게 옮기지 않음 (줄은 그대로 둠)
INSERT IGNORE INTO permission_overrides (scope, target, permissions, updated_at)
  SELECT 'user', u.id, COALESCE(o.permissions, '["transport.dispatch.view","transport.attachment.upload","supply.request","inout.view","master.view"]'), NOW()
  FROM users u LEFT JOIN permission_overrides o ON o.scope = 'role' AND o.target = 'temp'
  WHERE u.role = 'temp' AND u.no_login = 0;
UPDATE users SET role = 'worker' WHERE role = 'temp';
