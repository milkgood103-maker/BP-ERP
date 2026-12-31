-- 파레트 업체: 입고·출고 파일과 최종 정산서 맞춰 보기, 지난달 말 재고와 이번 달 전월 재고 비교 (12-31 사용자)
ALTER TABLE fixed_cost_bills
  ADD COLUMN pallet MEDIUMTEXT NULL COMMENT 'JSON: 정산서 날짜별 표, 출고 날짜·유형별 수량, 입고 날짜·유형 (fixed-pallet.js). 이름·연락처·주소는 넣지 않음' AFTER memo,
  ADD COLUMN stock_open INT NULL COMMENT '정산서의 전월 재고' AFTER pallet,
  ADD COLUMN stock_close INT NULL COMMENT '정산서의 월말 재고. 다음 달 전월 재고와 비교하고 운영 수량으로도 씀' AFTER stock_open;
