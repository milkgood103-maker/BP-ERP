-- 택배비 추가비용의 단계별 단가 규칙 (12-24 사용자 "단가 규칙도 넣어줘"). 계약마다 하불이 달라 계약에 저장. 택배비 구조(section = parcel)에만 씀
-- 예) [{"base":"supply","rate":10,"round":1},{"base":0,"rate":0,"round":1}] = 계약사는 기타비용 공급가액 + 10%, 1차는 계약사와 같음
ALTER TABLE contract_sections ADD COLUMN fee_rules VARCHAR(500) NULL COMMENT '택배비 추가비용 단가 규칙. 계약사, 1차, 2차 … 차례의 JSON 목록';
