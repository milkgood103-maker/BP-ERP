-- 등록된 센터가 아닌 곳: 센터명 칸에는 지역(예: 경기 이천시 부발읍)을, 전체 주소는 여기에 저장

ALTER TABLE dispatches
  ADD COLUMN origin_address VARCHAR(200) NULL COMMENT '상차지 주소 (등록 센터가 아닐 때)' AFTER origin,
  ADD COLUMN destination_address VARCHAR(200) NULL COMMENT '하차지 주소 (등록 센터가 아닐 때)' AFTER destination,
  ADD COLUMN waypoint_addresses TEXT NULL COMMENT '경유지 주소 (waypoints 와 같은 순서, 줄바꿈 구분)' AFTER waypoints;
