-- 세트·배송·등급구분 규칙 (12-24 사용자): 다이나톤은 고객명·배송메세지·기사메모에 "단순배송"이나 "문앞배송"이 있으면 배송구분을 단순배송으로, 없으면 일반 단가로 봄
-- 규칙은 settlement_maps 에 함께 둠. kind = word (src: 구분 | 값, target: 찾을 칸과 말) / wordnone (src: 구분, target: 적힌 말이 없을 때의 값, '-' = 일반)
-- 매칭 관리와 정산 검증의 [구분 규칙]에서 고침. 이미 정한 규칙은 그대로 둠
INSERT IGNORE INTO settlement_maps (kind, customer_name, section, src_hash, src, target)
SELECT DISTINCT 'word', c.customer_name, 'install', SHA1('ship|단순배송'), 'ship | 단순배송', '{"in":["recipient","msg","memo"],"words":["단순배송","문앞배송"]}' FROM contracts c WHERE REPLACE(c.customer_name, ' ', '') = '다이나톤';
INSERT IGNORE INTO settlement_maps (kind, customer_name, section, src_hash, src, target)
SELECT DISTINCT 'wordnone', c.customer_name, 'install', SHA1('ship'), 'ship', '-' FROM contracts c WHERE REPLACE(c.customer_name, ' ', '') = '다이나톤';
INSERT IGNORE INTO settlement_maps (kind, customer_name, section, src_hash, src, target)
SELECT DISTINCT 'word', c.customer_name, 'parcel', SHA1('ship|단순배송'), 'ship | 단순배송', '{"in":["recipient","msg","memo"],"words":["단순배송","문앞배송"]}' FROM contracts c WHERE REPLACE(c.customer_name, ' ', '') = '다이나톤';
INSERT IGNORE INTO settlement_maps (kind, customer_name, section, src_hash, src, target)
SELECT DISTINCT 'wordnone', c.customer_name, 'parcel', SHA1('ship'), 'ship', '-' FROM contracts c WHERE REPLACE(c.customer_name, ' ', '') = '다이나톤';
