-- 직원별 메일 서명 (12-22 사용자). 줄이 없으면 이름·직급·연락처로 만든 처음 값을 씀, 빈 글로 저장하면 서명을 넣지 않음
CREATE TABLE IF NOT EXISTS mail_signatures (
  user_id INT UNSIGNED PRIMARY KEY,
  body TEXT NOT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
