-- 배차: 당사 귀책 내용(필수 기재), 차량·협력사 비고

ALTER TABLE dispatches
  ADD COLUMN fault_note VARCHAR(500) NULL COMMENT '당사 귀책 내용' AFTER fault_reason,
  ADD COLUMN vehicle_note VARCHAR(300) NULL COMMENT '차량·협력사 비고 (내부용)' AFTER driver_phone;
