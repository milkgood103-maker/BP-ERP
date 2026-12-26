-- 정산 검증 택배비 (12-24 사용자)
-- "원자료 청구단가로 하고 /1.1": 원자료 금액에 부가세가 들어 있는지. NULL = 저절로 정함(택배사 파일이면 포함), 1 포함, 0 별도. 전에 확정한 정산은 NULL 이고 금액을 바꾸지 않음
ALTER TABLE partner_settlements ADD COLUMN vat_in TINYINT NULL COMMENT '원자료 금액에 부가세 포함: NULL 저절로 / 1 / 0' AFTER sheet_supply;
-- "신도리코는 운임타입을 기준으로 정산등급을 매칭": 택배사와 상관없이 파일의 운임타입 = 계약의 정산등급. 고객사마다 정산 검증의 품목 단가 매칭에서 켜고 끔
INSERT IGNORE INTO settlement_maps (kind, customer_name, section, src_hash, src, target)
SELECT DISTINCT 'bytype', c.customer_name, 'parcel', SHA1('type'), 'type', '1' FROM contracts c WHERE REPLACE(c.customer_name, ' ', '') LIKE '신도리코%';
