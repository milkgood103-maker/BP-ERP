-- 추가비 (경유비·회차비·대기비 등): 배차마다 여러 줄. 고객사 청구(매출)·1차 협력사 지급(매입)·수송협력사 지급(참고)
CREATE TABLE IF NOT EXISTS dispatch_extras (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  dispatch_id INT UNSIGNED NOT NULL,
  kind VARCHAR(30) NOT NULL,
  sale_amount INT NOT NULL DEFAULT 0,
  purchase_amount INT NOT NULL DEFAULT 0,
  haul_amount INT NULL,
  waypoint VARCHAR(150) NULL COMMENT '경유비 줄: 어느 경유지인지 (경유지마다 자동으로 한 줄)',
  note VARCHAR(200) NULL,
  sort SMALLINT NOT NULL DEFAULT 0,
  KEY idx_extra_dispatch (dispatch_id),
  CONSTRAINT fk_extra_dispatch FOREIGN KEY (dispatch_id) REFERENCES dispatches(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 정산 합계용 (추가비 줄의 합)
ALTER TABLE dispatches ADD COLUMN extra_sale INT NOT NULL DEFAULT 0 AFTER sale_amount;
ALTER TABLE dispatches ADD COLUMN extra_purchase INT NOT NULL DEFAULT 0 AFTER purchase_amount;

INSERT IGNORE INTO transport_options (kind, name, sort) VALUES
  ('extra', '경유비', 10), ('extra', '회차비', 20), ('extra', '대기비', 30), ('extra', '수작업비', 40), ('extra', '기타', 90);

-- 기본 경유비 (경유 1곳당, 12-22 사용자): 경유지와 바로 앞 지점(상차지·앞 경유지)의 시도로 구분
-- 둘 다 수도권(서울·경기·인천): 같은 시도 2만 / 다른 시도 3만. 그 밖(지방): 같은 시도 3만 / 다른 시도 5만
ALTER TABLE transport_options ADD COLUMN via_fee INT NULL COMMENT '기본 경유비 금액 (kind via)' AFTER length_m;
INSERT IGNORE INTO transport_options (kind, name, sort, via_fee) VALUES
  ('via', '수도권 동일권역', 10, 20000), ('via', '수도권 타권역', 20, 30000), ('via', '지방 동일권역', 30, 30000), ('via', '지방 타권역', 40, 50000),
  ('via', '고객사 청구 추가금액', 90, 10000); -- 추가비 고객사 청구(목표가) = 협력사 지급 + 이 금액, 1차 협력사는 그대로 넘김
