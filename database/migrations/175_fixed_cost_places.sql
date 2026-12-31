-- 고정비 파레트: 입고·출고 파일의 상차지·하차지를 등록된 센터와 이어 둠 (12-31 사용자)
CREATE TABLE IF NOT EXISTS fixed_cost_places (
  partner_id INT UNSIGNED NOT NULL,
  match_key VARCHAR(191) NOT NULL COMMENT 'c:업체 거래처 코드, 코드가 없으면 n:이름 (띄어쓰기 없앰)',
  code VARCHAR(40) NULL COMMENT '파일의 상차지·하차지 코드',
  name VARCHAR(100) NOT NULL COMMENT '파일에 적힌 이름',
  center_id INT UNSIGNED NOT NULL,
  updated_by INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (partner_id, match_key),
  KEY ix_fixed_place_center (center_id),
  CONSTRAINT fk_fixed_place_center FOREIGN KEY (center_id) REFERENCES centers (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE fixed_cost_moves
  ADD COLUMN from_code VARCHAR(40) NULL COMMENT '상차지 코드' AFTER day,
  ADD COLUMN to_code VARCHAR(40) NULL COMMENT '하차지 코드' AFTER from_name;
