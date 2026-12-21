-- 022: 배차 상태 '운행중'(in_transit) 없앰 (12-21 사용자 요청). 남은 운행중 배차는 상차 대기로
UPDATE dispatches SET status = 'assigned' WHERE status = 'in_transit';
-- 상차 대기로 바뀐 시각 (30분이 지나도 완료가 안 된 배차를 목록 맨 위에)
ALTER TABLE dispatches ADD COLUMN assigned_at DATETIME NULL AFTER status;
