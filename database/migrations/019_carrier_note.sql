-- 협력사 입력 링크의 "비고" (12-21 사용자 요청: 협력사가 차량번호·기사명·기사 연락처·비고·안내 단가 입력).
-- 직원이 적는 차량 비고(vehicle_note)와 섞이지 않게 따로 둠
ALTER TABLE dispatches
  ADD COLUMN carrier_note VARCHAR(300) NULL COMMENT '협력사가 링크로 적은 비고' AFTER vehicle_note;
