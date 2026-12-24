-- 운송비를 한 줄기로 (12-24 사용자): 청구데이터의 운송비 줄을 수송 정산의 배차와 맞추고, 정산 검증의 운송비는 배차에서 불러옴
ALTER TABLE carrier_bill_rows ADD COLUMN trip_mark TINYINT NOT NULL DEFAULT 0 COMMENT '0 파일 그대로 / 1 ERP에서 배차와 이음 / 2 배차가 없는 운행으로 확인' AFTER dispatch_no;
-- 같은 배차를 같은 고객사 정산에 두 번 넣지 못하게 유일 키 (합적은 고객사마다 한 줄). 배차가 지워져도 정산은 남아야 하므로 외래키는 걸지 않음
ALTER TABLE partner_settlement_rows ADD COLUMN dispatch_id INT UNSIGNED NULL COMMENT '수송 정산에서 불러온 dispatches.id' AFTER bill_row_id,
  ADD UNIQUE KEY uq_psr_dispatch (dispatch_id, customer_name);
