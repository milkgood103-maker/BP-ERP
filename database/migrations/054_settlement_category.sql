-- 정산 개념 바로잡기 (12-22 사용자): 협력사 파일은 원자료일 뿐이고, 고객사와 1~4차 협력사 정산을 계약대로 직접 만듦.
-- 정산 한 건 = 정산월 + 고객사 + 정산 카테고리. 빈칸은 카테고리를 정하기 전(v166까지)에 올린 것
-- 되돌리기용 백업 (배포 제안): 아래 UPDATE 가 지우는 [청구대로] 표시를 줄 번호와 함께 남김. 되돌리려면 (서버 표 이름은 erp_ 접두어가 붙음)
--   UPDATE partner_settlement_rows r JOIN settlement_backup_054 b ON b.row_id = r.id SET r.resolve_as = b.resolve_as;
CREATE TABLE IF NOT EXISTS settlement_backup_054 (
  row_id INT UNSIGNED PRIMARY KEY,
  settlement_id INT UNSIGNED NOT NULL,
  resolve_as VARCHAR(10) NULL,
  saved_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT IGNORE INTO settlement_backup_054 (row_id, settlement_id, resolve_as) SELECT r.id, r.settlement_id, r.resolve_as FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE s.status <> 'confirmed' AND r.resolve_as = 'claim';
UPDATE partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id SET r.resolve_as = NULL WHERE s.status <> 'confirmed' AND r.resolve_as = 'claim';
ALTER TABLE partner_settlements ADD COLUMN category VARCHAR(20) NULL COMMENT '정산 카테고리 install / parcel / return / transport / storage / handling / etc / labor' AFTER ym;
