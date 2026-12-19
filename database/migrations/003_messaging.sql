-- 카톡·문자 발송, 협력사 입력 링크

-- 협력사가 링크로 입력한 시각, 직원이 확인(고객사 공유)한 시각
-- 입력이 들어오면 직원 화면에 알림 → 직원이 카톡 공유하기로 고객사 단톡방을 골라 전달 → 확인 처리
ALTER TABLE dispatches
  ADD COLUMN carrier_submitted_at DATETIME NULL AFTER driver_phone,
  ADD COLUMN submission_checked_at DATETIME NULL AFTER carrier_submitted_at,
  ADD COLUMN submission_checked_by INT UNSIGNED NULL AFTER submission_checked_at,
  ADD KEY idx_dispatch_submitted (carrier_submitted_at, submission_checked_at);

-- 배차별 협력사 입력 링크 (로그인 없이 링크만으로 입력)
CREATE TABLE IF NOT EXISTS dispatch_links (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  dispatch_id INT UNSIGNED NOT NULL,
  carrier_id INT UNSIGNED NOT NULL,
  token VARCHAR(64) NOT NULL,
  expires_at DATETIME NOT NULL,
  submitted_at DATETIME NULL,
  submit_count INT UNSIGNED NOT NULL DEFAULT 0,
  revoked TINYINT(1) NOT NULL DEFAULT 0,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_link_token (token),
  KEY idx_link_dispatch (dispatch_id),
  CONSTRAINT fk_link_dispatch FOREIGN KEY (dispatch_id) REFERENCES dispatches(id) ON DELETE CASCADE,
  CONSTRAINT fk_link_carrier FOREIGN KEY (carrier_id) REFERENCES carriers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 발송 기록 (누가 언제 무엇을 보냈는지)
CREATE TABLE IF NOT EXISTS message_logs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  dispatch_id INT UNSIGNED NULL,
  channel VARCHAR(20) NOT NULL COMMENT 'kakao_share / sms / lms / alimtalk',
  audience VARCHAR(20) NULL COMMENT 'carrier / customer / driver',
  recipients VARCHAR(500) NULL,
  body TEXT NULL,
  success TINYINT(1) NOT NULL DEFAULT 1,
  result VARCHAR(500) NULL,
  sent_by INT UNSIGNED NULL COMMENT 'NULL = 시스템 자동 발송',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_msg_dispatch (dispatch_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
