-- 파레트 비용 분류: 구내용 → 보관료, 수송용 → 출고비, 운반비 → 입고/반품비 (12-31 사용자). 확정한 달도 이름만 바뀌고 금액·확정·정산서 원자료(pallet)는 그대로
ALTER TABLE fixed_cost_lines
  ADD COLUMN fee VARCHAR(10) NULL COMMENT '파레트 분류: yard 보관료(정산서 구내용) / trans 출고비(수송용) / freight 입고/반품비(운반비) / center 센터 이용료 / etc 소급·기타' AFTER category;
UPDATE fixed_cost_lines
  SET fee = CASE REPLACE(item, ' ', '') WHEN '구내용' THEN 'yard' WHEN '수송용' THEN 'trans' WHEN '운반비' THEN 'freight' WHEN '센터이용료' THEN 'center' ELSE 'etc' END,
      item = CASE REPLACE(item, ' ', '') WHEN '구내용' THEN '보관료' WHEN '수송용' THEN '출고비' WHEN '운반비' THEN '입고/반품비' ELSE item END
  WHERE (category LIKE '%파레트%' OR category LIKE '%파렛트%') AND REPLACE(item, ' ', '') IN ('구내용', '수송용', '운반비', '센터이용료', '소급·기타금액');
