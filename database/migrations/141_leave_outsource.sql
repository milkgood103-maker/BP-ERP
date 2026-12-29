-- 직원 등록이 없는 도급사 직원의 연차 날수도 고칠 수 있게 (12-29 사용자: 연차 대상은 정규직과 도급사). 이런 줄은 user_id 없이 근태 이름(worker_key)으로 찾음
ALTER TABLE leave_adjusts
  MODIFY user_id INT UNSIGNED NULL,
  ADD COLUMN worker_key VARCHAR(80) NULL AFTER user_id;
