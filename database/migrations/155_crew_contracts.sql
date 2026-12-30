-- 설치팀 전자계약 (12-30 사용자). 양식과 당사(갑) 정보는 고칠 때마다 새 줄, 마지막 줄을 씀
CREATE TABLE IF NOT EXISTS crew_contract_forms (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  party TEXT NOT NULL COMMENT '갑 상호·대표·사업자번호·주소 JSON',
  seal MEDIUMTEXT NULL COMMENT '도장 그림 PNG base64',
  body MEDIUMTEXT NULL COMMENT '비면 처음 양식(contract-form.txt)',
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
-- doc = 보낼 때의 계약서 전체(양식·양쪽 정보·도장), sign = 서명과 서명 기록. 둘 다 적힌 글자 그대로 지문(sha256)을 냄
CREATE TABLE IF NOT EXISTS crew_contracts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  partner_id INT UNSIGNED NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'open' COMMENT 'open 서명 전 / signed 완료 / void 무효',
  contract_on DATE NOT NULL,
  birth_on DATE NULL COMMENT '서명 전 본인 확인용',
  doc MEDIUMTEXT NULL COMMENT '비면 다른 곳에서 받은 계약(표시만)',
  doc_hash CHAR(64) NULL,
  note VARCHAR(200) NULL COMMENT '다른 곳에서 받은 계약의 메모',
  token CHAR(48) NULL,
  expires_at DATETIME NULL,
  sent_at DATETIME NULL COMMENT '링크를 처음 보내거나 복사한 때',
  opened_at DATETIME NULL COMMENT '본인 확인을 마치고 처음 연 때',
  fails TINYINT UNSIGNED NOT NULL DEFAULT 0,
  pass_hash CHAR(64) NULL COMMENT '본인 확인 뒤 잠깐 쓰는 열쇠의 지문',
  pass_until DATETIME NULL,
  sign MEDIUMTEXT NULL,
  sign_hash CHAR(64) NULL,
  signed_at DATETIME NULL,
  void_reason VARCHAR(200) NULL,
  voided_at DATETIME NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY ux_crew_contract_token (token),
  KEY ix_crew_contract_partner (partner_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
