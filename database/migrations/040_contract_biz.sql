-- 계약의 사업 구분 (12-22 사용자: 제목 대신 설치운영·택배운영·보관운영·수송운영·도급운영). 여러 개면 쉼표로 이음
-- 이미 등록한 계약은 계약 항목으로 채움. 제목은 지우지 않음
ALTER TABLE contracts
  ADD COLUMN biz VARCHAR(100) NOT NULL DEFAULT '' COMMENT '사업 구분' AFTER title;
UPDATE contracts SET biz = CONCAT_WS(',',
  IF(FIND_IN_SET('install', section_order) OR FIND_IN_SET('delivery', section_order) OR FIND_IN_SET('extra', section_order) OR FIND_IN_SET('as', section_order), '설치운영', NULL),
  IF(FIND_IN_SET('parcel', section_order), '택배운영', NULL),
  IF(FIND_IN_SET('handling', section_order) OR FIND_IN_SET('storage', section_order), '보관운영', NULL),
  IF(FIND_IN_SET('transport', section_order), '수송운영', NULL));
