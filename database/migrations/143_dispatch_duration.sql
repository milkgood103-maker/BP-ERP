-- 예상 소요 시간(분) (12-30 사용자): 지연 우려 = 하차 시간 - 예상 소요 시간 - 1시간까지 차량 정보가 없는 배차. 상차 시간이 없는 즉시 상차도 계산해 둠
-- NULL 은 아직 계산 전(배차 목록을 열 때 한 번 계산해 저장), 0 은 지도에서 길을 못 찾음
ALTER TABLE dispatches
  ADD COLUMN duration_min SMALLINT UNSIGNED NULL COMMENT '예상 소요 시간(분). NULL 계산 전, 0 못 찾음' AFTER distance_km;
-- 상차 시간이 있는 배차는 적혀 있던 도착 예정에서 옮김 (협력사가 알려 준 도착 예정은 이동 시간이 아니므로 뺌)
UPDATE dispatches SET duration_min = TIMESTAMPDIFF(MINUTE, load_at, eta_at)
 WHERE duration_min IS NULL AND load_now = 0 AND carrier_submitted_at IS NULL AND eta_at > load_at AND TIMESTAMPDIFF(MINUTE, load_at, eta_at) BETWEEN 1 AND 14400;
