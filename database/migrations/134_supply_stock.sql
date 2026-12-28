-- 품목 카테고리와 비품 재고 (12-28 사용자: 복리후생비·소모품비·비품구매로 나누고, 비품구매는 재고를 관리)
ALTER TABLE supply_options
  ADD COLUMN category VARCHAR(12) NULL COMMENT '품목만. welfare 복리후생비 / expendable 소모품비 / goods 비품구매(재고 관리). 비면 미분류';
ALTER TABLE supply_requests
  ADD COLUMN stock TINYINT(1) NULL COMMENT '구매를 적을 때 고른 재고 관리 여부. 비면 품목 카테고리를 따름(비품구매면 관리)';

-- 도착은 supply_requests 에서 읽으므로 여기에는 적지 않음 (도착을 고치거나 취소하면 재고도 저절로 맞음)
CREATE TABLE IF NOT EXISTS supply_moves (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  item VARCHAR(50) NOT NULL,
  center VARCHAR(50) NOT NULL,
  kind VARCHAR(6) NOT NULL COMMENT 'use 사용 / drop 폐기 / out 다른 센터로 / in 다른 센터에서 / count 실사',
  delta INT NOT NULL COMMENT '늘거나 준 수량. 실사는 실제 수량 - 장부 수량(오차)',
  counted INT UNSIGNED NULL COMMENT '실사한 실제 수량. 그 뒤의 재고는 이 수량에서 다시 셈',
  same_day INT UNSIGNED NULL COMMENT '실사할 때 이미 등록돼 있던 실사일 당일 도착 수량',
  on_date DATE NOT NULL,
  note VARCHAR(200) NULL,
  pair_id INT UNSIGNED NULL COMMENT '센터 이동의 상대 줄',
  created_by INT UNSIGNED NULL,
  by_name VARCHAR(50) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_supply_move (item, center, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
