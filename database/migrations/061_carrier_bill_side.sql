-- 고객사 정산서(매출)와 협력사 정산서(매입) 구분 (12-22 사용자: 유진소닉은 고객사 정산서, 포워드엠은 협력사 정산서)
-- 고객사 정산서의 carrier_name 은 청구할 고객사 이름
ALTER TABLE carrier_bills ADD COLUMN side VARCHAR(4) NOT NULL DEFAULT 'buy' COMMENT 'buy 협력사 정산서(매입) / sell 고객사 정산서(매출)' AFTER kind;
