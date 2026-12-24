-- 계약 자동연장 (12-24 사용자): 종료일이 지나면 정한 연수만큼 이어지고 "1차 자동연장"으로 표시, 연장이 끝나면 다시 안내
-- end_date 는 연장까지 더한 마지막 날이라 정산·새 계약 대체는 지금처럼 end_date 만 보면 됨
ALTER TABLE contracts
  ADD COLUMN first_end DATE NULL COMMENT '연장 전 원래 종료일. 연장이 없으면 NULL' AFTER end_date,
  ADD COLUMN renewals VARCHAR(100) NOT NULL DEFAULT '' COMMENT '차례대로 연장한 년수. 예) 1,2 = 1차 1년, 2차 2년' AFTER first_end;
