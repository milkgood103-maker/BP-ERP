-- 배차 수송협력사(실제 운송, 1차 협력사의 재위탁)와 그 운임: 기록·손익 확인용 (정산 매입은 1차 협력사 단가 그대로)
ALTER TABLE dispatches ADD COLUMN haul_carrier_id INT UNSIGNED NULL AFTER carrier_id;
ALTER TABLE dispatches ADD COLUMN haul_amount INT NULL AFTER target_amount;
