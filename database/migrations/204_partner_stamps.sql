-- 거래처 도장 그림 (2027-01-02 사용자 "재고확인증에 있는 도장이미지가 재고확인증에 들어가야 하는데"). 계좌와 같은 키로 암호문만 저장. 재고확인증의 확인자가 그 거래처일 때만 씀
CREATE TABLE IF NOT EXISTS partner_stamps (
  partner_id INT UNSIGNED NOT NULL PRIMARY KEY,
  image MEDIUMTEXT NOT NULL COMMENT 'PNG (AES-256-GCM)',
  width SMALLINT UNSIGNED NOT NULL,
  height SMALLINT UNSIGNED NOT NULL,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
