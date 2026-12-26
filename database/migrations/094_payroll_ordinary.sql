-- 월급 직원의 시급 계산에 식대·차량유지비를 넣음 (12-23 사용자). 저장해 둔 "기본급만"도 한 번 바꿈. 그 뒤 [급여 기준]에서 고친 값은 그대로 둠
-- 확정한 급여(payroll_slips.result)와 직원에게 직접 적은 시급은 건드리지 않음
UPDATE payroll_settings SET value = REPLACE(value, '"ordinary_all":0', '"ordinary_all":1') WHERE name = 'policy';
