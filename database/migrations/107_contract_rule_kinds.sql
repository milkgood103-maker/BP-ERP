-- 양중비외 실비의 단가 규칙을 구분별로 (12-24 사용자): col 에 ladder 사다리차, stair 계단배송비(양중비), toll 통행료가 더해지고
-- 내림서비스 = removal, 층당 배송비 = per_floor, 그 밖의 실비 = price. 지금까지 청구단가(price)에 정한 규칙은 새 구분에도 똑같이 넣어 계산이 달라지지 않게 함
INSERT IGNORE INTO contract_rules (section, col, sort, target, base, base_col, rate, round)
  SELECT r.section, k.col, r.sort, r.target, r.base, r.base_col, r.rate, r.round
  FROM contract_rules r JOIN (SELECT 'ladder' AS col UNION ALL SELECT 'stair' UNION ALL SELECT 'toll') k
  WHERE r.section = 'extra' AND r.col = 'price';
