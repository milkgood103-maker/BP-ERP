-- 직원 등록이 없는 도급사 직원의 날마다 기록도 고칠 수 있게 (12-28 사용자). 이런 줄은 user_id 없이 근태 이름(worker_key)으로 찾음
ALTER TABLE attendance_fixes
  MODIFY user_id INT UNSIGNED NULL,
  ADD COLUMN worker VARCHAR(80) NULL COMMENT '직원 등록이 없는 사람의 근태 이름' AFTER user_id,
  ADD COLUMN worker_key VARCHAR(80) NULL AFTER worker,
  ADD UNIQUE KEY ux_attendance_fixes_worker (worker_key, work_date);
