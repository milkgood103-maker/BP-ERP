-- 출퇴근을 찍은 위치를 승인 화면의 지도에 표시 (12-31 사용자). 따로 동의한 직원 것만, 90일 지나면 지움 (PunchPoints.php)
CREATE TABLE IF NOT EXISTS punch_points (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  kind VARCHAR(3) NOT NULL,
  punched_at DATETIME NOT NULL COMMENT 'attendance_scans.scanned_at 또는 punch_requests.punched_at 과 같음',
  lat DECIMAL(9,6) NOT NULL,
  lng DECIMAL(9,6) NOT NULL,
  accuracy_m INT UNSIGNED NULL,
  UNIQUE KEY uq_punch_points (user_id, punched_at, kind),
  KEY ix_punch_points_at (punched_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE users
  ADD COLUMN point_consent TINYINT(1) NULL COMMENT '찍은 위치(좌표) 저장 동의. NULL 아직 안 물음 / 1 동의 / 0 저장 안 함',
  ADD COLUMN point_consent_at DATETIME NULL;
ALTER TABLE punch_requests
  ADD COLUMN why VARCHAR(8) NULL COMMENT '휴대폰이 위치를 못 준 까닭: denied 권한 꺼짐 / off 못 찾음 / slow 시간 초과 / none 지원 안 함';
