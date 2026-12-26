-- 청구데이터 택배 줄의 지불조건 (12-26 사용자: 한진택배 발지신용 = 신용 100%, 착불 = 착불 0%). 파일에 적힌 그대로 두고, 이름과 청구율은 읽을 때 Calc::PAY 로 정함
ALTER TABLE carrier_bill_rows ADD COLUMN pay_term VARCHAR(30) NULL COMMENT '파일에 적힌 지불조건' AFTER size_cm;
