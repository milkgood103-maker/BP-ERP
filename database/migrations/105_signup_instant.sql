-- 가입하면 승인 없이 바로 사용 (12-23 사용자). 관리자가 누구인지 확인할 때까지 link_pending = 1
-- 확인 전에는 근태 이름에 번호 끝자리를 붙여 다른 직원 기록과 섞이지 않게 하고, 급여에도 나오지 않음
ALTER TABLE users
  ADD COLUMN link_pending TINYINT(1) NOT NULL DEFAULT 0 COMMENT '앱에서 가입했고 아직 어느 직원인지 관리자가 확인하지 않음';
-- 승인을 기다리던 사람도 바로 쓸 수 있게 함. 거절한 번호는 그대로 막아 둠
INSERT IGNORE INTO users (login_id, password_hash, name, role, phone, active, self_signup, weak_password, company, attendance_name, location_consent_at, link_pending)
  SELECT s.phone, s.password_hash, s.name, 'worker', s.phone, 1, 1, s.weak_password, s.company,
    CONCAT(s.name, '(', IF(EXISTS (SELECT 1 FROM signups o WHERE o.id <> s.id AND o.status = 'pending' AND o.name = s.name AND RIGHT(o.phone, 4) = RIGHT(s.phone, 4)), RIGHT(s.phone, 8), RIGHT(s.phone, 4)), ')'),
    s.consent_at, 1
  FROM signups s WHERE s.status = 'pending' AND s.password_hash IS NOT NULL;
-- 이미 계정이 있던 번호의 신청은 옮기지 않고 지움 (있던 계정을 그대로 씀)
DELETE FROM signups WHERE status = 'pending';
