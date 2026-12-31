-- 올린 정산서 원본 파일 보관 (12-31 사용자 "정산서를 전체 저장"). 파일은 storage/originals 에 암호화해 두고, 저절로 지우지 않음(사용자: 고른 것만 삭제)
CREATE TABLE IF NOT EXISTS settlement_originals (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ym CHAR(7) NOT NULL COMMENT '처음 올린 정산월',
  label VARCHAR(300) NOT NULL COMMENT '처음 올린 정산. 정산을 지운 뒤에도 무슨 파일인지 알게',
  original_name VARCHAR(255) NOT NULL,
  stored_name VARCHAR(100) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL COMMENT '풀린 원본 크기',
  crc INT UNSIGNED NOT NULL COMMENT '압축 파일로 내려받을 때 씀',
  sha256 CHAR(64) NOT NULL COMMENT '같은 파일은 한 번만 보관',
  uploaded_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  downloaded_at DATETIME NULL COMMENT '마지막으로 PC에 내려받은 때',
  UNIQUE KEY uq_settlement_original (sha256),
  KEY ix_settlement_original (ym)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE partner_settlements ADD COLUMN original_id INT UNSIGNED NULL COMMENT '보관한 원본 파일', ADD KEY ix_ps_original (original_id);
ALTER TABLE carrier_bills ADD COLUMN original_id INT UNSIGNED NULL COMMENT '보관한 원본 파일', ADD KEY ix_cb_original (original_id);
-- 권한을 따로 저장해 둔 수석매니저도 내려받기·삭제를 할 수 있게 (대표는 늘 전체)
UPDATE permission_overrides SET permissions = REPLACE(permissions, '"settle.unconfirm"', '"settle.unconfirm","settle.original"') WHERE scope = 'role' AND target = 'lead' AND permissions LIKE '%"settle.unconfirm"%' AND permissions NOT LIKE '%"settle.original"%';
