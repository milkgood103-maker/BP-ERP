-- 구매 화면 캡처와 고객사 제출용 간이 영수증 (12-24 사용자)
ALTER TABLE supply_photos
  ADD COLUMN kind VARCHAR(10) NOT NULL DEFAULT 'arrive' COMMENT 'arrive 도착 사진 / buy 구매 화면(금액이 보여 구매 담당만 봄)';

ALTER TABLE supply_mail
  ADD COLUMN from_partner_id INT UNSIGNED NULL COMMENT '간이 영수증의 공급자(당사) 거래처. 비면 이름으로 찾음';
