-- 다른 지역 단가를 기준으로 삼는 규칙 (12-22 사용자: 지방권 설치팀 = 수도권 설치팀). 빈 값 = 같은 지역
ALTER TABLE contract_rules
  ADD COLUMN base_col VARCHAR(20) NOT NULL DEFAULT '' COMMENT '기준 단가 칸, 빈 값 = col 과 같은 칸' AFTER base;
