-- 고정비 식대: 정산서의 날짜별 식수를 센터 출근 인원과 맞춰 봄 (12-31 사용자)
ALTER TABLE fixed_cost_bills
  ADD COLUMN meals TEXT NULL COMMENT 'JSON {stmt: {days: {일: {lunch, dinner.., price}}, supply, vat, total}, rule: {center, extra, labor}, adj: {일: 근태에 없는 인원}}' AFTER charge;
