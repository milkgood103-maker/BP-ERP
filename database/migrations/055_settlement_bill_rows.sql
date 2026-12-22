-- 올려 둔 택배·수송 정산서(carrier_bill_rows)를 원자료로 가져와 고객사와 1~4차 정산을 만듦.
-- 같은 줄을 두 번 가져오지 못하게 유일 키. 정산서를 지워도 정산은 남아야 하므로 외래키는 걸지 않음
ALTER TABLE partner_settlement_rows ADD COLUMN bill_row_id INT UNSIGNED NULL COMMENT '가져온 carrier_bill_rows.id. 엑셀로 올린 줄은 빈칸' AFTER order_no,
  ADD UNIQUE KEY uq_psr_bill_row (bill_row_id);
