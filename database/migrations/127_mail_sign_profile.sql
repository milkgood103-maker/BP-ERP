-- 메일 서명 두 가지: 천일택배·BP프렌즈 (12-26 사용자). 이름·휴대폰·직급은 users 에 있던 것을 쓰고, 없던 것만 더함. BP프렌즈 부서는 모두 "운영본부"라 칸이 없음
ALTER TABLE users
  ADD COLUMN mail_bp VARCHAR(150) NULL COMMENT 'BP프렌즈 메일 주소',
  ADD COLUMN mail_chunil VARCHAR(150) NULL COMMENT '천일택배 메일 주소',
  ADD COLUMN chunil_title VARCHAR(60) NULL COMMENT '천일택배 직책. 예) 부장 / 팀장',
  ADD COLUMN chunil_dept VARCHAR(100) NULL COMMENT '천일택배 부서. 예) 특송사업부 / 특화사업팀';
