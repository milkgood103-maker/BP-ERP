-- 설치팀 계약서를 비즈엠 알림톡으로 보내기 (12-30 사용자)
-- 비즈엠 아이디·발신프로필 키·템플릿 코드와 승인된 문구. 한 줄(id = 1), 통째로 암호문
CREATE TABLE IF NOT EXISTS crew_talk_settings (
  id TINYINT UNSIGNED PRIMARY KEY,
  data TEXT NOT NULL COMMENT '암호문 (AES-256-GCM)',
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS crew_contract_talks (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  contract_id INT UNSIGNED NOT NULL,
  kind VARCHAR(4) NOT NULL COMMENT 'ask 서명 요청 / done 서명 완료',
  state VARCHAR(5) NOT NULL DEFAULT 'wait' COMMENT 'wait 보내는 중(끊겼으면 확인 못 함) / ok / fail',
  code VARCHAR(20) NULL COMMENT '비즈엠 결과 코드',
  msgid VARCHAR(40) NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_crew_talk (contract_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE crew_contracts ADD COLUMN phone VARCHAR(200) NULL COMMENT '알림톡 받을 번호 암호문. 서명 완료 카톡을 보냈거나 무효면 지움' AFTER phone_tail;
