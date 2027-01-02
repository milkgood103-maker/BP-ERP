-- 일별 파레트 보관료 (2027-01-02 사용자 "월말재고로 정산하는 방식과 일별 파레트로 청구하는 형식 2개가 있어"):
-- 1파레트를 몇 파레트로 청구할지(예: 2단으로 쌓지 못해 두 배). 비우면 1. 월말재고 방식의 평수(area)와 섞이지 않게 칸을 따로 둠
ALTER TABLE settlement_storage_items ADD COLUMN factor DECIMAL(8,3) NULL COMMENT '일별 파레트: 1파레트의 청구 배수 (비우면 1)' AFTER area;
