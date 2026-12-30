-- 완료 조건 (12-30 사용자): 고객사에 차량번호를 확인해 주지 않아도 되는 배차는 "차량등록시 자동완료"를 골라 두면
-- 차량번호·기사명·기사 연락처가 모두 등록될 때(직원 입력이든 협력사 링크든) 바로 완료. 0 은 빈칸(지금 흐름 그대로)
ALTER TABLE dispatches
  ADD COLUMN auto_done TINYINT(1) NOT NULL DEFAULT 0 COMMENT '1 = 차량·기사 정보가 등록되면 자동 완료' AFTER carrier_id;
