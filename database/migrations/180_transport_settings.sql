-- 180: 수송 단가 규칙 (12-31 사용자). 수송협력사 단가로 목표단가·계약단가·1차 협력사 단가를 계산하는 식. 줄이 없으면 기본값(RateRules::DEFAULTS)
CREATE TABLE IF NOT EXISTS transport_settings (
  name VARCHAR(40) NOT NULL PRIMARY KEY,
  value TEXT NULL,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
