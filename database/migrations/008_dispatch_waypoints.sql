-- 배차 경유지: 센터명 또는 주소를 한 줄에 하나씩 (최대 5곳, 들르는 순서대로)
-- 하차 일시는 기존 requested_arrival_at 을 그대로 씀 (화면 이름만 "하차 일시")

ALTER TABLE dispatches
  ADD COLUMN waypoints TEXT NULL COMMENT '경유지 (줄바꿈으로 구분)' AFTER origin_dong;