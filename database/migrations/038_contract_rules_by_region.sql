-- 단가 규칙을 지역별로 (12-22 사용자): col = 단가 칸(설치비는 metro 수도권, local 지방권, jeju 제주권). 지금 규칙은 세 지역에 똑같이 나눠 넣음
ALTER TABLE contract_rules
  ADD COLUMN col VARCHAR(20) NOT NULL DEFAULT 'metro' COMMENT '단가 칸' AFTER section,
  DROP INDEX uq_contract_rule,
  ADD UNIQUE KEY uq_contract_rule (section, col, target, base);
INSERT IGNORE INTO contract_rules (section, col, sort, target, base, rate, round)
  SELECT r.section, 'local', r.sort, r.target, r.base, r.rate, r.round FROM contract_rules r WHERE r.section = 'install' AND r.col = 'metro';
INSERT IGNORE INTO contract_rules (section, col, sort, target, base, rate, round)
  SELECT r.section, 'jeju', r.sort, r.target, r.base, r.rate, r.round FROM contract_rules r WHERE r.section = 'install' AND r.col = 'metro';
