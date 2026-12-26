-- 구매 화면 캡처 (12-24 사용자)
ALTER TABLE supply_photos
  ADD COLUMN kind VARCHAR(10) NOT NULL DEFAULT 'arrive' COMMENT 'arrive 도착 사진 / buy 구매 화면(금액이 보여 구매 담당만 봄)';
