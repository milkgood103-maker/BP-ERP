-- 권한 관리 (12-22 사용자: 대표가 화면에서 직급별·직원별 권한 부여)
-- 줄이 없으면 app/config/permissions.php 기본값. scope role = 직급 기본, user = 직원 한 사람(직급 기본보다 먼저)
CREATE TABLE IF NOT EXISTS permission_overrides (
  scope VARCHAR(10) NOT NULL COMMENT 'role / user',
  target VARCHAR(30) NOT NULL COMMENT '역할 키 또는 users.id',
  permissions TEXT NOT NULL COMMENT '권한 키 JSON 배열',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (scope, target)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
