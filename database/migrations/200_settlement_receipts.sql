-- 추가 정산·기타 정산의 영수증 (2027-01-02 사용자 "영수증 첨부 여부도 선택하게 … 이미지로 첨부되는 경우도", "추가정산관리도 추후 영수증 만들 수 있어").
-- 추가 정산을 고치면 줄이 새로 생기므로 영수증은 묶음(box)에 달고, 추가 정산과 기타 정산의 줄은 묶음 번호만 가짐. 파일은 storage/receipts
CREATE TABLE IF NOT EXISTS settlement_receipt_boxes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS settlement_receipts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  box_id INT UNSIGNED NOT NULL,
  name VARCHAR(200) NULL COMMENT '원래 파일 이름. 비면 사진',
  stored_name VARCHAR(100) NOT NULL,
  mime VARCHAR(50) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  thumb TEXT NULL COMMENT '작은 JPG, base64',
  uploaded_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_receipt_box (box_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE settlement_extras ADD COLUMN receipt_box INT UNSIGNED NULL COMMENT '영수증 묶음. 한 건의 모든 단계가 같은 번호';
