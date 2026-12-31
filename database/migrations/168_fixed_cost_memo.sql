-- 고정비 줄의 "단위"를 자유롭게 적는 "메모"로 (12-31 사용자). 이미 적은 단위는 메모에 그대로 남음. 칸 이름(unit)은 그대로 씀
ALTER TABLE fixed_cost_lines MODIFY unit VARCHAR(100) NULL COMMENT '메모 (v397 전에는 단위)';
-- 견적과 맞춘 기억에서 단위를 뺌: 구분|품목|단위 → 구분|품목. 단위만 다른 것이 둘이면 하나만 남김
UPDATE IGNORE fixed_cost_quotes SET line_key = SUBSTRING_INDEX(line_key, '|', 2) WHERE line_key LIKE '%|%|%';
DELETE FROM fixed_cost_quotes WHERE line_key LIKE '%|%|%';
