-- 식대 맞춰 보기: 직원 구분을 자동으로 알 수 없거나 다를 때 사람이 고른 값 (12-31 사용자)
CREATE TABLE IF NOT EXISTS meal_kinds (
  worker_key VARCHAR(80) NOT NULL PRIMARY KEY COMMENT '근태 이름 키',
  kind VARCHAR(10) NOT NULL COMMENT 'regular 정규직, outsource 도급사, temp 내국인 임시직, foreign 외국인 임시직, night 야간 임시직',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
