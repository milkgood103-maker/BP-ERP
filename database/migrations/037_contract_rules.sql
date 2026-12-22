-- 계약 하불 단가 계산 규칙 (12-22 사용자): 기준 업체 단가 × 비율 → 끝수 처리. 화면 [단가 규칙]에서 고침
CREATE TABLE IF NOT EXISTS contract_rules (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  section VARCHAR(20) NOT NULL DEFAULT 'install',
  sort SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  target VARCHAR(100) NOT NULL COMMENT '단가를 받는 협력사 (약칭)',
  base VARCHAR(100) NOT NULL COMMENT '기준 업체: 계약 구조에서 그보다 위 단계',
  rate DECIMAL(7,3) NOT NULL COMMENT '비율 %',
  round SMALLINT NOT NULL DEFAULT 1 COMMENT '양수 = 그 단위로 올림, 음수 = 내림, 1 = 원 단위 반올림',
  UNIQUE KEY uq_contract_rule (section, target, base)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO contract_rules (section, sort, target, base, rate, round) VALUES
  ('install', 0, 'DCT로지스', '천일택배', 97, 500),
  ('install', 1, '설치팀', 'DCT로지스', 60, 1),
  ('install', 2, 'TW로지스', 'DCT로지스', 65, -500),
  ('install', 3, '유진소닉', 'TW로지스', 100, 1);
