-- 다이나톤 구분 규칙 바로잡기 (12-24 사용자: 단순배송·문앞배송이라는 말이 없으면 일반 단가). "말이 없어도 단순배송"으로 저장되어 모든 주문이 단순배송이 되었음
UPDATE settlement_maps SET target = '-' WHERE kind = 'wordnone' AND src = 'ship' AND target = '단순배송' AND REPLACE(customer_name, ' ', '') = '다이나톤';
