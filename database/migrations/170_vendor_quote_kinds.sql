-- 협력사 견적의 단가 카테고리 (12-31 사용자): 한 품목에 구내용·수송용·운반비처럼 단가가 여럿인 견적. 단가 하나가 한 줄이고, 비면 지금처럼 단가가 하나인 품목
ALTER TABLE vendor_quote_items ADD COLUMN price_kind VARCHAR(50) NULL COMMENT '단가 카테고리: 구내용, 수송용 등. 이름은 견적마다 다름' AFTER spec;
ALTER TABLE vendor_currents ADD COLUMN price_kind VARCHAR(50) NULL COMMENT '단가 카테고리. 견적과 같아야 비교됨' AFTER spec;
