-- 직원 주민등록번호·주소 (12-23 사용자). 둘 다 암호문만 저장함. 키는 DB 가 아니라 app/config/private_key.php 에 있음
CREATE TABLE IF NOT EXISTS staff_private (
  user_id INT UNSIGNED NOT NULL PRIMARY KEY,
  rrn TEXT NULL COMMENT '주민등록번호·외국인등록번호 13자리 (AES-256-GCM)',
  address TEXT NULL COMMENT '주소 (AES-256-GCM)',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
