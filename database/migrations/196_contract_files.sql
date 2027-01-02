-- 계약서 첨부 (2027-01-02 사용자). 파일은 storage/contracts, name 이 있으면 파일, 비면 사진
CREATE TABLE IF NOT EXISTS contract_files (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  contract_id INT UNSIGNED NOT NULL,
  name VARCHAR(200) NULL COMMENT '원래 파일 이름. 비면 사진',
  stored_name VARCHAR(100) NOT NULL,
  mime VARCHAR(50) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  thumb TEXT NULL COMMENT '작은 JPG, base64',
  uploaded_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_contract_file (contract_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
