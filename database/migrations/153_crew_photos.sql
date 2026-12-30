-- 설치팀 계약 종료일 (12-30 사용자). 있으면 근무 연수를 그날까지 셈
ALTER TABLE crew_teams ADD COLUMN contract_end DATE NULL COMMENT '계약 종료일(마지막 날)' AFTER contract_on;
-- 설치팀 사진 (12-30 사용자: 팀마다 10장). 파일은 storage/crew, 작은 그림은 창을 열 때 한 번에 보이게 표에 함께 둠
CREATE TABLE IF NOT EXISTS crew_photos (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  partner_id INT UNSIGNED NOT NULL,
  stored_name VARCHAR(100) NOT NULL,
  mime VARCHAR(50) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  thumb TEXT NULL COMMENT '작은 JPG, base64',
  uploaded_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_crew_photo (partner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
