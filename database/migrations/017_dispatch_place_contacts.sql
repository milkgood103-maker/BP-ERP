-- 등록 센터가 아닌 일회성 상차지·하차지·경유지의 현장 담당자·연락처 (12-21 사용자 요청)

ALTER TABLE dispatches
  ADD COLUMN origin_contact_name VARCHAR(50) NULL COMMENT '상차지 현장 담당자 (등록 센터가 아닐 때)' AFTER origin_address,
  ADD COLUMN origin_contact_phone VARCHAR(30) NULL COMMENT '상차지 현장 연락처' AFTER origin_contact_name,
  ADD COLUMN destination_contact_name VARCHAR(50) NULL COMMENT '하차지 현장 담당자 (등록 센터가 아닐 때)' AFTER destination_address,
  ADD COLUMN destination_contact_phone VARCHAR(30) NULL COMMENT '하차지 현장 연락처' AFTER destination_contact_name,
  ADD COLUMN waypoint_contacts TEXT NULL COMMENT '경유지 현장 담당자·연락처 (waypoints 와 같은 순서, 줄마다 이름<TAB>연락처)' AFTER waypoint_addresses;
