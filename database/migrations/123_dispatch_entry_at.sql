-- 입차 예정 시간: 차량이 상차지에 들어가는 예정 시각 (12-26 사용자: 협력사 입력 링크의 필수 항목, 배차 상세·고객사 [배차 안내]에도 표시)
ALTER TABLE dispatches
  ADD COLUMN entry_at DATETIME NULL COMMENT '입차 예정 시간 (상차지 도착 예정)' AFTER carrier_note;
