-- 5차 협력사 (12-31 사용자: 수송사가 1개 더 늘 예정). 지금 계약은 5차가 비어 있어 달라지는 금액 없음
ALTER TABLE contract_sections
  ADD COLUMN tier5_name VARCHAR(100) NULL AFTER tier4_id,
  ADD COLUMN tier5_id INT UNSIGNED NULL AFTER tier5_name;
