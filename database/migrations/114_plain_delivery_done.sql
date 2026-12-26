-- "정상 배송완료"를 "배송완료"로 (12-24 사용자). 계약의 청구율 항목, 견적 기준값, 이어 둔 청구율, 정산에 적힌 청구율 이름만 바꾸고 금액과 이미 만든 견적은 그대로 둠
UPDATE contract_items SET data = REPLACE(REPLACE(data, '정상 배송완료', '배송완료'), '정상배송완료', '배송완료') WHERE section = 'delivery' AND data LIKE '%정상%배송완료%';
UPDATE quote_presets SET data = REPLACE(REPLACE(data, '정상 배송완료', '배송완료'), '정상배송완료', '배송완료') WHERE data LIKE '%정상%배송완료%';
UPDATE settlement_maps SET target = REPLACE(REPLACE(target, '정상 배송완료', '배송완료'), '정상배송완료', '배송완료') WHERE kind = 'delivery' AND target LIKE '%정상%배송완료%';
UPDATE partner_settlement_rows SET calc = REPLACE(REPLACE(calc, '정상 배송완료', '배송완료'), '정상배송완료', '배송완료') WHERE calc LIKE '%정상%배송완료%';
