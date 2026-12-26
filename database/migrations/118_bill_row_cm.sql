-- 청구데이터 택배 줄의 세변합 (12-24 사용자: "세변합과 변환된 운임타입을 같이 노출"). 파일에 운임타입과 세변합이 따로 있을 때의 세변합. 크기 숫자가 타입 칸에 있으면 size 그대로
ALTER TABLE carrier_bill_rows ADD COLUMN size_cm DECIMAL(7,1) NULL COMMENT '파일에 적힌 세변합(cm)' AFTER size;
