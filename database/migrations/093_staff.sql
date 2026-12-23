-- 직원 등록 (12-23 사용자): 가입 전에 직원을 먼저 등록하고, 나중에 가입 신청을 승인할 때 연결. 급여·근태는 처음부터 이 줄에 붙음
ALTER TABLE users
  ADD COLUMN no_login TINYINT(1) NOT NULL DEFAULT 0 COMMENT '등록만 하고 아직 로그인 계정이 없음 (login_id 는 임시 값)',
  ADD COLUMN emp_no VARCHAR(40) NULL COMMENT '사원번호. 급여 설정이 있으면 그쪽 값을 씀',
  ADD COLUMN hired_on DATE NULL COMMENT '입사일. 급여 설정이 있으면 그쪽 값을 씀';
