-- 지게차는 협력사(KPP) 명세서처럼 한 대에 한 줄: S/N 과 임대 기간 (12-31 사용자). 다른 고정비도 [머리글 맞추기]에서 켜서 쓸 수 있음
ALTER TABLE fixed_cost_lines
  ADD COLUMN serial VARCHAR(60) NULL COMMENT 'S/N (장비 번호)' AFTER item,
  ADD COLUMN start_on DATE NULL COMMENT '임대 시작일' AFTER serial,
  ADD COLUMN end_on DATE NULL COMMENT '임대 종료일' AFTER start_on;
