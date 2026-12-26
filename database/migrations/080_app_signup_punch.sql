-- 직원용 앱 (12-22 사용자): 휴대폰번호로 회원가입 → 승인, GPS 출퇴근 찍기, 로그인 시도 제한
ALTER TABLE users
  ADD COLUMN self_signup TINYINT(1) NOT NULL DEFAULT 0 COMMENT '앱에서 가입한 계정 (아이디 = 휴대폰번호)',
  ADD COLUMN weak_password TINYINT(1) NOT NULL DEFAULT 0 COMMENT '8자 이상·영문·숫자·특수기호가 아님. 로그인하거나 비밀번호를 정할 때 적음. 매니저 이상은 바꿀 때까지 메뉴가 안 열림',
  ADD COLUMN company VARCHAR(100) NULL COMMENT '소속 (근태현황의 소속)',
  ADD COLUMN attendance_name VARCHAR(80) NULL COMMENT '근태현황에 쓰는 이름. 비면 name. 구글 설문에 적는 이름과 같으면 기록이 합쳐짐',
  ADD COLUMN location_consent_at DATETIME NULL COMMENT '위치정보 이용 동의';
CREATE TABLE IF NOT EXISTS signups (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  phone VARCHAR(20) NOT NULL COMMENT '숫자만',
  password_hash VARCHAR(255) NULL COMMENT '승인·거절 뒤에는 비움',
  weak_password TINYINT(1) NOT NULL DEFAULT 0,
  name VARCHAR(50) NOT NULL,
  company VARCHAR(100) NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'pending' COMMENT 'pending / approved / rejected',
  repeats INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '대기 중에 같은 번호로 다시 신청한 횟수',
  consent_at DATETIME NOT NULL,
  user_id INT UNSIGNED NULL,
  decided_by INT UNSIGNED NULL,
  decided_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_signups_status (status, created_at),
  KEY ix_signups_phone (phone)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS login_guards (
  guard_key VARCHAR(80) NOT NULL COMMENT '아이디, ip:주소, signup:주소',
  device_hash CHAR(64) NOT NULL DEFAULT '' COMMENT '전에 로그인한 적 있는 기기는 따로 셈 (남이 일부러 틀려도 본인 휴대폰은 안 잠기게)',
  fails INT UNSIGNED NOT NULL DEFAULT 0,
  locked TINYINT(1) NOT NULL DEFAULT 0 COMMENT '관리자가 풀 때까지 잠김',
  locked_until DATETIME NULL,
  since DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (guard_key, device_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS login_devices (
  user_id INT UNSIGNED NOT NULL,
  device_hash CHAR(64) NOT NULL,
  last_at DATETIME NOT NULL,
  PRIMARY KEY (user_id, device_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS attendance_sites (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL COMMENT '구글 설문의 근무지 이름과 같게 (예: 백암센터)',
  address VARCHAR(255) NULL,
  lat DECIMAL(9,6) NOT NULL,
  lng DECIMAL(9,6) NOT NULL,
  source VARCHAR(8) NOT NULL DEFAULT 'address' COMMENT 'address 주소로 찾음 (건물 가운데와 다를 수 있음) / here 현장에서 찍음 / manual 좌표를 적음',
  radius_m INT UNSIGNED NOT NULL DEFAULT 50,
  active TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uq_attendance_site (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS companies (
  name VARCHAR(100) NOT NULL PRIMARY KEY,
  sort INT UNSIGNED NOT NULL DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='직원 소속 사업자. 가입 화면(누구나 봄)에 나오므로 거래처와 따로 둠';
-- 근무지 밖이거나 위치를 모를 때 누른 기록. 승인하면 누른 시각으로 attendance_scans 에 들어감 (그 전에는 근태·급여에 안 잡힘)
CREATE TABLE IF NOT EXISTS punch_requests (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  kind VARCHAR(3) NOT NULL,
  punched_at DATETIME NOT NULL COMMENT '버튼을 누른 서버 시각',
  reason VARCHAR(300) NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'draft' COMMENT 'draft 사유 적기 전 / wait / approved / rejected',
  place VARCHAR(4) NOT NULL,
  distance_m INT UNSIGNED NULL,
  accuracy_m INT UNSIGNED NULL,
  center VARCHAR(100) NULL COMMENT '가장 가까운 근무지',
  data TEXT NOT NULL COMMENT '승인하면 attendance_scans 에 넣을 줄 (JSON)',
  decided_by INT UNSIGNED NULL,
  decided_at DATETIME NULL,
  KEY ix_punch_requests_status (status, punched_at),
  KEY ix_punch_requests_user (user_id, punched_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- 앱에서 찍은 줄은 source = 'app'. 휴대폰의 위도·경도는 저장하지 않고 센터까지의 거리만 남김
ALTER TABLE attendance_scans
  ADD COLUMN user_id INT UNSIGNED NULL,
  ADD COLUMN place VARCHAR(4) NULL COMMENT 'in 센터 안 / out 센터 밖 / none 위치 모름',
  ADD COLUMN distance_m INT UNSIGNED NULL,
  ADD COLUMN accuracy_m INT UNSIGNED NULL COMMENT '휴대폰이 알려 준 위치 오차. 반경이 맞는지 볼 때 씀',
  ADD COLUMN mock TINYINT(1) NOT NULL DEFAULT 0 COMMENT '안드로이드가 가짜 위치라고 알려 줌',
  ADD COLUMN device_hash CHAR(16) NULL COMMENT '같은 휴대폰으로 여러 사람이 찍었는지 확인용',
  ADD KEY ix_attendance_user (user_id, scanned_at);
