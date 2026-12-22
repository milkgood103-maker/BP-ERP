-- 보관료 센터별 설정 (12-22 사용자 "보관료는 센터 설정이 필요함"): 적재 기준을 센터마다 따로 둠.
-- 빈칸 = 센터를 정하기 전에 적은 공통 기준이고, 센터 기준이 없을 때 씀. item_hash 는 센터가 있으면 센터까지 넣어 만들어 유일 키는 그대로
ALTER TABLE settlement_storage_items ADD COLUMN center_name VARCHAR(250) NULL COMMENT '센터 이름 (같은 이름은 "센터명 (운영사)")' AFTER customer_name;
