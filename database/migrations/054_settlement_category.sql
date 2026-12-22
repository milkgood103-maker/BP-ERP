-- 정산 개념 바로잡기 (12-22 사용자): 협력사 파일은 원자료일 뿐이고, 고객사와 1~4차 협력사 정산을 계약대로 직접 만듦.
-- 정산 한 건 = 정산월 + 고객사 + 정산 카테고리. 빈칸은 카테고리를 정하기 전(v166까지)에 올린 것
UPDATE partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id SET r.resolve_as = NULL WHERE s.status <> 'confirmed' AND r.resolve_as = 'claim';
ALTER TABLE partner_settlements ADD COLUMN category VARCHAR(20) NULL COMMENT '정산 카테고리 install / parcel / return / transport / storage / handling / etc / labor' AFTER ym;
